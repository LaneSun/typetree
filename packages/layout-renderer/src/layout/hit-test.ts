import { NONE_ID } from '@typetree/core';
import type { NodeId } from '@typetree/core';
import type { FrameCamera, HitTarget, Rect } from '../contracts.js';
import type { LayoutArena } from './arena.js';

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

function findUniformRowIndex(
  starts: readonly number[],
  height: number,
  coord: number,
): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = starts[mid];
    if (start === undefined) return -1;
    const end = start + height;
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
  void camera;

  // Priority 1: DataTables (deeper tables win when nested).
  const tables = arena.tableRegions();
  for (let ti = tables.length - 1; ti >= 0; ti--) {
    const table = tables[ti];
    if (table === undefined) continue;
    if (!pointInRect(worldX, worldY, table.rect)) continue;

    // 1a. Table header
    if (
      worldY >= table.rect.y &&
      worldY < table.rect.y + table.headerHeight
    ) {
      const c = findSpanIndex(table.colX, table.colWidths, worldX);
      if (c >= 0) {
        const header = table.headers[c];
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

    // 1b. Drill-down button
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

    // 1c. Data rows (_extra badge before normal cell)
    const r = findUniformRowIndex(table.rowY, table.rowHeight, worldY);
    const c = findSpanIndex(table.colX, table.colWidths, worldX);
    if (r >= 0 && c >= 0) {
      const rowId = table.rows[r];
      const col = table.columns[c];
      if (rowId !== undefined && col !== undefined) {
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
