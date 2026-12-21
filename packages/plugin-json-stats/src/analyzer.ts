import {
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';

export interface DocumentTypeCounts {
  readonly object: number;
  readonly array: number;
  readonly string: number;
  readonly number: number;
  readonly bigint: number;
  readonly boolean: number;
  readonly null: number;
  readonly error: number;
}

export interface DepthBucket {
  readonly depth: number;
  readonly count: number;
}

export interface SubtreeRankEntry {
  readonly nodeId: NodeId;
  readonly path: string;
  readonly kind: 'object' | 'array';
  readonly descendantCount: number;
  readonly childCount: number;
}

export interface DuplicateKeyEntry {
  readonly nodeId: NodeId;
  readonly key: string;
  readonly path: string;
}

export interface EmptyContainerEntry {
  readonly nodeId: NodeId;
  readonly kind: 'object' | 'array';
  readonly path: string;
}

export interface DocumentStats {
  readonly totalNodes: number;
  readonly maxDepth: number;
  readonly estimatedBytes: number;
  readonly typeCounts: DocumentTypeCounts;
  readonly depthHistogram: readonly DepthBucket[];
  readonly topSubtrees: readonly SubtreeRankEntry[];
  readonly duplicateKeys: readonly DuplicateKeyEntry[];
  readonly emptyContainers: readonly EmptyContainerEntry[];
}

const IDENTIFIER_KEY_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function zeroStats(): DocumentStats {
  return {
    totalNodes: 0,
    maxDepth: 0,
    estimatedBytes: 0,
    typeCounts: {
      object: 0,
      array: 0,
      string: 0,
      number: 0,
      bigint: 0,
      boolean: 0,
      null: 0,
      error: 0,
    },
    depthHistogram: [],
    topSubtrees: [],
    duplicateKeys: [],
    emptyContainers: [],
  };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function unquote(raw: string): string {
  if (
    raw.length >= 2 &&
    raw.charCodeAt(0) === 34 &&
    raw.charCodeAt(raw.length - 1) === 34
  ) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fall through to a plain quote strip for malformed key text.
    }
    return raw.slice(1, -1);
  }
  return raw;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function normalizedChildPath(parentPath: string, key: string): string {
  return IDENTIFIER_KEY_PATTERN.test(key)
    ? `${parentPath}.${key}`
    : `${parentPath}[${JSON.stringify(key)}]`;
}

interface StackEntry {
  readonly nodeId: NodeId;
  readonly depth: number;
  readonly path: string;
  readonly parentVisitIdx: number;
}

interface ContainerRecord {
  readonly nodeId: NodeId;
  readonly kind: 'object' | 'array';
  readonly path: string;
  readonly childCount: number;
  readonly visitIdx: number;
}

export interface DocumentStatsSummary {
  readonly totalNodes: number;
  readonly maxDepth: number;
  readonly estimatedBytes: number;
  readonly hasDuplicateKeys: boolean;
}

export function computeDocumentSummary(reader: DocReader): DocumentStatsSummary {
  if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
    return {
      totalNodes: 0,
      maxDepth: 0,
      estimatedBytes: 0,
      hasDuplicateKeys: false,
    };
  }

  const stack: Array<{ readonly nodeId: NodeId; readonly depth: number }> = [
    { nodeId: reader.rootId, depth: 0 },
  ];
  let totalNodes = 0;
  let maxDepth = 0;
  let accumulatedBytes = 0;
  let hasDuplicateKeys = false;

  while (stack.length > 0) {
    const entry = stack.pop()!;
    const { nodeId, depth } = entry;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) continue;

    const flags = reader.flags(nodeId);
    if ((flags & FLAG_IS_KEY) !== 0) continue;

    totalNodes++;
    if (depth > maxDepth) maxDepth = depth;

    const kind = reader.kind(nodeId);
    if (kind !== NodeKind.Mapping && kind !== NodeKind.Sequence) {
      const spanStart = reader.spanStart(nodeId);
      const spanEnd = reader.spanEnd(nodeId);
      if (!reader.hasRawOverride(nodeId) && spanEnd > spanStart) {
        accumulatedBytes += spanEnd - spanStart;
      } else {
        accumulatedBytes += utf8ByteLength(reader.rawText(nodeId));
      }
    }

    if (kind === NodeKind.Mapping) {
      const children: NodeId[] = [];
      for (const child of reader.childrenOf(nodeId)) children.push(child);
      const pairCount = Math.floor(children.length / 2);
      const seenKeys = new Set<string>();
      for (let i = 0; i < pairCount; i++) {
        const keyNodeId = children[i * 2] ?? NONE_ID;
        const valNodeId = children[i * 2 + 1] ?? NONE_ID;
        const key =
          reader.keyOf(keyNodeId) ?? unquote(reader.rawText(keyNodeId));
        const keyFlags = reader.flags(keyNodeId);
        const valFlags = valNodeId !== NONE_ID ? reader.flags(valNodeId) : 0;
        if (
          (keyFlags & FLAG_HAS_DUP_KEY) !== 0 ||
          (valFlags & FLAG_HAS_DUP_KEY) !== 0 ||
          seenKeys.has(key)
        ) {
          hasDuplicateKeys = true;
        }
        seenKeys.add(key);
        accumulatedBytes += utf8ByteLength(key) + 3;
      }
      accumulatedBytes += 2 + Math.max(0, pairCount - 1);
      for (let i = pairCount - 1; i >= 0; i--) {
        const childId = children[i * 2 + 1] ?? NONE_ID;
        if (childId === NONE_ID) continue;
        stack.push({ nodeId: childId, depth: depth + 1 });
      }
    } else if (kind === NodeKind.Sequence) {
      const children: NodeId[] = [];
      for (const child of reader.childrenOf(nodeId)) children.push(child);
      const childCount = children.length;
      accumulatedBytes += 2 + Math.max(0, childCount - 1);
      for (let i = childCount - 1; i >= 0; i--) {
        const childId = children[i]!;
        if (childId === NONE_ID) continue;
        stack.push({ nodeId: childId, depth: depth + 1 });
      }
    }
  }

  const sourceByteLength = reader.sourceBytes.byteLength;
  const estimatedBytes =
    reader.overlay.patches.size === 0 && sourceByteLength > 0
      ? sourceByteLength
      : accumulatedBytes;

  return { totalNodes, maxDepth, estimatedBytes, hasDuplicateKeys };
}

