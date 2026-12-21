import type { Context, Disposer, PluginScope, ServiceKey } from '@typetree/kernel';
import { DISPOSE_SYMBOL, createServiceKey, nowMs } from '@typetree/kernel';
import type {
  DocStore,
  Facet,
  FacetRegisterOptions,
  FacetRegistry,
  FocusLayer,
  FocusStack,
  I18nRegistry,
  NodeId,
  NodeKind,
  Prec,
  ReadonlySignal,
  SemanticSelection,
} from '@typetree/core';
import {
  DocStore as DocStoreValue,
  FacetRegistry as FacetRegistryValue,
  FocusLayer as FocusLayerValue,
  I18nRegistry as I18nRegistryValue,
  KeyInternTable as KeyInternTableValue,
  NodeKind as NodeKindValue,
  Prec as PrecValue,
  ScalarSubKind as ScalarSubKindValue,
  TapeBuilder as TapeBuilderValue,
  batchSignals,
  computed,
  defineFacet,
  effect,
  signal,
} from '@typetree/core';
import { CodecFacet, CodecServiceKey, type CodecPlugin } from './codec.js';
import { LensFacet, type LensPlugin } from './lens.js';
import { SchemaFacet, SchemaServiceKey, type SchemaProvider } from './schema.js';
import { TransformFacet, type TransformPlugin } from './transform.js';
import {
  LEGACY_SIDEBAR_CONTAINER_ID,
  MenuFacet,
  SidebarPanelFacet,
  StatusBarFacet,
  UiShellHostKey,
  ViewContainerFacet,
  ViewFacet,
  WorkbenchExtensionHostKey,
  mergeStatusBarItem,
  resolveLocalizedText,
  sidebarPanelToViewDescriptor,
  type ExtensionMenuItemDescriptor,
  type ExtensionNotifyOptions,
  type ExtensionSidebarPanel,
  type ExtensionStatusBarItem,
  type ExtensionStatusBarItemPatch,
  type ExtensionUiShellHost,
  type ExtensionViewDescriptor,
  type ViewContainerDescriptor,
  type WorkbenchExtensionHost,
} from './workbench.js';

export * from '@typetree/kernel';
export * from '@typetree/core';
export * from './lens.js';
export * from './codec.js';
export * from './schema.js';
export * from './transform.js';
export * from './workbench.js';

export interface OpenDocumentOptions {
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly codecId?: string;
  readonly schemaUri?: string | null;
  readonly viewMode?: string;
  readonly openInNewTab?: boolean;
}

export interface DynamicSchemaRegistration {
  readonly uri: string;
  readonly name: string;
  readonly schema: Record<string, unknown>;
  readonly fileMatch?: readonly string[];
}

export interface FrameMetricSample {
  readonly frameMs: number;
}

export interface WorkbenchService {
  readonly store: ReadonlySignal<DocStore>;
  readonly rev: ReadonlySignal<number>;
  readonly selection: ReadonlySignal<SemanticSelection | null>;
  readonly fileName: ReadonlySignal<string>;
  readonly activeCodecId: ReadonlySignal<string>;
  loadDocumentBytes(bytes: Uint8Array, fileName?: string, codecId?: string): void;
  exportDocumentBytes(codecId?: string): Uint8Array;
  jumpToNode(nodeId: NodeId): void;
  setViewMode?(mode: string): void;
  openDocument?(opts: OpenDocumentOptions): void;
  registerSchema?(reg: DynamicSchemaRegistration): Disposer;
  subscribeFrameMetrics?(cb: (sample: FrameMetricSample) => void): Disposer;
}

export const FacetRegistryKey = createServiceKey<FacetRegistryValue>(
  'typetree.facets',
);
export const I18nRegistryKey = createServiceKey<I18nRegistryValue>(
  'typetree.i18n',
);
export const FocusStackKey = createServiceKey<FocusStack>('typetree.focus');
export const DocStoreKey = createServiceKey<DocStore>('typetree.store');
export const WorkbenchServiceKey = createServiceKey<WorkbenchService>(
  'typetree.workbench',
);

