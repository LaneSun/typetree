import { NONE_ID, NodeKind, type DocReader, type NodeId } from '@typetree/core';
import {
  buildBreadcrumbSiblings,
  buildBreadcrumbTrail,
  buildDocumentOutline,
  type DocumentOutlineItem,
} from '@typetree/structural-workbench';
import { isJsonArray, isJsonError, isJsonObject } from '@typetree/plugin-json';
import type {
  BreadcrumbSegmentView,
  BreadcrumbSiblingView,
} from '@typetree/ui-shell';

export function buildWorkbenchOutline(
  reader: DocReader,
): readonly DocumentOutlineItem[] {
  return buildDocumentOutline(reader, 500);
}

export function buildWorkbenchBreadcrumbs(
  reader: DocReader,
  drillRoot: NodeId,
  target: NodeId,
): readonly BreadcrumbSegmentView[] {
  if (drillRoot === NONE_ID || !reader.exists(drillRoot)) return [];
  if (target === NONE_ID || !reader.exists(target)) return [];
  const trail = buildBreadcrumbTrail(reader, target);
  const drillIndex = trail.findIndex((segment) => segment.nodeId === drillRoot);
  const scoped = drillIndex >= 0 ? trail.slice(drillIndex) : trail;
  return scoped.map((segment) => {
    const nodeId = segment.nodeId;
    const kind = reader.kind(nodeId);
    const isErr = kind === NodeKind.Error || isJsonError(reader, nodeId);
    const jsonObject = isJsonObject(reader, nodeId);
    const jsonArray = isJsonArray(reader, nodeId);
    const kindLabel: BreadcrumbSegmentView['kind'] = isErr
      ? 'error'
      : jsonObject
        ? 'object'
        : jsonArray
          ? 'array'
          : 'scalar';
    const childCount = jsonObject
      ? Math.floor(reader.childCount(nodeId) / 2)
      : jsonArray
        ? reader.childCount(nodeId)
        : undefined;
    return {
      id: segment.id,
      label: segment.label,
      kind: kindLabel,
      isDrillRoot: nodeId === drillRoot,
      ...(childCount !== undefined ? { childCount } : {}),
    };
  });
}

export function getWorkbenchBreadcrumbSiblings(
  reader: DocReader,
  nodeId: NodeId,
): readonly BreadcrumbSiblingView[] {
  return buildBreadcrumbSiblings(reader, nodeId).map((sibling) => ({
    id: sibling.id,
    label: sibling.label,
    active: sibling.active,
  }));
}
