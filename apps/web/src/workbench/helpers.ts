import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  type DocReader,
  type NodeId,
  type SerializedSubtree,
} from '@typetree/core';
import type {
  CodecPlugin,
  CommandDefinition,
  SchemaValidationIssue,
} from '@typetree/plugin-sdk';
import {
  computeJsonPath,
  detectAnyTabularKind,
  detectTabularKind,
  isJsonArray,
  isJsonObject,
  readJsonKey,
  type JsonFormatStyle,
} from '@typetree/plugin-json';
import type {
  EditorContextMenuContext,
  UnifiedDiagnostic,
  WorkbenchViewMode,
} from './types.js';

const encoder = new TextEncoder();
const DANGEROUS_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function defineRecordValue<T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void {
  if (DANGEROUS_RECORD_KEYS.has(key)) return;
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function isJsonFormatStyleValue(value: unknown): value is JsonFormatStyle {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value['indent'] === 'string' &&
    (value['eol'] === '\n' || value['eol'] === '\r\n') &&
    typeof value['trailingNewline'] === 'boolean' &&
    typeof value['hasComments'] === 'boolean' &&
    typeof value['hasTrailingCommas'] === 'boolean' &&
    typeof value['isMinified'] === 'boolean'
  );
}

export function isCommandDefinition(value: unknown): value is CommandDefinition {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    typeof value['titleKey'] === 'string' &&
    typeof value['execute'] === 'function'
  );
}

export function isSwitchTargetValue(
  value: string,
): value is 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array' {
  return (
    value === 'string' ||
    value === 'number' ||
    value === 'boolean' ||
    value === 'null' ||
    value === 'object' ||
    value === 'array'
  );
}

export function parseSwitchTarget(
  expectedType: string,
): 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array' | null {
  const tokens = expectedType.split(/[\s|,()]+/).filter((token) => token.length > 0);
  for (const rawToken of tokens) {
    const token = rawToken.toLowerCase();
    const mapped =
      token === 'integer' || token === 'int'
        ? 'number'
        : token === 'bool'
          ? 'boolean'
          : token;
    if (isSwitchTargetValue(mapped)) return mapped;
  }
  return null;
}

export function isContainerJsonNode(reader: DocReader, nodeId: NodeId): boolean {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
  return isJsonObject(reader, nodeId) || isJsonArray(reader, nodeId);
}

export function isNodeAncestorOf(
  reader: DocReader,
  ancestorId: NodeId,
  nodeId: NodeId,
): boolean {
  if (
    ancestorId === NONE_ID ||
    nodeId === NONE_ID ||
    !reader.exists(ancestorId) ||
    !reader.exists(nodeId)
  ) {
    return false;
  }
  let current = nodeId;
  let guard = 0;
  while (current !== NONE_ID && guard++ < 100_000) {
    if (current === ancestorId) return true;
    const parent = reader.parent(current);
    if (parent === NONE_ID || parent === current) break;
    current = parent;
  }
  return false;
}

function findFirstTabularNodeInternal(
  reader: DocReader,
  rootId: NodeId,
): NodeId | null {
  if (rootId === NONE_ID || !reader.exists(rootId)) return null;
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  let visited = 0;
  while (stack.length > 0 && visited < 5000) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    visited += 1;
    if (detectTabularKind(reader, id) !== null) return id;
    let child = reader.firstChild(id);
    const children: NodeId[] = [];
    while (child !== NONE_ID) {
      children.push(child);
      child = reader.nextSibling(child);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const next = children[i];
      if (next !== undefined) stack.push(next);
    }
  }
  return null;
}

export function findFirstTabularNode(
  reader: DocReader,
  rootId: NodeId,
  allowNonTypical = false,
): NodeId | null {
  const typical = findFirstTabularNodeInternal(reader, rootId);
  if (typical !== null) return typical;
  if (!allowNonTypical) return null;
  if (rootId === NONE_ID || !reader.exists(rootId)) return null;
  if (detectAnyTabularKind(reader, rootId) !== null) return rootId;
  return null;
}

export function isWorkbenchViewMode(value: string): value is WorkbenchViewMode {
  return (
    value === 'tree' ||
    value === 'table' ||
    value === 'split' ||
    value === 'raw'
  );
}

export const BUILTIN_VIEW_BINDING_ALIASES: ReadonlyMap<string, string> = new Map([
  ['problems', 'bottom.problems'],
  ['output', 'bottom.output'],
  ['history.timeline', 'explorer.history'],
]);

export function canonicalBuiltinViewId(viewId: string): string {
  return BUILTIN_VIEW_BINDING_ALIASES.get(viewId) ?? viewId;
}

