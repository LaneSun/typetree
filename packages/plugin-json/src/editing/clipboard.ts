import {
  DocReader,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type CellCoord,
  type CellSelection,
  type DocStore,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
  type SerializedSubtree,
  type SlotSelection,
  type Step,
  type Transaction,
} from '@typetree/core';
import {
  allocJsonContainerSubtree,
  allocJsonKeySubtree,
  allocJsonScalarSubtree,
  childIdsOf,
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  stringifyJsonValueLossless,
  unquoteJsonString,
  type JsonClipboardPayload,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';
import {
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  buildProjectedTableModel,
} from '../lenses/projected-table.js';
import {
  parseLooseScalar,
  validateKeyInput,
} from '../codec/scalar-codec.js';
import { printJsonDirtySubtree } from '../codec/printer.js';
import {
  convertSubtreeToSerialized,
  parseJsoncWithMeta,
} from '../codec/parser.js';
import { deriveTableColumns } from './navigation.js';
import {
  filterTopLevelNodes,
  generateUniqueKey,
} from './operations.js';

export const TYPETREE_CLIPBOARD_MIME = 'application/x-typetree-ir+json' as const;

export function serializeClipboardPayload(
  payload: JsonClipboardPayload,
): string {
  return stringifyJsonValueLossless(payload);
}

// ---------------------------------------------------------------------------
// Safe clone / portable serialization helpers
// ---------------------------------------------------------------------------

function defineSafeProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneLooseValue(
  value: unknown,
  seen: Map<object, unknown> = new Map(),
): unknown {
  if (value === null || typeof value !== 'object') return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out[i] = cloneLooseValue(value[i], seen);
    }
    return out;
  }
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    defineSafeProperty(
      out,
      key,
      cloneLooseValue((value as Record<string, unknown>)[key], seen),
    );
  }
  return out;
}

function cloneAttrsSafe(
  attrs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const seen = new Map<object, unknown>();
  for (const key of Object.keys(attrs)) {
    defineSafeProperty(out, key, cloneLooseValue(attrs[key], seen));
  }
  return out;
}

type MutableSerializedSubtree = {
  -readonly [K in keyof SerializedSubtree]: SerializedSubtree[K];
};

function serializeSubtreePortable(
  reader: DocReader,
  nodeId: NodeId,
): SerializedSubtree {
  const kind = reader.kind(nodeId);
  const flags = reader.flags(nodeId);
  const isKey = (flags & FLAG_IS_KEY) !== 0;

  const children: SerializedSubtree[] = [];
  for (const childId of reader.childrenOf(nodeId)) {
    children.push(serializeSubtreePortable(reader, childId));
  }

  const out: MutableSerializedSubtree = {
    id: nodeId,
    kind,
    subKind: reader.subKind(nodeId),
    flags,
    typeExt: reader.typeExt(nodeId),
    spanStart: 0,
    spanEnd: 0,
    children,
  };

  if (isKey) {
    out.raw = readJsonKey(reader, nodeId);
  } else if (kind === NodeKind.Scalar || kind === NodeKind.Error) {
    out.raw = reader.rawText(nodeId);
  }

  const attrs = reader.attrsOf(nodeId);
  if (attrs !== undefined) {
    out.attrs = cloneAttrsSafe(attrs);
  }
  const trivia = reader.triviaOf(nodeId);
  if (trivia !== undefined) {
    const nextTrivia: {
      leading?: string;
      trailing?: string;
      dangling?: string;
    } = {};
    if (trivia.leading !== undefined) nextTrivia.leading = trivia.leading;
    if (trivia.trailing !== undefined) nextTrivia.trailing = trivia.trailing;
    if (trivia.dangling !== undefined) nextTrivia.dangling = trivia.dangling;
    out.trivia = nextTrivia;
  }

  return out;
}

function isValidSerializedSubtree(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (
    typeof rec.kind !== 'number' ||
    !Number.isInteger(rec.kind) ||
    rec.kind < 0 ||
    rec.kind > 6
  ) {
    return false;
  }
  if (rec.children !== undefined) {
    if (!Array.isArray(rec.children)) return false;
    for (const child of rec.children) {
      if (!isValidSerializedSubtree(child)) return false;
    }
  }
  return true;
}

function cloneSerializedWithFreshIds(
  store: DocStore,
  sub: SerializedSubtree,
): SerializedSubtree {
  const children: SerializedSubtree[] = [];
  if (Array.isArray(sub.children)) {
    for (const child of sub.children) {
      children.push(cloneSerializedWithFreshIds(store, child));
    }
  }

  const flags = typeof sub.flags === 'number' ? sub.flags : 0;
  const isKey = (flags & FLAG_IS_KEY) !== 0;
  const kind = sub.kind;
  const out: MutableSerializedSubtree = {
    id: store.allocId(),
    kind,
    subKind: typeof sub.subKind === 'number' ? sub.subKind : 0,
    flags,
    typeExt: typeof sub.typeExt === 'number' ? sub.typeExt : 0,
    spanStart: 0,
    spanEnd: 0,
    children,
  };

  if (isKey) {
    const rawKey = typeof sub.raw === 'string' ? sub.raw : '';
    out.raw = rawKey;
    out.keyId = store.reader.keys.intern(rawKey);
  } else if (kind === NodeKind.Scalar || kind === NodeKind.Error) {
    if (typeof sub.raw === 'string') out.raw = sub.raw;
  } else if (typeof sub.raw === 'string') {
    out.raw = sub.raw;
  }

  if (
    sub.attrs !== undefined &&
    sub.attrs !== null &&
    typeof sub.attrs === 'object'
  ) {
    out.attrs = cloneAttrsSafe(sub.attrs);
  }
  if (
    sub.trivia !== undefined &&
    sub.trivia !== null &&
    typeof sub.trivia === 'object'
  ) {
    const nextTrivia: {
      leading?: string;
      trailing?: string;
      dangling?: string;
    } = {};
    if (sub.trivia.leading !== undefined) {
      nextTrivia.leading = sub.trivia.leading;
    }
    if (sub.trivia.trailing !== undefined) {
      nextTrivia.trailing = sub.trivia.trailing;
    }
    if (sub.trivia.dangling !== undefined) {
      nextTrivia.dangling = sub.trivia.dangling;
    }
    out.trivia = nextTrivia;
  }

  return out;
}

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder();

