import type { ExtensionDefinition } from '@typetree/plugin-sdk';
import {
  BUILTIN_DEV_INDEX_URL,
  BUILTIN_OFFICIAL_INDEX_URL,
  DEV_BUILTIN_INDEX,
  OFFICIAL_BUILTIN_INDEX,
} from './builtin-index.js';
import { loadEsmFromCode, normalizePluginModule } from './esm-loader.js';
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
  ): Promise<unknown>;
  remove(id: string): Promise<boolean>;
  readFile(id: string, relativePath: string): Promise<Uint8Array>;
}

export const DEFAULT_STORAGE_KEY = 'typetree.plugins.v1' as const;

const ESM_EXTERNAL_QUERY =
  'bundle&external=@typetree/kernel,@typetree/core,@typetree/plugin-sdk,@typetree/ui-shell';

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
  if (options?.fetcher !== undefined) return options.fetcher;
  return (input, init) => globalThis.fetch(input, init);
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
  const storage = resolveWebStorage(options);
  const storageKey = options?.storageKey ?? DEFAULT_STORAGE_KEY;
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

        const manifest = buildValidatedManifest(
          {
            id: source.packageName,
            name: resolvedName,
            version: resolvedVersion,
            description: resolvedDescription,
            entry: moduleUrl,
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

        const manifest = buildValidatedManifest(
          {
            id: resolvedId,
            name: resolvedName,
            version: resolvedVersion,
            description: resolvedDescription,
            entry: moduleUrl,
          },
          'GitHub',
        );

        return { manifest, code, moduleUrl };
      }
      case 'url': {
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

    if (record.cachedCode !== undefined) {
      return loadEsmFromCode(record.cachedCode, {
        id: record.id,
        version: record.manifest.version,
        reloadNonce: record.reloadNonce,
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
    });
  }

  async function loadPersistedState(): Promise<PersistedPluginStoreState | null> {
    if (storage === undefined) return null;
    let raw: string | null;
    try {
      raw = storage.getItem(storageKey);
    } catch {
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
    if (storage === undefined) return;
    let serialized: string;
    try {
      serialized = JSON.stringify(state);
    } catch {
      return;
    }
    try {
      storage.setItem(storageKey, serialized);
    } catch {
      // Ignore storage quota / security failures so plugins still run in memory.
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
      candidate = {
        kind: 'inline',
        id: source.id ?? fallbackId,
        ...(source.path !== undefined ? { name: source.path } : {}),
        code: '',
      };
      break;
  }
  const validated = validatePluginSourceSpec(candidate);
  return validated.ok ? validated.source : undefined;
}

export function createElectronPluginHostAdapter(
  hostPluginsBridge: ElectronHostPluginsBridge,
  fallbackWebAdapter?: PluginHostAdapter,
): PluginHostAdapter {
  const fallback = fallbackWebAdapter ?? createWebPluginHostAdapter();

  async function resolveSource(
    source: PluginSourceSpec,
    indexes: readonly PluginIndexDocument[],
  ): Promise<ResolvedPluginSource> {
    const resolved = await fallback.resolveSource(source, indexes);
    if (resolved.code !== undefined && resolved.builtinId === undefined) {
      const installSource = pluginSourceToInstallSource(source);
      await hostPluginsBridge.install(
        {
          id: resolved.manifest.id,
          name: resolved.manifest.name,
          version: resolved.manifest.version,
          description: resolved.manifest.description,
          entry: 'index.js',
          installSource,
        },
        { 'index.js': resolved.code },
      );
    }
    return resolved;
  }

  async function loadExtension(
    record: InstalledPluginRecord,
  ): Promise<ExtensionDefinition> {
    if (record.manifest.entry.startsWith('builtin://')) {
      return fallback.loadExtension(record);
    }
    let code: string | undefined;
    try {
      const bytes = await hostPluginsBridge.readFile(record.id, 'index.js');
      code = new TextDecoder().decode(bytes);
    } catch {
      code = undefined;
    }
    if (code !== undefined) {
      return loadEsmFromCode(code, {
        id: record.id,
        version: record.manifest.version,
        reloadNonce: record.reloadNonce,
      });
    }
    return fallback.loadExtension(record);
  }

  async function loadPersistedState(): Promise<PersistedPluginStoreState | null> {
    const persisted = await fallback.loadPersistedState();
    if (persisted !== null) return persisted;
    const entries = await hostPluginsBridge.list();
    if (entries.length === 0) return null;

    const plugins: InstalledPluginRecord[] = [];
    for (const entry of entries) {
      const manifest = buildValidatedManifest(
        {
          id: entry.manifest.id,
          name: entry.manifest.name,
          version: entry.manifest.version,
          description:
            typeof entry.manifest.description === 'string'
              ? entry.manifest.description
              : '',
          entry: entry.manifest.entry,
        },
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

  return {
    fetchIndex(url: string): Promise<PluginIndexDocument> {
      return fallback.fetchIndex(url);
    },
    resolveSource,
    loadExtension,
    loadPersistedState,
    savePersistedState(state: PersistedPluginStoreState): Promise<void> {
      return fallback.savePersistedState(state);
    },
    onUninstall(id: string): Promise<void> {
      return hostPluginsBridge.remove(id).then(() => undefined);
    },
  };
}
