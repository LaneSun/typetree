import { KeyInternTable } from './intern.js';
import {
  FLAG_DIRTY as _FLAG_DIRTY,
  FLAG_AUX_RAW as _FLAG_AUX_RAW,
  FLAG_HAS_ERROR as _FLAG_HAS_ERROR,
  FLAG_IS_KEY as _FLAG_IS_KEY,
  FLAG_TOMBSTONE as _FLAG_TOMBSTONE,
  LARGE_CONTAINER_THRESHOLD as _LARGE_CONTAINER_THRESHOLD,
  META_FLAGS_MASK as _META_FLAGS_MASK,
  NODE_KIND_TRAITS as _NODE_KIND_TRAITS,
  NODE_STRIDE,
  NONE_ID as _NONE_ID,
  NodeKind,
  TraitBit as _TraitBit,
  W_AUX_IDX as _W_AUX_IDX,
  W_CHILD_COUNT as _W_CHILD_COUNT,
  W_FIRST_CHILD as _W_FIRST_CHILD,
  W_META as _W_META,
  W_NEXT_SIBLING as _W_NEXT_SIBLING,
  W_PARENT as _W_PARENT,
  W_SPAN_END as _W_SPAN_END,
  W_SPAN_START as _W_SPAN_START,
  getTapeNodeCount,
  type NodeId,
  type ScalarSubKind,
} from './tape.js';

// Hoist imported constants into module-local bindings. Dev/SSR module
// transforms can turn imported live bindings into namespace lookups on every
// access, which is costly in DocReader's hot traversal methods.
const FLAG_DIRTY = _FLAG_DIRTY;
const FLAG_AUX_RAW = _FLAG_AUX_RAW;
const FLAG_HAS_ERROR = _FLAG_HAS_ERROR;
const FLAG_IS_KEY = _FLAG_IS_KEY;
const FLAG_TOMBSTONE = _FLAG_TOMBSTONE;
const LARGE_CONTAINER_THRESHOLD = _LARGE_CONTAINER_THRESHOLD;
const META_FLAGS_MASK = _META_FLAGS_MASK;
const NODE_KIND_TRAITS = _NODE_KIND_TRAITS;
const NONE_ID = _NONE_ID;
const NK = NodeKind;
const TraitBit = _TraitBit;
const W_AUX_IDX = _W_AUX_IDX;
const W_CHILD_COUNT = _W_CHILD_COUNT;
const W_FIRST_CHILD = _W_FIRST_CHILD;
const W_META = _W_META;
const W_NEXT_SIBLING = _W_NEXT_SIBLING;
const W_PARENT = _W_PARENT;
const W_SPAN_END = _W_SPAN_END;
const W_SPAN_START = _W_SPAN_START;
import {
  normalizeTriviaEntry,
  Overlay,
  PagedSlotMap,
  type PatchNode,
  type TriviaEntry,
} from './overlay.js';

const TEXT_CACHE_MAX = 16384;
const TEXT_CACHE_MAX_CHARS = 4 * 1024 * 1024;
const TEXT_CACHE_MAX_ENTRY_CHARS = 65536;
const sharedTextDecoder = new TextDecoder('utf-8');

export interface DocReaderOptions {
  tape?: Uint32Array;
  rootId?: NodeId;
  sourceBytes?: Uint8Array;
  auxBytes?: Uint8Array;
  keys?: KeyInternTable;
  overlay?: Overlay;
  idToSlot?: PagedSlotMap | null;
  rev?: number;
  baseTrivia?: ReadonlyMap<NodeId, TriviaEntry>;
}

export class DocReader {
  private _rev: number;
  private readonly _rootId: NodeId;
  private _sourceBytes: Uint8Array;
  private _auxBytes: Uint8Array | undefined;
  private readonly _keys: KeyInternTable;
  private _baseTape: Uint32Array;
  private _baseNodeCount: number;
  private _idToSlot: PagedSlotMap | null;
  private readonly _overlay: Overlay;
  private readonly _baseTrivia: ReadonlyMap<NodeId, TriviaEntry> | undefined;
  private readonly _textCache = new Map<NodeId, string>();
  private _textCacheChars = 0;

