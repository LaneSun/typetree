import { describe, expect, it } from 'vitest';
import {
  DocStore,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import {
  formatJsonDocument,
  formatScalarForInlineEdit,
  jsonCodecPlugin,
  minifyJsonDocument,
  parseJsonc,
  parseLooseScalar,
  parseScalarInput,
  patchJsonDocument,
  validateKeyInput,
} from '../src/codec/index.js';
import {
  allocJsonContainerSubtree,
  allocJsonKeySubtree,
  allocJsonScalarSubtree,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
} from '../src/contracts.js';
import { DuplicateKeyIndex } from '../src/editing/index.js';
import { createJsonNodeDescriber } from '../src/lenses/index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encode(text: string): Uint8Array {
  return encoder.encode(text);
}

function decode(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

function parseStore(text: string): {
  readonly bytes: Uint8Array;
  readonly parsed: ReturnType<typeof parseJsonc>;
  readonly store: DocStore;
} {
  const bytes = encode(text);
  const parsed = parseJsonc(bytes);
  const store = new DocStore({
    tape: parsed.tape,
    rootId: parsed.rootId,
    sourceBytes: bytes,
    keys: parsed.keys,
    initialTrivia: parsed.trivia,
  });
  return { bytes, parsed, store };
}

function findPair(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
  occurrence = 0,
): ReturnType<typeof mappingPairsOf>[number] {
  const matches = mappingPairsOf(reader, mappingId).filter(
    (pair) => pair.key === key,
  );
  const pair = matches[occurrence];
  if (pair === undefined) {
    throw new Error(`Missing mapping pair ${key}#${occurrence}`);
  }
  return pair;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let start = 0;
  for (;;) {
    const index = haystack.indexOf(needle, start);
    if (index < 0) return count;
    count++;
    start = index + needle.length;
  }
}

describe('Unified ScalarCodec', () => {
  it('forces explicit quotes to scalar strings while unquoted literals infer types', () => {
    for (const [input, expected] of [
      ['"123"', '123'],
      ['"true"', 'true'],
      ['"null"', 'null'],
      ['""', ''],
    ] as const) {
      const result = parseScalarInput(input);
      expect(result).toEqual({
        ok: true,
        subKind: ScalarSubKind.String,
        raw: JSON.stringify(expected),
        value: expected,
      });
    }

    expect(parseScalarInput('null')).toEqual({
      ok: true,
      subKind: ScalarSubKind.Null,
      raw: 'null',
      value: null,
    });
    expect(parseScalarInput('  true  ')).toEqual({
      ok: true,
      subKind: ScalarSubKind.BoolTrue,
      raw: 'true',
      value: true,
    });
    expect(parseScalarInput('false')).toEqual({
      ok: true,
      subKind: ScalarSubKind.BoolFalse,
      raw: 'false',
      value: false,
    });
    expect(parseScalarInput('42')).toEqual({
      ok: true,
      subKind: ScalarSubKind.Number,
      raw: '42',
      value: 42,
    });
    expect(parseScalarInput(' -3.14e+2 ')).toEqual({
      ok: true,
      subKind: ScalarSubKind.Number,
      raw: '-3.14e+2',
      value: -314,
    });
    expect(parseScalarInput('hello world')).toEqual({
      ok: true,
      subKind: ScalarSubKind.String,
      raw: '"hello world"',
      value: 'hello world',
    });
    expect(parseLooseScalar(' 42 ').value).toBe(42);
  });

  it('preserves exact BigInt lexemes and values without IEEE-754 truncation', () => {
    const lexeme = '9007199254740993123456';
    const result = parseScalarInput(lexeme);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.subKind).toBe(ScalarSubKind.BigInt);
    expect(result.raw).toBe(lexeme);
    expect(typeof result.value).toBe('bigint');
    expect(result.value).toBe(BigInt(lexeme));
    expect(String(result.value)).toBe(lexeme);
    expect(result.value).not.toBe(BigInt(Number(lexeme)));
  });

  it('validates strict-number, strict-boolean, and string-only modes', () => {
    for (const bad of ['01', '42a', 'NaN', 'Infinity', '']) {
      expect(parseScalarInput(bad, { mode: 'strict-number' })).toEqual({
        ok: false,
        error: 'Invalid JSON number',
      });
    }

    expect(parseScalarInput('-0', { mode: 'strict-number' })).toEqual({
      ok: true,
      subKind: ScalarSubKind.Number,
      raw: '-0',
      value: -0,
    });
    expect(parseScalarInput('0.5', { mode: 'strict-number' })).toEqual({
      ok: true,
      subKind: ScalarSubKind.Number,
      raw: '0.5',
      value: 0.5,
    });
    expect(parseScalarInput('1e10', { mode: 'strict-number' })).toEqual({
      ok: true,
      subKind: ScalarSubKind.Number,
      raw: '1e10',
      value: 1e10,
    });
    const big = parseScalarInput('9007199254740993123456', {
      mode: 'strict-number',
    });
    expect(big.ok).toBe(true);
    if (big.ok) {
      expect(big.subKind).toBe(ScalarSubKind.BigInt);
      expect(big.raw).toBe('9007199254740993123456');
      expect(big.value).toBe(9007199254740993123456n);
    }

    expect(parseScalarInput(' TRUE ', { mode: 'strict-boolean' })).toEqual({
      ok: true,
      subKind: ScalarSubKind.BoolTrue,
      raw: 'true',
      value: true,
    });
    expect(parseScalarInput('False', { mode: 'strict-boolean' })).toEqual({
      ok: true,
      subKind: ScalarSubKind.BoolFalse,
      raw: 'false',
      value: false,
    });
    expect(parseScalarInput('yes', { mode: 'strict-boolean' })).toEqual({
      ok: false,
      error: 'Expected true or false',
    });

    expect(parseScalarInput('"123"', { mode: 'string-only' })).toEqual({
      ok: true,
      subKind: ScalarSubKind.String,
      raw: '"\\"123\\""',
      value: '"123"',
    });
  });

  it('validates object keys for emptiness, line breaks, and duplicates', () => {
    expect(validateKeyInput('')).toEqual({
      ok: false,
      key: '',
      error: 'Key cannot be empty',
    });
    expect(validateKeyInput('', undefined, { allowEmpty: true })).toEqual({
      ok: true,
      key: '',
    });
    expect(validateKeyInput('a\nb')).toEqual({
      ok: false,
      key: 'a\nb',
      error: 'Key cannot contain line breaks',
    });
    expect(validateKeyInput('a\rb')).toEqual({
      ok: false,
      key: 'a\rb',
      error: 'Key cannot contain line breaks',
    });

    const siblings = new Set(['a', 'b']);
    expect(validateKeyInput('a', siblings)).toEqual({
      ok: false,
      key: 'a',
      error: 'Duplicate key in object',
    });
    expect(
      validateKeyInput('a', siblings, { currentKey: 'a' }),
    ).toEqual({ ok: true, key: 'a' });
    expect(validateKeyInput('a', ['a', 'b'])).toEqual({
      ok: false,
      key: 'a',
      error: 'Duplicate key in object',
    });
    expect(
      validateKeyInput('a', siblings, { allowDuplicate: true }),
    ).toEqual({ ok: true, key: 'a' });
    expect(validateKeyInput('c', siblings)).toEqual({ ok: true, key: 'c' });
  });

  it('formats inline edit values for keys, strings, booleans, null, numbers, and BigInt', () => {
    const text =
      '{"key": "line\\nvalue", "num": 1.5, "big": 9007199254740993123456, "t": true, "f": false, "n": null}';
    const { store } = parseStore(text);
    const reader = store.reader;
    const rootId = reader.rootId;
    const keyPair = findPair(reader, rootId, 'key');
    expect((reader.flags(keyPair.keyId) & FLAG_IS_KEY) !== 0).toBe(true);
    expect(formatScalarForInlineEdit(reader, keyPair.keyId)).toBe('key');
    expect(formatScalarForInlineEdit(reader, keyPair.valueId)).toBe(
      'line\nvalue',
    );
    expect(
      formatScalarForInlineEdit(reader, findPair(reader, rootId, 'num').valueId),
    ).toBe('1.5');
    expect(
      formatScalarForInlineEdit(reader, findPair(reader, rootId, 'big').valueId),
    ).toBe('9007199254740993123456');
    expect(
      formatScalarForInlineEdit(reader, findPair(reader, rootId, 't').valueId),
    ).toBe('true');
    expect(
      formatScalarForInlineEdit(reader, findPair(reader, rootId, 'f').valueId),
    ).toBe('false');
    expect(
      formatScalarForInlineEdit(reader, findPair(reader, rootId, 'n').valueId),
    ).toBe('null');
  });
});

