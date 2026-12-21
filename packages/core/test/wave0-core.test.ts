import { describe, expect, it } from 'vitest';
import {
  DocReader,
  DocStore,
  FacetRegistry,
  FLAG_AUX_RAW,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  PagedSlotMap,
  ScalarSubKind,
  TapeBuilder,
  defineFacet,
  defineGlobalFacet,
  type NodeId,
} from '@typetree/core';

describe('Wave 0: GlobalFacet', () => {
  it('defines global facets on the shared id allocator and stores only bucket 0', () => {
    const facet = defineGlobalFacet<string>('wave0-global');
    const sameName = defineFacet<string>('wave0-global');
    expect(facet.global).toBe(true);
    expect(sameName.id).toBe(facet.id);

    const registry = new FacetRegistry();
    registry.register(facet, 'base', { prec: 0 });
    registry.register(facet, 'override', { prec: 1 });

    expect(registry.queryGlobal(facet)).toEqual(['override', 'base']);
    expect(registry.query(facet)).toEqual(['override', 'base']);
    expect(registry.firstGlobal(facet)).toBe('override');
    expect(registry.first(facet)).toBe('override');
    const byKind = registry.byKind(facet);
    expect(byKind[0]).toEqual(['override', 'base']);
    expect(byKind[1]).toEqual([]);
    expect(byKind[15]).toEqual([]);
  });

  it('keeps regular facet query(facet, kind) behavior intact', () => {
    const facet = defineFacet<string>('wave0-regular');
    const registry = new FacetRegistry();
    registry.register(facet, 'all');
    registry.register(facet, 'scalar', { kinds: [NodeKind.Scalar] });
    expect(registry.query(facet, NodeKind.Scalar)).toEqual(['all', 'scalar']);
    expect(registry.query(facet, NodeKind.Mapping)).toEqual(['all']);
    expect(registry.first(facet, NodeKind.Scalar)).toBe('all');
  });
});

