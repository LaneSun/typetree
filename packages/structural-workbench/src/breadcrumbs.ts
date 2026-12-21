import {
  FLAG_IS_KEY,
  NONE_ID,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import {
  childIdsOf,
  isErrorNode,
  isMappingNode,
  isSequenceNode,
  mappingPairsOf,
} from './structural-reader.js';

export interface StructuralBreadcrumbSegment {
  readonly id: string;
  readonly nodeId: NodeId;
  readonly label: string;
  readonly kind: 'root' | 'object' | 'array' | 'key' | 'scalar' | 'error';
  readonly hasSiblings: boolean;
}

export interface StructuralBreadcrumbSibling {
  readonly id: string;
  readonly nodeId: NodeId;
  readonly label: string;
  readonly active: boolean;
}

const DEFAULT_ROOT_LABEL = '$';
const DEFAULT_MAX_SIBLINGS = 200;

function segmentKind(
  reader: DocReader,
  nodeId: NodeId,
  isRoot: boolean,
): StructuralBreadcrumbSegment['kind'] {
  if (isRoot) return 'root';
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) return 'key';
  if (isErrorNode(reader, nodeId)) return 'error';
  if (isMappingNode(reader, nodeId)) return 'object';
  if (isSequenceNode(reader, nodeId)) return 'array';
  return 'scalar';
}

function labelForNode(
  reader: DocReader,
  nodeId: NodeId,
  isRoot: boolean,
  rootLabel: string,
): string {
  if (isRoot) return rootLabel;
  const parentId = reader.parent(nodeId);
  if (parentId === NONE_ID || !reader.exists(parentId)) {
    return `#${nodeId}`;
  }
  if (isMappingNode(reader, parentId)) {
    const found = mappingPairsOf(reader, parentId).find(
      (pair) => pair.valueId === nodeId || pair.keyId === nodeId,
    );
    return found?.key ?? '[?]';
  }
  if (isSequenceNode(reader, parentId)) {
    const kids = childIdsOf(reader, parentId);
    const index = kids.indexOf(nodeId);
    return `[${index >= 0 ? index : 0}]`;
  }
  return `#${nodeId}`;
}

function hasSiblingNodes(reader: DocReader, nodeId: NodeId): boolean {
  const parentId = reader.parent(nodeId);
  if (parentId === NONE_ID || !reader.exists(parentId)) return false;
  if (isMappingNode(reader, parentId)) {
    return mappingPairsOf(reader, parentId).length > 1;
  }
  if (isSequenceNode(reader, parentId)) {
    return childIdsOf(reader, parentId).length > 1;
  }
  return false;
}

export function buildBreadcrumbTrail(
  reader: DocReader,
  nodeId: NodeId,
  rootLabel = DEFAULT_ROOT_LABEL,
): readonly StructuralBreadcrumbSegment[] {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) return [];
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return [];

  const chain: NodeId[] = [];
  let current = nodeId;
  let guard = 0;
  while (current !== NONE_ID && current !== rootId && guard++ < 100_000) {
    chain.push(current);
    const parentId = reader.parent(current);
    if (parentId === NONE_ID || parentId === current) break;
    current = parentId;
  }
  if (current === rootId) chain.push(rootId);
  chain.reverse();

  if (chain.length === 0) return [];

  return chain.map((id) => {
    const isRoot = id === rootId;
    return {
      id: String(id),
      nodeId: id,
      label: labelForNode(reader, id, isRoot, rootLabel),
      kind: segmentKind(reader, id, isRoot),
      hasSiblings: isRoot ? false : hasSiblingNodes(reader, id),
    };
  });
}

export function buildBreadcrumbSiblings(
  reader: DocReader,
  nodeId: NodeId,
  maxSiblings = DEFAULT_MAX_SIBLINGS,
): readonly StructuralBreadcrumbSibling[] {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) return [];
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return [];
  const limit = Number.isFinite(maxSiblings)
    ? Math.max(0, Math.floor(maxSiblings))
    : DEFAULT_MAX_SIBLINGS;
  if (limit === 0) return [];

  if (nodeId === rootId) {
    return [
      {
        id: String(rootId),
        nodeId: rootId,
        label: DEFAULT_ROOT_LABEL,
        active: true,
      },
    ];
  }

  const parentId = reader.parent(nodeId);
  if (parentId === NONE_ID || !reader.exists(parentId)) return [];

  if (isMappingNode(reader, parentId)) {
    return mappingPairsOf(reader, parentId)
      .slice(0, limit)
      .map((pair) => ({
        id: String(pair.valueId),
        nodeId: pair.valueId,
        label: pair.key,
        active: pair.valueId === nodeId || pair.keyId === nodeId,
      }));
  }
  if (isSequenceNode(reader, parentId)) {
    return childIdsOf(reader, parentId)
      .slice(0, limit)
      .map((childId, index) => ({
        id: String(childId),
        nodeId: childId,
        label: `[${index}]`,
        active: childId === nodeId,
      }));
  }
  return [];
}
