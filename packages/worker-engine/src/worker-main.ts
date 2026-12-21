import {
  createWorkerRequestRouter,
  type WorkerRequest,
} from './protocol.js';
import type { DirtySubtreePrinter } from './patcher.js';

export interface WorkerMessageEventLike {
  readonly data: unknown;
}

export interface WorkerScopeLike {
  addEventListener(
    type: 'message',
    listener: (event: WorkerMessageEventLike) => void,
  ): void;
  removeEventListener?(
    type: 'message',
    listener: (event: WorkerMessageEventLike) => void,
  ): void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

function isWorkerRequestLike(value: unknown): value is WorkerRequest {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === 'number' && typeof record.type === 'string';
}

/**
 * Attaches the worker-engine request router to a Web Worker-like message
 * scope. Returns a disposer that removes the listener and releases all
 * mirrored documents.
 */
export function attachWorkerMessageHandler(
  scope: WorkerScopeLike,
  printer?: DirtySubtreePrinter,
): () => void {
  const router = createWorkerRequestRouter(printer);
  const listener = (event: WorkerMessageEventLike): void => {
    if (!isWorkerRequestLike(event.data)) return;
    const { response, transfer } = router(event.data);
    if (transfer.length > 0) {
      scope.postMessage(response, transfer);
    } else {
      scope.postMessage(response);
    }
  };
  scope.addEventListener('message', listener);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    scope.removeEventListener?.('message', listener);
    router.dispose();
  };
}

const workerGlobal = typeof self !== 'undefined' ? self : undefined;
if (
  workerGlobal !== undefined &&
  typeof (workerGlobal as { postMessage?: unknown }).postMessage ===
    'function' &&
  typeof (globalThis as { window?: unknown }).window === 'undefined'
) {
  attachWorkerMessageHandler(workerGlobal as unknown as WorkerScopeLike);
}
