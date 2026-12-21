import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  triviaEntriesEqual,
  updateTriviaSlot,
  type CellSelection,
  type DocReader,
  type DocStore,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
  type SerializedSubtree,
  type Step,
  type Transaction,
  type TriviaEntry,
  type TriviaSlot,
  type ViewStateEffect,
} from '@typetree/core';
import {
  VIEW_KEY_LENS_MODE,
  VIEW_KEY_MATRIX_COLS,
  allocJsonContainerSubtree,
  allocJsonKeySubtree,
  allocJsonScalarSubtree,
  childIdsOf,
  cloneJsonKeySubtree,
  encodeJsonCommentPreservingStyle,
  encodeJsonStringLiteral,
  isJsonArray,
  isJsonBigIntLexeme,
  isJsonObject,
  isValidJsonNumber,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  resolveJsonCommentTargets,
  stringifyJsonValueLossless,
  type JsonMappingPair,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';
import {
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  buildProjectedTableModel,
} from '../lenses/projected-table.js';
import { buildDuplicateTableRowsTransaction } from '../lenses/tabular-ops.js';
import { parseScalarInput } from '../codec/scalar-codec.js';

// ---------------------------------------------------------------------------
// Type Selector Metadata
// ---------------------------------------------------------------------------

export type JsonQuickInsertKind =
  | 'null'
  | 'number'
  | 'string'
  | 'boolean'
  | 'array'
  | 'varray'
  | 'object'
  | 'hobject';

export type JsonSwitchTargetKind =
  | 'null'
  | 'boolean'
  | 'number'
  | 'string'
  | 'array'
  | 'object';

export interface TypeSelectorItem {
  readonly id: string;
  readonly kind: JsonQuickInsertKind;
  readonly label: string;
  readonly labelKey: string;
  readonly shortcut: string;
  readonly icon: string;
  readonly category: string;
  readonly keywords: readonly string[];
}

export const TYPE_SELECTOR_ITEMS: readonly TypeSelectorItem[] = [
  {
    id: 'null',
    kind: 'null',
    label: 'Null',
    labelKey: 'json.type.null',
    shortcut: 'c',
    icon: '∅',
    category: 'JSON',
    keywords: ['null', 'nil', 'empty', 'optional'],
  },
  {
    id: 'number',
    kind: 'number',
    label: 'Number',
    labelKey: 'json.type.number',
    shortcut: 'n',
    icon: '#',
    category: 'JSON',
    keywords: ['number', 'numeric', 'int', 'integer', 'float'],
  },
  {
    id: 'string',
    kind: 'string',
    label: 'String',
    labelKey: 'json.type.string',
    shortcut: 'x',
    icon: '""',
    category: 'JSON',
    keywords: ['string', 'text', 'str', 'quote'],
  },
  {
    id: 'boolean',
    kind: 'boolean',
    label: 'Boolean',
    labelKey: 'json.type.boolean',
    shortcut: 'b',
    icon: '✓',
    category: 'JSON',
    keywords: ['boolean', 'bool', 'true', 'false'],
  },
  {
    id: 'array',
    kind: 'array',
    label: 'Array',
    labelKey: 'json.type.array',
    shortcut: '[',
    icon: '[]',
    category: 'JSON',
    keywords: ['array', 'list', 'sequence'],
  },
  {
    id: 'varray',
    kind: 'varray',
    label: 'Vertical Array',
    labelKey: 'json.type.varray',
    shortcut: 'v',
    icon: '⋮',
    category: 'JSON',
    keywords: ['array', 'vertical', 'list', 'sequence', 'block'],
  },
  {
    id: 'object',
    kind: 'object',
    label: 'Object',
    labelKey: 'json.type.object',
    shortcut: '{',
    icon: '{}',
    category: 'JSON',
    keywords: ['object', 'map', 'mapping', 'dict', 'record'],
  },
  {
    id: 'hobject',
    kind: 'hobject',
    label: 'Horizontal Object',
    labelKey: 'json.type.hobject',
    shortcut: 'h',
    icon: '☰',
    category: 'JSON',
    keywords: ['object', 'horizontal', 'table', 'map', 'mapping', 'rows'],
  },
];

// ---------------------------------------------------------------------------
// Internal Selection & Cloning Helpers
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
  const first = ids.length > 0 ? ids[0]! : NONE_ID;
  const last = ids.length > 0 ? ids[ids.length - 1]! : NONE_ID;
  return {
    type: 'nodes',
    anchorId: first,
    focusId: last,
    nodeIds: ids,
  };
}

function slotSelection(parentId: NodeId): {
  readonly type: 'slot';
  readonly parentId: NodeId;
  readonly index: number;
} {
  return { type: 'slot', parentId, index: 0 };
}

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

function cloneAttrsForSubtree(
  attrs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const seen = new Map<object, unknown>();
  for (const key of Object.keys(attrs)) {
    defineSafeProperty(out, key, cloneLooseValue(attrs[key], seen));
  }
  return out;
}

/**
 * Collects all existing keys of a JSON mapping into a set, plus caller-provided
 * extras, and returns a collision-free key name.
 */
export function generateUniqueKey(
  reader: DocReader,
  mappingId: NodeId,
  baseName = 'key',
  extraUsed?: ReadonlySet<string>,
): string {
  const used = new Set<string>();
  if (
    mappingId !== NONE_ID &&
    reader.exists(mappingId) &&
    isJsonObject(reader, mappingId)
  ) {
    for (const pair of mappingPairsOf(reader, mappingId)) {
      used.add(pair.key);
    }
  }
  if (extraUsed !== undefined) {
    for (const key of extraUsed) used.add(key);
  }
  if (!used.has(baseName)) return baseName;

  let n = 1;
  if (baseName === 'key') {
    while (used.has(`key${n}`)) n++;
    return `key${n}`;
  }
  while (used.has(`${baseName}_${n}`)) n++;
  return `${baseName}_${n}`;
}

/**
 * Resolves all cell value NodeIds inside the rectangular cell-selection region.
 */
export function resolveCellSelectionNodeIds(
  reader: DocReader,
  sel: CellSelection,
  viewState?: JsonViewStateStore | JsonTableConfig,
): NodeId[] {
  const containerId = sel.containerId;
  const result: NodeId[] = [];
  const seenCells = new Set<NodeId>();
  if (
    containerId === NONE_ID ||
    !reader.exists(containerId)
  ) {
    return result;
  }

  const model = buildProjectedTableModel(reader, containerId, viewState);
  const rowIds = [...model.rowIds];
  const columnKeys = model.columns.map((column) => column.key);

  const rowStart = rowIds.indexOf(sel.anchor.rowId);
  const rowEnd = rowIds.indexOf(sel.focus.rowId);
  const colStart = columnKeys.indexOf(sel.anchor.colKey);
  const colEnd = columnKeys.indexOf(sel.focus.colKey);

  if (
    rowStart >= 0 &&
    rowEnd >= 0 &&
    colStart >= 0 &&
    colEnd >= 0
  ) {
    const rMin = Math.min(rowStart, rowEnd);
    const rMax = Math.max(rowStart, rowEnd);
    const cMin = Math.min(colStart, colEnd);
    const cMax = Math.max(colStart, colEnd);

    for (let r = rMin; r <= rMax; r++) {
      const rowId = rowIds[r]!;
      for (let c = cMin; c <= cMax; c++) {
        const key = columnKeys[c]!;
        if (key === TABLE_EXTRA_COL) continue;
        const cellNodeId = model.getCellNodeId(rowId, key);
        if (
          cellNodeId !== undefined &&
          cellNodeId !== NONE_ID &&
          reader.exists(cellNodeId) &&
          !seenCells.has(cellNodeId)
        ) {
          seenCells.add(cellNodeId);
          result.push(cellNodeId);
        }
      }
    }
  }

  const singleCell =
    sel.anchor.rowId === sel.focus.rowId &&
    sel.anchor.colKey === sel.focus.colKey;
  if (singleCell && sel.focus.colKey !== TABLE_EXTRA_COL) {
    const preferred = sel.focus.cellNodeId;
    let cellNodeId: NodeId | undefined;
    if (
      preferred !== undefined &&
      preferred !== NONE_ID &&
      reader.exists(preferred)
    ) {
      cellNodeId = preferred;
    } else {
      cellNodeId = model.getCellNodeId(
        sel.focus.rowId,
        sel.focus.colKey,
      );
    }
    if (
      cellNodeId !== undefined &&
      cellNodeId !== NONE_ID &&
      reader.exists(cellNodeId) &&
      !seenCells.has(cellNodeId)
    ) {
      seenCells.add(cellNodeId);
      result.push(cellNodeId);
    }
  }

  return result;
}

/**
 * Clones a live subtree into a self-contained `SerializedSubtree` with fresh
 * IDs and zeroed source spans.
 */
