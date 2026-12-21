import {
  DirtyBitset,
  DocReader,
  KeyInternTable,
  Overlay,
  PagedSlotMap,
  clonePatchNode,
  cloneTriviaEntry,
  getTapeNodeCount,
  setTapeNodeCount,
  type NodeId,
  type PatchNode,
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

export interface SerializedDocSnapshot {
  readonly rev: number;
  readonly rootId: NodeId;
  readonly tapeBuffer: ArrayBuffer;
  readonly tapeByteOffset: number;
  readonly tapeLength: number;
  readonly tapeNodeCount: number;
  readonly sourceBytes: Uint8Array;
  readonly keys: readonly string[];
  readonly idToSlotPages: ReadonlyArray<SerializedSlotPage>;
  readonly patches: ReadonlyArray<SerializedPatchEntry>;
  readonly dirtyWords: Uint32Array;
  readonly structureDirtyWords: Uint32Array;
  readonly baseTrivia?: ReadonlyArray<readonly [NodeId, TriviaEntry]>;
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
    };

export type WorkerResponse =
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: 'compact';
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
      readonly ok: false;
      readonly error: string;
    };

export function handleWorkerRequest(
  request: WorkerRequest,
  printer?: DirtySubtreePrinter,
): { response: WorkerResponse; transfer: Transferable[] } {
  try {
    const reader = hydrateDocReader(request.snapshot);
    const transfer: Transferable[] = [];
    const seenBuffers = new Set<ArrayBuffer>();

    if (request.type === 'compact') {
      const result = compactDocument(reader);
      const tape = setTapeNodeCount(result.tape, result.liveCount);
      const idToSlotPages = result.idToSlot.exportPages().map((entry) => ({
        pageIndex: entry.pageIndex,
        page: entry.page,
      }));
      addTransferBuffer(transfer, seenBuffers, tape.buffer);
      for (const entry of idToSlotPages) {
        addTransferBuffer(transfer, seenBuffers, entry.page.buffer);
      }
      const response: WorkerResponse = {
        id: request.id,
        ok: true,
        type: 'compact',
        rootId: result.rootId,
        liveCount: result.liveCount,
        tape,
        idToSlotPages,
      };
      return { response, transfer };
    }

    if (request.type === 'patchBytes') {
      const bytes = patchDocumentBytes(
        reader,
        printer ?? defaultPrintDirtySubtree,
      );
      addTransferBuffer(transfer, seenBuffers, bytes.buffer);
      const response: WorkerResponse = {
        id: request.id,
        ok: true,
        type: 'patchBytes',
        bytes,
      };
      return { response, transfer };
    }

    const exhaustive: never = request;
    throw new Error(`Unknown worker request: ${JSON.stringify(exhaustive)}`);
  } catch (error) {
    return {
      response: {
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      transfer: [],
    };
  }
}
