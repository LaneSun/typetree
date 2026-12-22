import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  Prec,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type {
  DataTableMeta,
  DescribeParentSlot,
  NodeDescriber,
  PrimitiveDescriptor,
} from '@typetree/layout-renderer';
import type { LensPlugin } from '@typetree/plugin-sdk';
import {
  MAX_AUTO_TABLE_COLS,
  buildJsonCommentDescriptor,
  childIdsOf,
  hasDuplicateKeyFlag,
  isJsonArray,
  isJsonError,
  isJsonObject,
  mappingPairsOf,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  type JsonLensMode,
  type JsonViewStateStore,
} from '../contracts.js';
import { createJsonViewStateStore } from './view-state.js';
import { computeAutoMatrixColumns } from './matrix-scaler.js';
import {
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  buildJsonDataTableMeta,
  detectAnyTabularKind,
  detectTabularKind,
  shouldRecommendTable,
} from './tabular-lens.js';
import { projectNodeToByteSpan } from './raw-split-lens.js';

export interface JsonDescriberOptions {
  readonly viewState?: JsonViewStateStore;
  readonly diagnosticsByNode?: ReadonlyMap<NodeId, 'error' | 'warning'>;
  readonly widgetResolver?: (
    reader: DocReader,
    nodeId: NodeId,
  ) => string | undefined;
  readonly schemaColumnsResolver?: (
    reader: DocReader,
    nodeId: NodeId,
  ) => readonly string[] | undefined;
  readonly rootViewMode?: JsonLensMode;
  readonly viewRootId?: NodeId;
  readonly tableFilterMatcher?: (tableId: NodeId, rowId: NodeId) => boolean;
  readonly showTableSummaryRow?: boolean;
  readonly isDuplicateKey?: (nodeId: NodeId) => boolean;
  readonly showComments?: boolean;
}

const COLLAPSED_PREVIEW_MAX_CHARS = 40;
const COLLAPSED_PREVIEW_MAX_KEYS = 4;
const COLLAPSED_PREVIEW_KEY_SCAN_LIMIT = 16;
const COLLAPSED_PREVIEW_MAX_ITEMS = 3;
const COLLAPSED_PREVIEW_MAX_SEGMENT_CHARS = 20;
const COLLAPSED_PREVIEW_MAX_STR_CHARS = 16;

function sanitizePreviewText(raw: string): string {
  return raw
    .replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function takeCodePoints(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (maxChars <= 0) return { text: '', truncated: text.length > 0 };
  let count = 0;
  let endIndex = text.length;
  let truncated = false;
  for (let i = 0; i < text.length; ) {
    if (count >= maxChars) {
      endIndex = i;
      truncated = true;
      break;
    }
    const cp = text.codePointAt(i);
    i += cp !== undefined && cp > 0xffff ? 2 : 1;
    count += 1;
  }
  return { text: text.slice(0, endIndex), truncated };
}

function countCodePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    i += cp !== undefined && cp > 0xffff ? 2 : 1;
    count += 1;
  }
  return count;
}

function capCollapsedPreview(
  raw: string,
  hasMore = false,
  maxChars = COLLAPSED_PREVIEW_MAX_CHARS,
): string | undefined {
  const clean = sanitizePreviewText(raw);
  if (clean.length === 0) return undefined;
  const totalChars = countCodePoints(clean);
  if (!hasMore && totalChars <= maxChars) {
    return clean;
  }
  if (hasMore && totalChars + 1 <= maxChars) {
    return clean.endsWith('…') ? clean : `${clean}…`;
  }
  const budget = Math.max(1, maxChars - 1);
  const sliced = takeCodePoints(clean, budget).text;
  const trimmed = sliced.replace(/[\s,]+$/g, '');
  return `${trimmed.length > 0 ? trimmed : sliced}…`;
}

function formatPreviewKey(rawKey: string): string {
  const clean = sanitizePreviewText(rawKey);
  if (clean.length === 0) return '""';
  const taken = takeCodePoints(clean, COLLAPSED_PREVIEW_MAX_SEGMENT_CHARS);
  if (!taken.truncated) return taken.text;
  const trimmed = taken.text.replace(/\s+$/g, '');
  return `${trimmed.length > 0 ? trimmed : taken.text}…`;
}