export function localizeSchemaDiagnostic(
  diagnostic: UnifiedDiagnostic,
  isEn: boolean,
): UnifiedDiagnostic {
  let message: string;
  if (diagnostic.missingKey !== undefined) {
    message = isEn
      ? `Missing required property "${diagnostic.missingKey}"`
      : `缺少必填属性 "${diagnostic.missingKey}"`;
  } else if (diagnostic.additionalKey !== undefined) {
    message = isEn
      ? `Unexpected additional property "${diagnostic.additionalKey}"`
      : `不允许的额外属性 "${diagnostic.additionalKey}"`;
  } else if (diagnostic.expectedType !== undefined) {
    message = isEn
      ? `Expected type ${diagnostic.expectedType}`
      : `类型不匹配：期望 ${diagnostic.expectedType}`;
  } else if (diagnostic.allowedValues !== undefined) {
    message = isEn
      ? 'Value must be one of the allowed values'
      : '值必须是允许的枚举项之一';
  } else {
    message = diagnostic.message;
  }
  return message === diagnostic.message
    ? diagnostic
    : { ...diagnostic, message };
}

export function cloneReaderSubtree(
  reader: DocReader,
  sourceId: NodeId,
  allocId: () => NodeId,
  internKey?: (key: string) => number,
): SerializedSubtree {
  interface Built {
    readonly node: SerializedSubtree;
    readonly children: SerializedSubtree[];
  }
  const build = (id: NodeId): Built => {
    const kind = reader.kind(id);
    const flags = reader.flags(id);
    const children: SerializedSubtree[] = [];
    const node: {
      -readonly [K in keyof SerializedSubtree]: SerializedSubtree[K];
    } = {
      id: allocId(),
      kind,
      subKind: reader.subKind(id),
      flags,
      typeExt: reader.typeExt(id),
      spanStart: 0,
      spanEnd: 0,
      children,
    };
    if ((flags & FLAG_IS_KEY) !== 0) {
      const key = readJsonKey(reader, id);
      node.raw = key;
      if (internKey !== undefined) node.keyId = internKey(key);
    } else if (kind === NodeKind.Scalar || kind === NodeKind.Error) {
      node.raw = reader.rawText(id);
    }
    const attrs = reader.attrsOf(id);
    if (attrs !== undefined) {
      const copy: Record<string, unknown> = {};
      for (const key of Object.keys(attrs)) {
        defineRecordValue(copy, key, attrs[key]);
      }
      node.attrs = copy;
    }
    const trivia = reader.triviaOf(id);
    if (trivia !== undefined) {
      node.trivia = {
        ...(trivia.leading !== undefined ? { leading: trivia.leading } : {}),
        ...(trivia.trailing !== undefined ? { trailing: trivia.trailing } : {}),
        ...(trivia.dangling !== undefined ? { dangling: trivia.dangling } : {}),
      };
    }
    return { node, children };
  };

  const root = build(sourceId);
  const stack: Array<{ readonly source: NodeId; readonly children: SerializedSubtree[] }> = [
    { source: sourceId, children: root.children },
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    let childId = reader.firstChild(frame.source);
    while (childId !== NONE_ID) {
      const built = build(childId);
      frame.children.push(built.node);
      stack.push({ source: childId, children: built.children });
      childId = reader.nextSibling(childId);
    }
  }
  return root.node;
}

export function readIssueField(issue: SchemaValidationIssue, key: string): unknown {
  const record = issue as unknown as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  return record[key];
}

const lineStartsCache = new WeakMap<Uint8Array, Uint32Array>();

function getLineStarts(sourceBytes: Uint8Array): Uint32Array {
  const cached = lineStartsCache.get(sourceBytes);
  if (cached !== undefined) return cached;
  let lineCount = 1;
  for (let i = 0; i < sourceBytes.length; i++) {
    if (sourceBytes[i] === 0x0a) lineCount++;
  }
  const starts = new Uint32Array(lineCount);
  starts[0] = 0;
  let next = 1;
  for (let i = 0; i < sourceBytes.length; i++) {
    if (sourceBytes[i] === 0x0a) {
      starts[next++] = i + 1;
    }
  }
  lineStartsCache.set(sourceBytes, starts);
  return starts;
}

export function computeLineColForOffset(
  sourceBytes: Uint8Array,
  byteOffset: number,
): { readonly line: number; readonly column: number } | undefined {
  if (!Number.isFinite(byteOffset)) return undefined;
  const limit = Math.min(Math.max(0, Math.trunc(byteOffset)), sourceBytes.length);
  const starts = getLineStarts(sourceBytes);
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if ((starts[mid] ?? 0) <= limit) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const lineStart = starts[low] ?? 0;
  let column = 1;
  for (let i = lineStart; i < limit; i++) {
    const byte = sourceBytes[i];
    if (byte === undefined) break;
    if ((byte & 0xc0) !== 0x80) column++;
  }
  return { line: low + 1, column };
}

export function isEditorContextMenuContext(
  value: unknown,
): value is EditorContextMenuContext {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['store'] === 'object' &&
    record['store'] !== null &&
    typeof record['nodeId'] === 'number' &&
    typeof record['isError'] === 'boolean' &&
    typeof record['isScalar'] === 'boolean' &&
    typeof record['canDelete'] === 'boolean'
  );
}

