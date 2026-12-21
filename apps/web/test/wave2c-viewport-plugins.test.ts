import { describe, expect, it, vi } from 'vitest';
import { Context } from '@typetree/kernel';
import {
  DocStore,
  FacetRegistry,
  NONE_ID,
  NodeKind,
  Prec,
  type NodeId,
} from '@typetree/core';
import {
  CustomPainterFacet,
  DomSlotFacet,
  FacetRegistryKey,
  LensFacet,
  defineExtension,
  type LensDescriptorPatch,
  type LensPlugin,
  type PluginCustomPainter,
  type PluginDomSlot,
} from '@typetree/plugin-sdk';
import {
  createJsonAtomicWidgetSlots,
  createJsonViewStateStore,
  mappingPairsOf,
  parseJsoncWithMeta,
  type JsonViewStateStore,
} from '@typetree/plugin-json';
import {
  BUILTIN_JSON_LENS_IDS,
  BUILTIN_LENS_MODES,
  collectPluginCustomPainters,
  createViewportDescriber,
  mergePluginDomSlots,
} from '../src/viewport/plugin-render-registry.js';
import { findFirstTabularNodeForViewport } from '../src/viewport/viewport-helpers.js';

const encoder = new TextEncoder();

function createHost() {
  const rootCtx = new Context('wave2c-root');
  const facets = new FacetRegistry(rootCtx);
  rootCtx.provideService(FacetRegistryKey, facets);
  return { rootCtx, facets };
}

function parseStore(text: string): DocStore {
  const parsed = parseJsoncWithMeta(encoder.encode(text));
  return DocStore.fromTape(
    parsed.tape,
    parsed.rootId,
    parsed.sourceBytes,
    parsed.keys,
  );
}

function valueIdOf(
  store: DocStore,
  mappingId: NodeId,
  key: string,
): NodeId {
  const pair = mappingPairsOf(store.reader, mappingId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) throw new Error(`Missing key ${key}`);
  return pair.valueId;
}

function makePainter(id: string): PluginCustomPainter {
  return {
    id,
    cachePolicy: 'offscreen-bitmap',
    measure: vi.fn(() => ({ width: 48, height: 20 })),
    paint: vi.fn(),
    hitTest: vi.fn(() => null),
  };
}

function makeSlot(poolKey: string): PluginDomSlot {
  return {
    poolKey,
    fastScrollFallback: 'live',
    measure: vi.fn(() => ({ width: 96, height: 28 })),
    mount: vi.fn(),
    update: vi.fn(),
    unmount: vi.fn(),
  };
}

describe('viewport plugin render registry', () => {
  it('collects global CustomPainterFacet and DomSlotFacet entries and cleans up without mutating base slots', () => {
    const { rootCtx, facets } = createHost();
    const painter = makePainter('acme.painter');
    const slot = makeSlot('acme.slot');
    const baseSlots = createJsonAtomicWidgetSlots({
      onCommitScalar: () => {},
    });
    const baseKeys = [...baseSlots.keys()];
    expect(baseKeys.length).toBeGreaterThan(0);

    const extension = defineExtension({
      id: 'acme.render.extension',
      activate(api) {
        api.registerCustomPainter(painter, Prec.Format);
        api.registerDomSlot(slot, Prec.Format);
      },
    });
    const mounted = extension.mount(rootCtx);

    const painters = collectPluginCustomPainters(facets);
    expect([...painters.keys()]).toEqual(['acme.painter']);
    const bridged = painters.get('acme.painter');
    expect(bridged).toBeDefined();
    expect(bridged?.id).toBe('acme.painter');
    expect(bridged?.cachePolicy).toBe('offscreen-bitmap');
    expect(bridged?.measure(undefined as never, NONE_ID, 100, 40)).toEqual({
      width: 48,
      height: 20,
    });
    expect(painter.measure).toHaveBeenCalledTimes(1);
    expect(
      bridged?.hitTest?.(1, 2, { x: 0, y: 0, width: 10, height: 10 }, undefined as never, NONE_ID),
    ).toBeNull();

    const merged = mergePluginDomSlots(baseSlots, facets);
    expect(merged).not.toBe(baseSlots);
    expect(baseSlots.has('acme.slot')).toBe(false);
    expect(merged.has('acme.slot')).toBe(true);
    expect(merged.get('acme.slot')).toBe(slot);
    for (const key of baseKeys) {
      expect(merged.get(key)).toBe(baseSlots.get(key));
    }
    expect([...baseSlots.keys()]).toEqual(baseKeys);

    mounted.dispose();
    expect(collectPluginCustomPainters(facets).size).toBe(0);
    const afterDispose = mergePluginDomSlots(baseSlots, facets);
    expect(afterDispose.has('acme.slot')).toBe(false);
    for (const key of baseKeys) {
      expect(afterDispose.get(key)).toBe(baseSlots.get(key));
    }

    // Direct facet disposal also removes the global contributions.
    const disposePainter = facets.register(CustomPainterFacet, painter);
    const disposeSlot = facets.register(DomSlotFacet, slot);
    expect(collectPluginCustomPainters(facets).has('acme.painter')).toBe(true);
    expect(mergePluginDomSlots(baseSlots, facets).has('acme.slot')).toBe(true);
    disposePainter();
    disposeSlot();
    expect(collectPluginCustomPainters(facets).size).toBe(0);
    expect(mergePluginDomSlots(baseSlots, facets).has('acme.slot')).toBe(false);
  });
});

