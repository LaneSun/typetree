import { describe, expect, it } from 'vitest';
import {
  clonePatchNode,
  DocReader,
  DocStore,
  FLAG_DIRTY,
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_HAS_TRIVIA,
  FLAG_IS_KEY,
  FLAG_LAZY,
  FLAG_TOMBSTONE,
  KeyInternTable,
  MemoryWalSink,
  META_FLAGS_MASK,
  NODE_BYTES,
  NODE_KIND_TRAITS,
  NODE_STRIDE,
  NONE_ID,
  NodeKind,
  packMeta,
  ScalarSubKind,
  selectionEquals,
  TapeBuilder,
  TraitBit,
  unpackFlags,
  unpackKind,
  unpackSubKind,
  unpackTypeExt,
  W_AUX_IDX,
  type CellSelection,
  type NodeId,
  type SemanticSelection,
  type SerializedSubtree,
  type Step,
  type Transaction,
  type ViewStateEffect,
} from '@typetree/core';

function buildInitialTree(): {
  store: DocStore;
  rootId: NodeId;
  initialScalarId: NodeId;
  nodeCount: number;
} {
  const keys = new KeyInternTable();
  let source = '';
  const nextSpan = (text: string): [number, number] => {
    const start = source.length;
    source += text;
    return [start, source.length];
  };
  const builder = new TapeBuilder(128);
  const addScalar = (
    subKind: ScalarSubKind,
    raw: string,
    flags = 0,
    typeExt = 0,
  ): NodeId => {
    const [start, end] = nextSpan(raw);
    return builder.addScalar(subKind, start, end, flags, typeExt);
  };
  const addKey = (key: string): NodeId => {
    const raw = JSON.stringify(key);
    const [start, end] = nextSpan(raw);
    return builder.addKey(keys.intern(key), start, end);
  };
  const addContainer = (
    kind: typeof NodeKind.Sequence | typeof NodeKind.Mapping | typeof NodeKind.Construct,
    typeExt = 0,
  ): NodeId => builder.addContainer(kind, 0, 0, 0, typeExt);
  const addPair = (parent: NodeId, key: string, valueId: NodeId): NodeId => {
    const keyId = addKey(key);
    builder.appendChild(parent, keyId);
    builder.appendChild(parent, valueId);
    return keyId;
  };

  const root = addContainer(NodeKind.Mapping);
  const nameScalar = addScalar(ScalarSubKind.String, '"typetree"');
  addPair(root, 'name', nameScalar);
  addPair(root, 'version', addScalar(ScalarSubKind.Number, '1', 0, 1));
  addPair(root, 'flag', addScalar(ScalarSubKind.BoolTrue, 'true'));

  const items = addContainer(NodeKind.Sequence);
  addPair(root, 'items', items);

  const row0 = addContainer(NodeKind.Mapping);
  builder.appendChild(items, row0);
  addPair(row0, 'id', addScalar(ScalarSubKind.Number, '10'));
  addPair(row0, 'label', addScalar(ScalarSubKind.String, '"alpha"'));
  const childrenSeq = addContainer(NodeKind.Sequence);
  addPair(row0, 'children', childrenSeq);
  builder.appendChild(childrenSeq, addScalar(ScalarSubKind.Number, '11'));
  builder.appendChild(childrenSeq, addScalar(ScalarSubKind.Number, '12'));
  const construct = addContainer(NodeKind.Construct);
  builder.appendChild(childrenSeq, construct);
  addPair(construct, 'kind', addScalar(ScalarSubKind.String, '"expr"'));
  builder.appendChild(construct, addScalar(ScalarSubKind.Number, '99'));

  const row1 = addContainer(NodeKind.Mapping);
  builder.appendChild(items, row1);
  addPair(row1, 'id', addScalar(ScalarSubKind.Number, '20'));
  addPair(row1, 'label', addScalar(ScalarSubKind.String, '"beta"'));
  const nestedMap = addContainer(NodeKind.Mapping);
  addPair(row1, 'nested', nestedMap);
  addPair(nestedMap, 'a', addScalar(ScalarSubKind.String, '"x"'));
  addPair(nestedMap, 'b', addScalar(ScalarSubKind.BoolFalse, 'false'));

  const row2 = addContainer(NodeKind.Mapping);
  builder.appendChild(items, row2);
  addPair(row2, 'id', addScalar(ScalarSubKind.Number, '30'));
  addPair(row2, 'label', addScalar(ScalarSubKind.String, '"gamma"'));
  builder.appendChild(items, addScalar(ScalarSubKind.String, '"item3"'));

  const meta = addContainer(NodeKind.Mapping);
  addPair(root, 'meta', meta);
  addPair(meta, 'x', addScalar(ScalarSubKind.String, '"mx"'));
  addPair(meta, 'y', addScalar(ScalarSubKind.Number, '-5'));
  const arr = addContainer(NodeKind.Sequence);
  addPair(meta, 'arr', arr);
  builder.appendChild(arr, addContainer(NodeKind.Construct));
  builder.appendChild(arr, addContainer(NodeKind.Sequence));
  const innerMap = addContainer(NodeKind.Mapping);
  builder.appendChild(arr, innerMap);
  addPair(innerMap, 'k', addScalar(ScalarSubKind.String, '"v"'));
  builder.appendChild(arr, addScalar(ScalarSubKind.Null, 'null'));

  const sourceBytes = new TextEncoder().encode(source);
  const finished = builder.finish(root);
  const store = new DocStore({
    tape: finished.tape,
    rootId: root,
    sourceBytes,
    keys,
  });
  return {
    store,
    rootId: root,
    initialScalarId: nameScalar,
    nodeCount: finished.nodeCount,
  };
}

function canonical(value: unknown): unknown {
  if (value === undefined) return { __undefined__: true };
  if (value === null) return null;
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj).sort()) {
      out[key] = canonical(obj[key]);
    }
    return out;
  }
  return value;
}

