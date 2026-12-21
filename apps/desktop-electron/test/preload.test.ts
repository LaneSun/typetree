import { describe, expect, it, vi } from 'vitest';
import {
  createHostBridge,
  type ElectronIpcRenderer,
  type ElectronIpcRendererEvent,
} from '../src/preload.js';

type Listener = (event: ElectronIpcRendererEvent, ...args: unknown[]) => void;

class FakeIpcRenderer implements ElectronIpcRenderer {
  readonly invokeCalls: Array<{ readonly channel: string; readonly args: unknown[] }> = [];
  invokeResult: unknown = undefined;
  private readonly listeners = new Map<string, Set<Listener>>();

  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    this.invokeCalls.push({ channel, args });
    return this.invokeResult;
  }

  on(channel: string, listener: Listener): this {
    let set = this.listeners.get(channel);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(channel, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(channel: string, listener: Listener): this {
    this.listeners.get(channel)?.delete(listener);
    return this;
  }

  emit(channel: string, ...args: unknown[]): void {
    const set = this.listeners.get(channel);
    if (set === undefined) return;
    for (const listener of [...set]) {
      listener({ sender: {} }, ...args);
    }
  }

  listenerCount(channel: string): number {
    return this.listeners.get(channel)?.size ?? 0;
  }
}

describe('desktop-electron preload bridge', () => {
  it('resolves file paths through webUtils safely', () => {
    const ipc = new FakeIpcRenderer();
    const file = {} as File;

    const withoutWebUtils = createHostBridge(ipc);
    expect(withoutWebUtils.fs.getPathForFile(file)).toBeNull();

    const withWebUtils = createHostBridge(ipc, {
      getPathForFile: () => '/tmp/example.json',
    });
    expect(withWebUtils.fs.getPathForFile(file)).toBe('/tmp/example.json');

    const throwing = createHostBridge(ipc, {
      getPathForFile: () => {
        throw new Error('not available');
      },
    });
    expect(throwing.fs.getPathForFile(file)).toBeNull();
  });

  it('signals renderer readiness and receives open-file batches', async () => {
    const ipc = new FakeIpcRenderer();
    const bridge = createHostBridge(ipc);

    await bridge.app.signalReady();
    expect(ipc.invokeCalls).toEqual([
      { channel: 'typetree:app:rendererReady', args: [] },
    ]);

    const received: Array<readonly string[]> = [];
    const dispose = bridge.app.onOpenFiles((filePaths) => {
      received.push(filePaths);
    });

    ipc.emit('typetree:app:openFiles', ['/a.json', '/b.json', 42]);
    ipc.emit('typetree:app:openFiles', 'invalid');
    expect(received).toEqual([['/a.json', '/b.json']]);

    dispose();
    ipc.emit('typetree:app:openFiles', ['/c.json']);
    expect(received).toHaveLength(1);
    expect(ipc.listenerCount('typetree:app:openFiles')).toBe(0);
  });

  it('subscribes to native menu commands', () => {
    const ipc = new FakeIpcRenderer();
    const bridge = createHostBridge(ipc);
    const command = vi.fn();

    const dispose = bridge.app.onMenuCommand?.(command);
    ipc.emit('typetree:app:menuCommand', 'file.save');
    ipc.emit('typetree:app:menuCommand', '');
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith('file.save');

    dispose?.();
    ipc.emit('typetree:app:menuCommand', 'file.open');
    expect(command).toHaveBeenCalledTimes(1);
  });

  it('handles dirty close request/confirm handshake', async () => {
    const ipc = new FakeIpcRenderer();
    const bridge = createHostBridge(ipc);
    const onRequestClose = vi.fn();

    const dispose = bridge.window.onRequestClose(onRequestClose);
    ipc.emit('typetree:window:requestClose');
    expect(onRequestClose).toHaveBeenCalledTimes(1);

    await bridge.window.confirmClose(true);
    expect(ipc.invokeCalls).toEqual([
      { channel: 'typetree:window:confirmClose', args: [true] },
    ]);

    dispose();
    ipc.emit('typetree:window:requestClose');
    expect(onRequestClose).toHaveBeenCalledTimes(1);
  });

  it('reads and subscribes to window chrome state changes', async () => {
    const ipc = new FakeIpcRenderer();
    ipc.invokeResult = { isMaximized: true, isFocused: false, isFullScreen: false };
    const bridge = createHostBridge(ipc);

    await expect(bridge.window.getState()).resolves.toEqual({
      isMaximized: true,
      isFocused: false,
      isFullScreen: false,
    });
    expect(ipc.invokeCalls[0]).toEqual({
      channel: 'typetree:window:getState',
      args: [],
    });

    const states: unknown[] = [];
    const dispose = bridge.window.onStateChange((state) => {
      states.push(state);
    });
    ipc.emit('typetree:window:stateChange', {
      isMaximized: false,
      isFocused: true,
      isFullScreen: true,
    });
    ipc.emit('typetree:window:stateChange', 'ignored');
    expect(states).toEqual([
      { isMaximized: false, isFocused: true, isFullScreen: true },
    ]);

    dispose();
    ipc.emit('typetree:window:stateChange', {
      isMaximized: true,
      isFocused: true,
      isFullScreen: false,
    });
    expect(states).toHaveLength(1);
    expect(ipc.listenerCount('typetree:window:stateChange')).toBe(0);
  });

  it('forwards optional plugin install options', async () => {
    const ipc = new FakeIpcRenderer();
    ipc.invokeResult = { id: 'sample-plugin' };
    const bridge = createHostBridge(ipc);
    const manifest = {
      id: 'sample-plugin',
      name: 'Sample',
      version: '1.0.0',
      entry: 'index.js',
    };
    const files = { 'index.js': 'export default {};' };

    await bridge.plugins?.install(manifest, files);
    expect(ipc.invokeCalls[0]).toEqual({
      channel: 'typetree:plugins:install',
      args: [manifest, files],
    });

    const installSource = { kind: 'url', url: 'https://example.test/plugin' };
    await bridge.plugins?.install(manifest, files, { installSource });
    expect(ipc.invokeCalls[1]).toEqual({
      channel: 'typetree:plugins:install',
      args: [manifest, files, { installSource }],
    });
  });
});
