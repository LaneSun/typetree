import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DocReader,
  FocusLayer,
  FocusStack,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
} from '@typetree/core';
import type {
  ContainerKind,
  CustomPainter,
  DataTableMeta,
  DomSlotDescriptor,
  FrameCamera,
  InlineCompletionItem,
  InlineEditRequest,
  LayoutReader,
  NodeDescriber,
  OverlayState,
  PrimitiveDescriptor,
  Rect,
  SceneIRPacket,
  TableColumnDef,
  TableFooterCell,
  ThemePaletteSnapshot,
} from '../src/contracts.js';
import { createThemePalette } from '../src/theme/palette.js';
import {
  DECOR_FOLD_GUTTER,
  DEFAULT_LINE_HEIGHT,
  CELL_PAD_X,
  MICRO_GUTTER,
  TextMeasurer,
  getDecorInsets,
} from '../src/layout/measure.js';
import {
  TABLE_EXTRA_COL_KEY,
  TABLE_FOOTER_HEIGHT,
  TABLE_MANUAL_MAX_COL_WIDTH,
  TABLE_MAX_COL_WIDTH,
  TABLE_MIN_COL_WIDTH,
  layoutDataTable,
  translateDataTableLayout,
} from '../src/layout/containers.js';
import { LayoutArena } from '../src/layout/arena.js';
import { hitTestLayout } from '../src/layout/hit-test.js';
import {
  DEFAULT_GRID_LINE_COLOR,
  VIEWPORT_CULL_BUFFER,
  compileSceneIR,
  computeCullRect,
} from '../src/layout/scene-compiler.js';
import { paintBackgroundCanvas } from '../src/render/bg-canvas.js';
import { FlatDomPool } from '../src/render/dom-pool.js';
import { HybridRenderer } from '../src/render/hybrid-renderer.js';
import {
  ViewportLayoutController,
  type ComputedFrame,
  type ScrollBounds,
} from '../src/viewport/clock.js';
import {
  attachCanvasScrollbars,
  computeScrollbarMetrics,
  computeScrollFromThumbDelta,
} from '../src/viewport/scrollbars.js';
import {
  PointerController,
  type PointerControllerCallbacks,
} from '../src/overlay/pointer-controller.js';
import {
  FloatingInlineEditor,
  filterCompletionItems,
  stepNumericText,
} from '../src/editor/inline-editor.js';
import type { IRenderer } from '../src/contracts.js';

// ---------------------------------------------------------------------------
// Shared test helpers and fixtures
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const darkPalette: ThemePaletteSnapshot = createThemePalette('dark');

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

function describerFromMap(
  descriptors: ReadonlyMap<NodeId, PrimitiveDescriptor>,
): NodeDescriber {
  return (_reader, nodeId) => {
    const descriptor = descriptors.get(nodeId);
    if (descriptor === undefined) {
      throw new Error(`Missing descriptor for node ${nodeId}`);
    }
    return descriptor;
  };
}

function paddedRect(rect: Rect): Rect {
  return {
    x: rect.x + CELL_PAD_X,
    y: rect.y,
    width: Math.max(0, rect.width - CELL_PAD_X * 2),
    height: rect.height,
  };
}

function isHalfPixel(value: number): boolean {
  return Math.abs(value - Math.floor(value) - 0.5) < 1e-6;
}

function createPacket(overrides: Partial<SceneIRPacket> = {}): SceneIRPacket {
  return {
    rev: 1,
    contentSize: { width: 1000, height: 1000 },
    frames: [],
    decors: [],
    textRuns: [],
    widgetSlots: [],
    gridLines: [],
    ...overrides,
  };
}

function createEmptyOverlay(): OverlayState {
  return {
    range: null,
    cursor: null,
    hoveredHandle: null,
    activeHandle: null,
    searchHighlights: [],
    activeSearchHighlight: null,
  };
}

// ---------------------------------------------------------------------------
// Recording Canvas 2D mock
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
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly text?: string;
  readonly path?: readonly RecPathCommand[];
}

