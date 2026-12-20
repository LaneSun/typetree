import { describe, expect, it } from 'vitest';
import { Context, PluginScope } from '@typetree/kernel';
import {
  computed,
  defineFacet,
  effect,
  FacetRegistry,
  FocusLayer,
  FocusStack,
  I18nRegistry,
  NodeKind,
  Prec,
  type FocusFrame,
  type FocusKeyEvent,
  type FocusLayer as FocusLayerType,
} from '@typetree/core';

describe('FocusStack', () => {
  it('blocks lower layers, orders by layer, and pops one layer per escape', () => {
    const stack = new FocusStack();
    const keyCalls: string[] = [];
    const cancelCalls: string[] = [];
    let overlayKeyResult = false;

    const makeFrame = (
      id: string,
      layer: FocusLayerType,
      result = false,
    ): FocusFrame => ({
      id,
      layer,
      onKey(event: FocusKeyEvent): boolean {
        keyCalls.push(`${id}:${event.key}`);
        return result;
      },
      onCancel(): void {
        cancelCalls.push(id);
      },
    });

    const canvasFrame = makeFrame('canvas', FocusLayer.CanvasNav);
    const edgeFrame = makeFrame('edge', FocusLayer.EdgeInsert);
    const inlineFrame = makeFrame('inline', FocusLayer.InlineEdit);
    const overlayFrame: FocusFrame = {
      id: 'overlay',
      layer: FocusLayer.Overlay,
      onKey(event: FocusKeyEvent): boolean {
        keyCalls.push(`overlay:${event.key}`);
        return overlayKeyResult;
      },
      onCancel(): void {
        cancelCalls.push('overlay');
      },
    };

    const disposeCanvas = stack.push(canvasFrame);
    const disposeEdge = stack.push(edgeFrame);
    const disposeInline = stack.push(inlineFrame);
    const disposeOverlay = stack.push(overlayFrame);

    expect(stack.size).toBe(4);
    expect(stack.frames.map((frame) => frame.layer)).toEqual([
      FocusLayer.CanvasNav,
      FocusLayer.EdgeInsert,
      FocusLayer.InlineEdit,
      FocusLayer.Overlay,
    ]);
    expect(stack.top()).toBe(overlayFrame);
    expect(stack.top.value).toBe(overlayFrame);
    expect(stack.activeLayer()).toBe(FocusLayer.Overlay);
    expect(stack.activeLayer.value).toBe(FocusLayer.Overlay);

    // Top layer returning false still applies no fallthrough to lower layers.
    expect(stack.dispatchKey({ key: 'Enter' })).toBe(false);
    overlayKeyResult = true;
    expect(stack.dispatchKey({ key: 'Escape', code: 'Escape' })).toBe(true);
    overlayKeyResult = false;
    expect(stack.dispatchKey({ key: 'Tab', shiftKey: true })).toBe(false);
    expect(keyCalls).toEqual([
      'overlay:Enter',
      'overlay:Escape',
      'overlay:Tab',
    ]);
    expect(cancelCalls).toEqual([]);

    expect(stack.escape()).toBe(true);
    expect(cancelCalls).toEqual(['overlay']);
    expect(stack.top()).toBe(inlineFrame);
    expect(stack.activeLayer()).toBe(FocusLayer.InlineEdit);
    expect(stack.size).toBe(3);

    expect(stack.escape()).toBe(true);
    expect(cancelCalls).toEqual(['overlay', 'inline']);
    expect(stack.top()).toBe(edgeFrame);
    expect(stack.activeLayer()).toBe(FocusLayer.EdgeInsert);
    expect(stack.size).toBe(2);

    expect(stack.escape()).toBe(true);
    expect(cancelCalls).toEqual(['overlay', 'inline', 'edge']);
    expect(stack.top()).toBe(canvasFrame);
    expect(stack.activeLayer()).toBe(FocusLayer.CanvasNav);
    expect(stack.size).toBe(1);

    expect(stack.escape()).toBe(true);
    expect(cancelCalls).toEqual(['overlay', 'inline', 'edge', 'canvas']);
    expect(stack.top()).toBeNull();
    expect(stack.activeLayer()).toBeNull();
    expect(stack.size).toBe(0);

    expect(stack.escape()).toBe(false);
    expect(stack.dispatchKey({ key: 'a' })).toBe(false);
    expect(cancelCalls).toEqual(['overlay', 'inline', 'edge', 'canvas']);

    // Idempotent disposers remove exactly one entry and never invoke onCancel.
    disposeOverlay();
    disposeOverlay();
    disposeInline();
    disposeEdge();
    disposeCanvas();
    expect(stack.size).toBe(0);
    expect(cancelCalls).toEqual(['overlay', 'inline', 'edge', 'canvas']);
  });

  it('keeps higher layers on top for out-of-order pushes and equal layers are LIFO', () => {
    const stack = new FocusStack();
    const calls: string[] = [];
    const overlay: FocusFrame = {
      id: 'overlay',
      layer: FocusLayer.Overlay,
      onKey: () => {
        calls.push('overlay-key');
        return false;
      },
      onCancel: () => calls.push('overlay-cancel'),
    };
    const edge: FocusFrame = {
      id: 'edge',
      layer: FocusLayer.EdgeInsert,
      onKey: () => {
        calls.push('edge-key');
        return true;
      },
      onCancel: () => calls.push('edge-cancel'),
    };
    const cancelOverlay = stack.push(overlay);
    stack.push(edge);

    expect(stack.size).toBe(2);
    expect(stack.frames.map((frame) => frame.id)).toEqual(['edge', 'overlay']);
    expect(stack.top()).toBe(overlay);
    expect(stack.activeLayer()).toBe(FocusLayer.Overlay);
    expect(stack.dispatchKey({ key: 'x' })).toBe(false);
    expect(calls).toEqual(['overlay-key']);

    // Equal layer pushes are LIFO.
    const inlineA: FocusFrame = {
      id: 'inline-a',
      layer: FocusLayer.InlineEdit,
      onCancel: () => calls.push('inline-a-cancel'),
    };
    const inlineB: FocusFrame = {
      id: 'inline-b',
      layer: FocusLayer.InlineEdit,
      onCancel: () => calls.push('inline-b-cancel'),
    };
    stack.push(inlineA);
    stack.push(inlineB);
    expect(stack.frames.map((frame) => frame.id)).toEqual([
      'edge',
      'inline-a',
      'inline-b',
      'overlay',
    ]);
    expect(stack.top()).toBe(overlay);

    cancelOverlay();
    expect(stack.top()).toBe(inlineB);
    expect(stack.activeLayer()).toBe(FocusLayer.InlineEdit);
    expect(stack.escape()).toBe(true);
    expect(stack.top()).toBe(inlineA);
    expect(stack.escape()).toBe(true);
    expect(stack.top()).toBe(edge);
    expect(calls).toEqual(['overlay-key', 'inline-b-cancel', 'inline-a-cancel']);

    stack.clear();
    expect(stack.size).toBe(0);
    expect(stack.top()).toBeNull();
    expect(stack.activeLayer()).toBeNull();
    expect(stack.escape()).toBe(false);
  });

  it('supports 5-tier FocusLayer hierarchy (Modal=3, Popover=4) with strict nested unwinding', () => {
    expect(FocusLayer.CanvasNav).toBe(0);
    expect(FocusLayer.EdgeInsert).toBe(1);
    expect(FocusLayer.InlineEdit).toBe(2);
    expect(FocusLayer.Overlay).toBe(3);
    expect(FocusLayer.Modal).toBe(3);
    expect(FocusLayer.Popover).toBe(4);

    // 1. CanvasNav(0) -> InlineEdit(2) -> Popover(4)
    const stack1 = new FocusStack();
    const cancels1: string[] = [];
    const keys1: string[] = [];
    const make = (id: string, layer: FocusLayerType): FocusFrame => ({
      id,
      layer,
      onKey: (ev) => {
        keys1.push(`${id}:${ev.key}`);
        return true;
      },
      onCancel: () => cancels1.push(id),
    });

    stack1.push(make('canvas', FocusLayer.CanvasNav));
    stack1.push(make('inline', FocusLayer.InlineEdit));
    stack1.push(make('popover', FocusLayer.Popover));

    expect(stack1.frames.map((f) => [f.id, f.layer])).toEqual([
      ['canvas', 0],
      ['inline', 2],
      ['popover', 4],
    ]);
    expect(stack1.activeLayer()).toBe(FocusLayer.Popover);
    expect(stack1.dispatchKey({ key: 'ArrowDown' })).toBe(true);
    expect(keys1).toEqual(['popover:ArrowDown']);

    expect(stack1.escape()).toBe(true);
    expect(stack1.activeLayer()).toBe(FocusLayer.InlineEdit);
    expect(stack1.top()?.id).toBe('inline');

    expect(stack1.escape()).toBe(true);
    expect(stack1.activeLayer()).toBe(FocusLayer.CanvasNav);
    expect(stack1.top()?.id).toBe('canvas');

    expect(stack1.escape()).toBe(true);
    expect(stack1.activeLayer()).toBeNull();
    expect(cancels1).toEqual(['popover', 'inline', 'canvas']);

    // 2. CanvasNav(0) -> Modal(3) -> Popover(4), including out-of-order push & equal-layer LIFO.
    const stack2 = new FocusStack();
    const cancels2: string[] = [];
    stack2.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onCancel: () => cancels2.push('canvas'),
    });
    stack2.push({
      id: 'popover-1',
      layer: FocusLayer.Popover,
      onCancel: () => cancels2.push('popover-1'),
    });
    // Modal pushed while Popover is active still inserts beneath Popover.
    stack2.push({
      id: 'modal',
      layer: FocusLayer.Modal,
      onCancel: () => cancels2.push('modal'),
    });
    // Second Popover stacks LIFO above first Popover.
    stack2.push({
      id: 'popover-2',
      layer: FocusLayer.Popover,
      onCancel: () => cancels2.push('popover-2'),
    });

    expect(stack2.frames.map((f) => f.id)).toEqual([
      'canvas',
      'modal',
      'popover-1',
      'popover-2',
    ]);
    expect(stack2.escape()).toBe(true);
    expect(stack2.top()?.id).toBe('popover-1');
    expect(stack2.escape()).toBe(true);
    expect(stack2.top()?.id).toBe('modal');
    expect(stack2.activeLayer()).toBe(FocusLayer.Modal);
    expect(stack2.escape()).toBe(true);
    expect(stack2.top()?.id).toBe('canvas');
    expect(stack2.escape()).toBe(true);
    expect(cancels2).toEqual(['popover-2', 'popover-1', 'modal', 'canvas']);
  });

  it('marks popped disposer as consumed in escape() and clear() so late cleanups are safe no-ops', () => {
    const stack = new FocusStack();
    const canvasFrame: FocusFrame = { id: 'canvas', layer: FocusLayer.CanvasNav };
    const modalFrame: FocusFrame = { id: 'modal', layer: FocusLayer.Modal };
    stack.push(canvasFrame);
    stack.push(modalFrame);

    let disposePopover: (() => void) | undefined;
    const popoverFrame: FocusFrame = {
      id: 'popover',
      layer: FocusLayer.Popover,
      onCancel() {
        // Simulate Svelte $effect cleanup running synchronously during onCancel.
        disposePopover?.();
      },
    };
    disposePopover = stack.push(popoverFrame);

    let topUpdates = 0;
    const stopWatch = effect(() => {
      stack.top();
      topUpdates++;
    });
    topUpdates = 0;

    expect(stack.escape()).toBe(true);
    expect(stack.top()).toBe(modalFrame);
    expect(stack.size).toBe(2);
    expect(topUpdates).toBe(1);

    // Re-pushing the exact same frame object and calling the old consumed disposer
    // must NEVER pop the newly pushed frame or trigger signal updates.
    const disposeRePushed = stack.push(popoverFrame);
    expect(stack.top()).toBe(popoverFrame);
    expect(stack.size).toBe(3);
    topUpdates = 0;

    disposePopover();
    disposePopover();
    expect(stack.top()).toBe(popoverFrame);
    expect(stack.size).toBe(3);
    expect(topUpdates).toBe(0);

    // clear() also marks active disposers as consumed.
    stack.clear();
    expect(stack.size).toBe(0);
    const freshFrame: FocusFrame = { id: 'fresh', layer: FocusLayer.Popover };
    stack.push(freshFrame);
    disposeRePushed();
    expect(stack.top()).toBe(freshFrame);
    expect(stack.size).toBe(1);

    stopWatch();
  });
});

