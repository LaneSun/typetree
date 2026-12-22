import type { DocReader } from '@typetree/core';
import {
  nowMs,
  type Disposer,
  type PluginProfiler,
  type ProfilePhase,
} from '@typetree/kernel';
import type {
  FrameBudgetSample,
  FrameCamera,
  IRenderer,
  OverlayState,
  Rect,
  RenderFrameProfiler,
  SceneIRPacket,
  Size,
  ThemePaletteSnapshot,
  ViewportSafeInsets,
} from '../contracts.js';
import { snapCameraToDevicePixels } from '../render/pixel-snap.js';

export interface EnsureVisibleOptions {
  readonly padPx?: number;
  readonly insets?: Partial<ViewportSafeInsets>;
}

export interface ComputedFrame {
  readonly packet: SceneIRPacket;
  readonly overlay: OverlayState;
  readonly palette: ThemePaletteSnapshot;
  readonly reader?: DocReader;
}

export interface ScrollBounds {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly maxScrollX: number;
  readonly maxScrollY: number;
  readonly viewWidth: number;
  readonly viewHeight: number;
  readonly worldViewWidth: number;
  readonly worldViewHeight: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly zoom: number;
  readonly minScrollY?: number;
  readonly topInsetPx?: number;
}

export interface ViewportClockOptions {
  readonly renderer: IRenderer;
  readonly onComputeFrame: (camera: FrameCamera) => ComputedFrame;
  readonly initialCamera?: Partial<FrameCamera>;
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly overscrollPad?: number;
  readonly wheelZoomSensitivity?: number;
  readonly scrollLinePx?: number;
  readonly onCameraChange?: (camera: FrameCamera) => void;
  readonly requestFrame?: (cb: FrameRequestCallback) => number;
  readonly cancelFrame?: (handle: number) => void;
  readonly now?: () => number;
  readonly stickyInsetsProvider?: () => Partial<ViewportSafeInsets>;
  readonly getUnitRowStep?: () => number;
}

function hasDomPoolActiveCount(
  renderer: IRenderer,
): renderer is IRenderer & { getDomPoolActiveCount(): number } {
  const candidate: unknown = renderer;
  if (typeof candidate !== 'object' || candidate === null) return false;
  if (!('getDomPoolActiveCount' in candidate)) return false;
  const value = (candidate as { getDomPoolActiveCount?: unknown }).getDomPoolActiveCount;
  return typeof value === 'function';
}

export class ViewportLayoutController {
  readonly pluginProfiler: PluginProfiler = {
    onPhase: (pluginId: string, _phase: ProfilePhase, ms: number): void => {
      this.recordPluginTiming(pluginId, ms);
    },
  };

  private readonly renderer: IRenderer;
  private readonly onComputeFrame: (camera: FrameCamera) => ComputedFrame;
  private readonly onCameraChange: ((camera: FrameCamera) => void) | undefined;
  private readonly minZoom: number;
  private readonly maxZoom: number;
  private readonly overscrollPad: number;
  private readonly wheelZoomSensitivity: number;
  private readonly scrollLinePx: number;
  private readonly now: () => number;
  private readonly requestFrame: (cb: FrameRequestCallback) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly stickyInsetsProvider:
    | (() => Partial<ViewportSafeInsets>)
    | undefined;
  private readonly getUnitRowStep: (() => number) | undefined;

  private readonly camera: Float64Array = new Float64Array(5);

  private contentSize: Size = { width: 0, height: 0 };
  private hasContentSize = false;
  private topInsetPx = 0;

  private dirty = false;
  private inFlush = false;
  private disposed = false;
  private frameScheduled = false;
  private rafHandle: number | null = null;
  private scheduleToken = 0;

  private measureQueue: Array<() => void> = [];
  private mutateQueue: Array<() => void> = [];

  private readonly pluginTimings = new Map<string, number>();
  private readonly metricsSubscribers = new Set<(bounds: ScrollBounds) => void>();
  private profiler: RenderFrameProfiler | null = null;

  private host: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private dprMediaQuery: MediaQueryList | null = null;
  private dprMediaListener: (() => void) | null = null;

  private panning = false;
  private panPointerId: number | null = null;
  private panLastX = 0;
  private panLastY = 0;
  private panPrevCursor = '';
  private spaceHeld = false;
  private blurTarget: Window | null = null;