class RecordingContext {
  calls: RecCall[] = [];
  saveCount = 0;
  restoreCount = 0;
  depth = 0;

  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  globalAlpha = 1;
  font = '';
  textAlign: string = 'left';
  textBaseline: string = 'alphabetic';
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
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      ...(text !== undefined ? { text } : {}),
      ...(path !== undefined ? { path } : {}),
    });
  }

  save(): void {
    this.saveCount += 1;
    this.depth += 1;
    this.push('save', []);
  }

  restore(): void {
    this.restoreCount += 1;
    this.depth = Math.max(0, this.depth - 1);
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

  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void {
    this.currentPath.push({ op: 'arcTo', args: [x1, y1, x2, y2, radius] });
    this.push('arcTo', [x1, y1, x2, y2, radius]);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.currentPath.push({ op: 'quadraticCurveTo', args: [cpx, cpy, x, y] });
    this.push('quadraticCurveTo', [cpx, cpy, x, y]);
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
    this.push('fillText', [text, x, y], undefined, text);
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

// ---------------------------------------------------------------------------
// Fake DOM + fake canvas document for pointer/editor/scrollbar/hybrid tests
// ---------------------------------------------------------------------------

type FakeListener = (event: unknown) => void;

class FakeDocument {
  activeElement: FakeElement | null = null;

  createElement(tag: string): FakeElement {
    if (tag.toLowerCase() === 'canvas') {
      return new FakeCanvasElement(this, tag);
    }
    return new FakeElement(this, tag);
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
  spellcheck = true;
  scrollHeight = 20;
  focused = false;
  selected = false;
  throwOnPointerCapture = false;
  clientWidth = 0;
  clientHeight = 0;
  width = 0;
  height = 0;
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
    for (const listener of [...set]) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this._listeners.get(type)?.size ?? 0;
  }

  setPointerCapture(pointerId: number): void {
    if (this.throwOnPointerCapture) {
      throw new Error('capture failed');
    }
    this._capturedPointers.add(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this._capturedPointers.has(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    if (this.throwOnPointerCapture) {
      throw new Error('release failed');
    }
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
    if (index >= 0) {
      this.children.splice(index, 1);
    }
    if (child.parentNode === this) {
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    for (const node of nodes) this.appendChild(node);
  }

  remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  focus(): void {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    this.focused = false;
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  select(): void {
    this.selected = true;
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

function asElement(el: FakeElement): HTMLElement {
  return el as unknown as HTMLElement;
}

function asCanvasContext(ctx: RecordingContext): CanvasRenderingContext2D {
  return ctx.asContext();
}

interface PointerEventOptions {
  readonly button?: number;
  readonly pointerId?: number;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly target?: unknown;
}

interface TestPointerEvent {
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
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
    ctrlKey: options.ctrlKey ?? false,
    metaKey: options.metaKey ?? false,
    ...(options.target !== undefined ? { target: options.target } : {}),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

interface KeyEventOptions {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
}

interface TestKeyEvent {
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
}

function makeKeyEvent(key: string, options: KeyEventOptions = {}): TestKeyEvent {
  return {
    key,
    isComposing: options.isComposing ?? false,
    keyCode: options.keyCode ?? 0,
    shiftKey: options.shiftKey ?? false,
    ctrlKey: options.ctrlKey ?? false,
    metaKey: options.metaKey ?? false,
    altKey: options.altKey ?? false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

interface PointerHarnessOptions {
  readonly reader: DocReader;
  readonly layout: LayoutReader;
  readonly camera?: FrameCamera;
  readonly hostRect?: Rect;
  readonly callbacks?: PointerControllerCallbacks;
}

function createPointerHarness(options: PointerHarnessOptions) {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  host.rect = options.hostRect ?? { x: 0, y: 0, width: 800, height: 600 };
  host.clientWidth = host.rect.width;
  host.clientHeight = host.rect.height;
  const camera = options.camera ?? makeCamera();
  const controller = new PointerController({
    host: asElement(host),
    getCamera: () => camera,
    getLayout: () => options.layout,
    getReader: () => options.reader,
    getSelection: () => null,
    getRangeVisual: () => null,
    callbacks: options.callbacks ?? {},
  });
  return { doc, host, controller, camera };
}

interface ClockRendererMock {
  readonly renderer: IRenderer & { getDomPoolActiveCount(): number };
  readonly commits: Array<{
    readonly camera: FrameCamera;
    readonly packet: SceneIRPacket;
    readonly overlay: OverlayState;
    readonly palette: ThemePaletteSnapshot;
  }>;
}

function createClockRenderer(activeCount = 0): ClockRendererMock {
  const commits: ClockRendererMock['commits'] = [];
  const renderer: IRenderer & { getDomPoolActiveCount(): number } = {
    id: 'mock-phase2-clock-renderer',
    attach: (): void => {},
    resize: (): void => {},
    commitFrame: (camera, packet, overlay, palette) => {
      commits.push({ camera, packet, overlay, palette });
    },
    detach: (): void => {},
    getDomPoolActiveCount: (): number => activeCount,
  };
  return { renderer, commits };
}

afterEach(() => {
  vi.useRealTimers();
});

// ===========================================================================
// 1. Virtualized 5,000-row x 8-column DataTable & performance
// ===========================================================================

describe('Phase 2 Wave A — virtualized 5,000-row x 8-column DataTable', () => {
  const ROW_COUNT = 5000;
  const COL_COUNT = 8;
  const virtualDoc = new TestDoc();
  const virtualRows: NodeId[] = Array.from({ length: ROW_COUNT }, (_, i) =>
    virtualDoc.allocLeaf(`row-${i}`),
  );
  const virtualTableId = virtualDoc.allocContainer();
  virtualDoc.setRootChildren([virtualTableId]);
  const virtualReader = virtualDoc.build();
  const virtualColumns: readonly TableColumnDef[] = Array.from(
    { length: COL_COUNT },
    (_, i) => ({ key: `c${i}`, title: `C${i}` }),
  );

  function makeMeasurer(): TextMeasurer {
    return new TextMeasurer();
  }

  function makeVirtualMeta(
    overrides: Partial<DataTableMeta> = {},
  ): DataTableMeta {
    return {
      columns: virtualColumns,
      rowIds: virtualRows,
      totalRows: ROW_COUNT,
      maxPreviewRows: Infinity,
      getCellText: (rowId, colKey) => `${String(rowId)}-${colKey}`,
      ...overrides,
    };
  }

  function computeVirtualArena(
    meta: DataTableMeta,
    measurer: TextMeasurer = makeMeasurer(),
  ): LayoutArena {
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      virtualReader.rootId,
      container(virtualReader.rootId, 'stack', [virtualTableId]),
    );
    descriptors.set(
      virtualTableId,
      tableDescriptor(virtualTableId, meta),
    );
    const arena = new LayoutArena(measurer);
    arena.compute(virtualReader, describerFromMap(descriptors), { measurer });
    return arena;
  }

  it('marks 5,000 rows virtualized with zero materialized cells/rowY and keeps O(1) exact getCellRect', () => {
    const measurer = makeMeasurer();
    const meta = makeVirtualMeta();
    const layout = layoutDataTable(virtualTableId, meta, measurer, {
      originX: 0,
      originY: 0,
    });

    expect(layout.virtualized).toBe(true);
    expect(layout.cells).toHaveLength(0);
    expect(layout.rowY).toHaveLength(0);
    expect(layout.rows).toHaveLength(ROW_COUNT);
    expect(layout.visibleRowCount).toBe(ROW_COUNT);

    const { rowsStartY, rowStepY, rowHeight, headerHeight, gutterY, originX, originY } =
      { ...layout, originX: 0, originY: 0 };
    expect(headerHeight).toBe(20);
    expect(rowHeight).toBe(18);
    expect(rowStepY).toBe(19);
    expect(rowsStartY).toBe(21);
    expect(gutterY).toBe(1);
    expect(originX).toBe(0);
    expect(originY).toBe(0);

    for (const rowIndex of [0, 2500, 4999]) {
      const rowId = must(virtualRows[rowIndex], `row ${rowIndex}`);
      for (const colIndex of [0, 5, 7]) {
        const colKey = `c${colIndex}`;
        const rect = layout.getCellRect(rowId, colKey);
        expect(rect).toEqual({
          x: must(layout.colX[colIndex], `colX ${colIndex}`),
          y: 21 + rowIndex * 19,
          width: must(layout.colWidths[colIndex], `colWidth ${colIndex}`),
          height: 18,
        });
      }
    }
    expect(
      layout.getCellRect(must(virtualRows[0], 'row0'), 'does-not-exist'),
    ).toBeUndefined();
    expect(
      layout.getCellRect(must(virtualRows[0], 'row0'), 'nope'),
    ).toBeUndefined();
  });

  it('samples auto widths from only the first 64 rows while honoring manual width caps', () => {
    const measurer = makeMeasurer();
    const wide = 'w'.repeat(30);
    const columns: readonly TableColumnDef[] = [
      { key: 'sampled', title: 'S' },
      { key: 'unsampled', title: 'U' },
      { key: 'manual', title: 'M', width: 500 },
      { key: 'manualHuge', title: 'H', width: 9999 },
      { key: 'autoHuge', title: 'A' },
    ];
    const meta: DataTableMeta = {
      columns,
      rowIds: virtualRows,
      totalRows: ROW_COUNT,
      maxPreviewRows: Infinity,
      getCellText: (rowId, colKey) => {
        if (colKey === 'sampled') {
          return rowId === virtualRows[10] ? wide : 's';
        }
        if (colKey === 'unsampled') {
          return rowId === virtualRows[200] ? wide : 's';
        }
        if (colKey === 'autoHuge') {
          return rowId === virtualRows[0] ? 'x'.repeat(100) : 'a';
        }
        return '';
      },
    };
    const layout = layoutDataTable(virtualTableId, meta, measurer);

    const sampledWidth = must(layout.colWidths[0], 'sampled width');
    const unsampledWidth = must(layout.colWidths[1], 'unsampled width');
    const expectedSampled =
      measurer.measure(wide, true).width + CELL_PAD_X * 2;
    expect(expectedSampled).toBeGreaterThan(TABLE_MIN_COL_WIDTH);
    expect(expectedSampled).toBeLessThan(TABLE_MAX_COL_WIDTH);
    expect(sampledWidth).toBe(expectedSampled);
    expect(unsampledWidth).toBe(TABLE_MIN_COL_WIDTH);
    expect(sampledWidth).toBeGreaterThan(unsampledWidth);

    expect(layout.colWidths[2]).toBe(500);
    expect(layout.colWidths[2]).toBeGreaterThan(TABLE_MAX_COL_WIDTH);
    expect(layout.colWidths[3]).toBe(TABLE_MANUAL_MAX_COL_WIDTH);
    expect(layout.colWidths[3]).toBe(640);
    expect(layout.colWidths[4]).toBe(TABLE_MAX_COL_WIDTH);
    expect(layout.colWidths[4]).toBe(260);
  });

  it('translates virtualized table coordinates and nests them inside a KV-grid', () => {
    const measurer = makeMeasurer();
    const meta = makeVirtualMeta();
    const standalone = layoutDataTable(virtualTableId, meta, measurer, {
      originX: 0,
      originY: 0,
    });
    const translated = translateDataTableLayout(standalone, 31, 47);
    for (const rowIndex of [0, 2500, 4999]) {
      const rowId = must(virtualRows[rowIndex], `row ${rowIndex}`);
      const base = must(
        standalone.getCellRect(rowId, 'c0'),
        `standalone cell ${rowIndex}`,
      );
      expect(translated.getCellRect(rowId, 'c0')).toEqual({
        x: base.x + 31,
        y: base.y + 47,
        width: base.width,
        height: base.height,
      });
    }

    const doc = new TestDoc();
    const keyId = doc.allocLeaf('key');
    const tableId = doc.allocContainer();
    const rows: NodeId[] = Array.from({ length: ROW_COUNT }, (_, i) =>
      doc.allocLeaf(`row-${i}`),
    );
    doc.setRootChildren([keyId, tableId]);
    const reader = doc.build();
    const nestedMeta: DataTableMeta = {
      columns: virtualColumns,
      rowIds: rows,
      totalRows: ROW_COUNT,
      maxPreviewRows: Infinity,
      getCellText: (rowId, colKey) => `${String(rowId)}-${colKey}`,
    };
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'kv-grid', [keyId, tableId]),
    );
    descriptors.set(keyId, leaf(keyId, 'key'));
    descriptors.set(tableId, tableDescriptor(tableId, nestedMeta));
    const arena = new LayoutArena(measurer);
    arena.compute(reader, describerFromMap(descriptors), { measurer });
    const keyBox = must(arena.getBox(keyId), 'key box');
    const tableRegion = must(
      arena.getTableRegion(tableId),
      'nested table region',
    );
    const dx = 8 + keyBox.rect.width + MICRO_GUTTER;
    const dy = 8;
    expect(tableRegion.rect.x).toBe(dx);
    expect(tableRegion.rect.y).toBe(dy);

    const nestedStandalone = layoutDataTable(tableId, nestedMeta, measurer, {
      originX: 0,
      originY: 0,
    });
    for (const rowIndex of [0, 2500, 4999]) {
      const rowId = must(rows[rowIndex], `nested row ${rowIndex}`);
      for (const colKey of ['c0', 'c3', 'c7']) {
        const base = must(
          nestedStandalone.getCellRect(rowId, colKey),
          `nested standalone ${rowIndex}:${colKey}`,
        );
        const nested = must(
          arena.getCellRect(tableId, rowId, colKey),
          `nested arena ${rowIndex}:${colKey}`,
        );
        expect(nested).toEqual({
          x: base.x + dx,
          y: base.y + dy,
          width: base.width,
          height: base.height,
        });
      }
    }
  });

  it('hit-tests row 4000 col 5, ghost cells, and extra badges via getExtraCount', () => {
    const row4000 = must(virtualRows[4000], 'row 4000');
    const meta = makeVirtualMeta({
      isGhostCell: (rowId, colKey) =>
        rowId === row4000 && colKey === 'c2',
    });
    const arena = computeVirtualArena(meta);
    const camera = makeCamera();

    const cellRect = must(
      arena.getCellRect(virtualTableId, row4000, 'c5'),
      'row4000 col5 rect',
    );
    const cellHit = arena.hitTest(
      cellRect.x + 5,
      cellRect.y + rowStepCenter(),
      camera,
    );
    expect(cellHit).toEqual({
      kind: 'cell',
      tableId: virtualTableId,
      rowId: row4000,
      colKey: 'c5',
      isGhost: false,
      rect: cellRect,
    });

    const ghostRect = must(
      arena.getCellRect(virtualTableId, row4000, 'c2'),
      'ghost rect',
    );
    const ghostHit = arena.hitTest(
      ghostRect.x + 5,
      ghostRect.y + rowStepCenter(),
      camera,
    );
    expect(ghostHit.kind).toBe('cell');
    if (ghostHit.kind !== 'cell') throw new Error('expected cell');
    expect(ghostHit.rowId).toBe(row4000);
    expect(ghostHit.colKey).toBe('c2');
    expect(ghostHit.isGhost).toBe(true);
    expect(ghostHit.rect).toEqual(ghostRect);

    const extraMeta = makeVirtualMeta({
      getExtraCount: (rowId) => (rowId === row4000 ? 3 : 0),
    });
    const extraArena = computeVirtualArena(extraMeta);
    const extraRegion = must(
      extraArena.getTableRegion(virtualTableId),
      'extra table region',
    );
    expect(extraRegion.columns).toHaveLength(COL_COUNT + 1);
    expect(extraRegion.columns[COL_COUNT]?.key).toBe(TABLE_EXTRA_COL_KEY);
    expect(extraRegion.virtualized).toBe(true);
    expect(extraRegion.cells).toHaveLength(0);
    const extraRect = must(
      extraArena.getCellRect(virtualTableId, row4000, TABLE_EXTRA_COL_KEY),
      'extra cell rect',
    );
    const badgeHit = extraArena.hitTest(
      extraRect.x + 4,
      extraRect.y + rowStepCenter(),
      camera,
    );
    expect(badgeHit).toEqual({
      kind: 'extra-badge',
      tableId: virtualTableId,
      rowId: row4000,
      rect: extraRect,
    });
  });

  function rowStepCenter(): number {
    return 9;
  }

  it('compileSceneIR at y=50000 emits only visible rows, grid lines, and stays within timing budgets', () => {
    const meta = makeVirtualMeta();
    const reader = virtualReader;
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [virtualTableId]),
    );
    descriptors.set(virtualTableId, tableDescriptor(virtualTableId, meta));
    const cameraScrolled = makeCamera({
      x: 0,
      y: 50000,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const cameraHit = makeCamera();

    // Warm the fixture before measuring? No: layout + compile timing includes
    // arena.compute() exactly as required, but fixture/doc construction above
    // stays outside the timed region.
    const t0 = performance.now();
    const arena = new LayoutArena(makeMeasurer());
    arena.compute(reader, describerFromMap(descriptors), {
      measurer: arena.measurer,
    });
    const rect0 = must(
      arena.getCellRect(
        virtualTableId,
        must(virtualRows[0], 'row0'),
        'c0',
      ),
      'cell rect row 0',
    );
    const rect4000 = must(
      arena.getCellRect(
        virtualTableId,
        must(virtualRows[4000], 'row4000'),
        'c5',
      ),
      'cell rect row 4000',
    );
    const hit4000 = arena.hitTest(
      rect4000.x + 5,
      rect4000.y + 9,
      cameraHit,
    );
    const packet = compileSceneIR(arena, cameraScrolled, reader, 7);
    const firstPassMs = performance.now() - t0;

    expect(rect0.y).toBe(29);
    expect(hit4000.kind).toBe('cell');
    if (hit4000.kind !== 'cell') throw new Error('expected cell hit');
    expect(hit4000.rowId).toBe(must(virtualRows[4000], 'row4000'));
    expect(hit4000.colKey).toBe('c5');
    expect(firstPassMs).toBeLessThan(50);

    expect(packet.rev).toBe(7);
    expect(packet.contentSize).toEqual(arena.contentSize);

    const visibleCellRuns = packet.textRuns.filter(
      (run) => run.rowId !== undefined && run.colKey !== undefined,
    );
    const visibleRowIds = new Set<number>();
    for (const run of visibleCellRuns) {
      if (run.rowId !== undefined) visibleRowIds.add(run.rowId);
    }
    expect(visibleRowIds.size).toBeGreaterThanOrEqual(50);
    expect(visibleRowIds.size).toBeLessThanOrEqual(65);
    expect(visibleCellRuns).toHaveLength(visibleRowIds.size * COL_COUNT);
    expect(visibleRowIds.has(must(virtualRows[0], 'row0'))).toBe(false);
    expect(visibleRowIds.has(must(virtualRows[4999], 'row4999'))).toBe(false);
    // No 5,000-row explosion: frames + text runs stay tiny.
    expect(packet.frames.length).toBeLessThan(1000);
    expect(packet.textRuns.length).toBeLessThan(1000);

    // Grid lines are culled and clean (vertical rules + visible horizontal rules).
    const cull = computeCullRect(cameraScrolled);
    expect(cull.y).toBe(50000 - VIEWPORT_CULL_BUFFER);
    expect(cull.height).toBe(600 + VIEWPORT_CULL_BUFFER * 2);
    expect(packet.gridLines.length).toBeGreaterThan(50);
    expect(packet.gridLines.length).toBeLessThan(100);
    const verticalLines = packet.gridLines.filter((line) => line.x1 === line.x2);
    const horizontalLines = packet.gridLines.filter((line) => line.y1 === line.y2);
    const bodyVerticalLines = verticalLines.filter(
      (line) => line.layer === undefined || line.layer === 'body',
    );
    const stickyHeaderVerticalLines = verticalLines.filter(
      (line) => line.layer === 'sticky-1d',
    );
    expect(bodyVerticalLines).toHaveLength(COL_COUNT - 1);
    expect(stickyHeaderVerticalLines).toHaveLength(COL_COUNT - 1);
    expect(horizontalLines.length).toBeGreaterThan(45);
    expect(horizontalLines.length).toBeLessThan(65);
    for (const line of packet.gridLines) {
      expect(line.color).toBe(DEFAULT_GRID_LINE_COLOR);
      if (line.y1 === line.y2) {
        expect(line.y1).toBeGreaterThanOrEqual(cull.y);
        expect(line.y1).toBeLessThanOrEqual(cull.y + cull.height);
      }
    }

    // Separate timing for compileSceneIR + hitTest only.
    const t1 = performance.now();
    const packet2 = compileSceneIR(arena, cameraScrolled, reader, 8);
    const hit2 = hitTestLayout(
      arena,
      rect4000.x + 7,
      rect4000.y + 7,
      cameraHit,
    );
    const secondPassMs = performance.now() - t1;
    expect(packet2.rev).toBe(8);
    expect(packet2.textRuns).toHaveLength(packet.textRuns.length);
    expect(hit2.kind).toBe('cell');
    expect(secondPassMs).toBeLessThan(25);
  });

  it('PointerController clamps cell drag outside the virtual table in O(log C) to edges and non-extra columns', () => {
    const row4000 = must(virtualRows[4000], 'row4000');
    const meta = makeVirtualMeta({
      getExtraCount: (rowId) => (rowId === row4000 ? 2 : 0),
    });
    const arena = computeVirtualArena(meta);
    const table = must(
      arena.getTableRegion(virtualTableId),
      'virtual pointer table',
    );
    expect(table.columns).toHaveLength(COL_COUNT + 1);
    expect(table.columns[COL_COUNT]?.key).toBe(TABLE_EXTRA_COL_KEY);

    const startRowId = must(virtualRows[10], 'row10');
    const startRect = must(
      arena.getCellRect(virtualTableId, startRowId, 'c3'),
      'start cell',
    );
    const onSelectionChange = vi.fn();
    const harness = createPointerHarness({
      reader: virtualReader,
      layout: arena,
      camera: makeCamera(),
      hostRect: { x: 0, y: 0, width: 800, height: 600 },
      callbacks: { onSelectionChange },
    });

    const startX = startRect.x + 10;
    const startY = startRect.y + 9;
    harness.host.dispatch('pointerdown', makePointerEvent(startX, startY));
    expect(harness.controller.mode).toBe('pressing');
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      type: 'cells',
      containerId: virtualTableId,
      anchor: { rowId: startRowId, colKey: 'c3' },
      focus: { rowId: startRowId, colKey: 'c3' },
    });

    // Outside top-left -> clamp to row 0, first non-extra column c0.
    harness.host.dispatch('pointermove', makePointerEvent(-1000, -1000));
    expect(harness.controller.mode).toBe('dragging-select');
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      type: 'cells',
      containerId: virtualTableId,
      anchor: { rowId: startRowId, colKey: 'c3' },
      focus: {
        rowId: must(virtualRows[0], 'first row'),
        colKey: 'c0',
      },
    });
    harness.host.dispatch('pointerup', makePointerEvent(-1000, -1000));
    expect(harness.controller.mode).toBe('idle');

    // Outside bottom-right -> clamp to row 4999, last non-extra column c7.
    harness.host.dispatch('pointerdown', makePointerEvent(startX, startY));
    harness.host.dispatch('pointermove', makePointerEvent(100000, 200000));
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      type: 'cells',
      containerId: virtualTableId,
      anchor: { rowId: startRowId, colKey: 'c3' },
      focus: {
        rowId: must(virtualRows[4999], 'last row'),
        colKey: `c${COL_COUNT - 1}`,
      },
    });
    const lastFocus = onSelectionChange.mock.calls.at(-1)?.[0];
    expect(lastFocus?.type).toBe('cells');
    if (lastFocus?.type === 'cells') {
      expect(lastFocus.focus.colKey).not.toBe(TABLE_EXTRA_COL_KEY);
      expect(lastFocus.focus.colKey).toBe('c7');
    }
    harness.host.dispatch('pointerup', makePointerEvent(100000, 200000));
    expect(harness.controller.mode).toBe('idle');
  });

  it('skips the getExtraCount row scan when hasExtraData is explicitly false or true', () => {
    const falseCalls = vi.fn(() => 0);
    const falseMeta = makeVirtualMeta({
      hasExtraData: false,
      getExtraCount: falseCalls,
    });
    const falseLayout = layoutDataTable(
      virtualTableId,
      falseMeta,
      new TextMeasurer(),
    );
    expect(falseCalls).not.toHaveBeenCalled();
    expect(
      falseLayout.columns.some((col) => col.key === TABLE_EXTRA_COL_KEY),
    ).toBe(false);

    const trueCalls = vi.fn(() => 1);
    const trueMeta = makeVirtualMeta({
      hasExtraData: true,
      getExtraCount: trueCalls,
    });
    const trueLayout = layoutDataTable(
      virtualTableId,
      trueMeta,
      new TextMeasurer(),
    );
    expect(trueCalls).not.toHaveBeenCalled();
    expect(
      trueLayout.columns.some((col) => col.key === TABLE_EXTRA_COL_KEY),
    ).toBe(true);
  });
});

// ===========================================================================
// 2. Node folding and boolean pill
// ===========================================================================

describe('Phase 2 Wave A — node folding & boolean pill', () => {
  it('short-circuits collapsed nodes before children/slots/tables and uses collapsedSummary ?? text', () => {
    const doc = new TestDoc();
    const hiddenChild = doc.allocLeaf('hidden child');
    const hiddenRow = doc.allocLeaf('hidden row');
    const summaryId = doc.allocContainer([hiddenChild]);
    const textId = doc.allocLeaf('plain fallback text');
    doc.setRootChildren([summaryId, textId]);
    const reader = doc.build();

    const slotDescriptor: DomSlotDescriptor = {
      poolKey: 'hidden-slot',
      measure: vi.fn(() => ({ width: 60, height: 20 })),
      mount: vi.fn(),
      update: vi.fn(),
      unmount: vi.fn(),
    };
    const painter: CustomPainter = {
      id: 'hidden-painter',
      measure: vi.fn(() => ({ width: 60, height: 20 })),
      paint: vi.fn(),
    };
    const domSlots = new Map<string, DomSlotDescriptor>([
      [slotDescriptor.poolKey, slotDescriptor],
    ]);
    const customPainters = new Map<string, CustomPainter>([
      [painter.id, painter],
    ]);

    const meta: DataTableMeta = {
      columns: [{ key: 'k', title: 'K' }],
      rowIds: [hiddenRow],
      totalRows: 1,
      getCellText: () => 'cell',
    };
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [summaryId, textId]),
    );
    descriptors.set(summaryId, {
      nodeId: summaryId,
      surface: 'none',
      decor: 'fold-chevron',
      hue: 'blue',
      container: 'stack',
      children: [hiddenChild],
      collapsible: true,
      collapsed: true,
      collapsedSummary: 'folded: 3 rows',
      domSlotId: slotDescriptor.poolKey,
      customPainterId: painter.id,
      tableMeta: meta,
      text: 'should not be used as summary',
    });
    descriptors.set(textId, {
      nodeId: textId,
      surface: 'none',
      decor: 'none',
      hue: 'green',
      collapsed: true,
      text: 'plain fallback text',
      collapsible: true,
    });
    descriptors.set(hiddenChild, leaf(hiddenChild, 'hidden child'));

    const called: NodeId[] = [];
    const baseDescriber = describerFromMap(descriptors);
    const describer: NodeDescriber = (r, nodeId, store) => {
      called.push(nodeId);
      return baseDescriber(r, nodeId, store);
    };
    const measurer = new TextMeasurer();
    const arena = new LayoutArena(measurer);
    arena.compute(reader, describer, {
      measurer,
      domSlots,
      customPainters,
    });

    expect(called).toEqual([reader.rootId, summaryId, textId]);
    expect(called).not.toContain(hiddenChild);
    expect(called).not.toContain(hiddenRow);
    expect(arena.getBox(hiddenChild)).toBeUndefined();
    expect(arena.tableRegions()).toHaveLength(0);
    expect(slotDescriptor.measure).not.toHaveBeenCalled();
    expect(painter.measure).not.toHaveBeenCalled();

    const summaryBox = must(arena.getBox(summaryId), 'summary box');
    const summaryExtras = must(
      arena.getExtras(summaryId),
      'summary extras',
    );
    const expectedSummary =
      'folded: 3 rows';
    expect(summaryExtras.text).toBe(expectedSummary);
    expect(summaryExtras.isCollapsed).toBe(true);
    expect(summaryBox.rect).toEqual({
      x: 8,
      y: 8,
      width: Math.max(
        28,
        measurer.measure(expectedSummary, true).width + 18 + CELL_PAD_X,
      ),
      height: 18,
    });
    // 18 (DECOR_FOLD_GUTTER 14 + CELL_PAD_X 4) + 100.8 (summary) + 4 (CELL_PAD_X) = 122.8.
    expect(summaryBox.rect.width).toBeCloseTo(122.8, 10);
    expect(summaryExtras.foldRect).toEqual({
      x: 8,
      y: 8,
      width: DECOR_FOLD_GUTTER,
      height: Math.min(summaryBox.rect.height, DEFAULT_LINE_HEIGHT),
    });

    const textExtras = must(arena.getExtras(textId), 'text extras');
    expect(textExtras.text).toBe('plain fallback text');
    expect(textExtras.isCollapsed).toBe(true);
    expect(textExtras.foldRect).toEqual({
      x: 8,
      y: summaryBox.rect.y + summaryBox.rect.height + MICRO_GUTTER,
      width: DECOR_FOLD_GUTTER,
      height: 18,
    });
  });

  it('records foldRect and offsets expanded collapsible children by DECOR_FOLD_GUTTER', () => {
    const doc = new TestDoc();
    const c0 = doc.allocLeaf('c0');
    const c1 = doc.allocLeaf('c1');
    const c2 = doc.allocLeaf('c2');
    const stackId = doc.allocContainer([c0, c1, c2]);
    doc.setRootChildren([stackId]);
    const reader = doc.build();

    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [stackId]),
    );
    descriptors.set(
      stackId,
      container(stackId, 'stack', [c0, c1, c2], {
        collapsible: true,
        collapsed: false,
      }),
    );
    descriptors.set(c0, leaf(c0, 'c0'));
    descriptors.set(c1, leaf(c1, 'c1'));
    descriptors.set(c2, leaf(c2, 'c2'));

    const arena = new LayoutArena();
    arena.compute(reader, describerFromMap(descriptors));

    const box = must(arena.getBox(stackId), 'stack box');
    expect(box.rect).toMatchObject({ x: 8, y: 8, height: 56 });
    expect(box.rect.height).toBeGreaterThan(DEFAULT_LINE_HEIGHT);
    const extras = must(arena.getExtras(stackId), 'stack extras');
    expect(extras.isCollapsed).toBeUndefined();
    expect(extras.foldRect).toEqual({
      x: 8,
      y: 8,
      width: DECOR_FOLD_GUTTER,
      height: DEFAULT_LINE_HEIGHT,
    });
    expect(DECOR_FOLD_GUTTER).toBe(14);

    const box0 = must(arena.getBox(c0), 'child0');
    const box1 = must(arena.getBox(c1), 'child1');
    const box2 = must(arena.getBox(c2), 'child2');
    expect(box0.rect.x).toBe(box.rect.x + DECOR_FOLD_GUTTER);
    expect(box1.rect.x).toBe(box.rect.x + DECOR_FOLD_GUTTER);
    expect(box2.rect.x).toBe(box.rect.x + DECOR_FOLD_GUTTER);
    expect(box0.rect.y).toBe(box.rect.y);
    expect(box1.rect.y).toBe(box.rect.y + 18 + MICRO_GUTTER);
    expect(box2.rect.y).toBe(box.rect.y + (18 + MICRO_GUTTER) * 2);
  });

  it('compileSceneIR emits fold chevrons, omits collapsed slots/tables, and emits the collapsed summary', () => {
    const doc = new TestDoc();
    const hiddenRow = doc.allocLeaf('hidden row');
    const collapsedId = doc.allocContainer();
    const visibleChild = doc.allocLeaf('visible child');
    const expandedId = doc.allocContainer([visibleChild]);
    doc.setRootChildren([collapsedId, expandedId]);
    const reader = doc.build();

    const collapsedMeta: DataTableMeta = {
      columns: [{ key: 'hiddenCol', title: 'HiddenCol' }],
      rowIds: [hiddenRow],
      totalRows: 1,
      getCellText: () => 'HiddenCell',
    };
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [collapsedId, expandedId]),
    );
    descriptors.set(collapsedId, {
      nodeId: collapsedId,
      surface: 'none',
      decor: 'none',
      hue: 'blue',
      container: 'data-table',
      tableMeta: collapsedMeta,
      collapsible: true,
      collapsed: true,
      collapsedSummary: '▸ 3 hidden rows',
      domSlotId: 'hidden-slot',
    });
    descriptors.set(
      expandedId,
      container(expandedId, 'stack', [visibleChild], {
        surface: 'inline',
        decor: 'fold-chevron',
        hue: 'green',
        collapsible: true,
        collapsed: false,
      }),
    );
    descriptors.set(visibleChild, leaf(visibleChild, 'visible child'));
    descriptors.set(hiddenRow, leaf(hiddenRow, 'hidden row'));

    const arena = new LayoutArena();
    arena.compute(reader, describerFromMap(descriptors));
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const packet = compileSceneIR(arena, camera, reader, 11);

    const collapsedFold = must(
      arena.getExtras(collapsedId)?.foldRect,
      'collapsed foldRect',
    );
    const expandedFold = must(
      arena.getExtras(expandedId)?.foldRect,
      'expanded foldRect',
    );
    const chevrons = packet.decors.filter(
      (decor) => decor.kind === 'fold-chevron',
    );
    expect(chevrons).toHaveLength(2);
    expect(
      chevrons.find((decor) => decor.nodeId === collapsedId),
    ).toMatchObject({
      kind: 'fold-chevron',
      nodeId: collapsedId,
      rect: collapsedFold,
      collapsed: true,
      hue: 'blue',
    });
    expect(
      chevrons.find((decor) => decor.nodeId === expandedId),
    ).toMatchObject({
      kind: 'fold-chevron',
      nodeId: expandedId,
      rect: expandedFold,
      collapsed: false,
      hue: 'green',
    });

    expect(packet.widgetSlots).toHaveLength(0);
    expect(
      packet.textRuns.some((run) => run.text === 'HiddenCol'),
    ).toBe(false);
    expect(
      packet.textRuns.some((run) => run.text === 'HiddenCell'),
    ).toBe(false);
    expect(
      packet.textRuns.some((run) => run.colKey === 'hiddenCol'),
    ).toBe(false);
    const summaryRun = packet.textRuns.find(
      (run) => run.nodeId === collapsedId,
    );
    expect(summaryRun).toBeDefined();
    expect(summaryRun).toMatchObject({
      text: '▸ 3 hidden rows',
      isCollapsedChip: true,
    });
    expect(summaryRun?.isPlaceholder).toBeUndefined();
    const collapsedFrame = packet.frames.find(
      (frame) => frame.nodeId === collapsedId,
    );
    expect(collapsedFrame).toMatchObject({
      nodeId: collapsedId,
      surface: 'fill',
      isCollapsedChip: true,
    });
    expect(
      packet.frames.filter((frame) => frame.nodeId === collapsedId),
    ).toHaveLength(1);
    expect(
      packet.textRuns.some(
        (run) => run.nodeId === visibleChild && run.text === 'visible child',
      ),
    ).toBe(true);
  });

  it('hitTestLayout returns fold-toggle targets for expanded and collapsed foldRects', () => {
    const doc = new TestDoc();
    const c0 = doc.allocLeaf('c0');
    const expandedId = doc.allocContainer([c0]);
    const collapsedId = doc.allocContainer();
    doc.setRootChildren([expandedId, collapsedId]);
    const reader = doc.build();

    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [expandedId, collapsedId]),
    );
    descriptors.set(
      expandedId,
      container(expandedId, 'stack', [c0], {
        collapsible: true,
        collapsed: false,
      }),
    );
    descriptors.set(c0, leaf(c0, 'c0'));
    descriptors.set(collapsedId, {
      nodeId: collapsedId,
      surface: 'inline',
      decor: 'fold-chevron',
      hue: 'blue',
      collapsible: true,
      collapsed: true,
      collapsedSummary: 'folded',
    });

    const arena = new LayoutArena();
    arena.compute(reader, describerFromMap(descriptors));
    const camera = makeCamera();
    const expandedFold = must(
      arena.getExtras(expandedId)?.foldRect,
      'expanded foldRect',
    );
    const collapsedFold = must(
      arena.getExtras(collapsedId)?.foldRect,
      'collapsed foldRect',
    );

    expect(
      hitTestLayout(
        arena,
        expandedFold.x + expandedFold.width / 2,
        expandedFold.y + expandedFold.height / 2,
        camera,
      ),
    ).toEqual({
      kind: 'fold-toggle',
      nodeId: expandedId,
      collapsed: false,
      rect: expandedFold,
    });
    expect(
      hitTestLayout(
        arena,
        collapsedFold.x + collapsedFold.width / 2,
        collapsedFold.y + collapsedFold.height / 2,
        camera,
      ),
    ).toEqual({
      kind: 'fold-toggle',
      nodeId: collapsedId,
      collapsed: true,
      rect: collapsedFold,
    });
  });

  it('PointerController hovers fold chevrons as pointer and fires onFoldToggle with alt and threshold tolerance', () => {
    const doc = new TestDoc();
    const collapsedId = doc.allocContainer();
    const childId = doc.allocLeaf('child');
    const expandedId = doc.allocContainer([childId]);
    doc.setRootChildren([expandedId, collapsedId]);
    const reader = doc.build();

    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [expandedId, collapsedId]),
    );
    descriptors.set(
      expandedId,
      container(expandedId, 'stack', [childId], {
        collapsible: true,
        collapsed: false,
      }),
    );
    descriptors.set(childId, leaf(childId, 'child'));
    descriptors.set(collapsedId, {
      nodeId: collapsedId,
      surface: 'inline',
      decor: 'fold-chevron',
      hue: 'blue',
      collapsible: true,
      collapsed: true,
      collapsedSummary: 'folded',
    });

    const arena = new LayoutArena();
    arena.compute(reader, describerFromMap(descriptors));
    const expandedFold = must(
      arena.getExtras(expandedId)?.foldRect,
      'expanded foldRect',
    );
    const collapsedFold = must(
      arena.getExtras(collapsedId)?.foldRect,
      'collapsed foldRect',
    );
    const onFoldToggle = vi.fn();
    const harness = createPointerHarness({
      reader,
      layout: arena,
      camera: makeCamera(),
      callbacks: { onFoldToggle },
    });
    const foldPoint = (rect: Rect) => ({
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
    });

    const collapsedPoint = foldPoint(collapsedFold);
    harness.host.dispatch(
      'pointermove',
      makePointerEvent(collapsedPoint.x, collapsedPoint.y),
    );
    expect(harness.host.style.cursor).toBe('pointer');

    harness.host.dispatch(
      'pointerdown',
      makePointerEvent(collapsedPoint.x, collapsedPoint.y),
    );
    harness.host.dispatch(
      'pointerup',
      makePointerEvent(collapsedPoint.x, collapsedPoint.y),
    );
    expect(onFoldToggle).toHaveBeenLastCalledWith(collapsedId, false, false);

    harness.host.dispatch(
      'pointerdown',
      makePointerEvent(collapsedPoint.x, collapsedPoint.y, { altKey: true }),
    );
    harness.host.dispatch(
      'pointerup',
      makePointerEvent(collapsedPoint.x, collapsedPoint.y, { altKey: true }),
    );
    expect(onFoldToggle).toHaveBeenLastCalledWith(collapsedId, false, true);

    const expandedPoint = foldPoint(expandedFold);
    harness.host.dispatch(
      'pointerdown',
      makePointerEvent(expandedPoint.x, expandedPoint.y),
    );
    harness.host.dispatch(
      'pointerup',
      makePointerEvent(expandedPoint.x, expandedPoint.y),
    );
    expect(onFoldToggle).toHaveBeenLastCalledWith(expandedId, true, false);

    const callsBeforeOutside = onFoldToggle.mock.calls.length;
    harness.host.dispatch(
      'pointerdown',
      makePointerEvent(collapsedPoint.x, collapsedPoint.y),
    );
    // Release > threshold away suppresses toggle.
    harness.host.dispatch(
      'pointerup',
      makePointerEvent(collapsedPoint.x + 20, collapsedPoint.y),
    );
    expect(onFoldToggle.mock.calls.length).toBe(callsBeforeOutside);
  });

  it('paints fold chevrons, booleanPill checkbox states, and snapped blue fill pill outlines with zero shadow', () => {
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    });

    // Fold chevrons (expanded + collapsed).
    {
      const rec = new RecordingContext();
      const packet = createPacket({
        decors: [
          {
            nodeId: 1,
            kind: 'fold-chevron',
            rect: { x: 20, y: 20, width: 14, height: 18 },
            hue: 'blue',
            collapsed: false,
          },
          {
            nodeId: 2,
            kind: 'fold-chevron',
            rect: { x: 60, y: 20, width: 14, height: 18 },
            hue: 'blue',
            collapsed: true,
          },
        ],
      });
      paintBackgroundCanvas(asCanvasContext(rec), camera, packet, darkPalette);
      expect(rec.calls.every((call) => call.shadowBlur === 0)).toBe(true);
      expect(rec.calls.filter((call) => call.op === 'fill')).toHaveLength(0);
      expect(rec.calls.some((call) => call.op === 'closePath')).toBe(false);
      const strokes = rec.calls.filter((call) => call.op === 'stroke');
      expect(strokes).toHaveLength(2);
      const expectedColor = darkPalette.resolveHue('blue').fg;
      expect(strokes.every((call) => call.strokeStyle === expectedColor)).toBe(
        true,
      );
      expect(
        strokes.every((call) => Math.abs(call.globalAlpha - 0.85) < 1e-9),
      ).toBe(true);
      expect(strokes.every((call) => call.lineWidth === 1)).toBe(true);
      expect(strokes.every((call) => call.lineCap === 'square')).toBe(true);
      expect(strokes.every((call) => call.lineJoin === 'miter')).toBe(true);
      for (const stroke of strokes) {
        expect(stroke.path?.map((cmd) => cmd.op)).toEqual([
          'moveTo',
          'lineTo',
          'lineTo',
        ]);
      }
      const expandedStroke = must(strokes[0], 'expanded chevron stroke');
      expect(expandedStroke.path?.map((cmd) => cmd.args)).toEqual([
        [24, 27],
        [27, 31],
        [30, 27],
      ]);
      const collapsedStroke = must(strokes[1], 'collapsed chevron stroke');
      expect(collapsedStroke.path?.map((cmd) => cmd.args)).toEqual([
        [65, 26],
        [69, 29],
        [65, 32],
      ]);
      expect(rec.saveCount).toBe(rec.restoreCount);
    }

    // Boolean pill checkbox: checked (BoolTrue), unchecked (BoolFalse), empty reader.
    {
      const frame = {
        nodeId: 7,
        rect: { x: 10, y: 10, width: 80, height: 20 },
        surface: 'inline' as const,
        hue: 'blue' as const,
        booleanPill: true,
      };
      const packet = createPacket({ frames: [frame] });
      const blueColors = darkPalette.resolveHue('blue');
      const checkedReader = {
        exists: () => true,
        subKind: () => ScalarSubKind.BoolTrue,
      } as unknown as DocReader;
      const checked = new RecordingContext();
      paintBackgroundCanvas(
        asCanvasContext(checked),
        camera,
        packet,
        darkPalette,
        undefined,
        checkedReader,
      );
      expect(checked.calls.every((call) => call.shadowBlur === 0)).toBe(true);
      // Borderless container fill (blue inline bg), no isTrue container stroke.
      const checkedContainerFill = checked.calls.find(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === blueColors.bg &&
          call.args[0] === 10 &&
          call.args[1] === 10,
      );
      expect(checkedContainerFill?.args).toEqual([10, 10, 80, 20]);
      expect(
        checked.calls.some((call) => call.op === 'strokeRect'),
      ).toBe(false);
      // True checkbox: solid 8x8 colors.fg fill at bx = sx + 4 = 14, by = 15.
      const checkedBox = checked.calls.find(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === blueColors.fg &&
          call.args[0] === 14 &&
          call.args[1] === 15,
      );
      expect(checkedBox?.args).toEqual([14, 15, 8, 8]);
      // Crisp 1px palette.bg checkmark with square caps/miter joins.
      const checkStroke = checked.calls.find(
        (call) =>
          call.op === 'stroke' && call.strokeStyle === darkPalette.bg,
      );
      expect(checkStroke).toBeDefined();
      expect(checkStroke?.lineWidth).toBe(1);
      expect(checkStroke?.lineCap).toBe('square');
      expect(checkStroke?.lineJoin).toBe('miter');
      expect(checkStroke?.path?.map((cmd) => cmd.op)).toEqual([
        'moveTo',
        'lineTo',
        'lineTo',
      ]);
      expect(checkStroke?.path?.map((cmd) => cmd.args)).toEqual([
        [16, 19],
        [17, 21],
        [20, 17],
      ]);
      // Radius is 0: no curved path primitive fills remain.
      expect(checked.calls.some((call) => call.op === 'fill')).toBe(false);
      expect(
        checked.calls.some((call) => call.op === 'quadraticCurveTo'),
      ).toBe(false);

      const uncheckedReader = {
        exists: () => true,
        subKind: () => ScalarSubKind.BoolFalse,
      } as unknown as DocReader;
      const unchecked = new RecordingContext();
      paintBackgroundCanvas(
        asCanvasContext(unchecked),
        camera,
        packet,
        darkPalette,
        undefined,
        uncheckedReader,
      );
      expect(unchecked.calls.every((call) => call.shadowBlur === 0)).toBe(true);
      const uncheckedContainerFill = unchecked.calls.find(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === blueColors.bg &&
          call.args[0] === 10 &&
          call.args[1] === 10,
      );
      expect(uncheckedContainerFill?.args).toEqual([10, 10, 80, 20]);
      // False checkbox: opaque palette.bg 8x8 fill + colors.stroke 1px frame.
      const uncheckedBox = unchecked.calls.find(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.bg &&
          call.args[0] === 14 &&
          call.args[1] === 15,
      );
      expect(uncheckedBox?.args).toEqual([14, 15, 8, 8]);
      const uncheckedStrokes = unchecked.calls.filter(
        (call) =>
          call.op === 'strokeRect' && call.strokeStyle === blueColors.stroke,
      );
      expect(uncheckedStrokes).toHaveLength(1);
      expect(uncheckedStrokes[0]?.args).toEqual([14.5, 15.5, 7, 7]);
      expect(uncheckedStrokes[0]?.lineWidth).toBe(1);
      // No container outline and no fg checkmark fill/stroke for false.
      expect(
        unchecked.calls.some((call) => call.op === 'stroke'),
      ).toBe(false);
      expect(
        unchecked.calls.some(
          (call) =>
            call.op === 'fillRect' && call.fillStyle === blueColors.fg,
        ),
      ).toBe(false);

      const empty = new RecordingContext();
      expect(() =>
        paintBackgroundCanvas(
          asCanvasContext(empty),
          camera,
          packet,
          darkPalette,
          undefined,
          {} as unknown as DocReader,
        ),
      ).not.toThrow();
      expect(empty.calls.every((call) => call.shadowBlur === 0)).toBe(true);
      expect(
        empty.calls.some(
          (call) =>
            call.op === 'fillRect' && call.fillStyle === blueColors.bg,
        ),
      ).toBe(true);
      expect(
        empty.calls.some(
          (call) =>
            call.op === 'fillRect' && call.fillStyle === darkPalette.bg,
        ),
      ).toBe(true);
      expect(
        empty.calls.some(
          (call) =>
            call.op === 'strokeRect' &&
            call.strokeStyle === blueColors.stroke,
        ),
      ).toBe(true);
    }

    // Blue fill pill outline with sharp snapped strokeRect (radius = 0).
    {
      const rec = new RecordingContext();
      const packet = createPacket({
        frames: [
          {
            nodeId: 9,
            rect: { x: 10, y: 10, width: 80, height: 20 },
            surface: 'fill',
            hue: 'blue',
          },
        ],
      });
      paintBackgroundCanvas(asCanvasContext(rec), camera, packet, darkPalette);
      expect(rec.calls.every((call) => call.shadowBlur === 0)).toBe(true);
      const blueColors = darkPalette.resolveHue('blue');
      const fill = rec.calls.find(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === blueColors.bg &&
          call.args[0] === 10 &&
          call.args[1] === 10,
      );
      expect(fill?.args).toEqual([10, 10, 80, 20]);
      const strokes = rec.calls.filter((call) => call.op === 'strokeRect');
      expect(strokes).toHaveLength(1);
      const stroke = must(strokes[0], 'blue fill pill stroke');
      expect(stroke.strokeStyle).toBe(blueColors.stroke);
      expect(stroke.lineWidth).toBe(1);
      expect(stroke.args).toEqual([10.5, 10.5, 79, 19]);
      expect(isHalfPixel(stroke.args[0] as number)).toBe(true);
      expect(isHalfPixel(stroke.args[1] as number)).toBe(true);
      expect(
        rec.calls.some(
          (call) =>
            call.op === 'quadraticCurveTo' ||
            call.op === 'arcTo' ||
            call.op === 'stroke',
        ),
      ).toBe(false);
    }
  });
});

