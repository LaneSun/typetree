// Pure, dependency-free syntax highlighting tokenizers and HTML renderer.

import type { Disposer } from '@typetree/kernel';
import type { CodeLanguage } from '../contracts.js';

export type CodeTokenKind =
  | 'plain'
  | 'key'
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'keyword'
  | 'comment'
  | 'punctuation'
  | 'operator'
  | 'function'
  | 'invalid';

export interface CodeToken {
  readonly kind: CodeTokenKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export type CodeTokenizer = (text: string) => readonly CodeToken[];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function matchSticky(pattern: RegExp, text: string, index: number): string | null {
  pattern.lastIndex = index;
  const match = pattern.exec(text);
  if (!match) return null;
  const value = match[0];
  return value.length > 0 ? value : null;
}

function isWhitespace(ch: string): boolean {
  return ch !== '' && /\s/.test(ch);
}

function isIdentStart(ch: string): boolean {
  if (ch === '') return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === '_' ||
    ch === '$' ||
    code > 127
  );
}

function isIdentPart(ch: string): boolean {
  if (ch === '') return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    ch === '_' ||
    ch === '$' ||
    code > 127
  );
}

function isDigit(ch: string): boolean {
  return ch !== '' && ch >= '0' && ch <= '9';
}

interface ScanStringResult {
  readonly end: number;
  readonly terminated: boolean;
}

function scanQuotedString(text: string, start: number, quote: string): ScanStringResult {
  const length = text.length;
  let i = start + 1;
  while (i < length) {
    const ch = text.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { end: i + 1, terminated: true };
    }
    if (ch === '\n' && quote !== '`') {
      return { end: i, terminated: false };
    }
    i++;
  }
  return { end: length, terminated: false };
}

function matchWordAt(text: string, index: number, word: string): boolean {
  if (!text.startsWith(word, index)) return false;
  if (index > 0 && isIdentPart(text.charAt(index - 1))) return false;
  return !isIdentPart(text.charAt(index + word.length));
}

// ---------------------------------------------------------------------------
// Plain tokenizer
// ---------------------------------------------------------------------------

export function tokenizePlain(text: string): readonly CodeToken[] {
  if (text.length === 0) return [];
  return [{ kind: 'plain', text, start: 0, end: text.length }];
}

// ---------------------------------------------------------------------------
// JSONC tokenizer
// ---------------------------------------------------------------------------

const JSON_NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

function lookAheadIsKey(text: string, from: number): boolean {
  const length = text.length;
  let j = from;
  while (j < length) {
    const ch = text.charAt(j);
    if (isWhitespace(ch)) {
      j++;
      continue;
    }
    if (ch === '/' && text.charAt(j + 1) === '/') {
      j += 2;
      while (j < length && text.charAt(j) !== '\n') j++;
      continue;
    }
    if (ch === '/' && text.charAt(j + 1) === '*') {
      const end = text.indexOf('*/', j + 2);
      if (end === -1) {
        j = length;
        break;
      }
      j = end + 2;
      continue;
    }
    break;
  }
  return text.charAt(j) === ':';
}

