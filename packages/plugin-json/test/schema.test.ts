import { describe, expect, it, vi } from 'vitest';
import {
  DocStore,
  FLAG_IS_KEY,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type DocReader,
  type NodeId,
  type ScalarSubKind as ScalarSubKindType,
  type SemanticSelection,
  type SerializedSubtree,
  type Step,
} from '@typetree/core';
import {
  encodeJsonStringLiteral,
  materializeJsonValue,
  mappingPairsOf,
  type EvaluatedJsonType,
} from '../src/contracts.js';
import {
  BUILTIN_FORMAT_VALIDATORS,
  BUILTIN_SCHEMA_CATALOG,
  ESLINTRC_JSON_SCHEMA,
  ESLINTRC_JSON_SCHEMA_URI,
  JSON_WIDGET_COLOR,
  JSON_WIDGET_DATETIME,
  JSON_WIDGET_ENUM,
  JSON_WIDGET_MULTILINE,
  JSON_WIDGET_STYLE_CSS,
  JSON_WIDGET_URL,
  JsonSchemaValidator,
  PACKAGE_JSON_SCHEMA,
  PACKAGE_JSON_SCHEMA_URI,
  SERVICES_WORKBENCH_SCHEMA,
  SERVICES_WORKBENCH_SCHEMA_URI,
  SchemaRegistryCache,
  TSCONFIG_JSON_SCHEMA,
  TSCONFIG_JSON_SCHEMA_URI,
  buildDefaultSkeletonFromSchema,
  buildSwitchVariantTransaction,
  createJsonAtomicWidgetSlots,
  createJsonSchemaProvider,
  createSharedWidgetStyleSheet,
  detectDocumentSchemaUri,
  detectJsonSchemaDraft,
  getMissingRequiredKeys,
  inferTableColumnsFromSchema,
  matchCatalogSchemaByFilename,
  resolveJsonPointerInSchema,
  resolveNodeByJsonPointer,
  resolveSchemaAtNode,
  selectWidgetForSchemaType,
  validateBuiltinFormat,
  type JsonWidgetCallbacks,
} from '../src/schema/index.js';

// ---------------------------------------------------------------------------
// Self-contained JSON DocStore builder (core + encodeJsonStringLiteral only)
// ---------------------------------------------------------------------------

const UTF8_ENCODER = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface JsonStoreBuildContext {
  readonly builder: TapeBuilder;
  readonly keys: KeyInternTable;
  readonly parts: string[];
  byteOffset: number;
}

function appendSource(ctx: JsonStoreBuildContext, text: string): void {
  ctx.parts.push(text);
  ctx.byteOffset += UTF8_ENCODER.encode(text).byteLength;
}

function buildJsonScalarNode(
  ctx: JsonStoreBuildContext,
  subKind: ScalarSubKindType,
  raw: string,
): NodeId {
  const start = ctx.byteOffset;
  appendSource(ctx, raw);
  return ctx.builder.addScalar(subKind, start, ctx.byteOffset);
}

function buildJsonNode(ctx: JsonStoreBuildContext, value: unknown): NodeId {
  if (value === null || value === undefined) {
    return buildJsonScalarNode(ctx, ScalarSubKind.Null, 'null');
  }
  if (typeof value === 'boolean') {
    return buildJsonScalarNode(
      ctx,
      value ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
      value ? 'true' : 'false',
    );
  }
  if (typeof value === 'bigint') {
    return buildJsonScalarNode(ctx, ScalarSubKind.BigInt, value.toString());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return buildJsonScalarNode(ctx, ScalarSubKind.Null, 'null');
    }
    const raw = JSON.stringify(value) ?? String(value);
    return buildJsonScalarNode(ctx, ScalarSubKind.Number, raw);
  }
  if (typeof value === 'string') {
    return buildJsonScalarNode(
      ctx,
      ScalarSubKind.String,
      encodeJsonStringLiteral(value),
    );
  }
  if (Array.isArray(value)) {
    const start = ctx.byteOffset;
    const arrayId = ctx.builder.addContainer(
      NodeKind.Sequence,
      start,
      start,
    );
    appendSource(ctx, '[');
    for (let i = 0; i < value.length; i += 1) {
      if (i > 0) appendSource(ctx, ',');
      const childId = buildJsonNode(ctx, value[i]);
      ctx.builder.appendChild(arrayId, childId);
    }
    appendSource(ctx, ']');
    ctx.builder.setSpan(arrayId, start, ctx.byteOffset);
    return arrayId;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const start = ctx.byteOffset;
    const mappingId = ctx.builder.addContainer(
      NodeKind.Mapping,
      start,
      start,
    );
    appendSource(ctx, '{');
    const propKeys = Object.keys(record);
    for (let i = 0; i < propKeys.length; i += 1) {
      const key = propKeys[i];
      if (key === undefined) continue;
      if (i > 0) appendSource(ctx, ',');
      const keyStart = ctx.byteOffset;
      appendSource(ctx, encodeJsonStringLiteral(key));
      const keyEnd = ctx.byteOffset;
      const keyNodeId = ctx.builder.addKey(
        ctx.keys.intern(key),
        keyStart,
        keyEnd,
      );
      ctx.builder.appendChild(mappingId, keyNodeId);
      appendSource(ctx, ':');
      const valueNodeId = buildJsonNode(ctx, record[key]);
      ctx.builder.appendChild(mappingId, valueNodeId);
    }
    appendSource(ctx, '}');
    ctx.builder.setSpan(mappingId, start, ctx.byteOffset);
    return mappingId;
  }
  return buildJsonScalarNode(ctx, ScalarSubKind.Null, 'null');
}

function createJsonDocStore(value: unknown): DocStore {
  const builder = new TapeBuilder(64);
  const keys = new KeyInternTable();
  const ctx: JsonStoreBuildContext = {
    builder,
    keys,
    parts: [],
    byteOffset: 0,
  };
  const rootId = buildJsonNode(ctx, value);
  const finished = builder.finish(rootId);
  const sourceBytes = UTF8_ENCODER.encode(ctx.parts.join(''));
  return DocStore.fromTape(
    finished.tape,
    finished.rootId,
    sourceBytes,
    keys,
  );
}

