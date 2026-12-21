import { FocusStack, type FocusKeyEvent } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type {
  ComboboxOption,
  CommanderItem,
  OverlayPortalManager,
  PortalAnchor,
  PortalCloseReason,
  PortalHandle,
  PortalLayer,
} from '../contracts.js';
import {
  filterCommanderItems,
  fuzzyScore,
  splitHighlightSegments,
  type FuzzyMatchResult,
} from '../overlays/fuzzy.js';
import { createOverlayPortalManager } from '../portal/overlay-portal.js';
import {
  ICON_PATHS,
  ICON_RECTS,
  computeIconStrokeWidth,
  isIconName,
} from '../tokens/icons.js';
import type { PopoverPlacement } from './tt-popover.js';

export interface ComboboxPopoverOptions<T = string> {
  readonly id?: string;
  readonly anchor: PortalAnchor;
  readonly options: readonly ComboboxOption<T>[];
  readonly value?: T;
  readonly equals?: (a: T, b: T) => boolean;
  readonly placeholder?: string;
  readonly emptyText?: string;
  readonly searchable?: boolean;
  readonly layer?: PortalLayer;
  readonly preferredPlacement?: PopoverPlacement;
  readonly offset?: number;
  readonly matchAnchorWidth?: boolean;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly scrollBehavior?: 'dismiss' | 'reposition' | 'none';
  readonly outsideClick?: 'swallow' | 'passthrough' | 'none';
  readonly parentPortalId?: string;
  readonly restoreFocusEl?: HTMLElement | null;
  readonly subscribeCamera?: (cb: () => void) => Disposer;
  readonly onSelect: (option: ComboboxOption<T>) => void;
  readonly onCancel?: () => void;
}

interface KeyModifiers {
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
}

interface VisibleOption<T> {
  readonly option: ComboboxOption<T>;
  readonly ranges: FuzzyMatchResult['ranges'];
}

const BASE_COMBOBOX_CSS = `
.tt-combo {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  max-height: inherit;
  box-sizing: border-box;
  overflow: hidden;
  background: var(--tt-bg-elevated);
  color: var(--tt-fg);
  border: 1px solid var(--tt-border-strong);
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
  font-size: 12px;
  line-height: 20px;
}
.tt-combo-searchbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 6px;
  box-sizing: border-box;
  background: var(--tt-bg-sunken);
  border-bottom: 1px solid var(--tt-border);
}
.tt-combo-search-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  color: var(--tt-fg-muted);
  pointer-events: none;
}
.tt-combo-search-icon svg,
.tt-combo-icon svg,
.tt-combo-check svg,
.tt-combo-invalid svg {
  display: block;
  width: 100%;
  height: 100%;
}
.tt-combo-search {
  display: block;
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  height: 24px;
  margin: 0;
  padding: 0;
  box-sizing: border-box;
  border: 0;
  border-radius: var(--tt-radius, 0px);
  background: transparent;
  color: var(--tt-fg-bright);
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  outline: none;
  box-shadow: none;
}
.tt-combo-search::placeholder {
  color: var(--tt-fg-muted);
}
.tt-combo-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 0;
  box-sizing: border-box;
}
.tt-combo-group {
  display: flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  box-sizing: border-box;
  color: var(--tt-fg-muted);
  font-size: 10px;
  line-height: 18px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  user-select: none;
}
.tt-combo-row {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  height: 22px;
  min-height: 22px;
  margin: 0;
  padding: 0 6px;
  box-sizing: border-box;
  border: 0;
  border-radius: var(--tt-radius, 0px);
  background: transparent;
  color: var(--tt-fg);
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  box-shadow: none;
  user-select: none;
}
.tt-combo-row:hover {
  background: var(--tt-bg-hover);
  color: var(--tt-fg-bright);
}
.tt-combo-row.tt-combo-active,
.tt-combo-row[data-active="true"] {
  background: var(--tt-bg-active);
  color: var(--tt-fg-bright);
}
.tt-combo-row:disabled,
.tt-combo-row[aria-disabled="true"] {
  background: transparent;
  color: var(--tt-fg-disabled);
  cursor: default;
}
.tt-combo-row:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.tt-combo-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  color: var(--tt-cursor-accent);
}
.tt-combo-check-spacer {
  display: inline-block;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
}
.tt-combo-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  flex: 0 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border);
  border-radius: 0;
  box-shadow: none;
}
.tt-combo-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  color: var(--tt-fg-muted);
}
.tt-combo-label {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tt-combo-hl {
  margin: 0;
  padding: 0;
  border-radius: var(--tt-radius, 0px);
  background: var(--tt-search-highlight);
  color: var(--tt-fg-bright);
  font-weight: 600;
  box-shadow: none;
}
.tt-combo-detail {
  margin-left: auto;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tt-fg-muted);
  font-size: 11px;
}
.tt-combo-badge {
  display: inline-flex;
  align-items: center;
  height: 14px;
  padding: 0 4px;
  box-sizing: border-box;
  flex: 0 0 auto;
  border: 1px solid var(--tt-hue-neutral-stroke);
  border-radius: var(--tt-radius, 0px);
  background: var(--tt-hue-neutral-bg);
  color: var(--tt-hue-neutral-fg);
  font-size: 10px;
  line-height: 12px;
  white-space: nowrap;
  box-shadow: none;
}
.tt-combo-invalid {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  color: var(--tt-hue-amber-fg);
}
.tt-combo-invalid[data-invalid="true"] {
  color: var(--tt-hue-amber-fg);
}
.tt-combo-row[data-invalid="true"] .tt-combo-invalid,
.tt-combo-row[aria-selected="true"] .tt-combo-invalid {
  color: var(--tt-hue-red-fg);
}
.tt-combo-empty {
  display: flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  box-sizing: border-box;
  color: var(--tt-fg-muted);
  font-size: 12px;
  line-height: 20px;
}
`;

