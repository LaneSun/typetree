import * as kernelRuntime from '@typetree/kernel';
import * as coreRuntime from '@typetree/core';
import * as pluginSdkRuntime from '@typetree/plugin-sdk';

export const TYPETREE_RUNTIME_GLOBAL = '__TYPETREE_RUNTIME__' as const;
export const TYPETREE_BRIDGE_VERSION = '2.0.0-alpha.1' as const;

export const TYPETREE_HOST_IMPORT_SPECIFIERS = [
  '@typetree/kernel',
  '@typetree/core',
  '@typetree/plugin-sdk',
  '@typetree/ui-shell',
  '@typetree/ui-shell/controls',
  '@typetree/layout-renderer',
] as const;

export interface TypeTreeRuntimeBridge {
  readonly version: string;
  readonly kernel: unknown;
  readonly core: unknown;
  readonly pluginSdk: unknown;
  readonly uiShell?: unknown;
  readonly uiShellControls?: unknown;
  readonly layoutRenderer?: unknown;
}

function getGlobalHost(): Record<string, unknown> {
  return globalThis as unknown as Record<string, unknown>;
}

function isBridgeLike(value: unknown): value is TypeTreeRuntimeBridge {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['version'] === 'string' &&
    candidate['kernel'] !== undefined &&
    candidate['core'] !== undefined &&
    candidate['pluginSdk'] !== undefined
  );
}

export function installTypeTreeRuntimeBridge(
  bridge: TypeTreeRuntimeBridge,
): void {
  const frozen: TypeTreeRuntimeBridge = Object.freeze({
    version: bridge.version,
    kernel: bridge.kernel,
    core: bridge.core,
    pluginSdk: bridge.pluginSdk,
    ...(bridge.uiShell !== undefined ? { uiShell: bridge.uiShell } : {}),
    ...(bridge.uiShellControls !== undefined
      ? { uiShellControls: bridge.uiShellControls }
      : {}),
    ...(bridge.layoutRenderer !== undefined
      ? { layoutRenderer: bridge.layoutRenderer }
      : {}),
  });
  getGlobalHost()[TYPETREE_RUNTIME_GLOBAL] = frozen;
}

export function getTypeTreeRuntimeBridge(): TypeTreeRuntimeBridge | undefined {
  const candidate: unknown = getGlobalHost()[TYPETREE_RUNTIME_GLOBAL];
  return isBridgeLike(candidate) ? candidate : undefined;
}

export function ensureDefaultRuntimeBridge(): TypeTreeRuntimeBridge {
  const existing = getTypeTreeRuntimeBridge();
  if (existing !== undefined) {
    return existing;
  }
  installTypeTreeRuntimeBridge({
    version: TYPETREE_BRIDGE_VERSION,
    kernel: kernelRuntime,
    core: coreRuntime,
    pluginSdk: pluginSdkRuntime,
  });
  const installed = getTypeTreeRuntimeBridge();
  if (installed === undefined) {
    throw new Error('Failed to install the TypeTree runtime bridge.');
  }
  return installed;
}
