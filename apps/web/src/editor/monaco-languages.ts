import type * as MonacoTypes from 'monaco-editor/editor/editor.api.js';

export type MonacoApi = typeof MonacoTypes;

export type MonacoLanguageMonarchTokensProvider =
  | Record<string, unknown>
  | MonacoTypes.languages.IMonarchLanguage
  | null;

export type MonacoLanguageConfiguration =
  | Record<string, unknown>
  | MonacoTypes.languages.LanguageConfiguration
  | null;

export type MonacoLanguageRegistrationDisposer =
  | void
  | (() => void)
  | { dispose(): void }
  | null
  | undefined;

export interface MonacoLanguageRegistration {
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly extensions?: readonly string[];
  readonly mimeTypes?: readonly string[];
  readonly monarchTokensProvider?: MonacoLanguageMonarchTokensProvider;
  readonly configuration?: MonacoLanguageConfiguration;
  readonly builtinMonacoLanguage?: string | null;
  readonly registerWithMonaco?: (
    monaco: MonacoApi,
  ) => MonacoLanguageRegistrationDisposer;
}

export interface MonacoLanguageRuntime {
  readonly monaco: MonacoApi;
  ensureJsonLanguage(): Promise<unknown>;
}

interface DisposableLike {
  dispose(): void;
}

interface RegisteredLanguageEntry {
  source: MonacoLanguageRegistration;
  pointDisposable: DisposableLike | null;
  customDisposables: DisposableLike[];
}

interface RuntimeLanguageState {
  readonly entries: Map<string, RegisteredLanguageEntry>;
  readonly retainedPointIds: Set<string>;
}

const runtimeLanguageStates = new WeakMap<object, RuntimeLanguageState>();

function getRuntimeState(runtime: MonacoLanguageRuntime): RuntimeLanguageState {
  let state = runtimeLanguageStates.get(runtime);
  if (state === undefined) {
    state = {
      entries: new Map<string, RegisteredLanguageEntry>(),
      retainedPointIds: new Set<string>(),
    };
    runtimeLanguageStates.set(runtime, state);
  }
  return state;
}

function toDisposable(value: unknown): DisposableLike | null {
  if (typeof value === 'function') {
    return {
      dispose(): void {
        (value as () => void)();
      },
    };
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { dispose?: unknown }).dispose === 'function'
  ) {
    return value as DisposableLike;
  }
  return null;
}

function safeDispose(disposable: DisposableLike | null): void {
  if (disposable === null) return;
  try {
    disposable.dispose();
  } catch {
    // Disposal must remain best-effort and must never leak subsequent entries.
  }
}

function isBuiltinJsonLanguage(
  language: MonacoLanguageRegistration,
): boolean {
  return language.builtinMonacoLanguage === 'json';
}

function shouldRegisterLanguagePoint(
  language: MonacoLanguageRegistration,
): boolean {
  // The built-in JSON language registers its own `json` language point as
  // part of the lazily loaded register.js module.
  if (isBuiltinJsonLanguage(language) && language.id === 'json') {
    return false;
  }
  return true;
}

function registerLanguagePoint(
  monaco: MonacoApi,
  language: MonacoLanguageRegistration,
  state: RuntimeLanguageState,
): DisposableLike | null {
  if (!shouldRegisterLanguagePoint(language)) return null;
  if (state.retainedPointIds.has(language.id)) return null;

  const point: MonacoTypes.languages.ILanguageExtensionPoint = {
    id: language.id,
  };
  if (language.aliases !== undefined && language.aliases.length > 0) {
    point.aliases = [...language.aliases];
  }
  if (language.extensions !== undefined && language.extensions.length > 0) {
    point.extensions = [...language.extensions];
  }
  if (language.mimeTypes !== undefined && language.mimeTypes.length > 0) {
    point.mimetypes = [...language.mimeTypes];
  }

  const raw = (
    monaco.languages.register as (
      descriptor: MonacoTypes.languages.ILanguageExtensionPoint,
    ) => unknown
  )(point);
  const disposable = toDisposable(raw);
  if (disposable === null) {
    // The standalone Monaco API returns void for language registration, so the
    // language point cannot be removed from ModesRegistry. Remember it so a
    // later re-registration does not push duplicate entries.
    state.retainedPointIds.add(language.id);
  }
  return disposable;
}

