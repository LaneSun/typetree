import {
  loadAndResolveRemoteSchema,
  type ResolvedSchemaResult,
} from '@typetree/plugin-json';

const JSON_SCHEMA_META_PREFIX_RE = /^https?:\/\/json-schema\.org\//i;
const HTTP_URI_RE = /^https?:\/\//i;
const RELATIVE_URI_RE = /^\.{1,2}\//;
const LOCAL_ABSOLUTE_PATH_RE = /^(?:\/|[A-Za-z]:[\\/])/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isExternalSchemaUri(uri: string, hasBaseUri = false): boolean {
  const trimmed = uri.trim();
  if (trimmed.length === 0 || trimmed.startsWith('#')) return false;
  if (JSON_SCHEMA_META_PREFIX_RE.test(trimmed)) return false;
  if (HTTP_URI_RE.test(trimmed)) return true;
  if (
    hasBaseUri &&
    (RELATIVE_URI_RE.test(trimmed) || LOCAL_ABSOLUTE_PATH_RE.test(trimmed))
  ) {
    return true;
  }
  return false;
}

export function resolveSchemaUriWithBase(
  uri: string,
  baseUri?: string,
): string {
  const trimmed = uri.trim();
  if (!RELATIVE_URI_RE.test(trimmed) || !baseUri || baseUri.length === 0) {
    return trimmed;
  }
  const normalizedBase = baseUri.replace(/\\/g, '/');
  const slash = normalizedBase.lastIndexOf('/');
  const baseDir = slash >= 0 ? normalizedBase.slice(0, slash) : '';
  const absolute = normalizedBase.startsWith('/');
  const parts = `${baseDir}/${trimmed}`.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!absolute) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }
  return `${absolute ? '/' : ''}${stack.join('/')}`;
}

export function deriveRemoteSchemaName(
  uri: string,
  schema: Record<string, unknown>,
): string {
  const title = schema['title'];
  if (typeof title === 'string' && title.trim().length > 0) {
    return title.trim();
  }
  const withoutFragment = uri.split('#')[0] ?? '';
  const withoutQuery = withoutFragment.split('?')[0] ?? '';
  const segments = withoutQuery.split(/[\\/]/).filter((part) => part.length > 0);
  const last = segments[segments.length - 1];
  return last !== undefined && last.length > 0 ? last : uri;
}

export interface RemoteSchemaHydratorOptions {
  readonly fetchJson?: (
    uri: string,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
  readonly hostNetFetch?: (
    url: string,
    init?: {
      readonly method?: string;
      readonly headers?: Readonly<Record<string, string>>;
    },
  ) => Promise<{
    readonly status: number;
    readonly ok: boolean;
    readonly bodyText: string;
  }>;
  readonly hostFsReadText?: (filePath: string) => Promise<string>;
  readonly isInCatalog: (uri: string) => boolean;
  readonly onResolved: (
    uri: string,
    name: string,
    resolved: ResolvedSchemaResult,
  ) => void;
  readonly onWarning?: (uri: string, message: string) => void;
}

export interface RemoteSchemaHydrator {
  ensureSchemaUri(uri: string | null | undefined, baseUri?: string): Promise<boolean>;
  dispose(): void;
}

export function createRemoteSchemaHydrator(
  options: RemoteSchemaHydratorOptions,
): RemoteSchemaHydrator {
  const cache = new Map<string, Record<string, unknown>>();
  const inFlight = new Map<string, Promise<boolean>>();
  const failed = new Set<string>();
  const abortController = new AbortController();
  let disposed = false;

  const defaultFetchJson = async (
    uri: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    if (options.fetchJson !== undefined) {
      const loaded = await options.fetchJson(uri, signal);
      if (!isPlainObject(loaded)) {
        throw new Error('Fetched schema must be a JSON object');
      }
      return loaded;
    }
    if (HTTP_URI_RE.test(uri)) {
      let parsed: unknown;
      if (options.hostNetFetch !== undefined) {
        const response = await options.hostNetFetch(uri, {
          method: 'GET',
          headers: { accept: 'application/schema+json, application/json' },
        });
        if (!response.ok) {
          throw new Error(
            `Failed to fetch schema "${uri}" (HTTP ${response.status})`,
          );
        }
        parsed = JSON.parse(response.bodyText) as unknown;
      } else if (typeof globalThis.fetch === 'function') {
        const response = await globalThis.fetch(uri, {
          ...(signal ? { signal } : {}),
          headers: { accept: 'application/schema+json, application/json' },
        });
        if (!response.ok) {
          throw new Error(
            `Failed to fetch schema "${uri}" (HTTP ${response.status})`,
          );
        }
        parsed = (await response.json()) as unknown;
      } else {
        throw new Error('No fetch implementation available');
      }
      if (!isPlainObject(parsed)) {
        throw new Error('Fetched schema must be a JSON object');
      }
      return parsed;
    }
    if (options.hostFsReadText !== undefined) {
      const text = await options.hostFsReadText(uri);
      const parsed = JSON.parse(text) as unknown;
      if (!isPlainObject(parsed)) {
        throw new Error('Fetched schema must be a JSON object');
      }
      return parsed;
    }
    throw new Error('Unsupported schema URI');
  };

  const ensureSchemaUri = (
    uri: string | null | undefined,
    baseUri?: string,
  ): Promise<boolean> => {
    if (disposed || !uri) return Promise.resolve(false);
    const trimmed = uri.trim();
    if (trimmed.length === 0) return Promise.resolve(false);
    if (options.isInCatalog(trimmed)) return Promise.resolve(true);
    if (
      !isExternalSchemaUri(
        trimmed,
        Boolean(baseUri !== undefined && baseUri.length > 0),
      )
    ) {
      return Promise.resolve(false);
    }
    const key = baseUri ? `${baseUri}\0${trimmed}` : trimmed;
    if (failed.has(key)) return Promise.resolve(false);
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;
    const task = (async (): Promise<boolean> => {
      try {
        const result = await loadAndResolveRemoteSchema(trimmed, {
          fetchJson: defaultFetchJson,
          ...(baseUri ? { baseUri } : {}),
          cache,
          signal: abortController.signal,
        });
        if (disposed) return false;
        for (const warning of result.warnings) {
          options.onWarning?.(trimmed, warning);
        }
        if (Object.keys(result.schema).length === 0) {
          failed.add(key);
          return false;
        }
        options.onResolved(
          trimmed,
          deriveRemoteSchemaName(trimmed, result.schema),
          result,
        );
        return true;
      } catch (error) {
        failed.add(key);
        const message = error instanceof Error ? error.message : String(error);
        options.onWarning?.(trimmed, message);
        return false;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, task);
    return task;
  };

  return {
    ensureSchemaUri,
    dispose() {
      if (disposed) return;
      disposed = true;
      abortController.abort();
      inFlight.clear();
      failed.clear();
      cache.clear();
    },
  };
}
