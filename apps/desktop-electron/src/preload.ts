import { createRequire } from 'node:module';
import { IPC_CHANNELS } from '@typetree/node-host';
import type {
  AtomicChunk,
  FileFingerprint,
  FileFingerprintEvent,
  HostPluginInstallOptions,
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
  HostPluginInstallOptions,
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

export interface HostPluginsBridge {
  list(): Promise<readonly LocalPluginEntry[]>;
  install(
    manifest: LocalPluginManifest,
    files:
      | Readonly<Record<string, string | Uint8Array>>
      | ReadonlyMap<string, string | Uint8Array>,
    options?: HostPluginInstallOptions,
  ): Promise<LocalPluginEntry>;
  remove(id: string): Promise<boolean>;
  readFile(id: string, relativePath: string): Promise<Uint8Array>;
}

export interface TypeTreeHostBridge {
  readonly fs: HostFsBridge;
  readonly shell: HostShellBridge;
  readonly watcher: HostWatcherBridge;
  readonly window: HostWindowBridge;
  readonly plugins?: HostPluginsBridge;
  readonly app: HostAppBridge;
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

export function createHostBridge(
  ipcRenderer: ElectronIpcRenderer,
  webUtils?: ElectronWebUtils,
): TypeTreeHostBridge {
  const watchListeners = new Map<string, (event: FileFingerprintEvent) => void>();
  let changeListenerAttached = false;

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
      if (typeof result !== 'object' || result === null) {
        throw new TypeError('Invalid plugin entry returned from host');
      }
      return result as LocalPluginEntry;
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
  };

  return {
    fs,
    shell,
    watcher,
    window: windowBridge,
    plugins,
    app,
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
