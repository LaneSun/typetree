import { NONE_ID } from '@typetree/core';
import type { NodeId } from '@typetree/core';
import type { FrameCamera, HitTarget, Rect } from '../contracts.js';
import type { LayoutArena } from './arena.js';
import {
  TABLE_EXTRA_COL_KEY,
  TABLE_MANUAL_MAX_COL_WIDTH,
  TABLE_MIN_COL_WIDTH,
  resolveTableExtraCount,
} from './containers.js';

function safeZoom(camera: FrameCamera): number {
  return camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
}

export function pointInRect(x: number, y: number, rect: Rect): boolean {
  return (
    x >= rect.x &&
    x < rect.x + rect.width &&
    y >= rect.y &&
    y < rect.y + rect.height
  );
}

function findSpanIndex(
  starts: readonly number[],
  lengths: readonly number[],
  coord: number,
): number {
  let lo = 0;
  let hi = Math.min(starts.length, lengths.length) - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = starts[mid];
    const length = lengths[mid];
    if (start === undefined || length === undefined) return -1;
    const end = start + length;
    if (coord < start) {
      hi = mid - 1;
    } else if (coord >= end) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

export function hitTestLayout(
  arena: LayoutArena,
  worldX: number,
  worldY: number,
  camera: FrameCamera,
): HitTarget {
  const zoom = safeZoom(camera);
  const resizeHalfBand = 4 / zoom;

  // Priority 1: DataTables (deeper tables win when nested).
  const tables = arena.tableRegions();
  for (let ti = tables.length - 1; ti >= 0; ti--) {
    const table = tables[ti];
    if (table === undefined) continue;

    const inHeaderBandY =
      worldY >= table.rect.y && worldY < table.rect.y + table.headerHeight;
    const inTableBounds = pointInRect(worldX, worldY, table.rect);
    const inHeaderResizeX =
      inHeaderBandY &&
      worldX >= table.rect.x &&
      worldX <= table.rect.x + table.rect.width + resizeHalfBand;
    if (!inTableBounds && !inHeaderResizeX) continue;

    // 1a. Header right-edge resize handles take priority over header hits.
    if (inHeaderBandY) {
      for (let c = 0; c < table.columns.length; c++) {
        const col = table.columns[c];
        if (col === undefined) continue;
        if (col.isExtra === true || col.key === TABLE_EXTRA_COL_KEY) continue;
        const cx = table.colX[c];
        const cw = table.colWidths[c];
        if (cx === undefined || cw === undefined) continue;
        const edgeX = cx + cw;
        if (Math.abs(worldX - edgeX) <= resizeHalfBand) {
          const minWidth = col.minWidth ?? TABLE_MIN_COL_WIDTH;
          return {
            kind: 'table-col-resize',
            tableId: table.tableId,
            colKey: col.key,
            colIndex: c,
            currentWidth: cw,
            minWidth,
            maxWidth: Math.max(
              minWidth,
              col.maxWidth ?? TABLE_MANUAL_MAX_COL_WIDTH,
            ),
            rect: {
              x: edgeX - resizeHalfBand,
              y: table.rect.y,
              width: resizeHalfBand * 2,
              height: table.headerHeight,
            },
          };
        }
      }

      const headerCol = findSpanIndex(table.colX, table.colWidths, worldX);
      if (headerCol >= 0) {
        const header = table.headers[headerCol];
        if (header !== undefined && pointInRect(worldX, worldY, header.rect)) {
          return {
            kind: 'table-header',
            tableId: table.tableId,
            colKey: header.colKey,
            rect: header.rect,
          };
        }
      }
    }

    // 1b. Footer summary cells.
    if (
      table.footerRect !== undefined &&
      table.footerCells !== undefined &&
      pointInRect(worldX, worldY, table.footerRect)
    ) {
      const footerCol = findSpanIndex(table.colX, table.colWidths, worldX);
      if (footerCol >= 0) {
        const fcell = table.footerCells[footerCol];
        if (fcell !== undefined && pointInRect(worldX, worldY, fcell.rect)) {
          return {
            kind: 'table-summary',
            tableId: table.tableId,
            colKey: fcell.colKey,
            rect: fcell.rect,
          };
        }
      }
    }

    // 1c. Drill-down button
    if (
      table.drillDownRect !== undefined &&
      pointInRect(worldX, worldY, table.drillDownRect)
    ) {
      return {
        kind: 'drill-down',
        nodeId: table.tableId,
        rect: table.drillDownRect,
      };
    }

    // 1d. Data rows (_extra badge before normal cell), O(1) arithmetic.
    let r = -1;
    if (
      table.visibleRowCount > 0 &&
      table.rowStepY > 0 &&
      worldY >= table.rowsStartY
    ) {
      const relY = worldY - table.rowsStartY;
      const cand = Math.floor(relY / table.rowStepY);
      if (
        cand >= 0 &&
        cand < table.visibleRowCount &&
        relY - cand * table.rowStepY < table.rowHeight
      ) {
        r = cand;
      }
    }
    const c = findSpanIndex(table.colX, table.colWidths, worldX);
    if (r >= 0 && c >= 0) {
      const rowId = table.rows[r];
      const col = table.columns[c];
      if (rowId !== undefined && col !== undefined) {
        if (table.cells.length > 0) {
          const cell = table.cellIndex.get(rowId)?.get(col.key);
          if (cell !== undefined && pointInRect(worldX, worldY, cell.rect)) {
            if (cell.isExtra) {
              if ((cell.extraCount ?? 0) > 0) {
                return {
                  kind: 'extra-badge',
                  tableId: table.tableId,
                  rowId: cell.rowId,
                  rect: cell.rect,
                };
              }
            } else {
              return {
                kind: 'cell',
                tableId: table.tableId,
                rowId: cell.rowId,
                colKey: cell.colKey,
                ...(cell.cellNodeId !== undefined
                  ? { cellNodeId: cell.cellNodeId }
                  : {}),
                isGhost: cell.isGhost,
                rect: cell.rect,
              };
            }
          }
        } else {
          const cx = table.colX[c];
          const cw = table.colWidths[c];
          if (cx !== undefined && cw !== undefined) {
            const rect: Rect = {
              x: cx,
              y: table.rowsStartY + r * table.rowStepY,
              width: cw,
              height: table.rowHeight,
            };
            if (pointInRect(worldX, worldY, rect)) {
              if (col.isExtra === true || col.key === TABLE_EXTRA_COL_KEY) {
                const count = resolveTableExtraCount(table.meta, rowId);
                if (count > 0) {
                  return {
                    kind: 'extra-badge',
                    tableId: table.tableId,
                    rowId,
                    rect,
                  };
                }
              } else {
                const cellNodeId = table.meta.getCellNodeId?.(
                  rowId,
                  col.key,
                );
                const isGhost =
                  table.meta.isGhostCell !== undefined
                    ? table.meta.isGhostCell(rowId, col.key)
                    : table.meta.getCellNodeId !== undefined
                      ? cellNodeId === undefined
                      : false;
                return {
                  kind: 'cell',
                  tableId: table.tableId,
                  rowId,
                  colKey: col.key,
                  ...(cellNodeId !== undefined ? { cellNodeId } : {}),
                  isGhost,
                  rect,
                };
              }
            }
          }
        }
      }
    }
  }

  // Priority 2: Tree DFS with container-specialized pruning.
  const rootId = arena.rootId;
  if (rootId === NONE_ID) return { kind: 'none' };
  const rootBox = arena.getBox(rootId);
  if (!rootBox || !pointInRect(worldX, worldY, rootBox.rect)) {
    return { kind: 'none' };
  }

  let currentId = rootId;
  let box = rootBox;

  while (true) {
    const extras = arena.getExtras(currentId);
    if (
      extras?.foldRect !== undefined &&
      pointInRect(worldX, worldY, extras.foldRect)
    ) {
      return {
        kind: 'fold-toggle',
        nodeId: box.nodeId,
        collapsed: box.descriptor.collapsed === true,
        rect: extras.foldRect,
      };
    }
    const customPainter = extras?.customPainter;
    if (customPainter?.hitTest !== undefined) {
      const reader = arena.lastReader;
      if (reader !== undefined) {
        const customHit = customPainter.hitTest(
          worldX - box.rect.x,
          worldY - box.rect.y,
          box.rect,
          reader,
          currentId,
        );
        if (customHit !== null) return customHit;
      }
    }

    const children = arena.getChildren(currentId);
    if (children.length === 0) {
      return {
        kind: 'node',
        nodeId: box.nodeId,
        rect: box.rect,
        editable: Boolean(box.editable),
      };
    }

    let matchedId: NodeId | undefined;

    switch (box.container) {
      case 'stack': {
        let lo = 0;
        let hi = children.length - 1;
        let candidate = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const childId = children[mid];
          if (childId === undefined) break;
          const childBox = arena.getBox(childId);
          if (childBox === undefined) break;
          if (childBox.rect.y <= worldY) {
            candidate = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        if (candidate >= 0) {
          const childId = children[candidate];
          if (childId !== undefined) {
            const childBox = arena.getBox(childId);
            if (
              childBox !== undefined &&
              worldY >= childBox.rect.y &&
              worldY < childBox.rect.y + childBox.rect.height &&
              pointInRect(worldX, worldY, childBox.rect)
            ) {
              matchedId = childId;
            }
          }
        }
        break;
      }

      case 'kv-grid': {
        const pairCount = Math.ceil(children.length / 2);
        let lo = 0;
        let hi = pairCount - 1;
        let rowIndex = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const keyId = children[mid * 2];
          if (keyId === undefined) break;
          const keyBox = arena.getBox(keyId);
          if (keyBox === undefined) break;
          if (
            worldY >= keyBox.rect.y &&
            worldY < keyBox.rect.y + keyBox.rect.height
          ) {
            rowIndex = mid;
            break;
          }
          if (worldY < keyBox.rect.y) {
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        if (rowIndex >= 0) {
          const keyId = children[rowIndex * 2];
          const valueId = children[rowIndex * 2 + 1];
          if (valueId !== undefined) {
            const valueBox = arena.getBox(valueId);
            if (
              valueBox !== undefined &&
              pointInRect(worldX, worldY, valueBox.rect)
            ) {
              matchedId = valueId;
            }
          }
          if (matchedId === undefined && keyId !== undefined) {
            const keyBox = arena.getBox(keyId);
            if (keyBox !== undefined && pointInRect(worldX, worldY, keyBox.rect)) {
              matchedId = keyId;
            }
          }
        }
        break;
      }

      case 'matrix-grid': {
        const matrixMeta = extras?.matrixMeta;
        if (matrixMeta !== undefined) {
          const r = findSpanIndex(
            matrixMeta.rowY,
            matrixMeta.rowHeights,
            worldY,
          );
          const c = findSpanIndex(
            matrixMeta.colX,
            matrixMeta.colWidths,
            worldX,
          );
          if (r >= 0 && c >= 0) {
            const idx = r * matrixMeta.cols + c;
            const childId = children[idx];
            if (childId !== undefined) {
              const childBox = arena.getBox(childId);
              if (
                childBox !== undefined &&
                pointInRect(worldX, worldY, childBox.rect)
              ) {
                matchedId = childId;
              }
            }
          }
        }
        break;
      }

      case 'inline-flow': {
        let lo = 0;
        let hi = children.length - 1;
        let last = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const childId = children[mid];
          if (childId === undefined) break;
          const childBox = arena.getBox(childId);
          if (childBox === undefined) break;
          if (childBox.rect.y <= worldY) {
            last = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        if (last >= 0) {
          const lastId = children[last];
          const lastBox = lastId !== undefined ? arena.getBox(lastId) : undefined;
          if (lastBox !== undefined) {
            const lineY = lastBox.rect.y;
            // Find first child on this line.
            let lineLo = 0;
            let lineHi = last;
            while (lineLo < lineHi) {
              const mid = (lineLo + lineHi) >> 1;
              const id = children[mid];
              const cb = id !== undefined ? arena.getBox(id) : undefined;
              if (cb !== undefined && cb.rect.y < lineY) {
                lineLo = mid + 1;
              } else {
                lineHi = mid;
              }
            }
            const lineStart = lineLo;
            // Within the line, rect.x is strictly increasing.
            let xLo = lineStart;
            let xHi = last;
            let candidate = -1;
            while (xLo <= xHi) {
              const mid = (xLo + xHi) >> 1;
              const id = children[mid];
              const cb = id !== undefined ? arena.getBox(id) : undefined;
              if (cb !== undefined && cb.rect.x <= worldX) {
                candidate = mid;
                xLo = mid + 1;
              } else {
                xHi = mid - 1;
              }
            }
            if (candidate >= 0) {
              const cid = children[candidate];
              if (cid !== undefined) {
                const cb = arena.getBox(cid);
                if (cb !== undefined && pointInRect(worldX, worldY, cb.rect)) {
                  matchedId = cid;
                }
              }
            }
          }
        }
        break;
      }

      default: {
        for (let i = children.length - 1; i >= 0; i--) {
          const childId = children[i];
          if (childId === undefined) continue;
          const childBox = arena.getBox(childId);
          if (childBox !== undefined && pointInRect(worldX, worldY, childBox.rect)) {
            matchedId = childId;
            break;
          }
        }
        break;
      }
    }

    if (matchedId !== undefined) {
      const nextBox = arena.getBox(matchedId);
      if (nextBox !== undefined) {
        currentId = matchedId;
        box = nextBox;
        continue;
      }
    }

    return {
      kind: 'node',
      nodeId: box.nodeId,
      rect: box.rect,
      editable: Boolean(box.editable),
    };
  }
}