describe('Wave 0: Transferable auxBytes pool', () => {
  it('stores varint-prefixed aux bytes/strings starting at offset 0', () => {
    const builder = new TapeBuilder(8);
    const rootId = builder.addContainer(NodeKind.Sequence, 0, 0);
    const offset0 = builder.appendAuxString('hello');
    expect(offset0).toBe(0);
    const offset1 = builder.appendAuxString('😀é');
    expect(offset1).toBeGreaterThan(0);
    const big = new Uint8Array(200).fill(7);
    const offset2 = builder.appendAuxBytes(big);
    expect(offset2).toBeGreaterThan(offset1);

    const aux0 = builder.addScalar(
      ScalarSubKind.String,
      0,
      0,
      0,
      0,
      offset0,
    );
    const aux1 = builder.addScalar(
      ScalarSubKind.String,
      0,
      0,
      0,
      0,
      offset1,
    );
    const aux2 = builder.addScalar(
      ScalarSubKind.Custom,
      0,
      0,
      0,
      0,
      offset2,
    );
    const plain = builder.addScalar(ScalarSubKind.String, 0, 0);
    const key = builder.addKey(42, 0, 0);
    builder.appendChild(rootId, aux0);
    builder.appendChild(rootId, aux1);
    builder.appendChild(rootId, aux2);
    builder.appendChild(rootId, plain);
    builder.appendChild(rootId, key);

    const finished = builder.finish(rootId);
    expect(finished.auxBytes).toBeInstanceOf(Uint8Array);
    expect(finished.auxBytes!.byteLength).toBe(
      1 + 5 + 1 + 6 + 2 + 200,
    );

    const reader = new DocReader({
      tape: finished.tape,
      rootId,
      auxBytes: finished.auxBytes,
    });
    expect(reader.auxBytes).toBe(finished.auxBytes);
    expect(reader.auxIndex(aux0)).toBe(0);
    expect(reader.auxIndex(aux1)).toBe(offset1);
    expect(reader.auxIndex(plain)).toBe(NONE_ID);
    expect(reader.auxIndex(key)).toBe(NONE_ID);
    expect(reader.auxIndex(NONE_ID)).toBe(NONE_ID);
    expect(reader.auxText(aux0)).toBe('hello');
    expect(reader.auxText(aux1)).toBe('😀é');
    expect(reader.auxText(plain)).toBeUndefined();
    expect(reader.auxText(key)).toBeUndefined();
    expect(reader.auxBytesSlice(aux2)).toEqual(big);
  });

  it('uses FLAG_AUX_RAW auxText for rawText while retaining non-zero source spans', () => {
    const sourceBytes = new TextEncoder().encode('raw-source-token');
    const builder = new TapeBuilder(8);
    const auxOffset = builder.appendAuxString('"canonical-aux-value"');
    const auxId = builder.addScalar(
      ScalarSubKind.String,
      5,
      12,
      FLAG_AUX_RAW,
      0,
      auxOffset,
    );
    const plainId = builder.addScalar(ScalarSubKind.String, 0, 3);
    const finished = builder.finish(auxId);
    const reader = new DocReader({
      tape: finished.tape,
      rootId: auxId,
      sourceBytes,
      auxBytes: finished.auxBytes,
    });

    expect(reader.spanStart(auxId)).toBe(5);
    expect(reader.spanEnd(auxId)).toBe(12);
    expect((reader.flags(auxId) & FLAG_AUX_RAW) !== 0).toBe(true);
    expect(reader.rawText(auxId)).toBe('"canonical-aux-value"');
    expect(reader.auxText(auxId)).toBe('"canonical-aux-value"');
    expect((reader.flags(plainId) & FLAG_AUX_RAW) !== 0).toBe(false);
    expect(reader.rawText(plainId)).toBe('raw');
  });

  it('omits auxBytes when no aux pool was written', () => {
    const builder = new TapeBuilder(4);
    const rootId = builder.addScalar(ScalarSubKind.String, 0, 0);
    const finished = builder.finish(rootId);
    expect(finished.auxBytes).toBeUndefined();
    expect('auxBytes' in finished).toBe(false);
  });
});

