import { describe, expect, it } from 'vitest';
import {
  DocStore,
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
  type Step,
} from '@typetree/core';
import {
  buildRepairErrorNodeTransaction,
  formatJsonDocument,
  jsonCodecPlugin,
  minifyJsonDocument,
  parseJsonc,
  parseJsoncWithMeta,
  patchJsonDocument,
  printJsonDirtySubtree,
  sniffJsonStyle,
} from '../src/codec/index.js';
import {
  childIdsOf,
  hasDuplicateKeyFlag,
  isJsonArray,
  isJsonError,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
} from '../src/contracts.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encode(text: string): Uint8Array {
  return encoder.encode(text);
}

function decode(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function spanText(reader: DocReader, id: NodeId): string {
  return decode(
    reader.sourceBytes.subarray(reader.spanStart(id), reader.spanEnd(id)),
  );
}

function findSubarray(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.byteLength === 0) return 0;
  outer: for (
    let i = 0;
    i <= haystack.byteLength - needle.byteLength;
    i++
  ) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function parseText(text: string): {
  readonly bytes: Uint8Array;
  readonly parsed: ReturnType<typeof parseJsoncWithMeta>;
  readonly store: DocStore;
  readonly reader: DocReader;
} {
  const bytes = encode(text);
  const parsed = parseJsoncWithMeta(bytes);
  const store = DocStore.fromTape(
    parsed.tape,
    parsed.rootId,
    bytes,
    parsed.keys,
  );
  return { bytes, parsed, store, reader: store.reader };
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

function walkNodes(
  reader: DocReader,
  id: NodeId,
  visit: (nodeId: NodeId) => void,
): void {
  visit(id);
  for (const child of reader.childrenOf(id)) {
    walkNodes(reader, child, visit);
  }
}

function dispatchScalar(
  store: DocStore,
  nodeId: NodeId,
  value: string,
): void {
  const step: Step = { type: 'SetScalar', nodeId, value };
  store.dispatch({ steps: [step], label: 'test scalar edit' });
}

describe('UTF-8 spans and dirty-span patching', () => {
  it('maps CJK and 4-byte emoji nodes to exact UTF-8 byte spans and patches minimally', () => {
    const text =
      '{\n' +
      '  "键": "你好世界",\n' +
      '  "表情": "🚀🎉👨‍👩‍👧‍👦",\n' +
      '  "count": 10\n' +
      '}';
    const { bytes, parsed, store, reader } = parseText(text);
    expect(parsed.diagnostics).toEqual([]);
    expect(reader.kind(reader.rootId)).toBe(NodeKind.Mapping);
    expect(spanText(reader, reader.rootId)).toBe(text);

    const pairs = mappingPairsOf(reader, reader.rootId);
    expect(pairs.map((pair) => pair.key)).toEqual(['键', '表情', 'count']);

    for (const pair of pairs) {
      expect(reader.keyOf(pair.keyId)).toBe(pair.key);
      expect(spanText(reader, pair.keyId)).toBe(`"${pair.key}"`);
      expect((reader.flags(pair.keyId) & FLAG_IS_KEY) !== 0).toBe(true);
    }
    expect(spanText(reader, pairs[0]!.valueId)).toBe('"你好世界"');
    expect(spanText(reader, pairs[1]!.valueId)).toBe('"🚀🎉👨‍👩‍👧‍👦"');
    expect(spanText(reader, pairs[2]!.valueId)).toBe('10');
    expect(readJsonString(reader, pairs[0]!.valueId)).toBe('你好世界');
    expect(readJsonString(reader, pairs[1]!.valueId)).toBe(
      '🚀🎉👨‍👩‍👧‍👦',
    );

    let nodeCount = 0;
    walkNodes(reader, reader.rootId, (id) => {
      nodeCount++;
      const start = reader.spanStart(id);
      const end = reader.spanEnd(id);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThanOrEqual(start);
      expect(end).toBeLessThanOrEqual(bytes.byteLength);
      expect(spanText(reader, id).length).toBeGreaterThan(0);

      const kids = childIdsOf(reader, id);
      if (kids.length > 0) {
        let prevEnd = start;
        expect(reader.spanStart(kids[0]!)).toBeGreaterThanOrEqual(start);
        for (const child of kids) {
          const childStart = reader.spanStart(child);
          const childEnd = reader.spanEnd(child);
          expect(childStart).toBeGreaterThanOrEqual(prevEnd);
          expect(childEnd).toBeGreaterThanOrEqual(childStart);
          expect(childEnd).toBeLessThanOrEqual(end);
          prevEnd = childEnd;
        }
      }
    });
    expect(nodeCount).toBe(7);

    dispatchScalar(store, pairs[2]!.valueId, '42');
    const patched = patchJsonDocument(store.reader);
    const expectedText = text.replace('"count": 10', '"count": 42');
    expect(decode(patched)).toBe(expectedText);
    expect(patched).toEqual(encode(expectedText));

    const cjkLineBytes = encode('  "键": "你好世界",\n');
    const emojiLineBytes = encode('  "表情": "🚀🎉👨‍👩‍👧‍👦",\n');
    expect(findSubarray(patched, cjkLineBytes)).toBeGreaterThanOrEqual(0);
    expect(findSubarray(patched, emojiLineBytes)).toBeGreaterThanOrEqual(0);
  });

  it('preserves a UTF-8 BOM across parse, scalar edit, and patch', () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    const text = '{\n  "键": "你好世界",\n  "count": 10\n}';
    const bytes = concatBytes(bom, encode(text));
    const parsed = parseJsoncWithMeta(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      bytes,
      parsed.keys,
    );
    const reader = store.reader;
    expect(reader.spanStart(reader.rootId)).toBe(3);
    expect(reader.spanEnd(reader.rootId)).toBe(bytes.byteLength);

    const countPair = findPair(reader, reader.rootId, 'count');
    dispatchScalar(store, countPair.valueId, '42');
    const patched = patchJsonDocument(store.reader);
    expect(Array.from(patched.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(patched).toEqual(
      concatBytes(bom, encode(text.replace('"count": 10', '"count": 42'))),
    );
  });

  it('falls back safely for invalid UTF-8 bytes and maps end offsets to byteLength', () => {
    const invalid = new Uint8Array([
      0x7b,
      0x22,
      0x61,
      0x22,
      0x3a,
      0x22,
      0xff,
      0x22,
      0x7d,
    ]);
    const parsed = parseJsoncWithMeta(invalid);
    expect(parsed.rootId).not.toBe(NONE_ID);
    const reader = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      invalid,
      parsed.keys,
    ).reader;
    expect(reader.kind(reader.rootId)).toBe(NodeKind.Mapping);
    expect(reader.spanStart(reader.rootId)).toBe(0);
    expect(reader.spanEnd(reader.rootId)).toBe(invalid.byteLength);
    const valuePair = findPair(reader, reader.rootId, 'a');
    expect(reader.spanStart(valuePair.valueId)).toBe(5);
    expect(reader.spanEnd(valuePair.valueId)).toBe(8);
    expect(readJsonString(reader, valuePair.valueId)).toBe('\ufffd');

    // Truncated 3-byte UTF-8 sequence (0xe0 0xa0 -> single U+FFFD) exercises
    // the WHATWG maximal-subpart fallback mapper when bytePos !== bytes.byteLength.
    const truncatedUtf8 = new Uint8Array([
      0x7b,
      0x22,
      0x61,
      0x22,
      0x3a,
      0x22,
      0xe0,
      0xa0,
      0x22,
      0x7d,
    ]);
    const parsedTrunc = parseJsoncWithMeta(truncatedUtf8);
    const truncReader = DocStore.fromTape(
      parsedTrunc.tape,
      parsedTrunc.rootId,
      truncatedUtf8,
      parsedTrunc.keys,
    ).reader;
    expect(truncReader.spanStart(truncReader.rootId)).toBe(0);
    expect(truncReader.spanEnd(truncReader.rootId)).toBe(
      truncatedUtf8.byteLength,
    );
    const truncPair = findPair(truncReader, truncReader.rootId, 'a');
    expect(truncReader.spanStart(truncPair.valueId)).toBe(5);
    expect(truncReader.spanEnd(truncPair.valueId)).toBe(9);
  });
});

describe('JSONC round-trip and minimal dirty patching', () => {
  const source = [
    '// leading comment',
    '{',
    '  "nums": [1, 2, 3,],',
    '  /* inline block */ "big": 9007199254740993,',
    '  "decimal": 1.500,',
    '  "dup": 1,',
    '  "dup": 2,',
    '}',
    '',
  ].join('\n');

  it('round-trips untouched JSONC byte-for-byte and emits one-line scalar diffs', () => {
    const { bytes, parsed, store, reader } = parseText(source);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual(
      [],
    );
    const warnings = parsed.diagnostics.filter(
      (d) => d.code === 'json.duplicateKey',
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.severity).toBe('warning');
    expect(parsed.meta.style.hasComments).toBe(true);
    expect(parsed.meta.style.hasTrailingCommas).toBe(true);
    expect(parsed.meta.style.trailingNewline).toBe(true);

    expect(patchJsonDocument(store.reader)).toEqual(bytes);

    const firstDup = findPair(reader, reader.rootId, 'dup', 0);
    dispatchScalar(store, firstDup.valueId, '11');
    const patchedText = decode(patchJsonDocument(store.reader));
    const beforeLines = source.split('\n');
    const afterLines = patchedText.split('\n');
    expect(afterLines).toHaveLength(beforeLines.length);
    const changed: number[] = [];
    for (let i = 0; i < beforeLines.length; i++) {
      if (beforeLines[i] !== afterLines[i]) changed.push(i);
    }
    expect(changed).toEqual([5]);
    expect(afterLines[5]).toBe('  "dup": 11,');
    expect(patchedText).toContain('// leading comment');
    expect(patchedText).toContain('/* inline block */');
    expect(patchedText).toContain('"big": 9007199254740993,');
    expect(patchedText).toContain('"decimal": 1.500,');
    expect(patchedText).toContain('"nums": [1, 2, 3,],');
    expect(afterLines[6]).toBe('  "dup": 2,');
  });

  it('escapes renamed key literals while leaving all other lines untouched', () => {
    const { store, reader } = parseText(source);
    const numsKey = findPair(reader, reader.rootId, 'nums').keyId;
    dispatchScalar(store, numsKey, 'renamed"key');
    expect(reader.keyOf(numsKey)).toBe('renamed"key');

    const keyFragment = decode(printJsonDirtySubtree(store.reader, numsKey));
    expect(keyFragment).toBe('"renamed\\"key"');
    expect(JSON.parse(keyFragment)).toBe('renamed"key');

    const patchedText = decode(patchJsonDocument(store.reader));
    const expected = source.replace(
      '  "nums": [1, 2, 3,],',
      '  "renamed\\"key": [1, 2, 3,],',
    );
    expect(patchedText).toBe(expected);

    const beforeLines = source.split('\n');
    const afterLines = patchedText.split('\n');
    const changed: number[] = [];
    for (let i = 0; i < beforeLines.length; i++) {
      if (beforeLines[i] !== afterLines[i]) changed.push(i);
    }
    expect(changed).toEqual([2]);
  });
});

describe('BigInt and decimal lexeme preservation', () => {
  const source =
    '{ "big": 9007199254740993, "neg": -9007199254740993, "safe": 9007199254740991, "dec": 1.500, "exp": 1e+20, "negzero": -0.0, "other": 1 }';

  it('tags BigInt vs Number and preserves raw lexemes across all printers', () => {
    const bytes = encode(source);
    const parsed = parseJsonc(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const reader = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      bytes,
      parsed.keys,
    ).reader;
    const rootId = reader.rootId;

    const big = findPair(reader, rootId, 'big').valueId;
    const neg = findPair(reader, rootId, 'neg').valueId;
    const safe = findPair(reader, rootId, 'safe').valueId;
    const dec = findPair(reader, rootId, 'dec').valueId;
    const exp = findPair(reader, rootId, 'exp').valueId;
    const negzero = findPair(reader, rootId, 'negzero').valueId;

    expect(reader.subKind(big)).toBe(ScalarSubKind.BigInt);
    expect(reader.subKind(neg)).toBe(ScalarSubKind.BigInt);
    expect(reader.subKind(safe)).toBe(ScalarSubKind.Number);
    expect(reader.subKind(dec)).toBe(ScalarSubKind.Number);
    expect(reader.subKind(exp)).toBe(ScalarSubKind.Number);
    expect(reader.subKind(negzero)).toBe(ScalarSubKind.Number);

    expect(readJsonNumberRaw(reader, big)).toBe('9007199254740993');
    expect(readJsonNumberRaw(reader, neg)).toBe('-9007199254740993');
    expect(readJsonNumberRaw(reader, safe)).toBe('9007199254740991');
    expect(readJsonNumberRaw(reader, dec)).toBe('1.500');
    expect(readJsonNumberRaw(reader, exp)).toBe('1e+20');
    expect(readJsonNumberRaw(reader, negzero)).toBe('-0.0');

    expect(
      decode(printJsonDirtySubtree(reader, big)),
    ).toBe('9007199254740993');
    expect(decode(printJsonDirtySubtree(reader, dec))).toBe('1.500');
    expect(decode(printJsonDirtySubtree(reader, exp))).toBe('1e+20');
    expect(decode(printJsonDirtySubtree(reader, negzero))).toBe('-0.0');

    const formatted2 = decode(formatJsonDocument(reader));
    expect(formatted2).toBe(
      '{\n' +
        '  "big": 9007199254740993,\n' +
        '  "neg": -9007199254740993,\n' +
        '  "safe": 9007199254740991,\n' +
        '  "dec": 1.500,\n' +
        '  "exp": 1e+20,\n' +
        '  "negzero": -0.0,\n' +
        '  "other": 1\n' +
        '}',
    );
    const formatted4 = decode(formatJsonDocument(reader, { indent: 4 }));
    expect(formatted4).toBe(
      '{\n' +
        '    "big": 9007199254740993,\n' +
        '    "neg": -9007199254740993,\n' +
        '    "safe": 9007199254740991,\n' +
        '    "dec": 1.500,\n' +
        '    "exp": 1e+20,\n' +
        '    "negzero": -0.0,\n' +
        '    "other": 1\n' +
        '}',
    );
    expect(decode(minifyJsonDocument(reader))).toBe(
      '{"big":9007199254740993,"neg":-9007199254740993,"safe":9007199254740991,"dec":1.500,"exp":1e+20,"negzero":-0.0,"other":1}',
    );
    expect(decode(printJsonDirtySubtree(reader, rootId))).toBe(formatted2);

    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      bytes,
      parsed.keys,
    );
    expect(patchJsonDocument(store.reader)).toEqual(bytes);

    const other = findPair(store.reader, rootId, 'other').valueId;
    dispatchScalar(store, other, '2');
    const siblingPatched = decode(patchJsonDocument(store.reader));
    expect(siblingPatched).toBe(source.replace('"other": 1', '"other": 2'));
    expect(siblingPatched).toContain('"big": 9007199254740993');
    expect(siblingPatched).toContain('"dec": 1.500');

    dispatchScalar(store, big, '9007199254740995');
    const bigPatched = decode(patchJsonDocument(store.reader));
    expect(bigPatched).toBe(
      source
        .replace('"other": 1', '"other": 2')
        .replace('9007199254740993', '9007199254740995'),
    );
    expect(bigPatched).toContain('"dec": 1.500');
  });
});

describe('duplicate keys and diagnostics', () => {
  const source =
    '{"a": 1, "b": 2, "a": 3, "a": 4, "__proto__": "safe", "__proto__": "safe2"}';

  it('preserves duplicate pairs in order with flags, metadata, spans, and formatting', () => {
    const { bytes, parsed, reader } = parseText(source);
    const rootId = reader.rootId;
    const pairs = mappingPairsOf(reader, rootId);
    expect(pairs.map((pair) => pair.key)).toEqual([
      'a',
      'b',
      'a',
      'a',
      '__proto__',
      '__proto__',
    ]);
    expect(
      pairs.map((pair) => reader.rawText(pair.valueId)),
    ).toEqual(['1', '2', '3', '4', '"safe"', '"safe2"']);

    const aPairs = pairs.filter((pair) => pair.key === 'a');
    expect(hasDuplicateKeyFlag(reader, aPairs[0]!.keyId)).toBe(false);
    expect((reader.flags(aPairs[0]!.keyId) & FLAG_HAS_DUP_KEY) !== 0).toBe(
      false,
    );
    expect(hasDuplicateKeyFlag(reader, aPairs[1]!.keyId)).toBe(true);
    expect((reader.flags(aPairs[1]!.keyId) & FLAG_HAS_DUP_KEY) !== 0).toBe(
      true,
    );
    expect(hasDuplicateKeyFlag(reader, aPairs[2]!.keyId)).toBe(true);
    expect((reader.flags(aPairs[2]!.keyId) & FLAG_HAS_DUP_KEY) !== 0).toBe(
      true,
    );

    const protoPairs = pairs.filter((pair) => pair.key === '__proto__');
    expect(hasDuplicateKeyFlag(reader, protoPairs[0]!.keyId)).toBe(false);
    expect(hasDuplicateKeyFlag(reader, protoPairs[1]!.keyId)).toBe(true);

    const dupA = parsed.meta.duplicateKeys.filter(
      (entry) => entry.key === 'a',
    );
    expect(dupA).toHaveLength(2);
    expect(dupA[0]).toEqual({
      mappingId: rootId,
      key: 'a',
      keyNodeIds: [
        aPairs[0]!.keyId,
        aPairs[1]!.keyId,
        aPairs[2]!.keyId,
      ],
      firstKeyNodeId: aPairs[0]!.keyId,
      duplicateKeyNodeId: aPairs[1]!.keyId,
    });
    expect(dupA[1]).toEqual({
      mappingId: rootId,
      key: 'a',
      keyNodeIds: [
        aPairs[0]!.keyId,
        aPairs[1]!.keyId,
        aPairs[2]!.keyId,
      ],
      firstKeyNodeId: aPairs[0]!.keyId,
      duplicateKeyNodeId: aPairs[2]!.keyId,
    });
    const dupProto = parsed.meta.duplicateKeys.filter(
      (entry) => entry.key === '__proto__',
    );
    expect(dupProto).toEqual([
      {
        mappingId: rootId,
        key: '__proto__',
        keyNodeIds: [protoPairs[0]!.keyId, protoPairs[1]!.keyId],
        firstKeyNodeId: protoPairs[0]!.keyId,
        duplicateKeyNodeId: protoPairs[1]!.keyId,
      },
    ]);

    const warnings = parsed.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'json.duplicateKey',
    );
    expect(warnings).toHaveLength(3);
    for (const warning of warnings) {
      expect(warning.severity).toBe('warning');
      expect(warning.spanStart).toBeGreaterThanOrEqual(0);
      expect(warning.spanEnd).toBeGreaterThan(warning.spanStart);
      expect(warning.spanEnd).toBeLessThanOrEqual(bytes.byteLength);
      const warningText = decode(
        bytes.subarray(warning.spanStart, warning.spanEnd),
      );
      expect(['"a"', '"__proto__"']).toContain(warningText);
    }

    const materialized = materializeJsonValue(reader, rootId) as Record<
      string,
      unknown
    >;
    expect(Object.getPrototypeOf(materialized)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(materialized, '__proto__')).toBe(
      true,
    );
    expect(materialized['__proto__']).toBe('safe2');
    expect(({} as Record<string, unknown>)['safe']).toBeUndefined();

    expect(decode(formatJsonDocument(reader))).toBe(
      '{\n' +
        '  "a": 1,\n' +
        '  "b": 2,\n' +
        '  "a": 3,\n' +
        '  "a": 4,\n' +
        '  "__proto__": "safe",\n' +
        '  "__proto__": "safe2"\n' +
        '}',
    );
    expect(decode(minifyJsonDocument(reader))).toBe(
      '{"a":1,"b":2,"a":3,"a":4,"__proto__":"safe","__proto__":"safe2"}',
    );
  });
});

