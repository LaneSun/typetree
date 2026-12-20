import type { ProfilePhase } from './profiler.js';
import type { Disposer } from './scope.js';

export interface ServiceKey<out T = unknown> {
  readonly id: string;
  readonly __serviceType?: T;
}

export function createServiceKey<T>(id: string): ServiceKey<T> {
  if (typeof id !== 'string' || id.length === 0) throw new Error('Service key id must be a non-empty string.');
  return Object.freeze({ id }) as ServiceKey<T>;
}

export interface ServiceMap {}

export type ServiceIdentifier<T = unknown> = ServiceKey<T> | (keyof ServiceMap & string);

export type ResolveService<K> = K extends ServiceKey<infer T>
  ? T
  : K extends keyof ServiceMap
    ? ServiceMap[K]
    : never;

export function resolveKeyId(key: ServiceKey<unknown> | (keyof ServiceMap & string)): string {
  return typeof key === 'string' ? key : key.id;
}

export type ServiceChangeListener = (next: unknown, prev: unknown) => void;

export type ProfileRunner = <R>(
  pluginId: string,
  phase: ProfilePhase,
  fn: () => R,
  meta?: Record<string, unknown>,
) => R;

interface NodeBase {
  pluginId: string;
  prev: ServiceNode | null;
  next: ServiceNode | null;
  removed: boolean;
}
interface ValueNode extends NodeBase { kind: 'provide' | 'override'; impl: unknown; }
interface WrapNode extends NodeBase { kind: 'wrap'; wrap: (prev: unknown) => unknown; }
type ServiceNode = ValueNode | WrapNode;

export class ServiceRegistry {
  private readonly _heads = new Map<string, ServiceNode | null>();
  private readonly _effective = new Map<string, unknown>();
  private readonly _listeners = new Map<string, Set<ServiceChangeListener>>();
  private readonly _flushListeners = new Set<() => void>();
  private readonly _dirty = new Map<string, unknown>();
  private _batchDepth = 0;
  private readonly _profile: ProfileRunner;

  constructor(profile?: ProfileRunner) {
    this._profile = profile ?? ((_pluginId, _phase, fn) => fn());
  }

  get isBatching(): boolean { return this._batchDepth > 0; }

  provide(pluginId: string, keyId: string, impl: unknown): Disposer {
    for (let cur = this._heads.get(keyId) ?? null; cur !== null; cur = cur.next) {
      if (!cur.removed && cur.kind === 'provide') {
        throw new Error(`Service "${keyId}" already has a base provider; use overrideService() instead.`);
      }
    }
    const node: ValueNode = { kind: 'provide', pluginId, impl, prev: null, next: null, removed: false };
    return this._mutate(pluginId, keyId, () => this._insertHead(keyId, node), () => this._unlink(keyId, node));
  }

  override(pluginId: string, keyId: string, impl: unknown): Disposer {
    const node: ValueNode = { kind: 'override', pluginId, impl, prev: null, next: null, removed: false };
    return this._mutate(pluginId, keyId, () => this._appendTail(keyId, node), () => this._unlink(keyId, node));
  }

  wrap(pluginId: string, keyId: string, wrapFn: (prev: unknown) => unknown): Disposer {
    const node: WrapNode = { kind: 'wrap', pluginId, wrap: wrapFn, prev: null, next: null, removed: false };
    return this._mutate(pluginId, keyId, () => this._appendTail(keyId, node), () => this._unlink(keyId, node));
  }

  get(keyId: string, _pluginId: string): unknown {
    if (this._batchDepth > 0 && this._dirty.has(keyId)) {
      const value = this._computeRaw(keyId);
      this._effective.set(keyId, value);
      return value;
    }
    return this._effective.has(keyId) ? this._effective.get(keyId) : undefined;
  }

