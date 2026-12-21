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
  UiShellHostKey,
  WorkbenchServiceKey,
  ensureWorkbenchExtensionHost,
  resolveLocalizedText,
  signal,
  type ExtensionHostElement,
  type ExtensionMenuItemDescriptor,
  type ExtensionNotifyOptions,
  type ExtensionStatusBarItem,
  type ExtensionStatusBarItemPatch,
  type ExtensionUiShellHost,
  type ExtensionViewDescriptor,
  type NodeId,
  type SemanticSelection,
  type ViewContainerDescriptor,
  type WorkbenchExtensionHost,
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

interface TestUiHost extends ExtensionUiShellHost {
  registerViewContainer(desc: ViewContainerDescriptor): () => void;
  registerView(desc: ExtensionViewDescriptor): () => void;
  registerMenuItem(desc: ExtensionMenuItemDescriptor): () => void;
  registerStatusItem(item: ExtensionStatusBarItem): () => void;
  updateStatusItem(
    id: string,
    patch: ExtensionStatusBarItemPatch,
    item?: ExtensionStatusBarItem,
  ): void;
  notify(message: string, opts?: ExtensionNotifyOptions): void;
  revealView?(viewId: string): void;
  setSidebarOpen?(open: boolean): void;
}

interface CreateHostOptions {
  readonly legacyReveal?: boolean;
  readonly locale?: string;
}

interface HostHarness {
  readonly rootCtx: Context;
  readonly facets: FacetRegistry;
  readonly i18n: I18nRegistry;
  readonly workbenchHost: WorkbenchExtensionHost;
  readonly storeSignal: ReturnType<typeof signal<DocStore>>;
  readonly revSignal: ReturnType<typeof signal<number>>;
  readonly jumped: NodeId[];
  readonly viewContainers: Map<string, ViewContainerDescriptor>;
  readonly views: Map<string, ExtensionViewDescriptor>;
  readonly menuItems: Map<string, ExtensionMenuItemDescriptor>;
  readonly statusItems: Map<string, ExtensionStatusBarItem>;
  readonly statusRegisterCalls: string[];
  readonly statusUpdates: Array<{
    id: string;
    patch: ExtensionStatusBarItemPatch;
    item?: ExtensionStatusBarItem;
  }>;
  readonly revealedViewIds: string[];
  readonly notifications: Array<{ message: string; opts?: ExtensionNotifyOptions }>;
  readonly sidebarOpen: boolean[];
  readonly uiHost: TestUiHost;
}

function createHost(
  initialStore: DocStore,
  options: CreateHostOptions = {},
): HostHarness {
  const rootCtx = new Context('json-stats-test');
  const facets = new FacetRegistry(rootCtx);
  const i18n = new I18nRegistry(options.locale ?? 'en-US');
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

  const viewContainers = new Map<string, ViewContainerDescriptor>();
  const views = new Map<string, ExtensionViewDescriptor>();
  const menuItems = new Map<string, ExtensionMenuItemDescriptor>();
  const statusItems = new Map<string, ExtensionStatusBarItem>();
  const statusRegisterCalls: string[] = [];
  const statusUpdates: Array<{
    id: string;
    patch: ExtensionStatusBarItemPatch;
    item?: ExtensionStatusBarItem;
  }> = [];
  const revealedViewIds: string[] = [];
  const notifications: Array<{
    message: string;
    opts?: ExtensionNotifyOptions;
  }> = [];
  const sidebarOpen: boolean[] = [];

  const uiHost: TestUiHost = {
    registerViewContainer(desc) {
      viewContainers.set(desc.id, desc);
      return () => {
        if (viewContainers.get(desc.id) === desc) viewContainers.delete(desc.id);
      };
    },
    registerView(desc) {
      views.set(desc.id, desc);
      return () => {
        if (views.get(desc.id) === desc) views.delete(desc.id);
      };
    },
    registerMenuItem(desc) {
      menuItems.set(desc.id, desc);
      return () => {
        if (menuItems.get(desc.id) === desc) menuItems.delete(desc.id);
      };
    },
    registerStatusItem(item) {
      statusRegisterCalls.push(item.id);
      statusItems.set(item.id, item);
      return () => {
        statusItems.delete(item.id);
      };
    },
    updateStatusItem(id, patch, item) {
      statusUpdates.push(
        item === undefined ? { id, patch } : { id, patch, item },
      );
      if (item !== undefined) {
        statusItems.set(id, item);
        return;
      }
      const existing = statusItems.get(id);
      if (existing !== undefined) {
        statusItems.set(id, { ...existing, ...patch, id: existing.id });
      }
    },
    notify(message, opts) {
      notifications.push(opts === undefined ? { message } : { message, opts });
    },
    ...(options.legacyReveal === true
      ? {
          setSidebarOpen(open: boolean) {
            sidebarOpen.push(open);
          },
        }
      : {
          revealView(viewId: string) {
            revealedViewIds.push(viewId);
          },
        }),
  };
  rootCtx.provideService(UiShellHostKey, uiHost);
  const workbenchHost = ensureWorkbenchExtensionHost(rootCtx);

  return {
    rootCtx,
    facets,
    i18n,
    workbenchHost,
    storeSignal,
    revSignal,
    jumped,
    viewContainers,
    views,
    menuItems,
    statusItems,
    statusRegisterCalls,
    statusUpdates,
    revealedViewIds,
    notifications,
    sidebarOpen,
    uiHost,
  };
}