describe('Wave 0: previewText and bounded text cache', () => {
  it('backs off UTF-8 continuation bytes at preview boundaries', () => {
    const text = 'é€😀a';
    const sourceBytes = new TextEncoder().encode(text);
    const builder = new TapeBuilder(4);
    const rootId = builder.addScalar(
      ScalarSubKind.String,
      0,
      sourceBytes.length,
    );
    const finished = builder.finish(rootId);
    const reader = new DocReader({
      tape: finished.tape,
      rootId,
      sourceBytes,
    });

    expect(reader.previewText(rootId, 0)).toBe('');
    expect(reader.previewText(rootId, 1)).toBe('');
    expect(reader.previewText(rootId, 2)).toBe('é');
    expect(reader.previewText(rootId, 3)).toBe('é');
    expect(reader.previewText(rootId, 4)).toBe('é');
    expect(reader.previewText(rootId, 5)).toBe('é€');
    expect(reader.previewText(rootId, 6)).toBe('é€');
    expect(reader.previewText(rootId, 7)).toBe('é€');
    expect(reader.previewText(rootId, 8)).toBe('é€');
    expect(reader.previewText(rootId, 9)).toBe('é€😀');
    expect(reader.previewText(rootId, 10)).toBe(text);
    expect(reader.previewText(rootId)).toBe(text);
    expect((reader as unknown as { _textCache: Map<NodeId, string> })._textCache.size).toBe(0);

    // Raw overrides and aux strings also go through previewText.
    const builder2 = new TapeBuilder(4);
    const offset = builder2.appendAuxString('aux-😀-value');
    const auxId = builder2.addScalar(
      ScalarSubKind.String,
      0,
      0,
      0,
      0,
      offset,
    );
    const finished2 = builder2.finish(auxId);
    const reader2 = new DocReader({
      tape: finished2.tape,
      rootId: auxId,
      auxBytes: finished2.auxBytes,
    });
    expect(reader2.previewText(auxId, 4)).toBe('aux-');
  });

  it('enforces the text cache char budget, long-entry rule, and accounting', () => {
    const builder = new TapeBuilder(5002);
    const rootId = builder.addContainer(NodeKind.Sequence, 0, 0);
    const chunk = 'x'.repeat(1000);
    const sourceBytes = new TextEncoder().encode(chunk + 'y'.repeat(70000));
    const ids: NodeId[] = [];
    for (let i = 0; i < 5000; i++) {
      const id = builder.addScalar(ScalarSubKind.String, 0, 1000);
      builder.appendChild(rootId, id);
      ids.push(id);
    }
    const hugeId = builder.addScalar(ScalarSubKind.String, 1000, 71000);
    builder.appendChild(rootId, hugeId);
    const finished = builder.finish(rootId);
    const reader = new DocReader({
      tape: finished.tape,
      rootId,
      sourceBytes,
    });
    const internals = reader as unknown as {
      _textCache: Map<NodeId, string>;
      _textCacheChars: number;
    };

    for (const id of ids) expect(reader.rawText(id).length).toBe(1000);
    expect(internals._textCache.size).toBeLessThanOrEqual(16384);
    expect(internals._textCacheChars).toBeLessThanOrEqual(4 * 1024 * 1024);
    let summed = 0;
    for (const value of internals._textCache.values()) summed += value.length;
    expect(internals._textCacheChars).toBe(summed);

    expect(reader.rawText(hugeId).length).toBe(70000);
    expect(internals._textCache.has(hugeId)).toBe(false);
    expect(internals._textCacheChars).toBe(summed);

    reader.invalidateTextCache(ids[0]!);
    summed = 0;
    for (const value of internals._textCache.values()) summed += value.length;
    expect(internals._textCacheChars).toBe(summed);

    reader.clearTextCache();
    expect(internals._textCache.size).toBe(0);
    expect(internals._textCacheChars).toBe(0);
  });
});

describe('Wave 0: compaction cache invalidation and aux/source replacement', () => {
  it('clears text cache and replaces source/aux bytes on applyCompaction', () => {
    const sourceBytes = new TextEncoder().encode('old');
    const builder = new TapeBuilder(4);
    const offset = builder.appendAuxString('aux-old');
    const rootId = builder.addScalar(
      ScalarSubKind.String,
      0,
      3,
      0,
      0,
      offset,
    );
    const finished = builder.finish(rootId);
    const store = new DocStore({
      tape: finished.tape,
      rootId,
      sourceBytes,
      auxBytes: finished.auxBytes,
    });
    expect(store.reader.rawText(rootId)).toBe('old');
    expect(store.reader.auxText(rootId)).toBe('aux-old');
    const internals = store.reader as unknown as {
      _textCache: Map<NodeId, string>;
      _textCacheChars: number;
    };
    expect(internals._textCache.size).toBe(1);

    const newBuilder = new TapeBuilder(4);
    const newOffset = newBuilder.appendAuxString('aux-new');
    const newRoot = newBuilder.addScalar(
      ScalarSubKind.String,
      0,
      3,
      0,
      0,
      newOffset,
    );
    const newFinished = newBuilder.finish(newRoot);
    const newSource = new TextEncoder().encode('new');
    const idToSlot = new PagedSlotMap();
    idToSlot.set(newRoot, newRoot);

    store.applyCompaction(
      store.rev,
      newFinished.tape,
      idToSlot,
      newSource,
      newFinished.auxBytes,
    );
    expect(internals._textCache.size).toBe(0);
    expect(internals._textCacheChars).toBe(0);
    expect(store.reader.sourceBytes).toBe(newSource);
    expect(store.reader.rawText(newRoot)).toBe('new');
    expect(store.reader.auxBytes).toBe(newFinished.auxBytes);
    expect(store.reader.auxText(newRoot)).toBe('aux-new');
  });
});

