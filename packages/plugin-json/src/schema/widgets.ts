import {
  FLAG_IS_KEY,
  FocusStack,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type { DomSlotDescriptor, Size } from '@typetree/layout-renderer';
import {
  createNumberScrubberControl,
  createOverlayPortalManager,
  formatColor,
  openColorPickerPopover,
  openComboboxPopover,
  openDateTimePickerPopover,
  parseCssColor,
  parseIsoDateTime,
  renderIconSvg,
  type ColorPickerPopoverOptions,
  type ComboboxOption,
  type ComboboxPopoverOptions,
  type DateTimePickerPopoverOptions,
  type NumberScrubberHandle,
  type OverlayPortalManager,
  type PortalHandle,
} from '@typetree/ui-shell/controls';

import {
  materializeJsonValue,
  readJsonNumberRaw,
  readJsonString,
  type EvaluatedJsonType,
} from '../contracts.js';

// ---------------------------------------------------------------------------
// Widget Slot Keys & Shared Style Sheet
// ---------------------------------------------------------------------------

export const JSON_WIDGET_ENUM = 'json.widget.enum' as const;
export const JSON_WIDGET_COLOR = 'json.widget.color' as const;
export const JSON_WIDGET_DATETIME = 'json.widget.datetime' as const;
export const JSON_WIDGET_SLIDER = 'json.widget.slider' as const;
export const JSON_WIDGET_URL = 'json.widget.url' as const;
export const JSON_WIDGET_MULTILINE = 'json.widget.multiline' as const;

export const JSON_WIDGET_STYLE_CSS: string = `
.tt-json-widget {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 3px;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0 4px;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 0px);
  background-color: var(--tt-bg-elevated, oklch(0.25 0 0));
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: var(--tt-slot-font, 11px);
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  box-shadow: none;
  outline: none;
  appearance: none;
  -webkit-appearance: none;
}
.tt-json-widget[aria-expanded="true"] {
  border-color: var(--tt-focus-ring, var(--tt-selection));
}
.tt-json-widget [data-icon] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  line-height: 0;
  box-shadow: none;
}
.tt-json-widget svg {
  display: block;
  flex: none;
  stroke-linecap: square;
  stroke-linejoin: miter;
  box-shadow: none;
}
.tt-json-widget-enum {
  justify-content: space-between;
  gap: 2px;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0 2px 0 4px;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 0px);
  background-color: var(--tt-bg-sunken, oklch(0.19 0 0));
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: var(--tt-slot-font, 11px);
  line-height: 1;
  box-shadow: none;
  cursor: pointer;
}
.tt-json-widget-enum:hover {
  border-color: var(--tt-border-strong, oklch(0.38 0 0));
}
.tt-json-widget-enum[data-invalid="true"] {
  border-color: var(--tt-hue-red-stroke, oklch(0.60 0.16 25));
  color: var(--tt-hue-red-fg, oklch(0.72 0.16 25));
}
.tt-json-widget-enum:disabled {
  color: var(--tt-fg-muted, oklch(0.56 0 0));
}
.tt-json-enum-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: inherit;
  line-height: 1;
}
.tt-json-enum-chevron {
  color: var(--tt-fg-muted, oklch(0.56 0 0));
}
.tt-json-widget-color {
  gap: 2px;
  padding: 0 2px 0 4px;
}
.tt-json-color-trigger {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--tt-radius, 0px);
  background-color: transparent;
  color: inherit;
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: inherit;
  line-height: 1;
  box-shadow: none;
  outline: none;
  cursor: pointer;
}
.tt-json-color-swatch-frame {
  position: relative;
  display: block;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border-strong, oklch(0.38 0 0));
  border-radius: var(--tt-radius, 0px);
  background: repeating-conic-gradient(var(--tt-bg-sunken, oklch(0.19 0 0)) 0% 25%, var(--tt-border, oklch(0.30 0 0)) 0% 50%) 50% / 6px 6px;
  overflow: hidden;
  box-shadow: none;
}
.tt-json-color-swatch {
  position: absolute;
  inset: 0;
  display: block;
  border-radius: 0px;
  box-shadow: none;
}
.tt-json-color-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  color: var(--tt-fg, oklch(0.78 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: inherit;
  line-height: 1;
}
.tt-json-widget-datetime {
  justify-content: flex-start;
  gap: 3px;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0 4px;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 0px);
  background-color: var(--tt-bg-elevated, oklch(0.25 0 0));
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: var(--tt-slot-font, 11px);
  line-height: 1;
  box-shadow: none;
  cursor: pointer;
}
.tt-json-widget-datetime:hover {
  border-color: var(--tt-border-strong, oklch(0.38 0 0));
}
.tt-json-datetime-icon {
  color: var(--tt-fg-muted, oklch(0.56 0 0));
}
.tt-json-datetime-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tt-fg-bright, oklch(0.92 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: inherit;
  line-height: 1;
}
.tt-json-widget-slider {
  width: 100%;
  height: 100%;
  gap: 0;
  padding: 0;
  border: 0;
  border-radius: var(--tt-radius, 0px);
  background: transparent;
  overflow: hidden;
  box-shadow: none;
}
.tt-json-widget-slider .tt-num {
  width: 100%;
  height: 100%;
  border-radius: var(--tt-radius, 0px);
  font-size: inherit;
  line-height: 1;
}
.tt-json-widget-slider .tt-num-readout {
  padding: 0 4px;
}
.tt-json-widget-slider .tt-num-edit {
  height: 100%;
  font-size: inherit;
  line-height: 1;
}
.tt-json-widget-url {
  gap: 3px;
  padding: 0 2px 0 4px;
}
.tt-json-url-dot {
  display: block;
  width: 6px;
  height: 6px;
  flex: 0 0 6px;
  border-radius: 50%;
  background-color: var(--tt-fg-muted, oklch(0.56 0 0));
  box-shadow: none;
}
.tt-json-url-dot[data-protocol="https"] {
  background-color: var(--tt-hue-green-fg, oklch(0.66 0.12 148));
}
.tt-json-url-dot[data-protocol="http"] {
  background-color: var(--tt-hue-amber-fg, oklch(0.74 0.12 82));
}
.tt-json-url-dot[data-protocol="other"] {
  background-color: var(--tt-fg-muted, oklch(0.56 0 0));
}
.tt-json-url-text,
.tt-json-multiline-preview {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tt-fg, oklch(0.78 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: inherit;
  line-height: 1;
}
.tt-json-multiline-badge {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  height: 14px;
  padding: 0 3px;
  border: 1px solid var(--tt-border, oklch(0.30 0 0));
  border-radius: var(--tt-radius, 0px);
  background-color: var(--tt-bg-sunken, oklch(0.19 0 0));
  color: var(--tt-fg-muted, oklch(0.56 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 9px;
  line-height: 12px;
  box-shadow: none;
}
.tt-json-widget-multiline {
  gap: 3px;
  padding: 0 2px 0 4px;
}
.tt-json-widget-copy,
.tt-json-url-open,
.tt-json-multiline-expand {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 14px;
  height: 14px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--tt-radius, 0px);
  background-color: transparent;
  color: var(--tt-fg-muted, oklch(0.56 0 0));
  font-family: var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 10px;
  line-height: 1;
  box-shadow: none;
  outline: none;
  cursor: pointer;
}
.tt-json-widget-copy:hover,
.tt-json-url-open:hover,
.tt-json-multiline-expand:hover {
  background-color: var(--tt-bg-hover, var(--tt-bg-sunken, oklch(0.19 0 0)));
  color: var(--tt-fg-bright, oklch(0.92 0 0));
}
.tt-json-widget :focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-selection));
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
  readonly onSelectNode?: (nodeId: NodeId) => void;
  readonly onEditNode?: (nodeId: NodeId) => void;
  readonly onOpenMultiline?: (nodeId: NodeId) => void;
  readonly onOpenUrl?: (url: string, nodeId: NodeId) => void;
  readonly isNodeArmed?: (nodeId: NodeId) => boolean;
  readonly restoreFocusEl?: () => HTMLElement | null;
  readonly getEvaluatedType?: (
    reader: DocReader,
    nodeId: NodeId,
  ) => EvaluatedJsonType | null;
  readonly portal?: OverlayPortalManager;
  readonly getDocumentColors?: () => readonly string[];
  readonly subscribeCamera?: (cb: () => void) => () => void;
}

export type JsonAtomicWidgetSlotsOptions = JsonWidgetCallbacks;

export interface JsonAtomicWidgetSlotMap
  extends ReadonlyMap<string, DomSlotDescriptor> {
  activateWidget(nodeId: NodeId): boolean;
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
    case 'slider':
      if (reader.subKind(nodeId) === ScalarSubKind.Number) {
        return JSON_WIDGET_SLIDER;
      }
      break;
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

  const minimum = evaluated?.minimum;
  const maximum = evaluated?.maximum;
  if (
    reader.subKind(nodeId) === ScalarSubKind.Number &&
    minimum !== undefined &&
    maximum !== undefined &&
    Number.isFinite(minimum) &&
    Number.isFinite(maximum) &&
    maximum > minimum &&
    maximum - minimum <= 10_000
  ) {
    return JSON_WIDGET_SLIDER;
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
// Shared DOM / Portal / Styling Helpers
// ---------------------------------------------------------------------------

const defaultPortalsByDoc = new WeakMap<Document, OverlayPortalManager>();

function getPortal(
  callbacks: JsonWidgetCallbacks,
  doc: Document,
): OverlayPortalManager {
  if (callbacks.portal !== undefined) return callbacks.portal;
  let portal = defaultPortalsByDoc.get(doc);
  if (portal === undefined) {
    portal = createOverlayPortalManager(new FocusStack(), doc);
    defaultPortalsByDoc.set(doc, portal);
  }
  return portal;
}

const RADIUS_TOKEN = 'var(--tt-radius, 0px)';
const BORDER_TOKEN = '1px solid var(--tt-border, oklch(0.30 0 0))';
const BORDER_STRONG_TOKEN = '1px solid var(--tt-border-strong, oklch(0.38 0 0))';
const MONO_TOKEN =
  "var(--tt-font-mono, 'JetBrains Mono', ui-monospace, monospace)";
const CHECKERBOARD_BACKDROP =
  'repeating-conic-gradient(var(--tt-bg-sunken, oklch(0.19 0 0)) 0% 25%, var(--tt-border, oklch(0.30 0 0)) 0% 50%) 50% / 6px 6px';

type WithOutsideClick<T> = T & {
  readonly outsideClick?: 'swallow' | 'passthrough' | 'none';
};

interface SelectionModifierEvent extends Event {
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}

interface KeyedEvent extends Event {
  readonly key?: string;
}

function hasSelectionModifier(event: Event): boolean {
  const modified: SelectionModifierEvent = event;
  return Boolean(modified.shiftKey || modified.ctrlKey || modified.metaKey);
}

function readEventKey(event: Event): string | undefined {
  const keyed: KeyedEvent = event;
  return keyed.key;
}

function isNodeArmed(
  callbacks: JsonWidgetCallbacks,
  nodeId: NodeId,
): boolean {
  return callbacks.isNodeArmed === undefined
    ? true
    : Boolean(callbacks.isNodeArmed(nodeId));
}

function resolveRestoreFocusEl(
  callbacks: JsonWidgetCallbacks,
  fallbackEl: HTMLElement | null,
): HTMLElement | null {
  return callbacks.restoreFocusEl !== undefined
    ? callbacks.restoreFocusEl()
    : fallbackEl;
}

function targetElement(event: Event): Element | null {
  const target = event.target;
  if (target === null || target === undefined) return null;
  if (typeof Element !== 'undefined' && target instanceof Element) {
    return target;
  }
  return null;
}

function eventTargetMatches(event: Event, selector: string): boolean {
  const el = targetElement(event);
  return (
    el !== null &&
    typeof el.matches === 'function' &&
    el.matches(selector)
  );
}

function eventTargetClosest(event: Event, selector: string): Element | null {
  const el = targetElement(event);
  if (el === null || typeof el.closest !== 'function') return null;
  return el.closest(selector);
}

function elementHasClass(el: HTMLElement, className: string): boolean {
  const withList = el as unknown as {
    classList?: { contains?: (token: string) => boolean };
    className?: unknown;
  };
  if (typeof withList.classList?.contains === 'function') {
    return withList.classList.contains(className);
  }
  if (typeof withList.className === 'string') {
    return withList.className.split(/\s+/).includes(className);
  }
  return false;
}

function findDescendantByClass(
  root: HTMLElement,
  className: string,
): HTMLElement | null {
  if (typeof root.querySelector === 'function') {
    return root.querySelector<HTMLElement>(`.${className}`);
  }
  const stack: HTMLElement[] = [];
  const pushChildren = (parent: HTMLElement): void => {
    const children = (parent as unknown as { children?: ArrayLike<HTMLElement> })
      .children;
    if (children === undefined) return;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (child !== undefined) stack.push(child);
    }
  };
  pushChildren(root);
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) continue;
    if (elementHasClass(next, className)) return next;
    pushChildren(next);
  }
  return null;
}

function createSyntheticEnterKeyEvent(target: HTMLElement): Event {
  const isDomElement =
    typeof Element !== 'undefined' && target instanceof Element;
  if (isDomElement && typeof KeyboardEvent === 'function') {
    try {
      return new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: false,
        cancelable: true,
      });
    } catch {
      // Fall through to generic Event construction.
    }
  }
  if (isDomElement && typeof Event === 'function') {
    const event = new Event('keydown', {
      bubbles: false,
      cancelable: true,
    });
    Object.defineProperty(event, 'key', {
      value: 'Enter',
      enumerable: true,
      configurable: true,
    });
    return event;
  }
  const fallback = {
    type: 'keydown',
    key: 'Enter',
    bubbles: false,
    cancelable: true,
    defaultPrevented: false,
    target: null as EventTarget | null,
    currentTarget: null as EventTarget | null,
    preventDefault() {
      fallback.defaultPrevented = true;
    },
    stopPropagation() {},
  };
  return fallback as unknown as Event;
}

interface BaseWidgetState {
  readonly kind: string;
  nodeId: NodeId;
  lastRev: number;
  readonly doc: Document;
  readonly cleanups: Array<() => void>;
  readonly callbacks: JsonWidgetCallbacks;
  readonly registry: WidgetRegistry;
  activePortal: PortalHandle | null;
}

interface EnumWidgetState extends BaseWidgetState {
  readonly kind: 'enum';
  readonly trigger: HTMLButtonElement;
  readonly label: HTMLSpanElement;
  readonly chevron: HTMLSpanElement;
  options: ComboboxOption<unknown>[];
  currentValue: unknown;
  lastOptionSignature: string | null;
  lastEncodedValue: string | null;
  armedAtDown: boolean | null;
}

interface ColorWidgetState extends BaseWidgetState {
  readonly kind: 'color';
  readonly root: HTMLDivElement;
  readonly trigger: HTMLButtonElement;
  readonly swatch: HTMLSpanElement;
  readonly label: HTMLSpanElement;
  readonly copyButton: HTMLButtonElement;
  readonly copyIcon: HTMLSpanElement;
  raw: string;
  lastRaw: string | null;
  armedAtDown: boolean | null;
}

interface DateTimeWidgetState extends BaseWidgetState {
  readonly kind: 'datetime';
  readonly trigger: HTMLButtonElement;
  readonly icon: HTMLSpanElement;
  readonly label: HTMLSpanElement;
  mode: 'date' | 'datetime';
  lastMode: 'date' | 'datetime' | null;
  raw: string;
  lastRaw: string | null;
  armedAtDown: boolean | null;
}

interface SliderWidgetState extends BaseWidgetState {
  readonly kind: 'slider';
  readonly root: HTMLDivElement;
  scrubber: NumberScrubberHandle | null;
  lastBoundsKey: string | null;
  lastRaw: string | null;
  min: number | undefined;
  max: number | undefined;
  step: number;
  integer: boolean;
  armedAtDown: boolean | null;
  selectedInDown: boolean;
  modifierBypass: boolean;
}

interface UrlWidgetState extends BaseWidgetState {
  readonly kind: 'url';
  readonly root: HTMLDivElement;
  readonly dot: HTMLSpanElement;
  readonly text: HTMLSpanElement;
  readonly copyButton: HTMLButtonElement;
  readonly copyIcon: HTMLSpanElement;
  readonly openButton: HTMLButtonElement;
  url: string;
  lastRenderedUrl: string | null;
}

interface MultilineWidgetState extends BaseWidgetState {
  readonly kind: 'multiline';
  readonly root: HTMLDivElement;
  readonly badge: HTMLSpanElement;
  readonly preview: HTMLSpanElement;
  readonly expandButton: HTMLButtonElement;
  lastRaw: string | null;
}

type JsonWidgetState =
  | EnumWidgetState
  | ColorWidgetState
  | DateTimeWidgetState
  | SliderWidgetState
  | UrlWidgetState
  | MultilineWidgetState;

interface WidgetRegistry {
  readonly liveByNode: Map<NodeId, JsonWidgetState[]>;
}

const mountedWidgetStates = new WeakMap<HTMLElement, JsonWidgetState>();
const globalWidgetRegistry: WidgetRegistry = { liveByNode: new Map() };

function createWidgetRegistry(): WidgetRegistry {
  return { liveByNode: new Map() };
}

function primaryElementOfState(state: JsonWidgetState): HTMLElement {
  switch (state.kind) {
    case 'enum':
    case 'color':
    case 'datetime':
      return state.trigger;
    case 'slider':
    case 'url':
    case 'multiline':
      return state.root;
  }
}

function addStateToRegistry(
  registry: WidgetRegistry,
  state: JsonWidgetState,
): void {
  let list = registry.liveByNode.get(state.nodeId);
  if (list === undefined) {
    list = [];
    registry.liveByNode.set(state.nodeId, list);
  }
  const existingIndex = list.indexOf(state);
  if (existingIndex >= 0) list.splice(existingIndex, 1);
  list.push(state);
}

function removeStateFromRegistry(
  registry: WidgetRegistry,
  state: JsonWidgetState,
): void {
  const list = registry.liveByNode.get(state.nodeId);
  if (list === undefined) return;
  const index = list.indexOf(state);
  if (index >= 0) list.splice(index, 1);
  if (list.length === 0) registry.liveByNode.delete(state.nodeId);
}

function registerMountedState(state: JsonWidgetState): void {
  addStateToRegistry(globalWidgetRegistry, state);
  addStateToRegistry(state.registry, state);
}

function unregisterMountedState(state: JsonWidgetState): void {
  removeStateFromRegistry(globalWidgetRegistry, state);
  removeStateFromRegistry(state.registry, state);
}

function reindexMountedState(state: JsonWidgetState, nextNodeId: NodeId): void {
  if (state.nodeId === nextNodeId) return;
  unregisterMountedState(state);
  state.nodeId = nextNodeId;
  registerMountedState(state);
}

function findLiveState(
  registry: WidgetRegistry,
  nodeId: NodeId,
): JsonWidgetState | undefined {
  const list = registry.liveByNode.get(nodeId);
  if (list === undefined || list.length === 0) return undefined;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const candidate = list[i];
    if (
      candidate !== undefined &&
      primaryElementOfState(candidate).isConnected !== false
    ) {
      return candidate;
    }
  }
  return undefined;
}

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
  capture = false,
): void {
  target.addEventListener(type, listener, capture);
  cleanups.push(() => {
    target.removeEventListener(type, listener, capture);
  });
}

interface ControlPropagationOptions {
  readonly includeClick?: boolean;
  readonly preventMouseDownDefault?: boolean;
}

function addControlPropagationStops(
  target: EventTarget,
  cleanups: Array<() => void>,
  options: ControlPropagationOptions = {},
): void {
  addListener(
    target,
    'pointerdown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
    },
    cleanups,
  );
  addListener(
    target,
    'mousedown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      if (options.preventMouseDownDefault === true) event.preventDefault();
      stopEvent(event);
    },
    cleanups,
  );
  if (options.includeClick === true) {
    addListener(
      target,
      'click',
      (event: Event): void => {
        if (hasSelectionModifier(event)) return;
        stopEvent(event);
      },
      cleanups,
    );
  }
  addListener(
    target,
    'dblclick',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
    },
    cleanups,
  );
}

function activateJsonWidgetState(state: JsonWidgetState): boolean {
  const callbacks = state.callbacks;
  switch (state.kind) {
    case 'enum':
      if (state.activePortal === null || !state.activePortal.isOpen) {
        openEnumPopover(state, callbacks);
      }
      return true;
    case 'color':
      if (state.activePortal === null || !state.activePortal.isOpen) {
        openColorPopover(state, callbacks);
      }
      return true;
    case 'datetime':
      if (state.activePortal === null || !state.activePortal.isOpen) {
        openDatetimePopover(state, callbacks);
      }
      return true;
    case 'slider':
      return enterSliderEdit(state);
    case 'url':
      if (callbacks.onEditNode !== undefined) {
        callbacks.onEditNode(state.nodeId);
        return true;
      }
      return false;
    case 'multiline':
      callbacks.onSelectNode?.(state.nodeId);
      if (callbacks.onOpenMultiline !== undefined) {
        callbacks.onOpenMultiline(state.nodeId);
        return true;
      }
      return false;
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

function removeElementAttribute(el: HTMLElement, name: string): void {
  const target = el as unknown as {
    removeAttribute?: (attr: string) => void;
    attributes?: Record<string, string>;
  };
  if (typeof target.removeAttribute === 'function') {
    target.removeAttribute(name);
    return;
  }
  if (target.attributes !== undefined) {
    delete target.attributes[name];
  }
}

function closePortalForState(state: BaseWidgetState): void {
  const handle = state.activePortal;
  state.activePortal = null;
  if (handle !== null) {
    try {
      handle.close('programmatic');
    } catch {
      // Ignore portal close failures.
    }
  }
}

function unmountWidget(el: HTMLElement): void {
  const state = mountedWidgetStates.get(el);
  if (state !== undefined) {
    const activePortal = state.activePortal;
    state.activePortal = null;
    if (activePortal !== null) {
      try {
        activePortal.close('programmatic');
      } catch {
        // Continue disposing remaining listeners.
      }
    }
    for (const dispose of state.cleanups) {
      try {
        dispose();
      } catch {
        // Continue disposing the remaining listeners.
      }
    }
    state.cleanups.length = 0;
    unregisterMountedState(state);
    mountedWidgetStates.delete(el);
  }
  clearElement(el);
}

const WIDGET_ICON_SIZE = 12;
const WIDGET_FONT_SIZE_TOKEN = 'var(--tt-slot-font, 11px)';

function renderCrispWidgetIconSvg(
  iconName: string,
  size = WIDGET_ICON_SIZE,
): string {
  const strokeWidth = Math.round((24 / size) * 100) / 100;
  return renderIconSvg(iconName, size, strokeWidth)
    .replace(/stroke-linecap="[^"]*"/g, 'stroke-linecap="square"')
    .replace(/stroke-linejoin="[^"]*"/g, 'stroke-linejoin="miter"');
}

function applyWidgetRootStyle(
  el: HTMLElement,
  background: string,
): void {
  const style = el.style;
  style.boxSizing = 'border-box';
  style.display = 'flex';
  style.alignItems = 'center';
  style.gap = '3px';
  style.width = '100%';
  style.height = '100%';
  style.margin = '0';
  style.padding = '0 4px';
  style.border = BORDER_TOKEN;
  style.borderRadius = RADIUS_TOKEN;
  style.backgroundColor = background;
  style.color = 'var(--tt-fg-bright, oklch(0.92 0 0))';
  style.fontFamily = MONO_TOKEN;
  style.fontSize = WIDGET_FONT_SIZE_TOKEN;
  style.lineHeight = '1';
  style.whiteSpace = 'nowrap';
  style.overflow = 'hidden';
  style.boxShadow = 'none';
  style.outline = 'none';
}

function applyIconButtonStyle(el: HTMLElement): void {
  const style = el.style;
  style.boxSizing = 'border-box';
  style.display = 'inline-flex';
  style.alignItems = 'center';
  style.justifyContent = 'center';
  style.flex = 'none';
  style.width = '14px';
  style.height = '14px';
  style.margin = '0';
  style.padding = '0';
  style.border = '0';
  style.borderRadius = RADIUS_TOKEN;
  style.backgroundColor = 'transparent';
  style.color = 'var(--tt-fg-muted, oklch(0.56 0 0))';
  style.fontFamily = MONO_TOKEN;
  style.fontSize = '10px';
  style.lineHeight = '1';
  style.boxShadow = 'none';
  style.outline = 'none';
  style.cursor = 'pointer';
}

function applyIconSpanStyle(span: HTMLSpanElement): void {
  const style = span.style;
  style.display = 'inline-flex';
  style.alignItems = 'center';
  style.justifyContent = 'center';
  style.flex = 'none';
  style.lineHeight = '0';
  style.boxShadow = 'none';
}

function applyEllipsisTextStyle(el: HTMLElement): void {
  const style = el.style;
  style.flex = '1 1 auto';
  style.minWidth = '0';
  style.overflow = 'hidden';
  style.textOverflow = 'ellipsis';
  style.whiteSpace = 'nowrap';
  style.fontFamily = MONO_TOKEN;
  style.fontSize = 'inherit';
  style.lineHeight = '1';
  style.boxShadow = 'none';
}

function createIconSpan(
  doc: Document,
  className: string,
  iconName: string,
  size: number,
): HTMLSpanElement {
  const span = doc.createElement('span') as HTMLSpanElement;
  span.className = className;
  span.setAttribute('aria-hidden', 'true');
  span.setAttribute('data-icon', iconName);
  span.innerHTML = renderCrispWidgetIconSvg(iconName, size);
  applyIconSpanStyle(span);
  return span;
}

function attachCopyButtonBehavior(
  button: HTMLButtonElement,
  icon: HTMLSpanElement,
  getText: () => string,
  cleanups: Array<() => void>,
  onActivated?: () => void,
): void {
  let feedbackTimer: ReturnType<typeof setTimeout> | null = null;
  const clearFeedbackTimer = (): void => {
    if (feedbackTimer !== null) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
  };
  cleanups.push(clearFeedbackTimer);
  addListener(
    button,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      const text = getText();
      try {
        const nav = (
          globalThis as {
            navigator?: {
              clipboard?: {
                writeText?: (value: string) => unknown;
              };
            };
          }
        ).navigator;
        const clipboard = nav?.clipboard;
        const writeText = clipboard?.writeText;
        if (typeof writeText === 'function') {
          Promise.resolve(writeText.call(clipboard, text)).catch(() => {});
        }
      } catch {
        // Clipboard access may be unavailable or restricted.
      }
      clearFeedbackTimer();
      icon.setAttribute('data-icon', 'check');
      icon.innerHTML = renderCrispWidgetIconSvg('check', WIDGET_ICON_SIZE);
      feedbackTimer = setTimeout(() => {
        feedbackTimer = null;
        icon.setAttribute('data-icon', 'copy');
        icon.innerHTML = renderCrispWidgetIconSvg('copy', WIDGET_ICON_SIZE);
      }, 1000);
      onActivated?.();
    },
    cleanups,
  );
}

function clampSize(value: number, min: number, maxWidth: number): number {
  const upper = Number.isFinite(maxWidth)
    ? Math.max(0, Math.floor(maxWidth))
    : maxWidth;
  return Math.ceil(Math.min(Math.max(value, min), upper));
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

function readNumberRaw(reader: DocReader, nodeId: NodeId): string {
  if (
    reader.exists(nodeId) &&
    reader.kind(nodeId) === NodeKind.Scalar &&
    reader.subKind(nodeId) === ScalarSubKind.Number
  ) {
    return readJsonNumberRaw(reader, nodeId);
  }
  return readScalarText(reader, nodeId);
}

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

function valuesEqual(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || encodeOptionValue(a) === encodeOptionValue(b);
}

function padTwo(value: number): string {
  return String(Math.trunc(Math.abs(value))).padStart(2, '0');
}

function padFour(value: number): string {
  const abs = Math.trunc(Math.abs(value));
  const text = String(abs).padStart(4, '0');
  return value < 0 ? `-${text}` : text;
}

function resolveDateTimeMode(
  evaluated: EvaluatedJsonType | null,
  raw: string,
): 'date' | 'datetime' {
  return evaluated?.format?.toLowerCase() === 'date' ||
    /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())
    ? 'date'
    : 'datetime';
}

function formatDateTimeChipLabel(
  raw: string,
  mode: 'date' | 'datetime',
): string {
  const parsed = parseIsoDateTime(raw);
  if (parsed === null) return raw;
  const datePart = `${padFour(parsed.year)}-${padTwo(parsed.month)}-${padTwo(parsed.day)}`;
  if (mode === 'date') return datePart;
  const base = `${datePart} ${padTwo(parsed.hour)}:${padTwo(parsed.minute)}:${padTwo(parsed.second)}`;
  const fraction =
    parsed.fractionalDigits.length > 0 ? `.${parsed.fractionalDigits}` : '';
  let suffix = '';
  if (parsed.isUtc && parsed.tzOffsetMinutes === 0) {
    suffix = ' UTC';
  } else if (parsed.tzOffsetMinutes !== null) {
    const offset = parsed.tzOffsetMinutes;
    const abs = Math.abs(offset);
    suffix = ` ${offset < 0 ? '-' : '+'}${padTwo(Math.floor(abs / 60))}:${padTwo(abs % 60)}`;
  }
  return `${base}${fraction}${suffix}`;
}

function isSafeOpenUrl(url: string): boolean {
  if (url.length === 0) return false;
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url);
  if (match === null) return false;
  const scheme = (match[1] ?? '').toLowerCase();
  return scheme === 'http' || scheme === 'https' || scheme === 'mailto';
}

function resolveUrlProtocol(url: string): 'https' | 'http' | 'other' {
  const trimmed = url.trim().toLowerCase();
  if (trimmed.startsWith('https:')) return 'https';
  if (trimmed.startsWith('http:')) return 'http';
  return 'other';
}

const URL_DOT_COLORS = {
  https: 'var(--tt-hue-green-fg, oklch(0.66 0.12 148))',
  http: 'var(--tt-hue-amber-fg, oklch(0.74 0.12 82))',
  other: 'var(--tt-fg-muted, oklch(0.56 0 0))',
} as const;

function buildMultilinePreview(text: string): {
  readonly preview: string;
  readonly previewLen: number;
  readonly lineCount: number;
} {
  const preview = text.replace(/\r\n|\r|\n/g, '↵');
  const lineCount = text.split(/\r\n|\r|\n/).length;
  return {
    preview,
    previewLen: preview.length,
    lineCount,
  };
}

// ---------------------------------------------------------------------------
// Enum Trigger Chip
// ---------------------------------------------------------------------------

interface EnumOptionsResult {
  readonly options: ComboboxOption<unknown>[];
  readonly signature: string;
  readonly invalid: boolean;
}

function buildEnumOptions(
  evaluated: EvaluatedJsonType | null,
  current: unknown,
): EnumOptionsResult {
  const options: ComboboxOption<unknown>[] = [];
  const enumValues = evaluated?.enumValues;
  const hasEnumSet = enumValues !== undefined && enumValues.length > 0;
  let currentPresent = false;
  if (enumValues !== undefined) {
    for (let i = 0; i < enumValues.length; i += 1) {
      const value = enumValues[i];
      const label = formatOptionLabel(value);
      options.push({
        id: `enum-option-${i}`,
        value,
        label,
      });
      if (valuesEqual(value, current)) currentPresent = true;
    }
  }
  const invalid = hasEnumSet && !currentPresent;
  if (!currentPresent) {
    if (invalid) {
      options.push({
        id: 'enum-option-current',
        value: current,
        label: formatOptionLabel(current),
        invalidCurrent: true,
      });
    } else {
      options.push({
        id: 'enum-option-current',
        value: current,
        label: formatOptionLabel(current),
      });
    }
  }
  const signature = options
    .map(
      (option) =>
        `${option.invalidCurrent === true ? '!' : ''}${encodeOptionValue(option.value)}:${option.label}`,
    )
    .join('\u0000');
  return { options, signature, invalid };
}

function openEnumPopover(
  state: EnumWidgetState,
  callbacks: JsonWidgetCallbacks,
): void {
  if (state.activePortal !== null) {
    closePortalForState(state);
  }
  const trigger = state.trigger;
  const portal = getPortal(callbacks, state.doc);
  const options: WithOutsideClick<ComboboxPopoverOptions<unknown>> = {
    anchor: { kind: 'dom', el: trigger },
    options: state.options,
    value: state.currentValue,
    equals: (a, b) =>
      Object.is(a, b) || encodeOptionValue(a) === encodeOptionValue(b),
    searchable: state.options.length > 6,
    scrollBehavior: 'dismiss',
    outsideClick: 'swallow',
    restoreFocusEl: resolveRestoreFocusEl(callbacks, trigger),
    subscribeCamera: callbacks.subscribeCamera,
    onSelect(opt) {
      state.activePortal = null;
      trigger.setAttribute('aria-expanded', 'false');
      callbacks.onCommitScalar(state.nodeId, opt.value);
    },
    onCancel() {
      state.activePortal = null;
      trigger.setAttribute('aria-expanded', 'false');
    },
  };
  const handle = openComboboxPopover<unknown>(portal, options);
  if (handle.isOpen) {
    state.activePortal = handle;
    trigger.setAttribute('aria-expanded', 'true');
  } else {
    state.activePortal = null;
    trigger.setAttribute('aria-expanded', 'false');
  }
}

function syncEnumWidget(
  state: EnumWidgetState,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const current = materializeJsonValue(reader, state.nodeId);
  const evaluated = callbacks.getEvaluatedType?.(reader, state.nodeId) ?? null;
  const built = buildEnumOptions(evaluated, current);
  const encodedCurrent = encodeOptionValue(current);
  state.options = built.options;
  state.currentValue = current;
  const rev = reader.rev;
  if (
    state.lastRev === rev &&
    state.lastOptionSignature === built.signature &&
    state.lastEncodedValue === encodedCurrent
  ) {
    return;
  }
  if (
    state.lastOptionSignature !== built.signature ||
    state.lastEncodedValue !== encodedCurrent
  ) {
    state.label.textContent = formatOptionLabel(current);
    state.lastOptionSignature = built.signature;
    state.lastEncodedValue = encodedCurrent;
    if (built.invalid) {
      state.trigger.setAttribute('data-invalid', 'true');
    } else {
      removeElementAttribute(state.trigger, 'data-invalid');
    }
  }
  state.lastRev = rev;
}

function mountEnumWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const trigger = doc.createElement('button') as HTMLButtonElement;
  trigger.className = 'tt-json-widget tt-json-widget-enum';
  trigger.type = 'button';
  trigger.setAttribute('type', 'button');
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('data-tt-widget-control', 'true');
  applyWidgetRootStyle(trigger, 'var(--tt-bg-sunken, oklch(0.19 0 0))');
  trigger.style.justifyContent = 'space-between';
  trigger.style.gap = '2px';
  trigger.style.padding = '0 2px 0 4px';
  trigger.style.cursor = 'pointer';
  trigger.style.textAlign = 'left';

  const label = doc.createElement('span') as HTMLSpanElement;
  label.className = 'tt-json-enum-label';
  applyEllipsisTextStyle(label);

  const chevron = createIconSpan(
    doc,
    'tt-json-enum-chevron',
    'chevron-down',
    WIDGET_ICON_SIZE,
  );

  trigger.appendChild(label);
  trigger.appendChild(chevron);

  const cleanups: Array<() => void> = [];
  const state: EnumWidgetState = {
    kind: 'enum',
    nodeId,
    lastRev: -1,
    doc,
    cleanups,
    callbacks,
    registry,
    activePortal: null,
    trigger,
    label,
    chevron,
    options: [],
    currentValue: undefined,
    lastOptionSignature: null,
    lastEncodedValue: null,
    armedAtDown: null,
  };

  addListener(
    trigger,
    'pointerdown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      state.armedAtDown = isNodeArmed(callbacks, state.nodeId);
    },
    cleanups,
  );

  addListener(
    trigger,
    'mousedown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      event.preventDefault();
      stopEvent(event);
    },
    cleanups,
  );

  addListener(
    trigger,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) {
        state.armedAtDown = null;
        return;
      }
      stopEvent(event);
      const wasArmed =
        state.armedAtDown ?? isNodeArmed(callbacks, state.nodeId);
      state.armedAtDown = null;
      if (state.activePortal !== null && state.activePortal.isOpen) {
        closePortalForState(state);
        trigger.setAttribute('aria-expanded', 'false');
        return;
      }
      if (!wasArmed) {
        callbacks.onSelectNode?.(state.nodeId);
        return;
      }
      openEnumPopover(state, callbacks);
    },
    cleanups,
  );

  addListener(
    trigger,
    'dblclick',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      state.armedAtDown = null;
      callbacks.onSelectNode?.(state.nodeId);
      if (state.activePortal === null || !state.activePortal.isOpen) {
        openEnumPopover(state, callbacks);
      }
    },
    cleanups,
  );

  addListener(
    trigger,
    'keydown',
    (event: Event): void => {
      const key = readEventKey(event);
      if (key === 'Escape' || key === 'Esc') {
        if (state.activePortal !== null) {
          event.preventDefault();
          stopEvent(event);
          closePortalForState(state);
          trigger.setAttribute('aria-expanded', 'false');
        }
        return;
      }
      if (
        key === 'Enter' ||
        key === ' ' ||
        key === 'Spacebar' ||
        key === 'ArrowDown' ||
        key === 'ArrowUp'
      ) {
        event.preventDefault();
        stopEvent(event);
        if (state.activePortal !== null && state.activePortal.isOpen) {
          if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
            closePortalForState(state);
            trigger.setAttribute('aria-expanded', 'false');
          }
          return;
        }
        openEnumPopover(state, callbacks);
      }
    },
    cleanups,
  );

  cleanups.push(() => {
    state.activePortal?.close('programmatic');
    state.activePortal = null;
  });

  el.appendChild(trigger);
  mountedWidgetStates.set(el, state);
  registerMountedState(state);
  syncEnumWidget(state, reader, callbacks);
}

function updateEnumWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'enum') {
    if (existing !== undefined) unmountWidget(el);
    mountEnumWidget(el, nodeId, reader, callbacks, registry);
    return;
  }
  if (existing.nodeId !== nodeId) {
    closePortalForState(existing);
    existing.trigger.setAttribute('aria-expanded', 'false');
    reindexMountedState(existing, nodeId);
    existing.lastRev = -1;
    existing.lastOptionSignature = null;
    existing.lastEncodedValue = null;
    existing.options = [];
    existing.currentValue = undefined;
    existing.armedAtDown = null;
  }
  syncEnumWidget(existing, reader, callbacks);
}

// ---------------------------------------------------------------------------
// Color Chip
// ---------------------------------------------------------------------------

function isStandardCssColorText(text: string): boolean {
  if (
    /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(
      text,
    )
  ) {
    return true;
  }
  if (/^(?:rgba?|hsla?|oklch)\(/i.test(text)) return true;
  return text.toLowerCase() === 'transparent';
}

function resolveSwatchColor(raw: string): string {
  const parsed = parseCssColor(raw);
  if (parsed === null) return 'transparent';
  const trimmed = raw.trim();
  if (isStandardCssColorText(trimmed)) return trimmed;
  return formatColor(parsed, 'rgb');
}

function renderColorVisual(state: ColorWidgetState, raw: string): void {
  state.swatch.style.backgroundColor = resolveSwatchColor(raw);
  state.label.textContent = raw;
}

function applyColorDisplay(state: ColorWidgetState, raw: string): void {
  renderColorVisual(state, raw);
  state.raw = raw;
  state.lastRaw = raw;
}

function openColorPopover(
  state: ColorWidgetState,
  callbacks: JsonWidgetCallbacks,
): void {
  if (state.activePortal !== null) {
    closePortalForState(state);
  }
  const trigger = state.trigger;
  const originalRaw = state.raw;
  const portal = getPortal(callbacks, state.doc);
  const options: WithOutsideClick<ColorPickerPopoverOptions> = {
    anchor: { kind: 'dom', el: trigger },
    value: originalRaw,
    documentColors: callbacks.getDocumentColors?.(),
    showAlpha: true,
    outsideClick: 'swallow',
    restoreFocusEl: resolveRestoreFocusEl(callbacks, trigger),
    subscribeCamera: callbacks.subscribeCamera,
    onPreview(previewVal: string) {
      renderColorVisual(state, previewVal);
    },
    onCommit(nextVal: string) {
      state.activePortal = null;
      trigger.setAttribute('aria-expanded', 'false');
      applyColorDisplay(state, nextVal);
      callbacks.onCommitScalar(state.nodeId, nextVal);
    },
    onCancel() {
      state.activePortal = null;
      trigger.setAttribute('aria-expanded', 'false');
      renderColorVisual(state, originalRaw);
    },
  };
  const handle = openColorPickerPopover(portal, options);
  if (handle.isOpen) {
    state.activePortal = handle;
    trigger.setAttribute('aria-expanded', 'true');
  } else {
    state.activePortal = null;
    trigger.setAttribute('aria-expanded', 'false');
  }
}

function syncColorWidget(state: ColorWidgetState, reader: DocReader): void {
  const raw = readScalarText(reader, state.nodeId);
  const rev = reader.rev;
  if (state.lastRev === rev && state.lastRaw === raw) return;
  applyColorDisplay(state, raw);
  state.lastRev = rev;
}

function mountColorWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-color';
  applyWidgetRootStyle(root, 'var(--tt-bg-elevated, oklch(0.25 0 0))');
  root.style.gap = '2px';
  root.style.padding = '0 2px 0 4px';
  root.style.position = 'relative';

  const trigger = doc.createElement('button') as HTMLButtonElement;
  trigger.className = 'tt-json-color-trigger';
  trigger.type = 'button';
  trigger.setAttribute('type', 'button');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('data-tt-widget-control', 'true');
  trigger.style.display = 'flex';
  trigger.style.alignItems = 'center';
  trigger.style.gap = '3px';
  trigger.style.flex = '1 1 auto';
  trigger.style.minWidth = '0';
  trigger.style.width = '100%';
  trigger.style.height = '100%';
  trigger.style.margin = '0';
  trigger.style.padding = '0';
  trigger.style.border = '0';
  trigger.style.backgroundColor = 'transparent';
  trigger.style.color = 'inherit';
  trigger.style.fontFamily = MONO_TOKEN;
  trigger.style.fontSize = 'inherit';
  trigger.style.lineHeight = '1';
  trigger.style.boxShadow = 'none';
  trigger.style.outline = 'none';
  trigger.style.cursor = 'pointer';

  const frame = doc.createElement('span') as HTMLSpanElement;
  frame.className = 'tt-json-color-swatch-frame';
  frame.style.position = 'relative';
  frame.style.display = 'block';
  frame.style.width = '12px';
  frame.style.height = '12px';
  frame.style.flex = '0 0 12px';
  frame.style.boxSizing = 'border-box';
  frame.style.border = BORDER_STRONG_TOKEN;
  frame.style.borderRadius = RADIUS_TOKEN;
  frame.style.background = CHECKERBOARD_BACKDROP;
  frame.style.overflow = 'hidden';
  frame.style.boxShadow = 'none';

  const swatch = doc.createElement('span') as HTMLSpanElement;
  swatch.className = 'tt-json-color-swatch';
  swatch.style.position = 'absolute';
  swatch.style.inset = '0';
  swatch.style.display = 'block';
  swatch.style.backgroundColor = 'transparent';
  swatch.style.borderRadius = '0px';
  swatch.style.boxShadow = 'none';
  frame.appendChild(swatch);

  const label = doc.createElement('span') as HTMLSpanElement;
  label.className = 'tt-json-color-label';
  label.style.flex = '1 1 auto';
  label.style.minWidth = '0';
  label.style.overflow = 'hidden';
  label.style.whiteSpace = 'nowrap';
  label.style.color = 'var(--tt-fg, oklch(0.78 0 0))';
  label.style.fontFamily = MONO_TOKEN;
  label.style.fontSize = 'inherit';
  label.style.lineHeight = '1';
  label.style.boxShadow = 'none';

  trigger.appendChild(frame);
  trigger.appendChild(label);

  const copyButton = doc.createElement('button') as HTMLButtonElement;
  copyButton.className = 'tt-json-widget-copy tt-json-color-copy';
  copyButton.type = 'button';
  copyButton.setAttribute('type', 'button');
  copyButton.setAttribute('aria-label', 'Copy color');
  copyButton.setAttribute('title', 'Copy color');
  copyButton.setAttribute('data-tt-widget-control', 'true');
  applyIconButtonStyle(copyButton);
  const copyIcon = createIconSpan(
    doc,
    'tt-json-widget-copy-icon',
    'copy',
    WIDGET_ICON_SIZE,
  );
  copyButton.appendChild(copyIcon);

  root.appendChild(trigger);
  root.appendChild(copyButton);

  const cleanups: Array<() => void> = [];
  const state: ColorWidgetState = {
    kind: 'color',
    nodeId,
    lastRev: -1,
    doc,
    cleanups,
    callbacks,
    registry,
    activePortal: null,
    root,
    trigger,
    swatch,
    label,
    copyButton,
    copyIcon,
    raw: '',
    lastRaw: null,
    armedAtDown: null,
  };

  addListener(
    trigger,
    'pointerdown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      state.armedAtDown = isNodeArmed(callbacks, state.nodeId);
    },
    cleanups,
  );

  addListener(
    trigger,
    'mousedown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      event.preventDefault();
      stopEvent(event);
    },
    cleanups,
  );

  addListener(
    trigger,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) {
        state.armedAtDown = null;
        return;
      }
      stopEvent(event);
      const wasArmed =
        state.armedAtDown ?? isNodeArmed(callbacks, state.nodeId);
      state.armedAtDown = null;
      if (state.activePortal !== null && state.activePortal.isOpen) {
        closePortalForState(state);
        trigger.setAttribute('aria-expanded', 'false');
        return;
      }
      if (!wasArmed) {
        callbacks.onSelectNode?.(state.nodeId);
        return;
      }
      openColorPopover(state, callbacks);
    },
    cleanups,
  );

  addListener(
    trigger,
    'dblclick',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      state.armedAtDown = null;
      callbacks.onSelectNode?.(state.nodeId);
      if (state.activePortal === null || !state.activePortal.isOpen) {
        openColorPopover(state, callbacks);
      }
    },
    cleanups,
  );

  addListener(
    trigger,
    'keydown',
    (event: Event): void => {
      const key = readEventKey(event);
      if (key === 'Escape' || key === 'Esc') {
        if (state.activePortal !== null) {
          event.preventDefault();
          stopEvent(event);
          closePortalForState(state);
          trigger.setAttribute('aria-expanded', 'false');
        }
        return;
      }
      if (
        key === 'Enter' ||
        key === ' ' ||
        key === 'Spacebar' ||
        key === 'ArrowDown'
      ) {
        event.preventDefault();
        stopEvent(event);
        if (state.activePortal !== null && state.activePortal.isOpen) {
          closePortalForState(state);
          trigger.setAttribute('aria-expanded', 'false');
          return;
        }
        openColorPopover(state, callbacks);
      }
    },
    cleanups,
  );

  attachCopyButtonBehavior(
    copyButton,
    copyIcon,
    () => state.raw,
    cleanups,
    () => {
      callbacks.onSelectNode?.(state.nodeId);
    },
  );
  addControlPropagationStops(copyButton, cleanups, {
    preventMouseDownDefault: true,
  });

  addListener(
    root,
    'pointerdown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
    },
    cleanups,
  );
  addListener(
    root,
    'mousedown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      event.preventDefault();
      stopEvent(event);
    },
    cleanups,
  );
  addListener(
    root,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
    },
    cleanups,
  );
  addListener(
    root,
    'dblclick',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
      if (state.activePortal === null || !state.activePortal.isOpen) {
        openColorPopover(state, callbacks);
      }
    },
    cleanups,
  );

  cleanups.push(() => {
    state.activePortal?.close('programmatic');
    state.activePortal = null;
  });

  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  registerMountedState(state);
  syncColorWidget(state, reader);
}

function updateColorWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'color') {
    if (existing !== undefined) unmountWidget(el);
    mountColorWidget(el, nodeId, reader, callbacks, registry);
    return;
  }
  if (existing.nodeId !== nodeId) {
    closePortalForState(existing);
    existing.trigger.setAttribute('aria-expanded', 'false');
    reindexMountedState(existing, nodeId);
    existing.lastRev = -1;
    existing.lastRaw = null;
    existing.raw = '';
    existing.armedAtDown = null;
  }
  syncColorWidget(existing, reader);
}

// ---------------------------------------------------------------------------
// Date-Time Chip
// ---------------------------------------------------------------------------

function openDatetimePopover(
  state: DateTimeWidgetState,
  callbacks: JsonWidgetCallbacks,
): void {
  if (state.activePortal !== null) {
    closePortalForState(state);
  }
  const trigger = state.trigger;
  const originalRaw = state.raw;
  const portal = getPortal(callbacks, state.doc);
  const options: WithOutsideClick<DateTimePickerPopoverOptions> = {
    anchor: { kind: 'dom', el: trigger },
    value: originalRaw,
    mode: state.mode,
    outsideClick: 'swallow',
    restoreFocusEl: resolveRestoreFocusEl(callbacks, trigger),
    subscribeCamera: callbacks.subscribeCamera,
    onPreview(iso: string) {
      state.label.textContent = formatDateTimeChipLabel(iso, state.mode);
    },
    onCommit(iso: string) {
      state.activePortal = null;
      trigger.setAttribute('aria-expanded', 'false');
      state.raw = iso;
      state.lastRaw = iso;
      state.label.textContent = formatDateTimeChipLabel(iso, state.mode);
      callbacks.onCommitScalar(state.nodeId, iso);
    },
    onCancel() {
      state.activePortal = null;
      trigger.setAttribute('aria-expanded', 'false');
      state.label.textContent = formatDateTimeChipLabel(originalRaw, state.mode);
    },
  };
  const handle = openDateTimePickerPopover(portal, options);
  if (handle.isOpen) {
    state.activePortal = handle;
    trigger.setAttribute('aria-expanded', 'true');
  } else {
    state.activePortal = null;
    trigger.setAttribute('aria-expanded', 'false');
  }
}

function syncDatetimeWidget(
  state: DateTimeWidgetState,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const raw = readScalarText(reader, state.nodeId);
  const evaluated = callbacks.getEvaluatedType?.(reader, state.nodeId) ?? null;
  const mode = resolveDateTimeMode(evaluated, raw);
  const rev = reader.rev;
  if (
    state.lastRev === rev &&
    state.lastRaw === raw &&
    state.lastMode === mode
  ) {
    return;
  }
  state.raw = raw;
  state.mode = mode;
  state.lastMode = mode;
  state.lastRaw = raw;
  const labelText = formatDateTimeChipLabel(raw, mode);
  if (state.label.textContent !== labelText) {
    state.label.textContent = labelText;
  }
  state.lastRev = rev;
}

function mountDatetimeWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const trigger = doc.createElement('button') as HTMLButtonElement;
  trigger.className = 'tt-json-widget tt-json-widget-datetime';
  trigger.type = 'button';
  trigger.setAttribute('type', 'button');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('data-tt-widget-control', 'true');
  applyWidgetRootStyle(trigger, 'var(--tt-bg-elevated, oklch(0.25 0 0))');
  trigger.style.justifyContent = 'flex-start';
  trigger.style.gap = '3px';
  trigger.style.padding = '0 4px';
  trigger.style.cursor = 'pointer';
  trigger.style.textAlign = 'left';

  const icon = createIconSpan(
    doc,
    'tt-json-datetime-icon',
    'calendar',
    WIDGET_ICON_SIZE,
  );
  icon.style.color = 'var(--tt-fg-muted, oklch(0.56 0 0))';

  const label = doc.createElement('span') as HTMLSpanElement;
  label.className = 'tt-json-datetime-label';
  applyEllipsisTextStyle(label);
  label.style.color = 'var(--tt-fg-bright, oklch(0.92 0 0))';

  trigger.appendChild(icon);
  trigger.appendChild(label);

  const cleanups: Array<() => void> = [];
  const state: DateTimeWidgetState = {
    kind: 'datetime',
    nodeId,
    lastRev: -1,
    doc,
    cleanups,
    callbacks,
    registry,
    activePortal: null,
    trigger,
    icon,
    label,
    mode: 'datetime',
    lastMode: null,
    raw: '',
    lastRaw: null,
    armedAtDown: null,
  };

  addListener(
    trigger,
    'pointerdown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      state.armedAtDown = isNodeArmed(callbacks, state.nodeId);
    },
    cleanups,
  );

  addListener(
    trigger,
    'mousedown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      event.preventDefault();
      stopEvent(event);
    },
    cleanups,
  );

  addListener(
    trigger,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) {
        state.armedAtDown = null;
        return;
      }
      stopEvent(event);
      const wasArmed =
        state.armedAtDown ?? isNodeArmed(callbacks, state.nodeId);
      state.armedAtDown = null;
      if (state.activePortal !== null && state.activePortal.isOpen) {
        closePortalForState(state);
        trigger.setAttribute('aria-expanded', 'false');
        return;
      }
      if (!wasArmed) {
        callbacks.onSelectNode?.(state.nodeId);
        return;
      }
      openDatetimePopover(state, callbacks);
    },
    cleanups,
  );

  addListener(
    trigger,
    'dblclick',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      state.armedAtDown = null;
      callbacks.onSelectNode?.(state.nodeId);
      if (state.activePortal === null || !state.activePortal.isOpen) {
        openDatetimePopover(state, callbacks);
      }
    },
    cleanups,
  );

  addListener(
    trigger,
    'keydown',
    (event: Event): void => {
      const key = readEventKey(event);
      if (key === 'Escape' || key === 'Esc') {
        if (state.activePortal !== null) {
          event.preventDefault();
          stopEvent(event);
          closePortalForState(state);
          trigger.setAttribute('aria-expanded', 'false');
        }
        return;
      }
      if (
        key === 'ArrowDown' ||
        key === 'Enter' ||
        key === ' ' ||
        key === 'Spacebar'
      ) {
        event.preventDefault();
        stopEvent(event);
        if (state.activePortal !== null && state.activePortal.isOpen) {
          closePortalForState(state);
          trigger.setAttribute('aria-expanded', 'false');
          return;
        }
        openDatetimePopover(state, callbacks);
      }
    },
    cleanups,
  );

  cleanups.push(() => {
    state.activePortal?.close('programmatic');
    state.activePortal = null;
  });

  el.appendChild(trigger);
  mountedWidgetStates.set(el, state);
  registerMountedState(state);
  syncDatetimeWidget(state, reader, callbacks);
}

function updateDatetimeWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'datetime') {
    if (existing !== undefined) unmountWidget(el);
    mountDatetimeWidget(el, nodeId, reader, callbacks, registry);
    return;
  }
  if (existing.nodeId !== nodeId) {
    closePortalForState(existing);
    existing.trigger.setAttribute('aria-expanded', 'false');
    reindexMountedState(existing, nodeId);
    existing.lastRev = -1;
    existing.lastRaw = null;
    existing.lastMode = null;
    existing.armedAtDown = null;
  }
  syncDatetimeWidget(existing, reader, callbacks);
}

// ---------------------------------------------------------------------------
// Number Scrubber / Slider Chip
// ---------------------------------------------------------------------------

interface SliderConfig {
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly step: number;
  readonly integer: boolean;
}

function resolveSliderConfig(
  evaluated: EvaluatedJsonType | null,
): SliderConfig {
  const minRaw = evaluated?.minimum;
  const maxRaw = evaluated?.maximum;
  const min =
    typeof minRaw === 'number' && Number.isFinite(minRaw) ? minRaw : undefined;
  const max =
    typeof maxRaw === 'number' && Number.isFinite(maxRaw) ? maxRaw : undefined;
  const types = evaluated?.types;
  const integer =
    types !== undefined && types.length === 1 && types[0] === 'integer';
  const step = integer
    ? 1
    : min !== undefined && max !== undefined && max - min <= 10
      ? 0.1
      : 1;
  return { min, max, step, integer };
}

function withDocumentGlobal<T>(doc: Document, fn: () => T): T {
  const globalObject = globalThis as { document?: Document };
  if (globalObject.document !== undefined) return fn();
  globalObject.document = doc;
  try {
    return fn();
  } finally {
    try {
      Reflect.deleteProperty(globalObject, 'document');
    } catch {
      globalObject.document = undefined;
    }
  }
}

function enterSliderEdit(state: SliderWidgetState): boolean {
  const scrubber = state.scrubber;
  if (scrubber === null) return false;
  if (elementHasClass(scrubber.el, 'editing')) return true;
  const readout = findDescendantByClass(scrubber.el, 'tt-num-readout');
  if (readout === null) return false;
  readout.dispatchEvent(createSyntheticEnterKeyEvent(readout));
  return true;
}

function restoreFocusAfterSliderMutation(
  state: SliderWidgetState,
  callbacks: JsonWidgetCallbacks,
): void {
  const provider = callbacks.restoreFocusEl;
  if (provider === undefined) return;
  const doc = state.doc;
  const active = doc.activeElement;
  if (
    active !== null &&
    active !== undefined &&
    active !== doc.body &&
    !(typeof state.root.contains === 'function' && state.root.contains(active))
  ) {
    return;
  }
  const target = provider();
  if (target !== null && typeof target.focus === 'function') {
    target.focus();
  }
}

function createScrubberForState(
  state: SliderWidgetState,
  raw: string,
  callbacks: JsonWidgetCallbacks,
): void {
  if (state.scrubber !== null) {
    try {
      state.scrubber.dispose();
    } catch {
      // Ignore scrubber disposal failures.
    }
    state.scrubber = null;
    clearElement(state.root);
  }
  const scrubber = withDocumentGlobal(state.doc, () =>
    createNumberScrubberControl(
      {
        value: raw,
        min: state.min,
        max: state.max,
        step: state.step,
        integer: state.integer,
        ariaLabel: 'Numeric slider',
        onSelect() {
          // Selection is coordinated by the slider root capture handlers.
        },
        onCommit(nextRaw: string) {
          const trimmed = nextRaw.trim();
          if (trimmed.length === 0) return;
          const parsed = Number(trimmed);
          if (!Number.isFinite(parsed)) return;
          const nextValue = state.integer ? Math.round(parsed) : parsed;
          state.lastRaw = String(nextValue);
          callbacks.onCommitScalar(state.nodeId, nextValue);
          restoreFocusAfterSliderMutation(state, callbacks);
        },
        onCancel() {
          restoreFocusAfterSliderMutation(state, callbacks);
        },
      },
      true,
    ),
  );
  scrubber.el.style.width = '100%';
  scrubber.el.style.height = '100%';
  scrubber.el.style.borderRadius = RADIUS_TOKEN;
  scrubber.el.style.fontSize = 'inherit';
  scrubber.el.style.lineHeight = '1';
  const handleEl = findDescendantByClass(scrubber.el, 'tt-num-handle');
  if (handleEl !== null) {
    handleEl.setAttribute('data-tt-widget-control', 'true');
  }
  const readout = findDescendantByClass(scrubber.el, 'tt-num-readout');
  if (readout !== null) {
    readout.setAttribute('data-tt-widget-control', 'true');
    readout.style.padding = '0 4px';
  }
  const editEl = findDescendantByClass(scrubber.el, 'tt-num-edit');
  if (editEl !== null) {
    editEl.setAttribute('data-tt-widget-control', 'true');
  }
  state.root.appendChild(scrubber.el);
  state.scrubber = scrubber;
}

function syncSliderWidget(
  state: SliderWidgetState,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
): void {
  const raw = readNumberRaw(reader, state.nodeId);
  const evaluated = callbacks.getEvaluatedType?.(reader, state.nodeId) ?? null;
  const config = resolveSliderConfig(evaluated);
  const boundsKey = `${config.min ?? ''}|${config.max ?? ''}|${config.step}|${config.integer ? 1 : 0}`;
  const rev = reader.rev;
  if (
    state.lastRev === rev &&
    state.lastBoundsKey === boundsKey &&
    state.lastRaw === raw
  ) {
    return;
  }
  if (state.lastBoundsKey !== boundsKey || state.scrubber === null) {
    state.min = config.min;
    state.max = config.max;
    state.step = config.step;
    state.integer = config.integer;
    createScrubberForState(state, raw, callbacks);
    state.lastBoundsKey = boundsKey;
    state.lastRaw = raw;
  } else if (state.lastRaw !== raw) {
    state.scrubber.setValue(raw);
    state.lastRaw = raw;
  }
  state.lastRev = rev;
}

function mountSliderWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-slider';
  applyWidgetRootStyle(root, 'transparent');
  root.style.width = '100%';
  root.style.gap = '0';
  root.style.padding = '0';
  root.style.border = '0';
  root.style.background = 'transparent';
  root.style.backgroundColor = 'transparent';
  root.style.overflow = 'hidden';

  const cleanups: Array<() => void> = [];
  const state: SliderWidgetState = {
    kind: 'slider',
    nodeId,
    lastRev: -1,
    doc,
    cleanups,
    callbacks,
    registry,
    activePortal: null,
    root,
    scrubber: null,
    lastBoundsKey: null,
    lastRaw: null,
    min: undefined,
    max: undefined,
    step: 1,
    integer: false,
    armedAtDown: null,
    selectedInDown: false,
    modifierBypass: false,
  };

  addListener(
    root,
    'pointerdown',
    (event: Event): void => {
      if (eventTargetMatches(event, '.tt-num-edit')) return;
      if (hasSelectionModifier(event)) {
        if (
          state.scrubber !== null &&
          !elementHasClass(state.scrubber.el, 'editing') &&
          typeof state.scrubber.setArmed === 'function'
        ) {
          state.modifierBypass = true;
          state.scrubber.setArmed(false);
        }
        return;
      }
      if (!isNodeArmed(callbacks, state.nodeId)) {
        stopEvent(event);
        event.preventDefault();
        state.armedAtDown = false;
        state.selectedInDown = true;
        callbacks.onSelectNode?.(state.nodeId);
        return;
      }
      state.armedAtDown = true;
      state.selectedInDown = false;
      if (eventTargetClosest(event, '.tt-num-handle') === null) {
        stopEvent(event);
      }
    },
    cleanups,
    true,
  );

  addListener(
    root,
    'pointerdown',
    (event: Event): void => {
      if (state.modifierBypass) {
        state.modifierBypass = false;
        state.scrubber?.setArmed?.(true);
      }
      if (!hasSelectionModifier(event)) {
        stopEvent(event);
      }
    },
    cleanups,
  );

  addListener(
    root,
    'click',
    (event: Event): void => {
      if (eventTargetMatches(event, '.tt-num-edit')) return;
      if (hasSelectionModifier(event)) {
        state.armedAtDown = null;
        state.selectedInDown = false;
        if (
          state.scrubber !== null &&
          !elementHasClass(state.scrubber.el, 'editing') &&
          typeof state.scrubber.setArmed === 'function'
        ) {
          state.modifierBypass = true;
          state.scrubber.setArmed(false);
        }
        return;
      }
      const wasArmed =
        state.armedAtDown ?? isNodeArmed(callbacks, state.nodeId);
      const alreadySelected = state.selectedInDown;
      state.armedAtDown = null;
      state.selectedInDown = false;
      if (!wasArmed) {
        stopEvent(event);
        event.preventDefault();
        if (!alreadySelected) {
          callbacks.onSelectNode?.(state.nodeId);
        }
      }
    },
    cleanups,
    true,
  );

  addListener(
    root,
    'click',
    (event: Event): void => {
      if (state.modifierBypass) {
        state.modifierBypass = false;
        state.scrubber?.setArmed?.(true);
      }
      if (!hasSelectionModifier(event)) {
        stopEvent(event);
      }
    },
    cleanups,
  );

  addListener(
    root,
    'mousedown',
    (event: Event): void => {
      if (!hasSelectionModifier(event)) {
        if (!eventTargetMatches(event, '.tt-num-edit')) {
          event.preventDefault();
        }
        stopEvent(event);
      }
    },
    cleanups,
  );

  addListener(
    root,
    'dblclick',
    (event: Event): void => {
      if (eventTargetMatches(event, '.tt-num-edit')) return;
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      state.armedAtDown = null;
      state.selectedInDown = false;
      callbacks.onSelectNode?.(state.nodeId);
      enterSliderEdit(state);
    },
    cleanups,
    true,
  );

  addListener(
    root,
    'dblclick',
    (event: Event): void => {
      if (!hasSelectionModifier(event)) {
        stopEvent(event);
      }
    },
    cleanups,
  );

  cleanups.push(() => {
    state.scrubber?.dispose();
    state.scrubber = null;
  });

  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  registerMountedState(state);
  syncSliderWidget(state, reader, callbacks);
}

function updateSliderWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'slider') {
    if (existing !== undefined) unmountWidget(el);
    mountSliderWidget(el, nodeId, reader, callbacks, registry);
    return;
  }
  if (existing.nodeId !== nodeId) {
    closePortalForState(existing);
    reindexMountedState(existing, nodeId);
    existing.lastRev = -1;
    existing.lastRaw = null;
    existing.armedAtDown = null;
    existing.selectedInDown = false;
    existing.modifierBypass = false;
  }
  syncSliderWidget(existing, reader, callbacks);
}

// ---------------------------------------------------------------------------
// URL Action Chip
// ---------------------------------------------------------------------------

function syncUrlWidget(state: UrlWidgetState, reader: DocReader): void {
  const url = readScalarText(reader, state.nodeId);
  state.url = url;
  const rev = reader.rev;
  if (state.lastRev === rev && state.lastRenderedUrl === url) return;
  if (state.lastRenderedUrl !== url) {
    state.text.textContent = url;
    const protocol = resolveUrlProtocol(url);
    state.dot.setAttribute('data-protocol', protocol);
    state.dot.style.backgroundColor = URL_DOT_COLORS[protocol];
    state.lastRenderedUrl = url;
  }
  state.lastRev = rev;
}

function mountUrlWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-url';
  applyWidgetRootStyle(root, 'var(--tt-bg-elevated, oklch(0.25 0 0))');
  root.style.gap = '3px';
  root.style.padding = '0 2px 0 4px';

  const dot = doc.createElement('span') as HTMLSpanElement;
  dot.className = 'tt-json-url-dot';
  dot.setAttribute('data-protocol', 'other');
  dot.setAttribute('aria-hidden', 'true');
  dot.style.display = 'block';
  dot.style.width = '6px';
  dot.style.height = '6px';
  dot.style.flex = '0 0 6px';
  dot.style.borderRadius = '50%';
  dot.style.backgroundColor = URL_DOT_COLORS.other;
  dot.style.boxShadow = 'none';

  const text = doc.createElement('span') as HTMLSpanElement;
  text.className = 'tt-json-url-text';
  applyEllipsisTextStyle(text);
  text.style.color = 'var(--tt-fg, oklch(0.78 0 0))';

  const copyButton = doc.createElement('button') as HTMLButtonElement;
  copyButton.className = 'tt-json-widget-copy tt-json-url-copy';
  copyButton.type = 'button';
  copyButton.setAttribute('type', 'button');
  copyButton.setAttribute('aria-label', 'Copy URL');
  copyButton.setAttribute('title', 'Copy URL');
  copyButton.setAttribute('data-tt-widget-control', 'true');
  applyIconButtonStyle(copyButton);
  const copyIcon = createIconSpan(
    doc,
    'tt-json-widget-copy-icon',
    'copy',
    WIDGET_ICON_SIZE,
  );
  copyButton.appendChild(copyIcon);

  const openButton = doc.createElement('button') as HTMLButtonElement;
  openButton.className = 'tt-json-url-open';
  openButton.type = 'button';
  openButton.setAttribute('type', 'button');
  openButton.setAttribute('aria-label', 'Open URL');
  openButton.setAttribute('title', 'Open URL');
  openButton.setAttribute('data-tt-widget-control', 'true');
  applyIconButtonStyle(openButton);
  const openIcon = createIconSpan(
    doc,
    'tt-json-url-open-icon',
    'external-link',
    WIDGET_ICON_SIZE,
  );
  openButton.appendChild(openIcon);

  root.appendChild(dot);
  root.appendChild(text);
  root.appendChild(copyButton);
  root.appendChild(openButton);

  const cleanups: Array<() => void> = [];
  const state: UrlWidgetState = {
    kind: 'url',
    nodeId,
    lastRev: -1,
    doc,
    cleanups,
    callbacks,
    registry,
    activePortal: null,
    root,
    dot,
    text,
    copyButton,
    copyIcon,
    openButton,
    url: '',
    lastRenderedUrl: null,
  };

  addListener(
    openButton,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
      if (!isSafeOpenUrl(state.url)) return;
      if (callbacks.onOpenUrl !== undefined) {
        callbacks.onOpenUrl(state.url, state.nodeId);
        return;
      }
      globalThis.window?.open?.(state.url, '_blank', 'noopener,noreferrer');
    },
    cleanups,
  );
  addControlPropagationStops(openButton, cleanups, {
    preventMouseDownDefault: true,
  });

  attachCopyButtonBehavior(
    copyButton,
    copyIcon,
    () => state.url,
    cleanups,
    () => {
      callbacks.onSelectNode?.(state.nodeId);
    },
  );
  addControlPropagationStops(copyButton, cleanups, {
    preventMouseDownDefault: true,
  });

  addListener(
    root,
    'pointerdown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
    },
    cleanups,
  );
  addListener(
    root,
    'mousedown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      event.preventDefault();
      stopEvent(event);
    },
    cleanups,
  );
  addListener(
    root,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
    },
    cleanups,
  );
  addListener(
    root,
    'dblclick',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
      callbacks.onEditNode?.(state.nodeId);
    },
    cleanups,
  );

  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  registerMountedState(state);
  syncUrlWidget(state, reader);
}

function updateUrlWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'url') {
    if (existing !== undefined) unmountWidget(el);
    mountUrlWidget(el, nodeId, reader, callbacks, registry);
    return;
  }
  if (existing.nodeId !== nodeId) {
    closePortalForState(existing);
    reindexMountedState(existing, nodeId);
    existing.lastRev = -1;
    existing.lastRenderedUrl = null;
    existing.url = '';
  }
  syncUrlWidget(existing, reader);
}

// ---------------------------------------------------------------------------
// Multiline Chip
// ---------------------------------------------------------------------------

function syncMultilineWidget(
  state: MultilineWidgetState,
  reader: DocReader,
): void {
  const text = readScalarText(reader, state.nodeId);
  const rev = reader.rev;
  if (state.lastRev === rev && state.lastRaw === text) return;
  if (state.lastRaw !== text) {
    const { preview, lineCount } = buildMultilinePreview(text);
    state.badge.textContent = `${lineCount}L`;
    state.preview.textContent = preview;
    state.lastRaw = text;
  }
  state.lastRev = rev;
}

function mountMultilineWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const doc = el.ownerDocument ?? globalThis.document;
  if (mountedWidgetStates.has(el)) unmountWidget(el);

  const root = doc.createElement('div') as HTMLDivElement;
  root.className = 'tt-json-widget tt-json-widget-multiline';
  applyWidgetRootStyle(root, 'var(--tt-bg-elevated, oklch(0.25 0 0))');
  root.style.gap = '3px';
  root.style.padding = '0 2px 0 4px';

  const badge = doc.createElement('span') as HTMLSpanElement;
  badge.className = 'tt-json-multiline-badge';
  badge.style.boxSizing = 'border-box';
  badge.style.display = 'inline-flex';
  badge.style.alignItems = 'center';
  badge.style.justifyContent = 'center';
  badge.style.flex = 'none';
  badge.style.height = '14px';
  badge.style.padding = '0 3px';
  badge.style.border = BORDER_TOKEN;
  badge.style.borderRadius = RADIUS_TOKEN;
  badge.style.backgroundColor = 'var(--tt-bg-sunken, oklch(0.19 0 0))';
  badge.style.color = 'var(--tt-fg-muted, oklch(0.56 0 0))';
  badge.style.fontFamily = MONO_TOKEN;
  badge.style.fontSize = '9px';
  badge.style.lineHeight = '12px';
  badge.style.boxShadow = 'none';

  const preview = doc.createElement('span') as HTMLSpanElement;
  preview.className = 'tt-json-multiline-preview';
  applyEllipsisTextStyle(preview);
  preview.style.color = 'var(--tt-fg, oklch(0.78 0 0))';

  const expandButton = doc.createElement('button') as HTMLButtonElement;
  expandButton.className = 'tt-json-multiline-expand';
  expandButton.type = 'button';
  expandButton.setAttribute('type', 'button');
  expandButton.setAttribute('aria-label', 'Expand multiline editor');
  expandButton.setAttribute('title', 'Expand editor');
  expandButton.setAttribute('data-tt-widget-control', 'true');
  applyIconButtonStyle(expandButton);
  const expandIcon = createIconSpan(
    doc,
    'tt-json-multiline-expand-icon',
    'maximize',
    WIDGET_ICON_SIZE,
  );
  expandButton.appendChild(expandIcon);

  root.appendChild(badge);
  root.appendChild(preview);
  root.appendChild(expandButton);

  const cleanups: Array<() => void> = [];
  const state: MultilineWidgetState = {
    kind: 'multiline',
    nodeId,
    lastRev: -1,
    doc,
    cleanups,
    callbacks,
    registry,
    activePortal: null,
    root,
    badge,
    preview,
    expandButton,
    lastRaw: null,
  };

  addListener(
    expandButton,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
      callbacks.onOpenMultiline?.(state.nodeId);
    },
    cleanups,
  );
  addControlPropagationStops(expandButton, cleanups, {
    preventMouseDownDefault: true,
  });

  addListener(
    root,
    'pointerdown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
    },
    cleanups,
  );
  addListener(
    root,
    'mousedown',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      event.preventDefault();
      stopEvent(event);
    },
    cleanups,
  );
  addListener(
    root,
    'click',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
    },
    cleanups,
  );
  addListener(
    root,
    'dblclick',
    (event: Event): void => {
      if (hasSelectionModifier(event)) return;
      stopEvent(event);
      callbacks.onSelectNode?.(state.nodeId);
      callbacks.onOpenMultiline?.(state.nodeId);
    },
    cleanups,
  );

  el.appendChild(root);
  mountedWidgetStates.set(el, state);
  registerMountedState(state);
  syncMultilineWidget(state, reader);
}

function updateMultilineWidget(
  el: HTMLElement,
  nodeId: NodeId,
  reader: DocReader,
  callbacks: JsonWidgetCallbacks,
  registry: WidgetRegistry,
): void {
  const existing = mountedWidgetStates.get(el);
  if (existing === undefined || existing.kind !== 'multiline') {
    if (existing !== undefined) unmountWidget(el);
    mountMultilineWidget(el, nodeId, reader, callbacks, registry);
    return;
  }
  if (existing.nodeId !== nodeId) {
    closePortalForState(existing);
    reindexMountedState(existing, nodeId);
    existing.lastRev = -1;
    existing.lastRaw = null;
  }
  syncMultilineWidget(existing, reader);
}

// ---------------------------------------------------------------------------
// Descriptor Factory
// ---------------------------------------------------------------------------

class JsonAtomicWidgetSlotMapImpl
  extends Map<string, DomSlotDescriptor>
  implements JsonAtomicWidgetSlotMap
{
  readonly #registry: WidgetRegistry;

  constructor(
    registry: WidgetRegistry,
    entries: ReadonlyArray<readonly [string, DomSlotDescriptor]>,
  ) {
    super(entries);
    this.#registry = registry;
  }

  activateWidget(nodeId: NodeId): boolean {
    const state = findLiveState(this.#registry, nodeId);
    if (state === undefined) return false;
    return activateJsonWidgetState(state);
  }
}

export function activateWidget(
  nodeId: NodeId,
  slots?: JsonAtomicWidgetSlotMap,
): boolean {
  if (slots !== undefined) return slots.activateWidget(nodeId);
  const state = findLiveState(globalWidgetRegistry, nodeId);
  if (state === undefined) return false;
  return activateJsonWidgetState(state);
}

export function createJsonAtomicWidgetSlots(
  callbacks: JsonAtomicWidgetSlotsOptions,
): JsonAtomicWidgetSlotMap {
  const styleSheet = createSharedWidgetStyleSheet();
  const registry = createWidgetRegistry();

  const enumDescriptor: DomSlotDescriptor = {
    poolKey: JSON_WIDGET_ENUM,
    fastScrollFallback: 'placeholder',
    styleSheet,
    measure(reader: DocReader, nodeId: NodeId, maxWidth: number): Size {
      const current = materializeJsonValue(reader, nodeId);
      const evaluated = callbacks.getEvaluatedType?.(reader, nodeId) ?? null;
      const options = buildEnumOptions(evaluated, current).options;
      let maxLen = 0;
      for (const option of options) {
        const length = option.label.length;
        if (length > maxLen) maxLen = length;
      }
      return {
        width: clampSize(maxLen * 7 + 26, 68, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountEnumWidget(el, nodeId, reader, callbacks, registry);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateEnumWidget(el, nodeId, reader, callbacks, registry);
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
        width: clampSize(label.length * 7 + 44, 94, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountColorWidget(el, nodeId, reader, callbacks, registry);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateColorWidget(el, nodeId, reader, callbacks, registry);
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
      const mode = resolveDateTimeMode(evaluated, raw);
      const display = formatDateTimeChipLabel(raw, mode);
      const base = Math.max(
        display.length * 7 + 26,
        mode === 'date' ? 104 : 176,
      );
      return {
        width: clampSize(base, 96, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountDatetimeWidget(el, nodeId, reader, callbacks, registry);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateDatetimeWidget(el, nodeId, reader, callbacks, registry);
    },
    unmount(el: HTMLElement): void {
      unmountWidget(el);
    },
  };

  const sliderDescriptor: DomSlotDescriptor = {
    poolKey: JSON_WIDGET_SLIDER,
    fastScrollFallback: 'placeholder',
    styleSheet,
    measure(_reader: DocReader, _nodeId: NodeId, maxWidth: number): Size {
      return {
        width: clampSize(108, 92, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountSliderWidget(el, nodeId, reader, callbacks, registry);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateSliderWidget(el, nodeId, reader, callbacks, registry);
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
        width: clampSize(url.length * 7 + 48, 92, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountUrlWidget(el, nodeId, reader, callbacks, registry);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateUrlWidget(el, nodeId, reader, callbacks, registry);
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
      const { previewLen, lineCount } = buildMultilinePreview(text);
      const badgeW = String(lineCount).length * 6 + 14;
      return {
        width: clampSize(previewLen * 7 + badgeW + 28, 96, maxWidth),
        height: 18,
      };
    },
    mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      mountMultilineWidget(el, nodeId, reader, callbacks, registry);
    },
    update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void {
      updateMultilineWidget(el, nodeId, reader, callbacks, registry);
    },
    unmount(el: HTMLElement): void {
      unmountWidget(el);
    },
  };

  return new JsonAtomicWidgetSlotMapImpl(registry, [
    [JSON_WIDGET_ENUM, enumDescriptor],
    [JSON_WIDGET_COLOR, colorDescriptor],
    [JSON_WIDGET_DATETIME, datetimeDescriptor],
    [JSON_WIDGET_SLIDER, sliderDescriptor],
    [JSON_WIDGET_URL, urlDescriptor],
    [JSON_WIDGET_MULTILINE, multilineDescriptor],
  ]);
}

export const createJsonDomSlotDescriptors = createJsonAtomicWidgetSlots;
