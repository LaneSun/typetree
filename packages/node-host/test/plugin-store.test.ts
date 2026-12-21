import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLocalPluginStore,
  extractTarGz,
  type LocalPluginManifest,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'typetree-plugin-store-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0, tempDirs.length);
  await Promise.all(
    dirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(Buffer.compare(Buffer.from(actual), Buffer.from(expected))).toBe(0);
}

function makeManifest(
  id: string,
  overrides: Partial<LocalPluginManifest> = {},
): LocalPluginManifest {
  return {
    id,
    name: 'Test Plugin',
    version: '1.0.0',
    entry: 'index.js',
    ...overrides,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function writeAscii(
  target: Uint8Array,
  offset: number,
  text: string,
): void {
  for (let index = 0; index < text.length; index++) {
    target[offset + index] = text.charCodeAt(index) & 0xff;
  }
}

function writeOctalField(
  target: Uint8Array,
  offset: number,
  length: number,
  value: number,
): void {
  const digits = value
    .toString(8)
    .padStart(length - 1, '0')
    .slice(-(length - 1));
  writeAscii(target, offset, digits);
  target[offset + length - 1] = 0;
}

function buildTarHeader(
  name: string,
  size: number,
  typeFlag = '0',
  prefix = '',
): Uint8Array {
  const header = new Uint8Array(512);
  const nameBytes = Buffer.from(name, 'utf8');
  header.set(nameBytes.subarray(0, 100), 0);
  writeAscii(header, 100, '0000644\0');
  writeAscii(header, 108, '0000000\0');
  writeAscii(header, 116, '0000000\0');
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = typeFlag.charCodeAt(0) & 0xff;
  writeAscii(header, 257, 'ustar\0');
  writeAscii(header, 263, '00');
  if (prefix.length > 0) {
    const prefixBytes = Buffer.from(prefix, 'utf8');
    header.set(prefixBytes.subarray(0, 155), 345);
  }
  let checksum = 0;
  for (let index = 0; index < 512; index++) {
    checksum += header[index] ?? 0;
  }
  const checksumText = checksum.toString(8).padStart(6, '0').slice(-6);
  writeAscii(header, 148, checksumText);
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function padTarData(data: Uint8Array): Uint8Array {
  const remainder = data.byteLength % 512;
  if (remainder === 0) return data;
  const padded = new Uint8Array(data.byteLength + (512 - remainder));
  padded.set(data, 0);
  return padded;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string'
    ? new TextEncoder().encode(content)
    : content;
}

function buildStandardTar(
  entries: readonly {
    readonly path: string;
    readonly content: string | Uint8Array;
  }[],
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    const data = toBytes(entry.content);
    chunks.push(buildTarHeader(entry.path, data.byteLength, '0'));
    chunks.push(padTarData(data));
  }
  chunks.push(new Uint8Array(1024));
  return concatChunks(chunks);
}

function buildGnuLongLinkTar(
  longPath: string,
  content: string | Uint8Array,
): Uint8Array {
  const linkData = toBytes(`${longPath}\0`);
  const fileData = toBytes(content);
  return concatChunks([
    buildTarHeader('././@LongLink', linkData.byteLength, 'L'),
    padTarData(linkData),
    buildTarHeader('truncated-placeholder', fileData.byteLength, '0'),
    padTarData(fileData),
    new Uint8Array(1024),
  ]);
}

function buildPaxRecord(key: string, value: string): Buffer {
  const body = Buffer.from(` ${key}=${value}\n`, 'utf8');
  let length = body.byteLength + 1;
  while (String(length).length + body.byteLength !== length) {
    length = String(length).length + body.byteLength;
  }
  return Buffer.concat([Buffer.from(String(length), 'ascii'), body]);
}

function buildPaxTar(
  path: string,
  content: Uint8Array,
): Uint8Array {
  const paxData = Buffer.concat([
    buildPaxRecord('path', path),
    buildPaxRecord('size', String(content.byteLength)),
  ]);
  const paxBytes = new Uint8Array(
    paxData.buffer,
    paxData.byteOffset,
    paxData.byteLength,
  );
  return concatChunks([
    buildTarHeader('PaxHeaders/file', paxBytes.byteLength, 'x'),
    padTarData(paxBytes),
    buildTarHeader('fallback-name', content.byteLength, '0'),
    padTarData(content),
    new Uint8Array(1024),
  ]);
}

async function listStagingLeftovers(pluginsDir: string): Promise<string[]> {
  const entries = await readdir(pluginsDir);
  return entries.filter(
    (entry) =>
      entry.endsWith('.tmp') ||
      entry.startsWith('.stage-') ||
      entry.startsWith('.tmp'),
  );
}

describe('createLocalPluginStore', () => {
  it('installs files atomically, lists/gets, reads bytes, updates preserving installedAt, and removes', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    expect(store.rootDir).toBe(resolve(rootDir));

    const manifest = makeManifest('plugin-json', {
      description: 'JSON plugin',
    });
    const binary = new Uint8Array([0, 1, 2, 3, 254, 255, 10, 13]);
    const entry = await store.installFiles(manifest, {
      'package.json': JSON.stringify({ name: 'plugin-json' }),
      'index.js': 'export const answer = 42;\n',
      'assets/data.bin': binary,
    });

    expect(entry.id).toBe('plugin-json');
    expect(entry.dirName).toBe('plugin-json');
    expect(entry.manifest.name).toBe('Test Plugin');
    expect(entry.installedAt).toBeGreaterThan(0);
    expect(entry.updatedAt).toBeGreaterThanOrEqual(entry.installedAt);

    const listed = await store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe('plugin-json');
    expect(listed[0]?.manifest.description).toBe('JSON plugin');

    const fetched = await store.get('plugin-json');
    expect(fetched?.id).toBe('plugin-json');
    expect(await store.get('does-not-exist')).toBeNull();

    const readEntry = await store.readPluginFile('plugin-json', 'index.js');
    expect(new TextDecoder().decode(readEntry)).toBe(
      'export const answer = 42;\n',
    );
    expectBytesEqual(
      await store.readPluginFile('plugin-json', 'assets/data.bin'),
      binary,
    );
    expect(
      existsSync(store.getPluginEntryPath('plugin-json', 'index.js')),
    ).toBe(true);

    const pluginsDir = join(rootDir, 'plugins');
    expect(await listStagingLeftovers(pluginsDir)).toEqual([]);

    await delay(5);
    const updated = await store.installFiles(
      makeManifest('plugin-json', {
        version: '2.0.0',
        description: 'updated',
      }),
      {
        'index.js': 'export const answer = 43;\n',
        'styles.css': 'body { color: red; }\n',
      },
    );
    expect(updated.manifest.version).toBe('2.0.0');
    expect(updated.installedAt).toBe(entry.installedAt);
    expect(updated.updatedAt).toBeGreaterThanOrEqual(entry.installedAt);
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('plugin-json', 'index.js'),
      ),
    ).toBe('export const answer = 43;\n');
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('plugin-json', 'styles.css'),
      ),
    ).toContain('color: red');
    // Old files from the previous version are gone after the directory swap.
    await expect(
      store.readPluginFile('plugin-json', 'assets/data.bin'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await listStagingLeftovers(pluginsDir)).toEqual([]);

    expect(await store.remove('plugin-json')).toBe(true);
    expect(await store.remove('plugin-json')).toBe(false);
    expect(await store.list()).toEqual([]);
    expect(await store.get('plugin-json')).toBeNull();
    expect(existsSync(store.getPluginDir('plugin-json'))).toBe(false);
    expect(await listStagingLeftovers(pluginsDir)).toEqual([]);
  });

  it('supports scoped and unscoped plugin ids with collision-free directories', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const scopedId = '@typetree/plugin-csv';
    const unscopedId = 'my-plugin';

    const scoped = await store.installFiles(makeManifest(scopedId), {
      'index.js': 'scoped',
    });
    const unscoped = await store.installFiles(makeManifest(unscopedId), {
      'index.js': 'unscoped',
    });

    expect(scoped.dirName).toBe(encodeURIComponent(scopedId));
    expect(scoped.dirName).not.toBe(unscoped.dirName);
    expect(store.getPluginDir(scopedId)).toBe(
      join(resolve(rootDir), 'plugins', encodeURIComponent(scopedId)),
    );
    expect(new TextDecoder().decode(await store.readPluginFile(scopedId, 'index.js'))).toBe(
      'scoped',
    );
    expect(
      new TextDecoder().decode(
        await store.readPluginFile(unscopedId, 'index.js'),
      ),
    ).toBe('unscoped');

    const listed = await store.list();
    expect(listed.map((item) => item.id).sort()).toEqual(
      [scopedId, unscopedId].sort(),
    );
    expect(await store.remove(scopedId)).toBe(true);
    expect(await store.remove(unscopedId)).toBe(true);
  });

  it('accepts ReadonlyMap file collections', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const files = new Map<string, string | Uint8Array>([
      ['index.js', 'map-entry'],
      ['nested/bytes.bin', new Uint8Array([1, 2, 3])],
    ]);
    await store.installFiles(makeManifest('map-plugin'), files);
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('map-plugin', 'index.js'),
      ),
    ).toBe('map-entry');
    expectBytesEqual(
      await store.readPluginFile('map-plugin', 'nested/bytes.bin'),
      new Uint8Array([1, 2, 3]),
    );
  });

  it('rejects invalid plugin ids and path traversal in entry paths and file names', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);

    expect(() => store.getPluginDir('../evil')).toThrow();
    expect(() => store.getPluginDir('a\\b')).toThrow();
    expect(() => store.getPluginDir('')).toThrow();
    expect(() => store.getPluginDir('has space')).toThrow();
    expect(() => store.getPluginDir('@scope/../evil')).toThrow();
    expect(() => store.getPluginEntryPath('plugin', '')).toThrow();
    expect(() => store.getPluginEntryPath('plugin', '../escape.js')).toThrow();
    expect(() => store.getPluginEntryPath('plugin', '/etc/passwd')).toThrow();
    expect(() =>
      store.getPluginEntryPath('plugin', 'C:/Windows/system32'),
    ).toThrow();
    expect(() =>
      store.getPluginEntryPath('plugin', 'sub/../../escape.js'),
    ).toThrow();
    expect(() =>
      store.getPluginEntryPath('plugin', 'sub\\escape.js'),
    ).toThrow();
    await expect(store.get('../evil')).rejects.toThrow();

    const invalidFiles = [
      '../escape.js',
      '/etc/passwd',
      'sub/../../escape.js',
      'C:/evil.js',
      'sub\\evil.js',
      '',
    ];
    for (const [index, badPath] of invalidFiles.entries()) {
      const id = `bad-path-${index}`;
      await expect(
        store.installFiles(makeManifest(id), { [badPath]: 'payload' }),
      ).rejects.toThrow();
    }
    expect(await store.list()).toEqual([]);
    expect(existsSync(join(rootDir, 'escape.js'))).toBe(false);
    expect(existsSync(join(rootDir, 'plugins', 'escape.js'))).toBe(false);

    await expect(
      store.installFiles(makeManifest('../evil'), { 'index.js': 'x' }),
    ).rejects.toThrow();
    await expect(
      store.installFiles(makeManifest('ok', { entry: '../evil.js' }), {
        'index.js': 'x',
      }),
    ).rejects.toThrow();
    await expect(
      store.installFiles(
        makeManifest('ok', { name: '' }),
        { 'index.js': 'x' },
      ),
    ).rejects.toThrow();
  });

  it('prevents symlink escapes when reading plugin files', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const secretPath = join(rootDir, 'outside-secret.txt');
    await writeFile(secretPath, 'top secret', 'utf8');

    await store.installFiles(makeManifest('symlink-plugin'), {
      'index.js': 'safe',
    });
    const pluginDir = store.getPluginDir('symlink-plugin');
    await symlink(secretPath, join(pluginDir, 'leak.txt'));

    await expect(
      store.readPluginFile('symlink-plugin', 'leak.txt'),
    ).rejects.toThrow(/escapes/i);
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('symlink-plugin', 'index.js'),
      ),
    ).toBe('safe');
  });

  it('persists optional installSource metadata across list/get/update', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const installSource = {
      type: 'npm',
      packageName: 'demo-plugin',
      version: '1.0.0',
      registry: 'https://registry.npmjs.org',
    };
    const entry = await store.installFiles(
      makeManifest('npm-plugin', { installSource }),
      { 'index.js': 'export default 1;' },
    );
    expect(entry.installSource).toEqual(installSource);
    expect((await store.list())[0]?.installSource).toEqual(installSource);
    expect((await store.get('npm-plugin'))?.installSource).toEqual(installSource);

    const registryRaw = await readFile(
      join(rootDir, 'plugins', 'registry.json'),
      'utf8',
    );
    const registry = JSON.parse(registryRaw) as {
      plugins: Array<{ id: string; installSource?: Record<string, unknown> }>;
    };
    expect(registry.plugins[0]?.installSource).toEqual(installSource);

    const updatedSource = {
      type: 'github',
      owner: 'typetree',
      repo: 'demo-plugin',
      ref: 'main',
    };
    const updated = await store.installFiles(
      makeManifest('npm-plugin', {
        version: '2.0.0',
        __installSource: updatedSource,
      }),
      { 'index.js': 'export default 2;' },
    );
    expect(updated.installSource).toEqual(updatedSource);
    expect((await store.get('npm-plugin'))?.installSource).toEqual(updatedSource);

    const preserved = await store.installFiles(
      makeManifest('npm-plugin', { version: '2.0.1' }),
      { 'index.js': 'export default 3;' },
    );
    expect(preserved.installSource).toEqual(updatedSource);
  });

  it('accepts installSource through install options and legacy registries without it', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const source = {
      type: 'url',
      url: 'https://example.com/plugin.tgz',
    };
    const entry = await store.installFiles(
      makeManifest('url-plugin'),
      { 'index.js': 'url' },
      { installSource: source },
    );
    expect(entry.installSource).toEqual(source);

    const explicitTar = gzipSync(
      buildStandardTar([{ path: 'index.js', content: 'tarred' }]),
    );
    const tarSource = {
      type: 'index',
      catalogId: 'typetree/index-plugin',
    };
    const tarEntry = await store.installTarGz(
      makeManifest('tar-plugin'),
      explicitTar,
      { installSource: tarSource },
    );
    expect(tarEntry.installSource).toEqual(tarSource);
    expect((await store.get('tar-plugin'))?.installSource).toEqual(tarSource);

    // schemaVersion 1 registries that omit installSource still load cleanly.
    const registryPath = join(rootDir, 'plugins', 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      schemaVersion: number;
      plugins: Array<Record<string, unknown>>;
    };
    for (const plugin of registry.plugins) delete plugin.installSource;
    await writeFile(registryPath, JSON.stringify(registry, null, 2), 'utf8');
    const listed = await store.list();
    expect(listed).toHaveLength(2);
    expect(listed.every((plugin) => plugin.installSource === undefined)).toBe(
      true,
    );
    expect((await store.get('url-plugin'))?.installSource).toBeUndefined();
  });

  it('serializes concurrent writes without corrupting registry.json', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5'];
    const entries = await Promise.all(
      ids.map((id) =>
        store.installFiles(makeManifest(id), { 'index.js': `content-${id}` }),
      ),
    );
    expect(entries).toHaveLength(ids.length);
    const listed = await store.list();
    expect(listed.map((entry) => entry.id).sort()).toEqual([...ids].sort());

    const removed = await Promise.all(ids.map((id) => store.remove(id)));
    expect(removed).toEqual([true, true, true, true, true]);
    expect(await store.list()).toEqual([]);
    expect(await listStagingLeftovers(join(rootDir, 'plugins'))).toEqual([]);
  });
});

