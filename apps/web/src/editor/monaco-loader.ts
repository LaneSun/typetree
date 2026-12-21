import 'monaco-editor/features/register.all.js';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register.js';
import 'monaco-editor/languages/definitions/yaml/register.js';
import 'monaco-editor/languages/definitions/xml/register.js';
import 'monaco-editor/languages/definitions/ini/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import './monaco-overrides.css';
import {
  TYPETREE_MONACO_DARK_THEME,
  TYPETREE_MONACO_LIGHT_THEME,
  buildTypeTreeMonacoThemeData,
} from './monaco-themes.js';

export type MonacoApi = typeof monaco;
export type MonacoJsonDefaults = typeof jsonDefaults;

export interface LoadedMonacoRuntime {
  readonly monaco: MonacoApi;
  readonly jsonDefaults: MonacoJsonDefaults;
}

let configured = false;

function ensureMonacoEnvironment(): void {
  if (configured) return;
  configured = true;

  const globalObj = globalThis as typeof globalThis & {
    MonacoEnvironment?: {
      getWorker?: (moduleId: string, label: string) => Worker;
    };
  };

  if (globalObj.MonacoEnvironment?.getWorker === undefined) {
    globalObj.MonacoEnvironment = {
      getWorker(_moduleId: string, label: string): Worker {
        if (label === 'json') {
          return new JsonWorker();
        }
        return new EditorWorker();
      },
    };
  }

  monaco.editor.defineTheme(
    TYPETREE_MONACO_DARK_THEME,
    buildTypeTreeMonacoThemeData('dark'),
  );
  monaco.editor.defineTheme(
    TYPETREE_MONACO_LIGHT_THEME,
    buildTypeTreeMonacoThemeData('light'),
  );

  jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    trailingCommas: 'ignore',
    enableSchemaRequest: false,
    schemas: [],
  });
}

export function getMonacoRuntime(): LoadedMonacoRuntime {
  ensureMonacoEnvironment();
  return { monaco, jsonDefaults };
}
