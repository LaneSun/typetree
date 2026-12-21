import type {
  ExtensionDefinition,
  ExtensionDescriptor,
} from '@typetree/plugin-sdk';
import { defineExtension } from '@typetree/plugin-sdk';
import { ensureDefaultRuntimeBridge } from './bridge.js';

const HOST_SPECIFIER_EXPRESSIONS: ReadonlyMap<string, string> = new Map([
  ['@typetree/kernel', 'globalThis.__TYPETREE_RUNTIME__.kernel'],
  ['@typetree/core', 'globalThis.__TYPETREE_RUNTIME__.core'],
  ['@typetree/plugin-sdk', 'globalThis.__TYPETREE_RUNTIME__.pluginSdk'],
  ['@typetree/ui-shell', 'globalThis.__TYPETREE_RUNTIME__.uiShell'],
  [
    '@typetree/ui-shell/controls',
    '(globalThis.__TYPETREE_RUNTIME__.uiShellControls ?? globalThis.__TYPETREE_RUNTIME__.uiShell)',
  ],
  [
    '@typetree/layout-renderer',
    'globalThis.__TYPETREE_RUNTIME__.layoutRenderer',
  ],
]);

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'yield',
  'await',
  'else',
  'do',
]);

interface IdentifierToken {
  readonly value: string;
  readonly end: number;
}

interface StringLiteralToken {
  readonly value: string;
  readonly end: number;
}

interface NamedImportPair {
  readonly imported: string;
  readonly local: string;
}

interface ParsedStaticImport {
  readonly kind: 'sideEffect' | 'clause';
  readonly specifier: string;
  readonly specifierStart: number;
  readonly specifierEnd: number;
  readonly end: number;
  readonly defaultLocal?: string;
  readonly namespaceLocal?: string;
  readonly named?: readonly NamedImportPair[];
}

interface ParsedDynamicImport {
  readonly specifier: string;
  readonly specifierStart: number;
  readonly specifierEnd: number;
  readonly end: number;
}

type LastTokenKind = 'start' | 'punct' | 'ident' | 'value';

interface LastToken {
  readonly kind: LastTokenKind;
  readonly text: string;
}

function isWhitespaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 11 ||
    code === 12 ||
    code === 0xa0 ||
    code === 0xfeff ||
    code === 0x2028 ||
    code === 0x2029
  );
}