function snapshotNode(reader: DocReader, id: NodeId): unknown {
  const children: unknown[] = [];
  for (const child of reader.childrenOf(id)) {
    children.push(snapshotNode(reader, child));
  }
  return {
    id,
    kind: reader.kind(id),
    subKind: reader.subKind(id),
    flags: reader.flags(id),
    typeExt: reader.typeExt(id),
    parent: reader.parent(id),
    children,
    rawText: reader.rawText(id),
    keyId: reader.keyIdOf(id),
    key: canonical(reader.keyOf(id)),
    attrs: canonical(reader.attrsOf(id)),
    trivia: canonical(reader.triviaOf(id)),
    spanStart: reader.spanStart(id),
    spanEnd: reader.spanEnd(id),
  };
}

interface ViewCoord {
  readonly viewId: string;
  readonly nodeId: NodeId;
  readonly key: string;
}

function snapshotState(
  store: DocStore,
  trackedViews: readonly ViewCoord[],
): unknown {
  const viewStates: unknown[] = [];
  for (const coord of trackedViews) {
    const value = store.getViewState(coord.nodeId, coord.key, coord.viewId);
    if (value !== undefined) {
      viewStates.push({
        viewId: coord.viewId,
        nodeId: coord.nodeId,
        key: coord.key,
        value: canonical(value),
      });
    }
  }
  return {
    tree: snapshotNode(store.reader, store.reader.rootId),
    viewStates,
    selection: canonical(store.selection()),
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, maxExclusive: number): number {
  return Math.floor(rng() * maxExclusive);
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

interface LiveNodes {
  readonly all: NodeId[];
  readonly containers: NodeId[];
  readonly scalars: NodeId[];
}

function collectLiveNodes(reader: DocReader, rootId: NodeId): LiveNodes {
  const all: NodeId[] = [];
  const containers: NodeId[] = [];
  const scalars: NodeId[] = [];
  const stack: NodeId[] = [rootId];
  const sequence = NodeKind.Sequence;
  const mapping = NodeKind.Mapping;
  const construct = NodeKind.Construct;
  const scalar = NodeKind.Scalar;
  while (stack.length > 0) {
    const id = stack.pop()!;
    all.push(id);
    const kind = reader.kind(id);
    if (kind === sequence || kind === mapping || kind === construct) {
      containers.push(id);
    } else if (kind === scalar) {
      scalars.push(id);
    }
    const children: NodeId[] = [];
    for (const child of reader.childrenOf(id)) children.push(child);
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]!);
    }
  }
  return { all, containers, scalars };
}