// ===========================================================================
// 3. Table column resize & footer summary row
// ===========================================================================

describe('Phase 2 Wave A — table column resize & footer summary row', () => {
  const doc = new TestDoc();
  const rows: NodeId[] = [
    doc.allocLeaf('r0'),
    doc.allocLeaf('r1'),
    doc.allocLeaf('r2'),
  ];
  const tableId = doc.allocContainer();
  doc.setRootChildren([tableId]);
  const reader = doc.build();

  const footerText = 'TOTAL 1234567890';
  const footerSummary: Record<string, TableFooterCell> = {
    name: { text: 'sum', hue: 'amber', align: 'left' },
    total: {
      text: footerText,
      align: 'right',
      hue: 'green',
      tooltip: 'sum total',
    },
  };
  const extraCounts = new Map<NodeId, number>();
  extraCounts.set(must(rows[1], 'row1'), 2);
  const meta: DataTableMeta = {
    columns: [
      { key: 'name', title: 'Name' },
      { key: 'total', title: 'T' },
      { key: 'resize', title: 'R', width: 100, minWidth: 60, maxWidth: 180 },
    ],
    rowIds: rows,
    totalRows: 10,
    maxPreviewRows: 3,
    extraCounts,
    footerSummary,
    getCellText: (_rowId, colKey) => {
      if (colKey === 'name') return 'item';
      if (colKey === 'total') return '1';
      return 'x';
    },
  };

  function computeArena(measurer: TextMeasurer): LayoutArena {
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [tableId]),
    );
    descriptors.set(tableId, tableDescriptor(tableId, meta));
    const arena = new LayoutArena(measurer);
    arena.compute(reader, describerFromMap(descriptors), { measurer });
    return arena;
  }

  it('sizes footer row below data and above drill-down, widens auto columns, and translates cleanly', () => {
    const measurer = new TextMeasurer();
    const layout = layoutDataTable(tableId, meta, measurer, {
      originX: 0,
      originY: 0,
    });

    const totalIdx = must(layout.colIndexMap.get('total'), 'total idx');
    const expectedFooterWidth =
      measurer.measure(footerText, true).width + CELL_PAD_X * 2;
    expect(expectedFooterWidth).toBeGreaterThan(TABLE_MIN_COL_WIDTH);
    expect(expectedFooterWidth).toBeLessThan(TABLE_MAX_COL_WIDTH);
    expect(layout.colWidths[totalIdx]).toBe(expectedFooterWidth);

    expect(TABLE_FOOTER_HEIGHT).toBe(18);
    const footerRect = must(layout.footerRect, 'footerRect');
    expect(footerRect).toMatchObject({
      x: 0,
      width: layout.width,
      height: 18,
    });
    // 3 rows: rowsStartY=21, step=19 -> last row bottom = 21 + 2*19 + 18 = 77.
    const lastDataBottom = 21 + 2 * 19 + 18;
    expect(footerRect.y).toBe(lastDataBottom + 1);
    const drillRect = must(layout.drillDownRect, 'drillDownRect');
    expect(drillRect.y).toBe(footerRect.y + footerRect.height + 1);
    expect(drillRect.y).toBeGreaterThan(footerRect.y + footerRect.height);

    const footerCells = must(layout.footerCells, 'footerCells');
    expect(footerCells).toHaveLength(layout.columns.length);
    const totalCell = must(
      footerCells.find((cell) => cell.colKey === 'total'),
      'total footer cell',
    );
    expect(totalCell).toMatchObject({
      colKey: 'total',
      text: footerText,
      align: 'right',
      hue: 'green',
      tooltip: 'sum total',
      rect: {
        x: must(layout.colX[totalIdx], 'total colX'),
        y: footerRect.y,
        width: must(layout.colWidths[totalIdx], 'total colWidth'),
        height: 18,
      },
    });

    const translated = translateDataTableLayout(layout, 40, 25);
    expect(translated.footerRect).toEqual({
      x: footerRect.x + 40,
      y: footerRect.y + 25,
      width: footerRect.width,
      height: footerRect.height,
    });
    for (const cell of translated.footerCells ?? []) {
      const original = must(
        footerCells.find((entry) => entry.colKey === cell.colKey),
        `original footer ${cell.colKey}`,
      );
      expect(cell.rect).toEqual({
        x: original.rect.x + 40,
        y: original.rect.y + 25,
        width: original.rect.width,
        height: original.rect.height,
      });
    }
    expect(translated.drillDownRect).toEqual({
      x: drillRect.x + 40,
      y: drillRect.y + 25,
      width: drillRect.width,
      height: drillRect.height,
    });
    const header = must(translated.headers[0], 'first header');
    const originalHeader = must(layout.headers[0], 'original first header');
    expect(header.rect.x).toBe(originalHeader.rect.x + 40);
    expect(header.rect.y).toBe(originalHeader.rect.y + 25);
    const translatedCell = must(
      translated.getCellRect(must(rows[0], 'row0'), 'name'),
      'translated cell',
    );
    expect(translatedCell).toEqual({
      x: must(layout.getCellRect(must(rows[0], 'row0'), 'name'), 'cell').x + 40,
      y: must(layout.getCellRect(must(rows[0], 'row0'), 'name'), 'cell').y + 25,
      width: must(layout.getCellRect(must(rows[0], 'row0'), 'name'), 'cell')
        .width,
      height: must(layout.getCellRect(must(rows[0], 'row0'), 'name'), 'cell')
        .height,
    });
  });

  it('emits footer frames/runs without header key collision and renders both in FlatDomPool', () => {
    const measurer = new TextMeasurer();
    const arena = computeArena(measurer);
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const packet = compileSceneIR(arena, camera, reader, 5);
    const region = must(arena.getTableRegion(tableId), 'table region');
    const footerCells = must(region.footerCells, 'region footer cells');
    const footerFrames = packet.frames.filter((frame) => frame.isFooter);
    expect(footerFrames).toHaveLength(footerCells.length);
    for (const frame of footerFrames) {
      expect(frame.isFooter).toBe(true);
      expect(frame.nodeId).toBe(tableId);
      expect(frame.surface).toBe('bg');
    }
    const totalFooterFrame = must(
      footerFrames.find((frame) => frame.hue === 'green'),
      'green total footer frame',
    );
    const totalFooterCell = must(
      footerCells.find((cell) => cell.colKey === 'total'),
      'total footer cell',
    );
    expect(totalFooterFrame.rect).toEqual(totalFooterCell.rect);

    const footerRun = must(
      packet.textRuns.find((run) => run.colKey === `__footer:total`),
      'footer text run',
    );
    expect(footerRun).toMatchObject({
      nodeId: tableId,
      text: footerText,
      hue: 'green',
      align: 'right',
      multiline: false,
      colKey: '__footer:total',
    });
    expect(footerRun.rect).toEqual(paddedRect(totalFooterCell.rect));
    const headerRun = must(
      packet.textRuns.find((run) => run.colKey === 'total'),
      'header text run',
    );
    expect(headerRun.colKey).toBe('total');
    expect(headerRun.colKey).not.toBe(footerRun.colKey);
    expect(headerRun.text).toContain('T');

    // Sync through FlatDomPool: both header and footer leaves coexist, so
    // header/footer keys do not collide.
    const poolDoc = new FakeDocument();
    const domLayer = poolDoc.createElement('div');
    const pool = new FlatDomPool(asElement(domLayer));
    const syncResult = pool.sync(camera, packet, darkPalette);
    expect(syncResult.activeWidgetCount).toBe(0);
    expect(syncResult.overflowTextRuns).toHaveLength(0);
    expect(syncResult.activeTextCount).toBe(packet.textRuns.length);
    expect(domLayer.children).toHaveLength(packet.textRuns.length);
    const leafTexts = domLayer.children.map((child) => child.textContent);
    expect(leafTexts).toContain(headerRun.text);
    expect(leafTexts).toContain(footerText);
    pool.dispose();
    expect(domLayer.children).toHaveLength(0);
  });

  it('paints footer background with bgElevated and a 1px snapped borderStrong top divider', () => {
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    });
    const rec = new RecordingContext();
    const packet = createPacket({
      frames: [
        {
          nodeId: tableId,
          rect: { x: 10, y: 40, width: 120, height: 18 },
          surface: 'bg',
          hue: 'neutral',
          isFooter: true,
        },
      ],
    });
    paintBackgroundCanvas(asCanvasContext(rec), camera, packet, darkPalette);
    expect(rec.calls.every((call) => call.shadowBlur === 0)).toBe(true);
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.bgElevated &&
          call.args[0] === 10 &&
          call.args[1] === 40 &&
          call.args[2] === 120 &&
          call.args[3] === 18,
      ),
    ).toBe(true);
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.borderStrong &&
          call.args[0] === 10 &&
          call.args[1] === 40 &&
          call.args[2] === 120 &&
          call.args[3] === 1,
      ),
    ).toBe(true);
    expect(
      rec.calls.filter(
        (call) => call.op === 'fill' && call.fillStyle === darkPalette.bgElevated,
      ),
    ).toHaveLength(0);
    expect(rec.saveCount).toBe(rec.restoreCount);
  });

  it('hit-tests table-summary and table-col-resize edges with zoom-aware priority, skipping _extra', () => {
    const arena = computeArena(new TextMeasurer());
    const table = must(arena.getTableRegion(tableId), 'table region');
    const footerCells = must(table.footerCells, 'footer cells');
    const totalFooter = must(
      footerCells.find((cell) => cell.colKey === 'total'),
      'total footer',
    );
    const zoom1 = makeCamera({ zoom: 1 });
    const zoom2 = makeCamera({ zoom: 2 });
    const headerMidY = table.rect.y + table.headerHeight / 2;

    expect(
      hitTestLayout(
        arena,
        totalFooter.rect.x + totalFooter.rect.width / 2,
        totalFooter.rect.y + totalFooter.rect.height / 2,
        zoom1,
      ),
    ).toEqual({
      kind: 'table-summary',
      tableId,
      colKey: 'total',
      rect: totalFooter.rect,
    });

    const resizeIdx = must(table.colIndexMap.get('resize'), 'resize idx');
    const resizeCol = must(table.columns[resizeIdx], 'resize col');
    const edgeX =
      must(table.colX[resizeIdx], 'resize colX') +
      must(table.colWidths[resizeIdx], 'resize colWidth');
    expect(resizeCol.key).toBe('resize');

    for (const [camera, zoom] of [
      [zoom1, 1],
      [zoom2, 2],
    ] as const) {
      const band = 4 / zoom;
      const leftHit = hitTestLayout(arena, edgeX - band, headerMidY, camera);
      expect(leftHit.kind).toBe('table-col-resize');
      if (leftHit.kind !== 'table-col-resize') throw new Error('expected resize');
      expect(leftHit).toMatchObject({
        tableId,
        colKey: 'resize',
        colIndex: resizeIdx,
        currentWidth: 100,
        minWidth: 60,
        maxWidth: 180,
        rect: {
          x: edgeX - band,
          y: table.rect.y,
          width: band * 2,
          height: table.headerHeight,
        },
      });
      expect(hitTestLayout(arena, edgeX + band, headerMidY, camera).kind).toBe(
        'table-col-resize',
      );
      // Just beyond the resize band falls through to the header.
      const outsideHit = hitTestLayout(
        arena,
        edgeX - band - 0.5,
        headerMidY,
        camera,
      );
      expect(outsideHit.kind).toBe('table-header');
      if (outsideHit.kind === 'table-header') {
        expect(outsideHit.colKey).toBe('resize');
      }
    }

    const extraIdx = must(table.columns.length - 1, 'extra idx');
    const extraCol = must(table.columns[extraIdx], 'extra col');
    expect(extraCol.key).toBe(TABLE_EXTRA_COL_KEY);
    const extraEdgeX =
      must(table.colX[extraIdx], 'extra colX') +
      must(table.colWidths[extraIdx], 'extra colWidth');
    for (const [camera, zoom] of [
      [zoom1, 1],
      [zoom2, 2],
    ] as const) {
      const insideExtra = hitTestLayout(
        arena,
        extraEdgeX - 1,
        headerMidY,
        camera,
      );
      expect(insideExtra.kind).toBe('table-header');
      if (insideExtra.kind === 'table-header') {
        expect(insideExtra.colKey).toBe(TABLE_EXTRA_COL_KEY);
      }
      expect(
        hitTestLayout(arena, extraEdgeX, headerMidY, camera).kind,
      ).not.toBe('table-col-resize');
      // Inside the extra column's resize band (would be resize for normal cols).
      expect(
        hitTestLayout(arena, extraEdgeX - (4 / zoom), headerMidY, camera).kind,
      ).toBe('table-header');
      expect(zoom).toBeGreaterThan(0);
    }
  });

  it('PointerController resizes columns with clamping/guide/commit/cancel and deduplicated double-click autofit', () => {
    const arena = computeArena(new TextMeasurer());
    const table = must(arena.getTableRegion(tableId), 'table region');
    const resizeIdx = must(table.colIndexMap.get('resize'), 'resize idx');
    const edgeX =
      must(table.colX[resizeIdx], 'resize colX') +
      must(table.colWidths[resizeIdx], 'resize colWidth');
    const headerMidY = table.rect.y + table.headerHeight / 2;
    const camera = makeCamera();
    const onTableColumnResize = vi.fn();
    const onTableColumnResizeCommit = vi.fn();
    const onTableColumnAutoFit = vi.fn();
    const onColResizeGuideChange = vi.fn();
    const onOverlayChange = vi.fn();
    const onTableHeaderClick = vi.fn();
    const onTableSummaryClick = vi.fn();
    const calls = {
      onTableColumnResize,
      onTableColumnResizeCommit,
      onTableColumnAutoFit,
      onColResizeGuideChange,
      onOverlayChange,
      onTableHeaderClick,
      onTableSummaryClick,
    };

    const harness = createPointerHarness({
      reader,
      layout: arena,
      camera,
      callbacks: calls,
    });

    // Hover on resize edge -> col-resize cursor.
    harness.host.dispatch(
      'pointermove',
      makePointerEvent(edgeX, headerMidY),
    );
    expect(harness.host.style.cursor).toBe('col-resize');

    // Drag: enter dragging-col-resize, emit preview + guide, clamp min/max.
    harness.host.dispatch(
      'pointerdown',
      makePointerEvent(edgeX, headerMidY),
    );
    expect(harness.controller.mode).toBe('pressing');
    expect(harness.host.style.cursor).toBe('col-resize');
    expect(harness.host.hasPointerCapture(1)).toBe(true);

    harness.host.dispatch(
      'pointermove',
      makePointerEvent(edgeX + 3, headerMidY),
    );
    expect(harness.controller.mode).toBe('pressing');
    expect(onTableColumnResize).not.toHaveBeenCalled();

    harness.host.dispatch(
      'pointermove',
      makePointerEvent(edgeX + 20, headerMidY),
    );
    expect(harness.controller.mode).toBe('dragging-col-resize');
    expect(onTableColumnResize).toHaveBeenLastCalledWith(
      tableId,
      'resize',
      120,
    );
    const guideBottom = table.footerRect !== undefined
      ? table.footerRect.y + table.footerRect.height
      : table.rect.y + table.rect.height;
    const expectedGuide120 = {
      x: edgeX + 20,
      y1: table.rect.y,
      y2: guideBottom,
    };
    expect(harness.controller.colResizeGuide).toEqual(expectedGuide120);
    expect(onColResizeGuideChange).toHaveBeenLastCalledWith(expectedGuide120);
    expect(onOverlayChange).toHaveBeenLastCalledWith({
      hoveredHandle: null,
      activeHandle: null,
      colResizeGuide: expectedGuide120,
      hoveredFoldNodeId: null,
    });

    harness.host.dispatch(
      'pointermove',
      makePointerEvent(edgeX - 500, headerMidY),
    );
    expect(onTableColumnResize).toHaveBeenLastCalledWith(
      tableId,
      'resize',
      60,
    );
    expect(harness.controller.colResizeGuide?.x).toBe(edgeX - 40);

    harness.host.dispatch(
      'pointermove',
      makePointerEvent(edgeX + 500, headerMidY),
    );
    expect(onTableColumnResize).toHaveBeenLastCalledWith(
      tableId,
      'resize',
      180,
    );
    expect(harness.controller.colResizeGuide?.x).toBe(edgeX + 80);

    harness.host.dispatch(
      'pointermove',
      makePointerEvent(edgeX + 30, headerMidY),
    );
    expect(onTableColumnResize).toHaveBeenLastCalledWith(
      tableId,
      'resize',
      130,
    );
    harness.host.dispatch(
      'pointerup',
      makePointerEvent(edgeX + 30, headerMidY),
    );
    expect(harness.controller.mode).toBe('idle');
    expect(onTableColumnResizeCommit).toHaveBeenCalledTimes(1);
    expect(onTableColumnResizeCommit).toHaveBeenLastCalledWith(
      tableId,
      'resize',
      130,
    );
    expect(harness.controller.colResizeGuide).toBeNull();
    expect(onColResizeGuideChange).toHaveBeenLastCalledWith(null);
    expect(harness.host.hasPointerCapture(1)).toBe(false);

    // pointercancel aborts without commit and clears guide.
    onTableColumnResizeCommit.mockClear();
    harness.host.dispatch('pointerdown', makePointerEvent(edgeX, headerMidY));
    harness.host.dispatch(
      'pointermove',
      makePointerEvent(edgeX + 25, headerMidY),
    );
    expect(harness.controller.mode).toBe('dragging-col-resize');
    expect(harness.controller.colResizeGuide).not.toBeNull();
    harness.host.dispatch(
      'pointercancel',
      makePointerEvent(edgeX + 25, headerMidY),
    );
    expect(harness.controller.mode).toBe('idle');
    expect(onTableColumnResizeCommit).not.toHaveBeenCalled();
    expect(harness.controller.colResizeGuide).toBeNull();
    expect(onColResizeGuideChange).toHaveBeenLastCalledWith(null);
    expect(harness.host.style.cursor).toBe('default');

    // Clicking a footer summary cell fires onTableSummaryClick.
    const footerPrompt = must(
      table.footerCells?.find((cell) => cell.colKey === 'total'),
      'total footer cell',
    );
    harness.host.dispatch(
      'pointerdown',
      makePointerEvent(
        footerPrompt.rect.x + 10,
        footerPrompt.rect.y + footerPrompt.rect.height / 2,
      ),
    );
    harness.host.dispatch(
      'pointerup',
      makePointerEvent(
        footerPrompt.rect.x + 10,
        footerPrompt.rect.y + footerPrompt.rect.height / 2,
      ),
    );
    expect(onTableSummaryClick).toHaveBeenCalledTimes(1);
    expect(onTableSummaryClick).toHaveBeenLastCalledWith(
      tableId,
      'total',
      footerPrompt.rect,
    );

    // Rapid double pointerup triggers autofit and dedups native dblclick echo.
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const autoHarness = createPointerHarness({
      reader,
      layout: arena,
      camera,
      callbacks: calls,
    });
    autoHarness.host.dispatch(
      'pointerdown',
      makePointerEvent(edgeX, headerMidY),
    );
    autoHarness.host.dispatch(
      'pointerup',
      makePointerEvent(edgeX, headerMidY),
    );
    expect(onTableColumnAutoFit).not.toHaveBeenCalled();
    vi.setSystemTime(1100);
    autoHarness.host.dispatch(
      'pointerdown',
      makePointerEvent(edgeX, headerMidY),
    );
    autoHarness.host.dispatch(
      'pointerup',
      makePointerEvent(edgeX, headerMidY),
    );
    expect(onTableColumnAutoFit).toHaveBeenCalledTimes(1);
    expect(onTableColumnAutoFit).toHaveBeenLastCalledWith(tableId, 'resize');
    // Trailing native dblclick is suppressed (echo dedup).
    autoHarness.host.dispatch(
      'dblclick',
      makePointerEvent(edgeX, headerMidY),
    );
    expect(onTableColumnAutoFit).toHaveBeenCalledTimes(1);

    // Native dblclick alone triggers autofit once; immediate duplicate echo ignored.
    onTableColumnAutoFit.mockClear();
    vi.setSystemTime(5000);
    const dblHarness = createPointerHarness({
      reader,
      layout: arena,
      camera,
      callbacks: calls,
    });
    dblHarness.host.dispatch(
      'dblclick',
      makePointerEvent(edgeX, headerMidY),
    );
    expect(onTableColumnAutoFit).toHaveBeenCalledTimes(1);
    expect(onTableColumnAutoFit).toHaveBeenLastCalledWith(tableId, 'resize');
    dblHarness.host.dispatch(
      'dblclick',
      makePointerEvent(edgeX, headerMidY),
    );
    expect(onTableColumnAutoFit).toHaveBeenCalledTimes(1);
  });

  it('HybridRenderer paints default dashed colResizeGuide and honors custom paintColResizeGuide hook', () => {
    {
      const doc = new FakeDocument();
      const host = doc.createElement('div');
      host.rect = { x: 0, y: 0, width: 400, height: 300 };
      host.clientWidth = 400;
      host.clientHeight = 300;
      const renderer = new HybridRenderer();
      renderer.attach(asElement(host));
      const layers = must(renderer.getLayers(), 'hybrid layers');
      const overlayCanvas = layers.overlayCanvas as unknown as FakeCanvasElement;
      const camera = makeCamera({
        x: 10,
        y: 5,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      });
      const guide = { x: 110, y1: 20, y2: 220 };
      const overlay: OverlayState = {
        ...createEmptyOverlay(),
        colResizeGuide: guide,
      };
      renderer.commitFrame(
        camera,
        createPacket({ contentSize: { width: 400, height: 300 } }),
        overlay,
        darkPalette,
      );
      const calls = overlayCanvas.recorder.calls;
      expect(calls.every((call) => call.shadowBlur === 0)).toBe(true);
      const dashOn = calls.find(
        (call) =>
          call.op === 'setLineDash' &&
          Array.isArray(call.args[0]) &&
          (call.args[0] as number[])[0] === 3 &&
          (call.args[0] as number[])[1] === 2,
      );
      expect(dashOn).toBeDefined();
      const onCallIndex = calls.indexOf(must(dashOn, 'dash on'));
      const dashOff = calls
        .slice(onCallIndex + 1)
        .find((call) => call.op === 'setLineDash');
      expect(dashOff?.args[0]).toEqual([]);
      const stroke = calls.find(
        (call) =>
          call.op === 'stroke' &&
          call.strokeStyle === darkPalette.selection &&
          call.lineWidth === 1,
      );
      expect(stroke).toBeDefined();
      const path = stroke?.path ?? [];
      const move = path.find((cmd) => cmd.op === 'moveTo');
      const line = path.find((cmd) => cmd.op === 'lineTo');
      expect(move?.args).toEqual([100.5, 15]);
      expect(line?.args).toEqual([100.5, 215]);
      expect(overlayCanvas.recorder.depth).toBe(0);
      renderer.detach();
    }

    {
      const doc = new FakeDocument();
      const host = doc.createElement('div');
      host.rect = { x: 0, y: 0, width: 400, height: 300 };
      host.clientWidth = 400;
      host.clientHeight = 300;
      const hook = vi.fn(
        (
          ctx: CanvasRenderingContext2D,
          _camera: FrameCamera,
          _guide: { x: number; y1: number; y2: number },
          _palette: ThemePaletteSnapshot,
        ) => {
          ctx.fillRect(7, 8, 9, 10);
        },
      );
      const renderer = new HybridRenderer({
        overlayHooks: { paintColResizeGuide: hook },
      });
      renderer.attach(asElement(host));
      const layers = must(renderer.getLayers(), 'custom hybrid layers');
      const overlayCanvas = layers.overlayCanvas as unknown as FakeCanvasElement;
      const camera = makeCamera({
        x: 10,
        y: 5,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      });
      const guide = { x: 140, y1: 30, y2: 180 };
      const overlay: OverlayState = {
        ...createEmptyOverlay(),
        colResizeGuide: guide,
      };
      renderer.commitFrame(
        camera,
        createPacket({ contentSize: { width: 400, height: 300 } }),
        overlay,
        darkPalette,
      );
      expect(hook).toHaveBeenCalledTimes(1);
      expect(hook).toHaveBeenCalledWith(
        overlayCanvas.ctx,
        camera,
        guide,
        darkPalette,
      );
      expect(
        overlayCanvas.recorder.calls.some(
          (call) =>
            call.op === 'fillRect' &&
            call.args[0] === 7 &&
            call.args[1] === 8 &&
            call.args[2] === 9 &&
            call.args[3] === 10,
        ),
      ).toBe(true);
      expect(
        overlayCanvas.recorder.calls.some(
          (call) =>
            call.op === 'moveTo' && call.args[0] === 130.5,
        ),
      ).toBe(false);
      renderer.detach();
    }
  });
});