declare module '@typetree/kernel' {
  interface ServiceMap {
    'typetree.facets': FacetRegistry;
    'typetree.i18n': I18nRegistry;
    'typetree.focus': FocusStack;
    'typetree.store': DocStore;
    'typetree.codec': CodecPlugin;
    'typetree.schema': SchemaProvider;
    'typetree.workbench': WorkbenchService;
    'typetree.workbench.host': WorkbenchExtensionHost;
  }
}

export interface CommandContext {
  readonly ctx: Context;
  readonly store?: DocStore;
  readonly focus?: FocusStack;
  readonly args?: unknown;
}

export interface CommandDefinition {
  readonly id: string;
  readonly titleKey: string;
  readonly category?: string;
  readonly when?: (cmdCtx: CommandContext) => boolean;
  readonly execute: (
    cmdCtx: CommandContext,
  ) => void | boolean | Promise<void | boolean>;
}

export interface KeymapBinding {
  readonly key: string;
  readonly commandId: string;
  readonly layer?: FocusLayer;
  readonly prec?: Prec;
  readonly args?: unknown;
  readonly when?: (cmdCtx: CommandContext) => boolean;
}

export const CommandFacet = defineFacet<CommandDefinition>(
  'typetree.command',
);
export const KeymapFacet = defineFacet<KeymapBinding>('typetree.keymap');

export interface ExtensionCapabilities {
  readonly codecs: number;
  readonly lenses: number;
  readonly commands: number;
  readonly panels: number;
  readonly statusItems: number;
}

export interface ExtensionSdkHelpers {
  readonly NodeKind: typeof NodeKindValue;
  readonly ScalarSubKind: typeof ScalarSubKindValue;
  readonly Prec: typeof PrecValue;
  readonly FocusLayer: typeof FocusLayerValue;
  readonly TapeBuilder: typeof TapeBuilderValue;
  readonly KeyInternTable: typeof KeyInternTableValue;
  readonly DocStore: typeof DocStoreValue;
  readonly defineFacet: typeof defineFacet;
  readonly createServiceKey: typeof createServiceKey;
  readonly signal: typeof signal;
  readonly computed: typeof computed;
  readonly effect: typeof effect;
  readonly batchSignals: typeof batchSignals;
  readonly nowMs: typeof nowMs;
  readonly FacetRegistryKey: typeof FacetRegistryKey;
  readonly I18nRegistryKey: typeof I18nRegistryKey;
  readonly FocusStackKey: typeof FocusStackKey;
  readonly DocStoreKey: typeof DocStoreKey;
  readonly CodecServiceKey: typeof CodecServiceKey;
  readonly SchemaServiceKey: typeof SchemaServiceKey;
  readonly WorkbenchServiceKey: typeof WorkbenchServiceKey;
  readonly LensFacet: typeof LensFacet;
  readonly CodecFacet: typeof CodecFacet;
  readonly SchemaFacet: typeof SchemaFacet;
  readonly TransformFacet: typeof TransformFacet;
  readonly CommandFacet: typeof CommandFacet;
  readonly KeymapFacet: typeof KeymapFacet;
  readonly ViewContainerFacet: typeof ViewContainerFacet;
  readonly ViewFacet: typeof ViewFacet;
  readonly MenuFacet: typeof MenuFacet;
  readonly SidebarPanelFacet: typeof SidebarPanelFacet;
  readonly StatusBarFacet: typeof StatusBarFacet;
  readonly UiShellHostKey: typeof UiShellHostKey;
  readonly WorkbenchExtensionHostKey: typeof WorkbenchExtensionHostKey;
  readonly LEGACY_SIDEBAR_CONTAINER_ID: typeof LEGACY_SIDEBAR_CONTAINER_ID;
  readonly resolveLocalizedText: typeof resolveLocalizedText;
  readonly sidebarPanelToViewDescriptor: typeof sidebarPanelToViewDescriptor;
}

