import 'monaco-editor/features/codicon/register.js';
import 'monaco-editor/editor/browser/widget/codeEditor/codeEditorWidget.js';
import 'monaco-editor/features/find/register.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/format/browser/formatActions.js';
import 'monaco-editor/editor/contrib/gotoError/browser/gotoError.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/editor/contrib/indentation/browser/indentation.js';
import 'monaco-editor/editor/contrib/lineSelection/browser/lineSelection.js';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/editor/contrib/smartSelect/browser/smartSelect.js';
import 'monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollContribution.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestInlineCompletions.js';
import 'monaco-editor/editor/contrib/tokenization/browser/tokenization.js';
import 'monaco-editor/editor/contrib/unicodeHighlighter/browser/unicodeHighlighter.js';
import 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import './monaco-overrides.css';
import {
  registerMonacoLanguageContributions,
  type MonacoLanguageRegistration,
} from './monaco-languages.js';
import {
  TYPETREE_MONACO_DARK_THEME,
  TYPETREE_MONACO_LIGHT_THEME,
  buildTypeTreeMonacoThemeData,
} from './monaco-themes.js';

export type MonacoApi = typeof monaco;
export type MonacoJsonDefaults = typeof import('monaco-editor/languages/features/json/register.js').jsonDefaults;

export interface LoadedMonacoRuntime {
  readonly monaco: MonacoApi;
  readonly jsonDefaults: MonacoJsonDefaults | null;
  getJsonDefaults(): MonacoJsonDefaults | null;
  ensureJsonLanguage(): Promise<MonacoJsonDefaults>;
}

type WorkerConstructor = new () => Worker;

let configured = false;
let jsonDefaultsRef: MonacoJsonDefaults | null = null;
let jsonLanguagePromise: Promise<MonacoJsonDefaults> | null = null;
let jsonWorkerCtor: WorkerConstructor | null = null;
let jsonWorkerPromise: Promise<WorkerConstructor | null> | null = null;
let runtimeRef: LoadedMonacoRuntime | null = null;

const DEFAULT_JSON_DIAGNOSTICS_OPTIONS = {
  validate: true,
  allowComments: true,
  trailingCommas: 'ignore' as const,
  enableSchemaRequest: false,
  schemas: [],
};

const DEFAULT_JSON_MODE_CONFIGURATION = {
  documentFormattingEdits: true,
  documentRangeFormattingEdits: true,
  completionItems: true,
  hovers: true,
  documentSymbols: true,
  tokens: true,
  colors: true,
  foldingRanges: true,
  diagnostics: true,
  selectionRanges: true,
};

function loadJsonWorkerConstructor(): Promise<WorkerConstructor | null> {
  if (jsonWorkerCtor !== null) return Promise.resolve(jsonWorkerCtor);
  if (jsonWorkerPromise === null) {
    jsonWorkerPromise = import('monaco-editor/language/json/json.worker.js?worker')
      .then((module) => {
        const ctor = (module as { readonly default?: unknown }).default;
        if (typeof ctor === 'function') {
          jsonWorkerCtor = ctor as WorkerConstructor;
          return jsonWorkerCtor;
        }
        return null;
      })
      .catch(() => null);
  }
  return jsonWorkerPromise;
}

function configureDefaultJsonLanguage(
  defaults: MonacoJsonDefaults,
): void {
  try {
    if (typeof defaults.setModeConfiguration === 'function') {
      defaults.setModeConfiguration(DEFAULT_JSON_MODE_CONFIGURATION);
    }
  } catch {
    // Preserve the built-in completion/hover defaults on partial environments.
  }
  defaults.setDiagnosticsOptions(DEFAULT_JSON_DIAGNOSTICS_OPTIONS);
}

function ensureJsonLanguage(): Promise<MonacoJsonDefaults> {
  if (jsonDefaultsRef !== null) return Promise.resolve(jsonDefaultsRef);
  if (jsonLanguagePromise === null) {
    jsonLanguagePromise = Promise.all([
      import('monaco-editor/languages/features/json/register.js'),
      loadJsonWorkerConstructor(),
    ])
      .then(([jsonModule]) => {
        const defaults = jsonModule.jsonDefaults;
        configureDefaultJsonLanguage(defaults);
        jsonDefaultsRef = defaults;
        return defaults;
      })
      .catch((error: unknown) => {
        jsonLanguagePromise = null;
        throw error;
      });
  }
  return jsonLanguagePromise;
}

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
        if (label === 'json' && jsonWorkerCtor !== null) {
          return new jsonWorkerCtor();
        }
        if (label === 'json') {
          void loadJsonWorkerConstructor();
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
}

export function getMonacoRuntime(): LoadedMonacoRuntime {
  ensureMonacoEnvironment();
  if (runtimeRef === null) {
    runtimeRef = {
      monaco,
      get jsonDefaults(): MonacoJsonDefaults | null {
        return jsonDefaultsRef;
      },
      getJsonDefaults(): MonacoJsonDefaults | null {
        return jsonDefaultsRef;
      },
      ensureJsonLanguage,
    };
  }
  return runtimeRef;
}

export async function registerMonacoLanguages(
  runtime: LoadedMonacoRuntime,
  languages: readonly MonacoLanguageRegistration[],
): Promise<void> {
  if (
    languages.some(
      (language) => language.builtinMonacoLanguage === 'json',
    )
  ) {
    await runtime.ensureJsonLanguage();
  }
  await registerMonacoLanguageContributions(runtime, languages);
}

export {
  registerMonacoLanguageContributions,
  type MonacoLanguageConfiguration,
  type MonacoLanguageMonarchTokensProvider,
  type MonacoLanguageRegistration,
  type MonacoLanguageRegistrationDisposer,
  type MonacoLanguageRuntime,
} from './monaco-languages.js';
