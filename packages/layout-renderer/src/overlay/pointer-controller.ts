import type {
  CellCoord,
  CellSelection,
  DocReader,
  NodeId,
  NodeSelection,
  SemanticSelection,
} from '@typetree/core';
import { NONE_ID, selectionEquals } from '@typetree/core';
import type {
  ColReorderGuide,
  ColResizeGuide,
  CommentTargetKey,
  DataTableMeta,
  FrameCamera,
  HandleGeometry,
  HandleKind,
  HitTarget,
  LayoutNodeBox,
  LayoutReader,
  OverlayRangeVisual,
  Point,
  Rect,
  StickyFrameState,
  StickyTableGeometry,
  TableColumnDef,
  ViewportControllerCallbacks,
  ViewportSafeInsets,
} from '../contracts.js';
import { LayoutArena } from '../layout/arena.js';
import { solveStickyLayout } from '../layout/sticky-solver.js';
import {
  collectScalableNodeIds,
  hitTestHandles,
  isEdgeHandle,
} from './range-painter.js';

export type PointerMode =
  | 'idle'
  | 'pressing'
  | 'dragging-select'
  | 'dragging-scaler'
  | 'dragging-col-resize'
  | 'dragging-col-reorder';

export interface PointerOverlaySnapshot {
  readonly hoveredHandle: HandleKind | null;
  readonly activeHandle: HandleKind | null;
  readonly scalerBadge?: string;
  readonly colResizeGuide?: ColResizeGuide | null;
  readonly colReorderGuide?: ColReorderGuide | null;
  readonly hoveredComment?: CommentTargetKey | null;
  readonly hoveredFoldNodeId?: NodeId | null;
}

export interface PointerControllerCallbacks extends ViewportControllerCallbacks {
  onHoverHandleChange?(handle: HandleKind | null): void;
  onHoverFoldChange?(nodeId: NodeId | null): void;
  onActiveHandleChange?(handle: HandleKind | null): void;
  onScalerBadgeChange?(badge: string | undefined): void;
  onColResizeGuideChange?(guide: ColResizeGuide | null): void;
  onColReorderGuideChange?(guide: ColReorderGuide | null): void;
  onOverlayChange?(snapshot: PointerOverlaySnapshot): void;
}

export interface PointerControllerOptions {
  readonly host: HTMLElement;
  readonly getCamera: () => FrameCamera;
  readonly getLayout: () => LayoutReader;
  readonly getReader: () => DocReader;
  readonly getSelection: () => SemanticSelection | null;
  readonly getRangeVisual: () => OverlayRangeVisual | null;
  readonly callbacks: PointerControllerCallbacks;
  readonly dragThresholdPx?: number;
  readonly defaultColumnStepPx?: number;
  readonly doubleClickMs?: number;
  readonly isEditing?: () => boolean;
  readonly isPanning?: () => boolean;
  readonly scrollBy?: (dxWorld: number, dyWorld: number) => void;
  readonly getSafeInsets?: () => ViewportSafeInsets;
  readonly getStickyState?: () => StickyFrameState;
}

type PressKind =
  | 'scaler'
  | 'edge'
  | 'action'
  | 'node'
  | 'cell'
  | 'col-resize'
  | 'col-reorder'
  | 'comment'
  | 'none';
type CellHitTarget = Extract<HitTarget, { readonly kind: 'cell' }>;

interface LastClickRecord {
  readonly time: number;
  readonly x: number;
  readonly y: number;
  readonly target: HitTarget;
}

interface ColResizeState {
  readonly tableId: NodeId;
  readonly colKey: string;
  readonly colIndex: number;
  readonly startWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  previewWidth: number;
  readonly startEdgeX: number;
  readonly startWorldX: number;
  readonly isFrozenCol: boolean;
  readonly guideY1: number;
  readonly guideY2: number;
}

interface ColReorderState {
  readonly tableId: NodeId;
  readonly colKey: string;
  readonly title: string;
  readonly fromIndex: number;
  readonly minSlot: number;
  readonly maxSlot: number;
  readonly sourceHeaderRect: Rect;
  readonly grabOffsetX: number;
  targetSlot: number;
}

interface TableRegionLike {
  readonly visibleRowCount: number;
  readonly rowsStartY: number;
  readonly rowStepY: number;
  readonly rows: readonly NodeId[];
  readonly columns: readonly TableColumnDef[];
  readonly colX: readonly number[];
  readonly colWidths: readonly number[];
  readonly meta?: DataTableMeta;
  readonly rowY?: readonly number[];
  readonly rowHeight?: number;
  readonly headerHeight?: number;
  readonly footerRect?: Rect;
  readonly rect?: Rect;
}

const MAX_ANCESTOR_DEPTH = 256;
const DEFAULT_DRAG_THRESHOLD_PX = 4;
const DEFAULT_COLUMN_STEP_PX = 44;
const DEFAULT_DOUBLE_CLICK_MS = 350;
const DOUBLE_CLICK_DISTANCE_PX = 6;

const IGNORED_CONTROL_SELECTOR =
  '[data-tt-inline-editor], [data-tt-scrollbar], [data-tt-widget-control]';

function isIgnoredControlTarget(target: EventTarget | null): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  const el = target as {
    readonly closest?: (selector: string) => Element | null;
    readonly getAttribute?: (name: string) => string | null;
    readonly parentNode?: unknown;
  };
  if (typeof el.closest === 'function') {
    try {
      if (el.closest(IGNORED_CONTROL_SELECTOR) !== null) return true;
    } catch {
      // fall through to manual ancestor walk
    }
  }
  let cur: {
    readonly getAttribute?: (name: string) => string | null;
    readonly parentNode?: unknown;
  } | null = el;
  for (let depth = 0; depth < 64 && cur !== null; depth++) {
    if (typeof cur.getAttribute === 'function') {
      if (
        cur.getAttribute('data-tt-inline-editor') !== null ||
        cur.getAttribute('data-tt-scrollbar') !== null ||
        cur.getAttribute('data-tt-widget-control') !== null
      ) {
        return true;
      }
    }
    const next: unknown = cur.parentNode;
    cur =
      next !== null && next !== undefined && typeof next === 'object'
        ? (next as {
            readonly getAttribute?: (name: string) => string | null;
            readonly parentNode?: unknown;
          })
        : null;
  }
  return false;
}

function safeZoom(camera: FrameCamera): number {
  return camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
}

function isStrictAncestor(
  reader: DocReader,
  candidateAncestor: NodeId,
  nodeId: NodeId,
): boolean {
  if (candidateAncestor === nodeId) return false;
  let current = reader.parent(nodeId);
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth++) {
    if (current === NONE_ID) return false;
    if (current === candidateAncestor) return true;
    current = reader.parent(current);
  }
  return false;
}

function buildAncestorChain(reader: DocReader, startId: NodeId): NodeId[] {
  const chain: NodeId[] = [];
  let current = startId;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth++) {
    if (current === NONE_ID) break;
    chain.push(current);
    const parent = reader.parent(current);
    if (parent === NONE_ID) break;
    current = parent;
  }
  return chain;
}

function singleNodeSelection(nodeId: NodeId): NodeSelection {
  return { type: 'nodes', anchorId: nodeId, focusId: nodeId, nodeIds: [nodeId] };
}

export function computeCommonAncestorNodeSelection(
  reader: DocReader,
  anchorId: NodeId,
  focusId: NodeId,
): NodeSelection {
  if (anchorId === focusId) {
    return singleNodeSelection(anchorId);
  }

  const anchorChain = buildAncestorChain(reader, anchorId);
  const focusChain = buildAncestorChain(reader, focusId);

  // focus is a descendant of anchor -> select only anchor.
  if (focusChain.includes(anchorId)) {
    return singleNodeSelection(anchorId);
  }
  // anchor is a descendant of focus -> select only focus.
  if (anchorChain.includes(focusId)) {
    return singleNodeSelection(focusId);
  }

  const anchorPath = [...anchorChain].reverse();
  const focusPath = [...focusChain].reverse();

  let commonPrefix = 0;
  while (
    commonPrefix < anchorPath.length &&
    commonPrefix < focusPath.length &&
    anchorPath[commonPrefix] === focusPath[commonPrefix]
  ) {
    commonPrefix++;
  }

  if (
    commonPrefix === 0 ||
    commonPrefix >= anchorPath.length ||
    commonPrefix >= focusPath.length
  ) {
    // No common ancestor found (or malformed ancestry): fall back to focus.
    return singleNodeSelection(focusId);
  }

  const lca = anchorPath[commonPrefix - 1];
  const branchA = anchorPath[commonPrefix];
  const branchB = focusPath[commonPrefix];
  if (lca === undefined || branchA === undefined || branchB === undefined) {
    return singleNodeSelection(focusId);
  }

  const children = [...reader.childrenOf(lca)];
  const idxA = children.indexOf(branchA);
  const idxB = children.indexOf(branchB);
  if (idxA < 0 || idxB < 0) {
    return singleNodeSelection(focusId);
  }

  const start = Math.min(idxA, idxB);
  const end = Math.max(idxA, idxB);
  return {
    type: 'nodes',
    anchorId: branchA,
    focusId: branchB,
    nodeIds: children.slice(start, end + 1),
  };
}

function cellCoordFromTarget(target: CellHitTarget): CellCoord {
  return {
    rowId: target.rowId,
    colKey: target.colKey,
    ...(target.cellNodeId !== undefined ? { cellNodeId: target.cellNodeId } : {}),
  };
}

function hitTargetsSame(a: HitTarget, b: HitTarget): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'none':
      return true;
    case 'handle': {
      const other = b as Extract<HitTarget, { readonly kind: 'handle' }>;
      if (a.handle !== other.handle) return false;
      if (a.nodeIds.length !== other.nodeIds.length) return false;
      for (let i = 0; i < a.nodeIds.length; i++) {
        if (a.nodeIds[i] !== other.nodeIds[i]) return false;
      }
      return true;
    }
    case 'node': {
      const other = b as Extract<HitTarget, { readonly kind: 'node' }>;
      return a.nodeId === other.nodeId;
    }
    case 'cell': {
      const other = b as Extract<HitTarget, { readonly kind: 'cell' }>;
      return (
        a.tableId === other.tableId &&
        a.rowId === other.rowId &&
        a.colKey === other.colKey
      );
    }
    case 'table-header': {
      const other = b as Extract<HitTarget, { readonly kind: 'table-header' }>;
      return a.tableId === other.tableId && a.colKey === other.colKey;
    }
    case 'extra-badge': {
      const other = b as Extract<HitTarget, { readonly kind: 'extra-badge' }>;
      return a.tableId === other.tableId && a.rowId === other.rowId;
    }
    case 'drill-down': {
      const other = b as Extract<HitTarget, { readonly kind: 'drill-down' }>;
      return a.nodeId === other.nodeId;
    }
    case 'fold-toggle': {
      const other = b as Extract<HitTarget, { readonly kind: 'fold-toggle' }>;
      return a.nodeId === other.nodeId;
    }
    case 'table-col-resize': {
      const other = b as Extract<
        HitTarget,
        { readonly kind: 'table-col-resize' }
      >;
      return a.tableId === other.tableId && a.colKey === other.colKey;
    }
    case 'table-summary': {
      const other = b as Extract<HitTarget, { readonly kind: 'table-summary' }>;
      return a.tableId === other.tableId && a.colKey === other.colKey;
    }
    case 'sticky-ancestor': {
      const other = b as Extract<
        HitTarget,
        { readonly kind: 'sticky-ancestor' }
      >;
      return a.nodeId === other.nodeId;
    }
    case 'comment': {
      const other = b as Extract<HitTarget, { readonly kind: 'comment' }>;
      return (
        a.ownerNodeId === other.ownerNodeId &&
        a.placement === other.placement
      );
    }
    default:
      return false;
  }
}