describe('Wave 0: ReplaceRoot step with undo/redo', () => {
  it('atomically replaces root kind/raw/children and restores them across undo/redo', () => {
    const sourceBytes = new TextEncoder().encode('"a""b"');
    const keys = new KeyInternTable();
    const builder = new TapeBuilder(8);
    const rootId = builder.addContainer(NodeKind.Sequence, 0, 6);
    const oldA = builder.addScalar(ScalarSubKind.String, 0, 3);
    const oldB = builder.addScalar(ScalarSubKind.String, 3, 6);
    builder.appendChild(rootId, oldA);
    builder.appendChild(rootId, oldB);
    const finished = builder.finish(rootId);
    const store = new DocStore({
      tape: finished.tape,
      rootId,
      sourceBytes,
      keys,
    });
    expect(store.reader.kind(rootId)).toBe(NodeKind.Sequence);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(store.reader.rawText(oldA)).toBe('"a"');
    expect(store.reader.rawText(oldB)).toBe('"b"');

    store.dispatch({
      label: 'replace root',
      steps: [
        {
          type: 'ReplaceRoot',
          newKind: NodeKind.Mapping,
          newSubKind: 0,
          insertChildren: [
            {
              kind: NodeKind.Scalar,
              subKind: ScalarSubKind.String,
              raw: '"k"',
              key: 'k',
            },
            {
              kind: NodeKind.Scalar,
              subKind: ScalarSubKind.String,
              raw: '123',
            },
          ],
        },
      ],
    });

    expect(store.reader.kind(rootId)).toBe(NodeKind.Mapping);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(store.reader.exists(oldA)).toBe(false);
    expect(store.reader.exists(oldB)).toBe(false);
    const keyNode = store.reader.childAt(rootId, 0);
    const valueNode = store.reader.childAt(rootId, 1);
    expect(store.reader.rawText(keyNode)).toBe('"k"');
    expect(store.reader.keyOf(keyNode)).toBe('k');
    expect(store.reader.rawText(valueNode)).toBe('123');

    expect(store.history.undo()).toBe(true);
    expect(store.reader.kind(rootId)).toBe(NodeKind.Sequence);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(store.reader.childAt(rootId, 0)).toBe(oldA);
    expect(store.reader.childAt(rootId, 1)).toBe(oldB);
    expect(store.reader.exists(oldA)).toBe(true);
    expect(store.reader.exists(oldB)).toBe(true);
    expect(store.reader.rawText(oldA)).toBe('"a"');
    expect(store.reader.rawText(oldB)).toBe('"b"');
    expect(store.reader.exists(keyNode)).toBe(false);
    expect(store.reader.exists(valueNode)).toBe(false);

    expect(store.history.redo()).toBe(true);
    expect(store.reader.kind(rootId)).toBe(NodeKind.Mapping);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(store.reader.exists(oldA)).toBe(false);
    const redoKey = store.reader.childAt(rootId, 0);
    const redoValue = store.reader.childAt(rootId, 1);
    expect(store.reader.rawText(redoKey)).toBe('"k"');
    expect(store.reader.keyOf(redoKey)).toBe('k');
    expect(store.reader.rawText(redoValue)).toBe('123');

    // Replacing root with a scalar raw and no children, then undoing.
    store.dispatch({
      label: 'replace root scalar',
      steps: [
        {
          type: 'ReplaceRoot',
          newKind: NodeKind.Scalar,
          newSubKind: ScalarSubKind.Number,
          newRaw: '42',
        },
      ],
    });
    expect(store.reader.kind(rootId)).toBe(NodeKind.Scalar);
    expect(store.reader.subKind(rootId)).toBe(ScalarSubKind.Number);
    expect(store.reader.rawText(rootId)).toBe('42');
    expect(store.reader.childCount(rootId)).toBe(0);

    expect(store.history.undo()).toBe(true);
    expect(store.reader.kind(rootId)).toBe(NodeKind.Mapping);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(store.reader.rawText(store.reader.childAt(rootId, 1))).toBe('123');
  });
});
