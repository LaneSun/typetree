import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  TYPETREE_MONACO_DARK_THEME,
  TYPETREE_MONACO_LIGHT_THEME,
  buildTypeTreeMonacoThemeData,
  createMonacoSourcePane,
  normalizeSourceEditorLanguage,
  registerMonacoLanguages,
  resolveMonacoLanguageId,
  resolveMonacoModelExtension,
  resolveMonacoThemeName,
  type MonacoApi,
  type MonacoLanguageRegistration,
} from '../src/editor/index.js';
import { computeMinimalTextDiff } from '../src/editor/monaco-source-pane.js';

const mockMonacoState = vi.hoisted(() => ({
  runtime: null as unknown,
}));

vi.mock('../src/editor/monaco-loader.js', () => ({
  getMonacoRuntime: () => mockMonacoState.runtime,
}));

const WEB_SRC = fileURLToPath(new URL('../src/', import.meta.url));
const UI_SHELL_SRC = fileURLToPath(
  new URL('../../../packages/ui-shell/src/', import.meta.url),
);

function createMinimalDoc(): Document {
  const makeEl = (tag: string): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const children: unknown[] = [];
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      style: {},
      children,
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      appendChild(child: unknown) {
        children.push(child);
        return child;
      },
      remove() {
        children.length = 0;
      },
    };
    return el;
  };
  return {
    defaultView: null,
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;
}

