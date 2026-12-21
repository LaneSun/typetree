import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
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
  windowGetState: 'typetree:window:getState',
  windowStateChange: 'typetree:window:stateChange',
  windowSetTitle: 'typetree:window:setTitle',
  windowSetDocumentEdited: 'typetree:window:setDocumentEdited',
  windowRequestClose: 'typetree:window:requestClose',
  windowConfirmClose: 'typetree:window:confirmClose',
  appRendererReady: 'typetree:app:rendererReady',
  appOpenFiles: 'typetree:app:openFiles',
  appMenuCommand: 'typetree:app:menuCommand',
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
  once(event: string, listener: (...args: unknown[]) => void): this;
  on?(event: string, listener: (...args: unknown[]) => void): this;
  removeListener?(event: string, listener: (...args: unknown[]) => void): this;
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
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly backgroundColor: string;
  readonly icon?: string;
  readonly frame?: boolean;
  readonly autoHideMenuBar?: boolean;
  readonly webPreferences: ElectronWebPreferences;
}

export interface ElectronWindowChromeState {
  readonly isMaximized: boolean;
  readonly isFocused: boolean;
  readonly isFullScreen: boolean;
}

export interface ElectronBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ElectronBrowserWindow {
  readonly webContents?: ElectronWebContents;
  loadURL(url: string): Promise<void>;
  loadFile(filePath: string): Promise<void>;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  restore?(): void;
  show?(): void;
  focus?(): void;
  isMinimized?(): boolean;
  isMaximized(): boolean;
  isFocused?(): boolean;
  isFullScreen?(): boolean;
  setFullScreen?(flag: boolean): void;
  getBounds?(): ElectronBounds;
  close(): void;
  setTitle(title: string): void;
  setDocumentEdited?(edited: boolean): void;
  setMenuBarVisibility?(visible: boolean): void;
  on?(event: string, listener: (...args: unknown[]) => void): this;
  removeListener?(event: string, listener: (...args: unknown[]) => void): this;
}

export interface ElectronBrowserWindowConstructor {
  new (options: ElectronBrowserWindowOptions): ElectronBrowserWindow;
  fromWebContents(webContents: ElectronWebContents): ElectronBrowserWindow | null;
  getFocusedWindow?(): ElectronBrowserWindow | null;
  getAllWindows(): ElectronBrowserWindow[];
}

export interface ElectronRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ElectronDisplay {
  readonly bounds: ElectronRect;
  readonly workArea?: ElectronRect;
}

export interface ElectronScreen {
  getAllDisplays(): readonly ElectronDisplay[];
}

export interface ElectronMenuItemTemplate {
  readonly label?: string;
  readonly role?: string;
  readonly type?: string;
  readonly accelerator?: string;
  readonly click?: (...args: unknown[]) => void;
  readonly submenu?: readonly ElectronMenuItemTemplate[] | unknown;
}

export interface ElectronMenu {
  buildFromTemplate(template: readonly ElectronMenuItemTemplate[]): unknown;
  setApplicationMenu(menu: unknown): void;
}

export interface ElectronApp {
  whenReady(): Promise<void>;
  on(event: string, listener: (...args: unknown[]) => void): this;
  requestSingleInstanceLock?(): boolean;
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
  readonly screen?: ElectronScreen;
  readonly Menu?: ElectronMenu;
}

type WatcherDisposer = ReturnType<typeof watchFileFingerprint>;

interface WatcherEntry {
  readonly sender: ElectronWebContents;
  readonly dispose: WatcherDisposer;
}

type Disposer = () => void;

const MODULE_DIRECTORY = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_WINDOW_STATE = {
  width: 1360,
  height: 860,
  isMaximized: false,
} as const;

export const MIN_WINDOW_WIDTH = 720;
export const MIN_WINDOW_HEIGHT = 480;

