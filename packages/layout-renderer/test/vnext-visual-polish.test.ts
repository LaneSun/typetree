import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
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
  DataTableMeta,
  DomSlotDescriptor,
  FrameCamera,
  HandleGeometry,
  InlineEditRequest,
  IRenderer,
  OverlayRangeVisual,
  OverlayState,
  PrimitiveDescriptor,
  Rect,
  SceneFrameRect,
  SceneIRPacket,
  SceneTextRun,
  ThemePaletteSnapshot,
} from '../src/contracts.js';
import {
  computeFontBaselineOffset,
  snapCameraToDevicePixels,
  snapFillPx,
  snapRectEdges,
  snapStrokePx,
  strokeWidthForCssPx,
} from '../src/render/pixel-snap.js';
import { paintBackgroundCanvas } from '../src/render/bg-canvas.js';
import { FlatDomPool } from '../src/render/dom-pool.js';
import { HybridRenderer } from '../src/render/hybrid-renderer.js';
import {
  ViewportLayoutController,
  type ComputedFrame,
} from '../src/viewport/clock.js';
import { createThemePalette } from '../src/theme/palette.js';
import { LayoutArena } from '../src/layout/arena.js';
import {
  CELL_PAD_X,
  COLLAPSED_PREVIEW_GAP,
  COLLAPSED_PREVIEW_MAX_WIDTH,
  DECOR_FOLD_GUTTER,
  DECOR_QUOTES_X,
  TextMeasurer,
} from '../src/layout/measure.js';
import { compileSceneIR } from '../src/layout/scene-compiler.js';
import { layoutDataTable } from '../src/layout/containers.js';
import { paintOverlayCursor } from '../src/overlay/cursor-painter.js';
import {
  paintOverlayRange,
  paintSearchHighlights,
} from '../src/overlay/range-painter.js';
import { PointerController } from '../src/overlay/pointer-controller.js';
import { FloatingInlineEditor } from '../src/editor/inline-editor.js';

// ---------------------------------------------------------------------------
// Shared fixture helpers
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const darkPalette: ThemePaletteSnapshot = createThemePalette('dark');
const lightPalette: ThemePaletteSnapshot = createThemePalette('light');

function must<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function findOrThrow<T>(
  items: readonly T[],
  predicate: (item: T) => boolean,
  label: string,
): T {
  const found = items.find(predicate);
  if (found === undefined) throw new Error(`Expected to find ${label}`);
  return found;
}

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

function describerFromMap(
  descriptors: ReadonlyMap<NodeId, PrimitiveDescriptor>,
) {
  return (_reader: DocReader, nodeId: NodeId): PrimitiveDescriptor => {
    const descriptor = descriptors.get(nodeId);
    if (descriptor === undefined) {
      throw new Error(`Missing descriptor for node ${nodeId}`);
    }
    return descriptor;
  };
}

