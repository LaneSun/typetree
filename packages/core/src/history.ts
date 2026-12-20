import { cloneSelection, type SemanticSelection } from './selection.js';
import {
  batchSignals,
  signal,
  type ReadonlySignal,
} from './signals.js';
import type { Step, Transaction, ViewStateEffect } from './step.js';

export type WalRecordKind = 'dispatch' | 'undo' | 'redo';

export interface WalRecord {
  readonly seq: number;
  readonly type: WalRecordKind;
  readonly kind: WalRecordKind;
  readonly rev: number;
  readonly label: string;
  readonly origin?: string;
  readonly groupKey?: string;
  readonly transaction?: Transaction;
  readonly forwardSteps: readonly Step[];
  readonly inverseSteps: readonly Step[];
  readonly viewEffects: readonly ViewStateEffect[];
  readonly selectionBefore: SemanticSelection | null;
  readonly selectionAfter: SemanticSelection | null;
}

export interface WalSink {
  append(record: WalRecord): void;
}

export class MemoryWalSink implements WalSink {
  readonly records: WalRecord[] = [];

  append(record: WalRecord): void {
    this.records.push(record);
  }

  write(record: WalRecord): void {
    this.append(record);
  }

  get length(): number {
    return this.records.length;
  }

  clear(): void {
    this.records.length = 0;
  }

  toArray(): readonly WalRecord[] {
    return this.records;
  }
}

export interface HistoryEntry {
  label: string;
  origin?: string;
  groupKey?: string;
  forwardSteps: Step[];
  inverseSteps: Step[];
  forwardViewEffects: ViewStateEffect[];
  inverseViewEffects: ViewStateEffect[];
  selectionBefore: SemanticSelection | null;
  selectionAfter: SemanticSelection | null;
}

export interface HistoryExecution {
  readonly kind: 'undo' | 'redo';
  readonly entry: HistoryEntry;
  readonly steps: readonly Step[];
  readonly viewEffects: readonly ViewStateEffect[];
  readonly selection: SemanticSelection | null;
}

export type HistoryExecutor = (execution: HistoryExecution) => number;

interface WalInput {
  type: WalRecordKind;
  rev: number;
  label: string;
  origin?: string;
  groupKey?: string;
  transaction?: Transaction;
  forwardSteps: readonly Step[];
  inverseSteps: readonly Step[];
  viewEffects: readonly ViewStateEffect[];
  selectionBefore: SemanticSelection | null;
  selectionAfter: SemanticSelection | null;
}

function copySelectionOrNull(
  selection: SemanticSelection | null,
): SemanticSelection | null {
  return selection === null ? null : cloneSelection(selection);
}

export class HistoryStack {
  private readonly _executor: HistoryExecutor;
  private readonly _undoStack: HistoryEntry[] = [];
  private readonly _redoStack: HistoryEntry[] = [];
  private readonly _canUndo = signal(false);
  private readonly _canRedo = signal(false);
  private _walSink: WalSink | null = null;
  private _walSeq = 0;
  private _rev = 0;
  private _openGroupKey: string | undefined;

  constructor(executor: HistoryExecutor = () => 0) {
    this._executor = executor;
  }

  get canUndo(): ReadonlySignal<boolean> {
    return this._canUndo;
  }

  get canRedo(): ReadonlySignal<boolean> {
    return this._canRedo;
  }

  get undoCount(): number {
    return this._undoStack.length;
  }

  get redoCount(): number {
    return this._redoStack.length;
  }

  get entries(): readonly HistoryEntry[] {
    return this._undoStack;
  }

  setWalSink(sink: WalSink | null): void {
    this._walSink = sink;
  }

  breakGroup(): void {
    this._openGroupKey = undefined;
  }

  private _emitWal(input: WalInput): void {
    if (this._walSink === null) return;
    const record: WalRecord = {
      seq: this._walSeq++,
      type: input.type,
      kind: input.type,
      rev: input.rev,
      label: input.label,
      ...(input.origin !== undefined ? { origin: input.origin } : {}),
      ...(input.groupKey !== undefined ? { groupKey: input.groupKey } : {}),
      ...(input.transaction !== undefined
        ? { transaction: input.transaction }
        : {}),
      forwardSteps: input.forwardSteps.slice(),
      inverseSteps: input.inverseSteps.slice(),
      viewEffects: input.viewEffects.slice(),
      selectionBefore: copySelectionOrNull(input.selectionBefore),
      selectionAfter: copySelectionOrNull(input.selectionAfter),
    };
    this._walSink.append(record);
  }

  private _syncSignals(): void {
    const canUndo = this._undoStack.length > 0;
    const canRedo = this._redoStack.length > 0;
    batchSignals(() => {
      this._canUndo.set(canUndo);
      this._canRedo.set(canRedo);
    });
  }