function resolveMenuLabel(item: ExtensionMenuItemDescriptor | undefined): string {
  if (item === undefined) return '';
  return typeof item.label === 'function' ? item.label() : item.label;
}

interface FixtureDoc {
  readonly store: DocStore;
  readonly rootId: NodeId;
  readonly duplicateKeyNodeId: NodeId;
  readonly emptyObjectId: NodeId;
  readonly emptyArrayId: NodeId;
  readonly okValueId: NodeId;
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

  const okValue = d.scalar(ScalarSubKind.String);
  d.pair(d.rootId, 'ok', okValue);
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
    okValueId: okValue,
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
    expect(JSON_STATS_I18N_EN).toMatchObject({
      'jsonStats.command.showSummary': 'Show Document Statistics',
      'jsonStats.command.refresh': 'Refresh Document Statistics',
      'jsonStats.container.title': 'JSON Analytics',
      'jsonStats.panel.title': 'Document Statistics',
      'jsonStats.menu.analytics': 'JSON Analytics',
      'jsonStats.panel.nodes': 'Nodes',
      'jsonStats.panel.maxDepth': 'Max Depth',
      'jsonStats.panel.estimatedSize': 'Est. Size',
      'jsonStats.audit.title': 'Audit',
      'jsonStats.status.title': 'Document Statistics',
      'jsonStats.section.types': 'Type Distribution',
      'jsonStats.section.depth': 'Depth',
      'jsonStats.section.subtrees': 'Top Subtrees',
      'jsonStats.audit.duplicateKeys': 'Duplicate Keys',
      'jsonStats.audit.emptyContainers': 'Empty Containers',
      'jsonStats.empty.noNodes': 'No nodes',
      'jsonStats.empty.noSubtrees': 'No nested containers',
      'jsonStats.empty.noDuplicates': 'No duplicate keys',
      'jsonStats.empty.noEmptyContainers': 'No empty containers',
      'jsonStats.type.object': 'Obj',
      'jsonStats.type.array': 'Arr',
      'jsonStats.type.string': 'Str',
      'jsonStats.type.number': 'Num',
      'jsonStats.type.boolean': 'Bool',
      'jsonStats.type.null': 'Null',
      'jsonStats.type.error': 'Err',
      'jsonStats.audit.more': '+{count} more',
      'jsonStats.status.text': '{nodes}n · d{depth}',
      'jsonStats.status.tooltip':
        '{title}: {nodes} nodes, max depth {depth}, {size}',
      'jsonStats.notify.summary':
        'Doc Stats: {nodes} nodes · max depth {depth} · {size} · {dups} duplicate keys · {empty} empty containers',
      'jsonStats.fallback.summary':
        '{nodes} nodes · max depth {depth} · {size}',
    });
    expect(JSON_STATS_I18N_ZH).toMatchObject({
      'jsonStats.command.showSummary': '显示文档统计',
      'jsonStats.command.refresh': '刷新文档统计',
      'jsonStats.container.title': 'JSON 分析',
      'jsonStats.panel.title': '文档统计',
      'jsonStats.menu.analytics': 'JSON 分析',
      'jsonStats.panel.nodes': '节点',
      'jsonStats.panel.maxDepth': '最大深度',
      'jsonStats.panel.estimatedSize': '预估大小',
      'jsonStats.audit.title': '审计',
      'jsonStats.status.title': '文档统计',
      'jsonStats.section.types': '类型分布',
      'jsonStats.section.depth': '深度',
      'jsonStats.section.subtrees': '最大子树',
      'jsonStats.audit.duplicateKeys': '重复键',
      'jsonStats.audit.emptyContainers': '空容器',
      'jsonStats.empty.noNodes': '无节点',
      'jsonStats.empty.noSubtrees': '无嵌套容器',
      'jsonStats.empty.noDuplicates': '无重复键',
      'jsonStats.empty.noEmptyContainers': '无空容器',
      'jsonStats.type.object': '对象',
      'jsonStats.type.array': '数组',
      'jsonStats.type.string': '字符串',
      'jsonStats.type.number': '数字',
      'jsonStats.type.boolean': '布尔',
      'jsonStats.type.null': '空',
      'jsonStats.type.error': '错误',
      'jsonStats.audit.more': '另有 {count} 项',
      'jsonStats.status.text': '{nodes} 节点 · 深度 {depth}',
      'jsonStats.status.tooltip':
        '{title}：{nodes} 个节点，最大深度 {depth}，{size}',
      'jsonStats.notify.summary':
        '文档统计：{nodes} 个节点 · 最大深度 {depth} · {size} · {dups} 个重复键 · {empty} 个空容器',
      'jsonStats.fallback.summary':
        '{nodes} 个节点 · 最大深度 {depth} · {size}',
    });
  });

  it('registers analytics workbench contracts, updates status in place, and renders live panel', () => {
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

    // View container contract
    const containerDesc = host.viewContainers.get('analytics');
    expect(containerDesc).toBeDefined();
    if (containerDesc === undefined) throw new Error('container missing');
    expect(containerDesc.id).toBe('analytics');
    expect(typeof containerDesc.title).toBe('function');
    expect(resolveLocalizedText(containerDesc.title)).toBe('JSON Analytics');
    expect(containerDesc.icon).toBe('bar-chart');
    expect(containerDesc.location).toBe('sidebar');
    expect(containerDesc.order).toBe(30);
    expect(
      host.workbenchHost.viewContainers().map((container) => container.id),
    ).toContain('analytics');

    // View contract
    const viewDesc = host.views.get('json-stats.overview');
    expect(viewDesc).toBeDefined();
    if (viewDesc === undefined) throw new Error('view missing');
    expect(viewDesc.containerId).toBe('analytics');
    expect(typeof viewDesc.title).toBe('function');
    expect(resolveLocalizedText(viewDesc.title)).toBe('Document Statistics');
    expect(viewDesc?.icon).toBe('bar-chart');
    expect(viewDesc?.order).toBe(10);
    expect(viewDesc?.collapsible).toBe(true);
    expect(viewDesc?.defaultCollapsed).toBe(false);
    expect(viewDesc?.keepAlive).toBe(true);
    expect(typeof viewDesc?.mount).toBe('function');
    expect(
      host.workbenchHost
        .getViewsForContainer('analytics')
        .map((view) => view.id),
    ).toEqual(['json-stats.overview']);

    // View menu contribution
    const menu = host.menuItems.get('json-stats.view.analytics');
    expect(menu).toBeDefined();
    expect(menu?.location).toBe('menubar/view');
    expect(menu?.group).toBe('3_panels');
    expect(menu?.order).toBe(30);
    expect(menu?.icon).toBe('bar-chart');
    expect(resolveMenuLabel(menu)).toBe('JSON Analytics');
    expect(
      host.workbenchHost
        .getMenuItemsForLocation('menubar/view')
        .map((item) => item.id),
    ).toContain('json-stats.view.analytics');
    menu?.run?.();
    expect(host.revealedViewIds).toContain('json-stats.overview');
    expect(host.workbenchHost.lastRevealedViewId()).toBe(
      'json-stats.overview',
    );

    // Status pill registered once with the new contract
    const statusItem = host.statusItems.get('json-stats.summary');
    expect(statusItem).toBeDefined();
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(statusItem?.align).toBe('right');
    expect(statusItem?.order).toBe(30);
    expect(statusItem?.icon).toBe('bar-chart');
    expect(statusItem?.text).toBe(`${stats.totalNodes}n · d${stats.maxDepth}`);
    expect(statusItem?.title).toBe(
      `Document Statistics: ${stats.totalNodes} nodes, max depth ${
        stats.maxDepth
      }, ${formatBytesCompact(stats.estimatedBytes)}`,
    );
    expect(statusItem?.hue).toBe('amber');

    // I18n registry
    expect(host.i18n.t('jsonStats.command.showSummary')).toBe(
      JSON_STATS_I18N_EN['jsonStats.command.showSummary'],
    );
    expect(host.i18n.t('jsonStats.container.title')).toBe('JSON Analytics');

    // Mount panel DOM
    const container = mockDocument.createElement('div');
    const disposePanel = viewDesc?.mount(
      container as unknown as ExtensionHostElement,
    );
    expect(typeof disposePanel).toBe('function');

    const styleEl = byTag(container, 'style')[0];
    expect(styleEl).toBeDefined();
    const css = styleEl?.textContent ?? '';
    const rootRule =
      css.match(/\.tt-json-stats\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rootRule).toContain('border: 0');
    expect(rootRule).toContain('background: transparent');
    expect(rootRule).toContain('padding: 0');
    expect(rootRule).toContain('box-shadow: none');
    const shadowValues = [...css.matchAll(/box-shadow:\s*([^;]+)/g)].map(
      (match) => (match[1] ?? '').trim(),
    );
    expect(shadowValues.length).toBeGreaterThan(0);
    expect(shadowValues.every((value) => value === 'none')).toBe(true);
    expect(css).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))');
    expect(css).toContain('var(--tt-bg-surface, var(--tt-bg-sunken))');
    expect(css).toContain('var(--tt-bg-sunken)');
    expect(css).toContain('var(--tt-bg-hover)');
    expect(css).toContain('var(--tt-fg-bright)');
    expect(css).toContain('var(--tt-fg-muted)');
    expect(css).not.toContain('--tt-radius: 2px');
    expect(css).not.toContain('var(--tt-radius, 2px)');
    expect(css).not.toContain('--tt-radius');
    expect(css).toContain('border-radius: 0');
    expect(css).toContain(
      '1px solid var(--tt-accent, var(--tt-focus-ring, var(--tt-cursor-accent)))',
    );
    expect(css).toContain(':focus-visible');
    expect(css).toContain('text-overflow: ellipsis');
    expect(css).toContain('border-bottom: 1px solid var(--tt-border)');
    expect(css).toContain('height: 20px');
    expect(css).toContain('height: 4px');
    expect(css).toContain('gap: 1px');
    expect(css).toContain('padding: 4px 6px');
    expect(css).toContain('padding: 6px 8px');
    expect(css).toContain('padding: 0 4px');
    expect(css).toContain('.tt-pane-grid');
    expect(css).toContain('.tt-pane-stat');
    expect(css).toContain('.tt-pane-section');
    expect(css).toContain('.tt-pane-section:last-child');
    expect(css).toContain('.tt-pane-row');
    expect(css).toContain('var(--tt-font-mono, ui-monospace, monospace)');
    expect(css).toContain('font-variant-numeric: tabular-nums');
    expect(css).toContain('font-size: 11px');
    expect(css).toContain('.tt-js-typebar');
    expect(css).toContain('.tt-js-depth-track');
    expect(css).toContain('.tt-js-depth-bar');
    for (const hue of ['blue', 'purple', 'green', 'amber', 'cyan', 'red']) {
      expect(css).toContain(`--tt-hue-${hue}-fg`);
    }

    const root = byClass(container, 'tt-json-stats')[0];
    expect(root).toBeDefined();
    if (root === undefined) throw new Error('panel root missing');
    expect(root.className).toBe('tt-pane-root tt-json-stats');

    const panelElements = descendants(container);
    expect(panelElements.some((node) => node.tagName === 'SELECT')).toBe(false);
    expect(panelElements.some((node) => node.tagName === 'INPUT')).toBe(false);
    expect(byClass(root, 'tt-pane-grid')[0]?.className).toBe(
      'tt-pane-grid tt-js-metrics',
    );
    expect(
      byClass(root, 'tt-pane-stat').every((node) =>
        node.className.split(/\s+/).includes('tt-js-metric'),
      ),
    ).toBe(true);
    expect(
      byClass(root, 'tt-pane-section').every((node) =>
        node.className.split(/\s+/).includes('tt-js-section'),
      ),
    ).toBe(true);
    expect(
      byClass(root, 'tt-pane-row').every((node) =>
        node.className.split(/\s+/).includes('tt-js-row'),
      ),
    ).toBe(true);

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

    // Commands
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

    // Refresh updates status in place without re-registering
    const refreshCmd = commands.find((cmd) => cmd.id === 'jsonStats.refresh');
    expect(refreshCmd?.titleKey).toBe('jsonStats.command.refresh');
    const updatesBeforeRefresh = host.statusUpdates.length;
    refreshCmd?.execute({ ctx: mounted.context, store: fixture.store });
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(host.statusUpdates).toHaveLength(updatesBeforeRefresh + 1);
    expect(host.statusUpdates.at(-1)).toMatchObject({
      id: 'json-stats.summary',
      patch: {
        text: `${stats.totalNodes}n · d${stats.maxDepth}`,
        hue: 'amber',
      },
    });
    expect(host.statusUpdates.at(-1)?.patch.title).toBe(
      `Document Statistics: ${stats.totalNodes} nodes, max depth ${
        stats.maxDepth
      }, ${formatBytesCompact(stats.estimatedBytes)}`,
    );
    expect(host.statusItems.size).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);

    // Live locale switching re-renders panel headings and labels
    host.i18n.setLocale('zh-CN');
    expect(host.i18n.t('jsonStats.panel.title')).toBe('文档统计');
    expect(resolveMenuLabel(menu)).toBe('JSON 分析');
    expect(
      byClass(root, 'tt-js-section-title').map((node) => node.textContent),
    ).toEqual(['类型分布', '深度', '最大子树', '审计']);
    const zhMetrics = byAttribute(root, 'data-metric');
    const zhMetricText = (key: string): string =>
      zhMetrics.find((node) => node.getAttribute('data-metric') === key)
        ?.textContent ?? '';
    expect(zhMetricText('nodes')).toContain('节点');
    expect(zhMetricText('maxDepth')).toContain('最大深度');
    expect(zhMetricText('estimatedBytes')).toContain('预估大小');
    expect(byClass(root, 'tt-js-audit')[0]?.textContent).toContain('重复键');
    expect(byClass(root, 'tt-js-audit')[0]?.textContent).toContain('空容器');
    expect(
      byClass(root, 'tt-js-legend-label').map((node) => node.textContent),
    ).toEqual(['对象', '数组', '字符串', '数字', '布尔', '空', '错误']);
    expect(
      byClass(root, 'tt-js-seg')
        .find((node) => node.getAttribute('data-type') === 'number')
        ?.getAttribute('title'),
    ).toContain('数字');
    expect(resolveLocalizedText(containerDesc.title)).toBe('JSON 分析');
    expect(resolveLocalizedText(viewDesc.title)).toBe('文档统计');
    const zhStatus = host.statusItems.get('json-stats.summary');
    expect(zhStatus?.text).toBe(
      `${stats.totalNodes} 节点 · 深度 ${stats.maxDepth}`,
    );
    expect(zhStatus?.title).toBe(
      `文档统计：${stats.totalNodes} 个节点，最大深度 ${
        stats.maxDepth
      }，${formatBytesCompact(stats.estimatedBytes)}`,
    );
    const zhShowCmd = host.facets
      .query(CommandFacet, NodeKind.None)
      .find((cmd) => cmd.id === 'jsonStats.showSummary');
    const zhNotifyBefore = host.notifications.length;
    zhShowCmd?.execute({ ctx: mounted.context, store: fixture.store });
    expect(host.notifications.length).toBe(zhNotifyBefore + 1);
    expect(host.notifications.at(-1)?.message).toBe(
      `文档统计：${stats.totalNodes} 个节点 · 最大深度 ${
        stats.maxDepth
      } · ${formatBytesCompact(stats.estimatedBytes)} · ${
        stats.duplicateKeys.length
      } 个重复键 · ${stats.emptyContainers.length} 个空容器`,
    );
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    host.i18n.setLocale('en-US');
    expect(resolveMenuLabel(menu)).toBe('JSON Analytics');
    expect(resolveLocalizedText(containerDesc.title)).toBe('JSON Analytics');
    expect(resolveLocalizedText(viewDesc.title)).toBe('Document Statistics');
    expect(
      byClass(root, 'tt-js-section-title').map((node) => node.textContent),
    ).toEqual(['Type Distribution', 'Depth', 'Top Subtrees', 'Audit']);
    expect(host.statusItems.get('json-stats.summary')?.title).toContain(
      'Document Statistics',
    );
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);

    // Status pill click reveals the view via SDK and refreshes
    host.workbenchHost.revealView('sentinel.other');
    expect(host.workbenchHost.lastRevealedViewId()).toBe('sentinel.other');
    const statusForClick = host.statusItems.get('json-stats.summary');
    const revealsBeforeClick = host.revealedViewIds.length;
    const updatesBeforeClick = host.statusUpdates.length;
    statusForClick?.onClick?.();
    expect(host.revealedViewIds).toHaveLength(revealsBeforeClick + 1);
    expect(host.revealedViewIds.at(-1)).toBe('json-stats.overview');
    expect(host.workbenchHost.lastRevealedViewId()).toBe(
      'json-stats.overview',
    );
    expect(host.sidebarOpen).toEqual([]);
    expect(host.statusUpdates).toHaveLength(updatesBeforeClick + 1);
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(host.statusItems.size).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);

    // Live update on first store mutation
    const keyIndex = findRootKeyIndex(fixture.store, 'editable');
    expect(keyIndex).toBeGreaterThanOrEqual(0);
    const oldStatusText = host.statusItems.get('json-stats.summary')?.text;
    const oldButton = byClass(root, 'tt-js-subtree')[0]!;
    const updatesBeforeMutation = host.statusUpdates.length;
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
    expect(host.statusUpdates).toHaveLength(updatesBeforeMutation + 1);
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(host.statusItems.size).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);
    const updatedMetrics = byAttribute(root, 'data-metric');
    expect(
      updatedMetrics.find((node) => node.getAttribute('data-metric') === 'nodes')
        ?.textContent,
    ).toContain(String(updatedStats.totalNodes));
    expect(oldButton.activeListenerCount()).toBe(0);

    // Second store edit still updates in place without re-registering
    const updatesBeforeSecondMutation = host.statusUpdates.length;
    fixture.store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.okValueId,
          value: '"ok-value-longer"',
          subKind: ScalarSubKind.String,
        },
      ],
      label: 'grow ok value',
    });
    host.revSignal.set(fixture.store.rev);
    expect(host.statusUpdates).toHaveLength(updatesBeforeSecondMutation + 1);
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(mounted.capabilities.statusItems).toBe(1);

    // Dispose cleans everything with zero leaks
    const stillMountedContainer = container;
    mounted.dispose();
    expect(mounted.scope.disposed).toBe(true);
    expect(host.viewContainers.size).toBe(0);
    expect(host.views.size).toBe(0);
    expect(host.menuItems.size).toBe(0);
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
    const beforeStatusUpdates = host.statusUpdates.length;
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
    expect(host.statusUpdates.length).toBe(beforeStatusUpdates);
    expect(host.statusItems.size).toBe(0);
  });

  it('updates status pill in place and panel when active store switches and unsubscribes old store', () => {
    const docA = new TestDoc('object');
    docA.pair(docA.rootId, 'a', docA.scalar(ScalarSubKind.String));
    const storeA = docA.finish('{"a":"x"}').store;

    const docB = new TestDoc('array');
    for (let i = 0; i < 4; i++) {
      docB.item(docB.rootId, docB.scalar(ScalarSubKind.Number));
    }
    const storeB = docB.finish('[1,2,3,4]').store;

    const host = createHost(storeA);
    const mounted = createJsonStatsExtension().mount(host.rootCtx);
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(host.statusUpdates).toHaveLength(0);
    expect(host.statusItems.get('json-stats.summary')?.hue).toBe('neutral');
    expect(host.statusItems.get('json-stats.summary')?.text).toBe('2n · d1');

    const view = host.views.get('json-stats.overview');
    const container = mockDocument.createElement('div');
    const disposePanel = view?.mount(
      container as unknown as ExtensionHostElement,
    );
    const root = byClass(container, 'tt-json-stats')[0]!;

    host.storeSignal.set(storeB);
    host.revSignal.set(storeB.rev);
    const statsB = computeDocumentStats(storeB.reader);
    expect(host.statusItems.size).toBe(1);
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(host.statusUpdates).toHaveLength(1);
    expect(host.statusUpdates[0]?.id).toBe('json-stats.summary');
    expect(host.statusUpdates[0]?.patch.text).toBe(
      `${statsB.totalNodes}n · d${statsB.maxDepth}`,
    );
    expect(host.statusItems.get('json-stats.summary')?.text).toBe(
      `${statsB.totalNodes}n · d${statsB.maxDepth}`,
    );
    expect(mounted.capabilities.statusItems).toBe(1);
    expect(
      byAttribute(root, 'data-metric').find(
        (node) => node.getAttribute('data-metric') === 'nodes',
      )?.textContent,
    ).toContain(String(statsB.totalNodes));

    // Mutating the old store must not affect active stats/status.
    const textBefore = host.statusItems.get('json-stats.summary')?.text;
    const updatesBeforeOldMutation = host.statusUpdates.length;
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
    expect(host.statusUpdates).toHaveLength(updatesBeforeOldMutation);
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);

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
    expect(host.statusUpdates).toHaveLength(updatesBeforeOldMutation + 1);
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(host.statusItems.size).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);

    mounted.dispose();
    expect(host.views.size).toBe(0);
    expect(host.statusItems.size).toBe(0);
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
    const view = host.views.get('json-stats.overview');
    const container = mockDocument.createElement('div');
    view?.mount(container as unknown as ExtensionHostElement);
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

    host.i18n.setLocale('zh-CN');
    const zhMoreNotes = byClass(root, 'tt-js-more').map(
      (node) => node.textContent,
    );
    expect(zhMoreNotes).toEqual(['另有 5 项', '另有 2 项']);
    host.i18n.setLocale('en-US');

    mounted.dispose();
  });

  it('falls back to setSidebarOpen on legacy hosts without revealView when status is clicked', () => {
    const d = new TestDoc('object');
    d.pair(d.rootId, 'plain', d.scalar(ScalarSubKind.String));
    const store = d.finish('{"plain":"ok"}').store;

    const host = createHost(store, { legacyReveal: true });
    const mounted = createJsonStatsExtension().mount(host.rootCtx);
    expect(host.uiHost.revealView).toBeUndefined();
    expect(host.uiHost.setSidebarOpen).toBeDefined();
    expect(host.revealedViewIds).toEqual([]);

    const status = host.statusItems.get('json-stats.summary');
    expect(status).toBeDefined();
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    status?.onClick?.();
    expect(host.sidebarOpen).toEqual([true]);
    expect(host.workbenchHost.lastRevealedViewId()).toBe(
      'json-stats.overview',
    );
    expect(host.statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(host.statusUpdates).toHaveLength(1);
    expect(host.statusItems.size).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);

    mounted.dispose();
    expect(host.statusItems.size).toBe(0);
    expect(host.sidebarOpen).toEqual([true]);
  });

  it('registers localized metadata when the initial locale is zh-CN', () => {
    const d = new TestDoc('object');
    d.pair(d.rootId, 'plain', d.scalar(ScalarSubKind.String));
    const store = d.finish('{"plain":"ok"}').store;

    const host = createHost(store, { locale: 'zh-CN' });
    const mounted = createJsonStatsExtension().mount(host.rootCtx);
    const zhContainer = host.viewContainers.get('analytics');
    const zhView = host.views.get('json-stats.overview');
    expect(typeof zhContainer?.title).toBe('function');
    expect(typeof zhView?.title).toBe('function');
    expect(resolveLocalizedText(zhContainer?.title ?? '')).toBe('JSON 分析');
    expect(resolveLocalizedText(zhView?.title ?? '')).toBe('文档统计');
    expect(
      resolveMenuLabel(host.menuItems.get('json-stats.view.analytics')),
    ).toBe('JSON 分析');
    expect(host.statusItems.get('json-stats.summary')?.title).toContain(
      '文档统计',
    );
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

    const viewContainers = new Map<string, ViewContainerDescriptor>();
    const views = new Map<string, ExtensionViewDescriptor>();
    const menuItems = new Map<string, ExtensionMenuItemDescriptor>();
    const statusItems = new Map<string, ExtensionStatusBarItem>();
    const statusRegisterCalls: string[] = [];
    const uiHost: TestUiHost = {
      registerViewContainer(desc) {
        viewContainers.set(desc.id, desc);
        return () => {
          if (viewContainers.get(desc.id) === desc) viewContainers.delete(desc.id);
        };
      },
      registerView(desc) {
        views.set(desc.id, desc);
        return () => {
          if (views.get(desc.id) === desc) views.delete(desc.id);
        };
      },
      registerMenuItem(desc) {
        menuItems.set(desc.id, desc);
        return () => {
          if (menuItems.get(desc.id) === desc) menuItems.delete(desc.id);
        };
      },
      registerStatusItem(item) {
        statusRegisterCalls.push(item.id);
        statusItems.set(item.id, item);
        return () => {
          statusItems.delete(item.id);
        };
      },
      updateStatusItem(id, patch, item) {
        if (item !== undefined) {
          statusItems.set(id, item);
          return;
        }
        const existing = statusItems.get(id);
        if (existing !== undefined) {
          statusItems.set(id, { ...existing, ...patch, id: existing.id });
        }
      },
      notify() {},
    };
    rootCtx.provideService(UiShellHostKey, uiHost);
    const workbenchHost = ensureWorkbenchExtensionHost(rootCtx);

    const mounted = createJsonStatsExtension().mount(rootCtx);
    expect(statusItems.get('json-stats.summary')?.hue).toBe('neutral');
    expect(statusItems.get('json-stats.summary')?.icon).toBe('bar-chart');
    expect(statusItems.get('json-stats.summary')?.text).toBe('2n · d1');
    expect(statusItems.get('json-stats.summary')?.title).toContain(
      'Document Statistics',
    );
    expect(statusRegisterCalls).toEqual(['json-stats.summary']);
    expect(facets.query(CommandFacet, NodeKind.None)).toHaveLength(2);
    const headlessContainer = viewContainers.get('analytics');
    const headlessView = views.get('json-stats.overview');
    expect(typeof headlessContainer?.title).toBe('function');
    expect(typeof headlessView?.title).toBe('function');
    expect(resolveLocalizedText(headlessContainer?.title ?? '')).toBe(
      'JSON Analytics',
    );
    expect(resolveLocalizedText(headlessView?.title ?? '')).toBe(
      'Document Statistics',
    );
    expect(
      resolveMenuLabel(menuItems.get('json-stats.view.analytics')),
    ).toBe('JSON Analytics');

    mounted.dispose();
    expect(statusItems.size).toBe(0);
    expect(views.size).toBe(0);
    expect(viewContainers.size).toBe(0);
    expect(menuItems.size).toBe(0);
    expect(facets.query(CommandFacet, NodeKind.None)).toEqual([]);
    expect(workbenchHost.views()).toEqual([]);
    expect(workbenchHost.viewContainers()).toEqual([]);
    expect(workbenchHost.menuItems()).toEqual([]);
  });
});

