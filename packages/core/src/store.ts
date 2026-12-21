import type { Context, Disposer } from '@typetree/kernel';
import { HistoryStack, type HistoryExecution, type HistoryExecutor } from './history.js';
import { KeyInternTable } from './intern.js';
import {
  clonePatchNode,
  Overlay,
  PagedSlotMap,
  type PatchNode,
  type TriviaEntry,
} from './overlay.js';
import { DocReader } from './reader.js';
import {
  cloneSelection,
  validateSelection,
  type SemanticSelection,
} from './selection.js';
import {
  batchSignals,
  signal,
  type ReadonlySignal,
  type WritableSignal,
} from './signals.js';
import {
  applyStep,
  invertStep,
  type SerializedSubtree,
  type Step,
  type StepMutationObserver,
  type Transaction,
  type ViewStateEffect,
} from './step.js';
import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  TraitBit,
  getTapeNodeCount,
  type NodeId,
} from './tape.js';

type ViewStateTable = Map<string, Map<NodeId, Map<string, unknown>>>;

function getRawViewState(
  table: ViewStateTable,
  viewId: string,
  nodeId: NodeId,
  key: string,
): unknown {
  return table.get(viewId)?.get(nodeId)?.get(key);
}

function setRawViewState(
  table: ViewStateTable,
  viewId: string,
  nodeId: NodeId,
  key: string,
  value: unknown,
): void {
  if (value === undefined) {
    const view = table.get(viewId);
    if (view === undefined) return;
    const node = view.get(nodeId);
    if (node === undefined) return;
    node.delete(key);
    if (node.size === 0) view.delete(nodeId);
    if (view.size === 0) table.delete(viewId);
    return;
  }
  let view = table.get(viewId);
  if (view === undefined) {
    view = new Map();
    table.set(viewId, view);
  }
  let node = view.get(nodeId);
  if (node === undefined) {
    node = new Map();
    view.set(nodeId, node);
  }
  node.set(key, value);
}

function maxSubtreeNodeId(sub: SerializedSubtree): number {
  let max = sub.id;
  const stack: SerializedSubtree[] = [sub];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.id > max) max = current.id;
    for (const child of current.children) stack.push(child);
  }
  return max;
}

function singleNodeSelection(id: NodeId): SemanticSelection {
  return { type: 'nodes', anchorId: id, focusId: id, nodeIds: [id] };
}

function rootNodeFallback(reader: DocReader): SemanticSelection | null {
  const rootId = reader.rootId;
  if (rootId !== NONE_ID && reader.exists(rootId)) {
    return singleNodeSelection(rootId);
  }
  return null;
}

function findExistingNodeOrAncestor(
  reader: DocReader,
  startId: NodeId,
): NodeId | null {
  let current = startId;
  let guard = 0;
  while (current !== NONE_ID && current >= 0 && guard++ < 1_000_000) {
    if (reader.exists(current)) return current;
    const parentId = reader.parent(current);
    if (parentId === NONE_ID || parentId === current) break;
    current = parentId;
  }
  return null;
}

function sanitizeCellCoord(reader: DocReader, coord: {
  readonly rowId: NodeId;
  readonly colKey: string;
  readonly cellNodeId?: NodeId;
}): {
  readonly rowId: NodeId;
  readonly colKey: string;
  readonly cellNodeId?: NodeId;
} {
  if (
    coord.cellNodeId !== undefined &&
    coord.cellNodeId !== NONE_ID &&
    !reader.exists(coord.cellNodeId)
  ) {
    return { rowId: coord.rowId, colKey: coord.colKey };
  }
  return { ...coord };
}

/**
 * Repairs a semantic selection against the current reader state. Used when
 * restoring history snapshots (undo/redo) so a selection can never keep
 * dangling references to nodes deleted by the restored tree.
 */
