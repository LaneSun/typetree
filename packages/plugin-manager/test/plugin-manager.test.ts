import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  CommandFacet,
  Context,
  FacetRegistry,
  FacetRegistryKey,
  NodeKind,
  defineExtension,
  defineFacet,
  type ExtensionAPI,
} from '@typetree/plugin-sdk';
import {
  BUILTIN_DEV_INDEX_URL,
  BUILTIN_OFFICIAL_INDEX_URL,
  DEFAULT_STORAGE_KEY,
  DEV_BUILTIN_INDEX,
  OFFICIAL_BUILTIN_INDEX,
  PluginManager,
  TYPETREE_BRIDGE_VERSION,
  TYPETREE_HOST_IMPORT_SPECIFIERS,
  buildPluginProtocolUrl,
  createElectronPluginHostAdapter,
  createIdbPluginStateStore,
  createWebPluginHostAdapter,
  formatInstallSpec,
  installTypeTreeRuntimeBridge,
  normalizePluginModule,
  parseInstallSpec,
  rewriteEsmShRelativeSpecifiers,
  rewriteHostBareSpecifiers,
  validatePluginIndexDocument,
  validatePluginManifest,
  validatePluginSourceSpec,
  type ElectronHostPluginEntry,
  type ElectronHostPluginManifest,
  type ElectronHostPluginsBridge,
  type PersistedPluginStoreState,
  type PluginSourceSpec,
} from '@typetree/plugin-manager';

class MemoryStorage {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  snapshot(): PersistedPluginStoreState | null {
    const raw = this.data.get(DEFAULT_STORAGE_KEY);
    if (raw === undefined) return null;
    return JSON.parse(raw) as PersistedPluginStoreState;
  }
}

function createHost() {
  const context = new Context('plugin-manager-test-root');
  const facets = new FacetRegistry(context);
  context.provideService(FacetRegistryKey, facets);
  return { context, facets };
}

type RouteHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function createFetcher(handler: RouteHandler): {
  fetcher: typeof fetch;
  calls: string[];
} {
  const calls: string[] = [];
  const fetcher = (async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const init = args[1];
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calls.push(url);
    return handler(url, init);
  }) as typeof fetch;
  return { fetcher, calls };
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain' },
  });
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface PluginCodeOptions {
  readonly id: string;
  readonly version?: string;
  readonly commandId: string;
  readonly facetName: string;
  readonly facetValue: string;
  readonly async?: boolean;
  readonly activatePre?: string;
  readonly activatePost?: string;
}

function makePluginCode(options: PluginCodeOptions): string {
  const version = options.version ?? '1.0.0';
  return `
import { defineExtension, defineFacet, CommandFacet } from '@typetree/plugin-sdk';
const ProbeFacet = defineFacet(${JSON.stringify(options.facetName)});
export default defineExtension({
  id: ${JSON.stringify(options.id)},
  version: ${JSON.stringify(version)},
  activate: ${options.async ? 'async ' : ''}function (api) {
    if (typeof CommandFacet.id !== 'number') {
      throw new Error('CommandFacet missing from runtime bridge');
    }
    ${options.activatePre ?? ''}
    api.registerCommand({
      id: ${JSON.stringify(options.commandId)},
      titleKey: ${JSON.stringify(`${options.commandId}.title`)},
      execute() { return true; },
    });
    api.registerFacet(ProbeFacet, ${JSON.stringify(options.facetValue)});
    ${options.activatePost ?? ''}
  },
});
`;
}

function commandIds(facets: FacetRegistry): string[] {
  return facets.queryGlobal(CommandFacet).map((command) => command.id);
}

function facetValues(facets: FacetRegistry, name: string): readonly string[] {
  const facet = defineFacet<string>(name);
  return facets.query(facet, NodeKind.Scalar);
}

describe('parseInstallSpec and formatInstallSpec', () => {
  const defaultIndex = 'https://example.com/plugins/index.json';

  it('parses index and builtin specs', () => {
    expect(parseInstallSpec('builtin://@typetree/plugin-csv')).toEqual({
      kind: 'index',
      indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
      pluginId: '@typetree/plugin-csv',
    });
    expect(
      parseInstallSpec('builtin://@typetree/plugin-csv@2.0.0-alpha.0'),
    ).toEqual({
      kind: 'index',
      indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
      pluginId: '@typetree/plugin-csv',
      version: '2.0.0-alpha.0',
    });
    expect(
      parseInstallSpec('index:@acme/plugin-json@1.2.3', defaultIndex),
    ).toEqual({
      kind: 'index',
      indexUrl: defaultIndex,
      pluginId: '@acme/plugin-json',
      version: '1.2.3',
    });
    expect(parseInstallSpec('index:plain-plugin')).toEqual({
      kind: 'index',
      indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
      pluginId: 'plain-plugin',
    });
  });

  it('parses npm specs in scoped, unscoped, versioned, and subpath forms', () => {
    expect(parseInstallSpec('npm:lodash@4.17.21')).toEqual({
      kind: 'npm',
      packageName: 'lodash',
      version: '4.17.21',
    });
    expect(parseInstallSpec('npm:lodash/fp')).toEqual({
      kind: 'npm',
      packageName: 'lodash',
      subpath: 'fp',
    });
    expect(parseInstallSpec('npm:@scope/pkg')).toEqual({
      kind: 'npm',
      packageName: '@scope/pkg',
    });
    expect(parseInstallSpec('@scope/pkg')).toEqual({
      kind: 'npm',
      packageName: '@scope/pkg',
    });
    expect(
      parseInstallSpec('npm:@acme/pkg@1.2.3/feature/nested'),
    ).toEqual({
      kind: 'npm',
      packageName: '@acme/pkg',
      version: '1.2.3',
      subpath: 'feature/nested',
    });
  });

  it('parses github shorthand, prefixes, repository URLs, and tree/blob URLs', () => {
    expect(parseInstallSpec('gh:acme/repo')).toEqual({
      kind: 'github',
      owner: 'acme',
      repo: 'repo',
    });
    expect(parseInstallSpec('github:acme/repo.git')).toEqual({
      kind: 'github',
      owner: 'acme',
      repo: 'repo',
    });
    expect(parseInstallSpec('gh:acme/repo@v1#dist/index.js')).toEqual({
      kind: 'github',
      owner: 'acme',
      repo: 'repo',
      ref: 'v1',
      entry: 'dist/index.js',
    });
    expect(parseInstallSpec('https://github.com/acme/repo')).toEqual({
      kind: 'github',
      owner: 'acme',
      repo: 'repo',
    });
    expect(
      parseInstallSpec('https://github.com/acme/repo/tree/main/packages/plugin'),
    ).toEqual({
      kind: 'github',
      owner: 'acme',
      repo: 'repo',
      ref: 'main',
      entry: 'packages/plugin',
    });
    expect(
      parseInstallSpec('https://github.com/acme/repo/blob/v2/dist/index.js'),
    ).toEqual({
      kind: 'github',
      owner: 'acme',
      repo: 'repo',
      ref: 'v2',
      entry: 'dist/index.js',
    });
  });

  it('keeps raw GitHub and release asset URLs as direct URLs', () => {
    expect(
      parseInstallSpec(
        'https://raw.githubusercontent.com/acme/repo/main/index.js',
      ),
    ).toEqual({
      kind: 'url',
      url: 'https://raw.githubusercontent.com/acme/repo/main/index.js',
    });
    expect(
      parseInstallSpec(
        'https://github.com/acme/repo/releases/download/v1/plugin.js',
      ),
    ).toEqual({
      kind: 'url',
      url: 'https://github.com/acme/repo/releases/download/v1/plugin.js',
    });
    expect(
      parseInstallSpec('https://cdn.example.com/plugins/hello.mjs'),
    ).toEqual({
      kind: 'url',
      url: 'https://cdn.example.com/plugins/hello.mjs',
    });
  });

  it('rejects malformed specs', () => {
    const malformed = [
      '',
      '   ',
      'bad spec',
      'unsupported-plugin',
      'index:',
      'builtin://',
      'builtin://@scope',
      'npm:',
      'npm:@scope',
      'npm:lodash/../evil',
      'npm:lodash@1.0.0/..',
      'gh:',
      'gh:owner',
      'gh:owner/repo@',
      'gh:owner/repo#',
      'gh:owner/repo@../evil',
      'gh:owner/repo#../evil.js',
      'github:../repo',
      'https://',
    ];
    for (const spec of malformed) {
      expect(() => parseInstallSpec(spec), `spec ${JSON.stringify(spec)}`).toThrow();
    }
  });

  it('formats specs and round-trips parseable kinds', () => {
    expect(
      formatInstallSpec({
        kind: 'index',
        indexUrl: defaultIndex,
        pluginId: '@acme/plugin-json',
        version: '1.2.3',
      }),
    ).toBe('index:@acme/plugin-json@1.2.3');
    expect(
      formatInstallSpec({
        kind: 'npm',
        packageName: '@acme/pkg',
        version: '1.2.3',
        subpath: 'feature',
      }),
    ).toBe('npm:@acme/pkg@1.2.3/feature');
    expect(
      formatInstallSpec({
        kind: 'github',
        owner: 'acme',
        repo: 'repo',
        ref: 'v1',
        entry: 'dist/index.js',
      }),
    ).toBe('gh:acme/repo@v1#dist/index.js');
    expect(
      formatInstallSpec({
        kind: 'url',
        url: 'https://cdn.example.com/hello.mjs',
      }),
    ).toBe('https://cdn.example.com/hello.mjs');
    expect(
      formatInstallSpec({
        kind: 'inline',
        id: 'inline-plugin',
        code: 'export default {}',
      }),
    ).toBe('inline:inline-plugin');

    const parseable: PluginSourceSpec[] = [
      {
        kind: 'index',
        indexUrl: defaultIndex,
        pluginId: '@acme/plugin-json',
        version: '1.2.3',
      },
      {
        kind: 'npm',
        packageName: '@acme/pkg',
        version: '1.2.3',
        subpath: 'feature',
      },
      {
        kind: 'github',
        owner: 'acme',
        repo: 'repo',
        ref: 'v1',
        entry: 'dist/index.js',
      },
      {
        kind: 'url',
        url: 'https://cdn.example.com/hello.mjs',
      },
    ];
    for (const spec of parseable) {
      expect(parseInstallSpec(formatInstallSpec(spec), defaultIndex)).toEqual(
        spec,
      );
    }
  });
});

