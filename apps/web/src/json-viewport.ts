import {
  FLAG_IS_KEY,
  FocusLayer,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  effect as runEffect,
  selectionEquals,
  type DocReader,
  type DocStore,
  type FocusKeyEvent,
  type NodeId,
  type SemanticSelection,
  type TriviaSlot,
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
  computeCanvasTopOverlayInsetPx,
  computeCursorVisual,
  computeRangeVisual,
  createEmptyStickyFrameState,
  paintOverlayCursor,
  paintOverlayRange,
  paintSearchHighlights,
  type ColReorderGuide,
  type ColResizeGuide,
  type CommentTargetKey,
  type FrameCamera,
  type HandleKind,
  type HitTarget,
  type InlineCompletionItem,
  type OverlayRangeVisual,
  type OverlayState,
  type Rect,
  type StickyFrameState,
  type ThemePaletteSnapshot,
} from '@typetree/layout-renderer';
import {
  JSON_WIDGET_MULTILINE,
  buildClearTransaction,
  buildDeleteSelectionTransaction,
  buildDuplicateSelectionTransaction,
  buildExtractTransaction,
  buildGhostCellInsertTransaction,
  buildMatrixScaleTransaction,
  buildMatrixStepColumnsTransaction,
  buildMoveSiblingTransaction,
  buildQuickInsertTransaction,
  buildRestructTransaction,
  buildToggleBooleanTransaction,
  buildClipboardPayload,
  childIdsOf,
  computeJsonPath,
  computeJsonPointer,
  createJsonAtomicWidgetSlots,
  createJsonNodeDescriber,
  formatScalarForInlineEdit,
  isJsonArray,
  isJsonObject,
  isJsonError,
  jsonCommentSyntax,
  navigateSelection,
  navigateWithFoldAction,
  parseLooseScalar,
  parseScalarInput,
  projectSelectionForViewMode,
  resolveJsonCommentTargets,
  selectAllProgressive,
  selectWidgetForSchemaType,
  serializeClipboardPayload,
  TYPETREE_CLIPBOARD_MIME,
  validateKeyInput,
  type JsonViewStateStore,
} from '@typetree/plugin-json';
import {
  CodecFacet,
  SchemaFacet,
  WorkbenchServiceKey,
} from '@typetree/plugin-sdk';
import {
  BODY_MAX_WIDTH_MIN,
  computeRowHeightPx,
  type WorkbenchSettings,
} from './workspace/settings.js';
import { registerAllElements } from '@typetree/ui-shell';
import {
  createMonacoSourcePane,
  normalizeSourceEditorLanguage,
  type MonacoSourcePane,
  type SourceEditorLanguage,
} from './editor/index.js';
import type { JsonWorkbenchState } from './json-workbench-state.js';
import {
  createCanvasTextMeasurer,
  createEffectiveViewportPalette,
  ensureWidgetStyleSheet,
  filterCompletionQuery,
  findFirstTabularNodeForViewport,
  formatCompletionValue,
  isNonKeyBooleanScalar,
  isTabTextEditableScalar,
  paddedCellTextRect,
  QUICK_INSERT_HOTKEYS,
  resolveDrillLabel,
  buildViewportLayoutCacheKey,
} from './viewport/viewport-helpers.js';
import {
  collectPluginCustomPainters,
  createViewportDescriber,
  mergePluginDomSlots,
} from './viewport/plugin-render-registry.js';
import { createViewportPopoverController } from './viewport/popover-controller.js';
import { createRawPaneController } from './viewport/raw-pane-controller.js';

export { createEffectiveViewportPalette };

if (typeof customElements !== 'undefined') {
  registerAllElements();
}

interface TableCellContext {
  readonly tableId: NodeId;
  readonly rowId: NodeId;
  readonly colKey: string;
}

