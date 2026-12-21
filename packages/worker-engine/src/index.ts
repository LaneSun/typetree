import { DISPOSE_SYMBOL } from '@typetree/kernel';
import {
  PagedSlotMap,
  setTapeNodeCount,
  type DocReader,
} from '@typetree/core';
import {
  compactDocument,
  type CompactionResult,
} from './compactor.js';
import {
  patchDocumentBytes,
  type DirtySubtreePrinter,
  type PatchDocumentOptions,
} from './patcher.js';
import {
  serializeDocSnapshot,
  type WorkerRequest,
  type WorkerResponse,
} from './protocol.js';

export * from './compactor.js';
export * from './patcher.js';
export * from './protocol.js';

export interface WorkerMessageEvent {
  readonly data: unknown;
}

export type WorkerMessageListener = (event: WorkerMessageEvent) => void;

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: WorkerMessageListener): void;
  removeEventListener(type: 'message', listener: WorkerMessageListener): void;
  terminate?(): void;
}

export interface WorkerEngineOptions {
  readonly worker?: WorkerLike;
}

type PendingRequest =
  | {
      readonly kind: 'compact';
      readonly resolve: (result: CompactionResult) => void;
      readonly reject: (reason: unknown) => void;
    }
  | {
      readonly kind: 'patchBytes';
      readonly resolve: (bytes: Uint8Array) => void;
      readonly reject: (reason: unknown) => void;
    };

function isWorkerLike(value: unknown): value is WorkerLike {
  if (typeof value !== 'object' || value === null) return false;
  return (
    typeof (value as { postMessage?: unknown }).postMessage === 'function'
  );
}

function parseWorkerResponse(value: unknown): WorkerResponse | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'number' || typeof record.ok !== 'boolean') {
    return null;
  }
  if (!record.ok) {
    if (typeof record.error !== 'string') return null;
    return { id: record.id, ok: false, error: record.error };
  }
  if (record.type === 'compact') {
    if (
      typeof record.rootId !== 'number' ||
      typeof record.liveCount !== 'number' ||
      !(record.tape instanceof Uint32Array) ||
      !Array.isArray(record.idToSlotPages)
    ) {
      return null;
    }
    return value as WorkerResponse;
  }
  if (record.type === 'patchBytes') {
    if (!(record.bytes instanceof Uint8Array)) return null;
    return value as WorkerResponse;
  }
  return null;
}

export class WorkerEngine {
  private _worker: WorkerLike | null;
  private _nextRequestId = 1;
  private readonly _pending = new Map<number, PendingRequest>();
  private _disposed = false;

  constructor(workerOrOptions?: WorkerLike | WorkerEngineOptions) {
    if (isWorkerLike(workerOrOptions)) {
      this._worker = workerOrOptions;
    } else {
      this._worker = workerOrOptions?.worker ?? null;
    }
    if (this._worker !== null) {
      this._worker.addEventListener('message', this._onMessage);
    }
  }

  private _assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error('WorkerEngine has been disposed');
    }
  }

  private readonly _onMessage = (event: WorkerMessageEvent): void => {
    const response = parseWorkerResponse(event.data);
    if (response === null) return;
    const pending = this._pending.get(response.id);
    if (pending === undefined) return;
    this._pending.delete(response.id);

    if (!response.ok) {
      pending.reject(new Error(response.error));
      return;
    }

    if (pending.kind === 'compact') {
      if (response.type !== 'compact') {
        pending.reject(
          new Error(`Unexpected worker response type: ${response.type}`),
        );
        return;
      }
      const tape = response.tape;
      setTapeNodeCount(tape, response.liveCount);
      const idToSlot = PagedSlotMap.fromPages(response.idToSlotPages);
      pending.resolve({
        tape,
        idToSlot,
        rootId: response.rootId,
        liveCount: response.liveCount,
      });
      return;
    }

    if (response.type !== 'patchBytes') {
      pending.reject(
        new Error(`Unexpected worker response type: ${response.type}`),
      );
      return;
    }
    pending.resolve(response.bytes);
  };

  compactSync(reader: DocReader): CompactionResult {
    this._assertNotDisposed();
    return compactDocument(reader);
  }

  async compact(reader: DocReader): Promise<CompactionResult> {
    this._assertNotDisposed();
    const worker = this._worker;
    if (worker === null) {
      return compactDocument(reader);
    }

    const id = this._nextRequestId++;
    const { snapshot, transfer } = serializeDocSnapshot(reader, true);
    const request: WorkerRequest = { id, type: 'compact', snapshot };

    return new Promise<CompactionResult>((resolve, reject) => {
      this._pending.set(id, { kind: 'compact', resolve, reject });
      try {
        worker.postMessage(request, transfer);
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  patchBytesSync(
    reader: DocReader,
    printerOrOptions?: DirtySubtreePrinter | PatchDocumentOptions,
  ): Uint8Array {
    this._assertNotDisposed();
    return patchDocumentBytes(reader, printerOrOptions);
  }

  async patchBytes(
    reader: DocReader,
    printerOrOptions?: DirtySubtreePrinter | PatchDocumentOptions,
  ): Promise<Uint8Array> {
    this._assertNotDisposed();
    const worker = this._worker;
    if (worker === null || printerOrOptions !== undefined) {
      return patchDocumentBytes(reader, printerOrOptions);
    }

    const id = this._nextRequestId++;
    const { snapshot, transfer } = serializeDocSnapshot(reader, true);
    const request: WorkerRequest = { id, type: 'patchBytes', snapshot };

    return new Promise<Uint8Array>((resolve, reject) => {
      this._pending.set(id, { kind: 'patchBytes', resolve, reject });
      try {
        worker.postMessage(request, transfer);
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    const worker = this._worker;
    this._worker = null;
    if (worker !== null) {
      worker.removeEventListener('message', this._onMessage);
      worker.terminate?.();
    }

    const pending = Array.from(this._pending.values());
    this._pending.clear();
    for (const request of pending) {
      request.reject(new Error('WorkerEngine has been disposed'));
    }
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }
}