describe('validatePluginManifest and validatePluginIndexDocument', () => {
  const validManifestRaw = {
    id: '@acme/plugin-demo',
    name: 'Demo Plugin',
    version: '1.2.3',
    description: 'A demo plugin',
    author: 'Acme',
    homepage: 'https://example.com',
    repository: 'https://github.com/acme/plugin-demo',
    entry: 'https://esm.sh/@acme/plugin-demo@1.2.3',
    engineApi: '2.x',
    tags: ['demo', 'test'],
    contributes: {
      codecs: ['demo'],
      commands: ['demo.run'],
    },
  };

  it('accepts valid manifests and normalizes optional fields', () => {
    const result = validatePluginManifest(validManifestRaw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.id).toBe('@acme/plugin-demo');
      expect(result.manifest.tags).toEqual(['demo', 'test']);
      expect(result.manifest.contributes?.commands).toEqual(['demo.run']);
    }

    const withFileExtensions = validatePluginManifest({
      ...validManifestRaw,
      contributes: {
        codecs: ['csv'],
        fileExtensions: ['.csv', '.tsv'],
      },
    });
    expect(withFileExtensions.ok).toBe(true);
    if (withFileExtensions.ok) {
      expect(withFileExtensions.manifest.contributes?.fileExtensions).toEqual([
        '.csv',
        '.tsv',
      ]);
    }
    expect(
      validatePluginManifest({
        ...validManifestRaw,
        contributes: { fileExtensions: ['.csv', 42] },
      }).ok,
    ).toBe(false);

    const minimal = validatePluginManifest({
      id: 'minimal',
      name: 'Minimal',
      version: '0.1.0',
      description: '',
      entry: 'index.js',
    });
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      expect('author' in minimal.manifest).toBe(false);
    }
  });

  it('rejects invalid IDs and malformed manifests', () => {
    expect(
      validatePluginManifest({ ...validManifestRaw, id: 'bad id' }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...validManifestRaw, id: '..' }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...validManifestRaw, id: 'bad\\id' }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...validManifestRaw, name: '   ' }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...validManifestRaw, version: '' }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...validManifestRaw, description: 42 }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...validManifestRaw, entry: '' }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({
        ...validManifestRaw,
        contributes: { unknownField: [] },
      }).ok,
    ).toBe(false);
  });

  it('accepts valid index documents and rejects duplicates or invalid IDs', () => {
    const indexRaw = {
      schemaVersion: 1,
      name: 'Test Index',
      url: 'https://example.com/index.json',
      updatedAt: '2026-01-01T00:00:00.000Z',
      plugins: [
        validManifestRaw,
        {
          id: 'second-plugin',
          name: 'Second',
          version: '1.0.0',
          description: 'Second plugin',
          entry: 'builtin://second-plugin',
          builtin: true,
          featured: true,
          source: {
            kind: 'index',
            indexUrl: 'https://example.com/index.json',
            pluginId: 'second-plugin',
          },
        },
      ],
    };
    const valid = validatePluginIndexDocument(indexRaw, 'https://fallback.test/index.json');
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.index.url).toBe('https://example.com/index.json');
      expect(valid.index.plugins).toHaveLength(2);
      expect(valid.index.plugins[1]?.builtin).toBe(true);
      expect(valid.index.plugins[1]?.featured).toBe(true);
    }

    const fallbackUrl = validatePluginIndexDocument(
      { ...indexRaw, url: undefined },
      'https://fallback.test/index.json',
    );
    expect(fallbackUrl.ok).toBe(true);
    if (fallbackUrl.ok) {
      expect(fallbackUrl.index.url).toBe('https://fallback.test/index.json');
    }

    const duplicate = validatePluginIndexDocument(
      {
        ...indexRaw,
        plugins: [
          validManifestRaw,
          { ...validManifestRaw, name: 'Duplicate' },
        ],
      },
      'https://fallback.test/index.json',
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.error).toMatch(/Duplicate plugin id/);
    }

    const badId = validatePluginIndexDocument(
      {
        ...indexRaw,
        plugins: [{ ...validManifestRaw, id: '../evil' }],
      },
      'https://fallback.test/index.json',
    );
    expect(badId.ok).toBe(false);
  });

  it('is safe against prototype pollution payloads', () => {
    const pollutedManifest = JSON.parse(
      '{"id":"safe-id","name":"Safe","version":"1.0.0","description":"Safe plugin","entry":"index.js","__proto__":{"id":"evil","polluted":true},"constructor":{"prototype":{"polluted":true}}}',
    ) as unknown;
    const result = validatePluginManifest(pollutedManifest);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.id).toBe('safe-id');
      expect(Object.keys(result.manifest)).not.toContain('__proto__');
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    const pollutedIndex = JSON.parse(
      '{"schemaVersion":1,"name":"Index","updatedAt":"now","url":"https://example.com/index.json","__proto__":{"polluted":true},"plugins":[{"id":"safe-id","name":"Safe","version":"1.0.0","description":"Safe plugin","entry":"index.js","__proto__":{"polluted":true}}]}',
    ) as unknown;
    const indexResult = validatePluginIndexDocument(
      pollutedIndex,
      'https://fallback.test/index.json',
    );
    expect(indexResult.ok).toBe(true);
    if (indexResult.ok) {
      expect(indexResult.index.plugins[0]?.id).toBe('safe-id');
      expect(Object.keys(indexResult.index)).not.toContain('__proto__');
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    const inherited = Object.create({
      id: 'inherited-id',
      name: 'Inherited',
      version: '1.0.0',
      description: 'Inherited',
      entry: 'index.js',
    }) as unknown;
    expect(validatePluginManifest(inherited).ok).toBe(false);
  });
});

describe('rewriteHostBareSpecifiers', () => {
  it('rewrites named, aliased, namespace, default, and combined imports', () => {
    expect(
      rewriteHostBareSpecifiers(
        "import { signal, computed as c } from '@typetree/core';",
      ),
    ).toBe(
      'const { signal, computed: c } = globalThis.__TYPETREE_RUNTIME__.core;',
    );
    expect(
      rewriteHostBareSpecifiers("import * as core from '@typetree/core';"),
    ).toBe('const core = globalThis.__TYPETREE_RUNTIME__.core;');
    expect(
      rewriteHostBareSpecifiers("import sdk from '@typetree/plugin-sdk';"),
    ).toBe('const sdk = globalThis.__TYPETREE_RUNTIME__.pluginSdk;');
    expect(
      rewriteHostBareSpecifiers(
        "import def, { a, b as bee } from '@typetree/kernel';",
      ),
    ).toBe(
      'const def = globalThis.__TYPETREE_RUNTIME__.kernel; const { a, b: bee } = globalThis.__TYPETREE_RUNTIME__.kernel;',
    );
  });

  it('rewrites all five @typetree/* specifiers including side effects', () => {
    const input = [
      "import { nowMs } from '@typetree/kernel';",
      "import { signal } from '@typetree/core';",
      "import * as sdk from '@typetree/plugin-sdk';",
      "import { mount } from '@typetree/ui-shell';",
      "import * as controls from '@typetree/ui-shell/controls';",
      "import '@typetree/core';",
    ].join('\n');
    const output = rewriteHostBareSpecifiers(input);
    expect(output).toContain(
      'const { nowMs } = globalThis.__TYPETREE_RUNTIME__.kernel;',
    );
    expect(output).toContain(
      'const { signal } = globalThis.__TYPETREE_RUNTIME__.core;',
    );
    expect(output).toContain(
      'const sdk = globalThis.__TYPETREE_RUNTIME__.pluginSdk;',
    );
    expect(output).toContain(
      'const { mount } = globalThis.__TYPETREE_RUNTIME__.uiShell;',
    );
    expect(output).toContain(
      'const controls = (globalThis.__TYPETREE_RUNTIME__.uiShellControls ?? globalThis.__TYPETREE_RUNTIME__.uiShell);',
    );
    expect(output).toContain('void globalThis.__TYPETREE_RUNTIME__.core;');
  });

  it('rewrites dynamic imports and preserves comments and string literals verbatim', () => {
    const commentLine = "// import { x } from '@typetree/core';";
    const blockComment = "/* import { y } from '@typetree/kernel'; */";
    const stringLiteral = 'const a = "import { z } from \'@typetree/plugin-sdk\';";';
    const templateLiteral =
      'const b = `import { signal } from "@typetree/core";`;';
    const input = [
      commentLine,
      blockComment,
      stringLiteral,
      templateLiteral,
      "const sdk = await import('@typetree/plugin-sdk');",
      "const other = await import('./local.js');",
    ].join('\n');
    const output = rewriteHostBareSpecifiers(input);
    expect(output).toContain(commentLine);
    expect(output).toContain(blockComment);
    expect(output).toContain(stringLiteral);
    expect(output).toContain(templateLiteral);
    expect(output).toContain(
      'const sdk = await Promise.resolve(globalThis.__TYPETREE_RUNTIME__.pluginSdk);',
    );
    expect(output).toContain("const other = await import('./local.js');");
  });
});

