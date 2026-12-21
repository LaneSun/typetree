import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DocReader,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';
import type {
  CommentPlacement,
  ContainerKind,
  DataTableMeta,
  FrameCamera,
  HitTarget,
  LayoutReader,
  OverlayRangeVisual,
  PrimitiveDescriptor,
  Rect,
  SceneIRPacket,
  StickyFrameState,
  TableColumnDef,
  ThemePaletteSnapshot,
  ViewportSafeInsets,
} from '../src/contracts.js';
import { Z_LAYERS } from '../src/contracts.js';
import { LayoutArena, type LayoutOptions } from '../src/layout/arena.js';
import { solveStickyLayout } from '../src/layout/sticky-solver.js';
import { computeRangeVisual } from '../src/overlay/range-painter.js';
import {
  PointerController,
  type PointerControllerCallbacks,
  type PointerOverlaySnapshot,
} from '../src/overlay/pointer-controller.js';
import { HybridRenderer } from '../src/render/hybrid-renderer.js';
import { createThemePalette } from '../src/theme/palette.js';

const textEncoder = new TextEncoder();
const darkPalette: ThemePaletteSnapshot = createThemePalette('dark');

// ---------------------------------------------------------------------------
// Fixtures & helpers
// ---------------------------------------------------------------------------

class TestDoc {
  private readonly builder = new TapeBuilder();
  private readonly keys = new KeyInternTable();
  private readonly chunks: Uint8Array[] = [];
  private byteLength = 0;
  readonly rootId: NodeId;

  constructor() {
    this.rootId = this.builder.addContainer(NodeKind.Sequence, 0, 0);
  }

  allocLeaf(text: string): NodeId {
    const bytes = textEncoder.encode(text);
    const start = this.byteLength;
    this.chunks.push(bytes);
    this.byteLength += bytes.length;
    return this.builder.addScalar(
      ScalarSubKind.String,
      start,
      this.byteLength,
    );
  }

  allocContainer(children: readonly NodeId[] = []): NodeId {
    const id = this.builder.addContainer(NodeKind.Sequence, 0, 0);
    this.builder.setChildren(id, children);
    return id;
  }

  setRootChildren(children: readonly NodeId[]): void {
    this.builder.setChildren(this.rootId, children);
  }

  build(): DocReader {
    const sourceBytes = new Uint8Array(this.byteLength);
    let offset = 0;
    for (const chunk of this.chunks) {
      sourceBytes.set(chunk, offset);
      offset += chunk.length;
    }
    const finished = this.builder.finish(this.rootId);
    return new DocReader({
      tape: finished.tape,
      rootId: finished.rootId,
      sourceBytes,
      keys: this.keys,
    });
  }
}

function must<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function leaf(
  nodeId: NodeId,
  text?: string,
  overrides: Partial<Omit<PrimitiveDescriptor, 'nodeId' | 'text'>> = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'inline',
    decor: 'none',
    hue: 'neutral',
    ...(text !== undefined ? { text } : {}),
    ...overrides,
  };
}

function container(
  nodeId: NodeId,
  kind: ContainerKind,
  children: readonly NodeId[],
  overrides: Partial<
    Omit<PrimitiveDescriptor, 'nodeId' | 'container' | 'children'>
  > = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'none',
    decor: 'none',
    hue: 'neutral',
    container: kind,
    children,
    ...overrides,
  };
}

function tableDescriptor(
  nodeId: NodeId,
  tableMeta: DataTableMeta,
  overrides: Partial<
    Omit<PrimitiveDescriptor, 'nodeId' | 'container' | 'tableMeta'>
  > = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'none',
    decor: 'none',
    hue: 'blue',
    container: 'data-table',
    tableMeta,
    ...overrides,
  };
}

function computeArena(
  reader: DocReader,
  descriptors: readonly PrimitiveDescriptor[],
  options?: LayoutOptions,
): LayoutArena {
  const map = new Map<NodeId, PrimitiveDescriptor>();
  for (const descriptor of descriptors) map.set(descriptor.nodeId, descriptor);
  const arena = new LayoutArena(options?.measurer);
  arena.compute(
    reader,
    (_r, nodeId) => {
      const descriptor = map.get(nodeId);
      if (descriptor === undefined) {
        throw new Error(`Missing descriptor for node ${nodeId}`);
      }
      return descriptor;
    },
    options,
  );
  return arena;
}

function makeCamera(overrides: Partial<FrameCamera> = {}): FrameCamera {
  return {
    x: 0,
    y: 0,
    zoom: 1,
    viewportWidth: 800,
    viewportHeight: 600,
    ...overrides,
  };
}

