import {
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TraitBit,
  effect as runEffect,
  type DocReader,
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
  type DataTableMeta,
  type FrameCamera,
  type HandleKind,
  type HitTarget,
  type NodeDescriber,
  type OverlayRangeVisual,
  type OverlayState,
  type PrimitiveDescriptor,
  type Rect,
  type TableColumnDef,
} from '@typetree/layout-renderer';
import type {
  ShowcaseState,
  ShowcaseViewportRenderer,
  ThemeService,
} from '@typetree/ui-shell';

const STRICT_JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function childIdsOf(reader: DocReader, parentId: NodeId): NodeId[] {
  const out: NodeId[] = [];
  for (const child of reader.childrenOf(parentId)) out.push(child);
  return out;
}

function readKeyText(reader: DocReader, keyId: NodeId): string {
  return reader.keyOf(keyId) ?? reader.rawText(keyId);
}

function isMappingLike(reader: DocReader, nodeId: NodeId): boolean {
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Mapping) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Mapping) !== 0
  );
}

function isSequenceLike(reader: DocReader, nodeId: NodeId): boolean {
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Sequence) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Seq) !== 0
  );
}

interface MappingPair {
  readonly keyId: NodeId;
  readonly valueId: NodeId;
  readonly key: string;
}

function mappingPairs(reader: DocReader, mappingId: NodeId): MappingPair[] {
  const children = childIdsOf(reader, mappingId);
  const pairs: MappingPair[] = [];
  for (let i = 0; i + 1 < children.length; i += 2) {
    const keyId = children[i]!;
    const valueId = children[i + 1]!;
    pairs.push({ keyId, valueId, key: readKeyText(reader, keyId) });
  }
  return pairs;
}

function isObjectRowArray(reader: DocReader, seqId: NodeId): boolean {
  if (!isSequenceLike(reader, seqId)) return false;
  const rows = childIdsOf(reader, seqId);
  if (rows.length < 2) return false;
  let objCount = 0;
  for (const rowId of rows) {
    if (isMappingLike(reader, rowId)) objCount++;
  }
  return objCount / rows.length >= 0.7;
}

function isScalarSequence(reader: DocReader, seqId: NodeId): boolean {
  if (!isSequenceLike(reader, seqId)) return false;
  const items = childIdsOf(reader, seqId);
  if (items.length === 0) return false;
  for (const id of items) {
    if (reader.kind(id) !== NodeKind.Scalar) return false;
  }
  return true;
}

function isNumericRowMatrix(reader: DocReader, seqId: NodeId): boolean {
  if (!isSequenceLike(reader, seqId)) return false;
  const rows = childIdsOf(reader, seqId);
  if (rows.length < 2) return false;
  for (const rowId of rows) {
    if (!isSequenceLike(reader, rowId)) return false;
    const cells = childIdsOf(reader, rowId);
    if (cells.length === 0) return false;
    for (const c of cells) {
      if (
        reader.kind(c) !== NodeKind.Scalar ||
        reader.subKind(c) !== ScalarSubKind.Number
      ) {
        return false;
      }
    }
  }
  return true;
}

function findFirstObjectArray(reader: DocReader, rootId: NodeId): NodeId | null {
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (isObjectRowArray(reader, id)) return id;
    const children = childIdsOf(reader, id);
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]!);
    }
  }
  return null;
}

function compactValueText(reader: DocReader, nodeId: NodeId): string {
  if (!reader.exists(nodeId)) return '—';
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    const sub = reader.subKind(nodeId);
    const raw = reader.rawText(nodeId);
    if (sub === ScalarSubKind.Null) return 'null';
    if (sub === ScalarSubKind.BoolTrue) return 'true';
    if (sub === ScalarSubKind.BoolFalse) return 'false';
    if (sub === ScalarSubKind.String) {
      const firstLine = raw.split('\n')[0] ?? '';
      return firstLine.length > 36 ? `${firstLine.slice(0, 35)}…` : firstLine;
    }
    return raw;
  }
  if (kind === NodeKind.Error) return 'ERR';
  if (isSequenceLike(reader, nodeId)) return `[${reader.childCount(nodeId)}]`;
  if (isMappingLike(reader, nodeId)) {
    return `{${Math.floor(reader.childCount(nodeId) / 2)}}`;
  }
  return reader.rawText(nodeId);
}

