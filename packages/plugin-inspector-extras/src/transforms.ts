import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
  type SemanticSelection,
  type SetScalarStep,
  type TransformContext,
  type TransformPlugin,
  type Transaction,
} from '@typetree/plugin-sdk';
import {
  decodeBase64Utf8,
  decodeTimestamp,
  encodeBase64Utf8,
  unquoteScalarString,
} from './decoders.js';

function validateScalarTarget(reader: DocReader, nodeId: NodeId): NodeId {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return NONE_ID;
  if (reader.kind(nodeId) !== NodeKind.Scalar) return NONE_ID;
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) return NONE_ID;
  return nodeId;
}

function lookupMappingValue(
  reader: DocReader,
  rowId: NodeId,
  colKey: string,
): NodeId {
  if (
    rowId === NONE_ID ||
    !reader.exists(rowId) ||
    reader.kind(rowId) !== NodeKind.Mapping
  ) {
    return NONE_ID;
  }
  let current = reader.firstChild(rowId);
  while (current !== NONE_ID) {
    const next = reader.nextSibling(current);
    if ((reader.flags(current) & FLAG_IS_KEY) !== 0) {
      const keyText =
        reader.keyOf(current) ?? unquoteScalarString(reader.rawText(current));
      if (keyText === colKey) return next;
      current = next !== NONE_ID ? reader.nextSibling(next) : NONE_ID;
    } else {
      current = next;
    }
  }
  return NONE_ID;
}

export function resolveSelectedScalarNodeId(
  reader: DocReader,
  selection: SemanticSelection | null,
): NodeId {
  if (selection === null) return NONE_ID;
  let candidate: NodeId = NONE_ID;
  switch (selection.type) {
    case 'nodes':
      candidate =
        selection.focusId !== NONE_ID
          ? selection.focusId
          : (selection.nodeIds[0] ?? NONE_ID);
      break;
    case 'text':
      candidate = selection.nodeId;
      break;
    case 'cells': {
      const cellNodeId = selection.focus.cellNodeId;
      if (cellNodeId !== undefined && cellNodeId !== NONE_ID) {
        candidate = cellNodeId;
      } else {
        candidate = lookupMappingValue(
          reader,
          selection.focus.rowId,
          selection.focus.colKey,
        );
      }
      break;
    }
    case 'slot':
      candidate = NONE_ID;
      break;
  }
  return validateScalarTarget(reader, candidate);
}

function selectedStringValue(
  ctx: TransformContext,
): { nodeId: NodeId; text: string } | null {
  const nodeId = resolveSelectedScalarNodeId(ctx.reader, ctx.selection);
  if (nodeId === NONE_ID) return null;
  if (ctx.reader.subKind(nodeId) !== ScalarSubKind.String) return null;
  const text = unquoteScalarString(ctx.reader.rawText(nodeId));
  return { nodeId, text };
}

function selectedTimestampValue(
  ctx: TransformContext,
): { nodeId: NodeId; raw: string } | null {
  const nodeId = resolveSelectedScalarNodeId(ctx.reader, ctx.selection);
  if (nodeId === NONE_ID) return null;
  const subKind = ctx.reader.subKind(nodeId);
  const rawText = ctx.reader.rawText(nodeId);
  if (subKind === ScalarSubKind.String) {
    return { nodeId, raw: unquoteScalarString(rawText) };
  }
  if (
    subKind === ScalarSubKind.Number ||
    subKind === ScalarSubKind.BigInt
  ) {
    return { nodeId, raw: rawText.trim() };
  }
  return null;
}

export const inspectorExtrasBase64DecodeTransform: TransformPlugin = {
  id: 'typetree.inspector-extras.base64-decode',
  labelKey: 'inspectorExtras.transform.base64Decode',
  canApply(ctx: TransformContext): boolean {
    const selected = selectedStringValue(ctx);
    if (selected === null) return false;
    return decodeBase64Utf8(selected.text) !== null;
  },
  buildTransaction(ctx: TransformContext): Transaction | null {
    const selected = selectedStringValue(ctx);
    if (selected === null) return null;
    const insight = decodeBase64Utf8(selected.text);
    if (insight === null) return null;
    const step: SetScalarStep = {
      type: 'SetScalar',
      nodeId: selected.nodeId,
      value: JSON.stringify(insight.decoded),
      subKind: ScalarSubKind.String,
    };
    return {
      steps: [step],
      label: 'Decode Base64',
      origin: 'inspector-extras',
    };
  },
};

export const inspectorExtrasBase64EncodeTransform: TransformPlugin = {
  id: 'typetree.inspector-extras.base64-encode',
  labelKey: 'inspectorExtras.transform.base64Encode',
  canApply(ctx: TransformContext): boolean {
    return selectedStringValue(ctx) !== null;
  },
  buildTransaction(ctx: TransformContext): Transaction | null {
    const selected = selectedStringValue(ctx);
    if (selected === null) return null;
    const encoded = encodeBase64Utf8(selected.text);
    const step: SetScalarStep = {
      type: 'SetScalar',
      nodeId: selected.nodeId,
      value: JSON.stringify(encoded),
      subKind: ScalarSubKind.String,
    };
    return {
      steps: [step],
      label: 'Encode Base64',
      origin: 'inspector-extras',
    };
  },
};

export const inspectorExtrasTimestampToggleTransform: TransformPlugin = {
  id: 'typetree.inspector-extras.timestamp-toggle',
  labelKey: 'inspectorExtras.transform.timestampToggle',
  canApply(ctx: TransformContext): boolean {
    const selected = selectedTimestampValue(ctx);
    if (selected === null) return false;
    return decodeTimestamp(selected.raw) !== null;
  },
  buildTransaction(ctx: TransformContext): Transaction | null {
    const selected = selectedTimestampValue(ctx);
    if (selected === null) return null;
    const insight = decodeTimestamp(selected.raw);
    if (insight === null) return null;
    let step: SetScalarStep;
    if (
      insight.sourceFormat === 'unix-s' ||
      insight.sourceFormat === 'unix-ms'
    ) {
      step = {
        type: 'SetScalar',
        nodeId: selected.nodeId,
        value: JSON.stringify(insight.utcIso),
        subKind: ScalarSubKind.String,
      };
    } else {
      step = {
        type: 'SetScalar',
        nodeId: selected.nodeId,
        value: String(insight.unixSeconds),
        subKind: ScalarSubKind.Number,
      };
    }
    return {
      steps: [step],
      label: 'Toggle Timestamp',
      origin: 'inspector-extras',
    };
  },
};

export const ALL_INSPECTOR_EXTRAS_TRANSFORMS: readonly TransformPlugin[] =
  Object.freeze([
    inspectorExtrasBase64DecodeTransform,
    inspectorExtrasBase64EncodeTransform,
    inspectorExtrasTimestampToggleTransform,
  ]);