function formatPreviewElement(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '∅';
  if (isJsonError(reader, nodeId)) return 'ERR';
  if (reader.kind(nodeId) === NodeKind.Scalar) {
    const sub = reader.subKind(nodeId);
    switch (sub) {
      case ScalarSubKind.Null:
        return 'null';
      case ScalarSubKind.BoolTrue:
        return 'true';
      case ScalarSubKind.BoolFalse:
        return 'false';
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt: {
        const rawNum = sanitizePreviewText(readJsonNumberRaw(reader, nodeId));
        const taken = takeCodePoints(
          rawNum,
          COLLAPSED_PREVIEW_MAX_SEGMENT_CHARS,
        );
        return taken.truncated ? `${taken.text}…` : taken.text;
      }
      case ScalarSubKind.String:
      default: {
        const clean = sanitizePreviewText(readJsonString(reader, nodeId));
        const taken = takeCodePoints(clean, COLLAPSED_PREVIEW_MAX_STR_CHARS);
        const body = taken.truncated
          ? `${taken.text.replace(/\s+$/g, '')}…`
          : taken.text;
        return `"${body}"`;
      }
    }
  }
  if (isJsonObject(reader, nodeId)) {
    const count = Math.floor(reader.childCount(nodeId) / 2);
    return count === 0 ? '{}' : `{${count}}`;
  }
  if (isJsonArray(reader, nodeId)) {
    const count = reader.childCount(nodeId);
    return count === 0 ? '[]' : `[${count}]`;
  }
  return sanitizePreviewText(reader.rawText(nodeId));
}

function buildCollapsedObjectPreview(
  reader: DocReader,
  objectId: NodeId,
): string | undefined {
  const keys: string[] = [];
  const seen = new Set<string>();
  let hasMore = false;
  let scanned = 0;
  let keyId = reader.firstChild(objectId);
  while (keyId !== NONE_ID && scanned < COLLAPSED_PREVIEW_KEY_SCAN_LIMIT) {
    const valueId = reader.nextSibling(keyId);
    if (valueId === NONE_ID) break;
    scanned += 1;
    const rawKey = readJsonKey(reader, keyId);
    if (!seen.has(rawKey)) {
      if (keys.length < COLLAPSED_PREVIEW_MAX_KEYS) {
        seen.add(rawKey);
        keys.push(formatPreviewKey(rawKey));
      } else {
        hasMore = true;
        break;
      }
    }
    keyId = reader.nextSibling(valueId);
  }
  if (!hasMore && keyId !== NONE_ID) {
    hasMore = true;
  }
  if (keys.length === 0) return undefined;
  return capCollapsedPreview(keys.join(', '), hasMore);
}

function summarizeCollapsedTable(
  totalRows: number,
  dataColumnTitles: readonly string[],
): {
  readonly summary: string;
  readonly preview: string | undefined;
} {
  const rowWord = totalRows === 1 ? 'row' : 'rows';
  const colWord = dataColumnTitles.length === 1 ? 'col' : 'cols';
  const summary = `⊞ ${totalRows} ${rowWord} · ${dataColumnTitles.length} ${colWord}`;
  if (dataColumnTitles.length === 0) {
    return { summary, preview: undefined };
  }
  const head = dataColumnTitles
    .slice(0, COLLAPSED_PREVIEW_MAX_KEYS)
    .map((title) => formatPreviewKey(title));
  const hasMore = dataColumnTitles.length > COLLAPSED_PREVIEW_MAX_KEYS;
  return {
    summary,
    preview: capCollapsedPreview(head.join(', '), hasMore),
  };
}

