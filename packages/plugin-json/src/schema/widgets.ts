import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type { DomSlotDescriptor, Size } from '@typetree/layout-renderer';

import {
  materializeJsonValue,
  readJsonString,
  type EvaluatedJsonType,
} from '../contracts.js';

// ---------------------------------------------------------------------------
// Widget Slot Keys & Shared Style Sheet
// ---------------------------------------------------------------------------

export const JSON_WIDGET_ENUM = 'json.widget.enum' as const;
export const JSON_WIDGET_COLOR = 'json.widget.color' as const;
export const JSON_WIDGET_DATETIME = 'json.widget.datetime' as const;
export const JSON_WIDGET_URL = 'json.widget.url' as const;
export const JSON_WIDGET_MULTILINE = 'json.widget.multiline' as const;

export const JSON_WIDGET_STYLE_CSS: string = `
.tt-json-widget {
  --tt-radius: 2px;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 2px);
  background-color: var(--tt-bg-elevated, var(--tt-bg, oklch(0.25 0 0)));
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
  overflow: hidden;
  box-shadow: none;
  outline: none;
}
.tt-json-widget-enum {
  height: 18px;
  padding: 0 2px;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 2px);
  background-color: var(--tt-bg-sunken, oklch(0.19 0 0));
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  box-shadow: none;
}
.tt-json-widget-enum:disabled {
  color: var(--tt-fg-muted, oklch(0.56 0 0));
}
.tt-json-widget-color,
.tt-json-widget-datetime,
.tt-json-widget-url,
.tt-json-widget-multiline {
  gap: 3px;
}
.tt-json-color-swatch {
  width: 12px;
  height: 12px;
  border: 1px solid var(--tt-border-strong, oklch(0.38 0 0));
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
}
.tt-json-color-input {
  width: 14px;
  height: 14px;
  padding: 0;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 2px);
  background-color: var(--tt-bg-sunken, oklch(0.19 0 0));
  box-shadow: none;
}
.tt-json-color-label,
.tt-json-url-text,
.tt-json-multiline-preview {
  color: var(--tt-fg, oklch(0.78 0 0));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tt-json-datetime-input {
  height: 16px;
  padding: 0 2px;
  border: 0;
  border-radius: var(--tt-radius, 2px);
  background-color: transparent;
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  box-shadow: none;
}
.tt-json-url-open {
  width: 12px;
  height: 12px;
  padding: 0;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 2px);
  background-color: var(--tt-bg-sunken, oklch(0.19 0 0));
  color: var(--tt-fg, oklch(0.78 0 0));
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 10px;
  line-height: 10px;
  box-shadow: none;
  cursor: pointer;
}
.tt-json-multiline-expand {
  width: 14px;
  height: 14px;
  padding: 0;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 2px);
  background-color: var(--tt-bg-sunken, oklch(0.19 0 0));
  color: var(--tt-fg, oklch(0.78 0 0));
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 10px;
  line-height: 12px;
  box-shadow: none;
  cursor: pointer;
}
.tt-json-url-open:hover,
.tt-json-multiline-expand:hover {
  border-color: var(--tt-border-strong, oklch(0.38 0 0));
  color: var(--tt-fg-bright, oklch(0.92 0 0));
}
.tt-json-widget :focus-visible {
  outline: 1px solid var(--tt-fg-muted, oklch(0.56 0 0));
  outline-offset: -1px;
}
`;