describe('normalizePluginModule', () => {
  it('supports defineExtension default exports', () => {
    const definition = defineExtension({
      id: 'default-define',
      version: '1.0.0',
      activate() {},
    });
    const normalized = normalizePluginModule(
      { default: definition },
      'fallback-id',
      '9.9.9',
    );
    expect(normalized.id).toBe('default-define');
    expect(normalized.version).toBe('1.0.0');
  });

  it('supports plain descriptor default exports with this binding', async () => {
    const { context } = createHost();
    let seenMarker: string | undefined;
    const descriptor = {
      id: 'plain-descriptor',
      marker: 'bound-this',
      activate() {
        seenMarker = this.marker;
      },
    };
    const normalized = normalizePluginModule(
      { default: descriptor },
      'fallback',
      '2.0.0',
    );
    expect(normalized.id).toBe('plain-descriptor');
    expect(normalized.version).toBe('2.0.0');
    const mounted = await normalized.mountAsync(context);
    expect(seenMarker).toBe('bound-this');
    mounted.dispose();
  });

  it('supports default function exports', async () => {
    const { context } = createHost();
    let activated = false;
    const normalized = normalizePluginModule(
      {
        default: () => {
          activated = true;
        },
      },
      'function-plugin',
      '3.0.0',
    );
    expect(normalized.id).toBe('function-plugin');
    expect(normalized.version).toBe('3.0.0');
    const mounted = await normalized.mountAsync(context);
    expect(activated).toBe(true);
    mounted.dispose();
  });

  it('supports named activate and named extension exports', async () => {
    const { context } = createHost();
    let namedActivated = false;
    const namedActivate = normalizePluginModule(
      {
        id: 'named-activate',
        version: '4.0.0',
        activate() {
          namedActivated = true;
        },
      },
      'fallback',
      '1.0.0',
    );
    expect(namedActivate.id).toBe('named-activate');
    expect(namedActivate.version).toBe('4.0.0');
    const mountedActivate = await namedActivate.mountAsync(context);
    expect(namedActivated).toBe(true);
    mountedActivate.dispose();

    let extensionActivated = false;
    const extension = defineExtension({
      id: 'named-extension',
      version: '5.0.0',
      activate() {
        extensionActivated = true;
      },
    });
    const namedExtension = normalizePluginModule(
      { extension },
      'fallback',
      '1.0.0',
    );
    expect(namedExtension.id).toBe('named-extension');
    expect(namedExtension.version).toBe('5.0.0');
    const mountedExtension = await namedExtension.mountAsync(context);
    expect(extensionActivated).toBe(true);
    mountedExtension.dispose();
  });
});

describe('PluginManager inline ESM lifecycle', () => {
  it('installs, registers command and facet, disables, enables, updates, reloads, and uninstalls with zero residual state', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const adapter = createWebPluginHostAdapter({
      storage,
      fetcher: () => {
        throw new Error('network should not be used for inline tests');
      },
    });
    const manager = new PluginManager({ context, adapter });
    await manager.boot();
    expect(
      (globalThis as unknown as Record<string, unknown>)[
        '__TYPETREE_RUNTIME__'
      ],
    ).toBeDefined();

    const id = 'inline-lifecycle';
    const facetName = 'plugin-manager.test.lifecycle';
    const codeV1 = makePluginCode({
      id,
      commandId: 'lifecycle.cmd.v1',
      facetName,
      facetValue: 'facet-v1',
    });
    const record1 = await manager.installInline(id, codeV1, {
      name: 'Lifecycle Plugin',
      description: 'Version one description',
      version: '1.0.0',
    });
    expect(record1.status).toBe('active');
    expect(record1.enabled).toBe(true);
    expect(record1.reloadNonce).toBe(1);
    expect(record1.manifest.name).toBe('Lifecycle Plugin');
    expect(record1.manifest.description).toBe('Version one description');
    expect(record1.manifest.version).toBe('1.0.0');
    expect(record1.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 1,
      panels: 0,
      statusItems: 0,
    });
    expect(commandIds(facets)).toEqual(['lifecycle.cmd.v1']);
    expect(facetValues(facets, facetName)).toEqual(['facet-v1']);

    const disabled = await manager.disable(id);
    expect(disabled.status).toBe('disabled');
    expect(disabled.enabled).toBe(false);
    expect(commandIds(facets)).toEqual([]);
    expect(facetValues(facets, facetName)).toEqual([]);

    const enabled = await manager.enable(id);
    expect(enabled.status).toBe('active');
    expect(enabled.enabled).toBe(true);
    expect(commandIds(facets)).toEqual(['lifecycle.cmd.v1']);
    expect(facetValues(facets, facetName)).toEqual(['facet-v1']);

    const codeV2 = makePluginCode({
      id,
      version: '1.1.0',
      commandId: 'lifecycle.cmd.v2',
      facetName,
      facetValue: 'facet-v2',
    });
    const record2 = await manager.installInline(id, codeV2, {
      version: '1.1.0',
    });
    expect(record2.reloadNonce).toBe(2);
    expect(record2.status).toBe('active');
    expect(record2.enabled).toBe(true);
    expect(commandIds(facets)).toEqual(['lifecycle.cmd.v2']);
    expect(facetValues(facets, facetName)).toEqual(['facet-v2']);

    const reloaded = await manager.reload(id);
    expect(reloaded.reloadNonce).toBe(3);
    expect(reloaded.status).toBe('active');
    expect(commandIds(facets)).toEqual(['lifecycle.cmd.v2']);
    expect(facetValues(facets, facetName)).toEqual(['facet-v2']);

    await manager.uninstall(id);
    expect(manager.plugins().find((plugin) => plugin.id === id)).toBeUndefined();
    expect(commandIds(facets)).toEqual([]);
    expect(facetValues(facets, facetName)).toEqual([]);
    expect(storage.snapshot()?.plugins.find((plugin) => plugin.id === id)).toBeUndefined();
    manager.dispose();
  });
});

describe('PluginManager error boundary and rollback', () => {
  it('rolls back synchronous throwing plugins and keeps sibling plugins unaffected', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const adapter = createWebPluginHostAdapter({ storage });
    const manager = new PluginManager({ context, adapter });
    await manager.boot();

    const failingFacet = 'plugin-manager.test.sync-failing';
    const failingCode = makePluginCode({
      id: 'sync-failing',
      commandId: 'sync-failing.cmd',
      facetName: failingFacet,
      facetValue: 'sync-leak',
      activatePost: "throw new Error('sync activation boom');",
    });
    const failing = await manager.installInline('sync-failing', failingCode);
    expect(failing.status).toBe('error');
    expect(failing.error).toMatch(/sync activation boom/);
    expect(commandIds(facets)).toEqual([]);
    expect(facetValues(facets, failingFacet)).toEqual([]);

    const healthyFacet = 'plugin-manager.test.sync-healthy';
    const healthyCode = makePluginCode({
      id: 'sync-healthy',
      commandId: 'sync-healthy.cmd',
      facetName: healthyFacet,
      facetValue: 'healthy',
    });
    const healthy = await manager.installInline('sync-healthy', healthyCode);
    expect(healthy.status).toBe('active');
    expect(healthy.error).toBeUndefined();
    expect(commandIds(facets)).toEqual(['sync-healthy.cmd']);
    expect(facetValues(facets, healthyFacet)).toEqual(['healthy']);
    expect(facetValues(facets, failingFacet)).toEqual([]);
    expect(manager.getPlugin('sync-failing')?.status).toBe('error');
    manager.dispose();
  });

  it('rolls back asynchronous rejecting plugins with zero leaked commands', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const adapter = createWebPluginHostAdapter({ storage });
    const manager = new PluginManager({ context, adapter });
    await manager.boot();

    const failingFacet = 'plugin-manager.test.async-failing';
    const failingCode = makePluginCode({
      id: 'async-failing',
      commandId: 'async-failing.cmd',
      facetName: failingFacet,
      facetValue: 'async-leak',
      async: true,
      activatePost:
        "await new Promise((resolve) => setTimeout(resolve, 10)); throw new Error('async activation boom');",
    });
    const failing = await manager.installInline('async-failing', failingCode);
    expect(failing.status).toBe('error');
    expect(failing.error).toMatch(/async activation boom/);
    expect(commandIds(facets)).toEqual([]);
    expect(facetValues(facets, failingFacet)).toEqual([]);
    expect(
      manager.plugins().find((plugin) => plugin.id === 'async-failing')
        ?.status,
    ).toBe('error');
    manager.dispose();
  });

  it('boots persisted failing and healthy plugins without crashing and isolates the failure', async () => {
    const storage = new MemoryStorage();
    const host1 = createHost();
    const adapter1 = createWebPluginHostAdapter({ storage });
    const manager1 = new PluginManager({
      context: host1.context,
      adapter: adapter1,
    });
    await manager1.boot();

    const failingFacet = 'plugin-manager.test.boot-failing';
    const healthyFacet = 'plugin-manager.test.boot-healthy';
    const failingCode = makePluginCode({
      id: 'boot-failing',
      commandId: 'boot-failing.cmd',
      facetName: failingFacet,
      facetValue: 'boot-leak',
      activatePost: "throw new Error('boot activation boom');",
    });
    const healthyCode = makePluginCode({
      id: 'boot-healthy',
      commandId: 'boot-healthy.cmd',
      facetName: healthyFacet,
      facetValue: 'boot-healthy',
    });
    await manager1.installInline('boot-failing', failingCode);
    const healthy1 = await manager1.installInline(
      'boot-healthy',
      healthyCode,
    );
    expect(healthy1.status).toBe('active');
    const persistedBeforeBoot = storage.snapshot();
    expect(
      persistedBeforeBoot?.plugins.find((p) => p.id === 'boot-failing')
        ?.enabled,
    ).toBe(true);
    expect(
      persistedBeforeBoot?.plugins.find((p) => p.id === 'boot-healthy')
        ?.enabled,
    ).toBe(true);
    manager1.dispose();

    const host2 = createHost();
    const adapter2 = createWebPluginHostAdapter({ storage });
    const manager2 = new PluginManager({
      context: host2.context,
      adapter: adapter2,
    });
    await expect(manager2.boot()).resolves.toBeUndefined();

    const failing2 = manager2.getPlugin('boot-failing');
    const healthy2 = manager2.getPlugin('boot-healthy');
    expect(failing2?.status).toBe('error');
    expect(failing2?.error).toMatch(/boot activation boom/);
    expect(healthy2?.status).toBe('active');
    expect(commandIds(host2.facets)).toEqual(['boot-healthy.cmd']);
    expect(facetValues(host2.facets, failingFacet)).toEqual([]);
    expect(facetValues(host2.facets, healthyFacet)).toEqual(['boot-healthy']);
    manager2.dispose();
  });
});

