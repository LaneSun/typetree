export interface RemoteSchemaLoaderOptions {
  readonly fetchJson: (
    uri: string,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
  readonly baseUri?: string;
  readonly maxDepth?: number;
  readonly cache?: Map<string, Record<string, unknown>>;
  readonly signal?: AbortSignal;
}

export interface ResolvedSchemaResult {
  readonly schema: Record<string, unknown>;
  readonly resolvedUris: readonly string[];
  readonly warnings: readonly string[];
}

const URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const DEFAULT_MAX_DEPTH = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stripFragment(uri: string): string {
  const index = uri.indexOf('#');
  return index === -1 ? uri : uri.slice(0, index);
}

function normalizeAbsoluteUri(uri: string): string {
  try {
    const parsed = new URL(uri);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return stripFragment(uri);
  }
}

function resolvePosixPath(base: string, target: string): string {
  const absolute = target.startsWith('/') || base.startsWith('/');
  let baseDir: string[];
  if (target.startsWith('/') || base.length === 0) {
    baseDir = [];
  } else {
    const baseSegments = base.split('/');
    baseDir = base.endsWith('/')
      ? baseSegments
      : baseSegments.slice(0, -1);
  }
  const segments: string[] = [];
  for (const segment of baseDir) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') {
        segments.pop();
      } else if (!absolute) {
        segments.push('..');
      }
      continue;
    }
    segments.push(segment);
  }
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') {
        segments.pop();
      } else if (!absolute) {
        segments.push('..');
      }
      continue;
    }
    segments.push(segment);
  }
  if (absolute && segments.length === 0) return '/';
  return `${absolute ? '/' : ''}${segments.join('/')}`;
}

function normalizeDocUri(uri: string): string {
  const withoutFragment = stripFragment(uri);
  if (URI_SCHEME_RE.test(withoutFragment)) {
    return normalizeAbsoluteUri(withoutFragment);
  }
  return resolvePosixPath('', withoutFragment);
}

function resolveUriAgainstBase(
  target: string,
  baseUri: string | undefined,
): string {
  if (URI_SCHEME_RE.test(target)) {
    return normalizeAbsoluteUri(target);
  }
  const base =
    baseUri === undefined || baseUri.length === 0
      ? undefined
      : stripFragment(baseUri);
  if (base !== undefined && URI_SCHEME_RE.test(base)) {
    try {
      const resolved = new URL(target, base);
      resolved.hash = '';
      return resolved.toString();
    } catch {
      // Fall through to POSIX resolution for non-URL schemes.
    }
  }
  return resolvePosixPath(base ?? '', target);
}

function decodePointerToken(token: string): string {
  let decoded = token;
  if (decoded.includes('%')) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep the raw token when percent-decoding fails.
    }
  }
  return decoded.replace(/~1/g, '/').replace(/~0/g, '~');
}

function selectByPointer(
  document: Record<string, unknown>,
  fragment: string,
): unknown {
  if (fragment === '' || fragment === '#') return document;
  let pointer = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  if (pointer === '') return document;
  if (pointer.includes('%')) {
    try {
      pointer = decodeURIComponent(pointer);
    } catch {
      // Keep the raw pointer when percent-decoding fails.
    }
  }
  if (!pointer.startsWith('/')) return undefined;
  let current: unknown = document;
  for (const rawToken of pointer.slice(1).split('/')) {
    const token = decodePointerToken(rawToken);
    if (Array.isArray(current)) {
      const index = Number(token);
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= current.length
      ) {
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (isRecord(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, token)) {
        return undefined;
      }
      current = current[token];
      continue;
    }
    return undefined;
  }
  return current;
}

