import {
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TraitBit,
  type DocReader,
  type DocStore,
  type NodeId,
  type SerializedSubtree,
  type TriviaSlot,
} from '@typetree/core';
import { createServiceKey } from '@typetree/kernel';
import type { NodeCommentDescriptor } from '@typetree/layout-renderer';
import type {
  CodecCommentSyntax,
  CodecDiagnostic,
} from '@typetree/plugin-sdk';

// ---------------------------------------------------------------------------
// Strict RFC 8259 JSON Validation & Canonical Encoding Helpers
// ---------------------------------------------------------------------------

/** Strict RFC 8259 JSON number grammar — forbids trailing garbage ("429a0"), leading zeros ("01"), NaN/Infinity. */
export const RFC8259_NUMBER_RE =
  /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export function isValidJsonNumber(raw: string): boolean {
  return RFC8259_NUMBER_RE.test(raw);
}

/**
 * Returns true if the numeric lexeme is an exact integer outside IEEE-754 safe
 * integer range (`±(2^53 - 1)`), so it should be tagged `ScalarSubKind.BigInt`
 * while still preserving the exact `rawLexeme`.
 */
export function isJsonBigIntLexeme(raw: string): boolean {
  if (!/^-?(?:0|[1-9]\d*)$/.test(raw)) return false;
  try {
    const val = BigInt(raw);
    return (
      val > BigInt(Number.MAX_SAFE_INTEGER) ||
      val < BigInt(Number.MIN_SAFE_INTEGER)
    );
  } catch {
    return false;
  }
}

/**
 * Decodes a JSON string token (`"hello\\nworld"`) to its logical JS string
 * (`"hello\nworld"`). If the input is not wrapped in quotes (e.g. a legacy
 * unquoted override), returns it as-is.
 */
export function unquoteJsonString(raw: string): string {
  if (raw.length >= 2 && raw.charCodeAt(0) === 0x22 && raw.charCodeAt(raw.length - 1) === 0x22) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fallback: strip surrounding quotes if malformed escape sequence.
      return raw.slice(1, -1);
    }
  }
  return raw;
}

/** Encodes a logical JS string into a valid RFC 8259 JSON string literal. */
export function encodeJsonStringLiteral(text: string): string {
  return JSON.stringify(text);
}

/** Reads the logical unescaped key string for a `FLAG_IS_KEY` node. */
export function readJsonKey(reader: DocReader, keyNodeId: NodeId): string {
  const interned = reader.keyOf(keyNodeId);
  if (interned !== undefined) return interned;
  return unquoteJsonString(reader.rawText(keyNodeId));
}

/** Reads the logical unescaped string value for a `ScalarSubKind.String` node. */
export function readJsonString(reader: DocReader, nodeId: NodeId): string {
  return unquoteJsonString(reader.rawText(nodeId));
}

/** Reads the exact numeric raw lexeme (preserving BigInt & decimal precision). */
export function readJsonNumberRaw(reader: DocReader, nodeId: NodeId): string {
  return reader.rawText(nodeId).trim();
}

export interface JsonMappingPair {
  readonly keyId: NodeId;
  readonly valueId: NodeId;
  readonly key: string;
  readonly pairIndex: number;
  readonly childIndex: number; // index of keyId inside parent Mapping
}

export function childIdsOf(reader: DocReader, parentId: NodeId): NodeId[] {
  const ids: NodeId[] = [];
  for (const child of reader.childrenOf(parentId)) {
    ids.push(child);
  }
  return ids;
}

export function mappingPairsOf(
  reader: DocReader,
  mappingId: NodeId,
): JsonMappingPair[] {
  const children = childIdsOf(reader, mappingId);
  const pairs: JsonMappingPair[] = [];
  for (let i = 0; i + 1 < children.length; i += 2) {
    const keyId = children[i]!;
    const valueId = children[i + 1]!;
    pairs.push({
      keyId,
      valueId,
      key: readJsonKey(reader, keyId),
      pairIndex: i >> 1,
      childIndex: i,
    });
  }
  return pairs;
}

