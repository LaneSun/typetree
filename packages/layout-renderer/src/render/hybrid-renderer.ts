import type { DocReader, NodeId } from '@typetree/core';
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
  SceneRenderLayer,
  SceneTextRun,
  ThemePaletteSnapshot,
} from '../contracts.js';
import { Z_LAYERS } from '../contracts.js';
import {
  paintBackgroundCanvas,
  paintOverflowTextRuns,
  paintStickyCanvas,
  type PainterErrorCallback,
} from './bg-canvas.js';
import { FlatDomPool } from './dom-pool.js';
import {
  snapCameraToDevicePixels,
  snapFillPx,
  snapStrokePx,
  strokeWidthForCssPx,
} from './pixel-snap.js';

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
  readonly stickyCanvas: HTMLCanvasElement;
  readonly stickyDomLayer: HTMLElement;
}

const STICKY_DOM_POOL_MAX = 120;

function isStickyPrimitiveLayer(
  layer: SceneRenderLayer | undefined,
): boolean {
  return layer !== undefined && layer !== 'body';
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
  private stickyCtx: CanvasRenderingContext2D | null = null;
  private domPool: FlatDomPool | null = null;
  private stickyDomPool: FlatDomPool | null = null;

  private width = 0;
  private height = 0;
  private physWidth = 0;
  private physHeight = 0;
  private dpr = 1;
  private lastOverflowCount = 0;
  private palette: ThemePaletteSnapshot | null = null;
  private lastPaletteFontSig = '';
  private hoveredFoldNodeId: NodeId | null = null;
  private lastCommitted: {
    readonly renderCamera: FrameCamera;
    readonly packet: SceneIRPacket;
    readonly palette: ThemePaletteSnapshot;
    readonly reader: DocReader | undefined;
    readonly overflowRuns: readonly SceneTextRun[];
    readonly stickyOverflowRuns: readonly SceneTextRun[];
  } | null = null;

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
    bgCanvas.style.zIndex = String(Z_LAYERS.bgCanvas);

    const domLayer = doc.createElement('div');
    domLayer.className = 'tt-dom-layer';
    domLayer.style.position = 'absolute';
    domLayer.style.inset = '0';
    domLayer.style.overflow = 'clip';
    domLayer.style.pointerEvents = 'none';
    domLayer.style.zIndex = String(Z_LAYERS.bodyDom);

    const overlayCanvas = doc.createElement('canvas');
    overlayCanvas.className = 'tt-overlay-canvas';
    overlayCanvas.style.position = 'absolute';
    overlayCanvas.style.inset = '0';
    overlayCanvas.style.pointerEvents = 'none';
    overlayCanvas.style.display = 'block';
    overlayCanvas.style.zIndex = String(Z_LAYERS.bodyOverlay);

    const stickyCanvas = doc.createElement('canvas');
    stickyCanvas.className = 'tt-sticky-canvas';
    stickyCanvas.style.position = 'absolute';
    stickyCanvas.style.inset = '0';
    stickyCanvas.style.pointerEvents = 'none';
    stickyCanvas.style.display = 'block';
    stickyCanvas.style.zIndex = String(Z_LAYERS.stickyCanvas);

    const stickyDomLayer = doc.createElement('div');
    stickyDomLayer.className = 'tt-sticky-dom-layer';
    stickyDomLayer.style.position = 'absolute';
    stickyDomLayer.style.inset = '0';
    stickyDomLayer.style.overflow = 'clip';
    stickyDomLayer.style.pointerEvents = 'none';
    stickyDomLayer.style.zIndex = String(Z_LAYERS.stickyDom);

    host.appendChild(bgCanvas);
    host.appendChild(domLayer);
    host.appendChild(overlayCanvas);
    host.appendChild(stickyCanvas);
    host.appendChild(stickyDomLayer);

    this.bgCtx = bgCanvas.getContext('2d');
    this.overlayCtx = overlayCanvas.getContext('2d');
    this.stickyCtx = stickyCanvas.getContext('2d');
    this.domPool = new FlatDomPool(
      domLayer,
      this.maxActiveDom !== undefined ? { maxActiveDom: this.maxActiveDom } : undefined,
    );
    this.stickyDomPool = new FlatDomPool(stickyDomLayer, {
      maxActiveDom: STICKY_DOM_POOL_MAX,
    });
    this.layers = {
      host,
      bgCanvas,
      domLayer,
      overlayCanvas,
      stickyCanvas,
      stickyDomLayer,
    };
    this.physWidth = 0;
    this.physHeight = 0;
    this.lastPaletteFontSig = '';

    if (this.palette !== null) {
      this.syncPaletteFontVars(host, this.palette);
    }

    this.resize(host.clientWidth || 0, host.clientHeight || 0, resolveInitialDpr());
  }

  resize(width: number, height: number, dpr: number): void {
    const rawW = Number.isFinite(width) ? width : 0;
    const rawH = Number.isFinite(height) ? height : 0;
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const physW = Math.max(0, Math.round(rawW * safeDpr));
    const physH = Math.max(0, Math.round(rawH * safeDpr));
    const cssW = physW / safeDpr;
    const cssH = physH / safeDpr;

    const prevPhysW = this.physWidth;
    const prevPhysH = this.physHeight;
    const prevDpr = this.dpr;

    this.width = cssW;
    this.height = cssH;
    this.physWidth = physW;
    this.physHeight = physH;
    this.dpr = safeDpr;

    const layers = this.layers;
    if (layers === null) return;
    if (
      physW === prevPhysW &&
      physH === prevPhysH &&
      safeDpr === prevDpr &&
      layers.bgCanvas.width === physW &&
      layers.bgCanvas.height === physH &&
      layers.stickyCanvas.width === physW &&
      layers.stickyCanvas.height === physH
    ) {
      return;
    }

    for (const canvas of [
      layers.bgCanvas,
      layers.overlayCanvas,
      layers.stickyCanvas,
    ]) {
      canvas.width = physW;
      canvas.height = physH;
      canvas.style.width = cssW + 'px';
      canvas.style.height = cssH + 'px';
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

    this.palette = palette;
    this.syncPaletteFontVars(this.layers.host, palette);

    if (
      (Math.round(camera.viewportWidth * this.dpr) !== this.physWidth ||
        Math.round(camera.viewportHeight * this.dpr) !== this.physHeight) &&
      camera.viewportWidth > 0 &&
      camera.viewportHeight > 0
    ) {
      this.resize(camera.viewportWidth, camera.viewportHeight, this.dpr);
    }

    const renderCamera = snapCameraToDevicePixels(camera, this.dpr);
    const effectiveHoveredFoldId =
      overlay.hoveredFoldNodeId !== undefined
        ? overlay.hoveredFoldNodeId
        : this.hoveredFoldNodeId;
    const stickyActive = packet.sticky?.hasActiveSticky === true;
    const occlusionRects = packet.sticky?.occlusionRects;
    const occlusionOptions =
      occlusionRects !== undefined ? { occlusionRects } : undefined;
    const bodyTextRuns = packet.textRuns.filter(
      (run) => !isStickyPrimitiveLayer(run.layer),
    );
    const stickyTextRuns = packet.textRuns.filter((run) =>
      isStickyPrimitiveLayer(run.layer),
    );

    // Guard against browser focus/scrollIntoView mutating scroll offsets.
    if (this.layers.domLayer.scrollTop !== 0) this.layers.domLayer.scrollTop = 0;
    if (this.layers.domLayer.scrollLeft !== 0) this.layers.domLayer.scrollLeft = 0;
    if (this.layers.stickyDomLayer.scrollTop !== 0) {
      this.layers.stickyDomLayer.scrollTop = 0;
    }
    if (this.layers.stickyDomLayer.scrollLeft !== 0) {
      this.layers.stickyDomLayer.scrollLeft = 0;
    }
    if (this.layers.host.scrollTop !== 0) this.layers.host.scrollTop = 0;
    if (this.layers.host.scrollLeft !== 0) this.layers.host.scrollLeft = 0;

    // Layer 1 — Background canvas (body primitives only).
    if (this.bgCtx !== null) {
      this.bgCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      paintBackgroundCanvas(
        this.bgCtx,
        renderCamera,
        packet,
        palette,
        this.customPainters,
        reader,
        this.onPainterError,
        this.dpr,
        effectiveHoveredFoldId,
        (layer) => layer === 'body',
      );
    }

    // Layer 2 — Pooled body DOM layer with sticky occlusion clipping.
    const syncResult = this.domPool.sync(
      renderCamera,
      { textRuns: bodyTextRuns, widgetSlots: packet.widgetSlots },
      palette,
      this.domSlots,
      reader,
      this.dpr,
      occlusionOptions,
    );
    const overflowRuns = syncResult.overflowTextRuns;
    this.lastOverflowCount = overflowRuns.length;
    if (overflowRuns.length > 0 && this.bgCtx !== null) {
      paintOverflowTextRuns(
        this.bgCtx,
        renderCamera,
        overflowRuns,
        palette,
        this.dpr,
      );
    }

    // Layer 4/5 — Sticky canvas and sticky DOM pool.
    const stickySyncResult =
      this.stickyDomPool !== null
        ? this.stickyDomPool.sync(
            renderCamera,
            { textRuns: stickyTextRuns, widgetSlots: [] },
            palette,
            this.domSlots,
            reader,
            this.dpr,
            occlusionOptions,
          )
        : null;
    const stickyOverflowRuns = stickySyncResult?.overflowTextRuns ?? [];
    if (this.stickyCtx !== null) {
      this.stickyCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.stickyCtx.shadowBlur = 0;
      paintStickyCanvas(
        this.stickyCtx,
        renderCamera,
        packet,
        palette,
        this.customPainters,
        reader,
        this.onPainterError,
        this.dpr,
        effectiveHoveredFoldId,
        undefined,
      );
      if (stickyOverflowRuns.length > 0) {
        paintOverflowTextRuns(
          this.stickyCtx,
          renderCamera,
          stickyOverflowRuns,
          palette,
          this.dpr,
        );
      }
    }

    this.lastCommitted = {
      renderCamera,
      packet,
      palette,
      reader,
      overflowRuns,
      stickyOverflowRuns,
    };

    const guide =
      overlay.colResizeGuide !== undefined && overlay.colResizeGuide !== null
        ? overlay.colResizeGuide
        : null;

    // Layer 3 — Overlay canvas.
    if (this.overlayCtx !== null) {
      this.overlayCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.overlayCtx.clearRect(
        0,
        0,
        renderCamera.viewportWidth,
        renderCamera.viewportHeight,
      );
      this.overlayCtx.shadowBlur = 0;

      if (
        overlay.searchHighlights.length > 0 ||
        overlay.activeSearchHighlight !== null
      ) {
        this.overlayHooks.paintSearch?.(
          this.overlayCtx,
          renderCamera,
          overlay.searchHighlights,
          overlay.activeSearchHighlight,
          palette,
        );
      }
      if (overlay.range !== null) {
        this.overlayHooks.paintRange?.(
          this.overlayCtx,
          renderCamera,
          overlay.range,
          palette,
          overlay.hoveredHandle,
          overlay.activeHandle,
        );
      }
      if (overlay.cursor !== null) {
        this.overlayHooks.paintCursor?.(
          this.overlayCtx,
          renderCamera,
          overlay.cursor,
          palette,
        );
      }
      if (guide !== null && !stickyActive) {
        this.paintColResizeGuideOn(
          this.overlayCtx,
          renderCamera,
          guide,
          palette,
        );
      }
    }

    if (guide !== null && stickyActive && this.stickyCtx !== null) {
      this.paintColResizeGuideOn(
        this.stickyCtx,
        renderCamera,
        guide,
        palette,
      );
    }
  }

  private paintColResizeGuideOn(
    ctx: CanvasRenderingContext2D,
    camera: FrameCamera,
    guide: ColResizeGuide,
    palette: ThemePaletteSnapshot,
  ): void {
    if (this.overlayHooks.paintColResizeGuide !== undefined) {
      this.overlayHooks.paintColResizeGuide(ctx, camera, guide, palette);
      return;
    }
    const zoom =
      camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
    const { lineWidth, devPx } = strokeWidthForCssPx(1, this.dpr);
    const x = snapStrokePx((guide.x - camera.x) * zoom, devPx, this.dpr);
    const y1 = snapFillPx((guide.y1 - camera.y) * zoom, this.dpr);
    const y2 = snapFillPx((guide.y2 - camera.y) * zoom, this.dpr);
    ctx.save();
    try {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = palette.selection;
      ctx.lineWidth = lineWidth;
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

  detach(): void {
    const layers = this.layers;
    this.hoveredFoldNodeId = null;
    this.lastCommitted = null;
    this.physWidth = 0;
    this.physHeight = 0;
    this.lastPaletteFontSig = '';

    if (this.domPool !== null) {
      this.domPool.dispose();
      this.domPool = null;
    }
    if (this.stickyDomPool !== null) {
      this.stickyDomPool.dispose();
      this.stickyDomPool = null;
    }

    if (layers !== null) {
      removeElementSafely(layers.host, layers.bgCanvas);
      removeElementSafely(layers.host, layers.domLayer);
      removeElementSafely(layers.host, layers.overlayCanvas);
      removeElementSafely(layers.host, layers.stickyCanvas);
      removeElementSafely(layers.host, layers.stickyDomLayer);
    }

    this.layers = null;
    this.bgCtx = null;
    this.overlayCtx = null;
    this.stickyCtx = null;
    this.lastOverflowCount = 0;
  }

  setPalette(palette: ThemePaletteSnapshot): void {
    const changed = this.palette !== palette;
    this.palette = palette;
    this.syncPaletteFontVars(this.layers?.host, palette);
    if (changed && this.lastCommitted !== null && this.domPool !== null) {
      const prev = this.lastCommitted;
      const occlusionRects = prev.packet.sticky?.occlusionRects;
      const occlusionOptions =
        occlusionRects !== undefined ? { occlusionRects } : undefined;
      const bodyTextRuns = prev.packet.textRuns.filter(
        (run) => !isStickyPrimitiveLayer(run.layer),
      );
      const stickyTextRuns = prev.packet.textRuns.filter((run) =>
        isStickyPrimitiveLayer(run.layer),
      );
      const syncResult = this.domPool.sync(
        prev.renderCamera,
        { textRuns: bodyTextRuns, widgetSlots: prev.packet.widgetSlots },
        palette,
        this.domSlots,
        prev.reader,
        this.dpr,
        occlusionOptions,
      );
      const stickySyncResult =
        this.stickyDomPool !== null
          ? this.stickyDomPool.sync(
              prev.renderCamera,
              { textRuns: stickyTextRuns, widgetSlots: [] },
              palette,
              this.domSlots,
              prev.reader,
              this.dpr,
              occlusionOptions,
            )
          : null;
      this.lastOverflowCount = syncResult.overflowTextRuns.length;
      this.lastCommitted = {
        ...prev,
        palette,
        overflowRuns: syncResult.overflowTextRuns,
        stickyOverflowRuns: stickySyncResult?.overflowTextRuns ?? [],
      };
      this.repaintForHover();
    }
  }

  setHoveredFoldNodeId(nodeId: NodeId | null): void {
    this.updateHoveredFoldNodeId(nodeId);
  }

  getHoveredFoldNodeId(): NodeId | null {
    return this.hoveredFoldNodeId;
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

  private syncPaletteFontVars(
    host: HTMLElement | undefined,
    palette: ThemePaletteSnapshot,
  ): void {
    if (host === undefined) return;
    const sig = [
      palette.fontSizePx,
      palette.lineHeightPx,
      palette.fontMono,
      palette.fontSans,
    ].join('|');
    if (sig === this.lastPaletteFontSig) return;
    const style = host.style;
    if (style === undefined) return;
    try {
      const fontSize = palette.fontSizePx + 'px';
      const lineHeight = palette.lineHeightPx + 'px';
      if (typeof style.setProperty === 'function') {
        style.setProperty('--tt-font-size', fontSize);
        style.setProperty('--tt-line-height', lineHeight);
        style.setProperty('--tt-font-mono', palette.fontMono);
        style.setProperty('--tt-font-sans', palette.fontSans);
      } else {
        const record = style as unknown as Record<string, string>;
        record['--tt-font-size'] = fontSize;
        record['--tt-line-height'] = lineHeight;
        record['--tt-font-mono'] = palette.fontMono;
        record['--tt-font-sans'] = palette.fontSans;
      }
      this.lastPaletteFontSig = sig;
    } catch {
      // Ignore style sync failures on restricted or detached hosts.
    }
  }

  private updateHoveredFoldNodeId(next: NodeId | null): void {
    if (next === this.hoveredFoldNodeId) return;
    this.hoveredFoldNodeId = next;
    this.repaintForHover();
  }

  private repaintForHover(): void {
    const committed = this.lastCommitted;
    const bgCtx = this.bgCtx;
    if (committed === null) return;
    if (bgCtx !== null) {
      bgCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      paintBackgroundCanvas(
        bgCtx,
        committed.renderCamera,
        committed.packet,
        committed.palette,
        this.customPainters,
        committed.reader,
        this.onPainterError,
        this.dpr,
        this.hoveredFoldNodeId,
        (layer) => layer === 'body',
      );
      if (committed.overflowRuns.length > 0) {
        paintOverflowTextRuns(
          bgCtx,
          committed.renderCamera,
          committed.overflowRuns,
          committed.palette,
          this.dpr,
        );
      }
    }
    const stickyCtx = this.stickyCtx;
    if (stickyCtx !== null) {
      stickyCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      stickyCtx.shadowBlur = 0;
      paintStickyCanvas(
        stickyCtx,
        committed.renderCamera,
        committed.packet,
        committed.palette,
        this.customPainters,
        committed.reader,
        this.onPainterError,
        this.dpr,
        this.hoveredFoldNodeId,
      );
      if (committed.stickyOverflowRuns.length > 0) {
        paintOverflowTextRuns(
          stickyCtx,
          committed.renderCamera,
          committed.stickyOverflowRuns,
          committed.palette,
          this.dpr,
        );
      }
    }
  }

  getDomPoolActiveCount(): number {
    return this.domPool?.getActiveCount() ?? 0;
  }

  getStickyDomPoolActiveCount(): number {
    return this.stickyDomPool?.getActiveCount() ?? 0;
  }

  getLastOverflowCount(): number {
    return this.lastOverflowCount;
  }
}
