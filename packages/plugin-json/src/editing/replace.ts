import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocStore,
  type NodeId,
  type Step,
  type Transaction,
} from '@typetree/core';
import {
  encodeJsonStringLiteral,
  isJsonBigIntLexeme,
  isValidJsonNumber,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  type JsonSearchMatch,
} from '../contracts.js';

export interface JsonReplaceOptions {
  readonly query: string;
  readonly replacement: string;
  readonly caseSensitive?: boolean;
  readonly regex?: boolean;
  readonly preserveType?: boolean; // default true
  readonly scope?: 'all' | 'keys' | 'values';
}

export interface JsonReplaceResult {
  readonly tx: Transaction | null;
  readonly replacedCount: number;
  readonly skippedCount: number;
  readonly error?: string;
}

export function buildReplaceMatchesTransaction(
  store: DocStore,
  matches: readonly JsonSearchMatch[],
  options: JsonReplaceOptions,
): JsonReplaceResult {
  if (options.query.length === 0 || matches.length === 0) {
    return { tx: null, replacedCount: 0, skippedCount: 0 };
  }

  const re = compileReplaceRegex(options);
  if (re instanceof Error) {
    return {
      tx: null,
      replacedCount: 0,
      skippedCount: 0,
      error: re.message,
    };
  }

  const reader = store.reader;
  const scope = options.scope ?? 'all';
  const preserveType = options.preserveType !== false;
  const seen = new Set<NodeId>();
  const steps: Step[] = [];
  let replacedCount = 0;
  let skippedCount = 0;

  for (const match of matches) {
    const nodeId = match.nodeId;
    if (seen.has(nodeId)) continue;
    seen.add(nodeId);

    if (nodeId === NONE_ID || !reader.exists(nodeId)) {
      skippedCount++;
      continue;
    }

    const isKey = (reader.flags(nodeId) & FLAG_IS_KEY) !== 0;
    if (scope === 'keys' && !isKey) {
      skippedCount++;
      continue;
    }
    if (scope === 'values' && isKey) {
      skippedCount++;
      continue;
    }
    if (!isKey && reader.kind(nodeId) !== NodeKind.Scalar) {
      skippedCount++;
      continue;
    }

    const origSub = reader.subKind(nodeId);
    let currentText: string;
    if (isKey) {
      currentText = readJsonKey(reader, nodeId);
    } else if (origSub === ScalarSubKind.String) {
      currentText = readJsonString(reader, nodeId);
    } else if (origSub === ScalarSubKind.Null) {
      currentText = 'null';
    } else if (origSub === ScalarSubKind.BoolTrue) {
      currentText = 'true';
    } else if (origSub === ScalarSubKind.BoolFalse) {
      currentText = 'false';
    } else {
      currentText = readJsonNumberRaw(reader, nodeId);
    }

    re.lastIndex = 0;
    if (!re.test(currentText)) {
      skippedCount++;
      continue;
    }

    re.lastIndex = 0;
    const nextText =
      options.regex === true
        ? currentText.replace(re, options.replacement)
        : currentText.replace(re, () => options.replacement);

    if (isKey) {
      if (nextText === currentText) {
        skippedCount++;
        continue;
      }
      steps.push({
        type: 'SetScalar',
        nodeId,
        value: nextText,
        subKind: ScalarSubKind.String,
      });
      replacedCount++;
      continue;
    }

    if (origSub === ScalarSubKind.String) {
      if (nextText === currentText) {
        skippedCount++;
        continue;
      }
      steps.push({
        type: 'SetScalar',
        nodeId,
        value: encodeJsonStringLiteral(nextText),
        subKind: ScalarSubKind.String,
      });
      replacedCount++;
      continue;
    }

    let nextSubKind: ScalarSubKind;
    let nextRaw: string;
    if (preserveType) {
      const trimmed = nextText.trim();
      if (trimmed === 'null') {
        nextSubKind = ScalarSubKind.Null;
        nextRaw = 'null';
      } else if (trimmed === 'true') {
        nextSubKind = ScalarSubKind.BoolTrue;
        nextRaw = 'true';
      } else if (trimmed === 'false') {
        nextSubKind = ScalarSubKind.BoolFalse;
        nextRaw = 'false';
      } else if (isValidJsonNumber(trimmed)) {
        nextSubKind = isJsonBigIntLexeme(trimmed)
          ? ScalarSubKind.BigInt
          : ScalarSubKind.Number;
        nextRaw = trimmed;
      } else {
        nextSubKind = ScalarSubKind.String;
        nextRaw = encodeJsonStringLiteral(nextText);
      }
    } else {
      nextSubKind = ScalarSubKind.String;
      nextRaw = encodeJsonStringLiteral(nextText);
    }

    if (
      nextSubKind === origSub &&
      nextRaw === reader.rawText(nodeId)
    ) {
      skippedCount++;
      continue;
    }

    steps.push({
      type: 'SetScalar',
      nodeId,
      value: nextRaw,
      subKind: nextSubKind,
    });
    replacedCount++;
  }

  if (steps.length === 0) {
    return { tx: null, replacedCount: 0, skippedCount };
  }

  const currentSel = store.selection.peek();
  return {
    tx: {
      steps,
      selectionBefore: currentSel,
      selectionAfter: currentSel,
      label: replacedCount === 1 ? 'Replace' : `Replace (${replacedCount})`,
      origin: 'json.replace',
      addToHistory: true,
    },
    replacedCount,
    skippedCount,
  };
}

function compileReplaceRegex(options: JsonReplaceOptions): RegExp | Error {
  const flags = options.caseSensitive === true ? 'g' : 'gi';
  const pattern =
    options.regex === true
      ? options.query
      : options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}
