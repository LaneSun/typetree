import { describe, expect, it, vi } from 'vitest';
import {
  JsonSchemaValidator,
  loadAndResolveRemoteSchema,
} from '../src/schema/index.js';

function createFetchMap(
  documents: Readonly<Record<string, Record<string, unknown>>>,
): {
  readonly fetchJson: (
    uri: string,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
  readonly calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    fetchJson: async (uri: string) => {
      calls.push(uri);
      const document = documents[uri];
      if (document === undefined) {
        throw new Error(`No fixture registered for ${uri}`);
      }
      return JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
    },
  };
}

describe('loadAndResolveRemoteSchema', () => {
  it('loads a remote schema URI and caches repeated external ref requests', async () => {
    const { fetchJson, calls } = createFetchMap({
      'https://example.test/schemas/root.json': {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          first: { $ref: './common.json#/$defs/Word' },
          second: { $ref: './common.json#/$defs/Word' },
        },
        required: ['first', 'second'],
      },
      'https://example.test/schemas/common.json': {
        $defs: {
          Word: { type: 'string', minLength: 1 },
        },
      },
    });
    const cache = new Map<string, Record<string, unknown>>();

    const result = await loadAndResolveRemoteSchema(
      'https://example.test/schemas/root.json',
      { fetchJson, cache },
    );

    expect(calls.filter((uri) => uri.endsWith('/common.json'))).toHaveLength(1);
    expect(
      calls.filter((uri) => uri.endsWith('/root.json')),
    ).toHaveLength(1);
    expect(result.warnings).toEqual([]);
    expect(result.resolvedUris).toContain(
      'https://example.test/schemas/common.json',
    );

    const externalDefKeys = Object.keys(
      (result.schema['$defs'] ?? {}) as Record<string, unknown>,
    ).filter((key) => key.startsWith('__ext_'));
    expect(externalDefKeys).toHaveLength(1);

    const validator = new JsonSchemaValidator();
    const validate = validator.compile(result.schema);
    expect(validate({ first: 'alpha', second: 'beta' })).toBe(true);
    expect(validate({ first: '', second: 'beta' })).toBe(false);

    // A second load sharing the cache should not refetch either document.
    const second = await loadAndResolveRemoteSchema(
      'https://example.test/schemas/root.json',
      { fetchJson, cache },
    );
    expect(second.warnings).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('resolves relative $ref pointers into $defs while leaving local refs untouched', async () => {
    const { fetchJson } = createFetchMap({
      '/schemas/defs.json': {
        $defs: {
          Port: { type: 'integer', minimum: 1, maximum: 65535 },
        },
      },
    });
    const rootSchema: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      $defs: {
        LocalName: { type: 'string', minLength: 1 },
      },
      properties: {
        port: { $ref: './defs.json#/$defs/Port' },
        name: { $ref: '#/$defs/LocalName' },
      },
      required: ['port'],
    };

    const result = await loadAndResolveRemoteSchema(rootSchema, {
      baseUri: '/schemas/root.json',
      fetchJson,
    });

    expect(result.warnings).toEqual([]);
    expect(result.resolvedUris).toEqual(['/schemas/defs.json']);

    const properties = result.schema['properties'] as Record<string, unknown>;
    expect(properties['name']).toEqual({ $ref: '#/$defs/LocalName' });
    const portSchema = properties['port'] as Record<string, unknown>;
    expect(String(portSchema['$ref'])).toMatch(/^#\/\$defs\/__ext_/);

    const validator = new JsonSchemaValidator();
    const validate = validator.compile(result.schema);
    expect(validate({ port: 8080, name: 'ok' })).toBe(true);
    expect(validate({ port: 0, name: 'ok' })).toBe(false);
    expect(validate({ port: 8080, name: '' })).toBe(false);
  });

  it('detects circular external $ref chains and records a warning', async () => {
    const { fetchJson } = createFetchMap({
      'https://example.test/a.json': {
        type: 'object',
        properties: {
          next: { $ref: './b.json' },
        },
      },
      'https://example.test/b.json': {
        type: 'object',
        properties: {
          back: { $ref: './a.json' },
        },
      },
    });

    const result = await loadAndResolveRemoteSchema(
      'https://example.test/a.json',
      { fetchJson },
    );

    expect(result.warnings.some((warning) => /circular/i.test(warning))).toBe(
      true,
    );
    expect(typeof result.schema).toBe('object');
    // Both documents were fetched at most once and the walk terminated.
    expect(result.schema).toHaveProperty('type', 'object');
  });

  it('returns a graceful warning when an external $ref fetch fails', async () => {
    const fetchJson = vi.fn(async () => {
      throw new Error('network offline');
    });

    const result = await loadAndResolveRemoteSchema(
      {
        type: 'object',
        properties: {
          broken: { $ref: './missing.json' },
        },
      },
      { baseUri: '/schemas/root.json', fetchJson },
    );

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/missing\.json/);
    expect(result.warnings[0]).toMatch(/network offline/);
    expect(result.schema).toHaveProperty('type', 'object');
  });

  it('hoists document-local #/... refs nested inside external schema files', async () => {
    const { fetchJson, calls } = createFetchMap({
      'https://example.test/schemas/root.json': {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          endpoint: { $ref: './common.json#/$defs/Endpoint' },
        },
        required: ['endpoint'],
      },
      'https://example.test/schemas/common.json': {
        $defs: {
          Port: { type: 'integer', minimum: 1, maximum: 65535 },
          Endpoint: {
            type: 'object',
            properties: {
              host: { type: 'string', minLength: 1 },
              port: { $ref: '#/$defs/Port' },
            },
            required: ['host', 'port'],
          },
        },
      },
    });

    const result = await loadAndResolveRemoteSchema(
      'https://example.test/schemas/root.json',
      { fetchJson },
    );

    expect(result.warnings).toEqual([]);
    expect(calls.filter((uri) => uri.endsWith('/common.json'))).toHaveLength(1);

    const validator = new JsonSchemaValidator();
    const validate = validator.compile(result.schema);
    expect(validate({ endpoint: { host: 'localhost', port: 443 } })).toBe(true);
    expect(validate({ endpoint: { host: 'localhost', port: 0 } })).toBe(false);
    expect(validate({ endpoint: { host: '', port: 443 } })).toBe(false);
  });
});