function isIdentifierStartCode(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

function isIdentifierPartCode(code: number): boolean {
  return isIdentifierStartCode(code) || (code >= 48 && code <= 57);
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isIdentifierName(name: string): boolean {
  if (name.length === 0 || !isIdentifierStartCode(name.charCodeAt(0))) {
    return false;
  }
  for (let index = 1; index < name.length; index++) {
    if (!isIdentifierPartCode(name.charCodeAt(index))) return false;
  }
  return true;
}

function readIdentifier(src: string, start: number): IdentifierToken | undefined {
  if (start >= src.length) return undefined;
  if (!isIdentifierStartCode(src.charCodeAt(start))) return undefined;
  let index = start + 1;
  while (index < src.length && isIdentifierPartCode(src.charCodeAt(index))) {
    index++;
  }
  return { value: src.slice(start, index), end: index };
}

function skipTrivia(src: string, start: number): number {
  let index = start;
  const length = src.length;
  while (index < length) {
    const code = src.charCodeAt(index);
    if (isWhitespaceCode(code)) {
      index++;
      continue;
    }
    if (src.charAt(index) === '/' && index + 1 < length) {
      const next = src.charAt(index + 1);
      if (next === '/') {
        index += 2;
        while (
          index < length &&
          src.charAt(index) !== '\n' &&
          src.charAt(index) !== '\r'
        ) {
          index++;
        }
        continue;
      }
      if (next === '*') {
        index += 2;
        while (
          index + 1 < length &&
          !(src.charAt(index) === '*' && src.charAt(index + 1) === '/')
        ) {
          index++;
        }
        if (index + 1 < length) {
          index += 2;
        } else {
          return length;
        }
        continue;
      }
    }
    break;
  }
  return index;
}

function readStringLiteral(
  src: string,
  start: number,
): StringLiteralToken | undefined {
  const quote = src.charAt(start);
  if (quote !== '"' && quote !== "'") return undefined;
  let index = start + 1;
  let value = '';
  while (index < src.length) {
    const ch = src.charAt(index);
    if (ch === quote) {
      return { value, end: index + 1 };
    }
    if (ch === '\n' || ch === '\r') return undefined;
    if (ch === '\\') {
      if (index + 1 >= src.length) return undefined;
      const escaped = src.charAt(index + 1);
      switch (escaped) {
        case 'n':
          value += '\n';
          break;
        case 'r':
          value += '\r';
          break;
        case 't':
          value += '\t';
          break;
        case 'b':
          value += '\b';
          break;
        case 'f':
          value += '\f';
          break;
        case 'v':
          value += '\v';
          break;
        case '0':
          value += '\0';
          break;
        default:
          value += escaped;
          break;
      }
      index += 2;
      continue;
    }
    value += ch;
    index++;
  }
  return undefined;
}

function parseNamedImports(
  src: string,
  start: number,
): { readonly items: NamedImportPair[]; readonly end: number } | undefined {
  if (src.charAt(start) !== '{') return undefined;
  let index = start + 1;
  const items: NamedImportPair[] = [];
  while (true) {
    index = skipTrivia(src, index);
    if (index >= src.length) return undefined;
    if (src.charAt(index) === '}') {
      return { items, end: index + 1 };
    }

    let imported: string;
    const first = src.charAt(index);
    if (first === '"' || first === "'") {
      const literal = readStringLiteral(src, index);
      if (literal === undefined) return undefined;
      imported = literal.value;
      index = literal.end;
    } else {
      const identifier = readIdentifier(src, index);
      if (identifier === undefined) return undefined;
      imported = identifier.value;
      index = identifier.end;
    }

    index = skipTrivia(src, index);
    let local = imported;
    const asToken = readIdentifier(src, index);
    if (asToken !== undefined && asToken.value === 'as') {
      index = skipTrivia(src, asToken.end);
      const alias = readIdentifier(src, index);
      if (alias === undefined) return undefined;
      local = alias.value;
      index = alias.end;
    }

    items.push({ imported, local });
    index = skipTrivia(src, index);
    if (index >= src.length) return undefined;
    const separator = src.charAt(index);
    if (separator === ',') {
      index++;
      continue;
    }
    if (separator === '}') {
      return { items, end: index + 1 };
    }
    return undefined;
  }
}

function parseNamespaceImport(
  src: string,
  start: number,
): { readonly local: string; readonly end: number } | undefined {
  if (src.charAt(start) !== '*') return undefined;
  let index = skipTrivia(src, start + 1);
  const asToken = readIdentifier(src, index);
  if (asToken === undefined || asToken.value !== 'as') return undefined;
  index = skipTrivia(src, asToken.end);
  const localToken = readIdentifier(src, index);
  if (localToken === undefined) return undefined;
  return { local: localToken.value, end: localToken.end };
}

function tryParseStaticImport(
  src: string,
  keywordEnd: number,
): ParsedStaticImport | undefined {
  let index = skipTrivia(src, keywordEnd);
  if (index >= src.length) return undefined;

  const first = src.charAt(index);
  if (first === '"' || first === "'") {
    const literal = readStringLiteral(src, index);
    if (literal === undefined) return undefined;
    const afterLiteral = skipTrivia(src, literal.end);
    let end = literal.end;
    if (src.charAt(afterLiteral) === ';') {
      end = afterLiteral + 1;
    }
    return {
      kind: 'sideEffect',
      specifier: literal.value,
      specifierStart: index,
      specifierEnd: literal.end,
      end,
    };
  }

  let defaultLocal: string | undefined;
  let namespaceLocal: string | undefined;
  let named: NamedImportPair[] | undefined;

  if (first === '{') {
    const parsedNamed = parseNamedImports(src, index);
    if (parsedNamed === undefined) return undefined;
    named = parsedNamed.items;
    index = parsedNamed.end;
  } else if (first === '*') {
    const parsedNamespace = parseNamespaceImport(src, index);
    if (parsedNamespace === undefined) return undefined;
    namespaceLocal = parsedNamespace.local;
    index = parsedNamespace.end;
  } else if (isIdentifierStartCode(src.charCodeAt(index))) {
    const defaultToken = readIdentifier(src, index);
    if (defaultToken === undefined) return undefined;
    defaultLocal = defaultToken.value;
    index = skipTrivia(src, defaultToken.end);
    if (src.charAt(index) === ',') {
      index = skipTrivia(src, index + 1);
      if (src.charAt(index) === '{') {
        const parsedNamed = parseNamedImports(src, index);
        if (parsedNamed === undefined) return undefined;
        named = parsedNamed.items;
        index = parsedNamed.end;
      } else if (src.charAt(index) === '*') {
        const parsedNamespace = parseNamespaceImport(src, index);
        if (parsedNamespace === undefined) return undefined;
        namespaceLocal = parsedNamespace.local;
        index = parsedNamespace.end;
      } else {
        return undefined;
      }
    }
  } else {
    return undefined;
  }

  index = skipTrivia(src, index);
  const fromToken = readIdentifier(src, index);
  if (fromToken === undefined || fromToken.value !== 'from') {
    return undefined;
  }
  index = skipTrivia(src, fromToken.end);
  const specifierStart = index;
  const specifierLiteral = readStringLiteral(src, index);
  if (specifierLiteral === undefined) return undefined;

  const afterSpecifier = skipTrivia(src, specifierLiteral.end);
  let end = specifierLiteral.end;
  if (src.charAt(afterSpecifier) === ';') {
    end = afterSpecifier + 1;
  }

  return {
    kind: 'clause',
    specifier: specifierLiteral.value,
    specifierStart,
    specifierEnd: specifierLiteral.end,
    end,
    ...(defaultLocal !== undefined ? { defaultLocal } : {}),
    ...(namespaceLocal !== undefined ? { namespaceLocal } : {}),
    ...(named !== undefined ? { named } : {}),
  };
}

function tryParseDynamicImport(
  src: string,
  parenIndex: number,
): ParsedDynamicImport | undefined {
  if (src.charAt(parenIndex) !== '(') return undefined;
  let index = skipTrivia(src, parenIndex + 1);
  const specifierStart = index;
  const literal = readStringLiteral(src, index);
  if (literal === undefined) return undefined;
  index = skipTrivia(src, literal.end);
  if (src.charAt(index) === ',') {
    index = skipTrivia(src, index + 1);
  }
  if (src.charAt(index) !== ')') return undefined;
  return {
    specifier: literal.value,
    specifierStart,
    specifierEnd: literal.end,
    end: index + 1,
  };
}

function formatNamedImportProperty(imported: string, local: string): string {
  if (imported === local && isIdentifierName(imported)) {
    return imported;
  }
  const key = isIdentifierName(imported)
    ? imported
    : JSON.stringify(imported);
  return `${key}: ${local}`;
}

function buildImportReplacement(
  parsed: ParsedStaticImport,
  expression: string,
): string {
  if (parsed.kind === 'sideEffect') {
    return `void ${expression};`;
  }

  const statements: string[] = [];
  if (parsed.defaultLocal !== undefined) {
    statements.push(`const ${parsed.defaultLocal} = ${expression};`);
  }
  if (parsed.namespaceLocal !== undefined) {
    statements.push(`const ${parsed.namespaceLocal} = ${expression};`);
  }
  if (parsed.named !== undefined) {
    if (parsed.named.length === 0) {
      if (statements.length === 0) {
        statements.push(`void ${expression};`);
      }
    } else {
      const properties = parsed.named
        .map((pair) => formatNamedImportProperty(pair.imported, pair.local))
        .join(', ');
      statements.push(`const { ${properties} } = ${expression};`);
    }
  }
  return statements.join(' ');
}

function tryScanRegexLiteral(src: string, start: number): number {
  let index = start + 1;
  let inCharacterClass = false;
  while (index < src.length) {
    const ch = src.charAt(index);
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '[') {
      inCharacterClass = true;
      index++;
      continue;
    }
    if (ch === ']') {
      inCharacterClass = false;
      index++;
      continue;
    }
    if (ch === '/' && !inCharacterClass) {
      index++;
      while (
        index < src.length &&
        isIdentifierPartCode(src.charCodeAt(index))
      ) {
        index++;
      }
      return index;
    }
    index++;
  }
  return -1;
}

function canStartRegexAfter(last: LastToken): boolean {
  if (last.kind === 'start') return true;
  if (last.kind === 'value') return false;
  if (last.kind === 'ident') return REGEX_PREFIX_KEYWORDS.has(last.text);
  return !(
    last.text === ')' ||
    last.text === ']' ||
    last.text === '}' ||
    last.text === '.' ||
    last.text === '++' ||
    last.text === '--'
  );
}

function isNumberPartCode(code: number): boolean {
  return (
    isDigitCode(code) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 46 ||
    code === 95
  );
}

export function rewriteHostBareSpecifiers(sourceCode: string): string {
  const src = sourceCode;
  const length = src.length;
  const out: string[] = [];
  let cursor = 0;

  function emit(chunk: string): void {
    out.push(chunk);
  }

  function scanTemplateLiteral(): void {
    emit('`');
    cursor++;
    while (cursor < length) {
      const ch = src.charAt(cursor);
      if (ch === '\\') {
        emit(ch);
        cursor++;
        if (cursor < length) {
          emit(src.charAt(cursor));
          cursor++;
        }
        continue;
      }
      if (ch === '`') {
        emit(ch);
        cursor++;
        return;
      }
      if (ch === '$' && src.charAt(cursor + 1) === '{') {
        emit('${');
        cursor += 2;
        scanCode(true);
        if (cursor < length && src.charAt(cursor) === '}') {
          emit('}');
          cursor++;
        }
        continue;
      }
      emit(ch);
      cursor++;
    }
  }

  function handleImport(
    keywordStart: number,
    keywordEnd: number,
    allowStaticImport: boolean,
  ): { readonly nextIndex: number; readonly lastToken: LastToken } | undefined {
    const nextSignificant = skipTrivia(src, keywordEnd);
    if (nextSignificant >= length) return undefined;
    const nextChar = src.charAt(nextSignificant);

    if (nextChar === '(') {
      const dynamicImport = tryParseDynamicImport(src, nextSignificant);
      if (dynamicImport !== undefined) {
        const expression = HOST_SPECIFIER_EXPRESSIONS.get(
          dynamicImport.specifier,
        );
        if (expression !== undefined) {
          emit(`Promise.resolve(${expression})`);
          return {
            nextIndex: dynamicImport.end,
            lastToken: { kind: 'value', text: '' },
          };
        }
      }
      return undefined;
    }

    if (
      allowStaticImport &&
      (nextChar === '"' ||
        nextChar === "'" ||
        nextChar === '{' ||
        nextChar === '*' ||
        isIdentifierStartCode(nextChar.charCodeAt(0)))
    ) {
      const staticImport = tryParseStaticImport(src, keywordEnd);
      if (staticImport !== undefined) {
        const expression = HOST_SPECIFIER_EXPRESSIONS.get(
          staticImport.specifier,
        );
        if (expression !== undefined) {
          emit(buildImportReplacement(staticImport, expression));
        } else {
          emit(src.slice(keywordStart, staticImport.end));
        }
        return {
          nextIndex: staticImport.end,
          lastToken: { kind: 'punct', text: ';' },
        };
      }
    }

    return undefined;
  }

  function scanCode(stopAtClosingBrace: boolean): void {
    let braceDepth = 0;
    let last: LastToken = { kind: 'start', text: '' };

    while (cursor < length) {
      const ch = src.charAt(cursor);
      const code = ch.charCodeAt(0);

      if (stopAtClosingBrace && ch === '}' && braceDepth === 0) {
        return;
      }

      if (isWhitespaceCode(code)) {
        emit(ch);
        cursor++;
        continue;
      }

      if (ch === '/' && cursor + 1 < length) {
        const next = src.charAt(cursor + 1);
        if (next === '/') {
          const start = cursor;
          cursor += 2;
          while (
            cursor < length &&
            src.charAt(cursor) !== '\n' &&
            src.charAt(cursor) !== '\r'
          ) {
            cursor++;
          }
          emit(src.slice(start, cursor));
          continue;
        }
        if (next === '*') {
          const start = cursor;
          cursor += 2;
          while (
            cursor + 1 < length &&
            !(src.charAt(cursor) === '*' && src.charAt(cursor + 1) === '/')
          ) {
            cursor++;
          }
          if (cursor + 1 < length) {
            cursor += 2;
          } else {
            cursor = length;
          }
          emit(src.slice(start, cursor));
          continue;
        }
        if (canStartRegexAfter(last)) {
          const regexEnd = tryScanRegexLiteral(src, cursor);
          if (regexEnd !== -1) {
            emit(src.slice(cursor, regexEnd));
            cursor = regexEnd;
            last = { kind: 'value', text: '' };
            continue;
          }
        }
        emit(ch);
        cursor++;
        last = { kind: 'punct', text: '/' };
        continue;
      }

      if (ch === '"' || ch === "'") {
        const literal = readStringLiteral(src, cursor);
        if (literal !== undefined) {
          emit(src.slice(cursor, literal.end));
          cursor = literal.end;
        } else {
          emit(ch);
          cursor++;
        }
        last = { kind: 'value', text: '' };
        continue;
      }

      if (ch === '`') {
        scanTemplateLiteral();
        last = { kind: 'value', text: '' };
        continue;
      }

      if (isIdentifierStartCode(code)) {
        const identifier = readIdentifier(src, cursor);
        if (identifier !== undefined) {
          if (identifier.value === 'import' && last.text !== '.') {
            const handled = handleImport(
              cursor,
              identifier.end,
              !stopAtClosingBrace && braceDepth === 0,
            );
            if (handled !== undefined) {
              cursor = handled.nextIndex;
              last = handled.lastToken;
              continue;
            }
          }
          emit(identifier.value);
          cursor = identifier.end;
          last = { kind: 'ident', text: identifier.value };
          continue;
        }
      }

      if (isDigitCode(code)) {
        const start = cursor;
        cursor++;
        while (cursor < length && isNumberPartCode(src.charCodeAt(cursor))) {
          cursor++;
        }
        emit(src.slice(start, cursor));
        last = { kind: 'value', text: '' };
        continue;
      }

      if (ch === '{') {
        braceDepth++;
        emit(ch);
        cursor++;
        last = { kind: 'punct', text: '{' };
        continue;
      }

      if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
        emit(ch);
        cursor++;
        last = { kind: 'punct', text: '}' };
        continue;
      }

      if ((ch === '+' || ch === '-') && src.charAt(cursor + 1) === ch) {
        emit(ch + ch);
        cursor += 2;
        last = { kind: 'value', text: ch + ch };
        continue;
      }

      emit(ch);
      cursor++;
      last = { kind: 'punct', text: ch };
    }
  }

  scanCode(false);
  return out.join('');
}