function computeArena(
  reader: DocReader,
  descriptors: ReadonlyMap<NodeId, PrimitiveDescriptor>,
  measurer: TextMeasurer = new TextMeasurer(),
  padding = 8,
): LayoutArena {
  const arena = new LayoutArena(measurer);
  arena.compute(reader, describerFromMap(descriptors), {
    measurer,
    padding,
  });
  return arena;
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
// Recording Canvas2D & Fake DOM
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
  readonly font: string;
  readonly textAlign: string;
  readonly textBaseline: string;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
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
  globalAlpha = 1;
  shadowBlur = 0;
  shadowColor = '';
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  font = '';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  lineCap = 'butt';
  lineJoin = 'miter';
  miterLimit = 10;
  fontBoundingBoxAscent: number | undefined;
  fontBoundingBoxDescent: number | undefined;
  charWidth = 7;

  private currentPath: RecPathCommand[] = [];

  private push(
    op: string,
    args: readonly unknown[] = [],
    path?: readonly RecPathCommand[],
  ): void {
    this.calls.push({
      op,
      args,
      fillStyle: String(this.fillStyle),
      strokeStyle: String(this.strokeStyle),
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      shadowBlur: this.shadowBlur,
      font: this.font,
      textAlign: this.textAlign,
      textBaseline: this.textBaseline,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      miterLimit: this.miterLimit,
      ...(path !== undefined ? { path } : {}),
    });
  }

  save(): void {
    this.saveCount += 1;
    this.depth += 1;
    this.push('save');
  }

  restore(): void {
    this.restoreCount += 1;
    this.depth = Math.max(0, this.depth - 1);
    this.push('restore');
  }

  beginPath(): void {
    this.currentPath = [];
    this.push('beginPath');
  }

  closePath(): void {
    this.currentPath.push({ op: 'closePath', args: [] });
    this.push('closePath');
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
    this.push('clip');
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
    this.push('fillText', [text, x, y]);
  }

  measureText(text: string): TextMetrics {
    return {
      width: text.length * this.charWidth,
      ...(this.fontBoundingBoxAscent !== undefined
        ? { fontBoundingBoxAscent: this.fontBoundingBoxAscent }
        : {}),
      ...(this.fontBoundingBoxDescent !== undefined
        ? { fontBoundingBoxDescent: this.fontBoundingBoxDescent }
        : {}),
    } as unknown as TextMetrics;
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
  defaultView: unknown = null;

  createElement(tag: string): FakeElement {
    if (tag.toLowerCase() === 'canvas') {
      return new FakeCanvasElement(this, tag);
    }
    return new FakeElement(this, tag);
  }

  createElementNS(_namespace: string, tag: string): FakeElement {
    return new FakeElement(this, tag);
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement(this, '#text');
    node.textContent = text;
    return node;
  }
}

class FakeElement {
  readonly style: Record<string, any>;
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
  selectionStart = 0;
  selectionEnd = 0;
  clientWidth = 0;
  clientHeight = 0;
  replaceChildrenCalls = 0;
  rect: Rect = { x: 0, y: 0, width: 800, height: 600 };

  private readonly _listeners = new Map<string, Set<FakeListener>>();
  private readonly _capturedPointers = new Set<number>();

  constructor(doc: FakeDocument, tagName = 'div') {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.style = {};
    this.style.setProperty = (name: string, value: string): void => {
      this.style[name] = value;
    };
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

  listenerCount(type: string): number {
    return this._listeners.get(type)?.size ?? 0;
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

  replaceChildren(...nodes: FakeElement[]): void {
    this.replaceChildrenCalls += 1;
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
}

class FakeCanvasElement extends FakeElement {
  private _width = 0;
  private _height = 0;
  widthSetCount = 0;
  heightSetCount = 0;
  readonly recorder = new RecordingContext();
  readonly ctx: CanvasRenderingContext2D = this.recorder.asContext();

  get width(): number {
    return this._width;
  }

  set width(value: number) {
    this._width = value;
    this.widthSetCount += 1;
  }

  get height(): number {
    return this._height;
  }

  set height(value: number) {
    this._height = value;
    this.heightSetCount += 1;
  }

  getContext(contextId: string): CanvasRenderingContext2D | null {
    return contextId === '2d' ? this.ctx : null;
  }
}

function asElement(el: FakeElement): HTMLElement {
  return el as unknown as HTMLElement;
}

function asCanvas(rec: RecordingContext): CanvasRenderingContext2D {
  return rec.asContext();
}

function assertNoHalfFillRects(
  rec: RecordingContext,
  label: string,
  dpr = 1,
): void {
  const fillRects = rec.calls.filter((call) => call.op === 'fillRect');
  for (const call of fillRects) {
    for (const value of call.args) {
      expect(typeof value, `${label} fillRect numeric`).toBe('number');
      const raw = value as number;
      const isHalfCss = Math.abs(raw - Math.floor(raw) - 0.5) < 1e-9;
      if (isHalfCss) {
        // A .5 CSS coordinate is only crisp when it lands on a whole device
        // pixel (e.g. 125.5 CSS at DPR 2 === 251 physical).
        const scaled = raw * dpr;
        expect(
          Math.abs(scaled - Math.round(scaled)),
          `${label} fillRect blurry .5 coordinate ${String(raw)} at dpr=${dpr}`,
        ).toBeLessThan(1e-9);
      }
    }
  }
}

interface PointerEventOptions {
  readonly button?: number;
  readonly pointerId?: number;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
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
    ...(overrides.forceMultiline !== undefined
      ? { forceMultiline: overrides.forceMultiline }
      : {}),
  };
}

function createEditorHarness(
  hostRect: Rect = { x: 0, y: 0, width: 600, height: 300 },
) {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  host.rect = hostRect;
  host.clientWidth = hostRect.width;
  host.clientHeight = hostRect.height;
  const focusStack = new FocusStack();
  focusStack.push({ id: 'canvas', layer: FocusLayer.CanvasNav });
  const editor = new FloatingInlineEditor({
    host: asElement(host),
    focusStack,
  });
  const input = editor.element as unknown as FakeElement;
  return { doc, host, focusStack, editor, input };
}

// ===========================================================================
// 1. Device-pixel snapping helpers & zero .5 fillRect invariants
// ===========================================================================

describe('Wave 3 visual polish — device-pixel snapping invariants', () => {
  it('snaps fill/stroke/rect/camera/font baseline helpers consistently across DPRs', () => {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      const fill = snapFillPx(10.26, dpr);
      expect(fill).toBeCloseTo(Math.round(10.26 * dpr) / dpr, 10);
      expect(Math.abs(fill * dpr - Math.round(fill * dpr))).toBeLessThan(1e-8);

      const stroke = strokeWidthForCssPx(1.2, dpr);
      const expectedDev = Math.max(1, Math.round(1.2 * dpr));
      expect(stroke.devPx).toBe(expectedDev);
      expect(Number.isInteger(stroke.devPx)).toBe(true);
      expect(stroke.lineWidth * dpr).toBeCloseTo(stroke.devPx, 8);

      const rect = snapRectEdges(3.3, 5.7, 100.2, 18.4, dpr);
      const edges = [
        rect.x * dpr,
        rect.y * dpr,
        (rect.x + rect.width) * dpr,
        (rect.y + rect.height) * dpr,
      ];
      for (const edge of edges) {
        expect(Math.abs(edge - Math.round(edge))).toBeLessThan(1e-8);
      }
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.height).toBeGreaterThan(0);

      // Adjacent fractional rects share the exact snapped boundary (no gap).
      const leftRect = snapRectEdges(0.27, 0.4, 10.35, 5.5, dpr);
      const rightRect = snapRectEdges(10.62, 0.4, 7.37, 5.5, dpr);
      expect(
        Math.abs(rightRect.x - (leftRect.x + leftRect.width)),
      ).toBeLessThan(1e-9);
      expect(
        Math.abs(
          (leftRect.x + leftRect.width + rightRect.width) * dpr -
            Math.round(
              (leftRect.x + leftRect.width + rightRect.width) * dpr,
            ),
        ),
      ).toBeLessThan(1e-8);

      const camera: FrameCamera = {
        x: 3.333,
        y: 7.777,
        zoom: 1.25,
        viewportWidth: 800.4,
        viewportHeight: 600.4,
      };
      const snapped = snapCameraToDevicePixels(camera, dpr);
      const scale = camera.zoom * dpr;
      expect(snapped.x).toBe(Math.round(camera.x * scale) / scale);
      expect(snapped.y).toBe(Math.round(camera.y * scale) / scale);
      expect(snapped.zoom).toBe(camera.zoom);
      expect(snapped.viewportWidth).toBe(camera.viewportWidth);
      expect(snapped.viewportHeight).toBe(camera.viewportHeight);
      expect(camera.x).toBe(3.333);
      expect(camera.y).toBe(7.777);

      const aligned: FrameCamera = {
        x: 4,
        y: 8,
        zoom: 1,
        viewportWidth: 100,
        viewportHeight: 100,
      };
      expect(snapCameraToDevicePixels(aligned, dpr)).toBe(aligned);
    }

    // Fallback baseline offset when real font metrics are unavailable.
    const fallbackCtx = new RecordingContext();
    const fallback = computeFontBaselineOffset(
      fallbackCtx.asContext(),
      '12px mono',
      12,
      18,
    );
    expect(fallback).toBeCloseTo((18 - 12) / 2 + 12 * 0.8, 10);
    expect(fallback).toBeCloseTo(12.6, 10);
    expect(fallbackCtx.font).toBe('12px mono');

    // Real fontBoundingBox metrics take precedence.
    const realCtx = new RecordingContext();
    realCtx.fontBoundingBoxAscent = 11;
    realCtx.fontBoundingBoxDescent = 4;
    const real = computeFontBaselineOffset(
      realCtx.asContext(),
      '16px mono',
      16,
      24,
    );
    expect(real).toBeCloseTo((24 - (11 + 4)) / 2 + 11, 10);
    expect(real).toBeCloseTo(15.5, 10);

    // Invalid metrics fall back to the analytic offset.
    const invalidCtx = new RecordingContext();
    invalidCtx.fontBoundingBoxAscent = 0;
    invalidCtx.fontBoundingBoxDescent = 0;
    expect(
      computeFontBaselineOffset(
        invalidCtx.asContext(),
        '12px mono',
        12,
        18,
      ),
    ).toBeCloseTo(12.6, 10);
  });

  it('snaps odd physical-pixel strokes to .5 dev px and even to .0 dev px at every DPR', () => {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      for (const strokeDevPx of [1, 3, 5]) {
        const width = strokeWidthForCssPx(strokeDevPx / dpr, dpr);
        expect(width.devPx).toBe(strokeDevPx);
        expect(width.devPx & 1).toBe(1);
        for (const coordinate of [0.1, 0.3, 10.27, 37.77]) {
          const snapped = snapStrokePx(coordinate, width.devPx, dpr);
          const dev = snapped * dpr;
          expect(Math.abs((dev % 1) - 0.5)).toBeLessThan(1e-7);
        }
      }
      for (const strokeDevPx of [2, 4, 6]) {
        const width = strokeWidthForCssPx(strokeDevPx / dpr, dpr);
        expect(width.devPx).toBe(strokeDevPx);
        expect(width.devPx & 1).toBe(0);
        for (const coordinate of [0.1, 0.3, 10.27, 37.77]) {
          const snapped = snapStrokePx(coordinate, width.devPx, dpr);
          const dev = snapped * dpr;
          expect(Math.abs(dev - Math.round(dev))).toBeLessThan(1e-7);
          expect(Math.abs(dev % 1)).toBeLessThan(1e-7);
        }
      }
    }
  });

  it('paints overlay cursor, range and search highlights with zero .5 fillRect coordinates', () => {
    const handles: HandleGeometry[] = [
      {
        kind: 'edge-top',
        rect: { x: 99, y: 19, width: 6, height: 2 },
        hitRect: { x: 93, y: 15, width: 14, height: 10 },
        cursor: 'pointer',
      },
      {
        kind: 'edge-bottom',
        rect: { x: 99, y: 89, width: 6, height: 2 },
        hitRect: { x: 93, y: 85, width: 14, height: 10 },
        cursor: 'pointer',
      },
      {
        kind: 'edge-left',
        rect: { x: 9, y: 52, width: 2, height: 6 },
        hitRect: { x: 5, y: 48, width: 10, height: 14 },
        cursor: 'pointer',
      },
      {
        kind: 'edge-right',
        rect: { x: 109, y: 52, width: 2, height: 6 },
        hitRect: { x: 101, y: 48, width: 10, height: 14 },
        cursor: 'pointer',
      },
      {
        kind: 'scaler-right',
        rect: { x: 112, y: 48, width: 5, height: 14 },
        hitRect: { x: 111, y: 44, width: 16, height: 22 },
        cursor: 'ew-resize',
      },
      {
        kind: 'corner-tl',
        rect: { x: 9, y: 19, width: 5, height: 5 },
        hitRect: { x: 6, y: 16, width: 8, height: 8 },
        cursor: 'default',
      },
      {
        kind: 'corner-tr',
        rect: { x: 106, y: 19, width: 5, height: 5 },
        hitRect: { x: 106, y: 16, width: 8, height: 8 },
        cursor: 'default',
      },
      {
        kind: 'corner-bl',
        rect: { x: 9, y: 86, width: 5, height: 5 },
        hitRect: { x: 6, y: 86, width: 8, height: 8 },
        cursor: 'default',
      },
      {
        kind: 'corner-br',
        rect: { x: 106, y: 86, width: 5, height: 5 },
        hitRect: { x: 106, y: 86, width: 8, height: 8 },
        cursor: 'default',
      },
    ];
    const range: OverlayRangeVisual = {
      bounds: { x: 10.3, y: 20.7, width: 100.4, height: 70.2 },
      nodeRects: [
        { x: 10.3, y: 20.7, width: 100.4, height: 30.2 },
        { x: 10.3, y: 60.3, width: 100.4, height: 30.6 },
      ],
      nodeIds: [1, 2],
      showBoxes: true,
      handles,
      scalerBadge: '×4',
      focused: true,
    };
    const camera = makeCamera({
      x: 2.3,
      y: 4.1,
      zoom: 1.25,
      viewportWidth: 800,
      viewportHeight: 600,
    });

    for (const dpr of [1, 1.25, 1.5, 2]) {
      for (const orientation of ['vertical', 'horizontal'] as const) {
        const rec = new RecordingContext();
        paintOverlayCursor(
          rec.asContext(),
          camera,
          {
            orientation,
            x: 20.3,
            y: 10.7,
            length: 31.4,
            focused: true,
          },
          darkPalette,
          0,
        );
        expect(rec.calls.filter((call) => call.op === 'fillRect')).toHaveLength(
          6,
        );
        assertNoHalfFillRects(rec, `cursor ${orientation} dpr=${dpr}`);
      }

      const rangeRec = new RecordingContext();
      paintOverlayRange(
        rangeRec.asContext(),
        camera,
        range,
        darkPalette,
        'edge-top',
        'scaler-right',
        dpr,
      );
      expect(
        rangeRec.calls.filter((call) => call.op === 'fillRect').length,
      ).toBeGreaterThan(10);
      assertNoHalfFillRects(rangeRec, `range dpr=${dpr}`, dpr);
      expect(
        rangeRec.calls.some(
          (call) => call.op === 'fillText' && call.args[0] === '×4',
        ),
      ).toBe(true);

      const searchRec = new RecordingContext();
      paintSearchHighlights(
        searchRec.asContext(),
        camera,
        [
          { x: 12.3, y: 22.7, width: 40.4, height: 20.2 },
          { x: 2000, y: 10, width: 30, height: 10 },
        ],
        { x: 60.3, y: 30.7, width: 50.4, height: 20.2 },
        darkPalette,
        dpr,
      );
      // Sharp 0px constitution: 1 highlight fillRect + 1 inset active
      // highlight fillRect + 1 crisp strokeRect border, all zero-.5 devices.
      expect(
        searchRec.calls.filter((call) => call.op === 'fillRect'),
      ).toHaveLength(2);
      assertNoHalfFillRects(searchRec, `search dpr=${dpr}`, dpr);
      expect(
        searchRec.calls.filter((call) => call.op === 'strokeRect'),
      ).toHaveLength(1);
      expect(
        searchRec.calls.filter((call) => call.op === 'fill'),
      ).toHaveLength(0);
    }
  });

  it('HybridRenderer sizes canvases in physical pixels without per-frame resets', () => {
    for (const dpr of [1.5, 2]) {
      const doc = new FakeDocument();
      const host = doc.createElement('div');
      host.clientWidth = 800;
      host.clientHeight = 600;
      host.rect = { x: 0, y: 0, width: 800, height: 600 };
      const renderer = new HybridRenderer();
      renderer.attach(asElement(host));

      renderer.resize(800.4, 600.4, dpr);
      const layers = must(renderer.getLayers(), 'renderer layers');
      const bgCanvas = layers.bgCanvas as unknown as FakeCanvasElement;
      const overlayCanvas =
        layers.overlayCanvas as unknown as FakeCanvasElement;
      const physW = Math.round(800.4 * dpr);
      const physH = Math.round(600.4 * dpr);
      const cssW = physW / dpr;
      const cssH = physH / dpr;
      expect(bgCanvas.width).toBe(physW);
      expect(bgCanvas.height).toBe(physH);
      expect(overlayCanvas.width).toBe(physW);
      expect(overlayCanvas.height).toBe(physH);
      expect(bgCanvas.style.width).toBe(`${cssW}px`);
      expect(bgCanvas.style.height).toBe(`${cssH}px`);
      expect(overlayCanvas.style.width).toBe(`${cssW}px`);
      expect(overlayCanvas.style.height).toBe(`${cssH}px`);

      const widthResets = bgCanvas.widthSetCount;
      const heightResets = bgCanvas.heightSetCount;
      const overlayWidthResets = overlayCanvas.widthSetCount;
      const overlayHeightResets = overlayCanvas.heightSetCount;
      const camera: FrameCamera = {
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 800.4,
        viewportHeight: 600.4,
      };
      const packet = createPacket();
      const overlay = createEmptyOverlay();
      renderer.commitFrame(camera, packet, overlay, darkPalette);
      renderer.commitFrame(camera, packet, overlay, darkPalette);
      expect(bgCanvas.widthSetCount).toBe(widthResets);
      expect(bgCanvas.heightSetCount).toBe(heightResets);
      expect(overlayCanvas.widthSetCount).toBe(overlayWidthResets);
      expect(overlayCanvas.heightSetCount).toBe(overlayHeightResets);
      renderer.detach();
    }
  });

  it('HybridRenderer snaps the render camera without mutating the input camera', () => {
    const doc = new FakeDocument();
    const host = doc.createElement('div');
    host.clientWidth = 400;
    host.clientHeight = 300;
    host.rect = { x: 0, y: 0, width: 400, height: 300 };
    const renderer = new HybridRenderer();
    renderer.attach(asElement(host));
    renderer.resize(400, 300, 1.5);
    const camera: FrameCamera = Object.freeze({
      x: 0.333,
      y: 0.777,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    });
    const packet = createPacket({
      textRuns: [
        {
          nodeId: 1,
          rect: { x: 10, y: 20, width: 100, height: 20 },
          text: 'snap',
          hue: 'blue',
          mono: true,
          align: 'left',
          multiline: false,
        },
      ],
    });
    renderer.commitFrame(camera, packet, createEmptyOverlay(), darkPalette);
    expect(camera.x).toBe(0.333);
    expect(camera.y).toBe(0.777);
    const domLayer = must(
      renderer.getLayers()?.domLayer as unknown as FakeElement | undefined,
      'dom layer',
    );
    expect(domLayer.children).toHaveLength(1);
    expect(must(domLayer.children[0], 'dom leaf').textContent).toBe('snap');
    renderer.detach();
  });

  it('HybridRenderer.setPalette syncs font CSS vars and repaints with the new palette', () => {
    const doc = new FakeDocument();
    const host = doc.createElement('div');
    host.clientWidth = 400;
    host.clientHeight = 300;
    host.rect = { x: 0, y: 0, width: 400, height: 300 };
    const renderer = new HybridRenderer();
    renderer.attach(asElement(host));
    renderer.resize(400, 300, 1);
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    });
    const packet = createPacket({
      textRuns: [
        {
          nodeId: 1,
          rect: { x: 10, y: 20, width: 100, height: 20 },
          text: 'palette',
          hue: 'blue',
          mono: false,
          align: 'left',
          multiline: false,
        },
      ],
    });
    renderer.commitFrame(camera, packet, createEmptyOverlay(), darkPalette);
    expect(host.style['--tt-font-size']).toBe('12px');
    expect(host.style['--tt-line-height']).toBe('18px');

    const nextPalette: ThemePaletteSnapshot = {
      ...lightPalette,
      bg: 'oklch(0.91 0 0)',
      fontSizePx: 16,
      lineHeightPx: 24,
    };
    const layers = must(renderer.getLayers(), 'layers');
    const bgCanvas = layers.bgCanvas as unknown as FakeCanvasElement;
    bgCanvas.recorder.calls.length = 0;
    renderer.setPalette(nextPalette);
    expect(host.style['--tt-font-size']).toBe('16px');
    expect(host.style['--tt-line-height']).toBe('24px');
    expect(
      bgCanvas.recorder.calls.some(
        (call) => call.op === 'fillRect' && call.fillStyle === nextPalette.bg,
      ),
    ).toBe(true);
    const domLayer = layers.domLayer as unknown as FakeElement;
    const leafEl = must(domLayer.children[0], 'dom leaf');
    expect(leafEl.style.color).toBe(nextPalette.resolveHue('blue').fg);
    expect(String(leafEl.style.font)).toContain('16px/');
    expect(String(leafEl.style.font)).toContain(nextPalette.fontSans);
    renderer.detach();
  });

  it('ViewportLayoutController reads devicePixelContentBoxSize and manages matchMedia DPR listeners', () => {
    class MockResizeObserver {
      static instances: MockResizeObserver[] = [];
      readonly observed: Array<{ target: FakeElement; options: unknown }> = [];
      disconnected = false;
      private readonly callback: (entries: unknown[]) => void;

      constructor(callback: (entries: unknown[]) => void) {
        this.callback = callback;
        MockResizeObserver.instances.push(this);
      }

      observe(target: FakeElement, options?: unknown): void {
        this.observed.push({ target, options });
      }

      disconnect(): void {
        this.disconnected = true;
      }

      trigger(entry: unknown): void {
        this.callback([entry]);
      }
    }

    interface FakeMql {
      readonly media: string;
      readonly listeners: Set<() => void>;
      addEventListener(type: string, listener: () => void): void;
      removeEventListener(type: string, listener: () => void): void;
      triggerChange(): void;
    }

    const mediaQueries: FakeMql[] = [];
    const matchMedia = vi.fn((query: string): FakeMql => {
      const listeners = new Set<() => void>();
      const mql: FakeMql = {
        media: query,
        listeners,
        addEventListener: (type, listener) => {
          if (type === 'change') listeners.add(listener);
        },
        removeEventListener: (type, listener) => {
          if (type === 'change') listeners.delete(listener);
        },
        triggerChange: () => {
          for (const listener of [...listeners]) listener();
        },
      };
      mediaQueries.push(mql);
      return mql;
    });
    const fakeWindow = {
      devicePixelRatio: 2,
      matchMedia: (query: string) => matchMedia(query) as unknown as MediaQueryList,
    };

    const globalScope = globalThis as unknown as {
      ResizeObserver?: unknown;
      window?: unknown;
    };
    const previousObserver = globalScope.ResizeObserver;
    const previousWindow = globalScope.window;
    MockResizeObserver.instances = [];
    globalScope.ResizeObserver = MockResizeObserver;
    globalScope.window = fakeWindow;

    try {
      const doc = new FakeDocument();
      const host = doc.createElement('div');
      host.clientWidth = 400;
      host.clientHeight = 300;
      host.rect = { x: 0, y: 0, width: 400, height: 300 };
      const resizes: Array<[number, number, number]> = [];
      const commits: FrameCamera[] = [];
      const renderer: IRenderer = {
        id: 'mock-renderer',
        attach: () => {},
        resize: (w, h, dpr) => {
          resizes.push([w, h, dpr]);
        },
        commitFrame: (camera) => {
          commits.push(camera);
        },
        detach: () => {},
      };
      const controller = new ViewportLayoutController({
        renderer,
        initialCamera: {
          x: 0,
          y: 0,
          zoom: 1,
          viewportWidth: 400,
          viewportHeight: 300,
        },
        requestFrame: () => 0,
        cancelFrame: () => {},
        onComputeFrame: (): ComputedFrame => ({
          packet: createPacket(),
          overlay: createEmptyOverlay(),
          palette: darkPalette,
        }),
      });
      controller.attach(asElement(host));
      const observer = must(
        MockResizeObserver.instances[0],
        'ResizeObserver instance',
      );
      expect(observer.observed).toHaveLength(1);
      expect(observer.observed[0]?.target).toBe(host);
      expect(observer.observed[0]?.options).toEqual({
        box: 'device-pixel-content-box',
      });
      expect(mediaQueries.map((q) => q.media)).toContain(
        '(resolution: 2dppx)',
      );
      const firstQuery = must(mediaQueries[0], 'first media query');
      expect(firstQuery.media).toBe('(resolution: 2dppx)');
      expect(firstQuery.listeners.size).toBe(1);

      resizes.length = 0;
      commits.length = 0;
      observer.trigger({
        contentRect: { width: 400, height: 300 },
        devicePixelContentBoxSize: [{ inlineSize: 1500, blockSize: 900 }],
      });
      expect(controller.getCamera().viewportWidth).toBe(750);
      expect(controller.getCamera().viewportHeight).toBe(450);
      expect(resizes).toEqual([[750, 450, 2]]);
      expect(commits).toHaveLength(1);

      // DPR change re-registers the matchMedia listener for the new resolution.
      fakeWindow.devicePixelRatio = 3;
      firstQuery.triggerChange();
      expect(firstQuery.listeners.size).toBe(0);
      const secondQuery = findOrThrow(
        mediaQueries,
        (query) => query.media === '(resolution: 3dppx)',
        '3dppx media query',
      );
      expect(secondQuery.listeners.size).toBe(1);
      expect(resizes).toContainEqual([750, 450, 3]);

      controller.dispose();
      expect(secondQuery.listeners.size).toBe(0);
      expect(observer.disconnected).toBe(true);
    } finally {
      if (previousObserver === undefined) {
        delete globalScope.ResizeObserver;
      } else {
        globalScope.ResizeObserver = previousObserver;
      }
      if (previousWindow === undefined) {
        delete globalScope.window;
      } else {
        globalScope.window = previousWindow;
      }
    }
  });

  it('FlatDomPool preserves FIFO leaf reuse order and trims idle pool to 48 leaves', () => {
    const doc = new FakeDocument();
    const container = doc.createElement('div');
    const pool = new FlatDomPool(asElement(container));
    const camera = makeCamera({ viewportWidth: 800, viewportHeight: 600 });
    const makeRun = (nodeId: number, text: string): SceneTextRun => ({
      nodeId,
      rect: { x: 10, y: 10 + nodeId * 30, width: 100, height: 20 },
      text,
      hue: 'blue',
      mono: true,
      align: 'left',
      multiline: false,
    });
    const runs = [
      makeRun(1, 'one'),
      makeRun(2, 'two'),
      makeRun(3, 'three'),
    ];
    pool.sync(camera, { textRuns: runs, widgetSlots: [] }, darkPalette);
    const [spanA, spanB, spanC] = container.children;
    if (spanA === undefined || spanB === undefined || spanC === undefined) {
      throw new Error('Missing initial spans');
    }
    expect([spanA.textContent, spanB.textContent, spanC.textContent]).toEqual([
      'one',
      'two',
      'three',
    ]);

    // Release A and C by keeping only B active.
    pool.sync(
      camera,
      { textRuns: [runs[1] as SceneTextRun], widgetSlots: [] },
      darkPalette,
    );
    expect(spanA.style.display).toBe('none');
    expect(spanC.style.display).toBe('none');
    expect(spanB.style.display).toBe('');

    // Reacquire X and Y -> FIFO assigns A then C.
    pool.sync(
      camera,
      {
        textRuns: [makeRun(10, 'X'), makeRun(11, 'Y')],
        widgetSlots: [],
      },
      darkPalette,
    );
    expect(spanA.style.display).toBe('');
    expect(spanC.style.display).toBe('');
    expect(spanA.textContent).toBe('X');
    expect(spanC.textContent).toBe('Y');
    expect([container.children[0], container.children[1], container.children[2]]).toEqual([
      spanA,
      spanB,
      spanC,
    ]);
    pool.dispose();

    // Idle pool trimming: 60 active -> 0 active trims to 48 idle nodes.
    const doc2 = new FakeDocument();
    const container2 = doc2.createElement('div');
    const pool2 = new FlatDomPool(asElement(container2));
    const many: SceneTextRun[] = Array.from({ length: 60 }, (_, i) => ({
      nodeId: 100 + i,
      rect: { x: 0, y: 0, width: 60, height: 18 },
      text: `leaf-${i}`,
      hue: 'neutral',
      mono: true,
      align: 'left',
      multiline: false,
    }));
    pool2.sync(camera, { textRuns: many, widgetSlots: [] }, darkPalette);
    expect(pool2.getTotalDomNodeCount()).toBe(60);
    pool2.sync(camera, { textRuns: [], widgetSlots: [] }, darkPalette);
    expect(pool2.getActiveCount()).toBe(0);
    expect(pool2.getTotalDomNodeCount()).toBe(48);
    expect(container2.children).toHaveLength(48);
    pool2.sync(
      camera,
      {
        textRuns: [
          {
            ...makeRun(999, 'reuse'),
            rect: { x: 10, y: 10, width: 100, height: 20 },
          },
        ],
        widgetSlots: [],
      },
      darkPalette,
    );
    expect(pool2.getActiveCount()).toBe(1);
    expect(pool2.getTotalDomNodeCount()).toBe(48);
    pool2.dispose();
  });

  it('FlatDomPool uses box height for single-line lineHeight and scales slot CSS vars with zoom', () => {
    const doc = new FakeDocument();
    const container = doc.createElement('div');
    const pool = new FlatDomPool(asElement(container));
    const run: SceneTextRun = {
      nodeId: 1,
      rect: { x: 10, y: 20, width: 100, height: 20 },
      text: 'single',
      hue: 'blue',
      mono: true,
      align: 'left',
      multiline: false,
    };
    pool.sync(
      makeCamera({ viewportWidth: 800, viewportHeight: 600 }),
      { textRuns: [run], widgetSlots: [] },
      darkPalette,
    );
    const leafEl = must(container.children[0], 'text leaf');
    expect(leafEl.style.font).toBe(`12px/20px ${darkPalette.fontMono}`);
    pool.sync(
      makeCamera({ zoom: 2, viewportWidth: 800, viewportHeight: 600 }),
      { textRuns: [run], widgetSlots: [] },
      darkPalette,
    );
    expect(leafEl.style.font).toBe(`24px/40px ${darkPalette.fontMono}`);
    pool.dispose();

    const doc2 = new FakeDocument();
    const container2 = doc2.createElement('div');
    const pool2 = new FlatDomPool(asElement(container2));
    const descriptor: DomSlotDescriptor = {
      poolKey: 'widget-pool',
      measure: () => ({ width: 40, height: 24 }),
      mount: vi.fn(),
      update: vi.fn(),
      unmount: vi.fn(),
    };
    const descriptors = new Map<string, DomSlotDescriptor>([
      [descriptor.poolKey, descriptor],
    ]);
    const slot = {
      nodeId: 5,
      domSlotId: descriptor.poolKey,
      rect: { x: 10, y: 20, width: 80, height: 24 },
    };
    pool2.sync(
      makeCamera({ viewportWidth: 800, viewportHeight: 600 }),
      { textRuns: [], widgetSlots: [slot] },
      darkPalette,
      descriptors,
    );
    const slotEl = must(container2.children[0], 'widget slot');
    expect(slotEl.style['--tt-slot-h']).toBe('24px');
    expect(slotEl.style['--tt-slot-font']).toBe('11px');
    expect(slotEl.style.left).toBe('10px');
    expect(slotEl.style.top).toBe('20px');
    pool2.sync(
      makeCamera({ zoom: 2, viewportWidth: 800, viewportHeight: 600 }),
      { textRuns: [], widgetSlots: [slot] },
      darkPalette,
      descriptors,
    );
    expect(slotEl.style['--tt-slot-h']).toBe('48px');
    expect(slotEl.style['--tt-slot-font']).toBe('22px');
    expect(slotEl.style.left).toBe('20px');
    expect(slotEl.style.top).toBe('40px');
    pool2.dispose();
  });

  it('bg-canvas uses real font metrics for quote baseline parity, amber badge pills before arrows, and first-line boolean pills', () => {
    // 1. Real fontBoundingBox metrics keep opening/closing quote baselines aligned.
    {
      const doc = new TestDoc();
      const leafId = doc.allocLeaf('hello');
      doc.setRootChildren([leafId]);
      const reader = doc.build();
      const descriptors = new Map<NodeId, PrimitiveDescriptor>();
      descriptors.set(
        reader.rootId,
        container(reader.rootId, 'stack', [leafId]),
      );
      descriptors.set(
        leafId,
        leaf(leafId, 'hello', { decor: 'quotes', hue: 'blue' }),
      );
      const arena = computeArena(reader, descriptors);
      const packet = compileSceneIR(
        arena,
        makeCamera({
          x: 0,
          y: 0,
          zoom: 1,
          viewportWidth: 800,
          viewportHeight: 600,
        }),
        reader,
        1,
      );
      const rec = new RecordingContext();
      rec.fontBoundingBoxAscent = 11;
      rec.fontBoundingBoxDescent = 3;
      paintBackgroundCanvas(
        rec.asContext(),
        makeCamera({
          x: 0,
          y: 0,
          zoom: 1,
          viewportWidth: 800,
          viewportHeight: 600,
        }),
        packet,
        darkPalette,
      );
      const quotes = rec.calls.filter(
        (call) => call.op === 'fillText' && call.args[0] === '"',
      );
      expect(quotes).toHaveLength(2);
      const opening = must(quotes[0], 'opening quote');
      const closing = must(quotes[1], 'closing quote');
      expect(closing.args[2] as number).toBe(opening.args[2] as number);
      expect(
        Math.abs((closing.args[2] as number) - (opening.args[2] as number)),
      ).toBe(0);
      expect(opening.globalAlpha).toBeCloseTo(0.6, 10);
      expect(closing.globalAlpha).toBeCloseTo(0.6, 10);
    }

    // 2. KV badgeText micro-pill painted in amber before the arrow decor.
    {
      const rec = new RecordingContext();
      const frame: SceneFrameRect = {
        nodeId: 1,
        rect: { x: 10, y: 10, width: 140, height: 24 },
        surface: 'inline',
        hue: 'blue',
        badgeText: 'key',
        showArrow: true,
      };
      const packet = createPacket({
        frames: [frame],
        decors: [
          {
            nodeId: 1,
            kind: 'arrow',
            rect: frame.rect,
            hue: 'blue',
            label: '→',
          },
        ],
      });
      paintBackgroundCanvas(
        rec.asContext(),
        makeCamera({
          x: 0,
          y: 0,
          zoom: 1,
          viewportWidth: 400,
          viewportHeight: 300,
        }),
        packet,
        darkPalette,
      );
      const amber = darkPalette.resolveHue('amber');
      const microPillIndex = rec.calls.findIndex(
        (call) => call.op === 'fillRect' && call.fillStyle === amber.fill,
      );
      expect(microPillIndex).toBeGreaterThanOrEqual(0);
      const badgeTextIndex = rec.calls.findIndex(
        (call) =>
          call.op === 'fillText' &&
          call.args[0] === 'key' &&
          call.fillStyle === amber.fg,
      );
      expect(badgeTextIndex).toBeGreaterThan(microPillIndex);
      const arrowIndex = rec.calls.findIndex(
        (call) => call.op === 'fillText' && call.args[0] === '→',
      );
      expect(arrowIndex).toBeGreaterThan(badgeTextIndex);
      expect(arrowIndex).toBeGreaterThan(microPillIndex);
    }

    // 3. booleanPill vertically centered on the first line (height: 60 row).
    {
      const rec = new RecordingContext();
      const frame: SceneFrameRect = {
        nodeId: 7,
        rect: { x: 10, y: 10, width: 120, height: 60 },
        surface: 'inline',
        hue: 'blue',
        booleanPill: true,
      };
      paintBackgroundCanvas(
        rec.asContext(),
        makeCamera({
          x: 0,
          y: 0,
          zoom: 1,
          viewportWidth: 400,
          viewportHeight: 300,
        }),
        createPacket({ frames: [frame] }),
        darkPalette,
      );
      const blue = darkPalette.resolveHue('blue');
      const pillBoxFill = findOrThrow(
        rec.calls,
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.bg &&
          (call.args[0] as number) !== 0,
        'boolean pill box fill',
      );
      expect(pillBoxFill.args).toEqual([14, 15, 8, 8]);
      const pillStroke = findOrThrow(
        rec.calls,
        (call) => call.op === 'strokeRect' && call.strokeStyle === blue.stroke,
        'boolean pill box stroke',
      );
      expect(pillStroke.args).toEqual([14.5, 15.5, 7, 7]);
      const pillTop = 15;
      const pillSize = 8;
      const firstLineCenter = 10 + Math.min(60, darkPalette.lineHeightPx) / 2;
      expect(
        Math.abs(pillTop + pillSize / 2 - firstLineCenter),
      ).toBeLessThanOrEqual(0.5);
    }
  });
});

