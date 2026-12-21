import type { Context, Disposer, PluginScope } from '@typetree/kernel';
import { signal, type ReadonlySignal } from './signals.js';
import {
  NODE_KIND_BUCKETS,
  type NodeKind,
} from './tape.js';

export const Prec = {
  Core: 0,
  Format: 1,
  Plugin: 2,
  UserProfile: 3,
} as const;

export type Prec = (typeof Prec)[keyof typeof Prec];

export interface Facet<out T = unknown> {
  readonly id: number;
  readonly name: string;
  readonly __facetType?: T;
}

export interface GlobalFacet<out T = unknown> extends Facet<T> {
  readonly global: true;
}

const FACET_ID_STORE_KEY = Symbol.for('typetree.facetIds.v1');

interface FacetIdStore {
  readonly ids: Map<string, number>;
  nextId: number;
}

function getFacetIdStore(): FacetIdStore {
  const host = globalThis as Record<PropertyKey, unknown>;
  const existing = host[FACET_ID_STORE_KEY];
  if (
    existing !== null &&
    typeof existing === 'object' &&
    'ids' in existing &&
    (existing as FacetIdStore).ids instanceof Map &&
    typeof (existing as FacetIdStore).nextId === 'number'
  ) {
    return existing as FacetIdStore;
  }
  const store: FacetIdStore = {
    ids: new Map<string, number>(),
    nextId: 0,
  };
  host[FACET_ID_STORE_KEY] = store;
  return store;
}

export function defineFacet<T>(name: string): Facet<T> {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('Facet name must be a non-empty string');
  }
  const store = getFacetIdStore();
  let id = store.ids.get(name);
  if (id === undefined) {
    id = store.nextId++;
    store.ids.set(name, id);
  }
  return Object.freeze({ id, name }) as Facet<T>;
}

export function defineGlobalFacet<T>(name: string): GlobalFacet<T> {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('Facet name must be a non-empty string');
  }
  const store = getFacetIdStore();
  let id = store.ids.get(name);
  if (id === undefined) {
    id = store.nextId++;
    store.ids.set(name, id);
  }
  return Object.freeze({ id, name, global: true }) as GlobalFacet<T>;
}

export interface FacetRegisterOptions {
  readonly kinds?: readonly NodeKind[];
  readonly prec?: Prec;
  readonly scope?: PluginScope;
}

interface Contribution {
  readonly facetId: number;
  readonly mask: number;
  readonly prec: Prec;
  readonly seq: number;
  readonly value: unknown;
}

const EMPTY_ARRAY: readonly unknown[] = Object.freeze([]);
const EMPTY_BY_KIND: readonly (readonly unknown[])[] = Object.freeze(
  new Array<readonly unknown[]>(NODE_KIND_BUCKETS).fill(EMPTY_ARRAY),
);

export class FacetRegistry {
  private readonly _context: Context | undefined;
  private readonly _contributions: Contribution[] = [];
  private _table: Array<readonly unknown[] | undefined> = [];
  private _firstTable: Array<unknown> = [];
  private _byFacet: Array<readonly (readonly unknown[])[] | undefined> = [];
  private _seq = 0;
  private _compileCount = 0;
  private _dirty = false;
  private readonly _version = signal(0);

  constructor(context?: Context) {
    this._context = context;
    if (context !== undefined) {
      context.onBatchFlush(() => {
        if (this._dirty) this._recompile();
      });
    }
  }

  get compileCount(): number {
    return this._compileCount;
  }

  get version(): ReadonlySignal<number> {
    return this._version;
  }