function encodeStringLiteral(value: string, quote: string): string {
  const json = JSON.stringify(value) ?? '""';
  if (quote === '"') return json;
  const inner = json
    .slice(1, -1)
    .replace(/\\"/g, '"')
    .replace(/'/g, "\\'");
  return `'${inner}'`;
}

function tryParseExportFrom(
  src: string,
  keywordEnd: number,
):
  | {
      readonly specifier: string;
      readonly specifierStart: number;
      readonly specifierEnd: number;
      readonly end: number;
    }
  | undefined {
  let index = skipTrivia(src, keywordEnd);
  const maybeType = readIdentifier(src, index);
  if (maybeType !== undefined && maybeType.value === 'type') {
    const afterType = skipTrivia(src, maybeType.end);
    const afterTypeChar = src.charAt(afterType);
    if (afterTypeChar === '{' || afterTypeChar === '*') {
      index = afterType;
    }
  }

  const first = src.charAt(index);
  if (first === '*') {
    index = skipTrivia(src, index + 1);
    const asToken = readIdentifier(src, index);
    if (asToken !== undefined && asToken.value === 'as') {
      index = skipTrivia(src, asToken.end);
      const alias = readIdentifier(src, index);
      if (alias === undefined) return undefined;
      index = skipTrivia(src, alias.end);
    }
  } else if (first === '{') {
    index++;
    let closed = false;
    while (index < src.length) {
      index = skipTrivia(src, index);
      const current = src.charAt(index);
      if (current === '}') {
        index++;
        closed = true;
        break;
      }
      if (current === '"' || current === "'") {
        const literal = readStringLiteral(src, index);
        if (literal === undefined) return undefined;
        index = literal.end;
        continue;
      }
      index++;
    }
    if (!closed) return undefined;
    index = skipTrivia(src, index);
  } else {
    return undefined;
  }

  const fromToken = readIdentifier(src, index);
  if (fromToken === undefined || fromToken.value !== 'from') {
    return undefined;
  }
  index = skipTrivia(src, fromToken.end);
  const specifierStart = index;
  const literal = readStringLiteral(src, index);
  if (literal === undefined) return undefined;
  return {
    specifier: literal.value,
    specifierStart,
    specifierEnd: literal.end,
    end: literal.end,
  };
}

export function rewriteEsmShRelativeSpecifiers(
  code: string,
  moduleUrl: string,
): string {
  let baseUrl: URL;
  try {
    baseUrl = new URL(moduleUrl);
  } catch {
    return code;
  }

  const rewriteSpecifier = (specifier: string): string | undefined => {
    if (specifier.startsWith('/') && !specifier.startsWith('//')) {
      if (baseUrl.origin === 'null' || baseUrl.origin.length === 0) {
        return undefined;
      }
      return `${baseUrl.origin}${specifier}`;
    }
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      try {
        return new URL(specifier, baseUrl).href;
      } catch {
        return undefined;
      }
    }
    return undefined;
  };

  interface SpecifierRange {
    readonly specifier: string;
    readonly start: number;
    readonly end: number;
  }

  interface SourceEdit {
    readonly start: number;
    readonly end: number;
    readonly replacement: string;
  }

  const src = code;
  const length = src.length;
  const edits: SourceEdit[] = [];
  let cursor = 0;

  const recordSpecifier = (range: SpecifierRange): void => {
    const rewritten = rewriteSpecifier(range.specifier);
    if (rewritten === undefined || rewritten === range.specifier) return;
    const quote = src.charAt(range.start);
    if (quote !== '"' && quote !== "'") return;
    edits.push({
      start: range.start,
      end: range.end,
      replacement: encodeStringLiteral(rewritten, quote),
    });
  };

  function scanTemplateLiteral(): void {
    cursor++;
    while (cursor < length) {
      const ch = src.charAt(cursor);
      if (ch === '\\') {
        cursor += 2;
        continue;
      }
      if (ch === '`') {
        cursor++;
        return;
      }
      if (ch === '$' && src.charAt(cursor + 1) === '{') {
        cursor += 2;
        scanCode(true);
        if (cursor < length && src.charAt(cursor) === '}') {
          cursor++;
        }
        continue;
      }
      cursor++;
    }
  }

  function scanCode(stopAtClosingBrace: boolean): void {
    let braceDepth = 0;
    let last: LastToken = { kind: 'start', text: '' };

    while (cursor < length) {
      const ch = src.charAt(cursor);
      const codeNum = ch.charCodeAt(0);

      if (stopAtClosingBrace && ch === '}' && braceDepth === 0) {
        return;
      }

      if (isWhitespaceCode(codeNum)) {
        cursor++;
        continue;
      }

      if (ch === '/' && cursor + 1 < length) {
        const next = src.charAt(cursor + 1);
        if (next === '/') {
          cursor += 2;
          while (
            cursor < length &&
            src.charAt(cursor) !== '\n' &&
            src.charAt(cursor) !== '\r'
          ) {
            cursor++;
          }
          continue;
        }
        if (next === '*') {
          cursor += 2;
          while (
            cursor + 1 < length &&
            !(src.charAt(cursor) === '*' && src.charAt(cursor + 1) === '/')
          ) {
            cursor++;
          }
          if (cursor + 1 < length) {
            cursor += 2;
          } else {
            cursor = length;
          }
          continue;
        }
        if (canStartRegexAfter(last)) {
          const regexEnd = tryScanRegexLiteral(src, cursor);
          if (regexEnd !== -1) {
            cursor = regexEnd;
            last = { kind: 'value', text: '' };
            continue;
          }
        }
        cursor++;
        last = { kind: 'punct', text: '/' };
        continue;
      }

      if (ch === '"' || ch === "'") {
        const literal = readStringLiteral(src, cursor);
        if (literal !== undefined) {
          cursor = literal.end;
        } else {
          cursor++;
        }
        last = { kind: 'value', text: '' };
        continue;
      }

      if (ch === '`') {
        scanTemplateLiteral();
        last = { kind: 'value', text: '' };
        continue;
      }

      if (isIdentifierStartCode(codeNum)) {
        const identifier = readIdentifier(src, cursor);
        if (identifier !== undefined) {
          const atTopLevel = !stopAtClosingBrace && braceDepth === 0;
          if (identifier.value === 'import' && last.text !== '.') {
            const nextSignificant = skipTrivia(src, identifier.end);
            if (nextSignificant < length) {
              const nextChar = src.charAt(nextSignificant);
              if (nextChar === '(') {
                const dynamicImport = tryParseDynamicImport(
                  src,
                  nextSignificant,
                );
                if (dynamicImport !== undefined) {
                  recordSpecifier({
                    specifier: dynamicImport.specifier,
                    start: dynamicImport.specifierStart,
                    end: dynamicImport.specifierEnd,
                  });
                  cursor = dynamicImport.end;
                  last = { kind: 'value', text: '' };
                  continue;
                }
              } else if (
                atTopLevel &&
                (nextChar === '"' ||
                  nextChar === "'" ||
                  nextChar === '{' ||
                  nextChar === '*' ||
                  isIdentifierStartCode(nextChar.charCodeAt(0)))
              ) {
                const staticImport = tryParseStaticImport(src, identifier.end);
                if (staticImport !== undefined) {
                  recordSpecifier({
                    specifier: staticImport.specifier,
                    start: staticImport.specifierStart,
                    end: staticImport.specifierEnd,
                  });
                  cursor = staticImport.end;
                  last = { kind: 'punct', text: ';' };
                  continue;
                }
              }
            }
          } else if (
            identifier.value === 'export' &&
            last.text !== '.' &&
            atTopLevel
          ) {
            const exportFrom = tryParseExportFrom(src, identifier.end);
            if (exportFrom !== undefined) {
              recordSpecifier({
                specifier: exportFrom.specifier,
                start: exportFrom.specifierStart,
                end: exportFrom.specifierEnd,
              });
              cursor = exportFrom.end;
              last = { kind: 'punct', text: ';' };
              continue;
            }
          }
          cursor = identifier.end;
          last = { kind: 'ident', text: identifier.value };
          continue;
        }
      }

      if (isDigitCode(codeNum)) {
        cursor++;
        while (
          cursor < length &&
          isNumberPartCode(src.charCodeAt(cursor))
        ) {
          cursor++;
        }
        last = { kind: 'value', text: '' };
        continue;
      }

      if (ch === '{') {
        braceDepth++;
        cursor++;
        last = { kind: 'punct', text: '{' };
        continue;
      }

      if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
        cursor++;
        last = { kind: 'punct', text: '}' };
        continue;
      }

      if ((ch === '+' || ch === '-') && src.charAt(cursor + 1) === ch) {
        cursor += 2;
        last = { kind: 'value', text: ch + ch };
        continue;
      }

      cursor++;
      last = { kind: 'punct', text: ch };
    }
  }

  scanCode(false);
  if (edits.length === 0) return code;

  edits.sort((left, right) => left.start - right.start);
  const out: string[] = [];
  let lastEnd = 0;
  for (const edit of edits) {
    if (edit.start < lastEnd) continue;
    out.push(src.slice(lastEnd, edit.start), edit.replacement);
    lastEnd = edit.end;
  }
  out.push(src.slice(lastEnd));
  return out.join('');
}

