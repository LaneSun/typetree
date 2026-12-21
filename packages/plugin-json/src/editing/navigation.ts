import {
  FLAG_IS_KEY,
  NONE_ID,
  TraitBit,
  type CellCoord,
  type CellSelection,
  type DocReader,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
  type SlotSelection,
} from '@typetree/core';
import {
  childIdsOf,
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';
import {
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  buildProjectedTableModel,
  type ProjectedTableModel,
} from '../lenses/projected-table.js';
import {
  detectTabularKind,
  shouldRecommendTable,
} from '../lenses/tabular-lens.js';

export type NavigationDirection =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'home'
  | 'end'
  | 'pageUp'
  | 'pageDown'
  | 'parent'
  | 'child';

export interface NavigateOptions {
  readonly extend?: boolean;
  readonly edgeSlot?: boolean;
  readonly columnsOf?: (seqId: NodeId) => number;
  readonly columnsOfTable?: (containerId: NodeId) => readonly string[];
  readonly viewState?: JsonViewStateStore;
  readonly tableConfig?: JsonTableConfig;
  readonly isCollapsed?: (nodeId: NodeId) => boolean;
  readonly isDataTable?: (nodeId: NodeId) => boolean;
  readonly pageSize?: number;
}

function singleNode(id: NodeId): NodeSelection {
  return { type: 'nodes', anchorId: id, focusId: id, nodeIds: [id] };
}

function rangeNodes(nodeIds: readonly NodeId[]): NodeSelection | null {
  const first = nodeIds[0];
  const last = nodeIds[nodeIds.length - 1];
  if (first === undefined || last === undefined) return null;
  return { type: 'nodes', anchorId: first, focusId: last, nodeIds };
}

function slot(parentId: NodeId, index: number): SlotSelection {
  return { type: 'slot', parentId, index };
}

function pageStep(opts?: NavigateOptions): number {
  const raw = opts?.pageSize ?? 20;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 20;
  return Math.max(1, Math.floor(raw));
}

function findCellNodeId(
  reader: DocReader,
  rowId: NodeId,
  colKey: string,
): NodeId | undefined {
  if (!isJsonObject(reader, rowId)) return undefined;
  for (const pair of mappingPairsOf(reader, rowId)) {
    if (pair.key === colKey) return pair.valueId;
  }
  return undefined;
}

function makeCellCoord(
  reader: DocReader,
  rowId: NodeId,
  colKey: string,
  model?: ProjectedTableModel,
): CellCoord {
  if (colKey === TABLE_EXTRA_COL) return { rowId, colKey };
  if (model !== undefined) {
    const cellNodeId = model.getCellNodeId(rowId, colKey);
    return cellNodeId !== undefined
      ? { rowId, colKey, cellNodeId }
      : { rowId, colKey };
  }
  const cellNodeId = findCellNodeId(reader, rowId, colKey);
  return cellNodeId !== undefined
    ? { rowId, colKey, cellNodeId }
    : { rowId, colKey };
}

function firstChildOf(
  reader: DocReader,
  containerId: NodeId,
): SemanticSelection | null {
  if (isJsonObject(reader, containerId)) {
    const first = mappingPairsOf(reader, containerId)[0];
    return first !== undefined ? singleNode(first.keyId) : null;
  }
  if (isJsonArray(reader, containerId)) {
    const first = childIdsOf(reader, containerId)[0];
    return first !== undefined ? singleNode(first) : null;
  }
  return null;
}

function enterContainer(
  reader: DocReader,
  containerId: NodeId,
  opts?: NavigateOptions,
): SemanticSelection | null {
  if (opts?.isCollapsed?.(containerId) === true) return null;

  if (opts?.isDataTable?.(containerId) === true) {
    const model = buildProjectedTableModel(
      reader,
      containerId,
      opts.tableConfig ?? opts.viewState,
    );
    const firstRow = model.rowIds[0];
    const firstCol = model.columns[0];
    if (firstRow !== undefined && firstCol !== undefined) {
      return {
        type: 'cells',
        containerId,
        anchor: makeCellCoord(reader, firstRow, firstCol.key, model),
        focus: makeCellCoord(reader, firstRow, firstCol.key, model),
      };
    }
  }

  if (isJsonObject(reader, containerId)) {
    if (reader.childCount(containerId) === 0) return slot(containerId, 0);
    const first = mappingPairsOf(reader, containerId)[0];
    return first !== undefined
      ? singleNode(first.keyId)
      : slot(containerId, 0);
  }
  if (isJsonArray(reader, containerId)) {
    if (reader.childCount(containerId) === 0) return slot(containerId, 0);
    const first = childIdsOf(reader, containerId)[0];
    return first !== undefined ? singleNode(first) : slot(containerId, 0);
  }
  return null;
}

export function deriveTableColumns(
  reader: DocReader,
  containerId: NodeId,
  viewStateOrConfig?: JsonViewStateStore | JsonTableConfig | null,
): string[] {
  const model = buildProjectedTableModel(
    reader,
    containerId,
    viewStateOrConfig,
  );
  return model.columns.map((column) => column.key);
}

function navigateNodes(
  reader: DocReader,
  selection: NodeSelection,
  direction: NavigationDirection,
  opts?: NavigateOptions,
): SemanticSelection {
  const focusId = selection.focusId;
  const anchorId = selection.anchorId;
  if (!reader.exists(focusId)) return singleNode(reader.rootId);

  const parentId = reader.parent(focusId);

  if (opts?.edgeSlot === true) {
    if (direction === 'parent') {
      return parentId !== NONE_ID ? singleNode(parentId) : selection;
    }
    if (direction === 'child') {
      if (isJsonArray(reader, focusId) || isJsonObject(reader, focusId)) {
        return slot(focusId, 0);
      }
      return selection;
    }
    if (parentId === NONE_ID) {
      if (isJsonArray(reader, focusId) || isJsonObject(reader, focusId)) {
        return slot(
          focusId,
          direction === 'end' ? reader.childCount(focusId) : 0,
        );
      }
      return selection;
    }
    if (isJsonObject(reader, parentId)) {
      const pairs = mappingPairsOf(reader, parentId);
      const p = pairs.find(
        (pair) => pair.keyId === focusId || pair.valueId === focusId,
      );
      if (p === undefined) return selection;
      if (direction === 'home') return slot(parentId, 0);
      if (direction === 'end') {
        return slot(parentId, reader.childCount(parentId));
      }
      if (direction === 'up' || direction === 'left') {
        return slot(parentId, p.childIndex);
      }
      if (direction === 'down' || direction === 'right') {
        return slot(parentId, p.childIndex + 2);
      }
      return selection;
    }
    const kids = childIdsOf(reader, parentId);
    const idx = kids.indexOf(focusId);
    if (idx < 0) return selection;
    if (direction === 'home') return slot(parentId, 0);
    if (direction === 'end') return slot(parentId, kids.length);
    if (direction === 'up' || direction === 'left') {
      return slot(parentId, idx);
    }
    if (direction === 'down' || direction === 'right') {
      return slot(parentId, idx + 1);
    }
    return selection;
  }

  if (
    opts?.extend === true &&
    direction !== 'parent' &&
    direction !== 'child'
  ) {
    if (parentId === NONE_ID) return selection;
    if (isJsonObject(reader, parentId)) {
      const pairs = mappingPairsOf(reader, parentId);
      const focusPairIdx = pairs.findIndex(
        (p) => p.keyId === focusId || p.valueId === focusId,
      );
      if (focusPairIdx < 0) return selection;
      let anchorPairIdx = pairs.findIndex(
        (p) => p.keyId === anchorId || p.valueId === anchorId,
      );
      if (anchorPairIdx < 0) anchorPairIdx = focusPairIdx;
      const isKey = (reader.flags(focusId) & FLAG_IS_KEY) !== 0;
      let nextPairIdx: number;
      switch (direction) {
        case 'up':
          nextPairIdx = Math.max(0, focusPairIdx - 1);
          break;
        case 'down':
          nextPairIdx = Math.min(pairs.length - 1, focusPairIdx + 1);
          break;
        case 'home':
          nextPairIdx = 0;
          break;
        case 'end':
          nextPairIdx = pairs.length - 1;
          break;
        case 'pageUp':
          nextPairIdx = Math.max(
            0,
            focusPairIdx - pageStep(opts),
          );
          break;
        case 'pageDown':
          nextPairIdx = Math.min(
            pairs.length - 1,
            focusPairIdx + pageStep(opts),
          );
          break;
        case 'left':
        case 'right':
          return selection;
        default:
          return selection;
      }
      const lo = Math.min(anchorPairIdx, nextPairIdx);
      const hi = Math.max(anchorPairIdx, nextPairIdx);
      const nodeIds = pairs
        .slice(lo, hi + 1)
        .map((p) => (isKey ? p.keyId : p.valueId));
      const anchorPair = pairs[anchorPairIdx];
      const focusPair = pairs[nextPairIdx];
      if (anchorPair === undefined || focusPair === undefined) {
        return selection;
      }
      return {
        type: 'nodes',
        anchorId: isKey ? anchorPair.keyId : anchorPair.valueId,
        focusId: isKey ? focusPair.keyId : focusPair.valueId,
        nodeIds,
      };
    }
    const kids = childIdsOf(reader, parentId);
    const focusIdx = kids.indexOf(focusId);
    if (focusIdx < 0) return selection;
    let anchorIdx = kids.indexOf(anchorId);
    if (anchorIdx < 0) anchorIdx = focusIdx;
    const cols = Math.max(1, Math.floor(opts.columnsOf?.(parentId) ?? 1));
    let nextIdx: number;
    if (cols > 1) {
      switch (direction) {
        case 'left':
          nextIdx = Math.max(0, focusIdx - 1);
          break;
        case 'right':
          nextIdx = Math.min(kids.length - 1, focusIdx + 1);
          break;
        case 'up':
          nextIdx = focusIdx - cols >= 0 ? focusIdx - cols : focusIdx;
          break;
        case 'down':
          nextIdx =
            focusIdx + cols < kids.length ? focusIdx + cols : focusIdx;
          break;
        case 'home':
          nextIdx = 0;
          break;
        case 'end':
          nextIdx = kids.length - 1;
          break;
        case 'pageUp':
          nextIdx = Math.max(
            0,
            focusIdx - pageStep(opts) * cols,
          );
          break;
        case 'pageDown':
          nextIdx = Math.min(
            kids.length - 1,
            focusIdx + pageStep(opts) * cols,
          );
          break;
        default:
          return selection;
      }
    } else {
      switch (direction) {
        case 'up':
        case 'left':
          nextIdx = Math.max(0, focusIdx - 1);
          break;
        case 'down':
        case 'right':
          nextIdx = Math.min(kids.length - 1, focusIdx + 1);
          break;
        case 'home':
          nextIdx = 0;
          break;
        case 'end':
          nextIdx = kids.length - 1;
          break;
        case 'pageUp':
          nextIdx = Math.max(0, focusIdx - pageStep(opts));
          break;
        case 'pageDown':
          nextIdx = Math.min(
            kids.length - 1,
            focusIdx + pageStep(opts),
          );
          break;
        default:
          return selection;
      }
    }
    const anchorNode = kids[anchorIdx];
    const focusNode = kids[nextIdx];
    if (anchorNode === undefined || focusNode === undefined) return selection;
    return {
      type: 'nodes',
      anchorId: anchorNode,
      focusId: focusNode,
      nodeIds: kids.slice(
        Math.min(anchorIdx, nextIdx),
        Math.max(anchorIdx, nextIdx) + 1,
      ),
    };
  }

  if (direction === 'parent') {
    return parentId !== NONE_ID ? singleNode(parentId) : selection;
  }
  if (direction === 'child') {
    if (
      parentId !== NONE_ID &&
      isJsonObject(reader, parentId) &&
      (reader.flags(focusId) & FLAG_IS_KEY) !== 0
    ) {
      const pairs = mappingPairsOf(reader, parentId);
      const p = pairs.find((pair) => pair.keyId === focusId);
      if (p !== undefined) return singleNode(p.valueId);
    }
    return enterContainer(reader, focusId, opts) ?? selection;
  }
  if (parentId === NONE_ID) {
    if (direction === 'down' || direction === 'right') {
      return enterContainer(reader, focusId, opts) ?? selection;
    }
    return selection;
  }
  if (isJsonObject(reader, parentId)) {
    const pairs = mappingPairsOf(reader, parentId);
    const pIdx = pairs.findIndex(
      (p) => p.keyId === focusId || p.valueId === focusId,
    );
    if (pIdx < 0) return selection;
    const current = pairs[pIdx];
    if (current === undefined) return selection;
    const isKey = (reader.flags(focusId) & FLAG_IS_KEY) !== 0;
    switch (direction) {
      case 'right':
        if (isKey) return singleNode(current.valueId);
        if (isJsonObject(reader, focusId) || isJsonArray(reader, focusId)) {
          return enterContainer(reader, focusId, opts) ?? selection;
        }
        return firstChildOf(reader, focusId) ?? selection;
      case 'left':
        if (!isKey) return singleNode(current.keyId);
        return singleNode(parentId);
      case 'up': {
        if (pIdx > 0) {
          const prev = pairs[pIdx - 1];
          if (prev !== undefined) {
            return singleNode(isKey ? prev.keyId : prev.valueId);
          }
        }
        return selection;
      }
      case 'down': {
        const next = pairs[pIdx + 1];
        if (next !== undefined) {
          return singleNode(isKey ? next.keyId : next.valueId);
        }
        return selection;
      }
      case 'home': {
        const first = pairs[0];
        if (first === undefined) return selection;
        return singleNode(isKey ? first.keyId : first.valueId);
      }
      case 'end': {
        const last = pairs[pairs.length - 1];
        if (last === undefined) return selection;
        return singleNode(isKey ? last.keyId : last.valueId);
      }
      case 'pageUp':
      case 'pageDown': {
        const jump = pageStep(opts);
        const nextPairIdx =
          direction === 'pageUp'
            ? Math.max(0, pIdx - jump)
            : Math.min(pairs.length - 1, pIdx + jump);
        const next = pairs[nextPairIdx];
        if (next === undefined) return selection;
        return singleNode(isKey ? next.keyId : next.valueId);
      }
      default:
        return selection;
    }
  }

  const kids = childIdsOf(reader, parentId);
  const idx = kids.indexOf(focusId);
  if (idx < 0) return selection;
  const cols = Math.max(1, Math.floor(opts?.columnsOf?.(parentId) ?? 1));
  const pick = (index: number): SemanticSelection => {
    const id = kids[index];
    return id !== undefined ? singleNode(id) : selection;
  };
  if (cols > 1) {
    switch (direction) {
      case 'left':
        return idx > 0 ? pick(idx - 1) : selection;
      case 'right':
        return idx + 1 < kids.length ? pick(idx + 1) : selection;
      case 'up':
        return idx - cols >= 0 ? pick(idx - cols) : selection;
      case 'down':
        return idx + cols < kids.length ? pick(idx + cols) : selection;
      case 'home':
        return pick(0);
      case 'end':
        return pick(kids.length - 1);
      case 'pageUp': {
        const step = pageStep(opts) * cols;
        return idx - step >= 0 ? pick(idx - step) : pick(0);
      }
      case 'pageDown': {
        const step = pageStep(opts) * cols;
        return idx + step < kids.length
          ? pick(idx + step)
          : pick(kids.length - 1);
      }
      default:
        return selection;
    }
  }
  switch (direction) {
    case 'up':
      return idx > 0 ? pick(idx - 1) : selection;
    case 'down':
      return idx + 1 < kids.length ? pick(idx + 1) : selection;
    case 'left':
      return idx > 0 ? pick(idx - 1) : singleNode(parentId);
    case 'right':
      if (isJsonObject(reader, focusId) || isJsonArray(reader, focusId)) {
        return enterContainer(reader, focusId, opts) ?? selection;
      }
      return idx + 1 < kids.length ? pick(idx + 1) : selection;
    case 'home':
      return pick(0);
    case 'end':
      return pick(kids.length - 1);
    case 'pageUp': {
      const jump = pageStep(opts);
      return idx - jump >= 0 ? pick(idx - jump) : pick(0);
    }
    case 'pageDown': {
      const jump = pageStep(opts);
      return idx + jump < kids.length
        ? pick(idx + jump)
        : pick(kids.length - 1);
    }
    default:
      return selection;
  }
}

function navigateSlot(
  reader: DocReader,
  selection: SlotSelection,
  direction: NavigationDirection,
  opts?: NavigateOptions,
): SemanticSelection {
  const parentId = selection.parentId;
  if (
    !reader.exists(parentId) ||
    (reader.traits(parentId) & TraitBit.Container) === 0
  ) {
    return singleNode(reader.rootId);
  }
  const isMap = isJsonObject(reader, parentId);
  const step = isMap ? 2 : 1;
  const count = reader.childCount(parentId);
  const rawIndex = selection.index;
  const idx = Math.max(
    0,
    Math.min(
      count,
      isMap && rawIndex % 2 === 1 ? rawIndex + 1 : rawIndex,
    ),
  );
  if (direction === 'parent') return singleNode(parentId);

  if (opts?.edgeSlot === true) {
    switch (direction) {
      case 'up':
      case 'left':
        return slot(parentId, Math.max(0, idx - step));
      case 'down':
      case 'right':
        return slot(parentId, Math.min(count, idx + step));
      case 'home':
        return slot(parentId, 0);
      case 'end':
        return slot(parentId, count);
      case 'child':
        return idx < count
          ? singleNode(reader.childAt(parentId, idx))
          : selection;
      default:
        return selection;
    }
  }

  switch (direction) {
    case 'home':
      return slot(parentId, 0);
    case 'end':
      return slot(parentId, count);
    case 'up':
    case 'left':
      if (idx - step >= 0) {
        return singleNode(reader.childAt(parentId, idx - step));
      }
      return singleNode(parentId);
    case 'down':
    case 'right':
    case 'child':
      if (idx < count) {
        return singleNode(reader.childAt(parentId, idx));
      }
      return slot(parentId, count);
    default:
      return selection;
  }
}

function navigateCells(
  reader: DocReader,
  selection: CellSelection,
  direction: NavigationDirection,
  opts?: NavigateOptions,
): SemanticSelection {
  if (!reader.exists(selection.containerId)) {
    return singleNode(reader.rootId);
  }
  const model = buildProjectedTableModel(
    reader,
    selection.containerId,
    opts?.tableConfig ?? opts?.viewState,
  );
  const rows = [...model.rowIds];
  const cols = opts?.columnsOfTable
    ? [...opts.columnsOfTable(selection.containerId)]
    : model.columns.map((column) => column.key);
  if (rows.length === 0 || cols.length === 0) {
    return singleNode(selection.containerId);
  }
  if (direction === 'parent') return singleNode(selection.containerId);
  if (direction === 'child') {
    const preferred = selection.focus.cellNodeId;
    if (preferred !== undefined && reader.exists(preferred)) {
      return singleNode(preferred);
    }
    const lookedUp =
      selection.focus.colKey === TABLE_EXTRA_COL
        ? undefined
        : model.getCellNodeId(
            selection.focus.rowId,
            selection.focus.colKey,
          ) ??
          findCellNodeId(
            reader,
            selection.focus.rowId,
            selection.focus.colKey,
          );
    if (lookedUp !== undefined && lookedUp !== NONE_ID) {
      return singleNode(lookedUp);
    }
    return selection;
  }

  const r = rows.indexOf(selection.focus.rowId);
  const c = cols.indexOf(selection.focus.colKey);
  if (r < 0 || c < 0) return singleNode(selection.containerId);
  const jump = pageStep(opts);
  let nr = r;
  let nc = c;
  switch (direction) {
    case 'up':
      nr = Math.max(0, r - 1);
      break;
    case 'down':
      nr = Math.min(rows.length - 1, r + 1);
      break;
    case 'left':
      nc = Math.max(0, c - 1);
      break;
    case 'right':
      nc = Math.min(cols.length - 1, c + 1);
      break;
    case 'home':
      nc = 0;
      break;
    case 'end':
      nc = cols.length - 1;
      break;
    case 'pageUp':
      nr = Math.max(0, r - jump);
      break;
    case 'pageDown':
      nr = Math.min(rows.length - 1, r + jump);
      break;
    default:
      return selection;
  }
  const nextRowId = rows[nr];
  const nextColKey = cols[nc];
  if (nextRowId === undefined || nextColKey === undefined) {
    return singleNode(selection.containerId);
  }
  const nextFocus: CellCoord = makeCellCoord(
    reader,
    nextRowId,
    nextColKey,
    model,
  );
  return {
    type: 'cells',
    containerId: selection.containerId,
    anchor: opts?.extend === true ? selection.anchor : nextFocus,
    focus: nextFocus,
  };
}

function selectAllOfRoot(reader: DocReader, rootId: NodeId): SemanticSelection {
  if (isJsonObject(reader, rootId)) {
    const vals = mappingPairsOf(reader, rootId).map((p) => p.valueId);
    return rangeNodes(vals) ?? singleNode(rootId);
  }
  if (isJsonArray(reader, rootId)) {
    const kids = childIdsOf(reader, rootId);
    return rangeNodes(kids) ?? singleNode(rootId);
  }
  return singleNode(rootId);
}

function selectAllNodes(reader: DocReader, focusId: NodeId): SemanticSelection {
  if (!reader.exists(focusId)) return singleNode(reader.rootId);
  const parentId = reader.parent(focusId);
  if (parentId === NONE_ID) {
    if (isJsonObject(reader, focusId)) {
      const vals = mappingPairsOf(reader, focusId).map((p) => p.valueId);
      return rangeNodes(vals) ?? singleNode(focusId);
    }
    if (isJsonArray(reader, focusId)) {
      const kids = childIdsOf(reader, focusId);
      return rangeNodes(kids) ?? singleNode(focusId);
    }
    return singleNode(focusId);
  }
  if (isJsonObject(reader, parentId)) {
    const pairs = mappingPairsOf(reader, parentId);
    const isKey = (reader.flags(focusId) & FLAG_IS_KEY) !== 0;
    const ids = pairs.map((p) => (isKey ? p.keyId : p.valueId));
    return rangeNodes(ids) ?? singleNode(parentId);
  }
  const kids = childIdsOf(reader, parentId);
  return rangeNodes(kids) ?? singleNode(parentId);
}

export function navigateSelection(
  reader: DocReader,
  selection: SemanticSelection | null,
  direction: NavigationDirection,
  opts?: NavigateOptions,
): SemanticSelection | null {
  if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
    return null;
  }
  if (selection === null) return singleNode(reader.rootId);

  if (selection.type === 'text') {
    return direction === 'parent'
      ? singleNode(selection.nodeId)
      : selection;
  }
  if (selection.type === 'nodes') {
    return navigateNodes(reader, selection, direction, opts);
  }
  if (selection.type === 'slot') {
    return navigateSlot(reader, selection, direction, opts);
  }
  return navigateCells(reader, selection, direction, opts);
}

