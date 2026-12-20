import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CommandFacet,
  Context,
  DocReader,
  DocStore,
  DocStoreKey,
  FacetRegistry,
  FacetRegistryKey,
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  I18nRegistry,
  I18nRegistryKey,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  WorkbenchServiceKey,
  createServiceKey,
  signal,
  type ExtensionHostElement,
  type ExtensionNotifyOptions,
  type ExtensionSidebarPanel,
  type ExtensionStatusBarItem,
  type NodeId,
  type SemanticSelection,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import defaultExtension, {
  JSON_STATS_I18N_EN,
  JSON_STATS_I18N_ZH,
  computeDocumentStats,
  createJsonStatsExtension,
  formatBytesCompact,
  jsonStatsPluginExtension,
  type DocumentStats,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Tape builder helpers
// ---------------------------------------------------------------------------

class TestDoc {
  readonly builder = new TapeBuilder();
  readonly keys = new KeyInternTable();
  readonly rootId: NodeId;

  constructor(rootKind: 'object' | 'array' | 'none' = 'object') {
    if (rootKind === 'object') {
      this.rootId = this.builder.addContainer(NodeKind.Mapping, 0, 0);
    } else if (rootKind === 'array') {
      this.rootId = this.builder.addContainer(NodeKind.Sequence, 0, 0);
    } else {
      this.rootId = NONE_ID;
    }
  }

  object(): NodeId {
    return this.builder.addContainer(NodeKind.Mapping, 0, 0);
  }

  array(): NodeId {
    return this.builder.addContainer(NodeKind.Sequence, 0, 0);
  }

  scalar(subKind: ScalarSubKind, flags = 0): NodeId {
    return this.builder.addScalar(subKind, 0, 0, flags);
  }

  error(flags = FLAG_HAS_ERROR): NodeId {
    return this.builder.allocNode(NodeKind.Error, 0, flags, 0, 0, 0);
  }

  pair(
    parentId: NodeId,
    key: string,
    valueId: NodeId,
    keyFlags = 0,
  ): NodeId {
    const keyId = this.builder.addKey(
      this.keys.intern(key),
      0,
      0,
      keyFlags,
    );
    this.builder.appendChild(parentId, keyId);
    this.builder.appendChild(parentId, valueId);
    return keyId;
  }

  key(parentId: NodeId, key: string, keyFlags = 0): NodeId {
    const keyId = this.builder.addKey(
      this.keys.intern(key),
      0,
      0,
      keyFlags,
    );
    this.builder.appendChild(parentId, keyId);
    return keyId;
  }

  item(parentId: NodeId, valueId: NodeId): NodeId {
    this.builder.appendChild(parentId, valueId);
    return valueId;
  }

  finish(sourceText?: string): {
    readonly store: DocStore;
    readonly reader: DocReader;
    readonly rootId: NodeId;
  } {
    const finished = this.builder.finish(
      this.rootId === NONE_ID ? 0 : this.rootId,
    );
    const sourceBytes =
      sourceText !== undefined
        ? new TextEncoder().encode(sourceText)
        : new Uint8Array(0);
    const store = DocStore.fromTape(
      finished.tape,
      finished.rootId,
      sourceBytes,
      this.keys,
    );
    return {
      store,
      reader: store.reader,
      rootId: finished.rootId,
    };
  }
}

describe('formatBytesCompact', () => {
  it('formats bytes, kilobytes, and megabytes with compact units', () => {
    expect(formatBytesCompact(0)).toBe('0 B');
    expect(formatBytesCompact(1023)).toBe('1023 B');
    expect(formatBytesCompact(1024)).toBe('1.0 KB');
    expect(formatBytesCompact(1536)).toBe('1.5 KB');
    expect(formatBytesCompact(1024 * 1024 - 1)).toBe('1024.0 KB');
    expect(formatBytesCompact(1024 * 1024)).toBe('1.00 MB');
    expect(formatBytesCompact(1.5 * 1024 * 1024)).toBe('1.50 MB');
  });
});

describe('computeDocumentStats', () => {
  it('returns zeroed stats for empty and missing roots', () => {
    const empty = computeDocumentStats(
      new DocReader({ tape: new Uint32Array(0), rootId: NONE_ID }),
    );
    expect(empty).toEqual({
      totalNodes: 0,
      maxDepth: 0,
      estimatedBytes: 0,
      typeCounts: {
        object: 0,
        array: 0,
        string: 0,
        number: 0,
        bigint: 0,
        boolean: 0,
        null: 0,
        error: 0,
      },
      depthHistogram: [],
      topSubtrees: [],
      duplicateKeys: [],
      emptyContainers: [],
    });

    const d = new TestDoc('object');
    d.pair(d.rootId, 'x', d.scalar(ScalarSubKind.Number));
    const finished = d.finish('{"x":1}');
    const missingRootReader = new DocReader({
      tape: finished.store.reader.baseTape,
      rootId: 999_999,
      sourceBytes: finished.store.reader.sourceBytes,
      keys: finished.store.reader.keys,
    });
    const missing = computeDocumentStats(missingRootReader);
    expect(missing.totalNodes).toBe(0);
    expect(missing.estimatedBytes).toBe(0);
    expect(missing.depthHistogram).toEqual([]);
  });

  it('counts all eight semantic type buckets, skips key nodes, and reports depth histogram', () => {
    const d = new TestDoc('object');
    const nestedObj = d.object();
    d.pair(d.rootId, 'obj', nestedObj);

    const arr = d.array();
    d.pair(d.rootId, 'arr', arr);
    d.item(arr, d.scalar(ScalarSubKind.String));
    d.item(arr, d.scalar(ScalarSubKind.Number));
    d.item(arr, d.scalar(ScalarSubKind.BoolTrue));
    d.item(arr, d.scalar(ScalarSubKind.BoolFalse));
    d.item(arr, d.scalar(ScalarSubKind.Null));
    d.item(arr, d.scalar(ScalarSubKind.BigInt));
    d.item(arr, d.scalar(ScalarSubKind.Custom));

    d.pair(d.rootId, 'str', d.scalar(ScalarSubKind.String));
    d.pair(d.rootId, 'num', d.scalar(ScalarSubKind.Number));
    d.pair(d.rootId, 'big', d.scalar(ScalarSubKind.BigInt));
    d.pair(
      d.rootId,
      'flagBool',
      d.scalar(ScalarSubKind.Number, FLAG_HAS_ERROR),
    );
    d.pair(d.rootId, 'err', d.error(0));
    d.pair(d.rootId, 'null', d.scalar(ScalarSubKind.Null));
    d.pair(d.rootId, 'bool', d.scalar(ScalarSubKind.BoolTrue));

    const finished = d.finish('{}');
    const stats = computeDocumentStats(finished.reader);

    expect(stats.typeCounts).toEqual({
      object: 2,
      array: 1,
      string: 3,
      number: 2,
      bigint: 2,
      boolean: 3,
      null: 2,
      error: 2,
    });
    const total = Object.values(stats.typeCounts).reduce((a, b) => a + b, 0);
    expect(stats.totalNodes).toBe(17);
    expect(stats.totalNodes).toBe(total);
    expect(stats.maxDepth).toBe(2);
    expect(stats.depthHistogram).toEqual([
      { depth: 0, count: 1 },
      { depth: 1, count: 9 },
      { depth: 2, count: 7 },
    ]);
    expect(stats.emptyContainers).toEqual([
      { nodeId: nestedObj, kind: 'object', path: '$.obj' },
    ]);
    expect(stats.estimatedBytes).toBe(2);
  });

  it('handles empty root containers with exact paths and byte counts', () => {
    const objDoc = new TestDoc('object').finish('{}');
    const objStats = computeDocumentStats(objDoc.reader);
    expect(objStats.totalNodes).toBe(1);
    expect(objStats.typeCounts.object).toBe(1);
    expect(objStats.maxDepth).toBe(0);
    expect(objStats.depthHistogram).toEqual([{ depth: 0, count: 1 }]);
    expect(objStats.emptyContainers).toEqual([
      { nodeId: objDoc.rootId, kind: 'object', path: '$' },
    ]);
    expect(objStats.topSubtrees).toEqual([]);
    expect(objStats.estimatedBytes).toBe(2);

    const arrDoc = new TestDoc('array').finish('[]');
    const arrStats = computeDocumentStats(arrDoc.reader);
    expect(arrStats.typeCounts.array).toBe(1);
    expect(arrStats.emptyContainers).toEqual([
      { nodeId: arrDoc.rootId, kind: 'array', path: '$' },
    ]);
    expect(arrStats.topSubtrees).toEqual([]);
    expect(arrStats.estimatedBytes).toBe(2);
  });

  it('reports duplicate keys from repeated names, key flags, and value flags with canonical paths', () => {
    const d = new TestDoc('object');
    d.pair(d.rootId, 'ok', d.scalar(ScalarSubKind.String));
    d.pair(d.rootId, 'dup', d.scalar(ScalarSubKind.Number));
    const secondOkKey = d.pair(
      d.rootId,
      'ok',
      d.scalar(ScalarSubKind.Number),
    );
    const flaggedKey = d.pair(
      d.rootId,
      'flagged',
      d.scalar(ScalarSubKind.String),
      FLAG_HAS_DUP_KEY,
    );
    d.pair(d.rootId, 'a b', d.scalar(ScalarSubKind.String));
    const secondSpacedKey = d.pair(
      d.rootId,
      'a b',
      d.scalar(ScalarSubKind.Number),
    );
    d.pair(d.rootId, '$x_1', d.scalar(ScalarSubKind.Null));
    const secondIdentifierKey = d.pair(
      d.rootId,
      '$x_1',
      d.scalar(ScalarSubKind.BoolTrue),
    );
    const valueFlagKey = d.pair(
      d.rootId,
      'valueFlag',
      d.scalar(ScalarSubKind.Number, FLAG_HAS_DUP_KEY),
    );

    const finished = d.finish('{}');
    const stats = computeDocumentStats(finished.reader);
    expect(stats.duplicateKeys).toEqual([
      { nodeId: secondOkKey, key: 'ok', path: '$.ok' },
      { nodeId: flaggedKey, key: 'flagged', path: '$.flagged' },
      { nodeId: secondSpacedKey, key: 'a b', path: '$["a b"]' },
      { nodeId: secondIdentifierKey, key: '$x_1', path: '$.$x_1' },
      { nodeId: valueFlagKey, key: 'valueFlag', path: '$.valueFlag' },
    ]);
    expect(stats.estimatedBytes).toBe(2);
  });

  it('lists nested empty containers in traversal order', () => {
    const d = new TestDoc('object');
    const emptyObj = d.object();
    const emptyArr = d.array();
    const nested = d.object();
    const innerArr = d.array();
    const innerObj = d.object();
    d.pair(d.rootId, 'emptyObj', emptyObj);
    d.pair(d.rootId, 'emptyArr', emptyArr);
    d.pair(d.rootId, 'nested', nested);
    d.pair(nested, 'innerArr', innerArr);
    d.pair(nested, 'innerObj', innerObj);
    d.pair(nested, 'nonEmpty', d.scalar(ScalarSubKind.String));

    const finished = d.finish('{}');
    const stats = computeDocumentStats(finished.reader);
    expect(stats.emptyContainers).toEqual([
      { nodeId: emptyObj, kind: 'object', path: '$.emptyObj' },
      { nodeId: emptyArr, kind: 'array', path: '$.emptyArr' },
      { nodeId: innerArr, kind: 'array', path: '$.nested.innerArr' },
      { nodeId: innerObj, kind: 'object', path: '$.nested.innerObj' },
    ]);
  });

  it('ranks top 5 non-root subtrees by descendants, childCount, then nodeId', () => {
    const d = new TestDoc('object');
    const c1 = d.array();
    const c2 = d.object();
    const c3 = d.array();
    const c4 = d.object();
    const nested = d.object();
    const c5 = d.array();
    const c6 = d.object();

    d.pair(d.rootId, 'c1', c1);
    d.pair(d.rootId, 'c2', c2);
    d.pair(d.rootId, 'c3', c3);
    d.pair(d.rootId, 'c4', c4);
    d.pair(d.rootId, 'c5', c5);
    d.pair(d.rootId, 'c6', c6);

    for (let i = 0; i < 5; i++) {
      d.item(c1, d.scalar(ScalarSubKind.Number));
    }
    for (const key of ['a', 'b']) {
      d.pair(c2, key, d.scalar(ScalarSubKind.Number));
    }
    d.item(c3, d.scalar(ScalarSubKind.Number));
    d.item(c3, d.scalar(ScalarSubKind.Number));
    d.pair(c4, 'x', nested);
    d.pair(nested, 'y', d.scalar(ScalarSubKind.String));
    d.item(c5, d.scalar(ScalarSubKind.Number));

    const finished = d.finish('{}');
    const stats = computeDocumentStats(finished.reader);
    expect(stats.topSubtrees).toEqual([
      {
        nodeId: c1,
        path: '$.c1',
        kind: 'array',
        descendantCount: 5,
        childCount: 5,
      },
      {
        nodeId: c2,
        path: '$.c2',
        kind: 'object',
        descendantCount: 2,
        childCount: 2,
      },
      {
        nodeId: c3,
        path: '$.c3',
        kind: 'array',
        descendantCount: 2,
        childCount: 2,
      },
      {
        nodeId: c4,
        path: '$.c4',
        kind: 'object',
        descendantCount: 2,
        childCount: 1,
      },
      {
        nodeId: nested,
        path: '$.c4.x',
        kind: 'object',
        descendantCount: 1,
        childCount: 1,
      },
    ]);
    expect(stats.topSubtrees.some((entry) => entry.nodeId === finished.rootId)).toBe(
      false,
    );
  });

  it('estimates bytes from unpatched spans and reflects overlay raw edits', () => {
    const d = new TestDoc('object');
    const num = d.scalar(ScalarSubKind.Number);
    const keyId = d.builder.addKey(d.keys.intern('n'), 1, 4);
    d.builder.appendChild(d.rootId, keyId);
    d.builder.appendChild(d.rootId, num);
    d.builder.setSpan(num, 6, 10);
    const sourceText = '{"n": 1234}';
    const finished = d.finish(sourceText);
    const bytes = new TextEncoder().encode(sourceText).byteLength;
    expect(computeDocumentStats(finished.reader).estimatedBytes).toBe(bytes);

    finished.store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId: num,
          value: '1234567890',
          subKind: ScalarSubKind.Number,
        },
      ],
      label: 'grow number',
    });
    // after patch, the raw override length (plus key/brace overhead) exceeds old value span
    const edited = computeDocumentStats(finished.store.reader);
    expect(edited.estimatedBytes).toBeGreaterThanOrEqual(10);
  });

  it('handles a deep 1,500-level chain iteratively without stack overflow', () => {
    const builder = new TapeBuilder();
    const keys = new KeyInternTable();
    const root = builder.addContainer(NodeKind.Mapping, 0, 0);
    let current = root;

    for (let level = 0; level < 1499; level++) {
      const next = builder.addContainer(NodeKind.Mapping, 0, 0);
      const keyId = builder.addKey(keys.intern('a'), 0, 0);
      builder.appendChild(current, keyId);
      builder.appendChild(current, next);
      current = next;
    }
    const leafKey = builder.addKey(keys.intern('leaf'), 0, 0);
    const leaf = builder.addScalar(ScalarSubKind.String, 0, 0);
    builder.appendChild(current, leafKey);
    builder.appendChild(current, leaf);

    const finished = builder.finish(root);
    const reader = new DocReader({
      tape: finished.tape,
      rootId: finished.rootId,
      keys,
    });
    const stats = computeDocumentStats(reader);
    expect(stats.totalNodes).toBe(1501);
    expect(stats.maxDepth).toBe(1500);
    expect(stats.typeCounts.object).toBe(1500);
    expect(stats.typeCounts.string).toBe(1);
    expect(stats.depthHistogram).toHaveLength(1501);
    expect(stats.depthHistogram[1500]).toEqual({ depth: 1500, count: 1 });
    expect(stats.duplicateKeys).toEqual([]);
    expect(stats.emptyContainers).toEqual([]);
    expect(stats.topSubtrees[0]).toEqual({
      nodeId: 1,
      path: '$.a',
      kind: 'object',
      descendantCount: 1499,
      childCount: 1,
    });
  });

  it('handles a wide tree of 12,001 nodes iteratively without stack overflow', () => {
    const builder = new TapeBuilder();
    const keys = new KeyInternTable();
    const root = builder.addContainer(NodeKind.Sequence, 0, 0);
    for (let i = 0; i < 12_000; i++) {
      const child = builder.addScalar(ScalarSubKind.Number, 0, 0);
      builder.appendChild(root, child);
    }
    const finished = builder.finish(root);
    const reader = new DocReader({
      tape: finished.tape,
      rootId: finished.rootId,
      keys,
    });
    const stats = computeDocumentStats(reader);
    expect(stats.totalNodes).toBe(12_001);
    expect(stats.typeCounts.array).toBe(1);
    expect(stats.typeCounts.number).toBe(12_000);
    expect(stats.maxDepth).toBe(1);
    expect(stats.depthHistogram).toEqual([
      { depth: 0, count: 1 },
      { depth: 1, count: 12_000 },
    ]);
    expect(stats.emptyContainers).toEqual([]);
    expect(stats.topSubtrees).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Lightweight Node DOM mock for sidebar panel tests
// ---------------------------------------------------------------------------

interface MockEvent {
  readonly type: string;
  readonly target: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

type MockListener = (event: MockEvent) => void;

class MockElement {
  readonly tagName: string;
  readonly ownerDocument: MockDocument;
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, MockListener[]>();
  className = '';
  private _textContent = '';
  private _innerHTML = '';

  constructor(tagName: string, ownerDocument: MockDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return (
      this._textContent +
      this.children.map((child) => child.textContent).join('')
    );
  }

  set textContent(value: string) {
    this._textContent = value;
    this.children = [];
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(value: string) {
    this._innerHTML = value;
    if (value === '') {
      this._textContent = '';
      this.children = [];
    }
  }

  appendChild(child: MockElement): MockElement {
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: Array<MockElement | string>): void {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this._textContent = '';
    for (const node of nodes) {
      if (typeof node === 'string') this._textContent += node;
      else this.appendChild(node);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'class') this.className = String(value);
  }

  getAttribute(name: string): string | null {
    const value = this.attributes.get(name);
    return value === undefined ? null : value;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, listener: MockListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: MockListener): void {
    const list = this.listeners.get(type);
    if (list === undefined) return;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) this.listeners.delete(type);
  }

  click(): void {
    const list = [...(this.listeners.get('click') ?? [])];
    for (const listener of list) {
      listener({
        type: 'click',
        target: this,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  }

  activeListenerCount(): number {
    let total = 0;
    for (const list of this.listeners.values()) total += list.length;
    return total;
  }
}

class MockDocument {
  createElement(tagName: string): MockElement {
    return new MockElement(tagName, this);
  }
}

const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'document',
);

function installMockDocument(doc: MockDocument): void {
  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });
}

function restoreMockDocument(): void {
  if (originalDocumentDescriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'document');
  } else {
    Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
  }
}

function descendants(root: MockElement): MockElement[] {
  const out: MockElement[] = [];
  const queue: MockElement[] = [root];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    if (node !== root) out.push(node);
    for (const child of node.children) queue.push(child);
  }
  return out;
}

function byClass(root: MockElement, className: string): MockElement[] {
  return descendants(root).filter((node) =>
    node.className.split(/\s+/).includes(className),
  );
}

function byTag(root: MockElement, tagName: string): MockElement[] {
  const upper = tagName.toUpperCase();
  return descendants(root).filter((node) => node.tagName === upper);
}

function byAttribute(root: MockElement, attr: string): MockElement[] {
  return descendants(root).filter((node) => node.getAttribute(attr) !== null);
}

// ---------------------------------------------------------------------------
// Extension host harness
// ---------------------------------------------------------------------------

interface TestUiHost {
  registerSidebarPanel(panel: ExtensionSidebarPanel): () => void;
  registerStatusItem(item: ExtensionStatusBarItem): () => void;
  notify(message: string, opts?: ExtensionNotifyOptions): void;
  setSidebarOpen?(open: boolean): void;
}

const TestUiHostKey = createServiceKey<TestUiHost>('typetree.ui');

interface HostHarness {
  readonly rootCtx: Context;
  readonly facets: FacetRegistry;
  readonly i18n: I18nRegistry;
  readonly storeSignal: ReturnType<typeof signal<DocStore>>;
  readonly revSignal: ReturnType<typeof signal<number>>;
  readonly jumped: NodeId[];
  readonly panels: Map<string, ExtensionSidebarPanel>;
  readonly statusItems: Map<string, ExtensionStatusBarItem>;
  readonly notifications: Array<{ message: string; opts?: ExtensionNotifyOptions }>;
  readonly sidebarOpen: boolean[];
  readonly uiHost: TestUiHost;
}

function createHost(initialStore: DocStore): HostHarness {
  const rootCtx = new Context('json-stats-test');
  const facets = new FacetRegistry(rootCtx);
  const i18n = new I18nRegistry('en-US');
  rootCtx.provideService(FacetRegistryKey, facets);
  rootCtx.provideService(I18nRegistryKey, i18n);
  rootCtx.provideService(DocStoreKey, initialStore);

  const storeSignal = signal<DocStore>(initialStore);
  const revSignal = signal(0);
  const selectionSignal = signal<SemanticSelection | null>(null);
  const fileNameSignal = signal('data.json');
  const activeCodecSignal = signal('typetree.codec.json');
  const jumped: NodeId[] = [];

  const workbench: WorkbenchService = {
    store: storeSignal,
    rev: revSignal,
    selection: selectionSignal,
    fileName: fileNameSignal,
    activeCodecId: activeCodecSignal,
    loadDocumentBytes() {},
    exportDocumentBytes() {
      return new Uint8Array(0);
    },
    jumpToNode(nodeId) {
      jumped.push(nodeId);
    },
    setViewMode() {},
  };
  rootCtx.provideService(WorkbenchServiceKey, workbench);

  const panels = new Map<string, ExtensionSidebarPanel>();
  const statusItems = new Map<string, ExtensionStatusBarItem>();
  const notifications: Array<{
    message: string;
    opts?: ExtensionNotifyOptions;
  }> = [];
  const sidebarOpen: boolean[] = [];

  const uiHost: TestUiHost = {
    registerSidebarPanel(panel) {
      panels.set(panel.id, panel);
      return () => {
        if (panels.get(panel.id) === panel) panels.delete(panel.id);
      };
    },
    registerStatusItem(item) {
      statusItems.set(item.id, item);
      return () => {
        if (statusItems.get(item.id) === item) statusItems.delete(item.id);
      };
    },
    notify(message, opts) {
      notifications.push(opts === undefined ? { message } : { message, opts });
    },
    setSidebarOpen(open) {
      sidebarOpen.push(open);
    },
  };
  rootCtx.provideService(TestUiHostKey, uiHost);

  return {
    rootCtx,
    facets,
    i18n,
    storeSignal,
    revSignal,
    jumped,
    panels,
    statusItems,
    notifications,
    sidebarOpen,
    uiHost,
  };
}

interface FixtureDoc {
  readonly store: DocStore;
  readonly rootId: NodeId;
  readonly duplicateKeyNodeId: NodeId;
  readonly emptyObjectId: NodeId;
  readonly emptyArrayId: NodeId;
}

function buildFixtureDoc(): FixtureDoc {
  const d = new TestDoc('object');
  const users = d.array();
  d.pair(d.rootId, 'users', users);
  for (let i = 0; i < 3; i++) {
    const user = d.object();
    d.pair(user, 'name', d.scalar(ScalarSubKind.String));
    d.pair(user, 'age', d.scalar(ScalarSubKind.Number));
    d.pair(
      user,
      'active',
      d.scalar(i % 2 === 0 ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse),
    );
    d.item(users, user);
  }
  const deep = d.object();
  d.pair(d.rootId, 'deep', deep);
  const deeper = d.object();
  d.pair(deep, 'level', deeper);
  const items = d.array();
  d.pair(deeper, 'items', items);
  d.item(items, d.scalar(ScalarSubKind.Null));
  d.item(items, d.scalar(ScalarSubKind.BigInt));

  const emptyObj = d.object();
  d.pair(d.rootId, 'emptyObj', emptyObj);
  const emptyArr = d.array();
  d.pair(d.rootId, 'emptyArr', emptyArr);

  d.pair(d.rootId, 'ok', d.scalar(ScalarSubKind.String));
  const dupKey = d.pair(
    d.rootId,
    'ok',
    d.scalar(ScalarSubKind.Number),
    FLAG_HAS_DUP_KEY,
  );
  d.pair(d.rootId, 'err', d.error(FLAG_HAS_ERROR));
  d.pair(d.rootId, 'editable', d.scalar(ScalarSubKind.Number));

  const finished = d.finish('{"users":[]}');
  return {
    store: finished.store,
    rootId: finished.rootId,
    duplicateKeyNodeId: dupKey,
    emptyObjectId: emptyObj,
    emptyArrayId: emptyArr,
  };
}

function findRootKeyIndex(store: DocStore, keyName: string): number {
  const children = [...store.reader.childrenOf(store.reader.rootId)];
  for (let i = 0; i < children.length; i += 2) {
    const keyId = children[i]!;
    if (store.reader.keyOf(keyId) === keyName) return i;
  }
  return -1;
}

describe('json-stats extension', () => {
  let mockDocument: MockDocument;

  beforeEach(() => {
    mockDocument = new MockDocument();
    installMockDocument(mockDocument);
  });

  afterEach(() => {
    restoreMockDocument();
  });

  it('exports expected extension identity and i18n dictionaries', () => {
    expect(createJsonStatsExtension().id).toBe('@typetree/plugin-json-stats');
    expect(createJsonStatsExtension().version).toBe('2.0.0-alpha.0');
    expect(jsonStatsPluginExtension.id).toBe('@typetree/plugin-json-stats');
    expect(defaultExtension).toBe(jsonStatsPluginExtension);
    expect(JSON_STATS_I18N_EN['jsonStats.command.showSummary']).toBe(
      'Show Document Statistics',
    );
    expect(JSON_STATS_I18N_ZH['jsonStats.command.showSummary']).toBe(
      '显示文档统计',
    );
  });

  it('mounts live status pill, panel, commands, and i18n with accurate stats', () => {
    const fixture = buildFixtureDoc();
    const host = createHost(fixture.store);
    const mounted = createJsonStatsExtension().mount(host.rootCtx);
    const stats = computeDocumentStats(fixture.store.reader);

    expect(mounted.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 2,
      panels: 1,
      statusItems: 1,
    });

    // Status pill
    const statusItem = host.statusItems.get('json-stats.summary');
    expect(statusItem).toBeDefined();
    expect(statusItem?.align).toBe('right');
    expect(statusItem?.order).toBe(30);
    expect(statusItem?.icon).toBe('table');
    expect(statusItem?.text).toBe(`${stats.totalNodes}n · d${stats.maxDepth}`);
    expect(statusItem?.title).toContain(`${stats.totalNodes} nodes`);
    expect(statusItem?.hue).toBe('amber');

    // Panel registration
    const panel = host.panels.get('json-stats');
    expect(panel).toBeDefined();
    expect(panel?.title).toBe('Doc Stats');
    expect(panel?.icon).toBe('table');
    expect(panel?.order).toBe(50);
    expect(typeof panel?.mount).toBe('function');

    // I18n
    expect(host.i18n.t('jsonStats.command.showSummary')).toBe(
      JSON_STATS_I18N_EN['jsonStats.command.showSummary'],
    );
    host.i18n.setLocale('zh-CN');
    expect(host.i18n.t('jsonStats.command.showSummary')).toBe(
      JSON_STATS_I18N_ZH['jsonStats.command.showSummary'],
    );
    host.i18n.setLocale('en-US');

    // Mount panel DOM
    const container = mockDocument.createElement('div');
    const disposePanel = panel?.mount?.(
      container as unknown as ExtensionHostElement,
    );
    expect(typeof disposePanel).toBe('function');

    const styleEl = byTag(container, 'style')[0];
    expect(styleEl).toBeDefined();
    const css = styleEl?.textContent ?? '';
    expect(css).toContain('box-shadow: none');
    const shadowValues = [...css.matchAll(/box-shadow:\s*([^;]+)/g)].map(
      (match) => (match[1] ?? '').trim(),
    );
    expect(shadowValues.length).toBeGreaterThan(0);
    expect(shadowValues.every((value) => value === 'none')).toBe(true);
    expect(css).toContain('border-radius: var(--tt-radius, 2px)');
    expect(css).toContain('1px solid var(--tt-border)');
    expect(css).toContain('var(--tt-font-mono, ui-monospace, monospace)');
    expect(css).toContain('font-variant-numeric: tabular-nums');
    expect(css).toContain('font-size: 11px');
    expect(css).toContain('gap: 1px');
    expect(css).toContain('height: 4px');
    expect(css).toContain('--tt-bg-panel, var(--tt-bg)');
    expect(css).toContain('--tt-bg-elevated');
    expect(css).toContain('--tt-bg-sunken');
    expect(css).toContain('--tt-bg-hover');
    expect(css).toContain('--tt-fg-bright');
    expect(css).toContain('--tt-fg-muted');
    for (const hue of ['blue', 'purple', 'green', 'amber', 'cyan', 'red']) {
      expect(css).toContain(`--tt-hue-${hue}-fg`);
    }
    expect(css.startsWith('\n.tt-json-stats')).toBe(true);

    const root = byClass(container, 'tt-json-stats')[0];
    expect(root).toBeDefined();
    if (root === undefined) throw new Error('panel root missing');

    const panelElements = descendants(container);
    expect(panelElements.some((node) => node.tagName === 'SELECT')).toBe(false);
    expect(panelElements.some((node) => node.tagName === 'INPUT')).toBe(false);

    // 3-metric strip
    const metrics = byAttribute(root, 'data-metric');
    expect(metrics).toHaveLength(3);
    const metricText = (key: string): string =>
      metrics.find((node) => node.getAttribute('data-metric') === key)
        ?.textContent ?? '';
    expect(metricText('nodes')).toContain('Nodes');
    expect(metricText('nodes')).toContain(String(stats.totalNodes));
    expect(metricText('maxDepth')).toContain('Max Depth');
    expect(metricText('maxDepth')).toContain(String(stats.maxDepth));
    expect(metricText('estimatedBytes')).toContain('Est. Size');
    expect(metricText('estimatedBytes')).toContain(
      formatBytesCompact(stats.estimatedBytes),
    );

    // Type distribution bar and legend
    const typeBar = byClass(root, 'tt-js-typebar')[0];
    expect(typeBar).toBeDefined();
    const displayCounts = [
      stats.typeCounts.object,
      stats.typeCounts.array,
      stats.typeCounts.string,
      stats.typeCounts.number + stats.typeCounts.bigint,
      stats.typeCounts.boolean,
      stats.typeCounts.null,
      stats.typeCounts.error,
    ];
    expect(typeBar?.children).toHaveLength(
      displayCounts.filter((count) => count > 0).length,
    );
    expect(
      typeBar?.children.find((node) => node.getAttribute('data-type') === 'number')
        ?.getAttribute('title'),
    ).toContain(String(stats.typeCounts.number + stats.typeCounts.bigint));
    expect(stats.typeCounts.error).toBeGreaterThan(0);
    const legendItems = byClass(root, 'tt-js-legend-item');
    const legendLabels = legendItems.map((item) =>
      item.children[0]?.textContent ?? '',
    );
    expect(legendLabels).toEqual(['Obj', 'Arr', 'Str', 'Num', 'Bool', 'Null', 'Err']);
    expect(
      legendItems.find((item) => item.getAttribute('data-legend') === 'error')
        ?.className,
    ).toContain('tt-js-hue-red');

    // Depth histogram
    const depthRows = byClass(root, 'tt-js-depth-row');
    expect(depthRows).toHaveLength(stats.depthHistogram.length);
    for (let i = 0; i < depthRows.length; i++) {
      const bucket = stats.depthHistogram[i]!;
      const row = depthRows[i]!;
      expect(row.getAttribute('data-depth')).toBe(String(bucket.depth));
      expect(row.textContent).toContain(`d${bucket.depth}`);
      expect(row.textContent).toContain(String(bucket.count));
    }

    // Top-5 subtrees
    expect(stats.topSubtrees.length).toBe(5);
    const subtreeButtons = byClass(root, 'tt-js-subtree');
    expect(subtreeButtons).toHaveLength(5);
    for (let i = 0; i < subtreeButtons.length; i++) {
      const entry = stats.topSubtrees[i]!;
      const button = subtreeButtons[i]!;
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('type')).toBe('button');
      expect(button.getAttribute('data-node-id')).toBe(String(entry.nodeId));
      expect(button.textContent).toContain(entry.kind === 'object' ? '{}' : '[]');
      expect(button.textContent).toContain(entry.path);
      expect(button.textContent).toContain(String(entry.descendantCount));
    }

    const firstSubtree = stats.topSubtrees[0]!;
    const firstSubtreeButton = subtreeButtons[0]!;
    expect(firstSubtreeButton.activeListenerCount()).toBeGreaterThan(0);
    firstSubtreeButton.click();
    expect(fixture.store.selection()).toEqual({
      type: 'nodes',
      anchorId: firstSubtree.nodeId,
      focusId: firstSubtree.nodeId,
      nodeIds: [firstSubtree.nodeId],
    });
    expect(host.jumped.at(-1)).toBe(firstSubtree.nodeId);

    // Audit section
    const auditSection = byClass(root, 'tt-js-audit')[0];
    expect(auditSection).toBeDefined();
    expect(auditSection?.textContent).toContain(
      `Duplicate Keys: ${stats.duplicateKeys.length}`,
    );
    expect(auditSection?.textContent).toContain(
      `Empty Containers: ${stats.emptyContainers.length}`,
    );
    const auditButtons = byAttribute(root, 'data-audit-node-id');
    expect(auditButtons).toHaveLength(
      stats.duplicateKeys.length + stats.emptyContainers.length,
    );
    const dupButton = auditButtons.find(
      (button) => button.getAttribute('data-audit-kind') === 'duplicate-key',
    );
    expect(dupButton).toBeDefined();
    expect(dupButton?.getAttribute('data-audit-node-id')).toBe(
      String(fixture.duplicateKeyNodeId),
    );
    dupButton?.click();
    expect(fixture.store.selection()).toEqual({
      type: 'nodes',
      anchorId: fixture.duplicateKeyNodeId,
      focusId: fixture.duplicateKeyNodeId,
      nodeIds: [fixture.duplicateKeyNodeId],
    });
    expect(host.jumped.at(-1)).toBe(fixture.duplicateKeyNodeId);

    const emptyButton = auditButtons.find(
      (button) => button.getAttribute('data-audit-kind') === 'empty-container',
    );
    expect(emptyButton).toBeDefined();
    const emptyNodeId = Number(emptyButton?.getAttribute('data-audit-node-id'));
    emptyButton?.click();
    expect(fixture.store.selection()).toEqual({
      type: 'nodes',
      anchorId: emptyNodeId,
      focusId: emptyNodeId,
      nodeIds: [emptyNodeId],
    });
    expect(host.jumped.at(-1)).toBe(emptyNodeId);

    // Show summary command notifies with fresh accurate summary
    const commands = host.facets.query(CommandFacet, NodeKind.None);
    expect(commands.map((cmd) => cmd.id).sort()).toEqual([
      'jsonStats.refresh',
      'jsonStats.showSummary',
    ]);
    const showCmd = commands.find((cmd) => cmd.id === 'jsonStats.showSummary');
    expect(showCmd?.titleKey).toBe('jsonStats.command.showSummary');
    expect(showCmd?.category).toBe('Stats');
    const notifBefore = host.notifications.length;
    showCmd?.execute({ ctx: mounted.context, store: fixture.store });
    expect(host.notifications.length).toBe(notifBefore + 1);
    const summaryMessage = host.notifications.at(-1)?.message ?? '';
    expect(summaryMessage).toContain(`${stats.totalNodes} nodes`);
    expect(summaryMessage).toContain(`max depth ${stats.maxDepth}`);
    expect(summaryMessage).toContain(
      formatBytesCompact(stats.estimatedBytes),
    );

    // Refresh command re-registers live status without leaking capability counts
    const refreshCmd = commands.find((cmd) => cmd.id === 'jsonStats.refresh');
    expect(refreshCmd?.titleKey).toBe('jsonStats.command.refresh');
    const statusBeforeRefresh = host.statusItems.get('json-stats.summary');
    refreshCmd?.execute({ ctx: mounted.context, store: fixture.store });
    expect(host.statusItems.size).toBe(1);
    expect(host.statusItems.get('json-stats.summary')).not.toBe(
      statusBeforeRefresh,
    );
    expect(mounted.capabilities.statusItems).toBe(1);

    // Status pill click opens sidebar and triggers summary
    const statusForClick = host.statusItems.get('json-stats.summary');
    const notifBeforeClick = host.notifications.length;
    statusForClick?.onClick?.();
    expect(host.sidebarOpen).toEqual([true]);
    expect(host.notifications.length).toBe(notifBeforeClick + 1);
    expect(host.statusItems.size).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);

    // Live update on store mutation
    const keyIndex = findRootKeyIndex(fixture.store, 'editable');
    expect(keyIndex).toBeGreaterThanOrEqual(0);
    const oldStatusText = host.statusItems.get('json-stats.summary')?.text;
    const oldButton = byClass(root, 'tt-js-subtree')[0]!;
    fixture.store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: fixture.rootId,
          index: keyIndex,
          deleteCount: 2,
          insert: [],
        },
      ],
      label: 'remove editable pair',
    });
    host.revSignal.set(fixture.store.rev);
    const updatedStats = computeDocumentStats(fixture.store.reader);
    expect(updatedStats.totalNodes).toBe(stats.totalNodes - 1);
    const updatedStatus = host.statusItems.get('json-stats.summary');
    expect(updatedStatus?.text).toBe(
      `${updatedStats.totalNodes}n · d${updatedStats.maxDepth}`,
    );
    expect(updatedStatus?.text).not.toBe(oldStatusText);
    expect(host.statusItems.size).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);
    const updatedMetrics = byAttribute(root, 'data-metric');
    expect(
      updatedMetrics.find((node) => node.getAttribute('data-metric') === 'nodes')
        ?.textContent,
    ).toContain(String(updatedStats.totalNodes));
    expect(oldButton.activeListenerCount()).toBe(0);

    // Dispose cleans everything with zero leaks
    const stillMountedContainer = container;
    mounted.dispose();
    expect(mounted.scope.disposed).toBe(true);
    expect(host.panels.size).toBe(0);
    expect(host.statusItems.size).toBe(0);
    expect(host.facets.query(CommandFacet, NodeKind.None)).toEqual([]);
    expect(host.i18n.t('jsonStats.command.showSummary')).toBe(
      'jsonStats.command.showSummary',
    );
    expect(mounted.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 0,
      panels: 0,
      statusItems: 0,
    });
    expect(stillMountedContainer.children).toHaveLength(0);
    expect(oldButton.activeListenerCount()).toBe(0);

    // Disposing panel again is harmless; further store mutations are ignored
    expect(() => disposePanel?.()).not.toThrow();
    const beforeNotify = host.notifications.length;
    fixture.store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.duplicateKeyNodeId,
          value: '"ok"',
        },
      ],
      label: 'post-dispose noop',
    });
    expect(host.notifications.length).toBe(beforeNotify);
    expect(host.statusItems.size).toBe(0);
  });

  it('updates status pill and panel when active store switches and unsubscribes old store', () => {
    const docA = new TestDoc('object');
    docA.pair(
      docA.rootId,
      'a',
      docA.scalar(ScalarSubKind.String),
    );
    const storeA = docA.finish('{"a":"x"}').store;

    const docB = new TestDoc('array');
    for (let i = 0; i < 4; i++) {
      docB.item(docB.rootId, docB.scalar(ScalarSubKind.Number));
    }
    const storeB = docB.finish('[1,2,3,4]').store;

    const host = createHost(storeA);
    const mounted = createJsonStatsExtension().mount(host.rootCtx);
    expect(host.statusItems.get('json-stats.summary')?.hue).toBe('neutral');
    expect(host.statusItems.get('json-stats.summary')?.text).toBe('2n · d1');

    const panel = host.panels.get('json-stats');
    const container = mockDocument.createElement('div');
    const disposePanel = panel?.mount?.(
      container as unknown as ExtensionHostElement,
    );
    const root = byClass(container, 'tt-json-stats')[0]!;

    host.storeSignal.set(storeB);
    host.revSignal.set(storeB.rev);
    const statsB = computeDocumentStats(storeB.reader);
    expect(host.statusItems.size).toBe(1);
    expect(host.statusItems.get('json-stats.summary')?.text).toBe(
      `${statsB.totalNodes}n · d${statsB.maxDepth}`,
    );
    expect(
      byAttribute(root, 'data-metric').find(
        (node) => node.getAttribute('data-metric') === 'nodes',
      )?.textContent,
    ).toContain(String(statsB.totalNodes));

    // Mutating the old store must not affect active stats/status.
    const textBefore = host.statusItems.get('json-stats.summary')?.text;
    storeA.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: docA.rootId,
          index: 0,
          deleteCount: 2,
          insert: [],
        },
      ],
      label: 'mutate old store',
    });
    expect(host.statusItems.get('json-stats.summary')?.text).toBe(textBefore);

    // Mutating the new active store does update.
    storeB.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: storeB.reader.rootId,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
      label: 'mutate active store',
    });
    expect(host.statusItems.get('json-stats.summary')?.text).toBe('4n · d1');

    mounted.dispose();
    expect(container.children).toHaveLength(0);
    expect(() => disposePanel?.()).not.toThrow();
  });

  it('caps audit rows at 20 per category and displays +N more notes', () => {
    const d = new TestDoc('object');
    const firstDupNodeIds: NodeId[] = [];
    for (let i = 0; i < 25; i++) {
      const keyId = d.pair(
        d.rootId,
        `dup${i}`,
        d.scalar(ScalarSubKind.String),
        FLAG_HAS_DUP_KEY,
      );
      firstDupNodeIds.push(keyId);
    }
    const emptyIds: NodeId[] = [];
    for (let i = 0; i < 22; i++) {
      const arrayId = d.array();
      d.pair(d.rootId, `empty${i}`, arrayId);
      emptyIds.push(arrayId);
    }
    const finished = d.finish('{}');
    const stats = computeDocumentStats(finished.reader);
    expect(stats.duplicateKeys).toHaveLength(25);
    expect(stats.emptyContainers).toHaveLength(22);

    const host = createHost(finished.store);
    const mounted = createJsonStatsExtension().mount(host.rootCtx);
    const panel = host.panels.get('json-stats');
    const container = mockDocument.createElement('div');
    panel?.mount?.(container as unknown as ExtensionHostElement);
    const root = byClass(container, 'tt-json-stats')[0]!;

    const auditButtons = byAttribute(root, 'data-audit-node-id');
    const dupButtons = auditButtons.filter(
      (button) => button.getAttribute('data-audit-kind') === 'duplicate-key',
    );
    const emptyButtons = auditButtons.filter(
      (button) => button.getAttribute('data-audit-kind') === 'empty-container',
    );
    expect(dupButtons).toHaveLength(20);
    expect(emptyButtons).toHaveLength(20);

    const moreNotes = byClass(root, 'tt-js-more').map((node) => node.textContent);
    expect(moreNotes).toEqual(['+5 more', '+2 more']);

    // Clicking a capped audit row still selects + jumps.
    const lastDupButton = dupButtons[19]!;
    lastDupButton.click();
    const expectedDupId = Number(lastDupButton.getAttribute('data-audit-node-id'));
    expect(expectedDupId).toBe(firstDupNodeIds[19]);
    expect(finished.store.selection()).toEqual({
      type: 'nodes',
      anchorId: expectedDupId,
      focusId: expectedDupId,
      nodeIds: [expectedDupId],
    });
    expect(host.jumped.at(-1)).toBe(expectedDupId);

    const lastEmptyButton = emptyButtons[19]!;
    lastEmptyButton.click();
    const expectedEmptyId = Number(
      lastEmptyButton.getAttribute('data-audit-node-id'),
    );
    expect(expectedEmptyId).toBe(emptyIds[19]);
    expect(host.jumped.at(-1)).toBe(expectedEmptyId);

    mounted.dispose();
  });

  it('uses neutral status hue without duplicates and mounts headless without I18nRegistry', () => {
    const d = new TestDoc('object');
    d.pair(d.rootId, 'plain', d.scalar(ScalarSubKind.String));
    const store = d.finish('{"plain":"ok"}').store;

    const rootCtx = new Context('headless-stats');
    const facets = new FacetRegistry(rootCtx);
    rootCtx.provideService(FacetRegistryKey, facets);
    rootCtx.provideService(DocStoreKey, store);

    const statusItems = new Map<string, ExtensionStatusBarItem>();
    const panels = new Map<string, ExtensionSidebarPanel>();
    const uiHost: TestUiHost = {
      registerSidebarPanel(panel) {
        panels.set(panel.id, panel);
        return () => {
          if (panels.get(panel.id) === panel) panels.delete(panel.id);
        };
      },
      registerStatusItem(item) {
        statusItems.set(item.id, item);
        return () => {
          if (statusItems.get(item.id) === item) statusItems.delete(item.id);
        };
      },
      notify() {},
    };
    rootCtx.provideService(TestUiHostKey, uiHost);

    const mounted = createJsonStatsExtension().mount(rootCtx);
    expect(statusItems.get('json-stats.summary')?.hue).toBe('neutral');
    expect(statusItems.get('json-stats.summary')?.text).toBe('2n · d1');
    expect(facets.query(CommandFacet, NodeKind.None)).toHaveLength(2);
    expect(panels.size).toBe(1);

    mounted.dispose();
    expect(statusItems.size).toBe(0);
    expect(panels.size).toBe(0);
    expect(facets.query(CommandFacet, NodeKind.None)).toEqual([]);
  });
});