// ===========================================================================
// 4. ViewportLayoutController & CanvasScrollbarOverlay
// ===========================================================================

describe('Phase 2 Wave A — ViewportLayoutController & CanvasScrollbarOverlay', () => {
  function makeScrollController(options: {
    initialCamera?: Partial<FrameCamera>;
    contentSize?: { width: number; height: number };
    computedSize?: () => { width: number; height: number };
    overscrollPad?: number;
  } = {}) {
    const { renderer, commits } = createClockRenderer();
    const initialContent = options.contentSize ?? {
      width: 1000,
      height: 1000,
    };
    let computed = options.computedSize
      ? options.computedSize()
      : initialContent;
    let cameraChanges = 0;
    const controller = new ViewportLayoutController({
      renderer,
      initialCamera: options.initialCamera ?? {
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      },
      ...(options.overscrollPad !== undefined
        ? { overscrollPad: options.overscrollPad }
        : {}),
      requestFrame: (): number => 0,
      cancelFrame: (): void => {},
      onComputeFrame: (): ComputedFrame => ({
        packet: createPacket({ contentSize: computed }),
        overlay: createEmptyOverlay(),
        palette: darkPalette,
      }),
      onCameraChange: (): void => {
        cameraChanges += 1;
      },
    });
    return {
      controller,
      renderer,
      commits,
      getCameraChanges: () => cameraChanges,
      setComputedSize: (size: { width: number; height: number }) => {
        computed = size;
      },
    };
  }

  it('exposes getContentSize and getScrollBounds at zoom 1 & 2 with overscrollPad', () => {
    const h = makeScrollController({
      initialCamera: {
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      },
      overscrollPad: 40,
    });
    h.controller.setContentSize({ width: 800, height: 600 });
    expect(h.controller.getContentSize()).toEqual({ width: 800, height: 600 });
    expect(h.controller.getScrollBounds()).toEqual({
      scrollX: 0,
      scrollY: 0,
      maxScrollX: 440,
      maxScrollY: 340,
      viewWidth: 400,
      viewHeight: 300,
      worldViewWidth: 400,
      worldViewHeight: 300,
      contentWidth: 840,
      contentHeight: 640,
      viewportWidth: 400,
      viewportHeight: 300,
      zoom: 1,
    });

    h.controller.setZoom(2, 0, 0);
    expect(h.controller.getCamera().zoom).toBe(2);
    expect(h.controller.getContentSize()).toEqual({ width: 800, height: 600 });
    expect(h.controller.getScrollBounds()).toEqual({
      scrollX: 0,
      scrollY: 0,
      maxScrollX: 640,
      maxScrollY: 490,
      viewWidth: 200,
      viewHeight: 150,
      worldViewWidth: 200,
      worldViewHeight: 150,
      contentWidth: 840,
      contentHeight: 640,
      viewportWidth: 400,
      viewportHeight: 300,
      zoom: 2,
    });
  });

  it('fits large content by zooming out and caps small content at maxAutoZoom = 1', () => {
    // Large content zoom out.
    {
      const h = makeScrollController();
      h.controller.setContentSize({ width: 900, height: 800 });
      h.controller.fitContent(16);
      const expectedZoom = Math.min((400 - 32) / 900, (300 - 32) / 800);
      expect(expectedZoom).toBeLessThan(1);
      expect(expectedZoom).toBeGreaterThan(0.25);
      const camera = h.controller.getCamera();
      expect(camera.zoom).toBeCloseTo(expectedZoom, 10);
      expect(camera.x).toBe(0);
      expect(camera.y).toBe(0);
    }

    // Small rect fitRect caps at maxAutoZoom default 1 and centers within content.
    {
      const h = makeScrollController({
        initialCamera: {
          x: 0,
          y: 0,
          zoom: 0.5,
          viewportWidth: 400,
          viewportHeight: 300,
        },
      });
      h.controller.setContentSize({ width: 2000, height: 2000 });
      h.controller.fitRect({ x: 200, y: 150, width: 100, height: 80 }, 16);
      expect(h.controller.getCamera()).toEqual({
        x: 50,
        y: 40,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      });
    }

    // Small content fitContent caps at zoom 1.
    {
      const h = makeScrollController({
        initialCamera: {
          x: 0,
          y: 0,
          zoom: 0.5,
          viewportWidth: 400,
          viewportHeight: 300,
        },
      });
      h.controller.setContentSize({ width: 200, height: 100 });
      h.controller.fitContent(16);
      expect(h.controller.getCamera()).toEqual({
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      });
    }
  });

  it('subscribeMetrics fires on scroll/zoom and contentSize changes from setContentSize/flushNow, stops after dispose', () => {
    const h = makeScrollController();
    const events: ScrollBounds[] = [];
    const unsubscribe = h.controller.subscribeMetrics((bounds) => {
      events.push(bounds);
    });
    let secondCalls = 0;
    const unsubscribeSecond = h.controller.subscribeMetrics(() => {
      secondCalls += 1;
    });

    // flushNow initial contentSize 1000x1000 (clampCamera false) -> metrics.
    h.setComputedSize({ width: 800, height: 600 });
    h.controller.flushNow();
    expect(events).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      contentWidth: 800,
      contentHeight: 600,
      maxScrollX: 400,
      maxScrollY: 300,
      viewWidth: 400,
      viewHeight: 300,
      zoom: 1,
    });
    expect(secondCalls).toBe(1);

    // Scroll.
    events.length = 0;
    h.controller.scrollTo(50, 60);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ scrollX: 50, scrollY: 60 });
    expect(secondCalls).toBe(2);

    // Zoom.
    events.length = 0;
    h.controller.setZoom(2, 0, 0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      scrollX: 50,
      scrollY: 60,
      zoom: 2,
      viewWidth: 200,
      viewHeight: 150,
    });
    expect(secondCalls).toBe(3);

    // Reset camera (also notifies).
    events.length = 0;
    h.controller.scrollTo(0, 0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ scrollX: 0, scrollY: 0 });

    // setContentSize changes contentSize while clampCamera returns false.
    events.length = 0;
    h.controller.setContentSize({ width: 1000, height: 700 });
    expect(events).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      contentWidth: 1000,
      contentHeight: 700,
      maxScrollX: 800,
      maxScrollY: 550,
      zoom: 2,
    });

    // flushNow changes contentSize when clampCamera returns false.
    events.length = 0;
    h.setComputedSize({ width: 1200, height: 900 });
    h.controller.flushNow();
    expect(events).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      contentWidth: 1200,
      contentHeight: 900,
      maxScrollX: 1000,
      maxScrollY: 750,
      zoom: 2,
    });

    // Same contentSize + camera not clamped -> no metrics notification.
    events.length = 0;
    h.controller.setContentSize({ width: 1200, height: 900 });
    expect(events).toHaveLength(0);

    // Disposer stops one callback.
    events.length = 0;
    unsubscribeSecond();
    const secondBefore = secondCalls;
    h.controller.scrollTo(10, 10);
    expect(events).toHaveLength(1);
    expect(secondCalls).toBe(secondBefore);

    // controller.dispose() clears subscribers; further mutations do not fire.
    events.length = 0;
    h.controller.dispose();
    const countAfterDispose = events.length;
    h.controller.scrollTo(100, 100);
    h.controller.setContentSize({ width: 2000, height: 2000 });
    h.controller.flushNow();
    expect(events.length).toBe(countAfterDispose);
    unsubscribe();
  });

  it('computes scrollbar thumb metrics and thumb drag scroll deltas with clamping', () => {
    const hiddenZero = computeScrollbarMetrics(0, 0, 100, 1000, 100);
    expect(hiddenZero).toEqual({
      visible: false,
      trackLen: 100,
      thumbLen: 0,
      thumbPos: 0,
    });
    const hiddenHalf = computeScrollbarMetrics(0, 0.5, 100, 1000, 100);
    expect(hiddenHalf.visible).toBe(false);
    expect(computeScrollbarMetrics(0, 0.6, 100, 1000, 0).visible).toBe(false);
    expect(computeScrollbarMetrics(0, 0.6, 100, 0, 100).visible).toBe(false);

    const minThumb = computeScrollbarMetrics(0, 1000, 100, 100000, 100);
    expect(minThumb).toEqual({
      visible: true,
      trackLen: 100,
      thumbLen: 24,
      thumbPos: 0,
    });
    expect(
      computeScrollbarMetrics(0, 1000, 100, 100000, 100, 40).thumbLen,
    ).toBe(40);
    const customMin = computeScrollbarMetrics(
      0,
      1000,
      100,
      100000,
      100,
      40,
    );
    expect(customMin.thumbLen).toBe(40);

    const mid = computeScrollbarMetrics(500, 1000, 500, 1000, 100);
    expect(mid).toEqual({
      visible: true,
      trackLen: 100,
      thumbLen: 50,
      thumbPos: 25,
    });
    expect(computeScrollbarMetrics(9999, 1000, 500, 1000, 100).thumbPos).toBe(
      50,
    );
    expect(computeScrollbarMetrics(-50, 1000, 500, 1000, 100).thumbPos).toBe(
      0,
    );
    // Thumb is capped at track length.
    expect(computeScrollbarMetrics(500, 1000, 1000, 1000, 100).thumbLen).toBe(
      100,
    );

    expect(computeScrollFromThumbDelta(100, 50, 1000, 100)).toBe(600);
    expect(computeScrollFromThumbDelta(100, 1000, 1000, 100)).toBe(1000);
    expect(computeScrollFromThumbDelta(100, -1000, 1000, 100)).toBe(0);
    expect(computeScrollFromThumbDelta(100, 50, 1000, 0)).toBe(0);
    expect(computeScrollFromThumbDelta(100, 50, 0, 100)).toBe(0);
  });

  it('attachCanvasScrollbars handles hidden/visible axes, corner gap, thumb drag, track paging and dispose', () => {
    const doc = new FakeDocument();
    const host = doc.createElement('div');
    host.rect = { x: 0, y: 0, width: 400, height: 300 };
    host.clientWidth = 400;
    host.clientHeight = 300;
    const { renderer } = createClockRenderer();
    let computedSize = { width: 400, height: 300 };
    const controller = new ViewportLayoutController({
      renderer,
      initialCamera: {
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      },
      requestFrame: (): number => 0,
      cancelFrame: (): void => {},
      onComputeFrame: (): ComputedFrame => ({
        packet: createPacket({ contentSize: computedSize }),
        overlay: createEmptyOverlay(),
        palette: darkPalette,
      }),
    });
    controller.setContentSize(computedSize);
    const overlay = attachCanvasScrollbars(asElement(host), controller);
    const vTrack = overlay.verticalTrack as unknown as FakeElement;
    const vThumb = overlay.verticalThumb as unknown as FakeElement;
    const hTrack = overlay.horizontalTrack as unknown as FakeElement;
    const hThumb = overlay.horizontalThumb as unknown as FakeElement;

    expect(host.children).toHaveLength(2);
    // No overflow -> both axes hidden.
    expect(vTrack.style.display).toBe('none');
    expect(hTrack.style.display).toBe('none');
    expect(overlay.lastVerticalMetrics.visible).toBe(false);
    expect(overlay.lastHorizontalMetrics.visible).toBe(false);

    // Flat styling: default 10px track, 5px thumb with 2px centered offset, zero box shadow.
    for (const el of [vTrack, hTrack, vThumb, hThumb]) {
      expect(el.style.boxShadow).toBe('none');
      expect(el.style.touchAction).toBe('none');
      expect(el.style.userSelect).toBe('none');
      expect(el.style.borderRadius).toBeUndefined();
      expect(el.getAttribute('data-tt-scrollbar')).toBe('true');
    }
    expect(vTrack.style.width).toBe('10px');
    expect(hTrack.style.height).toBe('10px');
    expect(vThumb.style.width).toBe('5px');
    expect(hThumb.style.height).toBe('5px');
    expect(vThumb.style.left).toBe('2px');
    expect(hThumb.style.top).toBe('2px');
    expect(vThumb.style.willChange).toBeUndefined();
    expect(hThumb.style.willChange).toBeUndefined();
    expect(vTrack.style.background).toBe('transparent');
    expect(vThumb.style.background).toBe('var(--tt-border-strong)');

    // Horizontal overflow only -> h visible, v hidden, no corner gap.
    computedSize = { width: 800, height: 300 };
    controller.setContentSize(computedSize);
    expect(overlay.lastVerticalMetrics.visible).toBe(false);
    expect(overlay.lastHorizontalMetrics.visible).toBe(true);
    expect(vTrack.style.display).toBe('none');
    expect(hTrack.style.display).toBe('block');
    expect(hTrack.style.right).toBe('0');
    expect(hThumb.style.width).toBe('200px');
    expect(hThumb.style.transform).toBe('translate3d(0px, 0, 0)');
    expect(vThumb.style.height).toBe('0px');
    expect(vThumb.style.transform).toBe('translate3d(0, 0px, 0)');

    // Both overflow -> corner gap on both tracks.
    computedSize = { width: 800, height: 600 };
    controller.setContentSize(computedSize);
    expect(overlay.lastVerticalMetrics.visible).toBe(true);
    expect(overlay.lastHorizontalMetrics.visible).toBe(true);
    expect(vTrack.style.display).toBe('block');
    expect(hTrack.style.display).toBe('block');
    expect(vTrack.style.bottom).toBe('10px');
    expect(hTrack.style.right).toBe('10px');
    // trackLen = height - 10 = 290 -> thumbLen 145; width - 10 = 390 -> 195.
    expect(vThumb.style.height).toBe('145px');
    expect(hThumb.style.width).toBe('195px');

    // Thumb drag: stopPropagation + setPointerCapture + clock.scrollTo.
    const dragDown = makePointerEvent(0, 50, { pointerId: 7 });
    vThumb.dispatch('pointerdown', dragDown);
    expect(dragDown.stopPropagation).toHaveBeenCalled();
    expect(dragDown.preventDefault).toHaveBeenCalled();
    expect(vThumb.hasPointerCapture(7)).toBe(true);
    expect(vThumb.style.background).toBe('var(--tt-selection)');

    const dragMove = makePointerEvent(0, 50 + 73, { pointerId: 7 });
    vThumb.dispatch('pointermove', dragMove);
    expect(dragMove.stopPropagation).toHaveBeenCalled();
    // travel = 290 - 145 = 145.
    expect(controller.getCamera().y).toBeCloseTo((73 / 145) * 300, 10);
    expect(vThumb.style.transform).toBe('translate3d(0, 73px, 0)');

    const dragUp = makePointerEvent(0, 50 + 73, { pointerId: 7 });
    vThumb.dispatch('pointerup', dragUp);
    expect(dragUp.stopPropagation).toHaveBeenCalled();
    expect(vThumb.hasPointerCapture(7)).toBe(false);
    expect(vThumb.style.background).toBe('var(--tt-border-strong)');

    // Horizontal thumb drag updates clock scrollX.
    controller.scrollTo(0, 0);
    const hDown = makePointerEvent(50, 0, { pointerId: 9 });
    hThumb.dispatch('pointerdown', hDown);
    expect(hDown.stopPropagation).toHaveBeenCalled();
    expect(hThumb.hasPointerCapture(9)).toBe(true);
    const hMove = makePointerEvent(50 + 98, 0, { pointerId: 9 });
    hThumb.dispatch('pointermove', hMove);
    expect(hMove.stopPropagation).toHaveBeenCalled();
    // travel = 390 - 195 = 195.
    expect(controller.getCamera().x).toBeCloseTo((98 / 195) * 400, 10);
    const hUp = makePointerEvent(50 + 98, 0, { pointerId: 9 });
    hThumb.dispatch('pointerup', hUp);
    expect(hUp.stopPropagation).toHaveBeenCalled();
    expect(hThumb.hasPointerCapture(9)).toBe(false);

    // Track click below thumb pages by +0.85 * viewHeight; above pages back.
    controller.scrollTo(0, 0);
    vTrack.rect = { x: 390, y: 0, width: 10, height: 290 };
    const pageDown = makePointerEvent(0, 250, { target: vTrack });
    vTrack.dispatch('pointerdown', pageDown);
    expect(pageDown.stopPropagation).toHaveBeenCalled();
    expect(pageDown.preventDefault).toHaveBeenCalled();
    expect(controller.getCamera().y).toBeCloseTo(0.85 * 300, 10);
    expect(controller.getCamera().y).toBe(255);

    const pageUp = makePointerEvent(0, 10, { target: vTrack });
    vTrack.dispatch('pointerdown', pageUp);
    expect(controller.getCamera().y).toBe(0);

    // Horizontal track click pages by +0.85 * viewWidth / back.
    controller.scrollTo(0, 0);
    hTrack.rect = { x: 0, y: 290, width: 390, height: 10 };
    const hPageDown = makePointerEvent(300, 0, { target: hTrack });
    hTrack.dispatch('pointerdown', hPageDown);
    expect(hPageDown.stopPropagation).toHaveBeenCalled();
    expect(controller.getCamera().x).toBe(340);
    const hPageUp = makePointerEvent(5, 0, { target: hTrack });
    hTrack.dispatch('pointerdown', hPageUp);
    expect(controller.getCamera().x).toBe(0);

    const lastMetricsBeforeDispose = overlay.lastVerticalMetrics;
    overlay.dispose();
    overlay.dispose();
    expect(host.children).toHaveLength(0);
    expect(vTrack.parentNode).toBeNull();
    expect(hTrack.parentNode).toBeNull();
    for (const target of [vTrack, hTrack, vThumb, hThumb]) {
      for (const type of [
        'pointerdown',
        'pointermove',
        'pointerup',
        'pointercancel',
        'lostpointercapture',
      ]) {
        expect(target.listenerCount(type)).toBe(0);
      }
    }
    controller.scrollTo(100, 100);
    expect(overlay.lastVerticalMetrics).toBe(lastMetricsBeforeDispose);
  });
});