export const extensionSdkHelpers: ExtensionSdkHelpers = Object.freeze({
  NodeKind: NodeKindValue,
  ScalarSubKind: ScalarSubKindValue,
  Prec: PrecValue,
  FocusLayer: FocusLayerValue,
  TapeBuilder: TapeBuilderValue,
  KeyInternTable: KeyInternTableValue,
  DocStore: DocStoreValue,
  defineFacet,
  createServiceKey,
  signal,
  computed,
  effect,
  batchSignals,
  nowMs,
  FacetRegistryKey,
  I18nRegistryKey,
  FocusStackKey,
  DocStoreKey,
  CodecServiceKey,
  SchemaServiceKey,
  WorkbenchServiceKey,
  LensFacet,
  CodecFacet,
  SchemaFacet,
  TransformFacet,
  CommandFacet,
  KeymapFacet,
  ViewContainerFacet,
  ViewFacet,
  MenuFacet,
  SidebarPanelFacet,
  StatusBarFacet,
  UiShellHostKey,
  WorkbenchExtensionHostKey,
  LEGACY_SIDEBAR_CONTAINER_ID,
  resolveLocalizedText,
  sidebarPanelToViewDescriptor,
});

const noopDisposer: Disposer = () => {};

export interface ExtensionAPI {
  readonly ctx: Context;
  readonly scope: PluginScope;
  readonly capabilities: ExtensionCapabilities;
  registerFacet<T>(
    facet: Facet<T>,
    value: NoInfer<T>,
    options?: Omit<FacetRegisterOptions, 'scope'>,
  ): Disposer;
  registerLens<TView = unknown>(
    lens: LensPlugin<TView>,
    options?: { kinds?: readonly NodeKind[]; prec?: Prec },
  ): Disposer;
  registerCodec(codec: CodecPlugin, prec?: Prec): Disposer;
  registerSchema(
    schema: SchemaProvider,
    options?: { kinds?: readonly NodeKind[]; prec?: Prec },
  ): Disposer;
  registerTransform(
    transform: TransformPlugin,
    options?: { kinds?: readonly NodeKind[]; prec?: Prec },
  ): Disposer;
  registerCommand(command: CommandDefinition, prec?: Prec): Disposer;
  registerKeymap(binding: KeymapBinding, prec?: Prec): Disposer;
  registerI18n(
    locale: string,
    dict: Readonly<Record<string, string>>,
    ns?: string,
  ): Disposer;
  registerSidebarPanel(panel: ExtensionSidebarPanel): Disposer;
  registerStatusItem(item: ExtensionStatusBarItem): Disposer;
  updateStatusItem(id: string, patch: ExtensionStatusBarItemPatch): void;
  registerViewContainer(
    desc: ViewContainerDescriptor,
    prec?: Prec,
  ): Disposer;
  registerView(desc: ExtensionViewDescriptor, prec?: Prec): Disposer;
  registerMenuItem(
    desc: ExtensionMenuItemDescriptor,
    prec?: Prec,
  ): Disposer;
  revealView(viewId: string): void;
  notify(message: string, opts?: ExtensionNotifyOptions): void;
  provideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer;
  overrideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer;
  wrapService<T>(key: ServiceKey<T>, wrap: (prev: T) => T): Disposer;
  effect(disposer: Disposer): Disposer;
}

export interface ExtensionDescriptor {
  readonly id: string;
  readonly version?: string;
  activate(
    api: ExtensionAPI,
    sdk: ExtensionSdkHelpers,
  ): void | Disposer | Promise<void | Disposer>;
}

export interface MountedExtension {
  readonly id: string;
  readonly version?: string;
  readonly context: Context;
  readonly scope: PluginScope;
  readonly capabilities: ExtensionCapabilities;
  readonly mountMs: number;
  dispose(): void;
  [Symbol.dispose](): void;
}

export interface ExtensionDefinition extends ExtensionDescriptor {
  mount(parentCtx: Context): MountedExtension;
  mountAsync(parentCtx: Context): Promise<MountedExtension>;
}

