export interface WorkbenchSettings {
  readonly themeMode: 'dark' | 'light' | 'system';
  readonly locale: 'zh-CN' | 'en-US';
  readonly fontSizePx: 11 | 12 | 13 | 14;
  readonly density: 'compact' | 'comfortable';
  readonly defaultIndent: '2' | '4' | 'tab';
  readonly autoSaveEnabled: boolean;
  readonly showTableSummaryRow: boolean;
  readonly showComments: boolean;
  readonly stringWordWrap: boolean;
  readonly bodyMaxWidthPx: number | null;
  readonly maxInlinePreviewRows: number;
}

export const BODY_MAX_WIDTH_MIN = 320 as const;
export const BODY_MAX_WIDTH_MAX = 4000 as const;
export const BODY_MAX_WIDTH_PRESETS = [640, 800, 960, 1200] as const;

export const WORKBENCH_SETTINGS_STORAGE_KEY = 'typetree.settings.v1' as const;

export const DEFAULT_WORKBENCH_SETTINGS: WorkbenchSettings = {
  themeMode: 'dark',
  locale: 'zh-CN',
  fontSizePx: 12,
  density: 'compact',
  defaultIndent: '2',
  autoSaveEnabled: true,
  showTableSummaryRow: true,
  showComments: true,
  stringWordWrap: false,
  bodyMaxWidthPx: null,
  maxInlinePreviewRows: 50,
};

export function clampBodyMaxWidthPx(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(
    BODY_MAX_WIDTH_MAX,
    Math.max(BODY_MAX_WIDTH_MIN, Math.round(num)),
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isThemeMode(value: unknown): value is WorkbenchSettings['themeMode'] {
  return value === 'dark' || value === 'light' || value === 'system';
}

function isLocale(value: unknown): value is WorkbenchSettings['locale'] {
  return value === 'zh-CN' || value === 'en-US';
}

function isFontSizePx(
  value: unknown,
): value is WorkbenchSettings['fontSizePx'] {
  return value === 11 || value === 12 || value === 13 || value === 14;
}

function isDensity(value: unknown): value is WorkbenchSettings['density'] {
  return value === 'compact' || value === 'comfortable';
}

function isDefaultIndent(
  value: unknown,
): value is WorkbenchSettings['defaultIndent'] {
  return value === '2' || value === '4' || value === 'tab';
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function parseSettings(value: unknown): WorkbenchSettings {
  if (!isPlainRecord(value)) return DEFAULT_WORKBENCH_SETTINGS;
  return {
    themeMode: isThemeMode(value.themeMode)
      ? value.themeMode
      : DEFAULT_WORKBENCH_SETTINGS.themeMode,
    locale: isLocale(value.locale)
      ? value.locale
      : DEFAULT_WORKBENCH_SETTINGS.locale,
    fontSizePx: isFontSizePx(value.fontSizePx)
      ? value.fontSizePx
      : DEFAULT_WORKBENCH_SETTINGS.fontSizePx,
    density: isDensity(value.density)
      ? value.density
      : DEFAULT_WORKBENCH_SETTINGS.density,
    defaultIndent: isDefaultIndent(value.defaultIndent)
      ? value.defaultIndent
      : DEFAULT_WORKBENCH_SETTINGS.defaultIndent,
    autoSaveEnabled:
      typeof value.autoSaveEnabled === 'boolean'
        ? value.autoSaveEnabled
        : DEFAULT_WORKBENCH_SETTINGS.autoSaveEnabled,
    showTableSummaryRow:
      typeof value.showTableSummaryRow === 'boolean'
        ? value.showTableSummaryRow
        : DEFAULT_WORKBENCH_SETTINGS.showTableSummaryRow,
    showComments:
      typeof value.showComments === 'boolean'
        ? value.showComments
        : DEFAULT_WORKBENCH_SETTINGS.showComments,
    stringWordWrap:
      typeof value.stringWordWrap === 'boolean'
        ? value.stringWordWrap
        : DEFAULT_WORKBENCH_SETTINGS.stringWordWrap,
    bodyMaxWidthPx:
      value.bodyMaxWidthPx === null
        ? null
        : clampBodyMaxWidthPx(value.bodyMaxWidthPx),
    maxInlinePreviewRows: isPositiveInteger(value.maxInlinePreviewRows)
      ? value.maxInlinePreviewRows
      : DEFAULT_WORKBENCH_SETTINGS.maxInlinePreviewRows,
  };
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function loadWorkbenchSettings(): WorkbenchSettings {
  const storage = getStorage();
  if (storage === null) return DEFAULT_WORKBENCH_SETTINGS;
  try {
    const raw = storage.getItem(WORKBENCH_SETTINGS_STORAGE_KEY);
    if (raw === null) return DEFAULT_WORKBENCH_SETTINGS;
    const parsed: unknown = JSON.parse(raw);
    return parseSettings(parsed);
  } catch {
    return DEFAULT_WORKBENCH_SETTINGS;
  }
}

export function saveWorkbenchSettings(settings: WorkbenchSettings): void {
  const storage = getStorage();
  if (storage === null) return;
  const payload: WorkbenchSettings = {
    themeMode: settings.themeMode,
    locale: settings.locale,
    fontSizePx: settings.fontSizePx,
    density: settings.density,
    defaultIndent: settings.defaultIndent,
    autoSaveEnabled: settings.autoSaveEnabled,
    showTableSummaryRow: settings.showTableSummaryRow,
    showComments: settings.showComments,
    stringWordWrap: settings.stringWordWrap,
    bodyMaxWidthPx: clampBodyMaxWidthPx(settings.bodyMaxWidthPx),
    maxInlinePreviewRows: settings.maxInlinePreviewRows,
  };
  try {
    storage.setItem(WORKBENCH_SETTINGS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or security failures when persisting settings.
  }
}

export function computeRowHeightPx(
  settings: Pick<WorkbenchSettings, 'fontSizePx' | 'density'>,
): number {
  return settings.density === 'comfortable'
    ? settings.fontSizePx + 13
    : settings.fontSizePx + 9;
}

export function indentStringFromSetting(
  indent: WorkbenchSettings['defaultIndent'],
): string {
  if (indent === 'tab') return '\t';
  if (indent === '4') return '    ';
  return '  ';
}

export function applySettingsToDocument(
  doc: Document,
  settings: WorkbenchSettings,
): void {
  const root = doc.documentElement;
  const rowHeightPx = computeRowHeightPx(settings);
  const lineHeightPx = Math.round(settings.fontSizePx * 1.5);
  root.style.setProperty('--tt-font-size', `${settings.fontSizePx}px`);
  root.style.setProperty('--tt-line-height', `${lineHeightPx}px`);
  root.style.setProperty('--tt-row-height', `${rowHeightPx}px`);
  root.style.setProperty('--tt-item-h', `${rowHeightPx}px`);
  root.setAttribute('data-density', settings.density);
  root.lang = settings.locale;
}
