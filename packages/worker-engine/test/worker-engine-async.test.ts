import { describe, expect, it } from 'vitest';
import {
  DocReader,
  DocStore,
  FLAG_AUX_RAW,
  FLAG_IS_KEY,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  getTapeNodeCount,
  type DocChangeEvent,
  type NodeId,
  type SerializedSubtree,
  type Transaction,
} from '@typetree/core';
import {
  WorkerEngine,
  attachWorkerMessageHandler,
  compactDocument,
  createBackgroundCompactor,
  createWorkerRequestRouter,
  hydrateDocReader,
  patchDocumentBytes,
  serializeDocSnapshot,
  type BackgroundCompactor,
  type DirtySubtreePrinter,
  type DocStep,
  type WorkerLike,
  type WorkerMessageEvent,
  type WorkerMessageListener,
  type WorkerRequest,
  type WorkerResponse,
  type WorkerScopeLike,
} from '@typetree/worker-engine';

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder();

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  assert(
    actual.byteLength === expected.byteLength,
    `byte length mismatch: ${actual.byteLength} !== ${expected.byteLength}`,
  );
  const actualText = sharedDecoder.decode(actual);
  const expectedText = sharedDecoder.decode(expected);
  assert(
    actualText === expectedText,
    `byte mismatch:\n${actualText}\n!==\n${expectedText}`,
  );
}

interface AsyncWorkerHarness {
  readonly worker: WorkerLike;
  readonly state: {
    terminated: boolean;
    readonly requests: WorkerRequest[];
    readonly scopeListenerCount: number;
    readonly mainListenerCount: number;
  };
}

/**
 * Async MessageChannel-like adapter. Both directions transfer/clone payloads
 * through `structuredClone` and deliver via timers so compaction races with
 * main-thread edits realistically.
 */
function createAsyncWorkerEndpoint(options?: {
  readonly delayMs?: number;
  readonly printer?: DirtySubtreePrinter;
}): AsyncWorkerHarness {
  const delayMs = options?.delayMs ?? 0;
  const mainListeners = new Set<WorkerMessageListener>();
  const scopeListeners = new Set<(event: { readonly data: unknown }) => void>();
  const requests: WorkerRequest[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let terminated = false;
  let disposeHandler: (() => void) | null = null;

  const schedule = (callback: () => void): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (terminated) return;
      callback();
    }, delayMs);
    timers.add(timer);
  };

  const scope: WorkerScopeLike = {
    addEventListener(type, listener) {
      if (type === 'message') scopeListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') scopeListeners.delete(listener);
    },
    postMessage(message, transfer) {
      const cloned = structuredClone(message, {
        transfer: transfer ?? [],
      });
      schedule(() => {
        for (const listener of Array.from(mainListeners)) {
          const event: WorkerMessageEvent = { data: cloned };
          listener(event);
        }
      });
    },
  };

  disposeHandler = attachWorkerMessageHandler(scope, options?.printer);

  const worker: WorkerLike = {
    postMessage(message, transfer) {
      if (terminated) throw new Error('worker terminated');
      const request = message as WorkerRequest;
      requests.push(request);
      const cloned = structuredClone(message, {
        transfer: transfer ?? [],
      });
      schedule(() => {
        for (const listener of Array.from(scopeListeners)) {
          listener({ data: cloned });
        }
      });
    },
    addEventListener(type, listener) {
      if (type === 'message') mainListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') mainListeners.delete(listener);
    },
    terminate() {
      if (terminated) return;
      terminated = true;
      disposeHandler?.();
      disposeHandler = null;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      mainListeners.clear();
    },
  };

  return {
    worker,
    state: {
      get terminated() {
        return terminated;
      },
      requests,
      get scopeListenerCount() {
        return scopeListeners.size;
      },
      get mainListenerCount() {
        return mainListeners.size;
      },
    },
  };
}

interface FuzzFixture {
  readonly source: string;
  readonly sourceBytes: Uint8Array;
  readonly keys: KeyInternTable;
  readonly tape: Uint32Array;
  readonly rootId: NodeId;
  readonly nodeCount: number;
  readonly nodes: {
    readonly titleValue: NodeId;
    readonly countValue: NodeId;
    readonly nestedMapping: NodeId;
    readonly alphaValue: NodeId;
    readonly betaValue: NodeId;
    readonly innerSequence: NodeId;
    readonly innerValues: readonly NodeId[];
    readonly itemsSequence: NodeId;
    readonly itemValues: readonly NodeId[];
    readonly matrixSequence: NodeId;
    readonly matrixRows: readonly NodeId[];
    readonly emptySequence: NodeId;
  };
}