describe('Monaco TypeTree themes and language mapping', () => {
  it('produces calibrated dark and light Monaco themes with zero shadows', () => {
    expect(resolveMonacoThemeName('dark')).toBe(TYPETREE_MONACO_DARK_THEME);
    expect(resolveMonacoThemeName('light')).toBe(TYPETREE_MONACO_LIGHT_THEME);

    const dark = buildTypeTreeMonacoThemeData('dark');
    const light = buildTypeTreeMonacoThemeData('light');

    expect(dark.base).toBe('vs-dark');
    expect(light.base).toBe('vs');
    expect(dark.colors['editor.background']).toBe('#1a1a1a');
    expect(light.colors['editor.background']).toBe('#fcfcfc');
    expect(dark.colors['scrollbar.shadow']).toBe('#00000000');
    expect(light.colors['scrollbar.shadow']).toBe('#00000000');
    expect(dark.rules.some((r) => r.token === 'string.key.json')).toBe(true);
    expect(dark.rules.some((r) => r.token === 'comment')).toBe(true);
    expect(light.rules.some((r) => r.token === 'string.key.json')).toBe(true);
    expect(light.rules.some((r) => r.token === 'comment')).toBe(true);
  });

  it('maps codec languages and extensions cleanly', () => {
    expect(normalizeSourceEditorLanguage('json', 'JSON')).toBe('json');
    expect(normalizeSourceEditorLanguage('jsonc', 'JSONC')).toBe('jsonc');
    expect(normalizeSourceEditorLanguage('csv', 'CSV')).toBe('csv');
    expect(normalizeSourceEditorLanguage('tsv', 'TSV')).toBe('tsv');
    expect(normalizeSourceEditorLanguage(undefined, 'TSV')).toBe('tsv');
    expect(normalizeSourceEditorLanguage('yaml', 'YAML')).toBe('yaml');
    expect(normalizeSourceEditorLanguage('xml', 'XML')).toBe('xml');
    expect(normalizeSourceEditorLanguage('markdown', 'MD')).toBe('markdown');
    expect(normalizeSourceEditorLanguage('toml', 'TOML')).toBe('toml');
    expect(normalizeSourceEditorLanguage(undefined, 'UNKNOWN FMT')).toBe(
      'plaintext',
    );
    expect(normalizeSourceEditorLanguage(undefined, undefined)).toBe(
      'plaintext',
    );

    expect(resolveMonacoLanguageId('jsonc')).toBe('json');
    expect(resolveMonacoLanguageId('json')).toBe('json');
    expect(resolveMonacoLanguageId('plain')).toBe('plaintext');
    expect(resolveMonacoLanguageId('plaintext')).toBe('plaintext');
    expect(resolveMonacoLanguageId('yaml')).toBe('yaml');
    expect(resolveMonacoLanguageId('csv')).toBe('csv');
    expect(resolveMonacoLanguageId('tsv')).toBe('tsv');
    expect(resolveMonacoLanguageId('toml')).toBe('toml');

    expect(resolveMonacoModelExtension('jsonc')).toBe('jsonc');
    expect(resolveMonacoModelExtension('json')).toBe('json');
    expect(resolveMonacoModelExtension('plain')).toBe('txt');
    expect(resolveMonacoModelExtension('markdown')).toBe('md');
    expect(resolveMonacoModelExtension('csv')).toBe('csv');
    expect(resolveMonacoModelExtension('tsv')).toBe('tsv');
  });

  it('decodes light/dark theme comments upright without italic drift', () => {
    const dark = buildTypeTreeMonacoThemeData('dark');
    const light = buildTypeTreeMonacoThemeData('light');
    for (const theme of [dark, light]) {
      const comments = theme.rules.filter((rule) =>
        rule.token.startsWith('comment'),
      );
      expect(comments.length).toBeGreaterThan(0);
      for (const rule of comments) {
        expect(rule.fontStyle).toBeUndefined();
      }
    }
    expect(light.colors['editor.foreground']).toBe('#1b1b1b');
    expect(light.colors['editorLineNumber.foreground']).toBe('#555555');
  });

  it('buffers per-tab values, options, and cleanup safely in non-browser environments', () => {
    const pane = createMonacoSourcePane({
      doc: createMinimalDoc(),
      initialThemeMode: 'dark',
      initialFontSizePx: 12,
      initialLineHeightPx: 18,
    });

    expect(pane.isLoaded).toBe(false);
    expect(pane.cursorPosition).toEqual({ line: 1, column: 1 });
    expect(pane.getWordWrap()).toBe(false);
    expect(pane.getMinimap()).toBe(false);

    pane.setActiveTab('tab-1', '{"a": 1}', 'jsonc');
    expect(pane.value).toBe('{"a": 1}');
    expect(pane.language).toBe('jsonc');

    pane.setActiveTab('tab-2', 'col1,col2\n1,2', 'plain');
    expect(pane.value).toBe('col1,col2\n1,2');
    expect(pane.language).toBe('plain');

    pane.setActiveTab('tab-1');
    expect(pane.value).toBe('{"a": 1}');

    pane.setWordWrap(true);
    expect(pane.getWordWrap()).toBe(true);
    pane.setMinimap(true);
    expect(pane.getMinimap()).toBe(true);

    pane.syncThemeAndTypography('light', 14, 21);
    pane.syncSchema({ type: 'object' }, 'inmemory://schema.json');
    pane.syncLanguages([
      {
        id: 'csv',
        aliases: ['CSV'],
        extensions: ['.csv'],
        mimeTypes: ['text/csv'],
        monarchTokensProvider: { tokenizer: { root: [] } },
        configuration: {},
      },
    ]);
    pane.setDiagnosticsMarkers('typetree-csv', [
      {
        severity: 'warning',
        message: 'column count mismatch',
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 4,
        code: 'csv.col-count',
      },
    ]);
    pane.setSelectionRange(1, 4);
    pane.revealLine(1, 2);
    pane.setVisible(true);
    pane.remeasureFonts();
    pane.layout();
    pane.disposeTab('tab-2');
    pane.dispose();
  });
});

