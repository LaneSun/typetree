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
  DataTableMeta,
  FrameCamera,
  HitTarget,
  InlineEditRequest,
  LayoutNodeBox,
  LayoutReader,
  PrimitiveDescriptor,
  Rect,
  SceneIRPacket,
  SceneTextRun,
  StickyBlockHeader,
  StickyFrameState,
  StickyOcclusionRect,
  StickyTableGeometry,
  TableColumnDef,
  ThemePaletteSnapshot,
} from '../src/contracts.js';
import { Z_LAYERS } from '../src/contracts.js';
import { LayoutArena } from '../src/layout/arena.js';
import {
  compileSceneIR,
  DEFAULT_GRID_LINE_COLOR,
} from '../src/layout/scene-compiler.js';
import { hitTestLayout } from '../src/layout/hit-test.js';
import { solveStickyLayout } from '../src/layout/sticky-solver.js';
import { paintStickyCanvas } from '../src/render/bg-canvas.js';
import { FlatDomPool } from '../src/render/dom-pool.js';
import { HybridRenderer } from '../src/render/hybrid-renderer.js';
import {
  computeRangeVisual,
  hitTestHandles,
  paintOverlayRange,
} from '../src/overlay/range-painter.js';
import { PointerController } from '../src/overlay/pointer-controller.js';
import { FloatingInlineEditor } from '../src/editor/inline-editor.js';
import { createThemePalette } from '../src/theme/palette.js';

const textEncoder = new TextEncoder();
const darkPalette = createThemePalette('dark');

// ---------------------------------------------------------------------------
// Shared fixtures & recording mocks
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

function leaf(
  nodeId: NodeId,
  text = 'value',
  overrides: Partial<Omit<PrimitiveDescriptor, 'nodeId' | 'text'>> = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'inline',
    decor: 'none',
    hue: 'neutral',
    text,
    ...overrides,
  };
}

