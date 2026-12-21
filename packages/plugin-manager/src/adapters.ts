import type { ExtensionDefinition } from '@typetree/plugin-sdk';
import {
  BUILTIN_DEV_INDEX_URL,
  BUILTIN_OFFICIAL_INDEX_URL,
  DEV_BUILTIN_INDEX,
  OFFICIAL_BUILTIN_INDEX,
} from './builtin-index.js';
import {
  hasActiveBrowserImportMap,
  loadEsmFromCode,
  loadEsmFromUrl,
  normalizePluginModule,
} from './esm-loader.js';
import { createIdbPluginStateStore } from './idb-store.js';
import type {
  InstalledPluginRecord,
  PersistedPluginStoreState,
  PluginIndexDocument,
  PluginIndexEntry,
  PluginManifest,
  PluginSourceSpec,
} from './schema.js';
import {
  validatePluginIndexDocument,
  validatePluginManifest,
  validatePluginSourceSpec,
} from './schema.js';

export interface ResolvedPluginSource {
  readonly manifest: PluginManifest;
  readonly code?: string;
  readonly moduleUrl?: string;
  readonly builtinId?: string;
}

interface ResolvedArchiveInfo {
  readonly bytes: Uint8Array;
  readonly entryPath: string;
}

const resolvedArchiveInfo = new WeakMap<ResolvedPluginSource, ResolvedArchiveInfo>();

export interface PluginHostAdapter {
  fetchIndex(url: string): Promise<PluginIndexDocument>;
  resolveSource(
    source: PluginSourceSpec,
    indexes: readonly PluginIndexDocument[],
  ): Promise<ResolvedPluginSource>;
  loadExtension(record: InstalledPluginRecord): Promise<ExtensionDefinition>;
  loadPersistedState(): Promise<PersistedPluginStoreState | null>;
  savePersistedState(state: PersistedPluginStoreState): Promise<void>;
  onUninstall?(id: string): Promise<void>;
}

export interface WebPluginHostAdapterOptions {
  readonly builtinModules?: Readonly<Record<string, () => Promise<unknown>>>;
  readonly fetcher?: typeof fetch;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'>;
  readonly storageKey?: string;
}

export type PluginInstallSource =
  | {
      readonly type: 'index';
      readonly indexUrl?: string;
      readonly pluginId?: string;
      readonly catalogId?: string;
      readonly version?: string;
    }
  | {
      readonly type: 'npm';
      readonly packageName: string;
      readonly version?: string;
      readonly subpath?: string;
    }
  | {
      readonly type: 'github';
      readonly owner: string;
      readonly repo: string;
      readonly ref?: string;
      readonly entry?: string;
    }
  | {
      readonly type: 'url';
      readonly url: string;
    }
  | {
      readonly type: 'local';
      readonly id?: string;
      readonly path?: string;
    };

export interface ElectronHostPluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly entry: string;
  readonly installSource?: PluginInstallSource;
  readonly [key: string]: unknown;
}

export interface ElectronHostPluginEntry {
  readonly id: string;
  readonly manifest: ElectronHostPluginManifest;
  readonly dirName: string;
  readonly installedAt: number;
  readonly updatedAt: number;
  readonly installSource?: unknown;
}

export interface ElectronHostPluginsBridge {
  list(): Promise<readonly ElectronHostPluginEntry[]>;
  install(
    manifest: ElectronHostPluginManifest,
    files: Readonly<Record<string, string | Uint8Array>>,
    options?: Readonly<Record<string, unknown>>,
  ): Promise<unknown>;
  remove(id: string): Promise<boolean>;
  readFile(id: string, relativePath: string): Promise<Uint8Array>;
  installTarGz?(
    manifest: ElectronHostPluginManifest,
    tgzBytes: Uint8Array,
    options?: {
      readonly stripComponents?: number;
      readonly installSource?: Record<string, unknown>;
    },
  ): Promise<unknown>;
  installLocalDir?(dirPath: string): Promise<ElectronHostPluginEntry>;
  loadState?(): Promise<Record<string, unknown> | null>;
  saveState?(state: Record<string, unknown>): Promise<void>;
  protocolUrl?(
    id: string,
    relativePath: string,
    reloadNonce?: number,
  ): string;
  fetch?(url: string, init?: RequestInit): Promise<unknown>;
  hostFetch?(url: string, init?: RequestInit): Promise<unknown>;
  fetchUrl?(url: string, init?: RequestInit): Promise<unknown>;
  netFetch?(url: string, init?: RequestInit): Promise<unknown>;
  fetchBytes?(url: string): Promise<Uint8Array | ArrayBuffer>;
  fetchText?(url: string): Promise<string>;
}

export interface ElectronPluginHostAdapterOptions {
  readonly fetcher?: typeof fetch;
}

export const DEFAULT_STORAGE_KEY = 'typetree.plugins.v1' as const;

const ESM_EXTERNAL_QUERY =
  'bundle&external=@typetree/kernel,@typetree/core,@typetree/plugin-sdk,@typetree/ui-shell,@typetree/layout-renderer';

type UnknownRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function pickNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function pickString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.length > 0 ? error.message : error.name;
  }
  try {
    return String(error);
  } catch {
    return 'Unknown error';
  }
}

function resolveWebStorage(
  options: WebPluginHostAdapterOptions | undefined,
): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  if (options?.storage !== undefined) return options.storage;
  try {
    const candidate: unknown = (globalThis as { localStorage?: unknown })
      .localStorage;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as Pick<Storage, 'getItem'>).getItem === 'function' &&
      typeof (candidate as Pick<Storage, 'setItem'>).setItem === 'function'
    ) {
      return candidate as Pick<Storage, 'getItem' | 'setItem'>;
    }
  } catch {
    // Accessing localStorage can throw (e.g. sandboxed iframes or privacy modes).
  }
  return undefined;
}

function resolveWebFetcher(
  options: WebPluginHostAdapterOptions | undefined,
): typeof fetch {
  const baseFetcher =
    options?.fetcher ?? ((input, init) => globalThis.fetch(input, init));
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    return normalizeHostFetchResult(await baseFetcher(input, init));
  }) as typeof fetch;
}

