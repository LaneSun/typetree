import type { DocReader, NodeId } from '@typetree/core';
import type {
  ColReorderGuide,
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
import { CELL_PAD_X } from '../layout/measure.js';
import {
  paintBackgroundCanvas,
  paintOverflowTextRuns,
  paintStickyCanvas,
  type PainterErrorCallback,
} from './bg-canvas.js';
import {
  FlatDomPool,
  buildScreenOcclusions,
  computeOcclusionClip,
  occlusionsForLayer,
} from './dom-pool.js';
import {
  computeFontBaselineOffset,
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
  paintColReorderGuide?(
    ctx: CanvasRenderingContext2D,
    camera: FrameCamera,
    guide: ColReorderGuide,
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
  readonly domSlotLayer?: HTMLElement;
}

interface ActiveDomSlot {
  readonly key: string;
  readonly slotId: string;
  readonly poolKey: string;
  readonly nodeId: NodeId;
  readonly descriptor: DomSlotDescriptor;
  readonly el: HTMLDivElement;
}

const STICKY_DOM_POOL_MAX = 120;
const MAX_IDLE_DOM_SLOTS_PER_POOL = 64;

function formatCssNumber(value: number): string {
  return String(Number(value.toFixed(3)));
}

function isVisibleOnScreen(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  return (
    x + width > 0 &&
    x < viewportWidth &&
    y + height > 0 &&
    y < viewportHeight
  );
}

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
  private domSlotLayer: HTMLElement | null = null;
  private readonly activeDomSlots = new Map<string, ActiveDomSlot>();
  private readonly domSlotElementPools = new Map<string, HTMLDivElement[]>();

  private width = 0;
  private height = 0;
  private physWidth = 0;
  private physHeight = 0;
  private dpr = 1;
  private subOffsetX = 0;
  private subOffsetY = 0;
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
    if (this.domSlots !== undefined) {
      this.ensureDomSlotLayer();
    }
    this.physWidth = 0;
    this.physHeight = 0;
    this.subOffsetX = 0;
    this.subOffsetY = 0;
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
    this.syncHostSubpixelOrigin(layers, safeDpr);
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

  private syncHostSubpixelOrigin(
    layers: HybridRendererLayers,
    safeDpr: number,
  ): void {
    if (typeof layers.host.getBoundingClientRect !== 'function') return;
    const rect = layers.host.getBoundingClientRect();
    if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return;
    const leftDev = rect.left * safeDpr;
    const topDev = rect.top * safeDpr;
    const nextX =
      Math.abs(leftDev - Math.round(leftDev)) <= 1e-4
        ? 0
        : (Math.ceil(leftDev - 1e-6) - leftDev) / safeDpr;
    const nextY =
      Math.abs(topDev - Math.round(topDev)) <= 1e-4
        ? 0
        : (Math.ceil(topDev - 1e-6) - topDev) / safeDpr;
    if (
      Math.abs(nextX - this.subOffsetX) <= 1e-5 &&
      Math.abs(nextY - this.subOffsetY) <= 1e-5
    ) {
      return;
    }
    this.subOffsetX = nextX;
    this.subOffsetY = nextY;
    const leftStr = nextX === 0 ? '0' : `${nextX.toFixed(4)}px`;
    const topStr = nextY === 0 ? '0' : `${nextY.toFixed(4)}px`;
    for (const el of [
      layers.bgCanvas,
      layers.domLayer,
      ...(layers.domSlotLayer !== undefined ? [layers.domSlotLayer] : []),
      layers.overlayCanvas,
      layers.stickyCanvas,
      layers.stickyDomLayer,
    ]) {
      el.style.left = leftStr;
      el.style.top = topStr;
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
    this.syncHostSubpixelOrigin(this.layers, this.dpr);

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
    const colReorderGuide =
      overlay.colReorderGuide !== undefined &&
      overlay.colReorderGuide !== null
        ? overlay.colReorderGuide
        : null;
    const bodyOcclusionRects =
      !stickyActive && colReorderGuide !== null
        ? [
            ...(occlusionRects ?? []),
            {
              rect: colReorderGuide.ghostRect,
              layer: 'sticky-ancestor' as const,
            },
          ]
        : occlusionRects;
    const occlusionOptions =
      bodyOcclusionRects !== undefined
        ? { occlusionRects: bodyOcclusionRects }
        : undefined;
    const stickyOcclusionRects =
      stickyActive && colReorderGuide !== null
        ? [
            ...(occlusionRects ?? []),
            {
              rect: colReorderGuide.ghostRect,
              layer: 'sticky-ancestor' as const,
            },
          ]
        : occlusionRects;
    const stickyOcclusionOptions =
      stickyOcclusionRects !== undefined
        ? { occlusionRects: stickyOcclusionRects }
        : undefined;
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
      {
        textRuns: bodyTextRuns,
        widgetSlots: this.widgetSlotsForPool(packet, reader),
      },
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
    this.syncDomSlots(renderCamera, packet, reader);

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
            stickyOcclusionOptions,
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
      if (colReorderGuide !== null && !stickyActive) {
        this.paintColReorderGuideOn(
          this.overlayCtx,
          renderCamera,
          colReorderGuide,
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
    if (colReorderGuide !== null && stickyActive && this.stickyCtx !== null) {
      this.paintColReorderGuideOn(
        this.stickyCtx,
        renderCamera,
        colReorderGuide,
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

  private paintColReorderGuideOn(
    ctx: CanvasRenderingContext2D,
    camera: FrameCamera,
    guide: ColReorderGuide,
    palette: ThemePaletteSnapshot,
  ): void {
    if (this.overlayHooks.paintColReorderGuide !== undefined) {
      this.overlayHooks.paintColReorderGuide(ctx, camera, guide, palette);
      return;
    }
    const zoom =
      camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
    const { lineWidth, devPx } = strokeWidthForCssPx(1, this.dpr);

    const srcX0 = snapFillPx((guide.sourceRect.x - camera.x) * zoom, this.dpr);
    const srcY0 = snapFillPx((guide.sourceRect.y - camera.y) * zoom, this.dpr);
    const srcX1 = snapFillPx(
      (guide.sourceRect.x + guide.sourceRect.width - camera.x) * zoom,
      this.dpr,
    );
    const srcY1 = snapFillPx(
      (guide.sourceRect.y + guide.sourceRect.height - camera.y) * zoom,
      this.dpr,
    );
    const srcW = Math.max(0, srcX1 - srcX0);
    const srcH = Math.max(0, srcY1 - srcY0);

    // 1. Source header dim + dashed inner stroke.
    ctx.save();
    try {
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = palette.bgSunken;
      ctx.fillRect(srcX0, srcY0, srcW, srcH);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = palette.borderStrong;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash?.([2, 2]);
      const sx = snapStrokePx(srcX0 + lineWidth / 2, devPx, this.dpr);
      const sy = snapStrokePx(srcY0 + lineWidth / 2, devPx, this.dpr);
      const sw = Math.max(0, srcW - lineWidth);
      const sh = Math.max(0, srcH - lineWidth);
      if (typeof ctx.strokeRect === 'function') {
        ctx.strokeRect(sx, sy, sw, sh);
      } else {
        ctx.beginPath();
        ctx.rect(sx, sy, sw, sh);
        ctx.stroke();
      }
    } finally {
      ctx.setLineDash?.([]);
      ctx.restore();
    }

    // 2. 2px accent drop line + downward caret notch.
    if (guide.showDropLine) {
      const x = snapFillPx((guide.dropLineX - camera.x) * zoom, this.dpr);
      const y1 = snapFillPx((guide.dropLineY1 - camera.y) * zoom, this.dpr);
      const y2 = snapFillPx((guide.dropLineY2 - camera.y) * zoom, this.dpr);
      ctx.save();
      try {
        ctx.shadowBlur = 0;
        ctx.shadowColor = 'transparent';
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
        ctx.globalAlpha = 1;
        ctx.fillStyle = palette.selection;
        ctx.fillRect(x - 1, y1, 2, Math.max(1, y2 - y1));
        ctx.beginPath();
        ctx.moveTo(x - 4, y1);
        ctx.lineTo(x + 4, y1);
        ctx.lineTo(x, y1 + 4);
        ctx.closePath();
        ctx.fill();
      } finally {
        ctx.restore();
      }
    }

    // 3. Ghost header pill.
    const gx0 = snapFillPx((guide.ghostRect.x - camera.x) * zoom, this.dpr);
    const gy0 = snapFillPx((guide.ghostRect.y - camera.y) * zoom, this.dpr);
    const gx1 = snapFillPx(
      (guide.ghostRect.x + guide.ghostRect.width - camera.x) * zoom,
      this.dpr,
    );
    const gy1 = snapFillPx(
      (guide.ghostRect.y + guide.ghostRect.height - camera.y) * zoom,
      this.dpr,
    );
    const gw = Math.max(0, gx1 - gx0);
    const gh = Math.max(0, gy1 - gy0);
    ctx.save();
    try {
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      ctx.globalAlpha = 0.94;
      ctx.fillStyle = palette.bgElevated;
      ctx.fillRect(gx0, gy0, gw, gh);

      ctx.globalAlpha = 1;
      ctx.strokeStyle = palette.selection;
      ctx.lineWidth = lineWidth;
      const bx = snapStrokePx(gx0 + lineWidth / 2, devPx, this.dpr);
      const by = snapStrokePx(gy0 + lineWidth / 2, devPx, this.dpr);
      const bw = Math.max(0, gw - lineWidth);
      const bh = Math.max(0, gh - lineWidth);
      if (typeof ctx.strokeRect === 'function') {
        ctx.strokeRect(bx, by, bw, bh);
      } else {
        ctx.beginPath();
        ctx.rect(bx, by, bw, bh);
        ctx.stroke();
      }

      ctx.fillStyle = palette.selection;
      ctx.fillRect(gx0, gy0, 2, gh);

      ctx.save();
      try {
        const textInset = Math.max(CELL_PAD_X, 6);
        const textX = gx0 + textInset;
        const clipW = Math.max(0, gw - textInset - CELL_PAD_X);
        if (
          typeof ctx.beginPath === 'function' &&
          typeof ctx.rect === 'function' &&
          typeof ctx.clip === 'function'
        ) {
          ctx.beginPath();
          ctx.rect(textX, gy0, clipW, gh);
          ctx.clip();
        }
        const fontPx = Math.max(3, Math.round(palette.fontSizePx * zoom));
        const font = fontPx + 'px ' + palette.fontMono;
        const baseline = snapFillPx(
          gy0 +
            computeFontBaselineOffset(
              ctx,
              font,
              fontPx,
              Math.max(4, gh),
            ),
          this.dpr,
        );
        ctx.font = font;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = palette.fgBright;
        ctx.fillText(guide.title, textX, baseline);
      } finally {
        ctx.restore();
      }
    } finally {
      ctx.restore();
    }
  }

  private ensureDomSlotLayer(): HTMLElement | null {
    if (this.domSlotLayer !== null) return this.domSlotLayer;
    const layers = this.layers;
    if (layers === null) return null;
    const doc = layers.host.ownerDocument ?? document;
    const el = doc.createElement('div');
    el.className = 'tt-dom-slot-layer';
    el.style.position = 'absolute';
    el.style.inset = '0';
    el.style.overflow = 'clip';
    el.style.pointerEvents = 'none';
    el.style.zIndex = String(Z_LAYERS.bodyDom);
    el.style.left = this.subOffsetX === 0 ? '0' : `${this.subOffsetX.toFixed(4)}px`;
    el.style.top = this.subOffsetY === 0 ? '0' : `${this.subOffsetY.toFixed(4)}px`;
    layers.host.appendChild(el);
    this.domSlotLayer = el;
    this.layers = { ...layers, domSlotLayer: el };
    return el;
  }

  private reportDomSlotError(slotId: string, error: unknown): void {
    this.onPainterError?.(slotId, error, false);
  }

  private clearElementChildren(el: HTMLElement): void {
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
    } else {
      el.textContent = '';
    }
  }

  private applyDomSlotGeometry(
    el: HTMLElement,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dpr: number,
  ): void {
    const x0 = snapFillPx(sx, dpr);
    const y0 = snapFillPx(sy, dpr);
    const x1 = snapFillPx(sx + sw, dpr);
    const y1 = snapFillPx(sy + sh, dpr);
    const w = Math.max(0, x1 - x0);
    const h = Math.max(0, y1 - y0);
    el.style.position = 'absolute';
    el.style.left = `${formatCssNumber(x0)}px`;
    el.style.top = `${formatCssNumber(y0)}px`;
    el.style.width = `${formatCssNumber(w)}px`;
    el.style.height = `${formatCssNumber(h)}px`;
    el.style.display = '';
    el.style.visibility = '';
    el.style.clipPath = '';
    el.style.pointerEvents = 'auto';
  }

  private acquireDomSlotElement(poolKey: string): HTMLDivElement | null {
    const layer = this.ensureDomSlotLayer();
    if (layer === null) return null;
    const pool = this.domSlotElementPools.get(poolKey);
    if (pool !== undefined) {
      const pooled = pool.pop();
      if (pool.length === 0) this.domSlotElementPools.delete(poolKey);
      if (pooled !== undefined) {
        pooled.className = 'tt-dom-slot';
        pooled.style.display = '';
        pooled.style.visibility = '';
        pooled.style.clipPath = '';
        if (pooled.parentNode !== layer) layer.appendChild(pooled);
        return pooled;
      }
    }
    const doc = layer.ownerDocument ?? document;
    const el = doc.createElement('div');
    el.className = 'tt-dom-slot';
    el.style.position = 'absolute';
    el.style.top = '0';
    el.style.left = '0';
    el.style.display = '';
    el.style.pointerEvents = 'auto';
    layer.appendChild(el);
    return el;
  }

  private releaseActiveDomSlot(key: string, entry: ActiveDomSlot): void {
    if (this.activeDomSlots.get(key) === entry) {
      this.activeDomSlots.delete(key);
    }
    try {
      entry.descriptor.unmount(entry.el);
    } catch (err) {
      this.reportDomSlotError(entry.slotId, err);
    }
    this.clearElementChildren(entry.el);
    entry.el.style.display = 'none';
    entry.el.style.pointerEvents = 'none';
    entry.el.style.visibility = '';
    entry.el.style.clipPath = '';
    const parent = entry.el.parentNode;
    if (parent !== null) {
      try {
        parent.removeChild(entry.el);
      } catch {
        // Ignore already-detached slot elements during recycling.
      }
    }
    let pool = this.domSlotElementPools.get(entry.poolKey);
    if (pool === undefined) {
      pool = [];
      this.domSlotElementPools.set(entry.poolKey, pool);
    }
    if (pool.length < MAX_IDLE_DOM_SLOTS_PER_POOL) {
      pool.push(entry.el);
    }
  }

  private destroyDomSlotLayer(): void {
    const layer = this.domSlotLayer;
    this.domSlotLayer = null;
    if (layer !== null) {
      const parent = layer.parentNode;
      if (parent !== null) {
        try {
          parent.removeChild(layer);
        } catch {
          // Ignore already-detached slot layer.
        }
      }
    }
    if (this.layers !== null && this.layers.domSlotLayer !== undefined) {
      const { domSlotLayer: _removed, ...rest } = this.layers;
      this.layers = rest;
    }
  }

  private clearDomSlotElementPools(): void {
    for (const pool of this.domSlotElementPools.values()) {
      for (const el of pool) {
        const parent = el.parentNode;
        if (parent !== null) {
          try {
            parent.removeChild(el);
          } catch {
            // Ignore already-detached pooled elements.
          }
        }
        this.clearElementChildren(el);
      }
    }
    this.domSlotElementPools.clear();
  }

  private releaseAllDomSlots(): void {
    for (const [key, entry] of Array.from(this.activeDomSlots.entries())) {
      this.releaseActiveDomSlot(key, entry);
    }
    this.activeDomSlots.clear();
    this.clearDomSlotElementPools();
  }

  private syncDomSlots(
    camera: FrameCamera,
    packet: SceneIRPacket,
    reader: DocReader | undefined,
  ): void {
    const slotDescriptors = this.domSlots;
    const seen = new Set<string>();
    if (
      slotDescriptors !== undefined &&
      reader !== undefined &&
      this.layers !== null
    ) {
      const zoom =
        camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
      const vw = camera.viewportWidth;
      const vh = camera.viewportHeight;
      const allOcclusions = buildScreenOcclusions(
        camera,
        zoom,
        packet.sticky?.occlusionRects,
      );
      const bodyOcclusions = occlusionsForLayer(allOcclusions, 'body');
      for (const frame of packet.frames) {
        const slotId = frame.domSlotId;
        if (slotId === undefined) continue;
        const slot = slotDescriptors.get(slotId);
        if (slot === undefined) continue;
        const sx = (frame.rect.x - camera.x) * zoom;
        const sy = (frame.rect.y - camera.y) * zoom;
        const sw = frame.rect.width * zoom;
        const sh = frame.rect.height * zoom;
        if (!isVisibleOnScreen(sx, sy, sw, sh, vw, vh)) continue;
        const clip = computeOcclusionClip(sx, sy, sw, sh, bodyOcclusions);
        const key = `${slotId}:${String(frame.nodeId)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const layer = this.ensureDomSlotLayer();
        if (layer === null) continue;
        let live = this.activeDomSlots.get(key);
        if (live !== undefined && live.descriptor !== slot) {
          this.releaseActiveDomSlot(key, live);
          live = undefined;
        }
        if (live !== undefined) {
          this.applyDomSlotGeometry(live.el, sx, sy, sw, sh, this.dpr);
          live.el.style.visibility = clip.hidden ? 'hidden' : '';
          live.el.style.clipPath = clip.clipPath;
          live.el.style.pointerEvents = clip.hidden ? 'none' : 'auto';
          try {
            live.descriptor.update(live.el, frame.nodeId, reader);
          } catch (err) {
            this.reportDomSlotError(slotId, err);
          }
          continue;
        }
        const el = this.acquireDomSlotElement(slot.poolKey);
        if (el === null) continue;
        this.applyDomSlotGeometry(el, sx, sy, sw, sh, this.dpr);
        el.style.visibility = clip.hidden ? 'hidden' : '';
        el.style.clipPath = clip.clipPath;
        el.style.pointerEvents = clip.hidden ? 'none' : 'auto';
        const entry: ActiveDomSlot = {
          key,
          slotId,
          poolKey: slot.poolKey,
          nodeId: frame.nodeId,
          descriptor: slot,
          el,
        };
        this.activeDomSlots.set(key, entry);
        try {
          slot.mount(el, frame.nodeId, reader);
        } catch (err) {
          this.reportDomSlotError(slotId, err);
        }
      }
    }
    for (const [key, entry] of Array.from(this.activeDomSlots.entries())) {
      if (!seen.has(key)) {
        this.releaseActiveDomSlot(key, entry);
      }
    }
  }

  private widgetSlotsForPool(
    packet: SceneIRPacket,
    reader: DocReader | undefined,
  ): SceneIRPacket['widgetSlots'] {
    const slots = this.domSlots;
    if (
      slots === undefined ||
      reader === undefined ||
      packet.frames.length === 0 ||
      packet.widgetSlots.length === 0
    ) {
      return packet.widgetSlots;
    }
    const handledByFrame = new Set<string>();
    for (const frame of packet.frames) {
      if (frame.domSlotId !== undefined && slots.has(frame.domSlotId)) {
        handledByFrame.add(`${String(frame.nodeId)}:${frame.domSlotId}`);
      }
    }
    if (handledByFrame.size === 0) return packet.widgetSlots;
    return packet.widgetSlots.filter(
      (slot) => !handledByFrame.has(`${String(slot.nodeId)}:${slot.domSlotId}`),
    );
  }

  detach(): void {
    const layers = this.layers;
    this.hoveredFoldNodeId = null;
    this.lastCommitted = null;
    this.physWidth = 0;
    this.physHeight = 0;
    this.subOffsetX = 0;
    this.subOffsetY = 0;
    this.lastPaletteFontSig = '';

    this.releaseAllDomSlots();
    if (this.domSlotLayer !== null) {
      const parent = this.domSlotLayer.parentNode;
      if (parent !== null) {
        try {
          parent.removeChild(this.domSlotLayer);
        } catch {
          // Ignore already-detached slot layer.
        }
      }
      this.domSlotLayer = null;
    }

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
      if (layers.domSlotLayer !== undefined) {
        removeElementSafely(layers.host, layers.domSlotLayer);
      }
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

  dispose(): void {
    this.detach();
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
        {
          textRuns: bodyTextRuns,
          widgetSlots: this.widgetSlotsForPool(prev.packet, prev.reader),
        },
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
    this.releaseAllDomSlots();
    this.domSlots = slots;
    if (slots === undefined) {
      this.destroyDomSlotLayer();
    } else if (this.layers !== null) {
      this.ensureDomSlotLayer();
    }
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
