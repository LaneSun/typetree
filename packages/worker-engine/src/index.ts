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
  createWorkerRequestRouter,
  serializeDocSnapshot,
  type DocStep,
  type MirrorCompactionResult,
  type MirrorSearchOptions,
  type MirrorSearchResult,
  type MirrorStepSyncResult,
  type WorkerRequest,
  type WorkerRequestRouter,
  type WorkerResponse,
} from './protocol.js';

export * from './compactor.js';
export * from './patcher.js';
export * from './protocol.js';
export * from './background-compactor.js';
export * from './worker-main.js';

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
    }
  | {
      readonly kind: 'mirrorInit';
      readonly resolve: (rev: number) => void;
      readonly reject: (reason: unknown) => void;
    }
  | {
      readonly kind: 'mirrorSteps';
      readonly resolve: (result: MirrorStepSyncResult) => void;
      readonly reject: (reason: unknown) => void;
    }
  | {
      readonly kind: 'mirrorDispose';
      readonly resolve: () => void;
      readonly reject: (reason: unknown) => void;
    }
  | {
      readonly kind: 'mirrorSearch';
      readonly resolve: (result: MirrorSearchResult) => void;
      readonly reject: (reason: unknown) => void;
    }
  | {
      readonly kind: 'mirrorCompact';
      readonly resolve: (result: MirrorCompactionResult) => void;
      readonly reject: (reason: unknown) => void;
    };

function isWorkerLike(value: unknown): value is WorkerLike {
  if (typeof value !== 'object' || value === null) return false;
  return (
    typeof (value as { postMessage?: unknown }).postMessage === 'function'
  );
}

function isMirrorSearchMatchLike(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.nodeId === 'number' && typeof record.preview === 'string'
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
      !Array.isArray(record.idToSlotPages) ||
      (record.baseRev !== undefined && typeof record.baseRev !== 'number')
    ) {
      return null;
    }
    return value as WorkerResponse;
  }
  if (record.type === 'patchBytes') {
    if (!(record.bytes instanceof Uint8Array)) return null;
    return value as WorkerResponse;
  }
  if (record.type === 'mirrorInit') {
    if (typeof record.rev !== 'number') return null;
    return value as WorkerResponse;
  }
  if (record.type === 'mirrorSteps') {
    if (
      typeof record.rev !== 'number' ||
      typeof record.synced !== 'boolean'
    ) {
      return null;
    }
    return value as WorkerResponse;
  }
  if (record.type === 'mirrorDispose') {
    return value as WorkerResponse;
  }
  if (record.type === 'mirrorSearch') {
    if (
      !Array.isArray(record.matches) ||
      !record.matches.every(isMirrorSearchMatchLike) ||
      typeof record.truncated !== 'boolean'
    ) {
      return null;
    }
    return value as WorkerResponse;
  }
  return null;
}

function materializeCompaction(
  response: Extract<WorkerResponse, { ok: true; type: 'compact' }>,
): CompactionResult {
  const tape = response.tape;
  setTapeNodeCount(tape, response.liveCount);
  const idToSlot = PagedSlotMap.fromPages(response.idToSlotPages);
  return {
    tape,
    idToSlot,
    rootId: response.rootId,
    liveCount: response.liveCount,
  };
}

export class WorkerEngine {
  private _worker: WorkerLike | null;
  private _nextRequestId = 1;
  private readonly _pending = new Map<number, PendingRequest>();
  private _localRouter: WorkerRequestRouter | null = null;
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

  private _getLocalRouter(): WorkerRequestRouter {
    if (this._localRouter === null) {
      this._localRouter = createWorkerRequestRouter();
    }
    return this._localRouter;
  }

  private _handleLocalRequest(
    request: WorkerRequest,
  ): Extract<WorkerResponse, { ok: true }> {
    const { response } = this._getLocalRouter()(request);
    if (!response.ok) {
      throw new Error(response.error);
    }
    return response;
  }

  private _resolvePending(
    pending: PendingRequest,
    response: WorkerResponse,
  ): void {
    if (!response.ok) {
      pending.reject(new Error(response.error));
      return;
    }
    switch (pending.kind) {
      case 'compact': {
        if (response.type !== 'compact') {
          pending.reject(
            new Error(`Unexpected worker response type: ${response.type}`),
          );
          return;
        }
        pending.resolve(materializeCompaction(response));
        return;
      }
      case 'patchBytes': {
        if (response.type !== 'patchBytes') {
          pending.reject(
            new Error(`Unexpected worker response type: ${response.type}`),
          );
          return;
        }
        pending.resolve(response.bytes);
        return;
      }
      case 'mirrorInit': {
        if (response.type !== 'mirrorInit') {
          pending.reject(
            new Error(`Unexpected worker response type: ${response.type}`),
          );
          return;
        }
        pending.resolve(response.rev);
        return;
      }
      case 'mirrorSteps': {
        if (response.type !== 'mirrorSteps') {
          pending.reject(
            new Error(`Unexpected worker response type: ${response.type}`),
          );
          return;
        }
        pending.resolve({ rev: response.rev, synced: response.synced });
        return;
      }
      case 'mirrorDispose': {
        if (response.type !== 'mirrorDispose') {
          pending.reject(
            new Error(`Unexpected worker response type: ${response.type}`),
          );
          return;
        }
        pending.resolve();
        return;
      }
      case 'mirrorSearch': {
        if (response.type !== 'mirrorSearch') {
          pending.reject(
            new Error(`Unexpected worker response type: ${response.type}`),
          );
          return;
        }
        pending.resolve({
          matches: response.matches,
          truncated: response.truncated,
        });
        return;
      }
      case 'mirrorCompact': {
        if (response.type !== 'compact' || typeof response.baseRev !== 'number') {
          pending.reject(
            new Error(`Unexpected worker response type: ${response.type}`),
          );
          return;
        }
        pending.resolve({
          ...materializeCompaction(response),
          baseRev: response.baseRev,
        });
        return;
      }
    }
  }

