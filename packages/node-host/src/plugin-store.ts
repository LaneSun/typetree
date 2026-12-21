import { randomBytes } from 'node:crypto';
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readFileBytes, writeFileAtomic } from './atomic-fs.js';

export interface LocalPluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly entry: string;
  readonly [key: string]: unknown;
}

export interface LocalPluginEntry {
  readonly id: string;
  readonly manifest: LocalPluginManifest;
  readonly dirName: string;
  readonly installedAt: number;
  readonly updatedAt: number;
  readonly installSource?: Record<string, unknown>;
}

export interface LocalPluginInstallOptions {
  readonly installSource?: Record<string, unknown>;
}

export interface LocalPluginRegistryFile {
  readonly schemaVersion: 1;
  readonly plugins: readonly LocalPluginEntry[];
}

export interface LocalPluginStore {
  readonly rootDir: string;
  list(): Promise<readonly LocalPluginEntry[]>;
  get(id: string): Promise<LocalPluginEntry | null>;
  getPluginDir(id: string): string;
  getPluginEntryPath(id: string, entry: string): string;
  readPluginFile(id: string, relativePath: string): Promise<Uint8Array>;
  installFiles(
    manifest: LocalPluginManifest,
    files:
      | Readonly<Record<string, string | Uint8Array>>
      | ReadonlyMap<string, string | Uint8Array>,
    options?: LocalPluginInstallOptions,
  ): Promise<LocalPluginEntry>;
  installTarGz(
    manifest: LocalPluginManifest,
    tgzBytes: Uint8Array,
    options?: {
      readonly stripComponents?: number;
      readonly installSource?: Record<string, unknown>;
    },
  ): Promise<LocalPluginEntry>;
  remove(id: string): Promise<boolean>;
}

const TAR_BLOCK_SIZE = 512;
const PLUGIN_ID_PATTERN =
  /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

class PluginValidationError extends Error {
  readonly code = 'EINVAL';

  constructor(message: string) {
    super(message);
    this.name = 'PluginValidationError';
  }
}