export interface FoldAwareNavigationResult {
  readonly selection: SemanticSelection | null;
  readonly foldNodeId?: NodeId;
  readonly unfoldNodeId?: NodeId;
}

export function navigateWithFoldAction(
  reader: DocReader,
  selection: SemanticSelection | null,
  direction: NavigationDirection,
  opts?: NavigateOptions,
): FoldAwareNavigationResult {
  if (selection?.type === 'nodes' && direction === 'right') {
    const focusId = selection.focusId;
    if (
      opts?.isCollapsed?.(focusId) === true &&
      (isJsonObject(reader, focusId) || isJsonArray(reader, focusId))
    ) {
      return { selection, unfoldNodeId: focusId };
    }
  }
  if (selection?.type === 'nodes' && direction === 'left') {
    const focusId = selection.focusId;
    if (
      (isJsonObject(reader, focusId) || isJsonArray(reader, focusId)) &&
      reader.childCount(focusId) > 0 &&
      opts?.isCollapsed?.(focusId) !== true
    ) {
      return { selection, foldNodeId: focusId };
    }
  }
  return {
    selection: navigateSelection(reader, selection, direction, opts),
  };
}

function siblingsOf(
  reader: DocReader,
  focusId: NodeId,
): { readonly parentId: NodeId; readonly ids: readonly NodeId[] } | null {
  if (!reader.exists(focusId)) return null;
  const parentId = reader.parent(focusId);
  if (parentId === NONE_ID) return null;
  if (isJsonObject(reader, parentId)) {
    const pairs = mappingPairsOf(reader, parentId);
    const isKey = (reader.flags(focusId) & FLAG_IS_KEY) !== 0;
    return {
      parentId,
      ids: pairs.map((p) => (isKey ? p.keyId : p.valueId)),
    };
  }
  if (isJsonArray(reader, parentId)) {
    return { parentId, ids: childIdsOf(reader, parentId) };
  }
  return null;
}