// ===========================================================================
// 5. TextMeasurer ASCII monospace fast path, cache & binary-search wrap
// ===========================================================================

describe('Phase 2 Wave A — TextMeasurer fast path, cache & binary-search wrap', () => {
  it('default cache holds more than 4096 unique entries (5000 -> cacheSize 5000)', () => {
    const measurer = new TextMeasurer();
    for (let i = 0; i < 5000; i += 1) {
      measurer.measure(`unique-${i}`);
    }
    expect(measurer.cacheSize).toBe(5000);
    expect(measurer.cacheSize).toBeGreaterThan(4096);
    const before = measurer.measure('unique-1234');
    expect(before.lineCount).toBe(1);
    expect(measurer.cacheSize).toBe(5000);
  });

  it('uses 6 measureFn calls for 200 ASCII strings (4 warmup + 2 probes), ceil(len*advance), and invalidates on clearCache/setMeasureFn', () => {
    let calls = 0;
    const advance = 7.2;
    const measureFn = (text: string): number => {
      calls += 1;
      return text.length * advance;
    };
    const measurer = new TextMeasurer({ measureFn });
    const strings = Array.from(
      { length: 200 },
      (_, i) => `str_${String(i).padStart(3, '0')}_${'x'.repeat(i % 7)}`,
    );
    const widths = strings.map((text) => measurer.measure(text).width);

    expect(calls).toBe(6);
    expect(measurer.cacheSize).toBe(200);
    for (let i = 4; i < strings.length; i += 1) {
      const text = must(strings[i], `string ${i}`);
      expect(widths[i]).toBe(Math.ceil(text.length * advance));
    }
    // A post-warmup fractional length actually rounds up.
    const probeTail = must(strings[4], 'string 4');
    expect(widths[4]).toBe(Math.ceil(probeTail.length * advance));
    expect(widths[4]).toBeGreaterThan(probeTail.length * advance);

    // Cached hits do not call measureFn; measureLineWidth fast path also uses ceil.
    expect(measurer.measure(probeTail).width).toBe(widths[4]);
    expect(measurer.measureLineWidth('hello', true)).toBe(
      Math.ceil(5 * advance),
    );
    expect(calls).toBe(6);

    // clearCache invalidates cache and resets probe state.
    measurer.clearCache();
    expect(measurer.cacheSize).toBe(0);
    const callsBeforeClear = calls;
    const afterClear = ['aaaaa', 'bbbbb', 'ccccc', 'ddddd', 'abcd'];
    const afterClearWidths = afterClear.map(
      (text) => measurer.measure(text).width,
    );
    expect(calls - callsBeforeClear).toBe(6);
    expect(measurer.cacheSize).toBe(5);
    expect(afterClearWidths[4]).toBe(Math.ceil(4 * advance));

    // setMeasureFn clears cache and resets probe state with new fn.
    let newCalls = 0;
    measurer.setMeasureFn((text) => {
      newCalls += 1;
      return text.length * 10;
    });
    expect(measurer.cacheSize).toBe(0);
    const afterSet = ['a', 'bb', 'ccc', 'dddd', 'abcde'];
    const afterSetWidths = afterSet.map(
      (text) => measurer.measure(text).width,
    );
    expect(newCalls).toBe(6);
    expect(measurer.cacheSize).toBe(5);
    expect(afterSetWidths[4]).toBe(Math.ceil(5 * 10));
  });

  it('falls back to measureFn for CJK, emoji, multiline newlines, and proportional fonts', () => {
    let calls = 0;
    const advance = 7.2;
    const monoFn = (text: string): number => {
      calls += 1;
      return text.length * advance;
    };
    const measurer = new TextMeasurer({ measureFn: monoFn });
    for (let i = 0; i < 5; i += 1) {
      measurer.measure(`warm-${i}`);
    }
    expect(calls).toBe(6);

    const cjk = measurer.measure('你好');
    expect(calls).toBe(7);
    expect(cjk.width).toBeCloseTo(2 * advance, 10);
    expect(cjk.lineCount).toBe(1);

    const emoji = measurer.measure('🚀');
    expect(calls).toBe(8);
    expect(emoji.width).toBeCloseTo(2 * advance, 10);
    expect(emoji.lineCount).toBe(1);

    // Multiline line width falls back because newline is not printable ASCII.
    const newlineWidth = measurer.measureLineWidth('ab\ncd', true);
    expect(calls).toBe(9);
    expect(newlineWidth).toBeCloseTo(5 * advance, 10);

    // Fresh (unprobed) multiline measure falls back per line (2 calls).
    measurer.clearCache();
    const callsBeforeMultiline = calls;
    const multiline = measurer.measure('ab\ncd');
    expect(calls - callsBeforeMultiline).toBe(2);
    expect(multiline.lineCount).toBe(2);
    expect(multiline.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(multiline.width).toBeCloseTo(2 * advance, 10);
    expect(multiline.lastLineWidth).toBeCloseTo(2 * advance, 10);

    // Proportional measureFn (wM != wI) is never placed on the ASCII fast path.
    let propCalls = 0;
    const propFn = (text: string): number => {
      propCalls += 1;
      let mCount = 0;
      for (const ch of text) {
        if (ch === 'M') mCount += 1;
      }
      return text.length * 7 + mCount * 2;
    };
    const propMeasurer = new TextMeasurer({ measureFn: propFn });
    for (let i = 0; i < 5; i += 1) {
      propMeasurer.measure(`pp${'x'.repeat(i)}`);
    }
    // 4 warmup + 2 probes + 1 line call for the 5th string.
    expect(propCalls).toBe(7);
    const withM = propMeasurer.measure('Mabc');
    expect(propCalls).toBe(8);
    expect(withM.width).toBe(3 * 7 + 1 * 2 + 7); // length 4 -> 28 + 2
    expect(withM.width).toBe(30);
    const plain = propMeasurer.measure('zz');
    expect(propCalls).toBe(9);
    expect(plain.width).toBe(14);
  });

  it('binary-searches custom wrapping with <100 measureFn calls, preserves surrogate pairs, and always progresses', () => {
    // 500-char ASCII wrapped at 100 chars/line -> 5 lines, <100 calls.
    {
      let calls = 0;
      const unit = 7.2;
      const measureFn = (text: string): number => {
        calls += 1;
        return text.length * unit;
      };
      const measurer = new TextMeasurer({ measureFn });
      const wrapLimit = 100 * unit;
      const text = 'a'.repeat(500);
      const result = measurer.measure(text, true, wrapLimit);
      expect(result.lineCount).toBe(5);
      expect(result.height).toBe(5 * DEFAULT_LINE_HEIGHT);
      expect(result.width).toBeCloseTo(wrapLimit, 6);
      expect(result.lastLineWidth).toBeCloseTo(wrapLimit, 6);
      expect(calls).toBeGreaterThan(0);
      expect(calls).toBeLessThan(100);
    }

    // Surrogate pairs are never split.
    {
      const measuredArgs: string[] = [];
      const measureFn = (text: string): number => {
        measuredArgs.push(text);
        return Array.from(text).length * 10;
      };
      const measurer = new TextMeasurer({ measureFn });
      const result = measurer.measure('🚀🚀🚀', true, 25);
      expect(result.lineCount).toBe(2);
      expect(result.height).toBe(2 * DEFAULT_LINE_HEIGHT);
      expect(result.width).toBe(20);
      expect(result.lastLineWidth).toBe(10);
      expect(measuredArgs.length).toBeGreaterThan(0);
      for (const arg of measuredArgs) {
        expect(arg).toMatch(/^(?:🚀)+$/u);
      }
    }

    // wrapLimit smaller than a single glyph still makes forward progress.
    {
      const measureFn = (text: string): number =>
        Array.from(text).length * 10;
      const measurer = new TextMeasurer({ measureFn });
      const result = measurer.measure('🚀a', true, 5);
      expect(result.lineCount).toBe(2);
      expect(result.height).toBe(2 * DEFAULT_LINE_HEIGHT);
      expect(result.width).toBe(10);
      expect(result.lastLineWidth).toBe(10);
      const ascii = measurer.measure('abc', true, 1);
      expect(ascii.lineCount).toBe(3);
      expect(ascii.height).toBe(3 * DEFAULT_LINE_HEIGHT);
      expect(ascii.width).toBe(10);
      expect(ascii.lastLineWidth).toBe(10);
    }
  });

  it('returns decor insets for collapsible nodes with DECOR_FOLD_GUTTER = 14 and no fold-chevron double count', () => {
    const measurer = new TextMeasurer();
    expect(DECOR_FOLD_GUTTER).toBe(14);
    expect(getDecorInsets('none')).toEqual({
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('none', false, true)).toEqual({
      left: 14,
      right: 0,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('none', true, true)).toEqual({
      left: 14,
      right: 14,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('fold-chevron', false, false)).toEqual({
      left: 14,
      right: 0,
      top: 0,
      bottom: 0,
    });
    // Never double-count fold gutter for fold-chevron.
    expect(getDecorInsets('fold-chevron', false, true)).toEqual({
      left: 14,
      right: 0,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('fold-chevron', true, true)).toEqual({
      left: 14,
      right: 14,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('hint-bar', false, true).left).toBe(8 + 14);
    expect(getDecorInsets('sbracket', false, true)).toEqual({
      left: 10 + 14,
      right: 10,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('sbracket', true, true).right).toBe(10 + 14);
    expect(getDecorInsets('quotes', false, true)).toEqual({
      left: 13 + 14,
      right: 13,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('quotes')).toEqual({
      left: 13,
      right: 13,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('arrow', false, true)).toEqual({
      left: 14,
      right: 14,
      top: 0,
      bottom: 0,
    });
    const tagLeft =
      Math.ceil(measurer.measureLineWidth('abc', true)) + CELL_PAD_X * 2 + 4;
    expect(getDecorInsets('tag-pill', false, 'abc', measurer, true)).toEqual({
      left: tagLeft + 14,
      right: 0,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('tag-pill', true, 'abc', measurer, false)).toEqual({
      left: tagLeft,
      right: 14,
      top: 0,
      bottom: 0,
    });
  });
});

// ===========================================================================
// 6. FloatingInlineEditor upgraded features
// ===========================================================================

function makeEditRequest(
  overrides: Partial<InlineEditRequest> & { readonly nodeId: NodeId },
): InlineEditRequest {
  const onCommit = overrides.onCommit ?? vi.fn();
  return {
    nodeId: overrides.nodeId,
    rect: overrides.rect ?? { x: 10, y: 10, width: 100, height: 20 },
    initialText: overrides.initialText ?? 'initial',
    multiline: overrides.multiline ?? false,
    mono: overrides.mono ?? true,
    hue: overrides.hue ?? 'neutral',
    ...(overrides.align !== undefined ? { align: overrides.align } : {}),
    ...(overrides.validate !== undefined
      ? { validate: overrides.validate }
      : {}),
    onCommit,
    ...(overrides.onCancel !== undefined
      ? { onCancel: overrides.onCancel }
      : {}),
    ...(overrides.onHeightChange !== undefined
      ? { onHeightChange: overrides.onHeightChange }
      : {}),
    ...(overrides.numericStep !== undefined
      ? { numericStep: overrides.numericStep }
      : {}),
    ...(overrides.completions !== undefined
      ? { completions: overrides.completions }
      : {}),
    ...(overrides.onAcceptCompletion !== undefined
      ? { onAcceptCompletion: overrides.onAcceptCompletion }
      : {}),
    ...(overrides.onTabCommit !== undefined
      ? { onTabCommit: overrides.onTabCommit }
      : {}),
    ...(overrides.portalRoot !== undefined
      ? { portalRoot: overrides.portalRoot }
      : {}),
  };
}

function createEditorHarness(hostRect: Rect = { x: 0, y: 0, width: 600, height: 400 }) {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  host.rect = hostRect;
  host.clientWidth = hostRect.width;
  host.clientHeight = hostRect.height;
  const focusStack = new FocusStack();
  const canvasFrame = { id: 'canvas', layer: FocusLayer.CanvasNav };
  focusStack.push(canvasFrame);
  const editor = new FloatingInlineEditor({
    host: asElement(host),
    focusStack,
  });
  const input = editor.element as unknown as FakeElement;
  return { doc, host, focusStack, canvasFrame, editor, input };
}

function collectStyleStrings(
  root: FakeElement,
  out: string[] = [],
): string[] {
  for (const value of Object.values(root.style)) {
    out.push(String(value));
  }
  for (const child of root.children) {
    collectStyleStrings(child, out);
  }
  return out;
}

describe('Phase 2 Wave A — FloatingInlineEditor upgraded features', () => {
  const docFixture = new TestDoc();
  const nodeA = docFixture.allocLeaf('a');
  const nodeB = docFixture.allocLeaf('b');
  docFixture.setRootChildren([nodeA, nodeB]);
  const _fixtureReader = docFixture.build();
  void _fixtureReader;

  it('emits zero banned hex colors in inline styles when opened without a palette', () => {
    const { host, editor, input } = createEditorHarness();
    const items: readonly InlineCompletionItem[] = [
      { label: 'alpha', insertText: 'A', detail: 'first', badge: 'key' },
      { label: 'beta', insertText: 'B', detail: 'second', badge: 'value' },
    ];
    editor.open(
      makeEditRequest({
        nodeId: nodeA,
        rect: { x: 10, y: 10, width: 120, height: 22 },
        initialText: '',
        validate: (value) => (value.trim() === '' ? 'Required' : null),
        completions: () => items,
        numericStep: { step: 1 },
      }),
    );
    expect(editor.isOpen).toBe(true);
    expect(editor.validationError).toBe('Required');
    expect(editor.isCompletionOpen).toBe(true);
    expect(editor.scrubElement).not.toBeNull();
    expect(input.focused).toBe(true);

    const wrapper = must(host.children[0], 'wrapper');
    const styles = collectStyleStrings(host);
    expect(styles.length).toBeGreaterThan(20);
    const banned = ['#3b82f6', '#16171a', '#dc2626', '#b91c1c'];
    for (const styleValue of styles) {
      const lower = styleValue.toLowerCase();
      for (const hex of banned) {
        expect(lower).not.toContain(hex);
      }
    }
    // No palette paths use CSS vars / OKLCH, not old banned hex literals.
    expect(editor.errorElement.style.color).toBe('#ffffff');
    expect(editor.errorElement.style.border.toLowerCase()).not.toContain(
      '#dc2626',
    );
    expect(wrapper.style.boxShadow).toBe('none');
    expect(editor.completionElement?.style.boxShadow).toBe('none');
    editor.cancel();
  });

  it('mounts error/popup in portalRoot with fixed positioning, flips above bottom edge, and returns error to wrapper', () => {
    const { doc, host, editor } = createEditorHarness({
      x: 0,
      y: 0,
      width: 600,
      height: 300,
    });
    const portalRoot = doc.createElement('div');
    portalRoot.rect = { x: 0, y: 0, width: 400, height: 300 };
    const items: readonly InlineCompletionItem[] = [
      { label: 'bad-one', insertText: '1' },
      { label: 'bad-two', insertText: '2' },
    ];
    const onCancel = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: nodeA,
        rect: { x: 370, y: 290, width: 120, height: 20 },
        initialText: 'bad',
        validate: (value) => (value.includes('bad') ? 'Bad value' : null),
        completions: () => items,
        onCancel,
        portalRoot: asElement(portalRoot),
      }),
    );
    const wrapper = must(host.children[0], 'wrapper');
    expect(wrapper.style.width).toBe('128px');
    // rawTop = 290 - 1 = 289, clamped to viewportH(300) - 4 - wrapperH(22) = 274.
    expect(wrapper.style.top).toBe('274px');
    const error = editor.errorElement as unknown as FakeElement;
    const popupEl = must(
      editor.completionElement as unknown as FakeElement | null,
      'popup element',
    );

    expect(wrapper.children).toHaveLength(1);
    expect(error.parentNode).toBe(portalRoot);
    expect(popupEl.parentNode).toBe(portalRoot);
    expect(error.style.position).toBe('fixed');
    expect(popupEl.style.position).toBe('fixed');
    expect(error.style.display).toBe('block');
    expect(error.textContent).toBe('Bad value');
    // Anchor: 370..490; wrapper width 128; viewport width 400 -> clamped left 272.
    expect(error.style.left).toBe('272px');
    expect(error.style.minWidth).toBe('128px');
    // Anchor wrapperH 22 flips error above; viewport height 300 -> top 274.
    expect(error.style.top).toBe('256px');
    expect(error.style.borderRadius).toBe(
      'var(--tt-radius, 0px) var(--tt-radius, 0px) 0 0',
    );
    // Popup (2 rows, estimated 42px) flips above error: 256 - 42 = 214.
    expect(popupEl.style.left).toBe('272px');
    expect(popupEl.style.top).toBe('214px');
    expect(popupEl.style.minWidth).toBe('128px');
    expect(popupEl.style.display).toBe('block');

    editor.cancel();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(editor.isOpen).toBe(false);
    // Error returns to wrapper in non-portal layout.
    expect(error.parentNode).toBe(wrapper);
    expect(wrapper.children).toHaveLength(2);
    expect(wrapper.children.includes(error)).toBe(true);
    expect(error.style.position).toBe('absolute');
    expect(error.style.left).toBe('0');
    expect(error.style.top).toBe('100%');
    expect(error.style.minWidth).toBe('100%');
    expect(error.style.borderRadius).toBe(
      '0 0 var(--tt-radius, 0px) var(--tt-radius, 0px)',
    );
    // Popup is disposed and detached from portal.
    expect(popupEl.parentNode).toBeNull();
    expect(editor.completionElement).toBeNull();

    // Close via commit also restores error to wrapper.
    const onCommit = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: nodeB,
        rect: { x: 20, y: 20, width: 100, height: 20 },
        initialText: 'ok',
        onCommit,
        portalRoot: asElement(portalRoot),
      }),
    );
    expect(error.parentNode).toBe(portalRoot);
    expect(editor.commit()).toBe(true);
    expect(onCommit).toHaveBeenCalledWith('ok');
    expect(error.parentNode).toBe(wrapper);
    expect(wrapper.children).toHaveLength(2);
  });

  it('numericStep ArrowUp/Down supports plain, Shift x10, Alt x0.1, integer, min/max, and exact BigInt', () => {
    const { editor, input } = createEditorHarness();
    const openNumeric = (
      initialText: string,
      numericStep: InlineEditRequest['numericStep'],
    ) => {
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText,
          numericStep,
        }),
      );
    };

    openNumeric('5', { step: 1 });
    input.dispatch('keydown', makeKeyEvent('ArrowUp'));
    expect(editor.value).toBe('6');
    const down = makeKeyEvent('ArrowDown');
    input.dispatch('keydown', down);
    expect(editor.value).toBe('5');
    expect(down.preventDefault).toHaveBeenCalled();
    expect(down.stopPropagation).toHaveBeenCalled();
    input.dispatch('keydown', makeKeyEvent('ArrowUp', { shiftKey: true }));
    expect(editor.value).toBe('15');
    editor.setValue('5');
    input.dispatch('keydown', makeKeyEvent('ArrowUp', { altKey: true }));
    expect(editor.value).toBe('5.1');

    // Float drift suppression: 0.1 + 0.2 -> 0.3.
    openNumeric('0.1', { step: 0.2 });
    input.dispatch('keydown', makeKeyEvent('ArrowUp'));
    expect(editor.value).toBe('0.3');

    // integer: true forces integer steps and decimal-free output.
    openNumeric('2', { step: 1, integer: true });
    input.dispatch('keydown', makeKeyEvent('ArrowUp', { altKey: true }));
    expect(editor.value).toBe('3');
    input.dispatch('keydown', makeKeyEvent('ArrowDown'));
    expect(editor.value).toBe('2');

    // min/max clamp.
    openNumeric('3', { step: 1, min: 0, max: 3 });
    input.dispatch('keydown', makeKeyEvent('ArrowUp'));
    expect(editor.value).toBe('3');
    input.dispatch('keydown', makeKeyEvent('ArrowDown'));
    expect(editor.value).toBe('2');
    editor.setValue('0');
    input.dispatch('keydown', makeKeyEvent('ArrowDown'));
    expect(editor.value).toBe('0');
    // Direct helper clamp checks too.
    expect(stepNumericText('0', { step: 1, min: 0 }, -1)).toBe('0');
    expect(stepNumericText('1', { step: 1, max: 1 }, 1)).toBe('1');

    // BigInt exact stepping beyond Number.MAX_SAFE_INTEGER.
    openNumeric('9007199254740993', { step: 1, bigint: true });
    input.dispatch('keydown', makeKeyEvent('ArrowUp'));
    expect(editor.value).toBe('9007199254740994');
    input.dispatch('keydown', makeKeyEvent('ArrowDown'));
    expect(editor.value).toBe('9007199254740993');
    editor.setValue('9007199254740993n');
    input.dispatch('keydown', makeKeyEvent('ArrowUp'));
    expect(editor.value).toBe('9007199254740994n');
    editor.setValue('9007199254740993');
    input.dispatch('keydown', makeKeyEvent('ArrowUp', { shiftKey: true }));
    expect(editor.value).toBe('9007199254741003');
    editor.setValue('9007199254740993n');
    input.dispatch('keydown', makeKeyEvent('ArrowUp', { shiftKey: true }));
    expect(editor.value).toBe('9007199254741003n');

    // Direct helper edge cases.
    expect(stepNumericText('0.1', { step: 0.2 }, 1)).toBe('0.3');
    expect(stepNumericText('0.1', { step: 0.1 }, 2)).toBe('0.3');
    expect(stepNumericText('2', { step: 0.5, integer: true }, 1)).toBe('3');
    expect(stepNumericText('2', { step: 1, integer: true }, 1, { alt: true })).toBe(
      '3',
    );
    expect(stepNumericText('2.7', { step: 1, integer: true }, 1)).toBe('4');
    expect(stepNumericText('', { step: 1 }, 1)).toBeNull();
    expect(stepNumericText('abc', { step: 1 }, 1)).toBeNull();
    editor.cancel();
  });

  it('scrub gutter updates numeric value on pointer drag and detaches cleanly for later non-numeric sessions', () => {
    const { host, editor } = createEditorHarness();
    const onCancel = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: nodeA,
        initialText: '10',
        numericStep: { step: 1 },
        onCancel,
      }),
    );
    const wrapper = must(host.children[0], 'wrapper');
    const gutter = must(
      editor.scrubElement as unknown as FakeElement | null,
      'scrub gutter',
    );
    expect(gutter.style.width).toBe('10px');
    expect(gutter.style.cursor).toBe('ew-resize');
    expect(gutter.style.boxShadow).toBe('none');
    expect(gutter.style.left).toBe('0');
    expect(gutter.style.top).toBe('0');
    expect(gutter.style.height).toBe('100%');
    expect(gutter.style.zIndex).toBe('2');
    expect(wrapper.children).toHaveLength(3);
    expect(wrapper.children.includes(gutter)).toBe(true);
    expect(wrapper.style.padding).toBe('0px 3px 0px 12px');
    expect(editor.element.style.padding).toBe('0');

    const down = makePointerEvent(100, 10, { pointerId: 7 });
    gutter.dispatch('pointerdown', down);
    expect(down.preventDefault).toHaveBeenCalled();
    expect(down.stopPropagation).toHaveBeenCalled();
    expect(gutter.hasPointerCapture(7)).toBe(true);

    const move1 = makePointerEvent(108, 10, { pointerId: 7 });
    gutter.dispatch('pointermove', move1);
    expect(move1.preventDefault).toHaveBeenCalled();
    expect(move1.stopPropagation).toHaveBeenCalled();
    expect(editor.value).toBe('12');

    // Drags are relative to press-start base text (10), not previous preview.
    const move2 = makePointerEvent(92, 10, { pointerId: 7 });
    gutter.dispatch('pointermove', move2);
    expect(editor.value).toBe('8');

    const up = makePointerEvent(92, 10, { pointerId: 7 });
    gutter.dispatch('pointerup', up);
    expect(gutter.hasPointerCapture(7)).toBe(false);

    editor.cancel();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(editor.isOpen).toBe(false);
    expect(editor.scrubElement).toBeNull();
    expect(gutter.parentNode).toBeNull();
    expect(wrapper.children).toHaveLength(2);
    expect(editor.element.style.padding).toBe('0');
    for (const type of [
      'pointerdown',
      'pointermove',
      'pointerup',
      'pointercancel',
      'lostpointercapture',
    ]) {
      expect(gutter.listenerCount(type)).toBe(0);
    }

    // Subsequent non-numeric session has exactly [input, error].
    editor.open(
      makeEditRequest({
        nodeId: nodeB,
        initialText: 'plain',
      }),
    );
    expect(editor.scrubElement).toBeNull();
    const wrapper2 = must(host.children[0], 'wrapper');
    expect(wrapper2.children).toHaveLength(2);
    expect(wrapper2.children.includes(gutter)).toBe(false);
    expect(wrapper2.style.padding).toBe('0px 3px 0px 3px');
    expect(editor.element.style.padding).toBe('0');
    editor.cancel();
  });

  it('completions filter fuzzily, wrap arrows, accept via Enter/Tab or callback, subscribe pointerdown without blur commit, and have zero box-shadow', () => {
    const items: readonly InlineCompletionItem[] = [
      { label: 'blue', insertText: 'blue', detail: 'color' },
      { label: 'black', insertText: 'black', detail: 'color' },
      { label: 'border', insertText: '1px solid black', detail: 'style', badge: 'snippet' },
    ];
    expect(filterCompletionItems(items, '')).toBe(items);
    expect(filterCompletionItems(items, 'bl').map((item) => item.label)).toEqual([
      'blue',
      'black',
      'border',
    ]);
    expect(filterCompletionItems(items, 'bdr').map((item) => item.label)).toEqual([
      'border',
    ]);
    expect(filterCompletionItems(items, 'solid').map((item) => item.label)).toEqual([
      'border',
    ]);
    expect(filterCompletionItems(items, 'blue').map((item) => item.label)).toEqual([
      'blue',
    ]);
    expect(filterCompletionItems(items, 'zzzz')).toHaveLength(0);

    // Live filtering, navigation wrap, Enter accept via insertText.
    {
      const { host, editor, input } = createEditorHarness();
      const completions = vi.fn(() => items);
      const onCommit = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText: '',
          completions,
          onCommit,
        }),
      );
      const popupEl = must(
        editor.completionElement as unknown as FakeElement | null,
        'popup element',
      );
      expect(editor.isOpen).toBe(true);
      expect(editor.isCompletionOpen).toBe(true);
      expect(editor.completionItems.map((item) => item.label)).toEqual([
        'blue',
        'black',
        'border',
      ]);
      expect(popupEl.style.boxShadow).toBe('none');
      expect(popupEl.children).toHaveLength(3);
      for (const row of popupEl.children) {
        expect(row.style.boxShadow).toBe('none');
        expect(row.getAttribute('role')).toBe('option');
      }

      input.value = 'bl';
      input.dispatch('input', {});
      expect(completions).toHaveBeenLastCalledWith('bl');
      expect(editor.completionItems.map((item) => item.label)).toEqual([
        'blue',
        'black',
        'border',
      ]);
      expect(editor.activeCompletionIndex).toBe(0);
      input.value = 'bdr';
      input.dispatch('input', {});
      expect(editor.completionItems.map((item) => item.label)).toEqual([
        'border',
      ]);
      expect(editor.activeCompletionIndex).toBe(0);

      input.value = '';
      input.dispatch('input', {});
      expect(editor.completionItems).toHaveLength(3);
      expect(editor.activeCompletionIndex).toBe(0);
      const down1 = makeKeyEvent('ArrowDown');
      input.dispatch('keydown', down1);
      expect(editor.activeCompletionIndex).toBe(1);
      expect(down1.preventDefault).toHaveBeenCalled();
      expect(down1.stopPropagation).toHaveBeenCalled();
      input.dispatch('keydown', makeKeyEvent('ArrowDown'));
      expect(editor.activeCompletionIndex).toBe(2);
      input.dispatch('keydown', makeKeyEvent('ArrowDown'));
      expect(editor.activeCompletionIndex).toBe(0);
      input.dispatch('keydown', makeKeyEvent('ArrowUp'));
      expect(editor.activeCompletionIndex).toBe(2);
      // After selection move rows still have zero box-shadow.
      for (const row of popupEl.children) {
        expect(row.style.boxShadow).toBe('none');
      }

      // Enter accepts active item (border) by inserting insertText.
      const enter = makeKeyEvent('Enter');
      input.dispatch('keydown', enter);
      expect(enter.preventDefault).toHaveBeenCalled();
      expect(enter.stopPropagation).toHaveBeenCalled();
      expect(editor.isOpen).toBe(true);
      expect(editor.isCompletionOpen).toBe(false);
      expect(editor.value).toBe('1px solid black');
      expect(popupEl.style.display).toBe('none');
      expect(onCommit).not.toHaveBeenCalled();
      editor.cancel();
    }

    // Tab accepts via onAcceptCompletion callback.
    {
      const { editor, input } = createEditorHarness();
      const onAcceptCompletion = vi.fn();
      const onTabCommit = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeB,
          initialText: '',
          completions: () => items,
          onAcceptCompletion,
          onTabCommit,
        }),
      );
      expect(editor.value).toBe('');
      expect(editor.isCompletionOpen).toBe(true);
      input.dispatch('keydown', makeKeyEvent('ArrowDown'));
      const tab = makeKeyEvent('Tab');
      input.dispatch('keydown', tab);
      expect(tab.preventDefault).toHaveBeenCalled();
      expect(tab.stopPropagation).toHaveBeenCalled();
      expect(onAcceptCompletion).toHaveBeenCalledTimes(1);
      expect(onAcceptCompletion).toHaveBeenLastCalledWith(items[1]);
      expect(onTabCommit).not.toHaveBeenCalled();
      expect(editor.value).toBe('');
      expect(editor.isCompletionOpen).toBe(false);
      expect(editor.isOpen).toBe(true);
      editor.cancel();
    }

    // Item pointerdown prevents default + selects without blur-commit race.
    {
      const { host, editor, input } = createEditorHarness();
      const onCommit = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText: '',
          completions: () => items,
          onCommit,
        }),
      );
      const popupEl = must(
        editor.completionElement as unknown as FakeElement | null,
        'pointer popup',
      );
      const row = must(popupEl.children[1], 'second completion row');
      const down = makePointerEvent(10, 10, { button: 0 });
      row.dispatch('pointerdown', down);
      expect(down.preventDefault).toHaveBeenCalled();
      expect(down.stopPropagation).toHaveBeenCalled();
      expect(editor.value).toBe('black');
      expect(editor.isCompletionOpen).toBe(false);
      expect(editor.isOpen).toBe(true);
      expect(input.focused).toBe(true);
      expect(onCommit).not.toHaveBeenCalled();
      const wrapper = must(host.children[0], 'wrapper');
      expect(wrapper.style.display).toBe('block');
      editor.cancel();
    }
  });

  it('supports 2-stage Escape via keydown and FocusStack key dispatch, and focusStack.escape cancels cleanly', () => {
    const items: readonly InlineCompletionItem[] = [
      { label: 'alpha', insertText: 'A' },
      { label: 'beta', insertText: 'B' },
    ];

    // Via textarea keydown.
    {
      const { editor, input } = createEditorHarness();
      const onCancel = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText: '',
          completions: () => items,
          onCancel,
        }),
      );
      expect(editor.isOpen).toBe(true);
      expect(editor.isCompletionOpen).toBe(true);

      const first = makeKeyEvent('Escape');
      input.dispatch('keydown', first);
      expect(first.preventDefault).toHaveBeenCalled();
      expect(first.stopPropagation).toHaveBeenCalled();
      expect(editor.isOpen).toBe(true);
      expect(editor.isCompletionOpen).toBe(false);
      expect(onCancel).not.toHaveBeenCalled();

      const second = makeKeyEvent('Escape');
      input.dispatch('keydown', second);
      expect(second.preventDefault).toHaveBeenCalled();
      expect(editor.isOpen).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(1);
    }

    // Via FocusStack dispatchKey (the focus-bridge onKey path).
    {
      const { editor, focusStack } = createEditorHarness();
      const onCancel = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText: '',
          completions: () => items,
          onCancel,
        }),
      );
      expect(focusStack.size).toBe(2);
      expect(focusStack.dispatchKey({ key: 'Escape' })).toBe(true);
      expect(editor.isOpen).toBe(true);
      expect(editor.isCompletionOpen).toBe(false);
      expect(onCancel).not.toHaveBeenCalled();
      expect(focusStack.dispatchKey({ key: 'Escape' })).toBe(true);
      expect(editor.isOpen).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(focusStack.size).toBe(1);
    }

    // Direct focusStack.escape() force-cancels the editor frame.
    {
      const { editor, focusStack } = createEditorHarness();
      const onCancel = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText: 'draft',
          onCancel,
        }),
      );
      expect(focusStack.escape()).toBe(true);
      expect(editor.isOpen).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(focusStack.size).toBe(1);
    }
  });

  it('Tab and Shift+Tab commit with onTabCommit directions and block on validation failure', () => {
    // Tab direction +1.
    {
      const { editor, input } = createEditorHarness();
      const onCommit = vi.fn();
      const onTabCommit = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText: 'next',
          onCommit,
          onTabCommit,
        }),
      );
      const tab = makeKeyEvent('Tab');
      input.dispatch('keydown', tab);
      expect(tab.preventDefault).toHaveBeenCalled();
      expect(tab.stopPropagation).toHaveBeenCalled();
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenLastCalledWith('next');
      expect(onTabCommit).toHaveBeenCalledTimes(1);
      expect(onTabCommit).toHaveBeenLastCalledWith(1, 'next');
      expect(editor.isOpen).toBe(false);
    }

    // Shift+Tab direction -1.
    {
      const { editor, input } = createEditorHarness();
      const onCommit = vi.fn();
      const onTabCommit = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeB,
          initialText: 'prev',
          onCommit,
          onTabCommit,
        }),
      );
      input.dispatch('keydown', makeKeyEvent('Tab', { shiftKey: true }));
      expect(onCommit).toHaveBeenLastCalledWith('prev');
      expect(onTabCommit).toHaveBeenLastCalledWith(-1, 'prev');
      expect(editor.isOpen).toBe(false);
    }

    // Validation failure blocks commit and onTabCommit.
    {
      const { editor, input } = createEditorHarness();
      const onCommit = vi.fn();
      const onTabCommit = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: nodeA,
          initialText: 'bad',
          validate: (value) => (value === 'good' ? null : 'Nope'),
          onCommit,
          onTabCommit,
        }),
      );
      const blocked = makeKeyEvent('Tab');
      input.dispatch('keydown', blocked);
      expect(blocked.preventDefault).toHaveBeenCalled();
      expect(blocked.stopPropagation).toHaveBeenCalled();
      expect(onCommit).not.toHaveBeenCalled();
      expect(onTabCommit).not.toHaveBeenCalled();
      expect(editor.isOpen).toBe(true);
      expect(editor.validationError).toBe('Nope');

      editor.setValue('good');
      expect(editor.validationError).toBeNull();
      input.dispatch('keydown', makeKeyEvent('Tab'));
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenLastCalledWith('good');
      expect(onTabCommit).toHaveBeenLastCalledWith(1, 'good');
      expect(editor.isOpen).toBe(false);
    }
  });
});

