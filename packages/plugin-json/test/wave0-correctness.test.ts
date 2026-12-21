import { describe, expect, it, vi } from 'vitest';
import {
  DocReader,
  DocStore,
  ScalarSubKind,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';
import {
  LayoutArena,
  type DescribeParentSlot,
  type NodeDescriber,
} from '@typetree/layout-renderer';
import {
  materializeJsonValue,
  mappingPairsOf,
  readJsonNumberRaw,
  stringifyJsonValueLossless,
} from '../src/contracts.js';
import { parseJsoncWithMeta } from '../src/codec/parser.js';
import { createByteMapper } from '../src/codec/parser.js';
import {
  TABLE_EXTRA_COL,
  buildJsonDataTableMeta,
  buildProjectedTableModel,
  createJsonNodeDescriber,
  createJsonViewStateStore,
} from '../src/lenses/index.js';
import {
  buildClipboardPayload,
  buildJsTransformTransaction,
  dryRunJsTransform,
} from '../src/editing/index.js';
import { JsonSchemaValidator } from '../src/schema/index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function storeFromJson(text: string): DocStore {
  const parsed = parseJsoncWithMeta(encoder.encode(text));
  return DocStore.fromTape(
    parsed.tape,
    parsed.rootId,
    parsed.sourceBytes,
    parsed.keys,
  );
}

function valueIdForKey(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
): NodeId {
  const pair = mappingPairsOf(reader, mappingId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) throw new Error(`Missing key "${key}"`);
  return pair.valueId;
}

function childIds(reader: DocReader, parentId: NodeId): NodeId[] {
  const out: NodeId[] = [];
  for (const child of reader.childrenOf(parentId)) out.push(child);
  return out;
}

function nodeSelection(nodeId: NodeId): SemanticSelection {
  return {
    type: 'nodes',
    anchorId: nodeId,
    focusId: nodeId,
    nodeIds: [nodeId],
  };
}

