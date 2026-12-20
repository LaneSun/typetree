import { FocusLayer } from '@typetree/core';
import type { FocusStack, NodeId } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type {
  FrameCamera,
  FrameDecorKind,
  InlineEditRequest,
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

const DEFAULT_QUOTES_INSET_PX = 6;
const SINGLE_LINE_NEWLINE_RE = /[\r\n]+/g;

export class FloatingInlineEditor {
  private readonly _host: HTMLElement;
  private readonly _focusStack: FocusStack;
  private readonly _quotesInsetPx: number;
  private readonly _onRestoreFocus: (() => void) | undefined;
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
  };

  private readonly _handleKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing || e.keyCode === 229 || this._isComposing) return;
    const req = this._active;
    if (req === null) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.cancel();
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
  };

  private readonly _handleBlur = (): void => {
    if (this._active !== null && !this._isComposing) {
      this.commit();
    }
  };

  constructor(options: FloatingInlineEditorOptions) {
    const doc = options.host.ownerDocument ?? globalThis.document;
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
    this._input.style.border = '1px solid var(--tt-selection, #3b82f6)';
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
    this._error.style.borderRadius = '0 0 var(--tt-radius, 2px) var(--tt-radius, 2px)';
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

    const initialText = request.multiline
      ? request.initialText
      : request.initialText.replace(SINGLE_LINE_NEWLINE_RE, '');
    this._input.value = initialText;

    this._wrapper.style.display = 'block';
    this._applyLayout(
      request.rect,
      context?.camera,
      this._decor,
      this._activeQuotesInsetPx,
    );
    this._validate(initialText);

    this._popFocus = this._focusStack.push({
      id: 'inline-editor:' + request.nodeId,
      layer: FocusLayer.InlineEdit,
      onKey: (ev) => {
        if (ev.key === 'Escape') {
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

    this._input.removeEventListener('input', this._handleInput);
    this._input.removeEventListener('keydown', this._handleKeyDown);
    this._input.removeEventListener('compositionstart', this._handleCompositionStart);
    this._input.removeEventListener('compositionend', this._handleCompositionEnd);
    this._input.removeEventListener('blur', this._handleBlur);

    this._wrapper.parentNode?.removeChild(this._wrapper);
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
      palette !== null ? palette.bgSunken : 'var(--tt-bg-sunken, #16171a)';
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
      const borderRed = redStroke || 'var(--tt-error-bg, #dc2626)';
      const solidRed =
        palette !== null
          ? palette.mode === 'dark'
            ? 'oklch(0.46 0.18 25)'
            : 'oklch(0.50 0.20 25)'
          : '#b91c1c';
      this._error.style.display = 'block';
      this._error.style.zIndex = '30';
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
          : '1px solid var(--tt-selection, #3b82f6)';
    }

    return error;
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
    this._wrapper.style.display = 'none';
    this._error.style.display = 'none';
    this._error.textContent = '';
    this._validationError = null;
    const palette = this._palette;
    this._input.style.border =
      palette !== null
        ? `1px solid ${palette.selection}`
        : '1px solid var(--tt-selection, #3b82f6)';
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
