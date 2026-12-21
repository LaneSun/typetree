import type { PluginSourceSpec } from './schema.js';
import { BUILTIN_OFFICIAL_INDEX_URL } from './builtin-index.js';

function parseVersionedPluginId(
  raw: string,
  original: string,
): { readonly pluginId: string; readonly version?: string } {
  if (raw.length === 0) {
    throw new Error(`Invalid plugin spec "${original}": missing plugin id.`);
  }

  let pluginId = raw;
  let version: string | undefined;

  if (raw.startsWith('@')) {
    const atIndex = raw.indexOf('@', 1);
    if (atIndex !== -1) {
      pluginId = raw.slice(0, atIndex);
      const versionRaw = raw.slice(atIndex + 1);
      if (versionRaw.length === 0) {
        throw new Error(
          `Invalid plugin spec "${original}": empty version after "@".`,
        );
      }
      version = validateVersion(versionRaw, original);
    }
  } else {
    const atIndex = raw.indexOf('@');
    if (atIndex !== -1) {
      pluginId = raw.slice(0, atIndex);
      const versionRaw = raw.slice(atIndex + 1);
      if (versionRaw.length === 0) {
        throw new Error(
          `Invalid plugin spec "${original}": empty version after "@".`,
        );
      }
      version = validateVersion(versionRaw, original);
    }
  }

  validatePluginId(pluginId, original);

  return {
    pluginId,
    ...(version !== undefined ? { version } : {}),
  };
}

const SAFE_NAME_RE = /^[A-Za-z0-9._~-]+$/;

function isSafeNamePart(part: string): boolean {
  return (
    part.length > 0 &&
    SAFE_NAME_RE.test(part) &&
    part !== '.' &&
    part !== '..' &&
    !part.includes('..')
  );
}

function validatePluginId(pluginId: string, original: string): void {
  if (pluginId.length === 0) {
    throw new Error(`Invalid plugin spec "${original}": missing plugin id.`);
  }
  if (pluginId.startsWith('@')) {
    const slashIndex = pluginId.indexOf('/');
    if (slashIndex === -1) {
      throw new Error(
        `Invalid plugin spec "${original}": scoped plugin id "${pluginId}" must include "/package".`,
      );
    }
    const scope = pluginId.slice(1, slashIndex);
    const name = pluginId.slice(slashIndex + 1);
    if (
      slashIndex === 1 ||
      !isSafeNamePart(scope) ||
      !isSafeNamePart(name) ||
      name.includes('/')
    ) {
      throw new Error(
        `Invalid plugin spec "${original}": plugin id "${pluginId}" is not valid.`,
      );
    }
    return;
  }
  if (!isSafeNamePart(pluginId) || pluginId.includes('/')) {
    throw new Error(
      `Invalid plugin spec "${original}": plugin id "${pluginId}" is not valid.`,
    );
  }
}

function validateVersion(version: string, original: string): string {
  if (
    version.length === 0 ||
    version.includes('@') ||
    version.includes('/') ||
    version.includes('\\') ||
    version.includes('\0')
  ) {
    throw new Error(
      `Invalid plugin spec "${original}": version "${version}" is not valid.`,
    );
  }
  return version;
}

function validateOwnerOrRepo(
  value: string,
  label: string,
  original: string,
): string {
  if (
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0') ||
    !SAFE_NAME_RE.test(value)
  ) {
    throw new Error(
      `Invalid plugin spec "${original}": invalid GitHub ${label} "${value}".`,
    );
  }
  return value;
}

function normalizeGitHubEntry(raw: string, original: string): string {
  let entry = raw;
  while (entry.startsWith('./') || entry.startsWith('/')) {
    entry = entry.startsWith('./') ? entry.slice(2) : entry.slice(1);
  }
  if (entry.length === 0) {
    throw new Error(
      `Invalid plugin spec "${original}": GitHub entry cannot be empty.`,
    );
  }
  if (entry.includes('\0') || entry.includes('\\')) {
    throw new Error(
      `Invalid plugin spec "${original}": GitHub entry contains invalid characters.`,
    );
  }
  if (entry.split('/').some((segment) => segment === '..')) {
    throw new Error(
      `Invalid plugin spec "${original}": GitHub entry cannot contain ".." path segments.`,
    );
  }
  return entry;
}

