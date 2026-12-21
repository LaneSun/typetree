import type {
  DocReader,
  NodeId,
  SemanticSelection,
} from '@typetree/core';
import { NONE_ID } from '@typetree/core';
import type {
  FrameCamera,
  HandleGeometry,
  HandleKind,
  LayoutNodeBox,
  LayoutReader,
  OverlayRangeVisual,
  Rect,
  ThemePaletteSnapshot,
} from '../contracts.js';
import { MICRO_GUTTER } from '../layout/measure.js';
import {
  resolveContextDpr,
  snapFillPx,
  snapGutterFrameEdges,
  snapRectEdges,
  strokeWidthForCssPx,
} from '../render/pixel-snap.js';

const EDGE_HANDLES: ReadonlySet<HandleKind> = new Set<HandleKind>([
  'edge-top',
  'edge-bottom',
  'edge-left',
  'edge-right',
]);

const CORNER_HANDLES: ReadonlySet<HandleKind> = new Set<HandleKind>([
  'corner-tl',
  'corner-tr',
  'corner-bl',
  'corner-br',
]);

export function isEdgeHandle(kind: HandleKind): boolean {
  return EDGE_HANDLES.has(kind);
}

export function isCornerHandle(kind: HandleKind): boolean {
  return CORNER_HANDLES.has(kind);
}

export function isBoxScalableRight(box: LayoutNodeBox): boolean {
  return Boolean(box.scalableRight ?? box.descriptor.scalableRight);
}

export function collectScalableNodeIds(
  range: OverlayRangeVisual | null,
  layout: LayoutReader,
): NodeId[] {
  if (range === null) return [];
  const result: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const nodeId of range.nodeIds) {
    if (seen.has(nodeId)) continue;
    const box = layout.getBox(nodeId);
    if (box === undefined) continue;
    if (!isBoxScalableRight(box)) continue;
    seen.add(nodeId);
    result.push(nodeId);
  }
  return result;
}

