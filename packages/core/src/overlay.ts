import {
  NONE_ID,
  NodeKind,
  W_META,
  unpackFlags,
  unpackKind,
  unpackSubKind,
  unpackTypeExt,
  type NodeId,
} from './tape.js';

export class DirtyBitset {
  private _words: Uint32Array;

  constructor(words?: Uint32Array) {
    this._words = words !== undefined ? new Uint32Array(words) : new Uint32Array(0);
  }

  markDirty(id: NodeId): boolean {
    if (id === NONE_ID || id < 0) return false;
    const wordIndex = id >>> 5;
    if (wordIndex >= this._words.length) {
      let nextLen = Math.max(4, this._words.length * 2);
      while (nextLen <= wordIndex) nextLen *= 2;
      const next = new Uint32Array(nextLen);
      next.set(this._words);
      this._words = next;
    }
    const bit = 1 << (id & 31);
    const prev = this._words[wordIndex]!;
    if ((prev & bit) !== 0) return false;
    this._words[wordIndex] = (prev | bit) >>> 0;
    return true;
  }

  unmarkDirty(id: NodeId): void {
    if (id === NONE_ID || id < 0) return;
    const wordIndex = id >>> 5;
    if (wordIndex >= this._words.length) return;
    const bit = 1 << (id & 31);
    const prev = this._words[wordIndex]!;
    if ((prev & bit) === 0) return;
    this._words[wordIndex] = (prev & ~bit) >>> 0;
  }

  isDirty(id: NodeId): boolean {
    if (id === NONE_ID || id < 0) return false;
    const wordIndex = id >>> 5;
    if (wordIndex >= this._words.length) return false;
    return ((this._words[wordIndex]! >>> (id & 31)) & 1) === 1;
  }

  clear(): void {
    this._words.fill(0);
  }

  clone(): DirtyBitset {
    return new DirtyBitset(this._words);
  }

  /** @internal */
  truncateWords(length: number): void {
    if (length >= this._words.length) return;
    this._words = this._words.slice(0, length);
  }

  get words(): Uint32Array {
    return this._words;
  }

  static fromWords(words: Uint32Array): DirtyBitset {
    return new DirtyBitset(words);
  }
}

export const SLOT_PAGE_SIZE = 4096 as const;

const SLOT_PAGE_SHIFT = 12;
const SLOT_PAGE_MASK = SLOT_PAGE_SIZE - 1;

export class PagedSlotMap {
  private readonly _pages: Array<Uint32Array | undefined> = [];

  get(nodeId: NodeId): number {
    if (nodeId === NONE_ID || nodeId < 0) return NONE_ID;
    const page = this._pages[nodeId >>> SLOT_PAGE_SHIFT];
    if (page === undefined) return NONE_ID;
    return page[nodeId & SLOT_PAGE_MASK]!;
  }

  set(nodeId: NodeId, slot: number): void {
    if (nodeId === NONE_ID || nodeId < 0) return;
    const pageIndex = nodeId >>> SLOT_PAGE_SHIFT;
    let page = this._pages[pageIndex];
    if (page === undefined) {
      page = new Uint32Array(SLOT_PAGE_SIZE).fill(NONE_ID);
      this._pages[pageIndex] = page;
    }
    page[nodeId & SLOT_PAGE_MASK] = slot >>> 0;
  }

  exportPages(): Array<{ pageIndex: number; page: Uint32Array }> {
    const out: Array<{ pageIndex: number; page: Uint32Array }> = [];
    for (let i = 0; i < this._pages.length; i++) {
      const page = this._pages[i];
      if (page !== undefined) out.push({ pageIndex: i, page });
    }
    return out;
  }

  static fromPages(
    entries: ReadonlyArray<{ pageIndex: number; page: Uint32Array }>,
  ): PagedSlotMap {
    const map = new PagedSlotMap();
    for (const entry of entries) {
      if (entry.pageIndex < 0) continue;
      map._pages[entry.pageIndex] = new Uint32Array(entry.page);
    }
    return map;
  }
}

export interface TriviaEntry {
  readonly leading?: string;
  readonly trailing?: string;
}

