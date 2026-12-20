import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type CellCoord,
  type DocStore,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
  type SerializedSubtree,
  type Step,
  type Transaction,
} from '@typetree/core';
import type { TransformContext, TransformPlugin } from '@typetree/plugin-sdk';
import {
  allocJsonKeySubtree,
  buildJsonSubtreeFromValue,
  childIdsOf,
  computeJsonPath,
  encodeJsonStringLiteral,
  isJsonArray,
  isJsonBigIntLexeme,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
} from '../contracts.js';
import {
  filterTopLevelNodes,
  resolveCellSelectionNodeIds,
} from './operations.js';

export interface JsTransformEvalContext {
  readonly key?: string;
  readonly index: number;
  readonly path: string;
  readonly root: unknown;
}

export interface JsTransformResult {
  readonly tx: Transaction | null;
  readonly transformedCount: number;
  readonly error?: string;
}

type CompiledTransform = (
  value: unknown,
  context: JsTransformEvalContext,
) => unknown;

const TRANSFORM_PARAM_NAMES = [
  'v',
  'value',
  'ctx',
  'key',
  'index',
  'path',
  'root',
] as const;

function compileTransformExpression(expr: string): CompiledTransform {
  const trimmed = expr.trim();
  if (trimmed.length === 0) {
    throw new Error('Transform expression must not be empty');
  }

  const params: string[] = [...TRANSFORM_PARAM_NAMES];
  let fn: Function;
  try {
    fn = new Function(
      ...params,
      '"use strict"; return (\n' + trimmed + '\n);',
    );
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    fn = new Function(
      ...params,
      '"use strict";\n' + trimmed,
    );
  }

  return (value: unknown, context: JsTransformEvalContext): unknown => {
    const result: unknown = fn(
      value,
      value,
      context,
      context.key,
      context.index,
      context.path,
      context.root,
    );
    return result;
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function evaluateJsTransformExpression(
  expr: string,
  value: unknown,
  context: JsTransformEvalContext,
): unknown {
  const runner = compileTransformExpression(expr);
  return runner(value, context);
}

type PrimitiveTransformValue =
  | null
  | undefined
  | boolean
  | number
  | bigint
  | string;

function isPrimitiveTransformValue(
  value: unknown,
): value is PrimitiveTransformValue {
  return (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'string'
  );
}

interface EncodedScalar {
  readonly value: string;
  readonly subKind: ScalarSubKind;
}

function encodeScalarPrimitive(value: PrimitiveTransformValue): EncodedScalar {
  if (value === null || value === undefined) {
    return { value: 'null', subKind: ScalarSubKind.Null };
  }
  if (typeof value === 'string') {
    return {
      value: encodeJsonStringLiteral(value),
      subKind: ScalarSubKind.String,
    };
  }
  if (typeof value === 'boolean') {
    return value
      ? { value: 'true', subKind: ScalarSubKind.BoolTrue }
      : { value: 'false', subKind: ScalarSubKind.BoolFalse };
  }
  if (typeof value === 'bigint') {
    const raw = value.toString();
    return {
      value: raw,
      subKind: isJsonBigIntLexeme(raw)
        ? ScalarSubKind.BigInt
        : ScalarSubKind.Number,
    };
  }
  if (!Number.isFinite(value)) {
    return { value: 'null', subKind: ScalarSubKind.Null };
  }
  return {
    value: Object.is(value, -0) ? '0' : String(value),
    subKind: ScalarSubKind.Number,
  };
}

function remapCellCoord(
  coord: CellCoord,
  replacedIds: ReadonlyMap<NodeId, NodeId>,
): CellCoord {
  if (coord.cellNodeId === undefined) return { ...coord };
  const next = replacedIds.get(coord.cellNodeId);
  if (next === undefined) return { ...coord };
  return { ...coord, cellNodeId: next };
}

function remapSelection(
  selection: SemanticSelection | null,
  targets: readonly NodeId[],
  replacedIds: ReadonlyMap<NodeId, NodeId>,
  replacedWithContainer: ReadonlySet<NodeId>,
  nextRawLengths: ReadonlyMap<NodeId, number>,
): SemanticSelection | null {
  if (selection === null) return null;
  switch (selection.type) {
    case 'nodes': {
      const nodeIds = targets.map((id) => replacedIds.get(id) ?? id);
      const first = nodeIds[0];
      const last = nodeIds[nodeIds.length - 1];
      if (first === undefined || last === undefined) return null;
      const targetSet = new Set(targets);
      const anchorId = targetSet.has(selection.anchorId)
        ? (replacedIds.get(selection.anchorId) ?? selection.anchorId)
        : first;
      const focusId = targetSet.has(selection.focusId)
        ? (replacedIds.get(selection.focusId) ?? selection.focusId)
        : last;
      const out: NodeSelection = {
        type: 'nodes',
        anchorId,
        focusId,
        nodeIds,
      };
      return out;
    }
    case 'cells':
      return {
        type: 'cells',
        containerId: selection.containerId,
        anchor: remapCellCoord(selection.anchor, replacedIds),
        focus: remapCellCoord(selection.focus, replacedIds),
      };
    case 'text': {
      const nodeId = replacedIds.get(selection.nodeId) ?? selection.nodeId;
      if (replacedWithContainer.has(nodeId)) {
        return {
          type: 'nodes',
          anchorId: nodeId,
          focusId: nodeId,
          nodeIds: [nodeId],
        };
      }
      const maxLen =
        nextRawLengths.get(nodeId) ??
        nextRawLengths.get(selection.nodeId);
      const anchorOffset =
        maxLen !== undefined
          ? Math.min(selection.anchorOffset, maxLen)
          : selection.anchorOffset;
      const focusOffset =
        maxLen !== undefined
          ? Math.min(selection.focusOffset, maxLen)
          : selection.focusOffset;
      return {
        type: 'text',
        nodeId,
        anchorOffset,
        focusOffset,
      };
    }
    case 'slot':
      return selection;
  }
}

export function buildJsTransformTransaction(
  store: DocStore,
  selection: SemanticSelection | null,
  expression: string,
): JsTransformResult {
  let runner: CompiledTransform;
  try {
    runner = compileTransformExpression(expression);
  } catch (err) {
    return { tx: null, transformedCount: 0, error: errorMessage(err) };
  }

  const reader = store.reader;

  let targets: NodeId[];
  if (selection === null) {
    const rootId = reader.rootId;
    targets =
      rootId !== NONE_ID && reader.exists(rootId) ? [rootId] : [];
  } else if (selection.type === 'slot') {
    return {
      tx: null,
      transformedCount: 0,
      error: 'Cannot run JS transform on an empty slot',
    };
  } else if (selection.type === 'nodes') {
    targets = filterTopLevelNodes(reader, selection.nodeIds);
  } else if (selection.type === 'cells') {
    targets = resolveCellSelectionNodeIds(reader, selection);
  } else {
    targets = reader.exists(selection.nodeId) ? [selection.nodeId] : [];
  }

  if (targets.length === 0) {
    return {
      tx: null,
      transformedCount: 0,
      error: 'No nodes selected for JS transform',
    };
  }

  const rootValue = materializeJsonValue(reader, reader.rootId);
  const steps: Step[] = [];
  const replacedIds = new Map<NodeId, NodeId>();
  const replacedWithContainer = new Set<NodeId>();
  const nextRawLengths = new Map<NodeId, number>();

  for (let i = 0; i < targets.length; i++) {
    const nodeId = targets[i]!;
    const parentId = reader.parent(nodeId);

    let key: string | undefined;
    let index = i;
    if (parentId !== NONE_ID && reader.exists(parentId)) {
      if (isJsonObject(reader, parentId)) {
        const pair = mappingPairsOf(reader, parentId).find(
          (p) => p.keyId === nodeId || p.valueId === nodeId,
        );
        if (pair !== undefined) {
          key = pair.key;
          index = pair.pairIndex;
        }
      } else if (isJsonArray(reader, parentId)) {
        const kids = childIdsOf(reader, parentId);
        const idx = kids.indexOf(nodeId);
        if (idx >= 0) index = idx;
      }
    }

    const path = computeJsonPath(reader, nodeId);
    const context: JsTransformEvalContext = {
      ...(key !== undefined ? { key } : {}),
      index,
      path,
      root: rootValue,
    };

    const isKey = (reader.flags(nodeId) & FLAG_IS_KEY) !== 0;
    const currentVal = isKey
      ? readJsonKey(reader, nodeId)
      : materializeJsonValue(reader, nodeId);

    let nextVal: unknown;
    try {
      nextVal = runner(currentVal, context);
    } catch (err) {
      return {
        tx: null,
        transformedCount: 0,
        error: errorMessage(err),
      };
    }

    if (isKey) {
      const value = String(nextVal ?? '');
      steps.push({
        type: 'SetScalar',
        nodeId,
        value,
        subKind: ScalarSubKind.String,
      });
      nextRawLengths.set(nodeId, value.length);
      continue;
    }

    if (
      reader.kind(nodeId) === NodeKind.Scalar &&
      isPrimitiveTransformValue(nextVal)
    ) {
      const encoded = encodeScalarPrimitive(nextVal);
      steps.push({
        type: 'SetScalar',
        nodeId,
        value: encoded.value,
        subKind: encoded.subKind,
      });
      nextRawLengths.set(nodeId, encoded.value.length);
      continue;
    }

    if (parentId !== NONE_ID) {
      const newSub = buildJsonSubtreeFromValue(store, nextVal);
      const childIdx = childIdsOf(reader, parentId).indexOf(nodeId);
      if (childIdx < 0) {
        return {
          tx: null,
          transformedCount: 0,
          error: 'Target node not found in parent',
        };
      }
      steps.push({
        type: 'SpliceChildren',
        parentId,
        index: childIdx,
        deleteCount: 1,
        insert: [newSub],
      });
      replacedIds.set(nodeId, newSub.id);
      if (newSub.kind !== NodeKind.Scalar) {
        replacedWithContainer.add(newSub.id);
      }
      nextRawLengths.set(
        newSub.id,
        typeof newSub.raw === 'string' ? newSub.raw.length : 0,
      );
      continue;
    }

    if (isJsonArray(reader, nodeId) && Array.isArray(nextVal)) {
      const children: SerializedSubtree[] = [];
      for (let k = 0; k < nextVal.length; k++) {
        children.push(buildJsonSubtreeFromValue(store, nextVal[k]));
      }
      steps.push({
        type: 'SpliceChildren',
        parentId: nodeId,
        index: 0,
        deleteCount: reader.childCount(nodeId),
        insert: children,
      });
      continue;
    }

    if (
      isJsonObject(reader, nodeId) &&
      nextVal !== null &&
      typeof nextVal === 'object' &&
      !Array.isArray(nextVal)
    ) {
      const record = nextVal as Record<string, unknown>;
      const children: SerializedSubtree[] = [];
      for (const k of Object.keys(record)) {
        children.push(
          allocJsonKeySubtree(store, k),
          buildJsonSubtreeFromValue(store, record[k]),
        );
      }
      steps.push({
        type: 'SpliceChildren',
        parentId: nodeId,
        index: 0,
        deleteCount: reader.childCount(nodeId),
        insert: children,
      });
      continue;
    }

    return {
      tx: null,
      transformedCount: 0,
      error: 'Cannot change root container kind in-place',
    };
  }

  const selectionAfter = remapSelection(
    selection,
    targets,
    replacedIds,
    replacedWithContainer,
    nextRawLengths,
  );

  return {
    tx: {
      steps,
      selectionBefore: selection,
      selectionAfter,
      label: 'JS Transform',
      origin: 'json.js-transform',
    },
    transformedCount: targets.length,
  };
}

export const jsonJsTransformPlugin: TransformPlugin = {
  id: 'typetree.json.js-transform',
  labelKey: 'json.transform.js.label',
  descriptionKey: 'json.transform.js.description',
  canApply(ctx: TransformContext): boolean {
    const rootId = ctx.reader.rootId;
    return (
      rootId !== NONE_ID &&
      ctx.reader.exists(rootId) &&
      (ctx.selection === null || ctx.selection.type !== 'slot')
    );
  },
  buildTransaction(ctx: TransformContext): Transaction | null {
    const expression = ctx.params?.expression;
    if (typeof expression !== 'string' || expression.trim().length === 0) {
      return null;
    }
    return buildJsTransformTransaction(
      ctx.store,
      ctx.selection,
      expression,
    ).tx;
  },
};
