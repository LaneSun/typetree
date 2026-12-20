import type { Disposer } from '@typetree/kernel';
import {
  batchSignals,
  signal,
  type ReadonlySignal,
} from './signals.js';

export const FocusLayer = {
  CanvasNav: 0,
  EdgeInsert: 1,
  InlineEdit: 2,
  Overlay: 3,
  Modal: 3,
  Popover: 4,
} as const;

export type FocusLayer = (typeof FocusLayer)[keyof typeof FocusLayer];

export interface FocusKeyEvent {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

export interface FocusFrame {
  readonly id: string;
  readonly layer: FocusLayer;
  readonly onKey?: (event: FocusKeyEvent) => boolean;
  readonly onCancel?: () => void;
}

interface FocusEntry {
  readonly frame: FocusFrame;
  disposed: boolean;
}

export class FocusStack {
  private readonly _entries: FocusEntry[] = [];
  private readonly _top = signal<FocusFrame | null>(null);
  private readonly _activeLayer = signal<FocusLayer | null>(null);

  get top(): ReadonlySignal<FocusFrame | null> {
    return this._top;
  }

  get activeLayer(): ReadonlySignal<FocusLayer | null> {
    return this._activeLayer;
  }

  get size(): number {
    return this._entries.length;
  }

  get frames(): readonly FocusFrame[] {
    return this._entries.map((entry) => entry.frame);
  }

  private _syncSignals(): void {
    const topEntry = this._entries[this._entries.length - 1];
    const topFrame = topEntry === undefined ? null : topEntry.frame;
    const activeLayer = topFrame === null ? null : topFrame.layer;
    batchSignals(() => {
      this._top.set(topFrame);
      this._activeLayer.set(activeLayer);
    });
  }

  push(frame: FocusFrame): Disposer {
    const entry: FocusEntry = { frame, disposed: false };
    let index = this._entries.length;
    while (
      index > 0 &&
      this._entries[index - 1]!.frame.layer > frame.layer
    ) {
      index--;
    }
    this._entries.splice(index, 0, entry);
    this._syncSignals();

    return () => {
      if (entry.disposed) return;
      entry.disposed = true;
      const current = this._entries.indexOf(entry);
      if (current < 0) return;
      this._entries.splice(current, 1);
      this._syncSignals();
    };
  }

  dispatchKey(event: FocusKeyEvent): boolean {
    const topEntry = this._entries[this._entries.length - 1];
    if (topEntry === undefined) return false;
    const onKey = topEntry.frame.onKey;
    return onKey !== undefined ? onKey(event) : false;
  }

  escape(): boolean {
    const topEntry = this._entries.pop();
    if (topEntry === undefined) return false;
    topEntry.disposed = true;
    this._syncSignals();
    topEntry.frame.onCancel?.();
    return true;
  }

  clear(): void {
    if (this._entries.length === 0) return;
    for (let i = 0; i < this._entries.length; i++) {
      this._entries[i]!.disposed = true;
    }
    this._entries.length = 0;
    this._syncSignals();
  }
}