function buildFuzzFixture(): FuzzFixture {
  const keys = new KeyInternTable();
  const builder = new TapeBuilder(256);
  const parts: string[] = [];
  let offset = 0;

  const emit = (text: string): readonly [number, number] => {
    const start = offset;
    parts.push(text);
    offset += text.length;
    return [start, offset] as const;
  };

  const openContainer = (
    parentId: NodeId | null,
    kind: typeof NodeKind.Mapping | typeof NodeKind.Sequence,
    open: string,
  ): { readonly id: NodeId; readonly start: number } => {
    const [start, end] = emit(open);
    assert(start === end - 1, 'open char must be one char');
    const id = builder.addContainer(kind, start, 0);
    if (parentId !== null) builder.appendChild(parentId, id);
    return { id, start };
  };

  const closeContainer = (
    container: { readonly id: NodeId; readonly start: number },
    close: string,
  ): NodeId => {
    const [, end] = emit(close);
    builder.setSpan(container.id, container.start, end);
    return container.id;
  };

  const addKey = (parentId: NodeId, key: string): NodeId => {
    const raw = JSON.stringify(key);
    const [start, end] = emit(raw);
    const id = builder.addKey(keys.intern(key), start, end);
    builder.appendChild(parentId, id);
    return id;
  };

  const addScalar = (
    parentId: NodeId,
    raw: string,
    subKind: ScalarSubKind,
  ): NodeId => {
    const [start, end] = emit(raw);
    const id = builder.addScalar(subKind, start, end);
    builder.appendChild(parentId, id);
    return id;
  };

  const root = openContainer(null, NodeKind.Mapping, '{');

  addKey(root.id, 'title');
  emit(':');
  const titleValue = addScalar(
    root.id,
    JSON.stringify('seed-title'),
    ScalarSubKind.String,
  );
  emit(',');

  addKey(root.id, 'count');
  emit(':');
  const countValue = addScalar(root.id, '42', ScalarSubKind.Number);
  emit(',');

  addKey(root.id, 'nested');
  emit(':');
  const nested = openContainer(root.id, NodeKind.Mapping, '{');
  addKey(nested.id, 'alpha');
  emit(':');
  const alphaValue = addScalar(
    nested.id,
    JSON.stringify('alpha-0'),
    ScalarSubKind.String,
  );
  emit(',');
  addKey(nested.id, 'beta');
  emit(':');
  const betaValue = addScalar(nested.id, '7', ScalarSubKind.Number);
  emit(',');
  addKey(nested.id, 'inner');
  emit(':');
  const inner = openContainer(nested.id, NodeKind.Sequence, '[');
  const innerValues: NodeId[] = [];
  const innerRaws = [
    ['"x"', ScalarSubKind.String],
    ['"y"', ScalarSubKind.String],
    ['3', ScalarSubKind.Number],
  ] as const;
  for (let i = 0; i < innerRaws.length; i++) {
    if (i > 0) emit(',');
    const entry = innerRaws[i]!;
    innerValues.push(addScalar(inner.id, entry[0], entry[1]));
  }
  closeContainer(inner, ']');
  closeContainer(nested, '}');
  emit(',');

  addKey(root.id, 'items');
  emit(':');
  const items = openContainer(root.id, NodeKind.Sequence, '[');
  const itemValues: NodeId[] = [];
  for (let i = 0; i < 16; i++) {
    if (i > 0) emit(',');
    if (i % 3 === 0) {
      itemValues.push(
        addScalar(items.id, JSON.stringify(`item-${i}`), ScalarSubKind.String),
      );
    } else {
      itemValues.push(
        addScalar(items.id, String(i * 10 + 1), ScalarSubKind.Number),
      );
    }
  }
  closeContainer(items, ']');
  emit(',');

  addKey(root.id, 'matrix');
  emit(':');
  const matrix = openContainer(root.id, NodeKind.Sequence, '[');
  const matrixRows: NodeId[] = [];
  for (let row = 0; row < 3; row++) {
    if (row > 0) emit(',');
    const rowNode = openContainer(matrix.id, NodeKind.Sequence, '[');
    for (let col = 0; col <= row + 1; col++) {
      if (col > 0) emit(',');
      addScalar(rowNode.id, String(row * 10 + col), ScalarSubKind.Number);
    }
    matrixRows.push(closeContainer(rowNode, ']'));
  }
  closeContainer(matrix, ']');
  emit(',');

  addKey(root.id, 'empty');
  emit(':');
  const empty = openContainer(root.id, NodeKind.Sequence, '[');
  closeContainer(empty, ']');

  closeContainer(root, '}');

  const source = parts.join('');
  const sourceBytes = sharedEncoder.encode(source);
  const finished = builder.finish(root.id);
  assert(
    sourceBytes.byteLength === source.length,
    'fixture source must be ASCII',
  );
  return {
    source,
    sourceBytes,
    keys,
    tape: finished.tape,
    rootId: root.id,
    nodeCount: finished.nodeCount,
    nodes: {
      titleValue,
      countValue,
      nestedMapping: nested.id,
      alphaValue,
      betaValue,
      innerSequence: inner.id,
      innerValues,
      itemsSequence: items.id,
      itemValues,
      matrixSequence: matrix.id,
      matrixRows,
      emptySequence: empty.id,
    },
  };
}

function createStorePair(fixture: FuzzFixture): {
  target: DocStore;
  shadow: DocStore;
} {
  const create = (): DocStore =>
    new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: KeyInternTable.fromArray(fixture.keys.toArray()),
    });
  return { target: create(), shadow: create() };
}

function collectLiveNodes(store: DocStore): {
  readonly scalars: NodeId[];
  readonly sequences: NodeId[];
} {
  const scalars: NodeId[] = [];
  const sequences: NodeId[] = [];
  const reader = store.reader;
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) {
    return { scalars, sequences };
  }
  const stack: NodeId[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (!reader.exists(id)) continue;
    const kind = reader.kind(id);
    if (
      kind === NodeKind.Scalar &&
      (reader.flags(id) & FLAG_IS_KEY) === 0
    ) {
      scalars.push(id);
    }
    if (
      kind === NodeKind.Sequence ||
      kind === NodeKind.Mapping ||
      kind === NodeKind.Construct
    ) {
      if (kind === NodeKind.Sequence) sequences.push(id);
    }
    const children: NodeId[] = [];
    for (const child of reader.childrenOf(id)) {
      if (reader.exists(child)) children.push(child);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]!);
    }
  }
  return { scalars, sequences };
}