  push(
    rev: number,
    transaction: Transaction,
    inverseSteps: readonly Step[],
    forwardViewEffects: readonly ViewStateEffect[],
    inverseViewEffects: readonly ViewStateEffect[],
    selectionBefore: SemanticSelection | null,
    selectionAfter: SemanticSelection | null,
  ): void {
    this._rev = rev;

    this._emitWal({
      type: 'dispatch',
      rev,
      label: transaction.label,
      origin: transaction.origin,
      groupKey: transaction.groupKey,
      transaction,
      forwardSteps: transaction.steps,
      inverseSteps,
      viewEffects: forwardViewEffects,
      selectionBefore,
      selectionAfter,
    });

    if (transaction.addToHistory === false) {
      this._openGroupKey = undefined;
      return;
    }

    const top = this._undoStack[this._undoStack.length - 1];
    const canMerge =
      transaction.groupKey !== undefined &&
      this._openGroupKey === transaction.groupKey &&
      top !== undefined &&
      top.groupKey === transaction.groupKey;

    if (canMerge && top !== undefined) {
      top.forwardSteps.push(...transaction.steps);
      top.inverseSteps = [...inverseSteps, ...top.inverseSteps];
      top.forwardViewEffects.push(...forwardViewEffects);
      top.inverseViewEffects = [...inverseViewEffects, ...top.inverseViewEffects];
      top.selectionAfter = copySelectionOrNull(selectionAfter);
      this._openGroupKey = transaction.groupKey;
    } else {
      const entry: HistoryEntry = {
        label: transaction.label,
        ...(transaction.origin !== undefined
          ? { origin: transaction.origin }
          : {}),
        ...(transaction.groupKey !== undefined
          ? { groupKey: transaction.groupKey }
          : {}),
        forwardSteps: [...transaction.steps],
        inverseSteps: [...inverseSteps],
        forwardViewEffects: [...forwardViewEffects],
        inverseViewEffects: [...inverseViewEffects],
        selectionBefore: copySelectionOrNull(selectionBefore),
        selectionAfter: copySelectionOrNull(selectionAfter),
      };
      this._undoStack.push(entry);
      this._openGroupKey = transaction.groupKey;
    }

    if (this._redoStack.length > 0) this._redoStack.length = 0;
    this._syncSignals();
  }

  undo(steps = 1): boolean {
    this._openGroupKey = undefined;
    if (!Number.isInteger(steps) || steps <= 0) return false;
    let undone = 0;
    for (let i = 0; i < steps; i++) {
      const entry = this._undoStack[this._undoStack.length - 1];
      if (entry === undefined) break;
      this._undoStack.pop();
      this._redoStack.push(entry);
      this._syncSignals();
      let newRev: number;
      try {
        newRev = this._executor({
          kind: 'undo',
          entry,
          steps: entry.inverseSteps,
          viewEffects: entry.inverseViewEffects,
          selection: copySelectionOrNull(entry.selectionBefore),
        });
      } catch (err) {
        this._redoStack.pop();
        this._undoStack.push(entry);
        this._syncSignals();
        throw err;
      }
      this._rev = newRev;
      this._emitWal({
        type: 'undo',
        rev: newRev,
        label: entry.label,
        origin: entry.origin,
        groupKey: entry.groupKey,
        forwardSteps: entry.inverseSteps,
        inverseSteps: entry.forwardSteps,
        viewEffects: entry.inverseViewEffects,
        selectionBefore: entry.selectionAfter,
        selectionAfter: entry.selectionBefore,
      });
      undone++;
    }
    return undone > 0;
  }

  redo(steps = 1): boolean {
    this._openGroupKey = undefined;
    if (!Number.isInteger(steps) || steps <= 0) return false;
    let redone = 0;
    for (let i = 0; i < steps; i++) {
      const entry = this._redoStack[this._redoStack.length - 1];
      if (entry === undefined) break;
      this._redoStack.pop();
      this._undoStack.push(entry);
      this._syncSignals();
      let newRev: number;
      try {
        newRev = this._executor({
          kind: 'redo',
          entry,
          steps: entry.forwardSteps,
          viewEffects: entry.forwardViewEffects,
          selection: copySelectionOrNull(entry.selectionAfter),
        });
      } catch (err) {
        this._undoStack.pop();
        this._redoStack.push(entry);
        this._syncSignals();
        throw err;
      }
      this._rev = newRev;
      this._emitWal({
        type: 'redo',
        rev: newRev,
        label: entry.label,
        origin: entry.origin,
        groupKey: entry.groupKey,
        forwardSteps: entry.forwardSteps,
        inverseSteps: entry.inverseSteps,
        viewEffects: entry.forwardViewEffects,
        selectionBefore: entry.selectionBefore,
        selectionAfter: entry.selectionAfter,
      });
      redone++;
    }
    return redone > 0;
  }

  clear(): void {
    this._undoStack.length = 0;
    this._redoStack.length = 0;
    this._openGroupKey = undefined;
    this._syncSignals();
  }

  /** @internal */
  getRev(): number {
    return this._rev;
  }
}
