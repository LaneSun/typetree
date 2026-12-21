import {
  DocReader,
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_HAS_TRIVIA,
  FLAG_IS_KEY,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type DocStore,
  type NodeId,
  type SerializedSubtree,
  type Transaction,
  type TriviaEntry,
} from '@typetree/core';
import type {
  CodecDiagnostic,
  CodecParseResult,
} from '@typetree/plugin-sdk';
import { createScanner, type JSONScanner } from 'jsonc-parser';
import {
  allocJsonKeySubtree,
  childIdsOf,
  isJsonBigIntLexeme,
  isJsonError,
  isJsonObject,
  isValidJsonNumber,
  readJsonKey,
  readJsonString,
  type JsonCodecMetadata,
  type JsonDuplicateKeyDiagnostic,
} from '../contracts.js';
import { sniffJsonStyle } from './style-sniffer.js';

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

const ScannerError = {
  None: 0,
  UnexpectedEndOfComment: 1,
  UnexpectedEndOfString: 2,
  UnexpectedEndOfNumber: 3,
  InvalidUnicode: 4,
  InvalidEscapeCharacter: 5,
  InvalidCharacter: 6,
} as const;

const MAX_DEPTH = 1024;
const sharedEncoder = new TextEncoder();
const utf8DecoderIgnoreBom = new TextDecoder('utf-8', { ignoreBOM: true });

function isTriviaToken(tok: number): boolean {
  return (
    tok === TokenKind.Trivia ||
    tok === TokenKind.LineBreakTrivia ||
    tok === TokenKind.LineCommentTrivia ||
    tok === TokenKind.BlockCommentTrivia
  );
}

function isValueStartToken(tok: number): boolean {
  return (
    tok === TokenKind.OpenBrace ||
    tok === TokenKind.OpenBracket ||
    tok === TokenKind.NullKeyword ||
    tok === TokenKind.TrueKeyword ||
    tok === TokenKind.FalseKeyword ||
    tok === TokenKind.StringLiteral ||
    tok === TokenKind.NumericLiteral
  );
}

function isMergeableNumberToken(tok: number): boolean {
  return (
    tok === TokenKind.NumericLiteral ||
    tok === TokenKind.Unknown ||
    tok === TokenKind.TrueKeyword ||
    tok === TokenKind.FalseKeyword ||
    tok === TokenKind.NullKeyword
  );
}

const BYTE_MAPPER_CHECKPOINT_STRIDE = 128;

interface Utf8Sequence {
  readonly codePoint: number;
  readonly nextPos: number;
}

function readUtf8Sequence(bytes: Uint8Array, start: number): Utf8Sequence {
  const len = bytes.byteLength;
  if (start >= len) {
    return { codePoint: 0xfffd, nextPos: len };
  }
  const first = bytes[start]!;
  if (first <= 0x7f) {
    return { codePoint: first, nextPos: start + 1 };
  }
  let bytesNeeded: number;
  let codePoint: number;
  let lowerBoundary = 0x80;
  let upperBoundary = 0xbf;
  if (first >= 0xc2 && first <= 0xdf) {
    bytesNeeded = 1;
    codePoint = first & 0x1f;
  } else if (first >= 0xe0 && first <= 0xef) {
    if (first === 0xe0) lowerBoundary = 0xa0;
    if (first === 0xed) upperBoundary = 0x9f;
    bytesNeeded = 2;
    codePoint = first & 0x0f;
  } else if (first >= 0xf0 && first <= 0xf4) {
    if (first === 0xf0) lowerBoundary = 0x90;
    if (first === 0xf4) upperBoundary = 0x8f;
    bytesNeeded = 3;
    codePoint = first & 0x07;
  } else {
    return { codePoint: 0xfffd, nextPos: start + 1 };
  }

  let pos = start + 1;
  for (let step = 0; step < bytesNeeded; step++) {
    if (pos >= len) {
      return { codePoint: 0xfffd, nextPos: len };
    }
    const byte = bytes[pos]!;
    if (byte < lowerBoundary || byte > upperBoundary) {
      // Do not consume the offending byte; reprocess it as a new sequence.
      return { codePoint: 0xfffd, nextPos: pos };
    }
    lowerBoundary = 0x80;
    upperBoundary = 0xbf;
    codePoint = (codePoint << 6) | (byte & 0x3f);
    pos += 1;
  }
  return { codePoint, nextPos: pos };
}

function buildFallbackCheckpoints(
  bytes: Uint8Array,
  expectedUtf16Length: number,
): Uint32Array {
  const blocks = Math.ceil(
    expectedUtf16Length / BYTE_MAPPER_CHECKPOINT_STRIDE,
  );
  const checkpoints = new Uint32Array(blocks + 1);
  let outIndex = 0;
  let lastOffset = 0;
  const emit = (codePoint: number, start: number): void => {
    const units = codePoint <= 0xffff ? 1 : 2;
    for (let unit = 0; unit < units; unit++) {
      if (outIndex < expectedUtf16Length) {
        lastOffset = start;
        if (outIndex % BYTE_MAPPER_CHECKPOINT_STRIDE === 0) {
          checkpoints[outIndex / BYTE_MAPPER_CHECKPOINT_STRIDE] = start;
        }
      }
      outIndex++;
    }
  };

  const len = bytes.byteLength;
  let index = 0;
  let bytesNeeded = 0;
  let codePoint = 0;
  let lowerBoundary = 0x80;
  let upperBoundary = 0xbf;
  let seqStart = 0;

  while (index < len) {
    const byte = bytes[index]!;
    if (bytesNeeded === 0) {
      seqStart = index;
      if (byte <= 0x7f) {
        emit(byte, seqStart);
        index++;
      } else if (byte >= 0xc2 && byte <= 0xdf) {
        bytesNeeded = 1;
        codePoint = byte & 0x1f;
        index++;
      } else if (byte >= 0xe0 && byte <= 0xef) {
        if (byte === 0xe0) lowerBoundary = 0xa0;
        if (byte === 0xed) upperBoundary = 0x9f;
        bytesNeeded = 2;
        codePoint = byte & 0x0f;
        index++;
      } else if (byte >= 0xf0 && byte <= 0xf4) {
        if (byte === 0xf0) lowerBoundary = 0x90;
        if (byte === 0xf4) upperBoundary = 0x8f;
        bytesNeeded = 3;
        codePoint = byte & 0x07;
        index++;
      } else {
        emit(0xfffd, seqStart);
        index++;
      }
    } else if (byte < lowerBoundary || byte > upperBoundary) {
      bytesNeeded = 0;
      codePoint = 0;
      lowerBoundary = 0x80;
      upperBoundary = 0xbf;
      emit(0xfffd, seqStart);
      // Do not consume the offending byte; reprocess it as a new sequence.
    } else {
      lowerBoundary = 0x80;
      upperBoundary = 0xbf;
      codePoint = (codePoint << 6) | (byte & 0x3f);
      bytesNeeded--;
      index++;
      if (bytesNeeded === 0) {
        emit(codePoint, seqStart);
        codePoint = 0;
      }
    }
  }

  if (bytesNeeded !== 0) {
    emit(0xfffd, seqStart);
  }

  if (outIndex < expectedUtf16Length) {
    const fillOffset = outIndex > 0 ? lastOffset : 0;
    for (let b = 0; b < blocks; b++) {
      const boundary = b * BYTE_MAPPER_CHECKPOINT_STRIDE;
      if (boundary >= outIndex) {
        checkpoints[b] = fillOffset;
      }
    }
  }
  checkpoints[blocks] = bytes.byteLength;
  return checkpoints;
}

