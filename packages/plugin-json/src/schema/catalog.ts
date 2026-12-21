import {
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
} from '@typetree/core';

import {
  isJsonObject,
  mappingPairsOf,
  readJsonString,
  type JsonSchemaBinding,
} from '../contracts.js';

// ---------------------------------------------------------------------------
// Built-in Schema URIs & Definitions
// ---------------------------------------------------------------------------

export const SERVICES_WORKBENCH_SCHEMA_URI =
  'typetree://schemas/services-workbench.schema.json' as const;

export const PACKAGE_JSON_SCHEMA_URI =
  'https://json.schemastore.org/package.json' as const;

export const TSCONFIG_JSON_SCHEMA_URI =
  'https://json.schemastore.org/tsconfig.json' as const;

export const ESLINTRC_JSON_SCHEMA_URI =
  'https://json.schemastore.org/eslintrc.json' as const;

export const SERVICES_WORKBENCH_SCHEMA: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SERVICES_WORKBENCH_SCHEMA_URI,
  type: 'object',
  required: ['name', 'version', 'services'],
  properties: {
    name: {
      type: 'string',
      minLength: 1,
      description: 'Workspace display name',
    },
    version: {
      type: 'string',
      pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$',
      description: 'Semantic version',
    },
    theme: {
      type: 'string',
      enum: ['dark', 'light', 'system'],
      default: 'dark',
      description: 'Workbench theme mode',
      'x-typetree': { widget: 'enum' },
    },
    accentColor: {
      type: 'string',
      format: 'color',
      default: '#4f9cf9',
      description: 'Primary accent color',
      'x-typetree': { widget: 'color' },
    },
    updatedAt: {
      type: 'string',
      format: 'date-time',
      description: 'Last updated timestamp',
      'x-typetree': { widget: 'date-time' },
    },
    homepage: {
      type: 'string',
      format: 'uri',
      description: 'Project homepage URL',
      'x-typetree': { widget: 'url' },
    },
    notes: {
      type: 'string',
      description: 'Operational notes',
      'x-typetree': { widget: 'multiline' },
    },
    services: {
      type: 'array',
      description: 'Deployed services table',
      'x-typetree': {
        view: 'table',
        columns: ['id', 'service', 'status', 'latencyMs', 'tier'],
      },
      items: { $ref: '#/$defs/ServiceEntry' },
    },
    deployment: {
      description: 'Deployment rollout strategy',
      oneOf: [
        {
          title: 'RollingDeployment',
          description: 'Gradual rolling instance replacement',
          type: 'object',
          required: ['strategy', 'maxSurge'],
          additionalProperties: false,
          properties: {
            strategy: {
              type: 'string',
              const: 'rolling',
            },
            maxSurge: {
              type: 'integer',
              minimum: 0,
              maximum: 100,
              default: 25,
              description: 'Maximum surge percentage during rollout',
            },
          },
        },
        {
          title: 'CanaryDeployment',
          description: 'Progressive traffic-splitting canary rollout',
          type: 'object',
          required: ['strategy', 'trafficPercent'],
          additionalProperties: false,
          properties: {
            strategy: {
              type: 'string',
              const: 'canary',
            },
            trafficPercent: {
              type: 'integer',
              minimum: 0,
              maximum: 100,
              default: 10,
              description: 'Percentage of traffic routed to canary',
              'x-typetree': { widget: 'slider' },
            },
          },
        },
      ],
    },
  },
  $defs: {
    ServiceEntry: {
      type: 'object',
      required: ['id', 'service', 'status', 'latencyMs', 'tier'],
      properties: {
        id: {
          type: 'string',
          minLength: 1,
        },
        service: {
          type: 'string',
          minLength: 1,
        },
        status: {
          type: 'string',
          enum: ['healthy', 'degraded', 'down', 'maintenance'],
          default: 'healthy',
          'x-typetree': { widget: 'enum' },
        },
        latencyMs: {
          type: 'number',
          minimum: 0,
          default: 12,
        },
        tier: {
          type: 'string',
          enum: ['edge', 'core', 'batch'],
          default: 'core',
          'x-typetree': { widget: 'enum' },
        },
        endpoint: {
          type: 'string',
          format: 'uri',
          'x-typetree': { widget: 'url' },
        },
        owner: {
          type: 'string',
          format: 'email',
        },
        lastCheck: {
          type: 'string',
          format: 'date-time',
          'x-typetree': { widget: 'date-time' },
        },
      },
    },
  },
};