describe('Live DuplicateKeyIndex', () => {
  it('detects duplicate keys in nested objects and reports diagnostics spans', () => {
    const text = '{"a": 1, "nested": {"x": 1, "x": 2}, "a": 3}';
    const { bytes, store } = parseStore(text);
    const reader = store.reader;
    const index = new DuplicateKeyIndex(store);
    index.rebuild(reader);

    const aPairs = mappingPairsOf(reader, reader.rootId).filter(
      (pair) => pair.key === 'a',
    );
    const nestedId = findPair(reader, reader.rootId, 'nested').valueId;
    const xPairs = mappingPairsOf(reader, nestedId).filter(
      (pair) => pair.key === 'x',
    );
    expect(index.isDuplicateKey(aPairs[0]!.keyId)).toBe(false);
    expect(index.isDuplicateKey(aPairs[1]!.keyId)).toBe(true);
    expect(index.isDuplicateKey(xPairs[0]!.keyId)).toBe(false);
    expect(index.isDuplicateKey(xPairs[1]!.keyId)).toBe(true);
    expect(index.hasDuplicatesInMapping(reader.rootId)).toBe(true);
    expect(index.hasDuplicatesInMapping(nestedId)).toBe(true);
    expect(index.duplicateKeyCount).toBe(2);

    const diagnostics = index.getDiagnostics(reader);
    expect(diagnostics).toHaveLength(2);
    const aDiag = diagnostics.find((d) => d.key === 'a');
    expect(aDiag).toBeDefined();
    expect(aDiag!.mappingId).toBe(reader.rootId);
    expect(aDiag!.keyId).toBe(aPairs[1]!.keyId);
    expect(aDiag!.firstKeyId).toBe(aPairs[0]!.keyId);
    expect(decode(bytes.subarray(aDiag!.spanStart, aDiag!.spanEnd))).toBe(
      '"a"',
    );
    const xDiag = diagnostics.find((d) => d.key === 'x');
    expect(xDiag).toBeDefined();
    expect(xDiag!.mappingId).toBe(nestedId);
    expect(xDiag!.keyId).toBe(xPairs[1]!.keyId);
    expect(xDiag!.firstKeyId).toBe(xPairs[0]!.keyId);
  });

  it('updates live on insert, rename, delete, undo, and redo', () => {
    const { store } = parseStore('{"a": 1, "b": 2}');
    const index = new DuplicateKeyIndex();
    const detach = index.attach(store);
    const reader = store.reader;
    const rootId = reader.rootId;
    expect(index.duplicateKeyCount).toBe(0);

    const originalA = findPair(reader, rootId, 'a');
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 2,
          deleteCount: 0,
          insert: [
            allocJsonKeySubtree(store, 'a'),
            allocJsonScalarSubtree(store, ScalarSubKind.Number, '9'),
          ],
        },
      ],
      label: 'insert duplicate key',
    });

    let dupPair = findPair(reader, rootId, 'a', 1);
    expect(index.duplicateKeyCount).toBe(1);
    expect(index.isDuplicateKey(originalA.keyId)).toBe(false);
    expect(index.isDuplicateKey(dupPair.keyId)).toBe(true);
    expect(index.hasDuplicatesInMapping(rootId)).toBe(true);
    expect(index.getDiagnostics(reader)[0]!.firstKeyId).toBe(originalA.keyId);

    store.dispatch({
      steps: [{ type: 'SetScalar', nodeId: dupPair.keyId, value: 'c' }],
      label: 'rename duplicate key',
    });
    expect(reader.keyOf(dupPair.keyId)).toBe('c');
    expect(index.duplicateKeyCount).toBe(0);
    expect(index.isDuplicateKey(dupPair.keyId)).toBe(false);
    expect(index.hasDuplicatesInMapping(rootId)).toBe(false);
    expect(index.getDiagnostics(reader)).toEqual([]);

    expect(store.history.undo()).toBe(true);
    expect(reader.keyOf(dupPair.keyId)).toBe('a');
    expect(index.duplicateKeyCount).toBe(1);
    expect(index.isDuplicateKey(dupPair.keyId)).toBe(true);

    expect(store.history.redo()).toBe(true);
    expect(index.duplicateKeyCount).toBe(0);

    expect(store.history.undo()).toBe(true);
    expect(index.duplicateKeyCount).toBe(1);

    const duplicateIndex = mappingPairsOf(reader, rootId)
      .filter((pair) => pair.key === 'a')
      .map((pair) => pair.keyId)
      .find((keyId) => keyId !== originalA.keyId)!;
    const childIndex = mappingPairsOf(reader, rootId).findIndex(
      (pair) => pair.keyId === duplicateIndex,
    );
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: childIndex * 2,
          deleteCount: 2,
          insert: [],
        },
      ],
      label: 'delete duplicate pair',
    });
    expect(index.duplicateKeyCount).toBe(0);
    expect(reader.keyOf(duplicateIndex)).toBeUndefined();

    expect(store.history.undo()).toBe(true);
    expect(index.duplicateKeyCount).toBe(1);
    dupPair = findPair(reader, rootId, 'a', 1);
    expect(index.isDuplicateKey(dupPair.keyId)).toBe(true);
    expect(index.getDiagnostics(reader)).toHaveLength(1);
    detach();
  });

  it('scans newly inserted mapping subtrees and prunes deleted mappings', () => {
    const { store } = parseStore('{"arr": []}');
    const index = new DuplicateKeyIndex();
    index.attach(store);
    const reader = store.reader;
    const rootId = reader.rootId;
    const arrId = findPair(reader, rootId, 'arr').valueId;
    const insertedMapping = allocJsonContainerSubtree(store, NodeKind.Mapping, [
      allocJsonKeySubtree(store, 'z'),
      allocJsonScalarSubtree(store, ScalarSubKind.Number, '1'),
      allocJsonKeySubtree(store, 'z'),
      allocJsonScalarSubtree(store, ScalarSubKind.Number, '2'),
    ]);

    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: arrId,
          index: 0,
          deleteCount: 0,
          insert: [insertedMapping],
        },
      ],
      label: 'insert duplicate object',
    });
    expect(index.duplicateKeyCount).toBe(1);
    expect(index.hasDuplicatesInMapping(insertedMapping.id)).toBe(true);

    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: arrId,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
      label: 'delete duplicate object',
    });
    expect(index.duplicateKeyCount).toBe(0);
    expect(index.hasDuplicatesInMapping(insertedMapping.id)).toBe(false);

    expect(store.history.undo()).toBe(true);
    expect(index.duplicateKeyCount).toBe(1);
    expect(store.history.undo()).toBe(true);
    expect(index.duplicateKeyCount).toBe(0);
  });

  it('drives live DUP badges through the node describer', () => {
    const { store } = parseStore('{"a": 1, "a": 2}');
    const reader = store.reader;
    const rootId = reader.rootId;
    const index = new DuplicateKeyIndex();
    index.attach(store);
    const describer = createJsonNodeDescriber({
      isDuplicateKey: (id) => index.isDuplicateKey(id),
    });

    const first = findPair(reader, rootId, 'a', 0);
    const second = findPair(reader, rootId, 'a', 1);
    expect(describer(reader, first.keyId).badgeText).toBeUndefined();
    expect(describer(reader, second.keyId).badgeText).toBe('DUP');

    store.dispatch({
      steps: [{ type: 'SetScalar', nodeId: second.keyId, value: 'b' }],
      label: 'rename key',
    });
    expect(describer(reader, second.keyId).badgeText).toBeUndefined();

    expect(store.history.undo()).toBe(true);
    expect(describer(reader, second.keyId).badgeText).toBe('DUP');

    expect(store.history.redo()).toBe(true);
    expect(describer(reader, second.keyId).badgeText).toBeUndefined();
  });
});

