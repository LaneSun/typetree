import { ICON_PATHS, computeIconStrokeWidth } from '../tokens/icons.js';

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const HUE_RE = /^[a-zA-Z0-9_-]+$/;

const CHIP_CSS = `
:host {
  display: inline-flex;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
.chip {
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: 18px;
  padding: 0 5px;
  gap: 3px;
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  border: 1px solid var(--_chip-stroke, var(--tt-border));
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  color: var(--_chip-fg, var(--tt-fg));
  background: var(--_chip-bg, var(--tt-bg-elevated));
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 12px;
  height: 12px;
  padding: 0;
  margin: 0;
  box-sizing: border-box;
  color: inherit;
  background: transparent;
  border: none;
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
}
button:hover:not(:disabled) {
  background: var(--tt-bg-hover);
}
button:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
button svg {
  display: block;
  pointer-events: none;
}
:host([disabled]) {
  cursor: default;
}
button:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

let chipSheet: CSSStyleSheet | null = null;

function attachChipStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (chipSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(CHIP_CSS);
        chipSheet = created;
      }
      root.adoptedStyleSheets = [chipSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = CHIP_CSS;
  root.appendChild(style);
}

function sanitizeHue(raw: string | null): string {
  if (raw !== null && HUE_RE.test(raw)) return raw;
  return 'neutral';
}

interface TtChipRemoveDetail {
  readonly value: string;
}

export class TtChipElement extends BaseHTMLElement {
  static readonly observedAttributes = ['hue', 'removable', 'disabled', 'value'] as const;

  private readonly _root: ShadowRoot;
  private readonly _chip: HTMLSpanElement;
  private _removeButton: HTMLButtonElement | null = null;

  private readonly _onRemoveClick = (): void => {
    if (this.disabled) return;
    this.dispatchEvent(
      new CustomEvent<TtChipRemoveDetail>('tt-remove', {
        bubbles: true,
        composed: true,
        cancelable: true,
        detail: { value: this.value },
      }),
    );
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    attachChipStyles(this._root);
    const chip = document.createElement('span');
    chip.setAttribute('part', 'chip');
    chip.className = 'chip';
    const slot = document.createElement('slot');
    chip.appendChild(slot);
    this._root.appendChild(chip);
    this._chip = chip;
    this.updateHue();
    this.updateRemoveButton();
  }

  get hue(): string {
    return sanitizeHue(this.getAttribute('hue'));
  }

  set hue(value: string) {
    if (HUE_RE.test(value)) {
      this.setAttribute('hue', value);
    } else {
      this.removeAttribute('hue');
    }
  }

  get removable(): boolean {
    return this.hasAttribute('removable');
  }

  set removable(value: boolean) {
    if (value) {
      this.setAttribute('removable', '');
    } else {
      this.removeAttribute('removable');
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

  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  set value(value: string) {
    this.setAttribute('value', value);
  }

  attributeChangedCallback(name: string): void {
    if (name === 'hue') {
      this.updateHue();
    } else if (name === 'removable') {
      this.updateRemoveButton();
    } else if (name === 'disabled' && this._removeButton !== null) {
      this._removeButton.disabled = this.disabled;
    }
  }

  connectedCallback(): void {
    this.updateHue();
    this.updateRemoveButton();
  }

  private updateHue(): void {
    const hue = this.hue;
    this._chip.style.setProperty('--_chip-fg', `var(--tt-hue-${hue}-fg, var(--tt-fg))`);
    this._chip.style.setProperty('--_chip-bg', `var(--tt-hue-${hue}-bg, var(--tt-bg-elevated))`);
    this._chip.style.setProperty('--_chip-stroke', `var(--tt-hue-${hue}-stroke, var(--tt-border))`);
  }

  private updateRemoveButton(): void {
    if (this.removable) {
      if (this._removeButton === null) {
        const button = document.createElement('button');
        button.setAttribute('part', 'remove');
        button.setAttribute('type', 'button');
        button.setAttribute('aria-label', 'Remove');
        button.type = 'button';

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        svg.setAttribute('width', '10');
        svg.setAttribute('height', '10');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', String(computeIconStrokeWidth(10)));
        svg.setAttribute('stroke-linecap', 'square');
        svg.setAttribute('stroke-linejoin', 'miter');
        svg.setAttribute('aria-hidden', 'true');

        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', ICON_PATHS.x);
        svg.appendChild(path);
        button.appendChild(svg);

        button.addEventListener('click', this._onRemoveClick);
        this._chip.appendChild(button);
        this._removeButton = button;
      }
      this._removeButton.disabled = this.disabled;
    } else if (this._removeButton !== null) {
      this._removeButton.removeEventListener('click', this._onRemoveClick);
      this._removeButton.remove();
      this._removeButton = null;
    }
  }
}
