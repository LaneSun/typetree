const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

function decimals(value: number | string): number {
  const raw =
    typeof value === 'number'
      ? Number.isFinite(value)
        ? value.toString()
        : '0'
      : value.trim();
  if (raw === '') return 0;
  const match = /^[+-]?(?:\d+)?(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (match === null) return 0;
  const fraction = match[1]?.length ?? 0;
  const exponent = match[2] !== undefined ? Number.parseInt(match[2], 10) : 0;
  if (!Number.isFinite(exponent)) return fraction;
  return Math.max(0, fraction - exponent);
}

interface StepNumberOptions {
  readonly min?: number;
  readonly max?: number;
  readonly precision?: number;
  readonly integer?: boolean;
}

export function stepNumberString(
  raw: string,
  deltaSteps: number,
  step: number,
  opts?: StepNumberOptions,
): string {
  const trimmed = raw.trim();
  const effectiveStep = Number.isFinite(step) ? step : 1;
  const integerLike =
    opts?.integer === true ||
    Math.abs(Number(trimmed)) > Number.MAX_SAFE_INTEGER ||
    /^-?\d{16,}$/.test(trimmed);

  if (
    integerLike &&
    /^-?\d+$/.test(trimmed) &&
    Number.isInteger(effectiveStep)
  ) {
    const delta = Number.isFinite(deltaSteps) ? Math.trunc(deltaSteps) : 0;
    let result = BigInt(trimmed) + BigInt(delta) * BigInt(effectiveStep);
    const min = opts?.min;
    const max = opts?.max;
    if (min !== undefined && Number.isFinite(min)) {
      const minBig = BigInt(Math.ceil(min));
      if (result < minBig) result = minBig;
    }
    if (max !== undefined && Number.isFinite(max)) {
      const maxBig = BigInt(Math.floor(max));
      if (result > maxBig) result = maxBig;
    }
    return result.toString();
  }

  const current = trimmed === '' ? 0 : Number(trimmed);
  if (!Number.isFinite(current)) return raw;

  let next = current + deltaSteps * effectiveStep;
  if (Number.isFinite(next)) {
    const precision = Math.min(
      10,
      Math.max(
        decimals(effectiveStep),
        decimals(trimmed),
        opts?.precision ?? 0,
      ),
    );
    next = Number(next.toFixed(precision));
    const min = opts?.min;
    const max = opts?.max;
    if (min !== undefined && Number.isFinite(min) && next < min) next = min;
    if (max !== undefined && Number.isFinite(max) && next > max) next = max;
  }
  if (Object.is(next, -0)) next = 0;
  return String(next);
}

export interface NumberScrubberOptions {
  readonly value?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly precision?: number;
  readonly integer?: boolean;
  readonly unit?: string;
  readonly disabled?: boolean;
  readonly armed?: boolean;
  readonly ariaLabel?: string;
  readonly onPreview?: (value: string) => void;
  readonly onCommit?: (value: string) => void;
  readonly onCancel?: () => void;
  readonly onSelect?: () => void;
}

export interface NumberScrubberHandle {
  readonly el: HTMLElement;
  setValue(value: string): void;
  setDisabled(disabled: boolean): void;
  setArmed(armed: boolean): void;
  focus(): void;
  dispose(): void;
}

const SCRUBBER_CSS = `
.tt-num {
  position: relative;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: 18px;
  min-width: 40px;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 0px);
  background: var(--tt-bg-sunken);
  font-family: var(--tt-font-mono);
  font-size: 11px;
  line-height: 16px;
  color: var(--tt-fg-bright);
  box-shadow: none;
  overflow: hidden;
  user-select: none;
}
.tt-num-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 0;
  background: var(--tt-hue-green-fill);
  pointer-events: none;
  box-shadow: none;
}
.tt-num-bar[hidden] {
  display: none;
}
.tt-num-handle {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 10px;
  height: 100%;
  cursor: ew-resize;
  box-shadow: none;
  border-right: 1px solid var(--tt-border);
  color: var(--tt-fg-muted);
}
.tt-num-handle::before {
  content: '';
  display: block;
  width: 2px;
  height: 8px;
  border-left: 1px solid currentColor;
  border-right: 1px solid currentColor;
  opacity: 0.6;
}
.tt-num-readout {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 4px;
  box-sizing: border-box;
  outline: none;
  cursor: text;
}
.tt-num.unarmed .tt-num-handle,
.tt-num.unarmed .tt-num-readout {
  cursor: pointer;
}
.tt-num-value {
  white-space: nowrap;
}
.tt-num-unit {
  margin-left: 2px;
  color: var(--tt-fg-muted);
  white-space: nowrap;
}
.tt-num-unit[hidden] {
  display: none;
}
.tt-num-edit {
  display: none;
  width: 100%;
  min-width: 0;
  height: 16px;
  padding: 0;
  margin: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
  box-shadow: none;
  box-sizing: border-box;
}
.tt-num.editing .tt-num-value,
.tt-num.editing .tt-num-unit {
  display: none;
}
.tt-num.editing .tt-num-edit {
  display: block;
}
.tt-num.disabled {
  color: var(--tt-fg-disabled);
}
.tt-num.disabled .tt-num-handle {
  cursor: default;
}
.tt-num.disabled .tt-num-readout {
  cursor: default;
}
.tt-num-readout:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

function parseFinite(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseClamped(raw: string, opts: StepNumberOptions): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const integerLike =
    opts.integer === true ||
    Math.abs(Number(trimmed)) > Number.MAX_SAFE_INTEGER ||
    /^-?\d{16,}$/.test(trimmed);
  if (integerLike && /^-?\d+$/.test(trimmed)) {
    let big = BigInt(trimmed);
    if (opts.min !== undefined && Number.isFinite(opts.min)) {
      const minBig = BigInt(Math.ceil(opts.min));
      if (big < minBig) big = minBig;
    }
    if (opts.max !== undefined && Number.isFinite(opts.max)) {
      const maxBig = BigInt(Math.floor(opts.max));
      if (big > maxBig) big = maxBig;
    }
    return big.toString();
  }
  let n = parseFinite(trimmed);
  if (n === null) return null;
  if (opts.integer === true) n = Math.round(n);
  if (opts.precision !== undefined && Number.isFinite(opts.precision)) {
    const precision = Math.max(0, Math.min(10, Math.trunc(opts.precision)));
    n = Number(n.toFixed(precision));
  }
  if (opts.min !== undefined && Number.isFinite(opts.min) && n < opts.min) {
    n = opts.min;
  }
  if (opts.max !== undefined && Number.isFinite(opts.max) && n > opts.max) {
    n = opts.max;
  }
  if (Object.is(n, -0)) n = 0;
  return String(n);
}

const injectedScrubberDocs = new WeakSet<Document>();

function ensureScrubberDocumentStyles(doc: Document | null | undefined): void {
  if (!doc || injectedScrubberDocs.has(doc)) return;
  const target = doc.head ?? doc.documentElement;
  if (!target || typeof doc.createElement !== 'function') return;
  if (typeof doc.querySelector === 'function' && doc.querySelector('style[data-tt-num-scrubber-styles]') !== null) {
    injectedScrubberDocs.add(doc);
    return;
  }
  const style = doc.createElement('style');
  style.setAttribute('data-tt-num-scrubber-styles', 'true');
  style.textContent = SCRUBBER_CSS;
  target.appendChild(style);
  injectedScrubberDocs.add(doc);
}

export function createNumberScrubberControl(
  opts: NumberScrubberOptions,
  injectDocumentStyles = true,
): NumberScrubberHandle {
  let value = opts.value ?? '';
  let disabled = opts.disabled === true;
  let armed = opts.armed !== false;
  let editing = false;
  let editStartValue = value;
  let dragging = false;
  let scrubbing = false;
  let suppressClick = false;
  let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startValue = value;
  let draft = value;
  let readoutPress: { pointerId: number; startX: number } | null = null;
  let pointerId = 0;
  let captureTarget: Element | null = null;

  const el = document.createElement('div');
  el.className = 'tt-num';

  if (injectDocumentStyles) {
    ensureScrubberDocumentStyles(el.ownerDocument ?? (typeof document !== 'undefined' ? document : null));
  }

  const bar = document.createElement('div');
  bar.className = 'tt-num-bar';

  const handleEl = document.createElement('div');
  handleEl.className = 'tt-num-handle';
  handleEl.setAttribute('aria-hidden', 'true');

  const readout = document.createElement('span');
  readout.className = 'tt-num-readout';
  readout.tabIndex = 0;

  const valueSpan = document.createElement('span');
  valueSpan.className = 'tt-num-value';

  const unitSpan = document.createElement('span');
  unitSpan.className = 'tt-num-unit';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tt-num-edit';
  input.setAttribute('data-tt-text-input', 'true');
  input.autocomplete = 'off';
  input.spellcheck = false;

  readout.append(valueSpan, unitSpan, input);
  el.append(bar, handleEl, readout);

  if (opts.ariaLabel !== undefined && opts.ariaLabel.length > 0) {
    readout.setAttribute('aria-label', opts.ariaLabel);
  }

  function currentStep(): number {
    const step = opts.step;
    return step !== undefined && Number.isFinite(step) && step > 0 ? step : 1;
  }

  function stepOptions(): StepNumberOptions {
    return {
      min: opts.min,
      max: opts.max,
      precision: opts.precision,
      integer: opts.integer,
    };
  }

  function numericOf(raw: string): number {
    const n = parseFinite(raw);
    return n ?? 0;
  }

  function updateDisplay(): void {
    valueSpan.textContent = value;
    const unit = opts.unit ?? '';
    unitSpan.textContent = unit;
    unitSpan.hidden = unit.length === 0;

    const min = opts.min;
    const max = opts.max;
    if (
      min !== undefined &&
      max !== undefined &&
      Number.isFinite(min) &&
      Number.isFinite(max) &&
      max > min
    ) {
      const pct = Math.min(
        100,
        Math.max(0, ((numericOf(value) - min) / (max - min)) * 100),
      );
      bar.hidden = false;
      bar.style.display = 'block';
      bar.style.width = `${pct}%`;
    } else {
      bar.hidden = true;
      bar.style.display = 'none';
      bar.style.width = '0%';
    }
  }

  function applyDisabled(): void {
    el.classList.toggle('disabled', disabled);
    if (disabled) {
      el.setAttribute('aria-disabled', 'true');
    } else {
      el.removeAttribute('aria-disabled');
    }
    readout.tabIndex = disabled ? -1 : 0;
  }

  function applyArmed(): void {
    el.classList.toggle('unarmed', !armed);
  }

  function notifySelect(): void {
    if (opts.onSelect !== undefined) {
      opts.onSelect();
    } else {
      el.dispatchEvent(new CustomEvent('tt-select', { bubbles: true, composed: true }));
    }
  }

  function clearSuppressClickTimer(): void {
    if (suppressClickTimer !== null) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
  }

  function resetSuppressClick(): void {
    suppressClick = false;
    clearSuppressClickTimer();
  }

  function armSuppressClick(): void {
    suppressClick = true;
    clearSuppressClickTimer();
    suppressClickTimer = setTimeout(() => {
      suppressClick = false;
      suppressClickTimer = null;
    }, 0);
  }

  function enterEdit(): void {
    if (disabled || editing) return;
    editing = true;
    editStartValue = value;
    input.value = value;
    el.classList.add('editing');
    input.focus();
    input.select();
  }

  function exitEdit(refocus: boolean): void {
    const hadFocus = typeof document !== 'undefined' && document.activeElement === input;
    editing = false;
    resetSuppressClick();
    el.classList.remove('editing');
    if (hadFocus) {
      input.blur();
    }
    if (refocus && !disabled) {
      readout.focus();
    }
  }

  function commitEdited(refocus: boolean): void {
    if (!editing) return;
    const start = editStartValue;
    const normalized = parseClamped(input.value, stepOptions());
    exitEdit(refocus);
    if (normalized === null) {
      value = start;
      updateDisplay();
      return;
    }
    value = normalized;
    updateDisplay();
    if (normalized !== start) {
      opts.onCommit?.(normalized);
    }
  }

  function cancelEdited(): void {
    if (!editing) return;
    const start = editStartValue;
    exitEdit(true);
    value = start;
    updateDisplay();
    opts.onCancel?.();
  }

  function onInputKeyDown(event: KeyboardEvent): void {
    if (!editing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      commitEdited(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEdited();
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      const direction = event.key === 'ArrowUp' ? 1 : -1;
      const multiplier = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
      const trimmedInput = input.value.trim();
      const isValidNum =
        parseFinite(trimmedInput) !== null || /^-?\d+$/.test(trimmedInput);
      const base = isValidNum ? input.value : editStartValue;
      const next = stepNumberString(
        base,
        direction * multiplier,
        currentStep(),
        stepOptions(),
      );
      input.value = next;
      input.select();
    }
  }

  function onInputBlur(): void {
    if (!editing) return;
    commitEdited(false);
  }

  function onInputPointerDown(event: Event): void {
    event.stopPropagation();
  }

  function onInputClick(event: Event): void {
    event.stopPropagation();
  }

  function removeDragListeners(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('keydown', onDragKeyDown, true);
  }

  function removeReadoutPressListeners(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointerup', onReadoutPressUp);
    window.removeEventListener('pointercancel', onReadoutPressCancel);
  }

  function clearReadoutPress(): void {
    if (readoutPress === null) return;
    readoutPress = null;
    removeReadoutPressListeners();
  }

  function releaseCapture(): void {
    if (captureTarget !== null) {
      try {
        captureTarget.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore capture errors from synthetic events.
      }
      captureTarget = null;
    }
  }

  function endDrag(): void {
    removeDragListeners();
    releaseCapture();
    dragging = false;
    scrubbing = false;
    pointerId = 0;
  }

  function cancelDrag(): void {
    if (!dragging) return;
    const wasScrubbing = scrubbing;
    endDrag();
    value = startValue;
    updateDisplay();
    armSuppressClick();
    if (wasScrubbing) {
      opts.onPreview?.(startValue);
      opts.onCancel?.();
    }
  }

  function onDragKeyDown(event: KeyboardEvent): void {
    if (!dragging) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
    }
  }

  function onReadoutPressUp(event: PointerEvent): void {
    if (readoutPress === null) return;
    if ((event.pointerId ?? 0) !== readoutPress.pointerId) return;
    const dx = Math.abs(event.clientX - readoutPress.startX);
    clearReadoutPress();
    if (dx <= 3) {
      resetSuppressClick();
      enterEdit();
    } else {
      armSuppressClick();
    }
  }

  function onReadoutPressCancel(): void {
    clearReadoutPress();
  }

  function onPointerDown(event: PointerEvent): void {
    if (disabled || editing) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target === input) return;
    const target = event.target;
    const fromHandle = target instanceof Node ? handleEl.contains(target) : false;
    const fromReadoutTarget = target instanceof Node ? readout.contains(target) : false;
    if (!armed) {
      if (fromReadoutTarget) {
        armSuppressClick();
      }
      notifySelect();
      return;
    }
    if (fromHandle) {
      resetSuppressClick();
      dragging = true;
      scrubbing = false;
      pointerId = event.pointerId ?? 0;
      startX = event.clientX;
      startValue = value;
      draft = value;
      captureTarget = target instanceof Element ? target : el;
      try {
        captureTarget.setPointerCapture?.(pointerId);
      } catch {
        // Ignore capture errors from synthetic events.
      }
      event.preventDefault();
      if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerCancel);
        window.addEventListener('keydown', onDragKeyDown, true);
      }
      return;
    }
    if (fromReadoutTarget) {
      resetSuppressClick();
      clearReadoutPress();
      readoutPress = { pointerId: event.pointerId ?? 0, startX: event.clientX };
      if (typeof window !== 'undefined') {
        window.addEventListener('pointerup', onReadoutPressUp);
        window.addEventListener('pointercancel', onReadoutPressCancel);
      }
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (!dragging) return;
    if ((event.pointerId ?? 0) !== pointerId) return;
    const dx = event.clientX - startX;
    if (!scrubbing && Math.abs(dx) > 3) {
      scrubbing = true;
    }
    if (!scrubbing) return;
    const multiplier = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
    const deltaSteps = Math.trunc(dx / 4) * multiplier;
    const next = stepNumberString(
      startValue,
      deltaSteps,
      currentStep(),
      stepOptions(),
    );
    if (next !== draft) {
      draft = next;
      value = next;
      updateDisplay();
      opts.onPreview?.(next);
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (!dragging) return;
    if ((event.pointerId ?? 0) !== pointerId) return;
    if (scrubbing) {
      const finalDraft = draft;
      const changed = finalDraft !== startValue;
      endDrag();
      resetSuppressClick();
      value = finalDraft;
      updateDisplay();
      if (changed) {
        opts.onCommit?.(finalDraft);
      }
    } else {
      endDrag();
      resetSuppressClick();
    }
  }

  function onPointerCancel(): void {
    if (!dragging) return;
    cancelDrag();
  }

  function onReadoutClick(): void {
    if (suppressClick) {
      resetSuppressClick();
      return;
    }
    if (editing || disabled) return;
    if (!armed) {
      notifySelect();
      return;
    }
    enterEdit();
  }

  function onReadoutKeyDown(event: KeyboardEvent): void {
    if (editing || disabled) return;
    if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      event.stopPropagation();
      if (!armed) {
        notifySelect();
      } else {
        enterEdit();
      }
    }
  }

  function setValue(next: string): void {
    value = next;
    if (!dragging && !editing) {
      updateDisplay();
    } else if (!dragging && editing) {
      editStartValue = next;
      input.value = next;
      valueSpan.textContent = next;
    }
  }

  function setDisabled(next: boolean): void {
    if (disabled === next) return;
    disabled = next;
    if (disabled) {
      if (dragging) cancelDrag();
      if (editing) cancelEdited();
    }
    applyDisabled();
    updateDisplay();
  }

  function setArmed(next: boolean): void {
    armed = next;
    applyArmed();
    resetSuppressClick();
    if (!armed) {
      clearReadoutPress();
      if (dragging) cancelDrag();
      if (editing) cancelEdited();
    }
  }

  function focus(): void {
    if (disabled) return;
    readout.focus();
  }

  function dispose(): void {
    clearReadoutPress();
    resetSuppressClick();
    endDrag();
    editing = false;
    el.classList.remove('editing');
    el.removeEventListener('pointerdown', onPointerDown);
    readout.removeEventListener('click', onReadoutClick);
    readout.removeEventListener('keydown', onReadoutKeyDown);
    input.removeEventListener('keydown', onInputKeyDown);
    input.removeEventListener('blur', onInputBlur);
    input.removeEventListener('pointerdown', onInputPointerDown);
    input.removeEventListener('click', onInputClick);
  }

  el.addEventListener('pointerdown', onPointerDown);
  readout.addEventListener('click', onReadoutClick);
  readout.addEventListener('keydown', onReadoutKeyDown);
  input.addEventListener('keydown', onInputKeyDown);
  input.addEventListener('blur', onInputBlur);
  input.addEventListener('pointerdown', onInputPointerDown);
  input.addEventListener('click', onInputClick);

  applyArmed();
  applyDisabled();
  updateDisplay();

  return { el, setValue, setDisabled, setArmed, focus, dispose };
}

const NUMBER_INPUT_CSS = `
:host {
  display: inline-flex;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
${SCRUBBER_CSS}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

let numberInputSheet: CSSStyleSheet | null = null;

function attachNumberInputStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (numberInputSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(NUMBER_INPUT_CSS);
        numberInputSheet = created;
      }
      root.adoptedStyleSheets = [numberInputSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = NUMBER_INPUT_CSS;
  root.appendChild(style);
}

interface TtNumberInputDetail {
  readonly value: string;
}

function parseOptionalNumber(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

export class TtNumberInputElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'value',
    'min',
    'max',
    'step',
    'precision',
    'integer',
    'unit',
    'disabled',
    'armed',
    'aria-label',
  ] as const;

  private readonly _root: ShadowRoot;
  private _handle!: NumberScrubberHandle;
  private _value: string;

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachNumberInputStyles(this._root);
    this._value = this.getAttribute('value') ?? '';
    this._handle = this.createControl();
    this._root.appendChild(this._handle.el);
  }

  get value(): string {
    return this._value;
  }

  set value(value: string) {
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
    } else {
      this._value = value;
      this._handle.setValue(value);
    }
  }

  get numericValue(): number {
    const trimmed = this._value.trim();
    if (trimmed === '') return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : 0;
  }

  set numericValue(value: number) {
    if (!Number.isFinite(value)) return;
    this.value = String(value);
  }

  get min(): number | undefined {
    return parseOptionalNumber(this.getAttribute('min'));
  }

  set min(value: number | undefined) {
    if (value === undefined || !Number.isFinite(value)) {
      this.removeAttribute('min');
    } else {
      this.setAttribute('min', String(value));
    }
  }

  get max(): number | undefined {
    return parseOptionalNumber(this.getAttribute('max'));
  }

  set max(value: number | undefined) {
    if (value === undefined || !Number.isFinite(value)) {
      this.removeAttribute('max');
    } else {
      this.setAttribute('max', String(value));
    }
  }

  get step(): number {
    const raw = this.getAttribute('step');
    if (raw === null) return 1;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  set step(value: number) {
    if (Number.isFinite(value) && value > 0) {
      this.setAttribute('step', String(value));
    } else {
      this.removeAttribute('step');
    }
  }

  get precision(): number | undefined {
    return parseOptionalNumber(this.getAttribute('precision'));
  }

  set precision(value: number | undefined) {
    if (value === undefined || !Number.isFinite(value)) {
      this.removeAttribute('precision');
    } else {
      this.setAttribute('precision', String(value));
    }
  }

  get integer(): boolean {
    return this.hasAttribute('integer');
  }

  set integer(value: boolean) {
    if (value) {
      this.setAttribute('integer', '');
    } else {
      this.removeAttribute('integer');
    }
  }

  get unit(): string {
    return this.getAttribute('unit') ?? '';
  }

  set unit(value: string) {
    if (value.length > 0) {
      this.setAttribute('unit', value);
    } else {
      this.removeAttribute('unit');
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

  get armed(): boolean {
    return this.getAttribute('armed') !== 'false';
  }

  set armed(value: boolean) {
    if (value) {
      this.removeAttribute('armed');
    } else {
      this.setAttribute('armed', 'false');
    }
    this._handle?.setArmed(this.armed);
  }

  attributeChangedCallback(
    name: string,
    _oldValue: string | null,
    newValue: string | null,
  ): void {
    if (!this._handle) return;
    if (name === 'value') {
      const next = newValue ?? '';
      if (next !== this._value) {
        this._value = next;
        this._handle.setValue(next);
      }
      return;
    }
    if (name === 'disabled') {
      this._handle.setDisabled(this.disabled);
      return;
    }
    if (name === 'armed') {
      this._handle.setArmed(this.armed);
      return;
    }
    this.rebuildControl();
  }

  connectedCallback(): void {
    if (!this._handle) {
      this._handle = this.createControl();
      this._root.appendChild(this._handle.el);
      this._handle.setArmed(this.armed);
      return;
    }
    if (this._handle.el.parentNode !== this._root) {
      this._handle = this.createControl();
      this._root.appendChild(this._handle.el);
      this._handle.setArmed(this.armed);
      return;
    }
    this._handle.setValue(this._value);
    this._handle.setDisabled(this.disabled);
    this._handle.setArmed(this.armed);
  }

  disconnectedCallback(): void {
    if (this._handle) {
      this._handle.dispose();
      this._handle.el.remove();
    }
  }

  private createControl(): NumberScrubberHandle {
    return createNumberScrubberControl({
      value: this._value,
      min: this.min,
      max: this.max,
      step: this.step,
      precision: this.precision,
      integer: this.integer,
      unit: this.unit,
      disabled: this.disabled,
      armed: this.armed,
      ariaLabel: this.getAttribute('aria-label') ?? undefined,
      onPreview: (value: string): void => {
        this.dispatchEvent(
          new CustomEvent<TtNumberInputDetail>('tt-input', {
            bubbles: true,
            composed: true,
            detail: { value },
          }),
        );
      },
      onCommit: (value: string): void => {
        this.commitValue(value);
      },
      onCancel: (): void => {},
      onSelect: (): void => {
        this.dispatchEvent(
          new CustomEvent('tt-select', { bubbles: true, composed: true }),
        );
      },
    }, false);
  }

  private rebuildControl(): void {
    const old = this._handle;
    const active = this._root.activeElement;
    const hadFocus = active === old.el || (active !== null && old.el.contains(active));
    old.dispose();
    old.el.remove();
    this._handle = this.createControl();
    this._root.appendChild(this._handle.el);
    if (hadFocus) {
      this._handle.focus();
    }
  }

  private commitValue(value: string): void {
    this._value = value;
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
    }
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtNumberInputDetail>('tt-change', {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
  }
}
