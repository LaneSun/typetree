import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type {
  CodecFormatOptions,
  CodecPlugin,
} from '@typetree/plugin-sdk';
import { createScanner } from 'jsonc-parser';
import { patchDocumentBytes } from '@typetree/worker-engine';
import {
  encodeJsonStringLiteral,
  isJsonArray,
  isJsonObject,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  type JsonFormatStyle,
} from '../contracts.js';
import { parseJsonc } from './parser.js';
import { sniffJsonStyle } from './style-sniffer.js';

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder('utf-8');

const TokenKind = {
  OpenBrace: 1,
  CloseBrace: 2,
  OpenBracket: 3,
  CloseBracket: 4,
  Comma: 5,
  Colon: 6,
  NullKeyword: 7,
  TrueKeyword: 8,
  FalseKeyword: 9,
  StringLiteral: 10,
  NumericLiteral: 11,
  LineCommentTrivia: 12,
  BlockCommentTrivia: 13,
  LineBreakTrivia: 14,
  Trivia: 15,
  Unknown: 16,
  EOF: 17,
} as const;

const JSON_EXTENSIONS = [
  '.json',
  '.jsonc',
  '.geojson',
  '.webmanifest',
] as const;

const JSON_MIME_TYPES = [
  'application/json',
  'application/jsonc',
  'application/geo+json',
  'application/manifest+json',
] as const;

export interface JsonPrintOptions extends CodecFormatOptions {
  readonly eol?: '\n' | '\r\n';
  readonly trailingNewline?: boolean;
}

function resolveIndent(options?: JsonPrintOptions): string {
  const indent = options?.indent;
  if (indent === undefined) return '  ';
  if (typeof indent === 'string') return indent;
  if (!(indent > 0)) return '';
  return ' '.repeat(Math.min(16, Math.floor(indent)));
}

type PrintTask =
  | { readonly kind: 'node'; readonly id: NodeId; readonly depth: number }
  | { readonly kind: 'text'; readonly text: string };