function assertStoresEquivalent(
  actual: DocStore,
  expected: DocStore,
  maxNodeId: number,
  context: string,
): void {
  assert(
    actual.rev === expected.rev,
    `${context}: rev mismatch ${actual.rev} !== ${expected.rev}`,
  );
  const a = actual.reader;
  const e = expected.reader;
  assert(
    a.rootId === e.rootId,
    `${context}: rootId mismatch ${a.rootId} !== ${e.rootId}`,
  );
  for (let id = 0; id <= maxNodeId; id++) {
    const aExists = a.exists(id);
    const eExists = e.exists(id);
    assert(
      aExists === eExists,
      `${context}: exists mismatch at ${id}: ${aExists} !== ${eExists}`,
    );
    if (!aExists) continue;
    assert(
      a.kind(id) === e.kind(id),
      `${context}: kind mismatch at ${id}`,
    );
    assert(
      a.subKind(id) === e.subKind(id),
      `${context}: subKind mismatch at ${id}`,
    );
    assert(
      a.rawText(id) === e.rawText(id),
      `${context}: rawText mismatch at ${id}: ${JSON.stringify(
        a.rawText(id),
      )} !== ${JSON.stringify(e.rawText(id))}`,
    );
    assert(
      a.spanStart(id) === e.spanStart(id) &&
        a.spanEnd(id) === e.spanEnd(id),
      `${context}: span mismatch at ${id}`,
    );
    assert(
      a.parent(id) === e.parent(id),
      `${context}: parent mismatch at ${id}: ${a.parent(id)} !== ${e.parent(
        id,
      )}`,
    );
    const aCount = a.childCount(id);
    const eCount = e.childCount(id);
    assert(
      aCount === eCount,
      `${context}: childCount mismatch at ${id}: ${aCount} !== ${eCount}`,
    );
    const aChildren: NodeId[] = [];
    for (const child of a.childrenOf(id)) aChildren.push(child);
    const eChildren: NodeId[] = [];
    for (const child of e.childrenOf(id)) eChildren.push(child);
    assert(
      aChildren.length === eChildren.length,
      `${context}: children length mismatch at ${id}`,
    );
    for (let i = 0; i < aChildren.length; i++) {
      assert(
        aChildren[i] === eChildren[i],
        `${context}: child mismatch at ${id}[${i}]: ${aChildren[i]} !== ${eChildren[i]}`,
      );
    }
    assert(
      a.keyOf(id) === e.keyOf(id),
      `${context}: key mismatch at ${id}: ${a.keyOf(id)} !== ${e.keyOf(id)}`,
    );
    assert(
      a.isDirty(id) === e.isDirty(id),
      `${context}: isDirty mismatch at ${id}`,
    );
    assert(
      a.isStructureDirty(id) === e.isStructureDirty(id),
      `${context}: isStructureDirty mismatch at ${id}`,
    );
    assert(
      JSON.stringify(a.attrsOf(id)) === JSON.stringify(e.attrsOf(id)),
      `${context}: attrs mismatch at ${id}`,
    );
    assert(
      JSON.stringify(a.triviaOf(id)) === JSON.stringify(e.triviaOf(id)),
      `${context}: trivia mismatch at ${id}`,
    );
  }
  expectBytesEqual(
    patchDocumentBytes(actual.reader),
    patchDocumentBytes(expected.reader),
  );
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomScalar(rng: () => number): {
  readonly raw: string;
  readonly subKind: ScalarSubKind;
} {
  const choice = Math.floor(rng() * 4);
  if (choice === 0) {
    return {
      raw: String(Math.floor(rng() * 10_000) - 5_000),
      subKind: ScalarSubKind.Number,
    };
  }
  if (choice === 1) {
    return {
      raw: JSON.stringify(`val-${Math.floor(rng() * 1_000_000)}`),
      subKind: ScalarSubKind.String,
    };
  }
  if (choice === 2) {
    return rng() < 0.5
      ? { raw: 'true', subKind: ScalarSubKind.BoolTrue }
      : { raw: 'false', subKind: ScalarSubKind.BoolFalse };
  }
  return { raw: 'null', subKind: ScalarSubKind.Null };
}

interface FuzzState {
  nextId: number;
  maxId: number;
  counter: number;
}

function dispatchBoth(
  target: DocStore,
  shadow: DocStore,
  transaction: Transaction,
): number {
  const targetRev = target.dispatch(transaction);
  const shadowRev = shadow.dispatch({
    ...transaction,
    steps: structuredClone(transaction.steps),
  });
  assert(
    targetRev === shadowRev,
    `dispatch rev mismatch ${targetRev} !== ${shadowRev}`,
  );
  return targetRev;
}

function applyRandomEdit(
  rng: () => number,
  target: DocStore,
  shadow: DocStore,
  state: FuzzState,
): void {
  state.counter++;
  const live = collectLiveNodes(shadow);
  if (
    live.scalars.length === 0 ||
    (live.sequences.length > 0 && rng() < 0.35)
  ) {
    assert(live.sequences.length > 0, 'no live sequence to splice');
    const parentId =
      live.sequences[Math.floor(rng() * live.sequences.length)]!;
    const count = shadow.reader.childCount(parentId);
    const index = Math.floor(rng() * (count + 1));
    const maxDelete = Math.min(2, count - index);
    const deleteCount = Math.floor(rng() * (maxDelete + 1));
    const insertCount = Math.floor(rng() * 3);
    const insert: SerializedSubtree[] = [];
    for (let i = 0; i < insertCount; i++) {
      const id = state.nextId++;
      if (id > state.maxId) state.maxId = id;
      const value = randomScalar(rng);
      insert.push({
        id,
        kind: NodeKind.Scalar,
        subKind: value.subKind,
        flags: 0,
        typeExt: 0,
        raw: value.raw,
        spanStart: 0,
        spanEnd: 0,
        children: [],
      });
    }
    dispatchBoth(target, shadow, {
      label: `fuzz-splice-${state.counter}`,
      steps: [
        {
          type: 'SpliceChildren',
          parentId,
          index,
          deleteCount,
          insert,
        },
      ],
    });
    return;
  }

  const nodeId = live.scalars[Math.floor(rng() * live.scalars.length)]!;
  const value = randomScalar(rng);
  dispatchBoth(target, shadow, {
    label: `fuzz-scalar-${state.counter}`,
    steps: [
      {
        type: 'SetScalar',
        nodeId,
        value: value.raw,
        subKind: value.subKind,
      },
    ],
  });
}

async function waitFor(
  check: () => boolean,
  timeoutMs = 3000,
  label = 'condition',
): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('worker-engine auxBytes preservation', () => {
  function buildAuxFixture(): {
    readonly rootId: NodeId;
    readonly keys: KeyInternTable;
    readonly tape: Uint32Array;
    readonly nodeCount: number;
    readonly sourceBytes: Uint8Array;
    readonly auxBytes: Uint8Array;
    readonly values: ReadonlyArray<{
      readonly id: NodeId;
      readonly text: string;
      readonly offset: number;
    }>;
  } {
    const keys = new KeyInternTable();
    const builder = new TapeBuilder(32);
    const source = 'raw-source-token padding raw-source';
    const sourceBytes = sharedEncoder.encode(source);
    const rootId = builder.addContainer(
      NodeKind.Sequence,
      0,
      sourceBytes.byteLength,
    );
    const values: Array<{
      readonly id: NodeId;
      readonly text: string;
      readonly offset: number;
    }> = [];
    for (let i = 0; i < 6; i++) {
      const text = `canonical-cell-${i}`;
      const offset = builder.appendAuxString(text);
      const spanStart = i * 4;
      const spanEnd = spanStart + 3;
      const id = builder.addScalar(
        ScalarSubKind.String,
        spanStart,
        spanEnd,
        FLAG_AUX_RAW,
        0,
        offset,
      );
      builder.appendChild(rootId, id);
      values.push({ id, text, offset });
    }
    const finished = builder.finish(rootId);
    assert(finished.auxBytes !== undefined, 'aux bytes missing');
    return {
      rootId,
      keys,
      tape: finished.tape,
      nodeCount: finished.nodeCount,
      sourceBytes,
      auxBytes: finished.auxBytes,
      values,
    };
  }

  it('round-trips auxBytes through snapshot, hydration, worker compaction, and mirror compaction', async () => {
    const fixture = buildAuxFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
      auxBytes: fixture.auxBytes,
    });
    const originalAux = store.reader.auxBytes!.slice();

    for (const value of fixture.values) {
      assert(
        (store.reader.flags(value.id) & FLAG_AUX_RAW) !== 0,
        'FLAG_AUX_RAW missing',
      );
      assert(
        store.reader.auxIndex(value.id) === value.offset,
        'aux index mismatch',
      );
      assert(
        store.reader.rawText(value.id) === value.text,
        'aux rawText mismatch',
      );
      assert(
        store.reader.auxText(value.id) === value.text,
        'auxText mismatch',
      );
    }

    const { snapshot, transfer } = serializeDocSnapshot(store.reader, true);
    assert(snapshot.auxBytes !== undefined, 'snapshot auxBytes missing');
    expect(snapshot.auxBytes).toEqual(originalAux);
    assert(
      snapshot.auxBytes!.buffer !== store.reader.auxBytes!.buffer,
      'cloned snapshot auxBytes must own a fresh buffer',
    );
    assert(
      transfer.includes(snapshot.auxBytes!.buffer),
      'snapshot auxBytes buffer must be in transfer list',
    );

    const hydrated = hydrateDocReader(snapshot);
    expect(hydrated.auxBytes).toEqual(originalAux);
    assert(hydrated.auxBytes !== store.reader.auxBytes, 'hydrated aux must be independent');
    for (const value of fixture.values) {
      assert(
        hydrated.rawText(value.id) === value.text,
        'hydrated aux rawText mismatch',
      );
      assert(
        hydrated.auxIndex(value.id) === value.offset,
        'hydrated aux index mismatch',
      );
    }

    const directCompacted = compactDocument(hydrated);
    assert(
      directCompacted.liveCount === fixture.nodeCount,
      'direct compaction liveCount mismatch',
    );

    // Non-cloning serialization keeps the same aux view and transfers its buffer.
    const nonCloned = serializeDocSnapshot(store.reader, false);
    assert(
      nonCloned.snapshot.auxBytes === store.reader.auxBytes,
      'non-cloned snapshot should reuse auxBytes view',
    );
    assert(
      nonCloned.transfer.includes(nonCloned.snapshot.auxBytes!.buffer),
      'non-cloned transfer should include aux buffer',
    );

    const harness = createAsyncWorkerEndpoint();
    const engine = new WorkerEngine(harness.worker);
    try {
      const compacted = await engine.compact(store.reader);
      assert(
        compacted.liveCount === fixture.nodeCount,
        'worker compaction liveCount mismatch',
      );
      store.applyCompaction(store.rev, compacted.tape, compacted.idToSlot);
      expect(store.reader.auxBytes).toEqual(originalAux);
      for (const value of fixture.values) {
        assert(store.reader.exists(value.id), 'aux node lost after compaction');
        assert(
          (store.reader.flags(value.id) & FLAG_AUX_RAW) !== 0,
          'FLAG_AUX_RAW lost after compaction',
        );
        assert(
          store.reader.auxIndex(value.id) === value.offset,
          'aux offset lost after compaction',
        );
        assert(
          store.reader.rawText(value.id) === value.text,
          'rawText lost after compaction',
        );
      }

      const postSnapshot = serializeDocSnapshot(store.reader, true).snapshot;
      assert(postSnapshot.auxBytes !== undefined, 'post-compaction aux missing');
      const postHydrated = hydrateDocReader(postSnapshot);
      expect(postHydrated.auxBytes).toEqual(originalAux);
      for (const value of fixture.values) {
        assert(
          postHydrated.rawText(value.id) === value.text,
          'post-compaction hydrated rawText mismatch',
        );
      }

      const mirrorRev = await engine.initMirror('aux-doc', store.reader);
      assert(mirrorRev === store.rev, 'mirror init rev mismatch');
      const search = await engine.searchMirror('aux-doc', 'canonical-cell-4');
      assert(
        search.matches.some(
          (match) => match.nodeId === fixture.values[4]!.id,
        ),
        'mirror search should find FLAG_AUX_RAW node',
      );
      const mirrorCompacted = await engine.compactMirror('aux-doc');
      assert(
        mirrorCompacted.baseRev === store.rev,
        'mirror compaction baseRev mismatch',
      );
      assert(
        mirrorCompacted.liveCount === fixture.nodeCount,
        'mirror compaction liveCount mismatch',
      );

      // Verify the mirror's compacted tape still resolves FLAG_AUX_RAW nodes.
      const mirrorReader = new DocReader({
        tape: mirrorCompacted.tape,
        rootId: mirrorCompacted.rootId,
        sourceBytes: store.reader.sourceBytes,
        auxBytes: store.reader.auxBytes,
        keys: store.reader.keys,
        idToSlot: mirrorCompacted.idToSlot,
      });
      for (const value of fixture.values) {
        assert(
          mirrorReader.exists(value.id),
          'mirror compacted aux node missing',
        );
        assert(
          (mirrorReader.flags(value.id) & FLAG_AUX_RAW) !== 0,
          'mirror compacted FLAG_AUX_RAW lost',
        );
        assert(
          mirrorReader.rawText(value.id) === value.text,
          'mirror compacted aux rawText mismatch',
        );
      }
    } finally {
      engine.dispose();
    }
    expect(harness.state.terminated).toBe(true);
  });

  it('omits auxBytes from snapshots when no aux pool exists', () => {
    const fixture = buildFuzzFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });
    const { snapshot, transfer } = serializeDocSnapshot(store.reader, true);
    assert(!('auxBytes' in snapshot), 'auxBytes should be omitted');
    assert(transfer.length > 0, 'transfer list should include base buffers');
  });
});