function centerOf(rect: Rect): { readonly x: number; readonly y: number } {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

// ---------------------------------------------------------------------------
// Recording canvas + fake DOM
// ---------------------------------------------------------------------------

interface RecPathCommand {
  readonly op: string;
  readonly args: readonly number[];
}

interface RecCall {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly shadowBlur: number;
  readonly text?: string;
  readonly path?: readonly RecPathCommand[];
}

class RecordingContext {
  calls: RecCall[] = [];
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  globalAlpha = 1;
  font = '';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  shadowBlur = 0;
  shadowColor = '';
  shadowOffsetX = 0;
  shadowOffsetY = 0;

  private currentPath: RecPathCommand[] = [];

  private push(
    op: string,
    args: readonly unknown[],
    path?: readonly RecPathCommand[],
    text?: string,
  ): void {
    this.calls.push({
      op,
      args,
      fillStyle: String(this.fillStyle),
      strokeStyle: String(this.strokeStyle),
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      shadowBlur: this.shadowBlur,
      ...(text !== undefined ? { text } : {}),
      ...(path !== undefined ? { path } : {}),
    });
  }

  save(): void {
    this.push('save', []);
  }

  restore(): void {
    this.push('restore', []);
  }

  beginPath(): void {
    this.currentPath = [];
    this.push('beginPath', []);
  }

  closePath(): void {
    this.currentPath.push({ op: 'closePath', args: [] });
    this.push('closePath', []);
  }

  moveTo(x: number, y: number): void {
    this.currentPath.push({ op: 'moveTo', args: [x, y] });
    this.push('moveTo', [x, y]);
  }

  lineTo(x: number, y: number): void {
    this.currentPath.push({ op: 'lineTo', args: [x, y] });
    this.push('lineTo', [x, y]);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.currentPath.push({ op: 'quadraticCurveTo', args: [cpx, cpy, x, y] });
    this.push('quadraticCurveTo', [cpx, cpy, x, y]);
  }

  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void {
    this.currentPath.push({ op: 'arcTo', args: [x1, y1, x2, y2, radius] });
    this.push('arcTo', [x1, y1, x2, y2, radius]);
  }

  rect(x: number, y: number, width: number, height: number): void {
    this.currentPath.push({ op: 'rect', args: [x, y, width, height] });
    this.push('rect', [x, y, width, height]);
  }

  clip(): void {
    this.push('clip', []);
  }

  fill(): void {
    this.push('fill', [], this.currentPath.slice());
  }

  stroke(): void {
    this.push('stroke', [], this.currentPath.slice());
  }

  fillRect(x: number, y: number, width: number, height: number): void {
    this.push('fillRect', [x, y, width, height]);
  }

  strokeRect(x: number, y: number, width: number, height: number): void {
    this.push('strokeRect', [x, y, width, height]);
  }

  clearRect(x: number, y: number, width: number, height: number): void {
    this.push('clearRect', [x, y, width, height]);
  }

  fillText(text: string, x: number, y: number): void {
    this.push('fillText', [x, y], undefined, text);
  }

  measureText(text: string): TextMetrics {
    return { width: text.length * 7 } as unknown as TextMetrics;
  }

  setTransform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void {
    this.push('setTransform', [a, b, c, d, e, f]);
  }

  setLineDash(segments: readonly number[]): void {
    this.push('setLineDash', [segments]);
  }

  asContext(): CanvasRenderingContext2D {
    return this as unknown as CanvasRenderingContext2D;
  }
}

type FakeListener = (event: unknown) => void;

class FakeDocument {
  activeElement: FakeElement | null = null;
  private readonly _listeners = new Map<string, Set<FakeListener>>();

  createElement(tag: string): FakeElement {
    if (tag.toLowerCase() === 'canvas') {
      return new FakeCanvasElement(this, tag);
    }
    return new FakeElement(this, tag);
  }

  addEventListener(type: string, listener: FakeListener): void {
    let set = this._listeners.get(type);
    if (set === undefined) {
      set = new Set<FakeListener>();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: FakeListener): void {
    this._listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown): void {
    const set = this._listeners.get(type);
    if (set === undefined) return;
    for (const listener of [...set]) listener(event);
  }

  listenerCount(type: string): number {
    return this._listeners.get(type)?.size ?? 0;
  }
}

class FakeElement {
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly classes = new Set<string>();
  readonly classList: { add(name: string): void };
  parentNode: FakeElement | null = null;
  readonly ownerDocument: FakeDocument;
  readonly tagName: string;
  className = '';
  textContent = '';
  value = '';
  scrollHeight = 20;
  clientWidth = 0;
  clientHeight = 0;
  rect: Rect = { x: 0, y: 0, width: 800, height: 600 };

  private readonly _listeners = new Map<string, Set<FakeListener>>();
  private readonly _capturedPointers = new Set<number>();

  constructor(doc: FakeDocument, tagName = 'div') {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.classList = {
      add: (name: string): void => {
        this.classes.add(name);
      },
    };
  }

  getBoundingClientRect(): DOMRect {
    const { x, y, width, height } = this.rect;
    return {
      x,
      y,
      left: x,
      top: y,
      width,
      height,
      right: x + width,
      bottom: y + height,
      toJSON: () => ({
        x,
        y,
        left: x,
        top: y,
        width,
        height,
        right: x + width,
        bottom: y + height,
      }),
    } as unknown as DOMRect;
  }

  addEventListener(type: string, listener: FakeListener): void {
    let set = this._listeners.get(type);
    if (set === undefined) {
      set = new Set<FakeListener>();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: FakeListener): void {
    this._listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown): void {
    const set = this._listeners.get(type);
    if (set === undefined) return;
    for (const listener of [...set]) listener(event);
  }

  setPointerCapture(pointerId: number): void {
    this._capturedPointers.add(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this._capturedPointers.has(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this._capturedPointers.delete(pointerId);
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  }

  remove(): void {
    if (this.parentNode !== null) this.parentNode.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
}

class FakeCanvasElement extends FakeElement {
  readonly recorder: RecordingContext;
  readonly ctx: CanvasRenderingContext2D;

  constructor(doc: FakeDocument, tagName: string) {
    super(doc, tagName);
    this.recorder = new RecordingContext();
    this.ctx = this.recorder.asContext();
  }

  getContext(contextId: string): CanvasRenderingContext2D | null {
    return contextId === '2d' ? this.ctx : null;
  }
}

interface PointerEventOptions {
  readonly button?: number;
  readonly pointerId?: number;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly target?: unknown;
}

interface TestPointerEvent {
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly target?: unknown;
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
}

function makePointerEvent(
  clientX: number,
  clientY: number,
  options: PointerEventOptions = {},
): TestPointerEvent {
  return {
    button: options.button ?? 0,
    clientX,
    clientY,
    pointerId: options.pointerId ?? 1,
    shiftKey: options.shiftKey ?? false,
    altKey: options.altKey ?? false,
    ...(options.target !== undefined ? { target: options.target } : {}),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

interface TestKeyEvent {
  readonly key: string;
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
}

function makeKeyEvent(key: string): TestKeyEvent {
  return {
    key,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

interface HarnessOptions {
  readonly reader: DocReader;
  readonly layout: LayoutReader;
  readonly camera?: FrameCamera;
  readonly hostRect?: Rect;
  readonly initialSelection?: SemanticSelection | null;
  readonly getRange?: () => OverlayRangeVisual | null;
  readonly getStickyState?: () => StickyFrameState;
  readonly scrollBy?: (dxWorld: number, dyWorld: number) => void;
  readonly getSafeInsets?: () => ViewportSafeInsets;
}

function createHarness(options: HarnessOptions) {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  host.rect = options.hostRect ?? { x: 0, y: 0, width: 800, height: 600 };
  host.clientWidth = host.rect.width;
  host.clientHeight = host.rect.height;
  let camera = options.camera ?? makeCamera();
  let selection: SemanticSelection | null = options.initialSelection ?? null;

  const spies = {
    onSelectionChange: vi.fn((sel: SemanticSelection | null) => {
      selection = sel;
    }),
    onContextMenu: vi.fn(),
    onDoubleClick: vi.fn(),
    onColumnScale: vi.fn(),
    onColumnScaleCommit: vi.fn(),
    onColumnScaleCancel: vi.fn(),
    onTableHeaderClick: vi.fn(),
    onTableColumnReorder: vi.fn(),
    onTableColumnResize: vi.fn(),
    onTableColumnResizeCommit: vi.fn(),
    onTableColumnResizeCancel: vi.fn(),
    onTableColumnAutoFit: vi.fn(),
    onColResizeGuideChange: vi.fn(),
    onColReorderGuideChange: vi.fn(),
    onOverlayChange: vi.fn(),
    onHoverCommentChange: vi.fn(),
    onCommentClick: vi.fn(),
    onCommentDoubleClick: vi.fn(),
    onArmedClick: vi.fn(),
  };

  const callbacks: PointerControllerCallbacks = {
    onSelectionChange: (sel) => spies.onSelectionChange(sel),
    onContextMenu: (x, y, target) => spies.onContextMenu(x, y, target),
    onDoubleClick: (target) => spies.onDoubleClick(target),
    onColumnScale: (ids, delta, preview) =>
      spies.onColumnScale(ids, delta, preview),
    onColumnScaleCommit: (ids, cols) =>
      spies.onColumnScaleCommit(ids, cols),
    onColumnScaleCancel: (ids) => spies.onColumnScaleCancel(ids),
    onTableHeaderClick: (tableId, colKey, rect) =>
      spies.onTableHeaderClick(tableId, colKey, rect),
    onTableColumnReorder: (tableId, colKey, from, to) =>
      spies.onTableColumnReorder(tableId, colKey, from, to),
    onTableColumnResize: (tableId, colKey, width) =>
      spies.onTableColumnResize(tableId, colKey, width),
    onTableColumnResizeCommit: (tableId, colKey, width) =>
      spies.onTableColumnResizeCommit(tableId, colKey, width),
    onTableColumnResizeCancel: (tableId, colKey) =>
      spies.onTableColumnResizeCancel(tableId, colKey),
    onTableColumnAutoFit: (tableId, colKey) =>
      spies.onTableColumnAutoFit(tableId, colKey),
    onColResizeGuideChange: (guide) =>
      spies.onColResizeGuideChange(guide),
    onColReorderGuideChange: (guide) =>
      spies.onColReorderGuideChange(guide),
    onOverlayChange: (snapshot: PointerOverlaySnapshot) =>
      spies.onOverlayChange(snapshot),
    onHoverCommentChange: (target) => spies.onHoverCommentChange(target),
    onCommentClick: (target, opts) => spies.onCommentClick(target, opts),
    onCommentDoubleClick: (target) => spies.onCommentDoubleClick(target),
    onArmedClick: (target) => spies.onArmedClick(target),
  };

  const controller = new PointerController({
    host: host as unknown as HTMLElement,
    getCamera: () => camera,
    getLayout: () => options.layout,
    getReader: () => options.reader,
    getSelection: () => selection,
    getRangeVisual:
      options.getRange ??
      (() =>
        computeRangeVisual(
          selection,
          options.layout,
          options.reader,
          true,
        )),
    callbacks,
    ...(options.getStickyState !== undefined
      ? { getStickyState: options.getStickyState }
      : {}),
    ...(options.scrollBy !== undefined ? { scrollBy: options.scrollBy } : {}),
    ...(options.getSafeInsets !== undefined
      ? { getSafeInsets: options.getSafeInsets }
      : {}),
  });

  return {
    doc,
    host,
    controller,
    spies,
    getSelection: () => selection,
    getCamera: () => camera,
    setCamera: (next: FrameCamera): void => {
      camera = next;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// 1. Gap-proof drag selection
// ---------------------------------------------------------------------------

type GapKind = 'kv-grid' | 'stack' | 'matrix-grid' | 'inline-flow';

interface GapFixture {
  readonly reader: DocReader;
  readonly arena: LayoutArena;
  readonly containerId: NodeId;
  readonly childIds: readonly NodeId[];
  readonly horizontalGap: { readonly x: number; readonly y: number } | null;
  readonly verticalGap: { readonly x: number; readonly y: number } | null;
  readonly whitespacePoint: { readonly x: number; readonly y: number };
}

function buildGapFixture(kind: GapKind): GapFixture {
  const doc = new TestDoc();
  const childIds: NodeId[] = [];
  let containerId: NodeId;
  let descriptors: PrimitiveDescriptor[];

  if (kind === 'kv-grid') {
    const k1 = doc.allocLeaf('key1');
    const v1 = doc.allocLeaf('val1');
    const k2 = doc.allocLeaf('key2');
    const v2 = doc.allocLeaf('val2');
    childIds.push(k1, v1, k2, v2);
    containerId = doc.allocContainer(childIds);
    const wide = doc.allocLeaf(
      'a very wide sibling that stretches the root container width far to the right',
    );
    doc.setRootChildren([containerId, wide]);
    descriptors = [
      container(doc.rootId, 'stack', [containerId, wide]),
      container(containerId, 'kv-grid', childIds),
      leaf(k1, 'key1'),
      leaf(v1, 'val1'),
      leaf(k2, 'key2'),
      leaf(v2, 'val2'),
      leaf(wide),
    ];
  } else if (kind === 'stack') {
    const s0 = doc.allocLeaf('alpha');
    const s1 = doc.allocLeaf('beta');
    const s2 = doc.allocLeaf('gamma');
    childIds.push(s0, s1, s2);
    containerId = doc.allocContainer(childIds);
    const wide = doc.allocLeaf(
      'a very wide sibling that stretches the root container width far to the right',
    );
    doc.setRootChildren([containerId, wide]);
    descriptors = [
      container(doc.rootId, 'stack', [containerId, wide]),
      container(containerId, 'stack', childIds),
      leaf(s0, 'alpha'),
      leaf(s1, 'beta'),
      leaf(s2, 'gamma'),
      leaf(wide),
    ];
  } else if (kind === 'matrix-grid') {
    const m0 = doc.allocLeaf('m0');
    const m1 = doc.allocLeaf('m1');
    const m2 = doc.allocLeaf('m2');
    const m3 = doc.allocLeaf('m3');
    childIds.push(m0, m1, m2, m3);
    containerId = doc.allocContainer(childIds);
    const wide = doc.allocLeaf(
      'a very wide sibling that stretches the root container width far to the right',
    );
    doc.setRootChildren([containerId, wide]);
    descriptors = [
      container(doc.rootId, 'stack', [containerId, wide]),
      container(containerId, 'matrix-grid', childIds, { columns: 2 }),
      leaf(m0, 'm0'),
      leaf(m1, 'm1'),
      leaf(m2, 'm2'),
      leaf(m3, 'm3'),
      leaf(wide),
    ];
  } else {
    const f0 = doc.allocLeaf('first');
    const f1 = doc.allocLeaf('second');
    const f2 = doc.allocLeaf('third');
    childIds.push(f0, f1, f2);
    containerId = doc.allocContainer(childIds);
    const wide = doc.allocLeaf(
      'a very wide sibling that stretches the root container width far to the right',
    );
    doc.setRootChildren([containerId, wide]);
    descriptors = [
      container(doc.rootId, 'stack', [containerId, wide]),
      container(containerId, 'inline-flow', childIds),
      leaf(f0, 'first'),
      leaf(f1, 'second'),
      leaf(f2, 'third'),
      leaf(wide),
    ];
  }

  const reader = doc.build();
  const arena = computeArena(reader, descriptors);
  const boxes = childIds.map((id) => must(arena.getBox(id), 'child box'));
  const first = must(boxes[0], 'first child');
  const second = must(boxes[1], 'second child');
  const third = must(boxes[2], 'third child');
  const containerBox = must(arena.getBox(containerId), 'container box');
  const rootBox = must(arena.getBox(doc.rootId), 'root box');

  let horizontalGap: { x: number; y: number } | null = null;
  let verticalGap: { x: number; y: number } | null = null;

  if (Math.abs(first.rect.y - second.rect.y) <= 0.5) {
    horizontalGap = {
      x: (first.rect.x + first.rect.width + second.rect.x) / 2,
      y: first.rect.y + first.rect.height / 2,
    };
  }
  if (kind === 'kv-grid') {
    verticalGap = {
      x: first.rect.x + first.rect.width / 2,
      y: (first.rect.y + first.rect.height + third.rect.y) / 2,
    };
  } else if (kind === 'stack') {
    verticalGap = {
      x: first.rect.x + first.rect.width / 2,
      y: (first.rect.y + first.rect.height + second.rect.y) / 2,
    };
  } else if (kind === 'matrix-grid') {
    verticalGap = {
      x: first.rect.x + first.rect.width / 2,
      y: (first.rect.y + first.rect.height + third.rect.y) / 2,
    };
  }

  return {
    reader,
    arena,
    containerId,
    childIds,
    horizontalGap,
    verticalGap,
    whitespacePoint: {
      x: Math.min(
        rootBox.rect.x + rootBox.rect.width - 2,
        containerBox.rect.x + containerBox.rect.width + 12,
      ),
      y: first.rect.y + first.rect.height / 2,
    },
  };
}

describe('Wave 6C — gap-proof range drag selection', () => {
  const kinds: readonly GapKind[] = [
    'kv-grid',
    'stack',
    'matrix-grid',
    'inline-flow',
  ];

  for (const kind of kinds) {
    it(`never flashes parent while dragging across 1px gaps and right whitespace in ${kind}`, () => {
      const fx = buildGapFixture(kind);
      const camera = makeCamera();
      const h = createHarness({
        reader: fx.reader,
        layout: fx.arena,
        camera,
      });
      const firstBox = must(fx.arena.getBox(fx.childIds[0]!), 'first box');
      const start = centerOf(firstBox.rect);

      h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
      expect(h.getSelection()).toEqual({
        type: 'nodes',
        anchorId: fx.childIds[0],
        focusId: fx.childIds[0],
        nodeIds: [fx.childIds[0]],
      });

      const gapPoints: Array<{ x: number; y: number }> = [];
      if (fx.horizontalGap !== null) gapPoints.push(fx.horizontalGap);
      if (fx.verticalGap !== null) gapPoints.push(fx.verticalGap);
      expect(gapPoints.length).toBeGreaterThan(0);

      const allowed = new Set(fx.childIds);
      const assertNoParentFlash = (): void => {
        for (const call of h.spies.onSelectionChange.mock.calls) {
          const sel = call[0] as SemanticSelection | null;
          if (sel === null || sel.type !== 'nodes') continue;
          for (const id of sel.nodeIds) {
            expect(allowed.has(id)).toBe(true);
            expect(id).not.toBe(fx.containerId);
          }
          expect(allowed.has(sel.anchorId)).toBe(true);
          expect(allowed.has(sel.focusId)).toBe(true);
        }
      };

      for (const gap of gapPoints) {
        // The raw hit-test returns the parent container on the 1px seam.
        const rawHit = fx.arena.hitTest(gap.x, gap.y, camera);
        expect(rawHit.kind).toBe('node');
        if (rawHit.kind === 'node') {
          expect(rawHit.nodeId).toBe(fx.containerId);
        }
        h.host.dispatch('pointermove', makePointerEvent(gap.x, gap.y));
        expect(h.controller.mode).toBe('dragging-select');
        assertNoParentFlash();
      }

      // Drag into right-side whitespace inside the root container.
      h.host.dispatch(
        'pointermove',
        makePointerEvent(fx.whitespacePoint.x, fx.whitespacePoint.y),
      );
      assertNoParentFlash();

      h.host.dispatch(
        'pointerup',
        makePointerEvent(fx.whitespacePoint.x, fx.whitespacePoint.y),
      );
      expect(h.controller.mode).toBe('idle');
      assertNoParentFlash();
    });
  }

  it('snaps pointerdown on a 1px inter-child seam to the child but keeps outer rails selecting the container', () => {
    const fx = buildGapFixture('stack');
    const camera = makeCamera();
    const gap = must(fx.verticalGap, 'stack vertical gap');
    const rawHit = fx.arena.hitTest(gap.x, gap.y, camera);
    expect(rawHit.kind).toBe('node');
    if (rawHit.kind === 'node') {
      expect(rawHit.nodeId).toBe(fx.containerId);
    }

    const seamHarness = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
    });
    seamHarness.host.dispatch('pointerdown', makePointerEvent(gap.x, gap.y));
    const sel = seamHarness.getSelection();
    expect(sel?.type).toBe('nodes');
    if (sel?.type === 'nodes') {
      expect(sel.nodeIds).toHaveLength(1);
      expect(fx.childIds).toContain(sel.nodeIds[0]);
      expect(sel.nodeIds[0]).not.toBe(fx.containerId);
    }
    seamHarness.controller.dispose();

    // Outer sbracket / hint-bar rails still select the container itself.
    for (const decor of ['sbracket', 'hint-bar'] as const) {
      const doc = new TestDoc();
      const c0 = doc.allocLeaf('one');
      const c1 = doc.allocLeaf('two');
      const railContainer = doc.allocContainer([c0, c1]);
      const wide = doc.allocLeaf(
        'wide sibling to give the root container plenty of horizontal extent',
      );
      doc.setRootChildren([railContainer, wide]);
      const reader = doc.build();
      const arena = computeArena(reader, [
        container(doc.rootId, 'stack', [railContainer, wide]),
        container(railContainer, 'stack', [c0, c1], { decor }),
        leaf(c0, 'one'),
        leaf(c1, 'two'),
        leaf(wide),
      ]);
      const box = must(arena.getBox(railContainer), 'rail container box');
      const childBox = must(arena.getBox(c0), 'rail child box');
      const railX = box.rect.x + 1;
      const railY = childBox.rect.y + childBox.rect.height / 2;
      const rawRailHit = arena.hitTest(railX, railY, camera);
      expect(rawRailHit.kind).toBe('node');
      if (rawRailHit.kind === 'node') {
        expect(rawRailHit.nodeId).toBe(railContainer);
      }
      const railHarness = createHarness({ reader, layout: arena, camera });
      railHarness.host.dispatch(
        'pointerdown',
        makePointerEvent(railX, railY),
      );
      expect(railHarness.getSelection()).toEqual({
        type: 'nodes',
        anchorId: railContainer,
        focusId: railContainer,
        nodeIds: [railContainer],
      });
      railHarness.controller.dispose();
    }
  });

  it('Shift+Click on a 1px gap inside a container extends range without flashing the parent', () => {
    const fx = buildGapFixture('stack');
    const camera = makeCamera();
    const boxes = fx.childIds.map((id) =>
      must(fx.arena.getBox(id), 'stack child box'),
    );
    const s1 = must(boxes[1], 's1');
    const s2 = must(boxes[2], 's2');
    const gap = {
      x: s1.rect.x + s1.rect.width / 2,
      y: (s1.rect.y + s1.rect.height + s2.rect.y) / 2,
    };
    const rawHit = fx.arena.hitTest(gap.x, gap.y, camera);
    expect(rawHit.kind).toBe('node');
    if (rawHit.kind === 'node') {
      expect(rawHit.nodeId).toBe(fx.containerId);
    }

    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
      initialSelection: {
        type: 'nodes',
        anchorId: fx.childIds[0],
        focusId: fx.childIds[0],
        nodeIds: [fx.childIds[0]],
      },
    });
    h.host.dispatch(
      'pointerdown',
      makePointerEvent(gap.x, gap.y, { shiftKey: true }),
    );
    expect(h.spies.onSelectionChange).toHaveBeenCalled();
    const sel = h.getSelection();
    expect(sel).toEqual({
      type: 'nodes',
      anchorId: fx.childIds[0],
      focusId: fx.childIds[2],
      nodeIds: [...fx.childIds],
    });
    for (const call of h.spies.onSelectionChange.mock.calls) {
      const emitted = call[0] as SemanticSelection | null;
      if (emitted === null || emitted.type !== 'nodes') continue;
      expect(emitted.nodeIds).not.toContain(fx.containerId);
    }
  });

  it('cross-DataTable node drag selects [anchor, tableId] smoothly without flickering', () => {
    const doc = new TestDoc();
    const scalar = doc.allocLeaf('scalar anchor');
    const row1 = doc.allocLeaf('r1');
    const row2 = doc.allocLeaf('r2');
    const tableId = doc.allocContainer([row1, row2]);
    doc.setRootChildren([scalar, tableId]);
    const reader = doc.build();
    const columns: readonly TableColumnDef[] = [
      { key: 'a', title: 'A', width: 80 },
      { key: 'b', title: 'B', width: 80 },
    ];
    const arena = computeArena(reader, [
      container(doc.rootId, 'stack', [scalar, tableId]),
      leaf(scalar, 'scalar anchor'),
      tableDescriptor(tableId, {
        columns,
        rowIds: [row1, row2],
        totalRows: 2,
      }),
      leaf(row1, 'r1'),
      leaf(row2, 'r2'),
    ]);
    const camera = makeCamera();
    const scalarBox = must(arena.getBox(scalar), 'scalar box');
    const region = must(arena.getTableRegion(tableId), 'table region');
    const cellRect = must(
      region.getCellRect(row1, 'b'),
      'table cell rect',
    );
    const scalarPoint = centerOf(scalarBox.rect);
    const cellPoint = centerOf(cellRect);
    const gapPoint = {
      x: cellRect.x + cellRect.width + 0.5,
      y: cellPoint.y,
    };

    const h = createHarness({ reader, layout: arena, camera });
    h.host.dispatch(
      'pointerdown',
      makePointerEvent(scalarPoint.x, scalarPoint.y),
    );
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: scalar,
      focusId: scalar,
      nodeIds: [scalar],
    });

    h.spies.onSelectionChange.mockClear();
    h.host.dispatch('pointermove', makePointerEvent(cellPoint.x, cellPoint.y));
    expect(h.controller.mode).toBe('dragging-select');
    const expected = {
      type: 'nodes',
      anchorId: scalar,
      focusId: tableId,
      nodeIds: [scalar, tableId],
    };
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith(expected);

    // Sweep across a cell seam and into whitespace: no parent/root flicker.
    h.host.dispatch('pointermove', makePointerEvent(gapPoint.x, gapPoint.y));
    h.host.dispatch(
      'pointermove',
      makePointerEvent(cellPoint.x + 300, cellPoint.y),
    );
    const dragCalls = h.spies.onSelectionChange.mock.calls;
    expect(dragCalls.length).toBeGreaterThanOrEqual(1);
    for (const call of dragCalls) {
      expect(call[0]).toEqual(expected);
    }
    h.host.dispatch('pointerup', makePointerEvent(cellPoint.x + 300, cellPoint.y));
  });
});

// ---------------------------------------------------------------------------
// 2. Frozen-column cell drag fix
// ---------------------------------------------------------------------------

describe('Wave 6C — frozen-column cell drag', () => {
  it('keeps focus in column 0 across a 1px gridline inside the frozen band', () => {
    const doc = new TestDoc();
    const row1 = doc.allocLeaf('r1');
    const row2 = doc.allocLeaf('r2');
    doc.setRootChildren([row1, row2]);
    const reader = doc.build();
    const columns: readonly TableColumnDef[] = [
      { key: 'c0', title: 'C0', width: 80 },
      { key: 'c1', title: 'C1', width: 80 },
      { key: 'c2', title: 'C2', width: 80 },
      { key: 'c3', title: 'C3', width: 80 },
    ];
    const arena = computeArena(reader, [
      tableDescriptor(doc.rootId, {
        columns,
        rowIds: [row1, row2],
        totalRows: 2,
        frozenLeftCols: 2,
      }),
      leaf(row1, 'r1'),
      leaf(row2, 'r2'),
    ]);
    const region = must(
      arena.getTableRegion(doc.rootId),
      'frozen table region',
    );
    const camera = makeCamera({
      x: region.rect.x + 100,
      y: 0,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const geom = must(
      solveStickyLayout(arena, camera).tables.get(doc.rootId),
      'sticky table geometry',
    );
    expect(geom.isLeftFrozen).toBe(true);
    expect(geom.frozenColCount).toBe(2);

    const startX = geom.frozenOriginX + 10;
    const startY = region.rowsStartY + 4;
    // 1px gap between visual frozen col0 and col1: raw col2 lies underneath
    // the frozen band at this world X, which used to steal focus.
    const gapX =
      geom.frozenOriginX +
      (region.colX[0]! - region.rect.x) +
      region.colWidths[0]! +
      0.5;

    const h = createHarness({ reader, layout: arena, camera });
    h.host.dispatch(
      'pointerdown',
      makePointerEvent(startX - camera.x, startY - camera.y),
    );
    expect(h.getSelection()).toEqual({
      type: 'cells',
      containerId: doc.rootId,
      anchor: { rowId: row1, colKey: 'c0' },
      focus: { rowId: row1, colKey: 'c0' },
    });
    h.host.dispatch(
      'pointermove',
      makePointerEvent(gapX - camera.x, startY - camera.y),
    );
    expect(h.controller.mode).toBe('dragging-select');
    expect(h.getSelection()).toEqual({
      type: 'cells',
      containerId: doc.rootId,
      anchor: { rowId: row1, colKey: 'c0' },
      focus: { rowId: row1, colKey: 'c0' },
    });
    h.host.dispatch(
      'pointerup',
      makePointerEvent(gapX - camera.x, startY - camera.y),
    );
  });

  it('clamps to frozen column 0 when dragging left of frozenOriginX', () => {
    const doc = new TestDoc();
    const row1 = doc.allocLeaf('r1');
    const row2 = doc.allocLeaf('r2');
    doc.setRootChildren([row1, row2]);
    const reader = doc.build();
    const columns: readonly TableColumnDef[] = [
      { key: 'c0', title: 'C0', width: 80 },
      { key: 'c1', title: 'C1', width: 80 },
      { key: 'c2', title: 'C2', width: 80 },
      { key: 'c3', title: 'C3', width: 80 },
    ];
    const arena = computeArena(reader, [
      tableDescriptor(doc.rootId, {
        columns,
        rowIds: [row1, row2],
        totalRows: 2,
        frozenLeftCols: 2,
      }),
      leaf(row1, 'r1'),
      leaf(row2, 'r2'),
    ]);
    const region = must(
      arena.getTableRegion(doc.rootId),
      'frozen table region',
    );
    const camera = makeCamera({
      x: region.rect.x + 100,
      y: 0,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const geom = must(
      solveStickyLayout(arena, camera).tables.get(doc.rootId),
      'sticky table geometry',
    );
    expect(geom.isLeftFrozen).toBe(true);
    expect(geom.frozenColCount).toBe(2);

    const startX = geom.frozenOriginX + 10;
    const startY = region.rowsStartY + 4;
    const leftOfFrozenX = geom.frozenOriginX - 20;

    const h = createHarness({ reader, layout: arena, camera });
    h.host.dispatch(
      'pointerdown',
      makePointerEvent(startX - camera.x, startY - camera.y),
    );
    h.host.dispatch(
      'pointermove',
      makePointerEvent(leftOfFrozenX - camera.x, startY - camera.y),
    );
    expect(h.controller.mode).toBe('dragging-select');
    expect(h.getSelection()).toEqual({
      type: 'cells',
      containerId: doc.rootId,
      anchor: { rowId: row1, colKey: 'c0' },
      focus: { rowId: row1, colKey: 'c0' },
    });
    const selection = h.getSelection();
    if (selection?.type === 'cells') {
      expect(selection.focus.colKey).not.toBe('c2');
    }
    h.host.dispatch(
      'pointerup',
      makePointerEvent(leftOfFrozenX - camera.x, startY - camera.y),
    );
  });
});

// ---------------------------------------------------------------------------
// 3. DataTable column header drag-reorder
// ---------------------------------------------------------------------------

interface TableFixtureOptions {
  readonly columns: readonly TableColumnDef[];
  readonly meta?: Partial<DataTableMeta>;
  readonly rowCount?: number;
}

function buildTableFixture(options: TableFixtureOptions) {
  const doc = new TestDoc();
  const rowIds: NodeId[] = [];
  for (let i = 0; i < (options.rowCount ?? 2); i++) {
    rowIds.push(doc.allocLeaf(`r${i}`));
  }
  doc.setRootChildren(rowIds);
  const reader = doc.build();
  const meta: DataTableMeta = {
    columns: options.columns,
    rowIds,
    totalRows: rowIds.length,
    ...options.meta,
  };
  const arena = computeArena(reader, [
    tableDescriptor(doc.rootId, meta),
    ...rowIds.map((id, index) => leaf(id, `r${index}`)),
  ]);
  const region = must(arena.getTableRegion(doc.rootId), 'table region');
  return { doc, reader, arena, region, rowIds, tableId: doc.rootId };
}

describe('Wave 6C — DataTable column header drag-reorder', () => {
  const columns: readonly TableColumnDef[] = [
    { key: 'a', title: 'Alpha', width: 80 },
    { key: 'b', title: 'Beta', width: 80 },
    { key: 'c', title: 'Gamma', width: 80 },
  ];

  it('fires onTableHeaderClick for a plain click and never reorders', () => {
    const fx = buildTableFixture({ columns });
    const camera = makeCamera();
    const header = fx.region.headers[0]!;
    const point = centerOf(header.rect);
    const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });

    h.host.dispatch('pointerdown', makePointerEvent(point.x, point.y));
    expect(h.controller.mode).toBe('pressing');
    h.host.dispatch('pointerup', makePointerEvent(point.x, point.y));
    expect(h.controller.mode).toBe('idle');
    expect(h.spies.onTableHeaderClick).toHaveBeenCalledTimes(1);
    expect(h.spies.onTableHeaderClick).toHaveBeenLastCalledWith(
      fx.tableId,
      'a',
      header.rect,
    );
    expect(h.spies.onTableColumnReorder).not.toHaveBeenCalled();
    expect(h.spies.onColReorderGuideChange).not.toHaveBeenCalled();
  });

  it('drags >=4px, reports showDropLine transitions and commits onTableColumnReorder', () => {
    const fx = buildTableFixture({ columns });
    const camera = makeCamera();
    const headerB = fx.region.headers[1]!;
    const headerC = fx.region.headers[2]!;
    const startX = headerB.rect.x + 10;
    const startY = headerB.rect.y + headerB.rect.height / 2;
    const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });

    h.host.dispatch('pointerdown', makePointerEvent(startX, startY));
    expect(h.controller.mode).toBe('pressing');
    // Vertical move crosses threshold while staying over fromIndex.
    h.host.dispatch('pointermove', makePointerEvent(startX, startY + 5));
    expect(h.controller.mode).toBe('dragging-col-reorder');
    expect(h.host.style.cursor).toBe('grabbing');
    let guide = must(h.controller.colReorderGuide, 'guide at fromIndex');
    expect(guide.showDropLine).toBe(false);
    expect(h.spies.onColReorderGuideChange).toHaveBeenLastCalledWith(guide);

    // Move just right of column B's midpoint -> targetSlot = fromIndex + 1.
    const midB = headerB.rect.x + headerB.rect.width / 2;
    h.host.dispatch(
      'pointermove',
      makePointerEvent(midB + 10, startY),
    );
    guide = must(h.controller.colReorderGuide, 'guide at fromIndex+1');
    expect(guide.showDropLine).toBe(false);

    // Move past the midpoint of column C -> valid drop slot after C.
    const pastC =
      headerC.rect.x + headerC.rect.width + 10;
    h.host.dispatch('pointermove', makePointerEvent(pastC, startY));
    guide = must(h.controller.colReorderGuide, 'guide after C');
    expect(guide.showDropLine).toBe(true);
    expect(guide.title).toBe('Beta');
    expect(guide.colKey).toBe('b');
    expect(guide.sourceRect.x).toBe(headerB.rect.x);
    expect(guide.sourceRect.width).toBe(headerB.rect.width);
    expect(guide.dropLineX).toBe(headerC.rect.x + headerC.rect.width);
    expect(guide.dropLineY1).toBe(fx.region.rect.y);
    expect(guide.dropLineY2).toBeGreaterThanOrEqual(guide.dropLineY1);

    h.host.dispatch('pointerup', makePointerEvent(pastC, startY));
    expect(h.controller.mode).toBe('idle');
    expect(h.controller.colReorderGuide).toBeNull();
    expect(h.spies.onTableColumnReorder).toHaveBeenCalledTimes(1);
    expect(h.spies.onTableColumnReorder).toHaveBeenLastCalledWith(
      fx.tableId,
      'b',
      1,
      2,
    );
    expect(h.spies.onTableHeaderClick).not.toHaveBeenCalled();
  });

  it('allows dragging col 0 on object-arrays and commits col 1 -> slot 0 as toIndex 0', () => {
    const fx = buildTableFixture({
      columns,
      meta: { frozenLeftCols: 1 },
    });
    const camera = makeCamera();
    const header0 = fx.region.headers[0]!;
    const header1 = fx.region.headers[1]!;

    // col 0 is draggable even though frozenLeftCols=1 (pinned === undefined).
    const dragCol0 = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
    });
    const p0 = centerOf(header0.rect);
    dragCol0.host.dispatch('pointerdown', makePointerEvent(p0.x, p0.y));
    dragCol0.host.dispatch('pointermove', makePointerEvent(p0.x + 6, p0.y));
    expect(dragCol0.controller.mode).toBe('dragging-col-reorder');
    dragCol0.controller.cancelActiveDrag();
    dragCol0.controller.dispose();

    // Drag col 1 to slot 0 -> toIndex 0.
    const dragCol1 = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
    });
    const p1 = centerOf(header1.rect);
    dragCol1.host.dispatch('pointerdown', makePointerEvent(p1.x, p1.y));
    dragCol1.host.dispatch(
      'pointermove',
      makePointerEvent(header0.rect.x + 4, p1.y),
    );
    const guide = must(dragCol1.controller.colReorderGuide, 'slot 0 guide');
    expect(guide.showDropLine).toBe(true);
    expect(guide.dropLineX).toBe(header0.rect.x);
    dragCol1.host.dispatch(
      'pointerup',
      makePointerEvent(header0.rect.x + 4, p1.y),
    );
    expect(dragCol1.spies.onTableColumnReorder).toHaveBeenCalledTimes(1);
    expect(dragCol1.spies.onTableColumnReorder).toHaveBeenLastCalledWith(
      fx.tableId,
      'b',
      1,
      0,
    );
  });

  it('treats $key pinned and _extra as non-draggable and clamps drags to normal slots', () => {
    const homColumns: readonly TableColumnDef[] = [
      { key: '$key', title: 'Key', width: 80, pinned: 'left' },
      { key: 'a', title: 'A', width: 80 },
      { key: 'b', title: 'B', width: 80 },
      { key: '_extra', title: '+', width: 40, isExtra: true },
    ];
    const fx = buildTableFixture({
      columns: homColumns,
      meta: { getExtraCount: () => 1 },
    });
    const camera = makeCamera();
    const keyHeader = fx.region.headers[0]!;
    const aHeader = fx.region.headers[1]!;
    const bHeader = fx.region.headers[2]!;
    const extraHeader = fx.region.headers[3]!;

    for (const header of [keyHeader, extraHeader]) {
      const h = createHarness({
        reader: fx.reader,
        layout: fx.arena,
        camera,
      });
      const point = centerOf(header.rect);
      h.host.dispatch('pointerdown', makePointerEvent(point.x, point.y));
      expect(h.controller.mode).toBe('pressing');
      h.host.dispatch(
        'pointermove',
        makePointerEvent(point.x + 25, point.y),
      );
      expect(h.controller.mode).toBe('pressing');
      expect(h.controller.colReorderGuide).toBeNull();
      h.host.dispatch('pointerup', makePointerEvent(point.x + 25, point.y));
      expect(h.spies.onTableHeaderClick).toHaveBeenCalledTimes(1);
      expect(h.spies.onTableColumnReorder).not.toHaveBeenCalled();
      h.controller.dispose();
    }

    // Drag data col b left past $key: targetSlot clamps to minSlot = 1.
    const leftHarness = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
    });
    const bPoint = centerOf(bHeader.rect);
    leftHarness.host.dispatch(
      'pointerdown',
      makePointerEvent(bPoint.x, bPoint.y),
    );
    leftHarness.host.dispatch(
      'pointermove',
      makePointerEvent(aHeader.rect.x - 100, bPoint.y),
    );
    let guide = must(leftHarness.controller.colReorderGuide, 'left clamp guide');
    expect(guide.showDropLine).toBe(true);
    expect(guide.dropLineX).toBe(aHeader.rect.x);
    expect(guide.ghostRect.x).toBeGreaterThanOrEqual(
      keyHeader.rect.x + keyHeader.rect.width,
    );
    leftHarness.host.dispatch(
      'pointerup',
      makePointerEvent(aHeader.rect.x - 100, bPoint.y),
    );
    expect(leftHarness.spies.onTableColumnReorder).toHaveBeenLastCalledWith(
      fx.tableId,
      'b',
      2,
      1,
    );

    // Drag data col a right past _extra: targetSlot clamps to maxSlot = 3.
    const rightHarness = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
    });
    const aPoint = centerOf(aHeader.rect);
    rightHarness.host.dispatch(
      'pointerdown',
      makePointerEvent(aPoint.x, aPoint.y),
    );
    rightHarness.host.dispatch(
      'pointermove',
      makePointerEvent(extraHeader.rect.x + 200, aPoint.y),
    );
    guide = must(rightHarness.controller.colReorderGuide, 'right clamp guide');
    expect(guide.showDropLine).toBe(true);
    expect(guide.dropLineX).toBe(bHeader.rect.x + bHeader.rect.width);
    rightHarness.host.dispatch(
      'pointerup',
      makePointerEvent(extraHeader.rect.x + 200, aPoint.y),
    );
    expect(rightHarness.spies.onTableColumnReorder).toHaveBeenLastCalledWith(
      fx.tableId,
      'a',
      1,
      2,
    );
  });

  it('computes sticky + left-frozen visual X, drop slot and guide bounds when scrolled', () => {
    const stickyColumns: readonly TableColumnDef[] = [
      { key: 'a', title: 'A', width: 80 },
      { key: 'b', title: 'B', width: 80 },
      { key: 'c', title: 'C', width: 80 },
    ];
    const fx = buildTableFixture({
      columns: stickyColumns,
      rowCount: 24,
      meta: {
        frozenLeftCols: 1,
        footerSummary: {
          a: { text: 'sumA' },
          b: { text: 'sumB' },
          c: { text: 'sumC' },
        },
      },
    });
    const camera = makeCamera({
      x: fx.region.rect.x + 40,
      y: fx.region.rect.y + 150,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 200,
    });
    const geom = must(
      solveStickyLayout(fx.arena, camera).tables.get(fx.tableId),
      'sticky geometry',
    );
    expect(geom.isLeftFrozen).toBe(true);
    expect(geom.isHeaderSticky).toBe(true);
    expect(geom.isFooterSticky).toBe(true);
    expect(geom.footerY).toBeDefined();
    const frozenRight = geom.frozenOriginX + geom.frozenWidth;
    const startWorldX = Math.max(fx.region.colX[1]!, frozenRight) + 10;
    const startWorldY = geom.headerY + fx.region.headerHeight / 2;
    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
    });

    h.host.dispatch(
      'pointerdown',
      makePointerEvent(startWorldX - camera.x, startWorldY - camera.y),
    );
    expect(h.controller.mode).toBe('pressing');

    const dropWorldX = geom.frozenOriginX + 10;
    h.host.dispatch(
      'pointermove',
      makePointerEvent(dropWorldX - camera.x, startWorldY - camera.y),
    );
    expect(h.controller.mode).toBe('dragging-col-reorder');
    const guide = must(h.controller.colReorderGuide, 'sticky guide');
    expect(guide.colKey).toBe('b');
    expect(guide.sourceRect.x).toBe(fx.region.colX[1]);
    expect(guide.sourceRect.y).toBe(geom.headerY);
    expect(guide.sourceRect.height).toBe(fx.region.headerHeight);
    expect(guide.dropLineX).toBe(geom.frozenOriginX);
    expect(guide.dropLineY1).toBe(geom.headerY);
    const footerRect = must(fx.region.footerRect, 'footer rect');
    expect(guide.dropLineY2).toBe(
      Math.min(
        footerRect.y + footerRect.height,
        must(geom.footerY, 'sticky footerY') + footerRect.height,
      ),
    );
    expect(guide.ghostRect.y).toBe(geom.headerY);
    expect(guide.ghostRect.x).toBe(
      Math.max(fx.region.rect.x, camera.x),
    );
    expect(guide.showDropLine).toBe(true);

    h.host.dispatch(
      'pointerup',
      makePointerEvent(dropWorldX - camera.x, startWorldY - camera.y),
    );
    expect(h.spies.onTableColumnReorder).toHaveBeenCalledTimes(1);
    expect(h.spies.onTableColumnReorder).toHaveBeenLastCalledWith(
      fx.tableId,
      'b',
      1,
      0,
    );
  });

  it('aborts via Escape, pointercancel and cancelActiveDrag without commit or click', () => {
    const fx = buildTableFixture({ columns });
    const camera = makeCamera();
    const headerB = fx.region.headers[1]!;
    const start = centerOf(headerB.rect);

    // Escape during drag.
    {
      const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });
      h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
      h.host.dispatch('pointermove', makePointerEvent(start.x + 100, start.y));
      expect(h.controller.mode).toBe('dragging-col-reorder');
      expect(h.controller.colReorderGuide).not.toBeNull();
      expect(h.doc.listenerCount('keydown')).toBe(1);
      const escape = makeKeyEvent('Escape');
      h.doc.dispatch('keydown', escape);
      expect(escape.preventDefault).toHaveBeenCalledTimes(1);
      expect(escape.stopPropagation).toHaveBeenCalledTimes(1);
      expect(h.controller.mode).toBe('idle');
      expect(h.controller.colReorderGuide).toBeNull();
      expect(h.spies.onColReorderGuideChange).toHaveBeenLastCalledWith(null);
      expect(h.spies.onTableColumnReorder).not.toHaveBeenCalled();
      expect(h.spies.onTableHeaderClick).not.toHaveBeenCalled();
      expect(h.doc.listenerCount('keydown')).toBe(0);
      expect(h.host.hasPointerCapture(1)).toBe(false);
      h.controller.dispose();
    }

    // pointercancel during drag.
    {
      const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });
      h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
      h.host.dispatch('pointermove', makePointerEvent(start.x + 100, start.y));
      expect(h.controller.mode).toBe('dragging-col-reorder');
      h.host.dispatch(
        'pointercancel',
        makePointerEvent(start.x + 100, start.y),
      );
      expect(h.controller.mode).toBe('idle');
      expect(h.controller.colReorderGuide).toBeNull();
      expect(h.spies.onTableColumnReorder).not.toHaveBeenCalled();
      expect(h.spies.onTableHeaderClick).not.toHaveBeenCalled();
      expect(h.doc.listenerCount('keydown')).toBe(0);
      h.controller.dispose();
    }

    // cancelActiveDrag() API.
    {
      const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });
      expect(h.controller.cancelActiveDrag()).toBe(false);
      h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
      h.host.dispatch('pointermove', makePointerEvent(start.x + 100, start.y));
      expect(h.controller.mode).toBe('dragging-col-reorder');
      expect(h.controller.cancelActiveDrag()).toBe(true);
      expect(h.controller.mode).toBe('idle');
      expect(h.controller.colReorderGuide).toBeNull();
      expect(h.spies.onTableColumnReorder).not.toHaveBeenCalled();
      expect(h.spies.onTableHeaderClick).not.toHaveBeenCalled();
      expect(h.controller.cancelActiveDrag()).toBe(false);
      h.controller.dispose();
    }
  });

  it('omits colReorderGuide and hoveredComment keys from PointerOverlaySnapshot when null', () => {
    const fx = buildTableFixture({ columns });
    const camera = makeCamera();
    const header = fx.region.headers[0]!;
    const point = centerOf(header.rect);
    const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });
    h.host.dispatch('pointerdown', makePointerEvent(point.x, point.y));
    h.host.dispatch('pointermove', makePointerEvent(point.x + 100, point.y));
    const dragSnap = must(
      h.spies.onOverlayChange.mock.calls.at(-1)?.[0] as
        | PointerOverlaySnapshot
        | undefined,
      'drag overlay snapshot',
    );
    expect(dragSnap.colReorderGuide).toBe(h.controller.colReorderGuide);
    expect('hoveredComment' in dragSnap).toBe(false);

    expect(h.controller.cancelActiveDrag()).toBe(true);
    const clearedSnap = must(
      h.spies.onOverlayChange.mock.calls.at(-1)?.[0] as
        | PointerOverlaySnapshot
        | undefined,
      'cleared overlay snapshot',
    );
    expect('colReorderGuide' in clearedSnap).toBe(false);
    expect('hoveredComment' in clearedSnap).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. Column resize fixes
