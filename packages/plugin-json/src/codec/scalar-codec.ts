import {
  FLAG_IS_KEY,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import {
  encodeJsonStringLiteral,
  isJsonBigIntLexeme,
  isValidJsonNumber,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
} from '../contracts.js';

export type ScalarParseMode =
  | 'auto'
  | 'strict-number'
  | 'strict-boolean'
  | 'string-only';

export interface ParsedScalarResult {
  readonly ok: true;
  readonly subKind: ScalarSubKind;
  readonly raw: string;
  readonly value: unknown;
}

export interface ScalarParseError {
  readonly ok: false;
  readonly error: string;
}

export type ScalarParseOutcome = ParsedScalarResult | ScalarParseError;

export interface KeyValidationResult {
  readonly ok: boolean;
  readonly key: string;
  readonly error?: string;
}

function parseStrictNumber(input: string): ScalarParseOutcome {
  const trimmed = input.trim();
  if (!isValidJsonNumber(trimmed)) {
    return { ok: false, error: 'Invalid JSON number' };
  }
  if (isJsonBigIntLexeme(trimmed)) {
    return {
      ok: true,
      subKind: ScalarSubKind.BigInt,
      raw: trimmed,
      value: BigInt(trimmed),
    };
  }
  return {
    ok: true,
    subKind: ScalarSubKind.Number,
    raw: trimmed,
    value: Number(trimmed),
  };
}

function parseStrictBoolean(input: string): ScalarParseOutcome {
  const normalized = input.trim().toLowerCase();
  if (normalized === 'true') {
    return {
      ok: true,
      subKind: ScalarSubKind.BoolTrue,
      raw: 'true',
      value: true,
    };
  }
  if (normalized === 'false') {
    return {
      ok: true,
      subKind: ScalarSubKind.BoolFalse,
      raw: 'false',
      value: false,
    };
  }
  return { ok: false, error: 'Expected true or false' };
}

function parseAutoScalar(input: string): ScalarParseOutcome {
  const trimmed = input.trim();

  if (
    trimmed.length >= 2 &&
    trimmed.startsWith('"') &&
    trimmed.endsWith('"')
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        return {
          ok: true,
          subKind: ScalarSubKind.String,
          raw: encodeJsonStringLiteral(parsed),
          value: parsed,
        };
      }
    } catch {
      // Malformed quoted literal falls through to plain string encoding.
    }
  }

  if (trimmed === 'null') {
    return {
      ok: true,
      subKind: ScalarSubKind.Null,
      raw: 'null',
      value: null,
    };
  }
  if (trimmed === 'true') {
    return {
      ok: true,
      subKind: ScalarSubKind.BoolTrue,
      raw: 'true',
      value: true,
    };
  }
  if (trimmed === 'false') {
    return {
      ok: true,
      subKind: ScalarSubKind.BoolFalse,
      raw: 'false',
      value: false,
    };
  }

  if (isValidJsonNumber(trimmed)) {
    if (isJsonBigIntLexeme(trimmed)) {
      return {
        ok: true,
        subKind: ScalarSubKind.BigInt,
        raw: trimmed,
        value: BigInt(trimmed),
      };
    }
    return {
      ok: true,
      subKind: ScalarSubKind.Number,
      raw: trimmed,
      value: Number(trimmed),
    };
  }

  return {
    ok: true,
    subKind: ScalarSubKind.String,
    raw: encodeJsonStringLiteral(input),
    value: input,
  };
}

export function parseScalarInput(
  input: string,
  options?: {
    readonly mode?: ScalarParseMode;
    readonly currentSubKind?: ScalarSubKind;
  },
): ScalarParseOutcome {
  const mode = options?.mode ?? 'auto';
  switch (mode) {
    case 'string-only':
      return {
        ok: true,
        subKind: ScalarSubKind.String,
        raw: encodeJsonStringLiteral(input),
        value: input,
      };
    case 'strict-number':
      return parseStrictNumber(input);
    case 'strict-boolean':
      return parseStrictBoolean(input);
    case 'auto':
    default:
      return parseAutoScalar(input);
  }
}

export function parseLooseScalar(input: string): ParsedScalarResult {
  const outcome = parseScalarInput(input, { mode: 'auto' });
  if (!outcome.ok) {
    throw new Error(outcome.error);
  }
  return outcome;
}

function siblingKeysContain(
  existingSiblingKeys: ReadonlySet<string> | readonly string[],
  key: string,
): boolean {
  if (Array.isArray(existingSiblingKeys)) {
    return existingSiblingKeys.includes(key);
  }
  return (existingSiblingKeys as ReadonlySet<string>).has(key);
}

export function validateKeyInput(
  input: string,
  existingSiblingKeys?: ReadonlySet<string> | readonly string[],
  options?: {
    readonly allowEmpty?: boolean;
    readonly allowDuplicate?: boolean;
    readonly currentKey?: string;
  },
): KeyValidationResult {
  if (input.includes('\r') || input.includes('\n')) {
    return {
      ok: false,
      key: input,
      error: 'Key cannot contain line breaks',
    };
  }
  if (options?.allowEmpty !== true && input.length === 0) {
    return { ok: false, key: input, error: 'Key cannot be empty' };
  }
  if (
    existingSiblingKeys !== undefined &&
    options?.allowDuplicate !== true &&
    input !== options?.currentKey &&
    siblingKeysContain(existingSiblingKeys, input)
  ) {
    return {
      ok: false,
      key: input,
      error: 'Duplicate key in object',
    };
  }
  return { ok: true, key: input };
}

export function formatScalarForInlineEdit(
  reader: DocReader,
  nodeId: NodeId,
): string {
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) {
    return readJsonKey(reader, nodeId);
  }
  const subKind = reader.subKind(nodeId);
  switch (subKind) {
    case ScalarSubKind.String:
      return readJsonString(reader, nodeId);
    case ScalarSubKind.Null:
      return 'null';
    case ScalarSubKind.BoolTrue:
      return 'true';
    case ScalarSubKind.BoolFalse:
      return 'false';
    case ScalarSubKind.Number:
    case ScalarSubKind.BigInt:
      return readJsonNumberRaw(reader, nodeId);
    default:
      return reader.rawText(nodeId);
  }
}