function findNodeAt(reader: DocReader, pointer: string): NodeId {
  const nodeId = resolveNodeByJsonPointer(reader, pointer);
  if (nodeId === NONE_ID) {
    throw new Error(`Test fixture has no node at pointer ${pointer}`);
  }
  return nodeId;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Expected record for ${label}`);
  }
  return value;
}

function requireResolved(
  reader: DocReader,
  schema: Record<string, unknown>,
  nodeId: NodeId,
): EvaluatedJsonType {
  const evaluated = resolveSchemaAtNode(reader, schema, nodeId);
  if (evaluated === null) {
    throw new Error(`Expected schema to resolve at node ${nodeId}`);
  }
  return evaluated;
}

function setScalar(
  store: DocStore,
  nodeId: NodeId,
  rawValue: string,
  subKind: ScalarSubKindType,
): void {
  const step: Step = {
    type: 'SetScalar',
    nodeId,
    value: rawValue,
    subKind,
  };
  store.dispatch({ steps: [step], label: 'test scalar update' });
}

function serializedSubtreeToValue(sub: SerializedSubtree): unknown {
  if (sub.kind === NodeKind.Scalar) {
    if ((sub.flags & FLAG_IS_KEY) !== 0) return sub.raw ?? '';
    switch (sub.subKind) {
      case ScalarSubKind.Null:
        return null;
      case ScalarSubKind.BoolFalse:
        return false;
      case ScalarSubKind.BoolTrue:
        return true;
      case ScalarSubKind.Number: {
        const raw = sub.raw ?? '0';
        const value = Number(raw);
        return Number.isFinite(value) ? value : raw;
      }
      case ScalarSubKind.BigInt: {
        const raw = sub.raw ?? '0';
        const value = Number(raw);
        return Number.isFinite(value) ? value : raw;
      }
      case ScalarSubKind.String: {
        const raw = sub.raw;
        if (raw === undefined) return '';
        const parsed: unknown = JSON.parse(raw);
        return parsed;
      }
      default:
        return null;
    }
  }
  if (sub.kind === NodeKind.Sequence) {
    return sub.children.map((child) => serializedSubtreeToValue(child));
  }
  if (sub.kind === NodeKind.Mapping) {
    const out: Record<string, unknown> = {};
    for (let i = 0; i + 1 < sub.children.length; i += 2) {
      const keySub = sub.children[i];
      const valueSub = sub.children[i + 1];
      if (keySub === undefined || valueSub === undefined) continue;
      const key = keySub.raw ?? '';
      Object.defineProperty(out, key, {
        value: serializedSubtreeToValue(valueSub),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return null;
}

function skeletonValue(
  schemaNode: Record<string, unknown>,
  rootSchema: Record<string, unknown> = schemaNode,
): unknown {
  const store = createJsonDocStore({});
  const subtree = buildDefaultSkeletonFromSchema(
    store,
    schemaNode,
    rootSchema,
  );
  return serializedSubtreeToValue(subtree);
}

function makeEvaluated(
  pointer: string,
  extra: Partial<Omit<EvaluatedJsonType, 'pointer'>> = {},
): EvaluatedJsonType {
  return { ...extra, pointer, types: extra.types ?? ['string'] };
}

// ---------------------------------------------------------------------------
// Lightweight Mock DOM for widgets.ts (Node environment)
// ---------------------------------------------------------------------------

type MockListener = (event: MockEvent) => void;

class MockEvent {
  readonly type: string;
  readonly bubbles: boolean;
  target: MockElement | null = null;
  currentTarget: MockElement | null = null;
  propagationStopped = false;
  defaultPrevented = false;

  constructor(type: string, options?: { readonly bubbles?: boolean }) {
    this.type = type;
    this.bubbles = options?.bubbles ?? true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.propagationStopped = true;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class MockElement {
  readonly ownerDocument: MockDocument;
  readonly tagName: string;
  className = '';
  readonly style: Record<string, string> = {};
  readonly children: MockElement[] = [];
  parentNode: MockElement | null = null;
  value = '';
  selectedIndex = -1;
  type = '';
  readonly attributes: Record<string, string> = {};
  private _textContent = '';
  private readonly _listeners = new Map<string, Set<MockListener>>();

  constructor(ownerDocument: MockDocument, tagName: string) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName.toUpperCase();
  }

  get textContent(): string {
    return this._textContent;
  }

  set textContent(next: string) {
    this._textContent = next;
    if (this.children.length > 0) {
      for (const child of this.children) child.parentNode = null;
      this.children.length = 0;
    }
  }

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
    if (name === 'type') this.type = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  appendChild(child: MockElement): MockElement {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const index = this.children.indexOf(child);
    if (index < 0) {
      throw new Error('MockElement.removeChild: child not found');
    }
    this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  replaceChildren(...nodes: readonly MockElement[]): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    for (const node of nodes) this.appendChild(node);
  }

  addEventListener(type: string, listener: MockListener): void {
    let listeners = this._listeners.get(type);
    if (listeners === undefined) {
      listeners = new Set();
      this._listeners.set(type, listeners);
    }
    listeners.add(listener);
  }

  removeEventListener(type: string, listener: MockListener): void {
    this._listeners.get(type)?.delete(listener);
  }

  listenerCount(type?: string): number {
    if (type !== undefined) return this._listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const listeners of this._listeners.values()) {
      total += listeners.size;
    }
    return total;
  }

  dispatchEvent(event: MockEvent): boolean {
    event.target = this;
    let current: MockElement | null = this;
    while (current !== null) {
      event.currentTarget = current;
      const listeners = current._listeners.get(event.type);
      if (listeners !== undefined) {
        for (const listener of [...listeners]) {
          listener(event);
          if (event.propagationStopped) break;
        }
      }
      if (event.propagationStopped || !event.bubbles) break;
      current = current.parentNode;
    }
    event.currentTarget = null;
    return !event.defaultPrevented;
  }

  childAt(index: number): MockElement {
    const child = this.children[index];
    if (child === undefined) {
      throw new Error(`MockElement childAt(${index}) missing`);
    }
    return child;
  }
}

class MockDocument {
  createElement(tagName: string): MockElement {
    return new MockElement(this, tagName);
  }
}

type AtomicSlots = ReturnType<typeof createJsonAtomicWidgetSlots>;
type AtomicSlotDescriptor = NonNullable<ReturnType<AtomicSlots['get']>>;
type WidgetElement = Parameters<AtomicSlotDescriptor['mount']>[0];
type JsonProvider = ReturnType<typeof createJsonSchemaProvider>;
type CompletionItem = ReturnType<
  NonNullable<JsonProvider['complete']>
>[number];

function asWidgetElement(el: MockElement): WidgetElement {
  return el as unknown as WidgetElement;
}

function requireSlot(slots: AtomicSlots, key: string): AtomicSlotDescriptor {
  const descriptor = slots.get(key);
  if (descriptor === undefined) {
    throw new Error(`Missing widget slot descriptor ${key}`);
  }
  return descriptor;
}

function completeSelection(
  provider: JsonProvider,
  reader: DocReader,
  selection: SemanticSelection,
): readonly CompletionItem[] {
  return provider.complete?.(reader, selection) ?? [];
}

function dispatchAndVerifyStopped(
  target: MockElement,
  type: string,
  ancestor: MockElement,
): MockEvent {
  let ancestorCalled = false;
  const ancestorListener: MockListener = () => {
    ancestorCalled = true;
  };
  ancestor.addEventListener(type, ancestorListener);
  const event = new MockEvent(type, { bubbles: true });
  target.dispatchEvent(event);
  ancestor.removeEventListener(type, ancestorListener);
  expect(ancestorCalled, `${type} must not bubble to ancestor`).toBe(false);
  expect(event.propagationStopped, `${type} must stop propagation`).toBe(true);
  return event;
}

function assertStopsOnEvents(
  target: MockElement,
  types: readonly string[],
  ancestor: MockElement,
): void {
  for (const type of types) {
    dispatchAndVerifyStopped(target, type, ancestor);
  }
}

interface WidgetHarness {
  readonly callbacks: JsonWidgetCallbacks;
  readonly commits: Array<{ readonly nodeId: NodeId; readonly value: unknown }>;
  readonly openUrls: Array<{ readonly url: string; readonly nodeId: NodeId }>;
  readonly openMultiline: NodeId[];
}

function createWidgetCallbacks(
  evaluatedByNode: ReadonlyMap<NodeId, EvaluatedJsonType>,
): WidgetHarness {
  const commits: Array<{ readonly nodeId: NodeId; readonly value: unknown }> =
    [];
  const openUrls: Array<{ readonly url: string; readonly nodeId: NodeId }> =
    [];
  const openMultiline: NodeId[] = [];
  const callbacks: JsonWidgetCallbacks = {
    onCommitScalar(nodeId, nextValue) {
      commits.push({ nodeId, value: nextValue });
    },
    onOpenUrl(url, nodeId) {
      openUrls.push({ url, nodeId });
    },
    onOpenMultiline(nodeId) {
      openMultiline.push(nodeId);
    },
    getEvaluatedType(_reader, nodeId) {
      return evaluatedByNode.get(nodeId) ?? null;
    },
  };
  return { callbacks, commits, openUrls, openMultiline };
}

interface ProcessLike {
  on?(event: string, listener: (reason: unknown) => void): void;
  off?(event: string, listener: (reason: unknown) => void): void;
  removeListener?(event: string, listener: (reason: unknown) => void): void;
}

function getProcessLike(): ProcessLike | undefined {
  return (globalThis as unknown as { readonly process?: ProcessLike }).process;
}

function removeUnhandledListener(
  proc: ProcessLike | undefined,
  listener: (reason: unknown) => void,
): void {
  if (proc === undefined) return;
  if (typeof proc.off === 'function') {
    proc.off('unhandledRejection', listener);
  } else if (typeof proc.removeListener === 'function') {
    proc.removeListener('unhandledRejection', listener);
  }
}

async function flushTasks(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

// ---------------------------------------------------------------------------
// Shared schema fixtures
// ---------------------------------------------------------------------------

const HTTP_TRANSPORT_VARIANT: Record<string, unknown> = {
  title: 'HTTP transport',
  type: 'object',
  required: ['kind', 'url', 'method'],
  properties: {
    kind: { type: 'string', const: 'http' },
    url: { type: 'string', format: 'uri' },
    method: { type: 'string', enum: ['GET', 'POST'], default: 'GET' },
  },
};

const GRPC_TRANSPORT_VARIANT: Record<string, unknown> = {
  title: 'gRPC transport',
  type: 'object',
  required: ['kind', 'host', 'port'],
  properties: {
    kind: { type: 'string', const: 'grpc' },
    host: { type: 'string', default: 'localhost' },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 443 },
  },
};

const TRANSPORT_ROOT_SCHEMA: Record<string, unknown> = {
  oneOf: [HTTP_TRANSPORT_VARIANT, GRPC_TRANSPORT_VARIANT],
};

const CONDITIONAL_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['kind'],
  properties: {
    kind: { type: 'string', enum: ['a', 'b'] },
  },
  if: {
    required: ['kind'],
    properties: { kind: { const: 'a' } },
  },
  then: {
    required: ['alpha'],
    properties: { alpha: { type: 'string', minLength: 1 } },
  },
  else: {
    required: ['beta'],
    properties: { beta: { type: 'number', minimum: 0 } },
  },
};

// ---------------------------------------------------------------------------
// Suite 1: Validator — drafts, formats, pointers, caching
// ---------------------------------------------------------------------------

describe('JsonSchemaValidator — draft 2020-12, drafts 07/06/04, 2019-09, formats, pointers, and caching', () => {
  it('validates a valid SERVICES_WORKBENCH_SCHEMA document with zero issues', () => {
    const store = createJsonDocStore({
      name: 'Core Workbench',
      version: '1.2.3',
      theme: 'dark',
      accentColor: '#4f9cf9',
      updatedAt: '2024-02-29T12:34:56Z',
      homepage: 'https://example.com/workbench',
      notes: 'line one\nline two',
      services: [
        {
          id: 'svc-1',
          service: 'api',
          status: 'healthy',
          latencyMs: 12,
          tier: 'core',
          endpoint: 'https://api.example.com',
          owner: 'ops@example.com',
          lastCheck: '2024-02-29T12:00:00.000+02:00',
        },
      ],
    });
    expect(detectJsonSchemaDraft(SERVICES_WORKBENCH_SCHEMA)).toBe('2020-12');
    const validator = new JsonSchemaValidator();
    expect(
      validator.validateDocument(store.reader, SERVICES_WORKBENCH_SCHEMA),
    ).toEqual([]);
  });

  it('maps every invalid SERVICES_WORKBENCH_SCHEMA issue to its exact NodeId and Ajv keyword code', () => {
    const store = createJsonDocStore({
      name: 'Core Workbench',
      version: '1.2.3',
      theme: 'neon',
      accentColor: 'not-a-color',
      updatedAt: '2023-02-29T25:00:00Z',
      homepage: 'not a uri',
      services: [
        {
          id: 'svc-1',
          service: 'api',
          status: 'healthy',
          latencyMs: 12,
        },
        {
          id: 'svc-2',
          service: 'db',
          status: 'healthy',
          latencyMs: -5,
          tier: 'core',
        },
      ],
    });
    const reader = store.reader;
    const issues = new JsonSchemaValidator().validateDocument(
      reader,
      SERVICES_WORKBENCH_SCHEMA,
    );
    expect(issues).toHaveLength(6);

    const findIssue = (
      pointer: string,
      code: string,
    ): (typeof issues)[number] => {
      const expectedNodeId = findNodeAt(reader, pointer);
      const matches = issues.filter(
        (issue) => issue.nodeId === expectedNodeId && issue.code === code,
      );
      expect(
        matches,
        `expected one ${code} issue at ${pointer}`,
      ).toHaveLength(1);
      const issue = matches[0];
      if (issue === undefined) {
        throw new Error(`Missing ${code} issue at ${pointer}`);
      }
      expect(issue.severity).toBe('error');
      return issue;
    };

    const themeIssue = findIssue('/theme', 'enum');
    expect(themeIssue.message).toBe(
      'Value must be one of: "dark", "light", "system"',
    );

    const accentIssue = findIssue('/accentColor', 'format');
    expect(accentIssue.message).toBe('Value must match format "color"');

    const updatedIssue = findIssue('/updatedAt', 'format');
    expect(updatedIssue.message).toBe('Value must match format "date-time"');

    const homepageIssue = findIssue('/homepage', 'format');
    expect(homepageIssue.message).toBe('Value must match format "uri"');

    const requiredIssue = findIssue('/services/0', 'required');
    expect(requiredIssue.nodeId).toBe(findNodeAt(reader, '/services/0'));
    expect(reader.kind(requiredIssue.nodeId)).toBe(NodeKind.Mapping);
    expect(requiredIssue.message).toBe(
      'Missing required property "tier"',
    );

    const minimumIssue = findIssue('/services/1/latencyMs', 'minimum');
    expect(minimumIssue.nodeId).toBe(
      findNodeAt(reader, '/services/1/latencyMs'),
    );
    expect(minimumIssue.message).toBe('Value must be >= 0');

    const uniqueKeys = new Set(
      issues.map((issue) => `${issue.nodeId}:${issue.code}`),
    );
    expect(uniqueKeys.size).toBe(6);
  });

  it('validates Draft-07, Draft-06, Draft-04, and 2019-09 schemas cleanly without throwing', () => {
    expect(
      detectJsonSchemaDraft({
        $schema: 'http://json-schema.org/draft-07/schema#',
      }),
    ).toBe('draft-07');
    expect(
      detectJsonSchemaDraft({
        $schema: 'http://json-schema.org/draft/07/schema',
      }),
    ).toBe('draft-07');
    expect(
      detectJsonSchemaDraft({
        $schema: 'http://json-schema.org/draft-06/schema#',
      }),
    ).toBe('draft-07');
    expect(
      detectJsonSchemaDraft({
        $schema: 'http://json-schema.org/draft/06/schema',
      }),
    ).toBe('draft-07');
    expect(
      detectJsonSchemaDraft({
        $schema: 'http://json-schema.org/draft-04/schema#',
      }),
    ).toBe('draft-07');
    expect(
      detectJsonSchemaDraft({
        $schema: 'http://json-schema.org/draft/04/schema',
      }),
    ).toBe('draft-07');
    expect(
      detectJsonSchemaDraft({
        $schema: 'https://json-schema.org/draft/2019-09/schema',
      }),
    ).toBe('2019-09');
    expect(
      detectJsonSchemaDraft({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
      }),
    ).toBe('2020-12');
    expect(detectJsonSchemaDraft({})).toBe('2020-12');

    const validator = new JsonSchemaValidator();

    const draft07Schema: Record<string, unknown> = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      $id: 'https://example.com/test/draft07.json',
      type: 'object',
      required: ['age'],
      properties: {
        age: { type: 'integer', minimum: 0 },
      },
    };
    expect(
      validator.validateDocument(
        createJsonDocStore({ age: 42 }).reader,
        draft07Schema,
      ),
    ).toEqual([]);
    const draft07Issues = validator.validateDocument(
      createJsonDocStore({ age: -1 }).reader,
      draft07Schema,
    );
    expect(draft07Issues).toHaveLength(1);
    expect(draft07Issues[0]?.code).toBe('minimum');
    expect(draft07Issues[0]?.message).toBe('Value must be >= 0');

    const draft06Schema: Record<string, unknown> = {
      $schema: 'http://json-schema.org/draft-06/schema#',
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', minLength: 2 },
      },
    };
    expect(
      validator.validateDocument(
        createJsonDocStore({ name: 'ab' }).reader,
        draft06Schema,
      ),
    ).toEqual([]);
    const draft06Issues = validator.validateDocument(
      createJsonDocStore({ name: 'a' }).reader,
      draft06Schema,
    );
    expect(draft06Issues).toHaveLength(1);
    expect(draft06Issues[0]?.code).toBe('minLength');
    expect(draft06Issues[0]?.message).toBe(
      'String must be at least 2 characters long',
    );

    const draft04Schema: Record<string, unknown> = {
      $schema: 'http://json-schema.org/draft-04/schema#',
      type: 'object',
      required: ['count'],
      properties: {
        count: { type: 'number', minimum: 1 },
      },
    };
    expect(
      validator.validateDocument(
        createJsonDocStore({ count: 1 }).reader,
        draft04Schema,
      ),
    ).toEqual([]);
    const draft04Issues = validator.validateDocument(
      createJsonDocStore({ count: 0 }).reader,
      draft04Schema,
    );
    expect(draft04Issues).toHaveLength(1);
    expect(draft04Issues[0]?.code).toBe('minimum');
    expect(draft04Issues[0]?.message).toBe('Value must be >= 1');

    const draft2019Schema: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      $id: 'https://example.com/test/draft2019.json',
      type: 'object',
      required: ['ok'],
      properties: {
        ok: { type: 'boolean' },
      },
    };
    expect(
      validator.validateDocument(
        createJsonDocStore({ ok: true }).reader,
        draft2019Schema,
      ),
    ).toEqual([]);
    const draft2019Issues = validator.validateDocument(
      createJsonDocStore({ ok: 'yes' }).reader,
      draft2019Schema,
    );
    expect(draft2019Issues).toHaveLength(1);
    expect(draft2019Issues[0]?.code).toBe('type');
    expect(draft2019Issues[0]?.message).toBe('Expected type boolean');
  });

  it('resolves RFC 6901 pointers with escaping, array indices, root, and misses', () => {
    const store = createJsonDocStore({
      'a/b': { 'c~d': 1 },
      'm~n': 2,
      '~1': 3,
      '': 4,
      arr: [{ x: 'y' }, [10, 20]],
    });
    const reader = store.reader;
    const rootId = reader.rootId;

    expect(resolveNodeByJsonPointer(reader, '')).toBe(rootId);
    expect(resolveNodeByJsonPointer(reader, '#')).toBe(rootId);
    expect(resolveNodeByJsonPointer(reader, '/a~1b/c~0d')).toBe(
      findNodeAt(reader, '/a~1b/c~0d'),
    );
    expect(materializeJsonValue(reader, resolveNodeByJsonPointer(reader, '/a~1b/c~0d'))).toBe(1);
    expect(materializeJsonValue(reader, resolveNodeByJsonPointer(reader, '/m~0n'))).toBe(2);
    expect(materializeJsonValue(reader, resolveNodeByJsonPointer(reader, '/~01'))).toBe(3);
    expect(materializeJsonValue(reader, resolveNodeByJsonPointer(reader, '/'))).toBe(4);
    expect(materializeJsonValue(reader, resolveNodeByJsonPointer(reader, '/arr/0/x'))).toBe('y');
    expect(materializeJsonValue(reader, resolveNodeByJsonPointer(reader, '#/arr/1/1'))).toBe(20);

    expect(resolveNodeByJsonPointer(reader, '/nope')).toBe(NONE_ID);
    expect(resolveNodeByJsonPointer(reader, '/arr/2')).toBe(NONE_ID);
    expect(resolveNodeByJsonPointer(reader, '/arr/-')).toBe(NONE_ID);
    expect(resolveNodeByJsonPointer(reader, '/arr/01')).toBe(NONE_ID);
    expect(resolveNodeByJsonPointer(reader, '/m~0n/deeper')).toBe(NONE_ID);
    expect(resolveNodeByJsonPointer(reader, 'no-leading-slash')).toBe(NONE_ID);

    const arrayRoot = findNodeAt(reader, '/arr');
    expect(
      materializeJsonValue(
        reader,
        resolveNodeByJsonPointer(reader, '/0/x', arrayRoot),
      ),
    ).toBe('y');
    expect(resolveNodeByJsonPointer(reader, '/', NONE_ID)).toBe(NONE_ID);
  });

  it('maps additionalProperties: false to the offending extra property NodeId', () => {
    const schema: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
      additionalProperties: false,
    };
    const store = createJsonDocStore({
      name: 'ok',
      extra: 5,
      another: true,
    });
    const reader = store.reader;
    const issues = new JsonSchemaValidator().validateDocument(reader, schema);
    expect(issues).toHaveLength(2);

    const extraNode = findNodeAt(reader, '/extra');
    const anotherNode = findNodeAt(reader, '/another');
    const extraIssue = issues.find((issue) => issue.nodeId === extraNode);
    const anotherIssue = issues.find((issue) => issue.nodeId === anotherNode);
    expect(extraIssue).toBeDefined();
    expect(anotherIssue).toBeDefined();
    expect(extraIssue?.code).toBe('additionalProperties');
    expect(anotherIssue?.code).toBe('additionalProperties');
    expect(extraIssue?.message).toBe(
      'Additional property "extra" is not allowed',
    );
    expect(anotherIssue?.message).toBe(
      'Additional property "another" is not allowed',
    );
    expect(extraIssue?.nodeId).not.toBe(
      mappingPairsOf(reader, reader.rootId)[1]?.keyId,
    );
  });

  it('validates all 9 built-in formats for valid and invalid inputs', () => {
    expect(Object.keys(BUILTIN_FORMAT_VALIDATORS).sort()).toEqual([
      'color',
      'date',
      'date-time',
      'email',
      'hex-color',
      'ipv4',
      'uri',
      'url',
      'uuid',
    ]);

    const formatCases: ReadonlyArray<{
      readonly format: string;
      readonly valid: readonly string[];
      readonly invalid: readonly string[];
    }> = [
      {
        format: 'color',
        valid: [
          '#fff',
          '#aabbcc',
          '#aabbccdd',
          'rgb(255, 0, 0)',
          'oklch(0.7 0.1 120)',
        ],
        invalid: ['red', '#12', 'rgb()', 'hsl(abc)'],
      },
      {
        format: 'hex-color',
        valid: ['#abc', '#abcd', '#aabbcc', '#aabbccdd'],
        invalid: ['rgb(1,2,3)', '#ggg', 'abc', '#12345'],
      },
      {
        format: 'date',
        valid: ['2024-02-29', '2024-01-31', '2000-02-29', '2023-12-31'],
        invalid: [
          '2023-02-29',
          '1900-02-29',
          '2024-13-01',
          '2024-04-31',
          '24-01-01',
          '2024-1-1',
          '2024-02-30',
        ],
      },
      {
        format: 'date-time',
        valid: [
          '2024-02-29T23:59:59Z',
          '2024-02-29T12:34:56.123+05:30',
          '2024-02-29 12:34:56-08:00',
          '2024-02-29t01:02:03z',
        ],
        invalid: [
          '2023-02-29T12:00:00Z',
          '2024-01-01T24:00:00Z',
          '2024-01-01T12:60:00Z',
          '2024-01-01T12:00:61Z',
          '2024-01-01T12:00:00+24:00',
          '2024-01-01T12:00:00',
        ],
      },
      {
        format: 'email',
        valid: [
          'user@example.com',
          'first.last+tag@sub.domain.co',
          'a@b.co',
        ],
        invalid: [
          'plainaddress',
          'user@@example.com',
          'user@example',
          '@example.com',
          'user@.example.com',
          'user@example..com',
          'user name@example.com',
          'user@-example.com',
          '.user@example.com',
          'user.@example.com',
        ],
      },
      {
        format: 'uri',
        valid: [
          'https://example.com/path?x=1#f',
          'mailto:user@example.com',
          'urn:isbn:0451450523',
          'custom+scheme://host/path',
        ],
        invalid: ['not a uri', '//example.com', '', 'ht tp://example.com'],
      },
      {
        format: 'url',
        valid: [
          'https://example.com',
          'http://localhost:8080/a',
          'ftp://files.example.com/file',
          'ws://socket.example.com',
          'wss://secure.example.com',
          'file:///tmp/a.txt',
          'mailto:user@example.com',
        ],
        invalid: [
          'custom://example.com',
          'javascript:alert(1)',
          'http://',
          'https://example.com/a b',
          'not-a-url',
          'ftp://',
        ],
      },
      {
        format: 'uuid',
        valid: [
          '123e4567-e89b-12d3-a456-426614174000',
          'ABCDEF01-2345-6789-ABCD-EF0123456789',
        ],
        invalid: [
          '123e4567-e89b-12d3-a456',
          'not-a-uuid',
          '123e4567e89b12d3a456426614174000',
          '123e4567-e89b-12d3-a456-42661417400g',
        ],
      },
      {
        format: 'ipv4',
        valid: [
          '127.0.0.1',
          '0.0.0.0',
          '255.255.255.255',
          '192.168.1.10',
        ],
        invalid: [
          '256.1.1.1',
          '1.2.3',
          '1.2.3.4.5',
          '01.2.3.4',
          '1.2.3.-1',
          'a.b.c.d',
          '',
        ],
      },
    ];

    for (const { format, valid, invalid } of formatCases) {
      for (const value of valid) {
        expect(
          validateBuiltinFormat(format, value),
          `${format} should accept ${JSON.stringify(value)}`,
        ).toBe(true);
      }
      for (const value of invalid) {
        expect(
          validateBuiltinFormat(format, value),
          `${format} should reject ${JSON.stringify(value)}`,
        ).toBe(false);
      }
    }
    expect(validateBuiltinFormat('custom-unknown', 'anything')).toBe(true);

    const allFormatsSchema: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        color: { type: 'string', format: 'color' },
        hexColor: { type: 'string', format: 'hex-color' },
        dateTime: { type: 'string', format: 'date-time' },
        date: { type: 'string', format: 'date' },
        email: { type: 'string', format: 'email' },
        uri: { type: 'string', format: 'uri' },
        url: { type: 'string', format: 'url' },
        uuid: { type: 'string', format: 'uuid' },
        ipv4: { type: 'string', format: 'ipv4' },
      },
    };
    const validStore = createJsonDocStore({
      color: '#123456',
      hexColor: '#abcdef',
      dateTime: '2024-02-29T12:00:00Z',
      date: '2024-02-29',
      email: 'user@example.com',
      uri: 'https://example.com',
      url: 'https://example.com',
      uuid: '123e4567-e89b-12d3-a456-426614174000',
      ipv4: '127.0.0.1',
    });
    expect(
      new JsonSchemaValidator().validateDocument(
        validStore.reader,
        allFormatsSchema,
      ),
    ).toEqual([]);

    const invalidStore = createJsonDocStore({
      color: 'red',
      hexColor: 'rgb(1,2,3)',
      dateTime: '2023-02-29T00:00:00Z',
      date: '2023-02-29',
      email: 'bad',
      uri: 'not uri',
      url: 'javascript:alert(1)',
      uuid: 'nope',
      ipv4: '999.1.1.1',
    });
    const invalidIssues = new JsonSchemaValidator().validateDocument(
      invalidStore.reader,
      allFormatsSchema,
    );
    expect(invalidIssues).toHaveLength(9);
    const formatByKey: Readonly<Record<string, string>> = {
      color: 'color',
      hexColor: 'hex-color',
      dateTime: 'date-time',
      date: 'date',
      email: 'email',
      uri: 'uri',
      url: 'url',
      uuid: 'uuid',
      ipv4: 'ipv4',
    };
    for (const [key, formatName] of Object.entries(formatByKey)) {
      const nodeId = findNodeAt(invalidStore.reader, `/${key}`);
      const matching = invalidIssues.filter(
        (issue) => issue.nodeId === nodeId && issue.code === 'format',
      );
      expect(matching, `expected format issue for ${key}`).toHaveLength(1);
      expect(matching[0]?.message).toBe(
        `Value must match format "${formatName}"`,
      );
    }
  });

  it('caches compiled validators by identity and structural hash, clears cache, and recompiles modified schema with the same $id', () => {
    const schema: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'https://example.com/cache-test.json',
      type: 'object',
      required: ['a'],
      properties: {
        a: { type: 'string' },
      },
    };
    const clonedUnknown: unknown = JSON.parse(JSON.stringify(schema));
    const clonedSchema = requireRecord(clonedUnknown, 'cloned schema');

    const validator = new JsonSchemaValidator({ maxCacheEntries: 8 });
    const first = validator.compile(schema);
    const identityHit = validator.compile(schema);
    expect(identityHit).toBe(first);
    const structuralHit = validator.compile(clonedSchema);
    expect(structuralHit).toBe(first);
    expect(first({ a: 'x' })).toBe(true);
    expect(first({})).toBe(false);

    validator.clearCache();
    const recompiled = validator.compile(clonedSchema);
    expect(typeof recompiled).toBe('function');
    expect(recompiled).not.toBe(first);
    expect(recompiled({ a: 'y' })).toBe(true);
    expect(recompiled({})).toBe(false);

    const modified: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'https://example.com/cache-test.json',
      type: 'object',
      required: ['b'],
      properties: {
        b: { type: 'number', minimum: 1 },
      },
    };
    const modifiedValidate = validator.compile(modified);
    expect(validator.compile(modified)).toBe(modifiedValidate);
    expect(modifiedValidate({ a: 'x' })).toBe(false);
    expect(modifiedValidate({ b: 2 })).toBe(true);
    expect(modifiedValidate({ b: 0 })).toBe(false);
  });

  it('returns a schema-compile-error warning for an unresolvable external $ref', () => {
    const schema: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        user: { $ref: 'https://example.invalid/defs/user.schema.json' },
      },
    };
    const store = createJsonDocStore({ user: { name: 'x' } });
    const issues = new JsonSchemaValidator().validateDocument(
      store.reader,
      schema,
    );
    expect(issues).toHaveLength(1);
    const issue = issues[0];
    expect(issue).toBeDefined();
    expect(issue?.nodeId).toBe(store.reader.rootId);
    expect(issue?.severity).toBe('warning');
    expect(issue?.code).toBe('schema-compile-error');
    expect(issue?.message).toContain('Failed to compile JSON Schema:');
    expect(issue?.message).toContain(
      'https://example.invalid/defs/user.schema.json',
    );
  });
});

// ---------------------------------------------------------------------------
// Suite 2: Path resolver, composition, skeletons, switch variant, undo
// ---------------------------------------------------------------------------

describe('Path resolver — lazy <1ms resolution, $ref/allOf/if/oneOf, skeletons, switch variant, undo', () => {
  it('resolves JSON pointers inside schemas with escaping, array indexes, and forbidden-key rejection', () => {
    const fooSchema: Record<string, unknown> = { type: 'string' };
    const barSchema: Record<string, unknown> = { type: 'number' };
    const spaceSchema: Record<string, unknown> = { const: 'space' };
    const slashSchema: Record<string, unknown> = { const: 'slash' };
    const tildeSchema: Record<string, unknown> = { const: 'tilde' };
    const branch0: Record<string, unknown> = { type: 'object' };
    const branch1: Record<string, unknown> = { minProperties: 1 };
    const schema: Record<string, unknown> = {
      $defs: {
        Foo: fooSchema,
        'key with space': spaceSchema,
        'a/b': slashSchema,
        'm~n': tildeSchema,
      },
      definitions: {
        Bar: barSchema,
      },
      allOf: [branch0, branch1],
      properties: {
        typed: { type: 'string' },
      },
      type: 'object',
    };

    expect(resolveJsonPointerInSchema(schema, '')).toBe(schema);
    expect(resolveJsonPointerInSchema(schema, '#')).toBe(schema);
    expect(resolveJsonPointerInSchema(schema, '#/$defs/Foo')).toBe(fooSchema);
    expect(resolveJsonPointerInSchema(schema, '#/definitions/Bar')).toBe(
      barSchema,
    );
    expect(
      resolveJsonPointerInSchema(schema, '#/$defs/key%20with%20space'),
    ).toBe(spaceSchema);
    expect(resolveJsonPointerInSchema(schema, '#/$defs/a~1b')).toBe(
      slashSchema,
    );
    expect(resolveJsonPointerInSchema(schema, '#/$defs/a%2Fb')).toBe(
      slashSchema,
    );
    expect(resolveJsonPointerInSchema(schema, '#/$defs/m~0n')).toBe(
      tildeSchema,
    );
    expect(resolveJsonPointerInSchema(schema, '#/allOf/0')).toBe(branch0);
    expect(resolveJsonPointerInSchema(schema, '#/allOf/1')).toBe(branch1);

    expect(resolveJsonPointerInSchema(schema, '#/allOf/2')).toBeUndefined();
    expect(resolveJsonPointerInSchema(schema, '#/allOf/01')).toBeUndefined();
    expect(resolveJsonPointerInSchema(schema, '#/allOf/-')).toBeUndefined();
    expect(resolveJsonPointerInSchema(schema, '#/type')).toBeUndefined();
    expect(resolveJsonPointerInSchema(schema, '#/__proto__')).toBeUndefined();
    expect(resolveJsonPointerInSchema(schema, '#/constructor')).toBeUndefined();
    expect(resolveJsonPointerInSchema(schema, '#/prototype')).toBeUndefined();
    expect(
      resolveJsonPointerInSchema(schema, '#/$defs/constructor'),
    ).toBeUndefined();
    expect(
      resolveJsonPointerInSchema(schema, '#/$defs/__proto__'),
    ).toBeUndefined();
    expect(
      resolveJsonPointerInSchema(
        schema,
        'https://example.com/other.json#/properties/typed',
      ),
    ).toBeUndefined();
    expect(resolveJsonPointerInSchema(schema, 'other')).toBeUndefined();
  });

  it('guards cyclic $ref chains without hanging', () => {
    const cyclicSchema: Record<string, unknown> = {
      $defs: {
        A: { $ref: '#/$defs/B' },
        B: { $ref: '#/$defs/A' },
      },
      $ref: '#/$defs/A',
    };
    const store = createJsonDocStore({ value: 1 });
    const evaluated = requireResolved(
      store.reader,
      cyclicSchema,
      store.reader.rootId,
    );
    expect(evaluated.pointer).toBe('');
    expect(evaluated.types).toEqual([]);

    const selfCycle: Record<string, unknown> = {
      $defs: {
        Loop: { $ref: '#/$defs/Loop' },
      },
      $ref: '#/$defs/Loop',
    };
    const second = requireResolved(
      store.reader,
      selfCycle,
      store.reader.rootId,
    );
    expect(second.pointer).toBe('');
    expect(second.types).toEqual([]);
  });

  it('resolves a nested leaf in <1ms average on a schema with 1,500 $defs and 500 sibling properties', () => {
    const defs: Record<string, unknown> = {};
    for (let i = 0; i < 1500; i += 1) {
      defs[`Def${i}`] = {
        type: 'object',
        properties: {
          value: { type: 'string', minLength: 1 },
          nested: {
            type: 'object',
            properties: {
              leaf: { type: 'number', minimum: 0, maximum: 100 },
            },
          },
        },
      };
    }
    const properties: Record<string, unknown> = {};
    for (let i = 0; i < 500; i += 1) {
      properties[`prop${i}`] = {
        type: 'string',
        description: `sibling ${i}`,
      };
    }
    properties['target'] = { $ref: '#/$defs/Def1499' };
    const hugeSchema: Record<string, unknown> = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'https://example.com/huge-lazy.json',
      type: 'object',
      properties,
      $defs: defs,
    };
    const store = createJsonDocStore({
      prop0: 'x',
      target: { value: 'hello', nested: { leaf: 42 } },
    });
    const leafId = findNodeAt(store.reader, '/target/nested/leaf');

    const warm = requireResolved(store.reader, hugeSchema, leafId);
    expect(warm.pointer).toBe('/target/nested/leaf');
    expect(warm.types).toEqual(['number']);
    expect(warm.minimum).toBe(0);
    expect(warm.maximum).toBe(100);

    let last: EvaluatedJsonType | null = null;
    const started = performance.now();
    for (let i = 0; i < 50; i += 1) {
      last = resolveSchemaAtNode(store.reader, hugeSchema, leafId);
    }
    const averageMs = (performance.now() - started) / 50;
    expect(averageMs, `average lookup took ${averageMs.toFixed(3)}ms`).toBeLessThan(
      1,
    );
    expect(last?.pointer).toBe('/target/nested/leaf');
    expect(last?.types).toEqual(['number']);
    expect(last?.minimum).toBe(0);
    expect(last?.maximum).toBe(100);
  });

  it('shallow-merges allOf required keys, properties, bounds, and x-typetree hints', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        score: {
          allOf: [
            { type: 'number', minimum: 1, maximum: 100 },
            { minimum: 5, maximum: 50 },
            { minimum: 3, maximum: 75 },
          ],
        },
      },
      allOf: [
        {
          required: ['a'],
          properties: {
            a: { type: 'string' },
            b: { type: 'number' },
          },
          'x-typetree': { view: 'table' },
        },
        {
          required: ['b', 'a'],
          properties: {
            b: { maximum: 10 },
            c: { type: 'boolean' },
          },
          'x-typetree': { widget: 'enum', columns: ['a', 'b'] },
        },
        {
          'x-typetree': { view: 'matrix' },
        },
      ],
    };
    const store = createJsonDocStore({
      a: 'hello',
      b: 5,
      c: true,
      score: 20,
    });
    const reader = store.reader;

    const root = requireResolved(reader, schema, reader.rootId);
    expect(root.types).toEqual(['object']);
    expect(root.requiredKeys).toEqual(['a', 'b']);
    expect(Object.keys(root.properties ?? {}).sort()).toEqual([
      'a',
      'b',
      'c',
      'score',
    ]);
    expect(root.uiHint).toEqual({
      view: 'matrix',
      widget: 'enum',
      columns: ['a', 'b'],
    });

    const aEval = requireResolved(reader, schema, findNodeAt(reader, '/a'));
    expect(aEval.types).toEqual(['string']);

    const bEval = requireResolved(reader, schema, findNodeAt(reader, '/b'));
    expect(bEval.types).toEqual(['number']);
    expect(bEval.maximum).toBe(10);

    const cEval = requireResolved(reader, schema, findNodeAt(reader, '/c'));
    expect(cEval.types).toEqual(['boolean']);

    const scoreEval = requireResolved(
      reader,
      schema,
      findNodeAt(reader, '/score'),
    );
    expect(scoreEval.types).toEqual(['number']);
    expect(scoreEval.minimum).toBe(5);
    expect(scoreEval.maximum).toBe(50);
  });

  it('resolves if/then/else conditional properties from live node values', () => {
    const thenStore = createJsonDocStore({ kind: 'a', alpha: 'hello' });
    const thenRoot = requireResolved(
      thenStore.reader,
      CONDITIONAL_SCHEMA,
      thenStore.reader.rootId,
    );
    expect(thenRoot.requiredKeys).toEqual(['kind', 'alpha']);
    expect(Object.keys(thenRoot.properties ?? {})).toEqual(['kind', 'alpha']);
    expect(thenRoot.properties?.['beta']).toBeUndefined();
    expect(
      getMissingRequiredKeys(
        thenStore.reader,
        CONDITIONAL_SCHEMA,
        thenStore.reader.rootId,
      ),
    ).toEqual([]);

    const alphaEval = requireResolved(
      thenStore.reader,
      CONDITIONAL_SCHEMA,
      findNodeAt(thenStore.reader, '/alpha'),
    );
    expect(alphaEval.pointer).toBe('/alpha');
    expect(alphaEval.types).toEqual(['string']);

    const missingAlpha = createJsonDocStore({ kind: 'a' });
    expect(
      getMissingRequiredKeys(
        missingAlpha.reader,
        CONDITIONAL_SCHEMA,
        missingAlpha.reader.rootId,
      ),
    ).toEqual(['alpha']);

    const elseStore = createJsonDocStore({ kind: 'b', beta: 5 });
    const elseRoot = requireResolved(
      elseStore.reader,
      CONDITIONAL_SCHEMA,
      elseStore.reader.rootId,
    );
    expect(elseRoot.requiredKeys).toEqual(['kind', 'beta']);
    expect(Object.keys(elseRoot.properties ?? {})).toEqual(['kind', 'beta']);
    expect(elseRoot.properties?.['alpha']).toBeUndefined();

    const betaEval = requireResolved(
      elseStore.reader,
      CONDITIONAL_SCHEMA,
      findNodeAt(elseStore.reader, '/beta'),
    );
    expect(betaEval.pointer).toBe('/beta');
    expect(betaEval.types).toEqual(['number']);
    expect(betaEval.minimum).toBe(0);

    const missingBeta = createJsonDocStore({ kind: 'b' });
    expect(
      getMissingRequiredKeys(
        missingBeta.reader,
        CONDITIONAL_SCHEMA,
        missingBeta.reader.rootId,
      ),
    ).toEqual(['beta']);

    const missingKind = createJsonDocStore({});
    expect(
      getMissingRequiredKeys(
        missingKind.reader,
        CONDITIONAL_SCHEMA,
        missingKind.reader.rootId,
      ),
    ).toEqual(['kind', 'beta']);
  });

  it('selects oneOf and anyOf variants while preserving all branches on EvaluatedJsonType', () => {
    const transportSchema: Record<string, unknown> = {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['http', 'grpc'] },
      },
      oneOf: [HTTP_TRANSPORT_VARIANT, GRPC_TRANSPORT_VARIANT],
    };

    const httpStore = createJsonDocStore({
      kind: 'http',
      url: 'https://api.example.com',
      method: 'POST',
    });
    const httpRoot = requireResolved(
      httpStore.reader,
      transportSchema,
      httpStore.reader.rootId,
    );
    expect(httpRoot.types).toEqual(['object']);
    expect(httpRoot.title).toBe('HTTP transport');
    expect(httpRoot.requiredKeys).toEqual(['kind', 'url', 'method']);
    expect(Object.keys(httpRoot.properties ?? {}).sort()).toEqual([
      'kind',
      'method',
      'url',
    ]);
    expect(httpRoot.properties?.['host']).toBeUndefined();
    expect(httpRoot.properties?.['port']).toBeUndefined();
    expect(httpRoot.oneOf).toHaveLength(2);
    expect(httpRoot.oneOf?.[0]?.['title']).toBe('HTTP transport');
    expect(httpRoot.oneOf?.[1]?.['title']).toBe('gRPC transport');
    expect(
      Object.keys(
        requireRecord(
          requireRecord(httpRoot.oneOf?.[0], 'http branch')['properties'],
          'http branch properties',
        ),
      ).sort(),
    ).toEqual(['kind', 'method', 'url']);

    const httpUrl = requireResolved(
      httpStore.reader,
      transportSchema,
      findNodeAt(httpStore.reader, '/url'),
    );
    expect(httpUrl.types).toEqual(['string']);
    expect(httpUrl.format).toBe('uri');
    expect(httpUrl.pointer).toBe('/url');

    const httpMethod = requireResolved(
      httpStore.reader,
      transportSchema,
      findNodeAt(httpStore.reader, '/method'),
    );
    expect(httpMethod.types).toEqual(['string']);
    expect(httpMethod.enumValues).toEqual(['GET', 'POST']);

    const grpcStore = createJsonDocStore({
      kind: 'grpc',
      host: 'api.internal',
      port: 443,
    });
    const grpcRoot = requireResolved(
      grpcStore.reader,
      transportSchema,
      grpcStore.reader.rootId,
    );
    expect(grpcRoot.title).toBe('gRPC transport');
    expect(grpcRoot.requiredKeys).toEqual(['kind', 'host', 'port']);
    expect(Object.keys(grpcRoot.properties ?? {}).sort()).toEqual([
      'host',
      'kind',
      'port',
    ]);
    expect(grpcRoot.properties?.['url']).toBeUndefined();
    expect(grpcRoot.properties?.['method']).toBeUndefined();
    expect(grpcRoot.oneOf).toHaveLength(2);

    const grpcPort = requireResolved(
      grpcStore.reader,
      transportSchema,
      findNodeAt(grpcStore.reader, '/port'),
    );
    expect(grpcPort.types).toEqual(['integer']);
    expect(grpcPort.minimum).toBe(1);
    expect(grpcPort.maximum).toBe(65535);
    expect(grpcPort.pointer).toBe('/port');

    const grpcHost = requireResolved(
      grpcStore.reader,
      transportSchema,
      findNodeAt(grpcStore.reader, '/host'),
    );
    expect(grpcHost.types).toEqual(['string']);

    const anyOfSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        value: {
          anyOf: [
            { type: 'string', minLength: 1 },
            { type: 'number', minimum: 0 },
          ],
        },
      },
    };
    const stringStore = createJsonDocStore({ value: 'hello' });
    const stringEval = requireResolved(
      stringStore.reader,
      anyOfSchema,
      findNodeAt(stringStore.reader, '/value'),
    );
    expect(stringEval.pointer).toBe('/value');
    expect(stringEval.types).toEqual(['string']);
    expect(stringEval.anyOf).toHaveLength(2);
    expect(stringEval.oneOf).toBeUndefined();

    const numberStore = createJsonDocStore({ value: 42 });
    const numberEval = requireResolved(
      numberStore.reader,
      anyOfSchema,
      findNodeAt(numberStore.reader, '/value'),
    );
    expect(numberEval.types).toEqual(['number']);
    expect(numberEval.anyOf).toHaveLength(2);
    expect(numberEval.oneOf).toBeUndefined();
  });

  it('switches child and root variants atomically in one transaction, supports undo/redo, and rejects FLAG_IS_KEY nodes', () => {
    const childStore = createJsonDocStore({
      transport: {
        kind: 'http',
        url: 'https://api.example.com',
        method: 'POST',
      },
    });
    const childReader = childStore.reader;
    const transportNodeId = findNodeAt(childReader, '/transport');
    const originalHttpValue = materializeJsonValue(childReader, transportNodeId);
    expect(originalHttpValue).toEqual({
      kind: 'http',
      url: 'https://api.example.com',
      method: 'POST',
    });

    const childTx = buildSwitchVariantTransaction(
      childStore,
      transportNodeId,
      GRPC_TRANSPORT_VARIANT,
      TRANSPORT_ROOT_SCHEMA,
    );
    expect(childTx).not.toBeNull();
    if (childTx === null) throw new Error('Expected child switch transaction');
    expect(childTx.steps).toHaveLength(1);
    const childStep = childTx.steps[0];
    expect(childStep?.type).toBe('SpliceChildren');
    if (childStep?.type === 'SpliceChildren') {
      expect(childStep.parentId).toBe(childReader.rootId);
      expect(childStep.index).toBe(1);
      expect(childStep.deleteCount).toBe(1);
      expect(childStep.insert).toHaveLength(1);
    }
    expect(childTx.label).toBe('Switch variant to gRPC transport');
    expect(childTx.origin).toBe('schema.switchVariant');
    expect(childTx.addToHistory).toBe(true);

    const revBefore = childStore.rev;
    childStore.dispatch(childTx);
    expect(childStore.rev).toBe(revBefore + 1);
    expect(
      materializeJsonValue(childReader, childReader.rootId),
    ).toEqual({
      transport: { kind: 'grpc', host: 'localhost', port: 443 },
    });
    expect(childReader.exists(transportNodeId)).toBe(false);

    expect(childStore.history.undo()).toBe(true);
    expect(
      materializeJsonValue(childReader, childReader.rootId),
    ).toEqual({
      transport: {
        kind: 'http',
        url: 'https://api.example.com',
        method: 'POST',
      },
    });
    expect(childReader.exists(transportNodeId)).toBe(true);
    expect(materializeJsonValue(childReader, transportNodeId)).toEqual(
      originalHttpValue,
    );

    expect(childStore.history.redo()).toBe(true);
    expect(
      materializeJsonValue(childReader, childReader.rootId),
    ).toEqual({
      transport: { kind: 'grpc', host: 'localhost', port: 443 },
    });
    expect(childReader.exists(transportNodeId)).toBe(false);

    const keyPair = mappingPairsOf(childReader, childReader.rootId).find(
      (pair) => pair.key === 'transport',
    );
    if (keyPair === undefined) throw new Error('Missing transport key');
    expect(
      buildSwitchVariantTransaction(
        childStore,
        keyPair.keyId,
        GRPC_TRANSPORT_VARIANT,
        TRANSPORT_ROOT_SCHEMA,
      ),
    ).toBeNull();
    expect(
      buildSwitchVariantTransaction(
        childStore,
        NONE_ID,
        GRPC_TRANSPORT_VARIANT,
        TRANSPORT_ROOT_SCHEMA,
      ),
    ).toBeNull();

    const rootStore = createJsonDocStore({
      kind: 'http',
      url: 'https://api.example.com',
      method: 'POST',
    });
    const rootReader = rootStore.reader;
    const rootId = rootReader.rootId;
    const oldRootChildCount = rootReader.childCount(rootId);
    const rootTx = buildSwitchVariantTransaction(
      rootStore,
      rootId,
      GRPC_TRANSPORT_VARIANT,
      TRANSPORT_ROOT_SCHEMA,
    );
    expect(rootTx).not.toBeNull();
    if (rootTx === null) throw new Error('Expected root switch transaction');
    expect(rootTx.steps).toHaveLength(1);
    const rootStep = rootTx.steps[0];
    expect(rootStep?.type).toBe('SpliceChildren');
    if (rootStep?.type === 'SpliceChildren') {
      expect(rootStep.parentId).toBe(rootId);
      expect(rootStep.index).toBe(0);
      expect(rootStep.deleteCount).toBe(oldRootChildCount);
      expect(rootStep.insert).toHaveLength(6);
    }
    rootStore.dispatch(rootTx);
    expect(rootReader.rootId).toBe(rootId);
    expect(materializeJsonValue(rootReader, rootReader.rootId)).toEqual({
      kind: 'grpc',
      host: 'localhost',
      port: 443,
    });
    expect(rootStore.history.undo()).toBe(true);
    expect(materializeJsonValue(rootReader, rootReader.rootId)).toEqual({
      kind: 'http',
      url: 'https://api.example.com',
      method: 'POST',
    });
    expect(rootStore.history.redo()).toBe(true);
    expect(materializeJsonValue(rootReader, rootReader.rootId)).toEqual({
      kind: 'grpc',
      host: 'localhost',
      port: 443,
    });
  });

  it('getMissingRequiredKeys reports missing required keys for plain and conditional mappings', () => {
    const requiredSchema: Record<string, unknown> = {
      type: 'object',
      required: ['a', 'b', 'c'],
      properties: {
        a: { type: 'number' },
        b: { type: 'string' },
        c: { type: 'boolean' },
      },
    };
    const partial = createJsonDocStore({ a: 1 });
    expect(
      getMissingRequiredKeys(
        partial.reader,
        requiredSchema,
        partial.reader.rootId,
      ),
    ).toEqual(['b', 'c']);

    const full = createJsonDocStore({ a: 1, b: 'x', c: true });
    expect(
      getMissingRequiredKeys(full.reader, requiredSchema, full.reader.rootId),
    ).toEqual([]);

    const scalar = createJsonDocStore(5);
    expect(
      getMissingRequiredKeys(scalar.reader, requiredSchema, scalar.reader.rootId),
    ).toEqual([]);
    expect(
      getMissingRequiredKeys(partial.reader, requiredSchema, NONE_ID),
    ).toEqual([]);

    const conditionalThen = createJsonDocStore({ kind: 'a' });
    expect(
      getMissingRequiredKeys(
        conditionalThen.reader,
        CONDITIONAL_SCHEMA,
        conditionalThen.reader.rootId,
      ),
    ).toEqual(['alpha']);

    const conditionalElse = createJsonDocStore({ kind: 'b' });
    expect(
      getMissingRequiredKeys(
        conditionalElse.reader,
        CONDITIONAL_SCHEMA,
        conditionalElse.reader.rootId,
      ),
    ).toEqual(['beta']);
  });

  it('buildDefaultSkeletonFromSchema honors default > const > examples[0] > enum[0]', () => {
    expect(
      skeletonValue({
        type: 'string',
        default: 'd',
        const: 'c',
        examples: ['e'],
        enum: ['en'],
      }),
    ).toBe('d');
    expect(
      skeletonValue({
        type: 'string',
        const: 'c',
        examples: ['e'],
        enum: ['en'],
      }),
    ).toBe('c');
    expect(
      skeletonValue({
        type: 'string',
        examples: ['e', 'e2'],
        enum: ['en'],
      }),
    ).toBe('e');
    expect(
      skeletonValue({
        type: 'string',
        enum: ['en', 'other'],
      }),
    ).toBe('en');
    expect(skeletonValue({ type: 'number', default: 0 })).toBe(0);
    expect(skeletonValue({ type: 'boolean', default: false })).toBe(false);
  });

  it('buildDefaultSkeletonFromSchema materializes required object fields and format defaults', () => {
    const formatSchema: Record<string, unknown> = {
      type: 'object',
      required: [
        'id',
        'accent',
        'accentHex',
        'stamp',
        'day',
        'homepage',
        'docs',
        'mail',
        'ip',
        'unknownFormat',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        accent: { type: 'string', format: 'color' },
        accentHex: { type: 'string', format: 'hex-color' },
        stamp: { type: 'string', format: 'date-time' },
        day: { type: 'string', format: 'date' },
        homepage: { type: 'string', format: 'uri' },
        docs: { type: 'string', format: 'url' },
        mail: { type: 'string', format: 'email' },
        ip: { type: 'string', format: 'ipv4' },
        unknownFormat: { type: 'string', format: 'mystery' },
        optional: { type: 'number', default: 9 },
        fixed: { const: 'kept' },
      },
    };
    expect(skeletonValue(formatSchema)).toEqual({
      id: '00000000-0000-4000-8000-000000000000',
      accent: '#4f9cf9',
      accentHex: '#4f9cf9',
      stamp: '2025-01-01T00:00:00Z',
      day: '2025-01-01',
      homepage: 'https://example.com',
      docs: 'https://example.com',
      mail: 'user@example.com',
      ip: '127.0.0.1',
      unknownFormat: '',
      fixed: 'kept',
    });
  });

  it('buildDefaultSkeletonFromSchema caps cyclic $ref depth safely', () => {
    const recursiveRoot: Record<string, unknown> = {
      $defs: {
        Node: {
          type: 'object',
          required: ['value', 'child'],
          properties: {
            value: { type: 'string', default: 'x' },
            child: { $ref: '#/$defs/Node' },
          },
        },
      },
      $ref: '#/$defs/Node',
    };
    const value = skeletonValue(recursiveRoot, recursiveRoot);
    let current: unknown = value;
    let levels = 0;
    while (
      isRecord(current) &&
      Object.prototype.hasOwnProperty.call(current, 'value')
    ) {
      expect(current['value']).toBe('x');
      levels += 1;
      current = current['child'];
      if (levels > 10) {
        throw new Error('Cyclic $ref skeleton did not terminate');
      }
    }
    expect(levels).toBe(6);
    expect(current).toEqual({});
  });

  it('inferTableColumnsFromSchema prioritizes x-typetree.columns and orders required columns first', () => {
    const tableSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        hintTable: {
          type: 'array',
          'x-typetree': { columns: ['b', 'a', 'b'] },
          items: {
            type: 'object',
            properties: {
              x: { type: 'string' },
              y: { type: 'number' },
            },
          },
        },
        itemHintTable: {
          type: 'array',
          items: {
            type: 'object',
            'x-typetree': { columns: ['z', 'y', 'z'] },
            properties: { p: { type: 'string' } },
          },
        },
        itemsTable: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              age: { type: 'number' },
            },
          },
        },
        variantsTable: {
          type: 'array',
          items: {
            oneOf: [
              {
                type: 'object',
                required: ['kind', 'a'],
                properties: {
                  kind: { const: 'x' },
                  a: { type: 'string' },
                },
              },
              {
                type: 'object',
                required: ['kind', 'b'],
                properties: {
                  kind: { const: 'y' },
                  b: { type: 'number' },
                  extra: { type: 'string' },
                },
              },
            ],
          },
        },
        prefixTable: {
          type: 'array',
          prefixItems: [
            {
              type: 'object',
              required: ['p1'],
              properties: { p2: { type: 'string' } },
            },
          ],
        },
        plainTable: {
          type: 'array',
          items: { type: 'object' },
        },
      },
    };
    const store = createJsonDocStore({
      hintTable: [],
      itemHintTable: [],
      itemsTable: [],
      variantsTable: [],
      prefixTable: [],
      plainTable: [],
    });
    const reader = store.reader;
    const columnsFor = (pointer: string): readonly string[] | undefined =>
      inferTableColumnsFromSchema(
        tableSchema,
        reader,
        findNodeAt(reader, pointer),
      );

    expect(columnsFor('/hintTable')).toEqual(['b', 'a']);
    expect(columnsFor('/itemHintTable')).toEqual(['z', 'y']);
    expect(columnsFor('/itemsTable')).toEqual(['name', 'id', 'age']);
    expect(columnsFor('/variantsTable')).toEqual([
      'kind',
      'a',
      'b',
      'extra',
    ]);
    expect(columnsFor('/prefixTable')).toEqual(['p1', 'p2']);
    expect(columnsFor('/plainTable')).toBeUndefined();
    expect(
      inferTableColumnsFromSchema(tableSchema, reader, NONE_ID),
    ).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Suite 3: SchemaProvider (createJsonSchemaProvider)
// ---------------------------------------------------------------------------

describe('createJsonSchemaProvider — validate, fieldsFor, complete, inferType', () => {
  it('validate uses the active schema and returns empty results when getSchema() is null', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        theme: { type: 'string', enum: ['dark', 'light'] },
      },
    };
    const invalidStore = createJsonDocStore({ theme: 'neon' });
    const provider = createJsonSchemaProvider(() => schema);
    const issues = provider.validate(invalidStore.reader);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('enum');
    expect(issues[0]?.nodeId).toBe(
      findNodeAt(invalidStore.reader, '/theme'),
    );

    const validStore = createJsonDocStore({ theme: 'dark' });
    expect(provider.validate(validStore.reader)).toEqual([]);

    const nullProvider = createJsonSchemaProvider(() => null);
    expect(nullProvider.validate(invalidStore.reader)).toEqual([]);

    const rootScopedSchema: Record<string, unknown> = {
      type: 'string',
    };
    const scopedStore = createJsonDocStore({ a: 'ok', b: 5 });
    const scopedProvider = createJsonSchemaProvider(() => rootScopedSchema);
    expect(
      scopedProvider.validate(
        scopedStore.reader,
        findNodeAt(scopedStore.reader, '/a'),
      ),
    ).toEqual([]);
    const scopedIssues = scopedProvider.validate(
      scopedStore.reader,
      findNodeAt(scopedStore.reader, '/b'),
    );
    expect(scopedIssues).toHaveLength(1);
    expect(scopedIssues[0]?.code).toBe('type');
    expect(scopedIssues[0]?.nodeId).toBe(
      findNodeAt(scopedStore.reader, '/b'),
    );
  });

  it('fieldsFor orders required keys first and reports description, valueKinds, and defaultRaw', () => {
    const fieldsSchema: Record<string, unknown> = {
      type: 'object',
      required: ['id', 'mode'],
      properties: {
        mode: {
          type: 'string',
          enum: ['dark', 'light'],
          description: 'Theme mode',
          default: 'dark',
        },
        id: { type: 'string', format: 'uuid', description: 'Identifier' },
        count: { type: 'number', default: 3 },
        enabled: { type: 'boolean', const: true },
        tags: { type: 'array', items: { type: 'string' } },
        meta: {
          type: 'object',
          properties: { k: { type: 'string' } },
        },
        state: { enum: ['ready', 'busy'] },
        nullable: { type: ['string', 'null'] },
        note: { type: 'string' },
      },
    };
    const store = createJsonDocStore({});
    const provider = createJsonSchemaProvider(() => fieldsSchema);
    const fields = provider.fieldsFor?.(store.reader, store.reader.rootId) ?? [];
    expect(fields).toEqual([
      {
        key: 'id',
        required: true,
        description: 'Identifier',
        valueKinds: [NodeKind.Scalar],
      },
      {
        key: 'mode',
        required: true,
        description: 'Theme mode',
        valueKinds: [NodeKind.Scalar],
        defaultRaw: '"dark"',
      },
      {
        key: 'count',
        required: false,
        valueKinds: [NodeKind.Scalar],
        defaultRaw: '3',
      },
      {
        key: 'enabled',
        required: false,
        valueKinds: [NodeKind.Scalar],
        defaultRaw: 'true',
      },
      {
        key: 'tags',
        required: false,
        valueKinds: [NodeKind.Sequence],
      },
      {
        key: 'meta',
        required: false,
        valueKinds: [NodeKind.Mapping],
      },
      {
        key: 'state',
        required: false,
        valueKinds: [NodeKind.Scalar],
        defaultRaw: '"ready"',
      },
      {
        key: 'nullable',
        required: false,
        valueKinds: [NodeKind.Scalar],
      },
      {
        key: 'note',
        required: false,
        valueKinds: [NodeKind.Scalar],
      },
    ]);
    const nullProvider = createJsonSchemaProvider(() => null);
    expect(
      nullProvider.fieldsFor?.(store.reader, store.reader.rootId) ?? [],
    ).toEqual([]);
  });

  it('complete produces key completions excluding existing keys, prioritizing required keys, and adding a required snippet', () => {
    const keySchema: Record<string, unknown> = {
      type: 'object',
      required: ['name', 'version'],
      properties: {
        name: { type: 'string', description: 'Package name' },
        version: { type: 'string', description: 'Semver' },
        description: { type: 'string', description: 'Desc' },
        notes: { type: 'string' },
      },
    };
    const store = createJsonDocStore({ name: 'pkg' });
    const reader = store.reader;
    const provider = createJsonSchemaProvider(() => keySchema);
    const items = completeSelection(provider, reader, {
      type: 'slot',
      parentId: reader.rootId,
      index: 0,
    });
    expect(items).toEqual([
      {
        label: 'version',
        kind: 'key',
        insertText: 'version',
        detail: 'required · Semver',
      },
      {
        label: 'Insert required fields',
        kind: 'snippet',
        insertText: '{"version":""}',
        detail: 'version',
      },
      {
        label: 'description',
        kind: 'key',
        insertText: 'description',
        detail: 'Desc',
      },
      {
        label: 'notes',
        kind: 'key',
        insertText: 'notes',
        detail: 'string',
      },
    ]);

    const nodeItems = completeSelection(provider, reader, {
      type: 'nodes',
      anchorId: reader.rootId,
      focusId: reader.rootId,
      nodeIds: [reader.rootId],
    });
    expect(nodeItems.map((item) => item.label)).toEqual(
      items.map((item) => item.label),
    );

    const namePair = mappingPairsOf(reader, reader.rootId).find(
      (pair) => pair.key === 'name',
    );
    if (namePair === undefined) throw new Error('Missing name pair');
    expect((reader.flags(namePair.keyId) & FLAG_IS_KEY) !== 0).toBe(true);
    const keyNodeItems = completeSelection(provider, reader, {
      type: 'nodes',
      anchorId: namePair.keyId,
      focusId: namePair.keyId,
      nodeIds: [namePair.keyId],
    });
    expect(keyNodeItems.map((item) => item.label)).toEqual(
      items.map((item) => item.label),
    );

    const completeStore = createJsonDocStore({
      name: 'pkg',
      version: '1.0.0',
    });
    const completeItems = completeSelection(
      provider,
      completeStore.reader,
      {
        type: 'slot',
        parentId: completeStore.reader.rootId,
        index: 0,
      },
    );
    expect(completeItems.map((item) => item.label)).toEqual([
      'description',
      'notes',
    ]);
    expect(completeItems.every((item) => item.kind === 'key')).toBe(true);

    const nullProvider = createJsonSchemaProvider(() => null);
    expect(
      completeSelection(nullProvider, reader, {
        type: 'slot',
        parentId: reader.rootId,
        index: 0,
      }),
    ).toEqual([]);
  });

  it('complete returns value completions for enum, const, boolean, default on scalar nodes and slot fieldKey selections', () => {
    const valueSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'closed', 'pending'] },
        fixed: { const: 'only' },
        active: { type: 'boolean' },
        count: { type: 'number', default: 7 },
        label: { type: 'string', default: 'hello' },
      },
    };
    const store = createJsonDocStore({
      status: 'open',
      fixed: 'only',
      active: true,
      count: 7,
      label: 'hello',
    });
    const reader = store.reader;
    const provider = createJsonSchemaProvider(() => valueSchema);
    const valueComplete = (
      pointer: string,
      selectionType: 'nodes' | 'text' = 'nodes',
    ) => {
      const nodeId = findNodeAt(reader, pointer);
      if (selectionType === 'text') {
        return completeSelection(provider, reader, {
          type: 'text',
          nodeId,
          anchorOffset: 0,
          focusOffset: 0,
        });
      }
      return completeSelection(provider, reader, {
        type: 'nodes',
        anchorId: nodeId,
        focusId: nodeId,
        nodeIds: [nodeId],
      });
    };

    const statusItems = valueComplete('/status');
    expect(statusItems.map((item) => item.label)).toEqual([
      'open',
      'closed',
      'pending',
    ]);
    expect(statusItems.map((item) => item.insertText)).toEqual([
      '"open"',
      '"closed"',
      '"pending"',
    ]);
    expect(statusItems.every((item) => item.kind === 'value')).toBe(true);

    expect(valueComplete('/fixed')).toEqual([
      { label: 'only', kind: 'value', insertText: '"only"' },
    ]);
    expect(valueComplete('/fixed', 'text')).toEqual([
      { label: 'only', kind: 'value', insertText: '"only"' },
    ]);

    const activeItems = valueComplete('/active');
    expect(activeItems).toEqual([
      { label: 'true', kind: 'value', insertText: 'true' },
      { label: 'false', kind: 'value', insertText: 'false' },
    ]);

    expect(valueComplete('/count')).toEqual([
      { label: '7', kind: 'value', insertText: '7' },
    ]);
    expect(valueComplete('/label')).toEqual([
      { label: 'hello', kind: 'value', insertText: '"hello"' },
    ]);

    const emptyStore = createJsonDocStore({});
    const emptyReader = emptyStore.reader;
    const slotItems = (
      fieldKey: string,
      source: DocReader = emptyReader,
      parentId: NodeId = emptyReader.rootId,
    ) =>
      completeSelection(provider, source, {
        type: 'slot',
        parentId,
        index: 0,
        fieldKey,
      });

    expect(slotItems('status').map((item) => item.label)).toEqual([
      'open',
      'closed',
      'pending',
    ]);
    expect(slotItems('fixed')).toEqual([
      { label: 'only', kind: 'value', insertText: '"only"' },
    ]);
    expect(slotItems('active').map((item) => item.insertText)).toEqual([
      'true',
      'false',
    ]);
    expect(slotItems('count')).toEqual([
      { label: '7', kind: 'value', insertText: '7' },
    ]);
    expect(slotItems('label')).toEqual([
      { label: 'hello', kind: 'value', insertText: '"hello"' },
    ]);

    expect(
      slotItems('status', reader, reader.rootId).map((item) => item.label),
    ).toEqual(['open', 'closed', 'pending']);

    const nullProvider = createJsonSchemaProvider(() => null);
    expect(
      completeSelection(nullProvider, reader, {
        type: 'nodes',
        anchorId: findNodeAt(reader, '/status'),
        focusId: findNodeAt(reader, '/status'),
        nodeIds: [findNodeAt(reader, '/status')],
      }),
    ).toEqual([]);
  });

  it('complete resolves ghost table cells from the row column schema when cellNodeId is undefined', () => {
    const rowsSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'status'],
            properties: {
              id: { type: 'string' },
              status: { type: 'string', enum: ['ok', 'fail'] },
            },
          },
        },
      },
    };
    const ghostStore = createJsonDocStore({ rows: [{ id: 'r1' }] });
    const ghostReader = ghostStore.reader;
    const rowsArrayId = findNodeAt(ghostReader, '/rows');
    const ghostRowId = findNodeAt(ghostReader, '/rows/0');
    const provider = createJsonSchemaProvider(() => rowsSchema);
    const ghostItems = completeSelection(provider, ghostReader, {
      type: 'cells',
      containerId: rowsArrayId,
      anchor: { rowId: ghostRowId, colKey: 'status' },
      focus: { rowId: ghostRowId, colKey: 'status' },
    });
    expect(ghostItems).toEqual([
      { label: 'ok', kind: 'value', insertText: '"ok"' },
      { label: 'fail', kind: 'value', insertText: '"fail"' },
    ]);

    const cellStore = createJsonDocStore({
      rows: [{ id: 'r1', status: 'ok' }],
    });
    const cellReader = cellStore.reader;
    const cellStatusId = findNodeAt(cellReader, '/rows/0/status');
    const cellItems = completeSelection(provider, cellReader, {
      type: 'cells',
      containerId: findNodeAt(cellReader, '/rows'),
      anchor: {
        rowId: findNodeAt(cellReader, '/rows/0'),
        colKey: 'status',
        cellNodeId: cellStatusId,
      },
      focus: {
        rowId: findNodeAt(cellReader, '/rows/0'),
        colKey: 'status',
        cellNodeId: cellStatusId,
      },
    });
    expect(cellItems).toEqual([
      { label: 'ok', kind: 'value', insertText: '"ok"' },
      { label: 'fail', kind: 'value', insertText: '"fail"' },
    ]);
  });

  it('inferType formats string<format>, enum(...), const(...), and number', () => {
    const inferSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        color: { type: 'string', format: 'color' },
        stamp: { type: 'string', format: 'date-time' },
        mode: { type: 'string', enum: ['dark', 'light', 'system'] },
        version: { const: 'v1' },
        count: { type: 'number' },
        many: { enum: [1, 2, 3, 4, 5, 6, 7] },
        nullable: { type: ['string', 'null'] },
      },
    };
    const store = createJsonDocStore({
      color: '#fff',
      stamp: '2024-01-01T00:00:00Z',
      mode: 'dark',
      version: 'v1',
      count: 1,
      many: 1,
      nullable: null,
      extra: true,
    });
    const reader = store.reader;
    const provider = createJsonSchemaProvider(() => inferSchema);

    expect(provider.inferType?.(reader, findNodeAt(reader, '/color'))).toBe(
      'string<color>',
    );
    expect(provider.inferType?.(reader, findNodeAt(reader, '/stamp'))).toBe(
      'string<date-time>',
    );
    expect(provider.inferType?.(reader, findNodeAt(reader, '/mode'))).toBe(
      'enum("dark" | "light" | "system")',
    );
    expect(provider.inferType?.(reader, findNodeAt(reader, '/version'))).toBe(
      'const("v1")',
    );
    expect(provider.inferType?.(reader, findNodeAt(reader, '/count'))).toBe(
      'number',
    );
    expect(provider.inferType?.(reader, findNodeAt(reader, '/many'))).toBe(
      'enum(1 | 2 | 3 | 4 | 5 | 6 | ...)',
    );
    expect(
      provider.inferType?.(reader, findNodeAt(reader, '/nullable')),
    ).toBe('string | null');
    expect(provider.inferType?.(reader, findNodeAt(reader, '/extra'))).toBe(
      undefined,
    );
    expect(provider.inferType?.(reader, NONE_ID)).toBeUndefined();

    const nullProvider = createJsonSchemaProvider(() => null);
    expect(
      nullProvider.inferType?.(reader, findNodeAt(reader, '/color')),
    ).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Suite 4: Offline catalog & SchemaRegistryCache SWR
// ---------------------------------------------------------------------------

describe('Offline catalog and SchemaRegistryCache (SWR)', () => {
  it('validates sample documents against all 4 BUILTIN_SCHEMA_CATALOG schemas', () => {
    expect(BUILTIN_SCHEMA_CATALOG).toHaveLength(4);
    expect(BUILTIN_SCHEMA_CATALOG.map((binding) => binding.uri)).toEqual([
      SERVICES_WORKBENCH_SCHEMA_URI,
      PACKAGE_JSON_SCHEMA_URI,
      TSCONFIG_JSON_SCHEMA_URI,
      ESLINTRC_JSON_SCHEMA_URI,
    ]);

    const samples: ReadonlyArray<{
      readonly uri: string;
      readonly valid: unknown;
      readonly invalid: unknown;
    }> = [
      {
        uri: SERVICES_WORKBENCH_SCHEMA_URI,
        valid: {
          name: 'Workbench',
          version: '2.0.0',
          theme: 'light',
          accentColor: '#4f9cf9',
          updatedAt: '2024-02-29T12:34:56Z',
          homepage: 'https://example.com',
          services: [
            {
              id: 'svc-1',
              service: 'api',
              status: 'healthy',
              latencyMs: 12,
              tier: 'core',
              endpoint: 'https://api.example.com',
              owner: 'ops@example.com',
            },
          ],
        },
        invalid: {
          name: '',
          version: 'bad',
          services: [
            {
              id: 'svc-1',
              service: 'api',
              status: 'unknown',
              latencyMs: -1,
              tier: 'bad',
            },
          ],
        },
      },
      {
        uri: PACKAGE_JSON_SCHEMA_URI,
        valid: {
          name: 'typetree-plugin',
          version: '1.0.0',
          description: 'Example package',
          private: true,
          type: 'module',
          main: 'dist/index.js',
          module: 'dist/index.mjs',
          types: 'dist/index.d.ts',
          exports: {
            '.': './dist/index.js',
            './sub': ['a', 'b'],
          },
          bin: { cli: './bin.js' },
          files: ['dist'],
          scripts: { test: 'vitest' },
          dependencies: { core: '^1.0.0' },
          devDependencies: { vitest: '^3.0.0' },
          peerDependencies: { react: '>=18' },
          optionalDependencies: { fsevents: '^2.0.0' },
          engines: { node: '>=20' },
          keywords: ['tree', 'json'],
          author: {
            name: 'A',
            email: 'a@example.com',
            url: 'https://example.com',
          },
          license: 'MIT',
          homepage: 'https://example.com',
          repository: {
            type: 'git',
            url: 'https://github.com/example/repo',
            directory: 'packages/plugin',
          },
          bugs: { url: 'https://github.com/example/repo/issues' },
          workspaces: { packages: ['packages/*'], nohoist: ['x'] },
          sideEffects: false,
          packageManager: 'pnpm@11.0.0',
        },
        invalid: {
          name: 'Bad Name',
          version: 'not-semver',
          private: 'yes',
          type: 'umd',
        },
      },
      {
        uri: TSCONFIG_JSON_SCHEMA_URI,
        valid: {
          extends: './base.json',
          compilerOptions: {
            target: 'es2022',
            module: 'nodenext',
            moduleResolution: 'nodenext',
            strict: true,
            noUncheckedIndexedAccess: true,
            verbatimModuleSyntax: true,
            isolatedModules: true,
            declaration: true,
            rootDir: 'src',
            outDir: 'dist',
            paths: { '@/*': ['src/*'] },
            lib: ['ES2023'],
            types: ['node'],
            jsx: 'react-jsx',
          },
          include: ['src/**/*.ts'],
          exclude: ['node_modules'],
          files: ['a.ts'],
          references: [{ path: '../core', prepend: true }],
        },
        invalid: {
          extends: [],
          compilerOptions: {
            strict: 'yes',
            target: 'es1999',
            module: 'bad',
          },
          include: 'not-array',
        },
      },
      {
        uri: ESLINTRC_JSON_SCHEMA_URI,
        valid: {
          root: true,
          env: { browser: true, node: true, es2021: true },
          extends: ['eslint:recommended'],
          parser: '@typescript-eslint/parser',
          parserOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            project: ['tsconfig.json'],
            ecmaFeatures: { jsx: true },
          },
          plugins: ['@typescript-eslint'],
          rules: {
            semi: ['error'],
            quotes: 'off',
            'max-len': ['warn', 80],
            eqeqeq: 2,
            'no-unused-vars': [2, { args: 'none' }],
          },
          overrides: [
            {
              files: ['*.test.ts'],
              excludedFiles: ['*.d.ts'],
              extends: ['plugin:test'],
              parser: '@typescript-eslint/parser',
              parserOptions: { ecmaVersion: 'latest' },
              plugins: ['test'],
              rules: {},
              env: { jest: true },
              globals: {},
              settings: {},
            },
          ],
          ignorePatterns: ['dist/**'],
          globals: { describe: 'readonly', debug: 'off' },
          settings: { react: { version: 'detect' } },
        },
        invalid: {
          env: { node: 'yes' },
          overrides: [{}],
          globals: { x: 123 },
          rules: { semi: { bad: true } },
        },
      },
    ];

    const validator = new JsonSchemaValidator();
    for (const sample of samples) {
      const binding = BUILTIN_SCHEMA_CATALOG.find(
        (candidate) => candidate.uri === sample.uri,
      );
      expect(binding, `catalog binding ${sample.uri}`).toBeDefined();
      if (binding === undefined) throw new Error('Missing catalog binding');
      const validStore = createJsonDocStore(sample.valid);
      expect(
        validator.validateDocument(validStore.reader, binding.schema),
        `${binding.name} valid sample`,
      ).toEqual([]);
      const invalidStore = createJsonDocStore(sample.invalid);
      const invalidIssues = validator.validateDocument(
        invalidStore.reader,
        binding.schema,
      );
      expect(
        invalidIssues.length,
        `${binding.name} invalid sample should produce issues`,
      ).toBeGreaterThan(0);
    }

    const packageInvalid = validator.validateDocument(
      createJsonDocStore({
        name: 'Bad Name',
        version: 'not-semver',
        private: 'yes',
        type: 'umd',
      }).reader,
      PACKAGE_JSON_SCHEMA,
    );
    expect(packageInvalid.some((issue) => issue.code === 'pattern')).toBe(
      true,
    );
    expect(packageInvalid.some((issue) => issue.code === 'type')).toBe(true);
    expect(packageInvalid.some((issue) => issue.code === 'enum')).toBe(true);

    const tsconfigInvalidStore = createJsonDocStore({
      extends: [],
      compilerOptions: {
        strict: 'yes',
        target: 'es1999',
        module: 'bad',
      },
      include: 'not-array',
    });
    const tsconfigInvalid = validator.validateDocument(
      tsconfigInvalidStore.reader,
      TSCONFIG_JSON_SCHEMA,
    );
    const tsconfigExpectations: ReadonlyArray<readonly [string, string]> = [
      ['/compilerOptions/strict', 'type'],
      ['/compilerOptions/target', 'enum'],
      ['/compilerOptions/module', 'enum'],
      ['/include', 'type'],
    ];
    for (const [pointer, code] of tsconfigExpectations) {
      const nodeId = findNodeAt(tsconfigInvalidStore.reader, pointer);
      expect(
        tsconfigInvalid.some(
          (issue) => issue.nodeId === nodeId && issue.code === code,
        ),
        `expected ${code} at ${pointer}`,
      ).toBe(true);
    }

    const eslintInvalidStore = createJsonDocStore({
      env: { node: 'yes' },
      overrides: [{}],
      globals: { x: 123 },
      rules: { semi: { bad: true } },
    });
    const eslintInvalid = validator.validateDocument(
      eslintInvalidStore.reader,
      ESLINTRC_JSON_SCHEMA,
    );
    expect(
      eslintInvalid.some(
        (issue) =>
          issue.nodeId === findNodeAt(eslintInvalidStore.reader, '/env/node') &&
          issue.code === 'type',
      ),
    ).toBe(true);
    expect(
      eslintInvalid.some(
        (issue) =>
          issue.nodeId ===
            findNodeAt(eslintInvalidStore.reader, '/overrides/0') &&
          issue.code === 'required',
      ),
    ).toBe(true);
    expect(
      eslintInvalid.some(
        (issue) =>
          issue.nodeId ===
            findNodeAt(eslintInvalidStore.reader, '/globals/x') &&
          issue.code === 'oneOf',
      ),
    ).toBe(true);
    expect(
      eslintInvalid.some(
        (issue) =>
          issue.nodeId ===
            findNodeAt(eslintInvalidStore.reader, '/rules/semi') &&
          issue.code === 'oneOf',
      ),
    ).toBe(true);
  });

  it('matchCatalogSchemaByFilename matches POSIX and Windows paths and common config names', () => {
    const cases: ReadonlyArray<readonly [string, string | undefined]> = [
      ['package.json', PACKAGE_JSON_SCHEMA_URI],
      ['/repo/apps/web/package.json', PACKAGE_JSON_SCHEMA_URI],
      ['C:\\work\\package.json', PACKAGE_JSON_SCHEMA_URI],
      ['C:\\work\\PACKAGE.JSON', PACKAGE_JSON_SCHEMA_URI],
      ['packages/core/tsconfig.json', TSCONFIG_JSON_SCHEMA_URI],
      ['tsconfig.base.json', TSCONFIG_JSON_SCHEMA_URI],
      ['jsconfig.paths.json', TSCONFIG_JSON_SCHEMA_URI],
      ['C:\\work\\tsconfig.build.json', TSCONFIG_JSON_SCHEMA_URI],
      ['.eslintrc', ESLINTRC_JSON_SCHEMA_URI],
      ['.eslintrc.json', ESLINTRC_JSON_SCHEMA_URI],
      ['/repo/eslintrc.json', ESLINTRC_JSON_SCHEMA_URI],
      ['.ESLINTRC.JSONC', ESLINTRC_JSON_SCHEMA_URI],
      [
        'C:\\work\\services-workbench.json',
        SERVICES_WORKBENCH_SCHEMA_URI,
      ],
      ['prod.services.json', SERVICES_WORKBENCH_SCHEMA_URI],
      ['services.json', SERVICES_WORKBENCH_SCHEMA_URI],
      ['workbench-services.json', SERVICES_WORKBENCH_SCHEMA_URI],
      ['unknown.json', undefined],
      ['my-package.json', undefined],
      ['tsconfig.txt', undefined],
      ['C:\\work\\other.services.yml', undefined],
    ];
    for (const [filename, expectedUri] of cases) {
      const binding = matchCatalogSchemaByFilename(filename);
      if (expectedUri === undefined) {
        expect(binding, filename).toBeUndefined();
      } else {
        expect(binding?.uri, filename).toBe(expectedUri);
        expect(binding?.schema, filename).toBeDefined();
      }
    }
  });

  it('detectDocumentSchemaUri reads top-level $schema strings and ignores missing or non-string values', () => {
    const withSchema = createJsonDocStore({
      $schema: '  https://example.com/schema.json  ',
      name: 'x',
    });
    expect(detectDocumentSchemaUri(withSchema.reader)).toBe(
      'https://example.com/schema.json',
    );

    expect(
      detectDocumentSchemaUri(
        createJsonDocStore({ name: 'x' }).reader,
      ),
    ).toBeUndefined();
    expect(
      detectDocumentSchemaUri(
        createJsonDocStore({
          nested: { $schema: 'https://example.com/nested.json' },
        }).reader,
      ),
    ).toBeUndefined();
    expect(
      detectDocumentSchemaUri(
        createJsonDocStore({ $schema: '   ' }).reader,
      ),
    ).toBeUndefined();

    const nonStringValues: readonly unknown[] = [
      123,
      true,
      null,
      ['x'],
      { uri: 'x' },
    ];
    for (const nonString of nonStringValues) {
      const store = createJsonDocStore({ $schema: nonString });
      expect(
        detectDocumentSchemaUri(store.reader),
        `non-string ${JSON.stringify(nonString)}`,
      ).toBeUndefined();
    }
    expect(
      detectDocumentSchemaUri(createJsonDocStore([1, 2]).reader),
    ).toBeUndefined();
    expect(
      detectDocumentSchemaUri(createJsonDocStore('hello').reader),
    ).toBeUndefined();
  });

  it('SchemaRegistryCache serves builtin catalog schemas and fragments offline via getSync and resolve', async () => {
    const cache = new SchemaRegistryCache();
    expect(cache.getSync(SERVICES_WORKBENCH_SCHEMA_URI)).toBe(
      SERVICES_WORKBENCH_SCHEMA,
    );
    expect(cache.getSync(PACKAGE_JSON_SCHEMA_URI)).toBe(PACKAGE_JSON_SCHEMA);
    expect(cache.getSync(TSCONFIG_JSON_SCHEMA_URI)).toBe(TSCONFIG_JSON_SCHEMA);
    expect(cache.getSync(ESLINTRC_JSON_SCHEMA_URI)).toBe(ESLINTRC_JSON_SCHEMA);

    const serviceDefs = requireRecord(
      SERVICES_WORKBENCH_SCHEMA['$defs'],
      '$defs',
    );
    const serviceEntry = serviceDefs['ServiceEntry'];
    expect(isRecord(serviceEntry)).toBe(true);
    expect(
      cache.getSync(
        `${SERVICES_WORKBENCH_SCHEMA_URI}#/$defs/ServiceEntry`,
      ),
    ).toBe(serviceEntry);
    const packageProps = requireRecord(
      PACKAGE_JSON_SCHEMA['properties'],
      'package properties',
    );
    expect(
      cache.getSync(`${PACKAGE_JSON_SCHEMA_URI}#/properties/name`),
    ).toBe(packageProps['name']);
    expect(
      cache.getSync(`${SERVICES_WORKBENCH_SCHEMA_URI}#/$defs/Missing`),
    ).toBeUndefined();
    expect(
      cache.getSync(`${SERVICES_WORKBENCH_SCHEMA_URI}#/__proto__`),
    ).toBeUndefined();
    expect(
      cache.getSync('https://example.com/missing.json'),
    ).toBeUndefined();

    expect(cache.has(SERVICES_WORKBENCH_SCHEMA_URI)).toBe(true);
    expect(
      cache.has(`${SERVICES_WORKBENCH_SCHEMA_URI}#/$defs/ServiceEntry`),
    ).toBe(true);
    expect(cache.has('https://example.com/missing.json')).toBe(false);

    expect(
      await cache.resolve(
        `${SERVICES_WORKBENCH_SCHEMA_URI}#/$defs/ServiceEntry`,
      ),
    ).toBe(serviceEntry);
    expect(await cache.resolve(SERVICES_WORKBENCH_SCHEMA_URI)).toBe(
      SERVICES_WORKBENCH_SCHEMA,
    );
    expect(await cache.resolve(PACKAGE_JSON_SCHEMA_URI)).toBe(
      PACKAGE_JSON_SCHEMA,
    );
    expect(
      await cache.resolve('https://example.com/missing.json'),
    ).toBeUndefined();
    expect(
      await cache.resolve(
        `${SERVICES_WORKBENCH_SCHEMA_URI}#/$defs/Missing`,
      ),
    ).toBeUndefined();

    const customUri = 'https://example.com/custom.json';
    const customSchema: Record<string, unknown> = { type: 'string' };
    cache.set(customUri, customSchema);
    expect(cache.has(customUri)).toBe(true);
    expect(cache.getSync(customUri)).toBe(customSchema);
    expect(await cache.resolve(`${customUri}#`)).toBe(customSchema);
    cache.invalidate(customUri);
    expect(cache.has(customUri)).toBe(false);
    expect(cache.getSync(customUri)).toBeUndefined();
  });

  it('SchemaRegistryCache fresh cache hit within TTL calls the fetcher only once', async () => {
    let now = 1000;
    const schemaV1: Record<string, unknown> = {
      type: 'object',
      properties: { a: { type: 'string' } },
    };
    const fetcher = vi.fn(
      async (_uri: string): Promise<Record<string, unknown>> => schemaV1,
    );
    const cache = new SchemaRegistryCache({
      fetcher,
      ttlMs: 1000,
      now: () => now,
    });
    const uri = 'https://example.com/fresh.json';

    expect(await cache.resolve(uri)).toBe(schemaV1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(uri);

    now = 1500;
    expect(await cache.resolve(uri)).toBe(schemaV1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.getSync(uri)).toBe(schemaV1);

    const props = requireRecord(schemaV1['properties'], 'schema properties');
    expect(await cache.resolve(`${uri}#/properties/a`)).toBe(props['a']);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('SchemaRegistryCache stale-while-revalidate returns stale immediately, dedupes fetches, notifies onUpdate, and later serves fresh data', async () => {
    let now = 0;
    let calls = 0;
    let releaseSecond: ((schema: Record<string, unknown>) => void) | undefined;
    const schemaV1: Record<string, unknown> = {
      title: 'v1',
      properties: { a: { type: 'string' } },
    };
    const schemaV2: Record<string, unknown> = {
      title: 'v2',
      properties: { a: { type: 'number' } },
    };
    const fetcher = vi.fn(
      (_uri: string): Promise<Record<string, unknown>> => {
        calls += 1;
        if (calls === 1) return Promise.resolve(schemaV1);
        return new Promise<Record<string, unknown>>((resolve) => {
          releaseSecond = resolve;
        });
      },
    );
    const cache = new SchemaRegistryCache({
      fetcher,
      ttlMs: 1000,
      now: () => now,
    });
    const uri = 'https://example.com/swr.json';

    expect(await cache.resolve(uri)).toBe(schemaV1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    const updates: Array<{
      readonly uri: string;
      readonly schema: Record<string, unknown>;
    }> = [];
    const unsubscribe = cache.onUpdate((updatedUri, schema) => {
      updates.push({ uri: updatedUri, schema });
    });
    expect(typeof unsubscribe).toBe('function');

    now = 1500;
    expect(await cache.resolve(uri)).toBe(schemaV1);
    expect(fetcher).toHaveBeenCalledTimes(2);

    expect(await cache.resolve(uri)).toBe(schemaV1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(updates).toEqual([]);

    let revalidated = false;
    const waitPromise = cache.waitForRevalidation(uri).then(() => {
      revalidated = true;
    });
    await Promise.resolve();
    expect(revalidated).toBe(false);

    if (releaseSecond === undefined) {
      throw new Error('Expected pending background fetch');
    }
    releaseSecond(schemaV2);
    await waitPromise;
    expect(revalidated).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toEqual({ uri, schema: schemaV2 });
    expect(cache.getSync(uri)).toBe(schemaV2);

    expect(await cache.resolve(uri)).toBe(schemaV2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const propsV2 = requireRecord(schemaV2['properties'], 'v2 properties');
    expect(await cache.resolve(`${uri}#/properties/a`)).toBe(propsV2['a']);

    unsubscribe();
  });

  it('SchemaRegistryCache falls back cleanly on fetcher rejection with zero unhandled rejections', async () => {
    const proc = getProcessLike();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    if (proc?.on !== undefined) proc.on('unhandledRejection', onUnhandled);
    try {
      const rejecting = vi.fn(
        (_uri: string): Promise<Record<string, unknown>> =>
          Promise.reject(new Error('network down')),
      );
      const cache = new SchemaRegistryCache({
        fetcher: rejecting,
        ttlMs: 1000,
        now: () => 0,
      });
      await expect(
        cache.resolve('https://example.com/unavailable.json'),
      ).resolves.toBeUndefined();
      expect(cache.has('https://example.com/unavailable.json')).toBe(false);
      expect(
        cache.getSync('https://example.com/unavailable.json'),
      ).toBeUndefined();

      const builtinFallback = await cache.resolve(PACKAGE_JSON_SCHEMA_URI);
      expect(builtinFallback).toBe(PACKAGE_JSON_SCHEMA);
      await cache.waitForRevalidation(PACKAGE_JSON_SCHEMA_URI);
      expect(rejecting).toHaveBeenCalledTimes(2);

      let now = 0;
      let calls = 0;
      const schemaV1: Record<string, unknown> = { title: 'stale' };
      const flaky = vi.fn(
        (_uri: string): Promise<Record<string, unknown>> => {
          calls += 1;
          if (calls === 1) return Promise.resolve(schemaV1);
          return Promise.reject(new Error('offline'));
        },
      );
      const swrCache = new SchemaRegistryCache({
        fetcher: flaky,
        ttlMs: 100,
        now: () => now,
      });
      const uri = 'https://example.com/stale-reject.json';
      expect(await swrCache.resolve(uri)).toBe(schemaV1);
      const updates: Record<string, unknown>[] = [];
      const unsubscribe = swrCache.onUpdate((_updatedUri, schema) => {
        updates.push(schema);
      });
      now = 500;
      expect(await swrCache.resolve(uri)).toBe(schemaV1);
      await swrCache.waitForRevalidation(uri);
      await flushTasks();
      expect(swrCache.getSync(uri)).toBe(schemaV1);
      expect(updates).toEqual([]);
      expect(flaky).toHaveBeenCalledTimes(2);

      expect(await swrCache.resolve(uri)).toBe(schemaV1);
      await swrCache.waitForRevalidation(uri);
      expect(flaky).toHaveBeenCalledTimes(3);
      expect(swrCache.getSync(uri)).toBe(schemaV1);
      unsubscribe();

      const throwsSync = (
        _uri: string,
      ): Promise<Record<string, unknown>> => {
        throw new Error('sync boom');
      };
      const syncCache = new SchemaRegistryCache({
        fetcher: throwsSync,
        ttlMs: 100,
        now: () => 0,
      });
      await expect(
        syncCache.resolve('https://example.com/sync-throw.json'),
      ).resolves.toBeUndefined();
      await expect(syncCache.resolve(PACKAGE_JSON_SCHEMA_URI)).resolves.toBe(
        PACKAGE_JSON_SCHEMA,
      );
      await flushTasks();
      expect(unhandled).toEqual([]);
    } finally {
      removeUnhandledListener(proc, onUnhandled);
    }
  });
});

// ---------------------------------------------------------------------------
// Suite 5: Atomic widgets & DomSlotDescriptor lifecycle
// ---------------------------------------------------------------------------

describe('Atomic JSON widgets and DomSlotDescriptor lifecycle', () => {
  it('selectWidgetForSchemaType obeys hint > enum > format > string heuristics and rejects non-scalars/keys', () => {
    const store = createJsonDocStore({
      hintEnum: 'x',
      hintColor: '#fff',
      hintDate: '2024-01-01',
      hintUrl: 'https://example.com',
      hintMulti: 'a\nb',
      enumOnly: 'x',
      fmtColor: '#fff',
      fmtHex: '#fff',
      fmtUpper: '#fff',
      fmtDate: '2024-01-01',
      fmtDateTime: '2024-01-01T00:00:00Z',
      fmtUri: 'https://example.com',
      fmtUrl: 'https://example.com',
      sliderUrl: 'https://example.com',
      longText: 'a'.repeat(161),
      borderText: 'a'.repeat(160),
      multilineText: 'a\nb',
      short: 'hi',
      number: 5,
      obj: { a: 1 },
      arr: [1],
    });
    const reader = store.reader;
    const evaluatedByPointer = new Map<string, EvaluatedJsonType>([
      [
        '/hintEnum',
        makeEvaluated('/hintEnum', {
          uiHint: { widget: 'enum' },
          enumValues: ['x', 'y'],
          format: 'color',
        }),
      ],
      [
        '/hintColor',
        makeEvaluated('/hintColor', {
          uiHint: { widget: 'color' },
          enumValues: ['#fff', '#000'],
          format: 'color',
        }),
      ],
      [
        '/hintDate',
        makeEvaluated('/hintDate', { uiHint: { widget: 'date-time' } }),
      ],
      [
        '/hintUrl',
        makeEvaluated('/hintUrl', { uiHint: { widget: 'url' } }),
      ],
      [
        '/hintMulti',
        makeEvaluated('/hintMulti', { uiHint: { widget: 'multiline' } }),
      ],
      [
        '/enumOnly',
        makeEvaluated('/enumOnly', {
          format: 'color',
          enumValues: ['x', 'y'],
        }),
      ],
      ['/fmtColor', makeEvaluated('/fmtColor', { format: 'color' })],
      ['/fmtHex', makeEvaluated('/fmtHex', { format: 'hex-color' })],
      ['/fmtUpper', makeEvaluated('/fmtUpper', { format: 'COLOR' })],
      ['/fmtDate', makeEvaluated('/fmtDate', { format: 'date' })],
      [
        '/fmtDateTime',
        makeEvaluated('/fmtDateTime', { format: 'date-time' }),
      ],
      ['/fmtUri', makeEvaluated('/fmtUri', { format: 'uri' })],
      ['/fmtUrl', makeEvaluated('/fmtUrl', { format: 'url' })],
      [
        '/sliderUrl',
        makeEvaluated('/sliderUrl', {
          format: 'url',
          uiHint: { widget: 'slider' },
        }),
      ],
      ['/longText', makeEvaluated('/longText', { types: ['string'] })],
      ['/borderText', makeEvaluated('/borderText', { types: ['string'] })],
      [
        '/multilineText',
        makeEvaluated('/multilineText', { types: ['string'] }),
      ],
      ['/short', makeEvaluated('/short', { types: ['string'] })],
      ['/number', makeEvaluated('/number', { types: ['number'] })],
      [
        '/obj',
        makeEvaluated('/obj', {
          types: ['object'],
          uiHint: { widget: 'enum' },
          enumValues: ['a'],
        }),
      ],
      [
        '/arr',
        makeEvaluated('/arr', {
          types: ['array'],
          format: 'color',
        }),
      ],
    ]);

    const selectAt = (
      pointer: string,
      evaluated: EvaluatedJsonType | null = evaluatedByPointer.get(
        pointer,
      ) ?? null,
    ): string | undefined =>
      selectWidgetForSchemaType(evaluated, reader, findNodeAt(reader, pointer));

    expect(selectAt('/hintEnum')).toBe(JSON_WIDGET_ENUM);
    expect(selectAt('/hintColor')).toBe(JSON_WIDGET_COLOR);
    expect(selectAt('/hintDate')).toBe(JSON_WIDGET_DATETIME);
    expect(selectAt('/hintUrl')).toBe(JSON_WIDGET_URL);
    expect(selectAt('/hintMulti')).toBe(JSON_WIDGET_MULTILINE);
    expect(selectAt('/enumOnly')).toBe(JSON_WIDGET_ENUM);
    expect(selectAt('/fmtColor')).toBe(JSON_WIDGET_COLOR);
    expect(selectAt('/fmtHex')).toBe(JSON_WIDGET_COLOR);
    expect(selectAt('/fmtUpper')).toBe(JSON_WIDGET_COLOR);
    expect(selectAt('/fmtDate')).toBe(JSON_WIDGET_DATETIME);
    expect(selectAt('/fmtDateTime')).toBe(JSON_WIDGET_DATETIME);
    expect(selectAt('/fmtUri')).toBe(JSON_WIDGET_URL);
    expect(selectAt('/fmtUrl')).toBe(JSON_WIDGET_URL);
    expect(selectAt('/sliderUrl')).toBe(JSON_WIDGET_URL);
    expect(selectAt('/longText')).toBe(JSON_WIDGET_MULTILINE);
    expect(selectAt('/borderText')).toBeUndefined();
    expect(selectAt('/multilineText')).toBe(JSON_WIDGET_MULTILINE);
    expect(selectAt('/short')).toBeUndefined();
    expect(selectAt('/short', null)).toBeUndefined();
    expect(selectAt('/number')).toBeUndefined();
    expect(selectAt('/obj')).toBeUndefined();
    expect(selectAt('/arr')).toBeUndefined();

    const firstKeyPair = mappingPairsOf(reader, reader.rootId)[0];
    if (firstKeyPair === undefined) throw new Error('Missing first key pair');
    expect((reader.flags(firstKeyPair.keyId) & FLAG_IS_KEY) !== 0).toBe(true);
    expect(
      selectWidgetForSchemaType(
        makeEvaluated('', {
          uiHint: { widget: 'enum' },
          enumValues: ['x'],
        }),
        reader,
        firstKeyPair.keyId,
      ),
    ).toBeUndefined();
    expect(
      selectWidgetForSchemaType(
        makeEvaluated('', {
          uiHint: { widget: 'enum' },
          enumValues: ['x'],
        }),
        reader,
        NONE_ID,
      ),
    ).toBeUndefined();
  });

  it('keeps the crisp visual constitution in JSON_WIDGET_STYLE_CSS with no dropped or blurred shadows', () => {
    expect(JSON_WIDGET_STYLE_CSS).toContain('--tt-radius: 2px;');
    expect(JSON_WIDGET_STYLE_CSS).toContain('height: 18px;');
    expect(JSON_WIDGET_STYLE_CSS).toContain('box-shadow: none;');
    expect(JSON_WIDGET_STYLE_CSS).toContain(
      'border-radius: var(--tt-radius, 2px);',
    );
    expect(JSON_WIDGET_STYLE_CSS).not.toMatch(/drop-shadow/i);
    expect(JSON_WIDGET_STYLE_CSS).not.toMatch(/\bblur\(/i);
    expect(JSON_WIDGET_STYLE_CSS).not.toMatch(/text-shadow/i);

    const shadowDeclarations =
      JSON_WIDGET_STYLE_CSS.match(/box-shadow\s*:[^;]+;/g) ?? [];
    expect(shadowDeclarations.length).toBeGreaterThan(0);
    for (const declaration of shadowDeclarations) {
      expect(declaration.replace(/\s+/g, ' ').trim()).toBe(
        'box-shadow: none;',
      );
    }
    expect(createSharedWidgetStyleSheet()).toBeUndefined();
  });

  it('createJsonAtomicWidgetSlots exposes all 5 descriptors and measures each widget', () => {
    const store = createJsonDocStore({
      mode: 'healthy',
      color: '#4f9cf9',
      stamp: '2024-02-29T12:30:00Z',
      date: '2024-02-29',
      url: 'https://example.com/a/long/path',
      notes: 'line one\nline two',
    });
    const reader = store.reader;
    const modeId = findNodeAt(reader, '/mode');
    const colorId = findNodeAt(reader, '/color');
    const stampId = findNodeAt(reader, '/stamp');
    const dateId = findNodeAt(reader, '/date');
    const urlId = findNodeAt(reader, '/url');
    const notesId = findNodeAt(reader, '/notes');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        modeId,
        makeEvaluated('/mode', {
          types: ['string'],
          enumValues: ['healthy', 'degraded', 'down'],
        }),
      ],
      [colorId, makeEvaluated('/color', { format: 'color' })],
      [stampId, makeEvaluated('/stamp', { format: 'date-time' })],
      [dateId, makeEvaluated('/date', { format: 'date' })],
      [urlId, makeEvaluated('/url', { format: 'uri' })],
      [
        notesId,
        makeEvaluated('/notes', { uiHint: { widget: 'multiline' } }),
      ],
    ]);
    const harness = createWidgetCallbacks(evaluatedByNode);
    const slots = createJsonAtomicWidgetSlots(harness.callbacks);
    expect([...slots.keys()]).toEqual([
      JSON_WIDGET_ENUM,
      JSON_WIDGET_COLOR,
      JSON_WIDGET_DATETIME,
      JSON_WIDGET_URL,
      JSON_WIDGET_MULTILINE,
    ]);
    for (const [key, descriptor] of slots) {
      expect(descriptor.poolKey).toBe(key);
      expect(descriptor.fastScrollFallback).toBe('placeholder');
      expect(descriptor.styleSheet).toBeUndefined();
    }

    const enumDescriptor = requireSlot(slots, JSON_WIDGET_ENUM);
    expect(enumDescriptor.measure(reader, modeId, 300)).toEqual({
      width: 82,
      height: 18,
    });
    expect(enumDescriptor.measure(reader, modeId, 70)).toEqual({
      width: 70,
      height: 18,
    });

    const colorDescriptor = requireSlot(slots, JSON_WIDGET_COLOR);
    expect(colorDescriptor.measure(reader, colorId, 300)).toEqual({
      width: 86,
      height: 18,
    });
    expect(colorDescriptor.measure(reader, colorId, 70)).toEqual({
      width: 70,
      height: 18,
    });

    const datetimeDescriptor = requireSlot(slots, JSON_WIDGET_DATETIME);
    expect(datetimeDescriptor.measure(reader, stampId, 300)).toEqual({
      width: 162,
      height: 18,
    });
    expect(datetimeDescriptor.measure(reader, dateId, 300)).toEqual({
      width: 116,
      height: 18,
    });
    expect(datetimeDescriptor.measure(reader, dateId, 100)).toEqual({
      width: 100,
      height: 18,
    });

    const urlDescriptor = requireSlot(slots, JSON_WIDGET_URL);
    const urlText = 'https://example.com/a/long/path';
    const expectedUrlWidth = Math.min(
      Math.max(urlText.length * 7 + 26, 80),
      300,
    );
    expect(urlDescriptor.measure(reader, urlId, 300)).toEqual({
      width: expectedUrlWidth,
      height: 18,
    });
    expect(urlDescriptor.measure(reader, urlId, 100)).toEqual({
      width: 100,
      height: 18,
    });

    const multilineDescriptor = requireSlot(slots, JSON_WIDGET_MULTILINE);
    expect(multilineDescriptor.measure(reader, notesId, 300)).toEqual({
      width: 149,
      height: 18,
    });
    expect(multilineDescriptor.measure(reader, notesId, 120)).toEqual({
      width: 120,
      height: 18,
    });
  });

  it('enum widget preserves option nodes on unchanged updates, commits typed values, stops propagation, and cleans up', () => {
    const store = createJsonDocStore({ enumValue: 1 });
    const reader = store.reader;
    const enumNodeId = findNodeAt(reader, '/enumValue');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        enumNodeId,
        makeEvaluated('/enumValue', {
          types: ['number'],
          enumValues: [1, 2, 'three'],
        }),
      ],
    ]);
    const harness = createWidgetCallbacks(evaluatedByNode);
    const slots = createJsonAtomicWidgetSlots(harness.callbacks);
    const descriptor = requireSlot(slots, JSON_WIDGET_ENUM);
    const doc = new MockDocument();
    const el = doc.createElement('div');

    descriptor.mount(asWidgetElement(el), enumNodeId, reader);
    expect(el.children).toHaveLength(1);
    const select = el.childAt(0);
    expect(select.tagName).toBe('SELECT');
    expect(select.className).toBe('tt-json-widget tt-json-widget-enum');
    expect(select.children).toHaveLength(3);
    expect(select.children.map((option) => option.value)).toEqual([
      '1',
      '2',
      '"three"',
    ]);
    expect(select.children.map((option) => option.textContent)).toEqual([
      '1',
      '2',
      'three',
    ]);
    expect(select.value).toBe('1');
    expect(select.selectedIndex).toBe(0);

    const optionNodes = select.children.slice();
    descriptor.update(asWidgetElement(el), enumNodeId, reader);
    expect(el.childAt(0)).toBe(select);
    expect(select.children).toHaveLength(3);
    for (let i = 0; i < optionNodes.length; i += 1) {
      expect(select.children[i]).toBe(optionNodes[i]);
    }

    assertStopsOnEvents(select, ['pointerdown', 'mousedown', 'click'], el);

    setScalar(store, enumNodeId, '2', ScalarSubKind.Number);
    descriptor.update(asWidgetElement(el), enumNodeId, reader);
    expect(select.children).toHaveLength(3);
    for (let i = 0; i < optionNodes.length; i += 1) {
      expect(select.children[i]).toBe(optionNodes[i]);
    }
    expect(select.value).toBe('2');
    expect(select.selectedIndex).toBe(1);
    expect(harness.commits).toHaveLength(0);

    select.value = '"three"';
    dispatchAndVerifyStopped(select, 'change', el);
    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]).toEqual({
      nodeId: enumNodeId,
      value: 'three',
    });

    select.value = '2';
    dispatchAndVerifyStopped(select, 'change', el);
    expect(harness.commits).toHaveLength(2);
    expect(harness.commits[1]).toEqual({
      nodeId: enumNodeId,
      value: 2,
    });
    expect(typeof harness.commits[1]?.value).toBe('number');

    expect(select.listenerCount('pointerdown')).toBe(1);
    expect(select.listenerCount('mousedown')).toBe(1);
    expect(select.listenerCount('click')).toBe(1);
    expect(select.listenerCount('change')).toBe(1);

    descriptor.unmount(asWidgetElement(el));
    expect(el.children).toHaveLength(0);
    expect(select.listenerCount()).toBe(0);
    expect(el.listenerCount()).toBe(0);

    select.value = '1';
    const afterUnmount = new MockEvent('change', { bubbles: true });
    select.dispatchEvent(afterUnmount);
    expect(harness.commits).toHaveLength(2);
    expect(afterUnmount.propagationStopped).toBe(false);
  });

  it('color widget supports hex/oklch previews, commits on change, stops propagation, and cleans up', () => {
    const store = createJsonDocStore({
      color: '#4f9cf9',
      oklch: 'oklch(0.7 0.1 120)',
    });
    const reader = store.reader;
    const colorNodeId = findNodeAt(reader, '/color');
    const oklchNodeId = findNodeAt(reader, '/oklch');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [colorNodeId, makeEvaluated('/color', { format: 'color' })],
      [oklchNodeId, makeEvaluated('/oklch', { format: 'color' })],
    ]);
    const harness = createWidgetCallbacks(evaluatedByNode);
    const slots = createJsonAtomicWidgetSlots(harness.callbacks);
    const descriptor = requireSlot(slots, JSON_WIDGET_COLOR);
    const doc = new MockDocument();
    const el = doc.createElement('div');

    descriptor.mount(asWidgetElement(el), colorNodeId, reader);
    const root = el.childAt(0);
    expect(root.className).toBe('tt-json-widget tt-json-widget-color');
    expect(root.children).toHaveLength(3);
    const swatch = root.childAt(0);
    const input = root.childAt(1);
    const label = root.childAt(2);
    expect(swatch.tagName).toBe('SPAN');
    expect(swatch.className).toBe('tt-json-color-swatch');
    expect(input.tagName).toBe('INPUT');
    expect(input.className).toBe('tt-json-color-input');
    expect(input.type).toBe('color');
    expect(input.attributes['type']).toBe('color');
    expect(input.value).toBe('#4f9cf9');
    expect(swatch.style.backgroundColor).toBe('#4f9cf9');
    expect(label.tagName).toBe('SPAN');
    expect(label.className).toBe('tt-json-color-label');
    expect(label.textContent).toBe('#4f9cf9');

    descriptor.update(asWidgetElement(el), colorNodeId, reader);
    expect(el.childAt(0)).toBe(root);
    expect(root.children).toHaveLength(3);
    expect(root.childAt(0)).toBe(swatch);
    expect(root.childAt(1)).toBe(input);
    expect(root.childAt(2)).toBe(label);

    setScalar(store, colorNodeId, encodeJsonStringLiteral('#abc'), ScalarSubKind.String);
    descriptor.update(asWidgetElement(el), colorNodeId, reader);
    expect(input.value).toBe('#aabbcc');
    expect(swatch.style.backgroundColor).toBe('#abc');
    expect(label.textContent).toBe('#abc');

    setScalar(
      store,
      colorNodeId,
      encodeJsonStringLiteral('#12ab34'),
      ScalarSubKind.String,
    );
    descriptor.update(asWidgetElement(el), colorNodeId, reader);
    expect(input.value).toBe('#12ab34');
    expect(swatch.style.backgroundColor).toBe('#12ab34');
    expect(label.textContent).toBe('#12ab34');

    assertStopsOnEvents(input, ['pointerdown', 'mousedown', 'click'], el);

    input.value = '#abcdef';
    dispatchAndVerifyStopped(input, 'input', el);
    expect(swatch.style.backgroundColor).toBe('#abcdef');
    expect(label.textContent).toBe('#abcdef');
    expect(harness.commits).toHaveLength(0);

    input.value = '#fedcba';
    dispatchAndVerifyStopped(input, 'change', el);
    expect(swatch.style.backgroundColor).toBe('#fedcba');
    expect(label.textContent).toBe('#fedcba');
    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]).toEqual({
      nodeId: colorNodeId,
      value: '#fedcba',
    });

    const el2 = doc.createElement('div');
    descriptor.mount(asWidgetElement(el2), oklchNodeId, reader);
    const root2 = el2.childAt(0);
    const swatch2 = root2.childAt(0);
    const input2 = root2.childAt(1);
    const label2 = root2.childAt(2);
    expect(input2.value).toBe('#000000');
    expect(swatch2.style.backgroundColor).toBe('oklch(0.7 0.1 120)');
    expect(label2.textContent).toBe('oklch(0.7 0.1 120)');

    expect(input.listenerCount()).toBe(5);
    expect(input.listenerCount('input')).toBe(1);
    expect(input.listenerCount('change')).toBe(1);
    expect(swatch.listenerCount()).toBe(0);
    expect(root.listenerCount()).toBe(0);

    descriptor.unmount(asWidgetElement(el));
    expect(el.children).toHaveLength(0);
    expect(root.listenerCount()).toBe(0);
    expect(input.listenerCount()).toBe(0);
    expect(swatch.listenerCount()).toBe(0);

    input.value = '#000000';
    const afterUnmount = new MockEvent('change', { bubbles: true });
    input.dispatchEvent(afterUnmount);
    expect(harness.commits).toHaveLength(1);
    expect(afterUnmount.propagationStopped).toBe(false);

    descriptor.unmount(asWidgetElement(el2));
    expect(el2.children).toHaveLength(0);
    expect(input2.listenerCount()).toBe(0);
    expect(label2.listenerCount()).toBe(0);
  });

  it('datetime widget round-trips date and datetime-local ISO values and cleans up', () => {
    const store = createJsonDocStore({
      date: '2024-02-29',
      stamp: '2024-02-29T12:34:56Z',
      rawDate: '2024-05-06',
    });
    const reader = store.reader;
    const dateNodeId = findNodeAt(reader, '/date');
    const stampNodeId = findNodeAt(reader, '/stamp');
    const rawDateNodeId = findNodeAt(reader, '/rawDate');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        dateNodeId,
        makeEvaluated('/date', {
          format: 'date',
          uiHint: { widget: 'date-time' },
        }),
      ],
      [
        stampNodeId,
        makeEvaluated('/stamp', {
          format: 'date-time',
          uiHint: { widget: 'date-time' },
        }),
      ],
      [rawDateNodeId, makeEvaluated('/rawDate', { types: ['string'] })],
    ]);
    const harness = createWidgetCallbacks(evaluatedByNode);
    const slots = createJsonAtomicWidgetSlots(harness.callbacks);
    const descriptor = requireSlot(slots, JSON_WIDGET_DATETIME);
    const doc = new MockDocument();

    const elDate = doc.createElement('div');
    descriptor.mount(asWidgetElement(elDate), dateNodeId, reader);
    const rootDate = elDate.childAt(0);
    expect(rootDate.className).toBe('tt-json-widget tt-json-widget-datetime');
    const inputDate = rootDate.childAt(0);
    expect(inputDate.className).toBe('tt-json-datetime-input');
    expect(inputDate.type).toBe('date');
    expect(inputDate.attributes['type']).toBe('date');
    expect(inputDate.value).toBe('2024-02-29');
    descriptor.update(asWidgetElement(elDate), dateNodeId, reader);
    expect(elDate.childAt(0)).toBe(rootDate);
    expect(rootDate.childAt(0)).toBe(inputDate);

    inputDate.value = '2024-03-01';
    dispatchAndVerifyStopped(inputDate, 'change', elDate);
    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]).toEqual({
      nodeId: dateNodeId,
      value: '2024-03-01',
    });

    const elStamp = doc.createElement('div');
    descriptor.mount(asWidgetElement(elStamp), stampNodeId, reader);
    const rootStamp = elStamp.childAt(0);
    const inputStamp = rootStamp.childAt(0);
    expect(inputStamp.type).toBe('datetime-local');
    expect(inputStamp.value).toBe('2024-02-29T12:34');
    descriptor.update(asWidgetElement(elStamp), stampNodeId, reader);
    expect(elStamp.childAt(0)).toBe(rootStamp);
    expect(rootStamp.childAt(0)).toBe(inputStamp);

    inputStamp.value = '2024-03-01T08:15';
    dispatchAndVerifyStopped(inputStamp, 'change', elStamp);
    inputStamp.value = '2024-03-01T08:15:30';
    dispatchAndVerifyStopped(inputStamp, 'change', elStamp);
    inputStamp.value = '2024-03-01T08:15:30.250';
    dispatchAndVerifyStopped(inputStamp, 'change', elStamp);
    inputStamp.value = '2024-03-01T08:15:30+02:00';
    dispatchAndVerifyStopped(inputStamp, 'change', elStamp);
    expect(harness.commits).toEqual([
      { nodeId: dateNodeId, value: '2024-03-01' },
      { nodeId: stampNodeId, value: '2024-03-01T08:15:00Z' },
      { nodeId: stampNodeId, value: '2024-03-01T08:15:30Z' },
      { nodeId: stampNodeId, value: '2024-03-01T08:15:30.250Z' },
      { nodeId: stampNodeId, value: '2024-03-01T08:15:30+02:00' },
    ]);

    assertStopsOnEvents(
      inputStamp,
      ['pointerdown', 'mousedown', 'click'],
      elStamp,
    );

    const elRaw = doc.createElement('div');
    descriptor.mount(asWidgetElement(elRaw), rawDateNodeId, reader);
    const inputRaw = elRaw.childAt(0).childAt(0);
    expect(inputRaw.type).toBe('date');
    expect(inputRaw.value).toBe('2024-05-06');

    expect(inputStamp.listenerCount()).toBe(4);
    descriptor.unmount(asWidgetElement(elDate));
    descriptor.unmount(asWidgetElement(elStamp));
    descriptor.unmount(asWidgetElement(elRaw));
    expect(elDate.children).toHaveLength(0);
    expect(elStamp.children).toHaveLength(0);
    expect(elRaw.children).toHaveLength(0);
    expect(inputDate.listenerCount()).toBe(0);
    expect(inputStamp.listenerCount()).toBe(0);
    expect(inputRaw.listenerCount()).toBe(0);

    inputStamp.value = '2024-04-01T00:00';
    const afterUnmount = new MockEvent('change', { bubbles: true });
    inputStamp.dispatchEvent(afterUnmount);
    expect(harness.commits).toHaveLength(5);
    expect(afterUnmount.propagationStopped).toBe(false);
  });

  it('url widget opens safe URLs, blocks javascript: XSS, stops propagation, and cleans up', () => {
    const safeUrl = 'https://example.com/docs';
    const updatedUrl = 'https://example.org/new';
    const mailUrl = 'mailto:ops@example.com';
    const unsafeUrl = 'javascript:alert(1)';
    const dataUrl = 'data:text/html,<script>alert(1)</script>';
    const store = createJsonDocStore({
      safe: safeUrl,
      mail: mailUrl,
      unsafe: unsafeUrl,
      dataUrl,
    });
    const reader = store.reader;
    const safeNodeId = findNodeAt(reader, '/safe');
    const mailNodeId = findNodeAt(reader, '/mail');
    const unsafeNodeId = findNodeAt(reader, '/unsafe');
    const dataNodeId = findNodeAt(reader, '/dataUrl');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        safeNodeId,
        makeEvaluated('/safe', {
          format: 'uri',
          uiHint: { widget: 'url' },
        }),
      ],
      [
        mailNodeId,
        makeEvaluated('/mail', {
          format: 'url',
          uiHint: { widget: 'url' },
        }),
      ],
      [
        unsafeNodeId,
        makeEvaluated('/unsafe', {
          format: 'uri',
          uiHint: { widget: 'url' },
        }),
      ],
      [
        dataNodeId,
        makeEvaluated('/dataUrl', {
          format: 'uri',
          uiHint: { widget: 'url' },
        }),
      ],
    ]);
    const harness = createWidgetCallbacks(evaluatedByNode);
    const slots = createJsonAtomicWidgetSlots(harness.callbacks);
    const descriptor = requireSlot(slots, JSON_WIDGET_URL);
    const doc = new MockDocument();

    const elSafe = doc.createElement('div');
    descriptor.mount(asWidgetElement(elSafe), safeNodeId, reader);
    const root = elSafe.childAt(0);
    expect(root.className).toBe('tt-json-widget tt-json-widget-url');
    expect(root.children).toHaveLength(2);
    const text = root.childAt(0);
    const button = root.childAt(1);
    expect(text.className).toBe('tt-json-url-text');
    expect(text.textContent).toBe(safeUrl);
    expect(button.tagName).toBe('BUTTON');
    expect(button.className).toBe('tt-json-url-open');
    expect(button.type).toBe('button');
    expect(button.textContent).toBe('↗');

    descriptor.update(asWidgetElement(elSafe), safeNodeId, reader);
    expect(elSafe.childAt(0)).toBe(root);
    expect(root.childAt(0)).toBe(text);
    expect(root.childAt(1)).toBe(button);
    expect(text.textContent).toBe(safeUrl);

    dispatchAndVerifyStopped(button, 'click', elSafe);
    expect(harness.openUrls).toEqual([
      { url: safeUrl, nodeId: safeNodeId },
    ]);
    assertStopsOnEvents(button, ['pointerdown', 'mousedown'], elSafe);

    setScalar(
      store,
      safeNodeId,
      encodeJsonStringLiteral(updatedUrl),
      ScalarSubKind.String,
    );
    descriptor.update(asWidgetElement(elSafe), safeNodeId, reader);
    expect(text.textContent).toBe(updatedUrl);
    dispatchAndVerifyStopped(button, 'click', elSafe);
    expect(harness.openUrls).toEqual([
      { url: safeUrl, nodeId: safeNodeId },
      { url: updatedUrl, nodeId: safeNodeId },
    ]);

    const elMail = doc.createElement('div');
    descriptor.mount(asWidgetElement(elMail), mailNodeId, reader);
    const mailButton = elMail.childAt(0).childAt(1);
    dispatchAndVerifyStopped(mailButton, 'click', elMail);
    expect(harness.openUrls).toHaveLength(3);
    expect(harness.openUrls[2]).toEqual({
      url: mailUrl,
      nodeId: mailNodeId,
    });

    const elUnsafe = doc.createElement('div');
    descriptor.mount(asWidgetElement(elUnsafe), unsafeNodeId, reader);
    const unsafeRoot = elUnsafe.childAt(0);
    expect(unsafeRoot.childAt(0).textContent).toBe(unsafeUrl);
    const unsafeButton = unsafeRoot.childAt(1);
    dispatchAndVerifyStopped(unsafeButton, 'click', elUnsafe);
    expect(harness.openUrls).toHaveLength(3);

    const elData = doc.createElement('div');
    descriptor.mount(asWidgetElement(elData), dataNodeId, reader);
    const dataButton = elData.childAt(0).childAt(1);
    dispatchAndVerifyStopped(dataButton, 'click', elData);
    expect(harness.openUrls).toHaveLength(3);

    expect(button.listenerCount()).toBe(3);
    expect(button.listenerCount('click')).toBe(1);

    descriptor.unmount(asWidgetElement(elSafe));
    descriptor.unmount(asWidgetElement(elMail));
    descriptor.unmount(asWidgetElement(elUnsafe));
    descriptor.unmount(asWidgetElement(elData));
    expect(elSafe.children).toHaveLength(0);
    expect(elMail.children).toHaveLength(0);
    expect(elUnsafe.children).toHaveLength(0);
    expect(elData.children).toHaveLength(0);
    expect(button.listenerCount()).toBe(0);
    expect(mailButton.listenerCount()).toBe(0);
    expect(unsafeButton.listenerCount()).toBe(0);
    expect(dataButton.listenerCount()).toBe(0);
    expect(text.listenerCount()).toBe(0);

    const afterUnmount = new MockEvent('click', { bubbles: true });
    button.dispatchEvent(afterUnmount);
    expect(harness.openUrls).toHaveLength(3);
    expect(afterUnmount.propagationStopped).toBe(false);
  });

  it('multiline widget previews line counts, calls onOpenMultiline on click, and cleans up', () => {
    const store = createJsonDocStore({
      notes: 'line one\nline two\nline three',
      single: 'just one line',
    });
    const reader = store.reader;
    const notesNodeId = findNodeAt(reader, '/notes');
    const singleNodeId = findNodeAt(reader, '/single');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        notesNodeId,
        makeEvaluated('/notes', { uiHint: { widget: 'multiline' } }),
      ],
      [
        singleNodeId,
        makeEvaluated('/single', { uiHint: { widget: 'multiline' } }),
      ],
    ]);
    const harness = createWidgetCallbacks(evaluatedByNode);
    const slots = createJsonAtomicWidgetSlots(harness.callbacks);
    const descriptor = requireSlot(slots, JSON_WIDGET_MULTILINE);
    const doc = new MockDocument();

    const elMulti = doc.createElement('div');
    descriptor.mount(asWidgetElement(elMulti), notesNodeId, reader);
    const rootMulti = elMulti.childAt(0);
    expect(rootMulti.className).toBe(
      'tt-json-widget tt-json-widget-multiline',
    );
    expect(rootMulti.children).toHaveLength(2);
    const preview = rootMulti.childAt(0);
    const expand = rootMulti.childAt(1);
    expect(preview.className).toBe('tt-json-multiline-preview');
    expect(preview.textContent).toBe(
      'line one↵line two↵line three (3 lines)',
    );
    expect(expand.tagName).toBe('BUTTON');
    expect(expand.className).toBe('tt-json-multiline-expand');
    expect(expand.type).toBe('button');
    expect(expand.textContent).toBe('⤢');

    descriptor.update(asWidgetElement(elMulti), notesNodeId, reader);
    expect(elMulti.childAt(0)).toBe(rootMulti);
    expect(rootMulti.childAt(0)).toBe(preview);
    expect(rootMulti.childAt(1)).toBe(expand);
    expect(preview.textContent).toBe(
      'line one↵line two↵line three (3 lines)',
    );

    dispatchAndVerifyStopped(expand, 'click', elMulti);
    expect(harness.openMultiline).toEqual([notesNodeId]);
    assertStopsOnEvents(expand, ['pointerdown', 'mousedown'], elMulti);

    setScalar(
      store,
      notesNodeId,
      encodeJsonStringLiteral('alpha\nbeta'),
      ScalarSubKind.String,
    );
    descriptor.update(asWidgetElement(elMulti), notesNodeId, reader);
    expect(preview.textContent).toBe('alpha↵beta (2 lines)');

    const elSingle = doc.createElement('div');
    descriptor.mount(asWidgetElement(elSingle), singleNodeId, reader);
    const rootSingle = elSingle.childAt(0);
    const previewSingle = rootSingle.childAt(0);
    const expandSingle = rootSingle.childAt(1);
    expect(previewSingle.textContent).toBe('just one line');
    dispatchAndVerifyStopped(expandSingle, 'click', elSingle);
    expect(harness.openMultiline).toEqual([notesNodeId, singleNodeId]);

    expect(expand.listenerCount()).toBe(3);
    expect(expand.listenerCount('click')).toBe(1);
    expect(preview.listenerCount()).toBe(0);

    descriptor.unmount(asWidgetElement(elMulti));
    descriptor.unmount(asWidgetElement(elSingle));
    expect(elMulti.children).toHaveLength(0);
    expect(elSingle.children).toHaveLength(0);
    expect(expand.listenerCount()).toBe(0);
    expect(expandSingle.listenerCount()).toBe(0);
    expect(preview.listenerCount()).toBe(0);
    expect(previewSingle.listenerCount()).toBe(0);

    const afterUnmount = new MockEvent('click', { bubbles: true });
    expand.dispatchEvent(afterUnmount);
    expect(harness.openMultiline).toHaveLength(2);
    expect(afterUnmount.propagationStopped).toBe(false);
  });
});