describe('Dynamic Monaco language registration', () => {
  function createMockRuntime() {
    const disposed: string[] = [];
    const register = vi.fn(() => ({
      dispose: () => {
        disposed.push('register');
      },
    }));
    const setTokens = vi.fn(() => ({
      dispose: () => {
        disposed.push('tokens');
      },
    }));
    const setConfig = vi.fn(() => ({
      dispose: () => {
        disposed.push('config');
      },
    }));
    const extraDispose = vi.fn();
    const ensureJsonLanguage = vi.fn(async () => ({
      setDiagnosticsOptions: vi.fn(),
      setModeConfiguration: vi.fn(),
    }));
    const monaco = {
      languages: {
        register,
        setMonarchTokensProvider: setTokens,
        setLanguageConfiguration: setConfig,
      },
    } as unknown as MonacoApi;
    return {
      runtime: { monaco, ensureJsonLanguage },
      disposed,
      register,
      setTokens,
      setConfig,
      extraDispose,
      ensureJsonLanguage,
    };
  }

  it('registers custom language contributions and disposes cleanly on re-sync/uninstall', async () => {
    const mock = createMockRuntime();
    const first: MonacoLanguageRegistration = {
      id: 'csv',
      aliases: ['CSV'],
      extensions: ['.csv'],
      mimeTypes: ['text/csv'],
      monarchTokensProvider: { tokenizer: { root: [] } },
      configuration: { comments: { lineComment: '#' } },
      registerWithMonaco: () => mock.extraDispose,
    };

    await registerMonacoLanguages(mock.runtime, [first]);
    expect(mock.register).toHaveBeenCalledWith({
      id: 'csv',
      aliases: ['CSV'],
      extensions: ['.csv'],
      mimetypes: ['text/csv'],
    });
    expect(mock.setTokens).toHaveBeenCalledWith(
      'csv',
      first.monarchTokensProvider,
    );
    expect(mock.setConfig).toHaveBeenCalledWith('csv', first.configuration);
    expect(mock.disposed).toEqual([]);

    const second: MonacoLanguageRegistration = {
      id: 'csv',
      extensions: ['.csv'],
      monarchTokensProvider: { tokenizer: { root: [['x', 'keyword']] } },
      configuration: {},
    };
    await registerMonacoLanguages(mock.runtime, [second]);
    expect(mock.disposed).toEqual(['register', 'tokens', 'config']);
    expect(mock.extraDispose).toHaveBeenCalledTimes(1);
    expect(mock.register).toHaveBeenCalledTimes(2);

    await registerMonacoLanguages(mock.runtime, []);
    expect(mock.disposed).toHaveLength(6);
  });

  it('lazily ensures built-in JSON only when a language declares it', async () => {
    const mock = createMockRuntime();
    const plain: MonacoLanguageRegistration = { id: 'toml' };
    await registerMonacoLanguages(mock.runtime, [plain]);
    expect(mock.ensureJsonLanguage).not.toHaveBeenCalled();

    const jsonLanguage: MonacoLanguageRegistration = {
      id: 'json',
      builtinMonacoLanguage: 'json',
    };
    const before = mock.register.mock.calls.length;
    await registerMonacoLanguages(mock.runtime, [plain, jsonLanguage]);
    expect(mock.ensureJsonLanguage).toHaveBeenCalledTimes(1);
    expect(mock.register.mock.calls.length).toBe(before);
  });
});

