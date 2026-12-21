import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
  type TriviaSlot,
} from '@typetree/core';
import {
  childIdsOf,
  computeJsonPath,
  isJsonArray,
  isJsonObject,
  jsonCommentSyntax,
  mappingPairsOf,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  type JsonSearchMatch,
} from '../contracts.js';

export interface JsonSearchOptions {
  readonly caseSensitive?: boolean;
  readonly regex?: boolean;
  readonly keysOnly?: boolean;
  readonly valuesOnly?: boolean;
  readonly includeComments?: boolean;
  readonly maxResults?: number;
}

export interface JsonPathQueryResult {
  readonly matches: readonly JsonSearchMatch[];
  readonly error?: string;
}

const MAX_PREVIEW_LENGTH = 120;

function truncatePreview(text: string): string {
  if (text.length <= MAX_PREVIEW_LENGTH) return text;
  let end = MAX_PREVIEW_LENGTH - 1;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${text.slice(0, end)}…`;
}

function valueChildIds(reader: DocReader, nodeId: NodeId): NodeId[] {
  if (isJsonObject(reader, nodeId)) {
    const ids: NodeId[] = [];
    for (const pair of mappingPairsOf(reader, nodeId)) ids.push(pair.valueId);
    return ids;
  }
  if (isJsonArray(reader, nodeId)) return childIdsOf(reader, nodeId);
  return [];
}

function collectDescendantValueIds(
  reader: DocReader,
  startIds: readonly NodeId[],
): NodeId[] {
  const out: NodeId[] = [];
  for (const start of startIds) {
    if (start === NONE_ID || !reader.exists(start)) continue;
    const stack: NodeId[] = [start];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (id === NONE_ID || !reader.exists(id)) continue;
      out.push(id);
      const children = valueChildIds(reader, id);
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push(children[i]!);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Full-text / regex search (iterative pre-order DFS)
// ---------------------------------------------------------------------------

export function searchJsonDocument(
  reader: DocReader,
  query: string,
  options?: JsonSearchOptions,
): readonly JsonSearchMatch[] {
  if (
    query.length === 0 ||
    reader.rootId === NONE_ID ||
    !reader.exists(reader.rootId)
  ) {
    return [];
  }

  const maxResults = options?.maxResults ?? 10_000;
  if (maxResults <= 0) return [];

  const caseSensitive = options?.caseSensitive === true;
  const keysOnly = options?.keysOnly === true;
  const valuesOnly = options?.valuesOnly === true;
  const includeComments =
    options?.includeComments ?? (!keysOnly && !valuesOnly);

  let regex: RegExp | undefined;
  let needleLower = '';
  if (options?.regex === true) {
    try {
      regex = new RegExp(query, caseSensitive ? '' : 'i');
    } catch {
      return [];
    }
  } else if (!caseSensitive) {
    needleLower = query.toLowerCase();
  }

  const matches: JsonSearchMatch[] = [];
  const stack: NodeId[] = [reader.rootId];

  while (stack.length > 0 && matches.length < maxResults) {
    const id = stack.pop()!;
    if (id === NONE_ID || !reader.exists(id)) continue;

    const flags = reader.flags(id);
    const isKey = (flags & FLAG_IS_KEY) !== 0;

    if (isKey) {
      if (!valuesOnly) {
        const keyText = readJsonKey(reader, id);
        if (matcherMatches(keyText, regex, caseSensitive, query, needleLower)) {
          matches.push({
            nodeId: id,
            path: computeJsonPath(reader, id),
            matchKind: 'key',
            preview: truncatePreview(keyText),
          });
          if (matches.length >= maxResults) break;
        }
      }
    } else if (reader.kind(id) === NodeKind.Scalar) {
      if (!keysOnly) {
        const sub = reader.subKind(id);
        const text =
          sub === ScalarSubKind.String
            ? readJsonString(reader, id)
            : reader.rawText(id);
        if (matcherMatches(text, regex, caseSensitive, query, needleLower)) {
          matches.push({
            nodeId: id,
            path: computeJsonPath(reader, id),
            matchKind: 'value',
            preview: truncatePreview(text),
          });
          if (matches.length >= maxResults) break;
        }
      }
    }

    if (includeComments) {
      const trivia = reader.triviaOf(id);
      if (trivia !== undefined) {
        const slots: readonly TriviaSlot[] = [
          'leading',
          'trailing',
          'dangling',
        ];
        for (const slot of slots) {
          const raw = trivia[slot];
          if (raw === undefined || raw.trim().length === 0) continue;
          const decoded = jsonCommentSyntax.decode(raw);
          if (decoded.length === 0) continue;
          if (matcherMatches(decoded, regex, caseSensitive, query, needleLower)) {
            matches.push({
              nodeId: id,
              path: computeJsonPath(reader, id),
              matchKind: 'comment',
              commentSlot: slot,
              preview: truncatePreview(decoded),
            });
            if (matches.length >= maxResults) break;
          }
        }
        if (matches.length >= maxResults) break;
      }
    }

    const children = childIdsOf(reader, id);
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]!);
    }
  }

  return matches;
}

function matcherMatches(
  text: string,
  regex: RegExp | undefined,
  caseSensitive: boolean,
  query: string,
  needleLower: string,
): boolean {
  if (regex !== undefined) {
    regex.lastIndex = 0;
    return regex.test(text);
  }
  if (caseSensitive) return text.includes(query);
  return text.toLowerCase().includes(needleLower);
}

// ---------------------------------------------------------------------------
// JSONPath AST
// ---------------------------------------------------------------------------

type JsonPrimitive = string | number | boolean | null;
type ComparisonOperator =
  | '=='
  | '==='
  | '!='
  | '!=='
  | '<'
  | '<='
  | '>'
  | '>='
  | '=~';

type FilterOperand =
  | {
      readonly kind: 'path';
      readonly base: 'current' | 'root';
      readonly segments: readonly PathSegment[];
    }
  | { readonly kind: 'literal'; readonly value: JsonPrimitive }
  | { readonly kind: 'regex'; readonly regex: RegExp };

type FilterExpression =
  | {
      readonly kind: 'or';
      readonly left: FilterExpression;
      readonly right: FilterExpression;
    }
  | {
      readonly kind: 'and';
      readonly left: FilterExpression;
      readonly right: FilterExpression;
    }
  | { readonly kind: 'not'; readonly operand: FilterExpression }
  | {
      readonly kind: 'compare';
      readonly op: ComparisonOperator;
      readonly left: FilterOperand;
      readonly right: FilterOperand;
    }
  | { readonly kind: 'test'; readonly operand: FilterOperand };

type Selector =
  | { readonly kind: 'property'; readonly name: string }
  | { readonly kind: 'wildcard' }
  | { readonly kind: 'index'; readonly index: number }
  | {
      readonly kind: 'slice';
      readonly start?: number;
      readonly end?: number;
      readonly step?: number;
    }
  | { readonly kind: 'filter'; readonly expr: FilterExpression };

type PathSegment =
  | {
      readonly kind: 'selectors';
      readonly selectors: readonly Selector[];
    }
  | {
      readonly kind: 'descendant';
      readonly selectors: readonly Selector[];
    };

class JsonPathParseError extends Error {}

// ---------------------------------------------------------------------------
// JSONPath parser
// ---------------------------------------------------------------------------

function isIdentChar(ch: string): boolean {
  if (ch.length !== 1) return false;
  const c = ch.charCodeAt(0);
  return (
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 36 ||
    c === 45
  );
}

function isDigit(ch: string): boolean {
  if (ch.length !== 1) return false;
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

class JsonPathParser {
  private readonly src: string;
  private readonly len: number;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
    this.len = src.length;
  }

  parseTopLevel(): readonly PathSegment[] {
    this.skipWs();
    if (this.charAt(this.pos) !== '$') {
      throw new JsonPathParseError("JSONPath expression must start with '$'");
    }
    this.pos++;
    const segments = this.parsePathSegments();
    this.skipWs();
    if (this.pos < this.len) {
      throw new JsonPathParseError(
        `Unexpected character '${this.charAt(this.pos)}' at position ${this.pos}`,
      );
    }
    return segments;
  }

  private charAt(index: number): string {
    return index >= 0 && index < this.len ? this.src.charAt(index) : '';
  }

  private startsWith(token: string): boolean {
    return this.src.startsWith(token, this.pos);
  }

  private skipWs(): void {
    while (this.pos < this.len) {
      const ch = this.charAt(this.pos);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        this.pos++;
      } else {
        break;
      }
    }
  }

  private parsePathSegments(): readonly PathSegment[] {
    const segments: PathSegment[] = [];
    while (this.pos < this.len) {
      if (this.startsWith('..')) {
        this.pos += 2;
        const ch = this.charAt(this.pos);
        if (ch === '*') {
          this.pos++;
          segments.push({
            kind: 'descendant',
            selectors: [{ kind: 'wildcard' }],
          });
        } else if (ch === '[') {
          const selectors = this.parseBracketSelectors();
          segments.push({ kind: 'descendant', selectors });
        } else {
          const name = this.parseIdentifier();
          segments.push({
            kind: 'descendant',
            selectors: [{ kind: 'property', name }],
          });
        }
      } else if (this.charAt(this.pos) === '.') {
        this.pos++;
        if (this.charAt(this.pos) === '*') {
          this.pos++;
          segments.push({
            kind: 'selectors',
            selectors: [{ kind: 'wildcard' }],
          });
        } else {
          const name = this.parseIdentifier();
          segments.push({
            kind: 'selectors',
            selectors: [{ kind: 'property', name }],
          });
        }
      } else if (this.charAt(this.pos) === '[') {
        const selectors = this.parseBracketSelectors();
        segments.push({ kind: 'selectors', selectors });
      } else {
        break;
      }
    }
    return segments;
  }

  private parseIdentifier(): string {
    const start = this.pos;
    while (this.pos < this.len && isIdentChar(this.charAt(this.pos))) {
      this.pos++;
    }
    if (this.pos === start) {
      throw new JsonPathParseError(
        `Expected property identifier at position ${this.pos}`,
      );
    }
    return this.src.slice(start, this.pos);
  }

  private parseBracketSelectors(): readonly Selector[] {
    if (this.charAt(this.pos) !== '[') {
      throw new JsonPathParseError(`Expected '[' at position ${this.pos}`);
    }
    this.pos++;
    this.skipWs();
    if (this.charAt(this.pos) === ']') {
      throw new JsonPathParseError(
        `Empty bracket selector at position ${this.pos}`,
      );
    }
    const selectors: Selector[] = [];
    while (true) {
      selectors.push(this.parseSelector());
      this.skipWs();
      const ch = this.charAt(this.pos);
      if (ch === ',') {
        this.pos++;
        this.skipWs();
        continue;
      }
      if (ch === ']') {
        this.pos++;
        return selectors;
      }
      throw new JsonPathParseError(
        `Expected ',' or ']' at position ${this.pos}`,
      );
    }
  }

  private parseSelector(): Selector {
    this.skipWs();
    const ch = this.charAt(this.pos);
    if (ch === '*') {
      this.pos++;
      return { kind: 'wildcard' };
    }
    if (ch === '?') {
      this.pos++;
      this.skipWs();
      const expr = this.parseFilterExpression();
      return { kind: 'filter', expr };
    }
    if (ch === '\'' || ch === '"') {
      const name = this.parseQuotedString();
      return { kind: 'property', name };
    }

    const first = this.parseOptionalInteger();
    this.skipWs();
    if (this.charAt(this.pos) === ':') {
      this.pos++;
      this.skipWs();
      const second = this.parseOptionalInteger();
      this.skipWs();
      let step: number | undefined;
      if (this.charAt(this.pos) === ':') {
        this.pos++;
        this.skipWs();
        step = this.parseOptionalInteger();
        this.skipWs();
      }
      if (step === 0) {
        throw new JsonPathParseError('Slice step cannot be 0');
      }
      return { kind: 'slice', start: first, end: second, step };
    }
    if (first !== undefined) return { kind: 'index', index: first };
    throw new JsonPathParseError(
      `Invalid bracket selector at position ${this.pos}`,
    );
  }

  private parseOptionalInteger(): number | undefined {
    const start = this.pos;
    const ch = this.charAt(this.pos);
    if (ch !== '-' && !isDigit(ch)) return undefined;
    if (ch === '-') {
      this.pos++;
      if (!isDigit(this.charAt(this.pos))) {
        throw new JsonPathParseError(
          `Expected integer at position ${this.pos}`,
        );
      }
    }
    while (isDigit(this.charAt(this.pos))) this.pos++;
    return Number(this.src.slice(start, this.pos));
  }

  private parseQuotedString(): string {
    const quote = this.charAt(this.pos);
    if (quote !== '\'' && quote !== '"') {
      throw new JsonPathParseError(
        `Expected string literal at position ${this.pos}`,
      );
    }
    this.pos++;
    let out = '';
    while (this.pos < this.len) {
      const ch = this.charAt(this.pos++);
      if (ch === quote) return out;
      if (ch === '\\') {
        if (this.pos >= this.len) {
          throw new JsonPathParseError('Unterminated escape sequence');
        }
        const esc = this.charAt(this.pos++);
        switch (esc) {
          case '\'':
            out += '\'';
            break;
          case '"':
            out += '"';
            break;
          case '\\':
            out += '\\';
            break;
          case '/':
            out += '/';
            break;
          case 'n':
            out += '\n';
            break;
          case 't':
            out += '\t';
            break;
          case 'r':
            out += '\r';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'u': {
            const hex = this.src.slice(this.pos, this.pos + 4);
            if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new JsonPathParseError(
                `Invalid unicode escape at position ${this.pos}`,
              );
            }
            out += String.fromCharCode(parseInt(hex, 16));
            this.pos += 4;
            break;
          }
          default:
            throw new JsonPathParseError(
              `Invalid escape sequence '\\${esc}'`,
            );
        }
      } else {
        out += ch;
      }
    }
    throw new JsonPathParseError('Unterminated string literal');
  }

  private parseFilterExpression(): FilterExpression {
    return this.parseOrExpression();
  }

  private parseOrExpression(): FilterExpression {
    let left = this.parseAndExpression();
    while (true) {
      this.skipWs();
      if (!this.startsWith('||')) break;
      this.pos += 2;
      const right = this.parseAndExpression();
      left = { kind: 'or', left, right };
    }
    return left;
  }

  private parseAndExpression(): FilterExpression {
    let left = this.parseNotExpression();
    while (true) {
      this.skipWs();
      if (!this.startsWith('&&')) break;
      this.pos += 2;
      const right = this.parseNotExpression();
      left = { kind: 'and', left, right };
    }
    return left;
  }

  private parseNotExpression(): FilterExpression {
    this.skipWs();
    if (
      this.charAt(this.pos) === '!' &&
      this.charAt(this.pos + 1) !== '='
    ) {
      this.pos++;
      const operand = this.parseNotExpression();
      return { kind: 'not', operand };
    }
    return this.parseComparisonExpression();
  }

  private parseComparisonExpression(): FilterExpression {
    this.skipWs();
    if (this.charAt(this.pos) === '(') {
      this.pos++;
      const expr = this.parseOrExpression();
      this.skipWs();
      if (this.charAt(this.pos) !== ')') {
        throw new JsonPathParseError(
          `Expected ')' at position ${this.pos}`,
        );
      }
      this.pos++;
      return expr;
    }

    const left = this.parseOperand();
    this.skipWs();
    const op = this.tryParseComparisonOperator();
    if (op !== undefined) {
      this.skipWs();
      const right = this.parseOperand();
      if (op === '=~' && right.kind !== 'regex') {
        throw new JsonPathParseError("Expected regex literal after '=~'");
      }
      return { kind: 'compare', op, left, right };
    }
    return { kind: 'test', operand: left };
  }

  private tryParseComparisonOperator(): ComparisonOperator | undefined {
    if (this.startsWith('===')) {
      this.pos += 3;
      return '===';
    }
    if (this.startsWith('!==')) {
      this.pos += 3;
      return '!==';
    }
    if (this.startsWith('==')) {
      this.pos += 2;
      return '==';
    }
    if (this.startsWith('!=')) {
      this.pos += 2;
      return '!=';
    }
    if (this.startsWith('<=')) {
      this.pos += 2;
      return '<=';
    }
    if (this.startsWith('>=')) {
      this.pos += 2;
      return '>=';
    }
    if (this.startsWith('=~')) {
      this.pos += 2;
      return '=~';
    }
    const ch = this.charAt(this.pos);
    if (ch === '<') {
      this.pos++;
      return '<';
    }
    if (ch === '>') {
      this.pos++;
      return '>';
    }
    return undefined;
  }

  private parseOperand(): FilterOperand {
    this.skipWs();
    const ch = this.charAt(this.pos);
    if (ch === '@' || ch === '$') {
      this.pos++;
      const base = ch === '@' ? 'current' : 'root';
      const segments = this.parsePathSegments();
      return { kind: 'path', base, segments };
    }
    if (ch === '\'' || ch === '"') {
      const value = this.parseQuotedString();
      return { kind: 'literal', value };
    }
    if (ch === '/') {
      const regex = this.parseRegexLiteral();
      return { kind: 'regex', regex };
    }
    if (this.tryConsumeKeyword('true')) {
      return { kind: 'literal', value: true };
    }
    if (this.tryConsumeKeyword('false')) {
      return { kind: 'literal', value: false };
    }
    if (this.tryConsumeKeyword('null')) {
      return { kind: 'literal', value: null };
    }
    if (ch === '-' || isDigit(ch) || (ch === '.' && isDigit(this.charAt(this.pos + 1)))) {
      const match = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(
        this.src.slice(this.pos),
      );
      if (match === null) {
        throw new JsonPathParseError(
          `Invalid number literal at position ${this.pos}`,
        );
      }
      this.pos += match[0].length;
      return { kind: 'literal', value: Number(match[0]) };
    }
    throw new JsonPathParseError(
      `Unexpected character '${ch}' at position ${this.pos}`,
    );
  }

  private tryConsumeKeyword(word: string): boolean {
    if (!this.src.startsWith(word, this.pos)) return false;
    const next = this.charAt(this.pos + word.length);
    if (next !== '' && isIdentChar(next)) return false;
    this.pos += word.length;
    return true;
  }

  private parseRegexLiteral(): RegExp {
    if (this.charAt(this.pos) !== '/') {
      throw new JsonPathParseError(
        `Expected regex literal at position ${this.pos}`,
      );
    }
    this.pos++;
    let pattern = '';
    let inClass = false;
    let closed = false;
    while (this.pos < this.len) {
      const ch = this.charAt(this.pos++);
      if (ch === '\\') {
        if (this.pos >= this.len) {
          throw new JsonPathParseError('Unterminated regex literal');
        }
        const next = this.charAt(this.pos++);
        if (next === '/') pattern += '/';
        else pattern += `\\${next}`;
        continue;
      }
      if (ch === '[') {
        inClass = true;
        pattern += ch;
        continue;
      }
      if (ch === ']') {
        inClass = false;
        pattern += ch;
        continue;
      }
      if (ch === '/' && !inClass) {
        closed = true;
        break;
      }
      if (ch === '\n' || ch === '\r') {
        throw new JsonPathParseError('Unterminated regex literal');
      }
      pattern += ch;
    }
    if (!closed) {
      throw new JsonPathParseError('Unterminated regex literal');
    }
    let flags = '';
    while (this.pos < this.len) {
      const ch = this.charAt(this.pos);
      if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
        flags += ch;
        this.pos++;
      } else {
        break;
      }
    }
    try {
      return new RegExp(pattern, flags);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new JsonPathParseError(`Invalid regex: ${message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// JSONPath evaluator
// ---------------------------------------------------------------------------

function sliceIndices(
  length: number,
  start: number | undefined,
  end: number | undefined,
  step: number | undefined,
): number[] {
  const stride = step ?? 1;
  if (stride === 0) return [];
  const indices: number[] = [];
  if (stride > 0) {
    let s = start ?? 0;
    let e = end ?? length;
    if (s < 0) s += length;
    if (s < 0) s = 0;
    else if (s > length) s = length;
    if (e < 0) e += length;
    if (e < 0) e = 0;
    else if (e > length) e = length;
    for (let i = s; i < e; i += stride) indices.push(i);
    return indices;
  }

  let s: number;
  if (start === undefined) s = length - 1;
  else s = start < 0 ? start + length : start;
  if (s < 0) s = -1;
  else if (s >= length) s = length - 1;

  let e: number;
  if (end === undefined) e = -1;
  else e = end < 0 ? end + length : end;
  if (e < 0) e = -1;
  else if (e >= length) e = length - 1;

  for (let i = s; i > e; i += stride) indices.push(i);
  return indices;
}

function applySelector(
  reader: DocReader,
  nodeId: NodeId,
  selector: Selector,
  rootId: NodeId,
): NodeId[] {
  switch (selector.kind) {
    case 'property': {
      if (!isJsonObject(reader, nodeId)) return [];
      const out: NodeId[] = [];
      for (const pair of mappingPairsOf(reader, nodeId)) {
        if (pair.key === selector.name) out.push(pair.valueId);
      }
      return out;
    }
    case 'wildcard':
      return valueChildIds(reader, nodeId);
    case 'index': {
      if (!isJsonArray(reader, nodeId)) return [];
      const kids = childIdsOf(reader, nodeId);
      const idx =
        selector.index < 0 ? kids.length + selector.index : selector.index;
      if (idx < 0 || idx >= kids.length) return [];
      return [kids[idx]!];
    }
    case 'slice': {
      if (!isJsonArray(reader, nodeId)) return [];
      const kids = childIdsOf(reader, nodeId);
      const indices = sliceIndices(
        kids.length,
        selector.start,
        selector.end,
        selector.step,
      );
      const out: NodeId[] = [];
      for (const index of indices) {
        const child = kids[index];
        if (child !== undefined) out.push(child);
      }
      return out;
    }
    case 'filter': {
      const out: NodeId[] = [];
      if (isJsonArray(reader, nodeId)) {
        for (const child of reader.childrenOf(nodeId)) {
          if (evalFilterExpression(reader, selector.expr, child, rootId)) {
            out.push(child);
          }
        }
      } else if (isJsonObject(reader, nodeId)) {
        for (const pair of mappingPairsOf(reader, nodeId)) {
          if (
            evalFilterExpression(reader, selector.expr, pair.valueId, rootId)
          ) {
            out.push(pair.valueId);
          }
        }
      }
      return out;
    }
  }
}

function applyPathSegment(
  reader: DocReader,
  nodeIds: readonly NodeId[],
  segment: PathSegment,
  rootId: NodeId,
): NodeId[] {
  const out: NodeId[] = [];
  const seen = new Set<NodeId>();
  const add = (id: NodeId): void => {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  };

  if (segment.kind === 'selectors') {
    for (const id of nodeIds) {
      for (const selector of segment.selectors) {
        for (const result of applySelector(reader, id, selector, rootId)) {
          add(result);
        }
      }
    }
    return out;
  }

  for (const id of nodeIds) {
    const descendants = collectDescendantValueIds(reader, [id]);
    for (const descendant of descendants) {
      for (const selector of segment.selectors) {
        for (const result of applySelector(
          reader,
          descendant,
          selector,
          rootId,
        )) {
          add(result);
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Filter evaluation
// ---------------------------------------------------------------------------

type EvalAtom =
  | { readonly kind: 'node'; readonly id: NodeId }
  | { readonly kind: 'primitive'; readonly value: JsonPrimitive }
  | { readonly kind: 'regex'; readonly regex: RegExp };

type ContainerComparable = {
  readonly kind: 'container';
  readonly id: NodeId;
};

type Comparable = JsonPrimitive | ContainerComparable;

function isContainerComparable(value: Comparable): value is ContainerComparable {
  return typeof value === 'object' && value !== null;
}

function nodeComparable(reader: DocReader, id: NodeId): Comparable {
  if (id === NONE_ID || !reader.exists(id)) return null;
  const kind = reader.kind(id);
  if (kind === NodeKind.Scalar) {
    const sub = reader.subKind(id);
    switch (sub) {
      case ScalarSubKind.Null:
        return null;
      case ScalarSubKind.BoolFalse:
        return false;
      case ScalarSubKind.BoolTrue:
        return true;
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt: {
        const raw = readJsonNumberRaw(reader, id);
        const n = Number(raw);
        return Number.isFinite(n) ? n : raw;
      }
      case ScalarSubKind.String:
      default:
        return readJsonString(reader, id);
    }
  }
  if (isJsonArray(reader, id) || isJsonObject(reader, id)) {
    return { kind: 'container', id };
  }
  if (kind === NodeKind.Error) return reader.rawText(id);
  return null;
}

function atomComparable(reader: DocReader, atom: EvalAtom): Comparable {
  if (atom.kind === 'primitive') return atom.value;
  if (atom.kind === 'node') return nodeComparable(reader, atom.id);
  return null;
}

function atomTruthy(reader: DocReader, atom: EvalAtom): boolean {
  if (atom.kind === 'primitive') return Boolean(atom.value);
  if (atom.kind === 'regex') return true;
  return Boolean(nodeComparable(reader, atom.id));
}

function strictComparableEqual(a: Comparable, b: Comparable): boolean {
  const aContainer = isContainerComparable(a);
  const bContainer = isContainerComparable(b);
  if (aContainer || bContainer) {
    return aContainer && bContainer && a.id === b.id;
  }
  return a === b;
}

function relationalCompare(
  op: '<' | '<=' | '>' | '>=',
  a: Comparable,
  b: Comparable,
): boolean {
  if (isContainerComparable(a) || isContainerComparable(b)) return false;
  if (typeof a === 'number' && typeof b === 'number') {
    switch (op) {
      case '<':
        return a < b;
      case '<=':
        return a <= b;
      case '>':
        return a > b;
      case '>=':
        return a >= b;
    }
  }
  if (typeof a === 'string' && typeof b === 'string') {
    switch (op) {
      case '<':
        return a < b;
      case '<=':
        return a <= b;
      case '>':
        return a > b;
      case '>=':
        return a >= b;
    }
  }
  return false;
}

function compareAtoms(
  reader: DocReader,
  op: ComparisonOperator,
  left: EvalAtom,
  right: EvalAtom,
): boolean {
  if (op === '=~') {
    if (right.kind !== 'regex' || left.kind === 'regex') return false;
    const leftValue = atomComparable(reader, left);
    if (typeof leftValue !== 'string') return false;
    right.regex.lastIndex = 0;
    const matched = right.regex.test(leftValue);
    right.regex.lastIndex = 0;
    return matched;
  }
  if (left.kind === 'regex' || right.kind === 'regex') return false;

  const a = atomComparable(reader, left);
  const b = atomComparable(reader, right);
  switch (op) {
    case '==':
    case '===':
      return strictComparableEqual(a, b);
    case '!=':
    case '!==':
      return !strictComparableEqual(a, b);
    case '<':
    case '<=':
    case '>':
    case '>=':
      return relationalCompare(op, a, b);
    default:
      return false;
  }
}

function evalFilterComparison(
  reader: DocReader,
  op: ComparisonOperator,
  left: readonly EvalAtom[],
  right: readonly EvalAtom[],
): boolean {
  const leftMissing = left.length === 0;
  const rightMissing = right.length === 0;
  if (leftMissing || rightMissing) {
    if (leftMissing && rightMissing) {
      return op === '==' || op === '===';
    }
    return op === '!=' || op === '!==';
  }
  for (const l of left) {
    for (const r of right) {
      if (compareAtoms(reader, op, l, r)) return true;
    }
  }
  return false;
}

function applyFilterProperty(
  reader: DocReader,
  atom: EvalAtom,
  name: string,
): EvalAtom[] {
  if (atom.kind === 'primitive') {
    if (name === 'length' && typeof atom.value === 'string') {
      return [{ kind: 'primitive', value: atom.value.length }];
    }
    return [];
  }
  if (atom.kind === 'regex') return [];
  const id = atom.id;
  if (id === NONE_ID || !reader.exists(id)) return [];

  if (isJsonObject(reader, id)) {
    const pairs = mappingPairsOf(reader, id);
    const out: EvalAtom[] = [];
    for (const pair of pairs) {
      if (pair.key === name) out.push({ kind: 'node', id: pair.valueId });
    }
    if (out.length > 0) return out;
    if (name === 'length') {
      return [{ kind: 'primitive', value: pairs.length }];
    }
    return [];
  }

  if (isJsonArray(reader, id)) {
    if (name === 'length') {
      return [{ kind: 'primitive', value: reader.childCount(id) }];
    }
    return [];
  }

  if (
    reader.kind(id) === NodeKind.Scalar &&
    reader.subKind(id) === ScalarSubKind.String
  ) {
    if (name === 'length') {
      return [
        { kind: 'primitive', value: readJsonString(reader, id).length },
      ];
    }
  }
  return [];
}

function applyFilterSelector(
  reader: DocReader,
  atom: EvalAtom,
  selector: Selector,
  rootId: NodeId,
): EvalAtom[] {
  if (selector.kind === 'property') {
    return applyFilterProperty(reader, atom, selector.name);
  }
  if (atom.kind !== 'node') return [];
  const results = applySelector(reader, atom.id, selector, rootId);
  const out: EvalAtom[] = [];
  for (const id of results) out.push({ kind: 'node', id });
  return out;
}

function applyFilterPathSegment(
  reader: DocReader,
  atoms: readonly EvalAtom[],
  segment: PathSegment,
  rootId: NodeId,
): EvalAtom[] {
  const out: EvalAtom[] = [];
  if (segment.kind === 'selectors') {
    for (const atom of atoms) {
      for (const selector of segment.selectors) {
        for (const result of applyFilterSelector(
          reader,
          atom,
          selector,
          rootId,
        )) {
          out.push(result);
        }
      }
    }
    return out;
  }

  for (const atom of atoms) {
    if (atom.kind !== 'node') continue;
    const descendants = collectDescendantValueIds(reader, [atom.id]);
    for (const descendant of descendants) {
      for (const selector of segment.selectors) {
        for (const result of applyFilterSelector(
          reader,
          { kind: 'node', id: descendant },
          selector,
          rootId,
        )) {
          out.push(result);
        }
      }
    }
  }
  return out;
}

function evalFilterOperand(
  reader: DocReader,
  operand: FilterOperand,
  currentId: NodeId,
  rootId: NodeId,
): EvalAtom[] {
  if (operand.kind === 'literal') {
    return [{ kind: 'primitive', value: operand.value }];
  }
  if (operand.kind === 'regex') {
    return [{ kind: 'regex', regex: operand.regex }];
  }
  const baseId = operand.base === 'current' ? currentId : rootId;
  if (baseId === NONE_ID || !reader.exists(baseId)) return [];
  let atoms: EvalAtom[] = [{ kind: 'node', id: baseId }];
  for (const segment of operand.segments) {
    atoms = applyFilterPathSegment(reader, atoms, segment, rootId);
    if (atoms.length === 0) break;
  }
  return atoms;
}

function evalFilterExpression(
  reader: DocReader,
  expr: FilterExpression,
  currentId: NodeId,
  rootId: NodeId,
): boolean {
  switch (expr.kind) {
    case 'or':
      return (
        evalFilterExpression(reader, expr.left, currentId, rootId) ||
        evalFilterExpression(reader, expr.right, currentId, rootId)
      );
    case 'and':
      return (
        evalFilterExpression(reader, expr.left, currentId, rootId) &&
        evalFilterExpression(reader, expr.right, currentId, rootId)
      );
    case 'not':
      return !evalFilterExpression(reader, expr.operand, currentId, rootId);
    case 'test': {
      const atoms = evalFilterOperand(
        reader,
        expr.operand,
        currentId,
        rootId,
      );
      for (const atom of atoms) {
        if (atomTruthy(reader, atom)) return true;
      }
      return false;
    }
    case 'compare': {
      const left = evalFilterOperand(reader, expr.left, currentId, rootId);
      const right = evalFilterOperand(reader, expr.right, currentId, rootId);
      return evalFilterComparison(reader, expr.op, left, right);
    }
  }
}

// ---------------------------------------------------------------------------
// JSONPath public API
// ---------------------------------------------------------------------------

function formatNodePreview(reader: DocReader, nodeId: NodeId): string {
  let text: string;
  if (isJsonObject(reader, nodeId)) {
    text = '{...}';
  } else if (isJsonArray(reader, nodeId)) {
    text = '[...]';
  } else if (
    reader.kind(nodeId) === NodeKind.Scalar &&
    reader.subKind(nodeId) === ScalarSubKind.String
  ) {
    text = readJsonString(reader, nodeId);
  } else {
    text = reader.rawText(nodeId).trim();
  }
  return truncatePreview(text);
}

export function queryJsonPath(
  reader: DocReader,
  expression: string,
): JsonPathQueryResult {
  let segments: readonly PathSegment[];
  try {
    const parser = new JsonPathParser(expression);
    segments = parser.parseTopLevel();
  } catch (err) {
    return {
      matches: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) {
    return { matches: [] };
  }

  try {
    let nodeIds: NodeId[] = [rootId];
    for (const segment of segments) {
      nodeIds = applyPathSegment(reader, nodeIds, segment, rootId);
      if (nodeIds.length === 0) break;
    }

    const matches: JsonSearchMatch[] = [];
    const seen = new Set<NodeId>();
    for (const nodeId of nodeIds) {
      if (seen.has(nodeId) || !reader.exists(nodeId)) continue;
      seen.add(nodeId);
      matches.push({
        nodeId,
        path: computeJsonPath(reader, nodeId),
        matchKind: 'jsonpath',
        preview: formatNodePreview(reader, nodeId),
      });
    }
    return { matches };
  } catch (err) {
    return {
      matches: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