function buildGitHubSource(
  ownerRaw: string,
  repoRaw: string,
  ref: string | undefined,
  entry: string | undefined,
  original: string,
): PluginSourceSpec {
  const owner = validateOwnerOrRepo(ownerRaw, 'owner', original);
  let repo = validateOwnerOrRepo(repoRaw, 'repo', original);
  if (repo.endsWith('.git')) {
    repo = repo.slice(0, -4);
    if (repo.length === 0) {
      throw new Error(
        `Invalid plugin spec "${original}": GitHub repository name is empty.`,
      );
    }
  }
  return {
    kind: 'github',
    owner,
    repo,
    ...(ref !== undefined ? { ref } : {}),
    ...(entry !== undefined ? { entry } : {}),
  };
}

function validateGitHubRef(ref: string, original: string): string {
  if (
    ref.length === 0 ||
    ref.includes('@') ||
    ref.includes('..') ||
    ref.includes('\\') ||
    ref.includes('\0') ||
    ref.startsWith('/') ||
    ref.endsWith('/')
  ) {
    throw new Error(
      `Invalid plugin spec "${original}": ref "${ref}" is not valid.`,
    );
  }
  return ref;
}

function parseGitHubSpec(raw: string, original: string): PluginSourceSpec {
  if (raw.length === 0) {
    throw new Error(
      `Invalid plugin spec "${original}": missing GitHub owner/repository.`,
    );
  }

  let beforeHash = raw;
  let entry: string | undefined;
  const hashIndex = raw.indexOf('#');
  if (hashIndex !== -1) {
    beforeHash = raw.slice(0, hashIndex);
    const entryRaw = raw.slice(hashIndex + 1);
    if (entryRaw.length === 0) {
      throw new Error(
        `Invalid plugin spec "${original}": empty entry after "#".`,
      );
    }
    entry = normalizeGitHubEntry(entryRaw, original);
  }

  let repoPart = beforeHash;
  let ref: string | undefined;
  const atIndex = beforeHash.indexOf('@');
  if (atIndex !== -1) {
    repoPart = beforeHash.slice(0, atIndex);
    const refRaw = beforeHash.slice(atIndex + 1);
    if (refRaw.length === 0) {
      throw new Error(
        `Invalid plugin spec "${original}": empty ref after "@".`,
      );
    }
    ref = validateGitHubRef(refRaw, original);
  }

  const parts = repoPart.split('/');
  if (parts.length !== 2) {
    throw new Error(
      `Invalid plugin spec "${original}": expected GitHub spec "owner/repo".`,
    );
  }
  const ownerRaw = parts[0] ?? '';
  const repoRaw = parts[1] ?? '';
  if (ownerRaw.length === 0 || repoRaw.length === 0) {
    throw new Error(
      `Invalid plugin spec "${original}": expected GitHub spec "owner/repo".`,
    );
  }

  return buildGitHubSource(ownerRaw, repoRaw, ref, entry, original);
}

function decodeUrlSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parseHttpSpec(trimmed: string): PluginSourceSpec {
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Invalid plugin spec "${trimmed}": malformed URL.`);
  }

  const host = url.hostname.toLowerCase();
  if (host === 'github.com' || host === 'www.github.com') {
    const segments = url.pathname
      .split('/')
      .filter((segment) => segment.length > 0)
      .map(decodeUrlSegment);

    if (segments.length === 2) {
      const ownerRaw = segments[0] ?? '';
      const repoRaw = segments[1] ?? '';
      const hash = url.hash;
      let entry: string | undefined;
      if (hash.length > 1) {
        entry = normalizeGitHubEntry(hash.slice(1), trimmed);
      }
      return buildGitHubSource(ownerRaw, repoRaw, undefined, entry, trimmed);
    }

    if (
      segments.length >= 4 &&
      (segments[2] === 'tree' || segments[2] === 'blob')
    ) {
      const ownerRaw = segments[0] ?? '';
      const repoRaw = segments[1] ?? '';
      const ref = validateGitHubRef(segments[3] ?? '', trimmed);
      const entrySegments = segments.slice(4);
      const entry =
        entrySegments.length > 0
          ? normalizeGitHubEntry(entrySegments.join('/'), trimmed)
          : undefined;
      return buildGitHubSource(ownerRaw, repoRaw, ref, entry, trimmed);
    }

    return { kind: 'url', url: trimmed };
  }

  return { kind: 'url', url: trimmed };
}

function validatePackageName(packageName: string, original: string): void {
  if (packageName.startsWith('@')) {
    const slashIndex = packageName.indexOf('/');
    if (slashIndex === -1) {
      throw new Error(
        `Invalid npm package spec "${original}": scoped package must include "/".`,
      );
    }
    const scope = packageName.slice(1, slashIndex);
    const name = packageName.slice(slashIndex + 1);
    if (
      slashIndex === 1 ||
      !isSafeNamePart(scope) ||
      !isSafeNamePart(name) ||
      name.includes('/')
    ) {
      throw new Error(
        `Invalid npm package spec "${original}": package "${packageName}" is not valid.`,
      );
    }
    return;
  }
  if (!isSafeNamePart(packageName)) {
    throw new Error(
      `Invalid npm package spec "${original}": package "${packageName}" is not valid.`,
    );
  }
}

function validateSubpath(raw: string, original: string): string {
  if (raw.length === 0) {
    throw new Error(
      `Invalid npm package spec "${original}": empty subpath after "/".`,
    );
  }
  if (
    raw.includes('\\') ||
    raw.includes('\0') ||
    raw.includes('@') ||
    raw.startsWith('/') ||
    raw.endsWith('/')
  ) {
    throw new Error(
      `Invalid npm package spec "${original}": subpath "${raw}" is not valid.`,
    );
  }
  for (const segment of raw.split('/')) {
    if (
      segment.length === 0 ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('..')
    ) {
      throw new Error(
        `Invalid npm package spec "${original}": subpath "${raw}" is not valid.`,
      );
    }
  }
  return raw;
}

function parseLocalPathSpec(path: string, original: string): PluginSourceSpec {
  if (path.length === 0) {
    throw new Error(
      `Invalid plugin spec "${original}": missing local plugin path.`,
    );
  }
  if (path.includes('\0')) {
    throw new Error(
      `Invalid plugin spec "${original}": local plugin path contains a NUL byte.`,
    );
  }
  return { kind: 'local', path };
}

function parseNpmSpec(payload: string, original: string): PluginSourceSpec {
  if (payload.length === 0) {
    throw new Error(
      `Invalid npm package spec "${original}": missing package name.`,
    );
  }

  let packageName: string;
  let version: string | undefined;
  let subpath: string | undefined;

  if (payload.startsWith('@')) {
    const firstSlash = payload.indexOf('/');
    if (firstSlash === -1) {
      throw new Error(
        `Invalid npm package spec "${original}": scoped package must include "/package".`,
      );
    }
    const scope = payload.slice(0, firstSlash);
    if (scope.length <= 1) {
      throw new Error(
        `Invalid npm package spec "${original}": missing scope name.`,
      );
    }
    const rest = payload.slice(firstSlash + 1);
    if (rest.length === 0) {
      throw new Error(
        `Invalid npm package spec "${original}": missing package name after scope.`,
      );
    }
    const nextSlash = rest.indexOf('/');
    const nameAndVersion = nextSlash === -1 ? rest : rest.slice(0, nextSlash);
    const subpathRaw = nextSlash === -1 ? undefined : rest.slice(nextSlash + 1);

    let name = nameAndVersion;
    const atIndex = nameAndVersion.indexOf('@');
    if (atIndex !== -1) {
      name = nameAndVersion.slice(0, atIndex);
      const versionRaw = nameAndVersion.slice(atIndex + 1);
      if (versionRaw.length === 0) {
        throw new Error(
          `Invalid npm package spec "${original}": empty version after "@".`,
        );
      }
      version = validateVersion(versionRaw, original);
    }
    if (name.length === 0) {
      throw new Error(
        `Invalid npm package spec "${original}": missing package name after scope.`,
      );
    }
    packageName = `${scope}/${name}`;
    validatePackageName(packageName, original);
    if (subpathRaw !== undefined) {
      subpath = validateSubpath(subpathRaw, original);
    }
  } else {
    const slashIndex = payload.indexOf('/');
    const nameAndVersion =
      slashIndex === -1 ? payload : payload.slice(0, slashIndex);
    const subpathRaw =
      slashIndex === -1 ? undefined : payload.slice(slashIndex + 1);

    let name = nameAndVersion;
    const atIndex = nameAndVersion.indexOf('@');
    if (atIndex !== -1) {
      if (atIndex === 0) {
        throw new Error(
          `Invalid npm package spec "${original}": missing package name.`,
        );
      }
      name = nameAndVersion.slice(0, atIndex);
      const versionRaw = nameAndVersion.slice(atIndex + 1);
      if (versionRaw.length === 0) {
        throw new Error(
          `Invalid npm package spec "${original}": empty version after "@".`,
        );
      }
      version = validateVersion(versionRaw, original);
    }
    if (name.length === 0) {
      throw new Error(
        `Invalid npm package spec "${original}": missing package name.`,
      );
    }
    packageName = name;
    validatePackageName(packageName, original);
    if (subpathRaw !== undefined) {
      subpath = validateSubpath(subpathRaw, original);
    }
  }

  return {
    kind: 'npm',
    packageName,
    ...(version !== undefined ? { version } : {}),
    ...(subpath !== undefined ? { subpath } : {}),
  };
}

export function parseInstallSpec(
  input: string,
  defaultIndexUrl?: string,
): PluginSourceSpec {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error('Plugin install spec cannot be empty.');
  }
  if (/\s/.test(trimmed)) {
    throw new Error(
      `Plugin install spec "${trimmed}" cannot contain whitespace.`,
    );
  }

  if (trimmed.startsWith('builtin://')) {
    const payload = trimmed.slice('builtin://'.length);
    const { pluginId, version } = parseVersionedPluginId(payload, trimmed);
    return {
      kind: 'index',
      indexUrl: defaultIndexUrl ?? BUILTIN_OFFICIAL_INDEX_URL,
      pluginId,
      ...(version !== undefined ? { version } : {}),
    };
  }

  if (trimmed.startsWith('index:')) {
    const payload = trimmed.slice('index:'.length);
    const { pluginId, version } = parseVersionedPluginId(payload, trimmed);
    return {
      kind: 'index',
      indexUrl: defaultIndexUrl ?? BUILTIN_OFFICIAL_INDEX_URL,
      pluginId,
      ...(version !== undefined ? { version } : {}),
    };
  }

  if (trimmed.startsWith('gh:')) {
    return parseGitHubSpec(trimmed.slice('gh:'.length), trimmed);
  }

  if (trimmed.startsWith('github:')) {
    return parseGitHubSpec(trimmed.slice('github:'.length), trimmed);
  }

  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return parseHttpSpec(trimmed);
  }

  if (trimmed.startsWith('npm:')) {
    return parseNpmSpec(trimmed.slice('npm:'.length), trimmed);
  }

  if (trimmed.startsWith('local:')) {
    return parseLocalPathSpec(trimmed.slice('local:'.length), trimmed);
  }

  if (trimmed.startsWith('file://')) {
    return parseLocalPathSpec(trimmed.slice('file://'.length), trimmed);
  }

  if (trimmed.startsWith('@')) {
    return parseNpmSpec(trimmed, trimmed);
  }

  throw new Error(
    `Unsupported plugin install spec "${trimmed}". Use index:, builtin://, npm:, gh:, local:, file://, an http(s) URL, or inline source.`,
  );
}

export function formatInstallSpec(source: PluginSourceSpec): string {
  switch (source.kind) {
    case 'index':
      return `index:${source.pluginId}${
        source.version !== undefined ? `@${source.version}` : ''
      }`;
    case 'npm':
      return `npm:${source.packageName}${
        source.version !== undefined ? `@${source.version}` : ''
      }${source.subpath !== undefined ? `/${source.subpath}` : ''}`;
    case 'github':
      return `gh:${source.owner}/${source.repo}${
        source.ref !== undefined ? `@${source.ref}` : ''
      }${source.entry !== undefined ? `#${source.entry}` : ''}`;
    case 'url':
      return source.url;
    case 'local':
      return `local:${source.path}`;
    case 'inline':
      return `inline:${source.id}`;
    default: {
      const exhaustive: never = source;
      throw new Error(`Unsupported plugin source kind: ${String(exhaustive)}`);
    }
  }
}
