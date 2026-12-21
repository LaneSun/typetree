import { describe, expect, it, vi } from 'vitest';
import { Context } from '@typetree/kernel';
import {
  DocReader,
  DocStore,
  FacetRegistry,
  FLAG_AUX_RAW,
  FLAG_HAS_ERROR,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  Prec,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
  type ScalarSubKind as ScalarSubKindType,
} from '@typetree/core';
import type {
  NodeDescriber,
  PrimitiveDescriptor,
} from '@typetree/layout-renderer';
import { LensFacet, type LensPlugin } from '@typetree/plugin-sdk';
import {
  STRUCTURAL_VIEW_KEY_COLLAPSED,
  STRUCTURAL_VIEW_KEY_LENS_MODE,
  STRUCTURAL_VIEW_KEY_MATRIX_COLS,
  STRUCTURAL_VIEW_KEY_TABLE_CONFIG,
  StructuralViewStateKey,
  buildBreadcrumbSiblings,
  buildBreadcrumbTrail,
  buildDocumentOutline,
  childIdsOf,
  computeJsonPointer,
  computeNodePath,
  createFacetAwareDescriber,
  createStructuralViewStateStore,
  formatStructuralPreview,
  isContainerNode,
  isErrorNode,
  isMappingNode,
  isScalarNode,
  isSequenceNode,
  mappingPairsOf,
  readKeyText,
  readScalarText,
  resolveStructuralHue,
} from '../src/index.js';

const encoder = new TextEncoder();

interface SourceFixture {
  readonly store: DocStore;
  readonly reader: DocReader;
  readonly ids: {
    readonly rootId: NodeId;
    readonly nameKeyId: NodeId;
    readonly nameId: NodeId;
    readonly servicesKeyId: NodeId;
    readonly servicesId: NodeId;
    readonly row0Id: NodeId;
    readonly row0IdKeyId: NodeId;
    readonly row0IdValueId: NodeId;
    readonly tagsKeyId: NodeId;
    readonly tagsId: NodeId;
    readonly tagAId: NodeId;
    readonly tagBId: NodeId;
    readonly row1Id: NodeId;
    readonly row1IdValueId: NodeId;
    readonly activeKeyId: NodeId;
    readonly activeId: NodeId;
    readonly ratioId: NodeId;
    readonly metaId: NodeId;
    readonly noteId: NodeId;
    readonly badId: NodeId;
  };
}

function createSourceFixture(): SourceFixture {
  const source =
    '{"name":"ada","services":[{"id":1,"tags":["a","b"]},{"id":2}],"active":true,"ratio":1.5,"meta":null,"note":"","bad":!!!}';
  const sourceBytes = encoder.encode(source);
  const builder = new TapeBuilder(32);
  const keys = new KeyInternTable();
  let cursor = 0;

  const take = (token: string): readonly [start: number, end: number] => {
    const start = source.indexOf(token, cursor);
    if (start < 0) {
      throw new Error(`Token not found after ${cursor}: ${token}`);
    }
    const end = start + token.length;
    cursor = end;
    return [start, end] as const;
  };

  const openRoot = take('{');
  const rootId = builder.addContainer(
    NodeKind.Mapping,
    openRoot[0],
    openRoot[1],
  );

  const nameKeySpan = take('"name"');
  const nameKeyId = builder.addKey(
    keys.intern('name'),
    nameKeySpan[0],
    nameKeySpan[1],
  );
  const nameSpan = take('"ada"');
  const nameId = builder.addScalar(
    ScalarSubKind.String,
    nameSpan[0],
    nameSpan[1],
  );
  builder.appendChild(rootId, nameKeyId);
  builder.appendChild(rootId, nameId);

  const servicesKeySpan = take('"services"');
  const servicesKeyId = builder.addKey(
    keys.intern('services'),
    servicesKeySpan[0],
    servicesKeySpan[1],
  );
  const openServices = take('[');
  const servicesId = builder.addContainer(
    NodeKind.Sequence,
    openServices[0],
    openServices[1],
  );
  builder.appendChild(rootId, servicesKeyId);
  builder.appendChild(rootId, servicesId);

  const openRow0 = take('{');
  const row0Id = builder.addContainer(
    NodeKind.Mapping,
    openRow0[0],
    openRow0[1],
  );
  builder.appendChild(servicesId, row0Id);

  const row0IdKeySpan = take('"id"');
  const row0IdKeyId = builder.addKey(
    keys.intern('id'),
    row0IdKeySpan[0],
    row0IdKeySpan[1],
  );
  const row0IdValueSpan = take('1');
  const row0IdValueId = builder.addScalar(
    ScalarSubKind.Number,
    row0IdValueSpan[0],
    row0IdValueSpan[1],
  );
  builder.appendChild(row0Id, row0IdKeyId);
  builder.appendChild(row0Id, row0IdValueId);

  const tagsKeySpan = take('"tags"');
  const tagsKeyId = builder.addKey(
    keys.intern('tags'),
    tagsKeySpan[0],
    tagsKeySpan[1],
  );
  const openTags = take('[');
  const tagsId = builder.addContainer(
    NodeKind.Sequence,
    openTags[0],
    openTags[1],
  );
  builder.appendChild(row0Id, tagsKeyId);
  builder.appendChild(row0Id, tagsId);

  const tagASpan = take('"a"');
  const tagAId = builder.addScalar(
    ScalarSubKind.String,
    tagASpan[0],
    tagASpan[1],
  );
  const tagBSpan = take('"b"');
  const tagBId = builder.addScalar(
    ScalarSubKind.String,
    tagBSpan[0],
    tagBSpan[1],
  );
  builder.appendChild(tagsId, tagAId);
  builder.appendChild(tagsId, tagBId);
  const closeTags = take(']');
  builder.setSpan(tagsId, openTags[0], closeTags[1]);

  const closeRow0 = take('}');
  builder.setSpan(row0Id, openRow0[0], closeRow0[1]);

  const openRow1 = take('{');
  const row1Id = builder.addContainer(
    NodeKind.Mapping,
    openRow1[0],
    openRow1[1],
  );
  builder.appendChild(servicesId, row1Id);
  const row1KeySpan = take('"id"');
  const row1KeyId = builder.addKey(
    keys.intern('id'),
    row1KeySpan[0],
    row1KeySpan[1],
  );
  const row1ValueSpan = take('2');
  const row1IdValueId = builder.addScalar(
    ScalarSubKind.Number,
    row1ValueSpan[0],
    row1ValueSpan[1],
  );
  builder.appendChild(row1Id, row1KeyId);
  builder.appendChild(row1Id, row1IdValueId);
  const closeRow1 = take('}');
  builder.setSpan(row1Id, openRow1[0], closeRow1[1]);

  const closeServices = take(']');
  builder.setSpan(servicesId, openServices[0], closeServices[1]);

  const activeKeySpan = take('"active"');
  const activeKeyId = builder.addKey(
    keys.intern('active'),
    activeKeySpan[0],
    activeKeySpan[1],
  );
  const activeSpan = take('true');
  const activeId = builder.addScalar(
    ScalarSubKind.BoolTrue,
    activeSpan[0],
    activeSpan[1],
  );
  builder.appendChild(rootId, activeKeyId);
  builder.appendChild(rootId, activeId);

  const ratioKeySpan = take('"ratio"');
  const ratioKeyId = builder.addKey(
    keys.intern('ratio'),
    ratioKeySpan[0],
    ratioKeySpan[1],
  );
  const ratioSpan = take('1.5');
  const ratioId = builder.addScalar(
    ScalarSubKind.Number,
    ratioSpan[0],
    ratioSpan[1],
  );
  builder.appendChild(rootId, ratioKeyId);
  builder.appendChild(rootId, ratioId);

  const metaKeySpan = take('"meta"');
  const metaKeyId = builder.addKey(
    keys.intern('meta'),
    metaKeySpan[0],
    metaKeySpan[1],
  );
  const metaSpan = take('null');
  const metaId = builder.addScalar(
    ScalarSubKind.Null,
    metaSpan[0],
    metaSpan[1],
  );
  builder.appendChild(rootId, metaKeyId);
  builder.appendChild(rootId, metaId);

  const noteKeySpan = take('"note"');
  const noteKeyId = builder.addKey(
    keys.intern('note'),
    noteKeySpan[0],
    noteKeySpan[1],
  );
  const noteSpan = take('""');
  const noteId = builder.addScalar(
    ScalarSubKind.String,
    noteSpan[0],
    noteSpan[1],
  );
  builder.appendChild(rootId, noteKeyId);
  builder.appendChild(rootId, noteId);

  const badKeySpan = take('"bad"');
  const badKeyId = builder.addKey(
    keys.intern('bad'),
    badKeySpan[0],
    badKeySpan[1],
  );
  const badSpan = take('!!!');
  const badId = builder.allocNode(
    NodeKind.Error,
    0,
    FLAG_HAS_ERROR,
    0,
    badSpan[0],
    badSpan[1],
  );
  builder.appendChild(rootId, badKeyId);
  builder.appendChild(rootId, badId);

  const closeRoot = take('}');
  builder.setSpan(rootId, openRoot[0], closeRoot[1]);

  const finished = builder.finish(rootId);
  const store = new DocStore({
    tape: finished.tape,
    rootId: finished.rootId,
    sourceBytes,
    keys,
  });
  return {
    store,
    reader: store.reader,
    ids: {
      rootId,
      nameKeyId,
      nameId,
      servicesKeyId,
      servicesId,
      row0Id,
      row0IdKeyId,
      row0IdValueId,
      tagsKeyId,
      tagsId,
      tagAId,
      tagBId,
      row1Id,
      row1IdValueId,
      activeKeyId,
      activeId,
      ratioId,
      metaId,
      noteId,
      badId,
    },
  };
}