interface TableSortState {
  readonly key: string;
  readonly dir: 'asc' | 'desc';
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

function buildObjectArrayTableMeta(
  reader: DocReader,
  tableId: NodeId,
  sort: TableSortState | undefined,
): DataTableMeta {
  const rawRows = childIdsOf(reader, tableId);
  const keyOrder: string[] = [];
  const keySeen = new Set<string>();
  const firstRow = rawRows[0];
  if (firstRow !== undefined && isMappingLike(reader, firstRow)) {
    for (const pair of mappingPairs(reader, firstRow)) {
      if (!keySeen.has(pair.key)) {
        keySeen.add(pair.key);
        keyOrder.push(pair.key);
      }
    }
  }
  const colKeys = keyOrder.slice(0, 32);
  const colSet = new Set(colKeys);

  const rowCellMap = new Map<NodeId, Map<string, NodeId>>();
  const extraCounts = new Map<NodeId, number>();

  for (const rowId of rawRows) {
    const cells = new Map<string, NodeId>();
    let extraCount = 0;
    if (isMappingLike(reader, rowId)) {
      for (const pair of mappingPairs(reader, rowId)) {
        if (colSet.has(pair.key)) {
          if (!cells.has(pair.key)) cells.set(pair.key, pair.valueId);
        } else {
          extraCount++;
        }
      }
    }
    rowCellMap.set(rowId, cells);
    if (extraCount > 0) extraCounts.set(rowId, extraCount);
  }

  let rowIds = rawRows;
  if (sort !== undefined && colSet.has(sort.key)) {
    const dir = sort.dir === 'asc' ? 1 : -1;
    rowIds = [...rawRows].sort((a, b) => {
      const idA = rowCellMap.get(a)?.get(sort.key);
      const idB = rowCellMap.get(b)?.get(sort.key);
      const txtA = idA !== undefined ? compactValueText(reader, idA) : '';
      const txtB = idB !== undefined ? compactValueText(reader, idB) : '';
      const numA = Number(txtA);
      const numB = Number(txtB);
      if (
        txtA.length > 0 &&
        txtB.length > 0 &&
        Number.isFinite(numA) &&
        Number.isFinite(numB)
      ) {
        return (numA - numB) * dir;
      }
      return txtA.localeCompare(txtB) * dir;
    });
  }

  const columns: TableColumnDef[] = colKeys.map((key) => {
    let allNumeric = true;
    let seenAny = false;
    for (const rowId of rawRows) {
      const valId = rowCellMap.get(rowId)?.get(key);
      if (valId === undefined) continue;
      seenAny = true;
      if (
        reader.kind(valId) !== NodeKind.Scalar ||
        reader.subKind(valId) !== ScalarSubKind.Number
      ) {
        allNumeric = false;
        break;
      }
    }
    return {
      key,
      title: key,
      align: seenAny && allNumeric ? 'right' : 'left',
    };
  });

  if (extraCounts.size > 0) {
    columns.push({
      key: '_extra',
      title: '+',
      width: 42,
      align: 'center',
      isExtra: true,
    });
  }

  return {
    columns,
    rowIds,
    totalRows: rawRows.length,
    ...(sort !== undefined ? { sortKey: sort.key, sortDir: sort.dir } : {}),
    ...(extraCounts.size > 0 ? { extraCounts } : {}),
    getCellNodeId: (rowId, colKey) => rowCellMap.get(rowId)?.get(colKey),
    getCellText: (rowId, colKey) => {
      const cellId = rowCellMap.get(rowId)?.get(colKey);
      return cellId !== undefined ? compactValueText(reader, cellId) : '—';
    },
    isGhostCell: (rowId, colKey) => rowCellMap.get(rowId)?.get(colKey) === undefined,
  };
}

function buildRootKvTableMeta(
  reader: DocReader,
  mappingId: NodeId,
): DataTableMeta {
  const pairs = mappingPairs(reader, mappingId);
  const byRow = new Map<NodeId, MappingPair>();
  const rowIds: NodeId[] = [];
  for (const pair of pairs) {
    byRow.set(pair.valueId, pair);
    rowIds.push(pair.valueId);
  }
  return {
    columns: [
      { key: 'key', title: 'Key', align: 'left' },
      { key: 'value', title: 'Value', align: 'left' },
    ],
    rowIds,
    totalRows: rowIds.length,
    getCellNodeId: (rowId, colKey) => {
      const pair = byRow.get(rowId);
      if (pair === undefined) return undefined;
      return colKey === 'key' ? pair.keyId : pair.valueId;
    },
    getCellText: (rowId, colKey) => {
      const pair = byRow.get(rowId);
      if (pair === undefined) return '—';
      return colKey === 'key' ? pair.key : compactValueText(reader, pair.valueId);
    },
    isGhostCell: () => false,
  };
}

export function createHybridViewportRenderer(
  theme: ThemeService,
): ShowcaseViewportRenderer {
  return (host: HTMLElement, showcase: ShowcaseState): Disposer => {
    const doc = host.ownerDocument;
    let disposed = false;

    const canvasHost = doc.createElement('div');
    canvasHost.className = 'tt-hybrid-canvas-host';
    canvasHost.tabIndex = 0;
    canvasHost.style.position = 'absolute';
    canvasHost.style.inset = '0';
    canvasHost.style.overflow = 'hidden';
    canvasHost.style.outline = 'none';
    host.appendChild(canvasHost);

    const rawHost = doc.createElement('div');
    rawHost.className = 'tt-hybrid-raw-host tt-scrollbar';
    rawHost.style.position = 'absolute';
    rawHost.style.inset = '0';
    rawHost.style.overflow = 'auto';
    rawHost.style.display = 'none';
    rawHost.style.padding = '8px 10px';
    rawHost.style.background = 'var(--tt-bg)';
    rawHost.style.color = 'var(--tt-fg)';
    rawHost.style.fontFamily = 'var(--tt-font-mono)';
    rawHost.style.fontSize = 'var(--tt-font-size)';
    rawHost.style.lineHeight = 'var(--tt-line-height)';
    host.appendChild(rawHost);

    const { measurer, resetFontCache } = createCanvasTextMeasurer(doc);
    const arena = new LayoutArena(measurer);

    const columnOverrides = new Map<NodeId, number>();
    const columnPreviews = new Map<NodeId, number>();
    const tableSortStates = new Map<NodeId, TableSortState>();

    let hoveredHandle: HandleKind | null = null;
    let activeHandle: HandleKind | null = null;
    let scalerBadge: string | undefined;
    let lastRangeVisual: OverlayRangeVisual | null = null;
    let layoutDirty = true;
    let layoutRev = -1;
    let layoutStoreRef = showcase.store.peek();
    let layoutViewMode = showcase.viewMode.peek();

    const describer: NodeDescriber = (reader, nodeId): PrimitiveDescriptor => {
      if (!reader.exists(nodeId)) {
        return {
          nodeId,
          surface: 'placeholder',
          decor: 'none',
          hue: 'neutral',
          placeholderText: '∅',
        };
      }

      const kind = reader.kind(nodeId);
      const flags = reader.flags(nodeId);

      if (kind === NodeKind.Error || (flags & FLAG_HAS_ERROR) !== 0) {
        return {
          nodeId,
          surface: 'error',
          decor: 'tag-pill',
          hue: 'red',
          tagText: 'ERR',
          text: reader.rawText(nodeId),
          mono: true,
          editable: true,
          diagnosticSeverity: 'error',
        };
      }

      if ((flags & FLAG_IS_KEY) !== 0) {
        return {
          nodeId,
          surface: 'fill',
          decor: 'arrow',
          hue: 'cyan',
          text: readKeyText(reader, nodeId),
          mono: true,
          stickyHeader: true,
          showArrow: true,
          editable: true,
        };
      }

      if (kind === NodeKind.Scalar) {
        const sub = reader.subKind(nodeId);
        const raw = reader.rawText(nodeId);
        switch (sub) {
          case ScalarSubKind.Null:
            return {
              nodeId,
              surface: 'fill',
              decor: 'none',
              hue: 'neutral',
              text: raw.length > 0 ? raw : 'null',
              mono: true,
              editable: true,
            };
          case ScalarSubKind.BoolTrue:
          case ScalarSubKind.BoolFalse:
            return {
              nodeId,
              surface: 'fill',
              decor: 'none',
              hue: 'blue',
              text: sub === ScalarSubKind.BoolTrue ? 'true' : 'false',
              mono: true,
              editable: true,
            };
          case ScalarSubKind.Number:
          case ScalarSubKind.BigInt:
            return {
              nodeId,
              surface: 'bg',
              decor: 'none',
              hue: 'green',
              text: raw,
              align: 'right',
              mono: true,
              editable: true,
            };
          case ScalarSubKind.String:
          default:
            return {
              nodeId,
              surface: 'bg',
              decor: 'quotes',
              hue: 'amber',
              text: raw,
              multiline: raw.includes('\n'),
              mono: true,
              editable: true,
            };
        }
      }

      if (isMappingLike(reader, nodeId)) {
        const childCount = reader.childCount(nodeId);
        if (childCount === 0) {
          return {
            nodeId,
            surface: 'placeholder',
            decor: 'none',
            hue: 'cyan',
            placeholderText: '{}',
            mono: true,
          };
        }
        if (
          showcase.viewMode.peek() === 'table' &&
          nodeId === reader.rootId &&
          findFirstObjectArray(reader, reader.rootId) === null
        ) {
          return {
            nodeId,
            surface: 'bg',
            decor: 'hint-bar',
            hue: 'cyan',
            container: 'data-table',
            tableMeta: buildRootKvTableMeta(reader, nodeId),
          };
        }
        return {
          nodeId,
          surface: 'bg',
          decor: 'hint-bar',
          hue: 'cyan',
          container: 'kv-grid',
        };
      }

      if (isSequenceLike(reader, nodeId)) {
        const count = reader.childCount(nodeId);
        if (count === 0) {
          return {
            nodeId,
            surface: 'placeholder',
            decor: 'none',
            hue: 'blue',
            placeholderText: '[]',
            mono: true,
          };
        }

        if (isObjectRowArray(reader, nodeId)) {
          return {
            nodeId,
            surface: 'bg',
            decor: 'sbracket',
            hue: 'blue',
            container: 'data-table',
            tableMeta: buildObjectArrayTableMeta(
              reader,
              nodeId,
              tableSortStates.get(nodeId),
            ),
          };
        }

        // Numeric 2D matrix: outer sequence stacks rows; each inner row is a horizontal matrix-grid
        if (isNumericRowMatrix(reader, nodeId)) {
          const override =
            columnPreviews.get(nodeId) ?? columnOverrides.get(nodeId);
          return {
            nodeId,
            surface: 'bg',
            decor: 'sbracket',
            hue: 'blue',
            container: 'matrix-grid',
            columns: override ?? 1,
            scalableRight: true,
          };
        }

        const parentId = reader.parent(nodeId);
        if (parentId !== NONE_ID && isNumericRowMatrix(reader, parentId)) {
          const override =
            columnPreviews.get(nodeId) ?? columnOverrides.get(nodeId);
          return {
            nodeId,
            surface: 'bg',
            decor: 'sbracket',
            hue: 'blue',
            container: 'matrix-grid',
            columns: override ?? count,
            scalableRight: true,
          };
        }

        if (isScalarSequence(reader, nodeId)) {
          const override =
            columnPreviews.get(nodeId) ?? columnOverrides.get(nodeId);
          const autoCols = count <= 4 ? count : 1;
          return {
            nodeId,
            surface: 'bg',
            decor: 'sbracket',
            hue: 'blue',
            container: 'matrix-grid',
            columns: override ?? autoCols,
            scalableRight: true,
          };
        }

        const override =
          columnPreviews.get(nodeId) ?? columnOverrides.get(nodeId);
        return {
          nodeId,
          surface: 'bg',
          decor: 'sbracket',
          hue: 'blue',
          container: 'matrix-grid',
          columns: override ?? 1,
          scalableRight: true,
        };
      }

      return {
        nodeId,
        surface: 'bg',
        decor: 'none',
        hue: 'purple',
        text: reader.rawText(nodeId),
        mono: true,
      };
    };

    const ensureLayout = (): void => {
      const store = showcase.store.peek();
      const rev = store.revSignal.peek();
      const viewMode = showcase.viewMode.peek();
      if (
        !layoutDirty &&
        layoutStoreRef === store &&
        layoutRev === rev &&
        layoutViewMode === viewMode
      ) {
        return;
      }
      layoutDirty = false;
      layoutStoreRef = store;
      layoutRev = rev;
      layoutViewMode = viewMode;

      const reader = store.reader;
      let rootId = reader.rootId;
      if (viewMode === 'table' && rootId !== NONE_ID && reader.exists(rootId)) {
        const tableArray = findFirstObjectArray(reader, rootId);
        if (tableArray !== null) rootId = tableArray;
      }

      arena.compute(reader, describer, {
        rootId,
        store,
        measurer,
        padding: 10,
      });
    };

    const renderer = new HybridRenderer({
      overlayHooks: {
        paintRange: paintOverlayRange,
        paintCursor: paintOverlayCursor,
        paintSearch: paintSearchHighlights,
      },
    });
    renderer.attach(canvasHost);

    const inlineEditor = new FloatingInlineEditor({
      host: canvasHost,
      focusStack: showcase.focusStack,
      onRestoreFocus: () => {
        canvasHost.focus();
      },
    });

    const clock = new ViewportLayoutController({
      renderer,
      overscrollPad: 24,
      onComputeFrame: (camera: FrameCamera) => {
        ensureLayout();
        const store = showcase.store.peek();
        const reader = store.reader;
        const rev = store.revSignal.peek();
        const packet = compileSceneIR(arena, camera, reader, rev);
        const selection = store.selection.peek();
        const palette = theme.palette.peek();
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

        const overlay: OverlayState = {
          range,
          cursor,
          hoveredHandle,
          activeHandle,
          searchHighlights: [],
          activeSearchHighlight: null,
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
        const slow = showcase.slowPlugin.peek();
        showcase.setFrameSample(
          slow !== null ? sample.frameMs + slow.ms : sample.frameMs,
          slow,
        );
      },
    });
    clock.attach(canvasHost);

    const openEditorForNode = (nodeId: NodeId, overrideRect?: Rect): void => {
      const store = showcase.store.peek();
      const reader = store.reader;
      if (!reader.exists(nodeId)) return;
      const kind = reader.kind(nodeId);
      if (kind !== NodeKind.Scalar && kind !== NodeKind.Error) return;

      const box = arena.getBox(nodeId);
      const rect = overrideRect ?? box?.rect;
      if (rect === undefined) return;

      const isKey = (reader.flags(nodeId) & FLAG_IS_KEY) !== 0;
      const subKind = reader.subKind(nodeId);
      const initialText = isKey ? readKeyText(reader, nodeId) : reader.rawText(nodeId);
      const multiline = !isKey && subKind === ScalarSubKind.String && initialText.includes('\n');
      const hue = box?.descriptor.hue ?? (isKey ? 'cyan' : 'neutral');

      inlineEditor.open(
        {
          nodeId,
          rect,
          initialText,
          multiline,
          mono: true,
          hue,
          align: subKind === ScalarSubKind.Number ? 'right' : 'left',
          validate:
            !isKey && subKind === ScalarSubKind.Number
              ? (nextText: string): string | null =>
                  STRICT_JSON_NUMBER_RE.test(nextText.trim())
                    ? null
                    : 'Invalid JSON number (RFC 8259)'
              : undefined,
          onCommit: (nextText: string) => {
            if (isKey) {
              if (nextText !== initialText) {
                store.dispatch({
                  steps: [{ type: 'SetScalar', nodeId, value: nextText }],
                  label: `重命名键 · Rename key "${initialText}" → "${nextText}"`,
                });
              }
              return;
            }
            if (subKind === ScalarSubKind.BoolTrue || subKind === ScalarSubKind.BoolFalse) {
              const trimmed = nextText.trim().toLowerCase();
              if (trimmed === 'true' || trimmed === 'false') {
                showcase.editScalar(
                  nodeId,
                  trimmed,
                  trimmed === 'true' ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
                );
              }
              return;
            }
            if (subKind === ScalarSubKind.Number) {
              const trimmed = nextText.trim();
              if (STRICT_JSON_NUMBER_RE.test(trimmed) && trimmed !== initialText) {
                showcase.editScalar(nodeId, trimmed, ScalarSubKind.Number);
              }
              return;
            }
            if (nextText !== initialText) {
              showcase.editScalar(nodeId, nextText, subKind as ScalarSubKind);
            }
          },
        },
        {
          camera: clock.getCamera(),
          palette: theme.palette.peek(),
          decor: box?.descriptor.decor,
          selectAll: true,
        },
      );
    };

    const pointer = new PointerController({
      host: canvasHost,
      getCamera: () => clock.getCamera(),
      getLayout: () => arena,
      getReader: () => showcase.store.peek().reader,
      getSelection: () => showcase.store.peek().selection.peek(),
      getRangeVisual: () => lastRangeVisual,
      callbacks: {
        onSelectionChange: (sel: SemanticSelection | null) => {
          showcase.store.peek().setSelection(sel);
          clock.markDirty();
        },
        onContextMenu: (clientX: number, clientY: number, target: HitTarget) => {
          let nodeId: NodeId | null = null;
          if (target.kind === 'node') nodeId = target.nodeId;
          else if (target.kind === 'cell') nodeId = target.cellNodeId ?? target.rowId;
          else if (target.kind === 'extra-badge') nodeId = target.rowId;
          else if (target.kind === 'table-header') nodeId = target.tableId;
          if (nodeId === null) return;
          showcase.selectNode(nodeId);
          showcase.ui.openContextMenu({
            x: clientX,
            y: clientY,
            items: showcase.getNodeContextMenu(nodeId),
          });
        },
        onDoubleClick: (target: HitTarget) => {
          if (target.kind === 'node') {
            const reader = showcase.store.peek().reader;
            if (
              reader.exists(target.nodeId) &&
              reader.kind(target.nodeId) === NodeKind.Scalar
            ) {
              const sub = reader.subKind(target.nodeId);
              if (
                (reader.flags(target.nodeId) & FLAG_IS_KEY) === 0 &&
                (sub === ScalarSubKind.BoolTrue || sub === ScalarSubKind.BoolFalse)
              ) {
                const nextBool = sub === ScalarSubKind.BoolTrue ? 'false' : 'true';
                showcase.editScalar(
                  target.nodeId,
                  nextBool,
                  nextBool === 'true' ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
                );
                return;
              }
            }
            openEditorForNode(target.nodeId, target.rect);
          } else if (target.kind === 'cell' && target.cellNodeId !== undefined) {
            openEditorForNode(target.cellNodeId, target.rect);
          }
        },
        onEdgeCollapse: (handle: HandleKind, nodeIds: readonly NodeId[]) => {
          const firstId = nodeIds[0];
          if (firstId === undefined) return;
          const store = showcase.store.peek();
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
          store.setSelection({ type: 'slot', parentId, index });
          clock.markDirty();
        },
        onColumnScale: (nodeIds: readonly NodeId[], _deltaCols: number, previewCols: number) => {
          for (const id of nodeIds) {
            columnPreviews.set(id, previewCols);
          }
          layoutDirty = true;
          clock.markDirty();
        },
        onColumnScaleCommit: (nodeIds: readonly NodeId[], targetCols: number) => {
          for (const id of nodeIds) {
            columnPreviews.delete(id);
            columnOverrides.set(id, targetCols);
          }
          layoutDirty = true;
          clock.markDirty();
        },
        onTableHeaderClick: (tableId: NodeId, colKey: string) => {
          if (colKey === '_extra') return;
          const prev = tableSortStates.get(tableId);
          if (prev === undefined || prev.key !== colKey) {
            tableSortStates.set(tableId, { key: colKey, dir: 'asc' });
          } else if (prev.dir === 'asc') {
            tableSortStates.set(tableId, { key: colKey, dir: 'desc' });
          } else {
            tableSortStates.delete(tableId);
          }
          layoutDirty = true;
          clock.markDirty();
        },
        onExtraBadgeClick: (tableId: NodeId, rowId: NodeId) => {
          const reader = showcase.store.peek().reader;
          const tableBox = arena.getBox(tableId);
          const mainCols = new Set(
            (tableBox?.descriptor.tableMeta?.columns ?? []).map((c) => c.key),
          );
          const extras = mappingPairs(reader, rowId)
            .filter((p) => !mainCols.has(p.key))
            .map((p) => `${p.key}: ${compactValueText(reader, p.valueId)}`);
          if (extras.length > 0) {
            showcase.ui.notify(`_extra → ${extras.join(', ')}`, { hue: 'cyan' });
          }
        },
        onOverlayChange: (snap) => {
          hoveredHandle = snap.hoveredHandle;
          activeHandle = snap.activeHandle;
          scalerBadge = snap.scalerBadge;
          clock.markDirty();
        },
      },
    });

    const renderRawOverlay = (): void => {
      const source = showcase.exportJsonText();
      const lines = source.split('\n');
      const wrap = doc.createElement('div');
      wrap.style.display = 'flex';
      wrap.style.flexDirection = 'column';
      wrap.style.gap = '6px';

      const bar = doc.createElement('div');
      bar.style.display = 'flex';
      bar.style.alignItems = 'center';
      bar.style.justifyContent = 'space-between';
      bar.style.paddingBottom = '4px';
      bar.style.borderBottom = '1px solid var(--tt-border)';

      const label = doc.createElement('span');
      label.textContent = `JSON · ${lines.length} lines`;
      label.style.color = 'var(--tt-fg-muted)';
      label.style.fontSize = '11px';

      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = showcase.i18n.t('raw.editPaste');
      btn.style.height = '20px';
      btn.style.padding = '0 8px';
      btn.style.borderRadius = 'var(--tt-radius)';
      btn.style.border = '1px solid var(--tt-border-strong)';
      btn.style.background = 'var(--tt-bg-elevated)';
      btn.style.color = 'var(--tt-fg)';
      btn.style.fontSize = '11px';
      btn.style.cursor = 'pointer';
      btn.addEventListener('click', () => showcase.openPasteModal());

      bar.append(label, btn);
      wrap.appendChild(bar);

      const pre = doc.createElement('pre');
      pre.style.margin = '0';
      pre.style.whiteSpace = 'pre';
      pre.style.fontFamily = 'var(--tt-font-mono)';
      pre.textContent = source;
      wrap.appendChild(pre);

      rawHost.replaceChildren(wrap);
    };

    const stopEffect = runEffect(() => {
      showcase.store();
      showcase.rev();
      showcase.selection();
      const mode = showcase.viewMode();
      showcase.locale();
      theme.palette();

      if (mode === 'raw') {
        inlineEditor.cancel();
        canvasHost.style.display = 'none';
        rawHost.style.display = 'block';
        renderRawOverlay();
      } else {
        rawHost.style.display = 'none';
        canvasHost.style.display = 'block';
        layoutDirty = true;
        clock.markDirty();
      }
    });

    const refreshFonts = (): void => {
      if (disposed) return;
      resetFontCache();
      layoutDirty = true;
      clock.markDirty();
    };

    const onFontLoadingDone = (): void => {
      refreshFonts();
    };

    if (typeof doc.fonts?.load === 'function') {
      void doc.fonts.load("12px 'JetBrains Mono'").then(refreshFonts, () => {});
    }
    if (typeof doc.fonts?.ready?.then === 'function') {
      void doc.fonts.ready.then(refreshFonts);
    }
    if (typeof doc.fonts?.addEventListener === 'function') {
      doc.fonts.addEventListener('loadingdone', onFontLoadingDone);
    }

    return () => {
      if (disposed) return;
      disposed = true;
      if (typeof doc.fonts?.removeEventListener === 'function') {
        doc.fonts.removeEventListener('loadingdone', onFontLoadingDone);
      }
      stopEffect();
      inlineEditor.dispose();
      pointer.dispose();
      clock.dispose();
      renderer.detach();
      canvasHost.remove();
      rawHost.remove();
    };
  };
}