async function fetchOkText(
  fetcher: typeof fetch,
  url: string,
  label: string,
): Promise<string> {
  let response: Response;
  try {
    response = await fetcher(url);
  } catch (error) {
    throw new Error(`Failed to fetch ${label} from "${url}": ${errorMessage(error)}`);
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${label} from "${url}": HTTP ${response.status} ${response.statusText}`.trim(),
    );
  }
  try {
    return await response.text();
  } catch (error) {
    throw new Error(
      `Failed to read ${label} from "${url}": ${errorMessage(error)}`,
    );
  }
}

const TAR_BLOCK_SIZE = 512;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

function decodeUtf8Bytes(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function readTarCString(
  bytes: Uint8Array,
  start: number,
  length: number,
): string {
  const limit = Math.min(start + length, bytes.byteLength);
  let end = start;
  while (end < limit && bytes[end] !== 0) end++;
  if (end <= start) return '';
  return decodeUtf8Bytes(bytes.subarray(start, end));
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

function isZeroTarBlock(tar: Uint8Array, offset: number): boolean {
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
    const lengthText = decodeUtf8Bytes(data.subarray(cursor, space));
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
    const content = decodeUtf8Bytes(data.subarray(space + 1, contentEnd));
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
  if (
    WINDOWS_DRIVE_PATTERN.test(normalized) ||
    WINDOWS_DRIVE_PATTERN.test(rawPath)
  ) {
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

async function decompressGzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const DecompressionStreamCtor = (
    globalThis as {
      DecompressionStream?: typeof DecompressionStream;
    }
  ).DecompressionStream;
  if (typeof DecompressionStreamCtor !== 'function') {
    throw new Error(
      'Tarball plugin extraction requires DecompressionStream("gzip") support in this environment.',
    );
  }
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const reader = source.pipeThrough(
    new DecompressionStreamCtor('gzip'),
  ).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (chunk.value !== undefined) {
      chunks.push(chunk.value);
      total += chunk.value.byteLength;
    }
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function extractTarGzEntries(
  tgzBytes: Uint8Array,
): Promise<Map<string, Uint8Array>> {
  const tar = await decompressGzipBytes(tgzBytes);
  const entries = new Map<string, Uint8Array>();

  let offset = 0;
  let pendingLongName: string | undefined;
  let pendingPax: { path?: string; size?: number } = {};

  while (offset < tar.byteLength) {
    if (offset + TAR_BLOCK_SIZE > tar.byteLength) {
      throw new Error(
        `Truncated tar archive: incomplete header at offset ${offset}`,
      );
    }
    if (isZeroTarBlock(tar, offset)) break;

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
    const typeFlag =
      typeFlagByte === 0 ? '\0' : String.fromCharCode(typeFlagByte);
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
      let raw = decodeUtf8Bytes(headerData);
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

    const ustarName = readTarCString(tar, offset, 100);
    const ustarPrefix = readTarCString(tar, offset + 345, 155);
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
        entries.set(
          normalizedPath,
          tar.slice(dataStart, dataStart + effectiveSize),
        );
      }
    }

    offset =
      dataStart + Math.ceil(effectiveSize / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
  }

  return entries;
}

interface TarballEntryMatch {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly depth: number;
}

function findShallowestTarEntry(
  entries: Map<string, Uint8Array>,
  name: string,
): TarballEntryMatch | undefined {
  let best: TarballEntryMatch | undefined;
  const lowerName = name.toLowerCase();
  for (const [path, bytes] of entries) {
    const segments = path.split('/');
    const basename = segments[segments.length - 1] ?? '';
    if (basename.toLowerCase() !== lowerName) continue;
    const depth = segments.length;
    if (
      best === undefined ||
      depth < best.depth ||
      (depth === best.depth && path < best.path)
    ) {
      best = { path, bytes, depth };
    }
  }
  return best;
}

function mergeNestedTypetreeMetadata(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  let merged: Record<string, unknown> = { ...raw };
  for (const key of ['typetreePlugin', 'typetree']) {
    const nested = raw[key];
    if (isPlainRecord(nested)) {
      merged = { ...merged, ...nested };
    }
  }
  return merged;
}

function pickRepositoryUrl(record: Record<string, unknown> | undefined): string | undefined {
  const value = record?.['repository'];
  if (typeof value === 'string') return pickNonEmptyString(value);
  if (isPlainRecord(value)) return pickNonEmptyString(value['url']);
  return undefined;
}

function joinTarPath(baseDir: string, relativePath: string): string {
  return baseDir.length > 0 ? `${baseDir}/${relativePath}` : relativePath;
}

function isTarballUrl(rawUrl: string): boolean {
  let pathname = rawUrl;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    pathname = rawUrl.split(/[?#]/, 1)[0] ?? rawUrl;
  }
  const lower = pathname.toLowerCase();
  return lower.endsWith('.tgz') || lower.endsWith('.tar.gz');
}

async function extractTarballPlugin(
  tgzBytes: Uint8Array,
  url: string,
): Promise<{
  readonly manifest: PluginManifest;
  readonly code: string;
  readonly entryPath: string;
}> {
  const entries = await extractTarGzEntries(tgzBytes);
  if (entries.size === 0) {
    throw new Error(`Tarball plugin "${url}" is empty.`);
  }

  const typetreeEntry = findShallowestTarEntry(entries, 'typetree-plugin.json');
  const packageEntry = findShallowestTarEntry(entries, 'package.json');

  const parseMetadata = (
    match: TarballEntryMatch | undefined,
  ): Record<string, unknown> | undefined => {
    if (match === undefined) return undefined;
    try {
      const parsed: unknown = JSON.parse(decodeUtf8Bytes(match.bytes));
      if (!isPlainRecord(parsed)) {
        throw new Error('expected a JSON object');
      }
      return mergeNestedTypetreeMetadata(parsed);
    } catch (error) {
      throw new Error(
        `Invalid ${match.path} in plugin tarball: ${errorMessage(error)}`,
      );
    }
  };

  const typetreeRecord = parseMetadata(typetreeEntry);
  const packageRecord = parseMetadata(packageEntry);
  if (typetreeRecord === undefined && packageRecord === undefined) {
    throw new Error(
      `Tarball plugin "${url}" does not contain typetree-plugin.json or package.json.`,
    );
  }

  const metadataEntry = typetreeEntry ?? packageEntry;
  const baseDir =
    metadataEntry === undefined
      ? ''
      : metadataEntry.path.split('/').slice(0, -1).join('/');

  const rawEntry =
    pickNonEmptyString(typetreeRecord?.['entry']) ??
    pickNonEmptyString(packageRecord?.['module']) ??
    pickNonEmptyString(packageRecord?.['main']) ??
    pickNonEmptyString(packageRecord?.['entry']) ??
    pickNonEmptyString(typetreeRecord?.['main']) ??
    'index.js';
  const cleanEntry = cleanEntryPath(rawEntry);
  let archiveEntryPath = joinTarPath(baseDir, cleanEntry);
  let entryBytes = entries.get(archiveEntryPath);
  if (entryBytes === undefined) {
    entryBytes = entries.get(cleanEntry);
    if (entryBytes !== undefined) archiveEntryPath = cleanEntry;
  }
  if (entryBytes === undefined) {
    throw new Error(
      `Tarball plugin "${url}" is missing entry file "${cleanEntry}".`,
    );
  }

  const derivedId = derivePluginIdFromUrl(url);
  const id =
    pickNonEmptyString(typetreeRecord?.['id']) ??
    pickNonEmptyString(packageRecord?.['id']) ??
    pickNonEmptyString(packageRecord?.['name']) ??
    pickNonEmptyString(typetreeRecord?.['name']) ??
    derivedId;
  const name =
    pickNonEmptyString(typetreeRecord?.['name']) ??
    pickNonEmptyString(packageRecord?.['name']) ??
    derivedId;
  const version =
    pickNonEmptyString(typetreeRecord?.['version']) ??
    pickNonEmptyString(packageRecord?.['version']) ??
    '0.0.0';
  const description =
    pickString(typetreeRecord?.['description']) ??
    pickString(packageRecord?.['description']) ??
    `URL plugin ${url}`;
  const author =
    pickNonEmptyString(typetreeRecord?.['author']) ??
    pickNonEmptyString(packageRecord?.['author']);
  const homepage =
    pickNonEmptyString(typetreeRecord?.['homepage']) ??
    pickNonEmptyString(packageRecord?.['homepage']);
  const repository =
    pickRepositoryUrl(typetreeRecord) ?? pickRepositoryUrl(packageRecord);
  const engineApi =
    pickNonEmptyString(typetreeRecord?.['engineApi']) ??
    pickNonEmptyString(packageRecord?.['engineApi']);
  const icon =
    pickNonEmptyString(typetreeRecord?.['icon']) ??
    pickNonEmptyString(packageRecord?.['icon']);
  const runtimeRaw =
    typetreeRecord !== undefined && typetreeRecord['runtime'] !== undefined
      ? typetreeRecord['runtime']
      : packageRecord?.['runtime'];
  const contributesRaw =
    typetreeRecord !== undefined && typetreeRecord['contributes'] !== undefined
      ? typetreeRecord['contributes']
      : packageRecord?.['contributes'];
  const tagsRaw =
    typetreeRecord !== undefined && typetreeRecord['tags'] !== undefined
      ? typetreeRecord['tags']
      : packageRecord?.['tags'];

  const manifest = buildValidatedManifest(
    {
      id,
      name,
      version,
      description,
      entry: url,
      ...(author !== undefined ? { author } : {}),
      ...(homepage !== undefined ? { homepage } : {}),
      ...(repository !== undefined ? { repository } : {}),
      ...(engineApi !== undefined ? { engineApi } : {}),
      ...(tagsRaw !== undefined ? { tags: tagsRaw } : {}),
      ...(contributesRaw !== undefined ? { contributes: contributesRaw } : {}),
      ...(icon !== undefined ? { icon } : {}),
      ...(runtimeRaw !== undefined ? { runtime: runtimeRaw } : {}),
    },
    'tarball plugin',
  );

  const allPaths = [...entries.keys()];
  const stripPackagePrefix =
    allPaths.length > 0 && allPaths.every((path) => path.startsWith('package/'));
  const entryPath =
    stripPackagePrefix && archiveEntryPath.startsWith('package/')
      ? archiveEntryPath.slice('package/'.length)
      : archiveEntryPath;

  return { manifest, code: decodeUtf8Bytes(entryBytes), entryPath };
}

async function fetchOkBytes(
  fetcher: typeof fetch,
  url: string,
  label: string,
): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetcher(url);
  } catch (error) {
    throw new Error(
      `Failed to fetch ${label} from "${url}": ${errorMessage(error)}`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${label} from "${url}": HTTP ${response.status} ${response.statusText}`.trim(),
    );
  }
  try {
    const buffer = await response.arrayBuffer();
    return new Uint8Array(buffer);
  } catch (error) {
    throw new Error(
      `Failed to read ${label} from "${url}": ${errorMessage(error)}`,
    );
  }
}