describe('extractTarGz', () => {
  it('extracts nested POSIX ustar files with exact bytes', () => {
    const binary = new Uint8Array([0, 1, 2, 3, 254, 255, 10, 13, 42]);
    const tar = buildStandardTar([
      { path: 'package.json', content: '{"name":"demo"}' },
      { path: 'lib/index.js', content: 'export const x = 1;\n' },
      { path: 'lib/nested/deep.bin', content: binary },
    ]);
    const extracted = extractTarGz(gzipSync(tar));

    expect([...extracted.keys()].sort()).toEqual([
      'lib/index.js',
      'lib/nested/deep.bin',
      'package.json',
    ]);
    expect(new TextDecoder().decode(extracted.get('package.json')!)).toBe(
      '{"name":"demo"}',
    );
    expect(new TextDecoder().decode(extracted.get('lib/index.js')!)).toBe(
      'export const x = 1;\n',
    );
    expectBytesEqual(extracted.get('lib/nested/deep.bin')!, binary);
  });

  it('supports GNU LongLink paths longer than 100 bytes', () => {
    const longPath = `nested/${'a'.repeat(120)}/deep-file.js`;
    expect(longPath.length).toBeGreaterThan(100);
    const content = 'export const long = true;\n';
    const extracted = extractTarGz(
      gzipSync(buildGnuLongLinkTar(longPath, content)),
    );
    expect(extracted.size).toBe(1);
    expect(new TextDecoder().decode(extracted.get(longPath)!)).toBe(content);
  });

  it('supports PAX extended headers for path and size', () => {
    const longPath = `pax/${'b'.repeat(130)}/file.bin`;
    const content = new Uint8Array([9, 8, 7, 6, 5]);
    const extracted = extractTarGz(gzipSync(buildPaxTar(longPath, content)));
    expectBytesEqual(extracted.get(longPath)!, content);
  });

  it('strips leading ./ and / and supports ustar prefix', () => {
    const prefixHeader = buildTarHeader('leaf.txt', 4, '0', 'some/long');
    const prefixTar = concatChunks([
      buildTarHeader('./dot-file.txt', 3, '0'),
      padTarData(toBytes('dot')),
      buildTarHeader('/slash-file.txt', 5, '0'),
      padTarData(toBytes('slash')),
      prefixHeader,
      padTarData(toBytes('leaf')),
      new Uint8Array(1024),
    ]);
    const extracted = extractTarGz(gzipSync(prefixTar));
    expect(new Set(extracted.keys())).toEqual(
      new Set(['dot-file.txt', 'slash-file.txt', 'some/long/leaf.txt']),
    );
    expect(new TextDecoder().decode(extracted.get('dot-file.txt')!)).toBe('dot');
    expect(new TextDecoder().decode(extracted.get('slash-file.txt')!)).toBe(
      'slash',
    );
    expect(
      new TextDecoder().decode(extracted.get('some/long/leaf.txt')!),
    ).toBe('leaf');
  });

  it('rejects tar-slip entries, bad checksums, and truncated archives', () => {
    const slipTar = buildStandardTar([
      { path: '../evil.txt', content: 'nope' },
    ]);
    expect(() => extractTarGz(gzipSync(slipTar))).toThrow(/escapes/i);

    const backslashTar = buildStandardTar([
      { path: 'a\\b.txt', content: 'nope' },
    ]);
    expect(() => extractTarGz(gzipSync(backslashTar))).toThrow(/backslash/i);

    const driveTar = buildStandardTar([
      { path: 'C:/evil.txt', content: 'nope' },
    ]);
    expect(() => extractTarGz(gzipSync(driveTar))).toThrow(/drive/i);

    const goodTar = buildStandardTar([
      { path: 'file.txt', content: 'hello' },
    ]);
    const corrupted = new Uint8Array(goodTar);
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    expect(() => extractTarGz(gzipSync(corrupted))).toThrow(/checksum/i);

    const truncated = concatChunks([
      buildTarHeader('file.txt', 100, '0'),
      new Uint8Array(10),
    ]);
    expect(() => extractTarGz(gzipSync(truncated))).toThrow(/truncated/i);
  });

  it('supports GNU base-256 encoded sizes', () => {
    const content = new TextEncoder().encode('base-256-content');
    const header = buildTarHeader('big.txt', content.byteLength, '0');
    // Overwrite the octal size field with a GNU base-256 encoded value.
    header.fill(0, 124, 136);
    header[124] = 0x80;
    let value = content.byteLength;
    for (let index = 135; index >= 125 && value > 0; index--) {
      header[index] = value & 0xff;
      value = Math.floor(value / 256);
    }
    header.fill(0x20, 148, 156);
    let checksum = 0;
    for (let index = 0; index < 512; index++) {
      const byte =
        index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0);
      checksum += byte;
    }
    writeAscii(header, 148, checksum.toString(8).padStart(6, '0').slice(-6));
    header[154] = 0;
    header[155] = 0x20;

    const tar = concatChunks([
      header,
      padTarData(content),
      new Uint8Array(1024),
    ]);
    const extracted = extractTarGz(gzipSync(tar));
    expectBytesEqual(extracted.get('big.txt')!, content);
  });
});