export function cloneSubtreeWithFreshIds(
  store: DocStore,
  reader: DocReader,
  nodeId: NodeId,
): SerializedSubtree {
  const id = store.allocId();
  const kind = reader.kind(nodeId);
  const flags = reader.flags(nodeId);
  const isKey = (flags & FLAG_IS_KEY) !== 0;

  const children: SerializedSubtree[] = [];
  for (const childId of reader.childrenOf(nodeId)) {
    children.push(cloneSubtreeWithFreshIds(store, reader, childId));
  }

  const out: {
    -readonly [K in keyof SerializedSubtree]: SerializedSubtree[K];
  } = {
    id,
    kind,
    subKind: reader.subKind(nodeId),
    flags,
    typeExt: reader.typeExt(nodeId),
    spanStart: 0,
    spanEnd: 0,
    children,
  };

  if (isKey) {
    const key = readJsonKey(reader, nodeId);
    out.raw = key;
    out.keyId = store.reader.keys.intern(key);
  } else if (kind === NodeKind.Scalar || kind === NodeKind.Error) {
    out.raw = reader.rawText(nodeId);
  }

  const attrs = reader.attrsOf(nodeId);
  if (attrs !== undefined) {
    out.attrs = cloneAttrsForSubtree(attrs);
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

/** Returns true if `ancestorId` is a strict ancestor of `nodeId`. */
export function isAncestorOf(
  reader: DocReader,
  ancestorId: NodeId,
  nodeId: NodeId,
): boolean {
  if (
    ancestorId === NONE_ID ||
    nodeId === NONE_ID ||
    !reader.exists(ancestorId) ||
    !reader.exists(nodeId)
  ) {
    return false;
  }
  let current = reader.parent(nodeId);
  let guard = 0;
  while (current !== NONE_ID && guard++ < 1_000_000) {
    if (current === ancestorId) return true;
    const next = reader.parent(current);
    if (next === current) break;
    current = next;
  }
  return false;
}

/**
 * Deduplicates existing NodeIds and removes every node that has an ancestor in
 * the same set.
 */
export function filterTopLevelNodes(
  reader: DocReader,
  nodeIds: readonly NodeId[],
): NodeId[] {
  const seen = new Set<NodeId>();
  const unique: NodeId[] = [];
  for (const id of nodeIds) {
    if (id === NONE_ID || seen.has(id) || !reader.exists(id)) continue;
    seen.add(id);
    unique.push(id);
  }

  const kept: NodeId[] = [];
  for (const id of unique) {
    let current = reader.parent(id);
    let guard = 0;
    let covered = false;
    while (current !== NONE_ID && guard++ < 1_000_000) {
      if (seen.has(current)) {
        covered = true;
        break;
      }
      const next = reader.parent(current);
      if (next === current) break;
      current = next;
    }
    if (!covered) kept.push(id);
  }
  return kept;
}

// ---------------------------------------------------------------------------
// Quick Insert
// ---------------------------------------------------------------------------

function resolveQuickInsertTarget(
  reader: DocReader,
  selection: SemanticSelection | null,
  before: boolean,
): { readonly parentId: NodeId; readonly insertIndex: number } | null {
  if (selection === null) {
    const rootId = reader.rootId;
    if (
      rootId === NONE_ID ||
      !reader.exists(rootId) ||
      (!isJsonArray(reader, rootId) && !isJsonObject(reader, rootId))
    ) {
      return null;
    }
    return { parentId: rootId, insertIndex: reader.childCount(rootId) };
  }

  switch (selection.type) {
    case 'slot': {
      const parentId = selection.parentId;
      if (
        parentId === NONE_ID ||
        !reader.exists(parentId) ||
        (!isJsonArray(reader, parentId) && !isJsonObject(reader, parentId))
      ) {
        return null;
      }
      const count = reader.childCount(parentId);
      let idx = Number.isFinite(selection.index)
        ? Math.trunc(selection.index)
        : 0;
      if (isJsonObject(reader, parentId)) {
        if (idx < 0) idx = 0;
        idx = idx % 2 === 1 ? Math.min(count, idx + 1) : Math.min(count, idx);
      } else {
        idx = Math.max(0, Math.min(count, idx));
      }
      return { parentId, insertIndex: idx };
    }
    case 'nodes': {
      return resolveQuickInsertForNode(
        reader,
        selection.focusId,
        before,
      );
    }
    case 'cells': {
      return resolveQuickInsertForNode(
        reader,
        selection.focus.rowId,
        before,
      );
    }
    case 'text': {
      return resolveQuickInsertForNode(reader, selection.nodeId, before);
    }
  }
}

function resolveQuickInsertForNode(
  reader: DocReader,
  focusId: NodeId,
  before: boolean,
): { readonly parentId: NodeId; readonly insertIndex: number } | null {
  if (focusId === NONE_ID || !reader.exists(focusId)) return null;
  const parentId = reader.parent(focusId);

  if (parentId === NONE_ID) {
    if (!isJsonArray(reader, focusId) && !isJsonObject(reader, focusId)) {
      return null;
    }
    return {
      parentId: focusId,
      insertIndex: before ? 0 : reader.childCount(focusId),
    };
  }

  if (!reader.exists(parentId)) return null;

  if (isJsonObject(reader, parentId)) {
    const pair = mappingPairsOf(reader, parentId).find(
      (p) => p.keyId === focusId || p.valueId === focusId,
    );
    if (pair === undefined) return null;
    return {
      parentId,
      insertIndex: before ? pair.childIndex : pair.childIndex + 2,
    };
  }

  if (isJsonArray(reader, parentId)) {
    const kids = childIdsOf(reader, parentId);
    const idx = kids.indexOf(focusId);
    if (idx < 0) return null;
    return {
      parentId,
      insertIndex: before ? idx : idx + 1,
    };
  }

  return null;
}

export function buildQuickInsertTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  kind: JsonQuickInsertKind,
  opts?: { before?: boolean; keyName?: string },
): Transaction | null {
  const reader = store.reader;
  const target = resolveQuickInsertTarget(reader, selection, opts?.before === true);
  if (target === null) return null;

  let valSub: SerializedSubtree;
  const viewEffects: ViewStateEffect[] = [];

  switch (kind) {
    case 'null':
      valSub = allocJsonScalarSubtree(store, ScalarSubKind.Null, 'null');
      break;
    case 'number':
      valSub = allocJsonScalarSubtree(store, ScalarSubKind.Number, '0');
      break;
    case 'string':
      valSub = allocJsonScalarSubtree(store, ScalarSubKind.String, '', false);
      break;
    case 'boolean':
      valSub = allocJsonScalarSubtree(store, ScalarSubKind.BoolFalse, 'false');
      break;
    case 'array':
      valSub = allocJsonContainerSubtree(store, NodeKind.Sequence, []);
      break;
    case 'varray':
      valSub = allocJsonContainerSubtree(store, NodeKind.Sequence, []);
      viewEffects.push({
        nodeId: valSub.id,
        key: VIEW_KEY_LENS_MODE,
        prev: undefined,
        next: 'block',
      });
      break;
    case 'object':
      valSub = allocJsonContainerSubtree(store, NodeKind.Mapping, []);
      break;
    case 'hobject':
      valSub = allocJsonContainerSubtree(store, NodeKind.Mapping, []);
      viewEffects.push({
        nodeId: valSub.id,
        key: VIEW_KEY_LENS_MODE,
        prev: undefined,
        next: 'table',
      });
      break;
  }

  const { parentId, insertIndex } = target;
  const steps: Step[] = [];

  if (isJsonObject(reader, parentId)) {
    const baseKey =
      opts?.keyName ??
      (selection?.type === 'slot' ? selection.fieldKey : undefined) ??
      'key';
    const uniqueKey = generateUniqueKey(reader, parentId, baseKey);
    const keySub = allocJsonKeySubtree(store, uniqueKey);
    steps.push({
      type: 'SpliceChildren',
      parentId,
      index: insertIndex,
      deleteCount: 0,
      insert: [keySub, valSub],
    });
  } else {
    steps.push({
      type: 'SpliceChildren',
      parentId,
      index: insertIndex,
      deleteCount: 0,
      insert: [valSub],
    });
  }

  return {
    steps,
    ...(viewEffects.length > 0 ? { viewEffects } : {}),
    selectionBefore: selection,
    selectionAfter: singleNode(valSub.id),
    label: 'Insert ' + kind,
  };
}

// ---------------------------------------------------------------------------
// Restruct (Sequence/Mapping <-> Array/Object)
// ---------------------------------------------------------------------------

interface SelectedMappingPair {
  readonly pair: JsonMappingPair;
  keySelected: boolean;
  valueSelected: boolean;
}

export function buildRestructTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  target: 'array' | 'object',
): Transaction | null {
  if (selection === null) return null;
  const reader = store.reader;

  let selected: NodeId[];
  if (selection.type === 'nodes') {
    const seen = new Set<NodeId>();
    selected = [];
    for (const id of selection.nodeIds) {
      if (id === NONE_ID || seen.has(id) || !reader.exists(id)) continue;
      seen.add(id);
      selected.push(id);
    }
  } else if (selection.type === 'text') {
    selected = reader.exists(selection.nodeId) ? [selection.nodeId] : [];
  } else {
    return null;
  }

  if (selected.length === 0) return null;

  const parentId = reader.parent(selected[0]!);
  if (parentId === NONE_ID || !reader.exists(parentId)) return null;
  for (const id of selected) {
    if (reader.parent(id) !== parentId) return null;
  }

  const steps: Step[] = [];

  if (isJsonArray(reader, parentId)) {
    const kids = childIdsOf(reader, parentId);
    const indices: number[] = [];
    const seen = new Set<number>();
    for (const id of selected) {
      const idx = kids.indexOf(id);
      if (idx < 0) return null;
      if (!seen.has(idx)) {
        seen.add(idx);
        indices.push(idx);
      }
    }
    indices.sort((a, b) => a - b);
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] !== indices[0]! + i) return null;
    }

    const startIndex = indices[0]!;
    const orderedIds = indices.map((idx) => kids[idx]!);
    let wrapperId: NodeId;

    if (target === 'array') {
      const wrapper = allocJsonContainerSubtree(store, NodeKind.Sequence, []);
      wrapperId = wrapper.id;
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: startIndex,
        deleteCount: 0,
        insert: [wrapper],
      });
      steps.push({
        type: 'Reparent',
        nodeIds: orderedIds,
        newParentId: wrapper.id,
        newIndex: 0,
      });
    } else {
      const keySubtrees: SerializedSubtree[] = [];
      for (let i = 0; i < orderedIds.length; i++) {
        keySubtrees.push(allocJsonKeySubtree(store, 'key' + i));
      }
      const wrapper = allocJsonContainerSubtree(
        store,
        NodeKind.Mapping,
        keySubtrees,
      );
      wrapperId = wrapper.id;
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: startIndex,
        deleteCount: 0,
        insert: [wrapper],
      });
      for (let i = 0; i < orderedIds.length; i++) {
        steps.push({
          type: 'Reparent',
          nodeIds: [orderedIds[i]!],
          newParentId: wrapper.id,
          newIndex: 2 * i + 1,
        });
      }
    }

    return {
      steps,
      selectionBefore: selection,
      selectionAfter: singleNode(wrapperId),
      label: 'Restructure to ' + target,
    };
  }

  if (isJsonObject(reader, parentId)) {
    const pairByNode = new Map<NodeId, JsonMappingPair>();
    for (const pair of mappingPairsOf(reader, parentId)) {
      pairByNode.set(pair.keyId, pair);
      pairByNode.set(pair.valueId, pair);
    }

    const pairEntries = new Map<number, SelectedMappingPair>();
    for (const id of selected) {
      const pair = pairByNode.get(id);
      if (pair === undefined) return null;
      let entry = pairEntries.get(pair.pairIndex);
      if (entry === undefined) {
        entry = { pair, keySelected: false, valueSelected: false };
        pairEntries.set(pair.pairIndex, entry);
      }
      if (id === pair.keyId) entry.keySelected = true;
      if (id === pair.valueId) entry.valueSelected = true;
    }

    const entries = Array.from(pairEntries.values()).sort(
      (a, b) => a.pair.pairIndex - b.pair.pairIndex,
    );
    if (entries.length === 0) return null;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i]!.pair.pairIndex !== entries[0]!.pair.pairIndex + i) {
        return null;
      }
    }

    const single = entries.length === 1 ? entries[0]! : undefined;
    const valueOnlySingle =
      single !== undefined && single.valueSelected && !single.keySelected;
    const caseA =
      single !== undefined && (valueOnlySingle || target === 'array');

    let wrapperId: NodeId;

    if (caseA && single !== undefined) {
      const pair = single.pair;
      if (target === 'array') {
        const wrapper = allocJsonContainerSubtree(
          store,
          NodeKind.Sequence,
          [],
        );
        wrapperId = wrapper.id;
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: pair.childIndex + 1,
          deleteCount: 0,
          insert: [wrapper],
        });
        steps.push({
          type: 'Reparent',
          nodeIds: [pair.valueId],
          newParentId: wrapper.id,
          newIndex: 0,
        });
      } else {
        const keySub = allocJsonKeySubtree(store, 'key0');
        const wrapper = allocJsonContainerSubtree(
          store,
          NodeKind.Mapping,
          [keySub],
        );
        wrapperId = wrapper.id;
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: pair.childIndex + 1,
          deleteCount: 0,
          insert: [wrapper],
        });
        steps.push({
          type: 'Reparent',
          nodeIds: [pair.valueId],
          newParentId: wrapper.id,
          newIndex: 1,
        });
      }
    } else {
      const groupKey = generateUniqueKey(reader, parentId, 'group');
      const groupKeySub = allocJsonKeySubtree(store, groupKey);
      const firstChildIndex = entries[0]!.pair.childIndex;

      if (target === 'object') {
        const wrapper = allocJsonContainerSubtree(
          store,
          NodeKind.Mapping,
          [],
        );
        wrapperId = wrapper.id;
        const flatNodes: NodeId[] = [];
        for (const entry of entries) {
          flatNodes.push(entry.pair.keyId, entry.pair.valueId);
        }
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: firstChildIndex,
          deleteCount: 0,
          insert: [groupKeySub, wrapper],
        });
        steps.push({
          type: 'Reparent',
          nodeIds: flatNodes,
          newParentId: wrapper.id,
          newIndex: 0,
        });
      } else {
        const wrapper = allocJsonContainerSubtree(
          store,
          NodeKind.Sequence,
          [],
        );
        wrapperId = wrapper.id;
        const valueIds = entries.map((entry) => entry.pair.valueId);
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: firstChildIndex,
          deleteCount: 0,
          insert: [groupKeySub, wrapper],
        });
        steps.push({
          type: 'Reparent',
          nodeIds: valueIds,
          newParentId: wrapper.id,
          newIndex: 0,
        });
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: firstChildIndex + 2,
          deleteCount: entries.length,
          insert: [],
        });
      }
    }

    return {
      steps,
      selectionBefore: selection,
      selectionAfter: singleNode(wrapperId),
      label: 'Restructure to ' + target,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Extract Container in Place
// ---------------------------------------------------------------------------

export function buildExtractTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
): Transaction | null {
  if (selection === null || selection.type !== 'nodes') return null;
  const reader = store.reader;

  let targetId = selection.focusId;
  if (targetId === NONE_ID || !reader.exists(targetId)) return null;

  if ((reader.flags(targetId) & FLAG_IS_KEY) !== 0) {
    const keyParentId = reader.parent(targetId);
    if (
      keyParentId === NONE_ID ||
      !reader.exists(keyParentId) ||
      !isJsonObject(reader, keyParentId)
    ) {
      return null;
    }
    const pair = mappingPairsOf(reader, keyParentId).find(
      (p) => p.keyId === targetId,
    );
    if (pair === undefined) return null;
    targetId = pair.valueId;
  }

  if (targetId === NONE_ID || !reader.exists(targetId)) return null;
  const parentId = reader.parent(targetId);
  if (parentId === NONE_ID || !reader.exists(parentId)) return null;

  const targetIsArray = isJsonArray(reader, targetId);
  const targetIsObject = isJsonObject(reader, targetId);
  if (!targetIsArray && !targetIsObject) return null;

  const parentIsArray = isJsonArray(reader, parentId);
  const parentIsObject = isJsonObject(reader, parentId);
  if (!parentIsArray && !parentIsObject) return null;

  const steps: Step[] = [];
  let selectionAfter: SemanticSelection;

  if (parentIsArray && targetIsArray) {
    const parentKids = childIdsOf(reader, parentId);
    const idx = parentKids.indexOf(targetId);
    if (idx < 0) return null;
    const kids = childIdsOf(reader, targetId);

    if (kids.length > 0) {
      steps.push({
        type: 'Reparent',
        nodeIds: kids,
        newParentId: parentId,
        newIndex: idx,
      });
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: idx + kids.length,
        deleteCount: 1,
        insert: [],
      });
      selectionAfter = rangeNodes(kids);
    } else {
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: idx,
        deleteCount: 1,
        insert: [],
      });
      selectionAfter = singleNode(parentId);
    }
  } else if (parentIsArray && targetIsObject) {
    const parentKids = childIdsOf(reader, parentId);
    const idx = parentKids.indexOf(targetId);
    if (idx < 0) return null;
    const valueIds = mappingPairsOf(reader, targetId).map((p) => p.valueId);

    if (valueIds.length > 0) {
      steps.push({
        type: 'Reparent',
        nodeIds: valueIds,
        newParentId: parentId,
        newIndex: idx,
      });
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: idx + valueIds.length,
        deleteCount: 1,
        insert: [],
      });
      selectionAfter = rangeNodes(valueIds);
    } else {
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: idx,
        deleteCount: 1,
        insert: [],
      });
      selectionAfter = singleNode(parentId);
    }
  } else if (parentIsObject && targetIsObject) {
    const pair = mappingPairsOf(reader, parentId).find(
      (p) => p.valueId === targetId,
    );
    if (pair === undefined) return null;
    const innerChildren = childIdsOf(reader, targetId);
    const innerValues = mappingPairsOf(reader, targetId).map(
      (p) => p.valueId,
    );

    if (innerChildren.length > 0) {
      steps.push({
        type: 'Reparent',
        nodeIds: innerChildren,
        newParentId: parentId,
        newIndex: pair.childIndex,
      });
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex + innerChildren.length,
        deleteCount: 2,
        insert: [],
      });
    } else {
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex,
        deleteCount: 2,
        insert: [],
      });
    }
    selectionAfter =
      innerValues.length > 0
        ? rangeNodes(innerValues)
        : singleNode(parentId);
  } else {
    // Parent Mapping, Target Sequence
    const pair = mappingPairsOf(reader, parentId).find(
      (p) => p.valueId === targetId,
    );
    if (pair === undefined) return null;
    const kids = childIdsOf(reader, targetId);

    if (kids.length === 0) {
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex,
        deleteCount: 2,
        insert: [],
      });
      selectionAfter = singleNode(parentId);
    } else if (kids.length === 1) {
      steps.push({
        type: 'Reparent',
        nodeIds: [kids[0]!],
        newParentId: parentId,
        newIndex: pair.childIndex + 1,
      });
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex + 2,
        deleteCount: 1,
        insert: [],
      });
      selectionAfter = singleNode(kids[0]!);
    } else {
      const usedKeys = new Set<string>();
      for (const existing of mappingPairsOf(reader, parentId)) {
        usedKeys.add(existing.key);
      }
      const keySubtrees: SerializedSubtree[] = [];
      for (let i = 0; i < kids.length; i++) {
        const uniqueKey = generateUniqueKey(
          reader,
          parentId,
          pair.key,
          usedKeys,
        );
        usedKeys.add(uniqueKey);
        keySubtrees.push(allocJsonKeySubtree(store, uniqueKey));
      }

      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex,
        deleteCount: 0,
        insert: keySubtrees,
      });
      for (let i = 0; i < kids.length; i++) {
        steps.push({
          type: 'Reparent',
          nodeIds: [kids[i]!],
          newParentId: parentId,
          newIndex: pair.childIndex + 2 * i + 1,
        });
      }
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: pair.childIndex + 2 * kids.length,
        deleteCount: 2,
        insert: [],
      });
      selectionAfter = rangeNodes(kids);
    }
  }

  return {
    steps,
    selectionBefore: selection,
    selectionAfter,
    label: 'Extract',
  };
}