async function tryFetchJson(
  fetcher: typeof fetch,
  url: string,
): Promise<unknown | undefined> {
  try {
    const response = await fetcher(url);
    if (!response.ok) return undefined;
    const parsed: unknown = (await response.json()) as unknown;
    return parsed;
  } catch {
    return undefined;
  }
}

function buildValidatedManifest(
  raw: Record<string, unknown>,
  context: string,
): PluginManifest {
  const result = validatePluginManifest(raw);
  if (!result.ok) {
    throw new Error(`Invalid ${context} manifest: ${result.error}`);
  }
  return result.manifest;
}

function mergeIndexEntryManifest(
  entry: PluginIndexEntry,
  resolved: PluginManifest,
): PluginManifest {
  return buildValidatedManifest(
    {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      description: entry.description,
      ...(entry.author !== undefined
        ? { author: entry.author }
        : resolved.author !== undefined
          ? { author: resolved.author }
          : {}),
      ...(entry.homepage !== undefined
        ? { homepage: entry.homepage }
        : resolved.homepage !== undefined
          ? { homepage: resolved.homepage }
          : {}),
      ...(entry.repository !== undefined
        ? { repository: entry.repository }
        : resolved.repository !== undefined
          ? { repository: resolved.repository }
          : {}),
      entry: entry.entry,
      ...(entry.engineApi !== undefined
        ? { engineApi: entry.engineApi }
        : resolved.engineApi !== undefined
          ? { engineApi: resolved.engineApi }
          : {}),
      ...(entry.tags !== undefined
        ? { tags: entry.tags }
        : resolved.tags !== undefined
          ? { tags: resolved.tags }
          : {}),
      ...(entry.contributes !== undefined
        ? { contributes: entry.contributes }
        : resolved.contributes !== undefined
          ? { contributes: resolved.contributes }
          : {}),
      ...(entry.icon !== undefined
        ? { icon: entry.icon }
        : resolved.icon !== undefined
          ? { icon: resolved.icon }
          : {}),
      ...(entry.runtime !== undefined
        ? { runtime: entry.runtime }
        : resolved.runtime !== undefined
          ? { runtime: resolved.runtime }
          : {}),
    },
    'resolved index',
  );
}

function cleanEntryPath(raw: string): string {
  let entry = raw.trim();
  while (entry.startsWith('./') || entry.startsWith('/')) {
    entry = entry.startsWith('./') ? entry.slice(2) : entry.slice(1);
  }
  if (entry.length === 0) {
    throw new Error('Plugin entry path cannot be empty.');
  }
  if (
    entry.includes('\0') ||
    entry.includes('\\') ||
    entry.split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`Plugin entry path "${raw}" contains invalid characters.`);
  }
  return entry;
}

function sanitizeIdSegment(raw: string): string {
  let value = raw.replace(/[^A-Za-z0-9._~-]+/g, '-');
  value = value.replace(/\.{2,}/g, '.');
  value = value.replace(/^[.-]+|[.-]+$/g, '');
  return value;
}

function derivePluginIdFromUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid plugin URL "${rawUrl}".`);
  }
  const host = sanitizeIdSegment(parsed.hostname.toLowerCase()) || 'remote';
  const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
  const last = segments.length > 0 ? (segments[segments.length - 1] ?? '') : '';
  const stem = last.replace(/\.[^.]+$/, '');
  const parts = [...segments.slice(0, -1), stem]
    .map(sanitizeIdSegment)
    .filter((part) => part.length > 0);
  const combined = ['url', host, ...parts].join('-');
  const cleaned = combined
    .replace(/\.{2,}/g, '.')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'url-remote-plugin';
}

function lookupBuiltinModule(
  builtinModules: Readonly<Record<string, () => Promise<unknown>>> | undefined,
  id: string,
): (() => Promise<unknown>) | undefined {
  if (builtinModules === undefined) return undefined;
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') {
    return undefined;
  }
  if (!hasOwn(builtinModules, id)) return undefined;
  const loader = builtinModules[id];
  return typeof loader === 'function' ? loader : undefined;
}

function parsePersistedState(raw: unknown): PersistedPluginStoreState | null {
  if (!isPlainRecord(raw)) return null;
  if (raw['schemaVersion'] !== 1) return null;
  const indexUrlsRaw = raw['indexUrls'];
  const pluginsRaw = raw['plugins'];
  if (!Array.isArray(indexUrlsRaw) || !Array.isArray(pluginsRaw)) return null;
  const indexUrls: string[] = [];
  for (const url of indexUrlsRaw) {
    if (typeof url !== 'string') return null;
    indexUrls.push(url);
  }
  const plugins: InstalledPluginRecord[] = [];
  for (const plugin of pluginsRaw) {
    if (!isPlainRecord(plugin)) return null;
    const manifestResult = validatePluginManifest(plugin['manifest']);
    if (!manifestResult.ok) return null;
    const sourceResult = validatePluginSourceSpec(plugin['source']);
    if (!sourceResult.ok) return null;
    const id = pickNonEmptyString(plugin['id']) ?? manifestResult.manifest.id;
    const enabled = plugin['enabled'] === true;
    const rawStatus = plugin['status'];
    const status =
      rawStatus === 'installed' ||
      rawStatus === 'loading' ||
      rawStatus === 'active' ||
      rawStatus === 'disabled' ||
      rawStatus === 'error'
        ? rawStatus
        : 'disabled';
    const installedAt =
      pickNonEmptyString(plugin['installedAt']) ?? new Date(0).toISOString();
    const updatedAt =
      pickNonEmptyString(plugin['updatedAt']) ?? installedAt;
    const rawNonce = plugin['reloadNonce'];
    const reloadNonce =
      typeof rawNonce === 'number' && Number.isFinite(rawNonce) && rawNonce >= 1
        ? rawNonce
        : 1;
    const cachedCode = pickString(plugin['cachedCode']);
    const error = pickString(plugin['error']);
    plugins.push({
      id,
      manifest: manifestResult.manifest,
      source: sourceResult.source,
      enabled,
      status,
      installedAt,
      updatedAt,
      reloadNonce,
      ...(cachedCode !== undefined ? { cachedCode } : {}),
      ...(error !== undefined ? { error } : {}),
    });
  }
  return {
    schemaVersion: 1,
    indexUrls,
    plugins,
  };
}

export function createWebPluginHostAdapter(
  options?: WebPluginHostAdapterOptions,
): PluginHostAdapter {
  const builtinModules = options?.builtinModules;
  const explicitStorage = options?.storage;
  const fallbackStorage = resolveWebStorage(options);
  const storageKey = options?.storageKey ?? DEFAULT_STORAGE_KEY;
  const idbStore =
    explicitStorage === undefined
      ? createIdbPluginStateStore({
          fallbackStorage,
          fallbackStorageKey: storageKey,
        })
      : undefined;
  const fetcher = resolveWebFetcher(options);

  async function fetchIndex(url: string): Promise<PluginIndexDocument> {
    if (url === BUILTIN_OFFICIAL_INDEX_URL) {
      return OFFICIAL_BUILTIN_INDEX;
    }
    if (url === BUILTIN_DEV_INDEX_URL) {
      return DEV_BUILTIN_INDEX;
    }
    let response: Response;
    try {
      response = await fetcher(url);
    } catch (error) {
      throw new Error(
        `Failed to fetch plugin index from "${url}": ${errorMessage(error)}`,
      );
    }
    if (!response.ok) {
      throw new Error(
        `Failed to fetch plugin index from "${url}": HTTP ${response.status} ${response.statusText}`.trim(),
      );
    }
    let raw: unknown;
    try {
      raw = (await response.json()) as unknown;
    } catch (error) {
      throw new Error(
        `Failed to parse plugin index JSON from "${url}": ${errorMessage(error)}`,
      );
    }
    const result = validatePluginIndexDocument(raw, url);
    if (!result.ok) {
      throw new Error(`Invalid plugin index from "${url}": ${result.error}`);
    }
    return result.index;
  }

  async function resolveSource(
    source: PluginSourceSpec,
    indexes: readonly PluginIndexDocument[],
  ): Promise<ResolvedPluginSource> {
    switch (source.kind) {
      case 'index': {
        let index = indexes.find((doc) => doc.url === source.indexUrl);
        if (index === undefined) {
          index = await fetchIndex(source.indexUrl);
        }
        const entry = index.plugins.find((p) => p.id === source.pluginId);
        if (entry === undefined) {
          throw new Error(
            `Plugin "${source.pluginId}" was not found in index "${source.indexUrl}".`,
          );
        }
        if (source.version !== undefined && entry.version !== source.version) {
          throw new Error(
            `Plugin "${source.pluginId}" version mismatch: requested "${source.version}", index has "${entry.version}".`,
          );
        }
        const manifest = buildValidatedManifest(
          {
            id: entry.id,
            name: entry.name,
            version: entry.version,
            description: entry.description,
            ...(entry.author !== undefined ? { author: entry.author } : {}),
            ...(entry.homepage !== undefined ? { homepage: entry.homepage } : {}),
            ...(entry.repository !== undefined
              ? { repository: entry.repository }
              : {}),
            entry: entry.entry,
            ...(entry.engineApi !== undefined
              ? { engineApi: entry.engineApi }
              : {}),
            ...(entry.tags !== undefined ? { tags: entry.tags } : {}),
            ...(entry.contributes !== undefined
              ? { contributes: entry.contributes }
              : {}),
            ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
            ...(entry.runtime !== undefined ? { runtime: entry.runtime } : {}),
          },
          'index entry',
        );

        if (entry.builtin === true || entry.entry.startsWith('builtin://')) {
          const builtinId = entry.entry.startsWith('builtin://')
            ? entry.entry.slice('builtin://'.length)
            : entry.id;
          return { manifest, builtinId };
        }
        if (entry.source !== undefined && entry.source.kind !== 'index') {
          const resolved = await resolveSource(entry.source, indexes);
          return {
            ...resolved,
            manifest: mergeIndexEntryManifest(entry, resolved.manifest),
          };
        }
        if (
          entry.entry.startsWith('https://') ||
          entry.entry.startsWith('http://')
        ) {
          const code = await fetchOkText(fetcher, entry.entry, 'plugin entry');
          return { manifest, code, moduleUrl: entry.entry };
        }
        throw new Error(
          `Plugin "${source.pluginId}" in index "${source.indexUrl}" has no resolvable source or HTTP entry.`,
        );
      }
      case 'npm': {
        const versionSegment =
          source.version !== undefined ? `@${source.version}` : '';
        const subpathSegment =
          source.subpath !== undefined ? `/${source.subpath}` : '';
        const moduleUrl = `https://esm.sh/${source.packageName}${versionSegment}${subpathSegment}?${ESM_EXTERNAL_QUERY}`;

        const metadataUrl = `https://registry.npmjs.org/${source.packageName}/${
          source.version ?? 'latest'
        }`;
        const metadata = await tryFetchJson(fetcher, metadataUrl);
        const metadataRecord = isPlainRecord(metadata) ? metadata : undefined;

        const resolvedName =
          pickNonEmptyString(metadataRecord?.['name']) ?? source.packageName;
        const resolvedVersion =
          pickNonEmptyString(metadataRecord?.['version']) ??
          source.version ??
          '0.0.0';
        const resolvedDescription =
          pickString(metadataRecord?.['description']) ??
          `NPM plugin ${source.packageName}`;

        const runtimeRaw = metadataRecord?.['runtime'];
        const contributesRaw = metadataRecord?.['contributes'];
        const manifest = buildValidatedManifest(
          {
            id: source.packageName,
            name: resolvedName,
            version: resolvedVersion,
            description: resolvedDescription,
            entry: moduleUrl,
            ...(runtimeRaw !== undefined ? { runtime: runtimeRaw } : {}),
            ...(contributesRaw !== undefined
              ? { contributes: contributesRaw }
              : {}),
          },
          'npm',
        );

        const code = await fetchOkText(fetcher, moduleUrl, 'npm plugin');
        return { manifest, code, moduleUrl };
      }
      case 'github': {
        const ref = source.ref ?? 'main';
        const cdnBase = `https://cdn.jsdelivr.net/gh/${source.owner}/${source.repo}@${ref}`;

        let typetreeMeta: UnknownRecord | undefined;
        let packageMeta: UnknownRecord | undefined;
        const typetreeRaw = await tryFetchJson(
          fetcher,
          `${cdnBase}/typetree-plugin.json`,
        );
        if (isPlainRecord(typetreeRaw)) {
          typetreeMeta = typetreeRaw;
        } else {
          const packageRaw = await tryFetchJson(
            fetcher,
            `${cdnBase}/package.json`,
          );
          if (isPlainRecord(packageRaw)) {
            packageMeta = packageRaw;
          }
        }

        const entryRaw =
          source.entry ??
          pickNonEmptyString(typetreeMeta?.['entry']) ??
          pickNonEmptyString(packageMeta?.['module']) ??
          pickNonEmptyString(packageMeta?.['main']) ??
          'index.js';
        const cleanEntry = cleanEntryPath(entryRaw);

        const esmUrl = `https://esm.sh/gh/${source.owner}/${source.repo}@${ref}/${cleanEntry}?${ESM_EXTERNAL_QUERY}`;
        const cdnUrl = `${cdnBase}/${cleanEntry}`;

        let code: string | undefined;
        let moduleUrl: string | undefined;
        let primaryFailure = 'unknown error';
        try {
          const response = await fetcher(esmUrl);
          if (response.ok) {
            code = await response.text();
            moduleUrl = esmUrl;
          } else {
            primaryFailure = `HTTP ${response.status}`;
          }
        } catch (error) {
          primaryFailure = errorMessage(error);
        }

        if (code === undefined) {
          try {
            const response = await fetcher(cdnUrl);
            if (response.ok) {
              code = await response.text();
              moduleUrl = cdnUrl;
            } else {
              throw new Error(`HTTP ${response.status}`);
            }
          } catch (error) {
            throw new Error(
              `Failed to fetch GitHub plugin "${source.owner}/${source.repo}@${ref}" entry "${cleanEntry}": esm.sh failed (${primaryFailure}); jsDelivr failed (${errorMessage(error)}).`,
            );
          }
        }

        const resolvedId =
          pickNonEmptyString(typetreeMeta?.['id']) ??
          `@${source.owner}/${source.repo}`;
        const resolvedName =
          pickNonEmptyString(typetreeMeta?.['name']) ??
          pickNonEmptyString(packageMeta?.['name']) ??
          source.repo;
        const resolvedVersion =
          pickNonEmptyString(typetreeMeta?.['version']) ??
          pickNonEmptyString(packageMeta?.['version']) ??
          '0.0.0';
        const resolvedDescription =
          pickString(typetreeMeta?.['description']) ??
          pickString(packageMeta?.['description']) ??
          `GitHub plugin ${source.owner}/${source.repo}`;

        const runtimeRaw = typetreeMeta?.['runtime'] ?? packageMeta?.['runtime'];
        const contributesRaw =
          typetreeMeta?.['contributes'] ?? packageMeta?.['contributes'];
        const manifest = buildValidatedManifest(
          {
            id: resolvedId,
            name: resolvedName,
            version: resolvedVersion,
            description: resolvedDescription,
            entry: moduleUrl,
            ...(runtimeRaw !== undefined ? { runtime: runtimeRaw } : {}),
            ...(contributesRaw !== undefined
              ? { contributes: contributesRaw }
              : {}),
          },
          'GitHub',
        );

        return { manifest, code, moduleUrl };
      }
      case 'url': {
        if (isTarballUrl(source.url)) {
          const archiveBytes = await fetchOkBytes(
            fetcher,
            source.url,
            'plugin archive',
          );
          const extracted = await extractTarballPlugin(
            archiveBytes,
            source.url,
          );
          const resolved: ResolvedPluginSource = {
            manifest: extracted.manifest,
            code: extracted.code,
            moduleUrl: source.url,
          };
          resolvedArchiveInfo.set(resolved, {
            bytes: archiveBytes,
            entryPath: extracted.entryPath,
          });
          return resolved;
        }
        const code = await fetchOkText(fetcher, source.url, 'plugin URL');
        const id = derivePluginIdFromUrl(source.url);
        const manifest = buildValidatedManifest(
          {
            id,
            name: id,
            version: '0.0.0',
            description: `URL plugin ${source.url}`,
            entry: source.url,
          },
          'URL',
        );
        return { manifest, code, moduleUrl: source.url };
      }
      case 'local': {
        throw new Error(
          'Local directory plugins (local:) require TypeTree Desktop.',
        );
      }
      case 'inline': {
        const manifest = buildValidatedManifest(
          {
            id: source.id,
            name: source.name ?? source.id,
            version: '0.0.0-inline',
            description: 'Inline script plugin',
            entry: `inline://${source.id}`,
          },
          'inline',
        );
        return { manifest, code: source.code };
      }
      default: {
        const exhaustive: never = source;
        throw new Error(
          `Unsupported plugin source kind: ${String(exhaustive)}`,
        );
      }
    }
  }

  async function loadExtension(
    record: InstalledPluginRecord,
  ): Promise<ExtensionDefinition> {
    const isBuiltinEntry = record.manifest.entry.startsWith('builtin://');
    const hasIndexBuiltinLoader =
      record.source.kind === 'index' &&
      lookupBuiltinModule(builtinModules, record.id) !== undefined;

    if (isBuiltinEntry || hasIndexBuiltinLoader) {
      const builtinId = isBuiltinEntry
        ? record.manifest.entry.slice('builtin://'.length)
        : record.id;
      const loader =
        lookupBuiltinModule(builtinModules, builtinId) ??
        lookupBuiltinModule(builtinModules, record.id);
      if (loader === undefined) {
        throw new Error(
          `Builtin plugin "${builtinId}" is not registered in builtinModules.`,
        );
      }
      const mod: unknown = await loader();
      return normalizePluginModule(mod, record.id, record.manifest.version);
    }

    if (record.source.kind === 'inline') {
      return loadEsmFromCode(record.source.code, {
        id: record.id,
        version: record.manifest.version,
        reloadNonce: record.reloadNonce,
      });
    }

    const baseUrl =
      record.manifest.entry.startsWith('http://') ||
      record.manifest.entry.startsWith('https://')
        ? record.manifest.entry
        : undefined;

    if (record.cachedCode !== undefined) {
      return loadEsmFromCode(record.cachedCode, {
        id: record.id,
        version: record.manifest.version,
        reloadNonce: record.reloadNonce,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
      });
    }

    const code = await fetchOkText(
      fetcher,
      record.manifest.entry,
      'plugin code',
    );
    return loadEsmFromCode(code, {
      id: record.id,
      version: record.manifest.version,
      reloadNonce: record.reloadNonce,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
    });
  }

  async function loadPersistedState(): Promise<PersistedPluginStoreState | null> {
    let raw: string | null;
    if (explicitStorage !== undefined) {
      try {
        raw = explicitStorage.getItem(storageKey);
      } catch {
        return null;
      }
    } else if (idbStore !== undefined) {
      try {
        raw = await idbStore.load();
      } catch {
        return null;
      }
    } else {
      return null;
    }
    if (raw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
    return parsePersistedState(parsed);
  }

  async function savePersistedState(
    state: PersistedPluginStoreState,
  ): Promise<void> {
    let serialized: string;
    try {
      serialized = JSON.stringify(state);
    } catch {
      return;
    }
    if (explicitStorage !== undefined) {
      try {
        explicitStorage.setItem(storageKey, serialized);
      } catch {
        // Ignore storage quota / security failures so plugins still run in memory.
      }
      return;
    }
    if (idbStore !== undefined) {
      try {
        await idbStore.save(serialized);
      } catch {
        // Ignore storage failures so plugins still run in memory.
      }
    }
  }

  return {
    fetchIndex,
    resolveSource,
    loadExtension,
    loadPersistedState,
    savePersistedState,
  };
}