describe('worker-engine incremental DocStep mirror', () => {
  it('tracks edits, undo, redo, search, desync, compaction, and dispose through an async worker', async () => {
    const fixture = buildFuzzFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });

    // Seed an overlay edit before mirror init to test snapshot hydration.
    store.dispatch({
      label: 'pre-init-edit',
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.nodes.titleValue,
          value: '"pre-init-title"',
        },
      ],
    });

    const harness = createAsyncWorkerEndpoint({ delayMs: 1 });
    const engine = new WorkerEngine(harness.worker);
    const docId = 'mirror-doc';

    try {
      const initRev = await engine.initMirror(docId, store.reader);
      assert(initRev === store.rev, `init rev ${initRev} !== ${store.rev}`);
      let mirrorRev = initRev;

      const events: DocChangeEvent[] = [];
      const unsubscribe = store.subscribe((event) => {
        events.push(event);
      });

      const applyStoreEvents = async (): Promise<void> => {
        while (events.length > 0) {
          const event = events.shift()!;
          const result = await engine.applyMirrorSteps(
            docId,
            mirrorRev,
            event.rev,
            event.steps as readonly DocStep[],
          );
          assert(
            result.synced,
            `mirror step out of sync at rev ${event.rev} (mirror ${mirrorRev})`,
          );
          assert(
            result.rev === event.rev,
            `mirror rev mismatch ${result.rev} !== ${event.rev}`,
          );
          mirrorRev = result.rev;
        }
      };

      store.dispatch({
        label: 'edit-title',
        steps: [
          {
            type: 'SetScalar',
            nodeId: fixture.nodes.titleValue,
            value: '"mirror-title-1"',
          },
        ],
      });
      await applyStoreEvents();
      assert(mirrorRev === store.rev, 'mirror did not track dispatch');

      const insertedId = store.allocId();
      store.dispatch({
        label: 'splice-needle',
        steps: [
          {
            type: 'SpliceChildren',
            parentId: fixture.nodes.itemsSequence,
            index: 2,
            deleteCount: 0,
            insert: [
              {
                id: insertedId,
                kind: NodeKind.Scalar,
                subKind: ScalarSubKind.String,
                flags: 0,
                typeExt: 0,
                raw: '"needle-target"',
                spanStart: 0,
                spanEnd: 0,
                children: [],
              },
            ],
          },
        ],
      });
      await applyStoreEvents();
      assert(store.history.undoCount > 0, 'expected undo history');
      const searchFound = await engine.searchMirror(docId, 'needle');
      assert(
        searchFound.matches.some((match) => match.nodeId === insertedId),
        'mirror search did not find inserted node',
      );
      assert(
        searchFound.matches.every((match) =>
          sharedDecoder.decode(
            sharedEncoder.encode(match.preview),
          ).toLowerCase().includes('needle'),
        ),
        'mirror search previews must contain the query',
      );

      assert(store.history.undo(), 'undo failed');
      await applyStoreEvents();
      const searchAfterUndo = await engine.searchMirror(docId, 'needle');
      assert(
        !searchAfterUndo.matches.some((match) => match.nodeId === insertedId),
        'mirror search should not find undone node',
      );

      assert(store.history.redo(), 'redo failed');
      await applyStoreEvents();
      const searchAfterRedo = await engine.searchMirror(docId, 'needle');
      assert(
        searchAfterRedo.matches.some((match) => match.nodeId === insertedId),
        'mirror search should find redone node',
      );

      store.dispatch({
        label: 'multiple-needles',
        steps: [
          {
            type: 'SetScalar',
            nodeId: fixture.nodes.alphaValue,
            value: '"Needle-Alpha"',
          },
          {
            type: 'SetScalar',
            nodeId: fixture.nodes.betaValue,
            value: '"Needle-Beta"',
          },
        ],
      });
      await applyStoreEvents();

      const caseSensitiveMiss = await engine.searchMirror(docId, 'needle', {
        caseSensitive: true,
      });
      assert(
        caseSensitiveMiss.matches.every(
          (match) => match.nodeId !== fixture.nodes.alphaValue,
        ),
        'case-sensitive search should not match Needle-Alpha',
      );

      const limited = await engine.searchMirror(docId, 'needle', {
        maxResults: 2,
      });
      assert(limited.matches.length === 2, 'maxResults should cap matches');
      assert(limited.truncated, 'search should report truncation');

      // Out-of-sync baseRev is detected without mutating the mirror.
      const desynced = await engine.applyMirrorSteps(
        docId,
        mirrorRev - 1,
        mirrorRev,
        [],
      );
      assert(!desynced.synced, 'stale baseRev must report synced: false');
      assert(
        desynced.rev === mirrorRev,
        'desynced response should report current mirror rev',
      );
      const stillSearchable = await engine.searchMirror(docId, 'Needle-Alpha');
      assert(
        stillSearchable.matches.some(
          (match) => match.nodeId === fixture.nodes.alphaValue,
        ),
        'mirror state must remain intact after desynced request',
      );

      const expectedCompaction = compactDocument(store.reader);
      const mirrorCompaction = await engine.compactMirror(docId);
      assert(
        mirrorCompaction.baseRev === mirrorRev,
        `mirror compact baseRev ${mirrorCompaction.baseRev} !== ${mirrorRev}`,
      );
      assert(
        mirrorCompaction.rootId === expectedCompaction.rootId,
        'mirror compact rootId mismatch',
      );
      assert(
        mirrorCompaction.liveCount === expectedCompaction.liveCount,
        'mirror compact liveCount mismatch',
      );
      assert(
        getTapeNodeCount(mirrorCompaction.tape) ===
          expectedCompaction.liveCount,
        'mirror compact tape node count mismatch',
      );
      expect(Array.from(mirrorCompaction.tape)).toEqual(
        Array.from(expectedCompaction.tape),
      );
      assert(
        mirrorCompaction.idToSlot.get(fixture.rootId) ===
          expectedCompaction.idToSlot.get(fixture.rootId),
        'mirror compact root slot mismatch',
      );
      assert(
        mirrorCompaction.idToSlot.get(insertedId) ===
          expectedCompaction.idToSlot.get(insertedId),
        'mirror compact inserted slot mismatch',
      );

      // Main-thread applyCompaction must stay compatible, and mirror steps keep
      // flowing from the new base revision.
      store.applyCompaction(
        mirrorCompaction.baseRev,
        mirrorCompaction.tape,
        mirrorCompaction.idToSlot,
      );
      assert(
        store.reader.rawText(fixture.nodes.titleValue) ===
          '"mirror-title-1"',
        'store lost title after compaction',
      );
      store.dispatch({
        label: 'post-compaction-edit',
        steps: [
          {
            type: 'SetScalar',
            nodeId: fixture.nodes.titleValue,
            value: '"post-compaction-title"',
          },
        ],
      });
      await applyStoreEvents();
      assert(mirrorRev === store.rev, 'mirror did not track post-compaction edit');
      const postSearch = await engine.searchMirror(
        docId,
        'post-compaction-title',
      );
      assert(
        postSearch.matches.some(
          (match) => match.nodeId === fixture.nodes.titleValue,
        ),
        'mirror should expose post-compaction edit',
      );

      unsubscribe();
      await engine.disposeMirror(docId);
      await expect(engine.searchMirror(docId, 'title')).rejects.toThrow(
        /Unknown mirror document/,
      );
      // Disposing an already-disposed mirror id is idempotent.
      await expect(engine.disposeMirror(docId)).resolves.toBeUndefined();
    } finally {
      engine.dispose();
    }
    expect(harness.state.terminated).toBe(true);
  });

  it('falls back to an in-process router and exposes router state', async () => {
    const fixture = buildFuzzFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });
    const engine = new WorkerEngine();
    const rev = await engine.initMirror('local-doc', store.reader);
    assert(rev === store.rev, 'local mirror init rev mismatch');
    store.dispatch({
      label: 'local-edit',
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.nodes.countValue,
          value: '999',
        },
      ],
    });
    const result = await engine.applyMirrorSteps(
      'local-doc',
      rev,
      store.rev,
      store.history.entries[0]!.forwardSteps,
    );
    assert(result.synced && result.rev === store.rev, 'local mirror sync failed');
    const search = await engine.searchMirror('local-doc', '999');
    assert(
      search.matches.some((match) => match.nodeId === fixture.nodes.countValue),
      'local mirror search failed',
    );
    engine.dispose();

    const router = createWorkerRequestRouter();
    assert(router.mirrorCount === 0, 'fresh router should have no mirrors');
    const { snapshot } = serializeDocSnapshot(store.reader, true);
    const init = router({
      id: 1,
      type: 'mirrorInit',
      docId: 'r',
      snapshot,
    });
    const initResponse = init.response as Extract<
      WorkerResponse,
      { ok: true; type: 'mirrorInit' }
    >;
    assert(initResponse.ok && initResponse.type === 'mirrorInit', 'router init failed');
    assert(router.mirrorCount === 1, 'router should hold one mirror');
    const responses = [
      router.handleRequest({ id: 2, type: 'mirrorDispose', docId: 'r' }).response,
    ];
    assert(responses[0]?.ok === true, 'router dispose failed');
    assert(router.mirrorCount === 0, 'router dispose should clear mirror');
    router.dispose();
  });
});

