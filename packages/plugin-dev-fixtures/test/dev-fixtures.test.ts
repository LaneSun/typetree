import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodecFacet,
  CommandFacet,
  Context,
  FacetRegistry,
  FacetRegistryKey,
  I18nRegistry,
  I18nRegistryKey,
  KeyInternTable,
  NodeKind,
  UiShellHostKey,
  WorkbenchServiceKey,
  resolveLocalizedText,
  signal,
  type Disposer,
  type DocStore,
  type DynamicSchemaRegistration,
  type ExtensionHostElement,
  type ExtensionMenuItemDescriptor,
  type ExtensionNotifyOptions,
  type ExtensionStatusBarItem,
  type ExtensionStatusBarItemPatch,
  type ExtensionUiShellHost,
  type ExtensionViewDescriptor,
  type FrameMetricSample,
  type OpenDocumentOptions,
  type SemanticSelection,
  type ViewContainerDescriptor,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import defaultExtension, {
  DEV_FIXTURES_I18N_EN,
  DEV_FIXTURES_I18N_ZH,
  PACKAGE_JSON_FIXTURE,
  PACKAGE_JSON_SCHEMA_URI,
  SAMPLE_CSV_METRICS,
  SERVICES_WORKBENCH_JSONC,
  SERVICES_WORKBENCH_SCHEMA,
  SERVICES_WORKBENCH_SCHEMA_URI,
  TSCONFIG_JSON_FIXTURE,
  TSCONFIG_JSON_SCHEMA_URI,
  createDevFixturesPluginExtension,
  devFixturesPluginExtension,
  generateStress5kJson,
  generateStressRowsJson,
  type StressRow,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Lightweight Node DOM mock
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
    const node = queue[i];
    if (node === undefined) continue;
    for (const child of node.children) {
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

function byTag(root: MockElement, tagName: string): MockElement[] {
  const upper = tagName.toUpperCase();
  return descendants(root).filter((node) => node.tagName === upper);
}

function byClass(root: MockElement, className: string): MockElement[] {
  return descendants(root).filter((node) =>
    node.className.split(/\s+/).includes(className),
  );
}

function byAction(root: MockElement, action: string): MockElement | undefined {
  return descendants(root).find(
    (node) => node.getAttribute('data-action') === action,
  );
}

function countListeners(root: MockElement): number {
  let total = root.activeListenerCount();
  for (const node of descendants(root)) total += node.activeListenerCount();
  return total;
}

// ---------------------------------------------------------------------------
// Harnesses
// ---------------------------------------------------------------------------

interface WorkbenchHarness {
  readonly service: WorkbenchService;
  readonly opened: OpenDocumentOptions[];
  readonly loaded: Array<{
    readonly bytes: Uint8Array;
    readonly fileName: string | undefined;
    readonly codecId: string | undefined;
  }>;
  readonly viewModes: string[];
  readonly schemaRegistrations: DynamicSchemaRegistration[];
  readonly schemaDisposed: number;
  readonly activeSchemaCount: number;
  readonly subscribeCalls: number;
  readonly metricDisposed: number;
  readonly activeMetricSubscriptions: number;
  emitFrame(sample: FrameMetricSample): void;
}

interface WorkbenchOptions {
  readonly includeOpenDocument?: boolean;
  readonly includeRegisterSchema?: boolean;
  readonly includeSubscribeFrameMetrics?: boolean;
}

function createWorkbench(options: WorkbenchOptions = {}): WorkbenchHarness {
  const includeOpenDocument = options.includeOpenDocument ?? true;
  const includeRegisterSchema = options.includeRegisterSchema ?? true;
  const includeSubscribeFrameMetrics =
    options.includeSubscribeFrameMetrics ?? true;

  const storeSignal = signal<DocStore>(null as unknown as DocStore);
  const revSignal = signal(0);
  const selectionSignal = signal<SemanticSelection | null>(null);
  const fileNameSignal = signal('untitled');
  const codecSignal = signal('');
  const opened: OpenDocumentOptions[] = [];
  const loaded: Array<{
    readonly bytes: Uint8Array;
    readonly fileName: string | undefined;
    readonly codecId: string | undefined;
  }> = [];
  const viewModes: string[] = [];
  const schemaRegistrations: DynamicSchemaRegistration[] = [];
  const metricCallbacks = new Set<(sample: FrameMetricSample) => void>();
  let schemaDisposed = 0;
  let activeSchemaCount = 0;
  let subscribeCalls = 0;
  let metricDisposed = 0;

  const service: WorkbenchService = {
    store: storeSignal,
    rev: revSignal,
    selection: selectionSignal,
    fileName: fileNameSignal,
    activeCodecId: codecSignal,
    loadDocumentBytes(bytes, fileName, codecId) {
      loaded.push({ bytes, fileName, codecId });
    },
    exportDocumentBytes() {
      return new Uint8Array(0);
    },
    jumpToNode() {},
    setViewMode(mode) {
      viewModes.push(mode);
    },
    ...(includeOpenDocument
      ? {
          openDocument(opts: OpenDocumentOptions) {
            opened.push(opts);
          },
        }
      : {}),
    ...(includeRegisterSchema
      ? {
          registerSchema(
            reg: DynamicSchemaRegistration,
          ): Disposer {
            schemaRegistrations.push(reg);
            activeSchemaCount++;
            let active = true;
            return () => {
              if (!active) return;
              active = false;
              activeSchemaCount--;
              schemaDisposed++;
            };
          },
        }
      : {}),
    ...(includeSubscribeFrameMetrics
      ? {
          subscribeFrameMetrics(
            cb: (sample: FrameMetricSample) => void,
          ): Disposer {
            subscribeCalls++;
            metricCallbacks.add(cb);
            let active = true;
            return () => {
              if (!active) return;
              active = false;
              metricCallbacks.delete(cb);
              metricDisposed++;
            };
          },
        }
      : {}),
  };

  return {
    service,
    opened,
    loaded,
    viewModes,
    schemaRegistrations,
    get schemaDisposed(): number {
      return schemaDisposed;
    },
    get activeSchemaCount(): number {
      return activeSchemaCount;
    },
    get subscribeCalls(): number {
      return subscribeCalls;
    },
    get metricDisposed(): number {
      return metricDisposed;
    },
    get activeMetricSubscriptions(): number {
      return metricCallbacks.size;
    },
    emitFrame(sample: FrameMetricSample): void {
      for (const cb of [...metricCallbacks]) cb(sample);
    },
  };
}

interface UiHarness {
  readonly viewContainers: Map<string, ViewContainerDescriptor>;
  readonly views: Map<string, ExtensionViewDescriptor>;
  readonly menuItems: Map<string, ExtensionMenuItemDescriptor>;
  readonly statusItems: Map<string, ExtensionStatusBarItem>;
  readonly statusRegisterCalls: string[];
  readonly statusUpdates: Array<{
    readonly id: string;
    readonly patch: ExtensionStatusBarItemPatch;
    readonly item?: ExtensionStatusBarItem;
  }>;
  readonly revealed: string[];
  readonly notifications: Array<{
    readonly message: string;
    readonly opts?: ExtensionNotifyOptions;
  }>;
  readonly uiHost: ExtensionUiShellHost;
}

function createUiHarness(): UiHarness {
  const viewContainers = new Map<string, ViewContainerDescriptor>();
  const views = new Map<string, ExtensionViewDescriptor>();
  const menuItems = new Map<string, ExtensionMenuItemDescriptor>();
  const statusItems = new Map<string, ExtensionStatusBarItem>();
  const statusRegisterCalls: string[] = [];
  const statusUpdates: Array<{
    readonly id: string;
    readonly patch: ExtensionStatusBarItemPatch;
    readonly item?: ExtensionStatusBarItem;
  }> = [];
  const revealed: string[] = [];
  const notifications: Array<{
    readonly message: string;
    readonly opts?: ExtensionNotifyOptions;
  }> = [];

  const uiHost: ExtensionUiShellHost = {
    registerViewContainer(desc) {
      viewContainers.set(desc.id, desc);
      return () => {
        if (viewContainers.get(desc.id) === desc) {
          viewContainers.delete(desc.id);
        }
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
    revealView(viewId) {
      revealed.push(viewId);
    },
    notify(message, opts) {
      notifications.push(opts === undefined ? { message } : { message, opts });
    },
  };

  return {
    viewContainers,
    views,
    menuItems,
    statusItems,
    statusRegisterCalls,
    statusUpdates,
    revealed,
    notifications,
    uiHost,
  };
}

interface HostHarness {
  readonly rootCtx: Context;
  readonly facets: FacetRegistry;
  readonly i18n: I18nRegistry;
  readonly ui: UiHarness;
}

interface HostOptions {
  readonly workbench?: WorkbenchService | null;
  readonly locale?: string;
  readonly withCsvCodec?: boolean;
}

function createHost(options: HostOptions = {}): HostHarness {
  const rootCtx = new Context('dev-fixtures-test');
  const facets = new FacetRegistry(rootCtx);
  const i18n = new I18nRegistry(options.locale ?? 'en-US');
  rootCtx.provideService(FacetRegistryKey, facets);
  rootCtx.provideService(I18nRegistryKey, i18n);
  if (options.withCsvCodec !== false) {
    facets.register(CodecFacet, {
      id: 'typetree.csv.codec',
      name: 'CSV / TSV',
      extensions: ['.csv', '.tsv'],
      mimeTypes: ['text/csv', 'text/tab-separated-values'],
      parse() {
        return {
          tape: new Uint32Array(0),
          rootId: 0,
          keys: new KeyInternTable(),
          sourceBytes: new Uint8Array(0),
          diagnostics: [],
        };
      },
      printSubtree() {
        return new Uint8Array(0);
      },
    });
  }
  if (options.workbench !== null && options.workbench !== undefined) {
    rootCtx.provideService(WorkbenchServiceKey, options.workbench);
  }
  const ui = createUiHarness();
  rootCtx.provideService(UiShellHostKey, ui.uiHost);
  return { rootCtx, facets, i18n, ui };
}

function resolveTitle(
  value: string | (() => string),
): string {
  return resolveLocalizedText(value);
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

describe('fixtures', () => {
  it('exports exact schema URIs and the embedded services workbench schema', () => {
    expect(SERVICES_WORKBENCH_SCHEMA_URI).toBe(
      'typetree://schemas/services-workbench.schema.json',
    );
    expect(PACKAGE_JSON_SCHEMA_URI).toBe(
      'https://json.schemastore.org/package.json',
    );
    expect(TSCONFIG_JSON_SCHEMA_URI).toBe(
      'https://json.schemastore.org/tsconfig.json',
    );
    expect(SERVICES_WORKBENCH_SCHEMA['$id']).toBe(
      SERVICES_WORKBENCH_SCHEMA_URI,
    );
    expect(SERVICES_WORKBENCH_SCHEMA['required']).toEqual([
      'name',
      'version',
      'services',
    ]);
    const properties = SERVICES_WORKBENCH_SCHEMA['properties'] as Record<
      string,
      unknown
    >;
    expect(properties['services']).toMatchObject({
      type: 'array',
      'x-typetree': {
        view: 'table',
        columns: ['id', 'service', 'status', 'latencyMs', 'tier'],
      },
    });
    const defs = SERVICES_WORKBENCH_SCHEMA['$defs'] as Record<string, unknown>;
    expect(defs['ServiceEntry']).toMatchObject({
      type: 'object',
      required: ['id', 'service', 'status', 'latencyMs', 'tier'],
    });
  });

  it('embeds the demo JSONC, package.json, tsconfig.json, and CSV fixtures verbatim', () => {
    expect(SERVICES_WORKBENCH_JSONC.startsWith('// TypeTree vNext')).toBe(true);
    expect(SERVICES_WORKBENCH_JSONC).toContain(
      '"$schema": "typetree://schemas/services-workbench.schema.json"',
    );
    expect(SERVICES_WORKBENCH_JSONC).toContain('"bigInt": 9007199254740993');
    expect(SERVICES_WORKBENCH_JSONC).toContain('"alias": "Gson"');
    expect(SERVICES_WORKBENCH_JSONC).toContain('"alias": "TypeTree"');
    expect(SERVICES_WORKBENCH_JSONC).toContain(
      '"TypeTree vNext\\nMulti-line precision\\n1px OKLCH micro-gutter"',
    );
    expect(SERVICES_WORKBENCH_JSONC).toContain('"syntaxRecovery": [1, 2, }');

    const pkg = JSON.parse(PACKAGE_JSON_FIXTURE) as Record<string, unknown>;
    expect(pkg['name']).toBe('@acme/design-system');
    expect(pkg['version']).toBe('3.4.0');
    expect(TSCONFIG_JSON_FIXTURE).toContain(
      '// Shared TypeScript project configuration',
    );
    expect(TSCONFIG_JSON_FIXTURE).toContain('"module": "NodeNext"');

    const csvLines = SAMPLE_CSV_METRICS.split('\n');
    expect(csvLines).toHaveLength(13);
    expect(csvLines[0]).toBe(
      'service,region,requests,p95_ms,error_rate,billable,zip_code,recorded_at,notes',
    );
    expect(csvLines[0]?.split(',')).toHaveLength(9);
    expect(csvLines[12]).toBe(
      'health-check,global,52000,12.5,0.0001,true,07030,2026-12-01T00:11:00Z,"Synthetic probes, ""global"" anycast"',
    );
  });

  it('generates deterministic stress rows with exact formulas and caching', () => {
    const rows1k = JSON.parse(generateStressRowsJson(1000)) as StressRow[];
    expect(rows1k).toHaveLength(1000);
    expect(rows1k[0]).toEqual({
      id: 'row-0001',
      service: 'gateway',
      region: 'us-east-1',
      status: 'maintenance',
      latencyMs: 796.9,
      requests: 105729,
      healthy: false,
      costUsd: 40.71,
    });
    expect(rows1k[499]?.id).toBe('row-0500');
    expect(rows1k[499]?.canary).toBe(true);
    expect(rows1k[498]?.canary).toBeUndefined();
    expect(rows1k[999]?.id).toBe('row-1000');
    expect(rows1k[999]?.canary).toBe(true);

    const rows5k = JSON.parse(generateStress5kJson()) as StressRow[];
    expect(rows5k).toHaveLength(5000);
    expect(rows5k).toEqual(
      JSON.parse(generateStressRowsJson(5000)) as StressRow[],
    );
    expect(generateStress5kJson()).toBe(generateStressRowsJson(5000));
    expect(rows5k[3]).toMatchObject({ id: 'row-0004', service: 'billing' });
    for (const row of rows5k) {
      expect(row.healthy).toBe(row.status === 'healthy');
    }

    const rows20k = JSON.parse(generateStressRowsJson(20000)) as StressRow[];
    expect(rows20k).toHaveLength(20000);
    expect(rows20k[0]?.id).toBe('row-00001');
    expect(rows20k[19999]?.id).toBe('row-20000');
    expect(rows20k[9999]?.canary).toBe(true);

    expect(generateStressRowsJson(0)).toBe('[]');
    expect(generateStressRowsJson(-5)).toBe('[]');
    expect(
      (JSON.parse(generateStressRowsJson(2.9)) as StressRow[]).length,
    ).toBe(2);
    expect(generateStressRowsJson(Number.NaN)).toBe('[]');
    expect(generateStressRowsJson(Number.POSITIVE_INFINITY)).toBe('[]');
  });
});

// ---------------------------------------------------------------------------
// Extension identity, i18n, schema registration
// ---------------------------------------------------------------------------

describe('dev-fixtures extension', () => {
  afterEach(() => {
    restoreMockDocument();
  });

  it('exposes identity, frozen EN/ZH dictionaries, and default export', () => {
    expect(defaultExtension).toBe(devFixturesPluginExtension);
    expect(createDevFixturesPluginExtension().id).toBe(
      '@typetree/plugin-dev-fixtures',
    );
    expect(devFixturesPluginExtension.version).toBe('2.0.0-alpha.0');
    expect(Object.isFrozen(DEV_FIXTURES_I18N_EN)).toBe(true);
    expect(Object.isFrozen(DEV_FIXTURES_I18N_ZH)).toBe(true);
    expect(Object.keys(DEV_FIXTURES_I18N_EN).sort()).toEqual(
      Object.keys(DEV_FIXTURES_I18N_ZH).sort(),
    );
    expect(Object.keys(DEV_FIXTURES_I18N_EN).length).toBeGreaterThan(20);
    for (const [key, value] of Object.entries(DEV_FIXTURES_I18N_EN)) {
      expect(value.length).toBeGreaterThan(0);
      expect(DEV_FIXTURES_I18N_ZH[key]?.length ?? 0).toBeGreaterThan(0);
    }
    expect(DEV_FIXTURES_I18N_EN['devFixtures.container.title']).toBe(
      'Dev Fixtures',
    );
    expect(DEV_FIXTURES_I18N_ZH['devFixtures.container.title']).toBe(
      '开发与示例',
    );
    expect(DEV_FIXTURES_I18N_EN['devFixtures.panel.title']).toBe(
      'Samples & Benchmarks',
    );
    expect(DEV_FIXTURES_I18N_ZH['devFixtures.panel.title']).toBe(
      '示例数据与压测',
    );
    expect(DEV_FIXTURES_I18N_EN['devFixtures.menu.openPanel']).toBe(
      'Open Dev Fixtures',
    );
    expect(DEV_FIXTURES_I18N_ZH['devFixtures.menu.openPanel']).toBe(
      '打开开发与示例',
    );
  });

  it('registers i18n, dynamic schema, and disposes everything cleanly', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);

    expect(host.i18n.t('devFixtures.container.title')).toBe('Dev Fixtures');
    expect(host.i18n.t('devFixtures.menu.openPanel')).toBe(
      'Open Dev Fixtures',
    );
    expect(wb.schemaRegistrations).toHaveLength(1);
    expect(wb.activeSchemaCount).toBe(1);
    expect(wb.schemaRegistrations[0]).toEqual({
      uri: SERVICES_WORKBENCH_SCHEMA_URI,
      name: 'Services Workbench',
      schema: SERVICES_WORKBENCH_SCHEMA,
      fileMatch: [
        'services-workbench.json',
        'services-workbench.jsonc',
        'services.json',
        'workbench-services.json',
        '*.services.json',
      ],
    });
    expect(mounted.capabilities.commands).toBe(6);
    expect(mounted.capabilities.panels).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(0);
    expect(wb.subscribeCalls).toBe(0);

    mounted.dispose();
    expect(wb.activeSchemaCount).toBe(0);
    expect(wb.schemaDisposed).toBe(1);
    expect(host.ui.viewContainers.size).toBe(0);
    expect(host.ui.views.size).toBe(0);
    expect(host.ui.menuItems.size).toBe(0);
    expect(host.facets.query(CommandFacet, NodeKind.None)).toEqual([]);
  });

  it('disposes the old schema and registers a new one when WorkbenchService swaps', () => {
    const wb1 = createWorkbench();
    const wb2 = createWorkbench();
    const host = createHost({ workbench: wb1.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    expect(wb1.activeSchemaCount).toBe(1);

    const stopOverride = host.rootCtx.overrideService(
      WorkbenchServiceKey,
      wb2.service,
    );
    expect(wb1.activeSchemaCount).toBe(0);
    expect(wb1.schemaDisposed).toBe(1);
    expect(wb2.activeSchemaCount).toBe(1);
    expect(wb2.schemaRegistrations).toHaveLength(1);

    mounted.dispose();
    expect(wb2.activeSchemaCount).toBe(0);
    stopOverride();
  });

  it('handles a missing workbench without throwing and notifies localized unavailability', () => {
    const host = createHost();
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const commands = host.facets.query(CommandFacet, NodeKind.None);
    const openServices = commands.find(
      (cmd) => cmd.id === 'dev.openSample.services',
    );
    expect(openServices).toBeDefined();
    openServices?.execute({ ctx: host.rootCtx });
    expect(host.ui.notifications).toHaveLength(1);
    expect(host.ui.notifications[0]?.message).toContain('unavailable');
    expect(host.ui.notifications[0]?.message).toContain(
      'services-workbench.jsonc',
    );

    host.i18n.setLocale('zh-CN');
    openServices?.execute({ ctx: host.rootCtx });
    expect(host.ui.notifications[1]?.message).toContain('工作台不可用');
    expect(host.ui.notifications[1]?.message).toContain(
      'services-workbench.jsonc',
    );
    mounted.dispose();
  });

  it('registers all six commands and the help menu item with dynamic localized titles', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);

    const commands = host.facets.query(CommandFacet, NodeKind.None);
    expect(commands.map((cmd) => cmd.id).sort()).toEqual(
      [
        'dev.benchmark.stress5k',
        'dev.openSample.csv',
        'dev.openSample.packageJson',
        'dev.openSample.services',
        'dev.openSample.tsconfig',
        'dev.toggleFrameHud',
      ].sort(),
    );
    for (const cmd of commands) {
      expect(cmd.category).toBe('Dev Fixtures');
      expect(cmd.titleKey.startsWith('devFixtures.')).toBe(true);
      expect(DEV_FIXTURES_I18N_EN[cmd.titleKey]).toBeDefined();
      expect(DEV_FIXTURES_I18N_ZH[cmd.titleKey]).toBeDefined();
    }

    const container = host.ui.viewContainers.get('dev-fixtures');
    const view = host.ui.views.get('dev-fixtures.panel');
    const menu = host.ui.menuItems.get('dev-fixtures.help.open');
    expect(container).toMatchObject({
      id: 'dev-fixtures',
      location: 'sidebar',
      icon: 'terminal',
      order: 90,
    });
    expect(view).toMatchObject({
      id: 'dev-fixtures.panel',
      containerId: 'dev-fixtures',
      icon: 'terminal',
      order: 10,
      collapsible: true,
      defaultCollapsed: false,
      keepAlive: true,
    });
    expect(menu).toMatchObject({
      id: 'dev-fixtures.help.open',
      location: 'menubar/help',
      group: '8_dev',
      order: 10,
      icon: 'terminal',
    });
    expect(container === undefined ? '' : resolveTitle(container.title)).toBe(
      'Dev Fixtures',
    );
    expect(view === undefined ? '' : resolveTitle(view.title)).toBe(
      'Samples & Benchmarks',
    );
    expect(
      menu === undefined || menu.label === undefined
        ? ''
        : typeof menu.label === 'function'
          ? menu.label()
          : menu.label,
    ).toBe('Open Dev Fixtures');

    menu?.run?.();
    expect(host.ui.revealed).toEqual(['dev-fixtures.panel']);

    host.i18n.setLocale('zh-CN');
    expect(container === undefined ? '' : resolveTitle(container.title)).toBe(
      '开发与示例',
    );
    expect(view === undefined ? '' : resolveTitle(view.title)).toBe(
      '示例数据与压测',
    );
    expect(
      menu === undefined || menu.label === undefined
        ? ''
        : typeof menu.label === 'function'
          ? menu.label()
          : menu.label,
    ).toBe('打开开发与示例');
    mounted.dispose();
  });
});

// ---------------------------------------------------------------------------
// Sample & benchmark document actions
// ---------------------------------------------------------------------------

describe('document actions', () => {
  it('opens all sample and benchmark fixtures via openDocument with metadata', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const commands = host.facets.query(CommandFacet, NodeKind.None);
    const run = (id: string): void => {
      commands.find((cmd) => cmd.id === id)?.execute({ ctx: host.rootCtx });
    };

    run('dev.openSample.services');
    run('dev.openSample.packageJson');
    run('dev.openSample.tsconfig');
    run('dev.openSample.csv');
    run('dev.benchmark.stress5k');

    expect(wb.opened).toHaveLength(5);
    const decoder = new TextDecoder();
    const [services, pkg, tsconfig, csv, stress] = wb.opened;
    expect(services).toMatchObject({
      fileName: 'services-workbench.jsonc',
      schemaUri: SERVICES_WORKBENCH_SCHEMA_URI,
      viewMode: 'tree',
      openInNewTab: true,
    });
    expect(services?.codecId).toBeUndefined();
    expect(decoder.decode(services?.bytes)).toBe(SERVICES_WORKBENCH_JSONC);

    expect(pkg).toMatchObject({
      fileName: 'package.json',
      schemaUri: PACKAGE_JSON_SCHEMA_URI,
      viewMode: 'tree',
      openInNewTab: true,
    });
    expect(decoder.decode(pkg?.bytes)).toBe(PACKAGE_JSON_FIXTURE);

    expect(tsconfig).toMatchObject({
      fileName: 'tsconfig.json',
      schemaUri: TSCONFIG_JSON_SCHEMA_URI,
      viewMode: 'tree',
      openInNewTab: true,
    });
    expect(decoder.decode(tsconfig?.bytes)).toBe(TSCONFIG_JSON_FIXTURE);

    expect(csv).toMatchObject({
      fileName: 'api-metrics-sample.csv',
      codecId: 'typetree.csv.codec',
      schemaUri: null,
      viewMode: 'table',
      openInNewTab: true,
    });
    expect(decoder.decode(csv?.bytes)).toBe(SAMPLE_CSV_METRICS);

    expect(stress).toMatchObject({
      fileName: 'stress-5000-rows.json',
      schemaUri: null,
      viewMode: 'table',
      openInNewTab: true,
    });
    const stressRows = JSON.parse(
      decoder.decode(stress?.bytes),
    ) as StressRow[];
    expect(stressRows).toHaveLength(5000);

    expect(host.ui.notifications.map((entry) => entry.message)).toEqual([
      'Opened services-workbench.jsonc',
      'Opened package.json',
      'Opened tsconfig.json',
      'Opened api-metrics-sample.csv',
      'Opened stress-5000-rows.json',
    ]);
    mounted.dispose();
  });

  it('falls back to loadDocumentBytes plus setViewMode when openDocument is absent', () => {
    const wb = createWorkbench({ includeOpenDocument: false });
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const commands = host.facets.query(CommandFacet, NodeKind.None);

    commands
      .find((cmd) => cmd.id === 'dev.openSample.packageJson')
      ?.execute({ ctx: host.rootCtx });
    commands
      .find((cmd) => cmd.id === 'dev.openSample.csv')
      ?.execute({ ctx: host.rootCtx });
    commands
      .find((cmd) => cmd.id === 'dev.benchmark.stress5k')
      ?.execute({ ctx: host.rootCtx });

    expect(wb.opened).toHaveLength(0);
    expect(wb.loaded).toHaveLength(3);
    expect(wb.loaded[0]?.fileName).toBe('package.json');
    expect(wb.loaded[0]?.codecId).toBeUndefined();
    expect(new TextDecoder().decode(wb.loaded[0]?.bytes)).toBe(
      PACKAGE_JSON_FIXTURE,
    );
    expect(wb.loaded[1]?.fileName).toBe('api-metrics-sample.csv');
    expect(wb.loaded[1]?.codecId).toBe('typetree.csv.codec');
    expect(new TextDecoder().decode(wb.loaded[1]?.bytes)).toBe(
      SAMPLE_CSV_METRICS,
    );
    expect(wb.loaded[2]?.fileName).toBe('stress-5000-rows.json');
    expect(wb.viewModes).toEqual(['tree', 'table', 'table']);
    mounted.dispose();
  });

  it('guards the CSV fixture when typetree.csv.codec is not registered and localizes the toast', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service, withCsvCodec: false });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const csvCommand = host.facets
      .query(CommandFacet, NodeKind.None)
      .find((cmd) => cmd.id === 'dev.openSample.csv');
    expect(csvCommand).toBeDefined();

    csvCommand?.execute({ ctx: host.rootCtx });
    expect(wb.opened).toHaveLength(0);
    expect(host.ui.notifications).toHaveLength(1);
    expect(host.ui.notifications[0]?.message).toContain('@typetree/plugin-csv');
    expect(host.ui.notifications[0]?.message).toContain(
      'api-metrics-sample.csv',
    );
    expect(host.ui.notifications[0]?.message).toContain('enable');
    expect(host.ui.notifications[0]?.opts).toEqual({ hue: 'amber' });

    host.i18n.setLocale('zh-CN');
    csvCommand?.execute({ ctx: host.rootCtx });
    expect(wb.opened).toHaveLength(0);
    expect(host.ui.notifications).toHaveLength(2);
    expect(host.ui.notifications[1]?.message).toContain('@typetree/plugin-csv');
    expect(host.ui.notifications[1]?.message).toContain('启用');

    // Other fixtures remain available even without the CSV codec.
    host.facets
      .query(CommandFacet, NodeKind.None)
      .find((cmd) => cmd.id === 'dev.openSample.packageJson')
      ?.execute({ ctx: host.rootCtx });
    expect(wb.opened).toHaveLength(1);
    mounted.dispose();
  });
});