function computeCollapsedTableSummary(
  reader: DocReader,
  nodeId: NodeId,
  isMap: boolean,
  options?: JsonDescriberOptions,
): {
  readonly summary: string;
  readonly preview: string | undefined;
} {
  const childCount = reader.childCount(nodeId);
  const totalRows = isMap ? Math.floor(childCount / 2) : childCount;
  const config = options?.viewState?.getTableConfig(nodeId);
  const schemaColumns = options?.schemaColumnsResolver?.(reader, nodeId);
  const detectedKind = detectAnyTabularKind(reader, nodeId);
  if (detectedKind === 'flat-object') {
    return summarizeCollapsedTable(totalRows, ['Key', 'Type', 'Value']);
  }
  if (detectedKind === 'primitive-array') {
    return summarizeCollapsedTable(totalRows, ['#', 'Type', 'Value']);
  }
  if (detectedKind === 'matrix-2d-array') {
    let maxCols = 0;
    let sampled = 0;
    let rowId = reader.firstChild(nodeId);
    while (rowId !== NONE_ID && sampled < 16) {
      if (isJsonArray(reader, rowId)) {
        maxCols = Math.max(maxCols, reader.childCount(rowId));
      }
      sampled += 1;
      rowId = reader.nextSibling(rowId);
    }
    const colTitles = ['#'];
    for (let i = 0; i < Math.min(MAX_AUTO_TABLE_COLS, maxCols); i += 1) {
      colTitles.push(`[${i}]`);
    }
    return summarizeCollapsedTable(totalRows, colTitles);
  }

  const candidateKeys: string[] = [];
  const seenCandidates = new Set<string>();
  const addCandidate = (key: string): void => {
    if (seenCandidates.has(key)) return;
    seenCandidates.add(key);
    candidateKeys.push(key);
  };

  if (schemaColumns !== undefined && schemaColumns.length > 0) {
    for (const key of schemaColumns) {
      if (isMap && key === TABLE_MAP_KEY_COL) continue;
      addCandidate(key);
    }
  } else {
    const sampleRowKeys = (rowId: NodeId): void => {
      if (!isJsonObject(reader, rowId)) return;
      let keyId = reader.firstChild(rowId);
      while (keyId !== NONE_ID && candidateKeys.length < MAX_AUTO_TABLE_COLS) {
        const valueId = reader.nextSibling(keyId);
        if (valueId === NONE_ID) break;
        addCandidate(readJsonKey(reader, keyId));
        keyId = reader.nextSibling(valueId);
      }
    };
    if (isMap) {
      let sampled = 0;
      let keyId = reader.firstChild(nodeId);
      while (keyId !== NONE_ID && sampled < COLLAPSED_PREVIEW_MAX_KEYS) {
        const valueId = reader.nextSibling(keyId);
        if (valueId === NONE_ID) break;
        sampleRowKeys(valueId);
        sampled += 1;
        keyId = reader.nextSibling(valueId);
      }
    } else {
      let sampled = 0;
      let rowId = reader.firstChild(nodeId);
      while (rowId !== NONE_ID && sampled < COLLAPSED_PREVIEW_MAX_KEYS) {
        sampleRowKeys(rowId);
        sampled += 1;
        rowId = reader.nextSibling(rowId);
      }
    }
  }

  const hiddenSet = new Set(config?.hiddenColumns ?? []);
  const visibleDataKeys = candidateKeys
    .slice(0, MAX_AUTO_TABLE_COLS)
    .filter((key) => !hiddenSet.has(key));
  const promotedColumns = config?.promotedColumns ?? [];
  for (const promoted of promotedColumns) {
    if (hiddenSet.has(promoted)) continue;
    if (!visibleDataKeys.includes(promoted)) {
      visibleDataKeys.push(promoted);
    }
  }

  const mapKeyVisible = isMap && !hiddenSet.has(TABLE_MAP_KEY_COL);
  let orderedColumnKeys: string[] = [];
  if (mapKeyVisible) orderedColumnKeys.push(TABLE_MAP_KEY_COL);
  for (const key of visibleDataKeys) {
    if (isMap && key === TABLE_MAP_KEY_COL) continue;
    if (!orderedColumnKeys.includes(key)) orderedColumnKeys.push(key);
  }
  if (config?.columnOrder !== undefined) {
    const visibleSet = new Set(orderedColumnKeys);
    const ordered: string[] = [];
    const seenOrdered = new Set<string>();
    if (mapKeyVisible) {
      ordered.push(TABLE_MAP_KEY_COL);
      seenOrdered.add(TABLE_MAP_KEY_COL);
    }
    for (const key of config.columnOrder) {
      if (visibleSet.has(key) && !seenOrdered.has(key)) {
        ordered.push(key);
        seenOrdered.add(key);
      }
    }
    for (const key of orderedColumnKeys) {
      if (!seenOrdered.has(key)) {
        ordered.push(key);
        seenOrdered.add(key);
      }
    }
    orderedColumnKeys = ordered;
  }

  const dataColumnTitles = orderedColumnKeys.map((key) =>
    isMap && key === TABLE_MAP_KEY_COL ? 'Key' : key,
  );
  return summarizeCollapsedTable(totalRows, dataColumnTitles);
}

