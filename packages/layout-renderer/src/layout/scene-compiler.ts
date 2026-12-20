import { NONE_ID } from '@typetree/core';
import type { DocReader } from '@typetree/core';
import type {
  FrameCamera,
  Rect,
  SceneDecor,
  SceneFrameRect,
  SceneGridLine,
  SceneIRPacket,
  SceneTextRun,
  SceneWidgetSlot,
} from '../contracts.js';
import type { LayoutArena } from './arena.js';
import { computeVirtualStickyY } from './containers.js';
import { CELL_PAD_X } from './measure.js';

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
): SceneIRPacket {
  const frames: SceneFrameRect[] = [];
  const decors: SceneDecor[] = [];
  const textRuns: SceneTextRun[] = [];
  const widgetSlots: SceneWidgetSlot[] = [];
  const gridLines: SceneGridLine[] = [];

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
    };
  }

  const cullRect = computeCullRect(camera);
  const cullRight = cullRect.x + cullRect.width;
  const cullBottom = cullRect.y + cullRect.height;

  function compileNode(nodeId: number): void {
    const box = arena.getBox(nodeId);
    const extras = arena.getExtras(nodeId);
    if (!box || !rectsIntersect(box.rect, cullRect)) return;

    const descriptor = box.descriptor;

    // 1. Widget Slot
    if (descriptor.domSlotId !== undefined) {
      widgetSlots.push({
        nodeId: box.nodeId,
        domSlotId: descriptor.domSlotId,
        rect: box.rect,
      });
    }

    // 2. Virtual Sticky for KV-Grid left column
    let stickyY: number | undefined;
    let stickyDeltaY: number | undefined;
    let isStickyActive = false;
    if (
      extras?.isKvKey === true &&
      descriptor.stickyHeader !== false &&
      extras.kvRowTop !== undefined &&
      extras.kvRowBottom !== undefined &&
      extras.kvLabelHeight !== undefined
    ) {
      stickyY = computeVirtualStickyY(
        camera.y,
        extras.kvRowTop,
        extras.kvRowBottom,
        extras.kvLabelHeight,
      );
      isStickyActive = stickyY > extras.kvRowTop;
      stickyDeltaY = stickyY - extras.kvRowTop;
    }

    // 3. Frame
    const effectiveSurface =
      descriptor.surface === 'none' && extras?.isEmptyContainer === true
        ? 'placeholder'
        : descriptor.surface;
    if (
      descriptor.surface !== 'none' ||
      descriptor.customPainterId !== undefined ||
      descriptor.diagnosticSeverity !== undefined ||
      extras?.isEmptyContainer === true
    ) {
      frames.push({
        nodeId: box.nodeId,
        rect: box.rect,
        surface: effectiveSurface,
        hue: descriptor.hue,
        ...(descriptor.diagnosticSeverity !== undefined
          ? { diagnosticSeverity: descriptor.diagnosticSeverity }
          : {}),
        ...(descriptor.customPainterId !== undefined
          ? { customPainterId: descriptor.customPainterId }
          : {}),
      });
    }

    // 4. Decor
    if (descriptor.decor !== 'none') {
      let decorRect = box.rect;
      if (
        descriptor.decor === 'arrow' &&
        stickyY !== undefined &&
        extras?.kvLabelHeight !== undefined
      ) {
        decorRect = {
          x: box.rect.x,
          y: stickyY,
          width: box.rect.width,
          height: extras.kvLabelHeight,
        };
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
      });
    }

    // 5. Text Run
    if (
      descriptor.domSlotId === undefined &&
      descriptor.customPainterId === undefined &&
      (descriptor.container === undefined || extras?.isEmptyContainer === true)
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
        if (rectsIntersect(runRect, cullRect)) {
          const multiline =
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
            ...(effectiveSurface === 'placeholder'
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
          });
        }
      }
    }

    // 6. DataTable emission
    if (descriptor.container === 'data-table') {
      const table = arena.getTableRegion(box.nodeId);
      if (table !== undefined && rectsIntersect(table.rect, cullRect)) {
        // Headers
        if (
          table.rect.y < cullBottom &&
          table.rect.y + table.headerHeight > cullRect.y
        ) {
          for (const header of table.headers) {
            if (!rectsIntersect(header.rect, cullRect)) continue;
            frames.push({
              nodeId: table.tableId,
              rect: header.rect,
              surface: 'bg',
              hue: descriptor.hue,
              isHeader: true,
            });
            const sortSuffix =
              header.sortDir === 'asc'
                ? ' ↑'
                : header.sortDir === 'desc'
                  ? ' ↓'
                  : '';
            textRuns.push({
              nodeId: table.tableId,
              rect: paddedRect(header.rect),
              text: header.title + sortSuffix,
              hue: descriptor.hue,
              mono: true,
              align: header.align,
              multiline: false,
              colKey: header.colKey,
            });
          }
        }

        // Visible rows
        let rStart = 0;
        {
          let lo = 0;
          let hi = table.rowY.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            const ry = table.rowY[mid];
            if (ry === undefined) {
              hi = mid;
              continue;
            }
            if (ry + table.rowHeight <= cullRect.y) {
              lo = mid + 1;
            } else {
              hi = mid;
            }
          }
          rStart = lo;
        }

        for (let r = rStart; r < table.rowY.length; r++) {
          const ry = table.rowY[r];
          if (ry === undefined) continue;
          if (ry >= cullBottom) break;
          const rowId = table.rows[r];
          if (rowId === undefined) continue;
          for (let c = 0; c < table.columns.length; c++) {
            const col = table.columns[c];
            if (col === undefined) continue;
            const cx = table.colX[c];
            const cw = table.colWidths[c];
            if (cx === undefined || cw === undefined) continue;
            if (cx + cw <= cullRect.x || cx >= cullRight) continue;
            const cell = table.cellIndex.get(rowId)?.get(col.key);
            if (cell === undefined) continue;
            if (cell.isExtra) {
              if ((cell.extraCount ?? 0) > 0) {
                frames.push({
                  nodeId: table.tableId,
                  rect: cell.rect,
                  surface: 'badge',
                  hue: 'amber',
                });
                textRuns.push({
                  nodeId: table.tableId,
                  rect: cell.rect,
                  text: cell.text,
                  badgeText: cell.text,
                  hue: 'amber',
                  mono: true,
                  align: 'center',
                  multiline: false,
                  colKey: cell.colKey,
                  rowId: cell.rowId,
                });
              }
            } else if (cell.isGhost) {
              frames.push({
                nodeId: table.tableId,
                rect: cell.rect,
                surface: 'placeholder',
                hue: 'neutral',
                isGhost: true,
              });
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
              });
            } else {
              const cellId = cell.cellNodeId ?? table.tableId;
              frames.push({
                nodeId: cellId,
                rect: cell.rect,
                surface: 'inline',
                hue: descriptor.hue,
              });
              textRuns.push({
                nodeId: cellId,
                rect: paddedRect(cell.rect),
                text: cell.text,
                hue: descriptor.hue,
                mono: true,
                align: cell.align,
                multiline: cell.text.includes('\n'),
                colKey: cell.colKey,
                rowId: cell.rowId,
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

        if (table.rowY.length > 0 || table.drillDownRect !== undefined) {
          addHorizontalLine(table.rect.y + table.headerHeight);
        }

        let lineRowStart = 0;
        {
          let lo = 0;
          let hi = table.rowY.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            const ry = table.rowY[mid];
            if (ry === undefined) {
              hi = mid;
              continue;
            }
            if (ry + table.rowHeight < cullRect.y) {
              lo = mid + 1;
            } else {
              hi = mid;
            }
          }
          lineRowStart = lo;
        }
        for (
          let r = lineRowStart;
          r < table.rowY.length - 1;
          r++
        ) {
          const ry = table.rowY[r];
          if (ry === undefined) continue;
          const y = ry + table.rowHeight;
          if (y > cullBottom) break;
          addHorizontalLine(y);
        }

        if (table.drillDownRect !== undefined && table.rowY.length > 0) {
          addHorizontalLine(table.drillDownRect.y - table.gutterY);
        }

        let dataBottom = table.rect.y + table.headerHeight;
        if (table.rowY.length > 0) {
          const lastRowY = table.rowY[table.rowY.length - 1];
          if (lastRowY !== undefined) {
            dataBottom = lastRowY + table.rowHeight;
          }
        }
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
          if (rectsIntersect(keyBox.rect, cullRect)) compileNode(keyId);
          const valueId = children[r * 2 + 1];
          if (valueId !== undefined) {
            const valueBox = arena.getBox(valueId);
            if (
              valueBox !== undefined &&
              rectsIntersect(valueBox.rect, cullRect)
            ) {
              compileNode(valueId);
            }
          }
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
              compileNode(id);
            }
          }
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

  return {
    rev,
    contentSize: arena.contentSize,
    frames,
    decors,
    textRuns,
    widgetSlots,
    gridLines,
  };
}