export function sanitizeSelectionForReader(
  reader: DocReader,
  selection: SemanticSelection | null,
): SemanticSelection | null {
  if (selection === null) return null;

  switch (selection.type) {
    case 'nodes': {
      const nodeIds = selection.nodeIds.filter((id) => reader.exists(id));
      if (nodeIds.length === 0) {
        const recovered =
          findExistingNodeOrAncestor(reader, selection.focusId) ??
          findExistingNodeOrAncestor(reader, selection.anchorId);
        if (recovered !== null) return singleNodeSelection(recovered);
        return rootNodeFallback(reader);
      }
      const anchorId = nodeIds.includes(selection.anchorId)
        ? selection.anchorId
        : nodeIds[0]!;
      const focusId = nodeIds.includes(selection.focusId)
        ? selection.focusId
        : nodeIds[nodeIds.length - 1]!;
      return { type: 'nodes', anchorId, focusId, nodeIds };
    }
    case 'slot': {
      if (reader.exists(selection.parentId)) {
        const maxIndex = reader.childCount(selection.parentId);
        const rawIndex = Number.isFinite(selection.index)
          ? Math.trunc(selection.index)
          : 0;
        const index = Math.max(0, Math.min(maxIndex, rawIndex));
        return {
          type: 'slot',
          parentId: selection.parentId,
          index,
          ...(selection.fieldKey !== undefined
            ? { fieldKey: selection.fieldKey }
            : {}),
        };
      }
      return rootNodeFallback(reader);
    }
    case 'cells': {
      if (!reader.exists(selection.containerId)) {
        return rootNodeFallback(reader);
      }
      const anchorRowExists = reader.exists(selection.anchor.rowId);
      const focusRowExists = reader.exists(selection.focus.rowId);
      if (anchorRowExists && focusRowExists) {
        return {
          type: 'cells',
          containerId: selection.containerId,
          anchor: sanitizeCellCoord(reader, selection.anchor),
          focus: sanitizeCellCoord(reader, selection.focus),
        };
      }
      if (anchorRowExists || focusRowExists) {
        const survivor = sanitizeCellCoord(
          reader,
          anchorRowExists ? selection.anchor : selection.focus,
        );
        return {
          type: 'cells',
          containerId: selection.containerId,
          anchor: survivor,
          focus: { ...survivor },
        };
      }
      return singleNodeSelection(selection.containerId);
    }
    case 'text': {
      if (!reader.exists(selection.nodeId)) {
        return rootNodeFallback(reader);
      }
      const maxOffset = reader.rawText(selection.nodeId).length;
      const clampOffset = (value: number): number => {
        if (!Number.isFinite(value)) return 0;
        return Math.max(0, Math.min(maxOffset, Math.trunc(value)));
      };
      return {
        type: 'text',
        nodeId: selection.nodeId,
        anchorOffset: clampOffset(selection.anchorOffset),
        focusOffset: clampOffset(selection.focusOffset),
      };
    }
  }
}

class MutationJournal implements StepMutationObserver {
  private readonly _overlay: Overlay;
  private readonly _views: ViewStateTable;
  private readonly _patchSnapshots = new Map<NodeId, PatchNode | undefined>();
  private readonly _dirtySnapshots = new Map<NodeId, boolean>();
  private readonly _structureSnapshots = new Map<NodeId, boolean>();
  private readonly _viewSnapshots: ViewStateTable = new Map();
  private readonly _patchedBitsLength: number;
  private readonly _childrenPatchedBitsLength: number;
  private readonly _dirtyBitsLength: number;
  private readonly _structureBitsLength: number;

  constructor(overlay: Overlay, views: ViewStateTable) {
    this._overlay = overlay;
    this._views = views;
    this._patchedBitsLength = overlay.patchedBits.words.length;
    this._childrenPatchedBitsLength = overlay.childrenPatchedBits.words.length;
    this._dirtyBitsLength = overlay.dirty.words.length;
    this._structureBitsLength = overlay.structureDirty.words.length;
  }

  beforePatch(id: NodeId): void {
    if (this._patchSnapshots.has(id)) return;
    const patch = this._overlay.patches.get(id);
    this._patchSnapshots.set(id, patch === undefined ? undefined : clonePatchNode(patch));
  }

  beforeDirty(id: NodeId): void {
    if (this._dirtySnapshots.has(id)) return;
    this._dirtySnapshots.set(id, this._overlay.dirty.isDirty(id));
  }