function toIsoTimestamp(value: number): string {
  if (Number.isFinite(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString();
    }
  }
  return new Date(0).toISOString();
}

function pluginSourceToInstallSource(
  source: PluginSourceSpec,
): PluginInstallSource {
  switch (source.kind) {
    case 'index':
      return {
        type: 'index',
        indexUrl: source.indexUrl,
        pluginId: source.pluginId,
        catalogId: source.pluginId,
        ...(source.version !== undefined ? { version: source.version } : {}),
      };
    case 'npm':
      return {
        type: 'npm',
        packageName: source.packageName,
        ...(source.version !== undefined ? { version: source.version } : {}),
        ...(source.subpath !== undefined ? { subpath: source.subpath } : {}),
      };
    case 'github':
      return {
        type: 'github',
        owner: source.owner,
        repo: source.repo,
        ...(source.ref !== undefined ? { ref: source.ref } : {}),
        ...(source.entry !== undefined ? { entry: source.entry } : {}),
      };
    case 'url':
      return { type: 'url', url: source.url };
    case 'local':
      return { type: 'local', path: source.path };
    case 'inline':
      return { type: 'local', id: source.id };
  }
}

function parseInstallSource(raw: unknown): PluginInstallSource | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const type = raw['type'];
  switch (type) {
    case 'index': {
      const indexUrl = pickNonEmptyString(raw['indexUrl']);
      const pluginId = pickNonEmptyString(raw['pluginId']);
      const catalogId = pickNonEmptyString(raw['catalogId']);
      if (
        indexUrl === undefined &&
        pluginId === undefined &&
        catalogId === undefined
      ) {
        return undefined;
      }
      const version = pickNonEmptyString(raw['version']);
      return {
        type: 'index',
        ...(indexUrl !== undefined ? { indexUrl } : {}),
        ...(pluginId !== undefined ? { pluginId } : {}),
        ...(catalogId !== undefined ? { catalogId } : {}),
        ...(version !== undefined ? { version } : {}),
      };
    }
    case 'npm': {
      const packageName = pickNonEmptyString(raw['packageName']);
      if (packageName === undefined) return undefined;
      const version = pickNonEmptyString(raw['version']);
      const subpath = pickNonEmptyString(raw['subpath']);
      return {
        type: 'npm',
        packageName,
        ...(version !== undefined ? { version } : {}),
        ...(subpath !== undefined ? { subpath } : {}),
      };
    }
    case 'github': {
      const owner = pickNonEmptyString(raw['owner']);
      const repo = pickNonEmptyString(raw['repo']);
      if (owner === undefined || repo === undefined) return undefined;
      const ref = pickNonEmptyString(raw['ref']);
      const entry = pickNonEmptyString(raw['entry']);
      return {
        type: 'github',
        owner,
        repo,
        ...(ref !== undefined ? { ref } : {}),
        ...(entry !== undefined ? { entry } : {}),
      };
    }
    case 'url': {
      const url = pickNonEmptyString(raw['url']);
      if (url === undefined) return undefined;
      return { type: 'url', url };
    }
    case 'local': {
      const id = pickNonEmptyString(raw['id']);
      const path = pickNonEmptyString(raw['path']);
      return {
        type: 'local',
        ...(id !== undefined ? { id } : {}),
        ...(path !== undefined ? { path } : {}),
      };
    }
    default:
      return undefined;
  }
}

