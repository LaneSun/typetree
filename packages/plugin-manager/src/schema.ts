import type { ExtensionCapabilities } from '@typetree/plugin-sdk';

export type PluginRuntimeTarget = 'universal' | 'desktop';

export type PluginSourceSpec =
  | {
      readonly kind: 'index';
      readonly indexUrl: string;
      readonly pluginId: string;
      readonly version?: string;
    }
  | {
      readonly kind: 'npm';
      readonly packageName: string;
      readonly version?: string;
      readonly subpath?: string;
    }
  | {
      readonly kind: 'github';
      readonly owner: string;
      readonly repo: string;
      readonly ref?: string;
      readonly entry?: string;
    }
  | {
      readonly kind: 'url';
      readonly url: string;
    }
  | {
      readonly kind: 'local';
      readonly path: string;
    }
  | {
      readonly kind: 'inline';
      readonly id: string;
      readonly name?: string;
      readonly code: string;
    };

export interface PluginContributesSummary {
  readonly codecs?: readonly string[];
  readonly lenses?: readonly string[];
  readonly commands?: readonly string[];
  readonly transforms?: readonly string[];
  readonly panels?: readonly string[];
  readonly statusItems?: readonly string[];
  readonly schemas?: readonly string[];
  readonly fileExtensions?: readonly string[];
}

export interface PluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly author?: string;
  readonly homepage?: string;
  readonly repository?: string;
  readonly entry: string;
  readonly engineApi?: string;
  readonly tags?: readonly string[];
  readonly contributes?: PluginContributesSummary;
  readonly icon?: string;
  readonly runtime?: PluginRuntimeTarget;
}

export interface PluginIndexEntry extends PluginManifest {
  readonly source?: PluginSourceSpec;
  readonly builtin?: boolean;
  readonly featured?: boolean;
}

export interface PluginIndexDocument {
  readonly schemaVersion: 1;
  readonly name: string;
  readonly url: string;
  readonly updatedAt: string;
  readonly plugins: readonly PluginIndexEntry[];
}

export type PluginRecordStatus =
  | 'installed'
  | 'loading'
  | 'active'
  | 'disabled'
  | 'error';

export interface InstalledPluginRecord {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly source: PluginSourceSpec;
  readonly enabled: boolean;
  readonly status: PluginRecordStatus;
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly reloadNonce: number;
  readonly activateMs?: number;
  readonly slowPlugin?: boolean;
  readonly capabilities?: ExtensionCapabilities;
  readonly error?: string;
  readonly cachedCode?: string;
}

export interface PersistedPluginStoreState {
  readonly schemaVersion: 1;
  readonly indexUrls: readonly string[];
  readonly plugins: readonly InstalledPluginRecord[];
}

export interface PluginTelemetryEntry {
  readonly id: string;
  readonly name: string;
  readonly status: PluginRecordStatus;
  readonly activateMs: number | undefined;
  readonly slowPlugin: boolean;
  readonly capabilities: ExtensionCapabilities | undefined;
  readonly error?: string;
}

type UnknownRecord = Record<string, unknown>;

class ValidationFailure extends Error {}

function invalid(message: string): never {
  throw new ValidationFailure(message);
}