export function selectAllSiblings(
  reader: DocReader,
  selection: SemanticSelection | null,
  opts?: Pick<
    NavigateOptions,
    'viewState' | 'tableConfig' | 'columnsOfTable'
  >,
): SemanticSelection | null {
  if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
    return null;
  }
  if (selection === null) return selectAllOfRoot(reader, reader.rootId);
  if (selection.type === 'text') {
    return selectAllNodes(reader, selection.nodeId);
  }
  if (selection.type === 'slot') {
    const parentId = selection.parentId;
    if (!reader.exists(parentId)) return singleNode(reader.rootId);
    if (isJsonObject(reader, parentId)) {
      const vals = mappingPairsOf(reader, parentId).map((p) => p.valueId);
      return rangeNodes(vals) ?? singleNode(parentId);
    }
    const kids = childIdsOf(reader, parentId);
    return rangeNodes(kids) ?? singleNode(parentId);
  }
  if (selection.type === 'cells') {
    const containerId = selection.containerId;
    const model = buildProjectedTableModel(
      reader,
      containerId,
      opts?.tableConfig ?? opts?.viewState,
    );
    const rows = [...model.rowIds];
    const cols = opts?.columnsOfTable
      ? [...opts.columnsOfTable(containerId)]
      : model.columns.map((column) => column.key);
    if (rows.length === 0 || cols.length === 0) return selection;
    const firstRow = rows[0];
    const lastRow = rows[rows.length - 1];
    const firstCol = cols[0];
    const lastCol = cols[cols.length - 1];
    if (
      firstRow === undefined ||
      lastRow === undefined ||
      firstCol === undefined ||
      lastCol === undefined
    ) {
      return selection;
    }
    const wholeColumnSelected =
      selection.anchor.colKey === selection.focus.colKey &&
      ((selection.anchor.rowId === firstRow &&
        selection.focus.rowId === lastRow) ||
        (selection.anchor.rowId === lastRow &&
          selection.focus.rowId === firstRow));
    const anchor = wholeColumnSelected
      ? makeCellCoord(reader, firstRow, firstCol, model)
      : makeCellCoord(reader, firstRow, selection.focus.colKey, model);
    const focus = wholeColumnSelected
      ? makeCellCoord(reader, lastRow, lastCol, model)
      : makeCellCoord(reader, lastRow, selection.focus.colKey, model);
    return { type: 'cells', containerId, anchor, focus };
  }
  return selectAllNodes(reader, selection.focusId);
}