// ---------------------------------------------------------------------------

describe('Wave 6C — column resize fixes', () => {
  const columns: readonly TableColumnDef[] = [
    { key: 'a', title: 'A', width: 100, minWidth: 60, maxWidth: 180 },
    { key: 'b', title: 'B', width: 100, minWidth: 60, maxWidth: 180 },
    { key: 'c', title: 'C', width: 100, minWidth: 60, maxWidth: 180 },
  ];

  it('does not snap width back after horizontal scroll during resize', () => {
    const fx = buildTableFixture({ columns });
    const camera = makeCamera();
    const region = fx.region;
    const edgeX = region.colX[0]! + region.colWidths[0]!;
    const headerY = region.rect.y + region.headerHeight / 2;
    const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });

    h.host.dispatch('pointerdown', makePointerEvent(edgeX, headerY));
    expect(h.controller.mode).toBe('pressing');
    h.host.dispatch('pointermove', makePointerEvent(edgeX + 20, headerY));
    expect(h.controller.mode).toBe('dragging-col-resize');
    expect(h.spies.onTableColumnResize).toHaveBeenLastCalledWith(
      fx.tableId,
      'a',
      120,
    );
    expect(h.controller.colResizeGuide?.x).toBe(region.colX[0]! + 120);

    // Scroll camera right by 50 while keeping the same world pointer position.
    const nextCamera = makeCamera({ ...camera, x: 50 });
    h.setCamera(nextCamera);
    h.host.dispatch('pointermove', makePointerEvent(edgeX + 20 - 50, headerY));
    expect(h.spies.onTableColumnResize).toHaveBeenLastCalledWith(
      fx.tableId,
      'a',
      120,
    );
    expect(h.controller.colResizeGuide?.x).toBe(region.colX[0]! + 120);
    h.host.dispatch('pointerup', makePointerEvent(edgeX + 20 - 50, headerY));
    expect(h.spies.onTableColumnResizeCommit).toHaveBeenLastCalledWith(
      fx.tableId,
      'a',
      120,
    );
  });

  it('resizes a frozen column smoothly without horizontal scroll drift', () => {
    const fx = buildTableFixture({
      columns,
      meta: { frozenLeftCols: 2 },
    });
    const region = fx.region;
    const camera = makeCamera({
      x: region.rect.x + 100,
      y: 0,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const geom = must(
      solveStickyLayout(fx.arena, camera).tables.get(fx.tableId),
      'frozen geometry',
    );
    expect(geom.isLeftFrozen).toBe(true);
    const edgeWorldX = geom.frozenOriginX + region.colWidths[0]!;
    const headerWorldY = geom.headerY + region.headerHeight / 2;
    const startClientX = edgeWorldX - camera.x;
    const startClientY = headerWorldY - camera.y;
    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera,
    });

    h.host.dispatch(
      'pointerdown',
      makePointerEvent(startClientX, startClientY),
    );
    expect(h.controller.mode).toBe('pressing');
    h.host.dispatch(
      'pointermove',
      makePointerEvent(startClientX + 20, startClientY),
    );
    expect(h.controller.mode).toBe('dragging-col-resize');
    expect(h.spies.onTableColumnResize).toHaveBeenLastCalledWith(
      fx.tableId,
      'a',
      120,
    );

    // Scroll horizontally without moving the pointer client coordinates.
    const nextCamera = makeCamera({ ...camera, x: camera.x + 30 });
    h.setCamera(nextCamera);
    const nextGeom = must(
      solveStickyLayout(fx.arena, nextCamera).tables.get(fx.tableId),
      'next frozen geometry',
    );
    h.host.dispatch(
      'pointermove',
      makePointerEvent(startClientX + 20, startClientY),
    );
    expect(h.spies.onTableColumnResize).toHaveBeenLastCalledWith(
      fx.tableId,
      'a',
      120,
    );
    expect(h.controller.colResizeGuide?.x).toBe(
      nextGeom.frozenOriginX + 120,
    );
    expect(h.controller.colResizeGuide?.y1).toBe(nextGeom.headerY);
    h.host.dispatch('pointercancel', makePointerEvent(0, 0));
  });

  it('fires resize/scale cancel callbacks on pointercancel and Escape', () => {
    const fx = buildTableFixture({ columns });
    const camera = makeCamera();
    const region = fx.region;
    const edgeX = region.colX[0]! + region.colWidths[0]!;
    const headerY = region.rect.y + region.headerHeight / 2;

    // pointercancel on col-resize.
    {
      const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });
      h.host.dispatch('pointerdown', makePointerEvent(edgeX, headerY));
      h.host.dispatch('pointermove', makePointerEvent(edgeX + 20, headerY));
      expect(h.controller.mode).toBe('dragging-col-resize');
      h.host.dispatch(
        'pointercancel',
        makePointerEvent(edgeX + 20, headerY),
      );
      expect(h.spies.onTableColumnResizeCancel).toHaveBeenCalledTimes(1);
      expect(h.spies.onTableColumnResizeCancel).toHaveBeenLastCalledWith(
        fx.tableId,
        'a',
      );
      expect(h.spies.onTableColumnResizeCommit).not.toHaveBeenCalled();
      expect(h.controller.colResizeGuide).toBeNull();
      h.controller.dispose();
    }

    // Escape on col-resize.
    {
      const h = createHarness({ reader: fx.reader, layout: fx.arena, camera });
      h.host.dispatch('pointerdown', makePointerEvent(edgeX, headerY));
      h.host.dispatch('pointermove', makePointerEvent(edgeX + 20, headerY));
      expect(h.controller.mode).toBe('dragging-col-resize');
      const escape = makeKeyEvent('Escape');
      h.doc.dispatch('keydown', escape);
      expect(h.spies.onTableColumnResizeCancel).toHaveBeenCalledTimes(1);
      expect(h.spies.onTableColumnResizeCancel).toHaveBeenLastCalledWith(
        fx.tableId,
        'a',
      );
      expect(h.spies.onTableColumnResizeCommit).not.toHaveBeenCalled();
      expect(h.controller.colResizeGuide).toBeNull();
      expect(h.controller.mode).toBe('idle');
      h.controller.dispose();
    }

    // Scaler cancel via pointercancel and Escape.
    const doc = new TestDoc();
    const a0 = doc.allocLeaf('0');
    const a1 = doc.allocLeaf('1');
    const arr = doc.allocContainer([a0, a1]);
    doc.setRootChildren([arr]);
    const reader = doc.build();
    const arena = computeArena(reader, [
      container(doc.rootId, 'stack', [arr]),
      container(arr, 'matrix-grid', [a0, a1], {
        columns: 2,
        scalableRight: true,
      }),
      leaf(a0, '0'),
      leaf(a1, '1'),
    ]);
    const selection: SemanticSelection = {
      type: 'nodes',
      anchorId: arr,
      focusId: arr,
      nodeIds: [arr],
    };
    const range = must(
      computeRangeVisual(selection, arena, reader, true),
      'scaler range',
    );
    const scaler = must(
      range.handles.find((handle) => handle.kind === 'scaler-right'),
      'scaler handle',
    );
    const scalerPoint = centerOf(scaler.rect);

    {
      const h = createHarness({
        reader,
        layout: arena,
        camera,
        initialSelection: selection,
      });
      h.host.dispatch(
        'pointerdown',
        makePointerEvent(scalerPoint.x, scalerPoint.y),
      );
      h.host.dispatch(
        'pointermove',
        makePointerEvent(scalerPoint.x + 60, scalerPoint.y),
      );
      expect(h.controller.mode).toBe('dragging-scaler');
      h.host.dispatch(
        'pointercancel',
        makePointerEvent(scalerPoint.x + 60, scalerPoint.y),
      );
      expect(h.spies.onColumnScaleCancel).toHaveBeenCalledTimes(1);
      expect(h.spies.onColumnScaleCancel).toHaveBeenLastCalledWith([arr]);
      expect(h.spies.onColumnScaleCommit).not.toHaveBeenCalled();
      expect(h.controller.scalerBadge).toBeUndefined();
      h.controller.dispose();
    }
    {
      const h = createHarness({
        reader,
        layout: arena,
        camera,
        initialSelection: selection,
      });
      h.host.dispatch(
        'pointerdown',
        makePointerEvent(scalerPoint.x, scalerPoint.y),
      );
      h.host.dispatch(
        'pointermove',
        makePointerEvent(scalerPoint.x + 60, scalerPoint.y),
      );
      expect(h.controller.mode).toBe('dragging-scaler');
      h.doc.dispatch('keydown', makeKeyEvent('Escape'));
      expect(h.spies.onColumnScaleCancel).toHaveBeenCalledTimes(1);
      expect(h.spies.onColumnScaleCancel).toHaveBeenLastCalledWith([arr]);
      expect(h.spies.onColumnScaleCommit).not.toHaveBeenCalled();
      expect(h.controller.mode).toBe('idle');
      expect(h.controller.scalerBadge).toBeUndefined();
      h.controller.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. HybridRenderer ghost occlusion & 5-layer invariant
// ---------------------------------------------------------------------------

describe('Wave 6C — HybridRenderer column reorder guide', () => {
  function makeStickyState(): StickyFrameState {
    return {
      blockHeaders: [],
      blockTopInset: 0,
      tables: new Map(),
      kvKeys: new Map(),
      occlusionRects: [],
      hasActiveSticky: true,
      getSafeInsetsForRect: () => ({
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
      }),
    };
  }

  function makeReorderPacket(withSticky: boolean): SceneIRPacket {
    return {
      rev: 1,
      contentSize: { width: 400, height: 300 },
      frames: [],
      decors: [],
      textRuns: [
        {
          nodeId: 1,
          rect: { x: 0, y: 0, width: 100, height: 20 },
          text: 'body',
          hue: 'blue',
          mono: true,
          align: 'left',
          multiline: false,
        },
        {
          nodeId: 2,
          rect: { x: 0, y: 0, width: 100, height: 20 },
          text: 'sticky',
          hue: 'blue',
          mono: true,
          align: 'left',
          multiline: false,
          layer: 'sticky-1d',
          isSticky: true,
        },
      ],
      widgetSlots: [],
      gridLines: [],
      ...(withSticky ? { sticky: makeStickyState() } : {}),
    };
  }

  const guide = {
    tableId: 7,
    colKey: 'a',
    title: 'Col A',
    sourceRect: { x: 120, y: 0, width: 80, height: 20 },
    ghostRect: { x: 0, y: 0, width: 100, height: 20 },
    dropLineX: 140,
    dropLineY1: 0,
    dropLineY2: 100,
    showDropLine: true,
  };

  function setupRenderer() {
    const doc = new FakeDocument();
    const host = doc.createElement('div');
    host.rect = { x: 0, y: 0, width: 400, height: 300 };
    host.clientWidth = 400;
    host.clientHeight = 300;
    const renderer = new HybridRenderer();
    renderer.attach(host as unknown as HTMLElement);
    return { doc, host, renderer };
  }

  it('keeps exactly 5 layers, paints on stickyCtx, and clips sticky DOM behind ghostRect', () => {
    const { host, renderer } = setupRenderer();
    expect(host.children).toHaveLength(5);
    expect(host.children[0]?.style.zIndex).toBe(String(Z_LAYERS.bgCanvas));
    expect(host.children[1]?.style.zIndex).toBe(String(Z_LAYERS.bodyDom));
    expect(host.children[2]?.style.zIndex).toBe(String(Z_LAYERS.bodyOverlay));
    expect(host.children[3]?.style.zIndex).toBe(String(Z_LAYERS.stickyCanvas));
    expect(host.children[4]?.style.zIndex).toBe(String(Z_LAYERS.stickyDom));
    const layers = must(renderer.getLayers(), 'hybrid layers');
    const stickyCanvas = layers.stickyCanvas as unknown as FakeCanvasElement;
    const overlayCanvas = layers.overlayCanvas as unknown as FakeCanvasElement;
    const domLayer = layers.domLayer as unknown as FakeElement;
    const stickyDomLayer = layers.stickyDomLayer as unknown as FakeElement;

    renderer.commitFrame(
      makeCamera({ viewportWidth: 400, viewportHeight: 300 }),
      makeReorderPacket(true),
      {
        range: null,
        cursor: null,
        hoveredHandle: null,
        activeHandle: null,
        searchHighlights: [],
        activeSearchHighlight: null,
        colReorderGuide: guide,
      },
      darkPalette,
    );

    // Painted on sticky canvas while sticky is active.
    const stickyCalls = stickyCanvas.recorder.calls;
    expect(stickyCalls.every((call) => call.shadowBlur === 0)).toBe(true);
    expect(
      stickyCalls.some(
        (call) =>
          call.op === 'fillText' &&
          call.text === 'Col A' &&
          call.fillStyle === darkPalette.fgBright,
      ),
    ).toBe(true);
    expect(
      stickyCalls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.selection &&
          call.args[0] === guide.dropLineX - 1 &&
          call.args[1] === guide.dropLineY1 &&
          call.args[2] === 2,
      ),
    ).toBe(true);
    expect(
      stickyCalls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.bgElevated &&
          call.globalAlpha === 0.94,
      ),
    ).toBe(true);
    expect(
      stickyCalls.some(
        (call) =>
          call.op === 'setLineDash' &&
          Array.isArray(call.args[0]) &&
          (call.args[0] as number[])[0] === 2 &&
          (call.args[0] as number[])[1] === 2,
      ),
    ).toBe(true);
    expect(
      overlayCanvas.recorder.calls.some(
        (call) => call.op === 'fillText' && call.text === 'Col A',
      ),
    ).toBe(false);

    // Sticky DOM text is occluded by the ghost pill; body DOM is untouched.
    expect(stickyDomLayer.children).toHaveLength(1);
    expect(domLayer.children).toHaveLength(1);
    const stickyLeaf = must(stickyDomLayer.children[0], 'sticky leaf');
    const bodyLeaf = must(domLayer.children[0], 'body leaf');
    expect(stickyLeaf.style.visibility).toBe('hidden');
    expect(bodyLeaf.style.visibility ?? '').toBe('');
    renderer.detach();
    expect(host.children).toHaveLength(0);
  });

  it('paints on overlayCtx when sticky is inactive and honors custom paintColReorderGuide hook', () => {
    const { renderer } = setupRenderer();
    const layers = must(renderer.getLayers(), 'non-sticky layers');
    const stickyCanvas = layers.stickyCanvas as unknown as FakeCanvasElement;
    const overlayCanvas = layers.overlayCanvas as unknown as FakeCanvasElement;
    renderer.commitFrame(
      makeCamera({ viewportWidth: 400, viewportHeight: 300 }),
      makeReorderPacket(false),
      {
        range: null,
        cursor: null,
        hoveredHandle: null,
        activeHandle: null,
        searchHighlights: [],
        activeSearchHighlight: null,
        colReorderGuide: guide,
      },
      darkPalette,
    );
    expect(
      overlayCanvas.recorder.calls.some(
        (call) => call.op === 'fillText' && call.text === 'Col A',
      ),
    ).toBe(true);
    expect(
      stickyCanvas.recorder.calls.some(
        (call) => call.op === 'fillText' && call.text === 'Col A',
      ),
    ).toBe(false);
    renderer.detach();

    const hook = vi.fn();
    const doc = new FakeDocument();
    const host = doc.createElement('div');
    host.rect = { x: 0, y: 0, width: 400, height: 300 };
    host.clientWidth = 400;
    host.clientHeight = 300;
    const hooked = new HybridRenderer({
      overlayHooks: { paintColReorderGuide: hook },
    });
    hooked.attach(host as unknown as HTMLElement);
    hooked.commitFrame(
      makeCamera({ viewportWidth: 400, viewportHeight: 300 }),
      makeReorderPacket(false),
      {
        range: null,
        cursor: null,
        hoveredHandle: null,
        activeHandle: null,
        searchHighlights: [],
        activeSearchHighlight: null,
        colReorderGuide: guide,
      },
      darkPalette,
    );
    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook.mock.calls[0]?.[2]).toEqual(guide);
    expect(hook.mock.calls[0]?.[3]).toBe(darkPalette);
    hooked.detach();
  });
});

