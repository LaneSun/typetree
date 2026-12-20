import { FocusLayer } from '@typetree/core';
import type { FocusStack, NodeId } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type {
  FrameCamera,
  FrameDecorKind,
  InlineCompletionItem,
  InlineEditRequest,
  InlineNumericStep,
  Rect,
  ThemePaletteSnapshot,
} from '../contracts.js';

export interface FloatingInlineEditorOptions {
  readonly host: HTMLElement;
  readonly focusStack: FocusStack;
  readonly quotesInsetPx?: number;
  readonly onRestoreFocus?: () => void;
}

export interface InlineEditOpenContext {
  readonly camera?: FrameCamera;
  readonly palette?: ThemePaletteSnapshot;
  readonly decor?: FrameDecorKind;
  readonly quotesInsetPx?: number;
  readonly selectAll?: boolean;
}

export interface CompletionPopupAnchor {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface CompletionPopupViewport {
  readonly width: number;
  readonly height: number;
}

export interface InlineCompletionPopupOptions {
  readonly onSelect: (item: InlineCompletionItem) => void;
  readonly document?: Document;
  readonly doc?: Document;
}

const DEFAULT_QUOTES_INSET_PX = 6;
const SINGLE_LINE_NEWLINE_RE = /[\r\n]+/g;
const SCRUB_GUTTER_STEP_PX = 4;
const POPUP_ROW_HEIGHT_PX = 20;
const ERROR_HEIGHT_PX = 18;
const POPUP_MAX_HEIGHT_PX = 200;

function detachNode(node: Node): void {
  const parent = node.parentNode;
  if (parent !== null) {
    parent.removeChild(node);
  }
}

function appendChildNode(parent: Node, child: Node): void {
  if (child.parentNode !== parent) {
    detachNode(child);
    parent.appendChild(child);
  }
}

function countDecimalPlaces(value: string): number {
  const normalized = value.trim().toLowerCase();
  const expIndex = normalized.indexOf('e');
  const mantissa = expIndex >= 0 ? normalized.slice(0, expIndex) : normalized;
  const exponent =
    expIndex >= 0 ? Number.parseInt(normalized.slice(expIndex + 1), 10) : 0;
  const dotIndex = mantissa.indexOf('.');
  const fractionDigits =
    dotIndex >= 0 ? mantissa.length - dotIndex - 1 : 0;
  const safeExponent = Number.isFinite(exponent) ? exponent : 0;
  return Math.max(0, fractionDigits - safeExponent);
}

export function stepNumericText(
  currentText: string,
  spec: InlineNumericStep,
  steps: number,
  modifiers?: { readonly shift?: boolean; readonly alt?: boolean },
): string | null {
  const trimmed = currentText.trim();
  if (trimmed === '') return null;
  if (!Number.isFinite(steps)) return null;

  if (spec.bigint === true) {
    const hasSuffix = trimmed.endsWith('n');
    const core = hasSuffix ? trimmed.slice(0, -1) : trimmed;
    if (!/^[+-]?\d+$/.test(core)) return null;

    let current: bigint;
    try {
      current = BigInt(core);
    } catch {
      return null;
    }

    const rawStep =
      Number.isFinite(spec.step) && spec.step !== 0 ? spec.step : 1;
    const baseStep = BigInt(
      Math.max(1, Math.round(Math.abs(rawStep))),
    );
    let effectiveStep: bigint;
    if (modifiers?.shift) {
      effectiveStep = baseStep * 10n;
    } else if (modifiers?.alt) {
      effectiveStep = baseStep >= 10n ? baseStep / 10n : 1n;
    } else {
      effectiveStep = baseStep;
    }

    let next = current + BigInt(Math.trunc(steps)) * effectiveStep;
    const min =
      spec.min !== undefined && Number.isFinite(spec.min)
        ? BigInt(Math.ceil(spec.min))
        : undefined;
    const max =
      spec.max !== undefined && Number.isFinite(spec.max)
        ? BigInt(Math.floor(spec.max))
        : undefined;
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    return hasSuffix ? `${next.toString()}n` : next.toString();
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;

  let step = Number.isFinite(spec.step) && spec.step > 0 ? spec.step : 1;
  if (modifiers?.shift) {
    step *= 10;
  } else if (modifiers?.alt) {
    step *= 0.1;
  }
  if (spec.integer) {
    step = Math.max(1, Math.round(step));
  }

  let next = parsed + steps * step;
  const decimals = spec.integer
    ? 0
    : Math.min(
        10,
        Math.max(
          countDecimalPlaces(trimmed),
          countDecimalPlaces(String(step)),
        ),
      );
  next = Number(next.toFixed(decimals));
  if (spec.min !== undefined && Number.isFinite(spec.min) && next < spec.min) {
    next = spec.min;
  }
  if (spec.max !== undefined && Number.isFinite(spec.max) && next > spec.max) {
    next = spec.max;
  }
  if (Object.is(next, -0)) next = 0;
  return String(next);
}

function scoreCompletionValue(value: string, needle: string): number {
  if (value === '') return 0;
  const candidate = value.toLowerCase();
  if (candidate === needle) return 4;
  if (candidate.startsWith(needle)) return 3;
  if (candidate.includes(needle)) return 2;

  let needleIndex = 0;
  for (
    let i = 0;
    i < candidate.length && needleIndex < needle.length;
    i += 1
  ) {
    if (candidate.charAt(i) === needle.charAt(needleIndex)) {
      needleIndex += 1;
    }
  }
  return needleIndex === needle.length ? 1 : 0;
}

export function filterCompletionItems(
  items: readonly InlineCompletionItem[],
  query: string,
): readonly InlineCompletionItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return items;

  const scored: Array<{
    readonly item: InlineCompletionItem;
    readonly score: number;
    readonly order: number;
  }> = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    const score = Math.max(
      scoreCompletionValue(item.label, needle),
      scoreCompletionValue(item.insertText, needle),
    );
    if (score > 0) {
      scored.push({ item, score, order: index });
    }
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.order - b.order;
  });
  return scored.map((entry) => entry.item);
}

