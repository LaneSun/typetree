import type { DocReader, NodeId } from '@typetree/core';
import type {
  DomSlotDescriptor,
  FrameCamera,
  SceneIRPacket,
  SceneTextRun,
  SceneWidgetSlot,
  ThemePaletteSnapshot,
} from '../contracts.js';

export const MAX_ACTIVE_DOM = 600;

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
  lastTransform: string | null;
  lastWidth: string | null;
  lastHeight: string | null;
  lastText: string | null;
  lastColor: string | null;
  lastTextAlign: string | null;
  lastFont: string | null;
  lastOpacity: string | null;
  lastDisplay: string | null;
}

interface WidgetNode {
  readonly el: HTMLDivElement;
  poolKey: string;
  lastTransform: string | null;
  lastWidth: string | null;
  lastHeight: string | null;
  lastDisplay: string | null;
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
  ): DomPoolSyncResult;
  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    reader?: DocReader,
    descriptors?: ReadonlyMap<string, DomSlotDescriptor>,
  ): DomPoolSyncResult;
  sync(
    camera: FrameCamera,
    packet: Pick<SceneIRPacket, 'textRuns' | 'widgetSlots'>,
    palette: ThemePaletteSnapshot,
    arg4?: ReadonlyMap<string, DomSlotDescriptor> | DocReader,
    arg5?: DocReader | ReadonlyMap<string, DomSlotDescriptor>,
  ): DomPoolSyncResult {
    const { descriptors, reader } = resolveSyncArgs(arg4, arg5);
    const zoom = normalizeZoom(camera);
    const vw = camera.viewportWidth;
    const vh = camera.viewportHeight;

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
        this.applyWidgetBox(existing.node, sx, sy, sw, sh);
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
      this.applyWidgetBox(node, sx, sy, sw, sh);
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
        const pooled = this.freeTextLeaves.pop();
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
      );
    }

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
      const node = pool.pop();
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
      lastTransform: null,
      lastWidth: null,
      lastHeight: null,
      lastDisplay: 'none',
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
      lastTransform: null,
      lastWidth: null,
      lastHeight: null,
      lastText: null,
      lastColor: null,
      lastTextAlign: null,
      lastFont: null,
      lastOpacity: null,
      lastDisplay: 'none',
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
  ): void {
    const transform = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0)`;
    if (node.lastTransform !== transform) {
      node.el.style.transform = transform;
      node.lastTransform = transform;
    }
    const width = `${Math.max(0, Math.round(sw))}px`;
    if (node.lastWidth !== width) {
      node.el.style.width = width;
      node.lastWidth = width;
    }
    const height = `${Math.max(0, Math.round(sh))}px`;
    if (node.lastHeight !== height) {
      node.el.style.height = height;
      node.lastHeight = height;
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
  ): void {
    const transform = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0)`;
    if (leaf.lastTransform !== transform) {
      leaf.el.style.transform = transform;
      leaf.lastTransform = transform;
    }

    const width = `${Math.max(0, Math.round(sw))}px`;
    if (leaf.lastWidth !== width) {
      leaf.el.style.width = width;
      leaf.lastWidth = width;
    }

    const height = `${Math.max(0, Math.round(sh))}px`;
    if (leaf.lastHeight !== height) {
      leaf.el.style.height = height;
      leaf.lastHeight = height;
    }

    if (leaf.lastText !== run.text) {
      leaf.el.textContent = run.text;
      leaf.lastText = run.text;
    }

    const color = resolveTextColor(run, palette);
    if (leaf.lastColor !== color) {
      leaf.el.style.color = color;
      leaf.lastColor = color;
    }

    if (leaf.lastTextAlign !== run.align) {
      leaf.el.style.textAlign = run.align;
      leaf.lastTextAlign = run.align;
    }

    const family = run.mono ? palette.fontMono : palette.fontSans;
    const fontSize = Math.max(1, palette.fontSizePx * zoom);
    const lineHeight = Math.max(1, palette.lineHeightPx * zoom);
    const font = `${formatCssNumber(fontSize)}px/${formatCssNumber(lineHeight)}px ${family}`;
    if (leaf.lastFont !== font) {
      leaf.el.style.font = font;
      leaf.lastFont = font;
    }

    const opacity = run.isPlaceholder ? '0.35' : run.isGhost ? '0.45' : '1';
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
