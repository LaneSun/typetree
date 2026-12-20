import type { DocReader } from '@typetree/core';
import type {
  ColResizeGuide,
  CustomPainter,
  DomSlotDescriptor,
  FrameCamera,
  HandleKind,
  IRenderer,
  OverlayCursorVisual,
  OverlayRangeVisual,
  OverlayState,
  Rect,
  SceneIRPacket,
  ThemePaletteSnapshot,
} from '../contracts.js';
import {
  paintBackgroundCanvas,
  paintOverflowTextRuns,
  type PainterErrorCallback,
} from './bg-canvas.js';
import { FlatDomPool } from './dom-pool.js';

export interface OverlayPainterHooks {
  paintRange?(
    ctx: CanvasRenderingContext2D,
    camera: FrameCamera,
    range: OverlayRangeVisual,
    palette: ThemePaletteSnapshot,
    hoveredHandle?: HandleKind | null,
    activeHandle?: HandleKind | null,
  ): void;
  paintCursor?(
    ctx: CanvasRenderingContext2D,
    camera: FrameCamera,
    cursor: OverlayCursorVisual,
    palette: ThemePaletteSnapshot,
  ): void;
  paintSearch?(
    ctx: CanvasRenderingContext2D,
    camera: FrameCamera,
    highlights: readonly Rect[],
    activeHighlight: Rect | null,
    palette: ThemePaletteSnapshot,
  ): void;
  paintColResizeGuide?(
    ctx: CanvasRenderingContext2D,
    camera: FrameCamera,
    guide: ColResizeGuide,
    palette: ThemePaletteSnapshot,
  ): void;
}

export interface HybridRendererLayers {
  readonly host: HTMLElement;
  readonly bgCanvas: HTMLCanvasElement;
  readonly domLayer: HTMLElement;
  readonly overlayCanvas: HTMLCanvasElement;
}

export interface HybridRendererOptions {
  readonly id?: string;
  readonly maxActiveDom?: number;
  readonly overlayHooks?: OverlayPainterHooks;
  readonly customPainters?: ReadonlyMap<string, CustomPainter>;
  readonly domSlots?: ReadonlyMap<string, DomSlotDescriptor>;
  readonly onPainterError?: PainterErrorCallback;
}

const DEFAULT_RENDERER_ID = 'typetree.hybrid-renderer';

function resolveInitialDpr(): number {
  if (typeof window === 'undefined') return 1;
  const dpr = window.devicePixelRatio;
  return typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

function removeElementSafely(host: HTMLElement, el: HTMLElement): void {
  const parent = el.parentNode;
  if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
    try {
      parent.removeChild(el);
      return;
    } catch {
      // Fall through to alternate removal strategies.
    }
  }
  if (parent === host && typeof host.removeChild === 'function') {
    try {
      host.removeChild(el);
      return;
    } catch {
      // Ignore failed removal; layer is being torn down.
    }
  }
  if (typeof el.remove === 'function') {
    try {
      el.remove();
    } catch {
      // Ignore failed removal; layer is being torn down.
    }
  }
}

export class HybridRenderer implements IRenderer {
  readonly id: string;

  private readonly maxActiveDom: number | undefined;
  private overlayHooks: OverlayPainterHooks;
  private customPainters: ReadonlyMap<string, CustomPainter> | undefined;
  private domSlots: ReadonlyMap<string, DomSlotDescriptor> | undefined;
  private onPainterError: PainterErrorCallback | undefined;

  private layers: HybridRendererLayers | null = null;
  private bgCtx: CanvasRenderingContext2D | null = null;
  private overlayCtx: CanvasRenderingContext2D | null = null;
  private domPool: FlatDomPool | null = null;

  private width = 0;
  private height = 0;
  private dpr = 1;
  private lastOverflowCount = 0;

  constructor(options?: HybridRendererOptions) {
    this.id = options?.id ?? DEFAULT_RENDERER_ID;
    this.maxActiveDom = options?.maxActiveDom;
    this.overlayHooks = options?.overlayHooks ?? {};
    this.customPainters = options?.customPainters;
    this.domSlots = options?.domSlots;
    this.onPainterError = options?.onPainterError;
  }

  attach(host: HTMLElement): void {
    if (this.layers !== null) {
      this.detach();
    }

    if (typeof host.classList?.add === 'function') {
      host.classList.add('tt-viewport-host');
    }

    const doc = host.ownerDocument ?? document;

    const bgCanvas = doc.createElement('canvas');
    bgCanvas.className = 'tt-bg-canvas';
    bgCanvas.style.position = 'absolute';
    bgCanvas.style.inset = '0';
    bgCanvas.style.pointerEvents = 'none';
    bgCanvas.style.display = 'block';

    const domLayer = doc.createElement('div');
    domLayer.className = 'tt-dom-layer';
    domLayer.style.position = 'absolute';
    domLayer.style.inset = '0';
    domLayer.style.overflow = 'hidden';
    domLayer.style.pointerEvents = 'none';

    const overlayCanvas = doc.createElement('canvas');
    overlayCanvas.className = 'tt-overlay-canvas';
    overlayCanvas.style.position = 'absolute';
    overlayCanvas.style.inset = '0';
    overlayCanvas.style.pointerEvents = 'none';
    overlayCanvas.style.display = 'block';

    host.appendChild(bgCanvas);
    host.appendChild(domLayer);
    host.appendChild(overlayCanvas);

    this.bgCtx = bgCanvas.getContext('2d');
    this.overlayCtx = overlayCanvas.getContext('2d');
    this.domPool = new FlatDomPool(
      domLayer,
      this.maxActiveDom !== undefined ? { maxActiveDom: this.maxActiveDom } : undefined,
    );
    this.layers = { host, bgCanvas, domLayer, overlayCanvas };

    this.resize(host.clientWidth || 0, host.clientHeight || 0, resolveInitialDpr());
  }