export const PACKAGE_JSON_SCHEMA: Record<string, unknown> = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: PACKAGE_JSON_SCHEMA_URI,
  title: 'npm package.json',
  description: 'JSON schema for npm package manifests',
  type: 'object',
  properties: {
    name: {
      type: 'string',
      description: 'Package name',
      pattern:
        '^(?:@[a-z0-9-~][a-z0-9-._~]*/)?[a-z0-9-~][a-z0-9-._~]*$',
    },
    version: {
      type: 'string',
      description: 'Package semantic version',
      pattern:
        '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$',
    },
    description: {
      type: 'string',
      description: 'Package description',
    },
    private: {
      type: 'boolean',
      default: false,
      description: 'Prevents accidental publication',
    },
    type: {
      type: 'string',
      enum: ['commonjs', 'module'],
      default: 'commonjs',
      description: 'Node.js module system',
    },
    main: {
      type: 'string',
      description: 'Primary entry point',
    },
    module: {
      type: 'string',
      description: 'ES module entry point',
    },
    types: {
      type: 'string',
      description: 'TypeScript declarations entry point',
    },
    exports: {
      description: 'Conditional export map',
      oneOf: [
        { type: 'string' },
        { type: 'array', items: { type: 'string' } },
        {
          type: 'object',
          additionalProperties: {
            oneOf: [
              { type: 'string' },
              { type: 'array', items: { type: 'string' } },
              { type: 'object' },
            ],
          },
        },
      ],
    },
    bin: {
      description: 'Executable entry points',
      oneOf: [
        { type: 'string' },
        {
          type: 'object',
          additionalProperties: { type: 'string' },
        },
      ],
    },
    files: {
      type: 'array',
      description: 'Published files and directories',
      items: { type: 'string' },
    },
    scripts: {
      type: 'object',
      description: 'Lifecycle and task scripts',
      additionalProperties: { type: 'string' },
    },
    dependencies: {
      type: 'object',
      description: 'Runtime dependencies',
      additionalProperties: { type: 'string' },
    },
    devDependencies: {
      type: 'object',
      description: 'Development dependencies',
      additionalProperties: { type: 'string' },
    },
    peerDependencies: {
      type: 'object',
      description: 'Peer dependencies',
      additionalProperties: { type: 'string' },
    },
    optionalDependencies: {
      type: 'object',
      description: 'Optional dependencies',
      additionalProperties: { type: 'string' },
    },
    engines: {
      type: 'object',
      description: 'Supported runtime versions',
      additionalProperties: { type: 'string' },
    },
    keywords: {
      type: 'array',
      description: 'Search keywords',
      items: { type: 'string' },
    },
    author: {
      description: 'Package author',
      oneOf: [
        { type: 'string' },
        {
          type: 'object',
          properties: {
            name: { type: 'string' },
            email: { type: 'string', format: 'email' },
            url: { type: 'string', format: 'uri' },
          },
        },
      ],
    },
    license: {
      type: 'string',
      description: 'SPDX license identifier',
    },
    homepage: {
      type: 'string',
      format: 'uri',
      description: 'Project homepage URL',
    },
    repository: {
      description: 'Source repository',
      oneOf: [
        { type: 'string' },
        {
          type: 'object',
          properties: {
            type: { type: 'string' },
            url: { type: 'string', format: 'uri' },
            directory: { type: 'string' },
          },
          required: ['url'],
        },
      ],
    },
    bugs: {
      description: 'Issue tracker',
      oneOf: [
        { type: 'string', format: 'uri' },
        {
          type: 'object',
          properties: {
            url: { type: 'string', format: 'uri' },
            email: { type: 'string', format: 'email' },
          },
        },
      ],
    },
    workspaces: {
      description: 'Monorepo workspace configuration',
      oneOf: [
        {
          type: 'array',
          items: { type: 'string' },
        },
        {
          type: 'object',
          properties: {
            packages: {
              type: 'array',
              items: { type: 'string' },
            },
            nohoist: {
              type: 'array',
              items: { type: 'string' },
            },
          },
        },
      ],
    },
    sideEffects: {
      description: 'Side-effect declarations',
      oneOf: [
        { type: 'boolean' },
        { type: 'string' },
        { type: 'array', items: { type: 'string' } },
      ],
    },
    packageManager: {
      type: 'string',
      description: 'Package manager name and version',
    },
  },
};

