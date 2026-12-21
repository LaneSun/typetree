export type SourceEditorLanguage = string;

export const TYPETREE_MONACO_DARK_THEME = 'typetree-dark' as const;
export const TYPETREE_MONACO_LIGHT_THEME = 'typetree-light' as const;

export interface MonacoTokenThemeRule {
  readonly token: string;
  readonly foreground?: string;
  readonly fontStyle?: string;
}

export interface TypeTreeMonacoThemeSpec {
  readonly base: 'vs-dark' | 'vs';
  readonly inherit: boolean;
  readonly rules: MonacoTokenThemeRule[];
  readonly colors: Record<string, string>;
}

export function resolveMonacoThemeName(mode: 'dark' | 'light'): string {
  return mode === 'light'
    ? TYPETREE_MONACO_LIGHT_THEME
    : TYPETREE_MONACO_DARK_THEME;
}

export function resolveMonacoLanguageId(language: SourceEditorLanguage): string {
  const normalized = (language ?? '').trim().toLowerCase();
  if (normalized.length === 0) return 'plaintext';
  if (normalized === 'jsonc' || normalized === 'json') return 'json';
  if (normalized === 'plain' || normalized === 'plaintext' || normalized === 'text') {
    return 'plaintext';
  }
  return language;
}

export function resolveMonacoModelExtension(
  language: SourceEditorLanguage,
): string {
  const normalized = (language ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'jsonc':
      return 'jsonc';
    case 'json':
      return 'json';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'xml':
      return 'xml';
    case 'ini':
      return 'ini';
    case 'toml':
      return 'toml';
    case 'markdown':
    case 'md':
      return 'md';
    case 'csv':
      return 'csv';
    case 'tsv':
      return 'tsv';
    case 'plain':
    case 'plaintext':
    case 'text':
    case '':
      return 'txt';
    default:
      return normalized.replace(/[^a-z0-9]+/g, '') || 'txt';
  }
}

export function normalizeSourceEditorLanguage(
  editorLanguage: string | undefined,
  formatLabel: string | undefined,
): SourceEditorLanguage {
  const raw = (editorLanguage ?? '').trim().toLowerCase();
  if (raw.length > 0) {
    if (raw === 'plain' || raw === 'plaintext' || raw === 'text') {
      return 'plaintext';
    }
    if (raw === 'yml') return 'yaml';
    if (raw === 'md') return 'markdown';
    return raw;
  }

  const label = (formatLabel ?? '').trim().toUpperCase();
  switch (label) {
    case 'JSON':
      return 'json';
    case 'JSONC':
      return 'jsonc';
    case 'YAML':
    case 'YML':
      return 'yaml';
    case 'XML':
      return 'xml';
    case 'INI':
      return 'ini';
    case 'TOML':
      return 'toml';
    case 'CSV':
      return 'csv';
    case 'TSV':
      return 'tsv';
    case 'MD':
    case 'MARKDOWN':
      return 'markdown';
    case 'TXT':
    case 'TEXT':
    case 'PLAIN':
    case 'PLAINTEXT':
      return 'plaintext';
    default:
      return 'plaintext';
  }
}

/**
 * OKLCH-calibrated sRGB hex themes matching `@typetree/ui-shell` & `@typetree/layout-renderer`:
 * - Dark `--tt-bg` oklch(0.22 0 0) -> #1a1a1a, `--tt-bg-sunken` oklch(0.19 0 0) -> #141414
 * - Light `--tt-bg` oklch(0.99 0 0) -> #fcfcfc, `--tt-bg-sunken` oklch(0.935 0 0) -> #eaeaea
 */