// ---------------------------------------------------------------------------
// Restruct Rows (Matrix Column Count)
// ---------------------------------------------------------------------------

export function buildRestructRowsTransaction(
  store: DocStore,
  arrayId: NodeId,
  targetCols: number,
  prevCols?: number,
): Transaction | null {
  const reader = store.reader;
  if (
    arrayId === NONE_ID ||
    !reader.exists(arrayId) ||
    !isJsonArray(reader, arrayId) ||
    !Number.isInteger(targetCols) ||
    targetCols < 1
  ) {
    return null;
  }

  const currentStoreCols = store.getViewState(arrayId, VIEW_KEY_MATRIX_COLS);
  const resolvedPrev = prevCols !== undefined ? prevCols : currentStoreCols;
  if (prevCols !== undefined && currentStoreCols === undefined) {
    store.setViewStateDirect(arrayId, VIEW_KEY_MATRIX_COLS, prevCols);
  }

  const directChildren = childIdsOf(reader, arrayId);
  const is2D =
    directChildren.length > 0 &&
    directChildren.every((childId) => isJsonArray(reader, childId));

  const elements: NodeId[] = is2D
    ? directChildren.flatMap((rowId) => childIdsOf(reader, rowId))
    : directChildren;

  const viewEffects: ViewStateEffect[] = [
    {
      nodeId: arrayId,
      key: VIEW_KEY_MATRIX_COLS,
      prev: resolvedPrev,
      next: targetCols,
    },
  ];

  if (elements.length === 0) {
    if (resolvedPrev === targetCols) return null;
    return {
      steps: [],
      viewEffects,
      selectionBefore: store.selection.peek(),
      selectionAfter: singleNode(arrayId),
      label: 'Restructure Matrix Rows',
    };
  }

  const numRows = Math.ceil(elements.length / targetCols);
  const newRows: SerializedSubtree[] = [];
  for (let i = 0; i < numRows; i++) {
    newRows.push(allocJsonContainerSubtree(store, NodeKind.Sequence, []));
  }

  const steps: Step[] = [];
  steps.push({
    type: 'SpliceChildren',
    parentId: arrayId,
    index: 0,
    deleteCount: 0,
    insert: newRows,
  });

  for (let r = 0; r < numRows; r++) {
    const chunk = elements.slice(r * targetCols, (r + 1) * targetCols);
    steps.push({
      type: 'Reparent',
      nodeIds: chunk,
      newParentId: newRows[r]!.id,
      newIndex: 0,
    });
  }

  if (is2D) {
    steps.push({
      type: 'SpliceChildren',
      parentId: arrayId,
      index: numRows,
      deleteCount: directChildren.length,
      insert: [],
    });
  }

  return {
    steps,
    viewEffects,
    selectionBefore: store.selection.peek(),
    selectionAfter: singleNode(arrayId),
    label: 'Restructure Matrix Rows (×' + targetCols + ')',
  };
}

