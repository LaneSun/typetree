import {
  FLAG_IS_KEY,
  FocusLayer,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  effect as runEffect,
  type DocReader,
  type FocusKeyEvent,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import {
  FloatingInlineEditor,
  HybridRenderer,
  LayoutArena,
  PointerController,
  TextMeasurer,
  ViewportLayoutController,
  attachCanvasScrollbars,
  compileSceneIR,
  computeCursorVisual,
  computeRangeVisual,
  hitTestLayout,
  paintOverlayCursor,
  paintOverlayRange,
  paintSearchHighlights,
  type ColResizeGuide,
  type FrameCamera,
  type HandleKind,
  type HitTarget,
  type InlineCompletionItem,
  type OverlayRangeVisual,
  type OverlayState,
  type Rect,
  type ThemePaletteSnapshot,
} from '@typetree/layout-renderer';
import {
  JSON_WIDGET_MULTILINE,
  JSON_WIDGET_STYLE_CSS,
  buildClearTransaction,
  buildDeleteSelectionTransaction,
  buildDuplicateSelectionTransaction,
  buildExtractTransaction,
  buildGhostCellInsertTransaction,
  buildMatrixScaleTransaction,
  buildMatrixStepColumnsTransaction,
  buildQuickInsertTransaction,
  buildRestructTransaction,
  buildToggleBooleanTransaction,
  childIdsOf,
  createJsonAtomicWidgetSlots,
  createJsonNodeDescriber,
  detectTabularKind,
  isJsonArray,
  isJsonError,
  isValidJsonNumber,
  navigateSelection,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  selectAllSiblings,
  selectWidgetForSchemaType,
  type JsonQuickInsertKind,
  type JsonViewStateStore,
} from '@typetree/plugin-json';
import { SchemaFacet } from '@typetree/plugin-sdk';
import {
  registerAllElements,
  renderIconSvg,
  type PortalHandle,
  type TtCodeEditorElement,
} from '@typetree/ui-shell';
import type { JsonWorkbenchState } from './json-workbench-state.js';

if (typeof customElements !== 'undefined') {
  registerAllElements();
}

const WIDGET_STYLE_TAG_ID = 'tt-json-widgets-style';

export function createEffectiveViewportPalette(
  base: ThemePaletteSnapshot,
  fontSizePx: number,
): ThemePaletteSnapshot {
  const safeFont =
    Number.isFinite(fontSizePx) && fontSizePx > 0
      ? Math.round(fontSizePx)
      : base.fontSizePx;
  const lineHeightPx = Math.round(safeFont * 1.5);
  if (base.fontSizePx === safeFont && base.lineHeightPx === lineHeightPx) {
    return base;
  }
  return {
    ...base,
    fontSizePx: safeFont,
    lineHeightPx,
  };
}

interface TableCellContext {
  readonly tableId: NodeId;
  readonly rowId: NodeId;
  readonly colKey: string;
}

function ensureWidgetStyleSheet(doc: Document): void {
  if (doc.getElementById(WIDGET_STYLE_TAG_ID) !== null) return;
  const style = doc.createElement('style');
  style.id = WIDGET_STYLE_TAG_ID;
  style.textContent = JSON_WIDGET_STYLE_CSS;
  doc.head.appendChild(style);
}

function createCanvasTextMeasurer(
  doc: Document,
  fontSizePx: number,
  lineHeightPx: number,
): {
  readonly measurer: TextMeasurer;
  readonly resetFontCache: () => void;
} {
  const measureCanvas = doc.createElement('canvas');
  const ctx = measureCanvas.getContext('2d');
  if (ctx === null) {
    const measurer = new TextMeasurer({
      fontSize: fontSizePx,
      lineHeight: lineHeightPx,
    });
    return { measurer, resetFontCache: () => measurer.clearCache() };
  }
  let lastFont = '';
  const measurer = new TextMeasurer({
    fontSize: fontSizePx,
    lineHeight: lineHeightPx,
    measureFn: (text: string, mono: boolean, fontSize: number): number => {
      const family = mono
        ? "'JetBrains Mono', ui-monospace, monospace"
        : 'system-ui, -apple-system, sans-serif';
      const nextFont = `${fontSize}px ${family}`;
      if (nextFont !== lastFont) {
        ctx.font = nextFont;
        lastFont = nextFont;
      }
      return Math.ceil(ctx.measureText(text).width + 0.5);
    },
  });
  return {
    measurer,
    resetFontCache: () => {
      lastFont = '';
      ctx.font = `${fontSizePx}px sans-serif`;
      measurer.clearCache();
    },
  };
}

function findFirstTabularNode(reader: DocReader, rootId: NodeId): NodeId | null {
  if (rootId === NONE_ID || !reader.exists(rootId)) return null;
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  let visited = 0;
  while (stack.length > 0 && visited < 5000) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    visited += 1;
    if (detectTabularKind(reader, id) !== null) return id;
    let child = reader.firstChild(id);
    const children: NodeId[] = [];
    while (child !== NONE_ID) {
      children.push(child);
      child = reader.nextSibling(child);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const next = children[i];
      if (next !== undefined) stack.push(next);
    }
  }
  return null;
}

const QUICK_INSERT_HOTKEYS: Readonly<Record<string, JsonQuickInsertKind>> = {
  c: 'null',
  n: 'number',
  x: 'string',
  b: 'boolean',
  '[': 'array',
  v: 'varray',
  '{': 'object',
  h: 'hobject',
};

function isNonKeyBooleanScalar(reader: DocReader, nodeId: NodeId): boolean {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
  if (reader.kind(nodeId) !== NodeKind.Scalar) return false;
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) return false;
  const sub = reader.subKind(nodeId);
  return sub === ScalarSubKind.BoolTrue || sub === ScalarSubKind.BoolFalse;
}

function isEditableScalar(reader: DocReader, nodeId: NodeId): boolean {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
  if (reader.kind(nodeId) !== NodeKind.Scalar) return false;
  return !isJsonError(reader, nodeId);
}

function isInteractiveControlTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false;
  const maybeTag = (target as { readonly tagName?: unknown }).tagName;
  if (typeof maybeTag === 'string') {
    const tag = maybeTag.toUpperCase();
    if (
      tag === 'INPUT' ||
      tag === 'BUTTON' ||
      tag === 'SELECT' ||
      tag === 'TEXTAREA' ||
      tag === 'A' ||
      tag === 'TT-INPUT' ||
      tag === 'TT-NUMBER-INPUT' ||
      tag === 'TT-CODE-EDITOR'
    ) {
      return true;
    }
  }
  const maybeClosest = (target as { readonly closest?: unknown }).closest;
  if (typeof maybeClosest === 'function') {
    const hit = (
      maybeClosest as (selector: string) => Element | null
    ).call(
      target,
      'input, button, select, a, [data-tt-widget], .tt-json-widget, [data-tt-text-input]',
    );
    if (hit !== null) return true;
  }
  return false;
}

