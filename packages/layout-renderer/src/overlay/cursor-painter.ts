import type {
  DocReader,
  NodeId,
  SemanticSelection,
} from '@typetree/core';
import { FLAG_IS_KEY } from '@typetree/core';
import type {
  ContainerKind,
  FrameCamera,
  LayoutNodeBox,
  LayoutReader,
  OverlayCursorVisual,
  Rect,
  ThemePaletteSnapshot,
} from '../contracts.js';
import { resolveContextDpr, snapFillPx } from '../render/pixel-snap.js';

interface ChildEntry {
  readonly id: NodeId;
  readonly rect: Rect;
}

interface RowGroup {
  readonly rect: Rect;
  readonly start: number;
  readonly end: number;
}

function unionTwo(a: Rect, b: Rect): Rect {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function unionRects(rects: readonly Rect[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    if (rect.x < minX) minX = rect.x;
    if (rect.y < minY) minY = rect.y;
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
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

function makeEmptyCursor(
  orientation: 'vertical' | 'horizontal',
  rect: Rect,
  focused: boolean,
): OverlayCursorVisual {
  const inset = 4;
  const padX = Math.min(inset, Math.max(0, rect.width / 2));
  const padY = Math.min(inset, Math.max(0, rect.height / 2));
  if (orientation === 'horizontal') {
    return {
      orientation,
      x: rect.x + padX,
      y: rect.y + rect.height / 2,
      length: Math.max(0, rect.width - padX * 2),
      focused,
    };
  }
  return {
    orientation,
    x: rect.x + padX,
    y: rect.y + padY,
    length: Math.max(0, rect.height - padY * 2),
    focused,
  };
}

function emptyContainerOrientation(
  container: ContainerKind | undefined,
  parentBox: LayoutNodeBox,
): 'vertical' | 'horizontal' {
  if (container === 'kv-grid' || container === 'stack' || container === 'data-table') {
    return 'horizontal';
  }
  if (container === 'inline-flow') return 'vertical';
  if (container === 'matrix-grid') {
    const cols = Math.max(1, parentBox.columns ?? parentBox.descriptor.columns ?? 1);
    return cols === 1 ? 'horizontal' : 'vertical';
  }
  return 'vertical';
}

function groupRows(entries: readonly ChildEntry[]): {
  rows: RowGroup[];
  rowOfIndex: number[];
} {
  const rows: RowGroup[] = [];
  const rowOfIndex: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const rect = entries[i]!.rect;
    if (rows.length === 0) {
      rows.push({ rect, start: i, end: i + 1 });
      rowOfIndex.push(0);
      continue;
    }
    const lastRowIndex = rows.length - 1;
    const lastRow = rows[lastRowIndex]!;
    const rowRect = lastRow.rect;
    const verticallyOverlaps =
      rect.y < rowRect.y + rowRect.height - 2 &&
      rect.y + rect.height > rowRect.y + 2;
    const sameY = Math.abs(rect.y - rowRect.y) <= 2;
    if (verticallyOverlaps || sameY) {
      rows[lastRowIndex] = {
        rect: unionTwo(rowRect, rect),
        start: lastRow.start,
        end: i + 1,
      };
      rowOfIndex.push(lastRowIndex);
    } else {
      rows.push({ rect, start: i, end: i + 1 });
      rowOfIndex.push(rows.length - 1);
    }
  }
  return { rows, rowOfIndex };
}

function computeRowsForTable(
  layout: LayoutReader,
  parentId: NodeId,
  tableMeta: LayoutNodeBox['descriptor']['tableMeta'],
  rowIds: readonly NodeId[],
  targetIdx: number,
): { rowRects: Rect[]; effectiveIdx: number } {
  const rowRects: Rect[] = [];
  let effectiveIdx = 0;
  for (let i = 0; i < rowIds.length; i++) {
    const rowId = rowIds[i]!;
    const box = layout.getBox(rowId);
    if (box !== undefined) {
      rowRects.push(box.rect);
      if (i < targetIdx) effectiveIdx++;
      continue;
    }
    if (tableMeta !== undefined) {
      const cellRects: Rect[] = [];
      for (const col of tableMeta.columns) {
        const cellRect = layout.getCellRect(parentId, rowId, col.key);
        if (cellRect !== undefined) cellRects.push(cellRect);
      }
      if (cellRects.length > 0) {
        rowRects.push(unionRects(cellRects));
        if (i < targetIdx) effectiveIdx++;
      }
    }
  }
  return { rowRects, effectiveIdx };
}

function horizontalRowBetween(
  rowRects: readonly Rect[],
  idx: number,
  focused: boolean,
): OverlayCursorVisual | null {
  if (rowRects.length === 0) return null;
  if (idx <= 0) {
    const first = rowRects[0]!;
    return {
      orientation: 'horizontal',
      x: first.x,
      y: first.y,
      length: first.width,
      focused,
    };
  }
  if (idx >= rowRects.length) {
    const last = rowRects[rowRects.length - 1]!;
    return {
      orientation: 'horizontal',
      x: last.x,
      y: last.y + last.height,
      length: last.width,
      focused,
    };
  }
  const prev = rowRects[idx - 1]!;
  const next = rowRects[idx]!;
  const x = Math.min(prev.x, next.x);
  const rightEdge = Math.max(prev.x + prev.width, next.x + next.width);
  return {
    orientation: 'horizontal',
    x,
    y: (prev.y + prev.height + next.y) / 2,
    length: Math.max(0, rightEdge - x),
    focused,
  };
}

export function computeCursorVisual(
  selection: SemanticSelection | null,
  layout: LayoutReader,
  reader: DocReader,
  focused: boolean,
): OverlayCursorVisual | null {
  if (selection === null || selection.type !== 'slot') return null;
  if (!reader.exists(selection.parentId)) return null;
  if (!Number.isInteger(selection.index) || selection.index < 0) return null;

  const parentBox = layout.getBox(selection.parentId);
  if (parentBox === undefined) return null;

  const container = parentBox.container ?? parentBox.descriptor.container;

  // Data-table: rows come from tableMeta.rowIds, descriptor children, or reader children.
  if (container === 'data-table') {
    const tableMeta = parentBox.descriptor.tableMeta;
    const descriptorChildren = parentBox.descriptor.children;
    let rowIds: readonly NodeId[];
    if (tableMeta !== undefined && tableMeta.rowIds.length > 0) {
      rowIds = tableMeta.rowIds;
    } else if (descriptorChildren !== undefined && descriptorChildren.length > 0) {
      rowIds = descriptorChildren;
    } else {
      rowIds = [...reader.childrenOf(selection.parentId)];
    }

    const clampedIdx = Math.min(selection.index, rowIds.length);
    const { rowRects, effectiveIdx } = computeRowsForTable(
      layout,
      selection.parentId,
      tableMeta,
      rowIds,
      clampedIdx,
    );
    if (rowRects.length === 0) {
      return makeEmptyCursor('horizontal', parentBox.rect, focused);
    }
    const visual = horizontalRowBetween(rowRects, effectiveIdx, focused);
    return visual ?? makeEmptyCursor('horizontal', parentBox.rect, focused);
  }

  const parentColumns = Math.max(
    1,
    parentBox.columns ?? parentBox.descriptor.columns ?? 1,
  );
  const useOuterRect =
    container === 'kv-grid' ||
    container === 'stack' ||
    (container === 'matrix-grid' && parentColumns === 1);

  const descriptorChildren = parentBox.descriptor.children;
  const childIds: readonly NodeId[] =
    descriptorChildren !== undefined && descriptorChildren.length > 0
      ? descriptorChildren
      : [...reader.childrenOf(selection.parentId)];
  const idx = Math.min(selection.index, childIds.length);

  const entries: ChildEntry[] = [];
  let effectiveIdx = 0;
  for (let i = 0; i < childIds.length; i++) {
    const id = childIds[i]!;
    const box = layout.getBox(id);
    if (box !== undefined) {
      const rect = useOuterRect
        ? (layout.getOuterRect?.(id) ?? box.rect)
        : box.rect;
      entries.push({ id, rect });
      if (i < idx) effectiveIdx++;
    }
  }

  if (childIds.length === 0 || entries.length === 0) {
    return makeEmptyCursor(
      emptyContainerOrientation(container, parentBox),
      parentBox.rect,
      focused,
    );
  }

  if (container === 'kv-grid') {
    const { rows, rowOfIndex } = groupRows(entries);

    if (effectiveIdx > 0 && effectiveIdx < entries.length) {
      const prev = entries[effectiveIdx - 1]!;
      const next = entries[effectiveIdx]!;
      const prevIsKey = (reader.flags(prev.id) & FLAG_IS_KEY) !== 0;
      const sameRow = rowOfIndex[effectiveIdx - 1] === rowOfIndex[effectiveIdx];
      const nextToRight = next.rect.x >= prev.rect.x + prev.rect.width - 2;
      if (prevIsKey && sameRow && nextToRight) {
        const x = (prev.rect.x + prev.rect.width + next.rect.x) / 2;
        const y = Math.min(prev.rect.y, next.rect.y);
        const bottom = Math.max(
          prev.rect.y + prev.rect.height,
          next.rect.y + next.rect.height,
        );
        return {
          orientation: 'vertical',
          x,
          y,
          length: Math.max(0, bottom - y),
          focused,
        };
      }
    }

    if (effectiveIdx <= 0) {
      const firstRow = rows[0]!.rect;
      return {
        orientation: 'horizontal',
        x: firstRow.x,
        y: firstRow.y,
        length: firstRow.width,
        focused,
      };
    }
    if (effectiveIdx >= entries.length) {
      const lastRow = rows[rows.length - 1]!.rect;
      return {
        orientation: 'horizontal',
        x: lastRow.x,
        y: lastRow.y + lastRow.height,
        length: lastRow.width,
        focused,
      };
    }

    const prevEntry = entries[effectiveIdx - 1]!;
    const nextEntry = entries[effectiveIdx]!;
    const prevRowIndex = rowOfIndex[effectiveIdx - 1] ?? rows.length - 1;
    const nextRowIndex = rowOfIndex[effectiveIdx] ?? rows.length - 1;
    const prevRow = rows[prevRowIndex]?.rect ?? prevEntry.rect;
    const nextRow = rows[nextRowIndex]?.rect ?? nextEntry.rect;
    const x = Math.min(prevRow.x, nextRow.x);
    const rightEdge = Math.max(
      prevRow.x + prevRow.width,
      nextRow.x + nextRow.width,
    );
    return {
      orientation: 'horizontal',
      x,
      y: (prevRow.y + prevRow.height + nextRow.y) / 2,
      length: Math.max(0, rightEdge - x),
      focused,
    };
  }

  if (container === 'stack') {
    const visual = horizontalRowBetween(
      entries.map((entry) => entry.rect),
      effectiveIdx,
      focused,
    );
    return visual ?? makeEmptyCursor('horizontal', parentBox.rect, focused);
  }

  if (container === 'inline-flow') {
    if (effectiveIdx <= 0) {
      const first = entries[0]!.rect;
      return {
        orientation: 'vertical',
        x: first.x,
        y: first.y,
        length: first.height,
        focused,
      };
    }
    if (effectiveIdx >= entries.length) {
      const last = entries[entries.length - 1]!.rect;
      return {
        orientation: 'vertical',
        x: last.x + last.width,
        y: last.y,
        length: last.height,
        focused,
      };
    }
    const prev = entries[effectiveIdx - 1]!.rect;
    const next = entries[effectiveIdx]!.rect;
    if (next.y >= prev.y + prev.height - 2) {
      return {
        orientation: 'vertical',
        x: next.x,
        y: next.y,
        length: next.height,
        focused,
      };
    }
    const x = (prev.x + prev.width + next.x) / 2;
    const y = Math.min(prev.y, next.y);
    const bottom = Math.max(prev.y + prev.height, next.y + next.height);
    return {
      orientation: 'vertical',
      x,
      y,
      length: Math.max(0, bottom - y),
      focused,
    };
  }

  if (container === 'matrix-grid') {
    const cols = Math.max(1, parentBox.columns ?? parentBox.descriptor.columns ?? 1);
    if (cols === 1) {
      const visual = horizontalRowBetween(
        entries.map((entry) => entry.rect),
        effectiveIdx,
        focused,
      );
      return visual ?? makeEmptyCursor('horizontal', parentBox.rect, focused);
    }

    if (effectiveIdx <= 0) {
      const first = entries[0]!.rect;
      return {
        orientation: 'vertical',
        x: first.x,
        y: first.y,
        length: first.height,
        focused,
      };
    }
    if (effectiveIdx >= entries.length) {
      const last = entries[entries.length - 1]!.rect;
      return {
        orientation: 'vertical',
        x: last.x + last.width,
        y: last.y,
        length: last.height,
        focused,
      };
    }
    const prev = entries[effectiveIdx - 1]!.rect;
    const next = entries[effectiveIdx]!.rect;
    const sameRow =
      effectiveIdx % cols !== 0 && next.y < prev.y + prev.height - 2;
    if (sameRow) {
      const x = (prev.x + prev.width + next.x) / 2;
      const y = Math.min(prev.y, next.y);
      const bottom = Math.max(prev.y + prev.height, next.y + next.height);
      return {
        orientation: 'vertical',
        x,
        y,
        length: Math.max(0, bottom - y),
        focused,
      };
    }
    return {
      orientation: 'vertical',
      x: next.x,
      y: next.y,
      length: next.height,
      focused,
    };
  }

  // Unknown / unspecified container: infer from child geometry.
  if (effectiveIdx <= 0) {
    const first = entries[0]!.rect;
    if (entries.length > 1) {
      const second = entries[1]!.rect;
      if (second.y >= first.y + first.height - 2) {
        return {
          orientation: 'horizontal',
          x: first.x,
          y: first.y,
          length: first.width,
          focused,
        };
      }
    }
    return {
      orientation: 'vertical',
      x: first.x,
      y: first.y,
      length: first.height,
      focused,
    };
  }
  if (effectiveIdx >= entries.length) {
    const last = entries[entries.length - 1]!.rect;
    if (entries.length > 1) {
      const prev = entries[entries.length - 2]!.rect;
      if (last.y >= prev.y + prev.height - 2) {
        return {
          orientation: 'horizontal',
          x: last.x,
          y: last.y + last.height,
          length: last.width,
          focused,
        };
      }
    }
    return {
      orientation: 'vertical',
      x: last.x + last.width,
      y: last.y,
      length: last.height,
      focused,
    };
  }

  const prev = entries[effectiveIdx - 1]!.rect;
  const next = entries[effectiveIdx]!.rect;
  if (next.y >= prev.y + prev.height - 2) {
    const x = Math.min(prev.x, next.x);
    const rightEdge = Math.max(prev.x + prev.width, next.x + next.width);
    return {
      orientation: 'horizontal',
      x,
      y: (prev.y + prev.height + next.y) / 2,
      length: Math.max(0, rightEdge - x),
      focused,
    };
  }
  const x = (prev.x + prev.width + next.x) / 2;
  const y = Math.min(prev.y, next.y);
  const bottom = Math.max(prev.y + prev.height, next.y + next.height);
  return {
    orientation: 'vertical',
    x,
    y,
    length: Math.max(0, bottom - y),
    focused,
  };
}

export function paintOverlayCursor(
  ctx: CanvasRenderingContext2D,
  camera: FrameCamera,
  cursor: OverlayCursorVisual | null,
  palette: ThemePaletteSnapshot,
  blinkPhase = 0,
  dpr?: number,
): void {
  if (cursor === null) return;

  ctx.save();
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';

  try {
    const zoom =
      camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
    const safeDpr = resolveContextDpr(ctx, dpr);
    const sx = snapFillPx((cursor.x - camera.x) * zoom, safeDpr);
    const sy = snapFillPx((cursor.y - camera.y) * zoom, safeDpr);
    const rawEnd =
      cursor.orientation === 'vertical'
        ? snapFillPx((cursor.y + cursor.length - camera.y) * zoom, safeDpr)
        : snapFillPx((cursor.x + cursor.length - camera.x) * zoom, safeDpr);
    const len = Math.max(
      4,
      cursor.orientation === 'vertical' ? rawEnd - sy : rawEnd - sx,
    );

    const phase = Number.isFinite(blinkPhase) ? blinkPhase : 0;
    const alpha = cursor.focused
      ? 0.32 + 0.68 * (0.5 + 0.5 * Math.cos(phase * Math.PI * 2))
      : 0.45;
    ctx.globalAlpha = alpha;

    const primary = cursor.focused ? palette.cursorAccent : palette.borderStrong;

    if (cursor.orientation === 'vertical') {
      // Layer 1: background knockout backing (3 strictly disjoint rects).
      ctx.fillStyle = palette.bg;
      const bxL = snapFillPx(sx - 4, safeDpr);
      const bxR = snapFillPx(sx + 4, safeDpr);
      const bsL = snapFillPx(sx - 2, safeDpr);
      const bsR = snapFillPx(sx + 2, safeDpr);
      const by0 = snapFillPx(sy - 1, safeDpr);
      const by1 = snapFillPx(sy + 3, safeDpr);
      const by2 = snapFillPx(sy + len - 3, safeDpr);
      const by3 = snapFillPx(sy + len + 1, safeDpr);
      if (by1 < by2) {
        ctx.fillRect(bxL, by0, bxR - bxL, by1 - by0);
        ctx.fillRect(bsL, by1, bsR - bsL, by2 - by1);
        ctx.fillRect(bxL, by2, bxR - bxL, by3 - by2);
      } else {
        ctx.fillRect(bxL, by0, bxR - bxL, by3 - by0);
      }

      // Layer 2: primary cursor body (3 strictly disjoint rects).
      ctx.fillStyle = primary;
      const pxL = snapFillPx(sx - 3, safeDpr);
      const pxR = snapFillPx(sx + 3, safeDpr);
      const psL = snapFillPx(sx - 1, safeDpr);
      const psR = snapFillPx(sx + 1, safeDpr);
      const py0 = sy;
      const py1 = snapFillPx(sy + 2, safeDpr);
      const py2 = snapFillPx(sy + len - 2, safeDpr);
      const py3 = snapFillPx(sy + len, safeDpr);
      if (py1 < py2) {
        ctx.fillRect(pxL, py0, pxR - pxL, py1 - py0);
        ctx.fillRect(psL, py1, psR - psL, py2 - py1);
        ctx.fillRect(pxL, py2, pxR - pxL, py3 - py2);
      } else if (py1 <= py3) {
        ctx.fillRect(pxL, py0, pxR - pxL, py1 - py0);
        if (py3 > py1) {
          ctx.fillRect(pxL, py1, pxR - pxL, py3 - py1);
        }
      }
    } else {
      // Layer 1: background knockout backing (3 strictly disjoint rects).
      ctx.fillStyle = palette.bg;
      const byT = snapFillPx(sy - 4, safeDpr);
      const byB = snapFillPx(sy + 4, safeDpr);
      const bsT = snapFillPx(sy - 2, safeDpr);
      const bsB = snapFillPx(sy + 2, safeDpr);
      const bx0 = snapFillPx(sx - 1, safeDpr);
      const bx1 = snapFillPx(sx + 3, safeDpr);
      const bx2 = snapFillPx(sx + len - 3, safeDpr);
      const bx3 = snapFillPx(sx + len + 1, safeDpr);
      if (bx1 < bx2) {
        ctx.fillRect(bx0, byT, bx1 - bx0, byB - byT);
        ctx.fillRect(bx1, bsT, bx2 - bx1, bsB - bsT);
        ctx.fillRect(bx2, byT, bx3 - bx2, byB - byT);
      } else {
        ctx.fillRect(bx0, byT, bx3 - bx0, byB - byT);
      }

      // Layer 2: primary cursor body (3 strictly disjoint rects).
      ctx.fillStyle = primary;
      const pyT = snapFillPx(sy - 3, safeDpr);
      const pyB = snapFillPx(sy + 3, safeDpr);
      const psT = snapFillPx(sy - 1, safeDpr);
      const psB = snapFillPx(sy + 1, safeDpr);
      const px0 = sx;
      const px1 = snapFillPx(sx + 2, safeDpr);
      const px2 = snapFillPx(sx + len - 2, safeDpr);
      const px3 = snapFillPx(sx + len, safeDpr);
      if (px1 < px2) {
        ctx.fillRect(px0, pyT, px1 - px0, pyB - pyT);
        ctx.fillRect(px1, psT, px2 - px1, psB - psT);
        ctx.fillRect(px2, pyT, px3 - px2, pyB - pyT);
      } else if (px1 <= px3) {
        ctx.fillRect(px0, pyT, px1 - px0, pyB - pyT);
        if (px3 > px1) {
          ctx.fillRect(px1, pyT, px3 - px1, pyB - pyT);
        }
      }
    }
  } finally {
    ctx.restore();
  }
}
