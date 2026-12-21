import { createRequire } from 'node:module';
import { IPC_CHANNELS } from '@typetree/node-host';
import type {
  AtomicChunk,
  DesktopBridgeApi,
  DesktopWalBridge,
  FileFingerprint,
  FileFingerprintEvent,
  HostFsDirEntry,
  HostFsStatResult,
  HostNetFetchOptions,
  HostNetFetchRequest,
  HostPluginInstallOptions,
  HostPluginTarGzOptions,
  HostProcExecOptions,
  HostProcExecResult,
  HostWindowState,
  LocalPluginEntry,
  LocalPluginManifest,
  OpenDialogOptions,
  SaveDialogOptions,
  WatchFileOptions,
  WriteAtomicOptions,
  WriteAtomicResult,
} from '@typetree/node-host';

export type {
  DialogFilter,
  HostFsDirEntry,
  HostFsStatResult,
  HostNetFetchOptions,
  HostNetFetchRequest,
  HostPluginInstallOptions,
  HostPluginTarGzOptions,
  HostProcExecOptions,
  HostProcExecResult,
  HostWindowState,
  OpenDialogOptions,
  SaveDialogOptions,
} from '@typetree/node-host';

const ELECTRON_MODULE = 'electron';

export interface ElectronIpcRendererEvent {
  readonly sender: unknown;
}

export interface ElectronIpcRenderer {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(
    channel: string,
    listener: (event: ElectronIpcRendererEvent, ...args: unknown[]) => void,
  ): this;
  removeListener(
    channel: string,
    listener: (event: ElectronIpcRendererEvent, ...args: unknown[]) => void,
  ): this;
}

export interface ElectronContextBridge {
  exposeInMainWorld(apiKey: string, api: unknown): void;
}

export interface ElectronWebUtils {
  getPathForFile(file: File): string;
}

export interface ElectronPreloadRuntime {
  readonly contextBridge: ElectronContextBridge;
  readonly ipcRenderer: ElectronIpcRenderer;
  readonly webUtils?: ElectronWebUtils;
}

export type UnwatchFile = () => Promise<void>;

export interface HostFsBridge {
  readBytes(filePath: string): Promise<Uint8Array>;
  writeAtomic(
    filePath: string,
    chunks: AtomicChunk | Iterable<AtomicChunk> | AsyncIterable<AtomicChunk>,
    options?: WriteAtomicOptions,
  ): Promise<WriteAtomicResult>;
  statFingerprint(filePath: string): Promise<FileFingerprint>;
  openDialog(options?: OpenDialogOptions): Promise<string[]>;
  saveDialog(options?: SaveDialogOptions): Promise<string | null>;
  getPathForFile(file: File): string | null;
}

export interface HostShellBridge {
  openExternal(url: string): Promise<void>;
  showItemInFolder(filePath: string): Promise<void>;
}

export interface HostWatcherBridge {
  watch(
    filePath: string,
    onChange: (event: FileFingerprintEvent) => void,
    options?: WatchFileOptions,
  ): Promise<UnwatchFile>;
}

export interface HostWindowBridge {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  getState(): Promise<HostWindowState>;
  onStateChange(callback: (state: HostWindowState) => void): () => void;
  setTitle(title: string): Promise<void>;
  setDocumentEdited(edited: boolean): Promise<void>;
  onRequestClose(callback: () => void): () => void;
  confirmClose(allow: boolean): Promise<void>;
}

export interface HostAppBridge {
  signalReady(): Promise<void>;
  onOpenFiles(callback: (filePaths: readonly string[]) => void): () => void;
  onMenuCommand?(callback: (commandId: string) => void): () => void;
}

export interface HostPluginLocalChange {
  readonly pluginId: string;
  readonly path: string;
}

export interface HostPluginsBridge {
  list(): Promise<readonly LocalPluginEntry[]>;
  install(
    manifest: LocalPluginManifest,
    files:
      | Readonly<Record<string, string | Uint8Array>>
      | ReadonlyMap<string, string | Uint8Array>,
    options?: HostPluginInstallOptions,
  ): Promise<LocalPluginEntry>;
  installTarGz(
    manifest: LocalPluginManifest,
    tgzBytes: Uint8Array,
    options?: HostPluginTarGzOptions,
  ): Promise<LocalPluginEntry>;
  installLocalDir(dirPath: string): Promise<LocalPluginEntry>;
  remove(id: string): Promise<boolean>;
  readFile(id: string, relativePath: string): Promise<Uint8Array>;
  loadState(): Promise<Record<string, unknown> | null>;
  saveState(state: Record<string, unknown>): Promise<void>;
  watchLocal(
    pluginId: string,
    dirPath: string,
    onChange: (change: HostPluginLocalChange) => void,
  ): () => void;
}

