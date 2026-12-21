export type NodeId = number;

export const NODE_STRIDE = 8 as const;
export const NODE_BYTES = 32 as const;
export const NONE_ID: NodeId = 0xffff_ffff >>> 0;
export const LARGE_CONTAINER_THRESHOLD = 64 as const;

export const W_META = 0 as const;
export const W_PARENT = 1 as const;
export const W_FIRST_CHILD = 2 as const;
export const W_NEXT_SIBLING = 3 as const;
export const W_SPAN_START = 4 as const;
export const W_SPAN_END = 5 as const;
export const W_CHILD_COUNT = 6 as const;
export const W_AUX_IDX = 7 as const;

export const NodeKind = {
  None: 0,
  Scalar: 1,
  Sequence: 2,
  Mapping: 3,
  Construct: 4,
  AliasRef: 5,
  Error: 6,
} as const;

export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind];

export const NODE_KIND_BUCKETS = 16 as const;

export const ScalarSubKind = {
  Null: 0,
  BoolFalse: 1,
  BoolTrue: 2,
  Number: 3,
  String: 4,
  BigInt: 5,
  Custom: 6,
} as const;

export type ScalarSubKind = (typeof ScalarSubKind)[keyof typeof ScalarSubKind];

export const FLAG_DIRTY = 1 << 8;
export const FLAG_HAS_TRIVIA = 1 << 9;
export const FLAG_HAS_DUP_KEY = 1 << 10;
export const FLAG_LAZY = 1 << 11;
export const FLAG_HAS_ERROR = 1 << 12;
export const FLAG_IS_KEY = 1 << 13;
export const FLAG_AUX_RAW = 1 << 14;
export const FLAG_TOMBSTONE = 1 << 15;
export const META_FLAGS_MASK = 0x0000_ff00;

export function packMeta(
  kind: NodeKind,
  subKind = 0,
  flags = 0,
  typeExtId = 0,
): number {
  return (
    (((typeExtId & 0xffff) << 16) |
      (flags & 0xff00) |
      ((subKind & 0x0f) << 4) |
      (kind & 0x0f)) >>>
    0
  );
}

export function unpackKind(meta: number): NodeKind {
  return (meta & 0x0f) as NodeKind;
}

export function unpackSubKind(meta: number): number {
  return (meta >>> 4) & 0x0f;
}

export function unpackFlags(meta: number): number {
  return meta & 0xff00;
}

export function unpackTypeExt(meta: number): number {
  return meta >>> 16;
}

export const TraitBit = {
  Container: 1 << 0,
  Seq: 1 << 1,
  Mapping: 1 << 2,
  Scalar: 1 << 3,
  Construct: 1 << 4,
  Ref: 1 << 5,
  Error: 1 << 6,
  Key: 1 << 7,
} as const;

export type TraitBit = (typeof TraitBit)[keyof typeof TraitBit];

export const NODE_KIND_TRAITS: Uint32Array = new Uint32Array(NODE_KIND_BUCKETS);
NODE_KIND_TRAITS[NodeKind.None] = 0;
NODE_KIND_TRAITS[NodeKind.Scalar] = TraitBit.Scalar;
NODE_KIND_TRAITS[NodeKind.Sequence] = TraitBit.Container | TraitBit.Seq;
NODE_KIND_TRAITS[NodeKind.Mapping] = TraitBit.Container | TraitBit.Mapping;
NODE_KIND_TRAITS[NodeKind.Construct] = TraitBit.Container | TraitBit.Construct;
NODE_KIND_TRAITS[NodeKind.AliasRef] = TraitBit.Ref;
NODE_KIND_TRAITS[NodeKind.Error] = TraitBit.Error;

export function setTapeNodeCount(tape: Uint32Array, nodeCount: number): Uint32Array {
  Object.defineProperty(tape, '__ttNodeCount', {
    value: nodeCount >>> 0,
    enumerable: false,
    configurable: true,
  });
  return tape;
}

export function getTapeNodeCount(tape: Uint32Array): number {
  return (
    (tape as Uint32Array & { __ttNodeCount?: number }).__ttNodeCount ??
    (tape.length >>> 3)
  );
}

const DEFAULT_CAPACITY_NODES = 1024;
const sharedTextEncoder = new TextEncoder();