function subtreeHasTrivia(reader: DocReader, nodeId: NodeId): boolean {
  const trivia = reader.triviaOf(nodeId);
  if (
    trivia !== undefined &&
    ((trivia.leading !== undefined && trivia.leading.trim().length > 0) ||
      (trivia.trailing !== undefined && trivia.trailing.trim().length > 0) ||
      (trivia.dangling !== undefined && trivia.dangling.trim().length > 0))
  ) {
    return true;
  }
  for (const child of reader.childrenOf(nodeId)) {
    if (subtreeHasTrivia(reader, child)) return true;
  }
  return false;
}

function printSubtreeWithTrivia(
  reader: DocReader,
  nodeId: NodeId,
  trailingComma = false,
): string {
  return sharedDecoder.decode(
    printJsonDirtySubtree(reader, nodeId, {
      indent: 2,
      includeSelfTrivia: true,
      trailingComma,
    }),
  );
}

function indentLines(text: string, indent: string): string {
  return text
    .split('\n')
    .map((line) => indent + line)
    .join('\n');
}

function indentContinuationLines(text: string, indent: string): string {
  return text
    .split('\n')
    .map((line, index) => (index === 0 || line.length === 0 ? line : indent + line))
    .join('\n');
}

// ---------------------------------------------------------------------------
// Clipboard export (copy)
// ---------------------------------------------------------------------------

function formatTsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') {
    if (/[\t\r\n]/.test(val)) return JSON.stringify(val);
    return val;
  }
  if (
    typeof val === 'number' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint'
  ) {
    return String(val);
  }
  if (typeof val === 'object') {
    try {
      return stringifyJsonValueLossless(val);
    } catch {
      return '';
    }
  }
  return String(val);
}

function buildCellsPayload(
  reader: DocReader,
  sel: CellSelection,
  viewState?: JsonViewStateStore | JsonTableConfig,
): JsonClipboardPayload | null {
  const model = buildProjectedTableModel(reader, sel.containerId, viewState);
  const rowIds = [...model.rowIds].filter(
    (id) => reader.exists(id) && isJsonObject(reader, id),
  );
  const colKeys = model.columns.map((column) => column.key);

  const rowStart = rowIds.indexOf(sel.anchor.rowId);
  const rowEnd = rowIds.indexOf(sel.focus.rowId);
  const colStart = colKeys.indexOf(sel.anchor.colKey);
  const colEnd = colKeys.indexOf(sel.focus.colKey);
  if (rowStart < 0 || rowEnd < 0 || colStart < 0 || colEnd < 0) {
    return null;
  }

  const rMin = Math.min(rowStart, rowEnd);
  const rMax = Math.max(rowStart, rowEnd);
  const cMin = Math.min(colStart, colEnd);
  const cMax = Math.max(colStart, colEnd);

  const subtrees: SerializedSubtree[] = [];
  const matrix: unknown[][] = [];
  const cellNodeMatrix: Array<Array<NodeId | undefined>> = [];

  for (let r = rMin; r <= rMax; r++) {
    const rowId = rowIds[r];
    if (rowId === undefined) continue;
    const rowValues: unknown[] = [];
    const rowCellIds: Array<NodeId | undefined> = [];
    for (let c = cMin; c <= cMax; c++) {
      const colKey = colKeys[c];
      if (colKey === undefined || colKey === TABLE_EXTRA_COL) {
        rowValues.push(null);
        rowCellIds.push(undefined);
        continue;
      }
      const cellNodeId = model.getCellNodeId(rowId, colKey);
      if (
        cellNodeId !== undefined &&
        cellNodeId !== NONE_ID &&
        reader.exists(cellNodeId)
      ) {
        let value: unknown;
        if (colKey === TABLE_MAP_KEY_COL) {
          value = readJsonKey(reader, cellNodeId);
        } else {
          value = materializeJsonValue(reader, cellNodeId);
        }
        rowValues.push(value);
        rowCellIds.push(cellNodeId);
        subtrees.push(serializeSubtreePortable(reader, cellNodeId));
      } else {
        rowValues.push(null);
        rowCellIds.push(undefined);
      }
    }
    matrix.push(rowValues);
    cellNodeMatrix.push(rowCellIds);
  }

  if (subtrees.length === 0 || matrix.length === 0) return null;

  const rowCount = matrix.length;
  const colCount = matrix[0]?.length ?? 0;
  if (colCount === 0) return null;

  const tsv = matrix
    .map((row) => row.map((cell) => formatTsvCell(cell)).join('\t'))
    .join('\n');

  const hasAnyTrivia = cellNodeMatrix.some((row) =>
    row.some((id) => id !== undefined && subtreeHasTrivia(reader, id)),
  );
  let jsonText: string;
  if (hasAnyTrivia) {
    const printCell = (
      id: NodeId | undefined,
      trailingComma = false,
    ): string =>
      id === undefined
        ? `null${trailingComma ? ',' : ''}`
        : printSubtreeWithTrivia(reader, id, trailingComma);
    if (rowCount === 1 && colCount === 1) {
      jsonText = printCell(cellNodeMatrix[0]?.[0]);
    } else if (rowCount === 1) {
      const row = cellNodeMatrix[0] ?? [];
      jsonText =
        '[\n' +
        row
          .map((id, index) =>
            indentLines(
              printCell(id, index < row.length - 1),
              '  ',
            ),
          )
          .join('\n') +
        '\n]';
    } else if (colCount === 1) {
      jsonText =
        '[\n' +
        cellNodeMatrix
          .map((row, index) =>
            indentLines(
              printCell(row[0], index < cellNodeMatrix.length - 1),
              '  ',
            ),
          )
          .join('\n') +
        '\n]';
    } else {
      jsonText =
        '[\n' +
        cellNodeMatrix
          .map((row, rowIndex) => {
            const rowText =
              '[\n' +
              row
                .map((id, colIndex) =>
                  indentLines(
                    printCell(id, colIndex < row.length - 1),
                    '    ',
                  ),
                )
                .join('\n') +
              '\n  ]';
            return indentLines(
              rowIndex < cellNodeMatrix.length - 1
                ? rowText + ','
                : rowText,
              '  ',
            );
          })
          .join('\n') +
        '\n]';
    }
  } else if (rowCount === 1 && colCount === 1) {
    jsonText = stringifyJsonValueLossless(matrix[0]?.[0] ?? null, 2);
  } else if (rowCount === 1) {
    jsonText = stringifyJsonValueLossless(matrix[0] ?? [], 2);
  } else if (colCount === 1) {
    jsonText = stringifyJsonValueLossless(
      matrix.map((row) => row[0] ?? null),
      2,
    );
  } else {
    jsonText = stringifyJsonValueLossless(matrix, 2);
  }

  return {
    mime: TYPETREE_CLIPBOARD_MIME,
    version: 1,
    subtrees,
    sourceKind: 'cells',
    tsv,
    jsonText,
  };
}

