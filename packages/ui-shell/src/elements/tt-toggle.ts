const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const HUE_RE = /^[a-zA-Z0-9_-]+$/;

const TOGGLE_CSS = `
:host {
  display: inline-flex;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
button.toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  height: 18px;
  padding: 0 4px;
  margin: 0;
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  font-weight: 400;
  white-space: nowrap;
  user-select: none;
  color: var(--tt-fg);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border-strong);
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
}
button.toggle:hover:not(:disabled) {
  border-color: var(--_toggle-stroke, var(--tt-border-strong));
}
.indicator {
  display: block;
  flex: none;
  width: 10px;
  height: 10px;
  box-sizing: border-box;
  border-radius: 0px;
  border: 1px solid var(--tt-border-strong);
  background: var(--tt-bg-sunken);
  box-shadow: none;
}
button.toggle[aria-checked="true"] {
  background: var(--_toggle-bg, var(--tt-hue-green-bg));
  border-color: var(--_toggle-stroke, var(--tt-hue-green-stroke));
}
button.toggle[aria-checked="true"] .indicator {
  background: var(--_toggle-fg, var(--tt-hue-green-fg));
  border-color: var(--_toggle-stroke, var(--tt-hue-green-stroke));
}
.label {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  white-space: nowrap;
}
.fallback[hidden] {
  display: none;
}
button.toggle:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
:host([disabled]) button.toggle[aria-checked="true"] {
  background: var(--tt-bg-sunken);
  border-color: var(--tt-border);
}
:host([disabled]) .indicator {
  border-color: var(--tt-border);
  background: var(--tt-bg-sunken);
}
:host([disabled]) button.toggle[aria-checked="true"] .indicator {
  background: var(--tt-fg-disabled);
  border-color: var(--tt-border);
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

let toggleSheet: CSSStyleSheet | null = null;

function attachToggleStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (toggleSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(TOGGLE_CSS);
        toggleSheet = created;
      }
      root.adoptedStyleSheets = [toggleSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = TOGGLE_CSS;
  root.appendChild(style);
}

function sanitizeHue(raw: string | null): string {
  if (raw !== null && HUE_RE.test(raw)) return raw;
  return 'green';
}

interface TtToggleChangeDetail {
  readonly checked: boolean;
}

export class TtToggleElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'checked',
    'disabled',
    'label',
    'hue',
    'aria-label',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _button: HTMLButtonElement;
  private readonly _fallback: HTMLSpanElement;
  private readonly _slot: HTMLSlotElement;

  private readonly _onButtonClick = (event: MouseEvent): void => {
    if (this.disabled) {
      event.preventDefault();
      return;
    }
    this._toggle();
  };

  private readonly _onButtonKeyDown = (event: KeyboardEvent): void => {
    if (this.disabled) return;
    if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      this._toggle();
    }
  };

  private readonly _onSlotChange = (): void => {
    this.updateLabel();
  };

  private readonly _onHostClick = (event: MouseEvent): void => {
    const first =
      typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
    if (first !== this) return;
    if (this.disabled) return;
    this._toggle();
  };

  private readonly _onHostKeyDown = (event: KeyboardEvent): void => {
    const first =
      typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
    if (first !== this) return;
    if (this.disabled) return;
    if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') {
      event.preventDefault();
      this._toggle();
    }
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachToggleStyles(this._root);

    const button = document.createElement('button');
    button.setAttribute('part', 'toggle');
    button.type = 'button';
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-checked', 'false');
    button.className = 'toggle';

    const indicator = document.createElement('span');
    indicator.setAttribute('part', 'indicator');
    indicator.className = 'indicator';

    const label = document.createElement('span');
    label.setAttribute('part', 'label');
    label.className = 'label';

    const slot = document.createElement('slot');
    const fallback = document.createElement('span');
    fallback.className = 'fallback';
    fallback.hidden = true;

    slot.addEventListener('slotchange', this._onSlotChange);
    label.append(slot, fallback);
    button.append(indicator, label);
    button.addEventListener('click', this._onButtonClick);
    button.addEventListener('keydown', this._onButtonKeyDown);
    this.addEventListener('click', this._onHostClick);
    this.addEventListener('keydown', this._onHostKeyDown);
    this._root.appendChild(button);

    this._button = button;
    this._fallback = fallback;
    this._slot = slot;
    this.updateHue();
    this.updateLabel();
    this.sync();
  }

  get checked(): boolean {
    return this.hasAttribute('checked');
  }

  set checked(value: boolean) {
    if (value) {
      this.setAttribute('checked', '');
    } else {
      this.removeAttribute('checked');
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

  get label(): string {
    return this.getAttribute('label') ?? '';
  }

  set label(value: string) {
    if (value.length > 0) {
      this.setAttribute('label', value);
    } else {
      this.removeAttribute('label');
    }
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

  attributeChangedCallback(name: string): void {
    if (name === 'hue') {
      this.updateHue();
    } else if (name === 'label') {
      this.updateLabel();
    }
    this.sync();
  }

  connectedCallback(): void {
    this.updateHue();
    this.updateLabel();
    this.sync();
  }

  private _toggle(): void {
    const checked = !this.checked;
    this.checked = checked;
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtToggleChangeDetail>('tt-change', {
        bubbles: true,
        composed: true,
        detail: { checked },
      }),
    );
  }

  private updateHue(): void {
    const hue = this.hue;
    this.style.setProperty('--_toggle-fg', `var(--tt-hue-${hue}-fg, var(--tt-fg))`);
    this.style.setProperty('--_toggle-bg', `var(--tt-hue-${hue}-bg, var(--tt-bg-elevated))`);
    this.style.setProperty(
      '--_toggle-stroke',
      `var(--tt-hue-${hue}-stroke, var(--tt-border))`,
    );
  }

  private updateLabel(): void {
    if (!this._fallback || !this._slot) return;
    const hasLightText = (this.textContent ?? '').trim().length > 0;
    const label = this.label;
    this._fallback.textContent = label;
    this._fallback.hidden = hasLightText || label.length === 0;
  }

  private sync(): void {
    const button = this._button;
    if (!button) return;

    const checked = this.checked;
    button.setAttribute('aria-checked', checked ? 'true' : 'false');
    button.disabled = this.disabled;

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      button.setAttribute('aria-label', ariaLabel);
    } else {
      button.removeAttribute('aria-label');
    }
  }
}

export interface TtSegmentedOption {
  readonly value: string;
  readonly label: string;
  readonly title?: string;
  readonly disabled?: boolean;
}

const SEGMENTED_CSS = `
:host {
  display: inline-flex;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
.group {
  display: inline-flex;
  align-items: stretch;
  box-sizing: border-box;
  height: 20px;
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  overflow: hidden;
  user-select: none;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  height: 100%;
  margin: 0;
  padding: 0 7px;
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  font-weight: 400;
  white-space: nowrap;
  color: var(--tt-fg);
  background: transparent;
  border: none;
  border-radius: 0;
  box-shadow: none;
  outline: none;
  cursor: pointer;
}
button + button {
  border-left: 1px solid var(--tt-border);
}
button:hover:not(:disabled) {
  background: var(--tt-bg-hover);
  color: var(--tt-fg-bright);
}
button[aria-checked="true"],
button[aria-checked="true"]:hover:not(:disabled) {
  background: var(--tt-selection-fill);
  color: var(--tt-fg-bright);
  font-weight: 500;
}
button:disabled {
  color: var(--tt-fg-disabled);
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

let segmentedSheet: CSSStyleSheet | null = null;

function attachSegmentedStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (segmentedSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(SEGMENTED_CSS);
        segmentedSheet = created;
      }
      root.adoptedStyleSheets = [segmentedSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = SEGMENTED_CSS;
  root.appendChild(style);
}

interface TtSegmentedChangeDetail {
  readonly value: string;
}

export class TtSegmentedElement extends BaseHTMLElement {
  static readonly observedAttributes = ['value', 'disabled', 'aria-label'] as const;

  private readonly _root: ShadowRoot;
  private readonly _group: HTMLDivElement;
  private _options: TtSegmentedOption[] = [];

  private readonly _onGroupClick = (event: MouseEvent): void => {
    if (this.disabled) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('button[data-value]');
    if (!(button instanceof HTMLButtonElement)) return;
    if (!this._group.contains(button)) return;
    const value = button.getAttribute('data-value');
    if (value === null) return;
    const option = this._options.find((entry) => entry.value === value);
    if (option?.disabled === true) return;
    this._selectValue(value, null);
  };

  private readonly _onGroupKeyDown = (event: KeyboardEvent): void => {
    if (this.disabled) return;
    const key = event.key;
    if (
      key !== 'ArrowLeft' &&
      key !== 'ArrowRight' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return;
    }
    event.preventDefault();

    const enabled = this._options.filter((option) => option.disabled !== true);
    if (enabled.length === 0) return;

    const focused = this._root.activeElement;
    let currentValue: string | null = null;
    if (focused instanceof Element) {
      currentValue = focused.getAttribute('data-value');
    }
    if (currentValue === null) currentValue = this.value;

    let currentIndex = enabled.findIndex((option) => option.value === currentValue);
    if (currentIndex < 0 && key === 'Home') currentIndex = -1;

    let nextIndex: number;
    if (key === 'Home') {
      nextIndex = 0;
    } else if (key === 'End') {
      nextIndex = enabled.length - 1;
    } else if (key === 'ArrowRight') {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % enabled.length;
    } else {
      nextIndex = currentIndex < 0 ? enabled.length - 1 : (currentIndex - 1 + enabled.length) % enabled.length;
    }

    const nextOption = enabled[nextIndex];
    if (nextOption === undefined) return;

    const buttons = Array.from(
      this._group.querySelectorAll<HTMLButtonElement>('button[data-value]'),
    );
    const nextButton =
      buttons.find((button) => button.getAttribute('data-value') === nextOption.value) ?? null;

    this._selectValue(nextOption.value, nextButton);
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachSegmentedStyles(this._root);

    const group = document.createElement('div');
    group.setAttribute('part', 'group');
    group.setAttribute('role', 'radiogroup');
    group.className = 'group';
    group.addEventListener('click', this._onGroupClick);
    group.addEventListener('keydown', this._onGroupKeyDown);
    this._root.appendChild(group);
    this._group = group;

    this._renderOptions();
    this.sync();
  }

  get options(): TtSegmentedOption[] {
    return this._options.map((option) => ({ ...option }));
  }

  set options(value: readonly TtSegmentedOption[]) {
    this._options = value.map((option) => ({ ...option }));
    this._renderOptions();
  }

  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  set value(value: string) {
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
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

  attributeChangedCallback(): void {
    this.sync();
  }

  connectedCallback(): void {
    this.sync();
  }

  private _selectValue(value: string, focusButton: HTMLButtonElement | null): void {
    const changed = value !== this.value;
    if (changed) {
      this.value = value;
      this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      this.dispatchEvent(
        new CustomEvent<TtSegmentedChangeDetail>('tt-change', {
          bubbles: true,
          composed: true,
          detail: { value },
        }),
      );
    }
    if (focusButton !== null) {
      focusButton.focus();
    }
  }

  private _renderOptions(): void {
    const group = this._group;
    if (!group) return;
    while (group.firstChild !== null) {
      group.removeChild(group.firstChild);
    }
    for (const option of this._options) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('part', 'option');
      button.setAttribute('role', 'radio');
      button.setAttribute('data-value', option.value);
      button.setAttribute('aria-checked', 'false');
      if (option.title !== undefined) {
        button.setAttribute('title', option.title);
      }
      if (option.disabled === true) {
        button.disabled = true;
      }
      button.textContent = option.label;
      group.appendChild(button);
    }
    this.sync();
  }

  private sync(): void {
    const group = this._group;
    if (!group) return;

    const disabled = this.disabled;
    if (disabled) {
      group.setAttribute('aria-disabled', 'true');
    } else {
      group.removeAttribute('aria-disabled');
    }

    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      group.setAttribute('aria-label', ariaLabel);
    } else {
      group.removeAttribute('aria-label');
    }

    const value = this.value;
    const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button[data-value]'));
    for (let index = 0; index < buttons.length; index += 1) {
      const button = buttons[index];
      if (button === undefined) continue;
      const option = this._options[index];
      const buttonValue = button.getAttribute('data-value');
      button.disabled = disabled || option?.disabled === true;
      button.setAttribute('aria-checked', buttonValue === value ? 'true' : 'false');
    }
  }
}