function container(
  nodeId: NodeId,
  kind: PrimitiveDescriptor['container'] & string,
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
    container: kind as NonNullable<PrimitiveDescriptor['container']>,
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
  options?: { readonly padding?: number },
): LayoutArena {
  const map = new Map<NodeId, PrimitiveDescriptor>();
  for (const descriptor of descriptors) map.set(descriptor.nodeId, descriptor);
  const arena = new LayoutArena();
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
    viewportWidth: 400,
    viewportHeight: 300,
    ...overrides,
  };
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Expected ${label}`);
  return value;
}

interface RecCall {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly font: string;
  readonly textAlign: string;
  readonly textBaseline: string;
}

class RecordingContext {
  readonly calls: RecCall[] = [];
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  globalAlpha = 1;
  font = '';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  shadowBlur = 0;
  shadowColor = '';
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  private path: Array<{ op: string; args: readonly number[] }> = [];

  private push(op: string, args: readonly unknown[]): void {
    this.calls.push({
      op,
      args,
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      font: this.font,
      textAlign: this.textAlign,
      textBaseline: this.textBaseline,
    });
  }

  save(): void {
    this.push('save', []);
  }
  restore(): void {
    this.push('restore', []);
  }
  beginPath(): void {
    this.path = [];
    this.push('beginPath', []);
  }
  closePath(): void {
    this.path.push({ op: 'closePath', args: [] });
    this.push('closePath', []);
  }
  moveTo(x: number, y: number): void {
    this.path.push({ op: 'moveTo', args: [x, y] });
    this.push('moveTo', [x, y]);
  }
  lineTo(x: number, y: number): void {
    this.path.push({ op: 'lineTo', args: [x, y] });
    this.push('lineTo', [x, y]);
  }
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    this.path.push({ op: 'arcTo', args: [x1, y1, x2, y2, r] });
    this.push('arcTo', [x1, y1, x2, y2, r]);
  }
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.path.push({ op: 'quadraticCurveTo', args: [cpx, cpy, x, y] });
    this.push('quadraticCurveTo', [cpx, cpy, x, y]);
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.path.push({ op: 'rect', args: [x, y, w, h] });
    this.push('rect', [x, y, w, h]);
  }
  clip(): void {
    this.push('clip', []);
  }
  fill(): void {
    this.push('fill', []);
  }
  stroke(): void {
    this.push('stroke', []);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.push('fillRect', [x, y, w, h]);
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.push('strokeRect', [x, y, w, h]);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.push('clearRect', [x, y, w, h]);
  }
  fillText(text: string, x: number, y: number): void {
    this.push('fillText', [text, x, y]);
  }
  measureText(text: string): { width: number } {
    return { width: text.length * 7 };
  }
  setLineDash(segments: readonly number[]): void {
    this.push('setLineDash', [segments]);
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
}

interface Recorder {
  readonly rec: RecordingContext;
  readonly ctx: CanvasRenderingContext2D;
}

function createRecorder(): Recorder {
  const rec = new RecordingContext();
  return { rec, ctx: rec as unknown as CanvasRenderingContext2D };
}

type Listener = (event: unknown) => void;

class FakeDocument {
  adoptedStyleSheets: CSSStyleSheet[] = [];
  activeElement: FakeElement | null = null;

  createElement(tag: string): FakeElement {
    if (tag.toLowerCase() === 'canvas') return new FakeCanvasElement(this, tag);
    return new FakeElement(this, tag);
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(this, tag);
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement(this, '#text');
    node.textContent = text;
    return node;
  }
}

class FakeElement {
  readonly ownerDocument: FakeDocument;
  readonly tagName: string;
  className = '';
  textContent = '';
  value = '';
  spellcheck = true;
  scrollHeight = 20;
  focused = false;
  selected = false;
  selectionStart = 0;
  selectionEnd = 0;
  clientWidth = 0;
  clientHeight = 0;
  parentNode: FakeElement | null = null;
  children: FakeElement[] = [];
  readonly style: Record<string, string> & {
    setProperty?: (name: string, value: string) => void;
  } = {};
  readonly attributes = new Map<string, string>();
  rect: Rect = { x: 0, y: 0, width: 800, height: 600 };
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly captured = new Set<number>();

  constructor(doc: FakeDocument, tagName = 'div') {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.style.setProperty = (name: string, value: string): void => {
      this.style[name] = value;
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
      toJSON: () => ({ ...this.rect }),
    } as unknown as DOMRect;
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set<Listener>();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown): void {
    const set = this.listeners.get(type);
    if (set === undefined) return;
    for (const listener of [...set]) listener(event);
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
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

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    for (const node of nodes) this.appendChild(node);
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

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getRootNode(): unknown {
    return this.ownerDocument;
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

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  setPointerCapture(pointerId: number): void {
    this.captured.add(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this.captured.has(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this.captured.delete(pointerId);
  }
}

class FakeCanvasElement extends FakeElement {
  width = 0;
  height = 0;
  readonly recorder = new RecordingContext();
  readonly ctx: CanvasRenderingContext2D =
    this.recorder as unknown as CanvasRenderingContext2D;

  getContext(contextId: string): CanvasRenderingContext2D | null {
    return contextId === '2d' ? this.ctx : null;
  }
}

function asElement(el: FakeElement): HTMLElement {
  return el as unknown as HTMLElement;
}

function createHost(width = 400, height = 300): {
  doc: FakeDocument;
  host: FakeElement;
} {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  host.clientWidth = width;
  host.clientHeight = height;
  host.rect = { x: 0, y: 0, width, height };
  return { doc, host };
}

function createTableFixture(doc: TestDoc, rowCount = 20) {
  const rowIds = Array.from({ length: rowCount }, (_, i) =>
    doc.allocLeaf(`row-${i}`),
  );
  const columns: readonly TableColumnDef[] = [
    { key: 'a', title: 'A', width: 100, pinned: 'left' },
    { key: 'b', title: 'B', width: 120, pinned: 'left' },
    { key: 'c', title: 'C', width: 100 },
    { key: 'd', title: 'D', width: 100 },
    { key: 'e', title: 'E', width: 100 },
    { key: '_extra', title: '+…', width: 42, isExtra: true },
  ];
  const footerSummary: Record<string, { text: string }> = {};
  for (const col of columns) {
    footerSummary[col.key] = { text: `Σ${col.key}` };
  }
  const meta: DataTableMeta = {
    columns,
    rowIds,
    totalRows: rowCount,
    maxPreviewRows: rowCount,
    getCellText: (_rowId, colKey) => colKey,
    getCellNodeId: (rowId, colKey) =>
      colKey === '_extra' ? undefined : rowId,
    getExtraCount: (rowId) => (rowId === rowIds[0] ? 3 : 0),
    footerSummary,
    getCellDiagnostic: (rowId, colKey) =>
      rowId === rowIds[0] && colKey === 'a'
        ? 'error'
        : rowId === rowIds[0] && colKey === 'c'
          ? 'warning'
          : undefined,
  };
  return { rowIds, columns, meta };
}

interface SyntheticStateOptions {
  readonly occlusionRects?: readonly StickyOcclusionRect[];
  readonly blockHeaders?: readonly StickyBlockHeader[];
}

function makeSyntheticStickyState(
  options: SyntheticStateOptions = {},
): StickyFrameState {
  const tableId = 10;
  const headerBandRect: Rect = { x: 0, y: 0, width: 200, height: 20 };
  const footerBandRect: Rect = { x: 0, y: 80, width: 200, height: 20 };
  const frozenBandRect: Rect = { x: 0, y: 20, width: 100, height: 60 };
  const topLeftCornerRect: Rect = { x: 0, y: 0, width: 100, height: 20 };
  const bottomLeftCornerRect: Rect = { x: 0, y: 80, width: 100, height: 20 };
  const geom: StickyTableGeometry = {
    tableId,
    headerY: 0,
    isHeaderSticky: true,
    footerY: 80,
    isFooterSticky: true,
    frozenColCount: 1,
    frozenOriginX: 0,
    frozenWidth: 100,
    isLeftFrozen: true,
    headerBandRect,
    footerBandRect,
    frozenBandRect,
    topLeftCornerRect,
    bottomLeftCornerRect,
  };
  const defaultBlock: StickyBlockHeader = {
    nodeId: 20,
    depth: 0,
    label: 'Outer',
    summary: '{2 keys}',
    hue: 'purple',
    decor: 'sbracket',
    rect: { x: 0, y: 0, width: 220, height: 20 },
    foldRect: { x: 2, y: 1, width: 18, height: 18 },
    blockRect: { x: 0, y: -60, width: 220, height: 200 },
  };
  const blockHeaders = options.blockHeaders ?? [defaultBlock];
  const tables = new Map<NodeId, StickyTableGeometry>([[tableId, geom]]);
  const occlusionRects: readonly StickyOcclusionRect[] =
    options.occlusionRects ?? [
      { rect: headerBandRect, layer: 'sticky-1d' },
      { rect: frozenBandRect, layer: 'sticky-1d' },
      { rect: topLeftCornerRect, layer: 'sticky-2d' },
      ...blockHeaders.map((bh) => ({
        rect: bh.rect,
        layer: 'sticky-ancestor' as const,
      })),
    ];
  return {
    blockHeaders,
    blockTopInset: 20,
    tables,
    kvKeys: new Map(),
    occlusionRects,
    hasActiveSticky: true,
    getSafeInsetsForRect: () => ({ top: 20, bottom: 20, left: 100, right: 0 }),
  };
}

// ---------------------------------------------------------------------------
// 1. SceneIR layered emission
// ---------------------------------------------------------------------------

describe('Wave 5A-2 SceneIR — layered sticky emission', () => {
  it('emits DataTable sticky header, footer, frozen columns, corners and diagnostics with exact layers', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, fixture.meta)],
      { padding: 0 },
    );
    const tableId = doc.rootId;
    const table = must(arena.getTableRegion(tableId), 'table region');
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });
    const packet = compileSceneIR(arena, camera, reader, 1);
    expect(packet.sticky?.hasActiveSticky).toBe(true);
    const geom = must(packet.sticky?.tables.get(tableId), 'table geometry');
    expect(geom.headerY).toBe(100);
    expect(geom.footerY).toBe(262);
    expect(geom.frozenColCount).toBe(2);
    expect(geom.frozenOriginX).toBe(50);
    expect(geom.isLeftFrozen).toBe(true);

    const headerFrames = packet.frames.filter((frame) => frame.isHeader);
    expect(headerFrames).toHaveLength(6);
    expect(headerFrames[0]?.layer).toBe('sticky-2d');
    expect(headerFrames[1]?.layer).toBe('sticky-2d');
    expect(headerFrames[2]?.layer).toBe('sticky-1d');
    expect(headerFrames[0]?.rect).toMatchObject({
      x: 50,
      y: 100,
      width: 100,
      height: table.headerHeight,
    });
    expect(headerFrames[0]?.surface).toBe('bg');

    const headerRuns = packet.textRuns.filter(
      (run) => run.colKey === 'a' && run.rowId === undefined,
    );
    expect(headerRuns).toHaveLength(1);
    expect(headerRuns[0]).toMatchObject({
      layer: 'sticky-2d',
      isSticky: true,
    });
    const scrollingHeaderRun = packet.textRuns.find(
      (run) => run.colKey === 'c' && run.rowId === undefined,
    );
    expect(scrollingHeaderRun).toMatchObject({
      layer: 'sticky-1d',
      isSticky: true,
    });

    const footerFrames = packet.frames.filter((frame) => frame.isFooter);
    expect(footerFrames).toHaveLength(6);
    expect(footerFrames[0]?.layer).toBe('sticky-2d');
    expect(footerFrames[2]?.layer).toBe('sticky-1d');
    expect(footerFrames[0]?.rect.y).toBe(262);
    const footerRun = packet.textRuns.find(
      (run) => run.colKey === '__footer:a',
    );
    expect(footerRun).toMatchObject({
      layer: 'sticky-2d',
      isSticky: true,
    });

    const row0 = must(fixture.rowIds[0], 'row0');
    const frozenCellRect: Rect = {
      x: 50,
      y: table.rowsStartY,
      width: must(table.colWidths[0], 'col0 width'),
      height: table.rowHeight,
    };
    const frozenFrame = must(
      packet.frames.find(
        (frame) =>
          frame.rect.x === frozenCellRect.x &&
          frame.rect.y === frozenCellRect.y &&
          frame.rect.width === frozenCellRect.width &&
          frame.layer === 'sticky-1d',
      ),
      'frozen cell frame',
    );
    expect(frozenFrame.surface).toBe('bg');
    expect(frozenFrame.diagnosticSeverity).toBe('error');
    const frozenRun = must(
      packet.textRuns.find(
        (run) =>
          run.rowId === row0 &&
          run.colKey === 'a' &&
          run.layer === 'sticky-1d',
      ),
      'frozen cell run',
    );
    expect(frozenRun.isError).toBe(true);
    expect(frozenRun.isSticky).toBe(true);

    const scrollingRect: Rect = {
      x: must(table.colX[2], 'col2 x'),
      y: table.rowsStartY,
      width: must(table.colWidths[2], 'col2 width'),
      height: table.rowHeight,
    };
    const scrollingFrame = must(
      packet.frames.find(
        (frame) =>
          frame.rect.x === scrollingRect.x &&
          frame.rect.y === scrollingRect.y &&
          frame.layer === 'body',
      ),
      'scrolling cell frame',
    );
    expect(scrollingFrame.diagnosticSeverity).toBe('warning');
    const scrollingRun = must(
      packet.textRuns.find(
        (run) => run.rowId === row0 && run.colKey === 'c',
      ),
      'scrolling cell run',
    );
    expect(scrollingRun.layer).toBe('body');
    expect(scrollingRun.isError).toBeUndefined();

    // Frozen cell grid lines are tagged sticky-1d.
    const frozenGridLines = packet.gridLines.filter(
      (line) => line.layer === 'sticky-1d',
    );
    expect(
      frozenGridLines.some(
        (line) =>
          line.x1 === frozenCellRect.x + frozenCellRect.width &&
          line.x1 === line.x2 &&
          line.y1 === frozenCellRect.y,
      ),
    ).toBe(true);
    expect(
      frozenGridLines.some(
        (line) => line.y1 === 100 + table.headerHeight && line.y1 === line.y2,
      ),
    ).toBe(true);
    expect(
      frozenGridLines.some(
        (line) => line.y1 === 262 && line.y1 === line.y2,
      ),
    ).toBe(true);
    const cornerGridLines = packet.gridLines.filter(
      (line) => line.layer === 'sticky-2d',
    );
    expect(cornerGridLines.length).toBeGreaterThanOrEqual(2);
    expect(
      packet.gridLines.every(
        (line) => line.color === DEFAULT_GRID_LINE_COLOR,
      ),
    ).toBe(true);
  });

  it('emits ancestor sticky block headers with hint-bar, fold chevron and summary text runs', () => {
    const doc = new TestDoc();
    const topLeaf = doc.allocLeaf('top');
    const rowLeaves = Array.from({ length: 10 }, (_, i) =>
      doc.allocLeaf(`rowvalue-${i}`),
    );
    const nestedId = doc.allocContainer(rowLeaves);
    const outerId = doc.allocContainer([topLeaf, nestedId]);
    doc.setRootChildren([outerId]);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', [outerId]),
      container(outerId, 'stack', [topLeaf, nestedId], {
        stickyTitle: 'Outer',
        stickySummary: '{10 keys}',
        hue: 'purple',
        decor: 'sbracket',
        collapsible: true,
      }),
      leaf(topLeaf, 'top'),
      container(nestedId, 'stack', rowLeaves, {
        stickyTitle: 'Nested',
        hue: 'blue',
        decor: 'hint-bar',
      }),
      ...rowLeaves.map((id) => leaf(id, 'rowvalue-0')),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const camera = makeCamera({
      x: 0,
      y: 50,
      viewportWidth: 300,
      viewportHeight: 400,
    });
    const packet = compileSceneIR(arena, camera, reader, 2);
    expect(packet.sticky?.blockHeaders).toHaveLength(2);
    const outer = must(packet.sticky?.blockHeaders[0], 'outer block');
    const nested = must(packet.sticky?.blockHeaders[1], 'nested block');

    for (const bh of [outer, nested]) {
      const frame = must(
        packet.frames.find(
          (candidate) =>
            candidate.nodeId === bh.nodeId &&
            candidate.layer === 'sticky-ancestor',
        ),
        'ancestor frame',
      );
      expect(frame).toMatchObject({
        rect: bh.rect,
        surface: 'bg',
        hue: bh.hue,
        isHeader: true,
      });
      const textRun = must(
        packet.textRuns.find(
          (run) =>
            run.nodeId === bh.nodeId && run.layer === 'sticky-ancestor',
        ),
        'ancestor text run',
      );
      expect(textRun).toMatchObject({
        text: bh.label,
        hue: bh.hue,
        mono: true,
        align: 'left',
        multiline: false,
        isSticky: true,
      });
      const hintBar = must(
        packet.decors.find(
          (decor) =>
            decor.nodeId === bh.nodeId &&
            decor.kind === 'hint-bar' &&
            decor.layer === 'sticky-ancestor',
        ),
        'ancestor hint bar',
      );
      expect(hintBar.rect).toEqual({
        x: bh.rect.x,
        y: bh.rect.y,
        width: 2,
        height: bh.rect.height,
      });
    }
    const outerRun = must(
      packet.textRuns.find(
        (run) => run.nodeId === outer.nodeId && run.layer === 'sticky-ancestor',
      ),
      'outer run',
    );
    expect(outerRun.collapsedPreview).toBe('{10 keys}');
    expect(outerRun.rect.x).toBe(
      outer.rect.x + must(outer.foldRect, 'outer fold').width + 4,
    );
    const foldChevron = must(
      packet.decors.find(
        (decor) =>
          decor.nodeId === outer.nodeId &&
          decor.kind === 'fold-chevron' &&
          decor.layer === 'sticky-ancestor',
      ),
      'ancestor fold chevron',
    );
    expect(foldChevron.rect).toEqual(outer.foldRect);
    expect(foldChevron.collapsed).toBe(false);
  });

  it('translates KV sticky keys for quotes, arrow, tag-pill and foldRect consistently', () => {
    const doc = new TestDoc();
    const pairs = 3;
    const keys: NodeId[] = [];
    const stacks: NodeId[] = [];
    const children: NodeId[] = [];
    const descriptors: PrimitiveDescriptor[] = [];
    const stackChildren: NodeId[][] = [];
    for (let i = 0; i < pairs; i++) {
      const keyId = doc.allocLeaf(`key_${i}`);
      const rows = Array.from({ length: 10 }, (_, r) =>
        doc.allocLeaf(`row_${i}_${r}`),
      );
      const stackId = doc.allocContainer(rows);
      keys.push(keyId);
      stacks.push(stackId);
      stackChildren.push(rows);
      children.push(keyId, stackId);
    }
    doc.setRootChildren(children);
    const reader = doc.build();
    descriptors.push(container(doc.rootId, 'kv-grid', children));
    descriptors.push(
      leaf(keys[0] ?? 0, 'key_0', {
        decor: 'quotes',
        collapsible: true,
        hue: 'purple',
      }),
      leaf(keys[1] ?? 0, 'key_1', {
        decor: 'arrow',
        surface: 'fill',
        hue: 'blue',
      }),
      leaf(keys[2] ?? 0, 'key_2', {
        decor: 'tag-pill',
        tagText: 'TAG',
        hue: 'green',
      }),
    );
    for (let i = 0; i < pairs; i++) {
      debugCheckStack(descriptors, stacks, stackChildren, i);
    }
    const arena = computeArena(reader, descriptors, { padding: 0 });

    // Pair 0 — quotes + fold chevron translate by stickyDeltaY.
    const key0 = must(keys[0], 'key0');
    const box0 = must(arena.getBox(key0), 'key0 box');
    const extras0 = must(arena.getExtras(key0), 'key0 extras');
    const cam0 = makeCamera({
      x: 0,
      y: box0.rect.y + 100,
      viewportWidth: 300,
      viewportHeight: 200,
    });
    const packet0 = compileSceneIR(arena, cam0, reader, 1);
    const geom0 = must(packet0.sticky?.kvKeys.get(key0), 'key0 sticky geom');
    expect(geom0.deltaY).toBeGreaterThan(0);
    expect(geom0.isSticky).toBe(true);
    const quotes = must(
      packet0.decors.find(
        (decor) => decor.nodeId === key0 && decor.kind === 'quotes',
      ),
      'quotes decor',
    );
    expect(quotes.rect.y).toBe(box0.rect.y + geom0.deltaY);
    expect(quotes.lastLineBaselineY).toBe(
      must(extras0.lastLineBaselineY, 'lastLineBaselineY') + geom0.deltaY,
    );
    const fold = must(
      packet0.decors.find(
        (decor) => decor.nodeId === key0 && decor.kind === 'fold-chevron',
      ),
      'fold chevron',
    );
    expect(fold.rect).toEqual(geom0.foldRect);
    const key0Run = must(
      packet0.textRuns.find((run) => run.nodeId === key0),
      'key0 run',
    );
    expect(key0Run.rect.y).toBe(geom0.stickyY);
    expect(key0Run.isSticky).toBe(true);
    expect(arena.getTextRect(key0, cam0)).toEqual(key0Run.rect);

    // Pair 1 — arrow decor follows stickyY and label height.
    const key1 = must(keys[1], 'key1');
    const box1 = must(arena.getBox(key1), 'key1 box');
    const extras1 = must(arena.getExtras(key1), 'key1 extras');
    const cam1 = makeCamera({
      x: 0,
      y: box1.rect.y + 100,
      viewportWidth: 300,
      viewportHeight: 200,
    });
    const packet1 = compileSceneIR(arena, cam1, reader, 2);
    const geom1 = must(packet1.sticky?.kvKeys.get(key1), 'key1 sticky geom');
    expect(geom1.isSticky).toBe(true);
    const arrow = must(
      packet1.decors.find(
        (decor) => decor.nodeId === key1 && decor.kind === 'arrow',
      ),
      'arrow decor',
    );
    expect(arrow.rect).toEqual({
      x: box1.rect.x,
      y: geom1.stickyY,
      width: box1.rect.width,
      height: must(extras1.kvLabelHeight, 'key1 labelHeight'),
    });

    // Pair 2 — generic decor (tag-pill) translates vertically.
    const key2 = must(keys[2], 'key2');
    const box2 = must(arena.getBox(key2), 'key2 box');
    const cam2 = makeCamera({
      x: 0,
      y: box2.rect.y + 100,
      viewportWidth: 300,
      viewportHeight: 200,
    });
    const packet2 = compileSceneIR(arena, cam2, reader, 3);
    const geom2 = must(packet2.sticky?.kvKeys.get(key2), 'key2 sticky geom');
    expect(geom2.isSticky).toBe(true);
    const tagPill = must(
      packet2.decors.find(
        (decor) => decor.nodeId === key2 && decor.kind === 'tag-pill',
      ),
      'tag-pill decor',
    );
    expect(tagPill.rect.y).toBe(box2.rect.y + geom2.deltaY);
    expect(tagPill.label).toBe('TAG');
  });
});

function debugCheckStack(
  descriptors: PrimitiveDescriptor[],
  stacks: readonly NodeId[],
  stackChildren: readonly (readonly NodeId[])[],
  index: number,
): void {
  const stackId = stacks[index];
  const rows = stackChildren[index];
  if (stackId === undefined || rows === undefined) return;
  descriptors.push(container(stackId, 'stack', rows));
  for (const rowId of rows) {
    descriptors.push(leaf(rowId, 'value'));
  }
}

// ---------------------------------------------------------------------------
// 2. 3-Canvas + 2-DOM-Pool occlusion compositor
// ---------------------------------------------------------------------------

describe('Wave 5A-2 compositor — sticky canvas, DOM occlusion & clips', () => {
  it('paintStickyCanvas clears, fills layered backdrops and draws borders in stack order', () => {
    const state = makeSyntheticStickyState();
    const packet: SceneIRPacket = {
      rev: 1,
      contentSize: { width: 400, height: 300 },
      frames: [
        {
          nodeId: 10,
          rect: { x: 0, y: 0, width: 100, height: 20 },
          surface: 'bg',
          hue: 'blue',
          isHeader: true,
          layer: 'sticky-1d',
        },
        {
          nodeId: 10,
          rect: { x: 0, y: 0, width: 100, height: 20 },
          surface: 'bg',
          hue: 'blue',
          isHeader: true,
          layer: 'sticky-2d',
        },
        {
          nodeId: 20,
          rect: { x: 0, y: 0, width: 220, height: 20 },
          surface: 'bg',
          hue: 'purple',
          isHeader: true,
          layer: 'sticky-ancestor',
        },
      ],
      decors: [],
      textRuns: [],
      widgetSlots: [],
      gridLines: [
        {
          x1: 100,
          y1: 0,
          x2: 100,
          y2: 20,
          color: DEFAULT_GRID_LINE_COLOR,
          layer: 'sticky-2d',
        },
      ],
      sticky: state,
    };
    const { rec, ctx } = createRecorder();
    const camera = makeCamera();
    paintStickyCanvas(ctx, camera, packet, darkPalette, undefined, undefined, undefined, 1, null, {
      x: 110,
      y1: 5,
      y2: 90,
    });

    const clearRectCall = rec.calls.find((call) => call.op === 'clearRect');
    expect(clearRectCall).toMatchObject({
      op: 'clearRect',
      args: [0, 0, 400, 300],
    });
    // Opaque backdrops for sticky-1d bands and sticky-2d corners.
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.bgElevated &&
          call.args[0] === 0 &&
          call.args[1] === 0 &&
          call.args[2] === 200 &&
          call.args[3] === 20,
      ),
    ).toBe(true);
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.bg &&
          call.args[2] === 100 &&
          call.args[3] === 60,
      ),
    ).toBe(true);
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.borderStrong,
      ),
    ).toBe(true);
    // Column resize guide is painted last on top with selection color + dash.
    const dashIndex = rec.calls.findIndex(
      (call) => call.op === 'setLineDash',
    );
    expect(dashIndex).toBeGreaterThan(0);
    expect(rec.calls[dashIndex]?.args[0]).toEqual([3, 2]);
    expect(
      rec.calls
        .slice(dashIndex)
        .some(
          (call) =>
            call.op === 'stroke' &&
            call.strokeStyle === darkPalette.selection,
        ),
    ).toBe(true);

    // No-op path clears and paints nothing when there is no sticky or guide.
    const empty = createRecorder();
    paintStickyCanvas(
      empty.ctx,
      camera,
      { ...packet, sticky: undefined, frames: [], gridLines: [] },
      darkPalette,
    );
    expect(empty.rec.calls.map((call) => call.op)).toEqual(['save', 'clearRect', 'restore']);
  });

  it('FlatDomPool clips body widgets against sticky occluders and respects low-zoom fonts + multiline attrs', () => {
    const doc = new FakeDocument();
    const container = doc.createElement('div');
    const pool = new FlatDomPool(asElement(container), { maxActiveDom: 200 });
    const descriptor = {
      poolKey: 'widget',
      measure: () => ({ width: 100, height: 60 }),
      mount: vi.fn(),
      update: vi.fn(),
      unmount: vi.fn(),
    };
    const slots = new Map([['widget', descriptor]]);
    const occlusionRects: readonly StickyOcclusionRect[] = [
      { rect: { x: 0, y: 0, width: 200, height: 20 }, layer: 'sticky-1d' },
      { rect: { x: 0, y: 0, width: 50, height: 60 }, layer: 'sticky-2d' },
      { rect: { x: 0, y: 100, width: 200, height: 20 }, layer: 'sticky-ancestor' },
    ];
    const camera = makeCamera({ viewportWidth: 400, viewportHeight: 300 });
    pool.sync(
      camera,
      {
        textRuns: [],
        widgetSlots: [
          { nodeId: 1, domSlotId: 'widget', rect: { x: 0, y: 0, width: 100, height: 60 } },
          { nodeId: 2, domSlotId: 'widget', rect: { x: 0, y: 100, width: 100, height: 20 } },
        ],
      },
      darkPalette,
      slots,
      undefined,
      1,
      { occlusionRects },
    );
    const clipped = must(container.children[0], 'clipped widget');
    const hidden = must(container.children[1], 'hidden widget');
    expect(clipped.style.clipPath).toBe('inset(20px 0px 0px 50px)');
    expect(clipped.style.visibility).toBe('');
    expect(clipped.style.pointerEvents).toBe('');
    expect(hidden.style.visibility).toBe('hidden');
    expect(hidden.style.pointerEvents).toBe('none');
    pool.dispose();

    // Sticky-layer text clipping respects layer rank.
    const doc2 = new FakeDocument();
    const container2 = doc2.createElement('div');
    const pool2 = new FlatDomPool(asElement(container2), { maxActiveDom: 120 });
    const runs: SceneTextRun[] = [
      {
        nodeId: 1,
        rect: { x: 0, y: 0, width: 100, height: 60 },
        text: 's1',
        hue: 'blue',
        mono: true,
        align: 'left',
        multiline: false,
        layer: 'sticky-1d',
      },
      {
        nodeId: 2,
        rect: { x: 0, y: 100, width: 100, height: 20 },
        text: 's2',
        hue: 'blue',
        mono: true,
        align: 'left',
        multiline: false,
        layer: 'sticky-2d',
      },
      {
        nodeId: 3,
        rect: { x: 0, y: 100, width: 100, height: 20 },
        text: 'sa',
        hue: 'blue',
        mono: true,
        align: 'left',
        multiline: false,
        layer: 'sticky-ancestor',
      },
    ];
    pool2.sync(
      camera,
      { textRuns: runs, widgetSlots: [] },
      darkPalette,
      undefined,
      undefined,
      1,
      { occlusionRects },
    );
    const leaf1 = must(container2.children[0], 'sticky-1d leaf');
    const leaf2 = must(container2.children[1], 'sticky-2d leaf');
    const leaf3 = must(container2.children[2], 'sticky-ancestor leaf');
    expect(leaf1.style.clipPath).toBe('inset(0px 0px 0px 50px)');
    expect(leaf2.style.visibility).toBe('hidden');
    expect(leaf3.style.visibility).toBe('');
    expect(leaf3.style.clipPath).toBe('');
    pool2.dispose();

    // Cell straddling BOTH sticky headerBandRect (top) and frozenBandRect
    // (starting at headerBottom on the left) clips cleanly instead of vanishing.
    const docCorner = new FakeDocument();
    const containerCorner = docCorner.createElement('div');
    const poolCorner = new FlatDomPool(asElement(containerCorner), {
      maxActiveDom: 120,
    });
    const cornerOcclusions: readonly StickyOcclusionRect[] = [
      { rect: { x: 0, y: 0, width: 400, height: 20 }, layer: 'sticky-1d' },
      { rect: { x: 0, y: 20, width: 60, height: 260 }, layer: 'sticky-1d' },
      { rect: { x: 0, y: 0, width: 60, height: 20 }, layer: 'sticky-2d' },
    ];
    poolCorner.sync(
      camera,
      {
        textRuns: [
          {
            nodeId: 10,
            rect: { x: 30, y: 12, width: 80, height: 20 },
            text: 'healthy',
            hue: 'amber',
            mono: true,
            align: 'left',
            multiline: false,
            layer: 'body',
          },
        ],
        widgetSlots: [],
      },
      darkPalette,
      undefined,
      undefined,
      1,
      { occlusionRects: cornerOcclusions },
    );
    const straddleLeaf = must(containerCorner.children[0], 'straddle leaf');
    expect(straddleLeaf.style.visibility).toBe('');
    expect(straddleLeaf.style.clipPath).toBe('inset(8px 0px 0px 30px)');
    poolCorner.dispose();

    // Low-zoom font scaling is linear (no 8px/10px blow-up clamps).
    const doc3 = new FakeDocument();
    const container3 = doc3.createElement('div');
    const pool3 = new FlatDomPool(asElement(container3));
    pool3.sync(
      makeCamera({
        zoom: 0.25,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      {
        textRuns: [
          {
            nodeId: 1,
            rect: { x: 0, y: 0, width: 100, height: 20 },
            text: 'small',
            hue: 'blue',
            mono: true,
            align: 'left',
            multiline: false,
          },
        ],
        widgetSlots: [],
      },
      darkPalette,
    );
    const smallLeaf = must(container3.children[0], 'small leaf');
    expect(smallLeaf.style.font).toBe(`3px/5px ${darkPalette.fontMono}`);
    expect(smallLeaf.getAttribute('data-multiline')).toBeNull();
    pool3.sync(
      makeCamera({
        zoom: 0.25,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      {
        textRuns: [
          {
            nodeId: 2,
            rect: { x: 0, y: 0, width: 100, height: 20 },
            text: 'multi\nline',
            hue: 'blue',
            mono: true,
            align: 'left',
            multiline: true,
          },
        ],
        widgetSlots: [],
      },
      darkPalette,
    );
    expect(smallLeaf.getAttribute('data-multiline')).toBe('true');
    pool3.dispose();
  });

  it('HybridRenderer mounts 5 z-indexed layers, paints stickyCanvas and clips sticky DOM runs per layer', () => {
    const { host } = createHost();
    const hostEl = asElement(host);
    const state = makeSyntheticStickyState();
    const occlusionRects: readonly StickyOcclusionRect[] = [
      { rect: { x: 0, y: 0, width: 200, height: 20 }, layer: 'sticky-1d' },
      { rect: { x: 0, y: 0, width: 50, height: 60 }, layer: 'sticky-2d' },
      { rect: { x: 0, y: 100, width: 200, height: 20 }, layer: 'sticky-ancestor' },
    ];
    const stickyState: StickyFrameState = { ...state, occlusionRects };
    const renderer = new HybridRenderer();
    renderer.attach(hostEl);
    expect(host.children).toHaveLength(5);
    expect(host.children[0]?.style.zIndex).toBe(String(Z_LAYERS.bgCanvas));
    expect(host.children[1]?.style.zIndex).toBe(String(Z_LAYERS.bodyDom));
    expect(host.children[2]?.style.zIndex).toBe(String(Z_LAYERS.bodyOverlay));
    expect(host.children[3]?.style.zIndex).toBe(String(Z_LAYERS.stickyCanvas));
    expect(host.children[4]?.style.zIndex).toBe(String(Z_LAYERS.stickyDom));
    const stickyCanvas = must(
      renderer.getLayers()?.stickyCanvas as unknown as FakeCanvasElement | undefined,
      'sticky canvas',
    );
    const stickyDomLayer = must(
      renderer.getLayers()?.stickyDomLayer as unknown as FakeElement | undefined,
      'sticky dom layer',
    );

    const packet: SceneIRPacket = {
      rev: 1,
      contentSize: { width: 300, height: 200 },
      frames: [],
      decors: [],
      textRuns: [
        {
          nodeId: 101,
          rect: { x: 0, y: 0, width: 100, height: 60 },
          text: 'sticky1d',
          hue: 'blue',
          mono: true,
          align: 'left',
          multiline: false,
          layer: 'sticky-1d',
          isSticky: true,
        },
        {
          nodeId: 102,
          rect: { x: 0, y: 100, width: 100, height: 20 },
          text: 'sticky2d',
          hue: 'blue',
          mono: true,
          align: 'left',
          multiline: false,
          layer: 'sticky-2d',
          isSticky: true,
        },
        {
          nodeId: 103,
          rect: { x: 0, y: 100, width: 100, height: 20 },
          text: 'ancestor',
          hue: 'purple',
          mono: true,
          align: 'left',
          multiline: false,
          layer: 'sticky-ancestor',
          isSticky: true,
        },
      ],
      widgetSlots: [],
      gridLines: [],
      sticky: stickyState,
    };
    renderer.commitFrame(
      makeCamera(),
      packet,
      {
        range: null,
        cursor: null,
        hoveredHandle: null,
        activeHandle: null,
        searchHighlights: [],
        activeSearchHighlight: null,
        colResizeGuide: { x: 120, y1: 10, y2: 90 },
      },
      darkPalette,
    );
    expect(
      stickyCanvas.recorder.calls.some(
        (call) =>
          call.op === 'clearRect' &&
          call.args[0] === 0 &&
          call.args[1] === 0 &&
          call.args[2] === 400 &&
          call.args[3] === 300,
      ),
    ).toBe(true);
    expect(
      stickyCanvas.recorder.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.bgElevated,
      ),
    ).toBe(true);
    // Resize guide lives on stickyCanvas while sticky is active.
    expect(
      stickyCanvas.recorder.calls.some(
        (call) =>
          call.op === 'stroke' &&
          call.strokeStyle === darkPalette.selection,
      ),
    ).toBe(true);
    expect(stickyDomLayer.children).toHaveLength(3);
    const [leaf1, leaf2, leaf3] = stickyDomLayer.children;
    expect(leaf1?.style.clipPath).toBe('inset(0px 0px 0px 50px)');
    expect(leaf2?.style.visibility).toBe('hidden');
    expect(leaf3?.style.visibility).toBe('');
    expect(leaf3?.style.clipPath).toBe('');
    renderer.detach();
    expect(host.children).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 3. Reverse-Z hit-test occlusion
// ---------------------------------------------------------------------------

describe('Wave 5A-2 hit-test — exact reverse-Z occlusion', () => {
  it('prioritizes frozen corners, frozen body, sticky footer and suppresses _extra summaries', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, fixture.meta)],
      { padding: 0 },
    );
    const tableId = doc.rootId;
    const table = must(arena.getTableRegion(tableId), 'table region');
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });
    const sticky = solveStickyLayout(arena, camera);
    const geom = must(sticky.tables.get(tableId), 'geom');

    // Top-left frozen corner header (sticky-2d) wins at its shifted x.
    const col0Hit = hitTestLayout(
      arena,
      geom.frozenOriginX + 20,
      geom.headerY + 5,
      camera,
      sticky,
    );
    expect(col0Hit.kind).toBe('table-header');
    if (col0Hit.kind === 'table-header') {
      expect(col0Hit.colKey).toBe('a');
      expect(col0Hit.rect.x).toBe(geom.frozenOriginX);
      expect(col0Hit.rect.y).toBe(geom.headerY);
    }

    // Sticky header band occludes rows behind it and returns shifted y.
    const scrollingHeader = hitTestLayout(
      arena,
      290,
      geom.headerY + 5,
      camera,
      sticky,
    );
    expect(scrollingHeader.kind).toBe('table-header');
    if (scrollingHeader.kind === 'table-header') {
      expect(scrollingHeader.colKey).toBe('c');
      expect(scrollingHeader.rect.y).toBe(geom.headerY);
    }

    // Frozen body cell occludes the scrolling cell behind it.
    const bodyY = must(geom.frozenBandRect, 'frozen body band').y + 9;
    const overlappingX = geom.frozenOriginX + 170; // inside frozen col b and original scrolling col c
    const frozenBodyHit = hitTestLayout(
      arena,
      overlappingX,
      bodyY,
      camera,
      sticky,
    );
    expect(frozenBodyHit.kind).toBe('cell');
    if (frozenBodyHit.kind === 'cell') {
      expect(frozenBodyHit.colKey).toBe('b');
      expect(frozenBodyHit.rect.x).toBeGreaterThanOrEqual(geom.frozenOriginX);
    }

    // Footer summary works on normal columns, never on _extra.
    const footerCells = must(table.footerCells, 'footer cells');
    const totalColIndex = must(
      table.columns.findIndex((col) => col.key === 'd'),
      'd index',
    );
    const extraIndex = must(
      table.columns.findIndex((col) => col.key === '_extra'),
      'extra index',
    );
    const normalFooter = hitTestLayout(
      arena,
      geom.frozenOriginX + 20,
      must(geom.footerY, 'footer y') + 5,
      camera,
      sticky,
    );
    expect(normalFooter.kind).toBe('table-summary');
    if (normalFooter.kind === 'table-summary') {
      expect(normalFooter.colKey).toBe('a');
    }
    const extraFooterCell = must(
      footerCells[extraIndex],
      'extra footer cell',
    );
    const extraHit = hitTestLayout(
      arena,
      extraFooterCell.rect.x + 5,
      must(geom.footerY, 'footer y') + 5,
      camera,
      sticky,
    );
    expect(extraHit.kind).not.toBe('table-summary');
    expect(extraHit).toEqual({ kind: 'none' });
    expect(totalColIndex).toBeGreaterThanOrEqual(0);
  });

  it('occludes body with ancestor headers and resolves sticky KV fold chevrons', () => {
    const doc = new TestDoc();
    const topLeaf = doc.allocLeaf('top');
    const rowLeaves = Array.from({ length: 10 }, (_, i) =>
      doc.allocLeaf(`rowvalue-${i}`),
    );
    const nestedId = doc.allocContainer(rowLeaves);
    const outerId = doc.allocContainer([topLeaf, nestedId]);
    doc.setRootChildren([outerId]);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', [outerId]),
      container(outerId, 'stack', [topLeaf, nestedId], {
        stickyTitle: 'Outer',
        hue: 'purple',
        decor: 'sbracket',
        collapsible: true,
      }),
      leaf(topLeaf, 'top'),
      container(nestedId, 'stack', rowLeaves, {
        stickyTitle: 'Nested',
        hue: 'blue',
        decor: 'hint-bar',
      }),
      ...rowLeaves.map((id) => leaf(id, 'rowvalue-0')),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const camera = makeCamera({
      x: 0,
      y: 50,
      viewportWidth: 300,
      viewportHeight: 400,
    });
    const sticky = solveStickyLayout(arena, camera);
    const outer = must(sticky.blockHeaders[0], 'outer header');
    const ancestorHit = hitTestLayout(
      arena,
      outer.rect.x + outer.rect.width / 2,
      outer.rect.y + outer.rect.height / 2,
      camera,
      sticky,
    );
    expect(ancestorHit).toEqual({
      kind: 'sticky-ancestor',
      nodeId: outer.nodeId,
      rect: outer.rect,
    });
    const fold = must(outer.foldRect, 'outer fold');
    const foldHit = hitTestLayout(
      arena,
      fold.x + fold.width / 2,
      fold.y + fold.height / 2,
      camera,
      sticky,
    );
    expect(foldHit).toEqual({
      kind: 'fold-toggle',
      nodeId: outer.nodeId,
      collapsed: false,
      rect: fold,
    });

    // KV sticky key fold rect is hit at its translated position.
    const kvDoc = new TestDoc();
    const keys: NodeId[] = [];
    const stacks: NodeId[] = [];
    const children: NodeId[] = [];
    const kvDescriptors: PrimitiveDescriptor[] = [];
    for (let i = 0; i < 2; i++) {
      const keyId = kvDoc.allocLeaf(`k${i}`);
      const rows = Array.from({ length: 10 }, (_, r) =>
        kvDoc.allocLeaf(`v${i}-${r}`),
      );
      const stackId = kvDoc.allocContainer(rows);
      keys.push(keyId);
      stacks.push(stackId);
      children.push(keyId, stackId);
      kvDescriptors.push(leaf(keyId, `k${i}`, i === 0 ? { collapsible: true } : {}));
      kvDescriptors.push(container(stackId, 'stack', rows));
      for (const rowId of rows) kvDescriptors.push(leaf(rowId, 'v'));
    }
    kvDoc.setRootChildren(children);
    const kvReader = kvDoc.build();
    kvDescriptors.unshift(container(kvDoc.rootId, 'kv-grid', children));
    const kvArena = computeArena(kvReader, kvDescriptors, { padding: 0 });
    const key0 = must(keys[0], 'key0');
    const keyBox = must(kvArena.getBox(key0), 'key box');
    const kvCamera = makeCamera({
      x: 0,
      y: keyBox.rect.y + 100,
      viewportWidth: 300,
      viewportHeight: 200,
    });
    const kvSticky = solveStickyLayout(kvArena, kvCamera);
    const kvGeom = must(kvSticky.kvKeys.get(key0), 'kv sticky geom');
    expect(kvGeom.isSticky).toBe(true);
    const kvFold = must(kvGeom.foldRect, 'kv sticky fold');
    const kvHit = hitTestLayout(
      kvArena,
      kvFold.x + kvFold.width / 2,
      kvFold.y + kvFold.height / 2,
      kvCamera,
      kvSticky,
    );
    expect(kvHit).toEqual({
      kind: 'fold-toggle',
      nodeId: key0,
      collapsed: false,
      rect: kvFold,
    });
  });
});

// ---------------------------------------------------------------------------
// 4. Overlay range painter — culling, row caps & handle clamping
// ---------------------------------------------------------------------------

class SimpleLayout implements LayoutReader {
  readonly contentSize = { width: 4000, height: 4000 };
  readonly boxes = new Map<NodeId, LayoutNodeBox>();
  getBox(nodeId: NodeId): LayoutNodeBox | undefined {
    return this.boxes.get(nodeId);
  }
  getCellRect(): Rect | undefined {
    return undefined;
  }
  hitTest(): HitTarget {
    return { kind: 'none' };
  }
}

const simpleReader = {
  exists: () => true,
  parent: () => 0,
} as unknown as DocReader;

describe('Wave 5A-2 range painter — culling, row caps & handle clamping', () => {
  it('caps cell range graph to laid-out rows and never leaks preview-hidden rows', () => {
    const doc = new TestDoc();
    const rows = Array.from({ length: 10 }, (_, i) =>
      doc.allocLeaf(`row-${i}`),
    );
    const meta: DataTableMeta = {
      columns: [
        { key: 'a', title: 'A', width: 80 },
        { key: 'b', title: 'B', width: 80 },
      ],
      rowIds: rows,
      totalRows: rows.length,
      maxPreviewRows: 5,
      getCellText: () => 'x',
      getCellNodeId: (rowId, colKey) => rowId + (colKey === 'b' ? 1000 : 0),
    };
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, meta)],
      { padding: 0 },
    );
    const tableId = doc.rootId;
    const row0Id = must(rows[0], 'row0');
    const selection = {
      type: 'cells' as const,
      containerId: tableId,
      anchor: {
        rowId: row0Id,
        colKey: 'a',
        cellNodeId: meta.getCellNodeId?.(row0Id, 'a'),
      },
      focus: { rowId: must(rows[7], 'row7'), colKey: 'a' },
    };
    const range = computeRangeVisual(selection, arena, reader, true);
    expect(range).not.toBeNull();
    if (range === null) return;
    expect(range.nodeRects).toHaveLength(1);
    expect(range.nodeIds).toEqual([must(rows[0], 'row0')]);
    expect(range.nodeIds).not.toContain(rows[7]);
    expect(range.nodeIds).not.toContain(rows[5]);
  });

  it('viewport-culls nodeRects and clamps tall-block vertical handles into the visible safe zone', () => {
    const layout = new SimpleLayout();
    const tallRect: Rect = { x: 10, y: 0, width: 200, height: 2000 };
    layout.boxes.set(1, {
      nodeId: 1,
      rect: tallRect,
      parentId: 0,
      scalableRight: true,
      descriptor: {
        nodeId: 1,
        surface: 'inline',
        decor: 'none',
        hue: 'neutral',
        scalableRight: true,
      },
    });
    const range = computeRangeVisual(
      {
        type: 'nodes',
        anchorId: 1,
        focusId: 1,
        nodeIds: [1],
      },
      layout,
      simpleReader,
      true,
    );
    if (range === null) throw new Error('expected range');

    const camera = makeCamera({
      x: 0,
      y: 1700,
      viewportWidth: 300,
      viewportHeight: 300,
    });
    const { rec, ctx } = createRecorder();
    paintOverlayRange(ctx, camera, range, darkPalette);
    // Edge-left bar center should be clamped near visibleTop + 12 = 12px.
    const edgeLeftFill = rec.calls.find(
      (call) =>
        call.op === 'fillRect' &&
        call.fillStyle === darkPalette.selection &&
        call.args[0] === 9 &&
        call.args[2] === 2,
    );
    expect(edgeLeftFill).toBeDefined();
    const edgeY =
      typeof edgeLeftFill?.args[1] === 'number'
        ? (edgeLeftFill.args[1] as number)
        : Number.NaN;
    expect(edgeY).toBeGreaterThanOrEqual(0);
    expect(edgeY).toBeLessThanOrEqual(300);

    // Hit-testing at the clamped screen position finds edge-left and edge-right.
    const leftClampedWorldY = camera.y + 12;
    expect(
      hitTestHandles(tallRect.x, leftClampedWorldY, range, camera)?.kind,
    ).toBe('edge-left');
    expect(
      hitTestHandles(
        tallRect.x + tallRect.width,
        leftClampedWorldY,
        range,
        camera,
      )?.kind,
    ).toBe('edge-right');
    expect(
      hitTestHandles(
        tallRect.x + tallRect.width + 10,
        leftClampedWorldY,
        range,
        camera,
      )?.kind,
    ).toBe('scaler-right');

    // Off-viewport nodeRects are skipped while visible ones still paint.
    const cullRange = {
      ...range,
      nodeRects: [
        { x: 10, y: 0, width: 50, height: 20 },
        { x: 5000, y: 5000, width: 50, height: 20 },
        { x: -200, y: 10, width: 50, height: 20 },
      ],
      showBoxes: true,
      scalerBadge: undefined,
      focused: false,
    };
    const cullRec = createRecorder();
    paintOverlayRange(
      cullRec.ctx,
      makeCamera({
        x: 0,
        y: 0,
        viewportWidth: 200,
        viewportHeight: 150,
      }),
      cullRange,
      darkPalette,
    );
    const fillRects = cullRec.rec.calls.filter(
      (call) =>
        call.op === 'fillRect' &&
        Math.abs(call.globalAlpha - 0.18) < 1e-9,
    );
    expect(fillRects).toHaveLength(1);
    expect(fillRects[0]?.args).toEqual([10, 0, 50, 20]);
  });
});

// ---------------------------------------------------------------------------
// 5. PointerController — auto edge-scroll, sticky ancestor & pan callback
// ---------------------------------------------------------------------------

function makePointerEvent(
  clientX: number,
  clientY: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    clientX,
    clientY,
    button: 0,
    pointerId: 1,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...extra,
  };
}

function makeFakeLayout(
  hitTest: (x: number, y: number, camera: FrameCamera) => HitTarget,
): LayoutReader {
  return {
    contentSize: { width: 4000, height: 4000 },
    getBox: () => undefined,
    getCellRect: () => undefined,
    hitTest,
  };
}

describe('Wave 5A-2 PointerController — auto edge-scroll & sticky ancestor', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('auto edge-scrolls during drag inside sticky safe insets, re-evaluates selection and stops cleanly', () => {
    const doc = new TestDoc();
    const leaf0 = doc.allocLeaf('a');
    const leaf1 = doc.allocLeaf('b');
    doc.setRootChildren([leaf0, leaf1]);
    const reader = doc.build();
    const { host } = createHost(400, 300);
    const camera: { x: number; y: number; zoom: number; viewportWidth: number; viewportHeight: number } = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const scrollBy = vi.fn((dxWorld: number, dyWorld: number) => {
      camera.x += dxWorld;
      camera.y += dyWorld;
    });
    const layout = makeFakeLayout((x, y) => ({
      kind: 'node',
      nodeId: y + camera.y - camera.y >= 300 || y >= 300 ? leaf1 : leaf0,
      rect: { x, y, width: 10, height: 18 },
      editable: false,
    }));
    const onSelectionChange = vi.fn();
    const rafQueue: Array<(time: number) => void> = [];
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((cb: (time: number) => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      }),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const controller = new PointerController({
      host: asElement(host),
      getCamera: () => camera,
      getLayout: () => layout,
      getReader: () => reader,
      getSelection: () => null,
      getRangeVisual: () => null,
      callbacks: {
        onSelectionChange,
        onStickyAncestorClick: vi.fn(),
      },
      scrollBy,
      getSafeInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }),
    });
    host.dispatch('pointerdown', makePointerEvent(200, 100));
    host.dispatch('pointermove', makePointerEvent(200, 295));
    expect(controller.mode).toBe('dragging-select');
    expect(rafQueue.length).toBeGreaterThan(0);
    const tick = rafQueue.shift();
    tick?.(0);
    expect(scrollBy).toHaveBeenCalled();
    const [dx, dy] = scrollBy.mock.calls[0] ?? [0, 0];
    expect(dx).toBe(0);
    expect(dy).toBeGreaterThan(0);
    expect(dy).toBeLessThanOrEqual(18);
    expect(camera.y).toBeGreaterThan(0);
    expect(onSelectionChange).toHaveBeenCalled();
    const lastSel = onSelectionChange.mock.calls.at(-1)?.[0];
    expect(lastSel?.nodeIds ?? []).toContain(leaf1);

    const scrollCallsAfterTick = scrollBy.mock.calls.length;
    host.dispatch('pointerup', makePointerEvent(200, 295));
    // A stale RAF callback after pointerup must be inert.
    for (const cb of rafQueue) cb(0);
    expect(scrollBy.mock.calls.length).toBe(scrollCallsAfterTick);
    controller.dispose();
  });

  it('fires onStickyAncestorClick and uses pointer hover cursor', () => {
    const doc = new TestDoc();
    const root = doc.rootId;
    const reader = doc.build();
    const { host } = createHost();
    const rect: Rect = { x: 10, y: 10, width: 120, height: 20 };
    const layout = makeFakeLayout(() => ({
      kind: 'sticky-ancestor',
      nodeId: root,
      rect,
    }));
    const onStickyAncestorClick = vi.fn();
    const controller = new PointerController({
      host: asElement(host),
      getCamera: () => makeCamera(),
      getLayout: () => layout,
      getReader: () => reader,
      getSelection: () => null,
      getRangeVisual: () => null,
      callbacks: { onStickyAncestorClick },
    });
    host.dispatch('pointermove', makePointerEvent(50, 15));
    expect(host.style.cursor).toBe('pointer');
    host.dispatch('pointerdown', makePointerEvent(50, 15));
    host.dispatch('pointerup', makePointerEvent(50, 15));
    expect(onStickyAncestorClick).toHaveBeenCalledTimes(1);
    expect(onStickyAncestorClick).toHaveBeenCalledWith(root, rect);
    controller.dispose();
  });

  it('uses explicit isPanning instead of cursor string and clamps sticky guide to table rows/footer', () => {
    const { host } = createHost();
    const layout = makeFakeLayout(() => ({
      kind: 'table-col-resize',
      tableId: 7,
      colKey: 'a',
      colIndex: 0,
      currentWidth: 100,
      minWidth: 60,
      maxWidth: 180,
      rect: { x: 50, y: 40, width: 8, height: 20 },
    }));
    const tableRegion = {
      visibleRowCount: 5,
      rowsStartY: 61,
      rowStepY: 19,
      rows: [1, 2, 3, 4, 5],
      columns: [{ key: 'a', title: 'A' }],
      colX: [0],
      colWidths: [100],
      rowHeight: 18,
      headerHeight: 20,
      rect: { x: 0, y: 0, width: 100, height: 400 },
      footerRect: { x: 0, y: 156, width: 100, height: 18 },
    };
    const layoutWithRegion = {
      ...layout,
      getTableRegion: () => tableRegion,
    } as LayoutReader;
    let panning = true;
    const controller = new PointerController({
      host: asElement(host),
      getCamera: () => makeCamera(),
      getLayout: () => layoutWithRegion,
      getReader: () => ({}) as DocReader,
      getSelection: () => null,
      getRangeVisual: () => null,
      callbacks: {},
      isPanning: () => panning,
    });
    host.style.cursor = 'grabbing';
    host.dispatch('pointermove', makePointerEvent(100, 50));
    expect(host.style.cursor).toBe('grabbing');
    panning = false;
    host.dispatch('pointermove', makePointerEvent(100, 50));
    expect(host.style.cursor).toBe('col-resize');
    host.dispatch('pointerdown', makePointerEvent(54, 50));
    host.dispatch('pointermove', makePointerEvent(74, 50));
    const guide = controller.colResizeGuide;
    expect(guide?.y1).toBe(40);
    // Footer bottom = 156 + 18 = 174 (not outer table box 400).
    expect(guide?.y2).toBe(174);
    controller.dispose();
  });
});

// ---------------------------------------------------------------------------
// 6. Inline editor — safe insets, strict Shift+Enter, wheel & completion kind
// ---------------------------------------------------------------------------

function makeEditRequest(
  overrides: Partial<InlineEditRequest> & { readonly nodeId: NodeId },
): InlineEditRequest {
  return {
    nodeId: overrides.nodeId,
    rect: overrides.rect ?? { x: 20, y: 30, width: 120, height: 20 },
    initialText: overrides.initialText ?? 'abc',
    multiline: overrides.multiline ?? false,
    mono: overrides.mono ?? true,
    hue: overrides.hue ?? 'blue',
    onCommit: overrides.onCommit ?? vi.fn(),
    ...(overrides.completions !== undefined
      ? { completions: overrides.completions }
      : {}),
    ...(overrides.align !== undefined ? { align: overrides.align } : {}),
    ...(overrides.validate !== undefined ? { validate: overrides.validate } : {}),
  };
}

function createEditorHarness(): {
  doc: FakeDocument;
  host: FakeElement;
  focusStack: FocusStack;
  editor: FloatingInlineEditor;
  input: FakeElement;
} {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  host.rect = { x: 0, y: 0, width: 400, height: 300 };
  const focusStack = new FocusStack();
  focusStack.push({ id: 'canvas', layer: FocusLayer.CanvasNav });
  const editor = new FloatingInlineEditor({
    host: asElement(host),
    focusStack,
  });
  const input = editor.element as unknown as FakeElement;
  return { doc, host, focusStack, editor, input };
}

describe('Wave 5A-2 inline editor — safe insets, strict multiline & completion kinds', () => {
  it('clamps to sticky safe insets and hides cleanly while anchor is behind header', () => {
    const { host, editor, input } = createEditorHarness();
    const palette = darkPalette;
    const camera = makeCamera({
      x: 0,
      y: 0,
      viewportWidth: 400,
      viewportHeight: 300,
    });
    editor.open(
      makeEditRequest({
        nodeId: 1,
        rect: { x: 20, y: 40, width: 120, height: 20 },
        initialText: 'hello',
      }),
      { camera, palette, safeInsets: { top: 40 } },
    );
    const wrapper = must(host.children[0], 'wrapper');
    expect(wrapper.style.top).toBe('40px');
    expect(wrapper.style.display).toBe('block');

    editor.reposition(
      { x: 20, y: -60, width: 120, height: 20 },
      camera,
      undefined,
      undefined,
      undefined,
      undefined,
      { top: 40 },
    );
    expect(wrapper.style.display).toBe('none');
    expect(wrapper.style.visibility).toBe('hidden');

    editor.reposition(
      { x: 20, y: 90, width: 120, height: 20 },
      camera,
      undefined,
      undefined,
      undefined,
      undefined,
      { top: 40 },
    );
    expect(wrapper.style.display).toBe('block');
    expect(wrapper.style.visibility).toBe('');
    expect(Number.parseFloat(wrapper.style.top)).toBeGreaterThanOrEqual(40);
    expect(input.style.zIndex).toBeUndefined();
    expect(wrapper.style.zIndex).toBe(String(Z_LAYERS.inlineEditor));
    editor.dispose();
  });

  it('guards Shift+Enter on multiline:false and passes wheel through on single-line only', () => {
    const { host, editor, input } = createEditorHarness();
    const onCommit = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: 2,
        initialText: 'abcd',
        multiline: false,
        onCommit,
      }),
      { palette: darkPalette },
    );
    const wrapper = must(host.children[0], 'wrapper');
    const wheel = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    };
    wrapper.dispatch('wheel', wheel);
    expect(wheel.stopPropagation).not.toHaveBeenCalled();
    expect(wheel.preventDefault).not.toHaveBeenCalled();

    const shiftEnter = {
      key: 'Enter',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 0,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    input.dispatch('keydown', shiftEnter);
    expect(shiftEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(shiftEnter.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('abcd');
    expect(editor.isOpen).toBe(false);
    expect(input.value).toBe('abcd');

    // Multiline editor consumes wheel events.
    editor.open(
      makeEditRequest({
        nodeId: 3,
        initialText: 'line1',
        multiline: true,
      }),
      { palette: darkPalette },
    );
    const wheelMulti = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    };
    wrapper.dispatch('wheel', wheelMulti);
    expect(wheelMulti.stopPropagation).toHaveBeenCalledTimes(1);
    editor.dispose();
  });

  it('renders sharp completion kind badges with popup Z_LAYERS', () => {
    const { host, editor } = createEditorHarness();
    editor.open(
      makeEditRequest({
        nodeId: 4,
        initialText: '',
        completions: () => [
          { label: 'alpha', insertText: 'A', kind: 'key' },
          { label: 'beta', insertText: 'B', kind: 'value' },
          { label: 'gamma', insertText: 'C', kind: 'snippet' },
        ],
      }),
      { palette: darkPalette },
    );
    expect(host.children[0]?.style.zIndex).toBe(String(Z_LAYERS.inlineEditor));
    const popup = editor.completionElement as unknown as FakeElement | null;
    expect(popup).not.toBeNull();
    if (popup === null) return;
    expect(popup.style.zIndex).toBe(String(Z_LAYERS.completionPopup));
    const badges = popup.children
      .map((row) =>
        row.children.find(
          (child) => child.className === 'tt-inline-completion-kind',
        ),
      )
      .filter((el): el is FakeElement => el !== undefined);
    expect(badges.map((el) => el.textContent)).toEqual([
      'key',
      'val',
      'snip',
    ]);
    for (const badge of badges) {
      expect(badge.style.borderRadius).toBe('var(--tt-radius, 0px)');
      expect(badge.style.fontSize).toBe('10px');
    }
    editor.cancel('programmatic');
    editor.dispose();
  });
});