describe('Circular indicator dots & Monaco sharp-corner harmonization', () => {
  it('uses --tt-radius-dot for unsaved and status indicator dots across UI', () => {
    const tokensCss = readFileSync(join(UI_SHELL_SRC, 'tokens/tokens.css'), 'utf8');
    expect(tokensCss).toContain('--tt-radius-dot: 9999px;');

    const tabBar = readFileSync(join(UI_SHELL_SRC, 'workbench/TabBar.svelte'), 'utf8');
    expect(tabBar).toMatch(/\.tt-tb-dirty-dot\s*\{[^}]*border-radius:\s*var\(--tt-radius-dot,\s*9999px\)/);

    const explorerEditors = readFileSync(
      join(WEB_SRC, 'components/ExplorerEditorsView.svelte'),
      'utf8',
    );
    expect(explorerEditors).toMatch(
      /\.tt-ed-dirty-dot\s*\{[^}]*border-radius:\s*var\(--tt-radius-dot,\s*9999px\)/,
    );

    const appSvelte = readFileSync(join(WEB_SRC, 'JsonWorkbenchApp.svelte'), 'utf8');
    expect(appSvelte).toMatch(
      /\.tt-hdr-comments-dot\s*\{[^}]*border-radius:\s*var\(--tt-radius-dot,\s*9999px\)/,
    );

    const extSidebar = readFileSync(
      join(WEB_SRC, 'components/ExtensionsSidebarView.svelte'),
      'utf8',
    );
    expect(extSidebar).toMatch(
      /\.tt-ext-dot\s*\{[^}]*border-radius:\s*var\(--tt-radius-dot,\s*9999px\)/,
    );

    const viewport = readFileSync(join(WEB_SRC, 'json-viewport.ts'), 'utf8');
    expect(viewport).toContain('createMonacoSourcePane');
    expect(viewport).toContain('tt-json-raw-unsynced-dot');
    expect(viewport).toContain('var(--tt-radius-dot, 9999px)');
  });

  it('uses the real TypeTree logo asset across brand header, start surface, about modal, and favicon', () => {
    const appSvelte = readFileSync(join(WEB_SRC, 'JsonWorkbenchApp.svelte'), 'utf8');
    expect(appSvelte).toContain('appLogoUrl');
    expect(appSvelte).toContain('tt-brand-logo');
    expect(appSvelte).not.toContain('tt-brand-glyph');

    const startSurface = readFileSync(
      join(WEB_SRC, 'components/StartSurface.svelte'),
      'utf8',
    );
    expect(startSurface).toContain('appLogoUrl');
    expect(startSurface).toContain('tt-ss-logo');
    expect(startSurface).not.toContain('tt-ss-glyph');

    const indexHtml = readFileSync(join(WEB_SRC, '../index.html'), 'utf8');
    expect(indexHtml).toContain('rel="icon"');
    expect(indexHtml).toContain('/icon.svg');
  });
});

