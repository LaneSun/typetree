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
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  FloatingInlineEditor,
  HybridRenderer,
  LayoutArena,
  PointerController,
  TextMeasurer,
  ViewportLayoutController,
  compileSceneIR,
  computeCursorVisual,
  computeRangeVisual,
  paintOverlayCursor,
  paintOverlayRange,
  paintSearchHighlights,
  type FrameCamera,
  type HandleKind,
  type HitTarget,
  type OverlayRangeVisual,
  type OverlayState,
  type Rect,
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
  inferTableColumnsFromSchema,
  isJsonArray,
  isJsonError,
  isValidJsonNumber,
  navigateSelection,
  projectRawOffsetToSelection,
  projectSelectionToRawRange,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  resolveSchemaAtNode,
  selectAllSiblings,
  selectWidgetForSchemaType,
  type JsonQuickInsertKind,
} from '@typetree/plugin-json';
import type { JsonWorkbenchState } from './json-workbench-state.js';

const WIDGET_STYLE_TAG_ID = 'tt-json-widgets-style';

function ensureWidgetStyleSheet(doc: Document): void {
  if (doc.getElementById(WIDGET_STYLE_TAG_ID) !== null) return;
  const style = doc.createElement('style');
  style.id = WIDGET_STYLE_TAG_ID;
  style.textContent = JSON_WIDGET_STYLE_CSS;
  doc.head.appendChild(style);
}

function createCanvasTextMeasurer(doc: Document): {
  readonly measurer: TextMeasurer;
  readonly resetFontCache: () => void;
} {
  const measureCanvas = doc.createElement('canvas');
  const ctx = measureCanvas.getContext('2d');
  if (ctx === null) {
    const measurer = new TextMeasurer({
      fontSize: DEFAULT_FONT_SIZE,
      lineHeight: DEFAULT_LINE_HEIGHT,
    });
    return { measurer, resetFontCache: () => measurer.clearCache() };
  }
  let lastFont = '';
  const measurer = new TextMeasurer({
    fontSize: DEFAULT_FONT_SIZE,
    lineHeight: DEFAULT_LINE_HEIGHT,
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
      ctx.font = '12px sans-serif';
      measurer.clearCache();
    },
  };
}