function unionRects(rects: readonly Rect[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    if (rect.x < minX) minX = rect.x;
    if (rect.y < minY) minY = rect.y;
    if (right > maxX) maxX = right;
    if (bottom > maxY) maxY = bottom;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function computeScalerPillHeight(boundsHeight: number): number {
  return Math.min(24, Math.max(14, Math.round(boundsHeight * 0.45)));
}

function clampVerticalHandleCenter(
  centerY: number,
  top: number,
  bottom: number,
  viewportHeight: number,
): number {
  if (!(viewportHeight > 0)) return centerY;
  const visibleTop = Math.max(0, top);
  const visibleBottom = Math.min(viewportHeight, bottom);
  if (visibleBottom <= visibleTop) return centerY;
  const lo = Math.max(visibleTop + 12, top + 4);
  const hi = Math.min(visibleBottom - 12, bottom - 4);
  if (lo <= hi) {
    return Math.min(Math.max(centerY, lo), hi);
  }
  const mid = (visibleTop + visibleBottom) / 2;
  return Math.min(Math.max(mid, top + 4), bottom - 4);
}

function computeHandleHitRect(
  kind: HandleKind,
  bounds: Rect,
  hasScalerRight: boolean,
  centerY?: number,
): Rect {
  const left = bounds.x;
  const top = bounds.y;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  const cx = left + bounds.width / 2;
  const cy = centerY ?? top + bounds.height / 2;
  const horizLen = Math.min(14, Math.max(6, Math.round(bounds.width * 0.5)));
  const vertLen = Math.min(14, Math.max(6, Math.round(bounds.height * 0.5)));

  switch (kind) {
    case 'edge-top':
      return { x: cx - horizLen / 2, y: top - 7, width: horizLen, height: 8 };
    case 'edge-bottom':
      return { x: cx - horizLen / 2, y: bottom - 1, width: horizLen, height: 8 };
    case 'edge-left':
      return { x: left - 7, y: cy - vertLen / 2, width: 8, height: vertLen };
    case 'edge-right':
      return hasScalerRight
        ? { x: right - 2, y: cy - vertLen / 2, width: 5, height: vertLen }
        : { x: right - 1, y: cy - vertLen / 2, width: 8, height: vertLen };
    case 'scaler-right': {
      const pillH = computeScalerPillHeight(bounds.height);
      return {
        x: right + 8,
        y: cy - pillH / 2 - 4,
        width: 14,
        height: pillH + 8,
      };
    }
    case 'corner-tl':
    case 'corner-tr':
    case 'corner-bl':
    case 'corner-br':
      return { x: 0, y: 0, width: 0, height: 0 };
  }
}

function isVerticalFlowContainer(box: LayoutNodeBox | undefined): boolean {
  if (box === undefined) return false;
  const container = box.container ?? box.descriptor.container;
  if (
    container === 'kv-grid' ||
    container === 'stack' ||
    container === 'data-table'
  ) {
    return true;
  }
  if (container === 'matrix-grid') {
    const cols = Math.max(1, box.columns ?? box.descriptor.columns ?? 1);
    return cols === 1;
  }
  return false;
}

function buildHandles(
  bounds: Rect,
  includeScalerRight: boolean,
  suppressHorizontalEdges: boolean,
): HandleGeometry[] {
  const left = bounds.x;
  const top = bounds.y;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  const cx = left + bounds.width / 2;
  const cy = top + bounds.height / 2;

  const handles: HandleGeometry[] = [
    {
      kind: 'edge-top',
      rect: { x: cx - 3, y: top - 1, width: 6, height: 2 },
      hitRect: computeHandleHitRect('edge-top', bounds, includeScalerRight),
      cursor: 'pointer',
    },
    {
      kind: 'edge-bottom',
      rect: { x: cx - 3, y: bottom - 1, width: 6, height: 2 },
      hitRect: computeHandleHitRect('edge-bottom', bounds, includeScalerRight),
      cursor: 'pointer',
    },
  ];

  if (!suppressHorizontalEdges) {
    handles.push(
      {
        kind: 'edge-left',
        rect: { x: left - 1, y: cy - 3, width: 2, height: 6 },
        hitRect: computeHandleHitRect('edge-left', bounds, includeScalerRight),
        cursor: 'pointer',
      },
      {
        kind: 'edge-right',
        rect: { x: right - 1, y: cy - 3, width: 2, height: 6 },
        hitRect: computeHandleHitRect('edge-right', bounds, includeScalerRight),
        cursor: 'pointer',
      },
    );
  }

  if (includeScalerRight) {
    const pillH = computeScalerPillHeight(bounds.height);
    handles.push({
      kind: 'scaler-right',
      rect: {
        x: Math.round(right + 10),
        y: Math.round(cy - pillH / 2),
        width: 6,
        height: pillH,
      },
      hitRect: computeHandleHitRect('scaler-right', bounds, true),
      cursor: 'ew-resize',
    });
  }

  handles.push(
    {
      kind: 'corner-tl',
      rect: { x: left - 1, y: top - 1, width: 5, height: 5 },
      hitRect: { x: 0, y: 0, width: 0, height: 0 },
      cursor: 'default',
    },
    {
      kind: 'corner-tr',
      rect: { x: right - 4, y: top - 1, width: 5, height: 5 },
      hitRect: { x: 0, y: 0, width: 0, height: 0 },
      cursor: 'default',
    },
    {
      kind: 'corner-bl',
      rect: { x: left - 1, y: bottom - 4, width: 5, height: 5 },
      hitRect: { x: 0, y: 0, width: 0, height: 0 },
      cursor: 'default',
    },
    {
      kind: 'corner-br',
      rect: { x: right - 4, y: bottom - 4, width: 5, height: 5 },
      hitRect: { x: 0, y: 0, width: 0, height: 0 },
      cursor: 'default',
    },
  );

  return handles;
}

export function computeRangeVisual(
  selection: SemanticSelection | null,
  layout: LayoutReader,
  reader: DocReader,
  focused: boolean,
  scalerBadge?: string,
): OverlayRangeVisual | null {
  if (selection === null || selection.type === 'slot' || selection.type === 'text') {
    return null;
  }

  let bounds: Rect;
  let nodeRects: Rect[];
  let nodeIds: NodeId[];
  let includeScalerRight: boolean;
  let suppressHorizontalEdges = false;
  let contiguousFill = false;
  let gutterTop: number | undefined;
  let gutterLeft: number | undefined;

  if (selection.type === 'nodes') {
    const seen = new Set<NodeId>();
    nodeRects = [];
    nodeIds = [];
    includeScalerRight = false;

    for (const id of selection.nodeIds) {
      if (seen.has(id)) continue;
      if (!reader.exists(id)) continue;
      const box = layout.getBox(id);
      if (box === undefined) continue;
      seen.add(id);
      nodeIds.push(id);
      nodeRects.push(box.rect);
      if (isBoxScalableRight(box)) includeScalerRight = true;
    }

    if (nodeRects.length === 0) return null;
    bounds = unionRects(nodeRects);

    const firstId = nodeIds[0];
    const firstBox = firstId !== undefined ? layout.getBox(firstId) : undefined;
    const parentId =
      firstBox !== undefined && firstBox.parentId !== NONE_ID
        ? firstBox.parentId
        : firstId !== undefined
          ? reader.parent(firstId)
          : NONE_ID;
    const parentBox = parentId !== NONE_ID ? layout.getBox(parentId) : undefined;
    suppressHorizontalEdges = isVerticalFlowContainer(parentBox);
  } else {
    // selection.type === 'cells'
    nodeRects = [];
    nodeIds = [];
    const seen = new Set<NodeId>();
    includeScalerRight = false;

    const { containerId, anchor, focus } = selection;
    const tableBox = layout.getBox(containerId);
    const tableMeta = tableBox?.descriptor.tableMeta;
    suppressHorizontalEdges = isVerticalFlowContainer(tableBox);

    const addNodeId = (id: NodeId | undefined): void => {
      if (id === undefined || id === NONE_ID) return;
      if (seen.has(id)) return;
      seen.add(id);
      nodeIds.push(id);
    };

    let usedGridWalk = false;
    if (tableMeta !== undefined) {
      interface TableRegionRowsLike {
        readonly rows?: readonly NodeId[];
        readonly columns?: readonly { readonly key: string }[];
      }
      let laidOutRows: readonly NodeId[] = tableMeta.rowIds;
      let laidOutColumns: readonly { readonly key: string }[] =
        tableMeta.columns;
      const candidate = layout as unknown as {
        getTableRegion?: (tableId: NodeId) => unknown;
      };
      if (typeof candidate.getTableRegion === 'function') {
        try {
          const raw = candidate.getTableRegion(containerId);
          if (raw !== null && typeof raw === 'object') {
            const region = raw as TableRegionRowsLike;
            if (Array.isArray(region.rows)) {
              laidOutRows = region.rows;
            }
            if (Array.isArray(region.columns)) {
              laidOutColumns = region.columns;
            }
          }
        } catch {
          // Fall back to metadata rows when region lookup fails.
        }
      } else if (
        tableMeta.maxPreviewRows !== undefined &&
        Number.isFinite(tableMeta.maxPreviewRows)
      ) {
        laidOutRows = tableMeta.rowIds.slice(
          0,
          Math.max(0, Math.floor(tableMeta.maxPreviewRows)),
        );
      }

      const anchorRowIndex = laidOutRows.indexOf(anchor.rowId);
      const focusRowIndex = laidOutRows.indexOf(focus.rowId);
      const anchorColIndex = laidOutColumns.findIndex(
        (col) => col.key === anchor.colKey,
      );
      const focusColIndex = laidOutColumns.findIndex(
        (col) => col.key === focus.colKey,
      );

      if (
        anchorRowIndex >= 0 &&
        focusRowIndex >= 0 &&
        anchorColIndex >= 0 &&
        focusColIndex >= 0
      ) {
        usedGridWalk = true;
        contiguousFill = true;
        const rowStart = Math.min(anchorRowIndex, focusRowIndex);
        const rowEnd = Math.max(anchorRowIndex, focusRowIndex);
        const colStart = Math.min(anchorColIndex, focusColIndex);
        const colEnd = Math.max(anchorColIndex, focusColIndex);
        gutterTop = MICRO_GUTTER;
        gutterLeft = colStart > 0 ? MICRO_GUTTER : undefined;

        for (let r = rowStart; r <= rowEnd; r++) {
          const rowId = laidOutRows[r];
          if (rowId === undefined) continue;
          for (let c = colStart; c <= colEnd; c++) {
            const col = laidOutColumns[c];
            if (col === undefined) continue;
            const cellRect = layout.getCellRect(containerId, rowId, col.key);
            if (cellRect !== undefined) nodeRects.push(cellRect);
            addNodeId(tableMeta.getCellNodeId?.(rowId, col.key));
          }
        }
      }
    }

    if (!usedGridWalk) {
      const anchorRect = layout.getCellRect(containerId, anchor.rowId, anchor.colKey);
      if (anchorRect !== undefined) nodeRects.push(anchorRect);
      addNodeId(anchor.cellNodeId);

      if (focus.rowId !== anchor.rowId || focus.colKey !== anchor.colKey) {
        const focusRect = layout.getCellRect(containerId, focus.rowId, focus.colKey);
        if (focusRect !== undefined) nodeRects.push(focusRect);
        addNodeId(focus.cellNodeId);
      }
    }

    if (nodeRects.length === 0) return null;
    bounds = unionRects(nodeRects);
  }

  const showBoxes = nodeRects.length > 1;
  const handles = buildHandles(
    bounds,
    includeScalerRight,
    suppressHorizontalEdges,
  );

  return {
    bounds,
    nodeRects,
    nodeIds,
    showBoxes,
    ...(contiguousFill ? { contiguousFill: true } : {}),
    ...(gutterTop !== undefined ? { gutterTop } : {}),
    ...(gutterLeft !== undefined ? { gutterLeft } : {}),
    handles,
    ...(scalerBadge !== undefined ? { scalerBadge } : {}),
    focused,
  };
}

function pointInRect(px: number, py: number, rect: Rect): boolean {
  return (
    px >= rect.x &&
    px <= rect.x + rect.width &&
    py >= rect.y &&
    py <= rect.y + rect.height
  );
}

export function hitTestHandles(
  worldX: number,
  worldY: number,
  range: OverlayRangeVisual | null,
  camera?: FrameCamera,
): HandleGeometry | null {
  if (range === null || range.handles.length === 0) return null;

  let pointX = worldX;
  let pointY = worldY;
  let bounds = range.bounds;
  if (camera !== undefined) {
    const zoom =
      camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
    pointX = (worldX - camera.x) * zoom;
    pointY = (worldY - camera.y) * zoom;
    bounds = {
      x: (range.bounds.x - camera.x) * zoom,
      y: (range.bounds.y - camera.y) * zoom,
      width: range.bounds.width * zoom,
      height: range.bounds.height * zoom,
    };
  }

  const hasScalerRight = range.handles.some(
    (handle) => handle.kind === 'scaler-right',
  );
  const handleCenterY =
    camera !== undefined &&
    camera.viewportHeight > 0 &&
    bounds.height > camera.viewportHeight
      ? clampVerticalHandleCenter(
          bounds.y + bounds.height / 2,
          bounds.y,
          bounds.y + bounds.height,
          camera.viewportHeight,
        )
      : undefined;

  for (const handle of range.handles) {
    if (handle.kind !== 'scaler-right') continue;
    const hitRect =
      camera !== undefined
        ? computeHandleHitRect(
            handle.kind,
            bounds,
            hasScalerRight,
            handleCenterY,
          )
        : handle.hitRect;
    if (pointInRect(pointX, pointY, hitRect)) {
      return handle;
    }
  }
  for (const handle of range.handles) {
    if (!isEdgeHandle(handle.kind)) continue;
    const hitRect =
      camera !== undefined
        ? computeHandleHitRect(
            handle.kind,
            bounds,
            hasScalerRight,
            handleCenterY,
          )
        : handle.hitRect;
    if (pointInRect(pointX, pointY, hitRect)) {
      return handle;
    }
  }
  return null;
}

function strokeSharpRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  if (w <= 0 || h <= 0) return;
  if (typeof ctx.strokeRect === 'function') {
    ctx.strokeRect(x, y, w, h);
  } else if (typeof ctx.rect === 'function') {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
    ctx.stroke();
  }
}

export function paintOverlayRange(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  range: OverlayRangeVisual | null,
  palette: ThemePaletteSnapshot,
  hoveredHandle?: HandleKind | null,
  activeHandle?: HandleKind | null,
  dpr?: number,
): void {
  if (range === null) return;

  ctx.save();
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';

  try {
    const zoom =
      camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
    const safeDpr = resolveContextDpr(ctx, dpr);
    const { lineWidth: stroke1W } = strokeWidthForCssPx(1, safeDpr);
    const { lineWidth: stroke2W } = strokeWidthForCssPx(2, safeDpr);

    const boundsRect = snapGutterFrameEdges(
      range.bounds,
      camera,
      zoom,
      safeDpr,
      stroke1W,
      range.gutterTop,
      range.gutterLeft,
    );
    const left = boundsRect.x;
    const top = boundsRect.y;
    const width = boundsRect.width;
    const height = boundsRect.height;
    const right = left + width;
    const bottom = top + height;
    const cx = Math.round(left + width / 2);
    const cy = Math.round(top + height / 2);
    const tallBlock = camera.viewportHeight > 0 && height > camera.viewportHeight;
    const handleCy = tallBlock
      ? clampVerticalHandleCenter(cy, top, bottom, camera.viewportHeight)
      : cy;
    const hasViewport =
      camera.viewportWidth > 0 && camera.viewportHeight > 0;

    const accent = range.focused ? palette.selection : palette.borderStrong;

    if (range.showBoxes) {
      ctx.globalAlpha = range.focused ? 0.32 : 0.18;
      ctx.fillStyle = palette.selection;
      if (range.contiguousFill === true) {
        if (width > 0 && height > 0) {
          ctx.fillRect(left, top, width, height);
        }
      } else {
        for (const nodeRect of range.nodeRects) {
          const snapped = snapRectEdges(
            (nodeRect.x - camera.x) * zoom,
            (nodeRect.y - camera.y) * zoom,
            nodeRect.width * zoom,
            nodeRect.height * zoom,
            safeDpr,
          );
          if (
            hasViewport &&
            (snapped.x + snapped.width < 0 ||
              snapped.x > camera.viewportWidth ||
              snapped.y + snapped.height < 0 ||
              snapped.y > camera.viewportHeight)
          ) {
            continue;
          }
          ctx.fillRect(
            snapped.x,
            snapped.y,
            snapped.width,
            snapped.height,
          );
        }
      }
      ctx.globalAlpha = 1;
    }

    // Outer 2px sharp selection border (zero shadow).
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.lineWidth = stroke2W;
    strokeSharpRect(ctx, left, top, width, height);

    for (const handle of range.handles) {
      const kind = handle.kind;
      const leftPx = snapFillPx(left, safeDpr);
      const rightPx = snapFillPx(right, safeDpr);
      const topPx = snapFillPx(top, safeDpr);
      const bottomPx = snapFillPx(bottom, safeDpr);

      if (isCornerHandle(kind)) {
        if (!range.focused) continue;
        const emphasized = hoveredHandle === kind || activeHandle === kind;
        ctx.fillStyle = emphasized ? palette.cursorAccent : accent;
        const arm = snapFillPx(2, safeDpr);
        const bracket = snapFillPx(5, safeDpr);
        const ox = snapFillPx(1, safeDpr);
        ctx.beginPath();
        if (kind === 'corner-tl') {
          const x0 = snapFillPx(left - ox, safeDpr);
          const y0 = snapFillPx(top - ox, safeDpr);
          const x1 = snapFillPx(x0 + arm, safeDpr);
          const x2 = snapFillPx(x0 + bracket, safeDpr);
          const y1 = snapFillPx(y0 + arm, safeDpr);
          const y2 = snapFillPx(y0 + bracket, safeDpr);
          ctx.moveTo(x0, y0);
          ctx.lineTo(x2, y0);
          ctx.lineTo(x2, y1);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x1, y2);
          ctx.lineTo(x0, y2);
          ctx.closePath();
        } else if (kind === 'corner-tr') {
          const x2 = snapFillPx(right + ox, safeDpr);
          const y0 = snapFillPx(top - ox, safeDpr);
          const x1 = snapFillPx(x2 - arm, safeDpr);
          const x0 = snapFillPx(x2 - bracket, safeDpr);
          const y1 = snapFillPx(y0 + arm, safeDpr);
          const y2 = snapFillPx(y0 + bracket, safeDpr);
          ctx.moveTo(x0, y0);
          ctx.lineTo(x2, y0);
          ctx.lineTo(x2, y2);
          ctx.lineTo(x1, y2);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x0, y1);
          ctx.closePath();
        } else if (kind === 'corner-bl') {
          const x0 = snapFillPx(left - ox, safeDpr);
          const y2 = snapFillPx(bottom + ox, safeDpr);
          const x1 = snapFillPx(x0 + arm, safeDpr);
          const x2 = snapFillPx(x0 + bracket, safeDpr);
          const y1 = snapFillPx(y2 - arm, safeDpr);
          const y0 = snapFillPx(y2 - bracket, safeDpr);
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y0);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x2, y1);
          ctx.lineTo(x2, y2);
          ctx.lineTo(x0, y2);
          ctx.closePath();
        } else {
          const x2 = snapFillPx(right + ox, safeDpr);
          const y2 = snapFillPx(bottom + ox, safeDpr);
          const x1 = snapFillPx(x2 - arm, safeDpr);
          const x0 = snapFillPx(x2 - bracket, safeDpr);
          const y1 = snapFillPx(y2 - arm, safeDpr);
          const y0 = snapFillPx(y2 - bracket, safeDpr);
          ctx.moveTo(x1, y0);
          ctx.lineTo(x2, y0);
          ctx.lineTo(x2, y2);
          ctx.lineTo(x0, y2);
          ctx.lineTo(x0, y1);
          ctx.lineTo(x1, y1);
          ctx.closePath();
        }
        ctx.fill();
        continue;
      }

      if (isEdgeHandle(kind)) {
        const isHovered = hoveredHandle === kind;
        const isActive = activeHandle === kind;
        const emphasized = isHovered || isActive;
        const horizontal = kind === 'edge-top' || kind === 'edge-bottom';

        let ex = cx;
        let ey = handleCy;
        if (kind === 'edge-top') {
          ex = cx;
          ey = topPx;
        } else if (kind === 'edge-bottom') {
          ex = cx;
          ey = bottomPx;
        } else if (kind === 'edge-left') {
          ex = leftPx;
          ey = handleCy;
        } else {
          ex = rightPx;
          ey = handleCy;
        }

        const barWidth = horizontal ? (emphasized ? 8 : 6) : emphasized ? 4 : 2;
        const barHeight = horizontal ? (emphasized ? 4 : 2) : emphasized ? 8 : 6;
        const bx = snapFillPx(ex - barWidth / 2, safeDpr);
        const by = snapFillPx(ey - barHeight / 2, safeDpr);

        // Only paint 1px contrast cutout when hovered/active so the resting selection border stays seamless.
        if (emphasized) {
          ctx.fillStyle = palette.bg;
          ctx.fillRect(
            snapFillPx(bx - 1, safeDpr),
            snapFillPx(by - 1, safeDpr),
            barWidth + 2,
            barHeight + 2,
          );
        }

        ctx.fillStyle = emphasized ? palette.cursorAccent : accent;
        ctx.fillRect(bx, by, barWidth, barHeight);
        continue;
      }

      if (kind === 'scaler-right') {
        const isHovered = hoveredHandle === kind;
        const isActive = activeHandle === kind;
        const pillH = computeScalerPillHeight(height);
        const pillW = 6;
        const sx = Math.round(right + 10);
        const sy = Math.round(handleCy - pillH / 2);

        if (isHovered || isActive) {
          const connectorX = snapFillPx(right + 1, safeDpr);
          ctx.fillStyle = isActive ? palette.cursorAccent : accent;
          ctx.fillRect(
            connectorX,
            snapFillPx(handleCy, safeDpr),
            Math.max(0, sx - connectorX),
            stroke1W,
          );
        }

        ctx.fillStyle = isActive
          ? palette.cursorAccent
          : isHovered
            ? palette.selection
            : palette.bgElevated;
        ctx.fillRect(sx, sy, pillW, pillH);

        ctx.strokeStyle =
          isActive || isHovered ? palette.cursorAccent : accent;
        ctx.lineWidth = stroke1W;
        strokeSharpRect(
          ctx,
          sx + stroke1W / 2,
          sy + stroke1W / 2,
          pillW - stroke1W,
          pillH - stroke1W,
        );

        const gripColor = isActive
          ? palette.bg
          : isHovered
            ? palette.fgBright
            : accent;
        ctx.fillStyle = gripColor;
        const gripH = Math.max(6, pillH - 4);
        const gripY = Math.round(handleCy - gripH / 2);
        ctx.fillRect(sx + 1, gripY, 1, gripH);
        ctx.fillRect(sx + 4, gripY, 1, gripH);
      }
    }

    if (range.scalerBadge !== undefined && range.scalerBadge.length > 0) {
      const label = range.scalerBadge;
      ctx.font = `600 11px ${palette.fontMono}`;
      const rawMeasured =
        typeof ctx.measureText === 'function'
          ? ctx.measureText(label).width
          : Number.NaN;
      const measured =
        Number.isFinite(rawMeasured) && rawMeasured > 0
          ? rawMeasured
          : label.length * 7;
      const badgeWidth = Math.max(18, Math.ceil(measured) + 10);
      const badgeHeight = 18;
      const bx = Math.round(right + 20);
      const by = Math.round(handleCy - badgeHeight / 2);

      ctx.save();
      ctx.fillStyle = palette.selection;
      ctx.fillRect(bx, by, badgeWidth, badgeHeight);

      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = stroke1W;
      strokeSharpRect(
        ctx,
        bx + stroke1W / 2,
        by + stroke1W / 2,
        Math.max(0, badgeWidth - stroke1W),
        Math.max(0, badgeHeight - stroke1W),
      );

      ctx.fillStyle = palette.bg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        label,
        snapFillPx(bx + badgeWidth / 2, safeDpr),
        handleCy,
      );
      ctx.restore();
    }
  } finally {
    ctx.restore();
  }
}