function buildArrayTsv(
  reader: DocReader,
  arrayId: NodeId,
): string | undefined {
  const kidIds = childIdsOf(reader, arrayId);
  if (kidIds.length === 0) return undefined;

  const allObjects = kidIds.every((id) => isJsonObject(reader, id));
  if (allObjects) {
    const columns = deriveTableColumns(reader, arrayId);
    if (columns.length === 0) return undefined;
    const lines: string[] = [
      columns.map((col) => formatTsvCell(col)).join('\t'),
    ];
    for (const rowId of kidIds) {
      const pairs = mappingPairsOf(reader, rowId);
      const cells = columns.map((col) => {
        const pair = pairs.find((p) => p.key === col);
        if (pair === undefined) return '';
        return formatTsvCell(materializeJsonValue(reader, pair.valueId));
      });
      lines.push(cells.join('\t'));
    }
    return lines.join('\n');
  }

  const allScalars = kidIds.every(
    (id) => reader.kind(id) === NodeKind.Scalar,
  );
  if (allScalars) {
    return kidIds
      .map((id) => formatTsvCell(materializeJsonValue(reader, id)))
      .join('\n');
  }

  return undefined;
}

function buildMappingEntriesPayload(
  reader: DocReader,
  mappingId: NodeId,
  nodeIds: readonly NodeId[],
): JsonClipboardPayload | null {
  const pairs = mappingPairsOf(reader, mappingId);
  const selected = new Map<number, (typeof pairs)[number]>();
  for (const id of nodeIds) {
    const pair = pairs.find((p) => p.keyId === id || p.valueId === id);
    if (pair === undefined) continue;
    selected.set(pair.pairIndex, pair);
  }
  if (selected.size === 0) return null;

  const entries = Array.from(selected.values()).sort(
    (a, b) => a.pairIndex - b.pairIndex,
  );

  const subtrees: SerializedSubtree[] = [];
  const obj: Record<string, unknown> = {};
  const tsvLines: string[] = [];
  let hasAnyTrivia = false;

  for (const pair of entries) {
    if (
      !hasAnyTrivia &&
      (subtreeHasTrivia(reader, pair.keyId) ||
        subtreeHasTrivia(reader, pair.valueId))
    ) {
      hasAnyTrivia = true;
    }
    subtrees.push(
      serializeSubtreePortable(reader, pair.keyId),
      serializeSubtreePortable(reader, pair.valueId),
    );
    const value = materializeJsonValue(reader, pair.valueId);
    Object.defineProperty(obj, pair.key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    tsvLines.push(`${formatTsvCell(pair.key)}\t${formatTsvCell(value)}`);
  }

  let jsonText: string;
  if (hasAnyTrivia) {
    const members = entries.map((pair, index) => {
      const keyText = printSubtreeWithTrivia(reader, pair.keyId);
      const valueText = printSubtreeWithTrivia(
        reader,
        pair.valueId,
        index < entries.length - 1,
      );
      const keyTrailing = reader.triviaOf(pair.keyId)?.trailing?.trim();
      const sep =
        keyTrailing !== undefined && keyTrailing.startsWith('//')
          ? '\n  : '
          : ': ';
      return (
        indentLines(keyText, '  ') +
        sep +
        indentContinuationLines(valueText, '  ')
      );
    });
    jsonText = `{\n${members.join('\n')}\n}`;
  } else {
    jsonText = stringifyJsonValueLossless(obj, 2);
  }

  return {
    mime: TYPETREE_CLIPBOARD_MIME,
    version: 1,
    subtrees,
    sourceKind: 'mapping-entries',
    tsv: tsvLines.join('\n'),
    jsonText,
  };
}

function sortDocumentOrder(reader: DocReader, ids: readonly NodeId[]): NodeId[] {
  if (ids.length <= 1) return ids.slice();
  const wanted = new Set(ids);
  const rank = new Map<NodeId, number>();
  const rootId = reader.rootId;
  if (rootId !== NONE_ID && reader.exists(rootId)) {
    let counter = 0;
    const stack: NodeId[] = [rootId];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (wanted.has(current)) rank.set(current, counter++);
      if (rank.size === wanted.size) break;
      const kids = childIdsOf(reader, current);
      for (let i = kids.length - 1; i >= 0; i--) {
        const kid = kids[i];
        if (kid !== undefined) stack.push(kid);
      }
    }
  }
  return ids.slice().sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra === undefined && rb === undefined) return 0;
    if (ra === undefined) return 1;
    if (rb === undefined) return -1;
    return ra - rb;
  });
}

function buildNodesPayload(
  reader: DocReader,
  rawNodeIds: readonly NodeId[],
): JsonClipboardPayload | null {
  const nodes = sortDocumentOrder(
    reader,
    filterTopLevelNodes(reader, rawNodeIds),
  );
  if (nodes.length === 0) return null;

  const first = nodes[0]!;
  const parentId = reader.parent(first);
  const sharedMappingParent =
    parentId !== NONE_ID &&
    reader.exists(parentId) &&
    isJsonObject(reader, parentId) &&
    nodes.every((id) => reader.parent(id) === parentId);

  if (sharedMappingParent) {
    const anyKey = nodes.some((id) => (reader.flags(id) & FLAG_IS_KEY) !== 0);
    if (anyKey || nodes.length > 1) {
      return buildMappingEntriesPayload(reader, parentId, nodes);
    }
  }

  const subtrees = nodes.map((id) => serializeSubtreePortable(reader, id));
  const values = nodes.map((id) => materializeJsonValue(reader, id));
  const hasAnyTrivia = nodes.some((id) => subtreeHasTrivia(reader, id));
  let jsonText: string;
  if (hasAnyTrivia) {
    const printed = nodes.map((id, index) =>
      printSubtreeWithTrivia(reader, id, index < nodes.length - 1),
    );
    if (printed.length === 1) {
      jsonText = printed[0]!;
    } else {
      jsonText =
        '[\n' +
        printed.map((text) => indentLines(text, '  ')).join('\n') +
        '\n]';
    }
  } else {
    jsonText =
      nodes.length === 1
        ? stringifyJsonValueLossless(values[0], 2)
        : stringifyJsonValueLossless(values, 2);
  }

  let tsv: string | undefined;
  if (nodes.length === 1) {
    const only = nodes[0]!;
    if (isJsonArray(reader, only)) {
      tsv = buildArrayTsv(reader, only);
    }
  } else {
    const allObjects = values.every(
      (value) =>
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value),
    );
    const separator = allObjects ? '\n' : '\t';
    tsv = values.map((value) => formatTsvCell(value)).join(separator);
  }

  return {
    mime: TYPETREE_CLIPBOARD_MIME,
    version: 1,
    subtrees,
    sourceKind: 'nodes',
    ...(tsv !== undefined ? { tsv } : {}),
    jsonText,
  };
}