// ---------------------------------------------------------------------------
// 6. HitTarget['comment'] pointer lifecycle
// ---------------------------------------------------------------------------

describe('Wave 6C — comment pointer lifecycle', () => {
  const KEY = (text: string, editable = true) => ({
    text,
    prefix: '// ',
    editable,
  });

  function buildCommentFixture() {
    const doc = new TestDoc();
    const a = doc.allocLeaf('a');
    const b = doc.allocLeaf('b');
    doc.setRootChildren([a, b]);
    const reader = doc.build();
    const longText =
      'this is a very long leading comment that should wrap across many lines and then be truncated by the preview fold so hovering it shows a pointer cursor and expands';
    const arena = computeArena(reader, [
      container(doc.rootId, 'stack', [a, b], {
        danglingComment: KEY('root dangling ancestor comment'),
      }),
      leaf(a, 'a', { leadingComment: KEY(longText) }),
      leaf(b, 'b', { leadingComment: KEY('short note') }),
    ]);
    const camera = makeCamera();
    const aComment = must(
      arena.getCommentBox(a, 'leading'),
      'a leading comment',
    );
    const bComment = must(
      arena.getCommentBox(b, 'leading'),
      'b leading comment',
    );
    const rootComment = must(
      arena.getCommentBox(doc.rootId, 'dangling'),
      'root dangling comment',
    );
    const aBox = must(arena.getBox(a), 'a box');
    const bBox = must(arena.getBox(b), 'b box');
    return {
      doc,
      reader,
      arena,
      camera,
      a,
      b,
      root: doc.rootId,
      aComment,
      bComment,
      rootComment,
      aBox,
      bBox,
    };
  }

  it('hovers comments with cursor + hoveredComment lifecycle and clears on leave', () => {
    const fx = buildCommentFixture();
    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera: fx.camera,
    });
    const aPoint = centerOf(fx.aComment.rect);
    const bPoint = centerOf(fx.bComment.rect);

    expect(fx.aComment.isTruncated).toBe(true);
    expect(fx.bComment.isTruncated).toBe(false);
    expect(fx.bComment.descriptor.editable).not.toBe(false);

    h.host.dispatch('pointermove', makePointerEvent(aPoint.x, aPoint.y));
    expect(h.controller.hoveredComment).toEqual({
      ownerNodeId: fx.a,
      placement: 'leading',
    });
    expect(h.host.style.cursor).toBe('pointer');
    expect(h.spies.onHoverCommentChange).toHaveBeenLastCalledWith({
      ownerNodeId: fx.a,
      placement: 'leading',
    });
    let snap = must(
      h.spies.onOverlayChange.mock.calls.at(-1)?.[0] as
        | PointerOverlaySnapshot
        | undefined,
      'comment hover snapshot',
    );
    expect(snap.hoveredComment).toEqual({
      ownerNodeId: fx.a,
      placement: 'leading',
    });

    h.host.dispatch('pointermove', makePointerEvent(bPoint.x, bPoint.y));
    expect(h.controller.hoveredComment).toEqual({
      ownerNodeId: fx.b,
      placement: 'leading',
    });
    expect(h.host.style.cursor).toBe('text');
    expect(h.spies.onHoverCommentChange).toHaveBeenLastCalledWith({
      ownerNodeId: fx.b,
      placement: 'leading',
    });

    const nodePoint = centerOf(fx.aBox.rect);
    h.host.dispatch('pointermove', makePointerEvent(nodePoint.x, nodePoint.y));
    expect(h.controller.hoveredComment).toBeNull();
    expect(h.spies.onHoverCommentChange).toHaveBeenLastCalledWith(null);
    snap = must(
      h.spies.onOverlayChange.mock.calls.at(-1)?.[0] as
        | PointerOverlaySnapshot
        | undefined,
      'cleared hover snapshot',
    );
    expect('hoveredComment' in snap).toBe(false);

    // Hover then leave clears too.
    h.host.dispatch('pointermove', makePointerEvent(bPoint.x, bPoint.y));
    expect(h.controller.hoveredComment).not.toBeNull();
    h.host.dispatch('pointerleave', {});
    expect(h.controller.hoveredComment).toBeNull();
    expect(h.spies.onHoverCommentChange).toHaveBeenLastCalledWith(null);
    expect(h.host.style.cursor).toBe('default');
  });

  it('single-click selects owner and reports armed state; double-click fires onCommentDoubleClick', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const fx = buildCommentFixture();
    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera: fx.camera,
    });
    const bPoint = centerOf(fx.bComment.rect);
    const target = fx.arena.hitTest(bPoint.x, bPoint.y, fx.camera);
    expect(target.kind).toBe('comment');

    h.host.dispatch('pointerdown', makePointerEvent(bPoint.x, bPoint.y));
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: fx.b,
      focusId: fx.b,
      nodeIds: [fx.b],
    });
    h.host.dispatch('pointerup', makePointerEvent(bPoint.x, bPoint.y));
    expect(h.spies.onCommentClick).toHaveBeenCalledTimes(1);
    expect(h.spies.onCommentClick).toHaveBeenLastCalledWith(target, {
      armed: false,
      altKey: false,
    });
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);

    // Second click after double-click window is armed because b is sole-selected.
    vi.setSystemTime(1600);
    h.host.dispatch(
      'pointerdown',
      makePointerEvent(bPoint.x, bPoint.y, { altKey: true }),
    );
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
    h.host.dispatch(
      'pointerup',
      makePointerEvent(bPoint.x, bPoint.y, { altKey: true }),
    );
    expect(h.spies.onCommentClick).toHaveBeenCalledTimes(2);
    expect(h.spies.onCommentClick).toHaveBeenLastCalledWith(target, {
      armed: true,
      altKey: true,
    });
    h.controller.dispose();

    // Double-click via rapid pointerup.
    vi.setSystemTime(3000);
    const dbl = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera: fx.camera,
    });
    dbl.host.dispatch('pointerdown', makePointerEvent(bPoint.x, bPoint.y));
    dbl.host.dispatch('pointerup', makePointerEvent(bPoint.x, bPoint.y));
    expect(dbl.spies.onCommentClick).toHaveBeenCalledTimes(1);
    vi.setSystemTime(3100);
    dbl.host.dispatch('pointerdown', makePointerEvent(bPoint.x, bPoint.y));
    dbl.host.dispatch('pointerup', makePointerEvent(bPoint.x, bPoint.y));
    expect(dbl.spies.onCommentDoubleClick).toHaveBeenCalledTimes(1);
    expect(dbl.spies.onCommentDoubleClick).toHaveBeenLastCalledWith(target);
    expect(dbl.spies.onCommentClick).toHaveBeenCalledTimes(1);
    // Trailing native dblclick is ignored after pointerup double-click.
    dbl.host.dispatch('dblclick', makePointerEvent(bPoint.x, bPoint.y));
    expect(dbl.spies.onCommentDoubleClick).toHaveBeenCalledTimes(1);
    // Later native dblclick is handled.
    vi.setSystemTime(4000);
    dbl.host.dispatch('dblclick', makePointerEvent(bPoint.x, bPoint.y));
    expect(dbl.spies.onCommentDoubleClick).toHaveBeenCalledTimes(2);
    dbl.controller.dispose();
  });

  it('promotes a >=4px drag from a comment into node range drag', () => {
    const fx = buildCommentFixture();
    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera: fx.camera,
    });
    const aPoint = centerOf(fx.aComment.rect);
    const bPoint = centerOf(fx.bBox.rect);
    h.host.dispatch('pointerdown', makePointerEvent(aPoint.x, aPoint.y));
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: fx.a,
      focusId: fx.a,
      nodeIds: [fx.a],
    });
    h.host.dispatch('pointermove', makePointerEvent(bPoint.x, bPoint.y));
    expect(h.controller.mode).toBe('dragging-select');
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: fx.a,
      focusId: fx.b,
      nodeIds: [fx.a, fx.b],
    });
    h.host.dispatch('pointerup', makePointerEvent(bPoint.x, bPoint.y));
    expect(h.controller.mode).toBe('idle');
    expect(h.spies.onCommentClick).not.toHaveBeenCalled();
  });

  it('sweeps over sibling and ancestor comments without flickering to the parent', () => {
    const fx = buildCommentFixture();
    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera: fx.camera,
    });
    const aPoint = centerOf(fx.aBox.rect);
    const siblingCommentPoint = centerOf(fx.bComment.rect);
    const ancestorCommentPoint = centerOf(fx.rootComment.rect);

    expect(
      fx.arena.hitTest(
        siblingCommentPoint.x,
        siblingCommentPoint.y,
        fx.camera,
      ).kind,
    ).toBe('comment');
    expect(
      fx.arena.hitTest(
        ancestorCommentPoint.x,
        ancestorCommentPoint.y,
        fx.camera,
      ).kind,
    ).toBe('comment');

    h.host.dispatch('pointerdown', makePointerEvent(aPoint.x, aPoint.y));
    h.host.dispatch(
      'pointermove',
      makePointerEvent(siblingCommentPoint.x, siblingCommentPoint.y),
    );
    expect(h.controller.mode).toBe('dragging-select');
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: fx.a,
      focusId: fx.b,
      nodeIds: [fx.a, fx.b],
    });
    h.host.dispatch(
      'pointermove',
      makePointerEvent(ancestorCommentPoint.x, ancestorCommentPoint.y),
    );
    for (const call of h.spies.onSelectionChange.mock.calls) {
      const sel = call[0] as SemanticSelection | null;
      if (sel === null || sel.type !== 'nodes') continue;
      expect(sel.nodeIds).not.toContain(fx.root);
      expect(sel.nodeIds).not.toEqual([fx.root]);
    }
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: fx.a,
      focusId: fx.b,
      nodeIds: [fx.a, fx.b],
    });
    h.host.dispatch(
      'pointerup',
      makePointerEvent(ancestorCommentPoint.x, ancestorCommentPoint.y),
    );
  });

  it('right-click selects the comment owner when needed and emits contextmenu target', () => {
    const fx = buildCommentFixture();
    const h = createHarness({
      reader: fx.reader,
      layout: fx.arena,
      camera: fx.camera,
      initialSelection: {
        type: 'nodes',
        anchorId: fx.a,
        focusId: fx.a,
        nodeIds: [fx.a],
      },
    });
    const bPoint = centerOf(fx.bComment.rect);
    const target = fx.arena.hitTest(bPoint.x, bPoint.y, fx.camera);
    expect(target.kind).toBe('comment');

    h.host.dispatch(
      'contextmenu',
      makePointerEvent(bPoint.x, bPoint.y, { button: 2 }),
    );
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: fx.b,
      focusId: fx.b,
      nodeIds: [fx.b],
    });
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
    expect(h.spies.onContextMenu).toHaveBeenLastCalledWith(
      bPoint.x,
      bPoint.y,
      target,
    );

    // Already-selected owner preserves selection.
    h.host.dispatch(
      'contextmenu',
      makePointerEvent(bPoint.x, bPoint.y, { button: 2 }),
    );
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
    expect(h.spies.onContextMenu).toHaveBeenCalledTimes(2);
  });
});
