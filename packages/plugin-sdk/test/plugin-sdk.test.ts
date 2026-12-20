import { describe, expect, it } from 'vitest';
import {
  CodecFacet,
  CodecServiceKey,
  CommandFacet,
  Context,
  DISPOSE_SYMBOL,
  DocStore,
  DocStoreKey,
  FacetRegistry,
  FacetRegistryKey,
  FocusLayer,
  FocusStack,
  FocusStackKey,
  I18nRegistry,
  I18nRegistryKey,
  KeyInternTable,
  KeymapFacet,
  LensFacet,
  NodeKind,
  Prec,
  ScalarSubKind,
  SchemaFacet,
  SchemaServiceKey,
  TapeBuilder,
  TransformFacet,
  createServiceKey,
  defineExtension,
  defineFacet,
  type CodecPlugin,
  type CommandDefinition,
  type ExtensionAPI,
  type KeymapBinding,
  type LensPlugin,
  type SchemaProvider,
  type TransformPlugin,
} from '@typetree/plugin-sdk';

function createHost() {
  const rootCtx = new Context('root');
  const facets = new FacetRegistry(rootCtx);
  const i18n = new I18nRegistry();
  const focus = new FocusStack();
  rootCtx.provideService(FacetRegistryKey, facets);
  rootCtx.provideService(I18nRegistryKey, i18n);
  rootCtx.provideService(FocusStackKey, focus);
  return { rootCtx, facets, i18n, focus };
}

const makeLens = (
  id: string,
  overrides: Partial<LensPlugin<string>> = {},
): LensPlugin<string> => ({
  id,
  labelKey: `${id}.label`,
  canRender: (ctx) => ctx.kind === NodeKind.Scalar,
  render: () => `<${id}>`,
  ...overrides,
});

const makeCodec = (id = 'codec'): CodecPlugin => ({
  id,
  name: 'Test Codec',
  extensions: ['.tt'],
  mimeTypes: ['text/x-tt'],
  detect: (bytes) => (bytes.length > 0 ? 1 : 0),
  parse: (bytes) => {
    const b = new TapeBuilder();
    const root = b.addScalar(ScalarSubKind.String, 0, bytes.length);
    const { tape, rootId } = b.finish(root);
    return {
      tape,
      rootId,
      keys: new KeyInternTable(),
      sourceBytes: bytes,
      diagnostics: [],
    };
  },
  printSubtree: () => new Uint8Array([1]),
});

const makeSchema = (id = 'schema'): SchemaProvider => ({
  id,
  validate: () => [],
});

const makeTransform = (id = 'transform'): TransformPlugin => ({
  id,
  labelKey: `${id}.label`,
  canApply: () => false,
  buildTransaction: () => null,
});

const makeCommand = (id = 'cmd'): CommandDefinition => ({
  id,
  titleKey: `${id}.title`,
  execute: () => true,
});

const makeKeymap = (
  commandId = 'cmd',
  overrides: Partial<KeymapBinding> = {},
): KeymapBinding => ({
  key: 'Mod+K',
  commandId,
  ...overrides,
});