export function paintSearchHighlights(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  highlights: readonly Rect[],
  activeHighlight: Rect | null,
  palette: ThemePaletteSnapshot,
  dpr?: number,
): void {
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';

  try {
    const zoom =
      camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
    const safeDpr = resolveContextDpr(ctx, dpr);
    const { lineWidth: stroke2W } = strokeWidthForCssPx(2, safeDpr);
    const hasViewport = camera.viewportWidth > 0 && camera.viewportHeight > 0;

    const toScreen = (rect: Rect): Rect =>
      snapRectEdges(
        (rect.x - camera.x) * zoom,
        (rect.y - camera.y) * zoom,
        rect.width * zoom,
        rect.height * zoom,
        safeDpr,
      );

    const isCulled = (rect: Rect): boolean => {
      if (!hasViewport) return false;
      return (
        rect.x + rect.width < 0 ||
        rect.x > camera.viewportWidth ||
        rect.y + rect.height < 0 ||
        rect.y > camera.viewportHeight
      );
    };

    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.searchHighlight;
    for (const highlight of highlights) {
      const rect = toScreen(highlight);
      if (isCulled(rect)) continue;
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }

    if (activeHighlight !== null) {
      const rect = toScreen(activeHighlight);
      if (!isCulled(rect)) {
        const innerW = rect.width - stroke2W * 2;
        const innerH = rect.height - stroke2W * 2;
        if (innerW > 0 && innerH > 0) {
          ctx.globalAlpha = 0.28;
          ctx.fillStyle = palette.searchActive;
          ctx.fillRect(rect.x + stroke2W, rect.y + stroke2W, innerW, innerH);
        }
        ctx.globalAlpha = 1;
        ctx.strokeStyle = palette.searchActive;
        ctx.lineWidth = stroke2W;
        const half2 = stroke2W / 2;
        strokeSharpRect(
          ctx,
          rect.x + half2,
          rect.y + half2,
          Math.max(0, rect.width - stroke2W),
          Math.max(0, rect.height - stroke2W),
        );
      }
    }
  } finally {
    ctx.restore();
  }
}
