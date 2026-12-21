import { describe, expect, it, vi } from 'vitest';
import type { DocReader } from '@typetree/core';
import type {
  BuiltinHueName,
  ColorSpec,
  CustomPainter,
  DomSlotDescriptor,
  FrameBudgetSample,
  FrameCamera,
  FrameDecorKind,
  FrameSurface,
  IRenderer,
  OverlayCursorVisual,
  OverlayRangeVisual,
  OverlayState,
  PrimitiveDescriptor,
  Rect,
  SceneFrameRect,
  SceneIRPacket,
  SceneTextRun,
  Size,
  ThemePaletteSnapshot,
} from '../src/contracts.js';
import { LayoutArena } from '../src/layout/arena.js';
import { compileSceneIR } from '../src/layout/scene-compiler.js';
import {
  BUILTIN_HUE_SPECS,
  DARK_THEME_PALETTE,
  LIGHT_THEME_PALETTE,
  createThemePalette,
} from '../src/theme/palette.js';
import { ViewportLayoutController, type ComputedFrame } from '../src/viewport/clock.js';
import {
  quantizeZoomForDeviceGrid,
  snapCameraToDevicePixels,
  snapFillPx,
  snapGutterFrameEdges,
  strokeWidthForCssPx,
} from '../src/render/pixel-snap.js';
import {
  CIRCUIT_BREAKER_THRESHOLD,
  isPainterCircuitBroken,
  paintBackgroundCanvas,
  resetPainterCircuitBreaker,
} from '../src/render/bg-canvas.js';
import { FlatDomPool, MAX_ACTIVE_DOM } from '../src/render/dom-pool.js';
import {
  HybridRenderer,
  type OverlayPainterHooks,
} from '../src/render/hybrid-renderer.js';

// ---------------------------------------------------------------------------
// Lightweight In-File DOM, Canvas2D & Event Mocks (no external DOM library)
// ---------------------------------------------------------------------------

interface MockPathCommand {
  readonly op: string;
  readonly args: readonly number[];
}

interface MockCall {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly font: string;
  readonly textAlign: string;
  readonly textBaseline: string;
  readonly path?: readonly MockPathCommand[];
}

class RecordingContext {
  calls: MockCall[] = [];
  saveCount = 0;
  restoreCount = 0;
  depth = 0;
  clipCount = 0;

  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  globalAlpha = 1;
  font = '';
  textAlign: string = 'left';
  textBaseline: string = 'alphabetic';
  shadowBlur = 0;
  shadowColor = '';
  shadowOffsetX = 0;
  shadowOffsetY = 0;

  private currentPath: MockPathCommand[] = [];

  private push(
    op: string,
    args: readonly unknown[],
    path?: readonly MockPathCommand[],
  ): void {
    const call: MockCall = {
      op,
      args,
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      font: this.font,
      textAlign: this.textAlign,
      textBaseline: this.textBaseline,
      ...(path !== undefined ? { path } : {}),
    };
    this.calls.push(call);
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
    this.clipCount += 1;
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
    this.push('fillText', [text, x, y]);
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
}

interface MockRecorder {
  readonly rec: RecordingContext;
  readonly ctx: CanvasRenderingContext2D;
}

function createMockRecorder(): MockRecorder {
  const rec = new RecordingContext();
  return { rec, ctx: rec as unknown as CanvasRenderingContext2D };
}

class MockDocument {
  adoptedStyleSheets: CSSStyleSheet[] = [];

  createElement(tagName: string): MockElement {
    if (tagName.toLowerCase() === 'canvas') {
      return new MockCanvasElement(tagName, this);
    }
    return new MockElement(tagName, this);
  }
}

class MockElement {
  readonly tagName: string;
  readonly ownerDocument: MockDocument | null;
  className = '';
  readonly style: Record<string, string> = {};
  readonly classes = new Set<string>();
  readonly classList: { add(name: string): void };
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  textContent = '';
  clientWidth = 0;
  clientHeight = 0;
  readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  readonly capturedPointers = new Set<number>();
  rect = { left: 0, top: 0, width: 0, height: 0 };
  replaceChildrenCalls = 0;

  constructor(tagName: string, ownerDocument: MockDocument | null) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = {
      add: (name: string): void => {
        this.classes.add(name);
      },
    };
  }

