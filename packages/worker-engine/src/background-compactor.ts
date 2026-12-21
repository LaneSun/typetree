import type { DocStore } from '@typetree/core';
import type { CompactionResult } from './compactor.js';
import type { WorkerEngine } from './index.js';

export interface BackgroundCompactorOptions {
  readonly patchThreshold?: number;
  readonly debounceMs?: number;
  readonly onCompacted?: (info: {
    readonly rev: number;
    readonly liveCount: number;
  }) => void;
  readonly onError?: (err: unknown) => void;
}

export interface BackgroundCompactor {
  triggerNow(): Promise<boolean>;
  readonly inFlight: boolean;
  dispose(): void;
}

const DEFAULT_PATCH_THRESHOLD = 500;
const DEFAULT_DEBOUNCE_MS = 50;

interface QueuedPass {
  force: boolean;
  readonly waiters: Array<(applied: boolean) => void>;
}

interface PassOutcome {
  readonly applied: boolean;
  readonly stale: boolean;
}

/**
 * Safely drives asynchronous `DocStore.applyCompaction` on the main thread
 * while compactions run in a worker.
 *
 * Any edit that occurs while a compaction snapshot is in flight advances
 * `store.rev` (and the change sequence). The stale compaction result is then
 * discarded instead of being applied, and a fresh pass is scheduled if the
 * overlay still exceeds the patch threshold. This preserves concurrent
 * edits, undo/redo stacks, and flat overlay patches without requiring any
 * main-thread locking.
 */
export function createBackgroundCompactor(
  store: DocStore,
  engine: WorkerEngine,
  options: BackgroundCompactorOptions = {},
): BackgroundCompactor {
  const patchThreshold =
    options.patchThreshold ?? DEFAULT_PATCH_THRESHOLD;
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);

  let disposed = false;
  let activePass: Promise<boolean> | null = null;
  let queued: QueuedPass | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let changeSeq = 0;

  const shouldCompact = (): boolean =>
    store.reader.overlay.patches.size >= patchThreshold;

  const notifyError = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // Never let a user callback break the compactor state machine.
    }
  };

  const notifyCompacted = (info: {
    readonly rev: number;
    readonly liveCount: number;
  }): void => {
    try {
      options.onCompacted?.(info);
    } catch (error) {
      notifyError(error);
    }
  };

  const runOnePass = async (): Promise<PassOutcome> => {
    const startRev = store.rev;
    const startSeq = changeSeq;
    const reader = store.reader;
    let result: CompactionResult;
    try {
      result = await engine.compact(reader);
    } catch (error) {
      if (!disposed) notifyError(error);
      return { applied: false, stale: false };
    }
    if (disposed) return { applied: false, stale: false };
    if (store.rev !== startRev || changeSeq !== startSeq) {
      // Concurrent edits raced with the async compaction snapshot. Applying
      // this result would overwrite or corrupt newer overlay state.
      return { applied: false, stale: true };
    }
    try {
      store.applyCompaction(startRev, result.tape, result.idToSlot);
    } catch (error) {
      notifyError(error);
      return { applied: false, stale: false };
    }
    notifyCompacted({ rev: store.rev, liveCount: result.liveCount });
    return { applied: true, stale: false };
  };

  const scheduleDebounced = (delay = debounceMs): void => {
    if (disposed || activePass !== null || timer !== null) return;
    if (!shouldCompact()) return;
    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      if (!shouldCompact()) return;
      void requestPass(false);
    }, delay);
  };

  const startPass = (force: boolean): Promise<boolean> => {
    if (disposed) return Promise.resolve(false);
    if (!force && !shouldCompact()) return Promise.resolve(false);

    let resolveOuter!: (applied: boolean) => void;
    const promise = new Promise<boolean>((resolve) => {
      resolveOuter = resolve;
    });
    activePass = promise;

    void (async () => {
      let outcome: PassOutcome = { applied: false, stale: false };
      try {
        outcome = await runOnePass();
      } catch (error) {
        notifyError(error);
      }
      activePass = null;
      resolveOuter(outcome.applied);

      if (disposed) {
        if (queued !== null) {
          const pendingQueue = queued;
          queued = null;
          for (const waiter of pendingQueue.waiters) waiter(false);
        }
        return;
      }

      if (queued !== null) {
        const next = queued;
        queued = null;
        const nextPromise = startPass(next.force);
        void nextPromise.then((applied) => {
          for (const waiter of next.waiters) waiter(applied);
        });
        return;
      }

      if (outcome.stale && shouldCompact()) {
        scheduleDebounced();
      }
    })();

    return promise;
  };

  const requestPass = (force: boolean): Promise<boolean> => {
    if (disposed) return Promise.resolve(false);
    if (activePass !== null) {
      if (queued === null) {
        queued = { force, waiters: [] };
      } else if (force) {
        queued.force = true;
      }
      return new Promise<boolean>((resolve) => {
        queued!.waiters.push(resolve);
      });
    }
    return startPass(force);
  };

  const unsubscribe = store.subscribe(() => {
    changeSeq++;
    if (disposed) return;
    if (activePass !== null) {
      // The in-flight pass will detect the revision/sequence change on
      // resolution, discard its stale result, and reschedule if needed.
      return;
    }
    if (shouldCompact()) scheduleDebounced();
  });

  const triggerNow = (): Promise<boolean> => {
    if (disposed) return Promise.resolve(false);
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    return requestPass(true);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    unsubscribe();
    if (queued !== null) {
      const pendingQueue = queued;
      queued = null;
      for (const waiter of pendingQueue.waiters) waiter(false);
    }
  };

  return {
    triggerNow,
    get inFlight(): boolean {
      return activePass !== null;
    },
    dispose,
  };
}