export function buildClipboardPayload(
  reader: DocReader,
  selection: SemanticSelection | null,
  viewState?: JsonViewStateStore | JsonTableConfig,
): JsonClipboardPayload | null {
  if (selection === null) return null;
  if (selection.type === 'slot') return null;

  if (selection.type === 'cells') {
    return buildCellsPayload(reader, selection, viewState);
  }

  let nodeIds: readonly NodeId[];
  if (selection.type === 'nodes') {
    nodeIds = selection.nodeIds;
  } else if (selection.type === 'text') {
    nodeIds = [selection.nodeId];
  } else {
    return null;
  }

  return buildNodesPayload(reader, nodeIds);
}

// ---------------------------------------------------------------------------
// Clipboard import (parse)
// ---------------------------------------------------------------------------

interface ParsedClipboard {
  readonly subtrees: readonly SerializedSubtree[];
  readonly isMappingEntries: boolean;
}

function parseClipboardWithMeta(
  store: DocStore,
  text: string,
): ParsedClipboard | null {
  if (text.length === 0) return null;

  // Tier 1: TypeTree portable IR envelope.
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    parsedJson = undefined;
  }
  if (
    parsedJson !== null &&
    typeof parsedJson === 'object' &&
    !Array.isArray(parsedJson)
  ) {
    const envelope = parsedJson as Record<string, unknown>;
    if (
      envelope.mime === TYPETREE_CLIPBOARD_MIME &&
      envelope.version === 1 &&
      Array.isArray(envelope.subtrees) &&
      envelope.subtrees.length > 0 &&
      envelope.subtrees.every((sub) => isValidSerializedSubtree(sub))
    ) {
      const subtrees = (envelope.subtrees as SerializedSubtree[]).map((sub) =>
        cloneSerializedWithFreshIds(store, sub),
      );
      const isMappingEntries =
        envelope.sourceKind === 'mapping-entries' &&
        subtrees.length >= 2 &&
        subtrees.length % 2 === 0 &&
        subtrees.every((sub, i) => i % 2 !== 0 || (sub.flags & FLAG_IS_KEY) !== 0);
      return { subtrees, isMappingEntries };
    }
  }

  // Tier 2: JSON / JSONC through the core JSONC parser (preserves comments).
  try {
    const parsed = parseJsoncWithMeta(sharedEncoder.encode(text));
    if (
      parsed.rootId !== NONE_ID &&
      !parsed.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
    ) {
      const subReader = new DocReader({
        tape: parsed.tape,
        rootId: parsed.rootId,
        sourceBytes: parsed.sourceBytes,
        keys: parsed.keys,
        baseTrivia: parsed.trivia,
      });
      const subtree = convertSubtreeToSerialized(
        store,
        subReader,
        parsed.rootId,
      );
      return { subtrees: [subtree], isMappingEntries: false };
    }
  } catch {
    // Fall through to plain text.
  }

  // Tier 3: Plain text fallback.
  return {
    subtrees: [
      allocJsonScalarSubtree(store, ScalarSubKind.String, text, false),
    ],
    isMappingEntries: false,
  };
}

export function parseClipboardInput(
  store: DocStore,
  text: string,
): readonly SerializedSubtree[] | null {
  return parseClipboardWithMeta(store, text)?.subtrees ?? null;
}

// ---------------------------------------------------------------------------
// Clipboard paste (single atomic Transaction)
// ---------------------------------------------------------------------------

function singleNode(nodeId: NodeId): NodeSelection {
  return {
    type: 'nodes',
    anchorId: nodeId,
    focusId: nodeId,
    nodeIds: [nodeId],
  };
}

function rangeNodes(nodeIds: readonly NodeId[]): NodeSelection {
  const ids = nodeIds.slice();
  const first = ids[0] ?? NONE_ID;
  const last = ids[ids.length - 1] ?? NONE_ID;
  return {
    type: 'nodes',
    anchorId: first,
    focusId: last,
    nodeIds: ids,
  };
}

function selectionForValues(valueIds: readonly NodeId[]): NodeSelection {
  if (valueIds.length === 1) return singleNode(valueIds[0]!);
  return rangeNodes(valueIds);
}

function insertedValueSelection(entries: readonly SerializedSubtree[]): NodeSelection {
  const valueIds: NodeId[] = [];
  for (let i = 1; i < entries.length; i += 2) {
    const sub = entries[i];
    if (sub !== undefined) valueIds.push(sub.id);
  }
  if (valueIds.length === 0) {
    const first = entries[0];
    return singleNode(first !== undefined ? first.id : NONE_ID);
  }
  return selectionForValues(valueIds);
}

function insertedNodeSelection(entries: readonly SerializedSubtree[]): NodeSelection {
  const ids = entries.map((sub) => sub.id);
  if (ids.length === 1) return singleNode(ids[0]!);
  return rangeNodes(ids);
}

function ensureUniqueMappingEntries(
  store: DocStore,
  reader: DocReader,
  mappingId: NodeId,
  entries: readonly SerializedSubtree[],
): SerializedSubtree[] {
  const usedKeys = new Set<string>();
  if (
    mappingId !== NONE_ID &&
    reader.exists(mappingId) &&
    isJsonObject(reader, mappingId)
  ) {
    for (const pair of mappingPairsOf(reader, mappingId)) {
      usedKeys.add(pair.key);
    }
  }

  const out: SerializedSubtree[] = [];
  for (let i = 0; i + 1 < entries.length; i += 2) {
    const keySub = entries[i]!;
    const valueSub = entries[i + 1]!;
    const baseKey = typeof keySub.raw === 'string' ? keySub.raw : 'key';
    const uniqueKey = generateUniqueKey(reader, mappingId, baseKey, usedKeys);
    usedKeys.add(uniqueKey);

    if (uniqueKey !== baseKey) {
      const nextKey: MutableSerializedSubtree = {
        id: keySub.id,
        kind: keySub.kind,
        subKind: keySub.subKind,
        flags: keySub.flags,
        typeExt: keySub.typeExt,
        spanStart: keySub.spanStart,
        spanEnd: keySub.spanEnd,
        children: keySub.children,
        raw: uniqueKey,
        keyId: store.reader.keys.intern(uniqueKey),
      };
      if (keySub.attrs !== undefined) nextKey.attrs = keySub.attrs;
      if (keySub.trivia !== undefined) nextKey.trivia = keySub.trivia;
      out.push(nextKey, valueSub);
    } else {
      out.push(keySub, valueSub);
    }
  }
  return out;
}

