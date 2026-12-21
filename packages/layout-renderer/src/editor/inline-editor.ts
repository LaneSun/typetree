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
  ViewportSafeInsets,
} from '../contracts.js';
import { Z_LAYERS } from '../contracts.js';
import {
  DECOR_QUOTES_X,
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  isWideCodePoint,
  isZeroWidthCodePoint,
} from '../layout/measure.js';
import {
  snapCameraToDevicePixels,
  snapFillPx,
} from '../render/pixel-snap.js';
import { resolveCommentPalette } from '../theme/palette.js';

export interface FloatingInlineEditorOptions {
  readonly host: HTMLElement;
  readonly focusStack: FocusStack;
  readonly quotesInsetPx?: number;
  readonly onRestoreFocus?: () => void;
  readonly onInvalidBlur?: (error: string) => void;
}

export interface InlineEditOpenContext {
  readonly camera?: FrameCamera;
  readonly palette?: ThemePaletteSnapshot;
  readonly decor?: FrameDecorKind;
  readonly quotesInsetPx?: number;
  readonly textRect?: Rect;
  readonly dpr?: number;
  readonly selectAll?: boolean;
  readonly forceMultiline?: boolean;
  readonly safeInsets?: Partial<ViewportSafeInsets>;
}

export type InlineEditCloseReason = 'keyboard' | 'blur' | 'programmatic';

export type InlineEditorOpenOptions = InlineEditOpenContext;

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

interface ScreenTextRect {
  readonly tx0: number;
  readonly ty0: number;
  readonly tx1: number;
  readonly ty1: number;
  readonly tw: number;
  readonly th: number;
  readonly zoom: number;
  readonly safeDpr: number;
}

export interface InlineCompletionPopupOptions {
  readonly onSelect: (item: InlineCompletionItem) => void;
  readonly document?: Document;
  readonly doc?: Document;
}