export function createByteMapper(
  text: string,
  bytes: Uint8Array,
): (utf16Index: number) => number {
  const totalBytes = bytes.byteLength;
  const len = text.length;
  if (totalBytes === len) {
    return (i: number): number => {
      if (i <= 0) return 0;
      return i >= len ? totalBytes : i;
    };
  }

  const stride = BYTE_MAPPER_CHECKPOINT_STRIDE;
  const blocks = Math.ceil(len / stride);
  const checkpoints = new Uint32Array(blocks + 1);
  let bytePos = 0;
  let i = 0;
  while (i < len) {
    if (i % stride === 0) {
      checkpoints[i / stride] = bytePos;
    }
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytePos += 1;
      i += 1;
    } else if (code < 0x800) {
      bytePos += 2;
      i += 1;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        if ((i + 1) % stride === 0) {
          checkpoints[(i + 1) / stride] = bytePos;
        }
        bytePos += 4;
        i += 2;
      } else {
        bytePos += 3;
        i += 1;
      }
    } else {
      bytePos += 3;
      i += 1;
    }
  }
  checkpoints[blocks] = bytePos;

  if (bytePos !== totalBytes) {
    const fallback = buildFallbackCheckpoints(bytes, len);
    return (utf16Index: number): number => {
      if (utf16Index <= 0) return fallback[0]!;
      if (utf16Index >= len) return totalBytes;
      const block = Math.floor(utf16Index / stride);
      const start = block * stride;
      let pos = fallback[block]!;
      if (utf16Index === start) return pos;
      let idx = start;
      if (start > 0) {
        const here = text.charCodeAt(start);
        const prev = text.charCodeAt(start - 1);
        if (
          here >= 0xdc00 &&
          here <= 0xdfff &&
          prev >= 0xd800 &&
          prev <= 0xdbff
        ) {
          pos = readUtf8Sequence(bytes, pos).nextPos;
          idx = start + 1;
          if (utf16Index === idx) return pos;
        }
      }
      while (idx < utf16Index) {
        const seq = readUtf8Sequence(bytes, pos);
        const units = seq.codePoint > 0xffff ? 2 : 1;
        if (units === 2 && utf16Index === idx + 1) return pos;
        pos = seq.nextPos;
        idx += units;
      }
      return pos;
    };
  }

  return (utf16Index: number): number => {
    if (utf16Index <= 0) return 0;
    if (utf16Index >= len) return totalBytes;
    const block = Math.floor(utf16Index / stride);
    const start = block * stride;
    let pos = checkpoints[block]!;
    if (utf16Index === start) return pos;
    let idx = start;
    if (start > 0) {
      const here = text.charCodeAt(start);
      const prev = text.charCodeAt(start - 1);
      if (
        here >= 0xdc00 &&
        here <= 0xdfff &&
        prev >= 0xd800 &&
        prev <= 0xdbff
      ) {
        pos += 4;
        idx = start + 1;
        if (utf16Index === idx) return pos;
      }
    }
    while (idx < utf16Index) {
      const code = text.charCodeAt(idx);
      if (code < 0x80) {
        pos += 1;
        idx += 1;
      } else if (code < 0x800) {
        pos += 2;
        idx += 1;
      } else if (code >= 0xd800 && code <= 0xdbff && idx + 1 < len) {
        const next = text.charCodeAt(idx + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          if (utf16Index === idx + 1) return pos;
          pos += 4;
          idx += 2;
          continue;
        }
        pos += 3;
        idx += 1;
      } else {
        pos += 3;
        idx += 1;
      }
    }
    return pos;
  };
}

class JsoncParser {
  readonly builder = new TapeBuilder();
  readonly keys = new KeyInternTable();
  readonly diagnostics: CodecDiagnostic[] = [];
  readonly duplicateKeys: JsonDuplicateKeyDiagnostic[] = [];
  readonly errorNodeIds: NodeId[] = [];
  readonly triviaMap = new Map<NodeId, TriviaEntry>();

  private readonly scanner: JSONScanner;
  private tok: number = TokenKind.EOF;
  private tokStart = 0;
  private tokEnd = 0;
  private tokError: number = ScannerError.None;
  private tokValue = '';
  private prevTokEnd = 0;
  private objectDepth = 0;
  private arrayDepth = 0;
  private pendingLeadingComments: Array<{
    readonly text: string;
    readonly blankLineBefore: boolean;
  }> = [];
  private lastPendingCommentEnd = -1;
  private lastCompletedNodeId: NodeId = NONE_ID;
  private lineBreakSinceLastCompleted = true;
  private lastCommaTrailingCandidate: NodeId = NONE_ID;
  private afterComma = false;

