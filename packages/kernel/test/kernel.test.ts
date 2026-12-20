import { describe, expect, it } from 'vitest';
import {
  Context,
  createServiceKey,
  DISPOSE_SYMBOL,
  PluginScope,
  resolveKeyId,
  type PluginProfiler,
  type ProfilePhase,
} from '@typetree/kernel';

interface Handler {
  id: string;
  chain: string[];
}

interface Label {
  name: string;
}

interface Greeter {
  greet(name: string): string;
}

interface Counter {
  count: number;
}

declare module '@typetree/kernel' {
  interface ServiceMap {
    'svc:greeter': Greeter;
    'svc:counter': Counter;
  }
}

const HANDLER = createServiceKey<Handler>('test:handler');
const NUM = createServiceKey<number>('test:num');
const DEP_A = createServiceKey<Label>('test:depA');
const DEP_B = createServiceKey<Label>('test:depB');

describe('ordered service chain and recomposition', () => {
  it('recomposes C(B(base)) and survives out-of-order wrap disposal', () => {
    const ctx = new Context('root');
    const base: Handler = { id: 'base', chain: ['base'] };

    const provide = ctx.provideService(HANDLER, base);
    const wrapB = ctx.wrapService(HANDLER, (prev) => ({
      id: 'B',
      chain: [...prev.chain, 'B'],
    }));
    const wrapC = ctx.wrapService(HANDLER, (prev) => ({
      id: 'C',
      chain: [...prev.chain, 'C'],
    }));

    expect(ctx.getService(HANDLER)).toEqual({
      id: 'C',
      chain: ['base', 'B', 'C'],
    });

    // Out-of-order disposal of B must not kill C or leave a dangling reference.
    wrapB();
    expect(ctx.getService(HANDLER)).toEqual({
      id: 'C',
      chain: ['base', 'C'],
    });

    wrapC();
    expect(ctx.getService(HANDLER)).toEqual({
      id: 'base',
      chain: ['base'],
    });

    provide();
    expect(ctx.getService(HANDLER)).toBeUndefined();
  });

  it('supports wrappers registered before provide, overrides, and duplicate provide errors', () => {
    const ctx = new Context('root');
    const base: Handler = { id: 'base', chain: ['base'] };

    const wrap = ctx.wrapService(HANDLER, (prev) => ({
      id: 'wrapped',
      chain: [...prev.chain, 'W'],
    }));
    expect(ctx.getService(HANDLER)).toBeUndefined();

    const provide = ctx.provideService(HANDLER, base);
    expect(ctx.getService(HANDLER)).toEqual({
      id: 'wrapped',
      chain: ['base', 'W'],
    });

    expect(() => ctx.provideService(HANDLER, base)).toThrow(/already has a base provider/);

    const override1 = ctx.overrideService(HANDLER, { id: 'o1', chain: ['o1'] });
    expect(ctx.getService(HANDLER)?.id).toBe('o1');

    const override2 = ctx.overrideService(HANDLER, { id: 'o2', chain: ['o2'] });
    expect(ctx.getService(HANDLER)?.id).toBe('o2');

    // Dispose an earlier override out of order: the latest override stays effective.
    override1();
    expect(ctx.getService(HANDLER)?.id).toBe('o2');

    // Disposing the remaining override restores the previous base + wrapper chain.
    override2();
    expect(ctx.getService(HANDLER)).toEqual({
      id: 'wrapped',
      chain: ['base', 'W'],
    });

    wrap();
    expect(ctx.getService(HANDLER)).toEqual({
      id: 'base',
      chain: ['base'],
    });

    provide();
    expect(ctx.getService(HANDLER)).toBeUndefined();

    const reProvided = ctx.provideService(HANDLER, base);
    expect(ctx.getService(HANDLER)).toEqual(base);
    reProvided();
    expect(ctx.getService(HANDLER)).toBeUndefined();
  });

  it('validates service keys and resolves ids', () => {
    expect(() => createServiceKey('')).toThrow();
    const key = createServiceKey<number>('x');
    expect(resolveKeyId(key)).toBe('x');
    expect(resolveKeyId('svc:counter')).toBe('svc:counter');
  });
});