function buildSlotPasteTransaction(
  store: DocStore,
  slot: SlotSelection,
  subtrees: readonly SerializedSubtree[],
  isMappingEntries: boolean,
  selectionBefore: SemanticSelection | null,
): Transaction | null {
  const reader = store.reader;
  const parentId = slot.parentId;
  if (
    parentId === NONE_ID ||
    !reader.exists(parentId) ||
    (!isJsonObject(reader, parentId) && !isJsonArray(reader, parentId))
  ) {
    return null;
  }

  const count = reader.childCount(parentId);
  let rawIndex = Number.isFinite(slot.index) ? Math.trunc(slot.index) : 0;
  if (rawIndex < 0) rawIndex = 0;

  if (isJsonObject(reader, parentId)) {
    const insertIndex =
      rawIndex % 2 === 1
        ? Math.min(count, rawIndex + 1)
        : Math.min(count, rawIndex);

    let toInsert: SerializedSubtree[];
    if (isMappingEntries) {
      toInsert = ensureUniqueMappingEntries(
        store,
        reader,
        parentId,
        subtrees,
      );
    } else {
      const usedKeys = new Set<string>();
      for (const pair of mappingPairsOf(reader, parentId)) {
        usedKeys.add(pair.key);
      }
      const baseKey = slot.fieldKey ?? 'key';
      toInsert = [];
      for (const sub of subtrees) {
        const uniqueKey = generateUniqueKey(
          reader,
          parentId,
          baseKey,
          usedKeys,
        );
        usedKeys.add(uniqueKey);
        toInsert.push(allocJsonKeySubtree(store, uniqueKey), sub);
      }
    }

    const step: Step = {
      type: 'SpliceChildren',
      parentId,
      index: insertIndex,
      deleteCount: 0,
      insert: toInsert,
    };
    return {
      steps: [step],
      selectionBefore,
      selectionAfter: insertedValueSelection(toInsert),
      label: 'Paste',
    };
  }

  const insertIndex = Math.max(0, Math.min(count, rawIndex));
  const toInsert: readonly SerializedSubtree[] = isMappingEntries
    ? [allocJsonContainerSubtree(store, NodeKind.Mapping, subtrees)]
    : subtrees;
  const step: Step = {
    type: 'SpliceChildren',
    parentId,
    index: insertIndex,
    deleteCount: 0,
    insert: toInsert,
  };
  return {
    steps: [step],
    selectionBefore,
    selectionAfter: insertedNodeSelection(toInsert),
    label: 'Paste',
  };
}

interface CellPasteTarget {
  readonly rowId: NodeId;
  readonly colKey: string;
}

function cellCoordKey(rowId: NodeId, colKey: string): string {
  return `${rowId}:${colKey}`;
}

function keyTextFromSubtree(sub: SerializedSubtree): string {
  if ((sub.flags & FLAG_IS_KEY) !== 0) return sub.raw ?? '';
  if (sub.kind === NodeKind.Scalar) {
    if (sub.subKind === ScalarSubKind.String) {
      return unquoteJsonString(sub.raw ?? '');
    }
    return sub.raw ?? '';
  }
  return '';
}

function isTypeTreeIrEnvelopeText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      return false;
    }
    const rec = parsed as Record<string, unknown>;
    return (
      rec.mime === TYPETREE_CLIPBOARD_MIME &&
      rec.version === 1 &&
      Array.isArray(rec.subtrees)
    );
  } catch {
    return false;
  }
}

function isJsonContainerLiteralText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object';
  } catch {
    return false;
  }
}

function parseDelimitedGrid(text: string, delimiter: '\t' | ','): string[][] {
  if (text.length === 0) return [];
  let src = text;
  if (src.endsWith('\r\n')) {
    src = src.slice(0, -2);
  } else if (src.endsWith('\n') || src.endsWith('\r')) {
    src = src.slice(0, -1);
  }
  if (src.length === 0) return [['']];

  const grid: string[][] = [];
  let row: string[] = [];
  let field = '';
  let rawField = '';
  let wasQuoted = false;
  let inQuotes = false;
  let atFieldStart = true;

  const pushField = (): void => {
    if (wasQuoted) {
      try {
        const parsed: unknown = JSON.parse(rawField);
        if (typeof parsed === 'string') {
          row.push(rawField);
        } else {
          row.push(JSON.stringify(field));
        }
      } catch {
        row.push(JSON.stringify(field));
      }
    } else {
      row.push(field);
    }
    field = '';
    rawField = '';
    wasQuoted = false;
    inQuotes = false;
    atFieldStart = true;
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < src.length && src[i + 1] === '"') {
          field += '"';
          rawField += '""';
          i += 2;
          continue;
        }
        rawField += '"';
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      rawField += ch;
      i += 1;
      continue;
    }

    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      wasQuoted = true;
      atFieldStart = false;
      rawField += '"';
      i += 1;
      continue;
    }

    if (ch === delimiter) {
      pushField();
      i += 1;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < src.length && src[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      pushField();
      grid.push(row);
      row = [];
      continue;
    }

    field += ch;
    rawField += ch;
    atFieldStart = false;
    i += 1;
  }

  pushField();
  grid.push(row);
  return grid;
}

function detectTabularGrid(
  text: string,
  selection: CellSelection,
): string[][] | null {
  if (text.length === 0) return null;
  if (isTypeTreeIrEnvelopeText(text)) return null;
  if (isJsonContainerLiteralText(text)) return null;

  if (text.includes('\t')) {
    return parseDelimitedGrid(text, '\t');
  }
  if (text.includes('\n') || text.includes('\r')) {
    const csv = parseDelimitedGrid(text, ',');
    const firstWidth = csv[0]?.length ?? 0;
    if (
      csv.length >= 2 &&
      firstWidth >= 2 &&
      csv.every((row) => row.length === firstWidth)
    ) {
      return csv;
    }
    return parseDelimitedGrid(text, '\t');
  }
  if (selection.anchor.colKey !== selection.focus.colKey && text.includes(',')) {
    return parseDelimitedGrid(text, ',');
  }
  return null;
}

