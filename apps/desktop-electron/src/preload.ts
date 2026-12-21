import { createRequire } from 'node:module';
import type {
  AtomicChunk,
  FileFingerprint,
  FileFingerprintEvent,
  LocalPluginEntry,
  LocalPluginManifest,
  WatchFileOptions,
  WriteAtomicOptions,
  WriteAtomicResult,
} from '@typetree/node-host';

const ELECTRON_MODULE = 'electron';

const FS_READ_BYTES_CHANNEL = 'typetree:fs:readBytes';
const FS_WRITE_ATOMIC_CHANNEL = 'typetree:fs:writeAtomic';
const FS_STAT_FINGERPRINT_CHANNEL = 'typetree:fs:statFingerprint';
const FS_OPEN_DIALOG_CHANNEL = 'typetree:fs:openDialog';
const FS_SAVE_DIALOG_CHANNEL = 'typetree:fs:saveDialog';
const SHELL_OPEN_EXTERNAL_CHANNEL = 'typetree:shell:openExternal';
const SHELL_SHOW_ITEM_IN_FOLDER_CHANNEL = 'typetree:shell:showItemInFolder';
const WATCHER_WATCH_CHANNEL = 'typetree:watcher:watch';
const WATCHER_UNWATCH_CHANNEL = 'typetree:watcher:unwatch';
const WATCHER_CHANGE_CHANNEL = 'typetree:watcher:change';
const WINDOW_MINIMIZE_CHANNEL = 'typetree:window:minimize';
const WINDOW_TOGGLE_MAXIMIZE_CHANNEL = 'typetree:window:toggleMaximize';
const WINDOW_CLOSE_CHANNEL = 'typetree:window:close';
const WINDOW_GET_STATE_CHANNEL = 'typetree:window:getState';
const WINDOW_STATE_CHANGE_CHANNEL = 'typetree:window:stateChange';
const WINDOW_SET_TITLE_CHANNEL = 'typetree:window:setTitle';
const WINDOW_SET_DOCUMENT_EDITED_CHANNEL = 'typetree:window:setDocumentEdited';
const WINDOW_REQUEST_CLOSE_CHANNEL = 'typetree:window:requestClose';
const WINDOW_CONFIRM_CLOSE_CHANNEL = 'typetree:window:confirmClose';
const APP_RENDERER_READY_CHANNEL = 'typetree:app:rendererReady';
const APP_OPEN_FILES_CHANNEL = 'typetree:app:openFiles';
const APP_MENU_COMMAND_CHANNEL = 'typetree:app:menuCommand';
const PLUGINS_LIST_CHANNEL = 'typetree:plugins:list';
const PLUGINS_INSTALL_CHANNEL = 'typetree:plugins:install';
const PLUGINS_REMOVE_CHANNEL = 'typetree:plugins:remove';
const PLUGINS_READ_FILE_CHANNEL = 'typetree:plugins:readFile';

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

export interface DialogFilter {
  readonly name: string;
  readonly extensions: readonly string[];
}

export interface OpenDialogOptions {
  readonly title?: string;
  readonly defaultPath?: string;
  readonly buttonLabel?: string;
  readonly filters?: readonly DialogFilter[];
  readonly properties?: readonly string[];
  readonly message?: string;
  readonly securityScopedBookmarks?: boolean;
}

export interface SaveDialogOptions {
  readonly title?: string;
  readonly defaultPath?: string;
  readonly buttonLabel?: string;
  readonly filters?: readonly DialogFilter[];
  readonly message?: string;
  readonly nameFieldLabel?: string;
  readonly showsTagField?: boolean;
  readonly properties?: readonly string[];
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

export interface HostWindowState {
  readonly isMaximized: boolean;
  readonly isFocused: boolean;
  readonly isFullScreen: boolean;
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

export interface HostPluginInstallOptions {
  readonly installSource?: Record<string, unknown>;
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
      const result = await ipcRenderer.invoke(FS_READ_BYTES_CHANNEL, filePath);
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
        FS_WRITE_ATOMIC_CHANNEL,
        filePath,
        serializedChunks,
        options,
      );
      return result as WriteAtomicResult;
    },

    async statFingerprint(filePath: string): Promise<FileFingerprint> {
      const result = await ipcRenderer.invoke(FS_STAT_FINGERPRINT_CHANNEL, filePath);
      return result as FileFingerprint;
    },

    async openDialog(options?: OpenDialogOptions): Promise<string[]> {
      const result = await ipcRenderer.invoke(FS_OPEN_DIALOG_CHANNEL, options);
      if (!Array.isArray(result)) {
        throw new TypeError('Invalid open dialog result returned from host');
      }
      return result.filter((entry): entry is string => typeof entry === 'string');
    },