describe('batched recomposition', () => {
  it('coalesces 20 wrapped plugins into one recompose, one change, and one flush', () => {
    const ctx = new Context('root');
    const phases: ProfilePhase[] = [];
    const profiler: PluginProfiler = {
      onPhase(_pluginId, phase) {
        phases.push(phase);
      },
    };
    ctx.setProfiler(profiler);

    ctx.provideService(NUM, 0);
    let changes = 0;
    let flushes = 0;
    ctx.onServiceChange(NUM, () => {
      changes++;
    });
    ctx.onBatchFlush(() => {
      flushes++;
    });

    phases.length = 0;

    ctx.batch(() => {
      ctx.batch(() => {
        for (let i = 0; i < 10; i++) {
          ctx.wrapService(NUM, (v) => v + 1);
        }
      });
      expect(ctx.isBatching).toBe(true);
      expect(changes).toBe(0);
      expect(flushes).toBe(0);
      for (let i = 0; i < 10; i++) {
        ctx.wrapService(NUM, (v) => v + 1);
      }
    });

    expect(ctx.isBatching).toBe(false);
    expect(ctx.getService(NUM)).toBe(20);
    expect(phases.filter((p) => p === 'recompose')).toHaveLength(1);
    expect(changes).toBe(1);
    expect(flushes).toBe(1);
  });

  it('returns fresh values from getService mid-batch without notifying early', () => {
    const ctx = new Context('root');
    ctx.provideService(NUM, 1);

    let changes = 0;
    let midValue: number | undefined;
    ctx.onServiceChange(NUM, () => {
      changes++;
    });

    ctx.batch(() => {
      ctx.overrideService(NUM, 2);
      midValue = ctx.getService(NUM);
      expect(changes).toBe(0);
    });

    expect(midValue).toBe(2);
    expect(ctx.getService(NUM)).toBe(2);
    expect(changes).toBe(1);
  });
});

describe('PluginScope', () => {
  it('disposes in LIFO order, aborts signal, is idempotent, and collects errors', () => {
    const scope = new PluginScope('plugin-a');
    const order: string[] = [];
    let abortedInFirst = false;
    let abortedInSecond = false;

    scope.effect(() => {
      abortedInSecond = scope.signal.aborted;
      order.push('first');
    });
    scope.effect(() => {
      abortedInFirst = scope.signal.aborted;
      order.push('second');
      throw new Error('boom');
    });

    const resource = {
      disposed: 0,
      [Symbol.dispose]() {
        this.disposed++;
        order.push('resource');
      },
    };
    expect(scope.use(resource)).toBe(resource);

    let fallbackDisposed = 0;
    const fallback = {
      [DISPOSE_SYMBOL]() {
        fallbackDisposed++;
        order.push('fallback');
      },
    } as unknown as { [Symbol.dispose](): void };
    expect(scope.use(fallback)).toBe(fallback);

    scope.dispose();

    expect(scope.disposed).toBe(true);
    expect(scope.signal.aborted).toBe(true);
    expect(abortedInFirst).toBe(true);
    expect(abortedInSecond).toBe(true);
    expect(order).toEqual(['fallback', 'resource', 'second', 'first']);
    expect(resource.disposed).toBe(1);
    expect(fallbackDisposed).toBe(1);
    expect(scope.errors).toHaveLength(1);
    expect((scope.errors[0] as Error).message).toBe('boom');

    // Second dispose is a no-op.
    scope.dispose();
    expect(resource.disposed).toBe(1);
    expect(fallbackDisposed).toBe(1);
    expect(order).toEqual(['fallback', 'resource', 'second', 'first']);
    expect(scope.errors).toHaveLength(1);
  });

  it('handles idempotent effect stops, post-dispose effects, and Symbol.dispose', () => {
    const scope = new PluginScope('plugin-b');
    let calls = 0;
    const stop = scope.effect(() => {
      calls++;
    });

    stop();
    stop();
    expect(calls).toBe(1);

    scope.dispose();
    expect(calls).toBe(1);

    let immediate = 0;
    const noop = scope.effect(() => {
      immediate++;
      throw new Error('late');
    });
    noop();
    expect(immediate).toBe(1);
    expect(scope.errors).toHaveLength(1);

    const other = new PluginScope('plugin-c');
    other[DISPOSE_SYMBOL]();
    expect(other.disposed).toBe(true);
    expect(other.signal.aborted).toBe(true);
  });
});