  constructor(
    private readonly text: string,
    private readonly bytes: Uint8Array,
    private readonly toByte: (utf16Index: number) => number,
  ) {
    this.scanner = createScanner(text, false);
    if (text.length > 0 && text.charCodeAt(0) === 0xfeff) {
      this.scanner.setPosition(1);
    }
    this.loadNextToken();
  }

  private appendTrivia(
    id: NodeId,
    side: 'leading' | 'trailing' | 'dangling',
    comment: string,
  ): void {
    const previous = this.triviaMap.get(id);
    const existing = previous?.[side];
    const merged =
      existing !== undefined && existing.length > 0
        ? `${existing}\n${comment}`
        : comment;
    const next: { leading?: string; trailing?: string; dangling?: string } = {};
    if (previous?.leading !== undefined) next.leading = previous.leading;
    if (previous?.trailing !== undefined) next.trailing = previous.trailing;
    if (previous?.dangling !== undefined) next.dangling = previous.dangling;
    next[side] = merged;
    this.triviaMap.set(id, next);
    this.builder.addFlags(id, FLAG_HAS_TRIVIA);
  }

  private joinPendingLeadingComments(): string {
    let out = '';
    for (let i = 0; i < this.pendingLeadingComments.length; i++) {
      const entry = this.pendingLeadingComments[i]!;
      if (i > 0) out += entry.blankLineBefore ? '\n\n' : '\n';
      out += entry.text;
    }
    return out;
  }

  private takePendingLeadingText(): string | undefined {
    if (this.pendingLeadingComments.length === 0) return undefined;
    const text = this.joinPendingLeadingComments();
    this.pendingLeadingComments = [];
    this.lastPendingCommentEnd = -1;
    return text;
  }

  private attachPendingLeading(id: NodeId): void {
    const text = this.takePendingLeadingText();
    if (text === undefined) return;
    this.appendTrivia(id, 'leading', text);
  }

  private flushPendingLeadingToDangling(id: NodeId): void {
    const text = this.takePendingLeadingText();
    if (text === undefined) return;
    this.appendTrivia(id, 'dangling', text);
  }

  private pushPendingLeadingComment(
    text: string,
    offset: number,
    length: number,
  ): void {
    let blankLineBefore = false;
    if (
      this.pendingLeadingComments.length > 0 &&
      this.lastPendingCommentEnd >= 0
    ) {
      let newlines = 0;
      for (let i = this.lastPendingCommentEnd; i < offset; i++) {
        const ch = this.text.charCodeAt(i);
        if (ch === 10) {
          newlines++;
        } else if (ch === 13 && this.text.charCodeAt(i + 1) !== 10) {
          newlines++;
        }
      }
      blankLineBefore = newlines >= 2;
    }
    this.pendingLeadingComments.push({ text, blankLineBefore });
    this.lastPendingCommentEnd = offset + length;
  }

  private classifyAfterComment(
    endUtf16: number,
  ): 'value' | 'newline' | 'close' | 'eof' {
    const probe = createScanner(this.text, false);
    probe.setPosition(endUtf16);
    let sawNewline = false;
    for (;;) {
      const k = probe.scan();
      const off = probe.getTokenOffset();
      const len = probe.getTokenLength();
      if (k === TokenKind.LineBreakTrivia) {
        sawNewline = true;
        continue;
      }
      if (k === TokenKind.Trivia) {
        const slice = this.text.slice(off, off + len);
        if (slice.includes('\n') || slice.includes('\r')) sawNewline = true;
        continue;
      }
      if (
        k === TokenKind.LineCommentTrivia ||
        k === TokenKind.BlockCommentTrivia
      ) {
        continue;
      }
      if (k === TokenKind.EOF) return sawNewline ? 'newline' : 'eof';
      if (k === TokenKind.CloseBrace || k === TokenKind.CloseBracket) {
        return 'close';
      }
      return sawNewline ? 'newline' : 'value';
    }
  }

  private markCompleted(id: NodeId): void {
    this.lastCompletedNodeId = id;
    this.lineBreakSinceLastCompleted = false;
  }

  private loadNextToken(): void {
    for (;;) {
      const k = this.scanner.scan();
      const offset = this.scanner.getTokenOffset();
      const length = this.scanner.getTokenLength();
      const err = this.scanner.getTokenError();
      if (isTriviaToken(k)) {
        if (k === TokenKind.LineBreakTrivia) {
          this.lineBreakSinceLastCompleted = true;
        } else if (
          k === TokenKind.LineCommentTrivia ||
          k === TokenKind.BlockCommentTrivia
        ) {
          if (
            k === TokenKind.BlockCommentTrivia &&
            err === ScannerError.UnexpectedEndOfComment
          ) {
            this.diagnostics.push({
              severity: 'error',
              message: 'Unterminated block comment',
              spanStart: this.toByte(offset),
              spanEnd: this.toByte(offset + length),
              code: 'json.unterminatedComment',
            });
          } else {
            const raw = this.text.slice(offset, offset + length).trim();
            if (raw.length > 0) {
              let attached = false;
              if (this.afterComma && this.lastCommaTrailingCandidate !== NONE_ID) {
                if (!this.lineBreakSinceLastCompleted) {
                  if (k === TokenKind.LineCommentTrivia) {
                    this.appendTrivia(
                      this.lastCommaTrailingCandidate,
                      'trailing',
                      raw,
                    );
                    attached = true;
                  } else {
                    const after = this.classifyAfterComment(offset + length);
                    if (after !== 'value') {
                      this.appendTrivia(
                        this.lastCommaTrailingCandidate,
                        'trailing',
                        raw,
                      );
                      attached = true;
                    }
                  }
                }
              } else if (
                !this.lineBreakSinceLastCompleted &&
                this.lastCompletedNodeId !== NONE_ID
              ) {
                this.appendTrivia(
                  this.lastCompletedNodeId,
                  'trailing',
                  raw,
                );
                attached = true;
              }
              if (!attached) {
                this.pushPendingLeadingComment(raw, offset, length);
              }
              if (raw.includes('\n') || raw.includes('\r')) {
                this.lineBreakSinceLastCompleted = true;
              }
            }
          }
        }
        continue;
      }
      this.tok = k;
      this.tokStart = offset;
      this.tokEnd = offset + length;
      this.tokError = err;
      this.tokValue = this.scanner.getTokenValue();
      this.afterComma = false;
      return;
    }
  }

