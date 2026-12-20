import type { Disposer } from '@typetree/kernel';
import type {
  OverlayPortalManager,
  PortalAnchor,
  PortalHandle,
  PortalLayer,
} from '../contracts.js';
import type { PopoverPlacement } from '../elements/tt-popover.js';
import { TtSegmentedElement } from '../elements/tt-toggle.js';
import {
  detectColorFormat,
  formatColor,
  hsvToSrgb,
  oklchToSrgb,
  parseCssColor,
  srgbToHsv,
  srgbToOklch,
  type ColorFormat,
  type HsvaColor,
  type OklchaColor,
  type RgbaColor,
} from './color-math.js';

export const TYPETREE_PALETTE_SWATCHES: readonly string[] = Object.freeze([
  'oklch(0.62 0 0)',
  'oklch(0.68 0.1 195)',
  'oklch(0.6 0.14 240)',
  'oklch(0.66 0.12 148)',
  'oklch(0.74 0.12 82)',
  'oklch(0.64 0.13 305)',
  'oklch(0.62 0.16 25)',
  'oklch(0.92 0 0)',
]);

export interface ColorPickerPopoverOptions {
  readonly id?: string;
  readonly anchor: PortalAnchor;
  readonly value: string;
  readonly format?: ColorFormat;
  readonly documentColors?: readonly string[];
  readonly showAlpha?: boolean;
  readonly layer?: PortalLayer;
  readonly preferredPlacement?: PopoverPlacement;
  readonly parentPortalId?: string;
  readonly restoreFocusEl?: HTMLElement | null;
  readonly subscribeCamera?: (cb: () => void) => Disposer;
  readonly onPreview?: (formatted: string, rgba: RgbaColor) => void;
  readonly onCommit: (formatted: string, rgba: RgbaColor) => void;
  readonly onCancel?: () => void;
}

const DEFAULT_RGBA: RgbaColor = Object.freeze({
  r: 0.25,
  g: 0.55,
  b: 0.95,
  a: 1,
});

const CHECKERBOARD =
  'repeating-conic-gradient(var(--tt-bg-sunken) 0% 25%, var(--tt-border-strong) 0% 50%) 50% / 8px 8px';