export function mountJsonWorkbenchViewport(
  host: HTMLElement,
  wb: JsonWorkbenchState,
): Disposer {
  const doc = host.ownerDocument;
  ensureWidgetStyleSheet(doc);
  let disposed = false;

  const container = doc.createElement('div');
  container.className = 'tt-json-viewport-split';
  container.style.position = 'absolute';
  container.style.inset = '0';
  container.style.display = 'flex';
  container.style.overflow = 'hidden';
  host.appendChild(container);

  const canvasHost = doc.createElement('div');
  canvasHost.className = 'tt-hybrid-canvas-host';
  canvasHost.tabIndex = 0;
  canvasHost.style.position = 'relative';
  canvasHost.style.flex = '1 1 0%';
  canvasHost.style.minWidth = '0';
  canvasHost.style.height = '100%';
  canvasHost.style.overflow = 'hidden';
  canvasHost.style.overflow = 'clip';
  canvasHost.style.outline = 'none';
  container.appendChild(canvasHost);

  const rawPane = doc.createElement('div');
  rawPane.className = 'tt-json-raw-pane';
  rawPane.style.position = 'relative';
  rawPane.style.flex = '0 0 42%';
  rawPane.style.minWidth = '280px';
  rawPane.style.height = '100%';
  rawPane.style.flexDirection = 'column';
  rawPane.style.overflow = 'hidden';
  rawPane.style.display = 'none';
  rawPane.style.borderLeft = '1px solid var(--tt-border)';
  rawPane.style.background = 'var(--tt-bg-sunken)';
  rawPane.style.color = 'var(--tt-fg)';
  rawPane.style.fontFamily = 'var(--tt-font-mono)';
  rawPane.style.fontSize = 'var(--tt-font-size)';
  rawPane.style.lineHeight = 'var(--tt-line-height)';
  container.appendChild(rawPane);

  const inlinePortalFallback = doc.createElement('div');
  inlinePortalFallback.setAttribute('data-tt-inline-portal-fallback', '');
  inlinePortalFallback.style.position = 'fixed';
  inlinePortalFallback.style.inset = '0';
  inlinePortalFallback.style.pointerEvents = 'none';
  inlinePortalFallback.style.zIndex = '930';
  inlinePortalFallback.style.overflow = 'visible';
  doc.body.appendChild(inlinePortalFallback);

  const getInlinePortalRoot = (): HTMLElement =>
    wb.ui.portal.rootEl ?? inlinePortalFallback;

  const initialSettings = wb.settings.peek();
  const initialFontSizePx = initialSettings.fontSizePx;
  const initialMeasurer = createCanvasTextMeasurer(
    doc,
    initialFontSizePx,
    Math.round(initialFontSizePx * 1.5),
  );
  let measurer: TextMeasurer = initialMeasurer.measurer;
  let resetFontCache: () => void = initialMeasurer.resetFontCache;

  const createMeasurerFromSettings = (): void => {
    const settings = wb.settings.peek();
    const fontSizePx = settings.fontSizePx;
    const lineHeightPx = Math.round(fontSizePx * 1.5);
    const created = createCanvasTextMeasurer(doc, fontSizePx, lineHeightPx);
    measurer = created.measurer;
    resetFontCache = created.resetFontCache;
  };

  const arena = new LayoutArena(measurer);

  const cameraListeners = new Set<() => void>();
  const notifyCameraListeners = (): void => {
    for (const cb of [...cameraListeners]) {
      cb();
    }
  };

  const columnPreviews = new Map<NodeId, number>();
  const colWidthPreviews = new Map<string, number>();
  let hoveredHandle: HandleKind | null = null;
  let activeHandle: HandleKind | null = null;
  let scalerBadge: string | undefined;
  let lastRangeVisual: OverlayRangeVisual | null = null;
  let colResizeGuide: ColResizeGuide | null = null;
  let activeInlineCellCtx: TableCellContext | null = null;
  let layoutDirty = true;

  const resolveActiveRootId = (reader: DocReader): NodeId => {
    if (wb.drillStack.canPop && reader.exists(wb.drillStack.activeRootId)) {
      return wb.drillStack.activeRootId;
    }
    if (wb.viewMode.peek() === 'table') {
      const tbl = findFirstTabularNode(reader, reader.rootId);
      if (tbl !== null) return tbl;
    }
    return reader.rootId;
  };

  const resolveNodeRect = (nodeId: NodeId): Rect | undefined => {
    const direct = arena.getBox(nodeId)?.rect;
    if (direct !== undefined) return direct;
    const tables = arena.tableRegions();
    for (const tbl of tables) {
      let rowIdx = tbl.rowIndexMap.get(nodeId);
      if (rowIdx === undefined && tbl.rowIndexMap.size === 0) {
        const fallbackIdx = tbl.rows.indexOf(nodeId);
        if (fallbackIdx >= 0) rowIdx = fallbackIdx;
      }
      if (rowIdx !== undefined) {
        const y = tbl.rowY[rowIdx] ?? tbl.rowsStartY + rowIdx * tbl.rowStepY;
        return {
          x: tbl.rect.x,
          y,
          width: tbl.rect.width,
          height: tbl.rowHeight,
        };
      }
      for (const cell of tbl.cells) {
        if (cell.cellNodeId === nodeId) return cell.rect;
      }
      const reader = wb.store.peek().reader;
      if (!reader.exists(nodeId)) continue;
      const parentId = reader.parent(nodeId);
      if (parentId === NONE_ID || !tbl.rowIndexMap.has(parentId)) continue;
      for (const col of tbl.columns) {
        if (col.isExtra === true || col.key === '_extra') continue;
        if (tbl.meta.getCellNodeId?.(parentId, col.key) === nodeId) {
          const rect = tbl.getCellRect(parentId, col.key);
          if (rect !== undefined) return rect;
        }
      }
    }
    return undefined;
  };

  const domSlots = createJsonAtomicWidgetSlots({
    onCommitScalar: (nodeId, nextValue) => {
      wb.commitWidgetScalar(nodeId, nextValue);
    },
    onSelectNode: (nodeId) => {
      canvasHost.focus();
      wb.selectNode(nodeId);
    },
    onOpenMultiline: (nodeId) => {
      openEditorForNode(nodeId, undefined, undefined, { forceMultiline: true });
    },
    onOpenUrl: (url) => {
      wb.ui.notify(`URL → ${url}`, { hue: 'cyan' });
    },
    getEvaluatedType: (reader, nodeId) => wb.resolveSchemaForNode(reader, nodeId),
    portal: wb.ui.portal,
    getDocumentColors: () => wb.getDocumentColors(),
    subscribeCamera: (cb) => {
      cameraListeners.add(cb);
      return () => {
        cameraListeners.delete(cb);
      };
    },
  });

  const ensureLayout = (): void => {
    if (!layoutDirty) return;
    layoutDirty = false;
    const store = wb.store.peek();
    const reader = store.reader;
    const diagMap = wb.diagnosticMap.peek();
    const rootId = resolveActiveRootId(reader);
    const settings = wb.settings.peek();
    const hasWidgets = wb.activeSchemaHasWidgets();
    const viewState: JsonViewStateStore = {
      get version(): number {
        return wb.viewState.version;
      },
      get(nodeId) {
        return wb.viewState.get(nodeId);
      },
      setLensMode(nodeId, mode) {
        wb.viewState.setLensMode(nodeId, mode);
      },
      getMatrixColumns(nodeId) {
        return (
          columnPreviews.get(nodeId) ?? wb.viewState.getMatrixColumns(nodeId)
        );
      },
      setMatrixColumns(nodeId, cols) {
        wb.viewState.setMatrixColumns(nodeId, cols);
      },
      getTableConfig(nodeId) {
        const base = wb.viewState.getTableConfig(nodeId);
        const prefix = `${nodeId}:`;
        let hasPreview = false;
        for (const key of colWidthPreviews.keys()) {
          if (key.startsWith(prefix)) {
            hasPreview = true;
            break;
          }
        }
        const baseMax = base?.maxPreviewRows;
        const defaultMax =
          nodeId === rootId || wb.viewMode.peek() === 'table'
            ? Number.POSITIVE_INFINITY
            : settings.maxInlinePreviewRows;
        if (!hasPreview) {
          if (baseMax !== undefined) return base;
          if (base === undefined) return { maxPreviewRows: defaultMax };
          return { ...base, maxPreviewRows: defaultMax };
        }
        const mergedWidths: Record<string, number> = {};
        let hasWidths = false;
        if (base?.columnWidths !== undefined) {
          for (const key of Object.keys(base.columnWidths)) {
            if (
              key === '__proto__' ||
              key === 'constructor' ||
              key === 'prototype'
            ) {
              continue;
            }
            const value = base.columnWidths[key];
            if (typeof value === 'number' && Number.isFinite(value)) {
              Object.defineProperty(mergedWidths, key, {
                value,
                enumerable: true,
                writable: true,
                configurable: true,
              });
              hasWidths = true;
            }
          }
        }
        for (const [key, width] of colWidthPreviews) {
          if (!key.startsWith(prefix)) continue;
          const colKey = key.slice(prefix.length);
          if (
            colKey.length === 0 ||
            colKey === '__proto__' ||
            colKey === 'constructor' ||
            colKey === 'prototype'
          ) {
            continue;
          }
          Object.defineProperty(mergedWidths, colKey, {
            value: width,
            enumerable: true,
            writable: true,
            configurable: true,
          });
          hasWidths = true;
        }
        return {
          ...(base ?? {}),
          ...(hasWidths ? { columnWidths: mergedWidths } : {}),
          maxPreviewRows: baseMax !== undefined ? baseMax : defaultMax,
        };
      },
      updateTableConfig(nodeId, updater) {
        wb.viewState.updateTableConfig(nodeId, updater);
      },
      isCollapsed(nodeId) {
        return wb.viewState.isCollapsed(nodeId);
      },
      setCollapsed(nodeId, collapsed) {
        wb.viewState.setCollapsed(nodeId, collapsed);
      },
      toggleCollapsed(nodeId) {
        return wb.viewState.toggleCollapsed(nodeId);
      },
      foldAll(r, minDepth) {
        wb.viewState.foldAll(r, minDepth);
      },
      unfoldAll() {
        wb.viewState.unfoldAll();
      },
      clear() {
        wb.viewState.clear();
      },
      exportByPointer(r) {
        return wb.viewState.exportByPointer(r);
      },
      importByPointer(r, snapshot) {
        wb.viewState.importByPointer(r, snapshot);
      },
      applyViewEffect(nodeId, key, value) {
        wb.viewState.applyViewEffect(nodeId, key, value);
      },
      subscribe(listener) {
        return wb.viewState.subscribe(listener);
      },
    };

    const describer = createJsonNodeDescriber({
      viewState,
      diagnosticsByNode: diagMap,
      widgetResolver: (r, nid) => {
        if (!hasWidgets) return undefined;
        const evaluated = wb.resolveSchemaForNode(r, nid);
        if (evaluated === null) return undefined;
        const slot = selectWidgetForSchemaType(evaluated, r, nid);
        if (
          slot === JSON_WIDGET_MULTILINE &&
          evaluated.uiHint?.widget !== 'multiline'
        ) {
          return undefined;
        }
        return slot;
      },
      schemaColumnsResolver: (r, nid) => wb.inferSchemaColumns(r, nid),
      showTableSummaryRow: settings.showTableSummaryRow,
      rootViewMode: wb.viewMode.peek() === 'table' ? 'table' : 'auto',
    });

    arena.compute(reader, describer, {
      rootId,
      store,
      measurer,
      domSlots,
      padding: 10,
    });
  };

  const renderer = new HybridRenderer({
    domSlots,
    overlayHooks: {
      paintRange: paintOverlayRange,
      paintCursor: paintOverlayCursor,
      paintSearch: paintSearchHighlights,
    },
  });
  renderer.attach(canvasHost);

  const inlineEditor = new FloatingInlineEditor({
    host: canvasHost,
    focusStack: wb.focusStack,
    onRestoreFocus: () => {
      canvasHost.focus();
    },
  });

  const getEffectivePalette = (): ThemePaletteSnapshot =>
    createEffectiveViewportPalette(
      wb.theme.palette.peek(),
      wb.settings.peek().fontSizePx,
    );
  let appliedFontSizePx = initialFontSizePx;
  const initialPalette = getEffectivePalette();
  renderer.setPalette(initialPalette);
  inlineEditor.setPalette(initialPalette);

  let extraPopoverHandle: PortalHandle | null = null;

  const clock = new ViewportLayoutController({
    renderer,
    overscrollPad: 32,
    onComputeFrame: (camera: FrameCamera) => {
      ensureLayout();
      const store = wb.store.peek();
      const reader = store.reader;
      const rev = store.revSignal.peek();
      const packet = compileSceneIR(arena, camera, reader, rev);
      const selection = store.selection.peek();
      const palette = getEffectivePalette();
      const focused = doc.activeElement === canvasHost || !inlineEditor.isOpen;

      const range = computeRangeVisual(
        selection,
        arena,
        reader,
        focused,
        scalerBadge,
      );
      lastRangeVisual = range;
      const cursor = computeCursorVisual(selection, arena, reader, focused);

      const searchHighlights: Rect[] = [];
      let activeSearchHighlight: Rect | null = null;
      if (wb.searchOpen.peek()) {
        const matchIds = wb.searchMatchIds.peek();
        const activeMatchNodeId = wb.searchActiveNodeId.peek();
        if (matchIds.size > 0) {
          let inspected = 0;
          for (const nid of matchIds) {
            if (inspected >= 500 || searchHighlights.length >= 500) break;
            inspected += 1;
            const rect = resolveNodeRect(nid);
            if (rect === undefined) continue;
            searchHighlights.push(rect);
            if (nid === activeMatchNodeId) activeSearchHighlight = rect;
          }
        }
      }

      const overlay: OverlayState = {
        range,
        cursor,
        hoveredHandle,
        activeHandle,
        searchHighlights,
        activeSearchHighlight,
        colResizeGuide,
      };

      return { packet, overlay, palette, reader };
    },
    onCameraChange: (camera: FrameCamera) => {
      notifyCameraListeners();
      if (inlineEditor.isOpen && inlineEditor.activeNodeId !== null) {
        if (activeInlineCellCtx !== null) {
          const cellRect = arena.getCellRect(
            activeInlineCellCtx.tableId,
            activeInlineCellCtx.rowId,
            activeInlineCellCtx.colKey,
          );
          if (cellRect !== undefined) {
            inlineEditor.reposition(cellRect, camera);
            return;
          }
        }
        const box = arena.getBox(inlineEditor.activeNodeId);
        if (box !== undefined) {
          inlineEditor.reposition(box.rect, camera, box.descriptor.decor);
          return;
        }
        const fallbackRect = resolveNodeRect(inlineEditor.activeNodeId);
        if (fallbackRect !== undefined) {
          inlineEditor.reposition(fallbackRect, camera);
        }
      }
    },
  });

  clock.setProfiler({
    onFrame: (sample) => {
      wb.setFrameMs(sample.frameMs);
    },
  });
  clock.attach(canvasHost);

  const scrollbars = attachCanvasScrollbars(canvasHost, clock);

  const unsubMetrics = clock.subscribeMetrics((bounds) => {
    wb.setZoomPercent(Math.round(bounds.zoom * 100));
    notifyCameraListeners();
  });

  const unregViewportActions = wb.registerViewportActions({
    zoomIn: () => {
      const b = clock.getScrollBounds();
      clock.zoomAt(Math.min(4, b.zoom * 1.15), b.viewWidth / 2, b.viewHeight / 2);
    },
    zoomOut: () => {
      const b = clock.getScrollBounds();
      clock.zoomAt(
        Math.max(0.25, b.zoom / 1.15),
        b.viewWidth / 2,
        b.viewHeight / 2,
      );
    },
    zoomReset: () => {
      const b = clock.getScrollBounds();
      clock.zoomAt(1, b.viewWidth / 2, b.viewHeight / 2);
    },
    zoomFit: () => {
      ensureLayout();
      clock.fitContent(24);
    },
    scrollToNode: (nodeId) => {
      ensureLayout();
      const rect = resolveNodeRect(nodeId);
      if (rect !== undefined) {
        clock.ensureVisible(rect, 32);
        clock.markDirty();
      }
    },
    resetMeasurer: () => {
      createMeasurerFromSettings();
      resetFontCache();
      layoutDirty = true;
      clock.markDirty();
      const effective = getEffectivePalette();
      renderer.setPalette(effective);
      inlineEditor.setPalette(effective);
    },
    openNodeEditor: (nodeId, opts) => {
      ensureLayout();
      const cellRect =
        opts?.tableCellCtx !== undefined
          ? arena.getCellRect(
              opts.tableCellCtx.tableId,
              opts.tableCellCtx.rowId,
              opts.tableCellCtx.colKey,
            )
          : undefined;
      const rect = cellRect ?? resolveNodeRect(nodeId);
      if (rect !== undefined) {
        clock.ensureVisible(rect, 32);
        clock.markDirty();
      }
      openEditorForNode(
        nodeId,
        rect,
        opts?.tableCellCtx,
        opts?.forceMultiline === true ? { forceMultiline: true } : undefined,
      );
    },
  });

  function openEditorForNode(
    nodeId: NodeId,
    overrideRect?: Rect,
    tableCellCtx?: TableCellContext,
    options?: { readonly forceMultiline?: boolean },
  ): void {
    const store = wb.store.peek();
    const reader = store.reader;
    if (!reader.exists(nodeId)) return;

    if (isJsonError(reader, nodeId)) {
      wb.openRepairErrorModal(nodeId);
      return;
    }
    if (reader.kind(nodeId) !== NodeKind.Scalar) return;

    const box = arena.getBox(nodeId);
    const rect =
      overrideRect ??
      (tableCellCtx !== undefined
        ? arena.getCellRect(
            tableCellCtx.tableId,
            tableCellCtx.rowId,
            tableCellCtx.colKey,
          )
        : undefined) ??
      box?.rect ??
      resolveNodeRect(nodeId);
    if (rect === undefined) return;

    const isKey = (reader.flags(nodeId) & FLAG_IS_KEY) !== 0;
    const subKind = reader.subKind(nodeId);
    const initialText = isKey
      ? readJsonKey(reader, nodeId)
      : subKind === ScalarSubKind.String
        ? readJsonString(reader, nodeId)
        : subKind === ScalarSubKind.Number || subKind === ScalarSubKind.BigInt
          ? readJsonNumberRaw(reader, nodeId)
          : reader.rawText(nodeId);
    const forceMultiline =
      options?.forceMultiline === true && !isKey && subKind === ScalarSubKind.String;
    const multiline =
      forceMultiline ||
      (!isKey && subKind === ScalarSubKind.String && initialText.includes('\n'));
    const hue = box?.descriptor.hue ?? (isKey ? 'cyan' : 'neutral');
    const isNumericValue =
      !isKey &&
      (subKind === ScalarSubKind.Number || subKind === ScalarSubKind.BigInt);

    let committedText = initialText;
    const commitText = (nextText: string): void => {
      if (nextText === committedText) return;
      if (isNumericValue && !isValidJsonNumber(nextText.trim())) {
        wb.ui.notify('Invalid JSON number (RFC 8259)', { hue: 'red' });
        return;
      }
      const err = wb.editScalar(nodeId, nextText);
      if (err !== null) {
        wb.ui.notify(err, { hue: 'red' });
        return;
      }
      committedText = nextText;
    };

    const evaluated = isNumericValue
      ? wb.resolveSchemaForNode(reader, nodeId)
      : null;
    const numericStep = isNumericValue
      ? {
          step: 1,
          integer:
            evaluated?.types.includes('integer') === true ||
            subKind === ScalarSubKind.BigInt,
          bigint: subKind === ScalarSubKind.BigInt,
          ...(evaluated?.minimum !== undefined
            ? { min: evaluated.minimum }
            : {}),
          ...(evaluated?.maximum !== undefined
            ? { max: evaluated.maximum }
            : {}),
        }
      : undefined;

    const hasSchema = wb.activeSchema.peek() !== null;
    const completions =
      isKey && hasSchema
        ? (query: string): readonly InlineCompletionItem[] => {
            const provider = wb.facets.first(SchemaFacet, NodeKind.Mapping);
            const raw =
              provider?.complete?.(wb.store.peek().reader, {
                type: 'nodes',
                anchorId: nodeId,
                focusId: nodeId,
                nodeIds: [nodeId],
              }) ?? [];
            const needle = query.trim().toLowerCase();
            const items: InlineCompletionItem[] = [];
            for (const item of raw) {
              if (needle.length > 0) {
                const matchesLabel = item.label.toLowerCase().includes(needle);
                const matchesInsert = item.insertText
                  .toLowerCase()
                  .includes(needle);
                if (!matchesLabel && !matchesInsert) continue;
              }
              items.push({
                label: item.label,
                insertText: item.insertText,
                ...(item.detail !== undefined ? { detail: item.detail } : {}),
                kind: item.kind,
                ...(item.kind === 'key' ? { badge: 'KEY' } : {}),
              });
            }
            return items;
          }
        : undefined;

    activeInlineCellCtx = tableCellCtx ?? null;
    inlineEditor.open(
      {
        nodeId,
        rect,
        initialText,
        multiline,
        mono: true,
        hue,
        align: isNumericValue ? 'right' : 'left',
        validate: isNumericValue
          ? (nextText: string): string | null =>
              isValidJsonNumber(nextText.trim())
                ? null
                : 'Invalid JSON number (RFC 8259)'
          : undefined,
        onCommit: (nextText: string) => {
          activeInlineCellCtx = null;
          commitText(nextText);
        },
        onCancel: () => {
          activeInlineCellCtx = null;
        },
        ...(numericStep !== undefined ? { numericStep } : {}),
        ...(completions !== undefined ? { completions } : {}),
        onTabCommit: (direction: 1 | -1, nextText: string): void => {
          activeInlineCellCtx = null;
          commitText(nextText);
          queueMicrotask(() => {
            if (!disposed) advanceInlineEdit(nodeId, direction, tableCellCtx);
          });
        },
        portalRoot: getInlinePortalRoot(),
      },
      {
        camera: clock.getCamera(),
        palette: getEffectivePalette(),
        decor: box?.descriptor.decor,
        selectAll: true,
        ...(forceMultiline ? { forceMultiline: true } : {}),
      },
    );
  }

  function openGhostCellEditor(
    tableId: NodeId,
    rowId: NodeId,
    colKey: string,
    rect: Rect,
  ): void {
    let committedText: string | null = null;
    const commitGhost = (nextText: string): void => {
      if (nextText === committedText) return;
      const trimmed = nextText.trim();
      if (trimmed.length === 0) return;
      let value: unknown = nextText;
      if (trimmed === 'null') value = null;
      else if (trimmed === 'true') value = true;
      else if (trimmed === 'false') value = false;
      else if (isValidJsonNumber(trimmed)) value = Number(trimmed);
      const tx = buildGhostCellInsertTransaction(
        wb.store.peek(),
        rowId,
        colKey,
        value,
      );
      if (tx !== null) wb.store.peek().dispatch(tx);
      committedText = nextText;
    };
    activeInlineCellCtx = { tableId, rowId, colKey };
    inlineEditor.open(
      {
        nodeId: rowId,
        rect,
        initialText: '',
        multiline: false,
        mono: true,
        hue: 'amber',
        onCommit: (nextText: string) => {
          activeInlineCellCtx = null;
          commitGhost(nextText);
        },
        onCancel: () => {
          activeInlineCellCtx = null;
        },
        onTabCommit: (direction: 1 | -1, nextText: string): void => {
          activeInlineCellCtx = null;
          commitGhost(nextText);
          queueMicrotask(() => {
            if (!disposed) {
              advanceInlineEdit(rowId, direction, { tableId, rowId, colKey });
            }
          });
        },
        portalRoot: getInlinePortalRoot(),
      },
      {
        camera: clock.getCamera(),
        palette: getEffectivePalette(),
        selectAll: true,
      },
    );
  }

  function closeExtraPopover(): void {
    const handle = extraPopoverHandle;
    if (handle === null) return;
    extraPopoverHandle = null;
    handle.close('programmatic');
  }

  function openExtraPropertiesPopover(
    tableId: NodeId,
    rowId: NodeId,
    clientX: number,
    clientY: number,
  ): void {
    closeExtraPopover();
    const entries = wb.getExtraRowProperties(tableId, rowId);
    if (entries.length === 0) return;
    const isEn = wb.locale.peek().toLowerCase().startsWith('en');
    extraPopoverHandle = wb.ui.portal.open({
      id: 'tt-extra-popover',
      anchor: {
        kind: 'rect',
        rect: {
          x: Math.round(clientX),
          y: Math.round(clientY),
          width: 0,
          height: 0,
        },
      },
      layer: 'popover',
      preferredPlacement: 'bottom-start',
      minWidth: 240,
      maxWidth: 380,
      maxHeight: 280,
      scrollBehavior: 'dismiss',
      outsideClick: 'swallow',
      focusLayer: 'popover',
      restoreFocusEl: canvasHost,
      onClose: () => {
        extraPopoverHandle = null;
      },
      render: (panelEl, close) => {
        panelEl.classList.add('tt-extra-popover');
        panelEl.setAttribute('role', 'dialog');
        const titleText = isEn
          ? `Extra properties (${entries.length})`
          : `额外属性 (${entries.length})`;
        panelEl.setAttribute('aria-label', titleText);
        panelEl.tabIndex = -1;

        const head = doc.createElement('div');
        head.className = 'tt-extra-popover-head';

        const title = doc.createElement('div');
        title.className = 'tt-extra-popover-title';
        title.textContent = titleText;

        const closeBtn = doc.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'tt-extra-popover-close';
        closeBtn.title = isEn ? 'Close' : '关闭';
        closeBtn.setAttribute('aria-label', isEn ? 'Close' : '关闭');
        closeBtn.innerHTML = renderIconSvg('x', 12);
        closeBtn.addEventListener('click', () => {
          close('programmatic');
        });
        head.append(title, closeBtn);

        const grid = doc.createElement('div');
        grid.className = 'tt-extra-popover-grid tt-scrollbar';

        for (const entry of entries) {
          const row = doc.createElement('div');
          row.className = 'tt-extra-popover-row';

          const cell = doc.createElement('button');
          cell.type = 'button';
          cell.className = 'tt-extra-popover-cell';
          const keyEl = doc.createElement('span');
          keyEl.className = 'tt-extra-popover-key';
          keyEl.textContent = entry.key;
          const valEl = doc.createElement('span');
          valEl.className = 'tt-extra-popover-val';
          valEl.textContent = entry.rawValue;
          valEl.title = entry.rawValue;
          cell.append(keyEl, valEl);
          cell.addEventListener('click', () => {
            close('programmatic');
            wb.revealNode(entry.valueId);
            try {
              const clipboard =
                typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
              const result = clipboard?.writeText(entry.rawValue);
              if (result !== undefined && typeof result.catch === 'function') {
                void result.catch(() => {});
              }
            } catch {
              // Ignore clipboard failures.
            }
            wb.ui.notify(
              isEn ? `Copied ${entry.key}` : `已复制 ${entry.key}`,
              { hue: 'cyan' },
            );
          });

          const promoteBtn = doc.createElement('button');
          promoteBtn.type = 'button';
          promoteBtn.className = 'tt-extra-popover-promote';
          promoteBtn.textContent = isEn ? '+ Col' : '+ 列';
          promoteBtn.title = isEn
            ? `Promote "${entry.key}" to column`
            : `将 "${entry.key}" 提升为列`;
          promoteBtn.addEventListener('click', () => {
            close('programmatic');
            wb.promoteExtraProperty(tableId, entry.key);
            wb.ui.notify(
              isEn
                ? `Promoted column "${entry.key}"`
                : `已提升列 "${entry.key}"`,
              { hue: 'cyan' },
            );
          });

          row.append(cell, promoteBtn);
          grid.append(row);
        }

        panelEl.append(head, grid);

        const dismiss = (): void => {
          close('programmatic');
        };
        cameraListeners.add(dismiss);
        const view = doc.defaultView;
        view?.addEventListener('resize', dismiss);
        return () => {
          cameraListeners.delete(dismiss);
          view?.removeEventListener('resize', dismiss);
        };
      },
    });
  }

  function advanceInlineEdit(
    fromNodeId: NodeId,
    direction: 1 | -1,
    tableCellCtx?: TableCellContext,
  ): void {
    ensureLayout();
    const store = wb.store.peek();
    const reader = store.reader;

    if (tableCellCtx !== undefined) {
      const tbl = arena
        .tableRegions()
        .find((region) => region.tableId === tableCellCtx.tableId);
      if (tbl === undefined) return;
      const dataColumns = tbl.columns.filter(
        (col) => col.isExtra !== true && col.key !== '_extra',
      );
      if (dataColumns.length === 0) return;
      let rowIdx = tbl.rowIndexMap.get(tableCellCtx.rowId);
      if (rowIdx === undefined) {
        const fallbackIdx = tbl.rows.indexOf(tableCellCtx.rowId);
        if (fallbackIdx >= 0) rowIdx = fallbackIdx;
      }
      const colIdx = dataColumns.findIndex(
        (col) => col.key === tableCellCtx.colKey,
      );
      if (rowIdx === undefined || colIdx < 0) return;
      const total = tbl.rows.length * dataColumns.length;
      if (total <= 0) return;
      const linear =
        (((rowIdx * dataColumns.length + colIdx + direction) % total) + total) %
        total;
      const nextRowIdx = Math.floor(linear / dataColumns.length);
      const nextColIdx = linear % dataColumns.length;
      const nextRowId = tbl.rows[nextRowIdx];
      const nextCol = dataColumns[nextColIdx];
      if (nextRowId === undefined || nextCol === undefined) return;
      const rect = tbl.getCellRect(nextRowId, nextCol.key);
      if (rect === undefined) return;
      const cellNodeId = tbl.meta.getCellNodeId?.(nextRowId, nextCol.key);
      const isGhost =
        tbl.meta.isGhostCell !== undefined
          ? tbl.meta.isGhostCell(nextRowId, nextCol.key)
          : tbl.meta.getCellNodeId !== undefined
            ? cellNodeId === undefined
            : false;
      const coord = {
        rowId: nextRowId,
        colKey: nextCol.key,
        ...(cellNodeId !== undefined ? { cellNodeId } : {}),
      };
      const nextSelection: SemanticSelection = {
        type: 'cells',
        containerId: tableCellCtx.tableId,
        anchor: coord,
        focus: coord,
      };
      wb.setSelection(nextSelection);
      clock.ensureVisible(rect, 32);
      clock.markDirty();
      if (cellNodeId !== undefined && !isGhost) {
        openEditorForNode(cellNodeId, rect, {
          tableId: tableCellCtx.tableId,
          rowId: nextRowId,
          colKey: nextCol.key,
        });
      } else {
        openGhostCellEditor(tableCellCtx.tableId, nextRowId, nextCol.key, rect);
      }
      return;
    }

    if (!reader.exists(fromNodeId)) return;
    const isKeyNode = (reader.flags(fromNodeId) & FLAG_IS_KEY) !== 0;
    if (isKeyNode) {
      if (direction === 1) {
        const nextId = reader.nextSibling(fromNodeId);
        if (nextId === NONE_ID || !isEditableScalar(reader, nextId)) return;
        const rect = resolveNodeRect(nextId);
        const nextSelection: SemanticSelection = {
          type: 'nodes',
          anchorId: nextId,
          focusId: nextId,
          nodeIds: [nextId],
        };
        wb.setSelection(nextSelection);
        if (rect !== undefined) clock.ensureVisible(rect, 32);
        clock.markDirty();
        openEditorForNode(nextId, rect);
        return;
      }
      const parentId = reader.parent(fromNodeId);
      if (parentId === NONE_ID) return;
      const siblings = childIdsOf(reader, parentId);
      const idx = siblings.indexOf(fromNodeId);
      if (idx < 0) return;
      for (let i = idx - 1; i >= 0; i--) {
        const candidate = siblings[i];
        if (candidate === undefined || !isEditableScalar(reader, candidate)) {
          continue;
        }
        const rect = resolveNodeRect(candidate);
        const nextSelection: SemanticSelection = {
          type: 'nodes',
          anchorId: candidate,
          focusId: candidate,
          nodeIds: [candidate],
        };
        wb.setSelection(nextSelection);
        if (rect !== undefined) clock.ensureVisible(rect, 32);
        clock.markDirty();
        openEditorForNode(candidate, rect);
        return;
      }
      return;
    }

    const parentId = reader.parent(fromNodeId);
    if (parentId === NONE_ID) return;
    const siblings = childIdsOf(reader, parentId);
    const idx = siblings.indexOf(fromNodeId);
    if (idx < 0) return;
    for (
      let i = idx + direction;
      i >= 0 && i < siblings.length;
      i += direction
    ) {
      const candidate = siblings[i];
      if (candidate === undefined || !isEditableScalar(reader, candidate)) {
        continue;
      }
      const rect = resolveNodeRect(candidate);
      const nextSelection: SemanticSelection = {
        type: 'nodes',
        anchorId: candidate,
        focusId: candidate,
        nodeIds: [candidate],
      };
      wb.setSelection(nextSelection);
      if (rect !== undefined) clock.ensureVisible(rect, 32);
      clock.markDirty();
      openEditorForNode(candidate, rect);
      return;
    }
  }

  const pointer = new PointerController({
    host: canvasHost,
    getCamera: () => clock.getCamera(),
    getLayout: () => arena,
    getReader: () => wb.store.peek().reader,
    getSelection: () => wb.store.peek().selection.peek(),
    getRangeVisual: () => lastRangeVisual,
    callbacks: {
      onSelectionChange: (sel: SemanticSelection | null) => {
        canvasHost.focus();
        wb.setSelection(sel);
        clock.markDirty();
      },
      onContextMenu: (clientX: number, clientY: number, target: HitTarget) => {
        if (target.kind === 'extra-badge') {
          openExtraPropertiesPopover(
            target.tableId,
            target.rowId,
            clientX,
            clientY,
          );
          return;
        }
        if (target.kind === 'table-header') {
          wb.selectNode(target.tableId);
          const resolved = wb.resolveEditorContextMenu(target.tableId, {
            tableId: target.tableId,
            colKey: target.colKey,
            isTableHeader: true,
          });
          if (resolved.entries.length > 0) {
            wb.ui.openContextMenu({
              x: clientX,
              y: clientY,
              entries: resolved.entries,
              context: resolved.context,
            });
          }
          return;
        }
        if (target.kind === 'cell') {
          const nid = target.cellNodeId ?? target.rowId;
          const resolved = wb.resolveEditorContextMenu(nid, {
            tableId: target.tableId,
            rowId: target.rowId,
            colKey: target.colKey,
            isTableCell: true,
          });
          if (resolved.entries.length > 0) {
            wb.ui.openContextMenu({
              x: clientX,
              y: clientY,
              entries: resolved.entries,
              context: resolved.context,
            });
          }
          return;
        }
        if (target.kind === 'node') {
          wb.selectNode(target.nodeId);
          const resolved = wb.resolveEditorContextMenu(target.nodeId);
          if (resolved.entries.length > 0) {
            wb.ui.openContextMenu({
              x: clientX,
              y: clientY,
              entries: resolved.entries,
              context: resolved.context,
            });
          }
        }
      },
      onDoubleClick: (target: HitTarget) => {
        if (target.kind === 'cell') {
          if (
            target.cellNodeId !== undefined &&
            isNonKeyBooleanScalar(wb.store.peek().reader, target.cellNodeId)
          ) {
            return;
          }
          if (target.isGhost || target.cellNodeId === undefined) {
            openGhostCellEditor(
              target.tableId,
              target.rowId,
              target.colKey,
              target.rect,
            );
          } else {
            openEditorForNode(target.cellNodeId, target.rect, {
              tableId: target.tableId,
              rowId: target.rowId,
              colKey: target.colKey,
            });
          }
          return;
        }
        if (target.kind === 'node') {
          const reader = wb.store.peek().reader;
          if (isNonKeyBooleanScalar(reader, target.nodeId)) return;
          openEditorForNode(target.nodeId, target.rect);
        }
      },
      onEdgeCollapse: (handle: HandleKind, nodeIds: readonly NodeId[]) => {
        const firstId = nodeIds[0];
        if (firstId === undefined) return;
        const store = wb.store.peek();
        const reader = store.reader;
        const parentId = reader.parent(firstId);
        if (parentId === NONE_ID) return;
        const siblings = childIdsOf(reader, parentId);
        const firstIdx = siblings.indexOf(firstId);
        const lastId = nodeIds[nodeIds.length - 1] ?? firstId;
        const lastIdx = siblings.indexOf(lastId);
        if (firstIdx < 0) return;
        const index =
          handle === 'edge-top' || handle === 'edge-left'
            ? firstIdx
            : Math.max(firstIdx, lastIdx) + 1;
        wb.setSelection({ type: 'slot', parentId, index });
        clock.markDirty();
      },
      onColumnScale: (
        nodeIds: readonly NodeId[],
        _deltaCols: number,
        previewCols: number,
      ) => {
        for (const id of nodeIds) columnPreviews.set(id, previewCols);
        layoutDirty = true;
        clock.markDirty();
      },
      onColumnScaleCommit: (
        nodeIds: readonly NodeId[],
        targetCols: number,
      ) => {
        for (const id of nodeIds) columnPreviews.delete(id);
        const tx = buildMatrixScaleTransaction(
          wb.store.peek(),
          wb.viewState,
          nodeIds,
          targetCols,
        );
        if (tx !== null) wb.store.peek().dispatch(tx);
        layoutDirty = true;
        clock.markDirty();
      },
      onTableHeaderClick: (tableId: NodeId, colKey: string) => {
        if (colKey === '_extra') return;
        wb.viewState.updateTableConfig(tableId, (prev) => {
          const cur = prev.sort;
          if (cur === undefined || cur.colKey !== colKey) {
            return { ...prev, sort: { colKey, dir: 'asc' } };
          }
          if (cur.dir === 'asc') {
            return { ...prev, sort: { colKey, dir: 'desc' } };
          }
          const { sort: _removed, ...rest } = prev;
          return rest;
        });
      },
      onExtraBadgeClick: (tableId: NodeId, rowId: NodeId, rect: Rect) => {
        const hostRect = canvasHost.getBoundingClientRect();
        const cam = clock.getCamera();
        const clientX = hostRect.left + (rect.x + rect.width - cam.x) * cam.zoom;
        const clientY = hostRect.top + (rect.y + rect.height - cam.y) * cam.zoom;
        openExtraPropertiesPopover(tableId, rowId, clientX, clientY);
      },
      onDrillDown: (nodeId: NodeId) => {
        wb.drillInto(nodeId, `Node #${nodeId}`);
      },
      onFoldToggle: (nodeId: NodeId, _collapsed: boolean, recursive?: boolean) => {
        wb.toggleFold(nodeId, recursive);
      },
      onTableColumnResize: (
        tableId: NodeId,
        colKey: string,
        previewWidth: number,
      ) => {
        colWidthPreviews.set(`${tableId}:${colKey}`, previewWidth);
        layoutDirty = true;
        clock.markDirty();
      },
      onTableColumnResizeCommit: (
        tableId: NodeId,
        colKey: string,
        finalWidth: number,
      ) => {
        colWidthPreviews.delete(`${tableId}:${colKey}`);
        wb.setTableColumnWidth(tableId, colKey, finalWidth);
        layoutDirty = true;
        clock.markDirty();
      },
      onTableColumnAutoFit: (tableId: NodeId, colKey: string) => {
        wb.autoFitTableColumn(tableId, colKey);
      },
      onTableSummaryClick: (tableId: NodeId, colKey: string) => {
        wb.cycleTableColumnAgg(tableId, colKey);
      },
      onColResizeGuideChange: (guide: ColResizeGuide | null) => {
        colResizeGuide = guide;
        clock.markDirty();
      },
      onOverlayChange: (snap) => {
        hoveredHandle = snap.hoveredHandle;
        activeHandle = snap.activeHandle;
        scalerBadge = snap.scalerBadge;
        colResizeGuide = snap.colResizeGuide ?? null;
        clock.markDirty();
      },
    },
  });

  let booleanPointerDown: {
    readonly x: number;
    readonly y: number;
    readonly pointerId: number;
  } | null = null;

  const onBooleanPointerDown = (ev: PointerEvent): void => {
    if (
      ev.button !== 0 ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.shiftKey ||
      ev.altKey
    ) {
      booleanPointerDown = null;
      return;
    }
    if (isInteractiveControlTarget(ev.target)) {
      booleanPointerDown = null;
      return;
    }
    booleanPointerDown = {
      x: ev.clientX,
      y: ev.clientY,
      pointerId: ev.pointerId,
    };
  };

  const onBooleanPointerUp = (ev: PointerEvent): void => {
    const down = booleanPointerDown;
    if (down === null || down.pointerId !== ev.pointerId) return;
    booleanPointerDown = null;
    if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 4) return;
    if (inlineEditor.isOpen) return;
    ensureLayout();
    const hostRect = canvasHost.getBoundingClientRect();
    const cam = clock.getCamera();
    const zoom = cam.zoom > 0 && Number.isFinite(cam.zoom) ? cam.zoom : 1;
    const worldX = cam.x + (ev.clientX - hostRect.left) / zoom;
    const worldY = cam.y + (ev.clientY - hostRect.top) / zoom;
    const target = hitTestLayout(arena, worldX, worldY, cam);
    let scalarId: NodeId | null = null;
    if (target.kind === 'node') {
      scalarId = target.nodeId;
    } else if (
      target.kind === 'cell' &&
      !target.isGhost &&
      target.cellNodeId !== undefined
    ) {
      scalarId = target.cellNodeId;
    }
    if (scalarId === null) return;
    const store = wb.store.peek();
    if (!isNonKeyBooleanScalar(store.reader, scalarId)) return;
    const tx = buildToggleBooleanTransaction(store, {
      type: 'nodes',
      anchorId: scalarId,
      focusId: scalarId,
      nodeIds: [scalarId],
    });
    if (tx !== null) store.dispatch(tx);
  };

  const onBooleanPointerCancel = (ev: PointerEvent): void => {
    if (
      booleanPointerDown !== null &&
      booleanPointerDown.pointerId === ev.pointerId
    ) {
      booleanPointerDown = null;
    }
  };

  canvasHost.addEventListener('pointerdown', onBooleanPointerDown);
  canvasHost.addEventListener('pointerup', onBooleanPointerUp);
  canvasHost.addEventListener('pointercancel', onBooleanPointerCancel);

  // -------------------------------------------------------------------------
  // Commercial Keyboard Shortcuts wired to FocusStack (CanvasNav Layer)
  // -------------------------------------------------------------------------
  const popCanvasFocus = wb.focusStack.push({
    id: 'json-workbench:canvas-nav',
    layer: FocusLayer.CanvasNav,
    onKey: (ev: FocusKeyEvent): boolean => {
      const activeEl = doc.activeElement;
      const mod = ev.ctrlKey || ev.metaKey;
      const key = ev.key;
      const lowerKey = key.toLowerCase();

      if (activeEl !== null) {
        const tag = activeEl.tagName.toUpperCase();
        const inTextInput =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'TT-CODE-EDITOR' ||
          tag === 'TT-INPUT' ||
          tag === 'TT-NUMBER-INPUT' ||
          (activeEl as HTMLElement).isContentEditable === true ||
          rawPane.contains(activeEl);
        if (inTextInput) {
          const inRawPane = rawPane.contains(activeEl);
          if (!inRawPane) return false;
          const rawShortcutAllowed =
            mod &&
            !ev.altKey &&
            ((lowerKey === 's') ||
              (!ev.shiftKey && lowerKey === 'k') ||
              (ev.shiftKey && lowerKey === 'p') ||
              (!ev.shiftKey && key === ',') ||
              (ev.shiftKey && lowerKey === 'x') ||
              (!ev.shiftKey && lowerKey === 'i'));
          if (!rawShortcutAllowed) return false;
        }
      }

      const store = wb.store.peek();
      const sel = store.selection.peek();

      // Global workbench shortcuts (Shift combinations first)
      if (mod && lowerKey === 'k') {
        wb.openCommandPalette();
        return true;
      }
      if (mod && ev.shiftKey && lowerKey === 'p') {
        wb.openCommandPalette();
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 'f') {
        wb.openSearch('text');
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 'h') {
        wb.openReplace();
        return true;
      }
      if (mod && ev.shiftKey && lowerKey === 'd') {
        wb.openDiffModal();
        return true;
      }
      if (mod && ev.shiftKey && lowerKey === 't') {
        wb.openJsTransformModal();
        return true;
      }
      if (ev.shiftKey && ev.altKey && lowerKey === 'f') {
        wb.formatDocument();
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 'o') {
        void wb.openFile();
        return true;
      }
      if (mod && ev.shiftKey && lowerKey === 's') {
        if (rawEditorDirty && activeEl !== null && rawPane.contains(activeEl)) {
          applyRawEditorText();
        }
        void wb.saveFile(true);
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 's') {
        if (rawEditorDirty && activeEl !== null && rawPane.contains(activeEl)) {
          applyRawEditorText();
        }
        void wb.saveFile(false);
        return true;
      }
      if (mod && ev.altKey && lowerKey === 'n') {
        wb.newTab();
        return true;
      }
      if (mod && key === ',') {
        wb.openSettingsModal();
        return true;
      }
      if (mod && ev.shiftKey && lowerKey === 'x') {
        wb.openPluginManagerModal();
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 'i') {
        wb.ui.toggleInspector();
        return true;
      }
      if (!mod && !ev.altKey && key === '?') {
        wb.openShortcutsModal();
        return true;
      }
      if (mod && (key === '+' || key === '=')) {
        wb.zoomIn();
        return true;
      }
      if (mod && key === '-') {
        wb.zoomOut();
        return true;
      }
      if (mod && key === '0') {
        wb.zoomReset();
        return true;
      }
      if (mod && lowerKey === 'z') {
        if (ev.shiftKey) store.history.redo();
        else store.history.undo();
        layoutDirty = true;
        clock.flushNow();
        return true;
      }
      if (mod && lowerKey === 'y') {
        store.history.redo();
        layoutDirty = true;
        clock.flushNow();
        return true;
      }
      if (mod && lowerKey === 'a') {
        const next = selectAllSiblings(store.reader, sel);
        if (next !== null) wb.setSelection(next);
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 'd') {
        const tx = buildDuplicateSelectionTransaction(store, sel);
        if (tx !== null) store.dispatch(tx);
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 'c') {
        return wb.copySelection();
      }
      if (mod && !ev.shiftKey && lowerKey === 'v') {
        return wb.pasteFromText('');
      }

      // Space toggles a selected non-key boolean scalar
      if (key === ' ' && !mod && !ev.altKey && !ev.shiftKey && sel !== null) {
        let focusedId: NodeId | null = null;
        if (sel.type === 'nodes') focusedId = sel.focusId;
        else if (sel.type === 'cells') focusedId = sel.focus.cellNodeId ?? null;
        else if (sel.type === 'text') focusedId = sel.nodeId;
        if (
          focusedId !== null &&
          isNonKeyBooleanScalar(store.reader, focusedId)
        ) {
          const tx = buildToggleBooleanTransaction(store, {
            type: 'nodes',
            anchorId: focusedId,
            focusId: focusedId,
            nodeIds: [focusedId],
          });
          if (tx !== null) {
            store.dispatch(tx);
            return true;
          }
        }
      }

      // Enter / F2 opens inline editor for selected node or table cell
      if ((key === 'Enter' || key === 'F2') && !mod && sel !== null) {
        const forceMultiline = key === 'Enter' && ev.shiftKey && !mod && !ev.altKey;
        const editorOptions = forceMultiline
          ? { forceMultiline: true }
          : undefined;
        if (sel.type === 'nodes') {
          openEditorForNode(sel.focusId, undefined, undefined, editorOptions);
          return true;
        }
        if (sel.type === 'cells') {
          const rect = arena.getCellRect(
            sel.containerId,
            sel.focus.rowId,
            sel.focus.colKey,
          );
          const tableCellCtx: TableCellContext = {
            tableId: sel.containerId,
            rowId: sel.focus.rowId,
            colKey: sel.focus.colKey,
          };
          if (sel.focus.cellNodeId !== undefined) {
            openEditorForNode(
              sel.focus.cellNodeId,
              rect,
              tableCellCtx,
              editorOptions,
            );
          } else if (rect !== undefined) {
            openGhostCellEditor(
              sel.containerId,
              sel.focus.rowId,
              sel.focus.colKey,
              rect,
            );
          }
          return true;
        }
      }

      // Matrix column increment/decrement (`Alt+ArrowRight` / `Alt+ArrowLeft`)
      if (ev.altKey && (key === 'ArrowRight' || key === 'ArrowLeft')) {
        if (sel?.type === 'nodes') {
          const arrIds = sel.nodeIds
            .map((id) =>
              isJsonArray(store.reader, id) ? id : store.reader.parent(id),
            )
            .filter((id) => id !== NONE_ID && isJsonArray(store.reader, id));
          const unique = [...new Set(arrIds)];
          if (unique.length > 0) {
            const tx = buildMatrixStepColumnsTransaction(
              store,
              wb.viewState,
              unique,
              key === 'ArrowRight' ? 1 : -1,
            );
            if (tx !== null) store.dispatch(tx);
            return true;
          }
        }
      }

      // 2D Navigation (Arrow keys + WASD when no modifiers)
      const dirMap: Readonly<
        Record<string, 'up' | 'down' | 'left' | 'right' | 'home' | 'end'>
      > = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
        Home: 'home',
        End: 'end',
      };
      let navDir = dirMap[key];
      if (navDir === undefined && !mod && !ev.altKey && !ev.shiftKey) {
        if (key === 'w') navDir = 'up';
        else if (key === 's') navDir = 'down';
        else if (key === 'a') navDir = 'left';
        else if (key === 'd') navDir = 'right';
      }
      if (navDir !== undefined) {
        const nextSel = navigateSelection(store.reader, sel, navDir, {
          extend: ev.shiftKey,
          edgeSlot: mod,
          columnsOf: (seqId) => wb.viewState.getMatrixColumns(seqId) ?? 1,
        });
        if (nextSel !== null) {
          wb.setSelection(nextSel);
          const focusId =
            nextSel.type === 'nodes'
              ? nextSel.focusId
              : nextSel.type === 'cells'
                ? (nextSel.focus.cellNodeId ?? nextSel.focus.rowId)
                : nextSel.type === 'slot'
                  ? nextSel.parentId
                  : nextSel.nodeId;
          const box = arena.getBox(focusId);
          if (box !== undefined) clock.ensureVisible(box.rect);
          return true;
        }
      }

      // Tab -> Anchored Fuzzy Type Selector
      if (key === 'Tab' && !mod && !ev.altKey) {
        let anchor: {
          x: number;
          y: number;
          width: number;
          height: number;
        } | null = null;
        if (sel?.type === 'nodes') {
          const box = arena.getBox(sel.focusId);
          if (box !== undefined) {
            const hostRect = canvasHost.getBoundingClientRect();
            const cam = clock.getCamera();
            anchor = {
              x: hostRect.left + (box.rect.x - cam.x) * cam.zoom,
              y: hostRect.top + (box.rect.y - cam.y) * cam.zoom,
              width: box.rect.width * cam.zoom,
              height: box.rect.height * cam.zoom,
            };
          }
        }
        wb.openTypeSelector(anchor);
        return true;
      }

      // Atomic `(` Restruct into array
      if (key === '(' && !mod) {
        const tx = buildRestructTransaction(store, sel, 'array');
        if (tx !== null) {
          store.dispatch(tx);
          return true;
        }
      }

      // Clear (`Shift+Delete`)
      if (key === 'Delete' && ev.shiftKey && !mod && sel !== null) {
        const tx = buildClearTransaction(store, sel);
        if (tx !== null) {
          store.dispatch(tx);
          return true;
        }
      }

      // Delete / Backspace
      if (
        (key === 'Delete' || key === 'Backspace') &&
        !mod &&
        !ev.shiftKey &&
        sel !== null
      ) {
        const tx = buildDeleteSelectionTransaction(store, sel);
        if (tx !== null) {
          store.dispatch(tx);
          return true;
        }
      }

      // Quick insert hotkeys (c/n/x/b/[/v/{/h)
      const quickKind = Object.prototype.hasOwnProperty.call(
        QUICK_INSERT_HOTKEYS,
        key,
      )
        ? QUICK_INSERT_HOTKEYS[key]
        : undefined;
      if (!mod && !ev.altKey && quickKind !== undefined) {
        const tx = buildQuickInsertTransaction(store, sel, quickKind);
        if (tx !== null) {
          store.dispatch(tx);
          return true;
        }
      }

      // Extract (`e`)
      if (key === 'e' && !mod && !ev.altKey) {
        const tx = buildExtractTransaction(store, sel);
        if (tx !== null) {
          store.dispatch(tx);
          return true;
        }
      }

      return false;
    },
  });

  // -------------------------------------------------------------------------
  // Split / Raw JSONC Pane using persistent <tt-code-editor>
  // -------------------------------------------------------------------------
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

  const rawInfoSpan = doc.createElement('span');
  rawInfoSpan.className = 'tt-json-raw-info';
  rawInfoSpan.style.overflow = 'hidden';
  rawInfoSpan.style.textOverflow = 'ellipsis';
  rawInfoSpan.style.whiteSpace = 'nowrap';
  rawInfoSpan.style.fontFamily = 'var(--tt-font-mono)';
  rawInfoSpan.textContent = 'JSONC · 0L · Dirty-Span';

  const rawActions = doc.createElement('div');
  rawActions.style.display = 'flex';
  rawActions.style.gap = '4px';
  rawActions.style.flexShrink = '0';
  rawActions.style.alignItems = 'center';

  const makeMiniBtn = (label: string, onClick: () => void): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.style.height = '18px';
    btn.style.minHeight = '18px';
    btn.style.padding = '0 6px';
    btn.style.whiteSpace = 'nowrap';
    btn.style.borderRadius = 'var(--tt-radius, 2px)';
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

  const rawFormatBtn = makeMiniBtn('Format', () => {
    wb.formatDocument();
  });
  const rawMinifyBtn = makeMiniBtn('Minify', () => {
    wb.minifyDocument();
  });
  const rawApplyBtn = makeMiniBtn('Apply', () => {
    applyRawEditorText();
  });
  const rawDiffBtn = makeMiniBtn('Diff', () => {
    wb.openDiffModal();
  });
  rawActions.append(rawFormatBtn, rawMinifyBtn, rawApplyBtn, rawDiffBtn);
  rawHeader.append(rawInfoSpan, rawActions);

  const rawEditor = doc.createElement('tt-code-editor') as TtCodeEditorElement;
  rawEditor.language = 'jsonc';
  rawEditor.style.display = 'grid';
  rawEditor.style.gridTemplateRows = 'minmax(0, 1fr)';
  rawEditor.style.flex = '1 1 0%';
  rawEditor.style.minHeight = '0';
  rawEditor.style.width = '100%';
  rawPane.append(rawHeader, rawEditor);

  let rawEditorDirty = false;

  function updateRawPaneLabels(): void {
    const isEn = wb.locale.peek().toLowerCase().startsWith('en');
    rawFormatBtn.textContent = isEn ? 'Format' : '格式化';
    rawMinifyBtn.textContent = isEn ? 'Minify' : '压缩';
    rawApplyBtn.textContent = isEn ? 'Apply' : '应用';
    rawDiffBtn.textContent = isEn ? 'Diff' : '差异';
  }

  function updateRawPaneInfo(): void {
    const lineCount = rawEditor.value.split(/\r?\n/).length;
    const formatLabel = wb.formatLabel.peek();
    const suffix = rawEditorDirty ? ' •' : '';
    rawInfoSpan.textContent = `${formatLabel} · ${lineCount}L · Dirty-Span${suffix}`;
  }

  function applyRawEditorText(): void {
    wb.applyRawSourceText(rawEditor.value);
    rawEditorDirty = false;
    updateRawPaneInfo();
  }

  const onRawEditorInput = (): void => {
    rawEditorDirty = true;
    updateRawPaneInfo();
  };

  const onRawEditorSubmit = (): void => {
    applyRawEditorText();
  };

  rawEditor.addEventListener('tt-input', onRawEditorInput);
  rawEditor.addEventListener('tt-submit', onRawEditorSubmit);

  // -------------------------------------------------------------------------
  // P0 Decoupled Reactivity: 3 strictly separate effects
  // -------------------------------------------------------------------------
  const cameraByTab = new Map<
    string,
    { readonly x: number; readonly y: number; readonly zoom: number }
  >();
  let lastViewportTabId = wb.activeTabId.peek();

  const stopLayoutEffect = runEffect(() => {
    const currentTabId = wb.activeTabId();
    wb.store();
    wb.rev();
    wb.viewStateVersion();
    wb.activeSchema();
    wb.viewMode();
    wb.diagnosticMap();
    wb.drillRootId();
    wb.settings();
    let pendingTabCam:
      | { readonly x: number; readonly y: number; readonly zoom: number }
      | null = null;
    if (currentTabId !== lastViewportTabId) {
      const prevCam = clock.getCamera();
      cameraByTab.set(lastViewportTabId, {
        x: prevCam.x,
        y: prevCam.y,
        zoom: prevCam.zoom,
      });
      lastViewportTabId = currentTabId;
      pendingTabCam = cameraByTab.get(currentTabId) ?? { x: 0, y: 0, zoom: 1 };
    }
    const mode = wb.viewMode.peek();
    canvasHost.style.display = mode === 'raw' ? 'none' : 'block';
    rawPane.style.display =
      mode === 'raw' || mode === 'split' ? 'flex' : 'none';
    rawPane.style.flex = mode === 'raw' ? '1 1 100%' : '0 0 42%';
    rawPane.style.borderLeft =
      mode === 'raw' ? 'none' : '1px solid var(--tt-border)';
    layoutDirty = true;
    if (mode !== 'raw') {
      if (pendingTabCam !== null) {
        // Compute new tab's full contentSize first so scrollTo never clamps to previous tab's height.
        clock.flushNow();
        clock.setZoom(pendingTabCam.zoom);
        clock.scrollTo(pendingTabCam.x, pendingTabCam.y);
      } else {
        clock.markDirty();
      }
    }
  });

  const stopOverlayEffect = runEffect(() => {
    wb.selection();
    wb.searchOpen();
    wb.searchMatchIds();
    wb.searchActiveNodeId();
    wb.theme.palette();
    if (wb.viewMode.peek() !== 'raw') {
      clock.markDirty();
    }
  });

  const stopPaletteSyncEffect = runEffect(() => {
    const basePalette = wb.theme.palette();
    const nextFontSizePx = wb.settings().fontSizePx;
    const effective = createEffectiveViewportPalette(basePalette, nextFontSizePx);
    renderer.setPalette(effective);
    inlineEditor.setPalette(effective);
    if (nextFontSizePx !== appliedFontSizePx) {
      appliedFontSizePx = nextFontSizePx;
      createMeasurerFromSettings();
      resetFontCache();
      layoutDirty = true;
    }
    if (wb.viewMode.peek() !== 'raw') {
      clock.markDirty();
    }
  });

  let lastSyncedStore: ReturnType<JsonWorkbenchState['store']> | null = null;
  let lastSyncedRev = -1;
  let lastSyncedMode: ReturnType<JsonWorkbenchState['viewMode']> | null = null;

  const stopRawPaneEffect = runEffect(() => {
    const mode = wb.viewMode();
    const rev = wb.rev();
    const store = wb.store();
    wb.locale();
    wb.formatLabel();
    wb.dirty();
    if (mode !== 'split' && mode !== 'raw') {
      lastSyncedMode = mode;
      return;
    }
    const label = wb.formatLabel.peek().toUpperCase();
    rawEditor.language = label === 'CSV' || label === 'TSV' ? 'plain' : 'jsonc';
    const docChanged =
      store !== lastSyncedStore ||
      rev !== lastSyncedRev ||
      (lastSyncedMode !== 'split' && lastSyncedMode !== 'raw');
    if (docChanged) {
      rawEditor.value = wb.exportPatchedText();
      rawEditorDirty = false;
      lastSyncedStore = store;
      lastSyncedRev = rev;
    }
    lastSyncedMode = mode;
    updateRawPaneLabels();
    updateRawPaneInfo();
  });

  // Font reload cache invalidation (keeps JetBrains Mono metrics pixel-exact)
  const refreshFonts = (): void => {
    if (disposed) return;
    resetFontCache();
    layoutDirty = true;
    clock.markDirty();
  };
  const loadedFontSizePx = wb.settings.peek().fontSizePx;
  if (typeof doc.fonts?.load === 'function') {
    void doc.fonts
      .load(`${loadedFontSizePx}px 'JetBrains Mono'`)
      .then(refreshFonts, () => {});
  }
  if (typeof doc.fonts?.ready?.then === 'function') {
    void doc.fonts.ready.then(refreshFonts);
  }
  if (typeof doc.fonts?.addEventListener === 'function') {
    doc.fonts.addEventListener('loadingdone', refreshFonts);
  }

  return () => {
    if (disposed) return;
    disposed = true;
    if (typeof doc.fonts?.removeEventListener === 'function') {
      doc.fonts.removeEventListener('loadingdone', refreshFonts);
    }
    stopLayoutEffect();
    stopOverlayEffect();
    stopPaletteSyncEffect();
    stopRawPaneEffect();
    const pendingExtraPopover = extraPopoverHandle;
    extraPopoverHandle = null;
    pendingExtraPopover?.dispose();
    unsubMetrics();
    unregViewportActions();
    scrollbars.dispose();
    canvasHost.removeEventListener('pointerdown', onBooleanPointerDown);
    canvasHost.removeEventListener('pointerup', onBooleanPointerUp);
    canvasHost.removeEventListener('pointercancel', onBooleanPointerCancel);
    rawEditor.removeEventListener('tt-input', onRawEditorInput);
    rawEditor.removeEventListener('tt-submit', onRawEditorSubmit);
    popCanvasFocus();
    inlineEditor.dispose();
    pointer.dispose();
    clock.dispose();
    renderer.detach();
    cameraListeners.clear();
    inlinePortalFallback.remove();
    container.remove();
  };
}