  private currentToken(): number {
    return this.tok;
  }

  private advance(): void {
    const wasComma = this.tok === TokenKind.Comma;
    this.prevTokEnd = this.tokEnd;
    if (wasComma) {
      this.lastCommaTrailingCandidate = this.lastCompletedNodeId;
      this.lastCompletedNodeId = NONE_ID;
      this.afterComma = true;
      this.lineBreakSinceLastCompleted = false;
    }
    this.loadNextToken();
  }

  private peekTokens(count: number): number[] {
    const probe = createScanner(this.text, true);
    probe.setPosition(this.tokEnd);
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const k = probe.scan();
      out.push(k);
      if (k === TokenKind.EOF) break;
    }
    return out;
  }

  private addError(
    startUtf16: number,
    endUtf16: number,
    code: string,
    message: string,
  ): NodeId {
    const spanStart = this.toByte(startUtf16);
    const spanEnd = this.toByte(endUtf16);
    const id = this.builder.allocNode(
      NodeKind.Error,
      0,
      FLAG_HAS_ERROR,
      0,
      spanStart,
      spanEnd,
    );
    this.attachPendingLeading(id);
    this.errorNodeIds.push(id);
    this.diagnostics.push({
      severity: 'error',
      message,
      spanStart,
      spanEnd,
      code,
    });
    return id;
  }

  private mergeAdjacentNumberTokens(): void {
    if (this.tokEnd >= this.text.length) return;
    const ch = this.text.charCodeAt(this.tokEnd);
    if (
      ch === 44 ||
      ch === 93 ||
      ch === 125 ||
      ch === 32 ||
      ch === 9 ||
      ch === 10 ||
      ch === 13 ||
      ch === 47
    ) {
      return;
    }
    let end = this.tokEnd;
    const probe = createScanner(this.text, false);
    probe.setPosition(end);
    let mergeCount = 0;
    for (;;) {
      const k = probe.scan();
      const ns = probe.getTokenOffset();
      const ne = ns + probe.getTokenLength();
      if (ns !== end) break;
      if (!isMergeableNumberToken(k)) break;
      end = ne;
      mergeCount++;
    }
    if (mergeCount === 0) return;
    for (let i = 0; i < mergeCount; i++) {
      this.scanner.scan();
    }
    this.tokEnd = end;
    this.tokValue = this.text.slice(this.tokStart, end);
  }

  private parseNumberToken(): NodeId {
    this.mergeAdjacentNumberTokens();
    const spanStart = this.tokStart;
    const spanEnd = this.tokEnd;
    const raw = this.text.slice(spanStart, spanEnd);
    let id: NodeId;
    if (
      this.tokError !== ScannerError.None ||
      !isValidJsonNumber(raw)
    ) {
      id = this.addError(
        spanStart,
        spanEnd,
        'json.invalidNumber',
        `Invalid number literal: ${raw}`,
      );
    } else {
      const subKind = isJsonBigIntLexeme(raw)
        ? ScalarSubKind.BigInt
        : ScalarSubKind.Number;
      id = this.builder.addScalar(
        subKind,
        this.toByte(spanStart),
        this.toByte(spanEnd),
      );
    }
    this.attachPendingLeading(id);
    this.markCompleted(id);
    this.advance();
    return id;
  }

  private parseStringToken(): NodeId {
    const start = this.tokStart;
    const end = this.tokEnd;
    const err = this.tokError;
    let id: NodeId;
    if (err !== ScannerError.None) {
      const unterminated = err === ScannerError.UnexpectedEndOfString;
      id = this.addError(
        start,
        end,
        unterminated ? 'json.unterminatedString' : 'json.invalidString',
        unterminated ? 'Unterminated string literal' : 'Invalid string literal',
      );
    } else {
      id = this.builder.addScalar(
        ScalarSubKind.String,
        this.toByte(start),
        this.toByte(end),
      );
    }
    this.attachPendingLeading(id);
    this.markCompleted(id);
    this.advance();
    return id;
  }

  private parseValue(depth: number): NodeId {
    switch (this.tok) {
      case TokenKind.OpenBrace: {
        if (depth >= MAX_DEPTH) return this.parseDepthExceeded();
        return this.parseObject(depth + 1);
      }
      case TokenKind.OpenBracket: {
        if (depth >= MAX_DEPTH) return this.parseDepthExceeded();
        return this.parseArray(depth + 1);
      }
      case TokenKind.NullKeyword: {
        const id = this.builder.addScalar(
          ScalarSubKind.Null,
          this.toByte(this.tokStart),
          this.toByte(this.tokEnd),
        );
        this.attachPendingLeading(id);
        this.markCompleted(id);
        this.advance();
        return id;
      }
      case TokenKind.TrueKeyword: {
        const id = this.builder.addScalar(
          ScalarSubKind.BoolTrue,
          this.toByte(this.tokStart),
          this.toByte(this.tokEnd),
        );
        this.attachPendingLeading(id);
        this.markCompleted(id);
        this.advance();
        return id;
      }
      case TokenKind.FalseKeyword: {
        const id = this.builder.addScalar(
          ScalarSubKind.BoolFalse,
          this.toByte(this.tokStart),
          this.toByte(this.tokEnd),
        );
        this.attachPendingLeading(id);
        this.markCompleted(id);
        this.advance();
        return id;
      }
      case TokenKind.StringLiteral:
        return this.parseStringToken();
      case TokenKind.NumericLiteral:
        return this.parseNumberToken();
      case TokenKind.EOF: {
        const pos = this.prevTokEnd;
        return this.addError(
          pos,
          pos,
          'json.expectedValue',
          'Expected a value',
        );
      }
      default: {
        const start = this.tokStart;
        const end = this.tokEnd;
        this.advance();
        return this.addError(
          start,
          end,
          'json.unexpectedToken',
          'Unexpected token',
        );
      }
    }
  }

  private parseObjectValue(depth: number): NodeId {
    if (isValueStartToken(this.tok)) {
      return this.parseValue(depth);
    }
    if (this.tok === TokenKind.EOF) {
      const pos = this.prevTokEnd;
      return this.addError(
        pos,
        pos,
        'json.expectedValue',
        'Expected a value',
      );
    }
    if (
      this.tok === TokenKind.Comma ||
      this.tok === TokenKind.CloseBrace ||
      this.tok === TokenKind.CloseBracket ||
      this.tok === TokenKind.Colon
    ) {
      const pos = this.tokStart;
      return this.addError(
        pos,
        pos,
        'json.expectedValue',
        'Expected a value',
      );
    }
    const start = this.tokStart;
    const end = this.tokEnd;
    this.advance();
    return this.addError(
      start,
      end,
      'json.expectedValue',
      'Expected a value',
    );
  }

  private parseDepthExceeded(): NodeId {
    const start = this.tokStart;
    const startKind = this.tok;
    const stack: number[] = [
      startKind === TokenKind.OpenBrace
        ? TokenKind.CloseBrace
        : TokenKind.CloseBracket,
    ];
    let end = this.tokEnd;
    this.advance();
    while (stack.length > 0 && this.tok !== TokenKind.EOF) {
      const t = this.tok;
      if (t === TokenKind.OpenBrace) {
        stack.push(TokenKind.CloseBrace);
        end = this.tokEnd;
        this.advance();
      } else if (t === TokenKind.OpenBracket) {
        stack.push(TokenKind.CloseBracket);
        end = this.tokEnd;
        this.advance();
      } else if (t === stack[stack.length - 1]) {
        stack.pop();
        end = this.tokEnd;
        this.advance();
      } else if (t === TokenKind.CloseBrace || t === TokenKind.CloseBracket) {
        // Mismatched closer; leave it for the enclosing parser.
        break;
      } else {
        end = this.tokEnd;
        this.advance();
      }
    }
    if (stack.length > 0 && this.tok === TokenKind.EOF) {
      end = Math.max(start + 1, this.prevTokEnd);
    }
    return this.addError(
      start,
      end,
      'json.unexpectedToken',
      `Maximum nesting depth of ${MAX_DEPTH} exceeded`,
    );
  }

  private parseObject(depth: number): NodeId {
    const objStartUtf16 = this.tokStart;
    const objStartByte = this.toByte(objStartUtf16);
    const objId = this.builder.addContainer(
      NodeKind.Mapping,
      objStartByte,
      objStartByte,
    );
    this.attachPendingLeading(objId);
    const keyOccurrences = new Map<string, NodeId[]>();
    const dupEntries: Array<{
      readonly key: string;
      readonly firstKeyNodeId: NodeId;
      readonly duplicateKeyNodeId: NodeId;
    }> = [];
    this.objectDepth++;
    let spanFinalized = false;
    let betweenPairs = false;
    let skipCommaDiagnostic = false;
    this.lineBreakSinceLastCompleted = true;
    this.advance();

    try {
      for (;;) {
        if (this.tok === TokenKind.EOF) break;

        if (this.tok === TokenKind.CloseBrace) {
          const closeEnd = this.tokEnd;
          this.flushPendingLeadingToDangling(objId);
          this.markCompleted(objId);
          this.advance();
          this.builder.setSpan(objId, objStartByte, this.toByte(closeEnd));
          spanFinalized = true;
          break;
        }

        if (this.tok === TokenKind.CloseBracket) {
          const p = this.peekTokens(3);
          const p0 = p[0];
          const p1 = p[1];
          const p2 = p[2];
          const isOuterObjectContinuation =
            (p0 === TokenKind.Comma &&
              p1 === TokenKind.StringLiteral &&
              p2 === TokenKind.Colon) ||
            (p0 === TokenKind.Comma && p1 === TokenKind.CloseBrace) ||
            (p0 === TokenKind.StringLiteral && p1 === TokenKind.Colon);
          if (this.objectDepth > 1 && isOuterObjectContinuation) {
            const badStart = this.tokStart;
            const badEnd = this.tokEnd;
            const keyId = this.builder.addKey(
              this.keys.intern(''),
              this.toByte(badStart),
              this.toByte(badStart),
              FLAG_HAS_ERROR,
            );
            const valId = this.addError(
              badStart,
              badEnd,
              'json.mismatchedDelimiter',
              'Mismatched "]" in object',
            );
            this.builder.appendChild(objId, keyId);
            this.builder.appendChild(objId, valId);
            this.advance();
            this.builder.setSpan(objId, objStartByte, this.toByte(badEnd));
            spanFinalized = true;
            break;
          }
          if (this.arrayDepth > 0) {
            const diagStart = this.tokStart;
            const diagEnd = this.tokEnd;
            this.diagnostics.push({
              severity: 'error',
              message: 'Expected "}"',
              spanStart: this.toByte(diagStart),
              spanEnd: this.toByte(diagEnd),
              code: 'json.expectedCloseBrace',
            });
            this.flushPendingLeadingToDangling(objId);
            const endPos = Math.max(objStartUtf16 + 1, this.prevTokEnd);
            this.builder.setSpan(objId, objStartByte, this.toByte(endPos));
            spanFinalized = true;
            break;
          }
          const badStart = this.tokStart;
          const badEnd = this.tokEnd;
          const keyId = this.builder.addKey(
            this.keys.intern(''),
            this.toByte(badStart),
            this.toByte(badStart),
            FLAG_HAS_ERROR,
          );
          const valId = this.addError(
            badStart,
            badEnd,
            'json.unexpectedToken',
            'Unexpected "]" in object',
          );
          this.builder.appendChild(objId, keyId);
          this.builder.appendChild(objId, valId);
          this.advance();
          if (this.currentToken() === TokenKind.Comma) this.advance();
          betweenPairs = false;
          skipCommaDiagnostic = false;
          continue;
        }

        if (betweenPairs) {
          if (this.tok === TokenKind.Comma) {
            this.advance();
            betweenPairs = false;
            skipCommaDiagnostic = false;
            continue;
          }
          if (skipCommaDiagnostic && this.tok === TokenKind.StringLiteral) {
            skipCommaDiagnostic = false;
            betweenPairs = false;
          } else {
            this.diagnostics.push({
              severity: 'error',
              message: 'Expected ","',
              spanStart: this.toByte(this.tokStart),
              spanEnd: this.toByte(this.tokEnd),
              code: 'json.expectedComma',
            });
            skipCommaDiagnostic = false;
            betweenPairs = false;
          }
        }

        if (this.tok === TokenKind.Comma) {
          const badStart = this.tokStart;
          const badEnd = this.tokEnd;
          const keyId = this.builder.addKey(
            this.keys.intern(''),
            this.toByte(badStart),
            this.toByte(badStart),
            FLAG_HAS_ERROR,
          );
          const valId = this.addError(
            badStart,
            badEnd,
            'json.expectedValue',
            'Unexpected "," in object',
          );
          this.builder.appendChild(objId, keyId);
          this.builder.appendChild(objId, valId);
          this.advance();
          betweenPairs = false;
          skipCommaDiagnostic = false;
          continue;
        }

        if (this.tok === TokenKind.Colon) {
          const badStart = this.tokStart;
          const badEnd = this.tokEnd;
          const keyId = this.addError(
            badStart,
            badEnd,
            'json.unexpectedToken',
            'Expected property name',
          );
          this.builder.appendChild(objId, keyId);
          this.advance();
          const valueId = this.parseObjectValue(depth);
          this.builder.appendChild(objId, valueId);
          betweenPairs = true;
          skipCommaDiagnostic = false;
          continue;
        }

        if (this.tok === TokenKind.StringLiteral) {
          let keyId: NodeId;
          if (this.tokError !== ScannerError.None) {
            const start = this.tokStart;
            const end = this.tokEnd;
            const err = this.tokError;
            const unterminated = err === ScannerError.UnexpectedEndOfString;
            keyId = this.addError(
              start,
              end,
              unterminated ? 'json.unterminatedString' : 'json.invalidString',
              unterminated
                ? 'Unterminated string literal'
                : 'Invalid string literal',
            );
          } else {
            const key = this.tokValue;
            const byteStart = this.toByte(this.tokStart);
            const byteEnd = this.toByte(this.tokEnd);
            const existing = keyOccurrences.get(key);
            if (existing === undefined) {
              keyId = this.builder.addKey(
                this.keys.intern(key),
                byteStart,
                byteEnd,
                0,
              );
              keyOccurrences.set(key, [keyId]);
            } else {
              keyId = this.builder.addKey(
                this.keys.intern(key),
                byteStart,
                byteEnd,
                FLAG_HAS_DUP_KEY,
              );
              existing.push(keyId);
              this.diagnostics.push({
                severity: 'warning',
                message: `Duplicate key "${key}"`,
                spanStart: byteStart,
                spanEnd: byteEnd,
                code: 'json.duplicateKey',
              });
              dupEntries.push({
                key,
                firstKeyNodeId: existing[0]!,
                duplicateKeyNodeId: keyId,
              });
            }
          }
          this.attachPendingLeading(keyId);
          this.markCompleted(keyId);
          this.builder.appendChild(objId, keyId);
          this.advance();

          let adjacentKeyAfterMissingColon = false;
          if (this.currentToken() === TokenKind.Colon) {
            this.lineBreakSinceLastCompleted = true;
            this.advance();
            const valueId = this.parseObjectValue(depth);
            this.builder.appendChild(objId, valueId);
          } else {
            this.diagnostics.push({
              severity: 'error',
              message: 'Expected ":"',
              spanStart: this.toByte(this.prevTokEnd),
              spanEnd: this.toByte(Math.max(this.prevTokEnd, this.tokStart)),
              code: 'json.expectedColon',
            });
            if (this.tok === TokenKind.StringLiteral) {
              const p = this.peekTokens(2);
              if (p[0] === TokenKind.Colon) {
                adjacentKeyAfterMissingColon = true;
              }
            }
            if (adjacentKeyAfterMissingColon) {
              const pos = this.prevTokEnd;
              const valueId = this.addError(
                pos,
                pos,
                'json.expectedValue',
                'Expected a value',
              );
              this.builder.appendChild(objId, valueId);
            } else if (isValueStartToken(this.tok)) {
              const valueId = this.parseValue(depth);
              this.builder.appendChild(objId, valueId);
            } else {
              const valueId = this.parseObjectValue(depth);
              this.builder.appendChild(objId, valueId);
            }
          }
          betweenPairs = true;
          skipCommaDiagnostic = adjacentKeyAfterMissingColon;
          continue;
        }

        const badStart = this.tokStart;
        this.advance();
        while (
          this.tok !== TokenKind.Comma &&
          this.tok !== TokenKind.CloseBrace &&
          this.tok !== TokenKind.CloseBracket &&
          this.tok !== TokenKind.Colon &&
          this.tok !== TokenKind.EOF &&
          !(
            this.tok === TokenKind.StringLiteral &&
            this.peekTokens(1)[0] === TokenKind.Colon
          )
        ) {
          this.advance();
        }
        const badEnd = this.prevTokEnd;
        if (this.tok === TokenKind.Colon) {
          const keyId = this.addError(
            badStart,
            badEnd,
            'json.unexpectedToken',
            'Expected property name',
          );
          this.builder.appendChild(objId, keyId);
          this.advance();
          const valueId = this.parseObjectValue(depth);
          this.builder.appendChild(objId, valueId);
        } else {
          const keyId = this.builder.addKey(
            this.keys.intern(''),
            this.toByte(badStart),
            this.toByte(badStart),
            FLAG_HAS_ERROR,
          );
          const valueId = this.addError(
            badStart,
            badEnd,
            'json.unexpectedToken',
            'Unexpected token in object',
          );
          this.builder.appendChild(objId, keyId);
          this.builder.appendChild(objId, valueId);
        }
        betweenPairs = true;
        skipCommaDiagnostic = false;
      }

      if (!spanFinalized) {
        this.flushPendingLeadingToDangling(objId);
        const endPos = Math.max(objStartUtf16 + 1, this.prevTokEnd);
        this.builder.setSpan(objId, objStartByte, this.toByte(endPos));
        this.diagnostics.push({
          severity: 'error',
          message: 'Expected "}"',
          spanStart: this.toByte(this.prevTokEnd),
          spanEnd: this.bytes.byteLength,
          code: 'json.expectedCloseBrace',
        });
      }
    } finally {
      this.objectDepth--;
    }

    for (const entry of dupEntries) {
      const all = keyOccurrences.get(entry.key) ?? [];
      this.duplicateKeys.push({
        mappingId: objId,
        key: entry.key,
        keyNodeIds: all.slice(),
        firstKeyNodeId: entry.firstKeyNodeId,
        duplicateKeyNodeId: entry.duplicateKeyNodeId,
      });
    }
    return objId;
  }

  private parseArray(depth: number): NodeId {
    const arrStartUtf16 = this.tokStart;
    const arrStartByte = this.toByte(arrStartUtf16);
    const arrId = this.builder.addContainer(
      NodeKind.Sequence,
      arrStartByte,
      arrStartByte,
    );
    this.attachPendingLeading(arrId);
    this.arrayDepth++;
    let spanFinalized = false;
    let afterElement = false;
    this.lineBreakSinceLastCompleted = true;
    this.advance();

    try {
      for (;;) {
        if (this.tok === TokenKind.EOF) break;

        if (this.tok === TokenKind.CloseBracket) {
          const closeEnd = this.tokEnd;
          this.flushPendingLeadingToDangling(arrId);
          this.markCompleted(arrId);
          this.advance();
          this.builder.setSpan(arrId, arrStartByte, this.toByte(closeEnd));
          spanFinalized = true;
          break;
        }

        if (this.tok === TokenKind.CloseBrace) {
          if (this.objectDepth > 0) {
            const p = this.peekTokens(3);
            const p0 = p[0];
            const p1 = p[1];
            const p2 = p[2];
            const isMismatchedCloser =
              (p0 === TokenKind.Comma &&
                p1 === TokenKind.StringLiteral &&
                p2 === TokenKind.Colon) ||
              (p0 === TokenKind.Comma && p1 === TokenKind.CloseBrace) ||
              (p0 === TokenKind.StringLiteral && p1 === TokenKind.Colon);
            if (isMismatchedCloser) {
              const start = this.tokStart;
              const end = this.tokEnd;
              const errId = this.addError(
                start,
                end,
                'json.mismatchedDelimiter',
                'Mismatched "}" in array',
              );
              this.builder.appendChild(arrId, errId);
              this.advance();
              this.builder.setSpan(arrId, arrStartByte, this.toByte(end));
              spanFinalized = true;
              break;
            }
            const endPos = Math.max(arrStartUtf16 + 1, this.prevTokEnd);
            this.flushPendingLeadingToDangling(arrId);
            const errId = this.addError(
              endPos,
              endPos,
              'json.expectedCloseBracket',
              'Expected "]"',
            );
            this.builder.appendChild(arrId, errId);
            this.builder.setSpan(arrId, arrStartByte, this.toByte(endPos));
            spanFinalized = true;
            break;
          }
          const start = this.tokStart;
          const end = this.tokEnd;
          const errId = this.addError(
            start,
            end,
            'json.unexpectedToken',
            'Unexpected "}" in array',
          );
          this.builder.appendChild(arrId, errId);
          this.advance();
          if (this.currentToken() === TokenKind.Comma) this.advance();
          afterElement = false;
          continue;
        }

        if (afterElement) {
          if (this.tok === TokenKind.Comma) {
            this.advance();
            afterElement = false;
            continue;
          }
          this.diagnostics.push({
            severity: 'error',
            message: 'Expected ","',
            spanStart: this.toByte(this.tokStart),
            spanEnd: this.toByte(this.tokEnd),
            code: 'json.expectedComma',
          });
          afterElement = false;
        }

        if (this.tok === TokenKind.Comma) {
          const pos = this.tokStart;
          const errId = this.addError(
            pos,
            pos,
            'json.expectedValue',
            'Expected a value',
          );
          this.builder.appendChild(arrId, errId);
          this.advance();
          afterElement = false;
          continue;
        }

        if (isValueStartToken(this.tok)) {
          const valueId = this.parseValue(depth);
          this.builder.appendChild(arrId, valueId);
          afterElement = true;
          continue;
        }

        const start = this.tokStart;
        const end = this.tokEnd;
        this.advance();
        const errId = this.addError(
          start,
          end,
          'json.unexpectedToken',
          'Unexpected token',
        );
        this.builder.appendChild(arrId, errId);
        afterElement = true;
      }

      if (!spanFinalized) {
        this.flushPendingLeadingToDangling(arrId);
        const endPos = Math.max(arrStartUtf16 + 1, this.prevTokEnd);
        this.builder.setSpan(arrId, arrStartByte, this.toByte(endPos));
        this.diagnostics.push({
          severity: 'error',
          message: 'Expected "]"',
          spanStart: this.toByte(this.prevTokEnd),
          spanEnd: this.bytes.byteLength,
          code: 'json.expectedCloseBracket',
        });
      }
    } finally {
      this.arrayDepth--;
    }

    return arrId;
  }

  parseRoot(): NodeId {
    if (this.tok === TokenKind.EOF) {
      const id = this.builder.allocNode(
        NodeKind.Error,
        0,
        FLAG_HAS_ERROR,
        0,
        0,
        this.bytes.byteLength,
      );
      this.attachPendingLeading(id);
      this.errorNodeIds.push(id);
      this.diagnostics.push({
        severity: 'error',
        message: 'Document is empty',
        spanStart: 0,
        spanEnd: this.bytes.byteLength,
        code: 'json.emptyDocument',
      });
      return id;
    }
    const rootId = this.parseValue(0);
    if (this.tok !== TokenKind.EOF) {
      this.diagnostics.push({
        severity: 'error',
        message: 'Unexpected trailing content',
        spanStart: this.toByte(this.tokStart),
        spanEnd: this.bytes.byteLength,
        code: 'json.trailingContent',
      });
    }
    const trailingPending = this.takePendingLeadingText();
    if (trailingPending !== undefined) {
      this.appendTrivia(rootId, 'trailing', trailingPending);
    }
    return rootId;
  }
}