export interface FinishedTape {
  readonly tape: Uint32Array;
  readonly rootId: NodeId;
  readonly nodeCount: number;
  readonly auxBytes?: Uint8Array;
}

export class TapeBuilder {
  private _words: Uint32Array;
  private _lastChild: Uint32Array;
  private _nodeCount = 0;
  private _auxBytes: Uint8Array | null = null;
  private _auxLen = 0;

  constructor(initialNodes = DEFAULT_CAPACITY_NODES) {
    const capacity = Math.max(1, initialNodes | 0);
    this._words = new Uint32Array(capacity * NODE_STRIDE);
    this._lastChild = new Uint32Array(capacity).fill(NONE_ID);
  }

  get count(): number {
    return this._nodeCount;
  }

  private _ensureCapacity(nodeIndex: number): void {
    if ((nodeIndex + 1) * NODE_STRIDE <= this._words.length) return;
    let capacity = Math.max(16, this._words.length >>> 3);
    while (capacity <= nodeIndex) capacity *= 2;
    const nextWords = new Uint32Array(capacity * NODE_STRIDE);
    nextWords.set(this._words);
    this._words = nextWords;
    const nextLast = new Uint32Array(capacity).fill(NONE_ID);
    nextLast.set(this._lastChild);
    this._lastChild = nextLast;
  }

  allocNode(
    kind: NodeKind,
    subKind = 0,
    flags = 0,
    typeExtId = 0,
    spanStart = 0,
    spanEnd = 0,
    auxIdx: number = NONE_ID,
  ): NodeId {
    const id = this._nodeCount;
    this._ensureCapacity(id);
    const base = id * NODE_STRIDE;
    const words = this._words;
    words[base + W_META] = packMeta(kind, subKind, flags, typeExtId);
    words[base + W_PARENT] = NONE_ID;
    words[base + W_FIRST_CHILD] = NONE_ID;
    words[base + W_NEXT_SIBLING] = NONE_ID;
    words[base + W_SPAN_START] = spanStart >>> 0;
    words[base + W_SPAN_END] = spanEnd >>> 0;
    words[base + W_CHILD_COUNT] = 0;
    words[base + W_AUX_IDX] = auxIdx >>> 0;
    this._lastChild[id] = NONE_ID;
    this._nodeCount = id + 1;
    return id;
  }

  addScalar(
    subKind: ScalarSubKind,
    spanStart: number,
    spanEnd: number,
    flags = 0,
    typeExtId = 0,
    auxIdx: number = NONE_ID,
  ): NodeId {
    return this.allocNode(
      NodeKind.Scalar,
      subKind,
      flags,
      typeExtId,
      spanStart,
      spanEnd,
      auxIdx,
    );
  }

  private _ensureAuxCapacity(required: number): void {
    if (this._auxBytes === null) {
      this._auxBytes = new Uint8Array(Math.max(256, required));
      return;
    }
    if (required <= this._auxBytes.length) return;
    let capacity = Math.max(16, this._auxBytes.length);
    while (capacity < required) capacity *= 2;
    const next = new Uint8Array(capacity);
    next.set(this._auxBytes.subarray(0, this._auxLen));
    this._auxBytes = next;
  }

