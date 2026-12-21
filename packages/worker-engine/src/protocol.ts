import {
  DirtyBitset,
  DocReader,
  DocStore,
  KeyInternTable,
  NONE_ID,
  Overlay,
  PagedSlotMap,
  TraitBit,
  clonePatchNode,
  cloneTriviaEntry,
  getTapeNodeCount,
  setTapeNodeCount,
  type NodeId,
  type PatchNode,
  type Step,
  type TriviaEntry,
} from '@typetree/core';
import { compactDocument } from './compactor.js';
import {
  defaultPrintDirtySubtree,
  patchDocumentBytes,
  type DirtySubtreePrinter,
} from './patcher.js';

export interface SerializedSlotPage {
  readonly pageIndex: number;
  readonly page: Uint32Array;
}

export type SerializedPatchEntry = [NodeId, PatchNode];

/** Incremental document mutation step forwarded to a mirrored document. */
export type DocStep = Step;

export interface SerializedDocSnapshot {
  readonly rev: number;
  readonly rootId: NodeId;
  readonly tapeBuffer: ArrayBuffer;
  readonly tapeByteOffset: number;
  readonly tapeLength: number;
  readonly tapeNodeCount: number;
  readonly sourceBytes: Uint8Array;
  readonly auxBytes?: Uint8Array;
  readonly keys: readonly string[];
  readonly idToSlotPages: ReadonlyArray<SerializedSlotPage>;
  readonly patches: ReadonlyArray<SerializedPatchEntry>;
  readonly dirtyWords: Uint32Array;
  readonly structureDirtyWords: Uint32Array;
  readonly baseTrivia?: ReadonlyArray<readonly [NodeId, TriviaEntry]>;
}

export interface MirrorSearchMatch {
  readonly nodeId: NodeId;
  readonly preview: string;
}

export interface MirrorSearchOptions {
  readonly caseSensitive?: boolean;
  readonly maxResults?: number;
}

export interface MirrorSearchResult {
  readonly matches: readonly MirrorSearchMatch[];
  readonly truncated: boolean;
}

export interface MirrorStepSyncResult {
  readonly rev: number;
  readonly synced: boolean;
}

export interface MirrorCompactionResult {
  readonly tape: Uint32Array;
  readonly idToSlot: PagedSlotMap;
  readonly rootId: NodeId;
  readonly liveCount: number;
  readonly baseRev: number;
}

function addTransferBuffer(
  transfer: Transferable[],
  seen: Set<ArrayBuffer>,
  buffer: ArrayBufferLike,
): void {
  if (!(buffer instanceof ArrayBuffer)) return;
  if (buffer.byteLength === 0) return;
  if (seen.has(buffer)) return;
  seen.add(buffer);
  transfer.push(buffer);
}

function copyToOwnedBuffer(view: Uint32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(view.length * 4);
  new Uint32Array(buffer).set(view);
  return buffer;
}

