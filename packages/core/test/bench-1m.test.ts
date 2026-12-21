import { describe, expect, it } from 'vitest';
import {
  defineFacet,
  DocReader,
  DocStore,
  FacetRegistry,
  KeyInternTable,
  NodeKind,
  NONE_ID,
  PagedSlotMap,
  Prec,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
  type Transaction,
} from '@typetree/core';

function traverseAll(reader: DocReader, rootId: NodeId): number {
  const NONE = NONE_ID;
  let visited = 0;
  let checksum = 0;
  let node = rootId;
  const pending: NodeId[] = [];
  while (node !== NONE) {
    visited++;
    checksum = (checksum + reader.kind(node)) >>> 0;
    const first = reader.firstChild(node);
    if (first !== NONE) {
      const sibling = reader.nextSibling(node);
      if (sibling !== NONE) pending.push(sibling);
      node = first;
    } else {
      const sibling = reader.nextSibling(node);
      if (sibling !== NONE) {
        node = sibling;
      } else {
        node = pending.length > 0 ? pending.pop()! : NONE;
      }
    }
  }
  // Keep the kind read live in optimized builds.
  if (checksum === 0xffff_ffff) return -1;
  return visited;
}

describe('1,000,000-node performance gates', () => {
  it('builds a 1M-node BaseTape and meets all memory/latency budgets', () => {
    const ROW_COUNT = 111_111;
    const NODE_COUNT = 1 + ROW_COUNT * 9;
    expect(NODE_COUNT).toBe(1_000_000);

    const sourceBytes = new TextEncoder().encode('"value"');
    const keys = new KeyInternTable();
    const fieldKeyIds = ['name', 'role', 'age', 'active'].map((key) =>
      keys.intern(key),
    );

    const builder = new TapeBuilder(NODE_COUNT);
    const rootId = builder.addContainer(
      NodeKind.Sequence,
      0,
      sourceBytes.length,
    );
    let targetScalarId: NodeId = NONE_ID;

    for (let row = 0; row < ROW_COUNT; row++) {
      const mappingId = builder.addContainer(
        NodeKind.Mapping,
        0,
        sourceBytes.length,
      );
      builder.appendChild(rootId, mappingId);
      for (let field = 0; field < 4; field++) {
        const keyId = builder.addKey(
          fieldKeyIds[field]!,
          0,
          sourceBytes.length,
        );
        builder.appendChild(mappingId, keyId);
        const valueId = builder.addScalar(
          field === 3 ? ScalarSubKind.BoolTrue : ScalarSubKind.String,
          0,
          sourceBytes.length,
        );
        builder.appendChild(mappingId, valueId);
        if (row === 0 && field === 0) {
          targetScalarId = valueId;
        }
      }
    }

    expect(builder.count).toBe(NODE_COUNT);
    const finished = builder.finish(rootId);
    const tape = finished.tape;
    expect(finished.nodeCount).toBe(NODE_COUNT);
    expect(finished.rootId).toBe(rootId);
    expect(targetScalarId).not.toBe(NONE_ID);

    // 1. Tape memory gate.
    const memoryMb = tape.byteLength / (1024 * 1024);
    expect(memoryMb).toBeLessThanOrEqual(40);

    // 2. Full iterative DFS via DocReader traversal gate.
    const traversalReader = new DocReader({
      tape,
      rootId,
      sourceBytes,
      keys,
    });
    const warmupCount = traverseAll(traversalReader, rootId);
    expect(warmupCount).toBe(NODE_COUNT);
    const traversalStart = performance.now();
    const visited = traverseAll(traversalReader, rootId);
    const traversalMs = performance.now() - traversalStart;
    expect(visited).toBe(NODE_COUNT);
    expect(traversalMs).toBeLessThanOrEqual(25);

    // 3. Single scalar edit dispatch gate.
    const store = new DocStore({ tape, rootId, sourceBytes, keys });
    expect(store.reader.rawText(targetScalarId)).toBe('"value"');
    const editTransaction: Transaction = {
      label: 'edit',
      steps: [
        {
          type: 'SetScalar',
          nodeId: targetScalarId,
          value: '"updated"',
        },
      ],
    };
    const editTimes: number[] = [];
    for (let i = 0; i < 7; i++) {
      const editStart = performance.now();
      store.dispatch(editTransaction);
      editTimes.push(performance.now() - editStart);
    }
    editTimes.sort((a, b) => a - b);
    const editMs = editTimes[Math.floor(editTimes.length / 2)]!;
    expect(store.rev).toBe(7);
    expect(store.reader.rawText(targetScalarId)).toBe('"updated"');
    expect(editMs).toBeLessThanOrEqual(2);

    // 4. FacetRegistry static integer table lookup gate.
    const registry = new FacetRegistry();
    const facet = defineFacet<string>('bench-field');
    registry.register(facet, 'format', { prec: Prec.Format });
    registry.register(facet, 'user', {
      prec: Prec.UserProfile,
      kinds: [NodeKind.Scalar],
    });
    const lookupKind = NodeKind.Scalar;
    let lastLookup = '';
    for (let i = 0; i < 20_000; i++) {
      lastLookup = registry.first(facet, lookupKind) as string;
    }
    expect(lastLookup).toBe('user');
    const lookupStart = performance.now();
    for (let i = 0; i < 1_000_000; i++) {
      lastLookup = registry.first(facet, lookupKind) as string;
    }
    const lookupMs = performance.now() - lookupStart;
    expect(lastLookup).toBe('user');
    expect(lookupMs).toBeLessThanOrEqual(15);

    // 5. applyCompaction switch gate.
    const newTape = tape.slice();
    const idToSlot = new PagedSlotMap();
    for (let id = 0; id < NODE_COUNT; id++) {
      idToSlot.set(id, id);
    }
    const compactionStart = performance.now();
    store.applyCompaction(store.rev, newTape, idToSlot);
    const compactionMs = performance.now() - compactionStart;
    expect(store.reader.baseTape).toBe(newTape);
    expect(store.reader.idToSlot).toBe(idToSlot);
    expect(store.reader.rawText(targetScalarId)).toBe('"updated"');
    expect(compactionMs).toBeLessThanOrEqual(2);

    console.info(
      `[bench-1m] nodes=${NODE_COUNT} memory=${memoryMb.toFixed(2)}MB ` +
        `dfs=${traversalMs.toFixed(2)}ms edit=${editMs.toFixed(2)}ms ` +
        `facet-lookups=${lookupMs.toFixed(2)}ms compaction=${compactionMs.toFixed(2)}ms`,
    );
  }, 60_000);
});
