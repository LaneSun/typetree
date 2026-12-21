import { describe, expect, it } from 'vitest';
import {
  DocStore,
  FLAG_IS_KEY,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  getTapeNodeCount,
  validateSelection,
  type CellCoord,
  type CellSelection,
  type DocReader,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
  type SerializedSubtree,
  type SlotSelection,
} from '@typetree/core';
import { Context } from '@typetree/kernel';
import {
  JSON_I18N_EN,
  JSON_I18N_ZH,
  JSON_KEYMAP_BINDINGS,
  TYPE_SELECTOR_ITEMS,
  TYPETREE_CLIPBOARD_MIME,
  buildClearTransaction,
  buildClipboardPayload,
  buildDeleteSelectionTransaction,
  buildDuplicateSelectionTransaction,
  buildEditScalarTransaction,
  buildExtractTransaction,
  buildJsTransformTransaction,
  buildPasteTransaction,
  buildQuickInsertTransaction,
  buildRestructRowsTransaction,
  buildRestructTransaction,
  buildSwitchTypeTransaction,
  buildToggleBooleanTransaction,
  createJsonCommands,
  deriveTableColumns,
  evaluateJsTransformExpression,
  jsonJsTransformPlugin,
  navigateSelection,
  parseClipboardInput,
  queryJsonPath,
  searchJsonDocument,
  selectAllSiblings,
  serializeClipboardPayload,
  type JsonCommandDeps,
  type JsonQuickInsertKind,
} from '../src/editing/index.js';
import {
  VIEW_KEY_LENS_MODE,
  VIEW_KEY_MATRIX_COLS,
  childIdsOf,
  encodeJsonStringLiteral,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
} from '../src/contracts.js';

// ---------------------------------------------------------------------------
// Fixture helper: build a real DocStore from a JS value with UTF-8 spans
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function createStoreFromJson(value: unknown): DocStore {
  const builder = new TapeBuilder(64);
  const keys = new KeyInternTable();
  let bytePos = 0;
  const pieces: string[] = [];

  const emit = (text: string): { start: number; end: number } => {
    const start = bytePos;
    pieces.push(text);
    bytePos += encoder.encode(text).length;
    return { start, end: bytePos };
  };

  const build = (current: unknown): NodeId => {
    if (current === null || current === undefined) {
      const span = emit('null');
      return builder.addScalar(ScalarSubKind.Null, span.start, span.end);
    }
    if (typeof current === 'boolean') {
      const span = emit(current ? 'true' : 'false');
      return builder.addScalar(
        current ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
        span.start,
        span.end,
      );
    }
    if (typeof current === 'bigint') {
      const span = emit(current.toString());
      return builder.addScalar(ScalarSubKind.BigInt, span.start, span.end);
    }
    if (typeof current === 'number') {
      const span = emit(String(current));
      return builder.addScalar(ScalarSubKind.Number, span.start, span.end);
    }
    if (typeof current === 'string') {
      const span = emit(JSON.stringify(current));
      return builder.addScalar(ScalarSubKind.String, span.start, span.end);
    }
    if (Array.isArray(current)) {
      const start = bytePos;
      emit('[');
      const id = builder.addContainer(NodeKind.Sequence, start, start);
      for (let i = 0; i < current.length; i++) {
        if (i > 0) emit(',');
        builder.appendChild(id, build(current[i]));
      }
      const end = emit(']').end;
      builder.setSpan(id, start, end);
      return id;
    }
    if (typeof current === 'object') {
      const start = bytePos;
      emit('{');
      const id = builder.addContainer(NodeKind.Mapping, start, start);
      const entries = Object.entries(current as Record<string, unknown>);
      for (let i = 0; i < entries.length; i++) {
        const [key, val] = entries[i]!;
        if (i > 0) emit(',');
        const keySpan = emit(JSON.stringify(key));
        const keyId = builder.addKey(
          keys.intern(key),
          keySpan.start,
          keySpan.end,
        );
        builder.appendChild(id, keyId);
        emit(':');
        builder.appendChild(id, build(val));
      }
      const end = emit('}').end;
      builder.setSpan(id, start, end);
      return id;
    }
    const span = emit('null');
    return builder.addScalar(ScalarSubKind.Null, span.start, span.end);
  };

  const rootId = build(value);
  const sourceBytes = encoder.encode(pieces.join(''));
  const finished = builder.finish(rootId);
  return DocStore.fromTape(
    finished.tape,
    finished.rootId,
    sourceBytes,
    keys,
  );
}

function jsonOf(store: DocStore): unknown {
  return materializeJsonValue(store.reader, store.reader.rootId);
}

function nodeSel(id: NodeId): NodeSelection {
  return { type: 'nodes', anchorId: id, focusId: id, nodeIds: [id] };
}

function rangeSel(ids: readonly NodeId[]): NodeSelection {
  return {
    type: 'nodes',
    anchorId: ids[0]!,
    focusId: ids[ids.length - 1]!,
    nodeIds: ids.slice(),
  };
}

function slotSel(
  parentId: NodeId,
  index: number,
  fieldKey?: string,
): SlotSelection {
  return {
    type: 'slot',
    parentId,
    index,
    ...(fieldKey !== undefined ? { fieldKey } : {}),
  };
}

function findPair(reader: DocReader, mappingId: NodeId, key: string) {
  const pair = mappingPairsOf(reader, mappingId).find((p) => p.key === key);
  if (pair === undefined) {
    throw new Error(`Missing mapping pair "${key}"`);
  }
  return pair;
}

function cellCoord(reader: DocReader, rowId: NodeId, colKey: string): CellCoord {
  const pair = mappingPairsOf(reader, rowId).find((p) => p.key === colKey);
  return pair !== undefined
    ? { rowId, colKey, cellNodeId: pair.valueId }
    : { rowId, colKey };
}

function cellSelection(
  reader: DocReader,
  containerId: NodeId,
  startRowId: NodeId,
  startCol: string,
  endRowId: NodeId,
  endCol: string,
): CellSelection {
  return {
    type: 'cells',
    containerId,
    anchor: cellCoord(reader, startRowId, startCol),
    focus: cellCoord(reader, endRowId, endCol),
  };
}

function collectKeySubtrees(sub: SerializedSubtree): SerializedSubtree[] {
  const out: SerializedSubtree[] = [];
  const walk = (node: SerializedSubtree): void => {
    if ((node.flags & FLAG_IS_KEY) !== 0) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(sub);
  return out;
}

function serializedToValue(sub: SerializedSubtree): unknown {
  if ((sub.flags & FLAG_IS_KEY) !== 0) return sub.raw ?? '';
  if (sub.kind === NodeKind.Scalar) {
    switch (sub.subKind) {
      case ScalarSubKind.Null:
        return null;
      case ScalarSubKind.BoolFalse:
        return false;
      case ScalarSubKind.BoolTrue:
        return true;
      case ScalarSubKind.Number:
        return Number(sub.raw ?? '0');
      case ScalarSubKind.BigInt:
        return sub.raw ?? '0';
      case ScalarSubKind.String:
      default:
        return JSON.parse(sub.raw ?? '""');
    }
  }
  if (sub.kind === NodeKind.Sequence) {
    return sub.children.map(serializedToValue);
  }
  if (sub.kind === NodeKind.Mapping) {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i + 1 < sub.children.length; i += 2) {
      const keySub = sub.children[i]!;
      const valSub = sub.children[i + 1]!;
      obj[String(keySub.raw ?? '')] = serializedToValue(valSub);
    }
    return obj;
  }
  return null;
}

function findMappingSubPair(
  sub: SerializedSubtree,
  key: string,
): SerializedSubtree {
  for (let i = 0; i + 1 < sub.children.length; i += 2) {
    if (sub.children[i]!.raw === key) return sub.children[i + 1]!;
  }
  throw new Error(`Missing serialized pair "${key}"`);
}

// ---------------------------------------------------------------------------
// 1. 2D Structural Navigation
// ---------------------------------------------------------------------------