interface RawKeyFixture {
  readonly reader: DocReader;
  readonly valueId: NodeId;
  readonly keyId: NodeId;
}

function createRawKeyFixture(): RawKeyFixture {
  const source = '{"x y":7,"a/b~c":8}';
  const sourceBytes = encoder.encode(source);
  const builder = new TapeBuilder(8);
  const rootId = builder.addContainer(NodeKind.Mapping, 0, source.length);

  // Deliberately pass NONE_ID as the interned key id so rawText is used.
  const key1 = source.indexOf('"x y"');
  const key1Id = builder.addKey(NONE_ID, key1, key1 + 5);
  const value1Start = source.indexOf('7');
  const valueId = builder.addScalar(
    ScalarSubKind.Number,
    value1Start,
    value1Start + 1,
  );
  builder.appendChild(rootId, key1Id);
  builder.appendChild(rootId, valueId);

  const key2 = source.indexOf('"a/b~c"');
  const key2Id = builder.addKey(NONE_ID, key2, key2 + 7);
  const value2Start = source.indexOf('8');
  const value2Id = builder.addScalar(
    ScalarSubKind.Number,
    value2Start,
    value2Start + 1,
  );
  builder.appendChild(rootId, key2Id);
  builder.appendChild(rootId, value2Id);

  const finished = builder.finish(rootId);
  const reader = new DocReader({
    tape: finished.tape,
    rootId: finished.rootId,
    sourceBytes,
  });
  return { reader, valueId, keyId: key2Id };
}

interface CsvLikeFixture {
  readonly store: DocStore;
  readonly reader: DocReader;
  readonly ids: {
    readonly rootId: NodeId;
    readonly row0Id: NodeId;
    readonly row1Id: NodeId;
    readonly row0NameId: NodeId;
    readonly row0AgeId: NodeId;
    readonly row0ActiveId: NodeId;
    readonly row0MetaId: NodeId;
    readonly row1NameId: NodeId;
  };
}

