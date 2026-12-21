import { describe, expect, it } from 'vitest';
import { Context } from '@typetree/kernel';
import {
  DocStore,
  FacetRegistry,
  FocusStack,
  I18nRegistry,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
} from '@typetree/core';
import {
  CodecFacet,
  CommandFacet,
  DocStoreKey,
  EditorLanguageFacet,
  FacetRegistryKey,
  FocusStackKey,
  I18nRegistryKey,
  KeymapFacet,
  LensFacet,
  SchemaFacet,
  TableExporterFacet,
  TransformFacet,
} from '@typetree/plugin-sdk';
import { LayoutArena } from '@typetree/layout-renderer';
import {
  BUILTIN_SCHEMA_CATALOG,
  JsonViewStateKey,
  VIEW_KEY_MATRIX_COLS,
  buildDiscreteRowDeleteTransaction,
  buildEditScalarTransaction,
  buildGhostCellInsertTransaction,
  buildJsTransformTransaction,
  buildJsonDataTableMeta,
  buildMatrixScaleTransaction,
  buildRenameColumnTransaction,
  buildRepairErrorNodeTransaction,
  buildRestructRowsTransaction,
  buildRestructTransaction,
  childIdsOf,
  createJsonNodeDescriber,
  createJsonPluginExtension,
  detectColumnRenameConflicts,
  detectDocumentSchemaUri,
  getSchemaCatalog,
  jsonCodecPlugin,
  mappingPairsOf,
  materializeJsonValue,
  parseJsoncWithMeta,
  patchJsonDocument,
  queryJsonPath,
  readJsonNumberRaw,
  readJsonString,
  registerRuntimeSchema,
  searchJsonDocument,
} from '../src/index.js';
import {
  SERVICES_WORKBENCH_SCHEMA,
  SERVICES_WORKBENCH_SCHEMA_URI,
} from './fixtures/services-schema.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const SAMPLE_JSONC = `// TypeTree vNext E2E JSONC fixture
{
  "$schema": "typetree://schemas/services-workbench.schema.json",
  /* Preserve BigInt precision and trailing commas */
  "name": "TypeTree",
  "version": "2.0.0",
  "theme": "oklch-dark",
  "accentColor": "#38bdf8",
  "bigId": 9007199254740993,
  "dupObj": {
    "alias": "Gson",
    "alias": "TypeTree",
  },
  "matrix": [
    [1, 2, 3],
    [4, 5, 6],
  ],
  "services": [
    { "id": 0, "service": "gateway", "status": true, "latencyMs": 12, "tier": "edge" },
    { "id": 1, "service": "search", "status": false, "latencyMs": 48, "canary": true },
    { "id": 2, "service": "billing", "status": true, "latencyMs": 31, "tier": "core" },
  ],
  "broken": [1, 2, },
}
`;

function findKey(store: DocStore, mappingId: number, key: string): number {
  const pair = mappingPairsOf(store.reader, mappingId).find((p) => p.key === key);
  if (pair === undefined) throw new Error(`Missing key "${key}"`);
  return pair.valueId;
}

describe('@typetree/plugin-json end-to-end integration', () => {
  it('mounts cleanly via defineExtension, registers all facets/services/i18n, and disposes with zero leaks', () => {
    const rootCtx = new Context('app');
    const facets = new FacetRegistry();
    const i18n = new I18nRegistry('zh-CN');
    const focus = new FocusStack();

    const parsed = parseJsoncWithMeta(encoder.encode(SAMPLE_JSONC));
    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    );

    rootCtx.provideService(FacetRegistryKey, facets);
    rootCtx.provideService(I18nRegistryKey, i18n);
    rootCtx.provideService(FocusStackKey, focus);
    rootCtx.provideService(DocStoreKey, store);

    const ext = createJsonPluginExtension();
    const mounted = ext.mount(rootCtx);

    expect(facets.query(CodecFacet)).toHaveLength(1);
    expect(facets.first(CodecFacet)?.id).toBe('typetree.codec.json');
    expect(facets.query(LensFacet, NodeKind.Sequence)).toHaveLength(4);
    expect(facets.query(LensFacet, NodeKind.Mapping).length).toBeGreaterThanOrEqual(2);
    expect(facets.query(SchemaFacet)).toHaveLength(1);
    expect(facets.query(TransformFacet)).toHaveLength(1);
    expect(facets.query(CommandFacet).length).toBeGreaterThanOrEqual(40);
    expect(facets.query(KeymapFacet).length).toBeGreaterThanOrEqual(50);
    expect(mounted.context.getService(JsonViewStateKey)).toBeDefined();
    expect(i18n.t('json.matrix.increaseCols')).toBe('增加列数');
    expect(i18n.t('json.matrix.decreaseCols')).toBe('减少列数');

    i18n.setLocale('en-US');
    expect(i18n.t('json.matrix.increaseCols')).toBe('Increase Columns');

    mounted.dispose();

    expect(facets.query(CodecFacet)).toHaveLength(0);
    expect(facets.query(LensFacet, NodeKind.Sequence)).toHaveLength(0);
    expect(facets.query(SchemaFacet)).toHaveLength(0);
    expect(facets.query(TransformFacet)).toHaveLength(0);
    expect(facets.query(CommandFacet)).toHaveLength(0);
    expect(facets.query(KeymapFacet)).toHaveLength(0);
    expect(rootCtx.getService(JsonViewStateKey)).toBeUndefined();
  });

  it('runs complete JSONC -> Schema -> LayoutArena -> Editing/Tabular/Transform -> Dirty-Span 1-line diff pipeline', () => {
    const parsed = parseJsoncWithMeta(encoder.encode(SAMPLE_JSONC));
    expect(parsed.meta.style.hasComments).toBe(true);
    expect(parsed.meta.style.hasTrailingCommas).toBe(true);
    expect(parsed.meta.duplicateKeys).toHaveLength(1);
    expect(parsed.meta.errorNodeIds.length).toBeGreaterThanOrEqual(1);

    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    );

    const rootCtx = new Context('app');
    const facets = new FacetRegistry();
    const i18n = new I18nRegistry('zh-CN');
    rootCtx.provideService(FacetRegistryKey, facets);
    rootCtx.provideService(I18nRegistryKey, i18n);
    rootCtx.provideService(DocStoreKey, store);

    expect(
      BUILTIN_SCHEMA_CATALOG.some(
        (binding) => binding.uri === SERVICES_WORKBENCH_SCHEMA_URI,
      ),
    ).toBe(false);

    const unregister = registerRuntimeSchema({
      uri: SERVICES_WORKBENCH_SCHEMA_URI,
      name: 'Services Workbench',
      schema: SERVICES_WORKBENCH_SCHEMA,
    });

    try {
      const schemaBinding = getSchemaCatalog().find(
        (b) => b.uri === detectDocumentSchemaUri(store.reader),
      );
      expect(schemaBinding).toBeDefined();

      const mounted = createJsonPluginExtension({
        getActiveSchema: () => schemaBinding?.schema ?? null,
      }).mount(rootCtx);
      const viewState = mounted.context.getService(JsonViewStateKey)!;
      const schemaProvider = facets.first(SchemaFacet)!;

      // 1. Exact BigInt preserved
      const bigIdNode = findKey(store, store.reader.rootId, 'bigId');
      expect(store.reader.subKind(bigIdNode)).toBe(ScalarSubKind.BigInt);
      expect(readJsonNumberRaw(store.reader, bigIdNode)).toBe('9007199254740993');

      // 2. Dirty-Span 1-line diff on single scalar edit (preserves comments, trailing commas, BigInt, dup keys)
      const nameNode = findKey(store, store.reader.rootId, 'name');
      const editRes = buildEditScalarTransaction(store, nameNode, 'TypeTree vNext');
      expect(editRes.error).toBeUndefined();
      store.dispatch(editRes.tx!);

      const patchedText = decoder.decode(patchJsonDocument(store.reader, parsed.meta.style));
      expect(patchedText).toContain('// TypeTree vNext E2E JSONC fixture');
      expect(patchedText).toContain('/* Preserve BigInt precision and trailing commas */');
      expect(patchedText).toContain('"name": "TypeTree vNext"');
      expect(patchedText).toContain('9007199254740993');
      expect(patchedText).toContain('"alias": "Gson"');
      expect(patchedText).toContain('"alias": "TypeTree",');

      // Verify invalid number edit is strictly blocked
      const invalidNum = buildEditScalarTransaction(store, bigIdNode, '429a0');
      expect(invalidNum.tx).toBeNull();
      expect(invalidNum.error).toBeTruthy();

      // 3. LayoutArena renders entire document cleanly with zero throws
      const describer = createJsonNodeDescriber({ viewState });
      const arena = new LayoutArena();
      arena.compute(store.reader, describer, { store });
      expect(arena.contentSize.width).toBeGreaterThan(200);
      expect(arena.contentSize.height).toBeGreaterThan(150);

      // 4. Inline ErrorNode repair + Undo (parser preserved `[1, 2, <ErrorNode>]`!)
      const brokenId = parsed.meta.errorNodeIds[0]!;
      const repairTx = buildRepairErrorNodeTransaction(store, brokenId, '3');
      expect(repairTx).not.toBeNull();
      store.dispatch(repairTx!);
      const repairedVal = findKey(store, store.reader.rootId, 'broken');
      expect(materializeJsonValue(store.reader, repairedVal)).toEqual([1, 2, 3]);
      expect(store.history.undo()).toBe(true);
      expect(store.reader.kind(brokenId)).toBe(NodeKind.Error);

      // 5. Schema validation catches missing required `tier` on services[1]
      const issues = schemaProvider.validate(store.reader);
      expect(issues.some((i) => i.message.includes('tier'))).toBe(true);

      // 6. Tabular ghost cell insert fixes missing `tier`, Undo returns to ghost
      const servicesId = findKey(store, store.reader.rootId, 'services');
      const row1 = childIdsOf(store.reader, servicesId)[1]!;
      const ghostTx = buildGhostCellInsertTransaction(store, row1, 'tier', 'core');
      expect(ghostTx).not.toBeNull();
      store.dispatch(ghostTx!);
      const tableMetaAfterGhost = buildJsonDataTableMeta(store.reader, servicesId, { viewState });
      expect(tableMetaAfterGhost.isGhostCell?.(row1, 'tier')).toBe(false);
      expect(store.history.undo()).toBe(true);
      const tableMetaReverted = buildJsonDataTableMeta(store.reader, servicesId, { viewState });
      expect(tableMetaReverted.isGhostCell?.(row1, 'tier')).toBe(true);

      // 7. JSONPath query & IR search
      const jp = queryJsonPath(store.reader, '$.services[?(@.latencyMs > 20)]');
      expect(jp.error).toBeUndefined();
      expect(jp.matches).toHaveLength(2);
      const searchHits = searchJsonDocument(store.reader, 'gateway');
      expect(searchHits.length).toBeGreaterThanOrEqual(1);

      // 8. Single-step atomic `(` Restruct + Undo on matrix rows
      const matrixId = findKey(store, store.reader.rootId, 'matrix');
      const matrixRows = childIdsOf(store.reader, matrixId);
      const scaleTx = buildMatrixScaleTransaction(store, viewState, matrixRows, 2);
      store.dispatch(scaleTx!);
      expect(viewState.getMatrixColumns(matrixRows[0]!)).toBe(2);
      expect(viewState.getMatrixColumns(matrixRows[1]!)).toBe(2);
      const rrTx = buildRestructRowsTransaction(store, matrixId, 2, 3);
      expect(rrTx).not.toBeNull();
      store.dispatch(rrTx!);
      expect(store.reader.childCount(matrixId)).toBe(3);
      expect(viewState.getMatrixColumns(matrixId)).toBe(2);
      expect(store.history.undo()).toBe(true);
      expect(store.reader.childCount(matrixId)).toBe(2);
      expect(store.getViewState(matrixId, VIEW_KEY_MATRIX_COLS)).toBe(3);

      const row0Cells = childIdsOf(store.reader, matrixRows[0]!);
      const restructTx = buildRestructTransaction(
        store,
        {
          type: 'nodes',
          anchorId: row0Cells[0]!,
          focusId: row0Cells[1]!,
          nodeIds: [row0Cells[0]!, row0Cells[1]!],
        },
        'array',
      );
      store.dispatch(restructTx!);
      expect(store.reader.childCount(matrixRows[0]!)).toBe(2);
      expect(store.history.undo()).toBe(true);
      expect(store.reader.childCount(matrixRows[0]!)).toBe(3);

      // 9. JS Transform on selected cells + 1-step Undo
      const row0 = childIdsOf(store.reader, servicesId)[0]!;
      const row2 = childIdsOf(store.reader, servicesId)[2]!;
      const row0Lat = findKey(store, row0, 'latencyMs');
      const row2Lat = findKey(store, row2, 'latencyMs');
      const jsRes = buildJsTransformTransaction(
        store,
        {
          type: 'nodes',
          anchorId: row0Lat,
          focusId: row2Lat,
          nodeIds: [row0Lat, row2Lat],
        },
        'v * 2',
      );
      expect(jsRes.error).toBeUndefined();
      expect(jsRes.transformedCount).toBe(2);
      store.dispatch(jsRes.tx!);
      expect(readJsonNumberRaw(store.reader, row0Lat)).toBe('24');
      expect(readJsonNumberRaw(store.reader, row2Lat)).toBe('62');
      expect(store.history.undo()).toBe(true);
      expect(readJsonNumberRaw(store.reader, row0Lat)).toBe('12');
      expect(readJsonNumberRaw(store.reader, row2Lat)).toBe('31');

      // 10. Sorted discrete row delete + 1-step Undo exact positions
      const delTx = buildDiscreteRowDeleteTransaction(store, servicesId, [row2, row0]);
      store.dispatch(delTx!);
      expect(store.reader.childCount(servicesId)).toBe(1);
      expect(store.history.undo()).toBe(true);
      expect(childIdsOf(store.reader, servicesId)).toEqual([row0, row1, row2]);

      // 11. Column rename conflict detection + overwrite + Undo
      expect(detectColumnRenameConflicts(store.reader, servicesId, 'service', 'tier')).toEqual([
        row0,
        row2,
      ]);
      const renameTx = buildRenameColumnTransaction(
        store,
        servicesId,
        'service',
        'tier',
        'overwrite',
      );
      store.dispatch(renameTx!);
      expect(readJsonString(store.reader, findKey(store, row0, 'tier'))).toBe('gateway');
      expect(store.history.undo()).toBe(true);
      expect(readJsonString(store.reader, findKey(store, row0, 'service'))).toBe('gateway');

      // 12. Codec plugin detect & format
      expect(jsonCodecPlugin.detect?.(encoder.encode(SAMPLE_JSONC), 'config.jsonc')).toBeGreaterThan(
        0.5,
      );
      expect(store.reader.rootId).not.toBe(NONE_ID);

      mounted.dispose();
    } finally {
      unregister();
    }
  });

  it('registers json/jsonc editor languages and JSON/NDJSON/Markdown table exporters', () => {
    const rootCtx = new Context('json-facets');
    const facets = new FacetRegistry();
    const i18n = new I18nRegistry('en-US');
    const focus = new FocusStack();
    rootCtx.provideService(FacetRegistryKey, facets);
    rootCtx.provideService(I18nRegistryKey, i18n);
    rootCtx.provideService(FocusStackKey, focus);
    const mounted = createJsonPluginExtension().mount(rootCtx);

    const languages = facets.queryGlobal(EditorLanguageFacet);
    expect(languages.map((lang) => lang.id).sort()).toEqual(['json', 'jsonc']);
    for (const language of languages) {
      expect(language.builtinMonacoLanguage).toBe('json');
      expect(language.monarchTokensProvider).toBeDefined();
    }
    const jsonContribution = languages.find((lang) => lang.id === 'json');
    expect(jsonContribution?.extensions).toContain('.json');
    expect(
      languages.find((lang) => lang.id === 'jsonc')?.extensions,
    ).toContain('.jsonc');

    const exporters = facets.queryGlobal(TableExporterFacet);
    expect(exporters.map((exporter) => exporter.order)).toEqual([30, 40, 50]);

    const source =
      '[{"name":"Ada","age":36},{"name":"Bob","age":41}]';
    const parsed = parseJsoncWithMeta(encoder.encode(source));
    const reader = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    ).reader;
    const rootId = reader.rootId;
    const rowIds = Array.from(reader.childrenOf(rootId));
    const ctx = {
      reader,
      tableId: rootId,
      columns: [
        { key: 'name', title: 'Name' },
        { key: 'age', title: 'Age' },
      ],
      rowIds,
    };
    expect(exporters[0]!.exportTable(ctx)).toBe(
      JSON.stringify(
        [
          { name: 'Ada', age: 36 },
          { name: 'Bob', age: 41 },
        ],
        null,
        2,
      ),
    );
    expect(exporters[1]!.exportTable(ctx)).toBe(
      '{"name":"Ada","age":36}\n{"name":"Bob","age":41}',
    );
    expect(exporters[2]!.exportTable(ctx)).toBe(
      '| Name | Age |\n| --- | --- |\n| Ada | 36 |\n| Bob | 41 |',
    );
    expect(mounted.capabilities.editorLanguages).toBe(2);
    expect(mounted.capabilities.exporters).toBe(3);
    mounted.dispose();
    expect(facets.queryGlobal(EditorLanguageFacet)).toEqual([]);
    expect(facets.queryGlobal(TableExporterFacet)).toEqual([]);
  });
});
