import { createScanner } from 'jsonc-parser';
import type { JsonFormatStyle } from '../contracts.js';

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

const SAMPLE_LIMIT = 262_144;

export function sniffJsonStyle(bytes: Uint8Array | string): JsonFormatStyle {
  const text = typeof bytes === 'string' ? bytes : sharedDecoder.decode(bytes);
  const trailingNewline = text.endsWith('\n') || text.endsWith('\r');
  const sample =
    text.length > SAMPLE_LIMIT ? text.slice(0, SAMPLE_LIMIT) : text;

  const scanner = createScanner(sample, false);
  if (sample.length > 0 && sample.charCodeAt(0) === 0xfeff) {
    scanner.setPosition(1);
  }

  let crlfCount = 0;
  let lfCount = 0;
  let hasComments = false;
  let hasTrailingCommas = false;
  let lastSigTok = 0;
  let significantTokenCount = 0;

  let atLineStart = true;
  let pendingIndent = '';
  let pendingInteriorBreak = false;
  let pendingInteriorSpace = false;
  let interiorLineBreaks = 0;
  let interiorSpaces = 0;

  let tabLines = 0;
  let spaceLines = 0;
  let prevSpaceIndent = 0;
  const spaceDeltaCounts = new Map<number, number>();

  for (;;) {
    const tok = scanner.scan();
    if (tok === TokenKind.EOF) break;

    if (tok === TokenKind.LineBreakTrivia) {
      const val = scanner.getTokenValue();
      if (val === '\r\n') crlfCount++;
      else lfCount++;
      atLineStart = true;
      pendingIndent = '';
      if (significantTokenCount > 0) pendingInteriorBreak = true;
      continue;
    }

    if (tok === TokenKind.Trivia) {
      const val = scanner.getTokenValue();
      if (atLineStart) {
        pendingIndent += val;
      } else if (significantTokenCount > 0) {
        pendingInteriorSpace = true;
      }
      continue;
    }

    if (
      tok === TokenKind.LineCommentTrivia ||
      tok === TokenKind.BlockCommentTrivia
    ) {
      hasComments = true;
      atLineStart = false;
      pendingIndent = '';
      continue;
    }

    if (pendingInteriorBreak) {
      interiorLineBreaks++;
      pendingInteriorBreak = false;
    }
    if (pendingInteriorSpace) {
      interiorSpaces++;
      pendingInteriorSpace = false;
    }

    if (atLineStart) {
      if (pendingIndent.length > 0 && /^\t+$/.test(pendingIndent)) {
        tabLines++;
        prevSpaceIndent = 0;
      } else if (/^ *$/.test(pendingIndent)) {
        const currSpaces = pendingIndent.length;
        if (currSpaces > 0) spaceLines++;
        const delta = Math.abs(currSpaces - prevSpaceIndent);
        if (delta > 0 && delta <= 16) {
          spaceDeltaCounts.set(delta, (spaceDeltaCounts.get(delta) ?? 0) + 1);
        }
        prevSpaceIndent = currSpaces;
      }
      atLineStart = false;
      pendingIndent = '';
    }

    if (
      (tok === TokenKind.CloseBrace || tok === TokenKind.CloseBracket) &&
      lastSigTok === TokenKind.Comma
    ) {
      hasTrailingCommas = true;
    }

    lastSigTok = tok;
    significantTokenCount++;
  }

  const eol: '\n' | '\r\n' = crlfCount > lfCount ? '\r\n' : '\n';

  let indent: string;
  if (tabLines > 0 && tabLines >= spaceLines) {
    indent = '\t';
  } else {
    let bestDelta = 0;
    let bestCount = 0;
    for (const [delta, count] of spaceDeltaCounts) {
      if (
        count > bestCount ||
        (count === bestCount && count > 0 && delta < bestDelta)
      ) {
        bestDelta = delta;
        bestCount = count;
      }
    }
    indent = bestCount > 0 ? ' '.repeat(bestDelta) : '  ';
  }

  const isMinified =
    !hasComments &&
    interiorLineBreaks === 0 &&
    interiorSpaces === 0 &&
    significantTokenCount >= 3;

  return {
    indent,
    eol,
    trailingNewline,
    hasComments,
    hasTrailingCommas,
    isMinified,
  };
}