export function serializeDocSnapshot(
  reader: DocReader,
  cloneBuffers = false,
): { snapshot: SerializedDocSnapshot; transfer: Transferable[] } {
  const transfer: Transferable[] = [];
  const seenBuffers = new Set<ArrayBuffer>();

  const baseTape = reader.baseTape;
  const tapeLength = baseTape.length;
  const tapeNodeCount = getTapeNodeCount(baseTape);
  const baseBuffer = baseTape.buffer;

  let tapeBuffer: ArrayBuffer;
  let tapeByteOffset: number;
  if (cloneBuffers) {
    tapeBuffer = new ArrayBuffer(tapeLength * 4);
    new Uint32Array(tapeBuffer).set(baseTape);
    tapeByteOffset = 0;
  } else if (baseBuffer instanceof ArrayBuffer) {
    tapeBuffer = baseBuffer;
    tapeByteOffset = baseTape.byteOffset;
  } else {
    tapeBuffer = copyToOwnedBuffer(baseTape);
    tapeByteOffset = 0;
  }
  addTransferBuffer(transfer, seenBuffers, tapeBuffer);

  const source = reader.sourceBytes;
  let sourceBytes: Uint8Array;
  if (cloneBuffers) {
    sourceBytes = source.slice();
  } else {
    sourceBytes = source;
  }
  addTransferBuffer(transfer, seenBuffers, sourceBytes.buffer);

  const rawAuxBytes = reader.auxBytes;
  let auxBytes: Uint8Array | undefined;
  if (rawAuxBytes !== undefined && rawAuxBytes.byteLength > 0) {
    auxBytes = cloneBuffers ? rawAuxBytes.slice() : rawAuxBytes;
    addTransferBuffer(transfer, seenBuffers, auxBytes.buffer);
  }

  const dirtyWords = cloneBuffers
    ? new Uint32Array(reader.overlay.dirty.words)
    : reader.overlay.dirty.words;
  addTransferBuffer(transfer, seenBuffers, dirtyWords.buffer);

  const structureDirtyWords = cloneBuffers
    ? new Uint32Array(reader.overlay.structureDirty.words)
    : reader.overlay.structureDirty.words;
  addTransferBuffer(transfer, seenBuffers, structureDirtyWords.buffer);

  const rawPages =
    reader.idToSlot === null ? [] : reader.idToSlot.exportPages();
  const idToSlotPages: SerializedSlotPage[] = rawPages.map((entry) => {
    const page = cloneBuffers
      ? new Uint32Array(entry.page)
      : entry.page;
    addTransferBuffer(transfer, seenBuffers, page.buffer);
    return { pageIndex: entry.pageIndex, page };
  });

  const patches: SerializedPatchEntry[] = [];
  for (const [id, patch] of reader.overlay.patches) {
    patches.push([id, clonePatchNode(patch)]);
  }

  const baseTrivia: Array<readonly [NodeId, TriviaEntry]> = [];
  if (reader.baseTrivia !== undefined && reader.baseTrivia.size > 0) {
    for (const [id, trivia] of reader.baseTrivia) {
      baseTrivia.push([id, cloneTriviaEntry(trivia)]);
    }
  }

  const snapshot: SerializedDocSnapshot = {
    rev: reader.rev,
    rootId: reader.rootId,
    tapeBuffer,
    tapeByteOffset,
    tapeLength,
    tapeNodeCount,
    sourceBytes,
    ...(auxBytes !== undefined ? { auxBytes } : {}),
    keys: reader.keys.toArray(),
    idToSlotPages,
    patches,
    dirtyWords,
    structureDirtyWords,
    ...(baseTrivia.length > 0 ? { baseTrivia } : {}),
  };

  return { snapshot, transfer };
}

export function hydrateDocReader(snapshot: SerializedDocSnapshot): DocReader {
  const tape = new Uint32Array(
    snapshot.tapeBuffer,
    snapshot.tapeByteOffset,
    snapshot.tapeLength,
  );
  setTapeNodeCount(tape, snapshot.tapeNodeCount);

  const overlay = new Overlay();
  const mutableOverlay = overlay as unknown as {
    dirty: DirtyBitset;
    structureDirty: DirtyBitset;
  };
  mutableOverlay.dirty = DirtyBitset.fromWords(snapshot.dirtyWords);
  mutableOverlay.structureDirty = DirtyBitset.fromWords(
    snapshot.structureDirtyWords,
  );
  for (const [id, patch] of snapshot.patches) {
    overlay.setPatch(id, clonePatchNode(patch));
  }

  const keys = KeyInternTable.fromArray(snapshot.keys);
  const idToSlot =
    snapshot.idToSlotPages.length === 0
      ? null
      : PagedSlotMap.fromPages(snapshot.idToSlotPages);

  return new DocReader({
    tape,
    rootId: snapshot.rootId,
    sourceBytes: snapshot.sourceBytes,
    ...(snapshot.auxBytes !== undefined
      ? { auxBytes: snapshot.auxBytes }
      : {}),
    keys,
    overlay,
    idToSlot,
    rev: snapshot.rev,
    baseTrivia:
      snapshot.baseTrivia !== undefined
        ? new Map(snapshot.baseTrivia)
        : undefined,
  });
}

