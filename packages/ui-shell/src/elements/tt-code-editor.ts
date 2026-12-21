import type { CodeLanguage } from '../contracts.js';
import { renderHighlightedHtml } from '../editors/highlighters.js';

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const CODE_EDITOR_CSS = `
:host {
  display: block;
  width: 100%;
  box-sizing: border-box;
}
:host([hidden]) {
  display: none;
}
.tt-code-editor {
  display: flex;
  flex-direction: column;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--tt-border-strong);
  border-radius: var(--tt-radius, 0px);
  background: var(--tt-bg-sunken);
  box-shadow: none;
  overflow: hidden;
}
:host(:focus-within) .tt-code-editor {
  border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
}
.tt-code-body {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  flex: 1 1 auto;
  min-height: 160px;
  position: relative;
  overflow: hidden;
}
.tt-code-gutter {
  min-width: 34px;
  padding: 6px 6px 6px 4px;
  box-sizing: border-box;
  background: var(--tt-bg);
  border-right: 1px solid var(--tt-border);
  font-family: var(--tt-font-mono);
  font-size: 12px;
  line-height: 18px;
  text-align: right;
  user-select: none;
  overflow: hidden;
  white-space: pre;
  box-shadow: none;
}
.tt-gutter-line {
  height: 18px;
  line-height: 18px;
  border-left: 2px solid transparent;
  padding-left: 2px;
  box-sizing: border-box;
  color: var(--tt-fg-muted);
  white-space: nowrap;
}
.tt-gutter-line.active {
  color: var(--tt-fg-bright);
  background: var(--tt-bg-hover);
}
.tt-gutter-line.error {
  border-left: 2px solid var(--tt-hue-red-fg);
  background: var(--tt-hue-red-bg);
  color: var(--tt-hue-red-fg);
}
.tt-code-overlay {
  position: relative;
  min-width: 0;
  overflow: hidden;
}
.tt-code-highlight,
.tt-code-textarea {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  margin: 0;
  padding: 6px 8px;
  border: 0;
  font-family: var(--tt-font-mono);
  font-size: 12px;
  line-height: 18px;
  tab-size: 2;
  white-space: pre;
  overflow-wrap: normal;
  word-break: normal;
  box-shadow: none;
}
.tt-code-highlight {
  color: var(--tt-fg-bright);
  background: transparent;
  overflow: hidden;
  pointer-events: none;
}
.tt-code-textarea {
  width: 100%;
  height: 100%;
  resize: none;
  outline: none;
  color: transparent;
  caret-color: var(--tt-fg-bright);
  background: transparent;
  overflow: auto;
}
.tt-code-textarea::placeholder {
  color: var(--tt-fg-muted);
  opacity: 1;
}
.tt-code-textarea::selection {
  background: var(--tt-selection-fill);
}
.tt-code-status {
  flex: 0 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 20px;
  padding: 0 8px;
  box-sizing: border-box;
  border-top: 1px solid var(--tt-border);
  background: var(--tt-bg);
  font-family: var(--tt-font-mono);
  font-size: 11px;
  line-height: 20px;
  color: var(--tt-fg-muted);
  white-space: nowrap;
  overflow: hidden;
  box-shadow: none;
}
.tt-code-status-left,
.tt-code-status-right {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tt-code-status-right.error {
  color: var(--tt-hue-red-fg);
}
.tt-tok-key {
  color: var(--tt-hue-cyan-fg);
}
.tt-tok-string {
  color: var(--tt-hue-amber-fg);
}
.tt-tok-number {
  color: var(--tt-hue-green-fg);
}
.tt-tok-boolean {
  color: var(--tt-hue-purple-fg);
}
.tt-tok-null {
  color: var(--tt-fg-muted);
}
.tt-tok-keyword {
  color: var(--tt-hue-blue-fg);
}
.tt-tok-function {
  color: var(--tt-hue-cyan-fg);
}
.tt-tok-comment {
  color: var(--tt-fg-muted);
  font-style: italic;
}
.tt-tok-punctuation,
.tt-tok-operator {
  color: var(--tt-fg-muted);
}
.tt-tok-invalid {
  color: var(--tt-hue-red-fg);
  text-decoration: underline wavy var(--tt-hue-red-stroke);
}
`;

