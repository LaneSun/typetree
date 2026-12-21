import { ICON_PATHS, computeIconStrokeWidth } from '../tokens/icons.js';

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const NATIVE_POPUP_TYPES: ReadonlySet<string> = new Set([
  'color',
  'date',
  'datetime-local',
  'time',
  'month',
  'week',
]);

function normalizeType(raw: string | null | undefined): string {
  const value = (raw ?? 'text').trim();
  if (value === '') return 'text';
  if (NATIVE_POPUP_TYPES.has(value.toLowerCase())) return 'text';
  return value;
}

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
.wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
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
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  outline: none;
}
input.has-clear {
  padding-right: 20px;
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
input.invalid,
input.invalid:hover:not(:disabled) {
  border-color: var(--tt-hue-red-stroke);
}
input.invalid:focus-visible,
input.invalid:hover:not(:disabled):focus-visible {
  border-color: var(--tt-hue-red-fg);
  outline: 1px solid var(--tt-hue-red-fg);
  outline-offset: -1px;
}
.clear {
  position: absolute;
  right: 3px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  padding: 0;
  margin: 0;
  box-sizing: border-box;
  color: var(--tt-fg-muted);
  background: transparent;
  border: none;
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
}
.clear[hidden] {
  display: none;
}
.clear:hover:not(:disabled) {
  color: var(--tt-fg-bright);
  background: var(--tt-bg-hover);
}
.clear:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
.clear svg {
  display: block;
  pointer-events: none;
}
.clear:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.error {
  color: var(--tt-hue-red-fg);
  font-size: 11px;
  line-height: 14px;
  margin-top: 2px;
  box-shadow: none;
}
.error[hidden] {
  display: none;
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
    'invalid',
    'error',
    'clearable',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _wrap: HTMLDivElement;
  private readonly _input: HTMLInputElement;
  private _clearButton: HTMLButtonElement | null = null;
  private _errorEl: HTMLDivElement | null = null;

  private readonly _onInput = (event: Event): void => {
    event.stopPropagation();
    const value = this._input.value;
    this._syncClear();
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

  private readonly _onClearClick = (event: MouseEvent): void => {
    event.preventDefault();
    if (this.disabled || this.readOnly || !this.clearable) return;
    this.value = '';
    this._input.value = '';
    this._syncClear();
    const value = '';
    this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtInputDetail>('tt-input', {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtInputDetail>('tt-change', {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
    this.dispatchEvent(
      new CustomEvent<TtInputDetail>('tt-clear', {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
    this.focus();
  };

  private readonly _onClearMouseDown = (event: MouseEvent): void => {
    event.preventDefault();
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachInputStyles(this._root);

    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    const input = document.createElement('input');
    input.setAttribute('part', 'input');
    input.setAttribute('data-tt-text-input', 'true');
    input.type = 'text';
    input.addEventListener('input', this._onInput);
    input.addEventListener('change', this._onChange);
    wrap.appendChild(input);
    this._root.appendChild(wrap);
    this._wrap = wrap;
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
    this._syncClear();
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
    return normalizeType(this.getAttribute('type'));
  }

  set type(value: string) {
    this.setAttribute('type', normalizeType(value));
  }

  get invalid(): boolean {
    return this.hasAttribute('invalid');
  }

  set invalid(value: boolean) {
    if (value) {
      this.setAttribute('invalid', '');
    } else {
      this.removeAttribute('invalid');
    }
  }

  get error(): string {
    return this.getAttribute('error') ?? '';
  }

  set error(value: string) {
    if (value.length > 0) {
      this.setAttribute('error', value);
    } else {
      this.removeAttribute('error');
    }
  }

  get clearable(): boolean {
    return this.hasAttribute('clearable');
  }

  set clearable(value: boolean) {
    if (value) {
      this.setAttribute('clearable', '');
    } else {
      this.removeAttribute('clearable');
    }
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

  private _syncClear(): void {
    const wrap = this._wrap;
    const input = this._input;
    if (!wrap || !input) return;

    const show = this.clearable && !this.disabled && !this.readOnly && this.value.length > 0;
    input.classList.toggle('has-clear', show);

    if (show) {
      if (this._clearButton === null) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('part', 'clear');
        button.setAttribute('aria-label', 'Clear');
        button.className = 'clear';
        button.tabIndex = 0;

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

        button.addEventListener('click', this._onClearClick);
        button.addEventListener('mousedown', this._onClearMouseDown);
        wrap.appendChild(button);
        this._clearButton = button;
      }
      this._clearButton.hidden = false;
    } else if (this._clearButton !== null) {
      this._clearButton.removeEventListener('click', this._onClearClick);
      this._clearButton.removeEventListener('mousedown', this._onClearMouseDown);
      this._clearButton.remove();
      this._clearButton = null;
    }
  }

  private _syncError(): void {
    const error = this.error;
    const input = this._input;
    if (!input) return;

    if (error.length > 0) {
      if (this._errorEl === null) {
        const el = document.createElement('div');
        el.setAttribute('part', 'error');
        el.setAttribute('role', 'alert');
        el.setAttribute('id', 'tt-input-error');
        el.className = 'error';
        this._root.appendChild(el);
        this._errorEl = el;
      }
      this._errorEl.textContent = error;
      this._errorEl.hidden = false;
      input.setAttribute('aria-describedby', this._errorEl.id);
    } else if (this._errorEl !== null) {
      this._errorEl.remove();
      this._errorEl = null;
      input.removeAttribute('aria-describedby');
    }
  }

  private sync(): void {
    const input = this._input;
    if (!input) return;

    input.setAttribute('data-tt-text-input', 'true');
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

    const hasError = this.error.length > 0;
    const invalid = this.invalid || hasError;
    input.classList.toggle('invalid', invalid);
    if (invalid) {
      input.setAttribute('aria-invalid', 'true');
    } else {
      input.removeAttribute('aria-invalid');
    }

    this._syncError();
    this._syncClear();
  }
}