function computeContainerStickyTitle(
  reader: DocReader,
  nodeId: NodeId,
  parentSlot?: DescribeParentSlot,
): string {
  if (nodeId === reader.rootId) return '$';
  if (parentSlot !== undefined) {
    if (parentSlot.kind === 'mapping-value') {
      return parentSlot.key.length > 0 ? parentSlot.key : '""';
    }
    return `[${parentSlot.index}]`;
  }
  const parent = reader.parent(nodeId);
  if (parent === NONE_ID) return '$';
  if (isJsonObject(reader, parent)) {
    const pair = mappingPairsOf(reader, parent).find(
      (entry) => entry.valueId === nodeId || entry.keyId === nodeId,
    );
    if (pair !== undefined) {
      return pair.key.length > 0 ? pair.key : '""';
    }
  } else if (isJsonArray(reader, parent)) {
    const idx = childIdsOf(reader, parent).indexOf(nodeId);
    if (idx >= 0) return `[${idx}]`;
  }
  return '$';
}

function computeKvStickySummary(childCount: number): string {
  const keyCount = Math.floor(childCount / 2);
  return keyCount === 1 ? '{1 key}' : `{${keyCount} keys}`;
}

function computeMatrixStickySummary(
  reader: DocReader,
  nodeId: NodeId,
  childCount: number,
): string {
  if (childCount === 0) return '[0]';
  let is2D = true;
  let maxCols = 0;
  for (const rowId of reader.childrenOf(nodeId)) {
    if (!isJsonArray(reader, rowId)) {
      is2D = false;
      break;
    }
    const rowLen = reader.childCount(rowId);
    if (rowLen === 0) {
      is2D = false;
      break;
    }
    if (rowLen > maxCols) maxCols = rowLen;
  }
  return is2D ? `${childCount}×${maxCols}` : `[${childCount}]`;
}

function computeTableStickySummary(tableMeta: DataTableMeta): string {
  let dataCols = 0;
  for (const col of tableMeta.columns) {
    if (col.isExtra === true || col.key === TABLE_EXTRA_COL) continue;
    dataCols += 1;
  }
  return `${tableMeta.totalRows}×${dataCols}`;
}

function lastDirectChildOf(reader: DocReader, parentId: NodeId): NodeId {
  let childId = reader.firstChild(parentId);
  let lastId = NONE_ID;
  while (childId !== NONE_ID) {
    lastId = childId;
    childId = reader.nextSibling(childId);
  }
  return lastId;
}

function buildCollapsedArraySummaryAndPreview(
  reader: DocReader,
  arrayId: NodeId,
  childCount: number,
): {
  readonly summary: string;
  readonly preview: string | undefined;
} {
  let is2DMatrix = childCount > 0;
  let minCols = Number.POSITIVE_INFINITY;
  let maxCols = 0;
  let firstRowId: NodeId = NONE_ID;
  let lastRowId: NodeId = NONE_ID;

  let rowId = reader.firstChild(arrayId);
  while (rowId !== NONE_ID) {
    if (!isJsonArray(reader, rowId)) {
      is2DMatrix = false;
      break;
    }
    const rowLen = reader.childCount(rowId);
    if (rowLen === 0) {
      is2DMatrix = false;
      break;
    }
    if (firstRowId === NONE_ID) firstRowId = rowId;
    lastRowId = rowId;
    if (rowLen < minCols) minCols = rowLen;
    if (rowLen > maxCols) maxCols = rowLen;
    rowId = reader.nextSibling(rowId);
  }

  if (is2DMatrix && firstRowId !== NONE_ID && lastRowId !== NONE_ID) {
    const isJagged = minCols !== maxCols;
    const summary = isJagged
      ? `[ ${childCount}×${maxCols} max ]`
      : `[ ${childCount}×${maxCols} ]`;

    const headItems: string[] = [];
    let elemId = reader.firstChild(firstRowId);
    while (elemId !== NONE_ID && headItems.length < COLLAPSED_PREVIEW_MAX_ITEMS) {
      headItems.push(formatPreviewElement(reader, elemId));
      elemId = reader.nextSibling(elemId);
    }

    const firstRowCount = reader.childCount(firstRowId);
    const hasTail = childCount > 1 || firstRowCount > headItems.length;
    if (!hasTail) {
      return {
        summary,
        preview: capCollapsedPreview(headItems.join(', '), false),
      };
    }

    const lastElemId = lastDirectChildOf(reader, lastRowId);
    const lastText =
      lastElemId !== NONE_ID
        ? formatPreviewElement(reader, lastElemId)
        : '';
    const headStr = headItems.join(', ');
    if (lastText.length > 0) {
      const candidate = `${headStr} … ${lastText}`;
      if (countCodePoints(candidate) <= COLLAPSED_PREVIEW_MAX_CHARS) {
        return { summary, preview: candidate };
      }
    }
    return {
      summary,
      preview: capCollapsedPreview(headStr, true),
    };
  }

  const summary =
    childCount === 1 ? '[ 1 item ]' : `[ ${childCount} items ]`;
  const items: string[] = [];
  let childId = reader.firstChild(arrayId);
  while (childId !== NONE_ID && items.length < COLLAPSED_PREVIEW_MAX_ITEMS) {
    items.push(formatPreviewElement(reader, childId));
    childId = reader.nextSibling(childId);
  }
  const hasMore = childCount > COLLAPSED_PREVIEW_MAX_ITEMS;
  return {
    summary,
    preview: capCollapsedPreview(items.join(', '), hasMore),
  };
}

