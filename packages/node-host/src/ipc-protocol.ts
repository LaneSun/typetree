/**
 * Browser-safe IPC protocol contract shared by the Electron main process,
 * preload bridge, and renderer. This module intentionally has zero Node.js
 * imports so it can be bundled into any runtime.
 */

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
