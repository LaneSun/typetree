import { NONE_ID, NodeKind, type NodeId } from '@typetree/core';
import type { DataTableMeta } from '@typetree/layout-renderer';
import {
  CodecServiceKey,
  DocStoreKey,
  SchemaServiceKey,
  defineExtension,
  type ExtensionAPI,
  type ExtensionDefinition,
  type TableExportContext,
} from '@typetree/plugin-sdk';
import {
  JsonViewStateKey,
  mappingPairsOf,
  readJsonKey,
  type JsonViewStateStore,
} from './contracts.js';
import { jsonCodecPlugin } from './codec/index.js';
import {
  ALL_JSON_LENSES,
  TABLE_COMMENT_COL,
  TABLE_INDEX_COL,
  TABLE_MAP_KEY_COL,
  TABLE_TYPE_COL,
  TABLE_VALUE_COL,
  attachViewStateToStore,
  conciseJsonTypeLabel,
  createJsonViewStateStore,
  exportTableToJson,
  exportTableToMarkdown,
  exportTableToNdjson,
} from './lenses/index.js';
import {
  JSON_I18N_EN,
  JSON_I18N_ZH,
  JSON_KEYMAP_BINDINGS,
  createJsonCommands,
  jsonJsTransformPlugin,
  type JsonCommandDeps,
} from './editing/index.js';
import {
  SchemaRegistryCache,
  createJsonSchemaProvider,
} from './schema/index.js';

export * from './contracts.js';
export * from './codec/index.js';
export * from './lenses/index.js';
export * from './editing/index.js';
export * from './schema/index.js';

export interface JsonPluginExtensionOptions {
  readonly viewState?: JsonViewStateStore;
  readonly getActiveSchema?: () => Record<string, unknown> | null;
  readonly commandDeps?: JsonCommandDeps;
  readonly schemaCache?: SchemaRegistryCache;
}