function isDescribeParentSlot(value: unknown): value is DescribeParentSlot {
  if (typeof value !== 'object' || value === null) return false;
  const slot = value as { readonly kind?: unknown; readonly key?: unknown; readonly index?: unknown };
  if (slot.kind === 'mapping-value') return typeof slot.key === 'string';
  if (slot.kind === 'sequence-item') {
    return typeof slot.index === 'number' && Number.isFinite(slot.index);
  }
  return false;
}

export function createJsonNodeDescriber(
  options?: JsonDescriberOptions,
): NodeDescriber {
  const showComments = options?.showComments !== false;

  const attachNodeComments = (
    reader: DocReader,
    nodeId: NodeId,
    desc: PrimitiveDescriptor,
    includeDangling: boolean,
  ): PrimitiveDescriptor => {
    if (!showComments || !reader.hasAnyTrivia) return desc;
    const trivia = reader.triviaOf(nodeId);
    if (trivia === undefined) return desc;
    const viewState = options?.viewState;
    const leadingComment = buildJsonCommentDescriptor(
      trivia.leading,
      nodeId,
      viewState?.isCommentExpanded?.(nodeId, 'leading'),
    );
    const trailingComment = buildJsonCommentDescriptor(
      trivia.trailing,
      nodeId,
      viewState?.isCommentExpanded?.(nodeId, 'trailing'),
    );
    const danglingComment = includeDangling
      ? buildJsonCommentDescriptor(
          trivia.dangling,
          nodeId,
          viewState?.isCommentExpanded?.(nodeId, 'dangling'),
        )
      : undefined;
    if (
      leadingComment === undefined &&
      trailingComment === undefined &&
      danglingComment === undefined
    ) {
      return desc;
    }
    return {
      ...desc,
      ...(leadingComment !== undefined ? { leadingComment } : {}),
      ...(trailingComment !== undefined ? { trailingComment } : {}),
      ...(danglingComment !== undefined ? { danglingComment } : {}),
    };
  };

  const describeNode = (
    reader: DocReader,
    nodeId: NodeId,
    parentSlot?: DescribeParentSlot,
  ): PrimitiveDescriptor => {
    const diagnosticSeverity = options?.diagnosticsByNode?.get(nodeId);
    const diagProp =
      diagnosticSeverity !== undefined ? { diagnosticSeverity } : {};

    if (nodeId === NONE_ID || !reader.exists(nodeId)) {
      return {
        nodeId,
        surface: 'placeholder',
        decor: 'none',
        hue: 'neutral',
        placeholderText: '∅',
        text: '∅',
        mono: true,
        ...diagProp,
      };
    }

    if (isJsonError(reader, nodeId)) {
      return {
        nodeId,
        surface: 'error',
        decor: 'tag-pill',
        hue: 'red',
        tagText: 'ERR',
        text: reader.rawText(nodeId) || 'Invalid JSON',
        wrappable: true,
        mono: true,
        editable: true,
        diagnosticSeverity: diagnosticSeverity ?? 'error',
      };
    }

    if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) {
      const isDup =
        options?.isDuplicateKey !== undefined
          ? options.isDuplicateKey(nodeId)
          : hasDuplicateKeyFlag(reader, nodeId);
      return {
        nodeId,
        surface: 'fill',
        decor: 'arrow',
        hue: 'cyan',
        text: readJsonKey(reader, nodeId),
        wrappable: false,
        mono: true,
        stickyHeader: true,
        showArrow: true,
        editable: true,
        ...(isDup
          ? {
              badgeText: 'DUP',
              diagnosticSeverity: diagnosticSeverity ?? 'warning',
            }
          : diagProp),
      };
    }

    if (reader.kind(nodeId) === NodeKind.Scalar) {
      const domSlotId = options?.widgetResolver?.(reader, nodeId);
      const slotProp = domSlotId !== undefined ? { domSlotId } : {};
      const sub = reader.subKind(nodeId);
      switch (sub) {
        case ScalarSubKind.Null:
          return {
            nodeId,
            surface: 'fill',
            decor: 'none',
            hue: 'neutral',
            text: 'null',
            wrappable: false,
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
          };
        case ScalarSubKind.BoolTrue:
        case ScalarSubKind.BoolFalse:
          return {
            nodeId,
            surface: 'fill',
            decor: 'none',
            hue: 'blue',
            text: sub === ScalarSubKind.BoolTrue ? 'true' : 'false',
            wrappable: false,
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
            ...(domSlotId === undefined ? { booleanPill: true } : {}),
          };
        case ScalarSubKind.Number:
        case ScalarSubKind.BigInt:
          return {
            nodeId,
            surface: 'bg',
            decor: 'none',
            hue: 'green',
            align: 'right',
            text: readJsonNumberRaw(reader, nodeId),
            wrappable: false,
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
          };
        case ScalarSubKind.String:
        default: {
          const decoded = readJsonString(reader, nodeId);
          return {
            nodeId,
            surface: 'bg',
            decor: domSlotId !== undefined ? 'none' : 'quotes',
            hue: 'amber',
            text: decoded,
            multiline: decoded.includes('\n'),
            wrappable: true,
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
          };
        }
      }
    }

    const effectiveRootId = options?.viewRootId ?? reader.rootId;
    const resolveMode = (targetId: NodeId): JsonLensMode =>
      options?.viewState?.get(targetId)?.lensMode ??
      (targetId === effectiveRootId && options?.rootViewMode !== undefined
        ? options.rootViewMode
        : 'auto');

    const tableFilterMatcher = options?.tableFilterMatcher;
    const buildTableMeta = (collapsed: boolean) => {
      const schemaCols = options?.schemaColumnsResolver?.(reader, nodeId);
      const includeSummaryRow = collapsed
        ? false
        : options?.showTableSummaryRow;
      return buildJsonDataTableMeta(reader, nodeId, {
        frozenLeftCols: 1,
        showComments,
        ...(options?.viewState !== undefined
          ? { viewState: options.viewState }
          : {}),
        ...(schemaCols !== undefined ? { schemaColumns: schemaCols } : {}),
        ...(tableFilterMatcher !== undefined
          ? {
              filterMatcher: (rowId: NodeId) =>
                tableFilterMatcher(nodeId, rowId),
            }
          : {}),
        ...(includeSummaryRow !== undefined ? { includeSummaryRow } : {}),
        ...(options?.diagnosticsByNode !== undefined
          ? { diagnosticMap: options.diagnosticsByNode }
          : {}),
      });
    };

    if (isJsonObject(reader, nodeId)) {
      const childCount = reader.childCount(nodeId);
      if (childCount === 0) {
        return {
          nodeId,
          surface: 'placeholder',
          decor: 'none',
          hue: 'neutral',
          placeholderText: '{}',
          text: '{}',
          mono: true,
          editable: false,
          ...diagProp,
        };
      }
      const collapsed = options?.viewState?.isCollapsed(nodeId) === true;
      const mode = resolveMode(nodeId);
      const useTable =
        mode === 'table' ||
        (mode === 'auto' &&
          detectTabularKind(reader, nodeId) === 'homogeneous-map');
      if (useTable) {
        if (collapsed) {
          const { summary, preview } = computeCollapsedTableSummary(
            reader,
            nodeId,
            true,
            options,
          );
          return {
            nodeId,
            surface: 'none',
            decor: 'fold-chevron',
            hue: 'cyan',
            container: 'data-table',
            collapsible: true,
            collapsed: true,
            collapsedSummary: summary,
            ...(preview !== undefined ? { collapsedPreview: preview } : {}),
            ...diagProp,
          };
        }
        const tableMeta = buildTableMeta(false);
        return {
          nodeId,
          surface: 'none',
          decor: 'hint-bar',
          hue: 'cyan',
          container: 'data-table',
          tableMeta,
          collapsible: true,
          stickyTitle: computeContainerStickyTitle(reader, nodeId, parentSlot),
          stickySummary: computeTableStickySummary(tableMeta),
          ...diagProp,
        };
      }
      if (collapsed) {
        const keyCount = Math.floor(childCount / 2);
        const collapsedSummary =
          keyCount === 1 ? '{ 1 key }' : `{ ${keyCount} keys }`;
        const collapsedPreview = buildCollapsedObjectPreview(reader, nodeId);
        return {
          nodeId,
          surface: 'none',
          decor: 'fold-chevron',
          hue: 'cyan',
          container: 'kv-grid',
          collapsible: true,
          collapsed: true,
          collapsedSummary,
          ...(collapsedPreview !== undefined ? { collapsedPreview } : {}),
          ...diagProp,
        };
      }
      return {
        nodeId,
        surface: 'none',
        decor: 'hint-bar',
        hue: 'cyan',
        container: 'kv-grid',
        collapsible: true,
        stickyTitle: computeContainerStickyTitle(reader, nodeId, parentSlot),
        stickySummary: computeKvStickySummary(childCount),
        ...diagProp,
      };
    }

    if (isJsonArray(reader, nodeId)) {
      const childCount = reader.childCount(nodeId);
      if (childCount === 0) {
        return {
          nodeId,
          surface: 'placeholder',
          decor: 'none',
          hue: 'neutral',
          placeholderText: '[]',
          text: '[]',
          mono: true,
          editable: false,
          ...diagProp,
        };
      }
      const collapsed = options?.viewState?.isCollapsed(nodeId) === true;
      const mode = resolveMode(nodeId);
      const useTable =
        mode === 'table' ||
        (mode === 'auto' && detectTabularKind(reader, nodeId) === 'object-array');
      if (useTable) {
        if (collapsed) {
          const { summary, preview } = computeCollapsedTableSummary(
            reader,
            nodeId,
            false,
            options,
          );
          return {
            nodeId,
            surface: 'none',
            decor: 'fold-chevron',
            hue: 'purple',
            container: 'data-table',
            collapsible: true,
            collapsed: true,
            collapsedSummary: summary,
            ...(preview !== undefined ? { collapsedPreview: preview } : {}),
            ...diagProp,
          };
        }
        const tableMeta = buildTableMeta(false);
        return {
          nodeId,
          surface: 'none',
          decor: 'sbracket',
          hue: 'purple',
          container: 'data-table',
          tableMeta,
          collapsible: true,
          stickyTitle: computeContainerStickyTitle(reader, nodeId, parentSlot),
          stickySummary: computeTableStickySummary(tableMeta),
          ...diagProp,
        };
      }
      const columns =
        options?.viewState?.getMatrixColumns(nodeId) ??
        computeAutoMatrixColumns(reader, nodeId);
      if (collapsed) {
        const { summary, preview } = buildCollapsedArraySummaryAndPreview(
          reader,
          nodeId,
          childCount,
        );
        return {
          nodeId,
          surface: 'none',
          decor: 'fold-chevron',
          hue: 'purple',
          container: 'matrix-grid',
          columns,
          collapsible: true,
          collapsed: true,
          collapsedSummary: summary,
          ...(preview !== undefined ? { collapsedPreview: preview } : {}),
          ...diagProp,
        };
      }
      return {
        nodeId,
        surface: 'none',
        decor: 'sbracket',
        hue: 'purple',
        container: 'matrix-grid',
        columns,
        scalableRight: true,
        collapsible: true,
        stickyTitle: computeContainerStickyTitle(reader, nodeId, parentSlot),
        stickySummary: computeMatrixStickySummary(
          reader,
          nodeId,
          childCount,
        ),
        ...diagProp,
      };
    }

    return {
      nodeId,
      surface: 'placeholder',
      decor: 'none',
      hue: 'neutral',
      placeholderText: '∅',
      text: '∅',
      mono: true,
      ...diagProp,
    };
  };

  return (
    reader: DocReader,
    nodeId: NodeId,
    storeOrSlot?: unknown,
    parentSlot?: DescribeParentSlot,
  ): PrimitiveDescriptor => {
    const resolvedSlot =
      parentSlot ??
      (isDescribeParentSlot(storeOrSlot) ? storeOrSlot : undefined);
    const desc = describeNode(reader, nodeId, resolvedSlot);
    const includeDangling =
      nodeId !== NONE_ID &&
      reader.exists(nodeId) &&
      (isJsonObject(reader, nodeId) || isJsonArray(reader, nodeId)) &&
      desc.collapsed !== true;
    return attachNodeComments(reader, nodeId, desc, includeDangling);
  };
}