function buildFuzzTest(seed = 0x1a2b3c4d): void {
  const { store, rootId, initialScalarId } = buildInitialTree();
  const rng = mulberry32(seed);
  let nextToken = 0;

  const trackedViews: ViewCoord[] = [];
  const trackedViewKeys = new Set<string>();
  const trackView = (coord: ViewCoord): void => {
    const key = `${coord.viewId}\u0000${coord.nodeId}\u0000${coord.key}`;
    if (trackedViewKeys.has(key)) return;
    trackedViewKeys.add(key);
    trackedViews.push(coord);
  };

  const initialViewCoord: ViewCoord = {
    viewId: 'default',
    nodeId: rootId,
    key: 'array.columns',
  };
  store.setViewStateDirect(
    initialViewCoord.nodeId,
    initialViewCoord.key,
    ['name', 'version'],
    initialViewCoord.viewId,
  );
  trackView(initialViewCoord);

  const initialSelection: SemanticSelection = {
    type: 'nodes',
    anchorId: rootId,
    focusId: initialScalarId,
    nodeIds: [rootId, initialScalarId],
  };
  store.setSelection(initialSelection);
  const initialSnapshot = snapshotState(store, trackedViews);

  const makeScalarSubtree = (): SerializedSubtree => {
    const id = store.allocId();
    const token = nextToken++;
    return {
      id,
      kind: NodeKind.Scalar,
      subKind: ScalarSubKind.String,
      flags: 0,
      typeExt: randInt(rng, 5),
      raw: `"v${token}"`,
      spanStart: 0,
      spanEnd: 0,
      children: [],
    };
  };

  const makeKeySubtree = (): SerializedSubtree => {
    const id = store.allocId();
    const token = nextToken++;
    const key = `f${token}`;
    return {
      id,
      kind: NodeKind.Scalar,
      subKind: ScalarSubKind.String,
      flags: FLAG_IS_KEY,
      typeExt: 0,
      raw: JSON.stringify(key),
      keyId: store.reader.keys.intern(key),
      spanStart: 0,
      spanEnd: 0,
      children: [],
    };
  };

  const makeSubtree = (depth: number): SerializedSubtree => {
    if (depth <= 0 || rng() < 0.4) return makeScalarSubtree();
    const kindRoll = rng();
    const kind =
      kindRoll < 0.34
        ? NodeKind.Sequence
        : kindRoll < 0.67
          ? NodeKind.Mapping
          : NodeKind.Construct;
    const id = store.allocId();
    const children: SerializedSubtree[] = [];
    if (kind === NodeKind.Mapping) {
      const pairs = 1 + randInt(rng, 2);
      for (let p = 0; p < pairs; p++) {
        children.push(makeKeySubtree());
        if (rng() < 0.35 && depth > 1) {
          children.push(makeSubtree(depth - 1));
        } else {
          children.push(makeScalarSubtree());
        }
      }
    } else {
      const count = randInt(rng, 3);
      for (let c = 0; c < count; c++) {
        children.push(makeSubtree(depth - 1));
      }
    }
    return {
      id,
      kind,
      subKind: 0,
      flags: 0,
      typeExt: randInt(rng, 5),
      spanStart: 0,
      spanEnd: 0,
      children,
    };
  };

  const makeNodesSelection = (info: LiveNodes): SemanticSelection => {
    const pool = info.all.slice();
    const count = 1 + randInt(rng, Math.min(3, pool.length));
    const ids: NodeId[] = [];
    for (let i = 0; i < count; i++) {
      const index = randInt(rng, pool.length);
      ids.push(pool.splice(index, 1)[0]!);
    }
    return {
      type: 'nodes',
      anchorId: ids[0]!,
      focusId: ids[ids.length - 1]!,
      nodeIds: ids,
    };
  };

  const makeSelection = (
    info: LiveNodes,
    variant: number,
    excludedScalarId: NodeId | undefined,
  ): SemanticSelection => {
    if (variant === 0) return makeNodesSelection(info);
    if (variant === 1) {
      const parentId = pick(rng, info.containers);
      const index = randInt(rng, store.reader.childCount(parentId) + 1);
      const selection: SemanticSelection = {
        type: 'slot',
        parentId,
        index,
        ...(rng() < 0.4 ? { fieldKey: `field-${randInt(rng, 4)}` } : {}),
      };
      return selection;
    }
    if (variant === 2) {
      let scalars = info.scalars;
      if (excludedScalarId !== undefined) {
        const filtered = scalars.filter((id) => id !== excludedScalarId);
        if (filtered.length > 0) scalars = filtered;
      }
      if (scalars.length === 0) return makeNodesSelection(info);
      const nodeId = pick(rng, scalars);
      const len = store.reader.rawText(nodeId).length;
      const maxOffset = Math.min(len, 12);
      let anchorOffset = randInt(rng, maxOffset + 1);
      let focusOffset = randInt(rng, maxOffset + 1);
      if (nodeId === excludedScalarId) {
        anchorOffset = 0;
        focusOffset = 0;
      }
      return { type: 'text', nodeId, anchorOffset, focusOffset };
    }
    const cellContainers = info.containers.filter(
      (id) => store.reader.childCount(id) > 0,
    );
    if (cellContainers.length === 0) return makeNodesSelection(info);
    const containerId = pick(rng, cellContainers);
    const rows: NodeId[] = [];
    for (const child of store.reader.childrenOf(containerId)) rows.push(child);
    const anchorRow = pick(rng, rows);
    const focusRow = pick(rng, rows);
    const colKey = pick(rng, ['name', 'role', 'id']);
    const cellFor = (): NodeId =>
      rng() < 0.3 ? pick(rng, info.all) : NONE_ID;
    return {
      type: 'cells',
      containerId,
      anchor: { rowId: anchorRow, colKey, cellNodeId: cellFor() },
      focus: { rowId: focusRow, colKey, cellNodeId: cellFor() },
    };
  };

  const counts = {
    SpliceChildren: 0,
    MoveChildren: 0,
    Reparent: 0,
    SetScalar: 0,
    SetAttr: 0,
    SetTrivia: 0,
    viewEffects: 0,
    selectionTransactions: 0,
    selections: { nodes: 0, slot: 0, text: 0, cells: 0 },
  };

  let selectionCounter = 0;

  for (let iteration = 0; iteration < 1000; iteration++) {
    const reader = store.reader;
    const info = collectLiveNodes(reader, rootId);
    const op = Math.floor(rng() * 6);
    let step: Step;
    let canSelectAfter = false;

    if (op === 0) {
      const parentId = pick(rng, info.containers);
      const len = reader.childCount(parentId);
      const liveCount = info.all.length;
      let index = randInt(rng, len + 1);
      let maxDelete = Math.min(len - index, 3);
      if (liveCount > 120 && maxDelete === 0 && len > 0) {
        index = Math.max(0, len - 3);
        maxDelete = Math.min(len - index, 3);
      }
      let deleteCount =
        maxDelete > 0 && rng() < (liveCount > 120 ? 0.8 : 0.55)
          ? 1 + randInt(rng, maxDelete)
          : 0;
      let insertCount = 0;
      if (liveCount < 30) {
        insertCount = 1 + randInt(rng, 2);
      } else if (rng() < (liveCount > 120 ? 0.35 : 0.7)) {
        insertCount = 1 + randInt(rng, 2);
      }
      if (deleteCount === 0 && insertCount === 0) insertCount = 1;
      const insert: SerializedSubtree[] = [];
      for (let i = 0; i < insertCount; i++) {
        insert.push(makeSubtree(rng() < 0.25 ? 2 : 1));
      }
      step = {
        type: 'SpliceChildren',
        parentId,
        index,
        deleteCount,
        insert,
      };
    } else if (op === 1) {
      const candidates = info.containers.filter(
        (id) => reader.childCount(id) > 0,
      );
      const parentId = pick(rng, candidates);
      const len = reader.childCount(parentId);
      const maxCount = Math.min(3, len);
      const count = 1 + randInt(rng, maxCount);
      const fromIndex = randInt(rng, len - count + 1);
      const remainingLen = len - count;
      let toIndex = randInt(rng, remainingLen + 1);
      if (toIndex === fromIndex && remainingLen > 0) {
        toIndex = (toIndex + 1) % (remainingLen + 1);
      }
      step = {
        type: 'MoveChildren',
        parentId,
        fromIndex,
        count,
        toIndex,
      };
      canSelectAfter = true;
    } else if (op === 2) {
      const movable = info.all.filter(
        (id) => id !== rootId && reader.parent(id) !== NONE_ID,
      );
      const pool = movable.slice();
      const maxMove = Math.min(3, pool.length);
      const moveCount = 1 + randInt(rng, maxMove);
      const nodeIds: NodeId[] = [];
      for (let i = 0; i < moveCount; i++) {
        const index = randInt(rng, pool.length);
        nodeIds.push(pool.splice(index, 1)[0]!);
      }
      const isInSubtree = (candidate: NodeId, ancestor: NodeId): boolean => {
        let current = candidate;
        let guard = 0;
        while (current !== NONE_ID && guard++ < 1_000_000) {
          if (current === ancestor) return true;
          const parent = reader.parent(current);
          if (parent === current) break;
          current = parent;
        }
        return false;
      };
      const eligibleTargets = info.containers.filter((target) =>
        nodeIds.every((id) => !isInSubtree(target, id)),
      );
      const newParentId = pick(rng, eligibleTargets);
      const working = new Map<NodeId, NodeId[]>();
      const getWorking = (parentId: NodeId): NodeId[] => {
        let arr = working.get(parentId);
        if (arr === undefined) {
          arr = [];
          for (const child of reader.childrenOf(parentId)) arr.push(child);
          working.set(parentId, arr);
        }
        return arr;
      };
      for (const id of nodeIds) {
        const oldParent = reader.parent(id);
        const children = getWorking(oldParent);
        const idx = children.indexOf(id);
        if (idx >= 0) children.splice(idx, 1);
      }
      const targetChildren = getWorking(newParentId);
      const newIndex = randInt(rng, targetChildren.length + 1);
      step = {
        type: 'Reparent',
        nodeIds,
        newParentId,
        newIndex,
      };
    } else if (op === 3) {
      const nodeId = pick(rng, info.scalars);
      const isKey = (reader.flags(nodeId) & FLAG_IS_KEY) !== 0;
      const token = nextToken++;
      step = {
        type: 'SetScalar',
        nodeId,
        value: isKey ? `k${token}` : `"f${token}"`,
        ...(isKey
          ? { subKind: ScalarSubKind.String }
          : { subKind: pick(rng, [ScalarSubKind.String, ScalarSubKind.Number, ScalarSubKind.BoolTrue]) }),
      };
      canSelectAfter = true;
    } else if (op === 4) {
      const nodeId = pick(rng, info.all);
      const key = pick(rng, ['attr-a', 'attr-b', 'note']);
      const valueRoll = rng();
      let value: unknown;
      if (valueRoll < 0.2) value = undefined;
      else if (valueRoll < 0.4) value = `text-${nextToken++}`;
      else if (valueRoll < 0.6) value = nextToken++;
      else if (valueRoll < 0.75) value = [1, `v${nextToken++}`, null];
      else if (valueRoll < 0.9) value = { nested: true, token: nextToken++ };
      else value = null;
      step = { type: 'SetAttr', nodeId, key, value };
      canSelectAfter = true;
    } else {
      const nodeId = pick(rng, info.all);
      const triviaRoll = randInt(rng, 4);
      const trivia =
        triviaRoll === 0
          ? undefined
          : triviaRoll === 1
            ? { leading: ' ', trailing: '\n' }
            : triviaRoll === 2
              ? { leading: `/*${nextToken++}*/` }
              : { trailing: ` //${nextToken++}` };
      step = { type: 'SetTrivia', nodeId, trivia };
      canSelectAfter = true;
    }

    const viewEffects: ViewStateEffect[] = [];
    if (rng() < 0.6) {
      const nodeId = pick(rng, info.all);
      const useTable = rng() < 0.5;
      const viewId = useTable ? 'table' : 'default';
      const key = rng() < 0.75 ? 'array.columns' : 'collapsed';
      const prev = store.getViewState(nodeId, key, viewId);
      let next: unknown;
      if (key === 'array.columns') {
        next =
          rng() < 0.8
            ? ['name', 'role', `col${nextToken++}`]
            : undefined;
      } else {
        next = rng() < 0.8 ? rng() < 0.5 : undefined;
      }
      viewEffects.push({
        ...(useTable ? { viewId } : {}),
        nodeId,
        key,
        prev,
        next,
      });
      trackView({ viewId, nodeId, key });
    }

    let selectionAfter: SemanticSelection | undefined;
    if (canSelectAfter) {
      const variant = selectionCounter % 4;
      selectionCounter++;
      selectionAfter = makeSelection(
        info,
        variant,
        step.type === 'SetScalar' ? step.nodeId : undefined,
      );
    }

    const transaction: Transaction = {
      label: `fuzz-${iteration}`,
      steps: [step],
      ...(viewEffects.length > 0 ? { viewEffects } : {}),
      ...(selectionAfter !== undefined ? { selectionAfter } : {}),
    };
    store.dispatch(transaction);
    counts[step.type]++;
    counts.viewEffects += viewEffects.length;
    if (selectionAfter !== undefined) {
      counts.selectionTransactions++;
      counts.selections[selectionAfter.type]++;
    }
  }

  expect(counts.SpliceChildren).toBeGreaterThan(50);
  expect(counts.MoveChildren).toBeGreaterThan(50);
  expect(counts.Reparent).toBeGreaterThan(50);
  expect(counts.SetScalar).toBeGreaterThan(50);
  expect(counts.SetAttr).toBeGreaterThan(50);
  expect(counts.SetTrivia).toBeGreaterThan(50);
  expect(counts.viewEffects).toBeGreaterThan(50);
  expect(counts.selectionTransactions).toBeGreaterThan(100);
  expect(counts.selections.nodes).toBeGreaterThan(20);
  expect(counts.selections.slot).toBeGreaterThan(20);
  expect(counts.selections.text).toBeGreaterThan(20);
  expect(counts.selections.cells).toBeGreaterThan(20);
  expect(store.history.undoCount).toBe(1000);

  const finalSnapshot = snapshotState(store, trackedViews);

  for (let i = 0; i < 1000; i++) {
    expect(store.history.undo()).toBe(true);
  }
  expect(store.history.undo()).toBe(false);
  expect(store.history.canUndo.value).toBe(false);
  expect(store.history.undoCount).toBe(0);
  expect(store.history.redoCount).toBe(1000);

  const afterUndoSnapshot = snapshotState(store, trackedViews);
  expect(afterUndoSnapshot).toStrictEqual(initialSnapshot);

  for (let i = 0; i < 1000; i++) {
    expect(store.history.redo()).toBe(true);
  }
  expect(store.history.redo()).toBe(false);
  expect(store.history.canRedo.value).toBe(false);
  expect(store.history.undoCount).toBe(1000);
  expect(store.history.redoCount).toBe(0);

  const afterRedoSnapshot = snapshotState(store, trackedViews);
  expect(afterRedoSnapshot).toStrictEqual(finalSnapshot);
}

