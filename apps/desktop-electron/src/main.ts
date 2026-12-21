import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLocalPluginStore,
  readFileBytes,
  statFileFingerprint,
  watchFileFingerprint,
  writeFileAtomic,
} from '@typetree/node-host';
import type {
  AtomicChunk,
  FileFingerprintEvent,
  LocalPluginManifest,
  LocalPluginStore,
  WatchFileOptions,
  WriteAtomicOptions,
} from '@typetree/node-host';

const ELECTRON_MODULE = 'electron';

export const TYPETREE_APP_SCHEME = 'typetree-app' as const;
export const TYPETREE_APP_ORIGIN = 'typetree-app://app' as const;
export const TYPETREE_PLUGIN_SCHEME = 'typetree-plugin' as const;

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
  pluginsList: 'typetree:plugins:list',
  pluginsInstall: 'typetree:plugins:install',
  pluginsRemove: 'typetree:plugins:remove',
  pluginsReadFile: 'typetree:plugins:readFile',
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
  setWindowOpenHandler?(
    handler: (details: { readonly url: string }) => { readonly action: 'allow' | 'deny' },
  ): void;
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

export interface ElectronProtocolRequest {
  readonly url: string;
}

export interface ElectronPrivilegedScheme {
  readonly scheme: string;
  readonly privileges: Readonly<Record<string, boolean>>;
}

export interface ElectronProtocol {
  registerSchemesAsPrivileged?(schemes: readonly ElectronPrivilegedScheme[]): void;
  handle(
    scheme: string,
    handler: (request: ElectronProtocolRequest) => Response | Promise<Response>,
  ): void;
  unhandle?(scheme: string): void;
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
  readonly icon?: string;
  readonly autoHideMenuBar?: boolean;
  readonly webPreferences: ElectronWebPreferences;
}

export interface ElectronBrowserWindow {
  readonly webContents?: ElectronWebContents;
  loadURL(url: string): Promise<void>;
  loadFile(filePath: string): Promise<void>;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  isMaximized(): boolean;
  close(): void;
  setTitle(title: string): void;
  setDocumentEdited(edited: boolean): void;
  setMenuBarVisibility?(visible: boolean): void;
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
  getPath?(name: string): string;
  setName?(name: string): void;
}

export interface ElectronMainRuntime {
  readonly app: ElectronApp;
  readonly BrowserWindow: ElectronBrowserWindowConstructor;
  readonly ipcMain: ElectronIpcMain;
  readonly dialog: ElectronDialog;
  readonly shell: ElectronShell;
  readonly protocol?: ElectronProtocol;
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

function parsePluginManifest(value: unknown): LocalPluginManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('plugin manifest must be an object');
  }
  const record = value as Record<string, unknown>;
  const id = requireNonEmptyString(record.id, 'manifest.id');
  const name = requireNonEmptyString(record.name, 'manifest.name');
  const version = requireNonEmptyString(record.version, 'manifest.version');
  const entry = requireNonEmptyString(record.entry, 'manifest.entry');
  if (
    record.description !== undefined &&
    typeof record.description !== 'string'
  ) {
    throw new TypeError('manifest.description must be a string');
  }
  const manifest: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(record)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    manifest[key] = entryValue;
  }
  manifest.id = id;
  manifest.name = name;
  manifest.version = version;
  manifest.entry = entry;
  return manifest as unknown as LocalPluginManifest;
}

function parsePluginFiles(
  value: unknown,
): ReadonlyMap<string, string | Uint8Array> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    throw new TypeError('plugin files must be a record or Map');
  }
  const rawEntries: Array<readonly [unknown, unknown]> = [];
  if (value instanceof Map) {
    const iterator = value.entries() as IterableIterator<[unknown, unknown]>;
    for (const entry of iterator) {
      rawEntries.push(entry);
    }
  } else {
    for (const [key, content] of Object.entries(
      value as Record<string, unknown>,
    )) {
      rawEntries.push([key, content]);
    }
  }
  const files = new Map<string, string | Uint8Array>();
  for (const [key, content] of rawEntries) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new TypeError('plugin file paths must be non-empty strings');
    }
    if (typeof content === 'string') {
      files.set(key, content);
    } else if (content instanceof Uint8Array) {
      files.set(key, content);
    } else if (content instanceof ArrayBuffer) {
      files.set(key, new Uint8Array(content));
    } else {
      throw new TypeError(
        `plugin file ${JSON.stringify(key)} must be a string or Uint8Array`,
      );
    }
  }
  return files;
}

function getProtocolErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function parsePluginProtocolUrl(
  url: string,
): { readonly pluginId: string; readonly relPath: string } | null {
  const prefix = `${TYPETREE_PLUGIN_SCHEME}://`;
  if (url.slice(0, prefix.length).toLowerCase() !== prefix) return null;
  let rest = url.slice(prefix.length);
  let cutIndex = -1;
  for (const marker of ['?', '#']) {
    const index = rest.indexOf(marker);
    if (index !== -1 && (cutIndex === -1 || index < cutIndex)) {
      cutIndex = index;
    }
  }
  if (cutIndex !== -1) rest = rest.slice(0, cutIndex);

  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return null;
  }
  if (decoded.length === 0 || decoded.startsWith('/')) return null;

  const segments = decoded.split('/');
  let pluginId: string;
  let relPath: string;
  if (segments[0]?.startsWith('@') === true) {
    if (segments.length < 3) return null;
    pluginId = `${segments[0]}/${segments[1]}`;
    relPath = segments.slice(2).join('/');
  } else {
    if (segments.length < 2) return null;
    pluginId = segments[0] ?? '';
    relPath = segments.slice(1).join('/');
  }
  if (pluginId.length === 0 || relPath.length === 0) return null;
  return { pluginId, relPath };
}

function pluginContentType(relativePath: string): string {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  return 'application/javascript; charset=utf-8';
}

function protocolErrorResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function appAssetContentType(relativePath: string): string {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.html')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'application/javascript; charset=utf-8';
  }
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.woff2')) return 'font/woff2';
  if (lower.endsWith('.woff')) return 'font/woff';
  if (lower.endsWith('.ttf')) return 'font/ttf';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.ico')) return 'image/x-icon';
  if (lower.endsWith('.wasm')) return 'application/wasm';
  return 'application/octet-stream';
}

export function resolveWebDistDirectory(): string {
  const packagedWeb = join(MODULE_DIRECTORY, 'web');
  if (existsSync(join(packagedWeb, 'index.html'))) {
    return packagedWeb;
  }
  return join(MODULE_DIRECTORY, '../../web/dist');
}

export function resolvePreloadPath(): string {
  const bundledCjs = join(MODULE_DIRECTORY, 'preload.cjs');
  if (existsSync(bundledCjs)) {
    return bundledCjs;
  }
  return join(MODULE_DIRECTORY, 'preload.js');
}

export function registerAppProtocol(
  protocol: ElectronProtocol,
  webDistDir: string,
): Disposer {
  const rootDir = resolve(webDistDir);
  protocol.handle(TYPETREE_APP_SCHEME, async (request) => {
    let pathname = '/index.html';
    try {
      const parsed = new URL(request.url);
      pathname = decodeURIComponent(parsed.pathname || '/index.html');
    } catch {
      return protocolErrorResponse(400, 'Bad Request');
    }
    if (pathname === '/' || pathname.length === 0) {
      pathname = '/index.html';
    }
    const relPath = pathname.replace(/^\/+/, '');
    const targetPath = resolve(rootDir, relPath);
    const relFromRoot = relative(rootDir, targetPath);
    if (
      relFromRoot.startsWith('..') ||
      relFromRoot === '' ||
      relFromRoot.includes('\0')
    ) {
      return protocolErrorResponse(403, 'Forbidden');
    }
    try {
      const bytes = await readFile(targetPath);
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': appAssetContentType(relPath),
          'cache-control': 'no-cache',
        },
      });
    } catch (error) {
      const code = getProtocolErrorCode(error);
      if (code === 'ENOENT' || code === 'EISDIR') {
        return protocolErrorResponse(404, 'Not Found');
      }
      return protocolErrorResponse(500, 'Internal Server Error');
    }
  });

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    protocol.unhandle?.(TYPETREE_APP_SCHEME);
  };
}

export function registerPluginProtocol(
  protocol: ElectronProtocol,
  store: LocalPluginStore,
): Disposer {
  protocol.handle(TYPETREE_PLUGIN_SCHEME, async (request) => {
    const parsed = parsePluginProtocolUrl(request.url);
    if (parsed === null) {
      return protocolErrorResponse(403, 'Forbidden');
    }
    try {
      const bytes = await store.readPluginFile(parsed.pluginId, parsed.relPath);
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': pluginContentType(parsed.relPath),
          'cache-control': 'no-store',
        },
      });
    } catch (error) {
      const code = getProtocolErrorCode(error);
      if (code === 'ENOENT') {
        return protocolErrorResponse(404, 'Not Found');
      }
      if (code === 'EINVAL' || code === 'ERR_INVALID_ARG_TYPE') {
        return protocolErrorResponse(403, 'Forbidden');
      }
      return protocolErrorResponse(500, 'Internal Server Error');
    }
  });

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    protocol.unhandle?.(TYPETREE_PLUGIN_SCHEME);
  };
}

