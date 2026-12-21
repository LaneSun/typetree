/**
 * Browser-safe IPC protocol contract shared by the Electron main process,
 * preload bridge, and renderer. This module intentionally has zero Node.js
 * imports so it can be bundled into any runtime.
 */

export const TYPETREE_APP_SCHEME = 'typetree-app' as const;
export const TYPETREE_APP_ORIGIN = 'typetree-app://app' as const;
export const TYPETREE_PLUGIN_SCHEME = 'typetree-plugin' as const;
export const TYPETREE_PLUGIN_LOCAL_HOST = 'local' as const;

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
  pluginsInstallTarGz: 'typetree:plugins:installTarGz',
  pluginsInstallLocalDir: 'typetree:plugins:installLocalDir',
  pluginsLoadState: 'typetree:plugins:loadState',
  pluginsSaveState: 'typetree:plugins:saveState',
  pluginsWatchLocal: 'typetree:plugins:watchLocal',
  pluginsUnwatchLocal: 'typetree:plugins:unwatchLocal',
  pluginsLocalChange: 'typetree:plugins:localChange',
  hostFsRead: 'typetree:host:fs:read',
  hostFsWrite: 'typetree:host:fs:write',
  hostFsStat: 'typetree:host:fs:stat',
  hostFsReaddir: 'typetree:host:fs:readdir',
  hostFsMkdir: 'typetree:host:fs:mkdir',
  hostFsRm: 'typetree:host:fs:rm',
  hostProcExec: 'typetree:host:proc:exec',
  hostNetFetch: 'typetree:host:net:fetch',
  WAL_APPEND: 'typetree:wal:append',
  WAL_READ: 'typetree:wal:read',
  WAL_TRUNCATE: 'typetree:wal:truncate',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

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

export interface HostWindowState {
  readonly isMaximized: boolean;
  readonly isFocused: boolean;
  readonly isFullScreen: boolean;
}

export interface HostPluginInstallOptions {
  readonly installSource?: Record<string, unknown>;
}

export interface HostPluginTarGzOptions {
  readonly stripComponents?: number;
  readonly installSource?: Record<string, unknown>;
}

export interface HostFsStatResult {
  readonly exists: boolean;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface HostFsDirEntry {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
}

export interface HostProcExecOptions {
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly stdin?: string;
}

export interface HostProcExecResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface HostNetFetchOptions {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
}

export interface HostNetFetchRequest {
  readonly url: string;
  readonly options?: HostNetFetchOptions;
}

export interface HostNetFetchResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyBase64: string;
}

export interface DesktopWalBridge {
  append(docKey: string, record: unknown): Promise<void>;
  read(docKey: string): Promise<{
    readonly records: readonly unknown[];
    readonly skippedCorruptLines: number;
  }>;
  truncate(docKey: string): Promise<void>;
}

export interface DesktopBridgeApi {
  readonly wal?: DesktopWalBridge;
}
