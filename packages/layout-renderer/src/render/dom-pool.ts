import type { DocReader, NodeId } from '@typetree/core';
import { COLLAPSED_PREVIEW_GAP } from '../layout/measure.js';
import type {
  DomSlotDescriptor,
  FrameCamera,
  SceneIRPacket,
  SceneTextRun,
  SceneWidgetSlot,
  ThemePaletteSnapshot,
} from '../contracts.js';
import { snapFillPx } from './pixel-snap.js';

export const MAX_ACTIVE_DOM = 600;
const MAX_IDLE_TEXT_LEAVES = 48;
const MAX_IDLE_WIDGET_NODES = 24;

export interface FlatDomPoolOptions {
  readonly maxActiveDom?: number;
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
  summaryEl: HTMLSpanElement | null;
  previewEl: HTMLSpanElement | null;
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
  private readonly maxActiveDom: number;
  private readonly freeWidgetPools = new Map<string, WidgetNode[]>();
  private readonly activeWidgets = new Map<string, LiveWidget>();
  private readonly activeTextLeaves = new Map<string, TextLeafNode>();
  private readonly freeTextLeaves: TextLeafNode[] = [];
  private readonly installedStyleSheets = new WeakMap<object, WeakSet<CSSStyleSheet>>();
  private totalDomNodes = 0;

  constructor(container: HTMLElement, options?: FlatDomPoolOptions) {
    this.container = container;
    this.maxActiveDom = Math.max(
      0,
      Math.min(MAX_ACTIVE_DOM, options?.maxActiveDom ?? MAX_ACTIVE_DOM),
    );
  }

  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    descriptors?: ReadonlyMap<string, DomSlotDescriptor>,
    reader?: DocReader,
    dpr?: number,
  ): DomPoolSyncResult;
  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    reader?: DocReader,
    descriptors?: ReadonlyMap<string, DomSlotDescriptor>,
    dpr?: number,
  ): DomPoolSyncResult;
  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    arg4?: ReadonlyMap<string, DomSlotDescriptor> | DocReader,
    arg5?: DocReader | ReadonlyMap<string, DomSlotDescriptor>,
    dpr?: number,
  ): DomPoolSyncResult {
    const { descriptors, reader } = resolveSyncArgs(arg4, arg5);
    const zoom = normalizeZoom(camera);
    const safeDpr =
      dpr !== undefined && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const vw = camera.viewportWidth;
    const vh = camera.viewportHeight;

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
      if (visibleWidgets.length >= this.maxActiveDom) break;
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
      this.applyWidgetBox(node, sx, sy, sw, sh, palette, zoom, safeDpr);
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
    const textBudget = Math.max(0, this.maxActiveDom - this.activeWidgets.size);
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
      const occ = occurrenceByNode.get(nodeKey) ?? 0;
      occurrenceByNode.set(nodeKey, occ + 1);
      const rawKey =
        run.colKey !== undefined
          ? `${nodeKey}:${run.rowId === undefined ? '' : String(run.rowId)}:${run.colKey}`
          : `${nodeKey}:${occ}`;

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
        palette,
        zoom,
        entry.sx,
        entry.sy,
        entry.sw,
        entry.sh,
        safeDpr,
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
    while (this.totalDomNodes >= this.maxActiveDom) {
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
      summaryEl: null,
      previewEl: null,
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
    const slotFont = `${Math.max(9, Math.round((palette.fontSizePx - 1) * zoom))}px`;
    if (node.lastSlotFont !== slotFont) {
      setCssVar(node.el, '--tt-slot-font', slotFont);
      node.lastSlotFont = slotFont;
    }

    if (node.lastDisplay !== '') {
      node.el.style.display = '';
      node.lastDisplay = '';
    }
  }

  private applyTextLeaf(
    leaf: TextLeafNode,
    run: SceneTextRun,
    palette: ThemePaletteSnapshot,
    zoom: number,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    safeDpr: number,
  ): void {
    const x0 = snapFillPx(sx, safeDpr);
    const y0 = snapFillPx(sy, safeDpr);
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

    const className = run.isCollapsedChip
      ? 'tt-dom-leaf tt-collapsed-chip'
      : 'tt-dom-leaf';
    if (leaf.lastClassName !== className) {
      leaf.el.className = className;
      leaf.lastClassName = className;
    }

    const preview = run.collapsedPreview;
    if (preview !== undefined && preview.length > 0) {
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
          rectEl.setAttribute('x', '0.75');
          rectEl.setAttribute('y', '0.75');
          rectEl.setAttribute('width', '8.5');
          rectEl.setAttribute('height', '8.5');
          rectEl.setAttribute('rx', '1');
          rectEl.setAttribute('stroke', 'currentColor');
          rectEl.setAttribute('stroke-width', '1.1');
          const hLine = doc.createElementNS(svgNS, 'path');
          hLine.setAttribute('d', 'M0.75 4H9.25M4 4V9.25');
          hLine.setAttribute('stroke', 'currentColor');
          hLine.setAttribute('stroke-width', '1.1');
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
    } else if (leaf.lastPreview !== null) {
      this.clearElementChildren(leaf.el);
      leaf.el.textContent = run.text;
      leaf.lastText = run.text;
      leaf.lastPreview = null;
    } else if (leaf.lastText !== run.text) {
      leaf.el.textContent = run.text;
      leaf.lastText = run.text;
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

    const fontSize = Math.max(8, Math.round(palette.fontSizePx * zoom));
    const baseLineHeight = Math.max(10, Math.round(palette.lineHeightPx * zoom));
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

    if (leaf.lastDisplay !== '') {
      leaf.el.style.display = '';
      leaf.lastDisplay = '';
    }
  }

  private hideTextLeaf(leaf: TextLeafNode): void {
    if (leaf.lastDisplay !== 'none') {
      leaf.el.style.display = 'none';
      leaf.lastDisplay = 'none';
    }
  }

  private trimIdlePools(): void {
    while (this.freeTextLeaves.length > MAX_IDLE_TEXT_LEAVES) {
      const extra = this.freeTextLeaves.pop();
      if (extra === undefined) break;
      this.removeNodeElement(extra.el);
    }
    let idleWidgets = 0;
    for (const pool of this.freeWidgetPools.values()) {
      idleWidgets += pool.length;
    }
    while (idleWidgets > MAX_IDLE_WIDGET_NODES) {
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

    if (this.totalDomNodes > this.maxActiveDom) {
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
