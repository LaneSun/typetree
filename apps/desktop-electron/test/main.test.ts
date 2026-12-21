import { describe, expect, it, vi } from 'vitest';
import type {
  ElectronBrowserWindow,
  ElectronIpcMain,
  ElectronIpcMainHandler,
  ElectronMainRuntime,
  ElectronWebContents,
} from '../src/main.js';
import {
  attachDesktopWindowLifecycle,
  createApplicationMenuTemplate,
  createMainWindow,
  extractCliFilePaths,
  registerHostIpcHandlers,
  sanitizeWindowState,
} from '../src/main.js';

type Listener = (...args: unknown[]) => void;

class FakeWebContents implements ElectronWebContents {
  readonly id = 1;
  readonly sent: Array<{ readonly channel: string; readonly args: unknown[] }> = [];
  destroyed = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  send(channel: string, ...args: unknown[]): void {
    this.sent.push({ channel, args });
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  once(event: string, listener: Listener): this {
    const wrapper: Listener = (...args) => {
      this.removeListener?.(event, wrapper);
      listener(...args);
    };
    return this.on(event, wrapper);
  }

  on(event: string, listener: Listener): this {
    let set = this.listeners.get(event);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (set === undefined) return;
    for (const listener of [...set]) listener(...args);
  }
}

class FakeWindow implements Pick<
  ElectronBrowserWindow,
  | 'webContents'
  | 'loadURL'
  | 'loadFile'
  | 'minimize'
  | 'maximize'
  | 'unmaximize'
  | 'isMaximized'
  | 'isFocused'
  | 'isFullScreen'
  | 'setFullScreen'
  | 'close'
  | 'setTitle'
  | 'on'
  | 'removeListener'
> {
  readonly webContents = new FakeWebContents();
  closeCalls = 0;
  private maximized = false;
  private focused = true;
  private fullScreen = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  async loadURL(): Promise<void> {}
  async loadFile(): Promise<void> {}
  minimize(): void {}
  maximize(): void {
    this.maximized = true;
    this.emit('maximize');
  }
  unmaximize(): void {
    this.maximized = false;
    this.emit('unmaximize');
  }
  isMaximized(): boolean {
    return this.maximized;
  }
  isFocused(): boolean {
    return this.focused;
  }
  setFocused(next: boolean): void {
    this.focused = next;
    this.emit(next ? 'focus' : 'blur');
  }
  isFullScreen(): boolean {
    return this.fullScreen;
  }
  setFullScreen(flag: boolean): void {
    this.fullScreen = flag;
    this.emit(flag ? 'enter-full-screen' : 'leave-full-screen');
  }
  close(): void {
    this.closeCalls++;
    this.emit('close', { preventDefault: () => {} }, false);
  }
  setTitle(): void {}

  on(event: string, listener: Listener): this {
    let set = this.listeners.get(event);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (set === undefined) return;
    for (const listener of [...set]) listener(...args);
  }

  emitClose(): { readonly prevented: boolean } {
    let prevented = false;
    const event = {
      preventDefault: () => {
        prevented = true;
      },
    };
    this.emit('close', event, false);
    return { prevented };
  }
}

class FakeIpcMain implements ElectronIpcMain {
  readonly handlers = new Map<string, ElectronIpcMainHandler>();

  handle(channel: string, listener: ElectronIpcMainHandler): void {
    if (this.handlers.has(channel)) {
      throw new Error(`Duplicate IPC handler for ${channel}`);
    }
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  invoke(
    channel: string,
    sender: ElectronWebContents,
    ...args: unknown[]
  ): unknown {
    const handler = this.handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`Missing IPC handler for ${channel}`);
    }
    const event = { sender };
    return handler(event as never, ...args);
  }
}

function createFakeElectron() {
  const ipcMain = new FakeIpcMain();
  return {
    ipcMain,
    electron: { ipcMain } as unknown as ElectronMainRuntime,
  };
}

const DISPLAYS = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];

describe('extractCliFilePaths', () => {
  it('ignores executable, flags, and app path while resolving files', () => {
    expect(
      extractCliFilePaths(
        [
          '/usr/bin/electron',
          '/opt/typetree-app',
          '--inspect=9229',
          '--no-sandbox',
          'doc.json',
          './nested/other.json',
        ],
        '/work',
      ),
    ).toEqual(['/work/doc.json', '/work/nested/other.json']);
  });

  it('supports absolute paths, deduplication, and -- separator', () => {
    expect(
      extractCliFilePaths(
        ['electron', '--', '-dash-file.json', '/tmp/a.json', '/tmp/a.json'],
        '/work',
      ),
    ).toEqual(['/work/-dash-file.json', '/tmp/a.json']);
  });

  it('ignores a development app entry before file paths', () => {
    expect(
      extractCliFilePaths(['electron', '/opt/app/main.js', 'doc.json'], '/work'),
    ).toEqual(['/work/doc.json']);
  });

  it('returns no files for executable-only argv', () => {
    expect(extractCliFilePaths(['/usr/bin/electron'], '/work')).toEqual([]);
    expect(extractCliFilePaths([], '/work')).toEqual([]);
  });
});

