import type { DocReader, NodeId } from '@typetree/core';
import {
  COLLAPSED_PREVIEW_GAP,
  formatCommentPrefix,
  formatCommentSuffix,
} from '../layout/measure.js';
import { resolveCommentPalette } from '../theme/palette.js';
import type {
  DomSlotDescriptor,
  FrameCamera,
  SceneIRPacket,
  SceneRenderLayer,
  SceneTextRun,
  SceneWidgetSlot,
  StickyOcclusionRect,
  ThemePaletteSnapshot,
} from '../contracts.js';
import { snapFillPx, strokeWidthForCssPx } from './pixel-snap.js';

export const MAX_ACTIVE_DOM = 600;
const MAX_IDLE_TEXT_LEAVES = 48;
const MAX_IDLE_WIDGET_NODES = 24;

export interface FlatDomPoolOptions {
  readonly maxActiveDom?: number;
}

export interface FlatDomPoolSyncOptions {
  readonly occlusionRects?: readonly StickyOcclusionRect[];
  readonly clipLayer?: SceneRenderLayer;
}

const LAYER_RANK: Readonly<Record<SceneRenderLayer, number>> = {
  body: 0,
  'sticky-1d': 1,
  'sticky-2d': 2,
  'sticky-ancestor': 3,
};

interface ScreenOcclusion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rank: number;
}

interface OcclusionClipResult {
  readonly hidden: boolean;
  readonly clipPath: string;
}

export interface DomPoolSyncResult {
  readonly activeTextCount: number;
  readonly activeWidgetCount: number;
  readonly activeTotal: number;
  readonly overflowTextRuns: readonly SceneTextRun[];
}

interface TextLeafNode {
  readonly el: HTMLSpanElement;
  lastLeft: string | null;
  lastTop: string | null;
  lastWidth: string | null;
  lastHeight: string | null;
  lastText: string | null;
  lastPreview: string | null;
  lastClassName: string | null;
  lastColor: string | null;
  lastTextAlign: string | null;
  lastFont: string | null;
  lastOpacity: string | null;
  lastDisplay: string | null;
  lastClipPath: string | null;
  lastVisibility: string | null;
  lastMultiline: boolean | null;
  summaryEl: HTMLSpanElement | null;
  previewEl: HTMLSpanElement | null;
  lastIsComment: boolean | null;
  lastCommentShape: string | null;
  commentPrefixEl: HTMLSpanElement | null;
  commentBodyEl: HTMLSpanElement | null;
  commentMoreEl: HTMLSpanElement | null;
  commentSuffixEl: HTMLSpanElement | null;
  commentContentEl: HTMLSpanElement | null;
  lineEls: HTMLSpanElement[];
  lastFirstLine: number;
  lastLastLine: number;
  lastLinePitch: string | null;
  lastLineRunText: string | null;
}

interface WidgetNode {
  readonly el: HTMLDivElement;
  poolKey: string;
  lastLeft: string | null;
  lastTop: string | null;
  lastWidth: string | null;
  lastHeight: string | null;
  lastDisplay: string | null;
  lastSlotH: string | null;
  lastSlotFont: string | null;
  lastClipPath: string | null;
  lastVisibility: string | null;
  lastPointerEvents: string | null;
  descriptor: DomSlotDescriptor | null;
  nodeId: NodeId | null;
}

interface LiveWidget {
  node: WidgetNode;
  descriptor: DomSlotDescriptor;
  nodeId: NodeId;
}

interface StyleSheetRoot {
  adoptedStyleSheets?: CSSStyleSheet[];
}

interface ResolvedSyncArgs {
  readonly descriptors: ReadonlyMap<string, DomSlotDescriptor> | undefined;
  readonly reader: DocReader | undefined;
}

function isDescriptorMap(
  value: ReadonlyMap<string, DomSlotDescriptor> | DocReader | undefined,
): value is ReadonlyMap<string, DomSlotDescriptor> {
  if (value === undefined || typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as {
    get?: unknown;
    exists?: unknown;
    rootId?: unknown;
    childrenOf?: unknown;
  };
  return (
    typeof candidate.get === 'function' &&
    candidate.exists === undefined &&
    candidate.rootId === undefined &&
    candidate.childrenOf === undefined
  );
}

function resolveSyncArgs(
  arg4: ReadonlyMap<string, DomSlotDescriptor> | DocReader | undefined,
  arg5: DocReader | ReadonlyMap<string, DomSlotDescriptor> | undefined,
): ResolvedSyncArgs {
  if (isDescriptorMap(arg4)) {
    return {
      descriptors: arg4,
      reader: arg5 !== undefined && !isDescriptorMap(arg5) ? arg5 : undefined,
    };
  }
  const reader = arg4;
  const descriptors = arg5 !== undefined && isDescriptorMap(arg5) ? arg5 : undefined;
  return { descriptors, reader };
}

function isPoolSyncOptions(value: unknown): value is FlatDomPoolSyncOptions {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    'occlusionRects' in candidate ||
    'clipLayer' in candidate
  );
}

function normalizeSyncOptions(
  raw: FlatDomPoolSyncOptions | readonly StickyOcclusionRect[] | undefined,
): FlatDomPoolSyncOptions | undefined {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw)) {
    return { occlusionRects: raw as readonly StickyOcclusionRect[] };
  }
  return raw as FlatDomPoolSyncOptions;
}

export function buildScreenOcclusions(
  camera: FrameCamera,
  zoom: number,
  occlusionRects: readonly StickyOcclusionRect[] | undefined,
): readonly ScreenOcclusion[] {
  if (occlusionRects === undefined || occlusionRects.length === 0) return [];
  const result: ScreenOcclusion[] = [];
  for (const entry of occlusionRects) {
    const rank = LAYER_RANK[entry.layer];
    result.push({
      x: (entry.rect.x - camera.x) * zoom,
      y: (entry.rect.y - camera.y) * zoom,
      width: entry.rect.width * zoom,
      height: entry.rect.height * zoom,
      rank: rank ?? 0,
    });
  }
  return result;
}

export function occlusionsForLayer(
  all: readonly ScreenOcclusion[],
  layer: SceneRenderLayer,
): readonly ScreenOcclusion[] {
  if (all.length === 0) return all;
  const layerRank = LAYER_RANK[layer];
  const filtered: ScreenOcclusion[] = [];
  for (const entry of all) {
    if (entry.rank > layerRank) filtered.push(entry);
  }
  return filtered;
}