export class InlineCompletionPopup {
  private readonly _onSelect: (item: InlineCompletionItem) => void;
  private readonly _document: Document;
  private readonly _element: HTMLDivElement;
  private readonly _rows: HTMLDivElement[] = [];
  private _items: readonly InlineCompletionItem[] = [];
  private _palette: ThemePaletteSnapshot | null = null;
  private _activeIndex = -1;
  private _visible = false;
  private _disposed = false;

  private readonly _handleContainerPointerDown = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  constructor(onSelect: (item: InlineCompletionItem) => void, doc?: Document);
  constructor(options: InlineCompletionPopupOptions);
  constructor(
    doc: Document,
    onSelect: (item: InlineCompletionItem) => void,
  );
  constructor(
    onSelectOrOptionsOrDoc:
      | ((item: InlineCompletionItem) => void)
      | InlineCompletionPopupOptions
      | Document,
    docOrOnSelect?: Document | ((item: InlineCompletionItem) => void),
  ) {
    let resolvedDoc: Document;
    if (typeof onSelectOrOptionsOrDoc === 'function') {
      this._onSelect = onSelectOrOptionsOrDoc;
      resolvedDoc =
        typeof docOrOnSelect === 'object' && docOrOnSelect !== null
          ? docOrOnSelect
          : globalThis.document;
    } else if (typeof docOrOnSelect === 'function') {
      resolvedDoc = onSelectOrOptionsOrDoc as Document;
      this._onSelect = docOrOnSelect;
    } else {
      const options = onSelectOrOptionsOrDoc as InlineCompletionPopupOptions;
      this._onSelect = options.onSelect;
      resolvedDoc = options.document ?? options.doc ?? globalThis.document;
    }
    this._document = resolvedDoc;

    this._element = this._document.createElement('div');
    this._element.className = 'tt-inline-completion-popup';
    this._element.setAttribute('role', 'listbox');
    this._element.style.position = 'absolute';
    this._element.style.left = '0';
    this._element.style.top = '100%';
    this._element.style.minWidth = '100%';
    this._element.style.boxShadow = 'none';
    this._element.style.borderRadius = 'var(--tt-radius, 2px)';
    this._element.style.maxHeight = `${POPUP_MAX_HEIGHT_PX}px`;
    this._element.style.overflowY = 'auto';
    this._element.style.boxSizing = 'border-box';
    this._element.style.zIndex = '110';
    this._element.style.display = 'none';
    this._element.style.margin = '0';
    this._element.style.padding = '0';
    this._element.style.border = '1px solid var(--tt-border-strong)';
    this._element.style.backgroundColor = 'var(--tt-bg-elevated)';
    this._element.style.color = 'var(--tt-fg)';
    this._element.style.fontFamily = 'var(--tt-font-sans)';
    this._element.style.pointerEvents = 'auto';
    this._element.addEventListener(
      'pointerdown',
      this._handleContainerPointerDown,
    );
  }

  get element(): HTMLDivElement {
    return this._element;
  }

  get isVisible(): boolean {
    return this._visible;
  }

  get items(): readonly InlineCompletionItem[] {
    return this._items;
  }

  get activeIndex(): number {
    return this._activeIndex;
  }

  mount(parent: HTMLElement): void {
    if (this._disposed) return;
    appendChildNode(parent, this._element);
  }

  unmount(): void {
    this.hide();
    detachNode(this._element);
  }

  update(
    items: readonly InlineCompletionItem[],
    palette: ThemePaletteSnapshot | null,
  ): void {
    if (this._disposed) return;
    this._items = [...items];
    this._palette = palette;
    this._activeIndex = this._items.length > 0 ? 0 : -1;
    this._applyRootStyle();
    this._renderRows();
    if (this._items.length > 0) {
      this._visible = true;
      this._element.style.display = 'block';
    } else {
      this.hide();
    }
  }

  position(
    anchor: CompletionPopupAnchor,
    viewport: CompletionPopupViewport,
    isPortal: boolean,
    hasErrorBelow: boolean,
    hasErrorAbove = false,
  ): void {
    if (this._disposed) return;
    if (isPortal) {
      const width = anchor.width;
      const maxLeft = Math.max(0, viewport.width - width);
      const clampedLeft = Math.max(0, Math.min(anchor.left, maxLeft));
      const estimatedHeight = Math.min(
        POPUP_MAX_HEIGHT_PX,
        Math.max(1, this._items.length) * POPUP_ROW_HEIGHT_PX + 2,
      );
      const belowTop =
        anchor.top + anchor.height + (hasErrorBelow ? ERROR_HEIGHT_PX : 0);
      const aboveAnchorTop =
        anchor.top - (hasErrorAbove ? ERROR_HEIGHT_PX : 0);
      const shouldFlip =
        belowTop + estimatedHeight > viewport.height &&
        aboveAnchorTop - estimatedHeight >= 0;
      const top = shouldFlip ? aboveAnchorTop - estimatedHeight : belowTop;

      this._element.style.position = 'fixed';
      this._element.style.zIndex = '110';
      this._element.style.left = `${Math.round(clampedLeft)}px`;
      this._element.style.top = `${Math.round(top)}px`;
      this._element.style.minWidth = `${Math.round(anchor.width)}px`;
    } else {
      this._element.style.position = 'absolute';
      this._element.style.zIndex = '110';
      this._element.style.left = '0';
      this._element.style.top = hasErrorBelow
        ? `calc(100% + ${ERROR_HEIGHT_PX}px)`
        : '100%';
      this._element.style.minWidth = '100%';
    }
  }

