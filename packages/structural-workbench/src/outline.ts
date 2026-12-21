import {
  FLAG_IS_KEY,
  NONE_ID,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import {
  childIdsOf,
  computeNodePath,
  isErrorNode,
  isMappingNode,
  isSequenceNode,
  mappingPairsOf,
  readScalarText,
} from './structural-reader.js';

export interface DocumentOutlineItem {
  readonly nodeId: NodeId;
  readonly parentId: NodeId | null;
  readonly label: string;
  readonly kind: 'object' | 'array' | 'scalar' | 'error';
  readonly depth: number;
  readonly childCount: number;
  readonly path: string;
  readonly hasChildren: boolean;
}

const MAX_OUTLINE_DEPTH = 6;
const MAX_LABEL_CHARS = 60;

function truncateLabel(text: string): string {
  if (text.length <= MAX_LABEL_CHARS) return text;
  return `${text.slice(0, MAX_LABEL_CHARS)}…`;
}

function scalarLabel(reader: DocReader, nodeId: NodeId): string {
  if (reader.kind(nodeId) === 0) return '';
  const scalarText = readScalarText(reader, nodeId);
  if (scalarText.length > 0) return truncateLabel(scalarText);
  const raw = reader.rawText(nodeId);
  return truncateLabel(raw);
}

/**
 * Builds a DFS outline for any Tape-backed document. Container roots are
 * flattened into their top-level members (depth 1); scalar roots appear as a
 * single depth-0 entry labelled `$`.
 */
export function buildDocumentOutline(
  reader: DocReader,
  maxItems = 500,
): readonly DocumentOutlineItem[] {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) return [];
  const limit = Number.isFinite(maxItems)
    ? Math.max(0, Math.floor(maxItems))
    : 500;
  if (limit === 0) return [];

  const items: DocumentOutlineItem[] = [];

  const pushNode = (
    id: NodeId,
    depth: number,
    label: string,
    parentId: NodeId | null,
  ): void => {
    if (items.length >= limit || depth > MAX_OUTLINE_DEPTH) return;
    if (id === NONE_ID || !reader.exists(id)) return;
    if ((reader.flags(id) & FLAG_IS_KEY) !== 0) return;

    const isErr = isErrorNode(reader, id);
    const isObj = isMappingNode(reader, id);
    const isArr = isSequenceNode(reader, id);
    const childCount = isObj
      ? mappingPairsOf(reader, id).length
      : isArr
        ? childIdsOf(reader, id).length
        : 0;
    const hasChildren = (isObj || isArr) && childCount > 0;
    const kind: DocumentOutlineItem['kind'] = isErr
      ? 'error'
      : isObj
        ? 'object'
        : isArr
          ? 'array'
          : 'scalar';
    const displayLabel =
      label.length > 0
        ? label
        : isObj || isArr
          ? ''
          : scalarLabel(reader, id);

    items.push({
      nodeId: id,
      parentId,
      label: displayLabel,
      kind,
      depth,
      childCount,
      path: computeNodePath(reader, id),
      hasChildren,
    });

    if (depth >= MAX_OUTLINE_DEPTH || items.length >= limit) return;
    if (isObj) {
      for (const pair of mappingPairsOf(reader, id)) {
        if (items.length >= limit) break;
        pushNode(pair.valueId, depth + 1, pair.key, id);
      }
    } else if (isArr) {
      const kids = childIdsOf(reader, id);
      for (let index = 0; index < kids.length; index++) {
        if (items.length >= limit) break;
        pushNode(kids[index]!, depth + 1, `[${index}]`, id);
      }
    }
  };

  if (isMappingNode(reader, rootId)) {
    for (const pair of mappingPairsOf(reader, rootId)) {
      if (items.length >= limit) break;
      pushNode(pair.valueId, 1, pair.key, null);
    }
  } else if (isSequenceNode(reader, rootId)) {
    const kids = childIdsOf(reader, rootId);
    for (let index = 0; index < kids.length; index++) {
      if (items.length >= limit) break;
      pushNode(kids[index]!, 1, `[${index}]`, null);
    }
  } else {
    pushNode(rootId, 0, '$', null);
  }

  return items;
}