function createCsvLikeFixture(): CsvLikeFixture {
  const builder = new TapeBuilder(32);
  const keys = new KeyInternTable();
  const rootId = builder.addContainer(NodeKind.Sequence, 0, 0);
  const headers = ['name', 'age', 'active', 'meta'];

  const addCell = (
    rowId: NodeId,
    subKind: ScalarSubKindType,
    raw: string,
  ): NodeId => {
    const auxIdx = builder.appendAuxString(raw);
    const cellId = builder.addScalar(
      subKind,
      0,
      0,
      FLAG_AUX_RAW,
      0,
      auxIdx,
    );
    builder.appendChild(rowId, cellId);
    return cellId;
  };

  const addRow = (
    cells: readonly (readonly [ScalarSubKindType, string])[],
  ): { readonly rowId: NodeId; readonly cellIds: readonly NodeId[] } => {
    const rowId = builder.addContainer(NodeKind.Mapping, 0, 0);
    builder.appendChild(rootId, rowId);
    const cellIds: NodeId[] = [];
    for (let i = 0; i < headers.length; i++) {
      const header = headers[i]!;
      const keyId = builder.addKey(keys.intern(header), 0, 0);
      builder.appendChild(rowId, keyId);
      const cell = cells[i]!;
      cellIds.push(addCell(rowId, cell[0], cell[1]));
    }
    return { rowId, cellIds };
  };

  const row0 = addRow([
    [ScalarSubKind.String, JSON.stringify('ada')],
    [ScalarSubKind.Number, '36'],
    [ScalarSubKind.BoolTrue, 'true'],
    [ScalarSubKind.Null, 'null'],
  ]);
  const row1 = addRow([
    [ScalarSubKind.String, JSON.stringify('bob')],
    [ScalarSubKind.Number, '41'],
    [ScalarSubKind.BoolFalse, 'false'],
    [ScalarSubKind.String, '""'],
  ]);

  const finished = builder.finish(rootId);
  const store = new DocStore({
    tape: finished.tape,
    rootId: finished.rootId,
    sourceBytes: new Uint8Array(0),
    keys,
    auxBytes: finished.auxBytes,
  });
  return {
    store,
    reader: store.reader,
    ids: {
      rootId,
      row0Id: row0.rowId,
      row1Id: row1.rowId,
      row0NameId: row0.cellIds[0]!,
      row0AgeId: row0.cellIds[1]!,
      row0ActiveId: row0.cellIds[2]!,
      row0MetaId: row0.cellIds[3]!,
      row1NameId: row1.cellIds[0]!,
    },
  };
}

describe('structural-reader', () => {
  it('classifies nodes, iterates children, and reads mapping pairs/keys/scalars', () => {
    const { reader, ids } = createSourceFixture();

    expect(isMappingNode(reader, ids.rootId)).toBe(true);
    expect(isMappingNode(reader, ids.servicesId)).toBe(false);
    expect(isSequenceNode(reader, ids.servicesId)).toBe(true);
    expect(isSequenceNode(reader, ids.row0Id)).toBe(false);
    expect(isScalarNode(reader, ids.nameId)).toBe(true);
    expect(isScalarNode(reader, ids.rootId)).toBe(false);
    expect(isErrorNode(reader, ids.badId)).toBe(true);
    expect(isErrorNode(reader, ids.nameId)).toBe(false);
    expect(isContainerNode(reader, ids.rootId)).toBe(true);
    expect(isContainerNode(reader, ids.servicesId)).toBe(true);
    expect(isContainerNode(reader, ids.nameId)).toBe(false);
    expect(isMappingNode(reader, NONE_ID)).toBe(false);

    expect(childIdsOf(reader, ids.tagsId)).toEqual([
      ids.tagAId,
      ids.tagBId,
    ]);
    expect(childIdsOf(reader, ids.rootId)).toHaveLength(14);
    expect(childIdsOf(reader, NONE_ID)).toEqual([]);

    const pairs = mappingPairsOf(reader, ids.rootId);
    expect(pairs.map((pair) => pair.key)).toEqual([
      'name',
      'services',
      'active',
      'ratio',
      'meta',
      'note',
      'bad',
    ]);
    expect(pairs[0]?.keyId).toBe(ids.nameKeyId);
    expect(pairs[0]?.valueId).toBe(ids.nameId);
    expect(pairs[0]?.pairIndex).toBe(0);
    expect(pairs[0]?.childIndex).toBe(0);
    expect(pairs[1]?.pairIndex).toBe(1);
    expect(pairs[1]?.childIndex).toBe(2);
    expect(mappingPairsOf(reader, ids.row0Id).map((pair) => pair.key)).toEqual(
      ['id', 'tags'],
    );

    expect(readKeyText(reader, ids.nameKeyId)).toBe('name');
    expect(readKeyText(reader, NONE_ID)).toBe('');
    expect(readScalarText(reader, ids.nameId)).toBe('ada');
    expect(readScalarText(reader, ids.row0IdValueId)).toBe('1');
    expect(readScalarText(reader, ids.ratioId)).toBe('1.5');
    expect(readScalarText(reader, ids.activeId)).toBe('true');
    expect(readScalarText(reader, ids.metaId)).toBe('null');
    expect(readScalarText(reader, ids.noteId)).toBe('');
    expect(readScalarText(reader, ids.badId)).toBe('!!!');
    expect(readScalarText(reader, ids.rootId)).toBe('');

    expect(resolveStructuralHue(reader, ids.rootId)).toBe('cyan');
    expect(resolveStructuralHue(reader, ids.servicesId)).toBe('purple');
    expect(resolveStructuralHue(reader, ids.nameId)).toBe('amber');
    expect(resolveStructuralHue(reader, ids.row0IdValueId)).toBe('green');
    expect(resolveStructuralHue(reader, ids.activeId)).toBe('blue');
    expect(resolveStructuralHue(reader, ids.metaId)).toBe('neutral');
    expect(resolveStructuralHue(reader, ids.nameKeyId)).toBe('cyan');
    expect(resolveStructuralHue(reader, ids.badId)).toBe('red');
    expect(resolveStructuralHue(reader, NONE_ID)).toBe('neutral');

    expect(computeNodePath(reader, ids.rootId)).toBe('$');
    expect(computeNodePath(reader, ids.nameId)).toBe('$.name');
    expect(computeNodePath(reader, ids.servicesId)).toBe('$.services');
    expect(computeNodePath(reader, ids.row0Id)).toBe('$.services[0]');
    expect(computeNodePath(reader, ids.tagBId)).toBe(
      '$.services[0].tags[1]',
    );
    expect(computeNodePath(reader, ids.badId)).toBe('$.bad');
    expect(computeNodePath(reader, NONE_ID)).toBe('$');

    expect(computeJsonPointer(reader, ids.rootId)).toBe('');
    expect(computeJsonPointer(reader, ids.nameId)).toBe('/name');
    expect(computeJsonPointer(reader, ids.servicesId)).toBe('/services');
    expect(computeJsonPointer(reader, ids.row0Id)).toBe('/services/0');
    expect(computeJsonPointer(reader, ids.tagBId)).toBe(
      '/services/0/tags/1',
    );
    expect(computeJsonPointer(reader, ids.badId)).toBe('/bad');
  });

  it('reads uninterned raw keys and escapes non-identifier JSONPath/pointer segments', () => {
    const { reader, keyId, valueId } = createRawKeyFixture();

    expect(readKeyText(reader, keyId)).toBe('a/b~c');
    expect(mappingPairsOf(reader, reader.rootId).map((pair) => pair.key)).toEqual(
      ['x y', 'a/b~c'],
    );
    expect(computeNodePath(reader, valueId)).toBe('$["x y"]');
    expect(computeJsonPointer(reader, valueId)).toBe('/x y');
    expect(computeJsonPointer(reader, keyId)).toBe('/a~1b~0c');
  });

  it('formats previews safely with truncation and invalid-node guards', () => {
    const { reader, ids } = createSourceFixture();

    expect(formatStructuralPreview(reader, ids.nameId)).toBe('"ada"');
    expect(formatStructuralPreview(reader, ids.nameId, 4)).toBe('"ad…');
    expect(formatStructuralPreview(reader, ids.nameId, 0)).toBe('');
    expect(formatStructuralPreview(reader, NONE_ID)).toBe('');
  });

  it('supports FLAG_AUX_RAW Tapes without any format-specific plugin', () => {
    const { reader, ids } = createCsvLikeFixture();

    expect(isSequenceNode(reader, ids.rootId)).toBe(true);
    expect(isMappingNode(reader, ids.row0Id)).toBe(true);
    expect(isScalarNode(reader, ids.row0NameId)).toBe(true);
    expect(childIdsOf(reader, ids.rootId)).toEqual([
      ids.row0Id,
      ids.row1Id,
    ]);
    expect(childIdsOf(reader, ids.row0Id)).toHaveLength(8);

    expect(mappingPairsOf(reader, ids.row0Id).map((pair) => pair.key)).toEqual(
      ['name', 'age', 'active', 'meta'],
    );
    expect(readKeyText(reader, childIdsOf(reader, ids.row0Id)[0]!)).toBe(
      'name',
    );
    expect(readScalarText(reader, ids.row0NameId)).toBe('ada');
    expect(readScalarText(reader, ids.row1NameId)).toBe('bob');
    expect(readScalarText(reader, ids.row0AgeId)).toBe('36');
    expect(readScalarText(reader, ids.row0ActiveId)).toBe('true');
    expect(readScalarText(reader, ids.row0MetaId)).toBe('null');
    expect(readScalarText(reader, childIdsOf(reader, ids.row1Id)[7]!)).toBe('');

    expect(resolveStructuralHue(reader, ids.row0Id)).toBe('cyan');
    expect(resolveStructuralHue(reader, ids.row0NameId)).toBe('amber');
    expect(computeNodePath(reader, ids.row0NameId)).toBe('$[0].name');
    expect(computeJsonPointer(reader, ids.row0NameId)).toBe('/0/name');
    expect(formatStructuralPreview(reader, ids.row0NameId, 3)).toBe('"a…');
  });
});