  constructor(options?: DocReaderOptions);
  constructor(
    tape: Uint32Array,
    rootId?: NodeId,
    sourceBytes?: Uint8Array,
    keys?: KeyInternTable,
    overlay?: Overlay,
    idToSlot?: PagedSlotMap | null,
    rev?: number,
    baseTrivia?: ReadonlyMap<NodeId, TriviaEntry>,
    auxBytes?: Uint8Array,
  );
  constructor(
    tapeOrOptions: Uint32Array | DocReaderOptions = {},
    rootId?: NodeId,
    sourceBytes?: Uint8Array,
    keys?: KeyInternTable,
    overlay?: Overlay,
    idToSlot?: PagedSlotMap | null,
    rev?: number,
    baseTrivia?: ReadonlyMap<NodeId, TriviaEntry>,
    auxBytes?: Uint8Array,
  ) {
    if (tapeOrOptions instanceof Uint32Array) {
      this._baseTape = tapeOrOptions;
      this._rootId = rootId ?? (getTapeNodeCount(tapeOrOptions) > 0 ? 0 : NONE_ID);
      this._sourceBytes = sourceBytes ?? new Uint8Array(0);
      this._auxBytes = auxBytes;
      this._keys = keys ?? new KeyInternTable();
      this._overlay = overlay ?? new Overlay();
      this._idToSlot = idToSlot ?? null;
      this._rev = rev ?? 0;
      this._baseTrivia = baseTrivia;
    } else {
      const options = tapeOrOptions;
      this._baseTape = options.tape ?? new Uint32Array(0);
      this._rootId =
        options.rootId ?? (getTapeNodeCount(this._baseTape) > 0 ? 0 : NONE_ID);
      this._sourceBytes = options.sourceBytes ?? new Uint8Array(0);
      this._auxBytes = options.auxBytes;
      this._keys = options.keys ?? new KeyInternTable();
      this._overlay = options.overlay ?? new Overlay();
      this._idToSlot = options.idToSlot ?? null;
      this._rev = options.rev ?? 0;
      this._baseTrivia = options.baseTrivia;
    }
    this._baseNodeCount = getTapeNodeCount(this._baseTape);
  }

  get rev(): number {
    return this._rev;
  }

  get rootId(): NodeId {
    return this._rootId;
  }

  get sourceBytes(): Uint8Array {
    return this._sourceBytes;
  }

  get auxBytes(): Uint8Array | undefined {
    return this._auxBytes;
  }

  get keys(): KeyInternTable {
    return this._keys;
  }

  get baseTape(): Uint32Array {
    return this._baseTape;
  }

  get idToSlot(): PagedSlotMap | null {
    return this._idToSlot;
  }

  get overlay(): Overlay {
    return this._overlay;
  }

  get baseTrivia(): ReadonlyMap<NodeId, TriviaEntry> | undefined {
    return this._baseTrivia;
  }

  get hasAnyTrivia(): boolean {
    return (
      (this._baseTrivia?.size ?? 0) > 0 ||
      this._overlay.triviaPatchCount > 0
    );
  }

  /** @internal */
  _setRev(rev: number): void {
    this._rev = rev;
  }

  /** @internal */
  _replaceBase(
    tape: Uint32Array,
    idToSlot: PagedSlotMap | null,
    newSourceBytes?: Uint8Array,
    newAuxBytes?: Uint8Array,
  ): void {
    this._baseTape = tape;
    this._baseNodeCount = getTapeNodeCount(tape);
    this._idToSlot = idToSlot;
    if (newSourceBytes !== undefined) this._sourceBytes = newSourceBytes;
    if (newAuxBytes !== undefined) this._auxBytes = newAuxBytes;
    this.clearTextCache();
  }

  private _patch(id: NodeId): PatchNode | undefined {
    if (!this._overlay.patchedBits.isDirty(id)) return undefined;
    return this._overlay.patches.get(id);
  }

  private _baseSlot(id: NodeId): number {
    if (id === NONE_ID || id < 0) return NONE_ID;
    if (this._idToSlot === null) {
      return id < this._baseNodeCount ? id : NONE_ID;
    }
    const slot = this._idToSlot.get(id);
    return slot === NONE_ID ? NONE_ID : slot;
  }

  private _baseMeta(id: NodeId): number {
    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return 0;
    return this._baseTape[(slot << 3) + W_META]!;
  }

  exists(id: NodeId): boolean {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return false;
      const meta = this._baseTape[(id << 3) + W_META]!;
      return (meta & 0x0f) !== 0 && (meta & FLAG_TOMBSTONE) === 0;
    }