  constructor(options: ViewportClockOptions) {
    this.renderer = options.renderer;
    this.onComputeFrame = options.onComputeFrame;
    this.onCameraChange = options.onCameraChange;
    this.minZoom = options.minZoom ?? 0.25;
    this.maxZoom = options.maxZoom ?? 4;
    this.overscrollPad = options.overscrollPad ?? 0;
    this.wheelZoomSensitivity = options.wheelZoomSensitivity ?? 0.0015;
    this.scrollLinePx = options.scrollLinePx ?? 20;
    this.now = options.now ?? nowMs;
    this.stickyInsetsProvider = options.stickyInsetsProvider;
    this.getUnitRowStep = options.getUnitRowStep;

    let fallbackNextId = 1;
    const fallbackTimers = new Map<number, ReturnType<typeof setTimeout>>();
    const defaultRequestFrame = (cb: FrameRequestCallback): number => {
      if (typeof requestAnimationFrame === 'function') {
        return requestAnimationFrame(cb);
      }
      const id = fallbackNextId++;
      const timer = setTimeout(() => {
        fallbackTimers.delete(id);
        cb(this.now());
      }, 16);
      fallbackTimers.set(id, timer);
      return id;
    };
    const defaultCancelFrame = (handle: number): void => {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(handle);
        return;
      }
      const timer = fallbackTimers.get(handle);
      if (timer !== undefined) {
        fallbackTimers.delete(handle);
        clearTimeout(timer);
      }
    };
    this.requestFrame = options.requestFrame ?? defaultRequestFrame;
    if (options.cancelFrame) {
      this.cancelFrame = options.cancelFrame;
    } else if (options.requestFrame) {
      this.cancelFrame = () => {};
    } else {
      this.cancelFrame = defaultCancelFrame;
    }

    this.camera[0] = 0;
    this.camera[1] = 0;
    this.camera[2] = 1;
    this.camera[3] = 0;
    this.camera[4] = 0;