describe('fault-tolerant recovery and repair transactions', () => {
  it('keeps missing-value keys paired with inline error nodes and preserves siblings', () => {
    const { parsed, reader } = parseText('{"a": , "b": 2}');
    const pairA = findPair(reader, reader.rootId, 'a');
    expect(reader.kind(pairA.valueId)).toBe(NodeKind.Error);
    expect((reader.flags(pairA.valueId) & FLAG_HAS_ERROR) !== 0).toBe(true);
    expect(isJsonError(reader, pairA.valueId)).toBe(true);
    expect(parsed.meta.errorNodeIds).toContain(pairA.valueId);
    expect(
      parsed.diagnostics.some(
        (d) => d.severity === 'error' && d.code === 'json.expectedValue',
      ),
    ).toBe(true);
    const pairB = findPair(reader, reader.rootId, 'b');
    expect(readJsonNumberRaw(reader, pairB.valueId)).toBe('2');
  });

  it('reports unterminated strings inline while recovering following pairs', () => {
    const { parsed, reader } = parseText(
      '{"a": "unterminated\n, "b": 2}',
    );
    const pairA = findPair(reader, reader.rootId, 'a');
    expect(reader.kind(pairA.valueId)).toBe(NodeKind.Error);
    expect((reader.flags(pairA.valueId) & FLAG_HAS_ERROR) !== 0).toBe(true);
    expect(
      parsed.diagnostics.some(
        (d) =>
          d.severity === 'error' && d.code === 'json.unterminatedString',
      ),
    ).toBe(true);
    const pairB = findPair(reader, reader.rootId, 'b');
    expect(readJsonNumberRaw(reader, pairB.valueId)).toBe('2');
  });

  it('merges invalid number lexemes into inline error nodes and keeps ok intact', () => {
    const { parsed, reader } = parseText(
      '{"badNum": 429a0, "leadingZero": 01, "ok": 42}',
    );
    const badNum = findPair(reader, reader.rootId, 'badNum').valueId;
    const leadingZero = findPair(reader, reader.rootId, 'leadingZero').valueId;
    const ok = findPair(reader, reader.rootId, 'ok').valueId;
    expect(reader.kind(badNum)).toBe(NodeKind.Error);
    expect(reader.kind(leadingZero)).toBe(NodeKind.Error);
    expect(reader.rawText(badNum)).toBe('429a0');
    expect(reader.rawText(leadingZero)).toBe('01');
    expect(readJsonNumberRaw(reader, ok)).toBe('42');
    expect(
      parsed.diagnostics.filter((d) => d.code === 'json.invalidNumber'),
    ).toHaveLength(2);
    expect(parsed.meta.errorNodeIds).toEqual(
      expect.arrayContaining([badNum, leadingZero]),
    );
  });

  it('recovers a stray leading comma without a spurious expectedComma diagnostic', () => {
    const { parsed, reader } = parseText('{, "b": 2}');
    const pairB = findPair(reader, reader.rootId, 'b');
    expect(pairB.key).toBe('b');
    expect(readJsonNumberRaw(reader, pairB.valueId)).toBe('2');
    expect(parsed.meta.errorNodeIds).toHaveLength(1);
    expect(reader.kind(parsed.meta.errorNodeIds[0]!)).toBe(NodeKind.Error);
    expect(
      parsed.diagnostics.some((d) => d.code === 'json.expectedComma'),
    ).toBe(false);
    expect(
      parsed.diagnostics.filter((d) => d.severity === 'error').length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('recovers a valid sibling after broken key tokens', () => {
    const { parsed, reader } = parseText('{bad "b": 2}');
    const pairB = findPair(reader, reader.rootId, 'b');
    expect(pairB.key).toBe('b');
    expect(readJsonNumberRaw(reader, pairB.valueId)).toBe('2');
    expect(
      parsed.diagnostics.some(
        (d) => d.severity === 'error' && d.code === 'json.unexpectedToken',
      ),
    ).toBe(true);
    expect(parsed.meta.errorNodeIds.length).toBeGreaterThanOrEqual(1);
  });

  it('recovers mismatched closing brace inside a nested array', () => {
    const { parsed, reader } = parseText(
      '{"ok": 1, "bad": [1, 2, }, "after": true}',
    );
    const rootId = reader.rootId;
    const okPair = findPair(reader, rootId, 'ok');
    const badPair = findPair(reader, rootId, 'bad');
    const afterPair = findPair(reader, rootId, 'after');
    expect(readJsonNumberRaw(reader, okPair.valueId)).toBe('1');
    expect(isJsonArray(reader, badPair.valueId)).toBe(true);
    const kids = childIdsOf(reader, badPair.valueId);
    expect(kids).toHaveLength(3);
    expect(readJsonNumberRaw(reader, kids[0]!)).toBe('1');
    expect(readJsonNumberRaw(reader, kids[1]!)).toBe('2');
    expect(reader.kind(kids[2]!)).toBe(NodeKind.Error);
    expect((reader.flags(kids[2]!) & FLAG_HAS_ERROR) !== 0).toBe(true);
    expect(isJsonError(reader, kids[2]!)).toBe(true);
    expect(parsed.meta.errorNodeIds).toContain(kids[2]!);
    expect(
      parsed.diagnostics.some(
        (d) =>
          d.severity === 'error' && d.code === 'json.mismatchedDelimiter',
      ),
    ).toBe(true);
    expect(reader.kind(afterPair.valueId)).toBe(NodeKind.Scalar);
    expect(reader.subKind(afterPair.valueId)).toBe(ScalarSubKind.BoolTrue);
    expect(reader.rawText(afterPair.valueId)).toBe('true');
  });

  it('recovers mismatched closing bracket inside a nested object', () => {
    const { parsed, reader } = parseText(
      '{"ok": 1, "bad": {"x": 1 ], "after": true}',
    );
    const rootId = reader.rootId;
    const okPair = findPair(reader, rootId, 'ok');
    const badPair = findPair(reader, rootId, 'bad');
    const afterPair = findPair(reader, rootId, 'after');
    expect(readJsonNumberRaw(reader, okPair.valueId)).toBe('1');
    expect(isJsonObject(reader, badPair.valueId)).toBe(true);
    const xPair = findPair(reader, badPair.valueId, 'x');
    expect(readJsonNumberRaw(reader, xPair.valueId)).toBe('1');
    const badKids = childIdsOf(reader, badPair.valueId);
    const errorNode = badKids.find(
      (kid) =>
        reader.kind(kid) === NodeKind.Error &&
        (reader.flags(kid) & FLAG_HAS_ERROR) !== 0,
    );
    expect(errorNode).toBeDefined();
    expect(parsed.meta.errorNodeIds).toContain(errorNode!);
    expect(
      parsed.diagnostics.some(
        (d) =>
          d.severity === 'error' && d.code === 'json.mismatchedDelimiter',
      ),
    ).toBe(true);
    expect(reader.kind(afterPair.valueId)).toBe(NodeKind.Scalar);
    expect(reader.subKind(afterPair.valueId)).toBe(ScalarSubKind.BoolTrue);
    expect(reader.rawText(afterPair.valueId)).toBe('true');
  });

  it('reports trailing content after root value', () => {
    const text = '{"a": 1} trailing';
    const { bytes, parsed, reader } = parseText(text);
    expect(reader.kind(reader.rootId)).toBe(NodeKind.Mapping);
    expect(readJsonNumberRaw(reader, findPair(reader, reader.rootId, 'a').valueId)).toBe('1');
    const diagnostic = parsed.diagnostics.find(
      (d) => d.code === 'json.trailingContent',
    );
    expect(diagnostic).toBeDefined();
    expect(diagnostic!.severity).toBe('error');
    expect(diagnostic!.spanStart).toBe(text.indexOf('trailing'));
    expect(diagnostic!.spanEnd).toBe(bytes.byteLength);
  });

  it.each([
    '',
    '   \n  ',
    '// only a comment\n/* block */',
  ])('produces an empty-document error root for %j', (text) => {
    const { bytes, parsed, reader } = parseText(text);
    expect(parsed.rootId).not.toBe(NONE_ID);
    expect(reader.kind(reader.rootId)).toBe(NodeKind.Error);
    expect((reader.flags(reader.rootId) & FLAG_HAS_ERROR) !== 0).toBe(true);
    expect(isJsonError(reader, reader.rootId)).toBe(true);
    expect(reader.spanStart(reader.rootId)).toBe(0);
    expect(reader.spanEnd(reader.rootId)).toBe(bytes.byteLength);
    const diagnostic = parsed.diagnostics.find(
      (d) => d.code === 'json.emptyDocument',
    );
    expect(diagnostic).toBeDefined();
    expect(diagnostic!.severity).toBe('error');
    expect(parsed.meta.errorNodeIds).toContain(reader.rootId);
  });

  it('repairs an inline value error with a Mapping, including undo and redo', () => {
    const { parsed, store } = parseText('{"a": , "b": 2}');
    const errorId = parsed.meta.errorNodeIds[0]!;
    const transaction = buildRepairErrorNodeTransaction(
      store,
      errorId,
      '{"nested": 9007199254740993}',
    );
    expect(transaction).not.toBeNull();
    expect(transaction!.label).toBe('Repair error node');
    expect(transaction!.origin).toBe('json.repair');
    expect(transaction!.steps).toEqual([
      {
        type: 'SpliceChildren',
        parentId: store.reader.rootId,
        index: 1,
        deleteCount: 1,
        insert: [expect.objectContaining({ kind: NodeKind.Mapping })],
      },
    ]);

    store.dispatch(transaction!);
    const repairedPair = findPair(
      store.reader,
      store.reader.rootId,
      'a',
    );
    expect(isJsonObject(store.reader, repairedPair.valueId)).toBe(true);
    const nested = findPair(
      store.reader,
      repairedPair.valueId,
      'nested',
    );
    expect(store.reader.subKind(nested.valueId)).toBe(ScalarSubKind.BigInt);
    expect(readJsonNumberRaw(store.reader, nested.valueId)).toBe(
      '9007199254740993',
    );
    const patchedText = decode(patchJsonDocument(store.reader));
    expect(() => JSON.parse(patchedText)).not.toThrow();
    expect(patchedText).toContain('9007199254740993');
    const reparsed = parseJsoncWithMeta(encode(patchedText));
    expect(
      reparsed.diagnostics.some((d) => d.severity === 'error'),
    ).toBe(false);

    expect(store.history.undo()).toBe(true);
    const undonePair = findPair(store.reader, store.reader.rootId, 'a');
    expect(store.reader.kind(undonePair.valueId)).toBe(NodeKind.Error);
    expect((store.reader.flags(undonePair.valueId) & FLAG_HAS_ERROR) !== 0).toBe(
      true,
    );
    expect(isJsonError(store.reader, undonePair.valueId)).toBe(true);
    expect(readJsonNumberRaw(store.reader, findPair(store.reader, store.reader.rootId, 'b').valueId)).toBe('2');

    expect(store.history.redo()).toBe(true);
    const redonePair = findPair(store.reader, store.reader.rootId, 'a');
    expect(isJsonObject(store.reader, redonePair.valueId)).toBe(true);
    expect(
      readJsonNumberRaw(
        store.reader,
        findPair(store.reader, redonePair.valueId, 'nested').valueId,
      ),
    ).toBe('9007199254740993');
  });

  it('repairs an inline container error with a new array element', () => {
    const { parsed, store } = parseText(
      '{"ok": 1, "bad": [1, 2, }, "after": true}',
    );
    const errorId = parsed.meta.errorNodeIds[0]!;
    const transaction = buildRepairErrorNodeTransaction(store, errorId, '3');
    expect(transaction).not.toBeNull();
    store.dispatch(transaction!);
    const badPair = findPair(store.reader, store.reader.rootId, 'bad');
    expect(isJsonArray(store.reader, badPair.valueId)).toBe(true);
    const kids = childIdsOf(store.reader, badPair.valueId);
    expect(kids).toHaveLength(3);
    expect(kids.map((kid) => readJsonNumberRaw(store.reader, kid))).toEqual([
      '1',
      '2',
      '3',
    ]);
    const patchedText = decode(patchJsonDocument(store.reader));
    expect(JSON.parse(patchedText)).toEqual({
      ok: 1,
      bad: [1, 2, 3],
      after: true,
    });
  });

  it('repairs an error node in key position and rejects non-string keys', () => {
    const { parsed, store } = parseText('{bad: 1}');
    const errorId = parsed.meta.errorNodeIds[0]!;
    expect(
      buildRepairErrorNodeTransaction(store, errorId, '123'),
    ).toBeNull();
    expect(
      buildRepairErrorNodeTransaction(store, errorId, '{"x":1}'),
    ).toBeNull();
    const transaction = buildRepairErrorNodeTransaction(
      store,
      errorId,
      '"fixed"',
    );
    expect(transaction).not.toBeNull();
    const inserted = transaction!.steps[0];
    expect(inserted?.type).toBe('SpliceChildren');
    if (inserted?.type === 'SpliceChildren') {
      const insertedSubtree = inserted.insert[0];
      expect(insertedSubtree).toBeDefined();
      expect((insertedSubtree!.flags & FLAG_IS_KEY) !== 0).toBe(true);
      expect(insertedSubtree!.raw).toBe('fixed');
    }
    store.dispatch(transaction!);
    const fixedPair = findPair(store.reader, store.reader.rootId, 'fixed');
    expect(readJsonKey(store.reader, fixedPair.keyId)).toBe('fixed');
    expect((store.reader.flags(fixedPair.keyId) & FLAG_IS_KEY) !== 0).toBe(
      true,
    );
    expect(readJsonNumberRaw(store.reader, fixedPair.valueId)).toBe('1');
    expect(decode(formatJsonDocument(store.reader))).toContain('"fixed": 1');
  });

  it('returns null for invalid replacements, non-error nodes, and root errors', () => {
    const { parsed, store, reader } = parseText('{"a": , "b": 2}');
    const errorId = parsed.meta.errorNodeIds[0]!;
    expect(
      buildRepairErrorNodeTransaction(store, errorId, '{broken'),
    ).toBeNull();
    expect(buildRepairErrorNodeTransaction(store, errorId, '')).toBeNull();
    const validNode = findPair(reader, reader.rootId, 'b').valueId;
    expect(
      buildRepairErrorNodeTransaction(store, validNode, '3'),
    ).toBeNull();
    expect(
      buildRepairErrorNodeTransaction(store, 999999, '1'),
    ).toBeNull();

    const empty = parseText('');
    expect(
      buildRepairErrorNodeTransaction(
        empty.store,
        empty.reader.rootId,
        '1',
      ),
    ).toBeNull();
  });
});

describe('style sniffing', () => {
  it('detects two-space indentation with LF and trailing newline', () => {
    const style = sniffJsonStyle('{\n  "a": 1\n}\n');
    expect(style).toEqual({
      indent: '  ',
      eol: '\n',
      trailingNewline: true,
      hasComments: false,
      hasTrailingCommas: false,
      isMinified: false,
    });
  });

  it('detects four-space indentation with CRLF and no trailing newline', () => {
    const style = sniffJsonStyle('{\r\n    "a": 1\r\n}');
    expect(style).toEqual({
      indent: '    ',
      eol: '\r\n',
      trailingNewline: false,
      hasComments: false,
      hasTrailingCommas: false,
      isMinified: false,
    });
  });

  it('detects tab indentation', () => {
    const style = sniffJsonStyle('{\n\t"a": [\n\t\t1,\n\t\t2\n\t]\n}');
    expect(style.indent).toBe('\t');
    expect(style.isMinified).toBe(false);
  });

  it('detects minified documents with and without a trailing newline', () => {
    expect(sniffJsonStyle('{"a":1,"b":[2,3]}')).toEqual({
      indent: '  ',
      eol: '\n',
      trailingNewline: false,
      hasComments: false,
      hasTrailingCommas: false,
      isMinified: true,
    });
    expect(sniffJsonStyle('{"a":1,"b":[2,3]}\n')).toEqual({
      indent: '  ',
      eol: '\n',
      trailingNewline: true,
      hasComments: false,
      hasTrailingCommas: false,
      isMinified: true,
    });
  });

  it('treats single-line documents with interior spaces as non-minified', () => {
    const style = sniffJsonStyle('{"a": 1, "b": 2}');
    expect(style.isMinified).toBe(false);
  });

  it('detects comments and disables minified status', () => {
    const lineComment = sniffJsonStyle('// lead\n{"a":1}');
    expect(lineComment.hasComments).toBe(true);
    expect(lineComment.isMinified).toBe(false);
    const blockComment = sniffJsonStyle('{"a":1 /* c */}');
    expect(blockComment.hasComments).toBe(true);
    expect(blockComment.isMinified).toBe(false);
  });

  it('detects trailing commas in objects and arrays', () => {
    expect(sniffJsonStyle('{"a": 1,}').hasTrailingCommas).toBe(true);
    expect(sniffJsonStyle('[1, 2,]').hasTrailingCommas).toBe(true);
    expect(sniffJsonStyle('{"a": 1}').hasTrailingCommas).toBe(false);
  });
});

describe('jsonCodecPlugin contract', () => {
  it('declares identity, extensions, and mime types', () => {
    expect(jsonCodecPlugin.id).toBe('typetree.codec.json');
    expect(jsonCodecPlugin.name).toBe('JSON / JSONC');
    expect(jsonCodecPlugin.extensions).toEqual([
      '.json',
      '.jsonc',
      '.geojson',
      '.webmanifest',
    ]);
    expect(jsonCodecPlugin.mimeTypes).toEqual([
      'application/json',
      'application/jsonc',
      'application/geo+json',
      'application/manifest+json',
    ]);
  });

  it('scores extension matches, JSON content, and negative inputs', () => {
    const detect = jsonCodecPlugin.detect!;
    expect(detect(encode('{"a":1}'), 'data.json')).toBe(1.0);
    expect(detect(encode('// comment\n{"a":1}'), 'data.jsonc')).toBe(1.0);
    expect(detect(encode('{}'), 'DATA.JSON')).toBe(1.0);
    expect(detect(encode('not json'), 'data.json')).toBe(0.9);
    expect(detect(encode('not json'), 'data.geojson')).toBe(0.9);
    expect(detect(encode('not json'), 'data.webmanifest')).toBe(0.9);
    expect(detect(new Uint8Array(0), 'empty.json')).toBe(0.9);

    expect(detect(encode('{}'))).toBe(0.85);
    expect(detect(encode('{"a":1}'))).toBe(0.85);
    expect(detect(encode('[1,2]'))).toBe(0.85);
    expect(detect(encode('// comment\n{"a":1}'))).toBe(0.85);
    expect(detect(encode('{ /* c */ }'))).toBe(0.85);

    expect(detect(encode('42'))).toBe(0.55);
    expect(detect(encode('-1.5e+2'))).toBe(0.55);
    expect(detect(encode('"hello"'))).toBe(0.55);
    expect(detect(encode('true'))).toBe(0.55);
    expect(detect(encode('false'))).toBe(0.55);
    expect(detect(encode('null'))).toBe(0.55);
    expect(detect(encode('"unterminated'))).toBe(0);
    expect(detect(encode('123 abc'))).toBe(0);

    expect(detect(encode('<html></html>'))).toBe(0);
    expect(detect(encode('key: value'))).toBe(0);
    expect(detect(encode('{ const x = 1; }'))).toBe(0);
    expect(detect(new Uint8Array([0x7b, 0x00, 0x7d]))).toBe(0);
    expect(detect(encode('{"a":1}'), 'image.png')).toBe(0.85);
    expect(detect(new Uint8Array([0x7b, 0x00, 0x7d]), 'binary.json')).toBe(
      0.5,
    );
    expect(detect(new Uint8Array(0))).toBe(0);
  });

  it('exposes parse, printSubtree, and formatDocument behaviors', () => {
    const source = '{\n  // keep\n  "a": 1,\n  "b": 2\n}';
    const bytes = encode(source);
    const viaPlugin = jsonCodecPlugin.parse(bytes);
    const direct = parseJsonc(bytes);
    expect(viaPlugin.rootId).toBe(direct.rootId);
    expect(viaPlugin.diagnostics).toEqual(direct.diagnostics);
    expect(viaPlugin.sourceBytes).toEqual(direct.sourceBytes);

    const { store, reader } = parseText(source);
    const rootId = reader.rootId;
    expect(
      decode(jsonCodecPlugin.printSubtree(reader, rootId, { indent: 2 })),
    ).toBe('{\n  "a": 1,\n  "b": 2\n}');
    expect(
      decode(jsonCodecPlugin.formatDocument!(reader, { indent: 4 })),
    ).toBe('{\n    "a": 1,\n    "b": 2\n}');
    expect(
      decode(jsonCodecPlugin.formatDocument!(reader, { indent: '\t' })),
    ).toBe('{\n\t"a": 1,\n\t"b": 2\n}');
    expect(
      decode(jsonCodecPlugin.formatDocument!(reader, { indent: 0 })),
    ).toBe('{"a":1,"b":2}');
    expect(decode(jsonCodecPlugin.encode!(reader, { indent: 4 }))).toBe(
      '{\n    "a": 1,\n    "b": 2\n}',
    );
    expect(
      decode(jsonCodecPlugin.encode!(reader, { preserveTrivia: true })),
    ).toBe(source);

    const pairA = findPair(store.reader, rootId, 'a');
    dispatchScalar(store, pairA.valueId, '9');
    expect(
      decode(
        jsonCodecPlugin.formatDocument!(store.reader, {
          preserveTrivia: true,
        }),
      ),
    ).toBe('{\n  // keep\n  "a": 9,\n  "b": 2\n}');
  });

  it('exposes byte-first metadata, resolveFileInfo, and encode', () => {
    expect(jsonCodecPlugin.binary).toBe(false);
    expect(jsonCodecPlugin.defaultViewMode).toBe('tree');
    expect(jsonCodecPlugin.resolveFileInfo?.('config.jsonc')).toEqual({
      formatLabel: 'JSONC',
      editorLanguage: 'jsonc',
      mimeType: 'application/json',
    });
    expect(jsonCodecPlugin.resolveFileInfo?.('DATA.JSONC')).toEqual({
      formatLabel: 'JSONC',
      editorLanguage: 'jsonc',
      mimeType: 'application/json',
    });
    expect(jsonCodecPlugin.resolveFileInfo?.('data.json')).toEqual({
      formatLabel: 'JSON',
      editorLanguage: 'json',
      mimeType: 'application/json',
    });
    expect(jsonCodecPlugin.resolveFileInfo?.('data.geojson')).toEqual({
      formatLabel: 'JSON',
      editorLanguage: 'json',
      mimeType: 'application/json',
    });

    const { reader } = parseText('{\n  "a": 1\n}');
    expect(decode(jsonCodecPlugin.encode!(reader, { indent: 0 }))).toBe(
      '{"a":1}',
    );
    expect(
      decode(jsonCodecPlugin.encode!(reader, { preserveTrivia: true })),
    ).toBe('{\n  "a": 1\n}');
  });
});
