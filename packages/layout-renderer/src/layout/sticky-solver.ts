import { NONE_ID } from '@typetree/core';
import type { NodeId } from '@typetree/core';
import type {
  FrameCamera,
  LayoutNodeBox,
  Rect,
  StickyBlockHeader,
  StickyFrameState,
  StickyKvKeyGeometry,
  StickyOcclusionRect,
  StickyTableGeometry,
  ViewportSafeInsets,
} from '../contracts.js';
import type { LayoutArena } from './arena.js';
import type { DataTableLayoutResult } from './containers.js';
import {
  TABLE_EXTRA_COL_KEY,
  computeVirtualStickyX,
  computeVirtualStickyY,
} from './containers.js';

export interface StickySolverConfig {
  readonly enabled?: boolean;
  readonly maxAncestorDepth?: number;
  readonly maxAncestorViewportFraction?: number;
  readonly ancestorBarHeight?: number;
  readonly kvTopInset?: number;
  readonly minScrollingTableWidth?: number;
  readonly enableAncestorHeaders?: boolean;
  readonly enableTableStickyHeader?: boolean;
  readonly enableTableStickyFooter?: boolean;
  readonly enableTableFrozenLeft?: boolean;
  readonly footerBottomInset?: number;
  readonly topInset?: number;
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function isExtraColumn(col: { readonly key: string; readonly isExtra?: boolean }): boolean {
  return col.isExtra === true || col.key === TABLE_EXTRA_COL_KEY;
}

export function createEmptyStickyFrameState(): StickyFrameState {
  const tables = new Map<NodeId, StickyTableGeometry>();
  const kvKeys = new Map<NodeId, StickyKvKeyGeometry>();
  const zeroInsets = (): ViewportSafeInsets => ({
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  });
  return {
    blockHeaders: [],
    blockTopInset: 0,
    tables,
    kvKeys,
    occlusionRects: [],
    hasActiveSticky: false,
    getSafeInsetsForRect: zeroInsets,
  };
}

interface SpanningChild {
  readonly id: NodeId;
  readonly kvKeyBox?: LayoutNodeBox;
}

function findSpanningAncestorChild(
  arena: LayoutArena,
  box: LayoutNodeBox,
  cursorY: number,
  viewLeft: number,
  viewRight: number,
): SpanningChild | undefined {
  const children = arena.getChildren(box.nodeId);
  if (children.length === 0) return undefined;

  const spans = (child: LayoutNodeBox): boolean =>
    child.rect.y < cursorY &&
    child.rect.y + child.rect.height > cursorY + 1 &&
    child.rect.x < viewRight &&
    child.rect.x + child.rect.width > viewLeft;

  if (box.container === 'kv-grid') {
    const pairCount = Math.ceil(children.length / 2);
    for (let r = 0; r < pairCount; r++) {
      const valueId = children[r * 2 + 1];
      if (valueId === undefined) continue;
      const child = arena.getBox(valueId);
      if (child === undefined || !spans(child)) continue;
      const keyId = children[r * 2];
      const keyBox = keyId !== undefined ? arena.getBox(keyId) : undefined;
      return {
        id: valueId,
        ...(keyBox !== undefined ? { kvKeyBox: keyBox } : {}),
      };
    }
    return undefined;
  }

  for (let i = 0; i < children.length; i++) {
    const id = children[i];
    if (id === undefined) continue;
    const child = arena.getBox(id);
    if (child === undefined || !spans(child)) continue;
    return { id };
  }
  return undefined;
}

export function solveStickyLayout(
  arena: LayoutArena,
  camera: FrameCamera,
  config?: StickySolverConfig,
): StickyFrameState {
  const effectiveConfig = config ?? arena.getStickyConfig();
  if (effectiveConfig?.enabled === false) {
    return createEmptyStickyFrameState();
  }

  const zoom =
    camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
  const viewW = camera.viewportWidth / zoom;
  const viewH = camera.viewportHeight / zoom;
  if (!(viewW > 0) || !(viewH > 0)) {
    return createEmptyStickyFrameState();
  }

  const viewLeft = camera.x;
  const viewTop = camera.y;
  const viewRight = camera.x + viewW;
  const viewBottom = camera.y + viewH;
  const viewportRect: Rect = {
    x: viewLeft,
    y: viewTop,
    width: viewW,
    height: viewH,
  };

  const blockHeaders: StickyBlockHeader[] = [];
  const occlusionRects: StickyOcclusionRect[] = [];
  const baseTopInset = Math.max(
    0,
    Number.isFinite(effectiveConfig?.topInset)
      ? (effectiveConfig?.topInset ?? 0)
      : 0,
  );
  // Clip body-layer DOM text behind the opaque floating top overlay so
  // scrolled-past rows can never bleed through a subpixel seam above sticky
  // headers. Uses 'sticky-1d' rank so sticky headers/ancestors are unclipped.
  if (baseTopInset > 0) {
    occlusionRects.push({
      rect: {
        x: viewLeft,
        y: viewTop,
        width: viewW,
        height: baseTopInset,
      },
      layer: 'sticky-1d',
    });
  }
  // Only push ancestor block headers and KV-grid sticky keys down by the
  // floating top overlay once the viewport is actually scrolled (viewTop > 0.5);
  // at scrollTop <= 0 this prevents spurious root scope headers from covering
  // top rows when a nested table toolbar appears on click.
  const activeTopInset = viewTop > 0.5 ? baseTopInset : 0;
  let accumTop = activeTopInset;

  // -------------------------------------------------------------------------
  // Pass A — Ancestor Block Sticky Stack
  // -------------------------------------------------------------------------
  const enableAncestorHeaders = effectiveConfig?.enableAncestorHeaders ?? true;
  if (
    arena.rootId !== NONE_ID &&
    enableAncestorHeaders &&
    viewH > 0
  ) {
    const barH =
      effectiveConfig?.ancestorBarHeight ??
      Math.max(20, arena.measurer.lineHeight + 2);
    const maxDepth = effectiveConfig?.maxAncestorDepth ?? 3;
    const maxFraction = effectiveConfig?.maxAncestorViewportFraction ?? 0.25;
    const maxStackH = Math.min(maxDepth * barH, viewH * maxFraction);

    let currentId: NodeId | undefined = arena.rootId;
    let currentKvKeyBox: LayoutNodeBox | undefined;
    const visited = new Set<NodeId>();

    while (currentId !== undefined && !visited.has(currentId)) {
      visited.add(currentId);
      const box = arena.getBox(currentId);
      if (box === undefined) break;
      const extras = arena.getExtras(currentId);

      if (
        box.container !== undefined &&
        box.container !== 'data-table' &&
        extras?.isCollapsed !== true
      ) {
        let suppressedByKvKey = false;
        if (currentKvKeyBox !== undefined) {
          const keyRect = currentKvKeyBox.rect;
          const keyVisible =
            keyRect.x + keyRect.width > viewLeft + 24 &&
            keyRect.x < viewRight;
          if (keyVisible) suppressedByKvKey = true;
        }

        const rawLabel = box.descriptor.stickyTitle;
        const label = typeof rawLabel === 'string' ? rawLabel : '';
        const cursorYForSelf = viewTop + accumTop;
        const scrolledPastTop =
          box.rect.y < cursorYForSelf &&
          box.rect.y + box.rect.height > cursorYForSelf + 1 &&
          box.rect.x < viewRight &&
          box.rect.x + box.rect.width > viewLeft;
        const qualifies =
          scrolledPastTop &&
          !suppressedByKvKey &&
          label.length > 0 &&
          box.rect.height > barH * 2;

        if (
          qualifies &&
          accumTop - activeTopInset + barH <= maxStackH + 1e-9
        ) {
          const slotY = Math.min(
            viewTop + accumTop,
            box.rect.y + box.rect.height - barH,
          );
          if (slotY + barH > viewTop + activeTopInset) {
            const barX = Math.max(box.rect.x, viewLeft);
            const barRight = Math.min(
              box.rect.x + box.rect.width,
              viewRight,
            );
            const barW = Math.max(0, barRight - barX);
            if (barW >= 24) {
              const headerRect: Rect = {
                x: barX,
                y: slotY,
                width: barW,
                height: barH,
              };
              const foldRect: Rect | undefined =
                box.descriptor.collapsible === true &&
                extras?.foldRect !== undefined
                  ? {
                      x: barX + 2,
                      y:
                        slotY +
                        Math.max(0, (barH - extras.foldRect.height) / 2),
                      width: extras.foldRect.width,
                      height: extras.foldRect.height,
                    }
                  : undefined;
              const summary = box.descriptor.stickySummary;
              const header: StickyBlockHeader = {
                nodeId: box.nodeId,
                depth: blockHeaders.length,
                label,
                ...(summary !== undefined ? { summary } : {}),
                hue: box.descriptor.hue,
                decor: box.descriptor.decor,
                rect: headerRect,
                ...(foldRect !== undefined ? { foldRect } : {}),
                blockRect: box.rect,
              };
              blockHeaders.push(header);
              accumTop = Math.max(accumTop, slotY + barH - viewTop);
              occlusionRects.push({
                rect: headerRect,
                layer: 'sticky-ancestor',
              });
            }
          }
        }
      }

      const cursorY = viewTop + accumTop;
      const next = findSpanningAncestorChild(
        arena,
        box,
        cursorY,
        viewLeft,
        viewRight,
      );
      if (next === undefined) break;
      currentId = next.id;
      currentKvKeyBox = next.kvKeyBox;
    }
  }

  const blockTopInset = accumTop;

  // -------------------------------------------------------------------------
  // Pass B — DataTable 2D Sticky
  // -------------------------------------------------------------------------
  const enableTableStickyHeader =
    effectiveConfig?.enableTableStickyHeader ?? true;
  const enableTableStickyFooter =
    effectiveConfig?.enableTableStickyFooter ?? true;
  const enableTableFrozenLeft =
    effectiveConfig?.enableTableFrozenLeft ?? true;
  const minScrollingTableWidth =
    effectiveConfig?.minScrollingTableWidth ?? 64;
  const footerBottomInset = Math.max(
    0,
    Number.isFinite(effectiveConfig?.footerBottomInset)
      ? (effectiveConfig?.footerBottomInset ?? 0)
      : 0,
  );

  const tables = new Map<NodeId, StickyTableGeometry>();
  const tableRegionsById = new Map<NodeId, DataTableLayoutResult>();
  const tableTopInsets = new Map<NodeId, number>();

  const ancestorInsetForRect = (
    containerRect: Rect,
    excludeNodeId?: NodeId,
    floorInset = activeTopInset,
  ): number => {
    let maxBottom = viewTop + floorInset;
    for (const header of blockHeaders) {
      if (excludeNodeId !== undefined && header.nodeId === excludeNodeId) {
        continue;
      }
      if (!rectContainsRect(header.blockRect, containerRect)) continue;
      const headerBottom = header.rect.y + header.rect.height;
      if (headerBottom > maxBottom) maxBottom = headerBottom;
    }
    return Math.max(0, maxBottom - viewTop);
  };

  for (const table of arena.tableRegions()) {
    const tableExtras = arena.getExtras(table.tableId);
    if (tableExtras?.isCollapsed === true) continue;
    if (!rectsIntersect(table.rect, viewportRect)) continue;

    // DataTable headers always clear baseTopInset (including during negative
    // overscroll in Table mode as the header slides smoothly into the toolbar).
    const tableTopInset = ancestorInsetForRect(
      table.rect,
      table.tableId,
      baseTopInset,
    );
    tableTopInsets.set(table.tableId, tableTopInset);
    tableRegionsById.set(table.tableId, table);

    // Sticky header
    const tableHeaderTop = table.rect.y;
    const headerEnabled =
      enableTableStickyHeader &&
      table.meta.stickyHeader !== false &&
      table.headers.length > 0 &&
      table.visibleRowCount > 0;
    const dataBottom =
      table.rowsStartY +
      Math.max(0, table.visibleRowCount) * table.rowStepY -
      (table.visibleRowCount > 0 ? table.rowStepY - table.rowHeight : 0);
    let headerY = headerEnabled
      ? computeVirtualStickyY(
          viewTop,
          tableHeaderTop,
          Math.max(tableHeaderTop + table.headerHeight, dataBottom),
          table.headerHeight,
          tableTopInset,
        )
      : tableHeaderTop;
    let isHeaderSticky = headerEnabled && headerY > tableHeaderTop;

    // Sticky footer
    let footerY: number | undefined;
    let isFooterSticky = false;
    const footerEnabled =
      enableTableStickyFooter &&
      table.meta.stickyFooter !== false &&
      table.footerRect !== undefined &&
      table.footerCells !== undefined &&
      table.visibleRowCount > 0;
    if (table.footerRect !== undefined) {
      const naturalFooterY = table.footerRect.y;
      const footerH = table.footerRect.height;
      const minFooterY = Math.min(
        naturalFooterY,
        headerY + table.headerHeight + Math.max(1, table.rowHeight),
      );
      const desiredFooterY = viewBottom - footerBottomInset - footerH;
      footerY = footerEnabled
        ? Math.max(minFooterY, Math.min(naturalFooterY, desiredFooterY))
        : naturalFooterY;
      isFooterSticky =
        footerEnabled &&
        footerY < naturalFooterY &&
        table.rect.y + table.headerHeight < footerY;
      if (isFooterSticky && headerY + table.headerHeight > footerY) {
        headerY = Math.max(tableHeaderTop, footerY - table.headerHeight);
        isHeaderSticky = headerEnabled && headerY > tableHeaderTop;
      }
    }

    // Frozen left column(s)
    let pinnedCount = 0;
    for (let i = 0; i < table.columns.length; i++) {
      const col = table.columns[i];
      if (col === undefined) break;
      if (col.pinned === 'left' && !isExtraColumn(col)) {
        pinnedCount += 1;
      } else {
        break;
      }
    }
    const rawMetaFrozen = table.meta.frozenLeftCols ?? 0;
    const metaFrozenCount = Number.isFinite(rawMetaFrozen)
      ? Math.max(0, Math.floor(rawMetaFrozen))
      : 0;
    let maxFreezable = Math.max(0, table.columns.length - 1);
    for (let i = 0; i < table.columns.length; i++) {
      const col = table.columns[i];
      if (col !== undefined && isExtraColumn(col)) {
        maxFreezable = Math.min(maxFreezable, i);
        break;
      }
    }
    const frozenColCount = Math.min(
      maxFreezable,
      Math.max(pinnedCount, metaFrozenCount),
    );

    let frozenWidth = 0;
    if (frozenColCount > 0) {
      const lastColIndex = frozenColCount - 1;
      const lastColX = table.colX[lastColIndex];
      const lastColW = table.colWidths[lastColIndex];
      if (lastColX !== undefined && lastColW !== undefined) {
        frozenWidth = lastColX + lastColW - table.rect.x;
      }
    }

    const canFreeze =
      enableTableFrozenLeft &&
      frozenColCount > 0 &&
      frozenWidth > 0 &&
      viewW > frozenWidth + minScrollingTableWidth &&
      table.rect.width > frozenWidth + minScrollingTableWidth;
    const frozenOriginX = canFreeze
      ? computeVirtualStickyX(
          viewLeft,
          table.rect.x,
          table.rect.x + table.rect.width,
          frozenWidth,
          0,
        )
      : table.rect.x;
    const isLeftFrozen = canFreeze && frozenOriginX > table.rect.x;

    // Band rects
    const bandLeft = Math.max(table.rect.x, viewLeft);
    const bandRight = Math.min(table.rect.x + table.rect.width, viewRight);
    const bandWidth = Math.max(0, bandRight - bandLeft);

    const headerBandRect: Rect | undefined =
      isHeaderSticky && bandWidth > 0
        ? {
            x: bandLeft,
            y: headerY,
            width: bandWidth,
            height: table.headerHeight,
          }
        : undefined;
    const footerBandRect: Rect | undefined =
      isFooterSticky &&
      bandWidth > 0 &&
      footerY !== undefined &&
      table.footerRect !== undefined
        ? {
            x: bandLeft,
            y: footerY,
            width: bandWidth,
            height: table.footerRect.height,
          }
        : undefined;
    const frozenBandRect: Rect | undefined = isLeftFrozen
      ? (() => {
          const frozenTop = headerY + table.headerHeight;
          const frozenBottom = footerY ?? dataBottom;
          return {
            x: frozenOriginX,
            y: frozenTop,
            width: frozenWidth,
            height: Math.max(0, frozenBottom - frozenTop),
          };
        })()
      : undefined;
    const topLeftCornerRect: Rect | undefined =
      isHeaderSticky && isLeftFrozen
        ? {
            x: frozenOriginX,
            y: headerY,
            width: frozenWidth,
            height: table.headerHeight,
          }
        : undefined;
    const bottomLeftCornerRect: Rect | undefined =
      isFooterSticky &&
      isLeftFrozen &&
      footerY !== undefined &&
      table.footerRect !== undefined
        ? {
            x: frozenOriginX,
            y: footerY,
            width: frozenWidth,
            height: table.footerRect.height,
          }
        : undefined;

    if (headerBandRect !== undefined) {
      occlusionRects.push({ rect: headerBandRect, layer: 'sticky-1d' });
    }
    if (footerBandRect !== undefined) {
      occlusionRects.push({ rect: footerBandRect, layer: 'sticky-1d' });
    }
    if (frozenBandRect !== undefined) {
      occlusionRects.push({ rect: frozenBandRect, layer: 'sticky-1d' });
    }
    if (topLeftCornerRect !== undefined) {
      occlusionRects.push({ rect: topLeftCornerRect, layer: 'sticky-2d' });
    }
    if (bottomLeftCornerRect !== undefined) {
      occlusionRects.push({
        rect: bottomLeftCornerRect,
        layer: 'sticky-2d',
      });
    }

    const geometry: StickyTableGeometry = {
      tableId: table.tableId,
      headerY,
      isHeaderSticky,
      ...(footerY !== undefined ? { footerY } : {}),
      isFooterSticky,
      frozenColCount,
      frozenOriginX,
      frozenWidth,
      isLeftFrozen,
      ...(headerBandRect !== undefined ? { headerBandRect } : {}),
      ...(footerBandRect !== undefined ? { footerBandRect } : {}),
      ...(frozenBandRect !== undefined ? { frozenBandRect } : {}),
      ...(topLeftCornerRect !== undefined ? { topLeftCornerRect } : {}),
      ...(bottomLeftCornerRect !== undefined
        ? { bottomLeftCornerRect }
        : {}),
    };
    tables.set(table.tableId, geometry);
  }

  // -------------------------------------------------------------------------
  // Pass C — KV-Grid Sticky Keys (visible traversal only)
  // -------------------------------------------------------------------------
  const kvKeys = new Map<NodeId, StickyKvKeyGeometry>();
  const kvTopInsetConfig = effectiveConfig?.kvTopInset ?? 2;

  const visitVisible = (nodeId: NodeId): void => {
    const box = arena.getBox(nodeId);
    if (box === undefined) return;
    if (!rectsIntersect(box.rect, viewportRect)) return;

    const extras = arena.getExtras(nodeId);
    if (
      extras?.isKvKey === true &&
      box.descriptor.stickyHeader !== false &&
      extras.kvRowTop !== undefined &&
      extras.kvRowBottom !== undefined &&
      extras.kvLabelHeight !== undefined
    ) {
      const parentBox = arena.getBox(box.parentId);
      const parentRect = parentBox !== undefined ? parentBox.rect : box.rect;
      const ancestorInset = ancestorInsetForRect(parentRect);
      const topInset = Math.max(activeTopInset + kvTopInsetConfig, ancestorInset);
      const stickyY = computeVirtualStickyY(
        viewTop,
        extras.kvRowTop,
        extras.kvRowBottom,
        extras.kvLabelHeight,
        topInset,
      );
      const deltaY = stickyY - extras.kvRowTop;
      const isSticky = deltaY > 0.001;
      const visualRect: Rect = {
        x: box.rect.x,
        y: stickyY,
        width: box.rect.width,
        height: extras.kvLabelHeight,
      };
      const foldRect: Rect | undefined =
        extras.foldRect !== undefined
          ? {
              x: extras.foldRect.x,
              y: extras.foldRect.y + deltaY,
              width: extras.foldRect.width,
              height: extras.foldRect.height,
            }
          : undefined;
      kvKeys.set(nodeId, {
        nodeId,
        stickyY,
        deltaY,
        isSticky,
        visualRect,
        ...(foldRect !== undefined ? { foldRect } : {}),
      });
    }

    if (box.container === undefined) return;
    const children = arena.getChildren(nodeId);
    if (children.length === 0) return;

    const visitChildIfVisible = (childId: NodeId | undefined): void => {
      if (childId === undefined) return;
      const child = arena.getBox(childId);
      if (child === undefined) return;
      if (!rectsIntersect(child.rect, viewportRect)) return;
      visitVisible(childId);
    };

    switch (box.container) {
      case 'stack': {
        let lo = 0;
        let hi = children.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const id = children[mid];
          if (id === undefined) {
            hi = mid;
            continue;
          }
          const cb = arena.getBox(id);
          if (cb === undefined) {
            hi = mid;
            continue;
          }
          if (cb.rect.y + cb.rect.height <= viewTop) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        for (let i = lo; i < children.length; i++) {
          const id = children[i];
          if (id === undefined) continue;
          const cb = arena.getBox(id);
          if (cb === undefined) continue;
          if (cb.rect.y >= viewBottom) break;
          if (rectsIntersect(cb.rect, viewportRect)) visitVisible(id);
        }
        break;
      }

      case 'inline-flow': {
        for (const id of children) visitChildIfVisible(id);
        break;
      }

      case 'kv-grid': {
        const kvMeta = extras?.kvMeta;
        if (kvMeta !== undefined) {
          const starts = kvMeta.rowGroupTops;
          const ends = kvMeta.rowGroupBottoms;
          const rowCount = Math.min(starts.length, ends.length);
          let lo = 0;
          let hi = rowCount;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            const end = ends[mid];
            if (end === undefined || end <= viewTop) {
              lo = mid + 1;
            } else {
              hi = mid;
            }
          }
          for (let r = lo; r < rowCount; r++) {
            const start = starts[r];
            if (start === undefined) continue;
            if (start >= viewBottom) break;
            const keyId = children[r * 2];
            const valueId = children[r * 2 + 1];
            visitChildIfVisible(keyId);
            visitChildIfVisible(valueId);
          }
          break;
        }
        const pairCount = Math.ceil(children.length / 2);
        let lo = 0;
        let hi = pairCount;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const keyId = children[mid * 2];
          if (keyId === undefined) {
            hi = mid;
            continue;
          }
          const keyBox = arena.getBox(keyId);
          if (keyBox === undefined) {
            hi = mid;
            continue;
          }
          if (keyBox.rect.y + keyBox.rect.height <= viewTop) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        for (let r = lo; r < pairCount; r++) {
          const keyId = children[r * 2];
          if (keyId === undefined) continue;
          const keyBox = arena.getBox(keyId);
          if (keyBox === undefined) continue;
          if (keyBox.rect.y >= viewBottom) break;
          visitChildIfVisible(keyId);
          visitChildIfVisible(children[r * 2 + 1]);
        }
        break;
      }

      case 'matrix-grid': {
        const matrixMeta = extras?.matrixMeta;
        if (matrixMeta === undefined) {
          for (const id of children) visitChildIfVisible(id);
          break;
        }
        let rowLo = 0;
        let rowHi = matrixMeta.rowY.length;
        while (rowLo < rowHi) {
          const mid = (rowLo + rowHi) >> 1;
          const ry = matrixMeta.rowY[mid];
          const rh = matrixMeta.rowHeights[mid];
          if (ry === undefined || rh === undefined) {
            rowHi = mid;
            continue;
          }
          if (ry + rh <= viewTop) {
            rowLo = mid + 1;
          } else {
            rowHi = mid;
          }
        }
        let colLo = 0;
        let colHi = matrixMeta.colX.length;
        while (colLo < colHi) {
          const mid = (colLo + colHi) >> 1;
          const cx = matrixMeta.colX[mid];
          const cw = matrixMeta.colWidths[mid];
          if (cx === undefined || cw === undefined) {
            colHi = mid;
            continue;
          }
          if (cx + cw <= viewLeft) {
            colLo = mid + 1;
          } else {
            colHi = mid;
          }
        }
        for (let r = rowLo; r < matrixMeta.rowY.length; r++) {
          const ry = matrixMeta.rowY[r];
          if (ry === undefined) continue;
          if (ry >= viewBottom) break;
          for (let c = colLo; c < matrixMeta.colX.length; c++) {
            const cx = matrixMeta.colX[c];
            if (cx === undefined) continue;
            if (cx >= viewRight) break;
            const idx = r * matrixMeta.cols + c;
            visitChildIfVisible(children[idx]);
          }
        }
        break;
      }

      default: {
        for (const id of children) visitChildIfVisible(id);
        break;
      }
    }
  };