describe('navigation.ts — 2D structural navigation', () => {
  it('initializes null selection to root and enters first child on down/right/child', () => {
    const arrStore = createStoreFromJson([10, 20]);
    const r = arrStore.reader;
    const rootArr = r.rootId;
    const arrKids = childIdsOf(r, rootArr);

    const init = navigateSelection(r, null, 'down');
    expect(init).toEqual(nodeSel(rootArr));

    for (const dir of ['down', 'right', 'child'] as const) {
      expect(navigateSelection(r, nodeSel(rootArr), dir)).toEqual(
        nodeSel(arrKids[0]!),
      );
    }

    const objStore = createStoreFromJson({ a: 1, b: 2 });
    const or = objStore.reader;
    const rootObj = or.rootId;
    const firstKey = findPair(or, rootObj, 'a').keyId;
    expect(navigateSelection(or, null, 'down')).toEqual(nodeSel(rootObj));
    for (const dir of ['down', 'right', 'child'] as const) {
      expect(navigateSelection(or, nodeSel(rootObj), dir)).toEqual(
        nodeSel(firstKey),
      );
    }
  });

  it('enters SlotSelection(0) for empty object and empty array containers', () => {
    const emptyObj = createStoreFromJson({});
    const or = emptyObj.reader;
    expect(navigateSelection(or, nodeSel(or.rootId), 'down')).toEqual(
      slotSel(or.rootId, 0),
    );
    expect(navigateSelection(or, nodeSel(or.rootId), 'child')).toEqual(
      slotSel(or.rootId, 0),
    );

    const emptyArr = createStoreFromJson([]);
    const ar = emptyArr.reader;
    expect(navigateSelection(ar, nodeSel(ar.rootId), 'down')).toEqual(
      slotSel(ar.rootId, 0),
    );
    expect(navigateSelection(ar, nodeSel(ar.rootId), 'right')).toEqual(
      slotSel(ar.rootId, 0),
    );
    expect(navigateSelection(ar, nodeSel(ar.rootId), 'child')).toEqual(
      slotSel(ar.rootId, 0),
    );
  });

  it('navigates mapping key/value columns horizontally and vertically', () => {
    const store = createStoreFromJson({ a: 1, b: 2, c: 3 });
    const r = store.reader;
    const root = r.rootId;
    const a = findPair(r, root, 'a');
    const b = findPair(r, root, 'b');
    const c = findPair(r, root, 'c');

    // key -> value (right), value -> key (left), key -> parent (left)
    expect(navigateSelection(r, nodeSel(a.keyId), 'right')).toEqual(
      nodeSel(a.valueId),
    );
    expect(navigateSelection(r, nodeSel(a.valueId), 'left')).toEqual(
      nodeSel(a.keyId),
    );
    expect(navigateSelection(r, nodeSel(a.keyId), 'left')).toEqual(
      nodeSel(root),
    );

    // vertical movement stays in the same column
    expect(navigateSelection(r, nodeSel(b.keyId), 'up')).toEqual(nodeSel(a.keyId));
    expect(navigateSelection(r, nodeSel(b.keyId), 'down')).toEqual(nodeSel(c.keyId));
    expect(navigateSelection(r, nodeSel(b.valueId), 'up')).toEqual(nodeSel(a.valueId));
    expect(navigateSelection(r, nodeSel(b.valueId), 'down')).toEqual(nodeSel(c.valueId));
    expect(navigateSelection(r, nodeSel(b.keyId), 'home')).toEqual(nodeSel(a.keyId));
    expect(navigateSelection(r, nodeSel(b.keyId), 'end')).toEqual(nodeSel(c.keyId));
    expect(navigateSelection(r, nodeSel(b.valueId), 'home')).toEqual(nodeSel(a.valueId));
    expect(navigateSelection(r, nodeSel(b.valueId), 'end')).toEqual(nodeSel(c.valueId));

    // clamping at bounds
    expect(navigateSelection(r, nodeSel(a.keyId), 'up')).toEqual(nodeSel(a.keyId));
    expect(navigateSelection(r, nodeSel(c.keyId), 'down')).toEqual(nodeSel(c.keyId));
  });

  it('navigates a 1D Sequence with up/down/left/right/home/end/parent/child', () => {
    const store = createStoreFromJson([10, 20, [30, 40]]);
    const r = store.reader;
    const root = r.rootId;
    const kids = childIdsOf(r, root);

    expect(navigateSelection(r, nodeSel(kids[1]!), 'up')).toEqual(nodeSel(kids[0]!));
    expect(navigateSelection(r, nodeSel(kids[1]!), 'down')).toEqual(nodeSel(kids[2]!));
    expect(navigateSelection(r, nodeSel(kids[1]!), 'left')).toEqual(nodeSel(kids[0]!));
    expect(navigateSelection(r, nodeSel(kids[1]!), 'right')).toEqual(nodeSel(kids[2]!));
    expect(navigateSelection(r, nodeSel(kids[1]!), 'home')).toEqual(nodeSel(kids[0]!));
    expect(navigateSelection(r, nodeSel(kids[1]!), 'end')).toEqual(nodeSel(kids[2]!));
    expect(navigateSelection(r, nodeSel(kids[0]!), 'left')).toEqual(nodeSel(root));
    expect(navigateSelection(r, nodeSel(kids[0]!), 'parent')).toEqual(nodeSel(root));

    // child enters first child of container; scalar stays put
    const nested = kids[2]!;
    const nestedKids = childIdsOf(r, nested);
    expect(navigateSelection(r, nodeSel(nested), 'child')).toEqual(
      nodeSel(nestedKids[0]!),
    );
    expect(navigateSelection(r, nodeSel(kids[0]!), 'child')).toEqual(
      nodeSel(kids[0]!),
    );
    expect(navigateSelection(r, nodeSel(nestedKids[0]!), 'parent')).toEqual(
      nodeSel(nested),
    );

    // clamping
    expect(navigateSelection(r, nodeSel(kids[0]!), 'up')).toEqual(nodeSel(kids[0]!));
    expect(navigateSelection(r, nodeSel(nested), 'down')).toEqual(nodeSel(nested));
  });

  it('navigates a 2D Matrix with columnsOf: () => 3 on 7 items', () => {
    const store = createStoreFromJson([0, 1, 2, 3, 4, 5, 6]);
    const r = store.reader;
    const root = r.rootId;
    const kids = childIdsOf(r, root);
    const opts = { columnsOf: (_seqId: NodeId) => 3 };

    // index 3: down +3 => 6, up -3 => 0
    expect(navigateSelection(r, nodeSel(kids[3]!), 'down', opts)).toEqual(
      nodeSel(kids[6]!),
    );
    expect(navigateSelection(r, nodeSel(kids[3]!), 'up', opts)).toEqual(
      nodeSel(kids[0]!),
    );

    // index 1: up blocked, down 1+3 => 4
    expect(navigateSelection(r, nodeSel(kids[1]!), 'up', opts)).toEqual(
      nodeSel(kids[1]!),
    );
    expect(navigateSelection(r, nodeSel(kids[1]!), 'down', opts)).toEqual(
      nodeSel(kids[4]!),
    );

    // index 6: down blocked (6+3 >= 7), left 5, right blocked
    expect(navigateSelection(r, nodeSel(kids[6]!), 'down', opts)).toEqual(
      nodeSel(kids[6]!),
    );
    expect(navigateSelection(r, nodeSel(kids[6]!), 'right', opts)).toEqual(
      nodeSel(kids[6]!),
    );
    expect(navigateSelection(r, nodeSel(kids[6]!), 'left', opts)).toEqual(
      nodeSel(kids[5]!),
    );
    expect(navigateSelection(r, nodeSel(kids[0]!), 'left', opts)).toEqual(
      nodeSel(kids[0]!),
    );
    expect(navigateSelection(r, nodeSel(kids[0]!), 'right', opts)).toEqual(
      nodeSel(kids[1]!),
    );

    // home/end
    expect(navigateSelection(r, nodeSel(kids[4]!), 'home', opts)).toEqual(
      nodeSel(kids[0]!),
    );
    expect(navigateSelection(r, nodeSel(kids[0]!), 'end', opts)).toEqual(
      nodeSel(kids[6]!),
    );
  });

  it('extends contiguous sibling ranges forward and backward across anchor in Sequence', () => {
    const store = createStoreFromJson([10, 20, 30, 40]);
    const r = store.reader;
    const kids = childIdsOf(r, r.rootId);
    const anchorId = kids[1]!;

    let sel: SemanticSelection | null = nodeSel(anchorId);
    sel = navigateSelection(r, sel, 'down', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[2]!,
      nodeIds: [kids[1]!, kids[2]!],
    });
    sel = navigateSelection(r, sel, 'down', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[3]!,
      nodeIds: [kids[1]!, kids[2]!, kids[3]!],
    });

    // reverse back: still anchored at kids[1], shrinking then crossing anchor
    sel = navigateSelection(r, sel, 'up', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[2]!,
      nodeIds: [kids[1]!, kids[2]!],
    });
    sel = navigateSelection(r, sel, 'up', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[1]!,
      nodeIds: [kids[1]!],
    });
    sel = navigateSelection(r, sel, 'up', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[0]!,
      nodeIds: [kids[0]!, kids[1]!],
    });
  });

  it('extends contiguous sibling ranges forward and backward in 2D Matrix', () => {
    const store = createStoreFromJson([0, 1, 2, 3, 4, 5, 6]);
    const r = store.reader;
    const kids = childIdsOf(r, r.rootId);
    const opts = { extend: true, columnsOf: (_seqId: NodeId) => 3 };
    const anchorId = kids[1]!;

    let sel = navigateSelection(r, nodeSel(anchorId), 'right', opts)!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[2]!,
      nodeIds: [kids[1]!, kids[2]!],
    });
    sel = navigateSelection(r, sel, 'down', opts)!;
    // 2 + 3 => 5, linear sibling range 1..5
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[5]!,
      nodeIds: [kids[1]!, kids[2]!, kids[3]!, kids[4]!, kids[5]!],
    });
    sel = navigateSelection(r, sel, 'up', opts)!;
    // 5 - 3 => 2, shrinks back to 1..2
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[2]!,
      nodeIds: [kids[1]!, kids[2]!],
    });
    sel = navigateSelection(r, sel, 'up', opts)!;
    // 2 - 3 blocked, stays 1..2? focus was 2, up blocked returns focus 2 -> range 1..2
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[2]!,
      nodeIds: [kids[1]!, kids[2]!],
    });
    // reverse left across anchor
    sel = navigateSelection(r, sel, 'left', opts)!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[1]!,
      nodeIds: [kids[1]!],
    });
    sel = navigateSelection(r, sel, 'left', opts)!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId,
      focusId: kids[0]!,
      nodeIds: [kids[0]!, kids[1]!],
    });
  });

  it('extends contiguous sibling ranges forward and backward across anchor in Mapping', () => {
    const store = createStoreFromJson({ a: 1, b: 2, c: 3 });
    const r = store.reader;
    const root = r.rootId;
    const a = findPair(r, root, 'a');
    const b = findPair(r, root, 'b');
    const c = findPair(r, root, 'c');

    // key column
    let sel = navigateSelection(r, nodeSel(b.keyId), 'down', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId: b.keyId,
      focusId: c.keyId,
      nodeIds: [b.keyId, c.keyId],
    });
    sel = navigateSelection(r, sel, 'up', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId: b.keyId,
      focusId: b.keyId,
      nodeIds: [b.keyId],
    });
    sel = navigateSelection(r, sel, 'up', { extend: true })!;
    expect(sel).toEqual({
      type: 'nodes',
      anchorId: b.keyId,
      focusId: a.keyId,
      nodeIds: [a.keyId, b.keyId],
    });

    // value column
    let vsel = navigateSelection(r, nodeSel(a.valueId), 'down', {
      extend: true,
    })!;
    expect(vsel).toEqual({
      type: 'nodes',
      anchorId: a.valueId,
      focusId: b.valueId,
      nodeIds: [a.valueId, b.valueId],
    });
    vsel = navigateSelection(r, vsel, 'down', { extend: true })!;
    expect(vsel).toEqual({
      type: 'nodes',
      anchorId: a.valueId,
      focusId: c.valueId,
      nodeIds: [a.valueId, b.valueId, c.valueId],
    });
    vsel = navigateSelection(r, vsel, 'home', { extend: true })!;
    expect(vsel).toEqual({
      type: 'nodes',
      anchorId: a.valueId,
      focusId: a.valueId,
      nodeIds: [a.valueId],
    });
  });

  it('collapses NodeSelection to pair-aligned SlotSelection with Ctrl+Arrow in Sequence', () => {
    const store = createStoreFromJson([10, 20, 30]);
    const r = store.reader;
    const root = r.rootId;
    const kids = childIdsOf(r, root);
    const opts = { edgeSlot: true };

    expect(navigateSelection(r, nodeSel(kids[1]!), 'up', opts)).toEqual(
      slotSel(root, 1),
    );
    expect(navigateSelection(r, nodeSel(kids[1]!), 'left', opts)).toEqual(
      slotSel(root, 1),
    );
    expect(navigateSelection(r, nodeSel(kids[1]!), 'down', opts)).toEqual(
      slotSel(root, 2),
    );
    expect(navigateSelection(r, nodeSel(kids[1]!), 'right', opts)).toEqual(
      slotSel(root, 2),
    );
    expect(navigateSelection(r, nodeSel(kids[1]!), 'home', opts)).toEqual(
      slotSel(root, 0),
    );
    expect(navigateSelection(r, nodeSel(kids[1]!), 'end', opts)).toEqual(
      slotSel(root, 3),
    );
  });

  it('collapses NodeSelection to pair-aligned even slots with Ctrl+Arrow in Mapping', () => {
    const store = createStoreFromJson({ a: 1, b: 2 });
    const r = store.reader;
    const root = r.rootId;
    const a = findPair(r, root, 'a');
    const b = findPair(r, root, 'b');
    const opts = { edgeSlot: true };

    // selecting value of pair b (pair childIndex 2)
    expect(navigateSelection(r, nodeSel(b.valueId), 'up', opts)).toEqual(
      slotSel(root, 2),
    );
    expect(navigateSelection(r, nodeSel(b.valueId), 'left', opts)).toEqual(
      slotSel(root, 2),
    );
    expect(navigateSelection(r, nodeSel(b.valueId), 'down', opts)).toEqual(
      slotSel(root, 4),
    );
    expect(navigateSelection(r, nodeSel(b.valueId), 'right', opts)).toEqual(
      slotSel(root, 4),
    );
    // selecting key of pair a (pair childIndex 0)
    expect(navigateSelection(r, nodeSel(a.keyId), 'up', opts)).toEqual(
      slotSel(root, 0),
    );
    expect(navigateSelection(r, nodeSel(a.keyId), 'down', opts)).toEqual(
      slotSel(root, 2),
    );
    expect(navigateSelection(r, nodeSel(a.keyId), 'end', opts)).toEqual(
      slotSel(root, 4),
    );
    for (const sel of [
      navigateSelection(r, nodeSel(a.keyId), 'down', opts),
      navigateSelection(r, nodeSel(b.valueId), 'down', opts),
    ]) {
      expect(sel?.type).toBe('slot');
      if (sel?.type === 'slot') expect(sel.index % 2).toBe(0);
    }
  });

  it('moves SlotSelection with edgeSlot: true and exits slots with normal arrows', () => {
    const seqStore = createStoreFromJson([10, 20, 30]);
    const sr = seqStore.reader;
    const sroot = sr.rootId;
    const skids = childIdsOf(sr, sroot);
    const edge = { edgeSlot: true };

    expect(navigateSelection(sr, slotSel(sroot, 1), 'up', edge)).toEqual(
      slotSel(sroot, 0),
    );
    expect(navigateSelection(sr, slotSel(sroot, 1), 'down', edge)).toEqual(
      slotSel(sroot, 2),
    );
    expect(navigateSelection(sr, slotSel(sroot, 2), 'end', edge)).toEqual(
      slotSel(sroot, 3),
    );
    expect(navigateSelection(sr, slotSel(sroot, 2), 'home', edge)).toEqual(
      slotSel(sroot, 0),
    );
    expect(navigateSelection(sr, slotSel(sroot, 1), 'child', edge)).toEqual(
      nodeSel(skids[1]!),
    );
    expect(navigateSelection(sr, slotSel(sroot, 3), 'child', edge)).toEqual(
      slotSel(sroot, 3),
    );

    // normal arrows exit slot into adjacent node
    expect(navigateSelection(sr, slotSel(sroot, 1), 'down')).toEqual(
      nodeSel(skids[1]!),
    );
    expect(navigateSelection(sr, slotSel(sroot, 1), 'right')).toEqual(
      nodeSel(skids[1]!),
    );
    expect(navigateSelection(sr, slotSel(sroot, 1), 'child')).toEqual(
      nodeSel(skids[1]!),
    );
    expect(navigateSelection(sr, slotSel(sroot, 1), 'up')).toEqual(
      nodeSel(skids[0]!),
    );
    expect(navigateSelection(sr, slotSel(sroot, 1), 'left')).toEqual(
      nodeSel(skids[0]!),
    );
    expect(navigateSelection(sr, slotSel(sroot, 0), 'up')).toEqual(
      nodeSel(sroot),
    );
    expect(navigateSelection(sr, slotSel(sroot, 3), 'down')).toEqual(
      slotSel(sroot, 3),
    );

    const mapStore = createStoreFromJson({ a: 1, b: 2 });
    const mr = mapStore.reader;
    const mroot = mr.rootId;
    const keyB = findPair(mr, mroot, 'b').keyId;
    expect(navigateSelection(mr, slotSel(mroot, 0), 'down', edge)).toEqual(
      slotSel(mroot, 2),
    );
    expect(navigateSelection(mr, slotSel(mroot, 2), 'down', edge)).toEqual(
      slotSel(mroot, 4),
    );
    expect(navigateSelection(mr, slotSel(mroot, 2), 'up', edge)).toEqual(
      slotSel(mroot, 0),
    );
    expect(navigateSelection(mr, slotSel(mroot, 2), 'child', edge)).toEqual(
      nodeSel(keyB),
    );
    expect(navigateSelection(mr, slotSel(mroot, 2), 'down')).toEqual(
      nodeSel(keyB),
    );
    expect(navigateSelection(mr, slotSel(mroot, 2), 'up')).toEqual(
      nodeSel(findPair(mr, mroot, 'a').keyId),
    );
    expect(navigateSelection(mr, slotSel(mroot, 0), 'up')).toEqual(
      nodeSel(mroot),
    );
  });

  it('navigates CellSelection in 2D with extend, parent, and child', () => {
    const store = createStoreFromJson([
      { name: 'a', age: 1, ok: true },
      { name: 'b', age: 2, ok: false },
      { name: 'c', age: 3, ok: true },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    expect(deriveTableColumns(r, root)).toEqual(['name', 'age', 'ok']);

    const start: CellSelection = {
      type: 'cells',
      containerId: root,
      anchor: cellCoord(r, rows[0]!, 'name'),
      focus: cellCoord(r, rows[0]!, 'name'),
    };

    // normal movement (anchor follows focus)
    const right = navigateSelection(r, start, 'right') as CellSelection;
    expect(right.type).toBe('cells');
    expect(right.anchor.rowId).toBe(rows[0]!);
    expect(right.anchor.colKey).toBe('age');
    expect(right.focus.rowId).toBe(rows[0]!);
    expect(right.focus.colKey).toBe('age');

    const down = navigateSelection(r, right, 'down') as CellSelection;
    expect(down.focus.rowId).toBe(rows[1]!);
    expect(down.focus.colKey).toBe('age');

    const left = navigateSelection(r, down, 'left') as CellSelection;
    expect(left.focus.colKey).toBe('name');
    const up = navigateSelection(r, left, 'up') as CellSelection;
    expect(up.focus.rowId).toBe(rows[0]!);

    // clamping
    const leftClamp = navigateSelection(r, start, 'left') as CellSelection;
    expect(leftClamp.focus.colKey).toBe('name');
    const upClamp = navigateSelection(r, start, 'up') as CellSelection;
    expect(upClamp.focus.rowId).toBe(rows[0]!);
    const end = navigateSelection(r, start, 'end') as CellSelection;
    expect(end.focus.colKey).toBe('ok');
    const home = navigateSelection(r, end, 'home') as CellSelection;
    expect(home.focus.colKey).toBe('name');
    const bottomEnd: CellSelection = {
      type: 'cells',
      containerId: root,
      anchor: cellCoord(r, rows[2]!, 'ok'),
      focus: cellCoord(r, rows[2]!, 'ok'),
    };
    const downClamp = navigateSelection(r, bottomEnd, 'down') as CellSelection;
    expect(downClamp.focus.rowId).toBe(rows[2]!);
    const rightClamp = navigateSelection(r, bottomEnd, 'right') as CellSelection;
    expect(rightClamp.focus.colKey).toBe('ok');

    // extend keeps original anchor
    const spanRight = navigateSelection(r, start, 'right', {
      extend: true,
    }) as CellSelection;
    expect(spanRight.anchor).toEqual(start.anchor);
    expect(spanRight.focus.colKey).toBe('age');
    const spanDown = navigateSelection(r, spanRight, 'down', {
      extend: true,
    }) as CellSelection;
    expect(spanDown.anchor).toEqual(start.anchor);
    expect(spanDown.focus.rowId).toBe(rows[1]!);
    expect(spanDown.focus.colKey).toBe('age');

    // parent -> container
    expect(navigateSelection(r, start, 'parent')).toEqual(nodeSel(root));
    // child -> focus cell value node
    const child = navigateSelection(r, start, 'child');
    expect(child).toEqual(nodeSel(start.focus.cellNodeId!));

    // child falls back to row/col lookup if cellNodeId missing
    const noCellNode: CellSelection = {
      type: 'cells',
      containerId: root,
      anchor: { rowId: rows[1]!, colKey: 'ok' },
      focus: { rowId: rows[1]!, colKey: 'ok' },
    };
    expect(navigateSelection(r, noCellNode, 'child')).toEqual(
      nodeSel(cellCoord(r, rows[1]!, 'ok').cellNodeId!),
    );
  });

  it('selects all siblings for Sequence, Mapping keys/values, Slot, and Root', () => {
    // Sequence
    const seq = createStoreFromJson([1, 2, 3]);
    const sr = seq.reader;
    const skids = childIdsOf(sr, sr.rootId);
    expect(selectAllSiblings(sr, nodeSel(skids[1]!))).toEqual(rangeSel(skids));
    expect(selectAllSiblings(sr, slotSel(sr.rootId, 0))).toEqual(
      rangeSel(skids),
    );
    expect(selectAllSiblings(sr, null)).toEqual(rangeSel(skids));

    // Mapping keys / values
    const obj = createStoreFromJson({ a: 1, b: 2, c: 3 });
    const or = obj.reader;
    const oroot = or.rootId;
    const pairs = mappingPairsOf(or, oroot);
    const keys = pairs.map((p) => p.keyId);
    const vals = pairs.map((p) => p.valueId);
    expect(selectAllSiblings(or, nodeSel(pairs[1]!.keyId))).toEqual(
      rangeSel(keys),
    );
    expect(selectAllSiblings(or, nodeSel(pairs[1]!.valueId))).toEqual(
      rangeSel(vals),
    );
    expect(selectAllSiblings(or, slotSel(oroot, 0))).toEqual(rangeSel(vals));
    expect(selectAllSiblings(or, null)).toEqual(rangeSel(vals));
  });

  it('expands CellSelection column selection to full table, including reversed selection', () => {
    const store = createStoreFromJson([
      { name: 'a', age: 1, ok: true },
      { name: 'b', age: 2, ok: false },
      { name: 'c', age: 3, ok: true },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);

    const forward = cellSelection(r, root, rows[0]!, 'age', rows[2]!, 'age');
    const expanded = selectAllSiblings(r, forward) as CellSelection;
    expect(expanded.type).toBe('cells');
    expect(expanded.anchor.rowId).toBe(rows[0]!);
    expect(expanded.anchor.colKey).toBe('name');
    expect(expanded.focus.rowId).toBe(rows[2]!);
    expect(expanded.focus.colKey).toBe('ok');
    expect(expanded.anchor.cellNodeId).toBe(cellCoord(r, rows[0]!, 'name').cellNodeId);
    expect(expanded.focus.cellNodeId).toBe(cellCoord(r, rows[2]!, 'ok').cellNodeId);

    const reversed = cellSelection(r, root, rows[2]!, 'age', rows[0]!, 'age');
    const expandedReversed = selectAllSiblings(r, reversed) as CellSelection;
    expect(expandedReversed.type).toBe('cells');
    expect(expandedReversed.anchor.rowId).toBe(rows[0]!);
    expect(expandedReversed.anchor.colKey).toBe('name');
    expect(expandedReversed.focus.rowId).toBe(rows[2]!);
    expect(expandedReversed.focus.colKey).toBe('ok');
  });
});

// ---------------------------------------------------------------------------
// 2. Quick-Insert & Strict Scalar Editing
// ---------------------------------------------------------------------------

describe('operations.ts — quick insert', () => {
  it('TYPE_SELECTOR_ITEMS contains all 8 kinds with exact shortcuts', () => {
    expect(TYPE_SELECTOR_ITEMS).toHaveLength(8);
    expect(
      TYPE_SELECTOR_ITEMS.map((item) => [item.kind, item.shortcut]),
    ).toEqual([
      ['null', 'c'],
      ['number', 'n'],
      ['string', 'x'],
      ['boolean', 'b'],
      ['array', '['],
      ['varray', 'v'],
      ['object', '{'],
      ['hobject', 'h'],
    ]);
  });

  it('inserts all 8 kinds at SlotSelection in Sequence with lens metadata and 1-step Undo', () => {
    const cases: ReadonlyArray<{
      readonly kind: JsonQuickInsertKind;
      readonly expected: unknown;
      readonly lensMode?: string;
    }> = [
      { kind: 'null', expected: null },
      { kind: 'number', expected: 0 },
      { kind: 'string', expected: '' },
      { kind: 'boolean', expected: false },
      { kind: 'array', expected: [] },
      { kind: 'varray', expected: [], lensMode: 'block' },
      { kind: 'object', expected: {} },
      { kind: 'hobject', expected: {}, lensMode: 'table' },
    ];

    for (const entry of cases) {
      const store = createStoreFromJson([10, 20]);
      const root = store.reader.rootId;
      const sel = slotSel(root, 1);
      store.setSelection(sel);

      const tx = buildQuickInsertTransaction(store, sel, entry.kind);
      expect(tx).not.toBeNull();
      const after = tx!.selectionAfter as NodeSelection;
      expect(after.type).toBe('nodes');
      const insertedId = after.focusId;

      if (entry.lensMode !== undefined) {
        expect(tx!.viewEffects).toEqual([
          {
            nodeId: insertedId,
            key: VIEW_KEY_LENS_MODE,
            prev: undefined,
            next: entry.lensMode,
          },
        ]);
      } else {
        expect(tx!.viewEffects).toBeUndefined();
      }

      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual([10, entry.expected, 20]);
      expect(store.selection.peek()).toEqual(tx!.selectionAfter);
      expect(store.history.undoCount).toBe(1);
      if (entry.lensMode !== undefined) {
        expect(store.getViewState(insertedId, VIEW_KEY_LENS_MODE)).toBe(
          entry.lensMode,
        );
      }

      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual([10, 20]);
      expect(store.selection.peek()).toEqual(sel);
      if (entry.lensMode !== undefined) {
        expect(
          store.getViewState(insertedId, VIEW_KEY_LENS_MODE),
        ).toBeUndefined();
      }
    }
  });

  it('inserts after NodeSelection and before NodeSelection (before: true)', () => {
    for (const before of [false, true]) {
      const store = createStoreFromJson([10, 20]);
      const r = store.reader;
      const kids = childIdsOf(r, r.rootId);
      const sel = nodeSel(kids[0]!);
      store.setSelection(sel);

      const tx = buildQuickInsertTransaction(store, sel, 'number', {
        before,
      });
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual(before ? [0, 10, 20] : [10, 0, 20]);
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual([10, 20]);
      expect(store.selection.peek()).toEqual(sel);
    }
  });

  it('inserts into Mapping with collision-free keys (key, key1, custom keyName_1)', () => {
    // base "key" free -> "key"
    {
      const store = createStoreFromJson({ other: 1 });
      const root = store.reader.rootId;
      const sel = slotSel(root, 0);
      store.setSelection(sel);
      const tx = buildQuickInsertTransaction(store, sel, 'number');
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'key',
        'other',
      ]);
      expect(jsonOf(store)).toEqual({ key: 0, other: 1 });
    }

    // base "key" collides -> "key1"
    {
      const store = createStoreFromJson({ key: 1 });
      const root = store.reader.rootId;
      const sel = slotSel(root, 0);
      store.setSelection(sel);
      const tx = buildQuickInsertTransaction(store, sel, 'number');
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'key1',
        'key',
      ]);
      expect(jsonOf(store)).toEqual({ key1: 0, key: 1 });
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ key: 1 });
      expect(store.selection.peek()).toEqual(sel);
    }

    // key and key1 collide -> key2
    {
      const store = createStoreFromJson({ key: 1, key1: 2 });
      const root = store.reader.rootId;
      const sel = slotSel(root, 0);
      store.setSelection(sel);
      const tx = buildQuickInsertTransaction(store, sel, 'string');
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'key2',
        'key',
        'key1',
      ]);
      expect(jsonOf(store)).toEqual({ key2: '', key: 1, key1: 2 });
    }

    // custom keyName collision -> keyName + "_1"
    {
      const store = createStoreFromJson({ foo: 1 });
      const root = store.reader.rootId;
      const sel = slotSel(root, 0);
      store.setSelection(sel);
      const tx = buildQuickInsertTransaction(store, sel, 'boolean', {
        keyName: 'foo',
      });
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'foo_1',
        'foo',
      ]);
      expect(jsonOf(store)).toEqual({ foo_1: false, foo: 1 });
    }

    // custom keyName free -> exact keyName
    {
      const store = createStoreFromJson({ foo: 1 });
      const root = store.reader.rootId;
      const sel = slotSel(root, 0);
      store.setSelection(sel);
      const tx = buildQuickInsertTransaction(store, sel, 'null', {
        keyName: 'bar',
      });
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ bar: null, foo: 1 });
    }

    // NodeSelection inside Mapping inserts a new pair after/before the selected pair
    {
      const store = createStoreFromJson({ foo: 1 });
      const r = store.reader;
      const root = r.rootId;
      const valueId = findPair(r, root, 'foo').valueId;
      const sel = nodeSel(valueId);
      store.setSelection(sel);
      const tx = buildQuickInsertTransaction(store, sel, 'boolean', {
        before: true,
        keyName: 'foo',
      });
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ foo_1: false, foo: 1 });
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'foo_1',
        'foo',
      ]);
    }
  });
});

