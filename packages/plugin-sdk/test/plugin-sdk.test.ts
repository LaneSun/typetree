import { describe, expect, it, vi } from 'vitest';
import {
  CodecFacet,
  CodecServiceKey,
  CommandFacet,
  CustomPainterFacet,
  DomSlotFacet,
  EditorLanguageFacet,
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
  TableExporterFacet,
  TapeBuilder,
  TransformFacet,
  WorkbenchServiceKey,
  createServiceKey,
  defineExtension,
  defineFacet,
  defineGlobalFacet,
  encodeCodecDocument,
  extensionSdkHelpers,
  parseCodecBytes,
  signal,
  type CodecPlugin,
  type CommandDefinition,
  type ExtensionAPI,
  type ExtensionNotifyOptions,
  type ExtensionSdkHelpers,
  type ExtensionSidebarPanel,
  type ExtensionStatusBarItem,
  type KeymapBinding,
  type LensDescriptorPatch,
  type LensPlugin,
  type PluginCustomPainter,
  type PluginDomSlot,
  type PluginProfiler,
  type ProfilePhase,
  type SchemaProvider,
  type SemanticSelection,
  type TransformPlugin,
  type WorkbenchService,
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
    expect(defineGlobalFacet).toBe(extensionSdkHelpers.defineGlobalFacet);
    expect(EditorLanguageFacet).toBe(extensionSdkHelpers.EditorLanguageFacet);
    expect(TableExporterFacet).toBe(extensionSdkHelpers.TableExporterFacet);
    expect(EditorLanguageFacet.global).toBe(true);
    expect(TableExporterFacet.global).toBe(true);
  });

  it('parses codec bytes through sync/async and encodes with fallback priority', async () => {
    const bytes = new TextEncoder().encode('{"ok":true}');
    const builder = new TapeBuilder(4);
    const rootId = builder.addScalar(ScalarSubKind.String, 0, 0);
    const finished = builder.finish(rootId);
    const store = new DocStore({
      tape: finished.tape,
      rootId,
      sourceBytes: new Uint8Array(0),
    });

    const syncCodec = makeCodec('sync');
    const syncParsed = await parseCodecBytes(syncCodec, bytes);
    expect(syncParsed.sourceBytes).toBe(bytes);
    expect(syncParsed.tape).toBeInstanceOf(Uint32Array);

    const asyncResult = makeCodec('async').parse(bytes);
    const parseAsync = vi.fn(async (input: Uint8Array) => {
      expect(input).toBe(bytes);
      return asyncResult;
    });
    const asyncCodec: CodecPlugin = {
      ...makeCodec('async'),
      parseAsync,
    };
    expect(await parseCodecBytes(asyncCodec, bytes)).toBe(asyncResult);
    expect(parseAsync).toHaveBeenCalledTimes(1);

    const calls: string[] = [];
    const fullCodec: CodecPlugin = {
      ...makeCodec('full'),
      encode: async () => {
        calls.push('encode');
        return new Uint8Array([1]);
      },
      formatDocument: () => {
        calls.push('format');
        return new Uint8Array([2]);
      },
      printSubtree: () => {
        calls.push('print');
        return new Uint8Array([3]);
      },
    };
    expect(await encodeCodecDocument(fullCodec, store.reader)).toEqual(
      new Uint8Array([1]),
    );
    expect(calls).toEqual(['encode']);

    calls.length = 0;
    const formatCodec: CodecPlugin = {
      ...makeCodec('format'),
      formatDocument: () => {
        calls.push('format');
        return new Uint8Array([2]);
      },
      printSubtree: () => {
        calls.push('print');
        return new Uint8Array([3]);
      },
    };
    expect(await encodeCodecDocument(formatCodec, store.reader)).toEqual(
      new Uint8Array([2]),
    );
    expect(calls).toEqual(['format']);

    calls.length = 0;
    const legacyCodec = {
      ...makeCodec('legacy'),
      serialize: () => {
        calls.push('serialize');
        return new TextEncoder().encode('legacy');
      },
    } as CodecPlugin & { serialize: () => Uint8Array };
    expect(await encodeCodecDocument(legacyCodec, store.reader)).toEqual(
      new TextEncoder().encode('legacy'),
    );
    expect(calls).toEqual(['serialize']);

    calls.length = 0;
    const printOnly: CodecPlugin = {
      ...makeCodec('print-only'),
      printSubtree: (reader, nodeId) => {
        calls.push(`print:${nodeId === reader.rootId}`);
        return new Uint8Array([9]);
      },
    };
    expect(await encodeCodecDocument(printOnly, store.reader)).toEqual(
      new Uint8Array([9]),
    );
    expect(calls).toEqual(['print:true']);
  });

  it('registers EditorLanguageFacet and TableExporterFacet globally with non-enumerable counters', () => {
    const { rootCtx, facets } = createHost();
    const language = {
      id: 'demo',
      aliases: ['demo'],
      extensions: ['.demo'],
      mimeTypes: ['text/demo'],
      monarchTokensProvider: { tokenizer: { root: [] } },
    };
    const exporter = {
      id: 'demo.exporter',
      label: 'Demo',
      extension: '.demo',
      mimeType: 'text/demo',
      order: 5,
      exportTable: () => 'demo-table',
    };
    let disposeLanguage: (() => void) | undefined;
    let disposeExporter: (() => void) | undefined;
    const extension = defineExtension({
      id: 'global.extras.ext',
      activate(api) {
        disposeLanguage = api.registerEditorLanguage(language);
        disposeExporter = api.registerTableExporter(exporter);
      },
    });
    const mounted = extension.mount(rootCtx);
    expect(facets.queryGlobal(EditorLanguageFacet)).toEqual([language]);
    expect(facets.queryGlobal(TableExporterFacet)).toEqual([exporter]);
    expect(mounted.capabilities.editorLanguages).toBe(1);
    expect(mounted.capabilities.exporters).toBe(1);
    expect(Object.keys(mounted.capabilities)).toEqual([
      'codecs',
      'lenses',
      'commands',
      'panels',
      'statusItems',
    ]);
    expect(
      Object.getOwnPropertyDescriptor(
        mounted.capabilities,
        'editorLanguages',
      )?.enumerable,
    ).toBe(false);
    expect(
      Object.getOwnPropertyDescriptor(mounted.capabilities, 'exporters')
        ?.enumerable,
    ).toBe(false);

    disposeLanguage?.();
    disposeExporter?.();
    expect(facets.queryGlobal(EditorLanguageFacet)).toEqual([]);
    expect(facets.queryGlobal(TableExporterFacet)).toEqual([]);
    expect(mounted.capabilities.editorLanguages).toBe(0);
    expect(mounted.capabilities.exporters).toBe(0);
    mounted.dispose();
  });

  it('registers CustomPainterFacet and DomSlotFacet globally and auto-disposes with the plugin scope', () => {
    const { rootCtx, facets } = createHost();
    const painter: PluginCustomPainter = {
      id: 'sdk.painter',
      cachePolicy: 'offscreen-bitmap',
      measure: () => ({ width: 48, height: 20 }),
      paint: () => {},
      hitTest: () => null,
    };
    const slot: PluginDomSlot = {
      poolKey: 'sdk.slot',
      fastScrollFallback: 'live',
      measure: () => ({ width: 96, height: 28 }),
      mount: () => {},
      update: () => {},
      unmount: () => {},
    };
    const lens: LensPlugin<LensDescriptorPatch> = {
      id: 'sdk.lens',
      labelKey: 'sdk.lens.label',
      canRender: () => true,
      render: () => ({
        surface: 'fill',
        decor: 'none',
        hue: 'blue',
        text: 'painter',
        badgeText: 'P',
        customPainterId: painter.id,
        domSlotId: slot.poolKey,
        editable: true,
      }),
    };

    let disposePainter: (() => void) | undefined;
    let disposeSlot: (() => void) | undefined;
    const extension = defineExtension({
      id: 'global.render.ext',
      activate(api) {
        disposePainter = api.registerCustomPainter(painter, Prec.Format);
        disposeSlot = api.registerDomSlot(slot);
        api.registerLens(lens);
      },
    });

    const mounted = extension.mount(rootCtx);
    expect(facets.queryGlobal(CustomPainterFacet)).toEqual([painter]);
    expect(facets.queryGlobal(DomSlotFacet)).toEqual([slot]);
    expect(CustomPainterFacet.global).toBe(true);
    expect(DomSlotFacet.global).toBe(true);
    expect(CustomPainterFacet).toBe(extensionSdkHelpers.CustomPainterFacet);
    expect(DomSlotFacet).toBe(extensionSdkHelpers.DomSlotFacet);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([lens]);

    disposePainter?.();
    disposeSlot?.();
    expect(facets.queryGlobal(CustomPainterFacet)).toEqual([]);
    expect(facets.queryGlobal(DomSlotFacet)).toEqual([]);
    mounted.dispose();
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);

    const remount = extension.mount(rootCtx);
    expect(facets.queryGlobal(CustomPainterFacet)).toEqual([painter]);
    expect(facets.queryGlobal(DomSlotFacet)).toEqual([slot]);
    remount.dispose();
    expect(facets.queryGlobal(CustomPainterFacet)).toEqual([]);
    expect(facets.queryGlobal(DomSlotFacet)).toEqual([]);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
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
    expect(facets.queryGlobal(CodecFacet)).toEqual([codec]);
    expect(facets.query(SchemaFacet, NodeKind.Mapping)).toEqual([schema]);
    expect(facets.query(SchemaFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.query(TransformFacet, NodeKind.Scalar)).toEqual([transform]);
    expect(facets.queryGlobal(CommandFacet)).toEqual([command]);
    expect(facets.queryGlobal(KeymapFacet)).toEqual([keymap]);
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
    expect(facets.queryGlobal(CodecFacet)).toEqual([]);
    expect(facets.query(SchemaFacet, NodeKind.Mapping)).toEqual([]);
    expect(facets.query(TransformFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.queryGlobal(CommandFacet)).toEqual([]);
    expect(facets.queryGlobal(KeymapFacet)).toEqual([]);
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
    expect(facets.queryGlobal(CommandFacet)).toHaveLength(20);

    for (const mounted of disposers) mounted.dispose();
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.queryGlobal(CommandFacet)).toEqual([]);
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
    expect(facets.queryGlobal(CommandFacet)).toEqual([]);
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

  it('supports mountAsync success, sdk helper injection, real profiling, and clean disposal', async () => {
    const { rootCtx, facets, i18n } = createHost();
    const profileEvents: Array<{
      pluginId: string;
      phase: ProfilePhase;
      ms: number;
      meta?: Record<string, unknown>;
    }> = [];
    const profiler: PluginProfiler = {
      onPhase(pluginId, phase, ms, meta) {
        profileEvents.push({ pluginId, phase, ms, meta });
      },
    };
    rootCtx.setProfiler(profiler);

    let receivedSdk: ExtensionSdkHelpers | undefined;
    let cleanupCalled = 0;

    const asyncExt = defineExtension({
      id: 'async.success',
      version: '2.0.0',
      async activate(api, sdk) {
        receivedSdk = sdk;
        await new Promise((resolve) => setTimeout(resolve, 15));
        api.registerCodec(makeCodec('async-codec'));
        api.registerLens(makeLens('async-lens'));
        api.registerCommand(makeCommand('async-cmd'));
        api.registerI18n('en-US', { hello: 'Async Hello' }, 'async');
        return () => {
          cleanupCalled++;
        };
      },
    });

    const mounted = await asyncExt.mountAsync(rootCtx);
    expect(mounted.id).toBe('async.success');
    expect(mounted.version).toBe('2.0.0');
    expect(mounted.mountMs).toBeGreaterThanOrEqual(10);
    expect(receivedSdk).toBe(extensionSdkHelpers);
    expect(receivedSdk?.NodeKind).toBe(NodeKind);
    expect(receivedSdk?.FocusLayer).toBe(FocusLayer);
    expect(receivedSdk?.WorkbenchServiceKey).toBe(WorkbenchServiceKey);

    expect(mounted.capabilities).toEqual({
      codecs: 1,
      lenses: 1,
      commands: 1,
      panels: 0,
      statusItems: 0,
    });
    expect(facets.queryGlobal(CodecFacet)).toHaveLength(1);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toHaveLength(1);
    expect(facets.queryGlobal(CommandFacet)).toHaveLength(1);
    expect(i18n.t('async.hello')).toBe('Async Hello');

    const asyncProfileEvent = profileEvents.find(
      (ev) =>
        ev.pluginId === 'async.success' &&
        ev.phase === 'mount' &&
        ev.meta?.stage === 'activate-async',
    );
    expect(asyncProfileEvent).toBeDefined();
    expect(asyncProfileEvent?.meta?.ok).toBe(true);
    expect(Number(asyncProfileEvent?.meta?.durationMs)).toBeGreaterThanOrEqual(10);

    mounted.dispose();
    expect(cleanupCalled).toBe(1);
    expect(mounted.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 0,
      panels: 0,
      statusItems: 0,
    });
    expect(facets.queryGlobal(CodecFacet)).toEqual([]);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.queryGlobal(CommandFacet)).toEqual([]);
    expect(i18n.t('async.hello')).toBe('async.hello');
  });

  it('rejects sync mount() when activate returns a Promise and cleans up late disposers', async () => {
    const { rootCtx, facets } = createHost();
    let lateDisposerCalled = 0;

    const asyncOnly = defineExtension({
      id: 'async.only',
      async activate(api) {
        api.registerLens(makeLens('pre-await-lens'));
        await Promise.resolve();
        return () => {
          lateDisposerCalled++;
        };
      },
    });

    expect(() => asyncOnly.mount(rootCtx)).toThrow(/mountAsync/);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);

    // Allow microtasks to drain so late disposer runs safely with no unhandled rejection.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(lateDisposerCalled).toBe(1);
  });

  it('rolls back partial registrations completely when mountAsync rejects or throws synchronously', async () => {
    const { rootCtx, facets, i18n } = createHost();
    const uiKey = createServiceKey<{
      registerSidebarPanel(panel: ExtensionSidebarPanel): () => void;
      registerStatusItem(item: ExtensionStatusBarItem): () => void;
    }>('typetree.ui');
    const mountedPanels = new Set<string>();
    const mountedStatusItems = new Set<string>();
    rootCtx.provideService(uiKey, {
      registerSidebarPanel(panel) {
        mountedPanels.add(panel.id);
        return () => mountedPanels.delete(panel.id);
      },
      registerStatusItem(item) {
        mountedStatusItems.add(item.id);
        return () => mountedStatusItems.delete(item.id);
      },
    });

    const effectCleanups: string[] = [];
    let capturedScope: Context['scope'] | undefined;

    const rejectingExt = defineExtension({
      id: 'async.reject',
      async activate(api) {
        capturedScope = api.scope;
        api.registerLens(makeLens('reject-lens'));
        api.registerCommand(makeCommand('reject-cmd'));
        api.registerI18n('en-US', { k: 'v' }, 'rej');
        api.registerSidebarPanel({ id: 'rej-panel', title: 'Reject Panel' });
        api.registerStatusItem({ id: 'rej-status', align: 'right', text: 'Rej' });
        api.effect(() => effectCleanups.push('rolled-back'));
        await Promise.resolve();
        throw new Error('async activation failure');
      },
    });

    await expect(rejectingExt.mountAsync(rootCtx)).rejects.toThrow(
      'async activation failure',
    );
    expect(capturedScope?.disposed).toBe(true);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(facets.queryGlobal(CommandFacet)).toEqual([]);
    expect(i18n.t('rej.k')).toBe('rej.k');
    expect(mountedPanels.size).toBe(0);
    expect(mountedStatusItems.size).toBe(0);
    expect(effectCleanups).toEqual(['rolled-back']);

    // Sync throw inside mountAsync also rolls back cleanly.
    const syncThrowExt = defineExtension({
      id: 'async.sync-throw',
      activate(api) {
        api.registerCodec(makeCodec('sync-throw-codec'));
        throw new Error('sync boom');
      },
    });
    await expect(syncThrowExt.mountAsync(rootCtx)).rejects.toThrow('sync boom');
    expect(facets.queryGlobal(CodecFacet)).toEqual([]);
  });

  it('handles mid-boot disposal race during mountAsync with zero leaks', async () => {
    const { rootCtx, facets } = createHost();
    const uiKey = createServiceKey<{
      registerSidebarPanel(panel: ExtensionSidebarPanel): () => void;
      registerStatusItem(item: ExtensionStatusBarItem): () => void;
    }>('typetree.ui');
    const activePanels = new Set<string>();
    const activeStatus = new Set<string>();
    rootCtx.provideService(uiKey, {
      registerSidebarPanel(panel) {
        activePanels.add(panel.id);
        return () => activePanels.delete(panel.id);
      },
      registerStatusItem(item) {
        activeStatus.add(item.id);
        return () => activeStatus.delete(item.id);
      },
    });

    let releaseBoot!: () => void;
    const bootGate = new Promise<void>((resolve) => {
      releaseBoot = resolve;
    });

    let returnedDisposerCalls = 0;
    let bootScope: Context['scope'] | undefined;

    const slowExt = defineExtension({
      id: 'slow.mid-boot-dispose',
      async activate(api) {
        bootScope = api.scope;
        api.registerLens(makeLens('pre-dispose-lens'));
        api.registerSidebarPanel({ id: 'pre-panel', title: 'Pre Panel' });
        await bootGate;
        // Late registrations after scope was already disposed must be harmless no-ops.
        api.registerLens(makeLens('post-dispose-lens'));
        api.registerSidebarPanel({ id: 'post-panel', title: 'Post Panel' });
        api.registerStatusItem({ id: 'post-status', align: 'left', text: 'Post' });
        return () => {
          returnedDisposerCalls++;
        };
      },
    });

    const mountPromise = slowExt.mountAsync(rootCtx);

    // Wait a tick for activate() to reach bootGate.
    await Promise.resolve();
    expect(bootScope).toBeDefined();
    expect(activePanels.has('pre-panel')).toBe(true);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toHaveLength(1);

    // Simulate disabling the plugin or entering Safe Mode mid-boot.
    bootScope!.dispose();
    expect(activePanels.size).toBe(0);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);

    // Now let activate() resolve; mountAsync must invoke the returned disposer and reject.
    releaseBoot();
    await expect(mountPromise).rejects.toThrow(/disposed during activation/i);

    expect(returnedDisposerCalls).toBe(1);
    expect(facets.query(LensFacet, NodeKind.Scalar)).toEqual([]);
    expect(activePanels.size).toBe(0);
    expect(activeStatus.size).toBe(0);
  });

  it('provides WorkbenchServiceKey typed in ServiceMap', () => {
    const { rootCtx } = createHost();
    const storeSig = signal(new DocStore());
    const revSig = signal(0);
    const selSig = signal<SemanticSelection | null>(null);
    const fileNameSig = signal('sample.json');
    const activeCodecSig = signal('json');
    const jumped: number[] = [];
    const viewModes: string[] = [];

    const workbench: WorkbenchService = {
      store: storeSig,
      rev: revSig,
      selection: selSig,
      fileName: fileNameSig,
      activeCodecId: activeCodecSig,
      loadDocumentBytes(_bytes, fileName, codecId) {
        if (fileName !== undefined) fileNameSig.set(fileName);
        if (codecId !== undefined) activeCodecSig.set(codecId);
        revSig.set(revSig.peek() + 1);
      },
      exportDocumentBytes: () => new Uint8Array([123, 125]),
      jumpToNode: (nodeId) => {
        jumped.push(nodeId);
      },
      setViewMode: (mode) => {
        viewModes.push(mode);
      },
    };

    rootCtx.provideService(WorkbenchServiceKey, workbench);
    expect(WorkbenchServiceKey.id).toBe('typetree.workbench');
    expect(rootCtx.getService(WorkbenchServiceKey)).toBe(workbench);
    // Typed ServiceMap lookup by string literal key.
    const byString = rootCtx.getService('typetree.workbench');
    expect(byString).toBe(workbench);

    byString?.loadDocumentBytes(new Uint8Array([1]), 'data.csv', 'csv');
    byString?.jumpToNode(42);
    byString?.setViewMode?.('table');
    expect(fileNameSig()).toBe('data.csv');
    expect(activeCodecSig()).toBe('csv');
    expect(revSig()).toBe(1);
    expect(jumped).toEqual([42]);
    expect(viewModes).toEqual(['table']);
  });

  it('auto-cleans scope-bound UI panels & status items and tracks live capabilities', () => {
    const { rootCtx } = createHost();
    const uiKey = createServiceKey<{
      registerSidebarPanel(panel: ExtensionSidebarPanel): () => void;
      registerStatusItem(item: ExtensionStatusBarItem): () => void;
      notify(message: string, opts?: ExtensionNotifyOptions): void;
    }>('typetree.ui');

    const panels = new Map<string, ExtensionSidebarPanel>();
    const statusItems = new Map<string, ExtensionStatusBarItem>();
    const notifySpy = vi.fn<
      (message: string, opts?: ExtensionNotifyOptions) => void
    >();

    rootCtx.provideService(uiKey, {
      registerSidebarPanel(panel) {
        panels.set(panel.id, panel);
        return () => {
          panels.delete(panel.id);
        };
      },
      registerStatusItem(item) {
        statusItems.set(item.id, item);
        return () => {
          statusItems.delete(item.id);
        };
      },
      notify: notifySpy,
    });

    let disposeOnePanel!: () => void;
    let disposeOneLens!: () => void;
    const ext = defineExtension({
      id: 'ui.capabilities.ext',
      activate(api) {
        api.registerCodec(makeCodec('ui-codec'));
        api.registerLens(makeLens('ui-lens-1'));
        disposeOneLens = api.registerLens(makeLens('ui-lens-2'));
        api.registerCommand(makeCommand('ui-cmd-1'));
        api.registerCommand(makeCommand('ui-cmd-2'));
        api.registerSidebarPanel({
          id: 'panel-a',
          title: 'Panel A',
          order: 10,
        });
        disposeOnePanel = api.registerSidebarPanel({
          id: 'panel-b',
          title: 'Panel B',
          order: 20,
        });
        api.registerStatusItem({
          id: 'status-a',
          align: 'right',
          text: 'OK',
          hue: 'green',
        });
        api.notify('Extension ready', { hue: 'green', actionLabel: 'Open' });
        api.notify('Plain notice');
        expect(api.capabilities).toEqual({
          codecs: 1,
          lenses: 2,
          commands: 2,
          panels: 2,
          statusItems: 1,
        });
      },
    });

    const mounted = ext.mount(rootCtx);
    expect(Object.isFrozen(mounted.capabilities)).toBe(true);
    expect(mounted.capabilities).toEqual({
      codecs: 1,
      lenses: 2,
      commands: 2,
      panels: 2,
      statusItems: 1,
    });
    expect([...panels.keys()]).toEqual(['panel-a', 'panel-b']);
    expect([...statusItems.keys()]).toEqual(['status-a']);
    expect(notifySpy).toHaveBeenNthCalledWith(1, 'Extension ready', {
      hue: 'green',
      actionLabel: 'Open',
    });
    expect(notifySpy).toHaveBeenNthCalledWith(2, 'Plain notice');

    // Individual early disposal updates live capabilities & removes UI item.
    disposeOnePanel();
    disposeOnePanel();
    disposeOneLens();
    expect([...panels.keys()]).toEqual(['panel-a']);
    expect(mounted.capabilities).toEqual({
      codecs: 1,
      lenses: 1,
      commands: 2,
      panels: 1,
      statusItems: 1,
    });

    // Plugin disposal automatically tears down all remaining UI items & zeros capabilities.
    mounted.dispose();
    expect(panels.size).toBe(0);
    expect(statusItems.size).toBe(0);
    expect(mounted.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 0,
      panels: 0,
      statusItems: 0,
    });

    // Headless host without 'typetree.ui' gracefully no-ops.
    const headlessHost = createHost();
    const headlessExt = defineExtension({
      id: 'headless.ui.ext',
      activate(api) {
        const offPanel = api.registerSidebarPanel({ id: 'p', title: 'P' });
        const offStatus = api.registerStatusItem({
          id: 's',
          align: 'left',
          text: 'S',
        });
        api.notify('Ignored in headless');
        offPanel();
        offStatus();
      },
    });
    const mountedHeadless = headlessExt.mount(headlessHost.rootCtx);
    expect(mountedHeadless.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 0,
      panels: 0,
      statusItems: 0,
    });
    mountedHeadless.dispose();
  });
});