  beforeStructureDirty(id: NodeId): void {
    if (this._structureSnapshots.has(id)) return;
    this._structureSnapshots.set(id, this._overlay.structureDirty.isDirty(id));
  }

  snapshotView(
    viewId: string,
    nodeId: NodeId,
    key: string,
    previousValue: unknown,
  ): void {
    let view = this._viewSnapshots.get(viewId);
    if (view === undefined) {
      view = new Map();
      this._viewSnapshots.set(viewId, view);
    }
    let node = view.get(nodeId);
    if (node === undefined) {
      node = new Map();
      view.set(nodeId, node);
    }
    if (node.has(key)) return;
    node.set(key, previousValue);
  }

  restore(reader: DocReader): void {
    const overlay = reader.overlay;
    for (const [id, snapshot] of this._patchSnapshots) {
      if (snapshot === undefined) {
        overlay.deletePatch(id);
      } else {
        overlay.setPatch(id, clonePatchNode(snapshot));
      }
    }
    for (const [id, wasDirty] of this._dirtySnapshots) {
      if (wasDirty) overlay.dirty.markDirty(id);
      else overlay.dirty.unmarkDirty(id);
    }
    for (const [id, wasDirty] of this._structureSnapshots) {
      if (wasDirty) overlay.structureDirty.markDirty(id);
      else overlay.structureDirty.unmarkDirty(id);
    }
    for (const [viewId, nodes] of this._viewSnapshots) {
      for (const [nodeId, keys] of nodes) {
        for (const [key, value] of keys) {
          setRawViewState(this._views, viewId, nodeId, key, value);
        }
      }
    }
    overlay.patchedBits.truncateWords(this._patchedBitsLength);
    overlay.childrenPatchedBits.truncateWords(this._childrenPatchedBitsLength);
    overlay.dirty.truncateWords(this._dirtyBitsLength);
    overlay.structureDirty.truncateWords(this._structureBitsLength);
    reader.clearTextCache();
  }
}

export type TxMiddleware = (
  tr: Transaction,
  next: (tr?: Transaction) => number,
) => number;

export type DocChangeKind = 'dispatch' | 'undo' | 'redo';

export interface DocChangeEvent {
  readonly rev: number;
  readonly type: DocChangeKind;
  readonly kind: DocChangeKind;
  readonly transaction: Transaction;
  readonly steps: readonly Step[];
  readonly label: string;
  readonly origin?: string;
  readonly groupKey?: string;
}

export interface DocStoreOptions {
  tape?: Uint32Array;
  rootId?: NodeId;
  sourceBytes?: Uint8Array;
  auxBytes?: Uint8Array;
  keys?: KeyInternTable;
  context?: Context;
  idToSlot?: PagedSlotMap | null;
  initialTrivia?: ReadonlyMap<NodeId, TriviaEntry>;
}

export class DocStore {
  readonly reader: DocReader;
  readonly history: HistoryStack;
  private readonly _overlay: Overlay;
  private readonly _context: Context | undefined;
  private _tape: Uint32Array;
  private _idToSlot: PagedSlotMap | null;
  private _nextId: number;
  private _rev: number;
  private readonly _revSignal: WritableSignal<number>;
  private readonly _selectionSignal: WritableSignal<SemanticSelection | null>;
  private readonly _viewStates: ViewStateTable = new Map();
  private readonly _middlewares: TxMiddleware[] = [];
  private readonly _listeners = new Set<(event: DocChangeEvent) => void>();

  private readonly _executeHistory: HistoryExecutor = (
    execution: HistoryExecution,
  ): number => {
    const nextRev = this._rev + 1;
    const journal = new MutationJournal(this._overlay, this._viewStates);
    const prevNextId = this._nextId;
    try {
      for (const step of execution.steps) {
        this._applyStepTracked(step, nextRev, journal);
      }
      for (const effect of execution.viewEffects) {
        const viewId = effect.viewId ?? 'default';
        const previousValue = getRawViewState(
          this._viewStates,
          viewId,
          effect.nodeId,
          effect.key,
        );
        journal.snapshotView(viewId, effect.nodeId, effect.key, previousValue);
        setRawViewState(
          this._viewStates,
          viewId,
          effect.nodeId,
          effect.key,
          effect.next,
        );
      }
    } catch (err) {
      journal.restore(this.reader);
      this._nextId = prevNextId;
      throw err;
    }

    this._rev = nextRev;
    this.reader._setRev(nextRev);
    const nextSelection = sanitizeSelectionForReader(
      this.reader,
      execution.selection,
    );
    batchSignals(() => {
      this._revSignal.set(nextRev);
      this._selectionSignal.set(nextSelection);
    });

    const transaction = this._transactionForHistoryExecution(execution);
    this._notify(
      this._makeEvent(
        execution.kind,
        nextRev,
        transaction,
        execution.steps,
        execution.entry.label,
        execution.entry.origin,
        execution.entry.groupKey,
      ),
    );
    return nextRev;
  };