  appendChild<T extends MockElement>(child: T): T {
    if (child.parentNode !== null) {
      const index = child.parentNode.children.indexOf(child);
      if (index >= 0) child.parentNode.children.splice(index, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const index = this.children.indexOf(child);
    if (index < 0) throw new Error('Child not found');
    this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  replaceChildren(...nodes: MockElement[]): void {
    this.replaceChildrenCalls += 1;
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }

  remove(): void {
    const parent = this.parentNode;
    if (parent !== null) parent.removeChild(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }

  getRootNode(): unknown {
    return this.ownerDocument;
  }

  getBoundingClientRect(): unknown {
    return {
      left: this.rect.left,
      top: this.rect.top,
      width: this.rect.width,
      height: this.rect.height,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
      x: this.rect.left,
      y: this.rect.top,
      toJSON: (): Record<string, number> => ({ ...this.rect }),
    };
  }

  setPointerCapture(pointerId: number): void {
    this.capturedPointers.add(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this.capturedPointers.delete(pointerId);
  }
}

class MockCanvasElement extends MockElement {
  readonly recorder: RecordingContext;
  readonly ctx: CanvasRenderingContext2D;
  width = 0;
  height = 0;

  constructor(tagName: string, ownerDocument: MockDocument | null) {
    super(tagName, ownerDocument);
    const recorder = createMockRecorder();
    this.recorder = recorder.rec;
    this.ctx = recorder.ctx;
  }

  getContext(contextId: string): CanvasRenderingContext2D | null {
    return contextId === '2d' ? this.ctx : null;
  }
}

function asElement(el: MockElement): HTMLElement {
  return el as unknown as HTMLElement;
}

function createHost(
  width = 400,
  height = 300,
): { doc: MockDocument; host: MockElement } {
  const doc = new MockDocument();
  const host = doc.createElement('div');
  host.clientWidth = width;
  host.clientHeight = height;
  host.rect = { left: 0, top: 0, width, height };
  return { doc, host };
}

const defaultPalette: ThemePaletteSnapshot = createThemePalette('dark');
const lightPalette: ThemePaletteSnapshot = createThemePalette('light');
const emptyReader = {} as unknown as DocReader;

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
// 1. OKLCH Palette
// ---------------------------------------------------------------------------

describe('OKLCH palette', () => {
  it('exposes all 7 frozen builtin hue specs with expected hues', () => {
    const expected: Record<BuiltinHueName, { hue: number; sat: number }> = {
      neutral: { hue: 0, sat: 0 },
      cyan: { hue: 195, sat: 1 },
      blue: { hue: 240, sat: 1 },
      green: { hue: 148, sat: 1 },
      amber: { hue: 82, sat: 1 },
      purple: { hue: 305, sat: 1 },
      red: { hue: 25, sat: 1 },
    };

    expect(Object.isFrozen(BUILTIN_HUE_SPECS)).toBe(true);
    expect(Object.keys(BUILTIN_HUE_SPECS).sort()).toEqual(
      Object.keys(expected).sort(),
    );

    for (const name of Object.keys(expected) as BuiltinHueName[]) {
      const spec = BUILTIN_HUE_SPECS[name];
      expect(spec.hue).toBe(expected[name].hue);
      expect(spec.sat).toBe(expected[name].sat);
      expect(Object.isFrozen(spec)).toBe(true);
    }
  });

  it('uses exact dark and light OKLCH lightness ladders with radius 0', () => {
    const dark = createThemePalette('dark');
    expect(Object.isFrozen(dark)).toBe(true);
    expect(dark.mode).toBe('dark');
    expect(dark.bg).toBe('oklch(0.22 0 0)');
    expect(dark.bgSunken).toBe('oklch(0.19 0 0)');
    expect(dark.bgElevated).toBe('oklch(0.25 0 0)');
    expect(dark.fg).toBe('oklch(0.78 0 0)');
    expect(dark.radius).toBe(0);

    const light = createThemePalette('light');
    expect(Object.isFrozen(light)).toBe(true);
    expect(light.mode).toBe('light');
    expect(light.bg).toBe('oklch(0.985 0 0)');
    expect(light.bgSunken).toBe('oklch(0.945 0 0)');
    expect(light.bgElevated).toBe('oklch(0.995 0 0)');
    expect(light.fg).toBe('oklch(0.22 0 0)');
    expect(light.fgBright).toBe('oklch(0.10 0 0)');
    expect(light.fgMuted).toBe('oklch(0.45 0 0)');
    expect(light.border).toBe('oklch(0.78 0 0)');
    expect(light.borderStrong).toBe('oklch(0.58 0 0)');
    expect(light.selection).toBe('oklch(0.48 0.17 250)');
    expect(light.cursorAccent).toBe('oklch(0.46 0.19 250)');
    expect(light.radius).toBe(0);

    expect(DARK_THEME_PALETTE.mode).toBe('dark');
    expect(DARK_THEME_PALETTE.radius).toBe(0);
    expect(DARK_THEME_PALETTE.bg).toBe('oklch(0.22 0 0)');
    expect(DARK_THEME_PALETTE.fg).toBe('oklch(0.78 0 0)');
    expect(LIGHT_THEME_PALETTE.mode).toBe('light');
    expect(LIGHT_THEME_PALETTE.radius).toBe(0);
    expect(LIGHT_THEME_PALETTE.bg).toBe('oklch(0.985 0 0)');
    expect(LIGHT_THEME_PALETTE.bgSunken).toBe('oklch(0.945 0 0)');
    expect(LIGHT_THEME_PALETTE.bgElevated).toBe('oklch(0.995 0 0)');
    expect(LIGHT_THEME_PALETTE.fg).toBe('oklch(0.22 0 0)');
    expect(LIGHT_THEME_PALETTE.fgBright).toBe('oklch(0.10 0 0)');
    expect(LIGHT_THEME_PALETTE.fgMuted).toBe('oklch(0.45 0 0)');
    expect(LIGHT_THEME_PALETTE.border).toBe('oklch(0.78 0 0)');
    expect(LIGHT_THEME_PALETTE.borderStrong).toBe('oklch(0.58 0 0)');
    expect(LIGHT_THEME_PALETTE.selection).toBe('oklch(0.48 0.17 250)');
    expect(LIGHT_THEME_PALETTE.cursorAccent).toBe('oklch(0.46 0.19 250)');
  });

  it('resolveHue returns valid memoized frozen OKLCH colors and keeps neutral chroma 0', () => {
    for (const palette of [defaultPalette, lightPalette]) {
      for (const hue of ['neutral', 'cyan', 'blue', 'green', 'amber', 'purple', 'red']) {
        const colors = palette.resolveHue(hue);
        expect(colors.fg).toMatch(/^oklch\(/);
        expect(colors.bg).toMatch(/^oklch\(/);
        expect(colors.stroke).toMatch(/^oklch\(/);
        expect(colors.fill).toMatch(/^oklch\(/);
        expect(Object.isFrozen(colors)).toBe(true);

        const again = palette.resolveHue(hue);
        expect(again).toBe(colors);
      }

      const neutral = palette.resolveHue('neutral');
      expect(neutral.fg).toContain(' 0 0');
      expect(neutral.bg).toContain(' 0 0');
      expect(neutral.stroke).toContain(' 0 0');
      expect(neutral.fill).toContain(' 0 0');
    }
  });

  it('supports custom hue registration, overrides, snapshot isolation and safe fallbacks', () => {
    const customHues = new Map<string, ColorSpec>([
      ['plasma', { hue: 310, sat: 1.4, lum: 1.1 }],
      ['blue', { hue: 120, sat: 0 }],
    ]);
    const palette = createThemePalette('dark', customHues);
    const plasma = palette.resolveHue('plasma');
    const overriddenBlue = palette.resolveHue('blue');
    const defaultPaletteBlue = defaultPalette.resolveHue('blue');
    expect(plasma).not.toEqual(palette.resolveHue('neutral'));
    expect(overriddenBlue).not.toEqual(defaultPaletteBlue);
    expect(overriddenBlue.fg).toContain(' 0 0');

    // Mutating the caller's map after snapshot creation must not leak in.
    customHues.set('late-hue', { hue: 10, sat: 1, lum: 1 });
    customHues.set('plasma', { hue: 10, sat: 1, lum: 1 });
    expect(palette.resolveHue('plasma')).toBe(plasma);
    expect(palette.resolveHue('late-hue')).toEqual(palette.resolveHue('neutral'));

    // Unknown hues and prototype keys fall back to neutral without throwing.
    const neutral = palette.resolveHue('neutral');
    for (const key of [
      'does-not-exist',
      '__proto__',
      'constructor',
      'toString',
      'prototype',
    ]) {
      expect(palette.resolveHue(key)).toEqual(neutral);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. ViewportLayoutController
// ---------------------------------------------------------------------------

interface ClockRendererMock {
  readonly renderer: IRenderer & { getDomPoolActiveCount(): number };
  readonly resizes: Array<[number, number, number]>;
  readonly commits: Array<{
    readonly camera: FrameCamera;
    readonly packet: SceneIRPacket;
    readonly overlay: OverlayState;
    readonly palette: ThemePaletteSnapshot;
    readonly reader: DocReader | undefined;
  }>;
}

function createClockRenderer(
  activeCount = 0,
  onCommit?: (packet: SceneIRPacket) => void,
): ClockRendererMock {
  const resizes: Array<[number, number, number]> = [];
  const commits: ClockRendererMock['commits'] = [];
  const renderer: IRenderer & { getDomPoolActiveCount(): number } = {
    id: 'mock-clock-renderer',
    attach: (): void => {},
    resize: (width: number, height: number, dpr: number): void => {
      resizes.push([width, height, dpr]);
    },
    commitFrame: (
      camera: FrameCamera,
      packet: SceneIRPacket,
      overlay: OverlayState,
      palette: ThemePaletteSnapshot,
      reader?: DocReader,
    ): void => {
      commits.push({ camera, packet, overlay, palette, reader });
      onCommit?.(packet);
    },
    detach: (): void => {},
    getDomPoolActiveCount: (): number => activeCount,
  };
  return { renderer, resizes, commits };
}

function createScrollController(
  initialCamera: Partial<FrameCamera>,
  contentSize: Size,
): { controller: ViewportLayoutController; getCameraChanges(): number } {
  const { renderer } = createClockRenderer();
  let cameraChanges = 0;
  const controller = new ViewportLayoutController({
    renderer,
    initialCamera,
    requestFrame: (): number => 0,
    cancelFrame: (): void => {},
    onComputeFrame: (): ComputedFrame => ({
      packet: createPacket({
        contentSize,
      }),
      overlay: createEmptyOverlay(),
      palette: defaultPalette,
    }),
    onCameraChange: (): void => {
      cameraChanges += 1;
    },
  });
  controller.setContentSize(contentSize);
  return { controller, getCameraChanges: () => cameraChanges };
}

describe('ViewportLayoutController', () => {
  it('executes the three-phase single-clock pipeline in-order with zero frame lag', () => {
    const trace: string[] = [];
    let computeCalls = 0;
    const rafCallbacks: FrameRequestCallback[] = [];
    const { renderer, commits } = createClockRenderer(0, () => {
      trace.push('commit');
    });

    let controller!: ViewportLayoutController;
    controller = new ViewportLayoutController({
      renderer,
      initialCamera: { viewportWidth: 400, viewportHeight: 300 },
      requestFrame: (cb: FrameRequestCallback): number => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      },
      cancelFrame: (): void => {},
      onComputeFrame: (): ComputedFrame => {
        computeCalls += 1;
        trace.push(`compute:${computeCalls}`);
        if (computeCalls === 1) {
          controller.scheduleMeasure((): void => {
            trace.push('measure');
            controller.markDirty();
          });
          controller.scheduleMutate((): void => {
            trace.push('mutate');
          });
        }
        return {
          packet: createPacket({ rev: computeCalls }),
          overlay: createEmptyOverlay(),
          palette: defaultPalette,
        };
      },
    });

    controller.markDirty();
    expect(rafCallbacks).toHaveLength(1);
    const flush = rafCallbacks.shift();
    expect(flush).toBeDefined();
    if (flush === undefined) throw new Error('Missing animation frame callback');
    flush(0);

    expect(trace).toEqual([
      'compute:1',
      'measure',
      'compute:2',
      'mutate',
      'commit',
    ]);
    expect(computeCalls).toBe(2);
    expect(commits).toHaveLength(1);
    expect(commits[0]?.packet.rev).toBe(2);
    expect(rafCallbacks).toHaveLength(0);
  });

  it('ensureVisible handles no-ops, padded scrolling, clamping, oversized rects and zoom', () => {
    // Already visible: no camera change.
    {
      const { controller, getCameraChanges } = createScrollController(
        { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
        { width: 1000, height: 1000 },
      );
      controller.ensureVisible({ x: 100, y: 100, width: 100, height: 50 }, 16);
      expect(controller.getCamera()).toMatchObject({ x: 0, y: 0 });
      expect(getCameraChanges()).toBe(0);
    }

    // Scrolls down/right with padding.
    {
      const { controller } = createScrollController(
        { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
        { width: 1000, height: 1000 },
      );
      controller.ensureVisible({ x: 700, y: 750, width: 60, height: 30 }, 16);
      expect(controller.getCamera()).toMatchObject({ x: 376, y: 496 });
    }

    // Clamps to contentSize - viewport / zoom.
    {
      const { controller } = createScrollController(
        { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
        { width: 1000, height: 1000 },
      );
      controller.ensureVisible({ x: 980, y: 990, width: 100, height: 100 }, 16);
      expect(controller.getCamera()).toMatchObject({ x: 600, y: 700 });
    }

    // Scrolls up/left and clamps to >= 0.
    {
      const { controller } = createScrollController(
        { x: 300, y: 400, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
        { width: 1000, height: 1000 },
      );
      controller.ensureVisible({ x: 5, y: 5, width: 40, height: 20 }, 16);
      expect(controller.getCamera()).toMatchObject({ x: 0, y: 0 });
    }

    // Oversized rect aligns start edge with padding.
    {
      const { controller } = createScrollController(
        { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
        { width: 1000, height: 1000 },
      );
      controller.ensureVisible({ x: 120, y: 110, width: 500, height: 400 }, 16);
      expect(controller.getCamera()).toMatchObject({ x: 104, y: 94 });
    }

    // Works under zoom = 2 (world viewport is 200 x 150, pad scales to 8 world px).
    {
      const { controller } = createScrollController(
        { x: 0, y: 0, zoom: 2, viewportWidth: 400, viewportHeight: 300 },
        { width: 1000, height: 1000 },
      );
      controller.ensureVisible({ x: 180, y: 130, width: 30, height: 20 }, 16);
      expect(controller.getCamera()).toMatchObject({ x: 18, y: 8, zoom: 2 });
    }
  });

  it('handles native wheel scrolling, shift horizontal scroll, ctrl pinch zoom and middle-button pan', () => {
    const { host } = createHost(400, 300);
    host.rect = { left: 10, top: 20, width: 400, height: 300 };
    host.style.cursor = '';
    const { renderer } = createClockRenderer();
    const controller = new ViewportLayoutController({
      renderer,
      initialCamera: { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
      requestFrame: (): number => 0,
      cancelFrame: (): void => {},
      onComputeFrame: (): ComputedFrame => ({
        packet: createPacket({ contentSize: { width: 2000, height: 2000 } }),
        overlay: createEmptyOverlay(),
        palette: defaultPalette,
      }),
    });

    controller.attach(asElement(host));

    // Normal wheel scroll.
    const preventNormal = vi.fn();
    host.dispatch('wheel', {
      deltaX: 10,
      deltaY: 40,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      clientX: 0,
      clientY: 0,
      preventDefault: preventNormal,
    });
    expect(controller.getCamera()).toMatchObject({ x: 10, y: 40 });
    expect(preventNormal).toHaveBeenCalledTimes(1);

    // Shift wheel horizontal scroll.
    controller.scrollTo(0, 0);
    const preventShift = vi.fn();
    host.dispatch('wheel', {
      deltaX: 0,
      deltaY: 30,
      deltaMode: 0,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      clientX: 0,
      clientY: 0,
      preventDefault: preventShift,
    });
    expect(controller.getCamera()).toMatchObject({ x: 30, y: 0 });
    expect(preventShift).toHaveBeenCalledTimes(1);

    // Middle-button drag panning (button === 1).
    controller.scrollTo(0, 0);
    const preventDown = vi.fn();
    host.dispatch('pointerdown', {
      button: 1,
      pointerId: 7,
      clientX: 200,
      clientY: 150,
      preventDefault: preventDown,
    });
    expect(host.style.cursor).toBe('grabbing');
    expect(host.capturedPointers.has(7)).toBe(true);
    host.dispatch('pointermove', {
      pointerId: 7,
      clientX: 170,
      clientY: 120,
    });
    expect(controller.getCamera()).toMatchObject({ x: 30, y: 30 });
    host.dispatch('pointerup', { pointerId: 7 });
    expect(host.style.cursor).toBe('');
    expect(host.capturedPointers.has(7)).toBe(false);
    expect(preventDown).toHaveBeenCalledTimes(1);

    // Ctrl pinch-zoom anchored under the cursor.
    controller.scrollTo(0, 0);
    const preventZoom = vi.fn();
    host.dispatch('wheel', {
      deltaX: 0,
      deltaY: -100,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: true,
      metaKey: false,
      clientX: 110,
      clientY: 70,
      preventDefault: preventZoom,
    });
    const expectedZoom = Math.exp(100 * 0.0015);
    const zoomed = controller.getCamera();
    expect(zoomed.zoom).toBeCloseTo(expectedZoom, 6);
    expect(zoomed.x).toBeCloseTo(100 - 100 / expectedZoom, 6);
    expect(zoomed.y).toBeCloseTo(50 - 50 / expectedZoom, 6);
    expect(preventZoom).toHaveBeenCalledTimes(1);

    controller.detach();
  });

  it('ResizeObserver updates viewport camera, calls renderer.resize and flushes immediately', (): void => {
    class MockResizeObserver {
      static instances: MockResizeObserver[] = [];
      readonly observed: MockElement[] = [];
      disconnected = false;
      private readonly callback: (entries: unknown[]) => void;

      constructor(callback: (entries: unknown[]) => void) {
        this.callback = callback;
        MockResizeObserver.instances.push(this);
      }

      observe(target: MockElement): void {
        this.observed.push(target);
      }

      disconnect(): void {
        this.disconnected = true;
      }

      trigger(width: number, height: number): void {
        this.callback([{ contentRect: { width, height } }]);
      }
    }

    const globalScope = globalThis as unknown as { ResizeObserver?: unknown };
    const previous = globalScope.ResizeObserver;
    MockResizeObserver.instances = [];
    globalScope.ResizeObserver = MockResizeObserver;

    try {
      const { host } = createHost(400, 300);
      const { renderer, resizes, commits } = createClockRenderer();
      const controller = new ViewportLayoutController({
        renderer,
        initialCamera: { viewportWidth: 400, viewportHeight: 300 },
        requestFrame: (): number => 0,
        cancelFrame: (): void => {},
        onComputeFrame: (): ComputedFrame => ({
          packet: createPacket({ contentSize: { width: 1200, height: 1200 } }),
          overlay: createEmptyOverlay(),
          palette: defaultPalette,
        }),
      });

      controller.attach(asElement(host));
      const observer = MockResizeObserver.instances[0];
      expect(observer).toBeDefined();
      if (observer === undefined) throw new Error('ResizeObserver was not created');
      expect(observer.observed[0]).toBe(host);

      resizes.length = 0;
      commits.length = 0;

      observer.trigger(640, 480);

      expect(controller.getCamera().viewportWidth).toBe(640);
      expect(controller.getCamera().viewportHeight).toBe(480);
      expect(resizes).toEqual([[640, 480, 1]]);
      expect(commits).toHaveLength(1);

      controller.detach();
      expect(observer.disconnected).toBe(true);
    } finally {
      if (previous === undefined) {
        delete globalScope.ResizeObserver;
      } else {
        globalScope.ResizeObserver = previous;
      }
    }
  });

  it('aggregates plugin timings and reports FrameBudgetSample to the profiler', () => {
    const samples: FrameBudgetSample[] = [];
    const { renderer } = createClockRenderer(42);
    const controller = new ViewportLayoutController({
      renderer,
      initialCamera: { viewportWidth: 400, viewportHeight: 300 },
      requestFrame: (): number => 0,
      cancelFrame: (): void => {},
      onComputeFrame: (): ComputedFrame => ({
        packet: createPacket(),
        overlay: createEmptyOverlay(),
        palette: defaultPalette,
      }),
    });
    controller.setProfiler({
      onFrame: (sample: FrameBudgetSample): void => {
        samples.push(sample);
      },
    });

    controller.pluginProfiler.onPhase('plugin-a', 'dispatch', 3.5);
    controller.pluginProfiler.onPhase('plugin-b', 'dispatch', 2);
    controller.pluginProfiler.onPhase('plugin-a', 'recompose', 1.5);

    controller.flushNow();

    expect(samples).toHaveLength(1);
    const sample = samples[0];
    expect(sample).toBeDefined();
    if (sample === undefined) throw new Error('Missing frame sample');
    expect(sample.domPoolActive).toBe(42);
    expect(sample.slowPluginId).toBe('plugin-a');
    expect(sample.slowPluginMs).toBe(5);
    expect(sample.frameMs).toBeGreaterThanOrEqual(0);
    expect(sample.layoutMs).toBeGreaterThanOrEqual(0);
    expect(sample.paintMs).toBeGreaterThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------
// 3. paintBackgroundCanvas
// ---------------------------------------------------------------------------

function isHalfPixel(value: number): boolean {
  return Math.abs(value - Math.floor(value) - 0.5) < 1e-6;
}

describe('paintBackgroundCanvas', () => {
  it('paints all FrameSurface kinds plus header and ghost layers with snapped strokes and shadowBlur 0', () => {
    const surfaces: readonly FrameSurface[] = [
      'inline',
      'fill',
      'bg',
      'code',
      'badge',
      'placeholder',
      'error',
    ];
    const frames: SceneFrameRect[] = surfaces.map((surface, index) => ({
      nodeId: index + 1,
      rect: { x: 10, y: 10 + index * 50, width: 120, height: 40 },
      surface,
      hue: index % 2 === 0 ? 'blue' : 'green',
      ...(surface === 'error' ? { diagnosticSeverity: 'error' as const } : {}),
    }));
    frames.push(
      {
        nodeId: 100,
        rect: { x: 10, y: 400, width: 160, height: 30 },
        surface: 'bg',
        hue: 'neutral',
        isHeader: true,
      },
      {
        nodeId: 101,
        rect: { x: 10, y: 440, width: 160, height: 30 },
        surface: 'bg',
        hue: 'neutral',
        isGhost: true,
      },
    );

    const packet = createPacket({ frames });
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 500,
      viewportHeight: 520,
    };
    const { rec, ctx } = createMockRecorder();

    paintBackgroundCanvas(ctx, camera, packet, defaultPalette);

    expect(rec.shadowBlur).toBe(0);
    expect(rec.depth).toBe(0);
    expect(rec.saveCount).toBe(rec.restoreCount);

    // Base background clear + draws for each surface.
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === defaultPalette.bg &&
          call.args[0] === 0 &&
          call.args[1] === 0,
      ),
    ).toBe(true);
    // radius: 0 means every sharp rect uses fillRect / strokeRect directly,
    // never roundedRectPath + fill / stroke.
    expect(rec.calls.filter((call) => call.op === 'fill')).toHaveLength(0);
    expect(rec.calls.filter((call) => call.op === 'stroke')).toHaveLength(0);
    // 7 surfaces + clear + header (2) + ghost = 11 fillRect calls.
    expect(
      rec.calls.filter((call) => call.op === 'fillRect').length,
    ).toBeGreaterThanOrEqual(surfaces.length + 4);
    const strokeRectCalls = rec.calls.filter(
      (call) => call.op === 'strokeRect',
    );
    expect(strokeRectCalls.length).toBeGreaterThanOrEqual(4);

    // Inline no longer paints an inner palette.bg border moat.
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'strokeRect' &&
          call.strokeStyle === defaultPalette.bg,
      ),
    ).toBe(false);
    expect(
      strokeRectCalls.some(
        (call) => call.args[0] === 10.5 && call.args[1] === 10.5,
      ),
    ).toBe(false);

    // Every strokeRect edge is snapped to a half pixel at dpr=1.
    for (const call of strokeRectCalls) {
      const [sx, sy, sw, sh] = call.args as [number, number, number, number];
      expect(isHalfPixel(sx)).toBe(true);
      expect(isHalfPixel(sy)).toBe(true);
      expect(isHalfPixel(sx + sw)).toBe(true);
      expect(isHalfPixel(sy + sh)).toBe(true);
    }

    // Header uses flat elevated fillRect + bold borderStrong bottom divider
    // (no rounded-corner fill notch).
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === defaultPalette.bgElevated &&
          call.args[0] === 10 &&
          call.args[1] === 400 &&
          call.args[2] === 160 &&
          call.args[3] === 30,
      ),
    ).toBe(true);
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === defaultPalette.borderStrong &&
          call.args[0] === 10 &&
          call.args[1] === 429 &&
          call.args[2] === 160 &&
          call.args[3] === 1,
      ),
    ).toBe(true);
    expect(
      rec.calls.filter(
        (call) =>
          call.op === 'fill' && call.fillStyle === defaultPalette.bgElevated,
      ),
    ).toHaveLength(0);

    // Ghost uses crisp opaque sunken fillRect with zero dashed strokes.
    expect(
      rec.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === defaultPalette.bgSunken &&
          call.globalAlpha === 1 &&
          call.args[0] === 10 &&
          call.args[1] === 440 &&
          call.args[2] === 160 &&
          call.args[3] === 30,
      ),
    ).toBe(true);
    expect(
      strokeRectCalls.some((call) => (call.args[1] as number) >= 440),
    ).toBe(false);

    // Every stroked frame path is pixel-snapped by 0.5px.
    const strokeCalls = rec.calls.filter((call) => call.op === 'stroke');
    for (const call of strokeCalls) {
      const path = call.path;
      expect(path).toBeDefined();
      if (path === undefined) continue;
      for (const cmd of path) {
        const coordinates =
          cmd.op === 'arcTo' ? cmd.args.slice(0, 4) : cmd.args;
        if (
          cmd.op === 'moveTo' ||
          cmd.op === 'lineTo' ||
          cmd.op === 'arcTo' ||
          cmd.op === 'quadraticCurveTo' ||
          cmd.op === 'rect'
        ) {
          for (const value of coordinates) {
            expect(isHalfPixel(value)).toBe(true);
          }
        }
      }
    }
  });

  it('paints all 8 FrameDecorKind variants', () => {
    const decorKinds: readonly Exclude<FrameDecorKind, 'none'>[] = [
      'hint-bar',
      'sbracket',
      'cbracket',
      'pbracket',
      'abracket',
      'quotes',
      'arrow',
      'tag-pill',
    ];
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };

    for (const kind of decorKinds) {
      const { rec, ctx } = createMockRecorder();
      const packet = createPacket({
        decors: [
          {
            nodeId: 1,
            kind,
            rect: { x: 20, y: 30, width: 100, height: 30 },
            hue: 'blue',
            label: kind === 'arrow' ? '→' : kind === 'tag-pill' ? 'key' : undefined,
            lastLineEndX: 90,
            lastLineBaselineY: 55,
          },
        ],
      });

      paintBackgroundCanvas(ctx, camera, packet, defaultPalette);

      const extraDraws = rec.calls.filter(
        (call) =>
          call.op === 'fill' ||
          call.op === 'stroke' ||
          call.op === 'fillText' ||
          (call.op === 'fillRect' &&
            !(
              call.fillStyle === defaultPalette.bg &&
              call.args[0] === 0 &&
              call.args[1] === 0
            )),
      );
      expect(extraDraws.length, `decor ${kind} should draw`).toBeGreaterThan(0);
      expect(rec.depth).toBe(0);
    }
  });

  it('places multiline quotes at the first baseline and transformed last-line coordinates with alpha 0.6', () => {
    const camera: FrameCamera = {
      x: 5,
      y: 10,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const packet = createPacket({
      decors: [
        {
          nodeId: 9,
          kind: 'quotes',
          rect: { x: 15, y: 20, width: 200, height: 60 },
          hue: 'purple',
          lastLineEndX: 125,
          lastLineBaselineY: 85,
        },
      ],
    });
    const { rec, ctx } = createMockRecorder();

    paintBackgroundCanvas(ctx, camera, packet, defaultPalette);

    const quoteCalls = rec.calls.filter(
      (call) => call.op === 'fillText' && call.args[0] === '"',
    );
    expect(quoteCalls).toHaveLength(2);

    const opening = quoteCalls[0];
    const closing = quoteCalls[1];
    expect(opening).toBeDefined();
    expect(closing).toBeDefined();
    if (opening === undefined || closing === undefined) return;

    // computeFontBaselineOffset fallback: (18 - 12) / 2 + 12 * 0.8 = 12.6.
    const expectedBaselineOffset =
      (defaultPalette.lineHeightPx - defaultPalette.fontSizePx) / 2 +
      defaultPalette.fontSizePx * 0.8;
    expect(expectedBaselineOffset).toBeCloseTo(12.6, 10);
    const firstBaselineY = Math.round(10 + expectedBaselineOffset);
    expect(firstBaselineY).toBe(23);
    expect(opening.args[1]).toBe(10 + 3);
    expect(opening.args[2]).toBe(firstBaselineY);
    expect(opening.globalAlpha).toBe(0.6);

    expect(closing.args[1]).toBe(125 + 2 - 5);
    expect(closing.args[2]).toBe(85 - 10);
    expect(closing.globalAlpha).toBe(0.6);
  });

  it('keeps save/restore and clip balanced when a custom painter throws', () => {
    const painter: CustomPainter = {
      id: 'throwing-painter',
      measure: () => ({ width: 20, height: 20 }),
      paint: () => {
        throw new Error('paint failed');
      },
    };
    const packet = createPacket({
      frames: [
        {
          nodeId: 1,
          rect: { x: 10, y: 10, width: 120, height: 40 },
          surface: 'bg',
          hue: 'blue',
          customPainterId: painter.id,
        },
      ],
    });
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const { rec, ctx } = createMockRecorder();

    paintBackgroundCanvas(
      ctx,
      camera,
      packet,
      defaultPalette,
      new Map([[painter.id, painter]]),
      emptyReader,
    );

    expect(rec.saveCount).toBe(rec.restoreCount);
    expect(rec.depth).toBe(0);
    expect(rec.clipCount).toBeGreaterThan(0);
    expect(rec.shadowBlur).toBe(0);
  });

  it('trips the 3-frame circuit breaker and skips painter.paint on subsequent frames with red fallback', () => {
    expect(CIRCUIT_BREAKER_THRESHOLD).toBe(3);
    let paintCalls = 0;
    const painter: CustomPainter = {
      id: 'exploding-painter',
      measure: () => ({ width: 20, height: 20 }),
      paint: () => {
        paintCalls += 1;
        throw new Error(`boom-${paintCalls}`);
      },
    };
    const packet = createPacket({
      frames: [
        {
          nodeId: 1,
          rect: { x: 10, y: 10, width: 120, height: 40 },
          surface: 'bg',
          hue: 'blue',
          customPainterId: painter.id,
        },
      ],
    });
    const painters = new Map([[painter.id, painter]]);
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const errors: Array<{ id: string; error: unknown; broken: boolean }> = [];

    for (let frame = 1; frame <= 5; frame += 1) {
      const { rec, ctx } = createMockRecorder();
      paintBackgroundCanvas(
        ctx,
        camera,
        packet,
        defaultPalette,
        painters,
        emptyReader,
        (id, error, broken) => {
          errors.push({ id, error, broken });
        },
      );

      if (frame === 1) {
        expect(paintCalls).toBe(1);
        expect(errors).toHaveLength(1);
        expect(errors[0]?.broken).toBe(false);
        expect(isPainterCircuitBroken(painter)).toBe(false);
      } else if (frame === 2) {
        expect(paintCalls).toBe(2);
        expect(errors).toHaveLength(2);
        expect(errors[1]?.broken).toBe(false);
        expect(isPainterCircuitBroken(painter)).toBe(false);
      } else if (frame === 3) {
        expect(paintCalls).toBe(3);
        expect(errors).toHaveLength(3);
        expect(errors[2]?.broken).toBe(true);
        expect(isPainterCircuitBroken(painter)).toBe(true);
      } else {
        // Circuit is broken: painter is skipped and only fallback is drawn.
        expect(paintCalls).toBe(3);
        expect(errors).toHaveLength(3);
        expect(isPainterCircuitBroken(painter)).toBe(true);
      }

      if (frame >= 3) {
        expect(
          rec.calls.some(
            (call) =>
              call.op === 'fillRect' &&
              call.fillStyle === defaultPalette.resolveHue('red').bg &&
              call.globalAlpha === 1,
          ),
        ).toBe(true);
        expect(
          rec.calls.some(
            (call) =>
              call.op === 'fillText' &&
              call.args[0] === `! ${painter.id}`,
          ),
        ).toBe(true);
      }
    }

    expect(errors.every((entry) => entry.error instanceof Error)).toBe(true);
    expect(errors.every((entry) => entry.id === painter.id)).toBe(true);
  });

  it('resets consecutive failure streak on success and recovers a broken painter after reset', () => {
    const plan = [true, false, true, true];
    let calls = 0;
    const painter: CustomPainter = {
      id: 'flaky-painter',
      measure: () => ({ width: 20, height: 20 }),
      paint: () => {
        const shouldThrow = plan[calls] ?? false;
        calls += 1;
        if (shouldThrow) throw new Error(`flaky-${calls}`);
      },
    };
    const packet = createPacket({
      frames: [
        {
          nodeId: 1,
          rect: { x: 10, y: 10, width: 120, height: 40 },
          surface: 'bg',
          hue: 'blue',
          customPainterId: painter.id,
        },
      ],
    });
    const painters = new Map([[painter.id, painter]]);
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const errors: Array<{ broken: boolean }> = [];

    for (let frame = 0; frame < 4; frame += 1) {
      const { ctx } = createMockRecorder();
      paintBackgroundCanvas(
        ctx,
        camera,
        packet,
        defaultPalette,
        painters,
        emptyReader,
        (_id, _error, broken) => {
          errors.push({ broken });
        },
      );
      expect(calls).toBe(frame + 1);
      expect(isPainterCircuitBroken(painter)).toBe(false);
    }
    expect(errors.map((entry) => entry.broken)).toEqual([false, false, false]);
    expect(isPainterCircuitBroken(painter)).toBe(false);

    let alwaysFailCalls = 0;
    const alwaysFail: CustomPainter = {
      id: 'recoverable-painter',
      measure: () => ({ width: 20, height: 20 }),
      paint: () => {
        alwaysFailCalls += 1;
        throw new Error('always-fail');
      },
    };
    const recoverPacket = createPacket({
      frames: [
        {
          nodeId: 1,
          rect: { x: 10, y: 10, width: 120, height: 40 },
          surface: 'bg',
          hue: 'blue',
          customPainterId: alwaysFail.id,
        },
      ],
    });
    const recoverPainters = new Map([[alwaysFail.id, alwaysFail]]);
    const recoverErrors: Array<{ broken: boolean }> = [];

    for (let frame = 0; frame < 3; frame += 1) {
      const { ctx } = createMockRecorder();
      paintBackgroundCanvas(
        ctx,
        camera,
        recoverPacket,
        defaultPalette,
        recoverPainters,
        emptyReader,
        (_id, _error, broken) => {
          recoverErrors.push({ broken });
        },
      );
    }
    expect(alwaysFailCalls).toBe(3);
    expect(isPainterCircuitBroken(alwaysFail)).toBe(true);
    expect(recoverErrors[2]?.broken).toBe(true);

    resetPainterCircuitBreaker(alwaysFail);
    expect(isPainterCircuitBroken(alwaysFail)).toBe(false);

    const { ctx } = createMockRecorder();
    paintBackgroundCanvas(
      ctx,
      camera,
      recoverPacket,
      defaultPalette,
      recoverPainters,
      emptyReader,
      (_id, _error, broken) => {
        recoverErrors.push({ broken });
      },
    );
    expect(alwaysFailCalls).toBe(4);
    expect(isPainterCircuitBroken(alwaysFail)).toBe(false);
    expect(recoverErrors[3]?.broken).toBe(false);
  });

  it('paints diagnostic borders AFTER frames, gridLines and decors (errors above warnings) and aligns gutter hairlines strictly outside box edges', () => {
    const { ctx, rec } = createMockRecorder();
    // Fractional zoom 1.09 reproduces the exact subpixel condition where
    // Math.round(edge) - 0.5 used to collide with Math.floor(edge) + 0.5.
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1.09,
      viewportWidth: 800,
      viewportHeight: 600,
    };
    const packet = createPacket({
      frames: [
        {
          nodeId: 1,
          rect: { x: 40, y: 85, width: 132, height: 18 },
          surface: 'fill',
          hue: 'cyan',
          diagnosticSeverity: 'warning',
        },
        {
          nodeId: 2,
          rect: { x: 40, y: 104, width: 220, height: 18 },
          surface: 'comment',
          hue: 'neutral',
        },
        {
          nodeId: 3,
          rect: { x: 40, y: 66, width: 132, height: 18 },
          surface: 'error',
          hue: 'red',
          diagnosticSeverity: 'error',
        },
      ],
      gridLines: [
        // Horizontal separator sitting at world y = 85 + 18 = 103 (top edge of 1px gutter below node 1)
        { x1: 20, y1: 103, x2: 300, y2: 103, color: 'rgba(128, 128, 128, 0.22)' },
      ],
      decors: [
        {
          kind: 'comment-bar',
          rect: { x: 40, y: 104, width: 2, height: 18 },
          hue: 'neutral',
        },
      ],
    });

    paintBackgroundCanvas(ctx, camera, packet, defaultPalette, undefined, undefined, undefined, 1);

    const gridStrokeIdx = rec.calls.findIndex(
      (call) => call.op === 'stroke' && call.strokeStyle === defaultPalette.border,
    );
    const warnStrokeIdx = rec.calls.findIndex(
      (call) => call.op === 'strokeRect' && call.strokeStyle === 'oklch(0.74 0.18 82)',
    );
    const errStrokeIdx = rec.calls.findIndex(
      (call) => call.op === 'strokeRect' && call.strokeStyle === 'oklch(0.66 0.22 25)',
    );
    expect(gridStrokeIdx).toBeGreaterThan(-1);
    expect(warnStrokeIdx).toBeGreaterThan(gridStrokeIdx);
    expect(errStrokeIdx).toBeGreaterThan(warnStrokeIdx);

    // Check exact pixel separation at fractional zoom 1.09:
    // Node 1 bottom edge = Math.round(103 * 1.09) = Math.round(112.27) = 112 (or with 103.5 -> 113).
    // Gridline must sit strictly at edge + 0.5, NEVER at edge - 0.5!
    const warnCall = rec.calls[warnStrokeIdx]!;
    const warnBottomCenter = (warnCall.args[1] as number) + (warnCall.args[3] as number);
    const gridMove = rec.calls.find(
      (call, idx) => idx < gridStrokeIdx && call.op === 'moveTo',
    );
    expect(gridMove).toBeDefined();
    const gridY = gridMove!.args[1] as number;
    expect(gridY).toBeGreaterThan(warnBottomCenter + 0.5);

    // Also verify dpr=2: gutter gridline at y=103 sits at 103 + 0.5 = 103.5 (pixels [103, 104)),
    // while box ending at y=103 has its bottom border centered at 102.5 (pixels [102, 103)).
    const { ctx: ctx2, rec: rec2 } = createMockRecorder();
    paintBackgroundCanvas(
      ctx2,
      { x: 0, y: 0, zoom: 1, viewportWidth: 800, viewportHeight: 600 },
      packet,
      defaultPalette,
      undefined,
      undefined,
      undefined,
      2,
    );
    const gridStrokeIdx2 = rec2.calls.findIndex(
      (call) => call.op === 'stroke' && call.strokeStyle === defaultPalette.border,
    );
    const gridMove2 = rec2.calls.find(
      (call, idx) => idx < gridStrokeIdx2 && call.op === 'moveTo',
    );
    const warnCall2 = rec2.calls.find(
      (call) => call.op === 'strokeRect' && call.strokeStyle === 'oklch(0.74 0.18 82)',
    );
    expect(gridMove2!.args[1]).toBe(103.5);
    expect((warnCall2!.args[1] as number) + (warnCall2!.args[3] as number)).toBe(102.5);
  });

  it('maintains 100% uniform physical row heights and exact strokeDevPx horizontal/vertical gutters under fractional DPR and zoom', () => {
    const dprs = [1.0, 1.0958904, 1.1, 1.25, 1.5, 1.75, 2.0];
    const rowHeight = 18;
    const unitRowStep = rowHeight + 1;
    const colWidths = [64, 148, 111, 88, 82, 96, 79];

    for (const dpr of dprs) {
      const { lineWidth: strokeW, devPx: devStroke } = strokeWidthForCssPx(1, dpr);
      const qz = quantizeZoomForDeviceGrid(1, dpr, unitRowStep);
      const cam = snapCameraToDevicePixels(
        { x: 0, y: 0, zoom: 1, viewportWidth: 1200, viewportHeight: 900 },
        dpr,
        unitRowStep,
      );
      expect(cam.zoom).toBe(qz);

      const rowDevHeights = new Set<number>();
      const rowGutterDevs = new Set<number>();
      const originY = 21;
      for (let r = 0; r < 60; r++) {
        const y = originY + r * unitRowStep;
        const rCur = snapGutterFrameEdges(
          { x: 10, y, width: 100, height: rowHeight },
          cam,
          cam.zoom,
          dpr,
          strokeW,
          1,
          undefined,
        );
        const y0Dev = Math.round(rCur.y * dpr);
        const y1Dev = Math.round((rCur.y + rCur.height) * dpr);
        rowDevHeights.add(y1Dev - y0Dev);

        const nextY = originY + (r + 1) * unitRowStep;
        const rNext = snapGutterFrameEdges(
          { x: 10, y: nextY, width: 100, height: rowHeight },
          cam,
          cam.zoom,
          dpr,
          strokeW,
          1,
          undefined,
        );
        const nextY0Dev = Math.round(rNext.y * dpr);
        rowGutterDevs.add(nextY0Dev - y1Dev);
        // Verify gridline covers [y1Dev, nextY0Dev) with zero black void!
        const gridLineCenterDev = (snapFillPx((y + rowHeight - cam.y) * cam.zoom, dpr) + strokeW / 2) * dpr;
        expect(Math.round(gridLineCenterDev - devStroke / 2)).toBe(y1Dev);
        expect(Math.round(gridLineCenterDev + devStroke / 2)).toBe(nextY0Dev);
      }
      expect(rowDevHeights.size).toBe(1);
      expect([...rowGutterDevs]).toEqual([devStroke]);

      // Verify vertical column gutters have ZERO 2px black voids at any column width!
      let cx = 10;
      for (let c = 0; c < colWidths.length - 1; c++) {
        const cw = colWidths[c]!;
        const cCur = snapGutterFrameEdges(
          { x: cx, y: originY, width: cw, height: rowHeight },
          cam,
          cam.zoom,
          dpr,
          strokeW,
          1,
          c > 0 ? 1 : undefined,
        );
        const cNext = snapGutterFrameEdges(
          { x: cx + cw + 1, y: originY, width: colWidths[c + 1]!, height: rowHeight },
          cam,
          cam.zoom,
          dpr,
          strokeW,
          1,
          1,
        );
        const x1Dev = Math.round((cCur.x + cCur.width) * dpr);
        const nextX0Dev = Math.round(cNext.x * dpr);
        expect(nextX0Dev - x1Dev).toBe(devStroke);
        cx += cw + 1;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 4. FlatDomPool
// ---------------------------------------------------------------------------

describe('FlatDomPool', () => {
  it('enforces the hard MAX_ACTIVE_DOM = 600 ceiling and reports overflow runs', () => {
    const doc = new MockDocument();
    const container = doc.createElement('div');
    const pool = new FlatDomPool(asElement(container), { maxActiveDom: 5000 });
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 10000,
      viewportHeight: 10000,
    };
    const runs: SceneTextRun[] = Array.from({ length: 850 }, (_, index) => ({
      nodeId: index + 1,
      rect: { x: 10, y: index * 10, width: 100, height: 10 },
      text: `run-${index}`,
      hue: 'blue',
      mono: index % 2 === 0,
      align: 'left',
      multiline: false,
    }));

    const result = pool.sync(
      camera,
      { textRuns: runs, widgetSlots: [] },
      defaultPalette,
    );

    expect(MAX_ACTIVE_DOM).toBe(600);
    expect(result.activeTextCount).toBe(600);
    expect(result.activeTotal).toBe(600);
    expect(result.overflowTextRuns).toHaveLength(250);
    expect(result.overflowTextRuns[0]?.nodeId).toBe(601);
    expect(pool.getActiveCount()).toBe(600);
    expect(pool.getTotalDomNodeCount()).toBeLessThanOrEqual(600);
    expect(pool.getTotalDomNodeCount()).toBe(600);
    expect(container.children.length).toBeLessThanOrEqual(600);
    expect(container.children.length).toBe(600);
    expect(
      container.children.every(
        (child) => child.tagName === 'SPAN' && child.className === 'tt-dom-leaf',
      ),
    ).toBe(true);
  });

  it('reuses pooled span.tt-dom-leaf nodes across frames and updates styles/text', () => {
    const doc = new MockDocument();
    const container = doc.createElement('div');
    const pool = new FlatDomPool(asElement(container));
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const runs1: SceneTextRun[] = [
      {
        nodeId: 1,
        rect: { x: 10, y: 20, width: 100, height: 20 },
        text: 'Hello',
        hue: 'blue',
        mono: true,
        align: 'left',
        multiline: false,
      },
      {
        nodeId: 2,
        rect: { x: 10, y: 50, width: 80, height: 20 },
        text: 'World',
        hue: 'green',
        mono: false,
        align: 'center',
        multiline: false,
      },
    ];

    const first = pool.sync(
      camera,
      { textRuns: runs1, widgetSlots: [] },
      defaultPalette,
    );
    expect(first.activeTextCount).toBe(2);
    expect(pool.getTotalDomNodeCount()).toBe(2);
    expect(container.children).toHaveLength(2);

    const firstSpan = container.children[0];
    const secondSpan = container.children[1];
    if (firstSpan === undefined || secondSpan === undefined) {
      throw new Error('Missing pooled spans');
    }
    expect(firstSpan.tagName).toBe('SPAN');
    expect(firstSpan.className).toBe('tt-dom-leaf');
    expect(firstSpan.style.display).toBe('');
    expect(firstSpan.style.transform).toBeUndefined();
    expect(firstSpan.style.left).toBe('10px');
    expect(firstSpan.style.top).toBe('20px');
    expect(firstSpan.style.width).toBe('100px');
    expect(firstSpan.style.height).toBe('20px');
    expect(firstSpan.textContent).toBe('Hello');
    expect(firstSpan.style.color).toBe(defaultPalette.resolveHue('blue').fg);
    expect(firstSpan.style.textAlign).toBe('left');
    expect(firstSpan.style.font).toBe(`12px/20px ${defaultPalette.fontMono}`);
    expect(secondSpan.style.transform).toBeUndefined();
    expect(secondSpan.style.left).toBe('10px');
    expect(secondSpan.style.top).toBe('50px');
    expect(secondSpan.style.width).toBe('80px');
    expect(secondSpan.style.height).toBe('20px');
    expect(secondSpan.style.font).toBe(`12px/20px ${defaultPalette.fontSans}`);

    const runs2: SceneTextRun[] = [
      {
        nodeId: 1,
        rect: { x: 30, y: 40, width: 120, height: 25 },
        text: 'Updated',
        hue: 'red',
        mono: false,
        align: 'right',
        multiline: false,
      },
      runs1[1] as SceneTextRun,
    ];
    const second = pool.sync(
      camera,
      { textRuns: runs2, widgetSlots: [] },
      defaultPalette,
    );
    expect(second.activeTextCount).toBe(2);
    expect(pool.getTotalDomNodeCount()).toBe(2);
    expect(container.children).toHaveLength(2);
    expect(container.children[0]).toBe(firstSpan);
    expect(container.children[1]).toBe(secondSpan);
    expect(firstSpan.style.transform).toBeUndefined();
    expect(firstSpan.style.left).toBe('30px');
    expect(firstSpan.style.top).toBe('40px');
    expect(firstSpan.style.width).toBe('120px');
    expect(firstSpan.style.height).toBe('25px');
    expect(firstSpan.textContent).toBe('Updated');
    expect(firstSpan.style.color).toBe(defaultPalette.resolveHue('red').fg);
    expect(firstSpan.style.textAlign).toBe('right');
    expect(firstSpan.style.font).toBe(`12px/25px ${defaultPalette.fontSans}`);

    // Completely different node ids still recycle existing DOM elements.
    const runs3: SceneTextRun[] = Array.from({ length: 2 }, (_, index) => ({
      nodeId: 100 + index,
      rect: { x: 15, y: 15 + index * 30, width: 70, height: 18 },
      text: `recycled-${index}`,
      hue: 'amber',
      mono: false,
      align: 'left',
      multiline: false,
    }));
    const third = pool.sync(
      camera,
      { textRuns: runs3, widgetSlots: [] },
      defaultPalette,
    );
    expect(third.activeTextCount).toBe(2);
    expect(pool.getTotalDomNodeCount()).toBe(2);
    expect(container.children).toHaveLength(2);
    expect(
      container.children.every(
        (child) => child === firstSpan || child === secondSpan,
      ),
    ).toBe(true);
    expect(container.children[0]).toBe(firstSpan);
    expect(container.children[1]).toBe(secondSpan);
    expect(firstSpan.textContent).toBe('recycled-0');
    expect(secondSpan.textContent).toBe('recycled-1');
    expect(firstSpan.style.left).toBe('15px');
    expect(firstSpan.style.top).toBe('15px');
    expect(secondSpan.style.left).toBe('15px');
    expect(secondSpan.style.top).toBe('45px');
  });

  it('mounts/updates/unmounts Level C DOM slots, clears children and dedupes adopted styleSheets', () => {
    type SlotStyleSheet = NonNullable<DomSlotDescriptor['styleSheet']>;
    const doc = new MockDocument();
    const container = doc.createElement('div');
    const pool = new FlatDomPool(asElement(container));
    const events: string[] = [];
    const styleSheet = {} as SlotStyleSheet;
    const descriptor: DomSlotDescriptor = {
      poolKey: 'editor-widget',
      fastScrollFallback: 'live',
      styleSheet,
      measure: () => ({ width: 80, height: 24 }),
      mount: (el, nodeId) => {
        events.push(`mount:${nodeId}`);
        const child = doc.createElement('span');
        child.textContent = `mounted-${nodeId}`;
        el.appendChild(child as unknown as Node);
      },
      update: (_el, nodeId) => {
        events.push(`update:${nodeId}`);
      },
      unmount: () => {
        events.push('unmount');
      },
    };
    const descriptors = new Map<string, DomSlotDescriptor>([
      [descriptor.poolKey, descriptor],
    ]);
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };

    const frame1 = pool.sync(
      camera,
      {
        textRuns: [],
        widgetSlots: [
          {
            nodeId: 7,
            domSlotId: 'editor-widget',
            rect: { x: 10, y: 20, width: 80, height: 24 },
          },
        ],
      },
      defaultPalette,
      descriptors,
    );
    expect(frame1.activeWidgetCount).toBe(1);
    expect(frame1.activeTextCount).toBe(0);
    expect(events).toEqual(['mount:7']);
    expect(container.children).toHaveLength(1);
    const slotEl = container.children[0];
    if (slotEl === undefined) throw new Error('Missing widget slot element');
    expect(slotEl.className).toBe('tt-dom-slot');
    expect(slotEl.style.display).toBe('');
    expect(slotEl.style.transform).toBeUndefined();
    expect(slotEl.style.left).toBe('10px');
    expect(slotEl.style.top).toBe('20px');
    expect(slotEl.style.width).toBe('80px');
    expect(slotEl.style.height).toBe('24px');
    expect(slotEl.style['--tt-slot-h']).toBe('24px');
    expect(slotEl.style['--tt-slot-font']).toBe('11px');
    expect(slotEl.children).toHaveLength(1);
    expect(slotEl.children[0]?.textContent).toBe('mounted-7');
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    expect(doc.adoptedStyleSheets[0]).toBe(styleSheet);

    const frame2 = pool.sync(
      camera,
      {
        textRuns: [],
        widgetSlots: [
          {
            nodeId: 7,
            domSlotId: 'editor-widget',
            rect: { x: 30, y: 20, width: 80, height: 24 },
          },
        ],
      },
      defaultPalette,
      descriptors,
    );
    expect(frame2.activeWidgetCount).toBe(1);
    expect(events).toEqual(['mount:7', 'update:7']);
    expect(container.children[0]).toBe(slotEl);
    expect(slotEl.style.transform).toBeUndefined();
    expect(slotEl.style.left).toBe('30px');
    expect(slotEl.style.top).toBe('20px');
    expect(slotEl.style['--tt-slot-h']).toBe('24px');
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    expect(doc.adoptedStyleSheets[0]).toBe(styleSheet);

    const frame3 = pool.sync(
      camera,
      {
        textRuns: [],
        widgetSlots: [
          {
            nodeId: 7,
            domSlotId: 'editor-widget',
            rect: { x: 5000, y: 5000, width: 80, height: 24 },
          },
        ],
      },
      defaultPalette,
      descriptors,
    );
    expect(frame3.activeWidgetCount).toBe(0);
    expect(events).toEqual(['mount:7', 'update:7', 'unmount']);
    expect(pool.getActiveCount()).toBe(0);
    expect(slotEl.style.display).toBe('none');
    expect(slotEl.replaceChildrenCalls).toBe(1);
    expect(slotEl.children).toHaveLength(0);
    expect(doc.adoptedStyleSheets).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 5. HybridRenderer
// ---------------------------------------------------------------------------

describe('HybridRenderer', () => {
  it('assembles the exact 5-layer stack in host and exposes all layer references', () => {
    const { host } = createHost(400, 300);
    const hostEl = asElement(host);
    const renderer = new HybridRenderer();
    expect(renderer.id).toBe('typetree.hybrid-renderer');

    renderer.attach(hostEl);

    expect(host.classes.has('tt-viewport-host')).toBe(true);
    expect(host.children).toHaveLength(5);
    const [bgCanvas, domLayer, overlayCanvas, stickyCanvas, stickyDomLayer] =
      host.children;
    if (
      bgCanvas === undefined ||
      domLayer === undefined ||
      overlayCanvas === undefined ||
      stickyCanvas === undefined ||
      stickyDomLayer === undefined
    ) {
      throw new Error('Missing hybrid layers');
    }
    expect(bgCanvas).toBeInstanceOf(MockCanvasElement);
    expect(overlayCanvas).toBeInstanceOf(MockCanvasElement);
    expect(stickyCanvas).toBeInstanceOf(MockCanvasElement);
    expect(bgCanvas.tagName).toBe('CANVAS');
    expect(domLayer.tagName).toBe('DIV');
    expect(overlayCanvas.tagName).toBe('CANVAS');
    expect(stickyCanvas.tagName).toBe('CANVAS');
    expect(stickyDomLayer.tagName).toBe('DIV');

    const bgMock = bgCanvas as MockCanvasElement;
    const overlayMock = overlayCanvas as MockCanvasElement;
    const stickyMock = stickyCanvas as MockCanvasElement;
    expect(bgMock.className).toBe('tt-bg-canvas');
    expect(domLayer.className).toBe('tt-dom-layer');
    expect(overlayMock.className).toBe('tt-overlay-canvas');
    expect(stickyMock.className).toBe('tt-sticky-canvas');
    expect(stickyDomLayer.className).toBe('tt-sticky-dom-layer');

    expect(bgMock.style.position).toBe('absolute');
    expect(bgMock.style.inset).toBe('0');
    expect(bgMock.style.pointerEvents).toBe('none');
    expect(bgMock.style.display).toBe('block');
    expect(bgMock.style.zIndex).toBe('1');
    expect(domLayer.style.position).toBe('absolute');
    expect(domLayer.style.inset).toBe('0');
    expect(domLayer.style.overflow).toBe('clip');
    expect(domLayer.style.pointerEvents).toBe('none');
    expect(domLayer.style.zIndex).toBe('2');
    expect(overlayMock.style.position).toBe('absolute');
    expect(overlayMock.style.inset).toBe('0');
    expect(overlayMock.style.pointerEvents).toBe('none');
    expect(overlayMock.style.display).toBe('block');
    expect(overlayMock.style.zIndex).toBe('3');
    expect(stickyMock.style.position).toBe('absolute');
    expect(stickyMock.style.inset).toBe('0');
    expect(stickyMock.style.pointerEvents).toBe('none');
    expect(stickyMock.style.display).toBe('block');
    expect(stickyMock.style.zIndex).toBe('4');
    expect(stickyDomLayer.style.position).toBe('absolute');
    expect(stickyDomLayer.style.inset).toBe('0');
    expect(stickyDomLayer.style.overflow).toBe('clip');
    expect(stickyDomLayer.style.pointerEvents).toBe('none');
    expect(stickyDomLayer.style.zIndex).toBe('5');

    const layers = renderer.getLayers();
    expect(layers).not.toBeNull();
    if (layers === null) throw new Error('Missing layers');
    expect(layers.host).toBe(hostEl);
    expect(layers.bgCanvas).toBe(bgMock);
    expect(layers.domLayer).toBe(domLayer);
    expect(layers.overlayCanvas).toBe(overlayMock);
    expect(layers.stickyCanvas).toBe(stickyMock);
    expect(layers.stickyDomLayer).toBe(stickyDomLayer);

    expect(bgMock.width).toBe(400);
    expect(bgMock.height).toBe(300);
    expect(bgMock.style.width).toBe('400px');
    expect(bgMock.style.height).toBe('300px');
    expect(overlayMock.width).toBe(400);
    expect(overlayMock.height).toBe(300);
    expect(overlayMock.style.width).toBe('400px');
    expect(overlayMock.style.height).toBe('300px');
    expect(stickyMock.width).toBe(400);
    expect(stickyMock.height).toBe(300);
    expect(stickyMock.style.width).toBe('400px');
    expect(stickyMock.style.height).toBe('300px');

    expect(renderer.getDomPoolActiveCount()).toBe(0);
    expect(renderer.getStickyDomPoolActiveCount()).toBe(0);
    expect(renderer.getLastOverflowCount()).toBe(0);
  });

  it('synchronously commits bgCanvas, pooled DOM, overflow text and overlay hooks in one frame', () => {
    const { host } = createHost(400, 300);
    const hookEvents: string[] = [];
    const hookCtxs: CanvasRenderingContext2D[] = [];
    const searchArgs: Array<{
      camera: FrameCamera;
      highlights: readonly Rect[];
      activeHighlight: Rect | null;
      palette: ThemePaletteSnapshot;
    }> = [];
    const rangeArgs: Array<{
      camera: FrameCamera;
      range: OverlayRangeVisual;
      hoveredHandle: string | null;
      activeHandle: string | null;
      palette: ThemePaletteSnapshot;
    }> = [];
    const cursorArgs: Array<{
      camera: FrameCamera;
      cursor: OverlayCursorVisual;
      palette: ThemePaletteSnapshot;
    }> = [];

    const hooks: OverlayPainterHooks = {
      paintSearch(ctx, camera, highlights, activeHighlight, palette) {
        hookEvents.push('search');
        hookCtxs.push(ctx);
        searchArgs.push({ camera, highlights, activeHighlight, palette });
        ctx.fillRect(1, 1, 2, 2);
      },
      paintRange(ctx, camera, range, palette, hoveredHandle = null, activeHandle = null) {
        hookEvents.push('range');
        hookCtxs.push(ctx);
        rangeArgs.push({
          camera,
          range,
          hoveredHandle,
          activeHandle,
          palette,
        });
        ctx.fillRect(2, 2, 2, 2);
      },
      paintCursor(ctx, camera, cursor, palette) {
        hookEvents.push('cursor');
        hookCtxs.push(ctx);
        cursorArgs.push({ camera, cursor, palette });
        ctx.fillRect(3, 3, 2, 2);
      },
    };

    const renderer = new HybridRenderer({ overlayHooks: hooks });
    renderer.attach(asElement(host));
    const layers = renderer.getLayers();
    if (layers === null) throw new Error('Missing layers');
    const bgMock = layers.bgCanvas as unknown as MockCanvasElement;
    const overlayMock = layers.overlayCanvas as unknown as MockCanvasElement;
    const domLayerEl = layers.domLayer as unknown as MockElement;

    const textRuns: SceneTextRun[] = Array.from({ length: 850 }, (_, index) => {
      const col = index % 40;
      const row = Math.floor(index / 40);
      return {
        nodeId: index + 1,
        rect: { x: col * 9, y: row * 12, width: 6, height: 6 },
        text: `overflow-${index}`,
        hue: 'blue',
        mono: false,
        align: 'left',
        multiline: false,
      };
    });
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const searchRect: Rect = { x: 20, y: 30, width: 40, height: 12 };
    const activeSearchRect: Rect = { x: 120, y: 130, width: 50, height: 14 };
    const range: OverlayRangeVisual = {
      bounds: { x: 10, y: 20, width: 100, height: 40 },
      nodeRects: [{ x: 10, y: 20, width: 100, height: 40 }],
      nodeIds: [1],
      showBoxes: true,
      handles: [],
      focused: true,
    };
    const cursor: OverlayCursorVisual = {
      orientation: 'vertical',
      x: 50,
      y: 60,
      length: 18,
      focused: true,
    };
    const overlay: OverlayState = {
      range,
      cursor,
      hoveredHandle: 'edge-top',
      activeHandle: 'edge-bottom',
      searchHighlights: [searchRect],
      activeSearchHighlight: activeSearchRect,
    };
    const packet = createPacket({ textRuns });

    renderer.commitFrame(camera, packet, overlay, defaultPalette);

    // Layer 1: bg canvas painted background + overflow text runs.
    expect(bgMock.recorder.calls[0]).toMatchObject({
      op: 'setTransform',
      args: [1, 0, 0, 1, 0, 0],
    });
    expect(
      bgMock.recorder.calls.some(
        (call) =>
          call.op === 'fillRect' &&
          call.fillStyle === defaultPalette.bg &&
          call.args[0] === 0 &&
          call.args[1] === 0 &&
          call.args[2] === 400 &&
          call.args[3] === 300,
      ),
    ).toBe(true);
    const bgTexts = bgMock.recorder.calls
      .filter((call) => call.op === 'fillText')
      .map((call) => call.args[0]);
    expect(bgTexts).toContain('overflow-600');
    expect(bgTexts).toContain('overflow-849');
    expect(bgTexts).not.toContain('overflow-0');
    expect(bgMock.recorder.shadowBlur).toBe(0);

    // Layer 2: FlatDomPool capped at 600 leaves and reported 250 overflow runs.
    expect(renderer.getDomPoolActiveCount()).toBe(600);
    expect(renderer.getLastOverflowCount()).toBe(250);
    expect(domLayerEl.children).toHaveLength(600);
    expect(domLayerEl.children.every((child) => child.className === 'tt-dom-leaf')).toBe(
      true,
    );

    // Layer 3: overlay cleared and hooks invoked in search -> range -> cursor order.
    expect(
      overlayMock.recorder.calls.some(
        (call) =>
          call.op === 'setTransform' && call.args.join(',') === '1,0,0,1,0,0',
      ),
    ).toBe(true);
    expect(
      overlayMock.recorder.calls.some(
        (call) =>
          call.op === 'clearRect' &&
          call.args[0] === 0 &&
          call.args[1] === 0 &&
          call.args[2] === 400 &&
          call.args[3] === 300,
      ),
    ).toBe(true);
    expect(overlayMock.recorder.shadowBlur).toBe(0);
    expect(hookEvents).toEqual(['search', 'range', 'cursor']);
    expect(hookCtxs).toHaveLength(3);
    expect(hookCtxs.every((ctx) => ctx === overlayMock.ctx)).toBe(true);
    expect(searchArgs[0]).toEqual({
      camera,
      highlights: [searchRect],
      activeHighlight: activeSearchRect,
      palette: defaultPalette,
    });
    expect(rangeArgs[0]).toEqual({
      camera,
      range,
      hoveredHandle: 'edge-top',
      activeHandle: 'edge-bottom',
      palette: defaultPalette,
    });
    expect(cursorArgs[0]).toEqual({ camera, cursor, palette: defaultPalette });
    expect(
      overlayMock.recorder.calls.filter((call) => call.op === 'fillRect').length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('detach() disposes the DOM pool, unmounts Level C widgets and removes all layers', () => {
    const { host } = createHost(400, 300);
    const events: string[] = [];
    const descriptor: DomSlotDescriptor = {
      poolKey: 'hybrid-editor',
      measure: () => ({ width: 120, height: 32 }),
      mount: (_el, nodeId) => {
        events.push(`mount:${nodeId}`);
      },
      update: (_el, nodeId) => {
        events.push(`update:${nodeId}`);
      },
      unmount: () => {
        events.push('unmount');
      },
    };
    const domSlots = new Map<string, DomSlotDescriptor>([
      [descriptor.poolKey, descriptor],
    ]);
    const renderer = new HybridRenderer({ domSlots });
    renderer.attach(asElement(host));

    const layers = renderer.getLayers();
    if (layers === null) throw new Error('Missing layers');
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    renderer.commitFrame(
      camera,
      createPacket({
        widgetSlots: [
          {
            nodeId: 5,
            domSlotId: 'hybrid-editor',
            rect: { x: 10, y: 20, width: 120, height: 32 },
          },
        ],
      }),
      createEmptyOverlay(),
      defaultPalette,
    );
    expect(events).toEqual(['mount:5']);
    expect(renderer.getDomPoolActiveCount()).toBe(1);
    expect((layers.domLayer as unknown as MockElement).children).toHaveLength(1);

    renderer.detach();

    expect(events).toEqual(['mount:5', 'unmount']);
    expect(renderer.getLayers()).toBeNull();
    expect(renderer.getDomPoolActiveCount()).toBe(0);
    expect(renderer.getLastOverflowCount()).toBe(0);
    expect(host.children).toHaveLength(0);

    expect(() => {
      renderer.commitFrame(camera, createPacket(), createEmptyOverlay(), defaultPalette);
    }).not.toThrow();
  });

  it('setCustomPainters dynamically invokes painter.paint for matching frames and isolates errors via onPainterError', () => {
    const { host } = createHost(400, 300);
    const camera: FrameCamera = {
      x: 10,
      y: 20,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const painted: Array<{
      readonly nodeId: number;
      readonly rect: Rect;
      readonly palette: unknown;
    }> = [];
    const painter: CustomPainter = {
      id: 'dynamic-painter',
      measure: () => ({ width: 100, height: 30 }),
      paint: (_ctx, rect, _reader, nodeId, palette) => {
        painted.push({ nodeId, rect, palette });
      },
    };
    const errors: Array<{
      readonly id: string;
      readonly error: unknown;
      readonly broken: boolean;
    }> = [];
    const failingPainter: CustomPainter = {
      id: 'failing-painter',
      measure: () => ({ width: 100, height: 30 }),
      paint: () => {
        throw new Error('painter exploded');
      },
    };
    const afterFailurePaints: number[] = [];
    const afterFailurePainter: CustomPainter = {
      id: 'after-failure-painter',
      measure: () => ({ width: 100, height: 30 }),
      paint: (_ctx, _rect, _reader, nodeId) => {
        afterFailurePaints.push(nodeId);
      },
    };
    const renderer = new HybridRenderer({
      onPainterError: (id, error, broken) => {
        errors.push({ id, error, broken });
      },
    });
    renderer.attach(asElement(host));
    const packet = createPacket({
      frames: [
        {
          nodeId: 7,
          rect: { x: 40, y: 60, width: 100, height: 30 },
          surface: 'bg',
          hue: 'blue',
          customPainterId: painter.id,
        },
        {
          nodeId: 8,
          rect: { x: 40, y: 100, width: 100, height: 30 },
          surface: 'bg',
          hue: 'blue',
          customPainterId: failingPainter.id,
        },
        {
          nodeId: 9,
          rect: { x: 40, y: 140, width: 100, height: 30 },
          surface: 'bg',
          hue: 'blue',
          customPainterId: afterFailurePainter.id,
        },
      ],
    });

    renderer.commitFrame(
      camera,
      packet,
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(painted).toHaveLength(0);

    renderer.setCustomPainters(
      new Map<string, CustomPainter>([
        [painter.id, painter],
        [failingPainter.id, failingPainter],
        [afterFailurePainter.id, afterFailurePainter],
      ]),
    );
    expect(painted).toHaveLength(0);

    renderer.commitFrame(
      camera,
      packet,
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(painted).toHaveLength(1);
    expect(painted[0]?.nodeId).toBe(7);
    expect(painted[0]?.rect).toEqual({ x: 30, y: 40, width: 100, height: 30 });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.id).toBe(failingPainter.id);
    expect(errors[0]?.error).toBeInstanceOf(Error);
    expect(afterFailurePaints).toEqual([9]);

    renderer.commitFrame(
      camera,
      packet,
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(painted).toHaveLength(2);
    expect(afterFailurePaints).toEqual([9, 9]);
    expect(errors).toHaveLength(2);
    renderer.detach();
  });

  it('setDomSlots mounts, updates, recycles and unmounts Level C DOM slots from frames', () => {
    const { host } = createHost(400, 300);
    const events: string[] = [];
    const descriptor: DomSlotDescriptor = {
      poolKey: 'levelc-pool',
      fastScrollFallback: 'live',
      measure: () => ({ width: 120, height: 32 }),
      mount: (el, nodeId) => {
        events.push(`mount:${nodeId}`);
        el.style.pointerEvents = 'auto';
      },
      update: (_el, nodeId) => {
        events.push(`update:${nodeId}`);
      },
      unmount: () => {
        events.push('unmount');
      },
    };
    const domSlots = new Map<string, DomSlotDescriptor>([
      ['levelc-slot', descriptor],
    ]);
    const renderer = new HybridRenderer();
    renderer.attach(asElement(host));
    renderer.setDomSlots(domSlots);

    const layer = host.children.find(
      (child) => child.className === 'tt-dom-slot-layer',
    );
    expect(layer).toBeDefined();
    expect(layer?.style.position).toBe('absolute');
    expect(layer?.style.inset).toBe('0');
    expect(layer?.style.pointerEvents).toBe('none');

    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    };
    const makeFrame = (x: number, y: number): SceneFrameRect => ({
      nodeId: 11,
      rect: { x, y, width: 120, height: 32 },
      surface: 'bg',
      hue: 'blue',
      domSlotId: 'levelc-slot',
    });
    const packetFor = (frame: SceneFrameRect): SceneIRPacket =>
      createPacket({
        frames: [frame],
        widgetSlots: [
          {
            nodeId: frame.nodeId,
            domSlotId: 'levelc-slot',
            rect: frame.rect,
          },
        ],
      });

    renderer.commitFrame(
      camera,
      packetFor(makeFrame(20, 30)),
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(events).toEqual(['mount:11']);
    expect(layer?.children).toHaveLength(1);
    const slotEl = layer?.children[0];
    expect(slotEl?.className).toBe('tt-dom-slot');
    expect(slotEl?.style.left).toBe('20px');
    expect(slotEl?.style.top).toBe('30px');
    expect(slotEl?.style.width).toBe('120px');
    expect(slotEl?.style.height).toBe('32px');
    expect(slotEl?.style.pointerEvents).toBe('auto');

    renderer.commitFrame(
      camera,
      packetFor(makeFrame(50, 60)),
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(events).toEqual(['mount:11', 'update:11']);
    expect(layer?.children).toHaveLength(1);
    expect(layer?.children[0]).toBe(slotEl);
    expect(slotEl?.style.left).toBe('50px');
    expect(slotEl?.style.top).toBe('60px');

    // Leaving the viewport unmounts and returns the element to the pool.
    renderer.commitFrame(
      camera,
      packetFor(makeFrame(5000, 5000)),
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(events).toEqual(['mount:11', 'update:11', 'unmount']);
    expect(layer?.children).toHaveLength(0);

    // Re-entering the viewport reuses the pooled element and remounts it.
    renderer.commitFrame(
      camera,
      packetFor(makeFrame(70, 80)),
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(events).toEqual(['mount:11', 'update:11', 'unmount', 'mount:11']);
    expect(layer?.children).toHaveLength(1);
    expect(layer?.children[0]).toBe(slotEl);

    // Replacing the descriptor map unmounts active slots cleanly.
    renderer.setDomSlots(new Map(domSlots));
    expect(events).toEqual([
      'mount:11',
      'update:11',
      'unmount',
      'mount:11',
      'unmount',
    ]);
    expect(layer?.children).toHaveLength(0);

    renderer.commitFrame(
      camera,
      packetFor(makeFrame(90, 100)),
      createEmptyOverlay(),
      defaultPalette,
      emptyReader,
    );
    expect(events[events.length - 1]).toBe('mount:11');

    renderer.detach();
    expect(events[events.length - 1]).toBe('unmount');
    expect(host.children).toHaveLength(0);
  });
});

describe('LayoutArena Level B/C measurement and SceneFrameRect propagation', () => {
  it('uses customPainter.measure and domSlot.measure for sizing and emits ids on frames', () => {
    const reader = {
      rootId: 1,
      exists: (id: number) => id === 1,
      childrenOf: () => [],
      kind: () => 0,
      traits: () => 0,
      keyOf: () => undefined,
      rawText: () => '',
    } as unknown as DocReader;
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 800,
      viewportHeight: 600,
    };

    const painterMeasure = vi.fn(
      (
        _reader: DocReader,
        _nodeId: number,
        _maxWidth: number,
        _maxHeight: number,
      ) => ({ width: 120, height: 44 }),
    );
    const painter: CustomPainter = {
      id: 'arena-painter',
      measure: painterMeasure,
      paint: () => {},
    };
    const painterArena = new LayoutArena();
    painterArena.setCustomPainters(new Map([[painter.id, painter]]));
    painterArena.compute(
      reader,
      (_reader, nodeId) => ({
        nodeId,
        surface: 'none',
        decor: 'none',
        hue: 'blue',
        customPainterId: painter.id,
      }),
      { padding: 8 },
    );
    expect(painterMeasure).toHaveBeenCalledTimes(1);
    const painterBox = painterArena.getBox(1);
    expect(painterBox?.rect).toEqual({
      x: 8,
      y: 8,
      width: 120,
      height: 44,
    });
    expect(painterBox?.customPainterId).toBe(painter.id);
    expect(painterArena.getExtras(1)?.customPainterId).toBe(painter.id);
    const painterPacket = compileSceneIR(painterArena, camera, reader, 1);
    const painterFrame = painterPacket.frames.find(
      (frame) => frame.nodeId === 1,
    );
    expect(painterFrame?.customPainterId).toBe(painter.id);
    expect(painterFrame?.rect).toEqual(painterBox?.rect);

    const slotMeasure = vi.fn(
      (_reader: DocReader, _nodeId: number, _maxWidth: number) => ({
        width: 90,
        height: 50,
      }),
    );
    const slot: DomSlotDescriptor = {
      poolKey: 'arena-slot-pool',
      measure: slotMeasure,
      mount: () => {},
      update: () => {},
      unmount: () => {},
    };
    const slotArena = new LayoutArena();
    slotArena.compute(
      reader,
      (_reader, nodeId) => ({
        nodeId,
        surface: 'none',
        decor: 'none',
        hue: 'green',
        domSlotId: 'arena-slot-id',
      }),
      { padding: 8, domSlots: new Map([['arena-slot-id', slot]]) },
    );
    expect(slotMeasure).toHaveBeenCalledTimes(1);
    const slotBox = slotArena.getBox(1);
    expect(slotBox?.rect).toEqual({ x: 8, y: 8, width: 90, height: 50 });
    expect(slotBox?.domSlotId).toBe('arena-slot-id');
    expect(slotArena.getExtras(1)?.domSlotId).toBe('arena-slot-id');
    const slotPacket = compileSceneIR(slotArena, camera, reader, 2);
    const slotFrame = slotPacket.frames.find((frame) => frame.nodeId === 1);
    expect(slotFrame?.domSlotId).toBe('arena-slot-id');
    expect(slotFrame?.rect).toEqual(slotBox?.rect);
    expect(slotPacket.widgetSlots).toContainEqual({
      nodeId: 1,
      domSlotId: 'arena-slot-id',
      rect: slotBox?.rect,
    });

    // Fractional or non-finite measurements clamp to positive integers.
    const clampedSlot: DomSlotDescriptor = {
      poolKey: 'clamped-pool',
      measure: () => ({ width: 0.2, height: Number.NaN }),
      mount: () => {},
      update: () => {},
      unmount: () => {},
    };
    const clampedArena = new LayoutArena();
    clampedArena.compute(
      reader,
      (_reader, nodeId) => ({
        nodeId,
        surface: 'none',
        decor: 'none',
        hue: 'amber',
        domSlotId: 'clamped-slot',
      }),
      { padding: 0, domSlots: new Map([['clamped-slot', clampedSlot]]) },
    );
    const clampedBox = clampedArena.getBox(1);
    expect(clampedBox).toBeDefined();
    expect(Number.isInteger(clampedBox?.rect.width)).toBe(true);
    expect(Number.isInteger(clampedBox?.rect.height)).toBe(true);
    expect(clampedBox?.rect.width).toBeGreaterThan(0);
    expect(clampedBox?.rect.height).toBeGreaterThan(0);
  });
});