export function readEditorContext(raw: unknown): EditorContextMenuContext | null {
  return isEditorContextMenuContext(raw) ? raw : null;
}

export function attachLineColForNode(
  reader: DocReader,
  nodeId: NodeId,
  diagnostic: UnifiedDiagnostic,
): UnifiedDiagnostic {
  if (!reader.exists(nodeId) || reader.sourceBytes.length === 0) {
    return diagnostic;
  }
  const spanStart = reader.spanStart(nodeId);
  const spanEnd = reader.spanEnd(nodeId);
  if (!(spanStart > 0 || spanEnd > 0 || nodeId === reader.rootId)) {
    return diagnostic;
  }
  const position = computeLineColForOffset(reader.sourceBytes, spanStart);
  if (position === undefined) return diagnostic;
  return {
    ...diagnostic,
    line: position.line,
    column: position.column,
  };
}

export function convertSchemaIssue(
  reader: DocReader,
  issue: SchemaValidationIssue,
): UnifiedDiagnostic {
  const codeRaw = readIssueField(issue, 'code');
  const missingRaw = readIssueField(issue, 'missingKey');
  const additionalRaw = readIssueField(issue, 'additionalKey');
  const allowedRaw = readIssueField(issue, 'allowedValues');
  const expectedRaw = readIssueField(issue, 'expectedType');
  const code = typeof codeRaw === 'string' ? codeRaw : undefined;
  const missingKey = typeof missingRaw === 'string' ? missingRaw : undefined;
  const additionalKey =
    typeof additionalRaw === 'string' ? additionalRaw : undefined;
  const allowedValues = Array.isArray(allowedRaw)
    ? (allowedRaw as readonly unknown[]).slice()
    : undefined;
  const expectedType = typeof expectedRaw === 'string' ? expectedRaw : undefined;
  const diagnostic: UnifiedDiagnostic = {
    nodeId: issue.nodeId,
    severity: issue.severity,
    source: 'schema',
    message: issue.message,
    path: computeJsonPath(reader, issue.nodeId),
    ...(code !== undefined ? { code } : {}),
    ...(missingKey !== undefined ? { missingKey } : {}),
    ...(additionalKey !== undefined ? { additionalKey } : {}),
    ...(allowedValues !== undefined ? { allowedValues } : {}),
    ...(expectedType !== undefined ? { expectedType } : {}),
  };
  return attachLineColForNode(reader, issue.nodeId, diagnostic);
}

export function encodeCodecToBytesSync(
  codec: CodecPlugin,
  reader: DocReader,
): Uint8Array | null {
  const normalize = (value: unknown): Uint8Array | undefined => {
    if (value instanceof Uint8Array) return value;
    if (typeof value === 'string') return encoder.encode(value);
    return undefined;
  };
  const isPromiseLike = (value: unknown): boolean =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { readonly then?: unknown }).then === 'function';
  if (typeof codec.encode === 'function') {
    const raw: unknown = codec.encode(reader);
    if (isPromiseLike(raw)) return null;
    const encoded = normalize(raw);
    if (encoded !== undefined) return encoded;
  }
  if (typeof codec.formatDocument === 'function') {
    const formatted = normalize(codec.formatDocument(reader));
    if (formatted !== undefined) return formatted;
  }
  const legacy = codec as CodecPlugin & {
    readonly serialize?: (input: DocReader) => unknown;
  };
  if (typeof legacy.serialize === 'function') {
    const raw: unknown = legacy.serialize(reader);
    if (isPromiseLike(raw)) return null;
    const serialized = normalize(raw);
    if (serialized !== undefined) return serialized;
  }
  if (typeof codec.printSubtree === 'function') {
    const printed = normalize(codec.printSubtree(reader, reader.rootId));
    if (printed !== undefined) return printed;
  }
  return null;
}

export function codecSniffScore(
  codec: CodecPlugin,
  bytes: Uint8Array,
  fileName?: string,
): number {
  if ('sniff' in codec) {
    const candidate = codec as CodecPlugin & {
      readonly sniff?: (input: Uint8Array) => unknown;
    };
    if (typeof candidate.sniff === 'function') {
      const score = candidate.sniff(bytes);
      if (typeof score === 'number' && Number.isFinite(score)) return score;
    }
  }
  if (typeof codec.detect === 'function') {
    const score = codec.detect(bytes, fileName);
    if (typeof score === 'number' && Number.isFinite(score)) return score;
  }
  return 0;
}

export function countChangedLines(beforeText: string, afterText: string): number {
  const a = beforeText.split(/\r?\n/);
  const b = afterText.split(/\r?\n/);
  const maxLen = Math.max(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < maxLen; i++) {
    if (a[i] !== b[i]) changed++;
  }
  return changed;
}