describe('sanitizeWindowState', () => {
  it('returns defaults for invalid saved state', () => {
    expect(sanitizeWindowState(null, DISPLAYS)).toEqual({
      width: 1360,
      height: 860,
      isMaximized: false,
    });
    expect(sanitizeWindowState({ width: -1, height: -1 }, DISPLAYS)).toEqual({
      width: 720,
      height: 480,
      isMaximized: false,
    });
    expect(sanitizeWindowState({ width: 'bad', height: null }, DISPLAYS)).toEqual({
      width: 1360,
      height: 860,
      isMaximized: false,
    });
  });

  it('keeps valid bounds on a connected display', () => {
    expect(
      sanitizeWindowState(
        { x: 120, y: 80, width: 1000, height: 700, isMaximized: true },
        DISPLAYS,
      ),
    ).toEqual({
      x: 120,
      y: 80,
      width: 1000,
      height: 700,
      isMaximized: true,
    });
  });

  it('drops coordinates that fall on disconnected monitors', () => {
    expect(
      sanitizeWindowState(
        { x: 5000, y: 100, width: 1000, height: 700, isMaximized: false },
        DISPLAYS,
      ),
    ).toEqual({ width: 1000, height: 700, isMaximized: false });
  });

  it('accepts coordinates on a secondary display', () => {
    const displays = [
      ...DISPLAYS,
      { bounds: { x: 1920, y: 0, width: 1280, height: 1024 } },
    ];
    expect(
      sanitizeWindowState(
        { x: 2050, y: 100, width: 1000, height: 700, isMaximized: false },
        displays,
      ),
    ).toEqual({
      x: 2050,
      y: 100,
      width: 1000,
      height: 700,
      isMaximized: false,
    });
  });
});

describe('desktop lifecycle handshakes', () => {
  it('queues open files until rendererReady, then flushes and streams new files', () => {
    const { electron, ipcMain } = createFakeElectron();
    const window = new FakeWindow();
    const controller = attachDesktopWindowLifecycle(
      electron,
      window as unknown as ElectronBrowserWindow,
    );

    controller.enqueueOpenFiles(['/a.json']);
    expect(window.webContents.sent).toEqual([]);

    ipcMain.invoke(
      'typetree:app:rendererReady',
      window.webContents,
    );
    expect(window.webContents.sent).toEqual([
      { channel: 'typetree:app:openFiles', args: [['/a.json']] },
    ]);

    controller.enqueueOpenFiles(['/b.json', '/c.json']);
    expect(window.webContents.sent[1]).toEqual({
      channel: 'typetree:app:openFiles',
      args: [['/b.json', '/c.json']],
    });

    window.webContents.emit('render-process-gone');
    controller.enqueueOpenFiles(['/d.json']);
    expect(window.webContents.sent).toHaveLength(2);

    ipcMain.invoke('typetree:app:rendererReady', window.webContents);
    expect(window.webContents.sent[2]).toEqual({
      channel: 'typetree:app:openFiles',
      args: [['/d.json']],
    });

    controller.dispose();
    expect(ipcMain.handlers.has('typetree:app:rendererReady')).toBe(false);
    expect(ipcMain.handlers.has('typetree:window:confirmClose')).toBe(false);
  });

  it('defers close for a ready renderer until confirmClose(true)', () => {
    const { electron, ipcMain } = createFakeElectron();
    const window = new FakeWindow();
    const controller = attachDesktopWindowLifecycle(
      electron,
      window as unknown as ElectronBrowserWindow,
    );

    ipcMain.invoke('typetree:app:rendererReady', window.webContents);
    const firstClose = window.emitClose();
    expect(firstClose.prevented).toBe(true);
    expect(window.webContents.sent).toContainEqual({
      channel: 'typetree:window:requestClose',
      args: [],
    });
    expect(window.closeCalls).toBe(0);

    ipcMain.invoke('typetree:window:confirmClose', window.webContents, false);
    expect(window.closeCalls).toBe(0);

    ipcMain.invoke('typetree:window:confirmClose', window.webContents, true);
    expect(window.closeCalls).toBe(1);
    controller.dispose();
  });

  it('allows close immediately when renderer is not ready or crashed', () => {
    const { electron, ipcMain } = createFakeElectron();
    const window = new FakeWindow();
    const controller = attachDesktopWindowLifecycle(
      electron,
      window as unknown as ElectronBrowserWindow,
    );

    expect(window.emitClose().prevented).toBe(false);
    expect(window.webContents.sent).toEqual([]);

    ipcMain.invoke('typetree:app:rendererReady', window.webContents);
    window.webContents.emit('render-process-gone');
    expect(window.emitClose().prevented).toBe(false);
    controller.dispose();
  });

  it('creates a frameless BrowserWindow and streams maximize/focus/fullscreen chrome state', async () => {
    const capturedOptions: Array<Record<string, unknown>> = [];
    const createdWindow = new FakeWindow();
    class MockBrowserWindow {
      constructor(options: Record<string, unknown>) {
        capturedOptions.push(options);
        return createdWindow as unknown as MockBrowserWindow;
      }
      static fromWebContents(sender: ElectronWebContents) {
        return sender === createdWindow.webContents ? createdWindow : null;
      }
      static getAllWindows() {
        return [createdWindow];
      }
    }

    const { electron, ipcMain } = createFakeElectron();
    const runtime = {
      ...electron,
      app: { getPath: () => '/tmp/user-data' },
      BrowserWindow: MockBrowserWindow,
      dialog: {},
      shell: {},
    } as unknown as ElectronMainRuntime;

    const win = await createMainWindow(runtime, 'http://localhost:5173');
    expect(win).toBe(createdWindow);
    expect(capturedOptions[0]?.frame).toBe(false);

    const disposeIpc = registerHostIpcHandlers(runtime);
    const controller = attachDesktopWindowLifecycle(
      runtime,
      createdWindow as unknown as ElectronBrowserWindow,
    );

    expect(
      ipcMain.invoke('typetree:window:getState', createdWindow.webContents),
    ).toEqual({
      isMaximized: false,
      isFocused: true,
      isFullScreen: false,
    });

    ipcMain.invoke('typetree:window:toggleMaximize', createdWindow.webContents);
    expect(createdWindow.isMaximized()).toBe(true);
    expect(createdWindow.webContents.sent.at(-1)).toEqual({
      channel: 'typetree:window:stateChange',
      args: [{ isMaximized: true, isFocused: true, isFullScreen: false }],
    });

    createdWindow.setFocused(false);
    expect(createdWindow.webContents.sent.at(-1)).toEqual({
      channel: 'typetree:window:stateChange',
      args: [{ isMaximized: true, isFocused: false, isFullScreen: false }],
    });

    createdWindow.setFullScreen(true);
    expect(createdWindow.webContents.sent.at(-1)).toEqual({
      channel: 'typetree:window:stateChange',
      args: [{ isMaximized: true, isFocused: false, isFullScreen: true }],
    });

    ipcMain.invoke('typetree:window:toggleMaximize', createdWindow.webContents);
    expect(createdWindow.isFullScreen()).toBe(false);

    controller.dispose();
    disposeIpc();
  });
});