  private readonly _onMessage = (event: WorkerMessageEvent): void => {
    const response = parseWorkerResponse(event.data);
    if (response === null) return;
    const pending = this._pending.get(response.id);
    if (pending === undefined) return;
    this._pending.delete(response.id);
    this._resolvePending(pending, response);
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

  async initMirror(docId: string, reader: DocReader): Promise<number> {
    this._assertNotDisposed();
    const id = this._nextRequestId++;
    const { snapshot, transfer } = serializeDocSnapshot(reader, true);
    const request: WorkerRequest = {
      id,
      type: 'mirrorInit',
      docId,
      snapshot,
    };
    const worker = this._worker;
    if (worker === null) {
      const response = this._handleLocalRequest(request);
      if (response.type !== 'mirrorInit') {
        throw new Error(`Unexpected worker response type: ${response.type}`);
      }
      return response.rev;
    }
    return new Promise<number>((resolve, reject) => {
      this._pending.set(id, { kind: 'mirrorInit', resolve, reject });
      try {
        worker.postMessage(request, transfer);
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  async applyMirrorSteps(
    docId: string,
    baseRev: number,
    rev: number,
    steps: readonly DocStep[],
  ): Promise<MirrorStepSyncResult> {
    this._assertNotDisposed();
    const id = this._nextRequestId++;
    const request: WorkerRequest = {
      id,
      type: 'mirrorSteps',
      docId,
      baseRev,
      rev,
      steps,
    };
    const worker = this._worker;
    if (worker === null) {
      const response = this._handleLocalRequest(request);
      if (response.type !== 'mirrorSteps') {
        throw new Error(`Unexpected worker response type: ${response.type}`);
      }
      return { rev: response.rev, synced: response.synced };
    }
    return new Promise<MirrorStepSyncResult>((resolve, reject) => {
      this._pending.set(id, { kind: 'mirrorSteps', resolve, reject });
      try {
        worker.postMessage(request);
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  async disposeMirror(docId: string): Promise<void> {
    this._assertNotDisposed();
    const id = this._nextRequestId++;
    const request: WorkerRequest = {
      id,
      type: 'mirrorDispose',
      docId,
    };
    const worker = this._worker;
    if (worker === null) {
      this._handleLocalRequest(request);
      return;
    }
    return new Promise<void>((resolve, reject) => {
      this._pending.set(id, {
        kind: 'mirrorDispose',
        resolve: () => resolve(),
        reject,
      });
      try {
        worker.postMessage(request);
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  async searchMirror(
    docId: string,
    query: string,
    options?: MirrorSearchOptions,
  ): Promise<MirrorSearchResult> {
    this._assertNotDisposed();
    const id = this._nextRequestId++;
    const request: WorkerRequest = {
      id,
      type: 'mirrorSearch',
      docId,
      query,
      ...(options?.caseSensitive !== undefined
        ? { caseSensitive: options.caseSensitive }
        : {}),
      ...(options?.maxResults !== undefined
        ? { maxResults: options.maxResults }
        : {}),
    };
    const worker = this._worker;
    if (worker === null) {
      const response = this._handleLocalRequest(request);
      if (response.type !== 'mirrorSearch') {
        throw new Error(`Unexpected worker response type: ${response.type}`);
      }
      return { matches: response.matches, truncated: response.truncated };
    }
    return new Promise<MirrorSearchResult>((resolve, reject) => {
      this._pending.set(id, { kind: 'mirrorSearch', resolve, reject });
      try {
        worker.postMessage(request);
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  async compactMirror(docId: string): Promise<MirrorCompactionResult> {
    this._assertNotDisposed();
    const id = this._nextRequestId++;
    const request: WorkerRequest = {
      id,
      type: 'mirrorCompact',
      docId,
    };
    const worker = this._worker;
    if (worker === null) {
      const response = this._handleLocalRequest(request);
      if (response.type !== 'compact' || typeof response.baseRev !== 'number') {
        throw new Error(`Unexpected worker response type: ${response.type}`);
      }
      return {
        ...materializeCompaction(response),
        baseRev: response.baseRev,
      };
    }
    return new Promise<MirrorCompactionResult>((resolve, reject) => {
      this._pending.set(id, { kind: 'mirrorCompact', resolve, reject });
      try {
        worker.postMessage(request);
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
    if (this._localRouter !== null) {
      this._localRouter.dispose();
      this._localRouter = null;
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