function installSourceToSourceSpec(
  raw: unknown,
  fallbackId: string,
): PluginSourceSpec | undefined {
  if (isPlainRecord(raw) && typeof raw['kind'] === 'string') {
    const direct = validatePluginSourceSpec(raw);
    if (direct.ok) return direct.source;
  }
  const source = parseInstallSource(raw);
  if (source === undefined) return undefined;
  let candidate: unknown;
  switch (source.type) {
    case 'index':
      candidate = {
        kind: 'index',
        indexUrl: source.indexUrl ?? BUILTIN_OFFICIAL_INDEX_URL,
        pluginId: source.pluginId ?? source.catalogId ?? fallbackId,
        ...(source.version !== undefined ? { version: source.version } : {}),
      };
      break;
    case 'npm':
      candidate = {
        kind: 'npm',
        packageName: source.packageName,
        ...(source.version !== undefined ? { version: source.version } : {}),
        ...(source.subpath !== undefined ? { subpath: source.subpath } : {}),
      };
      break;
    case 'github':
      candidate = {
        kind: 'github',
        owner: source.owner,
        repo: source.repo,
        ...(source.ref !== undefined ? { ref: source.ref } : {}),
        ...(source.entry !== undefined ? { entry: source.entry } : {}),
      };
      break;
    case 'url':
      candidate = { kind: 'url', url: source.url };
      break;
    case 'local':
      candidate =
        source.path !== undefined
          ? { kind: 'local', path: source.path }
          : {
              kind: 'inline',
              id: source.id ?? fallbackId,
              code: '',
            };
      break;
  }
  const validated = validatePluginSourceSpec(candidate);
  return validated.ok ? validated.source : undefined;
}

