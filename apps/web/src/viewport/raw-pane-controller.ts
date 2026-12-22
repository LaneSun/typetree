import { effect as runEffect } from '@typetree/core';
import type { ThemePaletteSnapshot } from '@typetree/layout-renderer';
import { EditorLanguageFacet } from '@typetree/plugin-sdk';
import { renderIconSvg } from '@typetree/ui-shell';
import {
  type MonacoDiagnosticMarker,
  type MonacoSourcePane,
  type MonacoSourcePaneOptions,
  type SourceEditorLanguage,
} from '../editor/index.js';
import type { JsonWorkbenchState } from '../json-workbench-state.js';

export interface RawPaneControllerDeps {
  readonly doc: Document;
  readonly wb: JsonWorkbenchState;
  readonly container: HTMLElement;
  readonly rawPane: HTMLElement;
  readonly splitSash: HTMLElement;
  readonly initialPalette: ThemePaletteSnapshot;
  readonly isDisposed: () => boolean;
  readonly createSourcePane: (
    options: MonacoSourcePaneOptions,
  ) => MonacoSourcePane;
  readonly unsyncedDotClassName: string;
  readonly unsyncedDotRadius: string;
  readonly setRawDraft: (text: string | null) => void;
  readonly getRawDraftText: () => string | null;
  readonly getRawDraftDirty: () => boolean;
  readonly resolveEditorLanguage: () => SourceEditorLanguage;
  readonly applyEditorLanguage: (
    rawEditor: MonacoSourcePane,
    resolvedLanguage: SourceEditorLanguage,
  ) => void;
  readonly setSplitPaneRatio: (ratio: number) => void;
}

export interface RawPaneController {
  readonly rawEditor: MonacoSourcePane;
  updateRawPaneLabels(): void;
  updateRawPaneInfo(): void;
  applyRawEditorText(): boolean;
  selectRawRange(start: number, end: number): void;
  syncThemeAndTypography(
    mode: 'dark' | 'light',
    fontSizePx: number,
    lineHeightPx: number,
    fontMono?: string,
  ): void;
  remeasureFonts(): void;
  syncWordWrap(enabled: boolean): void;
  disposeTab(tabId: string): void;
  dispose(): void;
}