describe('installTarGz', () => {
  it('auto-strips the npm package/ prefix', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const binary = new Uint8Array([7, 8, 9, 10]);
    const tar = buildStandardTar([
      { path: 'package/package.json', content: '{"name":"demo"}' },
      { path: 'package/lib/index.js', content: 'export default 1;\n' },
      { path: 'package/assets/data.bin', content: binary },
    ]);
    const entry = await store.installTarGz(makeManifest('tarball-plugin'), gzipSync(tar));
    expect(entry.id).toBe('tarball-plugin');
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('tarball-plugin', 'lib/index.js'),
      ),
    ).toBe('export default 1;\n');
    expectBytesEqual(
      await store.readPluginFile('tarball-plugin', 'assets/data.bin'),
      binary,
    );
    await expect(
      store.readPluginFile('tarball-plugin', 'package/lib/index.js'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await listStagingLeftovers(join(rootDir, 'plugins'))).toEqual([]);
  });

  it('supports explicit stripComponents and leaves non-package archives intact', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const explicitTar = gzipSync(
      buildStandardTar([
        { path: 'root/sub/index.js', content: 'explicit' },
      ]),
    );
    await store.installTarGz(makeManifest('strip-two'), explicitTar, {
      stripComponents: 2,
    });
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('strip-two', 'index.js'),
      ),
    ).toBe('explicit');

    const plainTar = gzipSync(
      buildStandardTar([{ path: 'index.js', content: 'plain' }]),
    );
    await store.installTarGz(makeManifest('plain'), plainTar);
    expect(
      new TextDecoder().decode(await store.readPluginFile('plain', 'index.js')),
    ).toBe('plain');

    await expect(
      store.installTarGz(makeManifest('bad-strip'), explicitTar, {
        stripComponents: -1,
      }),
    ).rejects.toThrow();
  });
});