const COMBOBOX_ELEMENT_CSS = `
:host {
  display: inline-block;
  min-width: 0;
  box-sizing: border-box;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
.trigger {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  height: 22px;
  margin: 0;
  padding: 0 4px 0 6px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 0px);
  background: var(--tt-bg-elevated);
  color: var(--tt-fg);
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: none;
  outline: none;
  user-select: none;
}
.trigger:hover:not(:disabled) {
  border-color: var(--tt-border-strong);
}
.trigger[aria-expanded="true"] {
  border-color: var(--tt-border-strong);
}
.trigger:disabled {
  color: var(--tt-fg-disabled);
  cursor: default;
}
.trigger:focus-visible,
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
.label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.label.placeholder {
  color: var(--tt-fg-muted);
}
.dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  flex: 0 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--tt-border);
  border-radius: 0;
  box-shadow: none;
}
.icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  color: var(--tt-fg-muted);
}
.icon svg,
.invalid svg {
  display: block;
  width: 100%;
  height: 100%;
}
.invalid {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex: 0 0 12px;
  color: var(--tt-hue-amber-fg);
}
.invalid[data-invalid="true"] {
  color: var(--tt-hue-red-fg);
}
.chevron {
  display: block;
  width: 10px;
  height: 10px;
  flex: 0 0 10px;
  color: var(--tt-fg-muted);
  pointer-events: none;
}
`;

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

let comboboxPopoverSequence = 0;
let comboboxElementSheet: CSSStyleSheet | null = null;

function resolveDocument(
  portal: OverlayPortalManager,
  anchor: PortalAnchor,
): Document | null {
  const rootDoc = portal.rootEl?.ownerDocument ?? null;
  if (rootDoc !== null) return rootDoc;
  if (anchor.kind === 'dom') {
    const doc = anchor.el.ownerDocument ?? null;
    if (doc !== null) return doc;
  } else if (anchor.kind === 'world') {
    const doc = anchor.host.ownerDocument ?? null;
    if (doc !== null) return doc;
  }
  const globalDoc =
    (globalThis as { document?: Document | null }).document ?? null;
  return globalDoc;
}

function ensureComboboxStyles(doc: Document | null | undefined): void {
  if (doc === null || doc === undefined) return;
  const parent = doc.head ?? doc.documentElement;
  if (parent === null || parent === undefined) return;
  let existing: Element | null = null;
  if (typeof doc.querySelector === 'function') {
    existing = doc.querySelector('style[data-tt-combobox-styles]');
  }
  if (existing !== null) return;
  const style = doc.createElement('style');
  style.setAttribute('data-tt-combobox-styles', 'true');
  style.textContent = BASE_COMBOBOX_CSS;
  parent.appendChild(style);
}

function attachComboboxElementStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (comboboxElementSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(COMBOBOX_ELEMENT_CSS);
        comboboxElementSheet = created;
      }
      root.adoptedStyleSheets = [comboboxElementSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const doc =
    root.ownerDocument ??
    (globalThis as { document?: Document }).document ??
    document;
  const style = doc.createElement('style');
  style.textContent = COMBOBOX_ELEMENT_CSS;
  root.appendChild(style);
}

function createSvgIcon(
  doc: Document,
  name: string,
  size: number,
  className?: string,
): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const safeSize = Number.isFinite(size) && size > 0 ? size : 14;
  const svg = doc.createElementNS(ns, 'svg') as SVGSVGElement;
  svg.setAttribute('xmlns', ns);
  svg.setAttribute('width', String(safeSize));
  svg.setAttribute('height', String(safeSize));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(computeIconStrokeWidth(safeSize)));
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('stroke-linejoin', 'miter');
  svg.setAttribute('aria-hidden', 'true');
  if (className !== undefined) svg.setAttribute('class', className);
  if (isIconName(name)) {
    const rects = ICON_RECTS[name];
    if (rects !== undefined) {
      for (const rect of rects) {
        const rectEl = doc.createElementNS(ns, 'rect') as SVGRectElement;
        rectEl.setAttribute('x', String(rect.x));
        rectEl.setAttribute('y', String(rect.y));
        rectEl.setAttribute('width', String(rect.width));
        rectEl.setAttribute('height', String(rect.height));
        rectEl.setAttribute('fill', 'currentColor');
        rectEl.setAttribute('stroke', 'none');
        svg.appendChild(rectEl);
      }
    } else {
      const path = doc.createElementNS(ns, 'path') as SVGPathElement;
      path.setAttribute('d', ICON_PATHS[name]);
      svg.appendChild(path);
    }
  }
  return svg;
}

function isPrintableSingleChar(key: string): boolean {
  if (Array.from(key).length !== 1) return false;
  const code = key.charCodeAt(0);
  return code >= 32 && code !== 127;
}