export function selectAllProgressive(
  reader: DocReader,
  selection: SemanticSelection | null,
  opts?: Pick<
    NavigateOptions,
    'viewState' | 'tableConfig' | 'columnsOfTable'
  >,
): SemanticSelection | null {
  if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
    return null;
  }
  if (selection === null) return selectAllOfRoot(reader, reader.rootId);

  if (selection.type === 'cells') {
    const containerId = selection.containerId;
    if (!reader.exists(containerId)) return selection;
    const model = buildProjectedTableModel(
      reader,
      containerId,
      opts?.tableConfig ?? opts?.viewState,
    );
    const rows = [...model.rowIds];
    const cols = opts?.columnsOfTable
      ? [...opts.columnsOfTable(containerId)]
      : model.columns.map((column) => column.key);
    if (rows.length === 0 || cols.length === 0) return selection;

    const anchorRow = rows.indexOf(selection.anchor.rowId);
    const focusRow = rows.indexOf(selection.focus.rowId);
    const anchorCol = cols.indexOf(selection.anchor.colKey);
    const focusCol = cols.indexOf(selection.focus.colKey);
    if (anchorRow < 0 || focusRow < 0 || anchorCol < 0 || focusCol < 0) {
      return selection;
    }
    const firstRow = rows[0]!;
    const lastRow = rows[rows.length - 1]!;
    const firstCol = cols[0]!;
    const lastCol = cols[cols.length - 1]!;

    const singleCell =
      selection.anchor.rowId === selection.focus.rowId &&
      selection.anchor.colKey === selection.focus.colKey;
    if (singleCell && cols.length > 1) {
      const rowId = selection.focus.rowId;
      return {
        type: 'cells',
        containerId,
        anchor: makeCellCoord(reader, rowId, firstCol, model),
        focus: makeCellCoord(reader, rowId, lastCol, model),
      };
    }

    const rMin = Math.min(anchorRow, focusRow);
    const rMax = Math.max(anchorRow, focusRow);
    const cMin = Math.min(anchorCol, focusCol);
    const cMax = Math.max(anchorCol, focusCol);
    const entireTable =
      rMin === 0 &&
      rMax === rows.length - 1 &&
      cMin === 0 &&
      cMax === cols.length - 1;
    if (entireTable) return singleNode(containerId);

    return {
      type: 'cells',
      containerId,
      anchor: makeCellCoord(reader, firstRow, firstCol, model),
      focus: makeCellCoord(reader, lastRow, lastCol, model),
    };
  }

  if (selection.type === 'nodes') {
    const focusId = selection.focusId;
    if (!reader.exists(focusId)) return singleNode(reader.rootId);
    const parentId = reader.parent(focusId);
    if (parentId === NONE_ID) return singleNode(reader.rootId);
    const siblings = siblingsOf(reader, focusId);
    if (siblings !== null) {
      const selected = new Set(selection.nodeIds);
      const allSiblingsSelected =
        selection.nodeIds.length === siblings.ids.length &&
        siblings.ids.every((id) => selected.has(id));
      if (allSiblingsSelected) return singleNode(parentId);
    }
    return selectAllNodes(reader, focusId);
  }

  return selectAllSiblings(reader, selection, opts);
}