describe('FacetRegistry', () => {
  it('keeps defining facets dense, frozen, and validated', () => {
    expect(() => defineFacet('')).toThrow();
    const a = defineFacet<number>('a');
    const b = defineFacet<string>('b');
    const c = defineFacet<boolean>('c');
    expect(b.id).toBe(a.id + 1);
    expect(c.id).toBe(b.id + 1);
    expect(a.name).toBe('a');
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(b)).toBe(true);
    expect(Object.isFrozen(c)).toBe(true);
  });

  it('orders contributions by precedence and ascending registration on ties', () => {
    const registry = new FacetRegistry();
    const facet = defineFacet<string>('color');
    const disposeP1 = registry.register(facet, 'p1', { prec: Prec.Plugin });
    const disposeP2 = registry.register(facet, 'p2');
    const disposeUser = registry.register(facet, 'u', { prec: Prec.UserProfile });
    const disposeFormat = registry.register(facet, 'f', { prec: Prec.Format });
    const disposeCore = registry.register(facet, 'c', { prec: Prec.Core });

    const expected = ['u', 'p1', 'p2', 'f', 'c'];
    for (const kind of [NodeKind.None, NodeKind.Scalar, NodeKind.Mapping, NodeKind.Construct]) {
      expect(registry.query(facet, kind)).toEqual(expected);
      expect(registry.first(facet, kind)).toBe('u');
    }
    expect(Object.isFrozen(registry.query(facet, NodeKind.Scalar))).toBe(true);

    const byKind = registry.byKind(facet);
    expect(byKind).toHaveLength(16);
    expect(byKind[NodeKind.Sequence]).toEqual(expected);

    // Hot-unload middle/highest entries and verify restored ordering.
    disposeUser();
    disposeUser();
    expect(registry.first(facet, NodeKind.Scalar)).toBe('p1');
    expect(registry.query(facet, NodeKind.Scalar)).toEqual(['p1', 'p2', 'f', 'c']);
    disposeCore();
    expect(registry.query(facet, NodeKind.Scalar)).toEqual(['p1', 'p2', 'f']);
    disposeP1();
    disposeP2();
    disposeFormat();
    expect(registry.query(facet, NodeKind.Scalar)).toEqual([]);
    expect(registry.first(facet, NodeKind.Scalar)).toBeUndefined();
  });

  it('applies kind-specific and wildcard registrations to the right buckets', () => {
    const registry = new FacetRegistry();
    const facet = defineFacet<string>('kinds');
    const emptyFacet = defineFacet<string>('empty');

    registry.register(facet, 'all', { prec: Prec.Core });
    registry.register(facet, 'seq', {
      prec: Prec.Plugin,
      kinds: [NodeKind.Sequence],
    });
    registry.register(facet, 'seq-user', {
      prec: Prec.UserProfile,
      kinds: [NodeKind.Sequence, NodeKind.Mapping],
    });

    expect(registry.query(facet, NodeKind.Sequence)).toEqual([
      'seq-user',
      'seq',
      'all',
    ]);
    expect(registry.query(facet, NodeKind.Mapping)).toEqual([
      'seq-user',
      'all',
    ]);
    expect(registry.query(facet, NodeKind.Construct)).toEqual(['all']);
    expect(registry.query(facet, NodeKind.None)).toEqual(['all']);
    expect(registry.query(facet, NodeKind.Error)).toEqual(['all']);

    const byKind = registry.byKind(facet);
    expect(byKind).toHaveLength(16);
    expect(byKind[NodeKind.Sequence]).toEqual(['seq-user', 'seq', 'all']);
    expect(byKind[NodeKind.Mapping]).toEqual(['seq-user', 'all']);
    expect(byKind[NodeKind.Scalar]).toEqual(['all']);

    const emptyByKind = registry.byKind(emptyFacet);
    expect(emptyByKind).toHaveLength(16);
    for (let kind = 0; kind < 16; kind++) {
      expect(emptyByKind[kind]).toEqual([]);
      expect(registry.query(emptyFacet, kind as NodeKind)).toEqual([]);
    }
  });

  it('honors PluginScope disposal and coalesces 20 registrations in one batch flush', () => {
    const ctx = new Context('root');
    const registry = new FacetRegistry(ctx);
    const facet = defineFacet<string>('plugins');
    const scoped = new PluginScope('plugin-a');

    registry.register(facet, 'base', { prec: Prec.Core });
    registry.register(facet, 'scoped', {
      prec: Prec.Plugin,
      scope: scoped,
    });
    expect(registry.query(facet, NodeKind.Scalar)).toEqual(['scoped', 'base']);
    scoped.dispose();
    expect(registry.query(facet, NodeKind.Scalar)).toEqual(['base']);

    const batchFacet = defineFacet<string>('batch');
    const compiledBefore = registry.compileCount;
    ctx.batch(() => {
      for (let i = 0; i < 20; i++) {
        registry.register(batchFacet, `plugin-${i}`, { prec: Prec.Plugin });
      }
      expect(registry.compileCount).toBe(compiledBefore);
    });
    expect(registry.compileCount).toBe(compiledBefore + 1);
    const values = registry.query(batchFacet, NodeKind.Mapping);
    expect(values).toHaveLength(20);
    expect(values[0]).toBe('plugin-0');
    expect(values[19]).toBe('plugin-19');

    // Query during a batch flushes immediately and the later batch flush is a no-op.
    const queryDuringBatchFacet = defineFacet<string>('batch-query');
    const compiledBeforeSecond = registry.compileCount;
    ctx.batch(() => {
      registry.register(queryDuringBatchFacet, 'a', { prec: Prec.Plugin });
      registry.register(queryDuringBatchFacet, 'b', { prec: Prec.Format });
      expect(registry.compileCount).toBe(compiledBeforeSecond);
      expect(registry.query(queryDuringBatchFacet, NodeKind.Scalar)).toEqual([
        'a',
        'b',
      ]);
      expect(registry.compileCount).toBe(compiledBeforeSecond + 1);
    });
    expect(registry.compileCount).toBe(compiledBeforeSecond + 1);
  });

  it('produces cross-bundle idempotent Facet IDs via globalThis symbol registry', () => {
    const first = defineFacet<string>('typetree.cross-bundle.test');
    const second = defineFacet<string>('typetree.cross-bundle.test');
    expect(second.id).toBe(first.id);
    expect(second.name).toBe('typetree.cross-bundle.test');

    // Verify backing store lives on globalThis[Symbol.for('typetree.facetIds.v1')].
    const storeSym = Symbol.for('typetree.facetIds.v1');
    const store = (
      globalThis as Record<PropertyKey, unknown>
    )[storeSym] as { ids: Map<string, number>; nextId: number };
    expect(store).toBeDefined();
    expect(store.ids).toBeInstanceOf(Map);
    expect(store.ids.get('typetree.cross-bundle.test')).toBe(first.id);

    // Next fresh facet advances strictly by 1 without gaps from duplicate lookups.
    const nextBefore = store.nextId;
    const third = defineFacet<string>('typetree.cross-bundle.test');
    expect(third.id).toBe(first.id);
    expect(store.nextId).toBe(nextBefore);

    const fresh = defineFacet<number>('typetree.cross-bundle.fresh');
    expect(fresh.id).toBe(nextBefore);
    expect(store.nextId).toBe(nextBefore + 1);

    // Two independent Facet objects with the same name share buckets in FacetRegistry.
    const registry = new FacetRegistry();
    const off = registry.register(first, 'from-bundle-a', {
      kinds: [NodeKind.Scalar],
    });
    expect(registry.query(second, NodeKind.Scalar)).toEqual(['from-bundle-a']);
    off();
    expect(registry.query(second, NodeKind.Scalar)).toEqual([]);
  });

  it('exposes reactive version signal incremented on recompile and coalesced across batches', () => {
    const ctx = new Context('root');
    const registry = new FacetRegistry(ctx);
    const facet = defineFacet<string>('typetree.reactive.version');

    expect(registry.version()).toBe(0);
    expect(registry.version.value).toBe(0);

    const observed: number[] = [];
    const latestScalarValues = computed(() => {
      registry.version();
      return registry.query(facet, NodeKind.Scalar);
    });
    const stop = effect(() => {
      observed.push(registry.version());
    });

    expect(observed).toEqual([0]);
    expect(latestScalarValues()).toEqual([]);

    const offA = registry.register(facet, 'alpha', { kinds: [NodeKind.Scalar] });
    expect(registry.version()).toBe(1);
    expect(observed).toEqual([0, 1]);
    expect(latestScalarValues()).toEqual(['alpha']);

    // Batch 5 registrations -> single version bump!
    ctx.batch(() => {
      for (let i = 0; i < 5; i++) {
        registry.register(facet, `batched-${i}`, { kinds: [NodeKind.Scalar] });
      }
      expect(registry.version.peek()).toBe(1);
    });
    expect(registry.version()).toBe(2);
    expect(observed).toEqual([0, 1, 2]);
    expect(latestScalarValues()).toHaveLength(6);

    // Hot-unload bumps version and updates computed subscribers.
    offA();
    expect(registry.version()).toBe(3);
    expect(observed).toEqual([0, 1, 2, 3]);
    expect(latestScalarValues()).toHaveLength(5);

    stop();
  });
});

