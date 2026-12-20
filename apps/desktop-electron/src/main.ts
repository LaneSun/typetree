import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readFileBytes,
  statFileFingerprint,
  watchFileFingerprint,
  writeFileAtomic,
} from '@typetree/node-host';
import type {
  AtomicChunk,
  FileFingerprintEvent,
  WatchFileOptions,
  WriteAtomicOptions,
} from '@typetree/node-host';

const ELECTRON_MODULE = 'electron';

export const IPC_CHANNELS = {
  fsReadBytes: 'typetree:fs:readBytes',
  fsWriteAtomic: 'typetree:fs:writeAtomic',
  fsStatFingerprint: 'typetree:fs:statFingerprint',
  fsOpenDialog: 'typetree:fs:openDialog',
  fsSaveDialog: 'typetree:fs:saveDialog',
  shellOpenExternal: 'typetree:shell:openExternal',
  shellShowItemInFolder: 'typetree:shell:showItemInFolder',
  watcherWatch: 'typetree:watcher:watch',
  watcherUnwatch: 'typetree:watcher:unwatch',
  watcherChange: 'typetree:watcher:change',
  windowMinimize: 'typetree:window:minimize',
  windowToggleMaximize: 'typetree:window:toggleMaximize',
  windowClose: 'typetree:window:close',
  windowSetTitle: 'typetree:window:setTitle',
  windowSetDocumentEdited: 'typetree:window:setDocumentEdited',
} as const;

export interface ElectronWebPreferences {
  readonly preload: string;
  readonly contextIsolation: boolean;
  readonly nodeIntegration: boolean;
  readonly sandbox: boolean;
  readonly spellcheck: boolean;
}

export interface ElectronWebContents {
  readonly id: number;
  send(channel: string, ...args: unknown[]): void;
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): this;
}

export interface ElectronIpcMainInvokeEvent {
  readonly sender: ElectronWebContents;
}

export type ElectronIpcMainHandler = (
  event: ElectronIpcMainInvokeEvent,
  ...args: unknown[]
) => unknown;

export interface ElectronIpcMain {
  handle(channel: string, listener: ElectronIpcMainHandler): void;
  removeHandler(channel: string): void;
}

export interface ElectronFileFilter {
  readonly name: string;
  readonly extensions: readonly string[];
}

export interface ElectronOpenDialogOptions {
  readonly title?: string;
  readonly defaultPath?: string;
  readonly buttonLabel?: string;
  readonly filters?: readonly ElectronFileFilter[];
  readonly properties?: readonly string[];
  readonly message?: string;
  readonly securityScopedBookmarks?: boolean;
}

export interface ElectronOpenDialogResult {
  readonly canceled: boolean;
  readonly filePaths: string[];
}

export interface ElectronSaveDialogOptions {
  readonly title?: string;
  readonly defaultPath?: string;
  readonly buttonLabel?: string;
  readonly filters?: readonly ElectronFileFilter[];
  readonly message?: string;
  readonly nameFieldLabel?: string;
  readonly showsTagField?: boolean;
  readonly properties?: readonly string[];
}

export interface ElectronSaveDialogResult {
  readonly canceled: boolean;
  readonly filePath?: string;
}

export interface ElectronDialog {
  showOpenDialog(options: ElectronOpenDialogOptions): Promise<ElectronOpenDialogResult>;
  showSaveDialog(options: ElectronSaveDialogOptions): Promise<ElectronSaveDialogResult>;
}

export interface ElectronShell {
  openExternal(url: string): Promise<void>;
  showItemInFolder(fullPath: string): void;
}

export interface ElectronBrowserWindowOptions {
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly backgroundColor: string;
  readonly webPreferences: ElectronWebPreferences;
}

export interface ElectronBrowserWindow {
  loadURL(url: string): Promise<void>;
  loadFile(filePath: string): Promise<void>;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  isMaximized(): boolean;
  close(): void;
  setTitle(title: string): void;
  setDocumentEdited(edited: boolean): void;
}

export interface ElectronBrowserWindowConstructor {
  new (options: ElectronBrowserWindowOptions): ElectronBrowserWindow;
  fromWebContents(webContents: ElectronWebContents): ElectronBrowserWindow | null;
  getAllWindows(): ElectronBrowserWindow[];
}

export interface ElectronApp {
  whenReady(): Promise<void>;
  on(
    event: 'activate' | 'window-all-closed' | 'before-quit',
    listener: (...args: unknown[]) => void,
  ): this;
  quit(): void;
}