describe('plugin-sdk re-exports', () => {
  it('exposes kernel and core primitives through the SDK entry point', () => {
    const { rootCtx, facets, i18n, focus } = createHost();
    expect(rootCtx.getService(FacetRegistryKey)).toBe(facets);
    expect(rootCtx.getService(I18nRegistryKey)).toBe(i18n);
    expect(rootCtx.getService(FocusStackKey)).toBe(focus);

    const customFacet = defineFacet<string>('test.re-export');
    const dispose = facets.register(customFacet, 'hello', {
      kinds: [NodeKind.Scalar],
    });
    expect(facets.query(customFacet, NodeKind.Scalar)).toEqual(['hello']);
    expect(facets.query(customFacet, NodeKind.Sequence)).toEqual([]);
    dispose();
    expect(facets.query(customFacet, NodeKind.Scalar)).toEqual([]);

    const key = createServiceKey<number>('test:number');
    rootCtx.provideService(key, 42);
    expect(rootCtx.getService(key)).toBe(42);

    const builder = new TapeBuilder();
    const rootId = builder.allocNode(NodeKind.Mapping, 0, 0, 0, 0, 2);
    const childId = builder.addScalar(ScalarSubKind.String, 0, 2);
    builder.appendChild(rootId, childId);
    const finished = builder.finish(rootId);
    const source = new TextEncoder().encode('[]');
    const store = DocStore.fromTape(
      finished.tape,
      finished.rootId,
      source,
    );
    expect(store.reader.rootId).toBe(finished.rootId);
    expect(store.reader.kind(finished.rootId)).toBe(NodeKind.Mapping);
    expect(store.reader.childCount(finished.rootId)).toBe(1);
    expect(store.reader.rawText(childId)).toBe('[]');
    rootCtx.provideService(DocStoreKey, store);
    expect(rootCtx.getService(DocStoreKey)).toBe(store);

    const disposeFrame = focus.push({
      id: 'frame',
      layer: FocusLayer.CanvasNav,
    });
    expect(focus.size).toBe(1);
    disposeFrame();
    expect(focus.size).toBe(0);

    const disposeI18n = i18n.register('en-US', { hi: 'Hi {name}' });
    expect(i18n.t('hi', { name: 'Ada' })).toBe('Hi Ada');
    disposeI18n();
    expect(i18n.t('hi')).toBe('hi');

    expect(typeof CodecFacet.id).toBe('number');
    expect(typeof CodecServiceKey.id).toBe('string');
    expect(typeof SchemaFacet.id).toBe('number');
    expect(typeof SchemaServiceKey.id).toBe('string');
    expect(typeof CommandFacet.id).toBe('number');
    expect(typeof KeymapFacet.id).toBe('number');
    expect(typeof TransformFacet.id).toBe('number');
    expect(typeof LensFacet.id).toBe('number');
  });
});

