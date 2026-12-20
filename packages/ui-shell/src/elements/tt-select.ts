import { ICON_PATHS } from '../tokens/icons.js';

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
.wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
select {
  appearance: none;
  -webkit-appearance: none;
  height: 22px;
  width: 100%;
  box-sizing: border-box;
  padding: 0 20px 0 6px;
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  background: var(--tt-bg-elevated);
  color: var(--tt-fg);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
}
select:hover:not(:disabled) {
  border-color: var(--tt-border-strong);
}
select:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
.chevron {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: block;
  pointer-events: none;
  color: var(--tt-fg-muted);
}
select:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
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
  const style = document.createElement('style');
  style.textContent = SELECT_CSS;
  root.appendChild(style);
}

interface TtSelectDetail {
  readonly value: string;
}

export class TtSelectElement extends BaseHTMLElement {
  static readonly observedAttributes = ['value', 'disabled', 'aria-label'] as const;

  private readonly _root: ShadowRoot;
  private readonly _select: HTMLSelectElement;
  private _observer: MutationObserver | null = null;
  private _options: TtSelectOption[] = [];
  private _imperative = false;

  private readonly _onSelectChange = (): void => {
    const value = this._select.value;
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
    }
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtSelectDetail>('tt-change', {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachSelectStyles(this._root);

    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    const select = document.createElement('select');
    select.setAttribute('part', 'select');
    select.addEventListener('change', this._onSelectChange);

    const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    chevron.setAttribute('class', 'chevron');
    chevron.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    chevron.setAttribute('width', '10');
    chevron.setAttribute('height', '10');
    chevron.setAttribute('viewBox', '0 0 24 24');
    chevron.setAttribute('fill', 'none');
    chevron.setAttribute('stroke', 'currentColor');
    chevron.setAttribute('stroke-width', '2');
    chevron.setAttribute('stroke-linecap', 'round');
    chevron.setAttribute('stroke-linejoin', 'round');
    chevron.setAttribute('aria-hidden', 'true');
    const chevronPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    chevronPath.setAttribute('d', ICON_PATHS['chevron-down']);
    chevron.appendChild(chevronPath);

    wrap.append(select, chevron);
    this._root.appendChild(wrap);
    this._select = select;
    this.sync();
  }

  get value(): string {
    const attr = this.getAttribute('value');
    if (this._select.options.length === 0) {
      return attr ?? '';
    }
    return this._select.value;
  }

  set value(value: string) {
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
    }
    if (this._select.options.length === 0) return;
    this._select.value = value;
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

  get options(): TtSelectOption[] {
    return this._options.map((option) => ({ ...option }));
  }

  set options(value: readonly TtSelectOption[]) {
    this._imperative = true;
    this._options = value.map((option) => ({ ...option }));
    this.renderOptions();
  }

  attributeChangedCallback(): void {
    this.sync();
  }

  connectedCallback(): void {
    if (this._observer === null && typeof MutationObserver !== 'undefined') {
      this._observer = new MutationObserver((mutations) => {
        if (this._imperative) return;
        const relevant = mutations.some(
          (mutation) => !(mutation.type === 'attributes' && mutation.target === this),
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
    } else {
      this.renderOptions();
    }
    this.sync();
  }

  disconnectedCallback(): void {
    this._observer?.disconnect();
  }

  private mirrorLightOptions(): void {
    const options: TtSelectOption[] = [];
    let selectedValue: string | null = null;

    for (const child of Array.from(this.children)) {
      if (child.tagName !== 'OPTION') continue;
      const label = child.textContent ?? '';
      const value = child.getAttribute('value') ?? label;
      const disabled = child.hasAttribute('disabled');
      options.push(disabled ? { value, label, disabled: true } : { value, label });
      if (selectedValue === null && child.hasAttribute('selected')) {
        selectedValue = value;
      }
    }

    this._options = options;
    this.renderOptions();

    if (this.getAttribute('value') === null && selectedValue !== null) {
      const hasOption = Array.from(this._select.options).some(
        (option) => option.value === selectedValue,
      );
      if (hasOption) this._select.value = selectedValue;
    }
  }

  private renderOptions(): void {
    const select = this._select;
    if (!select) return;
    const desired = this.getAttribute('value');

    while (select.firstChild !== null) {
      select.removeChild(select.firstChild);
    }

    for (const option of this._options) {
      const el = document.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      if (option.disabled === true) el.disabled = true;
      select.appendChild(el);
    }

    if (desired !== null) {
      const hasOption = Array.from(select.options).some((option) => option.value === desired);
      if (hasOption) select.value = desired;
    }
  }

  private sync(): void {
    const select = this._select;
    if (!select) return;

    select.disabled = this.disabled;
    if (this.disabled) {
      select.setAttribute('aria-disabled', 'true');
    } else {
      select.removeAttribute('aria-disabled');
    }

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      select.setAttribute('aria-label', ariaLabel);
    } else {
      select.removeAttribute('aria-label');
    }

    const desired = this.getAttribute('value');
    if (desired !== null && select.options.length > 0) {
      const hasOption = Array.from(select.options).some((option) => option.value === desired);
      if (hasOption) select.value = desired;
    }
  }
}