export interface ElectronMainRuntime {
  readonly app: ElectronApp;
  readonly BrowserWindow: ElectronBrowserWindowConstructor;
  readonly ipcMain: ElectronIpcMain;
  readonly dialog: ElectronDialog;
  readonly shell: ElectronShell;
}

type WatcherDisposer = ReturnType<typeof watchFileFingerprint>;

interface WatcherEntry {
  readonly sender: ElectronWebContents;
  readonly dispose: WatcherDisposer;
}

type Disposer = () => void;

const MODULE_DIRECTORY = dirname(fileURLToPath(import.meta.url));

export function createElectronWebPreferences(preloadPath: string): ElectronWebPreferences {
  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    spellcheck: false,
  } as const;
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`${label} must be a boolean`);
  }
  return value;
}

function parseWriteOptions(value: unknown): WriteAtomicOptions | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('write options must be an object');
  }
  return value as WriteAtomicOptions;
}

function requireWriteChunks(
  value: unknown,
): AtomicChunk | Iterable<AtomicChunk> | AsyncIterable<AtomicChunk> {
  if (value === undefined || value === null) {
    throw new TypeError('chunks must be provided');
  }
  if (typeof value !== 'string' && typeof value !== 'object') {
    throw new TypeError('chunks must be a chunk, a string, or an iterable of chunks');
  }
  return value as AtomicChunk | Iterable<AtomicChunk> | AsyncIterable<AtomicChunk>;
}

function parseWatchOptions(value: unknown): WatchFileOptions | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('watch options must be an object');
  }
  return value as WatchFileOptions;
}

function parseOpenDialogOptions(value: unknown): ElectronOpenDialogOptions {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('open dialog options must be an object');
  }
  return value as ElectronOpenDialogOptions;
}

function parseSaveDialogOptions(value: unknown): ElectronSaveDialogOptions {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('save dialog options must be an object');
  }
  return value as ElectronSaveDialogOptions;
}