// ---------------------------------------------------------------------------
// Switch Type
// ---------------------------------------------------------------------------

function isScalarSwitchTarget(
  target: JsonSwitchTargetKind,
): target is 'null' | 'boolean' | 'number' | 'string' {
  return (
    target === 'null' ||
    target === 'boolean' ||
    target === 'number' ||
    target === 'string'
  );
}

interface ScalarSpec {
  readonly raw: string;
  readonly subKind: ScalarSubKind;
}

function buildSwitchScalarSpec(
  reader: DocReader,
  id: NodeId,
  target: 'null' | 'boolean' | 'number' | 'string',
): ScalarSpec {
  const kind = reader.kind(id);
  const isScalar = kind === NodeKind.Scalar;
  const sub = isScalar ? reader.subKind(id) : -1;
  const isArr = isJsonArray(reader, id);
  const isObj = isJsonObject(reader, id);

  switch (target) {
    case 'null':
      return { raw: 'null', subKind: ScalarSubKind.Null };
    case 'boolean': {
      let value: boolean;
      if (isScalar) {
        switch (sub) {
          case ScalarSubKind.BoolTrue:
            value = true;
            break;
          case ScalarSubKind.BoolFalse:
            value = false;
            break;
          case ScalarSubKind.Number:
          case ScalarSubKind.BigInt: {
            const n = Number(readJsonNumberRaw(reader, id));
            value = n !== 0 && !Number.isNaN(n);
            break;
          }
          case ScalarSubKind.String: {
            const trimmed = readJsonString(reader, id).trim().toLowerCase();
            if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes') {
              value = true;
            } else if (
              trimmed === 'false' ||
              trimmed === '0' ||
              trimmed === 'no' ||
              trimmed === ''
            ) {
              value = false;
            } else {
              value = true;
            }
            break;
          }
          case ScalarSubKind.Null:
          default:
            value = false;
            break;
        }
      } else if (isArr || isObj) {
        value = reader.childCount(id) > 0;
      } else {
        value = false;
      }
      return value
        ? { raw: 'true', subKind: ScalarSubKind.BoolTrue }
        : { raw: 'false', subKind: ScalarSubKind.BoolFalse };
    }
    case 'number': {
      if (isScalar) {
        if (sub === ScalarSubKind.Number || sub === ScalarSubKind.BigInt) {
          return {
            raw: readJsonNumberRaw(reader, id),
            subKind:
              sub === ScalarSubKind.BigInt
                ? ScalarSubKind.BigInt
                : ScalarSubKind.Number,
          };
        }
        if (sub === ScalarSubKind.BoolTrue) {
          return { raw: '1', subKind: ScalarSubKind.Number };
        }
        if (sub === ScalarSubKind.BoolFalse) {
          return { raw: '0', subKind: ScalarSubKind.Number };
        }
        if (sub === ScalarSubKind.String) {
          const trimmed = readJsonString(reader, id).trim();
          if (isValidJsonNumber(trimmed)) {
            return {
              raw: trimmed,
              subKind: isJsonBigIntLexeme(trimmed)
                ? ScalarSubKind.BigInt
                : ScalarSubKind.Number,
            };
          }
          return { raw: '0', subKind: ScalarSubKind.Number };
        }
        return { raw: '0', subKind: ScalarSubKind.Number };
      }
      if (isArr) {
        return { raw: String(reader.childCount(id)), subKind: ScalarSubKind.Number };
      }
      if (isObj) {
        return {
          raw: String(mappingPairsOf(reader, id).length),
          subKind: ScalarSubKind.Number,
        };
      }
      return { raw: '0', subKind: ScalarSubKind.Number };
    }
    case 'string': {
      if (isScalar) {
        if (sub === ScalarSubKind.String) {
          return { raw: reader.rawText(id), subKind: ScalarSubKind.String };
        }
        if (sub === ScalarSubKind.Number || sub === ScalarSubKind.BigInt) {
          return {
            raw: encodeJsonStringLiteral(readJsonNumberRaw(reader, id)),
            subKind: ScalarSubKind.String,
          };
        }
        if (
          sub === ScalarSubKind.BoolTrue ||
          sub === ScalarSubKind.BoolFalse ||
          sub === ScalarSubKind.Null
        ) {
          return {
            raw: encodeJsonStringLiteral(reader.rawText(id)),
            subKind: ScalarSubKind.String,
          };
        }
        return {
          raw: encodeJsonStringLiteral(reader.rawText(id)),
          subKind: ScalarSubKind.String,
        };
      }
      if (isArr || isObj) {
        const text = stringifyJsonValueLossless(
          materializeJsonValue(reader, id),
        );
        return {
          raw: encodeJsonStringLiteral(text ?? 'null'),
          subKind: ScalarSubKind.String,
        };
      }
      return {
        raw: encodeJsonStringLiteral(reader.rawText(id)),
        subKind: ScalarSubKind.String,
      };
    }
  }
}