function snapshotOverlay(store: DocStore): unknown {
  const overlay = store.reader.overlay;
  const patches = Array.from(overlay.patches.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([id, patch]) => [id, canonical(clonePatchNode(patch))]);
  return {
    patches,
    patchedBits: Array.from(overlay.patchedBits.words),
    childrenPatchedBits: Array.from(overlay.childrenPatchedBits.words),
    dirty: Array.from(overlay.dirty.words),
    structureDirty: Array.from(overlay.structureDirty.words),
    childrenPatchCount: overlay.childrenPatchCount,
  };
}

function makeSimpleStore(): {
  store: DocStore;
  rootId: NodeId;
  scalarId: NodeId;
} {
  const builder = new TapeBuilder(8);
  const rootId = builder.addContainer(NodeKind.Sequence, 0, 6);
  const scalarId = builder.addScalar(ScalarSubKind.String, 0, 6);
  builder.appendChild(rootId, scalarId);
  const sourceBytes = new TextEncoder().encode('"init"');
  const finished = builder.finish(rootId);
  const store = new DocStore({
    tape: finished.tape,
    rootId,
    sourceBytes,
    keys: new KeyInternTable(),
  });
  return { store, rootId, scalarId };
}

describe('BaseTape 32-byte layout and TapeBuilder', () => {
  it('packs and unpacks meta bitfields at boundary values', () => {
    expect(NODE_STRIDE).toBe(8);
    expect(NODE_BYTES).toBe(32);
    expect(NONE_ID).toBe(0xffff_ffff);

    const allFlags =
      FLAG_DIRTY |
      FLAG_HAS_TRIVIA |
      FLAG_HAS_DUP_KEY |
      FLAG_LAZY |
      FLAG_HAS_ERROR |
      FLAG_IS_KEY |
      FLAG_TOMBSTONE;
    const typeExts = [0, 1, 0x7fff, 0xffff];
    for (const typeExtId of typeExts) {
      for (let kind = 0; kind <= 6; kind++) {
        for (let subKind = 0; subKind < 16; subKind++) {
          const meta = packMeta(kind as NodeKind, subKind, allFlags, typeExtId);
          expect(unpackKind(meta)).toBe(kind);
          expect(unpackSubKind(meta)).toBe(subKind);
          expect(unpackFlags(meta)).toBe(allFlags & META_FLAGS_MASK);
          expect(unpackTypeExt(meta)).toBe(typeExtId);
        }
      }
    }
    const individualFlags = [
      FLAG_DIRTY,
      FLAG_HAS_TRIVIA,
      FLAG_HAS_DUP_KEY,
      FLAG_LAZY,
      FLAG_HAS_ERROR,
      FLAG_IS_KEY,
      FLAG_TOMBSTONE,
    ];
    for (const flag of individualFlags) {
      const meta = packMeta(NodeKind.Mapping, 3, flag, 7);
      expect(unpackFlags(meta)).toBe(flag);
      expect(unpackKind(meta)).toBe(NodeKind.Mapping);
      expect(unpackSubKind(meta)).toBe(3);
      expect(unpackTypeExt(meta)).toBe(7);
    }
  });

  it('maps kind traits in O(1) and combines key/error flag traits in DocReader', () => {
    expect(NODE_KIND_TRAITS[NodeKind.None]).toBe(0);
    expect(NODE_KIND_TRAITS[NodeKind.Scalar]).toBe(TraitBit.Scalar);
    expect(NODE_KIND_TRAITS[NodeKind.Sequence]).toBe(
      TraitBit.Container | TraitBit.Seq,
    );
    expect(NODE_KIND_TRAITS[NodeKind.Mapping]).toBe(
      TraitBit.Container | TraitBit.Mapping,
    );
    expect(NODE_KIND_TRAITS[NodeKind.Construct]).toBe(
      TraitBit.Container | TraitBit.Construct,
    );
    expect(NODE_KIND_TRAITS[NodeKind.AliasRef]).toBe(TraitBit.Ref);
    expect(NODE_KIND_TRAITS[NodeKind.Error]).toBe(TraitBit.Error);

    const builder = new TapeBuilder(4);
    const keyNode = builder.addScalar(
      ScalarSubKind.String,
      0,
      0,
      FLAG_IS_KEY | FLAG_HAS_ERROR,
    );
    const mappingNode = builder.addContainer(
      NodeKind.Mapping,
      0,
      0,
      FLAG_HAS_ERROR,
    );
    const finished = builder.finish(0);
    const reader = new DocReader({
      tape: finished.tape,
      rootId: 0,
      keys: new KeyInternTable(),
    });
    expect(reader.traits(keyNode)).toBe(
      TraitBit.Scalar | TraitBit.Key | TraitBit.Error,
    );
    expect(reader.traits(mappingNode)).toBe(
      TraitBit.Container | TraitBit.Mapping | TraitBit.Error,
    );
  });

  it('auto-expands, stores key ids in W_AUX_IDX, and indexes >64 children', () => {
    const keys = new KeyInternTable();
    const keyId = keys.intern('alpha');
    const keyBuilder = new TapeBuilder(1);
    const keyNode = keyBuilder.addKey(keyId, 0, 5);
    const keyFinished = keyBuilder.finish(keyNode);
    expect(keyFinished.nodeCount).toBe(1);
    expect(keyFinished.tape[(keyNode << 3) + W_AUX_IDX]).toBe(keyId);
    const keyReader = new DocReader({
      tape: keyFinished.tape,
      rootId: keyNode,
      keys,
    });
    expect(keyReader.keyIdOf(keyNode)).toBe(keyId);
    expect(keyReader.keyOf(keyNode)).toBe('alpha');

    const builder = new TapeBuilder(1);
    const largeRoot = builder.addContainer(NodeKind.Sequence, 0, 0);
    const childIds: NodeId[] = [];
    for (let i = 0; i < 120; i++) {
      const childId = builder.addScalar(ScalarSubKind.Number, 0, 0);
      childIds.push(childId);
      builder.appendChild(largeRoot, childId);
    }
    expect(builder.count).toBe(121);
    const finished = builder.finish(largeRoot);
    expect(finished.nodeCount).toBe(121);
    expect(finished.tape.byteLength).toBe(
      (121 * NODE_STRIDE + 120) * 4,
    );
    const reader = new DocReader({
      tape: finished.tape,
      rootId: largeRoot,
      keys,
    });
    expect(reader.childCount(largeRoot)).toBe(120);
    for (let i = 0; i < 120; i++) {
      expect(reader.childAt(largeRoot, i)).toBe(childIds[i]);
    }
    expect(reader.childAt(largeRoot, 120)).toBe(NONE_ID);
    expect(reader.childAt(largeRoot, -1)).toBe(NONE_ID);
    const traversed: NodeId[] = [];
    for (const id of reader.childrenOf(largeRoot)) traversed.push(id);
    expect(traversed).toEqual(childIds);

    // Capacity growth beyond the initial constructor hint.
    const small = new TapeBuilder(1);
    const smallRoot = small.addContainer(NodeKind.Sequence, 0, 0);
    let lastId: NodeId = NONE_ID;
    for (let i = 0; i < 200; i++) {
      lastId = small.addScalar(ScalarSubKind.Number, 0, 0);
      small.appendChild(smallRoot, lastId);
    }
    const smallFinished = small.finish(smallRoot);
    expect(smallFinished.nodeCount).toBe(201);
    const smallReader = new DocReader({
      tape: smallFinished.tape,
      rootId: smallRoot,
      keys,
    });
    expect(smallReader.childCount(smallRoot)).toBe(200);
    expect(smallReader.childAt(smallRoot, 199)).toBe(lastId);
  });
});