export interface DesktopWindowState {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly isMaximized: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readRect(value: unknown): ElectronRect | null {
  if (!isRecord(value)) return null;
  const source = isRecord(value.bounds)
    ? value.bounds
    : isRecord(value.workArea)
      ? value.workArea
      : value;
  const x = finiteNumber(source.x);
  const y = finiteNumber(source.y);
  const width = finiteNumber(source.width);
  const height = finiteNumber(source.height);
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { x, y, width, height };
}

export function sanitizeWindowState(
  saved: unknown,
  displays: readonly unknown[],
): DesktopWindowState {
  const record = isRecord(saved) ? saved : {};
  const rawWidth = finiteNumber(record.width) ?? DEFAULT_WINDOW_STATE.width;
  const rawHeight = finiteNumber(record.height) ?? DEFAULT_WINDOW_STATE.height;
  const width = Math.max(MIN_WINDOW_WIDTH, Math.round(rawWidth));
  const height = Math.max(MIN_WINDOW_HEIGHT, Math.round(rawHeight));
  const isMaximized = record.isMaximized === true;

  const rawX = finiteNumber(record.x);
  const rawY = finiteNumber(record.y);
  if (rawX === undefined || rawY === undefined) {
    return { width, height, isMaximized };
  }

  const displayRects = Array.isArray(displays)
    ? displays
        .map((display) => readRect(display))
        .filter((rect): rect is ElectronRect => rect !== null)
    : [];
  if (displayRects.length === 0) {
    return { width, height, isMaximized };
  }

  const x = Math.round(rawX);
  const y = Math.round(rawY);
  const visible = displayRects.some(
    (display) =>
      x < display.x + display.width &&
      x + width > display.x &&
      y < display.y + display.height &&
      y + height > display.y,
  );
  if (!visible) {
    return { width, height, isMaximized };
  }
  return { x, y, width, height, isMaximized };
}

function isDirectoryPath(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function isFilePath(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function extractCliFilePaths(
  argv: readonly string[],
  cwd: string = process.cwd(),
): string[] {
  if (!Array.isArray(argv) || argv.length === 0) return [];
  const baseDir =
    typeof cwd === 'string' && cwd.length > 0 ? resolve(cwd) : process.cwd();
  const paths: string[] = [];
  const seen = new Set<string>();
  let afterSeparator = false;
  let firstPositional = true;

  for (let index = 1; index < argv.length; index++) {
    const arg = argv[index];
    if (typeof arg !== 'string' || arg.length === 0) continue;
    if (!afterSeparator && arg === '--') {
      afterSeparator = true;
      continue;
    }
    if (!afterSeparator && arg.startsWith('-')) continue;

    const resolved = resolve(baseDir, arg);
    if (!afterSeparator && firstPositional) {
      firstPositional = false;
      const extension = extname(arg).toLowerCase();
      let hasLaterFileArg = false;
      let laterSeparator = afterSeparator;
      for (let nextIndex = index + 1; nextIndex < argv.length; nextIndex++) {
        const next = argv[nextIndex];
        if (typeof next !== 'string' || next.length === 0) continue;
        if (!laterSeparator && next === '--') {
          laterSeparator = true;
          continue;
        }
        if (!laterSeparator && next.startsWith('-')) continue;
        hasLaterFileArg = true;
        break;
      }
      const looksLikeAppPath =
        arg === '.' ||
        arg === '..' ||
        isDirectoryPath(resolved) ||
        (extension === '' && !isFilePath(resolved)) ||
        (hasLaterFileArg &&
          (extension === '.js' ||
            extension === '.cjs' ||
            extension === '.mjs'));
      if (looksLikeAppPath) continue;
    } else {
      firstPositional = false;
    }

    if (isDirectoryPath(resolved)) continue;
    if (!seen.has(resolved)) {
      seen.add(resolved);
      paths.push(resolved);
    }
  }
  return paths;
}

export function resolveWindowStatePath(userDataDir: string): string {
  return join(userDataDir, 'window-state.json');
}

export async function loadWindowState(
  statePath: string,
  displays: readonly unknown[],
): Promise<DesktopWindowState> {
  try {
    const raw = await readFile(statePath, 'utf8');
    return sanitizeWindowState(JSON.parse(raw) as unknown, displays);
  } catch {
    return sanitizeWindowState(undefined, displays);
  }
}

export function saveWindowState(
  statePath: string,
  state: DesktopWindowState,
): void {
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, `${JSON.stringify(state)}\n`, 'utf8');
  } catch {
    // Window state persistence is best-effort only.
  }
}

export function attachWindowStatePersistence(
  window: ElectronBrowserWindow,
  statePath: string,
  displays: readonly unknown[],
  options?: {
    readonly debounceMs?: number;
    readonly initialState?: DesktopWindowState;
  },
): Disposer {
  const debounceMs = options?.debounceMs ?? 250;
  let lastState =
    options?.initialState ?? sanitizeWindowState(undefined, displays);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const captureState = (): DesktopWindowState => {
    const isMaximized = window.isMaximized();
    if (isMaximized) {
      return sanitizeWindowState({ ...lastState, isMaximized: true }, displays);
    }
    const bounds = typeof window.getBounds === 'function' ? window.getBounds() : undefined;
    const candidate =
      bounds !== undefined ? { ...bounds, isMaximized: false } : { ...lastState, isMaximized: false };
    return sanitizeWindowState(candidate, displays);
  };

  const saveNow = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    lastState = captureState();
    saveWindowState(statePath, lastState);
  };