const DEFAULT_QUOTES_INSET_PX = DECOR_QUOTES_X;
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
  private readonly _rowListeners: Array<{
    readonly row: HTMLDivElement;
    readonly onPointerDown: (e: Event) => void;
    readonly onMouseDown: (e: Event) => void;
  }> = [];
  private _items: readonly InlineCompletionItem[] = [];
  private _palette: ThemePaletteSnapshot | null = null;
  private _activeIndex = -1;
  private _visible = false;
  private _disposed = false;

  private readonly _handleContainerPointerDown = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  private readonly _handleContainerStopPropagation = (e: Event): void => {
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
    this._element.setAttribute('data-tt-inline-editor', 'true');
    this._element.style.position = 'absolute';
    this._element.style.left = '0';
    this._element.style.top = '100%';
    this._element.style.minWidth = '100%';
    this._element.style.boxShadow = 'none';
    this._element.style.borderRadius = 'var(--tt-radius, 0px)';
    this._element.style.maxHeight = `${POPUP_MAX_HEIGHT_PX}px`;
    this._element.style.overflowY = 'auto';
    this._element.style.boxSizing = 'border-box';
    this._element.style.zIndex = String(Z_LAYERS.completionPopup);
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
    this._element.addEventListener('mousedown', this._handleContainerPointerDown);
    this._element.addEventListener(
      'pointerup',
      this._handleContainerStopPropagation,
    );
    this._element.addEventListener(
      'click',
      this._handleContainerStopPropagation,
    );
    this._element.addEventListener(
      'dblclick',
      this._handleContainerStopPropagation,
    );
    this._element.addEventListener(
      'contextmenu',
      this._handleContainerStopPropagation,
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
      const actualWidth = Math.max(anchor.width, this._element.offsetWidth || 0);
      const maxLeft = Math.max(0, viewport.width - actualWidth);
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
      this._element.style.zIndex = String(Z_LAYERS.completionPopup);
      this._element.style.left = `${Math.round(clampedLeft)}px`;
      this._element.style.top = `${Math.round(top)}px`;
      this._element.style.minWidth = `${Math.round(anchor.width)}px`;
    } else {
      this._element.style.position = 'absolute';
      this._element.style.zIndex = String(Z_LAYERS.completionPopup);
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
    this._rows[this._activeIndex]?.scrollIntoView?.({ block: 'nearest' });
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
    this._element.removeEventListener(
      'mousedown',
      this._handleContainerPointerDown,
    );
    this._element.removeEventListener(
      'pointerup',
      this._handleContainerStopPropagation,
    );
    this._element.removeEventListener(
      'click',
      this._handleContainerStopPropagation,
    );
    this._element.removeEventListener(
      'dblclick',
      this._handleContainerStopPropagation,
    );
    this._element.removeEventListener(
      'contextmenu',
      this._handleContainerStopPropagation,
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
    for (const listener of this._rowListeners) {
      listener.row.removeEventListener('pointerdown', listener.onPointerDown);
      listener.row.removeEventListener('mousedown', listener.onMouseDown);
    }
    this._rowListeners.length = 0;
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

      if (item.kind !== undefined) {
        const kindLabel =
          item.kind === 'key' ? 'key' : item.kind === 'value' ? 'val' : 'snip';
        const kindBadge = this._document.createElement('span');
        kindBadge.className = 'tt-inline-completion-kind';
        kindBadge.textContent = kindLabel;
        kindBadge.style.color = fgMuted;
        kindBadge.style.border = `1px solid ${borderStrong}`;
        kindBadge.style.borderRadius = 'var(--tt-radius, 0px)';
        kindBadge.style.padding = '0 4px';
        kindBadge.style.fontSize = '10px';
        kindBadge.style.lineHeight = '14px';
        kindBadge.style.flex = '0 0 auto';
        kindBadge.style.textTransform = 'lowercase';
        row.appendChild(kindBadge);
      }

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
        badge.style.borderRadius = 'var(--tt-radius, 0px)';
        badge.style.padding = '0 4px';
        badge.style.fontSize = '10px';
        badge.style.lineHeight = '14px';
        badge.style.flex = '0 0 auto';
        row.appendChild(badge);
      }

      const onPointerDown = (e: Event): void => {
        e.preventDefault();
        e.stopPropagation();
        const pointer = e as PointerEvent;
        if (pointer.button !== 0) return;
        this._onSelect(item);
      };
      const onMouseDown = (e: Event): void => {
        e.preventDefault();
        e.stopPropagation();
      };
      row.addEventListener('pointerdown', onPointerDown);
      row.addEventListener('mousedown', onMouseDown);
      this._rowListeners.push({ row, onPointerDown, onMouseDown });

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
  private readonly _onInvalidBlur: ((error: string) => void) | undefined;
  private readonly _document: Document;
  private readonly _wrapper: HTMLDivElement;
  private readonly _input: HTMLTextAreaElement;
  private readonly _error: HTMLDivElement;
  private readonly _prefix: HTMLSpanElement;

  private _active: InlineEditRequest | null = null;
  private _styleVariant: 'default' | 'comment' = 'default';
  private _prefixText = '';
  private _popFocus: Disposer | null = null;
  private _palette: ThemePaletteSnapshot | null = null;
  private _decor: FrameDecorKind | undefined;
  private _activeQuotesInsetPx: number = DEFAULT_QUOTES_INSET_PX;
  private _isComposing = false;
  private _isMultiline = false;
  private _validationError: string | null = null;
  private _currentHeight: number | null = null;
  private _lineHeightPx = DEFAULT_LINE_HEIGHT;
  private _fontSizePx = DEFAULT_FONT_SIZE;
  private _fontFamily = 'var(--tt-font-mono)';
  private _lastRect: Rect | null = null;
  private _lastTextRect: Rect | undefined = undefined;
  private _lastCamera: FrameCamera | undefined = undefined;
  private _openedAtMs = 0;
  private _lastDpr = 1;
  private _anchorOffscreen = false;
  private _rawTop = 0;
  private _safeInsets: Partial<ViewportSafeInsets> = {};
  private _anchorBehindSticky = false;
  private _lastZoom = 1;
  private _measureCtx: CanvasRenderingContext2D | null | undefined = undefined;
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

  private readonly _handleWrapperPointerDown = (e: Event): void => {
    e.stopPropagation();
    if (e.target !== this._input) {
      e.preventDefault();
      this._focusInput();
    }
  };

  private readonly _handleStopPropagation = (e: Event): void => {
    e.stopPropagation();
  };

  private readonly _handleWrapperWheel = (e: Event): void => {
    if (this._active !== null && this._isMultiline) {
      e.stopPropagation();
    }
  };

  private readonly _handleWrapperKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (this._active === null || this._isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.isCompletionOpen) {
      this._dismissCompletions(true);
      return;
    }
    this.cancel('keyboard');
  };

  private readonly _handleErrorPointerDown = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  private readonly _handleBeforeInput = (e: Event): void => {
    const req = this._active;
    if (req === null) return;
    const inputEv = e as InputEvent;
    const inputType = typeof inputEv.inputType === 'string' ? inputEv.inputType : '';
    const data = typeof inputEv.data === 'string' ? inputEv.data : '';
    const isLineBreak =
      inputType === 'insertLineBreak' ||
      inputType === 'insertParagraph' ||
      data === '\n' ||
      data === '\r';
    if (!isLineBreak) return;
    const elapsed =
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
      this._openedAtMs;
    if (!this._isMultiline || elapsed < 60) {
      e.preventDefault();
    }
  };

  private readonly _handleKeyPress = (e: KeyboardEvent): void => {
    if (this._active === null) return;
    if (e.key !== 'Enter') return;
    const elapsed =
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
      this._openedAtMs;
    if (!this._isMultiline || elapsed < 60) {
      e.preventDefault();
    }
  };

  private readonly _handleInput = (): void => {
    const req = this._active;
    if (req === null) return;
    if (!this._isMultiline) {
      const sanitized = this._input.value.replace(SINGLE_LINE_NEWLINE_RE, '');
      if (sanitized !== this._input.value) {
        this._input.value = sanitized;
      }
    }
    this._validate(this._input.value);
    if (this._isMultiline) {
      this._syncAutoHeight();
    } else {
      this._syncSingleLineGeometry();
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
      this.cancel('keyboard');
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
        if (this._isMultiline) {
          this._syncAutoHeight();
        } else {
          this._syncSingleLineGeometry();
        }
      }
      return;
    }

    if (e.key === 'Tab' && !this.isCompletionOpen) {
      if (req.onTabCommit !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        const direction: 1 | -1 = e.shiftKey ? -1 : 1;
        const nextText = this._input.value;
        if (this.commit('keyboard')) {
          req.onTabCommit(direction, nextText);
        }
      }
      return;
    }

    if (e.key === 'Enter') {
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (!this._isMultiline && req.styleVariant === 'comment') {
          e.preventDefault();
          e.stopPropagation();
          this._promoteCommentToMultiline();
          return;
        }
        if (req.multiline !== false && this._isMultiline) {
          return;
        }
        // Strict multiline:false guard: never promote a single-line editor
        // into inserting a newline; fall through to commit instead.
      }
      e.preventDefault();
      e.stopPropagation();
      this.commit('keyboard');
    }
  };

  private readonly _handleCompositionStart = (): void => {
    this._isComposing = true;
  };

  private readonly _handleCompositionEnd = (): void => {
    this._isComposing = false;
    const req = this._active;
    if (req === null) return;
    if (!this._isMultiline) {
      const sanitized = this._input.value.replace(SINGLE_LINE_NEWLINE_RE, '');
      if (sanitized !== this._input.value) {
        this._input.value = sanitized;
      }
    }
    this._validate(this._input.value);
    if (this._isMultiline) {
      this._syncAutoHeight();
    } else {
      this._syncSingleLineGeometry();
    }
    this._refreshCompletions();
  };

  private readonly _handleBlur = (): void => {
    if (this._active !== null && !this._isComposing) {
      this.commit('blur');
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
      if (this._isMultiline) {
        this._syncAutoHeight();
      } else {
        this._syncSingleLineGeometry();
      }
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
    this._onInvalidBlur = options.onInvalidBlur;

    this._wrapper = doc.createElement('div');
    this._wrapper.className = 'tt-inline-editor-wrap';
    this._wrapper.setAttribute('data-tt-inline-editor', 'true');
    this._wrapper.style.position = 'absolute';
    this._wrapper.style.display = 'none';
    this._wrapper.style.zIndex = String(Z_LAYERS.inlineEditor);
    this._wrapper.style.boxSizing = 'border-box';
    this._wrapper.style.margin = '0';
    this._wrapper.style.padding = '0';
    this._wrapper.style.border = '1px solid var(--tt-accent, var(--tt-selection))';
    this._wrapper.style.borderRadius = 'var(--tt-radius, 0px)';
    this._wrapper.style.backgroundColor = 'var(--tt-bg-sunken)';
    this._wrapper.style.boxShadow = 'none';
    this._wrapper.style.pointerEvents = 'auto';

    this._input = doc.createElement('textarea');
    this._input.className = 'tt-inline-editor-input';
    this._input.style.display = 'block';
    this._input.style.boxSizing = 'border-box';
    this._input.style.width = '100%';
    this._input.style.height = '100%';
    this._input.style.margin = '0';
    this._input.style.padding = '0';
    this._input.style.border = '0';
    this._input.style.backgroundColor = 'transparent';
    this._input.style.resize = 'none';
    this._input.style.overflow = 'hidden';
    this._input.style.outline = 'none';
    this._input.style.boxShadow = 'none';
    this._input.style.borderRadius = '0px';
    this._input.style.fontWeight = '400';
    this._input.style.letterSpacing = '0';
    this._input.style.textIndent = '0';
    this._input.spellcheck = false;

    this._error = doc.createElement('div');
    this._error.className = 'tt-inline-editor-error';
    this._error.setAttribute('role', 'alert');
    this._error.setAttribute('data-tt-inline-editor', 'true');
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
      '0 0 var(--tt-radius, 0px) var(--tt-radius, 0px)';
    this._error.style.display = 'none';

    this._prefix = doc.createElement('span');
    this._prefix.className = 'tt-inline-editor-prefix';
    this._prefix.style.display = 'none';

    this._wrapper.appendChild(this._input);
    this._wrapper.appendChild(this._error);
    this._host.appendChild(this._wrapper);

    this._input.addEventListener('beforeinput', this._handleBeforeInput);
    this._input.addEventListener('keypress', this._handleKeyPress);
    this._input.addEventListener('input', this._handleInput);
    this._input.addEventListener('keydown', this._handleKeyDown);
    this._input.addEventListener('compositionstart', this._handleCompositionStart);
    this._input.addEventListener('compositionend', this._handleCompositionEnd);
    this._input.addEventListener('blur', this._handleBlur);

    this._wrapper.addEventListener('pointerdown', this._handleWrapperPointerDown);
    this._wrapper.addEventListener('mousedown', this._handleWrapperPointerDown);
    this._wrapper.addEventListener('pointermove', this._handleStopPropagation);
    this._wrapper.addEventListener('pointerup', this._handleStopPropagation);
    this._wrapper.addEventListener('pointercancel', this._handleStopPropagation);
    this._wrapper.addEventListener('mouseup', this._handleStopPropagation);
    this._wrapper.addEventListener('click', this._handleStopPropagation);
    this._wrapper.addEventListener('dblclick', this._handleStopPropagation);
    this._wrapper.addEventListener('contextmenu', this._handleStopPropagation);
    this._wrapper.addEventListener('wheel', this._handleWrapperWheel);
    this._wrapper.addEventListener('keydown', this._handleWrapperKeyDown);

    this._error.addEventListener('pointerdown', this._handleErrorPointerDown);
    this._error.addEventListener('mousedown', this._handleErrorPointerDown);
    this._error.addEventListener('pointerup', this._handleStopPropagation);
    this._error.addEventListener('click', this._handleStopPropagation);
    this._error.addEventListener('dblclick', this._handleStopPropagation);
    this._error.addEventListener('contextmenu', this._handleStopPropagation);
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

  setPalette(palette: ThemePaletteSnapshot | null): void {
    this._palette = palette;
    if (this._active !== null && this._lastRect !== null) {
      this._applyLayout(
        this._lastRect,
        this._lastCamera,
        this._decor,
        this._activeQuotesInsetPx,
        this._lastTextRect,
        this._lastDpr,
      );
      this._validate(this._input.value);
      this._refreshCompletions();
    }
  }

  open(request: InlineEditRequest, context?: InlineEditOpenContext): void {
    if (this._disposed) return;
    if (this._active !== null) {
      this.cancel('programmatic');
    }

    this._active = request;
    this._openedAtMs =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this._palette = context?.palette ?? null;
    this._decor = context?.decor;
    this._activeQuotesInsetPx =
      context?.quotesInsetPx ?? this._quotesInsetPx;
    this._isComposing = false;
    this._isMultiline = Boolean(
      request.multiline ||
        request.forceMultiline ||
        context?.forceMultiline ||
        request.initialText.includes('\n'),
    );
    this._lastRect = request.rect;
    this._lastTextRect = context?.textRect ?? request.textRect;
    this._lastCamera = context?.camera;
    this._lastDpr = context?.dpr ?? 1;
    this._styleVariant =
      request.styleVariant === 'comment' ? 'comment' : 'default';
    this._prefixText =
      this._styleVariant === 'comment' ? (request.prefixText ?? '') : '';
    const requestSafeInsets = (
      request as InlineEditRequest & {
        readonly safeInsets?: Partial<ViewportSafeInsets>;
      }
    ).safeInsets;
    this._safeInsets = context?.safeInsets ?? requestSafeInsets ?? {};
    this._anchorOffscreen = false;
    this._anchorBehindSticky = false;
    this._rawTop = 0;
    this._validationError = null;
    this._currentHeight = null;
    this._completionsDismissedForValue = null;
    this._errorIsAbove = false;

    const initialText = this._isMultiline
      ? request.initialText
      : request.initialText.replace(SINGLE_LINE_NEWLINE_RE, '');
    this._input.value = initialText;

    this._wrapper.style.display = 'block';
    if (request.numericStep !== undefined) {
      this._attachScrubGutter();
    }

    this._applyLayout(
      request.rect,
      context?.camera,
      this._decor,
      this._activeQuotesInsetPx,
      this._lastTextRect,
      context?.dpr,
    );
    this._validate(initialText);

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
          this.cancel('keyboard');
          return true;
        }
        return false;
      },
      onCancel: () => {
        this._closeFromStackEscape();
      },
    });

    this._focusInput();
    if (context?.selectAll !== false) {
      this._input.select?.();
    }
  }

  reposition(
    rect: Rect,
    camera?: FrameCamera,
    decor?: FrameDecorKind,
    quotesInsetPx?: number,
    textRect?: Rect,
    dpr?: number,
    safeInsets?: Partial<ViewportSafeInsets>,
  ): void {
    if (this._active === null) return;
    this._lastRect = rect;
    if (camera !== undefined) {
      this._lastCamera = camera;
    }
    if (decor !== undefined) {
      this._decor = decor;
    }
    if (quotesInsetPx !== undefined) {
      this._activeQuotesInsetPx = quotesInsetPx;
    }
    if (textRect !== undefined) {
      this._lastTextRect = textRect;
    }
    if (dpr !== undefined) {
      this._lastDpr = dpr;
    }
    if (safeInsets !== undefined) {
      this._safeInsets = safeInsets;
    }
    this._applyLayout(
      rect,
      this._lastCamera,
      this._decor,
      this._activeQuotesInsetPx,
      this._lastTextRect,
      dpr ?? this._lastDpr,
    );
  }

  setSafeInsets(safeInsets: Partial<ViewportSafeInsets>): void {
    this._safeInsets = safeInsets;
    if (this._active !== null && this._lastRect !== null) {
      this._applyLayout(
        this._lastRect,
        this._lastCamera,
        this._decor,
        this._activeQuotesInsetPx,
        this._lastTextRect,
        this._lastDpr,
      );
    }
  }

  setValue(nextText: string): void {
    const req = this._active;
    if (req === null) {
      this._input.value = nextText;
      return;
    }
    const text = this._isMultiline
      ? nextText
      : nextText.replace(SINGLE_LINE_NEWLINE_RE, '');
    this._input.value = text;
    this._validate(text);
    if (this._isMultiline) {
      this._syncAutoHeight();
    } else {
      this._syncSingleLineGeometry();
    }
    this._refreshCompletions();
  }

  commit(reason: InlineEditCloseReason = 'programmatic'): boolean {
    const req = this._active;
    if (req === null) {
      return false;
    }
    const nextText = this._input.value;
    const error = this._validate(nextText);
    if (error !== null) {
      if (reason === 'blur') {
        this.cancel('blur');
        req.onInvalidBlur?.(error);
        this._onInvalidBlur?.(error);
        return false;
      }
      return false;
    }

    this._active = null;
    const pop = this._popFocus;
    this._popFocus = null;
    pop?.();

    this._hideSession();
    if (reason === 'keyboard') {
      this._restoreFocus();
    }
    req.onCommit(nextText);
    return true;
  }

  cancel(reason: InlineEditCloseReason = 'keyboard'): void {
    const req = this._active;
    if (req === null) {
      return;
    }

    this._active = null;
    const pop = this._popFocus;
    this._popFocus = null;
    pop?.();

    this._hideSession();
    if (reason === 'keyboard') {
      this._restoreFocus();
    }
    req.onCancel?.();
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    if (this._active !== null) {
      this.cancel('programmatic');
    }
    if (this._popFocus !== null) {
      const pop = this._popFocus;
      this._popFocus = null;
      pop();
    }

    this._disposeCompletionPopup();
    this._detachScrubGutter();

    this._input.removeEventListener('beforeinput', this._handleBeforeInput);
    this._input.removeEventListener('keypress', this._handleKeyPress);
    this._input.removeEventListener('input', this._handleInput);
    this._input.removeEventListener('keydown', this._handleKeyDown);
    this._input.removeEventListener('compositionstart', this._handleCompositionStart);
    this._input.removeEventListener('compositionend', this._handleCompositionEnd);
    this._input.removeEventListener('blur', this._handleBlur);

    this._wrapper.removeEventListener('pointerdown', this._handleWrapperPointerDown);
    this._wrapper.removeEventListener('mousedown', this._handleWrapperPointerDown);
    this._wrapper.removeEventListener('pointermove', this._handleStopPropagation);
    this._wrapper.removeEventListener('pointerup', this._handleStopPropagation);
    this._wrapper.removeEventListener('pointercancel', this._handleStopPropagation);
    this._wrapper.removeEventListener('mouseup', this._handleStopPropagation);
    this._wrapper.removeEventListener('click', this._handleStopPropagation);
    this._wrapper.removeEventListener('dblclick', this._handleStopPropagation);
    this._wrapper.removeEventListener('contextmenu', this._handleStopPropagation);
    this._wrapper.removeEventListener('wheel', this._handleWrapperWheel);
    this._wrapper.removeEventListener('keydown', this._handleWrapperKeyDown);

    this._error.removeEventListener('pointerdown', this._handleErrorPointerDown);
    this._error.removeEventListener('mousedown', this._handleErrorPointerDown);
    this._error.removeEventListener('pointerup', this._handleStopPropagation);
    this._error.removeEventListener('click', this._handleStopPropagation);
    this._error.removeEventListener('dblclick', this._handleStopPropagation);
    this._error.removeEventListener('contextmenu', this._handleStopPropagation);

    detachNode(this._error);
    detachNode(this._wrapper);
  }

  private _applyLayout(
    rect: Rect,
    camera: FrameCamera | undefined,
    decor: FrameDecorKind | undefined,
    quotesInsetPx: number | undefined,
    textRect?: Rect,
    dpr?: number,
  ): void {
    const req = this._active;
    if (req === null) return;
    if (textRect !== undefined) {
      this._lastTextRect = textRect;
    }
    if (decor !== undefined) {
      this._decor = decor;
    }
    if (quotesInsetPx !== undefined) {
      this._activeQuotesInsetPx = quotesInsetPx;
    }

    const screen = this._computeScreenTextRect(rect, camera, dpr);
    const zoom = screen.zoom;
    const palette = this._palette;
    const hasScrub = req.numericStep !== undefined;
    const isComment = req.styleVariant === 'comment';
    this._styleVariant = isComment ? 'comment' : 'default';
    this._prefixText = isComment ? (req.prefixText ?? '') : '';
    const cPal = palette !== null ? resolveCommentPalette(palette) : null;

    const fontFamily = isComment
      ? palette !== null
        ? palette.fontMono
        : 'var(--tt-font-mono)'
      : palette !== null
        ? req.mono
          ? palette.fontMono
          : palette.fontSans
        : req.mono
          ? 'var(--tt-font-mono)'
          : 'var(--tt-font-sans)';
    const color = isComment
      ? (cPal?.fg ?? 'var(--tt-comment-fg, oklch(0.62 0.032 165))')
      : palette !== null
        ? palette.resolveHue(req.hue).fg
        : 'var(--tt-fg)';

    const fontSizePx = isComment
      ? Math.max(
          8,
          Math.round(
            Math.max(10, (palette?.fontSizePx ?? DEFAULT_FONT_SIZE) - 1) *
              zoom,
          ),
        )
      : Math.max(
          8,
          Math.round((palette?.fontSizePx ?? DEFAULT_FONT_SIZE) * zoom),
        );
    const baseLineH = isComment
      ? Math.max(
          10,
          Math.round(
            Math.max(15, (palette?.lineHeightPx ?? DEFAULT_LINE_HEIGHT) - 2) *
              zoom,
          ),
        )
      : Math.max(
          10,
          Math.round((palette?.lineHeightPx ?? DEFAULT_LINE_HEIGHT) * zoom),
        );
    const lineHeightPx = this._isMultiline || isComment
      ? baseLineH
      : screen.th > 0
        ? screen.th
        : baseLineH;

    this._lineHeightPx = lineHeightPx;
    this._fontSizePx = fontSizePx;
    this._fontFamily = fontFamily;

    const focusBorderColor =
      this._validationError !== null
        ? (palette !== null ? palette.resolveHue('red').stroke : '') ||
          'var(--tt-error-stroke, oklch(0.66 0.22 25))'
        : isComment
          ? (cPal?.bar ?? 'var(--tt-comment-bar, oklch(0.40 0.035 165))')
          : palette !== null
            ? palette.selection
            : 'var(--tt-accent, var(--tt-selection))';
    if (isComment) {
      this._wrapper.style.backgroundColor =
        cPal?.bg ?? 'var(--tt-comment-bg, oklch(0.205 0.006 165))';
      this._wrapper.style.borderRadius = '0px';
      this._wrapper.style.border = `1px solid ${focusBorderColor}`;
      const leftBar =
        this._validationError !== null
          ? focusBorderColor
          : (cPal?.bar ?? 'var(--tt-comment-bar, oklch(0.40 0.035 165))');
      this._wrapper.style.borderLeft = `2px solid ${leftBar}`;
      this._wrapper.style.boxShadow = 'none';
      this._wrapper.style.display = 'flex';
      this._wrapper.style.alignItems = 'stretch';
    } else {
      this._wrapper.style.backgroundColor =
        palette !== null ? palette.bgSunken : 'var(--tt-bg-sunken)';
      this._wrapper.style.borderRadius = 'var(--tt-radius, 0px)';
      this._wrapper.style.border = `1px solid ${focusBorderColor}`;
      this._wrapper.style.borderLeft = '';
      this._wrapper.style.boxShadow = 'none';
      this._wrapper.style.display = 'block';
      this._wrapper.style.alignItems = '';
    }

    this._input.style.border = '0';
    this._input.style.padding = '0';
    this._input.style.margin = '0';
    this._input.style.display = 'block';
    this._input.style.width = '100%';
    this._input.style.height = '100%';
    this._input.style.backgroundColor = 'transparent';
    this._input.style.borderRadius = '0px';
    this._input.style.outline = 'none';
    this._input.style.boxShadow = 'none';
    this._input.style.resize = 'none';
    this._input.style.fontWeight = '400';
    this._input.style.fontStyle = isComment ? 'normal' : '';
    this._input.style.letterSpacing = '0';
    this._input.style.textIndent = '0';
    this._input.style.fontFamily = fontFamily;
    this._input.style.fontSize = `${fontSizePx}px`;
    this._input.style.lineHeight = `${lineHeightPx}px`;
    this._input.style.color = color;
    this._input.style.textAlign = req.align ?? 'left';

    const showPrefix = isComment && this._prefixText.length > 0;
    this._syncPrefixMounted(showPrefix);
    if (showPrefix) {
      this._prefix.style.display = 'inline-block';
      this._prefix.style.fontFamily = fontFamily;
      this._prefix.style.fontSize = `${fontSizePx}px`;
      this._prefix.style.lineHeight = `${lineHeightPx}px`;
      this._prefix.style.height = `${lineHeightPx}px`;
      this._prefix.style.color =
        cPal?.sigil ?? 'var(--tt-comment-sigil, oklch(0.48 0.028 165))';
      this._prefix.style.fontStyle = 'normal';
      this._prefix.style.userSelect = 'none';
      this._prefix.style.border = '0';
      this._prefix.style.borderRadius = '0px';
      this._prefix.style.boxShadow = 'none';
      this._prefix.style.backgroundColor = 'transparent';
      this._prefix.style.background = 'transparent';
      this._prefix.style.padding = '0';
      this._prefix.style.margin = '0';
      this._prefix.style.whiteSpace = 'pre';
      this._prefix.style.flexShrink = '0';
      this._prefix.style.alignSelf = 'flex-start';
      if (this._prefix.textContent !== this._prefixText) {
        this._prefix.textContent = this._prefixText;
      }
      this._input.style.flex = '1 1 auto';
      this._input.style.minWidth = '0';
      this._input.style.width = 'auto';
    } else {
      if (this._prefix.parentNode !== null) {
        this._prefix.style.display = 'none';
      }
      this._input.style.flex = '';
      this._input.style.minWidth = '';
      this._input.style.width = '100%';
    }

    if (!this._isMultiline) {
      this._input.className = 'tt-inline-editor-input tt-inline-single';
      this._input.style.whiteSpace = 'nowrap';
      this._input.style.overflow = 'hidden';
      this._input.style.overflowX = 'hidden';
      this._input.style.overflowY = 'hidden';
      this._input.style.resize = 'none';
      this._input.style.height = '100%';
      this._syncSingleLineGeometry(screen);
      return;
    }

    this._input.className = 'tt-inline-editor-input tt-inline-multi';
    this._input.style.whiteSpace = 'pre-wrap';
    this._input.style.overflowX = 'hidden';
    this._input.style.resize = 'none';

    const borderPx = 1;
    const borderLeftPx = isComment ? 2 : 1;
    const padL = hasScrub ? 12 : isComment ? 0 : 4;
    const padR = isComment ? 4 : 4;
    const padT = 2;
    const padB = 2;
    this._wrapper.style.padding = `${padT}px ${padR}px ${padB}px ${padL}px`;
    const chromeW = borderPx + borderLeftPx + padL + padR;

    const vp = this._getHostViewportSize(camera);
    const desiredW = Math.max(screen.tw + chromeW, 220);
    const finalW = Math.max(
      80,
      Math.min(desiredW, Math.max(80, vp.width - 8)),
    );
    const align = req.align ?? 'left';
    const rawLeft =
      align === 'right'
        ? screen.tx1 + padR + borderPx - finalW
        : align === 'center'
          ? (screen.tx0 + screen.tx1) / 2 -
            (finalW - chromeW) / 2 -
            padL -
            borderPx
          : screen.tx0 - borderLeftPx - padL;

    let finalLeft = rawLeft;
    if (!this._anchorOffscreen) {
      if (finalLeft + finalW > vp.width - 4) {
        finalLeft = Math.max(4, vp.width - 4 - finalW);
      }
      if (finalLeft < 4) {
        finalLeft = 4;
      }
    }
    this._rawTop = snapFillPx(screen.ty0 - borderPx - padT, screen.safeDpr);
    this._wrapperLeft = snapFillPx(finalLeft, screen.safeDpr);
    this._wrapperWidth = snapFillPx(finalW, screen.safeDpr);
    this._wrapper.style.left = `${this._wrapperLeft}px`;
    this._wrapper.style.width = `${this._wrapperWidth}px`;
    this._syncAutoHeight();
  }

  private _syncPrefixMounted(mounted: boolean): void {
    if (mounted) {
      if (this._prefix.parentNode === this._wrapper) return;
      const errorInWrapper = this._error.parentNode === this._wrapper;
      if (this._input.parentNode !== null) {
        detachNode(this._input);
      }
      if (errorInWrapper) {
        detachNode(this._error);
      }
      if (this._prefix.parentNode !== null) {
        detachNode(this._prefix);
      }
      appendChildNode(this._wrapper, this._prefix);
      appendChildNode(this._wrapper, this._input);
      if (errorInWrapper) {
        appendChildNode(this._wrapper, this._error);
      }
      return;
    }
    if (this._prefix.parentNode === this._wrapper) {
      detachNode(this._prefix);
    }
  }

  private _getSafeInsetsPx(zoom: number): {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  } {
    const read = (value: number | undefined): number =>
      value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
    return {
      top: read(this._safeInsets.top) * zoom,
      bottom: read(this._safeInsets.bottom) * zoom,
      left: read(this._safeInsets.left) * zoom,
      right: read(this._safeInsets.right) * zoom,
    };
  }

  private _syncWrapperStickyVisibility(): void {
    const hidden = this._anchorBehindSticky;
    const visibleDisplay = this._styleVariant === 'comment' ? 'flex' : 'block';
    const display = hidden ? 'none' : visibleDisplay;
    if (this._wrapper.style.display !== display) {
      this._wrapper.style.display = display;
    }
    const visibility = hidden ? 'hidden' : '';
    if (this._wrapper.style.visibility !== visibility) {
      this._wrapper.style.visibility = visibility;
    }
  }

  private _resolveSafeDpr(dpr?: number): number {
    if (dpr !== undefined && dpr > 0 && Number.isFinite(dpr)) {
      return dpr;
    }
    if (
      typeof window !== 'undefined' &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
    ) {
      return window.devicePixelRatio;
    }
    return 1;
  }

  private _computeScreenTextRect(
    rect: Rect,
    camera: FrameCamera | undefined,
    dpr: number | undefined,
  ): ScreenTextRect {
    const safeDpr = this._resolveSafeDpr(dpr);
    this._lastDpr = safeDpr;

    let tr: Rect;
    if (this._lastTextRect !== undefined) {
      tr = this._lastTextRect;
    } else if (this._decor === 'quotes') {
      const q = this._activeQuotesInsetPx ?? DEFAULT_QUOTES_INSET_PX;
      tr = {
        x: rect.x + q,
        y: rect.y,
        width: Math.max(0, rect.width - q * 2),
        height: rect.height,
      };
    } else {
      tr = rect;
    }

    let zoom: number;
    let tx0: number;
    let ty0: number;
    let tx1: number;
    let ty1: number;

    if (camera !== undefined) {
      const renderCam = snapCameraToDevicePixels(camera, safeDpr);
      zoom =
        renderCam.zoom > 0 && Number.isFinite(renderCam.zoom)
          ? renderCam.zoom
          : 1;
      tx0 = snapFillPx((tr.x - renderCam.x) * zoom, safeDpr);
      ty0 = snapFillPx((tr.y - renderCam.y) * zoom, safeDpr);
      tx1 = snapFillPx((tr.x + tr.width - renderCam.x) * zoom, safeDpr);
      ty1 = snapFillPx((tr.y + tr.height - renderCam.y) * zoom, safeDpr);
    } else {
      zoom = 1;
      tx0 = snapFillPx(tr.x, safeDpr);
      ty0 = snapFillPx(tr.y, safeDpr);
      tx1 = snapFillPx(tr.x + tr.width, safeDpr);
      ty1 = snapFillPx(tr.y + tr.height, safeDpr);
    }

    const tw = Math.max(0, tx1 - tx0);
    const th = Math.max(0, ty1 - ty0);
    const vp = this._getHostViewportSize(camera);
    this._lastZoom = zoom;
    this._anchorOffscreen =
      tx1 <= 0 || tx0 >= vp.width || ty1 <= 0 || ty0 >= vp.height;
    const insets = this._getSafeInsetsPx(zoom);
    this._anchorBehindSticky =
      (insets.top > 0 && ty1 <= insets.top + 0.5) ||
      (insets.left > 0 && tx1 <= insets.left + 0.5) ||
      (insets.bottom > 0 && ty0 >= vp.height - insets.bottom - 0.5);

    return { tx0, ty0, tx1, ty1, tw, th, zoom, safeDpr };
  }

  private _measureSingleLineWidth(
    text: string,
    fontFamily: string,
    fontSizePx: number,
  ): number {
    if (text.length === 0) return 0;

    if (this._measureCtx === undefined) {
      try {
        const canvas = this._document.createElement('canvas');
        const ctx =
          typeof canvas.getContext === 'function'
            ? canvas.getContext('2d')
            : null;
        this._measureCtx =
          ctx !== null && typeof ctx.measureText === 'function'
            ? ctx
            : null;
      } catch {
        this._measureCtx = null;
      }
    }

    const ctx = this._measureCtx;
    if (ctx !== null && ctx !== undefined) {
      try {
        ctx.font = `${fontSizePx}px ${fontFamily}`;
        const measured = ctx.measureText(text).width;
        if (Number.isFinite(measured) && measured > 0) {
          return Math.ceil(measured);
        }
      } catch {
        // Fall back to deterministic measurement below.
      }
    }

    const unitW = fontSizePx * 0.6;
    let width = 0;
    let i = 0;
    while (i < text.length) {
      const cp = text.codePointAt(i);
      if (cp === undefined) break;
      if (!isZeroWidthCodePoint(cp)) {
        if (cp === 0x09 || isWideCodePoint(cp)) {
          width += 2 * unitW;
        } else {
          width += unitW;
        }
      }
      i += cp > 0xffff ? 2 : 1;
    }
    return Math.ceil(width);
  }

  private _getHostViewportSize(camera?: FrameCamera): {
    readonly width: number;
    readonly height: number;
  } {
    if (
      camera !== undefined &&
      camera.viewportWidth > 0 &&
      camera.viewportHeight > 0
    ) {
      return { width: camera.viewportWidth, height: camera.viewportHeight };
    }
    if (this._host.clientWidth > 0 && this._host.clientHeight > 0) {
      return { width: this._host.clientWidth, height: this._host.clientHeight };
    }
    const rect = this._host.getBoundingClientRect?.();
    if (rect !== undefined && rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
    return { width: 1024, height: 768 };
  }

  private _syncSingleLineGeometry(screen?: ScreenTextRect): void {
    const req = this._active;
    const rect = this._lastRect;
    if (req === null || rect === null) return;

    const resolved =
      screen ?? this._computeScreenTextRect(rect, this._lastCamera, this._lastDpr);
    const { tx0, ty0, tx1, tw, safeDpr } = resolved;
    const vp = this._getHostViewportSize(this._lastCamera);
    const hasScrub = req.numericStep !== undefined;
    const isComment = req.styleVariant === 'comment';

    const borderPx = 1;
    const borderLeftPx = isComment ? 2 : 1;
    const padL = hasScrub ? 12 : isComment ? 0 : 3;
    const padR = isComment ? 4 : 3;
    const padT = 0;
    const padB = 0;
    this._wrapper.style.padding = `${padT}px ${padR}px ${padB}px ${padL}px`;
    const chromeW = borderPx + borderLeftPx + padL + padR;
    const chromeH = borderPx * 2 + padT + padB;

    const textW = this._measureSingleLineWidth(
      this._input.value,
      this._fontFamily,
      this._fontSizePx,
    );
    const prefixW =
      isComment && this._prefixText.length > 0
        ? this._measureSingleLineWidth(
            this._prefixText,
            this._fontFamily,
            this._fontSizePx,
          )
        : 0;
    const desiredContentW = Math.max(24, tw, prefixW + textW + 8);
    const maxWrapperW = Math.max(chromeW + 24, vp.width - 8);
    const wrapperW = snapFillPx(
      Math.min(maxWrapperW, Math.ceil(desiredContentW) + chromeW),
      safeDpr,
    );
    const contentW = Math.max(0, wrapperW - chromeW);

    const align = req.align ?? 'left';
    let rawLeft: number;
    if (align === 'right') {
      rawLeft = tx1 + padR + borderPx - wrapperW;
    } else if (align === 'center') {
      rawLeft =
        (tx0 + tx1) / 2 -
        contentW / 2 -
        padL -
        (borderLeftPx + borderPx) / 2;
    } else {
      rawLeft = tx0 - borderLeftPx - padL;
    }

    const wrapperH = snapFillPx(this._lineHeightPx + chromeH, safeDpr);
    const rawTop = ty0 - borderPx - padT;
    const insets = this._getSafeInsetsPx(resolved.zoom);

    let finalLeft = rawLeft;
    if (!this._anchorOffscreen) {
      const minLeft = 4 + insets.left;
      const maxRight = vp.width - 4 - insets.right;
      if (finalLeft + wrapperW > maxRight) {
        finalLeft = Math.max(minLeft, maxRight - wrapperW);
      }
      if (finalLeft < minLeft) {
        finalLeft = minLeft;
      }
    }
    let finalTop = rawTop;
    if (!this._anchorOffscreen) {
      const maxBottom = vp.height - 4 - insets.bottom;
      if (finalTop + wrapperH > maxBottom) {
        finalTop = Math.max(insets.top, maxBottom - wrapperH);
      }
      if (finalTop < insets.top) {
        finalTop = insets.top;
      }
    }
    finalLeft = snapFillPx(finalLeft, safeDpr);
    finalTop = snapFillPx(finalTop, safeDpr);

    this._wrapperLeft = finalLeft;
    this._wrapperTop = finalTop;
    this._wrapperWidth = wrapperW;
    this._wrapperHeight = wrapperH;
    this._currentHeight = wrapperH;
    this._wrapper.style.left = `${finalLeft}px`;
    this._wrapper.style.top = `${finalTop}px`;
    this._wrapper.style.width = `${wrapperW}px`;
    this._wrapper.style.height = `${wrapperH}px`;
    this._syncWrapperStickyVisibility();
    this._repositionOverlays();
  }

  private _syncAutoHeight(): void {
    const req = this._active;
    if (req === null || !this._isMultiline) return;

    const vp = this._getHostViewportSize(this._lastCamera);
    const chromeH = 1 * 2 + 2 + 2;
    const minHeight = Math.max(56, this._lineHeightPx * 3 + chromeH);
    const maxHeight = Math.min(240, Math.max(96, vp.height - 16));

    this._input.style.overflowY = 'hidden';
    this._input.style.height = 'auto';
    this._wrapper.style.height = 'auto';

    const lineCount = this._input.value.split(/\r\n|\r|\n/).length;
    const rawScrollH = this._input.scrollHeight;
    const measured =
      rawScrollH > 0 ? rawScrollH : lineCount * this._lineHeightPx;
    const contentNeeded = measured + chromeH;
    const nextHeight = Math.min(
      maxHeight,
      Math.max(minHeight, contentNeeded),
    );
    this._input.style.overflowY = contentNeeded > maxHeight ? 'auto' : 'hidden';
    this._input.style.height = '100%';

    const insets = this._getSafeInsetsPx(this._lastZoom);
    let finalTop = this._rawTop;
    if (!this._anchorOffscreen) {
      const maxBottom = vp.height - 4 - insets.bottom;
      if (finalTop + nextHeight > maxBottom) {
        finalTop = Math.max(4, maxBottom - nextHeight);
      }
      const minTop = Math.max(4, insets.top);
      if (finalTop < minTop) {
        finalTop = minTop;
      }
    }
    this._wrapperTop = finalTop;
    this._wrapper.style.top = `${finalTop}px`;
    this._wrapperHeight = nextHeight;
    this._wrapper.style.height = `${nextHeight}px`;
    this._syncWrapperStickyVisibility();

    const previousHeight = this._currentHeight;
    if (previousHeight === null) {
      this._currentHeight = nextHeight;
    } else if (previousHeight !== nextHeight) {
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

    const isComment = req?.styleVariant === 'comment';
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
      this._wrapper.style.border = `1px solid ${borderRed}`;
      if (isComment) {
        this._wrapper.style.borderLeft = `2px solid ${borderRed}`;
        this._wrapper.style.borderRadius = '0px';
        this._wrapper.style.boxShadow = 'none';
      }
    } else {
      this._error.style.display = 'none';
      this._error.textContent = '';
      const palette = this._palette;
      if (isComment) {
        const cPal =
          palette !== null ? resolveCommentPalette(palette) : null;
        const bar =
          cPal?.bar ?? 'var(--tt-comment-bar, oklch(0.40 0.035 165))';
        this._wrapper.style.border = `1px solid ${bar}`;
        this._wrapper.style.borderLeft = `2px solid ${bar}`;
        this._wrapper.style.borderRadius = '0px';
        this._wrapper.style.boxShadow = 'none';
        if (cPal !== null) {
          this._wrapper.style.backgroundColor = cPal.bg;
          this._input.style.color = cPal.fg;
          if (this._prefix.parentNode === this._wrapper) {
            this._prefix.style.color = cPal.sigil;
          }
        }
      } else {
        this._wrapper.style.border =
          palette !== null
            ? `1px solid ${palette.selection}`
            : '1px solid var(--tt-accent, var(--tt-selection))';
        this._wrapper.style.borderLeft = '';
      }
    }

    this._repositionOverlays();
    return error;
  }

  private _promoteCommentToMultiline(): void {
    const req = this._active;
    if (req === null) return;
    const input = this._input;
    const value = input.value;
    const selectionStart = (
      input as HTMLTextAreaElement & { selectionStart?: number }
    ).selectionStart;
    const selectionEnd = (
      input as HTMLTextAreaElement & { selectionEnd?: number }
    ).selectionEnd;
    const start =
      typeof selectionStart === 'number' && Number.isFinite(selectionStart)
        ? Math.max(0, Math.min(value.length, selectionStart))
        : value.length;
    const end =
      typeof selectionEnd === 'number' && Number.isFinite(selectionEnd)
        ? Math.max(start, Math.min(value.length, selectionEnd))
        : start;
    const next = value.slice(0, start) + '\n' + value.slice(end);
    input.value = next;
    this._isMultiline = true;
    try {
      input.setSelectionRange?.(start + 1, start + 1);
    } catch {
      // Selection restoration is best-effort in synthetic environments.
    }
    this._validate(next);
    this._applyLayout(
      this._lastRect ?? req.rect,
      this._lastCamera,
      this._decor,
      this._activeQuotesInsetPx,
      this._lastTextRect,
      this._lastDpr,
    );
    this._focusInput();
    this._refreshCompletions();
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
      this._error.style.display =
        this._anchorOffscreen || this._anchorBehindSticky
          ? 'none'
          : this._validationError !== null
            ? 'block'
            : 'none';
      const anchor = this._getAnchorViewportRect();
      const viewport = this._getViewportSize(portalRoot);
      const actualWidth = Math.max(anchor.width, this._error.offsetWidth || 0);
      const maxLeft = Math.max(0, viewport.width - actualWidth);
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
      this._error.style.zIndex = String(Z_LAYERS.completionPopup);
      this._error.style.left = `${Math.round(clampedLeft)}px`;
      this._error.style.top = `${Math.round(top)}px`;
      this._error.style.minWidth = `${Math.round(anchor.width)}px`;
      this._error.style.borderRadius = shouldFlip
        ? 'var(--tt-radius, 0px) var(--tt-radius, 0px) 0 0'
        : '0 0 var(--tt-radius, 0px) var(--tt-radius, 0px)';
    } else {
      appendChildNode(this._wrapper, this._error);
      this._errorIsAbove = false;
      this._error.style.position = 'absolute';
      this._error.style.zIndex = String(Z_LAYERS.completionPopup);
      this._error.style.left = '0';
      this._error.style.top = '100%';
      this._error.style.minWidth = '100%';
      this._error.style.borderRadius =
        '0 0 var(--tt-radius, 0px) var(--tt-radius, 0px)';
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
    if (portalRoot !== undefined) {
      if (this._anchorOffscreen || this._anchorBehindSticky) {
        popup.element.style.display = 'none';
      } else {
        popup.element.style.display = popup.isVisible ? 'block' : 'none';
      }
    }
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
    const nextText = this._isMultiline
      ? item.insertText
      : item.insertText.replace(SINGLE_LINE_NEWLINE_RE, '');
    this._input.value = nextText;
    this._validate(nextText);
    if (this._isMultiline) {
      this._syncAutoHeight();
    } else {
      this._syncSingleLineGeometry();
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
    this._error.style.zIndex = String(Z_LAYERS.completionPopup);
    this._error.style.left = '0';
    this._error.style.top = '100%';
    this._error.style.minWidth = '100%';
    this._error.style.borderRadius =
      '0 0 var(--tt-radius, 0px) var(--tt-radius, 0px)';
    this._errorIsAbove = false;

    this._input.className = 'tt-inline-editor-input tt-inline-single';
    this._input.style.border = '0';
    this._input.style.padding = '0';
    this._input.style.margin = '0';
    this._input.style.display = 'block';
    this._input.style.width = '100%';
    this._input.style.height = '100%';
    this._input.style.backgroundColor = 'transparent';
    this._input.style.borderRadius = '0px';
    this._input.style.outline = 'none';
    this._input.style.boxShadow = 'none';
    this._input.style.resize = 'none';
    this._input.style.fontWeight = '400';
    this._input.style.letterSpacing = '0';
    this._input.style.textIndent = '0';
    this._palette = null;
    this._decor = undefined;
    this._styleVariant = 'default';
    this._prefixText = '';
    this._syncPrefixMounted(false);
    this._currentHeight = null;
    this._isMultiline = false;
    this._lastRect = null;
    this._lastTextRect = undefined;
    this._lastCamera = undefined;
    this._lastDpr = 1;
    this._safeInsets = {};
    this._anchorOffscreen = false;
    this._anchorBehindSticky = false;
    this._lastZoom = 1;
    this._rawTop = 0;
    this._wrapper.style.visibility = '';
    this._input.blur?.();
    this._isComposing = false;
  }

  private _focusInput(): void {
    try {
      this._input.focus?.({ preventScroll: true });
    } catch {
      this._input.focus?.();
    }
  }

  private _restoreFocus(): void {
    if (this._onRestoreFocus !== undefined) {
      this._onRestoreFocus();
    } else {
      this._host.focus?.();
    }
  }
}