  appendAuxBytes(bytes: Uint8Array): number {
    const start = this._auxLen;
    const length = bytes.length >>> 0;
    let varintLen = 1;
    for (let v = length >>> 7; v > 0; v >>>= 7) varintLen++;
    this._ensureAuxCapacity(start + varintLen + length);
    const out = this._auxBytes!;
    let cursor = start;
    let v = length;
    while (v >= 0x80) {
      out[cursor++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    out[cursor++] = v & 0x7f;
    out.set(bytes, cursor);
    this._auxLen = cursor + length;
    return start >>> 0;
  }

  appendAuxString(text: string): number {
    return this.appendAuxBytes(sharedTextEncoder.encode(text));
  }

  addKey(
    internedKeyId: number,
    spanStart: number,
    spanEnd: number,
    flags = 0,
  ): NodeId {
    return this.allocNode(
      NodeKind.Scalar,
      ScalarSubKind.String,
      flags | FLAG_IS_KEY,
      0,
      spanStart,
      spanEnd,
      internedKeyId >>> 0,
    );
  }

  addContainer(
    kind: typeof NodeKind.Sequence | typeof NodeKind.Mapping | typeof NodeKind.Construct,
    spanStart: number,
    spanEnd: number,
    flags = 0,
    typeExtId = 0,
  ): NodeId {
    return this.allocNode(kind, 0, flags, typeExtId, spanStart, spanEnd);
  }

  appendChild(parentId: NodeId, childId: NodeId): void {
    const words = this._words;
    const parentBase = parentId * NODE_STRIDE;
    const childBase = childId * NODE_STRIDE;
    const last = this._lastChild[parentId]!;
    words[childBase + W_PARENT] = parentId;
    if (last === NONE_ID) {
      words[parentBase + W_FIRST_CHILD] = childId;
    } else {
      words[last * NODE_STRIDE + W_NEXT_SIBLING] = childId;
    }
    words[childBase + W_NEXT_SIBLING] = NONE_ID;
    this._lastChild[parentId] = childId;
    words[parentBase + W_CHILD_COUNT] = (words[parentBase + W_CHILD_COUNT]! + 1) >>> 0;
  }

  setChildren(parentId: NodeId, children: ArrayLike<NodeId>): void {
    const words = this._words;
    const parentBase = parentId * NODE_STRIDE;
    words[parentBase + W_FIRST_CHILD] = NONE_ID;
    words[parentBase + W_CHILD_COUNT] = 0;
    this._lastChild[parentId] = NONE_ID;
    for (let i = 0; i < children.length; i++) {
      this.appendChild(parentId, children[i]!);
    }
  }

  setSpan(id: NodeId, spanStart: number, spanEnd: number): void {
    const base = id * NODE_STRIDE;
    this._words[base + W_SPAN_START] = spanStart >>> 0;
    this._words[base + W_SPAN_END] = spanEnd >>> 0;
  }

  setFlags(id: NodeId, flags: number): void {
    const base = id * NODE_STRIDE;
    const meta = this._words[base + W_META]!;
    this._words[base + W_META] = ((meta & ~META_FLAGS_MASK) | (flags & META_FLAGS_MASK)) >>> 0;
  }

  addFlags(id: NodeId, flagMask: number): void {
    const base = id * NODE_STRIDE;
    const meta = this._words[base + W_META]!;
    this._words[base + W_META] =
      (meta | (flagMask & META_FLAGS_MASK)) >>> 0;
  }

  setAux(id: NodeId, auxIdx: number): void {
    this._words[id * NODE_STRIDE + W_AUX_IDX] = auxIdx >>> 0;
  }

  finish(rootId = 0): FinishedTape {
    const nodeCount = this._nodeCount;
    const words = this._words;
    let extraWords = 0;

    for (let id = 0; id < nodeCount; id++) {
      const base = id * NODE_STRIDE;
      const meta = words[base + W_META]!;
      if ((meta & FLAG_IS_KEY) !== 0) continue;
      const childCount = words[base + W_CHILD_COUNT]!;
      if (childCount > LARGE_CONTAINER_THRESHOLD) extraWords += childCount;
    }

    const out = new Uint32Array(nodeCount * NODE_STRIDE + extraWords);
    out.set(words.subarray(0, nodeCount * NODE_STRIDE));

    let writeCursor = nodeCount * NODE_STRIDE;
    for (let id = 0; id < nodeCount; id++) {
      const base = id * NODE_STRIDE;
      const meta = out[base + W_META]!;
      if ((meta & FLAG_IS_KEY) !== 0) continue;
      const childCount = out[base + W_CHILD_COUNT]!;
      if (childCount <= LARGE_CONTAINER_THRESHOLD) continue;
      out[base + W_AUX_IDX] = writeCursor >>> 0;
      let child = out[base + W_FIRST_CHILD]!;
      for (let i = 0; i < childCount; i++) {
        out[writeCursor++] = child;
        child = out[child * NODE_STRIDE + W_NEXT_SIBLING]!;
      }
    }

    setTapeNodeCount(out, nodeCount);
    const result: FinishedTape = {
      tape: out,
      rootId: nodeCount === 0 ? NONE_ID : rootId,
      nodeCount,
    };
    if (this._auxLen > 0 && this._auxBytes !== null) {
      return {
        ...result,
        auxBytes: this._auxBytes.slice(0, this._auxLen),
      };
    }
    return result;
  }
}