function stripSubtreeRootTrivia(sub: SerializedSubtree): SerializedSubtree {
  if (sub.trivia === undefined) return sub;
  const { trivia: _trivia, ...rest } = sub;
  return rest;
}

function withOuterTrivia(
  sub: SerializedSubtree,
  trivia: TriviaEntry | undefined,
): SerializedSubtree {
  if (trivia === undefined) return sub;
  const copy: { leading?: string; trailing?: string; dangling?: string } = {};
  if (sub.trivia?.dangling !== undefined) copy.dangling = sub.trivia.dangling;
  if (trivia.leading !== undefined) copy.leading = trivia.leading;
  if (trivia.trailing !== undefined) copy.trailing = trivia.trailing;
  if (
    copy.leading === undefined &&
    copy.trailing === undefined &&
    copy.dangling === undefined
  ) {
    return stripSubtreeRootTrivia(sub);
  }
  return { ...sub, trivia: copy };
}

export function buildSwitchTypeTransaction(
  store: DocStore,
  nodeIds: readonly NodeId[],
  target: JsonSwitchTargetKind,
): Transaction | null {
  const reader = store.reader;
  const targets = filterTopLevelNodes(reader, nodeIds).filter(
    (id) => (reader.flags(id) & FLAG_IS_KEY) === 0,
  );
  if (targets.length === 0) return null;

  const steps: Step[] = [];
  const resultIds: NodeId[] = [];

  for (const id of targets) {
    const kind = reader.kind(id);
    const parentId = reader.parent(id);

    if (kind === NodeKind.Scalar && isScalarSwitchTarget(target)) {
      const spec = buildSwitchScalarSpec(reader, id, target);
      if (
        reader.subKind(id) === spec.subKind &&
        reader.rawText(id) === spec.raw
      ) {
        resultIds.push(id);
        continue;
      }
      steps.push({
        type: 'SetScalar',
        nodeId: id,
        value: spec.raw,
        subKind: spec.subKind,
      });
      resultIds.push(id);
      continue;
    }

    if (target === 'array') {
      if (isJsonArray(reader, id)) {
        resultIds.push(id);
        continue;
      }
      if (parentId === NONE_ID || !reader.exists(parentId)) {
        resultIds.push(id);
        continue;
      }
      const parentKids = childIdsOf(reader, parentId);
      const childIdx = parentKids.indexOf(id);
      if (childIdx < 0) {
        resultIds.push(id);
        continue;
      }
      const sourceTrivia = reader.triviaOf(id);
      const children: SerializedSubtree[] = [];
      if (isJsonObject(reader, id)) {
        for (const pair of mappingPairsOf(reader, id)) {
          children.push(cloneSubtreeWithFreshIds(store, reader, pair.valueId));
        }
      } else {
        children.push(
          stripSubtreeRootTrivia(cloneSubtreeWithFreshIds(store, reader, id)),
        );
      }
      const newSub = withOuterTrivia(
        allocJsonContainerSubtree(store, NodeKind.Sequence, children),
        sourceTrivia,
      );
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: childIdx,
        deleteCount: 1,
        insert: [newSub],
      });
      resultIds.push(newSub.id);
      continue;
    }

    if (target === 'object') {
      if (isJsonObject(reader, id)) {
        resultIds.push(id);
        continue;
      }
      if (parentId === NONE_ID || !reader.exists(parentId)) {
        resultIds.push(id);
        continue;
      }
      const parentKids = childIdsOf(reader, parentId);
      const childIdx = parentKids.indexOf(id);
      if (childIdx < 0) {
        resultIds.push(id);
        continue;
      }
      const sourceTrivia = reader.triviaOf(id);
      const children: SerializedSubtree[] = [];
      if (isJsonArray(reader, id)) {
        const kids = childIdsOf(reader, id);
        for (let i = 0; i < kids.length; i++) {
          children.push(allocJsonKeySubtree(store, String(i)));
          children.push(cloneSubtreeWithFreshIds(store, reader, kids[i]!));
        }
      } else {
        children.push(allocJsonKeySubtree(store, 'value'));
        children.push(
          stripSubtreeRootTrivia(cloneSubtreeWithFreshIds(store, reader, id)),
        );
      }
      const newSub = withOuterTrivia(
        allocJsonContainerSubtree(store, NodeKind.Mapping, children),
        sourceTrivia,
      );
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: childIdx,
        deleteCount: 1,
        insert: [newSub],
      });
      resultIds.push(newSub.id);
      continue;
    }

    // Scalar target on a non-scalar node (container/error).
    if (!isScalarSwitchTarget(target)) continue;
    if (parentId === NONE_ID || !reader.exists(parentId)) {
      resultIds.push(id);
      continue;
    }
    const parentKids = childIdsOf(reader, parentId);
    const childIdx = parentKids.indexOf(id);
    if (childIdx < 0) {
      resultIds.push(id);
      continue;
    }
    const spec = buildSwitchScalarSpec(reader, id, target);
    const newSub = withOuterTrivia(
      allocJsonScalarSubtree(store, spec.subKind, spec.raw, true),
      reader.triviaOf(id),
    );
    steps.push({
      type: 'SpliceChildren',
      parentId,
      index: childIdx,
      deleteCount: 1,
      insert: [newSub],
    });
    resultIds.push(newSub.id);
  }

  if (steps.length === 0) return null;

  return {
    steps,
    selectionBefore: store.selection.peek(),
    selectionAfter: rangeNodes(resultIds),
    label: 'Switch Type to ' + target,
  };
}

// ---------------------------------------------------------------------------
// Clear / Toggle Boolean
// ---------------------------------------------------------------------------

function collectTopLevelTargets(
  reader: DocReader,
  selection: SemanticSelection | null,
  viewState?: JsonViewStateStore | JsonTableConfig,
): NodeId[] {
  if (selection === null) return [];
  switch (selection.type) {
    case 'nodes':
      return filterTopLevelNodes(reader, selection.nodeIds);
    case 'cells':
      return filterTopLevelNodes(
        reader,
        resolveCellSelectionNodeIds(reader, selection, viewState),
      );
    case 'text':
      return reader.exists(selection.nodeId) ? [selection.nodeId] : [];
    default:
      return [];
  }
}

function safeSelectionAfter(
  selection: SemanticSelection,
): SemanticSelection {
  if (selection.type === 'text') return singleNode(selection.nodeId);
  return selection;
}

export function buildClearTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  viewState?: JsonViewStateStore | JsonTableConfig,
): Transaction | null {
  if (selection === null) return null;
  const reader = store.reader;
  const targets = collectTopLevelTargets(reader, selection, viewState);
  if (targets.length === 0) return null;

  const steps: Step[] = [];

  for (const id of targets) {
    if (isJsonArray(reader, id) || isJsonObject(reader, id)) {
      const count = reader.childCount(id);
      if (count > 0) {
        steps.push({
          type: 'SpliceChildren',
          parentId: id,
          index: 0,
          deleteCount: count,
          insert: [],
        });
      }
      continue;
    }

    if (reader.kind(id) !== NodeKind.Scalar) continue;

    if ((reader.flags(id) & FLAG_IS_KEY) !== 0) {
      if (readJsonKey(reader, id) !== '') {
        steps.push({
          type: 'SetScalar',
          nodeId: id,
          value: '',
          subKind: ScalarSubKind.String,
        });
      }
      continue;
    }

    const sub = reader.subKind(id);
    switch (sub) {
      case ScalarSubKind.String:
        if (readJsonString(reader, id) !== '') {
          steps.push({
            type: 'SetScalar',
            nodeId: id,
            value: '""',
            subKind: ScalarSubKind.String,
          });
        }
        break;
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt:
        if (readJsonNumberRaw(reader, id) !== '0') {
          steps.push({
            type: 'SetScalar',
            nodeId: id,
            value: '0',
            subKind: ScalarSubKind.Number,
          });
        }
        break;
      case ScalarSubKind.BoolTrue:
        steps.push({
          type: 'SetScalar',
          nodeId: id,
          value: 'false',
          subKind: ScalarSubKind.BoolFalse,
        });
        break;
      case ScalarSubKind.BoolFalse:
      case ScalarSubKind.Null:
      default:
        break;
    }
  }

  if (steps.length === 0) return null;

  const selectionAfter =
    selection.type === 'nodes'
      ? rangeNodes(targets)
      : safeSelectionAfter(selection);

  return {
    steps,
    selectionBefore: selection,
    selectionAfter,
    label: 'Clear',
  };
}