describe('PluginManager Safe Mode', () => {
  it('unmounts on Safe Mode ON, preserves enabled flags, and re-activates on OFF', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const adapter = createWebPluginHostAdapter({ storage });
    const manager = new PluginManager({ context, adapter });
    await manager.boot();

    const id = 'safe-mode-plugin';
    const facetName = 'plugin-manager.test.safe-mode';
    const code = makePluginCode({
      id,
      commandId: 'safe-mode.cmd',
      facetName,
      facetValue: 'safe-mode-facet',
    });
    const record = await manager.installInline(id, code);
    expect(record.status).toBe('active');
    expect(record.enabled).toBe(true);
    expect(commandIds(facets)).toEqual(['safe-mode.cmd']);
    expect(facetValues(facets, facetName)).toEqual(['safe-mode-facet']);

    await manager.setSafeMode(true);
    expect(manager.safeMode()).toBe(true);
    const offRecord = manager.getPlugin(id);
    expect(offRecord?.status).toBe('disabled');
    expect(offRecord?.enabled).toBe(true);
    expect(commandIds(facets)).toEqual([]);
    expect(facetValues(facets, facetName)).toEqual([]);
    const persistedOn = storage.snapshot();
    expect(persistedOn?.plugins.find((p) => p.id === id)?.enabled).toBe(true);

    await manager.setSafeMode(false);
    expect(manager.safeMode()).toBe(false);
    const onRecord = manager.getPlugin(id);
    expect(onRecord?.status).toBe('active');
    expect(onRecord?.enabled).toBe(true);
    expect(commandIds(facets)).toEqual(['safe-mode.cmd']);
    expect(facetValues(facets, facetName)).toEqual(['safe-mode-facet']);
    manager.dispose();

    const host2 = createHost();
    const adapter2 = createWebPluginHostAdapter({ storage });
    const manager2 = new PluginManager({
      context: host2.context,
      adapter: adapter2,
    });
    await manager2.boot({ safeMode: true });
    expect(manager2.safeMode()).toBe(true);
    const bootRecord = manager2.getPlugin(id);
    expect(bootRecord?.status).toBe('disabled');
    expect(bootRecord?.enabled).toBe(true);
    expect(commandIds(host2.facets)).toEqual([]);
    expect(facetValues(host2.facets, facetName)).toEqual([]);
    expect(storage.snapshot()?.plugins.find((p) => p.id === id)?.enabled).toBe(
      true,
    );
    manager2.dispose();
  });
});

describe('Web host adapter source resolution', () => {
  it('resolves mocked npm packages and metadata fallback', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const facetName = 'plugin-manager.test.npm';
    const code = makePluginCode({
      id: '@acme/hello',
      commandId: 'npm.hello.cmd',
      facetName,
      facetValue: 'npm-hello',
    });
    const metadataUrl = 'https://registry.npmjs.org/@acme/hello/1.0.0';
    const esmUrl =
      'https://esm.sh/@acme/hello@1.0.0?bundle&external=@typetree/kernel,@typetree/core,@typetree/plugin-sdk,@typetree/ui-shell,@typetree/layout-renderer';
    const fallbackEsmUrl =
      'https://esm.sh/@acme/fallback?bundle&external=@typetree/kernel,@typetree/core,@typetree/plugin-sdk,@typetree/ui-shell,@typetree/layout-renderer';
    const fallbackCode = makePluginCode({
      id: '@acme/fallback',
      commandId: 'npm.fallback.cmd',
      facetName,
      facetValue: 'npm-fallback',
    });
    const { fetcher, calls } = createFetcher((url) => {
      if (url === metadataUrl) {
        return jsonResponse({
          name: '@acme/hello',
          version: '1.0.0',
          description: 'Hello from npm',
        });
      }
      if (url === esmUrl) return textResponse(code);
      if (url === fallbackEsmUrl) return textResponse(fallbackCode);
      return textResponse('not found', 404);
    });
    const adapter = createWebPluginHostAdapter({ storage, fetcher });
    const manager = new PluginManager({ context, adapter });

    const record = await manager.install('npm:@acme/hello@1.0.0');
    expect(record.status).toBe('active');
    expect(record.manifest.id).toBe('@acme/hello');
    expect(record.manifest.name).toBe('@acme/hello');
    expect(record.manifest.version).toBe('1.0.0');
    expect(record.manifest.description).toBe('Hello from npm');
    expect(record.manifest.entry).toBe(esmUrl);
    expect(record.source).toEqual({
      kind: 'npm',
      packageName: '@acme/hello',
      version: '1.0.0',
    });
    expect(commandIds(facets)).toEqual(['npm.hello.cmd']);
    expect(facetValues(facets, facetName)).toEqual(['npm-hello']);
    expect(calls).toContain(metadataUrl);
    expect(calls).toContain(esmUrl);

    const fallback = await manager.install('npm:@acme/fallback');
    expect(fallback.status).toBe('active');
    expect(fallback.manifest.version).toBe('0.0.0');
    expect(fallback.manifest.description).toBe('NPM plugin @acme/fallback');
    expect(commandIds(facets)).toEqual(['npm.hello.cmd', 'npm.fallback.cmd']);
    manager.dispose();
  });

  it('resolves mocked GitHub plugins through esm.sh and jsDelivr fallback', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const facetName = 'plugin-manager.test.github';
    const code = makePluginCode({
      id: '@acme/hello-repo',
      commandId: 'gh.hello.cmd',
      facetName,
      facetValue: 'gh-hello',
    });
    const base = 'https://cdn.jsdelivr.net/gh/acme/hello-repo@v1';
    const esmUrl =
      'https://esm.sh/gh/acme/hello-repo@v1/dist/index.js?bundle&external=@typetree/kernel,@typetree/core,@typetree/plugin-sdk,@typetree/ui-shell,@typetree/layout-renderer';
    const fallbackCode = makePluginCode({
      id: '@acme/fallback-repo',
      commandId: 'gh.fallback.cmd',
      facetName,
      facetValue: 'gh-fallback',
    });
    const fallbackEsmUrl =
      'https://esm.sh/gh/acme/fallback-repo@main/index.js?bundle&external=@typetree/kernel,@typetree/core,@typetree/plugin-sdk,@typetree/ui-shell,@typetree/layout-renderer';
    const fallbackCdnUrl =
      'https://cdn.jsdelivr.net/gh/acme/fallback-repo@main/index.js';
    const { fetcher, calls } = createFetcher((url) => {
      if (url === `${base}/typetree-plugin.json`) {
        return textResponse('not found', 404);
      }
      if (url === `${base}/package.json`) {
        return jsonResponse({
          name: 'hello-repo',
          version: '1.2.3',
          module: 'dist/index.js',
          description: 'GitHub hello repo',
        });
      }
      if (url === esmUrl) return textResponse(code);
      if (url === fallbackEsmUrl) return textResponse('upstream error', 500);
      if (url === fallbackCdnUrl) return textResponse(fallbackCode);
      return textResponse('not found', 404);
    });
    const adapter = createWebPluginHostAdapter({ storage, fetcher });
    const manager = new PluginManager({ context, adapter });

    const record = await manager.install('gh:acme/hello-repo@v1#dist/index.js');
    expect(record.status).toBe('active');
    expect(record.manifest.id).toBe('@acme/hello-repo');
    expect(record.manifest.name).toBe('hello-repo');
    expect(record.manifest.version).toBe('1.2.3');
    expect(record.manifest.description).toBe('GitHub hello repo');
    expect(record.manifest.entry).toBe(esmUrl);
    expect(commandIds(facets)).toEqual(['gh.hello.cmd']);
    expect(facetValues(facets, facetName)).toEqual(['gh-hello']);
    expect(calls).toContain(`${base}/typetree-plugin.json`);
    expect(calls).toContain(`${base}/package.json`);
    expect(calls).toContain(esmUrl);

    const fallback = await manager.install(
      'gh:acme/fallback-repo@main#index.js',
    );
    expect(fallback.status).toBe('active');
    expect(fallback.manifest.entry).toBe(fallbackCdnUrl);
    expect(commandIds(facets)).toEqual(['gh.hello.cmd', 'gh.fallback.cmd']);
    expect(calls).toContain(fallbackEsmUrl);
    expect(calls).toContain(fallbackCdnUrl);
    manager.dispose();
  });

  it('resolves mocked direct URL plugins and derives a safe plugin id', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const facetName = 'plugin-manager.test.url';
    const url = 'https://cdn.example.com/plugins/hello.mjs';
    const code = makePluginCode({
      id: 'url-cdn.example.com-plugins-hello',
      commandId: 'url.hello.cmd',
      facetName,
      facetValue: 'url-hello',
    });
    const { fetcher, calls } = createFetcher((requested) => {
      if (requested === url) return textResponse(code);
      return textResponse('not found', 404);
    });
    const adapter = createWebPluginHostAdapter({ storage, fetcher });
    const manager = new PluginManager({ context, adapter });

    const record = await manager.install(url);
    expect(record.status).toBe('active');
    expect(record.id).toBe('url-cdn.example.com-plugins-hello');
    expect(record.id).not.toContain('..');
    expect(record.id).not.toMatch(/\s/);
    expect(record.manifest.entry).toBe(url);
    expect(record.cachedCode).toBe(code);
    expect(record.source).toEqual({ kind: 'url', url });
    expect(commandIds(facets)).toEqual(['url.hello.cmd']);
    expect(facetValues(facets, facetName)).toEqual(['url-hello']);
    expect(calls).toEqual([url]);
    manager.dispose();
  });

  it('resolves offline builtin index plugins using builtinModules without network fetches', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const { fetcher, calls } = createFetcher(() => {
      throw new Error('network must not be called for offline builtin index');
    });
    const builtinModules: Record<string, () => Promise<unknown>> = {
      '@typetree/plugin-csv': async () => ({
        id: '@typetree/plugin-csv',
        activate(api: ExtensionAPI) {
          api.registerCommand({
            id: 'csv.loadSample',
            titleKey: 'csv.loadSample.title',
            execute: () => true,
          });
        },
      }),
    };
    const adapter = createWebPluginHostAdapter({
      storage,
      fetcher,
      builtinModules,
    });
    const official = await adapter.fetchIndex(BUILTIN_OFFICIAL_INDEX_URL);
    expect(official).toBe(OFFICIAL_BUILTIN_INDEX);
    const dev = await adapter.fetchIndex(BUILTIN_DEV_INDEX_URL);
    expect(dev).toBe(DEV_BUILTIN_INDEX);
    expect(calls).toEqual([]);

    const manager = new PluginManager({ context, adapter });
    await manager.boot();
    const record = await manager.install('index:@typetree/plugin-csv');
    expect(record.status).toBe('active');
    expect(record.id).toBe('@typetree/plugin-csv');
    expect(record.manifest.entry).toBe('builtin://@typetree/plugin-csv');
    expect(commandIds(facets)).toEqual(['csv.loadSample']);
    expect(calls).toEqual([]);
    manager.dispose();
  });
});

