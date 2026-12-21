import { describe, expect, it } from 'vitest';
import {
  DocReader,
  DocStore,
  FLAG_HAS_TRIVIA,
  FLAG_IS_KEY,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  cloneTriviaEntry,
  normalizeTriviaEntry,
  triviaEntriesEqual,
  updateTriviaSlot,
  type NodeId,
  type TriviaEntry,
} from '@typetree/core';
import {
  compactDocument,
  hydrateDocReader,
  serializeDocSnapshot,
} from '@typetree/worker-engine';

function buildTree(
  triviaFor?: (ids: {
    readonly rootId: NodeId;
    readonly firstId: NodeId;
    readonly secondId: NodeId;
  }) => ReadonlyMap<NodeId, TriviaEntry> | undefined,
): {
  readonly store: DocStore;
  readonly rootId: NodeId;
  readonly firstId: NodeId;
  readonly secondId: NodeId;
} {
  const keys = new KeyInternTable();
  const builder = new TapeBuilder(8);
  const rootId = builder.addContainer(NodeKind.Sequence, 0, 4);
  const firstId = builder.addScalar(ScalarSubKind.Number, 1, 2);
  const secondId = builder.addScalar(ScalarSubKind.Number, 3, 4);
  builder.appendChild(rootId, firstId);
  builder.appendChild(rootId, secondId);
  const finished = builder.finish(rootId);
  const initialTrivia = triviaFor?.({ rootId, firstId, secondId });
  const store = new DocStore({
    tape: finished.tape,
    rootId,
    sourceBytes: new TextEncoder().encode('[1,2]'),
    keys,
    initialTrivia,
  });
  return { store, rootId, firstId, secondId };
}

describe('trivia slot helpers', () => {
  it('normalizes, clones, updates, and compares dangling trivia slots', () => {
    expect(normalizeTriviaEntry(undefined)).toBeUndefined();
    expect(normalizeTriviaEntry({})).toBeUndefined();
    expect(
      normalizeTriviaEntry({ leading: '', trailing: '', dangling: '' }),
    ).toBeUndefined();
    expect(
      normalizeTriviaEntry({
        leading: '// lead',
        trailing: '',
        dangling: '// tail',
      }),
    ).toEqual({ leading: '// lead', dangling: '// tail' });

    const original: TriviaEntry = {
      leading: '// lead',
      trailing: '// trail',
      dangling: '// inside',
    };
    const cloned = cloneTriviaEntry(original);
    expect(cloned).toEqual(original);
    expect(cloned).not.toBe(original);
    expect(cloned.dangling).toBe('// inside');

    expect(updateTriviaSlot(undefined, 'dangling', '// todo')).toEqual({
      dangling: '// todo',
    });
    expect(
      updateTriviaSlot({ leading: '// lead' }, 'trailing', '// trail'),
    ).toEqual({ leading: '// lead', trailing: '// trail' });
    expect(
      updateTriviaSlot(
        { leading: '// lead', dangling: '// todo' },
        'dangling',
        undefined,
      ),
    ).toEqual({ leading: '// lead' });
    expect(updateTriviaSlot({ leading: '// lead' }, 'leading', '')).toBeUndefined();

    expect(triviaEntriesEqual(undefined, {})).toBe(true);
    expect(
      triviaEntriesEqual(
        { leading: '// a', dangling: '// d' },
        { leading: '// a', dangling: '// d' },
      ),
    ).toBe(true);
    expect(
      triviaEntriesEqual(
        { leading: '// a' },
        { leading: '// a', dangling: '// d' },
      ),
    ).toBe(false);
  });
});

describe('TapeBuilder.addFlags', () => {
  it('ORs flags without corrupting kind, subKind, or typeExt', () => {
    const keys = new KeyInternTable();
    const builder = new TapeBuilder(4);
    const id = builder.addScalar(
      ScalarSubKind.String,
      0,
      2,
      FLAG_IS_KEY,
      7,
    );
    builder.addFlags(id, FLAG_HAS_TRIVIA);
    builder.addFlags(id, FLAG_HAS_TRIVIA);
    const finished = builder.finish(id);
    const reader = new DocReader({
      tape: finished.tape,
      rootId: id,
      keys,
    });
    expect(reader.kind(id)).toBe(NodeKind.Scalar);
    expect(reader.subKind(id)).toBe(ScalarSubKind.String);
    expect(reader.typeExt(id)).toBe(7);
    expect(reader.flags(id) & FLAG_IS_KEY).not.toBe(0);
    expect(reader.flags(id) & FLAG_HAS_TRIVIA).not.toBe(0);
  });
});