describe('JSONC comment trivia end-to-end', () => {
  const source = [
    '// file header',
    '{',
    '  // comment for a',
    '  "a": 1, // inline a',
    '  /* block for arr */',
    '  "arr": [',
    '    /* first elem */',
    '    2, // inline elem',
    '    3',
    '  ],',
    '  "b": 4',
    '}',
    '// eof note',
    '',
  ].join('\n');

  it('parses leading, inline trailing, array, block, and EOF comments into trivia', () => {
    const { parsed } = parseStore(source);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.trivia).toBeDefined();
    const trivia = parsed.trivia!;
    const reader = new DocStore({
      tape: parsed.tape,
      rootId: parsed.rootId,
      sourceBytes: parsed.sourceBytes,
      keys: parsed.keys,
      initialTrivia: trivia,
    }).reader;
    const rootId = reader.rootId;

    expect(trivia.get(rootId)).toEqual({
      leading: '// file header',
      trailing: '// eof note',
    });

    const pairA = findPair(reader, rootId, 'a');
    expect(trivia.get(pairA.keyId)).toEqual({
      leading: '// comment for a',
    });
    expect(trivia.get(pairA.valueId)).toEqual({
      trailing: '// inline a',
    });

    const pairArr = findPair(reader, rootId, 'arr');
    expect(trivia.get(pairArr.keyId)).toEqual({
      leading: '/* block for arr */',
    });
    const arrId = pairArr.valueId;
    const elements = Array.from(reader.childrenOf(arrId));
    expect(elements).toHaveLength(2);
    expect(trivia.get(elements[0]!)).toEqual({
      leading: '/* first elem */',
      trailing: '// inline elem',
    });
    expect(trivia.get(elements[1]!)).toBeUndefined();
  });

  it('keeps a clean patch byte-identical and preserves comments on scalar edits', () => {
    const { bytes, store } = parseStore(source);
    const reader = store.reader;
    expect(decode(patchJsonDocument(reader))).toBe(source);
    expect(patchJsonDocument(reader)).toEqual(bytes);

    const pairA = findPair(reader, reader.rootId, 'a');
    store.dispatch({
      steps: [{ type: 'SetScalar', nodeId: pairA.valueId, value: '99' }],
      label: 'edit a',
    });
    const patchedText = decode(patchJsonDocument(reader));
    expect(patchedText).toBe(source.replace('"a": 1, // inline a', '"a": 99, // inline a'));
    expect(countOccurrences(patchedText, '// inline a')).toBe(1);
    expect(countOccurrences(patchedText, '// file header')).toBe(1);
    expect(countOccurrences(patchedText, '// eof note')).toBe(1);
    const reparsed = parseJsonc(encode(patchedText));
    expect(
      reparsed.diagnostics.some((d) => d.severity === 'error'),
    ).toBe(false);
  });

  it('preserves leading and inline comments across structural edits with valid JSONC', () => {
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const bPair = findPair(reader, rootId, 'b');
    const bChildIndex = mappingPairsOf(reader, rootId).findIndex(
      (pair) => pair.keyId === bPair.keyId,
    );

    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: bChildIndex * 2,
          deleteCount: 0,
          insert: [
            allocJsonKeySubtree(store, 'c'),
            allocJsonScalarSubtree(store, ScalarSubKind.Number, '3'),
          ],
        },
      ],
      label: 'insert c',
    });

    const patchedText = decode(patchJsonDocument(reader));
    expect(countOccurrences(patchedText, '// file header')).toBe(1);
    expect(countOccurrences(patchedText, '// comment for a')).toBe(1);
    expect(countOccurrences(patchedText, '// inline a')).toBe(1);
    expect(countOccurrences(patchedText, '/* block for arr */')).toBe(1);
    expect(countOccurrences(patchedText, '/* first elem */')).toBe(1);
    expect(countOccurrences(patchedText, '// inline elem')).toBe(1);
    expect(countOccurrences(patchedText, '// eof note')).toBe(1);

    const reparsed = parseJsonc(encode(patchedText));
    expect(
      reparsed.diagnostics.some((d) => d.severity === 'error'),
    ).toBe(false);
    const reparsedReader = new DocStore({
      tape: reparsed.tape,
      rootId: reparsed.rootId,
      sourceBytes: reparsed.sourceBytes,
      keys: reparsed.keys,
      initialTrivia: reparsed.trivia,
    }).reader;
    expect(materializeJsonValue(reparsedReader, reparsedReader.rootId)).toEqual(
      { a: 1, arr: [2, 3], c: 3, b: 4 },
    );
    expect(patchedText).toContain('"a": 1, // inline a');
    expect(patchedText).toContain('2, // inline elem');
  });

  it('re-indents while preserving comments and valid comma placement', () => {
    const messy = [
      '// header',
      '{',
      '"a": 1, // inline a',
      '    "arr": [/* first */ 2, // two',
      ' 3]',
      '}',
      '// end',
    ].join('\n');
    const { store } = parseStore(messy);
    const formatted = decode(formatJsonDocument(store.reader, { indent: 2 }));
    expect(formatted).toContain('// header');
    expect(formatted).toContain('// inline a');
    expect(formatted).toContain('/* first */');
    expect(formatted).toContain('// two');
    expect(formatted).toContain('// end');
    expect(formatted).toContain('  "a": 1, // inline a');
    expect(formatted).toContain('2, // two');
    expect(countOccurrences(formatted, '// inline a')).toBe(1);

    const reparsed = parseJsonc(encode(formatted));
    expect(
      reparsed.diagnostics.some((d) => d.severity === 'error'),
    ).toBe(false);
    const reader = new DocStore({
      tape: reparsed.tape,
      rootId: reparsed.rootId,
      sourceBytes: reparsed.sourceBytes,
      keys: reparsed.keys,
    }).reader;
    expect(materializeJsonValue(reader, reader.rootId)).toEqual({
      a: 1,
      arr: [2, 3],
    });
  });

  it('strips comments on minify and produces strict JSON, and exposes plugin metadata', () => {
    const { store } = parseStore(source);
    const minified = decode(minifyJsonDocument(store.reader));
    expect(minified).not.toContain('//');
    expect(minified).not.toContain('/*');
    expect(minified).toBe('{"a":1,"arr":[2,3],"b":4}');
    expect(JSON.parse(minified)).toEqual({ a: 1, arr: [2, 3], b: 4 });

    expect(typeof jsonCodecPlugin.minifyDocument).toBe('function');
    const pluginMinified = decode(
      jsonCodecPlugin.minifyDocument!(store.reader),
    );
    expect(pluginMinified).toBe(minified);
    expect(JSON.parse(pluginMinified)).toEqual({ a: 1, arr: [2, 3], b: 4 });
    expect(jsonCodecPlugin.badgeLabel).toBe('JSON');
    expect(jsonCodecPlugin.editorLanguage).toBe('json');
  });
});