export function parseJsoncWithMeta(
  bytes: Uint8Array,
): CodecParseResult & { readonly meta: JsonCodecMetadata } {
  const text = utf8DecoderIgnoreBom.decode(bytes);
  const toByte = createByteMapper(text, bytes);
  const parser = new JsoncParser(text, bytes, toByte);
  const rootId = parser.parseRoot();
  const finished = parser.builder.finish(rootId);
  const diagnostics: readonly CodecDiagnostic[] = parser.diagnostics;
  const trivia =
    parser.triviaMap.size > 0 ? parser.triviaMap : undefined;
  return {
    tape: finished.tape,
    rootId: finished.rootId,
    keys: parser.keys,
    sourceBytes: bytes,
    diagnostics,
    ...(trivia !== undefined ? { trivia } : {}),
    meta: {
      style: sniffJsonStyle(text),
      diagnostics,
      duplicateKeys: parser.duplicateKeys,
      errorNodeIds: parser.errorNodeIds,
    },
  };
}

export function parseJsonc(bytes: Uint8Array): CodecParseResult {
  const parsed = parseJsoncWithMeta(bytes);
  return {
    tape: parsed.tape,
    rootId: parsed.rootId,
    keys: parsed.keys,
    sourceBytes: parsed.sourceBytes,
    diagnostics: parsed.diagnostics,
    ...(parsed.trivia !== undefined ? { trivia: parsed.trivia } : {}),
  };
}