describe('operations.ts — strict scalar editing', () => {
  it('rejects invalid JSON numbers strictly without mutating the store', () => {
    const store = createStoreFromJson({ n: 1 });
    const r = store.reader;
    const nId = findPair(r, r.rootId, 'n').valueId;
    const before = jsonOf(store);
    const beforeRev = store.rev;

    for (const bad of [
      '429a0',
      '01',
      'NaN',
      'Infinity',
      '',
      '+5',
      '1.',
    ]) {
      const res = buildEditScalarTransaction(store, nId, bad);
      expect(res.tx).toBeNull();
      expect(typeof res.error).toBe('string');
      expect(res.error!.length).toBeGreaterThan(0);
      expect(jsonOf(store)).toEqual(before);
      expect(store.rev).toBe(beforeRev);
      expect(readJsonNumberRaw(store.reader, nId)).toBe('1');
      expect(store.history.undoCount).toBe(0);
    }
  });

  it('accepts valid JSON numbers and promotes unsafe integers to BigInt with raw lexeme preserved', () => {
    const store = createStoreFromJson({ n: 1 });
    const r = store.reader;
    const nId = findPair(r, r.rootId, 'n').valueId;

    for (const [raw, expected] of [
      ['-3.14e+2', -314],
      ['0', 0],
      ['42', 42],
    ] as const) {
      const res = buildEditScalarTransaction(store, nId, raw);
      expect(res.error).toBeUndefined();
      expect(res.tx).not.toBeNull();
      store.dispatch(res.tx!);
      expect(store.reader.subKind(nId)).toBe(ScalarSubKind.Number);
      expect(readJsonNumberRaw(store.reader, nId)).toBe(raw);
      expect(materializeJsonValue(store.reader, nId)).toBe(expected);
    }

    // BigInt promotion preserves exact raw lexeme
    const bigStore = createStoreFromJson({ n: 1 });
    const br = bigStore.reader;
    const bigId = findPair(br, br.rootId, 'n').valueId;
    const bigRes = buildEditScalarTransaction(bigStore, bigId, '9007199254740993');
    expect(bigRes.error).toBeUndefined();
    expect(bigRes.tx).not.toBeNull();
    bigStore.dispatch(bigRes.tx!);
    expect(bigStore.reader.subKind(bigId)).toBe(ScalarSubKind.BigInt);
    expect(readJsonNumberRaw(bigStore.reader, bigId)).toBe('9007199254740993');
    expect(bigStore.history.undoCount).toBe(1);
    expect(bigStore.history.undo()).toBe(true);
    expect(bigStore.reader.subKind(bigId)).toBe(ScalarSubKind.Number);
    expect(readJsonNumberRaw(bigStore.reader, bigId)).toBe('1');
  });

  it('encodes string edits via encodeJsonStringLiteral and restores on Undo', () => {
    const store = createStoreFromJson({ s: 'x' });
    const r = store.reader;
    const sId = findPair(r, r.rootId, 's').valueId;
    const next = 'He said "hi"\nline2 — café 😀';
    const res = buildEditScalarTransaction(store, sId, next);
    expect(res.tx).not.toBeNull();
    store.dispatch(res.tx!);
    expect(store.reader.subKind(sId)).toBe(ScalarSubKind.String);
    expect(store.reader.rawText(sId)).toBe(encodeJsonStringLiteral(next));
    expect(readJsonString(store.reader, sId)).toBe(next);
    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(sId)).toBe('"x"');
    expect(readJsonString(store.reader, sId)).toBe('x');
  });

  it('edits Mapping keys cleanly and 1-step Undo restores the previous key', () => {
    const store = createStoreFromJson({ oldKey: 1 });
    const r = store.reader;
    const root = r.rootId;
    const pair = findPair(r, root, 'oldKey');
    const res = buildEditScalarTransaction(store, pair.keyId, 'newKey');
    expect(res.tx).not.toBeNull();
    store.dispatch(res.tx!);
    expect(readJsonKey(store.reader, pair.keyId)).toBe('newKey');
    expect(jsonOf(store)).toEqual({ newKey: 1 });
    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo()).toBe(true);
    expect(readJsonKey(store.reader, pair.keyId)).toBe('oldKey');
    expect(jsonOf(store)).toEqual({ oldKey: 1 });
  });

  it('validates booleans strictly (true/false only, rejects "yes") and null upgrades', () => {
    const boolStore = createStoreFromJson({ b: true });
    const br = boolStore.reader;
    const bId = findPair(br, br.rootId, 'b').valueId;

    const falseRes = buildEditScalarTransaction(boolStore, bId, ' FALSE ');
    expect(falseRes.tx).not.toBeNull();
    boolStore.dispatch(falseRes.tx!);
    expect(boolStore.reader.subKind(bId)).toBe(ScalarSubKind.BoolFalse);
    expect(boolStore.reader.rawText(bId)).toBe('false');

    const trueRes = buildEditScalarTransaction(boolStore, bId, 'TRUE');
    expect(trueRes.tx).not.toBeNull();
    boolStore.dispatch(trueRes.tx!);
    expect(boolStore.reader.subKind(bId)).toBe(ScalarSubKind.BoolTrue);
    expect(boolStore.reader.rawText(bId)).toBe('true');

    for (const bad of ['yes', 'no', '1', '0', '']) {
      const res = buildEditScalarTransaction(boolStore, bId, bad);
      expect(res.tx).toBeNull();
      expect(typeof res.error).toBe('string');
      expect(res.error!.length).toBeGreaterThan(0);
      expect(boolStore.reader.rawText(bId)).toBe('true');
    }

    // null -> number
    {
      const store = createStoreFromJson({ v: null });
      const r = store.reader;
      const vId = findPair(r, r.rootId, 'v').valueId;
      const res = buildEditScalarTransaction(store, vId, '42');
      expect(res.tx).not.toBeNull();
      store.dispatch(res.tx!);
      expect(store.reader.subKind(vId)).toBe(ScalarSubKind.Number);
      expect(readJsonNumberRaw(store.reader, vId)).toBe('42');
      expect(materializeJsonValue(store.reader, vId)).toBe(42);
      expect(store.history.undo()).toBe(true);
      expect(store.reader.subKind(vId)).toBe(ScalarSubKind.Null);
      expect(store.reader.rawText(vId)).toBe('null');
    }

    // null -> string
    {
      const store = createStoreFromJson({ v: null });
      const r = store.reader;
      const vId = findPair(r, r.rootId, 'v').valueId;
      const res = buildEditScalarTransaction(store, vId, 'hello');
      expect(res.tx).not.toBeNull();
      store.dispatch(res.tx!);
      expect(store.reader.subKind(vId)).toBe(ScalarSubKind.String);
      expect(store.reader.rawText(vId)).toBe('"hello"');
      expect(readJsonString(store.reader, vId)).toBe('hello');
      expect(store.history.undo()).toBe(true);
      expect(store.reader.subKind(vId)).toBe(ScalarSubKind.Null);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Atomic Structural Algebra + 1-Step Undo
// ---------------------------------------------------------------------------

describe('operations.ts — atomic Restruct', () => {
  it('wraps one Sequence node in Array with 1-step Undo and Redo preserving NodeIds', () => {
    const store = createStoreFromJson([1, 2, 3]);
    const r = store.reader;
    const root = r.rootId;
    const ids = childIdsOf(r, root);
    const targetId = ids[1]!;
    const sel = nodeSel(targetId);
    store.setSelection(sel);

    const tx = buildRestructTransaction(store, sel, 'array');
    expect(tx).not.toBeNull();
    const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([1, [2], 3]);
    expect(childIdsOf(store.reader, wrapperId)).toEqual([targetId]);
    expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, 2, 3]);
    expect(childIdsOf(store.reader, root)).toEqual(ids);
    expect(store.selection.peek()).toEqual(sel);

    expect(store.history.redo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, [2], 3]);
    expect(childIdsOf(store.reader, wrapperId)).toEqual([targetId]);
    expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
  });

  it('wraps 2+ contiguous Sequence siblings in Array, preserving siblings/IDs/selection through Undo/Redo', () => {
    const store = createStoreFromJson([1, 2, 3, 4]);
    const r = store.reader;
    const root = r.rootId;
    const ids = childIdsOf(r, root);
    const sel = rangeSel([ids[1]!, ids[2]!]);
    store.setSelection(sel);

    const tx = buildRestructTransaction(store, sel, 'array');
    expect(tx).not.toBeNull();
    const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([1, [2, 3], 4]);
    expect(childIdsOf(store.reader, wrapperId)).toEqual([ids[1]!, ids[2]!]);
    expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, 2, 3, 4]);
    expect(childIdsOf(store.reader, root)).toEqual(ids);
    expect(store.selection.peek()).toEqual(sel);

    expect(store.history.redo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, [2, 3], 4]);
    expect(childIdsOf(store.reader, wrapperId)).toEqual([ids[1]!, ids[2]!]);
    expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
  });

  it('wraps contiguous siblings (single and multiple) in Object with key0/key1 and 1-step Undo', () => {
    // single
    {
      const store = createStoreFromJson([1, 2, 3]);
      const r = store.reader;
      const ids = childIdsOf(r, r.rootId);
      const sel = nodeSel(ids[0]!);
      store.setSelection(sel);
      const tx = buildRestructTransaction(store, sel, 'object');
      expect(tx).not.toBeNull();
      const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual([{ key0: 1 }, 2, 3]);
      expect(store.reader.exists(ids[0]!)).toBe(true);
      expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual([1, 2, 3]);
      expect(childIdsOf(store.reader, r.rootId)).toEqual(ids);
      expect(store.selection.peek()).toEqual(sel);
    }

    // multiple contiguous siblings
    {
      const store = createStoreFromJson([1, 2, 3, 4]);
      const r = store.reader;
      const root = r.rootId;
      const ids = childIdsOf(r, root);
      const sel = rangeSel([ids[1]!, ids[2]!]);
      store.setSelection(sel);
      const tx = buildRestructTransaction(store, sel, 'object');
      expect(tx).not.toBeNull();
      const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual([1, { key0: 2, key1: 3 }, 4]);
      const pairs = mappingPairsOf(store.reader, wrapperId);
      expect(pairs.map((p) => p.key)).toEqual(['key0', 'key1']);
      expect(pairs.map((p) => p.valueId)).toEqual([ids[1]!, ids[2]!]);
      expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual([1, 2, 3, 4]);
      expect(childIdsOf(store.reader, root)).toEqual(ids);
      expect(store.selection.peek()).toEqual(sel);
      expect(store.history.redo()).toBe(true);
      expect(jsonOf(store)).toEqual([1, { key0: 2, key1: 3 }, 4]);
      expect(childIdsOf(store.reader, wrapperId)).toEqual([
        mappingPairsOf(store.reader, wrapperId)[0]!.keyId,
        ids[1]!,
        mappingPairsOf(store.reader, wrapperId)[1]!.keyId,
        ids[2]!,
      ]);
    }
  });

  it('restructs a single Mapping value into [v] and { key0: v } with 1-step Undo', () => {
    // value -> array
    {
      const store = createStoreFromJson({ a: 1, b: 2 });
      const r = store.reader;
      const root = r.rootId;
      const valId = findPair(r, root, 'a').valueId;
      const sel = nodeSel(valId);
      store.setSelection(sel);
      const tx = buildRestructTransaction(store, sel, 'array');
      expect(tx).not.toBeNull();
      const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ a: [1], b: 2 });
      expect(childIdsOf(store.reader, wrapperId)).toEqual([valId]);
      expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ a: 1, b: 2 });
      expect(findPair(store.reader, root, 'a').valueId).toBe(valId);
      expect(store.selection.peek()).toEqual(sel);
    }

    // value -> object
    {
      const store = createStoreFromJson({ a: 1, b: 2 });
      const r = store.reader;
      const root = r.rootId;
      const valId = findPair(r, root, 'a').valueId;
      const sel = nodeSel(valId);
      store.setSelection(sel);
      const tx = buildRestructTransaction(store, sel, 'object');
      expect(tx).not.toBeNull();
      const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ a: { key0: 1 }, b: 2 });
      const innerPairs = mappingPairsOf(store.reader, wrapperId);
      expect(innerPairs.map((p) => p.key)).toEqual(['key0']);
      expect(innerPairs[0]!.valueId).toBe(valId);
      expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ a: 1, b: 2 });
      expect(findPair(store.reader, root, 'a').valueId).toBe(valId);
      expect(store.selection.peek()).toEqual(sel);
    }
  });

  it('groups multiple contiguous Mapping pairs into { group: {...} } and { group: [...] } with 1-step Undo', () => {
    // target object
    {
      const store = createStoreFromJson({ k0: 1, k1: 2, k2: 3 });
      const r = store.reader;
      const root = r.rootId;
      const beforeIds = childIdsOf(r, root);
      const p0 = findPair(r, root, 'k0');
      const p1 = findPair(r, root, 'k1');
      const sel = rangeSel([p0.valueId, p1.valueId]);
      store.setSelection(sel);
      const tx = buildRestructTransaction(store, sel, 'object');
      expect(tx).not.toBeNull();
      const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ group: { k0: 1, k1: 2 }, k2: 3 });
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'group',
        'k2',
      ]);
      expect(mappingPairsOf(store.reader, wrapperId).map((p) => p.key)).toEqual([
        'k0',
        'k1',
      ]);
      expect(mappingPairsOf(store.reader, wrapperId).map((p) => p.valueId)).toEqual([
        p0.valueId,
        p1.valueId,
      ]);
      expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ k0: 1, k1: 2, k2: 3 });
      expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
      expect(store.selection.peek()).toEqual(sel);
    }

    // target array
    {
      const store = createStoreFromJson({ k0: 1, k1: 2, k2: 3 });
      const r = store.reader;
      const root = r.rootId;
      const beforeIds = childIdsOf(r, root);
      const p0 = findPair(r, root, 'k0');
      const p1 = findPair(r, root, 'k1');
      const sel = rangeSel([p0.valueId, p1.valueId]);
      store.setSelection(sel);
      const tx = buildRestructTransaction(store, sel, 'array');
      expect(tx).not.toBeNull();
      const wrapperId = (tx!.selectionAfter as NodeSelection).focusId;
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ group: [1, 2], k2: 3 });
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'group',
        'k2',
      ]);
      expect(childIdsOf(store.reader, wrapperId)).toEqual([
        p0.valueId,
        p1.valueId,
      ]);
      expect(store.selection.peek()).toEqual(nodeSel(wrapperId));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ k0: 1, k1: 2, k2: 3 });
      expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
      expect(store.selection.peek()).toEqual(sel);
    }
  });

  it('returns null for non-contiguous or invalid selections', () => {
    const seq = createStoreFromJson([1, 2, 3, 4]);
    const sr = seq.reader;
    const sids = childIdsOf(sr, sr.rootId);
    const nonContig = rangeSel([sids[0]!, sids[2]!]);
    expect(buildRestructTransaction(seq, nonContig, 'array')).toBeNull();
    expect(buildRestructTransaction(seq, nonContig, 'object')).toBeNull();
    expect(buildRestructTransaction(seq, null, 'array')).toBeNull();

    const obj = createStoreFromJson({ a: 1, b: 2, c: 3 });
    const or = obj.reader;
    const root = or.rootId;
    const nonContigMap = rangeSel([
      findPair(or, root, 'a').valueId,
      findPair(or, root, 'c').valueId,
    ]);
    expect(buildRestructTransaction(obj, nonContigMap, 'array')).toBeNull();
    expect(buildRestructTransaction(obj, nonContigMap, 'object')).toBeNull();
  });
});