function buildCellsPasteTransaction(
  store: DocStore,
  selection: CellSelection,
  subtrees: readonly SerializedSubtree[],
  isMappingEntries: boolean,
  viewState?: JsonViewStateStore | JsonTableConfig,
): Transaction | null {
  const reader = store.reader;
  const containerId = selection.containerId;
  if (containerId === NONE_ID || !reader.exists(containerId)) return null;
  const model = buildProjectedTableModel(reader, containerId, viewState);
  const rows = [...model.rowIds];
  const cols = model.columns.map((column) => column.key);
  const rowStart = rows.indexOf(selection.anchor.rowId);
  const rowEnd = rows.indexOf(selection.focus.rowId);
  const colStart = cols.indexOf(selection.anchor.colKey);
  const colEnd = cols.indexOf(selection.focus.colKey);
  if (rowStart < 0 || rowEnd < 0 || colStart < 0 || colEnd < 0) {
    return null;
  }
  const rMin = Math.min(rowStart, rowEnd);
  const rMax = Math.max(rowStart, rowEnd);
  const cMin = Math.min(colStart, colEnd);
  const cMax = Math.max(colStart, colEnd);

  const targetList: CellPasteTarget[] = [];
  for (let r = rMin; r <= rMax; r++) {
    const rowId = rows[r];
    if (rowId === undefined) continue;
    for (let c = cMin; c <= cMax; c++) {
      const colKey = cols[c];
      if (colKey === undefined || colKey === TABLE_EXTRA_COL) continue;
      targetList.push({ rowId, colKey });
    }
  }
  if (targetList.length === 0) return null;

  const steps: Step[] = [];
  const replacedIds = new Map<NodeId, NodeId>();
  const newCellIds = new Map<string, NodeId>();
  const pendingGhosts = new Map<NodeId, SerializedSubtree[]>();
  const mapPairsForPaste = isJsonObject(reader, containerId)
    ? mappingPairsOf(reader, containerId)
    : [];
  const usedMapKeysForPaste = new Set(
    mapPairsForPaste.map((entry) => entry.key),
  );

  for (let i = 0; i < targetList.length; i++) {
    const target = targetList[i]!;

    if (target.colKey === TABLE_MAP_KEY_COL) {
      if (!isJsonObject(reader, containerId) || isMappingEntries) continue;
      const keyNodeId = model.getCellNodeId(
        target.rowId,
        TABLE_MAP_KEY_COL,
      );
      if (
        keyNodeId === undefined ||
        keyNodeId === NONE_ID ||
        !reader.exists(keyNodeId)
      ) {
        continue;
      }
      const pair = mapPairsForPaste.find((entry) => entry.keyId === keyNodeId);
      if (pair === undefined) continue;
      const base =
        subtrees.length === targetList.length
          ? subtrees[i]!
          : subtrees[0]!;
      const keyText = keyTextFromSubtree(base);
      const validation = validateKeyInput(keyText, usedMapKeysForPaste, {
        allowEmpty: false,
        allowDuplicate: false,
        currentKey: pair.key,
      });
      if (!validation.ok) continue;
      if (keyText !== pair.key) {
        usedMapKeysForPaste.delete(pair.key);
        usedMapKeysForPaste.add(keyText);
        steps.push({
          type: 'SetScalar',
          nodeId: keyNodeId,
          value: keyText,
          subKind: ScalarSubKind.String,
        });
      }
      newCellIds.set(cellCoordKey(target.rowId, target.colKey), keyNodeId);
      continue;
    }

    let freshSub: SerializedSubtree;
    if (isMappingEntries) {
      const children = subtrees.map((sub) =>
        cloneSerializedWithFreshIds(store, sub),
      );
      freshSub = allocJsonContainerSubtree(store, NodeKind.Mapping, children);
    } else {
      const base =
        subtrees.length === targetList.length
          ? subtrees[i]!
          : subtrees[0]!;
      freshSub = cloneSerializedWithFreshIds(store, base);
    }

    const existingCellId = model.getCellNodeId(target.rowId, target.colKey);
    if (
      existingCellId !== undefined &&
      existingCellId !== NONE_ID &&
      reader.exists(existingCellId)
    ) {
      const parentId = reader.parent(existingCellId);
      if (parentId === NONE_ID || !reader.exists(parentId)) continue;
      const kids = childIdsOf(reader, parentId);
      const childIdx = kids.indexOf(existingCellId);
      if (childIdx < 0) continue;
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: childIdx,
        deleteCount: 1,
        insert: [freshSub],
      });
      replacedIds.set(existingCellId, freshSub.id);
      newCellIds.set(cellCoordKey(target.rowId, target.colKey), freshSub.id);
    } else if (isJsonObject(reader, target.rowId)) {
      const keySub = allocJsonKeySubtree(store, target.colKey);
      const list = pendingGhosts.get(target.rowId) ?? [];
      list.push(keySub, freshSub);
      pendingGhosts.set(target.rowId, list);
      newCellIds.set(cellCoordKey(target.rowId, target.colKey), freshSub.id);
    }
  }

  for (const [rowId, insert] of pendingGhosts) {
    steps.push({
      type: 'SpliceChildren',
      parentId: rowId,
      index: reader.childCount(rowId),
      deleteCount: 0,
      insert,
    });
  }

  if (steps.length === 0) return null;

  const remapCoord = (coord: CellCoord): CellCoord => {
    if (coord.colKey === TABLE_EXTRA_COL) {
      return { rowId: coord.rowId, colKey: coord.colKey };
    }
    const freshlyInserted = newCellIds.get(
      cellCoordKey(coord.rowId, coord.colKey),
    );
    if (freshlyInserted !== undefined) {
      return {
        rowId: coord.rowId,
        colKey: coord.colKey,
        cellNodeId: freshlyInserted,
      };
    }
    if (coord.cellNodeId !== undefined) {
      const next = replacedIds.get(coord.cellNodeId);
      if (next !== undefined) {
        return { ...coord, cellNodeId: next };
      }
    }
    return { ...coord };
  };

  const selectionAfter: CellSelection = {
    type: 'cells',
    containerId,
    anchor: remapCoord(selection.anchor),
    focus: remapCoord(selection.focus),
  };

  return {
    steps,
    selectionBefore: selection,
    selectionAfter,
    label: 'Paste',
  };
}

