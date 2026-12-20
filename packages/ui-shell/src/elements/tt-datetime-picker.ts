import { FocusStack } from '@typetree/core';
import type {
  OverlayPortalManager,
  PortalAnchor,
  PortalHandle,
} from '../contracts.js';
import { createOverlayPortalManager } from '../portal/overlay-portal.js';
import {
  openDateTimePickerPopover,
  type DateTimeMode,
  type ParsedIsoDateTime,
} from '../pickers/datetime-popover.js';
import { renderIconSvg } from '../tokens/icons.js';

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const DATETIME_PICKER_CSS = `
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
  gap: 5px;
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
  border-radius: var(--tt-radius, 2px);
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
.icon,
.chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--tt-fg-muted);
  box-shadow: none;
}
.icon svg,
.chevron svg {
  display: block;
  width: 12px;
  height: 12px;
}
.chevron {
  width: 10px;
  height: 10px;
}
.chevron svg {
  width: 10px;
  height: 10px;
}
.value {
  display: block;
  min-width: 0;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 11px;
  line-height: 1;
  color: inherit;
  white-space: nowrap;
}
.value.placeholder {
  color: var(--tt-fg-muted);
}
`;

let dateTimePickerSheet: CSSStyleSheet | null = null;

function attachDateTimePickerStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (dateTimePickerSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(DATETIME_PICKER_CSS);
        dateTimePickerSheet = created;
      }
      root.adoptedStyleSheets = [dateTimePickerSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = DATETIME_PICKER_CSS;
  root.appendChild(style);
}

function renderIconInto(el: HTMLElement, name: string, size: number): void {
  el.setAttribute('data-icon', name);
  el.setAttribute('aria-hidden', 'true');
  try {
    (el as unknown as { innerHTML: string }).innerHTML = renderIconSvg(
      name,
      size,
    );
  } catch {
    el.textContent = '';
  }
}

function parseMode(raw: string | null): DateTimeMode | null {
  if (raw === 'datetime' || raw === 'date' || raw === 'time') return raw;
  return null;
}

export interface TtDateTimePickerChangeDetail {
  readonly value: string;
  readonly parsed: ParsedIsoDateTime;
}

let dateTimePickerSequence = 0;

