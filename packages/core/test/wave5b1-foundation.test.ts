import { describe, expect, it } from 'vitest';
import {
  DocStore,
  FLAG_HAS_TRIVIA,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  sanitizeSelectionForReader,
  selectionEquals,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';

function buildSimpleTree(): {
  store: DocStore;
  rootId: NodeId;
  firstId: NodeId;
  secondId: NodeId;
} {
  const keys = new KeyInternTable();
  const builder = new TapeBuilder(8);
  const rootId = builder.addContainer(NodeKind.Sequence, 0, 0);
  const firstId = builder.addScalar(ScalarSubKind.String, 0, 0);
  const secondId = builder.addScalar(ScalarSubKind.String, 0, 0);
  builder.appendChild(rootId, firstId);
  builder.appendChild(rootId, secondId);
  const finished = builder.finish(rootId);
  const store = new DocStore({
    tape: finished.tape,
    rootId,
    keys,
  });
  return { store, rootId, firstId, secondId };
}

function singleNode(id: NodeId): SemanticSelection {
  return { type: 'nodes', anchorId: id, focusId: id, nodeIds: [id] };
}

describe('SetTriviaStep through dispatch, undo, and redo', () => {
  it('restores trivia and flags across undo/redo for scalars and containers', () => {
    const { store, rootId, firstId } = buildSimpleTree();
    const scalarTrivia = { leading: '// scalar lead\n', trailing: ' // scalar trail' };
    const rootTrivia = { leading: '/* root lead */\n', trailing: '\n/* root trail */' };

    store.dispatch({
      label: 'set trivia',
      steps: [
        { type: 'SetTrivia', nodeId: firstId, trivia: scalarTrivia },
        { type: 'SetTrivia', nodeId: rootId, trivia: rootTrivia },
      ],
    });

    expect(store.reader.triviaOf(firstId)).toEqual(scalarTrivia);
    expect(store.reader.triviaOf(rootId)).toEqual(rootTrivia);
    expect(store.reader.flags(firstId) & FLAG_HAS_TRIVIA).not.toBe(0);
    expect(store.reader.flags(rootId) & FLAG_HAS_TRIVIA).not.toBe(0);

    expect(store.history.undo()).toBe(true);
    expect(store.reader.triviaOf(firstId)).toBeUndefined();
    expect(store.reader.triviaOf(rootId)).toBeUndefined();
    expect(store.reader.flags(firstId) & FLAG_HAS_TRIVIA).toBe(0);
    expect(store.reader.flags(rootId) & FLAG_HAS_TRIVIA).toBe(0);

    expect(store.history.redo()).toBe(true);
    expect(store.reader.triviaOf(firstId)).toEqual(scalarTrivia);
    expect(store.reader.triviaOf(rootId)).toEqual(rootTrivia);
    expect(store.reader.flags(firstId) & FLAG_HAS_TRIVIA).not.toBe(0);
    expect(store.reader.flags(rootId) & FLAG_HAS_TRIVIA).not.toBe(0);
  });
});

describe('sanitizeSelectionForReader and history restoration', () => {
  it('never restores dangling deleted node ids after redo', () => {
    const { store, rootId, secondId } = buildSimpleTree();
    store.setSelection(singleNode(secondId));

    store.dispatch({
      label: 'delete selected node',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 1,
          deleteCount: 1,
          insert: [],
        },
      ],
    });

    expect(store.history.undo()).toBe(true);
    expect(store.reader.exists(secondId)).toBe(true);
    expect(selectionEquals(store.selection(), singleNode(secondId))).toBe(true);

    expect(store.history.redo()).toBe(true);
    expect(store.reader.exists(secondId)).toBe(false);
    expect(selectionEquals(store.selection(), singleNode(rootId))).toBe(true);
    const restored = store.selection();
    expect(restored?.type).toBe('nodes');
    if (restored?.type === 'nodes') {
      expect(restored.nodeIds.every((id) => store.reader.exists(id))).toBe(true);
    }
  });

  it('filters deleted nodes, repairs anchor/focus, and falls back up the tree', () => {
    const { store, rootId, firstId, secondId } = buildSimpleTree();

    store.dispatch({
      label: 'delete first node',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
    });

    const mixed: SemanticSelection = {
      type: 'nodes',
      anchorId: firstId,
      focusId: secondId,
      nodeIds: [firstId, secondId],
    };
    expect(sanitizeSelectionForReader(store.reader, mixed)).toEqual(
      singleNode(secondId),
    );

    const allDeleted: SemanticSelection = {
      type: 'nodes',
      anchorId: firstId,
      focusId: firstId,
      nodeIds: [firstId],
    };
    expect(sanitizeSelectionForReader(store.reader, allDeleted)).toEqual(
      singleNode(rootId),
    );
    expect(sanitizeSelectionForReader(store.reader, null)).toBeNull();
  });

  it('clamps slot selections and falls back when a parent is deleted', () => {
    const { store, rootId, firstId } = buildSimpleTree();
    const slot: SemanticSelection = {
      type: 'slot',
      parentId: rootId,
      index: 99,
      fieldKey: 'items',
    };
    expect(sanitizeSelectionForReader(store.reader, slot)).toEqual({
      type: 'slot',
      parentId: rootId,
      index: 2,
      fieldKey: 'items',
    });

    store.dispatch({
      label: 'delete parent',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
    });
    expect(
      sanitizeSelectionForReader(store.reader, {
        type: 'slot',
        parentId: firstId,
        index: 0,
      }),
    ).toEqual(singleNode(rootId));
  });

  it('sanitizes cell selections for missing rows, cells, and containers', () => {
    const keys = new KeyInternTable();
    const builder = new TapeBuilder(32);
    const root = builder.addContainer(NodeKind.Sequence, 0, 0);
    const table = builder.addContainer(NodeKind.Sequence, 0, 0);
    builder.appendChild(root, table);
    const row0 = builder.addContainer(NodeKind.Mapping, 0, 0);
    const row1 = builder.addContainer(NodeKind.Mapping, 0, 0);
    builder.appendChild(table, row0);
    builder.appendChild(table, row1);
    const key0 = builder.addKey(keys.intern('name'), 0, 0);
    const val0 = builder.addScalar(ScalarSubKind.String, 0, 0);
    builder.appendChild(row0, key0);
    builder.appendChild(row0, val0);
    const key1 = builder.addKey(keys.intern('name'), 0, 0);
    const val1 = builder.addScalar(ScalarSubKind.String, 0, 0);
    builder.appendChild(row1, key1);
    builder.appendChild(row1, val1);
    const finished = builder.finish(root);
    const store = new DocStore({
      tape: finished.tape,
      rootId: root,
      keys,
    });

    const selection: SemanticSelection = {
      type: 'cells',
      containerId: table,
      anchor: { rowId: row0, colKey: 'name', cellNodeId: val0 },
      focus: { rowId: row1, colKey: 'name', cellNodeId: val1 },
    };

    const cleaned = sanitizeSelectionForReader(store.reader, selection);
    expect(cleaned).toEqual(selection);

    // Delete val0, keeping both rows: drop only the dangling cellNodeId.
    store.dispatch({
      label: 'delete cell',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: row0,
          index: 1,
          deleteCount: 1,
          insert: [],
        },
      ],
    });
    expect(sanitizeSelectionForReader(store.reader, selection)).toEqual({
      type: 'cells',
      containerId: table,
      anchor: { rowId: row0, colKey: 'name' },
      focus: { rowId: row1, colKey: 'name', cellNodeId: val1 },
    });

    // Delete row1: collapse onto the surviving row0.
    store.dispatch({
      label: 'delete row1',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: table,
          index: 1,
          deleteCount: 1,
          insert: [],
        },
      ],
    });
    expect(sanitizeSelectionForReader(store.reader, selection)).toEqual({
      type: 'cells',
      containerId: table,
      anchor: { rowId: row0, colKey: 'name' },
      focus: { rowId: row0, colKey: 'name' },
    });

    // Delete row0 too: neither row survives, fall back to the container node.
    store.dispatch({
      label: 'delete row0',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: table,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
    });
    expect(sanitizeSelectionForReader(store.reader, selection)).toEqual(
      singleNode(table),
    );

    // Delete the container from the root: fall back to the root node.
    store.dispatch({
      label: 'delete table',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: root,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
    });
    expect(sanitizeSelectionForReader(store.reader, selection)).toEqual(
      singleNode(root),
    );
  });

  it('clamps text offsets and falls back when the text node is deleted', () => {
    const keys = new KeyInternTable();
    const builder = new TapeBuilder(4);
    const rootId = builder.addScalar(ScalarSubKind.String, 0, 6);
    builder.setSpan(rootId, 0, 6);
    const finished = builder.finish(rootId);
    const store = new DocStore({
      tape: finished.tape,
      rootId,
      sourceBytes: new TextEncoder().encode('"text"'),
      keys,
    });
    expect(
      sanitizeSelectionForReader(store.reader, {
        type: 'text',
        nodeId: rootId,
        anchorOffset: -3,
        focusOffset: 99,
      }),
    ).toEqual({
      type: 'text',
      nodeId: rootId,
      anchorOffset: 0,
      focusOffset: 6,
    });
    expect(
      sanitizeSelectionForReader(store.reader, {
        type: 'text',
        nodeId: NONE_ID,
        anchorOffset: 0,
        focusOffset: 0,
      }),
    ).toEqual(singleNode(rootId));
  });
});