export function convertSubtreeToSerialized(
  store: DocStore,
  subReader: DocReader,
  sourceId: NodeId,
): SerializedSubtree {
  const id = store.allocId();
  const kind = subReader.kind(sourceId);
  const subKind = subReader.subKind(sourceId);
  const flags = subReader.flags(sourceId);
  const typeExt = subReader.typeExt(sourceId);
  const result: {
    -readonly [K in keyof SerializedSubtree]: SerializedSubtree[K];
  } = {
    id,
    kind,
    subKind,
    flags,
    typeExt,
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
  if ((flags & FLAG_IS_KEY) !== 0) {
    const key = readJsonKey(subReader, sourceId);
    result.raw = key;
    result.keyId = store.reader.keys.intern(key);
  } else if (kind === NodeKind.Scalar) {
    result.raw = subReader.rawText(sourceId);
  }
  const trivia = subReader.triviaOf(sourceId);
  if (trivia !== undefined) {
    const copy: { leading?: string; trailing?: string; dangling?: string } = {};
    if (trivia.leading !== undefined) copy.leading = trivia.leading;
    if (trivia.trailing !== undefined) copy.trailing = trivia.trailing;
    if (trivia.dangling !== undefined) copy.dangling = trivia.dangling;
    result.trivia = copy;
  }
  const children: SerializedSubtree[] = [];
  for (const childId of subReader.childrenOf(sourceId)) {
    children.push(convertSubtreeToSerialized(store, subReader, childId));
  }
  result.children = children;
  return result;
}

export function buildRepairErrorNodeTransaction(
  store: DocStore,
  errorNodeId: NodeId,
  replacementJson: string,
): Transaction | null {
  const reader = store.reader;
  if (!reader.exists(errorNodeId)) return null;
  if (!isJsonError(reader, errorNodeId)) return null;

  const parentId = reader.parent(errorNodeId);
  if (parentId === NONE_ID) return null;

  const siblings = childIdsOf(reader, parentId);
  const index = siblings.indexOf(errorNodeId);
  if (index < 0) return null;

  const replacementBytes = sharedEncoder.encode(replacementJson);
  const parsed = parseJsoncWithMeta(replacementBytes);
  if (
    parsed.rootId === NONE_ID ||
    parsed.meta.errorNodeIds.length > 0 ||
    parsed.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
  ) {
    return null;
  }

  const subReader = new DocReader({
    tape: parsed.tape,
    rootId: parsed.rootId,
    sourceBytes: parsed.sourceBytes,
    keys: parsed.keys,
    baseTrivia: parsed.trivia,
  });

  let replacementSubtree: SerializedSubtree;
  if (isJsonObject(reader, parentId) && index % 2 === 0) {
    if (
      subReader.kind(parsed.rootId) !== NodeKind.Scalar ||
      subReader.subKind(parsed.rootId) !== ScalarSubKind.String
    ) {
      return null;
    }
    const keySub = allocJsonKeySubtree(
      store,
      readJsonString(subReader, parsed.rootId),
    );
    const keyTrivia = subReader.triviaOf(parsed.rootId);
    replacementSubtree =
      keyTrivia !== undefined ? { ...keySub, trivia: keyTrivia } : keySub;
  } else {
    replacementSubtree = convertSubtreeToSerialized(
      store,
      subReader,
      parsed.rootId,
    );
  }

  return {
    steps: [
      {
        type: 'SpliceChildren',
        parentId,
        index,
        deleteCount: 1,
        insert: [replacementSubtree],
      },
    ],
    label: 'Repair error node',
    origin: 'json.repair',
  };
}
