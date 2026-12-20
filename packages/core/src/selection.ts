import type { DocReader } from './reader.js';
import { NONE_ID, TraitBit, type NodeId } from './tape.js';

export interface NodeSelection {
  readonly type: 'nodes';
  readonly anchorId: NodeId;
  readonly focusId: NodeId;
  readonly nodeIds: readonly NodeId[];
}

export interface SlotSelection {
  readonly type: 'slot';
  readonly parentId: NodeId;
  readonly index: number;
  readonly fieldKey?: string;
}

export interface CellCoord {
  readonly rowId: NodeId;
  readonly colKey: string;
  readonly cellNodeId?: NodeId;
}

export interface CellSelection {
  readonly type: 'cells';
  readonly containerId: NodeId;
  readonly anchor: CellCoord;
  readonly focus: CellCoord;
}

export interface TextSelection {
  readonly type: 'text';
  readonly nodeId: NodeId;
  readonly anchorOffset: number;
  readonly focusOffset: number;
}

export type SemanticSelection =
  | NodeSelection
  | SlotSelection
  | CellSelection
  | TextSelection;

function cellCoordsEqual(a: CellCoord, b: CellCoord): boolean {
  const aCell = a.cellNodeId ?? NONE_ID;
  const bCell = b.cellNodeId ?? NONE_ID;
  return (
    a.rowId === b.rowId &&
    a.colKey === b.colKey &&
    aCell === bCell
  );
}

export function selectionEquals(
  a: SemanticSelection | null,
  b: SemanticSelection | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.type !== b.type) return false;

  switch (a.type) {
    case 'nodes': {
      const other = b as NodeSelection;
      if (a.anchorId !== other.anchorId || a.focusId !== other.focusId) return false;
      if (a.nodeIds.length !== other.nodeIds.length) return false;
      for (let i = 0; i < a.nodeIds.length; i++) {
        if (a.nodeIds[i] !== other.nodeIds[i]) return false;
      }
      return true;
    }
    case 'slot': {
      const other = b as SlotSelection;
      return (
        a.parentId === other.parentId &&
        a.index === other.index &&
        a.fieldKey === other.fieldKey
      );
    }
    case 'cells': {
      const other = b as CellSelection;
      return (
        a.containerId === other.containerId &&
        cellCoordsEqual(a.anchor, other.anchor) &&
        cellCoordsEqual(a.focus, other.focus)
      );
    }
    case 'text': {
      const other = b as TextSelection;
      return (
        a.nodeId === other.nodeId &&
        a.anchorOffset === other.anchorOffset &&
        a.focusOffset === other.focusOffset
      );
    }
  }
}

export function cloneSelection<T extends SemanticSelection | null>(sel: T): T {
  if (sel === null) return null as T;
  switch (sel.type) {
    case 'nodes':
      return {
        type: 'nodes',
        anchorId: sel.anchorId,
        focusId: sel.focusId,
        nodeIds: sel.nodeIds.slice(),
      } as unknown as T;
    case 'slot':
      return {
        type: 'slot',
        parentId: sel.parentId,
        index: sel.index,
        ...(sel.fieldKey !== undefined ? { fieldKey: sel.fieldKey } : {}),
      } as unknown as T;
    case 'cells':
      return {
        type: 'cells',
        containerId: sel.containerId,
        anchor: { ...sel.anchor },
        focus: { ...sel.focus },
      } as unknown as T;
    case 'text':
      return {
        type: 'text',
        nodeId: sel.nodeId,
        anchorOffset: sel.anchorOffset,
        focusOffset: sel.focusOffset,
      } as unknown as T;
  }
}

export function validateSelection(
  reader: DocReader,
  sel: SemanticSelection | null,
): boolean {
  if (sel === null) return true;
  switch (sel.type) {
    case 'nodes':
      return (
        sel.nodeIds.length > 0 &&
        reader.exists(sel.anchorId) &&
        reader.exists(sel.focusId) &&
        sel.nodeIds.every((id) => reader.exists(id))
      );
    case 'slot':
      return (
        reader.exists(sel.parentId) &&
        (reader.traits(sel.parentId) & TraitBit.Container) !== 0 &&
        Number.isInteger(sel.index) &&
        sel.index >= 0 &&
        sel.index <= reader.childCount(sel.parentId)
      );
    case 'cells': {
      if (!reader.exists(sel.containerId)) return false;
      if (!reader.exists(sel.anchor.rowId)) return false;
      if (!reader.exists(sel.focus.rowId)) return false;
      if (reader.parent(sel.anchor.rowId) !== sel.containerId) return false;
      if (reader.parent(sel.focus.rowId) !== sel.containerId) return false;
      if (sel.anchor.colKey.length === 0) return false;
      if (sel.focus.colKey.length === 0) return false;
      if (
        sel.anchor.cellNodeId !== undefined &&
        sel.anchor.cellNodeId !== NONE_ID &&
        !reader.exists(sel.anchor.cellNodeId)
      ) {
        return false;
      }
      if (
        sel.focus.cellNodeId !== undefined &&
        sel.focus.cellNodeId !== NONE_ID &&
        !reader.exists(sel.focus.cellNodeId)
      ) {
        return false;
      }
      return true;
    }
    case 'text':
      return (
        reader.exists(sel.nodeId) &&
        Number.isInteger(sel.anchorOffset) &&
        Number.isInteger(sel.focusOffset) &&
        sel.anchorOffset >= 0 &&
        sel.focusOffset >= 0 &&
        Math.max(sel.anchorOffset, sel.focusOffset) <=
          reader.rawText(sel.nodeId).length
      );
  }
}