describe('StructuralViewStateStore', () => {
  it('stores lens modes, matrix columns, collapses, and table config with change notifications', () => {
    const { ids } = createSourceFixture();
    const viewState = createStructuralViewStateStore();
    const seen: number[] = [];
    const unsubscribe = viewState.subscribe(() => seen.push(viewState.version));

    expect(viewState.version).toBe(0);
    expect(viewState.get(ids.row0Id)).toBeUndefined();

    viewState.setLensMode(ids.row0Id, 'table');
    expect(viewState.getLensMode(ids.row0Id)).toBe('table');
    expect(viewState.get(ids.row0Id)).toEqual({ lensMode: 'table' });
    expect(viewState.version).toBe(1);
    viewState.setLensMode(ids.row0Id, 'table');
    expect(viewState.version).toBe(1);
    viewState.setLensMode(ids.row0Id, 'custom.cards');
    expect(viewState.getLensMode(ids.row0Id)).toBe('custom.cards');
    expect(viewState.version).toBe(2);
    viewState.setLensMode(ids.row0Id, '');
    expect(viewState.getLensMode(ids.row0Id)).toBe('custom.cards');

    viewState.setMatrixColumns(ids.servicesId, 3.9);
    expect(viewState.getMatrixColumns(ids.servicesId)).toBe(3);
    expect(viewState.version).toBe(3);
    viewState.setMatrixColumns(ids.servicesId, 0);
    expect(viewState.getMatrixColumns(ids.servicesId)).toBe(1);
    viewState.setMatrixColumns(ids.servicesId, Number.NaN);
    expect(viewState.getMatrixColumns(ids.servicesId)).toBeUndefined();
    expect(viewState.version).toBe(5);

    expect(viewState.isCollapsed(ids.rootId)).toBe(false);
    expect(viewState.toggleCollapsed(ids.rootId)).toBe(true);
    expect(viewState.isCollapsed(ids.rootId)).toBe(true);
    expect(viewState.get(ids.rootId)).toEqual({ collapsed: true });
    expect(viewState.version).toBe(6);
    viewState.setCollapsed(ids.rootId, true);
    expect(viewState.version).toBe(6);
    expect(viewState.toggleCollapsed(ids.rootId)).toBe(false);
    expect(viewState.isCollapsed(ids.rootId)).toBe(false);
    expect(viewState.version).toBe(7);

    viewState.updateTableConfig(ids.servicesId, () => ({
      hiddenColumns: ['unused'],
      sort: { colKey: 'id', dir: 'desc' },
      maxPreviewRows: 25,
    }));
    expect(viewState.getTableConfig(ids.servicesId)).toEqual({
      hiddenColumns: ['unused'],
      sort: { colKey: 'id', dir: 'desc' },
      maxPreviewRows: 25,
    });
    const beforeNoop = viewState.version;
    viewState.updateTableConfig(ids.servicesId, () => ({
      hiddenColumns: ['unused'],
      sort: { colKey: 'id', dir: 'desc' },
      maxPreviewRows: 25,
    }));
    expect(viewState.version).toBe(beforeNoop);
    viewState.updateTableConfig(ids.servicesId, () => ({}));
    expect(viewState.getTableConfig(ids.servicesId)).toBeUndefined();
    expect(viewState.version).toBe(beforeNoop + 1);

    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, beforeNoop + 1]);
    unsubscribe();
    unsubscribe();
    viewState.clear();
    expect(viewState.version).toBe(beforeNoop + 2);
    expect(viewState.get(ids.row0Id)).toBeUndefined();
    expect(seen).toHaveLength(9);
    const beforeClearNoop = viewState.version;
    viewState.clear();
    expect(viewState.version).toBe(beforeClearNoop);
  });

  it('folds, unfolds, and applies view effects for any document shape', () => {
    const { reader, ids } = createSourceFixture();
    const viewState = createStructuralViewStateStore();

    viewState.foldAll(reader, 1);
    expect(viewState.isCollapsed(ids.rootId)).toBe(false);
    expect(viewState.isCollapsed(ids.servicesId)).toBe(true);
    expect(viewState.isCollapsed(ids.row0Id)).toBe(true);
    expect(viewState.isCollapsed(ids.row1Id)).toBe(true);
    expect(viewState.isCollapsed(ids.tagsId)).toBe(true);
    expect(viewState.isCollapsed(ids.nameId)).toBe(false);
    const foldedVersion = viewState.version;
    viewState.foldAll(reader, 1);
    expect(viewState.version).toBe(foldedVersion);
    viewState.unfoldAll();
    expect(viewState.isCollapsed(ids.servicesId)).toBe(false);
    expect(viewState.isCollapsed(ids.tagsId)).toBe(false);
    expect(viewState.version).toBe(foldedVersion + 1);

    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_LENS_MODE, 'matrix');
    expect(viewState.getLensMode(ids.servicesId)).toBe('matrix');
    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_MATRIX_COLS, 5);
    expect(viewState.getMatrixColumns(ids.servicesId)).toBe(5);
    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_TABLE_CONFIG, {
      promotedColumns: ['id'],
    });
    expect(viewState.getTableConfig(ids.servicesId)).toEqual({
      promotedColumns: ['id'],
    });
    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_COLLAPSED, true);
    expect(viewState.isCollapsed(ids.servicesId)).toBe(true);
    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_LENS_MODE, undefined);
    expect(viewState.getLensMode(ids.servicesId)).toBeUndefined();
    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_MATRIX_COLS, undefined);
    expect(viewState.getMatrixColumns(ids.servicesId)).toBeUndefined();
    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_TABLE_CONFIG, undefined);
    expect(viewState.getTableConfig(ids.servicesId)).toBeUndefined();
    viewState.applyViewEffect(ids.servicesId, STRUCTURAL_VIEW_KEY_COLLAPSED, undefined);
    expect(viewState.isCollapsed(ids.servicesId)).toBe(false);
    const versionBeforeUnknown = viewState.version;
    viewState.applyViewEffect(ids.servicesId, 'unknown', true);
    expect(viewState.version).toBe(versionBeforeUnknown);

    const csv = createCsvLikeFixture();
    const csvViewState = createStructuralViewStateStore();
    csvViewState.foldAll(csv.reader, 1);
    expect(csvViewState.isCollapsed(csv.ids.rootId)).toBe(false);
    expect(csvViewState.isCollapsed(csv.ids.row0Id)).toBe(true);
    expect(csvViewState.isCollapsed(csv.ids.row1Id)).toBe(true);
  });

  it('exports and imports pointer-keyed snapshots with validation and no-op detection', () => {
    const { reader, ids } = createSourceFixture();
    const source = createStructuralViewStateStore();
    source.setLensMode(ids.servicesId, 'matrix');
    source.setMatrixColumns(ids.row0Id, 4);
    source.setCollapsed(ids.tagsId, true);
    source.updateTableConfig(ids.servicesId, () => ({
      hiddenColumns: ['secret'],
      sort: { colKey: 'id', dir: 'desc' },
    }));
    source.setCollapsed(ids.rootId, true);

    const snapshot = source.exportByPointer(reader);
    expect(snapshot['']).toEqual({ collapsed: true });
    expect(snapshot['/services']).toEqual({
      lensMode: 'matrix',
      tableConfig: {
        hiddenColumns: ['secret'],
        sort: { colKey: 'id', dir: 'desc' },
      },
    });
    expect(snapshot['/services/0']).toEqual({ matrixColumns: 4 });
    expect(snapshot['/services/0/tags']).toEqual({ collapsed: true });

    const target = createStructuralViewStateStore();
    let notifications = 0;
    target.subscribe(() => {
      notifications += 1;
    });
    target.importByPointer(reader, snapshot);
    expect(notifications).toBe(1);
    expect(target.exportByPointer(reader)).toEqual(snapshot);
    target.importByPointer(reader, snapshot);
    expect(notifications).toBe(1);

    const sanitized = createStructuralViewStateStore();
    expect(
      sanitized.importByPointer(reader, {
        '/name': {
          lensMode: 42,
          matrixColumns: 0,
          collapsed: false,
        } as never,
        '/missing': { collapsed: true },
        'not-a-pointer': { collapsed: true },
        '/': { collapsed: true },
      }),
    ).toBeUndefined();
    expect(sanitized.get(ids.nameId)).toEqual({ matrixColumns: 1 });
    expect(sanitized.get(ids.servicesId)).toBeUndefined();
    expect(sanitized.exportByPointer(reader)).toEqual({
      '/name': { matrixColumns: 1 },
    });
  });

  it('exposes a typed kernel service key at the documented id', () => {
    const viewState = createStructuralViewStateStore();
    expect(StructuralViewStateKey.id).toBe('typetree.structural.viewState');
    const ctx = new Context('structural-workbench-test');
    ctx.provideService(StructuralViewStateKey, viewState);
    expect(ctx.getService(StructuralViewStateKey)).toBe(viewState);
    ctx.scope.dispose();
  });
});