export function isJsonObject(reader: DocReader, nodeId: NodeId): boolean {
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Mapping) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Mapping) !== 0
  );
}

export function isJsonArray(reader: DocReader, nodeId: NodeId): boolean {
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Sequence) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Seq) !== 0
  );
}

export function isJsonError(reader: DocReader, nodeId: NodeId): boolean {
  return (
    reader.kind(nodeId) === NodeKind.Error ||
    (reader.flags(nodeId) & FLAG_HAS_ERROR) !== 0
  );
}

export function hasDuplicateKeyFlag(reader: DocReader, nodeId: NodeId): boolean {
  return (reader.flags(nodeId) & FLAG_HAS_DUP_KEY) !== 0;
}

/** Allocates a fresh `SerializedSubtree` for a `FLAG_IS_KEY` node. */
export function allocJsonKeySubtree(
  store: DocStore,
  key: string,
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind: ScalarSubKind.String,
    flags: FLAG_IS_KEY,
    typeExt: 0,
    raw: key,
    keyId: store.reader.keys.intern(key),
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

/** Allocates a fresh `SerializedSubtree` for a JSON scalar value. */
export function allocJsonScalarSubtree(
  store: DocStore,
  subKind: ScalarSubKind,
  rawOrLogicalString: string,
  alreadyQuoted = false,
): SerializedSubtree {
  const raw =
    subKind === ScalarSubKind.String && !alreadyQuoted
      ? encodeJsonStringLiteral(rawOrLogicalString)
      : rawOrLogicalString;
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind,
    flags: 0,
    typeExt: 0,
    raw,
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

/** Allocates a fresh `SerializedSubtree` for a JSON container (`[]` or `{}`). */
export function allocJsonContainerSubtree(
  store: DocStore,
  kind: typeof NodeKind.Sequence | typeof NodeKind.Mapping,
  children: readonly SerializedSubtree[] = [],
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind,
    subKind: 0,
    flags: 0,
    typeExt: 0,
    spanStart: 0,
    spanEnd: 0,
    children,
  };
}

/** Clones a `FLAG_IS_KEY` node into a fresh subtree, preserving its trivia. */
export function cloneJsonKeySubtree(
  store: DocStore,
  reader: DocReader,
  keyId: NodeId,
  nextKey?: string,
): SerializedSubtree {
  const key = nextKey ?? readJsonKey(reader, keyId);
  const sub = allocJsonKeySubtree(store, key);
  const trivia = reader.triviaOf(keyId);
  if (trivia === undefined) return sub;
  const copy: { leading?: string; trailing?: string; dangling?: string } = {};
  if (trivia.leading !== undefined) copy.leading = trivia.leading;
  if (trivia.trailing !== undefined) copy.trailing = trivia.trailing;
  if (trivia.dangling !== undefined) copy.dangling = trivia.dangling;
  if (
    copy.leading === undefined &&
    copy.trailing === undefined &&
    copy.dangling === undefined
  ) {
    return sub;
  }
  return { ...sub, trivia: copy };
}

/** Converts an arbitrary JS value into a `SerializedSubtree` with fresh IDs. */
export function buildJsonSubtreeFromValue(
  store: DocStore,
  value: unknown,
): SerializedSubtree {
  if (value === null || value === undefined) {
    return allocJsonScalarSubtree(store, ScalarSubKind.Null, 'null');
  }
  if (typeof value === 'boolean') {
    return allocJsonScalarSubtree(
      store,
      value ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
      value ? 'true' : 'false',
    );
  }
  if (typeof value === 'bigint') {
    return allocJsonScalarSubtree(store, ScalarSubKind.BigInt, value.toString());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return allocJsonScalarSubtree(store, ScalarSubKind.Null, 'null');
    }
    return allocJsonScalarSubtree(store, ScalarSubKind.Number, String(value));
  }
  if (typeof value === 'string') {
    return allocJsonScalarSubtree(store, ScalarSubKind.String, value, false);
  }
  if (Array.isArray(value)) {
    return allocJsonContainerSubtree(
      store,
      NodeKind.Sequence,
      value.map((item) => buildJsonSubtreeFromValue(store, item)),
    );
  }
  if (typeof value === 'object') {
    const children: SerializedSubtree[] = [];
    for (const key of Object.keys(value as Record<string, unknown>)) {
      children.push(
        allocJsonKeySubtree(store, key),
        buildJsonSubtreeFromValue(
          store,
          (value as Record<string, unknown>)[key],
        ),
      );
    }
    return allocJsonContainerSubtree(store, NodeKind.Mapping, children);
  }
  return allocJsonScalarSubtree(store, ScalarSubKind.Null, 'null');
}