describe('DocStore 1,000-step seeded fuzz and history round trip', () => {
  it('preserves exact state through 1,000 mixed steps, undo, and redo', () => {
    for (const seed of [0x1a2b3c4d, 0x12345678, 0xdeadbeef, 0x0badf00d, 42]) {
      buildFuzzTest(seed);
    }
  });
});

describe('DocStore atomic rollback', () => {
  it('restores overlay, bitsets, view state, rev, alloc ids, selection, history, and listeners', () => {
    const { store, rootId, scalarId } = makeSimpleStore();
    store.setSelection({
      type: 'nodes',
      anchorId: rootId,
      focusId: scalarId,
      nodeIds: [rootId, scalarId],
    });
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications++;
    });
    const internals = store as unknown as { _nextId: number };
    const baseline = {
      overlay: canonical(snapshotOverlay(store)),
      rev: store.rev,
      readerRev: store.reader.rev,
      revSignal: store.revSignal.peek(),
      nextId: internals._nextId,
      selection: canonical(store.selection()),
      undoCount: store.history.undoCount,
      redoCount: store.history.redoCount,
      dirtyScalar: store.reader.overlay.dirty.isDirty(scalarId),
      structureRoot: store.reader.overlay.structureDirty.isDirty(rootId),
      viewState: canonical(store.getViewState(rootId, 'array.columns')),
      notifications,
    };

    const insertedId = 5000;
    const insertedSubtree: SerializedSubtree = {
      id: insertedId,
      kind: NodeKind.Scalar,
      subKind: ScalarSubKind.String,
      flags: 0,
      typeExt: 0,
      raw: '"inserted"',
      spanStart: 0,
      spanEnd: 0,
      children: [],
    };
    const badTransaction: Transaction = {
      label: 'atomic-fail-step',
      steps: [
        { type: 'SetScalar', nodeId: scalarId, value: '"mutated"' },
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 1,
          deleteCount: 0,
          insert: [insertedSubtree],
        },
        {
          type: 'SetAttr',
          nodeId: scalarId,
          key: 'color',
          value: { r: 255, g: 0, b: 0 },
        },
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 999,
          deleteCount: 0,
          insert: [],
        },
      ],
      viewEffects: [
        {
          nodeId: rootId,
          key: 'array.columns',
          prev: undefined,
          next: ['a', 'b'],
        },
      ],
    };

    expect(() => store.dispatch(badTransaction)).toThrow();
    expect(canonical(snapshotOverlay(store))).toStrictEqual(baseline.overlay);
    expect(store.rev).toBe(baseline.rev);
    expect(store.reader.rev).toBe(baseline.readerRev);
    expect(store.revSignal.peek()).toBe(baseline.revSignal);
    expect(internals._nextId).toBe(baseline.nextId);
    expect(canonical(store.selection())).toStrictEqual(baseline.selection);
    expect(store.history.undoCount).toBe(baseline.undoCount);
    expect(store.history.redoCount).toBe(baseline.redoCount);
    expect(store.reader.overlay.dirty.isDirty(scalarId)).toBe(baseline.dirtyScalar);
    expect(store.reader.overlay.structureDirty.isDirty(rootId)).toBe(
      baseline.structureRoot,
    );
    expect(canonical(store.getViewState(rootId, 'array.columns'))).toStrictEqual(
      baseline.viewState,
    );
    expect(notifications).toBe(baseline.notifications);
    expect(store.reader.rawText(scalarId)).toBe('"init"');
    expect(store.reader.attrsOf(scalarId)).toBeUndefined();

    // Failure after view effects are applied (invalid selectionAfter) also
    // restores view state and all overlay mutations.
    const badSelectionTransaction: Transaction = {
      label: 'atomic-fail-selection',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"changed"' }],
      viewEffects: [
        {
          viewId: 'table',
          nodeId: rootId,
          key: 'array.columns',
          prev: undefined,
          next: ['x', 'y'],
        },
      ],
      selectionAfter: {
        type: 'slot',
        parentId: scalarId,
        index: 0,
      },
    };
    expect(() => store.dispatch(badSelectionTransaction)).toThrow();
    expect(canonical(snapshotOverlay(store))).toStrictEqual(baseline.overlay);
    expect(store.rev).toBe(baseline.rev);
    expect(internals._nextId).toBe(baseline.nextId);
    expect(canonical(store.selection())).toStrictEqual(baseline.selection);
    expect(store.history.undoCount).toBe(baseline.undoCount);
    expect(canonical(store.getViewState(rootId, 'array.columns', 'table'))).toStrictEqual(
      canonical(undefined),
    );
    expect(notifications).toBe(baseline.notifications);

    unsubscribe();
  });
});