// ---------------------------------------------------------------------------
// Sidebar panel DOM
// ---------------------------------------------------------------------------

describe('sidebar panel', () => {
  afterEach(() => {
    restoreMockDocument();
  });

  it('renders sharp 0px flat CSS, three sections, and all action buttons', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const view = host.ui.views.get('dev-fixtures.panel');
    const mockDoc = new MockDocument();
    const hostEl = mockDoc.createElement('div');
    const disposePanel = view?.mount(
      hostEl as unknown as ExtensionHostElement,
    );

    const style = byTag(hostEl, 'style')[0];
    const css = style?.textContent ?? '';
    expect(css).toContain('border-radius: 0');
    expect(css).not.toContain('--tt-radius: 2px');
    expect(css).not.toContain('--tt-radius');
    expect(css).toContain('font-size: 11px');
    expect(css).toContain('font-family: var(--tt-font-mono');
    expect(css).toContain('font-variant-numeric: tabular-nums');
    expect(css).toContain('height: 20px');
    expect(css).toContain('1px solid var(--tt-border)');
    expect(css).toContain('var(--tt-fg)');
    const shadowValues = [...css.matchAll(/box-shadow\s*:\s*([^;]+);/g)].map(
      (match) => match[1]?.trim(),
    );
    expect(shadowValues.length).toBeGreaterThan(0);
    for (const value of shadowValues) expect(value).toBe('none');

    const sections = descendants(hostEl)
      .map((node) => node.getAttribute('data-section'))
      .filter((value): value is string => value !== null);
    expect(sections).toEqual(['samples', 'benchmarks', 'telemetry']);

    const expectedActions = [
      'sample-services',
      'sample-package-json',
      'sample-tsconfig',
      'sample-csv',
      'stress-1k',
      'stress-5k',
      'stress-20k',
      'toggle-frame-hud',
    ];
    for (const action of expectedActions) {
      expect(byAction(hostEl, action)).toBeDefined();
    }
    const toggle = byAction(hostEl, 'toggle-frame-hud');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    const pill = byClass(hostEl, 'tt-df-hud-pill')[0];
    expect(pill?.textContent).toBe('OFF');

    disposePanel?.();
    expect(countListeners(hostEl)).toBe(0);
    expect(hostEl.innerHTML).toBe('');
    mounted.dispose();
  });

  it('handles all sample and benchmark actions and updates HUD in place', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const view = host.ui.views.get('dev-fixtures.panel');
    const mockDoc = new MockDocument();
    const hostEl = mockDoc.createElement('div');
    view?.mount(hostEl as unknown as ExtensionHostElement);

    byAction(hostEl, 'sample-services')?.click();
    byAction(hostEl, 'sample-package-json')?.click();
    byAction(hostEl, 'sample-tsconfig')?.click();
    byAction(hostEl, 'sample-csv')?.click();
    byAction(hostEl, 'stress-1k')?.click();
    byAction(hostEl, 'stress-5k')?.click();
    byAction(hostEl, 'stress-20k')?.click();

    expect(wb.opened.map((opts) => opts.fileName)).toEqual([
      'services-workbench.jsonc',
      'package.json',
      'tsconfig.json',
      'api-metrics-sample.csv',
      'stress-1000-rows.json',
      'stress-5000-rows.json',
      'stress-20000-rows.json',
    ]);
    const decoder = new TextDecoder();
    expect(
      (JSON.parse(decoder.decode(wb.opened[4]?.bytes)) as StressRow[]).length,
    ).toBe(1000);
    expect(
      (JSON.parse(decoder.decode(wb.opened[6]?.bytes)) as StressRow[]).length,
    ).toBe(20000);

    const toggle = byAction(hostEl, 'toggle-frame-hud');
    const pill = byClass(hostEl, 'tt-df-hud-pill')[0];
    expect(toggle).toBeDefined();
    expect(pill).toBeDefined();
    toggle?.click();
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
    expect(pill?.textContent).toBe('ON');
    expect(host.ui.statusItems.get('dev-fixtures.frameHud')).toBeDefined();

    wb.emitFrame({ frameMs: 4.2 });
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
    expect(pill?.textContent).toBe('4.2ms');
    expect(pill?.getAttribute('data-hue')).toBe('green');

    wb.emitFrame({ frameMs: 12.5 });
    expect(pill?.textContent).toBe('12.5ms');
    expect(pill?.getAttribute('data-hue')).toBe('amber');

    wb.emitFrame({ frameMs: 20 });
    expect(pill?.textContent).toBe('20.0ms');
    expect(pill?.getAttribute('data-hue')).toBe('red');

    toggle?.click();
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    expect(pill?.textContent).toBe('OFF');
    expect(host.ui.statusItems.has('dev-fixtures.frameHud')).toBe(false);
    mounted.dispose();
  });

  it('reactively re-renders on locale changes without leaking listeners and cleans up on extension dispose', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const view = host.ui.views.get('dev-fixtures.panel');
    const mockDoc = new MockDocument();
    const hostEl = mockDoc.createElement('div');
    view?.mount(hostEl as unknown as ExtensionHostElement);

    expect(hostEl.textContent).toContain('Sample Datasets');
    expect(hostEl.textContent).toContain('Frame Timing HUD');
    expect(countListeners(hostEl)).toBe(8);

    host.i18n.setLocale('zh-CN');
    expect(hostEl.textContent).toContain('示例数据集');
    expect(hostEl.textContent).toContain('压力测试基准');
    expect(hostEl.textContent).toContain('开发者遥测');
    expect(hostEl.textContent).toContain('帧耗时 HUD');
    expect(hostEl.textContent).toContain('关闭');
    expect(countListeners(hostEl)).toBe(8);

    byAction(hostEl, 'sample-services')?.click();
    expect(wb.opened[0]?.fileName).toBe('services-workbench.jsonc');
    expect(host.ui.notifications.at(-1)?.message).toBe(
      '已打开 services-workbench.jsonc',
    );

    mounted.dispose();
    expect(hostEl.innerHTML).toBe('');
    expect(countListeners(hostEl)).toBe(0);
  });

  it('supports a full DOM host via globalThis.document', () => {
    const mockDoc = new MockDocument();
    installMockDocument(mockDoc);
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const view = host.ui.views.get('dev-fixtures.panel');
    const hostEl = mockDoc.createElement('div');
    Object.defineProperty(hostEl, 'ownerDocument', {
      value: null,
      configurable: true,
    });
    view?.mount(hostEl as unknown as ExtensionHostElement);
    expect(byClass(hostEl, 'tt-dev-fixtures')).toHaveLength(1);
    expect(byAction(hostEl, 'sample-csv')).toBeDefined();
    mounted.dispose();
    expect(hostEl.innerHTML).toBe('');
  });

  it('supports minimal ExtensionHostElement fallback via innerHTML', () => {
    restoreMockDocument();
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const view = host.ui.views.get('dev-fixtures.panel');
    const attrs = new Map<string, string>();
    const minimal: ExtensionHostElement = {
      textContent: null,
      innerHTML: '',
      className: '',
      getAttribute(name) {
        return attrs.get(name) ?? null;
      },
      setAttribute(name, value) {
        attrs.set(name, value);
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
      replaceChildren(...nodes) {
        minimal.innerHTML = '';
        minimal.textContent = nodes.join('');
      },
    };

    const disposePanel = view?.mount(minimal);
    expect(minimal.innerHTML).toContain('data-section="samples"');
    expect(minimal.innerHTML).toContain('data-section="benchmarks"');
    expect(minimal.innerHTML).toContain('data-section="telemetry"');
    expect(minimal.innerHTML).toContain('data-action="sample-services"');
    expect(minimal.innerHTML).toContain('data-action="stress-1k"');
    expect(minimal.innerHTML).toContain('data-action="stress-5k"');
    expect(minimal.innerHTML).toContain('data-action="stress-20k"');
    expect(minimal.innerHTML).toContain('data-action="toggle-frame-hud"');
    expect(minimal.innerHTML).toContain('aria-pressed="false"');
    expect(minimal.innerHTML).toContain('>OFF<');
    expect(minimal.innerHTML).not.toContain('--tt-radius: 2px');

    host.i18n.setLocale('zh-CN');
    expect(minimal.innerHTML).toContain('示例数据集');
    expect(minimal.innerHTML).toContain('关闭');

    const commands = host.facets.query(CommandFacet, NodeKind.None);
    commands
      .find((cmd) => cmd.id === 'dev.toggleFrameHud')
      ?.execute({ ctx: host.rootCtx });
    expect(minimal.innerHTML).toContain('aria-pressed="true"');
    expect(minimal.innerHTML).toContain('>开启<');

    wb.emitFrame({ frameMs: 5.5 });
    expect(minimal.innerHTML).toContain('5.5ms');
    expect(minimal.innerHTML).toContain('data-hue="green"');

    disposePanel?.();
    expect(minimal.innerHTML).toBe('');
    expect(minimal.textContent).toBe('');
    mounted.dispose();
  });
});