function stableKeyFor(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}`;
}

export async function loadAndResolveRemoteSchema(
  schemaOrUri: string | Record<string, unknown>,
  options: RemoteSchemaLoaderOptions,
): Promise<ResolvedSchemaResult> {
  const maxDepth =
    options.maxDepth !== undefined &&
    Number.isFinite(options.maxDepth) &&
    options.maxDepth >= 0
      ? Math.floor(options.maxDepth)
      : DEFAULT_MAX_DEPTH;
  const cache = options.cache ?? new Map<string, Record<string, unknown>>();
  const warnings: string[] = [];
  const resolvedUris: string[] = [];
  const seenUris = new Set<string>();
  const externalDefs = new Map<string, unknown>();
  const resolvedRefKeys = new Map<string, string>();
  const activeRefs = new Set<string>();
  const baseUri =
    options.baseUri !== undefined && options.baseUri.length > 0
      ? normalizeDocUri(options.baseUri)
      : undefined;

  const recordResolvedUri = (uri: string): void => {
    if (seenUris.has(uri)) return;
    seenUris.add(uri);
    resolvedUris.push(uri);
  };

  const getDocument = async (
    uri: string,
  ): Promise<Record<string, unknown>> => {
    const cached = cache.get(uri);
    if (cached !== undefined) return cached;
    if (options.signal?.aborted === true) {
      throw new Error('Schema loading aborted');
    }
    const loaded = await options.fetchJson(uri, options.signal);
    if (!isRecord(loaded)) {
      throw new Error('Fetched schema must be a JSON object');
    }
    cache.set(uri, loaded);
    return loaded;
  };

  const resolveExternalRef = async (
    ref: string,
    currentDocUri: string | undefined,
    depth: number,
  ): Promise<string | null> => {
    const trimmed = ref.trim();
    const hashIndex = trimmed.indexOf('#');
    const targetPart = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex);
    const fragment = hashIndex === -1 ? '' : trimmed.slice(hashIndex);
    if (targetPart.length === 0) return null;

    const targetUri = resolveUriAgainstBase(targetPart, currentDocUri);
    if (depth >= maxDepth) {
      warnings.push(
        `Maximum $ref resolution depth (${maxDepth}) exceeded while resolving "${ref}"`,
      );
      return null;
    }
    const identity = `${targetUri}${fragment}`;
    if (activeRefs.has(identity)) {
      warnings.push(
        `Circular $ref detected while resolving "${ref}" (${targetUri})`,
      );
      return null;
    }

    const existingKey = resolvedRefKeys.get(identity);
    if (existingKey !== undefined) {
      return `#/$defs/${existingKey}`;
    }

    let document: Record<string, unknown>;
    try {
      document = await getDocument(targetUri);
    } catch (error) {
      warnings.push(
        `Failed to load $ref "${ref}" (${targetUri}): ${errorMessage(error)}`,
      );
      return null;
    }

    const target = selectByPointer(document, fragment);
    if (target === undefined) {
      warnings.push(
        `Failed to resolve $ref pointer "${fragment}" in ${targetUri}`,
      );
      return null;
    }

    recordResolvedUri(targetUri);
    const key = `__ext_${stableKeyFor(identity)}`;
    activeRefs.add(identity);
    let resolvedTarget: unknown;
    try {
      resolvedTarget = await walk(target, targetUri, depth + 1);
    } finally {
      activeRefs.delete(identity);
    }
    externalDefs.set(key, resolvedTarget);
    resolvedRefKeys.set(identity, key);
    return `#/$defs/${key}`;
  };

  const walk = async (
    value: unknown,
    currentDocUri: string | undefined,
    depth: number,
  ): Promise<unknown> => {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) {
        out.push(await walk(item, currentDocUri, depth));
      }
      return out;
    }
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === '$ref' && typeof child === 'string') {
        const trimmedRef = child.trim();
        if (!trimmedRef.startsWith('#')) {
          const rewritten = await resolveExternalRef(
            trimmedRef,
            currentDocUri,
            depth,
          );
          if (rewritten !== null) {
            out[key] = rewritten;
          }
          continue;
        }
        if (
          depth > 0 &&
          currentDocUri !== undefined &&
          currentDocUri !== rootUri
        ) {
          const rewritten = await resolveExternalRef(
            `${currentDocUri}${trimmedRef}`,
            currentDocUri,
            depth,
          );
          if (rewritten !== null) {
            out[key] = rewritten;
          }
          continue;
        }
      }
      out[key] = await walk(child, currentDocUri, depth);
    }
    return out;
  };

  let rootDocument: Record<string, unknown>;
  let rootUri: string | undefined;
  let rootIdentity: string | undefined;
  if (typeof schemaOrUri === 'string') {
    const hashIndex = schemaOrUri.indexOf('#');
    const targetPart =
      hashIndex === -1 ? schemaOrUri : schemaOrUri.slice(0, hashIndex);
    const fragment = hashIndex === -1 ? '' : schemaOrUri.slice(hashIndex);
    const effectiveTarget =
      targetPart.length === 0 && baseUri !== undefined ? baseUri : targetPart;
    if (effectiveTarget.length === 0) {
      warnings.push('Schema URI is empty');
      return { schema: {}, resolvedUris, warnings };
    }
    rootUri = resolveUriAgainstBase(effectiveTarget, baseUri);
    rootIdentity = `${rootUri}${fragment}`;
    try {
      const loaded = await getDocument(rootUri);
      const selected = selectByPointer(loaded, fragment);
      if (!isRecord(selected)) {
        warnings.push(
          selected === undefined
            ? `Failed to resolve schema pointer "${fragment}" in ${rootUri}`
            : `Schema at ${rootUri}${fragment} is not a JSON object`,
        );
        return { schema: {}, resolvedUris, warnings };
      }
      rootDocument = selected;
      recordResolvedUri(rootUri);
    } catch (error) {
      warnings.push(
        `Failed to load schema "${schemaOrUri}": ${errorMessage(error)}`,
      );
      return { schema: {}, resolvedUris, warnings };
    }
  } else {
    rootDocument = schemaOrUri;
    rootUri = baseUri;
    rootIdentity = baseUri;
  }

  if (rootIdentity !== undefined) activeRefs.add(rootIdentity);
  let resolvedUnknown: unknown;
  try {
    resolvedUnknown = await walk(rootDocument, rootUri, 0);
  } finally {
    if (rootIdentity !== undefined) activeRefs.delete(rootIdentity);
  }
  if (!isRecord(resolvedUnknown)) {
    warnings.push('Resolved schema root is not a JSON object');
    return { schema: {}, resolvedUris, warnings };
  }
  const resolvedSchema: Record<string, unknown> = { ...resolvedUnknown };
  if (externalDefs.size > 0) {
    const existingDefs = isRecord(resolvedSchema['$defs'])
      ? resolvedSchema['$defs']
      : {};
    const mergedDefs: Record<string, unknown> = { ...existingDefs };
    for (const [key, value] of externalDefs) {
      mergedDefs[key] = value;
    }
    resolvedSchema['$defs'] = mergedDefs;
  }
  return { schema: resolvedSchema, resolvedUris, warnings };
}
