import {
  NONE_ID,
  type DocReader,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';

export interface ByteSpan {
  readonly start: number;
  readonly end: number;
}

const sharedTextEncoder = new TextEncoder();

export function projectNodeToByteSpan(
  reader: DocReader,
  nodeId: NodeId,
): ByteSpan | null {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;
  const start = reader.spanStart(nodeId);
  const end = reader.spanEnd(nodeId);
  if (end < start || (start === 0 && end === 0)) return null;
  return { start, end };
}

function spanContains(span: ByteSpan, offset: number): boolean {
  return (
    offset >= span.start &&
    (offset < span.end ||
      (span.start === span.end && offset === span.start))
  );
}

export function projectByteOffsetToNode(
  reader: DocReader,
  byteOffset: number,
): NodeId | null {
  if (!Number.isFinite(byteOffset) || byteOffset < 0) return null;
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) return null;

  const rootSpan = projectNodeToByteSpan(reader, rootId);
  if (rootSpan === null || !spanContains(rootSpan, byteOffset)) return null;

  let cur = rootId;
  const visited = new Set<NodeId>([cur]);
  let guard = 0;
  while (guard++ < 100_000) {
    let bestChild: NodeId | null = null;
    let bestSpan: ByteSpan | null = null;
    for (const child of reader.childrenOf(cur)) {
      if (visited.has(child)) continue;
      const childSpan = projectNodeToByteSpan(reader, child);
      if (childSpan === null) continue;
      if (!spanContains(childSpan, byteOffset)) continue;
      if (
        bestSpan === null ||
        childSpan.end - childSpan.start < bestSpan.end - bestSpan.start
      ) {
        bestChild = child;
        bestSpan = childSpan;
      }
    }
    if (bestChild === null) break;
    visited.add(bestChild);
    cur = bestChild;
  }
  return cur;
}

function unionSpans(
  current: ByteSpan | null,
  next: ByteSpan | null,
): ByteSpan | null {
  if (next === null) return current;
  if (current === null) return next;
  return {
    start: Math.min(current.start, next.start),
    end: Math.max(current.end, next.end),
  };
}

export function projectSelectionToRawRange(
  reader: DocReader,
  selection: SemanticSelection | null,
): ByteSpan | null {
  if (selection === null) return null;

  switch (selection.type) {
    case 'nodes': {
      let range: ByteSpan | null = null;
      for (const id of selection.nodeIds) {
        range = unionSpans(range, projectNodeToByteSpan(reader, id));
      }
      if (range === null) {
        range = projectNodeToByteSpan(reader, selection.focusId);
      }
      if (range === null) {
        range = projectNodeToByteSpan(reader, selection.anchorId);
      }
      return range;
    }
    case 'text': {
      const base = projectNodeToByteSpan(reader, selection.nodeId);
      if (base === null) return null;
      const raw = reader.rawText(selection.nodeId);
      const clampOffset = (offset: number): number => {
        if (!Number.isFinite(offset)) return 0;
        return Math.min(raw.length, Math.max(0, Math.trunc(offset)));
      };
      const anchor = clampOffset(selection.anchorOffset);
      const focus = clampOffset(selection.focusOffset);
      const lo = Math.min(anchor, focus);
      const hi = Math.max(anchor, focus);
      const start =
        base.start + sharedTextEncoder.encode(raw.slice(0, lo)).byteLength;
      const end =
        base.start + sharedTextEncoder.encode(raw.slice(0, hi)).byteLength;
      return {
        start: Math.min(start, base.end),
        end: Math.min(end, base.end),
      };
    }
    case 'cells': {
      const anchorCellId = selection.anchor.cellNodeId;
      const focusCellId = selection.focus.cellNodeId;
      const anchorSpan =
        (anchorCellId !== undefined && anchorCellId !== NONE_ID
          ? projectNodeToByteSpan(reader, anchorCellId)
          : null) ?? projectNodeToByteSpan(reader, selection.anchor.rowId);
      const focusSpan =
        (focusCellId !== undefined && focusCellId !== NONE_ID
          ? projectNodeToByteSpan(reader, focusCellId)
          : null) ?? projectNodeToByteSpan(reader, selection.focus.rowId);
      const range = unionSpans(anchorSpan, focusSpan);
      return range ?? projectNodeToByteSpan(reader, selection.containerId);
    }
    case 'slot': {
      const count = reader.childCount(selection.parentId);
      if (selection.index >= 0 && selection.index < count) {
        const childId = reader.childAt(selection.parentId, selection.index);
        const childSpan = projectNodeToByteSpan(reader, childId);
        if (childSpan !== null) {
          return { start: childSpan.start, end: childSpan.start };
        }
      }
      if (selection.index > 0) {
        const prevId = reader.childAt(selection.parentId, selection.index - 1);
        const prevSpan = projectNodeToByteSpan(reader, prevId);
        if (prevSpan !== null) {
          return { start: prevSpan.end, end: prevSpan.end };
        }
      }
      return projectNodeToByteSpan(reader, selection.parentId);
    }
  }
}

export function projectRawOffsetToSelection(
  reader: DocReader,
  byteOffset: number,
): SemanticSelection | null {
  const nodeId = projectByteOffsetToNode(reader, byteOffset);
  if (nodeId === null) return null;
  return {
    type: 'nodes',
    anchorId: nodeId,
    focusId: nodeId,
    nodeIds: [nodeId],
  };
}