// ---------------------------------------------------------------------------
// Frame Timing HUD lifecycle
// ---------------------------------------------------------------------------

describe('frame timing HUD', () => {
  it('is OFF by default with zero status registrations and zero metric subscriptions', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    expect(host.ui.statusRegisterCalls).toEqual([]);
    expect(host.ui.statusItems.size).toBe(0);
    expect(wb.subscribeCalls).toBe(0);
    expect(wb.activeMetricSubscriptions).toBe(0);
    expect(mounted.capabilities.statusItems).toBe(0);
    mounted.dispose();
  });

  it('toggles on with status item fields, samples, hues, in-place updates, tooltip locale, and clean off', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const commands = host.facets.query(CommandFacet, NodeKind.None);
    const toggleCommand = commands.find(
      (cmd) => cmd.id === 'dev.toggleFrameHud',
    );
    expect(toggleCommand).toBeDefined();

    toggleCommand?.execute({ ctx: host.rootCtx });
    expect(host.ui.statusRegisterCalls).toEqual(['dev-fixtures.frameHud']);
    const item = host.ui.statusItems.get('dev-fixtures.frameHud');
    expect(item).toMatchObject({
      id: 'dev-fixtures.frameHud',
      align: 'right',
      order: 95,
      icon: 'terminal',
      hue: 'neutral',
    });
    expect(typeof item?.onClick).toBe('function');
    expect(item?.title).toContain('awaiting');
    expect(wb.subscribeCalls).toBe(1);
    expect(wb.activeMetricSubscriptions).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(1);

    const samples: Array<{ frameMs: number; text: string; hue: string }> = [
      { frameMs: 4.2, text: '4.2ms', hue: 'green' },
      { frameMs: 8, text: '8.0ms', hue: 'green' },
      { frameMs: 8.1, text: '8.1ms', hue: 'amber' },
      { frameMs: 16.7, text: '16.7ms', hue: 'amber' },
      { frameMs: 16.8, text: '16.8ms', hue: 'red' },
    ];
    for (const sample of samples) {
      wb.emitFrame({ frameMs: sample.frameMs });
      const update = host.ui.statusUpdates.at(-1);
      expect(update?.id).toBe('dev-fixtures.frameHud');
      expect(update?.patch.text).toBe(sample.text);
      expect(update?.patch.hue).toBe(sample.hue);
      expect(update?.patch.title).toContain(sample.text);
      expect(host.ui.statusItems.get('dev-fixtures.frameHud')?.text).toBe(
        sample.text,
      );
      expect(host.ui.statusItems.get('dev-fixtures.frameHud')?.hue).toBe(
        sample.hue,
      );
    }

    const updateCountBeforeLocale = host.ui.statusUpdates.length;
    host.i18n.setLocale('zh-CN');
    expect(host.ui.statusUpdates.length).toBe(updateCountBeforeLocale + 1);
    const localeUpdate = host.ui.statusUpdates.at(-1);
    expect(localeUpdate?.patch.title).toContain('帧耗时');
    expect(localeUpdate?.patch.title).toContain('16.8ms');
    expect(host.ui.statusItems.get('dev-fixtures.frameHud')?.text).toBe(
      '16.8ms',
    );

    item?.onClick?.();
    expect(host.ui.statusItems.has('dev-fixtures.frameHud')).toBe(false);
    expect(wb.activeMetricSubscriptions).toBe(0);
    expect(wb.metricDisposed).toBe(1);
    expect(mounted.capabilities.statusItems).toBe(0);
    expect(host.ui.statusUpdates.length).toBe(updateCountBeforeLocale + 1);
    mounted.dispose();
  });

  it('re-subscribes metrics on WorkbenchService swap while enabled and disposes on extension dispose', () => {
    const wb1 = createWorkbench();
    const wb2 = createWorkbench();
    const host = createHost({ workbench: wb1.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const toggleCommand = host.facets
      .query(CommandFacet, NodeKind.None)
      .find((cmd) => cmd.id === 'dev.toggleFrameHud');
    toggleCommand?.execute({ ctx: host.rootCtx });
    expect(wb1.activeMetricSubscriptions).toBe(1);

    const stopOverride = host.rootCtx.overrideService(
      WorkbenchServiceKey,
      wb2.service,
    );
    expect(wb1.activeMetricSubscriptions).toBe(0);
    expect(wb1.metricDisposed).toBe(1);
    expect(wb1.activeSchemaCount).toBe(0);
    expect(wb2.activeMetricSubscriptions).toBe(1);
    expect(wb2.subscribeCalls).toBe(1);
    expect(wb2.activeSchemaCount).toBe(1);

    wb2.emitFrame({ frameMs: 22.5 });
    expect(host.ui.statusItems.get('dev-fixtures.frameHud')?.text).toBe(
      '22.5ms',
    );
    expect(host.ui.statusItems.get('dev-fixtures.frameHud')?.hue).toBe('red');

    mounted.dispose();
    expect(wb2.activeMetricSubscriptions).toBe(0);
    expect(wb2.metricDisposed).toBe(1);
    expect(wb2.activeSchemaCount).toBe(0);
    expect(host.ui.statusItems.size).toBe(0);
    stopOverride();
  });

  it('disposes HUD status item and metrics subscription when extension disposes while enabled', () => {
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const mockDoc = new MockDocument();
    const hostEl = mockDoc.createElement('div');
    host.ui.views
      .get('dev-fixtures.panel')
      ?.mount(hostEl as unknown as ExtensionHostElement);
    const toggleCommand = host.facets
      .query(CommandFacet, NodeKind.None)
      .find((cmd) => cmd.id === 'dev.toggleFrameHud');
    toggleCommand?.execute({ ctx: host.rootCtx });
    wb.emitFrame({ frameMs: 6 });
    expect(wb.activeMetricSubscriptions).toBe(1);
    expect(host.ui.statusItems.size).toBe(1);

    mounted.dispose();
    expect(wb.activeMetricSubscriptions).toBe(0);
    expect(wb.metricDisposed).toBe(1);
    expect(wb.activeSchemaCount).toBe(0);
    expect(wb.schemaDisposed).toBe(1);
    expect(host.ui.statusItems.size).toBe(0);
    expect(countListeners(hostEl)).toBe(0);
    expect(hostEl.innerHTML).toBe('');
  });

  it('works without a workbench and without subscribeFrameMetrics/registerSchema', () => {
    const wb = createWorkbench({
      includeRegisterSchema: false,
      includeSubscribeFrameMetrics: false,
    });
    const host = createHost({ workbench: wb.service });
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    const toggleCommand = host.facets
      .query(CommandFacet, NodeKind.None)
      .find((cmd) => cmd.id === 'dev.toggleFrameHud');
    toggleCommand?.execute({ ctx: host.rootCtx });
    expect(host.ui.statusItems.get('dev-fixtures.frameHud')).toBeDefined();
    expect(wb.subscribeCalls).toBe(0);

    const noWorkbenchHost = createHost();
    const noWorkbenchMounted = devFixturesPluginExtension.mount(
      noWorkbenchHost.rootCtx,
    );
    const noWorkbenchToggle = noWorkbenchHost.facets
      .query(CommandFacet, NodeKind.None)
      .find((cmd) => cmd.id === 'dev.toggleFrameHud');
    noWorkbenchToggle?.execute({ ctx: noWorkbenchHost.rootCtx });
    expect(
      noWorkbenchHost.ui.statusItems.get('dev-fixtures.frameHud'),
    ).toBeDefined();
    noWorkbenchMounted.dispose();
    mounted.dispose();
  });
});

describe('frame timing memoization guard', () => {
  it('does not register status items on repeated activation without HUD toggles', () => {
    const registerSpy = vi.fn();
    const wb = createWorkbench();
    const host = createHost({ workbench: wb.service });
    const originalRegisterStatusItem = host.ui.uiHost.registerStatusItem;
    host.ui.uiHost.registerStatusItem = (item) => {
      registerSpy(item.id);
      return (
        originalRegisterStatusItem?.call(host.ui.uiHost, item) ?? (() => {})
      );
    };
    const mounted = devFixturesPluginExtension.mount(host.rootCtx);
    expect(registerSpy).not.toHaveBeenCalled();
    mounted.dispose();
  });
});
