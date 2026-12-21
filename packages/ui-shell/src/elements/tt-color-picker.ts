import { FocusStack } from '@typetree/core';
import type {
  OverlayPortalManager,
  PortalAnchor,
  PortalHandle,
} from '../contracts.js';
import { createOverlayPortalManager } from '../portal/overlay-portal.js';
import {
  formatColor,
  parseCssColor,
  type ColorFormat,
  type RgbaColor,
} from '../pickers/color-math.js';
import { openColorPickerPopover } from '../pickers/color-popover.js';

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const CHECKERBOARD =
  'repeating-conic-gradient(var(--tt-bg-sunken) 0% 25%, var(--tt-border-strong) 0% 50%) 50% / 8px 8px';

const DEFAULT_RGBA: RgbaColor = Object.freeze({
  r: 0.25,
  g: 0.55,
  b: 0.95,
  a: 1,
});

const COLOR_PICKER_CSS = `
:host {
  display: inline-flex;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
button.trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  height: 22px;
  padding: 0 6px;
  margin: 0;
  font-family: inherit;
  font-size: 11px;
  font-weight: 400;
  line-height: 1;
  color: var(--tt-fg);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border-strong);
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
  appearance: none;
  white-space: nowrap;
}
button.trigger:hover:not(:disabled) {
  background: var(--tt-bg-hover);
  border-color: var(--tt-border-strong);
  color: var(--tt-fg-bright);
}
button.trigger:active:not(:disabled) {
  background: var(--tt-bg-active);
  color: var(--tt-fg-bright);
}
button.trigger:disabled,
:host([disabled]) button.trigger {
  color: var(--tt-fg-disabled);
  cursor: default;
}
button.trigger:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.swatch {
  display: block;
  flex: none;
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border-strong);
  border-radius: 0px;
  background: ${CHECKERBOARD};
  box-shadow: none;
}
.value {
  display: block;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 11px;
  line-height: 1;
  color: inherit;
  white-space: nowrap;
}
`;

let colorPickerSheet: CSSStyleSheet | null = null;

function attachColorPickerStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (colorPickerSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(COLOR_PICKER_CSS);
        colorPickerSheet = created;
      }
      root.adoptedStyleSheets = [colorPickerSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = COLOR_PICKER_CSS;
  root.appendChild(style);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function formatAlpha(value: number): string {
  const clamped = clamp01(value);
  let text = clamped.toFixed(4);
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
  return `rgba(${r}, ${g}, ${b}, ${formatAlpha(rgba.a)})`;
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

export interface TtColorPickerChangeDetail {
  readonly value: string;
  readonly rgba: RgbaColor;
}

let colorPickerSequence = 0;

export class TtColorPickerElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'value',
    'format',
    'disabled',
    'show-alpha',
    'aria-label',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _button: HTMLButtonElement;
  private readonly _swatch: HTMLSpanElement;
  private readonly _valueLabel: HTMLSpanElement;
  private _portal: OverlayPortalManager | null = null;
  private _ownsPortal = false;
  private _handle: PortalHandle | null = null;
  private _open = false;
  private _documentColors: readonly string[] = [];

  private readonly _onTriggerClick = (): void => {
    if (this.disabled) return;
    if (this._open) {
      this.close();
    } else {
      this.open();
    }
  };

  private readonly _onTriggerKeyDown = (event: KeyboardEvent): void => {
    if (this.disabled) return;
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (this._open) {
        this.close();
      } else {
        this.open();
      }
    }
  };

  constructor() {
    super();
    const doc = this.ownerDocument ?? document;
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachColorPickerStyles(this._root);

    const button = doc.createElement('button');
    button.setAttribute('part', 'trigger');
    button.setAttribute('type', 'button');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.className = 'trigger';
    setInlineStyle(button, 'height', '22px');
    setInlineStyle(button, 'boxShadow', 'none');
    button.addEventListener('click', this._onTriggerClick);
    button.addEventListener('keydown', this._onTriggerKeyDown);

    const swatch = doc.createElement('span');
    swatch.setAttribute('part', 'swatch');
    swatch.setAttribute('aria-hidden', 'true');
    swatch.className = 'swatch';
    setInlineStyle(swatch, 'width', '12px');
    setInlineStyle(swatch, 'height', '12px');
    setInlineStyle(swatch, 'boxShadow', 'none');

    const valueLabel = doc.createElement('span');
    valueLabel.setAttribute('part', 'value');
    valueLabel.className = 'value';
    setInlineStyle(valueLabel, 'fontFamily', 'var(--tt-font-mono, monospace)');

    button.appendChild(swatch);
    button.appendChild(valueLabel);
    this._root.appendChild(button);

    this._button = button;
    this._swatch = swatch;
    this._valueLabel = valueLabel;
    this._syncTrigger();
  }

  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  set value(value: string) {
    if (typeof value === 'string' && value.length === 0) {
      if (this.hasAttribute('value')) this.removeAttribute('value');
    } else {
      this.setAttribute('value', value);
    }
    this._syncTrigger();
  }

  get format(): ColorFormat | undefined {
    const raw = this.getAttribute('format');
    if (raw === 'hex' || raw === 'rgb' || raw === 'oklch') return raw;
    return undefined;
  }

  set format(value: ColorFormat | undefined) {
    if (value === undefined) {
      this.removeAttribute('format');
    } else {
      this.setAttribute('format', value);
    }
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }

  set disabled(value: boolean) {
    if (value) {
      this.setAttribute('disabled', '');
    } else {
      this.removeAttribute('disabled');
    }
  }

  get showAlpha(): boolean {
    const raw = this.getAttribute('show-alpha');
    if (raw === null) return true;
    return raw.trim().toLowerCase() !== 'false';
  }

  set showAlpha(value: boolean) {
    this.setAttribute('show-alpha', value ? 'true' : 'false');
  }

  get documentColors(): readonly string[] {
    return this._documentColors;
  }

  set documentColors(value: readonly string[]) {
    this._documentColors = Array.isArray(value) ? [...value] : [];
  }

  get portal(): OverlayPortalManager | null {
    return this._portal;
  }

  set portal(value: OverlayPortalManager | null) {
    if (this._ownsPortal && this._portal !== value) {
      const owned = this._portal;
      this._portal = null;
      this._ownsPortal = false;
      if (owned !== null) {
        try {
          owned.dispose();
        } catch {
          // Ignore disposal failures on previously owned portals.
        }
      }
    }
    this._portal = value;
    this._ownsPortal = false;
  }

  get isOpen(): boolean {
    return this._open;
  }

  attributeChangedCallback(): void {
    this._syncTrigger();
  }

  connectedCallback(): void {
    this._syncTrigger();
  }

  disconnectedCallback(): void {
    const handle = this._handle;
    this._handle = null;
    this._open = false;
    if (handle !== null && handle !== undefined) {
      try {
        handle.close('unmount');
      } catch {
        // Ignore close failures on detached portals.
      }
    }
    if (this._ownsPortal && this._portal !== null) {
      const owned = this._portal;
      this._portal = null;
      this._ownsPortal = false;
      try {
        owned.dispose();
      } catch {
        // Ignore disposal failures on detached portals.
      }
    }
    this._syncTrigger();
  }

  open(): void {
    if (this.disabled || this._open) return;
    this._handle = null;
    const portal = this._ensurePortal();
    const trigger = this._button;
    const anchor: PortalAnchor = { kind: 'dom', el: trigger };
    const handle = openColorPickerPopover(portal, {
      id: `tt-color-picker-${(colorPickerSequence += 1)}`,
      anchor,
      value: this.value,
      format: this.format,
      documentColors: this._documentColors,
      showAlpha: this.showAlpha,
      layer: 'popover',
      preferredPlacement: 'bottom-start',
      restoreFocusEl: trigger,
      onCommit: (formatted, rgba) => {
        this._handle = null;
        this._open = false;
        this.value = formatted;
        this._syncTrigger();
        this.dispatchEvent(
          new Event('change', { bubbles: true, composed: true }),
        );
        this.dispatchEvent(
          new CustomEvent<TtColorPickerChangeDetail>('tt-change', {
            bubbles: true,
            composed: true,
            detail: { value: formatted, rgba },
          }),
        );
      },
      onCancel: () => {
        this._handle = null;
        this._open = false;
        this._syncTrigger();
      },
    });
    this._handle = handle;
    this._open = true;
    this._syncTrigger();
  }

  close(): void {
    const handle = this._handle;
    this._handle = null;
    this._open = false;
    if (handle !== null && handle !== undefined) {
      try {
        handle.close('programmatic');
      } catch {
        // Ignore close failures on synthetic handles.
      }
    }
    this._syncTrigger();
  }

  private _ensurePortal(): OverlayPortalManager {
    if (this._portal !== null) return this._portal;
    const doc = this.ownerDocument ?? undefined;
    const portal = createOverlayPortalManager(new FocusStack(), doc);
    this._portal = portal;
    this._ownsPortal = true;
    return portal;
  }

  private _syncTrigger(): void {
    const button = this._button;
    if (button === undefined || button === null) return;

    const disabled = this.disabled;
    button.disabled = disabled;
    if (disabled) {
      button.setAttribute('aria-disabled', 'true');
    } else {
      button.removeAttribute('aria-disabled');
    }
    button.setAttribute('aria-expanded', this._open ? 'true' : 'false');

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      button.setAttribute('aria-label', ariaLabel);
    } else {
      button.removeAttribute('aria-label');
    }

    const raw = this.value;
    const rgba = parseCssColor(raw) ?? DEFAULT_RGBA;
    const colorCss = rgbaToCss(rgba);
    if (this._swatch !== undefined && this._swatch !== null) {
      setInlineStyle(
        this._swatch,
        'background',
        `linear-gradient(${colorCss}, ${colorCss}), ${CHECKERBOARD}`,
      );
    }
    if (this._valueLabel !== undefined && this._valueLabel !== null) {
      this._valueLabel.textContent = raw;
    }
    const title =
      raw.length > 0 ? raw : formatColor(rgba, 'hex');
    button.setAttribute('title', title);
  }
}