    async saveDialog(options?: SaveDialogOptions): Promise<string | null> {
      const result = await ipcRenderer.invoke(FS_SAVE_DIALOG_CHANNEL, options);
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
      await invokeVoid(SHELL_OPEN_EXTERNAL_CHANNEL, url);
    },

    async showItemInFolder(filePath: string): Promise<void> {
      await invokeVoid(SHELL_SHOW_ITEM_IN_FOLDER_CHANNEL, filePath);
    },
  };

  const watcher: HostWatcherBridge = {
    async watch(
      filePath: string,
      onChange: (event: FileFingerprintEvent) => void,
      options?: WatchFileOptions,
    ): Promise<UnwatchFile> {
      const watchId = await ipcRenderer.invoke(
        WATCHER_WATCH_CHANNEL,
        filePath,
        options,
      );
      if (typeof watchId !== 'string' || watchId.length === 0) {
        throw new TypeError('Invalid watch identifier returned from host');
      }

      watchListeners.set(watchId, onChange);
      if (!changeListenerAttached) {
        ipcRenderer.on(WATCHER_CHANGE_CHANNEL, handleWatcherChange);
        changeListenerAttached = true;
      }

      let unwatched = false;
      return async (): Promise<void> => {
        if (unwatched) return;
        unwatched = true;

        watchListeners.delete(watchId);
        if (watchListeners.size === 0 && changeListenerAttached) {
          ipcRenderer.removeListener(WATCHER_CHANGE_CHANNEL, handleWatcherChange);
          changeListenerAttached = false;
        }

        await ipcRenderer.invoke(WATCHER_UNWATCH_CHANNEL, watchId);
      };
    },
  };

  const windowBridge: HostWindowBridge = {
    minimize(): Promise<void> {
      return invokeVoid(WINDOW_MINIMIZE_CHANNEL);
    },

    toggleMaximize(): Promise<void> {
      return invokeVoid(WINDOW_TOGGLE_MAXIMIZE_CHANNEL);
    },

    close(): Promise<void> {
      return invokeVoid(WINDOW_CLOSE_CHANNEL);
    },

    async getState(): Promise<HostWindowState> {
      const result = await ipcRenderer.invoke(WINDOW_GET_STATE_CHANNEL);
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
      ipcRenderer.on(WINDOW_STATE_CHANGE_CHANNEL, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(WINDOW_STATE_CHANGE_CHANNEL, handler);
      };
    },

    setTitle(title: string): Promise<void> {
      return invokeVoid(WINDOW_SET_TITLE_CHANNEL, title);
    },

    setDocumentEdited(edited: boolean): Promise<void> {
      return invokeVoid(WINDOW_SET_DOCUMENT_EDITED_CHANNEL, edited);
    },

    onRequestClose(callback: () => void): () => void {
      const handler = (): void => {
        callback();
      };
      ipcRenderer.on(WINDOW_REQUEST_CLOSE_CHANNEL, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(WINDOW_REQUEST_CLOSE_CHANNEL, handler);
      };
    },

    confirmClose(allow: boolean): Promise<void> {
      return invokeVoid(WINDOW_CONFIRM_CLOSE_CHANNEL, allow);
    },
  };

  const app: HostAppBridge = {
    signalReady(): Promise<void> {
      return invokeVoid(APP_RENDERER_READY_CHANNEL);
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
      ipcRenderer.on(APP_OPEN_FILES_CHANNEL, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(APP_OPEN_FILES_CHANNEL, handler);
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
      ipcRenderer.on(APP_MENU_COMMAND_CHANNEL, handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        ipcRenderer.removeListener(APP_MENU_COMMAND_CHANNEL, handler);
      };
    },
  };

  const plugins: HostPluginsBridge = {
    async list(): Promise<readonly LocalPluginEntry[]> {
      const result = await ipcRenderer.invoke(PLUGINS_LIST_CHANNEL);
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
              PLUGINS_INSTALL_CHANNEL,
              manifest,
              files,
            )
          : await ipcRenderer.invoke(
              PLUGINS_INSTALL_CHANNEL,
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
      const result = await ipcRenderer.invoke(PLUGINS_REMOVE_CHANNEL, id);
      if (typeof result !== 'boolean') {
        throw new TypeError('Invalid plugin removal result returned from host');
      }
      return result;
    },

    async readFile(id: string, relativePath: string): Promise<Uint8Array> {
      const result = await ipcRenderer.invoke(
        PLUGINS_READ_FILE_CHANNEL,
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