  register<T>(
    facet: Facet<T>,
    value: NoInfer<T>,
    options?: FacetRegisterOptions,
  ): Disposer {
    const prec = options?.prec ?? Prec.Plugin;
    let mask = 0xffff;
    if (options?.kinds !== undefined) {
      mask = 0;
      for (const kind of options.kinds) {
        mask |= 1 << (kind & 0x0f);
      }
    } else if ((facet as { global?: boolean }).global === true) {
      mask = 1;
    }
    const contribution: Contribution = {
      facetId: facet.id,
      mask,
      prec,
      seq: this._seq++,
      value,
    };
    this._contributions.push(contribution);
    this._markOrRecompile();

    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      const index = this._contributions.indexOf(contribution);
      if (index >= 0) this._contributions.splice(index, 1);
      this._markOrRecompile();
    };
    if (options?.scope !== undefined) {
      return options.scope.effect(dispose);
    }
    return dispose;
  }

  private _markOrRecompile(): void {
    if (this._context?.isBatching === true) {
      this._dirty = true;
    } else {
      this._recompile();
    }
  }

  private _recompile(): void {
    const contributions = this._contributions;
    const buckets = new Map<number, Array<{ prec: number; seq: number; value: unknown }>>();
    let maxFacetId = -1;

    for (let i = 0; i < contributions.length; i++) {
      const c = contributions[i]!;
      if (c.facetId > maxFacetId) maxFacetId = c.facetId;
      const mask = c.mask;
      for (let kind = 0; kind < NODE_KIND_BUCKETS; kind++) {
        if ((mask & (1 << kind)) === 0) continue;
        const key = (c.facetId << 4) | kind;
        let bucket = buckets.get(key);
        if (bucket === undefined) {
          bucket = [];
          buckets.set(key, bucket);
        }
        bucket.push(c);
      }
    }

    const tableLength = Math.max(
      this._table.length,
      (maxFacetId + 1) * NODE_KIND_BUCKETS,
    );
    const table: Array<readonly unknown[] | undefined> = [];
    const firstTable: Array<unknown> = [];
    for (let i = 0; i < tableLength; i++) {
      table.push(undefined);
      firstTable.push(undefined);
    }
    const byFacetLength = Math.max(this._byFacet.length, maxFacetId + 1);
    const byFacet: Array<readonly (readonly unknown[])[] | undefined> = [];
    for (let i = 0; i < byFacetLength; i++) {
      byFacet.push(undefined);
    }

    for (const [key, bucket] of buckets) {
      bucket.sort((a, b) => b.prec - a.prec || a.seq - b.seq);
      const values = Object.freeze(bucket.map((entry) => entry.value));
      table[key] = values;
      firstTable[key] = values[0];
      const facetId = key >> 4;
      const kind = key & 0x0f;
      let byKind = byFacet[facetId];
      if (byKind === undefined) {
        const kinds: Array<readonly unknown[]> = [];
        for (let i = 0; i < NODE_KIND_BUCKETS; i++) kinds.push(EMPTY_ARRAY);
        byFacet[facetId] = kinds;
        byKind = kinds;
      }
      (byKind as Array<readonly unknown[]>)[kind] = values;
    }
    for (let i = 0; i < byFacet.length; i++) {
      if (byFacet[i] !== undefined) {
        Object.freeze(byFacet[i]);
      }
    }

    this._table = table;
    this._firstTable = firstTable;
    this._byFacet = byFacet;
    this._compileCount++;
    this._dirty = false;
    this._version.set(this._version.peek() + 1);
  }

  query<T>(facet: GlobalFacet<T>): readonly T[];
  query<T>(facet: Facet<T>, kind: NodeKind): readonly T[];
  query<T>(facet: Facet<T>, kind?: NodeKind): readonly T[] {
    if (this._dirty) this._recompile();
    const bucket =
      kind === undefined || (facet as { global?: boolean }).global === true
        ? 0
        : kind & 0x0f;
    return (
      (this._table[(facet.id << 4) | bucket] as
        | readonly T[]
        | undefined) ?? (EMPTY_ARRAY as readonly T[])
    );
  }

  first<T>(facet: GlobalFacet<T>): T | undefined;
  first<T>(facet: Facet<T>, kind: NodeKind): T | undefined;
  first<T>(facet: Facet<T>, kind?: NodeKind): T | undefined {
    if (this._dirty) this._recompile();
    const bucket =
      kind === undefined || (facet as { global?: boolean }).global === true
        ? 0
        : kind & 0x0f;
    return this._firstTable[(facet.id << 4) | bucket] as T | undefined;
  }

  queryGlobal<T>(facet: GlobalFacet<T>): readonly T[] {
    if (this._dirty) this._recompile();
    return (
      (this._table[facet.id << 4] as readonly T[] | undefined) ??
      (EMPTY_ARRAY as readonly T[])
    );
  }

  firstGlobal<T>(facet: GlobalFacet<T>): T | undefined {
    if (this._dirty) this._recompile();
    return this._firstTable[facet.id << 4] as T | undefined;
  }

  byKind<T>(facet: Facet<T>): readonly (readonly T[])[] {
    if (this._dirty) this._recompile();
    return (
      (this._byFacet[facet.id] as
        | readonly (readonly T[])[]
        | undefined) ?? (EMPTY_BY_KIND as readonly (readonly T[])[])
    );
  }
}