describe('Heterogeneous ghost-slot CellSelection undo', () => {
  it('removes inserted ghost cell and restores NONE_ID cell selection on undo', () => {
    const keys = new KeyInternTable();
    const builder = new TapeBuilder(16);
    const addKey = (key: string): NodeId =>
      builder.addKey(keys.intern(key), 0, 0);
    const addScalar = (): NodeId =>
      builder.addScalar(ScalarSubKind.String, 0, 0);

    const tableId = builder.addContainer(NodeKind.Sequence, 0, 0);
    const row0Id = builder.addContainer(NodeKind.Mapping, 0, 0);
    builder.appendChild(tableId, row0Id);
    builder.appendChild(row0Id, addKey('name'));
    builder.appendChild(row0Id, addScalar());
    builder.appendChild(row0Id, addKey('role'));
    builder.appendChild(row0Id, addScalar());

    const row1Id = builder.addContainer(NodeKind.Mapping, 0, 0);
    builder.appendChild(tableId, row1Id);
    builder.appendChild(row1Id, addKey('name'));
    builder.appendChild(row1Id, addScalar());

    const finished = builder.finish(tableId);
    const store = new DocStore({
      tape: finished.tape,
      rootId: tableId,
      keys,
    });

    const initialGhostCellSelection: CellSelection = {
      type: 'cells',
      containerId: tableId,
      anchor: { rowId: row1Id, colKey: 'role', cellNodeId: NONE_ID },
      focus: { rowId: row1Id, colKey: 'role', cellNodeId: NONE_ID },
    };
    store.setSelection(initialGhostCellSelection);
    expect(selectionEquals(store.selection(), initialGhostCellSelection)).toBe(true);

    const keyNodeId = store.allocId();
    const valId = store.allocId();
    const roleKeySubtree: SerializedSubtree = {
      id: keyNodeId,
      kind: NodeKind.Scalar,
      subKind: ScalarSubKind.String,
      flags: FLAG_IS_KEY,
      typeExt: 0,
      raw: '"role"',
      keyId: keys.intern('role'),
      spanStart: 0,
      spanEnd: 0,
      children: [],
    };
    const staffSubtree: SerializedSubtree = {
      id: valId,
      kind: NodeKind.Scalar,
      subKind: ScalarSubKind.String,
      flags: 0,
      typeExt: 0,
      raw: '"staff"',
      spanStart: 0,
      spanEnd: 0,
      children: [],
    };

    store.dispatch({
      label: 'insert ghost cell',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: row1Id,
          index: store.reader.childCount(row1Id),
          deleteCount: 0,
          insert: [roleKeySubtree, staffSubtree],
        },
      ],
      selectionAfter: {
        type: 'cells',
        containerId: tableId,
        anchor: { rowId: row1Id, colKey: 'role', cellNodeId: valId },
        focus: { rowId: row1Id, colKey: 'role', cellNodeId: valId },
      },
    });

    expect(store.reader.childCount(row1Id)).toBe(4);
    expect(store.reader.exists(valId)).toBe(true);
    let roleKeyNodes = 0;
    for (const childId of store.reader.childrenOf(row1Id)) {
      if (store.reader.keyOf(childId) === 'role') roleKeyNodes++;
    }
    expect(roleKeyNodes).toBe(1);
    expect(store.selection()?.type).toBe('cells');

    expect(store.history.undo()).toBe(true);
    expect(store.reader.childCount(row1Id)).toBe(2);
    expect(store.reader.exists(keyNodeId)).toBe(false);
    expect(store.reader.exists(valId)).toBe(false);
    roleKeyNodes = 0;
    for (const childId of store.reader.childrenOf(row1Id)) {
      if (store.reader.keyOf(childId) === 'role') roleKeyNodes++;
    }
    expect(roleKeyNodes).toBe(0);
    expect(selectionEquals(store.selection(), initialGhostCellSelection)).toBe(true);
  });
});