  constructor(options: DocStoreOptions = {}) {
    const tape = options.tape ?? new Uint32Array(0);
    const nodeCount = getTapeNodeCount(tape);
    const rootId = options.rootId ?? (nodeCount > 0 ? 0 : NONE_ID);
    const sourceBytes = options.sourceBytes ?? new Uint8Array(0);
    const keys = options.keys ?? new KeyInternTable();
    this._tape = tape;
    this._idToSlot = options.idToSlot ?? null;
    this._nextId = nodeCount;
    this._rev = 0;
    this._context = options.context;
    this._revSignal = signal(0);
    this._selectionSignal = signal<SemanticSelection | null>(null);
    this.reader = new DocReader(
      tape,
      rootId,
      sourceBytes,
      keys,
      undefined,
      this._idToSlot,
      0,
      options.initialTrivia,
      options.auxBytes,
    );
    this._overlay = this.reader.overlay;
    this.history = new HistoryStack(this._executeHistory);
  }

  static fromTape(
    tape: Uint32Array,
    rootId: NodeId,
    sourceBytes?: Uint8Array,
    keys?: KeyInternTable,
    context?: Context,
    initialTrivia?: ReadonlyMap<NodeId, TriviaEntry>,
    auxBytes?: Uint8Array,
  ): DocStore {
    return new DocStore({
      tape,
      rootId,
      sourceBytes,
      keys,
      context,
      initialTrivia,
      auxBytes,
    });
  }

  get rev(): number {
    return this._rev;
  }

  get revSignal(): ReadonlySignal<number> {
    return this._revSignal;
  }

  get selection(): ReadonlySignal<SemanticSelection | null> {
    return this._selectionSignal;
  }

  allocId(): NodeId {
    return this._nextId++;
  }

  setSelection(sel: SemanticSelection | null): void {
    if (!validateSelection(this.reader, sel)) {
      throw new Error('Invalid selection');
    }
    this._selectionSignal.set(cloneSelection(sel));
  }

  getViewState(nodeId: NodeId, key: string, viewId = 'default'): unknown {
    return getRawViewState(this._viewStates, viewId, nodeId, key);
  }

  setViewStateDirect(
    nodeId: NodeId,
    key: string,
    value: unknown,
    viewId = 'default',
  ): void {
    setRawViewState(this._viewStates, viewId, nodeId, key, value);
  }

