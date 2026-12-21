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
import {
  resolveContextDpr,
  snapFillPx,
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

function buildHandles(bounds: Rect, includeScalerRight: boolean): HandleGeometry[] {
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
      hitRect: { x: cx - 7, y: top - 5, width: 14, height: 10 },
      cursor: 'pointer',
    },
    {
      kind: 'edge-bottom',
      rect: { x: cx - 3, y: bottom - 1, width: 6, height: 2 },
      hitRect: { x: cx - 7, y: bottom - 5, width: 14, height: 10 },
      cursor: 'pointer',
    },
    {
      kind: 'edge-left',
      rect: { x: left - 1, y: cy - 3, width: 2, height: 6 },
      hitRect: { x: left - 5, y: cy - 7, width: 10, height: 14 },
      cursor: 'pointer',
    },
    {
      kind: 'edge-right',
      rect: { x: right - 1, y: cy - 3, width: 2, height: 6 },
      hitRect: includeScalerRight
        ? { x: right - 9, y: cy - 7, width: 10, height: 14 }
        : { x: right - 5, y: cy - 7, width: 10, height: 14 },
      cursor: 'pointer',
    },
  ];

  if (includeScalerRight) {
    handles.push({
      kind: 'scaler-right',
      rect: { x: right + 2, y: cy - 7, width: 5, height: 14 },
      hitRect: { x: right + 1, y: cy - 11, width: 16, height: 22 },
      cursor: 'ew-resize',
    });
  }

  handles.push(
    {
      kind: 'corner-tl',
      rect: { x: left - 1, y: top - 1, width: 5, height: 5 },
      hitRect: { x: left - 4, y: top - 4, width: 8, height: 8 },
      cursor: 'default',
    },
    {
      kind: 'corner-tr',
      rect: { x: right - 4, y: top - 1, width: 5, height: 5 },
      hitRect: { x: right - 4, y: top - 4, width: 8, height: 8 },
      cursor: 'default',
    },
    {
      kind: 'corner-bl',
      rect: { x: left - 1, y: bottom - 4, width: 5, height: 5 },
      hitRect: { x: left - 4, y: bottom - 4, width: 8, height: 8 },
      cursor: 'default',
    },
    {
      kind: 'corner-br',
      rect: { x: right - 4, y: bottom - 4, width: 5, height: 5 },
      hitRect: { x: right - 4, y: bottom - 4, width: 8, height: 8 },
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
  } else {
    // selection.type === 'cells'
    nodeRects = [];
    nodeIds = [];
    const seen = new Set<NodeId>();
    includeScalerRight = false;

    const { containerId, anchor, focus } = selection;
    const tableBox = layout.getBox(containerId);
    const tableMeta = tableBox?.descriptor.tableMeta;

    const addNodeId = (id: NodeId | undefined): void => {
      if (id === undefined || id === NONE_ID) return;
      if (seen.has(id)) return;
      seen.add(id);
      nodeIds.push(id);
    };

    let usedGridWalk = false;
    if (tableMeta !== undefined) {
      const anchorRowIndex = tableMeta.rowIds.indexOf(anchor.rowId);
      const focusRowIndex = tableMeta.rowIds.indexOf(focus.rowId);
      const anchorColIndex = tableMeta.columns.findIndex((col) => col.key === anchor.colKey);
      const focusColIndex = tableMeta.columns.findIndex((col) => col.key === focus.colKey);

      if (
        anchorRowIndex >= 0 &&
        focusRowIndex >= 0 &&
        anchorColIndex >= 0 &&
        focusColIndex >= 0
      ) {
        usedGridWalk = true;
        const rowStart = Math.min(anchorRowIndex, focusRowIndex);
        const rowEnd = Math.max(anchorRowIndex, focusRowIndex);
        const colStart = Math.min(anchorColIndex, focusColIndex);
        const colEnd = Math.max(anchorColIndex, focusColIndex);

        for (let r = rowStart; r <= rowEnd; r++) {
          const rowId = tableMeta.rowIds[r];
          if (rowId === undefined) continue;
          for (let c = colStart; c <= colEnd; c++) {
            const col = tableMeta.columns[c];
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
  const handles = buildHandles(bounds, includeScalerRight);

  return {
    bounds,
    nodeRects,
    nodeIds,
    showBoxes,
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
): HandleGeometry | null {
  if (range === null || range.handles.length === 0) return null;

  for (const handle of range.handles) {
    if (handle.kind === 'scaler-right' && pointInRect(worldX, worldY, handle.hitRect)) {
      return handle;
    }
  }
  for (const handle of range.handles) {
    if (isEdgeHandle(handle.kind) && pointInRect(worldX, worldY, handle.hitRect)) {
      return handle;
    }
  }
  for (const handle of range.handles) {
    if (isCornerHandle(handle.kind) && pointInRect(worldX, worldY, handle.hitRect)) {
      return handle;
    }
  }
  return null;
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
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
    const microRadius = Math.min(palette.radius > 0 ? palette.radius : 2, 2);

    const boundsRect = snapRectEdges(
      (range.bounds.x - camera.x) * zoom,
      (range.bounds.y - camera.y) * zoom,
      range.bounds.width * zoom,
      range.bounds.height * zoom,
      safeDpr,
    );
    const left = boundsRect.x;
    const top = boundsRect.y;
    const width = boundsRect.width;
    const height = boundsRect.height;
    const right = left + width;
    const bottom = top + height;
    const cx = Math.round(left + width / 2);
    const cy = Math.round(top + height / 2);

    const accent = range.focused ? palette.selection : palette.borderStrong;

    if (range.showBoxes) {
      ctx.globalAlpha = range.focused ? 0.32 : 0.18;
      ctx.fillStyle = palette.selection;
      for (const nodeRect of range.nodeRects) {
        const snapped = snapRectEdges(
          (nodeRect.x - camera.x) * zoom,
          (nodeRect.y - camera.y) * zoom,
          nodeRect.width * zoom,
          nodeRect.height * zoom,
          safeDpr,
        );
        traceRoundedRect(
          ctx,
          snapped.x,
          snapped.y,
          snapped.width,
          snapped.height,
          microRadius,
        );
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Outer 2px sharp selection border with 2px micro-radius (zero shadow).
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.lineWidth = stroke2W;
    traceRoundedRect(ctx, left, top, width, height, microRadius);
    ctx.stroke();

    for (const handle of range.handles) {
      const kind = handle.kind;
      const leftPx = Math.round(left);
      const rightPx = Math.round(right);
      const topPx = Math.round(top);
      const bottomPx = Math.round(bottom);

      if (isCornerHandle(kind)) {
        let x0 = leftPx - 1;
        let y0 = topPx - 1;
        if (kind === 'corner-tr') {
          x0 = rightPx - 4;
          y0 = topPx - 1;
        } else if (kind === 'corner-bl') {
          x0 = leftPx - 1;
          y0 = bottomPx - 4;
        } else if (kind === 'corner-br') {
          x0 = rightPx - 4;
          y0 = bottomPx - 4;
        }

        const emphasized = hoveredHandle === kind || activeHandle === kind;
        ctx.fillStyle = emphasized ? palette.cursorAccent : accent;
        const arm = 2;
        const bracket = 5;
        if (kind === 'corner-tl' || kind === 'corner-bl') {
          // Vertical arm on the left edge.
          ctx.fillRect(x0, y0, arm, bracket);
          if (kind === 'corner-tl') {
            ctx.fillRect(x0, y0, bracket, arm);
          } else {
            ctx.fillRect(x0, y0 + bracket - arm, bracket, arm);
          }
        } else {
          // Vertical arm on the right edge.
          ctx.fillRect(x0 + bracket - arm, y0, arm, bracket);
          if (kind === 'corner-tr') {
            ctx.fillRect(x0, y0, bracket, arm);
          } else {
            ctx.fillRect(x0, y0 + bracket - arm, bracket, arm);
          }
        }
        continue;
      }

      if (isEdgeHandle(kind)) {
        const isHovered = hoveredHandle === kind;
        const isActive = activeHandle === kind;
        const emphasized = isHovered || isActive;
        const horizontal = kind === 'edge-top' || kind === 'edge-bottom';

        let ex = cx;
        let ey = cy;
        if (kind === 'edge-top') {
          ex = cx;
          ey = topPx;
        } else if (kind === 'edge-bottom') {
          ex = cx;
          ey = bottomPx;
        } else if (kind === 'edge-left') {
          ex = leftPx;
          ey = cy;
        } else {
          ex = rightPx;
          ey = cy;
        }

        const barWidth = horizontal ? (emphasized ? 8 : 6) : emphasized ? 4 : 2;
        const barHeight = horizontal ? (emphasized ? 4 : 2) : emphasized ? 8 : 6;
        const bx = ex - barWidth / 2;
        const by = ey - barHeight / 2;

        // Only paint 1px contrast cutout when hovered/active so the resting selection border stays seamless.
        if (emphasized) {
          ctx.fillStyle = palette.bg;
          ctx.fillRect(bx - 1, by - 1, barWidth + 2, barHeight + 2);
        }

        ctx.fillStyle = emphasized ? palette.cursorAccent : accent;
        ctx.fillRect(bx, by, barWidth, barHeight);
        continue;
      }

      if (kind === 'scaler-right') {
        const isHovered = hoveredHandle === kind;
        const isActive = activeHandle === kind;
        const sx = Math.round(right + 2);
        const sy = cy - 7;

        ctx.fillStyle = isActive
          ? palette.cursorAccent
          : isHovered
            ? palette.selection
            : palette.bgElevated;
        traceRoundedRect(ctx, sx, sy, 5, 14, 2);
        ctx.fill();

        ctx.strokeStyle =
          isActive || isHovered ? palette.cursorAccent : accent;
        ctx.lineWidth = stroke1W;
        traceRoundedRect(
          ctx,
          sx + stroke1W / 2,
          sy + stroke1W / 2,
          5 - stroke1W,
          14 - stroke1W,
          2,
        );
        ctx.stroke();

        const gripColor = isActive
          ? palette.bg
          : isHovered
            ? palette.fgBright
            : accent;
        ctx.fillStyle = gripColor;
        ctx.fillRect(sx + 1, cy - 5, 1, 10);
        ctx.fillRect(sx + 3, cy - 5, 1, 10);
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
      const bx = Math.round(right + 10);
      const by = Math.round(cy - badgeHeight / 2);

      ctx.save();
      ctx.fillStyle = palette.selection;
      traceRoundedRect(ctx, bx, by, badgeWidth, badgeHeight, 2);
      ctx.fill();

      ctx.strokeStyle = palette.bg;
      ctx.lineWidth = stroke1W;
      traceRoundedRect(
        ctx,
        bx + stroke1W / 2,
        by + stroke1W / 2,
        Math.max(0, badgeWidth - stroke1W),
        Math.max(0, badgeHeight - stroke1W),
        2,
      );
      ctx.stroke();

      ctx.fillStyle = palette.bg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        label,
        snapFillPx(bx + badgeWidth / 2, safeDpr),
        cy,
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
    const microRadius = 2;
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
      traceRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, microRadius);
      ctx.fill();
    }

    if (activeHighlight !== null) {
      const rect = toScreen(activeHighlight);
      if (!isCulled(rect)) {
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = palette.searchActive;
        traceRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, microRadius);
        ctx.fill();

        ctx.globalAlpha = 1;
        ctx.strokeStyle = palette.searchActive;
        ctx.lineWidth = stroke2W;
        traceRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, microRadius);
        ctx.stroke();
      }
    }
  } finally {
    ctx.restore();
  }
}