function requireFacetRegistry(ctx: Context): FacetRegistryValue {
  const registry = ctx.getService(FacetRegistryKey);
  if (registry === undefined) {
    throw new Error(
      'FacetRegistry is unavailable: provide FacetRegistryKey on the parent context before mounting extensions.',
    );
  }
  return registry;
}

function requireI18nRegistry(ctx: Context): I18nRegistryValue {
  const registry = ctx.getService(I18nRegistryKey);
  if (registry === undefined) {
    throw new Error(
      'I18nRegistry is unavailable: provide I18nRegistryKey on the parent context before mounting extensions.',
    );
  }
  return registry;
}

function getUiShellHost(ctx: Context): ExtensionUiShellHost | undefined {
  return ctx.getService(UiShellHostKey);
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

type CapabilityKey = keyof ExtensionCapabilities;

function capabilityForFacet(facetId: number): CapabilityKey | null {
  if (facetId === CodecFacet.id) return 'codecs';
  if (facetId === LensFacet.id) return 'lenses';
  if (facetId === CommandFacet.id) return 'commands';
  if (facetId === ViewFacet.id) return 'panels';
  if (facetId === SidebarPanelFacet.id) return 'panels';
  if (facetId === StatusBarFacet.id) return 'statusItems';
  return null;
}

interface ManagedStatusItem {
  readonly id: string;
  current: ExtensionStatusBarItem;
  ui: ExtensionUiShellHost | undefined;
  facets: FacetRegistryValue | undefined;
  uiDisposer: Disposer | undefined;
  facetDisposer: Disposer | undefined;
  disposed: boolean;
}

function createExtensionApi(childCtx: Context): {
  readonly api: ExtensionAPI;
  readonly capabilities: ExtensionCapabilities;
} {
  const counts: Record<CapabilityKey, number> = {
    codecs: 0,
    lenses: 0,
    commands: 0,
    panels: 0,
    statusItems: 0,
  };
  const activeStatusItems = new Map<string, ManagedStatusItem[]>();

  const combineDisposers = (
    ...disposers: Array<Disposer | undefined>
  ): Disposer => {
    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      let firstError: unknown;
      let hasError = false;
      for (const dispose of disposers) {
        if (dispose === undefined) continue;
        try {
          dispose();
        } catch (err) {
          if (!hasError) {
            firstError = err;
            hasError = true;
          }
        }
      }
      if (hasError) throw firstError;
    };
  };

  const capabilities: ExtensionCapabilities = Object.freeze({
    get codecs(): number {
      return counts.codecs;
    },
    get lenses(): number {
      return counts.lenses;
    },
    get commands(): number {
      return counts.commands;
    },
    get panels(): number {
      return counts.panels;
    },
    get statusItems(): number {
      return counts.statusItems;
    },
  });

  const trackCapability = (key: CapabilityKey, rawDisposer: Disposer): Disposer => {
    counts[key]++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      counts[key] = Math.max(0, counts[key] - 1);
      rawDisposer();
    };
    return childCtx.scope.effect(cleanup);
  };

  const registerFacet: ExtensionAPI['registerFacet'] = <T>(
    facet: Facet<T>,
    value: NoInfer<T>,
    options?: Omit<FacetRegisterOptions, 'scope'>,
  ): Disposer => {
    const registry = requireFacetRegistry(childCtx);
    if (childCtx.scope.disposed) return noopDisposer;
    const registerOptions: FacetRegisterOptions = {
      ...(options?.kinds !== undefined ? { kinds: options.kinds } : {}),
      ...(options?.prec !== undefined ? { prec: options.prec } : {}),
      scope: childCtx.scope,
    };
    const facetDisposer = registry.register(facet, value, registerOptions);
    const capKey = capabilityForFacet(facet.id);
    if (capKey === null) return facetDisposer;

    counts[capKey]++;
    let decremented = false;
    const decrement = (): void => {
      if (decremented) return;
      decremented = true;
      counts[capKey] = Math.max(0, counts[capKey] - 1);
    };
    const stopCounter = childCtx.scope.effect(decrement);
    return () => {
      facetDisposer();
      stopCounter();
    };
  };

  const api: ExtensionAPI = {
    ctx: childCtx,
    scope: childCtx.scope,
    capabilities,
    registerFacet,
    registerLens<TView = unknown>(
      lens: LensPlugin<TView>,
      options?: { kinds?: readonly NodeKind[]; prec?: Prec },
    ): Disposer {
      const kinds = options?.kinds ?? lens.supportedKinds;
      const prec = options?.prec ?? lens.priority;
      return registerFacet(LensFacet, lens, {
        ...(kinds !== undefined ? { kinds } : {}),
        ...(prec !== undefined ? { prec } : {}),
      });
    },
    registerCodec(codec: CodecPlugin, prec?: Prec): Disposer {
      return registerFacet(
        CodecFacet,
        codec,
        prec !== undefined ? { prec } : undefined,
      );
    },
    registerSchema(
      schema: SchemaProvider,
      options?: { kinds?: readonly NodeKind[]; prec?: Prec },
    ): Disposer {
      return registerFacet(SchemaFacet, schema, {
        ...(options?.kinds !== undefined ? { kinds: options.kinds } : {}),
        ...(options?.prec !== undefined ? { prec: options.prec } : {}),
      });
    },
    registerTransform(
      transform: TransformPlugin,
      options?: { kinds?: readonly NodeKind[]; prec?: Prec },
    ): Disposer {
      return registerFacet(TransformFacet, transform, {
        ...(options?.kinds !== undefined ? { kinds: options.kinds } : {}),
        ...(options?.prec !== undefined ? { prec: options.prec } : {}),
      });
    },
    registerCommand(command: CommandDefinition, prec?: Prec): Disposer {
      return registerFacet(
        CommandFacet,
        command,
        prec !== undefined ? { prec } : undefined,
      );
    },
    registerKeymap(binding: KeymapBinding, prec?: Prec): Disposer {
      const effectivePrec = binding.prec ?? prec;
      return registerFacet(
        KeymapFacet,
        binding,
        effectivePrec !== undefined ? { prec: effectivePrec } : undefined,
      );
    },
    registerI18n(
      locale: string,
      dict: Readonly<Record<string, string>>,
      ns?: string,
    ): Disposer {
      const registry = requireI18nRegistry(childCtx);
      if (childCtx.scope.disposed) return noopDisposer;
      return childCtx.scope.effect(registry.register(locale, dict, ns));
    },
    registerViewContainer(
      desc: ViewContainerDescriptor,
      prec?: Prec,
    ): Disposer {
      if (childCtx.scope.disposed) return noopDisposer;
      const facets = childCtx.getService(FacetRegistryKey);
      const ui = getUiShellHost(childCtx);
      if (
        facets === undefined &&
        typeof ui?.registerViewContainer !== 'function'
      ) {
        requireFacetRegistry(childCtx);
      }
      const facetDisposer =
        facets !== undefined
          ? facets.register(
              ViewContainerFacet,
              desc,
              prec !== undefined ? { prec } : undefined,
            )
          : undefined;
      let uiDisposer: Disposer | undefined;
      try {
        uiDisposer =
          typeof ui?.registerViewContainer === 'function'
            ? ui.registerViewContainer(desc)
            : undefined;
      } catch (err) {
        facetDisposer?.();
        throw err;
      }
      return childCtx.scope.effect(combineDisposers(facetDisposer, uiDisposer));
    },
    registerView(desc: ExtensionViewDescriptor, prec?: Prec): Disposer {
      if (childCtx.scope.disposed) return noopDisposer;
      const facets = childCtx.getService(FacetRegistryKey);
      const ui = getUiShellHost(childCtx);
      if (facets === undefined && typeof ui?.registerView !== 'function') {
        requireFacetRegistry(childCtx);
      }
      const facetDisposer =
        facets !== undefined
          ? facets.register(
              ViewFacet,
              desc,
              prec !== undefined ? { prec } : undefined,
            )
          : undefined;
      let uiDisposer: Disposer | undefined;
      try {
        uiDisposer =
          typeof ui?.registerView === 'function'
            ? ui.registerView(desc)
            : undefined;
      } catch (err) {
        facetDisposer?.();
        throw err;
      }
      return trackCapability(
        'panels',
        combineDisposers(facetDisposer, uiDisposer),
      );
    },
    registerMenuItem(
      desc: ExtensionMenuItemDescriptor,
      prec?: Prec,
    ): Disposer {
      if (childCtx.scope.disposed) return noopDisposer;
      const facets = childCtx.getService(FacetRegistryKey);
      const ui = getUiShellHost(childCtx);
      if (facets === undefined && typeof ui?.registerMenuItem !== 'function') {
        requireFacetRegistry(childCtx);
      }
      const facetDisposer =
        facets !== undefined
          ? facets.register(
              MenuFacet,
              desc,
              prec !== undefined ? { prec } : undefined,
            )
          : undefined;
      let uiDisposer: Disposer | undefined;
      try {
        uiDisposer =
          typeof ui?.registerMenuItem === 'function'
            ? ui.registerMenuItem(desc)
            : undefined;
      } catch (err) {
        facetDisposer?.();
        throw err;
      }
      return childCtx.scope.effect(combineDisposers(facetDisposer, uiDisposer));
    },
    registerSidebarPanel(panel: ExtensionSidebarPanel): Disposer {
      if (childCtx.scope.disposed) return noopDisposer;
      const facets = childCtx.getService(FacetRegistryKey);
      const ui = getUiShellHost(childCtx);
      const hasLegacyPanel = typeof ui?.registerSidebarPanel === 'function';
      const hasView = typeof ui?.registerView === 'function';
      const adaptedView =
        facets !== undefined || (!hasLegacyPanel && hasView)
          ? sidebarPanelToViewDescriptor(panel)
          : undefined;

      let uiDisposer: Disposer | undefined;
      if (hasLegacyPanel) {
        uiDisposer = ui?.registerSidebarPanel?.(panel);
      } else if (hasView && adaptedView !== undefined) {
        uiDisposer = ui?.registerView?.(adaptedView);
      }

      let sidebarFacetDisposer: Disposer | undefined;
      let viewFacetDisposer: Disposer | undefined;
      if (facets !== undefined && adaptedView !== undefined) {
        try {
          childCtx.batch(() => {
            sidebarFacetDisposer = facets.register(SidebarPanelFacet, panel);
            viewFacetDisposer = facets.register(ViewFacet, adaptedView);
          });
        } catch (err) {
          combineDisposers(uiDisposer, sidebarFacetDisposer, viewFacetDisposer)();
          throw err;
        }
      }

      if (
        uiDisposer === undefined &&
        sidebarFacetDisposer === undefined &&
        viewFacetDisposer === undefined
      ) {
        return noopDisposer;
      }
      return trackCapability(
        'panels',
        combineDisposers(uiDisposer, sidebarFacetDisposer, viewFacetDisposer),
      );
    },
    registerStatusItem(item: ExtensionStatusBarItem): Disposer {
      if (childCtx.scope.disposed) return noopDisposer;
      const ui = getUiShellHost(childCtx);
      const facets = childCtx.getService(FacetRegistryKey);
      const uiDisposer =
        typeof ui?.registerStatusItem === 'function'
          ? ui.registerStatusItem(item)
          : undefined;
      let facetDisposer: Disposer | undefined;
      try {
        facetDisposer =
          facets !== undefined
            ? facets.register(StatusBarFacet, item)
            : undefined;
      } catch (err) {
        uiDisposer?.();
        throw err;
      }
      if (uiDisposer === undefined && facetDisposer === undefined) {
        return noopDisposer;
      }
      const record: ManagedStatusItem = {
        id: item.id,
        current: item,
        ui,
        facets,
        uiDisposer,
        facetDisposer,
        disposed: false,
      };
      const list = activeStatusItems.get(item.id);
      if (list !== undefined) {
        list.push(record);
      } else {
        activeStatusItems.set(item.id, [record]);
      }
      const cleanup = (): void => {
        if (record.disposed) return;
        record.disposed = true;
        const records = activeStatusItems.get(item.id);
        if (records !== undefined) {
          const index = records.indexOf(record);
          if (index >= 0) records.splice(index, 1);
          if (records.length === 0) activeStatusItems.delete(item.id);
        }
        const stopUi = record.uiDisposer;
        record.uiDisposer = undefined;
        const stopFacet = record.facetDisposer;
        record.facetDisposer = undefined;
        combineDisposers(stopUi, stopFacet)();
      };
      return trackCapability('statusItems', cleanup);
    },
    updateStatusItem(id: string, patch: ExtensionStatusBarItemPatch): void {
      if (childCtx.scope.disposed) return;
      const list = activeStatusItems.get(id);
      const record =
        list !== undefined && list.length > 0
          ? list[list.length - 1]
          : undefined;
      if (record === undefined || record.disposed) return;
      const merged = mergeStatusBarItem(record.current, patch);
      record.current = merged;
      const recordFacets = record.facets;
      if (recordFacets !== undefined && record.facetDisposer !== undefined) {
        childCtx.batch(() => {
          const prev = record.facetDisposer;
          record.facetDisposer = undefined;
          prev?.();
          record.facetDisposer = recordFacets.register(StatusBarFacet, merged);
        });
      }
      const ui = getUiShellHost(childCtx) ?? record.ui;
      if (ui !== undefined && typeof ui.updateStatusItem === 'function') {
        ui.updateStatusItem(id, patch, merged);
      } else if (
        ui !== undefined &&
        typeof ui.registerStatusItem === 'function'
      ) {
        const prevUi = record.uiDisposer;
        record.uiDisposer = undefined;
        prevUi?.();
        record.ui = ui;
        record.uiDisposer = ui.registerStatusItem(merged);
      }
      const workbenchHost = childCtx.getService(WorkbenchExtensionHostKey);
      if (workbenchHost !== undefined) {
        workbenchHost.notifyStatusItemUpdate({ id, patch, item: merged });
      }
    },
    revealView(viewId: string): void {
      if (childCtx.scope.disposed) return;
      if (typeof viewId !== 'string' || viewId.trim().length === 0) return;
      let handled = false;
      const workbenchHost = childCtx.getService(WorkbenchExtensionHostKey);
      if (workbenchHost !== undefined) {
        if (workbenchHost.revealListenerCount > 0) handled = true;
        workbenchHost.revealView(viewId);
      }
      const ui = getUiShellHost(childCtx);
      if (ui !== undefined && typeof ui.revealView === 'function') {
        ui.revealView(viewId);
        handled = true;
      }
      if (
        !handled &&
        ui !== undefined &&
        typeof ui.setSidebarOpen === 'function'
      ) {
        ui.setSidebarOpen(true);
      }
    },
    notify(message: string, opts?: ExtensionNotifyOptions): void {
      if (childCtx.scope.disposed) return;
      const ui = getUiShellHost(childCtx);
      if (ui === undefined || typeof ui.notify !== 'function') return;
      if (opts !== undefined) {
        ui.notify(message, opts);
      } else {
        ui.notify(message);
      }
    },
    provideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer {
      return childCtx.provideService(key, impl);
    },
    overrideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer {
      return childCtx.overrideService(key, impl);
    },
    wrapService<T>(key: ServiceKey<T>, wrap: (prev: T) => T): Disposer {
      return childCtx.wrapService(key, wrap);
    },
    effect(disposer: Disposer): Disposer {
      return childCtx.scope.effect(disposer);
    },
  };

  return { api, capabilities };
}