describe('operations.ts — atomic Extract', () => {
  it('extracts Sequence-in-Sequence with 1-step Undo', () => {
    const store = createStoreFromJson([[1, 2], 3]);
    const r = store.reader;
    const root = r.rootId;
    const beforeIds = childIdsOf(r, root);
    const innerId = beforeIds[0]!;
    const innerKids = childIdsOf(r, innerId);
    const sel = nodeSel(innerId);
    store.setSelection(sel);

    const tx = buildExtractTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([1, 2, 3]);
    expect(store.reader.exists(innerId)).toBe(false);
    expect(childIdsOf(store.reader, root)).toEqual([...innerKids, beforeIds[1]!]);
    expect(store.selection.peek()).toEqual(rangeSel(innerKids));
    expect(validateSelection(store.reader, store.selection.peek())).toBe(true);
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([[1, 2], 3]);
    expect(store.reader.exists(innerId)).toBe(true);
    expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
    expect(childIdsOf(store.reader, innerId)).toEqual(innerKids);
    expect(store.selection.peek()).toEqual(sel);
    expect(validateSelection(store.reader, store.selection.peek())).toBe(true);
  });

  it('extracts Object-in-Sequence with 1-step Undo', () => {
    const store = createStoreFromJson([{ a: 1, b: 2 }, 3]);
    const r = store.reader;
    const root = r.rootId;
    const beforeIds = childIdsOf(r, root);
    const innerId = beforeIds[0]!;
    const innerValues = mappingPairsOf(r, innerId).map((p) => p.valueId);
    const sel = nodeSel(innerId);
    store.setSelection(sel);

    const tx = buildExtractTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([1, 2, 3]);
    expect(childIdsOf(store.reader, root)).toEqual([
      ...innerValues,
      beforeIds[1]!,
    ]);
    expect(store.selection.peek()).toEqual(rangeSel(innerValues));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([{ a: 1, b: 2 }, 3]);
    expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('extracts Object-in-Object with 1-step Undo', () => {
    const store = createStoreFromJson({ outer: { innerA: 1, innerB: 2 }, z: 9 });
    const r = store.reader;
    const root = r.rootId;
    const beforeIds = childIdsOf(r, root);
    const outerId = findPair(r, root, 'outer').valueId;
    const innerValues = mappingPairsOf(r, outerId).map((p) => p.valueId);
    const sel = nodeSel(outerId);
    store.setSelection(sel);

    const tx = buildExtractTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({ innerA: 1, innerB: 2, z: 9 });
    expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
      'innerA',
      'innerB',
      'z',
    ]);
    expect(store.selection.peek()).toEqual(rangeSel(innerValues));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ outer: { innerA: 1, innerB: 2 }, z: 9 });
    expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('extracts single-element Sequence-in-Object with 1-step Undo', () => {
    const store = createStoreFromJson({ arr: [42], keep: 1 });
    const r = store.reader;
    const root = r.rootId;
    const beforeIds = childIdsOf(r, root);
    const arrId = findPair(r, root, 'arr').valueId;
    const kidId = childIdsOf(r, arrId)[0]!;
    const sel = nodeSel(arrId);
    store.setSelection(sel);

    const tx = buildExtractTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({ arr: 42, keep: 1 });
    expect(findPair(store.reader, root, 'arr').valueId).toBe(kidId);
    expect(store.selection.peek()).toEqual(nodeSel(kidId));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ arr: [42], keep: 1 });
    expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('extracts multi-element Sequence-in-Object into unique keys with 1-step Undo', () => {
    const store = createStoreFromJson({ item: [10, 20], keep: 1 });
    const r = store.reader;
    const root = r.rootId;
    const beforeIds = childIdsOf(r, root);
    const arrId = findPair(r, root, 'item').valueId;
    const kidIds = childIdsOf(r, arrId);
    const sel = nodeSel(arrId);
    store.setSelection(sel);

    const tx = buildExtractTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({
      item_1: 10,
      item_2: 20,
      keep: 1,
    });
    const pairs = mappingPairsOf(store.reader, root);
    expect(pairs.map((p) => p.key)).toEqual(['item_1', 'item_2', 'keep']);
    expect(pairs[0]!.valueId).toBe(kidIds[0]!);
    expect(pairs[1]!.valueId).toBe(kidIds[1]!);
    expect(store.selection.peek()).toEqual(rangeSel(kidIds));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ item: [10, 20], keep: 1 });
    expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
    expect(store.selection.peek()).toEqual(sel);
    expect(validateSelection(store.reader, store.selection.peek())).toBe(true);
  });
});