function printJsonSubtreeInternal(
  reader: DocReader,
  rootNodeId: NodeId,
  indentUnit: string,
  eol: string,
  initialDepth: number,
): Uint8Array {
  if (!reader.exists(rootNodeId)) return new Uint8Array(0);

  const parts: string[] = [];
  const stack: PrintTask[] = [
    { kind: 'node', id: rootNodeId, depth: initialDepth },
  ];
  const compact = indentUnit.length === 0;

  while (stack.length > 0) {
    const task = stack.pop()!;
    if (task.kind === 'text') {
      parts.push(task.text);
      continue;
    }
    const id = task.id;
    const depth = task.depth;
    if (!reader.exists(id)) continue;

    const flags = reader.flags(id);
    if ((flags & FLAG_IS_KEY) !== 0) {
      parts.push(encodeJsonStringLiteral(readJsonKey(reader, id)));
      continue;
    }

    const kind = reader.kind(id);
    if (kind === NodeKind.Error) {
      parts.push(reader.rawText(id));
      continue;
    }

    if (kind === NodeKind.Scalar) {
      const subKind = reader.subKind(id);
      switch (subKind) {
        case ScalarSubKind.Null:
          parts.push('null');
          break;
        case ScalarSubKind.BoolTrue:
          parts.push('true');
          break;
        case ScalarSubKind.BoolFalse:
          parts.push('false');
          break;
        case ScalarSubKind.Number:
        case ScalarSubKind.BigInt:
          parts.push(readJsonNumberRaw(reader, id));
          break;
        case ScalarSubKind.String:
        default:
          parts.push(encodeJsonStringLiteral(readJsonString(reader, id)));
          break;
      }
      continue;
    }

    if (isJsonObject(reader, id)) {
      const kids: NodeId[] = [];
      for (const child of reader.childrenOf(id)) {
        if (reader.exists(child)) kids.push(child);
      }
      if (kids.length === 0) {
        parts.push('{}');
        continue;
      }
      parts.push('{');
      const content: PrintTask[] = [];
      const childIndent = indentUnit.repeat(depth + 1);
      const closeIndent = indentUnit.repeat(depth);
      const pairCount = Math.floor(kids.length / 2);
      for (let pair = 0; pair < pairCount; pair++) {
        const keyId = kids[pair * 2]!;
        const valueId = kids[pair * 2 + 1]!;
        if (compact) {
          if (pair > 0) content.push({ kind: 'text', text: ',' });
          content.push({ kind: 'node', id: keyId, depth: depth + 1 });
          content.push({ kind: 'text', text: ':' });
          content.push({ kind: 'node', id: valueId, depth: depth + 1 });
        } else {
          content.push({
            kind: 'text',
            text: (pair > 0 ? ',' : '') + eol + childIndent,
          });
          content.push({ kind: 'node', id: keyId, depth: depth + 1 });
          content.push({ kind: 'text', text: ': ' });
          content.push({ kind: 'node', id: valueId, depth: depth + 1 });
        }
      }
      if (kids.length % 2 === 1) {
        const lastId = kids[kids.length - 1]!;
        if (compact) {
          if (pairCount > 0) content.push({ kind: 'text', text: ',' });
          content.push({ kind: 'node', id: lastId, depth: depth + 1 });
        } else {
          content.push({
            kind: 'text',
            text: (pairCount > 0 ? ',' : '') + eol + childIndent,
          });
          content.push({ kind: 'node', id: lastId, depth: depth + 1 });
        }
      }
      content.push({
        kind: 'text',
        text: compact ? '}' : eol + closeIndent + '}',
      });
      for (let i = content.length - 1; i >= 0; i--) {
        stack.push(content[i]!);
      }
      continue;
    }

    if (isJsonArray(reader, id)) {
      const kids: NodeId[] = [];
      for (const child of reader.childrenOf(id)) {
        if (reader.exists(child)) kids.push(child);
      }
      if (kids.length === 0) {
        parts.push('[]');
        continue;
      }
      parts.push('[');
      const content: PrintTask[] = [];
      const childIndent = indentUnit.repeat(depth + 1);
      const closeIndent = indentUnit.repeat(depth);
      for (let i = 0; i < kids.length; i++) {
        const childId = kids[i]!;
        if (compact) {
          if (i > 0) content.push({ kind: 'text', text: ',' });
          content.push({ kind: 'node', id: childId, depth: depth + 1 });
        } else {
          content.push({
            kind: 'text',
            text: (i > 0 ? ',' : '') + eol + childIndent,
          });
          content.push({ kind: 'node', id: childId, depth: depth + 1 });
        }
      }
      content.push({
        kind: 'text',
        text: compact ? ']' : eol + closeIndent + ']',
      });
      for (let i = content.length - 1; i >= 0; i--) {
        stack.push(content[i]!);
      }
      continue;
    }

    parts.push(reader.rawText(id));
  }

  return sharedEncoder.encode(parts.join(''));
}

function ancestorDepth(reader: DocReader, nodeId: NodeId): number {
  let depth = 0;
  let current = reader.parent(nodeId);
  let guard = 0;
  while (current !== NONE_ID && guard++ < 1_000_000) {
    depth++;
    const next = reader.parent(current);
    if (next === current) break;
    current = next;
  }
  return depth;
}

export function printJsonDirtySubtree(
  reader: DocReader,
  nodeId: NodeId,
  options?: JsonPrintOptions,
): Uint8Array {
  if (!reader.exists(nodeId)) return new Uint8Array(0);
  const indentUnit = resolveIndent(options);
  const eol = options?.eol ?? '\n';
  return printJsonSubtreeInternal(reader, nodeId, indentUnit, eol, 0);
}

export function patchJsonDocument(
  reader: DocReader,
  style?: JsonFormatStyle,
): Uint8Array {
  const effectiveStyle = style ?? sniffJsonStyle(reader.sourceBytes);
  const indentUnit = effectiveStyle.isMinified ? '' : effectiveStyle.indent;
  const eol = effectiveStyle.eol;
  return patchDocumentBytes(reader, (r, id) =>
    printJsonSubtreeInternal(
      r,
      id,
      indentUnit,
      eol,
      effectiveStyle.isMinified ? 0 : ancestorDepth(r, id),
    ),
  );
}

