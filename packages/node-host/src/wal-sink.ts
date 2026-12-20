import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DocStore, WalRecord, WalSink } from '@typetree/core';

export const DEFAULT_WAL_DEBOUNCE_MS = 200;

export interface FileWalSinkOptions {
  readonly debounceMs?: number;
  readonly onError?: (error: unknown) => void;
}

export interface WalReadResult {
  readonly records: readonly WalRecord[];
  readonly skippedCorruptLines: number;
}

export interface WalReplayResult extends WalReadResult {
  readonly replayedCount: number;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isWalRecord(value: unknown): value is WalRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<Record<keyof WalRecord, unknown>>;
  return (
    typeof candidate.seq === 'number' &&
    (candidate.type === 'dispatch' ||
      candidate.type === 'undo' ||
      candidate.type === 'redo') &&
    Array.isArray(candidate.forwardSteps)
  );
}

export class FileWalSink implements WalSink {
  readonly filePath: string;
  private readonly _debounceMs: number;
  private readonly _onError: ((error: unknown) => void) | undefined;
  private _pending: string[] = [];
  private _timer: ReturnType<typeof setTimeout> | undefined;
  private _flushChain: Promise<void> = Promise.resolve();
  private _closed = false;

  constructor(filePath: string, options: FileWalSinkOptions = {}) {
    this.filePath = filePath;
    this._debounceMs = options.debounceMs ?? DEFAULT_WAL_DEBOUNCE_MS;
    this._onError = options.onError;
  }

  get pendingCount(): number {
    return this._pending.length;
  }

  append(record: WalRecord): void {
    if (this._closed) return;
    this._pending.push(`${JSON.stringify(record)}\n`);
    this._scheduleFlush();
  }

  private _scheduleFlush(): void {
    if (this._timer !== undefined) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = undefined;
      this.flush().catch(() => {
        // Failure already reported via onError; keep timer callback quiet.
      });
    }, this._debounceMs);
    const maybeUnref = this._timer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === 'function') maybeUnref.unref();
  }

  flush(): Promise<void> {
    if (this._timer !== undefined) {
      clearTimeout(this._timer);
      this._timer = undefined;
    }
    const lines = this._pending;
    this._pending = [];
    const run = this._flushChain.then(() => this._writeLines(lines));
    this._flushChain = run.catch(() => {});
    return run;
  }

  private async _writeLines(lines: readonly string[]): Promise<void> {
    if (lines.length === 0) return;
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      const fh = await open(this.filePath, 'a', 0o600);
      let closed = false;
      try {
        const data = Buffer.from(lines.join(''), 'utf8');
        let offset = 0;
        while (offset < data.byteLength) {
          const { bytesWritten } = await fh.write(
            data,
            offset,
            data.byteLength - offset,
            null,
          );
          if (bytesWritten <= 0) throw new Error('Failed to write WAL');
          offset += bytesWritten;
        }
        await fh.sync();
        await fh.close();
        closed = true;
      } finally {
        if (!closed) await fh.close().catch(() => {});
      }
    } catch (error) {
      this._onError?.(error);
      throw error;
    }
  }

  truncate(): Promise<void> {
    if (this._timer !== undefined) {
      clearTimeout(this._timer);
      this._timer = undefined;
    }
    this._pending = [];
    const run = this._flushChain.then(async () => {
      try {
        await rm(this.filePath, { force: true });
      } catch (error) {
        this._onError?.(error);
        throw error;
      }
    });
    this._flushChain = run.catch(() => {});
    return run;
  }

  async replayInto(store: DocStore): Promise<WalReplayResult> {
    await this.flush();
    return replayWalIntoStore(this.filePath, store);
  }

  async close(): Promise<void> {
    if (this._closed) {
      await this._flushChain;
      return;
    }
    this._closed = true;
    if (this._timer !== undefined) {
      clearTimeout(this._timer);
      this._timer = undefined;
    }
    await this.flush();
  }

  async dispose(): Promise<void> {
    await this.close();
  }
}

export async function readWalRecords(
  filePath: string,
): Promise<WalReadResult> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return { records: [], skippedCorruptLines: 0 };
    }
    throw error;
  }
  const records: WalRecord[] = [];
  let skippedCorruptLines = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isWalRecord(parsed)) {
        records.push(parsed);
      } else {
        skippedCorruptLines++;
      }
    } catch {
      skippedCorruptLines++;
    }
  }
  return { records, skippedCorruptLines };
}

export async function replayWalIntoStore(
  filePath: string,
  store: DocStore,
): Promise<WalReplayResult> {
  const { records, skippedCorruptLines } = await readWalRecords(filePath);
  let replayedCount = 0;
  for (const record of records) {
    if (record.type === 'dispatch') {
      store.dispatch({
        steps: record.forwardSteps,
        ...(record.viewEffects.length > 0
          ? { viewEffects: record.viewEffects }
          : {}),
        selectionBefore: record.selectionBefore,
        selectionAfter: record.selectionAfter,
        label: record.label,
        ...(record.origin !== undefined
          ? { origin: record.origin }
          : { origin: 'wal-replay' }),
        ...(record.groupKey !== undefined ? { groupKey: record.groupKey } : {}),
        ...(record.transaction?.addToHistory !== undefined
          ? { addToHistory: record.transaction.addToHistory }
          : {}),
      });
    } else if (record.type === 'undo') {
      if (store.history.undoCount > 0) {
        store.history.undo(1);
      } else {
        store.dispatch({
          steps: record.forwardSteps,
          ...(record.viewEffects.length > 0
            ? { viewEffects: record.viewEffects }
            : {}),
          selectionBefore: record.selectionBefore,
          selectionAfter: record.selectionAfter,
          label: record.label,
          ...(record.origin !== undefined
            ? { origin: record.origin }
            : { origin: 'wal-replay' }),
          ...(record.groupKey !== undefined
            ? { groupKey: record.groupKey }
            : {}),
          addToHistory: false,
        });
      }
    } else if (record.type === 'redo') {
      if (store.history.redoCount > 0) {
        store.history.redo(1);
      } else {
        store.dispatch({
          steps: record.forwardSteps,
          ...(record.viewEffects.length > 0
            ? { viewEffects: record.viewEffects }
            : {}),
          selectionBefore: record.selectionBefore,
          selectionAfter: record.selectionAfter,
          label: record.label,
          ...(record.origin !== undefined
            ? { origin: record.origin }
            : { origin: 'wal-replay' }),
          ...(record.groupKey !== undefined
            ? { groupKey: record.groupKey }
            : {}),
          addToHistory: false,
        });
      }
    }
    replayedCount++;
  }
  return { records, skippedCorruptLines, replayedCount };
}