describe('PluginProfiler telemetry', () => {
  it('records activateMs, frozen capabilities, and slowPlugin flags', async () => {
    const fastHost = createHost();
    const fastStorage = new MemoryStorage();
    const fastManager = new PluginManager({
      context: fastHost.context,
      adapter: createWebPluginHostAdapter({ storage: fastStorage }),
      slowPluginThresholdMs: 50,
    });
    await fastManager.boot();
    const fastCode = makePluginCode({
      id: 'telemetry-fast',
      commandId: 'telemetry.fast.cmd',
      facetName: 'plugin-manager.test.fast',
      facetValue: 'fast',
    });
    const fastRecord = await fastManager.installInline(
      'telemetry-fast',
      fastCode,
    );
    expect(fastRecord.status).toBe('active');
    expect(fastRecord.activateMs).toBeGreaterThanOrEqual(0);
    expect(fastRecord.slowPlugin).toBe(false);
    const fastTelemetry = fastManager.getTelemetry();
    expect(fastTelemetry).toHaveLength(1);
    expect(fastTelemetry[0]).toMatchObject({
      id: 'telemetry-fast',
      name: 'telemetry-fast',
      status: 'active',
      slowPlugin: false,
      capabilities: {
        codecs: 0,
        lenses: 0,
        commands: 1,
        panels: 0,
        statusItems: 0,
      },
    });
    expect(fastTelemetry[0]?.activateMs).toBeGreaterThanOrEqual(0);
    expect(fastTelemetry[0]?.error).toBeUndefined();
    expect(Object.isFrozen(fastRecord.capabilities)).toBe(true);
    fastManager.dispose();

    const slowHost = createHost();
    const slowStorage = new MemoryStorage();
    const slowManager = new PluginManager({
      context: slowHost.context,
      adapter: createWebPluginHostAdapter({ storage: slowStorage }),
      slowPluginThresholdMs: 1,
    });
    await slowManager.boot();
    const slowCode = makePluginCode({
      id: 'telemetry-slow',
      commandId: 'telemetry.slow.cmd',
      facetName: 'plugin-manager.test.slow',
      facetValue: 'slow',
      activatePre:
        'const until = Date.now() + 20; while (Date.now() < until) {}',
    });
    const slowRecord = await slowManager.installInline(
      'telemetry-slow',
      slowCode,
    );
    expect(slowRecord.status).toBe('active');
    expect(slowRecord.activateMs).toBeGreaterThan(1);
    expect(slowRecord.slowPlugin).toBe(true);
    const slowTelemetry = slowManager.getTelemetry();
    expect(slowTelemetry[0]?.slowPlugin).toBe(true);
    expect(slowTelemetry[0]?.capabilities?.commands).toBe(1);
    expect(slowTelemetry[0]?.activateMs).toBe(slowRecord.activateMs);
    slowManager.dispose();
  });
});

describe('PluginManager per-plugin serial lock', () => {
  it('serializes concurrent installs and lifecycle operations on the same id', async () => {
    const { context, facets } = createHost();
    const storage = new MemoryStorage();
    const adapter = createWebPluginHostAdapter({ storage });
    const manager = new PluginManager({ context, adapter });
    await manager.boot();

    const id = 'race-plugin';
    const facetName = 'plugin-manager.test.race';
    const code1 = makePluginCode({
      id,
      commandId: 'race.cmd.1',
      facetName,
      facetValue: 'race-v1',
      async: true,
      activatePre:
        'await new Promise((resolve) => setTimeout(resolve, 20));',
    });
    const code2 = makePluginCode({
      id,
      commandId: 'race.cmd.2',
      facetName,
      facetValue: 'race-v2',
      async: true,
      activatePre:
        'await new Promise((resolve) => setTimeout(resolve, 10));',
    });

    const [first, second] = await Promise.all([
      manager.installInline(id, code1),
      manager.installInline(id, code2),
    ]);
    expect(first.id).toBe(id);
    expect(second.id).toBe(id);

    const record = manager.getPlugin(id);
    expect(record).toBeDefined();
    expect(record?.status).toBe('active');
    expect(record?.enabled).toBe(true);
    expect(record?.reloadNonce).toBe(2);
    expect(manager.plugins().filter((plugin) => plugin.id === id)).toHaveLength(1);
    expect(commandIds(facets)).toHaveLength(1);
    expect(facetValues(facets, facetName)).toHaveLength(1);
    const activeCommand = commandIds(facets)[0];
    const activeFacet = facetValues(facets, facetName)[0];
    expect(
      (activeCommand === 'race.cmd.1' && activeFacet === 'race-v1') ||
        (activeCommand === 'race.cmd.2' && activeFacet === 'race-v2'),
    ).toBe(true);
    const persistedAfterInstalls = storage.snapshot();
    expect(persistedAfterInstalls?.plugins).toHaveLength(1);
    expect(persistedAfterInstalls?.plugins[0]?.reloadNonce).toBe(2);

    const beforeOps = record?.reloadNonce ?? 0;
    await Promise.all([
      manager.disable(id),
      manager.enable(id),
      manager.reload(id),
    ]);
    const finalRecord = manager.getPlugin(id);
    expect(finalRecord?.status).toBe('active');
    expect(finalRecord?.enabled).toBe(true);
    expect(finalRecord?.reloadNonce).toBe(beforeOps + 1);
    expect(commandIds(facets)).toHaveLength(1);
    expect(facetValues(facets, facetName)).toHaveLength(1);
    const persistedFinal = storage.snapshot();
    expect(persistedFinal?.plugins).toHaveLength(1);
    expect(persistedFinal?.plugins[0]?.status).toBe('active');
    expect(persistedFinal?.plugins[0]?.enabled).toBe(true);

    await manager.uninstall(id);
    expect(commandIds(facets)).toEqual([]);
    expect(facetValues(facets, facetName)).toEqual([]);
    expect(storage.snapshot()?.plugins).toHaveLength(0);
    manager.dispose();
  });
});

describe('OFFICIAL_BUILTIN_INDEX', () => {
  it('validates and exposes only production builtin plugins at the bridge version', () => {
    const validated = validatePluginIndexDocument(
      OFFICIAL_BUILTIN_INDEX,
      BUILTIN_OFFICIAL_INDEX_URL,
    );
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.index.plugins).toHaveLength(3);
    expect(validated.index.plugins.map((plugin) => plugin.id)).toEqual([
      '@typetree/plugin-csv',
      '@typetree/plugin-inspector-extras',
      '@typetree/plugin-json-stats',
    ]);
    expect(validated.index.plugins.map((plugin) => plugin.id)).not.toContain(
      '@typetree/plugin-dev-fixtures',
    );
    for (const plugin of OFFICIAL_BUILTIN_INDEX.plugins) {
      expect(plugin.version).toBe(TYPETREE_BRIDGE_VERSION);
      expect(plugin.version).toBe('2.0.0-alpha.1');
      expect(plugin.source).toMatchObject({ version: TYPETREE_BRIDGE_VERSION });
    }

    const csvPlugin = OFFICIAL_BUILTIN_INDEX.plugins.find(
      (plugin) => plugin.id === '@typetree/plugin-csv',
    );
    expect(csvPlugin?.contributes?.fileExtensions).toEqual(['.csv', '.tsv']);
    expect(csvPlugin?.contributes?.commands).toEqual([
      'csv.importCsv',
      'csv.exportCsv',
      'csv.exportTsv',
    ]);
    expect(csvPlugin?.contributes?.commands).not.toContain('csv.loadSample');
  });
});

describe('DEV_BUILTIN_INDEX', () => {
  it('isolates dev fixtures in the dev builtin index with its own source URL', () => {
    const validated = validatePluginIndexDocument(
      DEV_BUILTIN_INDEX,
      BUILTIN_DEV_INDEX_URL,
    );
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.index.url).toBe(BUILTIN_DEV_INDEX_URL);
    expect(validated.index.plugins.map((plugin) => plugin.id)).toEqual([
      '@typetree/plugin-dev-fixtures',
    ]);

    const devFixtures = DEV_BUILTIN_INDEX.plugins.find(
      (plugin) => plugin.id === '@typetree/plugin-dev-fixtures',
    );
    expect(devFixtures).toBeDefined();
    expect(devFixtures).toMatchObject({
      id: '@typetree/plugin-dev-fixtures',
      name: 'Dev Fixtures & Stress Benchmarks',
      version: TYPETREE_BRIDGE_VERSION,
      entry: 'builtin://@typetree/plugin-dev-fixtures',
      tags: ['developer', 'samples', 'benchmark', 'qa'],
      builtin: true,
      featured: false,
      source: {
        kind: 'index',
        indexUrl: BUILTIN_DEV_INDEX_URL,
        pluginId: '@typetree/plugin-dev-fixtures',
        version: TYPETREE_BRIDGE_VERSION,
      },
    });
    expect(devFixtures?.contributes).toEqual({
      commands: [
        'dev.openSample.services',
        'dev.openSample.packageJson',
        'dev.openSample.tsconfig',
        'dev.openSample.csv',
        'dev.benchmark.stress5k',
        'dev.toggleFrameHud',
      ],
      panels: ['dev-fixtures.panel'],
      statusItems: ['dev-fixtures.frameHud'],
      schemas: ['typetree://schemas/services-workbench.schema.json'],
    });
  });
});