// ===========================================================================
// 7. vNext hybrid hover repaint & scrollbar overlay interactions
// ===========================================================================

describe('Phase 2 Wave A — vNext HybridRenderer & CanvasScrollbarOverlay', () => {
  it('HybridRenderer does not attach pointermove/pointerleave listeners on host but repaints hovered folds cleanly', () => {
    const doc = new FakeDocument();
    const host = doc.createElement('div');
    host.rect = { x: 0, y: 0, width: 400, height: 300 };
    host.clientWidth = 400;
    host.clientHeight = 300;
    const userMove = (): void => {};
    const userLeave = (): void => {};
    host.addEventListener('pointermove', userMove);
    host.addEventListener('pointerleave', userLeave);
    expect(host.listenerCount('pointermove')).toBe(1);
    expect(host.listenerCount('pointerleave')).toBe(1);

    const renderer = new HybridRenderer();
    renderer.attach(asElement(host));
    expect(host.listenerCount('pointermove')).toBe(1);
    expect(host.listenerCount('pointerleave')).toBe(1);

    const layers = must(renderer.getLayers(), 'hybrid layers');
    const bgCanvas = layers.bgCanvas as unknown as FakeCanvasElement;
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    });
    const packet = createPacket({
      contentSize: { width: 400, height: 300 },
      decors: [
        {
          nodeId: 7,
          kind: 'fold-chevron',
          rect: { x: 20, y: 20, width: 14, height: 18 },
          hue: 'blue',
          collapsed: false,
        },
      ],
    });
    renderer.commitFrame(camera, packet, createEmptyOverlay(), darkPalette);
    expect(host.listenerCount('pointermove')).toBe(1);
    expect(host.listenerCount('pointerleave')).toBe(1);
    expect(renderer.getHoveredFoldNodeId()).toBeNull();

    // Repaint with hovered fold: uses hovered fgBright stroke at alpha 1.
    bgCanvas.recorder.calls.length = 0;
    renderer.setHoveredFoldNodeId(7);
    expect(renderer.getHoveredFoldNodeId()).toBe(7);
    const hoverStroke = bgCanvas.recorder.calls.find(
      (call) =>
        call.op === 'stroke' && call.strokeStyle === darkPalette.fgBright,
    );
    expect(hoverStroke).toBeDefined();
    expect(hoverStroke?.globalAlpha).toBeCloseTo(1, 10);
    expect(host.listenerCount('pointermove')).toBe(1);
    expect(host.listenerCount('pointerleave')).toBe(1);

    // Clearing hover repaints with the normal hue fg stroke at alpha 0.85.
    bgCanvas.recorder.calls.length = 0;
    renderer.setHoveredFoldNodeId(null);
    expect(renderer.getHoveredFoldNodeId()).toBeNull();
    const normalStroke = bgCanvas.recorder.calls.find(
      (call) =>
        call.op === 'stroke' &&
        call.strokeStyle === darkPalette.resolveHue('blue').fg,
    );
    expect(normalStroke).toBeDefined();
    expect(normalStroke?.globalAlpha).toBeCloseTo(0.85, 10);
    expect(host.listenerCount('pointermove')).toBe(1);
    expect(host.listenerCount('pointerleave')).toBe(1);

    renderer.detach();
    // Only the caller-owned listeners remain: HybridRenderer added none.
    expect(host.listenerCount('pointermove')).toBe(1);
    expect(host.listenerCount('pointerleave')).toBe(1);
  });

  it('CanvasScrollbarOverlay expands thumb 5px->7px (offset 2->1) on hover, restores on leave, and firewalls pointer actions', () => {
    const doc = new FakeDocument();
    const host = doc.createElement('div');
    host.rect = { x: 0, y: 0, width: 400, height: 300 };
    host.clientWidth = 400;
    host.clientHeight = 300;
    const { renderer } = createClockRenderer();
    const controller = new ViewportLayoutController({
      renderer,
      initialCamera: {
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      },
      requestFrame: (): number => 0,
      cancelFrame: (): void => {},
      onComputeFrame: (): ComputedFrame => ({
        packet: createPacket({ contentSize: { width: 800, height: 600 } }),
        overlay: createEmptyOverlay(),
        palette: darkPalette,
      }),
    });
    controller.setContentSize({ width: 800, height: 600 });
    const overlay = attachCanvasScrollbars(asElement(host), controller);
    const vTrack = overlay.verticalTrack as unknown as FakeElement;
    const vThumb = overlay.verticalThumb as unknown as FakeElement;
    const hTrack = overlay.horizontalTrack as unknown as FakeElement;
    const hThumb = overlay.horizontalThumb as unknown as FakeElement;
    expect(vTrack.style.display).toBe('block');
    expect(hTrack.style.display).toBe('block');

    // Resting 5px thumbs centered at offset 2px inside the 10px track.
    expect(vThumb.style.width).toBe('5px');
    expect(vThumb.style.left).toBe('2px');
    expect(hThumb.style.height).toBe('5px');
    expect(hThumb.style.top).toBe('2px');

    // Vertical hover expands 5px -> 7px and shifts offset 2px -> 1px.
    vTrack.dispatch('pointerenter', {});
    expect(vThumb.style.width).toBe('7px');
    expect(vThumb.style.left).toBe('1px');
    vTrack.dispatch('pointerleave', {});
    expect(vThumb.style.width).toBe('5px');
    expect(vThumb.style.left).toBe('2px');

    // Horizontal hover expands/restores symmetrically.
    hTrack.dispatch('pointerenter', {});
    expect(hThumb.style.height).toBe('7px');
    expect(hThumb.style.top).toBe('1px');
    hTrack.dispatch('pointerleave', {});
    expect(hThumb.style.height).toBe('5px');
    expect(hThumb.style.top).toBe('2px');

    // pointermove, dblclick and contextmenu on both tracks & thumbs are firewalled.
    for (const target of [vTrack, vThumb, hTrack, hThumb]) {
      const move = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
      target.dispatch('pointermove', move);
      expect(move.stopPropagation).toHaveBeenCalled();

      for (const type of ['dblclick', 'contextmenu']) {
        const ev = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
        target.dispatch(type, ev);
        expect(ev.stopPropagation).toHaveBeenCalled();
        expect(ev.preventDefault).toHaveBeenCalled();
      }
    }
    overlay.dispose();
  });
});