export const TSCONFIG_JSON_SCHEMA: Record<string, unknown> = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: TSCONFIG_JSON_SCHEMA_URI,
  title: 'TypeScript tsconfig.json',
  description: 'JSON schema for TypeScript configuration files',
  type: 'object',
  properties: {
    extends: {
      description: 'Base configuration to inherit from',
      oneOf: [
        { type: 'string' },
        {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
        },
      ],
    },
    compilerOptions: {
      type: 'object',
      description: 'TypeScript compiler options',
      properties: {
        target: {
          type: 'string',
          enum: [
            'es5',
            'es6',
            'es2015',
            'es2016',
            'es2017',
            'es2018',
            'es2019',
            'es2020',
            'es2021',
            'es2022',
            'es2023',
            'es2024',
            'esnext',
            'ES5',
            'ES6',
            'ES2015',
            'ES2016',
            'ES2017',
            'ES2018',
            'ES2019',
            'ES2020',
            'ES2021',
            'ES2022',
            'ES2023',
            'ES2024',
            'ESNext',
          ],
        },
        module: {
          type: 'string',
          enum: [
            'none',
            'commonjs',
            'amd',
            'umd',
            'system',
            'es6',
            'es2015',
            'es2020',
            'es2022',
            'esnext',
            'node16',
            'node18',
            'node20',
            'nodenext',
            'preserve',
            'None',
            'CommonJS',
            'AMD',
            'UMD',
            'System',
            'ES6',
            'ES2015',
            'ES2020',
            'ES2022',
            'ESNext',
            'Node16',
            'Node18',
            'Node20',
            'NodeNext',
            'Preserve',
          ],
        },
        moduleResolution: {
          type: 'string',
          enum: [
            'classic',
            'node',
            'node10',
            'node16',
            'nodenext',
            'bundler',
            'Classic',
            'Node',
            'Node10',
            'Node16',
            'NodeNext',
            'Bundler',
          ],
        },
        strict: { type: 'boolean' },
        noUncheckedIndexedAccess: { type: 'boolean' },
        verbatimModuleSyntax: { type: 'boolean' },
        isolatedModules: { type: 'boolean' },
        declaration: { type: 'boolean' },
        declarationMap: { type: 'boolean' },
        sourceMap: { type: 'boolean' },
        composite: { type: 'boolean' },
        skipLibCheck: { type: 'boolean' },
        noEmit: { type: 'boolean' },
        noEmitOnError: { type: 'boolean' },
        rootDir: { type: 'string' },
        outDir: { type: 'string' },
        baseUrl: { type: 'string' },
        paths: {
          type: 'object',
          additionalProperties: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        lib: {
          type: 'array',
          items: { type: 'string' },
        },
        types: {
          type: 'array',
          items: { type: 'string' },
        },
        jsx: {
          type: 'string',
          enum: [
            'preserve',
            'react',
            'react-jsx',
            'react-jsxdev',
            'react-native',
            'Preserve',
            'React',
            'ReactJSX',
            'ReactJSXDev',
            'ReactNative',
          ],
        },
      },
    },
    include: {
      type: 'array',
      items: { type: 'string' },
    },
    exclude: {
      type: 'array',
      items: { type: 'string' },
    },
    files: {
      type: 'array',
      items: { type: 'string' },
    },
    references: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          prepend: { type: 'boolean' },
        },
        required: ['path'],
      },
    },
  },
};