export function createRawPaneController(
  deps: RawPaneControllerDeps,
): RawPaneController {
  const {
    doc,
    wb,
    container,
    rawPane,
    splitSash,
    initialPalette,
  } = deps;

  const rawHeader = doc.createElement('div');
  rawHeader.className = 'tt-json-raw-header';
  rawHeader.style.height = '22px';
  rawHeader.style.minHeight = '22px';
  rawHeader.style.flex = '0 0 22px';
  rawHeader.style.display = 'flex';
  rawHeader.style.alignItems = 'center';
  rawHeader.style.justifyContent = 'space-between';
  rawHeader.style.padding = '0 6px';
  rawHeader.style.gap = '6px';
  rawHeader.style.borderBottom = '1px solid var(--tt-border)';
  rawHeader.style.background = 'var(--tt-bg-elevated)';
  rawHeader.style.fontSize = '11px';
  rawHeader.style.color = 'var(--tt-fg-muted)';
  rawHeader.style.boxSizing = 'border-box';

  const rawInfoGroup = doc.createElement('div');
  rawInfoGroup.className = 'tt-json-raw-info-group';
  rawInfoGroup.style.display = 'flex';
  rawInfoGroup.style.alignItems = 'center';
  rawInfoGroup.style.gap = '6px';
  rawInfoGroup.style.minWidth = '0';
  rawInfoGroup.style.overflow = 'hidden';

  const rawInfoSpan = doc.createElement('span');
  rawInfoSpan.className = 'tt-json-raw-info';
  rawInfoSpan.style.overflow = 'hidden';
  rawInfoSpan.style.textOverflow = 'ellipsis';
  rawInfoSpan.style.whiteSpace = 'nowrap';
  rawInfoSpan.style.fontFamily = 'var(--tt-font-mono)';
  rawInfoSpan.textContent = 'JSON · 0L · Ln 1, Col 1';

  const rawUnsyncedBadge = doc.createElement('span');
  rawUnsyncedBadge.className = 'tt-json-raw-unsynced';
  rawUnsyncedBadge.style.display = 'none';
  rawUnsyncedBadge.style.alignItems = 'center';
  rawUnsyncedBadge.style.gap = '4px';
  rawUnsyncedBadge.style.height = '16px';
  rawUnsyncedBadge.style.padding = '0 5px';
  rawUnsyncedBadge.style.borderRadius = '0px';
  rawUnsyncedBadge.style.border =
    '1px solid var(--tt-hue-amber-stroke, oklch(0.62 0.14 75))';
  rawUnsyncedBadge.style.background =
    'var(--tt-hue-amber-bg, oklch(0.26 0.05 75))';
  rawUnsyncedBadge.style.color =
    'var(--tt-hue-amber-fg, oklch(0.84 0.12 75))';
  rawUnsyncedBadge.style.fontSize = '10px';
  rawUnsyncedBadge.style.lineHeight = '14px';
  rawUnsyncedBadge.style.fontFamily = 'var(--tt-font-mono)';
  rawUnsyncedBadge.style.whiteSpace = 'nowrap';
  rawUnsyncedBadge.style.flexShrink = '0';

  const rawUnsyncedDot = doc.createElement('span');
  rawUnsyncedDot.className = deps.unsyncedDotClassName;
  rawUnsyncedDot.setAttribute('aria-hidden', 'true');
  rawUnsyncedDot.style.display = 'block';
  rawUnsyncedDot.style.width = '5px';
  rawUnsyncedDot.style.height = '5px';
  rawUnsyncedDot.style.borderRadius = deps.unsyncedDotRadius;
  rawUnsyncedDot.style.background = 'currentColor';
  rawUnsyncedDot.style.flexShrink = '0';

  const rawUnsyncedText = doc.createElement('span');
  rawUnsyncedBadge.append(rawUnsyncedDot, rawUnsyncedText);
  rawInfoGroup.append(rawInfoSpan, rawUnsyncedBadge);

  const rawActions = doc.createElement('div');
  rawActions.style.display = 'flex';
  rawActions.style.gap = '3px';
  rawActions.style.flexShrink = '0';
  rawActions.style.alignItems = 'center';

  const makeMiniBtn = (
    label: string,
    onClick: () => void,
    actionId?: string,
  ): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    if (actionId !== undefined) {
      btn.setAttribute('data-raw-action', actionId);
    }
    btn.style.height = '18px';
    btn.style.minHeight = '18px';
    btn.style.padding = '0 5px';
    btn.style.whiteSpace = 'nowrap';
    btn.style.borderRadius = '0px';
    btn.style.border = '1px solid var(--tt-border-strong)';
    btn.style.background = 'var(--tt-bg)';
    btn.style.color = 'var(--tt-fg)';
    btn.style.fontSize = '11px';
    btn.style.lineHeight = '16px';
    btn.style.fontFamily = 'var(--tt-font-mono)';
    btn.style.cursor = 'pointer';
    btn.style.boxSizing = 'border-box';
    btn.addEventListener('click', onClick);
    return btn;
  };

  const makeMiniIconBtn = (
    iconName: Parameters<typeof renderIconSvg>[0],
    onClick: () => void,
    actionId: string,
  ): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-raw-action', actionId);
    btn.innerHTML = renderIconSvg(iconName, 12);
    btn.style.display = 'inline-flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'center';
    btn.style.width = '20px';
    btn.style.height = '18px';
    btn.style.minHeight = '18px';
    btn.style.padding = '0';
    btn.style.borderRadius = '0px';
    btn.style.border = '1px solid transparent';
    btn.style.background = 'transparent';
    btn.style.color = 'var(--tt-fg-muted)';
    btn.style.cursor = 'pointer';
    btn.style.boxSizing = 'border-box';
    btn.addEventListener('click', onClick);
    return btn;
  };

  const applyToggleBtnStyle = (btn: HTMLButtonElement, active: boolean): void => {
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.style.background = active ? 'var(--tt-selection-fill)' : 'transparent';
    btn.style.borderColor = active ? 'var(--tt-selection)' : 'transparent';
    btn.style.color = active ? 'var(--tt-fg-bright)' : 'var(--tt-fg-muted)';
  };

  const rawActionSep = doc.createElement('span');
  rawActionSep.setAttribute('aria-hidden', 'true');
  rawActionSep.style.display = 'inline-block';
  rawActionSep.style.width = '1px';
  rawActionSep.style.height = '12px';
  rawActionSep.style.margin = '0 1px';
  rawActionSep.style.background = 'var(--tt-border)';

  let rawEditorDirty = false;

  const rawEditor = deps.createSourcePane({
    doc,
    initialThemeMode: initialPalette.mode,
    initialFontSizePx: initialPalette.fontSizePx,
    initialLineHeightPx: initialPalette.lineHeightPx,
    initialFontMono: initialPalette.fontMono,
    initialLanguage: 'jsonc',
    onInput: (nextValue) => {
      rawEditorDirty = true;
      if (wb.hasOpenDocument.peek()) {
        deps.setRawDraft(nextValue);
      }
      updateRawPaneInfo();
    },
    onSubmit: () => {
      applyRawEditorText();
    },
    onCursorChange: () => {
      updateRawPaneInfo();
    },
    onFormatRequest: () => {
      if (rawEditorDirty && !applyRawEditorText()) return;
      wb.formatDocument();
    },
  });

  const rawWrapBtn = makeMiniIconBtn(
    'wrap-text',
    () => {
      const next = !rawEditor.getWordWrap();
      rawEditor.setWordWrap(next);
      applyToggleBtnStyle(rawWrapBtn, next);
    },
    'wrap',
  );
  const initialWordWrap = wb.settings.peek().stringWordWrap;
  rawEditor.setWordWrap(initialWordWrap);
  applyToggleBtnStyle(rawWrapBtn, initialWordWrap);
  const rawMinimapBtn = makeMiniIconBtn(
    'sidebar',
    () => {
      const next = !rawEditor.getMinimap();
      rawEditor.setMinimap(next);
      applyToggleBtnStyle(rawMinimapBtn, next);
    },
    'minimap',
  );
  const rawFindBtn = makeMiniIconBtn(
    'search',
    () => {
      rawEditor.openFind(false);
    },
    'find',
  );
  const rawFormatBtn = makeMiniBtn(
    'Format',
    () => {
      if (rawEditorDirty && !applyRawEditorText()) return;
      wb.formatDocument();
    },
    'format',
  );
  const rawMinifyBtn = makeMiniBtn(
    'Minify',
    () => {
      if (rawEditorDirty && !applyRawEditorText()) return;
      wb.minifyDocument();
    },
    'minify',
  );
  const rawApplyBtn = makeMiniBtn(
    'Apply',
    () => {
      applyRawEditorText();
    },
    'apply',
  );
  const rawDiffBtn = makeMiniBtn(
    'Diff',
    () => {
      wb.openDiffModal();
    },
    'diff',
  );
  applyToggleBtnStyle(rawWrapBtn, rawEditor.getWordWrap());
  applyToggleBtnStyle(rawMinimapBtn, rawEditor.getMinimap());
  rawActions.append(
    rawWrapBtn,
    rawMinimapBtn,
    rawFindBtn,
    rawActionSep,
    rawFormatBtn,
    rawMinifyBtn,
    rawApplyBtn,
    rawDiffBtn,
  );
  rawHeader.append(rawInfoGroup, rawActions);
  rawPane.append(rawHeader, rawEditor.element);

  function updateRawPaneLabels(): void {
    const isEn = wb.locale.peek().toLowerCase().startsWith('en');
    rawWrapBtn.title = isEn ? 'Toggle word wrap' : '切换自动换行';
    rawWrapBtn.setAttribute('aria-label', rawWrapBtn.title);
    rawMinimapBtn.title = isEn ? 'Toggle minimap' : '切换代码缩略图';
    rawMinimapBtn.setAttribute('aria-label', rawMinimapBtn.title);
    rawFindBtn.title = isEn
      ? 'Find in source (Ctrl+F)'
      : '在源码中查找 (Ctrl+F)';
    rawFindBtn.setAttribute('aria-label', rawFindBtn.title);
    rawFormatBtn.textContent = isEn ? 'Format' : '格式化';
    rawMinifyBtn.textContent = isEn ? 'Minify' : '压缩';
    rawApplyBtn.textContent = isEn ? 'Apply' : '应用';
    rawApplyBtn.title = isEn
      ? 'Apply source edits to tree (Ctrl+Enter)'
      : '应用源码更改到树视图 (Ctrl+Enter)';
    rawDiffBtn.textContent = isEn ? 'Changes' : '更改';
  }

  function updateRawPaneInfo(): void {
    const isEn = wb.locale.peek().toLowerCase().startsWith('en');
    const text = rawEditor.value;
    const lineCount = text.length === 0 ? 0 : text.split(/\r?\n/).length;
    const pos = rawEditor.cursorPosition;
    const formatLabel = wb.formatLabel.peek() || 'JSON';
    rawInfoSpan.textContent = `${formatLabel} · ${lineCount}L · ${pos.line}:${pos.column}`;
    rawUnsyncedText.textContent = isEn ? 'Unsynced' : '未同步';
    rawUnsyncedBadge.style.display = rawEditorDirty ? 'inline-flex' : 'none';
    rawApplyBtn.disabled = !rawEditorDirty;
    rawApplyBtn.style.opacity = rawEditorDirty ? '1' : '0.45';
    rawApplyBtn.style.cursor = rawEditorDirty ? 'pointer' : 'default';
  }

  function applyRawEditorText(): boolean {
    const ok = wb.applyRawSourceText(rawEditor.value);
    if (ok) {
      deps.setRawDraft(null);
      rawEditorDirty = false;
    }
    updateRawPaneInfo();
    return ok;
  }

  function selectRawRange(start: number, end: number): void {
    rawEditor.focus();
    rawEditor.setSelectionRange(start, end);
  }

  function syncThemeAndTypography(
    mode: 'dark' | 'light',
    fontSizePx: number,
    lineHeightPx: number,
    fontMono?: string,
  ): void {
    rawEditor.syncThemeAndTypography(mode, fontSizePx, lineHeightPx, fontMono);
  }

  function remeasureFonts(): void {
    rawEditor.remeasureFonts();
  }

  updateRawPaneLabels();
  updateRawPaneInfo();

  let sashDragging = false;
  const onSashPointerDown = (ev: PointerEvent): void => {
    if (!wb.hasOpenDocument.peek() || wb.viewMode.peek() !== 'split') {
      return;
    }
    ev.preventDefault();
    sashDragging = true;
    try {
      splitSash.setPointerCapture?.(ev.pointerId);
    } catch {
      // ignore pointer capture failures
    }
  };
  const onSashPointerMove = (ev: PointerEvent): void => {
    if (!sashDragging) return;
    if (!wb.hasOpenDocument.peek() || wb.viewMode.peek() !== 'split') return;
    const containerRect = container.getBoundingClientRect();
    if (containerRect.width <= 0) return;
    const rawRatio =
      (containerRect.right - ev.clientX) / containerRect.width;
    const ratio = Math.max(0.2, Math.min(0.8, rawRatio));
    deps.setSplitPaneRatio(ratio);
    rawPane.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
    rawEditor.layout();
  };
  const onSashPointerUp = (ev: PointerEvent): void => {
    if (!sashDragging) return;
    sashDragging = false;
    try {
      splitSash.releasePointerCapture?.(ev.pointerId);
    } catch {
      // ignore pointer capture failures
    }
  };
  const onSashDoubleClick = (ev: MouseEvent): void => {
    if (!wb.hasOpenDocument.peek() || wb.viewMode.peek() !== 'split') {
      return;
    }
    ev.preventDefault();
    deps.setSplitPaneRatio(0.42);
    rawPane.style.flex = '0 0 42.00%';
    rawEditor.layout();
  };
  splitSash.addEventListener('pointerdown', onSashPointerDown);
  splitSash.addEventListener('dblclick', onSashDoubleClick);
  doc.addEventListener('pointermove', onSashPointerMove);
  doc.addEventListener('pointerup', onSashPointerUp);
  doc.addEventListener('pointercancel', onSashPointerUp);

  // -------------------------------------------------------------------------
  // Raw pane language / draft / diagnostics / theme syncing effects
  // -------------------------------------------------------------------------
  let lastSyncedTabId = '';
  let lastSyncedStore: ReturnType<JsonWorkbenchState['store']> | null = null;
  let lastSyncedRev = -1;
  let lastSyncedMode: ReturnType<JsonWorkbenchState['viewMode']> | null = null;
  let hadRawDraft = false;

  const stopRawPaneEffect = runEffect(() => {
    const hasOpen = wb.hasOpenDocument();
    const mode = wb.viewMode();
    const rev = wb.rev();
    const store = wb.store();
    const rawDraftText = deps.getRawDraftText();
    const rawDraftDirty = deps.getRawDraftDirty();
    const activeTabId = wb.activeTabId();
    const activeSchema = wb.activeSchema();
    const activeSchemaUri = wb.activeSchemaUri();
    wb.locale();
    wb.formatLabel();
    wb.dirty();
    if (!hasOpen) {
      rawEditor.setVisible(false);
      rawEditor.value = '';
      rawEditorDirty = false;
      hadRawDraft = false;
      lastSyncedTabId = '';
      lastSyncedStore = null;
      lastSyncedRev = -1;
      updateRawPaneLabels();
      updateRawPaneInfo();
      return;
    }
    if (mode !== 'split' && mode !== 'raw') {
      rawEditor.setVisible(false);
      lastSyncedMode = mode;
      return;
    }
    rawEditor.setVisible(true);
    const resolvedLanguage = deps.resolveEditorLanguage();
    deps.applyEditorLanguage(rawEditor, resolvedLanguage);
    if (activeTabId !== lastSyncedTabId) {
      rawEditor.setActiveTab(activeTabId, undefined, resolvedLanguage);
      lastSyncedTabId = activeTabId;
    }
    const docChanged =
      store !== lastSyncedStore ||
      rev !== lastSyncedRev ||
      (lastSyncedMode !== 'split' && lastSyncedMode !== 'raw');
    if (rawDraftText !== null) {
      if (rawEditor.value !== rawDraftText) {
        rawEditor.value = rawDraftText;
      }
      rawEditorDirty = rawDraftDirty;
      lastSyncedStore = store;
      lastSyncedRev = rev;
      hadRawDraft = true;
    } else if (docChanged || hadRawDraft) {
      const nextText = wb.exportPatchedText();
      if (rawEditor.value !== nextText) {
        rawEditor.value = nextText;
      }
      rawEditorDirty = false;
      lastSyncedStore = store;
      lastSyncedRev = rev;
      hadRawDraft = false;
    } else {
      rawEditorDirty = rawDraftDirty;
    }
    rawEditor.syncSchema(activeSchema, activeSchemaUri);
    lastSyncedMode = mode;
    updateRawPaneLabels();
    updateRawPaneInfo();
  });

  const stopEditorLanguagesEffect = runEffect(() => {
    wb.facets.version();
    rawEditor.syncLanguages(wb.facets.queryGlobal(EditorLanguageFacet));
  });

  const stopRawDiagnosticsEffect = runEffect(() => {
    const hasOpen = wb.hasOpenDocument();
    const mode = wb.viewMode();
    wb.activeTabId();
    const diagnostics = wb.diagnostics();
    if (!hasOpen || (mode !== 'raw' && mode !== 'split')) {
      rawEditor.setDiagnosticsMarkers('typetree-schema', []);
      return;
    }
    const markers: MonacoDiagnosticMarker[] = [];
    for (const diagnostic of diagnostics) {
      if (
        diagnostic.source !== 'schema' &&
        diagnostic.source !== 'duplicate'
      ) {
        continue;
      }
      if (typeof diagnostic.line !== 'number' || diagnostic.line < 1) continue;
      markers.push({
        severity: diagnostic.severity === 'hint' ? 'info' : diagnostic.severity,
        message: diagnostic.message,
        startLineNumber: diagnostic.line,
        startColumn: Math.max(1, diagnostic.column ?? 1),
        endLineNumber: diagnostic.line,
        endColumn: Math.max(1, (diagnostic.column ?? 1) + 1),
        ...(diagnostic.code !== undefined ? { code: diagnostic.code } : {}),
      });
    }
    rawEditor.setDiagnosticsMarkers('typetree-schema', markers);
  });

  function syncWordWrap(enabled: boolean): void {
    rawEditor.setWordWrap(enabled);
    applyToggleBtnStyle(rawWrapBtn, enabled);
  }

  function disposeTab(tabId: string): void {
    rawEditor.disposeTab(tabId);
  }

  function dispose(): void {
    stopRawPaneEffect();
    stopEditorLanguagesEffect();
    stopRawDiagnosticsEffect();
    splitSash.removeEventListener('pointerdown', onSashPointerDown);
    splitSash.removeEventListener('dblclick', onSashDoubleClick);
    doc.removeEventListener('pointermove', onSashPointerMove);
    doc.removeEventListener('pointerup', onSashPointerUp);
    doc.removeEventListener('pointercancel', onSashPointerUp);
    rawEditor.dispose();
  }

  return {
    rawEditor,
    updateRawPaneLabels,
    updateRawPaneInfo,
    applyRawEditorText,
    selectRawRange,
    syncThemeAndTypography,
    remeasureFonts,
    syncWordWrap,
    disposeTab,
    dispose,
  };
}