export function createSharedWidgetStyleSheet(): CSSStyleSheet | undefined {
  if (typeof CSSStyleSheet === 'undefined') return undefined;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(JSON_WIDGET_STYLE_CSS);
    return sheet;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Public Callback Contract
// ---------------------------------------------------------------------------

export interface JsonWidgetCallbacks {
  readonly onCommitScalar: (nodeId: NodeId, nextValue: unknown) => void;
  readonly onOpenMultiline?: (nodeId: NodeId) => void;
  readonly onOpenUrl?: (url: string, nodeId: NodeId) => void;
  readonly getEvaluatedType?: (
    reader: DocReader,
    nodeId: NodeId,
  ) => EvaluatedJsonType | null;
}

// ---------------------------------------------------------------------------
// Schema -> Atomic Widget Selection
// ---------------------------------------------------------------------------

export function selectWidgetForSchemaType(
  evaluated: EvaluatedJsonType | null,
  reader: DocReader,
  nodeId: NodeId,
): string | undefined {
  if (
    nodeId === NONE_ID ||
    !reader.exists(nodeId) ||
    reader.kind(nodeId) !== NodeKind.Scalar ||
    (reader.flags(nodeId) & FLAG_IS_KEY) !== 0
  ) {
    return undefined;
  }

  const hint = evaluated?.uiHint?.widget;
  switch (hint) {
    case 'enum':
      return JSON_WIDGET_ENUM;
    case 'color':
      return JSON_WIDGET_COLOR;
    case 'date-time':
      return JSON_WIDGET_DATETIME;
    case 'url':
      return JSON_WIDGET_URL;
    case 'multiline':
      return JSON_WIDGET_MULTILINE;
    default:
      break;
  }

  if (evaluated?.enumValues !== undefined && evaluated.enumValues.length > 0) {
    return JSON_WIDGET_ENUM;
  }

  const format = evaluated?.format?.toLowerCase();
  if (format === 'color' || format === 'hex-color') {
    return JSON_WIDGET_COLOR;
  }
  if (format === 'date-time' || format === 'date') {
    return JSON_WIDGET_DATETIME;
  }
  if (format === 'uri' || format === 'url') {
    return JSON_WIDGET_URL;
  }

  if (reader.subKind(nodeId) === ScalarSubKind.String) {
    const text = readJsonString(reader, nodeId);
    if (text.includes('\n') || text.length > 160) {
      return JSON_WIDGET_MULTILINE;
    }
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Shared DOM Helpers
// ---------------------------------------------------------------------------

const RADIUS_TOKEN = 'var(--tt-radius, 2px)';
const BORDER_TOKEN = '1px solid var(--tt-border, oklch(0.30 0 0))';
const MONO_TOKEN = 'var(--tt-font-mono, ui-monospace, monospace)';

interface BaseWidgetState {
  readonly kind: string;
  nodeId: NodeId;
  readonly doc: Document;
  readonly cleanups: Array<() => void>;
}

interface EnumWidgetState extends BaseWidgetState {
  readonly kind: 'enum';
  readonly select: HTMLSelectElement;
  values: unknown[];
  lastOptionSignature: string | null;
  lastEncodedValue: string | null;
}

interface ColorWidgetState extends BaseWidgetState {
  readonly kind: 'color';
  readonly swatch: HTMLSpanElement;
  readonly input: HTMLInputElement;
  readonly label: HTMLSpanElement;
  lastRaw: string | null;
}

interface DateTimeWidgetState extends BaseWidgetState {
  readonly kind: 'datetime';
  readonly input: HTMLInputElement;
  isDate: boolean;
  lastType: string | null;
  lastValue: string | null;
}

interface UrlWidgetState extends BaseWidgetState {
  readonly kind: 'url';
  readonly text: HTMLSpanElement;
  readonly button: HTMLButtonElement;
  url: string;
  lastRenderedUrl: string | null;
}

interface MultilineWidgetState extends BaseWidgetState {
  readonly kind: 'multiline';
  readonly preview: HTMLSpanElement;
  readonly button: HTMLButtonElement;
  lastDisplay: string | null;
}

type JsonWidgetState =
  | EnumWidgetState
  | ColorWidgetState
  | DateTimeWidgetState
  | UrlWidgetState
  | MultilineWidgetState;

const mountedWidgetStates = new WeakMap<HTMLElement, JsonWidgetState>();

function stopEvent(event: Event): void {
  if (typeof event.stopPropagation === 'function') {
    event.stopPropagation();
  }
}

function addListener(
  target: EventTarget,
  type: string,
  listener: (event: Event) => void,
  cleanups: Array<() => void>,
): void {
  target.addEventListener(type, listener);
  cleanups.push(() => {
    target.removeEventListener(type, listener);
  });
}

function addPropagationStops(
  target: EventTarget,
  includeClick: boolean,
  cleanups: Array<() => void>,
): void {
  const stop = (event: Event): void => {
    stopEvent(event);
  };
  addListener(target, 'pointerdown', stop, cleanups);
  addListener(target, 'mousedown', stop, cleanups);
  if (includeClick) {
    addListener(target, 'click', stop, cleanups);
  }
}

function clearElement(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  const generic = el as unknown as {
    firstChild?: ChildNode | null;
    children?: ArrayLike<Node>;
  };
  while (generic.firstChild !== undefined && generic.firstChild !== null) {
    el.removeChild(generic.firstChild);
  }
  if (generic.children !== undefined) {
    while (generic.children.length > 0) {
      const child = generic.children[0];
      if (child === undefined) break;
      el.removeChild(child);
    }
  }
  el.textContent = '';
}

function unmountWidget(el: HTMLElement): void {
  const state = mountedWidgetStates.get(el);
  if (state !== undefined) {
    for (const dispose of state.cleanups) {
      try {
        dispose();
      } catch {
        // Continue disposing the remaining listeners.
      }
    }
    state.cleanups.length = 0;
    mountedWidgetStates.delete(el);
  }
  clearElement(el);
}

function applyWidgetSurface(
  el: HTMLElement,
  height: string,
  background: string,
): void {
  const style = el.style;
  style.boxSizing = 'border-box';
  style.height = height;
  style.border = BORDER_TOKEN;
  style.borderRadius = RADIUS_TOKEN;
  style.backgroundColor = background;
  style.color = 'var(--tt-fg-bright, oklch(0.92 0 0))';
  style.fontFamily = MONO_TOKEN;
  style.fontSize = '11px';
  style.lineHeight = '16px';
  style.boxShadow = 'none';
  style.outline = 'none';
}

function applyRootWidgetStyle(el: HTMLElement): void {
  const style = el.style;
  applyWidgetSurface(
    el,
    '18px',
    'var(--tt-bg-elevated, oklch(0.25 0 0))',
  );
  style.display = 'inline-flex';
  style.alignItems = 'center';
  style.gap = '3px';
  style.padding = '0 4px';
  style.whiteSpace = 'nowrap';
  style.overflow = 'hidden';
}

function applySelectStyle(select: HTMLSelectElement): void {
  applyWidgetSurface(select, '18px', 'var(--tt-bg-sunken, oklch(0.19 0 0))');
  select.style.display = 'inline-flex';
  select.style.alignItems = 'center';
  select.style.padding = '0 2px';
  select.style.whiteSpace = 'nowrap';
  select.style.overflow = 'hidden';
}

function applyCompactControlStyle(el: HTMLElement, height: string): void {
  applyWidgetSurface(el, height, 'var(--tt-bg-sunken, oklch(0.19 0 0))');
  el.style.display = 'inline-flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.padding = '0';
}

function applyTextStyle(el: HTMLElement): void {
  const style = el.style;
  style.boxSizing = 'border-box';
  style.borderRadius = RADIUS_TOKEN;
  style.boxShadow = 'none';
  style.color = 'var(--tt-fg, oklch(0.78 0 0))';
  style.fontFamily = MONO_TOKEN;
  style.fontSize = '11px';
  style.lineHeight = '16px';
  style.whiteSpace = 'nowrap';
  style.overflow = 'hidden';
  style.textOverflow = 'ellipsis';
}

function setTypeProperty(
  el: HTMLElement,
  type: string,
): void {
  (el as HTMLElement & { type?: string }).type = type;
  if (typeof el.setAttribute === 'function') {
    el.setAttribute('type', type);
  }
}

function clampSize(value: number, min: number, maxWidth: number): number {
  return Math.min(Math.max(value, min), maxWidth);
}

function readScalarText(reader: DocReader, nodeId: NodeId): string {
  const value = materializeJsonValue(reader, nodeId);
  if (value === undefined) return '';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Enum Widget
// ---------------------------------------------------------------------------

function formatOptionLabel(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function encodeOptionValue(value: unknown): string {
  try {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? String(value) : encoded;
  } catch {
    return String(value);
  }
}

function collectEnumOptions(
  callbacks: JsonWidgetCallbacks,
  reader: DocReader,
  nodeId: NodeId,
): unknown[] {
  const current = materializeJsonValue(reader, nodeId);
  const evaluated = callbacks.getEvaluatedType?.(reader, nodeId) ?? null;
  const options: unknown[] = [];
  if (evaluated?.enumValues !== undefined) {
    for (const value of evaluated.enumValues) {
      options.push(value);
    }
  }
  let hasCurrent = false;
  for (const value of options) {
    if (Object.is(value, current)) {
      hasCurrent = true;
      break;
    }
  }
  if (!hasCurrent) {
    options.push(current);
  }
  return options;
}

function syncEnumWidget(
  state: EnumWidgetState,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const current = materializeJsonValue(reader, state.nodeId);
  const options = collectEnumOptions(callbacks, reader, state.nodeId);
  const select = state.select;
  const encodedOptions = options.map((optionValue) =>
    encodeOptionValue(optionValue),
  );
  const signature = encodedOptions.join('\u0000');
  const encodedCurrent = encodeOptionValue(current);

  if (state.lastOptionSignature !== signature) {
    clearElement(select);
    for (let i = 0; i < options.length; i += 1) {
      const optionValue = options[i];
      const option = state.doc.createElement('option') as HTMLOptionElement;
      option.value = encodedOptions[i] ?? '';
      option.textContent = formatOptionLabel(optionValue);
      select.appendChild(option);
    }
    state.values = options;
    state.lastOptionSignature = signature;
    state.lastEncodedValue = null;
  } else {
    state.values = options;
  }

  if (state.lastEncodedValue !== encodedCurrent || select.value !== encodedCurrent) {
    select.value = encodedCurrent;
    const selectedIndex = options.findIndex((value) => Object.is(value, current));
    if (selectedIndex >= 0) {
      select.selectedIndex = selectedIndex;
    }
    state.lastEncodedValue = encodedCurrent;
  }
}

function mountEnumWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const select = doc.createElement('select') as HTMLSelectElement;
  select.className = 'tt-json-widget tt-json-widget-enum';
  applySelectStyle(select);

  const cleanups: Array<() => void> = [];
  const state: EnumWidgetState = {
    kind: 'enum',
    nodeId,
    doc,
    cleanups,
    select,
    values: [],
    lastOptionSignature: null,
    lastEncodedValue: null,
  };

  addPropagationStops(select, true, cleanups);
  addListener(
    select,
    'change',
    (event: Event): void => {
      stopEvent(event);
      const encoded = select.value;
      let chosen: unknown;
      let found = false;

      for (const candidate of state.values) {
        if (encodeOptionValue(candidate) === encoded) {
          chosen = candidate;
          found = true;
          break;
        }
      }
      if (!found) {
        const index =
          typeof select.selectedIndex === 'number' ? select.selectedIndex : -1;
        if (index >= 0 && index < state.values.length) {
          chosen = state.values[index];
          found = true;
        }
      }
      if (!found) {
        try {
          chosen = JSON.parse(encoded) as unknown;
        } catch {
          chosen = encoded;
        }
      }
      callbacks.onCommitScalar(state.nodeId, chosen);
    },
    cleanups,
  );

  el.appendChild(select);
  mountedWidgetStates.set(el, state);
  updateEnumWidget(el, nodeId, reader, callbacks);
}

function updateEnumWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'enum') {
    if (existing !== undefined) unmountWidget(el);
    mountEnumWidget(el, nodeId, reader, callbacks);
    return;
  }
  existing.nodeId = nodeId;
  syncEnumWidget(existing, reader, callbacks);
}

// ---------------------------------------------------------------------------
// Color Widget
// ---------------------------------------------------------------------------

function normalizeHexColor(raw: string): string {
  const text = raw.trim();
  if (/^#[0-9a-fA-F]{3}$/.test(text)) {
    const r = text.charAt(1);
    const g = text.charAt(2);
    const b = text.charAt(3);
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{4}$/.test(text)) {
    const r = text.charAt(1);
    const g = text.charAt(2);
    const b = text.charAt(3);
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(text)) {
    return text.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{8}$/.test(text)) {
    return text.slice(0, 7).toLowerCase();
  }
  return '#000000';
}

function isRenderableCssColor(raw: string): boolean {
  const text = raw.trim();
  if (text.length === 0) return false;
  return (
    /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(
      text,
    ) ||
    /^(?:rgba?|hsla?|oklch)\((?=[^()\d]*\d)[0-9a-zA-Z.%+\-/,\s]{1,80}\)$/i.test(
      text,
    )
  );
}

function syncColorPreview(state: ColorWidgetState, value: string): void {
  state.swatch.style.backgroundColor = value;
  state.label.textContent = value;
  state.lastRaw = value;
}

function syncColorWidget(
  state: ColorWidgetState,
  reader: DocReader,
): void {
  const raw = readScalarText(reader, state.nodeId);
  if (state.lastRaw === raw) return;
  const normalized = normalizeHexColor(raw);
  const swatchColor = isRenderableCssColor(raw) ? raw.trim() : normalized;
  state.input.value = normalized;
  state.swatch.style.backgroundColor = swatchColor;
  state.label.textContent = raw;
  state.lastRaw = raw;
}

function mountColorWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-color';
  applyRootWidgetStyle(root);
  root.style.position = 'relative';

  const swatch = doc.createElement('span') as HTMLSpanElement;
  swatch.className = 'tt-json-color-swatch';
  swatch.style.display = 'inline-block';
  swatch.style.width = '12px';
  swatch.style.height = '12px';
  swatch.style.flex = '0 0 12px';
  swatch.style.boxSizing = 'border-box';
  swatch.style.borderRadius = RADIUS_TOKEN;
  swatch.style.border = BORDER_TOKEN;
  swatch.style.backgroundColor = '#000000';
  swatch.style.boxShadow = 'none';

  const input = doc.createElement('input') as HTMLInputElement;
  input.className = 'tt-json-color-input';
  setTypeProperty(input, 'color');
  applyCompactControlStyle(input, '12px');
  input.style.position = 'absolute';
  input.style.left = '4px';
  input.style.top = '2px';
  input.style.width = '12px';
  input.style.height = '12px';
  input.style.opacity = '0';
  input.style.cursor = 'pointer';

  const label = doc.createElement('span') as HTMLSpanElement;
  label.className = 'tt-json-color-label';
  applyTextStyle(label);

  const cleanups: Array<() => void> = [];
  const state: ColorWidgetState = {
    kind: 'color',
    nodeId,
    doc,
    cleanups,
    swatch,
    input,
    label,
    lastRaw: null,
  };

  addPropagationStops(input, true, cleanups);
  addListener(
    input,
    'input',
    (event: Event): void => {
      stopEvent(event);
      syncColorPreview(state, input.value);
    },
    cleanups,
  );
  addListener(
    input,
    'change',
    (event: Event): void => {
      stopEvent(event);
      syncColorPreview(state, input.value);
      callbacks.onCommitScalar(state.nodeId, input.value);
    },
    cleanups,
  );

  root.appendChild(swatch);
  root.appendChild(input);
  root.appendChild(label);
  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  updateColorWidget(el, nodeId, reader, callbacks);
}

function updateColorWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'color') {
    if (existing !== undefined) unmountWidget(el);
    mountColorWidget(el, nodeId, reader, callbacks);
    return;
  }
  existing.nodeId = nodeId;
  syncColorWidget(existing, reader);
}