export type JsonProjectionTargetMode = 'tree' | 'table' | 'split' | 'raw';

function resolvedLensMode(
  viewState: JsonViewStateStore | undefined,
  nodeId: NodeId,
): 'auto' | 'block' | 'table' | 'matrix' | 'raw' | undefined {
  if (viewState === undefined) return undefined;
  const maybeGetter = viewState as JsonViewStateStore & {
    readonly getLensMode?: (
      id: NodeId,
    ) => 'auto' | 'block' | 'table' | 'matrix' | 'raw' | undefined;
  };
  if (typeof maybeGetter.getLensMode === 'function') {
    return maybeGetter.getLensMode(nodeId);
  }
  return viewState.get(nodeId)?.lensMode;
}

function projectNodeSelectionToTableCell(
  reader: DocReader,
  viewState: JsonViewStateStore | undefined,
  focusId: NodeId,
): CellSelection | null {
  if (focusId === NONE_ID || !reader.exists(focusId)) return null;

  let tableId: NodeId | undefined;
  let current = focusId;
  let guard = 0;
  while (current !== NONE_ID && reader.exists(current) && guard++ < 100_000) {
    if (detectTabularKind(reader, current) !== null) {
      tableId = current;
      break;
    }
    current = reader.parent(current);
  }
  if (tableId === undefined) return null;

  const model = buildProjectedTableModel(reader, tableId, viewState);
  const firstColumn = model.columns[0];
  if (firstColumn === undefined) return null;

  const cellSelection = (
    rowId: NodeId,
    colKey: string,
    cellNodeId?: NodeId,
  ): CellSelection => {
    const coord: CellCoord =
      cellNodeId !== undefined
        ? { rowId, colKey, cellNodeId }
        : { rowId, colKey };
    return { type: 'cells', containerId: tableId!, anchor: coord, focus: coord };
  };

  if (focusId === tableId) {
    const firstRow = model.rowIds[0];
    if (firstRow === undefined) return null;
    const colKey = firstColumn.key;
    const cellNodeId =
      colKey === TABLE_EXTRA_COL
        ? undefined
        : model.getCellNodeId(firstRow, colKey);
    return cellSelection(firstRow, colKey, cellNodeId);
  }

  let node = focusId;
  guard = 0;
  while (
    node !== NONE_ID &&
    reader.exists(node) &&
    reader.parent(node) !== tableId &&
    guard++ < 100_000
  ) {
    node = reader.parent(node);
  }
  if (node === NONE_ID || reader.parent(node) !== tableId) return null;

  const isMap = isJsonObject(reader, tableId);
  if (isMap && (reader.flags(node) & FLAG_IS_KEY) !== 0) {
    const pair = mappingPairsOf(reader, tableId).find(
      (entry) => entry.keyId === node,
    );
    if (pair === undefined) return null;
    return cellSelection(pair.valueId, TABLE_MAP_KEY_COL, node);
  }

  const rowId = node;
  if (focusId === rowId) {
    const colKey = firstColumn.key;
    const cellNodeId =
      colKey === TABLE_EXTRA_COL
        ? undefined
        : model.getCellNodeId(rowId, colKey);
    return cellSelection(rowId, colKey, cellNodeId);
  }

  if (!isJsonObject(reader, rowId)) return null;
  let cellNode = focusId;
  guard = 0;
  while (
    cellNode !== NONE_ID &&
    reader.exists(cellNode) &&
    reader.parent(cellNode) !== rowId &&
    guard++ < 100_000
  ) {
    cellNode = reader.parent(cellNode);
  }
  if (cellNode === NONE_ID || reader.parent(cellNode) !== rowId) {
    return null;
  }

  const pairs = mappingPairsOf(reader, rowId);
  if ((reader.flags(cellNode) & FLAG_IS_KEY) !== 0) {
    const pair = pairs.find((entry) => entry.keyId === cellNode);
    if (pair === undefined) return null;
    return cellSelection(rowId, pair.key, pair.valueId);
  }
  const pair = pairs.find((entry) => entry.valueId === cellNode);
  if (pair === undefined) return null;
  return cellSelection(rowId, pair.key, pair.valueId);
}