export function computeOcclusionClip(
  x0: number,
  y0: number,
  width: number,
  height: number,
  occlusions: readonly ScreenOcclusion[],
  viewportWidth?: number,
  viewportHeight?: number,
): OcclusionClipResult {
  if (occlusions.length === 0 || width <= 0 || height <= 0) {
    return { hidden: false, clipPath: '' };
  }
  const x1 = x0 + width;
  const y1 = y0 + height;
  const hasVw =
    viewportWidth !== undefined &&
    Number.isFinite(viewportWidth) &&
    viewportWidth > 0;
  const hasVh =
    viewportHeight !== undefined &&
    Number.isFinite(viewportHeight) &&
    viewportHeight > 0;
  // Clamp the candidate visible rect to the on-screen viewport before
  // comparing occluders so scrolled-off-screen portions (e.g. a tall string
  // whose top has scrolled far above y = 0) never win the split comparison
  // over the on-screen region below a sticky header.
  let vx0 = Math.max(x0, 0);
  let vy0 = Math.max(y0, 0);
  let vx1 = hasVw ? Math.min(x1, viewportWidth) : x1;
  let vy1 = hasVh ? Math.min(y1, viewportHeight) : y1;
  if (vx1 - vx0 <= 0.001 || vy1 - vy0 <= 0.001) {
    return { hidden: false, clipPath: '' };
  }

  let trimTop = false;
  let trimRight = false;
  let trimBottom = false;
  let trimLeft = false;

  // Iteratively clip full-width and full-height occluders against the
  // *remaining* visible rect so L-shaped junctions (e.g. a sticky header
  // above a frozen left column starting at headerBottom) clip cleanly on
  // both axes instead of misclassifying the frozen column as a bottom cut.
  let passes = 0;
  let changed = true;
  while (changed && passes <= occlusions.length) {
    changed = false;
    passes += 1;
    for (const occ of occlusions) {
      if (vx1 - vx0 <= 0.001 || vy1 - vy0 <= 0.001) {
        return { hidden: true, clipPath: '' };
      }
      const ox0 = occ.x;
      const oy0 = occ.y;
      const ox1 = occ.x + occ.width;
      const oy1 = occ.y + occ.height;
      const ix0 = Math.max(vx0, ox0);
      const iy0 = Math.max(vy0, oy0);
      const ix1 = Math.min(vx1, ox1);
      const iy1 = Math.min(vy1, oy1);
      if (ix1 <= ix0 || iy1 <= iy0) continue;

      const spansFullW = ox0 <= vx0 && ox1 >= vx1;
      const spansFullH = oy0 <= vy0 && oy1 >= vy1;
      if (spansFullW) {
        if (oy0 <= vy0) {
          if (iy1 > vy0) {
            vy0 = iy1;
            trimTop = true;
            changed = true;
          }
        } else if (oy1 >= vy1) {
          if (iy0 < vy1) {
            vy1 = iy0;
            trimBottom = true;
            changed = true;
          }
        } else {
          const topHalf = oy0 - vy0;
          const bottomHalf = vy1 - oy1;
          if (topHalf >= bottomHalf) {
            vy1 = oy0;
            trimBottom = true;
          } else {
            vy0 = oy1;
            trimTop = true;
          }
          changed = true;
        }
      } else if (spansFullH) {
        if (ox0 <= vx0) {
          if (ix1 > vx0) {
            vx0 = ix1;
            trimLeft = true;
            changed = true;
          }
        } else if (ox1 >= vx1) {
          if (ix0 < vx1) {
            vx1 = ix0;
            trimRight = true;
            changed = true;
          }
        } else {
          const leftHalf = ox0 - vx0;
          const rightHalf = vx1 - ox1;
          if (leftHalf >= rightHalf) {
            vx1 = ox0;
            trimRight = true;
          } else {
            vx0 = ox1;
            trimLeft = true;
          }
          changed = true;
        }
      }
    }
  }

  // Any remaining partial corner overlap picks the single-edge cut that
  // preserves the largest visible area.
  for (const occ of occlusions) {
    if (vx1 - vx0 <= 0.001 || vy1 - vy0 <= 0.001) {
      return { hidden: true, clipPath: '' };
    }
    const ox0 = occ.x;
    const oy0 = occ.y;
    const ox1 = occ.x + occ.width;
    const oy1 = occ.y + occ.height;
    const ix0 = Math.max(vx0, ox0);
    const iy0 = Math.max(vy0, oy0);
    const ix1 = Math.min(vx1, ox1);
    const iy1 = Math.min(vy1, oy1);
    if (ix1 <= ix0 || iy1 <= iy0) continue;

    let bestArea = -1;
    let bestX0 = vx0;
    let bestY0 = vy0;
    let bestX1 = vx1;
    let bestY1 = vy1;
    let bestEdge: 'top' | 'bottom' | 'left' | 'right' | null = null;
    const consider = (
      nx0: number,
      ny0: number,
      nx1: number,
      ny1: number,
      edge: 'top' | 'bottom' | 'left' | 'right',
    ): void => {
      const area = Math.max(0, nx1 - nx0) * Math.max(0, ny1 - ny0);
      if (area > bestArea) {
        bestArea = area;
        bestX0 = nx0;
        bestY0 = ny0;
        bestX1 = nx1;
        bestY1 = ny1;
        bestEdge = edge;
      }
    };
    if (oy0 <= vy0 && iy1 > vy0) consider(vx0, iy1, vx1, vy1, 'top');
    if (oy1 >= vy1 && iy0 < vy1) consider(vx0, vy0, vx1, iy0, 'bottom');
    if (ox0 <= vx0 && ix1 > vx0) consider(ix1, vy0, vx1, vy1, 'left');
    if (ox1 >= vx1 && ix0 < vx1) consider(vx0, vy0, ix0, vy1, 'right');
    if (bestEdge !== null) {
      vx0 = bestX0;
      vy0 = bestY0;
      vx1 = bestX1;
      vy1 = bestY1;
      if (bestEdge === 'top') trimTop = true;
      else if (bestEdge === 'bottom') trimBottom = true;
      else if (bestEdge === 'left') trimLeft = true;
      else trimRight = true;
    } else {
      vy0 = iy1;
      trimTop = true;
    }
  }

  if (!trimTop && !trimRight && !trimBottom && !trimLeft) {
    return { hidden: false, clipPath: '' };
  }

  if (vx1 - vx0 <= 0.001 || vy1 - vy0 <= 0.001) {
    return { hidden: true, clipPath: '' };
  }

  const clipTop = trimTop ? Math.max(0, vy0 - y0) : 0;
  const clipRight = trimRight ? Math.max(0, x1 - vx1) : 0;
  const clipBottom = trimBottom ? Math.max(0, y1 - vy1) : 0;
  const clipLeft = trimLeft ? Math.max(0, vx0 - x0) : 0;

  const visibleW = width - clipLeft - clipRight;
  const visibleH = height - clipTop - clipBottom;
  if (visibleW <= 0.001 || visibleH <= 0.001) {
    return { hidden: true, clipPath: '' };
  }
  if (
    clipTop <= 0 &&
    clipRight <= 0 &&
    clipBottom <= 0 &&
    clipLeft <= 0
  ) {
    return { hidden: false, clipPath: '' };
  }
  return {
    hidden: false,
    clipPath: `inset(${formatCssNumber(clipTop)}px ${formatCssNumber(clipRight)}px ${formatCssNumber(clipBottom)}px ${formatCssNumber(clipLeft)}px)`,
  };
}

function setDataMultilineAttribute(el: HTMLElement, multiline: boolean): void {
  const element = el as unknown as {
    setAttribute?: (name: string, value: string) => void;
    removeAttribute?: (name: string) => void;
    getAttribute?: (name: string) => string | null;
    attributes?: Map<string, string>;
  };
  if (multiline) {
    if (typeof element.setAttribute === 'function') {
      element.setAttribute('data-multiline', 'true');
    }
    return;
  }
  if (typeof element.removeAttribute === 'function') {
    element.removeAttribute('data-multiline');
  } else if (
    element.attributes !== undefined &&
    typeof element.attributes.delete === 'function'
  ) {
    element.attributes.delete('data-multiline');
  } else if (
    typeof element.setAttribute === 'function' &&
    typeof element.getAttribute === 'function' &&
    element.getAttribute('data-multiline') !== null
  ) {
    element.setAttribute('data-multiline', 'false');
  }
}

function formatCssNumber(value: number): string {
  return String(Number(value.toFixed(3)));
}

function setCssVar(el: HTMLElement, name: string, value: string): void {
  const style = el.style;
  if (style !== undefined && typeof style.setProperty === 'function') {
    style.setProperty(name, value);
  } else if (style !== undefined) {
    (style as unknown as Record<string, string>)[name] = value;
  }
}

function normalizeZoom(camera: FrameCamera): number {
  return camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
}

