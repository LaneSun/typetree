export type TtButtonVariant = 'ghost' | 'subtle' | 'primary' | 'danger';
export type TtButtonSize = 'xs' | 'sm';

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const BUTTON_CSS = `
:host {
  display: inline-flex;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  height: 24px;
  padding: 0 8px;
  gap: 4px;
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  font-weight: 500;
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
  color: var(--tt-fg);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  outline: none;
}
:host([size="xs"]) button {
  height: 20px;
  padding: 0 5px;
  font-size: 11px;
  gap: 3px;
}
button:hover:not(:disabled) {
  background: var(--tt-bg-hover);
  color: var(--tt-fg-bright);
}
button:active:not(:disabled) {
  background: var(--tt-bg-active);
  color: var(--tt-fg-bright);
}
:host([variant="subtle"]) button {
  background: var(--tt-bg-elevated);
  border-color: var(--tt-border);
}
:host([variant="subtle"]) button:hover:not(:disabled) {
  background: var(--tt-bg-hover);
  border-color: var(--tt-border-strong);
  color: var(--tt-fg-bright);
}
:host([variant="subtle"]) button:active:not(:disabled) {
  background: var(--tt-bg-active);
  border-color: var(--tt-border-strong);
  color: var(--tt-fg-bright);
}
:host([variant="primary"]) button {
  background: var(--tt-hue-blue-fill);
  border-color: var(--tt-hue-blue-stroke);
  color: var(--tt-fg-bright);
}
:host([variant="primary"]) button:hover:not(:disabled) {
  background: var(--tt-selection-fill);
  border-color: var(--tt-cursor-accent);
}
:host([variant="primary"]) button:active:not(:disabled) {
  background: var(--tt-hue-blue-stroke);
  border-color: var(--tt-cursor-accent);
}
:host([variant="danger"]) button {
  background: var(--tt-hue-red-bg);
  border-color: var(--tt-hue-red-stroke);
  color: var(--tt-hue-red-fg);
}
:host([variant="danger"]) button:hover:not(:disabled),
:host([variant="danger"]) button:active:not(:disabled) {
  background: var(--tt-hue-red-fill);
  border-color: var(--tt-hue-red-stroke);
}
:host([active]) button {
  background: var(--tt-bg-active);
}
:host([active][variant="subtle"]) button {
  background: var(--tt-bg-active);
}
button:disabled,
:host([disabled]) button {
  color: var(--tt-fg-disabled);
  cursor: default;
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

let buttonSheet: CSSStyleSheet | null = null;

function attachButtonStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (buttonSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(BUTTON_CSS);
        buttonSheet = created;
      }
      root.adoptedStyleSheets = [buttonSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = BUTTON_CSS;
  root.appendChild(style);
}

function parseVariant(raw: string | null): TtButtonVariant {
  return raw === 'subtle' || raw === 'primary' || raw === 'danger' ? raw : 'ghost';
}

function parseSize(raw: string | null): TtButtonSize {
  return raw === 'xs' ? 'xs' : 'sm';
}

export class TtButtonElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'variant',
    'size',
    'disabled',
    'active',
    'type',
    'aria-label',
    'title',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _button: HTMLButtonElement;

  private readonly _onHostClick = (event: Event): void => {
    if (!this.disabled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachButtonStyles(this._root);

    const button = document.createElement('button');
    button.setAttribute('part', 'button');
    button.type = 'button';

    const prefix = document.createElement('slot');
    prefix.name = 'prefix';
    const suffix = document.createElement('slot');
    suffix.name = 'suffix';
    const defaultSlot = document.createElement('slot');

    button.append(prefix, defaultSlot, suffix);
    this._root.appendChild(button);
    this._button = button;

    this.addEventListener('click', this._onHostClick, true);
    this.sync();
  }

  get variant(): TtButtonVariant {
    return parseVariant(this.getAttribute('variant'));
  }

  set variant(value: TtButtonVariant) {
    this.setAttribute('variant', value);
  }

  get size(): TtButtonSize {
    return parseSize(this.getAttribute('size'));
  }

  set size(value: TtButtonSize) {
    this.setAttribute('size', value);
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

  get active(): boolean {
    return this.hasAttribute('active');
  }

  set active(value: boolean) {
    if (value) {
      this.setAttribute('active', '');
    } else {
      this.removeAttribute('active');
    }
  }

  get type(): string {
    return this.getAttribute('type') ?? 'button';
  }

  set type(value: string) {
    this.setAttribute('type', value);
  }

  attributeChangedCallback(): void {
    this.sync();
  }

  connectedCallback(): void {
    this.sync();
  }

  private sync(): void {
    const button = this._button;
    if (!button) return;

    const type = this.type;
    button.type = type === 'submit' || type === 'reset' ? type : 'button';

    const disabled = this.disabled;
    button.disabled = disabled;
    if (disabled) {
      button.setAttribute('aria-disabled', 'true');
    } else {
      button.removeAttribute('aria-disabled');
    }

    if (this.active) {
      button.setAttribute('aria-pressed', 'true');
    } else {
      button.removeAttribute('aria-pressed');
    }

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      button.setAttribute('aria-label', ariaLabel);
    } else {
      button.removeAttribute('aria-label');
    }

    const title = this.getAttribute('title');
    if (title !== null) {
      button.setAttribute('title', title);
    } else {
      button.removeAttribute('title');
    }
  }
}
