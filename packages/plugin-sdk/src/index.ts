import type { Context, Disposer, PluginScope, ServiceKey } from '@typetree/kernel';
import { DISPOSE_SYMBOL, createServiceKey } from '@typetree/kernel';
import type {
  DocStore,
  Facet,
  FacetRegisterOptions,
  FacetRegistry,
  FocusLayer,
  FocusStack,
  I18nRegistry,
  NodeKind,
  Prec,
} from '@typetree/core';
import {
  FacetRegistry as FacetRegistryValue,
  I18nRegistry as I18nRegistryValue,
  defineFacet,
} from '@typetree/core';
import { CodecFacet, type CodecPlugin } from './codec.js';
import { LensFacet, type LensPlugin } from './lens.js';
import { SchemaFacet, type SchemaProvider } from './schema.js';
import { TransformFacet, type TransformPlugin } from './transform.js';

export * from '@typetree/kernel';
export * from '@typetree/core';
export * from './lens.js';
export * from './codec.js';
export * from './schema.js';
export * from './transform.js';

export const FacetRegistryKey = createServiceKey<FacetRegistryValue>(
  'typetree.facets',
);
export const I18nRegistryKey = createServiceKey<I18nRegistryValue>(
  'typetree.i18n',
);
export const FocusStackKey = createServiceKey<FocusStack>('typetree.focus');
export const DocStoreKey = createServiceKey<DocStore>('typetree.store');

declare module '@typetree/kernel' {
  interface ServiceMap {
    'typetree.facets': FacetRegistry;
    'typetree.i18n': I18nRegistry;
    'typetree.focus': FocusStack;
    'typetree.store': DocStore;
    'typetree.codec': CodecPlugin;
    'typetree.schema': SchemaProvider;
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

export interface ExtensionAPI {
  readonly ctx: Context;
  readonly scope: PluginScope;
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
  provideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer;
  overrideService<T>(key: ServiceKey<T>, impl: NoInfer<T>): Disposer;
  wrapService<T>(key: ServiceKey<T>, wrap: (prev: T) => T): Disposer;
  effect(disposer: Disposer): Disposer;
}

export interface ExtensionDescriptor {
  readonly id: string;
  readonly version?: string;
  activate(api: ExtensionAPI): void | Disposer;
}

export interface MountedExtension {
  readonly id: string;
  readonly version?: string;
  readonly context: Context;
  readonly scope: PluginScope;
  dispose(): void;
  [Symbol.dispose](): void;
}

export interface ExtensionDefinition extends ExtensionDescriptor {
  mount(parentCtx: Context): MountedExtension;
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

function createExtensionApi(childCtx: Context): ExtensionAPI {
  const registerFacet: ExtensionAPI['registerFacet'] = <T>(
    facet: Facet<T>,
    value: NoInfer<T>,
    options?: Omit<FacetRegisterOptions, 'scope'>,
  ): Disposer => {
    const registry = requireFacetRegistry(childCtx);
    const registerOptions: FacetRegisterOptions = {
      ...(options?.kinds !== undefined ? { kinds: options.kinds } : {}),
      ...(options?.prec !== undefined ? { prec: options.prec } : {}),
      scope: childCtx.scope,
    };
    return registry.register(facet, value, registerOptions);
  };

  const api: ExtensionAPI = {
    ctx: childCtx,
    scope: childCtx.scope,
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
      return childCtx.scope.effect(registry.register(locale, dict, ns));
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

  return api;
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
      const childCtx = parentCtx.fork(descriptor.id);
      const api = createExtensionApi(childCtx);
      try {
        const cleanup = descriptor.activate(api);
        if (typeof cleanup === 'function') {
          childCtx.scope.effect(cleanup);
        }
      } catch (err) {
        childCtx.scope.dispose();
        throw err;
      }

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
    },
  };

  return Object.freeze(definition);
}
