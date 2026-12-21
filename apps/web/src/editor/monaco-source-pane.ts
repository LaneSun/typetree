import type * as MonacoTypes from 'monaco-editor/editor/editor.api.js';
import type { LoadedMonacoRuntime } from './monaco-loader.js';
import {
  registerMonacoLanguages,
  type MonacoLanguageRegistration,
} from './monaco-languages.js';
import {
  resolveMonacoLanguageId,
  resolveMonacoModelExtension,
  resolveMonacoThemeName,
  type SourceEditorLanguage,
} from './monaco-themes.js';

export interface MonacoCursorPosition {
  readonly line: number;
  readonly column: number;
}

export interface MonacoDiagnosticMarker {
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
  readonly code?: string;
}

export interface MonacoSourcePaneOptions {
  readonly doc: Document;
  readonly initialThemeMode: 'dark' | 'light';
  readonly initialFontSizePx: number;
  readonly initialLineHeightPx: number;
  readonly initialFontMono?: string;
  readonly initialLanguage?: SourceEditorLanguage;
  readonly onInput?: (value: string) => void;
  readonly onSubmit?: (value: string) => void;
  readonly onCursorChange?: (pos: MonacoCursorPosition) => void;
  readonly onFormatRequest?: () => void;
}

export interface MonacoSourcePane {
  readonly element: HTMLDivElement;
  value: string;
  language: SourceEditorLanguage;
  readonly cursorPosition: MonacoCursorPosition;
  readonly isLoaded: boolean;
  setActiveTab(
    tabId: string,
    text?: string,
    language?: SourceEditorLanguage,
  ): void;
  disposeTab(tabId: string): void;
  setVisible(visible: boolean): void;
  syncThemeAndTypography(
    mode: 'dark' | 'light',
    fontSizePx: number,
    lineHeightPx: number,
    fontMono?: string,
  ): void;
  syncSchema(
    schema: Record<string, unknown> | null,
    schemaUri: string | null,
  ): void;
  syncLanguages(languages: readonly MonacoLanguageRegistration[]): void;
  setDiagnosticsMarkers(
    owner: string,
    markers: readonly MonacoDiagnosticMarker[],
  ): void;
  focus(): void;
  hasFocus(): boolean;
  setSelectionRange(startOffset: number, endOffset: number): void;
  revealLine(lineNumber: number, column?: number): void;
  openFind(replace?: boolean): void;
  setWordWrap(enabled: boolean): void;
  getWordWrap(): boolean;
  setMinimap(enabled: boolean): void;
  getMinimap(): boolean;
  remeasureFonts(): void;
  layout(): void;
  dispose(): void;
}

export interface MinimalTextDiff {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly text: string;
}

export function computeMinimalTextDiff(
  prev: string,
  next: string,
): MinimalTextDiff | null {
  if (prev === next) return null;
  const prevLength = prev.length;
  const nextLength = next.length;
  const maxPrefix = Math.min(prevLength, nextLength);
  let prefix = 0;
  while (
    prefix < maxPrefix &&
    prev.charCodeAt(prefix) === next.charCodeAt(prefix)
  ) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = maxPrefix - prefix;
  while (
    suffix < maxSuffix &&
    prev.charCodeAt(prevLength - 1 - suffix) ===
      next.charCodeAt(nextLength - 1 - suffix)
  ) {
    suffix += 1;
  }
  return {
    startOffset: prefix,
    endOffset: prevLength - suffix,
    text: next.slice(prefix, nextLength - suffix),
  };
}

interface TabModelEntry {
  model: MonacoTypes.editor.ITextModel;
  viewState: MonacoTypes.editor.ICodeEditorViewState | null;
  language: SourceEditorLanguage;
}

interface BufferedTabState {
  value: string;
  language: SourceEditorLanguage;
}

let sharedRuntimePromise: Promise<LoadedMonacoRuntime> | null = null;

function loadMonacoRuntimeLazy(): Promise<LoadedMonacoRuntime> {
  if (sharedRuntimePromise === null) {
    sharedRuntimePromise = import('./monaco-loader.js').then((mod) =>
      mod.getMonacoRuntime(),
    );
  }
  return sharedRuntimePromise;
}

