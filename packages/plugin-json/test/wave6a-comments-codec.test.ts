import { describe, expect, it } from 'vitest';
import {
  DocStore,
  FLAG_HAS_TRIVIA,
  NONE_ID,
  NodeKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import {
  buildSetNodeCommentTransaction,
  encodeJsonCommentPreservingStyle,
  jsonCommentSyntax,
  mappingPairsOf,
  parseJsonc,
  parseJsoncWithMeta,
  patchJsonDocument,
  resolveJsonCommentTargets,
  buildDuplicateTableRowsTransaction,
  type JsonMappingPair,
} from '../src/index.js';
import {
  buildClipboardPayload,
  buildDuplicateSelectionTransaction,
  buildMoveSiblingTransaction,
  buildPasteTransaction,
  buildSwitchTypeTransaction,
  parseClipboardInput,
  searchJsonDocument,
} from '../src/editing/index.js';
import {
  buildRepairErrorNodeTransaction,
  jsonCodecPlugin,
} from '../src/codec/index.js';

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
): JsonMappingPair {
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

function expectValidJsonc(text: string): void {
  const reparsed = parseJsonc(encode(text));
  expect(
    reparsed.diagnostics.some((diagnostic) => diagnostic.severity === 'error'),
  ).toBe(false);
}

function nodeSelection(...ids: NodeId[]): {
  readonly type: 'nodes';
  readonly anchorId: NodeId;
  readonly focusId: NodeId;
  readonly nodeIds: readonly NodeId[];
} {
  return {
    type: 'nodes',
    anchorId: ids[0]!,
    focusId: ids[ids.length - 1]!,
    nodeIds: ids,
  };
}

describe('JSONC comment syntax helpers', () => {
  it('decodes line comments, block comments, JSDoc prefixes, and paragraph breaks', () => {
    expect(jsonCommentSyntax.decode('// hello')).toBe('hello');
    expect(jsonCommentSyntax.decode('// hello\n// world')).toBe('hello\nworld');
    expect(jsonCommentSyntax.decode('// first\n\n// second')).toBe(
      'first\n\nsecond',
    );
    expect(jsonCommentSyntax.decode('/* todo */')).toBe('todo');
    expect(
      jsonCommentSyntax.decode('/**\n * line one\n * line two\n */'),
    ).toBe('line one\nline two');
  });

  it('encodes comments by slot and sanitizes nested block terminators', () => {
    expect(jsonCommentSyntax.encode('   ', 'leading')).toBeUndefined();
    expect(jsonCommentSyntax.encode('hello', 'trailing')).toBe('// hello');
    expect(jsonCommentSyntax.encode('hello\nworld', 'leading')).toBe(
      '// hello\n// world',
    );
    expect(jsonCommentSyntax.encode('a\n\nb', 'dangling')).toBe(
      '// a\n//\n// b',
    );
    const multi = jsonCommentSyntax.encode('a\nb */ c', 'trailing');
    expect(multi).toBe('/* a\nb * / c */');
    expect(jsonCommentSyntax.encode('block', 'leading')).toBe('// block');
    expect(
      encodeJsonCommentPreservingStyle('updated', 'leading', '/* old */'),
    ).toBe('/* updated */');
    expect(
      encodeJsonCommentPreservingStyle('bad */ end', 'trailing', '/* old */'),
    ).toBe('/* bad * / end */');
    expect(jsonCodecPlugin.comments).toBe(jsonCommentSyntax);
  });
});

describe('JSONC parser comment placement (W6-A)', () => {
  it('attaches empty-container comments to dangling without leaking', () => {
    for (const [source, expected] of [
      ['{ /* todo */ }', '/* todo */'],
      ['[ // item\n]', '// item'],
    ] as const) {
      const { store } = parseStore(source);
      const reader = store.reader;
      expect(reader.triviaOf(reader.rootId)?.dangling).toBe(expected);
      expect(reader.triviaOf(reader.rootId)?.leading).toBeUndefined();
      expect(reader.triviaOf(reader.rootId)?.trailing).toBeUndefined();
      expect(reader.flags(reader.rootId) & FLAG_HAS_TRIVIA).not.toBe(0);
    }
  });

  it('attaches trailing comments before closers to dangling and never leaks to siblings or EOF', () => {
    const source = [
      '{',
      '  "arr": [',
      '    1',
      '    // inside array',
      '  ],',
      '  "a": 1',
      '  // inside object',
      '}',
      '// eof note',
      '',
    ].join('\n');
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const arrPair = findPair(reader, rootId, 'arr');
    const aPair = findPair(reader, rootId, 'a');
    expect(reader.triviaOf(arrPair.valueId)?.dangling).toBe('// inside array');
    expect(reader.triviaOf(rootId)?.dangling).toBe('// inside object');
    expect(reader.triviaOf(rootId)?.trailing).toBe('// eof note');
    expect(reader.triviaOf(rootId)?.leading).toBeUndefined();
    expect(reader.triviaOf(aPair.keyId)?.leading).toBeUndefined();
    expect(reader.triviaOf(aPair.valueId)?.dangling).toBeUndefined();
  });

  it('distinguishes inline block comments after commas from line comments', () => {
    {
      const { store } = parseStore('[1, /* for 2 */ 2]');
      const reader = store.reader;
      const kids = Array.from(reader.childrenOf(reader.rootId));
      expect(reader.triviaOf(kids[0]!)?.trailing).toBeUndefined();
      expect(reader.triviaOf(kids[1]!)?.leading).toBe('/* for 2 */');
    }
    {
      const { store } = parseStore('[1, // after 1\n2]');
      const reader = store.reader;
      const kids = Array.from(reader.childrenOf(reader.rootId));
      expect(reader.triviaOf(kids[0]!)?.trailing).toBe('// after 1');
      expect(reader.triviaOf(kids[1]!)?.leading).toBeUndefined();
    }
    {
      const { store } = parseStore('[1, /* after 1 */\n2]');
      const reader = store.reader;
      const kids = Array.from(reader.childrenOf(reader.rootId));
      expect(reader.triviaOf(kids[0]!)?.trailing).toBe('/* after 1 */');
      expect(reader.triviaOf(kids[1]!)?.leading).toBeUndefined();
    }
  });

  it('preserves blank-line separation between consecutive comment blocks', () => {
    const source = [
      '{',
      '  // first',
      '',
      '  // second',
      '  "a": 1',
      '}',
    ].join('\n');
    const { store } = parseStore(source);
    const pair = findPair(store.reader, store.reader.rootId, 'a');
    expect(store.reader.triviaOf(pair.keyId)?.leading).toBe(
      '// first\n\n// second',
    );
  });

  it('preserves comments when repairing an error node', () => {
    const bytes = encode('{"a": @}');
    const parsed = parseJsoncWithMeta(bytes);
    expect(parsed.meta.errorNodeIds.length).toBeGreaterThan(0);
    const store = new DocStore({
      tape: parsed.tape,
      rootId: parsed.rootId,
      sourceBytes: bytes,
      keys: parsed.keys,
      initialTrivia: parsed.trivia,
    });
    const errorId = parsed.meta.errorNodeIds[0]!;
    const tx = buildRepairErrorNodeTransaction(
      store,
      errorId,
      '/* fixed */ 42',
    );
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    const pair = findPair(store.reader, store.reader.rootId, 'a');
    expect(store.reader.triviaOf(pair.valueId)?.leading).toBe('/* fixed */');
    expect(pair.valueId).not.toBe(errorId);
  });
});

describe('JSONC printer/patcher round-trip without duplicate comments', () => {
  const source = [
    '// root lead',
    '{',
    '  // lead a',
    '  "a": 1, // trail a',
    '  // lead b',
    '  "b": 2',
    '  // container tail',
    '}',
    '// root tail',
    '',
  ].join('\n');

  it('returns the source byte-identically when clean', () => {
    const { bytes, store } = parseStore(source);
    expect(patchJsonDocument(store.reader)).toEqual(bytes);
  });

  it('edits, deletes, and adds child leading comments without duplication', () => {
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const pairA = findPair(reader, rootId, 'a');
    const pairB = findPair(reader, rootId, 'b');

    const editTx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'leading',
      'new lead a',
    );
    expect(editTx).not.toBeNull();
    expect(editTx!.label).toBe('Edit comment');
    store.dispatch(editTx!);
    let text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// new lead a')).toBe(1);
    expect(countOccurrences(text, '// lead a')).toBe(0);
    expect(countOccurrences(text, '// root lead')).toBe(1);
    expect(countOccurrences(text, '// trail a')).toBe(1);
    expect(countOccurrences(text, '// container tail')).toBe(1);
    expect(countOccurrences(text, '// root tail')).toBe(1);
    expectValidJsonc(text);

    const deleteTx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'leading',
      '',
    );
    expect(deleteTx).not.toBeNull();
    expect(deleteTx!.label).toBe('Remove comment');
    store.dispatch(deleteTx!);
    text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, 'new lead a')).toBe(0);
    expect(countOccurrences(text, '// lead b')).toBe(1);
    expectValidJsonc(text);

    const addTx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'leading',
      'added for a',
    );
    expect(addTx).not.toBeNull();
    store.dispatch(addTx!);
    text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// added for a')).toBe(1);
    expect(countOccurrences(text, '// lead b')).toBe(1);
    expectValidJsonc(text);
  });

  it('edits, deletes, and adds child trailing comments without duplication', () => {
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const pairA = findPair(reader, rootId, 'a');
    const pairB = findPair(reader, rootId, 'b');

    const editTx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'trailing',
      'new trail a',
    );
    expect(editTx).not.toBeNull();
    store.dispatch(editTx!);
    let text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// new trail a')).toBe(1);
    expect(countOccurrences(text, '// trail a')).toBe(0);
    expect(countOccurrences(text, '// lead a')).toBe(1);
    expectValidJsonc(text);

    const deleteTx = buildSetNodeCommentTransaction(
      store,
      pairA.valueId,
      'trailing',
      '',
    );
    expect(deleteTx).not.toBeNull();
    store.dispatch(deleteTx!);
    text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, 'new trail a')).toBe(0);
    expectValidJsonc(text);

    const addTx = buildSetNodeCommentTransaction(
      store,
      pairB.keyId,
      'trailing',
      'added trail b',
    );
    expect(addTx).not.toBeNull();
    store.dispatch(addTx!);
    text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// added trail b')).toBe(1);
    expectValidJsonc(text);
  });

  it('edits, deletes, and adds dangling comments on empty and non-empty containers', () => {
    const src = '{\n  "empty": {},\n  "arr": [1, 2]\n}\n';
    const { store } = parseStore(src);
    const reader = store.reader;
    const rootId = reader.rootId;
    const emptyId = findPair(reader, rootId, 'empty').valueId;
    const arrId = findPair(reader, rootId, 'arr').valueId;

    for (const [containerId, label] of [
      [emptyId, 'empty'],
      [arrId, 'array'],
    ] as const) {
      const addTx = buildSetNodeCommentTransaction(
        store,
        containerId,
        'dangling',
        `todo ${label}`,
      );
      expect(addTx).not.toBeNull();
      store.dispatch(addTx!);
      let text = decode(patchJsonDocument(store.reader));
      expect(countOccurrences(text, `// todo ${label}`)).toBe(1);
      expectValidJsonc(text);

      const editTx = buildSetNodeCommentTransaction(
        store,
        containerId,
        'dangling',
        `edited ${label}`,
      );
      expect(editTx).not.toBeNull();
      store.dispatch(editTx!);
      text = decode(patchJsonDocument(store.reader));
      expect(countOccurrences(text, `// edited ${label}`)).toBe(1);
      expect(countOccurrences(text, `// todo ${label}`)).toBe(0);
      expectValidJsonc(text);

      const deleteTx = buildSetNodeCommentTransaction(
        store,
        containerId,
        'dangling',
        '',
      );
      expect(deleteTx).not.toBeNull();
      store.dispatch(deleteTx!);
      text = decode(patchJsonDocument(store.reader));
      expect(countOccurrences(text, `// edited ${label}`)).toBe(0);
      expectValidJsonc(text);
    }
  });

  it('edits, deletes, and adds root leading and trailing EOF comments', () => {
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;

    const editLead = buildSetNodeCommentTransaction(
      store,
      rootId,
      'leading',
      'new header',
    );
    expect(editLead).not.toBeNull();
    store.dispatch(editLead!);
    let text = decode(patchJsonDocument(store.reader));
    expect(text.startsWith('// new header\n')).toBe(true);
    expect(countOccurrences(text, '// new header')).toBe(1);
    expect(countOccurrences(text, '// root lead')).toBe(0);
    expect(countOccurrences(text, '// root tail')).toBe(1);
    expectValidJsonc(text);

    const deleteLead = buildSetNodeCommentTransaction(
      store,
      rootId,
      'leading',
      '',
    );
    expect(deleteLead).not.toBeNull();
    store.dispatch(deleteLead!);
    text = decode(patchJsonDocument(store.reader));
    expect(text.startsWith('{')).toBe(true);
    expect(countOccurrences(text, '// new header')).toBe(0);
    expect(countOccurrences(text, '// root lead')).toBe(0);
    expect(countOccurrences(text, '// root tail')).toBe(1);
    expectValidJsonc(text);

    const editTrail = buildSetNodeCommentTransaction(
      store,
      rootId,
      'trailing',
      'new footer',
    );
    expect(editTrail).not.toBeNull();
    store.dispatch(editTrail!);
    text = decode(patchJsonDocument(store.reader));
    expect(text.trimEnd().endsWith('// new footer')).toBe(true);
    expect(countOccurrences(text, '// new footer')).toBe(1);
    expect(countOccurrences(text, '// root tail')).toBe(0);
    expect(text.endsWith('\n')).toBe(true);
    expectValidJsonc(text);

    const deleteTrail = buildSetNodeCommentTransaction(
      store,
      rootId,
      'trailing',
      '',
    );
    expect(deleteTrail).not.toBeNull();
    store.dispatch(deleteTrail!);
    text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// new footer')).toBe(0);
    expect(countOccurrences(text, '// root tail')).toBe(0);
    expectValidJsonc(text);
  });

  it('preserves root outer comments when the root body is structurally reprinted', () => {
    const src = '// header\n{\n  "a": 1\n}\n// footer\n';
    const { store } = parseStore(src);
    const reader = store.reader;
    const rootId = reader.rootId;
    const editTrail = buildSetNodeCommentTransaction(
      store,
      rootId,
      'trailing',
      'new footer',
    );
    store.dispatch(editTrail!);
    store.dispatch({
      label: 'insert b',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rootId,
          index: 2,
          deleteCount: 0,
          insert: [
            {
              id: store.allocId(),
              kind: NodeKind.Scalar,
              subKind: 4,
              flags: 0,
              typeExt: 0,
              raw: '"b"',
              spanStart: 0,
              spanEnd: 0,
              children: [],
            },
            {
              id: store.allocId(),
              kind: NodeKind.Scalar,
              subKind: 3,
              flags: 0,
              typeExt: 0,
              raw: '2',
              spanStart: 0,
              spanEnd: 0,
              children: [],
            },
          ],
        },
      ],
    });
    const text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// header')).toBe(1);
    expect(countOccurrences(text, '// new footer')).toBe(1);
    expect(countOccurrences(text, '// footer')).toBe(0);
    expect(text.endsWith('\n')).toBe(true);
    expectValidJsonc(text);
  });

  it('upgrades minified JSON when adding a comment so comments are never dropped', () => {
    const { store } = parseStore('{"a":1,"b":2}');
    const reader = store.reader;
    const pairA = findPair(reader, reader.rootId, 'a');
    const tx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'leading',
      'minified comment',
    );
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    const text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// minified comment')).toBe(1);
    expect(text).toContain('"a": 1');
    expectValidJsonc(text);
    expect(JSON.parse(text.replace(/\/\/[^\n]*/g, ''))).toEqual({ a: 1, b: 2 });
  });

  it('resolves canonical and mid-property comment targets', () => {
    const { store } = parseStore('{\n  // lead\n  "a": 1\n}');
    const reader = store.reader;
    const rootId = reader.rootId;
    const pair = findPair(reader, rootId, 'a');
    const keyTargets = resolveJsonCommentTargets(reader, pair.keyId);
    expect(keyTargets.leadingTargetId).toBe(pair.keyId);
    expect(keyTargets.trailingTargetId).toBe(pair.valueId);
    expect(keyTargets.danglingTargetId).toBe(NONE_ID);
    expect(keyTargets.keyTrailing).toBe(pair.keyId);
    expect(keyTargets.valueLeading).toBe(pair.valueId);

    const valueTargets = resolveJsonCommentTargets(reader, pair.valueId);
    expect(valueTargets.leadingTargetId).toBe(pair.keyId);
    expect(valueTargets.trailingTargetId).toBe(pair.valueId);
    expect(valueTargets.danglingTargetId).toBe(NONE_ID);
    expect(valueTargets.keyTrailing).toBe(pair.keyId);
    expect(valueTargets.valueLeading).toBe(pair.valueId);
  });
});