describe('operations.ts — atomic Restruct Rows (matrix)', () => {
  it('chunks flat 6-item array to 2x3 with viewEffects metadata and 1-step Undo', () => {
    const store = createStoreFromJson([1, 2, 3, 4, 5, 6]);
    const r = store.reader;
    const root = r.rootId;
    const elementIds = childIdsOf(r, root);

    const tx = buildRestructRowsTransaction(store, root, 3);
    expect(tx).not.toBeNull();
    expect(tx!.viewEffects).toEqual([
      {
        nodeId: root,
        key: VIEW_KEY_MATRIX_COLS,
        prev: undefined,
        next: 3,
      },
    ]);
    store.dispatch(tx!);

    expect(jsonOf(store)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBe(3);
    expect(store.history.undoCount).toBe(1);

    const rows = childIdsOf(store.reader, root);
    expect(childIdsOf(store.reader, rows[0]!)).toEqual([
      elementIds[0],
      elementIds[1],
      elementIds[2],
    ]);
    expect(childIdsOf(store.reader, rows[1]!)).toEqual([
      elementIds[3],
      elementIds[4],
      elementIds[5],
    ]);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBeUndefined();
  });

  it('re-chunks 2x3 to 3x2 and restores matrixColumns across two 1-step Undos', () => {
    const store = createStoreFromJson([1, 2, 3, 4, 5, 6]);
    const r = store.reader;
    const root = r.rootId;
    const originalIds = childIdsOf(r, root);

    const tx1 = buildRestructRowsTransaction(store, root, 3);
    expect(tx1).not.toBeNull();
    store.dispatch(tx1!);
    expect(jsonOf(store)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBe(3);

    const tx2 = buildRestructRowsTransaction(store, root, 2, 3);
    expect(tx2).not.toBeNull();
    expect(tx2!.viewEffects).toEqual([
      {
        nodeId: root,
        key: VIEW_KEY_MATRIX_COLS,
        prev: 3,
        next: 2,
      },
    ]);
    store.dispatch(tx2!);
    expect(jsonOf(store)).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBe(2);
    expect(store.history.undoCount).toBe(2);

    const rows = childIdsOf(store.reader, root);
    expect(jsonOf(store)).toEqual([[1, 2], [3, 4], [5, 6]]);
    expect(childIdsOf(store.reader, rows[0]!)).toEqual([originalIds[0], originalIds[1]]);
    expect(childIdsOf(store.reader, rows[2]!)).toEqual([originalIds[4], originalIds[5]]);

    // 1st Undo -> 2x3 with matrixColumns 3
    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBe(3);

    // 2nd Undo -> flat with matrixColumns undefined
    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBeUndefined();
  });
});

describe('operations.ts — atomic Switch Type', () => {
  it('switches "42" -> 42, true -> "true", scalar -> [scalar], array -> {"0":...}, object -> [values], container -> string with Undo', () => {
    const cases: ReadonlyArray<{
      readonly initial: unknown;
      readonly target: 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object';
      readonly expected: unknown;
    }> = [
      { initial: { v: '42' }, target: 'number', expected: { v: 42 } },
      { initial: { v: true }, target: 'string', expected: { v: 'true' } },
      { initial: { v: 42 }, target: 'array', expected: { v: [42] } },
      { initial: { v: [1, 2] }, target: 'object', expected: { v: { '0': 1, '1': 2 } } },
      { initial: { v: { a: 1, b: 2 } }, target: 'array', expected: { v: [1, 2] } },
      { initial: { v: { a: 1 } }, target: 'string', expected: { v: '{"a":1}' } },
    ];

    for (const c of cases) {
      const store = createStoreFromJson(c.initial);
      const r = store.reader;
      const root = r.rootId;
      const vId = findPair(r, root, 'v').valueId;
      const sel = nodeSel(vId);
      store.setSelection(sel);

      const tx = buildSwitchTypeTransaction(store, [vId], c.target);
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual(c.expected);
      expect(store.selection.peek()).not.toBeNull();
      expect(validateSelection(store.reader, store.selection.peek())).toBe(true);

      if (c.initial && typeof c.initial === 'object' && 'v' in (c.initial as Record<string, unknown>)) {
        const afterV = findPair(store.reader, root, 'v').valueId;
        if (c.target === 'number' && afterV !== undefined) {
          expect(store.reader.subKind(afterV)).toBe(ScalarSubKind.Number);
          expect(readJsonNumberRaw(store.reader, afterV)).toBe('42');
        }
        if (c.target === 'string' && afterV !== undefined) {
          expect(store.reader.subKind(afterV)).toBe(ScalarSubKind.String);
          if ((c.initial as { v: unknown }).v === true) {
            expect(store.reader.rawText(afterV)).toBe('"true"');
          } else {
            expect(readJsonString(store.reader, afterV)).toBe('{"a":1}');
          }
        }
      }

      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual(c.initial);
      expect(store.selection.peek()).toEqual(sel);
    }
  });

  it('returns null for same-type scalar no-op', () => {
    const store = createStoreFromJson({ n: 42, s: 'x', b: true });
    const r = store.reader;
    const root = r.rootId;
    const nId = findPair(r, root, 'n').valueId;
    const sId = findPair(r, root, 's').valueId;
    const bId = findPair(r, root, 'b').valueId;

    expect(buildSwitchTypeTransaction(store, [nId], 'number')).toBeNull();
    expect(buildSwitchTypeTransaction(store, [sId], 'string')).toBeNull();
    expect(buildSwitchTypeTransaction(store, [bId], 'boolean')).toBeNull();
    expect(store.rev).toBe(0);
    expect(store.history.undoCount).toBe(0);
  });
});

describe('operations.ts — Clear', () => {
  it('empties arrays and objects atomically with 1-step Undo', () => {
    const store = createStoreFromJson({ arr: [1, 2], obj: { a: 1, b: 2 } });
    const r = store.reader;
    const root = r.rootId;
    const arrId = findPair(r, root, 'arr').valueId;
    const objId = findPair(r, root, 'obj').valueId;
    const sel = rangeSel([arrId, objId]);
    store.setSelection(sel);

    const tx = buildClearTransaction(store, sel);
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(2);
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({ arr: [], obj: {} });
    expect(store.selection.peek()).toEqual(sel);
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ arr: [1, 2], obj: { a: 1, b: 2 } });
    expect(store.selection.peek()).toEqual(sel);
  });

  it('clears string, number, and boolean scalars atomically with 1-step Undo', () => {
    const store = createStoreFromJson({ s: 'hi', n: 5, b: true });
    const r = store.reader;
    const root = r.rootId;
    const sId = findPair(r, root, 's').valueId;
    const nId = findPair(r, root, 'n').valueId;
    const bId = findPair(r, root, 'b').valueId;
    const sel = rangeSel([sId, nId, bId]);
    store.setSelection(sel);

    const tx = buildClearTransaction(store, sel);
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(3);
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({ s: '', n: 0, b: false });
    expect(readJsonString(store.reader, sId)).toBe('');
    expect(readJsonNumberRaw(store.reader, nId)).toBe('0');
    expect(store.reader.subKind(bId)).toBe(ScalarSubKind.BoolFalse);
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ s: 'hi', n: 5, b: true });
    expect(readJsonString(store.reader, sId)).toBe('hi');
    expect(readJsonNumberRaw(store.reader, nId)).toBe('5');
    expect(store.reader.subKind(bId)).toBe(ScalarSubKind.BoolTrue);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('deduplicates ancestor+descendant selection without invalid selectionAfter', () => {
    const store = createStoreFromJson({ arr: [1, 2, 3], keep: true });
    const r = store.reader;
    const root = r.rootId;
    const arrId = findPair(r, root, 'arr').valueId;
    const childId = childIdsOf(r, arrId)[1]!;
    const sel = rangeSel([arrId, childId]);
    store.setSelection(sel);

    const tx = buildClearTransaction(store, sel);
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(1);
    expect(() => store.dispatch(tx!)).not.toThrow();
    expect(jsonOf(store)).toEqual({ arr: [], keep: true });
    const afterSel = store.selection.peek();
    expect(validateSelection(store.reader, afterSel)).toBe(true);
    expect(afterSel).toEqual(nodeSel(arrId));

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ arr: [1, 2, 3], keep: true });
    expect(store.selection.peek()).toEqual(sel);
    expect(validateSelection(store.reader, store.selection.peek())).toBe(true);
  });
});

describe('operations.ts — Toggle Boolean', () => {
  it('toggles multiple selected booleans in one atomic step with 1-step Undo', () => {
    const store = createStoreFromJson({ flags: [true, false, true] });
    const r = store.reader;
    const root = r.rootId;
    const flagsId = findPair(r, root, 'flags').valueId;
    const kids = childIdsOf(r, flagsId);
    const sel = rangeSel(kids);
    store.setSelection(sel);

    const tx = buildToggleBooleanTransaction(store, sel);
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(3);
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({ flags: [false, true, false] });
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ flags: [true, false, true] });
    expect(store.selection.peek()).toEqual(sel);
  });

  it('toggles Mapping values selected via key nodes', () => {
    const store = createStoreFromJson({ a: true, b: false });
    const r = store.reader;
    const root = r.rootId;
    const a = findPair(r, root, 'a');
    const b = findPair(r, root, 'b');
    const sel = rangeSel([a.keyId, b.keyId]);
    store.setSelection(sel);

    const tx = buildToggleBooleanTransaction(store, sel);
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(2);
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({ a: false, b: true });
    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ a: true, b: false });
    expect(store.selection.peek()).toEqual(sel);
  });

  it('toggles booleans in a CellSelection atomically with 1-step Undo', () => {
    const store = createStoreFromJson([
      { ok: true, label: 'x' },
      { ok: false, label: 'y' },
      { ok: true, label: 'z' },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const sel = cellSelection(r, root, rows[0]!, 'ok', rows[2]!, 'ok');
    store.setSelection(sel);

    const tx = buildToggleBooleanTransaction(store, sel);
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(3);
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([
      { ok: false, label: 'x' },
      { ok: true, label: 'y' },
      { ok: false, label: 'z' },
    ]);
    const afterSel = store.selection.peek();
    expect(validateSelection(store.reader, afterSel)).toBe(true);
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([
      { ok: true, label: 'x' },
      { ok: false, label: 'y' },
      { ok: true, label: 'z' },
    ]);
    expect(store.selection.peek()).toEqual(sel);
  });
});

describe('operations.ts — Delete', () => {
  it('deletes Sequence elements cleanly with 1-step Undo', () => {
    const store = createStoreFromJson([10, 20, 30, 40]);
    const r = store.reader;
    const root = r.rootId;
    const ids = childIdsOf(r, root);
    const sel = rangeSel([ids[1]!, ids[2]!]);
    store.setSelection(sel);

    const tx = buildDeleteSelectionTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([10, 40]);
    expect(store.selection.peek()).toEqual(nodeSel(ids[3]!));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([10, 20, 30, 40]);
    expect(childIdsOf(store.reader, root)).toEqual(ids);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('deletes Mapping pairs whether key OR value is selected with no orphaned keys and 1-step Undo', () => {
    // key selected
    {
      const store = createStoreFromJson({ a: 1, b: 2, c: 3 });
      const r = store.reader;
      const root = r.rootId;
      const beforeIds = childIdsOf(r, root);
      const bKey = findPair(r, root, 'b').keyId;
      const cVal = findPair(r, root, 'c').valueId;
      const sel = nodeSel(bKey);
      store.setSelection(sel);

      const tx = buildDeleteSelectionTransaction(store, sel);
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ a: 1, c: 3 });
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual(['a', 'c']);
      expect(childIdsOf(store.reader, root).length % 2).toBe(0);
      expect(store.selection.peek()).toEqual(nodeSel(cVal));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ a: 1, b: 2, c: 3 });
      expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
      expect(store.selection.peek()).toEqual(sel);
    }

    // value selected
    {
      const store = createStoreFromJson({ a: 1, b: 2, c: 3 });
      const r = store.reader;
      const root = r.rootId;
      const beforeIds = childIdsOf(r, root);
      const aVal = findPair(r, root, 'a').valueId;
      const bVal = findPair(r, root, 'b').valueId;
      const sel = nodeSel(aVal);
      store.setSelection(sel);

      const tx = buildDeleteSelectionTransaction(store, sel);
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ b: 2, c: 3 });
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual(['b', 'c']);
      expect(childIdsOf(store.reader, root).length % 2).toBe(0);
      expect(store.selection.peek()).toEqual(nodeSel(bVal));
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ a: 1, b: 2, c: 3 });
      expect(childIdsOf(store.reader, root)).toEqual(beforeIds);
      expect(store.selection.peek()).toEqual(sel);
    }
  });

  it('returns null when trying to delete the root', () => {
    const store = createStoreFromJson({ a: 1 });
    expect(
      buildDeleteSelectionTransaction(store, nodeSel(store.reader.rootId)),
    ).toBeNull();
  });
});

describe('operations.ts — Duplicate', () => {
  it('duplicates Sequence elements with fresh IDs and 1-step Undo', () => {
    const store = createStoreFromJson([1, 2, 3]);
    const r = store.reader;
    const root = r.rootId;
    const ids = childIdsOf(r, root);
    const sel = nodeSel(ids[1]!);
    store.setSelection(sel);

    const tx = buildDuplicateSelectionTransaction(store, sel);
    expect(tx).not.toBeNull();
    const cloneId = (tx!.selectionAfter as NodeSelection).focusId;
    expect(cloneId).not.toBe(ids[1]!);
    expect(ids).not.toContain(cloneId);
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([1, 2, 2, 3]);
    expect(childIdsOf(store.reader, root)).toEqual([
      ids[0]!,
      ids[1]!,
      cloneId,
      ids[2]!,
    ]);
    expect(store.selection.peek()).toEqual(nodeSel(cloneId));
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, 2, 3]);
    expect(childIdsOf(store.reader, root)).toEqual(ids);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('duplicates Mapping pairs with unique _copy suffix keys and 1-step Undo', () => {
    const store = createStoreFromJson({ a: 1 });
    const r = store.reader;
    const root = r.rootId;
    const aPair = findPair(r, root, 'a');
    const sel = nodeSel(aPair.keyId);
    store.setSelection(sel);

    const tx1 = buildDuplicateSelectionTransaction(store, sel);
    expect(tx1).not.toBeNull();
    store.dispatch(tx1!);
    expect(jsonOf(store)).toEqual({ a: 1, a_copy: 1 });
    let pairs = mappingPairsOf(store.reader, root);
    expect(pairs.map((p) => p.key)).toEqual(['a', 'a_copy']);
    expect(pairs[1]!.valueId).not.toBe(aPair.valueId);
    expect(store.history.undoCount).toBe(1);

    // duplicate original again -> collision-free a_copy_1
    store.setSelection(sel);
    const tx2 = buildDuplicateSelectionTransaction(store, sel);
    expect(tx2).not.toBeNull();
    store.dispatch(tx2!);
    pairs = mappingPairsOf(store.reader, root);
    expect(pairs.map((p) => p.key)).toEqual(['a', 'a_copy_1', 'a_copy']);
    expect(jsonOf(store)).toEqual({ a: 1, a_copy: 1, a_copy_1: 1 });
    expect(store.history.undoCount).toBe(2);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ a: 1, a_copy: 1 });
    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual({ a: 1 });
    expect(store.selection.peek()).toEqual(sel);
  });
});

// ---------------------------------------------------------------------------
// 4. IR Search & JSONPath
// ---------------------------------------------------------------------------

