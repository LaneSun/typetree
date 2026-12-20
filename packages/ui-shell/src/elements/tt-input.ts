const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const INPUT_CSS = `
:host {
  display: inline-block;
  width: 100%;
  box-sizing: border-box;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
input {
  display: block;
  height: 22px;
  width: 100%;
  box-sizing: border-box;
  padding: 0 6px;
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  background: var(--tt-bg-sunken);
  color: var(--tt-fg-bright);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
}
input::placeholder {
  color: var(--tt-fg-muted);
}
:host([monospace]) input {
  font-family: var(--tt-font-mono);
}
input:hover:not(:disabled) {
  border-color: var(--tt-border-strong);
}
input:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
input:focus-visible {
  border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

let inputSheet: CSSStyleSheet | null = null;

function attachInputStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (inputSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(INPUT_CSS);
        inputSheet = created;
      }
      root.adoptedStyleSheets = [inputSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = INPUT_CSS;
  root.appendChild(style);
}

interface TtInputDetail {
  readonly value: string;
}

export class TtInputElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'value',
    'placeholder',
    'monospace',
    'disabled',
    'readonly',
    'type',
    'aria-label',
    'spellcheck',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _input: HTMLInputElement;

  private readonly _onInput = (event: Event): void => {
    event.stopPropagation();
    const value = this._input.value;
    this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtInputDetail>('tt-input', {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
  };

  private readonly _onChange = (): void => {
    const value = this._input.value;
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtInputDetail>('tt-change', {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachInputStyles(this._root);

    const input = document.createElement('input');
    input.setAttribute('part', 'input');
    input.type = 'text';
    input.addEventListener('input', this._onInput);
    input.addEventListener('change', this._onChange);
    this._root.appendChild(input);
    this._input = input;
    const initialValue = this.getAttribute('value');
    if (initialValue !== null) {
      input.value = initialValue;
    }
    this.sync();
  }

  get value(): string {
    if (this._input) return this._input.value;
    return this.getAttribute('value') ?? '';
  }

  set value(value: string) {
    if (this._input) {
      this._input.value = value;
    }
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
    }
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? '';
  }

  set placeholder(value: string) {
    this.setAttribute('placeholder', value);
  }

  get monospace(): boolean {
    return this.hasAttribute('monospace');
  }

  set monospace(value: boolean) {
    if (value) {
      this.setAttribute('monospace', '');
    } else {
      this.removeAttribute('monospace');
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

  get readOnly(): boolean {
    return this.hasAttribute('readonly');
  }

  set readOnly(value: boolean) {
    if (value) {
      this.setAttribute('readonly', '');
    } else {
      this.removeAttribute('readonly');
    }
  }

  get type(): string {
    return this.getAttribute('type') ?? 'text';
  }

  set type(value: string) {
    this.setAttribute('type', value);
  }

  focus(options?: FocusOptions): void {
    if (this._input) this._input.focus(options);
  }

  select(): void {
    if (this._input) this._input.select();
  }

  attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
    if (name === 'value' && this._input) {
      this._input.value = newValue ?? '';
    }
    this.sync();
  }

  connectedCallback(): void {
    this.sync();
  }

  private sync(): void {
    const input = this._input;
    if (!input) return;

    input.placeholder = this.placeholder;
    input.disabled = this.disabled;
    input.readOnly = this.readOnly;
    input.type = this.type;

    const spellcheck = this.getAttribute('spellcheck');
    input.spellcheck = spellcheck !== 'false';

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      input.setAttribute('aria-label', ariaLabel);
    } else {
      input.removeAttribute('aria-label');
    }
  }
}