function isVisibleOnScreen(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  const margin = 32;
  return !(
    x + width < -margin ||
    x > viewportWidth + margin ||
    y + height < -margin ||
    y > viewportHeight + margin
  );
}

function resolveTextColor(
  run: SceneTextRun,
  palette: ThemePaletteSnapshot,
): string {
  if (run.isError) {
    return palette.mode === 'dark'
      ? 'oklch(0.68 0.19 25)'
      : 'oklch(0.55 0.22 25)';
  }
  if (run.isPlaceholder || run.isGhost) {
    return palette.fgMuted;
  }
  return palette.resolveHue(run.hue).fg;
}

export class FlatDomPool {
  private readonly container: HTMLElement;
  private readonly explicitMaxActiveDom: number | undefined;
  private effectiveMaxActiveDom: number;
  private readonly freeWidgetPools = new Map<string, WidgetNode[]>();
  private readonly activeWidgets = new Map<string, LiveWidget>();
  private readonly activeTextLeaves = new Map<string, TextLeafNode>();
  private readonly freeTextLeaves: TextLeafNode[] = [];
  private readonly installedStyleSheets = new WeakMap<object, WeakSet<CSSStyleSheet>>();
  private totalDomNodes = 0;

  constructor(container: HTMLElement, options?: FlatDomPoolOptions) {
    this.container = container;
    this.explicitMaxActiveDom = options?.maxActiveDom;
    this.effectiveMaxActiveDom =
      this.explicitMaxActiveDom !== undefined
        ? Math.max(0, Math.min(MAX_ACTIVE_DOM, this.explicitMaxActiveDom))
        : MAX_ACTIVE_DOM;
  }