describe('I18nRegistry', () => {
  it('interpolates params, falls back through en-US, supports namespaces, and is reactive', () => {
    const i18n = new I18nRegistry();
    expect(i18n.locale()).toBe('en-US');
    expect(i18n.locale.value).toBe('en-US');

    const offEn = i18n.register('en-US', {
      greeting: 'Hello {user}, you have {n} items',
      onlyEn: 'English only',
    });
    const offDialog = i18n.register(
      'en-US',
      { title: 'Dialog', save: 'Save' },
      'dialog',
    );
    const offJa = i18n.register('ja-JP', {
      greeting: 'こんにちは {user}、{n} 件',
    });
    const offJaDialog = i18n.register('ja-JP', { title: 'ダイアログ' }, 'dialog');

    expect(i18n.t('greeting', { user: 'Ada', n: 3 })).toBe(
      'Hello Ada, you have 3 items',
    );
    expect(i18n.t('greeting', { user: 'Ada' })).toBe(
      'Hello Ada, you have {n} items',
    );

    const protoParams = Object.create({ user: 'proto' }) as Record<string, string | number>;
    protoParams.n = 0;
    expect(i18n.t('greeting', protoParams)).toBe(
      'Hello {user}, you have 0 items',
    );

    const title = computed(() => i18n.t('dialog.title'));
    const greeting = computed(() => i18n.t('greeting', { user: 'Grace', n: 1 }));
    expect(title()).toBe('Dialog');
    expect(greeting()).toBe('Hello Grace, you have 1 items');

    i18n.setLocale('ja-JP');
    expect(i18n.locale()).toBe('ja-JP');
    expect(title()).toBe('ダイアログ');
    expect(greeting()).toBe('こんにちは Grace、1 件');
    expect(i18n.t('onlyEn')).toBe('English only');
    expect(i18n.t('raw.missing.key')).toBe('raw.missing.key');
    expect(i18n.t('dialog.save')).toBe('Save');

    // Hot-unload falls back to en-US and bumps reactively.
    offJaDialog();
    offJaDialog();
    expect(title()).toBe('Dialog');

    offJa();
    expect(greeting()).toBe('Hello Grace, you have 1 items');

    // Stacked registrations restore the earlier value when unloaded out of order.
    const offOverride = i18n.register('en-US', { title: 'Dialog Override' }, 'dialog');
    expect(title()).toBe('Dialog Override');
    offDialog();
    expect(title()).toBe('Dialog Override');
    offOverride();
    expect(title()).toBe('dialog.title');
    offEn();
    expect(i18n.t('onlyEn')).toBe('onlyEn');

    // Namespace falsy handling.
    const offBlankNs = i18n.register('en-US', { plain: 'Plain' }, '');
    expect(i18n.t('plain')).toBe('Plain');
    offBlankNs();
    expect(i18n.t('plain')).toBe('plain');
  });
});