export const ESLINTRC_JSON_SCHEMA: Record<string, unknown> = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: ESLINTRC_JSON_SCHEMA_URI,
  title: 'ESLint configuration',
  description: 'JSON schema for legacy .eslintrc.json configuration files',
  type: 'object',
  properties: {
    root: {
      type: 'boolean',
      description: 'Stops ESLint from looking for parent configs',
    },
    env: {
      type: 'object',
      description: 'Predefined global environments',
      properties: {
        browser: { type: 'boolean' },
        node: { type: 'boolean' },
        es2021: { type: 'boolean' },
        es2022: { type: 'boolean' },
        es2024: { type: 'boolean' },
        jest: { type: 'boolean' },
        worker: { type: 'boolean' },
      },
    },
    extends: {
      description: 'Shareable configurations to extend',
      oneOf: [
        { type: 'string' },
        {
          type: 'array',
          items: { type: 'string' },
        },
      ],
    },
    parser: {
      type: 'string',
      description: 'Custom ESLint parser',
    },
    parserOptions: {
      type: 'object',
      description: 'Parser configuration',
      properties: {
        ecmaVersion: {
          oneOf: [
            {
              type: 'number',
              enum: [3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024],
            },
            {
              type: 'string',
              enum: ['latest'],
            },
          ],
        },
        sourceType: {
          type: 'string',
          enum: ['script', 'module'],
        },
        project: {
          oneOf: [
            { type: 'string' },
            {
              type: 'array',
              items: { type: 'string' },
            },
          ],
        },
        ecmaFeatures: {
          type: 'object',
          properties: {
            jsx: { type: 'boolean' },
            globalReturn: { type: 'boolean' },
            impliedStrict: { type: 'boolean' },
            experimentalObjectRestSpread: { type: 'boolean' },
          },
        },
      },
    },
    plugins: {
      type: 'array',
      items: { type: 'string' },
    },
    rules: {
      type: 'object',
      additionalProperties: {
        oneOf: [
          {
            type: 'string',
            enum: ['off', 'warn', 'error'],
          },
          {
            type: 'number',
            enum: [0, 1, 2],
          },
          {
            type: 'array',
          },
        ],
      },
    },
    overrides: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          files: {
            oneOf: [
              { type: 'string' },
              {
                type: 'array',
                items: { type: 'string' },
              },
            ],
          },
          excludedFiles: {
            oneOf: [
              { type: 'string' },
              {
                type: 'array',
                items: { type: 'string' },
              },
            ],
          },
          extends: {
            oneOf: [
              { type: 'string' },
              {
                type: 'array',
                items: { type: 'string' },
              },
            ],
          },
          parser: { type: 'string' },
          parserOptions: { type: 'object' },
          plugins: {
            type: 'array',
            items: { type: 'string' },
          },
          rules: { type: 'object' },
          env: { type: 'object' },
          globals: { type: 'object' },
          settings: { type: 'object' },
        },
        required: ['files'],
      },
    },
    ignorePatterns: {
      oneOf: [
        { type: 'string' },
        {
          type: 'array',
          items: { type: 'string' },
        },
      ],
    },
    globals: {
      type: 'object',
      additionalProperties: {
        oneOf: [
          { type: 'boolean' },
          {
            type: 'string',
            enum: ['readonly', 'writable', 'off', 'readable', 'writeable'],
          },
        ],
      },
    },
    settings: {
      type: 'object',
    },
  },
};

// ---------------------------------------------------------------------------
// Built-in Catalog
// ---------------------------------------------------------------------------

export const BUILTIN_SCHEMA_CATALOG: readonly JsonSchemaBinding[] = [
  {
    uri: PACKAGE_JSON_SCHEMA_URI,
    name: 'package.json',
    schema: PACKAGE_JSON_SCHEMA,
  },
  {
    uri: TSCONFIG_JSON_SCHEMA_URI,
    name: 'tsconfig.json',
    schema: TSCONFIG_JSON_SCHEMA,
  },
  {
    uri: ESLINTRC_JSON_SCHEMA_URI,
    name: '.eslintrc.json',
    schema: ESLINTRC_JSON_SCHEMA,
  },
];

// ---------------------------------------------------------------------------
// Runtime Schema Registry
// ---------------------------------------------------------------------------

export type RuntimeSchemaFileMatcher =
  | string
  | RegExp
  | ((baseName: string, fullFileName: string) => boolean);

export interface RuntimeSchemaBinding extends JsonSchemaBinding {
  readonly fileMatch?: readonly RuntimeSchemaFileMatcher[];
}

const runtimeSchemaRegistry = new Map<string, RuntimeSchemaBinding>();
const catalogListeners = new Set<() => void>();

function notifyCatalogListeners(): void {
  for (const listener of [...catalogListeners]) {
    try {
      listener();
    } catch {
      // Listener failures must not break catalog updates.
    }
  }
}