export function buildPluginProtocolUrl(
  id: string,
  relativePath: string,
  reloadNonce?: number,
): string {
  const encodedId = encodeURIComponent(id);
  const cleanPath = cleanEntryPath(relativePath);
  const query = reloadNonce !== undefined ? `?v=${reloadNonce}` : '';
  return `typetree-plugin://local/${encodedId}/${cleanPath}${query}`;
}

function isRelativePluginEntry(entry: string): boolean {
  const trimmed = entry.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  return !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed);
}

function buildHostEntryManifest(
  entry: ElectronHostPluginEntry,
  context: string,
): PluginManifest {
  const raw = entry.manifest;
  const record: Record<string, unknown> = {
    id:
      typeof raw.id === 'string' && raw.id.trim().length > 0
        ? raw.id
        : entry.id,
    name: typeof raw.name === 'string' ? raw.name : entry.id,
    version: typeof raw.version === 'string' ? raw.version : '0.0.0',
    description:
      typeof raw.description === 'string' ? raw.description : '',
    entry: raw.entry,
  };
  const optionalKeys = [
    'author',
    'homepage',
    'repository',
    'engineApi',
    'tags',
    'contributes',
    'icon',
    'runtime',
  ] as const;
  for (const key of optionalKeys) {
    if (raw[key] !== undefined) {
      record[key] = raw[key];
    }
  }
  return buildValidatedManifest(record, context);
}

function decodeBase64Bytes(base64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  throw new Error('Base64 decoding is unavailable in this environment.');
}

function normalizeHostFetchResult(raw: unknown): Response {
  if (typeof Response === 'function' && raw instanceof Response) return raw;
  if (raw instanceof ArrayBuffer) return new Response(raw);
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    const bytes = new Uint8Array(
      view.buffer,
      view.byteOffset,
      view.byteLength,
    );
    return new Response(bytes.slice());
  }
  if (typeof raw === 'string') {
    return new Response(raw, { status: 200 });
  }
  if (typeof raw === 'object' && raw !== null) {
    const candidate = raw as Record<string, unknown>;
    if (
      typeof candidate['text'] === 'function' &&
      typeof candidate['status'] === 'number' &&
      typeof candidate['ok'] === 'boolean'
    ) {
      return candidate as unknown as Response;
    }
    const status =
      typeof candidate['status'] === 'number' ? candidate['status'] : 200;
    const statusText =
      typeof candidate['statusText'] === 'string'
        ? candidate['statusText']
        : '';
    const headers = new Headers();
    const rawHeaders = candidate['headers'];
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers.set(key, value);
      });
    } else if (typeof rawHeaders === 'object' && rawHeaders !== null) {
      for (const [key, value] of Object.entries(
        rawHeaders as Record<string, unknown>,
      )) {
        if (typeof value === 'string') headers.set(key, value);
      }
    }

    let body: BodyInit | null = null;
    const bodyBase64 = candidate['bodyBase64'];
    const bodyValue = candidate['body'];
    if (typeof bodyBase64 === 'string') {
      body = decodeBase64Bytes(bodyBase64) as unknown as BodyInit;
    } else if (typeof bodyValue === 'string') {
      body = bodyValue;
    } else if (bodyValue instanceof ArrayBuffer) {
      body = bodyValue;
    } else if (ArrayBuffer.isView(bodyValue)) {
      const view = bodyValue as ArrayBufferView;
      body = new Uint8Array(
        view.buffer,
        view.byteOffset,
        view.byteLength,
      ).slice() as unknown as BodyInit;
    }
    const safeStatus = status >= 200 && status <= 599 ? status : 200;
    const responseBody =
      safeStatus === 204 || safeStatus === 205 || safeStatus === 304
        ? null
        : body;
    return new Response(responseBody, {
      status: safeStatus,
      statusText,
      headers,
    });
  }
  throw new Error('Host fetch returned an unsupported response payload.');
}

function resolveHostFetcher(
  hostPluginsBridge: ElectronHostPluginsBridge,
  options: ElectronPluginHostAdapterOptions | undefined,
): typeof fetch | undefined {
  if (options?.fetcher !== undefined) return options.fetcher;
  const bridgeRecord = hostPluginsBridge as unknown as Record<string, unknown>;
  for (const methodName of [
    'fetch',
    'hostFetch',
    'fetchUrl',
    'netFetch',
  ] as const) {
    const candidate = bridgeRecord[methodName];
    if (typeof candidate === 'function') {
      const bound = candidate.bind(hostPluginsBridge) as (
        url: string,
        init?: RequestInit,
      ) => Promise<unknown>;
      return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const raw = await bound(url, init);
        return normalizeHostFetchResult(raw);
      }) as typeof fetch;
    }
  }
  for (const methodName of ['fetchBytes', 'fetchText'] as const) {
    const candidate = bridgeRecord[methodName];
    if (typeof candidate === 'function') {
      const bound = candidate.bind(hostPluginsBridge) as (
        url: string,
      ) => Promise<unknown>;
      return (async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        return normalizeHostFetchResult(await bound(url));
      }) as typeof fetch;
    }
  }

  try {
    const hostBridge = (
      globalThis as { typetreeHost?: unknown }
    ).typetreeHost;
    if (isPlainRecord(hostBridge)) {
      const host = hostBridge['host'];
      if (isPlainRecord(host)) {
        const net = host['net'];
        if (isPlainRecord(net) && typeof net['fetch'] === 'function') {
          const netFetch = net['fetch'] as (
            url: string,
            init?: RequestInit,
          ) => Promise<unknown>;
          return (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url =
              typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url;
            return normalizeHostFetchResult(
              await netFetch.call(net, url, init),
            );
          }) as typeof fetch;
        }
      }
    }
  } catch {
    // Global host lookup is best-effort.
  }
  return undefined;
}