    if (id < 0 || id === NONE_ID) return false;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return false;
      if (patch.kind !== undefined || patch.flags !== undefined) {
        const baseMeta =
          patch.kind !== undefined && patch.flags !== undefined
            ? 0
            : this._baseMeta(id);
        const kind = patch.kind !== undefined ? patch.kind : (baseMeta & 0x0f);
        const flags =
          patch.flags !== undefined
            ? patch.flags & META_FLAGS_MASK
            : baseMeta & META_FLAGS_MASK;
        return kind !== 0 && (flags & FLAG_TOMBSTONE) === 0;
      }
    }
    const meta = this._baseMeta(id);
    if (meta === 0 && this._baseSlot(id) === NONE_ID) return false;
    return (meta & 0x0f) !== 0 && (meta & FLAG_TOMBSTONE) === 0;
  }

  kind(id: NodeId): NodeKind {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return NK.None;
      const meta = this._baseTape[(id << 3) + W_META]!;
      if ((meta & FLAG_TOMBSTONE) !== 0) return NK.None;
      return (meta & 0x0f) as NodeKind;
    }
    return this._kindSlow(id);
  }

  private _kindSlow(id: NodeId): NodeKind {
    if (id < 0 || id === NONE_ID) return NK.None;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return NK.None;
      const baseMeta =
        patch.kind !== undefined && patch.flags !== undefined
          ? 0
          : this._baseMeta(id);
      const flags =
        patch.flags !== undefined ? patch.flags & META_FLAGS_MASK : baseMeta & META_FLAGS_MASK;
      if ((flags & FLAG_TOMBSTONE) !== 0) return NK.None;
      if (patch.kind !== undefined) return patch.kind;
      return (baseMeta & 0x0f) as NodeKind;
    }
    const meta = this._baseMeta(id);
    if ((meta & FLAG_TOMBSTONE) !== 0) return NK.None;
    return (meta & 0x0f) as NodeKind;
  }

  subKind(id: NodeId): number {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return 0;
      return (this._baseTape[(id << 3) + W_META]! >>> 4) & 0x0f;
    }
    if (id < 0 || id === NONE_ID) return 0;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return 0;
      if (patch.subKind !== undefined) return patch.subKind;
    }
    return (this._baseMeta(id) >>> 4) & 0x0f;
  }

  flags(id: NodeId): number {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return 0;
      return this._baseTape[(id << 3) + W_META]! & META_FLAGS_MASK;
    }
    if (id < 0 || id === NONE_ID) return 0;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return 0;
      if (patch.flags !== undefined) return patch.flags & META_FLAGS_MASK;
    }
    return this._baseMeta(id) & META_FLAGS_MASK;
  }

  traits(id: NodeId): number {
    const k = this.kind(id);
    if (k === NK.None) return 0;
    const f = this.flags(id);
    return (
      (NODE_KIND_TRAITS[k] ?? 0) |
      ((f & FLAG_IS_KEY) !== 0 ? TraitBit.Key : 0) |
      ((f & FLAG_HAS_ERROR) !== 0 ? TraitBit.Error : 0)
    );
  }

  typeExt(id: NodeId): number {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return 0;
      return this._baseTape[(id << 3) + W_META]! >>> 16;
    }
    if (id < 0 || id === NONE_ID) return 0;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return 0;
      if (patch.typeExt !== undefined) return patch.typeExt;
    }
    return this._baseMeta(id) >>> 16;
  }

  parent(id: NodeId): NodeId {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return NONE_ID;
      return this._baseTape[(id << 3) + W_PARENT]!;
    }
    if (id < 0 || id === NONE_ID) return NONE_ID;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return NONE_ID;
      if (patch.parent !== undefined) return patch.parent;
    }
    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return NONE_ID;
    return this._baseTape[(slot << 3) + W_PARENT]!;
  }

  firstChild(id: NodeId): NodeId {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return NONE_ID;
      return this._baseTape[(id << 3) + W_FIRST_CHILD]!;
    }
    return this._firstChildSlow(id);
  }

  private _firstChildSlow(id: NodeId): NodeId {
    if (id < 0 || id === NONE_ID) return NONE_ID;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return NONE_ID;
      if (patch.children !== undefined) {
        patch._cursor = 0;
        return patch.children.length > 0 ? patch.children[0]! : NONE_ID;
      }
    }
    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return NONE_ID;
    return this._baseTape[(slot << 3) + W_FIRST_CHILD]!;
  }

  childCount(id: NodeId): number {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return 0;
      return this._baseTape[(id << 3) + W_CHILD_COUNT]!;
    }
    if (id < 0 || id === NONE_ID) return 0;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return 0;
      if (patch.children !== undefined) return patch.children.length;
    }
    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return 0;
    return this._baseTape[(slot << 3) + W_CHILD_COUNT]!;
  }

  nextSibling(id: NodeId): NodeId {
    if (id < 0 || id === NONE_ID) return NONE_ID;
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount) return NONE_ID;
      return this._baseTape[(id << 3) + W_NEXT_SIBLING]!;
    }
    return this._nextSiblingSlow(id);
  }

  private _nextSiblingSlow(id: NodeId): NodeId {
    const parentId = this.parent(id);
    if (parentId === NONE_ID) return NONE_ID;

    if (this._overlay.childrenPatchedBits.isDirty(parentId)) {
      const parentPatch = this._patch(parentId);
      const children = parentPatch?.children;
      if (children !== undefined && parentPatch !== undefined) {
        const len = children.length;
        const cursor = parentPatch._cursor ?? 0;
        if (cursor >= 0 && cursor < len && children[cursor] === id) {
          parentPatch._cursor = cursor + 1;
          return cursor + 1 < len ? children[cursor + 1]! : NONE_ID;
        }
        if (len > LARGE_CONTAINER_THRESHOLD) {
          let indexMap = parentPatch._indexMap;
          if (indexMap === undefined || indexMap.size !== len) {
            indexMap = new Map<NodeId, number>();
            for (let i = 0; i < len; i++) indexMap.set(children[i]!, i);
            parentPatch._indexMap = indexMap;
          }
          const found = indexMap.get(id);
          if (found === undefined) return NONE_ID;
          parentPatch._cursor = found + 1;
          return found + 1 < len ? children[found + 1]! : NONE_ID;
        }
        const found = children.indexOf(id);
        if (found < 0) return NONE_ID;
        parentPatch._cursor = found + 1;
        return found + 1 < len ? children[found + 1]! : NONE_ID;
      }
    }

    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return NONE_ID;
    return this._baseTape[(slot << 3) + W_NEXT_SIBLING]!;
  }

  childAt(id: NodeId, idx: number): NodeId {
    if (id < 0 || id === NONE_ID || idx < 0) return NONE_ID;
    const patch = this._patch(id);
    if (patch !== undefined && patch.children !== undefined) {
      return idx < patch.children.length ? patch.children[idx]! : NONE_ID;
    }
    const count = this.childCount(id);
    if (idx >= count) return NONE_ID;
    if (
      count > LARGE_CONTAINER_THRESHOLD &&
      (this.flags(id) & FLAG_IS_KEY) === 0
    ) {
      const slot = this._baseSlot(id);
      if (slot !== NONE_ID) {
        const auxIdx = this._baseTape[(slot << 3) + W_AUX_IDX]!;
        if (auxIdx !== NONE_ID) return this._baseTape[auxIdx + idx]!;
      }
    }
    let current = this.firstChild(id);
    for (let i = 0; i < idx && current !== NONE_ID; i++) {
      current = this.nextSibling(current);
    }
    return current;
  }

  *childrenOf(id: NodeId): IterableIterator<NodeId> {
    let current = this.firstChild(id);
    while (current !== NONE_ID) {
      yield current;
      current = this.nextSibling(current);
    }
  }

  spanStart(id: NodeId): number {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return 0;
      return this._baseTape[(id << 3) + W_SPAN_START]!;
    }
    if (id < 0 || id === NONE_ID) return 0;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return 0;
      if (patch.spanStart !== undefined) return patch.spanStart;
    }
    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return 0;
    return this._baseTape[(slot << 3) + W_SPAN_START]!;
  }

  spanEnd(id: NodeId): number {
    if (this._overlay.patches.size === 0 && this._idToSlot === null) {
      if (id >= this._baseNodeCount || id < 0) return 0;
      return this._baseTape[(id << 3) + W_SPAN_END]!;
    }
    if (id < 0 || id === NONE_ID) return 0;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return 0;
      if (patch.spanEnd !== undefined) return patch.spanEnd;
    }
    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return 0;
    return this._baseTape[(slot << 3) + W_SPAN_END]!;
  }

  span(id: NodeId): readonly [start: number, end: number] {
    return [this.spanStart(id), this.spanEnd(id)] as const;
  }

  hasRawOverride(id: NodeId): boolean {
    const patch = this._patch(id);
    return (
      patch !== undefined &&
      patch.deleted !== true &&
      patch.raw !== undefined &&
      !patch.clearRaw
    );
  }

  auxIndex(id: NodeId): number {
    if (id < 0 || id === NONE_ID) return NONE_ID;
    if (!this.exists(id)) return NONE_ID;
    if ((this.flags(id) & FLAG_IS_KEY) !== 0) return NONE_ID;
    const kind = this.kind(id);
    if (
      (kind === NK.Sequence || kind === NK.Mapping || kind === NK.Construct) &&
      this.childCount(id) > LARGE_CONTAINER_THRESHOLD
    ) {
      return NONE_ID;
    }
    const slot = this._baseSlot(id);
    if (slot === NONE_ID) return NONE_ID;
    return this._baseTape[(slot << 3) + W_AUX_IDX]!;
  }

  auxBytesSlice(id: NodeId): Uint8Array | undefined {
    const bytes = this._auxBytes;
    if (bytes === undefined) return undefined;
    const offset = this.auxIndex(id);
    if (offset === NONE_ID || offset >= bytes.length) return undefined;
    let pos = offset;
    let length = 0;
    let shift = 0;
    for (;;) {
      if (pos >= bytes.length || shift > 28) return undefined;
      const byte = bytes[pos++]!;
      length = (length | ((byte & 0x7f) << shift)) >>> 0;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    const end = pos + length;
    if (end > bytes.length) return undefined;
    return bytes.subarray(pos, end);
  }

  auxText(id: NodeId): string | undefined {
    const slice = this.auxBytesSlice(id);
    if (slice === undefined) return undefined;
    return sharedTextDecoder.decode(slice);
  }

  private _rememberText(id: NodeId, text: string): void {
    if (text.length > TEXT_CACHE_MAX_ENTRY_CHARS) return;
    while (
      this._textCache.size >= TEXT_CACHE_MAX ||
      this._textCacheChars + text.length > TEXT_CACHE_MAX_CHARS
    ) {
      const first = this._textCache.keys().next();
      if (first.done) break;
      const evicted = this._textCache.get(first.value);
      if (evicted !== undefined) this._textCacheChars -= evicted.length;
      this._textCache.delete(first.value);
    }
    this._textCache.set(id, text);
    this._textCacheChars += text.length;
  }

  rawText(id: NodeId): string {
    if (!this.exists(id)) return '';
    const patch = this._patch(id);
    if (patch !== undefined && patch.raw !== undefined && !patch.clearRaw) {
      return patch.raw;
    }
    const cached = this._textCache.get(id);
    if (cached !== undefined) return cached;
    if ((this.flags(id) & FLAG_AUX_RAW) !== 0 && this._auxBytes !== undefined) {
      const aux = this.auxText(id);
      if (aux !== undefined) {
        this._rememberText(id, aux);
        return aux;
      }
    }
    const start = this.spanStart(id);
    const end = this.spanEnd(id);
    const text = sharedTextDecoder.decode(
      this._sourceBytes.subarray(start, end),
    );
    this._rememberText(id, text);
    return text;
  }

  private _decodeUtf8Preview(
    bytes: Uint8Array,
    start: number,
    end: number,
    maxBytes: number,
  ): string {
    const limit = Math.max(0, maxBytes);
    let cut = Math.min(end, start + limit);
    if (start + limit < end) {
      let backed = 0;
      while (cut > start && backed < 3 && cut < bytes.length) {
        const byte = bytes[cut]!;
        if ((byte & 0xc0) !== 0x80) break;
        cut--;
        backed++;
      }
    }
    return sharedTextDecoder.decode(bytes.subarray(start, cut));
  }

  previewText(id: NodeId, maxBytes = 256): string {
    if (!this.exists(id)) return '';
    if (this.hasRawOverride(id)) {
      const patch = this._patch(id);
      return patch!.raw!.slice(0, Math.max(0, maxBytes));
    }
    const auxSlice = this.auxBytesSlice(id);
    if (auxSlice !== undefined) {
      return this._decodeUtf8Preview(auxSlice, 0, auxSlice.length, maxBytes);
    }
    const start = this.spanStart(id);
    const end = this.spanEnd(id);
    return this._decodeUtf8Preview(this._sourceBytes, start, end, maxBytes);
  }

  /** @internal */
  clearTextCache(): void {
    this._textCache.clear();
    this._textCacheChars = 0;
  }

  invalidateTextCache(id: NodeId): void {
    const existing = this._textCache.get(id);
    if (existing !== undefined) {
      this._textCacheChars -= existing.length;
      this._textCache.delete(id);
    }
  }

  keyIdOf(pairKeyId: NodeId): number {
    if (pairKeyId < 0 || pairKeyId === NONE_ID) return NONE_ID;
    const patch = this._patch(pairKeyId);
    if (patch !== undefined) {
      if (patch.deleted === true) return NONE_ID;
      if (patch.keyId !== undefined) return patch.keyId;
    }
    if ((this.flags(pairKeyId) & FLAG_IS_KEY) === 0) return NONE_ID;
    const slot = this._baseSlot(pairKeyId);
    if (slot === NONE_ID) return NONE_ID;
    return this._baseTape[(slot << 3) + W_AUX_IDX]!;
  }

  keyOf(pairKeyId: NodeId): string | undefined {
    const kid = this.keyIdOf(pairKeyId);
    if (kid === NONE_ID) return undefined;
    return this._keys.get(kid);
  }

  attrsOf(id: NodeId): Readonly<Record<string, unknown>> | undefined {
    const patch = this._patch(id);
    if (patch === undefined || patch.deleted === true) return undefined;
    return patch.attrs;
  }

  triviaOf(id: NodeId): TriviaEntry | undefined {
    if (!this.exists(id)) return undefined;
    const patch = this._patch(id);
    if (patch !== undefined) {
      if (patch.deleted === true) return undefined;
      if (patch.clearTrivia === true) return undefined;
      if (patch.trivia !== undefined) return patch.trivia;
    }
    return normalizeTriviaEntry(this._baseTrivia?.get(id));
  }

  hasTriviaOverride(id: NodeId): boolean {
    const patch = this._patch(id);
    if (patch === undefined || patch.deleted === true) return false;
    return patch.trivia !== undefined || patch.clearTrivia === true;
  }

  hasBaseTrivia(id: NodeId): boolean {
    return normalizeTriviaEntry(this._baseTrivia?.get(id)) !== undefined;
  }

  hasTrivia(id: NodeId): boolean {
    return this.triviaOf(id) !== undefined;
  }

  hasOuterTriviaOverride(id: NodeId): boolean {
    if (!this.hasTriviaOverride(id)) return false;
    const effective = normalizeTriviaEntry(this.triviaOf(id));
    const base = normalizeTriviaEntry(this._baseTrivia?.get(id));
    return (
      (effective?.leading ?? undefined) !== (base?.leading ?? undefined) ||
      (effective?.trailing ?? undefined) !== (base?.trailing ?? undefined)
    );
  }

  hasDanglingTriviaOverride(id: NodeId): boolean {
    if (!this.hasTriviaOverride(id)) return false;
    const effective = normalizeTriviaEntry(this.triviaOf(id));
    const base = normalizeTriviaEntry(this._baseTrivia?.get(id));
    return (effective?.dangling ?? undefined) !== (base?.dangling ?? undefined);
  }

  *triviaEntries(): IterableIterator<readonly [NodeId, TriviaEntry]> {
    const seen = new Set<NodeId>();
    if (this._baseTrivia !== undefined) {
      for (const id of this._baseTrivia.keys()) {
        if (!this.exists(id)) continue;
        const trivia = this.triviaOf(id);
        if (trivia === undefined) continue;
        seen.add(id);
        yield [id, trivia] as const;
      }
    }
    for (const [id, patch] of this._overlay.patches) {
      if (seen.has(id)) continue;
      if (patch.trivia === undefined && patch.clearTrivia !== true) continue;
      if (!this.exists(id)) continue;
      const trivia = this.triviaOf(id);
      if (trivia === undefined) continue;
      seen.add(id);
      yield [id, trivia] as const;
    }
  }

  isDirty(id: NodeId): boolean {
    if (!this.exists(id)) return false;
    return this._overlay.dirty.isDirty(id) || (this.flags(id) & FLAG_DIRTY) !== 0;
  }

  isStructureDirty(id: NodeId): boolean {
    if (!this.exists(id)) return false;
    return this._overlay.structureDirty.isDirty(id);
  }
}

export type { ScalarSubKind };
