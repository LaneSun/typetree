import { NONE_ID } from '@typetree/core';
import type { DocReader } from '@typetree/core';
import type {
  FrameCamera,
  Rect,
  RenderHoverState,
  SceneDecor,
  SceneFrameRect,
  SceneGridLine,
  SceneIRPacket,
  SceneRenderLayer,
  SceneTextRun,
  SceneWidgetSlot,
} from '../contracts.js';
import type { LayoutArena } from './arena.js';
import {
  TABLE_EXTRA_COL_KEY,
  computeVirtualStickyY,
  resolveTableExtraCount,
  type TableCellLayout,
} from './containers.js';
import {
  CELL_PAD_X,
  COMMENT_ROW_BAR_WIDTH,
  MICRO_GUTTER,
} from './measure.js';
import { solveStickyLayout } from './sticky-solver.js';

export const VIEWPORT_CULL_BUFFER = 200;
export const DEFAULT_GRID_LINE_COLOR = 'rgba(128, 128, 128, 0.22)';

export function computeCullRect(
  camera: FrameCamera,
  bufferPx = VIEWPORT_CULL_BUFFER,
): Rect {
  const zoom = camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
  const worldBuffer = bufferPx / zoom;
  const worldW = camera.viewportWidth / zoom;
  const worldH = camera.viewportHeight / zoom;
  return {
    x: camera.x - worldBuffer,
    y: camera.y - worldBuffer,
    width: worldW + worldBuffer * 2,
    height: worldH + worldBuffer * 2,
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function lineIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: Rect,
): boolean {
  return (
    Math.max(x1, x2) >= r.x &&
    Math.min(x1, x2) <= r.x + r.width &&
    Math.max(y1, y2) >= r.y &&
    Math.min(y1, y2) <= r.y + r.height
  );
}

function paddedRect(r: Rect): Rect {
  return {
    x: r.x + CELL_PAD_X,
    y: r.y,
    width: Math.max(0, r.width - CELL_PAD_X * 2),
    height: r.height,
  };
}

export function compileSceneIR(
  arena: LayoutArena,
  camera: FrameCamera,
  reader: DocReader,
  rev: number,
  hover?: RenderHoverState,
): SceneIRPacket {
  const frames: SceneFrameRect[] = [];
  const decors: SceneDecor[] = [];
  const textRuns: SceneTextRun[] = [];
  const widgetSlots: SceneWidgetSlot[] = [];
  const gridLines: SceneGridLine[] = [];
  const sticky = solveStickyLayout(arena, camera);

  const rootId = arena.rootId;
  if (rootId === NONE_ID) {
    return {
      rev,
      contentSize: arena.contentSize,
      frames,
      decors,
      textRuns,
      widgetSlots,
      gridLines,
      sticky,
    };
  }

  const cullRect = computeCullRect(camera);
  const cullRight = cullRect.x + cullRect.width;
  const cullBottom = cullRect.y + cullRect.height;

  interface NodeSeamContext {
    readonly gutterTop?: number;
    readonly gutterLeft?: number;
  }

  const commentGutterTop = new Set<string>();

  function compileNode(nodeId: number, seam?: NodeSeamContext): void {
    const box = arena.getBox(nodeId);
    const extras = arena.getExtras(nodeId);
    if (!box || !rectsIntersect(box.rect, cullRect)) return;

    const descriptor = box.descriptor;
    const isCollapsed = extras?.isCollapsed === true;
    const domSlotId = isCollapsed
      ? undefined
      : (extras?.domSlotId ?? descriptor.domSlotId);
    const isHovered =
      hover?.hoveredFoldNodeId !== undefined &&
      hover.hoveredFoldNodeId !== null &&
      hover.hoveredFoldNodeId === box.nodeId;
    const isEditingNode =
      hover?.editingNodeId !== undefined &&
      hover.editingNodeId !== null &&
      hover.editingNodeId === box.nodeId;

    // 1. Widget Slot
    if (domSlotId !== undefined) {
      widgetSlots.push({
        nodeId: box.nodeId,
        domSlotId,
        rect: box.rect,
      });
    }

    // 2. Virtual Sticky for KV-Grid left column
    let stickyY: number | undefined;
    let stickyDeltaY: number | undefined;
    let isStickyActive = false;
    let kvFoldRect: Rect | undefined = extras?.foldRect;
    if (
      extras?.isKvKey === true &&
      descriptor.stickyHeader !== false &&
      extras.kvRowTop !== undefined &&
      extras.kvRowBottom !== undefined &&
      extras.kvLabelHeight !== undefined
    ) {
      const kvSticky = sticky.kvKeys.get(box.nodeId);
      if (kvSticky !== undefined) {
        stickyY = kvSticky.stickyY;
        stickyDeltaY = kvSticky.deltaY;
        isStickyActive = kvSticky.isSticky;
        if (kvSticky.foldRect !== undefined) {
          kvFoldRect = kvSticky.foldRect;
        }
      } else {
        stickyY = computeVirtualStickyY(
          camera.y,
          extras.kvRowTop,
          extras.kvRowBottom,
          extras.kvLabelHeight,
          Math.max(2, sticky.blockTopInset),
        );
        isStickyActive = stickyY > extras.kvRowTop;
        stickyDeltaY = stickyY - extras.kvRowTop;
        if (extras.foldRect !== undefined && stickyDeltaY !== 0) {
          kvFoldRect = {
            x: extras.foldRect.x,
            y: extras.foldRect.y + stickyDeltaY,
            width: extras.foldRect.width,
            height: extras.foldRect.height,
          };
        }
      }
    }

    // 3. Frame
    const effectiveSurface =
      descriptor.surface === 'none' &&
      !isCollapsed &&
      extras?.isEmptyContainer === true
        ? 'placeholder'
        : descriptor.surface;
    if (isCollapsed) {
      frames.push({
        nodeId: box.nodeId,
        rect: box.rect,
        surface: 'fill',
        hue: descriptor.hue,
        isCollapsedChip: true,
        ...(isHovered ? { isHovered: true } : {}),
        ...(descriptor.badgeText !== undefined &&
        descriptor.badgeText.length > 0
          ? { badgeText: descriptor.badgeText }
          : {}),
        ...(descriptor.showArrow === true || descriptor.decor === 'arrow'
          ? { showArrow: true }
          : {}),
        ...(stickyY !== undefined ? { badgeAnchorY: stickyY } : {}),
        ...(seam?.gutterTop !== undefined ? { gutterTop: seam.gutterTop } : {}),
        ...(seam?.gutterLeft !== undefined
          ? { gutterLeft: seam.gutterLeft }
          : {}),
      });
    } else if (
      descriptor.surface !== 'none' ||
      descriptor.customPainterId !== undefined ||
      domSlotId !== undefined ||
      descriptor.diagnosticSeverity !== undefined ||
      extras?.isEmptyContainer === true ||
      (descriptor.badgeText !== undefined && descriptor.badgeText.length > 0)
    ) {
      frames.push({
        nodeId: box.nodeId,
        rect: box.rect,
        surface: effectiveSurface,
        hue: descriptor.hue,
        ...(descriptor.booleanPill === true ? { booleanPill: true } : {}),
        ...(descriptor.diagnosticSeverity !== undefined
          ? { diagnosticSeverity: descriptor.diagnosticSeverity }
          : {}),
        ...(descriptor.customPainterId !== undefined
          ? { customPainterId: descriptor.customPainterId }
          : {}),
        ...(domSlotId !== undefined ? { hasWidget: true, domSlotId } : {}),
        ...(descriptor.badgeText !== undefined &&
        descriptor.badgeText.length > 0
          ? { badgeText: descriptor.badgeText }
          : {}),
        ...(descriptor.showArrow === true || descriptor.decor === 'arrow'
          ? { showArrow: true }
          : {}),
        ...(stickyY !== undefined ? { badgeAnchorY: stickyY } : {}),
        ...(seam?.gutterTop !== undefined ? { gutterTop: seam.gutterTop } : {}),
        ...(seam?.gutterLeft !== undefined
          ? { gutterLeft: seam.gutterLeft }
          : {}),
      });
    }

    // 4. Decor
    if (isCollapsed) {
      decors.push({
        nodeId: box.nodeId,
        kind: 'fold-chevron',
        rect: kvFoldRect ?? box.rect,
        hue: descriptor.hue,
        collapsed: true,
        ...(isHovered ? { isHovered: true } : {}),
      });
    } else {
      if (descriptor.decor !== 'none') {
        let decorRect = box.rect;
        const isArrowDecor = descriptor.decor === 'arrow';
        if (
          isArrowDecor &&
          stickyY !== undefined &&
          extras?.kvLabelHeight !== undefined
        ) {
          decorRect = {
            x: box.rect.x,
            y: stickyY,
            width: box.rect.width,
            height: extras.kvLabelHeight,
          };
        } else if (descriptor.decor === 'fold-chevron') {
          decorRect = kvFoldRect ?? decorRect;
          if (
            stickyDeltaY !== undefined &&
            stickyDeltaY !== 0 &&
            kvFoldRect === extras?.foldRect
          ) {
            decorRect = {
              x: decorRect.x,
              y: decorRect.y + stickyDeltaY,
              width: decorRect.width,
              height: decorRect.height,
            };
          }
        } else {
          if (kvFoldRect !== undefined) {
            decorRect = {
              x: decorRect.x + kvFoldRect.width,
              y: decorRect.y,
              width: Math.max(0, decorRect.width - kvFoldRect.width),
              height: decorRect.height,
            };
          }
          if (stickyDeltaY !== undefined && stickyDeltaY !== 0) {
            decorRect = {
              x: decorRect.x,
              y: decorRect.y + stickyDeltaY,
              width: decorRect.width,
              height: decorRect.height,
            };
          }
        }
        const quoteEndX =
          descriptor.decor === 'quotes' ? extras?.lastLineEndX : undefined;
        const quoteBaselineY =
          descriptor.decor === 'quotes' ? extras?.lastLineBaselineY : undefined;
        decors.push({
          nodeId: box.nodeId,
          kind: descriptor.decor,
          rect: decorRect,
          hue: descriptor.hue,
          ...(quoteEndX !== undefined && quoteBaselineY !== undefined
            ? {
                lastLineEndX: quoteEndX,
                lastLineBaselineY: quoteBaselineY + (stickyDeltaY ?? 0),
              }
            : {}),
          ...(descriptor.decor === 'tag-pill' && descriptor.tagText !== undefined
            ? { label: descriptor.tagText }
            : {}),
          ...(descriptor.decor === 'fold-chevron'
            ? {
                collapsed: descriptor.collapsed === true,
                ...(isHovered ? { isHovered: true } : {}),
              }
            : {}),
          ...(descriptor.decor === 'quotes' && isEditingNode
            ? { hideClosingQuote: true }
            : {}),
        });
      }
      if (kvFoldRect !== undefined && descriptor.decor !== 'fold-chevron') {
        decors.push({
          nodeId: box.nodeId,
          kind: 'fold-chevron',
          rect: kvFoldRect,
          hue: descriptor.hue,
          collapsed: descriptor.collapsed === true,
          ...(isHovered ? { isHovered: true } : {}),
        });
      }
    }

    // Node-level comment dog-ear markers (multi-column matrix / inline-flow).
    if (extras?.commentDogEar === true) {
      decors.push({
        nodeId: box.nodeId,
        kind: 'comment-dog-ear',
        rect: box.rect,
        hue: descriptor.hue,
        hasDiagnostic:
          descriptor.diagnosticSeverity !== undefined ||
          descriptor.surface === 'error',
      });
    }

    // 5. Text Run
    const danglingCommentBox = arena.getCommentBox(box.nodeId, 'dangling');
    const suppressPlaceholderRun =
      extras?.isEmptyContainer === true && danglingCommentBox !== undefined;
    if (
      !suppressPlaceholderRun &&
      (isCollapsed ||
        (descriptor.domSlotId === undefined &&
          descriptor.customPainterId === undefined &&
          (descriptor.container === undefined ||
            extras?.isEmptyContainer === true)))
    ) {
      const text =
        extras?.text ??
        (descriptor.surface === 'placeholder'
          ? (descriptor.placeholderText ?? descriptor.text ?? '')
          : (descriptor.text ?? reader.rawText(box.nodeId)));
      if (
        text.length > 0 ||
        descriptor.surface === 'placeholder' ||
        descriptor.surface === 'error' ||
        extras?.isEmptyContainer === true ||
        isCollapsed ||
        descriptor.badgeText !== undefined
      ) {
        const baseTextRect = extras?.textRect ?? box.rect;
        const runRect: Rect =
          stickyY !== undefined && extras?.kvLabelHeight !== undefined
            ? {
                x: baseTextRect.x,
                y: stickyY,
                width: baseTextRect.width,
                height: extras.kvLabelHeight,
              }
            : baseTextRect;
        if (rectsIntersect(runRect, cullRect) && !isEditingNode) {
          const wrappedLines = !isCollapsed
            ? extras?.textMetrics?.wrappedLines
            : undefined;
          const multiline = isCollapsed
            ? false
            : wrappedLines !== undefined ||
              Boolean(descriptor.multiline) ||
              text.includes('\n') ||
              (extras?.textMetrics !== undefined &&
                extras.textMetrics.lineCount > 1);
          textRuns.push({
            nodeId: box.nodeId,
            rect: runRect,
            text,
            hue: descriptor.hue,
            mono: descriptor.mono ?? true,
            align: descriptor.align ?? 'left',
            multiline,
            ...(wrappedLines !== undefined ? { wrappedLines } : {}),
            ...(isCollapsed
              ? {
                  isCollapsedChip: true,
                  ...(extras?.collapsedPreview !== undefined
                    ? { collapsedPreview: extras.collapsedPreview }
                    : {}),
                }
              : effectiveSurface === 'placeholder'
                ? { isPlaceholder: true }
                : {}),
            ...(isStickyActive ? { isSticky: true } : {}),
            ...(descriptor.surface === 'error' ||
            descriptor.diagnosticSeverity === 'error'
              ? { isError: true }
              : {}),
            ...(descriptor.showArrow === true || descriptor.decor === 'arrow'
              ? { showArrow: true }
              : {}),
            ...(descriptor.badgeText !== undefined
              ? { badgeText: descriptor.badgeText }
              : {}),
            ...(!isStickyActive && seam?.gutterTop !== undefined
              ? { gutterTop: seam.gutterTop }
              : {}),
          });
        }
      }
    }

    // 6. DataTable emission
    if (
      descriptor.container === 'data-table' &&
      extras?.isCollapsed !== true
    ) {
      const table = arena.getTableRegion(box.nodeId);
      if (table !== undefined && rectsIntersect(table.rect, cullRect)) {
        const tableSticky = sticky.tables.get(table.tableId);
        const headerY = tableSticky?.headerY ?? table.rect.y;
        const isHeaderSticky = tableSticky?.isHeaderSticky === true;
        const footerY = tableSticky?.footerY ?? table.footerRect?.y;
        const isFooterSticky = tableSticky?.isFooterSticky === true;
        const isLeftFrozen = tableSticky?.isLeftFrozen === true;
        const frozenColCount = isLeftFrozen
          ? (tableSticky?.frozenColCount ?? 0)
          : 0;
        const frozenOriginX = tableSticky?.frozenOriginX ?? table.rect.x;
        const isFrozenColAt = (c: number): boolean =>
          isLeftFrozen && c < frozenColCount;
        const colRenderX = (c: number, originalX: number): number =>
          isFrozenColAt(c)
            ? frozenOriginX + (originalX - table.rect.x)
            : originalX;

        // Headers
        if (headerY < cullBottom && headerY + table.headerHeight > cullRect.y) {
          for (let c = 0; c < table.columns.length; c++) {
            const header = table.headers[c];
            if (header === undefined) continue;
            const isFrozenCol = isFrozenColAt(c);
            const hx = colRenderX(c, header.rect.x);
            const hRect: Rect = {
              x: hx,
              y: headerY,
              width: header.rect.width,
              height: header.rect.height,
            };
            if (!rectsIntersect(hRect, cullRect)) continue;
            const layer: SceneRenderLayer =
              isHeaderSticky && isFrozenCol
                ? 'sticky-2d'
                : isHeaderSticky || isFrozenCol
                  ? 'sticky-1d'
                  : 'body';
            frames.push({
              nodeId: table.tableId,
              rect: hRect,
              surface: 'bg',
              hue: descriptor.hue,
              isHeader: true,
              layer,
              ...(c > 0 && table.gutterX > 0
                ? { gutterLeft: table.gutterX }
                : {}),
            });
            const sortSuffix =
              header.sortDir === 'asc'
                ? ' ↑'
                : header.sortDir === 'desc'
                  ? ' ↓'
                  : '';
            textRuns.push({
              nodeId: table.tableId,
              rect: paddedRect(hRect),
              text: header.title + sortSuffix,
              hue: descriptor.hue,
              mono: true,
              align: header.align,
              multiline: false,
              colKey: header.colKey,
              layer,
              ...(layer !== 'body' ? { isSticky: true } : {}),
            });
            if (layer !== 'body' && c < table.columns.length - 1) {
              const sepX = hRect.x + hRect.width;
              gridLines.push({
                x1: sepX,
                y1: hRect.y,
                x2: sepX,
                y2: hRect.y + hRect.height,
                color: DEFAULT_GRID_LINE_COLOR,
                layer,
              });
            }
          }
        }

        // Visible rows — arithmetic culling works for virtualized tables too.
        let rStart = 0;
        let rEnd = table.visibleRowCount;
        if (table.rowStepY > 0) {
          rStart = Math.max(
            0,
            Math.floor((cullRect.y - table.rowsStartY) / table.rowStepY),
          );
          if (
            table.rowsStartY + rStart * table.rowStepY + table.rowHeight <=
            cullRect.y
          ) {
            rStart++;
          }
          rEnd = Math.min(
            table.visibleRowCount,
            Math.ceil((cullBottom - table.rowsStartY) / table.rowStepY),
          );
        }

        for (let r = rStart; r < rEnd; r++) {
          const ry = table.rowsStartY + r * table.rowStepY;
          if (ry >= cullBottom) break;
          const rowId = table.rows[r];
          if (rowId === undefined) continue;
          const rowComment = table.meta.getRowComment?.(rowId);
          if (
            rowComment !== undefined &&
            (rowComment.leading !== undefined ||
              rowComment.trailing !== undefined) &&
            table.columns.length > 0
          ) {
            const col0OriginalX = table.colX[0] ?? table.rect.x;
            const col0VisualX = colRenderX(0, col0OriginalX);
            const col0Frozen = isFrozenColAt(0);
            decors.push({
              nodeId: table.tableId,
              kind: 'comment-bar',
              rect: {
                x: col0VisualX,
                y: ry + 1,
                width: COMMENT_ROW_BAR_WIDTH,
                height: Math.max(1, table.rowHeight - 2),
              },
              hue: descriptor.hue,
              layer: col0Frozen ? 'sticky-1d' : 'body',
              commentPlacement:
                rowComment.leading !== undefined ? 'leading' : 'trailing',
            });
          }
          for (let c = 0; c < table.columns.length; c++) {
            const col = table.columns[c];
            if (col === undefined) continue;
            const cx = table.colX[c];
            const cw = table.colWidths[c];
            if (cx === undefined || cw === undefined) continue;
            const isFrozenCol = isFrozenColAt(c);
            const cellX = colRenderX(c, cx);
            const cullX = isFrozenCol ? cellX : cx;
            if (cullX + cw <= cullRect.x || cullX >= cullRight) continue;

            let cell: TableCellLayout | undefined;
            if (!table.virtualized) {
              cell = table.cellIndex.get(rowId)?.get(col.key);
            } else {
              const rect: Rect = {
                x: cx,
                y: ry,
                width: cw,
                height: table.rowHeight,
              };
              if (col.isExtra === true || col.key === TABLE_EXTRA_COL_KEY) {
                const count = resolveTableExtraCount(table.meta, rowId);
                cell = {
                  rowIndex: r,
                  colIndex: c,
                  rowId,
                  colKey: col.key,
                  text: count > 0 ? `+${count}` : '',
                  align: col.align ?? 'center',
                  isGhost: false,
                  isExtra: true,
                  ...(count > 0 ? { extraCount: count } : {}),
                  rect,
                };
              } else {
                const cellNodeId = table.meta.getCellNodeId?.(rowId, col.key);
                const isGhost =
                  table.meta.isGhostCell !== undefined
                    ? table.meta.isGhostCell(rowId, col.key)
                    : table.meta.getCellNodeId !== undefined
                      ? cellNodeId === undefined
                      : false;
                const text = table.meta.getCellText
                  ? table.meta.getCellText(rowId, col.key)
                  : '';
                cell = {
                  rowIndex: r,
                  colIndex: c,
                  rowId,
                  colKey: col.key,
                  ...(cellNodeId !== undefined ? { cellNodeId } : {}),
                  text,
                  align: col.align ?? 'left',
                  isGhost,
                  isExtra: false,
                  rect,
                };
              }
            }
            if (cell === undefined) continue;
            if (isFrozenCol) {
              cell = {
                ...cell,
                rect: { ...cell.rect, x: cellX },
              };
            }
            const cellLayer: SceneRenderLayer = isFrozenCol
              ? 'sticky-1d'
              : 'body';
            const cellDiag = table.meta.getCellDiagnostic?.(
              cell.rowId,
              cell.colKey,
            );

            const isEditingCell =
              (hover?.editingCellKey !== undefined &&
                hover.editingCellKey !== null &&
                hover.editingCellKey.tableId === table.tableId &&
                hover.editingCellKey.rowId === cell.rowId &&
                hover.editingCellKey.colKey === cell.colKey) ||
              (cell.cellNodeId !== undefined &&
                hover?.editingNodeId !== undefined &&
                hover.editingNodeId !== null &&
                hover.editingNodeId === cell.cellNodeId);

            if (cell.isExtra) {
              if ((cell.extraCount ?? 0) > 0) {
                frames.push({
                  nodeId: table.tableId,
                  rect: {
                    x: cell.rect.x + 2,
                    y: cell.rect.y + 1,
                    width: Math.max(4, cell.rect.width - 4),
                    height: Math.max(4, cell.rect.height - 2),
                  },
                  surface: 'badge',
                  hue: 'amber',
                  layer: cellLayer,
                  ...(cellDiag !== undefined
                    ? { diagnosticSeverity: cellDiag }
                    : {}),
                });
                textRuns.push({
                  nodeId: table.tableId,
                  rect: paddedRect(cell.rect),
                  text: cell.text,
                  badgeText: cell.text,
                  hue: 'amber',
                  mono: true,
                  align: 'center',
                  multiline: false,
                  colKey: cell.colKey,
                  rowId: cell.rowId,
                  layer: cellLayer,
                  ...(cellDiag === 'error' ? { isError: true } : {}),
                });
              }
            } else if (cell.isGhost) {
              frames.push({
                nodeId: table.tableId,
                rect: cell.rect,
                surface: isFrozenCol ? 'bg' : 'placeholder',
                hue: 'neutral',
                isGhost: true,
                layer: cellLayer,
                ...(table.gutterY > 0 ? { gutterTop: table.gutterY } : {}),
                ...(c > 0 && table.gutterX > 0
                  ? { gutterLeft: table.gutterX }
                  : {}),
                ...(cellDiag !== undefined
                  ? { diagnosticSeverity: cellDiag }
                  : {}),
              });
              if (!isEditingCell) {
                textRuns.push({
                  nodeId: table.tableId,
                  rect: paddedRect(cell.rect),
                  text: cell.text.length > 0 ? cell.text : '—',
                  hue: 'neutral',
                  mono: true,
                  align: 'center',
                  multiline: false,
                  isGhost: true,
                  colKey: cell.colKey,
                  rowId: cell.rowId,
                  layer: cellLayer,
                  ...(table.gutterY > 0 ? { gutterTop: table.gutterY } : {}),
                  ...(cellDiag === 'error' ? { isError: true } : {}),
                });
              }
            } else {
              const cellId = cell.cellNodeId ?? table.tableId;
              frames.push({
                nodeId: cellId,
                rect: cell.rect,
                surface: isFrozenCol ? 'bg' : 'inline',
                hue: descriptor.hue,
                layer: cellLayer,
                ...(table.gutterY > 0 ? { gutterTop: table.gutterY } : {}),
                ...(c > 0 && table.gutterX > 0
                  ? { gutterLeft: table.gutterX }
                  : {}),
                ...(cellDiag !== undefined
                  ? { diagnosticSeverity: cellDiag }
                  : {}),
              });
              if (!isEditingCell) {
                const cellHue =
                  table.meta.getCellHue?.(cell.rowId, cell.colKey) ??
                  descriptor.hue;
                textRuns.push({
                  nodeId: cellId,
                  rect: paddedRect(cell.rect),
                  text: cell.text,
                  hue: cellHue,
                  mono: true,
                  align: cell.align,
                  multiline: cell.text.includes('\n'),
                  colKey: cell.colKey,
                  rowId: cell.rowId,
                  layer: cellLayer,
                  ...(table.gutterY > 0 ? { gutterTop: table.gutterY } : {}),
                  ...(cellDiag === 'error' ? { isError: true } : {}),
                  ...(isFrozenCol ? { isSticky: true } : {}),
                });
              }
            }

            if (isFrozenCol) {
              const cellRect = cell.rect;
              const rightX = cellRect.x + cellRect.width;
              const bottomY = cellRect.y + cellRect.height;
              gridLines.push({
                x1: rightX,
                y1: cellRect.y,
                x2: rightX,
                y2: bottomY,
                color: DEFAULT_GRID_LINE_COLOR,
                layer: 'sticky-1d',
              });
              gridLines.push({
                x1: cellRect.x,
                y1: bottomY,
                x2: rightX,
                y2: bottomY,
                color: DEFAULT_GRID_LINE_COLOR,
                layer: 'sticky-1d',
              });
            }

            const cellComment = table.meta.getCellComment?.(
              cell.rowId,
              cell.colKey,
            );
            if (
              cellComment !== undefined &&
              (cellComment.leading !== undefined ||
                cellComment.trailing !== undefined)
            ) {
              decors.push({
                nodeId: cell.cellNodeId ?? table.tableId,
                kind: 'comment-dog-ear',
                rect: cell.rect,
                hue: descriptor.hue,
                layer: isFrozenCol ? 'sticky-1d' : 'body',
                hasDiagnostic: cellDiag !== undefined,
                commentPlacement:
                  cellComment.leading !== undefined ? 'leading' : 'trailing',
              });
            }
          }
        }

        // Footer summary row.
        if (
          table.footerRect !== undefined &&
          table.footerCells !== undefined &&
          footerY !== undefined &&
          footerY < cullBottom &&
          footerY + table.footerRect.height > cullRect.y
        ) {
          for (let c = 0; c < table.footerCells.length; c++) {
            const fcell = table.footerCells[c];
            if (fcell === undefined) continue;
            const isFrozenCol = isFrozenColAt(c);
            const fx = colRenderX(c, fcell.rect.x);
            const fRect: Rect = {
              x: fx,
              y: footerY,
              width: fcell.rect.width,
              height: fcell.rect.height,
            };
            if (!rectsIntersect(fRect, cullRect)) continue;
            const layer: SceneRenderLayer =
              isFooterSticky && isFrozenCol
                ? 'sticky-2d'
                : isFooterSticky || isFrozenCol
                  ? 'sticky-1d'
                  : 'body';
            const footerHue = fcell.hue ?? descriptor.hue;
            frames.push({
              nodeId: table.tableId,
              rect: fRect,
              surface: 'bg',
              hue: footerHue,
              isFooter: true,
              layer,
              ...(!isFooterSticky && table.gutterY > 0
                ? { gutterTop: table.gutterY }
                : {}),
              ...(c > 0 && table.gutterX > 0
                ? { gutterLeft: table.gutterX }
                : {}),
            });
            if (fcell.text.length > 0) {
              textRuns.push({
                nodeId: table.tableId,
                rect: paddedRect(fRect),
                text: fcell.text,
                hue: footerHue,
                mono: true,
                align: fcell.align,
                multiline: false,
                colKey: '__footer:' + fcell.colKey,
                layer,
                ...(layer !== 'body' ? { isSticky: true } : {}),
              });
            }
          }
        }

        // Drill-down bar
        if (
          table.drillDownRect !== undefined &&
          rectsIntersect(table.drillDownRect, cullRect)
        ) {
          frames.push({
            nodeId: table.tableId,
            rect: table.drillDownRect,
            surface: 'fill',
            hue: descriptor.hue,
          });
          textRuns.push({
            nodeId: table.tableId,
            rect: paddedRect(table.drillDownRect),
            text: table.drillDownLabel ?? '▸ Focus',
            hue: descriptor.hue,
            mono: true,
            align: 'center',
            multiline: false,
          });
        }

        // Table Grid Lines
        const tableX1 = table.rect.x;
        const tableX2 = table.rect.x + table.rect.width;
        const addHorizontalLine = (y: number): void => {
          if (lineIntersectsRect(tableX1, y, tableX2, y, cullRect)) {
            gridLines.push({
              x1: tableX1,
              y1: y,
              x2: tableX2,
              y2: y,
              color: DEFAULT_GRID_LINE_COLOR,
            });
          }
        };

        let lineRowStart = 0;
        let lineRowEnd = 0;
        if (table.rowStepY > 0) {
          lineRowStart = Math.max(
            0,
            Math.ceil(
              (cullRect.y - table.rowsStartY - table.rowHeight) /
                table.rowStepY,
            ),
          );
          const maxRow =
            Math.floor(
              (cullBottom - table.rowsStartY - table.rowHeight) /
                table.rowStepY,
            ) + 1;
          lineRowEnd = Math.min(table.visibleRowCount - 1, maxRow);
        }
        for (let r = lineRowStart; r < lineRowEnd; r++) {
          const y = table.rowsStartY + r * table.rowStepY + table.rowHeight;
          if (y > cullBottom) break;
          addHorizontalLine(y);
        }

        if (
          table.drillDownRect !== undefined &&
          (table.visibleRowCount > 0 || table.footerRect !== undefined)
        ) {
          addHorizontalLine(table.drillDownRect.y - table.gutterY);
        }

        const dataBottom =
          table.footerRect !== undefined
            ? table.footerRect.y + table.footerRect.height
            : table.visibleRowCount > 0
              ? table.rowsStartY +
                (table.visibleRowCount - 1) * table.rowStepY +
                table.rowHeight
              : table.rect.y + table.headerHeight;
        for (let c = 0; c < table.colWidths.length - 1; c++) {
          const cx = table.colX[c];
          const cw = table.colWidths[c];
          if (cx === undefined || cw === undefined) continue;
          const x = cx + cw;
          if (
            lineIntersectsRect(
              x,
              table.rect.y,
              x,
              dataBottom,
              cullRect,
            )
          ) {
            gridLines.push({
              x1: x,
              y1: table.rect.y,
              x2: x,
              y2: dataBottom,
              color: DEFAULT_GRID_LINE_COLOR,
            });
          }
        }

        // Sticky table separators (crisp band and corner edges).
        if (isHeaderSticky || isFooterSticky || isLeftFrozen) {
          const headerBand = tableSticky?.headerBandRect;
          if (isHeaderSticky && headerBand !== undefined) {
            const sepY = headerBand.y + headerBand.height;
            gridLines.push({
              x1: headerBand.x,
              y1: sepY,
              x2: headerBand.x + headerBand.width,
              y2: sepY,
              color: DEFAULT_GRID_LINE_COLOR,
              layer: 'sticky-1d',
            });
          }
          const footerBand = tableSticky?.footerBandRect;
          if (isFooterSticky && footerBand !== undefined) {
            gridLines.push({
              x1: footerBand.x,
              y1: footerBand.y,
              x2: footerBand.x + footerBand.width,
              y2: footerBand.y,
              color: DEFAULT_GRID_LINE_COLOR,
              layer: 'sticky-1d',
            });
          }
          const frozenBand = tableSticky?.frozenBandRect;
          if (isLeftFrozen && frozenBand !== undefined) {
            const sepX = frozenOriginX + (tableSticky?.frozenWidth ?? 0);
            gridLines.push({
              x1: sepX,
              y1: frozenBand.y,
              x2: sepX,
              y2: frozenBand.y + frozenBand.height,
              color: DEFAULT_GRID_LINE_COLOR,
              layer: 'sticky-1d',
            });
          }
          const topLeft = tableSticky?.topLeftCornerRect;
          if (topLeft !== undefined) {
            const rightX = topLeft.x + topLeft.width;
            const bottomY = topLeft.y + topLeft.height;
            gridLines.push({
              x1: rightX,
              y1: topLeft.y,
              x2: rightX,
              y2: bottomY,
              color: DEFAULT_GRID_LINE_COLOR,
              layer: 'sticky-2d',
            });
            gridLines.push({
              x1: topLeft.x,
              y1: bottomY,
              x2: rightX,
              y2: bottomY,
              color: DEFAULT_GRID_LINE_COLOR,
              layer: 'sticky-2d',
            });
          }
          const bottomLeft = tableSticky?.bottomLeftCornerRect;
          if (bottomLeft !== undefined) {
            const rightX = bottomLeft.x + bottomLeft.width;
            gridLines.push({
              x1: rightX,
              y1: bottomLeft.y,
              x2: rightX,
              y2: bottomLeft.y + bottomLeft.height,
              color: DEFAULT_GRID_LINE_COLOR,
              layer: 'sticky-2d',
            });
            gridLines.push({
              x1: bottomLeft.x,
              y1: bottomLeft.y,
              x2: rightX,
              y2: bottomLeft.y,
              color: DEFAULT_GRID_LINE_COLOR,
              layer: 'sticky-2d',
            });
          }
        }
      }
    }

    // 7. Container Grid Lines
    for (const line of arena.getContainerGridLines(box.nodeId)) {
      if (lineIntersectsRect(line.x1, line.y1, line.x2, line.y2, cullRect)) {
        gridLines.push({ ...line, color: DEFAULT_GRID_LINE_COLOR });
      }
    }

    // 8. Descend into visible children
    const children = arena.getChildren(box.nodeId);
    if (children.length === 0) return;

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
          if (cb.rect.y + cb.rect.height <= cullRect.y) {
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
          if (cb.rect.y >= cullBottom) break;
          if (rectsIntersect(cb.rect, cullRect)) compileNode(id);
        }
        break;
      }

      case 'kv-grid': {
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
          const cb = arena.getBox(keyId);
          if (cb === undefined) {
            hi = mid;
            continue;
          }
          if (cb.rect.y + cb.rect.height <= cullRect.y) {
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
          if (keyBox.rect.y >= cullBottom) break;
          const valueId = children[r * 2 + 1];
          const hasLeadingStrip =
            arena.getCommentBox(keyId, 'leading') !== undefined ||
            (valueId !== undefined &&
              arena.getCommentBox(valueId, 'leading') !== undefined);
          if (r > 0 && hasLeadingStrip) {
            if (arena.getCommentBox(keyId, 'leading') !== undefined) {
              commentGutterTop.add(`${keyId}:leading`);
            } else if (
              valueId !== undefined &&
              arena.getCommentBox(valueId, 'leading') !== undefined
            ) {
              commentGutterTop.add(`${valueId}:leading`);
            }
          }
          const rowGutterTop =
            r > 0 && !hasLeadingStrip ? MICRO_GUTTER : undefined;
          if (rectsIntersect(keyBox.rect, cullRect)) {
            compileNode(
              keyId,
              rowGutterTop !== undefined ? { gutterTop: rowGutterTop } : undefined,
            );
          }
          if (valueId !== undefined) {
            const valueBox = arena.getBox(valueId);
            if (
              valueBox !== undefined &&
              rectsIntersect(valueBox.rect, cullRect)
            ) {
              compileNode(valueId, {
                ...(rowGutterTop !== undefined
                  ? { gutterTop: rowGutterTop }
                  : {}),
                gutterLeft: MICRO_GUTTER,
              });
            }
          }
        }
        if (pairCount > 0 && arena.getCommentBox(box.nodeId, 'dangling') !== undefined) {
          commentGutterTop.add(`${box.nodeId}:dangling`);
        }
        break;
      }

      case 'matrix-grid': {
        const matrixMeta = extras?.matrixMeta;
        if (matrixMeta === undefined) {
          for (const id of children) {
            const cb = arena.getBox(id);
            if (cb !== undefined && rectsIntersect(cb.rect, cullRect)) {
              compileNode(id);
            }
          }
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
          if (ry + rh <= cullRect.y) {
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
          if (cx + cw <= cullRect.x) {
            colLo = mid + 1;
          } else {
            colHi = mid;
          }
        }
        for (let r = rowLo; r < matrixMeta.rowY.length; r++) {
          const ry = matrixMeta.rowY[r];
          if (ry === undefined) continue;
          if (ry >= cullBottom) break;
          for (let c = colLo; c < matrixMeta.colX.length; c++) {
            const cx = matrixMeta.colX[c];
            if (cx === undefined) continue;
            if (cx >= cullRight) break;
            const idx = r * matrixMeta.cols + c;
            const id = children[idx];
            if (id === undefined) continue;
            const cb = arena.getBox(id);
            if (cb !== undefined && rectsIntersect(cb.rect, cullRect)) {
              const hasCellLead =
                matrixMeta.cols === 1 &&
                arena.getCommentBox(id, 'leading') !== undefined;
              if (r > 0 && hasCellLead) {
                commentGutterTop.add(`${id}:leading`);
              }
              const cellGutterTop =
                r > 0 && !hasCellLead ? MICRO_GUTTER : undefined;
              const cellGutterLeft = c > 0 ? MICRO_GUTTER : undefined;
              compileNode(
                id,
                cellGutterTop !== undefined || cellGutterLeft !== undefined
                  ? {
                      ...(cellGutterTop !== undefined
                        ? { gutterTop: cellGutterTop }
                        : {}),
                      ...(cellGutterLeft !== undefined
                        ? { gutterLeft: cellGutterLeft }
                        : {}),
                    }
                  : undefined,
              );
            }
          }
        }
        if (
          children.length > 0 &&
          arena.getCommentBox(box.nodeId, 'dangling') !== undefined
        ) {
          commentGutterTop.add(`${box.nodeId}:dangling`);
        }
        break;
      }

      default: {
        for (const id of children) {
          const cb = arena.getBox(id);
          if (cb !== undefined && rectsIntersect(cb.rect, cullRect)) {
            compileNode(id);
          }
        }
        break;
      }
    }
  }

  compileNode(rootId);

  // 8b. Layout comment boxes (leading / trailing / dangling / inline).
  for (const cbox of arena.getAllCommentBoxes()) {
    if (!rectsIntersect(cbox.rect, cullRect)) continue;
    const isHoveredComment =
      hover?.hoveredComment !== undefined &&
      hover.hoveredComment !== null &&
      hover.hoveredComment.ownerNodeId === cbox.ownerNodeId &&
      hover.hoveredComment.placement === cbox.placement;
    const isEditingComment =
      hover?.editingComment !== undefined &&
      hover.editingComment !== null &&
      hover.editingComment.ownerNodeId === cbox.ownerNodeId &&
      hover.editingComment.placement === cbox.placement;
    if (cbox.visualMode === 'strip' || isHoveredComment) {
      const hasGutterTop = commentGutterTop.has(
        `${cbox.ownerNodeId}:${cbox.placement}`,
      );
      frames.push({
        nodeId: cbox.ownerNodeId,
        rect: cbox.rect,
        surface: 'comment',
        hue: 'neutral',
        commentPlacement: cbox.placement,
        ...(isHoveredComment ? { isHovered: true } : {}),
        ...(hasGutterTop ? { gutterTop: MICRO_GUTTER } : {}),
      });
    }
    if (cbox.visualMode === 'strip') {
      decors.push({
        nodeId: cbox.ownerNodeId,
        kind: 'comment-bar',
        rect: cbox.rect,
        hue: 'neutral',
        commentPlacement: cbox.placement,
      });
    }
    const prefix = cbox.descriptor.prefix;
    const suffix = cbox.descriptor.suffix;
    const hint = cbox.expandHintText;
    if (
      !isEditingComment &&
      (cbox.displayText.length > 0 ||
        prefix.length > 0 ||
        suffix !== undefined ||
        hint !== undefined)
    ) {
      textRuns.push({
        nodeId: cbox.ownerNodeId,
        rect: cbox.textRect,
        text: cbox.displayText,
        hue: 'neutral',
        mono: true,
        align: 'left',
        multiline: cbox.lineCount > 1 || cbox.displayText.includes('\n'),
        isComment: true,
        commentPlacement: cbox.placement,
        ...(prefix.length > 0 ? { commentPrefix: prefix } : {}),
        ...(suffix !== undefined ? { commentSuffix: suffix } : {}),
        ...(hint !== undefined ? { commentExpandHint: hint } : {}),
      });
    }
  }

  // 9. Ancestor sticky block headers (top-most sticky layer)
  for (const bh of sticky.blockHeaders) {
    frames.push({
      nodeId: bh.nodeId,
      rect: bh.rect,
      surface: 'bg',
      hue: bh.hue,
      isHeader: true,
      layer: 'sticky-ancestor',
    });
    decors.push({
      nodeId: bh.nodeId,
      kind: 'hint-bar',
      rect: {
        x: bh.rect.x,
        y: bh.rect.y,
        width: 2,
        height: bh.rect.height,
      },
      hue: bh.hue,
      layer: 'sticky-ancestor',
    });
    if (bh.foldRect !== undefined) {
      decors.push({
        nodeId: bh.nodeId,
        kind: 'fold-chevron',
        rect: bh.foldRect,
        hue: bh.hue,
        collapsed: false,
        isHovered: hover?.hoveredFoldNodeId === bh.nodeId,
        layer: 'sticky-ancestor',
      });
    }
    const leftOffset = bh.foldRect !== undefined ? bh.foldRect.width + 4 : 6;
    const textRect: Rect = {
      x: bh.rect.x + leftOffset,
      y: bh.rect.y,
      width: Math.max(0, bh.rect.width - leftOffset - 6),
      height: bh.rect.height,
    };
    textRuns.push({
      nodeId: bh.nodeId,
      rect: textRect,
      text: bh.label,
      ...(bh.summary !== undefined && bh.summary.length > 0
        ? { collapsedPreview: bh.summary }
        : {}),
      hue: bh.hue,
      mono: true,
      align: 'left',
      multiline: false,
      isSticky: true,
      layer: 'sticky-ancestor',
    });
  }

  return {
    rev,
    contentSize: arena.contentSize,
    frames,
    decors,
    textRuns,
    widgetSlots,
    gridLines,
    sticky,
  };
}