function sanitizeCellCoord(
  model: ProjectedTableModel,
  coord: CellCoord,
): CellCoord {
  if (coord.colKey === TABLE_EXTRA_COL) {
    return { rowId: coord.rowId, colKey: coord.colKey };
  }
  const cellNodeId = model.getCellNodeId(coord.rowId, coord.colKey);
  return cellNodeId !== undefined
    ? { rowId: coord.rowId, colKey: coord.colKey, cellNodeId }
    : { rowId: coord.rowId, colKey: coord.colKey };
}

export function projectSelectionForViewMode(
  reader: DocReader,
  viewState: JsonViewStateStore | undefined,
  selection: SemanticSelection | null,
  targetMode: JsonProjectionTargetMode,
): SemanticSelection | null {
  if (selection === null) return null;

  if (targetMode === 'table') {
    if (selection.type === 'cells') {
      const containerId = selection.containerId;
      if (
        containerId === NONE_ID ||
        !reader.exists(containerId) ||
        (!isJsonObject(reader, containerId) &&
          !isJsonArray(reader, containerId))
      ) {
        return selection;
      }
      const model = buildProjectedTableModel(reader, containerId, viewState);
      return {
        type: 'cells',
        containerId,
        anchor: sanitizeCellCoord(model, selection.anchor),
        focus: sanitizeCellCoord(model, selection.focus),
      };
    }
    if (selection.type === 'nodes') {
      return (
        projectNodeSelectionToTableCell(
          reader,
          viewState,
          selection.focusId,
        ) ?? selection
      );
    }
    if (selection.type === 'text') {
      return (
        projectNodeSelectionToTableCell(reader, viewState, selection.nodeId) ??
        selection
      );
    }
    return selection;
  }

  if (selection.type !== 'cells') return selection;
  const containerId = selection.containerId;
  const lensMode = resolvedLensMode(viewState, containerId) ?? 'auto';

  if (targetMode === 'raw') {
    // Raw mode always projects cells back to the focused node.
  } else if (
    lensMode === 'block' ||
    lensMode === 'matrix' ||
    lensMode === 'raw'
  ) {
    // Not rendered as an inline DataTable.
  } else if (targetMode === 'tree' || targetMode === 'split') {
    const inlineTable =
      lensMode === 'table' ||
      (lensMode === 'auto' && shouldRecommendTable(reader, containerId));
    if (inlineTable) return selection;
  } else {
    return selection;
  }

  if (!reader.exists(containerId)) return selection;
  const model = buildProjectedTableModel(reader, containerId, viewState);
  const focus = selection.focus;
  const candidates: NodeId[] = [];
  if (focus.cellNodeId !== undefined) candidates.push(focus.cellNodeId);
  if (focus.colKey !== TABLE_EXTRA_COL) {
    const fromModel = model.getCellNodeId(focus.rowId, focus.colKey);
    if (fromModel !== undefined) candidates.push(fromModel);
  }
  candidates.push(focus.rowId, containerId);
  for (const candidate of candidates) {
    if (
      candidate !== NONE_ID &&
      reader.exists(candidate)
    ) {
      return singleNode(candidate);
    }
  }
  return selection;
}