function pointToRectDistanceSq(rect: Rect, x: number, y: number): number {
  let dx = 0;
  if (x < rect.x) dx = rect.x - x;
  else if (x > rect.x + rect.width) dx = x - (rect.x + rect.width);
  let dy = 0;
  if (y < rect.y) dy = rect.y - y;
  else if (y > rect.y + rect.height) dy = y - (rect.y + rect.height);
  return dx * dx + dy * dy;
}

function isExtraColumn(col: TableColumnDef): boolean {
  return col.isExtra === true || col.key === '_extra';
}

function findNearestColumnIndexLinear(
  colX: readonly number[],
  colWidths: readonly number[],
  count: number,
  worldX: number,
): number {
  let bestIndex = 0;
  let bestDist = Infinity;
  for (let i = 0; i < count; i++) {
    const x = colX[i];
    const width = colWidths[i];
    if (x === undefined || width === undefined) continue;
    let dist = 0;
    if (worldX < x) dist = x - worldX;
    else if (worldX > x + width) dist = worldX - (x + width);
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function findNearestColumnIndexByEdges(
  colX: readonly number[],
  colWidths: readonly number[],
  count: number,
  worldX: number,
): number {
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  let rightMost = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const x = colX[mid];
    const width = colWidths[mid];
    if (x === undefined || width === undefined) {
      return findNearestColumnIndexLinear(colX, colWidths, count, worldX);
    }
    if (x <= worldX) {
      rightMost = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (rightMost < 0) return 0;
  if (rightMost >= count - 1) return count - 1;
  const curX = colX[rightMost];
  const curWidth = colWidths[rightMost];
  const nextX = colX[rightMost + 1];
  if (curX === undefined || curWidth === undefined || nextX === undefined) {
    return findNearestColumnIndexLinear(colX, colWidths, count, worldX);
  }
  if (nextX < curX) {
    return findNearestColumnIndexLinear(colX, colWidths, count, worldX);
  }
  if (worldX <= curX + curWidth) return rightMost;
  if (nextX <= worldX) {
    return findNearestColumnIndexLinear(colX, colWidths, count, worldX);
  }
  const distToCurrent = worldX - (curX + curWidth);
  const distToNext = nextX - worldX;
  return distToNext < distToCurrent ? rightMost + 1 : rightMost;
}

export class PointerController {
  private readonly _host: HTMLElement;
  private readonly _getCamera: () => FrameCamera;
  private readonly _getLayout: () => LayoutReader;
  private readonly _getReader: () => DocReader;
  private readonly _getSelection: () => SemanticSelection | null;
  private readonly _getRangeVisual: () => OverlayRangeVisual | null;
  private readonly _callbacks: PointerControllerCallbacks;
  private readonly _dragThresholdPx: number;
  private readonly _defaultColumnStepPx: number;
  private readonly _doubleClickMs: number;
  private readonly _isEditing: (() => boolean) | undefined;
  private readonly _isPanning: (() => boolean) | undefined;
  private readonly _scrollBy:
    | ((dxWorld: number, dyWorld: number) => void)
    | undefined;
  private readonly _getSafeInsets: (() => ViewportSafeInsets) | undefined;
  private readonly _getStickyState: (() => StickyFrameState) | undefined;

  private _mode: PointerMode = 'idle';
  private _hoveredHandle: HandleKind | null = null;
  private _hoveredFoldNodeId: NodeId | null = null;
  private _hoveredComment: CommentTargetKey | null = null;
  private _activeHandle: HandleKind | null = null;
  private _scalerBadge: string | undefined = undefined;
  private _disposed = false;
  private _wasArmedOnDown = false;

  private _pressKind: PressKind | null = null;
  private _pressStartX = 0;
  private _pressStartY = 0;
  private _pressStartWorld = { x: 0, y: 0 };
  private _pressCommentArmed = false;
  private _capturedPointerId: number | null = null;

  private _colResizeState: ColResizeState | null = null;
  private _colResizeGuide: ColResizeGuide | null = null;
  private _colReorderState: ColReorderState | null = null;
  private _colReorderGuide: ColReorderGuide | null = null;

  private _keydownDoc: Document | null = null;
  private readonly _onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (this.cancelActiveDrag()) {
      e.preventDefault?.();
      e.stopPropagation?.();
    }
  };

  private _scalableIds: NodeId[] = [];
  private _baseCols = 1;
  private _scalerStepPx = DEFAULT_COLUMN_STEP_PX;
  private _lastDeltaCols = 0;
  private _lastPreviewCols = 1;

  private _edgeHandle: HandleKind | null = null;
  private _edgeNodeIds: NodeId[] = [];

  private _actionTarget: HitTarget | null = null;
  private _anchorNodeId: NodeId | null = null;
  private _anchorTableId: NodeId | null = null;
  private _anchorCell: CellCoord | null = null;
  private _pressTarget: HitTarget | null = null;

  private _lastClick: LastClickRecord | null = null;
  private _lastDblClickHandledAt = -Infinity;
  private _lastPointerClientX = 0;
  private _lastPointerClientY = 0;
  private _edgeScrollRaf: number | null = null;
  private _edgeScrollUsingTimeout = false;
  private _edgeScrollActive = false;

  private readonly _onPointerMove = (e: PointerEvent): void => {
    this._lastPointerClientX = e.clientX;
    this._lastPointerClientY = e.clientY;
    if (this._mode === 'idle') {
      if (isIgnoredControlTarget(e.target)) return;
      if (
        this._isPanning?.() === true ||
        ((e.buttons ?? 0) & 4) !== 0
      ) {
        return;
      }
      const world = this.clientToWorld(e.clientX, e.clientY);
      this._updateHover(world.x, world.y);
      return;
    }
    const dx = e.clientX - this._pressStartX;
    const dy = e.clientY - this._pressStartY;
    if (this._pressKind === 'scaler') {
      this._handleScalerMove(dx, dy);
      this._updateEdgeScroll();
      return;
    }
    if (this._pressKind === 'col-resize') {
      this._updateColResizeAtClient(e.clientX, e.clientY);
      this._updateEdgeScroll();
      return;
    }
    if (this._pressKind === 'col-reorder') {
      this._handleColReorderMove(e, dx, dy);
      this._updateEdgeScroll();
      return;
    }
    if (
      this._pressKind === 'node' ||
      this._pressKind === 'cell' ||
      this._pressKind === 'comment'
    ) {
      this._handleSelectionDragMove(e, dx, dy);
      this._updateEdgeScroll();
    }
  };

  private readonly _onPointerDown = (e: PointerEvent): void => {
    if (isIgnoredControlTarget(e.target)) return;
    if (this._mode !== 'idle') return;
    if (e.button !== 0) return;

    const world = this.clientToWorld(e.clientX, e.clientY);
    this._pressStartX = e.clientX;
    this._pressStartY = e.clientY;
    this._pressStartWorld = { x: world.x, y: world.y };
    this._lastPointerClientX = e.clientX;
    this._lastPointerClientY = e.clientY;

    const range = this._getRangeVisual();
    const layout = this._getLayout();
    const camera = this._getCamera();

    const handleHit = this._hitTestHandlesIfAllowed(world.x, world.y, range, camera);
    if (handleHit !== null) {
      if (handleHit.kind === 'scaler-right') {
        const scalableIds = collectScalableNodeIds(range, layout);
        if (scalableIds.length > 0) {
          const firstId = scalableIds[0];
          const firstBox =
            firstId !== undefined ? layout.getBox(firstId) : undefined;
          if (firstBox !== undefined) {
            const baseCols = Math.max(
              1,
              firstBox.columns ?? firstBox.descriptor.columns ?? 1,
            );
            const stepPx = this._computeScalerStepPx(
              firstBox,
              baseCols,
              safeZoom(camera),
            );

            this._mode = 'pressing';
            this._pressKind = 'scaler';
            this._scalableIds = scalableIds;
            this._baseCols = baseCols;
            this._scalerStepPx = stepPx;
            this._lastDeltaCols = 0;
            this._lastPreviewCols = baseCols;
            this._setActiveHandle('scaler-right');
            this._host.style.cursor = 'ew-resize';
            this._capturePointer(e.pointerId);
            this._attachKeydownListener();
            e.preventDefault?.();
            return;
          }
        }
      } else if (isEdgeHandle(handleHit.kind)) {
        this._mode = 'pressing';
        this._pressKind = 'edge';
        this._edgeHandle = handleHit.kind;
        this._edgeNodeIds = range !== null ? range.nodeIds.slice() : [];
        this._setActiveHandle(handleHit.kind);
        this._host.style.cursor = 'pointer';
        this._capturePointer(e.pointerId);
        e.preventDefault?.();
        return;
      }
      // Corner handles fall through to layout hit-testing.
    }

    let target = layout.hitTest(world.x, world.y, camera);
    if (target.kind === 'node') {
      target = this._applyPointerDownSeamGuard(
        target,
        world.x,
        world.y,
        camera,
      );
    }

    // Shift+Click on a DataTable sub-hit extends node range to the table node.
    if (e.shiftKey) {
      const currentSel = this._getSelection();
      if (currentSel !== null && currentSel.type === 'nodes') {
        let focusId: NodeId | null = null;
        if (
          target.kind === 'cell' ||
          target.kind === 'table-header' ||
          target.kind === 'table-summary' ||
          target.kind === 'extra-badge' ||
          target.kind === 'table-col-resize'
        ) {
          focusId = target.tableId;
        } else if (target.kind === 'drill-down') {
          focusId = target.nodeId;
        }
        if (focusId !== null) {
          this._emitSelection(
            computeCommonAncestorNodeSelection(
              this._getReader(),
              currentSel.anchorId,
              focusId,
            ),
          );
          return;
        }
      }
    }

    switch (target.kind) {
      case 'table-col-resize': {
        const tableBox = layout.getBox(target.tableId);
        const region = this._getTableRegionLike(layout, target.tableId);
        const stickyGeom = this._getStickyTableGeometry(target.tableId, camera);
        let guideY1: number;
        let guideY2: number;
        if (region !== undefined) {
          guideY1 = target.rect.y;
          const dataBottom =
            region.visibleRowCount > 0
              ? region.rowsStartY +
                Math.max(0, region.visibleRowCount - 1) * region.rowStepY +
                (region.rowHeight ?? region.rowStepY)
              : (region.rect?.y ?? guideY1) +
                (region.headerHeight ?? target.rect.height);
          guideY2 = region.footerRect
            ? region.footerRect.y + region.footerRect.height
            : dataBottom;
        } else {
          const guideRect = tableBox?.rect ?? target.rect;
          guideY1 = guideRect.y;
          guideY2 = guideRect.y + guideRect.height;
        }
        this._mode = 'pressing';
        this._pressKind = 'col-resize';
        this._pressTarget = target;
        this._colResizeState = {
          tableId: target.tableId,
          colKey: target.colKey,
          colIndex: target.colIndex,
          startWidth: target.currentWidth,
          minWidth: target.minWidth,
          maxWidth: target.maxWidth,
          previewWidth: target.currentWidth,
          startEdgeX: target.rect.x + target.rect.width / 2,
          startWorldX: world.x,
          isFrozenCol:
            stickyGeom?.isLeftFrozen === true &&
            target.colIndex < stickyGeom.frozenColCount,
          guideY1,
          guideY2,
        };
        this._host.style.cursor = 'col-resize';
        this._capturePointer(e.pointerId);
        this._attachKeydownListener();
        e.preventDefault?.();
        return;
      }
      case 'table-header': {
        const region = this._getTableRegionLike(layout, target.tableId);
        if (region !== undefined) {
          const columns = region.columns;
          let normalCount = 0;
          while (normalCount < columns.length) {
            const col = columns[normalCount];
            if (col === undefined || isExtraColumn(col)) break;
            normalCount += 1;
          }
          let pinnedCount = 0;
          for (let i = 0; i < normalCount; i++) {
            const col = columns[i];
            if (col !== undefined && col.pinned === 'left') {
              pinnedCount += 1;
            } else {
              break;
            }
          }
          const fromIndex = columns.findIndex(
            (col) => col.key === target.colKey,
          );
          const draggable =
            fromIndex >= pinnedCount &&
            fromIndex < normalCount &&
            normalCount - pinnedCount >= 2;
          if (draggable) {
            const col = columns[fromIndex];
            if (col !== undefined) {
              this._mode = 'pressing';
              this._pressKind = 'col-reorder';
              this._pressTarget = target;
              this._colReorderState = {
                tableId: target.tableId,
                colKey: target.colKey,
                title: col.title,
                fromIndex,
                minSlot: pinnedCount,
                maxSlot: normalCount,
                sourceHeaderRect: target.rect,
                grabOffsetX: world.x - target.rect.x,
                targetSlot: fromIndex,
              };
              this._host.style.cursor = 'pointer';
              this._capturePointer(e.pointerId);
              this._attachKeydownListener();
              e.preventDefault?.();
              return;
            }
          }
        }
        this._mode = 'pressing';
        this._pressKind = 'action';
        this._actionTarget = target;
        return;
      }
      case 'extra-badge':
      case 'drill-down':
      case 'fold-toggle':
      case 'table-summary':
      case 'sticky-ancestor': {
        this._mode = 'pressing';
        this._pressKind = 'action';
        this._actionTarget = target;
        return;
      }
      case 'node': {
        const currentSel = this._getSelection();
        const reader = this._getReader();
        let effectiveNodeId = target.nodeId;
        if (
          e.shiftKey &&
          currentSel !== null &&
          currentSel.type === 'nodes' &&
          isStrictAncestor(reader, target.nodeId, currentSel.anchorId) &&
          this._isInsideContainerInnerRect(
            layout,
            target.nodeId,
            world.x,
            world.y,
            target.rect,
          )
        ) {
          const nearest = layout.hitTestNearestNode?.(
            world.x,
            world.y,
            camera,
            { mode: 'drag' },
          );
          if (nearest !== null && nearest !== undefined) {
            effectiveNodeId = nearest.nodeId;
          }
        }
        const resolvedTarget: HitTarget =
          effectiveNodeId === target.nodeId
            ? target
            : {
                ...target,
                nodeId: effectiveNodeId,
                rect: layout.getBox(effectiveNodeId)?.rect ?? target.rect,
              };
        let nextSel: NodeSelection;
        if (
          e.shiftKey &&
          currentSel !== null &&
          currentSel.type === 'nodes'
        ) {
          nextSel = computeCommonAncestorNodeSelection(
            reader,
            currentSel.anchorId,
            effectiveNodeId,
          );
        } else {
          nextSel = singleNodeSelection(effectiveNodeId);
        }
        const wasArmed =
          !e.shiftKey &&
          this._isHostFocused() &&
          this._isTargetSoleSelected(resolvedTarget, currentSel) &&
          this._isEditing?.() !== true;
        this._emitSelection(nextSel);
        this._wasArmedOnDown = wasArmed;
        this._mode = 'pressing';
        this._pressKind = 'node';
        this._anchorNodeId = nextSel.anchorId;
        this._pressTarget = resolvedTarget;
        this._capturePointer(e.pointerId);
        return;
      }
      case 'comment': {
        const currentSel = this._getSelection();
        const reader = this._getReader();
        if (
          e.shiftKey &&
          currentSel !== null &&
          currentSel.type === 'nodes'
        ) {
          const anchorId = currentSel.anchorId;
          let focusId = target.ownerNodeId;
          if (isStrictAncestor(reader, target.ownerNodeId, anchorId)) {
            const nearest = layout.hitTestNearestNode?.(
              world.x,
              world.y,
              camera,
              { mode: 'drag' },
            );
            focusId = nearest?.nodeId ?? target.ownerNodeId;
          }
          this._emitSelection(
            computeCommonAncestorNodeSelection(reader, anchorId, focusId),
          );
          return;
        }
        const wasArmed =
          currentSel !== null &&
          currentSel.type === 'nodes' &&
          currentSel.nodeIds.length === 1 &&
          currentSel.nodeIds[0] === target.ownerNodeId;
        this._emitSelection(singleNodeSelection(target.ownerNodeId));
        this._wasArmedOnDown = wasArmed;
        this._mode = 'pressing';
        this._pressKind = 'comment';
        this._pressTarget = target;
        this._pressCommentArmed = wasArmed;
        this._anchorNodeId = target.ownerNodeId;
        this._capturePointer(e.pointerId);
        return;
      }
      case 'cell': {
        const focusCoord = cellCoordFromTarget(target);
        const currentSel = this._getSelection();
        let nextSel: CellSelection;
        if (
          e.shiftKey &&
          currentSel !== null &&
          currentSel.type === 'cells' &&
          currentSel.containerId === target.tableId
        ) {
          nextSel = {
            type: 'cells',
            containerId: target.tableId,
            anchor: currentSel.anchor,
            focus: focusCoord,
          };
        } else {
          nextSel = {
            type: 'cells',
            containerId: target.tableId,
            anchor: focusCoord,
            focus: focusCoord,
          };
        }
        const wasArmed =
          !e.shiftKey &&
          this._isHostFocused() &&
          this._isTargetSoleSelected(target, currentSel) &&
          this._isEditing?.() !== true;
        this._emitSelection(nextSel);
        this._wasArmedOnDown = wasArmed;
        this._mode = 'pressing';
        this._pressKind = 'cell';
        this._anchorTableId = target.tableId;
        this._anchorCell = nextSel.anchor;
        this._pressTarget = target;
        this._capturePointer(e.pointerId);
        return;
      }
      case 'none': {
        const currentSel = this._getSelection();
        if (currentSel !== null) {
          this._emitSelection(null);
        }
        this._mode = 'pressing';
        this._pressKind = 'none';
        return;
      }
      default:
        return;
    }
  };

  private readonly _onPointerUp = (e: PointerEvent): void => {
    if (this._mode === 'idle') return;
    this._stopEdgeScroll();
    this._releasePointer(e.pointerId);

    const modeAtUp = this._mode;
    if (modeAtUp === 'dragging-scaler') {
      this._callbacks.onColumnScaleCommit?.(
        this._scalableIds,
        this._lastPreviewCols,
      );
    } else if (modeAtUp === 'dragging-col-resize') {
      const state = this._colResizeState;
      if (state !== null) {
        this._callbacks.onTableColumnResizeCommit?.(
          state.tableId,
          state.colKey,
          state.previewWidth,
        );
      }
      this._setColResizeGuide(null);
    } else if (modeAtUp === 'dragging-col-reorder') {
      const state = this._colReorderState;
      if (
        state !== null &&
        state.targetSlot !== state.fromIndex &&
        state.targetSlot !== state.fromIndex + 1
      ) {
        const toIndex =
          state.targetSlot > state.fromIndex
            ? state.targetSlot - 1
            : state.targetSlot;
        this._callbacks.onTableColumnReorder?.(
          state.tableId,
          state.colKey,
          state.fromIndex,
          toIndex,
        );
      }
      this._setColReorderGuide(null);
    } else if (modeAtUp === 'pressing') {
      switch (this._pressKind) {
        case 'edge': {
          if (this._edgeHandle !== null) {
            this._callbacks.onEdgeCollapse?.(
              this._edgeHandle,
              this._edgeNodeIds,
            );
          }
          break;
        }
        case 'col-reorder': {
          const state = this._colReorderState;
          if (state !== null) {
            const withinTolerance =
              Math.hypot(
                e.clientX - this._pressStartX,
                e.clientY - this._pressStartY,
              ) < this._dragThresholdPx;
            if (withinTolerance) {
              this._callbacks.onTableHeaderClick?.(
                state.tableId,
                state.colKey,
                state.sourceHeaderRect,
              );
            }
          }
          break;
        }
        case 'comment': {
          const target = this._pressTarget;
          const withinTolerance =
            Math.hypot(
              e.clientX - this._pressStartX,
              e.clientY - this._pressStartY,
            ) < this._dragThresholdPx;
          if (
            withinTolerance &&
            target !== null &&
            target.kind === 'comment'
          ) {
            const now = Date.now();
            const last = this._lastClick;
            if (
              last !== null &&
              now - last.time <= this._doubleClickMs &&
              Math.hypot(e.clientX - last.x, e.clientY - last.y) <=
                DOUBLE_CLICK_DISTANCE_PX &&
              hitTargetsSame(last.target, target)
            ) {
              this._lastClick = null;
              this._lastDblClickHandledAt = now;
              if (this._callbacks.onCommentDoubleClick !== undefined) {
                this._callbacks.onCommentDoubleClick(target);
              } else {
                this._callbacks.onDoubleClick?.(target);
              }
            } else {
              this._lastClick = {
                time: now,
                x: e.clientX,
                y: e.clientY,
                target,
              };
              this._callbacks.onCommentClick?.(target, {
                armed: this._pressCommentArmed,
                altKey: Boolean(e.altKey),
              });
            }
          }
          break;
        }
        case 'col-resize': {
          const target = this._pressTarget;
          if (target !== null && target.kind === 'table-col-resize') {
            const now = Date.now();
            const last = this._lastClick;
            if (
              last !== null &&
              now - last.time <= this._doubleClickMs &&
              Math.hypot(e.clientX - last.x, e.clientY - last.y) <=
                DOUBLE_CLICK_DISTANCE_PX &&
              hitTargetsSame(last.target, target)
            ) {
              this._lastClick = null;
              this._lastDblClickHandledAt = now;
              this._callbacks.onTableColumnAutoFit?.(
                target.tableId,
                target.colKey,
              );
            } else {
              this._lastClick = {
                time: now,
                x: e.clientX,
                y: e.clientY,
                target,
              };
            }
          }
          break;
        }
        case 'action': {
          const action = this._actionTarget;
          if (action !== null) {
            if (action.kind === 'table-header') {
              this._callbacks.onTableHeaderClick?.(
                action.tableId,
                action.colKey,
                action.rect,
              );
            } else if (action.kind === 'extra-badge') {
              this._callbacks.onExtraBadgeClick?.(
                action.tableId,
                action.rowId,
                action.rect,
              );
            } else if (action.kind === 'drill-down') {
              this._callbacks.onDrillDown?.(action.nodeId);
            } else if (action.kind === 'fold-toggle') {
              const withinTolerance =
                Math.hypot(
                  e.clientX - this._pressStartX,
                  e.clientY - this._pressStartY,
                ) <= this._dragThresholdPx;
              if (withinTolerance) {
                this._callbacks.onFoldToggle?.(
                  action.nodeId,
                  !action.collapsed,
                  Boolean(e.altKey),
                );
              }
            } else if (action.kind === 'table-summary') {
              this._callbacks.onTableSummaryClick?.(
                action.tableId,
                action.colKey,
                action.rect,
              );
            } else if (action.kind === 'sticky-ancestor') {
              this._callbacks.onStickyAncestorClick?.(
                action.nodeId,
                action.rect,
              );
            }
          }
          break;
        }
        case 'node':
        case 'cell': {
          this._handlePressReleaseClick(e);
          break;
        }
        case 'scaler':
        case 'none':
        case null:
          break;
      }
    }

    this._mode = 'idle';
    this._pressKind = null;
    this._setActiveHandle(null);
    this._setScalerBadge(undefined);
    this._clearPressState();

    const world = this.clientToWorld(e.clientX, e.clientY);
    this._updateHover(world.x, world.y);
  };

  private readonly _onPointerCancel = (e: PointerEvent): void => {
    this._stopEdgeScroll();
    this._releasePointer(e.pointerId);

    const state = this._colResizeState;
    if (
      state !== null &&
      (this._mode === 'dragging-col-resize' ||
        this._pressKind === 'col-resize')
    ) {
      this._callbacks.onTableColumnResizeCancel?.(
        state.tableId,
        state.colKey,
      );
    }
    if (
      (this._mode === 'dragging-scaler' || this._pressKind === 'scaler') &&
      this._scalableIds.length > 0
    ) {
      this._callbacks.onColumnScaleCancel?.(this._scalableIds);
    }
    if (
      this._mode === 'dragging-col-reorder' ||
      this._pressKind === 'col-reorder'
    ) {
      this._setColReorderGuide(null);
    }

    this._mode = 'idle';
    this._pressKind = null;
    this._setActiveHandle(null);
    this._setScalerBadge(undefined);
    this._clearPressState();
    this._host.style.cursor = 'default';
  };

  private readonly _onLostPointerCapture = (): void => {
    this._stopEdgeScroll();
  };

  private readonly _onPointerLeave = (): void => {
    if (this._mode !== 'idle' || this._isPanning?.() === true) return;
    this._setHoveredHandle(null);
    this._setHoveredFoldNodeId(null);
    this._setHoveredComment(null);
    this._host.style.cursor = 'default';
  };

  private readonly _onDblClick = (e: MouseEvent): void => {
    if (isIgnoredControlTarget(e.target)) return;
    const now = Date.now();
    if (now - this._lastDblClickHandledAt < this._doubleClickMs) {
      return;
    }

    const world = this.clientToWorld(e.clientX, e.clientY);
    const range = this._getRangeVisual();
    const camera = this._getCamera();
    const handleHit = this._hitTestHandlesIfAllowed(
      world.x,
      world.y,
      range,
      camera,
    );
    if (
      handleHit !== null &&
      (isEdgeHandle(handleHit.kind) || handleHit.kind === 'scaler-right')
    ) {
      return;
    }

    const target = this._getLayout().hitTest(world.x, world.y, camera);
    if (target.kind === 'node') {
      const box = this._getLayout().getBox(target.nodeId);
      if (
        box?.descriptor.collapsed === true &&
        this._callbacks.onFoldToggle !== undefined
      ) {
        this._lastDblClickHandledAt = now;
        this._callbacks.onFoldToggle(target.nodeId, false, Boolean(e.altKey));
        return;
      }
    }
    if (target.kind === 'node' || target.kind === 'cell') {
      this._lastDblClickHandledAt = now;
      this._callbacks.onDoubleClick?.(target);
    } else if (target.kind === 'comment') {
      this._lastDblClickHandledAt = now;
      if (this._callbacks.onCommentDoubleClick !== undefined) {
        this._callbacks.onCommentDoubleClick(target);
      } else {
        this._callbacks.onDoubleClick?.(target);
      }
    } else if (target.kind === 'table-col-resize') {
      this._lastDblClickHandledAt = now;
      this._callbacks.onTableColumnAutoFit?.(target.tableId, target.colKey);
    }
  };

  private readonly _onContextMenu = (e: MouseEvent): void => {
    if (isIgnoredControlTarget(e.target)) return;
    e.preventDefault?.();

    const world = this.clientToWorld(e.clientX, e.clientY);
    const range = this._getRangeVisual();
    const camera = this._getCamera();
    const handleHit = this._hitTestHandlesIfAllowed(
      world.x,
      world.y,
      range,
      camera,
    );
    if (handleHit !== null) {
      const nodeIds = range !== null ? range.nodeIds : [];
      this._callbacks.onContextMenu?.(e.clientX, e.clientY, {
        kind: 'handle',
        handle: handleHit.kind,
        nodeIds,
      });
      return;
    }

    const layout = this._getLayout();
    const target = layout.hitTest(world.x, world.y, camera);
    const currentSel = this._getSelection();

    if (target.kind === 'node') {
      const inside =
        currentSel !== null &&
        ((currentSel.type === 'nodes' &&
          (currentSel.nodeIds.includes(target.nodeId) ||
            currentSel.anchorId === target.nodeId ||
            currentSel.focusId === target.nodeId)) ||
          (currentSel.type === 'text' && currentSel.nodeId === target.nodeId));
      if (!inside) {
        this._emitSelection(singleNodeSelection(target.nodeId));
      }
    } else if (target.kind === 'comment') {
      const ownerId = target.ownerNodeId;
      const inside =
        currentSel !== null &&
        ((currentSel.type === 'nodes' &&
          (currentSel.nodeIds.includes(ownerId) ||
            currentSel.anchorId === ownerId ||
            currentSel.focusId === ownerId)) ||
          (currentSel.type === 'text' && currentSel.nodeId === ownerId));
      if (!inside) {
        this._emitSelection(singleNodeSelection(ownerId));
      }
    } else if (target.kind === 'cell') {
      const inside = this._isCellInsideSelection(
        target.tableId,
        target.rowId,
        target.colKey,
        currentSel,
      );
      if (!inside) {
        const coord = cellCoordFromTarget(target);
        this._emitSelection({
          type: 'cells',
          containerId: target.tableId,
          anchor: coord,
          focus: coord,
        });
      }
    }

    this._callbacks.onContextMenu?.(e.clientX, e.clientY, target);
  };

  constructor(options: PointerControllerOptions) {
    this._host = options.host;
    this._getCamera = options.getCamera;
    this._getLayout = options.getLayout;
    this._getReader = options.getReader;
    this._getSelection = options.getSelection;
    this._getRangeVisual = options.getRangeVisual;
    this._callbacks = options.callbacks;
    this._dragThresholdPx =
      options.dragThresholdPx ?? DEFAULT_DRAG_THRESHOLD_PX;
    this._defaultColumnStepPx =
      options.defaultColumnStepPx ?? DEFAULT_COLUMN_STEP_PX;
    this._doubleClickMs = options.doubleClickMs ?? DEFAULT_DOUBLE_CLICK_MS;
    this._isEditing = options.isEditing;
    this._isPanning = options.isPanning;
    this._scrollBy = options.scrollBy;
    this._getSafeInsets = options.getSafeInsets;
    this._getStickyState = options.getStickyState;

    this._host.addEventListener('pointermove', this._onPointerMove);
    this._host.addEventListener('pointerdown', this._onPointerDown);
    this._host.addEventListener('pointerup', this._onPointerUp);
    this._host.addEventListener('pointercancel', this._onPointerCancel);
    this._host.addEventListener(
      'lostpointercapture',
      this._onLostPointerCapture,
    );
    this._host.addEventListener('pointerleave', this._onPointerLeave);
    this._host.addEventListener('dblclick', this._onDblClick);
    this._host.addEventListener('contextmenu', this._onContextMenu);
  }

  get mode(): PointerMode {
    return this._mode;
  }

  get hoveredHandle(): HandleKind | null {
    return this._hoveredHandle;
  }

  get hoveredFoldNodeId(): NodeId | null {
    return this._hoveredFoldNodeId;
  }

  get activeHandle(): HandleKind | null {
    return this._activeHandle;
  }

  get scalerBadge(): string | undefined {
    return this._scalerBadge;
  }

  get colResizeGuide(): ColResizeGuide | null {
    return this._colResizeGuide;
  }

  get colReorderGuide(): ColReorderGuide | null {
    return this._colReorderGuide;
  }

  get hoveredComment(): CommentTargetKey | null {
    return this._hoveredComment;
  }

  cancelActiveDrag(): boolean {
    const mode = this._mode;
    const pressKind = this._pressKind;
    const active =
      mode === 'dragging-select' ||
      mode === 'dragging-scaler' ||
      mode === 'dragging-col-resize' ||
      mode === 'dragging-col-reorder' ||
      (mode === 'pressing' &&
        (pressKind === 'col-reorder' ||
          pressKind === 'col-resize' ||
          pressKind === 'scaler'));
    if (!active) return false;

    const colResizeState = this._colResizeState;
    if (
      colResizeState !== null &&
      (mode === 'dragging-col-resize' || pressKind === 'col-resize')
    ) {
      this._callbacks.onTableColumnResizeCancel?.(
        colResizeState.tableId,
        colResizeState.colKey,
      );
    }
    if (
      (mode === 'dragging-scaler' || pressKind === 'scaler') &&
      this._scalableIds.length > 0
    ) {
      this._callbacks.onColumnScaleCancel?.(this._scalableIds);
    }
    const isReorder =
      mode === 'dragging-col-reorder' || pressKind === 'col-reorder';

    this._stopEdgeScroll();
    if (this._capturedPointerId !== null) {
      this._releasePointer(this._capturedPointerId);
    }
    this._mode = 'idle';
    this._pressKind = null;
    this._setActiveHandle(null);
    this._setScalerBadge(undefined);
    this._setColResizeGuide(null);
    if (isReorder) {
      this._setColReorderGuide(null);
    }
    this._clearPressState();
    this._emitOverlayChange();
    this._host.style.cursor = 'default';
    const world = this.clientToWorld(
      this._lastPointerClientX,
      this._lastPointerClientY,
    );
    this._updateHover(world.x, world.y);
    return true;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._stopEdgeScroll();
    this._detachKeydownListener();

    this._host.removeEventListener('pointermove', this._onPointerMove);
    this._host.removeEventListener('pointerdown', this._onPointerDown);
    this._host.removeEventListener('pointerup', this._onPointerUp);
    this._host.removeEventListener('pointercancel', this._onPointerCancel);
    this._host.removeEventListener(
      'lostpointercapture',
      this._onLostPointerCapture,
    );
    this._host.removeEventListener('pointerleave', this._onPointerLeave);
    this._host.removeEventListener('dblclick', this._onDblClick);
    this._host.removeEventListener('contextmenu', this._onContextMenu);

    this._mode = 'idle';
    this._pressKind = null;
    this._hoveredHandle = null;
    this._hoveredFoldNodeId = null;
    this._hoveredComment = null;
    this._activeHandle = null;
    this._scalerBadge = undefined;
    this._colReorderGuide = null;
    this._colReorderState = null;
    this._clearPressState();
    this._host.style.cursor = 'default';
  }

  clientToWorld(clientX: number, clientY: number): Point {
    const camera = this._getCamera();
    const zoom = safeZoom(camera);
    const rect = this._host.getBoundingClientRect();
    const x = camera.x + (clientX - rect.left) / zoom;
    const y = camera.y + (clientY - rect.top) / zoom;
    return { x, y };
  }

  private _hitTestHandlesIfAllowed(
    worldX: number,
    worldY: number,
    range: OverlayRangeVisual | null,
    camera: FrameCamera,
  ): HandleGeometry | null {
    if (this._isEditing?.() === true) return null;
    return hitTestHandles(worldX, worldY, range, camera);
  }

  private _isHostFocused(): boolean {
    const doc = this._host.ownerDocument;
    if (doc !== null && doc !== undefined && 'activeElement' in doc) {
      return doc.activeElement === this._host;
    }
    return false;
  }

  private _isTargetSoleSelected(
    target: HitTarget,
    selection: SemanticSelection | null,
  ): boolean {
    if (selection === null) return false;
    if (target.kind === 'node') {
      return (
        selection.type === 'nodes' &&
        selection.nodeIds.length === 1 &&
        selection.nodeIds[0] === target.nodeId
      );
    }
    if (target.kind === 'cell') {
      return (
        selection.type === 'cells' &&
        selection.containerId === target.tableId &&
        selection.anchor.rowId === target.rowId &&
        selection.anchor.colKey === target.colKey &&
        selection.focus.rowId === target.rowId &&
        selection.focus.colKey === target.colKey
      );
    }
    return false;
  }

  private _updateHover(worldX: number, worldY: number): void {
    const range = this._getRangeVisual();
    const camera = this._getCamera();
    const handleHit = this._hitTestHandlesIfAllowed(
      worldX,
      worldY,
      range,
      camera,
    );

    if (handleHit !== null) {
      this._setHoveredFoldNodeId(null);
      this._setHoveredComment(null);
      this._setHoveredHandle(handleHit.kind);
      this._host.style.cursor = handleHit.cursor;
      return;
    }

    this._setHoveredHandle(null);
    const layout = this._getLayout();
    const target = layout.hitTest(worldX, worldY, camera);
    if (target.kind === 'comment') {
      this._setHoveredFoldNodeId(null);
      this._setHoveredComment({
        ownerNodeId: target.ownerNodeId,
        placement: target.placement,
      });
      this._host.style.cursor = target.isTruncated
        ? 'pointer'
        : target.editable
          ? 'text'
          : 'default';
      return;
    }
    this._setHoveredComment(null);
    if (target.kind === 'fold-toggle') {
      this._host.style.cursor = 'pointer';
      this._setHoveredFoldNodeId(target.nodeId);
    } else if (
      target.kind === 'node' &&
      layout.getBox(target.nodeId)?.descriptor.collapsed === true
    ) {
      this._host.style.cursor = 'pointer';
      this._setHoveredFoldNodeId(target.nodeId);
    } else {
      this._setHoveredFoldNodeId(null);
      if (target.kind === 'table-col-resize') {
        this._host.style.cursor = 'col-resize';
      } else if (
        target.kind === 'table-header' ||
        target.kind === 'extra-badge' ||
        target.kind === 'drill-down' ||
        target.kind === 'table-summary' ||
        target.kind === 'sticky-ancestor'
      ) {
        this._host.style.cursor = 'pointer';
      } else {
        this._host.style.cursor = 'default';
      }
    }
  }

  private _setHoveredHandle(next: HandleKind | null): void {
    if (this._hoveredHandle === next) return;
    this._hoveredHandle = next;
    this._callbacks.onHoverHandleChange?.(next);
    this._emitOverlayChange();
  }

  private _setHoveredFoldNodeId(next: NodeId | null): void {
    if (this._hoveredFoldNodeId === next) return;
    this._hoveredFoldNodeId = next;
    this._callbacks.onHoverFoldChange?.(next);
    this._emitOverlayChange();
  }

  private _setHoveredComment(next: CommentTargetKey | null): void {
    const current = this._hoveredComment;
    if (current === null && next === null) return;
    if (
      current !== null &&
      next !== null &&
      current.ownerNodeId === next.ownerNodeId &&
      current.placement === next.placement
    ) {
      return;
    }
    this._hoveredComment = next;
    this._callbacks.onHoverCommentChange?.(next);
    this._emitOverlayChange();
  }

  private _setActiveHandle(next: HandleKind | null): void {
    if (this._activeHandle === next) return;
    this._activeHandle = next;
    this._callbacks.onActiveHandleChange?.(next);
    this._emitOverlayChange();
  }

  private _setScalerBadge(next: string | undefined): void {
    if (this._scalerBadge === next) return;
    this._scalerBadge = next;
    this._callbacks.onScalerBadgeChange?.(next);
    this._emitOverlayChange();
  }

  private _setColResizeGuide(next: ColResizeGuide | null): void {
    const current = this._colResizeGuide;
    if (current === next) return;
    if (
      current !== null &&
      next !== null &&
      current.x === next.x &&
      current.y1 === next.y1 &&
      current.y2 === next.y2
    ) {
      return;
    }
    this._colResizeGuide = next;
    this._callbacks.onColResizeGuideChange?.(next);
    this._emitOverlayChange();
  }

  private _setColReorderGuide(next: ColReorderGuide | null): void {
    if (this._colReorderGuide === next) return;
    this._colReorderGuide = next;
    this._callbacks.onColReorderGuideChange?.(next);
    this._emitOverlayChange();
  }

  private _emitOverlayChange(): void {
    const snapshot: PointerOverlaySnapshot = {
      hoveredHandle: this._hoveredHandle,
      activeHandle: this._activeHandle,
      ...(this._scalerBadge !== undefined
        ? { scalerBadge: this._scalerBadge }
        : {}),
      ...(this._colResizeGuide !== null
        ? { colResizeGuide: this._colResizeGuide }
        : {}),
      ...(this._colReorderGuide !== null
        ? { colReorderGuide: this._colReorderGuide }
        : {}),
      ...(this._hoveredComment !== null
        ? { hoveredComment: this._hoveredComment }
        : {}),
      hoveredFoldNodeId: this._hoveredFoldNodeId,
    };
    this._callbacks.onOverlayChange?.(snapshot);
  }

  private _emitSelection(next: SemanticSelection | null): void {
    const current = this._getSelection();
    if (selectionEquals(current, next)) return;
    this._callbacks.onSelectionChange?.(next);
  }

  private _computeScalerStepPx(
    firstBox: LayoutNodeBox,
    baseCols: number,
    zoom: number,
  ): number {
    const fallback =
      this._defaultColumnStepPx > 0 &&
      Number.isFinite(this._defaultColumnStepPx)
        ? this._defaultColumnStepPx
        : DEFAULT_COLUMN_STEP_PX;
    const layout = this._getLayout();
    const descriptorChildren = firstBox.descriptor.children;
    const childIds: readonly NodeId[] =
      descriptorChildren !== undefined && descriptorChildren.length > 0
        ? descriptorChildren
        : [...this._getReader().childrenOf(firstBox.nodeId)];

    const boxes: Array<{ readonly x: number; readonly y: number; readonly width: number }> = [];
    const limit = Math.min(baseCols, childIds.length);
    for (let i = 0; i < limit; i++) {
      const childId = childIds[i];
      if (childId === undefined) continue;
      const box = layout.getBox(childId);
      if (box !== undefined) {
        boxes.push({
          x: box.rect.x,
          y: box.rect.y,
          width: box.rect.width,
        });
      }
    }

    if (boxes.length === 0) return fallback;
    const first = boxes[0];
    if (first === undefined) return fallback;
    const firstRow = boxes.filter((box) => Math.abs(box.y - first.y) <= 2);

    let avgWorld = 0;
    if (firstRow.length >= 2) {
      const last = firstRow[firstRow.length - 1];
      if (last !== undefined) {
        avgWorld = (last.x + last.width - first.x) / firstRow.length;
      }
    } else if (firstRow.length === 1) {
      avgWorld = first.width;
    }

    if (avgWorld > 0 && Number.isFinite(avgWorld)) {
      const computed = Math.max(16, avgWorld * zoom);
      if (Number.isFinite(computed) && computed > 0) {
        return computed;
      }
    }
    return fallback;
  }

  private _resolveDocument(): Document | null {
    const doc = this._host.ownerDocument;
    if (
      doc !== null &&
      doc !== undefined &&
      typeof (doc as unknown as { addEventListener?: unknown }).addEventListener ===
        'function'
    ) {
      return doc;
    }
    const globalDoc = (globalThis as { readonly document?: Document }).document;
    if (
      globalDoc !== undefined &&
      typeof globalDoc.addEventListener === 'function'
    ) {
      return globalDoc;
    }
    return null;
  }

  private _attachKeydownListener(): void {
    if (this._keydownDoc !== null) return;
    const doc = this._resolveDocument();
    if (doc === null) return;
    this._keydownDoc = doc;
    doc.addEventListener(
      'keydown',
      this._onKeyDown as unknown as EventListener,
    );
  }

  private _detachKeydownListener(): void {
    const doc = this._keydownDoc;
    if (doc === null) return;
    this._keydownDoc = null;
    doc.removeEventListener(
      'keydown',
      this._onKeyDown as unknown as EventListener,
    );
  }

  private _getStickyTableGeometry(
    tableId: NodeId,
    camera: FrameCamera,
  ): StickyTableGeometry | undefined {
    if (this._getStickyState !== undefined) {
      return this._getStickyState()?.tables.get(tableId);
    }
    const layout = this._getLayout();
    if (layout instanceof LayoutArena) {
      return solveStickyLayout(layout, camera).tables.get(tableId);
    }
    return undefined;
  }

  private _nodeHasChildren(nodeId: NodeId): boolean {
    const reader = this._getReader();
    try {
      if (
        typeof reader.childCount === 'function' &&
        reader.childCount(nodeId) > 0
      ) {
        return true;
      }
    } catch {
      // Fall through to layout child inspection.
    }
    const layout = this._getLayout();
    if (layout instanceof LayoutArena) {
      return layout.getChildren(nodeId).length > 0;
    }
    return false;
  }

  private _applyPointerDownSeamGuard(
    target: Extract<HitTarget, { readonly kind: 'node' }>,
    worldX: number,
    worldY: number,
    camera: FrameCamera,
  ): HitTarget {
    if (!this._nodeHasChildren(target.nodeId)) return target;
    const layout = this._getLayout();
    if (layout.hitTestNearestNode === undefined) return target;
    const nearest = layout.hitTestNearestNode(worldX, worldY, camera, {
      mode: 'seam',
      maxSeamDistanceWorld: 3,
    });
    return nearest ?? target;
  }

  private _isInsideContainerInnerRect(
    layout: LayoutReader,
    nodeId: NodeId,
    worldX: number,
    worldY: number,
    fallbackRect: Rect,
  ): boolean {
    if (!(layout instanceof LayoutArena)) return false;
    const box = layout.getBox(nodeId);
    const rect = box?.rect ?? fallbackRect;
    const insets = layout.getExtras(nodeId)?.decorInsets ?? {
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
    };
    const x0 = rect.x + insets.left;
    const y0 = rect.y + insets.top;
    const x1 = rect.x + rect.width - insets.right;
    const y1 = rect.y + rect.height - insets.bottom;
    return worldX >= x0 && worldX <= x1 && worldY >= y0 && worldY <= y1;
  }

  private _getTableRegionLike(
    layout: LayoutReader,
    tableId: NodeId,
  ): TableRegionLike | undefined {
    const candidate = layout as unknown as {
      getTableRegion?: (id: NodeId) => unknown;
    };
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      typeof candidate.getTableRegion !== 'function'
    ) {
      return undefined;
    }
    try {
      const raw = candidate.getTableRegion(tableId);
      if (raw === null || typeof raw !== 'object') return undefined;
      const maybe = raw as Partial<TableRegionLike>;
      if (
        typeof maybe.visibleRowCount === 'number' &&
        typeof maybe.rowsStartY === 'number' &&
        typeof maybe.rowStepY === 'number' &&
        Array.isArray(maybe.columns) &&
        Array.isArray(maybe.colX) &&
        Array.isArray(maybe.colWidths)
      ) {
        return raw as TableRegionLike;
      }
    } catch {
      // Fall back to box rect bounds.
    }
    return undefined;
  }

  private _isDraggingForEdgeScroll(): boolean {
    if (this._disposed) return false;
    if (
      this._pressKind !== 'node' &&
      this._pressKind !== 'cell' &&
      this._pressKind !== 'comment' &&
      this._pressKind !== 'col-resize' &&
      this._pressKind !== 'col-reorder' &&
      this._pressKind !== 'scaler'
    ) {
      return false;
    }
    return (
      this._mode === 'dragging-select' ||
      this._mode === 'dragging-col-resize' ||
      this._mode === 'dragging-col-reorder' ||
      this._mode === 'dragging-scaler'
    );
  }

  private _computeEdgeScrollVelocity(): { readonly vx: number; readonly vy: number } {
    if (!this._isDraggingForEdgeScroll()) return { vx: 0, vy: 0 };
    if (this._scrollBy === undefined) return { vx: 0, vy: 0 };
    const camera = this._getCamera();
    const zoom = safeZoom(camera);
    const hostRect = this._host.getBoundingClientRect();
    const width = hostRect.width > 0 ? hostRect.width : camera.viewportWidth;
    const height =
      hostRect.height > 0 ? hostRect.height : camera.viewportHeight;
    if (!(width > 0) || !(height > 0)) return { vx: 0, vy: 0 };
    const insets = this._getSafeInsets?.() ?? {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    };
    const leftPx = Math.max(0, (insets.left ?? 0) * zoom);
    const rightPx = Math.max(0, (insets.right ?? 0) * zoom);
    const topPx = Math.max(0, (insets.top ?? 0) * zoom);
    const bottomPx = Math.max(0, (insets.bottom ?? 0) * zoom);
    const px = this._lastPointerClientX - hostRect.left;
    const py = this._lastPointerClientY - hostRect.top;
    const zone = 28;
    const maxSpeed = 18 / zoom;
    const computeAxis = (
      pos: number,
      safeStart: number,
      safeEnd: number,
    ): number => {
      if (safeEnd <= safeStart) return 0;
      if (pos < safeStart + zone) {
        const overshoot = (safeStart + zone - pos) / zone;
        return -Math.min(1, Math.max(0, overshoot)) * maxSpeed;
      }
      if (pos > safeEnd - zone) {
        const overshoot = (pos - (safeEnd - zone)) / zone;
        return Math.min(1, Math.max(0, overshoot)) * maxSpeed;
      }
      return 0;
    };
    let vx = computeAxis(px, leftPx, width - rightPx);
    let vy = computeAxis(py, topPx, height - bottomPx);
    if (this._mode === 'dragging-col-reorder') {
      vy = 0;
    }
    if (
      this._mode === 'dragging-col-resize' &&
      this._colResizeState?.isFrozenCol === true
    ) {
      vx = 0;
    }
    return { vx, vy };
  }

  private _updateEdgeScroll(): void {
    if (this._scrollBy === undefined) return;
    if (!this._isDraggingForEdgeScroll()) {
      this._stopEdgeScroll();
      return;
    }
    const velocity = this._computeEdgeScrollVelocity();
    if (velocity.vx === 0 && velocity.vy === 0) {
      this._stopEdgeScroll();
      return;
    }
    if (this._edgeScrollRaf !== null && this._edgeScrollActive) return;
    this._edgeScrollActive = true;
    const raf = (
      globalThis as unknown as {
        requestAnimationFrame?: (cb: (time: number) => void) => number;
      }
    ).requestAnimationFrame;
    if (typeof raf === 'function') {
      this._edgeScrollUsingTimeout = false;
      this._edgeScrollRaf = raf(() => this._tickEdgeScroll());
    } else {
      this._edgeScrollUsingTimeout = true;
      this._edgeScrollRaf = setTimeout(
        () => this._tickEdgeScroll(),
        16,
      ) as unknown as number;
    }
  }

  private _tickEdgeScroll(): void {
    this._edgeScrollRaf = null;
    if (
      !this._edgeScrollActive ||
      this._disposed ||
      !this._isDraggingForEdgeScroll()
    ) {
      this._edgeScrollActive = false;
      return;
    }
    const velocity = this._computeEdgeScrollVelocity();
    if (velocity.vx === 0 && velocity.vy === 0) {
      this._edgeScrollActive = false;
      return;
    }
    this._scrollBy?.(velocity.vx, velocity.vy);

    if (
      this._pressKind === 'node' ||
      this._pressKind === 'cell' ||
      this._pressKind === 'comment'
    ) {
      const world = this.clientToWorld(
        this._lastPointerClientX,
        this._lastPointerClientY,
      );
      this._applySelectionDragAtWorld(world.x, world.y);
    } else if (this._pressKind === 'col-resize') {
      this._updateColResizeAtClient(
        this._lastPointerClientX,
        this._lastPointerClientY,
      );
    } else if (this._pressKind === 'col-reorder') {
      const world = this.clientToWorld(
        this._lastPointerClientX,
        this._lastPointerClientY,
      );
      this._updateColReorderAtWorld(world.x, world.y);
    } else if (this._pressKind === 'scaler') {
      const camera = this._getCamera();
      const zoom = safeZoom(camera);
      const world = this.clientToWorld(
        this._lastPointerClientX,
        this._lastPointerClientY,
      );
      this._handleScalerMove(
        (world.x - this._pressStartWorld.x) * zoom,
        (world.y - this._pressStartWorld.y) * zoom,
      );
    }

    if (
      !this._edgeScrollActive ||
      this._disposed ||
      !this._isDraggingForEdgeScroll()
    ) {
      this._edgeScrollActive = false;
      return;
    }
    const raf = (
      globalThis as unknown as {
        requestAnimationFrame?: (cb: (time: number) => void) => number;
      }
    ).requestAnimationFrame;
    if (typeof raf === 'function') {
      this._edgeScrollUsingTimeout = false;
      this._edgeScrollRaf = raf(() => this._tickEdgeScroll());
    } else {
      this._edgeScrollUsingTimeout = true;
      this._edgeScrollRaf = setTimeout(
        () => this._tickEdgeScroll(),
        16,
      ) as unknown as number;
    }
  }

  private _stopEdgeScroll(): void {
    this._edgeScrollActive = false;
    const id = this._edgeScrollRaf;
    if (id === null) return;
    this._edgeScrollRaf = null;
    if (this._edgeScrollUsingTimeout) {
      clearTimeout(id);
      return;
    }
    const caf = (
      globalThis as unknown as { cancelAnimationFrame?: (id: number) => void }
    ).cancelAnimationFrame;
    if (typeof caf === 'function') {
      caf(id);
    }
  }

  private _applySelectionDragAtWorld(worldX: number, worldY: number): void {
    const layout = this._getLayout();
    const camera = this._getCamera();
    if (
      (this._pressKind === 'node' || this._pressKind === 'comment') &&
      this._anchorNodeId !== null
    ) {
      const anchorId = this._anchorNodeId;
      const reader = this._getReader();
      const cur = layout.hitTest(worldX, worldY, camera);
      const resolveNearest = (): NodeId | null => {
        const nearest = layout.hitTestNearestNode?.(
          worldX,
          worldY,
          camera,
          { mode: 'drag' },
        );
        return nearest?.nodeId ?? null;
      };
      let focusId: NodeId | null = null;
      switch (cur.kind) {
        case 'sticky-ancestor':
          return;
        case 'cell':
        case 'table-header':
        case 'table-col-resize':
        case 'table-summary':
        case 'extra-badge':
          focusId = cur.tableId;
          break;
        case 'drill-down':
          focusId = cur.nodeId;
          break;
        case 'fold-toggle': {
          if (!isStrictAncestor(reader, cur.nodeId, anchorId)) {
            focusId = cur.nodeId;
          } else {
            const nearest = resolveNearest();
            if (nearest === null) return;
            focusId = nearest;
          }
          break;
        }
        case 'comment': {
          if (!isStrictAncestor(reader, cur.ownerNodeId, anchorId)) {
            focusId = cur.ownerNodeId;
          } else {
            const nearest = resolveNearest();
            if (nearest === null) return;
            focusId = nearest;
          }
          break;
        }
        case 'node': {
          if (isStrictAncestor(reader, cur.nodeId, anchorId)) {
            const nearest = resolveNearest();
            if (nearest === null) {
              if (layout.hitTestNearestNode === undefined) {
                focusId = cur.nodeId;
              } else {
                return;
              }
            } else {
              focusId = nearest;
            }
          } else {
            focusId = cur.nodeId;
          }
          break;
        }
        case 'none': {
          const nearest = resolveNearest();
          if (nearest === null) return;
          focusId = nearest;
          break;
        }
        case 'handle':
          return;
        default:
          return;
      }
      if (focusId === null) return;
      const nextSel = computeCommonAncestorNodeSelection(
        reader,
        anchorId,
        focusId,
      );
      this._emitSelection(nextSel);
      return;
    }
    if (
      this._pressKind === 'cell' &&
      this._anchorTableId !== null &&
      this._anchorCell !== null
    ) {
      const cur = layout.hitTest(worldX, worldY, camera);
      let focusCoord: CellCoord | null = null;
      if (cur.kind === 'cell' && cur.tableId === this._anchorTableId) {
        focusCoord = cellCoordFromTarget(cur);
      } else {
        focusCoord = this._findNearestCell(
          this._anchorTableId,
          worldX,
          worldY,
          camera,
        );
      }
      if (focusCoord !== null) {
        const nextSel: CellSelection = {
          type: 'cells',
          containerId: this._anchorTableId,
          anchor: this._anchorCell,
          focus: focusCoord,
        };
        this._emitSelection(nextSel);
      }
    }
  }

  private _handleScalerMove(dx: number, dy: number): void {
    if (
      this._mode === 'pressing' &&
      Math.hypot(dx, dy) >= this._dragThresholdPx
    ) {
      this._mode = 'dragging-scaler';
      this._attachKeydownListener();
      this._setScalerBadge('×' + String(this._baseCols));
    }

    if (this._mode !== 'dragging-scaler') return;

    const stepPx =
      this._scalerStepPx > 0 && Number.isFinite(this._scalerStepPx)
        ? this._scalerStepPx
        : DEFAULT_COLUMN_STEP_PX;
    const rawDelta = Math.trunc(dx / stepPx);
    const previewCols = Math.max(1, this._baseCols + rawDelta);
    const effectiveDelta = previewCols - this._baseCols;
    this._setScalerBadge('×' + String(previewCols));

    if (effectiveDelta !== this._lastDeltaCols) {
      this._lastDeltaCols = effectiveDelta;
      this._lastPreviewCols = previewCols;
      this._callbacks.onColumnScale?.(
        this._scalableIds,
        effectiveDelta,
        previewCols,
      );
    } else {
      this._lastPreviewCols = previewCols;
    }
  }

  private _updateColResizeAtClient(clientX: number, clientY: number): void {
    const state = this._colResizeState;
    if (state === null) return;
    if (
      this._mode === 'pressing' &&
      Math.hypot(
        clientX - this._pressStartX,
        clientY - this._pressStartY,
      ) >= this._dragThresholdPx
    ) {
      this._mode = 'dragging-col-resize';
      this._attachKeydownListener();
    }
    if (this._mode !== 'dragging-col-resize') return;

    const camera = this._getCamera();
    const zoom = safeZoom(camera);
    const world = this.clientToWorld(clientX, clientY);
    const region = this._getTableRegionLike(this._getLayout(), state.tableId);
    const stickyGeom = this._getStickyTableGeometry(state.tableId, camera);
    const isLeftFrozen = stickyGeom?.isLeftFrozen === true;
    const tableOriginX = region?.rect?.x ?? 0;

    let previewWidth: number;
    let guideX: number;
    if (state.isFrozenCol) {
      const deltaWorld = (clientX - this._pressStartX) / Math.max(0.01, zoom);
      previewWidth = Math.max(
        state.minWidth,
        Math.min(state.maxWidth, Math.round(state.startWidth + deltaWorld)),
      );
      const colStartX =
        isLeftFrozen && region !== undefined && stickyGeom !== undefined
          ? stickyGeom.frozenOriginX +
            ((region.colX[state.colIndex] ?? tableOriginX) - tableOriginX)
          : state.startEdgeX - state.startWidth;
      guideX = colStartX + previewWidth;
    } else {
      const deltaWorld = world.x - state.startWorldX;
      previewWidth = Math.max(
        state.minWidth,
        Math.min(state.maxWidth, Math.round(state.startWidth + deltaWorld)),
      );
      const colStartX =
        region?.colX[state.colIndex] ?? (state.startEdgeX - state.startWidth);
      guideX = colStartX + previewWidth;
    }

    const guideY1 = stickyGeom?.headerY ?? state.guideY1;
    const stickyFooterBottom =
      stickyGeom?.isFooterSticky === true &&
      stickyGeom.footerY !== undefined &&
      region?.footerRect !== undefined
        ? stickyGeom.footerY + region.footerRect.height
        : Infinity;
    const guideY2 = Math.min(state.guideY2, stickyFooterBottom);

    this._setColResizeGuide({
      x: guideX,
      y1: guideY1,
      y2: guideY2,
    });
    if (previewWidth !== state.previewWidth) {
      state.previewWidth = previewWidth;
      this._callbacks.onTableColumnResize?.(
        state.tableId,
        state.colKey,
        previewWidth,
      );
    }
  }

  private _handleColReorderMove(
    e: PointerEvent,
    dx: number,
    dy: number,
  ): void {
    const state = this._colReorderState;
    if (state === null) return;
    if (
      this._mode === 'pressing' &&
      Math.hypot(dx, dy) >= this._dragThresholdPx
    ) {
      this._mode = 'dragging-col-reorder';
      this._attachKeydownListener();
      this._host.style.cursor = 'grabbing';
    }
    if (this._mode !== 'dragging-col-reorder') return;
    const world = this.clientToWorld(e.clientX, e.clientY);
    this._updateColReorderAtWorld(world.x, world.y);
  }

  private _updateColReorderAtWorld(worldX: number, worldY: number): void {
    const state = this._colReorderState;
    if (state === null) return;
    const camera = this._getCamera();
    const region = this._getTableRegionLike(this._getLayout(), state.tableId);
    if (region === undefined) return;
    const stickyGeom = this._getStickyTableGeometry(state.tableId, camera);
    const headerY =
      stickyGeom?.headerY ?? region.rect?.y ?? state.sourceHeaderRect.y;
    const headerHeight =
      region.headerHeight ?? state.sourceHeaderRect.height;
    const tableOriginX = region.rect?.x ?? 0;
    const isLeftFrozen = stickyGeom?.isLeftFrozen === true;
    const frozenColCount = isLeftFrozen
      ? Math.min(stickyGeom?.frozenColCount ?? 0, state.maxSlot)
      : 0;
    const frozenOriginX = stickyGeom?.frozenOriginX ?? tableOriginX;
    const frozenRight = isLeftFrozen
      ? frozenOriginX + (stickyGeom?.frozenWidth ?? 0)
      : -Infinity;
    const colVisualX = (c: number): number => {
      const rawX = region.colX[c] ?? tableOriginX;
      return isLeftFrozen && c < frozenColCount
        ? frozenOriginX + (rawX - tableOriginX)
        : rawX;
    };
    const colWidth = (c: number): number => region.colWidths[c] ?? 0;

    let targetSlot: number;
    if (isLeftFrozen && worldX < frozenRight) {
      if (state.minSlot >= frozenColCount) {
        targetSlot = state.minSlot;
      } else {
        targetSlot = frozenColCount;
        for (let c = state.minSlot; c < frozenColCount; c++) {
          if (worldX < colVisualX(c) + colWidth(c) / 2) {
            targetSlot = c;
            break;
          }
        }
      }
    } else {
      const cStart = Math.max(state.minSlot, frozenColCount);
      targetSlot = state.maxSlot;
      for (let c = cStart; c < state.maxSlot; c++) {
        const rawX = region.colX[c] ?? tableOriginX;
        const w = colWidth(c);
        if (isLeftFrozen && rawX + w <= frozenRight) continue;
        const visLeft = isLeftFrozen ? Math.max(rawX, frozenRight) : rawX;
        const visRight = rawX + w;
        if (worldX < (visLeft + visRight) / 2) {
          targetSlot = c;
          break;
        }
      }
    }

    let dropLineX: number;
    if (targetSlot === 0) {
      dropLineX = colVisualX(0);
    } else if (isLeftFrozen && targetSlot <= frozenColCount) {
      dropLineX =
        colVisualX(targetSlot - 1) + colWidth(targetSlot - 1);
    } else if (targetSlot < state.maxSlot) {
      const rawX = region.colX[targetSlot] ?? tableOriginX;
      dropLineX = isLeftFrozen ? Math.max(frozenRight, rawX) : rawX;
    } else {
      dropLineX =
        colVisualX(state.maxSlot - 1) + colWidth(state.maxSlot - 1);
    }

    const dropLineY1 = headerY;
    const dataBottom =
      region.footerRect !== undefined
        ? region.footerRect.y + region.footerRect.height
        : region.visibleRowCount > 0
          ? region.rowsStartY +
            (region.visibleRowCount - 1) * region.rowStepY +
            (region.rowHeight ?? region.rowStepY)
          : (region.rect?.y ?? headerY) + headerHeight;
    const stickyFooterBottom =
      stickyGeom?.isFooterSticky === true &&
      stickyGeom.footerY !== undefined &&
      region.footerRect !== undefined
        ? stickyGeom.footerY + region.footerRect.height
        : Infinity;
    const dropLineY2 = Math.min(dataBottom, stickyFooterBottom);

    const sourceW =
      region.colWidths[state.fromIndex] ?? state.sourceHeaderRect.width;
    const sourceRect: Rect = {
      x: colVisualX(state.fromIndex),
      y: headerY,
      width: sourceW,
      height: headerHeight,
    };
    const zoom = safeZoom(camera);
    const viewW = camera.viewportWidth / Math.max(0.01, zoom);
    const ghostWidth = Math.min(sourceW, Math.max(48, viewW - 16));
    const lastNormalRight =
      colVisualX(state.maxSlot - 1) +
      (region.colWidths[state.maxSlot - 1] ?? 0);
    let minGhostX = Math.max(tableOriginX, camera.x);
    if (state.minSlot > 0) {
      minGhostX = Math.max(
        minGhostX,
        colVisualX(state.minSlot - 1) + colWidth(state.minSlot - 1),
      );
    }
    const maxGhostX = Math.max(
      minGhostX,
      Math.min(lastNormalRight, camera.x + viewW) - ghostWidth,
    );
    const ghostX = Math.min(
      maxGhostX,
      Math.max(minGhostX, worldX - state.grabOffsetX),
    );
    const ghostRect: Rect = {
      x: ghostX,
      y: headerY,
      width: ghostWidth,
      height: headerHeight,
    };
    const showDropLine =
      targetSlot !== state.fromIndex &&
      targetSlot !== state.fromIndex + 1;

    state.targetSlot = targetSlot;
    this._setColReorderGuide({
      tableId: state.tableId,
      colKey: state.colKey,
      title: state.title,
      sourceRect,
      ghostRect,
      dropLineX,
      dropLineY1,
      dropLineY2,
      showDropLine,
    });
  }

  private _handleSelectionDragMove(
    e: PointerEvent,
    dx: number,
    dy: number,
  ): void {
    if (
      this._mode === 'pressing' &&
      Math.hypot(dx, dy) >= this._dragThresholdPx
    ) {
      this._mode = 'dragging-select';
      this._attachKeydownListener();
    }
    if (this._mode !== 'dragging-select') return;

    const world = this.clientToWorld(e.clientX, e.clientY);
    this._applySelectionDragAtWorld(world.x, world.y);
  }

  private _findNearestCell(
    tableId: NodeId,
    worldX: number,
    worldY: number,
    camera: FrameCamera,
  ): CellCoord | null {
    const layout = this._getLayout();
    const tableBox = layout.getBox(tableId);
    const tableMeta = tableBox?.descriptor.tableMeta;

    // Fast path for LayoutArena (or compatible readers) exposing table regions.
    let region: TableRegionLike | undefined;
    const candidate = layout as unknown as { getTableRegion?: unknown };
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof candidate.getTableRegion === 'function'
    ) {
      try {
        const raw = (
          candidate.getTableRegion as (id: NodeId) => unknown
        ).call(layout, tableId);
        if (raw !== null && typeof raw === 'object') {
          const maybe = raw as Partial<TableRegionLike>;
          if (
            typeof maybe.visibleRowCount === 'number' &&
            Array.isArray(maybe.rows) &&
            Array.isArray(maybe.columns) &&
            Array.isArray(maybe.colX) &&
            Array.isArray(maybe.colWidths)
          ) {
            region = raw as TableRegionLike;
          }
        }
      } catch {
        region = undefined;
      }
    }

    if (
      region !== undefined &&
      region.visibleRowCount > 0 &&
      region.columns.length > 0
    ) {
      let normalCount = 0;
      while (normalCount < region.columns.length) {
        const col = region.columns[normalCount];
        if (col === undefined || isExtraColumn(col)) break;
        normalCount += 1;
      }
      if (normalCount <= 0) return null;

      const rowsStartY = Number.isFinite(region.rowsStartY)
        ? region.rowsStartY
        : (region.rowY?.[0] ?? 0);
      let rowStepY =
        Number.isFinite(region.rowStepY) && region.rowStepY > 0
          ? region.rowStepY
          : 0;
      if (rowStepY <= 0) {
        const rowY0 = region.rowY?.[0];
        const rowY1 = region.rowY?.[1];
        if (rowY0 !== undefined && rowY1 !== undefined && rowY1 > rowY0) {
          rowStepY = rowY1 - rowY0;
        } else if (
          typeof region.rowHeight === 'number' &&
          region.rowHeight > 0
        ) {
          rowStepY = region.rowHeight;
        }
      }
      const rawR =
        rowStepY > 0 ? Math.floor((worldY - rowsStartY) / rowStepY) : 0;
      const r = Math.max(
        0,
        Math.min(region.visibleRowCount - 1, rawR),
      );
      const rowId = region.rows[r];
      if (rowId === undefined) return null;

      const stickyGeom = this._getStickyTableGeometry(tableId, camera);
      let bestColIndex: number;
      if (stickyGeom?.isLeftFrozen === true && stickyGeom.frozenColCount > 0) {
        const frozenOriginX = stickyGeom.frozenOriginX;
        const frozenRight = frozenOriginX + stickyGeom.frozenWidth;
        const frozenCount = Math.min(stickyGeom.frozenColCount, normalCount);
        const tableOriginX = region.rect?.x ?? 0;
        if (worldX < frozenRight) {
          let bestDist = Infinity;
          bestColIndex = 0;
          for (let c = 0; c < frozenCount; c++) {
            const rawX = region.colX[c];
            const width = region.colWidths[c];
            if (rawX === undefined || width === undefined) continue;
            const visualX = frozenOriginX + (rawX - tableOriginX);
            let dist = 0;
            if (worldX < visualX) dist = visualX - worldX;
            else if (worldX > visualX + width) dist = worldX - (visualX + width);
            if (dist < bestDist) {
              bestDist = dist;
              bestColIndex = c;
            }
          }
        } else {
          let bestDist = Infinity;
          bestColIndex = -1;
          for (let c = frozenCount; c < normalCount; c++) {
            const x = region.colX[c];
            const width = region.colWidths[c];
            if (x === undefined || width === undefined) continue;
            if (x + width <= frozenRight) continue;
            let dist = 0;
            if (worldX < x) dist = x - worldX;
            else if (worldX > x + width) dist = worldX - (x + width);
            if (dist < bestDist) {
              bestDist = dist;
              bestColIndex = c;
            }
          }
          if (bestColIndex < 0) {
            bestColIndex = Math.max(
              frozenCount,
              Math.min(
                normalCount - 1,
                findNearestColumnIndexByEdges(
                  region.colX,
                  region.colWidths,
                  normalCount,
                  worldX,
                ),
              ),
            );
          }
        }
      } else {
        bestColIndex = findNearestColumnIndexByEdges(
          region.colX,
          region.colWidths,
          normalCount,
          worldX,
        );
      }
      const col = region.columns[bestColIndex];
      if (col === undefined) return null;
      const cellNodeId = (region.meta ?? tableMeta)?.getCellNodeId?.(
        rowId,
        col.key,
      );
      return {
        rowId,
        colKey: col.key,
        ...(cellNodeId !== undefined ? { cellNodeId } : {}),
      };
    }

    if (tableMeta === undefined) return null;
    const columns = tableMeta.columns;
    const rowIds = tableMeta.rowIds;
    if (columns.length === 0 || rowIds.length === 0) return null;
    const firstCol = columns[0];
    if (firstCol === undefined) return null;
    const firstColKey = firstCol.key;

    let fallbackToLinear = false;
    let rowIndex = -1;

    // O(log R) binary search over the first column's vertical cell rects.
    let lo = 0;
    let hi = rowIds.length - 1;
    let rowCandidate = -1;
    let rowCandidateRect: Rect | undefined;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const midRowId = rowIds[mid];
      if (midRowId === undefined) {
        fallbackToLinear = true;
        break;
      }
      const rect = layout.getCellRect(tableId, midRowId, firstColKey);
      if (rect === undefined) {
        fallbackToLinear = true;
        break;
      }
      const prevRowId = mid > 0 ? rowIds[mid - 1] : undefined;
      if (prevRowId !== undefined) {
        const prevRect = layout.getCellRect(tableId, prevRowId, firstColKey);
        if (prevRect !== undefined && prevRect.y > rect.y + 0.5) {
          fallbackToLinear = true;
          break;
        }
      }
      const nextRowId =
        mid < rowIds.length - 1 ? rowIds[mid + 1] : undefined;
      if (nextRowId !== undefined) {
        const nextRect = layout.getCellRect(tableId, nextRowId, firstColKey);
        if (nextRect !== undefined && nextRect.y < rect.y - 0.5) {
          fallbackToLinear = true;
          break;
        }
      }
      if (rect.y <= worldY) {
        rowCandidate = mid;
        rowCandidateRect = rect;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (!fallbackToLinear) {
      if (rowCandidate < 0) {
        const firstRowId = rowIds[0];
        const firstRect =
          firstRowId !== undefined
            ? layout.getCellRect(tableId, firstRowId, firstColKey)
            : undefined;
        if (firstRect === undefined) {
          fallbackToLinear = true;
        } else {
          rowIndex = 0;
        }
      } else if (rowCandidateRect === undefined) {
        fallbackToLinear = true;
      } else if (worldY <= rowCandidateRect.y + rowCandidateRect.height) {
        rowIndex = rowCandidate;
      } else {
        const nextIdx = rowCandidate + 1;
        if (nextIdx < rowIds.length) {
          const nextRowId = rowIds[nextIdx];
          const nextRect =
            nextRowId !== undefined
              ? layout.getCellRect(tableId, nextRowId, firstColKey)
              : undefined;
          if (nextRect === undefined || nextRect.y < rowCandidateRect.y) {
            fallbackToLinear = true;
          } else {
            const distToCurrent =
              worldY - (rowCandidateRect.y + rowCandidateRect.height);
            const distToNext = nextRect.y - worldY;
            rowIndex = distToNext < distToCurrent ? nextIdx : rowCandidate;
          }
        } else {
          rowIndex = rowCandidate;
        }
      }
    }

    let colIndex = -1;
    const bestRowId = rowIndex >= 0 ? rowIds[rowIndex] : undefined;
    if (!fallbackToLinear && bestRowId !== undefined) {
      // O(log C) binary search over the chosen row's horizontal cell rects.
      let clo = 0;
      let chi = columns.length - 1;
      let colCandidate = -1;
      let colCandidateRect: Rect | undefined;
      while (clo <= chi) {
        const mid = (clo + chi) >> 1;
        const midCol = columns[mid];
        if (midCol === undefined) {
          fallbackToLinear = true;
          break;
        }
        const rect = layout.getCellRect(tableId, bestRowId, midCol.key);
        if (rect === undefined) {
          fallbackToLinear = true;
          break;
        }
        const prevCol = mid > 0 ? columns[mid - 1] : undefined;
        if (prevCol !== undefined) {
          const prevRect = layout.getCellRect(tableId, bestRowId, prevCol.key);
          if (prevRect !== undefined && prevRect.x > rect.x + 0.5) {
            fallbackToLinear = true;
            break;
          }
        }
        const nextCol =
          mid < columns.length - 1 ? columns[mid + 1] : undefined;
        if (nextCol !== undefined) {
          const nextRect = layout.getCellRect(
            tableId,
            bestRowId,
            nextCol.key,
          );
          if (nextRect !== undefined && nextRect.x < rect.x - 0.5) {
            fallbackToLinear = true;
            break;
          }
        }
        if (rect.x <= worldX) {
          colCandidate = mid;
          colCandidateRect = rect;
          clo = mid + 1;
        } else {
          chi = mid - 1;
        }
      }

      if (!fallbackToLinear) {
        if (colCandidate < 0) {
          const firstCellCol = columns[0];
          const firstRect =
            firstCellCol !== undefined
              ? layout.getCellRect(tableId, bestRowId, firstCellCol.key)
              : undefined;
          if (firstRect === undefined) {
            fallbackToLinear = true;
          } else {
            colIndex = 0;
          }
        } else if (colCandidateRect === undefined) {
          fallbackToLinear = true;
        } else if (worldX <= colCandidateRect.x + colCandidateRect.width) {
          colIndex = colCandidate;
        } else {
          const nextIdx = colCandidate + 1;
          if (nextIdx < columns.length) {
            const nextCol = columns[nextIdx];
            const nextRect =
              nextCol !== undefined
                ? layout.getCellRect(tableId, bestRowId, nextCol.key)
                : undefined;
            if (
              nextRect === undefined ||
              nextRect.x < colCandidateRect.x
            ) {
              fallbackToLinear = true;
            } else {
              const distToCurrent =
                worldX - (colCandidateRect.x + colCandidateRect.width);
              const distToNext = nextRect.x - worldX;
              colIndex =
                distToNext < distToCurrent ? nextIdx : colCandidate;
            }
          } else {
            colIndex = colCandidate;
          }
        }
      }
    } else if (!fallbackToLinear) {
      fallbackToLinear = true;
    }

    if (fallbackToLinear || rowIndex < 0 || colIndex < 0) {
      let bestCoord: CellCoord | null = null;
      let bestDistance = Infinity;
      for (const rowId of rowIds) {
        for (const col of columns) {
          const rect = layout.getCellRect(tableId, rowId, col.key);
          if (rect === undefined) continue;
          const distance = pointToRectDistanceSq(rect, worldX, worldY);
          if (distance < bestDistance) {
            bestDistance = distance;
            const cellNodeId = tableMeta.getCellNodeId?.(rowId, col.key);
            bestCoord = {
              rowId,
              colKey: col.key,
              ...(cellNodeId !== undefined ? { cellNodeId } : {}),
            };
          }
        }
      }
      return bestCoord;
    }

    const bestCol = columns[colIndex];
    const finalRowId = rowIds[rowIndex];
    if (bestCol === undefined || finalRowId === undefined) return null;
    const cellNodeId = tableMeta.getCellNodeId?.(finalRowId, bestCol.key);
    return {
      rowId: finalRowId,
      colKey: bestCol.key,
      ...(cellNodeId !== undefined ? { cellNodeId } : {}),
    };
  }

  private _handlePressReleaseClick(e: PointerEvent): void {
    const target = this._pressTarget;
    if (target === null) return;

    const now = Date.now();
    const last = this._lastClick;
    if (
      last !== null &&
      now - last.time <= this._doubleClickMs &&
      Math.hypot(e.clientX - last.x, e.clientY - last.y) <=
        DOUBLE_CLICK_DISTANCE_PX &&
      hitTargetsSame(last.target, target)
    ) {
      this._lastClick = null;
      this._lastDblClickHandledAt = now;
      if (target.kind === 'node') {
        const box = this._getLayout().getBox(target.nodeId);
        if (
          box?.descriptor.collapsed === true &&
          this._callbacks.onFoldToggle !== undefined
        ) {
          this._callbacks.onFoldToggle(target.nodeId, false, Boolean(e.altKey));
          return;
        }
      }
      this._callbacks.onDoubleClick?.(target);
      return;
    }

    this._lastClick = {
      time: now,
      x: e.clientX,
      y: e.clientY,
      target,
    };
    if (
      this._wasArmedOnDown &&
      this._callbacks.onArmedClick !== undefined
    ) {
      this._lastDblClickHandledAt = now;
      this._callbacks.onArmedClick(target);
    }
  }

  private _isCellInsideSelection(
    tableId: NodeId,
    rowId: NodeId,
    colKey: string,
    selection: SemanticSelection | null,
  ): boolean {
    if (
      selection === null ||
      selection.type !== 'cells' ||
      selection.containerId !== tableId
    ) {
      return false;
    }

    const matchesDirect = (coord: CellCoord): boolean =>
      coord.rowId === rowId && coord.colKey === colKey;

    const meta = this._getLayout().getBox(tableId)?.descriptor.tableMeta;
    if (meta === undefined) {
      return (
        matchesDirect(selection.anchor) || matchesDirect(selection.focus)
      );
    }

    const anchorRow = meta.rowIds.indexOf(selection.anchor.rowId);
    const focusRow = meta.rowIds.indexOf(selection.focus.rowId);
    const anchorCol = meta.columns.findIndex(
      (col) => col.key === selection.anchor.colKey,
    );
    const focusCol = meta.columns.findIndex(
      (col) => col.key === selection.focus.colKey,
    );
    const targetRow = meta.rowIds.indexOf(rowId);
    const targetCol = meta.columns.findIndex((col) => col.key === colKey);
    if (
      anchorRow < 0 ||
      focusRow < 0 ||
      anchorCol < 0 ||
      focusCol < 0 ||
      targetRow < 0 ||
      targetCol < 0
    ) {
      return (
        matchesDirect(selection.anchor) || matchesDirect(selection.focus)
      );
    }

    return (
      targetRow >= Math.min(anchorRow, focusRow) &&
      targetRow <= Math.max(anchorRow, focusRow) &&
      targetCol >= Math.min(anchorCol, focusCol) &&
      targetCol <= Math.max(anchorCol, focusCol)
    );
  }

  private _capturePointer(pointerId: number): void {
    try {
      this._host.setPointerCapture?.(pointerId);
      this._capturedPointerId = pointerId;
    } catch {
      // Pointer capture is best-effort.
    }
  }

  private _releasePointer(pointerId: number): void {
    try {
      if (this._host.hasPointerCapture?.(pointerId)) {
        this._host.releasePointerCapture?.(pointerId);
      }
    } catch {
      // Pointer capture is best-effort.
    }
    if (this._capturedPointerId === pointerId) {
      this._capturedPointerId = null;
    }
  }

  private _clearPressState(): void {
    this._stopEdgeScroll();
    this._detachKeydownListener();
    this._setColResizeGuide(null);
    if (this._colReorderGuide !== null) {
      this._setColReorderGuide(null);
    }
    this._colResizeState = null;
    this._colReorderState = null;
    this._scalableIds = [];
    this._baseCols = 1;
    this._lastDeltaCols = 0;
    this._lastPreviewCols = 1;
    this._edgeHandle = null;
    this._edgeNodeIds = [];
    this._actionTarget = null;
    this._anchorNodeId = null;
    this._anchorTableId = null;
    this._anchorCell = null;
    this._pressTarget = null;
    this._wasArmedOnDown = false;
    this._pressCommentArmed = false;
    this._capturedPointerId = null;
  }
}