describe('createElectronPluginHostAdapter', () => {
  function createMockBridge() {
    const entries = new Map<string, ElectronHostPluginEntry>();
    const files = new Map<string, Map<string, Uint8Array>>();
    const state = {
      installCalls: 0,
      lastInstallManifest: undefined as ElectronHostPluginManifest | undefined,
      readCalls: [] as Array<{ id: string; relativePath: string }>,
      removeCalls: [] as string[],
      listCalls: 0,
    };
    const bridge: ElectronHostPluginsBridge = {
      async list() {
        state.listCalls++;
        return [...entries.values()];
      },
      async install(
        manifest: ElectronHostPluginManifest,
        installFiles: Readonly<Record<string, string | Uint8Array>>,
      ) {
        state.installCalls++;
        state.lastInstallManifest = manifest;
        const now = Date.now();
        const existing = entries.get(manifest.id);
        const storedFiles = new Map<string, Uint8Array>();
        for (const [relativePath, content] of Object.entries(installFiles)) {
          storedFiles.set(
            relativePath,
            typeof content === 'string'
              ? new TextEncoder().encode(content)
              : content,
          );
        }
        files.set(manifest.id, storedFiles);
        entries.set(manifest.id, {
          id: manifest.id,
          manifest,
          dirName: encodeURIComponent(manifest.id),
          installedAt: existing?.installedAt ?? now,
          updatedAt: now,
        });
        return manifest;
      },
      async remove(id: string) {
        state.removeCalls.push(id);
        files.delete(id);
        return entries.delete(id);
      },
      async readFile(id: string, relativePath: string) {
        state.readCalls.push({ id, relativePath });
        const bytes = files.get(id)?.get(relativePath);
        if (bytes === undefined) {
          throw new Error(`Missing file ${id}/${relativePath}`);
        }
        return bytes;
      },
    };
    return { bridge, entries, files, state };
  }

  it('installs files, loads extensions via readFile, synthesizes disk state, and removes on uninstall', async () => {
    const { bridge, entries, files, state } = createMockBridge();
    const storage = new MemoryStorage();
    const facetName = 'plugin-manager.test.electron';
    const url = 'https://cdn.example.com/electron-plugin.mjs';
    const code = makePluginCode({
      id: 'url-cdn.example.com-electron-plugin',
      commandId: 'electron.cmd',
      facetName,
      facetValue: 'electron-facet',
    });
    const { fetcher } = createFetcher((requested) => {
      if (requested === url) return textResponse(code);
      return textResponse('not found', 404);
    });
    const fallback = createWebPluginHostAdapter({ storage, fetcher });
    const adapter = createElectronPluginHostAdapter(bridge, fallback);
    const host1 = createHost();
    const manager1 = new PluginManager({
      context: host1.context,
      adapter,
    });

    const record = await manager1.install(url);
    const id = record.id;
    expect(id).toBe('url-cdn.example.com-electron-plugin');
    expect(record.status).toBe('active');
    expect(state.installCalls).toBe(1);
    expect(state.lastInstallManifest).toMatchObject({
      id,
      entry: 'index.js',
      name: id,
      version: '0.0.0',
    });
    expect(entries.has(id)).toBe(true);
    const storedFile = files.get(id)?.get('index.js');
    expect(storedFile).toBeDefined();
    expect(new TextDecoder().decode(storedFile)).toBe(code);
    expect(state.readCalls.length).toBeGreaterThan(0);
    expect(
      state.readCalls.some(
        (call) => call.id === id && call.relativePath === 'index.js',
      ),
    ).toBe(true);
    expect(commandIds(host1.facets)).toEqual(['electron.cmd']);
    expect(facetValues(host1.facets, facetName)).toEqual(['electron-facet']);

    // A fresh adapter with empty fallback storage synthesizes state from disk.
    const freshFallback = createWebPluginHostAdapter({
      storage: new MemoryStorage(),
      fetcher,
    });
    const freshAdapter = createElectronPluginHostAdapter(
      bridge,
      freshFallback,
    );
    const diskState = await freshAdapter.loadPersistedState();
    expect(diskState?.plugins.map((plugin) => plugin.id)).toEqual([id]);
    expect(diskState?.plugins[0]?.enabled).toBe(true);

    const host2 = createHost();
    const manager2 = new PluginManager({
      context: host2.context,
      adapter: freshAdapter,
    });
    await manager2.boot();
    expect(manager2.getPlugin(id)?.status).toBe('active');
    expect(commandIds(host2.facets)).toEqual(['electron.cmd']);
    expect(facetValues(host2.facets, facetName)).toEqual(['electron-facet']);
    manager2.dispose();

    await manager1.uninstall(id);
    expect(state.removeCalls).toContain(id);
    expect(entries.has(id)).toBe(false);
    expect(commandIds(host1.facets)).toEqual([]);
    expect(facetValues(host1.facets, facetName)).toEqual([]);
    manager1.dispose();
  });
});