describe('worker-engine background compactor', () => {
  it('discards stale compaction results during concurrent edits and reschedules', async () => {
    const fixture = buildFuzzFixture();
    const { target, shadow } = createStorePair(fixture);
    const harness = createAsyncWorkerEndpoint({ delayMs: 20 });
    const engine = new WorkerEngine(harness.worker);
    const compactedEvents: Array<{
      readonly rev: number;
      readonly liveCount: number;
    }> = [];
    const compactor: BackgroundCompactor = createBackgroundCompactor(
      target,
      engine,
      {
        patchThreshold: 2,
        debounceMs: 5,
        onCompacted: (info) => compactedEvents.push(info),
      },
    );
    try {
      // Two raw overrides exceed patchThreshold=2 and arm auto-compaction.
      dispatchBoth(target, shadow, {
        label: 'bg-edit-1',
        steps: [
          {
            type: 'SetScalar',
            nodeId: fixture.nodes.titleValue,
            value: '"bg-title-1"',
          },
        ],
      });
      dispatchBoth(target, shadow, {
        label: 'bg-edit-2',
        steps: [
          {
            type: 'SetScalar',
            nodeId: fixture.nodes.countValue,
            value: '1234',
          },
        ],
      });

      const pass = compactor.triggerNow();
      assert(compactor.inFlight, 'compactor should report inFlight while waiting');
      // Concurrent edit races with the in-flight worker compaction.
      dispatchBoth(target, shadow, {
        label: 'concurrent-edit',
        steps: [
          {
            type: 'SetScalar',
            nodeId: fixture.nodes.alphaValue,
            value: '"raced-alpha"',
          },
        ],
      });
      assertStoresEquivalent(
        target,
        shadow,
        fixture.nodeCount,
        'after concurrent edit before stale pass resolves',
      );

      const applied = await pass;
      assert(!applied, 'stale compaction result must be discarded');
      assert(
        target.reader.idToSlot === null,
        'store must not apply stale compaction result',
      );
      assertStoresEquivalent(
        target,
        shadow,
        fixture.nodeCount,
        'after discarding stale compaction result',
      );

      await waitFor(
        () => compactedEvents.length >= 1,
        3000,
        'rescheduled background compaction',
      );
      const event = compactedEvents[0]!;
      assert(
        event.rev === target.rev,
        `compacted rev ${event.rev} !== ${target.rev}`,
      );
      assert(
        event.liveCount === fixture.nodeCount,
        'compacted liveCount mismatch',
      );
      assert(
        target.reader.idToSlot !== null,
        'rescheduled compaction should apply to the store',
      );
      assertStoresEquivalent(
        target,
        shadow,
        fixture.nodeCount,
        'after rescheduled compaction applies',
      );
      assert(
        target.reader.rawText(fixture.nodes.titleValue) === '"bg-title-1"',
        'title lost after rescheduled compaction',
      );
      assert(
        target.reader.rawText(fixture.nodes.countValue) === '1234',
        'count lost after rescheduled compaction',
      );
      assert(
        target.reader.rawText(fixture.nodes.alphaValue) === '"raced-alpha"',
        'concurrent edit lost after rescheduled compaction',
      );

      compactor.dispose();
      assert(!compactor.inFlight, 'disposed compactor should not be inFlight');
      await expect(compactor.triggerNow()).resolves.toBe(false);
    } finally {
      compactor.dispose();
      engine.dispose();
    }
    expect(harness.state.terminated).toBe(true);
  });

  it('reports worker errors through onError without applying compaction', async () => {
    const fixture = buildFuzzFixture();
    const { target } = createStorePair(fixture);
    const listeners = new Set<WorkerMessageListener>();
    const failingWorker: WorkerLike = {
      postMessage(message: unknown) {
        const request = message as WorkerRequest;
        setTimeout(() => {
          for (const listener of Array.from(listeners)) {
            listener({
              data: { id: request.id, ok: false, error: 'worker boom' },
            });
          }
        }, 0);
      },
      addEventListener(type, listener) {
        if (type === 'message') listeners.add(listener);
      },
      removeEventListener(type, listener) {
        if (type === 'message') listeners.delete(listener);
      },
    };
    const engine = new WorkerEngine(failingWorker);
    let errorCount = 0;
    let lastError = '';
    const compactor = createBackgroundCompactor(target, engine, {
      patchThreshold: 1,
      debounceMs: 1000,
      onError: (error) => {
        errorCount++;
        lastError = error instanceof Error ? error.message : String(error);
      },
    });
    try {
      await expect(compactor.triggerNow()).resolves.toBe(false);
      assert(errorCount === 1, `expected one onError, got ${errorCount}`);
      assert(lastError.includes('worker boom'), `unexpected error: ${lastError}`);
      assert(
        target.reader.idToSlot === null,
        'failed compaction must not apply',
      );
    } finally {
      compactor.dispose();
      engine.dispose();
    }
  });
});