  onServiceChange(keyId: string, listener: ServiceChangeListener): Disposer {
    let set = this._listeners.get(keyId);
    if (!set) {
      set = new Set();
      this._listeners.set(keyId, set);
    }
    const entry: ServiceChangeListener = (next, prev) => listener(next, prev);
    set.add(entry);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      set.delete(entry);
      if (set.size === 0) this._listeners.delete(keyId);
    };
  }

  onBatchFlush(listener: () => void): Disposer {
    const entry = (): void => listener();
    this._flushListeners.add(entry);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      this._flushListeners.delete(entry);
    };
  }

  beginBatch(): void { this._batchDepth++; }

  endBatch(pluginId: string): void {
    if (this._batchDepth === 0) return;
    this._batchDepth--;
    if (this._batchDepth > 0) return;

    this._batchDepth = 1;
    let flushListenersRan = false;
    let passes = 0;
    try {
      while (passes < 100) {
        if (this._dirty.size > 0) {
          passes++;
          flushListenersRan = false;
          const entries = [...this._dirty.entries()];
          this._dirty.clear();
          const notifications: Array<[string, unknown, unknown]> = [];
          for (const [keyId, before] of entries) {
            const next = this._profile(pluginId, 'recompose', () => this._computeRaw(keyId), { service: keyId });
            if (next === undefined && !this._heads.has(keyId)) this._effective.delete(keyId);
            else this._effective.set(keyId, next);
            if (!Object.is(before, next)) notifications.push([keyId, next, before]);
          }
          for (const [keyId, next, before] of notifications) this._emit(keyId, next, before);
          continue;
        }
        if (!flushListenersRan) {
          flushListenersRan = true;
          for (const listener of [...this._flushListeners]) listener();
          if (this._dirty.size > 0) continue;
        }
        break;
      }
    } finally {
      this._batchDepth = 0;
      this._dirty.clear();
    }
  }

  private _mutate(pluginId: string, keyId: string, apply: () => void, undo: () => void): Disposer {
    this._touchBefore(keyId);
    apply();
    let disposed = false;
    const disposer: Disposer = () => {
      if (disposed) return;
      disposed = true;
      this._touchBefore(keyId);
      undo();
      if (this._batchDepth === 0) this._recomposeAndNotify(pluginId, keyId);
    };
    if (this._batchDepth === 0) this._recomposeAndNotify(pluginId, keyId);
    return disposer;
  }

  private _touchBefore(keyId: string): void {
    if (this._batchDepth > 0 && !this._dirty.has(keyId)) {
      const before = this._effective.has(keyId) ? this._effective.get(keyId) : this._computeRaw(keyId);
      this._dirty.set(keyId, before);
    }
  }

  private _recomposeAndNotify(pluginId: string, keyId: string): void {
    const prev = this._effective.has(keyId) ? this._effective.get(keyId) : undefined;
    const next = this._profile(pluginId, 'recompose', () => this._computeRaw(keyId), { service: keyId });
    if (next === undefined && !this._heads.has(keyId)) this._effective.delete(keyId);
    else this._effective.set(keyId, next);
    if (!Object.is(prev, next)) this._emit(keyId, next, prev);
  }

  private _emit(keyId: string, next: unknown, prev: unknown): void {
    const set = this._listeners.get(keyId);
    if (!set) return;
    for (const listener of [...set]) listener(next, prev);
  }

  private _insertHead(keyId: string, node: ServiceNode): void {
    const head = this._heads.get(keyId) ?? null;
    node.next = head;
    if (head !== null) head.prev = node;
    this._heads.set(keyId, node);
  }

  private _appendTail(keyId: string, node: ServiceNode): void {
    const head = this._heads.get(keyId) ?? null;
    if (head === null) {
      this._heads.set(keyId, node);
      return;
    }
    let tail = head;
    while (tail.next !== null) tail = tail.next;
    tail.next = node;
    node.prev = tail;
  }

  private _unlink(keyId: string, node: ServiceNode): void {
    if (node.removed) return;
    node.removed = true;
    if (node.prev !== null) node.prev.next = node.next;
    else if (this._heads.get(keyId) === node) {
      if (node.next !== null) this._heads.set(keyId, node.next);
      else this._heads.delete(keyId);
    }
    if (node.next !== null) node.next.prev = node.prev;
    node.prev = null;
    node.next = null;
  }

  private _computeRaw(keyId: string): unknown {
    let cur = this._heads.get(keyId) ?? null;
    let base: ValueNode | null = null;
    while (cur !== null) {
      if (!cur.removed && (cur.kind === 'provide' || cur.kind === 'override')) base = cur;
      cur = cur.next;
    }
    if (base === null) return undefined;
    let value: unknown = base.impl;
    for (let node = base.next; node !== null; node = node.next) {
      if (!node.removed && node.kind === 'wrap') value = node.wrap(value);
    }
    return value;
  }
}