export function formatJsonDocument(
  reader: DocReader,
  options?: JsonPrintOptions,
): Uint8Array {
  if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
    return new Uint8Array(0);
  }
  if (options?.preserveTrivia === true) {
    let style: JsonFormatStyle | undefined;
    if (options.indent !== undefined || options.eol !== undefined) {
      const base = sniffJsonStyle(reader.sourceBytes);
      const resolvedIndent =
        options.indent !== undefined ? resolveIndent(options) : base.indent;
      style = {
        ...base,
        ...(options.indent !== undefined
          ? { indent: resolvedIndent, isMinified: resolvedIndent === '' }
          : {}),
        ...(options.eol !== undefined ? { eol: options.eol } : {}),
      };
    }
    return patchJsonDocument(reader, style);
  }

  let output = printJsonDirtySubtree(reader, reader.rootId, options);
  if (options?.trailingNewline === true) {
    const eol = options.eol ?? '\n';
    const suffix = sharedEncoder.encode(eol);
    const combined = new Uint8Array(output.byteLength + suffix.byteLength);
    combined.set(output, 0);
    combined.set(suffix, output.byteLength);
    output = combined;
  }
  return output;
}

export function minifyJsonDocument(reader: DocReader): Uint8Array {
  return formatJsonDocument(reader, { indent: '' });
}

function hasJsonExtension(fileName: string | undefined): boolean {
  if (fileName === undefined) return false;
  const lower = fileName.toLowerCase();
  for (const extension of JSON_EXTENSIONS) {
    if (lower.endsWith(extension)) return true;
  }
  return false;
}

function detectJsonScore(bytes: Uint8Array, fileName?: string): number {
  const extensionMatch = hasJsonExtension(fileName);
  const inspectLength = Math.min(bytes.byteLength, 4096);
  let hasNul = false;
  let hasNulInFirst512 = false;
  for (let i = 0; i < inspectLength; i++) {
    if (bytes[i] === 0) {
      hasNul = true;
      if (i < 512) hasNulInFirst512 = true;
    }
  }
  if (hasNulInFirst512) {
    return extensionMatch ? 0.5 : 0;
  }

  let contentScore = 0;
  if (!hasNul) {
    const prefix = sharedDecoder.decode(bytes.subarray(0, inspectLength));
    const scanner = createScanner(prefix, true);
    if (prefix.length > 0 && prefix.charCodeAt(0) === 0xfeff) {
      scanner.setPosition(1);
    }
    const first = scanner.scan();
    if (first === TokenKind.OpenBrace) {
      const second = scanner.scan();
      if (
        second === TokenKind.CloseBrace ||
        second === TokenKind.StringLiteral ||
        (bytes.byteLength > inspectLength && second === TokenKind.EOF)
      ) {
        contentScore = 0.85;
      }
    } else if (first === TokenKind.OpenBracket) {
      contentScore = 0.85;
    } else if (
      first === TokenKind.StringLiteral ||
      first === TokenKind.NumericLiteral ||
      first === TokenKind.TrueKeyword ||
      first === TokenKind.FalseKeyword ||
      first === TokenKind.NullKeyword
    ) {
      const tokenError = scanner.getTokenError();
      const next = scanner.scan();
      if (tokenError === 0 && next === TokenKind.EOF) contentScore = 0.55;
    }
  }

  if (extensionMatch) {
    return contentScore > 0 ? 1.0 : 0.9;
  }
  return contentScore;
}

export const jsonCodecPlugin: CodecPlugin = {
  id: 'typetree.codec.json',
  name: 'JSON / JSONC',
  extensions: JSON_EXTENSIONS,
  mimeTypes: JSON_MIME_TYPES,
  detect: (bytes: Uint8Array, fileName?: string): number =>
    detectJsonScore(bytes, fileName),
  parse: parseJsonc,
  printSubtree: printJsonDirtySubtree,
  formatDocument: formatJsonDocument,
};