export function registerHostIpcHandlers(
  electron: ElectronMainRuntime,
  options?: { readonly pluginStore?: LocalPluginStore },
): Disposer {
  const { BrowserWindow, dialog, ipcMain, shell } = electron;
  const pluginStore =
    options?.pluginStore ??
    createLocalPluginStore(
      electron.app.getPath?.('userData') ?? join(homedir(), '.typetree'),
    );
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

  registerHandler(IPC_CHANNELS.pluginsList, () => pluginStore.list());

  registerHandler(IPC_CHANNELS.pluginsInstall, (_event, ...args) => {
    const manifest = parsePluginManifest(args[0]);
    const files = parsePluginFiles(args[1]);
    return pluginStore.installFiles(manifest, files);
  });

  registerHandler(IPC_CHANNELS.pluginsRemove, (_event, ...args) => {
    const id = requireNonEmptyString(args[0], 'id');
    return pluginStore.remove(id);
  });

  registerHandler(IPC_CHANNELS.pluginsReadFile, (_event, ...args) => {
    const id = requireNonEmptyString(args[0], 'id');
    const relativePath = requireNonEmptyString(args[1], 'relativePath');
    return pluginStore.readPluginFile(id, relativePath);
  });

  const disposeProtocol =
    electron.protocol !== undefined
      ? registerPluginProtocol(electron.protocol, pluginStore)
      : undefined;

  return () => {
    if (disposed) return;
    disposed = true;

    disposeProtocol?.();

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
  options?: { readonly useAppProtocol?: boolean },
): Promise<ElectronBrowserWindow> {
  const iconPath = join(MODULE_DIRECTORY, 'icon.png');
  const window = new electron.BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#141519',
    autoHideMenuBar: true,
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: createElectronWebPreferences(resolvePreloadPath()),
  });

  window.setMenuBarVisibility?.(false);
  window.webContents?.setWindowOpenHandler?.(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        void electron.shell.openExternal(url);
      }
    } catch {
      // Ignore malformed external URLs.
    }
    return { action: 'deny' };
  });

  if (devUrl !== undefined && devUrl.length > 0) {
    await window.loadURL(devUrl);
  } else if (options?.useAppProtocol === true) {
    await window.loadURL(`${TYPETREE_APP_ORIGIN}/index.html`);
  } else {
    await window.loadFile(join(resolveWebDistDirectory(), 'index.html'));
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
  try {
    const req = createRequire(import.meta.url);
    return resolveElectronRuntime(req(ELECTRON_MODULE));
  } catch {
    const imported: unknown = await import(ELECTRON_MODULE);
    return resolveElectronRuntime(imported);
  }
}

export async function bootDesktopApp(): Promise<void> {
  let electron: ElectronMainRuntime;
  try {
    const req = createRequire(import.meta.url);
    electron = resolveElectronRuntime(req(ELECTRON_MODULE));
  } catch {
    electron = await loadElectronRuntime();
  }

  electron.app.setName?.('TypeTree');
  electron.protocol?.registerSchemesAsPrivileged?.([
    {
      scheme: TYPETREE_APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
    {
      scheme: TYPETREE_PLUGIN_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);

  await electron.app.whenReady();

  const devUrl = process.env.TYPETREE_DEV_URL;
  const disposeAppProtocol =
    devUrl === undefined && electron.protocol !== undefined
      ? registerAppProtocol(electron.protocol, resolveWebDistDirectory())
      : undefined;
  const useAppProtocol = disposeAppProtocol !== undefined;
  const disposeIpc = registerHostIpcHandlers(electron);
  await createMainWindow(electron, devUrl, { useAppProtocol });

  electron.app.on('activate', () => {
    if (electron.BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow(electron, devUrl, { useAppProtocol });
    }
  });

  electron.app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      electron.app.quit();
    }
  });

  electron.app.on('before-quit', () => {
    disposeIpc();
    disposeAppProtocol?.();
  });
}

if (process.versions.electron !== undefined) {
  void bootDesktopApp();
}