export type MaterializeBigIntMode =
  | 'bigint'
  | 'raw-json'
  | 'string'
  | 'number';

export interface MaterializeOptions {
  readonly bigIntMode?: MaterializeBigIntMode;
  readonly onBigInt?: () => void;
}

type JsonRawJsonFactory = (raw: string) => unknown;
type JsonRawJsonChecker = (value: unknown) => boolean;

function getJsonRawJsonFactory(): JsonRawJsonFactory | undefined {
  const candidate = (JSON as unknown as { rawJSON?: unknown }).rawJSON;
  return typeof candidate === 'function'
    ? (candidate as JsonRawJsonFactory)
    : undefined;
}

function getJsonIsRawJson(): JsonRawJsonChecker | undefined {
  const candidate = (JSON as unknown as { isRawJSON?: unknown }).isRawJSON;
  return typeof candidate === 'function'
    ? (candidate as JsonRawJsonChecker)
    : undefined;
}

function createRawJsonValue(raw: string): unknown {
  const factory = getJsonRawJsonFactory();
  if (factory !== undefined) {
    try {
      return factory(raw);
    } catch {
      // Fall through to the plain wrapper below.
    }
  }
  const wrapper = Object.create(null) as Record<string, unknown>;
  wrapper['rawJSON'] = raw;
  return wrapper;
}

function isRawJsonValue(value: unknown): value is { readonly rawJSON: string } {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return false;
  }
  const checker = getJsonIsRawJson();
  if (checker !== undefined) {
    try {
      if (checker(value) === true) return true;
    } catch {
      // Fall through to structural detection.
    }
  }
  if (getJsonRawJsonFactory() !== undefined) {
    // Native JSON.stringify handles its own JSON.rawJSON values directly.
    return false;
  }
  return (
    Object.getPrototypeOf(value) === null &&
    Object.prototype.hasOwnProperty.call(value, 'rawJSON') &&
    typeof (value as { rawJSON?: unknown }).rawJSON === 'string'
  );
}

/**
 * Serializes an arbitrary JS value to JSON while preserving exact numeric
 * tokens for native `bigint` and `JSON.rawJSON` values. Unlike `JSON.stringify`,
 * this never throws `TypeError: Do not know how to serialize a BigInt`.
 */
export function stringifyJsonValueLossless(
  value: unknown,
  space?: number | string,
): string {
  const rawFactory = getJsonRawJsonFactory();
  if (rawFactory !== undefined) {
    const text = JSON.stringify(
      value,
      (_key: string, val: unknown): unknown =>
        typeof val === 'bigint' ? rawFactory(val.toString()) : val,
      space,
    );
    return text === undefined ? '' : text;
  }

  const sentinelPrefix = '\u0000__typetree_raw_json__';
  const replacements: string[] = [];
  const makeSentinel = (raw: string): string => {
    const index = replacements.length;
    replacements.push(raw);
    return `${sentinelPrefix}${index}__`;
  };
  const text = JSON.stringify(
    value,
    (_key: string, val: unknown): unknown => {
      if (typeof val === 'bigint') return makeSentinel(val.toString());
      if (isRawJsonValue(val)) return makeSentinel(val.rawJSON);
      return val;
    },
    space,
  );
  if (text === undefined) return '';
  if (replacements.length === 0) return text;
  let output = text;
  for (let i = 0; i < replacements.length; i++) {
    const literal = JSON.stringify(`${sentinelPrefix}${i}__`);
    output = output.split(literal).join(replacements[i]!);
  }
  return output;
}