describe('search-jsonpath.ts — searchJsonDocument', () => {
  const buildSearchStore = () =>
    createStoreFromJson({
      Name: 'Alice',
      user: { name: 'Bob', role: 'Admin' },
      tags: ['alpha', 'Beta'],
      count: 42,
    });

  it('searches plain text case-insensitively and supports caseSensitive: true', () => {
    const store = buildSearchStore();
    const r = store.reader;

    const insensitive = searchJsonDocument(r, 'name');
    expect(insensitive.map((m) => m.matchKind)).toEqual(['key', 'key']);
    expect(insensitive.map((m) => m.path)).toEqual(['$.Name', '$.user.name']);

    const sensitive = searchJsonDocument(r, 'name', { caseSensitive: true });
    expect(sensitive.map((m) => m.path)).toEqual(['$.user.name']);

    expect(searchJsonDocument(r, 'alice').map((m) => m.preview)).toEqual(['Alice']);
    expect(searchJsonDocument(r, 'alice', { caseSensitive: true })).toEqual([]);
    expect(searchJsonDocument(r, 'Alice', { caseSensitive: true }).map((m) => m.preview)).toEqual(['Alice']);
    expect(searchJsonDocument(r, '42').map((m) => m.preview)).toEqual(['42']);
    expect(searchJsonDocument(r, '')).toEqual([]);
  });

  it('supports regex true, and invalid regex returns []', () => {
    const store = buildSearchStore();
    const r = store.reader;

    const keyRegex = searchJsonDocument(r, '^name$', { regex: true });
    expect(keyRegex.map((m) => m.path)).toEqual(['$.Name', '$.user.name']);

    const keyRegexSensitive = searchJsonDocument(r, '^name$', {
      regex: true,
      caseSensitive: true,
    });
    expect(keyRegexSensitive.map((m) => m.path)).toEqual(['$.user.name']);

    const startsWithA = searchJsonDocument(r, '^a', { regex: true });
    expect(startsWithA.every((m) => m.matchKind === 'value')).toBe(true);
    expect(startsWithA.map((m) => m.preview)).toEqual(['Alice', 'Admin', 'alpha']);

    expect(searchJsonDocument(r, '[', { regex: true })).toEqual([]);
  });

  it('supports keysOnly, valuesOnly, and maxResults', () => {
    const store = buildSearchStore();
    const r = store.reader;

    expect(searchJsonDocument(r, 'name', { keysOnly: true }).map((m) => m.path)).toEqual([
      '$.Name',
      '$.user.name',
    ]);
    expect(searchJsonDocument(r, 'alice', { keysOnly: true })).toEqual([]);
    expect(searchJsonDocument(r, 'name', { valuesOnly: true })).toEqual([]);
    expect(searchJsonDocument(r, 'alice', { valuesOnly: true }).map((m) => m.preview)).toEqual([
      'Alice',
    ]);
    expect(searchJsonDocument(r, 'a', { maxResults: 2 })).toHaveLength(2);
    expect(searchJsonDocument(r, 'a', { maxResults: 0 })).toEqual([]);
    expect(searchJsonDocument(r, 'a', { maxResults: -1 })).toEqual([]);
  });
});

describe('search-jsonpath.ts — queryJsonPath', () => {
  const buildPathStore = () =>
    createStoreFromJson({
      serviceName: 'gateway',
      services: [
        {
          service: 'auth',
          tier: 'core',
          latencyMs: 25,
          status: true,
          disabled: false,
          canary: true,
          empty: '',
          num: 1,
        },
        {
          service: 'billing',
          tier: 'edge',
          latencyMs: 45,
          status: true,
          disabled: false,
        },
        {
          service: 'search',
          tier: 'core',
          latencyMs: 15,
          status: false,
          disabled: true,
        },
        {
          service: 'gateway',
          tier: 'edge',
          latencyMs: 10,
          status: true,
          canary: false,
        },
      ],
      nested: { service: 'nested-auth' },
    });

  it('supports $, dot property, bracket quoted property, wildcard .* and [*]', () => {
    const store = buildPathStore();
    const r = store.reader;

    const root = queryJsonPath(r, '$');
    expect(root.error).toBeUndefined();
    expect(root.matches).toHaveLength(1);
    expect(root.matches[0]!.nodeId).toBe(r.rootId);
    expect(root.matches[0]!.path).toBe('$');
    expect(root.matches[0]!.matchKind).toBe('jsonpath');
    expect(root.matches[0]!.preview).toBe('{...}');

    const dot = queryJsonPath(r, '$.services');
    expect(dot.error).toBeUndefined();
    expect(dot.matches.map((m) => m.path)).toEqual(['$.services']);
    expect(dot.matches[0]!.preview).toBe('[...]');

    const bracketDouble = queryJsonPath(r, '$["services"]');
    expect(bracketDouble.error).toBeUndefined();
    expect(bracketDouble.matches.map((m) => m.path)).toEqual(['$.services']);
    const bracketSingle = queryJsonPath(r, "$['services']");
    expect(bracketSingle.error).toBeUndefined();
    expect(bracketSingle.matches.map((m) => m.path)).toEqual(['$.services']);

    const dotWildcard = queryJsonPath(r, '$.services.*');
    expect(dotWildcard.error).toBeUndefined();
    expect(dotWildcard.matches.map((m) => m.path)).toEqual([
      '$.services[0]',
      '$.services[1]',
      '$.services[2]',
      '$.services[3]',
    ]);
    const bracketWildcard = queryJsonPath(r, '$.services[*]');
    expect(bracketWildcard.error).toBeUndefined();
    expect(bracketWildcard.matches.map((m) => m.path)).toEqual(
      dotWildcard.matches.map((m) => m.path),
    );
    const wildcardProperty = queryJsonPath(r, '$.services[*].service');
    expect(wildcardProperty.error).toBeUndefined();
    expect(wildcardProperty.matches.map((m) => m.preview)).toEqual([
      'auth',
      'billing',
      'search',
      'gateway',
    ]);
  });

  it('supports recursive descent $..service', () => {
    const store = buildPathStore();
    const r = store.reader;
    const result = queryJsonPath(r, '$..service');
    expect(result.error).toBeUndefined();
    expect(result.matches).toHaveLength(5);
    expect(result.matches.map((m) => m.preview).sort()).toEqual(
      ['auth', 'billing', 'gateway', 'nested-auth', 'search'].sort(),
    );
    expect(result.matches.map((m) => m.path).sort()).toEqual(
      [
        '$.services[0].service',
        '$.services[1].service',
        '$.services[2].service',
        '$.services[3].service',
        '$.nested.service',
      ].sort(),
    );
  });

  it('supports negative index, slice, and union selectors', () => {
    const store = buildPathStore();
    const r = store.reader;

    const neg = queryJsonPath(r, '$.services[-1]');
    expect(neg.error).toBeUndefined();
    expect(neg.matches.map((m) => m.path)).toEqual(['$.services[3]']);

    const slice = queryJsonPath(r, '$.services[0:2]');
    expect(slice.error).toBeUndefined();
    expect(slice.matches.map((m) => m.path)).toEqual([
      '$.services[0]',
      '$.services[1]',
    ]);

    const union = queryJsonPath(r, '$.services[0,2]');
    expect(union.error).toBeUndefined();
    expect(union.matches.map((m) => m.path)).toEqual([
      '$.services[0]',
      '$.services[2]',
    ]);
  });

  it('supports filter expressions with comparisons, boolean logic, regex, and existence', () => {
    const store = buildPathStore();
    const r = store.reader;
    const pathsFor = (expr: string): string[] => {
      const result = queryJsonPath(r, expr);
      expect(result.error).toBeUndefined();
      return result.matches.map((m) => m.path);
    };

    expect(
      pathsFor('$.services[?(@.latencyMs > 20 && @.status == true)]'),
    ).toEqual(['$.services[0]', '$.services[1]']);

    expect(pathsFor('$.services[?(@.tier == "core")]')).toEqual([
      '$.services[0]',
      '$.services[2]',
    ]);

    expect(
      pathsFor('$.services[?(@.latencyMs <= 30 && @.status == true)]'),
    ).toEqual(['$.services[0]', '$.services[3]']);

    expect(
      pathsFor('$.services[?(@.tier == "edge" || @.latencyMs > 40)]'),
    ).toEqual(['$.services[1]', '$.services[3]']);

    expect(pathsFor('$.services[?(!@.disabled)]')).toEqual([
      '$.services[0]',
      '$.services[1]',
      '$.services[3]',
    ]);

    expect(pathsFor('$.services[?(@.service =~ /auth|gate/i)]')).toEqual([
      '$.services[0]',
      '$.services[3]',
    ]);

    expect(pathsFor('$.services[?(@.canary)]')).toEqual(['$.services[0]']);
  });

  it('enforces strict equality ("" != false, 1 != true, missing == false is false)', () => {
    const store = buildPathStore();
    const r = store.reader;

    const emptyVsFalse = queryJsonPath(r, '$.services[?(@.empty == false)]');
    expect(emptyVsFalse.error).toBeUndefined();
    expect(emptyVsFalse.matches).toEqual([]);

    const oneVsTrue = queryJsonPath(r, '$.services[?(@.num == true)]');
    expect(oneVsTrue.error).toBeUndefined();
    expect(oneVsTrue.matches).toEqual([]);

    const missingVsFalse = queryJsonPath(r, '$.services[?(@.missingProp == false)]');
    expect(missingVsFalse.error).toBeUndefined();
    expect(missingVsFalse.matches).toEqual([]);
  });

  it('returns { matches: [], error } for invalid JSONPath syntax and bad regex without throwing', () => {
    const store = buildPathStore();
    const r = store.reader;
    const invalidExpressions = [
      'not-a-jsonpath',
      '$.services[',
      '$.services[]',
      '$.services[?(@.tier == "core"]',
      '$.services[?(@.service =~ /(/)]',
      '$.services[0:1:0]',
    ];
    for (const expr of invalidExpressions) {
      let result: ReturnType<typeof queryJsonPath> | undefined;
      expect(() => {
        result = queryJsonPath(r, expr);
      }).not.toThrow();
      expect(result).toBeDefined();
      expect(result!.matches).toEqual([]);
      expect(typeof result!.error).toBe('string');
      expect(result!.error!.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Dual Clipboard
// ---------------------------------------------------------------------------

describe('clipboard.ts — Dual Clipboard', () => {
  it('buildClipboardPayload on NodeSelection emits portable IR and JSON', () => {
    const store = createStoreFromJson({
      user: { name: 'Ada', age: 36 },
      list: [1, 2],
    });
    const r = store.reader;
    const root = r.rootId;
    const userVal = findPair(r, root, 'user').valueId;
    const payload = buildClipboardPayload(r, nodeSel(userVal));
    expect(payload).not.toBeNull();
    expect(payload!.mime).toBe(TYPETREE_CLIPBOARD_MIME);
    expect(payload!.version).toBe(1);
    expect(payload!.sourceKind).toBe('nodes');
    expect(payload!.subtrees).toHaveLength(1);
    expect(serializedToValue(payload!.subtrees[0]!)).toEqual({
      name: 'Ada',
      age: 36,
    });
    expect(payload!.jsonText).toBe(
      JSON.stringify({ name: 'Ada', age: 36 }, null, 2),
    );
  });

  it('buildClipboardPayload on mapping selection emits mapping-entries with TSV + JSON', () => {
    const store = createStoreFromJson({ a: 1, b: 'two', c: true });
    const r = store.reader;
    const root = r.rootId;
    const a = findPair(r, root, 'a');
    const b = findPair(r, root, 'b');
    const sel = rangeSel([a.keyId, b.keyId]);
    const payload = buildClipboardPayload(r, sel);
    expect(payload).not.toBeNull();
    expect(payload!.sourceKind).toBe('mapping-entries');
    expect(payload!.subtrees).toHaveLength(4);
    expect(payload!.subtrees.map((s) => (s.flags & FLAG_IS_KEY) !== 0)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(payload!.tsv).toBe('a\t1\nb\ttwo');
    expect(payload!.jsonText).toBe(
      JSON.stringify({ a: 1, b: 'two' }, null, 2),
    );
  });

  it('buildClipboardPayload on CellSelection emits 2D TSV + JSON', () => {
    const store = createStoreFromJson([
      { name: 'Alice', age: 30, active: true },
      { name: 'Bob', age: 25, active: false },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const sel = cellSelection(r, root, rows[0]!, 'name', rows[1]!, 'age');
    const payload = buildClipboardPayload(r, sel);
    expect(payload).not.toBeNull();
    expect(payload!.sourceKind).toBe('cells');
    expect(payload!.subtrees).toHaveLength(4);
    expect(payload!.tsv).toBe('Alice\t30\nBob\t25');
    expect(payload!.jsonText).toBe(
      JSON.stringify([
        ['Alice', 30],
        ['Bob', 25],
      ], null, 2),
    );
  });

  it('buildClipboardPayload on array of objects emits table TSV', () => {
    const value = [
      { name: 'Alice', age: 30 },
      { name: 'Bob', age: 25 },
    ];
    const store = createStoreFromJson(value);
    const r = store.reader;
    const payload = buildClipboardPayload(r, nodeSel(r.rootId));
    expect(payload).not.toBeNull();
    expect(payload!.sourceKind).toBe('nodes');
    expect(payload!.subtrees).toHaveLength(1);
    expect(payload!.tsv).toBe('name\tage\nAlice\t30\nBob\t25');
    expect(payload!.jsonText).toBe(JSON.stringify(value, null, 2));
  });

  it('parseClipboardInput round-trips TypeTree IR into a second DocStore with fresh IDs and interned keys', () => {
    const source = createStoreFromJson({
      user: { name: 'Ada', tags: ['x', 'y'] },
      count: 2,
    });
    const reader = source.reader;
    const payload = buildClipboardPayload(reader, nodeSel(reader.rootId));
    expect(payload).not.toBeNull();
    const text = serializeClipboardPayload(payload!);

    const target = createStoreFromJson({
      pad: Array.from({ length: 20 }, (_, i) => i),
    });
    const initialNodeCount = getTapeNodeCount(target.reader.baseTape);
    const parsed = parseClipboardInput(target, text);
    expect(parsed).not.toBeNull();
    expect(parsed).toHaveLength(1);
    const sub = parsed![0]!;
    expect(sub.id).toBeGreaterThanOrEqual(initialNodeCount);
    expect(sub.id).not.toBe(payload!.subtrees[0]!.id);
    expect(serializedToValue(sub)).toEqual(jsonOf(source));

    const keySubtrees = collectKeySubtrees(sub);
    expect(keySubtrees.map((k) => k.raw).sort()).toEqual(
      ['count', 'name', 'tags', 'user'].sort(),
    );
    for (const keySub of keySubtrees) {
      expect(keySub.id).toBeGreaterThanOrEqual(initialNodeCount);
      const rawKey = keySub.raw!;
      expect(target.reader.keys.has(rawKey)).toBe(true);
      expect(keySub.keyId).toBeDefined();
      expect(keySub.keyId).toBe(target.reader.keys.lookup(rawKey));
    }
  });

  it('parseClipboardInput parses JSON/JSONC with comments, trailing commas, and BigInt preservation', () => {
    const store = createStoreFromJson({ pad: 1 });
    const input = `{
      // line comment
      "name": "Ada", /* block comment */
      "items": [1, 2,],
      "big": 9007199254740993,
    }`;
    const parsed = parseClipboardInput(store, input);
    expect(parsed).not.toBeNull();
    expect(parsed).toHaveLength(1);
    const sub = parsed![0]!;
    expect(sub.kind).toBe(NodeKind.Mapping);

    const nameSub = findMappingSubPair(sub, 'name');
    expect(nameSub.kind).toBe(NodeKind.Scalar);
    expect(nameSub.subKind).toBe(ScalarSubKind.String);
    expect(JSON.parse(nameSub.raw!)).toBe('Ada');

    const itemsSub = findMappingSubPair(sub, 'items');
    expect(itemsSub.kind).toBe(NodeKind.Sequence);
    expect(itemsSub.children.map((c) => c.raw)).toEqual(['1', '2']);

    const bigSub = findMappingSubPair(sub, 'big');
    expect(bigSub.kind).toBe(NodeKind.Scalar);
    expect(bigSub.subKind).toBe(ScalarSubKind.BigInt);
    expect(bigSub.raw).toBe('9007199254740993');
  });

  it('parseClipboardInput falls back to plain text string and returns null for empty input', () => {
    const store = createStoreFromJson({ pad: 1 });
    const text = 'not { valid json';
    const parsed = parseClipboardInput(store, text);
    expect(parsed).not.toBeNull();
    expect(parsed).toHaveLength(1);
    const sub = parsed![0]!;
    expect(sub.kind).toBe(NodeKind.Scalar);
    expect(sub.subKind).toBe(ScalarSubKind.String);
    expect(sub.raw).toBe(JSON.stringify(text));
    expect(serializedToValue(sub)).toBe(text);
    expect(parseClipboardInput(store, '')).toBeNull();
  });

  it('pastes into SlotSelection in Sequence and restores with 1-step Undo', () => {
    const store = createStoreFromJson([1, 2]);
    const r = store.reader;
    const root = r.rootId;
    const sel = slotSel(root, 1);
    store.setSelection(sel);
    const tx = buildPasteTransaction(store, sel, 'true');
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([1, true, 2]);
    const after = store.selection.peek();
    expect(after?.type).toBe('nodes');
    expect(validateSelection(store.reader, after)).toBe(true);
    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([1, 2]);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('pastes into SlotSelection in Mapping generating unique keys', () => {
    // default "key" collision -> key1
    {
      const store = createStoreFromJson({ key: 1 });
      const r = store.reader;
      const root = r.rootId;
      const sel = slotSel(root, 0);
      store.setSelection(sel);
      const tx = buildPasteTransaction(store, sel, '"hello"');
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ key1: 'hello', key: 1 });
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'key1',
        'key',
      ]);
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ key: 1 });
      expect(store.selection.peek()).toEqual(sel);
    }

    // custom fieldKey collision -> foo_1
    {
      const store = createStoreFromJson({ foo: 1 });
      const root = store.reader.rootId;
      const sel = slotSel(root, 0, 'foo');
      store.setSelection(sel);
      const tx = buildPasteTransaction(store, sel, '5');
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ foo_1: 5, foo: 1 });
    }
  });

  it('pastes replacing NodeSelection in Sequence and Mapping with 1-step Undo', () => {
    // Sequence replace
    {
      const store = createStoreFromJson([1, 2, 3]);
      const r = store.reader;
      const root = r.rootId;
      const ids = childIdsOf(r, root);
      const sel = nodeSel(ids[1]!);
      store.setSelection(sel);
      const tx = buildPasteTransaction(store, sel, '{"x":1}');
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual([1, { x: 1 }, 3]);
      expect(store.reader.exists(ids[1]!)).toBe(false);
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual([1, 2, 3]);
      expect(store.reader.exists(ids[1]!)).toBe(true);
      expect(store.selection.peek()).toEqual(sel);
    }

    // Mapping value replace
    {
      const store = createStoreFromJson({ a: 1, b: 2 });
      const r = store.reader;
      const root = r.rootId;
      const valId = findPair(r, root, 'a').valueId;
      const sel = nodeSel(valId);
      store.setSelection(sel);
      const tx = buildPasteTransaction(store, sel, '[9,8]');
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual({ a: [9, 8], b: 2 });
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ a: 1, b: 2 });
      expect(findPair(store.reader, root, 'a').valueId).toBe(valId);
    }
  });

  it('pastes mapping-entries into Mapping with dedup keys and into Sequence wrapped as Object', () => {
    const source = createStoreFromJson({ a: 1, b: { x: 2 }, c: 3 });
    const sr = source.reader;
    const sroot = sr.rootId;
    const aKey = findPair(sr, sroot, 'a').keyId;
    const bKey = findPair(sr, sroot, 'b').keyId;
    const irPayload = buildClipboardPayload(
      sr,
      rangeSel([aKey, bKey]),
    );
    expect(irPayload).not.toBeNull();
    expect(irPayload!.sourceKind).toBe('mapping-entries');
    const text = serializeClipboardPayload(irPayload!);

    // into Mapping (dedup existing key "a" -> "a_1")
    {
      const store = createStoreFromJson({ a: 99, z: 0 });
      const r = store.reader;
      const root = r.rootId;
      const sel = slotSel(root, 0);
      store.setSelection(sel);
      const tx = buildPasteTransaction(store, sel, text);
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
        'a_1',
        'b',
        'a',
        'z',
      ]);
      expect(jsonOf(store)).toEqual({
        a_1: 1,
        b: { x: 2 },
        a: 99,
        z: 0,
      });
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ a: 99, z: 0 });
      expect(store.selection.peek()).toEqual(sel);
    }

    // into Sequence wrapped as Object
    {
      const store = createStoreFromJson([0, 1]);
      const r = store.reader;
      const root = r.rootId;
      const sel = slotSel(root, 1);
      store.setSelection(sel);
      const tx = buildPasteTransaction(store, sel, text);
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
      expect(jsonOf(store)).toEqual([0, { a: 1, b: { x: 2 } }, 1]);
      const inserted = store.selection.peek();
      expect(inserted?.type).toBe('nodes');
      if (inserted?.type === 'nodes') {
        expect(isJsonObject(store.reader, inserted.focusId)).toBe(true);
      }
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual([0, 1]);
      expect(store.selection.peek()).toEqual(sel);
    }
  });

  it('pastes into a multi-cell CellSelection atomically with 1-step Undo', () => {
    const source = createStoreFromJson([100, 200, 300, 400]);
    const sourceIds = childIdsOf(source.reader, source.reader.rootId);
    const payload = buildClipboardPayload(
      source.reader,
      rangeSel(sourceIds),
    );
    expect(payload).not.toBeNull();
    expect(payload!.sourceKind).toBe('nodes');
    expect(payload!.subtrees).toHaveLength(4);
    const text = serializeClipboardPayload(payload!);

    const store = createStoreFromJson([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const sel = cellSelection(r, root, rows[0]!, 'a', rows[1]!, 'b');
    store.setSelection(sel);

    const tx = buildPasteTransaction(store, sel, text);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([
      { a: 100, b: 200 },
      { a: 300, b: 400 },
    ]);
    const afterSel = store.selection.peek();
    expect(afterSel?.type).toBe('cells');
    expect(validateSelection(store.reader, afterSel)).toBe(true);
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    expect(store.selection.peek()).toEqual(sel);
  });
});

