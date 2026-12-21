import type {
  DesktopWalBridge,
  DialogFilter,
  HostPluginInstallOptions,
  HostWindowState,
  OpenDialogOptions,
  SaveDialogOptions,
} from '@typetree/node-host/ipc-protocol';
import type {
  PluginHostFs,
  PluginHostNet,
  PluginHostProc,
} from '@typetree/plugin-sdk';

export interface PlatformFileFingerprint {
  readonly size: number;
  readonly mtimeMs: number;
  readonly exists?: boolean;
}

export interface PlatformWatchEvent {
  readonly kind?: 'changed' | 'removed' | 'error';
  readonly path?: string;
  readonly fingerprint?: PlatformFileFingerprint;
  readonly message?: string;
}

export type PlatformDialogFilter = DialogFilter;

export interface PlatformOpenDialogOptions extends OpenDialogOptions {
  readonly multiple?: boolean;
}

export type PlatformSaveDialogOptions = SaveDialogOptions;

export type PlatformWindowState = HostWindowState;

export type PlatformHostWalBridge = DesktopWalBridge;

export interface PlatformNativeHostCapabilities {
  readonly fs?: PluginHostFs;
  readonly proc?: PluginHostProc;
  readonly net?: PluginHostNet;
}

export interface PlatformLocalPluginChangeEvent {
  readonly pluginId: string;
  readonly path: string;
}

export interface PlatformHostPluginsBridge {
  list(): Promise<readonly unknown[]>;
  install(
    manifest: Record<string, unknown>,
    files: Readonly<Record<string, string | Uint8Array>> | ReadonlyMap<string, string | Uint8Array>,
    options?: HostPluginInstallOptions,
  ): Promise<unknown>;
  remove(id: string): Promise<boolean>;
  readFile(id: string, relativePath: string): Promise<Uint8Array>;
  installTarGz?(
    manifest: Record<string, unknown>,
    tgzBytes: Uint8Array,
    options?: {
      readonly stripComponents?: number;
      readonly installSource?: Record<string, unknown>;
    },
  ): Promise<unknown>;
  installLocalDir?(dirPath: string): Promise<unknown>;
  loadState?(): Promise<Record<string, unknown> | null>;
  saveState?(state: Record<string, unknown>): Promise<void>;
  watchLocal?(
    pluginId: string,
    dirPath: string,
    onChange: (ev: PlatformLocalPluginChangeEvent) => void,
  ): () => void;
}

export interface PlatformHost {
  readonly isDesktop: boolean;
  readonly platform: string;
  readonly fs: {
    readFile(filePath: string): Promise<Uint8Array>;
    writeFile(filePath: string, bytes: Uint8Array): Promise<void>;
    statFingerprint(filePath: string): Promise<PlatformFileFingerprint | null>;
    openDialog(options?: PlatformOpenDialogOptions): Promise<readonly string[]>;
    saveDialog(options?: PlatformSaveDialogOptions): Promise<string | null>;
    getPathForFile(file: File): string | null;
  };
  readonly watcher: {
    watch(
      filePath: string,
      onChange: (event: PlatformWatchEvent) => void,
    ): Promise<() => void>;
  };
  readonly shell: {
    revealInFolder(filePath: string): Promise<void>;
    openExternal(url: string): Promise<void>;
  };
  readonly window: {
    minimize?(): Promise<void>;
    toggleMaximize?(): Promise<void>;
    close?(): Promise<void>;
    getState?(): Promise<PlatformWindowState>;
    onStateChange?(callback: (state: PlatformWindowState) => void): () => void;
    setTitle(title: string): Promise<void>;
    setDocumentEdited(edited: boolean): Promise<void>;
    onRequestClose(callback: () => void): () => void;
    confirmClose(allow: boolean): Promise<void>;
  };
  readonly app: {
    signalReady(): Promise<void>;
    onOpenFiles(callback: (filePaths: readonly string[]) => void): () => void;
    onMenuCommand(callback: (commandId: string) => void): () => void;
  };
  readonly plugins?: PlatformHostPluginsBridge;
  readonly host?: PlatformNativeHostCapabilities;
  readonly wal?: DesktopWalBridge;
}