describe('createViewportDescriber', () => {
  function createDescriberHarness(
    options?: {
      readonly overridesByNode?: ReadonlyMap<NodeId, string>;
    },
  ) {
    const store = parseStore('{"name":"ada","count":1}');
    const reader = store.reader;
    const ctx = new Context('wave2c-describer');
    const facets = new FacetRegistry(ctx);
    const baseDescriber = vi.fn((_r, nodeId: NodeId) => ({
      nodeId,
      surface: 'inline' as const,
      decor: 'none' as const,
      hue: 'neutral' as const,
      text: 'BASE',
      placeholderText: 'base-placeholder',
      diagnosticSeverity: 'warning' as const,
    }));
    const viewState: JsonViewStateStore =
      options?.overridesByNode === undefined
        ? createJsonViewStateStore()
        : ({
            get: (nodeId: NodeId) => {
              const mode = options.overridesByNode?.get(nodeId);
              return mode === undefined ? undefined : { lensMode: mode };
            },
          } as unknown as JsonViewStateStore);
    const describe = createViewportDescriber({
      baseDescriber,
      facets,
      getStore: () => store,
      viewState,
      resolveSchemaType: (_reader, nodeId) =>
        nodeId === valueIdOf(store, reader.rootId, 'name')
          ? 'x-schema/name'
          : undefined,
    });
    return { store, reader, facets, baseDescriber, viewState, describe };
  }

  it('dispatches plugin LensFacet patches over base and ignores built-in JSON lens IDs', () => {
    expect([...BUILTIN_JSON_LENS_IDS].sort()).toEqual([
      'json.block',
      'json.matrix',
      'json.raw',
      'json.table',
    ]);
    expect([...BUILTIN_LENS_MODES].sort()).toEqual([
      'auto',
      'block',
      'matrix',
      'raw',
      'table',
    ]);

    const { store, reader, facets, baseDescriber, describe } =
      createDescriberHarness();
    const nameId = valueIdOf(store, reader.rootId, 'name');

    for (const builtinId of BUILTIN_JSON_LENS_IDS) {
      facets.register(LensFacet, {
        id: builtinId,
        labelKey: builtinId,
        priority: Prec.Format,
        canRender: () => true,
        render: () => ({
          surface: 'fill',
          decor: 'none',
          hue: 'red',
          text: `BUILTIN:${builtinId}`,
        }),
      } as LensPlugin);
    }

    const baseOnly = describe(reader, nameId);
    expect(baseOnly.text).toBe('BASE');
    expect(baseOnly.diagnosticSeverity).toBe('warning');
    expect(baseOnly.placeholderText).toBe('base-placeholder');
    expect(baseDescriber).toHaveBeenCalledTimes(1);

    const canRender = vi.fn(() => true);
    facets.register(LensFacet, {
      id: 'acme.lens',
      labelKey: 'acme.lens',
      priority: Prec.Plugin,
      canRender,
      render: () => ({
        customPainterId: 'acme.painter',
        badgeText: 'LIVE',
      }),
    } as LensPlugin<LensDescriptorPatch>);

    const patched = describe(reader, nameId);
    expect(patched).toEqual({
      nodeId: nameId,
      surface: 'inline',
      decor: 'none',
      hue: 'neutral',
      text: 'BASE',
      placeholderText: 'base-placeholder',
      diagnosticSeverity: 'warning',
      customPainterId: 'acme.painter',
      badgeText: 'LIVE',
    });
    expect(baseDescriber).toHaveBeenCalledTimes(2);
    expect(canRender).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: nameId,
        kind: NodeKind.Scalar,
        schemaType: 'x-schema/name',
      }),
    );
  });

  it('honors explicit non-built-in plugin lensMode overrides and ignores built-in modes', () => {
    const store = parseStore('{"value":123}');
    const targetId = valueIdOf(store, store.reader.rootId, 'value');
    const overrides = new Map<NodeId, string>();

    const ctx = new Context('wave2c-override');
    const facets = new FacetRegistry(ctx);
    const baseDescriber = vi.fn((_r, nodeId: NodeId) => ({
      nodeId,
      surface: 'inline' as const,
      decor: 'none' as const,
      hue: 'neutral' as const,
      text: 'BASE',
    }));
    const viewState = {
      get: (nodeId: NodeId) => {
        const mode = overrides.get(nodeId);
        return mode === undefined ? undefined : { lensMode: mode };
      },
    } as unknown as JsonViewStateStore;
    const describe = createViewportDescriber({
      baseDescriber,
      facets,
      getStore: () => store,
      viewState,
    });

    facets.register(LensFacet, {
      id: 'acme.high',
      labelKey: 'acme.high',
      priority: Prec.Plugin,
      canRender: () => true,
      render: () => ({ text: 'HIGH', badgeText: 'H' }),
    } as LensPlugin);
    facets.register(LensFacet, {
      id: 'acme.low',
      labelKey: 'acme.low',
      priority: Prec.Format,
      canRender: () => true,
      render: () => ({ text: 'LOW', badgeText: 'L' }),
    } as LensPlugin);

    expect(describe(store.reader, targetId).text).toBe('HIGH');

    // Built-in modes never override plugin dispatch.
    overrides.set(targetId, 'table');
    expect(describe(store.reader, targetId).text).toBe('HIGH');

    // Explicit non-built-in plugin lensMode selects that plugin lens.
    overrides.set(targetId, 'acme.low');
    const low = describe(store.reader, targetId);
    expect(low.text).toBe('LOW');
    expect(low.badgeText).toBe('L');
  });
});