export function buildToggleBooleanTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
): Transaction | null {
  if (selection === null) return null;
  const reader = store.reader;

  let rawTargets: NodeId[] = [];
  switch (selection.type) {
    case 'nodes': {
      const seen = new Set<NodeId>();
      for (const id of selection.nodeIds) {
        if (id === NONE_ID || seen.has(id) || !reader.exists(id)) continue;
        seen.add(id);
        rawTargets.push(id);
      }
      break;
    }
    case 'cells':
      rawTargets = resolveCellSelectionNodeIds(reader, selection);
      break;
    case 'text':
      rawTargets = reader.exists(selection.nodeId)
        ? [selection.nodeId]
        : [];
      break;
    default:
      rawTargets = [];
      break;
  }

  if (rawTargets.length === 0) return null;

  const targets: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const id of rawTargets) {
    if (id === NONE_ID || !reader.exists(id) || seen.has(id)) continue;
    let target = id;
    if ((reader.flags(id) & FLAG_IS_KEY) !== 0) {
      const parentId = reader.parent(id);
      if (
        parentId === NONE_ID ||
        !reader.exists(parentId) ||
        !isJsonObject(reader, parentId)
      ) {
        continue;
      }
      const pair = mappingPairsOf(reader, parentId).find(
        (p) => p.keyId === id,
      );
      if (pair === undefined) continue;
      target = pair.valueId;
    }
    if (
      target === NONE_ID ||
      !reader.exists(target) ||
      seen.has(target)
    ) {
      continue;
    }
    seen.add(target);
    targets.push(target);
  }

  const steps: Step[] = [];
  for (const id of targets) {
    if (reader.kind(id) !== NodeKind.Scalar) continue;
    const sub = reader.subKind(id);
    if (sub === ScalarSubKind.BoolTrue) {
      steps.push({
        type: 'SetScalar',
        nodeId: id,
        value: 'false',
        subKind: ScalarSubKind.BoolFalse,
      });
    } else if (sub === ScalarSubKind.BoolFalse) {
      steps.push({
        type: 'SetScalar',
        nodeId: id,
        value: 'true',
        subKind: ScalarSubKind.BoolTrue,
      });
    }
  }

  if (steps.length === 0) return null;

  return {
    steps,
    selectionBefore: selection,
    selectionAfter: safeSelectionAfter(selection),
    label: 'Toggle Boolean',
  };
}

// ---------------------------------------------------------------------------
// Delete Selection
// ---------------------------------------------------------------------------

interface DeleteGroup {
  readonly parentId: NodeId;
  readonly isMapping: boolean;
  deletedCount: number;
  minDeletedIndex: number;
  readonly surviving: NodeId[];
}

export function buildDeleteSelectionTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  viewState?: JsonViewStateStore | JsonTableConfig,
): Transaction | null {
  if (selection === null) return null;
  const reader = store.reader;

  let rawTargets: NodeId[];
  if (selection.type === 'nodes') {
    rawTargets = filterTopLevelNodes(reader, selection.nodeIds);
  } else if (selection.type === 'cells') {
    rawTargets = filterTopLevelNodes(
      reader,
      resolveCellSelectionNodeIds(reader, selection, viewState),
    );
  } else {
    return null;
  }

  const targets = rawTargets.filter((id) => {
    if (id === NONE_ID || !reader.exists(id)) return false;
    const parentId = reader.parent(id);
    return parentId !== NONE_ID && reader.exists(parentId);
  });
  if (targets.length === 0) return null;

  interface WorkGroup {
    readonly parentId: NodeId;
    readonly isMapping: boolean;
    readonly mappingPairIndices: Set<number>;
    readonly sequenceIndices: Set<number>;
  }

  const groups = new Map<NodeId, WorkGroup>();

  for (const target of targets) {
    const parentId = reader.parent(target);
    if (parentId === NONE_ID || !reader.exists(parentId)) continue;

    if (isJsonObject(reader, parentId)) {
      const pair = mappingPairsOf(reader, parentId).find(
        (p) => p.keyId === target || p.valueId === target,
      );
      if (pair === undefined) continue;
      let group = groups.get(parentId);
      if (group === undefined) {
        group = {
          parentId,
          isMapping: true,
          mappingPairIndices: new Set<number>(),
          sequenceIndices: new Set<number>(),
        };
        groups.set(parentId, group);
      }
      if (group.isMapping) {
        group.mappingPairIndices.add(pair.pairIndex);
      }
    } else if (isJsonArray(reader, parentId)) {
      const kids = childIdsOf(reader, parentId);
      const idx = kids.indexOf(target);
      if (idx < 0) continue;
      let group = groups.get(parentId);
      if (group === undefined) {
        group = {
          parentId,
          isMapping: false,
          mappingPairIndices: new Set<number>(),
          sequenceIndices: new Set<number>(),
        };
        groups.set(parentId, group);
      }
      if (!group.isMapping) {
        group.sequenceIndices.add(idx);
      }
    }
  }

  if (groups.size === 0) return null;

  const steps: Step[] = [];
  const deleteGroups: DeleteGroup[] = [];

  for (const group of groups.values()) {
    const parentId = group.parentId;
    if (group.isMapping) {
      if (group.mappingPairIndices.size === 0) continue;
      const pairs = mappingPairsOf(reader, parentId);
      const deleted = group.mappingPairIndices;
      const sortedPairIndices = Array.from(deleted).sort((a, b) => b - a);
      for (const pairIndex of sortedPairIndices) {
        const pair = pairs[pairIndex];
        if (pair === undefined) continue;
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: pair.childIndex,
          deleteCount: 2,
          insert: [],
        });
      }
      const minDeleted = Math.min(...deleted);
      const surviving = pairs
        .filter((p) => !deleted.has(p.pairIndex))
        .map((p) => p.valueId);
      deleteGroups.push({
        parentId,
        isMapping: true,
        deletedCount: deleted.size,
        minDeletedIndex: minDeleted,
        surviving,
      });
    } else {
      if (group.sequenceIndices.size === 0) continue;
      const deleted = group.sequenceIndices;
      const kids = childIdsOf(reader, parentId);
      const sorted = Array.from(deleted).sort((a, b) => b - a);
      for (const idx of sorted) {
        steps.push({
          type: 'SpliceChildren',
          parentId,
          index: idx,
          deleteCount: 1,
          insert: [],
        });
      }
      const minDeleted = Math.min(...deleted);
      const surviving = kids.filter((_, idx) => !deleted.has(idx));
      deleteGroups.push({
        parentId,
        isMapping: false,
        deletedCount: deleted.size,
        minDeletedIndex: minDeleted,
        surviving,
      });
    }
  }

  if (steps.length === 0) return null;

  let selectionAfter: SemanticSelection;
  if (selection.type === 'cells') {
    const containerId = selection.containerId;
    const focus = selection.focus;
    const containerGroup = deleteGroups.find(
      (group) => group.parentId === containerId && group.isMapping,
    );
    const deletedRowIds = new Set<NodeId>();
    if (containerGroup !== undefined && isJsonObject(reader, containerId)) {
      const survivingSet = new Set<NodeId>(containerGroup.surviving);
      for (const pair of mappingPairsOf(reader, containerId)) {
        if (!survivingSet.has(pair.valueId)) {
          deletedRowIds.add(pair.valueId);
        }
      }
    }
    const cellSelectionAfterAt = (
      rowId: NodeId,
      colKey: string,
    ): CellSelection => {
      let cellNodeId: NodeId | undefined;
      if (colKey === TABLE_MAP_KEY_COL && isJsonObject(reader, containerId)) {
        cellNodeId = mappingPairsOf(reader, containerId).find(
          (pair) => pair.valueId === rowId,
        )?.keyId;
      }
      const coord: CellSelection['anchor'] =
        cellNodeId !== undefined
          ? { rowId, colKey, cellNodeId }
          : { rowId, colKey };
      return {
        type: 'cells',
        containerId,
        anchor: coord,
        focus: coord,
      };
    };
    if (!deletedRowIds.has(focus.rowId) && reader.exists(focus.rowId)) {
      selectionAfter = cellSelectionAfterAt(focus.rowId, focus.colKey);
    } else if (containerGroup !== undefined) {
      if (containerGroup.surviving.length === 0) {
        selectionAfter = singleNode(containerId);
      } else {
        const survivorIndex = Math.min(
          containerGroup.minDeletedIndex,
          containerGroup.surviving.length - 1,
        );
        const survivor =
          containerGroup.surviving[survivorIndex] ??
          containerGroup.surviving[0]!;
        selectionAfter = cellSelectionAfterAt(survivor, focus.colKey);
      }
    } else {
      selectionAfter = singleNode(containerId);
    }
  } else if (deleteGroups.length === 1) {
    const group = deleteGroups[0]!;
    if (group.surviving.length === 0) {
      selectionAfter = slotSelection(group.parentId);
    } else {
      const survivorIndex = Math.min(
        group.minDeletedIndex,
        group.surviving.length - 1,
      );
      selectionAfter = singleNode(group.surviving[survivorIndex]!);
    }
  } else {
    selectionAfter = singleNode(reader.rootId);
  }

  return {
    steps,
    selectionBefore: selection,
    selectionAfter,
    label: 'Delete',
  };
}