describe('registry state and local directory installs', () => {
  it('persists registry state across install/update/remove and preserves plugins across writeState', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);

    expect(await store.readState()).toBeNull();
    const initialState = {
      schema: 1,
      enabled: ['plugin-a'],
      preferences: { nested: true },
    };
    await store.writeState(initialState);
    expect(await store.readState()).toEqual(initialState);

    await store.installFiles(makeManifest('state-plugin'), {
      'index.js': 'export default 1;',
    });
    expect(await store.readState()).toEqual(initialState);

    const updatedState = { schema: 1, enabled: ['plugin-a', 'state-plugin'] };
    await store.writeState(updatedState);
    expect((await store.list()).map((entry) => entry.id)).toEqual([
      'state-plugin',
    ]);
    expect(await store.readState()).toEqual(updatedState);

    await store.installFiles(
      makeManifest('state-plugin', { version: '2.0.0' }),
      { 'index.js': 'export default 2;' },
    );
    expect(await store.readState()).toEqual(updatedState);

    expect(await store.remove('state-plugin')).toBe(true);
    expect(await store.readState()).toEqual(updatedState);

    const registry = JSON.parse(
      await readFile(join(rootDir, 'plugins', 'registry.json'), 'utf8'),
    ) as { state?: Record<string, unknown>; plugins: unknown[] };
    expect(registry.state).toEqual(updatedState);
    expect(registry.plugins).toEqual([]);
  });

  it('bundles a local TypeScript directory with relative imports while preserving assets', async () => {
    const rootDir = await makeTempDir();
    const pluginDir = join(rootDir, 'local-source');
    await mkdir(join(pluginDir, 'src'), { recursive: true });
    await mkdir(join(pluginDir, 'assets'), { recursive: true });
    await writeFile(
      join(pluginDir, 'typetree-plugin.json'),
      JSON.stringify({
        id: '@scope/local-plugin',
        name: 'Local Plugin',
        version: '1.2.3',
        description: 'local dev plugin',
        entry: './src/index.ts',
        runtime: 'browser',
        contributes: { commands: ['local.hello'] },
      }),
      'utf8',
    );
    await writeFile(
      join(pluginDir, 'src', 'helper.ts'),
      'export const answer: number = 42;\n',
      'utf8',
    );
    await writeFile(
      join(pluginDir, 'src', 'index.ts'),
      [
        "import { answer } from './helper.js';",
        "import { defineExtension } from '@typetree/plugin-sdk';",
        'export default defineExtension({',
        "  id: 'local-plugin',",
        '  activate(api) {',
        '    return answer;',
        '  },',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(pluginDir, 'assets', 'data.bin'),
      new Uint8Array([1, 2, 3]),
    );
    await writeFile(join(pluginDir, 'styles.css'), 'body {}', 'utf8');
    await writeFile(
      join(pluginDir, 'plugin.wasm'),
      new Uint8Array([0, 97, 115, 109]),
    );

    const storeRoot = join(rootDir, 'store');
    const store = createLocalPluginStore(storeRoot);
    const entry = await store.installLocalDir(pluginDir);

    expect(entry.id).toBe('@scope/local-plugin');
    expect(entry.manifest.entry).toBe('index.js');
    expect(entry.manifest.name).toBe('Local Plugin');
    expect(entry.manifest.version).toBe('1.2.3');
    expect(entry.manifest.description).toBe('local dev plugin');
    expect(entry.manifest.runtime).toBe('browser');
    expect(entry.manifest.contributes).toEqual({
      commands: ['local.hello'],
    });
    expect(entry.installSource).toEqual({
      type: 'local',
      path: resolve(pluginDir),
    });

    const bundled = new TextDecoder().decode(
      await store.readPluginFile('@scope/local-plugin', 'index.js'),
    );
    expect(bundled).toContain('@typetree/plugin-sdk');
    expect(bundled).toContain('42');
    expect(bundled).not.toContain("from './helper");
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('@scope/local-plugin', 'styles.css'),
      ),
    ).toBe('body {}');
    expectBytesEqual(
      await store.readPluginFile('@scope/local-plugin', 'assets/data.bin'),
      new Uint8Array([1, 2, 3]),
    );
    expectBytesEqual(
      await store.readPluginFile('@scope/local-plugin', 'plugin.wasm'),
      new Uint8Array([0, 97, 115, 109]),
    );
    await expect(
      store.readPluginFile('@scope/local-plugin', 'src/index.ts'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await listStagingLeftovers(join(storeRoot, 'plugins'))).toEqual([]);
  });

  it('falls back to copying files when local bundling fails and reads package.json manifests', async () => {
    const rootDir = await makeTempDir();
    const pluginDir = join(rootDir, 'pkg-fallback');
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, 'package.json'),
      JSON.stringify({
        name: 'pkg-fallback',
        version: '2.0.0',
        main: 'index.js',
      }),
      'utf8',
    );
    await writeFile(
      join(pluginDir, 'index.js'),
      "import './missing.js';\nexport default 1;\n",
      'utf8',
    );
    await writeFile(join(pluginDir, 'extra.js'), 'export const extra = 1;\n', 'utf8');

    const store = createLocalPluginStore(join(rootDir, 'store'));
    const entry = await store.installLocalDir(pluginDir);
    expect(entry.id).toBe('pkg-fallback');
    expect(entry.manifest.name).toBe('pkg-fallback');
    expect(entry.manifest.version).toBe('2.0.0');
    expect(entry.manifest.entry).toBe('index.js');
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('pkg-fallback', 'index.js'),
      ),
    ).toContain("import './missing.js'");
    expect(
      new TextDecoder().decode(
        await store.readPluginFile('pkg-fallback', 'extra.js'),
      ),
    ).toBe('export const extra = 1;\n');
  });

  it('bundles multi-module tarball plugins into a self-contained index.js while keeping assets', async () => {
    const rootDir = await makeTempDir();
    const store = createLocalPluginStore(rootDir);
    const tar = buildStandardTar([
      {
        path: 'package/typetree-plugin.json',
        content: JSON.stringify({
          id: 'multi-tar',
          name: 'Multi',
          version: '1.0.0',
          entry: 'index.js',
        }),
      },
      {
        path: 'package/index.js',
        content:
          "import { helper } from './helper.js';\nexport const value = helper();\n",
      },
      {
        path: 'package/helper.js',
        content: "export function helper() { return 'bundled-helper'; }\n",
      },
      {
        path: 'package/asset.wasm',
        content: new Uint8Array([0, 97, 115, 109]),
      },
    ]);
    const entry = await store.installTarGz(
      makeManifest('multi-tar'),
      gzipSync(tar),
    );
    expect(entry.manifest.entry).toBe('index.js');
    const code = new TextDecoder().decode(
      await store.readPluginFile('multi-tar', 'index.js'),
    );
    expect(code).toContain('bundled-helper');
    expect(code).not.toContain("from './helper");
    expectBytesEqual(
      await store.readPluginFile('multi-tar', 'asset.wasm'),
      new Uint8Array([0, 97, 115, 109]),
    );
  });
});