describe('findFirstTabularNodeForViewport', () => {
  it('returns structured object-arrays before any fallback root', () => {
    const store = parseStore(
      '{"meta":{"x":1},"rows":[{"a":1,"b":2},{"a":3,"b":4}]}',
    );
    const rowsId = valueIdOf(store, store.reader.rootId, 'rows');
    expect(findFirstTabularNodeForViewport(store.reader, store.reader.rootId)).toBe(
      rowsId,
    );
  });

  it('falls back cleanly to flat-object, primitive-array, and matrix-2d-array roots', () => {
    const flat = parseStore('{"a":1,"b":2}');
    expect(
      findFirstTabularNodeForViewport(flat.reader, flat.reader.rootId),
    ).toBe(flat.reader.rootId);

    const primitiveArray = parseStore('[1,2,3]');
    expect(
      findFirstTabularNodeForViewport(
        primitiveArray.reader,
        primitiveArray.reader.rootId,
      ),
    ).toBe(primitiveArray.reader.rootId);

    const matrix = parseStore('[[1,2],[3,4]]');
    expect(
      findFirstTabularNodeForViewport(matrix.reader, matrix.reader.rootId),
    ).toBe(matrix.reader.rootId);

    const scalar = parseStore('"just-a-string"');
    expect(
      findFirstTabularNodeForViewport(scalar.reader, scalar.reader.rootId),
    ).toBeNull();
    expect(
      findFirstTabularNodeForViewport(flat.reader, NONE_ID),
    ).toBeNull();
  });
});