  const scheduleSave = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(saveNow, debounceMs);
    timer.unref?.();
  };

  const handleSave = (): void => scheduleSave();
  window.on?.('resize', handleSave);
  window.on?.('move', handleSave);
  window.on?.('maximize', handleSave);
  window.on?.('unmaximize', handleSave);
  window.on?.('close', saveNow);

  return () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    window.removeListener?.('resize', handleSave);
    window.removeListener?.('move', handleSave);
    window.removeListener?.('maximize', handleSave);
    window.removeListener?.('unmaximize', handleSave);
    window.removeListener?.('close', saveNow);
  };
}

export interface DesktopWindowController {
  readonly window: ElectronBrowserWindow;
  enqueueOpenFiles(filePaths: readonly string[]): void;
  dispose(): void;
}

function readWindowChromeState(
  window: ElectronBrowserWindow,
): ElectronWindowChromeState {
  return {
    isMaximized:
      typeof window.isMaximized === 'function' ? window.isMaximized() : false,
    isFocused:
      typeof window.isFocused === 'function' ? window.isFocused() : true,
    isFullScreen:
      typeof window.isFullScreen === 'function' ? window.isFullScreen() : false,
  };
}

export function attachDesktopWindowLifecycle(
  electron: ElectronMainRuntime,
  window: ElectronBrowserWindow,
): DesktopWindowController {
  const contents = window.webContents;
  const ipcMain = electron.ipcMain;
  const pendingOpenFiles: string[] = [];
  let rendererReady = false;
  let rendererCrashed = false;
  let forceClosing = false;
  let disposed = false;

  const isSenderForWindow = (sender: unknown): boolean =>
    contents === undefined ? true : sender === contents;

  const cleanPaths = (filePaths: readonly string[]): string[] =>
    filePaths.filter(
      (filePath): filePath is string =>
        typeof filePath === 'string' && filePath.length > 0,
    );

  const sendOpenFiles = (filePaths: readonly string[]): boolean => {
    if (contents === undefined || contents.isDestroyed()) return false;
    contents.send(IPC_CHANNELS.appOpenFiles, [...filePaths]);
    return true;
  };

  const flushPendingOpenFiles = (): void => {
    if (!rendererReady || rendererCrashed || pendingOpenFiles.length === 0) {
      return;
    }
    if (contents === undefined || contents.isDestroyed()) return;
    const batch = pendingOpenFiles.splice(0, pendingOpenFiles.length);
    contents.send(IPC_CHANNELS.appOpenFiles, batch);
  };

  const enqueueOpenFiles = (filePaths: readonly string[]): void => {
    if (disposed) return;
    const cleaned = cleanPaths(filePaths);
    if (cleaned.length === 0) return;
    if (rendererReady && !rendererCrashed && sendOpenFiles(cleaned)) {
      return;
    }
    pendingOpenFiles.push(...cleaned);
  };

  const handleRendererReady: ElectronIpcMainHandler = (event) => {
    if (disposed || !isSenderForWindow(event.sender)) return;
    rendererReady = true;
    rendererCrashed = false;
    flushPendingOpenFiles();
  };
  ipcMain.handle(IPC_CHANNELS.appRendererReady, handleRendererReady);

  const handleConfirmClose: ElectronIpcMainHandler = (event, ...args) => {
    if (disposed || !isSenderForWindow(event.sender)) return;
    const allow = requireBoolean(args[0], 'allow');
    if (!allow) return;
    forceClosing = true;
    window.close();
  };
  ipcMain.handle(IPC_CHANNELS.windowConfirmClose, handleConfirmClose);

  const handleClose = (...args: unknown[]): void => {
    if (forceClosing) return;
    if (
      rendererCrashed ||
      !rendererReady ||
      contents === undefined ||
      contents.isDestroyed()
    ) {
      return;
    }
    const event = args[0] as { readonly preventDefault?: () => void } | undefined;
    event?.preventDefault?.();
    contents.send(IPC_CHANNELS.windowRequestClose);
  };
  window.on?.('close', handleClose);

  const emitWindowState = (): void => {
    if (disposed || contents === undefined || contents.isDestroyed()) return;
    contents.send(IPC_CHANNELS.windowStateChange, readWindowChromeState(window));
  };
  const stateEvents = [
    'maximize',
    'unmaximize',
    'focus',
    'blur',
    'enter-full-screen',
    'leave-full-screen',
  ] as const;
  for (const eventName of stateEvents) {
    window.on?.(eventName, emitWindowState);
  }

  const handleRenderProcessGone = (): void => {
    rendererCrashed = true;
    rendererReady = false;
  };
  contents?.on?.('render-process-gone', handleRenderProcessGone);
  const handleDestroyed = (): void => {
    rendererReady = false;
  };
  contents?.once('destroyed', handleDestroyed);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    ipcMain.removeHandler(IPC_CHANNELS.appRendererReady);
    ipcMain.removeHandler(IPC_CHANNELS.windowConfirmClose);
    window.removeListener?.('close', handleClose);
    for (const eventName of stateEvents) {
      window.removeListener?.(eventName, emitWindowState);
    }
    contents?.removeListener?.('render-process-gone', handleRenderProcessGone);
    contents?.removeListener?.('destroyed', handleDestroyed);
    pendingOpenFiles.length = 0;
  };

  return { window, enqueueOpenFiles, dispose };
}