describe('computeMinimalTextDiff and incremental Monaco updates', () => {
  it('computes minimal single-char, insert, delete, and Unicode diffs', () => {
    expect(computeMinimalTextDiff('same', 'same')).toBeNull();
    expect(computeMinimalTextDiff('{"a":1}', '{"a":2}')).toEqual({
      startOffset: 5,
      endOffset: 6,
      text: '2',
    });
    expect(computeMinimalTextDiff('ab', 'axb')).toEqual({
      startOffset: 1,
      endOffset: 1,
      text: 'x',
    });
    expect(computeMinimalTextDiff('axb', 'ab')).toEqual({
      startOffset: 1,
      endOffset: 2,
      text: '',
    });
    expect(computeMinimalTextDiff('类型树', '类型树编辑器')).toEqual({
      startOffset: 3,
      endOffset: 3,
      text: '编辑器',
    });
    expect(computeMinimalTextDiff('你好，世界', '你好，朋友')).toEqual({
      startOffset: 3,
      endOffset: 5,
      text: '朋友',
    });
  });

  it('uses applyEdits for small external updates and setValue for >16KB bulk changes', async () => {
    const offsetAt = (text: string, line: number, column: number): number => {
      const lines = text.split('\n');
      let offset = 0;
      for (let index = 0; index < line - 1 && index < lines.length; index += 1) {
        offset += (lines[index] ?? '').length + 1;
      }
      return offset + Math.max(0, column - 1);
    };
    const positionAt = (text: string, offset: number) => {
      const before = text.slice(0, offset);
      const lines = before.split('\n');
      return {
        lineNumber: lines.length,
        column: (lines[lines.length - 1] ?? '').length + 1,
      };
    };

    class FakeRange {
      constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
      ) {}
    }

    class FakeModel {
      value: string;
      disposed = false;
      readonly setValue = vi.fn((next: string) => {
        this.value = next;
      });
      readonly applyEdits = vi.fn((edits: Array<{ range: FakeRange; text: string }>) => {
        let next = this.value;
        for (const edit of edits) {
          const start = offsetAt(
            next,
            edit.range.startLineNumber,
            edit.range.startColumn,
          );
          const end = offsetAt(
            next,
            edit.range.endLineNumber,
            edit.range.endColumn,
          );
          next = next.slice(0, start) + edit.text + next.slice(end);
        }
        this.value = next;
      });
      readonly updateOptions = vi.fn();
      readonly dispose = vi.fn(() => {
        this.disposed = true;
      });

      constructor(
        initialText: string,
        readonly languageId: string,
        readonly uri: unknown,
      ) {
        this.value = initialText;
      }

      getValue(): string {
        return this.value;
      }
      getLanguageId(): string {
        return this.languageId;
      }
      isDisposed(): boolean {
        return this.disposed;
      }
      getPositionAt(offset: number) {
        return positionAt(this.value, offset);
      }
      getValueLength(): number {
        return this.value.length;
      }
      getLineCount(): number {
        return this.value.split('\n').length;
      }
      validatePosition(position: { lineNumber: number; column: number }) {
        return position;
      }
    }

    class FakeEditor {
      currentModel: FakeModel | null;
      readonly addCommand = vi.fn();
      readonly addAction = vi.fn();
      readonly onDidChangeModelContent = vi.fn(() => ({ dispose: vi.fn() }));
      readonly onDidChangeCursorPosition = vi.fn(() => ({ dispose: vi.fn() }));
      readonly setPosition = vi.fn();
      readonly setScrollTop = vi.fn();
      readonly setScrollLeft = vi.fn();
      readonly updateOptions = vi.fn();
      readonly focus = vi.fn();
      readonly layout = vi.fn();
      readonly dispose = vi.fn();

      constructor(model: FakeModel | null) {
        this.currentModel = model;
      }
      getModel(): FakeModel | null {
        return this.currentModel;
      }
      setModel(model: FakeModel | null): void {
        this.currentModel = model;
      }
      getPosition() {
        return { lineNumber: 1, column: 1 };
      }
      getScrollTop(): number {
        return 0;
      }
      getScrollLeft(): number {
        return 0;
      }
      hasTextFocus(): boolean {
        return false;
      }
      saveViewState() {
        return null;
      }
      restoreViewState(): void {}
      getAction(): undefined {
        return undefined;
      }
      revealRangeInCenter(): void {}
      revealPositionInCenter(): void {}
      setSelection(): void {}
    }

    const models: FakeModel[] = [];
    const editors: FakeEditor[] = [];
    const jsonDefaults = {
      setDiagnosticsOptions: vi.fn(),
      setModeConfiguration: vi.fn(),
    };
    const monaco = {
      Uri: { parse: (value: string) => ({ toString: () => value }) },
      Range: FakeRange,
      MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
      KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
      KeyCode: { Enter: 3, KeyF: 36 },
      editor: {
        createModel: (text: string, languageId: string, uri: unknown) => {
          const model = new FakeModel(text, languageId, uri);
          models.push(model);
          return model;
        },
        getModel: (uri: unknown) =>
          models.find((model) => model.uri === uri) ?? null,
        create: (_surface: unknown, options: { model: FakeModel | null }) => {
          const editor = new FakeEditor(options.model);
          editors.push(editor);
          return editor;
        },
        setModelLanguage: vi.fn(),
        setModelMarkers: vi.fn(),
        setTheme: vi.fn(),
        remeasureFonts: vi.fn(),
      },
    };
    mockMonacoState.runtime = {
      monaco,
      jsonDefaults,
      getJsonDefaults: () => null,
      ensureJsonLanguage: async () => jsonDefaults,
    };

    const baseDoc = createMinimalDoc() as unknown as Record<string, unknown>;
    baseDoc.defaultView = {
      ResizeObserver: class {
        observe(): void {}
        disconnect(): void {}
      },
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };

    const pane = createMonacoSourcePane({
      doc: baseDoc as unknown as Document,
      initialThemeMode: 'dark',
      initialFontSizePx: 12,
      initialLineHeightPx: 18,
    });
    pane.setActiveTab('tab', '{"name":"alpha"}', 'jsonc');
    pane.setVisible(true);
    for (let attempt = 0; attempt < 50 && !pane.isLoaded; attempt += 1) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
    }
    expect(pane.isLoaded).toBe(true);
    expect(models).toHaveLength(1);
    const model = models[0]!;
    const editor = editors[0]!;

    // Small external update: single-char incremental applyEdits.
    model.setValue.mockClear();
    model.applyEdits.mockClear();
    pane.value = '{"name":"alphX"}';
    expect(model.applyEdits).toHaveBeenCalledTimes(1);
    expect(model.setValue).not.toHaveBeenCalled();
    expect(model.getValue()).toBe('{"name":"alphX"}');
    expect(editor.setModel).toBeDefined();

    // Insertion within budget also uses applyEdits.
    model.setValue.mockClear();
    model.applyEdits.mockClear();
    pane.value = '{"name":"alphX!"}';
    expect(model.applyEdits).toHaveBeenCalledTimes(1);
    expect(model.setValue).not.toHaveBeenCalled();
    expect(model.getValue()).toBe('{"name":"alphX!"}');

    // Bulk replacement over 16KB falls back to setValue.
    model.setValue.mockClear();
    model.applyEdits.mockClear();
    const bulk = 'x'.repeat(20_000);
    pane.value = bulk;
    expect(model.setValue).toHaveBeenCalledTimes(1);
    expect(model.setValue).toHaveBeenCalledWith(bulk);
    expect(model.applyEdits).not.toHaveBeenCalled();
    expect(model.getValue()).toBe(bulk);

    pane.dispose();
  });
});