describe('outline', () => {
  it('builds a format-agnostic DFS outline with paths, kinds, and counts', () => {
    const { reader, ids } = createSourceFixture();
    const outline = buildDocumentOutline(reader);

    expect(outline.map((item) => item.path)).toEqual([
      '$.name',
      '$.services',
      '$.services[0]',
      '$.services[0].id',
      '$.services[0].tags',
      '$.services[0].tags[0]',
      '$.services[0].tags[1]',
      '$.services[1]',
      '$.services[1].id',
      '$.active',
      '$.ratio',
      '$.meta',
      '$.note',
      '$.bad',
    ]);
    expect(outline[0]).toEqual({
      nodeId: ids.nameId,
      parentId: null,
      label: 'name',
      kind: 'scalar',
      depth: 1,
      childCount: 0,
      path: '$.name',
      hasChildren: false,
    });
    expect(outline[1]).toMatchObject({
      nodeId: ids.servicesId,
      parentId: null,
      label: 'services',
      kind: 'array',
      depth: 1,
      childCount: 2,
      path: '$.services',
      hasChildren: true,
    });
    expect(outline[2]).toMatchObject({
      nodeId: ids.row0Id,
      parentId: ids.servicesId,
      label: '[0]',
      kind: 'object',
      depth: 2,
      childCount: 2,
      path: '$.services[0]',
      hasChildren: true,
    });
    expect(outline[3]).toMatchObject({
      nodeId: ids.row0IdValueId,
      parentId: ids.row0Id,
      label: 'id',
      kind: 'scalar',
      depth: 3,
      childCount: 0,
      path: '$.services[0].id',
      hasChildren: false,
    });
    expect(outline.find((item) => item.nodeId === ids.tagBId)).toMatchObject({
      label: '[1]',
      kind: 'scalar',
      depth: 4,
    });
    expect(outline.find((item) => item.nodeId === ids.badId)).toMatchObject({
      label: 'bad',
      kind: 'error',
      childCount: 0,
      path: '$.bad',
    });

    expect(buildDocumentOutline(reader, 3).map((item) => item.path)).toEqual([
      '$.name',
      '$.services',
      '$.services[0]',
    ]);
    expect(buildDocumentOutline(reader, 0)).toEqual([]);
  });

  it('produces row/cell outlines for CSV-like sequence-of-mappings Tapes', () => {
    const { reader, ids } = createCsvLikeFixture();
    const outline = buildDocumentOutline(reader);

    expect(outline).toHaveLength(10);
    expect(outline[0]).toEqual({
      nodeId: ids.row0Id,
      parentId: null,
      label: '[0]',
      kind: 'object',
      depth: 1,
      childCount: 4,
      path: '$[0]',
      hasChildren: true,
    });
    expect(outline[1]).toMatchObject({
      nodeId: ids.row0NameId,
      parentId: ids.row0Id,
      label: 'name',
      kind: 'scalar',
      depth: 2,
      childCount: 0,
      path: '$[0].name',
      hasChildren: false,
    });
    expect(outline[2]).toMatchObject({
      label: 'age',
      path: '$[0].age',
    });
    expect(outline[3]).toMatchObject({
      label: 'active',
      path: '$[0].active',
    });
    expect(outline[4]).toMatchObject({
      label: 'meta',
      path: '$[0].meta',
    });
    expect(outline[5]).toMatchObject({
      nodeId: ids.row1Id,
      label: '[1]',
      kind: 'object',
      depth: 1,
      childCount: 4,
      path: '$[1]',
    });
  });
});