function referenceUtf8Map(text: string): Uint32Array {
  const map = new Uint32Array(text.length + 1);
  let bytePos = 0;
  let i = 0;
  while (i < text.length) {
    map[i] = bytePos;
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytePos += 1;
      i += 1;
    } else if (code < 0x800) {
      bytePos += 2;
      i += 1;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        map[i + 1] = bytePos;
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
  map[text.length] = bytePos;
  return map;
}

describe('Wave 0 — 64-bit BigInt correctness', () => {
  it('materializes BigInt nodes in every mode and round-trips 9007199254740993 losslessly', () => {
    const store = storeFromJson('{"big":9007199254740993}');
    const reader = store.reader;
    const bigId = valueIdForKey(reader, reader.rootId, 'big');

    expect(materializeJsonValue(reader, bigId)).toBe(9007199254740993n);
    expect(
      materializeJsonValue(reader, bigId, { bigIntMode: 'bigint' }),
    ).toBe(9007199254740993n);
    expect(
      materializeJsonValue(reader, bigId, { bigIntMode: 'string' }),
    ).toBe('9007199254740993');
    expect(
      materializeJsonValue(reader, bigId, { bigIntMode: 'number' }),
    ).toBe(Number('9007199254740993'));

    const rawJsonValue = materializeJsonValue(reader, bigId, {
      bigIntMode: 'raw-json',
    });
    expect(stringifyJsonValueLossless(rawJsonValue)).toBe('9007199254740993');
    expect(stringifyJsonValueLossless(9007199254740993n)).toBe(
      '9007199254740993',
    );
    expect(
      stringifyJsonValueLossless({ a: 9007199254740993n, b: [1] }, 2),
    ).toBe('{\n  "a": 9007199254740993,\n  "b": [\n    1\n  ]\n}');

    const jsonRuntime = JSON as unknown as { rawJSON?: unknown };
    const originalRawJson = jsonRuntime.rawJSON;
    try {
      jsonRuntime.rawJSON = undefined;
      const fallbackRaw = materializeJsonValue(reader, bigId, {
        bigIntMode: 'raw-json',
      });
      expect(stringifyJsonValueLossless({ x: fallbackRaw, y: 2n })).toBe(
        '{"x":9007199254740993,"y":2}',
      );
      expect(stringifyJsonValueLossless(9007199254740993n)).toBe(
        '9007199254740993',
      );
    } finally {
      jsonRuntime.rawJSON = originalRawJson;
    }
  });

  it('passes native bigint to JS Transform and writes exact BigInt output back to scalar and container nodes', () => {
    const store = storeFromJson('{"big":9007199254740993}');
    const reader = store.reader;
    const bigId = valueIdForKey(reader, reader.rootId, 'big');
    const selection = nodeSelection(bigId);

    const preview = dryRunJsTransform(
      reader,
      selection,
      'typeof v === "bigint" ? v + 1n : 0n',
    );
    expect(preview.ok).toBe(true);
    expect(preview.samples[0]?.before).toBe('9007199254740993');
    expect(preview.samples[0]?.after).toBe('9007199254740994');

    const result = buildJsTransformTransaction(
      store,
      selection,
      'typeof v === "bigint" ? v + 1n : 0n',
    );
    expect(result.error).toBeUndefined();
    expect(result.tx).not.toBeNull();
    store.dispatch(result.tx!);
    expect(readJsonNumberRaw(store.reader, bigId)).toBe('9007199254740994');
    expect(store.reader.subKind(bigId)).toBe(ScalarSubKind.BigInt);
    expect(materializeJsonValue(store.reader, bigId)).toBe(9007199254740994n);

    const nestedStore = storeFromJson('{"nested":{"big":9007199254740993}}');
    const nestedReader = nestedStore.reader;
    const nestedId = valueIdForKey(
      nestedReader,
      nestedReader.rootId,
      'nested',
    );
    const nestedResult = buildJsTransformTransaction(
      nestedStore,
      nodeSelection(nestedId),
      '({ big: v.big * 2n })',
    );
    expect(nestedResult.error).toBeUndefined();
    expect(nestedResult.tx).not.toBeNull();
    nestedStore.dispatch(nestedResult.tx!);
    const repairedBig = valueIdForKey(
      nestedStore.reader,
      nestedStore.reader.rootId,
      'nested',
    );
    expect(
      materializeJsonValue(nestedStore.reader, repairedBig),
    ).toEqual({ big: 18014398509481986n });
    expect(
      readJsonNumberRaw(
        nestedStore.reader,
        valueIdForKey(nestedStore.reader, repairedBig, 'big'),
      ),
    ).toBe('18014398509481986');
  });

  it('serializes clipboard JSON/TSV without throwing on BigInt cells', () => {
    const store = storeFromJson('{"big":9007199254740993}');
    const reader = store.reader;
    const payload = buildClipboardPayload(
      reader,
      nodeSelection(reader.rootId),
    );
    expect(payload).not.toBeNull();
    expect(payload!.jsonText).toBe('{\n  "big": 9007199254740993\n}');

    const arrayStore = storeFromJson(
      '[{"big":9007199254740993},{"big":9007199254740992}]',
    );
    const arrayReader = arrayStore.reader;
    const arraysChildren = childIds(arrayReader, arrayReader.rootId);
    const arrayPayload = buildClipboardPayload(
      arrayReader,
      nodeSelection(arrayReader.rootId),
    );
    expect(arrayPayload).not.toBeNull();
    expect(arrayPayload!.jsonText).toContain('9007199254740993');
    expect(arrayPayload!.jsonText).toContain('9007199254740992');
    expect(arrayPayload!.jsonText).not.toContain('"9007199254740993"');
    expect(arrayPayload!.tsv).toBe(
      'big\n9007199254740993\n9007199254740992',
    );

    const cellPayload = buildClipboardPayload(arrayReader, {
      type: 'cells',
      containerId: arrayReader.rootId,
      anchor: { rowId: arraysChildren[0]!, colKey: 'big' },
      focus: { rowId: arraysChildren[0]!, colKey: 'big' },
    });
    expect(cellPayload).not.toBeNull();
    expect(cellPayload!.jsonText).toContain('9007199254740993');
    expect(cellPayload!.jsonText).not.toContain('"9007199254740993"');
  });

  it('keeps exact 64-bit values in projected tables and container search', () => {
    const store = storeFromJson(
      '[{"id":9007199254740993,"meta":{"ref":9007199254740993}},{"id":9007199254740992,"meta":{"ref":9007199254740992}}]',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIds(reader, rootId);

    const allRows = buildProjectedTableModel(reader, rootId);
    expect(allRows.getCellText(rows[0]!, 'id')).toBe('9007199254740993');
    expect(allRows.getCellText(rows[1]!, 'id')).toBe('9007199254740992');
    expect(
      materializeJsonValue(reader, allRows.getCellNodeId(rows[0]!, 'id')!),
    ).toBe(9007199254740993n);

    const filtered = buildProjectedTableModel(reader, rootId, {
      filter: { query: '9007199254740993' },
    });
    expect(filtered.totalRows).toBe(1);
    expect(filtered.rowIds).toEqual([rows[0]!]);
  });

  it('validates BigInt number types while enforcing exact const, enum and uniqueItems', () => {
    const validator = new JsonSchemaValidator();
    const store = storeFromJson('9007199254740993');
    const reader = store.reader;
    const nId = reader.rootId;
    expect(nId).toBeDefined();

    expect(validator.validateDocument(reader, { type: 'integer' })).toEqual([]);

    const constIssues = validator.validateDocument(reader, {
      const: 9007199254740992,
    });
    expect(constIssues.map((issue) => issue.code)).toContain('const');
    expect(constIssues.find((issue) => issue.code === 'const')?.nodeId).toBe(
      nId,
    );

    const enumIssues = validator.validateDocument(reader, {
      enum: [9007199254740992],
    });
    expect(enumIssues.map((issue) => issue.code)).toContain('enum');
    expect(enumIssues.find((issue) => issue.code === 'enum')?.nodeId).toBe(nId);

    const nestedStore = storeFromJson('{"obj":{"n":9007199254740993}}');
    const nestedIssues = validator.validateDocument(nestedStore.reader, {
      type: 'object',
      properties: {
        obj: {
          type: 'object',
          properties: { n: { const: 9007199254740992 } },
        },
      },
    });
    expect(nestedIssues.map((issue) => issue.code)).toContain('const');

    const matchingStore = storeFromJson('9007199254740992');
    expect(
      validator.validateDocument(matchingStore.reader, {
        const: 9007199254740992,
      }),
    ).toEqual([]);

    const matchingEnumStore = storeFromJson('9007199254740992');
    expect(
      validator.validateDocument(matchingEnumStore.reader, {
        enum: [9007199254740992, 9007199254740994],
      }),
    ).toEqual([]);

    const distinctStore = storeFromJson('[9007199254740992,9007199254740993]');
    expect(
      validator.validateDocument(distinctStore.reader, {
        type: 'array',
        uniqueItems: true,
      }),
    ).toEqual([]);

    const duplicateStore = storeFromJson('[9007199254740993,9007199254740993]');
    const duplicateIssues = validator.validateDocument(duplicateStore.reader, {
      type: 'array',
      uniqueItems: true,
    });
    expect(duplicateIssues.map((issue) => issue.code)).toContain('uniqueItems');
  });
});

describe('Wave 0 — sparse UTF-8 byte mapper', () => {
  it('matches the dense reference map at every UTF-16 index for CJK, emoji and lone surrogates', () => {
    const cases = [
      '{"café":"你好😀","cat":"🐱🐶","cjk":"漢字テスト"}',
      'a'.repeat(127) + '😀' + '中文'.repeat(40) + '😃'.repeat(30),
      'x'.repeat(255) + '🚀' + 'é'.repeat(70) + '漢'.repeat(20),
      'y'.repeat(127) + '\ud83d' + 'z' + '中'.repeat(20) + '\ude00',
      '\ude00'.repeat(130),
      '😀'.repeat(65) + 'a'.repeat(63) + '😀' + '界'.repeat(10),
    ];
    for (const text of cases) {
      const bytes = encoder.encode(text);
      const toByte = createByteMapper(text, bytes);
      const reference = referenceUtf8Map(text);
      expect(reference[text.length]).toBe(bytes.byteLength);
      for (let i = 0; i <= text.length; i++) {
        expect(toByte(i), `length=${text.length} index=${i}`).toBe(
          reference[i],
        );
      }
    }
  });

  it('preserves exact node byte spans for CJK and emoji JSON', () => {
    const json = '{"k":"你好😀","arr":["漢字","🐱"]}';
    const bytes = encoder.encode(json);
    const parsed = parseJsoncWithMeta(bytes);
    const reader = new DocReader({
      tape: parsed.tape,
      rootId: parsed.rootId,
      sourceBytes: bytes,
      keys: parsed.keys,
    });
    const kId = valueIdForKey(reader, reader.rootId, 'k');
    expect(
      decoder.decode(
        bytes.subarray(reader.spanStart(kId), reader.spanEnd(kId)),
      ),
    ).toBe('"你好😀"');
    const arrId = valueIdForKey(reader, reader.rootId, 'arr');
    const kids = childIds(reader, arrId);
    expect(
      decoder.decode(
        bytes.subarray(reader.spanStart(kids[0]!), reader.spanEnd(kids[0]!)),
      ),
    ).toBe('"漢字"');
  });
});

describe('Wave 0 — O(1) sticky titles and collapsed tables', () => {
  it('resolves sticky titles directly from parentSlot without parent traversal', () => {
    const store = storeFromJson(
      '{"nested":{"a":1,"b":2},"arr":[[{"a":1},{"a":2}],[{"b":1},{"b":2}]]}',
    );
    const reader = store.reader;
    const nestedId = valueIdForKey(reader, reader.rootId, 'nested');
    const arrId = valueIdForKey(reader, reader.rootId, 'arr');
    const innerRowId = childIds(reader, arrId)[1]!;
    const describe = createJsonNodeDescriber();

    const parentSpy = vi.spyOn(reader, 'parent');
    const nestedDesc = describe(reader, nestedId, undefined, {
      kind: 'mapping-value',
      key: 'nested',
    });
    expect(nestedDesc.stickyTitle).toBe('nested');
    expect(parentSpy).not.toHaveBeenCalled();

    const rowDesc = describe(reader, innerRowId, undefined, {
      kind: 'sequence-item',
      index: 1,
    });
    expect(rowDesc.stickyTitle).toBe('[1]');
    expect(parentSpy).not.toHaveBeenCalled();

    // Fallback still works when no parentSlot is supplied.
    expect(describe(reader, nestedId).stickyTitle).toBe('nested');
  });

  it('passes mapping-value and sequence-item parent slots from LayoutArena', () => {
    const store = storeFromJson(
      '{"nested":{"a":1,"b":2},"arr":[[1,2],[3,4]]}',
    );
    const reader = store.reader;
    const nestedId = valueIdForKey(reader, reader.rootId, 'nested');
    const arrId = valueIdForKey(reader, reader.rootId, 'arr');
    const innerRows = childIds(reader, arrId);
    const seen = new Map<NodeId, DescribeParentSlot | undefined>();
    const base = createJsonNodeDescriber();
    const describer: NodeDescriber = (r, nodeId, docStore, parentSlot) => {
      seen.set(nodeId, parentSlot);
      return base(r, nodeId, docStore, parentSlot);
    };
    const arena = new LayoutArena();
    arena.compute(reader, describer, { store });

    expect(seen.get(nestedId)).toEqual({
      kind: 'mapping-value',
      key: 'nested',
    });
    expect(seen.get(innerRows[0]!)).toEqual({
      kind: 'sequence-item',
      index: 0,
    });
    expect(seen.get(innerRows[1]!)).toEqual({
      kind: 'sequence-item',
      index: 1,
    });
    expect(arena.getBox(nestedId)?.descriptor.stickyTitle).toBe('nested');
    expect(arena.getBox(innerRows[1]!)?.descriptor.stickyTitle).toBe('[1]');
  });

  it('computes collapsed table summary/preview without full table projection', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      id: i,
      name: `row-${i}`,
    }));
    const store = storeFromJson(JSON.stringify(rows));
    const reader = store.reader;
    const rootId = reader.rootId;
    const limitedReader = new Proxy(reader, {
      get(target, prop, receiver) {
        if (prop === 'childrenOf') {
          return (nodeId: NodeId) => {
            if (nodeId !== rootId) return target.childrenOf(nodeId);
            return (function* () {
              let count = 0;
              for (const child of target.childrenOf(nodeId)) {
                count += 1;
                if (count > 8) {
                  throw new Error('unexpected full table projection');
                }
                yield child;
              }
            })();
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const viewState = createJsonViewStateStore();
    viewState.setCollapsed(rootId, true);
    const collapsed = createJsonNodeDescriber({ viewState })(
      limitedReader,
      rootId,
    );
    expect(collapsed).toMatchObject({
      container: 'data-table',
      collapsed: true,
      collapsedSummary: '⊞ 1000 rows · 2 cols',
      collapsedPreview: 'id, name',
    });
    expect(collapsed.tableMeta).toBeUndefined();
  });

  it('marks no-extra tables with hasExtraData=false and avoids getExtraCount during layout', () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({
      id: i,
      name: `row-${i}`,
    }));
    const store = storeFromJson(JSON.stringify(rows));
    const reader = store.reader;
    const rootId = reader.rootId;
    const meta = buildJsonDataTableMeta(reader, rootId);
    expect(meta.hasExtraData).toBe(false);
    expect(meta.columns.some((col) => col.key === TABLE_EXTRA_COL)).toBe(false);

    const calls = vi.fn(() => 0);
    const spyMeta = { ...meta, getExtraCount: calls };
    const arena = new LayoutArena();
    const descriptors = new Map<NodeId, ReturnType<NodeDescriber>>();
    descriptors.set(rootId, {
      nodeId: rootId,
      surface: 'none',
      decor: 'hint-bar',
      hue: 'cyan',
      container: 'data-table',
      tableMeta: spyMeta,
    });
    arena.compute(
      reader,
      (_r, nodeId) => {
        const descriptor = descriptors.get(nodeId);
        if (descriptor === undefined) {
          throw new Error(`Missing descriptor ${nodeId}`);
        }
        return descriptor;
      },
      { store },
    );
    expect(calls).not.toHaveBeenCalled();
  });
});