describe('defineExtension', () => {
  it('validates the extension id and returns a frozen definition', () => {
    expect(() =>
      defineExtension({ id: '', activate: () => {} }),
    ).toThrow(/non-empty/);
    expect(() =>
      defineExtension({ id: '   ', activate: () => {} }),
    ).toThrow(/non-empty/);

    const definition = defineExtension({
      id: 'frozen.ext',
      version: '1.2.3',
      activate: () => {},
    });
    expect(Object.isFrozen(definition)).toBe(true);
    expect(definition.id).toBe('frozen.ext');
    expect(definition.version).toBe('1.2.3');
  });

  it('mounts all contributions and rolls back 100% on dispose', () => {
    const { rootCtx, facets, i18n } = createHost();
    const serviceKey = createServiceKey<string>('test:extension-service');
    const baseKey = createServiceKey<string>('test:base');
    rootCtx.provideService(baseKey, 'base');

    const customFacet = defineFacet<number>('test.custom');
    const cleanups: string[] = [];
    const lensPrimary = makeLens('primary', {
      priority: Prec.UserProfile,
      supportedKinds: [NodeKind.Scalar, NodeKind.Mapping],
      capabilities: {
        supportsCellSelection: true,
        supportsInlineEdit: true,
        supportsVirtualScroll: false,
      },
    });
    const lensSecondary = makeLens('secondary');
    const codec = makeCodec();
    const schema = makeSchema();
    const transform = makeTransform();
    const command = makeCommand();
    const keymap = makeKeymap('cmd', {
      layer: FocusLayer.CanvasNav,
      prec: Prec.Format,
    });

    let capturedApi: ExtensionAPI | undefined;
    const extension = defineExtension({
      id: 'full.lifecycle',
      version: '0.1.0',
      activate(api) {
        capturedApi = api;
        api.registerLens(lensPrimary);
        api.registerLens(lensSecondary, { kinds: [NodeKind.Sequence] });
        api.registerCodec(codec);
        api.registerSchema(schema, { kinds: [NodeKind.Mapping] });
        api.registerTransform(transform, { prec: Prec.Format });
        api.registerCommand(command);
        api.registerKeymap(keymap, Prec.UserProfile);
        api.registerFacet(customFacet, 7, { kinds: [NodeKind.Scalar] });
        api.registerI18n('en-US', { greeting: 'Hello {name}' }, 'ext');
        api.provideService(serviceKey, 'provided');
        api.wrapService(baseKey, (prev) => `${prev}+wrapped`);
        api.effect(() => {
          cleanups.push('effect');
        });
        return () => {
          cleanups.push('activate-return');
        };
      },
    });

    const mounted = extension.mount(rootCtx);
    expect(mounted.id).toBe('full.lifecycle');
    expect(mounted.version).toBe('0.1.0');
    expect(mounted.context).not.toBe(rootCtx);
    expect(mounted.scope).toBe(mounted.context.scope);
    expect(capturedApi?.ctx).toBe(mounted.context);
    expect(capturedApi?.scope).toBe(mounted.scope);
    expect(mounted.scope.signal.aborted).toBe(false);

    // Lens: supportedKinds/priority honored, options.kinds override honored.
    const scalarLenses = facets.query(LensFacet, NodeKind.Scalar);
    expect(scalarLenses).toEqual([lensPrimary]);
    expect((scalarLenses[0] as LensPlugin<string>).render?.({
      reader: new DocStore().reader,
      store: new DocStore(),
      nodeId: 0,
      selection: null,
    })).toBe('<primary>');
    expect(facets.query(LensFacet, NodeKind.Mapping)).toEqual([lensPrimary]);
    expect(facets.query(LensFacet, NodeKind.Sequence)).toEqual([lensSecondary]);

    // Codec, schema, transform, command, keymap, custom facet.
    expect(facets.query(CodecFacet, NodeKind.Scalar)).toEqual([codec]);
    expect(facets.query(SchemaFacet, NodeKind.Mapping)).toEqual([schema]);
    expect(facets.query(SchemaFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(TransformFacet, NodeKind.Scalar)).toEqual([transform]);
    expect(facets.query(CommandFacet, NodeKind.Scalar)).toEqual([command]);
    expect(facets.query(KeymapFacet, NodeKind.Scalar)).toEqual([keymap]);
    expect(facets.query(customFacet, NodeKind.Scalar)).toEqual([7]);
    expect(facets.query(customFacet, NodeKind.Mapping)).toEqual([]);

    // FacetRegistry is recompiled when not batching.
    expect(facets.compileCount).toBeGreaterThan(0);

    // I18n registration is live.
    expect(i18n.t('ext.greeting', { name: 'World' })).toBe('Hello World');

    // Services are live through the extension context and parent.
    expect(mounted.context.getService(serviceKey)).toBe('provided');
    expect(rootCtx.getService(serviceKey)).toBe('provided');
    expect(rootCtx.getService(baseKey)).toBe('base+wrapped');

    // Disposal unloads every registration and aborts the scope.
    mounted.dispose();
    expect(mounted.scope.signal.aborted).toBe(true);
    expect(mounted.scope.disposed).toBe(true);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(LensFacet, NodeKind.Mapping)).toEqual([]);
    expect(facets.query(LensFacet, NodeKind.Sequence)).toEqual([]);
    expect(facets.query(CodecFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(SchemaFacet, NodeKind.Mapping)).toEqual([]);
    expect(facets.query(TransformFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(CommandFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(KeymapFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(customFacet, NodeKind.Scalar)).toEqual([]);
    expect(i18n.t('ext.greeting', { name: 'World' })).toBe('ext.greeting');
    expect(rootCtx.getService(serviceKey)).toBeUndefined();
    expect(mounted.context.getService(serviceKey)).toBeUndefined();
    expect(rootCtx.getService(baseKey)).toBe('base');
    expect(cleanups).toContain('effect');
    expect(cleanups).toContain('activate-return');

    // Disposal is idempotent and does not re-run cleanups.
    const cleanupCount = cleanups.length;
    mounted.dispose();
    mounted[DISPOSE_SYMBOL]();
    mounted[Symbol.dispose]();
    expect(cleanups.length).toBe(cleanupCount);
  });

  it('supports Symbol.dispose and parent-context disposal teardown', () => {
    const { rootCtx, facets, i18n } = createHost();
    const extension = defineExtension({
      id: 'symbol.dispose',
      activate(api) {
        api.registerLens(makeLens('sym-lens'));
        api.registerI18n('en-US', { bye: 'Bye' });
      },
    });

    const first = extension.mount(rootCtx);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toHaveLength(1);
    expect(i18n.t('bye')).toBe('Bye');
    first[Symbol.dispose]();
    expect(first.scope.signal.aborted).toBe(true);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(i18n.t('bye')).toBe('bye');

    const parent = new Context('ephemeral-parent');
    parent.provideService(FacetRegistryKey, facets);
    parent.provideService(I18nRegistryKey, i18n);
    const second = extension.mount(parent);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toHaveLength(1);
    parent.scope.dispose();
    expect(second.scope.signal.aborted).toBe(true);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(i18n.t('bye')).toBe('bye');
  });

  it('throws clear errors when host services are missing', () => {
    const rootCtx = new Context('no-services');
    const extension = defineExtension({
      id: 'needs-facets',
      activate(api) {
        api.registerLens(makeLens('no-host'));
      },
    });
    expect(() => extension.mount(rootCtx)).toThrow(/FacetRegistry/);

    const i18nExtension = defineExtension({
      id: 'needs-i18n',
      activate(api) {
        api.registerI18n('en-US', { k: 'v' });
      },
    });
    const facets = new FacetRegistry(rootCtx);
    rootCtx.provideService(FacetRegistryKey, facets);
    expect(() => i18nExtension.mount(rootCtx)).toThrow(/I18nRegistry/);
  });

  it('batch-mounts 20 extensions with exactly one FacetRegistry recompilation', () => {
    const { rootCtx, facets } = createHost();
    const disposers: Array<{ dispose(): void }> = [];
    const baseline = facets.compileCount;

    rootCtx.batch(() => {
      for (let i = 0; i < 20; i++) {
        const extension = defineExtension({
          id: `batch.ext.${i}`,
          activate(api) {
            api.registerLens(makeLens(`batch-lens-${i}`));
            api.registerCommand(makeCommand(`batch-cmd-${i}`));
          },
        });
        disposers.push(extension.mount(rootCtx));
      }
    });

    expect(facets.compileCount - baseline).toBe(1);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toHaveLength(20);
    expect(facets.query(CommandFacet, NodeKind.Scalar)).toHaveLength(20);

    for (const mounted of disposers) mounted.dispose();
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(CommandFacet, NodeKind.Scalar)).toEqual([]);
  });

  it('rolls back partial registrations when activate throws', () => {
    const { rootCtx, facets, i18n } = createHost();
    const leakedServiceKey = createServiceKey<string>('test.leaked');
    const cleanupCalls: string[] = [];
    let capturedScope: Context['scope'] | undefined;

    const failing = defineExtension({
      id: 'rollback.ext',
      activate(api) {
        capturedScope = api.scope;
        api.registerLens(makeLens('rollback-lens'));
        api.registerCommand(makeCommand('rollback-cmd'));
        api.registerI18n('en-US', { rollbackKey: 'should-not-stick' }, 'rb');
        api.provideService(leakedServiceKey, 'leaked');
        api.effect(() => {
          cleanupCalls.push('rolled-back');
        });
        throw new Error('boom mid-activate');
      },
    });

    expect(() => failing.mount(rootCtx)).toThrow('boom mid-activate');

    expect(capturedScope?.signal.aborted).toBe(true);
    expect(capturedScope?.disposed).toBe(true);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(CommandFacet, NodeKind.Scalar)).toEqual([]);
    expect(i18n.t('rb.rollbackKey')).toBe('rb.rollbackKey');
    expect(rootCtx.getService(leakedServiceKey)).toBeUndefined();
    expect(cleanupCalls).toEqual(['rolled-back']);

    // Host remains usable after rollback.
    const healthy = defineExtension({
      id: 'healthy.ext',
      activate(api) {
        api.registerLens(makeLens('healthy-lens'));
      },
    });
    const mounted = healthy.mount(rootCtx);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toHaveLength(1);
    mounted.dispose();
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
  });
});