export function registerRuntimeSchema(
  binding: RuntimeSchemaBinding,
): () => void {
  const trimmedUri = binding.uri.trim();
  const { baseUri } = splitSchemaUri(trimmedUri);
  if (baseUri.length === 0) return () => {};

  const entry: RuntimeSchemaBinding = {
    uri: trimmedUri,
    name: binding.name,
    schema: binding.schema,
    ...(binding.fileMatch !== undefined
      ? { fileMatch: [...binding.fileMatch] }
      : {}),
  };
  runtimeSchemaRegistry.set(baseUri, entry);
  notifyCatalogListeners();

  return () => {
    if (runtimeSchemaRegistry.get(baseUri) === entry) {
      runtimeSchemaRegistry.delete(baseUri);
      notifyCatalogListeners();
    }
  };
}

export function unregisterRuntimeSchema(uri: string): boolean {
  const { baseUri } = splitSchemaUri(uri.trim());
  if (!runtimeSchemaRegistry.delete(baseUri)) return false;
  notifyCatalogListeners();
  return true;
}

export function getRuntimeSchemas(): readonly RuntimeSchemaBinding[] {
  return [...runtimeSchemaRegistry.values()];
}

export function clearRuntimeSchemas(): void {
  if (runtimeSchemaRegistry.size === 0) return;
  runtimeSchemaRegistry.clear();
  notifyCatalogListeners();
}

export function getSchemaCatalog(): readonly JsonSchemaBinding[] {
  const catalog: JsonSchemaBinding[] = [];
  const seenBaseUris = new Set<string>();

  for (const builtin of BUILTIN_SCHEMA_CATALOG) {
    const { baseUri } = splitSchemaUri(builtin.uri);
    seenBaseUris.add(baseUri);
    catalog.push(runtimeSchemaRegistry.get(baseUri) ?? builtin);
  }

  for (const [baseUri, binding] of runtimeSchemaRegistry) {
    if (seenBaseUris.has(baseUri)) continue;
    seenBaseUris.add(baseUri);
    catalog.push(binding);
  }

  return catalog;
}

export function findCatalogSchemaByUri(
  uri: string,
): JsonSchemaBinding | undefined {
  const { baseUri } = splitSchemaUri(uri.trim());
  const runtime = runtimeSchemaRegistry.get(baseUri);
  if (runtime !== undefined) return runtime;
  return BUILTIN_SCHEMA_CATALOG.find(
    (binding) => splitSchemaUri(binding.uri).baseUri === baseUri,
  );
}

export function onSchemaCatalogChange(listener: () => void): () => void {
  catalogListeners.add(listener);
  return () => {
    catalogListeners.delete(listener);
  };
}

function escapeRuntimeFilePattern(pattern: string): string {
  return pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
}

function matchesRuntimeFileMatcher(
  matcher: RuntimeSchemaFileMatcher,
  base: string,
  fileName: string,
): boolean {
  if (typeof matcher === 'function') {
    try {
      return Boolean(matcher(base, fileName));
    } catch {
      return false;
    }
  }
  if (matcher instanceof RegExp) {
    if (matcher.global || matcher.sticky) matcher.lastIndex = 0;
    return matcher.test(base);
  }
  const pattern = matcher.trim().toLowerCase();
  if (pattern.length === 0) return false;
  if (!pattern.includes('*')) return base === pattern;
  if (pattern.startsWith('*.')) {
    const suffix = escapeRuntimeFilePattern(pattern.slice(1));
    return new RegExp(`^.+${suffix}$`).test(base);
  }
  return new RegExp(`^${escapeRuntimeFilePattern(pattern)}$`).test(base);
}

// ---------------------------------------------------------------------------
// Filename Matching & Document Schema Detection
// ---------------------------------------------------------------------------

export function matchCatalogSchemaByFilename(
  fileName: string,
): JsonSchemaBinding | undefined {
  const base = (fileName.split(/[\\/]/).pop() ?? '').toLowerCase();
  if (base.length === 0) return undefined;

  for (const entry of runtimeSchemaRegistry.values()) {
    if (entry.fileMatch === undefined) continue;
    if (
      entry.fileMatch.some((matcher) =>
        matchesRuntimeFileMatcher(matcher, base, fileName),
      )
    ) {
      return entry;
    }
  }

  let uri: string | undefined;
  if (base === 'package.json') {
    uri = PACKAGE_JSON_SCHEMA_URI;
  } else if (/^(?:tsconfig|jsconfig)(?:\..+)?\.json$/.test(base)) {
    uri = TSCONFIG_JSON_SCHEMA_URI;
  } else if (
    base === '.eslintrc' ||
    base === '.eslintrc.json' ||
    base === 'eslintrc.json' ||
    base === '.eslintrc.jsonc'
  ) {
    uri = ESLINTRC_JSON_SCHEMA_URI;
  }

  if (uri === undefined) return undefined;
  return findCatalogSchemaByUri(uri);
}