describe('Wave 2A plugin runtime target (Decision 3A)', () => {
  it('validates runtime on manifests and index entries and local source specs', () => {
    const baseManifest = {
      id: '@acme/runtime-plugin',
      name: 'Runtime Plugin',
      version: '1.0.0',
      description: 'Runtime target test',
      entry: 'index.js',
    };
    const universal = validatePluginManifest({
      ...baseManifest,
      runtime: 'universal',
    });
    expect(universal.ok).toBe(true);
    if (universal.ok) expect(universal.manifest.runtime).toBe('universal');

    const desktop = validatePluginManifest({
      ...baseManifest,
      runtime: 'desktop',
    });
    expect(desktop.ok).toBe(true);
    if (desktop.ok) expect(desktop.manifest.runtime).toBe('desktop');

    expect(
      validatePluginManifest({ ...baseManifest, runtime: 'web' }).ok,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...baseManifest, runtime: 42 }).ok,
    ).toBe(false);

    const index = validatePluginIndexDocument(
      {
        schemaVersion: 1,
        name: 'Runtime Index',
        url: 'https://example.com/index.json',
        updatedAt: '2026-01-01T00:00:00.000Z',
        plugins: [{ ...baseManifest, runtime: 'desktop' }],
      },
      'https://fallback.example.com/index.json',
    );
    expect(index.ok).toBe(true);
    if (index.ok) {
      expect(index.index.plugins[0]?.runtime).toBe('desktop');
    }

    expect(
      validatePluginSourceSpec({
        kind: 'local',
        path: ' /abs/path/to/plugin ',
      }),
    ).toEqual({
      ok: true,
      source: { kind: 'local', path: '/abs/path/to/plugin' },
    });
    expect(validatePluginSourceSpec({ kind: 'local', path: '' }).ok).toBe(
      false,
    );
    expect(
      validatePluginSourceSpec({ kind: 'local', path: '/bad\0path' }).ok,
    ).toBe(false);
  });

  it('parses and formats local: and file:// plugin specs', () => {
    expect(parseInstallSpec('local:/abs/path/to/plugin')).toEqual({
      kind: 'local',
      path: '/abs/path/to/plugin',
    });
    expect(parseInstallSpec('local:./my-plugin')).toEqual({
      kind: 'local',
      path: './my-plugin',
    });
    expect(parseInstallSpec('file:///path/to/plugin')).toEqual({
      kind: 'local',
      path: '/path/to/plugin',
    });
    expect(
      formatInstallSpec({ kind: 'local', path: '/abs/path/to/plugin' }),
    ).toBe('local:/abs/path/to/plugin');
    const local: PluginSourceSpec = { kind: 'local', path: './my-plugin' };
    expect(parseInstallSpec(formatInstallSpec(local))).toEqual(local);

    expect(() => parseInstallSpec('local:')).toThrow();
    expect(() => parseInstallSpec('file://')).toThrow();
    expect(() => parseInstallSpec('local:/bad\0path')).toThrow();
  });

  it('blocks desktop-only plugins cleanly on web and accepts them on desktop', async () => {
    const manifest = {
      id: 'desktop-only-plugin',
      name: 'Desktop Only',
      version: '1.0.0',
      description: 'Requires native host capabilities',
      entry: 'https://example.com/desktop-only.js',
      runtime: 'desktop' as const,
    };
    let loadCalls = 0;
    const adapter = {
      async fetchIndex(url: string) {
        return {
          schemaVersion: 1 as const,
          name: 'test',
          url,
          updatedAt: '2026-01-01T00:00:00.000Z',
          plugins: [],
        };
      },
      async resolveSource() {
        return { manifest, code: 'export default {}' };
      },
      async loadExtension() {
        loadCalls++;
        return defineExtension({
          id: manifest.id,
          version: manifest.version,
          activate() {},
        });
      },
      async loadPersistedState() {
        return null;
      },
      async savePersistedState() {},
    };

    const webHost = createHost();
    const webManager = new PluginManager({
      context: webHost.context,
      adapter,
    });
    expect(webManager.runtime).toBe('web');
    const blocked = await webManager.install({
      kind: 'url',
      url: manifest.entry,
    });
    expect(blocked.status).toBe('error');
    expect(blocked.error).toBe(
      'This plugin requires TypeTree Desktop (native host capabilities).',
    );
    expect(loadCalls).toBe(0);
    webManager.dispose();

    const desktopHost = createHost();
    const desktopManager = new PluginManager({
      context: desktopHost.context,
      adapter,
      runtime: 'desktop',
    });
    expect(desktopManager.runtime).toBe('desktop');
    const accepted = await desktopManager.install({
      kind: 'url',
      url: manifest.entry,
    });
    expect(accepted.status).toBe('active');
    expect(accepted.error).toBeUndefined();
    expect(loadCalls).toBe(1);
    desktopManager.dispose();
  });

  it('rewrites esm.sh root-relative and relative specifiers only in import/export clauses', () => {
    const input = [
      'import { a } from "/v135/pkg@1.0.0/es2022/pkg.mjs";',
      'import "./sub.js";',
      "export { b } from './more.js';",
      'export * from "../chunk.js";',
      'const lazy = await import("/v135/lazy.js");',
      'const notImport = "/v135/string-literal.js";',
      '// import "./comment.js";',
    ].join('\n');
    const output = rewriteEsmShRelativeSpecifiers(
      input,
      'https://esm.sh/pkg@1.0.0',
    );
    expect(output).toContain(
      'from "https://esm.sh/v135/pkg@1.0.0/es2022/pkg.mjs";',
    );
    expect(output).toContain('import "https://esm.sh/sub.js";');
    expect(output).toContain("from 'https://esm.sh/more.js';");
    expect(output).toContain('from "https://esm.sh/chunk.js";');
    expect(output).toContain('import("https://esm.sh/v135/lazy.js")');
    expect(output).toContain('const notImport = "/v135/string-literal.js";');
    expect(output).toContain('// import "./comment.js";');

    expect(
      rewriteEsmShRelativeSpecifiers(
        'import "./sub.js";',
        'https://esm.sh/v135/pkg/index.js',
      ),
    ).toBe('import "https://esm.sh/v135/pkg/sub.js";');
  });

  it('builds native protocol URLs and exposes layoutRenderer on the runtime bridge', () => {
    expect(
      buildPluginProtocolUrl('@typetree/plugin-csv', 'index.js', 2),
    ).toBe('typetree-plugin://local/%40typetree%2Fplugin-csv/index.js?v=2');
    expect(buildPluginProtocolUrl('demo-plugin', './dist/index.js')).toBe(
      'typetree-plugin://local/demo-plugin/dist/index.js',
    );
    expect(TYPETREE_HOST_IMPORT_SPECIFIERS).toContain(
      '@typetree/layout-renderer',
    );
    expect(
      rewriteHostBareSpecifiers(
        "import { LayoutArena } from '@typetree/layout-renderer';",
      ),
    ).toBe(
      'const { LayoutArena } = globalThis.__TYPETREE_RUNTIME__.layoutRenderer;',
    );

    const globalKey = '__TYPETREE_RUNTIME__';
    const globalRecord = globalThis as unknown as Record<string, unknown>;
    const previous = globalRecord[globalKey];
    const marker = { renderer: 'layout-renderer-marker' };
    try {
      installTypeTreeRuntimeBridge({
        version: 'test-bridge',
        kernel: {},
        core: {},
        pluginSdk: {},
        layoutRenderer: marker,
      });
      const bridge = globalRecord[globalKey] as
        | { readonly layoutRenderer?: unknown }
        | undefined;
      expect(bridge?.layoutRenderer).toBe(marker);
    } finally {
      if (previous === undefined) {
        delete globalRecord[globalKey];
      } else {
        globalRecord[globalKey] = previous;
      }
    }
  });

  it('falls back cleanly to Storage when IndexedDB is unavailable', async () => {
    const fallback = new MemoryStorage();
    const store = createIdbPluginStateStore({
      fallbackStorage: fallback,
      fallbackStorageKey: 'plugin-state-key',
    });
    await store.save('serialized-state');
    expect(fallback.getItem('plugin-state-key')).toBe('serialized-state');
    expect(await store.load()).toBe('serialized-state');
  });

  it('migrates a legacy localStorage state into IndexedDB on first load', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'indexedDB',
    );
    const factory = createFakeIndexedDbFactory();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: factory,
      configurable: true,
      writable: true,
    });
    try {
      const legacy = new MemoryStorage();
      const legacyValue = JSON.stringify({
        schemaVersion: 1,
        indexUrls: [],
        plugins: [],
      });
      legacy.setItem('typetree.plugins.v1', legacyValue);
      const store = createIdbPluginStateStore({
        dbName: 'typetree-plugin-test-migration',
        fallbackStorage: legacy,
        fallbackStorageKey: 'typetree.plugins.v1',
      });
      expect(await store.load()).toBe(legacyValue);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const migrated = createIdbPluginStateStore({
        dbName: 'typetree-plugin-test-migration',
        fallbackStorageKey: 'typetree.plugins.v1',
      });
      expect(await migrated.load()).toBe(legacyValue);

      const nextValue = JSON.stringify({
        schemaVersion: 1,
        indexUrls: [],
        plugins: [{ id: 'idb-plugin' }],
      });
      await migrated.save(nextValue);
      expect(await migrated.load()).toBe(nextValue);
      expect(legacy.getItem('typetree.plugins.v1')).toBe(legacyValue);
    } finally {
      if (originalDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
      } else {
        delete (globalThis as { indexedDB?: unknown }).indexedDB;
      }
    }
  });

  it('extracts CORS .tgz URL plugins through DecompressionStream and ustar parsing', async () => {
    const facetName = 'plugin-manager.test.tarball';
    const code = makePluginCode({
      id: '@acme/tar-plugin',
      commandId: 'tar.cmd',
      facetName,
      facetValue: 'tar-facet',
    });
    const tar = buildTestTar({
      'package/package.json': JSON.stringify({
        name: '@acme/tar-plugin',
        version: '2.3.4',
      }),
      'package/typetree-plugin.json': JSON.stringify({
        id: '@acme/tar-plugin',
        name: 'Tar Plugin',
        version: '2.3.4',
        description: 'From tarball',
        entry: 'dist/index.js',
        runtime: 'universal',
        contributes: { commands: ['tar.cmd'] },
      }),
      'package/dist/index.js': code,
    });
    const gz = gzipSync(tar);
    const url = 'https://cdn.example.com/plugins/tar-plugin.tgz';
    const { fetcher } = createFetcher((requested) => {
      if (requested === url) return new Response(gz, { status: 200 });
      return textResponse('not found', 404);
    });
    const adapter = createWebPluginHostAdapter({
      storage: new MemoryStorage(),
      fetcher,
    });
    const resolved = await adapter.resolveSource(
      { kind: 'url', url },
      [],
    );
    expect(resolved.manifest).toMatchObject({
      id: '@acme/tar-plugin',
      name: 'Tar Plugin',
      version: '2.3.4',
      description: 'From tarball',
      entry: url,
      runtime: 'universal',
      contributes: { commands: ['tar.cmd'] },
    });
    expect(resolved.code).toBe(code);

    const { context, facets } = createHost();
    const manager = new PluginManager({ context, adapter });
    const record = await manager.install(url);
    expect(record.status).toBe('active');
    expect(commandIds(facets)).toEqual(['tar.cmd']);
    expect(facetValues(facets, facetName)).toEqual(['tar-facet']);
    manager.dispose();
  });

  it('rejects local: plugin specs on the web runtime adapter', async () => {
    const adapter = createWebPluginHostAdapter({
      storage: new MemoryStorage(),
      fetcher: async () => textResponse('not called', 404),
    });
    await expect(
      adapter.resolveSource({ kind: 'local', path: '/tmp/plugin' }, []),
    ).rejects.toThrow(
      'Local directory plugins (local:) require TypeTree Desktop.',
    );
  });

  it('uses desktop disk state as single SSOT and never writes localStorage when saveState exists', async () => {
    const storage = new MemoryStorage();
    const legacyState = {
      schemaVersion: 1,
      indexUrls: [],
      plugins: [
        {
          id: 'legacy-localstorage-plugin',
          manifest: {
            id: 'legacy-localstorage-plugin',
            name: 'Legacy',
            version: '1.0.0',
            description: 'Should be ignored',
            entry: 'index.js',
          },
          source: { kind: 'url', url: 'https://example.com/legacy.js' },
          enabled: true,
          status: 'active',
          installedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          reloadNonce: 1,
        },
      ],
    };
    storage.setItem(DEFAULT_STORAGE_KEY, JSON.stringify(legacyState));

    let diskState: Record<string, unknown> | null = null;
    let loadStateCalls = 0;
    let saveStateCalls = 0;
    let listCalls = 0;
    const entries = new Map<string, ElectronHostPluginEntry>();
    const files = new Map<string, Map<string, Uint8Array>>();
    const bridge: ElectronHostPluginsBridge = {
      async list() {
        listCalls++;
        return [...entries.values()];
      },
      async install(manifest, installFiles) {
        const now = Date.now();
        const existing = entries.get(manifest.id);
        const stored = new Map<string, Uint8Array>();
        for (const [relativePath, content] of Object.entries(installFiles)) {
          stored.set(
            relativePath,
            typeof content === 'string'
              ? new TextEncoder().encode(content)
              : content,
          );
        }
        files.set(manifest.id, stored);
        entries.set(manifest.id, {
          id: manifest.id,
          manifest,
          dirName: encodeURIComponent(manifest.id),
          installedAt: existing?.installedAt ?? now,
          updatedAt: now,
        });
        return manifest;
      },
      async remove(id) {
        files.delete(id);
        return entries.delete(id);
      },
      async readFile(id, relativePath) {
        const bytes = files.get(id)?.get(relativePath);
        if (bytes === undefined) throw new Error('missing file');
        return bytes;
      },
      async loadState() {
        loadStateCalls++;
        return diskState;
      },
      async saveState(state) {
        saveStateCalls++;
        diskState = state;
      },
    };

    const facetName = 'plugin-manager.test.desktop.ssot';
    const code = makePluginCode({
      id: 'desktop-ssot-plugin',
      commandId: 'desktop.ssot.cmd',
      facetName,
      facetValue: 'desktop-ssot',
    });
    const { fetcher } = createFetcher((requested) => {
      if (requested === 'https://cdn.example.com/desktop-ssot.js') {
        return textResponse(code);
      }
      return textResponse('not found', 404);
    });
    const fallback = createWebPluginHostAdapter({ storage, fetcher });
    const adapter = createElectronPluginHostAdapter(bridge, fallback);

    expect(await adapter.loadPersistedState()).toBeNull();
    expect(loadStateCalls).toBe(1);
    expect(listCalls).toBe(1);

    const { context, facets } = createHost();
    const manager = new PluginManager({
      context,
      adapter,
      runtime: 'desktop',
    });
    const record = await manager.install(
      'https://cdn.example.com/desktop-ssot.js',
    );
    expect(record.status).toBe('active');
    expect(saveStateCalls).toBeGreaterThan(0);
    expect(
      (diskState?.['plugins'] as readonly { id: string }[] | undefined)?.some(
        (plugin) => plugin.id === record.id,
      ),
    ).toBe(true);
    expect(storage.getItem(DEFAULT_STORAGE_KEY)).toContain(
      'legacy-localstorage-plugin',
    );
    expect(storage.getItem(DEFAULT_STORAGE_KEY)).not.toContain(record.id);
    manager.dispose();

    diskState = {
      schemaVersion: 1,
      indexUrls: [],
      plugins: [],
    };
    expect(await adapter.loadPersistedState()).toEqual({
      schemaVersion: 1,
      indexUrls: [],
      plugins: [],
    });
  });

  it('delegates local: installs to installLocalDir and preserves runtime/contributes', async () => {
    const localDirCalls: string[] = [];
    const localEntry: ElectronHostPluginEntry = {
      id: 'local-directory-plugin',
      dirName: 'local-directory-plugin',
      installedAt: 1000,
      updatedAt: 2000,
      manifest: {
        id: 'local-directory-plugin',
        name: 'Local Directory Plugin',
        version: '1.2.3',
        description: 'Local plugin',
        entry: 'index.js',
        runtime: 'desktop',
        contributes: { commands: ['local.cmd'] },
      },
      installSource: { type: 'local', path: '/abs/local-directory-plugin' },
    };
    const bridge: ElectronHostPluginsBridge = {
      async list() {
        return [localEntry];
      },
      async install() {
        return {};
      },
      async remove() {
        return true;
      },
      async readFile() {
        return new Uint8Array();
      },
      async installLocalDir(dirPath) {
        localDirCalls.push(dirPath);
        return localEntry;
      },
      async loadState() {
        return null;
      },
      async saveState() {},
    };
    const adapter = createElectronPluginHostAdapter(
      bridge,
      createWebPluginHostAdapter({
        storage: new MemoryStorage(),
        fetcher: async () => textResponse('not called', 404),
      }),
    );
    const resolved = await adapter.resolveSource(
      { kind: 'local', path: '/abs/local-directory-plugin' },
      [],
    );
    expect(localDirCalls).toEqual(['/abs/local-directory-plugin']);
    expect(resolved.manifest).toMatchObject({
      id: 'local-directory-plugin',
      name: 'Local Directory Plugin',
      version: '1.2.3',
      runtime: 'desktop',
      contributes: { commands: ['local.cmd'] },
      entry: 'index.js',
    });

    const state = await adapter.loadPersistedState();
    expect(state?.plugins[0]?.manifest).toMatchObject({
      id: 'local-directory-plugin',
      runtime: 'desktop',
      contributes: { commands: ['local.cmd'] },
    });
    expect(state?.plugins[0]?.source).toEqual({
      kind: 'local',
      path: '/abs/local-directory-plugin',
    });

    const noLocalBridge: ElectronHostPluginsBridge = {
      list: async () => [],
      install: async () => ({}),
      remove: async () => true,
      readFile: async () => new Uint8Array(),
    };
    await expect(
      createElectronPluginHostAdapter(
        noLocalBridge,
        createWebPluginHostAdapter({
          storage: new MemoryStorage(),
          fetcher: async () => textResponse('not called', 404),
        }),
      ).resolveSource({ kind: 'local', path: '/tmp/foo' }, []),
    ).rejects.toThrow(/installLocalDir|Local directory/);
  });

  it('preserves manifest runtime and contributes when installing remote plugins into the host', async () => {
    const installs: {
      readonly manifest: ElectronHostPluginManifest;
      readonly files: Readonly<Record<string, string | Uint8Array>>;
    }[] = [];
    const bridge: ElectronHostPluginsBridge = {
      list: async () => [],
      install: async (manifest, files) => {
        installs.push({ manifest, files });
        return manifest;
      },
      remove: async () => true,
      readFile: async () => new Uint8Array(),
      loadState: async () => null,
      saveState: async () => {},
    };
    const remoteManifest = {
      id: 'remote-runtime-plugin',
      name: 'Remote Runtime Plugin',
      version: '1.0.0',
      description: 'Remote manifest with runtime metadata',
      entry: 'https://cdn.example.com/remote-runtime-plugin.js',
      runtime: 'desktop' as const,
      contributes: { commands: ['remote.cmd'] },
    };
    const fallback = {
      async fetchIndex(url: string) {
        return {
          schemaVersion: 1 as const,
          name: 'fallback',
          url,
          updatedAt: '2026-01-01T00:00:00.000Z',
          plugins: [],
        };
      },
      async resolveSource() {
        return { manifest: remoteManifest, code: 'export default {}' };
      },
      async loadExtension() {
        throw new Error('not used');
      },
      async loadPersistedState() {
        return null;
      },
      async savePersistedState() {},
    };
    const adapter = createElectronPluginHostAdapter(bridge, fallback);
    const resolved = await adapter.resolveSource(
      { kind: 'url', url: remoteManifest.entry },
      [],
    );
    expect(resolved.manifest.runtime).toBe('desktop');
    expect(installs).toHaveLength(1);
    expect(installs[0]?.manifest).toMatchObject({
      id: 'remote-runtime-plugin',
      runtime: 'desktop',
      contributes: { commands: ['remote.cmd'] },
      entry: 'index.js',
      installSource: { type: 'url', url: remoteManifest.entry },
    });
  });

  it('routes host bridge fetch through CORS-free source resolution when provided', async () => {
    const code = makePluginCode({
      id: 'host-fetched-plugin',
      commandId: 'host.fetched.cmd',
      facetName: 'plugin-manager.test.host-fetch',
      facetValue: 'host-fetched',
    });
    const requested: string[] = [];
    const bridge: ElectronHostPluginsBridge = {
      list: async () => [],
      install: async () => ({}),
      remove: async () => true,
      readFile: async () => new Uint8Array(),
      loadState: async () => null,
      saveState: async () => {},
      async fetch(url) {
        requested.push(url);
        if (url === 'https://cdn.example.com/host-fetched.js') {
          return new Response(code, { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    };
    const fallback = createWebPluginHostAdapter({
      storage: new MemoryStorage(),
      fetcher: async () => {
        throw new Error('ambient fetch must not be used');
      },
    });
    const adapter = createElectronPluginHostAdapter(bridge, fallback);
    const resolved = await adapter.resolveSource(
      { kind: 'url', url: 'https://cdn.example.com/host-fetched.js' },
      [],
    );
    expect(resolved.code).toBe(code);
    expect(requested).toEqual([
      'https://cdn.example.com/host-fetched.js',
    ]);
  });
});

function buildTestTar(entries: Readonly<Record<string, string>>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const writeAscii = (target: Uint8Array, offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) {
      target[offset + index] = text.charCodeAt(index) & 0xff;
    }
  };
  const writeOctal = (
    target: Uint8Array,
    offset: number,
    length: number,
    value: number,
  ) => {
    const digits = value
      .toString(8)
      .padStart(length - 1, '0')
      .slice(-(length - 1));
    writeAscii(target, offset, digits);
    target[offset + length - 1] = 0;
  };
  for (const [name, content] of Object.entries(entries)) {
    const data = encoder.encode(content);
    const header = new Uint8Array(512);
    writeAscii(header, 0, name);
    writeAscii(header, 100, '0000644\0');
    writeAscii(header, 108, '0000000\0');
    writeAscii(header, 116, '0000000\0');
    writeOctal(header, 124, 12, data.byteLength);
    writeOctal(header, 136, 12, 0);
    header.fill(0x20, 148, 156);
    header[156] = '0'.charCodeAt(0);
    writeAscii(header, 257, 'ustar\0');
    writeAscii(header, 263, '00');
    let checksum = 0;
    for (let index = 0; index < 512; index++) {
      checksum += header[index] ?? 0;
    }
    const checksumText = checksum.toString(8).padStart(6, '0').slice(-6);
    writeAscii(header, 148, checksumText);
    header[154] = 0;
    header[155] = 0x20;
    chunks.push(header);
    chunks.push(data);
    const remainder = data.byteLength % 512;
    if (remainder !== 0) {
      chunks.push(new Uint8Array(512 - remainder));
    }
  }
  chunks.push(new Uint8Array(1024));
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function createFakeIndexedDbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();
  const factory = {
    open(dbName: string) {
      const request: {
        result?: unknown;
        onupgradeneeded?: () => void;
        onsuccess?: () => void;
        onerror?: () => void;
        onblocked?: () => void;
      } = {};
      queueMicrotask(() => {
        let dbStores = databases.get(dbName);
        const isNew = dbStores === undefined;
        if (dbStores === undefined) {
          dbStores = new Map<string, Map<string, unknown>>();
          databases.set(dbName, dbStores);
        }
        const currentDbStores = dbStores;
        let hasStores = !isNew;
        const transaction = (storeName: string) => {
          let storeData = currentDbStores.get(storeName);
          if (storeData === undefined) {
            storeData = new Map<string, unknown>();
            currentDbStores.set(storeName, storeData);
          }
          const activeStore = storeData;
          const tx: {
            oncomplete?: () => void;
            onerror?: () => void;
            onabort?: () => void;
            objectStore: (name: string) => {
              get: (key: string) => unknown;
              put: (value: unknown, key: string) => unknown;
            };
          } = {
            objectStore(_name: string) {
              return {
                get(key: string) {
                  const getRequest: {
                    result?: unknown;
                    onsuccess?: () => void;
                    onerror?: () => void;
                  } = {};
                  queueMicrotask(() => {
                    getRequest.result = activeStore.get(key);
                    getRequest.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return getRequest;
                },
                put(value: unknown, key: string) {
                  const putRequest: {
                    onsuccess?: () => void;
                    onerror?: () => void;
                  } = {};
                  queueMicrotask(() => {
                    activeStore.set(key, value);
                    putRequest.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return putRequest;
                },
              };
            },
          };
          return tx;
        };
        const db = {
          objectStoreNames: {
            contains(storeName: string) {
              return hasStores || currentDbStores.has(storeName);
            },
          },
          createObjectStore(storeName: string) {
            if (!currentDbStores.has(storeName)) {
              currentDbStores.set(storeName, new Map<string, unknown>());
            }
            hasStores = true;
          },
          close() {},
          transaction(storeName: string) {
            return transaction(storeName);
          },
        };
        request.result = db;
        if (isNew) {
          request.onupgradeneeded?.();
          hasStores = true;
        }
        request.onsuccess?.();
      });
      return request;
    },
  };
  return factory as unknown as IDBFactory;
}