    const initial = options.initialCamera;
    if (initial) {
      if (initial.x !== undefined) this.camera[0] = initial.x;
      if (initial.y !== undefined) this.camera[1] = initial.y;
      if (initial.zoom !== undefined) this.camera[2] = initial.zoom;
      if (initial.viewportWidth !== undefined) this.camera[3] = initial.viewportWidth;
      if (initial.viewportHeight !== undefined) this.camera[4] = initial.viewportHeight;
    }
    this.clampCamera();
  }

  getCamera(): FrameCamera {
    return {
      x: this.camera[0] ?? 0,
      y: this.camera[1] ?? 0,
      zoom: this.camera[2] ?? 1,
      viewportWidth: this.camera[3] ?? 0,
      viewportHeight: this.camera[4] ?? 0,
    };
  }

  getRenderCamera(): FrameCamera {
    return snapCameraToDevicePixels(
      this.getCamera(),
      this.getDpr(),
      this.getUnitRowStep?.(),
    );
  }

  getContentSize(): Size {
    return {
      width: this.contentSize.width,
      height: this.contentSize.height,
    };
  }

  getTopInsetPx(): number {
    return this.topInsetPx;
  }

  setTopInsetPx(px: number): void {
    const next =
      typeof px === 'number' && Number.isFinite(px) && px > 0 ? px : 0;
    if (Math.abs(next - this.topInsetPx) <= 0.25) return;
    this.topInsetPx = next;
    // Intentionally DO NOT call this.clampCamera() here so toggling a
    // floating sticky toolbar NEVER causes the canvas to jump vertically.
    this.markDirty();
  }

  private computeMinScrollY(zoom: number): number {
    return this.topInsetPx > 0 && zoom > 0 ? -this.topInsetPx / zoom : 0;
  }

  getScrollBounds(): ScrollBounds {
    const zoom = this.camera[2] ?? 1;
    const viewportWidth = this.camera[3] ?? 0;
    const viewportHeight = this.camera[4] ?? 0;
    const scrollX = this.camera[0] ?? 0;
    const scrollY = this.camera[1] ?? 0;
    const viewWidth = zoom > 0 ? viewportWidth / zoom : viewportWidth;
    const viewHeight = zoom > 0 ? viewportHeight / zoom : viewportHeight;
    const effOverscrollX =
      this.contentSize.width > viewWidth ? this.overscrollPad : 0;
    const effOverscrollY =
      this.contentSize.height > viewHeight ? this.overscrollPad : 0;
    const contentWidth = this.hasContentSize
      ? this.contentSize.width + effOverscrollX
      : Math.max(viewWidth, scrollX + viewWidth);
    const contentHeight = this.hasContentSize
      ? this.contentSize.height + effOverscrollY
      : Math.max(viewHeight, scrollY + viewHeight);
    const maxScrollX = Math.max(0, contentWidth - viewWidth);
    const maxScrollY = Math.max(0, contentHeight - viewHeight);
    const minScrollY = this.computeMinScrollY(zoom);
    return {
      scrollX,
      scrollY,
      maxScrollX,
      maxScrollY,
      ...(this.topInsetPx > 0
        ? { minScrollY, topInsetPx: this.topInsetPx }
        : {}),
      viewWidth,
      viewHeight,
      worldViewWidth: viewWidth,
      worldViewHeight: viewHeight,
      contentWidth,
      contentHeight,
      viewportWidth,
      viewportHeight,
      zoom,
    };
  }

  fitRect(rect: Rect, padPx = 16, maxAutoZoom = 1): void {
    const viewportW = this.camera[3] ?? 0;
    const viewportH = this.camera[4] ?? 0;
    if (viewportW <= 0 || viewportH <= 0) return;

    const safePad = Math.max(0, Number.isFinite(padPx) ? padPx : 0);
    const availW = Math.max(1, viewportW - safePad * 2);
    const availH = Math.max(1, viewportH - safePad * 2);
    const upperZoom = Math.max(
      this.minZoom,
      Math.min(
        this.maxZoom,
        Number.isFinite(maxAutoZoom) && maxAutoZoom > 0 ? maxAutoZoom : 1,
      ),
    );
    const fitZoom = Math.min(
      availW / Math.max(1, rect.width),
      availH / Math.max(1, rect.height),
    );
    const nextZoom = Math.max(this.minZoom, Math.min(upperZoom, fitZoom));
    const worldViewW = viewportW / nextZoom;
    const worldViewH = viewportH / nextZoom;
    const rawX =
      rect.width < worldViewW
        ? rect.x - (worldViewW - rect.width) / 2
        : rect.x - safePad / nextZoom;
    const rawY =
      rect.height < worldViewH
        ? rect.y - (worldViewH - rect.height) / 2
        : rect.y - safePad / nextZoom;

    const clamped = this.clampXY(rawX, rawY, nextZoom);
    const scale = nextZoom * this.getDpr();
    const snapped = this.clampXY(
      Math.round(clamped.x * scale) / scale,
      Math.round(clamped.y * scale) / scale,
      nextZoom,
    );
    if (
      snapped.x === (this.camera[0] ?? 0) &&
      snapped.y === (this.camera[1] ?? 0) &&
      nextZoom === (this.camera[2] ?? 1)
    ) {
      return;
    }
    this.camera[2] = nextZoom;
    this.camera[0] = snapped.x;
    this.camera[1] = snapped.y;
    this.notifyCameraChange();
    this.markDirty();
  }

  fitContent(padPx = 16): void {
    if (
      !this.hasContentSize ||
      this.contentSize.width <= 0 ||
      this.contentSize.height <= 0
    ) {
      return;
    }
    this.fitRect(
      {
        x: 0,
        y: 0,
        width: this.contentSize.width,
        height: this.contentSize.height,
      },
      padPx,
      1,
    );
  }

  subscribeMetrics(cb: (bounds: ScrollBounds) => void): Disposer {
    this.metricsSubscribers.add(cb);
    return (): void => {
      this.metricsSubscribers.delete(cb);
    };
  }

  recordPluginTiming(pluginId: string, ms: number): void {
    this.pluginTimings.set(pluginId, (this.pluginTimings.get(pluginId) ?? 0) + ms);
  }

  reportPluginCircuitBreak(pluginId: string, error: unknown): void {
    this.profiler?.onPluginCircuitBreak?.(pluginId, error);
  }

  setProfiler(profiler: RenderFrameProfiler | null): void {
    this.profiler = profiler;
  }

  markDirty(): void {
    this.dirty = true;
    this.scheduleFrame();
  }

  requestRender(): void {
    this.markDirty();
  }

  scheduleMeasure(fn: () => void): void {
    this.measureQueue.push(fn);
    this.scheduleFrame();
  }

  scheduleMutate(fn: () => void): void {
    this.mutateQueue.push(fn);
    this.scheduleFrame();
  }

  flushNow(): void {
    if (this.disposed || this.inFlush) return;
    this.inFlush = true;
    try {
      if (this.rafHandle !== null) {
        this.cancelFrame(this.rafHandle);
        this.rafHandle = null;
      }
      this.frameScheduled = false;
      this.scheduleToken += 1;

      const frameStart = this.now();
      let layoutMs = 0;
      let paintMs = 0;

      // Phase 1 — Camera & Layout Pass
      this.dirty = false;
      let layoutStart = this.now();
      let renderCamera = this.getRenderCamera();
      let computed = this.onComputeFrame(renderCamera);
      layoutMs += this.now() - layoutStart;

      const nextContentSize = computed.packet.contentSize;
      const phase1SizeChanged =
        !this.hasContentSize ||
        nextContentSize.width !== this.contentSize.width ||
        nextContentSize.height !== this.contentSize.height;
      this.contentSize = nextContentSize;
      this.hasContentSize = true;
      if (this.clampCamera()) {
        this.notifyCameraChange();
        this.dirty = true;
        renderCamera = this.getRenderCamera();
      } else if (phase1SizeChanged) {
        this.notifyMetrics();
      }

      // Phase 2 — Read Phase (measure callbacks)
      let measureIterations = 0;
      while (this.measureQueue.length > 0 && measureIterations < 4) {
        measureIterations += 1;
        const batch = this.measureQueue;
        this.measureQueue = [];
        for (const fn of batch) fn();
      }

      // Recompute in the same tick when dirty changes occurred during Read Phase.
      let recomputePasses = 0;
      while (this.dirty && recomputePasses < 2) {
        recomputePasses += 1;
        this.dirty = false;
        renderCamera = this.getRenderCamera();
        layoutStart = this.now();
        computed = this.onComputeFrame(renderCamera);
        layoutMs += this.now() - layoutStart;
        const recomputedSize = computed.packet.contentSize;
        const recomputeSizeChanged =
          !this.hasContentSize ||
          recomputedSize.width !== this.contentSize.width ||
          recomputedSize.height !== this.contentSize.height;
        this.contentSize = recomputedSize;
        this.hasContentSize = true;
        if (this.clampCamera()) {
          this.notifyCameraChange();
          this.dirty = true;
          renderCamera = this.getRenderCamera();
        } else if (recomputeSizeChanged) {
          this.notifyMetrics();
        }
      }

      // Phase 3 — Write / Commit Phase (mutate callbacks + synchronous commit)
      const mutateBatch = this.mutateQueue;
      this.mutateQueue = [];
      for (const fn of mutateBatch) fn();

      const paintStart = this.now();
      renderCamera = this.getRenderCamera();
      this.renderer.commitFrame(
        renderCamera,
        computed.packet,
        computed.overlay,
        computed.palette,
        computed.reader,
      );
      paintMs = this.now() - paintStart;

      // Profiler sample emission
      let slowPluginId: string | undefined;
      let slowPluginMs: number | undefined;
      for (const [pluginId, ms] of this.pluginTimings) {
        if (slowPluginMs === undefined || ms > slowPluginMs) {
          slowPluginId = pluginId;
          slowPluginMs = ms;
        }
      }
      this.pluginTimings.clear();

      const domPoolActive = hasDomPoolActiveCount(this.renderer)
        ? this.renderer.getDomPoolActiveCount()
        : Math.min(
            computed.packet.textRuns.length + computed.packet.widgetSlots.length,
            600,
          );

      const sample: FrameBudgetSample = {
        frameMs: this.now() - frameStart,
        layoutMs,
        paintMs,
        domPoolActive,
        ...(slowPluginId !== undefined ? { slowPluginId, slowPluginMs } : {}),
      };
      this.profiler?.onFrame(sample);
    } finally {
      this.inFlush = false;
      if (
        !this.disposed &&
        (this.dirty || this.measureQueue.length > 0 || this.mutateQueue.length > 0)
      ) {
        this.scheduleFrame();
      }
    }
  }

  setContentSize(size: Size): void {
    const changed =
      !this.hasContentSize ||
      size.width !== this.contentSize.width ||
      size.height !== this.contentSize.height;
    this.contentSize = size;
    this.hasContentSize = true;
    if (this.clampCamera()) {
      this.notifyCameraChange();
    } else if (changed) {
      this.notifyMetrics();
    }
  }

  setViewportSize(width: number, height: number, dpr?: number): void {
    this.camera[3] = width;
    this.camera[4] = height;
    this.clampCamera();
    this.renderer.resize(width, height, dpr ?? this.getDpr());
    this.notifyCameraChange();
    this.markDirty();
  }

  scrollTo(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const clamped = this.clampXY(x, y, this.camera[2] ?? 1);
    if (clamped.x === (this.camera[0] ?? 0) && clamped.y === (this.camera[1] ?? 0)) {
      return;
    }
    this.camera[0] = clamped.x;
    this.camera[1] = clamped.y;
    this.notifyCameraChange();
    this.markDirty();
  }

  scrollBy(dx: number, dy: number): void {
    this.scrollTo((this.camera[0] ?? 0) + dx, (this.camera[1] ?? 0) + dy);
  }

  zoomAt(nextZoom: number, screenX: number, screenY: number): void {
    if (!Number.isFinite(nextZoom) || !Number.isFinite(screenX) || !Number.isFinite(screenY)) {
      return;
    }
    const prevX = this.camera[0] ?? 0;
    const prevY = this.camera[1] ?? 0;
    const oldZoom = this.camera[2] ?? 1;
    const clampedZoom = Math.max(this.minZoom, Math.min(this.maxZoom, nextZoom));
    const worldX = prevX + screenX / oldZoom;
    const worldY = prevY + screenY / oldZoom;
    const rawX = worldX - screenX / clampedZoom;
    const rawY = worldY - screenY / clampedZoom;
    const clamped = this.clampXY(rawX, rawY, clampedZoom);
    if (clampedZoom === oldZoom && clamped.x === prevX && clamped.y === prevY) {
      return;
    }
    this.camera[2] = clampedZoom;
    this.camera[0] = clamped.x;
    this.camera[1] = clamped.y;
    this.notifyCameraChange();
    this.markDirty();
  }

  setZoom(zoom: number, anchorScreenX?: number, anchorScreenY?: number): void {
    const ax = anchorScreenX ?? (this.camera[3] ?? 0) / 2;
    const ay = anchorScreenY ?? (this.camera[4] ?? 0) / 2;
    this.zoomAt(zoom, ax, ay);
  }

  ensureVisible(
    rect: Rect,
    padOrOptions: number | EnsureVisibleOptions = 16,
  ): void {
    const zoom = this.camera[2] ?? 1;
    const x = this.camera[0] ?? 0;
    const y = this.camera[1] ?? 0;
    const viewW = (this.camera[3] ?? 0) / zoom;
    const viewH = (this.camera[4] ?? 0) / zoom;
    if (viewW <= 0 || viewH <= 0) return;

    let padPx = 16;
    let rawInsets: Partial<ViewportSafeInsets> | undefined;
    if (typeof padOrOptions === 'number') {
      padPx = padOrOptions;
    } else if (padOrOptions !== null && typeof padOrOptions === 'object') {
      padPx = padOrOptions.padPx ?? 16;
      rawInsets = padOrOptions.insets;
    }

    const safeNumber = (value: number | undefined): number =>
      value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
    let insetTop = safeNumber(rawInsets?.top);
    let insetBottom = safeNumber(rawInsets?.bottom);
    let insetLeft = safeNumber(rawInsets?.left);
    let insetRight = safeNumber(rawInsets?.right);

    const maxInsetV = viewH * 0.7;
    const insetSumV = insetTop + insetBottom;
    if (insetSumV > maxInsetV && insetSumV > 0) {
      const scale = maxInsetV / insetSumV;
      insetTop *= scale;
      insetBottom *= scale;
    }
    const maxInsetH = viewW * 0.7;
    const insetSumH = insetLeft + insetRight;
    if (insetSumH > maxInsetH && insetSumH > 0) {
      const scale = maxInsetH / insetSumH;
      insetLeft *= scale;
      insetRight *= scale;
    }

    const padWorld =
      Math.max(0, Number.isFinite(padPx) ? padPx : 0) / zoom;
    const availW = Math.max(1, viewW - insetLeft - insetRight);
    const availH = Math.max(1, viewH - insetTop - insetBottom);
    const padX = Math.min(padWorld, availW * 0.35);
    const padY = Math.min(padWorld, availH * 0.35);

    const safeLeft = x + insetLeft + padX;
    const safeRight = x + viewW - insetRight - padX;
    const safeTop = y + insetTop + padY;
    const safeBottom = y + viewH - insetBottom - padY;
    const safeSpanW = Math.max(0, safeRight - safeLeft);
    const safeSpanH = Math.max(0, safeBottom - safeTop);

    let nextX = x;
    if (rect.x < safeLeft) {
      nextX = rect.x - insetLeft - padX;
    } else if (rect.x + rect.width > safeRight) {
      nextX =
        rect.width > safeSpanW
          ? rect.x - insetLeft - padX
          : rect.x + rect.width + insetRight + padX - viewW;
    }

    let nextY = y;
    if (rect.y < safeTop) {
      nextY = rect.y - insetTop - padY;
    } else if (rect.y + rect.height > safeBottom) {
      nextY =
        rect.height > safeSpanH
          ? rect.y - insetTop - padY
          : rect.y + rect.height + insetBottom + padY - viewH;
    }

    this.scrollTo(nextX, nextY);
  }

  handleKeyDown(
    e: KeyboardEvent,
    insets?: Partial<ViewportSafeInsets>,
  ): boolean {
    if (e.defaultPrevented) return false;
    if (this.isEditableTarget(e.target)) return false;

    const zoom = this.camera[2] ?? 1;
    const viewportHeight = this.camera[4] ?? 0;
    const viewportWidth = this.camera[3] ?? 0;
    const key = e.key;
    const mod = e.ctrlKey || e.metaKey;
    const effectiveInsets = insets ?? this.stickyInsetsProvider?.() ?? {};
    const safeInset = (value: number | undefined): number =>
      value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
    const insetTop = safeInset(effectiveInsets.top);
    const insetBottom = safeInset(effectiveInsets.bottom);
    const insetLeft = safeInset(effectiveInsets.left);
    const insetRight = safeInset(effectiveInsets.right);

    if (key === 'PageDown') {
      if (e.shiftKey) {
        const pageW = Math.max(
          40,
          viewportWidth / zoom - insetLeft - insetRight,
        );
        this.scrollBy(pageW * 0.85, 0);
      } else {
        const pageH = Math.max(
          40,
          viewportHeight / zoom - insetTop - insetBottom,
        );
        this.scrollBy(0, pageH * 0.85);
      }
      e.preventDefault();
      return true;
    }
    if (key === 'PageUp') {
      if (e.shiftKey) {
        const pageW = Math.max(
          40,
          viewportWidth / zoom - insetLeft - insetRight,
        );
        this.scrollBy(-pageW * 0.85, 0);
      } else {
        const pageH = Math.max(
          40,
          viewportHeight / zoom - insetTop - insetBottom,
        );
        this.scrollBy(0, -pageH * 0.85);
      }
      e.preventDefault();
      return true;
    }
    if (mod && key === 'Home') {
      this.scrollTo(0, 0);
      e.preventDefault();
      return true;
    }
    if (mod && key === 'End') {
      const bounds = this.getScrollBounds();
      this.scrollTo(0, bounds.maxScrollY);
      e.preventDefault();
      return true;
    }
    if (mod && (key === '=' || key === '+')) {
      this.setZoom(zoom * 1.15);
      e.preventDefault();
      return true;
    }
    if (mod && key === '-') {
      this.setZoom(zoom / 1.15);
      e.preventDefault();
      return true;
    }
    if (mod && key === '0') {
      this.setZoom(1);
      e.preventDefault();
      return true;
    }
    return false;
  }

  isPanning(): boolean {
    return this.panning || this.spaceHeld;
  }

  private isEditableTarget(target: EventTarget | null | undefined): boolean {
    if (target === null || target === undefined || typeof target !== 'object') {
      return false;
    }
    const element = target as {
      tagName?: unknown;
      isContentEditable?: unknown;
    };
    const tagName =
      typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
    return (
      tagName === 'INPUT' ||
      tagName === 'TEXTAREA' ||
      element.isContentEditable === true
    );
  }

  attach(host: HTMLElement): void {
    if (this.host) this.detach();
    this.host = host;

    host.addEventListener('wheel', this.onWheel, { passive: false });
    host.addEventListener('pointerdown', this.onPointerDown);
    host.addEventListener('pointermove', this.onPointerMove);
    host.addEventListener('pointerup', this.onPointerUp);
    host.addEventListener('pointercancel', this.onPointerCancel);
    host.addEventListener('lostpointercapture', this.onLostPointerCapture);
    host.addEventListener('auxclick', this.onAuxClick);
    host.addEventListener('keydown', this.onKeyDown);
    host.addEventListener('keyup', this.onKeyUp);
    const docWin = host.ownerDocument?.defaultView ?? null;
    if (docWin !== null) {
      docWin.addEventListener('blur', this.onWindowBlur);
      this.blurTarget = docWin;
    }

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries: ResizeObserverEntry[]): void => {
        if (!this.host) return;
        const entry = entries[0];
        const dpr = this.getDpr();
        const devBox = (
          entry as
            | (ResizeObserverEntry & {
                readonly devicePixelContentBoxSize?: ReadonlyArray<{
                  readonly inlineSize: number;
                  readonly blockSize: number;
                }>;
              })
            | undefined
        )?.devicePixelContentBoxSize?.[0];
        let width = 0;
        let height = 0;
        if (
          devBox !== undefined &&
          devBox.inlineSize > 0 &&
          devBox.blockSize > 0
        ) {
          width = devBox.inlineSize / dpr;
          height = devBox.blockSize / dpr;
        } else {
          width = entry ? entry.contentRect.width : 0;
          height = entry ? entry.contentRect.height : 0;
          if (!(width > 0)) width = this.host.clientWidth;
          if (!(height > 0)) height = this.host.clientHeight;
          const physW = Math.round(width * dpr);
          const physH = Math.round(height * dpr);
          if (physW > 0 && physH > 0) {
            width = physW / dpr;
            height = physH / dpr;
          }
        }
        this.syncHostSize(width, height);
      });
      try {
        observer.observe(host, { box: 'device-pixel-content-box' });
      } catch {
        observer.observe(host);
      }
      this.resizeObserver = observer;
    }

    this.watchDpr();
    this.syncHostSize(host.clientWidth, host.clientHeight);
  }

  detach(): void {
    this.unwatchDpr();
    if (this.blurTarget !== null) {
      this.blurTarget.removeEventListener('blur', this.onWindowBlur);
      this.blurTarget = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    const host = this.host;
    if (host) {
      if (this.panning && this.panPointerId !== null) {
        try {
          host.releasePointerCapture?.(this.panPointerId);
        } catch {
          // ignore capture release failures
        }
      }
      if (this.panning) {
        host.style.cursor = this.panPrevCursor;
      }
      host.removeEventListener('wheel', this.onWheel, false);
      host.removeEventListener('pointerdown', this.onPointerDown);
      host.removeEventListener('pointermove', this.onPointerMove);
      host.removeEventListener('pointerup', this.onPointerUp);
      host.removeEventListener('pointercancel', this.onPointerCancel);
      host.removeEventListener('lostpointercapture', this.onLostPointerCapture);
      host.removeEventListener('auxclick', this.onAuxClick);
      host.removeEventListener('keydown', this.onKeyDown);
      host.removeEventListener('keyup', this.onKeyUp);
    }

    this.panning = false;
    this.panPointerId = null;
    this.spaceHeld = false;
    this.host = null;
  }

  dispose(): void {
    this.unwatchDpr();
    this.detach();
    if (this.rafHandle !== null) {
      this.cancelFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.frameScheduled = false;
    this.scheduleToken += 1;
    this.measureQueue = [];
    this.mutateQueue = [];
    this.metricsSubscribers.clear();
    this.disposed = true;
  }

  private scheduleFrame(): void {
    if (this.disposed || this.frameScheduled || this.inFlush) return;
    this.frameScheduled = true;
    const token = ++this.scheduleToken;
    const handle = this.requestFrame(() => {
      if (this.scheduleToken !== token) return;
      this.rafHandle = null;
      this.frameScheduled = false;
      this.flushNow();
    });
    if (this.scheduleToken === token && this.frameScheduled) {
      this.rafHandle = handle;
    }
  }

  private notifyCameraChange(): void {
    this.onCameraChange?.(this.getCamera());
    this.notifyMetrics();
  }

  private notifyMetrics(): void {
    if (this.metricsSubscribers.size === 0) return;
    const bounds = this.getScrollBounds();
    for (const cb of [...this.metricsSubscribers]) {
      cb(bounds);
    }
  }

  private getDpr(): number {
    const ownerDpr = this.host?.ownerDocument?.defaultView?.devicePixelRatio;
    if (
      typeof ownerDpr === 'number' &&
      Number.isFinite(ownerDpr) &&
      ownerDpr > 0
    ) {
      return ownerDpr;
    }
    if (typeof window === 'undefined') return 1;
    const dpr = window.devicePixelRatio;
    return typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0
      ? dpr
      : 1;
  }

  private watchDpr(): void {
    this.unwatchDpr();
    const host = this.host;
    if (host === null) return;
    const docWin = host.ownerDocument?.defaultView ?? null;
    const dpr = this.getDpr();
    const queryStr = '(resolution: ' + dpr + 'dppx)';
    let query: MediaQueryList;
    if (typeof docWin?.matchMedia === 'function') {
      try {
        query = docWin.matchMedia(queryStr);
      } catch {
        return;
      }
    } else if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function'
    ) {
      try {
        query = window.matchMedia(queryStr);
      } catch {
        return;
      }
    } else {
      return;
    }
    const listener = (): void => {
      this.watchDpr();
      const currentHost = this.host;
      if (currentHost === null) return;
      const width = this.camera[3] || currentHost.clientWidth;
      const height = this.camera[4] || currentHost.clientHeight;
      this.syncHostSize(width, height);
    };
    try {
      if (typeof query.addEventListener === 'function') {
        query.addEventListener('change', listener);
      } else {
        query.addListener?.(listener);
      }
    } catch {
      return;
    }
    this.dprMediaQuery = query;
    this.dprMediaListener = listener;
  }

  private unwatchDpr(): void {
    const query = this.dprMediaQuery;
    const listener = this.dprMediaListener;
    this.dprMediaQuery = null;
    this.dprMediaListener = null;
    if (query === null || listener === null) return;
    try {
      if (typeof query.removeEventListener === 'function') {
        query.removeEventListener('change', listener);
      }
    } catch {
      // ignore media query listener removal failures
    }
    try {
      query.removeListener?.(listener);
    } catch {
      // ignore deprecated listener removal failures
    }
  }

  private syncHostSize(width: number, height: number): void {
    if (!(width > 0 && height > 0)) return;
    const prevW = this.camera[3] ?? 0;
    const prevH = this.camera[4] ?? 0;
    this.camera[3] = width;
    this.camera[4] = height;
    const clamped = this.clampCamera();
    if (clamped || width !== prevW || height !== prevH) {
      this.notifyCameraChange();
    }
    this.renderer.resize(width, height, this.getDpr());
    this.dirty = true;
    if (this.inFlush) {
      return;
    }
    this.flushNow();
  }

  private clampCamera(): boolean {
    const prevX = this.camera[0] ?? 0;
    const prevY = this.camera[1] ?? 0;
    const prevZoom = this.camera[2] ?? 1;
    let zoom = prevZoom;
    if (zoom < this.minZoom) zoom = this.minZoom;
    else if (zoom > this.maxZoom) zoom = this.maxZoom;
    this.camera[2] = zoom;

    const clamped = this.clampXY(prevX, prevY, zoom);
    this.camera[0] = clamped.x;
    this.camera[1] = clamped.y;
    return clamped.x !== prevX || clamped.y !== prevY || zoom !== prevZoom;
  }

  private clampXY(x: number, y: number, zoom: number): { x: number; y: number } {
    const minY = this.computeMinScrollY(zoom);
    if (this.hasContentSize) {
      const viewW = (this.camera[3] ?? 0) / zoom;
      const viewH = (this.camera[4] ?? 0) / zoom;
      const effOverscrollX =
        this.contentSize.width > viewW ? this.overscrollPad : 0;
      const effOverscrollY =
        this.contentSize.height > viewH ? this.overscrollPad : 0;
      const maxX = Math.max(
        0,
        this.contentSize.width - viewW + effOverscrollX,
      );
      const maxY = Math.max(
        0,
        this.contentSize.height - viewH + effOverscrollY,
      );
      return {
        x: Math.min(Math.max(0, x), maxX),
        y: Math.min(Math.max(minY, y), maxY),
      };
    }
    return { x: Math.max(0, x), y: Math.max(minY, y) };
  }

  private readonly onWheel = (e: WheelEvent): void => {
    const host = this.host;
    if (!host) return;

    let factor = 1;
    if (e.deltaMode === 1) {
      factor = this.scrollLinePx;
    } else if (e.deltaMode === 2) {
      factor = (this.camera[4] ?? 0) * 0.85;
    }
    const dx = e.deltaX * factor;
    const dy = e.deltaY * factor;

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = host.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const zoom = this.camera[2] ?? 1;
      const isPinch =
        e.ctrlKey &&
        e.deltaMode === 0 &&
        ((Math.abs(e.deltaY) < 40 && !Number.isInteger(e.deltaY)) ||
          Math.abs(e.deltaY) <= 20);
      const sensitivity = isPinch
        ? this.wheelZoomSensitivity * 4
        : this.wheelZoomSensitivity;
      const clampedDy = Math.max(-240, Math.min(240, dy));
      const rawFactor = Math.exp(-clampedDy * sensitivity);
      const zoomFactor = Math.max(0.75, Math.min(1.33, rawFactor));
      this.zoomAt(zoom * zoomFactor, localX, localY);
      return;
    }

    e.preventDefault();
    const zoom = this.camera[2] ?? 1;
    if (e.shiftKey) {
      const horizontalDelta =
        Math.abs(dx) >= Math.abs(dy) ? dx : dy;
      this.scrollBy(horizontalDelta / zoom, 0);
    } else {
      this.scrollBy(dx / zoom, dy / zoom);
    }
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    const isMiddle = e.button === 1;
    const isSpaceLeft = e.button === 0 && this.spaceHeld;
    if (!isMiddle && !isSpaceLeft) return;
    const host = this.host;
    if (!host) return;
    const target = e.target as
      | (EventTarget & { closest?: (selector: string) => Element | null })
      | null
      | undefined;
    if (target !== null && target !== undefined && typeof target.closest === 'function') {
      let controlHit: Element | null = null;
      try {
        controlHit = target.closest(
          '[data-tt-widget-control], [data-tt-scrollbar], [data-tt-inline-editor]',
        );
      } catch {
        controlHit = null;
      }
      if (controlHit !== null) return;
    }
    e.preventDefault();
    this.panning = true;
    this.panPointerId = e.pointerId;
    this.panLastX = e.clientX;
    this.panLastY = e.clientY;
    this.panPrevCursor = host.style.cursor;
    host.style.cursor = 'grabbing';
    try {
      host.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore pointer capture failures
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.panning) return;
    if (this.panPointerId !== null && e.pointerId !== this.panPointerId) return;
    const dx = e.clientX - this.panLastX;
    const dy = e.clientY - this.panLastY;
    this.panLastX = e.clientX;
    this.panLastY = e.clientY;
    const zoom = this.camera[2] ?? 1;
    this.scrollBy(-dx / zoom, -dy / zoom);
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    this.finishPan(e);
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    this.finishPan(e);
  };

  private readonly onLostPointerCapture = (e: PointerEvent): void => {
    this.finishPan(e);
  };

  private readonly onAuxClick = (e: MouseEvent): void => {
    if (e.button === 1) {
      e.preventDefault();
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (
      e.code === 'Space' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !this.isEditableTarget(e.target)
    ) {
      this.spaceHeld = true;
    }
    this.handleKeyDown(e);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      this.spaceHeld = false;
    }
  };

  private readonly onWindowBlur = (): void => {
    this.spaceHeld = false;
  };

  private finishPan(e: PointerEvent): void {
    if (!this.panning) return;
    if (this.panPointerId !== null && e.pointerId !== this.panPointerId) return;
    const pointerId = this.panPointerId;
    this.panning = false;
    this.panPointerId = null;
    const host = this.host;
    if (host) {
      if (pointerId !== null) {
        try {
          host.releasePointerCapture?.(pointerId);
        } catch {
          // ignore capture release failures
        }
      }
      host.style.cursor = this.panPrevCursor;
    }
  }
}