type UnknownRecord = Record<string, unknown>;

function readProp(value: unknown, key: string): unknown {
  if (typeof value !== 'object' && typeof value !== 'function') {
    return undefined;
  }
  if (value === null) return undefined;
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    return undefined;
  }
  if (!(key in value)) return undefined;
  return (value as UnknownRecord)[key];
}

function pickNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isExtensionDefinitionLike(
  value: unknown,
): value is ExtensionDefinition {
  if (typeof value !== 'object' || value === null) return false;
  return (
    pickNonEmptyString(readProp(value, 'id')) !== undefined &&
    typeof readProp(value, 'activate') === 'function' &&
    typeof readProp(value, 'mount') === 'function' &&
    typeof readProp(value, 'mountAsync') === 'function'
  );
}

function createDefinitionFromActivate(
  id: string,
  version: string | undefined,
  activate: unknown,
): ExtensionDefinition {
  if (typeof activate !== 'function') {
    throw new Error(`Plugin "${id}" does not export an activate function.`);
  }
  const descriptor: ExtensionDescriptor = {
    id,
    ...(version !== undefined ? { version } : {}),
    activate: activate as unknown as ExtensionDescriptor['activate'],
  };
  return defineExtension(descriptor);
}

function normalizeCandidate(
  value: unknown,
  fallbackId: string,
  fallbackVersion: string | undefined,
): ExtensionDefinition {
  if (typeof value === 'function') {
    return createDefinitionFromActivate(fallbackId, fallbackVersion, value);
  }

  if (typeof value !== 'object' || value === null) {
    throw new Error(
      `Unable to normalize plugin module "${fallbackId}": expected an extension definition, descriptor, or activate function.`,
    );
  }

  if (isExtensionDefinitionLike(value)) {
    if (
      pickNonEmptyString(readProp(value, 'version')) === undefined &&
      fallbackVersion !== undefined
    ) {
      return defineExtension({
        id: value.id,
        version: fallbackVersion,
        activate: value.activate.bind(value),
      });
    }
    return value;
  }

  const activate = readProp(value, 'activate');
  if (typeof activate === 'function') {
    const id = pickNonEmptyString(readProp(value, 'id')) ?? fallbackId;
    const version =
      pickNonEmptyString(readProp(value, 'version')) ?? fallbackVersion;
    return createDefinitionFromActivate(id, version, activate.bind(value));
  }

  const extension = readProp(value, 'extension');
  if (extension !== undefined) {
    const id = pickNonEmptyString(readProp(value, 'id')) ?? fallbackId;
    const version =
      pickNonEmptyString(readProp(value, 'version')) ?? fallbackVersion;
    return normalizeCandidate(extension, id, version);
  }

  throw new Error(
    `Unable to normalize plugin module "${fallbackId}": expected an extension definition, descriptor, or activate function.`,
  );
}