export interface ApplicationMenuOptions {
  readonly appName?: string;
  readonly platform?: NodeJS.Platform;
  readonly sendCommand?: (
    commandId: string,
    targetWindow?: ElectronBrowserWindow,
  ) => void;
}

export function createApplicationMenuTemplate(
  options: ApplicationMenuOptions = {},
): ElectronMenuItemTemplate[] {
  const isMac = (options.platform ?? process.platform) === 'darwin';
  const sendCommand = options.sendCommand;

  const commandItem = (
    label: string,
    commandId: string,
    accelerator: string,
  ): ElectronMenuItemTemplate => ({
    label,
    accelerator,
    click: (...args: unknown[]) => {
      const targetWindow = args[1] as ElectronBrowserWindow | undefined;
      sendCommand?.(commandId, targetWindow);
    },
  });

  const fileSubmenu: ElectronMenuItemTemplate[] = [
    commandItem('New', 'file.new', 'CmdOrCtrl+N'),
    commandItem('Open…', 'file.open', 'CmdOrCtrl+O'),
    commandItem('Save', 'file.save', 'CmdOrCtrl+S'),
    commandItem('Save As…', 'file.saveAs', 'CmdOrCtrl+Shift+S'),
    { type: 'separator' },
    isMac ? { role: 'close' } : { role: 'quit' },
  ];

  const template: ElectronMenuItemTemplate[] = [];
  if (isMac) {
    template.push({
      label: options.appName ?? 'TypeTree',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }

  template.push(
    { label: 'File', submenu: fileSubmenu },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', role: 'undo' },
        {
          label: 'Redo',
          accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y',
          role: 'redo',
        },
        { type: 'separator' },
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', role: 'cut' },
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', role: 'copy' },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', role: 'paste' },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', role: 'reload' },
        {
          label: 'Toggle Developer Tools',
          accelerator: isMac ? 'Alt+Command+I' : 'Ctrl+Shift+I',
          role: 'toggleDevTools',
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  );

  if (isMac) {
    template.push({
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    });
  }

  return template;
}

export function installApplicationMenu(
  electron: ElectronMainRuntime,
  appName: string = 'TypeTree',
): Disposer {
  const Menu = electron.Menu;
  if (Menu === undefined) return () => {};

  const sendCommand = (
    commandId: string,
    targetWindow?: ElectronBrowserWindow,
  ): void => {
    const window =
      targetWindow ??
      electron.BrowserWindow.getFocusedWindow?.() ??
      electron.BrowserWindow.getAllWindows()[0];
    const contents = window?.webContents;
    if (contents !== undefined && !contents.isDestroyed()) {
      contents.send(IPC_CHANNELS.appMenuCommand, commandId);
    }
  };

  const template: ElectronMenuItemTemplate[] =
    process.platform === 'darwin'
      ? createApplicationMenuTemplate({
          appName,
          platform: process.platform,
          sendCommand,
        })
      : [
          {
            label: 'View',
            submenu: [
              {
                label: 'Toggle Developer Tools',
                accelerator: 'Ctrl+Shift+I',
                role: 'toggleDevTools',
              },
              { role: 'togglefullscreen' },
            ],
          },
        ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  return () => {
    Menu.setApplicationMenu(null);
  };
}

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

function parsePluginInstallOptions(
  value: unknown,
): { readonly installSource?: Record<string, unknown> } | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('plugin install options must be an object');
  }
  const record = value as Record<string, unknown>;
  if (record.installSource === undefined) return {};
  if (
    typeof record.installSource !== 'object' ||
    record.installSource === null ||
    Array.isArray(record.installSource)
  ) {
    throw new TypeError('plugin installSource must be an object');
  }
  return {
    installSource: record.installSource as Record<string, unknown>,
  };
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
      if (typeof window.isFullScreen === 'function' && window.isFullScreen()) {
        window.setFullScreen?.(false);
      } else if (typeof window.isMaximized === 'function' && window.isMaximized()) {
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
    IPC_CHANNELS.windowGetState,
    (event) => {
      const window = resolveWindow(event);
      if (window === null) {
        return { isMaximized: false, isFocused: true, isFullScreen: false };
      }
      return readWindowChromeState(window);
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
      const window = resolveWindow(event);
      if (window !== null && typeof window.setDocumentEdited === 'function') {
        window.setDocumentEdited(edited);
      }
    },
  );

  registerHandler(IPC_CHANNELS.pluginsList, () => pluginStore.list());

  registerHandler(IPC_CHANNELS.pluginsInstall, (_event, ...args) => {
    const manifest = parsePluginManifest(args[0]);
    const files = parsePluginFiles(args[1]);
    const options = parsePluginInstallOptions(args[2]);
    return pluginStore.installFiles(manifest, files, options);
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
  options?: {
    readonly useAppProtocol?: boolean;
    readonly windowState?: DesktopWindowState;
  },
): Promise<ElectronBrowserWindow> {
  const packagedIconPath = join(MODULE_DIRECTORY, 'icon.png');
  const repoIconPath = join(MODULE_DIRECTORY, '../../../res/icons/512x512.png');
  const iconPath = existsSync(packagedIconPath)
    ? packagedIconPath
    : existsSync(repoIconPath)
      ? repoIconPath
      : undefined;
  const windowState =
    options?.windowState ?? sanitizeWindowState(undefined, []);
  const position =
    windowState.x !== undefined && windowState.y !== undefined
      ? { x: windowState.x, y: windowState.y }
      : {};
  const window = new electron.BrowserWindow({
    width: windowState.width,
    height: windowState.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    backgroundColor: '#1a1a1a',
    frame: false,
    autoHideMenuBar: true,
    ...position,
    ...(iconPath !== undefined ? { icon: iconPath } : {}),
    webPreferences: createElectronWebPreferences(resolvePreloadPath()),
  });

  if (process.platform !== 'darwin') {
    window.setMenuBarVisibility?.(false);
  }
  if (windowState.isMaximized) {
    window.maximize();
  }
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

function extractProcessCliFilePaths(
  argv: readonly string[],
  cwd: string,
): string[] {
  const isDefaultApp =
    (process as NodeJS.Process & { readonly defaultApp?: boolean }).defaultApp ===
    true;
  const args = isDefaultApp
    ? [argv[0] ?? '', ...argv.slice(2)]
    : [...argv];
  return extractCliFilePaths(args, cwd);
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

  const hasSingleInstanceLock =
    electron.app.requestSingleInstanceLock?.() ?? true;
  if (!hasSingleInstanceLock) {
    electron.app.quit();
    return;
  }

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

  let activeController: DesktopWindowController | undefined;
  const pendingOpenPaths: string[] = [];

  const enqueueOpenPaths = (paths: readonly string[]): void => {
    const cleaned = paths.filter(
      (filePath): filePath is string =>
        typeof filePath === 'string' && filePath.length > 0,
    );
    if (cleaned.length === 0) return;
    if (activeController !== undefined) {
      activeController.enqueueOpenFiles(cleaned);
    } else {
      pendingOpenPaths.push(...cleaned);
    }
  };

  electron.app.on('open-file', (event, ...args) => {
    const appEvent = event as
      | { readonly preventDefault?: () => void }
      | undefined;
    appEvent?.preventDefault?.();
    const filePath = args[0];
    if (typeof filePath === 'string' && filePath.length > 0) {
      enqueueOpenPaths([filePath]);
    }
  });

  electron.app.on('second-instance', (_event, ...args) => {
    const windows = electron.BrowserWindow.getAllWindows();
    const existingWindow = windows[0];
    if (existingWindow !== undefined) {
      if (
        typeof existingWindow.isMinimized === 'function' &&
        existingWindow.isMinimized()
      ) {
        existingWindow.restore?.();
      }
      existingWindow.show?.();
      existingWindow.focus?.();
    }

    const rawArgv = args[0];
    const argv = Array.isArray(rawArgv)
      ? rawArgv.filter((entry): entry is string => typeof entry === 'string')
      : [];
    const workingDirectory =
      typeof args[1] === 'string' && args[1].length > 0
        ? args[1]
        : process.cwd();
    enqueueOpenPaths(extractProcessCliFilePaths(argv, workingDirectory));
  });

  enqueueOpenPaths(extractProcessCliFilePaths(process.argv, process.cwd()));

  await electron.app.whenReady();

  const userDataDir =
    electron.app.getPath?.('userData') ?? join(homedir(), '.typetree');
  const windowStatePath = resolveWindowStatePath(userDataDir);
  const initialDisplays = electron.screen?.getAllDisplays() ?? [];

  const devUrl = process.env.TYPETREE_DEV_URL;
  const disposeAppProtocol =
    devUrl === undefined && electron.protocol !== undefined
      ? registerAppProtocol(electron.protocol, resolveWebDistDirectory())
      : undefined;
  const useAppProtocol = disposeAppProtocol !== undefined;
  const disposeIpc = registerHostIpcHandlers(electron);
  const disposeMenu = installApplicationMenu(electron, 'TypeTree');

  let disposeWindowState: Disposer | undefined;
  let disposeWindowLifecycle: Disposer | undefined;

  const openMainWindow = async (): Promise<ElectronBrowserWindow> => {
    const displays = electron.screen?.getAllDisplays() ?? initialDisplays;
    const savedState = await loadWindowState(windowStatePath, displays);
    const window = await createMainWindow(electron, devUrl, {
      useAppProtocol,
      windowState: savedState,
    });

    const controller = attachDesktopWindowLifecycle(electron, window);
    activeController = controller;
    disposeWindowLifecycle = () => controller.dispose();
    disposeWindowState = attachWindowStatePersistence(
      window,
      windowStatePath,
      displays,
      { initialState: savedState },
    );

    window.on?.('closed', () => {
      if (activeController === controller) {
        activeController = undefined;
      }
      disposeWindowState?.();
      disposeWindowState = undefined;
      disposeWindowLifecycle?.();
      disposeWindowLifecycle = undefined;
    });

    if (pendingOpenPaths.length > 0) {
      const queued = pendingOpenPaths.splice(0, pendingOpenPaths.length);
      controller.enqueueOpenFiles(queued);
    }

    return window;
  };

  await openMainWindow();

  electron.app.on('activate', () => {
    if (electron.BrowserWindow.getAllWindows().length === 0) {
      void openMainWindow();
    }
  });

  electron.app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      electron.app.quit();
    }
  });

  electron.app.on('before-quit', () => {
    disposeMenu();
    disposeIpc();
    disposeAppProtocol?.();
  });
}

if (process.versions.electron !== undefined) {
  void bootDesktopApp();
}