export type WorkerRequest =
  | {
      readonly id: number;
      readonly type: 'compact';
      readonly snapshot: SerializedDocSnapshot;
    }
  | {
      readonly id: number;
      readonly type: 'patchBytes';
      readonly snapshot: SerializedDocSnapshot;
    }
  | {
      readonly id: number;
      readonly type: 'mirrorInit';
      readonly docId: string;
      readonly snapshot: SerializedDocSnapshot;
    }
  | {
      readonly id: number;
      readonly type: 'mirrorSteps';
      readonly docId: string;
      readonly baseRev: number;
      readonly rev: number;
      readonly steps: readonly DocStep[];
    }
  | {
      readonly id: number;
      readonly type: 'mirrorDispose';
      readonly docId: string;
    }
  | {
      readonly id: number;
      readonly type: 'mirrorSearch';
      readonly docId: string;
      readonly query: string;
      readonly caseSensitive?: boolean;
      readonly maxResults?: number;
    }
  | {
      readonly id: number;
      readonly type: 'mirrorCompact';
      readonly docId: string;
    };

export type WorkerResponse =
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: 'compact';
      readonly baseRev?: number;
      readonly rootId: NodeId;
      readonly liveCount: number;
      readonly tape: Uint32Array;
      readonly idToSlotPages: ReadonlyArray<{
        readonly pageIndex: number;
        readonly page: Uint32Array;
      }>;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: 'patchBytes';
      readonly bytes: Uint8Array;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: 'mirrorInit';
      readonly rev: number;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: 'mirrorSteps';
      readonly rev: number;
      readonly synced: boolean;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: 'mirrorDispose';
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: 'mirrorSearch';
      readonly matches: readonly MirrorSearchMatch[];
      readonly truncated: boolean;
    }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: string;
    };

export interface WorkerRouterResult {
  readonly response: WorkerResponse;
  readonly transfer: Transferable[];
}

export interface WorkerRequestRouter {
  (request: WorkerRequest): WorkerRouterResult;
  handleRequest(request: WorkerRequest): WorkerRouterResult;
  dispose(): void;
  readonly mirrorCount: number;
}

interface MirrorRecord {
  readonly store: DocStore;
  rev: number;
}

function copyDirtyBitset(source: DirtyBitset, target: DirtyBitset): void {
  const words = source.words;
  for (let wordIndex = 0; wordIndex < words.length; wordIndex++) {
    let word = words[wordIndex]!;
    while (word !== 0) {
      const lowest = word & -word;
      const bit = 31 - Math.clz32(lowest);
      target.markDirty((wordIndex << 5) | bit);
      word &= word - 1;
    }
  }
}

function setStoreRev(store: DocStore, rev: number): void {
  (store as unknown as { _rev: number })._rev = rev;
  store.reader._setRev(rev);
}

function createMirrorRecord(snapshot: SerializedDocSnapshot): MirrorRecord {
  const hydrated = hydrateDocReader(snapshot);
  const store = new DocStore({
    tape: hydrated.baseTape,
    rootId: hydrated.rootId,
    sourceBytes: hydrated.sourceBytes,
    ...(hydrated.auxBytes !== undefined
      ? { auxBytes: hydrated.auxBytes }
      : {}),
    keys: hydrated.keys,
    ...(hydrated.idToSlot !== null ? { idToSlot: hydrated.idToSlot } : {}),
    ...(hydrated.baseTrivia !== undefined
      ? { initialTrivia: hydrated.baseTrivia }
      : {}),
  });

  const targetOverlay = store.reader.overlay;
  for (const [id, patch] of hydrated.overlay.patches) {
    targetOverlay.setPatch(id, clonePatchNode(patch));
  }
  copyDirtyBitset(hydrated.overlay.dirty, targetOverlay.dirty);
  copyDirtyBitset(
    hydrated.overlay.structureDirty,
    targetOverlay.structureDirty,
  );

  const baseNodeCount = getTapeNodeCount(hydrated.baseTape);
  let maxId = baseNodeCount - 1;
  if (hydrated.rootId !== NONE_ID && hydrated.rootId > maxId) {
    maxId = hydrated.rootId;
  }
  for (const id of hydrated.overlay.patches.keys()) {
    if (id > maxId) maxId = id;
  }
  (store as unknown as { _nextId: number })._nextId = Math.max(
    baseNodeCount,
    maxId + 1,
  );
  setStoreRev(store, hydrated.rev);
  return { store, rev: hydrated.rev };
}