describe('trivia clearing, patching, and undo invariants', () => {
  it('does not resurrect a cleared base comment on subsequent scalar or children edits', () => {
    const { store, rootId, firstId } = buildTree(({ rootId, firstId }) =>
      new Map<NodeId, TriviaEntry>([
        [rootId, { leading: '// root base' }],
        [firstId, { leading: '// first base', dangling: '// first dangle' }],
      ]),
    );
    const reader = store.reader;

    store.dispatch({
      label: 'clear root and first trivia',
      steps: [
        { type: 'SetTrivia', nodeId: rootId, trivia: undefined },
        { type: 'SetTrivia', nodeId: firstId, trivia: undefined },
      ],
    });
    expect(reader.triviaOf(rootId)).toBeUndefined();
    expect(reader.triviaOf(firstId)).toBeUndefined();

    store.dispatch({
      label: 'edit scalar',
      steps: [
        { type: 'SetScalar', nodeId: firstId, value: '10' },
        { type: 'SetScalar', nodeId: firstId, value: '11' },
      ],
    });
    expect(reader.triviaOf(firstId)).toBeUndefined();

    store.dispatch({
      label: 'splice root',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 2,
          deleteCount: 0,
          insert: [
            {
              id: store.allocId(),
              kind: NodeKind.Scalar,
              subKind: ScalarSubKind.Number,
              flags: 0,
              typeExt: 0,
              raw: '3',
              spanStart: 0,
              spanEnd: 0,
              children: [],
            },
          ],
        },
      ],
    });
    expect(reader.triviaOf(rootId)).toBeUndefined();
    expect(reader.triviaOf(firstId)).toBeUndefined();
  });

  it('does not resurrect a cleared base comment after delete and undo', () => {
    const { store, rootId, firstId } = buildTree(({ firstId }) =>
      new Map<NodeId, TriviaEntry>([[firstId, { leading: '// first base' }]]),
    );
    const reader = store.reader;
    store.dispatch({
      label: 'clear first comment',
      steps: [{ type: 'SetTrivia', nodeId: firstId, trivia: undefined }],
    });
    expect(reader.triviaOf(firstId)).toBeUndefined();

    store.dispatch({
      label: 'delete first',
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
    expect(reader.exists(firstId)).toBe(false);
    expect(reader.triviaOf(firstId)).toBeUndefined();

    expect(store.history.undo()).toBe(true);
    expect(reader.exists(firstId)).toBe(true);
    expect(reader.triviaOf(firstId)).toBeUndefined();

    expect(store.history.redo()).toBe(true);
    expect(reader.triviaOf(firstId)).toBeUndefined();
    expect(store.history.undo()).toBe(true);
    expect(reader.triviaOf(firstId)).toBeUndefined();
  });

  it('restores hasTriviaOverride(id) === false on undo of a comment edit', () => {
    const baseTrivia = { leading: '// base lead', trailing: '// base trail' };
    const { store, firstId } = buildTree(({ firstId }) =>
      new Map<NodeId, TriviaEntry>([[firstId, baseTrivia]]),
    );
    const reader = store.reader;
    expect(reader.hasTriviaOverride(firstId)).toBe(false);
    expect(reader.triviaOf(firstId)).toEqual(baseTrivia);

    store.dispatch({
      label: 'edit comment',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: firstId,
          trivia: { leading: '// edited' },
        },
      ],
    });
    expect(reader.hasTriviaOverride(firstId)).toBe(true);
    expect(reader.triviaOf(firstId)).toEqual({ leading: '// edited' });
    expect(reader.flags(firstId) & FLAG_HAS_TRIVIA).not.toBe(0);

    expect(store.history.undo()).toBe(true);
    expect(reader.hasTriviaOverride(firstId)).toBe(false);
    expect(reader.triviaOf(firstId)).toEqual(baseTrivia);
    expect(reader.flags(firstId) & FLAG_HAS_TRIVIA).toBe(0);

    expect(store.history.redo()).toBe(true);
    expect(reader.hasTriviaOverride(firstId)).toBe(true);
    expect(reader.triviaOf(firstId)).toEqual({ leading: '// edited' });
    expect(reader.flags(firstId) & FLAG_HAS_TRIVIA).not.toBe(0);
  });

  it('returns undefined from triviaOf for deleted/compacted nodes', () => {
    const { store, rootId, firstId } = buildTree(({ rootId, firstId }) =>
      new Map<NodeId, TriviaEntry>([
        [firstId, { leading: '// first base' }],
        [rootId, { dangling: '// root dangle' }],
      ]),
    );
    const reader = store.reader;
    store.dispatch({
      label: 'delete first',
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
    expect(reader.triviaOf(firstId)).toBeUndefined();

    const compacted = compactDocument(reader);
    store.applyCompaction(store.rev, compacted.tape, compacted.idToSlot);
    expect(store.reader.exists(firstId)).toBe(false);
    expect(store.reader.triviaOf(firstId)).toBeUndefined();
    expect(store.reader.triviaOf(rootId)).toEqual({ dangling: '// root dangle' });
  });
});