describe('worker-engine property fuzz: edit -> async compact -> concurrent edit -> undo -> redo', () => {
  it('matches an uncompacted reference store across 50+ deterministic seeded sequences', async () => {
    const SEQUENCE_COUNT = 52;
    const OPS_PER_SEQUENCE = 16;

    for (let sequence = 0; sequence < SEQUENCE_COUNT; sequence++) {
      const seed = 0x5eed_1000 + sequence * 7919;
      const rng = mulberry32(seed);
      const fixture = buildFuzzFixture();
      const { target, shadow } = createStorePair(fixture);
      const state: FuzzState = {
        nextId: fixture.nodeCount,
        maxId: fixture.nodeCount - 1,
        counter: 0,
      };
      const harness = createAsyncWorkerEndpoint({ delayMs: 3 });
      const engine = new WorkerEngine(harness.worker);
      const compactor = createBackgroundCompactor(target, engine, {
        patchThreshold: 1_000_000_000,
        debounceMs: 1,
      });

      const verify = (label: string): void => {
        assertStoresEquivalent(
          target,
          shadow,
          state.maxId,
          `seed=${seed} ${label}`,
        );
      };

      try {
        for (let op = 0; op < OPS_PER_SEQUENCE; op++) {
          const roll = rng();
          if (roll < 0.3) {
            // Async compact race with a concurrent edit.
            const pass = compactor.triggerNow();
            assert(
              compactor.inFlight,
              `seed=${seed} op=${op}: compactor should be in flight`,
            );
            applyRandomEdit(rng, target, shadow, state);
            verify(`op=${op} race edit`);
            const applied = await pass;
            assert(
              !applied,
              `seed=${seed} op=${op}: stale pass must not apply`,
            );
            verify(`op=${op} after stale pass`);
            const cleanApplied = await compactor.triggerNow();
            assert(
              cleanApplied,
              `seed=${seed} op=${op}: clean compaction should apply`,
            );
            verify(`op=${op} after clean compaction`);
          } else if (roll < 0.58) {
            applyRandomEdit(rng, target, shadow, state);
            verify(`op=${op} edit`);
          } else if (roll < 0.74) {
            if (shadow.history.undoCount > 0) {
              const a = target.history.undo();
              const b = shadow.history.undo();
              assert(a && b, `seed=${seed} op=${op}: undo failed`);
              verify(`op=${op} undo`);
            } else {
              applyRandomEdit(rng, target, shadow, state);
              verify(`op=${op} edit (undo fallback)`);
            }
          } else if (roll < 0.88) {
            if (shadow.history.redoCount > 0) {
              const a = target.history.redo();
              const b = shadow.history.redo();
              assert(a && b, `seed=${seed} op=${op}: redo failed`);
              verify(`op=${op} redo`);
            } else {
              applyRandomEdit(rng, target, shadow, state);
              verify(`op=${op} edit (redo fallback)`);
            }
          } else {
            const applied = await compactor.triggerNow();
            assert(
              applied,
              `seed=${seed} op=${op}: planned compaction should apply`,
            );
            verify(`op=${op} planned compaction`);
          }
        }

        // Ensure no compaction remains in flight before full history replay.
        const finalApplied = await compactor.triggerNow();
        assert(
          finalApplied,
          `seed=${seed}: final compaction should apply`,
        );
        verify('after final compaction');

        // Full Undo-to-baseline.
        let undoSteps = 0;
        while (shadow.history.undoCount > 0) {
          const a = target.history.undo();
          const b = shadow.history.undo();
          assert(
            a && b,
            `seed=${seed}: undo step ${undoSteps} returned false`,
          );
          verify(`undo #${undoSteps}`);
          undoSteps++;
        }
        assert(
          target.history.undoCount === 0 && shadow.history.undoCount === 0,
          `seed=${seed}: undo stacks should be empty at baseline`,
        );

        // Full Redo-to-tip.
        let redoSteps = 0;
        while (shadow.history.redoCount > 0) {
          const a = target.history.redo();
          const b = shadow.history.redo();
          assert(
            a && b,
            `seed=${seed}: redo step ${redoSteps} returned false`,
          );
          verify(`redo #${redoSteps}`);
          redoSteps++;
        }
        assert(
          target.history.redoCount === 0 && shadow.history.redoCount === 0,
          `seed=${seed}: redo stacks should be empty at tip`,
        );
        assert(
          redoSteps >= undoSteps,
          `seed=${seed}: redo count ${redoSteps} should cover ${undoSteps} undos`,
        );
      } finally {
        compactor.dispose();
        engine.dispose();
      }
    }
  }, 120_000);
});