describe('Monaco diagnostics config deduplication', () => {
  it('only reapplies diagnostics options when strictness or schema actually changes', async () => {
    class FakeRange {
      constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
      ) {}
    }
    class FakeModel {
      disposed = false;
      readonly updateOptions = vi.fn();
      readonly dispose = vi.fn(() => {
        this.disposed = true;
      });
      constructor(
        public value: string,
        public languageId: string,
        readonly uri: unknown,
      ) {}
      getValue(): string {
        return this.value;
      }
      getLanguageId(): string {
        return this.languageId;
      }
      isDisposed(): boolean {
        return this.disposed;
      }
    }
    class FakeEditor {
      currentModel: FakeModel | null;
      readonly addCommand = vi.fn();
      readonly addAction = vi.fn();
      readonly onDidChangeModelContent = vi.fn(() => ({ dispose: vi.fn() }));
      readonly onDidChangeCursorPosition = vi.fn(() => ({ dispose: vi.fn() }));
      readonly focus = vi.fn();
      readonly layout = vi.fn();
      readonly dispose = vi.fn();
      readonly updateOptions = vi.fn();
      constructor(model: FakeModel | null) {
        this.currentModel = model;
      }
      getModel(): FakeModel | null {
        return this.currentModel;
      }
      setModel(model: FakeModel | null): void {
        this.currentModel = model;
      }
      getPosition() {
        return { lineNumber: 1, column: 1 };
      }
      hasTextFocus(): boolean {
        return false;
      }
      saveViewState() {
        return null;
      }
      restoreViewState(): void {}
      getAction(): undefined {
        return undefined;
      }
      setSelection(): void {}
      revealRangeInCenter(): void {}
      revealPositionInCenter(): void {}
    }

    const models: FakeModel[] = [];
    const jsonDefaults = {
      setDiagnosticsOptions: vi.fn(),
      setModeConfiguration: vi.fn(),
    };
    const monaco = {
      Uri: { parse: (value: string) => ({ toString: () => value }) },
      Range: FakeRange,
      MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
      KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
      KeyCode: { Enter: 3, KeyF: 36 },
      editor: {
        createModel: (text: string, languageId: string, uri: unknown) => {
          const model = new FakeModel(text, languageId, uri);
          models.push(model);
          return model;
        },
        getModel: (uri: unknown) =>
          models.find((model) => model.uri === uri) ?? null,
        create: (_surface: unknown, options: { model: FakeModel | null }) =>
          new FakeEditor(options.model),
        setModelLanguage: vi.fn(),
        setModelMarkers: vi.fn(),
        setTheme: vi.fn(),
        remeasureFonts: vi.fn(),
      },
    };
    mockMonacoState.runtime = {
      monaco,
      jsonDefaults,
      getJsonDefaults: () => null,
      ensureJsonLanguage: async () => jsonDefaults,
    };

    const baseDoc = createMinimalDoc() as unknown as Record<string, unknown>;
    baseDoc.defaultView = {
      ResizeObserver: class {
        observe(): void {}
        disconnect(): void {}
      },
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };
    const flush = async (): Promise<void> => {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
    };

    vi.resetModules();
    const { createMonacoSourcePane: createFreshMonacoSourcePane } =
      await import('../src/editor/monaco-source-pane.js');
    const pane = createFreshMonacoSourcePane({
      doc: baseDoc as unknown as Document,
      initialThemeMode: 'dark',
      initialFontSizePx: 12,
      initialLineHeightPx: 18,
    });
    pane.setActiveTab('tab', '{"name":"alpha"}', 'jsonc');
    pane.setVisible(true);
    for (let attempt = 0; attempt < 50 && !pane.isLoaded; attempt += 1) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
    }
    expect(pane.isLoaded).toBe(true);
    await flush();
    expect(jsonDefaults.setModeConfiguration).toHaveBeenCalledTimes(1);
    expect(jsonDefaults.setDiagnosticsOptions).toHaveBeenCalledTimes(1);

    // Repeated identical config and tab switches without a schema do not
    // reapply diagnostics options.
    pane.syncSchema(null, null);
    pane.setActiveTab('tab-2', '{"x":1}', 'jsonc');
    pane.setActiveTab('tab', '{"name":"alpha"}', 'jsonc');
    pane.syncSchema(null, null);
    await flush();
    expect(jsonDefaults.setDiagnosticsOptions).toHaveBeenCalledTimes(1);
    expect(jsonDefaults.setModeConfiguration).toHaveBeenCalledTimes(1);

    // A real schema change applies once, not on repeated identical syncs.
    pane.syncSchema({ type: 'object' }, 'inmemory://schema.json');
    await flush();
    expect(jsonDefaults.setDiagnosticsOptions).toHaveBeenCalledTimes(2);
    pane.syncSchema({ type: 'object' }, 'inmemory://schema.json');
    await flush();
    expect(jsonDefaults.setDiagnosticsOptions).toHaveBeenCalledTimes(2);

    // Strict JSON mode changes diagnostics options.
    pane.language = 'json';
    await flush();
    expect(jsonDefaults.setDiagnosticsOptions).toHaveBeenCalledTimes(3);
    pane.language = 'jsonc';
    await flush();
    expect(jsonDefaults.setDiagnosticsOptions).toHaveBeenCalledTimes(4);

    // A different schema changes diagnostics options again.
    pane.syncSchema({ type: 'string' }, 'inmemory://schema-2.json');
    await flush();
    expect(jsonDefaults.setDiagnosticsOptions).toHaveBeenCalledTimes(5);

    pane.dispose();
  });
});