export function detectDocumentSchemaUri(
  reader: DocReader,
): string | undefined {
  const rootId = reader.rootId;
  if (
    rootId === NONE_ID ||
    !reader.exists(rootId) ||
    !isJsonObject(reader, rootId)
  ) {
    return undefined;
  }

  for (const pair of mappingPairsOf(reader, rootId)) {
    if (pair.key !== '$schema') continue;
    if (
      reader.kind(pair.valueId) !== NodeKind.Scalar ||
      reader.subKind(pair.valueId) !== ScalarSubKind.String
    ) {
      return undefined;
    }
    const uri = readJsonString(reader, pair.valueId).trim();
    return uri.length > 0 ? uri : undefined;
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// SWR Schema Registry Cache
// ---------------------------------------------------------------------------

export interface SchemaRegistryCacheOptions {
  readonly fetcher?: (uri: string) => Promise<Record<string, unknown>>;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly builtins?: readonly JsonSchemaBinding[];
  readonly maxEntries?: number;
}

interface CacheEntry {
  readonly schema: Record<string, unknown>;
  readonly fetchedAt: number;
}

interface ParsedSchemaUri {
  readonly baseUri: string;
  readonly fragment: string | undefined;
}

function splitSchemaUri(uri: string): ParsedSchemaUri {
  const hashIndex = uri.indexOf('#');
  if (hashIndex < 0) {
    return { baseUri: uri, fragment: undefined };
  }
  const baseUri = uri.slice(0, hashIndex);
  const fragment = uri.slice(hashIndex + 1);
  return {
    baseUri,
    fragment: fragment.length > 0 ? fragment : undefined,
  };
}

function isPlainSchemaObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveSchemaFragment(
  schema: Record<string, unknown>,
  fragment: string | undefined,
): Record<string, unknown> | undefined {
  if (fragment === undefined) return schema;
  if (!fragment.startsWith('/')) return undefined;

  const segments = fragment.slice(1).split('/');
  let current: unknown = schema;

  for (const rawSegment of segments) {
    if (current === null || typeof current !== 'object') return undefined;

    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      segment = rawSegment;
    }
    segment = segment.replace(/~1/g, '/').replace(/~0/g, '~');

    if (
      segment === '__proto__' ||
      segment === 'constructor' ||
      segment === 'prototype'
    ) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }

  if (!isPlainSchemaObject(current)) return undefined;
  return current;
}

export class SchemaRegistryCache {
  private readonly fetcher:
    | ((uri: string) => Promise<Record<string, unknown>>)
    | undefined;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly useRuntimeCatalog: boolean;
  private readonly builtins = new Map<string, Record<string, unknown>>();
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<
    string,
    Promise<Record<string, unknown> | undefined>
  >();
  private readonly listeners = new Set<
    (uri: string, schema: Record<string, unknown>) => void
  >();

  constructor(options: SchemaRegistryCacheOptions = {}) {
    this.fetcher = options.fetcher;
    this.ttlMs = options.ttlMs ?? 5 * 60 * 1000;
    this.now = options.now ?? Date.now;
    this.useRuntimeCatalog = options.builtins === undefined;
    const configuredMax = options.maxEntries ?? 128;
    this.maxEntries = Number.isFinite(configuredMax)
      ? Math.max(1, Math.floor(configuredMax))
      : 128;

    const builtins = options.builtins ?? BUILTIN_SCHEMA_CATALOG;
    for (const binding of builtins) {
      const { baseUri } = splitSchemaUri(binding.uri);
      this.builtins.set(baseUri, binding.schema);
    }
  }

  getSync(uri: string): Record<string, unknown> | undefined {
    const { baseUri, fragment } = splitSchemaUri(uri);

    const entry = this.cache.get(baseUri);
    if (entry !== undefined) {
      this.touch(baseUri, entry);
      return resolveSchemaFragment(entry.schema, fragment);
    }

    if (this.useRuntimeCatalog) {
      const runtime = runtimeSchemaRegistry.get(baseUri);
      if (runtime !== undefined) {
        return resolveSchemaFragment(runtime.schema, fragment);
      }
    }

    const builtin = this.builtins.get(baseUri);
    if (builtin !== undefined) {
      return resolveSchemaFragment(builtin, fragment);
    }

    return undefined;
  }

  async resolve(uri: string): Promise<Record<string, unknown> | undefined> {
    const { baseUri, fragment } = splitSchemaUri(uri);

    const entry = this.cache.get(baseUri);
    if (entry !== undefined) {
      this.touch(baseUri, entry);
      const age = this.now() - entry.fetchedAt;

      if (age < this.ttlMs) {
        return resolveSchemaFragment(entry.schema, fragment);
      }

      if (this.fetcher !== undefined) {
        // Stale-while-revalidate: return stale data immediately and refresh in
        // the background. Errors are handled inside startFetch.
        void this.startFetch(baseUri);
      }
      return resolveSchemaFragment(entry.schema, fragment);
    }

    if (this.fetcher !== undefined) {
      const fetched = await this.startFetch(baseUri);
      if (fetched !== undefined) {
        return resolveSchemaFragment(fetched, fragment);
      }
    }

    if (this.useRuntimeCatalog) {
      const runtime = runtimeSchemaRegistry.get(baseUri);
      if (runtime !== undefined) {
        return resolveSchemaFragment(runtime.schema, fragment);
      }
    }

    const builtin = this.builtins.get(baseUri);
    if (builtin !== undefined) {
      return resolveSchemaFragment(builtin, fragment);
    }

    return undefined;
  }

  set(uri: string, schema: Record<string, unknown>): void {
    const { baseUri } = splitSchemaUri(uri);
    this.store(baseUri, schema);
    this.notify(baseUri, schema);
  }

  has(uri: string): boolean {
    const { baseUri } = splitSchemaUri(uri);
    return (
      this.cache.has(baseUri) ||
      this.builtins.has(baseUri) ||
      (this.useRuntimeCatalog && runtimeSchemaRegistry.has(baseUri))
    );
  }

  invalidate(uri?: string): void {
    if (uri === undefined) {
      this.cache.clear();
      return;
    }
    const { baseUri } = splitSchemaUri(uri);
    this.cache.delete(baseUri);
  }

  async waitForRevalidation(uri: string): Promise<void> {
    const { baseUri } = splitSchemaUri(uri);
    let lastSeen: Promise<Record<string, unknown> | undefined> | undefined;
    for (;;) {
      const pending = this.inflight.get(baseUri);
      if (pending === undefined || pending === lastSeen) return;
      lastSeen = pending;
      try {
        await pending;
      } catch {
        // Never propagate fetch/revalidation failures.
      }
    }
  }

  onUpdate(
    listener: (uri: string, schema: Record<string, unknown>) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private startFetch(
    baseUri: string,
  ): Promise<Record<string, unknown> | undefined> {
    const existing = this.inflight.get(baseUri);
    if (existing !== undefined) return existing;

    const fetcher = this.fetcher;
    if (fetcher === undefined) {
      return Promise.resolve(undefined);
    }

    let promiseRef: Promise<Record<string, unknown> | undefined> | undefined;
    const promise = (async (): Promise<Record<string, unknown> | undefined> => {
      try {
        const result = await fetcher(baseUri);
        if (!isPlainSchemaObject(result)) {
          return undefined;
        }
        this.store(baseUri, result);
        this.notify(baseUri, result);
        return result;
      } catch {
        return undefined;
      } finally {
        if (promiseRef !== undefined && this.inflight.get(baseUri) === promiseRef) {
          this.inflight.delete(baseUri);
        }
      }
    })();
    promiseRef = promise;
    this.inflight.set(baseUri, promise);

    return promise;
  }

  private store(baseUri: string, schema: Record<string, unknown>): void {
    this.cache.delete(baseUri);
    this.cache.set(baseUri, { schema, fetchedAt: this.now() });

    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next();
      if (oldest.done === true) break;
      this.cache.delete(oldest.value);
    }
  }

  private touch(baseUri: string, entry: CacheEntry): void {
    this.cache.delete(baseUri);
    this.cache.set(baseUri, entry);
  }

  private notify(uri: string, schema: Record<string, unknown>): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(uri, schema);
      } catch {
        // Listener failures must not break cache updates.
      }
    }
  }
}