  moveSelection(delta: number): void {
    if (this._items.length === 0) return;
    if (!Number.isFinite(delta)) return;
    const length = this._items.length;
    const next = this._activeIndex + Math.trunc(delta);
    this._activeIndex = ((next % length) + length) % length;
    this._syncSelection();
  }

  getActiveItem(): InlineCompletionItem | null {
    const item = this._items[this._activeIndex];
    return item ?? null;
  }

  hide(): void {
    this._visible = false;
    this._element.style.display = 'none';
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.unmount();
    this._element.removeEventListener(
      'pointerdown',
      this._handleContainerPointerDown,
    );
    this._clearRows();
    this._items = [];
    this._activeIndex = -1;
  }

  private _applyRootStyle(): void {
    const palette = this._palette;
    const bgElevated =
      palette !== null ? palette.bgElevated : 'var(--tt-bg-elevated)';
    const borderStrong =
      palette !== null ? palette.borderStrong : 'var(--tt-border-strong)';
    const fg = palette !== null ? palette.fg : 'var(--tt-fg)';
    const fontSans =
      palette !== null &&
      typeof palette.fontSans === 'string' &&
      palette.fontSans.length > 0
        ? palette.fontSans
        : 'var(--tt-font-sans)';

    this._element.style.backgroundColor = bgElevated;
    this._element.style.border = `1px solid ${borderStrong}`;
    this._element.style.color = fg;
    this._element.style.fontFamily = fontSans;
  }

  private _clearRows(): void {
    for (const row of this._rows) {
      detachNode(row);
    }
    this._rows.length = 0;
  }

  private _renderRows(): void {
    this._clearRows();
    const palette = this._palette;
    const fg = palette !== null ? palette.fg : 'var(--tt-fg)';
    const fgMuted = palette !== null ? palette.fgMuted : 'var(--tt-fg-muted)';
    const borderStrong =
      palette !== null ? palette.borderStrong : 'var(--tt-border-strong)';

    for (let index = 0; index < this._items.length; index += 1) {
      const item = this._items[index];
      if (item === undefined) continue;

      const row = this._document.createElement('div');
      row.className = 'tt-inline-completion-item';
      row.setAttribute('role', 'option');
      row.style.height = '20px';
      row.style.lineHeight = '20px';
      row.style.padding = '0 6px 0 4px';
      row.style.borderLeft = '2px solid transparent';
      row.style.boxShadow = 'none';
      row.style.fontSize = '12px';
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.gap = '8px';
      row.style.cursor = 'pointer';
      row.style.boxSizing = 'border-box';
      row.style.whiteSpace = 'nowrap';
      row.style.overflow = 'hidden';
      row.style.color = fg;

      const label = this._document.createElement('span');
      label.className = 'tt-inline-completion-label';
      label.textContent = item.label;
      label.style.flex = '1 1 auto';
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      row.appendChild(label);

      if (item.detail !== undefined && item.detail !== '') {
        const detail = this._document.createElement('span');
        detail.className = 'tt-inline-completion-detail';
        detail.textContent = item.detail;
        detail.style.color = fgMuted;
        detail.style.fontSize = '11px';
        detail.style.flex = '0 1 auto';
        detail.style.overflow = 'hidden';
        detail.style.textOverflow = 'ellipsis';
        row.appendChild(detail);
      }

      if (item.badge !== undefined && item.badge !== '') {
        const badge = this._document.createElement('span');
        badge.className = 'tt-inline-completion-badge';
        badge.textContent = item.badge;
        badge.style.color = fgMuted;
        badge.style.border = `1px solid ${borderStrong}`;
        badge.style.borderRadius = 'var(--tt-radius, 2px)';
        badge.style.padding = '0 4px';
        badge.style.fontSize = '10px';
        badge.style.lineHeight = '14px';
        badge.style.flex = '0 0 auto';
        row.appendChild(badge);
      }

      row.addEventListener('pointerdown', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        const pointer = e as PointerEvent;
        if (pointer.button !== 0) return;
        this._onSelect(item);
      });

      this._element.appendChild(row);
      this._rows.push(row);
    }

    this._syncSelection();
  }

  private _syncSelection(): void {
    const palette = this._palette;
    const selectionFill =
      palette !== null ? palette.selectionFill : 'var(--tt-selection-fill)';
    const selection =
      palette !== null ? palette.selection : 'var(--tt-selection)';
    const fg = palette !== null ? palette.fg : 'var(--tt-fg)';

    for (let index = 0; index < this._rows.length; index += 1) {
      const row = this._rows[index];
      if (row === undefined) continue;
      const active = index === this._activeIndex;
      row.setAttribute('aria-selected', active ? 'true' : 'false');
      row.style.backgroundColor = active ? selectionFill : 'transparent';
      row.style.color = fg;
      row.style.borderLeft = active
        ? `2px solid ${selection}`
        : '2px solid transparent';
      row.style.boxShadow = 'none';
    }
  }
}