describe('comment-aware editing lifecycle (W6-A)', () => {
  it('supports add/edit/delete with undo and redo through buildSetNodeCommentTransaction', () => {
    const { store } = parseStore('{\n  "a": 1\n}\n');
    const reader = store.reader;
    const pairA = findPair(reader, reader.rootId, 'a');
    expect(reader.triviaOf(pairA.keyId)).toBeUndefined();

    const addTx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'leading',
      'added',
    );
    expect(addTx).not.toBeNull();
    store.dispatch(addTx!);
    expect(reader.triviaOf(pairA.keyId)).toEqual({ leading: '// added' });
    expect(reader.hasTriviaOverride(pairA.keyId)).toBe(true);

    const editTx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'leading',
      'edited',
    );
    expect(editTx).not.toBeNull();
    store.dispatch(editTx!);
    expect(reader.triviaOf(pairA.keyId)).toEqual({ leading: '// edited' });

    const removeTx = buildSetNodeCommentTransaction(
      store,
      pairA.keyId,
      'leading',
      '',
    );
    expect(removeTx).not.toBeNull();
    store.dispatch(removeTx!);
    expect(reader.triviaOf(pairA.keyId)).toBeUndefined();

    expect(store.history.undo()).toBe(true);
    expect(reader.triviaOf(pairA.keyId)).toEqual({ leading: '// edited' });
    expect(store.history.undo()).toBe(true);
    expect(reader.triviaOf(pairA.keyId)).toEqual({ leading: '// added' });
    expect(store.history.undo()).toBe(true);
    expect(reader.triviaOf(pairA.keyId)).toBeUndefined();
    expect(reader.hasTriviaOverride(pairA.keyId)).toBe(false);

    expect(store.history.redo()).toBe(true);
    expect(reader.triviaOf(pairA.keyId)).toEqual({ leading: '// added' });
    expect(store.history.redo()).toBe(true);
    expect(reader.triviaOf(pairA.keyId)).toEqual({ leading: '// edited' });
  });

  it('duplicates KV entries preserving key leading and value trailing comments', () => {
    const source = [
      '{',
      '  // lead a',
      '  "a": 1 // trail a',
      '}',
    ].join('\n');
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const pairA = findPair(reader, rootId, 'a');
    const tx = buildDuplicateSelectionTransaction(
      store,
      nodeSelection(pairA.valueId),
    );
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    const dup = findPair(store.reader, rootId, 'a_copy');
    expect(store.reader.triviaOf(dup.keyId)?.leading).toBe('// lead a');
    expect(store.reader.triviaOf(dup.valueId)?.trailing).toBe('// trail a');

    const text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// lead a')).toBe(2);
    expect(countOccurrences(text, '// trail a')).toBe(2);
    expectValidJsonc(text);
  });

  it('duplicates table mapping rows preserving key comments', () => {
    const source = '{\n  // row lead\n  "row1": { "x": 1 }\n}\n';
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rowPair = findPair(reader, rootId, 'row1');
    const tx = buildDuplicateTableRowsTransaction(store, rootId, [
      rowPair.valueId,
    ]);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    const dup = findPair(store.reader, rootId, 'row1_2');
    expect(store.reader.triviaOf(dup.keyId)?.leading).toBe('// row lead');
  });

  it('preserves leading and trailing comments across Switch Type without duplicating onto inner children', () => {
    const source = [
      '{',
      '  // lead a',
      '  "v": /* value lead */ 42 // value trail',
      '}',
    ].join('\n');
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const pair = findPair(reader, rootId, 'v');
    expect(reader.triviaOf(pair.valueId)).toEqual({
      leading: '/* value lead */',
      trailing: '// value trail',
    });
    const tx = buildSwitchTypeTransaction(store, [pair.valueId], 'array');
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    const pairAfter = findPair(store.reader, rootId, 'v');
    expect(store.reader.kind(pairAfter.valueId)).toBe(NodeKind.Sequence);
    expect(store.reader.triviaOf(pairAfter.valueId)).toEqual({
      leading: '/* value lead */',
      trailing: '// value trail',
    });
    const inner = Array.from(store.reader.childrenOf(pairAfter.valueId))[0]!;
    expect(store.reader.triviaOf(inner)).toBeUndefined();
    const text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '/* value lead */')).toBe(1);
    expect(countOccurrences(text, '// value trail')).toBe(1);
    expect(countOccurrences(text, '// lead a')).toBe(1);
    expectValidJsonc(text);

    expect(store.history.undo()).toBe(true);
    const restored = findPair(store.reader, rootId, 'v');
    expect(store.reader.kind(restored.valueId)).toBe(NodeKind.Scalar);
    expect(store.reader.triviaOf(restored.valueId)).toEqual({
      leading: '/* value lead */',
      trailing: '// value trail',
    });
  });

  it('keeps comments attached to items across Move Sibling (Alt+Up/Down)', () => {
    const source = [
      '{',
      '  // lead a',
      '  "a": 1, // trail a',
      '  // lead b',
      '  "b": 2 // trail b',
      '}',
    ].join('\n');
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const pairA = findPair(reader, rootId, 'a');
    const tx = buildMoveSiblingTransaction(
      store,
      nodeSelection(pairA.keyId),
      'down',
    );
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    const keys = mappingPairsOf(store.reader, rootId).map((p) => p.key);
    expect(keys).toEqual(['b', 'a']);
    const pairBAfter = findPair(store.reader, rootId, 'b');
    const pairAAfter = findPair(store.reader, rootId, 'a');
    expect(store.reader.triviaOf(pairBAfter.keyId)?.leading).toBe('// lead b');
    expect(store.reader.triviaOf(pairBAfter.valueId)?.trailing).toBe(
      '// trail b',
    );
    expect(store.reader.triviaOf(pairAAfter.keyId)?.leading).toBe('// lead a');
    expect(store.reader.triviaOf(pairAAfter.valueId)?.trailing).toBe(
      '// trail a',
    );
    const text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// lead a')).toBe(1);
    expect(countOccurrences(text, '// trail a')).toBe(1);
    expect(countOccurrences(text, '// lead b')).toBe(1);
    expect(countOccurrences(text, '// trail b')).toBe(1);
    expect(text.indexOf('// lead b')).toBeLessThan(text.indexOf('// lead a'));
    expectValidJsonc(text);
  });

  it('preserves comments in external JSONC paste and plain-text copy', () => {
    const target = parseStore('{ "pad": 1 }').store;
    const jsonc = [
      '{',
      '  // pasted lead',
      '  "a": 1, // pasted trail',
      '  // pasted dangling',
      '}',
    ].join('\n');
    const parsed = parseClipboardInput(target, jsonc);
    expect(parsed).not.toBeNull();
    expect(parsed).toHaveLength(1);
    const subtree = parsed![0]!;
    expect(subtree.trivia?.dangling).toBe('// pasted dangling');
    const keyChild = subtree.children[0]!;
    const valueChild = subtree.children[1]!;
    expect(keyChild.trivia?.leading).toBe('// pasted lead');
    expect(valueChild.trivia?.trailing).toBe('// pasted trail');

    // IR envelope preserves dangling trivia.
    const payload = buildClipboardPayload(
      target.reader,
      nodeSelection(target.reader.rootId),
    );
    expect(payload).not.toBeNull();
    expect(payload!.subtrees[0]!.trivia).toBeUndefined();

    const commented = parseStore('{\n  "a": 1 // copied trail\n  // copied dangle\n}\n');
    const cr = commented.store.reader;
    const copied = buildClipboardPayload(cr, nodeSelection(cr.rootId));
    expect(copied).not.toBeNull();
    expect(copied!.subtrees[0]!.trivia?.dangling).toBe('// copied dangle');
    expect(copied!.jsonText).toContain('// copied trail');
    expect(copied!.jsonText).toContain('// copied dangle');
    expectValidJsonc(copied!.jsonText);

    const pasted = buildPasteTransaction(
      target,
      { type: 'slot', parentId: target.reader.rootId, index: 2 },
      jsonc,
    );
    expect(pasted).not.toBeNull();
    target.dispatch(pasted!);
    const text = decode(patchJsonDocument(target.reader));
    expect(countOccurrences(text, '// pasted lead')).toBe(1);
    expect(countOccurrences(text, '// pasted trail')).toBe(1);
    expect(countOccurrences(text, '// pasted dangling')).toBe(1);
    expectValidJsonc(text);
  });

  it('searches decoded comments with matchKind comment and commentSlot', () => {
    const source = [
      '// header keyword',
      '{',
      '  // leading alpha',
      '  "a": 1, // trailing alpha',
      '  "arr": [',
      '    1',
      '    // dangling alpha',
      '  ]',
      '}',
      '// footer keyword',
      '',
    ].join('\n');
    const { store } = parseStore(source);
    const reader = store.reader;

    const alpha = searchJsonDocument(reader, 'alpha');
    const commentMatches = alpha.filter((m) => m.matchKind === 'comment');
    expect(commentMatches.map((m) => m.commentSlot)).toEqual([
      'leading',
      'trailing',
      'dangling',
    ]);
    expect(commentMatches.map((m) => m.preview)).toEqual([
      'leading alpha',
      'trailing alpha',
      'dangling alpha',
    ]);
    expect(commentMatches.every((m) => m.nodeId !== NONE_ID)).toBe(true);

    const header = searchJsonDocument(reader, 'header');
    expect(header.some((m) => m.matchKind === 'comment')).toBe(true);
    expect(searchJsonDocument(reader, 'HEADER', { caseSensitive: true })).toEqual(
      [],
    );
    const regex = searchJsonDocument(reader, 'alpha$', { regex: true });
    expect(regex.filter((m) => m.matchKind === 'comment')).toHaveLength(3);
    expect(
      searchJsonDocument(reader, 'alpha', { keysOnly: true }).some(
        (m) => m.matchKind === 'comment',
      ),
    ).toBe(false);
    expect(
      searchJsonDocument(reader, 'alpha', {
        keysOnly: true,
        includeComments: true,
      }).filter((m) => m.matchKind === 'comment'),
    ).toHaveLength(3);
    expect(
      searchJsonDocument(reader, 'alpha', { maxResults: 1 }).filter(
        (m) => m.matchKind === 'comment',
      ),
    ).toHaveLength(1);
  });
});