// ===========================================================================
// 2. foldRect vs decorRect non-overlap & collapsed chip suppression
// ===========================================================================

describe('Wave 3 visual polish — folding gutter and collapsed chips', () => {
  it('offsets hint-bar, sbracket, and tag-pill decor rects after foldRect with zero overlap', () => {
    const doc = new TestDoc();
    const hintId = doc.allocLeaf('hint');
    const bracketId = doc.allocLeaf('bracket');
    const tagId = doc.allocLeaf('tag');
    doc.setRootChildren([hintId, bracketId, tagId]);
    const reader = doc.build();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [hintId, bracketId, tagId]),
    );
    descriptors.set(
      hintId,
      leaf(hintId, 'hint', {
        decor: 'hint-bar',
        hue: 'blue',
        collapsible: true,
        collapsed: false,
      }),
    );
    descriptors.set(
      bracketId,
      leaf(bracketId, 'bracket', {
        decor: 'sbracket',
        hue: 'green',
        collapsible: true,
        collapsed: false,
      }),
    );
    descriptors.set(
      tagId,
      leaf(tagId, 'tag', {
        decor: 'tag-pill',
        tagText: 'key',
        hue: 'amber',
        collapsible: true,
        collapsed: false,
      }),
    );
    const arena = computeArena(reader, descriptors);
    const packet = compileSceneIR(
      arena,
      makeCamera({
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      reader,
      1,
    );

    const cases: Array<{ id: NodeId; kind: 'hint-bar' | 'sbracket' | 'tag-pill' }> = [
      { id: hintId, kind: 'hint-bar' },
      { id: bracketId, kind: 'sbracket' },
      { id: tagId, kind: 'tag-pill' },
    ];
    for (const entry of cases) {
      const box = must(arena.getBox(entry.id), `box ${entry.kind}`);
      const foldRect = must(
        arena.getExtras(entry.id)?.foldRect,
        `foldRect ${entry.kind}`,
      );
      expect(foldRect.width).toBe(DECOR_FOLD_GUTTER);
      const decor = findOrThrow(
        packet.decors,
        (candidate) =>
          candidate.nodeId === entry.id && candidate.kind === entry.kind,
        `decor ${entry.kind}`,
      );
      expect(decor.rect.x).toBe(foldRect.x + foldRect.width);
      expect(decor.rect.width).toBe(box.rect.width - foldRect.width);
      const foldLeft = foldRect.x;
      const foldRight = foldRect.x + foldRect.width;
      const decorLeft = decor.rect.x;
      const decorRight = decor.rect.x + decor.rect.width;
      expect(decorLeft).toBeGreaterThanOrEqual(foldRight);
      expect(
        Math.max(0, Math.min(decorRight, foldRight) - Math.max(decorLeft, foldLeft)),
      ).toBe(0);
      const foldChevron = findOrThrow(
        packet.decors,
        (candidate) =>
          candidate.nodeId === entry.id && candidate.kind === 'fold-chevron',
        `fold chevron ${entry.kind}`,
      );
      expect(foldChevron.rect).toEqual(foldRect);
    }
  });

  it('suppresses sbracket/hint-bar on collapsed chips, keeps empty placeholders dashed, and paints solid hover-brightened chips', () => {
    const doc = new TestDoc();
    const bracketId = doc.allocLeaf('collapsed-bracket');
    const hintId = doc.allocLeaf('collapsed-hint');
    const emptyBracesId = doc.allocContainer();
    const emptyBracketsId = doc.allocContainer();
    doc.setRootChildren([bracketId, hintId, emptyBracesId, emptyBracketsId]);
    const reader = doc.build();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [
        bracketId,
        hintId,
        emptyBracesId,
        emptyBracketsId,
      ]),
    );
    descriptors.set(bracketId, {
      nodeId: bracketId,
      surface: 'inline',
      decor: 'sbracket',
      hue: 'blue',
      collapsible: true,
      collapsed: true,
      collapsedSummary: 'bracket',
      collapsedPreview: 'hidden preview',
    });
    descriptors.set(hintId, {
      nodeId: hintId,
      surface: 'inline',
      decor: 'hint-bar',
      hue: 'green',
      collapsible: true,
      collapsed: true,
      collapsedSummary: 'hint',
    });
    descriptors.set(emptyBracesId, {
      nodeId: emptyBracesId,
      surface: 'none',
      decor: 'none',
      hue: 'neutral',
      container: 'stack',
      children: [],
      placeholderText: '{}',
    });
    descriptors.set(emptyBracketsId, {
      nodeId: emptyBracketsId,
      surface: 'none',
      decor: 'none',
      hue: 'neutral',
      container: 'stack',
      children: [],
      placeholderText: '[]',
    });
    const arena = computeArena(reader, descriptors);
    const packet = compileSceneIR(
      arena,
      makeCamera({
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      reader,
      1,
    );

    for (const id of [bracketId, hintId]) {
      const decors = packet.decors.filter((decor) => decor.nodeId === id);
      expect(decors).toHaveLength(1);
      expect(decors[0]?.kind).toBe('fold-chevron');
      expect(
        packet.decors.some(
          (decor) =>
            decor.nodeId === id &&
            (decor.kind === 'sbracket' || decor.kind === 'hint-bar'),
        ),
      ).toBe(false);
      const frame = findOrThrow(
        packet.frames,
        (candidate) => candidate.nodeId === id,
        `collapsed frame ${id}`,
      );
      expect(frame.surface).toBe('fill');
      expect(frame.isCollapsedChip).toBe(true);
      const textRun = findOrThrow(
        packet.textRuns,
        (run) => run.nodeId === id,
        `collapsed run ${id}`,
      );
      expect(textRun.isCollapsedChip).toBe(true);
      expect(textRun.isPlaceholder).toBeUndefined();
    }
    for (const [id, expectedText] of [
      [emptyBracesId, '{}'],
      [emptyBracketsId, '[]'],
    ] as const) {
      const frame = findOrThrow(
        packet.frames,
        (candidate) => candidate.nodeId === id,
        `empty frame ${expectedText}`,
      );
      expect(frame.surface).toBe('placeholder');
      expect(frame.isCollapsedChip).toBeUndefined();
      const run = findOrThrow(
        packet.textRuns,
        (candidate) => candidate.nodeId === id,
        `empty run ${expectedText}`,
      );
      expect(run.text).toBe(expectedText);
      expect(run.isPlaceholder).toBe(true);
    }
    const placeholderRec = new RecordingContext();
    paintBackgroundCanvas(
      placeholderRec.asContext(),
      makeCamera({
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      packet,
      darkPalette,
    );
    expect(
      placeholderRec.calls.some(
        (call) =>
          call.op === 'setLineDash' &&
          JSON.stringify(call.args[0]) === JSON.stringify([3, 2]),
      ),
    ).toBe(true);

    // Solid collapsed chip: crisp fillRect + strokeRect border + 14px
    // border-color divider at full opacity, brightened on hover.
    const chipRect: Rect = { x: 20, y: 30, width: 200, height: 18 };
    const chipPacket = createPacket({
      frames: [
        {
          nodeId: 50,
          rect: chipRect,
          surface: 'fill',
          hue: 'blue',
          isCollapsedChip: true,
        },
      ],
    });
    const blue = darkPalette.resolveHue('blue');
    const normal = new RecordingContext();
    paintBackgroundCanvas(
      normal.asContext(),
      makeCamera(),
      chipPacket,
      darkPalette,
    );
    expect(
      normal.calls.some(
        (call) => call.op === 'fillRect' && call.fillStyle === blue.bg,
      ),
    ).toBe(true);
    expect(
      normal.calls.some(
        (call) => call.op === 'strokeRect' && call.strokeStyle === blue.stroke,
      ),
    ).toBe(true);
    const normalDivider = findOrThrow(
      normal.calls,
      (call) =>
        call.op === 'stroke' &&
        call.path?.length === 2 &&
        call.path[0]?.op === 'moveTo' &&
        call.path[1]?.op === 'lineTo',
      'normal collapsed chip divider',
    );
    expect(normalDivider.strokeStyle).toBe(darkPalette.border);
    expect(normalDivider.path?.map((cmd) => cmd.args)).toEqual([
      [34.5, 31],
      [34.5, 47],
    ]);
    expect(normalDivider.globalAlpha).toBe(1);

    const hovered = new RecordingContext();
    paintBackgroundCanvas(
      hovered.asContext(),
      makeCamera(),
      chipPacket,
      darkPalette,
      undefined,
      undefined,
      undefined,
      1,
      50,
    );
    expect(
      hovered.calls.some(
        (call) => call.op === 'fillRect' && call.fillStyle === blue.fill,
      ),
    ).toBe(true);
    const hoveredDivider = findOrThrow(
      hovered.calls,
      (call) =>
        call.op === 'stroke' &&
        call.path?.length === 2 &&
        call.path[0]?.op === 'moveTo' &&
        call.path[1]?.op === 'lineTo',
      'hovered collapsed chip divider',
    );
    expect(hoveredDivider.strokeStyle).toBe(darkPalette.border);
    expect(hoveredDivider.globalAlpha).toBe(1);
  });

  it('truncates collapsedPreview to 220px, matches chip line height, and renders dual-tone DOM spans', () => {
    const doc = new TestDoc();
    const collapsedId = doc.allocLeaf('collapsed');
    doc.setRootChildren([collapsedId]);
    const reader = doc.build();
    const measurer = new TextMeasurer();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [collapsedId]),
    );
    descriptors.set(collapsedId, {
      nodeId: collapsedId,
      surface: 'inline',
      decor: 'hint-bar',
      hue: 'purple',
      collapsible: true,
      collapsed: true,
      collapsedSummary: 'summary',
      collapsedPreview: 'x'.repeat(200),
    });
    const arena = computeArena(reader, descriptors, measurer);
    const box = must(arena.getBox(collapsedId), 'collapsed box');
    const extras = must(arena.getExtras(collapsedId), 'collapsed extras');
    expect(box.rect.height).toBe(measurer.lineHeight);
    const preview = must(extras.collapsedPreview, 'collapsed preview');
    expect(preview.length).toBeLessThan(200);
    expect(preview.endsWith('…')).toBe(true);
    expect(measurer.measureLineWidth(preview, true)).toBeLessThanOrEqual(
      COLLAPSED_PREVIEW_MAX_WIDTH,
    );
    expect(preview).not.toBe('x'.repeat(200));

    const packet = compileSceneIR(
      arena,
      makeCamera({
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      reader,
      1,
    );
    const run = findOrThrow(
      packet.textRuns,
      (candidate) => candidate.nodeId === collapsedId,
      'collapsed preview run',
    );
    expect(run.isCollapsedChip).toBe(true);
    expect(run.collapsedPreview).toBe(preview);
    const frame = findOrThrow(
      packet.frames,
      (candidate) => candidate.nodeId === collapsedId,
      'collapsed preview frame',
    );
    expect(frame.rect.height).toBe(measurer.lineHeight);

    const domDoc = new FakeDocument();
    const domContainer = domDoc.createElement('div');
    const pool = new FlatDomPool(asElement(domContainer));
    pool.sync(
      makeCamera({
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      packet,
      darkPalette,
    );
    const leafEl = must(domContainer.children[0], 'collapsed chip leaf');
    expect(leafEl.className).toContain('tt-dom-leaf');
    expect(leafEl.className).toContain('tt-collapsed-chip');
    expect(leafEl.style.color).toBe(darkPalette.resolveHue('purple').fg);
    expect(leafEl.style.opacity).toBe('1');
    expect(leafEl.children).toHaveLength(2);
    const summaryEl = must(leafEl.children[0], 'chip summary span');
    const previewEl = must(leafEl.children[1], 'chip preview span');
    expect(summaryEl.className).toBe('tt-chip-summary');
    expect(summaryEl.textContent).toBe('summary');
    expect(previewEl.className).toBe('tt-chip-preview');
    expect(previewEl.textContent).toBe(preview);
    expect(previewEl.style.color).toBe(darkPalette.fgMuted);
    expect(previewEl.style.color).not.toBe(leafEl.style.color);
    expect(previewEl.style.marginLeft).toBe(
      `${Math.max(4, Math.round(COLLAPSED_PREVIEW_GAP * 1))}px`,
    );
    expect(COLLAPSED_PREVIEW_GAP).toBe(8);
    pool.dispose();
  });

  it('PointerController hovers collapsed chip body as pointer and double-click toggles fold', () => {
    const doc = new TestDoc();
    const collapsedId = doc.allocLeaf('collapsed');
    doc.setRootChildren([collapsedId]);
    const reader = doc.build();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [collapsedId]),
    );
    descriptors.set(collapsedId, {
      nodeId: collapsedId,
      surface: 'inline',
      decor: 'sbracket',
      hue: 'blue',
      collapsible: true,
      collapsed: true,
      collapsedSummary: 'summary',
      collapsedPreview: 'preview '.repeat(60),
    });
    const arena = computeArena(reader, descriptors);
    const box = must(arena.getBox(collapsedId), 'collapsed chip box');
    const foldRect = must(
      arena.getExtras(collapsedId)?.foldRect,
      'collapsed chip foldRect',
    );
    const worldX = foldRect.x + foldRect.width + 20;
    const worldY = box.rect.y + box.rect.height / 2;
    expect(worldX).toBeLessThan(box.rect.x + box.rect.width);
    expect(worldX).toBeGreaterThan(foldRect.x + foldRect.width);

    const domDoc = new FakeDocument();
    const host = domDoc.createElement('div');
    host.rect = { x: 0, y: 0, width: 800, height: 600 };
    const onFoldToggle = vi.fn();
    const controller = new PointerController({
      host: asElement(host),
      getCamera: () => makeCamera({ x: 0, y: 0, zoom: 1 }),
      getLayout: () => arena,
      getReader: () => reader,
      getSelection: () => null,
      getRangeVisual: () => null,
      callbacks: { onFoldToggle },
    });
    host.dispatch('pointermove', makePointerEvent(worldX, worldY));
    expect(host.style.cursor).toBe('pointer');
    expect(controller.hoveredFoldNodeId).toBe(collapsedId);

    host.dispatch('dblclick', {
      clientX: worldX,
      clientY: worldY,
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(onFoldToggle).toHaveBeenCalledTimes(1);
    expect(onFoldToggle).toHaveBeenCalledWith(collapsedId, false, false);
    controller.dispose();
  });
});

// ===========================================================================
// 3. 2D nested matrix-grid alignment & dynamic font-size table scaling
// ===========================================================================

describe('Wave 3 visual polish — 2D matrix-grid and dynamic table scaling', () => {
  it('aligns every row column width and cell rect across a 9x9 multiplication table', () => {
    const doc = new TestDoc();
    const rowIds: NodeId[] = [];
    const cellIds: NodeId[] = [];
    const values: string[] = [];
    let value = 1;
    for (let r = 0; r < 9; r++) {
      const cells: NodeId[] = [];
      for (let c = 0; c < 9; c++) {
        const id = doc.allocLeaf(String(value));
        values.push(String(value));
        value += 1;
        cells.push(id);
        cellIds.push(id);
      }
      rowIds.push(doc.allocContainer(cells));
    }
    doc.setRootChildren(rowIds);
    const reader = doc.build();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'matrix-grid', rowIds, { columns: 1 }),
    );
    for (let r = 0; r < 9; r++) {
      const rowId = must(rowIds[r], `row ${r}`);
      const cells = cellIds.slice(r * 9, r * 9 + 9);
      descriptors.set(
        rowId,
        container(rowId, 'matrix-grid', cells, { columns: 9 }),
      );
      for (let c = 0; c < 9; c++) {
        const cellId = must(cells[c], `cell ${r},${c}`);
        descriptors.set(cellId, leaf(cellId, values[r * 9 + c]));
      }
    }
    const arena = computeArena(reader, descriptors, new TextMeasurer(), 0);
    const row0Extras = must(arena.getExtras(must(rowIds[0], 'row0')), 'row0 extras');
    const baselineMeta = must(row0Extras.matrixMeta, 'row0 matrixMeta');
    const baselineWidths = baselineMeta.colWidths;
    expect(baselineMeta.cols).toBe(9);
    expect(baselineWidths).toHaveLength(9);
    const baselineX: number[] = [];
    for (let c = 0; c < 9; c++) {
      const cellBox = must(arena.getBox(must(cellIds[c], `cell0,${c}`)), `cell0 box ${c}`);
      baselineX.push(cellBox.rect.x);
      expect(cellBox.rect.width).toBe(baselineWidths[c]);
    }

    for (let r = 0; r < 9; r++) {
      const rowId = must(rowIds[r], `row ${r}`);
      const meta = must(arena.getExtras(rowId)?.matrixMeta, `row ${r} meta`);
      expect(meta.cols).toBe(9);
      expect(meta.colWidths).toHaveLength(9);
      for (let c = 0; c < 9; c++) {
        expect(meta.colWidths[c]).toBe(baselineWidths[c]);
        expect(meta.colX[c]).toBe(baselineX[c]);
        const cellId = must(cellIds[r * 9 + c], `cell ${r},${c}`);
        const cellBox = must(arena.getBox(cellId), `box ${r},${c}`);
        expect(cellBox.rect.x).toBe(baselineX[c]);
        expect(cellBox.rect.width).toBe(baselineWidths[c]);
        expect(cellBox.rect.width).toBe(meta.colWidths[c]);
      }
    }
  });

  it('aligns shared columns of a ragged 2D string matrix', () => {
    const doc = new TestDoc();
    const rowValues: readonly (readonly string[])[] = [
      ['a', 'bb', 'ccc', 'dddd'],
      ['xxxxx', 'y'],
      ['z', '', 'longstring', 'q', 'rrrrrr'],
    ];
    const rowIds: NodeId[] = [];
    const rowCellIds: NodeId[][] = [];
    for (const values of rowValues) {
      const cells: NodeId[] = values.map((text) => doc.allocLeaf(text));
      rowCellIds.push(cells);
      rowIds.push(doc.allocContainer(cells));
    }
    doc.setRootChildren(rowIds);
    const reader = doc.build();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'matrix-grid', rowIds, { columns: 1 }),
    );
    for (let r = 0; r < rowValues.length; r++) {
      const rowId = must(rowIds[r], `ragged row ${r}`);
      const cells = must(rowCellIds[r], `ragged cells ${r}`);
      const values = must(rowValues[r], `ragged values ${r}`);
      descriptors.set(
        rowId,
        container(rowId, 'matrix-grid', cells, {
          columns: values.length,
        }),
      );
      for (let c = 0; c < cells.length; c++) {
        const cellId = must(cells[c], `ragged cell ${r},${c}`);
        descriptors.set(cellId, leaf(cellId, values[c]));
      }
    }
    const arena = computeArena(reader, descriptors, new TextMeasurer(), 0);
    const maxCols = 5;
    for (let c = 0; c < maxCols; c++) {
      const rowsWithCol: number[] = [];
      for (let r = 0; r < rowValues.length; r++) {
        if ((rowValues[r]?.length ?? 0) > c) rowsWithCol.push(r);
      }
      const firstRow = must(rowsWithCol[0], `first row for col ${c}`);
      const firstMeta = must(
        arena.getExtras(must(rowIds[firstRow], `row ${firstRow}`))?.matrixMeta,
        `meta col ${c}`,
      );
      const expectedWidth = must(
        firstMeta.colWidths[c],
        `expected width col ${c}`,
      );
      const expectedX = must(firstMeta.colX[c], `expected x col ${c}`);
      expect(firstMeta.colWidths).toHaveLength(rowValues[firstRow]?.length ?? 0);
      for (const r of rowsWithCol) {
        const meta = must(
          arena.getExtras(must(rowIds[r], `row ${r}`))?.matrixMeta,
          `meta row ${r} col ${c}`,
        );
        expect(meta.colWidths[c]).toBe(expectedWidth);
        expect(meta.colX[c]).toBe(expectedX);
        const cellId = must(rowCellIds[r]?.[c], `cell ${r},${c}`);
        const cellBox = must(arena.getBox(cellId), `box ${r},${c}`);
        expect(cellBox.rect.x).toBe(expectedX);
        expect(cellBox.rect.width).toBe(expectedWidth);
      }
    }
  });

  it('scales DataTable rows/header/footer/drillDown and foldRect with custom fontSize/lineHeight', () => {
    const measurer = new TextMeasurer({ fontSize: 16, lineHeight: 24 });
    const doc = new TestDoc();
    const row0 = doc.allocLeaf('r0');
    const row1 = doc.allocLeaf('r1');
    const tableId = doc.allocContainer();
    const childA = doc.allocLeaf('child-a');
    const childB = doc.allocLeaf('child-b');
    const foldId = doc.allocContainer([childA, childB]);
    doc.setRootChildren([tableId, foldId]);
    const reader = doc.build();
    const meta: DataTableMeta = {
      columns: [{ key: 'name', title: 'Name' }],
      rowIds: [row0, row1],
      totalRows: 5,
      maxPreviewRows: 2,
      footerSummary: { name: { text: 'sum' } },
      getCellText: () => 'v',
    };

    const table = layoutDataTable(tableId, meta, measurer);
    expect(table.headerHeight).toBe(26);
    expect(table.rowHeight).toBe(24);
    expect(table.rowsStartY).toBe(27);
    expect(table.rowStepY).toBe(25);
    expect(table.headers[0]?.rect.height).toBe(26);
    expect(table.cellRects.get(row0)?.get('name')).toMatchObject({
      y: 27,
      height: 24,
    });
    expect(table.cellRects.get(row1)?.get('name')).toMatchObject({
      y: 52,
      height: 24,
    });
    expect(table.footerRect?.height).toBe(24);
    expect(table.footerRect?.y).toBe(77);
    expect(table.footerCells?.[0]?.rect.height).toBe(24);
    expect(table.drillDownRect?.height).toBe(26);
    expect(table.drillDownRect?.y).toBe(102);
    expect(table.height).toBe(128);

    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [tableId, foldId]),
    );
    descriptors.set(tableId, {
      nodeId: tableId,
      surface: 'none',
      decor: 'none',
      hue: 'blue',
      container: 'data-table',
      tableMeta: meta,
    });
    descriptors.set(
      foldId,
      container(foldId, 'stack', [childA, childB], {
        collapsible: true,
        collapsed: false,
      }),
    );
    descriptors.set(childA, leaf(childA, 'child-a'));
    descriptors.set(childB, leaf(childB, 'child-b'));
    const arena = computeArena(reader, descriptors, measurer, 0);
    const region = must(
      arena.getTableRegion(tableId),
      'scaled table region',
    );
    expect(region.headerHeight).toBe(26);
    expect(region.rowHeight).toBe(24);
    expect(region.rect.height).toBe(128);
    expect(region.footerRect?.height).toBe(24);
    expect(region.drillDownRect?.height).toBe(26);
    const foldBox = must(arena.getBox(foldId), 'fold box');
    expect(foldBox.rect.height).toBe(49);
    const foldExtras = must(arena.getExtras(foldId), 'fold extras');
    expect(foldExtras.foldRect?.height).toBe(24);
    expect(foldExtras.foldRect?.height).toBe(
      Math.min(foldBox.rect.height, measurer.lineHeight),
    );
  });
});