// ---------------------------------------------------------------------------
// Date-Time Widget
// ---------------------------------------------------------------------------

function isoToDatetimeLocalValue(raw: string): string {
  const text = raw.trim();
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(text);
  if (match !== null) {
    return `${match[1]}T${match[2]}`;
  }
  return text;
}

function isoToDateValue(raw: string): string {
  const text = raw.trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  if (match !== null) {
    return match[1] ?? text;
  }
  return text;
}

function datetimeLocalToIso(value: string, isDate: boolean): string {
  const text = value.trim();
  if (isDate) return text.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) {
    return `${text}:00Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(text)) {
    return `${text}Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+$/.test(text)) {
    return `${text}Z`;
  }
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(text)) {
    return text;
  }
  return text;
}

function isDateWidgetValue(
  evaluated: EvaluatedJsonType | null,
  raw: string,
): boolean {
  if (evaluated?.format?.toLowerCase() === 'date') return true;
  return /^\d{4}-\d{2}-\d{2}$/.test(raw.trim());
}

function syncDatetimeWidget(
  state: DateTimeWidgetState,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const raw = readScalarText(reader, state.nodeId);
  const evaluated = callbacks.getEvaluatedType?.(reader, state.nodeId) ?? null;
  const isDate = isDateWidgetValue(evaluated, raw);
  state.isDate = isDate;
  const type = isDate ? 'date' : 'datetime-local';
  const nextValue = isDate
    ? isoToDateValue(raw)
    : isoToDatetimeLocalValue(raw);
  if (state.lastType !== type) {
    setTypeProperty(state.input, type);
    state.lastType = type;
  }
  if (state.lastValue !== nextValue || state.input.value !== nextValue) {
    state.input.value = nextValue;
    state.lastValue = nextValue;
  }
}

function mountDatetimeWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-datetime';
  applyRootWidgetStyle(root);
  root.style.padding = '0 2px';

  const input = doc.createElement('input') as HTMLInputElement;
  input.className = 'tt-json-datetime-input';
  applyCompactControlStyle(input, '16px');
  input.style.border = '0';
  input.style.backgroundColor = 'transparent';
  input.style.padding = '0 2px';

  const cleanups: Array<() => void> = [];
  const state: DateTimeWidgetState = {
    kind: 'datetime',
    nodeId,
    doc,
    cleanups,
    input,
    isDate: false,
    lastType: null,
    lastValue: null,
  };

  addPropagationStops(input, true, cleanups);
  addListener(
    input,
    'change',
    (event: Event): void => {
      stopEvent(event);
      const nextIso = datetimeLocalToIso(input.value, state.isDate);
      callbacks.onCommitScalar(state.nodeId, nextIso);
    },
    cleanups,
  );

  root.appendChild(input);
  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  updateDatetimeWidget(el, nodeId, reader, callbacks);
}

function updateDatetimeWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'datetime') {
    if (existing !== undefined) unmountWidget(el);
    mountDatetimeWidget(el, nodeId, reader, callbacks);
    return;
  }
  existing.nodeId = nodeId;
  syncDatetimeWidget(existing, reader, callbacks);
}