export function normalizePluginModule(
  mod: unknown,
  fallbackId: string,
  fallbackVersion?: string,
): ExtensionDefinition {
  if (typeof mod === 'function') {
    return createDefinitionFromActivate(fallbackId, fallbackVersion, mod);
  }

  if (typeof mod !== 'object' || mod === null) {
    throw new Error(
      `Unable to normalize plugin module "${fallbackId}": module export is not an object or function.`,
    );
  }

  const moduleId = pickNonEmptyString(readProp(mod, 'id')) ?? fallbackId;
  const moduleVersion =
    pickNonEmptyString(readProp(mod, 'version')) ?? fallbackVersion;

  const defaultValue = readProp(mod, 'default');
  let defaultError: unknown;
  if (defaultValue !== undefined) {
    try {
      return normalizeCandidate(defaultValue, moduleId, moduleVersion);
    } catch (error) {
      defaultError = error;
    }
  }

  if (
    isExtensionDefinitionLike(mod) ||
    typeof readProp(mod, 'activate') === 'function' ||
    readProp(mod, 'extension') !== undefined
  ) {
    return normalizeCandidate(mod, moduleId, moduleVersion);
  }

  if (defaultValue !== undefined && defaultError !== undefined) {
    throw defaultError;
  }

  throw new Error(
    `Unable to normalize plugin module "${fallbackId}": expected a default export, extension export, or activate function.`,
  );
}