describe('HistoryStack grouping, multi-step undo/redo, middleware, and WAL', () => {
  it('merges consecutive groupKey transactions and honors breakGroup', () => {
    const { store, scalarId } = makeSimpleStore();
    const wal = new MemoryWalSink();
    store.history.setWalSink(wal);

    store.dispatch({
      label: 'type',
      groupKey: 'typing',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"a"' }],
    });
    store.dispatch({
      label: 'type',
      groupKey: 'typing',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"ab"' }],
    });
    store.dispatch({
      label: 'type',
      groupKey: 'typing',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"abc"' }],
    });

    expect(store.history.undoCount).toBe(1);
    expect(store.history.entries[0]!.forwardSteps).toHaveLength(3);
    expect(store.history.entries[0]!.inverseSteps).toHaveLength(3);
    expect(store.reader.rawText(scalarId)).toBe('"abc"');

    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(scalarId)).toBe('"init"');
    expect(store.history.canUndo.value).toBe(false);
    expect(store.history.canRedo.value).toBe(true);

    expect(store.history.redo()).toBe(true);
    expect(store.reader.rawText(scalarId)).toBe('"abc"');
    expect(store.history.undoCount).toBe(1);
    expect(store.history.redoCount).toBe(0);

    store.history.breakGroup();
    store.dispatch({
      label: 'type',
      groupKey: 'typing',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"abcd"' }],
    });
    expect(store.history.undoCount).toBe(2);
    store.history.breakGroup();
    store.dispatch({
      label: 'type',
      groupKey: 'typing',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"abcde"' }],
    });
    expect(store.history.undoCount).toBe(3);
  });

  it('supports multi-step undo(3)/redo(2)', () => {
    const { store, scalarId } = makeSimpleStore();
    for (let i = 1; i <= 5; i++) {
      store.dispatch({
        label: `set-${i}`,
        steps: [
          { type: 'SetScalar', nodeId: scalarId, value: `"v${i}"` },
        ],
      });
    }
    expect(store.history.undoCount).toBe(5);
    expect(store.reader.rawText(scalarId)).toBe('"v5"');

    expect(store.history.undo(3)).toBe(true);
    expect(store.history.undoCount).toBe(2);
    expect(store.history.redoCount).toBe(3);
    expect(store.reader.rawText(scalarId)).toBe('"v2"');

    expect(store.history.redo(2)).toBe(true);
    expect(store.history.undoCount).toBe(4);
    expect(store.history.redoCount).toBe(1);
    expect(store.reader.rawText(scalarId)).toBe('"v4"');

    expect(store.history.undo(0)).toBe(false);
    expect(store.history.redo(-1)).toBe(false);
    expect(store.history.redo()).toBe(true);
    expect(store.reader.rawText(scalarId)).toBe('"v5"');
    expect(store.history.canRedo.value).toBe(false);
  });

  it('runs TxMiddleware in onion order with replacement and disposal', () => {
    const { store, scalarId } = makeSimpleStore();
    const events: string[] = [];
    const labels: string[] = [];
    store.subscribe((event) => labels.push(event.label));

    const off1 = store.useMiddleware((tr, next) => {
      events.push(`1-before:${tr.label}`);
      const rev = next({ ...tr, label: `${tr.label}+m1` });
      events.push(`1-after:${rev}`);
      return rev + 100;
    });
    const off2 = store.useMiddleware((tr, next) => {
      events.push(`2-before:${tr.label}`);
      const rev = next(tr);
      events.push(`2-after:${rev}`);
      return rev;
    });

    const result = store.dispatch({
      label: 'base',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"m"' }],
    });
    expect(result).toBe(101);
    expect(store.rev).toBe(1);
    expect(events).toEqual([
      '1-before:base',
      '2-before:base+m1',
      '2-after:1',
      '1-after:1',
    ]);
    expect(labels).toEqual(['base+m1']);
    expect(store.history.entries[0]!.label).toBe('base+m1');

    off1();
    off1();
    off2();
    events.length = 0;
    const second = store.dispatch({
      label: 'plain',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"p"' }],
    });
    expect(second).toBe(2);
    expect(events).toEqual([]);
  });

  it('records dispatch/undo/redo in MemoryWalSink', () => {
    const { store, rootId, scalarId } = makeSimpleStore();
    const wal = new MemoryWalSink();
    store.history.setWalSink(wal);

    const selectionAfter: SemanticSelection = {
      type: 'text',
      nodeId: scalarId,
      anchorOffset: 0,
      focusOffset: 2,
    };
    store.dispatch({
      label: 'wal-edit',
      origin: 'test',
      steps: [{ type: 'SetScalar', nodeId: scalarId, value: '"wal"' }],
      viewEffects: [
        {
          nodeId: rootId,
          key: 'array.columns',
          prev: undefined,
          next: ['name', 'role'],
        },
      ],
      selectionAfter,
    });
    expect(store.history.undo()).toBe(true);
    expect(store.history.redo()).toBe(true);

    expect(wal.length).toBe(3);
    expect(wal.records.map((r) => r.seq)).toEqual([0, 1, 2]);
    expect(wal.records.map((r) => r.type)).toEqual(['dispatch', 'undo', 'redo']);
    expect(wal.records.map((r) => r.kind)).toEqual(['dispatch', 'undo', 'redo']);
    const dispatchRecord = wal.records[0]!;
    expect(dispatchRecord.label).toBe('wal-edit');
    expect(dispatchRecord.origin).toBe('test');
    expect(dispatchRecord.forwardSteps).toHaveLength(1);
    expect(dispatchRecord.inverseSteps).toHaveLength(1);
    expect(dispatchRecord.viewEffects).toHaveLength(1);
    expect(dispatchRecord.selectionAfter).toStrictEqual(selectionAfter);
    expect(dispatchRecord.transaction?.label).toBe('wal-edit');
    const undoRecord = wal.records[1]!;
    expect(undoRecord.forwardSteps).toHaveLength(1);
    expect(undoRecord.inverseSteps).toHaveLength(1);
    expect(undoRecord.viewEffects).toHaveLength(1);
    expect(undoRecord.selectionAfter).toBeNull();
    const redoRecord = wal.records[2]!;
    expect(redoRecord.label).toBe('wal-edit');
    expect(redoRecord.selectionAfter).toStrictEqual(selectionAfter);

    const beforeUndoCount = store.history.undoCount;
    const beforeWalLength = wal.length;
    store.dispatch({
      label: 'no-history',
      addToHistory: false,
      steps: [{ type: 'SetAttr', nodeId: scalarId, key: 'x', value: 1 }],
    });
    expect(store.history.undoCount).toBe(beforeUndoCount);
    expect(wal.length).toBe(beforeWalLength + 1);
    expect(wal.records[wal.records.length - 1]!.label).toBe('no-history');

    const sinkCopy = new MemoryWalSink();
    sinkCopy.write(dispatchRecord);
    expect(sinkCopy.toArray()).toEqual([dispatchRecord]);
    sinkCopy.clear();
    expect(sinkCopy.length).toBe(0);
  });
});
