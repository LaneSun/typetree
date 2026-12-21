import { FocusStack } from '@typetree/core';
import type {
  ComboboxOption,
  OverlayPortalManager,
  PortalHandle,
} from '../contracts.js';
import { createOverlayPortalManager } from '../portal/overlay-portal.js';
import { ICON_PATHS, computeIconStrokeWidth } from '../tokens/icons.js';
import { openComboboxPopover } from './tt-combobox.js';

export interface TtSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const SELECT_CSS = `
:host {
  display: inline-block;
  min-width: 0;
  box-sizing: border-box;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
.trigger {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  height: 22px;
  margin: 0;
  padding: 0 4px 0 6px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 0px);
  background: var(--tt-bg-elevated);
  color: var(--tt-fg);
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: none;
  outline: none;
  user-select: none;
}
.trigger:hover:not(:disabled) {
  border-color: var(--tt-border-strong);
}
.trigger[aria-expanded="true"] {
  border-color: var(--tt-border-strong);
}
.trigger:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
.trigger:focus-visible,
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.label.placeholder {
  color: var(--tt-fg-muted);
}
.chevron {
  display: block;
  width: 10px;
  height: 10px;
  flex: 0 0 10px;
  color: var(--tt-fg-muted);
  pointer-events: none;
}
`;

let selectSheet: CSSStyleSheet | null = null;

function attachSelectStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (selectSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(SELECT_CSS);
        selectSheet = created;
      }
      root.adoptedStyleSheets = [selectSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const doc =
    root.ownerDocument ??
    (globalThis as { document?: Document }).document ??
    document;
  const style = doc.createElement('style');
  style.textContent = SELECT_CSS;
  root.appendChild(style);
}

function createChevronIcon(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg') as SVGSVGElement;
  svg.setAttribute('class', 'chevron');
  svg.setAttribute('xmlns', ns);
  svg.setAttribute('width', '10');
  svg.setAttribute('height', '10');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(computeIconStrokeWidth(10)));
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('stroke-linejoin', 'miter');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(ns, 'path') as SVGPathElement;
  path.setAttribute('d', ICON_PATHS['chevron-down']);
  svg.appendChild(path);
  return svg;
}

interface TtSelectDetail {
  readonly value: string;
}