export function tokenizeJsonc(text: string): readonly CodeToken[] {
  const tokens: CodeToken[] = [];
  const length = text.length;
  let i = 0;

  while (i < length) {
    const ch = text.charAt(i);
    const start = i;

    if (isWhitespace(ch)) {
      i++;
      while (i < length && isWhitespace(text.charAt(i))) i++;
      tokens.push({ kind: 'plain', text: text.slice(start, i), start, end: i });
      continue;
    }

    if (ch === '/' && text.charAt(i + 1) === '/') {
      i += 2;
      while (i < length && text.charAt(i) !== '\n') i++;
      tokens.push({ kind: 'comment', text: text.slice(start, i), start, end: i });
      continue;
    }

    if (ch === '/' && text.charAt(i + 1) === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? length : close + 2;
      tokens.push({ kind: 'comment', text: text.slice(start, i), start, end: i });
      continue;
    }

    if (ch === '"') {
      const scan = scanQuotedString(text, i, '"');
      i = scan.end;
      if (!scan.terminated) {
        tokens.push({ kind: 'invalid', text: text.slice(start, i), start, end: i });
      } else {
        const kind: CodeTokenKind = lookAheadIsKey(text, i) ? 'key' : 'string';
        tokens.push({ kind, text: text.slice(start, i), start, end: i });
      }
      continue;
    }

    if (ch === '-' || isDigit(ch)) {
      const numberText = matchSticky(JSON_NUMBER_RE, text, i);
      if (numberText !== null) {
        i += numberText.length;
        tokens.push({ kind: 'number', text: numberText, start, end: i });
        continue;
      }
    }

    if (matchWordAt(text, i, 'true') || matchWordAt(text, i, 'false')) {
      const word = text.startsWith('true', i) ? 'true' : 'false';
      i += word.length;
      tokens.push({ kind: 'boolean', text: word, start, end: i });
      continue;
    }

    if (matchWordAt(text, i, 'null')) {
      i += 4;
      tokens.push({ kind: 'null', text: 'null', start, end: i });
      continue;
    }

    if (
      ch === '{' ||
      ch === '}' ||
      ch === '[' ||
      ch === ']' ||
      ch === ':' ||
      ch === ','
    ) {
      i++;
      tokens.push({ kind: 'punctuation', text: ch, start, end: i });
      continue;
    }

    i++;
    tokens.push({ kind: 'invalid', text: ch, start, end: i });
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// JS / TS tokenizer
// ---------------------------------------------------------------------------

const JS_NUMBER_RE =
  /(?:0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?)/y;

const JS_KEYWORDS = new Set<string>([
  'abstract',
  'as',
  'asserts',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'implements',
  'import',
  'in',
  'infer',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'let',
  'namespace',
  'never',
  'new',
  'number',
  'object',
  'of',
  'override',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'set',
  'static',
  'string',
  'super',
  'switch',
  'symbol',
  'this',
  'throw',
  'try',
  'type',
  'typeof',
  'unique',
  'unknown',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const JS_OPERATORS: readonly string[] = [
  '>>>=',
  '===',
  '!==',
  '**=',
  '<<=',
  '>>=',
  '&&=',
  '||=',
  '??=',
  '...',
  '>>>',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**',
  '<<',
  '>>',
  '&=',
  '|=',
  '^=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '!',
  '&',
  '|',
  '^',
  '~',
  '?',
];

const JS_PUNCTUATION = new Set<string>(['{', '}', '[', ']', '(', ')', ';', ',', '.', ':']);

function isJsFunctionCall(text: string, from: number): boolean {
  const length = text.length;
  let j = from;
  while (j < length && isWhitespace(text.charAt(j))) j++;
  return text.charAt(j) === '(';
}

export function tokenizeJs(text: string): readonly CodeToken[] {
  const tokens: CodeToken[] = [];
  const length = text.length;
  let i = 0;

  while (i < length) {
    const ch = text.charAt(i);
    const start = i;

    if (isWhitespace(ch)) {
      i++;
      while (i < length && isWhitespace(text.charAt(i))) i++;
      tokens.push({ kind: 'plain', text: text.slice(start, i), start, end: i });
      continue;
    }

    if (ch === '/' && text.charAt(i + 1) === '/') {
      i += 2;
      while (i < length && text.charAt(i) !== '\n') i++;
      tokens.push({ kind: 'comment', text: text.slice(start, i), start, end: i });
      continue;
    }

    if (ch === '/' && text.charAt(i + 1) === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? length : close + 2;
      tokens.push({ kind: 'comment', text: text.slice(start, i), start, end: i });
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const scan = scanQuotedString(text, i, ch);
      i = scan.end;
      const kind: CodeTokenKind = scan.terminated ? 'string' : 'invalid';
      tokens.push({ kind, text: text.slice(start, i), start, end: i });
      continue;
    }

    if (isDigit(ch) || (ch === '.' && isDigit(text.charAt(i + 1)))) {
      const numberText = matchSticky(JS_NUMBER_RE, text, i);
      if (numberText !== null) {
        i += numberText.length;
        tokens.push({ kind: 'number', text: numberText, start, end: i });
        continue;
      }
    }

    if (isIdentStart(ch)) {
      i++;
      while (i < length && isIdentPart(text.charAt(i))) i++;
      const word = text.slice(start, i);

      if (word === 'true' || word === 'false') {
        tokens.push({ kind: 'boolean', text: word, start, end: i });
      } else if (word === 'null' || word === 'undefined') {
        tokens.push({ kind: 'null', text: word, start, end: i });
      } else if (JS_KEYWORDS.has(word)) {
        tokens.push({ kind: 'keyword', text: word, start, end: i });
      } else if (isJsFunctionCall(text, i)) {
        tokens.push({ kind: 'function', text: word, start, end: i });
      } else {
        tokens.push({ kind: 'plain', text: word, start, end: i });
      }
      continue;
    }

    if (ch === '.' && text.startsWith('...', i)) {
      i += 3;
      tokens.push({ kind: 'operator', text: '...', start, end: i });
      continue;
    }

    if (JS_PUNCTUATION.has(ch)) {
      i++;
      tokens.push({ kind: 'punctuation', text: ch, start, end: i });
      continue;
    }

    let matchedOperator: string | null = null;
    for (const op of JS_OPERATORS) {
      if (text.startsWith(op, i)) {
        matchedOperator = op;
        break;
      }
    }
    if (matchedOperator !== null) {
      i += matchedOperator.length;
      tokens.push({
        kind: 'operator',
        text: matchedOperator,
        start,
        end: i,
      });
      continue;
    }

    i++;
    tokens.push({ kind: 'invalid', text: ch, start, end: i });
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Tokenizer registry
// ---------------------------------------------------------------------------

const tokenizerStacks = new Map<string, CodeTokenizer[]>();

function normalizeLanguage(language: string): string {
  return language.trim().toLowerCase();
}

export function registerCodeTokenizer(
  language: string,
  tokenizer: CodeTokenizer,
): Disposer {
  const key = normalizeLanguage(language);
  let stack = tokenizerStacks.get(key);
  if (!stack) {
    stack = [];
    tokenizerStacks.set(key, stack);
  }
  stack.push(tokenizer);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = tokenizerStacks.get(key);
    if (!current) return;
    const index = current.lastIndexOf(tokenizer);
    if (index === -1) return;
    current.splice(index, 1);
    if (current.length === 0) {
      tokenizerStacks.delete(key);
    }
  };
}

export function getCodeTokenizer(language: CodeLanguage): CodeTokenizer {
  const key = normalizeLanguage(language);
  const stack = tokenizerStacks.get(key);
  if (stack && stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top) return top;
  }

  switch (key) {
    case 'jsonc':
    case 'json':
      return tokenizeJsonc;
    case 'js':
    case 'javascript':
    case 'ts':
    case 'typescript':
      return tokenizeJs;
    default:
      return tokenizePlain;
  }
}

// ---------------------------------------------------------------------------
// HTML rendering
// ---------------------------------------------------------------------------

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderHighlightedHtml(
  text: string,
  language: CodeLanguage,
): string {
  const tokenizer = getCodeTokenizer(language);
  const tokens = tokenizer(text);
  let html = '';

  for (const token of tokens) {
    const escaped = escapeHtml(token.text);
    if (token.kind === 'plain') {
      html += escaped;
    } else {
      html += `<span class="tt-tok-${token.kind}">${escaped}</span>`;
    }
  }

  if (text.endsWith('\n')) {
    html += ' ';
  }

  return html;
}