export interface PatchNode {
  rev: number;
  kind?: NodeKind;
  subKind?: number;
  flags?: number;
  typeExt?: number;
  parent?: NodeId;
  children?: NodeId[];
  raw?: string;
  clearRaw?: boolean;
  keyId?: number;
  attrs?: Record<string, unknown>;
  trivia?: TriviaEntry;
  clearTrivia?: boolean;
  spanStart?: number;
  spanEnd?: number;
  deleted?: boolean;
  _cursor?: number;
  _indexMap?: Map<NodeId, number>;
}

function defineSafe(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneAttrValue(value: unknown, seen: Map<object, unknown>): unknown {
  if (value === null || typeof value !== 'object') return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out[i] = cloneAttrValue(value[i], seen);
    }
    return out;
  }
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [k, v] of value) {
      out.set(cloneAttrValue(k, seen), cloneAttrValue(v, seen));
    }
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const v of value) out.add(cloneAttrValue(v, seen));
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    defineSafe(
      out,
      key,
      cloneAttrValue((value as Record<string, unknown>)[key], seen),
    );
  }
  return out;
}

function cloneAttrsSafe(attrs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(attrs)) {
    defineSafe(out, key, cloneAttrValue(attrs[key], new Map()));
  }
  return out;
}

export function clonePatchNode(p: PatchNode): PatchNode {
  const out: PatchNode = { rev: p.rev };
  if (p.kind !== undefined) out.kind = p.kind as NodeKind;
  if (p.subKind !== undefined) out.subKind = p.subKind;
  if (p.flags !== undefined) out.flags = p.flags;
  if (p.typeExt !== undefined) out.typeExt = p.typeExt;
  if (p.parent !== undefined) out.parent = p.parent;
  if (p.children !== undefined) out.children = p.children.slice();
  if (p.raw !== undefined) out.raw = p.raw;
  if (p.clearRaw !== undefined) out.clearRaw = p.clearRaw;
  if (p.keyId !== undefined) out.keyId = p.keyId;
  if (p.attrs !== undefined) out.attrs = cloneAttrsSafe(p.attrs);
  if (p.trivia !== undefined) out.trivia = { ...p.trivia };
  if (p.clearTrivia !== undefined) out.clearTrivia = p.clearTrivia;
  if (p.spanStart !== undefined) out.spanStart = p.spanStart;
  if (p.spanEnd !== undefined) out.spanEnd = p.spanEnd;
  if (p.deleted !== undefined) out.deleted = p.deleted;
  if (p._cursor !== undefined) out._cursor = p._cursor;
  return out;
}

export class Overlay {
  readonly patches = new Map<NodeId, PatchNode>();
  readonly patchedBits = new DirtyBitset();
  readonly childrenPatchedBits = new DirtyBitset();
  readonly dirty = new DirtyBitset();
  readonly structureDirty = new DirtyBitset();
  childrenPatchCount = 0;

  setPatch(id: NodeId, patch: PatchNode): void {
    const prev = this.patches.get(id);
    const hadChildren = prev !== undefined && prev.children !== undefined;
    const hasChildren = patch.children !== undefined;
    this.patches.set(id, patch);
    this.patchedBits.markDirty(id);
    if (hasChildren) {
      this.childrenPatchedBits.markDirty(id);
    } else if (hadChildren) {
      this.childrenPatchedBits.unmarkDirty(id);
    }
    if (!hadChildren && hasChildren) {
      this.childrenPatchCount++;
    } else if (hadChildren && !hasChildren) {
      this.childrenPatchCount = Math.max(0, this.childrenPatchCount - 1);
    }
  }

  deletePatch(id: NodeId): void {
    const prev = this.patches.get(id);
    if (prev === undefined) {
      this.patchedBits.unmarkDirty(id);
      return;
    }
    this.patches.delete(id);
    this.patchedBits.unmarkDirty(id);
    if (prev.children !== undefined) {
      this.childrenPatchedBits.unmarkDirty(id);
      this.childrenPatchCount = Math.max(0, this.childrenPatchCount - 1);
    }
  }
}

export function readMetaParts(meta: number): {
  kind: NodeKind;
  subKind: number;
  flags: number;
  typeExt: number;
} {
  return {
    kind: unpackKind(meta & 0x0f),
    subKind: unpackSubKind(meta),
    flags: unpackFlags(meta & 0xff00),
    typeExt: unpackTypeExt(meta),
  };
}

export { W_META };
