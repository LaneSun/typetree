import type { PluginProfiler, ProfilePhase } from './profiler.js';
import { nowMs } from './profiler.js';
import type { Disposer } from './scope.js';
import { PluginScope } from './scope.js';
import type { ResolveService, ServiceChangeListener, ServiceKey, ServiceMap } from './service.js';
import { resolveKeyId, ServiceRegistry } from './service.js';

export type ResolvedDeps<D extends readonly (ServiceKey<unknown> | (keyof ServiceMap & string))[]> = {
  -readonly [I in keyof D]: ResolveService<D[I]>;
};

export interface KernelRuntime {
  profiler: PluginProfiler | null;
  readonly unsafeInternals: Record<string, unknown>;
  readonly registry: ServiceRegistry;
}

function runProfiled<R>(
  state: KernelRuntime,
  pluginId: string,
  phase: ProfilePhase,
  fn: () => R,
  meta?: Record<string, unknown>,
): R {
  const profiler = state.profiler;
  if (profiler === null) return fn();
  const start = nowMs();
  try {
    return fn();
  } finally {
    profiler.onPhase(pluginId, phase, nowMs() - start, meta);
  }
}

export class Context {
  readonly scope: PluginScope;
  readonly unsafeInternals: Record<string, unknown>;
  private readonly state: KernelRuntime;

  constructor(pluginId?: string);
  constructor(pluginId: string, runtime: KernelRuntime, scope: PluginScope);
  constructor(pluginId = 'root', runtime?: KernelRuntime, scope?: PluginScope) {
    if (runtime !== undefined && scope !== undefined) {
      this.state = runtime;
      this.scope = scope;
      this.unsafeInternals = runtime.unsafeInternals;
      return;
    }
    const unsafeInternals: Record<string, unknown> = {};
    let state: KernelRuntime;
    const registry = new ServiceRegistry((id, phase, fn, meta) => runProfiled(state, id, phase, fn, meta));
    state = { profiler: null, unsafeInternals, registry };
    this.state = state;
    this.scope = new PluginScope(pluginId, (id, fn) => runProfiled(state, id, 'dispose', fn));
    this.unsafeInternals = unsafeInternals;
  }

  get isBatching(): boolean { return this.state.registry.isBatching; }

  setProfiler(profiler: PluginProfiler | null): void { this.state.profiler = profiler; }

  profilePhase<R>(phase: ProfilePhase, fn: () => R, meta?: Record<string, unknown>): R {
    return runProfiled(this.state, this.scope.id, phase, fn, meta);
  }

  fork(pluginId: string): Context {
    const childScope = new PluginScope(pluginId, (id, fn) => runProfiled(this.state, id, 'dispose', fn));
    const child = new Context(pluginId, this.state, childScope);
    const unlinkFromParent = this.scope.effect(() => {
      childScope.dispose();
    });
    childScope.effect(() => {
      unlinkFromParent();
    });
    runProfiled(this.state, pluginId, 'mount', () => {}, { parent: this.scope.id });
    return child;
  }

  batch<R>(fn: () => R): R {
    const registry = this.state.registry;
    registry.beginBatch();
    try {
      return fn();
    } finally {
      registry.endBatch(this.scope.id);
    }
  }

  onBatchFlush(listener: () => void): Disposer {
    return this.scope.effect(this.state.registry.onBatchFlush(listener));
  }

  provideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer;
  provideService<K extends keyof ServiceMap & string>(key: K, impl: NoInfer<ServiceMap[K]>): Disposer;
  provideService(key: ServiceKey<unknown> | (keyof ServiceMap & string), impl: unknown): Disposer {
    return this.scope.effect(this.state.registry.provide(this.scope.id, resolveKeyId(key), impl));
  }

  overrideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer;
  overrideService<K extends keyof ServiceMap & string>(key: K, impl: NoInfer<ServiceMap[K]>): Disposer;
  overrideService(key: ServiceKey<unknown> | (keyof ServiceMap & string), impl: unknown): Disposer {
    return this.scope.effect(this.state.registry.override(this.scope.id, resolveKeyId(key), impl));
  }

  wrapService<T>(key: ServiceKey<T>, wrap: (prev: T) => T): Disposer;
  wrapService<K extends keyof ServiceMap & string>(
    key: K,
    wrap: (prev: ServiceMap[K]) => ServiceMap[K],
  ): Disposer;
  wrapService(key: ServiceKey<unknown> | (keyof ServiceMap & string), wrap: (prev: never) => unknown): Disposer {
    const wrapFn = wrap as unknown as (prev: unknown) => unknown;
    return this.scope.effect(this.state.registry.wrap(this.scope.id, resolveKeyId(key), wrapFn));
  }

  getService<T>(key: ServiceKey<T>): T | undefined;
  getService<K extends keyof ServiceMap & string>(key: K): ServiceMap[K] | undefined;
  getService(key: ServiceKey<unknown> | (keyof ServiceMap & string)): unknown {
    return this.state.registry.get(resolveKeyId(key), this.scope.id);
  }

  onServiceChange<T>(
    key: ServiceKey<T>,
    listener: (next: T | undefined, prev: T | undefined) => void,
  ): Disposer;
  onServiceChange<K extends keyof ServiceMap & string>(
    key: K,
    listener: (next: ServiceMap[K] | undefined, prev: ServiceMap[K] | undefined) => void,
  ): Disposer;
  onServiceChange(
    key: ServiceKey<unknown> | (keyof ServiceMap & string),
    listener: (next: never, prev: never) => void,
  ): Disposer {
    const fn = listener as unknown as ServiceChangeListener;
    return this.scope.effect(this.state.registry.onServiceChange(resolveKeyId(key), fn));
  }

  inject<const D extends readonly (ServiceKey<unknown> | (keyof ServiceMap & string))[]>(
    deps: D,
    setup: (childCtx: Context, ...services: ResolvedDeps<D>) => void | Disposer,
  ): Disposer {
    const keyIds = deps.map((dep) => resolveKeyId(dep));
    const stops: Disposer[] = [];
    let activeChild: Context | null = null;
    let disposed = false;
    let pending = false;

    const readValues = (): unknown[] | null => {
      const values: unknown[] = [];
      for (const keyId of keyIds) {
        const value = this.state.registry.get(keyId, this.scope.id);
        if (value === undefined) return null;
        values.push(value);
      }
      return values;
    };

    const disposeChild = (): void => {
      if (activeChild === null) return;
      const child = activeChild;
      activeChild = null;
      child.scope.dispose();
    };

    const reconcile = (): void => {
      if (disposed) return;
      disposeChild();
      const values = readValues();
      if (values === null) return;
      const child = this.fork(`${this.scope.id}:inject`);
      activeChild = child;
      try {
        const cleanup = setup(child, ...(values as unknown as ResolvedDeps<D>));
        if (typeof cleanup === 'function') child.scope.effect(cleanup);
      } catch (err) {
        if (activeChild === child) activeChild = null;
        child.scope.dispose();
        throw err;
      }
    };

    for (const keyId of keyIds) {
      const off = this.state.registry.onServiceChange(keyId, () => {
        if (disposed) return;
        if (this.isBatching) pending = true;
        else reconcile();
      });
      stops.push(this.scope.effect(off));
    }

    const stopFlush = this.onBatchFlush(() => {
      if (disposed || !pending) return;
      pending = false;
      reconcile();
    });

    const teardown = (): void => {
      if (disposed) return;
      disposed = true;
      for (const stop of stops) stop();
      stopFlush();
      disposeChild();
    };

    const stopInject = this.scope.effect(teardown);
    if (!disposed) reconcile();
    return stopInject;
  }
}