  useMiddleware(mw: TxMiddleware): Disposer {
    const token = { mw };
    this._middlewares.push(mw);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const index = this._middlewares.indexOf(mw);
      if (index >= 0) this._middlewares.splice(index, 1);
      void token;
    };
  }

  subscribe(listener: (event: DocChangeEvent) => void): Disposer {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  dispatch(tr: Transaction): number {
    const run = (): number => this._runMiddleware(0, tr);
    if (this._context !== undefined) {
      return this._context.profilePhase('dispatch', run);
    }
    return run();
  }

  private _runMiddleware(index: number, tr: Transaction): number {
    if (index >= this._middlewares.length) {
      return this._commitDispatch(tr);
    }
    const middleware = this._middlewares[index]!;
    return middleware(tr, (nextTr) => {
      return this._runMiddleware(index + 1, nextTr ?? tr);
    });
  }

  private _applyStepTracked(
    step: Step,
    rev: number,
    journal: MutationJournal,
  ): void {
    applyStep(this.reader, step, rev, journal);
    if (step.type === 'SpliceChildren') {
      for (const sub of step.insert) {
        const maxId = maxSubtreeNodeId(sub);
        if (maxId + 1 > this._nextId) this._nextId = maxId + 1;
      }
    } else if (step.type === 'ReplaceRoot') {
      let maxId = this._nextId - 1;
      for (const id of this.reader.overlay.patches.keys()) {
        if (id > maxId) maxId = id;
      }
      if (maxId + 1 > this._nextId) this._nextId = maxId + 1;
    }
  }

  private _commitDispatch(tr: Transaction): number {
    const nextRev = this._rev + 1;
    const journal = new MutationJournal(this._overlay, this._viewStates);
    const inverseSteps: Step[] = [];
    const inverseViewEffects: ViewStateEffect[] = [];
    const forwardViewEffects: ViewStateEffect[] = [];
    const prevNextId = this._nextId;
    const selectionBeforeRaw = cloneSelection(this._selectionSignal.peek());
    let nextSelection: SemanticSelection | null | undefined;

    try {
      for (const step of tr.steps) {
        const inverse = invertStep(this.reader, step);
        this._applyStepTracked(step, nextRev, journal);
        inverseSteps.unshift(inverse);
      }

      if (tr.viewEffects !== undefined) {
        for (const effect of tr.viewEffects) {
          const viewId = effect.viewId ?? 'default';
          const previousValue = getRawViewState(
            this._viewStates,
            viewId,
            effect.nodeId,
            effect.key,
          );
          journal.snapshotView(
            viewId,
            effect.nodeId,
            effect.key,
            previousValue,
          );
          setRawViewState(
            this._viewStates,
            viewId,
            effect.nodeId,
            effect.key,
            effect.next,
          );
          forwardViewEffects.push({
            ...(effect.viewId !== undefined ? { viewId: effect.viewId } : {}),
            nodeId: effect.nodeId,
            key: effect.key,
            prev: previousValue,
            next: effect.next,
          });
          inverseViewEffects.unshift({
            ...(effect.viewId !== undefined ? { viewId: effect.viewId } : {}),
            nodeId: effect.nodeId,
            key: effect.key,
            prev: effect.next,
            next: previousValue,
          });
        }
      }

      if (tr.selectionAfter !== undefined) {
        if (!validateSelection(this.reader, tr.selectionAfter)) {
          throw new Error('Invalid selectionAfter');
        }
        nextSelection = cloneSelection(tr.selectionAfter);
      }
    } catch (err) {
      journal.restore(this.reader);
      this._nextId = prevNextId;
      throw err;
    }

    this._rev = nextRev;
    this.reader._setRev(nextRev);
    const selectionAfterEffective =
      nextSelection !== undefined
        ? nextSelection
        : cloneSelection(this._selectionSignal.peek());
    const selectionBeforeEffective =
      tr.selectionBefore !== undefined
        ? cloneSelection(tr.selectionBefore)
        : selectionBeforeRaw;

    this.history.push(
      nextRev,
      tr,
      inverseSteps,
      forwardViewEffects,
      inverseViewEffects,
      selectionBeforeEffective,
      selectionAfterEffective,
    );

    batchSignals(() => {
      this._revSignal.set(nextRev);
      if (nextSelection !== undefined) {
        this._selectionSignal.set(nextSelection);
      }
    });

    this._notify(
      this._makeEvent(
        'dispatch',
        nextRev,
        tr,
        tr.steps,
        tr.label,
        tr.origin,
        tr.groupKey,
      ),
    );

    return this._rev;
  }

  private _transactionForHistoryExecution(
    execution: HistoryExecution,
  ): Transaction {
    const entry = execution.entry;
    const isUndo = execution.kind === 'undo';
    const selectionBefore = isUndo
      ? entry.selectionAfter
      : entry.selectionBefore;
    const selectionAfter = isUndo
      ? entry.selectionBefore
      : entry.selectionAfter;
    return {
      steps: execution.steps,
      ...(execution.viewEffects.length > 0
        ? { viewEffects: execution.viewEffects }
        : {}),
      selectionBefore:
        selectionBefore === null ? null : cloneSelection(selectionBefore),
      selectionAfter:
        selectionAfter === null ? null : cloneSelection(selectionAfter),
      label: entry.label,
      ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
      ...(entry.groupKey !== undefined ? { groupKey: entry.groupKey } : {}),
      addToHistory: false,
    };
  }

  private _makeEvent(
    type: DocChangeKind,
    rev: number,
    transaction: Transaction,
    steps: readonly Step[],
    label: string,
    origin?: string,
    groupKey?: string,
  ): DocChangeEvent {
    return {
      rev,
      type,
      kind: type,
      transaction,
      steps,
      label,
      ...(origin !== undefined ? { origin } : {}),
      ...(groupKey !== undefined ? { groupKey } : {}),
    };
  }

  private _notify(event: DocChangeEvent): void {
    for (const listener of Array.from(this._listeners)) {
      listener(event);
    }
  }

  applyCompaction(
    baseRev: number,
    newTape: Uint32Array,
    idToSlot: PagedSlotMap | null,
    newSourceBytes?: Uint8Array,
    newAuxBytes?: Uint8Array,
  ): void {
    const overlay = this._overlay;
    const oldTape = this._tape;
    const oldIdToSlot = this._idToSlot;
    const oldBaseNodeCount = getTapeNodeCount(oldTape);
    const newBaseNodeCount = getTapeNodeCount(newTape);

    for (const [id, patch] of overlay.patches) {
      if (patch.rev > baseRev) {
        const newSlot =
          idToSlot === null
            ? id >= 0 && id < newBaseNodeCount
              ? id
              : NONE_ID
            : idToSlot.get(id);
        const inOldBase =
          oldIdToSlot === null &&
          id !== NONE_ID &&
          id >= 0 &&
          id < oldBaseNodeCount;
        if (newSlot === NONE_ID && inOldBase && patch.deleted !== true) {
          this._copyMissingBaseFields(id, patch);
        }
        continue;
      }

      if (patch.deleted === true) {
        overlay.deletePatch(id);
        continue;
      }

      const hasRaw = patch.raw !== undefined && !patch.clearRaw;
      const hasAttrs = patch.attrs !== undefined;
      const hasTrivia = patch.trivia !== undefined || patch.clearTrivia === true;
      if (hasRaw || hasAttrs || hasTrivia) {
        const slim: PatchNode = { rev: patch.rev };
        if (hasRaw) slim.raw = patch.raw;
        if (hasAttrs) slim.attrs = patch.attrs;
        if (patch.trivia !== undefined) slim.trivia = patch.trivia;
        if (patch.clearTrivia === true) slim.clearTrivia = true;
        overlay.setPatch(id, slim);
      } else {
        overlay.deletePatch(id);
      }
    }

    this._tape = newTape;
    this._idToSlot = idToSlot;
    this.reader.clearTextCache();
    this.reader._replaceBase(newTape, idToSlot, newSourceBytes, newAuxBytes);
    this._nextId = Math.max(this._nextId, getTapeNodeCount(newTape));
  }

  private _copyMissingBaseFields(id: NodeId, patch: PatchNode): void {
    const reader = this.reader;
    if (patch.kind === undefined) {
      const kind = reader.kind(id);
      if (kind !== NodeKind.None) patch.kind = kind;
    }
    if (patch.subKind === undefined) patch.subKind = reader.subKind(id);
    if (patch.flags === undefined) patch.flags = reader.flags(id);
    if (patch.typeExt === undefined) patch.typeExt = reader.typeExt(id);
    if (patch.parent === undefined) patch.parent = reader.parent(id);
    if (patch.spanStart === undefined) patch.spanStart = reader.spanStart(id);
    if (patch.spanEnd === undefined) patch.spanEnd = reader.spanEnd(id);
    if (patch.children === undefined && (reader.traits(id) & TraitBit.Container) !== 0) {
      const children: NodeId[] = [];
      for (const child of reader.childrenOf(id)) children.push(child);
      patch.children = children;
    }
    if (patch.keyId === undefined && (reader.flags(id) & FLAG_IS_KEY) !== 0) {
      const keyId = reader.keyIdOf(id);
      if (keyId !== NONE_ID) patch.keyId = keyId;
    }
  }
}