let codeEditorSheet: CSSStyleSheet | null = null;

function attachCodeEditorStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (codeEditorSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(CODE_EDITOR_CSS);
        codeEditorSheet = created;
      }
      root.adoptedStyleSheets = [codeEditorSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = CODE_EDITOR_CSS;
  root.appendChild(style);
}

interface TtCodeEditorDetail {
  readonly value: string;
  readonly error: string | null;
}

interface TtCodeEditorSubmitDetail {
  readonly value: string;
}

const BRACE_PAIRS: ReadonlyMap<string, string> = new Map([
  ['{', '}'],
  ['[', ']'],
  ['(', ')'],
]);

const AUTO_PAIRS: ReadonlyMap<string, string> = new Map([
  ['{', '}'],
  ['[', ']'],
  ['(', ')'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
]);

const CLOSING_BRACES: ReadonlySet<string> = new Set(['}', ']', ')']);

export class TtCodeEditorElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'value',
    'language',
    'readonly',
    'placeholder',
    'error',
    'error-line',
    'aria-label',
  ] as const;

  private readonly _root: ShadowRoot;
  private readonly _gutter: HTMLDivElement;
  private readonly _pre: HTMLPreElement;
  private readonly _textarea: HTMLTextAreaElement;
  private readonly _statusLeft: HTMLSpanElement;
  private readonly _statusRight: HTMLSpanElement;

  private _value: string;
  private _validate: ((text: string) => string | null) | null = null;
  private _gutterLineCount = 0;
  private _listeningDoc: Document | null = null;

  private readonly _onInput = (event: Event): void => {
    event.stopPropagation();
    this._value = this._textarea.value;
    this._renderAfterValueChange();
    this._emitInput();
  };

  private readonly _onChange = (event: Event): void => {
    event.stopPropagation();
    this._value = this._textarea.value;
    this._renderAfterValueChange();
    this._emitChange();
  };

  private readonly _onScroll = (): void => {
    this._syncScroll();
  };

  private readonly _onCursorActivity = (): void => {
    this._syncCursorPresentation();
  };

  private readonly _onSelectionChange = (): void => {
    this._syncCursorPresentation();
  };

  private readonly _onKeyDown = (event: KeyboardEvent): void => {
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      this.dispatchEvent(
        new CustomEvent<TtCodeEditorSubmitDetail>('tt-submit', {
          bubbles: true,
          composed: true,
          detail: { value: this._value },
        }),
      );
      return;
    }

    if (this.readOnly || event.isComposing) return;
    if (modifier || event.altKey) return;

    if (event.key === 'Tab') {
      this._handleTab(event);
      return;
    }

    if (event.key === 'Enter') {
      this._handleEnter(event);
      return;
    }

    if (event.key === 'Backspace') {
      this._handleBackspace(event);
      return;
    }

    if (CLOSING_BRACES.has(event.key)) {
      const start = this._clampOffset(this._textarea.selectionStart);
      const end = this._clampOffset(this._textarea.selectionEnd);
      if (start === end && this._value.charAt(start) === event.key) {
        event.preventDefault();
        this._setSelection(start + 1, start + 1);
      }
      return;
    }

    const closer = AUTO_PAIRS.get(event.key);
    if (closer === undefined) return;

    const start = this._clampOffset(this._textarea.selectionStart);
    const end = this._clampOffset(this._textarea.selectionEnd);
    const value = this._value;

    if (start !== end) {
      event.preventDefault();
      const selected = value.slice(start, end);
      const next = `${value.slice(0, start)}${event.key}${selected}${closer}${value.slice(end)}`;
      this._applyEdit(next, start + 1, end + 1);
      return;
    }

    const nextChar = value.charAt(start);

    if (event.key === '"' || event.key === "'" || event.key === '`') {
      if (nextChar === event.key) {
        event.preventDefault();
        this._setSelection(start + 1, start + 1);
        return;
      }
      const canPair =
        nextChar === '' ||
        /\s/.test(nextChar) ||
        ')]},;:'.includes(nextChar);
      if (!canPair) return;
    }

    event.preventDefault();
    const next = `${value.slice(0, start)}${event.key}${closer}${value.slice(start)}`;
    this._applyEdit(next, start + 1, start + 1);
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    attachCodeEditorStyles(this._root);

    const editor = document.createElement('div');
    editor.className = 'tt-code-editor';

    const body = document.createElement('div');
    body.className = 'tt-code-body';

    const gutter = document.createElement('div');
    gutter.className = 'tt-code-gutter';
    gutter.setAttribute('part', 'gutter');

    const overlay = document.createElement('div');
    overlay.className = 'tt-code-overlay';

    const pre = document.createElement('pre');
    pre.className = 'tt-code-highlight';
    pre.setAttribute('part', 'highlight');
    pre.setAttribute('aria-hidden', 'true');

    const textarea = document.createElement('textarea');
    textarea.className = 'tt-code-textarea';
    textarea.setAttribute('part', 'textarea');
    textarea.setAttribute('data-tt-text-input', 'true');
    textarea.setAttribute('spellcheck', 'false');
    textarea.setAttribute('autocomplete', 'off');
    textarea.setAttribute('autocorrect', 'off');
    textarea.setAttribute('autocapitalize', 'off');
    textarea.setAttribute('wrap', 'off');
    textarea.spellcheck = false;

    textarea.addEventListener('input', this._onInput);
    textarea.addEventListener('change', this._onChange);
    textarea.addEventListener('keydown', this._onKeyDown);
    textarea.addEventListener('scroll', this._onScroll);
    textarea.addEventListener('keyup', this._onCursorActivity);
    textarea.addEventListener('click', this._onCursorActivity);
    textarea.addEventListener('select', this._onCursorActivity);
    textarea.addEventListener('focus', this._onCursorActivity);
    textarea.addEventListener('mouseup', this._onCursorActivity);

    overlay.append(pre, textarea);
    body.append(gutter, overlay);

    const status = document.createElement('div');
    status.className = 'tt-code-status';
    status.setAttribute('part', 'status');

    const statusLeft = document.createElement('span');
    statusLeft.className = 'tt-code-status-left';
    const statusRight = document.createElement('span');
    statusRight.className = 'tt-code-status-right';
    status.append(statusLeft, statusRight);

    editor.append(body, status);
    this._root.appendChild(editor);

    this._gutter = gutter;
    this._pre = pre;
    this._textarea = textarea;
    this._statusLeft = statusLeft;
    this._statusRight = statusRight;
    this._value = this.getAttribute('value') ?? '';

    this._syncAll();
  }

  get value(): string {
    return this._value;
  }

  set value(value: string) {
    const next = value ?? '';
    if (this.getAttribute('value') !== next) {
      this.setAttribute('value', next);
    }
    if (this._value !== next) {
      this._value = next;
      this._textarea.value = next;
      this._renderAfterValueChange();
    }
  }

  get language(): CodeLanguage {
    const raw = this.getAttribute('language');
    return raw !== null && raw.trim().length > 0 ? raw : 'plain';
  }

  set language(value: CodeLanguage) {
    const next = value.trim().length > 0 ? value : 'plain';
    if (this.getAttribute('language') !== next) {
      this.setAttribute('language', next);
    }
    this._renderHighlight();
    this._syncStatus();
  }

  get readOnly(): boolean {
    return this.hasAttribute('readonly');
  }

  set readOnly(value: boolean) {
    if (value) {
      this.setAttribute('readonly', '');
    } else {
      this.removeAttribute('readonly');
    }
    this._textarea.readOnly = value;
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? '';
  }

  set placeholder(value: string) {
    if (this.getAttribute('placeholder') !== value) {
      this.setAttribute('placeholder', value);
    }
    this._textarea.placeholder = value;
  }

  get error(): string | null {
    const validation = this._validationError();
    if (validation !== null) return validation;
    return this.getAttribute('error');
  }

  set error(value: string | null) {
    if (value === null) {
      this.removeAttribute('error');
    } else {
      this.setAttribute('error', value);
    }
    this._syncStatus();
  }

  get errorLine(): number | null {
    const raw = this.getAttribute('error-line');
    if (raw === null) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return null;
    const line = Math.trunc(parsed);
    return line >= 1 ? line : null;
  }

  set errorLine(value: number | null) {
    if (value === null || !Number.isFinite(value) || Math.trunc(value) < 1) {
      this.removeAttribute('error-line');
    } else {
      this.setAttribute('error-line', String(Math.trunc(value)));
    }
    this._syncGutterHighlights();
  }

  get validate(): ((text: string) => string | null) | null {
    return this._validate;
  }

  set validate(value: ((text: string) => string | null) | null) {
    this._validate = value;
    this._syncStatus();
  }

  get cursorLine(): number {
    const start = this._clampOffset(this._textarea.selectionStart);
    return this._value.slice(0, start).split('\n').length;
  }

  get cursorColumn(): number {
    const start = this._clampOffset(this._textarea.selectionStart);
    const lastNewline =
      start <= 0 ? -1 : this._value.lastIndexOf('\n', start - 1);
    return start - lastNewline;
  }

  get lineCount(): number {
    return this._value.split('\n').length;
  }

  focus(options?: FocusOptions): void {
    this._textarea.focus(options);
  }

  select(): void {
    this._textarea.select();
    this._syncCursorPresentation();
  }

  setSelectionRange(start: number, end: number): void {
    const a = this._clampOffset(start);
    const b = this._clampOffset(end);
    const lower = Math.min(a, b);
    const upper = Math.max(a, b);
    this._textarea.setSelectionRange(lower, upper);
    this._syncCursorPresentation();
  }

  attributeChangedCallback(
    name: string,
    _oldValue: string | null,
    newValue: string | null,
  ): void {
    if (name === 'value') {
      const next = newValue ?? '';
      if (next !== this._value) {
        this._value = next;
        this._textarea.value = next;
        this._renderAfterValueChange();
      }
      return;
    }
    if (name === 'language') {
      this._renderHighlight();
      this._syncStatus();
      return;
    }
    if (name === 'readonly') {
      this._textarea.readOnly = this.readOnly;
      return;
    }
    if (name === 'placeholder') {
      this._textarea.placeholder = newValue ?? '';
      return;
    }
    if (name === 'error') {
      this._syncStatus();
      return;
    }
    if (name === 'error-line') {
      this._syncGutterHighlights();
      return;
    }
    if (name === 'aria-label') {
      if (newValue !== null) {
        this._textarea.setAttribute('aria-label', newValue);
      } else {
        this._textarea.removeAttribute('aria-label');
      }
    }
  }

  connectedCallback(): void {
    this._syncAll();
    if (typeof document !== 'undefined') {
      if (this._listeningDoc !== null) {
        this._listeningDoc.removeEventListener(
          'selectionchange',
          this._onSelectionChange,
        );
      }
      document.addEventListener('selectionchange', this._onSelectionChange);
      this._listeningDoc = document;
    }
  }

  disconnectedCallback(): void {
    if (this._listeningDoc !== null) {
      this._listeningDoc.removeEventListener(
        'selectionchange',
        this._onSelectionChange,
      );
      this._listeningDoc = null;
    }
  }

  private _syncAll(): void {
    const textarea = this._textarea;
    textarea.value = this._value;
    textarea.readOnly = this.readOnly;
    textarea.placeholder = this.placeholder;
    const ariaLabel = this.getAttribute('aria-label');
    if (ariaLabel !== null) {
      textarea.setAttribute('aria-label', ariaLabel);
    } else {
      textarea.removeAttribute('aria-label');
    }
    this._renderAfterValueChange();
  }

  private _renderAfterValueChange(): void {
    this._renderHighlight();
    this._syncGutter();
    this._syncStatus();
    this._syncScroll();
  }

  private _renderHighlight(): void {
    this._pre.innerHTML = renderHighlightedHtml(this._value, this.language);
  }

  private _syncGutter(): void {
    const lineCount = this.lineCount;
    const gutter = this._gutter;
    if (this._gutterLineCount !== lineCount || gutter.childElementCount !== lineCount) {
      gutter.replaceChildren();
      const fragment = document.createDocumentFragment();
      for (let line = 1; line <= lineCount; line++) {
        const row = document.createElement('div');
        row.className = 'tt-gutter-line';
        row.dataset.line = String(line);
        row.textContent = String(line);
        fragment.appendChild(row);
      }
      gutter.appendChild(fragment);
      this._gutterLineCount = lineCount;
    }
    this._syncGutterHighlights();
  }

  private _syncGutterHighlights(): void {
    const activeLine = this.cursorLine;
    const errorLine = this.errorLine;
    const rows = this._gutter.children;
    for (let i = 0; i < rows.length; i++) {
      const row = rows.item(i);
      if (row === null) continue;
      const lineNumber = i + 1;
      row.classList.toggle('active', lineNumber === activeLine);
      row.classList.toggle(
        'error',
        errorLine !== null && lineNumber === errorLine,
      );
    }
  }

  private _syncStatus(): void {
    const lineCount = this.lineCount;
    const left = `Ln ${this.cursorLine}, Col ${this.cursorColumn} · ${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;
    if (this._statusLeft.textContent !== left) {
      this._statusLeft.textContent = left;
    }
    const error = this._effectiveError();
    if (error !== null) {
      if (this._statusRight.textContent !== error) {
        this._statusRight.textContent = error;
      }
      this._statusRight.classList.add('error');
    } else {
      const label = this.language.toUpperCase();
      if (this._statusRight.textContent !== label) {
        this._statusRight.textContent = label;
      }
      this._statusRight.classList.remove('error');
    }
  }

  private _syncCursorPresentation(): void {
    this._syncGutterHighlights();
    this._syncStatus();
  }

  private _syncScroll(): void {
    const textarea = this._textarea;
    this._pre.scrollTop = textarea.scrollTop;
    this._pre.scrollLeft = textarea.scrollLeft;
    this._gutter.scrollTop = textarea.scrollTop;
  }

  private _validationError(): string | null {
    const validate = this._validate;
    if (validate === null) return null;
    const result = validate(this._value);
    return result !== null && result.length > 0 ? result : null;
  }

  private _effectiveError(): string | null {
    const error = this.error;
    return error !== null && error.length > 0 ? error : null;
  }

  private _emitInput(): void {
    this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtCodeEditorDetail>('tt-input', {
        bubbles: true,
        composed: true,
        detail: { value: this._value, error: this._effectiveError() },
      }),
    );
  }

  private _emitChange(): void {
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    this.dispatchEvent(
      new CustomEvent<TtCodeEditorDetail>('tt-change', {
        bubbles: true,
        composed: true,
        detail: { value: this._value, error: this._effectiveError() },
      }),
    );
  }

  private _clampOffset(value: number | null | undefined): number {
    const max = this._value.length;
    if (typeof value !== 'number' || !Number.isFinite(value)) return max;
    return Math.max(0, Math.min(max, Math.trunc(value)));
  }

  private _setSelection(start: number, end: number): void {
    const a = this._clampOffset(start);
    const b = this._clampOffset(end);
    this._textarea.setSelectionRange(a, b);
    this._syncCursorPresentation();
  }

  private _applyEdit(next: string, start: number, end: number): void {
    this._textarea.value = next;
    this._value = next;
    const a = this._clampOffset(start);
    const b = this._clampOffset(end);
    this._textarea.setSelectionRange(a, b);
    this._renderAfterValueChange();
    this._syncCursorPresentation();
    this._emitInput();
  }

  private _lineStartAt(value: string, index: number): number {
    if (index <= 0) return 0;
    return value.lastIndexOf('\n', index - 1) + 1;
  }

  private _collectTouchedLineStarts(
    value: string,
    start: number,
    end: number,
  ): number[] {
    const firstStart = this._lineStartAt(value, start);
    let effectiveEnd = end;
    if (end > start && value.charAt(end - 1) === '\n') {
      effectiveEnd = end - 1;
    }
    const starts: number[] = [firstStart];
    let cursor = firstStart;
    while (true) {
      const newline = value.indexOf('\n', cursor);
      if (newline === -1 || newline >= effectiveEnd) break;
      cursor = newline + 1;
      starts.push(cursor);
    }
    return starts;
  }

  private _handleTab(event: KeyboardEvent): void {
    event.preventDefault();
    const textarea = this._textarea;
    const value = this._value;
    const start = this._clampOffset(textarea.selectionStart);
    const end = this._clampOffset(textarea.selectionEnd);
    const dedent = event.shiftKey;

    if (!dedent && start === end) {
      const next = `${value.slice(0, start)}  ${value.slice(start)}`;
      this._applyEdit(next, start + 2, start + 2);
      return;
    }

    const lineStarts = this._collectTouchedLineStarts(value, start, end);

    if (!dedent) {
      let output = '';
      let last = 0;
      for (const lineStart of lineStarts) {
        output += value.slice(last, lineStart);
        output += '  ';
        last = lineStart;
      }
      output += value.slice(last);

      const mapIndented = (position: number): number => {
        let shifted = 0;
        for (const lineStart of lineStarts) {
          if (position >= lineStart) {
            shifted += 2;
          } else {
            break;
          }
        }
        return position + shifted;
      };

      this._applyEdit(
        output,
        mapIndented(start),
        mapIndented(end),
      );
      return;
    }

    const removals: Array<{ readonly start: number; readonly remove: number }> =
      [];
    for (const lineStart of lineStarts) {
      const first = value.charAt(lineStart);
      if (first === '\t') {
        removals.push({ start: lineStart, remove: 1 });
        continue;
      }
      let remove = 0;
      while (remove < 2 && value.charAt(lineStart + remove) === ' ') {
        remove++;
      }
      if (remove > 0) {
        removals.push({ start: lineStart, remove });
      }
    }

    if (removals.length === 0) {
      this._syncCursorPresentation();
      return;
    }

    let output = '';
    let last = 0;
    for (const edit of removals) {
      output += value.slice(last, edit.start);
      last = edit.start + edit.remove;
    }
    output += value.slice(last);

    const mapDedented = (position: number): number => {
      let removed = 0;
      let result = position;
      for (const edit of removals) {
        if (position >= edit.start) {
          const previousRemoved = removed;
          removed += edit.remove;
          const editNewStart = edit.start - previousRemoved;
          result = Math.max(editNewStart, position - removed);
        } else {
          break;
        }
      }
      return result;
    };

    this._applyEdit(
      output,
      mapDedented(start),
      mapDedented(end),
    );
  }

  private _handleEnter(event: KeyboardEvent): void {
    event.preventDefault();
    const textarea = this._textarea;
    const value = this._value;
    const start = this._clampOffset(textarea.selectionStart);
    const end = this._clampOffset(textarea.selectionEnd);
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lineStart = this._lineStartAt(before, before.length);
    const whitespace = /^[ \t]*/.exec(before.slice(lineStart));
    const indent = whitespace?.[0] ?? '';
    const previousChar = before.charAt(before.length - 1);
    const nextChar = after.charAt(0);
    const closer = BRACE_PAIRS.get(previousChar);

    let insertion: string;
    let caretOffset: number;

    if (closer !== undefined && nextChar === closer) {
      const inner = `${indent}  `;
      insertion = `\n${inner}\n${indent}`;
      caretOffset = 1 + inner.length;
    } else if (closer !== undefined) {
      const inner = `${indent}  `;
      insertion = `\n${inner}`;
      caretOffset = insertion.length;
    } else {
      insertion = `\n${indent}`;
      caretOffset = insertion.length;
    }

    const next = `${before}${insertion}${after}`;
    const caret = start + caretOffset;
    this._applyEdit(next, caret, caret);
  }

  private _handleBackspace(event: KeyboardEvent): void {
    const start = this._clampOffset(this._textarea.selectionStart);
    const end = this._clampOffset(this._textarea.selectionEnd);
    if (start !== end || start === 0) return;
    const before = this._value.charAt(start - 1);
    const after = this._value.charAt(start);
    const closer = AUTO_PAIRS.get(before);
    if (closer === undefined || after !== closer) return;
    event.preventDefault();
    const next = `${this._value.slice(0, start - 1)}${this._value.slice(start + 1)}`;
    this._applyEdit(next, start - 1, start - 1);
  }
}