function buildTabularCellsPasteTransaction(
  store: DocStore,
  selection: CellSelection,
  grid: readonly (readonly string[])[],
  viewState?: JsonViewStateStore | JsonTableConfig,
): Transaction | null {
  if (grid.length === 0) return null;
  const reader = store.reader;
  const containerId = selection.containerId;
  if (
    containerId === NONE_ID ||
    !reader.exists(containerId) ||
    (!isJsonObject(reader, containerId) && !isJsonArray(reader, containerId))
  ) {
    return null;
  }
  const model = buildProjectedTableModel(reader, containerId, viewState);
  const rows = [...model.rowIds];
  const cols = model.columns.map((column) => column.key);
  const anchorRow = rows.indexOf(selection.anchor.rowId);
  const focusRow = rows.indexOf(selection.focus.rowId);
  const anchorCol = cols.indexOf(selection.anchor.colKey);
  const focusCol = cols.indexOf(selection.focus.colKey);
  if (anchorRow < 0 || focusRow < 0 || anchorCol < 0 || focusCol < 0) {
    return null;
  }
  const rMin = Math.min(anchorRow, focusRow);
  const cMin = Math.min(anchorCol, focusCol);
  const isMap = isJsonObject(reader, containerId);
  const mapPairs = isMap ? mappingPairsOf(reader, containerId) : [];
  const existingMapKeys = new Set(mapPairs.map((pair) => pair.key));

  const steps: Step[] = [];
  const newCellIds = new Map<string, NodeId>();
  const pendingGhosts = new Map<NodeId, SerializedSubtree[]>();
  let firstWritten: CellPasteTarget | undefined;
  let lastWritten: CellPasteTarget | undefined;

  const recordWritten = (target: CellPasteTarget): void => {
    if (firstWritten === undefined) firstWritten = target;
    lastWritten = target;
  };

  const maxRows = Math.min(grid.length, rows.length - rMin);
  for (let dr = 0; dr < maxRows; dr++) {
    const rowCells = grid[dr]!;
    const rowId = rows[rMin + dr]!;
    const maxCols = Math.min(rowCells.length, cols.length - cMin);
    for (let dc = 0; dc < maxCols; dc++) {
      const colKey = cols[cMin + dc]!;
      if (colKey === TABLE_EXTRA_COL) continue;
      const cellText = rowCells[dc]!;
      const target: CellPasteTarget = { rowId, colKey };

      if (colKey === TABLE_MAP_KEY_COL) {
        if (!isMap) continue;
        const keyNodeId = model.getCellNodeId(rowId, TABLE_MAP_KEY_COL);
        if (
          keyNodeId === undefined ||
          keyNodeId === NONE_ID ||
          !reader.exists(keyNodeId)
        ) {
          continue;
        }
        const pair = mapPairs.find((entry) => entry.keyId === keyNodeId);
        if (pair === undefined) continue;
        const parsedKey = parseLooseScalar(cellText);
        const keyText =
          typeof parsedKey.value === 'string'
            ? parsedKey.value
            : String(parsedKey.value);
        const validation = validateKeyInput(keyText, existingMapKeys, {
          allowEmpty: false,
          allowDuplicate: false,
          currentKey: pair.key,
        });
        if (!validation.ok) continue;
        if (keyText !== pair.key) {
          existingMapKeys.delete(pair.key);
          existingMapKeys.add(keyText);
          steps.push({
            type: 'SetScalar',
            nodeId: keyNodeId,
            value: keyText,
            subKind: ScalarSubKind.String,
          });
        }
        newCellIds.set(cellCoordKey(rowId, colKey), keyNodeId);
        recordWritten(target);
        continue;
      }

      const parsed = parseLooseScalar(cellText);
      const fresh = allocJsonScalarSubtree(
        store,
        parsed.subKind,
        parsed.raw,
        true,
      );
      const existingCellId = model.getCellNodeId(rowId, colKey);
      if (
        existingCellId !== undefined &&
        existingCellId !== NONE_ID &&
        reader.exists(existingCellId)
      ) {
        const parentId = reader.parent(existingCellId);
        if (parentId === NONE_ID || !reader.exists(parentId)) continue;
        const kids = childIdsOf(reader, parentId);
        const childIdx = kids.indexOf(existingCellId);
        if (childIdx < 0) continue;
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: childIdx,
          deleteCount: 1,
          insert: [fresh],
        });
        newCellIds.set(cellCoordKey(rowId, colKey), fresh.id);
        recordWritten(target);
      } else if (isJsonObject(reader, rowId)) {
        const keySub = allocJsonKeySubtree(store, colKey);
        const list = pendingGhosts.get(rowId) ?? [];
        list.push(keySub, fresh);
        pendingGhosts.set(rowId, list);
        newCellIds.set(cellCoordKey(rowId, colKey), fresh.id);
        recordWritten(target);
      }
    }
  }

  for (const [rowId, insert] of pendingGhosts) {
    steps.push({
      type: 'SpliceChildren',
      parentId: rowId,
      index: reader.childCount(rowId),
      deleteCount: 0,
      insert,
    });
  }

  if (steps.length === 0 || firstWritten === undefined) return null;
  const endWritten = lastWritten ?? firstWritten;
  const coordAt = (target: CellPasteTarget): CellCoord => {
    const cellNodeId = newCellIds.get(cellCoordKey(target.rowId, target.colKey));
    return cellNodeId !== undefined
      ? { rowId: target.rowId, colKey: target.colKey, cellNodeId }
      : { rowId: target.rowId, colKey: target.colKey };
  };
  const selectionAfter: CellSelection = {
    type: 'cells',
    containerId,
    anchor: coordAt(firstWritten),
    focus: coordAt(endWritten),
  };

  return {
    steps,
    selectionBefore: selection,
    selectionAfter,
    label: 'Paste',
  };
}