// ---------------------------------------------------------------------------
// Duplicate Selection
// ---------------------------------------------------------------------------

export function buildDuplicateSelectionTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  viewState?: JsonViewStateStore | JsonTableConfig,
): Transaction | null {
  if (selection === null) return null;
  const reader = store.reader;

  if (selection.type === 'cells') {
    const containerId = selection.containerId;
    if (
      containerId === NONE_ID ||
      !reader.exists(containerId) ||
      (!isJsonObject(reader, containerId) &&
        !isJsonArray(reader, containerId))
    ) {
      return null;
    }
    const model = buildProjectedTableModel(reader, containerId, viewState);
    const rows = [...model.rowIds];
    const colKeys = model.columns.map((column) => column.key);
    const rowStart = rows.indexOf(selection.anchor.rowId);
    const rowEnd = rows.indexOf(selection.focus.rowId);
    const colStart = colKeys.indexOf(selection.anchor.colKey);
    const colEnd = colKeys.indexOf(selection.focus.colKey);
    if (rowStart < 0 || rowEnd < 0 || colStart < 0 || colEnd < 0) {
      return null;
    }
    const rMin = Math.min(rowStart, rowEnd);
    const rMax = Math.max(rowStart, rowEnd);
    const selectedRowIds: NodeId[] = [];
    const seenRows = new Set<NodeId>();
    for (let r = rMin; r <= rMax; r++) {
      const rowId = rows[r];
      if (rowId === undefined || seenRows.has(rowId)) continue;
      seenRows.add(rowId);
      selectedRowIds.push(rowId);
    }
    if (selectedRowIds.length === 0) return null;
    return buildDuplicateTableRowsTransaction(
      store,
      containerId,
      selectedRowIds,
    );
  }

  if (selection.type !== 'nodes') return null;

  const targets = filterTopLevelNodes(reader, selection.nodeIds).filter(
    (id) => {
      const parentId = reader.parent(id);
      return parentId !== NONE_ID && reader.exists(parentId);
    },
  );
  if (targets.length === 0) return null;

  interface DuplicateMappingEntry {
    readonly pair: JsonMappingPair;
    keySelected: boolean;
    valueSelected: boolean;
  }

  interface DuplicateGroup {
    readonly parentId: NodeId;
    readonly isMapping: boolean;
    readonly mappingEntries: Map<number, DuplicateMappingEntry>;
    readonly sequenceIndices: Set<number>;
  }

  const groups = new Map<NodeId, DuplicateGroup>();

  for (const target of targets) {
    const parentId = reader.parent(target);
    if (parentId === NONE_ID || !reader.exists(parentId)) continue;

    if (isJsonObject(reader, parentId)) {
      const pair = mappingPairsOf(reader, parentId).find(
        (p) => p.keyId === target || p.valueId === target,
      );
      if (pair === undefined) continue;
      let group = groups.get(parentId);
      if (group === undefined) {
        group = {
          parentId,
          isMapping: true,
          mappingEntries: new Map<number, DuplicateMappingEntry>(),
          sequenceIndices: new Set<number>(),
        };
        groups.set(parentId, group);
      }
      if (!group.isMapping) continue;
      let entry = group.mappingEntries.get(pair.pairIndex);
      if (entry === undefined) {
        entry = { pair, keySelected: false, valueSelected: false };
        group.mappingEntries.set(pair.pairIndex, entry);
      }
      if (target === pair.keyId) entry.keySelected = true;
      if (target === pair.valueId) entry.valueSelected = true;
    } else if (isJsonArray(reader, parentId)) {
      const kids = childIdsOf(reader, parentId);
      const idx = kids.indexOf(target);
      if (idx < 0) continue;
      let group = groups.get(parentId);
      if (group === undefined) {
        group = {
          parentId,
          isMapping: false,
          mappingEntries: new Map<number, DuplicateMappingEntry>(),
          sequenceIndices: new Set<number>(),
        };
        groups.set(parentId, group);
      }
      if (group.isMapping) continue;
      group.sequenceIndices.add(idx);
    }
  }

  const steps: Step[] = [];
  const resultIds: NodeId[] = [];

  for (const group of groups.values()) {
    const parentId = group.parentId;
    if (group.isMapping) {
      if (group.mappingEntries.size === 0) continue;
      const entries = Array.from(group.mappingEntries.values()).sort(
        (a, b) => a.pair.pairIndex - b.pair.pairIndex,
      );
      const usedKeys = new Set<string>();
      for (const existing of mappingPairsOf(reader, parentId)) {
        usedKeys.add(existing.key);
      }

      const inserted: SerializedSubtree[] = [];
      const groupResultIds: NodeId[] = [];
      for (const entry of entries) {
        const uniqueKey = generateUniqueKey(
          reader,
          parentId,
          entry.pair.key + '_copy',
          usedKeys,
        );
        usedKeys.add(uniqueKey);
        const keySub = cloneJsonKeySubtree(
          store,
          reader,
          entry.pair.keyId,
          uniqueKey,
        );
        const valueClone = cloneSubtreeWithFreshIds(
          store,
          reader,
          entry.pair.valueId,
        );
        inserted.push(keySub, valueClone);
        if (entry.keySelected) groupResultIds.push(keySub.id);
        if (entry.valueSelected) groupResultIds.push(valueClone.id);
        if (!entry.keySelected && !entry.valueSelected) {
          groupResultIds.push(valueClone.id);
        }
      }

      const lastEntry = entries[entries.length - 1]!;
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: lastEntry.pair.childIndex + 2,
        deleteCount: 0,
        insert: inserted,
      });
      for (const id of groupResultIds) resultIds.push(id);
    } else {
      if (group.sequenceIndices.size === 0) continue;
      const kids = childIdsOf(reader, parentId);
      const indices = Array.from(group.sequenceIndices).sort((a, b) => a - b);
      const clones: SerializedSubtree[] = [];
      for (const idx of indices) {
        const nodeId = kids[idx];
        if (nodeId === undefined) continue;
        clones.push(cloneSubtreeWithFreshIds(store, reader, nodeId));
      }
      if (clones.length === 0) continue;
      const maxIdx = indices[indices.length - 1]!;
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: maxIdx + 1,
        deleteCount: 0,
        insert: clones,
      });
      for (const clone of clones) resultIds.push(clone.id);
    }
  }

  if (steps.length === 0 || resultIds.length === 0) return null;

  return {
    steps,
    selectionBefore: selection,
    selectionAfter:
      resultIds.length === 1
        ? singleNode(resultIds[0]!)
        : rangeNodes(resultIds),
    label: 'Duplicate',
  };
}

// ---------------------------------------------------------------------------
// Move Sibling
// ---------------------------------------------------------------------------