describe('main process menu and plugin IPC', () => {
  it('builds a native menu with edit, devtools, reload, and quit/close roles', () => {
    const template = createApplicationMenuTemplate({ platform: 'darwin' });
    const collectRoles = (items: readonly any[]): string[] =>
      items.flatMap((item) => {
        const nested =
          Array.isArray(item.submenu) && item.submenu.length > 0
            ? collectRoles(item.submenu)
            : [];
        return item.role === undefined ? nested : [String(item.role), ...nested];
      });
    const roles = collectRoles(template);
    expect(roles).toEqual(
      expect.arrayContaining([
        'quit',
        'close',
        'undo',
        'redo',
        'cut',
        'copy',
        'paste',
        'selectAll',
        'reload',
        'toggleDevTools',
      ]),
    );
  });

  it('forwards plugin install options to the plugin store', async () => {
    const { electron, ipcMain } = createFakeElectron();
    const installFiles = vi.fn(async () => ({ id: 'sample-plugin' }));
    const pluginStore = {
      rootDir: '/tmp/plugins',
      list: vi.fn(async () => []),
      get: vi.fn(async () => null),
      getPluginDir: vi.fn(() => '/tmp/plugins/sample'),
      getPluginEntryPath: vi.fn(() => '/tmp/plugins/sample/index.js'),
      readPluginFile: vi.fn(async () => new Uint8Array()),
      installFiles,
      installTarGz: vi.fn(),
      remove: vi.fn(async () => true),
    };
    const runtime = {
      ...electron,
      app: { getPath: () => '/tmp/user-data' },
      BrowserWindow: { fromWebContents: () => null },
      dialog: {},
      shell: {},
    } as unknown as ElectronMainRuntime;
    const dispose = registerHostIpcHandlers(runtime, { pluginStore });

    const sender = new FakeWebContents();
    const manifest = {
      id: 'sample-plugin',
      name: 'Sample',
      version: '1.0.0',
      entry: 'index.js',
    };
    const files = { 'index.js': 'export default {};' };
    const installSource = { kind: 'url', url: 'https://example.test/plugin' };
    await ipcMain.invoke(
      'typetree:plugins:install',
      sender,
      manifest,
      files,
      { installSource },
    );
    expect(installFiles).toHaveBeenCalledTimes(1);
    expect(installFiles.mock.calls[0]?.[0]).toEqual(manifest);
    expect(installFiles.mock.calls[0]?.[1]).toBeInstanceOf(Map);
    expect(installFiles.mock.calls[0]?.[2]).toEqual({ installSource });

    dispose();
  });
});