function compactReaderResponse(
  id: number,
  reader: DocReader,
  baseRev: number | undefined,
): WorkerRouterResult {
  const result = compactDocument(reader);
  const tape = setTapeNodeCount(result.tape, result.liveCount);
  const idToSlotPages = result.idToSlot.exportPages().map((entry) => ({
    pageIndex: entry.pageIndex,
    page: entry.page,
  }));
  const transfer: Transferable[] = [];
  const seenBuffers = new Set<ArrayBuffer>();
  addTransferBuffer(transfer, seenBuffers, tape.buffer);
  for (const entry of idToSlotPages) {
    addTransferBuffer(transfer, seenBuffers, entry.page.buffer);
  }
  const response: WorkerResponse = {
    id,
    ok: true,
    type: 'compact',
    ...(baseRev !== undefined ? { baseRev } : {}),
    rootId: result.rootId,
    liveCount: result.liveCount,
    tape,
    idToSlotPages,
  };
  return { response, transfer };
}

function buildSearchPreview(
  text: string,
  matchIndex: number,
  queryLength: number,
): string {
  const maxChars = 120;
  if (text.length <= maxChars) return text;
  const context = Math.max(0, Math.floor((maxChars - queryLength) / 2));
  let start = Math.max(0, matchIndex - context);
  const end = Math.min(text.length, start + maxChars);
  if (end - start < maxChars) {
    start = Math.max(0, end - maxChars);
  }
  return text.slice(start, end);
}

function getMirrorRecord(
  mirrors: Map<string, MirrorRecord>,
  docId: string,
): MirrorRecord {
  const record = mirrors.get(docId);
  if (record === undefined) {
    throw new Error(`Unknown mirror document: ${docId}`);
  }
  return record;
}