describe('Wave 6A review regressions', () => {
  it('does not duplicate outer comments when clearing added dangling comments via SetTrivia', () => {
    const source = [
      '// root lead',
      '{',
      '  // lead obj',
      '  "obj": {',
      '    "a": 1',
      '  }',
      '}',
      '// root tail',
      '',
    ].join('\n');
    const { store } = parseStore(source);
    const reader = store.reader;
    const rootId = reader.rootId;
    const objId = findPair(reader, rootId, 'obj').valueId;

    const addRoot = buildSetNodeCommentTransaction(
      store,
      rootId,
      'dangling',
      'root todo',
    );
    expect(addRoot).not.toBeNull();
    store.dispatch(addRoot!);
    const addObj = buildSetNodeCommentTransaction(
      store,
      objId,
      'dangling',
      'obj todo',
    );
    expect(addObj).not.toBeNull();
    store.dispatch(addObj!);

    const removeRoot = buildSetNodeCommentTransaction(
      store,
      rootId,
      'dangling',
      '',
    );
    expect(removeRoot).not.toBeNull();
    store.dispatch(removeRoot!);
    const removeObj = buildSetNodeCommentTransaction(
      store,
      objId,
      'dangling',
      '',
    );
    expect(removeObj).not.toBeNull();
    store.dispatch(removeObj!);

    const text = decode(patchJsonDocument(store.reader));
    expect(countOccurrences(text, '// root lead')).toBe(1);
    expect(countOccurrences(text, '// root tail')).toBe(1);
    expect(countOccurrences(text, '// lead obj')).toBe(1);
    expect(countOccurrences(text, '// root todo')).toBe(0);
    expect(countOccurrences(text, '// obj todo')).toBe(0);
    expectValidJsonc(text);
  });

  it('reprints blank-line leading comments without trailing spaces on blank lines', () => {
    const source = [
      '{',
      '  // p1',
      '',
      '  // p2',
      '  "a": 1',
      '}',
      '',
    ].join('\n');
    const { store } = parseStore(source);
    const reader = store.reader;
    const tx = buildSetNodeCommentTransaction(
      store,
      reader.rootId,
      'dangling',
      'tail',
    );
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    const text = decode(patchJsonDocument(store.reader));
    expect(text).toContain('// p1\n\n  // p2');
    expect(text).not.toMatch(/[ \t]+\n/);
    expectValidJsonc(text);
  });

  it('copies URL comments in mapping entries and array nodes without corruption or extra indentation', () => {
    const mappingSource = [
      '{',
      '  "url": "https://example.com", // see https://foo.com',
      '  "next": 2',
      '}',
      '',
    ].join('\n');
    {
      const { store } = parseStore(mappingSource);
      const reader = store.reader;
      const rootId = reader.rootId;
      const urlPair = findPair(reader, rootId, 'url');
      const nextPair = findPair(reader, rootId, 'next');
      const payload = buildClipboardPayload(
        reader,
        nodeSelection(urlPair.keyId, nextPair.keyId),
      );
      expect(payload).not.toBeNull();
      expect(payload!.sourceKind).toBe('mapping-entries');
      expect(payload!.jsonText).toContain(
        '"url": "https://example.com", // see https://foo.com',
      );
      expect(payload!.jsonText).not.toContain('https:,//');
      expect(payload!.jsonText).not.toContain('"url":   "https://');
      expectValidJsonc(payload!.jsonText);
    }

    const arraySource = [
      '[',
      '  {',
      '    "url": "https://example.com", // see https://foo.com',
      '    "next": 2',
      '  },',
      '  {',
      '    "url": "https://two.example.com",',
      '    "next": 3',
      '  }',
      ']',
      '',
    ].join('\n');
    {
      const { store } = parseStore(arraySource);
      const reader = store.reader;
      const objectIds = Array.from(reader.childrenOf(reader.rootId));
      expect(objectIds).toHaveLength(2);
      const payload = buildClipboardPayload(
        reader,
        nodeSelection(...objectIds),
      );
      expect(payload).not.toBeNull();
      expect(payload!.sourceKind).toBe('nodes');
      expect(payload!.jsonText).toContain(
        '"url": "https://example.com", // see https://foo.com',
      );
      expect(payload!.jsonText).not.toContain('https:,//');
      expect(payload!.jsonText).not.toContain('"url":   "https://');
      expectValidJsonc(payload!.jsonText);
    }
  });
});