  if (arena.rootId !== NONE_ID) {
    const rootBox = arena.getBox(arena.rootId);
    if (rootBox !== undefined && rectsIntersect(rootBox.rect, viewportRect)) {
      visitVisible(arena.rootId);
    }
  }

  let hasActiveSticky = blockHeaders.length > 0;
  if (!hasActiveSticky) {
    for (const tableGeom of tables.values()) {
      if (
        tableGeom.isHeaderSticky ||
        tableGeom.isFooterSticky ||
        tableGeom.isLeftFrozen
      ) {
        hasActiveSticky = true;
        break;
      }
    }
  }
  if (!hasActiveSticky) {
    for (const kvGeom of kvKeys.values()) {
      if (kvGeom.isSticky) {
        hasActiveSticky = true;
        break;
      }
    }
  }

  const getSafeInsetsForRect = (
    targetWorldRect: Rect,
    tableId?: NodeId,
  ): ViewportSafeInsets => {
    let top = Math.max(baseTopInset, blockTopInset);
    let bottom = 0;
    let left = 0;
    const right = 0;

    let matched: StickyTableGeometry | undefined;
    if (tableId !== undefined) {
      matched = tables.get(tableId);
    }
    if (matched === undefined) {
      for (const [id, geom] of tables) {
        const region = tableRegionsById.get(id);
        if (
          region !== undefined &&
          rectContainsRect(region.rect, targetWorldRect)
        ) {
          matched = geom;
          break;
        }
      }
    }
    if (matched === undefined) {
      for (const [id, geom] of tables) {
        const region = tableRegionsById.get(id);
        if (
          region !== undefined &&
          rectsIntersect(region.rect, targetWorldRect)
        ) {
          matched = geom;
          break;
        }
      }
    }

    let region: DataTableLayoutResult | undefined =
      matched !== undefined ? tableRegionsById.get(matched.tableId) : undefined;
    if (region === undefined && tableId !== undefined) {
      region = arena.getTableRegion(tableId);
    }
    if (region === undefined) {
      for (const candidate of arena.tableRegions()) {
        if (rectContainsRect(candidate.rect, targetWorldRect)) {
          region = candidate;
          break;
        }
      }
    }
    if (region === undefined) {
      for (const candidate of arena.tableRegions()) {
        if (rectsIntersect(candidate.rect, targetWorldRect)) {
          region = candidate;
          break;
        }
      }
    }

    if (region !== undefined) {
      const ancestorInset = tableTopInsets.get(region.tableId) ?? 0;
      if (
        enableTableStickyHeader &&
        region.headers.length > 0 &&
        region.meta.stickyHeader !== false &&
        targetWorldRect.y >= region.rowsStartY
      ) {
        top = Math.max(top, ancestorInset + region.headerHeight);
      }
      if (
        enableTableStickyFooter &&
        region.footerRect !== undefined &&
        region.meta.stickyFooter !== false &&
        targetWorldRect.y >= region.rowsStartY &&
        targetWorldRect.y + targetWorldRect.height <= region.footerRect.y
      ) {
        bottom = Math.max(bottom, region.footerRect.height);
      }
      let frozenW = matched?.frozenWidth ?? 0;
      if (matched === undefined && enableTableFrozenLeft) {
        let pinned = 0;
        for (let i = 0; i < region.columns.length; i++) {
          const col = region.columns[i];
          if (col !== undefined && col.pinned === 'left' && !isExtraColumn(col)) {
            pinned += 1;
          } else {
            break;
          }
        }
        const metaFrozen = Number.isFinite(region.meta.frozenLeftCols ?? 0)
          ? Math.max(0, Math.floor(region.meta.frozenLeftCols ?? 0))
          : 0;
        let maxF = Math.max(0, region.columns.length - 1);
        for (let i = 0; i < region.columns.length; i++) {
          const col = region.columns[i];
          if (col !== undefined && isExtraColumn(col)) {
            maxF = Math.min(maxF, i);
            break;
          }
        }
        const fCount = Math.min(maxF, Math.max(pinned, metaFrozen));
        if (fCount > 0) {
          const lx = region.colX[fCount - 1];
          const lw = region.colWidths[fCount - 1];
          if (lx !== undefined && lw !== undefined) {
            const candidateW = lx + lw - region.rect.x;
            if (
              candidateW > 0 &&
              viewW > candidateW + minScrollingTableWidth &&
              region.rect.width > candidateW + minScrollingTableWidth
            ) {
              frozenW = candidateW;
            }
          }
        }
      }
      if (
        frozenW > 0 &&
        targetWorldRect.x >= region.rect.x + frozenW
      ) {
        left = Math.max(left, frozenW);
      }
    }

    return { top, bottom, left, right };
  };

  return {
    blockHeaders,
    blockTopInset,
    ...(baseTopInset > 0 ? { topOverlayInset: baseTopInset } : {}),
    tables,
    kvKeys,
    occlusionRects,
    hasActiveSticky,
    getSafeInsetsForRect,
  };
}