// ===========================================================================
// 4. Inline editor single-line auto-grow, Shift+Enter & multiline clamping
// ===========================================================================

describe('Wave 3 visual polish — FloatingInlineEditor geometry & clamping', () => {
  it('single-line: singleton textarea, hidden scrollbars, 13px quotes inset, content floor, auto-grow and viewport clamping', () => {
    expect(DECOR_QUOTES_X).toBe(13);
    const { host, editor, input } = createEditorHarness({
      x: 0,
      y: 0,
      width: 600,
      height: 300,
    });
    const textarea = editor.element;
    expect((textarea as unknown as FakeElement).tagName).toBe('TEXTAREA');
    const onCommit = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: 1,
        rect: { x: 100, y: 40, width: 20, height: 18 },
        initialText: 'abcdef',
        multiline: false,
        mono: true,
        hue: 'blue',
        onCommit,
      }),
      { palette: darkPalette, decor: 'quotes' },
    );
    const wrapper = must(host.children[0], 'inline wrapper');
    expect(host.children).toHaveLength(1);
    expect(wrapper.children[0]).toBe(textarea);
    expect(input.className).toContain('tt-inline-single');
    expect(input.style.overflow).toBe('hidden');
    expect(input.style.overflowY).toBe('hidden');
    expect(input.style.overflowX).toBe('hidden');
    // Outward chrome: the textarea itself is borderless/paddingless/transparent.
    expect(input.style.border).toBe('0');
    expect(input.style.padding).toBe('0');
    expect(input.style.backgroundColor).toBe('transparent');
    expect(input.style.lineHeight).toBe('18px');
    expect(wrapper.style.border).toBe(`1px solid ${darkPalette.selection}`);
    expect(wrapper.style.padding).toBe('0px 3px 0px 3px');
    expect(wrapper.style.backgroundColor).toBe(darkPalette.bgSunken);
    // Quotes inset = 13px: textRect {x:113, width:0}; floor = 6 chars * 7px +
    // 8px = 50px; wrapper = floor + chromeW(8) = 58px; height = 18 + 2 = 20px.
    expect(wrapper.style.height).toBe('20px');
    expect(wrapper.style.left).toBe('109px');
    expect(wrapper.style.width).toBe('58px');
    expect(wrapper.style.top).toBe('39px');

    // Single-line mode ignores scrollHeight and never shows a scrollbar.
    input.scrollHeight = 500;
    input.dispatch('input', {});
    expect(input.style.overflowY).toBe('hidden');
    expect(wrapper.style.height).toBe('20px');
    expect(wrapper.style.width).toBe('58px');

    // Auto-grows horizontally as text is typed.
    input.value = 'abcdefghij';
    input.dispatch('input', {});
    // 10 chars * 7px + 8 = 78px content + chromeW(8) = 86px wrapper.
    expect(wrapper.style.width).toBe('86px');
    expect(wrapper.style.left).toBe('109px');
    expect(wrapper.style.height).toBe('20px');

    // Reuse singleton textarea/wrapper, then clamp against viewport right edge.
    const onCommit2 = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: 2,
        rect: { x: 560, y: 100, width: 100, height: 18 },
        initialText: 'abc',
        multiline: false,
        mono: true,
        hue: 'green',
        onCommit: onCommit2,
      }),
      { palette: darkPalette, decor: 'none' },
    );
    expect(editor.element).toBe(textarea);
    expect(host.children).toHaveLength(1);
    expect(host.children[0]).toBe(wrapper);
    // contentW = 100px; wrapper = 100 + chromeW(8) = 108px; clamped to
    // viewport width - 4 = 596 => left = 596 - 108 = 488; top = 100 - 1 = 99.
    expect(wrapper.style.width).toBe('108px');
    expect(wrapper.style.left).toBe('488px');
    expect(wrapper.style.top).toBe('99px');
    const left = Number.parseFloat(wrapper.style.left);
    const width = Number.parseFloat(wrapper.style.width);
    expect(left + width).toBeLessThanOrEqual(600 - 4);
    expect(left + width).toBe(596);
    expect(left).toBeGreaterThanOrEqual(4);

    // Shift+Enter promotes single-line to multiline with \n inserted at cursor.
    const onCommit3 = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: 3,
        rect: { x: 20, y: 30, width: 120, height: 18 },
        initialText: 'abcd',
        multiline: false,
        mono: true,
        hue: 'blue',
        onCommit: onCommit3,
      }),
      { palette: darkPalette, decor: 'none' },
    );
    input.scrollHeight = 20;
    input.selectionStart = 2;
    input.selectionEnd = 2;
    const shiftEnter = makeKeyEvent('Enter', { shiftKey: true });
    input.dispatch('keydown', shiftEnter);
    expect(shiftEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(shiftEnter.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCommit3).not.toHaveBeenCalled();
    expect(editor.isOpen).toBe(true);
    expect(input.value).toBe('ab\ncd');
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);
    expect(input.className).toContain('tt-inline-multi');
    expect(input.className).not.toContain('tt-inline-single');
    expect(input.style.whiteSpace).toBe('pre-wrap');
    // Multiline minHeight = 18*3 + chromeH(6) = 60px; left = tx0 - 1 - padL(4)
    // = 15px; top = ty0 - 1 - padT(2) = 27px.
    expect(wrapper.style.height).toBe('60px');
    expect(wrapper.style.width).toBe('220px');
    expect(wrapper.style.left).toBe('15px');
    expect(wrapper.style.top).toBe('27px');
    expect(wrapper.style.padding).toBe('2px 4px 2px 4px');
    expect(input.style.lineHeight).toBe('18px');
    editor.dispose();
  });

  it('multiline: forceMultiline, wide-string clamping, hidden/auto overflow boundary, maxHeight cap and top clamping', () => {
    const { host, editor, input } = createEditorHarness({
      x: 0,
      y: 0,
      width: 600,
      height: 300,
    });
    const onCommit = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: 10,
        rect: { x: 50, y: 30, width: 900, height: 40 },
        initialText: 'plain',
        multiline: false,
        mono: true,
        hue: 'blue',
        onCommit,
      }),
      { palette: darkPalette, forceMultiline: true },
    );
    const wrapper = must(host.children[0], 'multiline wrapper');
    expect(input.className).toContain('tt-inline-multi');
    expect(input.style.whiteSpace).toBe('pre-wrap');
    expect(input.style.border).toBe('0');
    expect(input.style.padding).toBe('0');
    expect(input.style.backgroundColor).toBe('transparent');
    expect(input.style.lineHeight).toBe('18px');
    expect(wrapper.style.border).toBe(`1px solid ${darkPalette.selection}`);
    expect(wrapper.style.padding).toBe('2px 4px 2px 4px');
    expect(wrapper.style.backgroundColor).toBe(darkPalette.bgSunken);
    // Wide 900px request in 600px viewport clamps to viewportWidth - 8 = 592.
    expect(wrapper.style.width).toBe('592px');
    expect(wrapper.style.left).toBe('4px');
    expect(wrapper.style.top).toBe('27px');
    // minHeight = 18*3 + chromeH(6) = 60px.
    expect(wrapper.style.height).toBe('60px');
    expect(input.style.overflowY).toBe('hidden');
    expect(input.style.fontSize).toBe('12px');

    // scrollHeight + 6 === maxHeight(240) stays hidden.
    input.scrollHeight = 234;
    input.dispatch('input', {});
    expect(input.style.overflowY).toBe('hidden');
    expect(wrapper.style.height).toBe('240px');

    // scrollHeight + 6 > maxHeight(240) enables internal scrolling and caps height.
    input.scrollHeight = 235;
    input.dispatch('input', {});
    expect(input.style.overflowY).toBe('auto');
    expect(wrapper.style.height).toBe('240px');

    input.scrollHeight = 500;
    input.dispatch('input', {});
    expect(input.style.overflowY).toBe('auto');
    expect(wrapper.style.height).toBe('240px');

    // Reposition near bottom edge -> top clamps to viewportHeight - height - 4.
    editor.reposition({ x: 50, y: 290, width: 900, height: 40 });
    expect(wrapper.style.top).toBe('56px');
    expect(wrapper.style.height).toBe('240px');
    expect(Number.parseFloat(wrapper.style.top) + 240).toBeLessThanOrEqual(
      300 - 4,
    );
    editor.dispose();

    // maxHeight formula across viewport heights.
    for (const [viewportHeight, expectedMax] of [
      [400, 240],
      [180, 164],
      [100, 96],
    ] as const) {
      const harness = createEditorHarness({
        x: 0,
        y: 0,
        width: 600,
        height: viewportHeight,
      });
      harness.editor.open(
        makeEditRequest({
          nodeId: 11,
          rect: { x: 10, y: 10, width: 120, height: 40 },
          initialText: 'x',
          multiline: true,
        }),
        { palette: darkPalette },
      );
      harness.input.scrollHeight = 500;
      harness.input.dispatch('input', {});
      const w = must(harness.host.children[0], 'viewport wrapper');
      expect(w.style.height).toBe(`${expectedMax}px`);
      expect(harness.input.style.overflowY).toBe('auto');
      harness.editor.dispose();
    }
  });

  it('setPalette dynamically updates font and line metrics while multiline editor is open', () => {
    const { editor, input } = createEditorHarness({
      x: 0,
      y: 0,
      width: 600,
      height: 400,
    });
    const palette1 = createThemePalette('dark');
    const palette2: ThemePaletteSnapshot = {
      ...createThemePalette('light'),
      fontSizePx: 16,
      lineHeightPx: 24,
    };
    editor.open(
      makeEditRequest({
        nodeId: 20,
        rect: { x: 10, y: 10, width: 120, height: 40 },
        initialText: 'line1',
        multiline: true,
        mono: true,
        hue: 'blue',
      }),
      { palette: palette1 },
    );
    expect(input.style.fontSize).toBe('12px');
    expect(input.style.lineHeight).toBe('18px');
    expect(input.style.color).toBe(palette1.resolveHue('blue').fg);
    const wrapper = must(
      (editor.element as unknown as FakeElement).parentNode,
      'wrapper',
    );
    // minHeight = 18*3 + chromeH(6) = 60px.
    expect(wrapper.style.height).toBe('60px');

    editor.setPalette(palette2);
    expect(editor.isOpen).toBe(true);
    expect(editor.value).toBe('line1');
    expect(input.style.fontSize).toBe('16px');
    expect(input.style.lineHeight).toBe('24px');
    expect(input.style.color).toBe(palette2.resolveHue('blue').fg);
    expect(wrapper.style.backgroundColor).toBe(palette2.bgSunken);
    // minHeight = lineHeight * 3 + chromeH(6) = 24 * 3 + 6 = 78.
    expect(wrapper.style.height).toBe('78px');
    expect(input.style.overflowY).toBe('hidden');
    editor.dispose();
  });
});