function createMountedExtension(
  descriptor: ExtensionDescriptor,
  childCtx: Context,
  capabilities: ExtensionCapabilities,
  mountMs: number,
): MountedExtension {
  const dispose = (): void => {
    childCtx.scope.dispose();
  };
  const mounted: MountedExtension = {
    id: descriptor.id,
    ...(descriptor.version !== undefined
      ? { version: descriptor.version }
      : {}),
    context: childCtx,
    scope: childCtx.scope,
    capabilities,
    mountMs,
    dispose,
    [Symbol.dispose]: dispose,
  };
  if ((DISPOSE_SYMBOL as symbol) !== (Symbol.dispose as symbol)) {
    Object.defineProperty(mounted, DISPOSE_SYMBOL, {
      value: dispose,
      enumerable: false,
      configurable: true,
      writable: false,
    });
  }
  return mounted;
}

export function defineExtension(
  descriptor: ExtensionDescriptor,
): ExtensionDefinition {
  if (typeof descriptor.id !== 'string' || descriptor.id.trim().length === 0) {
    throw new Error('Extension id must be a non-empty string.');
  }

  const definition: ExtensionDefinition = {
    ...descriptor,
    mount(parentCtx: Context): MountedExtension {
      const startedAt = nowMs();
      const childCtx = parentCtx.fork(descriptor.id);
      const { api, capabilities } = createExtensionApi(childCtx);
      try {
        const result = childCtx.profilePhase(
          'mount',
          () => descriptor.activate(api, extensionSdkHelpers),
          {
            pluginId: descriptor.id,
            parent: parentCtx.scope.id,
            stage: 'activate',
          },
        );
        if (isPromiseLike(result)) {
          Promise.resolve(result).then(
            (lateCleanup) => {
              if (typeof lateCleanup === 'function') {
                try {
                  lateCleanup();
                } catch {
                  // Ignore late cleanup errors after sync mount rejection.
                }
              }
            },
            () => {
              // Prevent unhandled rejection after sync mount throws.
            },
          );
          throw new Error(
            `Extension "${descriptor.id}" activate() returned a Promise; use mountAsync() instead of mount().`,
          );
        }
        if (typeof result === 'function') {
          childCtx.scope.effect(result);
        }
      } catch (err) {
        childCtx.scope.dispose();
        throw err;
      }

      const mountMs = Math.max(0, nowMs() - startedAt);
      return createMountedExtension(descriptor, childCtx, capabilities, mountMs);
    },
    async mountAsync(parentCtx: Context): Promise<MountedExtension> {
      const startedAt = nowMs();
      const childCtx = parentCtx.fork(descriptor.id);
      if (childCtx.scope.disposed) {
        throw new Error(
          `Extension "${descriptor.id}" mount aborted: scope was disposed before activation.`,
        );
      }
      const { api, capabilities } = createExtensionApi(childCtx);
      let ok = false;
      let isAsyncActivation = false;
      try {
        const result = childCtx.profilePhase(
          'mount',
          () => descriptor.activate(api, extensionSdkHelpers),
          {
            pluginId: descriptor.id,
            parent: parentCtx.scope.id,
            stage: 'activate',
          },
        );
        let cleanup: void | Disposer;
        if (isPromiseLike<void | Disposer>(result)) {
          isAsyncActivation = true;
          cleanup = await result;
        } else {
          cleanup = result;
        }

        if (childCtx.scope.disposed) {
          if (typeof cleanup === 'function') {
            childCtx.scope.effect(cleanup);
          }
          throw new Error(
            `Extension "${descriptor.id}" mount aborted: scope was disposed during activation.`,
          );
        }

        if (typeof cleanup === 'function') {
          childCtx.scope.effect(cleanup);
        }

        ok = true;
        const mountMs = Math.max(0, nowMs() - startedAt);
        return createMountedExtension(
          descriptor,
          childCtx,
          capabilities,
          mountMs,
        );
      } catch (err) {
        childCtx.scope.dispose();
        throw err;
      } finally {
        if (isAsyncActivation) {
          const durationMs = Math.max(0, nowMs() - startedAt);
          childCtx.profilePhase('mount', () => {}, {
            pluginId: descriptor.id,
            parent: parentCtx.scope.id,
            stage: 'activate-async',
            async: true,
            durationMs,
            ok,
          });
        }
      }
    },
  };

  return Object.freeze(definition);
}