function materializeBigIntRaw(
  raw: string,
  mode: MaterializeBigIntMode,
): unknown {
  switch (mode) {
    case 'string':
      return raw;
    case 'raw-json':
      return createRawJsonValue(raw);
    case 'number': {
      const numeric = Number(raw);
      return Number.isFinite(numeric) ? numeric : raw;
    }
    case 'bigint':
    default: {
      if (!/^-?(?:0|[1-9]\d*)$/.test(raw)) return raw;
      try {
        return BigInt(raw);
      } catch {
        return raw;
      }
    }
  }
}

/** Materializes a `DocReader` subtree to a plain JS value (for Schema, JSONPath, Transform, Clipboard). */
export function materializeJsonValue(
  reader: DocReader,
  nodeId: NodeId,
  options?: MaterializeOptions,
): unknown {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return undefined;
  const bigIntMode = options?.bigIntMode ?? 'bigint';
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    const sub = reader.subKind(nodeId);
    switch (sub) {
      case ScalarSubKind.Null:
        return null;
      case ScalarSubKind.BoolFalse:
        return false;
      case ScalarSubKind.BoolTrue:
        return true;
      case ScalarSubKind.Number: {
        const raw = readJsonNumberRaw(reader, nodeId);
        const n = Number(raw);
        return Number.isFinite(n) ? n : raw;
      }
      case ScalarSubKind.BigInt: {
        options?.onBigInt?.();
        return materializeBigIntRaw(readJsonNumberRaw(reader, nodeId), bigIntMode);
      }
      case ScalarSubKind.String:
      default:
        return readJsonString(reader, nodeId);
    }
  }
  if (isJsonArray(reader, nodeId)) {
    const arr: unknown[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      arr.push(materializeJsonValue(reader, child, options));
    }
    return arr;
  }
  if (isJsonObject(reader, nodeId)) {
    const obj: Record<string, unknown> = {};
    for (const pair of mappingPairsOf(reader, nodeId)) {
      Object.defineProperty(obj, pair.key, {
        value: materializeJsonValue(reader, pair.valueId, options),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return obj;
  }
  if (kind === NodeKind.Error) {
    return reader.rawText(nodeId);
  }
  return null;
}

/** Computes canonical JSONPath (`$.a.b[0]["x y"]`) for a node. */
export function computeJsonPath(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '$';
  const rootId = reader.rootId;
  if (nodeId === rootId) return '$';
  const segments: string[] = [];
  let cur = nodeId;
  let guard = 0;
  while (cur !== rootId && cur !== NONE_ID && guard++ < 100_000) {
    const parent = reader.parent(cur);
    if (parent === NONE_ID) break;
    if (isJsonObject(reader, parent)) {
      const pairs = mappingPairsOf(reader, parent);
      const found = pairs.find((p) => p.valueId === cur || p.keyId === cur);
      if (found !== undefined) {
        segments.unshift(
          /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(found.key)
            ? `.${found.key}`
            : `[${JSON.stringify(found.key)}]`,
        );
      } else {
        segments.unshift('[?]');
      }
    } else {
      const kids = childIdsOf(reader, parent);
      const idx = kids.indexOf(cur);
      segments.unshift(`[${idx >= 0 ? idx : 0}]`);
    }
    cur = parent;
  }
  return `$${segments.join('')}`;
}

/** Computes RFC 6901 JSON Pointer (`/a/b/0`) for a node. */
export function computeJsonPointer(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '';
  const rootId = reader.rootId;
  if (nodeId === rootId) return '';
  const segments: string[] = [];
  let cur = nodeId;
  let guard = 0;
  while (cur !== rootId && cur !== NONE_ID && guard++ < 100_000) {
    const parent = reader.parent(cur);
    if (parent === NONE_ID) break;
    if (isJsonObject(reader, parent)) {
      const pairs = mappingPairsOf(reader, parent);
      const found = pairs.find((p) => p.valueId === cur || p.keyId === cur);
      const key = found?.key ?? '';
      segments.unshift(key.replace(/~/g, '~0').replace(/\//g, '~1'));
    } else {
      const kids = childIdsOf(reader, parent);
      const idx = kids.indexOf(cur);
      segments.unshift(String(idx >= 0 ? idx : 0));
    }
    cur = parent;
  }
  return `/${segments.join('/')}`;
}

// ---------------------------------------------------------------------------
// Comment Targets & JSONC Comment Syntax (W6-A)
// ---------------------------------------------------------------------------

export interface JsonCommentTargets {
  readonly leadingTargetId: NodeId;
  readonly trailingTargetId: NodeId;
  readonly danglingTargetId: NodeId;
  readonly keyTrailing?: NodeId;
  readonly valueLeading?: NodeId;
}

function isJsonContainerNode(reader: DocReader, nodeId: NodeId): boolean {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
  return (reader.traits(nodeId) & TraitBit.Container) !== 0;
}

export function resolveJsonCommentTargets(
  reader: DocReader,
  nodeId: NodeId,
): JsonCommentTargets {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) {
    return {
      leadingTargetId: NONE_ID,
      trailingTargetId: NONE_ID,
      danglingTargetId: NONE_ID,
    };
  }
  const flags = reader.flags(nodeId);
  const isKey = (flags & FLAG_IS_KEY) !== 0;
  const parentId = reader.parent(nodeId);
  const parentIsMapping =
    parentId !== NONE_ID &&
    reader.exists(parentId) &&
    isJsonObject(reader, parentId);
  const next = reader.nextSibling(nodeId);

  if (isKey) {
    const trailingTargetId = next !== NONE_ID ? next : nodeId;
    return {
      leadingTargetId: nodeId,
      trailingTargetId,
      danglingTargetId: isJsonContainerNode(reader, trailingTargetId)
        ? trailingTargetId
        : NONE_ID,
      keyTrailing: nodeId,
      ...(next !== NONE_ID ? { valueLeading: next } : {}),
    };
  }

  if (parentIsMapping) {
    let prev: NodeId = NONE_ID;
    for (const child of reader.childrenOf(parentId)) {
      if (child === nodeId) break;
      prev = child;
    }
    if (prev !== NONE_ID && (reader.flags(prev) & FLAG_IS_KEY) !== 0) {
      return {
        leadingTargetId: prev,
        trailingTargetId: nodeId,
        danglingTargetId: isJsonContainerNode(reader, nodeId)
          ? nodeId
          : NONE_ID,
        keyTrailing: prev,
        valueLeading: nodeId,
      };
    }
  }

  return {
    leadingTargetId: nodeId,
    trailingTargetId: nodeId,
    danglingTargetId: isJsonContainerNode(reader, nodeId) ? nodeId : NONE_ID,
  };
}

function decodeJsonBlockComment(inner: string): string {
  const rawLines = inner.split(/\r?\n/);
  const lines = rawLines.map((line, index) => {
    let text = line;
    if (index > 0) {
      text = text.replace(/^\s*\*\s?/, '');
    } else {
      const trimmedStart = text.replace(/^\s+/, '');
      if (/^\*(?:\s|$)/.test(trimmedStart)) {
        text = trimmedStart.replace(/^\*\s?/, '');
      }
    }
    return text.trim();
  });
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

function decodeJsonCommentRaw(raw: string): string {
  const tokens: Array<{
    readonly kind: 'line' | 'block';
    readonly text: string;
    readonly newlinesBefore: number;
  }> = [];
  const len = raw.length;
  let i = 0;
  let newlines = 0;
  while (i < len) {
    const ch = raw[i]!;
    if (ch === '\n') {
      newlines++;
      i++;
      continue;
    }
    if (ch === '\r') {
      if (raw[i + 1] === '\n') i += 2;
      else i += 1;
      newlines++;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      let end = raw.indexOf('\n', i + 2);
      if (end < 0) end = len;
      let content = raw.slice(i + 2, end);
      if (content.endsWith('\r')) content = content.slice(0, -1);
      if (content.startsWith(' ')) content = content.slice(1);
      tokens.push({
        kind: 'line',
        text: content,
        newlinesBefore: tokens.length === 0 ? 0 : newlines,
      });
      newlines = 0;
      i = end;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      const close = raw.indexOf('*/', i + 2);
      const contentEnd = close < 0 ? len : close;
      const text = decodeJsonBlockComment(raw.slice(i + 2, contentEnd));
      tokens.push({
        kind: 'block',
        text,
        newlinesBefore: tokens.length === 0 ? 0 : newlines,
      });
      newlines = 0;
      i = close < 0 ? len : close + 2;
      continue;
    }
    // Preserve any stray decoded text rather than dropping it.
    let end = i;
    while (end < len && raw[end] !== '\n' && raw[end] !== '\r') end++;
    const text = raw.slice(i, end).trim();
    if (text.length > 0) {
      tokens.push({
        kind: 'block',
        text,
        newlinesBefore: tokens.length === 0 ? 0 : newlines,
      });
    }
    newlines = 0;
    i = end;
  }

  let out = '';
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (index > 0) {
      out += token.newlinesBefore >= 2 ? '\n\n' : '\n';
    }
    out += token.text;
  }
  return out;
}

function normalizeCommentTextLines(text: string): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function encodeJsonBlockComment(text: string): string | undefined {
  const lines = normalizeCommentTextLines(text);
  if (lines.length === 0) return undefined;
  const sanitized = lines.join('\n').replace(/\*\//g, '* /');
  return `/* ${sanitized} */`;
}

function encodeJsonLineComments(text: string): string | undefined {
  const lines = normalizeCommentTextLines(text);
  if (lines.length === 0) return undefined;
  return lines
    .map((line) => (line.length === 0 ? '//' : `// ${line}`))
    .join('\n');
}

export const jsonCommentSyntax: CodecCommentSyntax = {
  linePrefix: '//',
  blockStart: '/*',
  blockEnd: '*/',
  decode(raw: string): string {
    return decodeJsonCommentRaw(raw);
  },
  encode(text: string, slot: TriviaSlot): string | undefined {
    if (text.trim().length === 0) return undefined;
    if (slot === 'trailing') {
      const lines = normalizeCommentTextLines(text);
      if (lines.length === 0) return undefined;
      if (lines.length === 1) return `// ${lines[0]}`;
      return encodeJsonBlockComment(text);
    }
    return encodeJsonLineComments(text);
  },
};

function isJsonBlockOnlyComment(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/*') || !trimmed.endsWith('*/')) return false;
  const len = raw.length;
  let i = 0;
  let sawBlock = false;
  while (i < len) {
    while (i < len && /\s/.test(raw[i]!)) i++;
    if (i >= len) break;
    if (raw[i] === '/' && raw[i + 1] === '*') {
      const close = raw.indexOf('*/', i + 2);
      if (close < 0) return false;
      sawBlock = true;
      i = close + 2;
      continue;
    }
    return false;
  }
  return sawBlock;
}

export function buildJsonCommentDescriptor(
  raw: string | undefined,
  ownerNodeId: NodeId,
  expanded?: boolean,
): NodeCommentDescriptor | undefined {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const decoded = jsonCommentSyntax.decode(raw);
  const isBlock = isJsonBlockOnlyComment(raw);
  const style = isBlock ? 'block' : 'line';
  const prefix = isBlock ? '/*' : '//';
  const suffix = isBlock ? '*/' : undefined;
  return {
    text: decoded,
    raw,
    prefix,
    ...(suffix !== undefined ? { suffix } : {}),
    style,
    editable: true,
    ownerNodeId,
    ...(expanded === true ? { expanded: true } : {}),
  };
}

export function encodeJsonCommentPreservingStyle(
  text: string,
  slot: TriviaSlot,
  existingRaw?: string,
): string | undefined {
  if (text.trim().length === 0) return undefined;
  if (existingRaw !== undefined && existingRaw.trim().startsWith('/*')) {
    return encodeJsonBlockComment(text);
  }
  return jsonCommentSyntax.encode(text, slot);
}

// ---------------------------------------------------------------------------
// Format Sniffing & Style Metadata (W3-A)
// ---------------------------------------------------------------------------

export interface JsonFormatStyle {
  readonly indent: string; // e.g. '  ', '    ', '\t'
  readonly eol: '\n' | '\r\n';
  readonly trailingNewline: boolean;
  readonly hasComments: boolean;
  readonly hasTrailingCommas: boolean;
  readonly isMinified: boolean;
}

export interface JsonDuplicateKeyDiagnostic {
  readonly mappingId: NodeId;
  readonly key: string;
  readonly keyNodeIds: readonly NodeId[];
  readonly firstKeyNodeId: NodeId;
  readonly duplicateKeyNodeId: NodeId;
}

export interface JsonCodecMetadata {
  readonly style: JsonFormatStyle;
  readonly diagnostics: readonly CodecDiagnostic[];
  readonly duplicateKeys: readonly JsonDuplicateKeyDiagnostic[];
  readonly errorNodeIds: readonly NodeId[];
}

// ---------------------------------------------------------------------------
// View State & Lens Types (W3-B)
// ---------------------------------------------------------------------------

export type JsonLensMode = 'auto' | 'block' | 'table' | 'matrix' | 'raw';

export interface JsonTableSort {
  readonly colKey: string;
  readonly dir: 'asc' | 'desc';
}

export interface JsonTableFilter {
  readonly colKey?: string;
  readonly query: string;
  readonly isJsonPath?: boolean;
}

export type TableAggMode =
  | 'none'
  | 'count'
  | 'non-empty'
  | 'sum'
  | 'avg'
  | 'min'
  | 'max';

export interface JsonTableConfig {
  readonly promotedColumns?: readonly string[];
  readonly hiddenColumns?: readonly string[];
  readonly columnOrder?: readonly string[];
  readonly columnWidths?: Readonly<Record<string, number>>;
  readonly columnAggregations?: Readonly<Record<string, TableAggMode>>;
  readonly showSummaryRow?: boolean;
  readonly sort?: JsonTableSort;
  readonly filter?: JsonTableFilter;
  readonly maxPreviewRows?: number;
  readonly flattenNestedPaths?: boolean;
}

export interface JsonNodeViewState {
  readonly lensMode?: JsonLensMode;
  readonly matrixColumns?: number;
  readonly collapsed?: boolean;
  readonly tableConfig?: JsonTableConfig;
}

/**
 * Reactive ViewState store for JSON per-node visual preferences (matrix
 * column count, lens mode, collapsed state, table sort/filter/column order).
 * Supports undoable `ViewStateEffect` playback when wired to `DocStore`.
 */
export interface JsonViewStateStore {
  get(nodeId: NodeId): JsonNodeViewState | undefined;
  setLensMode(nodeId: NodeId, mode: JsonLensMode): void;
  getMatrixColumns(nodeId: NodeId): number | undefined;
  setMatrixColumns(nodeId: NodeId, cols: number | undefined): void;
  getTableConfig(nodeId: NodeId): JsonTableConfig | undefined;
  updateTableConfig(
    nodeId: NodeId,
    updater: (prev: JsonTableConfig) => JsonTableConfig,
  ): void;
  isCollapsed(nodeId: NodeId): boolean;
  setCollapsed(nodeId: NodeId, collapsed: boolean): void;
  toggleCollapsed(nodeId: NodeId): boolean;
  isCommentExpanded?(nodeId: NodeId, placement: TriviaSlot): boolean;
  setCommentExpanded?(
    nodeId: NodeId,
    placement: TriviaSlot,
    expanded: boolean,
  ): void;
  toggleCommentExpanded?(nodeId: NodeId, placement: TriviaSlot): boolean;
  foldAll(reader: DocReader, minDepth?: number): void;
  unfoldAll(): void;
  clear(): void;
  exportByPointer(reader: DocReader): Readonly<Record<string, JsonNodeViewState>>;
  importByPointer(
    reader: DocReader,
    snapshot: Readonly<Record<string, JsonNodeViewState>>,
  ): void;
  applyViewEffect(nodeId: NodeId, key: string, value: unknown): void;
  subscribe(listener: () => void): () => void;
  readonly version: number;
}

export const VIEW_KEY_LENS_MODE = 'json.lensMode' as const;
export const VIEW_KEY_MATRIX_COLS = 'json.matrixColumns' as const;
export const VIEW_KEY_TABLE_CONFIG = 'json.tableConfig' as const;
export const VIEW_KEY_COLLAPSED = 'json.collapsed' as const;

export const MAX_AUTO_TABLE_COLS = 32 as const;

// ---------------------------------------------------------------------------
// Schema Engine Types (W3-D)
// ---------------------------------------------------------------------------

export interface SchemaVariantInfo {
  readonly index: number;
  readonly kind: 'oneOf' | 'anyOf';
  readonly title: string;
  readonly description?: string;
  readonly discriminatorHint?: string;
  readonly matchesCurrent: boolean;
  readonly schema: Record<string, unknown>;
}

export interface JsonSchemaHint {
  readonly view?: 'block' | 'table' | 'matrix' | 'raw';
  readonly widget?: 'enum' | 'color' | 'date-time' | 'url' | 'multiline' | 'slider';
  readonly columns?: readonly string[];
  readonly hue?: string;
}

export interface EvaluatedJsonType {
  readonly pointer: string;
  readonly title?: string;
  readonly description?: string;
  readonly types: readonly string[];
  readonly enumValues?: readonly unknown[];
  readonly constValue?: unknown;
  readonly defaultValue?: unknown;
  readonly examples?: readonly unknown[];
  readonly format?: string;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly requiredKeys?: readonly string[];
  readonly properties?: Readonly<Record<string, Record<string, unknown>>>;
  readonly oneOf?: readonly Record<string, unknown>[];
  readonly anyOf?: readonly Record<string, unknown>[];
  readonly uiHint?: JsonSchemaHint;
}

export interface JsonSchemaBinding {
  readonly uri: string;
  readonly name: string;
  readonly schema: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Search, Clipboard & Transform Types (W3-C)
// ---------------------------------------------------------------------------

export interface JsonSearchMatch {
  readonly nodeId: NodeId;
  readonly path: string;
  readonly matchKind: 'key' | 'value' | 'jsonpath' | 'comment';
  readonly preview: string;
  readonly commentSlot?: TriviaSlot;
}

export interface JsonClipboardPayload {
  readonly mime: 'application/x-typetree-ir+json';
  readonly version: 1;
  readonly subtrees: readonly SerializedSubtree[];
  readonly sourceKind: 'nodes' | 'cells' | 'mapping-entries';
  readonly tsv?: string;
  readonly jsonText: string;
}

// ---------------------------------------------------------------------------
// Service Keys (Provided by @typetree/plugin-json)
// ---------------------------------------------------------------------------

export const JsonViewStateKey = createServiceKey<JsonViewStateStore>(
  'typetree.json.viewState',
);