// ===========================================================================
// 5. Wave 4A-2 — Sharp 0px Swiss geometry & semantic invariants
// ===========================================================================

function rectFromFillRectCall(call: RecCall): Rect {
  const [x, y, width, height] = call.args as [
    number,
    number,
    number,
    number,
  ];
  return { x, y, width, height };
}

function hasPositiveOverlap(a: Rect, b: Rect): boolean {
  const overlapW =
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapH =
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return overlapW > 1e-9 && overlapH > 1e-9;
}

function expectPairwiseDisjoint(rects: readonly Rect[], label: string): void {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      expect(a, `${label} rect ${i}`).toBeDefined();
      expect(b, `${label} rect ${j}`).toBeDefined();
      if (a === undefined || b === undefined) continue;
      expect(
        hasPositiveOverlap(a, b),
        `${label} overlap between ${JSON.stringify(a)} and ${JSON.stringify(b)}`,
      ).toBe(false);
    }
  }
}

function createTableFixture(extraMeta: Partial<DataTableMeta> = {}): {
  readonly tableId: NodeId;
  readonly row0: NodeId;
  readonly row1: NodeId;
  readonly cellIds: readonly NodeId[];
  readonly meta: DataTableMeta;
  readonly reader: DocReader;
  readonly arena: LayoutArena;
} {
  const doc = new TestDoc();
  const row0 = doc.allocLeaf('r0');
  const row1 = doc.allocLeaf('r1');
  const cellIds = ['a', 'b', 'c', 'd'].map((text) => doc.allocLeaf(text));
  const tableId = doc.allocContainer();
  doc.setRootChildren([tableId]);
  const reader = doc.build();
  const meta: DataTableMeta = {
    columns: [
      { key: 'name', title: 'Name' },
      { key: 'status', title: 'Status' },
    ],
    rowIds: [row0, row1],
    totalRows: 2,
    maxPreviewRows: 2,
    getCellText: (rowId, colKey) => `${rowId}:${colKey}`,
    getCellNodeId: (rowId, colKey) => {
      const r = rowId === row0 ? 0 : 1;
      const c = colKey === 'name' ? 0 : 1;
      return cellIds[r * 2 + c];
    },
    ...extraMeta,
  };
  const descriptors = new Map<NodeId, PrimitiveDescriptor>();
  descriptors.set(
    reader.rootId,
    container(reader.rootId, 'stack', [tableId]),
  );
  descriptors.set(tableId, {
    nodeId: tableId,
    surface: 'none',
    decor: 'none',
    hue: 'blue',
    container: 'data-table',
    tableMeta: meta,
  });
  const arena = computeArena(reader, descriptors, new TextMeasurer(), 0);
  return { tableId, row0, row1, cellIds, meta, reader, arena };
}