function isNodeRuntime(): boolean {
  const globalObject = globalThis as unknown as Record<string, unknown>;
  const processValue = globalObject['process'];
  if (typeof processValue !== 'object' || processValue === null) return false;
  const versionsValue = (processValue as Record<string, unknown>)['versions'];
  if (typeof versionsValue !== 'object' || versionsValue === null) {
    return false;
  }
  return typeof (versionsValue as Record<string, unknown>)['node'] === 'string';
}

export function hasActiveBrowserImportMap(): boolean {
  if (isNodeRuntime()) return false;
  if (typeof document === 'undefined') return false;
  if (typeof document.querySelector !== 'function') return false;
  try {
    return document.querySelector('script[type="importmap"]') !== null;
  } catch {
    return false;
  }
}

function encodeDataUrl(source: string): string {
  const bytes = new TextEncoder().encode(source);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.length);
    let chunk = '';
    for (let index = offset; index < end; index++) {
      chunk += String.fromCharCode(bytes[index] ?? 0);
    }
    binary += chunk;
  }
  return `data:text/javascript;base64,${btoa(binary)}`;
}

function isUnsupportedBlobImportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = `${error.name}: ${error.message}`.toLowerCase();
  return (
    message.includes('blob:') ||
    message.includes('unsupported scheme') ||
    message.includes('unsupported url scheme') ||
    message.includes('err_unsupported_esm_url_scheme') ||
    message.includes('unknown scheme')
  );
}

