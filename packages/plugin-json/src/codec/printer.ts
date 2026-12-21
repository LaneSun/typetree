import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type {
  CodecFileInfo,
  CodecFormatOptions,
  CodecPlugin,
} from '@typetree/plugin-sdk';
import { createScanner } from 'jsonc-parser';
import { patchDocumentBytes } from '@typetree/worker-engine';
import {
  encodeJsonStringLiteral,
  isJsonArray,
  isJsonObject,
  jsonCommentSyntax,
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
  readonly includeSelfTrivia?: boolean;
  readonly trailingComma?: boolean;
}

function resolveIndent(options?: JsonPrintOptions): string {
  const indent = options?.indent;
  if (indent === undefined) return '  ';
  if (typeof indent === 'string') return indent;
  if (!(indent > 0)) return '';
  return ' '.repeat(Math.min(16, Math.floor(indent)));
}

type PrintTask =
  | {
      readonly kind: 'node';
      readonly id: NodeId;
      readonly depth: number;
      readonly trailingComma?: boolean;
    }
  | { readonly kind: 'text'; readonly text: string };

function formatLeadingTrivia(
  leading: string,
  indentUnit: string,
  depth: number,
  eol: string,
): string {
  const trimmed = leading.trim();
  if (trimmed.length === 0) return '';
  const indent = indentUnit.repeat(depth);
  const lines = trimmed.split(/\r?\n/);
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (i > 0) out += eol;
    if (line.length > 0) {
      if (i > 0) out += indent;
      out += line;
    }
  }
  return out + eol + indent;
}

function formatCommentBlock(
  raw: string | undefined,
  indent: string,
  eol: string,
): string {
  if (raw === undefined) return '';
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  return trimmed
    .split(/\r?\n/)
    .map((line) => {
      const content = line.trim();
      return content.length === 0 ? '' : indent + content;
    })
    .join(eol);
}

function formatTrailingTrivia(
  trailing: string | undefined,
  trailingComma: boolean | undefined,
  indentUnit: string,
  depth: number,
  eol: string,
  emitTrivia: boolean,
): string {
  let out = trailingComma === true ? ',' : '';
  if (!emitTrivia || trailing === undefined) return out;
  const trimmed = trailing.trim();
  if (!trimmed.startsWith('//') && !trimmed.startsWith('/*')) return out;
  const indent = indentUnit.repeat(depth);
  const lines = trimmed.split(/\r?\n/);
  out += ' ' + lines[0]!.trim();
  for (let i = 1; i < lines.length; i++) {
    out += eol + indent + lines[i]!.trim();
  }
  return out;
}

