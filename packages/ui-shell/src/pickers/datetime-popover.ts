import type { Disposer } from '@typetree/kernel';
import type {
  OverlayPortalManager,
  PortalAnchor,
  PortalHandle,
  PortalLayer,
} from '../contracts.js';
import type { PopoverPlacement } from '../elements/tt-popover.js';
import { TtSegmentedElement } from '../elements/tt-toggle.js';
import { renderIconSvg } from '../tokens/icons.js';

export type DateTimeMode = 'datetime' | 'date' | 'time';
export type DateTimeZone = 'utc' | 'local';

export interface ParsedIsoDateTime {
  readonly kind: DateTimeMode;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
  readonly hasSeconds: boolean;
  readonly hasMilliseconds: boolean;
  readonly fractionalDigits: string;
  readonly tzOffsetMinutes: number | null;
  readonly isUtc: boolean;
  readonly epochMs: number;
}

export interface FormatIsoOptions {
  readonly zone?: DateTimeZone;
  readonly mode?: DateTimeMode;
  readonly preserveOffset?: boolean;
}

const DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|z|[+-]\d{2}:\d{2})?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;

function pad2(value: number): string {
  return String(Math.trunc(Math.abs(value))).padStart(2, '0');
}

function pad4(value: number): string {
  const abs = Math.trunc(Math.abs(value));
  const text = String(abs).padStart(4, '0');
  return value < 0 ? `-${text}` : text;
}

function parseFractionMillis(fractionalDigits: string): number {
  if (fractionalDigits.length === 0) return 0;
  const millis = Number(fractionalDigits.slice(0, 3).padEnd(3, '0'));
  return Number.isFinite(millis) ? millis : 0;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) return 0;
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  const maxDay = daysInMonth(year, month);
  return day >= 1 && day <= maxDay;
}

function isValidTime(hour: number, minute: number, second: number): boolean {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

function parseGroupInt(match: RegExpExecArray, index: number): number | null {
  const raw = match[index];
  if (raw === undefined) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : null;
}

export function parseIsoDateTime(raw: string): ParsedIsoDateTime | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const dtMatch = DATETIME_RE.exec(trimmed);
  if (dtMatch !== null) {
    const year = parseGroupInt(dtMatch, 1);
    const month = parseGroupInt(dtMatch, 2);
    const day = parseGroupInt(dtMatch, 3);
    const hour = parseGroupInt(dtMatch, 4);
    const minute = parseGroupInt(dtMatch, 5);
    const hasSeconds = dtMatch[6] !== undefined;
    const second = hasSeconds ? parseGroupInt(dtMatch, 6) : 0;
    if (
      year === null ||
      month === null ||
      day === null ||
      hour === null ||
      minute === null ||
      second === null
    ) {
      return null;
    }
    if (!isValidCalendarDate(year, month, day)) return null;
    if (!isValidTime(hour, minute, second)) return null;

    const fractionalDigits = dtMatch[7] ?? '';
    const millisecond = parseFractionMillis(fractionalDigits);
    const hasMilliseconds = fractionalDigits.length > 0;

    let tzOffsetMinutes: number | null = null;
    let isUtc = false;
    const tzToken = dtMatch[8];
    if (tzToken !== undefined) {
      if (tzToken === 'Z' || tzToken === 'z') {
        tzOffsetMinutes = 0;
        isUtc = true;
      } else {
        const sign = tzToken.charAt(0) === '-' ? -1 : 1;
        const offsetHours = Number(tzToken.slice(1, 3));
        const offsetMinutes = Number(tzToken.slice(4, 6));
        if (
          !Number.isFinite(offsetHours) ||
          !Number.isFinite(offsetMinutes) ||
          offsetHours < 0 ||
          offsetHours > 23 ||
          offsetMinutes < 0 ||
          offsetMinutes > 59
        ) {
          return null;
        }
        const magnitude = offsetHours * 60 + offsetMinutes;
        const signed = sign < 0 && magnitude !== 0 ? -magnitude : magnitude;
        tzOffsetMinutes = signed === 0 ? 0 : signed;
        isUtc = false;
      }
    }

    const epochMs =
      tzOffsetMinutes !== null
        ? Date.UTC(year, month - 1, day, hour, minute, second, millisecond) -
          tzOffsetMinutes * 60_000
        : new Date(year, month - 1, day, hour, minute, second, millisecond).getTime();

    return {
      kind: 'datetime',
      year,
      month,
      day,
      hour,
      minute,
      second,
      millisecond,
      hasSeconds,
      hasMilliseconds,
      fractionalDigits,
      tzOffsetMinutes,
      isUtc,
      epochMs,
    };
  }

  const dateMatch = DATE_RE.exec(trimmed);
  if (dateMatch !== null) {
    const year = parseGroupInt(dateMatch, 1);
    const month = parseGroupInt(dateMatch, 2);
    const day = parseGroupInt(dateMatch, 3);
    if (year === null || month === null || day === null) return null;
    if (!isValidCalendarDate(year, month, day)) return null;
    return {
      kind: 'date',
      year,
      month,
      day,
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
      hasSeconds: false,
      hasMilliseconds: false,
      fractionalDigits: '',
      tzOffsetMinutes: null,
      isUtc: false,
      epochMs: Date.UTC(year, month - 1, day),
    };
  }

  const timeMatch = TIME_RE.exec(trimmed);
  if (timeMatch !== null) {
    const hour = parseGroupInt(timeMatch, 1);
    const minute = parseGroupInt(timeMatch, 2);
    const hasSeconds = timeMatch[3] !== undefined;
    const second = hasSeconds ? parseGroupInt(timeMatch, 3) : 0;
    if (hour === null || minute === null || second === null) return null;
    if (!isValidTime(hour, minute, second)) return null;
    const fractionalDigits = timeMatch[4] ?? '';
    const millisecond = parseFractionMillis(fractionalDigits);
    const hasMilliseconds = fractionalDigits.length > 0;
    return {
      kind: 'time',
      year: 0,
      month: 0,
      day: 0,
      hour,
      minute,
      second,
      millisecond,
      hasSeconds,
      hasMilliseconds,
      fractionalDigits,
      tzOffsetMinutes: null,
      isUtc: false,
      epochMs: ((hour * 60 + minute) * 60 + second) * 1000 + millisecond,
    };
  }

  return null;
}

export function convertDateTimeZone(
  parsed: ParsedIsoDateTime,
  targetZone: DateTimeZone,
): ParsedIsoDateTime {
  const date = new Date(parsed.epochMs);
  if (targetZone === 'utc') {
    return {
      kind: parsed.kind,
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: parsed.second,
      millisecond: parsed.millisecond,
      hasSeconds: parsed.hasSeconds,
      hasMilliseconds: parsed.hasMilliseconds,
      fractionalDigits: parsed.fractionalDigits,
      tzOffsetMinutes: 0,
      isUtc: true,
      epochMs: parsed.epochMs,
    };
  }
  const offset = -date.getTimezoneOffset();
  return {
    kind: parsed.kind,
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    second: parsed.second,
    millisecond: parsed.millisecond,
    hasSeconds: parsed.hasSeconds,
    hasMilliseconds: parsed.hasMilliseconds,
    fractionalDigits: parsed.fractionalDigits,
    tzOffsetMinutes: offset === 0 ? 0 : offset,
    isUtc: false,
    epochMs: parsed.epochMs,
  };
}