export class FloatingInlineEditor {
  private readonly _host: HTMLElement;
  private readonly _focusStack: FocusStack;
  private readonly _quotesInsetPx: number;
  private readonly _onRestoreFocus: (() => void) | undefined;
  private readonly _document: Document;
  private readonly _wrapper: HTMLDivElement;
  private readonly _input: HTMLTextAreaElement;
  private readonly _error: HTMLDivElement;

  private _active: InlineEditRequest | null = null;
  private _popFocus: Disposer | null = null;
  private _palette: ThemePaletteSnapshot | null = null;
  private _decor: FrameDecorKind | undefined;
  private _activeQuotesInsetPx: number = DEFAULT_QUOTES_INSET_PX;
  private _isComposing = false;
  private _validationError: string | null = null;
  private _baseHeight = 0;
  private _currentHeight: number | null = null;
  private _lineHeightPx = 20;
  private _disposed = false;

  private _wrapperLeft = 0;
  private _wrapperTop = 0;
  private _wrapperWidth = 0;
  private _wrapperHeight = 0;
  private _errorIsAbove = false;

  private _completionPopup: InlineCompletionPopup | null = null;
  private _completionsDismissedForValue: string | null = null;

  private _scrubGutter: HTMLDivElement | null = null;
  private _scrubbing = false;
  private _scrubPointerId: number | null = null;
  private _scrubStartX = 0;
  private _scrubBaseText = '';

  private readonly _handleInput = (): void => {
    const req = this._active;
    if (req === null) return;
    if (!req.multiline) {
      const sanitized = this._input.value.replace(SINGLE_LINE_NEWLINE_RE, '');
      if (sanitized !== this._input.value) {
        this._input.value = sanitized;
      }
    }
    this._validate(this._input.value);
    if (req.multiline) {
      this._syncAutoHeight();
    }
    this._refreshCompletions();
  };