export function mountJsonWorkbenchViewport(
  host: HTMLElement,
  wb: JsonWorkbenchState,
): Disposer {
  const doc = host.ownerDocument;
  ensureWidgetStyleSheet(doc);
  let disposed = false;

  const viewportStage = host.parentElement;
  const getTopOverlayEl = (): HTMLElement | null =>
    viewportStage?.querySelector<HTMLElement>('[data-tt-viewport-top-overlay]') ??
    null;
  let canvasTopOverlayPx = 0;

  const getDevicePixelRatio = (): number => {
    const view = doc.defaultView;
    const raw = view?.devicePixelRatio ?? 1;
    return Number.isFinite(raw) && raw > 0 ? raw : 1;
  };
  let lastMeasuredOverlayDpr = getDevicePixelRatio();
  let syncTopOverlayInsetRef: (() => void) | null = null;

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

  const splitSash = doc.createElement('div');
  splitSash.className = 'tt-json-split-sash';
  splitSash.setAttribute('role', 'separator');
  splitSash.setAttribute('aria-orientation', 'vertical');
  splitSash.style.display = 'none';
  splitSash.style.flex = '0 0 5px';
  splitSash.style.width = '5px';
  splitSash.style.cursor = 'col-resize';
  splitSash.style.position = 'relative';
  splitSash.style.zIndex = '5';
  splitSash.style.borderRadius = '0px';
  splitSash.style.userSelect = 'none';
  splitSash.style.touchAction = 'none';
  container.appendChild(splitSash);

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
  const initialEffectivePalette = createEffectiveViewportPalette(
    wb.theme.palette.peek(),
    initialFontSizePx,
    initialSettings.density,
  );
  const initialMeasurer = createCanvasTextMeasurer(
    doc,
    initialFontSizePx,
    computeRowHeightPx(initialSettings),
    initialEffectivePalette.fontMono,
    initialEffectivePalette.fontSans,
  );
  let measurer: TextMeasurer = initialMeasurer.measurer;
  let resetFontCache: () => void = initialMeasurer.resetFontCache;

  const createMeasurerFromSettings = (): void => {
    const settings = wb.settings.peek();
    const palette = createEffectiveViewportPalette(
      wb.theme.palette.peek(),
      settings.fontSizePx,
      settings.density,
    );
    const lineHeightPx = computeRowHeightPx(settings);
    const created = createCanvasTextMeasurer(
      doc,
      settings.fontSizePx,
      lineHeightPx,
      palette.fontMono,
      palette.fontSans,
    );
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
  let colReorderGuide: ColReorderGuide | null = null;
  let hoveredComment: CommentTargetKey | null = null;
  let editingComment: CommentTargetKey | null = null;
  let activeInlineCellCtx: TableCellContext | null = null;
  let activeEditingIsGhost = false;
  let hoveredFoldNodeId: NodeId | null = null;
  let appliedShowComments = initialSettings.showComments;
  let appliedStringWordWrap = initialSettings.stringWordWrap;
  let appliedBodyMaxWidthPx = initialSettings.bodyMaxWidthPx;
  let lastAppliedBodyMaxWidth: number | undefined = undefined;
  let layoutDirty = true;
  let lastStickyState: StickyFrameState = createEmptyStickyFrameState();
  let lastDiagMapRef: ReadonlyMap<NodeId, 'error' | 'warning'> | null = null;
  let diagMapEpoch = 0;
  let lastSchemaRef: Record<string, unknown> | null = null;
  let schemaEpoch = 0;
  let lastStoreRef: DocStore | null = null;
  let storeEpoch = 0;

  const computeEffectiveBodyMaxWidth = (
    settings: Pick<WorkbenchSettings, 'stringWordWrap' | 'bodyMaxWidthPx'>,
  ): number | undefined => {
    if (settings.bodyMaxWidthPx !== null) {
      return settings.bodyMaxWidthPx;
    }
    if (!settings.stringWordWrap) return undefined;
    const hostW =
      canvasHost.clientWidth ||
      container.clientWidth ||
      host.clientWidth ||
      0;
    if (hostW <= 0) return undefined;
    // Subtract root left+right padding (20px) and vertical scrollbar clearance (12px).
    return Math.max(BODY_MAX_WIDTH_MIN, Math.floor(hostW - 20 - 12));
  };

  const resolveActiveRootId = (reader: DocReader): NodeId => {
    if (
      !wb.hasOpenDocument.peek() ||
      reader.rootId === NONE_ID ||
      !reader.exists(reader.rootId)
    ) {
      return NONE_ID;
    }
    if (wb.drillStack.canPop && reader.exists(wb.drillStack.activeRootId)) {
      return wb.drillStack.activeRootId;
    }
    if (wb.viewMode.peek() === 'table') {
      const tbl =
        wb.activeTableId.peek() ??
        findFirstTabularNodeForViewport(reader, reader.rootId);
      if (tbl !== null && reader.exists(tbl)) return tbl;
    }
    return reader.rootId;
  };

  const resolveNodeRect = (nodeId: NodeId): Rect | undefined => {
    const direct = arena.getBox(nodeId)?.rect;
    if (direct !== undefined) return direct;
    const reader = wb.store.peek().reader;
    const tables = arena.tableRegions();
    for (const tbl of tables) {
      if (
        reader.exists(nodeId) &&
        reader.parent(nodeId) === tbl.tableId &&
        (reader.flags(nodeId) & FLAG_IS_KEY) !== 0
      ) {
        const rowValueId = reader.nextSibling(nodeId);
        if (rowValueId !== NONE_ID) {
          const keyRect = tbl.getCellRect(rowValueId, '$key');
          if (keyRect !== undefined) return keyRect;
        }
      }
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

  const resolveCellNodeId = (
    tableId: NodeId,
    rowId: NodeId,
    colKey: string,
    fallback?: NodeId,
  ): NodeId | null => {
    if (fallback !== undefined && fallback !== NONE_ID) return fallback;
    return (
      arena.getTableRegion(tableId)?.meta.getCellNodeId?.(rowId, colKey) ?? null
    );
  };

  const focusedNodeIdForSelection = (
    sel: SemanticSelection,
  ): NodeId | null => {
    if (sel.type === 'nodes') return sel.focusId;
    if (sel.type === 'cells') {
      return resolveCellNodeId(
        sel.containerId,
        sel.focus.rowId,
        sel.focus.colKey,
        sel.focus.cellNodeId,
      );
    }
    if (sel.type === 'text') return sel.nodeId;
    return null;
  };

  const toggleBooleanForSelection = (
    store: DocStore,
    sel: SemanticSelection,
  ): boolean => {
    if (sel.type === 'nodes') {
      if (!isNonKeyBooleanScalar(store.reader, sel.focusId)) return false;
      const tx = buildToggleBooleanTransaction(store, sel);
      if (tx !== null) {
        store.dispatch(tx);
        return true;
      }
      return false;
    }
    if (sel.type === 'cells') {
      const cellNodeId = resolveCellNodeId(
        sel.containerId,
        sel.focus.rowId,
        sel.focus.colKey,
        sel.focus.cellNodeId,
      );
      if (
        cellNodeId === null ||
        !isNonKeyBooleanScalar(store.reader, cellNodeId)
      ) {
        return false;
      }
      const sameCoord =
        sel.anchor.rowId === sel.focus.rowId &&
        sel.anchor.colKey === sel.focus.colKey;
      const anchor = sameCoord
        ? { ...sel.anchor, cellNodeId }
        : sel.anchor;
      const focus = { ...sel.focus, cellNodeId };
      const normalizedSel: SemanticSelection = {
        type: 'cells',
        containerId: sel.containerId,
        anchor,
        focus,
      };
      const tx = buildToggleBooleanTransaction(store, normalizedSel);
      if (tx !== null) {
        store.dispatch(tx);
        return true;
      }
      return false;
    }
    if (sel.type === 'text') {
      if (!isNonKeyBooleanScalar(store.reader, sel.nodeId)) return false;
      const tx = buildToggleBooleanTransaction(store, {
        type: 'nodes',
        anchorId: sel.nodeId,
        focusId: sel.nodeId,
        nodeIds: [sel.nodeId],
      });
      if (tx !== null) {
        store.dispatch(tx);
        return true;
      }
      return false;
    }
    return false;
  };

  const baseDomSlots = createJsonAtomicWidgetSlots({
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
    isNodeArmed: (nodeId: NodeId): boolean => {
      if (doc.activeElement !== canvasHost || inlineEditor.isOpen) return false;
      const sel = wb.store.peek().selection.peek();
      if (sel === null) return false;
      if (sel.type === 'nodes') {
        return sel.nodeIds.length === 1 && sel.focusId === nodeId;
      }
      if (sel.type === 'cells') {
        if (
          sel.anchor.rowId !== sel.focus.rowId ||
          sel.anchor.colKey !== sel.focus.colKey
        ) {
          return false;
        }
        const cellNodeId = resolveCellNodeId(
          sel.containerId,
          sel.focus.rowId,
          sel.focus.colKey,
          sel.focus.cellNodeId,
        );
        return cellNodeId === nodeId;
      }
      return false;
    },
    restoreFocusEl: () => canvasHost,
    onEditNode: (nodeId: NodeId) => {
      openEditorForNode(nodeId);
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
  let activeCustomPainters = collectPluginCustomPainters(wb.facets);
  let activeDomSlots = mergePluginDomSlots(baseDomSlots, wb.facets);
  const domSlots = baseDomSlots;

  const ensureLayout = (): void => {
    if (!layoutDirty) return;
    layoutDirty = false;
    if (!wb.hasOpenDocument.peek()) return;
    const store = wb.store.peek();
    if (store !== lastStoreRef) {
      lastStoreRef = store;
      storeEpoch++;
    }
    const reader = store.reader;
    const rootId = resolveActiveRootId(reader);
    if (rootId === NONE_ID || !reader.exists(rootId)) return;
    const diagMap = wb.diagnosticMap.peek();
    if (diagMap !== lastDiagMapRef) {
      lastDiagMapRef = diagMap;
      diagMapEpoch++;
    }
    const activeSchemaObj = wb.activeSchema.peek();
    if (activeSchemaObj !== lastSchemaRef) {
      lastSchemaRef = activeSchemaObj;
      schemaEpoch++;
    }
    const settings = wb.settings.peek();
    const effectiveBodyMaxWidth = computeEffectiveBodyMaxWidth(settings);
    lastAppliedBodyMaxWidth = effectiveBodyMaxWidth;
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
      isCommentExpanded(nodeId, placement) {
        return wb.viewState.isCommentExpanded?.(nodeId, placement) ?? false;
      },
      setCommentExpanded(nodeId, placement, expanded) {
        wb.viewState.setCommentExpanded?.(nodeId, placement, expanded);
      },
      toggleCommentExpanded(nodeId, placement) {
        return wb.viewState.toggleCommentExpanded?.(nodeId, placement) ?? false;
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

    const baseDescriber = createJsonNodeDescriber({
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
      showComments: settings.showComments,
      viewRootId: rootId,
      rootViewMode: wb.viewMode.peek() === 'table' ? 'table' : 'auto',
      isDuplicateKey: (nid) => wb.isDuplicateKey(nid),
    });
    const describer = createViewportDescriber({
      baseDescriber,
      facets: wb.facets,
      getStore: () => store,
      viewState,
      resolveSchemaType: (r, nid) => {
        const resolved = wb.resolveSchemaForNode(r, nid);
        if (resolved === null) return undefined;
        const direct = (resolved as { readonly type?: unknown }).type;
        if (typeof direct === 'string') return direct;
        return resolved.types.length > 0 ? resolved.types.join(' | ') : undefined;
      },
    });

    const layoutCacheKey = buildViewportLayoutCacheKey({
      tabId: wb.activeTabId.peek(),
      rootId,
      viewMode: wb.viewMode.peek(),
      viewStateVersion: wb.viewState.version,
      storeEpoch,
      diagEpoch: diagMapEpoch,
      facetsVersion: wb.facets.version.peek(),
      showComments: settings.showComments,
      showTableSummaryRow: settings.showTableSummaryRow,
      stringWordWrap: settings.stringWordWrap,
      bodyMaxWidth: effectiveBodyMaxWidth ?? null,
      maxInlinePreviewRows: settings.maxInlinePreviewRows,
      activeSchemaUri: wb.activeSchemaUri.peek(),
      schemaEpoch,
      hasWidgets,
      density: settings.density,
      fontSizePx: settings.fontSizePx,
      themeMode: settings.themeMode,
      columnPreviews,
      colWidthPreviews,
    });

    arena.compute(reader, describer, {
      rootId,
      store,
      measurer,
      domSlots: activeDomSlots,
      customPainters: activeCustomPainters,
      padding: 10,
      ...(effectiveBodyMaxWidth !== undefined
        ? { maxWidth: effectiveBodyMaxWidth }
        : {}),
      wrapStrings: settings.stringWordWrap,
      layoutCacheKey,
    });
  };

  let reportPainterError: (painterId: string, error: unknown) => void = () => {};
  const renderer = new HybridRenderer({
    domSlots: activeDomSlots,
    customPainters: activeCustomPainters,
    overlayHooks: {
      paintRange: paintOverlayRange,
      paintCursor: paintOverlayCursor,
      paintSearch: paintSearchHighlights,
    },
    onPainterError: (painterId, err) => {
      reportPainterError(painterId, err);
    },
  });
  arena.setCustomPainters(activeCustomPainters);
  arena.setDomSlots(activeDomSlots);
  renderer.setCustomPainters(activeCustomPainters);
  renderer.setDomSlots(activeDomSlots);
  renderer.attach(canvasHost);

  const inlineEditor = new FloatingInlineEditor({
    host: canvasHost,
    focusStack: wb.focusStack,
    onRestoreFocus: () => {
      canvasHost.focus();
    },
    onInvalidBlur: (reason: string) => {
      wb.ui.notify(reason, { hue: 'red' });
    },
  });

  const getEffectivePalette = (): ThemePaletteSnapshot =>
    createEffectiveViewportPalette(
      wb.theme.palette.peek(),
      wb.settings.peek().fontSizePx,
      wb.settings.peek().density,
    );
  let appliedFontSizePx = initialFontSizePx;
  let appliedDensity = initialSettings.density;
  const initialPalette = getEffectivePalette();
  renderer.setPalette(initialPalette);
  inlineEditor.setPalette(initialPalette);

  let clock!: ViewportLayoutController;
  clock = new ViewportLayoutController({
    renderer,
    overscrollPad: 32,
    getUnitRowStep: () => getEffectivePalette().lineHeightPx + 1,
    onComputeFrame: (camera: FrameCamera) => {
      ensureLayout();
      if (getDevicePixelRatio() !== lastMeasuredOverlayDpr) {
        syncTopOverlayInsetRef?.();
      }
      const maxScrollX =
        clock !== undefined ? clock.getScrollBounds().maxScrollX : 0;
      const zoom =
        camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
      const topInset =
        canvasTopOverlayPx > 0 ? canvasTopOverlayPx / zoom : 0;
      const footerBottomInset = maxScrollX > 0.5 ? 10 / zoom : 0;
      arena.setStickyConfig(
        topInset > 0 || footerBottomInset > 0
          ? {
              ...(topInset > 0 ? { topInset } : {}),
              ...(footerBottomInset > 0 ? { footerBottomInset } : {}),
            }
          : undefined,
      );
      const store = wb.store.peek();
      const reader = store.reader;
      const rev = store.revSignal.peek();
      if (
        !wb.hasOpenDocument.peek() ||
        reader.rootId === NONE_ID ||
        !reader.exists(reader.rootId)
      ) {
        const packet = compileSceneIR(arena, camera, reader, rev);
        const palette = getEffectivePalette();
        const overlay: OverlayState = {
          range: null,
          cursor: null,
          hoveredHandle: null,
          activeHandle: null,
          searchHighlights: [],
          activeSearchHighlight: null,
          colResizeGuide: null,
          hoveredFoldNodeId: null,
          colReorderGuide: null,
          hoveredComment: null,
        };
        lastRangeVisual = null;
        lastStickyState = packet.sticky ?? createEmptyStickyFrameState();
        return { packet, overlay, palette, reader };
      }
      const editingNodeId =
        inlineEditor.isOpen && !activeEditingIsGhost
          ? inlineEditor.activeNodeId
          : null;
      const editingCellKey = inlineEditor.isOpen ? activeInlineCellCtx : null;
      const packet = compileSceneIR(arena, camera, reader, rev, {
        hoveredFoldNodeId,
        editingNodeId,
        editingCellKey,
        hoveredComment,
        editingComment,
      });
      lastStickyState = packet.sticky ?? createEmptyStickyFrameState();
      const selection = store.selection.peek();
      const palette = getEffectivePalette();
      const focused = doc.activeElement === canvasHost && !inlineEditor.isOpen;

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
        const matches = wb.searchMatches.peek();
        const activeIndex = wb.searchActiveIndex.peek();
        const clampedActive =
          matches.length > 0
            ? Math.min(Math.max(activeIndex, 0), matches.length - 1)
            : -1;
        if (matches.length > 0) {
          let inspected = 0;
          const seenRects = new Set<string>();
          for (let i = 0; i < matches.length; i += 1) {
            if (inspected >= 500 || searchHighlights.length >= 500) break;
            const match = matches[i];
            if (match === undefined) continue;
            inspected += 1;
            let rect: Rect | undefined;
            if (
              match.matchKind === 'comment' &&
              match.commentSlot !== undefined
            ) {
              const commentBox = arena.getCommentBox(
                match.nodeId,
                match.commentSlot,
              );
              if (i === clampedActive && commentBox?.isTruncated === true) {
                if (
                  wb.viewState.isCommentExpanded?.(
                    match.nodeId,
                    match.commentSlot,
                  ) !== true
                ) {
                  wb.viewState.setCommentExpanded?.(
                    match.nodeId,
                    match.commentSlot,
                    true,
                  );
                  layoutDirty = true;
                  clock.markDirty();
                }
              }
              rect = commentBox?.rect ?? resolveNodeRect(match.nodeId);
            } else {
              rect = resolveNodeRect(match.nodeId);
            }
            if (rect === undefined) continue;
            const rectKey = `${rect.x}:${rect.y}:${rect.width}:${rect.height}`;
            if (seenRects.has(rectKey)) {
              if (i === clampedActive) activeSearchHighlight = rect;
              continue;
            }
            seenRects.add(rectKey);
            searchHighlights.push(rect);
            if (i === clampedActive) activeSearchHighlight = rect;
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
        hoveredFoldNodeId,
        colReorderGuide,
        hoveredComment,
      };

      return { packet, overlay, palette, reader };
    },
    onCameraChange: (_camera: FrameCamera) => {
      notifyCameraListeners();
      if (inlineEditor.isOpen && inlineEditor.activeNodeId !== null) {
        const renderCam = clock.getRenderCamera();
        const dpr = getDevicePixelRatio();
        if (activeInlineCellCtx !== null) {
          const cellRect = arena.getCellRect(
            activeInlineCellCtx.tableId,
            activeInlineCellCtx.rowId,
            activeInlineCellCtx.colKey,
          );
          if (cellRect !== undefined) {
            const safeInsets = lastStickyState.getSafeInsetsForRect(
              cellRect,
              activeInlineCellCtx.tableId,
            );
            inlineEditor.reposition(
              cellRect,
              renderCam,
              undefined,
              undefined,
              paddedCellTextRect(cellRect),
              dpr,
              safeInsets,
            );
            return;
          }
        }
        const box = arena.getBox(inlineEditor.activeNodeId);
        const textRect = arena.getTextRect(inlineEditor.activeNodeId, renderCam);
        if (box !== undefined) {
          const safeInsets = lastStickyState.getSafeInsetsForRect(
            box.rect,
            activeInlineCellCtx?.tableId,
          );
          inlineEditor.reposition(
            box.rect,
            renderCam,
            box.descriptor.decor,
            undefined,
            textRect,
            dpr,
            safeInsets,
          );
          return;
        }
        const fallbackRect = resolveNodeRect(inlineEditor.activeNodeId);
        if (fallbackRect !== undefined) {
          const safeInsets = lastStickyState.getSafeInsetsForRect(
            fallbackRect,
            activeInlineCellCtx?.tableId,
          );
          inlineEditor.reposition(
            fallbackRect,
            renderCam,
            undefined,
            undefined,
            textRect,
            dpr,
            safeInsets,
          );
        }
      }
    },
  });

  const cancelInlineEditorProgrammatic = (): void => {
    if (inlineEditor.isOpen) {
      inlineEditor.cancel('programmatic');
    }
    activeInlineCellCtx = null;
    activeEditingIsGhost = false;
    clock.markDirty();
  };

  reportPainterError = (painterId, error) => {
    clock.reportPluginCircuitBreak(painterId, error);
  };

  const ensureRectVisibleWithSticky = (
    rect: Rect,
    padPx = 24,
    tableId?: NodeId,
  ): void => {
    const insets = lastStickyState.getSafeInsetsForRect(rect, tableId);
    clock.ensureVisible(rect, { padPx, insets });
  };

  clock.setProfiler({
    onFrame: (sample) => {
      wb.setFrameMs(sample.frameMs);
    },
  });
  clock.attach(canvasHost);

  const syncViewportBodyWidth = (): void => {
    const nextWidth = computeEffectiveBodyMaxWidth(wb.settings.peek());
    if (nextWidth !== lastAppliedBodyMaxWidth) {
      lastAppliedBodyMaxWidth = nextWidth;
      layoutDirty = true;
      if (clock !== undefined && wb.viewMode.peek() !== 'raw') {
        clock.markDirty();
      }
    }
  };

  const syncCanvasPaneRightInset = (): void => {
    if (viewportStage === null) return;
    if (wb.viewMode.peek() === 'split') {
      const paneWidth = rawPane.offsetWidth;
      const insetCss =
        paneWidth > 0
          ? `${paneWidth + splitSash.offsetWidth}px`
          : `calc(${(wb.splitPaneRatio.peek() * 100).toFixed(2)}% + 5px)`;
      viewportStage.style.setProperty(
        '--tt-canvas-pane-right-inset',
        insetCss,
      );
    } else {
      viewportStage.style.setProperty('--tt-canvas-pane-right-inset', '0px');
    }
  };

  let observedTopOverlayEl: HTMLElement | null = null;
  let topOverlayResizeObserver: ResizeObserver | null = null;

  const syncTopOverlayInset = (): void => {
    if (topOverlayResizeObserver !== null) {
      const currentOverlayEl = getTopOverlayEl();
      if (currentOverlayEl !== observedTopOverlayEl) {
        if (observedTopOverlayEl !== null) {
          topOverlayResizeObserver.unobserve?.(observedTopOverlayEl);
        }
        observedTopOverlayEl = currentOverlayEl;
        if (currentOverlayEl !== null) {
          topOverlayResizeObserver.observe(currentOverlayEl);
        }
      }
    }
    const dpr = getDevicePixelRatio();
    lastMeasuredOverlayDpr = dpr;
    const overlayEl = getTopOverlayEl();
    let nextPx = 0;
    if (overlayEl !== null) {
      const overlayRect = overlayEl.getBoundingClientRect();
      const hostRect = canvasHost.getBoundingClientRect();
      if (overlayRect.height > 0) {
        const effectiveBottom =
          overlayRect.bottom > overlayRect.top
            ? overlayRect.bottom
            : hostRect.top + overlayRect.height;
        nextPx = computeCanvasTopOverlayInsetPx(
          hostRect.top,
          effectiveBottom,
          dpr,
        );
      }
    }
    if (Math.abs(nextPx - canvasTopOverlayPx) > 1e-4) {
      canvasTopOverlayPx = nextPx;
      clock.setTopInsetPx(canvasTopOverlayPx);
    }
  };
  syncTopOverlayInsetRef = syncTopOverlayInset;

  if (typeof ResizeObserver !== 'undefined') {
    topOverlayResizeObserver = new ResizeObserver(() => {
      syncTopOverlayInset();
      syncCanvasPaneRightInset();
      syncViewportBodyWidth();
    });
    topOverlayResizeObserver.observe(canvasHost);
    topOverlayResizeObserver.observe(rawPane);
    topOverlayResizeObserver.observe(container);
    const initialOverlayEl = getTopOverlayEl();
    if (initialOverlayEl !== null) {
      observedTopOverlayEl = initialOverlayEl;
      topOverlayResizeObserver.observe(initialOverlayEl);
    }
  }
  const onViewportWindowResize = (): void => {
    syncTopOverlayInset();
    syncCanvasPaneRightInset();
    syncViewportBodyWidth();
  };
  doc.defaultView?.addEventListener('resize', onViewportWindowResize);

  let tableModeRecheckScheduled = false;
  const applyTableModeTopInset = (): void => {
    if (disposed) return;
    syncTopOverlayInset();
    if (canvasTopOverlayPx > 0 && clock.getCamera().y >= 0) {
      const cam = clock.getCamera();
      const zoom = cam.zoom || 1;
      clock.scrollTo(cam.x, -canvasTopOverlayPx / zoom);
    }
  };
  const scheduleTableModeTopInsetRecheck = (): void => {
    if (tableModeRecheckScheduled) return;
    tableModeRecheckScheduled = true;
    const run = (): void => {
      tableModeRecheckScheduled = false;
      if (disposed) return;
      if (wb.viewMode.peek() !== 'table') return;
      applyTableModeTopInset();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => run());
    } else {
      queueMicrotask(run);
    }
  };

  const stopFacetRenderEffect = runEffect(() => {
    wb.facets.version();
    activeCustomPainters = collectPluginCustomPainters(wb.facets);
    activeDomSlots = mergePluginDomSlots(baseDomSlots, wb.facets);
    arena.setCustomPainters(activeCustomPainters);
    arena.setDomSlots(activeDomSlots);
    renderer.setCustomPainters(activeCustomPainters);
    renderer.setDomSlots(activeDomSlots);
    layoutDirty = true;
    clock.markDirty();
  });

  const onCanvasFocusChange = (): void => {
    clock.markDirty();
  };
  canvasHost.addEventListener('focusin', onCanvasFocusChange);
  canvasHost.addEventListener('focusout', onCanvasFocusChange);

  const scrollbars = attachCanvasScrollbars(canvasHost, clock);

  const unsubMetrics = clock.subscribeMetrics((bounds) => {
    wb.setZoomPercent(Math.round(bounds.zoom * 100));
    notifyCameraListeners();
  });

  const unregViewportActions = wb.registerViewportActions({
    zoomIn: () => {
      const b = clock.getScrollBounds();
      clock.setZoom(
        Math.min(4, b.zoom * 1.15),
        b.viewWidth / 2,
        b.viewHeight / 2,
      );
    },
    zoomOut: () => {
      const b = clock.getScrollBounds();
      clock.setZoom(
        Math.max(0.25, b.zoom / 1.15),
        b.viewWidth / 2,
        b.viewHeight / 2,
      );
    },
    zoomReset: () => {
      const b = clock.getScrollBounds();
      clock.setZoom(1, 0, b.viewHeight / 2);
      const cam = clock.getRenderCamera();
      if (cam.x !== 0) {
        clock.scrollTo(0, cam.y);
      }
      clock.markDirty();
    },
    zoomFit: () => {
      ensureLayout();
      clock.fitContent(24);
    },
    scrollToNode: (nodeId) => {
      ensureLayout();
      const rect = resolveNodeRect(nodeId);
      if (rect !== undefined) {
        ensureRectVisibleWithSticky(rect, 32);
        clock.markDirty();
      }
    },
    selectRawRange: (start, end) => {
      rawEditor.focus();
      rawEditor.setSelectionRange(start, end);
    },
    resetMeasurer: () => {
      createMeasurerFromSettings();
      const settings = wb.settings.peek();
      appliedFontSizePx = settings.fontSizePx;
      appliedDensity = settings.density;
      resetFontCache();
      layoutDirty = true;
      clock.markDirty();
      const effective = getEffectivePalette();
      renderer.setPalette(effective);
      inlineEditor.setPalette(effective);
      rawPaneController.syncThemeAndTypography(
        effective.mode,
        effective.fontSizePx,
        effective.lineHeightPx,
        effective.fontMono,
      );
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
        ensureRectVisibleWithSticky(rect, 32, opts?.tableCellCtx?.tableId);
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

  const unregCommentEditorOpener =
    wb.registerCommentEditorOpener(openCommentEditor);

  function openEditorForNode(
    nodeId: NodeId,
    overrideRect?: Rect,
    tableCellCtx?: TableCellContext,
    options?: { readonly forceMultiline?: boolean },
  ): void {
    if (!wb.hasOpenDocument.peek()) return;
    closeHoverCard();
    const store = wb.store.peek();
    const reader = store.reader;
    if (!reader.exists(nodeId)) return;
    const openedStore = store;
    const openedTabId = wb.activeTabId.peek();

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
    ensureRectVisibleWithSticky(rect, 32, tableCellCtx?.tableId);
    clock.flushNow();

    const isKey = (reader.flags(nodeId) & FLAG_IS_KEY) !== 0;
    const subKind = reader.subKind(nodeId);
    const initialText = formatScalarForInlineEdit(reader, nodeId);
    const forceMultiline =
      options?.forceMultiline === true && !isKey && subKind === ScalarSubKind.String;
    const isSoftWrapped =
      !isKey &&
      subKind === ScalarSubKind.String &&
      tableCellCtx === undefined &&
      (arena.getExtras(nodeId)?.textMetrics?.lineCount ?? 1) > 1;
    const multiline =
      forceMultiline ||
      isSoftWrapped ||
      (!isKey && subKind === ScalarSubKind.String && initialText.includes('\n'));
    const hue = box?.descriptor.hue ?? (isKey ? 'cyan' : 'neutral');
    const isNumericValue =
      !isKey &&
      (subKind === ScalarSubKind.Number || subKind === ScalarSubKind.BigInt);

    let committedText = initialText;
    const commitText = (nextText: string): void => {
      if (
        wb.store.peek() !== openedStore ||
        wb.activeTabId.peek() !== openedTabId
      ) {
        return;
      }
      if (nextText === committedText) return;
      if (isKey) {
        const validation = validateKeyInput(nextText);
        if (!validation.ok) {
          wb.ui.notify(validation.error ?? 'Invalid key', { hue: 'red' });
          return;
        }
      } else if (isNumericValue) {
        const parsed = parseScalarInput(nextText, { mode: 'strict-number' });
        if (!parsed.ok) {
          wb.ui.notify(parsed.error, { hue: 'red' });
          return;
        }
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
    let completions:
      | ((query: string) => readonly InlineCompletionItem[])
      | undefined;
    if (isKey && hasSchema) {
      completions = (query: string): readonly InlineCompletionItem[] => {
        if (wb.store.peek() !== openedStore) return [];
        const provider = wb.facets.first(SchemaFacet, NodeKind.Mapping);
        const raw =
          provider?.complete?.(openedStore.reader, {
            type: 'nodes',
            anchorId: nodeId,
            focusId: nodeId,
            nodeIds: [nodeId],
          }) ?? [];
        const items: InlineCompletionItem[] = [];
        for (const item of raw) {
          if (item.kind !== 'key') continue;
          if (item.insertText === query) continue;
          items.push({
            label: item.label,
            insertText: item.insertText,
            ...(item.detail !== undefined ? { detail: item.detail } : {}),
            kind: 'key',
            badge: 'KEY',
          });
        }
        return filterCompletionQuery(items, query);
      };
    } else if (!isKey) {
      completions = (query: string): readonly InlineCompletionItem[] => {
        if (wb.store.peek() !== openedStore) return [];
        const items: InlineCompletionItem[] = [];
        const seen = new Set<string>();
        const pushValue = (
          value: unknown,
          badge: string,
          detail?: string,
        ): void => {
          const text = formatCompletionValue(value);
          if (text.length === 0 && value !== '') return;
          if (seen.has(text) || text === query) return;
          seen.add(text);
          items.push({
            label: text,
            insertText: text,
            ...(detail !== undefined ? { detail } : {}),
            kind: 'value',
            badge,
          });
        };
        const resolved = wb.resolveSchemaForNode(
          openedStore.reader,
          nodeId,
        );
        if (resolved !== null) {
          for (const value of resolved.enumValues ?? []) {
            pushValue(value, 'ENUM');
          }
          for (const value of resolved.examples ?? []) {
            pushValue(value, 'VAL');
          }
          if (resolved.defaultValue !== undefined) {
            pushValue(resolved.defaultValue, 'VAL');
          }
          const types = new Set(
            resolved.types.map((entry) => entry.toLowerCase()),
          );
          const isBoolean =
            types.has('boolean') ||
            subKind === ScalarSubKind.BoolTrue ||
            subKind === ScalarSubKind.BoolFalse;
          const isNull =
            types.has('null') || subKind === ScalarSubKind.Null;
          if (isBoolean) {
            pushValue(true, 'VAL');
            pushValue(false, 'VAL');
          }
          if (isNull) pushValue(null, 'VAL');
        }
        const provider = wb.facets.first(SchemaFacet, NodeKind.Mapping);
        const raw =
          provider?.complete?.(openedStore.reader, {
            type: 'nodes',
            anchorId: nodeId,
            focusId: nodeId,
            nodeIds: [nodeId],
          }) ?? [];
        for (const item of raw) {
          if (item.kind === 'key') continue;
          const text = item.insertText;
          if (seen.has(text) || text === query) continue;
          seen.add(text);
          items.push({
            label: item.label,
            insertText: text,
            ...(item.detail !== undefined ? { detail: item.detail } : {}),
            kind: item.kind,
            badge: item.kind === 'value' ? 'VAL' : 'SNIP',
          });
        }
        return filterCompletionQuery(items, query);
      };
    }

    const camera = clock.getRenderCamera();
    const dpr = getDevicePixelRatio();
    const safeInsets = lastStickyState.getSafeInsetsForRect(
      rect,
      tableCellCtx?.tableId,
    );
    const textRect =
      tableCellCtx !== undefined
        ? paddedCellTextRect(rect)
        : arena.getTextRect(nodeId, camera);
    activeInlineCellCtx = tableCellCtx ?? null;
    activeEditingIsGhost = false;
    inlineEditor.open(
      {
        nodeId,
        rect,
        initialText,
        multiline,
        mono: box?.descriptor.mono ?? true,
        hue,
        align: isNumericValue ? 'right' : 'left',
        validate: isKey
          ? (nextText: string): string | null => {
              const res = validateKeyInput(nextText);
              return res.ok ? null : (res.error ?? 'Invalid key');
            }
          : isNumericValue
            ? (nextText: string): string | null => {
                const res = parseScalarInput(nextText, {
                  mode: 'strict-number',
                });
                return res.ok ? null : res.error;
              }
            : undefined,
        onCommit: (nextText: string) => {
          activeInlineCellCtx = null;
          activeEditingIsGhost = false;
          clock.markDirty();
          commitText(nextText);
        },
        onCancel: () => {
          activeInlineCellCtx = null;
          activeEditingIsGhost = false;
          clock.markDirty();
        },
        ...(numericStep !== undefined ? { numericStep } : {}),
        ...(completions !== undefined ? { completions } : {}),
        ...(textRect !== undefined ? { textRect } : {}),
        onTabCommit: (direction: 1 | -1, nextText: string): void => {
          activeInlineCellCtx = null;
          activeEditingIsGhost = false;
          clock.markDirty();
          commitText(nextText);
          queueMicrotask(() => {
            if (
              !disposed &&
              wb.store.peek() === openedStore &&
              wb.activeTabId.peek() === openedTabId
            ) {
              advanceInlineEdit(nodeId, direction, tableCellCtx);
            }
          });
        },
        portalRoot: getInlinePortalRoot(),
      },
      {
        camera,
        palette: getEffectivePalette(),
        decor: box?.descriptor.decor,
        selectAll: true,
        ...(textRect !== undefined ? { textRect } : {}),
        dpr,
        safeInsets,
        ...(forceMultiline ? { forceMultiline: true } : {}),
      },
    );
    if (inlineEditor.isOpen) {
      activeInlineCellCtx = tableCellCtx ?? null;
      activeEditingIsGhost = false;
    }
    clock.markDirty();
  }

  function openCommentEditor(nodeId: NodeId, slot: TriviaSlot): void {
    if (!wb.hasOpenDocument.peek()) return;
    const store = wb.store.peek();
    const reader = store.reader;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return;
    if (!wb.settings.peek().showComments) {
      wb.toggleShowComments();
      appliedShowComments = true;
      layoutDirty = true;
    }
    ensureLayout();
    closeHoverCard();
    const targets = resolveJsonCommentTargets(reader, nodeId);
    const canonicalTargetId =
      slot === 'leading'
        ? targets.leadingTargetId
        : slot === 'trailing'
          ? targets.trailingTargetId
          : targets.danglingTargetId;
    const directRaw = reader.triviaOf(nodeId)?.[slot];
    const targetId =
      directRaw !== undefined ? nodeId : canonicalTargetId;
    const useDirect = directRaw !== undefined && targetId !== canonicalTargetId;
    if (
      targetId === NONE_ID ||
      targetId === undefined ||
      !reader.exists(targetId)
    ) {
      return;
    }
    const existingRaw = reader.triviaOf(targetId)?.[slot];
    const initialText =
      existingRaw !== undefined ? jsonCommentSyntax.decode(existingRaw) : '';
    const prefixText =
      existingRaw !== undefined && existingRaw.trim().startsWith('/*')
        ? '/* '
        : '// ';
    const existingBox = arena.getCommentBox(targetId, slot);
    let rect: Rect;
    let textRect: Rect;
    if (existingBox !== undefined) {
      rect = existingBox.rect;
      textRect = existingBox.textRect;
    } else {
      const selection = store.selection.peek();
      let boxRect =
        arena.getBox(targetId)?.rect ??
        arena.getBox(nodeId)?.rect ??
        resolveNodeRect(targetId) ??
        resolveNodeRect(nodeId);
      if (
        selection?.type === 'cells' &&
        (nodeId === selection.focus.cellNodeId ||
          nodeId === selection.focus.rowId ||
          targetId === selection.focus.cellNodeId ||
          targetId === selection.focus.rowId)
      ) {
        const cellRect = arena.getCellRect(
          selection.containerId,
          selection.focus.rowId,
          selection.focus.colKey,
        );
        if (cellRect !== undefined) boxRect = cellRect;
      }
      if (boxRect === undefined) return;
      if (slot === 'leading') {
        rect = {
          x: boxRect.x,
          y: Math.max(4, boxRect.y - 18),
          width: Math.max(240, boxRect.width),
          height: 18,
        };
      } else if (slot === 'trailing') {
        rect = {
          x: boxRect.x + boxRect.width + 8,
          y: boxRect.y,
          width: 240,
          height: 18,
        };
      } else {
        rect = {
          x: boxRect.x,
          y: boxRect.y + boxRect.height - 18,
          width: Math.max(240, boxRect.width),
          height: 18,
        };
      }
      textRect = rect;
    }
    if (inlineEditor.isOpen) {
      inlineEditor.cancel('programmatic');
      activeInlineCellCtx = null;
      activeEditingIsGhost = false;
    }
    editingComment = { ownerNodeId: targetId, placement: slot };
    closeHoverCard();
    clock.markDirty();
    const openedStore = store;
    const openedTabId = wb.activeTabId.peek();
    inlineEditor.open(
      {
        nodeId: targetId,
        rect,
        textRect,
        initialText,
        multiline: initialText.includes('\n'),
        mono: true,
        hue: 'neutral',
        styleVariant: 'comment',
        prefixText,
        onCommit: (nextText: string) => {
          editingComment = null;
          if (
            wb.store.peek() !== openedStore ||
            wb.activeTabId.peek() !== openedTabId
          ) {
            clock.markDirty();
            return;
          }
          wb.setNodeComment(
            targetId,
            slot,
            nextText,
            useDirect ? { direct: true } : undefined,
          );
          layoutDirty = true;
          clock.markDirty();
        },
        onCancel: () => {
          editingComment = null;
          clock.markDirty();
        },
        portalRoot: getInlinePortalRoot(),
      },
      {
        camera: clock.getRenderCamera(),
        palette: getEffectivePalette(),
        textRect,
        dpr: getDevicePixelRatio(),
      },
    );
    clock.markDirty();
  }

  function openGhostCellEditor(
    tableId: NodeId,
    rowId: NodeId,
    colKey: string,
    rect: Rect,
  ): void {
    if (!wb.hasOpenDocument.peek()) return;
    closeHoverCard();
    ensureRectVisibleWithSticky(rect, 32, tableId);
    clock.flushNow();
    const openedStore = wb.store.peek();
    const openedTabId = wb.activeTabId.peek();
    let committedText: string | null = null;
    const commitGhost = (nextText: string): void => {
      if (
        wb.store.peek() !== openedStore ||
        wb.activeTabId.peek() !== openedTabId
      ) {
        return;
      }
      if (nextText === committedText) return;
      const trimmed = nextText.trim();
      if (trimmed.length === 0) return;
      const parsed = parseLooseScalar(nextText);
      const tx = buildGhostCellInsertTransaction(
        openedStore,
        rowId,
        colKey,
        parsed.value,
      );
      if (tx !== null) openedStore.dispatch(tx);
      committedText = nextText;
    };
    const completions = (
      query: string,
    ): readonly InlineCompletionItem[] => {
      if (wb.store.peek() !== openedStore) return [];
      const evaluated = wb.resolveSchemaForNode(openedStore.reader, rowId);
      const propSchema = evaluated?.properties?.[colKey];
      if (propSchema === undefined) return [];
      const items: InlineCompletionItem[] = [];
      const seen = new Set<string>();
      const pushValue = (
        value: unknown,
        badge: string,
        detail?: string,
      ): void => {
        const text = formatCompletionValue(value);
        if (text.length === 0 && value !== '') return;
        if (seen.has(text) || text === query) return;
        seen.add(text);
        items.push({
          label: text,
          insertText: text,
          ...(detail !== undefined ? { detail } : {}),
          kind: 'value',
          badge,
        });
      };
      const enumValues = propSchema.enum;
      if (Array.isArray(enumValues)) {
        for (const value of enumValues) pushValue(value, 'ENUM');
      }
      const examples = propSchema.examples;
      if (Array.isArray(examples)) {
        for (const value of examples) pushValue(value, 'VAL');
      }
      if (Object.prototype.hasOwnProperty.call(propSchema, 'default')) {
        pushValue(propSchema.default, 'VAL');
      }
      const typesRaw = propSchema.type;
      const types = new Set<string>();
      if (typeof typesRaw === 'string') {
        types.add(typesRaw.toLowerCase());
      } else if (Array.isArray(typesRaw)) {
        for (const entry of typesRaw) {
          if (typeof entry === 'string') types.add(entry.toLowerCase());
        }
      }
      if (types.has('boolean')) {
        pushValue(true, 'VAL');
        pushValue(false, 'VAL');
      }
      if (types.has('null')) pushValue(null, 'VAL');
      return filterCompletionQuery(items, query);
    };
    const textRect = paddedCellTextRect(rect);
    const dpr = getDevicePixelRatio();
    const camera = clock.getRenderCamera();
    const safeInsets = lastStickyState.getSafeInsetsForRect(rect, tableId);
    activeInlineCellCtx = { tableId, rowId, colKey };
    activeEditingIsGhost = true;
    inlineEditor.open(
      {
        nodeId: rowId,
        rect,
        initialText: '',
        multiline: false,
        mono: true,
        hue: 'amber',
        textRect,
        completions,
        onCommit: (nextText: string) => {
          activeInlineCellCtx = null;
          activeEditingIsGhost = false;
          clock.markDirty();
          commitGhost(nextText);
        },
        onCancel: () => {
          activeInlineCellCtx = null;
          activeEditingIsGhost = false;
          clock.markDirty();
        },
        onTabCommit: (direction: 1 | -1, nextText: string): void => {
          activeInlineCellCtx = null;
          activeEditingIsGhost = false;
          clock.markDirty();
          commitGhost(nextText);
          queueMicrotask(() => {
            if (
              !disposed &&
              wb.store.peek() === openedStore &&
              wb.activeTabId.peek() === openedTabId
            ) {
              advanceInlineEdit(rowId, direction, { tableId, rowId, colKey });
            }
          });
        },
        portalRoot: getInlinePortalRoot(),
      },
      {
        camera,
        palette: getEffectivePalette(),
        selectAll: true,
        textRect,
        dpr,
        safeInsets,
      },
    );
    if (inlineEditor.isOpen) {
      activeInlineCellCtx = { tableId, rowId, colKey };
      activeEditingIsGhost = true;
    }
    clock.markDirty();
  }

  function advanceInlineEdit(
    fromNodeId: NodeId,
    direction: 1 | -1,
    tableCellCtx?: TableCellContext,
  ): void {
    ensureLayout();
    if (!wb.hasOpenDocument.peek()) return;
    const store = wb.store.peek();
    const reader = store.reader;

    if (tableCellCtx !== undefined) {
      const tbl = arena.getTableRegion(tableCellCtx.tableId);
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
      for (let step = 1; step <= total; step++) {
        const linear =
          (((rowIdx * dataColumns.length +
            colIdx +
            direction * step) %
            total) +
            total) %
          total;
        const nextRowIdx = Math.floor(linear / dataColumns.length);
        const nextColIdx = linear % dataColumns.length;
        const nextRowId = tbl.rows[nextRowIdx];
        const nextCol = dataColumns[nextColIdx];
        if (nextRowId === undefined || nextCol === undefined) continue;
        const rect = tbl.getCellRect(nextRowId, nextCol.key);
        if (rect === undefined) continue;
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
        if (cellNodeId !== undefined && !isGhost) {
          if (isNonKeyBooleanScalar(reader, cellNodeId)) continue;
          if (
            arena.getBox(cellNodeId)?.descriptor.domSlotId !== undefined
          ) {
            wb.setSelection(nextSelection);
            ensureRectVisibleWithSticky(rect, 32, tableCellCtx.tableId);
            clock.markDirty();
            if (domSlots.activateWidget(cellNodeId)) return;
            continue;
          }
          if (!isTabTextEditableScalar(reader, cellNodeId)) continue;
          wb.setSelection(nextSelection);
          ensureRectVisibleWithSticky(rect, 32, tableCellCtx.tableId);
          clock.markDirty();
          openEditorForNode(cellNodeId, rect, {
            tableId: tableCellCtx.tableId,
            rowId: nextRowId,
            colKey: nextCol.key,
          });
          return;
        }
        wb.setSelection(nextSelection);
        ensureRectVisibleWithSticky(rect, 32, tableCellCtx.tableId);
        clock.markDirty();
        openGhostCellEditor(tableCellCtx.tableId, nextRowId, nextCol.key, rect);
        return;
      }
      return;
    }

    if (!reader.exists(fromNodeId)) return;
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
      if (candidate === undefined || !reader.exists(candidate)) continue;
      if (isNonKeyBooleanScalar(reader, candidate)) continue;
      const candidateBox = arena.getBox(candidate);
      if (candidateBox?.descriptor.domSlotId !== undefined) {
        const nextSelection: SemanticSelection = {
          type: 'nodes',
          anchorId: candidate,
          focusId: candidate,
          nodeIds: [candidate],
        };
        wb.setSelection(nextSelection);
        ensureRectVisibleWithSticky(candidateBox.rect, 32);
        clock.markDirty();
        if (domSlots.activateWidget(candidate)) return;
        continue;
      }
      if (!isTabTextEditableScalar(reader, candidate)) continue;
      const rect = resolveNodeRect(candidate);
      const nextSelection: SemanticSelection = {
        type: 'nodes',
        anchorId: candidate,
        focusId: candidate,
        nodeIds: [candidate],
      };
      wb.setSelection(nextSelection);
      if (rect !== undefined) ensureRectVisibleWithSticky(rect, 32);
      clock.markDirty();
      openEditorForNode(candidate, rect);
      return;
    }
  }

  const pointer = new PointerController({
    host: canvasHost,
    getCamera: () => clock.getRenderCamera(),
    isPanning: () => clock.isPanning(),
    scrollBy: (dxWorld, dyWorld) => clock.scrollBy(dxWorld, dyWorld),
    getSafeInsets: () => {
      const renderCam = clock.getRenderCamera();
      let top = lastStickyState.blockTopInset;
      let bottom = 0;
      let left = 0;
      for (const geom of lastStickyState.tables.values()) {
        if (geom.isHeaderSticky && geom.headerBandRect !== undefined) {
          top = Math.max(
            top,
            geom.headerBandRect.y + geom.headerBandRect.height - renderCam.y,
          );
        }
        if (geom.isFooterSticky && geom.footerBandRect !== undefined) {
          bottom = Math.max(bottom, geom.footerBandRect.height);
        }
        if (geom.isLeftFrozen && geom.frozenBandRect !== undefined) {
          left = Math.max(left, geom.frozenBandRect.width);
        }
      }
      return { top, bottom, left, right: 0 };
    },
    getLayout: () => arena,
    getReader: () => wb.store.peek().reader,
    getSelection: () => wb.store.peek().selection.peek(),
    getRangeVisual: () => lastRangeVisual,
    getStickyState: () => lastStickyState,
    isEditing: () => inlineEditor.isOpen,
    callbacks: {
      onSelectionChange: (sel: SemanticSelection | null) => {
        canvasHost.focus();
        wb.setSelection(sel);
        clock.markDirty();
      },
      onArmedClick: (target: HitTarget) => {
        if (inlineEditor.isOpen || !wb.hasOpenDocument.peek()) return;
        const store = wb.store.peek();
        if (target.kind === 'node') {
          if (!isNonKeyBooleanScalar(store.reader, target.nodeId)) return;
          const tx = buildToggleBooleanTransaction(store, {
            type: 'nodes',
            anchorId: target.nodeId,
            focusId: target.nodeId,
            nodeIds: [target.nodeId],
          });
          if (tx !== null) store.dispatch(tx);
          return;
        }
        if (target.kind === 'cell' && !target.isGhost) {
          const cellNodeId = resolveCellNodeId(
            target.tableId,
            target.rowId,
            target.colKey,
            target.cellNodeId,
          );
          if (
            cellNodeId === null ||
            !isNonKeyBooleanScalar(store.reader, cellNodeId)
          ) {
            return;
          }
          const coord = {
            rowId: target.rowId,
            colKey: target.colKey,
            cellNodeId,
          };
          const tx = buildToggleBooleanTransaction(store, {
            type: 'cells',
            containerId: target.tableId,
            anchor: coord,
            focus: coord,
          });
          if (tx !== null) store.dispatch(tx);
        }
      },
      onHoverFoldChange: (nodeId: NodeId | null) => {
        if (hoveredFoldNodeId === nodeId) return;
        hoveredFoldNodeId = nodeId;
        clock.markDirty();
      },
      onContextMenu: (clientX: number, clientY: number, target: HitTarget) => {
        if (target.kind === 'comment') {
          const resolved = wb.resolveEditorContextMenu(
            target.ownerNodeId,
            undefined,
            {
              ownerNodeId: target.ownerNodeId,
              placement: target.placement,
              isTruncated: target.isTruncated,
            },
          );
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
          const curSel = wb.store.peek().selection.peek();
          if (
            !(curSel?.type === 'cells' && curSel.containerId === target.tableId) &&
            !(
              curSel?.type === 'nodes' &&
              curSel.nodeIds.includes(target.tableId)
            )
          ) {
            wb.selectNode(target.tableId);
          }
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
          const curSel = wb.store.peek().selection.peek();
          if (
            !(curSel?.type === 'cells' && curSel.containerId === target.tableId)
          ) {
            const coord = {
              rowId: target.rowId,
              colKey: target.colKey,
              ...(target.cellNodeId !== undefined
                ? { cellNodeId: target.cellNodeId }
                : {}),
            };
            wb.setSelection({
              type: 'cells',
              containerId: target.tableId,
              anchor: coord,
              focus: coord,
            });
          }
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
          const curSel = wb.store.peek().selection.peek();
          const alreadySelected =
            curSel?.type === 'nodes' && curSel.nodeIds.includes(target.nodeId);
          if (!alreadySelected) wb.selectNode(target.nodeId);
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
        const cam = clock.getRenderCamera();
        const clientX = hostRect.left + (rect.x + rect.width - cam.x) * cam.zoom;
        const clientY = hostRect.top + (rect.y + rect.height - cam.y) * cam.zoom;
        openExtraPropertiesPopover(tableId, rowId, clientX, clientY);
      },
      onDrillDown: (nodeId: NodeId) => {
        wb.drillInto(nodeId, resolveDrillLabel(wb.store.peek().reader, nodeId));
      },
      onStickyAncestorClick: (nodeId: NodeId) => {
        canvasHost.focus();
        wb.revealNode(nodeId);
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
      onColReorderGuideChange: (guide: ColReorderGuide | null) => {
        colReorderGuide = guide;
        clock.markDirty();
      },
      onTableColumnReorder: (
        tableId: NodeId,
        colKey: string,
        _fromIndex: number,
        toIndex: number,
      ) => {
        wb.reorderTableColumn(tableId, colKey, toIndex);
        layoutDirty = true;
        clock.markDirty();
      },
      onTableColumnResizeCancel: (tableId: NodeId, colKey: string) => {
        colWidthPreviews.delete(`${tableId}:${colKey}`);
        layoutDirty = true;
        clock.markDirty();
      },
      onColumnScaleCancel: (nodeIds: readonly NodeId[]) => {
        for (const id of nodeIds) columnPreviews.delete(id);
        layoutDirty = true;
        clock.markDirty();
      },
      onHoverCommentChange: (target: CommentTargetKey | null) => {
        hoveredComment = target;
        clock.markDirty();
      },
      onCommentClick: (
        target: Extract<HitTarget, { readonly kind: 'comment' }>,
        { armed }: { readonly armed: boolean },
      ) => {
        if (target.isTruncated) {
          wb.toggleCommentExpanded(
            target.ownerNodeId,
            target.placement,
          );
          layoutDirty = true;
          clock.markDirty();
        } else if (armed && target.editable) {
          openCommentEditor(target.ownerNodeId, target.placement);
        }
      },
      onCommentDoubleClick: (
        target: Extract<HitTarget, { readonly kind: 'comment' }>,
      ) => {
        if (target.editable) {
          openCommentEditor(target.ownerNodeId, target.placement);
        }
      },
      onOverlayChange: (snap) => {
        hoveredHandle = snap.hoveredHandle;
        activeHandle = snap.activeHandle;
        scalerBadge = snap.scalerBadge;
        colResizeGuide = snap.colResizeGuide ?? null;
        colReorderGuide = snap.colReorderGuide ?? null;
        hoveredComment = snap.hoveredComment ?? null;
        if (snap.hoveredFoldNodeId !== undefined) {
          hoveredFoldNodeId = snap.hoveredFoldNodeId;
        }
        clock.markDirty();
      },
    },
  });

  const popover = createViewportPopoverController({
    doc,
    wb,
    canvasHost,
    arena,
    clock,
    inlineEditor,
    cameraListeners,
    openCommentEditor,
    applyDiagnosticQuickFix: (diagnostic) =>
      wb.applyDiagnosticQuickFix(diagnostic),
    markLayoutDirty: () => {
      layoutDirty = true;
    },
    getPointerMode: () => pointer.mode,
    isDisposed: () => disposed,
  });
  const openCanvasHoverCard = popover.openCanvasHoverCard;
  const closeExtraPopover = popover.closeExtraPopover;
  const openExtraPropertiesPopover = popover.openExtraPropertiesPopover;
  const closeHoverCard = popover.closeHoverCard;

  const onDocPaste = (ev: ClipboardEvent): void => {
    if (
      disposed ||
      doc.activeElement !== canvasHost ||
      inlineEditor.isOpen ||
      !wb.hasOpenDocument.peek()
    ) {
      return;
    }
    const rich = ev.clipboardData?.getData(TYPETREE_CLIPBOARD_MIME) ?? '';
    const plain = ev.clipboardData?.getData('text/plain') ?? '';
    const text = rich.length > 0 ? rich : plain;
    ev.preventDefault();
    if (text.length > 0) {
      const sel = wb.store.peek().selection.peek();
      if (
        rich.length === 0 &&
        sel?.type === 'cells' &&
        plain.includes('\t')
      ) {
        ensureLayout();
        const region = arena.getTableRegion(sel.containerId);
        if (region !== undefined) {
          const rowIdx =
            region.rowIndexMap.get(sel.focus.rowId) ??
            region.rows.indexOf(sel.focus.rowId);
          const dataColumns = region.columns.filter(
            (col) => col.isExtra !== true && col.key !== '_extra',
          );
          const colIdx = dataColumns.findIndex(
            (col) => col.key === sel.focus.colKey,
          );
          if (rowIdx >= 0 && colIdx >= 0) {
            wb.pasteTableTsv(sel.containerId, rowIdx, colIdx, plain);
            return;
          }
        }
      }
      wb.pasteFromText(text);
    } else {
      void wb.pasteFromClipboard();
    }
  };

  const writeDualMimeClipboard = (
    ev: ClipboardEvent,
    selection: SemanticSelection,
  ): boolean => {
    const clipboardData = ev.clipboardData;
    if (clipboardData === null || clipboardData === undefined) return false;
    const payload = buildClipboardPayload(
      wb.store.peek().reader,
      selection,
      wb.viewState,
    );
    if (payload === null) return false;
    const plainText = payload.tsv ?? payload.jsonText;
    clipboardData.setData('text/plain', plainText);
    clipboardData.setData(
      TYPETREE_CLIPBOARD_MIME,
      serializeClipboardPayload(payload),
    );
    return true;
  };

  const onDocCopy = (ev: ClipboardEvent): void => {
    if (
      disposed ||
      doc.activeElement !== canvasHost ||
      inlineEditor.isOpen ||
      !wb.hasOpenDocument.peek()
    ) {
      return;
    }
    const selection = wb.store.peek().selection.peek();
    if (selection === null) return;
    ev.preventDefault();
    if (writeDualMimeClipboard(ev, selection)) {
      const isEn = wb.locale.peek().toLowerCase().startsWith('en');
      wb.ui.notify(isEn ? 'Copied selection' : '已复制选区', { hue: 'cyan' });
    } else {
      wb.copySelection();
    }
  };

  const onDocCut = (ev: ClipboardEvent): void => {
    if (
      disposed ||
      doc.activeElement !== canvasHost ||
      inlineEditor.isOpen ||
      !wb.hasOpenDocument.peek()
    ) {
      return;
    }
    const selection = wb.store.peek().selection.peek();
    if (selection === null) return;
    ev.preventDefault();
    if (writeDualMimeClipboard(ev, selection)) {
      const store = wb.store.peek();
      const tx = buildDeleteSelectionTransaction(store, selection);
      if (tx !== null) store.dispatch(tx);
      const isEn = wb.locale.peek().toLowerCase().startsWith('en');
      wb.ui.notify(isEn ? 'Cut selection' : '已剪切选区', { hue: 'cyan' });
    } else {
      wb.cutSelection();
    }
  };

  doc.addEventListener('paste', onDocPaste);
  doc.addEventListener('copy', onDocCopy);
  doc.addEventListener('cut', onDocCut);

  // -------------------------------------------------------------------------
  // Commercial Keyboard Shortcuts wired to FocusStack (CanvasNav Layer)
  // -------------------------------------------------------------------------
  const unfoldAncestors = (reader: DocReader, nodeId: NodeId): void => {
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return;
    let current = reader.parent(nodeId);
    let guard = 0;
    while (current !== NONE_ID && guard++ < 100_000) {
      if (wb.viewState.isCollapsed(current)) {
        wb.viewState.setCollapsed(current, false);
      }
      if (current === reader.rootId) break;
      const next = reader.parent(current);
      if (next === NONE_ID || next === current) break;
      current = next;
    }
  };

  const ensureSelectionVisibleWithSticky = (
    selection: SemanticSelection | null,
    padPx = 24,
  ): void => {
    if (selection === null || !wb.hasOpenDocument.peek()) return;
    const store = wb.store.peek();
    const reader = store.reader;
    if (selection.type === 'cells') {
      const rect = arena.getCellRect(
        selection.containerId,
        selection.focus.rowId,
        selection.focus.colKey,
      );
      if (rect !== undefined) {
        ensureRectVisibleWithSticky(rect, padPx, selection.containerId);
      } else {
        const fallback = resolveNodeRect(selection.focus.rowId);
        if (fallback !== undefined) {
          ensureRectVisibleWithSticky(
            fallback,
            padPx,
            selection.containerId,
          );
        }
      }
      return;
    }
    if (selection.type === 'slot') {
      const cursor = computeCursorVisual(selection, arena, reader, true);
      let rect: Rect | undefined;
      if (cursor !== null) {
        rect =
          cursor.orientation === 'vertical'
            ? {
                x: cursor.x - 1,
                y: cursor.y,
                width: 2,
                height: Math.max(1, cursor.length),
              }
            : {
                x: cursor.x,
                y: cursor.y - 1,
                width: Math.max(1, cursor.length),
                height: 2,
              };
      }
      rect ??= resolveNodeRect(selection.parentId);
      if (rect !== undefined) {
        ensureRectVisibleWithSticky(rect, padPx);
      }
      return;
    }
    const focusId =
      selection.type === 'nodes' ? selection.focusId : selection.nodeId;
    const rect = resolveNodeRect(focusId);
    if (rect !== undefined) {
      ensureRectVisibleWithSticky(rect, padPx);
    }
  };

  const revealRestoredSelection = (padPx = 24): void => {
    const store = wb.store.peek();
    const reader = store.reader;
    const restored = store.selection.peek();
    let targetId: NodeId | null = null;
    if (restored !== null) {
      if (restored.type === 'nodes') targetId = restored.focusId;
      else if (restored.type === 'cells') {
        targetId = restored.focus.cellNodeId ?? restored.focus.rowId;
      } else if (restored.type === 'text') targetId = restored.nodeId;
      else if (restored.type === 'slot') targetId = restored.parentId;
    }
    if (targetId !== null && reader.exists(targetId)) {
      unfoldAncestors(reader, targetId);
    }
    layoutDirty = true;
    clock.flushNow();
    ensureSelectionVisibleWithSticky(restored, padPx);
    clock.markDirty();
  };

  const looksLikeContainerNode = (
    reader: DocReader,
    nodeId: NodeId,
  ): boolean =>
    nodeId !== NONE_ID &&
    reader.exists(nodeId) &&
    (isJsonObject(reader, nodeId) || isJsonArray(reader, nodeId));

  const isRenderedDataTable = (nodeId: NodeId): boolean =>
    arena.getTableRegion(nodeId) !== undefined;

  const popCanvasFocus = wb.focusStack.push({
    id: 'json-workbench:canvas-nav',
    layer: FocusLayer.CanvasNav,
    onKey: (ev: FocusKeyEvent): boolean => {
      const activeEl = doc.activeElement;
      const mod = ev.ctrlKey || ev.metaKey;
      const key = ev.key;
      const lowerKey = key.toLowerCase();

      if (
        ev.shiftKey &&
        ev.altKey &&
        !mod &&
        lowerKey === 'f' &&
        wb.hasOpenDocument.peek()
      ) {
        wb.formatDocument();
        return true;
      }

      // Strict focus gate for all canvas-local keys
      if (
        activeEl !== canvasHost ||
        inlineEditor.isOpen ||
        !wb.hasOpenDocument.peek()
      ) {
        return false;
      }

      const store = wb.store.peek();
      const sel = store.selection.peek();

      // Priority Escape unwind stack
      if (key === 'Escape') {
        if (pointer.cancelActiveDrag()) return true;
        if (popover.extraPopoverHandle !== null) {
          closeExtraPopover();
          return true;
        }
        if (popover.hoverCardHandle !== null) {
          closeHoverCard();
          return true;
        }
        if (wb.searchOpen.peek()) {
          wb.closeSearch();
          return true;
        }
        if (sel?.type === 'slot') {
          wb.selectNode(sel.parentId);
          return true;
        }
        if (sel?.type === 'nodes' && sel.nodeIds.length > 1) {
          wb.selectNode(sel.focusId);
          return true;
        }
        if (
          sel?.type === 'cells' &&
          (sel.anchor.rowId !== sel.focus.rowId ||
            sel.anchor.colKey !== sel.focus.colKey)
        ) {
          const coord = {
            rowId: sel.focus.rowId,
            colKey: sel.focus.colKey,
            ...(sel.focus.cellNodeId !== undefined
              ? { cellNodeId: sel.focus.cellNodeId }
              : {}),
          };
          wb.setSelection({
            type: 'cells',
            containerId: sel.containerId,
            anchor: coord,
            focus: coord,
          });
          return true;
        }
        if (wb.drillStack.canPop) {
          wb.exitDrill();
          return true;
        }
        if (sel !== null) {
          wb.setSelection(null);
          return true;
        }
      }

      if (mod && lowerKey === 'z') {
        if (ev.shiftKey) store.history.redo();
        else store.history.undo();
        layoutDirty = true;
        clock.flushNow();
        revealRestoredSelection(24);
        return true;
      }
      if (mod && lowerKey === 'y') {
        store.history.redo();
        layoutDirty = true;
        clock.flushNow();
        revealRestoredSelection(24);
        return true;
      }
      if (
        mod &&
        !ev.altKey &&
        ev.shiftKey &&
        (key === '/' || key === '?')
      ) {
        let targetId: NodeId | null = null;
        if (sel?.type === 'nodes') targetId = sel.focusId;
        else if (sel?.type === 'cells') {
          targetId =
            resolveCellNodeId(
              sel.containerId,
              sel.focus.rowId,
              sel.focus.colKey,
              sel.focus.cellNodeId,
            ) ?? sel.focus.rowId;
        } else if (sel?.type === 'text') targetId = sel.nodeId;
        else if (sel?.type === 'slot') targetId = sel.parentId;
        if (
          targetId !== null &&
          targetId !== NONE_ID &&
          store.reader.exists(targetId)
        ) {
          openCommentEditor(targetId, 'trailing');
        }
        return true;
      }
      if (mod && !ev.altKey && !ev.shiftKey && key === '/') {
        let targetId: NodeId | null = null;
        if (sel?.type === 'nodes') targetId = sel.focusId;
        else if (sel?.type === 'cells') {
          targetId =
            resolveCellNodeId(
              sel.containerId,
              sel.focus.rowId,
              sel.focus.colKey,
              sel.focus.cellNodeId,
            ) ?? sel.focus.rowId;
        } else if (sel?.type === 'text') targetId = sel.nodeId;
        else if (sel?.type === 'slot') targetId = sel.parentId;
        if (
          targetId !== null &&
          targetId !== NONE_ID &&
          store.reader.exists(targetId)
        ) {
          const targets = resolveJsonCommentTargets(store.reader, targetId);
          const leadingRaw =
            targets.leadingTargetId !== NONE_ID &&
            targets.leadingTargetId !== undefined &&
            store.reader.exists(targets.leadingTargetId)
              ? store.reader.triviaOf(targets.leadingTargetId)?.leading
              : undefined;
          const trailingRaw =
            targets.trailingTargetId !== NONE_ID &&
            targets.trailingTargetId !== undefined &&
            store.reader.exists(targets.trailingTargetId)
              ? store.reader.triviaOf(targets.trailingTargetId)?.trailing
              : undefined;
          const slot: TriviaSlot =
            trailingRaw !== undefined &&
            trailingRaw.trim().length > 0 &&
            (leadingRaw === undefined || leadingRaw.trim().length === 0)
              ? 'trailing'
              : 'leading';
          openCommentEditor(targetId, slot);
        }
        return true;
      }
      if (mod && lowerKey === 'a') {
        const next = selectAllProgressive(store.reader, sel, {
          viewState: wb.viewState,
        });
        if (next !== null) {
          wb.setSelection(next);
          ensureSelectionVisibleWithSticky(next, 24);
          clock.markDirty();
        }
        return true;
      }
      if (mod && !ev.shiftKey && lowerKey === 'd') {
        const tx = buildDuplicateSelectionTransaction(store, sel);
        if (tx !== null) store.dispatch(tx);
        return true;
      }
      if (mod && ev.shiftKey && !ev.altKey && lowerKey === 'c') {
        const focusedId =
          sel !== null ? focusedNodeIdForSelection(sel) : null;
        if (focusedId !== null && store.reader.exists(focusedId)) {
          const path = computeJsonPath(store.reader, focusedId);
          try {
            const pending =
              typeof navigator !== 'undefined'
                ? navigator.clipboard?.writeText(path)
                : undefined;
            if (pending !== undefined && typeof pending.catch === 'function') {
              void pending.catch(() => {});
            }
          } catch {
            // Ignore clipboard failures.
          }
          const isEn = wb.locale.peek().toLowerCase().startsWith('en');
          wb.ui.notify(
            isEn ? `Copied ${path}` : `已复制 ${path}`,
            { hue: 'cyan' },
          );
        }
        return true;
      }
      if (mod && ev.altKey && !ev.shiftKey && lowerKey === 'c') {
        const focusedId =
          sel !== null ? focusedNodeIdForSelection(sel) : null;
        if (focusedId !== null && store.reader.exists(focusedId)) {
          const pointer = computeJsonPointer(store.reader, focusedId);
          try {
            const pending =
              typeof navigator !== 'undefined'
                ? navigator.clipboard?.writeText(pointer)
                : undefined;
            if (pending !== undefined && typeof pending.catch === 'function') {
              void pending.catch(() => {});
            }
          } catch {
            // Ignore clipboard failures.
          }
          const isEn = wb.locale.peek().toLowerCase().startsWith('en');
          wb.ui.notify(
            isEn ? `Copied ${pointer}` : `已复制 ${pointer}`,
            { hue: 'cyan' },
          );
        }
        return true;
      }
      // Let native clipboard events fire for copy/cut/paste.
      if (mod && !ev.shiftKey && !ev.altKey) {
        if (lowerKey === 'c' || lowerKey === 'x' || lowerKey === 'v') {
          return false;
        }
      }

      // Space activates armed widget or toggles a selected non-key boolean
      if (key === ' ' && !mod && !ev.altKey && !ev.shiftKey && sel !== null) {
        const focusedId = focusedNodeIdForSelection(sel);
        if (focusedId !== null && domSlots.activateWidget(focusedId)) {
          return true;
        }
        if (toggleBooleanForSelection(store, sel)) return true;
      }

      // Enter / F2 opens inline editor for selected node or table cell
      if ((key === 'Enter' || key === 'F2') && !mod && sel !== null) {
        const forceMultiline =
          key === 'Enter' && ev.shiftKey && !mod && !ev.altKey;
        const editorOptions = forceMultiline
          ? { forceMultiline: true }
          : undefined;
        if (!forceMultiline) {
          const focusedId = focusedNodeIdForSelection(sel);
          if (focusedId !== null && domSlots.activateWidget(focusedId)) {
            return true;
          }
        }
        if (sel.type === 'nodes') {
          const reader = store.reader;
          const focusId = sel.focusId;
          if (looksLikeContainerNode(reader, focusId)) {
            if (reader.childCount(focusId) === 0) {
              const next: SemanticSelection = {
                type: 'slot',
                parentId: focusId,
                index: 0,
              };
              wb.setSelection(next);
              ensureSelectionVisibleWithSticky(next, 24);
              clock.markDirty();
              return true;
            }
            const region = arena.getTableRegion(focusId);
            if (region !== undefined && region.rows.length > 0) {
              const firstRow = region.rows[0];
              const firstCol = region.columns.find(
                (col) => col.isExtra !== true && col.key !== '_extra',
              );
              if (firstRow !== undefined && firstCol !== undefined) {
                const cellNodeId = region.meta.getCellNodeId?.(
                  firstRow,
                  firstCol.key,
                );
                const coord = {
                  rowId: firstRow,
                  colKey: firstCol.key,
                  ...(cellNodeId !== undefined ? { cellNodeId } : {}),
                };
                const next: SemanticSelection = {
                  type: 'cells',
                  containerId: focusId,
                  anchor: coord,
                  focus: coord,
                };
                wb.setSelection(next);
                ensureSelectionVisibleWithSticky(next, 24);
                clock.markDirty();
                return true;
              }
            }
            if (wb.viewState.isCollapsed(focusId)) {
              wb.viewState.setCollapsed(focusId, false);
              layoutDirty = true;
              clock.markDirty();
              return true;
            }
            const firstChild = reader.firstChild(focusId);
            if (firstChild !== NONE_ID && reader.exists(firstChild)) {
              const next: SemanticSelection = {
                type: 'nodes',
                anchorId: firstChild,
                focusId: firstChild,
                nodeIds: [firstChild],
              };
              wb.setSelection(next);
              ensureSelectionVisibleWithSticky(next, 24);
              clock.markDirty();
            }
            return true;
          }
          openEditorForNode(sel.focusId, undefined, undefined, editorOptions);
          return true;
        }
        if (sel.type === 'cells') {
          const rect = arena.getCellRect(
            sel.containerId,
            sel.focus.rowId,
            sel.focus.colKey,
          );
          if (
            sel.focus.colKey === '_extra' &&
            rect !== undefined
          ) {
            const hostRect = canvasHost.getBoundingClientRect();
            const cam = clock.getRenderCamera();
            const zoom = Math.max(0.25, cam.zoom > 0 ? cam.zoom : 1);
            const clientX =
              hostRect.left + (rect.x + rect.width - cam.x) * zoom;
            const clientY =
              hostRect.top + (rect.y + rect.height - cam.y) * zoom;
            openExtraPropertiesPopover(
              sel.containerId,
              sel.focus.rowId,
              clientX,
              clientY,
            );
            return true;
          }
          const tableCellCtx: TableCellContext = {
            tableId: sel.containerId,
            rowId: sel.focus.rowId,
            colKey: sel.focus.colKey,
          };
          const cellNodeId = resolveCellNodeId(
            sel.containerId,
            sel.focus.rowId,
            sel.focus.colKey,
            sel.focus.cellNodeId,
          );
          if (cellNodeId !== null) {
            if (looksLikeContainerNode(store.reader, cellNodeId)) {
              wb.drillInto(
                cellNodeId,
                resolveDrillLabel(store.reader, cellNodeId),
              );
              return true;
            }
            openEditorForNode(
              cellNodeId,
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

      // Sibling reorder (`Alt+ArrowUp` / `Alt+ArrowDown`)
      if (
        ev.altKey &&
        !mod &&
        (key === 'ArrowUp' || key === 'ArrowDown')
      ) {
        const tx = buildMoveSiblingTransaction(
          store,
          sel,
          key === 'ArrowUp' ? 'up' : 'down',
          wb.viewState,
        );
        if (tx !== null) {
          store.dispatch(tx);
          layoutDirty = true;
          clock.flushNow();
          ensureSelectionVisibleWithSticky(
            wb.store.peek().selection.peek(),
            24,
          );
          clock.markDirty();
        }
        return true;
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

      // 2D Navigation (Fold-aware, paged, Arrow keys + WASD when no modifiers)
      const dirMap: Readonly<
        Record<
          string,
          'up' | 'down' | 'left' | 'right' | 'home' | 'end' | 'pageUp' | 'pageDown'
        >
      > = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
        Home: 'home',
        End: 'end',
        PageUp: 'pageUp',
        PageDown: 'pageDown',
      };
      let navDir = dirMap[key];
      if (navDir === undefined && !mod && !ev.altKey && !ev.shiftKey) {
        if (key === 'w') navDir = 'up';
        else if (key === 's') navDir = 'down';
        else if (key === 'a') navDir = 'left';
        else if (key === 'd') navDir = 'right';
      }
      if (navDir !== undefined) {
        const renderCam = clock.getRenderCamera();
        const viewportWorldH =
          renderCam.viewportHeight / Math.max(0.25, renderCam.zoom);
        const pageStep = Math.max(
          1,
          Math.floor(
            (viewportWorldH - lastStickyState.blockTopInset) /
              Math.max(14, measurer.lineHeight),
          ),
        );
        const navOpts = {
          extend: ev.shiftKey,
          edgeSlot: mod,
          pageSize: pageStep,
          viewState: wb.viewState,
          isCollapsed: (nodeId: NodeId) => wb.viewState.isCollapsed(nodeId),
          isDataTable: (nodeId: NodeId) => isRenderedDataTable(nodeId),
          columnsOf: (seqId: NodeId) =>
            arena.getBox(seqId)?.columns ??
            wb.viewState.getMatrixColumns(seqId) ??
            1,
          columnsOfTable: (tableId: NodeId) => {
            const region = arena.getTableRegion(tableId);
            if (region === undefined) return [];
            return region.columns
              .filter((col) => col.isExtra !== true && col.key !== '_extra')
              .map((col) => col.key);
          },
        };
        const result =
          ev.shiftKey || mod
            ? { selection: navigateSelection(store.reader, sel, navDir, navOpts) }
            : navigateWithFoldAction(store.reader, sel, navDir, navOpts);
        if (result.foldNodeId !== undefined) {
          wb.viewState.setCollapsed(result.foldNodeId, true);
          layoutDirty = true;
          clock.markDirty();
          return true;
        }
        if (result.unfoldNodeId !== undefined) {
          wb.viewState.setCollapsed(result.unfoldNodeId, false);
          layoutDirty = true;
          clock.markDirty();
          return true;
        }
        if (result.selection !== null) {
          wb.setSelection(result.selection);
          ensureSelectionVisibleWithSticky(result.selection, 24);
          clock.markDirty();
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
            const cam = clock.getRenderCamera();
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

      // Insert / Shift+Insert quick insert
      if (key === 'Insert' && !mod && !ev.altKey) {
        const tx = buildQuickInsertTransaction(
          store,
          sel,
          'string',
          ev.shiftKey ? { before: true } : undefined,
        );
        if (tx !== null) store.dispatch(tx);
        return true;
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

      // Extract (`e` / `)`)
      if ((key === 'e' || key === ')') && !mod && !ev.altKey) {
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
  // Split / Raw Source Pane powered by lazy-loaded Monaco Editor
  // -------------------------------------------------------------------------
  const resolveEditorLanguage = (): SourceEditorLanguage => {
    const label = wb.formatLabel.peek().toUpperCase();
    const codecs = wb.facets.queryGlobal(CodecFacet);
    const activeCodecId = wb.kernelCtx
      .getService(WorkbenchServiceKey)
      ?.activeCodecId.peek();
    const activeCodec =
      (activeCodecId !== undefined
        ? codecs.find((codec) => codec.id === activeCodecId)
        : undefined) ??
      codecs.find(
        (codec) => (codec.badgeLabel ?? '').toUpperCase() === label,
      ) ??
      (label === 'JSON' || label === 'JSONC'
        ? codecs.find((codec) => codec.editorLanguage === 'json')
        : undefined) ??
      codecs.find(
        (codec) => (codec.editorLanguage ?? '').toUpperCase() === label,
      );
    const editorLanguage =
      activeCodec?.resolveFileInfo?.(wb.fileName.peek())?.editorLanguage ??
      activeCodec?.editorLanguage;
    return normalizeSourceEditorLanguage(editorLanguage, label);
  };
  const applyEditorLanguage = (
    rawEditor: MonacoSourcePane,
    resolvedLanguage: SourceEditorLanguage,
  ): void => {
    if (resolvedLanguage === 'jsonc') {
      rawEditor.language = 'jsonc';
    } else if (resolvedLanguage === 'plain') {
      rawEditor.language = 'plain';
    } else {
      rawEditor.language = resolvedLanguage;
    }
  };
  const rawPaneController = createRawPaneController({
    doc,
    wb,
    container,
    rawPane,
    splitSash,
    initialPalette: initialEffectivePalette,
    isDisposed: () => disposed,
    createSourcePane: createMonacoSourcePane,
    unsyncedDotClassName: 'tt-json-raw-unsynced-dot',
    unsyncedDotRadius: 'var(--tt-radius-dot, 9999px)',
    setRawDraft: (text) => {
      wb.setRawDraft(text);
    },
    getRawDraftText: () => wb.rawDraftText(),
    getRawDraftDirty: () => wb.rawDraftDirty(),
    resolveEditorLanguage,
    applyEditorLanguage,
    setSplitPaneRatio: (ratio) => {
      wb.setSplitPaneRatio(ratio);
    },
  });
  const rawEditor = rawPaneController.rawEditor;

  // -------------------------------------------------------------------------
  // P0 Decoupled Reactivity: 3 strictly separate effects
  // -------------------------------------------------------------------------
  const cameraByTab = new Map<
    string,
    { readonly x: number; readonly y: number; readonly zoom: number }
  >();
  let lastViewportTabId = wb.activeTabId.peek();
  const unsubTabClosed = wb.onTabClosed((tabId) => {
    cameraByTab.delete(tabId);
    rawEditor.disposeTab(tabId);
  });
  let lastProjectedMode: ReturnType<JsonWorkbenchState['viewMode']> =
    wb.viewMode.peek();

  const stopLayoutEffect = runEffect(() => {
    const currentTabId = wb.activeTabId();
    const hasOpen = wb.hasOpenDocument();
    wb.store();
    wb.rev();
    wb.viewStateVersion();
    wb.activeSchema();
    wb.viewMode();
    wb.diagnosticMap();
    wb.drillRootId();
    const settingsNow = wb.settings();
    if (settingsNow.showComments !== appliedShowComments) {
      appliedShowComments = settingsNow.showComments;
      layoutDirty = true;
      clock.markDirty();
    }
    if (settingsNow.stringWordWrap !== appliedStringWordWrap) {
      appliedStringWordWrap = settingsNow.stringWordWrap;
      rawPaneController.syncWordWrap(settingsNow.stringWordWrap);
      layoutDirty = true;
      clock.markDirty();
    }
    if (settingsNow.bodyMaxWidthPx !== appliedBodyMaxWidthPx) {
      appliedBodyMaxWidthPx = settingsNow.bodyMaxWidthPx;
      layoutDirty = true;
      clock.markDirty();
    }
    let pendingTabCam:
      | { readonly x: number; readonly y: number; readonly zoom: number }
      | null = null;
    const tabSwitched = currentTabId !== lastViewportTabId;
    if (tabSwitched) {
      cancelInlineEditorProgrammatic();
      closeExtraPopover();
      closeHoverCard();
      if (lastViewportTabId.length > 0) {
        const prevCam = clock.getCamera();
        cameraByTab.set(lastViewportTabId, {
          x: prevCam.x,
          y: prevCam.y,
          zoom: prevCam.zoom,
        });
      }
      lastViewportTabId = currentTabId;
      pendingTabCam = cameraByTab.get(currentTabId) ?? { x: 0, y: 0, zoom: 1 };
    }
    const prevMode = lastProjectedMode;
    const mode = wb.viewMode.peek();
    if (mode === 'table') {
      wb.activeTableId();
    }
    if (!hasOpen) {
      cancelInlineEditorProgrammatic();
      closeExtraPopover();
      closeHoverCard();
      lastProjectedMode = mode;
      canvasHost.style.display = 'none';
      rawPane.style.display = 'none';
      splitSash.style.display = 'none';
      syncCanvasPaneRightInset();
      syncTopOverlayInset();
      return;
    }
    if (mode === 'raw') {
      cancelInlineEditorProgrammatic();
      closeExtraPopover();
      closeHoverCard();
    }
    canvasHost.style.display = mode === 'raw' ? 'none' : 'block';
    rawPane.style.display =
      mode === 'raw' || mode === 'split' ? 'flex' : 'none';
    splitSash.style.display = mode === 'split' ? 'block' : 'none';
    rawPane.style.borderLeft =
      mode === 'raw' ? 'none' : '1px solid var(--tt-border)';
    layoutDirty = true;
    syncCanvasPaneRightInset();
    syncTopOverlayInset();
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
    if (tabSwitched) {
      lastProjectedMode = mode;
    } else if (mode !== lastProjectedMode) {
      lastProjectedMode = mode;
      const activeStore = wb.store.peek();
      const currentSel = activeStore.selection.peek();
      if (currentSel !== null) {
        const projected = projectSelectionForViewMode(
          activeStore.reader,
          wb.viewState,
          currentSel,
          mode,
        );
        if (projected !== null && !selectionEquals(currentSel, projected)) {
          wb.setSelection(projected);
        }
        const nextSelection = wb.store.peek().selection.peek();
        if (mode !== 'raw') {
          layoutDirty = true;
          clock.flushNow();
          ensureSelectionVisibleWithSticky(nextSelection ?? projected, 24);
          clock.markDirty();
        }
      }
    }
    if (mode === 'table' && (prevMode !== 'table' || tabSwitched)) {
      applyTableModeTopInset();
      scheduleTableModeTopInsetRecheck();
    }
  });

  const stopSplitRatioEffect = runEffect(() => {
    const mode = wb.viewMode();
    const splitRatio = wb.splitPaneRatio();
    rawPane.style.flex =
      mode === 'raw'
        ? '1 1 100%'
        : `0 0 ${(splitRatio * 100).toFixed(2)}%`;
    syncCanvasPaneRightInset();
    syncTopOverlayInset();
    syncViewportBodyWidth();
    if (mode !== 'raw') {
      const width = canvasHost.clientWidth || 0;
      const height = canvasHost.clientHeight || 0;
      if (width > 0 && height > 0) {
        renderer.resize(width, height, getDevicePixelRatio());
      }
    }
    rawEditor.layout();
    clock.markDirty();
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
    const settings = wb.settings();
    const nextFontSizePx = settings.fontSizePx;
    const nextDensity = settings.density;
    const effective = createEffectiveViewportPalette(
      basePalette,
      nextFontSizePx,
      nextDensity,
    );
    renderer.setPalette(effective);
    inlineEditor.setPalette(effective);
    rawPaneController.syncThemeAndTypography(
      effective.mode,
      effective.fontSizePx,
      effective.lineHeightPx,
      effective.fontMono,
    );
    if (
      nextFontSizePx !== appliedFontSizePx ||
      nextDensity !== appliedDensity
    ) {
      appliedFontSizePx = nextFontSizePx;
      appliedDensity = nextDensity;
      createMeasurerFromSettings();
      resetFontCache();
      layoutDirty = true;
      clock.markDirty();
    }
    if (wb.viewMode.peek() !== 'raw') {
      clock.markDirty();
    }
  });

  // Font reload cache invalidation (keeps JetBrains Mono metrics pixel-exact)
  const refreshFonts = (): void => {
    if (disposed) return;
    resetFontCache();
    layoutDirty = true;
    clock.markDirty();
    rawPaneController.remeasureFonts();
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
    stopFacetRenderEffect();
    stopLayoutEffect();
    stopSplitRatioEffect();
    stopOverlayEffect();
    stopPaletteSyncEffect();
    topOverlayResizeObserver?.disconnect();
    topOverlayResizeObserver = null;
    observedTopOverlayEl = null;
    syncTopOverlayInsetRef = null;
    doc.defaultView?.removeEventListener('resize', onViewportWindowResize);
    viewportStage?.style.setProperty('--tt-canvas-pane-right-inset', '0px');
    popover.dispose();
    unsubMetrics();
    unregViewportActions();
    unregCommentEditorOpener();
    unsubTabClosed();
    scrollbars.dispose();
    canvasHost.removeEventListener('focusin', onCanvasFocusChange);
    canvasHost.removeEventListener('focusout', onCanvasFocusChange);
    doc.removeEventListener('paste', onDocPaste);
    doc.removeEventListener('copy', onDocCopy);
    doc.removeEventListener('cut', onDocCut);
    rawPaneController.dispose();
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