export interface HostCapabilityFsBridge {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  stat(path: string): Promise<HostFsStatResult>;
  readdir(path: string): Promise<readonly HostFsDirEntry[]>;
  mkdir(
    path: string,
    options?: { readonly recursive?: boolean },
  ): Promise<void>;
  rm(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): Promise<void>;
}

export interface HostCapabilityProcBridge {
  exec(
    command: string,
    options?: HostProcExecOptions,
  ): Promise<HostProcExecResult>;
}

export interface HostCapabilityNetResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  text(): string;
  json(): unknown;
}

export interface HostCapabilityNetBridge {
  fetch(
    url: string,
    options?: HostNetFetchOptions,
  ): Promise<HostCapabilityNetResponse>;
}

export interface HostCapabilitiesBridge {
  readonly fs: HostCapabilityFsBridge;
  readonly proc: HostCapabilityProcBridge;
  readonly net: HostCapabilityNetBridge;
}

export interface TypeTreeHostBridge extends DesktopBridgeApi {
  readonly fs: HostFsBridge;
  readonly shell: HostShellBridge;
  readonly watcher: HostWatcherBridge;
  readonly window: HostWindowBridge;
  readonly plugins?: HostPluginsBridge;
  readonly app: HostAppBridge;
  readonly host: HostCapabilitiesBridge;
  readonly wal: DesktopWalBridge;
  readonly platform: NodeJS.Platform;
}

interface WatcherChangePayload {
  readonly watchId: string;
  readonly event: FileFingerprintEvent;
}

function isWatcherChangePayload(value: unknown): value is WatcherChangePayload {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.watchId === 'string' && 'event' in record;
}

function normalizeHostWindowState(value: unknown): HostWindowState | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  return {
    isMaximized: record.isMaximized === true,
    isFocused: record.isFocused !== false,
    isFullScreen: record.isFullScreen === true,
  };
}

function normalizeHostFsStat(value: unknown): HostFsStatResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      exists: false,
      isFile: false,
      isDirectory: false,
      size: 0,
      mtimeMs: 0,
    };
  }
  const record = value as Record<string, unknown>;
  return {
    exists: record.exists === true,
    isFile: record.isFile === true,
    isDirectory: record.isDirectory === true,
    size:
      typeof record.size === 'number' && Number.isFinite(record.size)
        ? record.size
        : 0,
    mtimeMs:
      typeof record.mtimeMs === 'number' && Number.isFinite(record.mtimeMs)
        ? record.mtimeMs
        : 0,
  };
}

function normalizeHostDirEntries(value: unknown): HostFsDirEntry[] {
  if (!Array.isArray(value)) {
    throw new TypeError('Invalid directory listing returned from host');
  }
  const entries: HostFsDirEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.name !== 'string') continue;
    entries.push({
      name: record.name,
      isFile: record.isFile === true,
      isDirectory: record.isDirectory === true,
    });
  }
  return entries;
}

function normalizeHostHeaders(
  value: unknown,
): Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const headers: Record<string, string> = {};
  for (const [key, entry] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (typeof entry === 'string') headers[key] = entry;
  }
  return headers;
}

function decodeBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}

function requirePluginEntry(result: unknown): LocalPluginEntry {
  if (typeof result !== 'object' || result === null) {
    throw new TypeError('Invalid plugin entry returned from host');
  }
  return result as LocalPluginEntry;
}

interface LocalWatchSubscription {
  readonly pluginId: string;
  readonly onChange: (change: HostPluginLocalChange) => void;
  disposed: boolean;
  watchId: string | undefined;
}