// ---------------------------------------------------------------------------
// 6. JS Transform
// ---------------------------------------------------------------------------

describe('js-transform.ts — JS Transform', () => {
  it('evaluates expression, object literal, multi-statement block, and context arguments', () => {
    const context = {
      key: 'foo',
      index: 2,
      path: '$.foo',
      root: { flag: true, arr: [1, 2] },
    };

    expect(evaluateJsTransformExpression('v * 2', 21, context)).toBe(42);
    expect(
      evaluateJsTransformExpression('{ doubled: v * 2 }', 21, context),
    ).toEqual({ doubled: 42 });
    expect(
      evaluateJsTransformExpression(
        'const x = v + 10; return x * 2;',
        5,
        context,
      ),
    ).toBe(30);
    expect(
      evaluateJsTransformExpression(
        '[key, index, path, root.flag, ctx.key, ctx.index]',
        'ignored',
        context,
      ),
    ).toEqual(['foo', 2, '$.foo', true, 'foo', 2]);
  });

  it('transforms a subtree (object -> reshaped object) and scalar -> container with Undo', () => {
    // object -> reshaped object
    {
      const store = createStoreFromJson({
        user: { name: 'Ada', age: 2 },
        count: 0,
      });
      const r = store.reader;
      const root = r.rootId;
      const userVal = findPair(r, root, 'user').valueId;
      const sel = nodeSel(userVal);
      store.setSelection(sel);

      const result = buildJsTransformTransaction(
        store,
        sel,
        '({ n: v.name, doubledAge: v.age * 10 })',
      );
      expect(result.error).toBeUndefined();
      expect(result.transformedCount).toBe(1);
      expect(result.tx).not.toBeNull();
      store.dispatch(result.tx!);
      expect(jsonOf(store)).toEqual({
        user: { n: 'Ada', doubledAge: 20 },
        count: 0,
      });
      const afterSel = store.selection.peek();
      expect(afterSel?.type).toBe('nodes');
      if (afterSel?.type === 'nodes') {
        expect(afterSel.focusId).not.toBe(userVal);
        expect(store.reader.exists(afterSel.focusId)).toBe(true);
      }
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({
        user: { name: 'Ada', age: 2 },
        count: 0,
      });
      expect(store.reader.exists(userVal)).toBe(true);
      expect(store.selection.peek()).toEqual(sel);
    }

    // scalar -> container
    {
      const store = createStoreFromJson({ v: 42 });
      const r = store.reader;
      const root = r.rootId;
      const valId = findPair(r, root, 'v').valueId;
      const sel = nodeSel(valId);
      store.setSelection(sel);
      const result = buildJsTransformTransaction(store, sel, '[v, v + 1]');
      expect(result.error).toBeUndefined();
      expect(result.transformedCount).toBe(1);
      expect(result.tx).not.toBeNull();
      store.dispatch(result.tx!);
      expect(jsonOf(store)).toEqual({ v: [42, 43] });
      const afterSel = store.selection.peek();
      expect(validateSelection(store.reader, afterSel)).toBe(true);
      expect(store.history.undoCount).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(jsonOf(store)).toEqual({ v: 42 });
      expect(store.selection.peek()).toEqual(sel);
    }
  });

  it('transforms a 3-row CellSelection column in ONE atomic Transaction with 1-step Undo', () => {
    const store = createStoreFromJson([
      { name: 'a', latencyMs: 10 },
      { name: 'b', latencyMs: 20 },
      { name: 'c', latencyMs: 30 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const sel = cellSelection(
      r,
      root,
      rows[0]!,
      'latencyMs',
      rows[2]!,
      'latencyMs',
    );
    store.setSelection(sel);

    const result = buildJsTransformTransaction(store, sel, 'v * 2');
    expect(result.error).toBeUndefined();
    expect(result.transformedCount).toBe(3);
    expect(result.tx).not.toBeNull();
    expect(result.tx!.steps).toHaveLength(3);
    expect(result.tx!.selectionAfter).toBeDefined();

    store.dispatch(result.tx!);
    expect(jsonOf(store)).toEqual([
      { name: 'a', latencyMs: 20 },
      { name: 'b', latencyMs: 40 },
      { name: 'c', latencyMs: 60 },
    ]);
    const afterSel = store.selection.peek();
    expect(afterSel?.type).toBe('cells');
    expect(validateSelection(store.reader, afterSel)).toBe(true);
    // One atomic transaction -> one history entry
    expect(store.history.undoCount).toBe(1);

    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([
      { name: 'a', latencyMs: 10 },
      { name: 'b', latencyMs: 20 },
      { name: 'c', latencyMs: 30 },
    ]);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('returns { tx: null, transformedCount: 0, error } with zero mutations on syntax and runtime errors', () => {
    const store = createStoreFromJson({ v: 1 });
    const r = store.reader;
    const root = r.rootId;
    const valId = findPair(r, root, 'v').valueId;
    const sel = nodeSel(valId);
    store.setSelection(sel);
    const before = jsonOf(store);
    const beforeRev = store.rev;

    const syntax = buildJsTransformTransaction(store, sel, 'v *');
    expect(syntax.tx).toBeNull();
    expect(syntax.transformedCount).toBe(0);
    expect(typeof syntax.error).toBe('string');
    expect(syntax.error!.length).toBeGreaterThan(0);

    const runtime = buildJsTransformTransaction(store, sel, 'v.missing.deep');
    expect(runtime.tx).toBeNull();
    expect(runtime.transformedCount).toBe(0);
    expect(typeof runtime.error).toBe('string');
    expect(runtime.error!.length).toBeGreaterThan(0);

    expect(jsonOf(store)).toEqual(before);
    expect(store.rev).toBe(beforeRev);
    expect(store.history.undoCount).toBe(0);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('jsonJsTransformPlugin exposes id, canApply, and buildTransaction', () => {
    expect(jsonJsTransformPlugin.id).toBe('typetree.json.js-transform');

    const store = createStoreFromJson({ v: 5 });
    const r = store.reader;
    const root = r.rootId;
    const valId = findPair(r, root, 'v').valueId;
    const sel = nodeSel(valId);

    expect(
      jsonJsTransformPlugin.canApply({
        reader: r,
        store,
        selection: sel,
        params: { expression: 'v * 2' },
      }),
    ).toBe(true);
    expect(
      jsonJsTransformPlugin.canApply({
        reader: r,
        store,
        selection: null,
      }),
    ).toBe(true);
    expect(
      jsonJsTransformPlugin.canApply({
        reader: r,
        store,
        selection: slotSel(root, 0),
      }),
    ).toBe(false);

    expect(
      jsonJsTransformPlugin.buildTransaction({
        reader: r,
        store,
        selection: sel,
      }),
    ).toBeNull();
    expect(
      jsonJsTransformPlugin.buildTransaction({
        reader: r,
        store,
        selection: sel,
        params: { expression: '   ' },
      }),
    ).toBeNull();

    const tx = jsonJsTransformPlugin.buildTransaction({
      reader: r,
      store,
      selection: sel,
      params: { expression: 'v * 2' },
    });
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual({ v: 10 });
  });
});

// ---------------------------------------------------------------------------
// 7. Keymap, Commands & i18n
// ---------------------------------------------------------------------------

describe('keymap.ts — i18n, bindings, and commands', () => {
  it('JSON_I18N_ZH and JSON_I18N_EN have identical key sets including matrix labels', () => {
    const zhKeys = Object.keys(JSON_I18N_ZH).sort();
    const enKeys = Object.keys(JSON_I18N_EN).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(zhKeys.length).toBeGreaterThan(0);
    for (const key of zhKeys) {
      expect(typeof JSON_I18N_ZH[key]).toBe('string');
      expect(JSON_I18N_ZH[key]!.length).toBeGreaterThan(0);
      expect(typeof JSON_I18N_EN[key]).toBe('string');
      expect(JSON_I18N_EN[key]!.length).toBeGreaterThan(0);
    }
    expect(JSON_I18N_ZH['json.matrix.increaseCols']).toBe('增加列数');
    expect(JSON_I18N_ZH['json.matrix.decreaseCols']).toBe('减少列数');
    expect(JSON_I18N_EN['json.matrix.increaseCols']).toBe('Increase Columns');
    expect(JSON_I18N_EN['json.matrix.decreaseCols']).toBe('Decrease Columns');
  });

  it('every commandId in JSON_KEYMAP_BINDINGS exists in createJsonCommands()', () => {
    const commands = createJsonCommands();
    const commandIds = new Set(commands.map((c) => c.id));
    expect(commandIds.size).toBe(commands.length);
    expect(JSON_KEYMAP_BINDINGS.length).toBeGreaterThan(0);
    for (const binding of JSON_KEYMAP_BINDINGS) {
      expect(commandIds.has(binding.commandId)).toBe(true);
    }
  });
});

describe('keymap.ts — end-to-end command execution', () => {
  function createCommandKit(
    initial: unknown,
    deps: JsonCommandDeps = {},
  ): {
    readonly ctx: Context;
    readonly store: DocStore;
    readonly commands: ReturnType<typeof createJsonCommands>;
    readonly byId: Map<string, ReturnType<typeof createJsonCommands>[number]>;
    readonly exec: (id: string, args?: unknown) => Promise<boolean | void>;
  } {
    const ctx = new Context('editing-test');
    const store = createStoreFromJson(initial);
    const commands = createJsonCommands(deps);
    const byId = new Map(commands.map((c) => [c.id, c] as const));
    const exec = async (id: string, args?: unknown): Promise<boolean | void> => {
      const cmd = byId.get(id);
      if (cmd === undefined) throw new Error(`Missing command: ${id}`);
      return await cmd.execute({ ctx, store, args });
    };
    return { ctx, store, commands, byId, exec };
  }

  it('executes navigation commands', async () => {
    const { store, exec } = createCommandKit([10, 20]);
    const r = store.reader;
    const root = r.rootId;
    const kids = childIdsOf(r, root);

    expect(await exec('json.nav.down')).toBe(true);
    expect(store.selection.peek()).toEqual(nodeSel(root));

    expect(await exec('json.nav.child')).toBe(true);
    expect(store.selection.peek()).toEqual(nodeSel(kids[0]!));

    expect(await exec('json.nav.right')).toBe(true);
    expect(store.selection.peek()).toEqual(nodeSel(kids[1]!));

    expect(await exec('json.nav.left')).toBe(true);
    expect(store.selection.peek()).toEqual(nodeSel(kids[0]!));

    expect(await exec('json.nav.parent')).toBe(true);
    expect(store.selection.peek()).toEqual(nodeSel(root));

    store.setSelection(nodeSel(kids[0]!));
    expect(await exec('json.nav.extendRight')).toBe(true);
    expect(store.selection.peek()).toEqual(rangeSel([kids[0]!, kids[1]!]));

    expect(await exec('json.nav.selectAll')).toBe(true);
    expect(store.selection.peek()).toEqual(rangeSel(kids));
  });

  it('executes quick-insert command and records view state', async () => {
    const { store, exec } = createCommandKit([]);
    const r = store.reader;
    const root = r.rootId;
    store.setSelection(slotSel(root, 0));

    expect(await exec('json.insert.varray')).toBe(true);
    const kids = childIdsOf(store.reader, root);
    expect(kids).toHaveLength(1);
    expect(jsonOf(store)).toEqual([[]]);
    expect(store.getViewState(kids[0]!, VIEW_KEY_LENS_MODE)).toBe('block');
    expect(store.selection.peek()).toEqual(nodeSel(kids[0]!));
  });

  it('executes restructArray and extract commands', async () => {
    // restructArray
    {
      const { store, exec } = createCommandKit([1, 2, 3]);
      const kids = childIdsOf(store.reader, store.reader.rootId);
      store.setSelection(nodeSel(kids[1]!));
      expect(await exec('json.edit.restructArray')).toBe(true);
      expect(jsonOf(store)).toEqual([1, [2], 3]);
    }

    // extract
    {
      const { store, exec } = createCommandKit([[1, 2], 3]);
      const inner = childIdsOf(store.reader, store.reader.rootId)[0]!;
      store.setSelection(nodeSel(inner));
      expect(await exec('json.edit.extract')).toBe(true);
      expect(jsonOf(store)).toEqual([1, 2, 3]);
    }
  });

  it('executes toggleBoolean, delete, and duplicate commands', async () => {
    // toggleBoolean
    {
      const { store, exec } = createCommandKit({ flag: true });
      const r = store.reader;
      const valId = findPair(r, r.rootId, 'flag').valueId;
      store.setSelection(nodeSel(valId));
      expect(await exec('json.edit.toggleBoolean')).toBe(true);
      expect(jsonOf(store)).toEqual({ flag: false });
    }

    // delete
    {
      const { store, exec } = createCommandKit([1, 2, 3]);
      const kids = childIdsOf(store.reader, store.reader.rootId);
      store.setSelection(nodeSel(kids[1]!));
      expect(await exec('json.edit.delete')).toBe(true);
      expect(jsonOf(store)).toEqual([1, 3]);
    }

    // duplicate
    {
      const { store, exec } = createCommandKit([1, 2]);
      const kids = childIdsOf(store.reader, store.reader.rootId);
      store.setSelection(nodeSel(kids[0]!));
      expect(await exec('json.edit.duplicate')).toBe(true);
      expect(jsonOf(store)).toEqual([1, 1, 2]);
      const sel = store.selection.peek();
      expect(sel?.type).toBe('nodes');
      if (sel?.type === 'nodes') {
        expect(sel.focusId).not.toBe(kids[0]!);
      }
    }
  });

  it('executes copyJsonPath and copyJsonPointer commands', async () => {
    const captured: Array<{ text: string; mime?: string }> = [];
    const { store, exec } = createCommandKit(
      { a: { b: 1, c: [true] } },
      {
        onCopyText: (text, mime) => {
          captured.push({ text, mime });
        },
      },
    );
    const r = store.reader;
    const root = r.rootId;
    const aVal = findPair(r, root, 'a').valueId;
    const bVal = findPair(r, aVal, 'b').valueId;
    store.setSelection(nodeSel(bVal));

    expect(await exec('json.clipboard.copyJsonPath')).toBe(true);
    expect(captured[0]).toEqual({ text: '$.a.b', mime: 'text/plain' });

    expect(await exec('json.clipboard.copyJsonPointer')).toBe(true);
    expect(captured[1]).toEqual({ text: '/a/b', mime: 'text/plain' });
  });

  it('executes matrix increaseCols/decreaseCols commands', async () => {
    const { store, exec } = createCommandKit([1, 2, 3, 4, 5, 6]);
    const root = store.reader.rootId;
    store.setSelection(nodeSel(root));

    expect(await exec('json.matrix.increaseCols')).toBe(true);
    expect(jsonOf(store)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBe(3);

    expect(await exec('json.matrix.decreaseCols')).toBe(true);
    expect(jsonOf(store)).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ]);
    expect(store.getViewState(root, VIEW_KEY_MATRIX_COLS)).toBe(2);
  });

  it('executes jsTransform command', async () => {
    const { store, exec } = createCommandKit({ v: 5 });
    const r = store.reader;
    const valId = findPair(r, r.rootId, 'v').valueId;
    store.setSelection(nodeSel(valId));

    expect(
      await exec('json.ui.jsTransform', { expression: 'v * 3' }),
    ).toBe(true);
    expect(jsonOf(store)).toEqual({ v: 15 });
    expect(store.selection.peek()).toEqual(nodeSel(valId));

    let opened = false;
    const openKit = createCommandKit(
      { v: 1 },
      { onOpenJsTransform: () => { opened = true; } },
    );
    expect(await openKit.exec('json.ui.jsTransform')).toBe(true);
    expect(opened).toBe(true);
  });

  it('executes undo and redo commands with selection restoration', async () => {
    const { store, exec } = createCommandKit([1, 2, 3]);
    const r = store.reader;
    const root = r.rootId;
    const ids = childIdsOf(r, root);
    const sel = nodeSel(ids[1]!);
    store.setSelection(sel);

    expect(await exec('json.edit.delete')).toBe(true);
    expect(jsonOf(store)).toEqual([1, 3]);
    expect(store.history.undoCount).toBe(1);

    expect(await exec('json.history.undo')).toBe(true);
    expect(jsonOf(store)).toEqual([1, 2, 3]);
    expect(store.selection.peek()).toEqual(sel);
    expect(validateSelection(store.reader, store.selection.peek())).toBe(true);

    expect(await exec('json.history.redo')).toBe(true);
    expect(jsonOf(store)).toEqual([1, 3]);
    const afterRedo = store.selection.peek();
    expect(afterRedo).not.toBeNull();
    expect(validateSelection(store.reader, afterRedo)).toBe(true);
    if (afterRedo?.type === 'nodes') {
      expect(afterRedo.focusId).toBe(ids[2]!);
    }
  });

  it('uses clean Restructure labels, generic JSONPath Filter i18n, normalized shortcuts, and context-sensitive when guards', () => {
    // 1. No "Restruct " typo in transaction labels or English i18n.
    expect(JSON_I18N_EN['json.cmd.restructRows']).toBe('Restructure Matrix Rows');
    expect(JSON_I18N_EN['json.search.jsonpathFilter']).toBe('JSONPath Filter…');
    for (const value of Object.values(JSON_I18N_EN)) {
      expect(value).not.toMatch(/\bRestruct\b/);
      expect(value).not.toContain('$.services');
    }

    const seqStore = createStoreFromJson([1, 2, 3, 4]);
    const seqKids = childIdsOf(seqStore.reader, seqStore.reader.rootId);
    const restructTx = buildRestructTransaction(
      seqStore,
      nodeSel(seqKids[0]!),
      'array',
    );
    expect(restructTx?.label).toBe('Restructure to array');
    const rowsTx = buildRestructRowsTransaction(
      seqStore,
      seqStore.reader.rootId,
      2,
    );
    expect(rowsTx?.label).toBe('Restructure Matrix Rows (×2)');

    // 2. Normalized shortcut formatting matching ui-shell standards.
    const bindingByCmd = new Map<string, string[]>();
    for (const b of JSON_KEYMAP_BINDINGS) {
      const list = bindingByCmd.get(b.commandId) ?? [];
      list.push(b.key);
      bindingByCmd.set(b.commandId, list);
      // Modifier chords should never end in lowercase letter (e.g. Ctrl+c).
      if (b.key.includes('+')) {
        const last = b.key.split('+').at(-1) ?? '';
        expect(last).not.toMatch(/^[a-z]$/);
        expect(last).not.toMatch(/^Arrow/);
      }
    }
    expect(bindingByCmd.get('json.matrix.increaseCols')).toContain('Alt+Right');
    expect(bindingByCmd.get('json.matrix.decreaseCols')).toContain('Alt+Left');
    expect(bindingByCmd.get('json.ui.jsTransform')).toContain('Ctrl+Shift+T');
    expect(bindingByCmd.get('json.clipboard.copyJsonPath')).toContain(
      'Ctrl+Shift+C',
    );

    // 3. Context-sensitive `when` guards prevent nonsensical commands on wrong node types.
    const { ctx, store, byId } = createCommandKit({
      title: 'TypeTree',
      active: true,
      nested: { a: 1 },
      matrix: [1, 2, 3],
    });
    const r = store.reader;
    const root = r.rootId;
    const titleVal = findPair(r, root, 'title').valueId;
    const activeVal = findPair(r, root, 'active').valueId;
    const activeKey = findPair(r, root, 'active').keyId;
    const nestedVal = findPair(r, root, 'nested').valueId;
    const matrixVal = findPair(r, root, 'matrix').valueId;
    const matrixElem0 = childIdsOf(r, matrixVal)[0]!;

    const checkWhen = (id: string): boolean => {
      const cmd = byId.get(id);
      if (cmd === undefined) throw new Error(`Missing command: ${id}`);
      return cmd.when ? cmd.when({ ctx, store }) : true;
    };

    // No selection: context-sensitive edits/matrix/toggle are disabled.
    store.setSelection(null);
    expect(checkWhen('json.edit.toggleBoolean')).toBe(false);
    expect(checkWhen('json.matrix.increaseCols')).toBe(false);
    expect(checkWhen('json.matrix.decreaseCols')).toBe(false);
    expect(checkWhen('json.edit.restructRows')).toBe(false);
    expect(checkWhen('json.edit.extract')).toBe(false);
    expect(checkWhen('json.edit.delete')).toBe(false);
    expect(checkWhen('json.history.undo')).toBe(false);
    expect(checkWhen('json.history.redo')).toBe(false);

    // String node inside object: toggleBoolean, matrix, and extract are NOT applicable.
    store.setSelection(nodeSel(titleVal));
    expect(checkWhen('json.edit.toggleBoolean')).toBe(false);
    expect(checkWhen('json.matrix.increaseCols')).toBe(false);
    expect(checkWhen('json.edit.extract')).toBe(false);
    expect(checkWhen('json.edit.delete')).toBe(true);
    expect(checkWhen('json.clipboard.copyJsonPath')).toBe(true);

    // Boolean value (and its key): toggleBoolean IS applicable.
    store.setSelection(nodeSel(activeVal));
    expect(checkWhen('json.edit.toggleBoolean')).toBe(true);
    store.setSelection(nodeSel(activeKey));
    expect(checkWhen('json.edit.toggleBoolean')).toBe(true);

    // Nested object: extract IS applicable, matrix is NOT.
    store.setSelection(nodeSel(nestedVal));
    expect(checkWhen('json.edit.extract')).toBe(true);
    expect(checkWhen('json.matrix.increaseCols')).toBe(false);

    // Root object: cannot extract or delete root.
    store.setSelection(nodeSel(root));
    expect(checkWhen('json.edit.extract')).toBe(false);
    expect(checkWhen('json.edit.delete')).toBe(false);

    // Array and element inside array: matrix column commands ARE applicable.
    store.setSelection(nodeSel(matrixVal));
    expect(checkWhen('json.matrix.increaseCols')).toBe(true);
    expect(checkWhen('json.matrix.decreaseCols')).toBe(true);
    expect(checkWhen('json.edit.restructRows')).toBe(true);
    expect(checkWhen('json.edit.extract')).toBe(true);

    store.setSelection(nodeSel(matrixElem0));
    expect(checkWhen('json.matrix.increaseCols')).toBe(true);
    expect(checkWhen('json.edit.extract')).toBe(false);
  });
});