function singleNodeModeViewState(
  nodeId: NodeId,
  mode: JsonLensMode,
): JsonViewStateStore {
  const viewState = createJsonViewStateStore();
  viewState.setLensMode(nodeId, mode);
  return viewState;
}

export const jsonBlockLens: LensPlugin<PrimitiveDescriptor> = {
  id: 'json.block',
  labelKey: 'json.lens.block',
  icon: 'blocks',
  priority: Prec.Format,
  supportedKinds: [
    NodeKind.Mapping,
    NodeKind.Sequence,
    NodeKind.Scalar,
    NodeKind.Error,
  ],
  capabilities: {
    supportsInlineEdit: true,
    supportsVirtualScroll: true,
  },
  canRender: (ctx) => ctx.reader.exists(ctx.nodeId),
  render: (ctx) =>
    createJsonNodeDescriber({
      viewState: singleNodeModeViewState(ctx.nodeId, 'block'),
    })(ctx.reader, ctx.nodeId, ctx.store),
};

export const jsonMatrixLens: LensPlugin<PrimitiveDescriptor> = {
  id: 'json.matrix',
  labelKey: 'json.lens.matrix',
  icon: 'grid',
  priority: Prec.Format,
  supportedKinds: [NodeKind.Sequence],
  capabilities: {
    supportsInlineEdit: true,
    supportsVirtualScroll: true,
  },
  canRender: (ctx) =>
    ctx.reader.exists(ctx.nodeId) && isJsonArray(ctx.reader, ctx.nodeId),
  render: (ctx) =>
    createJsonNodeDescriber({
      viewState: singleNodeModeViewState(ctx.nodeId, 'matrix'),
    })(ctx.reader, ctx.nodeId, ctx.store),
};