export function computeDocumentStats(reader: DocReader): DocumentStats {
  if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
    return zeroStats();
  }

  const rootId = reader.rootId;
  const typeCounts = {
    object: 0,
    array: 0,
    string: 0,
    number: 0,
    bigint: 0,
    boolean: 0,
    null: 0,
    error: 0,
  };
  const depthCounts = new Map<number, number>();
  const duplicateKeys: DuplicateKeyEntry[] = [];
  const emptyContainers: EmptyContainerEntry[] = [];
  const containers: ContainerRecord[] = [];
  const parentVisitIdx: number[] = [];
  const subtreeSize: number[] = [];
  const stack: StackEntry[] = [
    { nodeId: rootId, depth: 0, path: '$', parentVisitIdx: -1 },
  ];

  let totalNodes = 0;
  let maxDepth = 0;
  let accumulatedBytes = 0;

  while (stack.length > 0) {
    const entry = stack.pop()!;
    const { nodeId, depth, path, parentVisitIdx: parentIdx } = entry;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) continue;

    const flags = reader.flags(nodeId);
    if ((flags & FLAG_IS_KEY) !== 0) continue;

    const visitIdx = totalNodes;
    totalNodes++;
    parentVisitIdx.push(parentIdx);
    subtreeSize.push(1);
    if (depth > maxDepth) maxDepth = depth;
    depthCounts.set(depth, (depthCounts.get(depth) ?? 0) + 1);

    const kind = reader.kind(nodeId);
    const isError = kind === NodeKind.Error || (flags & FLAG_HAS_ERROR) !== 0;

    if (isError) {
      typeCounts.error++;
    } else if (kind === NodeKind.Mapping) {
      typeCounts.object++;
    } else if (kind === NodeKind.Sequence) {
      typeCounts.array++;
    } else if (kind === NodeKind.Scalar) {
      switch (reader.subKind(nodeId)) {
        case ScalarSubKind.Null:
          typeCounts.null++;
          break;
        case ScalarSubKind.BoolFalse:
        case ScalarSubKind.BoolTrue:
          typeCounts.boolean++;
          break;
        case ScalarSubKind.Number:
          typeCounts.number++;
          break;
        case ScalarSubKind.BigInt:
          typeCounts.bigint++;
          break;
        case ScalarSubKind.String:
        case ScalarSubKind.Custom:
          typeCounts.string++;
          break;
        default:
          typeCounts.string++;
          break;
      }
    } else if (kind === NodeKind.Construct) {
      typeCounts.object++;
    } else {
      typeCounts.error++;
    }

    if (kind !== NodeKind.Mapping && kind !== NodeKind.Sequence) {
      const spanStart = reader.spanStart(nodeId);
      const spanEnd = reader.spanEnd(nodeId);
      if (!reader.hasRawOverride(nodeId) && spanEnd > spanStart) {
        accumulatedBytes += spanEnd - spanStart;
      } else {
        accumulatedBytes += utf8ByteLength(reader.rawText(nodeId));
      }
    }

    if (kind === NodeKind.Mapping) {
      const children: NodeId[] = [];
      for (const child of reader.childrenOf(nodeId)) children.push(child);
      const pairCount = Math.floor(children.length / 2);
      const seenKeys = new Set<string>();
      const pending: Array<{ readonly nodeId: NodeId; readonly path: string }> = [];

      for (let i = 0; i < pairCount; i++) {
        const keyNodeId = children[i * 2] ?? NONE_ID;
        const valNodeId = children[i * 2 + 1] ?? NONE_ID;
        const key =
          reader.keyOf(keyNodeId) ?? unquote(reader.rawText(keyNodeId));
        const childPath = normalizedChildPath(path, key);
        const keyFlags = reader.flags(keyNodeId);
        const valFlags = valNodeId !== NONE_ID ? reader.flags(valNodeId) : 0;

        if (
          (keyFlags & FLAG_HAS_DUP_KEY) !== 0 ||
          (valFlags & FLAG_HAS_DUP_KEY) !== 0 ||
          seenKeys.has(key)
        ) {
          duplicateKeys.push({ nodeId: keyNodeId, key, path: childPath });
        }
        seenKeys.add(key);
        accumulatedBytes += utf8ByteLength(key) + 3;
        pending.push({ nodeId: valNodeId, path: childPath });
      }

      accumulatedBytes += 2 + Math.max(0, pairCount - 1);
      if (pairCount === 0) {
        emptyContainers.push({ nodeId, kind: 'object', path });
      }
      containers.push({
        nodeId,
        kind: 'object',
        path,
        childCount: pairCount,
        visitIdx,
      });

      for (let i = pending.length - 1; i >= 0; i--) {
        const child = pending[i]!;
        if (child.nodeId === NONE_ID) continue;
        stack.push({
          nodeId: child.nodeId,
          depth: depth + 1,
          path: child.path,
          parentVisitIdx: visitIdx,
        });
      }
    } else if (kind === NodeKind.Sequence) {
      const children: NodeId[] = [];
      for (const child of reader.childrenOf(nodeId)) children.push(child);
      const childCount = children.length;
      accumulatedBytes += 2 + Math.max(0, childCount - 1);
      if (childCount === 0) {
        emptyContainers.push({ nodeId, kind: 'array', path });
      }
      containers.push({
        nodeId,
        kind: 'array',
        path,
        childCount,
        visitIdx,
      });

      for (let i = childCount - 1; i >= 0; i--) {
        const childId = children[i]!;
        if (childId === NONE_ID) continue;
        stack.push({
          nodeId: childId,
          depth: depth + 1,
          path: `${path}[${i}]`,
          parentVisitIdx: visitIdx,
        });
      }
    }
  }

  for (let i = parentVisitIdx.length - 1; i >= 0; i--) {
    const parent = parentVisitIdx[i]!;
    if (parent >= 0) {
      subtreeSize[parent] = (subtreeSize[parent] ?? 0) + (subtreeSize[i] ?? 0);
    }
  }

  const depthHistogram: DepthBucket[] = [];
  const sortedDepths = [...depthCounts.keys()].sort((a, b) => a - b);
  for (const depth of sortedDepths) {
    depthHistogram.push({ depth, count: depthCounts.get(depth) ?? 0 });
  }

  const ranked: SubtreeRankEntry[] = [];
  for (const container of containers) {
    if (container.nodeId === rootId) continue;
    ranked.push({
      nodeId: container.nodeId,
      path: container.path,
      kind: container.kind,
      descendantCount: (subtreeSize[container.visitIdx] ?? 1) - 1,
      childCount: container.childCount,
    });
  }
  ranked.sort((a, b) => {
    if (b.descendantCount !== a.descendantCount) {
      return b.descendantCount - a.descendantCount;
    }
    if (b.childCount !== a.childCount) {
      return b.childCount - a.childCount;
    }
    return a.nodeId - b.nodeId;
  });
  const topSubtrees = ranked.slice(0, 5);

  const sourceByteLength = reader.sourceBytes.byteLength;
  const estimatedBytes =
    reader.overlay.patches.size === 0 && sourceByteLength > 0
      ? sourceByteLength
      : accumulatedBytes;

  return {
    totalNodes,
    maxDepth,
    estimatedBytes,
    typeCounts,
    depthHistogram,
    topSubtrees,
    duplicateKeys,
    emptyContainers,
  };
}