export function buildMoveSiblingTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  direction: 'up' | 'down',
  viewState?: JsonViewStateStore,
): Transaction | null {
  if (selection === null) return null;
  const reader = store.reader;
  const label = direction === 'up' ? 'Move Item Up' : 'Move Item Down';

  if (selection.type === 'nodes') {
    const targets = filterTopLevelNodes(reader, selection.nodeIds);
    if (targets.length === 0) return null;
    const parentId = reader.parent(targets[0]!);
    if (parentId === NONE_ID || !reader.exists(parentId)) return null;
    if (targets.some((id) => reader.parent(id) !== parentId)) return null;

    if (isJsonObject(reader, parentId)) {
      const pairs = mappingPairsOf(reader, parentId);
      const pairIndices = new Set<number>();
      for (const target of targets) {
        const pairIndex = pairs.findIndex(
          (pair) => pair.keyId === target || pair.valueId === target,
        );
        if (pairIndex < 0) return null;
        pairIndices.add(pairIndex);
      }
      const sorted = Array.from(pairIndices).sort((a, b) => a - b);
      if (sorted.length === 0) return null;
      const minPair = sorted[0]!;
      const maxPair = sorted[sorted.length - 1]!;
      if (maxPair - minPair + 1 !== sorted.length) return null;
      const pairCount = sorted.length;
      if (direction === 'up') {
        if (minPair === 0) return null;
      } else if (maxPair === pairs.length - 1) {
        return null;
      }
      const fromIndex = minPair * 2;
      const toIndex =
        direction === 'up' ? (minPair - 1) * 2 : (minPair + 1) * 2;
      return {
        steps: [
          {
            type: 'MoveChildren',
            parentId,
            fromIndex,
            count: pairCount * 2,
            toIndex,
          },
        ],
        selectionBefore: store.selection.peek() ?? selection,
        selectionAfter: selection,
        label,
        origin: 'json.edit.moveSibling',
      };
    }

    if (isJsonArray(reader, parentId)) {
      const kids = childIdsOf(reader, parentId);
      const indices = new Set<number>();
      for (const target of targets) {
        const idx = kids.indexOf(target);
        if (idx < 0) return null;
        indices.add(idx);
      }
      const sorted = Array.from(indices).sort((a, b) => a - b);
      if (sorted.length === 0) return null;
      const minIdx = sorted[0]!;
      const maxIdx = sorted[sorted.length - 1]!;
      if (maxIdx - minIdx + 1 !== sorted.length) return null;
      const count = sorted.length;
      if (direction === 'up') {
        if (minIdx === 0) return null;
      } else if (maxIdx === kids.length - 1) {
        return null;
      }
      const toIndex = direction === 'up' ? minIdx - 1 : minIdx + 1;
      return {
        steps: [
          {
            type: 'MoveChildren',
            parentId,
            fromIndex: minIdx,
            count,
            toIndex,
          },
        ],
        selectionBefore: store.selection.peek() ?? selection,
        selectionAfter: selection,
        label,
        origin: 'json.edit.moveSibling',
      };
    }

    return null;
  }

  if (selection.type === 'cells') {
    const containerId = selection.containerId;
    if (
      containerId === NONE_ID ||
      !reader.exists(containerId) ||
      (!isJsonObject(reader, containerId) &&
        !isJsonArray(reader, containerId))
    ) {
      return null;
    }
    const tableConfig = viewState?.getTableConfig(containerId);
    if (tableConfig?.sort !== undefined) return null;

    const model = buildProjectedTableModel(reader, containerId, viewState);
    const rows = [...model.rowIds];
    const rowStart = rows.indexOf(selection.anchor.rowId);
    const rowEnd = rows.indexOf(selection.focus.rowId);
    if (rowStart < 0 || rowEnd < 0) return null;
    const rMin = Math.min(rowStart, rowEnd);
    const rMax = Math.max(rowStart, rowEnd);
    const selectedRowIds: NodeId[] = [];
    const seen = new Set<NodeId>();
    for (let r = rMin; r <= rMax; r++) {
      const rowId = rows[r];
      if (rowId === undefined || seen.has(rowId)) continue;
      seen.add(rowId);
      selectedRowIds.push(rowId);
    }
    if (selectedRowIds.length === 0) return null;

    if (isJsonArray(reader, containerId)) {
      const kids = childIdsOf(reader, containerId);
      const indices: number[] = [];
      for (const rowId of selectedRowIds) {
        const idx = kids.indexOf(rowId);
        if (idx < 0) return null;
        indices.push(idx);
      }
      indices.sort((a, b) => a - b);
      const minIdx = indices[0]!;
      const maxIdx = indices[indices.length - 1]!;
      if (maxIdx - minIdx + 1 !== indices.length) return null;
      if (direction === 'up') {
        if (minIdx === 0) return null;
      } else if (maxIdx === kids.length - 1) {
        return null;
      }
      return {
        steps: [
          {
            type: 'MoveChildren',
            parentId: containerId,
            fromIndex: minIdx,
            count: indices.length,
            toIndex: direction === 'up' ? minIdx - 1 : minIdx + 1,
          },
        ],
        selectionBefore: store.selection.peek() ?? selection,
        selectionAfter: selection,
        label,
        origin: 'json.edit.moveSibling',
      };
    }

    const pairs = mappingPairsOf(reader, containerId);
    const pairIndices: number[] = [];
    for (const rowId of selectedRowIds) {
      const pairIndex = pairs.findIndex(
        (pair) => pair.valueId === rowId,
      );
      if (pairIndex < 0) return null;
      pairIndices.push(pairIndex);
    }
    pairIndices.sort((a, b) => a - b);
    const minPair = pairIndices[0]!;
    const maxPair = pairIndices[pairIndices.length - 1]!;
    if (maxPair - minPair + 1 !== pairIndices.length) return null;
    if (direction === 'up') {
      if (minPair === 0) return null;
    } else if (maxPair === pairs.length - 1) {
      return null;
    }
    return {
      steps: [
        {
          type: 'MoveChildren',
          parentId: containerId,
          fromIndex: minPair * 2,
          count: pairIndices.length * 2,
          toIndex: direction === 'up' ? (minPair - 1) * 2 : (minPair + 1) * 2,
        },
      ],
      selectionBefore: store.selection.peek() ?? selection,
      selectionAfter: selection,
      label,
      origin: 'json.edit.moveSibling',
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Edit Scalar
// ---------------------------------------------------------------------------

export function buildEditScalarTransaction(
  store: DocStore,
  nodeId: NodeId,
  nextText: string,
): { tx: Transaction | null; error?: string } {
  const reader = store.reader;
  if (
    nodeId === NONE_ID ||
    !reader.exists(nodeId) ||
    reader.kind(nodeId) !== NodeKind.Scalar
  ) {
    return { tx: null, error: 'Selected node is not an editable scalar' };
  }

  let step: Step;

  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) {
    step = {
      type: 'SetScalar',
      nodeId,
      value: nextText,
      subKind: ScalarSubKind.String,
    };
  } else {
    const sub = reader.subKind(nodeId);
    switch (sub) {
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt: {
        const parsed = parseScalarInput(nextText, {
          mode: 'strict-number',
        });
        if (!parsed.ok) {
          return {
            tx: null,
            error: 'Invalid JSON number: "' + nextText + '"',
          };
        }
        step = {
          type: 'SetScalar',
          nodeId,
          value: parsed.raw,
          subKind: parsed.subKind,
        };
        break;
      }
      case ScalarSubKind.String: {
        const parsed = parseScalarInput(nextText, {
          mode: 'string-only',
        });
        step = {
          type: 'SetScalar',
          nodeId,
          value: parsed.ok
            ? parsed.raw
            : encodeJsonStringLiteral(nextText),
          subKind: ScalarSubKind.String,
        };
        break;
      }
      case ScalarSubKind.BoolTrue:
      case ScalarSubKind.BoolFalse: {
        const parsed = parseScalarInput(nextText, {
          mode: 'strict-boolean',
        });
        if (!parsed.ok) {
          return {
            tx: null,
            error: 'Invalid JSON boolean: "' + nextText + '"',
          };
        }
        step = {
          type: 'SetScalar',
          nodeId,
          value: parsed.raw,
          subKind: parsed.subKind,
        };
        break;
      }
      case ScalarSubKind.Null: {
        const trimmed = nextText.trim();
        if (trimmed === '' || trimmed === 'null') {
          step = {
            type: 'SetScalar',
            nodeId,
            value: 'null',
            subKind: ScalarSubKind.Null,
          };
        } else {
          const parsed = parseScalarInput(nextText, { mode: 'auto' });
          step = {
            type: 'SetScalar',
            nodeId,
            value: parsed.ok
              ? parsed.raw
              : encodeJsonStringLiteral(nextText),
            subKind: parsed.ok ? parsed.subKind : ScalarSubKind.String,
          };
        }
        break;
      }
      default:
        return { tx: null, error: 'Selected node is not an editable scalar' };
    }
  }

  return {
    tx: {
      steps: [step],
      selectionBefore: store.selection.peek(),
      selectionAfter: singleNode(nodeId),
      label: 'Edit Scalar',
    },
  };
}

// ---------------------------------------------------------------------------
// Edit Comment
// ---------------------------------------------------------------------------

export function buildSetNodeCommentTransaction(
  store: DocStore,
  nodeId: NodeId,
  slot: TriviaSlot,
  plainText: string,
  opts?: {
    readonly raw?: boolean;
    readonly preserveStyle?: boolean;
    readonly direct?: boolean;
  },
): Transaction | null {
  const reader = store.reader;
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;
  let targetId: NodeId | undefined;
  if (opts?.direct === true) {
    targetId = nodeId;
  } else {
    const targets = resolveJsonCommentTargets(reader, nodeId);
    targetId =
      slot === 'leading'
        ? targets.leadingTargetId
        : slot === 'trailing'
          ? targets.trailingTargetId
          : targets.danglingTargetId;
  }
  if (
    targetId === NONE_ID ||
    targetId === undefined ||
    !reader.exists(targetId)
  ) {
    return null;
  }
  const current = reader.triviaOf(targetId);
  const existingRaw = current?.[slot];
  const trimmedInput = plainText.trim();
  let nextRaw: string | undefined;
  if (trimmedInput.length === 0) {
    nextRaw = undefined;
  } else if (opts?.raw === true) {
    nextRaw = plainText;
  } else {
    nextRaw = encodeJsonCommentPreservingStyle(
      plainText,
      slot,
      opts?.preserveStyle === false ? undefined : existingRaw,
    );
  }
  const nextTrivia = updateTriviaSlot(current, slot, nextRaw);
  if (triviaEntriesEqual(current, nextTrivia)) return null;
  const isRemove = nextRaw === undefined;
  const selection = store.selection.peek();
  return {
    steps: [
      {
        type: 'SetTrivia',
        nodeId: targetId,
        trivia: nextTrivia,
      },
    ],
    selectionBefore: selection,
    selectionAfter: selection,
    label: isRemove ? 'Remove comment' : 'Edit comment',
    origin: 'json.edit.comment',
  };
}