function isPlainRecord(value: unknown): value is UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(record: UnknownRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function readOwn(record: UnknownRecord, key: string): unknown {
  return hasOwn(record, key) ? record[key] : undefined;
}

function requirePlainRecord(value: unknown, label: string): UnknownRecord {
  if (!isPlainRecord(value)) {
    invalid(`${label} must be a plain object.`);
  }
  return value;
}

function requireTrimmedString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    invalid(`${label} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    invalid(`${label} must be a non-empty string.`);
  }
  return trimmed;
}

function optionalTrimmedString(
  record: UnknownRecord,
  key: string,
  label: string,
): string | undefined {
  if (!hasOwn(record, key)) return undefined;
  const value = record[key];
  if (value === undefined) return undefined;
  return requireTrimmedString(value, label);
}

function requireStringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value)) {
    invalid(`${label} must be an array of strings.`);
  }
  const result: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const item: unknown = value[index];
    if (typeof item !== 'string') {
      invalid(`${label}[${index}] must be a string.`);
    }
    result.push(item);
  }
  return result;
}

const CONTRIBUTES_FIELDS = [
  'codecs',
  'lenses',
  'commands',
  'transforms',
  'panels',
  'statusItems',
  'schemas',
  'fileExtensions',
] as const;

const CONTRIBUTES_FIELD_SET = new Set<string>(CONTRIBUTES_FIELDS);

function validateContributes(
  value: unknown,
  label: string,
): PluginContributesSummary {
  const record = requirePlainRecord(value, label);
  for (const key of Object.keys(record)) {
    if (!CONTRIBUTES_FIELD_SET.has(key)) {
      invalid(`${label} contains unknown field "${key}".`);
    }
  }

  const readField = (key: string): readonly string[] | undefined => {
    if (!hasOwn(record, key)) return undefined;
    const fieldValue = record[key];
    if (fieldValue === undefined) return undefined;
    return requireStringArray(fieldValue, `${label}.${key}`);
  };

  const codecs = readField('codecs');
  const lenses = readField('lenses');
  const commands = readField('commands');
  const transforms = readField('transforms');
  const panels = readField('panels');
  const statusItems = readField('statusItems');
  const schemas = readField('schemas');
  const fileExtensions = readField('fileExtensions');

  return {
    ...(codecs !== undefined ? { codecs } : {}),
    ...(lenses !== undefined ? { lenses } : {}),
    ...(commands !== undefined ? { commands } : {}),
    ...(transforms !== undefined ? { transforms } : {}),
    ...(panels !== undefined ? { panels } : {}),
    ...(statusItems !== undefined ? { statusItems } : {}),
    ...(schemas !== undefined ? { schemas } : {}),
    ...(fileExtensions !== undefined ? { fileExtensions } : {}),
  };
}

function requireSafeId(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    invalid(`${label} must be a string.`);
  }
  if (
    value.includes('..') ||
    value.includes('\\') ||
    value.includes('\0') ||
    /\s/.test(value)
  ) {
    invalid(
      `${label} contains invalid characters (whitespace, "..", "\\\\", or NUL).`,
    );
  }
  if (value.trim().length === 0) {
    invalid(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

function validateManifestRecord(raw: unknown, label: string): PluginManifest {
  const record = requirePlainRecord(raw, label);

  const id = requireSafeId(readOwn(record, 'id'), `${label}.id`);
  const name = requireTrimmedString(readOwn(record, 'name'), `${label}.name`);
  const version = requireTrimmedString(
    readOwn(record, 'version'),
    `${label}.version`,
  );
  const description = readOwn(record, 'description');
  if (typeof description !== 'string') {
    invalid(`${label}.description must be a string.`);
  }
  const entry = requireTrimmedString(
    readOwn(record, 'entry'),
    `${label}.entry`,
  );

  const author = optionalTrimmedString(record, 'author', `${label}.author`);
  const homepage = optionalTrimmedString(
    record,
    'homepage',
    `${label}.homepage`,
  );
  const repository = optionalTrimmedString(
    record,
    'repository',
    `${label}.repository`,
  );
  const engineApi = optionalTrimmedString(
    record,
    'engineApi',
    `${label}.engineApi`,
  );
  const icon = optionalTrimmedString(record, 'icon', `${label}.icon`);

  let tags: readonly string[] | undefined;
  if (hasOwn(record, 'tags')) {
    const tagsValue = record['tags'];
    if (tagsValue !== undefined) {
      tags = requireStringArray(tagsValue, `${label}.tags`);
    }
  }

  let contributes: PluginContributesSummary | undefined;
  if (hasOwn(record, 'contributes')) {
    const contributesValue = record['contributes'];
    if (contributesValue !== undefined) {
      contributes = validateContributes(
        contributesValue,
        `${label}.contributes`,
      );
    }
  }

  let runtime: PluginRuntimeTarget | undefined;
  if (hasOwn(record, 'runtime')) {
    const runtimeValue = record['runtime'];
    if (runtimeValue !== undefined) {
      if (runtimeValue !== 'universal' && runtimeValue !== 'desktop') {
        invalid(`${label}.runtime must be "universal" or "desktop".`);
      }
      runtime = runtimeValue;
    }
  }

  return {
    id,
    name,
    version,
    description,
    ...(author !== undefined ? { author } : {}),
    ...(homepage !== undefined ? { homepage } : {}),
    ...(repository !== undefined ? { repository } : {}),
    entry,
    ...(engineApi !== undefined ? { engineApi } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(contributes !== undefined ? { contributes } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(runtime !== undefined ? { runtime } : {}),
  };
}

function validateSafePathSegment(value: unknown, label: string): string {
  const segment = requireTrimmedString(value, label);
  if (
    segment === '.' ||
    segment === '..' ||
    segment.includes('..') ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('\0') ||
    /\s/.test(segment)
  ) {
    invalid(`${label} contains invalid characters.`);
  }
  return segment;
}

function validateSourceRecord(raw: unknown, label: string): PluginSourceSpec {
  const record = requirePlainRecord(raw, label);
  const kind = readOwn(record, 'kind');

  switch (kind) {
    case 'index': {
      const indexUrl = requireTrimmedString(
        readOwn(record, 'indexUrl'),
        `${label}.indexUrl`,
      );
      const pluginId = requireTrimmedString(
        readOwn(record, 'pluginId'),
        `${label}.pluginId`,
      );
      if (pluginId.includes('..') || pluginId.includes('\\') || pluginId.includes('\0') || /\s/.test(pluginId)) {
        invalid(`${label}.pluginId contains invalid characters.`);
      }
      const version = optionalTrimmedString(
        record,
        'version',
        `${label}.version`,
      );
      return {
        kind: 'index',
        indexUrl,
        pluginId,
        ...(version !== undefined ? { version } : {}),
      };
    }
    case 'npm': {
      const packageName = requireTrimmedString(
        readOwn(record, 'packageName'),
        `${label}.packageName`,
      );
      if (
        packageName.includes('..') ||
        packageName.includes('\\') ||
        packageName.includes('\0') ||
        /\s/.test(packageName)
      ) {
        invalid(`${label}.packageName contains invalid characters.`);
      }
      const version = optionalTrimmedString(
        record,
        'version',
        `${label}.version`,
      );
      let subpath: string | undefined;
      if (hasOwn(record, 'subpath')) {
        const subpathValue = record['subpath'];
        if (subpathValue !== undefined) {
          subpath = requireTrimmedString(subpathValue, `${label}.subpath`);
          if (
            subpath.startsWith('/') ||
            subpath.endsWith('/') ||
            subpath.includes('\\') ||
            subpath.includes('\0') ||
            subpath.split('/').some((part) => part === '..' || part.length === 0)
          ) {
            invalid(`${label}.subpath contains invalid path segments.`);
          }
        }
      }
      return {
        kind: 'npm',
        packageName,
        ...(version !== undefined ? { version } : {}),
        ...(subpath !== undefined ? { subpath } : {}),
      };
    }
    case 'github': {
      const owner = validateSafePathSegment(
        readOwn(record, 'owner'),
        `${label}.owner`,
      );
      const repo = validateSafePathSegment(
        readOwn(record, 'repo'),
        `${label}.repo`,
      );
      const ref = optionalTrimmedString(record, 'ref', `${label}.ref`);
      const entry = optionalTrimmedString(record, 'entry', `${label}.entry`);
      return {
        kind: 'github',
        owner,
        repo,
        ...(ref !== undefined ? { ref } : {}),
        ...(entry !== undefined ? { entry } : {}),
      };
    }
    case 'url': {
      const url = requireTrimmedString(readOwn(record, 'url'), `${label}.url`);
      return { kind: 'url', url };
    }
    case 'local': {
      const path = requireTrimmedString(
        readOwn(record, 'path'),
        `${label}.path`,
      );
      if (path.includes('\0')) {
        invalid(`${label}.path contains invalid characters.`);
      }
      return { kind: 'local', path };
    }
    case 'inline': {
      const id = requireTrimmedString(readOwn(record, 'id'), `${label}.id`);
      if (
        id.includes('..') ||
        id.includes('\\') ||
        id.includes('\0') ||
        /\s/.test(id)
      ) {
        invalid(`${label}.id contains invalid characters.`);
      }
      const name = optionalTrimmedString(record, 'name', `${label}.name`);
      const code = readOwn(record, 'code');
      if (typeof code !== 'string') {
        invalid(`${label}.code must be a string.`);
      }
      return {
        kind: 'inline',
        id,
        ...(name !== undefined ? { name } : {}),
        code,
      };
    }
    default:
      invalid(
        `${label}.kind must be one of "index", "npm", "github", "url", "local", or "inline".`,
      );
  }
}

export function validatePluginSourceSpec(
  raw: unknown,
):
  | { readonly ok: true; readonly source: PluginSourceSpec }
  | { readonly ok: false; readonly error: string } {
  try {
    const source = validateSourceRecord(raw, 'Plugin source');
    return { ok: true, source };
  } catch (error) {
    if (error instanceof ValidationFailure) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

export function validatePluginManifest(
  raw: unknown,
):
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly error: string } {
  try {
    const manifest = validateManifestRecord(raw, 'Plugin manifest');
    return { ok: true, manifest };
  } catch (error) {
    if (error instanceof ValidationFailure) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

export function validatePluginIndexDocument(
  raw: unknown,
  fallbackUrl: string,
):
  | { readonly ok: true; readonly index: PluginIndexDocument }
  | { readonly ok: false; readonly error: string } {
  try {
    const record = requirePlainRecord(raw, 'Plugin index');
    if (readOwn(record, 'schemaVersion') !== 1) {
      invalid('Plugin index.schemaVersion must be 1.');
    }
    const name = requireTrimmedString(
      readOwn(record, 'name'),
      'Plugin index.name',
    );
    const updatedAt = readOwn(record, 'updatedAt');
    if (typeof updatedAt !== 'string') {
      invalid('Plugin index.updatedAt must be a string.');
    }

    const rawUrl = readOwn(record, 'url');
    const url =
      typeof rawUrl === 'string' && rawUrl.trim().length > 0
        ? rawUrl.trim()
        : fallbackUrl;

    const pluginsRaw = readOwn(record, 'plugins');
    if (!Array.isArray(pluginsRaw)) {
      invalid('Plugin index.plugins must be an array.');
    }

    const seenIds = new Set<string>();
    const plugins: PluginIndexEntry[] = [];
    for (let index = 0; index < pluginsRaw.length; index++) {
      const entryRaw: unknown = pluginsRaw[index];
      const entryLabel = `Plugin index.plugins[${index}]`;
      const entryRecord = requirePlainRecord(entryRaw, entryLabel);
      const manifest = validateManifestRecord(entryRecord, entryLabel);
      if (seenIds.has(manifest.id)) {
        invalid(`Duplicate plugin id "${manifest.id}" in plugin index.`);
      }
      seenIds.add(manifest.id);

      let source: PluginSourceSpec | undefined;
      if (hasOwn(entryRecord, 'source')) {
        const sourceValue = entryRecord['source'];
        if (sourceValue !== undefined) {
          source = validateSourceRecord(sourceValue, `${entryLabel}.source`);
        }
      }

      let builtin: boolean | undefined;
      if (hasOwn(entryRecord, 'builtin')) {
        const builtinValue = entryRecord['builtin'];
        if (builtinValue !== undefined) {
          if (typeof builtinValue !== 'boolean') {
            invalid(`${entryLabel}.builtin must be a boolean.`);
          }
          builtin = builtinValue;
        }
      }

      let featured: boolean | undefined;
      if (hasOwn(entryRecord, 'featured')) {
        const featuredValue = entryRecord['featured'];
        if (featuredValue !== undefined) {
          if (typeof featuredValue !== 'boolean') {
            invalid(`${entryLabel}.featured must be a boolean.`);
          }
          featured = featuredValue;
        }
      }

      const entry: PluginIndexEntry = {
        ...manifest,
        ...(source !== undefined ? { source } : {}),
        ...(builtin !== undefined ? { builtin } : {}),
        ...(featured !== undefined ? { featured } : {}),
      };
      plugins.push(entry);
    }

    return {
      ok: true,
      index: {
        schemaVersion: 1,
        name,
        url,
        updatedAt,
        plugins,
      },
    };
  } catch (error) {
    if (error instanceof ValidationFailure) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