function printJsonSubtreeInternal(
  reader: DocReader,
  rootNodeId: NodeId,
  indentUnit: string,
  eol: string,
  initialDepth: number,
  preserveTrivia: boolean,
  includeSelfTrivia: boolean,
  rootTrailingComma = false,
): Uint8Array {
  if (!reader.exists(rootNodeId)) return new Uint8Array(0);

  const parts: string[] = [];
  const stack: PrintTask[] = [
    {
      kind: 'node',
      id: rootNodeId,
      depth: initialDepth,
      ...(rootTrailingComma ? { trailingComma: true } : {}),
    },
  ];
  const compact = indentUnit.length === 0;
  const triviaEnabled = preserveTrivia && !compact;

  while (stack.length > 0) {
    const task = stack.pop()!;
    if (task.kind === 'text') {
      parts.push(task.text);
      continue;
    }
    const id = task.id;
    const depth = task.depth;
    if (!reader.exists(id)) continue;

    const emitSelfTrivia =
      triviaEnabled && (id !== rootNodeId || includeSelfTrivia);
    const fullTrivia = triviaEnabled ? reader.triviaOf(id) : undefined;
    const selfTrivia = emitSelfTrivia ? fullTrivia : undefined;
    const danglingTrivia = fullTrivia?.dangling;
    const isDocumentRoot = id === reader.rootId;
    if (
      selfTrivia?.leading !== undefined &&
      selfTrivia.leading.trim().length > 0
    ) {
      parts.push(formatLeadingTrivia(selfTrivia.leading, indentUnit, depth, eol));
    }
    const suffix = (trailingComma: boolean | undefined): string => {
      const base = formatTrailingTrivia(
        selfTrivia?.trailing,
        trailingComma,
        indentUnit,
        depth,
        eol,
        emitSelfTrivia && !isDocumentRoot,
      );
      if (emitSelfTrivia && isDocumentRoot) {
        const trailing = selfTrivia?.trailing;
        if (trailing !== undefined && trailing.trim().length > 0) {
          return (
            base +
            eol +
            formatCommentBlock(trailing, indentUnit.repeat(depth), eol)
          );
        }
      }
      return base;
    };

    const flags = reader.flags(id);
    if ((flags & FLAG_IS_KEY) !== 0) {
      parts.push(
        encodeJsonStringLiteral(readJsonKey(reader, id)) +
          suffix(task.trailingComma),
      );
      continue;
    }

    const kind = reader.kind(id);
    if (kind === NodeKind.Error) {
      parts.push(reader.rawText(id) + suffix(task.trailingComma));
      continue;
    }

    if (kind === NodeKind.Scalar) {
      const subKind = reader.subKind(id);
      let body: string;
      switch (subKind) {
        case ScalarSubKind.Null:
          body = 'null';
          break;
        case ScalarSubKind.BoolTrue:
          body = 'true';
          break;
        case ScalarSubKind.BoolFalse:
          body = 'false';
          break;
        case ScalarSubKind.Number:
        case ScalarSubKind.BigInt:
          body = readJsonNumberRaw(reader, id);
          break;
        case ScalarSubKind.String:
        default:
          body = encodeJsonStringLiteral(readJsonString(reader, id));
          break;
      }
      parts.push(body + suffix(task.trailingComma));
      continue;
    }

    if (isJsonObject(reader, id)) {
      const kids: NodeId[] = [];
      for (const child of reader.childrenOf(id)) {
        if (reader.exists(child)) kids.push(child);
      }
      if (kids.length === 0) {
        const danglingBlock = formatCommentBlock(
          danglingTrivia,
          indentUnit.repeat(depth + 1),
          eol,
        );
        if (!compact && danglingBlock.length > 0) {
          parts.push(
            '{' +
              eol +
              danglingBlock +
              eol +
              indentUnit.repeat(depth) +
              '}' +
              suffix(task.trailingComma),
          );
        } else {
          parts.push('{}' + suffix(task.trailingComma));
        }
        continue;
      }
      parts.push('{');
      const content: PrintTask[] = [];
      const childIndent = indentUnit.repeat(depth + 1);
      const closeIndent = indentUnit.repeat(depth);
      const pairCount = Math.floor(kids.length / 2);
      const hasOddChild = kids.length % 2 === 1;
      for (let pair = 0; pair < pairCount; pair++) {
        const keyId = kids[pair * 2]!;
        const valueId = kids[pair * 2 + 1]!;
        if (!compact) {
          content.push({ kind: 'text', text: eol + childIndent });
        }
        content.push({ kind: 'node', id: keyId, depth: depth + 1 });
        let colonText = compact ? ':' : ': ';
        if (!compact && triviaEnabled) {
          const keyTrailing = reader.triviaOf(keyId)?.trailing;
          if (
            keyTrailing !== undefined &&
            keyTrailing.trim().startsWith('//')
          ) {
            colonText = eol + childIndent + ': ';
          }
        }
        content.push({ kind: 'text', text: colonText });
        const valueHasComma = pair < pairCount - 1 || hasOddChild;
        content.push({
          kind: 'node',
          id: valueId,
          depth: depth + 1,
          trailingComma: valueHasComma,
        });
      }
      if (hasOddChild) {
        const lastId = kids[kids.length - 1]!;
        if (!compact) {
          content.push({ kind: 'text', text: eol + childIndent });
        }
        content.push({ kind: 'node', id: lastId, depth: depth + 1 });
      }
      if (!compact && danglingTrivia !== undefined) {
        const danglingBlock = formatCommentBlock(
          danglingTrivia,
          childIndent,
          eol,
        );
        if (danglingBlock.length > 0) {
          content.push({ kind: 'text', text: eol + danglingBlock });
        }
      }
      content.push({
        kind: 'text',
        text:
          (compact ? '}' : eol + closeIndent + '}') +
          suffix(task.trailingComma),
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
        const danglingBlock = formatCommentBlock(
          danglingTrivia,
          indentUnit.repeat(depth + 1),
          eol,
        );
        if (!compact && danglingBlock.length > 0) {
          parts.push(
            '[' +
              eol +
              danglingBlock +
              eol +
              indentUnit.repeat(depth) +
              ']' +
              suffix(task.trailingComma),
          );
        } else {
          parts.push('[]' + suffix(task.trailingComma));
        }
        continue;
      }
      parts.push('[');
      const content: PrintTask[] = [];
      const childIndent = indentUnit.repeat(depth + 1);
      const closeIndent = indentUnit.repeat(depth);
      for (let i = 0; i < kids.length; i++) {
        const childId = kids[i]!;
        if (!compact) {
          content.push({ kind: 'text', text: eol + childIndent });
        }
        content.push({
          kind: 'node',
          id: childId,
          depth: depth + 1,
          trailingComma: i < kids.length - 1,
        });
      }
      if (!compact && danglingTrivia !== undefined) {
        const danglingBlock = formatCommentBlock(
          danglingTrivia,
          childIndent,
          eol,
        );
        if (danglingBlock.length > 0) {
          content.push({ kind: 'text', text: eol + danglingBlock });
        }
      }
      content.push({
        kind: 'text',
        text:
          (compact ? ']' : eol + closeIndent + ']') +
          suffix(task.trailingComma),
      });
      for (let i = content.length - 1; i >= 0; i--) {
        stack.push(content[i]!);
      }
      continue;
    }

    parts.push(reader.rawText(id) + suffix(task.trailingComma));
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
  const preserveTrivia = options?.preserveTrivia !== false;
  const includeSelfTrivia = options?.includeSelfTrivia !== false;
  const trailingComma = options?.trailingComma === true;
  return printJsonSubtreeInternal(
    reader,
    nodeId,
    indentUnit,
    eol,
    0,
    preserveTrivia,
    includeSelfTrivia,
    trailingComma,
  );
}

export function patchJsonDocument(
  reader: DocReader,
  style?: JsonFormatStyle,
): Uint8Array {
  const effectiveStyle = style ?? sniffJsonStyle(reader.sourceBytes);
  const indentUnit = effectiveStyle.isMinified
    ? reader.hasAnyTrivia
      ? '  '
      : ''
    : effectiveStyle.indent;
  const eol = effectiveStyle.eol;
  return patchDocumentBytes(reader, {
    reprintParentOnChildTrivia: true,
    printDirtySubtree: (r, id, depth) =>
      printJsonSubtreeInternal(
        r,
        id,
        indentUnit,
        eol,
        depth ?? ancestorDepth(r, id),
        true,
        id === r.rootId && r.hasOuterTriviaOverride(id),
      ),
    formatOuterTrivia: (r, id, side) => {
      const trivia = r.triviaOf(id);
      if (trivia === undefined) return new Uint8Array(0);
      const raw = side === 'leading' ? trivia.leading : trivia.trailing;
      if (raw === undefined || raw.trim().length === 0) {
        return new Uint8Array(0);
      }
      if (side === 'leading') {
        return sharedEncoder.encode(
          formatLeadingTrivia(raw, indentUnit, 0, eol),
        );
      }
      return sharedEncoder.encode(eol + formatCommentBlock(raw, '', eol));
    },
  });
}

export function formatJsonDocument(
  reader: DocReader,
  options?: JsonPrintOptions,
): Uint8Array {
  if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
    return new Uint8Array(0);
  }
  if (
    options?.preserveTrivia === true &&
    options.indent === undefined &&
    options.eol === undefined
  ) {
    return patchJsonDocument(reader, undefined);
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
  return formatJsonDocument(reader, { indent: '', preserveTrivia: false });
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
  badgeLabel: 'JSON',
  editorLanguage: 'json',
  binary: false,
  defaultViewMode: 'tree',
  comments: jsonCommentSyntax,
  resolveFileInfo(fileName: string): CodecFileInfo {
    if (fileName.toLowerCase().endsWith('.jsonc')) {
      return {
        formatLabel: 'JSONC',
        editorLanguage: 'jsonc',
        mimeType: 'application/json',
      };
    }
    return {
      formatLabel: 'JSON',
      editorLanguage: 'json',
      mimeType: 'application/json',
    };
  },
  detect: (bytes: Uint8Array, fileName?: string): number =>
    detectJsonScore(bytes, fileName),
  parse: parseJsonc,
  encode(reader: DocReader, options?: CodecFormatOptions): Uint8Array {
    const printOptions = options as JsonPrintOptions | undefined;
    if (
      printOptions?.preserveTrivia !== false &&
      printOptions?.indent === undefined &&
      printOptions?.eol === undefined
    ) {
      return patchJsonDocument(reader, undefined);
    }
    return formatJsonDocument(reader, printOptions);
  },
  printSubtree: printJsonDirtySubtree,
  formatDocument: formatJsonDocument,
  minifyDocument: minifyJsonDocument,
};