export function openComboboxPopover<T = string>(
  portal: OverlayPortalManager,
  opts: ComboboxPopoverOptions<T>,
): PortalHandle {
  const id = opts.id ?? `tt-combobox-popover-${++comboboxPopoverSequence}`;
  const rootId = `${id}-root`;
  const listId = `${id}-listbox`;
  const isSearchable = opts.searchable ?? opts.options.length > 7;
  const equals = opts.equals ?? ((a: T, b: T): boolean => Object.is(a, b));
  const hasInitialValue = opts.value !== undefined;
  const isSelected = (option: ComboboxOption<T>): boolean =>
    hasInitialValue && equals(option.value, opts.value as T);

  ensureComboboxStyles(resolveDocument(portal, opts.anchor));

  const commanderItems: CommanderItem[] = opts.options.map((option) => ({
    id: option.id,
    label: option.label,
    category: option.group,
    keywords: [
      ...(option.keywords ?? []),
      ...(option.detail ? [option.detail] : []),
      ...(option.badge ? [option.badge] : []),
    ],
    disabled: option.disabled,
    data: option,
  }));

  let query = '';
  let visible: VisibleOption<T>[] = [];
  let activeIndex = -1;
  let rowEls: HTMLButtonElement[] = [];
  let listEl: HTMLElement | null = null;
  let searchInput: HTMLInputElement | null = null;
  let handle: PortalHandle | null = null;
  let closePopup: (reason?: PortalCloseReason) => void = () => {};
  let closed = false;
  let typeaheadBuffer = '';
  let typeaheadTimer: ReturnType<typeof setTimeout> | null = null;

  const handledKeyEvents = new WeakSet<Event>();

  const computeVisible = (nextQuery: string): void => {
    query = nextQuery;
    const matches = filterCommanderItems(commanderItems, nextQuery);
    visible = matches.map((match) => ({
      option: match.item.data as ComboboxOption<T>,
      ranges: match.ranges,
    }));
  };

  const firstEnabledIndex = (): number => {
    for (let i = 0; i < visible.length; i++) {
      const entry = visible[i];
      if (entry !== undefined && entry.option.disabled !== true) return i;
    }
    return -1;
  };

  const lastEnabledIndex = (): number => {
    for (let i = visible.length - 1; i >= 0; i--) {
      const entry = visible[i];
      if (entry !== undefined && entry.option.disabled !== true) return i;
    }
    return -1;
  };

  const initialActiveIndex = (): number => {
    for (let i = 0; i < visible.length; i++) {
      const entry = visible[i];
      if (
        entry !== undefined &&
        entry.option.disabled !== true &&
        isSelected(entry.option)
      ) {
        return i;
      }
    }
    return firstEnabledIndex();
  };

  const clearTypeaheadTimer = (): void => {
    if (typeaheadTimer !== null) {
      clearTimeout(typeaheadTimer);
      typeaheadTimer = null;
    }
  };

  const cleanup = (): void => {
    closed = true;
    clearTypeaheadTimer();
    typeaheadBuffer = '';
    handle = null;
  };

  const updateActiveDom = (scroll: boolean): void => {
    for (let i = 0; i < rowEls.length; i++) {
      const row = rowEls[i];
      if (row === undefined) continue;
      const active = i === activeIndex;
      if (active) {
        row.setAttribute('data-active', 'true');
        row.classList.add('tt-combo-active');
      } else {
        row.removeAttribute('data-active');
        row.classList.remove('tt-combo-active');
      }
    }
    const activeRow =
      activeIndex >= 0 ? rowEls[activeIndex] : undefined;
    const activeId = activeRow?.id ?? '';
    if (searchInput !== null) {
      if (activeId.length > 0) {
        searchInput.setAttribute('aria-activedescendant', activeId);
      } else {
        searchInput.removeAttribute('aria-activedescendant');
      }
    }
    if (listEl !== null) {
      if (activeId.length > 0) {
        listEl.setAttribute('aria-activedescendant', activeId);
      } else {
        listEl.removeAttribute('aria-activedescendant');
      }
    }
    if (scroll && activeRow !== undefined) {
      if (typeof activeRow.scrollIntoView === 'function') {
        try {
          activeRow.scrollIntoView({ block: 'nearest' });
        } catch {
          // Ignore scrollIntoView failures in synthetic environments.
        }
      }
    }
  };

  const setActive = (index: number, scroll = false): void => {
    const entry = visible[index];
    if (entry === undefined || entry.option.disabled === true) return;
    activeIndex = index;
    updateActiveDom(scroll);
  };

  const moveActive = (delta: 1 | -1): void => {
    const enabled: number[] = [];
    for (let i = 0; i < visible.length; i++) {
      const entry = visible[i];
      if (entry !== undefined && entry.option.disabled !== true) {
        enabled.push(i);
      }
    }
    if (enabled.length === 0) return;
    const currentPos = enabled.indexOf(activeIndex);
    let nextPos: number;
    if (currentPos < 0) {
      nextPos = delta > 0 ? 0 : enabled.length - 1;
    } else {
      nextPos = (currentPos + delta + enabled.length) % enabled.length;
    }
    const nextIndex = enabled[nextPos];
    if (nextIndex !== undefined) setActive(nextIndex, true);
  };

  const jumpToEdge = (first: boolean): void => {
    const index = first ? firstEnabledIndex() : lastEnabledIndex();
    if (index >= 0) setActive(index, true);
  };

  const commitIndex = (index: number): boolean => {
    const entry = visible[index];
    if (entry === undefined || entry.option.disabled === true) return false;
    opts.onSelect(entry.option);
    closePopup('commit');
    return true;
  };

  const handleTypeahead = (key: string): void => {
    typeaheadBuffer += key;
    clearTypeaheadTimer();
    typeaheadTimer = setTimeout(() => {
      typeaheadBuffer = '';
      typeaheadTimer = null;
    }, 500);
    const lower = typeaheadBuffer.toLowerCase();
    let prefixIndex = -1;
    let bestIndex = -1;
    let bestScore = 0;
    for (let i = 0; i < visible.length; i++) {
      const entry = visible[i];
      if (entry === undefined || entry.option.disabled === true) continue;
      const label = entry.option.label;
      if (prefixIndex < 0 && label.toLowerCase().startsWith(lower)) {
        prefixIndex = i;
      }
      const score = fuzzyScore(typeaheadBuffer, label).score;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    const target = prefixIndex >= 0 ? prefixIndex : bestIndex;
    if (target >= 0) setActive(target, true);
  };

  const handleKey = (key: string, mods: KeyModifiers): boolean => {
    switch (key) {
      case 'ArrowDown':
        moveActive(1);
        return true;
      case 'ArrowUp':
        moveActive(-1);
        return true;
      case 'Home':
        jumpToEdge(true);
        return true;
      case 'End':
        jumpToEdge(false);
        return true;
      case 'Enter':
      case 'Tab':
        return commitIndex(activeIndex);
      case 'Escape':
      case 'Esc':
        closePopup('escape');
        return true;
      default:
        if (isSearchable) return false;
        if (
          mods.ctrlKey === true ||
          mods.metaKey === true ||
          mods.altKey === true
        ) {
          return false;
        }
        if (!isPrintableSingleChar(key)) return false;
        handleTypeahead(key);
        return true;
    }
  };

  const renderRows = (): void => {
    const list = listEl;
    if (list === null) return;
    const doc = list.ownerDocument ?? resolveDocument(portal, opts.anchor);
    if (doc === null) return;
    while (list.firstChild !== null) {
      list.removeChild(list.firstChild);
    }
    rowEls = [];

    if (visible.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'tt-combo-empty';
      empty.textContent = opts.emptyText ?? 'No matches';
      list.appendChild(empty);
      updateActiveDom(false);
      return;
    }

    const showGroups = query.trim().length === 0;
    let lastGroup: string | undefined;

    for (let index = 0; index < visible.length; index++) {
      const entry = visible[index];
      if (entry === undefined) continue;
      const option = entry.option;

      if (showGroups && option.group !== undefined && option.group.length > 0) {
        if (option.group !== lastGroup) {
          const header = doc.createElement('div');
          header.className = 'tt-combo-group';
          header.setAttribute('role', 'presentation');
          header.textContent = option.group;
          list.appendChild(header);
          lastGroup = option.group;
        }
      } else {
        lastGroup = undefined;
      }

      const selected = isSelected(option);
      const disabled = option.disabled === true;
      const row = doc.createElement('button');
      row.type = 'button';
      row.setAttribute('type', 'button');
      row.className = 'tt-combo-row';
      row.setAttribute('part', 'option');
      row.setAttribute('role', 'option');
      row.setAttribute('data-index', String(index));
      row.setAttribute('aria-selected', selected ? 'true' : 'false');
      row.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      row.setAttribute('tabindex', '-1');
      row.tabIndex = -1;
      const rowId = `${rootId}-option-${index}`;
      row.id = rowId;
      row.setAttribute('id', rowId);
      if (disabled) {
        row.disabled = true;
        row.setAttribute('disabled', '');
      }
      if (option.invalidCurrent === true) {
        row.setAttribute('data-invalid', 'true');
      }

      if (selected) {
        const check = doc.createElement('span');
        check.className = 'tt-combo-check';
        check.setAttribute('aria-hidden', 'true');
        check.appendChild(createSvgIcon(doc, 'check', 12));
        row.appendChild(check);
      } else {
        const spacer = doc.createElement('span');
        spacer.className = 'tt-combo-check-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        row.appendChild(spacer);
      }

      if (option.dotColor !== undefined && option.dotColor.length > 0) {
        const dot = doc.createElement('span');
        dot.className = 'tt-combo-dot';
        dot.setAttribute('aria-hidden', 'true');
        dot.style.backgroundColor = option.dotColor;
        row.appendChild(dot);
      }

      if (option.icon !== undefined && option.icon.length > 0) {
        const icon = doc.createElement('span');
        icon.className = 'tt-combo-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.appendChild(createSvgIcon(doc, option.icon, 12));
        row.appendChild(icon);
      }

      const label = doc.createElement('span');
      label.className = 'tt-combo-label';
      const segments = splitHighlightSegments(option.label, entry.ranges);
      for (const segment of segments) {
        if (segment.matched) {
          const mark = doc.createElement('mark');
          mark.className = 'tt-combo-hl';
          mark.textContent = segment.text;
          label.appendChild(mark);
        } else {
          label.appendChild(doc.createTextNode(segment.text));
        }
      }
      row.appendChild(label);

      if (option.detail !== undefined && option.detail.length > 0) {
        const detail = doc.createElement('span');
        detail.className = 'tt-combo-detail';
        detail.textContent = option.detail;
        row.appendChild(detail);
      }

      if (option.badge !== undefined && option.badge.length > 0) {
        const badge = doc.createElement('span');
        badge.className = 'tt-combo-badge';
        const rawHue = option.badgeHue ?? 'neutral';
        const hue = /^[a-z0-9-]+$/i.test(rawHue) ? rawHue : 'neutral';
        badge.setAttribute('data-hue', hue);
        badge.style.backgroundColor = `var(--tt-hue-${hue}-bg)`;
        badge.style.color = `var(--tt-hue-${hue}-fg)`;
        badge.style.borderColor = `var(--tt-hue-${hue}-stroke)`;
        badge.textContent = option.badge;
        row.appendChild(badge);
      }

      if (option.invalidCurrent === true) {
        const invalid = doc.createElement('span');
        invalid.className = 'tt-combo-invalid';
        invalid.setAttribute('data-invalid', 'true');
        invalid.setAttribute('title', 'Invalid current value');
        invalid.setAttribute('aria-label', 'Invalid current value');
        invalid.appendChild(createSvgIcon(doc, 'alert', 12));
        row.appendChild(invalid);
      }

      const onHover = (): void => {
        if (!disabled) setActive(index, false);
      };
      const onPreventFocus = (event: Event): void => {
        event.preventDefault();
      };
      row.addEventListener('pointermove', onHover);
      row.addEventListener('pointerenter', onHover);
      row.addEventListener('mouseenter', onHover);
      row.addEventListener('mousemove', onHover);
      row.addEventListener('pointerdown', onPreventFocus);
      row.addEventListener('mousedown', onPreventFocus);
      row.addEventListener('click', () => {
        if (disabled) return;
        opts.onSelect(option);
        closePopup('commit');
      });

      list.appendChild(row);
      rowEls.push(row);
    }

    updateActiveDom(false);
  };

  const opened = portal.open({
    id,
    anchor: opts.anchor,
    layer: opts.layer,
    preferredPlacement: opts.preferredPlacement,
    offset: opts.offset,
    matchAnchorWidth: opts.matchAnchorWidth,
    minWidth: opts.minWidth,
    maxWidth: opts.maxWidth,
    maxHeight: opts.maxHeight,
    scrollBehavior: opts.scrollBehavior,
    outsideClick: opts.outsideClick,
    parentPortalId: opts.parentPortalId,
    restoreFocusEl: opts.restoreFocusEl,
    subscribeCamera: opts.subscribeCamera,
    onKey: (ev: FocusKeyEvent): boolean => handleKey(ev.key, ev),
    onClose: (reason: PortalCloseReason): void => {
      cleanup();
      if (reason !== 'commit') {
        opts.onCancel?.();
      }
    },
    render: (panelEl, close): Disposer => {
      closePopup = close;
      const doc =
        panelEl.ownerDocument ?? resolveDocument(portal, opts.anchor);
      if (doc === null) {
        return () => {
          cleanup();
        };
      }
      ensureComboboxStyles(doc);
      panelEl.setAttribute('data-tt-combobox', 'true');

      const root = doc.createElement('div');
      root.className = 'tt-combo';
      root.setAttribute('data-tt-combobox-root', 'true');
      root.id = rootId;
      root.setAttribute('id', rootId);

      if (isSearchable) {
        const bar = doc.createElement('div');
        bar.className = 'tt-combo-searchbar';
        const searchIcon = doc.createElement('span');
        searchIcon.className = 'tt-combo-search-icon';
        searchIcon.setAttribute('aria-hidden', 'true');
        searchIcon.appendChild(createSvgIcon(doc, 'search', 12));
        const input = doc.createElement('input');
        input.type = 'text';
        input.setAttribute('type', 'text');
        input.className = 'tt-combo-search';
        input.setAttribute('data-tt-text-input', 'true');
        input.setAttribute('spellcheck', 'false');
        input.spellcheck = false;
        input.setAttribute('autocomplete', 'off');
        input.setAttribute(
          'placeholder',
          opts.placeholder ?? 'Filter options…',
        );
        input.setAttribute('aria-label', 'Filter options');
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-controls', listId);
        input.setAttribute('aria-expanded', 'true');
        input.value = '';
        input.addEventListener('input', () => {
          computeVisible(input.value);
          activeIndex = firstEnabledIndex();
          renderRows();
          if (handle !== null && typeof handle.reposition === 'function') {
            handle.reposition();
          }
        });
        bar.append(searchIcon, input);
        root.appendChild(bar);
        searchInput = input;
      }

      const list = doc.createElement('div');
      list.className = 'tt-combo-list tt-scrollbar';
      list.setAttribute('role', 'listbox');
      list.setAttribute('id', listId);
      list.setAttribute('tabindex', '-1');
      list.tabIndex = -1;
      if (isSearchable) {
        list.setAttribute('aria-label', 'Options');
      }
      root.appendChild(list);
      listEl = list;
      panelEl.appendChild(root);

      computeVisible('');
      activeIndex = initialActiveIndex();
      renderRows();

      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.defaultPrevented) return;
        if (handledKeyEvents.has(event)) return;
        const handled = handleKey(event.key, {
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
        });
        if (!handled) return;
        handledKeyEvents.add(event);
        event.preventDefault();
        event.stopPropagation();
      };

      const keydownTargets: HTMLElement[] = [panelEl, list];
      if (searchInput !== null) keydownTargets.push(searchInput);
      for (const target of keydownTargets) {
        target.addEventListener('keydown', onKeyDown as EventListener);
      }

      queueMicrotask(() => {
        if (closed) return;
        if (searchInput !== null) {
          searchInput.focus();
        } else {
          list.focus();
        }
      });

      return () => {
        cleanup();
        for (const target of keydownTargets) {
          target.removeEventListener('keydown', onKeyDown as EventListener);
        }
      };
    },
  });

  handle = opened;
  return opened;
}