const COLOR_POPOVER_CSS = `
.tt-color-popover {
  width: 224px;
  box-sizing: border-box;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: 1px solid var(--tt-border-strong);
  border-radius: var(--tt-radius, 2px);
  background: var(--tt-bg-elevated);
  color: var(--tt-fg);
  box-shadow: none;
  font-family: var(--tt-font-sans, system-ui, sans-serif);
  font-size: 11px;
  line-height: 1;
}
.sv-field {
  position: relative;
  width: 208px;
  height: 120px;
  flex: none;
  box-sizing: border-box;
  box-shadow: none;
  outline: none;
  touch-action: none;
  cursor: crosshair;
}
.sv-canvas {
  display: block;
  width: 208px;
  height: 120px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
}
.sv-cursor {
  position: absolute;
  width: 8px;
  height: 8px;
  box-sizing: border-box;
  border: 1px solid oklch(1 0 0);
  outline: 1px solid oklch(0 0 0);
  border-radius: 1px;
  pointer-events: none;
  box-shadow: none;
}
.sv-field:focus-visible,
.hue-strip:focus-visible,
.alpha-strip:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: 1px;
}
.hue-strip,
.alpha-strip {
  position: relative;
  width: 208px;
  height: 12px;
  flex: none;
  box-sizing: border-box;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  touch-action: none;
  cursor: pointer;
}
.hue-strip {
  background: linear-gradient(
    to right,
    hsl(0 100% 50%),
    hsl(60 100% 50%),
    hsl(120 100% 50%),
    hsl(180 100% 50%),
    hsl(240 100% 50%),
    hsl(300 100% 50%),
    hsl(360 100% 50%)
  );
}
.alpha-strip {
  background: ${CHECKERBOARD};
}
.alpha-strip[hidden] {
  display: none;
}
.strip-thumb {
  position: absolute;
  top: -1px;
  width: 4px;
  height: 12px;
  box-sizing: border-box;
  border: 1px solid oklch(0 0 0);
  border-radius: 1px;
  background: oklch(1 0 0);
  pointer-events: none;
  box-shadow: none;
}
.controls-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 20px;
}
.compare {
  position: relative;
  display: flex;
  flex: none;
  width: 36px;
  height: 20px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  background: ${CHECKERBOARD};
  overflow: hidden;
  box-shadow: none;
}
.compare-half {
  display: block;
  width: 18px;
  height: 100%;
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 0;
  background-color: transparent;
  box-shadow: none;
  outline: none;
  appearance: none;
}
.compare-before {
  cursor: pointer;
}
.compare-before:hover {
  border-color: var(--tt-border-strong);
}
.compare-before:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.compare-draft {
  cursor: default;
  pointer-events: none;
}
.field-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 20px;
}
.field-input {
  flex: 1 1 0;
  width: 100%;
  min-width: 0;
  height: 20px;
  box-sizing: border-box;
  margin: 0;
  padding: 0 4px;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 10px;
  line-height: 18px;
  color: var(--tt-fg-bright);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
}
.field-input:hover {
  border-color: var(--tt-border-strong);
}
.field-input:focus,
.field-input:focus-visible {
  border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.gamut-warning {
  flex: none;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 9px;
  line-height: 1;
  color: var(--tt-hue-amber-fg);
  white-space: nowrap;
}
.gamut-warning[hidden] {
  display: none;
}
.swatch-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 16px;
}
.swatch-row[hidden] {
  display: none;
}
.swatch {
  flex: none;
  width: 16px;
  height: 16px;
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  border: 1px solid var(--tt-border);
  border-radius: 2px;
  box-shadow: none;
  outline: none;
  cursor: pointer;
  appearance: none;
}
.swatch:hover {
  border-color: var(--tt-border-strong);
}
.swatch:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.footer {
  display: flex;
  gap: 6px;
}
.action {
  flex: 1 1 0;
  height: 22px;
  box-sizing: border-box;
  margin: 0;
  padding: 0 8px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 400;
  line-height: 1;
  color: var(--tt-fg);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
  appearance: none;
}
.action:hover {
  background: var(--tt-bg-hover);
  border-color: var(--tt-border-strong);
  color: var(--tt-fg-bright);
}
.action-primary {
  background: var(--tt-hue-blue-fill);
  border-color: var(--tt-hue-blue-stroke);
  color: var(--tt-fg-bright);
}
.action-primary:hover {
  background: var(--tt-selection-fill);
  border-color: var(--tt-cursor-accent);
  color: var(--tt-fg-bright);
}
.action:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function normalizeHue(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const wrapped = value % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

function formatNumber(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '0';
  let text = value.toFixed(decimals);
  if (text.includes('.')) {
    text = text.replace(/0+$/, '').replace(/\.$/, '');
  }
  if (text === '-0' || text === '') return '0';
  return text;
}

function rgbaToCss(rgba: RgbaColor): string {
  const r = Math.round(clamp01(rgba.r) * 255);
  const g = Math.round(clamp01(rgba.g) * 255);
  const b = Math.round(clamp01(rgba.b) * 255);
  const a = clamp01(rgba.a);
  return `rgba(${r}, ${g}, ${b}, ${formatNumber(a, 4)})`;
}

function isColorFormat(value: unknown): value is ColorFormat {
  return value === 'hex' || value === 'rgb' || value === 'oklch';
}

function resolveDocument(opts: ColorPickerPopoverOptions): Document | null {
  if (opts.anchor.kind === 'dom') {
    const owner = opts.anchor.el.ownerDocument;
    if (owner !== null && owner !== undefined) return owner;
  } else if (opts.anchor.kind === 'world') {
    const owner = opts.anchor.host.ownerDocument;
    if (owner !== null && owner !== undefined) return owner;
  }
  const restoreOwner = opts.restoreFocusEl?.ownerDocument;
  if (restoreOwner !== null && restoreOwner !== undefined) return restoreOwner;
  const globalDoc = (globalThis as { document?: Document }).document;
  return globalDoc ?? null;
}

const injectedStyleByDocument = new WeakMap<Document, HTMLStyleElement>();

function injectColorPopoverStyles(doc: Document): void {
  let existing: HTMLStyleElement | null = null;
  try {
    if (typeof doc.querySelector === 'function') {
      existing = doc.querySelector(
        'style[data-tt-color-popover-styles]',
      ) as HTMLStyleElement | null;
    }
  } catch {
    existing = null;
  }
  if (existing === null) {
    const cached = injectedStyleByDocument.get(doc);
    if (cached !== undefined) {
      const parent = (cached as unknown as { parentNode?: Node | null })
        .parentNode;
      if (parent !== null || typeof doc.querySelector !== 'function') {
        existing = cached;
      }
    }
  }
  if (existing !== null) {
    injectedStyleByDocument.set(doc, existing);
    return;
  }
  const style = doc.createElement('style');
  style.setAttribute('data-tt-color-popover-styles', 'true');
  style.textContent = COLOR_POPOVER_CSS;
  const parent = doc.head ?? doc.documentElement;
  if (parent !== null && parent !== undefined) {
    parent.appendChild(style);
  }
  injectedStyleByDocument.set(doc, style);
}

function setInlineStyle(
  el: HTMLElement,
  property: string,
  value: string,
): void {
  const style = el.style as unknown as Record<string, unknown> | undefined;
  if (style === undefined || style === null) return;
  try {
    style[property] = value;
  } catch {
    // Ignore read-only style mocks.
  }
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  try {
    (el as unknown as { hidden: boolean }).hidden = hidden;
  } catch {
    // Ignore read-only mock properties.
  }
  setInlineStyle(el, 'display', hidden ? 'none' : '');
  if (hidden) {
    el.setAttribute('hidden', '');
  } else {
    el.removeAttribute('hidden');
  }
}

function ensureSegmentedElementDefined(): void {
  const registry = (
    globalThis as { customElements?: CustomElementRegistry }
  ).customElements;
  if (registry === undefined || registry === null) return;
  try {
    if (
      typeof registry.get === 'function' &&
      registry.get('tt-segmented') !== undefined
    ) {
      return;
    }
    if (typeof registry.define === 'function') {
      registry.define('tt-segmented', TtSegmentedElement);
    }
  } catch {
    // A mock or partially supported registry may reject custom definitions.
  }
}

function parseInputNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const normalized = trimmed.endsWith('%')
    ? trimmed.slice(0, -1).trim()
    : trimmed;
  if (normalized === '') return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

let colorPopoverSequence = 0;

export function openColorPickerPopover(
  portal: OverlayPortalManager,
  opts: ColorPickerPopoverOptions,
): PortalHandle {
  const parsed = parseCssColor(opts.value) ?? DEFAULT_RGBA;
  const beforeRgba: RgbaColor = Object.freeze({
    r: parsed.r,
    g: parsed.g,
    b: parsed.b,
    a: parsed.a,
  });
  let draftHsva: HsvaColor = srgbToHsv(beforeRgba);
  let draftOklcha: OklchaColor = srgbToOklch(beforeRgba);
  let activeFormat: ColorFormat =
    opts.format !== undefined && isColorFormat(opts.format)
      ? opts.format
      : detectColorFormat(opts.value);
  const showAlpha = opts.showAlpha !== false;

  ensureSegmentedElementDefined();
  const initialDocument = resolveDocument(opts);
  if (initialDocument !== null) injectColorPopoverStyles(initialDocument);

  let committed = false;
  let cancelNotified = false;
  let renderClose:
    | ((reason?: Parameters<PortalHandle['close']>[0]) => void)
    | null = null;
  let portalHandle: PortalHandle | null = null;

  const notifyCancel = (): void => {
    if (committed || cancelNotified) return;
    cancelNotified = true;
    opts.onCancel?.();
  };

  const requestClose = (
    reason?: Parameters<PortalHandle['close']>[0],
  ): void => {
    if (reason !== 'commit') notifyCancel();
    if (renderClose !== null) {
      renderClose(reason);
      return;
    }
    portalHandle?.close(reason);
  };

  const id =
    opts.id ?? `tt-color-popover-${(colorPopoverSequence += 1)}`;

  const commit = (): void => {
    if (committed) return;
    committed = true;
    const rgba = hsvToSrgb(draftHsva);
    const formatted = formatColor(rgba, activeFormat);
    opts.onCommit(formatted, rgba);
    requestClose('commit');
  };

  const cancel = (): void => {
    if (committed) return;
    notifyCancel();
    requestClose('escape');
  };

  const handle = portal.open({
    id,
    anchor: opts.anchor,
    layer: opts.layer ?? 'popover',
    preferredPlacement: opts.preferredPlacement ?? 'bottom-start',
    parentPortalId: opts.parentPortalId,
    restoreFocusEl: opts.restoreFocusEl ?? null,
    subscribeCamera: opts.subscribeCamera,
    outsideClick: 'passthrough',
    onKey: (event): boolean => {
      if (event.key === 'Enter') {
        commit();
        return true;
      }
      if (event.key === 'Escape' || event.key === 'Esc') {
        cancel();
        return true;
      }
      return false;
    },
    onClose: (reason): void => {
      if (reason !== 'commit') notifyCancel();
    },
    render: (panelEl, close): Disposer => {
      renderClose = close;
      const doc =
        panelEl.ownerDocument ?? resolveDocument(opts) ?? undefined;
      if (doc === null || doc === undefined) return () => {};
      injectColorPopoverStyles(doc);

      const disposers: Disposer[] = [];
      const listen = <E extends Event>(
        target: EventTarget | null | undefined,
        type: string,
        handler: (event: E) => void,
      ): void => {
        if (target === null || target === undefined) return;
        const add = (target as unknown as { addEventListener?: unknown })
          .addEventListener;
        if (typeof add !== 'function') return;
        const listener = handler as unknown as EventListener;
        try {
          (add as (this: EventTarget, t: string, l: EventListener) => void).call(
            target,
            type,
            listener,
          );
        } catch {
          return;
        }
        disposers.push(() => {
          const remove = (target as unknown as { removeEventListener?: unknown })
            .removeEventListener;
          if (typeof remove !== 'function') return;
          try {
            (
              remove as (
                this: EventTarget,
                t: string,
                l: EventListener,
              ) => void
            ).call(target, type, listener);
          } catch {
            // Ignore disposal failures on synthetic targets.
          }
        });
      };

      const prevent = (event: Event): void => {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') {
          event.stopPropagation();
        }
      };

      const container = doc.createElement('div');
      container.className = 'tt-color-popover';
      container.setAttribute('data-tt-color-popover', 'true');
      setInlineStyle(container, 'width', '224px');
      setInlineStyle(container, 'padding', '8px');
      setInlineStyle(container, 'border', '1px solid var(--tt-border-strong)');
      setInlineStyle(
        container,
        'borderRadius',
        'var(--tt-radius, 2px)',
      );
      setInlineStyle(container, 'background', 'var(--tt-bg-elevated)');
      setInlineStyle(container, 'color', 'var(--tt-fg)');
      setInlineStyle(container, 'boxShadow', 'none');
      setInlineStyle(container, 'display', 'flex');
      setInlineStyle(container, 'flexDirection', 'column');
      setInlineStyle(container, 'gap', '6px');

      // -----------------------------------------------------------------
      // Saturation / brightness 2D field
      // -----------------------------------------------------------------
      const svField = doc.createElement('div');
      svField.className = 'sv-field';
      svField.setAttribute('tabindex', '0');
      svField.setAttribute('role', 'slider');
      svField.setAttribute('aria-label', 'Saturation and brightness');
      svField.setAttribute('aria-valuemin', '0');
      svField.setAttribute('aria-valuemax', '100');
      setInlineStyle(svField, 'position', 'relative');
      setInlineStyle(svField, 'width', '208px');
      setInlineStyle(svField, 'height', '120px');
      setInlineStyle(svField, 'boxShadow', 'none');

      const svCanvas = doc.createElement('canvas');
      svCanvas.className = 'sv-canvas';
      svCanvas.setAttribute('width', '208');
      svCanvas.setAttribute('height', '120');
      (svCanvas as unknown as { width: number }).width = 208;
      (svCanvas as unknown as { height: number }).height = 120;
      setInlineStyle(svCanvas, 'width', '208px');
      setInlineStyle(svCanvas, 'height', '120px');
      setInlineStyle(svCanvas, 'border', '1px solid var(--tt-border)');
      setInlineStyle(svCanvas, 'boxShadow', 'none');
      svCanvas.setAttribute('aria-hidden', 'true');

      const svCursor = doc.createElement('div');
      svCursor.className = 'sv-cursor';
      setInlineStyle(svCursor, 'width', '8px');
      setInlineStyle(svCursor, 'height', '8px');
      setInlineStyle(svCursor, 'border', '1px solid oklch(1 0 0)');
      setInlineStyle(svCursor, 'outline', '1px solid oklch(0 0 0)');
      setInlineStyle(svCursor, 'borderRadius', '1px');
      setInlineStyle(svCursor, 'pointerEvents', 'none');
      setInlineStyle(svCursor, 'boxShadow', 'none');

      svField.appendChild(svCanvas);
      svField.appendChild(svCursor);
      container.appendChild(svField);

      // -----------------------------------------------------------------
      // Hue strip
      // -----------------------------------------------------------------
      const hueStrip = doc.createElement('div');
      hueStrip.className = 'hue-strip';
      hueStrip.setAttribute('tabindex', '0');
      hueStrip.setAttribute('role', 'slider');
      hueStrip.setAttribute('aria-label', 'Hue');
      hueStrip.setAttribute('aria-valuemin', '0');
      hueStrip.setAttribute('aria-valuemax', '360');
      setInlineStyle(hueStrip, 'position', 'relative');
      setInlineStyle(hueStrip, 'width', '208px');
      setInlineStyle(hueStrip, 'height', '12px');
      setInlineStyle(hueStrip, 'border', '1px solid var(--tt-border)');
      setInlineStyle(hueStrip, 'boxShadow', 'none');
      setInlineStyle(
        hueStrip,
        'background',
        'linear-gradient(to right, hsl(0 100% 50%), hsl(60 100% 50%), hsl(120 100% 50%), hsl(180 100% 50%), hsl(240 100% 50%), hsl(300 100% 50%), hsl(360 100% 50%))',
      );
      const hueThumb = doc.createElement('div');
      hueThumb.className = 'strip-thumb';
      hueThumb.setAttribute('aria-hidden', 'true');
      setInlineStyle(hueThumb, 'position', 'absolute');
      setInlineStyle(hueThumb, 'top', '-1px');
      setInlineStyle(hueThumb, 'width', '4px');
      setInlineStyle(hueThumb, 'height', '12px');
      setInlineStyle(hueThumb, 'boxShadow', 'none');
      hueStrip.appendChild(hueThumb);
      container.appendChild(hueStrip);

      // -----------------------------------------------------------------
      // Alpha strip
      // -----------------------------------------------------------------
      const alphaStrip = doc.createElement('div');
      alphaStrip.className = 'alpha-strip';
      alphaStrip.setAttribute('tabindex', '0');
      alphaStrip.setAttribute('role', 'slider');
      alphaStrip.setAttribute('aria-label', 'Alpha');
      alphaStrip.setAttribute('aria-valuemin', '0');
      alphaStrip.setAttribute('aria-valuemax', '100');
      setInlineStyle(alphaStrip, 'position', 'relative');
      setInlineStyle(alphaStrip, 'width', '208px');
      setInlineStyle(alphaStrip, 'height', '12px');
      setInlineStyle(alphaStrip, 'border', '1px solid var(--tt-border)');
      setInlineStyle(alphaStrip, 'background', CHECKERBOARD);
      setInlineStyle(alphaStrip, 'boxShadow', 'none');
      const alphaThumb = doc.createElement('div');
      alphaThumb.className = 'strip-thumb';
      alphaThumb.setAttribute('aria-hidden', 'true');
      setInlineStyle(alphaThumb, 'position', 'absolute');
      setInlineStyle(alphaThumb, 'top', '-1px');
      setInlineStyle(alphaThumb, 'width', '4px');
      setInlineStyle(alphaThumb, 'height', '12px');
      setInlineStyle(alphaThumb, 'boxShadow', 'none');
      alphaStrip.appendChild(alphaThumb);
      container.appendChild(alphaStrip);
      setHidden(alphaStrip, !showAlpha);

      // -----------------------------------------------------------------
      // Format switcher + before/draft comparison
      // -----------------------------------------------------------------
      const controlsRow = doc.createElement('div');
      controlsRow.className = 'controls-row';

      ensureSegmentedElementDefined();
      const segmented = doc.createElement('tt-segmented') as HTMLElement & {
        options?: readonly { readonly value: string; readonly label: string }[];
        value?: string;
      };
      try {
        segmented.options = [
          { value: 'hex', label: 'HEX' },
          { value: 'rgb', label: 'RGB' },
          { value: 'oklch', label: 'OKLCH' },
        ];
      } catch {
        // Ignore partial custom element implementations.
      }
      try {
        segmented.value = activeFormat;
      } catch {
        // Ignore partial custom element implementations.
      }
      segmented.setAttribute('aria-label', 'Color format');
      segmented.setAttribute('data-tt-color-format', 'true');

      const compare = doc.createElement('div');
      compare.className = 'compare';
      compare.setAttribute('data-tt-color-compare', 'true');
      compare.setAttribute('title', 'Before / Draft');
      setInlineStyle(compare, 'width', '36px');
      setInlineStyle(compare, 'height', '20px');
      setInlineStyle(compare, 'background', CHECKERBOARD);
      setInlineStyle(compare, 'boxShadow', 'none');

      const beforeHalf = doc.createElement('button');
      beforeHalf.className = 'compare-half compare-before';
      beforeHalf.setAttribute('type', 'button');
      beforeHalf.setAttribute('data-swatch', 'before');
      beforeHalf.setAttribute('aria-label', 'Before color — click to reset');
      beforeHalf.setAttribute('title', 'Before — click to reset');
      setInlineStyle(beforeHalf, 'width', '18px');
      setInlineStyle(beforeHalf, 'height', '100%');
      setInlineStyle(beforeHalf, 'boxShadow', 'none');
      const draftHalf = doc.createElement('div');
      draftHalf.className = 'compare-half compare-draft';
      draftHalf.setAttribute('data-swatch', 'draft');
      draftHalf.setAttribute('aria-label', 'Draft color');
      setInlineStyle(draftHalf, 'width', '18px');
      setInlineStyle(draftHalf, 'height', '100%');
      setInlineStyle(draftHalf, 'pointerEvents', 'none');
      compare.appendChild(beforeHalf);
      compare.appendChild(draftHalf);

      controlsRow.appendChild(segmented);
      controlsRow.appendChild(compare);
      container.appendChild(controlsRow);

      // -----------------------------------------------------------------
      // Inputs
      // -----------------------------------------------------------------
      const fieldsEl = doc.createElement('div');
      fieldsEl.className = 'field-row';
      fieldsEl.setAttribute('data-tt-color-fields', 'true');
      container.appendChild(fieldsEl);

      // -----------------------------------------------------------------
      // Swatch rows
      // -----------------------------------------------------------------
      const paletteRow = doc.createElement('div');
      paletteRow.className = 'swatch-row';
      paletteRow.setAttribute('data-swatch-row', 'palette');
      for (let index = 0; index < TYPETREE_PALETTE_SWATCHES.length; index += 1) {
        const swatchValue = TYPETREE_PALETTE_SWATCHES[index];
        if (swatchValue === undefined) continue;
        const button = doc.createElement('button');
        button.className = 'swatch';
        button.setAttribute('type', 'button');
        button.setAttribute('data-swatch', 'palette');
        button.setAttribute('aria-label', `Palette color ${index + 1}`);
        button.setAttribute('title', swatchValue);
        setInlineStyle(button, 'width', '16px');
        setInlineStyle(button, 'height', '16px');
        setInlineStyle(button, 'border', '1px solid var(--tt-border)');
        setInlineStyle(button, 'borderRadius', '2px');
        setInlineStyle(button, 'boxShadow', 'none');
        setInlineStyle(button, 'backgroundColor', swatchValue);
        listen<MouseEvent>(button, 'click', () => {
          const rgba = parseCssColor(swatchValue);
          if (rgba !== null) setDraftFromRgba(rgba);
        });
        paletteRow.appendChild(button);
      }
      container.appendChild(paletteRow);

      const documentRow = doc.createElement('div');
      documentRow.className = 'swatch-row';
      documentRow.setAttribute('data-swatch-row', 'document');
      const seenDocumentColors = new Set<string>();
      const documentSwatches: string[] = [];
      const rawDocumentColors = opts.documentColors ?? [];
      for (const raw of rawDocumentColors) {
        if (documentSwatches.length >= 8) break;
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (trimmed === '') continue;
        const key = trimmed.toLowerCase();
        if (seenDocumentColors.has(key)) continue;
        if (parseCssColor(trimmed) === null) continue;
        seenDocumentColors.add(key);
        documentSwatches.push(trimmed);
      }
      for (let index = 0; index < documentSwatches.length; index += 1) {
        const swatchValue = documentSwatches[index];
        if (swatchValue === undefined) continue;
        const button = doc.createElement('button');
        button.className = 'swatch';
        button.setAttribute('type', 'button');
        button.setAttribute('data-swatch', 'document');
        button.setAttribute('aria-label', `Document color ${index + 1}`);
        button.setAttribute('title', swatchValue);
        setInlineStyle(button, 'width', '16px');
        setInlineStyle(button, 'height', '16px');
        setInlineStyle(button, 'border', '1px solid var(--tt-border)');
        setInlineStyle(button, 'borderRadius', '2px');
        setInlineStyle(button, 'boxShadow', 'none');
        setInlineStyle(button, 'backgroundColor', swatchValue);
        listen<MouseEvent>(button, 'click', () => {
          const rgba = parseCssColor(swatchValue);
          if (rgba !== null) setDraftFromRgba(rgba);
        });
        documentRow.appendChild(button);
      }
      setHidden(documentRow, documentSwatches.length === 0);
      container.appendChild(documentRow);

      // -----------------------------------------------------------------
      // Footer
      // -----------------------------------------------------------------
      const footer = doc.createElement('div');
      footer.className = 'footer';
      const cancelButton = doc.createElement('button');
      cancelButton.className = 'action';
      cancelButton.setAttribute('type', 'button');
      cancelButton.setAttribute('title', 'Cancel (Esc)');
      cancelButton.setAttribute('aria-keyshortcuts', 'Escape');
      cancelButton.textContent = 'Cancel';
      setInlineStyle(cancelButton, 'height', '22px');
      setInlineStyle(cancelButton, 'boxShadow', 'none');
      const applyButton = doc.createElement('button');
      applyButton.className = 'action action-primary';
      applyButton.setAttribute('type', 'button');
      applyButton.setAttribute('title', 'Apply (Enter)');
      applyButton.setAttribute('aria-keyshortcuts', 'Enter');
      applyButton.textContent = 'Apply';
      setInlineStyle(applyButton, 'height', '22px');
      setInlineStyle(applyButton, 'background', 'var(--tt-hue-blue-fill)');
      setInlineStyle(applyButton, 'boxShadow', 'none');
      footer.appendChild(cancelButton);
      footer.appendChild(applyButton);
      container.appendChild(footer);

      listen<MouseEvent>(cancelButton, 'click', () => {
        cancel();
      });
      listen<MouseEvent>(applyButton, 'click', () => {
        commit();
      });
      listen<MouseEvent>(beforeHalf, 'click', () => {
        setDraftFromHsva(srgbToHsv(beforeRgba));
      });

      // -----------------------------------------------------------------
      // Format switcher wiring
      // -----------------------------------------------------------------
      const readSegmentedValue = (): string | null => {
        try {
          if (typeof segmented.value === 'string') return segmented.value;
        } catch {
          // Fall through to attribute lookup.
        }
        try {
          return segmented.getAttribute('value');
        } catch {
          return null;
        }
      };
      const onFormatEvent = (event: Event): void => {
        const detail = (
          event as CustomEvent<{ readonly value?: string } | undefined>
        ).detail;
        const requested = detail?.value ?? readSegmentedValue();
        if (isColorFormat(requested)) setActiveFormat(requested);
      };
      listen<CustomEvent>(segmented, 'tt-change', onFormatEvent);
      listen<Event>(segmented, 'change', onFormatEvent);

      // -----------------------------------------------------------------
      // Input references and builders
      // -----------------------------------------------------------------
      let hexInput: HTMLInputElement | null = null;
      let hexAlphaInput: HTMLInputElement | null = null;
      let rgbRInput: HTMLInputElement | null = null;
      let rgbGInput: HTMLInputElement | null = null;
      let rgbBInput: HTMLInputElement | null = null;
      let rgbAInput: HTMLInputElement | null = null;
      let oklchLInput: HTMLInputElement | null = null;
      let oklchCInput: HTMLInputElement | null = null;
      let oklchHInput: HTMLInputElement | null = null;
      let oklchAInput: HTMLInputElement | null = null;
      let gamutWarning: HTMLElement | null = null;

      const currentRgba = (): RgbaColor => hsvToSrgb(draftHsva);

      const clearChildren = (el: HTMLElement): void => {
        while (el.firstChild !== null && el.firstChild !== undefined) {
          el.removeChild(el.firstChild);
        }
      };

      const createInput = (
        channel: string,
        ariaLabel: string,
        initialValue: string,
        onValue: (input: HTMLInputElement, finalize: boolean) => void,
      ): HTMLInputElement => {
        const input = doc.createElement('input');
        input.className = 'field-input';
        input.setAttribute('type', 'text');
        input.setAttribute('data-tt-text-input', 'true');
        input.setAttribute('data-channel', channel);
        input.setAttribute('aria-label', ariaLabel);
        input.setAttribute('spellcheck', 'false');
        input.setAttribute('autocomplete', 'off');
        setInlineStyle(input, 'height', '20px');
        setInlineStyle(
          input,
          'fontFamily',
          'var(--tt-font-mono, monospace)',
        );
        setInlineStyle(input, 'boxShadow', 'none');
        input.value = initialValue;
        listen<Event>(input, 'input', () => onValue(input, false));
        listen<Event>(input, 'change', () => onValue(input, true));
        return input;
      };

      const setInputValue = (
        input: HTMLInputElement | null,
        value: string,
        skip: HTMLInputElement | null,
      ): void => {
        if (input === null || input === skip) return;
        input.value = value;
      };

      const syncInputs = (skip: HTMLInputElement | null = null): void => {
        const rgba = currentRgba();
        setInputValue(hexInput, formatColor(rgba, 'hex'), skip);
        setInputValue(
          hexAlphaInput,
          String(Math.round(clamp01(draftHsva.a) * 100)),
          skip,
        );
        setInputValue(
          rgbRInput,
          String(Math.round(clamp01(rgba.r) * 255)),
          skip,
        );
        setInputValue(
          rgbGInput,
          String(Math.round(clamp01(rgba.g) * 255)),
          skip,
        );
        setInputValue(
          rgbBInput,
          String(Math.round(clamp01(rgba.b) * 255)),
          skip,
        );
        setInputValue(
          rgbAInput,
          String(Math.round(clamp01(draftHsva.a) * 100)),
          skip,
        );
        setInputValue(
          oklchLInput,
          formatNumber(draftOklcha.l, 4),
          skip,
        );
        setInputValue(
          oklchCInput,
          formatNumber(draftOklcha.c, 4),
          skip,
        );
        setInputValue(
          oklchHInput,
          formatNumber(draftOklcha.h, 4),
          skip,
        );
        setInputValue(
          oklchAInput,
          formatNumber(draftOklcha.a, 4),
          skip,
        );
        if (gamutWarning !== null) {
          const result = oklchToSrgb(draftOklcha);
          setHidden(gamutWarning, result.inGamut);
        }
      };

      const rebuildFields = (): void => {
        clearChildren(fieldsEl);
        hexInput = null;
        hexAlphaInput = null;
        rgbRInput = null;
        rgbGInput = null;
        rgbBInput = null;
        rgbAInput = null;
        oklchLInput = null;
        oklchCInput = null;
        oklchHInput = null;
        oklchAInput = null;
        gamutWarning = null;

        const rgba = currentRgba();

        if (activeFormat === 'hex') {
          hexInput = createInput(
            'hex',
            'Hex color',
            formatColor(rgba, 'hex'),
            (input, finalize) => {
              const raw = input.value.trim();
              if (raw === '') {
                if (finalize) syncInputs();
                return;
              }
              let parsedValue = parseCssColor(raw);
              if (parsedValue === null && !raw.startsWith('#')) {
                parsedValue = parseCssColor(`#${raw}`);
              }
              if (parsedValue === null) {
                if (finalize) syncInputs();
                return;
              }
              setDraftFromRgba(parsedValue, finalize ? null : input);
            },
          );
          fieldsEl.appendChild(hexInput);
          if (showAlpha) {
            hexAlphaInput = createInput(
              'alpha',
              'Alpha',
              String(Math.round(clamp01(draftHsva.a) * 100)),
              (input, finalize) => {
                const parsedValue = parseInputNumber(input.value);
                if (parsedValue === null) {
                  if (finalize) syncInputs();
                  return;
                }
                const base = currentRgba();
                const nextAlpha = clampRange(parsedValue, 0, 100) / 100;
                setDraftFromRgba(
                  {
                    r: base.r,
                    g: base.g,
                    b: base.b,
                    a: nextAlpha,
                  },
                  finalize ? null : input,
                );
              },
            );
            fieldsEl.appendChild(hexAlphaInput);
          }
        } else if (activeFormat === 'rgb') {
          const makeRgbInput = (
            channel: 'r' | 'g' | 'b',
            ariaLabel: string,
          ): HTMLInputElement =>
            createInput(
              channel,
              ariaLabel,
              String(Math.round(clamp01(rgba[channel]) * 255)),
              (input, finalize) => {
                const parsedValue = parseInputNumber(input.value);
                if (parsedValue === null) {
                  if (finalize) syncInputs();
                  return;
                }
                const base = currentRgba();
                const scaled = clampRange(parsedValue, 0, 255) / 255;
                setDraftFromRgba(
                  {
                    r: channel === 'r' ? scaled : base.r,
                    g: channel === 'g' ? scaled : base.g,
                    b: channel === 'b' ? scaled : base.b,
                    a: base.a,
                  },
                  finalize ? null : input,
                );
              },
            );

          rgbRInput = makeRgbInput('r', 'Red');
          rgbGInput = makeRgbInput('g', 'Green');
          rgbBInput = makeRgbInput('b', 'Blue');
          fieldsEl.appendChild(rgbRInput);
          fieldsEl.appendChild(rgbGInput);
          fieldsEl.appendChild(rgbBInput);
          if (showAlpha) {
            rgbAInput = createInput(
              'alpha',
              'Alpha',
              String(Math.round(clamp01(draftHsva.a) * 100)),
              (input, finalize) => {
                const parsedValue = parseInputNumber(input.value);
                if (parsedValue === null) {
                  if (finalize) syncInputs();
                  return;
                }
                const base = currentRgba();
                const nextAlpha = clampRange(parsedValue, 0, 100) / 100;
                setDraftFromRgba(
                  {
                    r: base.r,
                    g: base.g,
                    b: base.b,
                    a: nextAlpha,
                  },
                  finalize ? null : input,
                );
              },
            );
            fieldsEl.appendChild(rgbAInput);
          }
        } else {
          const makeOklchInput = (
            channel: 'l' | 'c' | 'h' | 'a',
            ariaLabel: string,
            min: number,
            max: number,
            decimals: number,
          ): HTMLInputElement =>
            createInput(
              channel,
              ariaLabel,
              formatNumber(draftOklcha[channel], decimals),
              (input, finalize) => {
                const parsedValue = parseInputNumber(input.value);
                if (parsedValue === null) {
                  if (finalize) syncInputs();
                  return;
                }
                const clamped = clampRange(parsedValue, min, max);
                const next: OklchaColor = {
                  l: channel === 'l' ? clamped : draftOklcha.l,
                  c: channel === 'c' ? clamped : draftOklcha.c,
                  h: channel === 'h' ? clamped : draftOklcha.h,
                  a: channel === 'a' ? clamped : draftOklcha.a,
                };
                setDraftFromOklch(next, finalize ? null : input);
              },
            );

          oklchLInput = makeOklchInput('l', 'Lightness', 0, 1, 4);
          oklchCInput = makeOklchInput('c', 'Chroma', 0, 0.4, 4);
          oklchHInput = makeOklchInput('h', 'Hue angle', 0, 360, 4);
          fieldsEl.appendChild(oklchLInput);
          fieldsEl.appendChild(oklchCInput);
          fieldsEl.appendChild(oklchHInput);
          if (showAlpha) {
            oklchAInput = makeOklchInput('a', 'Alpha', 0, 1, 4);
            fieldsEl.appendChild(oklchAInput);
          }
          const warning = doc.createElement('span');
          warning.className = 'gamut-warning';
          warning.setAttribute('data-gamut-warning', 'true');
          warning.textContent = 'clipped';
          gamutWarning = warning;
          fieldsEl.appendChild(warning);
        }
      };

      // -----------------------------------------------------------------
      // State updates
      // -----------------------------------------------------------------
      const drawSvCanvas = (): void => {
        let context: CanvasRenderingContext2D | null = null;
        try {
          if (typeof svCanvas.getContext === 'function') {
            context = svCanvas.getContext('2d');
          }
        } catch {
          context = null;
        }
        if (context === null || context === undefined) return;
        const hueRgb = hsvToSrgb({
          h: draftHsva.h,
          s: 1,
          v: 1,
          a: 1,
        });
        const hueCss = `rgb(${Math.round(clamp01(hueRgb.r) * 255)}, ${Math.round(
          clamp01(hueRgb.g) * 255,
        )}, ${Math.round(clamp01(hueRgb.b) * 255)})`;
        try {
          let horizontal: string | CanvasGradient = hueCss;
          if (typeof context.createLinearGradient === 'function') {
            const gradient = context.createLinearGradient(0, 0, 208, 0);
            if (gradient !== null && gradient !== undefined) {
              if (typeof gradient.addColorStop === 'function') {
                gradient.addColorStop(0, 'rgb(255, 255, 255)');
                gradient.addColorStop(1, hueCss);
              }
              horizontal = gradient;
            }
          }
          if (typeof context.fillRect === 'function') {
            context.fillStyle = horizontal;
            context.fillRect(0, 0, 208, 120);
            let vertical: string | CanvasGradient = 'rgb(0, 0, 0)';
            if (typeof context.createLinearGradient === 'function') {
              const gradient = context.createLinearGradient(0, 0, 0, 120);
              if (gradient !== null && gradient !== undefined) {
                if (typeof gradient.addColorStop === 'function') {
                  gradient.addColorStop(0, 'rgba(0, 0, 0, 0)');
                  gradient.addColorStop(1, 'rgb(0, 0, 0)');
                }
                vertical = gradient;
              }
            }
            context.fillStyle = vertical;
            context.fillRect(0, 0, 208, 120);
          }
        } catch {
          // Synthetic canvas implementations may only provide a stub context.
        }
      };

      const updateSvCursor = (): void => {
        const left = clamp01(draftHsva.s) * 208 - 4;
        const top = (1 - clamp01(draftHsva.v)) * 120 - 4;
        setInlineStyle(svCursor, 'left', `${left.toFixed(2)}px`);
        setInlineStyle(svCursor, 'top', `${top.toFixed(2)}px`);
        const saturation = Math.round(clamp01(draftHsva.s) * 100);
        const brightness = Math.round(clamp01(draftHsva.v) * 100);
        svField.setAttribute('aria-valuenow', String(saturation));
        svField.setAttribute(
          'aria-valuetext',
          `Saturation ${saturation}%, Brightness ${brightness}%`,
        );
      };

      const updateHueThumb = (): void => {
        const hue = normalizeHue(draftHsva.h);
        const left = (hue / 360) * 208 - 2;
        setInlineStyle(hueThumb, 'left', `${left.toFixed(2)}px`);
        hueStrip.setAttribute('aria-valuenow', String(Math.round(hue)));
        hueStrip.setAttribute('aria-valuetext', `${Math.round(hue)}deg`);
      };

      const updateAlpha = (): void => {
        const alpha = clamp01(draftHsva.a);
        const left = alpha * 208 - 2;
        setInlineStyle(alphaThumb, 'left', `${left.toFixed(2)}px`);
        alphaStrip.setAttribute('aria-valuenow', String(Math.round(alpha * 100)));
        alphaStrip.setAttribute('aria-valuetext', `${Math.round(alpha * 100)}%`);
        const rgbOnly = hsvToSrgb({ ...draftHsva, a: 1 });
        const r = Math.round(clamp01(rgbOnly.r) * 255);
        const g = Math.round(clamp01(rgbOnly.g) * 255);
        const b = Math.round(clamp01(rgbOnly.b) * 255);
        setInlineStyle(
          alphaStrip,
          'background',
          `linear-gradient(to right, rgba(${r}, ${g}, ${b}, 0) 0%, rgba(${r}, ${g}, ${b}, 1) 100%), ${CHECKERBOARD}`,
        );
      };

      const updateCompare = (): void => {
        const rgba = currentRgba();
        setInlineStyle(beforeHalf, 'backgroundColor', rgbaToCss(beforeRgba));
        setInlineStyle(draftHalf, 'backgroundColor', rgbaToCss(rgba));
      };

      const syncDraft = (skipInput: HTMLInputElement | null = null): void => {
        drawSvCanvas();
        updateSvCursor();
        updateHueThumb();
        updateAlpha();
        updateCompare();
        syncInputs(skipInput);
      };

      const emitPreview = (): void => {
        if (committed || cancelNotified) return;
        const rgba = currentRgba();
        opts.onPreview?.(formatColor(rgba, activeFormat), rgba);
      };

      const setDraftFromRgba = (
        rgba: RgbaColor,
        skipInput: HTMLInputElement | null = null,
      ): void => {
        draftHsva = srgbToHsv(rgba);
        draftOklcha = srgbToOklch(rgba);
        syncDraft(skipInput);
        emitPreview();
      };

      const setDraftFromHsva = (next: HsvaColor): void => {
        draftHsva = {
          h: next.h,
          s: clamp01(next.s),
          v: clamp01(next.v),
          a: clamp01(next.a),
        };
        const rgba = hsvToSrgb(draftHsva);
        draftOklcha = srgbToOklch(rgba);
        syncDraft();
        emitPreview();
      };

      const setDraftFromOklch = (
        next: OklchaColor,
        skipInput: HTMLInputElement | null = null,
      ): void => {
        draftOklcha = {
          l: clamp01(next.l),
          c: Math.max(0, Number.isFinite(next.c) ? next.c : 0),
          h: Number.isFinite(next.h) ? clampRange(next.h, 0, 360) : 0,
          a: clamp01(next.a),
        };
        const srgb = oklchToSrgb(draftOklcha);
        draftHsva = srgbToHsv({
          r: srgb.r,
          g: srgb.g,
          b: srgb.b,
          a: draftOklcha.a,
        });
        syncDraft(skipInput);
        emitPreview();
      };

      const setActiveFormat = (next: ColorFormat): void => {
        if (next === activeFormat) {
          try {
            segmented.value = activeFormat;
          } catch {
            // Ignore.
          }
          return;
        }
        activeFormat = next;
        try {
          segmented.value = activeFormat;
        } catch {
          // Ignore.
        }
        rebuildFields();
        syncDraft();
        emitPreview();
      };

      // -----------------------------------------------------------------
      // Pointer / keyboard interaction
      // -----------------------------------------------------------------
      const pointerRect = (
        el: HTMLElement,
        fallbackWidth: number,
        fallbackHeight: number,
      ): { readonly left: number; readonly top: number; readonly width: number; readonly height: number } => {
        let rect: DOMRect | null = null;
        try {
          if (typeof el.getBoundingClientRect === 'function') {
            rect = el.getBoundingClientRect();
          }
        } catch {
          rect = null;
        }
        return {
          left: rect?.left ?? 0,
          top: rect?.top ?? 0,
          width:
            rect !== null && rect.width > 0 ? rect.width : fallbackWidth,
          height:
            rect !== null && rect.height > 0 ? rect.height : fallbackHeight,
        };
      };

      const pointerPosition = (
        event: PointerEvent | MouseEvent,
      ): { readonly x: number; readonly y: number } => {
        const clientX = Number((event as { clientX?: number }).clientX ?? 0);
        const clientY = Number((event as { clientY?: number }).clientY ?? 0);
        return {
          x: Number.isFinite(clientX) ? clientX : 0,
          y: Number.isFinite(clientY) ? clientY : 0,
        };
      };

      const capturePointer = (
        el: HTMLElement,
        pointerId: number | undefined,
      ): void => {
        if (pointerId === undefined || !Number.isFinite(pointerId)) return;
        const setCapture = (
          el as unknown as {
            setPointerCapture?: (id: number) => void;
          }
        ).setPointerCapture;
        if (typeof setCapture === 'function') {
          try {
            setCapture.call(el, pointerId);
          } catch {
            // Synthetic pointer capture may reject.
          }
        }
      };

      const releasePointer = (
        el: HTMLElement,
        pointerId: number | undefined,
      ): void => {
        if (pointerId === undefined || !Number.isFinite(pointerId)) return;
        const releaseCapture = (
          el as unknown as {
            releasePointerCapture?: (id: number) => void;
          }
        ).releasePointerCapture;
        if (typeof releaseCapture === 'function') {
          try {
            releaseCapture.call(el, pointerId);
          } catch {
            // Synthetic pointer capture may reject.
          }
        }
      };

      let draggingSv = false;
      let draggingHue = false;
      let draggingAlpha = false;
      let activeSvPointerId: number | undefined;
      let activeHuePointerId: number | undefined;
      let activeAlphaPointerId: number | undefined;
      const handledPointerEvents = new WeakSet<object>();

      const oncePointerEvent = (event: Event, action: () => void): void => {
        if (
          event !== null &&
          typeof event === 'object' &&
          handledPointerEvents.has(event)
        ) {
          return;
        }
        if (event !== null && typeof event === 'object') {
          handledPointerEvents.add(event);
        }
        action();
      };

      const updateSvFromPointer = (event: PointerEvent | MouseEvent): void => {
        const rect = pointerRect(svField, 208, 120);
        const position = pointerPosition(event);
        const s = clamp01((position.x - rect.left) / rect.width);
        const v = clamp01(1 - (position.y - rect.top) / rect.height);
        setDraftFromHsva({ ...draftHsva, s, v });
      };

      const updateHueFromPointer = (event: PointerEvent | MouseEvent): void => {
        const rect = pointerRect(hueStrip, 208, 12);
        const position = pointerPosition(event);
        const x = clamp01((position.x - rect.left) / rect.width);
        const hue = x >= 1 ? 359.9999 : x * 360;
        setDraftFromHsva({ ...draftHsva, h: hue });
      };

      const updateAlphaFromPointer = (event: PointerEvent | MouseEvent): void => {
        const rect = pointerRect(alphaStrip, 208, 12);
        const position = pointerPosition(event);
        const alpha = clamp01((position.x - rect.left) / rect.width);
        setDraftFromHsva({ ...draftHsva, a: alpha });
      };

      const onSvPointerDown = (event: PointerEvent): void => {
        prevent(event);
        draggingSv = true;
        activeSvPointerId = (event as { pointerId?: number }).pointerId;
        capturePointer(svField, activeSvPointerId);
        updateSvFromPointer(event);
      };
      const onHuePointerDown = (event: PointerEvent): void => {
        prevent(event);
        draggingHue = true;
        activeHuePointerId = (event as { pointerId?: number }).pointerId;
        capturePointer(hueStrip, activeHuePointerId);
        updateHueFromPointer(event);
      };
      const onAlphaPointerDown = (event: PointerEvent): void => {
        if (!showAlpha) return;
        prevent(event);
        draggingAlpha = true;
        activeAlphaPointerId = (event as { pointerId?: number }).pointerId;
        capturePointer(alphaStrip, activeAlphaPointerId);
        updateAlphaFromPointer(event);
      };

      const onPointerMove = (event: PointerEvent): void => {
        if (!draggingSv && !draggingHue && !draggingAlpha) return;
        oncePointerEvent(event, () => {
          if (draggingSv) updateSvFromPointer(event);
          if (draggingHue) updateHueFromPointer(event);
          if (draggingAlpha) updateAlphaFromPointer(event);
        });
      };

      const onPointerUp = (event: PointerEvent): void => {
        if (!draggingSv && !draggingHue && !draggingAlpha) return;
        oncePointerEvent(event, () => {
          if (draggingSv) {
            draggingSv = false;
            releasePointer(svField, activeSvPointerId);
            activeSvPointerId = undefined;
          }
          if (draggingHue) {
            draggingHue = false;
            releasePointer(hueStrip, activeHuePointerId);
            activeHuePointerId = undefined;
          }
          if (draggingAlpha) {
            draggingAlpha = false;
            releasePointer(alphaStrip, activeAlphaPointerId);
            activeAlphaPointerId = undefined;
          }
        });
      };

      const svKeyDown = (event: KeyboardEvent): void => {
        const step = event.shiftKey === true ? 0.1 : 0.01;
        let next: HsvaColor | null = null;
        if (event.key === 'ArrowLeft') {
          next = { ...draftHsva, s: clamp01(draftHsva.s - step) };
        } else if (event.key === 'ArrowRight') {
          next = { ...draftHsva, s: clamp01(draftHsva.s + step) };
        } else if (event.key === 'ArrowUp') {
          next = { ...draftHsva, v: clamp01(draftHsva.v + step) };
        } else if (event.key === 'ArrowDown') {
          next = { ...draftHsva, v: clamp01(draftHsva.v - step) };
        }
        if (next === null) return;
        prevent(event);
        setDraftFromHsva(next);
      };

      const hueKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const step = event.shiftKey === true ? 10 : 1;
        const direction = event.key === 'ArrowRight' ? 1 : -1;
        prevent(event);
        setDraftFromHsva({
          ...draftHsva,
          h: normalizeHue(draftHsva.h + direction * step),
        });
      };

      const alphaKeyDown = (event: KeyboardEvent): void => {
        if (!showAlpha) return;
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const step = event.shiftKey === true ? 0.1 : 0.01;
        const direction = event.key === 'ArrowRight' ? 1 : -1;
        prevent(event);
        setDraftFromHsva({
          ...draftHsva,
          a: clamp01(draftHsva.a + direction * step),
        });
      };

      listen<PointerEvent>(svField, 'pointerdown', onSvPointerDown);
      listen<PointerEvent>(svField, 'pointermove', onPointerMove);
      listen<PointerEvent>(svField, 'pointerup', onPointerUp);
      listen<PointerEvent>(svField, 'pointercancel', onPointerUp);
      listen<KeyboardEvent>(svField, 'keydown', svKeyDown);

      listen<PointerEvent>(hueStrip, 'pointerdown', onHuePointerDown);
      listen<PointerEvent>(hueStrip, 'pointermove', onPointerMove);
      listen<PointerEvent>(hueStrip, 'pointerup', onPointerUp);
      listen<PointerEvent>(hueStrip, 'pointercancel', onPointerUp);
      listen<KeyboardEvent>(hueStrip, 'keydown', hueKeyDown);

      listen<PointerEvent>(alphaStrip, 'pointerdown', onAlphaPointerDown);
      listen<PointerEvent>(alphaStrip, 'pointermove', onPointerMove);
      listen<PointerEvent>(alphaStrip, 'pointerup', onPointerUp);
      listen<PointerEvent>(alphaStrip, 'pointercancel', onPointerUp);
      listen<KeyboardEvent>(alphaStrip, 'keydown', alphaKeyDown);

      if (doc !== null && doc !== undefined) {
        listen<PointerEvent>(doc, 'pointermove', onPointerMove);
        listen<PointerEvent>(doc, 'pointerup', onPointerUp);
        listen<PointerEvent>(doc, 'pointercancel', onPointerUp);
      }

      // -----------------------------------------------------------------
      // Initial paint
      // -----------------------------------------------------------------
      rebuildFields();
      syncDraft();

      panelEl.appendChild(container);

      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        while (disposers.length > 0) {
          const dispose = disposers.pop();
          if (dispose !== undefined) {
            try {
              dispose();
            } catch {
              // Ignore disposal failures.
            }
          }
        }
      };
    },
  });

  portalHandle = handle;
  return handle;
}