function canMountMonacoInEnvironment(doc: Document): boolean {
  const win = doc.defaultView;
  if (win === null || win === undefined) return false;
  if (typeof win.ResizeObserver === 'undefined') return false;
  if (typeof win.matchMedia !== 'function') return false;
  return true;
}

function cloneSchemaSafely(
  schema: Record<string, unknown>,
): Record<string, unknown> | null {
  try {
    return JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function buildModelUri(
  monaco: LoadedMonacoRuntime['monaco'],
  tabId: string,
  language: SourceEditorLanguage,
): MonacoTypes.Uri {
  const safeId = encodeURIComponent(tabId || 'default');
  const ext = resolveMonacoModelExtension(language);
  return monaco.Uri.parse(`inmemory://typetree/${safeId}.${ext}`);
}

export function createMonacoSourcePane(
  options: MonacoSourcePaneOptions,
): MonacoSourcePane {
  const { doc } = options;

  const element = doc.createElement('div');
  element.className = 'tt-monaco-host';
  element.setAttribute('data-tt-monaco-pane', 'true');

  const surface = doc.createElement('div');
  surface.className = 'tt-monaco-surface';
  element.appendChild(surface);

  const loadingOverlay = doc.createElement('div');
  loadingOverlay.className = 'tt-monaco-loading';
  loadingOverlay.textContent = 'Loading Monaco Editor…';
  element.appendChild(loadingOverlay);

  let disposed = false;
  let visible = false;
  let loadingStarted = false;
  let runtime: LoadedMonacoRuntime | null = null;
  let editor: MonacoTypes.editor.IStandaloneCodeEditor | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let layoutRafId: number | null = null;
  let applyingExternalUpdate = false;

  let activeTabId = '__default__';
  let currentValue = '';
  let currentLanguage: SourceEditorLanguage = options.initialLanguage ?? 'jsonc';
  let currentThemeMode: 'dark' | 'light' = options.initialThemeMode;
  let currentFontSizePx = options.initialFontSizePx;
  let currentLineHeightPx = options.initialLineHeightPx;
  let currentFontMono =
    options.initialFontMono ?? "'JetBrains Mono', ui-monospace, monospace";
  let wordWrapEnabled = false;
  let minimapEnabled = false;
  let cursorPosition: MonacoCursorPosition = { line: 1, column: 1 };
  let activeSchema: Record<string, unknown> | null = null;
  let activeSchemaUri: string | null = null;
  let pendingSelectionRange: { readonly start: number; readonly end: number } | null =
    null;
  let pendingRevealLine: { readonly line: number; readonly column: number } | null =
    null;
  let pendingFocus = false;
  let syncedLanguages: readonly MonacoLanguageRegistration[] | null = null;
  let languageSyncSequence = 0;
  let languageSyncChain: Promise<void> = Promise.resolve();
  let diagnosticsRequestSequence = 0;
  let lastDiagnosticsConfigSig: string | null = null;
  let jsonModeConfigured = false;

  const tabModels = new Map<string, TabModelEntry>();
  const bufferedTabs = new Map<string, BufferedTabState>();
  const disposables: Array<{ dispose(): void }> = [];
  const markersByOwner = new Map<string, readonly MonacoDiagnosticMarker[]>();

  const getActiveTabBuffer = (): BufferedTabState => {
    let buf = bufferedTabs.get(activeTabId);
    if (buf === undefined) {
      buf = { value: currentValue, language: currentLanguage };
      bufferedTabs.set(activeTabId, buf);
    }
    return buf;
  };

  const applyDiagnosticsConfig = (): void => {
    if (runtime === null) return;
    const monacoLanguageId = resolveMonacoLanguageId(currentLanguage);
    if (monacoLanguageId !== 'json') return;

    const requestSequence = ++diagnosticsRequestSequence;
    const runtimeSnapshot = runtime;
    const wasJsonLoaded = runtimeSnapshot.getJsonDefaults() !== null;
    const isStrictJson = currentLanguage === 'json';
    const activeEntry = tabModels.get(activeTabId);
    const activeUriStr = activeEntry?.model.uri.toString();

    const schemas: Array<{
      uri: string;
      fileMatch: string[];
      schema: Record<string, unknown>;
    }> = [];
    if (activeSchema !== null && activeUriStr !== undefined) {
      const cloned = cloneSchemaSafely(activeSchema);
      if (cloned !== null) {
        schemas.push({
          uri:
            activeSchemaUri !== null && activeSchemaUri.length > 0
              ? activeSchemaUri
              : 'inmemory://typetree/active-schema.json',
          fileMatch: [activeUriStr],
          schema: cloned,
        });
      }
    }

    const nextSig = JSON.stringify({ isStrictJson, schemas });

    void runtimeSnapshot
      .ensureJsonLanguage()
      .then((jsonDefaults) => {
        if (
          disposed ||
          runtime !== runtimeSnapshot ||
          requestSequence !== diagnosticsRequestSequence
        ) {
          return;
        }
        if (!jsonModeConfigured) {
          if (typeof jsonDefaults.setModeConfiguration === 'function') {
            jsonDefaults.setModeConfiguration({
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
            });
          }
          jsonModeConfigured = true;
        }
        if (nextSig !== lastDiagnosticsConfigSig) {
          jsonDefaults.setDiagnosticsOptions({
            validate: true,
            allowComments: !isStrictJson,
            trailingCommas: isStrictJson ? 'error' : 'ignore',
            enableSchemaRequest: false,
            schemas,
          });
          lastDiagnosticsConfigSig = nextSig;
        }
        if (!wasJsonLoaded) {
          const entry = tabModels.get(activeTabId);
          if (
            entry !== undefined &&
            typeof entry.model.getLanguageId === 'function' &&
            entry.model.getLanguageId() === 'json'
          ) {
            runtimeSnapshot.monaco.editor.setModelLanguage(
              entry.model,
              'json',
            );
          }
        }
      })
      .catch(() => {
        // Monaco runtime may be torn down or unavailable in partial hosts.
      });
  };

  const applyActiveModelLanguage = (): void => {
    if (runtime === null) return;
    const entry = tabModels.get(activeTabId);
    if (entry === undefined) return;
    const targetLanguage = resolveMonacoLanguageId(entry.language);
    const currentModelLanguage =
      typeof entry.model.getLanguageId === 'function'
        ? entry.model.getLanguageId()
        : null;
    if (currentModelLanguage !== targetLanguage) {
      runtime.monaco.editor.setModelLanguage(entry.model, targetLanguage);
    }
  };

  const syncRegisteredLanguages = (): void => {
    if (runtime === null || syncedLanguages === null) return;
    const runtimeSnapshot = runtime;
    const languages = syncedLanguages;
    const sequence = ++languageSyncSequence;
    languageSyncChain = languageSyncChain
      .then(async () => {
        if (
          disposed ||
          runtime !== runtimeSnapshot ||
          sequence !== languageSyncSequence
        ) {
          return;
        }
        await registerMonacoLanguages(runtimeSnapshot, languages);
        if (
          disposed ||
          runtime !== runtimeSnapshot ||
          sequence !== languageSyncSequence
        ) {
          return;
        }
        applyActiveModelLanguage();
        applyDiagnosticsConfig();
      })
      .catch(() => {
        // Language contributions are best-effort; keep the pane usable.
      });
  };

  const toMonacoMarker = (
    api: LoadedMonacoRuntime['monaco'],
    marker: MonacoDiagnosticMarker,
  ): MonacoTypes.editor.IMarkerData => {
    const severity =
      marker.severity === 'error'
        ? api.MarkerSeverity.Error
        : marker.severity === 'warning'
          ? api.MarkerSeverity.Warning
          : api.MarkerSeverity.Info;
    const clampPositive = (value: number): number =>
      Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : 1;
    return {
      severity,
      message: marker.message,
      startLineNumber: clampPositive(marker.startLineNumber),
      startColumn: clampPositive(marker.startColumn),
      endLineNumber: clampPositive(marker.endLineNumber),
      endColumn: clampPositive(marker.endColumn),
      ...(marker.code !== undefined ? { code: marker.code } : {}),
    };
  };

  const applyMarkersToModel = (
    model: MonacoTypes.editor.ITextModel,
    owner: string,
    markers: readonly MonacoDiagnosticMarker[],
  ): void => {
    if (runtime === null) return;
    runtime.monaco.editor.setModelMarkers(
      model,
      owner,
      markers.map((marker) => toMonacoMarker(runtime!.monaco, marker)),
    );
  };

  const applyMarkersForOwner = (owner: string): void => {
    if (runtime === null) return;
    const entry = tabModels.get(activeTabId);
    const model = entry?.model ?? editor?.getModel() ?? null;
    if (model === null) return;
    applyMarkersToModel(model, owner, markersByOwner.get(owner) ?? []);
  };

  const applyMarkersForActiveModel = (): void => {
    if (runtime === null) return;
    const entry = tabModels.get(activeTabId);
    const model = entry?.model ?? editor?.getModel() ?? null;
    if (model === null) return;
    for (const [owner, markers] of markersByOwner) {
      applyMarkersToModel(model, owner, markers);
    }
  };

  const ensureModelForTab = (
    tabId: string,
    text: string,
    language: SourceEditorLanguage,
  ): TabModelEntry | null => {
    if (runtime === null) return null;
    const existing = tabModels.get(tabId);
    const monacoLang = resolveMonacoLanguageId(language);
    if (existing !== undefined) {
      if (existing.language !== language) {
        existing.language = language;
        runtime.monaco.editor.setModelLanguage(existing.model, monacoLang);
      }
      return existing;
    }

    const uri = buildModelUri(runtime.monaco, tabId, language);
    const stale = runtime.monaco.editor.getModel(uri);
    if (stale !== null && !stale.isDisposed()) {
      stale.dispose();
    }
    const model = runtime.monaco.editor.createModel(text, monacoLang, uri);
    model.updateOptions({
      tabSize: 2,
      insertSpaces: true,
      trimAutoWhitespace: true,
    });
    const entry: TabModelEntry = {
      model,
      viewState: null,
      language,
    };
    tabModels.set(tabId, entry);
    return entry;
  };

  const setModelValuePreservingView = (
    model: MonacoTypes.editor.ITextModel,
    nextValue: string,
  ): void => {
    const prevValue = model.getValue();
    const diff = computeMinimalTextDiff(prevValue, nextValue);
    if (diff === null) return;
    const isCurrentModel = editor?.getModel() === model;
    const savedPosition = isCurrentModel ? editor?.getPosition() ?? null : null;
    const savedScrollTop = isCurrentModel ? editor?.getScrollTop() ?? 0 : 0;
    const savedScrollLeft = isCurrentModel ? editor?.getScrollLeft() ?? 0 : 0;

    applyingExternalUpdate = true;
    try {
      if (
        runtime !== null &&
        typeof model.applyEdits === 'function' &&
        typeof model.getPositionAt === 'function' &&
        diff.endOffset - diff.startOffset <= 16_384 &&
        diff.text.length <= 16_384
      ) {
        const startPos = model.getPositionAt(diff.startOffset);
        const endPos = model.getPositionAt(diff.endOffset);
        const monaco = runtime.monaco;
        model.applyEdits([
          {
            range: new monaco.Range(
              startPos.lineNumber,
              startPos.column,
              endPos.lineNumber,
              endPos.column,
            ),
            text: diff.text,
          },
        ]);
      } else {
        model.setValue(nextValue);
      }
    } finally {
      applyingExternalUpdate = false;
    }

    if (isCurrentModel && editor !== null) {
      if (savedPosition !== null) {
        const clamped = model.validatePosition(savedPosition);
        editor.setPosition(clamped);
      }
      editor.setScrollTop(savedScrollTop);
      editor.setScrollLeft(savedScrollLeft);
    }
  };

  const scheduleLayout = (): void => {
    if (disposed || editor === null || !visible) return;
    const win = doc.defaultView;
    if (win === null || typeof win.requestAnimationFrame !== 'function') {
      editor.layout();
      return;
    }
    if (layoutRafId !== null) return;
    layoutRafId = win.requestAnimationFrame(() => {
      layoutRafId = null;
      if (disposed || editor === null || !visible) return;
      editor.layout();
    });
  };

  const applySelectionRangeNow = (startOffset: number, endOffset: number): void => {
    if (editor === null || runtime === null) return;
    const model = editor.getModel();
    if (model === null) return;
    const len = model.getValueLength();
    const clampedStart = Math.max(0, Math.min(len, startOffset));
    const clampedEnd = Math.max(clampedStart, Math.min(len, endOffset));
    const startPos = model.getPositionAt(clampedStart);
    const endPos = model.getPositionAt(clampedEnd);
    const range = new runtime.monaco.Range(
      startPos.lineNumber,
      startPos.column,
      endPos.lineNumber,
      endPos.column,
    );
    editor.setSelection(range);
    editor.revealRangeInCenter(range);
  };

  const applyRevealLineNow = (lineNumber: number, column: number): void => {
    if (editor === null) return;
    const model = editor.getModel();
    if (model === null) return;
    const maxLine = Math.max(1, model.getLineCount());
    const clampedLine = Math.max(1, Math.min(maxLine, Math.trunc(lineNumber)));
    const clampedCol = Math.max(1, Math.trunc(column));
    const pos = model.validatePosition({
      lineNumber: clampedLine,
      column: clampedCol,
    });
    editor.setPosition(pos);
    editor.revealPositionInCenter(pos);
  };

  const mountMonacoInstance = (loaded: LoadedMonacoRuntime): void => {
    if (disposed) return;
    runtime = loaded;
    const { monaco } = loaded;

    const entry = ensureModelForTab(activeTabId, currentValue, currentLanguage);
    const created = monaco.editor.create(surface, {
      model: entry?.model ?? null,
      theme: resolveMonacoThemeName(currentThemeMode),
      automaticLayout: false,
      fontFamily: currentFontMono,
      fontSize: currentFontSizePx,
      lineHeight: currentLineHeightPx,
      tabSize: 2,
      insertSpaces: true,
      wordWrap: wordWrapEnabled ? 'on' : 'off',
      minimap: { enabled: minimapEnabled },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'line',
      renderWhitespace: 'selection',
      bracketPairColorization: { enabled: true },
      guides: {
        bracketPairs: 'active',
        indentation: true,
      },
      stickyScroll: { enabled: true, maxLineCount: 4 },
      smoothScrolling: true,
      folding: true,
      foldingHighlight: true,
      showFoldingControls: 'mouseover',
      glyphMargin: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 10,
      overviewRulerBorder: false,
      fixedOverflowWidgets: true,
      padding: { top: 6, bottom: 14 },
      scrollbar: {
        verticalScrollbarSize: 8,
        horizontalScrollbarSize: 8,
        useShadows: false,
      },
      unicodeHighlight: {
        ambiguousCharacters: false,
        invisibleCharacters: true,
      },
      quickSuggestions: {
        other: true,
        comments: false,
        strings: true,
      },
    });
    editor = created;
    loadingOverlay.style.display = 'none';

    created.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      options.onSubmit?.(created.getValue());
    });

    if (options.onFormatRequest !== undefined) {
      created.addAction({
        id: 'typetree.formatSourceDocument',
        label: 'Format Document (TypeTree)',
        keybindings: [
          monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF,
        ],
        run: () => {
          options.onFormatRequest?.();
        },
      });
    }

    disposables.push(
      created.onDidChangeModelContent(() => {
        if (disposed || applyingExternalUpdate) return;
        const nextVal = created.getValue();
        currentValue = nextVal;
        getActiveTabBuffer().value = nextVal;
        options.onInput?.(nextVal);
      }),
    );

    disposables.push(
      created.onDidChangeCursorPosition((ev) => {
        cursorPosition = {
          line: ev.position.lineNumber,
          column: ev.position.column,
        };
        options.onCursorChange?.(cursorPosition);
      }),
    );

    const win = doc.defaultView;
    if (win !== null && typeof win.ResizeObserver === 'function') {
      resizeObserver = new win.ResizeObserver(() => {
        scheduleLayout();
      });
      resizeObserver.observe(element);
    }

    applyDiagnosticsConfig();
    applyMarkersForActiveModel();
    if (syncedLanguages !== null) {
      syncRegisteredLanguages();
    }

    if (pendingSelectionRange !== null) {
      const pending = pendingSelectionRange;
      pendingSelectionRange = null;
      applySelectionRangeNow(pending.start, pending.end);
    } else if (pendingRevealLine !== null) {
      const pending = pendingRevealLine;
      pendingRevealLine = null;
      applyRevealLineNow(pending.line, pending.column);
    }
    if (pendingFocus) {
      pendingFocus = false;
      created.focus();
    }

    const pos = created.getPosition();
    if (pos !== null) {
      cursorPosition = { line: pos.lineNumber, column: pos.column };
      options.onCursorChange?.(cursorPosition);
    }

    scheduleLayout();
  };

  const ensureLoaded = (): void => {
    if (disposed || loadingStarted) return;
    if (!canMountMonacoInEnvironment(doc)) return;
    loadingStarted = true;
    void loadMonacoRuntimeLazy()
      .then(async (loaded) => {
        if (disposed) return;
        if (resolveMonacoLanguageId(currentLanguage) === 'json') {
          try {
            await loaded.ensureJsonLanguage();
          } catch {
            // Continue mounting the editor even if the JSON mode failed.
          }
          if (disposed) return;
        }
        mountMonacoInstance(loaded);
      })
      .catch((err) => {
        if (disposed) return;
        loadingStarted = false;
        loadingOverlay.textContent = `Monaco load error: ${
          err instanceof Error ? err.message : String(err)
        }`;
      });
  };

  return {
    element,

    get value(): string {
      if (editor !== null) {
        const model = editor.getModel();
        if (model !== null) return model.getValue();
      }
      return currentValue;
    },

    set value(next: string) {
      const normalized = typeof next === 'string' ? next : '';
      currentValue = normalized;
      getActiveTabBuffer().value = normalized;
      if (editor !== null && runtime !== null) {
        const entry = ensureModelForTab(activeTabId, normalized, currentLanguage);
        if (entry !== null) {
          if (editor.getModel() !== entry.model) {
            editor.setModel(entry.model);
          }
          setModelValuePreservingView(entry.model, normalized);
        }
      }
    },

    get language(): SourceEditorLanguage {
      return currentLanguage;
    },

    set language(next: SourceEditorLanguage) {
      if (next === currentLanguage) return;
      currentLanguage = next;
      getActiveTabBuffer().language = next;
      if (runtime !== null) {
        const entry = tabModels.get(activeTabId);
        if (entry !== undefined) {
          entry.language = next;
          runtime.monaco.editor.setModelLanguage(
            entry.model,
            resolveMonacoLanguageId(next),
          );
        }
        applyDiagnosticsConfig();
      }
    },

    get cursorPosition(): MonacoCursorPosition {
      return cursorPosition;
    },

    get isLoaded(): boolean {
      return editor !== null;
    },

    setActiveTab(
      tabId: string,
      text?: string,
      language?: SourceEditorLanguage,
    ): void {
      const nextTabId = tabId.length > 0 ? tabId : '__default__';
      const nextLang = language ?? currentLanguage;

      if (nextTabId !== activeTabId && editor !== null) {
        const prevEntry = tabModels.get(activeTabId);
        if (prevEntry !== undefined) {
          prevEntry.viewState = editor.saveViewState();
        }
      }

      activeTabId = nextTabId;
      currentLanguage = nextLang;
      const buf = bufferedTabs.get(nextTabId);
      const resolvedText = text ?? buf?.value ?? '';
      currentValue = resolvedText;
      bufferedTabs.set(nextTabId, { value: resolvedText, language: nextLang });

      if (editor !== null && runtime !== null) {
        const entry = ensureModelForTab(nextTabId, resolvedText, nextLang);
        if (entry !== null) {
          if (editor.getModel() !== entry.model) {
            editor.setModel(entry.model);
            if (entry.viewState !== null) {
              editor.restoreViewState(entry.viewState);
            }
          }
          if (text !== undefined) {
            setModelValuePreservingView(entry.model, text);
          }
          applyDiagnosticsConfig();
          applyMarkersForActiveModel();
          const pos = editor.getPosition();
          if (pos !== null) {
            cursorPosition = { line: pos.lineNumber, column: pos.column };
            options.onCursorChange?.(cursorPosition);
          }
        }
      }
    },

    disposeTab(tabId: string): void {
      bufferedTabs.delete(tabId);
      const entry = tabModels.get(tabId);
      if (entry === undefined) return;
      tabModels.delete(tabId);
      if (editor !== null && editor.getModel() === entry.model) {
        editor.setModel(null);
      }
      if (!entry.model.isDisposed()) {
        entry.model.dispose();
      }
    },

    setVisible(nextVisible: boolean): void {
      visible = nextVisible;
      if (nextVisible) {
        ensureLoaded();
        scheduleLayout();
      }
    },

    syncThemeAndTypography(
      mode: 'dark' | 'light',
      fontSizePx: number,
      lineHeightPx: number,
      fontMono?: string,
    ): void {
      currentThemeMode = mode;
      currentFontSizePx = fontSizePx;
      currentLineHeightPx = lineHeightPx;
      if (fontMono !== undefined && fontMono.length > 0) {
        currentFontMono = fontMono;
      }
      if (runtime !== null) {
        runtime.monaco.editor.setTheme(resolveMonacoThemeName(mode));
      }
      if (editor !== null) {
        editor.updateOptions({
          fontFamily: currentFontMono,
          fontSize: currentFontSizePx,
          lineHeight: currentLineHeightPx,
        });
        scheduleLayout();
      }
    },

    syncSchema(
      schema: Record<string, unknown> | null,
      schemaUri: string | null,
    ): void {
      activeSchema = schema;
      activeSchemaUri = schemaUri;
      applyDiagnosticsConfig();
    },

    syncLanguages(languages: readonly MonacoLanguageRegistration[]): void {
      syncedLanguages = languages;
      if (runtime !== null) {
        syncRegisteredLanguages();
      }
    },

    setDiagnosticsMarkers(
      owner: string,
      markers: readonly MonacoDiagnosticMarker[],
    ): void {
      markersByOwner.set(owner, markers);
      applyMarkersForOwner(owner);
    },

    focus(): void {
      if (editor !== null) {
        editor.focus();
      } else {
        pendingFocus = true;
      }
    },

    hasFocus(): boolean {
      return editor?.hasTextFocus() ?? false;
    },

    setSelectionRange(startOffset: number, endOffset: number): void {
      if (editor !== null && runtime !== null) {
        applySelectionRangeNow(startOffset, endOffset);
      } else {
        pendingSelectionRange = { start: startOffset, end: endOffset };
      }
    },

    revealLine(lineNumber: number, column = 1): void {
      if (editor !== null) {
        applyRevealLineNow(lineNumber, column);
      } else {
        pendingRevealLine = { line: lineNumber, column };
      }
    },

    openFind(replace = false): void {
      if (editor === null) {
        ensureLoaded();
        return;
      }
      editor.focus();
      const actionId = replace
        ? 'editor.action.startFindReplaceAction'
        : 'actions.find';
      void editor.getAction(actionId)?.run();
    },

    setWordWrap(enabled: boolean): void {
      wordWrapEnabled = enabled;
      editor?.updateOptions({ wordWrap: enabled ? 'on' : 'off' });
    },

    getWordWrap(): boolean {
      return wordWrapEnabled;
    },

    setMinimap(enabled: boolean): void {
      minimapEnabled = enabled;
      editor?.updateOptions({ minimap: { enabled } });
      scheduleLayout();
    },

    getMinimap(): boolean {
      return minimapEnabled;
    },

    remeasureFonts(): void {
      if (runtime !== null) {
        runtime.monaco.editor.remeasureFonts();
        scheduleLayout();
      }
    },

    layout(): void {
      scheduleLayout();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (layoutRafId !== null) {
        doc.defaultView?.cancelAnimationFrame?.(layoutRafId);
        layoutRafId = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      for (const d of disposables.splice(0)) {
        try {
          d.dispose();
        } catch {
          // ignore disposal errors
        }
      }
      if (editor !== null) {
        editor.setModel(null);
        editor.dispose();
        editor = null;
      }
      for (const entry of tabModels.values()) {
        if (!entry.model.isDisposed()) {
          entry.model.dispose();
        }
      }
      tabModels.clear();
      bufferedTabs.clear();
      markersByOwner.clear();
      lastDiagnosticsConfigSig = null;
      jsonModeConfigured = false;
      element.remove();
    },
  };
}
