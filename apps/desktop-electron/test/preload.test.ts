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

  it('forwards plugin tar.gz, local directory, and state bridge calls', async () => {
    const ipc = new FakeIpcRenderer();
    const bridge = createHostBridge(ipc);
    const manifest = {
      id: 'sample-plugin',
      name: 'Sample',
      version: '1.0.0',
      entry: 'index.js',
    };
    const archive = new Uint8Array([1, 2, 3]);
    const tarOptions = {
      stripComponents: 1,
      installSource: { type: 'url', url: 'https://example.test/a.tgz' },
    };
    ipc.invokeResult = { id: 'sample-plugin' };

    await bridge.plugins?.installTarGz(manifest, archive);
    expect(ipc.invokeCalls[0]).toEqual({
      channel: 'typetree:plugins:installTarGz',
      args: [manifest, archive],
    });
    await bridge.plugins?.installTarGz(manifest, archive, tarOptions);
    expect(ipc.invokeCalls[1]).toEqual({
      channel: 'typetree:plugins:installTarGz',
      args: [manifest, archive, tarOptions],
    });

    await bridge.plugins?.installLocalDir('/tmp/local-plugin');
    expect(ipc.invokeCalls[2]).toEqual({
      channel: 'typetree:plugins:installLocalDir',
      args: ['/tmp/local-plugin'],
    });

    ipc.invokeResult = { enabled: ['a'] };
    await expect(bridge.plugins?.loadState()).resolves.toEqual({
      enabled: ['a'],
    });
    expect(ipc.invokeCalls[3]).toEqual({
      channel: 'typetree:plugins:loadState',
      args: [],
    });
    ipc.invokeResult = null;
    await expect(bridge.plugins?.loadState()).resolves.toBeNull();

    ipc.invokeResult = undefined;
    await bridge.plugins?.saveState({ enabled: ['b'] });
    expect(ipc.invokeCalls[5]).toEqual({
      channel: 'typetree:plugins:saveState',
      args: [{ enabled: ['b'] }],
    });
  });

  it('watches local plugin folders, filters by plugin id, and unsubscribes', async () => {
    const ipc = new FakeIpcRenderer();
    ipc.invokeResult = 'local-watch-1';
    const bridge = createHostBridge(ipc);
    const changes: Array<{ readonly pluginId: string; readonly path: string }> =
      [];

    const dispose = bridge.plugins?.watchLocal(
      'sample-plugin',
      '/tmp/local-plugin',
      (change) => {
        changes.push(change);
      },
    );
    expect(ipc.invokeCalls[0]).toEqual({
      channel: 'typetree:plugins:watchLocal',
      args: ['sample-plugin', '/tmp/local-plugin'],
    });
    await Promise.resolve();
    await Promise.resolve();

    ipc.emit('typetree:plugins:localChange', {
      pluginId: 'sample-plugin',
      path: 'index.ts',
    });
    ipc.emit('typetree:plugins:localChange', {
      pluginId: 'other-plugin',
      path: 'ignored.ts',
    });
    ipc.emit('typetree:plugins:localChange', 'invalid');
    expect(changes).toEqual([
      { pluginId: 'sample-plugin', path: 'index.ts' },
    ]);

    dispose?.();
    expect(ipc.listenerCount('typetree:plugins:localChange')).toBe(0);
    expect(ipc.invokeCalls[1]).toEqual({
      channel: 'typetree:plugins:unwatchLocal',
      args: ['local-watch-1'],
    });
    ipc.emit('typetree:plugins:localChange', {
      pluginId: 'sample-plugin',
      path: 'after-dispose.ts',
    });
    expect(changes).toHaveLength(1);
  });

  it('exposes high-privilege host fs, proc, and net bridges', async () => {
    const ipc = new FakeIpcRenderer();
    const bridge = createHostBridge(ipc);

    ipc.invokeResult = new Uint8Array([1, 2, 3]);
    await expect(bridge.host.fs.readFile('/tmp/a.bin')).resolves.toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(ipc.invokeCalls[0]).toEqual({
      channel: 'typetree:host:fs:read',
      args: ['/tmp/a.bin'],
    });

    ipc.invokeResult = undefined;
    await bridge.host.fs.writeFile('/tmp/a.txt', 'hello');
    expect(ipc.invokeCalls[1]).toEqual({
      channel: 'typetree:host:fs:write',
      args: ['/tmp/a.txt', 'hello'],
    });
    await bridge.host.fs.writeFile('/tmp/a.bin', new Uint8Array([4, 5]));
    expect(ipc.invokeCalls[2]).toEqual({
      channel: 'typetree:host:fs:write',
      args: ['/tmp/a.bin', new Uint8Array([4, 5])],
    });

    ipc.invokeResult = {
      exists: true,
      isFile: false,
      isDirectory: true,
      size: 0,
      mtimeMs: 123,
    };
    await expect(bridge.host.fs.stat('/tmp')).resolves.toEqual({
      exists: true,
      isFile: false,
      isDirectory: true,
      size: 0,
      mtimeMs: 123,
    });
    expect(ipc.invokeCalls[3]).toEqual({
      channel: 'typetree:host:fs:stat',
      args: ['/tmp'],
    });

    ipc.invokeResult = [{ name: 'a.txt', isFile: true, isDirectory: false }];
    await expect(bridge.host.fs.readdir('/tmp')).resolves.toEqual([
      { name: 'a.txt', isFile: true, isDirectory: false },
    ]);
    expect(ipc.invokeCalls[4]).toEqual({
      channel: 'typetree:host:fs:readdir',
      args: ['/tmp'],
    });

    ipc.invokeResult = undefined;
    await bridge.host.fs.mkdir('/tmp/new', { recursive: true });
    expect(ipc.invokeCalls[5]).toEqual({
      channel: 'typetree:host:fs:mkdir',
      args: ['/tmp/new', { recursive: true }],
    });
    await bridge.host.fs.rm('/tmp/new', { recursive: true, force: true });
    expect(ipc.invokeCalls[6]).toEqual({
      channel: 'typetree:host:fs:rm',
      args: ['/tmp/new', { recursive: true, force: true }],
    });

    ipc.invokeResult = {
      exitCode: 0,
      signal: null,
      stdout: 'out',
      stderr: 'err',
    };
    await expect(
      bridge.host.proc.exec('echo', { args: ['hi'], timeoutMs: 1000 }),
    ).resolves.toEqual({
      exitCode: 0,
      signal: null,
      stdout: 'out',
      stderr: 'err',
    });
    expect(ipc.invokeCalls[7]).toEqual({
      channel: 'typetree:host:proc:exec',
      args: ['echo', { args: ['hi'], timeoutMs: 1000 }],
    });

    const bodyJson = JSON.stringify({ ok: true });
    ipc.invokeResult = {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(bodyJson, 'utf8').toString('base64'),
    };
    const response = await bridge.host.net.fetch('https://example.test', {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    expect(ipc.invokeCalls[8]).toEqual({
      channel: 'typetree:host:net:fetch',
      args: [
        {
          url: 'https://example.test',
          options: {
            method: 'GET',
            headers: { accept: 'application/json' },
          },
        },
      ],
    });
    expect(response.status).toBe(200);
    expect(response.statusText).toBe('OK');
    expect(response.headers['content-type']).toBe('application/json');
    expect(new TextDecoder().decode(response.body)).toBe(bodyJson);
    expect(response.text()).toBe(bodyJson);
    expect(response.json()).toEqual({ ok: true });
  });

  it('forwards crash-safe WAL append, read, and truncate IPC calls', async () => {
    const ipc = new FakeIpcRenderer();
    const bridge = createHostBridge(ipc);
    const record = {
      seq: 1,
      type: 'dispatch',
      forwardSteps: [],
      viewEffects: [],
      selectionBefore: null,
      selectionAfter: null,
      label: 'edit',
    };

    ipc.invokeResult = undefined;
    await bridge.wal.append('doc-key', record);
    expect(ipc.invokeCalls[0]).toEqual({
      channel: 'typetree:wal:append',
      args: ['doc-key', record],
    });

    ipc.invokeResult = {
      records: [record],
      skippedCorruptLines: 2,
    };
    await expect(bridge.wal.read('doc-key')).resolves.toEqual({
      records: [record],
      skippedCorruptLines: 2,
    });
    expect(ipc.invokeCalls[1]).toEqual({
      channel: 'typetree:wal:read',
      args: ['doc-key'],
    });

    ipc.invokeResult = undefined;
    await bridge.wal.truncate('doc-key');
    expect(ipc.invokeCalls[2]).toEqual({
      channel: 'typetree:wal:truncate',
      args: ['doc-key'],
    });
  });
});
