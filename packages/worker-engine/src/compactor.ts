import {
  FLAG_DIRTY,
  FLAG_IS_KEY,
  FLAG_TOMBSTONE,
  LARGE_CONTAINER_THRESHOLD,
  NODE_STRIDE,
  NONE_ID,
  PagedSlotMap,
  W_AUX_IDX,
  W_CHILD_COUNT,
  W_FIRST_CHILD,
  W_META,
  W_NEXT_SIBLING,
  W_PARENT,
  W_SPAN_END,
  W_SPAN_START,
  packMeta,
  setTapeNodeCount,
  type DocReader,
  type NodeId,
} from '@typetree/core';

export interface CompactionResult {
  readonly tape: Uint32Array;
  readonly idToSlot: PagedSlotMap;
  readonly rootId: NodeId;
  readonly liveCount: number;
}

interface VisitTask {
  readonly id: NodeId;
  readonly parent: NodeId;
  readonly sibling: NodeId;
}

function emptyCompactionResult(): CompactionResult {
  return {
    tape: setTapeNodeCount(new Uint32Array(0), 0),
    idToSlot: new PagedSlotMap(),
    rootId: NONE_ID,
    liveCount: 0,
  };
}

/**
 * Compacts reachable live nodes of a root into a dense physical tape.
 *
 * The traversal is an explicit iterative pre-order DFS so arbitrarily deep
 * trees never overflow the JS call stack. All graph pointers written to
 * the compacted tape remain original logical NodeIds; physical slot mapping
 * lives exclusively in the returned PagedSlotMap.
 */
export function compactDocument(reader: DocReader): CompactionResult {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) {
    return emptyCompactionResult();
  }

  const idToSlot = new PagedSlotMap();
  const slotIds: NodeId[] = [];
  const parentIds: NodeId[] = [];
  const siblingIds: NodeId[] = [];
  const firstChildIds: NodeId[] = [];
  const childCounts: number[] = [];
  let extraWords = 0;

  const stack: VisitTask[] = [{ id: rootId, parent: NONE_ID, sibling: NONE_ID }];
  const childScratch: NodeId[] = [];

  // Pass 1: iterative pre-order DFS. Assign contiguous physical slots and
  // record the live logical graph edges.
  while (stack.length > 0) {
    const task = stack.pop()!;
    const id = task.id;
    if (!reader.exists(id)) continue;

    const slot = slotIds.length;
    idToSlot.set(id, slot);
    slotIds.push(id);
    parentIds.push(task.parent);
    siblingIds.push(task.sibling);

    childScratch.length = 0;
    for (const child of reader.childrenOf(id)) {
      if (reader.exists(child)) childScratch.push(child);
    }

    const liveChildCount = childScratch.length;
    childCounts.push(liveChildCount);
    firstChildIds.push(liveChildCount > 0 ? childScratch[0]! : NONE_ID);

    const flags = reader.flags(id);
    if (
      (flags & FLAG_IS_KEY) === 0 &&
      liveChildCount > LARGE_CONTAINER_THRESHOLD
    ) {
      extraWords += liveChildCount;
    }

    for (let i = liveChildCount - 1; i >= 0; i--) {
      const childId = childScratch[i]!;
      const nextSibling =
        i + 1 < liveChildCount ? childScratch[i + 1]! : NONE_ID;
      stack.push({ id: childId, parent: id, sibling: nextSibling });
    }
  }

  const liveCount = slotIds.length;
  const tape = new Uint32Array(liveCount * NODE_STRIDE + extraWords);
  let writeCursor = liveCount * NODE_STRIDE;

  // Pass 2: materialize the compacted tape using original logical NodeIds for
  // every graph pointer.
  for (let slot = 0; slot < liveCount; slot++) {
    const id = slotIds[slot]!;
    const base = slot * NODE_STRIDE;
    const kind = reader.kind(id);
    const subKind = reader.subKind(id);
    const typeExt = reader.typeExt(id);

    let flags = reader.flags(id) & ~FLAG_TOMBSTONE;
    if (reader.isDirty(id)) flags |= FLAG_DIRTY;

    const liveChildCount = childCounts[slot]!;

    tape[base + W_META] = packMeta(kind, subKind, flags, typeExt);
    tape[base + W_PARENT] = parentIds[slot]! >>> 0;
    tape[base + W_FIRST_CHILD] = firstChildIds[slot]! >>> 0;
    tape[base + W_NEXT_SIBLING] = siblingIds[slot]! >>> 0;
    tape[base + W_SPAN_START] = reader.spanStart(id) >>> 0;
    tape[base + W_SPAN_END] = reader.spanEnd(id) >>> 0;
    tape[base + W_CHILD_COUNT] = liveChildCount >>> 0;

    if ((flags & FLAG_IS_KEY) !== 0) {
      tape[base + W_AUX_IDX] = reader.keyIdOf(id) >>> 0;
    } else if (liveChildCount > LARGE_CONTAINER_THRESHOLD) {
      tape[base + W_AUX_IDX] = writeCursor >>> 0;
      for (const child of reader.childrenOf(id)) {
        if (!reader.exists(child)) continue;
        tape[writeCursor++] = child >>> 0;
      }
    } else {
      // Preserve aux pool offsets (e.g. FLAG_AUX_RAW scalar tokens stored in
      // auxBytes) across compaction. reader.auxIndex() returns NONE_ID for
      // ordinary nodes without aux data.
      tape[base + W_AUX_IDX] = reader.auxIndex(id) >>> 0;
    }
  }

  setTapeNodeCount(tape, liveCount);
  return { tape, idToSlot, rootId, liveCount };
}