export function buildTypeTreeMonacoThemeData(
  mode: 'dark' | 'light',
): TypeTreeMonacoThemeSpec {
  if (mode === 'light') {
    return {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'string.key.json', foreground: '1b6d7a' },
        { token: 'string.value.json', foreground: '8f5c14' },
        { token: 'string', foreground: '8f5c14' },
        { token: 'number.json', foreground: '25753d' },
        { token: 'number', foreground: '25753d' },
        { token: 'keyword.json', foreground: '245ca8' },
        { token: 'keyword', foreground: '245ca8' },
        { token: 'comment', foreground: '4d695f' },
        { token: 'comment.line', foreground: '4d695f' },
        { token: 'comment.block', foreground: '4d695f' },
        { token: 'delimiter.bracket.json', foreground: '5a4e73' },
        { token: 'delimiter.array.json', foreground: '684588' },
        { token: 'delimiter.colon.json', foreground: '747474' },
        { token: 'delimiter.comma.json', foreground: '747474' },
        { token: 'key', foreground: '1b6d7a' },
        { token: 'tag', foreground: '1b6d7a' },
        { token: 'attribute.name', foreground: '245ca8' },
        { token: 'attribute.value', foreground: '8f5c14' },
      ],
      colors: {
        'editor.background': '#fcfcfc',
        'editor.foreground': '#1b1b1b',
        'editorGutter.background': '#f4f4f4',
        'editorLineNumber.foreground': '#555555',
        'editorLineNumber.activeForeground': '#1b1b1b',
        'editorCursor.foreground': '#1f5fd9',
        'editor.lineHighlightBackground': '#f2f2f2',
        'editor.lineHighlightBorder': '#00000000',
        'editor.selectionBackground': '#2b6bd42e',
        'editor.inactiveSelectionBackground': '#2b6bd41a',
        'editor.selectionHighlightBackground': '#2b6bd41c',
        'editor.findMatchBackground': '#d49a2a55',
        'editor.findMatchHighlightBackground': '#d49a2a2e',
        'editor.findMatchBorder': '#9a6700',
        'editorIndentGuide.background1': '#e3e3e3',
        'editorIndentGuide.activeBackground1': '#b4b4b4',
        'editorBracketMatch.background': '#2b6bd420',
        'editorBracketMatch.border': '#2b6bd4',
        'editorBracketHighlight.foreground1': '#1b6d7a',
        'editorBracketHighlight.foreground2': '#684588',
        'editorBracketHighlight.foreground3': '#8f5c14',
        'editorBracketHighlight.foreground4': '#245ca8',
        'editorWidget.background': '#f2f2f2',
        'editorWidget.foreground': '#1b1b1b',
        'editorWidget.border': '#bebebe',
        'editorSuggestWidget.background': '#f6f6f6',
        'editorSuggestWidget.border': '#bebebe',
        'editorSuggestWidget.selectedBackground': '#2b6bd426',
        'editorSuggestWidget.highlightForeground': '#1f5fd9',
        'editorHoverWidget.background': '#f6f6f6',
        'editorHoverWidget.border': '#bebebe',
        'editorStickyScroll.background': '#f4f4f4',
        'editorStickyScrollHover.background': '#eaeaea',
        'editorOverviewRuler.border': '#00000000',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#74747438',
        'scrollbarSlider.hoverBackground': '#74747466',
        'scrollbarSlider.activeBackground': '#7474748c',
        'input.background': '#fcfcfc',
        'input.border': '#bebebe',
        'input.foreground': '#1b1b1b',
        'focusBorder': '#1f5fd9',
        'editorError.foreground': '#c43c35',
        'editorWarning.foreground': '#a66b0a',
        'editorInfo.foreground': '#245ca8',
      },
    };
  }

  return {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'string.key.json', foreground: '68bcc8' },
      { token: 'string.value.json', foreground: 'd2a85a' },
      { token: 'string', foreground: 'd2a85a' },
      { token: 'number.json', foreground: '72c287' },
      { token: 'number', foreground: '72c287' },
      { token: 'keyword.json', foreground: '73ace8' },
      { token: 'keyword', foreground: '73ace8' },
      { token: 'comment', foreground: '789088' },
      { token: 'comment.line', foreground: '789088' },
      { token: 'comment.block', foreground: '789088' },
      { token: 'delimiter.bracket.json', foreground: '9c8fb8' },
      { token: 'delimiter.array.json', foreground: 'ae8fd0' },
      { token: 'delimiter.colon.json', foreground: '6e6e6e' },
      { token: 'delimiter.comma.json', foreground: '6e6e6e' },
      { token: 'key', foreground: '68bcc8' },
      { token: 'tag', foreground: '68bcc8' },
      { token: 'attribute.name', foreground: '73ace8' },
      { token: 'attribute.value', foreground: 'd2a85a' },
    ],
    colors: {
      'editor.background': '#1a1a1a',
      'editor.foreground': '#b7b7b7',
      'editorGutter.background': '#161616',
      'editorLineNumber.foreground': '#646464',
      'editorLineNumber.activeForeground': '#eeeeee',
      'editorCursor.foreground': '#4ea1ff',
      'editor.lineHighlightBackground': '#212121',
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': '#3d82d638',
      'editor.inactiveSelectionBackground': '#3d82d620',
      'editor.selectionHighlightBackground': '#3d82d622',
      'editor.findMatchBackground': '#c7963466',
      'editor.findMatchHighlightBackground': '#c7963433',
      'editor.findMatchBorder': '#e2b254',
      'editorIndentGuide.background1': '#282828',
      'editorIndentGuide.activeBackground1': '#444444',
      'editorBracketMatch.background': '#4ea1ff24',
      'editorBracketMatch.border': '#4ea1ff',
      'editorBracketHighlight.foreground1': '#68bcc8',
      'editorBracketHighlight.foreground2': '#ae8fd0',
      'editorBracketHighlight.foreground3': '#d2a85a',
      'editorBracketHighlight.foreground4': '#73ace8',
      'editorWidget.background': '#212121',
      'editorWidget.foreground': '#b7b7b7',
      'editorWidget.border': '#3e3e3e',
      'editorSuggestWidget.background': '#212121',
      'editorSuggestWidget.border': '#3e3e3e',
      'editorSuggestWidget.selectedBackground': '#3d82d638',
      'editorSuggestWidget.highlightForeground': '#4ea1ff',
      'editorHoverWidget.background': '#212121',
      'editorHoverWidget.border': '#3e3e3e',
      'editorStickyScroll.background': '#1a1a1a',
      'editorStickyScrollHover.background': '#252525',
      'editorOverviewRuler.border': '#00000000',
      'scrollbar.shadow': '#00000000',
      'scrollbarSlider.background': '#6e6e6e44',
      'scrollbarSlider.hoverBackground': '#6e6e6e88',
      'scrollbarSlider.activeBackground': '#8a8a8ab0',
      'input.background': '#141414',
      'input.border': '#3e3e3e',
      'input.foreground': '#eeeeee',
      'focusBorder': '#4ea1ff',
      'editorError.foreground': '#e06c65',
      'editorWarning.foreground': '#d9a441',
      'editorInfo.foreground': '#73ace8',
    },
  };
}