function processWorkerRequest(
  request: WorkerRequest,
  mirrors: Map<string, MirrorRecord>,
  printer?: DirtySubtreePrinter,
): WorkerRouterResult {
  try {
    switch (request.type) {
      case 'compact': {
        const reader = hydrateDocReader(request.snapshot);
        return compactReaderResponse(request.id, reader, undefined);
      }

      case 'patchBytes': {
        const reader = hydrateDocReader(request.snapshot);
        const bytes = patchDocumentBytes(
          reader,
          printer ?? defaultPrintDirtySubtree,
        );
        const transfer: Transferable[] = [];
        const seenBuffers = new Set<ArrayBuffer>();
        addTransferBuffer(transfer, seenBuffers, bytes.buffer);
        const response: WorkerResponse = {
          id: request.id,
          ok: true,
          type: 'patchBytes',
          bytes,
        };
        return { response, transfer };
      }

      case 'mirrorInit': {
        const record = createMirrorRecord(request.snapshot);
        mirrors.set(request.docId, record);
        const response: WorkerResponse = {
          id: request.id,
          ok: true,
          type: 'mirrorInit',
          rev: record.rev,
        };
        return { response, transfer: [] };
      }

      case 'mirrorSteps': {
        const record = getMirrorRecord(mirrors, request.docId);
        if (record.rev !== request.baseRev) {
          const response: WorkerResponse = {
            id: request.id,
            ok: true,
            type: 'mirrorSteps',
            rev: record.rev,
            synced: false,
          };
          return { response, transfer: [] };
        }
        setStoreRev(record.store, request.baseRev);
        record.store.dispatch({
          label: 'mirrorSteps',
          steps: request.steps,
          addToHistory: false,
        });
        setStoreRev(record.store, request.rev);
        record.rev = request.rev;
        const response: WorkerResponse = {
          id: request.id,
          ok: true,
          type: 'mirrorSteps',
          rev: record.rev,
          synced: true,
        };
        return { response, transfer: [] };
      }

      case 'mirrorDispose': {
        mirrors.delete(request.docId);
        const response: WorkerResponse = {
          id: request.id,
          ok: true,
          type: 'mirrorDispose',
        };
        return { response, transfer: [] };
      }

      case 'mirrorSearch': {
        const record = getMirrorRecord(mirrors, request.docId);
        const reader = record.store.reader;
        const caseSensitive = request.caseSensitive === true;
        const rawLimit =
          request.maxResults === undefined ? 100 : request.maxResults;
        const limit = Number.isFinite(rawLimit)
          ? Math.max(0, Math.floor(rawLimit))
          : 100;
        const query = caseSensitive
          ? request.query
          : request.query.toLowerCase();
        const matches: MirrorSearchMatch[] = [];
        let truncated = false;
        const rootId = reader.rootId;
        if (rootId !== NONE_ID && reader.exists(rootId)) {
          const stack: NodeId[] = [rootId];
          while (stack.length > 0 && !truncated) {
            const nodeId = stack.pop()!;
            if (!reader.exists(nodeId)) continue;
            const traits = reader.traits(nodeId);
            if ((traits & TraitBit.Container) === 0) {
              const text = reader.rawText(nodeId);
              const haystack = caseSensitive ? text : text.toLowerCase();
              const matchIndex = haystack.indexOf(query);
              if (matchIndex >= 0) {
                if (matches.length >= limit) {
                  truncated = true;
                  break;
                }
                matches.push({
                  nodeId,
                  preview: buildSearchPreview(
                    text,
                    matchIndex,
                    request.query.length,
                  ),
                });
              }
            }
            const children: NodeId[] = [];
            for (const child of reader.childrenOf(nodeId)) {
              if (reader.exists(child)) children.push(child);
            }
            for (let i = children.length - 1; i >= 0; i--) {
              stack.push(children[i]!);
            }
          }
        }
        const response: WorkerResponse = {
          id: request.id,
          ok: true,
          type: 'mirrorSearch',
          matches,
          truncated,
        };
        return { response, transfer: [] };
      }

      case 'mirrorCompact': {
        const record = getMirrorRecord(mirrors, request.docId);
        return compactReaderResponse(
          request.id,
          record.store.reader,
          record.rev,
        );
      }

      default: {
        const exhaustive: never = request;
        throw new Error(
          `Unknown worker request: ${JSON.stringify(exhaustive)}`,
        );
      }
    }
  } catch (error) {
    const rawId = (request as { readonly id?: unknown } | null)?.id;
    const id = typeof rawId === 'number' ? rawId : 0;
    return {
      response: {
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      transfer: [],
    };
  }
}

export function createWorkerRequestRouter(
  printer?: DirtySubtreePrinter,
): WorkerRequestRouter {
  const mirrors = new Map<string, MirrorRecord>();
  const handleRequest = (request: WorkerRequest): WorkerRouterResult =>
    processWorkerRequest(request, mirrors, printer);
  const router = ((request: WorkerRequest) =>
    handleRequest(request)) as WorkerRequestRouter;
  (router as { handleRequest: typeof handleRequest }).handleRequest =
    handleRequest;
  (router as { dispose: () => void }).dispose = () => {
    mirrors.clear();
  };
  Object.defineProperty(router, 'mirrorCount', {
    get: () => mirrors.size,
    enumerable: true,
  });
  return router;
}

export function handleWorkerRequest(
  request: WorkerRequest,
  printer?: DirtySubtreePrinter,
): WorkerRouterResult {
  return processWorkerRequest(request, new Map(), printer);
}