export class TtComboboxElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'value',
    'placeholder',
    'disabled',
    'searchable',
    'aria-label',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _trigger: HTMLButtonElement;
  private _options: ComboboxOption<string>[] = [];
  private _portal: OverlayPortalManager | null = null;
  private _lazyPortal: OverlayPortalManager | null = null;
  private _popover: PortalHandle | null = null;

  private readonly _onTriggerClick = (): void => {
    if (this.disabled) return;
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  };

  private readonly _onTriggerKeyDown = (event: KeyboardEvent): void => {
    if (this.disabled) return;
    if (
      event.key === 'Enter' ||
      event.key === ' ' ||
      event.key === 'Spacebar' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp'
    ) {
      event.preventDefault();
      this.open();
      return;
    }
    if (event.key === 'Escape' && this.isOpen) {
      event.preventDefault();
      this.close();
    }
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachComboboxElementStyles(this._root);
    const doc = this.ownerDocument ?? document;
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.setAttribute('type', 'button');
    trigger.setAttribute('part', 'trigger');
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.className = 'trigger';
    trigger.addEventListener('click', this._onTriggerClick);
    trigger.addEventListener('keydown', this._onTriggerKeyDown);
    this._root.appendChild(trigger);
    this._trigger = trigger;
    this.sync();
  }

  get options(): ComboboxOption<string>[] {
    return this._options.map((option) => ({ ...option }));
  }

  set options(value: readonly ComboboxOption<string>[]) {
    this._options = value.map((option) => ({ ...option }));
    this.sync();
  }

  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  set value(value: string) {
    if (this.getAttribute('value') !== value) {
      this.setAttribute('value', value);
    }
    this.sync();
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? '';
  }

  set placeholder(value: string) {
    if (value.length > 0) {
      this.setAttribute('placeholder', value);
    } else {
      this.removeAttribute('placeholder');
    }
    this.sync();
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
    this.sync();
  }

  get searchable(): boolean | undefined {
    if (!this.hasAttribute('searchable')) return undefined;
    const raw = this.getAttribute('searchable');
    if (raw !== null && raw.toLowerCase() === 'false') return false;
    return true;
  }

  set searchable(value: boolean | undefined) {
    if (value === undefined) {
      this.removeAttribute('searchable');
    } else if (value) {
      this.setAttribute('searchable', '');
    } else {
      this.setAttribute('searchable', 'false');
    }
  }

  get portal(): OverlayPortalManager | null {
    return this._portal;
  }

  set portal(value: OverlayPortalManager | null) {
    this._portal = value;
  }

  get isOpen(): boolean {
    return this._popover !== null && this._popover.isOpen;
  }

  open(): void {
    if (this.disabled || this.isOpen) return;
    const portal = this._ensurePortal();
    const options = this._options.map((option) => ({ ...option }));
    const placeholder = this.placeholder;
    const handle = openComboboxPopover(portal, {
      anchor: { kind: 'dom', el: this._trigger },
      options,
      value: this.value,
      searchable: this.searchable,
      placeholder: placeholder.length > 0 ? placeholder : undefined,
      restoreFocusEl: this._trigger,
      onSelect: (option) => {
        this._popover = null;
        this.value = option.value;
        this.sync();
        this.dispatchEvent(
          new Event('change', { bubbles: true, composed: true }),
        );
        this.dispatchEvent(
          new CustomEvent<{ value: string; option: ComboboxOption<string> }>(
            'tt-change',
            {
              bubbles: true,
              composed: true,
              detail: { value: option.value, option },
            },
          ),
        );
      },
      onCancel: () => {
        this._popover = null;
        this.sync();
      },
    });
    this._popover = handle;
    this.sync();
  }

  close(): void {
    const handle = this._popover;
    this._popover = null;
    if (handle !== null && handle.isOpen) {
      handle.close('programmatic');
    }
    this.sync();
  }

  attributeChangedCallback(name: string): void {
    if (name === 'disabled' && this.disabled && this.isOpen) {
      this.close();
    }
    this.sync();
  }

  connectedCallback(): void {
    this.sync();
  }

  disconnectedCallback(): void {
    this.close();
    if (this._lazyPortal !== null) {
      this._lazyPortal.dispose();
      this._lazyPortal = null;
    }
  }

  private _ensurePortal(): OverlayPortalManager {
    if (this._portal !== null) return this._portal;
    if (this._lazyPortal === null) {
      const ownerDoc = this.ownerDocument;
      this._lazyPortal = createOverlayPortalManager(
        new FocusStack(),
        ownerDoc ?? undefined,
      );
    }
    return this._lazyPortal;
  }

  private sync(): void {
    const trigger = this._trigger;
    if (!trigger) return;
    const value = this.value;
    const selected = this._options.find((option) => option.value === value);
    const disabled = this.disabled;
    trigger.disabled = disabled;
    if (disabled) {
      trigger.setAttribute('aria-disabled', 'true');
    } else {
      trigger.removeAttribute('aria-disabled');
    }
    trigger.setAttribute('aria-expanded', this.isOpen ? 'true' : 'false');
    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      trigger.setAttribute('aria-label', ariaLabel);
    } else {
      trigger.removeAttribute('aria-label');
    }

    const doc = trigger.ownerDocument ?? document;
    while (trigger.firstChild !== null) {
      trigger.removeChild(trigger.firstChild);
    }

    if (
      selected !== undefined &&
      selected.dotColor !== undefined &&
      selected.dotColor.length > 0
    ) {
      const dot = doc.createElement('span');
      dot.className = 'dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.style.backgroundColor = selected.dotColor;
      trigger.appendChild(dot);
    }

    if (
      selected !== undefined &&
      selected.icon !== undefined &&
      selected.icon.length > 0
    ) {
      const icon = doc.createElement('span');
      icon.className = 'icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.appendChild(createSvgIcon(doc, selected.icon, 12));
      trigger.appendChild(icon);
    }

    if (selected !== undefined && selected.invalidCurrent === true) {
      const invalid = doc.createElement('span');
      invalid.className = 'invalid';
      invalid.setAttribute('data-invalid', 'true');
      invalid.setAttribute('title', 'Invalid current value');
      invalid.setAttribute('aria-label', 'Invalid current value');
      invalid.appendChild(createSvgIcon(doc, 'alert', 12));
      trigger.appendChild(invalid);
    }

    const label = doc.createElement('span');
    const hasLabel =
      selected !== undefined && selected.label.length > 0;
    label.className = hasLabel ? 'label' : 'label placeholder';
    label.textContent = hasLabel ? selected.label : this.placeholder;
    trigger.appendChild(label);

    const chevron = createSvgIcon(doc, 'chevron-down', 10, 'chevron');
    trigger.appendChild(chevron);
  }
}