export const jsonTableLens: LensPlugin<PrimitiveDescriptor> = {
  id: 'json.table',
  labelKey: 'json.lens.table',
  icon: 'table',
  priority: Prec.Plugin,
  supportedKinds: [NodeKind.Sequence, NodeKind.Mapping],
  capabilities: {
    supportsCellSelection: true,
    supportsInlineEdit: true,
    supportsVirtualScroll: true,
  },
  canRender: (ctx) =>
    ctx.reader.exists(ctx.nodeId) && shouldRecommendTable(ctx.reader, ctx.nodeId),
  render: (ctx) =>
    createJsonNodeDescriber({
      viewState: singleNodeModeViewState(ctx.nodeId, 'table'),
    })(ctx.reader, ctx.nodeId, ctx.store),
};

export const jsonRawLens: LensPlugin<{
  readonly start: number;
  readonly end: number;
} | null> = {
  id: 'json.raw',
  labelKey: 'json.lens.raw',
  icon: 'code',
  priority: Prec.Core,
  supportedKinds: [
    NodeKind.Mapping,
    NodeKind.Sequence,
    NodeKind.Scalar,
    NodeKind.Error,
  ],
  capabilities: {
    supportsInlineEdit: true,
    supportsVirtualScroll: true,
  },
  canRender: (ctx) => ctx.reader.exists(ctx.nodeId),
  render: (ctx) => projectNodeToByteSpan(ctx.reader, ctx.nodeId),
};

export const ALL_JSON_LENSES: readonly LensPlugin[] = [
  jsonBlockLens,
  jsonMatrixLens,
  jsonTableLens,
  jsonRawLens,
] as const;