function findFirstTabularNode(reader: DocReader, rootId: NodeId): NodeId | null {
  if (rootId === NONE_ID || !reader.exists(rootId)) return null;
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (detectTabularKind(reader, id) !== null) return id;
    const kids = childIdsOf(reader, id);
    for (let i = kids.length - 1; i >= 0; i--) {
      stack.push(kids[i]!);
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
  canvasHost.style.outline = 'none';
  container.appendChild(canvasHost);

  const rawPane = doc.createElement('div');
  rawPane.className = 'tt-json-raw-pane tt-scrollbar';
  rawPane.style.position = 'relative';
  rawPane.style.flex = '0 0 42%';
  rawPane.style.minWidth = '280px';
  rawPane.style.height = '100%';
  rawPane.style.overflow = 'auto';
  rawPane.style.display = 'none';
  rawPane.style.borderLeft = '1px solid var(--tt-border)';
  rawPane.style.background = 'var(--tt-bg-sunken)';
  rawPane.style.color = 'var(--tt-fg)';
  rawPane.style.fontFamily = 'var(--tt-font-mono)';
  rawPane.style.fontSize = 'var(--tt-font-size)';
  rawPane.style.lineHeight = 'var(--tt-line-height)';
  container.appendChild(rawPane);

  const { measurer, resetFontCache } = createCanvasTextMeasurer(doc);
  const arena = new LayoutArena(measurer);

  const domSlots = createJsonAtomicWidgetSlots({
    onCommitScalar: (nodeId, nextValue) => {
      wb.commitWidgetScalar(nodeId, nextValue);
    },
    onOpenMultiline: (nodeId) => {
      openEditorForNode(nodeId);
    },
    onOpenUrl: (url) => {
      wb.ui.notify(`URL → ${url}`, { hue: 'cyan' });
    },
    getEvaluatedType: (reader, nodeId) => {
      const schema = wb.activeSchema.peek();
      return schema !== null ? resolveSchemaAtNode(reader, schema, nodeId) : null;
    },
  });

  const columnPreviews = new Map<NodeId, number>();
  let hoveredHandle: HandleKind | null = null;
  let activeHandle: HandleKind | null = null;
  let scalerBadge: string | undefined;
  let lastRangeVisual: OverlayRangeVisual | null = null;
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

  const ensureLayout = (): void => {
    if (!layoutDirty) return;
    layoutDirty = false;
    const store = wb.store.peek();
    const reader = store.reader;
    const schema = wb.activeSchema.peek();
    const diagMap = wb.diagnosticMap.peek();
    const rootId = resolveActiveRootId(reader);

    // Build describer with live viewState + schema widgets + schema columns + diagnostics
    const describer = createJsonNodeDescriber({
      viewState: {
        ...wb.viewState,
        getMatrixColumns: (id) =>
          columnPreviews.get(id) ?? wb.viewState.getMatrixColumns(id),
      },
      diagnosticsByNode: diagMap,
      widgetResolver: (r, nid) => {
        if (schema === null) return undefined;
        const evaluated = resolveSchemaAtNode(r, schema, nid);
        if (evaluated === null) return undefined;
        const slot = selectWidgetForSchemaType(evaluated, r, nid);
        // Keep regular multiline strings rendered with TypeTree's paired-quote blocks
        // unless schema explicitly specifies widget: 'multiline'
        if (
          slot === JSON_WIDGET_MULTILINE &&
          evaluated.uiHint?.widget !== 'multiline'
        ) {
          return undefined;
        }
        return slot;
      },
      schemaColumnsResolver: (r, nid) =>
        schema !== null ? inferTableColumnsFromSchema(schema, r, nid) : undefined,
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
      const palette = wb.theme.palette.peek();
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

      // Compute search & JSONPath highlight rectangles (including DataTable rows & cells!)
      const searchHighlights: Rect[] = [];
      let activeSearchHighlight: Rect | null = null;
      if (wb.searchOpen.peek()) {
        const matches = wb.searchMatches.peek();
        const activeMatchIdx = wb.searchActiveIndex.peek();
        const resolveHighlightRect = (nid: NodeId): Rect | undefined => {
          const direct = arena.getBox(nid);
          if (direct !== undefined) return direct.rect;
          for (const tbl of arena.tableRegions()) {
            const rowIdx = tbl.rows.indexOf(nid);
            if (rowIdx >= 0) {
              const ry = tbl.rowY[rowIdx];
              if (ry !== undefined) {
                return {
                  x: tbl.rect.x,
                  y: ry,
                  width: tbl.rect.width,
                  height: tbl.rowHeight,
                };
              }
            }
            for (const cell of tbl.cells) {
              if (cell.cellNodeId === nid) return cell.rect;
            }
          }
          return undefined;
        };
        for (let i = 0; i < matches.length; i++) {
          const rect = resolveHighlightRect(matches[i]!.nodeId);
          if (rect === undefined) continue;
          searchHighlights.push(rect);
          if (i === activeMatchIdx) activeSearchHighlight = rect;
        }
      }

      const overlay: OverlayState = {
        range,
        cursor,
        hoveredHandle,
        activeHandle,
        searchHighlights,
        activeSearchHighlight,
      };

      return { packet, overlay, palette, reader };
    },
    onCameraChange: (camera: FrameCamera) => {
      if (inlineEditor.isOpen && inlineEditor.activeNodeId !== null) {
        const box = arena.getBox(inlineEditor.activeNodeId);
        if (box !== undefined) {
          inlineEditor.reposition(box.rect, camera, box.descriptor.decor);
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

  function openEditorForNode(nodeId: NodeId, overrideRect?: Rect): void {
    const store = wb.store.peek();
    const reader = store.reader;
    if (!reader.exists(nodeId)) return;

    if (isJsonError(reader, nodeId)) {
      wb.openRepairErrorModal(nodeId);
      return;
    }
    if (reader.kind(nodeId) !== NodeKind.Scalar) return;

    const box = arena.getBox(nodeId);
    const rect = overrideRect ?? box?.rect;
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
    const multiline =
      !isKey && subKind === ScalarSubKind.String && initialText.includes('\n');
    const hue = box?.descriptor.hue ?? (isKey ? 'cyan' : 'neutral');

    inlineEditor.open(
      {
        nodeId,
        rect,
        initialText,
        multiline,
        mono: true,
        hue,
        align:
          subKind === ScalarSubKind.Number || subKind === ScalarSubKind.BigInt
            ? 'right'
            : 'left',
        validate:
          !isKey &&
          (subKind === ScalarSubKind.Number || subKind === ScalarSubKind.BigInt)
            ? (nextText: string): string | null =>
                isValidJsonNumber(nextText.trim())
                  ? null
                  : 'Invalid JSON number (RFC 8259)'
            : undefined,
        onCommit: (nextText: string) => {
          if (nextText === initialText) return;
          const err = wb.editScalar(nodeId, nextText);
          if (err !== null) wb.ui.notify(err, { hue: 'red' });
        },
      },
      {
        camera: clock.getCamera(),
        palette: wb.theme.palette.peek(),
        decor: box?.descriptor.decor,
        selectAll: true,
      },
    );
  }

  function openGhostCellEditor(
    rowId: NodeId,
    colKey: string,
    rect: Rect,
  ): void {
    inlineEditor.open(
      {
        nodeId: rowId,
        rect,
        initialText: '',
        multiline: false,
        mono: true,
        hue: 'amber',
        onCommit: (nextText: string) => {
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
        },
      },
      {
        camera: clock.getCamera(),
        palette: wb.theme.palette.peek(),
        selectAll: true,
      },
    );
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
          wb.openExtraPopoverMenu(target.tableId, target.rowId, clientX, clientY);
          return;
        }
        if (target.kind === 'table-header') {
          wb.selectNode(target.tableId);
          wb.ui.openContextMenu({
            x: clientX,
            y: clientY,
            items: wb.getNodeContextMenu(target.tableId, {
              tableId: target.tableId,
              colKey: target.colKey,
            }),
          });
          return;
        }
        if (target.kind === 'cell') {
          const nid = target.cellNodeId ?? target.rowId;
          wb.ui.openContextMenu({
            x: clientX,
            y: clientY,
            items: wb.getNodeContextMenu(nid, {
              tableId: target.tableId,
              rowId: target.rowId,
              colKey: target.colKey,
            }),
          });
          return;
        }
        if (target.kind === 'node') {
          wb.selectNode(target.nodeId);
          wb.ui.openContextMenu({
            x: clientX,
            y: clientY,
            items: wb.getNodeContextMenu(target.nodeId),
          });
        }
      },
      onDoubleClick: (target: HitTarget) => {
        if (target.kind === 'cell') {
          if (target.isGhost || target.cellNodeId === undefined) {
            openGhostCellEditor(target.rowId, target.colKey, target.rect);
          } else {
            openEditorForNode(target.cellNodeId, target.rect);
          }
          return;
        }
        if (target.kind === 'node') {
          const reader = wb.store.peek().reader;
          if (
            reader.exists(target.nodeId) &&
            reader.kind(target.nodeId) === NodeKind.Scalar &&
            (reader.flags(target.nodeId) & FLAG_IS_KEY) === 0
          ) {
            const sub = reader.subKind(target.nodeId);
            if (sub === ScalarSubKind.BoolTrue || sub === ScalarSubKind.BoolFalse) {
              const tx = buildToggleBooleanTransaction(wb.store.peek(), {
                type: 'nodes',
                anchorId: target.nodeId,
                focusId: target.nodeId,
                nodeIds: [target.nodeId],
              });
              if (tx !== null) wb.store.peek().dispatch(tx);
              return;
            }
          }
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
      onColumnScale: (nodeIds: readonly NodeId[], _deltaCols: number, previewCols: number) => {
        for (const id of nodeIds) columnPreviews.set(id, previewCols);
        layoutDirty = true;
        clock.markDirty();
      },
      onColumnScaleCommit: (nodeIds: readonly NodeId[], targetCols: number) => {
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
        wb.openExtraPopoverMenu(tableId, rowId, clientX, clientY);
      },
      onDrillDown: (nodeId: NodeId) => {
        wb.drillInto(nodeId, `Node #${nodeId}`);
      },
      onOverlayChange: (snap) => {
        hoveredHandle = snap.hoveredHandle;
        activeHandle = snap.activeHandle;
        scalerBadge = snap.scalerBadge;
        clock.markDirty();
      },
    },
  });

  // -------------------------------------------------------------------------
  // Full Keyboard Editing Algebra wired to FocusStack (CanvasNav Layer)
  // -------------------------------------------------------------------------
  const popCanvasFocus = wb.focusStack.push({
    id: 'json-workbench:canvas-nav',
    layer: FocusLayer.CanvasNav,
    onKey: (ev: FocusKeyEvent): boolean => {
      // Never intercept typing/editing when focus is inside an input, textarea, select, or Split Raw editor.
      if (rawEditMode) return false;
      const activeEl = doc.activeElement;
      if (activeEl !== null) {
        const tag = activeEl.tagName.toUpperCase();
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          (activeEl as HTMLElement).isContentEditable === true
        ) {
          return false;
        }
      }

      const store = wb.store.peek();
      const sel = store.selection.peek();
      const mod = ev.ctrlKey || ev.metaKey;
      const key = ev.key;

      // Global workbench shortcuts
      if (mod && key.toLowerCase() === 'k') {
        wb.openCommandPalette();
        return true;
      }
      if (mod && key.toLowerCase() === 'f') {
        wb.openSearch('text');
        return true;
      }
      if (mod && ev.shiftKey && key.toLowerCase() === 't') {
        wb.openJsTransformModal();
        return true;
      }
      if (mod && key.toLowerCase() === 's') {
        wb.savePatchedDocument();
        return true;
      }
      if (mod && key.toLowerCase() === 'z') {
        if (ev.shiftKey) store.history.redo();
        else store.history.undo();
        return true;
      }
      if (mod && key.toLowerCase() === 'y') {
        store.history.redo();
        return true;
      }
      if (mod && key.toLowerCase() === 'a') {
        const next = selectAllSiblings(store.reader, sel);
        if (next !== null) wb.setSelection(next);
        return true;
      }
      if (mod && key.toLowerCase() === 'd') {
        const tx = buildDuplicateSelectionTransaction(store, sel);
        if (tx !== null) store.dispatch(tx);
        return true;
      }
      if (mod && !ev.shiftKey && key.toLowerCase() === 'c') {
        return wb.copySelection();
      }
      if (mod && !ev.shiftKey && key.toLowerCase() === 'v') {
        return wb.pasteFromText('');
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
      const dirMap: Readonly<Record<string, 'up' | 'down' | 'left' | 'right' | 'home' | 'end'>> = {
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

      // Enter -> Edit scalar / repair ErrorNode / toggle boolean
      if (key === 'Enter' && !mod && sel !== null) {
        if (sel.type === 'nodes') {
          openEditorForNode(sel.focusId);
          return true;
        }
        if (sel.type === 'cells') {
          const rect = arena.getCellRect(
            sel.containerId,
            sel.focus.rowId,
            sel.focus.colKey,
          );
          if (sel.focus.cellNodeId !== undefined) {
            openEditorForNode(sel.focus.cellNodeId, rect);
          } else if (rect !== undefined) {
            openGhostCellEditor(sel.focus.rowId, sel.focus.colKey, rect);
          }
          return true;
        }
      }

      // Tab -> Anchored Fuzzy Type Selector
      if (key === 'Tab' && !mod && !ev.altKey) {
        let anchor: { x: number; y: number; width: number; height: number } | null = null;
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

      // Delete / Backspace
      if ((key === 'Delete' || key === 'Backspace') && !mod && sel !== null) {
        const tx = buildDeleteSelectionTransaction(store, sel);
        if (tx !== null) {
          store.dispatch(tx);
          return true;
        }
      }

      // Quick insert hotkeys (c/n/x/b/[/v/{/h)
      if (!mod && !ev.altKey && key in QUICK_INSERT_HOTKEYS) {
        const kind = QUICK_INSERT_HOTKEYS[key]!;
        const tx = buildQuickInsertTransaction(store, sel, kind);
        if (tx !== null) {
          store.dispatch(tx);
          return true;
        }
      }

      // Clear (`Shift+Delete`)
      if (key === 'Delete' && ev.shiftKey) {
        const tx = buildClearTransaction(store, sel);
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
  // Bidirectional Raw / Split Raw JSONC View (using projectSelectionToRawRange)
  // -------------------------------------------------------------------------
  let rawPreEl: HTMLPreElement | null = null;
  let rawEditMode = false;
  let popRawEditFocus: Disposer | null = null;

  function exitRawEditMode(): void {
    rawEditMode = false;
    if (popRawEditFocus !== null) {
      popRawEditFocus();
      popRawEditFocus = null;
    }
  }

  function enterRawEditMode(): void {
    if (rawEditMode) return;
    rawEditMode = true;
    popRawEditFocus = wb.focusStack.push({
      id: 'json-workbench:raw-split-edit',
      layer: FocusLayer.InlineEdit,
      onCancel: () => {
        exitRawEditMode();
        renderRawPane();
      },
    });
  }

  function renderRawPane(): void {
    const mode = wb.viewMode.peek();
    if (mode !== 'raw' && mode !== 'split') {
      rawPane.style.display = 'none';
      canvasHost.style.display = 'block';
      return;
    }

    canvasHost.style.display = mode === 'raw' ? 'none' : 'block';
    rawPane.style.display = 'block';
    rawPane.style.flex = mode === 'raw' ? '1 1 100%' : '0 0 42%';
    rawPane.style.borderLeft = mode === 'raw' ? 'none' : '1px solid var(--tt-border)';

    const store = wb.store.peek();
    const patched = wb.exportPatchedText();
    const isEn = wb.locale.peek().startsWith('en');
    const selRange = projectSelectionToRawRange(
      store.reader,
      store.selection.peek(),
    );

    const wrap = doc.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.height = '100%';

    const bar = doc.createElement('div');
    bar.style.display = 'flex';
    bar.style.alignItems = 'center';
    bar.style.justifyContent = 'space-between';
    bar.style.gap = '6px';
    bar.style.flexWrap = 'nowrap';
    bar.style.whiteSpace = 'nowrap';
    bar.style.padding = '3px 8px';
    bar.style.borderBottom = '1px solid var(--tt-border)';
    bar.style.background = 'var(--tt-bg-elevated)';
    bar.style.fontSize = '11px';
    bar.style.color = 'var(--tt-fg-muted)';

    const lineCount = patched.split(/\r?\n/).length;
    const info = doc.createElement('span');
    info.style.overflow = 'hidden';
    info.style.textOverflow = 'ellipsis';
    info.textContent = `JSONC · ${lineCount}L · Dirty-Span`;

    const actions = doc.createElement('div');
    actions.style.display = 'flex';
    actions.style.flexShrink = '0';
    actions.style.gap = '4px';

    const makeMiniBtn = (label: string, onClick: () => void): HTMLButtonElement => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.style.height = '18px';
      btn.style.padding = '0 6px';
      btn.style.whiteSpace = 'nowrap';
      btn.style.borderRadius = 'var(--tt-radius)';
      btn.style.border = '1px solid var(--tt-border-strong)';
      btn.style.background = 'var(--tt-bg)';
      btn.style.color = 'var(--tt-fg)';
      btn.style.fontSize = '11px';
      btn.style.cursor = 'pointer';
      btn.addEventListener('click', onClick);
      return btn;
    };

    if (rawEditMode) {
      const editor = doc.createElement('textarea');
      editor.className = 'tt-json-raw-editor';
      editor.value = patched;
      editor.spellcheck = false;
      editor.style.flex = '1 1 0%';
      editor.style.width = '100%';
      editor.style.margin = '0';
      editor.style.padding = '8px 10px';
      editor.style.border = '0';
      editor.style.outline = 'none';
      editor.style.resize = 'none';
      editor.style.background = 'var(--tt-bg-sunken)';
      editor.style.color = 'var(--tt-fg-bright)';
      editor.style.fontFamily = 'var(--tt-font-mono)';
      editor.style.fontSize = 'var(--tt-font-size)';
      editor.style.lineHeight = 'var(--tt-line-height)';

      const applyRawEdit = (): void => {
        exitRawEditMode();
        wb.loadJsoncText(editor.value);
      };
      editor.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
          ev.preventDefault();
          applyRawEdit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          exitRawEditMode();
          renderRawPane();
        }
      });

      actions.append(
        makeMiniBtn(isEn ? 'Apply' : '应用', applyRawEdit),
        makeMiniBtn(isEn ? 'Cancel' : '取消', () => {
          exitRawEditMode();
          renderRawPane();
        }),
      );
      bar.append(info, actions);
      wrap.append(bar, editor);
      rawPane.replaceChildren(wrap);
      editor.focus();
      return;
    }

    actions.append(
      makeMiniBtn(isEn ? 'Edit' : '编辑', () => {
        enterRawEditMode();
        renderRawPane();
      }),
      makeMiniBtn(isEn ? 'Save' : '保存', () => {
        wb.savePatchedDocument();
      }),
    );
    bar.append(info, actions);
    wrap.appendChild(bar);

    const pre = doc.createElement('pre');
    pre.className = 'tt-json-raw-pre';
    pre.style.margin = '0';
    pre.style.padding = '8px 10px';
    pre.style.whiteSpace = 'pre';
    pre.style.userSelect = 'text';
    pre.style.cursor = 'text';
    pre.style.fontFamily = 'var(--tt-font-mono)';

    // Highlight active selection span cleanly in Split Raw mode!
    const sourceText = new TextDecoder().decode(store.reader.sourceBytes);
    const sameBytes = sourceText === patched;
    if (
      sameBytes &&
      selRange !== null &&
      selRange.start >= 0 &&
      selRange.end > selRange.start
    ) {
      // Map UTF-8 byte offsets back to UTF-16 indices for slice highlight
      const encoder = new TextEncoder();
      const rawBytes = store.reader.sourceBytes;
      const before = new TextDecoder().decode(rawBytes.subarray(0, selRange.start));
      const mid = new TextDecoder().decode(
        rawBytes.subarray(selRange.start, selRange.end),
      );
      const after = new TextDecoder().decode(rawBytes.subarray(selRange.end));
      const mark = doc.createElement('mark');
      mark.style.background = 'var(--tt-selection-fill)';
      mark.style.color = 'var(--tt-fg-bright)';
      mark.style.outline = '1px solid var(--tt-selection)';
      mark.style.borderRadius = '2px';
      mark.textContent = mid;
      pre.append(doc.createTextNode(before), mark, doc.createTextNode(after));
      void encoder;
    } else {
      pre.textContent = patched;
    }

    // Clicking inside Raw JSONC projects byte offset back to Tree/Table selection!
    pre.addEventListener('click', () => {
      const domSel = doc.getSelection();
      if (domSel === null || domSel.rangeCount === 0) return;
      const range = domSel.getRangeAt(0);
      const preRange = doc.createRange();
      preRange.selectNodeContents(pre);
      preRange.setEnd(range.startContainer, range.startOffset);
      const charOffset = preRange.toString().length;
      const byteOffset = new TextEncoder().encode(
        pre.textContent?.slice(0, charOffset) ?? '',
      ).byteLength;
      const projected = projectRawOffsetToSelection(
        wb.store.peek().reader,
        byteOffset,
      );
      if (projected !== null) {
        wb.setSelection(projected);
      }
    });

    rawPreEl = pre;
    wrap.appendChild(pre);
    rawPane.replaceChildren(wrap);
  }

  // Reactive wiring
  const stopEffect = runEffect(() => {
    wb.store();
    wb.rev();
    wb.viewStateVersion();
    wb.selection();
    wb.viewMode();
    wb.activeSchema();
    wb.diagnosticMap();
    wb.drillBreadcrumbs();
    wb.searchOpen();
    wb.searchMatches();
    wb.searchActiveIndex();
    wb.locale();
    wb.theme.palette();

    layoutDirty = true;
    renderRawPane();
    if (wb.viewMode.peek() !== 'raw') {
      clock.markDirty();
    }
  });

  // Font reload cache invalidation (keeps JetBrains Mono metrics pixel-exact!)
  const refreshFonts = (): void => {
    if (disposed) return;
    resetFontCache();
    layoutDirty = true;
    clock.markDirty();
  };
  if (typeof doc.fonts?.load === 'function') {
    void doc.fonts.load("12px 'JetBrains Mono'").then(refreshFonts, () => {});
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
    exitRawEditMode();
    stopEffect();
    popCanvasFocus();
    inlineEditor.dispose();
    pointer.dispose();
    clock.dispose();
    renderer.detach();
    rawPreEl = null;
    void rawPreEl;
    container.remove();
  };
}