function buildNodePasteTransaction(
  store: DocStore,
  nodeIds: readonly NodeId[],
  focusId: NodeId,
  subtrees: readonly SerializedSubtree[],
  isMappingEntries: boolean,
  selectionBefore: SemanticSelection,
): Transaction | null {
  const reader = store.reader;
  const targets = sortDocumentOrder(
    reader,
    filterTopLevelNodes(reader, nodeIds),
  );
  if (targets.length === 0) return null;

  if (targets.length === 1 && targets[0] === reader.rootId) {
    const rootId = reader.rootId;
    if (isJsonObject(reader, rootId) || isJsonArray(reader, rootId)) {
      return buildSlotPasteTransaction(
        store,
        {
          type: 'slot',
          parentId: rootId,
          index: reader.childCount(rootId),
        },
        subtrees,
        isMappingEntries,
        selectionBefore,
      );
    }
    if (
      !isMappingEntries &&
      subtrees.length === 1 &&
      subtrees[0]!.kind === NodeKind.Scalar
    ) {
      const only = subtrees[0]!;
      const step: Step = {
        type: 'SetScalar',
        nodeId: rootId,
        value: only.raw ?? 'null',
        subKind: only.subKind as ScalarSubKind,
      };
      return {
        steps: [step],
        selectionBefore,
        selectionAfter: singleNode(rootId),
        label: 'Paste',
      };
    }
    return null;
  }

  const parentId = reader.parent(focusId);
  if (parentId === NONE_ID || !reader.exists(parentId)) return null;

  if (isJsonArray(reader, parentId)) {
    const kids = childIdsOf(reader, parentId);
    let shareParent = targets.every((id) => reader.parent(id) === parentId);
    const indices: number[] = [];
    if (shareParent) {
      for (const id of targets) {
        const idx = kids.indexOf(id);
        if (idx < 0) {
          shareParent = false;
          break;
        }
        indices.push(idx);
      }
    }
    let startIndex = kids.indexOf(focusId);
    let deleteCount = 1;
    if (shareParent && indices.length > 1) {
      const sorted = indices.slice().sort((a, b) => a - b);
      let contiguous = true;
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] !== sorted[i - 1]! + 1) {
          contiguous = false;
          break;
        }
      }
      if (contiguous) {
        startIndex = sorted[0]!;
        deleteCount = sorted.length;
      }
    } else if (shareParent && indices.length === 1) {
      startIndex = indices[0]!;
      deleteCount = 1;
    }
    if (startIndex < 0) return null;

    const toInsert: readonly SerializedSubtree[] = isMappingEntries
      ? [allocJsonContainerSubtree(store, NodeKind.Mapping, subtrees)]
      : subtrees;
    const step: Step = {
      type: 'SpliceChildren',
      parentId,
      index: startIndex,
      deleteCount,
      insert: toInsert,
    };
    return {
      steps: [step],
      selectionBefore,
      selectionAfter: insertedNodeSelection(toInsert),
      label: 'Paste',
    };
  }

  if (isJsonObject(reader, parentId)) {
    const pairs = mappingPairsOf(reader, parentId);
    const pair = pairs.find(
      (p) => p.keyId === focusId || p.valueId === focusId,
    );
    if (pair === undefined) return null;

    if (isMappingEntries) {
      const toInsert = ensureUniqueMappingEntries(
        store,
        reader,
        parentId,
        subtrees,
      );
      const step: Step = {
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex + 2,
        deleteCount: 0,
        insert: toInsert,
      };
      return {
        steps: [step],
        selectionBefore,
        selectionAfter: insertedValueSelection(toInsert),
        label: 'Paste',
      };
    }

    const isKey = (reader.flags(focusId) & FLAG_IS_KEY) !== 0;
    if (isKey) {
      const singleString =
        subtrees.length === 1 &&
        subtrees[0]!.kind === NodeKind.Scalar &&
        subtrees[0]!.subKind === ScalarSubKind.String;
      if (singleString) {
        const raw = subtrees[0]!.raw ?? '';
        const keyText = unquoteJsonString(raw);
        const step: Step = {
          type: 'SetScalar',
          nodeId: focusId,
          value: keyText,
          subKind: ScalarSubKind.String,
        };
        return {
          steps: [step],
          selectionBefore,
          selectionAfter: singleNode(focusId),
          label: 'Paste',
        };
      }

      const usedKeys = new Set<string>();
      for (const p of pairs) usedKeys.add(p.key);
      const toInsert: SerializedSubtree[] = [];
      for (const sub of subtrees) {
        const uniqueKey = generateUniqueKey(
          reader,
          parentId,
          'key',
          usedKeys,
        );
        usedKeys.add(uniqueKey);
        toInsert.push(allocJsonKeySubtree(store, uniqueKey), sub);
      }
      const step: Step = {
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex + 2,
        deleteCount: 0,
        insert: toInsert,
      };
      return {
        steps: [step],
        selectionBefore,
        selectionAfter: insertedValueSelection(toInsert),
        label: 'Paste',
      };
    }

    const first = subtrees[0]!;
    const steps: Step[] = [
      {
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex + 1,
        deleteCount: 1,
        insert: [first],
      },
    ];
    if (subtrees.length > 1) {
      const usedKeys = new Set<string>();
      for (const p of pairs) usedKeys.add(p.key);
      const extras: SerializedSubtree[] = [];
      for (const sub of subtrees.slice(1)) {
        const uniqueKey = generateUniqueKey(
          reader,
          parentId,
          'key',
          usedKeys,
        );
        usedKeys.add(uniqueKey);
        extras.push(allocJsonKeySubtree(store, uniqueKey), sub);
      }
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex + 2,
        deleteCount: 0,
        insert: extras,
      });
    }
    const insertedValueIds = subtrees.map((sub) => sub.id);
    return {
      steps,
      selectionBefore,
      selectionAfter: selectionForValues(insertedValueIds),
      label: 'Paste',
    };
  }

  return null;
}

export function buildPasteTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  clipboardText: string,
  viewState?: JsonViewStateStore | JsonTableConfig,
): Transaction | null {
  const reader = store.reader;

  if (selection !== null && selection.type === 'cells') {
    const grid = detectTabularGrid(clipboardText, selection);
    if (grid !== null && grid.length > 0) {
      return buildTabularCellsPasteTransaction(
        store,
        selection,
        grid,
        viewState,
      );
    }
  }

  const parsed = parseClipboardWithMeta(store, clipboardText);
  if (parsed === null) return null;
  const { subtrees, isMappingEntries } = parsed;
  if (subtrees.length === 0) return null;

  if (selection === null) {
    const rootId = reader.rootId;
    if (
      rootId === NONE_ID ||
      !reader.exists(rootId) ||
      (!isJsonObject(reader, rootId) && !isJsonArray(reader, rootId))
    ) {
      return null;
    }
    return buildSlotPasteTransaction(
      store,
      {
        type: 'slot',
        parentId: rootId,
        index: reader.childCount(rootId),
      },
      subtrees,
      isMappingEntries,
      null,
    );
  }

  if (selection.type === 'slot') {
    return buildSlotPasteTransaction(
      store,
      selection,
      subtrees,
      isMappingEntries,
      selection,
    );
  }

  if (selection.type === 'cells') {
    return buildCellsPasteTransaction(
      store,
      selection,
      subtrees,
      isMappingEntries,
      viewState,
    );
  }

  if (selection.type === 'nodes') {
    return buildNodePasteTransaction(
      store,
      selection.nodeIds,
      selection.focusId,
      subtrees,
      isMappingEntries,
      selection,
    );
  }

  if (selection.type === 'text') {
    return buildNodePasteTransaction(
      store,
      [selection.nodeId],
      selection.nodeId,
      subtrees,
      isMappingEntries,
      selection,
    );
  }

  return null;
}