function createJsonMonarchTokens(): Record<string, unknown> {
  return {
    defaultToken: '',
    tokenPostfix: '.json',
    ignoreCase: false,
    brackets: [
      { open: '{', close: '}', token: 'delimiter.bracket.json' },
      { open: '[', close: ']', token: 'delimiter.array.json' },
    ],
    tokenizer: {
      root: [
        [/\/\/.*$/, 'comment.line'],
        [/\/\*/, 'comment.block', '@comment'],
        [/\s+/, ''],
        [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'string.key.json'],
        [/"(?:[^"\\]|\\.)*"/, 'string.value.json'],
        [/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number.json'],
        [/\b(?:true|false|null)\b/, 'keyword.json'],
        [/{|}/, 'delimiter.bracket.json'],
        [/\[|\]/, 'delimiter.array.json'],
        [/[:,]/, 'delimiter.json'],
      ],
      comment: [
        [/[^*/]+/, 'comment.block'],
        [/\*\//, 'comment.block', '@pop'],
        [/[/*]/, 'comment.block'],
      ],
    },
  };
}

function createJsonTableMeta(ctx: TableExportContext): DataTableMeta {
  const reader = ctx.reader;
  const parentKeyByRow = new Map<NodeId, NodeId | undefined>();
  const findParentKeyNode = (rowId: NodeId): NodeId | undefined => {
    if (parentKeyByRow.has(rowId)) return parentKeyByRow.get(rowId);
    let found: NodeId | undefined;
    const parentId = reader.parent(rowId);
    if (parentId !== NONE_ID && reader.exists(parentId)) {
      for (const pair of mappingPairsOf(reader, parentId)) {
        if (pair.valueId === rowId) {
          found = pair.keyId;
          break;
        }
      }
    }
    parentKeyByRow.set(rowId, found);
    return found;
  };

  const rowIndexById = new Map<NodeId, number>();
  for (let i = 0; i < ctx.rowIds.length; i += 1) {
    rowIndexById.set(ctx.rowIds[i]!, i);
  }

  const lookupMappingKey = (objId: NodeId, key: string): NodeId | undefined => {
    let keyId = reader.firstChild(objId);
    while (keyId !== NONE_ID) {
      const valueId = reader.nextSibling(keyId);
      if (valueId === NONE_ID) break;
      if (readJsonKey(reader, keyId) === key) return valueId;
      keyId = reader.nextSibling(valueId);
    }
    return undefined;
  };

  const getCellNodeId = (
    rowId: NodeId,
    colKey: string,
  ): NodeId | undefined => {
    if (colKey === TABLE_MAP_KEY_COL) return findParentKeyNode(rowId);
    if (colKey === TABLE_VALUE_COL) return rowId;
    if (
      colKey === TABLE_INDEX_COL ||
      colKey === TABLE_TYPE_COL ||
      colKey === TABLE_COMMENT_COL
    ) {
      return undefined;
    }
    const rowKind = reader.kind(rowId);
    if (rowKind === NodeKind.Mapping) {
      const direct = lookupMappingKey(rowId, colKey);
      if (direct !== undefined) return direct;
      if (colKey.includes('.')) {
        let cur: NodeId = rowId;
        for (const seg of colKey.split('.')) {
          if (reader.kind(cur) !== NodeKind.Mapping) return undefined;
          const next = lookupMappingKey(cur, seg);
          if (next === undefined) return undefined;
          cur = next;
        }
        return cur;
      }
      return undefined;
    }
    if (rowKind === NodeKind.Sequence) {
      const index = Number(colKey);
      if (Number.isInteger(index) && index >= 0) {
        const child = reader.childAt(rowId, index);
        return child === NONE_ID ? undefined : child;
      }
    }
    return undefined;
  };

  const getCellText = (rowId: NodeId, colKey: string): string => {
    if (colKey === TABLE_INDEX_COL) {
      return String(rowIndexById.get(rowId) ?? '');
    }
    if (colKey === TABLE_TYPE_COL) {
      return conciseJsonTypeLabel(reader, rowId);
    }
    return '';
  };

  return {
    columns: ctx.columns.map((col) => ({
      key: col.key,
      title: col.title,
    })),
    rowIds: ctx.rowIds,
    totalRows: ctx.rowIds.length,
    getCellNodeId: ctx.getCellNodeId ?? getCellNodeId,
    getCellText: ctx.getCellText ?? getCellText,
    ...(ctx.isGhostCell !== undefined
      ? { isGhostCell: ctx.isGhostCell }
      : {}),
  };
}

export function createJsonPluginExtension(
  options: JsonPluginExtensionOptions = {},
): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-json',
    version: '2.0.0-alpha.1',
    activate(api: ExtensionAPI): void {
      const viewState = options.viewState ?? createJsonViewStateStore();
      api.provideService(JsonViewStateKey, viewState);

      const store = api.ctx.getService(DocStoreKey);
      if (store !== undefined) {
        api.effect(attachViewStateToStore(store, viewState));
      }

      // 1. Codec
      api.registerCodec(jsonCodecPlugin);
      api.provideService(CodecServiceKey, jsonCodecPlugin);

      // Editor language contributions (Monarch fallback + shared JSON Monaco language)
      api.registerEditorLanguage({
        id: 'json',
        aliases: ['json'],
        extensions: ['.json', '.geojson', '.webmanifest'],
        mimeTypes: [
          'application/json',
          'application/geo+json',
          'application/manifest+json',
        ],
        configuration: {
          comments: { lineComment: '//', blockComment: ['/*', '*/'] },
        },
        builtinMonacoLanguage: 'json',
        monarchTokensProvider: createJsonMonarchTokens(),
      });
      api.registerEditorLanguage({
        id: 'jsonc',
        aliases: ['jsonc'],
        extensions: ['.jsonc'],
        mimeTypes: ['application/jsonc', 'application/json'],
        configuration: {
          comments: { lineComment: '//', blockComment: ['/*', '*/'] },
        },
        builtinMonacoLanguage: 'json',
        monarchTokensProvider: createJsonMonarchTokens(),
      });

      // Tabular table exporters
      api.registerTableExporter({
        id: 'typetree.tableExporter.json',
        label: 'JSON',
        extension: '.json',
        mimeType: 'application/json',
        order: 30,
        exportTable(ctx: TableExportContext): string {
          return exportTableToJson(
            ctx.reader,
            createJsonTableMeta(ctx),
          );
        },
      });
      api.registerTableExporter({
        id: 'typetree.tableExporter.ndjson',
        label: 'NDJSON',
        extension: '.ndjson',
        mimeType: 'application/x-ndjson',
        order: 40,
        exportTable(ctx: TableExportContext): string {
          return exportTableToNdjson(
            ctx.reader,
            createJsonTableMeta(ctx),
          );
        },
      });
      api.registerTableExporter({
        id: 'typetree.tableExporter.markdown',
        label: 'Markdown',
        extension: '.md',
        mimeType: 'text/markdown',
        order: 50,
        exportTable(ctx: TableExportContext): string {
          return exportTableToMarkdown(
            ctx.reader,
            createJsonTableMeta(ctx),
          );
        },
      });

      // 2. Lenses (Block / Matrix / Table / Raw)
      for (const lens of ALL_JSON_LENSES) {
        api.registerLens(lens);
      }

      // 3. Schema Provider (Draft-07 / 2020-12)
      const getSchema = options.getActiveSchema ?? (() => null);
      const schemaProvider = createJsonSchemaProvider(getSchema);
      api.registerSchema(schemaProvider);
      api.provideService(SchemaServiceKey, schemaProvider);

      // 4. Transform Plugin (JS Expression Transform)
      api.registerTransform(jsonJsTransformPlugin);

      // 5. Commands & Keymaps
      const commands = createJsonCommands(options.commandDeps);
      for (const command of commands) {
        api.registerCommand(command);
      }
      for (const binding of JSON_KEYMAP_BINDINGS) {
        api.registerKeymap(binding);
      }

      // 6. Bilingual i18n
      api.registerI18n('zh-CN', JSON_I18N_ZH);
      api.registerI18n('en-US', JSON_I18N_EN);
    },
  });
}

export const jsonPluginExtension: ExtensionDefinition =
  createJsonPluginExtension();