  resize(width: number, height: number, dpr: number): void {
    const w = Math.max(0, Math.floor(Number.isFinite(width) ? width : 0));
    const h = Math.max(0, Math.floor(Number.isFinite(height) ? height : 0));
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;

    this.width = w;
    this.height = h;
    this.dpr = safeDpr;

    const layers = this.layers;
    if (layers === null) return;

    for (const canvas of [layers.bgCanvas, layers.overlayCanvas]) {
      canvas.width = Math.round(w * safeDpr);
      canvas.height = Math.round(h * safeDpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
  }

  commitFrame(
    camera: FrameCamera,
    packet: SceneIRPacket,
    overlay: OverlayState,
    palette: ThemePaletteSnapshot,
    reader?: DocReader,
  ): void {
    if (this.layers === null || this.domPool === null) {
      return;
    }

    if (
      (camera.viewportWidth !== this.width || camera.viewportHeight !== this.height) &&
      camera.viewportWidth > 0 &&
      camera.viewportHeight > 0
    ) {
      this.resize(camera.viewportWidth, camera.viewportHeight, this.dpr);
    }

    // Layer 1 — Background canvas.
    if (this.bgCtx !== null) {
      this.bgCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      paintBackgroundCanvas(
        this.bgCtx,
        camera,
        packet,
        palette,
        this.customPainters,
        reader,
        this.onPainterError,
      );
    }

    // Layer 2 — Pooled DOM layer.
    const syncResult = this.domPool.sync(
      camera,
      packet,
      palette,
      this.domSlots,
      reader,
    );
    this.lastOverflowCount = syncResult.overflowTextRuns.length;
    if (syncResult.overflowTextRuns.length > 0 && this.bgCtx !== null) {
      paintOverflowTextRuns(
        this.bgCtx,
        camera,
        syncResult.overflowTextRuns,
        palette,
      );
    }

    // Layer 3 — Overlay canvas.
    if (this.overlayCtx !== null) {
      this.overlayCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.overlayCtx.clearRect(0, 0, camera.viewportWidth, camera.viewportHeight);
      this.overlayCtx.shadowBlur = 0;

      if (
        overlay.searchHighlights.length > 0 ||
        overlay.activeSearchHighlight !== null
      ) {
        this.overlayHooks.paintSearch?.(
          this.overlayCtx,
          camera,
          overlay.searchHighlights,
          overlay.activeSearchHighlight,
          palette,
        );
      }
      if (overlay.range !== null) {
        this.overlayHooks.paintRange?.(
          this.overlayCtx,
          camera,
          overlay.range,
          palette,
          overlay.hoveredHandle,
          overlay.activeHandle,
        );
      }
      if (overlay.cursor !== null) {
        this.overlayHooks.paintCursor?.(
          this.overlayCtx,
          camera,
          overlay.cursor,
          palette,
        );
      }
      if (
        overlay.colResizeGuide !== undefined &&
        overlay.colResizeGuide !== null
      ) {
        const guide = overlay.colResizeGuide;
        if (this.overlayHooks.paintColResizeGuide !== undefined) {
          this.overlayHooks.paintColResizeGuide(
            this.overlayCtx,
            camera,
            guide,
            palette,
          );
        } else {
          const zoom =
            camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
          const ctx = this.overlayCtx;
          const x = Math.round((guide.x - camera.x) * zoom) + 0.5;
          const y1 = Math.round((guide.y1 - camera.y) * zoom);
          const y2 = Math.round((guide.y2 - camera.y) * zoom);
          ctx.save();
          try {
            ctx.globalAlpha = 1;
            ctx.strokeStyle = palette.selection;
            ctx.lineWidth = 1;
            ctx.setLineDash?.([3, 2]);
            ctx.beginPath();
            ctx.moveTo(x, y1);
            ctx.lineTo(x, y2);
            ctx.stroke();
          } finally {
            ctx.setLineDash?.([]);
            ctx.restore();
          }
        }
      }
    }
  }

  detach(): void {
    const layers = this.layers;

    if (this.domPool !== null) {
      this.domPool.dispose();
      this.domPool = null;
    }

    if (layers !== null) {
      removeElementSafely(layers.host, layers.bgCanvas);
      removeElementSafely(layers.host, layers.domLayer);
      removeElementSafely(layers.host, layers.overlayCanvas);
    }

    this.layers = null;
    this.bgCtx = null;
    this.overlayCtx = null;
    this.lastOverflowCount = 0;
  }

  getLayers(): HybridRendererLayers | null {
    return this.layers;
  }

  setOverlayHooks(hooks: OverlayPainterHooks): void {
    this.overlayHooks = hooks;
  }

  setCustomPainters(
    painters: ReadonlyMap<string, CustomPainter> | undefined,
  ): void {
    this.customPainters = painters;
  }

  setDomSlots(slots: ReadonlyMap<string, DomSlotDescriptor> | undefined): void {
    this.domSlots = slots;
  }

  setOnPainterError(cb: PainterErrorCallback | undefined): void {
    this.onPainterError = cb;
  }

  getDomPoolActiveCount(): number {
    return this.domPool?.getActiveCount() ?? 0;
  }

  getLastOverflowCount(): number {
    return this.lastOverflowCount;
  }
}
