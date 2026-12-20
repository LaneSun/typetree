import {
  CodecServiceKey,
  DocStoreKey,
  SchemaServiceKey,
  defineExtension,
  type ExtensionAPI,
  type ExtensionDefinition,
} from '@typetree/plugin-sdk';
import {
  JsonViewStateKey,
  type JsonViewStateStore,
} from './contracts.js';
import { jsonCodecPlugin } from './codec/index.js';
import {
  ALL_JSON_LENSES,
  attachViewStateToStore,
  createJsonViewStateStore,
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
  BUILTIN_SCHEMA_CATALOG,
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

export function createJsonPluginExtension(
  options: JsonPluginExtensionOptions = {},
): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-json',
    version: '2.0.0-alpha.0',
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

      // 2. Lenses (Block / Matrix / Table / Raw)
      for (const lens of ALL_JSON_LENSES) {
        api.registerLens(lens);
      }

      // 3. Schema Provider (Draft-07 / 2020-12)
      const getSchema =
        options.getActiveSchema ??
        (() => BUILTIN_SCHEMA_CATALOG[0]?.schema ?? null);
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