function installCustomLanguageHooks(
  monaco: MonacoApi,
  language: MonacoLanguageRegistration,
  builtinJsonReady: boolean,
): DisposableLike[] {
  const disposables: DisposableLike[] = [];
  const skipBuiltinJsonOverrides =
    builtinJsonReady && isBuiltinJsonLanguage(language) && language.id === 'json';
  try {
    if (
      !skipBuiltinJsonOverrides &&
      language.monarchTokensProvider !== undefined &&
      language.monarchTokensProvider !== null
    ) {
      const raw = monaco.languages.setMonarchTokensProvider(
        language.id,
        language.monarchTokensProvider as MonacoTypes.languages.IMonarchLanguage,
      );
      const disposable = toDisposable(raw);
      if (disposable !== null) disposables.push(disposable);
    }
    if (
      !skipBuiltinJsonOverrides &&
      language.configuration !== undefined &&
      language.configuration !== null
    ) {
      const raw = monaco.languages.setLanguageConfiguration(
        language.id,
        language.configuration as MonacoTypes.languages.LanguageConfiguration,
      );
      const disposable = toDisposable(raw);
      if (disposable !== null) disposables.push(disposable);
    }
    if (typeof language.registerWithMonaco === 'function') {
      const raw = language.registerWithMonaco(monaco);
      const disposable = toDisposable(raw);
      if (disposable !== null) disposables.push(disposable);
    }
  } catch (error) {
    for (const disposable of disposables) safeDispose(disposable);
    throw error;
  }
  return disposables;
}

function disposeEntry(entry: RegisteredLanguageEntry): void {
  safeDispose(entry.pointDisposable);
  entry.pointDisposable = null;
  for (const disposable of entry.customDisposables.splice(0)) {
    safeDispose(disposable);
  }
}

export async function registerMonacoLanguageContributions(
  runtime: MonacoLanguageRuntime,
  languages: readonly MonacoLanguageRegistration[],
  builtinJsonReady = false,
): Promise<void> {
  const monaco = runtime.monaco;
  const state = getRuntimeState(runtime);
  const nextIds = new Set<string>();

  for (const language of languages) {
    if (typeof language.id !== 'string' || language.id.length === 0) continue;
    if (nextIds.has(language.id)) {
      // Duplicate IDs in a single sync: replace the earlier contribution.
      const duplicate = state.entries.get(language.id);
      if (duplicate !== undefined) {
        disposeEntry(duplicate);
        state.entries.delete(language.id);
      }
    }
    nextIds.add(language.id);

    const existing = state.entries.get(language.id);
    if (existing !== undefined && existing.source === language) {
      continue;
    }

    if (existing !== undefined) {
      disposeEntry(existing);
    }

    let pointDisposable: DisposableLike | null = null;
    let customDisposables: DisposableLike[] = [];
    try {
      pointDisposable = registerLanguagePoint(monaco, language, state);
      customDisposables = installCustomLanguageHooks(
        monaco,
        language,
        builtinJsonReady,
      );
    } catch (error) {
      safeDispose(pointDisposable);
      for (const disposable of customDisposables) safeDispose(disposable);
      state.entries.delete(language.id);
      throw error;
    }

    state.entries.set(language.id, {
      source: language,
      pointDisposable,
      customDisposables,
    });
  }

  for (const [id, entry] of [...state.entries.entries()]) {
    if (nextIds.has(id)) continue;
    disposeEntry(entry);
    state.entries.delete(id);
  }
}

export async function registerMonacoLanguages(
  runtime: MonacoLanguageRuntime,
  languages: readonly MonacoLanguageRegistration[],
): Promise<void> {
  let builtinJsonReady = false;
  if (languages.some((language) => isBuiltinJsonLanguage(language))) {
    try {
      await runtime.ensureJsonLanguage();
      builtinJsonReady = true;
    } catch {
      builtinJsonReady = false;
    }
  }
  await registerMonacoLanguageContributions(runtime, languages, builtinJsonReady);
}