export function formatIsoDateTime(
  value: ParsedIsoDateTime,
  opts?: FormatIsoOptions,
): string {
  const mode = opts?.mode ?? value.kind;
  let target = value;
  if (opts?.zone !== undefined && value.kind === 'datetime') {
    target = convertDateTimeZone(value, opts.zone);
  }

  const datePart = `${pad4(target.year)}-${pad2(target.month)}-${pad2(target.day)}`;
  if (mode === 'date') return datePart;

  const includeSeconds =
    target.hasSeconds ||
    target.second > 0 ||
    target.millisecond > 0 ||
    value.kind === 'datetime' ||
    mode === 'datetime';
  const includeFraction = target.hasMilliseconds || target.millisecond > 0;
  const fractionText = includeFraction
    ? `.${target.fractionalDigits || String(target.millisecond).padStart(3, '0')}`
    : '';
  const timePart =
    `${pad2(target.hour)}:${pad2(target.minute)}` +
    (includeSeconds ? `:${pad2(target.second)}` : '') +
    fractionText;

  if (mode === 'time') return timePart;

  let suffix = '';
  if (target.isUtc && target.tzOffsetMinutes === 0) {
    suffix = 'Z';
  } else if (target.tzOffsetMinutes !== null) {
    const tz = target.tzOffsetMinutes;
    const abs = Math.abs(tz);
    suffix = `${tz < 0 ? '-' : '+'}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
  }

  return `${datePart}T${timePart}${suffix}`;
}

export interface DateTimePickerPopoverOptions {
  readonly id?: string;
  readonly anchor: PortalAnchor;
  readonly value?: string;
  readonly mode?: DateTimeMode;
  readonly layer?: PortalLayer;
  readonly preferredPlacement?: PopoverPlacement;
  readonly parentPortalId?: string;
  readonly restoreFocusEl?: HTMLElement | null;
  readonly subscribeCamera?: (cb: () => void) => Disposer;
  readonly onPreview?: (formatted: string, parsed: ParsedIsoDateTime) => void;
  readonly onCommit?: (formatted: string, parsed: ParsedIsoDateTime) => void;
  readonly onCancel?: () => void;
}

const MONTH_LABELS: readonly string[] = Object.freeze([
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]);

const WEEKDAY_LABELS: readonly string[] = Object.freeze([
  'Su',
  'Mo',
  'Tu',
  'We',
  'Th',
  'Fr',
  'Sa',
]);

const DATETIME_POPOVER_CSS = `
.tt-datetime-popover {
  width: 236px;
  box-sizing: border-box;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: 1px solid var(--tt-border-strong);
  border-radius: var(--tt-radius, 2px);
  background: var(--tt-bg-elevated);
  color: var(--tt-fg);
  box-shadow: none;
  font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
  font-size: 11px;
  line-height: 1;
}
.tt-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.iso-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.iso-input {
  width: 100%;
  height: 24px;
  box-sizing: border-box;
  margin: 0;
  padding: 0 5px;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 11px;
  line-height: 22px;
  color: var(--tt-fg-bright);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  appearance: none;
}
.iso-input:hover {
  border-color: var(--tt-border-strong);
}
.iso-input:focus,
.iso-input:focus-visible {
  border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.iso-input.invalid,
.iso-input[aria-invalid="true"] {
  border-color: var(--tt-hue-red-stroke);
}
.iso-input.invalid:focus,
.iso-input[aria-invalid="true"]:focus {
  border-color: var(--tt-hue-red-stroke);
  outline-color: var(--tt-hue-red-stroke);
}
.validation-message {
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 10px;
  line-height: 1.2;
  color: var(--tt-hue-red-fg);
}
.validation-message[hidden] {
  display: none;
}
.calendar-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.calendar-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.calendar-body[hidden],
.month-year-view[hidden] {
  display: none;
}
.cal-header {
  display: grid;
  grid-template-columns: 22px 22px 1fr 22px 22px;
  align-items: center;
  gap: 2px;
}
.nav-button,
.month-year-toggle,
.month-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  height: 22px;
  margin: 0;
  padding: 0;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 11px;
  font-weight: 400;
  line-height: 1;
  color: var(--tt-fg);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
  appearance: none;
}
.nav-button:hover,
.month-year-toggle:hover,
.month-cell:hover {
  background: var(--tt-bg-hover);
  border-color: var(--tt-border-strong);
  color: var(--tt-fg-bright);
}
.nav-button:focus-visible,
.month-year-toggle:focus-visible,
.month-cell:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.nav-button svg,
.month-year-toggle svg {
  display: block;
  width: 12px;
  height: 12px;
}
.month-year-toggle {
  width: 100%;
  font-weight: 500;
  color: var(--tt-fg-bright);
}
.weekday-row {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 1px;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 10px;
  line-height: 14px;
  color: var(--tt-fg-muted);
  text-align: center;
  user-select: none;
}
.weekday-cell {
  display: block;
  text-align: center;
}
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 1px;
  box-shadow: none;
  outline: none;
}
.calendar-grid:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: 1px;
}
.day-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 100%;
  height: 24px;
  margin: 0;
  padding: 0;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 10px;
  font-weight: 400;
  line-height: 1;
  color: var(--tt-fg);
  background: none;
  border: 1px solid transparent;
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
  appearance: none;
}
.day-cell:hover {
  background: var(--tt-bg-hover);
  border-color: var(--tt-border-strong);
  color: var(--tt-fg-bright);
}
.day-cell[data-outside-month="true"] {
  color: var(--tt-fg-disabled);
}
.day-cell[data-outside-month="true"]:hover {
  color: var(--tt-fg-muted);
}
.day-cell[data-today="true"] {
  border-color: var(--tt-hue-amber-stroke);
}
.day-cell[data-selected="true"] {
  background: var(--tt-selection-fill);
  border-color: var(--tt-selection);
  color: var(--tt-fg-bright);
}
.day-cell:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.month-year-view {
  display: flex;
  flex-direction: column;
  gap: 4px;
  box-shadow: none;
}
.month-year-header {
  display: grid;
  grid-template-columns: 22px 1fr 22px;
  align-items: center;
  gap: 2px;
}
.year-label {
  display: block;
  text-align: center;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 11px;
  font-weight: 500;
  color: var(--tt-fg-bright);
}
.month-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 3px;
}
.month-cell {
  width: 100%;
  font-size: 10px;
}
.month-cell[data-selected-month="true"] {
  background: var(--tt-selection-fill);
  border-color: var(--tt-selection);
  color: var(--tt-fg-bright);
}
.time-row {
  display: flex;
  align-items: center;
  gap: 3px;
  box-shadow: none;
}
.time-input {
  width: 30px;
  height: 22px;
  box-sizing: border-box;
  margin: 0;
  padding: 0 2px;
  text-align: center;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 11px;
  line-height: 20px;
  color: var(--tt-fg-bright);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  appearance: none;
}
.time-input:hover {
  border-color: var(--tt-border-strong);
}
.time-input:focus,
.time-input:focus-visible {
  border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.time-sep {
  display: block;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 11px;
  color: var(--tt-fg-muted);
}
.tz-slot {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
}
.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  box-shadow: none;
}
.footer-left,
.footer-right {
  display: flex;
  align-items: center;
  gap: 4px;
}
.action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  height: 22px;
  margin: 0;
  padding: 0 7px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 400;
  line-height: 1;
  white-space: nowrap;
  color: var(--tt-fg);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  outline: none;
  cursor: pointer;
  appearance: none;
}
.action:hover:not(:disabled) {
  background: var(--tt-bg-hover);
  border-color: var(--tt-border-strong);
  color: var(--tt-fg-bright);
}
.action:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.action:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
.action-primary {
  background: var(--tt-hue-blue-fill);
  border-color: var(--tt-hue-blue-stroke);
  color: var(--tt-fg-bright);
}
.action-primary:hover:not(:disabled) {
  background: var(--tt-selection-fill);
  border-color: var(--tt-cursor-accent);
  color: var(--tt-fg-bright);
}
`;

const injectedStyleByDocument = new WeakMap<Document, HTMLStyleElement>();

function resolveDocument(opts: DateTimePickerPopoverOptions): Document | null {
  if (opts.anchor.kind === 'dom') {
    const owner = opts.anchor.el.ownerDocument;
    if (owner !== null && owner !== undefined) return owner;
  } else if (opts.anchor.kind === 'world') {
    const owner = opts.anchor.host.ownerDocument;
    if (owner !== null && owner !== undefined) return owner;
  }
  const restoreOwner = opts.restoreFocusEl?.ownerDocument;
  if (restoreOwner !== null && restoreOwner !== undefined) return restoreOwner;
  const globalDoc = (globalThis as { document?: Document }).document;
  return globalDoc ?? null;
}

function injectDateTimePopoverStyles(doc: Document): void {
  let existing: HTMLStyleElement | null = null;
  try {
    if (typeof doc.querySelector === 'function') {
      existing = doc.querySelector(
        'style[data-tt-datetime-popover-styles]',
      ) as HTMLStyleElement | null;
    }
  } catch {
    existing = null;
  }
  if (existing === null) {
    const cached = injectedStyleByDocument.get(doc);
    if (cached !== undefined) {
      const parent = (cached as unknown as { parentNode?: Node | null }).parentNode;
      if (parent !== null || typeof doc.querySelector !== 'function') {
        existing = cached;
      }
    }
  }
  if (existing !== null) {
    injectedStyleByDocument.set(doc, existing);
    return;
  }
  const style = doc.createElement('style');
  style.setAttribute('data-tt-datetime-popover-styles', 'true');
  style.textContent = DATETIME_POPOVER_CSS;
  const parent = doc.head ?? doc.documentElement;
  if (parent !== null && parent !== undefined) {
    parent.appendChild(style);
  }
  injectedStyleByDocument.set(doc, style);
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

function setHidden(el: HTMLElement, hidden: boolean): void {
  try {
    (el as unknown as { hidden: boolean }).hidden = hidden;
  } catch {
    // Ignore read-only mock properties.
  }
  if (hidden) {
    el.setAttribute('hidden', '');
  } else {
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute('hidden');
    }
  }
}

function setDisabled(el: HTMLElement, disabled: boolean): void {
  try {
    (el as unknown as { disabled: boolean }).disabled = disabled;
  } catch {
    // Ignore read-only mock properties.
  }
  if (disabled) {
    el.setAttribute('disabled', '');
  } else if (typeof el.removeAttribute === 'function') {
    el.removeAttribute('disabled');
  }
}

function clearChildren(el: HTMLElement): void {
  while (el.firstChild !== null && el.firstChild !== undefined) {
    el.removeChild(el.firstChild);
  }
}

function ensureSegmentedElementDefined(): void {
  const registry = (
    globalThis as { customElements?: CustomElementRegistry }
  ).customElements;
  if (registry === undefined || registry === null) return;
  try {
    if (
      typeof registry.get === 'function' &&
      registry.get('tt-segmented') !== undefined
    ) {
      return;
    }
    if (typeof registry.define === 'function') {
      registry.define('tt-segmented', TtSegmentedElement);
    }
  } catch {
    // A mock or partially supported registry may reject custom definitions.
  }
}

function localOffsetMinutes(date: Date): number {
  const offset = -date.getTimezoneOffset();
  return offset === 0 ? 0 : offset;
}

function recomputeEpoch(next: ParsedIsoDateTime): ParsedIsoDateTime {
  let epochMs: number;
  if (next.kind === 'time') {
    epochMs =
      ((next.hour * 60 + next.minute) * 60 + next.second) * 1000 +
      next.millisecond;
  } else if (next.kind === 'date') {
    epochMs = Date.UTC(next.year, next.month - 1, next.day);
  } else if (next.tzOffsetMinutes !== null) {
    epochMs =
      Date.UTC(
        next.year,
        next.month - 1,
        next.day,
        next.hour,
        next.minute,
        next.second,
        next.millisecond,
      ) -
      next.tzOffsetMinutes * 60_000;
  } else {
    epochMs = new Date(
      next.year,
      next.month - 1,
      next.day,
      next.hour,
      next.minute,
      next.second,
      next.millisecond,
    ).getTime();
  }
  return { ...next, epochMs };
}

function createDefaultDraft(mode: DateTimeMode): ParsedIsoDateTime {
  const now = new Date();
  if (mode === 'date') {
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const day = now.getDate();
    return {
      kind: 'date',
      year,
      month,
      day,
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
      hasSeconds: false,
      hasMilliseconds: false,
      fractionalDigits: '',
      tzOffsetMinutes: null,
      isUtc: false,
      epochMs: Date.UTC(year, month - 1, day),
    };
  }
  if (mode === 'time') {
    const hour = now.getHours();
    const minute = now.getMinutes();
    const second = now.getSeconds();
    return {
      kind: 'time',
      year: 0,
      month: 0,
      day: 0,
      hour,
      minute,
      second,
      millisecond: 0,
      hasSeconds: true,
      hasMilliseconds: false,
      fractionalDigits: '',
      tzOffsetMinutes: null,
      isUtc: false,
      epochMs: ((hour * 60 + minute) * 60 + second) * 1000,
    };
  }
  const offset = localOffsetMinutes(now);
  const base: ParsedIsoDateTime = {
    kind: 'datetime',
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    hour: now.getHours(),
    minute: now.getMinutes(),
    second: now.getSeconds(),
    millisecond: 0,
    hasSeconds: true,
    hasMilliseconds: false,
    fractionalDigits: '',
    tzOffsetMinutes: offset,
    isUtc: false,
    epochMs: 0,
  };
  return recomputeEpoch(base);
}

function normalizeDraftForMode(
  parsed: ParsedIsoDateTime,
  mode: DateTimeMode,
): ParsedIsoDateTime {
  if (parsed.kind === mode) return parsed;
  const now = new Date();

  if (mode === 'date') {
    const year =
      parsed.kind === 'time' ? now.getFullYear() : parsed.year;
    const month =
      parsed.kind === 'time' ? now.getMonth() + 1 : parsed.month;
    const day = parsed.kind === 'time' ? now.getDate() : parsed.day;
    return {
      kind: 'date',
      year,
      month,
      day,
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
      hasSeconds: false,
      hasMilliseconds: false,
      fractionalDigits: '',
      tzOffsetMinutes: null,
      isUtc: false,
      epochMs: Date.UTC(year, month - 1, day),
    };
  }

  if (mode === 'time') {
    return {
      kind: 'time',
      year: 0,
      month: 0,
      day: 0,
      hour: parsed.hour,
      minute: parsed.minute,
      second: parsed.second,
      millisecond: parsed.millisecond,
      hasSeconds: parsed.hasSeconds,
      hasMilliseconds: parsed.hasMilliseconds,
      fractionalDigits: parsed.fractionalDigits,
      tzOffsetMinutes: null,
      isUtc: false,
      epochMs:
        ((parsed.hour * 60 + parsed.minute) * 60 + parsed.second) * 1000 +
        parsed.millisecond,
    };
  }

  if (parsed.kind === 'date') {
    return recomputeEpoch({
      kind: 'datetime',
      year: parsed.year,
      month: parsed.month,
      day: parsed.day,
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
      hasSeconds: parsed.hasSeconds,
      hasMilliseconds: parsed.hasMilliseconds,
      fractionalDigits: parsed.fractionalDigits,
      tzOffsetMinutes: null,
      isUtc: false,
      epochMs: 0,
    });
  }

  return recomputeEpoch({
    kind: 'datetime',
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    hour: parsed.hour,
    minute: parsed.minute,
    second: parsed.second,
    millisecond: parsed.millisecond,
    hasSeconds: parsed.hasSeconds,
    hasMilliseconds: parsed.hasMilliseconds,
    fractionalDigits: parsed.fractionalDigits,
    tzOffsetMinutes: parsed.tzOffsetMinutes,
    isUtc: parsed.isUtc,
    epochMs: 0,
  });
}

interface CalendarDateFields {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function makeUtcDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function getTodayFields(): CalendarDateFields {
  const now = new Date();
  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  };
}

function clampYear(year: number): number {
  if (!Number.isFinite(year)) return 1970;
  if (year < 0) return 0;
  if (year > 9999) return 9999;
  return Math.trunc(year);
}

function monthLabel(month: number): string {
  return MONTH_LABELS[month - 1] ?? String(month);
}

let datetimePopoverSequence = 0;

export function openDateTimePickerPopover(
  portal: OverlayPortalManager,
  opts: DateTimePickerPopoverOptions,
): PortalHandle {
  const mode: DateTimeMode = opts.mode ?? 'datetime';
  const initialParsed =
    typeof opts.value === 'string' ? parseIsoDateTime(opts.value) : null;
  let draft: ParsedIsoDateTime =
    initialParsed !== null
      ? normalizeDraftForMode(initialParsed, mode)
      : createDefaultDraft(mode);
  const initialToday = getTodayFields();
  let viewYear =
    draft.kind !== 'time' && draft.year > 0 ? draft.year : initialToday.year;
  let viewMonth =
    draft.kind !== 'time' && draft.month >= 1 && draft.month <= 12
      ? draft.month
      : initialToday.month;
  let monthYearOpen = false;
  let valid = true;

  let committed = false;
  let cancelNotified = false;
  let renderClose:
    | ((reason?: Parameters<PortalHandle['close']>[0]) => void)
    | null = null;
  let portalHandle: PortalHandle | null = null;
  let setMonthYearOpenFn: ((open: boolean) => void) | null = null;

  const notifyCancel = (): void => {
    if (committed || cancelNotified) return;
    cancelNotified = true;
    opts.onCancel?.();
  };

  const requestClose = (
    reason?: Parameters<PortalHandle['close']>[0],
  ): void => {
    if (reason !== 'commit') notifyCancel();
    if (renderClose !== null) {
      renderClose(reason);
      return;
    }
    portalHandle?.close(reason);
  };

  const id =
    opts.id ?? `tt-datetime-popover-${(datetimePopoverSequence += 1)}`;

  const currentFormatted = (): string =>
    formatIsoDateTime(draft, { mode });

  const emitPreview = (): void => {
    if (committed || cancelNotified) return;
    opts.onPreview?.(currentFormatted(), draft);
  };

  const commit = (): void => {
    if (committed) return;
    if (!valid) return;
    committed = true;
    const formatted = currentFormatted();
    opts.onCommit?.(formatted, draft);
    requestClose('commit');
  };

  const cancel = (): void => {
    if (committed) return;
    notifyCancel();
    requestClose('escape');
  };

  const handle = portal.open({
    id,
    anchor: opts.anchor,
    layer: opts.layer ?? 'popover',
    preferredPlacement: opts.preferredPlacement ?? 'bottom-start',
    parentPortalId: opts.parentPortalId,
    restoreFocusEl: opts.restoreFocusEl ?? null,
    subscribeCamera: opts.subscribeCamera,
    outsideClick: 'passthrough',
    onKey: (event): boolean => {
      if (event.key === 'Escape' || event.key === 'Esc') {
        if (monthYearOpen) {
          setMonthYearOpenFn?.(false);
          return true;
        }
        cancel();
        return true;
      }
      if (event.key === 'Enter') {
        if (valid) commit();
        return true;
      }
      return false;
    },
    onClose: (reason): void => {
      if (reason !== 'commit') notifyCancel();
    },
    render: (panelEl, close): Disposer => {
      renderClose = close;
      const doc =
        panelEl.ownerDocument ?? resolveDocument(opts) ?? undefined;
      if (doc === null || doc === undefined) return () => {};
      injectDateTimePopoverStyles(doc);

      const disposers: Disposer[] = [];
      const listen = <E extends Event>(
        target: EventTarget | null | undefined,
        type: string,
        handler: (event: E) => void,
      ): void => {
        if (target === null || target === undefined) return;
        const add = (target as unknown as { addEventListener?: unknown })
          .addEventListener;
        if (typeof add !== 'function') return;
        const listener = handler as unknown as EventListener;
        try {
          (
            add as (this: EventTarget, t: string, l: EventListener) => void
          ).call(target, type, listener);
        } catch {
          return;
        }
        disposers.push(() => {
          const remove = (target as unknown as {
            removeEventListener?: unknown;
          }).removeEventListener;
          if (typeof remove !== 'function') return;
          try {
            (
              remove as (
                this: EventTarget,
                t: string,
                l: EventListener,
              ) => void
            ).call(target, type, listener);
          } catch {
            // Ignore disposal failures on synthetic targets.
          }
        });
      };

      const prevent = (event: Event): void => {
        if (typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
        if (typeof event.stopPropagation === 'function') {
          event.stopPropagation();
        }
      };

      const container = doc.createElement('div');
      container.className = 'tt-datetime-popover';
      container.setAttribute('data-tt-datetime-popover', 'true');
      container.setAttribute('role', 'dialog');
      container.setAttribute('data-mode', mode);
      setInlineStyle(container, 'width', '236px');
      setInlineStyle(container, 'boxSizing', 'border-box');
      setInlineStyle(container, 'padding', '8px');
      setInlineStyle(container, 'border', '1px solid var(--tt-border-strong)');
      setInlineStyle(
        container,
        'borderRadius',
        'var(--tt-radius, 2px)',
      );
      setInlineStyle(container, 'background', 'var(--tt-bg-elevated)');
      setInlineStyle(container, 'color', 'var(--tt-fg)');
      setInlineStyle(container, 'boxShadow', 'none');
      setInlineStyle(container, 'display', 'flex');
      setInlineStyle(container, 'flexDirection', 'column');
      setInlineStyle(container, 'gap', '6px');

      // -----------------------------------------------------------------
      // Direct ISO-8601 input + inline validation
      // -----------------------------------------------------------------
      const isoWrap = doc.createElement('div');
      isoWrap.className = 'iso-wrap';

      const isoInput = doc.createElement('input');
      isoInput.className = 'iso-input';
      isoInput.setAttribute('type', 'text');
      isoInput.setAttribute('data-tt-text-input', 'true');
      isoInput.setAttribute('data-tt-iso-input', 'true');
      isoInput.setAttribute('aria-label', 'ISO-8601 date-time');
      isoInput.setAttribute('spellcheck', 'false');
      isoInput.setAttribute('autocomplete', 'off');
      const isoPlaceholder =
        mode === 'date'
          ? 'YYYY-MM-DD'
          : mode === 'time'
            ? 'HH:MM:SS'
            : 'YYYY-MM-DDTHH:MM:SSZ';
      isoInput.setAttribute('placeholder', isoPlaceholder);
      setInlineStyle(isoInput, 'boxShadow', 'none');

      const validationEl = doc.createElement('div');
      validationEl.className = 'validation-message';
      validationEl.setAttribute('role', 'alert');
      validationEl.setAttribute('data-tt-validation-message', 'true');
      validationEl.textContent = 'Invalid ISO-8601 date/time';
      setHidden(validationEl, true);

      isoWrap.appendChild(isoInput);
      isoWrap.appendChild(validationEl);
      container.appendChild(isoWrap);

      // -----------------------------------------------------------------
      // Calendar + inline month/year fast picker (when not time-only)
      // -----------------------------------------------------------------
      let calendarBody: HTMLElement | null = null;
      let monthYearView: HTMLElement | null = null;
      let monthYearToggle: HTMLButtonElement | null = null;
      let gridEl: HTMLElement | null = null;
      let yearLabelEl: HTMLElement | null = null;
      let monthButtons: HTMLButtonElement[] = [];
      let selectedDayButton: HTMLElement | null = null;

      const createIconButton = (
        iconName: string,
        glyph: string,
        label: string,
        nav: string,
      ): HTMLButtonElement => {
        const button = doc.createElement('button');
        button.className = 'nav-button';
        button.setAttribute('type', 'button');
        button.setAttribute('data-tt-nav', nav);
        button.setAttribute('data-tt-icon', iconName);
        button.setAttribute('aria-label', label);
        button.setAttribute('title', label);
        const svgAndGlyph = `${renderIconSvg(iconName, 12)}<span class="tt-visually-hidden">${glyph}</span>`;
        try {
          (button as unknown as { innerHTML: string }).innerHTML = svgAndGlyph;
        } catch {
          button.textContent = glyph;
        }
        return button;
      };

      const applyDraft = (
        next: ParsedIsoDateTime,
        options?: {
          readonly syncView?: boolean;
          readonly skipIso?: boolean;
          readonly skipCalendar?: boolean;
          readonly skipTimeInput?: HTMLInputElement | null;
          readonly skipSegmented?: boolean;
        },
      ): void => {
        draft = next;
        if (options?.syncView !== false && draft.kind !== 'time') {
          if (draft.year > 0) viewYear = draft.year;
          if (draft.month >= 1 && draft.month <= 12) viewMonth = draft.month;
        }
        if (options?.skipIso !== true) {
          isoInput.value = currentFormatted();
        }
        setValid(true);
        if (
          mode !== 'time' &&
          options?.skipCalendar !== true &&
          gridEl !== null
        ) {
          syncCalendar();
        } else if (mode !== 'time') {
          syncMonthYearLabels();
        }
        if (mode !== 'date') {
          syncTimeInputs(options?.skipTimeInput ?? null);
        }
        if (mode === 'datetime' && options?.skipSegmented !== true) {
          syncSegmented();
        }
        emitPreview();
      };

      const setValid = (nextValid: boolean): void => {
        valid = nextValid;
        if (nextValid) {
          isoInput.className = 'iso-input';
          if (typeof isoInput.removeAttribute === 'function') {
            isoInput.removeAttribute('aria-invalid');
            isoInput.removeAttribute('data-invalid');
          }
          setHidden(validationEl, true);
        } else {
          isoInput.className = 'iso-input invalid';
          isoInput.setAttribute('aria-invalid', 'true');
          isoInput.setAttribute('data-invalid', 'true');
          validationEl.textContent = 'Invalid ISO-8601 date/time';
          setHidden(validationEl, false);
        }
        if (applyButton !== null) {
          setDisabled(applyButton, !nextValid);
        }
      };

      let applyButton: HTMLButtonElement | null = null;
      let hourInput: HTMLInputElement | null = null;
      let minuteInput: HTMLInputElement | null = null;
      let secondInput: HTMLInputElement | null = null;
      let segmented: (HTMLElement & {
        options?: readonly { readonly value: string; readonly label: string }[];
        value?: string;
      }) | null = null;

      const selectDay = (year: number, month: number, day: number): void => {
        let next: ParsedIsoDateTime;
        if (mode === 'date' || draft.kind === 'date') {
          next = recomputeEpoch({
            kind: 'date',
            year,
            month,
            day,
            hour: 0,
            minute: 0,
            second: 0,
            millisecond: 0,
            hasSeconds: false,
            hasMilliseconds: false,
            fractionalDigits: '',
            tzOffsetMinutes: null,
            isUtc: false,
            epochMs: 0,
          });
        } else {
          next = recomputeEpoch({
            ...draft,
            kind: 'datetime',
            year,
            month,
            day,
          });
        }
        viewYear = year;
        viewMonth = month;
        applyDraft(next, { syncView: true });
      };

      const focusSelectedDay = (): void => {
        const target = selectedDayButton;
        if (target === null) return;
        const focus = (target as unknown as { focus?: (opts?: unknown) => void })
          .focus;
        if (typeof focus !== 'function') return;
        try {
          focus.call(target, { preventScroll: true });
        } catch {
          // Ignore focus failures on synthetic elements.
        }
      };

      const moveCalendarDay = (deltaDays: number): void => {
        const base = makeUtcDate(
          draft.kind === 'time' ? viewYear : draft.year,
          draft.kind === 'time' ? viewMonth : draft.month,
          draft.kind === 'time' ? 1 : draft.day,
        );
        base.setUTCDate(base.getUTCDate() + deltaDays);
        selectDay(
          base.getUTCFullYear(),
          base.getUTCMonth() + 1,
          base.getUTCDate(),
        );
        focusSelectedDay();
      };

      const moveCalendarMonths = (deltaMonths: number): void => {
        const base = makeUtcDate(
          draft.kind === 'time' ? viewYear : draft.year,
          draft.kind === 'time' ? viewMonth : draft.month,
          draft.kind === 'time' ? 1 : draft.day,
        );
        const targetYear = base.getUTCFullYear();
        const targetMonth = base.getUTCMonth() + 1 + deltaMonths;
        const normalized = makeUtcDate(targetYear, targetMonth, 1);
        const year = normalized.getUTCFullYear();
        const month = normalized.getUTCMonth() + 1;
        const maxDay = daysInMonth(year, month);
        const currentDay = draft.kind === 'time' ? 1 : draft.day;
        const day = Math.min(currentDay, maxDay);
        selectDay(year, month, day);
        focusSelectedDay();
      };

      const handleGridKeyDown = (event: KeyboardEvent): void => {
        const key = event.key;
        if (
          key === 'ArrowLeft' ||
          key === 'ArrowRight' ||
          key === 'ArrowUp' ||
          key === 'ArrowDown' ||
          key === 'PageUp' ||
          key === 'PageDown' ||
          key === 'Home' ||
          key === 'End' ||
          key === 'Enter'
        ) {
          prevent(event);
        } else {
          return;
        }
        if (key === 'ArrowLeft') {
          moveCalendarDay(-1);
          return;
        }
        if (key === 'ArrowRight') {
          moveCalendarDay(1);
          return;
        }
        if (key === 'ArrowUp') {
          moveCalendarDay(-7);
          return;
        }
        if (key === 'ArrowDown') {
          moveCalendarDay(7);
          return;
        }
        if (key === 'PageUp') {
          moveCalendarMonths(event.shiftKey === true ? -12 : -1);
          return;
        }
        if (key === 'PageDown') {
          moveCalendarMonths(event.shiftKey === true ? 12 : 1);
          return;
        }
        if (key === 'Home') {
          const year = draft.kind === 'time' ? viewYear : draft.year;
          const month = draft.kind === 'time' ? viewMonth : draft.month;
          selectDay(year, month, 1);
          focusSelectedDay();
          return;
        }
        if (key === 'End') {
          const year = draft.kind === 'time' ? viewYear : draft.year;
          const month = draft.kind === 'time' ? viewMonth : draft.month;
          selectDay(year, month, daysInMonth(year, month));
          focusSelectedDay();
          return;
        }
        if (key === 'Enter') {
          commit();
        }
      };

      const syncMonthYearLabels = (): void => {
        if (monthYearToggle !== null) {
          monthYearToggle.textContent = `${pad4(viewYear)}-${pad2(viewMonth)}`;
          monthYearToggle.setAttribute('data-view-year', String(viewYear));
          monthYearToggle.setAttribute('data-view-month', String(viewMonth));
          monthYearToggle.setAttribute(
            'aria-expanded',
            monthYearOpen ? 'true' : 'false',
          );
        }
        if (yearLabelEl !== null) {
          yearLabelEl.textContent = pad4(viewYear);
        }
        for (let index = 0; index < monthButtons.length; index += 1) {
          const button = monthButtons[index];
          if (button === undefined) continue;
          const selected = index + 1 === viewMonth;
          button.setAttribute(
            'data-selected-month',
            selected ? 'true' : 'false',
          );
          button.setAttribute(
            'aria-pressed',
            selected ? 'true' : 'false',
          );
        }
      };

      const syncCalendar = (): void => {
        syncMonthYearLabels();
        const grid = gridEl;
        if (grid === null) return;
        clearChildren(grid);
        selectedDayButton = null;
        const today = getTodayFields();
        const firstOfMonth = makeUtcDate(viewYear, viewMonth, 1);
        const firstWeekday = firstOfMonth.getUTCDay();
        const gridStart = makeUtcDate(viewYear, viewMonth, 1 - firstWeekday);
        let hasSelectedCell = false;

        for (let index = 0; index < 42; index += 1) {
          const cellDate = makeUtcDate(
            gridStart.getUTCFullYear(),
            gridStart.getUTCMonth() + 1,
            gridStart.getUTCDate() + index,
          );
          const year = cellDate.getUTCFullYear();
          const month = cellDate.getUTCMonth() + 1;
          const day = cellDate.getUTCDate();
          const iso = `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
          const outside = year !== viewYear || month !== viewMonth;
          const selected =
            draft.kind !== 'time' &&
            draft.year === year &&
            draft.month === month &&
            draft.day === day;
          const isToday =
            today.year === year && today.month === month && today.day === day;
          if (selected) hasSelectedCell = true;

          const button = doc.createElement('button');
          button.className = 'day-cell';
          button.setAttribute('type', 'button');
          button.setAttribute('data-tt-day', 'true');
          button.setAttribute('data-date', iso);
          button.setAttribute('data-tt-date', iso);
          button.setAttribute('data-day', String(day));
          button.setAttribute('data-month', String(month));
          button.setAttribute('data-year', String(year));
          button.setAttribute('data-outside-month', outside ? 'true' : 'false');
          button.setAttribute('data-today', isToday ? 'true' : 'false');
          button.setAttribute('data-selected', selected ? 'true' : 'false');
          button.setAttribute('aria-selected', selected ? 'true' : 'false');
          button.setAttribute('aria-label', iso);
          button.setAttribute(
            'tabindex',
            selected || (!hasSelectedCell && index === 0) ? '0' : '-1',
          );
          button.textContent = String(day);
          listen<MouseEvent>(button, 'click', () => {
            selectDay(year, month, day);
          });
          if (selected) {
            selectedDayButton = button;
          }
          grid.appendChild(button);
        }
      };

      const setMonthYearOpen = (open: boolean): void => {
        monthYearOpen = open;
        if (calendarBody !== null) setHidden(calendarBody, open);
        if (monthYearView !== null) setHidden(monthYearView, !open);
        syncMonthYearLabels();
      };
      setMonthYearOpenFn = setMonthYearOpen;

      const shiftViewMonths = (deltaMonths: number): void => {
        const total = viewYear * 12 + (viewMonth - 1) + deltaMonths;
        const normalizedMonth = ((total % 12) + 12) % 12;
        const nextYear = clampYear((total - normalizedMonth) / 12);
        viewYear = nextYear;
        viewMonth = normalizedMonth + 1;
        syncCalendar();
      };

      const shiftViewYears = (deltaYears: number): void => {
        viewYear = clampYear(viewYear + deltaYears);
        syncCalendar();
      };

      const selectMonth = (month: number): void => {
        const nextMonth = ((month - 1) % 12 + 12) % 12 + 1;
        const maxDay = daysInMonth(viewYear, nextMonth);
        const currentDay = draft.kind === 'time' ? 1 : draft.day;
        const day = Math.max(1, Math.min(currentDay, maxDay));
        selectDay(clampYear(viewYear), nextMonth, day);
        setMonthYearOpen(false);
      };

      if (mode !== 'time') {
        const calendarSection = doc.createElement('div');
        calendarSection.className = 'calendar-section';
        calendarSection.setAttribute('data-tt-calendar', 'true');

        const header = doc.createElement('div');
        header.className = 'cal-header';

        const prevYearButton = createIconButton(
          'chevrons-left',
          '«',
          'Previous year',
          'prev-year',
        );
        const prevMonthButton = createIconButton(
          'chevron-left',
          '‹',
          'Previous month',
          'prev-month',
        );
        const toggleButton = doc.createElement('button');
        toggleButton.className = 'month-year-toggle';
        toggleButton.setAttribute('type', 'button');
        toggleButton.setAttribute('data-tt-month-year-toggle', 'true');
        toggleButton.setAttribute('aria-label', 'Choose month and year');
        toggleButton.setAttribute('aria-haspopup', 'true');
        toggleButton.setAttribute('aria-expanded', 'false');
        toggleButton.setAttribute('title', 'Choose month and year');
        toggleButton.textContent = `${pad4(viewYear)}-${pad2(viewMonth)}`;
        monthYearToggle = toggleButton;

        const nextMonthButton = createIconButton(
          'chevron-right',
          '›',
          'Next month',
          'next-month',
        );
        const nextYearButton = createIconButton(
          'chevrons-right',
          '»',
          'Next year',
          'next-year',
        );

        listen<MouseEvent>(prevYearButton, 'click', () => {
          shiftViewYears(-1);
        });
        listen<MouseEvent>(prevMonthButton, 'click', () => {
          shiftViewMonths(-1);
        });
        listen<MouseEvent>(toggleButton, 'click', () => {
          setMonthYearOpen(!monthYearOpen);
        });
        listen<MouseEvent>(nextMonthButton, 'click', () => {
          shiftViewMonths(1);
        });
        listen<MouseEvent>(nextYearButton, 'click', () => {
          shiftViewYears(1);
        });

        header.appendChild(prevYearButton);
        header.appendChild(prevMonthButton);
        header.appendChild(toggleButton);
        header.appendChild(nextMonthButton);
        header.appendChild(nextYearButton);

        const body = doc.createElement('div');
        body.className = 'calendar-body';
        body.setAttribute('data-tt-calendar-body', 'true');
        calendarBody = body;

        const weekdayRow = doc.createElement('div');
        weekdayRow.className = 'weekday-row';
        weekdayRow.setAttribute('aria-hidden', 'true');
        for (const label of WEEKDAY_LABELS) {
          const cell = doc.createElement('span');
          cell.className = 'weekday-cell';
          cell.textContent = label;
          weekdayRow.appendChild(cell);
        }

        const grid = doc.createElement('div');
        grid.className = 'calendar-grid';
        grid.setAttribute('role', 'grid');
        grid.setAttribute('tabindex', '0');
        grid.setAttribute('data-tt-calendar-grid', 'true');
        grid.setAttribute('aria-label', 'Calendar');
        setInlineStyle(grid, 'boxShadow', 'none');
        gridEl = grid;
        listen<KeyboardEvent>(grid, 'keydown', handleGridKeyDown);

        body.appendChild(weekdayRow);
        body.appendChild(grid);

        const subview = doc.createElement('div');
        subview.className = 'month-year-view';
        subview.setAttribute('data-tt-month-year-view', 'true');
        setHidden(subview, true);
        monthYearView = subview;

        const subHeader = doc.createElement('div');
        subHeader.className = 'month-year-header';
        const subPrev = createIconButton(
          'chevron-left',
          '‹',
          'Previous year',
          'sub-prev-year',
        );
        const subNext = createIconButton(
          'chevron-right',
          '›',
          'Next year',
          'sub-next-year',
        );
        listen<MouseEvent>(subPrev, 'click', () => {
          shiftViewYears(-1);
        });
        listen<MouseEvent>(subNext, 'click', () => {
          shiftViewYears(1);
        });
        const yearLabel = doc.createElement('span');
        yearLabel.className = 'year-label';
        yearLabel.setAttribute('data-tt-year-label', 'true');
        yearLabel.textContent = pad4(viewYear);
        yearLabelEl = yearLabel;
        subHeader.appendChild(subPrev);
        subHeader.appendChild(yearLabel);
        subHeader.appendChild(subNext);

        const monthGrid = doc.createElement('div');
        monthGrid.className = 'month-grid';
        monthGrid.setAttribute('data-tt-month-grid', 'true');
        monthGrid.setAttribute('role', 'group');
        monthGrid.setAttribute('aria-label', 'Month');
        monthButtons = [];
        for (let index = 0; index < 12; index += 1) {
          const monthNumber = index + 1;
          const button = doc.createElement('button');
          button.className = 'month-cell';
          button.setAttribute('type', 'button');
          button.setAttribute('data-tt-month', String(index));
          button.setAttribute('data-month', String(monthNumber));
          button.setAttribute('aria-label', monthLabel(monthNumber));
          button.textContent = MONTH_LABELS[index] ?? String(monthNumber);
          listen<MouseEvent>(button, 'click', () => {
            selectMonth(monthNumber);
          });
          monthButtons.push(button);
          monthGrid.appendChild(button);
        }
        subview.appendChild(subHeader);
        subview.appendChild(monthGrid);

        calendarSection.appendChild(header);
        calendarSection.appendChild(body);
        calendarSection.appendChild(subview);
        container.appendChild(calendarSection);
      }

      // -----------------------------------------------------------------
      // Time row + epoch-preserving UTC / Local switch
      // -----------------------------------------------------------------
      if (mode !== 'date') {
        const timeRow = doc.createElement('div');
        timeRow.className = 'time-row';
        timeRow.setAttribute('data-tt-time-row', 'true');

        const createTimeInput = (
          unit: 'hour' | 'minute' | 'second',
          label: string,
        ): HTMLInputElement => {
          const input = doc.createElement('input');
          input.className = 'time-input';
          input.setAttribute('type', 'text');
          input.setAttribute('data-tt-text-input', 'true');
          input.setAttribute('data-tt-time-unit', unit);
          input.setAttribute('aria-label', label);
          input.setAttribute('inputmode', 'numeric');
          input.setAttribute('maxlength', '2');
          input.setAttribute('autocomplete', 'off');
          input.setAttribute('spellcheck', 'false');
          setInlineStyle(input, 'boxShadow', 'none');

          const step = (delta: number): void => {
            const modulus = unit === 'hour' ? 24 : 60;
            const baseValue =
              unit === 'hour'
                ? draft.hour
                : unit === 'minute'
                  ? draft.minute
                  : draft.second;
            const nextValue = (((baseValue + delta) % modulus) + modulus) % modulus;
            let next: ParsedIsoDateTime;
            if (unit === 'hour') {
              next = { ...draft, hour: nextValue };
            } else if (unit === 'minute') {
              next = { ...draft, minute: nextValue };
            } else {
              next = { ...draft, second: nextValue, hasSeconds: true };
            }
            if (mode === 'time') next = { ...next, kind: 'time' };
            applyDraft(recomputeEpoch(next), { syncView: false });
          };

          const handleTyped = (finalize: boolean): void => {
            const rawValue = input.value.trim();
            if (!/^\d{1,2}$/.test(rawValue)) {
              if (finalize) syncTimeInputs();
              return;
            }
            const numeric = Number(rawValue);
            const modulus = unit === 'hour' ? 24 : 60;
            if (!Number.isFinite(numeric) || numeric < 0 || numeric >= modulus) {
              if (finalize) syncTimeInputs();
              return;
            }
            let next: ParsedIsoDateTime;
            if (unit === 'hour') {
              next = { ...draft, hour: numeric };
            } else if (unit === 'minute') {
              next = { ...draft, minute: numeric };
            } else {
              next = { ...draft, second: numeric, hasSeconds: true };
            }
            if (mode === 'time') next = { ...next, kind: 'time' };
            applyDraft(recomputeEpoch(next), {
              syncView: false,
              skipTimeInput: finalize ? null : input,
            });
            if (finalize) syncTimeInputs();
          };

          listen<Event>(input, 'input', () => {
            handleTyped(false);
          });
          listen<Event>(input, 'change', () => {
            handleTyped(true);
          });
          listen<KeyboardEvent>(input, 'keydown', (event) => {
            if (event.key === 'ArrowUp') {
              prevent(event);
              step(1);
              syncTimeInputs();
              return;
            }
            if (event.key === 'ArrowDown') {
              prevent(event);
              step(-1);
              syncTimeInputs();
            }
          });
          return input;
        };

        const hour = createTimeInput('hour', 'Hours');
        const minute = createTimeInput('minute', 'Minutes');
        const second = createTimeInput('second', 'Seconds');
        hourInput = hour;
        minuteInput = minute;
        secondInput = second;

        const makeSeparator = (): HTMLElement => {
          const sep = doc.createElement('span');
          sep.className = 'time-sep';
          sep.setAttribute('aria-hidden', 'true');
          sep.textContent = ':';
          return sep;
        };

        timeRow.appendChild(hour);
        timeRow.appendChild(makeSeparator());
        timeRow.appendChild(minute);
        timeRow.appendChild(makeSeparator());
        timeRow.appendChild(second);

        if (mode === 'datetime') {
          ensureSegmentedElementDefined();
          const tzSlot = doc.createElement('div');
          tzSlot.className = 'tz-slot';
          const tz = doc.createElement('tt-segmented') as HTMLElement & {
            options?: readonly {
              readonly value: string;
              readonly label: string;
            }[];
            value?: string;
          };
          tz.setAttribute('aria-label', 'Time zone');
          tz.setAttribute('data-tt-timezone-switch', 'true');
          try {
            tz.options = [
              { value: 'utc', label: 'UTC' },
              { value: 'local', label: 'Local' },
            ];
          } catch {
            // Ignore partial custom element implementations.
          }
          segmented = tz;
          tzSlot.appendChild(tz);
          timeRow.appendChild(tzSlot);
        }

        container.appendChild(timeRow);
      }

      // -----------------------------------------------------------------
      // Footer
      // -----------------------------------------------------------------
      const footer = doc.createElement('div');
      footer.className = 'footer';

      const footerLeft = doc.createElement('div');
      footerLeft.className = 'footer-left';
      const nowButton = doc.createElement('button');
      nowButton.className = 'action';
      nowButton.setAttribute('type', 'button');
      nowButton.setAttribute('data-tt-quick', 'now');
      nowButton.setAttribute('title', 'Set to current time');
      nowButton.textContent = 'Now';
      const todayButton = doc.createElement('button');
      todayButton.className = 'action';
      todayButton.setAttribute('type', 'button');
      todayButton.setAttribute('data-tt-quick', 'today');
      todayButton.setAttribute('title', 'Set to today');
      todayButton.textContent = 'Today';
      if (mode !== 'date') footerLeft.appendChild(nowButton);
      if (mode !== 'time') footerLeft.appendChild(todayButton);

      const footerRight = doc.createElement('div');
      footerRight.className = 'footer-right';
      const cancelButton = doc.createElement('button');
      cancelButton.className = 'action';
      cancelButton.setAttribute('type', 'button');
      cancelButton.setAttribute('data-tt-cancel', 'true');
      cancelButton.setAttribute('title', 'Cancel (Esc)');
      cancelButton.setAttribute('aria-keyshortcuts', 'Escape');
      cancelButton.textContent = 'Cancel';
      const apply = doc.createElement('button');
      apply.className = 'action action-primary';
      apply.setAttribute('type', 'button');
      apply.setAttribute('data-tt-apply', 'true');
      apply.setAttribute('title', 'Apply (Enter)');
      apply.setAttribute('aria-keyshortcuts', 'Enter');
      apply.textContent = 'Apply';
      applyButton = apply;
      footerRight.appendChild(cancelButton);
      footerRight.appendChild(apply);

      footer.appendChild(footerLeft);
      footer.appendChild(footerRight);
      container.appendChild(footer);

      listen<MouseEvent>(cancelButton, 'click', () => {
        cancel();
      });
      listen<MouseEvent>(apply, 'click', () => {
        commit();
      });

      const applyNow = (): void => {
        const now = new Date();
        if (mode === 'date') {
          selectDay(now.getFullYear(), now.getMonth() + 1, now.getDate());
          return;
        }
        if (mode === 'time') {
          const hour = now.getHours();
          const minute = now.getMinutes();
          const second = now.getSeconds();
          const next = recomputeEpoch({
            kind: 'time',
            year: 0,
            month: 0,
            day: 0,
            hour,
            minute,
            second,
            millisecond: 0,
            hasSeconds: true,
            hasMilliseconds: false,
            fractionalDigits: '',
            tzOffsetMinutes: null,
            isUtc: false,
            epochMs: 0,
          });
          applyDraft(next, { syncView: false });
          return;
        }
        const offset = draft.tzOffsetMinutes;
        if (offset !== null) {
          const shifted = new Date(now.getTime() + offset * 60_000);
          const next = recomputeEpoch({
            kind: 'datetime',
            year: shifted.getUTCFullYear(),
            month: shifted.getUTCMonth() + 1,
            day: shifted.getUTCDate(),
            hour: shifted.getUTCHours(),
            minute: shifted.getUTCMinutes(),
            second: shifted.getUTCSeconds(),
            millisecond: 0,
            hasSeconds: true,
            hasMilliseconds: false,
            fractionalDigits: '',
            tzOffsetMinutes: offset,
            isUtc: draft.isUtc && offset === 0,
            epochMs: 0,
          });
          applyDraft(next, { syncView: true });
        } else {
          const next = recomputeEpoch({
            kind: 'datetime',
            year: now.getFullYear(),
            month: now.getMonth() + 1,
            day: now.getDate(),
            hour: now.getHours(),
            minute: now.getMinutes(),
            second: now.getSeconds(),
            millisecond: 0,
            hasSeconds: true,
            hasMilliseconds: false,
            fractionalDigits: '',
            tzOffsetMinutes: null,
            isUtc: false,
            epochMs: 0,
          });
          applyDraft(next, { syncView: true });
        }
      };

      const applyToday = (): void => {
        if (mode === 'time') return;
        const today = getTodayFields();
        selectDay(today.year, today.month, today.day);
      };

      listen<MouseEvent>(nowButton, 'click', () => {
        applyNow();
      });
      listen<MouseEvent>(todayButton, 'click', () => {
        applyToday();
      });

      // -----------------------------------------------------------------
      // State sync helpers
      // -----------------------------------------------------------------
      function syncTimeInputs(skip: HTMLInputElement | null = null): void {
        if (hourInput !== null && hourInput !== skip) {
          hourInput.value = pad2(draft.hour);
        }
        if (minuteInput !== null && minuteInput !== skip) {
          minuteInput.value = pad2(draft.minute);
        }
        if (secondInput !== null && secondInput !== skip) {
          secondInput.value = pad2(draft.second);
        }
      }

      const currentZone = (): DateTimeZone =>
        draft.isUtc && draft.tzOffsetMinutes === 0 ? 'utc' : 'local';

      function syncSegmented(): void {
        if (segmented === null) return;
        try {
          segmented.value = currentZone();
        } catch {
          // Ignore partial custom element implementations.
        }
      }

      const readSegmentedValue = (): string | null => {
        if (segmented === null) return null;
        try {
          if (typeof segmented.value === 'string') return segmented.value;
        } catch {
          // Fall through to attribute lookup.
        }
        try {
          return segmented.getAttribute('value');
        } catch {
          return null;
        }
      };

      if (segmented !== null) {
        const onZoneChange = (event: Event): void => {
          const detail = (
            event as CustomEvent<{ readonly value?: string } | undefined>
          ).detail;
          const requested = detail?.value ?? readSegmentedValue();
          if (requested !== 'utc' && requested !== 'local') {
            syncSegmented();
            return;
          }
          const converted = convertDateTimeZone(draft, requested);
          applyDraft(converted, {
            syncView: true,
            skipSegmented: true,
          });
          syncSegmented();
        };
        listen<CustomEvent>(segmented, 'tt-change', onZoneChange);
        listen<Event>(segmented, 'change', onZoneChange);
      }

      const handleIsoInput = (canonicalize: boolean): void => {
        const raw = isoInput.value;
        const parsed = parseIsoDateTime(raw);
        if (parsed === null) {
          setValid(false);
          return;
        }
        const normalized = normalizeDraftForMode(parsed, mode);
        if (canonicalize) {
          applyDraft(normalized, { syncView: true });
        } else {
          applyDraft(normalized, { syncView: true, skipIso: true });
        }
      };

      listen<Event>(isoInput, 'input', () => {
        handleIsoInput(false);
      });
      listen<Event>(isoInput, 'change', () => {
        handleIsoInput(true);
      });

      // -----------------------------------------------------------------
      // Initial paint
      // -----------------------------------------------------------------
      isoInput.value = currentFormatted();
      setValid(true);
      if (mode !== 'time') {
        syncCalendar();
      }
      if (mode !== 'date') {
        syncTimeInputs();
      }
      if (mode === 'datetime') {
        syncSegmented();
      }
      if (monthYearView !== null) setHidden(monthYearView, true);
      if (calendarBody !== null) setHidden(calendarBody, false);

      panelEl.appendChild(container);

      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        while (disposers.length > 0) {
          const dispose = disposers.pop();
          if (dispose !== undefined) {
            try {
              dispose();
            } catch {
              // Ignore disposal failures.
            }
          }
        }
      };
    },
  });

  portalHandle = handle;
  return handle;
}