describe('breadcrumbs', () => {
  it('builds trails with root, container kinds, labels, and sibling flags', () => {
    const { reader, ids } = createSourceFixture();
    const trail = buildBreadcrumbTrail(reader, ids.tagBId);

    expect(
      trail.map((segment) => ({
        id: segment.id,
        nodeId: segment.nodeId,
        label: segment.label,
        kind: segment.kind,
        hasSiblings: segment.hasSiblings,
      })),
    ).toEqual([
      {
        id: String(ids.rootId),
        nodeId: ids.rootId,
        label: '$',
        kind: 'root',
        hasSiblings: false,
      },
      {
        id: String(ids.servicesId),
        nodeId: ids.servicesId,
        label: 'services',
        kind: 'array',
        hasSiblings: true,
      },
      {
        id: String(ids.row0Id),
        nodeId: ids.row0Id,
        label: '[0]',
        kind: 'object',
        hasSiblings: true,
      },
      {
        id: String(ids.tagsId),
        nodeId: ids.tagsId,
        label: 'tags',
        kind: 'array',
        hasSiblings: true,
      },
      {
        id: String(ids.tagBId),
        nodeId: ids.tagBId,
        label: '[1]',
        kind: 'scalar',
        hasSiblings: true,
      },
    ]);

    const customRoot = buildBreadcrumbTrail(reader, ids.nameId, 'DOC');
    expect(customRoot[0]).toMatchObject({ label: 'DOC', kind: 'root' });
    expect(customRoot[1]).toMatchObject({
      label: 'name',
      kind: 'scalar',
      hasSiblings: true,
    });

    const keyTrail = buildBreadcrumbTrail(reader, ids.nameKeyId);
    expect(keyTrail.at(-1)).toMatchObject({
      nodeId: ids.nameKeyId,
      label: 'name',
      kind: 'key',
    });

    expect(buildBreadcrumbTrail(reader, NONE_ID)).toEqual([]);
  });

  it('builds sibling lists for mappings, sequences, roots, and CSV documents', () => {
    const { reader, ids } = createSourceFixture();

    const tagSiblings = buildBreadcrumbSiblings(reader, ids.tagBId);
    expect(
      tagSiblings.map((sibling) => ({
        id: sibling.id,
        nodeId: sibling.nodeId,
        label: sibling.label,
        active: sibling.active,
      })),
    ).toEqual([
      {
        id: String(ids.tagAId),
        nodeId: ids.tagAId,
        label: '[0]',
        active: false,
      },
      {
        id: String(ids.tagBId),
        nodeId: ids.tagBId,
        label: '[1]',
        active: true,
      },
    ]);

    const rowSiblings = buildBreadcrumbSiblings(reader, ids.row0Id);
    expect(rowSiblings.map((sibling) => sibling.label)).toEqual(['[0]', '[1]']);
    expect(rowSiblings.map((sibling) => sibling.active)).toEqual([true, false]);

    const rootSiblings = buildBreadcrumbSiblings(reader, ids.nameId);
    expect(rootSiblings.map((sibling) => sibling.label)).toEqual([
      'name',
      'services',
      'active',
      'ratio',
      'meta',
      'note',
      'bad',
    ]);
    expect(rootSiblings.map((sibling) => sibling.active)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(buildBreadcrumbSiblings(reader, ids.nameId, 1)).toHaveLength(1);
    expect(buildBreadcrumbSiblings(reader, ids.nameId, 0)).toEqual([]);

    const rootOnly = buildBreadcrumbSiblings(reader, ids.rootId);
    expect(rootOnly).toEqual([
      {
        id: String(ids.rootId),
        nodeId: ids.rootId,
        label: '$',
        active: true,
      },
    ]);
    expect(buildBreadcrumbSiblings(reader, NONE_ID)).toEqual([]);

    const csv = createCsvLikeFixture();
    const csvTrail = buildBreadcrumbTrail(csv.reader, csv.ids.row0NameId);
    expect(csvTrail.map((segment) => segment.label)).toEqual([
      '$',
      '[0]',
      'name',
    ]);
    expect(csvTrail.map((segment) => segment.kind)).toEqual([
      'root',
      'object',
      'scalar',
    ]);
    const csvSiblings = buildBreadcrumbSiblings(
      csv.reader,
      csv.ids.row0NameId,
    );
    expect(csvSiblings.map((sibling) => sibling.label)).toEqual([
      'name',
      'age',
      'active',
      'meta',
    ]);
    expect(csvSiblings[0]?.active).toBe(true);
  });
});

describe('createFacetAwareDescriber', () => {
  interface DescriberHarness {
    readonly store: DocStore;
    readonly reader: DocReader;
    readonly ids: SourceFixture['ids'];
    readonly facets: FacetRegistry;
    readonly describe: NodeDescriber;
    readonly baseCalls: Array<{
      readonly nodeId: NodeId;
      readonly parentSlot: unknown;
    }>;
  }

  function createHarness(options?: {
    readonly getOverrideLensId?: (nodeId: NodeId) => string | undefined;
    readonly getSchemaType?: (nodeId: NodeId) => string | undefined;
  }): DescriberHarness {
    const fixture = createSourceFixture();
    const ctx = new Context('structural-lens-test');
    const facets = new FacetRegistry(ctx);
    const baseCalls: Array<{
      readonly nodeId: NodeId;
      readonly parentSlot: unknown;
    }> = [];
    const baseDescriber: NodeDescriber = (
      _reader,
      nodeId,
      _store,
      parentSlot,
    ) => {
      baseCalls.push({ nodeId, parentSlot });
      return {
        nodeId,
        surface: 'inline',
        decor: 'none',
        hue: 'neutral',
        text: 'base',
        placeholderText: 'base-placeholder',
      };
    };
    const describe = createFacetAwareDescriber({
      baseDescriber,
      facets,
      getStore: () => fixture.store,
      ...(options?.getOverrideLensId !== undefined
        ? { getOverrideLensId: options.getOverrideLensId }
        : {}),
      ...(options?.getSchemaType !== undefined
        ? { getSchemaType: options.getSchemaType }
        : {}),
    });
    return {
      store: fixture.store,
      reader: fixture.reader,
      ids: fixture.ids,
      facets,
      describe,
      baseCalls,
    };
  }

  it('falls back to the base describer when no lens applies and forwards parentSlot', () => {
    const { reader, ids, describe, baseCalls, facets } = createHarness();
    const slot = { kind: 'mapping-value', key: 'name' } as const;

    const result = describe(reader, ids.nameId, undefined, slot);
    expect(result).toEqual({
      nodeId: ids.nameId,
      surface: 'inline',
      decor: 'none',
      hue: 'neutral',
      text: 'base',
      placeholderText: 'base-placeholder',
    });
    expect(baseCalls).toEqual([{ nodeId: ids.nameId, parentSlot: slot }]);

    const render = vi.fn(() => ({ text: 'never' }));
    facets.register(LensFacet, {
      id: 'custom.declined',
      labelKey: 'declined',
      canRender: () => false,
      render,
    } as LensPlugin);
    const result2 = describe(reader, ids.nameId);
    expect(result2.text).toBe('base');
    expect(render).not.toHaveBeenCalled();
    expect(baseCalls).toHaveLength(2);
  });

  it('returns a complete descriptor from a LensFacet plugin and enforces nodeId', () => {
    const schemaByNode = new Map<NodeId, string>();
    const { reader, ids, describe, baseCalls, facets, store } = createHarness({
      getSchemaType: (nodeId) => schemaByNode.get(nodeId),
    });
    schemaByNode.set(ids.nameId, 'x-schema/name');

    const canRender = vi.fn((_ctx: unknown) => true);
    const render = vi.fn(
      (ctx: {
        readonly store: DocStore;
        readonly nodeId: NodeId;
        readonly selection: unknown;
      }): PrimitiveDescriptor => ({
        nodeId: 999_999,
        surface: 'badge',
        decor: 'tag-pill',
        hue: 'purple',
        text: `lens:${ctx.store === store}:${ctx.nodeId}:${String(ctx.selection)}`,
      }),
    );

    facets.register(LensFacet, {
      id: 'custom.full',
      labelKey: 'full',
      priority: Prec.Plugin,
      canRender,
      render,
    } as LensPlugin);

    const result = describe(reader, ids.nameId);
    expect(result).toEqual({
      nodeId: ids.nameId,
      surface: 'badge',
      decor: 'tag-pill',
      hue: 'purple',
      text: `lens:true:${ids.nameId}:null`,
    });
    expect(baseCalls).toHaveLength(0);
    expect(canRender).toHaveBeenCalledTimes(1);
    expect(canRender.mock.calls[0]?.[0]).toMatchObject({
      reader,
      nodeId: ids.nameId,
      kind: NodeKind.Scalar,
      traits: reader.traits(ids.nameId),
      schemaType: 'x-schema/name',
    });
    expect(render).toHaveBeenCalledWith({
      reader,
      store,
      nodeId: ids.nameId,
      selection: null,
    });
  });

  it('merges partial LensFacet patches over the base descriptor', () => {
    const { reader, ids, describe, baseCalls, facets } = createHarness();

    facets.register(LensFacet, {
      id: 'custom.painter',
      labelKey: 'painter',
      canRender: () => true,
      render: () => ({
        customPainterId: 'sparkline',
        badgeText: 'LIVE',
        text: 'patched',
        hue: 'green',
      }),
    } as LensPlugin);

    const result = describe(reader, ids.row0IdValueId);
    expect(result).toEqual({
      nodeId: ids.row0IdValueId,
      surface: 'inline',
      decor: 'none',
      hue: 'green',
      text: 'patched',
      placeholderText: 'base-placeholder',
      customPainterId: 'sparkline',
      badgeText: 'LIVE',
    });
    expect(baseCalls).toHaveLength(1);

    const domHarness = createHarness();
    domHarness.facets.register(LensFacet, {
      id: 'custom.dom',
      labelKey: 'dom',
      canRender: () => true,
      render: () => ({ domSlotId: 'slot:widget' }),
    } as LensPlugin);
    const domResult = domHarness.describe(
      domHarness.reader,
      domHarness.ids.activeId,
    );
    expect(domResult).toEqual({
      nodeId: domHarness.ids.activeId,
      surface: 'inline',
      decor: 'none',
      hue: 'neutral',
      text: 'base',
      placeholderText: 'base-placeholder',
      domSlotId: 'slot:widget',
    });
  });

  it('prefers an explicit overrideLensId when it matches a candidate', () => {
    let overrideLensId: string | undefined;
    const { reader, ids, describe, facets } = createHarness({
      getOverrideLensId: () => overrideLensId,
    });

    facets.register(LensFacet, {
      id: 'custom.a',
      labelKey: 'a',
      priority: Prec.Plugin,
      canRender: () => true,
      render: () => ({ text: 'A' }),
    } as LensPlugin);
    facets.register(LensFacet, {
      id: 'custom.b',
      labelKey: 'b',
      priority: Prec.Format,
      canRender: () => true,
      render: () => ({ text: 'B' }),
    } as LensPlugin);

    expect(describe(reader, ids.nameId).text).toBe('A');

    overrideLensId = 'custom.b';
    expect(describe(reader, ids.nameId).text).toBe('B');

    overrideLensId = 'custom.missing';
    expect(describe(reader, ids.nameId).text).toBe('A');
  });

  it('ignores undefined/invalid lens results and isolates throwing lenses', () => {
    const { reader, ids, describe, baseCalls, facets } = createHarness();

    facets.register(LensFacet, {
      id: 'custom.undefined',
      labelKey: 'undefined',
      priority: Prec.Plugin,
      canRender: () => true,
      render: () => undefined,
    } as LensPlugin);
    facets.register(LensFacet, {
      id: 'custom.invalid',
      labelKey: 'invalid',
      priority: Prec.Format,
      canRender: () => true,
      render: () => ({ start: 0, end: 3 }),
    } as LensPlugin);

    const fallback = describe(reader, ids.nameId);
    expect(fallback.text).toBe('base');
    expect(baseCalls).toHaveLength(1);

    const throwingHarness = createHarness();
    const throwingRender = vi.fn(() => {
      throw new Error('lens render exploded');
    });
    throwingHarness.facets.register(LensFacet, {
      id: 'custom.buggy',
      labelKey: 'buggy',
      priority: Prec.Plugin,
      canRender: () => true,
      render: throwingRender,
    } as LensPlugin);

    const result = throwingHarness.describe(
      throwingHarness.reader,
      throwingHarness.ids.nameId,
    );
    expect(result.text).toBe('base');
    expect(result.surface).toBe('inline');
    expect(throwingRender).toHaveBeenCalledTimes(1);
    expect(throwingHarness.baseCalls).toHaveLength(1);

    const canRenderBuggy = createHarness();
    canRenderBuggy.facets.register(LensFacet, {
      id: 'custom.bad-can-render',
      labelKey: 'bad-can-render',
      canRender: () => {
        throw new Error('canRender exploded');
      },
      render: () => ({ text: 'nope' }),
    } as LensPlugin);
    expect(
      canRenderBuggy.describe(
        canRenderBuggy.reader,
        canRenderBuggy.ids.nameId,
      ).text,
    ).toBe('base');
  });

  it('skips a throwing lens and can still use a later valid lens', () => {
    const { reader, ids, describe, facets, baseCalls } = createHarness();
    facets.register(LensFacet, {
      id: 'custom.buggy-first',
      labelKey: 'buggy-first',
      priority: Prec.Plugin,
      canRender: () => true,
      render: () => {
        throw new Error('boom');
      },
    } as LensPlugin);
    facets.register(LensFacet, {
      id: 'custom.valid-next',
      labelKey: 'valid-next',
      priority: Prec.Format,
      canRender: () => true,
      render: () => ({ customPainterId: 'next-painter' }),
    } as LensPlugin);

    const result = describe(reader, ids.nameId);
    expect(result.customPainterId).toBe('next-painter');
    expect(result.text).toBe('base');
    expect(baseCalls).toHaveLength(1);
  });

  it('skips ignored built-in lenses unless explicitly selected via overrideLensId', () => {
    let overrideLensId: string | undefined;
    const fixture = createSourceFixture();
    const ctx = new Context('structural-ignore-lens-test');
    const facets = new FacetRegistry(ctx);
    const describe = createFacetAwareDescriber({
      baseDescriber: (_r, nodeId) => ({
        nodeId,
        surface: 'inline',
        decor: 'none',
        hue: 'neutral',
        text: 'base-with-diagnostics',
      }),
      facets,
      getStore: () => fixture.store,
      getOverrideLensId: () => overrideLensId,
      ignoreLensIds: new Set(['json.block']),
    });
    facets.register(LensFacet, {
      id: 'json.block',
      labelKey: 'json.lens.block',
      priority: Prec.Format,
      canRender: () => true,
      render: () => ({
        surface: 'fill',
        decor: 'none',
        hue: 'cyan',
        text: 'builtin-lens-override',
      }),
    } as LensPlugin);

    // Ignored by default so baseDescriber preserves diagnostics/widgets/viewState.
    expect(describe(fixture.reader, fixture.ids.nameId).text).toBe(
      'base-with-diagnostics',
    );
    // Explicitly overriding activates it on demand.
    overrideLensId = 'json.block';
    expect(describe(fixture.reader, fixture.ids.nameId).text).toBe(
      'builtin-lens-override',
    );
    ctx.scope.dispose();
  });
});