export class TtSelectElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'value',
    'disabled',
    'placeholder',
    'aria-label',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _trigger: HTMLButtonElement;
  private readonly _label: HTMLSpanElement;
  private _observer: MutationObserver | null = null;
  private _options: TtSelectOption[] = [];
  private _imperative = false;
  private _portal: OverlayPortalManager | null = null;
  private _lazyPortal: OverlayPortalManager | null = null;
  private _popover: PortalHandle | null = null;

  private readonly _onTriggerClick = (): void => {
    if (this.disabled) return;
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  };

  private readonly _onTriggerKeyDown = (event: KeyboardEvent): void => {
    if (this.disabled) return;
    if (
      event.key === 'Enter' ||
      event.key === ' ' ||
      event.key === 'Spacebar' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp'
    ) {
      event.preventDefault();
      this.open();
      return;
    }
    if (event.key === 'Escape' && this.isOpen) {
      event.preventDefault();
      this.close();
    }
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachSelectStyles(this._root);
    const doc = this.ownerDocument ?? document;
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.setAttribute('type', 'button');
    trigger.setAttribute('part', 'trigger');
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.className = 'trigger';
    const label = doc.createElement('span');
    label.className = 'label';
    trigger.append(label, createChevronIcon(doc));
    trigger.addEventListener('click', this._onTriggerClick);
    trigger.addEventListener('keydown', this._onTriggerKeyDown);
    this._root.appendChild(trigger);
    this._trigger = trigger;
    this._label = label;
    this.sync();
  }

  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  set value(value: string) {
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
    }
    this.sync();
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
    this.sync();
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? '';
  }

  set placeholder(value: string) {
    if (value.length > 0) {
      this.setAttribute('placeholder', value);
    } else {
      this.removeAttribute('placeholder');
    }
    this.sync();
  }

  get options(): TtSelectOption[] {
    return this._options.map((option) => ({ ...option }));
  }

  set options(value: readonly TtSelectOption[]) {
    this._imperative = true;
    this._options = value.map((option) => ({ ...option }));
    this.sync();
  }

  get portal(): OverlayPortalManager | null {
    return this._portal;
  }

  set portal(value: OverlayPortalManager | null) {
    this._portal = value;
  }

  get isOpen(): boolean {
    return this._popover !== null && this._popover.isOpen;
  }

  open(): void {
    if (this.disabled || this.isOpen) return;
    const portal = this._ensurePortal();
    const options: ComboboxOption<string>[] = this._options.map((option, index) => ({
      id: `${option.value}:${index}`,
      value: option.value,
      label: option.label,
      disabled: option.disabled,
    }));
    const placeholder = this.placeholder;
    const handle = openComboboxPopover(portal, {
      anchor: { kind: 'dom', el: this._trigger },
      options,
      value: this.value,
      placeholder: placeholder.length > 0 ? placeholder : undefined,
      matchAnchorWidth: true,
      restoreFocusEl: this._trigger,
      onSelect: (option) => {
        const value = option.value;
        this._popover = null;
        if (this.getAttribute('value') !== value) {
          this.setAttribute('value', value);
        }
        this.sync();
        this.dispatchEvent(
          new Event('change', { bubbles: true, composed: true }),
        );
        this.dispatchEvent(
          new CustomEvent<TtSelectDetail>('tt-change', {
            bubbles: true,
            composed: true,
            detail: { value },
          }),
        );
      },
      onCancel: () => {
        this._popover = null;
        this.sync();
      },
    });
    this._popover = handle;
    this.sync();
  }

  close(): void {
    const handle = this._popover;
    this._popover = null;
    if (handle !== null && handle.isOpen) {
      handle.close('programmatic');
    }
    this.sync();
  }

  attributeChangedCallback(name: string): void {
    if (name === 'disabled' && this.disabled && this.isOpen) {
      this.close();
    }
    this.sync();
  }

  connectedCallback(): void {
    if (this._observer === null && typeof MutationObserver !== 'undefined') {
      this._observer = new MutationObserver((mutations) => {
        if (this._imperative) return;
        const relevant = mutations.some(
          (mutation) =>
            !(mutation.type === 'attributes' && mutation.target === this),
        );
        if (relevant) this.mirrorLightOptions();
      });
    }
    if (this._observer !== null) {
      this._observer.observe(this, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    }
    if (!this._imperative) {
      this.mirrorLightOptions();
    }
    this.sync();
  }

  disconnectedCallback(): void {
    this._observer?.disconnect();
    this.close();
    if (this._lazyPortal !== null) {
      this._lazyPortal.dispose();
      this._lazyPortal = null;
    }
  }

  private _ensurePortal(): OverlayPortalManager {
    if (this._portal !== null) return this._portal;
    if (this._lazyPortal === null) {
      const ownerDoc = this.ownerDocument;
      this._lazyPortal = createOverlayPortalManager(
        new FocusStack(),
        ownerDoc ?? undefined,
      );
    }
    return this._lazyPortal;
  }

  private mirrorLightOptions(): void {
    const options: TtSelectOption[] = [];
    let selectedValue: string | null = null;

    for (const child of Array.from(this.children)) {
      if (child.tagName !== 'OPTION') continue;
      const label = child.textContent ?? '';
      const value = child.getAttribute('value') ?? label;
      const disabled = child.hasAttribute('disabled');
      options.push(
        disabled ? { value, label, disabled: true } : { value, label },
      );
      if (selectedValue === null && child.hasAttribute('selected')) {
        selectedValue = value;
      }
    }

    this._options = options;
    this.sync();

    if (this.getAttribute('value') === null && selectedValue !== null) {
      const hasOption = this._options.some(
        (option) => option.value === selectedValue,
      );
      if (hasOption) this.setAttribute('value', selectedValue);
    }
    this.sync();
  }

  private sync(): void {
    const trigger = this._trigger;
    const label = this._label;
    if (!trigger || !label) return;

    const value = this.value;
    const selected = this._options.find((option) => option.value === value);
    const hasLabel = selected !== undefined && selected.label.length > 0;

    label.textContent = hasLabel ? selected.label : this.placeholder;
    label.className = hasLabel ? 'label' : 'label placeholder';

    trigger.disabled = this.disabled;
    if (this.disabled) {
      trigger.setAttribute('aria-disabled', 'true');
    } else {
      trigger.removeAttribute('aria-disabled');
    }
    trigger.setAttribute('aria-expanded', this.isOpen ? 'true' : 'false');

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      trigger.setAttribute('aria-label', ariaLabel);
    } else {
      trigger.removeAttribute('aria-label');
    }
  }
}