async function importModuleUrl(url: string): Promise<unknown> {
  const mod: unknown = await import(/* @vite-ignore */ url);
  return mod;
}

export async function loadEsmFromUrl(
  url: string,
  meta: { readonly id: string; readonly version?: string },
): Promise<ExtensionDefinition> {
  ensureDefaultRuntimeBridge();
  const mod: unknown = await importModuleUrl(url);
  return normalizePluginModule(mod, meta.id, meta.version);
}

export async function loadEsmFromCode(
  code: string,
  meta: {
    readonly id: string;
    readonly version?: string;
    readonly reloadNonce: number;
    readonly baseUrl?: string;
  },
): Promise<ExtensionDefinition> {
  ensureDefaultRuntimeBridge();

  const baseCode =
    meta.baseUrl !== undefined &&
    (meta.baseUrl.startsWith('http://') || meta.baseUrl.startsWith('https://'))
      ? rewriteEsmShRelativeSpecifiers(code, meta.baseUrl)
      : code;

  const canUseBlobUrl =
    !isNodeRuntime() &&
    typeof Blob === 'function' &&
    typeof URL === 'function' &&
    typeof URL.createObjectURL === 'function' &&
    typeof URL.revokeObjectURL === 'function';

  const buildSource = (rewriteHost: boolean): string => {
    const body = rewriteHost ? rewriteHostBareSpecifiers(baseCode) : baseCode;
    return `${body}\n//# sourceURL=typetree-plugin://${meta.id}?v=${meta.reloadNonce}\n`;
  };

  let mod: unknown;

  if (canUseBlobUrl) {
    let blobUrl: string | undefined;
    try {
      const skipHostRewrite = hasActiveBrowserImportMap();
      const blob = new Blob([buildSource(!skipHostRewrite)], {
        type: 'text/javascript',
      });
      blobUrl = URL.createObjectURL(blob);
      try {
        mod = await importModuleUrl(blobUrl);
      } catch (importError) {
        if (!isUnsupportedBlobImportError(importError)) {
          throw importError;
        }
        mod = await importModuleUrl(encodeDataUrl(buildSource(true)));
      }
    } finally {
      if (blobUrl !== undefined) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // Ignore revoke failures.
        }
      }
    }
  } else {
    mod = await importModuleUrl(encodeDataUrl(buildSource(true)));
  }

  return normalizePluginModule(mod, meta.id, meta.version);
}