export class TtDateTimePickerElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'value',
    'mode',
    'placeholder',
    'disabled',
    'aria-label',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _button: HTMLButtonElement;
  private readonly _icon: HTMLSpanElement;
  private readonly _valueLabel: HTMLSpanElement;
  private _portal: OverlayPortalManager | null = null;
  private _fallbackPortal: OverlayPortalManager | null = null;
  private _handle: PortalHandle | null = null;
  private _open = false;
  private _renderedIcon = '';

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
    attachDateTimePickerStyles(this._root);

    const button = doc.createElement('button');
    button.setAttribute('part', 'trigger');
    button.setAttribute('type', 'button');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.className = 'trigger';
    button.addEventListener('click', this._onTriggerClick);
    button.addEventListener('keydown', this._onTriggerKeyDown);

    const icon = doc.createElement('span');
    icon.setAttribute('part', 'icon');
    icon.className = 'icon';

    const valueLabel = doc.createElement('span');
    valueLabel.setAttribute('part', 'value');
    valueLabel.className = 'value';

    const chevron = doc.createElement('span');
    chevron.setAttribute('part', 'chevron');
    chevron.className = 'chevron';
    renderIconInto(chevron, 'chevron-down', 10);

    button.appendChild(icon);
    button.appendChild(valueLabel);
    button.appendChild(chevron);
    this._root.appendChild(button);

    this._button = button;
    this._icon = icon;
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

  get mode(): DateTimeMode {
    return parseMode(this.getAttribute('mode')) ?? 'datetime';
  }

  set mode(value: DateTimeMode) {
    const mode = parseMode(value) ?? 'datetime';
    if (mode === 'datetime') {
      if (this.hasAttribute('mode')) this.removeAttribute('mode');
    } else {
      this.setAttribute('mode', mode);
    }
    this._syncTrigger();
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? '';
  }

  set placeholder(value: string) {
    if (typeof value === 'string' && value.length > 0) {
      this.setAttribute('placeholder', value);
    } else if (this.hasAttribute('placeholder')) {
      this.removeAttribute('placeholder');
    }
    this._syncTrigger();
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }

  set disabled(value: boolean) {
    if (value) {
      this.setAttribute('disabled', '');
    } else if (this.hasAttribute('disabled')) {
      this.removeAttribute('disabled');
    }
    this._syncTrigger();
  }

  get portal(): OverlayPortalManager | null {
    return this._portal;
  }

  set portal(value: OverlayPortalManager | null) {
    this._portal = value;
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
    if (handle !== null) {
      try {
        handle.close('unmount');
      } catch {
        // Ignore close failures on detached portals.
      }
    }
    if (this._fallbackPortal !== null) {
      const fallback = this._fallbackPortal;
      this._fallbackPortal = null;
      try {
        fallback.dispose();
      } catch {
        // Ignore disposal failures on detached portals.
      }
    }
    this._syncTrigger();
  }

  open(): void {
    if (this.disabled || this._open) return;
    const portal = this._portal ?? this._ensureFallbackPortal();
    const trigger = this._button;
    const anchor: PortalAnchor = { kind: 'dom', el: trigger };
    const handle = openDateTimePickerPopover(portal, {
      id: `tt-datetime-picker-${(dateTimePickerSequence += 1)}`,
      anchor,
      value: this.value,
      mode: this.mode,
      layer: 'popover',
      preferredPlacement: 'bottom-start',
      restoreFocusEl: trigger,
      onCommit: (formatted, parsed) => {
        this._handle = null;
        this._open = false;
        this.value = formatted;
        this._syncTrigger();
        this.dispatchEvent(
          new Event('change', { bubbles: true, composed: true }),
        );
        this.dispatchEvent(
          new CustomEvent<TtDateTimePickerChangeDetail>('tt-change', {
            bubbles: true,
            composed: true,
            detail: { value: formatted, parsed },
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
    if (handle !== null) {
      try {
        handle.close('programmatic');
      } catch {
        // Ignore close failures on synthetic handles.
      }
    }
    this._syncTrigger();
  }

  private _ensureFallbackPortal(): OverlayPortalManager {
    if (this._fallbackPortal === null) {
      const doc = this.ownerDocument ?? undefined;
      this._fallbackPortal = createOverlayPortalManager(
        new FocusStack(),
        doc,
      );
    }
    return this._fallbackPortal;
  }

  private _syncTrigger(): void {
    const button = this._button;
    if (button === undefined || button === null) return;

    const disabled = this.disabled;
    button.disabled = disabled;
    if (disabled) {
      button.setAttribute('aria-disabled', 'true');
    } else if (typeof button.removeAttribute === 'function') {
      button.removeAttribute('aria-disabled');
    }
    button.setAttribute('aria-expanded', this._open ? 'true' : 'false');

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      button.setAttribute('aria-label', ariaLabel);
    } else if (typeof button.removeAttribute === 'function') {
      button.removeAttribute('aria-label');
    }

    const iconName = this.mode === 'time' ? 'clock' : 'calendar';
    if (iconName !== this._renderedIcon) {
      this._renderedIcon = iconName;
      renderIconInto(this._icon, iconName, 12);
    }

    const raw = this.value;
    const placeholder = this.placeholder;
    const showingPlaceholder = raw.length === 0 && placeholder.length > 0;
    this._valueLabel.className = showingPlaceholder
      ? 'value placeholder'
      : 'value';
    this._valueLabel.textContent = raw.length > 0 ? raw : placeholder;
    if (showingPlaceholder) {
      this._valueLabel.setAttribute('data-placeholder', 'true');
    } else if (typeof this._valueLabel.removeAttribute === 'function') {
      this._valueLabel.removeAttribute('data-placeholder');
    }

    const title = raw.length > 0 ? raw : placeholder;
    if (title.length > 0) {
      button.setAttribute('title', title);
    } else if (typeof button.removeAttribute === 'function') {
      button.removeAttribute('title');
    }
  }
}