function validationError(message: string): PluginValidationError {
  return new PluginValidationError(message);
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function decodeUtf8(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('utf8');
}

function readCString(bytes: Uint8Array, start: number, length: number): string {
  const limit = Math.min(start + length, bytes.byteLength);
  let end = start;
  while (end < limit && bytes[end] !== 0) end++;
  if (end <= start) return '';
  return decodeUtf8(bytes.subarray(start, end));
}

function parseTarOctal(
  bytes: Uint8Array,
  start: number,
  length: number,
  label: string,
): number {
  let text = '';
  for (let index = start; index < start + length; index++) {
    const byte = bytes[index] ?? 0;
    if (byte === 0) break;
    text += String.fromCharCode(byte);
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  if (!/^[0-7]+$/.test(trimmed)) {
    throw new Error(`Invalid tar ${label}: ${JSON.stringify(trimmed)}`);
  }
  const value = Number.parseInt(trimmed, 8);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Tar ${label} exceeds the safe integer range`);
  }
  return value;
}

function parseTarSize(tar: Uint8Array, headerOffset: number): number {
  const first = tar[headerOffset + 124] ?? 0;
  if ((first & 0x80) !== 0) {
    if ((first & 0x40) !== 0) {
      throw new Error('Negative tar entry sizes are not supported');
    }
    let value = BigInt(first & 0x7f);
    for (let index = 125; index < 136; index++) {
      value = (value << 8n) | BigInt(tar[headerOffset + index] ?? 0);
    }
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Tar entry size exceeds the safe integer range');
    }
    return Number(value);
  }
  return parseTarOctal(tar, headerOffset + 124, 12, 'entry size');
}

function isZeroBlock(tar: Uint8Array, offset: number): boolean {
  for (let index = 0; index < TAR_BLOCK_SIZE; index++) {
    if ((tar[offset + index] ?? 0) !== 0) return false;
  }
  return true;
}

function parsePaxRecords(data: Uint8Array): Map<string, string> {
  const records = new Map<string, string>();
  let cursor = 0;
  while (cursor < data.byteLength) {
    let space = cursor;
    while (space < data.byteLength && data[space] !== 0x20) space++;
    if (space >= data.byteLength) {
      throw new Error('Invalid PAX header record: missing length separator');
    }
    const lengthText = decodeUtf8(data.subarray(cursor, space));
    if (!/^[0-9]+$/.test(lengthText)) {
      throw new Error('Invalid PAX header record length');
    }
    const recordLength = Number.parseInt(lengthText, 10);
    if (
      !Number.isSafeInteger(recordLength) ||
      recordLength <= 0 ||
      cursor + recordLength > data.byteLength
    ) {
      throw new Error('Invalid PAX header record length');
    }
    const recordEnd = cursor + recordLength;
    let contentEnd = recordEnd;
    if (contentEnd > space && data[contentEnd - 1] === 0x0a) {
      contentEnd--;
    }
    if (contentEnd < space + 1) {
      throw new Error('Invalid PAX header record payload');
    }
    const content = decodeUtf8(data.subarray(space + 1, contentEnd));
    const separator = content.indexOf('=');
    if (separator > 0) {
      records.set(content.slice(0, separator), content.slice(separator + 1));
    }
    cursor = recordEnd;
  }
  return records;
}

function normalizeTarEntryPath(rawPath: string): string {
  if (rawPath.includes('\0')) {
    throw new Error('Tar entry path contains a NUL byte');
  }
  if (rawPath.includes('\\')) {
    throw new Error(`Tar entry path contains a backslash: ${rawPath}`);
  }
  let normalized = rawPath;
  while (normalized.startsWith('./') || normalized.startsWith('/')) {
    normalized = normalized.startsWith('./')
      ? normalized.slice(2)
      : normalized.slice(1);
  }
  if (WINDOWS_DRIVE_PATTERN.test(normalized) || WINDOWS_DRIVE_PATTERN.test(rawPath)) {
    throw new Error(`Tar entry uses an absolute drive prefix: ${rawPath}`);
  }
  const segments: string[] = [];
  for (const segment of normalized.split('/')) {
    if (segment === '..') {
      throw new Error(`Tar entry path escapes the archive root: ${rawPath}`);
    }
    if (segment.length === 0 || segment === '.') continue;
    segments.push(segment);
  }
  return segments.join('/');
}

export function extractTarGz(tgzBytes: Uint8Array): Map<string, Uint8Array> {
  const tar = gunzipSync(Buffer.from(tgzBytes));
  const entries = new Map<string, Uint8Array>();

  let offset = 0;
  let pendingLongName: string | undefined;
  let pendingPax: { path?: string; size?: number } = {};

  while (offset < tar.byteLength) {
    if (offset + TAR_BLOCK_SIZE > tar.byteLength) {
      throw new Error(`Truncated tar archive: incomplete header at offset ${offset}`);
    }
    if (isZeroBlock(tar, offset)) break;

    let checksum = 0;
    for (let index = 0; index < TAR_BLOCK_SIZE; index++) {
      const byte =
        index >= 148 && index < 156 ? 0x20 : (tar[offset + index] ?? 0);
      checksum += byte;
    }
    const storedChecksum = parseTarOctal(
      tar,
      offset + 148,
      8,
      'header checksum',
    );
    if (storedChecksum !== checksum) {
      throw new Error(
        `Invalid tar header checksum at offset ${offset}: expected ${storedChecksum}, computed ${checksum}`,
      );
    }

    const typeFlagByte = tar[offset + 156] ?? 0;
    const typeFlag = typeFlagByte === 0 ? '\0' : String.fromCharCode(typeFlagByte);
    const headerSize = parseTarSize(tar, offset);
    const dataStart = offset + TAR_BLOCK_SIZE;
    if (headerSize > tar.byteLength - dataStart) {
      throw new Error(
        `Truncated tar archive: entry at offset ${offset} declares ${headerSize} bytes but only ${tar.byteLength - dataStart} remain`,
      );
    }

    const headerData = tar.subarray(dataStart, dataStart + headerSize);
    const nextEntryOffset =
      dataStart + Math.ceil(headerSize / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;

    if (typeFlag === 'L') {
      let raw = decodeUtf8(headerData);
      const nullIndex = raw.indexOf('\0');
      if (nullIndex !== -1) raw = raw.slice(0, nullIndex);
      pendingLongName = raw;
      offset = nextEntryOffset;
      continue;
    }

    if (typeFlag === 'x') {
      const records = parsePaxRecords(headerData);
      const paxPath = records.get('path');
      if (paxPath !== undefined) pendingPax.path = paxPath;
      const paxSize = records.get('size');
      if (paxSize !== undefined) {
        if (!/^[0-9]+$/.test(paxSize)) {
          throw new Error('Invalid PAX size value');
        }
        const parsedSize = Number.parseInt(paxSize, 10);
        if (!Number.isSafeInteger(parsedSize)) {
          throw new Error('PAX size exceeds the safe integer range');
        }
        pendingPax.size = parsedSize;
      }
      offset = nextEntryOffset;
      continue;
    }

    if (typeFlag === 'g') {
      offset = nextEntryOffset;
      continue;
    }

    const ustarName = readCString(tar, offset, 100);
    const ustarPrefix = readCString(tar, offset + 345, 155);
    const headerPath =
      ustarPrefix.length > 0 ? `${ustarPrefix}/${ustarName}` : ustarName;
    const effectivePath = pendingPax.path ?? pendingLongName ?? headerPath;
    const effectiveSize = pendingPax.size ?? headerSize;
    pendingLongName = undefined;
    pendingPax = {};

    if (effectiveSize > tar.byteLength - dataStart) {
      throw new Error(
        `Truncated tar archive: entry at offset ${offset} requires ${effectiveSize} data bytes`,
      );
    }

    if (typeFlag === '0' || typeFlag === '\0') {
      const normalizedPath = normalizeTarEntryPath(effectivePath);
      if (normalizedPath.length > 0) {
        const data = new Uint8Array(
          tar.subarray(dataStart, dataStart + effectiveSize),
        );
        entries.set(normalizedPath, data);
      }
    }

    offset = dataStart + Math.ceil(effectiveSize / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
  }

  return entries;
}

function assertValidPluginId(id: string): void {
  if (typeof id !== 'string' || id.length === 0) {
    throw validationError('Plugin id must be a non-empty string');
  }
  if (
    id.includes('\0') ||
    id.includes('\\') ||
    id.includes('..') ||
    /\s/.test(id)
  ) {
    throw validationError(`Invalid plugin id: ${JSON.stringify(id)}`);
  }
  if (!PLUGIN_ID_PATTERN.test(id)) {
    throw validationError(`Invalid plugin id: ${JSON.stringify(id)}`);
  }
  for (const segment of id.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw validationError(`Invalid plugin id: ${JSON.stringify(id)}`);
    }
  }
}

function validateRelativePluginPath(relativePath: string): void {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw validationError('Plugin path must be a non-empty string');
  }
  if (relativePath.includes('\0')) {
    throw validationError('Plugin path must not contain NUL bytes');
  }
  if (relativePath.includes('\\')) {
    throw validationError('Plugin path must not contain backslashes');
  }
  if (isAbsolute(relativePath) || relativePath.startsWith('/')) {
    throw validationError(`Plugin path must be relative: ${relativePath}`);
  }
  if (WINDOWS_DRIVE_PATTERN.test(relativePath)) {
    throw validationError(
      `Plugin path must not use a drive prefix: ${relativePath}`,
    );
  }
  for (const segment of relativePath.split('/')) {
    if (segment === '..') {
      throw validationError(
        `Plugin path must not contain '..' segments: ${relativePath}`,
      );
    }
  }
}

function resolveInsidePluginDir(
  pluginDir: string,
  relativePath: string,
): string {
  validateRelativePluginPath(relativePath);
  const resolvedBase = resolve(pluginDir);
  const resolvedTarget = resolve(resolvedBase, relativePath);
  const rel = relative(resolvedBase, resolvedTarget);
  if (
    rel.length === 0 ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    throw validationError(
      `Plugin path escapes the plugin directory: ${relativePath}`,
    );
  }
  return resolvedTarget;
}

function validateManifest(manifest: LocalPluginManifest): LocalPluginManifest {
  const raw: unknown = manifest;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw validationError('Plugin manifest must be an object');
  }
  const record = raw as Record<string, unknown>;
  const requireField = (field: string): string => {
    const value = record[field];
    if (typeof value !== 'string' || value.length === 0) {
      throw validationError(
        `Plugin manifest ${field} must be a non-empty string`,
      );
    }
    return value;
  };
  const id = requireField('id');
  requireField('name');
  requireField('version');
  const entry = requireField('entry');
  assertValidPluginId(id);
  validateRelativePluginPath(entry);
  if (
    record.description !== undefined &&
    typeof record.description !== 'string'
  ) {
    throw validationError('Plugin manifest description must be a string');
  }
  return manifest;
}

function collectFileEntries(
  files:
    | Readonly<Record<string, string | Uint8Array>>
    | ReadonlyMap<string, string | Uint8Array>,
): Array<readonly [string, string | Uint8Array]> {
  if (files instanceof Map) {
    const entries: Array<readonly [string, string | Uint8Array]> = [];
    const iterator = files.entries() as IterableIterator<
      [string, string | Uint8Array]
    >;
    for (const entry of iterator) {
      entries.push(entry);
    }
    return entries;
  }
  return Object.entries(files);
}

function cloneInstallSource(
  value: unknown,
): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  try {
    const cloned: unknown = JSON.parse(JSON.stringify(value));
    if (typeof cloned === 'object' && cloned !== null && !Array.isArray(cloned)) {
      return cloned as Record<string, unknown>;
    }
  } catch {
    // Fall through to a shallow copy for non-JSON values.
  }
  return { ...(value as Record<string, unknown>) };
}

function resolveInstallSource(
  explicit: Record<string, unknown> | undefined,
  manifest: LocalPluginManifest,
  existing: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const fromOptions = cloneInstallSource(explicit);
  if (fromOptions !== undefined) return fromOptions;
  const manifestRecord = manifest as Record<string, unknown>;
  const fromManifest = cloneInstallSource(manifestRecord.installSource);
  if (fromManifest !== undefined) return fromManifest;
  const fromHidden = cloneInstallSource(manifestRecord.__installSource);
  if (fromHidden !== undefined) return fromHidden;
  return cloneInstallSource(existing);
}

function getRegistryPath(pluginsDir: string): string {
  return join(pluginsDir, 'registry.json');
}

async function readRegistryFile(
  registryPath: string,
): Promise<LocalPluginRegistryFile> {
  let bytes: Uint8Array;
  try {
    bytes = await readFileBytes(registryPath);
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return { schemaVersion: 1, plugins: [] };
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeUtf8(bytes));
  } catch {
    throw new Error(`Invalid plugin registry JSON at ${registryPath}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Invalid plugin registry format at ${registryPath}`);
  }
  const record = parsed as Record<string, unknown>;
  if (record.schemaVersion !== 1 || !Array.isArray(record.plugins)) {
    throw new Error(`Unsupported plugin registry format at ${registryPath}`);
  }
  return {
    schemaVersion: 1,
    plugins: record.plugins as readonly LocalPluginEntry[],
  };
}

async function writeRegistryFile(
  registryPath: string,
  plugins: readonly LocalPluginEntry[],
): Promise<void> {
  const registry: LocalPluginRegistryFile = {
    schemaVersion: 1,
    plugins,
  };
  await writeFileAtomic(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
}

export function createLocalPluginStore(rootDir: string): LocalPluginStore {
  const resolvedRootDir = resolve(rootDir);
  const pluginsDir = join(resolvedRootDir, 'plugins');
  const registryPath = getRegistryPath(pluginsDir);

  let queue: Promise<void> = Promise.resolve();
  const withLock = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const getPluginDir = (id: string): string => {
    assertValidPluginId(id);
    return join(pluginsDir, encodeURIComponent(id));
  };

  const getPluginEntryPath = (id: string, entry: string): string => {
    const pluginDir = getPluginDir(id);
    return resolveInsidePluginDir(pluginDir, entry);
  };

  const installFiles = (
    manifest: LocalPluginManifest,
    files:
      | Readonly<Record<string, string | Uint8Array>>
      | ReadonlyMap<string, string | Uint8Array>,
    options?: LocalPluginInstallOptions,
  ): Promise<LocalPluginEntry> =>
    withLock(async () => {
      const validatedManifest = validateManifest(manifest);
      const fileEntries = collectFileEntries(files);
      const prepared: Array<{
        readonly relativePath: string;
        readonly content: string | Uint8Array;
      }> = [];
      for (const [relativePath, content] of fileEntries) {
        validateRelativePluginPath(relativePath);
        if (typeof content === 'string') {
          prepared.push({ relativePath, content });
        } else if (content instanceof Uint8Array) {
          prepared.push({ relativePath, content });
        } else {
          throw validationError(
            `Plugin file ${JSON.stringify(relativePath)} must be a string or Uint8Array`,
          );
        }
      }

      await mkdir(pluginsDir, { recursive: true });
      const registry = await readRegistryFile(registryPath);
      const existing = registry.plugins.find(
        (plugin) => plugin.id === validatedManifest.id,
      );
      const now = Date.now();
      const installSource = resolveInstallSource(
        options?.installSource,
        validatedManifest,
        existing?.installSource,
      );
      const entry: LocalPluginEntry = {
        id: validatedManifest.id,
        manifest: validatedManifest,
        dirName: encodeURIComponent(validatedManifest.id),
        installedAt: existing?.installedAt ?? now,
        updatedAt: now,
        ...(installSource !== undefined ? { installSource } : {}),
      };

      const finalDir = getPluginDir(validatedManifest.id);
      const suffix = `${process.pid}-${now}-${randomBytes(8).toString('hex')}`;
      const stageDir = join(
        pluginsDir,
        `.stage-${encodeURIComponent(validatedManifest.id)}-${suffix}`,
      );
      const backupDir = join(
        pluginsDir,
        `.stage-backup-${encodeURIComponent(validatedManifest.id)}-${suffix}`,
      );

      let stageActive = false;
      let backupActive = false;
      let installedNew = false;

      try {
        await mkdir(stageDir, { recursive: false });
        stageActive = true;
        for (const file of prepared) {
          const targetPath = resolveInsidePluginDir(
            stageDir,
            file.relativePath,
          );
          await mkdir(dirname(targetPath), { recursive: true });
          await writeFile(targetPath, file.content);
        }

        try {
          await rename(finalDir, backupDir);
          backupActive = true;
        } catch (error) {
          if (getErrorCode(error) !== 'ENOENT') throw error;
        }

        await rename(stageDir, finalDir);
        stageActive = false;
        installedNew = true;

        const nextPlugins = existing
          ? registry.plugins.map((plugin) =>
              plugin.id === entry.id ? entry : plugin,
            )
          : [...registry.plugins, entry];
        await writeRegistryFile(registryPath, nextPlugins);

        if (backupActive) {
          await rm(backupDir, { recursive: true, force: true }).catch(() => {});
          backupActive = false;
        }
        return entry;
      } catch (error) {
        if (installedNew) {
          await rm(finalDir, { recursive: true, force: true }).catch(() => {});
          installedNew = false;
        }
        if (backupActive) {
          await rename(backupDir, finalDir).catch(() => {});
          backupActive = false;
        }
        if (stageActive) {
          await rm(stageDir, { recursive: true, force: true }).catch(() => {});
          stageActive = false;
        }
        throw error;
      }
    });

  const store: LocalPluginStore = {
    rootDir: resolvedRootDir,

    async list(): Promise<readonly LocalPluginEntry[]> {
      const registry = await readRegistryFile(registryPath);
      return registry.plugins;
    },

    async get(id: string): Promise<LocalPluginEntry | null> {
      assertValidPluginId(id);
      const registry = await readRegistryFile(registryPath);
      return registry.plugins.find((plugin) => plugin.id === id) ?? null;
    },

    getPluginDir,

    getPluginEntryPath,

    async readPluginFile(
      id: string,
      relativePath: string,
    ): Promise<Uint8Array> {
      const pluginDir = getPluginDir(id);
      const targetPath = getPluginEntryPath(id, relativePath);
      const realPluginDir = await realpath(pluginDir);
      const realTargetPath = await realpath(targetPath);
      const rel = relative(realPluginDir, realTargetPath);
      if (
        rel.length === 0 ||
        rel === '..' ||
        rel.startsWith('..') ||
        isAbsolute(rel)
      ) {
        throw validationError(
          `Plugin path escapes the plugin directory: ${relativePath}`,
        );
      }
      return readFileBytes(realTargetPath);
    },

    installFiles,

    async installTarGz(
      manifest: LocalPluginManifest,
      tgzBytes: Uint8Array,
      options?: {
        readonly stripComponents?: number;
        readonly installSource?: Record<string, unknown>;
      },
    ): Promise<LocalPluginEntry> {
      const extracted = extractTarGz(tgzBytes);
      let stripComponents = options?.stripComponents;
      if (stripComponents !== undefined) {
        if (
          !Number.isInteger(stripComponents) ||
          stripComponents < 0
        ) {
          throw validationError(
            'stripComponents must be a non-negative integer',
          );
        }
      } else {
        const paths = [...extracted.keys()];
        stripComponents =
          paths.length > 0 &&
          paths.every((path) => path.startsWith('package/'))
            ? 1
            : 0;
      }

      const files = new Map<string, Uint8Array>();
      for (const [path, bytes] of extracted) {
        if (stripComponents > 0) {
          const segments = path.split('/');
          if (segments.length <= stripComponents) continue;
          const stripped = segments.slice(stripComponents).join('/');
          if (stripped.length === 0) continue;
          files.set(stripped, bytes);
        } else {
          files.set(path, bytes);
        }
      }
      return installFiles(
        manifest,
        files,
        options?.installSource !== undefined
          ? { installSource: options.installSource }
          : undefined,
      );
    },

    remove(id: string): Promise<boolean> {
      return withLock(async () => {
        assertValidPluginId(id);
        const registry = await readRegistryFile(registryPath);
        const exists = registry.plugins.some((plugin) => plugin.id === id);
        if (!exists) return false;
        const nextPlugins = registry.plugins.filter(
          (plugin) => plugin.id !== id,
        );
        await writeRegistryFile(registryPath, nextPlugins);
        await rm(getPluginDir(id), { recursive: true, force: true });
        return true;
      });
    },
  };

  return store;
}