// ---------------------------------------------------------------------------
// URL Widget
// ---------------------------------------------------------------------------

function isSafeOpenUrl(url: string): boolean {
  const text = url.trim();
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x20) return false;
  }
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(text);
  if (match === null) return false;
  const scheme = (match[1] ?? '').toLowerCase();
  return scheme === 'http' || scheme === 'https' || scheme === 'mailto';
}

function syncUrlWidget(state: UrlWidgetState, reader: DocReader): void {
  const url = readScalarText(reader, state.nodeId);
  state.url = url;
  if (state.lastRenderedUrl !== url) {
    state.text.textContent = url;
    state.lastRenderedUrl = url;
  }
}

function mountUrlWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-url';
  applyRootWidgetStyle(root);

  const text = doc.createElement('span') as HTMLSpanElement;
  text.className = 'tt-json-url-text';
  applyTextStyle(text);

  const button = doc.createElement('button') as HTMLButtonElement;
  button.className = 'tt-json-url-open';
  setTypeProperty(button, 'button');
  button.textContent = '↗';
  applyCompactControlStyle(button, '12px');
  button.style.width = '12px';
  button.style.flex = '0 0 12px';
  button.style.fontSize = '10px';
  button.style.lineHeight = '10px';
  button.style.cursor = 'pointer';

  const cleanups: Array<() => void> = [];
  const state: UrlWidgetState = {
    kind: 'url',
    nodeId,
    doc,
    cleanups,
    text,
    button,
    url: '',
    lastRenderedUrl: null,
  };

  addPropagationStops(button, false, cleanups);
  addListener(
    button,
    'click',
    (event: Event): void => {
      stopEvent(event);
      if (!isSafeOpenUrl(state.url)) return;
      if (callbacks.onOpenUrl !== undefined) {
        callbacks.onOpenUrl(state.url, state.nodeId);
        return;
      }
      globalThis.window?.open?.(state.url, '_blank', 'noopener,noreferrer');
    },
    cleanups,
  );

  root.appendChild(text);
  root.appendChild(button);
  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  updateUrlWidget(el, nodeId, reader, callbacks);
}

function updateUrlWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'url') {
    if (existing !== undefined) unmountWidget(el);
    mountUrlWidget(el, nodeId, reader, callbacks);
    return;
  }
  existing.nodeId = nodeId;
  syncUrlWidget(existing, reader);
}

// ---------------------------------------------------------------------------
// Multiline Preview Widget
// ---------------------------------------------------------------------------

function buildMultilinePreview(text: string): {
  readonly display: string;
  readonly previewLen: number;
} {
  const singleLine = text.replace(/\r\n|\r|\n/g, '↵');
  const lineCount = text.split(/\r\n|\r|\n/).length;
  if (lineCount > 1) {
    return {
      display: `${singleLine} (${lineCount} lines)`,
      previewLen: singleLine.length,
    };
  }
  return {
    display: singleLine,
    previewLen: singleLine.length,
  };
}

function syncMultilineWidget(
  state: MultilineWidgetState,
  reader: DocReader,
): void {
  const text = readScalarText(reader, state.nodeId);
  const display = buildMultilinePreview(text).display;
  if (state.lastDisplay !== display) {
    state.preview.textContent = display;
    state.lastDisplay = display;
  }
}

function mountMultilineWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-multiline';
  applyRootWidgetStyle(root);

  const preview = doc.createElement('span') as HTMLSpanElement;
  preview.className = 'tt-json-multiline-preview';
  applyTextStyle(preview);

  const button = doc.createElement('button') as HTMLButtonElement;
  button.className = 'tt-json-multiline-expand';
  setTypeProperty(button, 'button');
  button.textContent = '⤢';
  applyCompactControlStyle(button, '14px');
  button.style.width = '14px';
  button.style.flex = '0 0 14px';
  button.style.fontSize = '10px';
  button.style.lineHeight = '12px';
  button.style.cursor = 'pointer';

  const cleanups: Array<() => void> = [];
  const state: MultilineWidgetState = {
    kind: 'multiline',
    nodeId,
    doc,
    cleanups,
    preview,
    button,
    lastDisplay: null,
  };

  addPropagationStops(button, false, cleanups);
  addListener(
    button,
    'click',
    (event: Event): void => {
      stopEvent(event);
      callbacks.onOpenMultiline?.(state.nodeId);
    },
    cleanups,
  );

  root.appendChild(preview);
  root.appendChild(button);
  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  updateMultilineWidget(el, nodeId, reader, callbacks);
}

function updateMultilineWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'multiline') {
    if (existing !== undefined) unmountWidget(el);
    mountMultilineWidget(el, nodeId, reader, callbacks);
    return;
  }
  existing.nodeId = nodeId;
  syncMultilineWidget(existing, reader);
}

// ---------------------------------------------------------------------------
// Descriptor Factory
// ---------------------------------------------------------------------------

export function createJsonAtomicWidgetSlots(
  callbacks: JsonWidgetCallbacks,
): ReadonlyMap<string, DomSlotDescriptor> {
  const styleSheet = createSharedWidgetStyleSheet();

  const enumDescriptor: DomSlotDescriptor = {
    poolKey: JSON_WIDGET_ENUM,
    fastScrollFallback: 'placeholder',
    styleSheet,
    measure(reader: DocReader, nodeId: NodeId, maxWidth: number): Size {
      const options = collectEnumOptions(callbacks, reader, nodeId);
      let maxLen = 0;
      for (const value of options) {
        const length = formatOptionLabel(value).length;
        if (length > maxLen) maxLen = length;
      }
      return {
        width: clampSize(maxLen * 7 + 26, 64, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountEnumWidget(el, nodeId, reader, callbacks);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateEnumWidget(el, nodeId, reader, callbacks);
    },
    unmount(el: HTMLElement): void {
      unmountWidget(el);
    },
  };

  const colorDescriptor: DomSlotDescriptor = {
    poolKey: JSON_WIDGET_COLOR,
    fastScrollFallback: 'placeholder',
    styleSheet,
    measure(reader: DocReader, nodeId: NodeId, maxWidth: number): Size {
      const label = readScalarText(reader, nodeId);
      return {
        width: clampSize(label.length * 7 + 34, 86, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountColorWidget(el, nodeId, reader, callbacks);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateColorWidget(el, nodeId, reader, callbacks);
    },
    unmount(el: HTMLElement): void {
      unmountWidget(el);
    },
  };

  const datetimeDescriptor: DomSlotDescriptor = {
    poolKey: JSON_WIDGET_DATETIME,
    fastScrollFallback: 'placeholder',
    styleSheet,
    measure(reader: DocReader, nodeId: NodeId, maxWidth: number): Size {
      const raw = readScalarText(reader, nodeId);
      const evaluated = callbacks.getEvaluatedType?.(reader, nodeId) ?? null;
      const isDate = isDateWidgetValue(evaluated, raw);
      return {
        width: clampSize(isDate ? 116 : 162, 96, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountDatetimeWidget(el, nodeId, reader, callbacks);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateDatetimeWidget(el, nodeId, reader, callbacks);
    },
    unmount(el: HTMLElement): void {
      unmountWidget(el);
    },
  };

  const urlDescriptor: DomSlotDescriptor = {
    poolKey: JSON_WIDGET_URL,
    fastScrollFallback: 'placeholder',
    styleSheet,
    measure(reader: DocReader, nodeId: NodeId, maxWidth: number): Size {
      const url = readScalarText(reader, nodeId);
      return {
        width: clampSize(url.length * 7 + 26, 80, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountUrlWidget(el, nodeId, reader, callbacks);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateUrlWidget(el, nodeId, reader, callbacks);
    },
    unmount(el: HTMLElement): void {
      unmountWidget(el);
    },
  };

  const multilineDescriptor: DomSlotDescriptor = {
    poolKey: JSON_WIDGET_MULTILINE,
    fastScrollFallback: 'placeholder',
    styleSheet,
    measure(reader: DocReader, nodeId: NodeId, maxWidth: number): Size {
      const text = readScalarText(reader, nodeId);
      const previewLen = buildMultilinePreview(text).previewLen;
      return {
        width: clampSize(previewLen * 7 + 30, 90, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountMultilineWidget(el, nodeId, reader, callbacks);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateMultilineWidget(el, nodeId, reader, callbacks);
    },
    unmount(el: HTMLElement): void {
      unmountWidget(el);
    },
  };

  return new Map<string, DomSlotDescriptor>([
    [JSON_WIDGET_ENUM, enumDescriptor],
    [JSON_WIDGET_COLOR, colorDescriptor],
    [JSON_WIDGET_DATETIME, datetimeDescriptor],
    [JSON_WIDGET_URL, urlDescriptor],
    [JSON_WIDGET_MULTILINE, multilineDescriptor],
  ]);
}