describe('Wave 4A-2 — Sharp 0px Swiss geometry, zero alpha-stacking & semantic layout invariants', () => {
  it('paints sbracket as six strictly disjoint unified-1px fillRects at every zoom and DPR', () => {
    const blue = darkPalette.resolveHue('blue');
    for (const zoom of [1, 1.5, 2, 4]) {
      for (const dpr of [1, 1.5, 2]) {
        const rec = new RecordingContext();
        paintBackgroundCanvas(
          rec.asContext(),
          makeCamera({
            x: 0,
            y: 0,
            zoom,
            viewportWidth: 800,
            viewportHeight: 600,
          }),
          createPacket({
            decors: [
              {
                nodeId: 1,
                kind: 'sbracket',
                rect: { x: 20, y: 30, width: 100, height: 30 },
                hue: 'blue',
              },
            ],
          }),
          darkPalette,
          undefined,
          undefined,
          undefined,
          dpr,
        );
        const nonBackgroundFillRects = rec.calls.filter(
          (call) =>
            call.op === 'fillRect' &&
            !(
              call.fillStyle === darkPalette.bg &&
              call.args[0] === 0 &&
              call.args[1] === 0
            ),
        );
        expect(
          nonBackgroundFillRects,
          `sbracket fillRects zoom=${zoom} dpr=${dpr}`,
        ).toHaveLength(6);
        expect(
          nonBackgroundFillRects.every((call) => call.fillStyle === blue.stroke),
        ).toBe(true);

        const { lineWidth: strokeW } = strokeWidthForCssPx(1, dpr);
        expect(strokeW).not.toBeCloseTo(2 * zoom, 6);
        const rects = nonBackgroundFillRects.map(rectFromFillRectCall);
        for (const rect of rects) {
          expect(rect.width).toBeGreaterThan(0);
          expect(rect.height).toBeGreaterThan(0);
          expect(Math.min(rect.width, rect.height)).toBeCloseTo(strokeW, 10);
        }
        expectPairwiseDisjoint(
          rects,
          `sbracket zoom=${zoom} dpr=${dpr}`,
        );
      }
    }
  });

  it('paintOverlayCursor partitions disjoint bg backing and cursorAccent primary layers with zero .5 device blur', () => {
    const camera = makeCamera({
      x: 2.3,
      y: 4.1,
      zoom: 1.25,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    for (const orientation of ['vertical', 'horizontal'] as const) {
      for (const length of [4, 5, 28]) {
        for (const dpr of [1, 1.25, 1.5, 2]) {
          const rec = new RecordingContext();
          paintOverlayCursor(
            rec.asContext(),
            camera,
            {
              orientation,
              x: 20.3,
              y: 10.7,
              length,
              focused: true,
            },
            darkPalette,
            0,
            dpr,
          );
          const fillRects = rec.calls.filter(
            (call) => call.op === 'fillRect',
          );
          const backing = fillRects.filter(
            (call) => call.fillStyle === darkPalette.bg,
          );
          const primary = fillRects.filter(
            (call) => call.fillStyle === darkPalette.cursorAccent,
          );
          expect(backing.length).toBeGreaterThanOrEqual(1);
          expect(primary.length).toBeGreaterThanOrEqual(1);
          expect(backing.length + primary.length).toBe(fillRects.length);

          for (const call of fillRects) {
            for (const value of call.args) {
              expect(typeof value).toBe('number');
              const scaled = (value as number) * dpr;
              expect(
                Math.abs(scaled - Math.round(scaled)),
                `cursor ${orientation} len=${length} dpr=${dpr} value=${String(value)}`,
              ).toBeLessThan(1e-8);
            }
          }
          expectPairwiseDisjoint(
            backing.map(rectFromFillRectCall),
            `cursor backing ${orientation} len=${length} dpr=${dpr}`,
          );
          expectPairwiseDisjoint(
            primary.map(rectFromFillRectCall),
            `cursor primary ${orientation} len=${length} dpr=${dpr}`,
          );
        }
      }
    }
  });

  it('paints focused range corner L-brackets as closed 6-vertex polygons, skips unfocused corners, and keeps fillRects disjoint', () => {
    const bounds: Rect = { x: 10.3, y: 20.7, width: 100.4, height: 70.2 };
    const zeroRect: Rect = { x: 0, y: 0, width: 0, height: 0 };
    const handles: HandleGeometry[] = [
      {
        kind: 'edge-top',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'pointer',
      },
      {
        kind: 'edge-bottom',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'pointer',
      },
      {
        kind: 'edge-left',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'pointer',
      },
      {
        kind: 'edge-right',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'pointer',
      },
      {
        kind: 'corner-tl',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'default',
      },
      {
        kind: 'corner-tr',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'default',
      },
      {
        kind: 'corner-bl',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'default',
      },
      {
        kind: 'corner-br',
        rect: zeroRect,
        hitRect: zeroRect,
        cursor: 'default',
      },
    ];
    const baseRange: OverlayRangeVisual = {
      bounds,
      nodeRects: [bounds],
      nodeIds: [1],
      showBoxes: false,
      handles,
      focused: true,
    };
    const camera = makeCamera({
      x: 2.3,
      y: 4.1,
      zoom: 1.25,
      viewportWidth: 800,
      viewportHeight: 600,
    });

    const isCornerLPath = (call: RecCall): boolean => {
      const path = call.path;
      if (path === undefined) return false;
      let moveTo = 0;
      let lineTo = 0;
      let closePath = 0;
      for (const cmd of path) {
        if (cmd.op === 'moveTo') moveTo++;
        else if (cmd.op === 'lineTo') lineTo++;
        else if (cmd.op === 'closePath') closePath++;
      }
      return moveTo === 1 && lineTo === 5 && closePath === 1;
    };

    for (const dpr of [1, 2]) {
      const focusedRec = new RecordingContext();
      paintOverlayRange(
        focusedRec.asContext(),
        camera,
        baseRange,
        darkPalette,
        undefined,
        undefined,
        dpr,
      );
      const fills = focusedRec.calls.filter((call) => call.op === 'fill');
      const cornerFills = fills.filter(isCornerLPath);
      expect(cornerFills).toHaveLength(4);
      for (const fill of cornerFills) {
        expect(fill.fillStyle).toBe(darkPalette.selection);
        const path = must(fill.path, 'corner L path');
        expect(path).toHaveLength(7);
        expect(path.filter((cmd) => cmd.op === 'moveTo')).toHaveLength(1);
        expect(path.filter((cmd) => cmd.op === 'lineTo')).toHaveLength(5);
        expect(path.filter((cmd) => cmd.op === 'closePath')).toHaveLength(1);
      }
      const fillRects = focusedRec.calls
        .filter((call) => call.op === 'fillRect')
        .map(rectFromFillRectCall);
      expectPairwiseDisjoint(fillRects, `focused range fillRects dpr=${dpr}`);
    }

    const unfocusedRec = new RecordingContext();
    paintOverlayRange(
      unfocusedRec.asContext(),
      camera,
      { ...baseRange, focused: false },
      darkPalette,
    );
    expect(
      unfocusedRec.calls.filter(
        (call) => call.op === 'fill' && isCornerLPath(call),
      ),
    ).toHaveLength(0);
  });

  it('insets search active highlight fill by stroke2W and strokeRect by stroke2W/2 with zero border overlap', () => {
    const camera = makeCamera({
      x: 2.3,
      y: 4.1,
      zoom: 1.25,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const active: Rect = { x: 60.3, y: 30.7, width: 50.4, height: 20.2 };
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const rec = new RecordingContext();
      paintSearchHighlights(
        rec.asContext(),
        camera,
        [],
        active,
        darkPalette,
        dpr,
      );
      const expected = snapRectEdges(
        (active.x - camera.x) * camera.zoom,
        (active.y - camera.y) * camera.zoom,
        active.width * camera.zoom,
        active.height * camera.zoom,
        dpr,
      );
      const { lineWidth: stroke2W } = strokeWidthForCssPx(2, dpr);
      const innerFill = findOrThrow(
        rec.calls,
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === darkPalette.searchActive &&
          call.globalAlpha === 0.28,
        `search active inner fill dpr=${dpr}`,
      );
      const borderStroke = findOrThrow(
        rec.calls,
        (call) =>
          call.op === 'strokeRect' &&
          call.strokeStyle === darkPalette.searchActive,
        `search active border stroke dpr=${dpr}`,
      );
      const innerArgs = innerFill.args as [number, number, number, number];
      const strokeArgs = borderStroke.args as [number, number, number, number];

      expect(innerArgs[0]).toBeCloseTo(expected.x + stroke2W, 10);
      expect(innerArgs[1]).toBeCloseTo(expected.y + stroke2W, 10);
      expect(innerArgs[2]).toBeCloseTo(
        expected.width - stroke2W * 2,
        10,
      );
      expect(innerArgs[3]).toBeCloseTo(
        expected.height - stroke2W * 2,
        10,
      );
      expect(strokeArgs[0]).toBeCloseTo(expected.x + stroke2W / 2, 10);
      expect(strokeArgs[1]).toBeCloseTo(expected.y + stroke2W / 2, 10);
      expect(strokeArgs[2]).toBeCloseTo(expected.width - stroke2W, 10);
      expect(strokeArgs[3]).toBeCloseTo(expected.height - stroke2W, 10);
      expect(borderStroke.lineWidth).toBeCloseTo(stroke2W, 10);

      // Strict inset on all four sides by stroke2W.
      expect(innerArgs[0] - expected.x).toBeCloseTo(stroke2W, 10);
      expect(innerArgs[1] - expected.y).toBeCloseTo(stroke2W, 10);
      expect(
        expected.x + expected.width - (innerArgs[0] + innerArgs[2]),
      ).toBeCloseTo(stroke2W, 10);
      expect(
        expected.y + expected.height - (innerArgs[1] + innerArgs[3]),
      ).toBeCloseTo(stroke2W, 10);

      // The border band's inner hole equals the translucent fill rect.
      const half = stroke2W / 2;
      const holeLeft = strokeArgs[0] + half;
      const holeTop = strokeArgs[1] + half;
      const holeRight = strokeArgs[0] + strokeArgs[2] - half;
      const holeBottom = strokeArgs[1] + strokeArgs[3] - half;
      expect(holeLeft).toBeCloseTo(innerArgs[0], 10);
      expect(holeTop).toBeCloseTo(innerArgs[1], 10);
      expect(holeRight).toBeCloseTo(innerArgs[0] + innerArgs[2], 10);
      expect(holeBottom).toBeCloseTo(innerArgs[1] + innerArgs[3], 10);
    }
  });

  it('batches default grid lines into one palette.border stroke and custom color lines into one stroke', () => {
    const defaultColor = 'rgba(128, 128, 128, 0.22)';
    const customColor = 'oklch(0.55 0.18 150)';
    const gridLines = [
      ...Array.from({ length: 6 }, (_, i) => ({
        x1: 20,
        y1: 20 + i * 30,
        x2: 300,
        y2: 20 + i * 30,
        color: i === 0 ? '' : defaultColor,
      })),
      { x1: 40, y1: 10, x2: 40, y2: 280, color: customColor },
      { x1: 60, y1: 10, x2: 60, y2: 280, color: customColor },
    ];
    const rec = new RecordingContext();
    paintBackgroundCanvas(
      rec.asContext(),
      makeCamera(),
      createPacket({ gridLines }),
      darkPalette,
    );
    const strokes = rec.calls.filter((call) => call.op === 'stroke');
    expect(strokes).toHaveLength(2);
    const defaultStroke = findOrThrow(
      strokes,
      (call) => call.strokeStyle === darkPalette.border,
      'batched palette.border grid stroke',
    );
    const customStroke = findOrThrow(
      strokes,
      (call) => call.strokeStyle === customColor,
      'batched custom grid stroke',
    );
    const defaultPath = must(defaultStroke.path, 'default grid path');
    const customPath = must(customStroke.path, 'custom grid path');
    expect(
      defaultPath.filter((cmd) => cmd.op === 'moveTo'),
    ).toHaveLength(6);
    expect(
      defaultPath.filter((cmd) => cmd.op === 'lineTo'),
    ).toHaveLength(6);
    expect(customPath.filter((cmd) => cmd.op === 'moveTo')).toHaveLength(2);
    expect(customPath.filter((cmd) => cmd.op === 'lineTo')).toHaveLength(2);
  });

  it('honors symmetric quotes spacing, avoids empty quote collision, and suppresses inline-editing text/quote', () => {
    expect(new TextMeasurer().getQuotesInset()).toBe(13);
    const scaledQuotes = new TextMeasurer({ fontSize: 16 }).getQuotesInset();
    expect(scaledQuotes).toBe(14);
    expect(scaledQuotes).toBeGreaterThan(13);

    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    for (const text of ['hello', 'ab\ncd', ''] as const) {
      const doc = new TestDoc();
      const id = doc.allocLeaf(text);
      doc.setRootChildren([id]);
      const reader = doc.build();
      const measurer = new TextMeasurer();
      const descriptors = new Map<NodeId, PrimitiveDescriptor>();
      descriptors.set(
        reader.rootId,
        container(reader.rootId, 'stack', [id]),
      );
      descriptors.set(id, leaf(id, text, { decor: 'quotes', hue: 'blue' }));
      const arena = computeArena(reader, descriptors, measurer, 0);
      const box = must(arena.getBox(id), `quoted box ${JSON.stringify(text)}`);
      const extras = must(
        arena.getExtras(id),
        `quoted extras ${JSON.stringify(text)}`,
      );
      const textRect = must(extras.textRect, 'quoted textRect');

      const leftMargin = textRect.x - box.rect.x;
      const rightMargin =
        box.rect.x + box.rect.width - (textRect.x + textRect.width);
      expect(leftMargin, `quotes left margin ${JSON.stringify(text)}`).toBe(13);
      expect(rightMargin, `quotes right margin ${JSON.stringify(text)}`).toBe(
        13,
      );
      expect(textRect.x).toBeGreaterThanOrEqual(box.rect.x);
      expect(textRect.x + textRect.width).toBeLessThanOrEqual(
        box.rect.x + box.rect.width,
      );
      expect(textRect.y).toBeGreaterThanOrEqual(box.rect.y);
      expect(textRect.y + textRect.height).toBeLessThanOrEqual(
        box.rect.y + box.rect.height,
      );

      const packet = compileSceneIR(arena, camera, reader, 1);
      const decor = findOrThrow(
        packet.decors,
        (item) => item.nodeId === id && item.kind === 'quotes',
        `quotes decor ${JSON.stringify(text)}`,
      );
      expect(decor.rect.x).toBe(box.rect.x);
      const lastLineEndX = must(decor.lastLineEndX, 'lastLineEndX');
      const rec = new RecordingContext();
      paintBackgroundCanvas(rec.asContext(), camera, packet, darkPalette);
      const quoteCalls = rec.calls.filter(
        (call) => call.op === 'fillText' && call.args[0] === '"',
      );
      expect(quoteCalls).toHaveLength(2);
      const opening = must(quoteCalls[0], 'opening quote');
      const closing = must(quoteCalls[1], 'closing quote');
      const openingX = opening.args[1] as number;
      const closingX = closing.args[1] as number;
      const wQuote = Math.ceil(measurer.measureLineWidth('"', true));
      const gQuote = Math.max(
        2,
        Math.round(darkPalette.fontSizePx * 0.17),
      );

      expect(openingX).toBeCloseTo(box.rect.x + 3, 10);
      expect(closingX).toBeCloseTo(
        snapFillPx(lastLineEndX + gQuote, 1),
        10,
      );
      // Symmetric 3px outer margin (opening and closing glyph edges).
      expect(
        box.rect.x + box.rect.width - (lastLineEndX + gQuote + wQuote),
      ).toBeCloseTo(3, 8);
      const renderedOuterRightMargin =
        box.rect.x + box.rect.width - (closingX + wQuote);
      expect(Math.abs(renderedOuterRightMargin - 3)).toBeLessThanOrEqual(0.51);
      if (text === '') {
        expect(openingX + wQuote).toBeLessThan(closingX);
      }
    }

    // Inline editing suppresses the text run and closing quote.
    const doc = new TestDoc();
    const strId = doc.allocLeaf('hello');
    doc.setRootChildren([strId]);
    const reader = doc.build();
    const measurer = new TextMeasurer();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [strId]),
    );
    descriptors.set(
      strId,
      leaf(strId, 'hello', { decor: 'quotes', hue: 'blue' }),
    );
    const arena = computeArena(reader, descriptors, measurer, 0);
    const editedPacket = compileSceneIR(arena, camera, reader, 2, {
      editingNodeId: strId,
    });
    expect(
      editedPacket.textRuns.some((run) => run.nodeId === strId),
    ).toBe(false);
    const editedDecor = findOrThrow(
      editedPacket.decors,
      (item) => item.nodeId === strId && item.kind === 'quotes',
      'edited quotes decor',
    );
    expect(editedDecor.hideClosingQuote).toBe(true);
    const editedRec = new RecordingContext();
    paintBackgroundCanvas(
      editedRec.asContext(),
      camera,
      editedPacket,
      darkPalette,
    );
    const editedQuotes = editedRec.calls.filter(
      (call) => call.op === 'fillText' && call.args[0] === '"',
    );
    expect(editedQuotes).toHaveLength(1);
    expect(typeof editedQuotes[0]?.args[1]).toBe('number');
  });

  it('omits only the inline-edited DataTable cell textRun while preserving its frame', () => {
    const fixture = createTableFixture();
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const targetCellId = must(fixture.cellIds[0], 'target cell id');
    const siblingCellId = must(fixture.cellIds[1], 'sibling cell id');
    const basePacket = compileSceneIR(
      fixture.arena,
      camera,
      fixture.reader,
      1,
    );
    expect(
      basePacket.textRuns.some(
        (run) => run.nodeId === targetCellId && run.colKey === 'name',
      ),
    ).toBe(true);
    expect(
      basePacket.frames.some((frame) => frame.nodeId === targetCellId),
    ).toBe(true);

    const editedPacket = compileSceneIR(
      fixture.arena,
      camera,
      fixture.reader,
      2,
      {
        editingCellKey: {
          tableId: fixture.tableId,
          rowId: fixture.row0,
          colKey: 'name',
        },
      },
    );
    expect(
      editedPacket.textRuns.some(
        (run) => run.nodeId === targetCellId && run.colKey === 'name',
      ),
    ).toBe(false);
    expect(
      editedPacket.textRuns.some(
        (run) => run.nodeId === siblingCellId && run.colKey === 'status',
      ),
    ).toBe(true);
    expect(
      editedPacket.frames.some(
        (frame) =>
          frame.nodeId === targetCellId && frame.surface === 'inline',
      ),
    ).toBe(true);
  });

  it('uses semantic DataTable getCellHue with descriptor.hue fallback', () => {
    const doc = new TestDoc();
    const row0 = doc.allocLeaf('r0');
    const row1 = doc.allocLeaf('r1');
    const cellIds = ['a', 'b', 'c', 'd'].map((text) => doc.allocLeaf(text));
    const tableId = doc.allocContainer();
    doc.setRootChildren([tableId]);
    const reader = doc.build();
    const meta: DataTableMeta = {
      columns: [
        { key: 'name', title: 'Name' },
        { key: 'status', title: 'Status' },
      ],
      rowIds: [row0, row1],
      totalRows: 2,
      maxPreviewRows: 2,
      getCellText: () => 'v',
      getCellNodeId: (rowId, colKey) => {
        const r = rowId === row0 ? 0 : 1;
        const c = colKey === 'name' ? 0 : 1;
        return cellIds[r * 2 + c];
      },
      getCellHue: (rowId, colKey) =>
        colKey === 'status'
          ? rowId === row0
            ? 'green'
            : 'purple'
          : undefined,
    };
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [tableId]),
    );
    descriptors.set(tableId, {
      nodeId: tableId,
      surface: 'none',
      decor: 'none',
      hue: 'blue',
      container: 'data-table',
      tableMeta: meta,
    });
    const arena = computeArena(reader, descriptors, new TextMeasurer(), 0);
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const packet = compileSceneIR(arena, camera, reader, 1);
    const findCellRun = (cellId: NodeId): SceneTextRun =>
      findOrThrow(
        packet.textRuns,
        (run) =>
          run.nodeId === cellId &&
          run.colKey !== undefined &&
          run.rowId !== undefined,
        `cell run ${cellId}`,
      );
    expect(findCellRun(must(cellIds[0], 'cell name0')).hue).toBe('blue');
    expect(findCellRun(must(cellIds[1], 'cell status0')).hue).toBe('green');
    expect(findCellRun(must(cellIds[2], 'cell name1')).hue).toBe('blue');
    expect(findCellRun(must(cellIds[3], 'cell status1')).hue).toBe('purple');
  });

  it('returns exact compileSceneIR textRun rects from LayoutArena.getTextRect for normal and sticky KV keys', () => {
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const doc = new TestDoc();
    const leafId = doc.allocLeaf('hello');
    doc.setRootChildren([leafId]);
    const reader = doc.build();
    const descriptors = new Map<NodeId, PrimitiveDescriptor>();
    descriptors.set(
      reader.rootId,
      container(reader.rootId, 'stack', [leafId]),
    );
    descriptors.set(
      leafId,
      leaf(leafId, 'hello', { decor: 'quotes', hue: 'blue' }),
    );
    const arena = computeArena(reader, descriptors, new TextMeasurer(), 0);
    const packet = compileSceneIR(arena, camera, reader, 1);
    const normalRun = findOrThrow(
      packet.textRuns,
      (run) => run.nodeId === leafId,
      'normal leaf run',
    );
    expect(arena.getTextRect(leafId, camera)).toEqual(normalRun.rect);

    // Sticky KV-grid key fixture.
    const kvDoc = new TestDoc();
    const key0 = kvDoc.allocLeaf('a');
    const val0 = kvDoc.allocLeaf('v');
    const key1 = kvDoc.allocLeaf('long_key_name');
    const stackRows = Array.from({ length: 10 }, (_, i) =>
      kvDoc.allocLeaf(`r${i}`),
    );
    const stackId = kvDoc.allocContainer(stackRows);
    const kvReader = kvDoc.build();
    const kvDescriptors = new Map<NodeId, PrimitiveDescriptor>();
    kvDescriptors.set(
      kvReader.rootId,
      container(kvReader.rootId, 'kv-grid', [key0, val0, key1, stackId]),
    );
    kvDescriptors.set(key0, leaf(key0));
    kvDescriptors.set(val0, leaf(val0));
    kvDescriptors.set(
      key1,
      leaf(key1, undefined, { surface: 'fill', decor: 'arrow' }),
    );
    kvDescriptors.set(
      stackId,
      container(stackId, 'stack', stackRows),
    );
    for (const rowId of stackRows) {
      kvDescriptors.set(rowId, leaf(rowId));
    }
    const kvArena = computeArena(
      kvReader,
      kvDescriptors,
      new TextMeasurer(),
      0,
    );
    const key1Box = must(kvArena.getBox(key1), 'key1 box');
    const key1Extras = must(kvArena.getExtras(key1), 'key1 extras');
    const rowTop = key1Box.rect.y;
    const rowBottom = key1Box.rect.y + key1Box.rect.height;
    const labelHeight = must(key1Extras.kvLabelHeight, 'kv label height');

    const topCamera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const topPacket = compileSceneIR(kvArena, topCamera, kvReader, 1);
    const key1TopRun = findOrThrow(
      topPacket.textRuns,
      (run) => run.nodeId === key1,
      'key1 top run',
    );
    expect(kvArena.getTextRect(key1, topCamera)).toEqual(key1TopRun.rect);
    const key0TopRun = findOrThrow(
      topPacket.textRuns,
      (run) => run.nodeId === key0,
      'key0 top run',
    );
    expect(kvArena.getTextRect(key0, topCamera)).toEqual(key0TopRun.rect);

    const midY = rowTop + 100;
    const midCamera = makeCamera({
      x: 0,
      y: midY,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const midPacket = compileSceneIR(kvArena, midCamera, kvReader, 2);
    const key1MidRun = findOrThrow(
      midPacket.textRuns,
      (run) => run.nodeId === key1,
      'key1 mid run',
    );
    expect(key1MidRun.isSticky).toBe(true);
    expect(key1MidRun.rect.y).toBe(midY);
    expect(kvArena.getTextRect(key1, midCamera)).toEqual(key1MidRun.rect);

    const bottomCamera = makeCamera({
      x: 0,
      y: rowBottom,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const bottomPacket = compileSceneIR(kvArena, bottomCamera, kvReader, 3);
    const key1BottomRun = findOrThrow(
      bottomPacket.textRuns,
      (run) => run.nodeId === key1,
      'key1 bottom run',
    );
    expect(key1BottomRun.isSticky).toBe(true);
    expect(key1BottomRun.rect.y).toBe(rowBottom - labelHeight);
    expect(kvArena.getTextRect(key1, bottomCamera)).toEqual(
      key1BottomRun.rect,
    );
  });

  it('replaces default borders with a single diagnostic stroke and guards extra blue fill borders with hasWidget', () => {
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const diagnosticErrorStroke = 'oklch(0.66 0.22 25)';
    const cases: Array<{
      readonly label: string;
      readonly frame: SceneFrameRect;
      readonly forbiddenStroke?: string;
    }> = [
      {
        label: 'code',
        frame: {
          nodeId: 1,
          rect: { x: 10, y: 10, width: 100, height: 30 },
          surface: 'code',
          hue: 'green',
          diagnosticSeverity: 'error',
        },
        forbiddenStroke: darkPalette.border,
      },
      {
        label: 'badge',
        frame: {
          nodeId: 2,
          rect: { x: 10, y: 10, width: 100, height: 30 },
          surface: 'badge',
          hue: 'blue',
          diagnosticSeverity: 'error',
        },
        forbiddenStroke: darkPalette.resolveHue('blue').stroke,
      },
      {
        label: 'placeholder',
        frame: {
          nodeId: 3,
          rect: { x: 10, y: 10, width: 100, height: 30 },
          surface: 'placeholder',
          hue: 'green',
          diagnosticSeverity: 'error',
        },
        forbiddenStroke: darkPalette.resolveHue('green').stroke,
      },
      {
        label: 'isCollapsedChip',
        frame: {
          nodeId: 4,
          rect: { x: 10, y: 10, width: 100, height: 30 },
          surface: 'fill',
          hue: 'blue',
          isCollapsedChip: true,
          diagnosticSeverity: 'error',
        },
        forbiddenStroke: darkPalette.resolveHue('blue').stroke,
      },
      {
        label: 'fill+blue',
        frame: {
          nodeId: 5,
          rect: { x: 10, y: 10, width: 100, height: 30 },
          surface: 'fill',
          hue: 'blue',
          diagnosticSeverity: 'error',
        },
        forbiddenStroke: darkPalette.resolveHue('blue').stroke,
      },
    ];

    for (const entry of cases) {
      const rec = new RecordingContext();
      paintBackgroundCanvas(
        rec.asContext(),
        camera,
        createPacket({ frames: [entry.frame] }),
        darkPalette,
      );
      const strokeRects = rec.calls.filter(
        (call) => call.op === 'strokeRect',
      );
      expect(
        strokeRects,
        `${entry.label} diagnostic strokeRect count`,
      ).toHaveLength(1);
      expect(strokeRects[0]?.strokeStyle).toBe(diagnosticErrorStroke);
      if (entry.forbiddenStroke !== undefined) {
        expect(
          strokeRects.some(
            (call) => call.strokeStyle === entry.forbiddenStroke,
          ),
          `${entry.label} must not stack default border`,
        ).toBe(false);
      }
      if (entry.label === 'placeholder') {
        expect(
          rec.calls.some((call) => call.op === 'setLineDash'),
        ).toBe(false);
      }
      if (entry.label === 'isCollapsedChip') {
        const strokes = rec.calls.filter((call) => call.op === 'stroke');
        const divider = findOrThrow(
          strokes,
          (call) =>
            call.path?.length === 2 &&
            call.path[0]?.op === 'moveTo' &&
            call.path[1]?.op === 'lineTo',
          'collapsed chip divider',
        );
        expect(divider.strokeStyle).toBe(darkPalette.border);
      } else if (entry.label !== 'code') {
        expect(
          rec.calls.filter((call) => call.op === 'stroke'),
          `${entry.label} default stroke calls`,
        ).toHaveLength(0);
      }
    }

    const blue = darkPalette.resolveHue('blue');
    const baseFrame: SceneFrameRect = {
      nodeId: 10,
      rect: { x: 10, y: 10, width: 120, height: 30 },
      surface: 'fill',
      hue: 'blue',
    };
    const guardedRec = new RecordingContext();
    paintBackgroundCanvas(
      guardedRec.asContext(),
      camera,
      createPacket({ frames: [{ ...baseFrame, hasWidget: true }] }),
      darkPalette,
    );
    expect(
      guardedRec.calls.filter((call) => call.op === 'strokeRect'),
    ).toHaveLength(0);
    expect(
      guardedRec.calls.filter((call) => call.op === 'stroke'),
    ).toHaveLength(0);

    const controlRec = new RecordingContext();
    paintBackgroundCanvas(
      controlRec.asContext(),
      camera,
      createPacket({ frames: [baseFrame] }),
      darkPalette,
    );
    const controlStrokes = controlRec.calls.filter(
      (call) => call.op === 'strokeRect',
    );
    expect(controlStrokes).toHaveLength(1);
    expect(controlStrokes[0]?.strokeStyle).toBe(blue.stroke);
  });

  it('sets bracket/chevron miter geometry and permissive bevel aliases', () => {
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    const decorPacket = (
      kind: 'abracket' | 'cbracket' | 'fold-chevron',
    ): SceneIRPacket =>
      createPacket({
        decors: [
          {
            nodeId: 1,
            kind,
            rect: { x: 20, y: 30, width: 100, height: 40 },
            hue: 'blue',
          },
        ],
      });

    const abracketRec = new RecordingContext();
    paintBackgroundCanvas(
      abracketRec.asContext(),
      camera,
      decorPacket('abracket'),
      darkPalette,
    );
    const abracketStroke = findOrThrow(
      abracketRec.calls,
      (call) => call.op === 'stroke',
      'abracket stroke',
    );
    expect(abracketStroke.lineJoin).toBe('bevel');
    expect(abracketStroke.miterLimit).toBe(2);
    expect(abracketStroke.lineCap).toBe('square');

    const cbracketRec = new RecordingContext();
    paintBackgroundCanvas(
      cbracketRec.asContext(),
      camera,
      decorPacket('cbracket'),
      darkPalette,
    );
    const cbracketStroke = findOrThrow(
      cbracketRec.calls,
      (call) => call.op === 'stroke',
      'cbracket stroke',
    );
    const quadratics = must(
      cbracketStroke.path,
      'cbracket path',
    ).filter((cmd) => cmd.op === 'quadraticCurveTo');
    expect(quadratics).toHaveLength(8);
    const controlYsByControlX = new Map<number, number[]>();
    for (const cmd of quadratics) {
      const controlX = cmd.args[0] as number;
      const controlY = cmd.args[1] as number;
      const list = controlYsByControlX.get(controlX) ?? [];
      list.push(controlY);
      controlYsByControlX.set(controlX, list);
    }
    expect(controlYsByControlX.size).toBe(2);
    for (const ys of controlYsByControlX.values()) {
      expect(ys).toHaveLength(4);
      const sorted = [...ys].sort((a, b) => a - b);
      const midSeparation = (sorted[2] ?? 0) - (sorted[1] ?? 0);
      expect(midSeparation).toBeGreaterThanOrEqual(1 - 1e-9);
    }

    const chevronRec = new RecordingContext();
    paintBackgroundCanvas(
      chevronRec.asContext(),
      camera,
      decorPacket('fold-chevron'),
      darkPalette,
    );
    const chevronStroke = findOrThrow(
      chevronRec.calls,
      (call) => call.op === 'stroke',
      'fold-chevron stroke',
    );
    expect(chevronStroke.lineWidth).toBe(strokeWidthForCssPx(1, 1).lineWidth);
    expect(chevronStroke.lineCap).toBe('square');
    expect(chevronStroke.lineJoin).toBe('miter');
  });

  it('renders sharp 0px collapsed-table SVG geometry with stroke-width 1', () => {
    const doc = new FakeDocument();
    const containerEl = doc.createElement('div');
    const pool = new FlatDomPool(asElement(containerEl));
    pool.sync(
      makeCamera({
        x: 0,
        y: 0,
        zoom: 1,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
      {
        textRuns: [
          {
            nodeId: 1,
            rect: { x: 10, y: 20, width: 120, height: 18 },
            text: '⊞ 3×2',
            hue: 'blue',
            mono: true,
            align: 'left',
            multiline: false,
            isCollapsedChip: true,
            collapsedPreview: '3×2 preview',
          },
        ],
        widgetSlots: [],
      },
      darkPalette,
    );
    const leafEl = must(containerEl.children[0], 'collapsed table leaf');
    const summaryEl = must(leafEl.children[0], 'collapsed table summary');
    const svg = findOrThrow(
      summaryEl.children,
      (child) => child.tagName === 'SVG',
      'collapsed table svg',
    );
    const rectEl = findOrThrow(
      svg.children,
      (child) => child.tagName === 'RECT',
      'collapsed table rect',
    );
    const pathEl = findOrThrow(
      svg.children,
      (child) => child.tagName === 'PATH',
      'collapsed table path',
    );
    expect(rectEl.getAttribute('rx')).toBe('0');
    expect(rectEl.getAttribute('stroke-width')).toBe('1');
    expect(rectEl.getAttribute('x')).toBe('0.5');
    expect(rectEl.getAttribute('y')).toBe('0.5');
    expect(rectEl.getAttribute('width')).toBe('9');
    expect(rectEl.getAttribute('height')).toBe('9');
    expect(pathEl.getAttribute('stroke-width')).toBe('1');
    expect(pathEl.getAttribute('d')).toBe('M0.5 4H9.5M4 4V9.5');
    pool.dispose();
  });

  it('keeps tokens.css aligned with the 0px radius, crisp light OKLCH ladder, and red error token', () => {
    const css = readFileSync(
      new URL('../src/theme/tokens.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain('--tt-radius: 0px');
    expect(css).not.toContain(":root[data-theme='light']");
    expect(css).toContain("[data-theme='light']");
    for (const token of [
      'oklch(0.985 0 0)',
      'oklch(0.945 0 0)',
      'oklch(0.995 0 0)',
      'oklch(0.78 0 0)',
      'oklch(0.58 0 0)',
      'oklch(0.22 0 0)',
      'oklch(0.10 0 0)',
      'oklch(0.45 0 0)',
      'oklch(0.48 0.17 250)',
      'oklch(0.46 0.19 250)',
    ]) {
      expect(css, `tokens.css missing ${token}`).toContain(token);
    }
    expect(css).toMatch(
      /\.tt-dom-leaf\.tt-error\s*\{[^}]*color:\s*var\(--tt-hue-red-fg\)/s,
    );
  });
});