describe('reader trivia inspection API', () => {
  it('tracks hasAnyTrivia, override kinds, triviaEntries, and FLAG_HAS_TRIVIA', () => {
    const { store, rootId, firstId, secondId } = buildTree(({ firstId }) =>
      new Map<NodeId, TriviaEntry>([
        [firstId, { leading: '// base lead', trailing: '// base trail' }],
      ]),
    );
    const reader = store.reader;
    expect(reader.hasAnyTrivia).toBe(true);
    expect(reader.baseTrivia?.get(firstId)).toEqual({
      leading: '// base lead',
      trailing: '// base trail',
    });
    expect(reader.hasBaseTrivia(firstId)).toBe(true);
    expect(reader.hasBaseTrivia(secondId)).toBe(false);
    expect(reader.hasTrivia(firstId)).toBe(true);
    expect(reader.hasTrivia(secondId)).toBe(false);
    expect(reader.hasOuterTriviaOverride(firstId)).toBe(false);
    expect(reader.hasDanglingTriviaOverride(firstId)).toBe(false);

    // Override only dangling: outer stays equal to base.
    store.dispatch({
      label: 'set dangling only',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: firstId,
          trivia: {
            leading: '// base lead',
            trailing: '// base trail',
            dangling: '// inside',
          },
        },
      ],
    });
    expect(reader.hasTriviaOverride(firstId)).toBe(true);
    expect(reader.hasOuterTriviaOverride(firstId)).toBe(false);
    expect(reader.hasDanglingTriviaOverride(firstId)).toBe(true);
    expect(reader.flags(firstId) & FLAG_HAS_TRIVIA).not.toBe(0);

    // Edit outer leading: outer override becomes true too.
    store.dispatch({
      label: 'edit outer leading',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: firstId,
          trivia: {
            leading: '// new lead',
            trailing: '// base trail',
            dangling: '// inside',
          },
        },
      ],
    });
    expect(reader.hasOuterTriviaOverride(firstId)).toBe(true);
    expect(reader.hasDanglingTriviaOverride(firstId)).toBe(true);

    // Add trivia to second node.
    store.dispatch({
      label: 'set second dangling',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: secondId,
          trivia: { dangling: '// second dangle' },
        },
      ],
    });
    const entries = Array.from(reader.triviaEntries());
    expect(entries.map(([id]) => id).sort((a, b) => a - b)).toEqual(
      [firstId, secondId].sort((a, b) => a - b),
    );
    expect(new Map(entries).get(secondId)).toEqual({
      dangling: '// second dangle',
    });

    // Delete second node: triviaEntries must skip deleted nodes.
    store.dispatch({
      label: 'delete second',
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
    expect(reader.exists(secondId)).toBe(false);
    expect(Array.from(reader.triviaEntries()).map(([id]) => id)).toEqual([
      firstId,
    ]);
  });

  it('reports hasAnyTrivia from overlay trivia patches even without base trivia', () => {
    const { store, firstId } = buildTree();
    const reader = store.reader;
    expect(reader.hasAnyTrivia).toBe(false);
    store.dispatch({
      label: 'add trivia',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: firstId,
          trivia: { leading: '// added' },
        },
      ],
    });
    expect(reader.hasAnyTrivia).toBe(true);
    expect(store.reader.overlay.triviaPatchCount).toBe(1);
    store.dispatch({
      label: 'clear trivia',
      steps: [{ type: 'SetTrivia', nodeId: firstId, trivia: undefined }],
    });
    expect(store.reader.overlay.triviaPatchCount).toBe(1);
    expect(store.reader.triviaOf(firstId)).toBeUndefined();
  });
});

describe('WorkerEngine snapshot baseTrivia protocol', () => {
  it('serializes and hydrates baseTrivia entries including dangling', () => {
    const { store, firstId, secondId } = buildTree(
      ({ firstId }) =>
        new Map<NodeId, TriviaEntry>([
          [firstId, { leading: '// lead', trailing: '// trail', dangling: '// dangle' }],
        ]),
    );
    const reader = store.reader;
    const { snapshot } = serializeDocSnapshot(reader, true);
    expect(snapshot.baseTrivia).toBeDefined();
    expect(snapshot.baseTrivia).toHaveLength(1);
    expect(snapshot.baseTrivia![0]![0]).toBe(firstId);
    expect(snapshot.baseTrivia![0]![1]).toEqual({
      leading: '// lead',
      trailing: '// trail',
      dangling: '// dangle',
    });

    const hydrated = hydrateDocReader(snapshot);
    expect(hydrated.baseTrivia?.size).toBe(1);
    expect(hydrated.hasAnyTrivia).toBe(true);
    expect(hydrated.triviaOf(firstId)).toEqual({
      leading: '// lead',
      trailing: '// trail',
      dangling: '// dangle',
    });
    expect(hydrated.triviaOf(secondId)).toBeUndefined();
    expect(hydrated.hasBaseTrivia(firstId)).toBe(true);
    expect(hydrated.hasBaseTrivia(NONE_ID)).toBe(false);
  });
});