interface RawFingerprintLike {
  readonly size?: unknown;
  readonly mtimeMs?: unknown;
  readonly exists?: unknown;
}

interface RawHostBridge {
  readonly fs: {
    readBytes(filePath: string): Promise<Uint8Array>;
    writeAtomic(filePath: string, bytes: Uint8Array): Promise<unknown>;
    statFingerprint(filePath: string): Promise<unknown>;
    openDialog(options?: PlatformOpenDialogOptions): Promise<unknown>;
    saveDialog(options?: PlatformSaveDialogOptions): Promise<unknown>;
    getPathForFile?(file: File): unknown;
  };
  readonly shell: {
    openExternal(url: string): Promise<void>;
    showItemInFolder(filePath: string): Promise<void>;
  };
  readonly watcher: {
    watch(
      filePath: string,
      onChange: (event: unknown) => void,
      options?: unknown,
    ): Promise<() => unknown>;
  };
  readonly window: {
    minimize?(): Promise<void>;
    toggleMaximize?(): Promise<void>;
    close?(): Promise<void>;
    getState?(): Promise<unknown>;
    onStateChange?(callback: (state: unknown) => void): () => void;
    setTitle(title: string): Promise<void>;
    setDocumentEdited(edited: boolean): Promise<void>;
    onRequestClose(callback: () => void): () => void;
    confirmClose(allow: boolean): Promise<void>;
  };
  readonly app: {
    signalReady(): Promise<void>;
    onOpenFiles(callback: (filePaths: readonly string[]) => void): () => void;
    onMenuCommand?(callback: (commandId: string) => void): () => void;
  };
  readonly plugins?: {
    list(): Promise<readonly unknown[]>;
    install(
      manifest: Record<string, unknown>,
      files:
        | Readonly<Record<string, string | Uint8Array>>
        | ReadonlyMap<string, string | Uint8Array>,
      options?: HostPluginInstallOptions,
    ): Promise<unknown>;
    remove(id: string): Promise<boolean>;
    readFile(id: string, relativePath: string): Promise<Uint8Array>;
    installTarGz?(
      manifest: Record<string, unknown>,
      tgzBytes: Uint8Array,
      options?: {
        readonly stripComponents?: number;
        readonly installSource?: Record<string, unknown>;
      },
    ): Promise<unknown>;
    installLocalDir?(dirPath: string): Promise<unknown>;
    loadState?(): Promise<Record<string, unknown> | null>;
    saveState?(state: Record<string, unknown>): Promise<void>;
    watchLocal?(
      pluginId: string,
      dirPath: string,
      onChange: (ev: PlatformLocalPluginChangeEvent) => void,
    ): () => void;
  };
  readonly host?: unknown;
  readonly platform?: unknown;
  readonly wal?: unknown;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeFingerprint(
  value: unknown,
): PlatformFileFingerprint | null {
  if (!isObjectRecord(value)) return null;
  const candidate = value as RawFingerprintLike;
  const size = candidate.size;
  const mtimeMs = candidate.mtimeMs;
  if (
    typeof size !== 'number' ||
    !Number.isFinite(size) ||
    typeof mtimeMs !== 'number' ||
    !Number.isFinite(mtimeMs)
  ) {
    return null;
  }
  return {
    size,
    mtimeMs,
    exists: typeof candidate.exists === 'boolean' ? candidate.exists : true,
  };
}

function normalizeWalBridge(value: unknown): DesktopWalBridge | undefined {
  if (!isObjectRecord(value)) return undefined;
  const append = value['append'];
  const read = value['read'];
  const truncate = value['truncate'];
  if (
    typeof append !== 'function' ||
    typeof read !== 'function' ||
    typeof truncate !== 'function'
  ) {
    return undefined;
  }
  const bridge = value;
  return {
    append: (docKey, record) =>
      (append as DesktopWalBridge['append']).call(bridge, docKey, record),
    read: (docKey) =>
      (read as DesktopWalBridge['read']).call(bridge, docKey),
    truncate: (docKey) =>
      (truncate as DesktopWalBridge['truncate']).call(bridge, docKey),
  };
}

function normalizeWatchEvent(value: unknown): PlatformWatchEvent {
  if (!isObjectRecord(value)) {
    return { kind: 'error', message: 'Invalid watcher event' };
  }
  const path = typeof value['path'] === 'string' ? value['path'] : undefined;
  const kind = value['kind'];
  if (kind === 'changed' || kind === 'removed' || kind === 'error') {
    const fingerprint = normalizeFingerprint(value['fingerprint']);
    const message =
      typeof value['message'] === 'string' ? value['message'] : undefined;
    return {
      kind,
      ...(path !== undefined ? { path } : {}),
      ...(fingerprint !== null ? { fingerprint } : {}),
      ...(message !== undefined ? { message } : {}),
    };
  }
  const current = normalizeFingerprint(value['current']);
  if (current !== null) {
    return {
      kind: current.exists === false ? 'removed' : 'changed',
      ...(path !== undefined ? { path } : {}),
      fingerprint: current,
    };
  }
  const message = value['message'];
  return {
    kind: 'error',
    ...(path !== undefined ? { path } : {}),
    ...(typeof message === 'string' ? { message } : {}),
  };
}

function normalizeNativeHostCapabilities(
  value: unknown,
): PlatformNativeHostCapabilities | undefined {
  if (!isObjectRecord(value)) return undefined;
  const fs = isObjectRecord(value['fs'])
    ? (value['fs'] as unknown as PluginHostFs)
    : undefined;
  const proc = isObjectRecord(value['proc'])
    ? (value['proc'] as unknown as PluginHostProc)
    : undefined;
  const net = isObjectRecord(value['net'])
    ? (value['net'] as unknown as PluginHostNet)
    : undefined;
  if (fs === undefined && proc === undefined && net === undefined) {
    return undefined;
  }
  return {
    ...(fs !== undefined ? { fs } : {}),
    ...(proc !== undefined ? { proc } : {}),
    ...(net !== undefined ? { net } : {}),
  };
}

function normalizeWindowState(value: unknown): PlatformWindowState {
  if (!isObjectRecord(value)) {
    return { isMaximized: false, isFocused: true, isFullScreen: false };
  }
  return {
    isMaximized: value['isMaximized'] === true,
    isFocused: value['isFocused'] !== false,
    isFullScreen: value['isFullScreen'] === true,
  };
}

export function getWindowTypeTreeHost(
  win?: unknown,
): unknown | undefined {
  try {
    const container = (win ?? globalThis) as unknown;
    if (!isObjectRecord(container)) return undefined;
    const raw = container['typetreeHost'];
    if (!isObjectRecord(raw)) return undefined;
    if (
      !isObjectRecord(raw['fs']) ||
      !isObjectRecord(raw['window']) ||
      !isObjectRecord(raw['watcher']) ||
      !isObjectRecord(raw['shell'])
    ) {
      return undefined;
    }
    return raw;
  } catch {
    return undefined;
  }
}

export function createElectronPlatformHost(rawHost: unknown): PlatformHost {
  if (!isObjectRecord(rawHost)) {
    throw new TypeError('Invalid TypeTree host bridge');
  }
  const raw = rawHost as unknown as RawHostBridge;
  if (
    !isObjectRecord(raw.fs) ||
    !isObjectRecord(raw.window) ||
    !isObjectRecord(raw.watcher) ||
    !isObjectRecord(raw.shell) ||
    !isObjectRecord(raw.app)
  ) {
    throw new TypeError('Invalid TypeTree host bridge');
  }

  const rawPlugins = raw.plugins;
  const plugins: PlatformHostPluginsBridge | undefined = isObjectRecord(
    rawPlugins,
  )
    ? {
        list: () => rawPlugins.list(),
        install: (manifest, files, options) =>
          rawPlugins.install(manifest, files, options),
        remove: (id) => rawPlugins.remove(id),
        readFile: (id, relativePath) =>
          rawPlugins.readFile(id, relativePath),
        ...(typeof rawPlugins.installTarGz === 'function'
          ? {
              installTarGz: (
                manifest: Record<string, unknown>,
                tgzBytes: Uint8Array,
                options?: {
                  readonly stripComponents?: number;
                  readonly installSource?: Record<string, unknown>;
                },
              ) =>
                rawPlugins.installTarGz!(manifest, tgzBytes, options),
            }
          : {}),
        ...(typeof rawPlugins.installLocalDir === 'function'
          ? {
              installLocalDir: (dirPath: string) =>
                rawPlugins.installLocalDir!(dirPath),
            }
          : {}),
        ...(typeof rawPlugins.loadState === 'function'
          ? {
              loadState: async (): Promise<Record<
                string,
                unknown
              > | null> => {
                const state = await rawPlugins.loadState!();
                return isObjectRecord(state) ? state : null;
              },
            }
          : {}),
        ...(typeof rawPlugins.saveState === 'function'
          ? {
              saveState: (state: Record<string, unknown>) =>
                rawPlugins.saveState!(state),
            }
          : {}),
        ...(typeof rawPlugins.watchLocal === 'function'
          ? {
              watchLocal: (
                pluginId: string,
                dirPath: string,
                onChange: (ev: PlatformLocalPluginChangeEvent) => void,
              ) => rawPlugins.watchLocal!(pluginId, dirPath, onChange),
            }
          : {}),
      }
    : undefined;

  const host = normalizeNativeHostCapabilities(raw.host);
  const wal = normalizeWalBridge(raw.wal);

  const platform =
    typeof raw.platform === 'string' && raw.platform.length > 0
      ? raw.platform
      : detectWebPlatform();

  return {
    isDesktop: true,
    platform,
    fs: {
      readFile: (filePath) => raw.fs.readBytes(filePath),
      writeFile: async (filePath, bytes) => {
        await raw.fs.writeAtomic(filePath, bytes);
      },
      statFingerprint: async (filePath) => {
        try {
          const fingerprint = await raw.fs.statFingerprint(filePath);
          return normalizeFingerprint(fingerprint);
        } catch {
          return null;
        }
      },
      openDialog: async (options) => {
        const result = await raw.fs.openDialog(options);
        if (!Array.isArray(result)) return [];
        return result.filter((entry): entry is string => typeof entry === 'string');
      },
      saveDialog: async (options) => {
        const result = await raw.fs.saveDialog(options);
        return typeof result === 'string' && result.length > 0 ? result : null;
      },
      getPathForFile: (file) => {
        const getter = raw.fs.getPathForFile;
        if (typeof getter !== 'function') return null;
        try {
          const result = getter.call(raw.fs, file);
          return typeof result === 'string' && result.length > 0 ? result : null;
        } catch {
          return null;
        }
      },
    },
    watcher: {
      watch: async (filePath, onChange) => {
        const unwatch = await raw.watcher.watch(filePath, (event) => {
          onChange(normalizeWatchEvent(event));
        });
        let disposed = false;
        return () => {
          if (disposed) return;
          disposed = true;
          try {
            const result = unwatch();
            if (
              isObjectRecord(result) &&
              typeof result.then === 'function'
            ) {
              void Promise.resolve(result).catch(() => undefined);
            } else if (typeof result === 'function') {
              const maybePromise = result();
              if (
                isObjectRecord(maybePromise) &&
                typeof maybePromise.then === 'function'
              ) {
                void Promise.resolve(maybePromise).catch(() => undefined);
              }
            }
          } catch {
            // Best-effort unwatch: ignore failures from teardown.
          }
        };
      },
    },
    shell: {
      revealInFolder: (filePath) => raw.shell.showItemInFolder(filePath),
      openExternal: (url) => raw.shell.openExternal(url),
    },
    window: {
      minimize: async () => {
        if (typeof raw.window.minimize === 'function') {
          await raw.window.minimize();
        }
      },
      toggleMaximize: async () => {
        if (typeof raw.window.toggleMaximize === 'function') {
          await raw.window.toggleMaximize();
        }
      },
      close: async () => {
        if (typeof raw.window.close === 'function') {
          await raw.window.close();
        }
      },
      getState: async () => {
        if (typeof raw.window.getState !== 'function') {
          return { isMaximized: false, isFocused: true, isFullScreen: false };
        }
        return normalizeWindowState(await raw.window.getState());
      },
      onStateChange: (callback) =>
        typeof raw.window.onStateChange === 'function'
          ? raw.window.onStateChange((state) => {
              callback(normalizeWindowState(state));
            })
          : () => undefined,
      setTitle: (title) => raw.window.setTitle(title),
      setDocumentEdited: (edited) => raw.window.setDocumentEdited(edited),
      onRequestClose: (callback) => raw.window.onRequestClose(callback),
      confirmClose: (allow) => raw.window.confirmClose(allow),
    },
    app: {
      signalReady: () => raw.app.signalReady(),
      onOpenFiles: (callback) => raw.app.onOpenFiles(callback),
      onMenuCommand: (callback) =>
        typeof raw.app.onMenuCommand === 'function'
          ? raw.app.onMenuCommand(callback)
          : () => undefined,
    },
    ...(plugins !== undefined ? { plugins } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(wal !== undefined ? { wal } : {}),
  };
}

function detectWebPlatform(): string {
  try {
    const nav = (
      globalThis as {
        readonly navigator?: {
          readonly platform?: string;
          readonly userAgent?: string;
          readonly userAgentData?: { readonly platform?: string };
        };
      }
    ).navigator;
    if (nav === undefined || nav === null) return 'web';
    const rawPlatform = nav.userAgentData?.platform ?? nav.platform ?? '';
    const descriptor = `${rawPlatform} ${nav.userAgent ?? ''}`.toLowerCase();
    if (
      descriptor.includes('mac') ||
      descriptor.includes('darwin') ||
      descriptor.includes('iphone') ||
      descriptor.includes('ipad')
    ) {
      return 'darwin';
    }
    if (descriptor.includes('win')) return 'win32';
    if (descriptor.includes('linux') || descriptor.includes('x11')) {
      return 'linux';
    }
  } catch {
    // Fall through to the generic web platform label.
  }
  return 'web';
}

export function createWebPlatformHost(): PlatformHost {
  const unsupported = (operation: string): Promise<never> =>
    Promise.reject(
      new Error(
        `File system ${operation} is only available in the TypeTree desktop app`,
      ),
    );

  return {
    isDesktop: false,
    platform: detectWebPlatform(),
    fs: {
      readFile: () => unsupported('read'),
      writeFile: () => unsupported('write'),
      statFingerprint: async () => null,
      openDialog: async () => [],
      saveDialog: async () => null,
      getPathForFile: () => null,
    },
    watcher: {
      watch: async () => async () => undefined,
    },
    shell: {
      revealInFolder: async () => undefined,
      openExternal: async (url) => {
        if (!/^https?:\/\//i.test(url)) return;
        try {
          if (
            typeof window !== 'undefined' &&
            typeof window.open === 'function'
          ) {
            window.open(url, '_blank', 'noopener,noreferrer');
          }
        } catch {
          // Popup blockers or sandboxed environments may reject window.open.
        }
      },
    },
    window: {
      minimize: async () => undefined,
      toggleMaximize: async () => undefined,
      close: async () => undefined,
      getState: async () => ({
        isMaximized: false,
        isFocused: true,
        isFullScreen: false,
      }),
      onStateChange: () => () => undefined,
      setTitle: async (title) => {
        try {
          if (typeof document !== 'undefined') {
            document.title = title;
          }
        } catch {
          // Ignore document title updates in restricted environments.
        }
      },
      setDocumentEdited: async () => undefined,
      onRequestClose: () => () => undefined,
      confirmClose: async () => undefined,
    },
    app: {
      signalReady: async () => undefined,
      onOpenFiles: () => () => undefined,
      onMenuCommand: () => () => undefined,
    },
  };
}

export function resolvePlatformHost(win?: unknown): PlatformHost {
  const raw = getWindowTypeTreeHost(win);
  return raw !== undefined
    ? createElectronPlatformHost(raw)
    : createWebPlatformHost();
}

export function extractBasename(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return slash >= 0 ? filePath.slice(slash + 1) : filePath;
}