  private readonly _handleKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing || e.keyCode === 229 || this._isComposing) return;
    const req = this._active;
    if (req === null) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.isCompletionOpen) {
        this._dismissCompletions(true);
        return;
      }
      this.cancel();
      return;
    }

    if (this.isCompletionOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        this._completionPopup?.moveSelection(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        this._completionPopup?.moveSelection(-1);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const item = this._completionPopup?.getActiveItem() ?? null;
        this._dismissCompletions();
        if (item !== null) {
          this._acceptCompletion(item);
        }
        return;
      }
    }

    if (
      (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
      !this.isCompletionOpen &&
      req.numericStep !== undefined
    ) {
      e.preventDefault();
      e.stopPropagation();
      const direction = e.key === 'ArrowUp' ? 1 : -1;
      const next = stepNumericText(
        this._input.value,
        req.numericStep,
        direction,
        { shift: e.shiftKey, alt: e.altKey },
      );
      if (next !== null) {
        this._input.value = next;
        this._validate(next);
      }
      return;
    }

    if (e.key === 'Tab' && !this.isCompletionOpen) {
      if (req.onTabCommit !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        const direction: 1 | -1 = e.shiftKey ? -1 : 1;
        const nextText = this._input.value;
        if (this.commit()) {
          req.onTabCommit(direction, nextText);
        }
      }
      return;
    }

    if (e.key === 'Enter') {
      if (req.multiline && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.commit();
    }
  };

  private readonly _handleCompositionStart = (): void => {
    this._isComposing = true;
  };

  private readonly _handleCompositionEnd = (): void => {
    this._isComposing = false;
    const req = this._active;
    if (req === null) return;
    if (!req.multiline) {
      const sanitized = this._input.value.replace(SINGLE_LINE_NEWLINE_RE, '');
      if (sanitized !== this._input.value) {
        this._input.value = sanitized;
      }
    }
    this._validate(this._input.value);
    if (req.multiline) {
      this._syncAutoHeight();
    }
    this._refreshCompletions();
  };

  private readonly _handleBlur = (): void => {
    if (this._active !== null && !this._isComposing) {
      this.commit();
    }
  };

  private readonly _handleScrubPointerDown = (e: Event): void => {
    const ev = e as PointerEvent;
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    this._scrubbing = true;
    this._scrubPointerId = ev.pointerId;
    this._scrubStartX = ev.clientX;
    this._scrubBaseText = this._input.value;
    try {
      this._scrubGutter?.setPointerCapture?.(ev.pointerId);
    } catch {
      // Pointer capture is best-effort in synthetic or restricted environments.
    }
  };

  private readonly _handleScrubPointerMove = (e: Event): void => {
    if (!this._scrubbing) return;
    const ev = e as PointerEvent;
    if (
      this._scrubPointerId !== null &&
      typeof ev.pointerId === 'number' &&
      ev.pointerId !== this._scrubPointerId
    ) {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    const req = this._active;
    if (req === null || req.numericStep === undefined) return;
    const steps = Math.trunc(
      (ev.clientX - this._scrubStartX) / SCRUB_GUTTER_STEP_PX,
    );
    const next = stepNumericText(
      this._scrubBaseText,
      req.numericStep,
      steps,
      { shift: ev.shiftKey === true, alt: ev.altKey === true },
    );
    if (next !== null) {
      this._input.value = next;
      this._validate(next);
    }
  };

  private readonly _handleScrubPointerEnd = (e: Event): void => {
    if (!this._scrubbing) return;
    const ev = e as PointerEvent;
    if (
      this._scrubPointerId !== null &&
      typeof ev.pointerId === 'number' &&
      ev.pointerId !== this._scrubPointerId
    ) {
      return;
    }
    this._endScrub();
  };

  constructor(options: FloatingInlineEditorOptions) {
    const doc = options.host.ownerDocument ?? globalThis.document;
    this._document = doc;
    this._host = options.host;
    this._focusStack = options.focusStack;
    this._quotesInsetPx = options.quotesInsetPx ?? DEFAULT_QUOTES_INSET_PX;
    this._activeQuotesInsetPx = this._quotesInsetPx;
    this._onRestoreFocus = options.onRestoreFocus;

    this._wrapper = doc.createElement('div');
    this._wrapper.className = 'tt-inline-editor-wrap';
    this._wrapper.style.position = 'absolute';
    this._wrapper.style.display = 'none';
    this._wrapper.style.zIndex = '20';
    this._wrapper.style.boxSizing = 'border-box';
    this._wrapper.style.margin = '0';
    this._wrapper.style.padding = '0';
    this._wrapper.style.boxShadow = 'none';
    this._wrapper.style.pointerEvents = 'auto';

    this._input = doc.createElement('textarea');
    this._input.className = 'tt-inline-editor-input';
    this._input.style.display = 'block';
    this._input.style.boxSizing = 'border-box';
    this._input.style.width = '100%';
    this._input.style.height = '100%';
    this._input.style.margin = '0';
    this._input.style.padding = '1px 4px';
    this._input.style.resize = 'none';
    this._input.style.overflow = 'hidden';
    this._input.style.outline = 'none';
    this._input.style.boxShadow = 'none';
    this._input.style.borderRadius = 'var(--tt-radius, 2px)';
    this._input.style.border = '1px solid var(--tt-selection)';
    this._input.spellcheck = false;

    this._error = doc.createElement('div');
    this._error.className = 'tt-inline-editor-error';
    this._error.setAttribute('role', 'alert');
    this._error.style.position = 'absolute';
    this._error.style.left = '0';
    this._error.style.top = '100%';
    this._error.style.minWidth = '100%';
    this._error.style.height = '18px';
    this._error.style.lineHeight = '18px';
    this._error.style.padding = '0 6px';
    this._error.style.fontSize = '11px';
    this._error.style.whiteSpace = 'nowrap';
    this._error.style.boxSizing = 'border-box';
    this._error.style.boxShadow = 'none';
    this._error.style.borderRadius =
      '0 0 var(--tt-radius, 2px) var(--tt-radius, 2px)';
    this._error.style.display = 'none';

    this._wrapper.appendChild(this._input);
    this._wrapper.appendChild(this._error);
    this._host.appendChild(this._wrapper);

    this._input.addEventListener('input', this._handleInput);
    this._input.addEventListener('keydown', this._handleKeyDown);
    this._input.addEventListener('compositionstart', this._handleCompositionStart);
    this._input.addEventListener('compositionend', this._handleCompositionEnd);
    this._input.addEventListener('blur', this._handleBlur);
  }

  get isOpen(): boolean {
    return this._active !== null;
  }

  get activeNodeId(): NodeId | null {
    return this._active?.nodeId ?? null;
  }

  get value(): string {
    return this._input.value;
  }

  get validationError(): string | null {
    return this._validationError;
  }

  get isComposing(): boolean {
    return this._isComposing;
  }

  get element(): HTMLTextAreaElement {
    return this._input;
  }

  get errorElement(): HTMLElement {
    return this._error;
  }

  get completionElement(): HTMLElement | null {
    return this._completionPopup?.element ?? null;
  }

  get isCompletionOpen(): boolean {
    return this._completionPopup !== null && this._completionPopup.isVisible;
  }

  get completionItems(): readonly InlineCompletionItem[] {
    if (!this.isCompletionOpen || this._completionPopup === null) return [];
    return this._completionPopup.items;
  }

  get activeCompletionIndex(): number {
    if (!this.isCompletionOpen || this._completionPopup === null) return -1;
    return this._completionPopup.activeIndex;
  }

  get scrubElement(): HTMLElement | null {
    return this._scrubGutter;
  }

  open(request: InlineEditRequest, context?: InlineEditOpenContext): void {
    if (this._disposed) return;
    if (this._active !== null) {
      this.cancel();
    }

    this._active = request;
    this._palette = context?.palette ?? null;
    this._decor = context?.decor;
    this._activeQuotesInsetPx =
      context?.quotesInsetPx ?? this._quotesInsetPx;
    this._isComposing = false;
    this._validationError = null;
    this._currentHeight = null;
    this._completionsDismissedForValue = null;
    this._errorIsAbove = false;

    const initialText = request.multiline
      ? request.initialText
      : request.initialText.replace(SINGLE_LINE_NEWLINE_RE, '');
    this._input.value = initialText;
    this._input.style.padding = '1px 4px';

    this._wrapper.style.display = 'block';
    this._applyLayout(
      request.rect,
      context?.camera,
      this._decor,
      this._activeQuotesInsetPx,
    );
    this._validate(initialText);

    if (request.numericStep !== undefined) {
      this._attachScrubGutter();
    }

    this._refreshCompletions();

    this._popFocus = this._focusStack.push({
      id: 'inline-editor:' + request.nodeId,
      layer: FocusLayer.InlineEdit,
      onKey: (ev) => {
        if (ev.key === 'Escape') {
          if (this.isCompletionOpen) {
            this._dismissCompletions(true);
            return true;
          }
          this.cancel();
          return true;
        }
        return false;
      },
      onCancel: () => {
        this._closeFromStackEscape();
      },
    });

    this._input.focus?.();
    if (context?.selectAll !== false) {
      this._input.select?.();
    }
  }

  reposition(
    rect: Rect,
    camera?: FrameCamera,
    decor?: FrameDecorKind,
    quotesInsetPx?: number,
  ): void {
    if (this._active === null) return;
    if (decor !== undefined) {
      this._decor = decor;
    }
    if (quotesInsetPx !== undefined) {
      this._activeQuotesInsetPx = quotesInsetPx;
    }
    this._applyLayout(rect, camera, this._decor, this._activeQuotesInsetPx);
  }

  setValue(nextText: string): void {
    const req = this._active;
    if (req === null) {
      this._input.value = nextText;
      return;
    }
    const text = req.multiline
      ? nextText
      : nextText.replace(SINGLE_LINE_NEWLINE_RE, '');
    this._input.value = text;
    this._validate(text);
    if (req.multiline) {
      this._syncAutoHeight();
    }
    this._refreshCompletions();
  }

  commit(): boolean {
    const req = this._active;
    if (req === null) {
      return false;
    }
    const nextText = this._input.value;
    const error = this._validate(nextText);
    if (error !== null) {
      return false;
    }

    this._active = null;
    const pop = this._popFocus;
    this._popFocus = null;
    pop?.();

    this._hideSession();
    this._restoreFocus();
    req.onCommit(nextText);
    return true;
  }

  cancel(): void {
    const req = this._active;
    if (req === null) {
      return;
    }

    this._active = null;
    const pop = this._popFocus;
    this._popFocus = null;
    pop?.();

    this._hideSession();
    this._restoreFocus();
    req.onCancel?.();
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    if (this._active !== null) {
      this.cancel();
    }
    if (this._popFocus !== null) {
      const pop = this._popFocus;
      this._popFocus = null;
      pop();
    }

    this._disposeCompletionPopup();
    this._detachScrubGutter();

    this._input.removeEventListener('input', this._handleInput);
    this._input.removeEventListener('keydown', this._handleKeyDown);
    this._input.removeEventListener('compositionstart', this._handleCompositionStart);
    this._input.removeEventListener('compositionend', this._handleCompositionEnd);
    this._input.removeEventListener('blur', this._handleBlur);

    detachNode(this._error);
    detachNode(this._wrapper);
  }

  private _applyLayout(
    rect: Rect,
    camera: FrameCamera | undefined,
    decor: FrameDecorKind | undefined,
    quotesInsetPx: number | undefined,
  ): void {
    const req = this._active;
    if (req === null) return;

    let zoom = 1;
    let sx = rect.x;
    let sy = rect.y;
    let sw = rect.width;
    let sh = rect.height;

    if (camera !== undefined) {
      zoom = camera.zoom > 0 && Number.isFinite(camera.zoom) ? camera.zoom : 1;
      sx = (rect.x - camera.x) * zoom;
      sy = (rect.y - camera.y) * zoom;
      sw = rect.width * zoom;
      sh = rect.height * zoom;
    }

    let left = sx;
    let width = sw;
    if (decor === 'quotes') {
      const inset =
        (quotesInsetPx ?? this._activeQuotesInsetPx ?? this._quotesInsetPx) *
        zoom;
      const maxInset = Math.max(0, (sw - 16) / 2);
      const effectiveInset = Math.min(inset, maxInset);
      width = Math.max(16, sw - effectiveInset * 2);
      left = sx + effectiveInset;
    }

    this._wrapperLeft = left;
    this._wrapperTop = sy;
    this._wrapperWidth = width;
    this._wrapperHeight = sh;

    this._wrapper.style.left = `${left}px`;
    this._wrapper.style.top = `${sy}px`;
    this._wrapper.style.width = `${width}px`;
    this._wrapper.style.height = `${sh}px`;

    const palette = this._palette;
    let fontFamily: string;
    let fontSize: string;
    let lineHeight: string;
    let lineHeightPx: number;
    let color: string;
    let backgroundColor: string;

    if (palette !== null) {
      fontFamily = req.mono ? palette.fontMono : palette.fontSans;
      fontSize = `${Math.round(palette.fontSizePx * zoom)}px`;
      lineHeightPx = Math.round(palette.lineHeightPx * zoom);
      lineHeight = `${lineHeightPx}px`;
      const resolved = palette.resolveHue(req.hue);
      color = resolved.fg;
      backgroundColor = resolved.bg || palette.bgElevated;
    } else {
      fontFamily = req.mono ? 'var(--tt-font-mono)' : 'var(--tt-font-sans)';
      fontSize = 'var(--tt-font-size)';
      lineHeightPx = Math.round(20 * zoom);
      lineHeight = 'var(--tt-line-height)';
      color = 'var(--tt-fg)';
      backgroundColor = 'var(--tt-bg-elevated)';
    }

    this._lineHeightPx = lineHeightPx;
    this._wrapper.style.backgroundColor =
      palette !== null ? palette.bgSunken : 'var(--tt-bg-sunken)';
    this._wrapper.style.borderRadius = 'var(--tt-radius, 2px)';
    this._input.style.fontFamily = fontFamily;
    this._input.style.fontSize = fontSize;
    this._input.style.lineHeight = lineHeight;
    this._input.style.color = color;
    this._input.style.backgroundColor = backgroundColor;
    this._input.style.textAlign = req.align ?? 'left';

    if (req.multiline) {
      this._input.style.whiteSpace = 'pre-wrap';
      this._input.style.overflowX = 'hidden';
      this._input.style.overflowY = 'auto';
    } else {
      this._input.style.whiteSpace = 'nowrap';
      this._input.style.overflowX = 'auto';
      this._input.style.overflowY = 'hidden';
    }

    this._baseHeight = sh;
    if (req.multiline) {
      if (this._currentHeight === null) {
        this._currentHeight = sh;
        this._wrapper.style.height = `${sh}px`;
      }
      this._syncAutoHeight();
    } else {
      this._currentHeight = sh;
      this._wrapper.style.height = `${sh}px`;
    }
    this._repositionOverlays();
  }

  private _syncAutoHeight(): void {
    const req = this._active;
    if (req === null || !req.multiline) return;

    const lineCount = this._input.value.split(/\r\n|\r|\n/).length;
    const measured = this._input.scrollHeight || lineCount * this._lineHeightPx;
    const nextHeight = Math.max(this._baseHeight, measured);
    this._wrapper.style.height = `${nextHeight}px`;

    if (this._currentHeight !== nextHeight) {
      this._currentHeight = nextHeight;
      req.onHeightChange?.(nextHeight);
    }
    this._repositionOverlays();
  }

  private _validate(nextText: string): string | null {
    const req = this._active;
    const error =
      req !== null && req.validate !== undefined
        ? req.validate(nextText)
        : null;
    this._validationError = error;

    if (error !== null) {
      const palette = this._palette;
      const redStroke =
        palette !== null ? palette.resolveHue('red').stroke : '';
      const borderRed =
        redStroke || 'var(--tt-error-stroke, oklch(0.66 0.22 25))';
      const solidRed =
        palette !== null
          ? palette.mode === 'dark'
            ? 'oklch(0.46 0.18 25)'
            : 'oklch(0.50 0.20 25)'
          : 'var(--tt-error-bg, oklch(0.46 0.18 25))';
      this._error.style.display = 'block';
      this._error.textContent = error;
      this._error.style.backgroundColor = solidRed;
      this._error.style.color = '#ffffff';
      this._error.style.border = `1px solid ${borderRed}`;
      this._input.style.border = `1px solid ${borderRed}`;
    } else {
      this._error.style.display = 'none';
      this._error.textContent = '';
      const palette = this._palette;
      this._input.style.border =
        palette !== null
          ? `1px solid ${palette.selection}`
          : '1px solid var(--tt-selection)';
    }

    this._repositionOverlays();
    return error;
  }

  private _repositionOverlays(): void {
    this._positionErrorBar();
    this._positionCompletionPopup();
  }

  private _positionErrorBar(): void {
    const req = this._active;
    if (req === null) return;
    const portalRoot = req.portalRoot;

    if (portalRoot !== undefined) {
      appendChildNode(portalRoot, this._error);
      const anchor = this._getAnchorViewportRect();
      const viewport = this._getViewportSize(portalRoot);
      const maxLeft = Math.max(0, viewport.width - anchor.width);
      const clampedLeft = Math.max(0, Math.min(anchor.left, maxLeft));
      const belowTop = anchor.top + anchor.height;
      const shouldFlip =
        belowTop + ERROR_HEIGHT_PX > viewport.height &&
        anchor.top - ERROR_HEIGHT_PX >= 0;
      const top = shouldFlip
        ? anchor.top - ERROR_HEIGHT_PX
        : belowTop;

      this._errorIsAbove = shouldFlip;
      this._error.style.position = 'fixed';
      this._error.style.zIndex = '100';
      this._error.style.left = `${Math.round(clampedLeft)}px`;
      this._error.style.top = `${Math.round(top)}px`;
      this._error.style.minWidth = `${Math.round(anchor.width)}px`;
      this._error.style.borderRadius = shouldFlip
        ? 'var(--tt-radius, 2px) var(--tt-radius, 2px) 0 0'
        : '0 0 var(--tt-radius, 2px) var(--tt-radius, 2px)';
    } else {
      appendChildNode(this._wrapper, this._error);
      this._errorIsAbove = false;
      this._error.style.position = 'absolute';
      this._error.style.zIndex = '30';
      this._error.style.left = '0';
      this._error.style.top = '100%';
      this._error.style.minWidth = '100%';
      this._error.style.borderRadius =
        '0 0 var(--tt-radius, 2px) var(--tt-radius, 2px)';
    }
  }

  private _positionCompletionPopup(): void {
    const req = this._active;
    const popup = this._completionPopup;
    if (req === null || popup === null) return;

    const anchor = this._getAnchorViewportRect();
    const portalRoot = req.portalRoot;
    const isPortal = portalRoot !== undefined;
    const viewport = this._getViewportSize(portalRoot ?? this._wrapper);
    const hasErrorBelow =
      this._validationError !== null && !this._errorIsAbove;
    const hasErrorAbove =
      this._validationError !== null && this._errorIsAbove;
    popup.position(anchor, viewport, isPortal, hasErrorBelow, hasErrorAbove);
  }

  private _getAnchorViewportRect(): CompletionPopupAnchor {
    const hostRect = this._host.getBoundingClientRect();
    return {
      left: hostRect.left + this._wrapperLeft,
      top: hostRect.top + this._wrapperTop,
      width: this._wrapperWidth,
      height: this._currentHeight ?? this._wrapperHeight,
    };
  }

  private _getViewportSize(portalRoot: HTMLElement): CompletionPopupViewport {
    if (
      typeof window !== 'undefined' &&
      window.innerWidth > 0 &&
      window.innerHeight > 0
    ) {
      return { width: window.innerWidth, height: window.innerHeight };
    }
    const rect = portalRoot.getBoundingClientRect();
    const width = rect.left + rect.width;
    const height = rect.top + rect.height;
    if (width > 0 && height > 0) {
      return { width, height };
    }
    return { width: 1024, height: 768 };
  }

  private _ensureCompletionPopup(): InlineCompletionPopup {
    if (this._completionPopup !== null) return this._completionPopup;
    this._completionPopup = new InlineCompletionPopup({
      onSelect: (item) => {
        this._dismissCompletions();
        this._acceptCompletion(item);
      },
      document: this._document,
    });
    return this._completionPopup;
  }

  private _refreshCompletions(): void {
    const req = this._active;
    if (req === null) return;
    if (req.completions === undefined) {
      if (this._completionPopup !== null) {
        this._disposeCompletionPopup();
      }
      return;
    }

    if (
      this._completionsDismissedForValue !== null &&
      this._input.value === this._completionsDismissedForValue
    ) {
      this._completionPopup?.hide();
      return;
    }
    this._completionsDismissedForValue = null;

    const filtered = filterCompletionItems(
      req.completions(this._input.value),
      this._input.value,
    );
    const popup = this._ensureCompletionPopup();
    popup.mount(req.portalRoot ?? this._wrapper);
    popup.update(filtered, this._palette);
    this._positionCompletionPopup();
    if (filtered.length === 0) {
      popup.hide();
    }
  }

  private _acceptCompletion(item: InlineCompletionItem): void {
    const req = this._active;
    if (req === null) return;
    if (req.onAcceptCompletion !== undefined) {
      req.onAcceptCompletion(item);
      return;
    }
    this._input.value = item.insertText;
    this._validate(item.insertText);
    if (req.multiline) {
      this._syncAutoHeight();
    }
  }

  private _dismissCompletions(rememberValue = false): void {
    this._completionPopup?.hide();
    this._completionsDismissedForValue = rememberValue
      ? this._input.value
      : null;
  }

  private _disposeCompletionPopup(): void {
    if (this._completionPopup !== null) {
      this._completionPopup.dispose();
      this._completionPopup = null;
    }
  }

  private _attachScrubGutter(): void {
    if (this._scrubGutter !== null) return;
    const gutter = this._document.createElement('div');
    gutter.className = 'tt-inline-editor-scrub';
    gutter.style.position = 'absolute';
    gutter.style.left = '0';
    gutter.style.top = '0';
    gutter.style.width = '10px';
    gutter.style.height = '100%';
    gutter.style.cursor = 'ew-resize';
    gutter.style.zIndex = '2';
    gutter.style.boxShadow = 'none';
    gutter.style.touchAction = 'none';
    gutter.addEventListener('pointerdown', this._handleScrubPointerDown);
    gutter.addEventListener('pointermove', this._handleScrubPointerMove);
    gutter.addEventListener('pointerup', this._handleScrubPointerEnd);
    gutter.addEventListener('pointercancel', this._handleScrubPointerEnd);
    gutter.addEventListener('lostpointercapture', this._handleScrubPointerEnd);
    this._wrapper.appendChild(gutter);
    this._scrubGutter = gutter;
    this._input.style.padding = '1px 4px 1px 12px';
    this._scrubbing = false;
    this._scrubPointerId = null;
  }

  private _endScrub(): void {
    const pointerId = this._scrubPointerId;
    this._scrubbing = false;
    this._scrubPointerId = null;
    this._scrubBaseText = '';
    if (pointerId !== null) {
      try {
        this._scrubGutter?.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore release failures after synthetic pointer sequences.
      }
    }
  }

  private _detachScrubGutter(): void {
    const gutter = this._scrubGutter;
    if (gutter === null) return;
    this._endScrub();
    gutter.removeEventListener('pointerdown', this._handleScrubPointerDown);
    gutter.removeEventListener('pointermove', this._handleScrubPointerMove);
    gutter.removeEventListener('pointerup', this._handleScrubPointerEnd);
    gutter.removeEventListener('pointercancel', this._handleScrubPointerEnd);
    gutter.removeEventListener(
      'lostpointercapture',
      this._handleScrubPointerEnd,
    );
    detachNode(gutter);
    this._scrubGutter = null;
    this._input.style.padding = '1px 4px';
  }

  private _closeFromStackEscape(): void {
    const req = this._active;
    if (req === null) {
      return;
    }

    this._active = null;
    this._popFocus = null;

    this._hideSession();
    this._restoreFocus();
    req.onCancel?.();
  }

  private _hideSession(): void {
    this._disposeCompletionPopup();
    this._completionsDismissedForValue = null;
    this._detachScrubGutter();

    this._wrapper.style.display = 'none';
    this._error.style.display = 'none';
    this._error.textContent = '';
    this._validationError = null;

    if (this._error.parentNode !== this._wrapper) {
      appendChildNode(this._wrapper, this._error);
    }
    this._error.style.position = 'absolute';
    this._error.style.zIndex = '30';
    this._error.style.left = '0';
    this._error.style.top = '100%';
    this._error.style.minWidth = '100%';
    this._error.style.borderRadius =
      '0 0 var(--tt-radius, 2px) var(--tt-radius, 2px)';
    this._errorIsAbove = false;

    const palette = this._palette;
    this._input.style.border =
      palette !== null
        ? `1px solid ${palette.selection}`
        : '1px solid var(--tt-selection)';
    this._input.style.padding = '1px 4px';
    this._palette = null;
    this._decor = undefined;
    this._currentHeight = null;
    this._input.blur?.();
    this._isComposing = false;
  }

  private _restoreFocus(): void {
    if (this._onRestoreFocus !== undefined) {
      this._onRestoreFocus();
    } else {
      this._host.focus?.();
    }
  }
}