export function createElectronPluginHostAdapter(
  hostPluginsBridge: ElectronHostPluginsBridge,
  fallbackWebAdapter?: PluginHostAdapter,
  options?: ElectronPluginHostAdapterOptions,
): PluginHostAdapter {
  const fallback = fallbackWebAdapter ?? createWebPluginHostAdapter();
  const hostFetcher = resolveHostFetcher(hostPluginsBridge, options);
  const sourceAdapter =
    hostFetcher === undefined
      ? fallback
      : createWebPluginHostAdapter({ fetcher: hostFetcher });

  async function synthesizeStateFromHostList(): Promise<PersistedPluginStoreState | null> {
    const entries = await hostPluginsBridge.list();
    if (entries.length === 0) return null;

    const plugins: InstalledPluginRecord[] = [];
    for (const entry of entries) {
      const manifest = buildHostEntryManifest(
        entry,
        `Electron plugin "${entry.id}"`,
      );
      const source = installSourceToSourceSpec(
        entry.installSource,
        entry.id,
      ) ?? {
        kind: 'index' as const,
        indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
        pluginId: entry.id,
      };
      plugins.push({
        id: entry.id,
        manifest,
        source,
        enabled: true,
        status: 'disabled',
        installedAt: toIsoTimestamp(entry.installedAt),
        updatedAt: toIsoTimestamp(entry.updatedAt),
        reloadNonce: 1,
      });
    }
    return {
      schemaVersion: 1,
      indexUrls: [],
      plugins,
    };
  }

  async function resolveSource(
    source: PluginSourceSpec,
    indexes: readonly PluginIndexDocument[],
  ): Promise<ResolvedPluginSource> {
    if (source.kind === 'local') {
      if (typeof hostPluginsBridge.installLocalDir !== 'function') {
        throw new Error(
          'Local directory plugins (local:) require an Electron host bridge with installLocalDir support.',
        );
      }
      const entry = await hostPluginsBridge.installLocalDir(source.path);
      const manifest = buildHostEntryManifest(
        entry,
        `Electron local plugin "${entry.id}"`,
      );
      return { manifest };
    }

    const resolved = await sourceAdapter.resolveSource(source, indexes);
    if (resolved.code !== undefined && resolved.builtinId === undefined) {
      const installSource = pluginSourceToInstallSource(source);
      const archiveInfo = resolvedArchiveInfo.get(resolved);
      if (
        archiveInfo !== undefined &&
        typeof hostPluginsBridge.installTarGz === 'function'
      ) {
        await hostPluginsBridge.installTarGz(
          {
            ...resolved.manifest,
            entry: archiveInfo.entryPath,
            installSource,
          },
          archiveInfo.bytes,
          { installSource },
        );
      } else {
        await hostPluginsBridge.install(
          {
            ...resolved.manifest,
            entry: 'index.js',
            installSource,
          },
          { 'index.js': resolved.code },
        );
      }
    }
    return resolved;
  }

  async function loadExtension(
    record: InstalledPluginRecord,
  ): Promise<ExtensionDefinition> {
    if (record.manifest.entry.startsWith('builtin://')) {
      return fallback.loadExtension(record);
    }

    let entryPath = 'index.js';
    if (isRelativePluginEntry(record.manifest.entry)) {
      entryPath = cleanEntryPath(record.manifest.entry);
    } else if (isTarballUrl(record.manifest.entry)) {
      try {
        const entries = await hostPluginsBridge.list();
        const listed = entries.find((entry) => entry.id === record.id);
        if (
          listed !== undefined &&
          isRelativePluginEntry(listed.manifest.entry)
        ) {
          entryPath = cleanEntryPath(listed.manifest.entry);
        }
      } catch {
        // Fall back to the conventional bundled entry name.
      }
    }

    if (
      hasActiveBrowserImportMap() &&
      isRelativePluginEntry(record.manifest.entry)
    ) {
      const protocolUrl =
        typeof hostPluginsBridge.protocolUrl === 'function'
          ? hostPluginsBridge.protocolUrl(
              record.id,
              record.manifest.entry,
              record.reloadNonce,
            )
          : buildPluginProtocolUrl(
              record.id,
              record.manifest.entry,
              record.reloadNonce,
            );
      if (typeof protocolUrl === 'string' && protocolUrl.length > 0) {
        try {
          return await loadEsmFromUrl(protocolUrl, {
            id: record.id,
            version: record.manifest.version,
          });
        } catch {
          // Fall back to disk read + ESM code loading below.
        }
      }
    }

    let code: string | undefined;
    try {
      const bytes = await hostPluginsBridge.readFile(record.id, entryPath);
      code = new TextDecoder().decode(bytes);
    } catch {
      code = undefined;
    }
    if (code !== undefined) {
      const baseUrl =
        record.manifest.entry.startsWith('http://') ||
        record.manifest.entry.startsWith('https://')
          ? record.manifest.entry
          : undefined;
      return loadEsmFromCode(code, {
        id: record.id,
        version: record.manifest.version,
        reloadNonce: record.reloadNonce,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
      });
    }
    return fallback.loadExtension(record);
  }

  async function loadPersistedState(): Promise<PersistedPluginStoreState | null> {
    if (typeof hostPluginsBridge.loadState === 'function') {
      try {
        const rawState = await hostPluginsBridge.loadState();
        if (rawState !== null && rawState !== undefined) {
          const parsed = parsePersistedState(rawState);
          if (parsed !== null) return parsed;
        }
      } catch {
        // Disk state API failures fall back to disk plugin discovery only.
      }
      return synthesizeStateFromHostList();
    }
    const persisted = await fallback.loadPersistedState();
    if (persisted !== null) return persisted;
    return synthesizeStateFromHostList();
  }

  async function savePersistedState(
    state: PersistedPluginStoreState,
  ): Promise<void> {
    if (typeof hostPluginsBridge.saveState === 'function') {
      await hostPluginsBridge.saveState(
        state as unknown as Record<string, unknown>,
      );
      return;
    }
    return fallback.savePersistedState(state);
  }

  return {
    fetchIndex(url: string): Promise<PluginIndexDocument> {
      return sourceAdapter.fetchIndex(url);
    },
    resolveSource,
    loadExtension,
    loadPersistedState,
    savePersistedState,
    onUninstall(id: string): Promise<void> {
      return hostPluginsBridge.remove(id).then(() => undefined);
    },
  };
}