export function registerHostIpcHandlers(electron: ElectronMainRuntime): Disposer {
  const { BrowserWindow, dialog, ipcMain, shell } = electron;
  const watchers = new Map<string, WatcherEntry>();
  const watchedSenders = new WeakSet<ElectronWebContents>();
  const registeredChannels = new Set<string>();
  let disposed = false;

  const registerHandler = (channel: string, handler: ElectronIpcMainHandler): void => {
    registeredChannels.add(channel);
    ipcMain.handle(channel, handler);
  };

  const disposeWatcher = (entry: WatcherEntry): void => {
    try {
      entry.dispose();
    } catch {
      // Ignore watcher disposal errors while tearing down IPC state.
    }
  };

  const removeWatchersForSender = (sender: ElectronWebContents): void => {
    for (const [watchId, entry] of watchers) {
      if (entry.sender === sender) {
        watchers.delete(watchId);
        disposeWatcher(entry);
      }
    }
  };

  const attachSenderCleanup = (sender: ElectronWebContents): void => {
    if (watchedSenders.has(sender)) return;
    watchedSenders.add(sender);
    sender.once('destroyed', () => {
      removeWatchersForSender(sender);
    });
  };

  registerHandler(
    IPC_CHANNELS.fsReadBytes,
    (_event, ...args) => {
      const filePath = requireNonEmptyString(args[0], 'filePath');
      return readFileBytes(filePath);
    },
  );

  registerHandler(
    IPC_CHANNELS.fsWriteAtomic,
    (_event, ...args) => {
      const filePath = requireNonEmptyString(args[0], 'filePath');
      const chunks = requireWriteChunks(args[1]);
      const options = parseWriteOptions(args[2]);
      return writeFileAtomic(filePath, chunks, options);
    },
  );

  registerHandler(
    IPC_CHANNELS.fsStatFingerprint,
    (_event, ...args) => {
      const filePath = requireNonEmptyString(args[0], 'filePath');
      return statFileFingerprint(filePath);
    },
  );

  registerHandler(
    IPC_CHANNELS.fsOpenDialog,
    async (_event, ...args) => {
      const options = parseOpenDialogOptions(args[0]);
      const result = await dialog.showOpenDialog(options);
      return result.canceled ? [] : result.filePaths;
    },
  );

  registerHandler(
    IPC_CHANNELS.fsSaveDialog,
    async (_event, ...args) => {
      const options = parseSaveDialogOptions(args[0]);
      const result = await dialog.showSaveDialog(options);
      return result.canceled ? null : result.filePath ?? null;
    },
  );

  registerHandler(
    IPC_CHANNELS.shellOpenExternal,
    async (_event, ...args) => {
      const url = requireNonEmptyString(args[0], 'url');
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`Unsupported external protocol: ${parsed.protocol}`);
      }
      await shell.openExternal(url);
    },
  );

  registerHandler(
    IPC_CHANNELS.shellShowItemInFolder,
    (_event, ...args) => {
      const filePath = requireNonEmptyString(args[0], 'filePath');
      shell.showItemInFolder(filePath);
    },
  );

  registerHandler(
    IPC_CHANNELS.watcherWatch,
    (event, ...args) => {
      const filePath = requireNonEmptyString(args[0], 'filePath');
      const options = parseWatchOptions(args[1]);
      const watchId = randomUUID();
      const sender = event.sender;

      attachSenderCleanup(sender);

      const dispose = watchFileFingerprint(
        filePath,
        (changeEvent: FileFingerprintEvent) => {
          if (!sender.isDestroyed()) {
            sender.send(IPC_CHANNELS.watcherChange, { watchId, event: changeEvent });
          }
        },
        options,
      );

      watchers.set(watchId, { sender, dispose });
      return watchId;
    },
  );

  registerHandler(
    IPC_CHANNELS.watcherUnwatch,
    (_event, ...args) => {
      const watchId = requireNonEmptyString(args[0], 'watchId');
      const entry = watchers.get(watchId);
      if (entry === undefined) return;
      watchers.delete(watchId);
      disposeWatcher(entry);
    },
  );

  const resolveWindow = (event: ElectronIpcMainInvokeEvent): ElectronBrowserWindow | null =>
    BrowserWindow.fromWebContents(event.sender);

  registerHandler(
    IPC_CHANNELS.windowMinimize,
    (event) => {
      resolveWindow(event)?.minimize();
    },
  );

  registerHandler(
    IPC_CHANNELS.windowToggleMaximize,
    (event) => {
      const window = resolveWindow(event);
      if (window === null) return;
      if (typeof window.isMaximized === 'function' && window.isMaximized()) {
        window.unmaximize();
      } else {
        window.maximize();
      }
    },
  );

  registerHandler(
    IPC_CHANNELS.windowClose,
    (event) => {
      resolveWindow(event)?.close();
    },
  );

  registerHandler(
    IPC_CHANNELS.windowSetTitle,
    (event, ...args) => {
      const title = requireString(args[0], 'title');
      resolveWindow(event)?.setTitle(title);
    },
  );

  registerHandler(
    IPC_CHANNELS.windowSetDocumentEdited,
    (event, ...args) => {
      const edited = requireBoolean(args[0], 'edited');
      resolveWindow(event)?.setDocumentEdited(edited);
    },
  );

  return () => {
    if (disposed) return;
    disposed = true;

    for (const channel of registeredChannels) {
      ipcMain.removeHandler(channel);
    }
    registeredChannels.clear();

    const activeWatchers = [...watchers.values()];
    watchers.clear();
    for (const entry of activeWatchers) {
      disposeWatcher(entry);
    }
  };
}

export async function createMainWindow(
  electron: ElectronMainRuntime,
  devUrl?: string,
): Promise<ElectronBrowserWindow> {
  const window = new electron.BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#141519',
    webPreferences: createElectronWebPreferences(join(MODULE_DIRECTORY, 'preload.js')),
  });

  if (devUrl !== undefined && devUrl.length > 0) {
    await window.loadURL(devUrl);
  } else {
    await window.loadFile(join(MODULE_DIRECTORY, '../../web/dist/index.html'));
  }

  return window;
}

function resolveElectronRuntime(imported: unknown): ElectronMainRuntime {
  if (typeof imported === 'object' && imported !== null) {
    const namespace = imported as { readonly default?: unknown };
    const runtime = namespace.default ?? imported;
    if (typeof runtime === 'object' && runtime !== null) {
      return runtime as ElectronMainRuntime;
    }
  }
  throw new Error('Failed to load the Electron runtime');
}

async function loadElectronRuntime(): Promise<ElectronMainRuntime> {
  const imported: unknown = await import(ELECTRON_MODULE);
  return resolveElectronRuntime(imported);
}

export async function bootDesktopApp(): Promise<void> {
  const electron = await loadElectronRuntime();
  await electron.app.whenReady();

  const devUrl = process.env.TYPETREE_DEV_URL;
  const disposeIpc = registerHostIpcHandlers(electron);
  await createMainWindow(electron, devUrl);

  electron.app.on('activate', () => {
    if (electron.BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow(electron, devUrl);
    }
  });

  electron.app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      electron.app.quit();
    }
  });

  electron.app.on('before-quit', () => {
    disposeIpc();
  });
}

if (process.versions.electron !== undefined) {
  void bootDesktopApp();
}