export function createHostBridge(
  ipcRenderer: ElectronIpcRenderer,
  webUtils?: ElectronWebUtils,
): TypeTreeHostBridge {
  const watchListeners = new Map<string, (event: FileFingerprintEvent) => void>();
  let changeListenerAttached = false;
  const localWatchSubscriptions = new Set<LocalWatchSubscription>();
  let localChangeListenerAttached = false;

  const handleWatcherChange = (
    _event: ElectronIpcRendererEvent,
    ...args: unknown[]
  ): void => {
    const payload = args[0];
    if (!isWatcherChangePayload(payload)) return;
    const listener = watchListeners.get(payload.watchId);
    if (listener !== undefined) {
      listener(payload.event);
    }
  };

  const handleLocalChange = (
    _event: ElectronIpcRendererEvent,
    ...args: unknown[]
  ): void => {
    const payload = args[0];
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return;
    }
    const record = payload as Record<string, unknown>;
    if (typeof record.pluginId !== 'string' || typeof record.path !== 'string') {
      return;
    }
    const change: HostPluginLocalChange = {
      pluginId: record.pluginId,
      path: record.path,
    };
    for (const subscription of [...localWatchSubscriptions]) {
      if (!subscription.disposed && subscription.pluginId === change.pluginId) {
        subscription.onChange(change);
      }
    }
  };

  const invokeVoid = async (channel: string, ...args: unknown[]): Promise<void> => {
    await ipcRenderer.invoke(channel, ...args);
  };

  const fs: HostFsBridge = {
    async readBytes(filePath: string): Promise<Uint8Array> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.fsReadBytes, filePath);
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      throw new TypeError('Invalid byte payload returned from host');
    },

    async writeAtomic(
      filePath: string,
      chunks: AtomicChunk | Iterable<AtomicChunk> | AsyncIterable<AtomicChunk>,
      options?: WriteAtomicOptions,
    ): Promise<WriteAtomicResult> {
      let serializedChunks: AtomicChunk | AtomicChunk[];
      if (typeof chunks === 'string' || chunks instanceof Uint8Array) {
        serializedChunks = chunks;
      } else if (Array.isArray(chunks)) {
        serializedChunks = chunks;
      } else {
        const collected: AtomicChunk[] = [];
        for await (const chunk of chunks) {
          collected.push(chunk);
        }
        serializedChunks = collected;
      }
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.fsWriteAtomic,
        filePath,
        serializedChunks,
        options,
      );
      return result as WriteAtomicResult;
    },

    async statFingerprint(filePath: string): Promise<FileFingerprint> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.fsStatFingerprint, filePath);
      return result as FileFingerprint;
    },

    async openDialog(options?: OpenDialogOptions): Promise<string[]> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.fsOpenDialog, options);
      if (!Array.isArray(result)) {
        throw new TypeError('Invalid open dialog result returned from host');
      }
      return result.filter((entry): entry is string => typeof entry === 'string');
    },

    async saveDialog(options?: SaveDialogOptions): Promise<string | null> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.fsSaveDialog, options);
      if (result === null || result === undefined) return null;
      if (typeof result !== 'string') {
        throw new TypeError('Invalid save dialog result returned from host');
      }
      return result;
    },

    getPathForFile(file: File): string | null {
      if (
        webUtils === undefined ||
        webUtils === null ||
        typeof webUtils.getPathForFile !== 'function'
      ) {
        return null;
      }
      try {
        const filePath = webUtils.getPathForFile(file);
        return typeof filePath === 'string' && filePath.length > 0 ? filePath : null;
      } catch {
        return null;
      }
    },
  };

  const shell: HostShellBridge = {
    async openExternal(url: string): Promise<void> {
      await invokeVoid(IPC_CHANNELS.shellOpenExternal, url);
    },

    async showItemInFolder(filePath: string): Promise<void> {
      await invokeVoid(IPC_CHANNELS.shellShowItemInFolder, filePath);
    },
  };

  const watcher: HostWatcherBridge = {
    async watch(
      filePath: string,
      onChange: (event: FileFingerprintEvent) => void,
      options?: WatchFileOptions,
    ): Promise<UnwatchFile> {
      const watchId = await ipcRenderer.invoke(
        IPC_CHANNELS.watcherWatch,
        filePath,
        options,
      );
      if (typeof watchId !== 'string' || watchId.length === 0) {
        throw new TypeError('Invalid watch identifier returned from host');
      }

      watchListeners.set(watchId, onChange);
      if (!changeListenerAttached) {
        ipcRenderer.on(IPC_CHANNELS.watcherChange, handleWatcherChange);
        changeListenerAttached = true;
      }

      let unwatched = false;
      return async (): Promise<void> => {
        if (unwatched) return;
        unwatched = true;

        watchListeners.delete(watchId);
        if (watchListeners.size === 0 && changeListenerAttached) {
          ipcRenderer.removeListener(IPC_CHANNELS.watcherChange, handleWatcherChange);
          changeListenerAttached = false;
        }

        await ipcRenderer.invoke(IPC_CHANNELS.watcherUnwatch, watchId);
      };
    },
  };

  const windowBridge: HostWindowBridge = {
    minimize(): Promise<void> {
      return invokeVoid(IPC_CHANNELS.windowMinimize);
    },

    toggleMaximize(): Promise<void> {
      return invokeVoid(IPC_CHANNELS.windowToggleMaximize);
    },

    close(): Promise<void> {
      return invokeVoid(IPC_CHANNELS.windowClose);
    },

    async getState(): Promise<HostWindowState> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.windowGetState);
      return (
        normalizeHostWindowState(result) ?? {
          isMaximized: false,
          isFocused: true,
          isFullScreen: false,
        }
      );
    },

    onStateChange(callback: (state: HostWindowState) => void): () => void {
      const handler = (
        _event: ElectronIpcRendererEvent,
        ...args: unknown[]
      ): void => {
        const next = normalizeHostWindowState(args[0]);
        if (next !== null) callback(next);
      };
      ipcRenderer.on(IPC_CHANNELS.windowStateChange, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(IPC_CHANNELS.windowStateChange, handler);
      };
    },

    setTitle(title: string): Promise<void> {
      return invokeVoid(IPC_CHANNELS.windowSetTitle, title);
    },

    setDocumentEdited(edited: boolean): Promise<void> {
      return invokeVoid(IPC_CHANNELS.windowSetDocumentEdited, edited);
    },

    onRequestClose(callback: () => void): () => void {
      const handler = (): void => {
        callback();
      };
      ipcRenderer.on(IPC_CHANNELS.windowRequestClose, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(IPC_CHANNELS.windowRequestClose, handler);
      };
    },

    confirmClose(allow: boolean): Promise<void> {
      return invokeVoid(IPC_CHANNELS.windowConfirmClose, allow);
    },
  };

  const app: HostAppBridge = {
    signalReady(): Promise<void> {
      return invokeVoid(IPC_CHANNELS.appRendererReady);
    },

    onOpenFiles(callback: (filePaths: readonly string[]) => void): () => void {
      const handler = (
        _event: ElectronIpcRendererEvent,
        ...args: unknown[]
      ): void => {
        const payload = args[0];
        if (!Array.isArray(payload)) return;
        const filePaths = payload.filter(
          (entry): entry is string => typeof entry === 'string',
        );
        callback(filePaths);
      };
      ipcRenderer.on(IPC_CHANNELS.appOpenFiles, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(IPC_CHANNELS.appOpenFiles, handler);
      };
    },

    onMenuCommand(callback: (commandId: string) => void): () => void {
      const handler = (
        _event: ElectronIpcRendererEvent,
        ...args: unknown[]
      ): void => {
        const commandId = args[0];
        if (typeof commandId !== 'string' || commandId.length === 0) return;
        callback(commandId);
      };
      ipcRenderer.on(IPC_CHANNELS.appMenuCommand, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(IPC_CHANNELS.appMenuCommand, handler);
      };
    },
  };

  const plugins: HostPluginsBridge = {
    async list(): Promise<readonly LocalPluginEntry[]> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.pluginsList);
      if (!Array.isArray(result)) {
        throw new TypeError('Invalid plugin list returned from host');
      }
      return result as readonly LocalPluginEntry[];
    },

    async install(
      manifest: LocalPluginManifest,
      files:
        | Readonly<Record<string, string | Uint8Array>>
        | ReadonlyMap<string, string | Uint8Array>,
      options?: HostPluginInstallOptions,
    ): Promise<LocalPluginEntry> {
      const result =
        options === undefined
          ? await ipcRenderer.invoke(
              IPC_CHANNELS.pluginsInstall,
              manifest,
              files,
            )
          : await ipcRenderer.invoke(
              IPC_CHANNELS.pluginsInstall,
              manifest,
              files,
              options,
            );
      return requirePluginEntry(result);
    },

    async installTarGz(
      manifest: LocalPluginManifest,
      tgzBytes: Uint8Array,
      options?: HostPluginTarGzOptions,
    ): Promise<LocalPluginEntry> {
      const result =
        options === undefined
          ? await ipcRenderer.invoke(
              IPC_CHANNELS.pluginsInstallTarGz,
              manifest,
              tgzBytes,
            )
          : await ipcRenderer.invoke(
              IPC_CHANNELS.pluginsInstallTarGz,
              manifest,
              tgzBytes,
              options,
            );
      return requirePluginEntry(result);
    },

    async installLocalDir(dirPath: string): Promise<LocalPluginEntry> {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.pluginsInstallLocalDir,
        dirPath,
      );
      return requirePluginEntry(result);
    },

    async remove(id: string): Promise<boolean> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.pluginsRemove, id);
      if (typeof result !== 'boolean') {
        throw new TypeError('Invalid plugin removal result returned from host');
      }
      return result;
    },

    async readFile(id: string, relativePath: string): Promise<Uint8Array> {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.pluginsReadFile,
        id,
        relativePath,
      );
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      throw new TypeError('Invalid byte payload returned from host');
    },

    async loadState(): Promise<Record<string, unknown> | null> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.pluginsLoadState);
      if (result === null || result === undefined) return null;
      if (typeof result !== 'object' || Array.isArray(result)) {
        throw new TypeError('Invalid plugin state returned from host');
      }
      return result as Record<string, unknown>;
    },

    async saveState(state: Record<string, unknown>): Promise<void> {
      await invokeVoid(IPC_CHANNELS.pluginsSaveState, state);
    },

    watchLocal(
      pluginId: string,
      dirPath: string,
      onChange: (change: HostPluginLocalChange) => void,
    ): () => void {
      const subscription: LocalWatchSubscription = {
        pluginId,
        onChange,
        disposed: false,
        watchId: undefined,
      };
      localWatchSubscriptions.add(subscription);
      if (!localChangeListenerAttached) {
        ipcRenderer.on(IPC_CHANNELS.pluginsLocalChange, handleLocalChange);
        localChangeListenerAttached = true;
      }
      void ipcRenderer
        .invoke(IPC_CHANNELS.pluginsWatchLocal, pluginId, dirPath)
        .then((watchId) => {
          if (typeof watchId !== 'string' || watchId.length === 0) {
            throw new TypeError(
              'Invalid local plugin watch identifier returned from host',
            );
          }
          if (subscription.disposed) {
            void ipcRenderer
              .invoke(IPC_CHANNELS.pluginsUnwatchLocal, watchId)
              .catch(() => {});
            return;
          }
          subscription.watchId = watchId;
        })
        .catch(() => {
          // Ignore watch setup failures; callers can retry or remove the plugin.
        });
      return () => {
        if (subscription.disposed) return;
        subscription.disposed = true;
        localWatchSubscriptions.delete(subscription);
        if (
          localWatchSubscriptions.size === 0 &&
          localChangeListenerAttached
        ) {
          ipcRenderer.removeListener(
            IPC_CHANNELS.pluginsLocalChange,
            handleLocalChange,
          );
          localChangeListenerAttached = false;
        }
        if (subscription.watchId !== undefined) {
          void ipcRenderer
            .invoke(IPC_CHANNELS.pluginsUnwatchLocal, subscription.watchId)
            .catch(() => {});
        }
      };
    },
  };

  const hostFs: HostCapabilityFsBridge = {
    async readFile(filePath: string): Promise<Uint8Array> {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.hostFsRead,
        filePath,
      );
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      if (ArrayBuffer.isView(result)) {
        return new Uint8Array(
          result.buffer,
          result.byteOffset,
          result.byteLength,
        );
      }
      throw new TypeError('Invalid byte payload returned from host');
    },

    async writeFile(
      filePath: string,
      data: Uint8Array | string,
    ): Promise<void> {
      await invokeVoid(IPC_CHANNELS.hostFsWrite, filePath, data);
    },

    async stat(filePath: string): Promise<HostFsStatResult> {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.hostFsStat,
        filePath,
      );
      return normalizeHostFsStat(result);
    },

    async readdir(filePath: string): Promise<readonly HostFsDirEntry[]> {
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.hostFsReaddir,
        filePath,
      );
      return normalizeHostDirEntries(result);
    },

    async mkdir(
      filePath: string,
      options?: { readonly recursive?: boolean },
    ): Promise<void> {
      if (options === undefined) {
        await invokeVoid(IPC_CHANNELS.hostFsMkdir, filePath);
      } else {
        await invokeVoid(IPC_CHANNELS.hostFsMkdir, filePath, options);
      }
    },

    async rm(
      filePath: string,
      options?: { readonly recursive?: boolean; readonly force?: boolean },
    ): Promise<void> {
      if (options === undefined) {
        await invokeVoid(IPC_CHANNELS.hostFsRm, filePath);
      } else {
        await invokeVoid(IPC_CHANNELS.hostFsRm, filePath, options);
      }
    },
  };

  const hostProc: HostCapabilityProcBridge = {
    async exec(
      command: string,
      options?: HostProcExecOptions,
    ): Promise<HostProcExecResult> {
      const result =
        options === undefined
          ? await ipcRenderer.invoke(IPC_CHANNELS.hostProcExec, command)
          : await ipcRenderer.invoke(
              IPC_CHANNELS.hostProcExec,
              command,
              options,
            );
      if (typeof result !== 'object' || result === null || Array.isArray(result)) {
        throw new TypeError('Invalid process result returned from host');
      }
      const record = result as Record<string, unknown>;
      return {
        exitCode: typeof record.exitCode === 'number' ? record.exitCode : null,
        signal: typeof record.signal === 'string' ? record.signal : null,
        stdout: typeof record.stdout === 'string' ? record.stdout : '',
        stderr: typeof record.stderr === 'string' ? record.stderr : '',
      };
    },
  };

  const hostNet: HostCapabilityNetBridge = {
    async fetch(
      url: string,
      options?: HostNetFetchOptions,
    ): Promise<HostCapabilityNetResponse> {
      const request: HostNetFetchRequest =
        options === undefined ? { url } : { url, options };
      const result = await ipcRenderer.invoke(
        IPC_CHANNELS.hostNetFetch,
        request,
      );
      if (typeof result !== 'object' || result === null || Array.isArray(result)) {
        throw new TypeError('Invalid network response returned from host');
      }
      const record = result as Record<string, unknown>;
      const status = typeof record.status === 'number' ? record.status : 0;
      const statusText =
        typeof record.statusText === 'string' ? record.statusText : '';
      const headers = normalizeHostHeaders(record.headers);
      const bodyBase64 =
        typeof record.bodyBase64 === 'string' ? record.bodyBase64 : '';
      const body = decodeBase64(bodyBase64);
      const text = (): string => new TextDecoder().decode(body);
      return {
        status,
        statusText,
        headers,
        body,
        text,
        json: (): unknown => JSON.parse(text()) as unknown,
      };
    },
  };

  const host: HostCapabilitiesBridge = {
    fs: hostFs,
    proc: hostProc,
    net: hostNet,
  };

  const wal: DesktopWalBridge = {
    async append(docKey: string, record: unknown): Promise<void> {
      await invokeVoid(IPC_CHANNELS.WAL_APPEND, docKey, record);
    },

    async read(docKey: string): Promise<{
      readonly records: readonly unknown[];
      readonly skippedCorruptLines: number;
    }> {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.WAL_READ, docKey);
      if (typeof result !== 'object' || result === null || Array.isArray(result)) {
        return { records: [], skippedCorruptLines: 0 };
      }
      const record = result as Record<string, unknown>;
      const records = Array.isArray(record.records) ? record.records : [];
      const skipped =
        typeof record.skippedCorruptLines === 'number' &&
        Number.isFinite(record.skippedCorruptLines)
          ? record.skippedCorruptLines
          : 0;
      return { records, skippedCorruptLines: skipped };
    },

    async truncate(docKey: string): Promise<void> {
      await invokeVoid(IPC_CHANNELS.WAL_TRUNCATE, docKey);
    },
  };

  return {
    fs,
    shell,
    watcher,
    window: windowBridge,
    plugins,
    app,
    host,
    wal,
    platform: process.platform,
  };
}

function loadElectronPreloadRuntime(): ElectronPreloadRuntime {
  const electronRequire =
    typeof require === 'function' ? require : createRequire(import.meta.url);
  const loaded: unknown = electronRequire(ELECTRON_MODULE);
  if (typeof loaded !== 'object' || loaded === null) {
    throw new Error('Failed to load the Electron preload runtime');
  }
  return loaded as ElectronPreloadRuntime;
}

if (process.versions.electron !== undefined) {
  const electron = loadElectronPreloadRuntime();
  electron.contextBridge.exposeInMainWorld(
    'typetreeHost',
    createHostBridge(electron.ipcRenderer, electron.webUtils),
  );
}