  private resolveEffectiveMaxDom(vw: number, vh: number): number {
    if (this.explicitMaxActiveDom !== undefined) {
      // Preserve the hard MAX_ACTIVE_DOM ceiling for explicit overrides.
      return Math.max(0, Math.min(MAX_ACTIVE_DOM, this.explicitMaxActiveDom));
    }
    if (vw <= 1920 && vh <= 1080) {
      return MAX_ACTIVE_DOM;
    }
    return Math.min(
      2400,
      Math.max(MAX_ACTIVE_DOM, Math.ceil((vw * vh) / (96 * 22)) + 160),
    );
  }

  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    descriptors?: ReadonlyMap<string, DomSlotDescriptor>,
    reader?: DocReader,
    dpr?: number,
    options?: FlatDomPoolSyncOptions | readonly StickyOcclusionRect[],
  ): DomPoolSyncResult;
  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    reader?: DocReader,
    descriptors?: ReadonlyMap<string, DomSlotDescriptor>,
    dpr?: number,
    options?: FlatDomPoolSyncOptions | readonly StickyOcclusionRect[],
  ): DomPoolSyncResult;
  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    options: FlatDomPoolSyncOptions | readonly StickyOcclusionRect[],
  ): DomPoolSyncResult;
  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    arg4?:
      | ReadonlyMap<string, DomSlotDescriptor>
      | DocReader
      | FlatDomPoolSyncOptions
      | readonly StickyOcclusionRect[],
    arg5?: DocReader | ReadonlyMap<string, DomSlotDescriptor>,
    arg6?:
      | number
      | FlatDomPoolSyncOptions
      | readonly StickyOcclusionRect[],
    arg7?: FlatDomPoolSyncOptions | readonly StickyOcclusionRect[],
  ): DomPoolSyncResult {
    let descriptors: ReadonlyMap<string, DomSlotDescriptor> | undefined;
    let reader: DocReader | undefined;
    let rawDpr: number | undefined;
    let rawOptions:
      | FlatDomPoolSyncOptions
      | readonly StickyOcclusionRect[]
      | undefined;

    if (isPoolSyncOptions(arg4) || Array.isArray(arg4)) {
      rawOptions = arg4 as
        | FlatDomPoolSyncOptions
        | readonly StickyOcclusionRect[];
      rawDpr = typeof arg6 === 'number' ? arg6 : undefined;
    } else {
      const resolved = resolveSyncArgs(
        arg4 as
          | ReadonlyMap<string, DomSlotDescriptor>
          | DocReader
          | undefined,
        arg5,
      );
      descriptors = resolved.descriptors;
      reader = resolved.reader;
      if (typeof arg6 === 'number') {
        rawDpr = arg6;
        rawOptions = arg7;
      } else if (arg6 !== undefined) {
        rawOptions = arg6 as
          | FlatDomPoolSyncOptions
          | readonly StickyOcclusionRect[];
        rawDpr = typeof arg7 === 'number' ? arg7 : undefined;
      } else {
        rawOptions = arg7;
      }
    }

    const options = normalizeSyncOptions(rawOptions);
    const zoom = normalizeZoom(camera);
    const safeDpr =
      rawDpr !== undefined && Number.isFinite(rawDpr) && rawDpr > 0
        ? rawDpr
        : 1;
    const vw = camera.viewportWidth;
    const vh = camera.viewportHeight;
    const effectiveMaxDom = this.resolveEffectiveMaxDom(vw, vh);
    this.effectiveMaxActiveDom = effectiveMaxDom;
    const screenOcclusions = buildScreenOcclusions(
      camera,
      zoom,
      options?.occlusionRects,
    );
    const layerOcclusionCache = new Map<
      SceneRenderLayer,
      readonly ScreenOcclusion[]
    >();
    const getOcclusionsForLayer = (
      layer: SceneRenderLayer,
    ): readonly ScreenOcclusion[] => {
      const cached = layerOcclusionCache.get(layer);
      if (cached !== undefined) return cached;
      const filtered = occlusionsForLayer(screenOcclusions, layer);
      layerOcclusionCache.set(layer, filtered);
      return filtered;
    };
    const widgetLayer: SceneRenderLayer = options?.clipLayer ?? 'body';
    const widgetOcclusions = getOcclusionsForLayer(widgetLayer);

    if (this.container.scrollTop !== 0) this.container.scrollTop = 0;
    if (this.container.scrollLeft !== 0) this.container.scrollLeft = 0;

    // 1. Widget slots have priority over text leaves.
    const visibleWidgets: Array<{
      readonly slotKey: string;
      readonly slot: SceneWidgetSlot;
      readonly descriptor: DomSlotDescriptor;
      readonly sx: number;
      readonly sy: number;
      readonly sw: number;
      readonly sh: number;
    }> = [];
    const seenWidgetKeys = new Set<string>();

    for (const slot of packet.widgetSlots) {
      if (visibleWidgets.length >= effectiveMaxDom) break;
      const descriptor = descriptors?.get(slot.domSlotId);
      if (descriptor === undefined) continue;
      const sx = (slot.rect.x - camera.x) * zoom;
      const sy = (slot.rect.y - camera.y) * zoom;
      const sw = slot.rect.width * zoom;
      const sh = slot.rect.height * zoom;
      if (!isVisibleOnScreen(sx, sy, sw, sh, vw, vh)) continue;
      const slotKey = `${String(slot.nodeId)}:${slot.domSlotId}`;
      if (seenWidgetKeys.has(slotKey)) continue;
      seenWidgetKeys.add(slotKey);
      visibleWidgets.push({ slotKey, slot, descriptor, sx, sy, sw, sh });
    }

    const visibleWidgetByKey = new Map<
      string,
      {
        readonly slotKey: string;
        readonly slot: SceneWidgetSlot;
        readonly descriptor: DomSlotDescriptor;
        readonly sx: number;
        readonly sy: number;
        readonly sw: number;
        readonly sh: number;
      }
    >();
    for (const entry of visibleWidgets) {
      visibleWidgetByKey.set(entry.slotKey, entry);
    }

    // Release widgets that left the viewport, were removed, or changed descriptor.
    for (const [key, live] of [...this.activeWidgets]) {
      const next = visibleWidgetByKey.get(key);
      if (
        next === undefined ||
        next.descriptor !== live.descriptor ||
        next.slot.nodeId !== live.nodeId
      ) {
        this.activeWidgets.delete(key);
        this.releaseWidget(live.node);
      }
    }

    for (const entry of visibleWidgets) {
      const { slotKey, slot, descriptor, sx, sy, sw, sh } = entry;
      this.installStyleSheet(descriptor.styleSheet);

      const existing = this.activeWidgets.get(slotKey);
      if (existing !== undefined) {
        this.applyWidgetBox(
          existing.node,
          sx,
          sy,
          sw,
          sh,
          palette,
          zoom,
          safeDpr,
          widgetOcclusions,
          vw,
          vh,
        );
        try {
          existing.descriptor.update(
            existing.node.el,
            existing.nodeId,
            reader as DocReader,
          );
        } catch {
          // Slot update failures stay isolated from the frame loop.
        }
        continue;
      }

      const node = this.acquireWidgetNode(descriptor.poolKey);
      if (node === null) continue;

      node.poolKey = descriptor.poolKey;
      node.descriptor = descriptor;
      node.nodeId = slot.nodeId;
      this.applyWidgetBox(
        node,
        sx,
        sy,
        sw,
        sh,
        palette,
        zoom,
        safeDpr,
        widgetOcclusions,
        vw,
        vh,
      );
      this.activeWidgets.set(slotKey, {
        node,
        descriptor,
        nodeId: slot.nodeId,
      });
      try {
        descriptor.mount(node.el, slot.nodeId, reader as DocReader);
      } catch {
        // Keep the wrapper allocated even if mount fails; the next frame can update.
      }
    }

    // 2. Text leaves share the remaining DOM budget.
    const textBudget = Math.max(0, effectiveMaxDom - this.activeWidgets.size);
    const occurrenceByNode = new Map<string, number>();
    const selectedKeys = new Set<string>();
    const selected: Array<{
      readonly key: string;
      readonly run: SceneTextRun;
      readonly sx: number;
      readonly sy: number;
      readonly sw: number;
      readonly sh: number;
    }> = [];
    const overflowTextRuns: SceneTextRun[] = [];

    for (const run of packet.textRuns) {
      const nodeKey = String(run.nodeId);
      let rawKey: string;
      if (run.isComment === true) {
        rawKey = `${nodeKey}:c:${run.commentPlacement ?? 'leading'}`;
      } else {
        const occ = occurrenceByNode.get(nodeKey) ?? 0;
        occurrenceByNode.set(nodeKey, occ + 1);
        rawKey =
          run.colKey !== undefined
            ? `${nodeKey}:${run.rowId === undefined ? '' : String(run.rowId)}:${run.colKey}`
            : `${nodeKey}:${occ}`;
      }

      const sx = (run.rect.x - camera.x) * zoom;
      const sy = (run.rect.y - camera.y) * zoom;
      const sw = run.rect.width * zoom;
      const sh = run.rect.height * zoom;
      if (!isVisibleOnScreen(sx, sy, sw, sh, vw, vh)) continue;

      if (selected.length >= textBudget) {
        overflowTextRuns.push(run);
        continue;
      }

      let key = rawKey;
      let suffix = 0;
      while (selectedKeys.has(key)) {
        suffix += 1;
        key = `${rawKey}#${suffix}`;
      }
      selectedKeys.add(key);
      selected.push({ key, run, sx, sy, sw, sh });
    }

    // Return previously active leaves that are no longer selected to the free pool.
    for (const [key, leaf] of [...this.activeTextLeaves]) {
      if (!selectedKeys.has(key)) {
        this.activeTextLeaves.delete(key);
        this.hideTextLeaf(leaf);
        this.freeTextLeaves.push(leaf);
      }
    }

    for (const entry of selected) {
      let leaf = this.activeTextLeaves.get(entry.key);
      if (leaf === undefined) {
        const pooled = this.freeTextLeaves.shift();
        if (pooled !== undefined) {
          leaf = pooled;
        } else {
          leaf = this.createTextLeaf();
          if (leaf === undefined) {
            overflowTextRuns.push(entry.run);
            continue;
          }
        }
        this.activeTextLeaves.set(entry.key, leaf);
      }
      this.applyTextLeaf(
        leaf,
        entry.run,
        camera,
        palette,
        zoom,
        entry.sx,
        entry.sy,
        entry.sw,
        entry.sh,
        safeDpr,
        getOcclusionsForLayer(
          entry.run.layer ?? options?.clipLayer ?? 'body',
        ),
      );
    }

    this.trimIdlePools();

    const activeTextCount = this.activeTextLeaves.size;
    const activeWidgetCount = this.activeWidgets.size;
    return {
      activeTextCount,
      activeWidgetCount,
      activeTotal: activeTextCount + activeWidgetCount,
      overflowTextRuns,
    };
  }

  getActiveCount(): number {
    return this.activeTextLeaves.size + this.activeWidgets.size;
  }

  getActiveTextCount(): number {
    return this.activeTextLeaves.size;
  }

  getActiveWidgetCount(): number {
    return this.activeWidgets.size;
  }

  getTotalDomNodeCount(): number {
    return this.totalDomNodes;
  }

  clear(): void {
    for (const live of this.activeWidgets.values()) {
      this.releaseWidget(live.node);
    }
    this.activeWidgets.clear();

    for (const leaf of this.activeTextLeaves.values()) {
      this.hideTextLeaf(leaf);
      this.freeTextLeaves.push(leaf);
    }
    this.activeTextLeaves.clear();
  }

  dispose(): void {
    for (const live of this.activeWidgets.values()) {
      try {
        live.descriptor.unmount(live.node.el);
      } catch {
        // Ignore unmount failures during teardown.
      }
      this.clearElementChildren(live.node.el);
    }
    this.activeWidgets.clear();
    this.activeTextLeaves.clear();
    this.freeTextLeaves.length = 0;
    this.freeWidgetPools.clear();

    if (typeof this.container.replaceChildren === 'function') {
      this.container.replaceChildren();
    } else {
      const children = Array.from(this.container.children ?? []);
      for (const child of children) {
        this.container.removeChild(child);
      }
      this.container.textContent = '';
    }
    this.totalDomNodes = 0;
  }

  private createElement<K extends keyof HTMLElementTagNameMap>(
    tag: K,
  ): HTMLElementTagNameMap[K] {
    const doc = this.container.ownerDocument;
    if (doc !== null && doc !== undefined) {
      return doc.createElement(tag);
    }
    return document.createElement(tag);
  }

  private installStyleSheet(sheet: CSSStyleSheet | undefined): void {
    if (sheet === undefined) return;

    let root: (Node & StyleSheetRoot) | null = null;
    if (typeof this.container.getRootNode === 'function') {
      const candidate = this.container.getRootNode();
      if (candidate !== null && candidate !== undefined) {
        const typed = candidate as Node & StyleSheetRoot;
        if (Array.isArray(typed.adoptedStyleSheets)) {
          root = typed;
        }
      }
    }
    if (root === null) {
      const doc = this.container.ownerDocument as
        | (Document & StyleSheetRoot)
        | null
        | undefined;
      if (doc !== null && doc !== undefined && Array.isArray(doc.adoptedStyleSheets)) {
        root = doc;
      }
    }
    if (root === null) return;

    const tracked = this.installedStyleSheets.get(root);
    if (tracked?.has(sheet) === true) return;

    const current = root.adoptedStyleSheets;
    if (!Array.isArray(current)) return;
    if (!current.includes(sheet)) {
      try {
        root.adoptedStyleSheets = [...current, sheet];
      } catch {
        return;
      }
    }
    if (tracked !== undefined) {
      tracked.add(sheet);
    } else {
      const set = new WeakSet<CSSStyleSheet>();
      set.add(sheet);
      this.installedStyleSheets.set(root, set);
    }
  }

  private ensureCapacity(allowEvictActiveText: boolean): boolean {
    while (this.totalDomNodes >= this.effectiveMaxActiveDom) {
      if (!this.evictOneIdleNode(allowEvictActiveText)) return false;
    }
    return true;
  }

  private evictOneIdleNode(allowEvictActiveText: boolean): boolean {
    const freeText = this.freeTextLeaves.pop();
    if (freeText !== undefined) {
      this.removeNodeElement(freeText.el);
      return true;
    }

    for (const [poolKey, pool] of this.freeWidgetPools) {
      const freeWidget = pool.pop();
      if (freeWidget !== undefined) {
        if (pool.length === 0) this.freeWidgetPools.delete(poolKey);
        this.removeNodeElement(freeWidget.el);
        return true;
      }
    }

    if (allowEvictActiveText) {
      const first = this.activeTextLeaves.entries().next();
      if (!first.done) {
        const [key, leaf] = first.value;
        this.activeTextLeaves.delete(key);
        this.removeNodeElement(leaf.el);
        return true;
      }
    }

    return false;
  }

  private removeNodeElement(el: HTMLElement): void {
    const parent = el.parentNode;
    if (
      parent !== null &&
      parent !== undefined &&
      typeof parent.removeChild === 'function'
    ) {
      try {
        parent.removeChild(el);
      } catch {
        // Ignore already-detached elements.
      }
    } else if (typeof this.container.removeChild === 'function') {
      try {
        this.container.removeChild(el);
      } catch {
        // Ignore already-detached elements.
      }
    }
    this.totalDomNodes = Math.max(0, this.totalDomNodes - 1);
  }

  private acquireWidgetNode(poolKey: string): WidgetNode | null {
    const pool = this.freeWidgetPools.get(poolKey);
    if (pool !== undefined) {
      const node = pool.shift();
      if (pool.length === 0) this.freeWidgetPools.delete(poolKey);
      if (node !== undefined) {
        return node;
      }
    }

    if (!this.ensureCapacity(true)) return null;

    const el = this.createElement('div');
    el.className = 'tt-dom-slot';
    el.style.display = 'none';
    const node: WidgetNode = {
      el,
      poolKey,
      lastLeft: null,
      lastTop: null,
      lastWidth: null,
      lastHeight: null,
      lastDisplay: 'none',
      lastSlotH: null,
      lastSlotFont: null,
      lastClipPath: null,
      lastVisibility: null,
      lastPointerEvents: null,
      descriptor: null,
      nodeId: null,
    };
    this.container.appendChild(el);
    this.totalDomNodes += 1;
    return node;
  }

  private createTextLeaf(): TextLeafNode | undefined {
    if (!this.ensureCapacity(false)) return undefined;

    const el = this.createElement('span');
    el.className = 'tt-dom-leaf';
    el.style.display = 'none';
    const leaf: TextLeafNode = {
      el,
      lastLeft: null,
      lastTop: null,
      lastWidth: null,
      lastHeight: null,
      lastText: null,
      lastPreview: null,
      lastClassName: null,
      lastColor: null,
      lastTextAlign: null,
      lastFont: null,
      lastOpacity: null,
      lastDisplay: 'none',
      lastClipPath: null,
      lastVisibility: null,
      lastMultiline: null,
      summaryEl: null,
      previewEl: null,
      lastIsComment: null,
      lastCommentShape: null,
      commentPrefixEl: null,
      commentBodyEl: null,
      commentMoreEl: null,
      commentSuffixEl: null,
      commentContentEl: null,
      lineEls: [],
      lastFirstLine: -1,
      lastLastLine: -1,
      lastLinePitch: null,
      lastLineRunText: null,
    };
    this.container.appendChild(el);
    this.totalDomNodes += 1;
    return leaf;
  }

  private applyWidgetBox(
    node: WidgetNode,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    palette: ThemePaletteSnapshot,
    zoom: number,
    safeDpr: number,
    occlusions: readonly ScreenOcclusion[],
    vw: number,
    vh: number,
  ): void {
    const x0 = snapFillPx(sx, safeDpr);
    const y0 = snapFillPx(sy, safeDpr);
    const x1 = snapFillPx(sx + sw, safeDpr);
    const y1 = snapFillPx(sy + sh, safeDpr);
    const w = Math.max(0, x1 - x0);
    const h = Math.max(0, y1 - y0);

    const left = `${formatCssNumber(x0)}px`;
    if (node.lastLeft !== left) {
      node.el.style.left = left;
      node.lastLeft = left;
    }
    const top = `${formatCssNumber(y0)}px`;
    if (node.lastTop !== top) {
      node.el.style.top = top;
      node.lastTop = top;
    }
    const width = `${formatCssNumber(w)}px`;
    if (node.lastWidth !== width) {
      node.el.style.width = width;
      node.lastWidth = width;
    }
    const height = `${formatCssNumber(h)}px`;
    if (node.lastHeight !== height) {
      node.el.style.height = height;
      node.lastHeight = height;
    }

    const slotH = `${formatCssNumber(h)}px`;
    if (node.lastSlotH !== slotH) {
      setCssVar(node.el, '--tt-slot-h', slotH);
      node.lastSlotH = slotH;
    }
    const slotFont = `${Math.max(3, Math.round((palette.fontSizePx - 1) * zoom))}px`;
    if (node.lastSlotFont !== slotFont) {
      setCssVar(node.el, '--tt-slot-font', slotFont);
      node.lastSlotFont = slotFont;
    }

    const clip = computeOcclusionClip(x0, y0, w, h, occlusions, vw, vh);
    const visibility = clip.hidden ? 'hidden' : '';
    if (node.lastVisibility !== visibility) {
      node.el.style.visibility = visibility;
      node.lastVisibility = visibility;
    }
    const pointerEvents = clip.hidden ? 'none' : '';
    if (node.lastPointerEvents !== pointerEvents) {
      node.el.style.pointerEvents = pointerEvents;
      node.lastPointerEvents = pointerEvents;
    }
    if (node.lastClipPath !== clip.clipPath) {
      node.el.style.clipPath = clip.clipPath;
      node.lastClipPath = clip.clipPath;
    }

    if (node.lastDisplay !== '') {
      node.el.style.display = '';
      node.lastDisplay = '';
    }
  }

  private applyTextLeaf(
    leaf: TextLeafNode,
    run: SceneTextRun,
    camera: FrameCamera,
    palette: ThemePaletteSnapshot,
    zoom: number,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    safeDpr: number,
    occlusions: readonly ScreenOcclusion[],
  ): void {
    const strokeW = strokeWidthForCssPx(1, safeDpr).lineWidth;
    const x0 =
      run.gutterLeft !== undefined && run.gutterLeft > 0
        ? snapFillPx((run.rect.x - run.gutterLeft - camera.x) * zoom, safeDpr) +
          strokeW
        : snapFillPx(sx, safeDpr);
    const y0 =
      run.gutterTop !== undefined && run.gutterTop > 0
        ? snapFillPx((run.rect.y - run.gutterTop - camera.y) * zoom, safeDpr) +
          strokeW
        : snapFillPx(sy, safeDpr);
    const x1 = snapFillPx(sx + sw, safeDpr);
    const y1 = snapFillPx(sy + sh, safeDpr);
    const w = Math.max(0, x1 - x0);
    const h = Math.max(0, y1 - y0);

    const left = `${formatCssNumber(x0)}px`;
    if (leaf.lastLeft !== left) {
      leaf.el.style.left = left;
      leaf.lastLeft = left;
    }

    const top = `${formatCssNumber(y0)}px`;
    if (leaf.lastTop !== top) {
      leaf.el.style.top = top;
      leaf.lastTop = top;
    }

    const width = `${formatCssNumber(w)}px`;
    if (leaf.lastWidth !== width) {
      leaf.el.style.width = width;
      leaf.lastWidth = width;
    }

    const height = `${formatCssNumber(h)}px`;
    if (leaf.lastHeight !== height) {
      leaf.el.style.height = height;
      leaf.lastHeight = height;
    }

    const isComment = run.isComment === true;
    if (leaf.lastIsComment !== isComment) {
      const wasComment = leaf.lastIsComment === true;
      this.clearElementChildren(leaf.el);
      leaf.el.textContent = '';
      leaf.summaryEl = null;
      leaf.previewEl = null;
      leaf.commentPrefixEl = null;
      leaf.commentBodyEl = null;
      leaf.commentMoreEl = null;
      leaf.commentSuffixEl = null;
      leaf.commentContentEl = null;
      leaf.lineEls.length = 0;
      leaf.lastFirstLine = -1;
      leaf.lastLastLine = -1;
      leaf.lastLinePitch = null;
      leaf.lastLineRunText = null;
      leaf.lastCommentShape = null;
      leaf.lastText = null;
      leaf.lastPreview = null;
      leaf.lastMultiline = null;
      leaf.lastIsComment = isComment;
      if (wasComment && !isComment) {
        leaf.el.style.display = '';
        leaf.el.style.alignItems = '';
        leaf.el.style.fontStyle = '';
        leaf.el.style.overflow = '';
        leaf.el.style.whiteSpace = '';
        leaf.lastDisplay = '';
      }
    }

    const className = run.isCollapsedChip
      ? 'tt-dom-leaf tt-collapsed-chip'
      : isComment
        ? 'tt-dom-leaf tt-dom-comment'
        : 'tt-dom-leaf';
    if (leaf.lastClassName !== className) {
      leaf.el.className = className;
      leaf.lastClassName = className;
    }

    if (leaf.lastMultiline !== run.multiline) {
      setDataMultilineAttribute(leaf.el, run.multiline);
      leaf.lastMultiline = run.multiline;
    }

    if (isComment) {
      const cPal = resolveCommentPalette(palette);
      const worldFont = Math.max(10, palette.fontSizePx - 1);
      const scalarLineH =
        palette.lineHeightPx > 0 ? palette.lineHeightPx : 18;
      const inlineSingleLine =
        !run.multiline && run.rect.height >= scalarLineH;
      const worldLineHeight = inlineSingleLine
        ? scalarLineH
        : Math.max(15, scalarLineH - 2);
      const fontSize = Math.max(3, Math.round(worldFont * zoom));
      const lineHeight = Math.max(4, Math.round(worldLineHeight * zoom));
      const font = `${fontSize}px/${formatCssNumber(lineHeight)}px ${palette.fontMono}`;
      const rawPrefix = run.commentPrefix ?? '';
      const rawSuffix = run.commentSuffix;
      const hasBody = run.text.length > 0;
      const prefix = formatCommentPrefix(rawPrefix, hasBody);
      const suffix = formatCommentSuffix(rawSuffix, hasBody);
      const hint = run.commentExpandHint;
      const hasPrefix = prefix.length > 0;
      const hasSuffix = suffix.length > 0;
      const hasHint = hint !== undefined && hint.length > 0;
      const shape = `${run.multiline ? 'm' : 's'}|${hasPrefix ? '1' : '0'}|${hasHint ? '1' : '0'}|${hasSuffix ? '1' : '0'}`;
      if (leaf.lastCommentShape !== shape) {
        this.clearElementChildren(leaf.el);
        leaf.commentPrefixEl = null;
        leaf.commentBodyEl = null;
        leaf.commentMoreEl = null;
        leaf.commentSuffixEl = null;
        leaf.commentContentEl = null;
        if (hasPrefix) {
          const prefixEl = this.createElement('span');
          prefixEl.className = 'tt-comment-sigil';
          leaf.el.appendChild(prefixEl);
          leaf.commentPrefixEl = prefixEl;
        }
        let containerEl: HTMLElement = leaf.el;
        if (run.multiline) {
          const contentEl = this.createElement('span');
          contentEl.className = 'tt-comment-content';
          leaf.el.appendChild(contentEl);
          leaf.commentContentEl = contentEl;
          containerEl = contentEl;
        }
        const bodyEl = this.createElement('span');
        bodyEl.className = 'tt-comment-body';
        containerEl.appendChild(bodyEl);
        leaf.commentBodyEl = bodyEl;
        if (hasHint) {
          const moreEl = this.createElement('span');
          moreEl.className = 'tt-comment-more';
          containerEl.appendChild(moreEl);
          leaf.commentMoreEl = moreEl;
        }
        if (hasSuffix) {
          const suffixEl = this.createElement('span');
          suffixEl.className = 'tt-comment-sigil tt-comment-suffix';
          containerEl.appendChild(suffixEl);
          leaf.commentSuffixEl = suffixEl;
        }
        leaf.lastCommentShape = shape;
      }
      const styleSigilChild = (el: HTMLSpanElement): void => {
        if (el.style.color !== cPal.sigil) el.style.color = cPal.sigil;
        if (el.style.fontStyle !== 'normal') el.style.fontStyle = 'normal';
        if (el.style.borderRadius !== '0px') el.style.borderRadius = '0px';
        if (el.style.boxShadow !== 'none') el.style.boxShadow = 'none';
        if (el.style.border !== '0') el.style.border = '0';
        if (el.style.padding !== '0') el.style.padding = '0';
        if (el.style.margin !== '0') el.style.margin = '0';
        if (el.style.background !== 'transparent') {
          el.style.background = 'transparent';
        }
      };
      if (leaf.commentPrefixEl !== null) {
        if (leaf.commentPrefixEl.textContent !== prefix) {
          leaf.commentPrefixEl.textContent = prefix;
        }
        styleSigilChild(leaf.commentPrefixEl);
        if (leaf.commentPrefixEl.style.flexShrink !== '0') {
          leaf.commentPrefixEl.style.flexShrink = '0';
        }
        if (leaf.commentPrefixEl.style.whiteSpace !== 'pre') {
          leaf.commentPrefixEl.style.whiteSpace = 'pre';
        }
      }
      if (leaf.commentContentEl !== null) {
        const contentStyle = leaf.commentContentEl.style;
        if (contentStyle.flex !== '1 1 auto') contentStyle.flex = '1 1 auto';
        if (contentStyle.minWidth !== '0') contentStyle.minWidth = '0';
        if (contentStyle.whiteSpace !== 'pre-wrap') {
          contentStyle.whiteSpace = 'pre-wrap';
        }
      }
      if (leaf.commentBodyEl !== null) {
        if (leaf.commentBodyEl.textContent !== run.text) {
          leaf.commentBodyEl.textContent = run.text;
        }
        if (leaf.commentBodyEl.style.color !== cPal.fg) {
          leaf.commentBodyEl.style.color = cPal.fg;
        }
        if (leaf.commentBodyEl.style.fontStyle !== 'normal') {
          leaf.commentBodyEl.style.fontStyle = 'normal';
        }
        if (leaf.commentBodyEl.style.borderRadius !== '0px') {
          leaf.commentBodyEl.style.borderRadius = '0px';
        }
        if (leaf.commentBodyEl.style.boxShadow !== 'none') {
          leaf.commentBodyEl.style.boxShadow = 'none';
        }
      }
      if (leaf.commentMoreEl !== null && hint !== undefined) {
        if (leaf.commentMoreEl.textContent !== hint) {
          leaf.commentMoreEl.textContent = hint;
        }
        leaf.commentMoreEl.style.marginLeft = `${formatCssNumber(fontSize * 0.35)}px`;
        styleSigilChild(leaf.commentMoreEl);
      }
      if (leaf.commentSuffixEl !== null && suffix.length > 0) {
        if (leaf.commentSuffixEl.textContent !== suffix) {
          leaf.commentSuffixEl.textContent = suffix;
        }
        styleSigilChild(leaf.commentSuffixEl);
      }

      const style = leaf.el.style;
      if (style.font !== font) style.font = font;
      if (style.fontSize !== `${fontSize}px`) {
        style.fontSize = `${fontSize}px`;
      }
      if (style.lineHeight !== `${formatCssNumber(lineHeight)}px`) {
        style.lineHeight = `${formatCssNumber(lineHeight)}px`;
      }
      if (style.fontStyle !== 'normal') style.fontStyle = 'normal';
      if (style.color !== cPal.fg) style.color = cPal.fg;
      if (style.textAlign !== run.align) style.textAlign = run.align;
      const whiteSpace = run.multiline ? 'pre-wrap' : 'pre';
      if (style.whiteSpace !== whiteSpace) style.whiteSpace = whiteSpace;
      if (style.overflow !== 'hidden') style.overflow = 'hidden';
      if (style.borderRadius !== '0px') style.borderRadius = '0px';
      if (style.boxShadow !== 'none') style.boxShadow = 'none';
      const desiredAlignItems = run.multiline ? 'flex-start' : '';
      if (style.alignItems !== desiredAlignItems) {
        style.alignItems = desiredAlignItems;
      }
      const desiredDisplay = run.multiline ? 'flex' : '';
      if (leaf.lastDisplay !== desiredDisplay) {
        style.display = desiredDisplay;
        leaf.lastDisplay = desiredDisplay;
      }
      leaf.lastText = run.text;
      leaf.lastColor = cPal.fg;
      leaf.lastFont = font;
      leaf.lastTextAlign = run.align;
      leaf.lastOpacity = '1';

      const clip = computeOcclusionClip(
        x0,
        y0,
        w,
        h,
        occlusions,
        camera.viewportWidth,
        camera.viewportHeight,
      );
      const visibility = clip.hidden ? 'hidden' : '';
      if (leaf.lastVisibility !== visibility) {
        leaf.el.style.visibility = visibility;
        leaf.lastVisibility = visibility;
      }
      if (leaf.lastClipPath !== clip.clipPath) {
        leaf.el.style.clipPath = clip.clipPath;
        leaf.lastClipPath = clip.clipPath;
      }
      return;
    }

    const fontSize = Math.max(3, Math.round(palette.fontSizePx * zoom));
    const baseLineHeight = Math.max(4, palette.lineHeightPx * zoom);
    const preview = run.collapsedPreview;
    const hasPreview = preview !== undefined && preview.length > 0;
    const renderText =
      run.wrappedLines !== undefined ? run.wrappedLines.join('\n') : run.text;
    const multilineLines =
      !hasPreview && (run.multiline || run.wrappedLines !== undefined)
        ? (run.wrappedLines ?? run.text.split(/\r\n|\r|\n/))
        : null;
    const useFixedLineRows =
      multilineLines !== null && multilineLines.length > 1;

    const desiredWhiteSpace =
      run.wrappedLines !== undefined || useFixedLineRows ? 'pre' : '';
    if (leaf.el.style.whiteSpace !== desiredWhiteSpace) {
      leaf.el.style.whiteSpace = desiredWhiteSpace;
    }

    if (hasPreview) {
      if (leaf.lineEls.length > 0) {
        this.clearMultilineRows(leaf);
      }
      let summaryEl = leaf.summaryEl;
      if (summaryEl === null) {
        summaryEl = this.createElement('span');
        summaryEl.className = 'tt-chip-summary';
        leaf.summaryEl = summaryEl;
      }
      let previewEl = leaf.previewEl;
      if (previewEl === null) {
        previewEl = this.createElement('span');
        previewEl.className = 'tt-chip-preview';
        leaf.previewEl = previewEl;
      }
      if (
        (leaf.el.children?.length ?? 0) !== 2 ||
        summaryEl.parentNode !== leaf.el ||
        previewEl.parentNode !== leaf.el
      ) {
        this.clearElementChildren(leaf.el);
        leaf.el.appendChild(summaryEl);
        leaf.el.appendChild(previewEl);
      }
      if (leaf.lastText !== run.text) {
        const doc = this.container.ownerDocument;
        if (
          run.isCollapsedChip &&
          run.text.startsWith('⊞ ') &&
          doc !== null &&
          doc !== undefined &&
          typeof doc.createElementNS === 'function'
        ) {
          const svgNS = 'http://www.w3.org/2000/svg';
          const svg = doc.createElementNS(svgNS, 'svg');
          svg.setAttribute('width', '10');
          svg.setAttribute('height', '10');
          svg.setAttribute('viewBox', '0 0 10 10');
          svg.setAttribute('fill', 'none');
          svg.setAttribute('aria-hidden', 'true');
          svg.style.display = 'inline-block';
          svg.style.verticalAlign = '-1px';
          svg.style.marginRight = '4px';
          const rectEl = doc.createElementNS(svgNS, 'rect');
          rectEl.setAttribute('x', '0.5');
          rectEl.setAttribute('y', '0.5');
          rectEl.setAttribute('width', '9');
          rectEl.setAttribute('height', '9');
          rectEl.setAttribute('rx', '0');
          rectEl.setAttribute('stroke', 'currentColor');
          rectEl.setAttribute('stroke-width', '1');
          const hLine = doc.createElementNS(svgNS, 'path');
          hLine.setAttribute('d', 'M0.5 4H9.5M4 4V9.5');
          hLine.setAttribute('stroke', 'currentColor');
          hLine.setAttribute('stroke-width', '1');
          svg.appendChild(rectEl);
          svg.appendChild(hLine);
          this.clearElementChildren(summaryEl);
          summaryEl.appendChild(svg as unknown as Node);
          summaryEl.appendChild(doc.createTextNode(run.text.slice(2)));
        } else if (summaryEl.textContent !== run.text) {
          summaryEl.textContent = run.text;
        }
      }
      if (previewEl.textContent !== preview) {
        previewEl.textContent = preview;
      }
      if (previewEl.style.color !== palette.fgMuted) {
        previewEl.style.color = palette.fgMuted;
      }
      const marginLeft =
        Math.max(4, Math.round(COLLAPSED_PREVIEW_GAP * zoom)) + 'px';
      if (previewEl.style.marginLeft !== marginLeft) {
        previewEl.style.marginLeft = marginLeft;
      }
      leaf.lastText = run.text;
      leaf.lastPreview = preview;
    } else if (useFixedLineRows) {
      // Lock each visible line to exact `i * baseLineHeight` pitch so CJK,
      // emoji, or mixed fallback fonts can never expand CSS line-boxes and
      // accumulate vertical drift that clips trailing lines.
      const vh = camera.viewportHeight;
      const overscanLines = 2;
      const firstLine =
        vh > 0
          ? Math.max(0, Math.floor(-y0 / baseLineHeight) - overscanLines)
          : 0;
      const lastLine =
        vh > 0
          ? Math.min(
              multilineLines.length - 1,
              Math.ceil((vh - y0) / baseLineHeight) + overscanLines,
            )
          : multilineLines.length - 1;
      const visibleCount =
        lastLine >= firstLine ? lastLine - firstLine + 1 : 0;
      const linePitchStr = `${formatCssNumber(baseLineHeight)}px`;

      if (
        leaf.lastPreview !== null ||
        leaf.lineEls.length !== visibleCount ||
        leaf.lastFirstLine !== firstLine ||
        leaf.lastLastLine !== lastLine ||
        leaf.lastLinePitch !== linePitchStr ||
        leaf.lastLineRunText !== renderText
      ) {
        if (leaf.lastPreview !== null || (leaf.lineEls.length === 0 && leaf.lastText !== null)) {
          this.clearElementChildren(leaf.el);
          leaf.el.textContent = '';
          leaf.summaryEl = null;
          leaf.previewEl = null;
          leaf.lastPreview = null;
          leaf.lastText = null;
        }
        while (leaf.lineEls.length > visibleCount) {
          const extra = leaf.lineEls.pop();
          if (extra !== undefined && extra.parentNode === leaf.el) {
            leaf.el.removeChild(extra);
          }
        }
        while (leaf.lineEls.length < visibleCount) {
          const lineEl = this.createElement('span');
          lineEl.className = 'tt-dom-line';
          lineEl.style.position = 'absolute';
          lineEl.style.left = '0';
          lineEl.style.right = '0';
          lineEl.style.whiteSpace = 'pre';
          lineEl.style.overflow = 'visible';
          lineEl.style.pointerEvents = 'none';
          lineEl.style.boxSizing = 'border-box';
          leaf.el.appendChild(lineEl);
          leaf.lineEls.push(lineEl);
        }
        for (let k = 0; k < visibleCount; k++) {
          const lineIdx = firstLine + k;
          const lineEl = leaf.lineEls[k]!;
          const topStr = `${formatCssNumber(lineIdx * baseLineHeight)}px`;
          if (lineEl.style.top !== topStr) lineEl.style.top = topStr;
          if (lineEl.style.height !== linePitchStr) {
            lineEl.style.height = linePitchStr;
          }
          if (lineEl.style.lineHeight !== linePitchStr) {
            lineEl.style.lineHeight = linePitchStr;
          }
          const lineText = multilineLines[lineIdx] ?? '';
          if (lineEl.textContent !== lineText) {
            lineEl.textContent = lineText;
          }
        }
        leaf.lastFirstLine = firstLine;
        leaf.lastLastLine = lastLine;
        leaf.lastLinePitch = linePitchStr;
        leaf.lastLineRunText = renderText;
        leaf.lastText = null;
      }
    } else if (leaf.lastPreview !== null || leaf.lineEls.length > 0) {
      this.clearMultilineRows(leaf);
      this.clearElementChildren(leaf.el);
      leaf.summaryEl = null;
      leaf.previewEl = null;
      leaf.el.textContent = renderText;
      leaf.lastText = renderText;
      leaf.lastPreview = null;
    } else if (leaf.lastText !== renderText) {
      leaf.el.textContent = renderText;
      leaf.lastText = renderText;
    }

    const color = run.isCollapsedChip
      ? palette.resolveHue(run.hue).fg
      : resolveTextColor(run, palette);
    if (leaf.lastColor !== color) {
      leaf.el.style.color = color;
      leaf.lastColor = color;
    }

    if (leaf.lastTextAlign !== run.align) {
      leaf.el.style.textAlign = run.align;
      leaf.lastTextAlign = run.align;
    }

    const lineHeight = run.multiline
      ? baseLineHeight
      : h > 0
        ? h
        : baseLineHeight;
    const family = run.mono ? palette.fontMono : palette.fontSans;
    const font = `${fontSize}px/${formatCssNumber(lineHeight)}px ${family}`;
    if (leaf.lastFont !== font) {
      leaf.el.style.font = font;
      leaf.lastFont = font;
    }

    const opacity = run.isCollapsedChip
      ? '1'
      : run.isPlaceholder
        ? '0.78'
        : run.isGhost
          ? '0.62'
          : '1';
    if (leaf.lastOpacity !== opacity) {
      leaf.el.style.opacity = opacity;
      leaf.lastOpacity = opacity;
    }

    const clip = computeOcclusionClip(
      x0,
      y0,
      w,
      h,
      occlusions,
      camera.viewportWidth,
      camera.viewportHeight,
    );
    const visibility = clip.hidden ? 'hidden' : '';
    if (leaf.lastVisibility !== visibility) {
      leaf.el.style.visibility = visibility;
      leaf.lastVisibility = visibility;
    }
    if (leaf.lastClipPath !== clip.clipPath) {
      leaf.el.style.clipPath = clip.clipPath;
      leaf.lastClipPath = clip.clipPath;
    }

    if (leaf.lastDisplay !== '') {
      leaf.el.style.display = '';
      leaf.lastDisplay = '';
    }
  }

  private clearMultilineRows(leaf: TextLeafNode): void {
    if (leaf.lineEls.length > 0) {
      this.clearElementChildren(leaf.el);
      leaf.lineEls.length = 0;
    }
    leaf.lastFirstLine = -1;
    leaf.lastLastLine = -1;
    leaf.lastLinePitch = null;
    leaf.lastLineRunText = null;
  }

  private hideTextLeaf(leaf: TextLeafNode): void {
    if (leaf.lineEls.length > 0) {
      this.clearMultilineRows(leaf);
    }
    if (leaf.lastDisplay !== 'none') {
      leaf.el.style.display = 'none';
      leaf.lastDisplay = 'none';
    }
  }

  private trimIdlePools(): void {
    while (
      this.totalDomNodes > this.effectiveMaxActiveDom &&
      this.freeTextLeaves.length > 0
    ) {
      const extra = this.freeTextLeaves.pop();
      if (extra === undefined) break;
      this.removeNodeElement(extra.el);
    }
    while (this.freeTextLeaves.length > MAX_IDLE_TEXT_LEAVES) {
      const extra = this.freeTextLeaves.pop();
      if (extra === undefined) break;
      this.removeNodeElement(extra.el);
    }
    let idleWidgets = 0;
    for (const pool of this.freeWidgetPools.values()) {
      idleWidgets += pool.length;
    }
    while (
      idleWidgets > MAX_IDLE_WIDGET_NODES ||
      (this.totalDomNodes > this.effectiveMaxActiveDom && idleWidgets > 0)
    ) {
      let removed = false;
      for (const [poolKey, pool] of this.freeWidgetPools) {
        if (pool.length === 0) {
          this.freeWidgetPools.delete(poolKey);
          continue;
        }
        const extra = pool.pop();
        if (extra !== undefined) {
          this.removeNodeElement(extra.el);
          idleWidgets -= 1;
          removed = true;
        }
        if (pool.length === 0) {
          this.freeWidgetPools.delete(poolKey);
        }
        if (removed) break;
      }
      if (!removed) break;
    }
  }

  private releaseWidget(node: WidgetNode): void {
    const descriptor = node.descriptor;
    if (descriptor !== null) {
      try {
        descriptor.unmount(node.el);
      } catch {
        // Ignore unmount failures; still clear children and recycle.
      }
    }

    this.clearElementChildren(node.el);
    if (node.lastDisplay !== 'none') {
      node.el.style.display = 'none';
      node.lastDisplay = 'none';
    }
    node.descriptor = null;
    node.nodeId = null;

    if (this.totalDomNodes > this.effectiveMaxActiveDom) {
      this.removeNodeElement(node.el);
      return;
    }

    let pool = this.freeWidgetPools.get(node.poolKey);
    if (pool === undefined) {
      pool = [];
      this.freeWidgetPools.set(node.poolKey, pool);
    }
    pool.push(node);
  }

  private clearElementChildren(el: HTMLElement): void {
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
    } else {
      el.textContent = '';
    }
  }
}