describe('inject', () => {
  it('mounts deferred, tears down on removal, remounts on replacement, and coalesces batch', () => {
    const ctx = new Context('root');
    const events: string[] = [];
    const children: Context[] = [];
    let cleanups = 0;

    const stopInject = ctx.inject([DEP_A, DEP_B], (child, a, b) => {
      events.push(`mount:${a.name}:${b.name}`);
      children.push(child);
      child.scope.effect(() => {
        events.push(`child-dispose:${child.scope.id}`);
      });
      return () => {
        cleanups++;
        events.push('setup-cleanup');
      };
    });

    expect(events).toEqual([]);

    ctx.provideService(DEP_A, { name: 'a1' });
    expect(events).toEqual([]);

    const provideB = ctx.provideService(DEP_B, { name: 'b1' });
    expect(events.filter((e) => e.startsWith('mount:'))).toEqual(['mount:a1:b1']);
    expect(children).toHaveLength(1);
    const child1 = children[0]!;

    // Removing a dependency disposes the active child.
    provideB();
    expect(child1.scope.disposed).toBe(true);
    expect(cleanups).toBe(1);

    // Restoring the dependency remounts.
    ctx.provideService(DEP_B, { name: 'b2' });
    expect(events.filter((e) => e.startsWith('mount:'))).toEqual([
      'mount:a1:b1',
      'mount:a1:b2',
    ]);
    const child2 = children[1]!;

    // Hot replacement via override disposes and remounts with the new service.
    ctx.overrideService(DEP_A, { name: 'a2' });
    expect(child2.scope.disposed).toBe(true);
    expect(cleanups).toBe(2);
    expect(events.filter((e) => e.startsWith('mount:'))).toEqual([
      'mount:a1:b1',
      'mount:a1:b2',
      'mount:a2:b2',
    ]);
    const child3 = children[2]!;

    // Replacing both deps inside one batch yields exactly one disposal + remount.
    const mountsBeforeBatch = events.filter((e) => e.startsWith('mount:')).length;
    const cleanupsBeforeBatch = cleanups;
    ctx.batch(() => {
      ctx.overrideService(DEP_A, { name: 'a3' });
      ctx.wrapService(DEP_B, (prev) => ({ name: `${prev.name}+w` }));
      expect(child3.scope.disposed).toBe(false);
      expect(cleanups).toBe(cleanupsBeforeBatch);
    });

    expect(child3.scope.disposed).toBe(true);
    expect(cleanups).toBe(cleanupsBeforeBatch + 1);
    const mountsAfterBatch = events.filter((e) => e.startsWith('mount:'));
    expect(mountsAfterBatch).toHaveLength(mountsBeforeBatch + 1);
    expect(mountsAfterBatch[mountsAfterBatch.length - 1]).toBe('mount:a3:b2+w');

    const child4 = children[children.length - 1]!;
    expect(child4.scope.disposed).toBe(false);

    stopInject();
    expect(child4.scope.disposed).toBe(true);

    // After stopping, further service changes do not remount.
    const mountsAfterStop = events.filter((e) => e.startsWith('mount:')).length;
    ctx.overrideService(DEP_A, { name: 'a4' });
    expect(events.filter((e) => e.startsWith('mount:'))).toHaveLength(mountsAfterStop);
  });

  it('tears down the active child when its owning scope is disposed', () => {
    const ctx = new Context('root');
    ctx.provideService(DEP_A, { name: 'a' });
    ctx.provideService(DEP_B, { name: 'b' });

    let child: Context | null = null;
    ctx.inject([DEP_A, DEP_B], (sub) => {
      child = sub;
    });

    expect(child).not.toBeNull();
    ctx.scope.dispose();
    expect(child!.scope.disposed).toBe(true);
  });
});

describe('ServiceMap declaration merging', () => {
  it('supports merged keys at compile time and runtime', () => {
    const ctx = new Context('root');
    const greeter: Greeter = { greet: (name) => `hi ${name}` };

    const stopGreeter = ctx.provideService('svc:greeter', greeter);
    const current: Greeter | undefined = ctx.getService('svc:greeter');
    expect(current?.greet('x')).toBe('hi x');

    const changes: Array<[Greeter | undefined, Greeter | undefined]> = [];
    const stopWatch = ctx.onServiceChange('svc:greeter', (next, prev) => {
      changes.push([next, prev]);
    });
    expect(resolveKeyId('svc:greeter')).toBe('svc:greeter');

    stopGreeter();
    expect(ctx.getService('svc:greeter')).toBeUndefined();
    expect(changes).toHaveLength(1);
    expect(changes[0]?.[0]).toBeUndefined();
    expect(changes[0]?.[1]?.greet('y')).toBe('hi y');
    stopWatch();

    ctx.provideService('svc:counter', { count: 1 });
    const stopWrap = ctx.wrapService('svc:counter', (prev) => ({ count: prev.count + 1 }));
    expect(ctx.getService('svc:counter')?.count).toBe(2);
    stopWrap();
    expect(ctx.getService('svc:counter')?.count).toBe(1);
  });
});
