import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DocStore,
  FocusStack,
  KeyInternTable,
  NodeKind,
  NONE_ID,
  ScalarSubKind,
  TapeBuilder,
  type DocReader,
  type NodeId,
  type ScalarSubKind as ScalarSubKindType,
  type Step,
} from '@typetree/core';
import type { OverlayPortalManager } from '@typetree/ui-shell/controls';
import {
  encodeJsonStringLiteral,
  mappingPairsOf,
  type EvaluatedJsonType,
} from '../src/contracts.js';
import type { JsonWidgetCallbacks } from '../src/schema/widgets.js';

// ---------------------------------------------------------------------------
// Self-contained Node DOM / ShadowRoot mock harness
// ---------------------------------------------------------------------------
// vitest.config.ts runs tests in `environment: 'node'`. The custom controls
// capture `HTMLElement` when their modules are evaluated, so every module that
// touches the DOM is imported dynamically AFTER the mock globals are installed
// in beforeEach. All globals (including `navigator`) are restored in afterEach.

const GLOBAL_KEYS = [
  'document',
  'window',
  'Event',
  'CustomEvent',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSpanElement',
  'HTMLDivElement',
  'HTMLPreElement',
  'SVGElement',
  'SVGSVGElement',
  'DocumentFragment',
  'CSSStyleSheet',
  'navigator',
] as const;

const ORIGINAL_GLOBAL_DESCRIPTORS = new Map<
  string,
  PropertyDescriptor | undefined
>();
for (const key of GLOBAL_KEYS) {
  ORIGINAL_GLOBAL_DESCRIPTORS.set(
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  );
}

function installGlobal(key: string, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
    enumerable: true,
  });
}

function restoreGlobal(key: string): void {
  const descriptor = ORIGINAL_GLOBAL_DESCRIPTORS.get(key);
  if (descriptor === undefined) {
    Reflect.deleteProperty(globalThis, key);
  } else {
    Object.defineProperty(globalThis, key, descriptor);
  }
}

interface MockListenerEntry {
  readonly fn: (event: any) => void;
  readonly capture: boolean;
}

class MockEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  defaultPrevented = false;
  target: any = null;
  currentTarget: any = null;
  detail: any = undefined;
  timeStamp = Date.now();
  _stopped = false;
  _immediate = false;
  _path: any[] = [];
  [key: string]: any;

  constructor(
    type: string,
    init: {
      bubbles?: boolean;
      cancelable?: boolean;
      composed?: boolean;
      detail?: unknown;
    } = {},
  ) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.cancelable = init.cancelable ?? false;
    this.composed = init.composed ?? false;
    this.detail = init.detail;
  }

  get propagationStopped(): boolean {
    return this._stopped;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this._stopped = true;
  }

  stopImmediatePropagation(): void {
    this._stopped = true;
    this._immediate = true;
  }

  composedPath(): any[] {
    if (this._path.length > 0) return [...this._path];
    return this.target ? [this.target] : [];
  }
}

class MockCustomEvent extends MockEvent {
  constructor(
    type: string,
    init: {
      bubbles?: boolean;
      cancelable?: boolean;
      composed?: boolean;
      detail?: unknown;
    } = {},
  ) {
    super(type, init);
    this.detail = init.detail;
  }
}

class MockEventTarget {
  _listeners = new Map<string, MockListenerEntry[]>();

  addEventListener(
    type: string,
    listener: any,
    options?: boolean | { capture?: boolean },
  ): void {
    if (listener === null || listener === undefined) return;
    const fn =
      typeof listener === 'function'
        ? listener
        : typeof listener.handleEvent === 'function'
          ? (event: any) => listener.handleEvent(event)
          : null;
    if (fn === null) return;
    const capture =
      typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this._listeners.get(type) ?? [];
    if (!list.some((entry) => entry.fn === fn && entry.capture === capture)) {
      list.push({ fn, capture });
    }
    this._listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    listener: any,
    options?: boolean | { capture?: boolean },
  ): void {
    const list = this._listeners.get(type);
    if (list === undefined) return;
    const capture =
      typeof options === 'boolean' ? options : Boolean(options?.capture);
    const index = list.findIndex(
      (entry) => entry.fn === listener && entry.capture === capture,
    );
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) this._listeners.delete(type);
  }

  listenerCount(type?: string): number {
    if (type !== undefined) return this._listeners.get(type)?.length ?? 0;
    let total = 0;
    for (const list of this._listeners.values()) total += list.length;
    return total;
  }

  dispatchEvent(event: MockEvent): boolean {
    event.target = this;
    const path: any[] = [];
    const seen = new Set<any>();
    let node: any = this;
    while (node && !seen.has(node)) {
      seen.add(node);
      path.push(node);
      if (node._isShadowRoot) {
        node = node.host ?? null;
        continue;
      }
      node = node.parentNode ?? null;
    }
    event._path = path;

    const invoke = (target: any, capture: boolean): void => {
      event.currentTarget = target;
      if (!target || typeof target._listeners?.get !== 'function') return;
      const listeners = [...(target._listeners.get(event.type) ?? [])];
      for (const entry of listeners) {
        if (event._immediate) break;
        if (entry.capture !== capture) continue;
        entry.fn.call(target, event);
      }
      event.currentTarget = null;
    };

    // Capture phase (document/window -> target).
    for (let i = path.length - 1; i >= 0; i -= 1) {
      if (event._stopped) break;
      const target = path[i];
      if (!target || typeof target._listeners?.get !== 'function') continue;
      invoke(target, true);
    }

    // Target + bubble phase.
    if (!event._stopped) {
      for (let i = 0; i < path.length; i += 1) {
        if (i > 0 && !event.bubbles) break;
        if (event._stopped) break;
        const target = path[i];
        if (!target || typeof target._listeners?.get !== 'function') continue;
        invoke(target, false);
      }
    }

    event.currentTarget = null;
    return !event.defaultPrevented;
  }
}

interface MockStyle {
  cssText: string;
  setProperty(name: string, value: string): void;
  getPropertyValue(name: string): string;
  [key: string]: any;
}

function cssNameToCamel(name: string): string {
  return name.replace(/-([a-z])/g, (_match, letter: string) =>
    letter.toUpperCase(),
  );
}

function createMockStyle(): MockStyle {
  const customProperties: Record<string, string> = {};
  const style: any = {
    _cssText: '',
    setProperty(name: string, value: string): void {
      if (name.startsWith('--')) {
        customProperties[name] = value;
        return;
      }
      style[cssNameToCamel(name)] = value;
    },
    getPropertyValue(name: string): string {
      if (name.startsWith('--')) return customProperties[name] ?? '';
      return style[cssNameToCamel(name)] ?? '';
    },
  };

  const parseDeclarations = (text: string): void => {
    for (const part of text.split(';')) {
      const colon = part.indexOf(':');
      if (colon <= 0) continue;
      const rawName = part.slice(0, colon).trim();
      const value = part.slice(colon + 1).trim();
      if (rawName.length === 0) continue;
      if (rawName.startsWith('--')) {
        customProperties[rawName] = value;
      } else {
        style[cssNameToCamel(rawName)] = value;
      }
    }
  };

  Object.defineProperty(style, 'cssText', {
    get(): string {
      return style._cssText;
    },
    set(value: string): void {
      style._cssText = value;
      parseDeclarations(value);
    },
    configurable: true,
  });

  return style as MockStyle;
}

function makeCollection(nodes: any[]): any[] {
  const collection = nodes.slice();
  (collection as any).item = (index: number) => collection[index] ?? null;
  return collection;
}

function matchSingleSelector(el: any, selector: string): boolean {
  if (!el || !el._isMockElement) return false;
  let rest = selector.trim();
  if (rest.length === 0) return false;

  const tagMatch = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tagMatch !== null) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  while (rest.length > 0) {
    if (rest.startsWith('.')) {
      const match = /^\.([A-Za-z0-9_-]+)/.exec(rest);
      if (match === null) return false;
      if (!el.classList.contains(match[1])) return false;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (rest.startsWith('#')) {
      const match = /^#([A-Za-z0-9_-]+)/.exec(rest);
      if (match === null) return false;
      if (
        (el.getAttribute('id') ?? '') !== match[1] &&
        String(el.id ?? '') !== match[1]
      ) {
        return false;
      }
      rest = rest.slice(match[0].length);
      continue;
    }
    if (rest.startsWith('[')) {
      const match = /^\[([^\]]+)\]/.exec(rest);
      if (match === null) return false;
      const body = match[1];
      const equals = body.indexOf('=');
      if (equals === -1) {
        if (!el.hasAttribute(body.trim())) return false;
      } else {
        const name = body.slice(0, equals).trim();
        let value = body.slice(equals + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        if (el.getAttribute(name) !== value) return false;
      }
      rest = rest.slice(match[0].length);
      continue;
    }
    return false;
  }
  return true;
}

function matchesSelector(el: any, selector: string): boolean {
  if (!el || !el._isMockElement) return false;
  return selector
    .split(',')
    .some((part) => matchSingleSelector(el, part.trim()));
}

class MockNode extends MockEventTarget {
  ownerDocument: MockDocument | null;
  parentNode: MockNode | null = null;
  childNodes: MockNode[] = [];
  nodeType = 1;
  nodeName = '';
  _connectedState = false;
  _isMockElement = false;
  _isTextNode = false;
  _isFragment = false;
  _isShadowRoot = false;
  _isDocument = false;

  constructor(ownerDocument: MockDocument | null) {
    super();
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MockNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get children(): any[] {
    return makeCollection(
      this.childNodes.filter((node) => node._isMockElement),
    );
  }

  get childElementCount(): number {
    return this.childNodes.filter((node) => node._isMockElement).length;
  }

  get firstElementChild(): MockNode | null {
    return (
      this.childNodes.find((node) => node._isMockElement) ?? null
    );
  }

  get isConnected(): boolean {
    let node: any = this;
    const seen = new Set<any>();
    while (node && !seen.has(node)) {
      seen.add(node);
      if (node._isDocument) return true;
      if (node._isShadowRoot) {
        node = node.host ?? null;
        continue;
      }
      node = node.parentNode ?? null;
    }
    return false;
  }

  get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join('');
  }

  set textContent(value: string) {
    this.replaceChildren();
    if (value !== undefined && value !== null && value.length > 0) {
      this.appendChild(new MockTextNode(String(value), this.ownerDocument));
    }
  }

  appendChild<T extends MockNode>(child: T): T {
    if (child === null || child === undefined) return child;
    if ((child as any)._isFragment) {
      const items = [...child.childNodes];
      for (const item of items) this.appendChild(item);
      return child;
    }
    if (child.parentNode !== null && child.parentNode !== undefined) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    if (this.isConnected) setSubtreeConnected(child, true);
    return child;
  }

  removeChild<T extends MockNode>(child: T): T {
    const index = this.childNodes.indexOf(child);
    if (index < 0) return child;
    this.childNodes.splice(index, 1);
    child.parentNode = null;
    setSubtreeConnected(child, false);
    return child;
  }

  replaceChildren(...nodes: any[]): void {
    for (const child of [...this.childNodes]) this.removeChild(child);
    this.append(...nodes);
  }

  append(...nodes: any[]): void {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      if (typeof node === 'string') {
        this.appendChild(new MockTextNode(node, this.ownerDocument));
      } else {
        this.appendChild(node as MockNode);
      }
    }
  }

  prepend(...nodes: any[]): void {
    const additions = nodes.map((node) =>
      typeof node === 'string'
        ? new MockTextNode(node, this.ownerDocument)
        : (node as MockNode),
    );
    for (const node of additions) {
      node.parentNode = this;
    }
    this.childNodes.unshift(...additions);
    if (this.isConnected) {
      for (const node of additions) setSubtreeConnected(node, true);
    }
  }

  remove(): void {
    if (this.parentNode !== null) this.parentNode.removeChild(this);
  }

  contains(node: any): boolean {
    let current: any = node;
    const seen = new Set<any>();
    while (current && !seen.has(current)) {
      seen.add(current);
      if (current === this) return true;
      current = current.parentNode ?? null;
    }
    return false;
  }

  querySelectorAll(selector: string): any[] {
    const results: any[] = [];
    const visit = (node: MockNode): void => {
      for (const child of node.childNodes) {
        if (child._isMockElement && matchesSelector(child, selector)) {
          results.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector: string): any | null {
    const results = this.querySelectorAll(selector);
    return results[0] ?? null;
  }
}

function setSubtreeConnected(node: any, connected: boolean): void {
  if (!node) return;
  if (node._isMockElement) {
    if (connected) {
      if (!node._connectedState) {
        node._connectedState = true;
        if (typeof node.connectedCallback === 'function') {
          node.connectedCallback();
        }
      }
    } else if (node._connectedState) {
      node._connectedState = false;
      if (typeof node.disconnectedCallback === 'function') {
        node.disconnectedCallback();
      }
    }
  }
  for (const child of [...(node.childNodes ?? [])]) {
    setSubtreeConnected(child, connected);
  }
}

class MockTextNode extends MockNode {
  _isTextNode = true;
  _data: string;

  constructor(data: string, ownerDocument: MockDocument | null) {
    super(ownerDocument);
    this.nodeType = 3;
    this.nodeName = '#text';
    this._data = data;
  }

  override get textContent(): string {
    return this._data;
  }

  override set textContent(value: string) {
    this._data = String(value);
  }
}

class MockStyleSheet {
  cssText = '';
  replaceSync(cssText: string): void {
    this.cssText = cssText;
  }
}

class MockShadowRoot extends MockNode {
  _isShadowRoot = true;
  host: MockElement;
  activeElement: any = null;
  adoptedStyleSheets: any[] = [];
  mode: string;
  delegatesFocus: boolean;

  constructor(
    host: MockElement,
    init?: { mode?: string; delegatesFocus?: boolean },
  ) {
    super(host.ownerDocument ?? null);
    this.nodeType = 11;
    this.nodeName = '#shadow-root';
    this.host = host;
    this.mode = init?.mode ?? 'open';
    this.delegatesFocus = init?.delegatesFocus ?? false;
  }
}

class MockElement extends MockNode {
  _isMockElement = true;
  tagName: string;
  _attributes = new Map<string, string>();
  _classes = new Set<string>();
  style: MockStyle = createMockStyle();
  shadowRoot: MockShadowRoot | null = null;
  _rect: {
    left?: number;
    top?: number;
    width?: number;
    height?: number;
    x?: number;
    y?: number;
  } | null = null;
  _innerHTML: string | null = null;
  _dataset: any;
  offsetWidth = 0;
  offsetHeight = 0;
  scrollTop = 0;
  scrollLeft = 0;
  tabIndex = 0;
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection = 'none';
  isContentEditable = false;
  clientWidth = 1024;
  clientHeight = 768;
  autocomplete = '';

  constructor(tagName = '', ownerDocument?: MockDocument | null) {
    super(
      ownerDocument ??
        ((globalThis as unknown as { document?: MockDocument }).document ??
          null),
    );
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;

    const attributes = this._attributes;
    const self = this;
    this._dataset = new Proxy(
      {},
      {
        get(_target, property): any {
          if (typeof property !== 'string') return undefined;
          const attr =
            'data-' +
            property.replace(
              /[A-Z]/g,
              (letter) => `-${letter.toLowerCase()}`,
            );
          return attributes.has(attr) ? attributes.get(attr) : undefined;
        },
        set(_target, property, value): boolean {
          if (typeof property !== 'string') return false;
          const attr =
            'data-' +
            property.replace(
              /[A-Z]/g,
              (letter) => `-${letter.toLowerCase()}`,
            );
          self.setAttribute(attr, String(value));
          return true;
        },
        has(_target, property): boolean {
          if (typeof property !== 'string') return false;
          const attr =
            'data-' +
            property.replace(
              /[A-Z]/g,
              (letter) => `-${letter.toLowerCase()}`,
            );
          return attributes.has(attr);
        },
      },
    );
  }

  get dataset(): any {
    return this._dataset;
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }

  set id(value: string) {
    this.setAttribute('id', String(value));
  }

  get className(): string {
    return [...this._classes].join(' ');
  }

  set className(value: string) {
    this._classes.clear();
    for (const part of String(value).split(/\s+/)) {
      if (part.length > 0) this._classes.add(part);
    }
  }

  get classList() {
    const self = this;
    return {
      add(...names: string[]): void {
        for (const name of names) self._classes.add(name);
      },
      remove(...names: string[]): void {
        for (const name of names) self._classes.delete(name);
      },
      toggle(name: string, force?: boolean): boolean {
        if (force === undefined) {
          if (self._classes.has(name)) {
            self._classes.delete(name);
            return false;
          }
          self._classes.add(name);
          return true;
        }
        if (force) self._classes.add(name);
        else self._classes.delete(name);
        return force;
      },
      contains(name: string): boolean {
        return self._classes.has(name);
      },
      replace(oldName: string, newName: string): boolean {
        if (!self._classes.has(oldName)) return false;
        self._classes.delete(oldName);
        self._classes.add(newName);
        return true;
      },
      get value(): string {
        return self.className;
      },
    };
  }

  setAttribute(name: string, value: string): void {
    const key = String(name).toLowerCase();
    const oldValue = this._attributes.has(key)
      ? (this._attributes.get(key) as string)
      : null;
    const stringValue = String(value);
    this._attributes.set(key, stringValue);
    if (key === 'class') this.className = stringValue;
    this.notifyAttributeChanged(key, oldValue, stringValue);
  }

  getAttribute(name: string): string | null {
    const key = String(name).toLowerCase();
    return this._attributes.has(key)
      ? (this._attributes.get(key) as string)
      : null;
  }

  hasAttribute(name: string): boolean {
    return this._attributes.has(String(name).toLowerCase());
  }

  removeAttribute(name: string): void {
    const key = String(name).toLowerCase();
    const oldValue = this._attributes.has(key)
      ? (this._attributes.get(key) as string)
      : null;
    this._attributes.delete(key);
    if (key === 'class') this._classes.clear();
    if (oldValue !== null) {
      this.notifyAttributeChanged(key, oldValue, null);
    }
  }

  notifyAttributeChanged(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ): void {
    const observed = (this.constructor as any).observedAttributes;
    if (Array.isArray(observed) && !observed.includes(name)) return;
    if (typeof (this as any).attributeChangedCallback === 'function') {
      (this as any).attributeChangedCallback(name, oldValue, newValue);
    }
  }

  attachShadow(init?: {
    mode?: string;
    delegatesFocus?: boolean;
  }): MockShadowRoot {
    if (this.shadowRoot === null) {
      this.shadowRoot = new MockShadowRoot(this, init);
    }
    return this.shadowRoot;
  }

  focus(_options?: unknown): void {
    const document = this.ownerDocument;
    if (document === null) return;
    let parent: any = this.parentNode;
    let shadowRoot: MockShadowRoot | null = null;
    while (parent) {
      if (parent._isShadowRoot) {
        shadowRoot = parent;
        break;
      }
      parent = parent.parentNode ?? null;
    }
    if (shadowRoot !== null) {
      shadowRoot.activeElement = this;
      document.activeElement = shadowRoot.host;
    } else {
      document.activeElement = this;
    }
  }

  blur(): void {
    const document = this.ownerDocument;
    if (document === null) return;
    let parent: any = this.parentNode;
    let shadowRoot: MockShadowRoot | null = null;
    while (parent) {
      if (parent._isShadowRoot) {
        shadowRoot = parent;
        break;
      }
      parent = parent.parentNode ?? null;
    }
    if (shadowRoot !== null) {
      if (shadowRoot.activeElement === this) shadowRoot.activeElement = null;
      if (document.activeElement === shadowRoot.host) {
        document.activeElement = null;
      }
    } else if (document.activeElement === this) {
      document.activeElement = null;
    }
  }

  select(): void {
    const text = String(this.value ?? '');
    this.selectionStart = 0;
    this.selectionEnd = text.length;
  }

  setSelectionRange(
    start: number,
    end: number,
    direction = 'none',
  ): void {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.selectionDirection = direction;
  }

  getBoundingClientRect(): any {
    let left = 0;
    let top = 0;
    let width = 0;
    let height = 0;
    if (this._rect !== null) {
      left = this._rect.left ?? this._rect.x ?? 0;
      top = this._rect.top ?? this._rect.y ?? 0;
      width = this._rect.width ?? 0;
      height = this._rect.height ?? 0;
    } else {
      width = this.offsetWidth ?? 0;
      height = this.offsetHeight ?? 0;
    }
    return {
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON() {
        return this;
      },
    };
  }

  get innerHTML(): string {
    return this._innerHTML ?? '';
  }

  set innerHTML(value: string) {
    this._innerHTML = String(value);
    this.replaceChildren();
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector);
  }

  closest(selector: string): MockElement | null {
    let node: any = this;
    const seen = new Set<any>();
    while (node && !seen.has(node)) {
      seen.add(node);
      if (node._isMockElement && matchesSelector(node, selector)) {
        return node;
      }
      if (node._isShadowRoot) {
        node = node.host ?? null;
        continue;
      }
      node = node.parentNode ?? null;
    }
    return null;
  }

  scrollIntoView(): void {}

  getContext(): null {
    return null;
  }

  setPointerCapture(): void {}
  releasePointerCapture(): void {}
}

class MockDocument extends MockNode {
  _isDocument = true;
  documentElement: MockElement;
  head: MockElement;
  body: MockElement;
  defaultView: MockWindow | null = null;
  activeElement: any = null;

  constructor() {
    super(null);
    this.nodeType = 9;
    this.nodeName = '#document';
    this.documentElement = this.createElement('html');
    this.head = this.createElement('head');
    this.body = this.createElement('body');
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.documentElement.clientWidth = 1024;
    this.documentElement.clientHeight = 768;
  }

  createElement(tagName: string): MockElement {
    const el = new MockElement(tagName, this);
    const tag = tagName.toLowerCase();
    el.hidden = false;
    el.disabled = false;
    el.readOnly = false;
    el.spellcheck = true;
    el.type = '';
    el.value = '';
    el.placeholder = '';
    el.title = '';
    el.offsetWidth = 0;
    el.offsetHeight = 0;
    if (tag === 'input') {
      el.type = 'text';
      el.selectionStart = 0;
      el.selectionEnd = 0;
    } else if (tag === 'textarea') {
      el.selectionStart = 0;
      el.selectionEnd = 0;
    }
    return el;
  }

  createElementNS(_namespace: string, qualifiedName: string): MockElement {
    return this.createElement(qualifiedName);
  }

  createTextNode(data: string): MockTextNode {
    return new MockTextNode(data, this);
  }

  createDocumentFragment(): MockDocumentFragment {
    return new MockDocumentFragment(this);
  }
}

class MockDocumentFragment extends MockNode {
  _isFragment = true;

  constructor(ownerDocument: MockDocument | null) {
    super(ownerDocument);
    this.nodeType = 11;
    this.nodeName = '#document-fragment';
  }
}

class MockWindow extends MockEventTarget {
  document: MockDocument;
  innerWidth = 1024;
  innerHeight = 768;
  open = vi.fn();

  constructor(document: MockDocument) {
    super();
    this.document = document;
  }
}

type ClipboardWriteText = (text: string) => Promise<void>;

let doc: MockDocument;
let win: MockWindow;
let clipboardWriteText = vi.fn<ClipboardWriteText>();

function installDomGlobals(): void {
  doc = new MockDocument();
  win = new MockWindow(doc);
  doc.defaultView = win;
  clipboardWriteText = vi.fn<ClipboardWriteText>(() => Promise.resolve());
  installGlobal('document', doc);
  installGlobal('window', win);
  installGlobal('Event', MockEvent);
  installGlobal('CustomEvent', MockCustomEvent);
  installGlobal('Node', MockNode);
  installGlobal('Element', MockElement);
  installGlobal('HTMLElement', MockElement);
  installGlobal('HTMLButtonElement', MockElement);
  installGlobal('HTMLInputElement', MockElement);
  installGlobal('HTMLTextAreaElement', MockElement);
  installGlobal('HTMLSpanElement', MockElement);
  installGlobal('HTMLDivElement', MockElement);
  installGlobal('HTMLPreElement', MockElement);
  installGlobal('SVGElement', MockElement);
  installGlobal('SVGSVGElement', MockElement);
  installGlobal('DocumentFragment', MockDocumentFragment);
  installGlobal('CSSStyleSheet', MockStyleSheet);
  installGlobal('navigator', {
    clipboard: { writeText: clipboardWriteText },
  });
}

// Dynamically loaded modules (evaluated after mock DOM globals exist).
let widgetsMod: typeof import('../src/schema/widgets.js');
let controlsMod: typeof import('@typetree/ui-shell/controls');
let modulesLoaded = false;

async function loadModules(): Promise<void> {
  if (modulesLoaded) return;
  const [widgets, controls] = await Promise.all([
    import('../src/schema/widgets.js'),
    import('@typetree/ui-shell/controls'),
  ]);
  widgetsMod = widgets;
  controlsMod = controls;
  modulesLoaded = true;
}

beforeEach(async () => {
  installDomGlobals();
  await loadModules();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const key of GLOBAL_KEYS) restoreGlobal(key);
});

// ---------------------------------------------------------------------------
// Shared event, portal, and DocStore helpers
// ---------------------------------------------------------------------------

function fire(
  target: any,
  type: string,
  props: Record<string, unknown> = {},
  init: {
    bubbles?: boolean;
    cancelable?: boolean;
    composed?: boolean;
  } = {},
): MockEvent {
  const event = new MockEvent(type, {
    bubbles: init.bubbles ?? true,
    cancelable: init.cancelable ?? true,
    composed: init.composed ?? true,
  });
  Object.assign(event, props);
  target.dispatchEvent(event);
  return event;
}

function keyEventInit(
  key: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    key,
    code: key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...extra,
  };
}

function dispatchStackKey(stack: FocusStack, key: string): boolean {
  return stack.dispatchKey(keyEventInit(key) as any);
}

function find(root: any, selector: string): any {
  const el = root.querySelector(selector);
  if (el === null || el === undefined) {
    throw new Error(`Element not found for selector: ${selector}`);
  }
  return el;
}

function findAll(root: any, selector: string): any[] {
  return root.querySelectorAll(selector);
}

function createPortalHarness(): {
  stack: FocusStack;
  portal: OverlayPortalManager;
} {
  const stack = new FocusStack();
  const portal = controlsMod.createOverlayPortalManager(
    stack,
    doc as any,
  );
  return { stack, portal };
}

type WidgetsModule = typeof import('../src/schema/widgets.js');
type AtomicSlots = ReturnType<WidgetsModule['createJsonAtomicWidgetSlots']>;
type AtomicSlotDescriptor = NonNullable<ReturnType<AtomicSlots['get']>>;
type WidgetElement = Parameters<AtomicSlotDescriptor['mount']>[0];

interface WidgetHarness {
  readonly callbacks: JsonWidgetCallbacks;
  readonly slots: AtomicSlots;
  readonly commits: Array<{ readonly nodeId: NodeId; readonly value: unknown }>;
  readonly openUrls: Array<{ readonly url: string; readonly nodeId: NodeId }>;
  readonly openMultiline: NodeId[];
  readonly selectedNodes: NodeId[];
  readonly editedNodes: NodeId[];
}

interface WidgetHarnessOptions {
  readonly portal?: OverlayPortalManager;
  readonly getDocumentColors?: () => readonly string[];
  readonly subscribeCamera?: (cb: () => void) => () => void;
  readonly isNodeArmed?: (nodeId: NodeId) => boolean;
  readonly restoreFocusEl?: () => HTMLElement | null;
  readonly onEditNode?: (nodeId: NodeId) => void;
  readonly onSelectNode?: (nodeId: NodeId) => void;
}

function createWidgetHarness(
  evaluatedByNode: ReadonlyMap<NodeId, EvaluatedJsonType>,
  options: WidgetHarnessOptions = {},
): WidgetHarness {
  const commits: Array<{ readonly nodeId: NodeId; readonly value: unknown }> =
    [];
  const openUrls: Array<{ readonly url: string; readonly nodeId: NodeId }> =
    [];
  const openMultiline: NodeId[] = [];
  const selectedNodes: NodeId[] = [];
  const editedNodes: NodeId[] = [];
  const callbacks: JsonWidgetCallbacks = {
    onCommitScalar(nodeId, nextValue) {
      commits.push({ nodeId, value: nextValue });
    },
    onSelectNode(nodeId) {
      selectedNodes.push(nodeId);
      options.onSelectNode?.(nodeId);
    },
    onEditNode(nodeId) {
      editedNodes.push(nodeId);
      options.onEditNode?.(nodeId);
    },
    onOpenUrl(url, nodeId) {
      openUrls.push({ url, nodeId });
    },
    onOpenMultiline(nodeId) {
      openMultiline.push(nodeId);
    },
    getEvaluatedType(_reader, nodeId) {
      return evaluatedByNode.get(nodeId) ?? null;
    },
    ...(options.portal !== undefined ? { portal: options.portal } : {}),
    ...(options.getDocumentColors !== undefined
      ? { getDocumentColors: options.getDocumentColors }
      : {}),
    ...(options.subscribeCamera !== undefined
      ? { subscribeCamera: options.subscribeCamera }
      : {}),
    ...(options.isNodeArmed !== undefined
      ? { isNodeArmed: options.isNodeArmed }
      : {}),
    ...(options.restoreFocusEl !== undefined
      ? { restoreFocusEl: options.restoreFocusEl }
      : {}),
  };
  const slots = widgetsMod.createJsonAtomicWidgetSlots(callbacks);
  return {
    callbacks,
    slots,
    commits,
    openUrls,
    openMultiline,
    selectedNodes,
    editedNodes,
  };
}

function asWidgetElement(el: MockElement): WidgetElement {
  return el as unknown as WidgetElement;
}

function requireSlot(slots: AtomicSlots, key: string): AtomicSlotDescriptor {
  const descriptor = slots.get(key);
  if (descriptor === undefined) {
    throw new Error(`Missing widget slot descriptor ${key}`);
  }
  return descriptor;
}

function mountWidget(
  descriptor: AtomicSlotDescriptor,
  nodeId: NodeId,
  reader: DocReader,
  ownerDocument: MockDocument = doc,
): MockElement {
  const slot = ownerDocument.createElement('div');
  ownerDocument.body.appendChild(slot);
  descriptor.mount(asWidgetElement(slot), nodeId, reader);
  return slot;
}

function unmountWidget(
  descriptor: AtomicSlotDescriptor,
  slot: MockElement,
): void {
  descriptor.unmount(asWidgetElement(slot));
}

function assertStopsPropagation(
  target: MockElement,
  type: string,
  props: Record<string, unknown> = {},
): MockEvent {
  const ancestor = target.parentNode as MockElement | null;
  let ancestorCalled = false;
  const listener = (): void => {
    ancestorCalled = true;
  };
  ancestor?.addEventListener(type, listener);
  const event = fire(target, type, props);
  ancestor?.removeEventListener(type, listener);
  expect(ancestorCalled, `${type} must not bubble to ancestor`).toBe(false);
  expect(event.propagationStopped).toBe(true);
  return event;
}

const PROPAGATION_TYPES = [
  'pointerdown',
  'mousedown',
  'click',
  'dblclick',
] as const;

// ---------------------------------------------------------------------------
// Self-contained JSON DocStore builder
// ---------------------------------------------------------------------------

const UTF8_ENCODER = new TextEncoder();

interface JsonStoreBuildContext {
  readonly builder: TapeBuilder;
  readonly keys: KeyInternTable;
  readonly parts: string[];
  byteOffset: number;
}

function appendSource(ctx: JsonStoreBuildContext, text: string): void {
  ctx.parts.push(text);
  ctx.byteOffset += UTF8_ENCODER.encode(text).byteLength;
}

function buildJsonScalarNode(
  ctx: JsonStoreBuildContext,
  subKind: ScalarSubKindType,
  raw: string,
): NodeId {
  const start = ctx.byteOffset;
  appendSource(ctx, raw);
  return ctx.builder.addScalar(subKind, start, ctx.byteOffset);
}

function buildJsonNode(ctx: JsonStoreBuildContext, value: unknown): NodeId {
  if (value === null || value === undefined) {
    return buildJsonScalarNode(ctx, ScalarSubKind.Null, 'null');
  }
  if (typeof value === 'boolean') {
    return buildJsonScalarNode(
      ctx,
      value ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
      value ? 'true' : 'false',
    );
  }
  if (typeof value === 'bigint') {
    return buildJsonScalarNode(ctx, ScalarSubKind.BigInt, value.toString());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return buildJsonScalarNode(ctx, ScalarSubKind.Null, 'null');
    }
    const raw = JSON.stringify(value) ?? String(value);
    return buildJsonScalarNode(ctx, ScalarSubKind.Number, raw);
  }
  if (typeof value === 'string') {
    return buildJsonScalarNode(
      ctx,
      ScalarSubKind.String,
      encodeJsonStringLiteral(value),
    );
  }
  if (Array.isArray(value)) {
    const start = ctx.byteOffset;
    const arrayId = ctx.builder.addContainer(
      NodeKind.Sequence,
      start,
      start,
    );
    appendSource(ctx, '[');
    for (let i = 0; i < value.length; i += 1) {
      if (i > 0) appendSource(ctx, ',');
      const childId = buildJsonNode(ctx, value[i]);
      ctx.builder.appendChild(arrayId, childId);
    }
    appendSource(ctx, ']');
    ctx.builder.setSpan(arrayId, start, ctx.byteOffset);
    return arrayId;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const start = ctx.byteOffset;
    const mappingId = ctx.builder.addContainer(
      NodeKind.Mapping,
      start,
      start,
    );
    appendSource(ctx, '{');
    const propKeys = Object.keys(record);
    for (let i = 0; i < propKeys.length; i += 1) {
      const key = propKeys[i];
      if (key === undefined) continue;
      if (i > 0) appendSource(ctx, ',');
      const keyStart = ctx.byteOffset;
      appendSource(ctx, encodeJsonStringLiteral(key));
      const keyEnd = ctx.byteOffset;
      const keyNodeId = ctx.builder.addKey(
        ctx.keys.intern(key),
        keyStart,
        keyEnd,
      );
      ctx.builder.appendChild(mappingId, keyNodeId);
      appendSource(ctx, ':');
      const valueNodeId = buildJsonNode(ctx, record[key]);
      ctx.builder.appendChild(mappingId, valueNodeId);
    }
    appendSource(ctx, '}');
    ctx.builder.setSpan(mappingId, start, ctx.byteOffset);
    return mappingId;
  }
  return buildJsonScalarNode(ctx, ScalarSubKind.Null, 'null');
}

function createJsonDocStore(value: unknown): DocStore {
  const builder = new TapeBuilder(64);
  const keys = new KeyInternTable();
  const ctx: JsonStoreBuildContext = {
    builder,
    keys,
    parts: [],
    byteOffset: 0,
  };
  const rootId = buildJsonNode(ctx, value);
  const finished = builder.finish(rootId);
  const sourceBytes = UTF8_ENCODER.encode(ctx.parts.join(''));
  return DocStore.fromTape(
    finished.tape,
    finished.rootId,
    sourceBytes,
    keys,
  );
}

function findNodeAt(reader: DocReader, pointer: string): NodeId {
  const segments = pointer.split('/').filter((part) => part.length > 0);
  let current = reader.rootId;
  for (const segment of segments) {
    if (reader.kind(current) !== NodeKind.Mapping) {
      throw new Error(
        `Cannot resolve ${pointer}: node is not a mapping at ${segment}`,
      );
    }
    const pair = mappingPairsOf(reader, current).find(
      (candidate) => candidate.key === segment,
    );
    if (pair === undefined) {
      throw new Error(`Test fixture has no node at pointer ${pointer}`);
    }
    current = pair.valueId;
  }
  if (current === NONE_ID) {
    throw new Error(`Test fixture has no node at pointer ${pointer}`);
  }
  return current;
}

function makeEvaluated(
  pointer: string,
  extra: Partial<Omit<EvaluatedJsonType, 'pointer'>> = {},
): EvaluatedJsonType {
  return { ...extra, pointer, types: extra.types ?? ['string'] };
}

function setScalar(
  store: DocStore,
  nodeId: NodeId,
  rawValue: string,
  subKind: ScalarSubKindType,
): void {
  const step: Step = {
    type: 'SetScalar',
    nodeId,
    value: rawValue,
    subKind,
  };
  store.dispatch({ steps: [step], label: 'test scalar update' });
}

function requireOptionRow(panel: any, label: string): any {
  const rows = findAll(panel, '.tt-combo-row');
  const row = rows.find((candidate: any) => candidate.textContent === label);
  if (row === undefined) {
    throw new Error(
      `Combobox option row not found for label ${JSON.stringify(label)}`,
    );
  }
  return row;
}

function collectElements(node: MockNode, out: MockElement[]): void {
  for (const child of node.childNodes) {
    if (child._isMockElement) out.push(child as MockElement);
    collectElements(child, out);
  }
}

// ---------------------------------------------------------------------------
// 1. Zero Native Controls Audit (Source + Runtime DOM)
// ---------------------------------------------------------------------------

describe('JSON widgets zero native controls audit', () => {
  it('keeps widgets.ts free of native select/option and forbidden input type literals', () => {
    const source = readFileSync(
      new URL('../src/schema/widgets.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toContain("createElement('select')");
    expect(source).not.toContain('createElement("select")');
    expect(source).not.toContain("createElement('option')");
    expect(source).not.toContain('createElement("option")');
    expect(source.toLowerCase()).not.toContain('<select');
    expect(source.toLowerCase()).not.toContain('<option');
    expect(source).not.toContain('type="color"');
    expect(source).not.toContain('type="date"');
    expect(source).not.toContain('type="datetime-local"');
    expect(source).not.toContain('type="range"');
    expect(source).not.toMatch(
      /type\s*=\s*["'](?:color|date|datetime-local|range)["']/i,
    );
  });

  it('mounts all 6 widgets, opens Enum/Color/DateTime popovers, and renders zero SELECT/OPTION/forbidden INPUT in the live DOM', () => {
    const store = createJsonDocStore({
      mode: 'alpha',
      color: '#4f9cf9cc',
      stamp: '2026-12-20T14:32:08Z',
      count: 25,
      url: 'https://example.com/docs',
      notes: 'line one\nline two',
    });
    const reader = store.reader;
    const modeId = findNodeAt(reader, '/mode');
    const colorId = findNodeAt(reader, '/color');
    const stampId = findNodeAt(reader, '/stamp');
    const countId = findNodeAt(reader, '/count');
    const urlId = findNodeAt(reader, '/url');
    const notesId = findNodeAt(reader, '/notes');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        modeId,
        makeEvaluated('/mode', {
          types: ['string'],
          enumValues: ['alpha', 'beta'],
        }),
      ],
      [colorId, makeEvaluated('/color', { format: 'color' })],
      [
        stampId,
        makeEvaluated('/stamp', {
          format: 'date-time',
          uiHint: { widget: 'date-time' },
        }),
      ],
      [
        countId,
        makeEvaluated('/count', {
          types: ['number'],
          minimum: 0,
          maximum: 100,
          uiHint: { widget: 'slider' },
        }),
      ],
      [urlId, makeEvaluated('/url', { format: 'uri' })],
      [notesId, makeEvaluated('/notes', { uiHint: { widget: 'multiline' } })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const slots = harness.slots;

    const enumSlot = mountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_ENUM),
      modeId,
      reader,
    );
    const colorSlot = mountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_COLOR),
      colorId,
      reader,
    );
    const datetimeSlot = mountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_DATETIME),
      stampId,
      reader,
    );
    const sliderSlot = mountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_SLIDER),
      countId,
      reader,
    );
    const urlSlot = mountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_URL),
      urlId,
      reader,
    );
    const multilineSlot = mountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_MULTILINE),
      notesId,
      reader,
    );

    fire(find(enumSlot, '.tt-json-widget-enum'), 'click');
    fire(find(colorSlot, '.tt-json-color-trigger'), 'click');
    fire(find(datetimeSlot, '.tt-json-widget-datetime'), 'click');

    const portalRoot = find(doc.body, '.tt-portal-root');
    expect(findAll(portalRoot, '.tt-portal-panel').length).toBeGreaterThanOrEqual(
      3,
    );

    const descendants: MockElement[] = [];
    collectElements(doc.body, descendants);
    collectElements(portalRoot, descendants);

    expect(descendants.filter((el) => el.tagName === 'SELECT')).toHaveLength(0);
    expect(descendants.filter((el) => el.tagName === 'OPTION')).toHaveLength(0);

    const forbiddenTypes = new Set([
      'color',
      'date',
      'datetime-local',
      'range',
    ]);
    const forbiddenInputs = descendants.filter((el) => {
      if (el.tagName !== 'INPUT') return false;
      const type = (el.getAttribute('type') ?? el.type ?? '').toLowerCase();
      return forbiddenTypes.has(type);
    });
    expect(forbiddenInputs).toHaveLength(0);

    unmountWidget(requireSlot(slots, widgetsMod.JSON_WIDGET_ENUM), enumSlot);
    unmountWidget(requireSlot(slots, widgetsMod.JSON_WIDGET_COLOR), colorSlot);
    unmountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_DATETIME),
      datetimeSlot,
    );
    unmountWidget(requireSlot(slots, widgetsMod.JSON_WIDGET_SLIDER), sliderSlot);
    unmountWidget(requireSlot(slots, widgetsMod.JSON_WIDGET_URL), urlSlot);
    unmountWidget(
      requireSlot(slots, widgetsMod.JSON_WIDGET_MULTILINE),
      multilineSlot,
    );
    portal.dispose();
    stack.clear();
  });
});

// ---------------------------------------------------------------------------
// 2. Enum Trigger Chip (JSON_WIDGET_ENUM) — Real openComboboxPopover
// ---------------------------------------------------------------------------

describe('enum trigger chip (JSON_WIDGET_ENUM)', () => {
  it('mounts combobox button with label + chevron SVG and commits exact JS types from real option rows', () => {
    const store = createJsonDocStore({ choice: 'alpha' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['alpha', 7, true, null],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, nodeId, reader);

    const trigger = find(slot, '.tt-json-widget-enum');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.getAttribute('role')).toBe('combobox');
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    const label = find(trigger, '.tt-json-enum-label');
    expect(label.textContent).toBe('alpha');
    const chevron = find(trigger, '.tt-json-enum-chevron');
    expect(chevron.getAttribute('data-icon')).toBe('chevron-down');
    expect(chevron.innerHTML).toContain('<svg');

    const portalRoot = () => find(doc.body, '.tt-portal-root');
    const openAndPick = (optionLabel: string): void => {
      fire(trigger, 'click');
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const panel = find(portalRoot(), '.tt-portal-panel');
      expect(panel.getAttribute('data-tt-combobox')).toBe('true');
      const row = requireOptionRow(panel, optionLabel);
      fire(row, 'click');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);
    };

    openAndPick('alpha');
    openAndPick('7');
    openAndPick('true');
    openAndPick('null');

    expect(harness.commits).toEqual([
      { nodeId, value: 'alpha' },
      { nodeId, value: 7 },
      { nodeId, value: true },
      { nodeId, value: null },
    ]);
    expect(typeof harness.commits[1]?.value).toBe('number');
    expect(typeof harness.commits[2]?.value).toBe('boolean');
    expect(harness.commits[3]?.value).toBeNull();

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('opens via keyboard (Enter, Space, ArrowDown) and closes with Escape without committing', () => {
    const store = createJsonDocStore({ choice: 'a' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');
    const portalRoot = () => find(doc.body, '.tt-portal-root');

    for (const key of ['Enter', ' ', 'ArrowDown']) {
      fire(trigger, 'keydown', keyEventInit(key));
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(1);
      expect(dispatchStackKey(stack, 'Escape')).toBe(true);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);
    }

    // Trigger-level keydown Escape also closes without committing.
    fire(trigger, 'keydown', keyEventInit('Enter'));
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const escapeEvent = fire(
      trigger,
      'keydown',
      keyEventInit('Escape'),
    );
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);
    expect(harness.commits).toHaveLength(0);

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('marks invalid current values on the trigger and in the combobox row', () => {
    const store = createJsonDocStore({ choice: 'zzz' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');
    expect(trigger.getAttribute('data-invalid')).toBe('true');
    expect(find(trigger, '.tt-json-enum-label').textContent).toBe('zzz');

    fire(trigger, 'click');
    const panel = find(find(doc.body, '.tt-portal-root'), '.tt-portal-panel');
    const invalidRow = requireOptionRow(panel, 'zzz');
    expect(invalidRow.getAttribute('data-invalid')).toBe('true');
    const invalidMarker = find(invalidRow, '.tt-combo-invalid');
    expect(invalidMarker.getAttribute('data-invalid')).toBe('true');
    expect(invalidMarker.getAttribute('title')).toBe('Invalid current value');
    expect(findAll(invalidRow, 'svg').length).toBeGreaterThanOrEqual(1);

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('shows .tt-combo-search only when options.length > 6', () => {
    const store = createJsonDocStore({ six: 1, seven: 1 });
    const reader = store.reader;
    const sixId = findNodeAt(reader, '/six');
    const sevenId = findNodeAt(reader, '/seven');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        sixId,
        makeEvaluated('/six', {
          types: ['number'],
          enumValues: [1, 2, 3, 4, 5, 6],
        }),
      ],
      [
        sevenId,
        makeEvaluated('/seven', {
          types: ['number'],
          enumValues: [1, 2, 3, 4, 5, 6, 7],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);

    const sixSlot = mountWidget(descriptor, sixId, reader);
    const sixTrigger = find(sixSlot, '.tt-json-widget-enum');
    fire(sixTrigger, 'click');
    let panel = find(find(doc.body, '.tt-portal-root'), '.tt-portal-panel');
    expect(findAll(panel, '.tt-combo-row')).toHaveLength(6);
    expect(panel.querySelector('.tt-combo-search')).toBeNull();
    expect(dispatchStackKey(stack, 'Escape')).toBe(true);

    const sevenSlot = mountWidget(descriptor, sevenId, reader);
    const sevenTrigger = find(sevenSlot, '.tt-json-widget-enum');
    fire(sevenTrigger, 'click');
    panel = find(find(doc.body, '.tt-portal-root'), '.tt-portal-panel');
    expect(findAll(panel, '.tt-combo-row')).toHaveLength(7);
    const search = find(panel, '.tt-combo-search');
    expect(search.getAttribute('type')).toBe('text');
    expect(search.getAttribute('data-tt-text-input')).toBe('true');

    search.value = '7';
    fire(search, 'input');
    expect(findAll(panel, '.tt-combo-row')).toHaveLength(1);
    expect(requireOptionRow(panel, '7')).toBeDefined();

    unmountWidget(descriptor, sixSlot);
    unmountWidget(descriptor, sevenSlot);
    portal.dispose();
    stack.clear();
  });

  it('dismisses the open popover when subscribeCamera fires', () => {
    const store = createJsonDocStore({ choice: 'a' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
    ]);
    let cameraCallback: (() => void) | null = null;
    const unsubscribe = vi.fn();
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, {
      portal,
      subscribeCamera(cb) {
        cameraCallback = cb;
        return unsubscribe;
      },
    });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');

    fire(trigger, 'click');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(cameraCallback).not.toBeNull();
    expect(findAll(doc.body, '[data-portal-id]').length).toBeGreaterThan(0);

    cameraCallback?.();

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    const portalRoot = find(doc.body, '.tt-portal-root');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(0);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(harness.commits).toHaveLength(0);

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('closes portal panel and handle on unmount, and closes old popover when recycling to another node', () => {
    const store = createJsonDocStore({ first: 'one', second: 'two' });
    const reader = store.reader;
    const firstId = findNodeAt(reader, '/first');
    const secondId = findNodeAt(reader, '/second');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        firstId,
        makeEvaluated('/first', {
          types: ['string'],
          enumValues: ['one', 'two'],
        }),
      ],
      [
        secondId,
        makeEvaluated('/second', {
          types: ['string'],
          enumValues: ['one', 'two'],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const openSpy = vi.spyOn(portal, 'open');
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, firstId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');

    fire(trigger, 'click');
    const firstOpen = openSpy.mock.results[0] as
      | { value?: { isOpen?: boolean } }
      | undefined;
    const handle = firstOpen?.value;
    expect(handle?.isOpen).toBe(true);
    expect(
      findAll(find(doc.body, '.tt-portal-root'), '.tt-portal-panel'),
    ).toHaveLength(1);

    unmountWidget(descriptor, slot);
    expect(handle?.isOpen).toBe(false);
    expect(slot.children).toHaveLength(0);
    const portalRoot = find(doc.body, '.tt-portal-root');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(0);
    expect(findAll(portalRoot, '[data-portal-backdrop]')).toHaveLength(0);

    // Recycling to another node closes the previous popover and resets aria.
    const recycleSlot = mountWidget(descriptor, firstId, reader);
    const recycleTrigger = find(recycleSlot, '.tt-json-widget-enum');
    fire(recycleTrigger, 'click');
    expect(recycleTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(1);

    descriptor.update(asWidgetElement(recycleSlot), secondId, reader);
    expect(recycleTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(0);
    expect(find(recycleTrigger, '.tt-json-enum-label').textContent).toBe('two');

    unmountWidget(descriptor, recycleSlot);
    portal.dispose();
    stack.clear();
  });

  it('fast-path updates leave existing DOM nodes and text nodes untouched', () => {
    const store = createJsonDocStore({ choice: 'alpha' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['alpha', 'beta'],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');
    const label = find(trigger, '.tt-json-enum-label');
    const textNode = label.firstChild;
    expect(textNode).not.toBeNull();

    descriptor.update(asWidgetElement(slot), nodeId, reader);
    descriptor.update(asWidgetElement(slot), nodeId, reader);

    expect(slot.firstChild).toBe(trigger);
    expect(find(slot, '.tt-json-widget-enum')).toBe(trigger);
    expect(find(trigger, '.tt-json-enum-label')).toBe(label);
    expect(label.firstChild).toBe(textNode);
    expect(label.textContent).toBe('alpha');

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('stops propagation on pointerdown, mousedown, click, and dblclick', () => {
    const store = createJsonDocStore({ choice: 'a' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');

    for (const type of PROPAGATION_TYPES) {
      assertStopsPropagation(trigger, type);
    }

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });
});

// ---------------------------------------------------------------------------
// 3. Color Chip (JSON_WIDGET_COLOR) — Real openColorPickerPopover
// ---------------------------------------------------------------------------

describe('color chip (JSON_WIDGET_COLOR)', () => {
  it('mounts swatch frame/checkerboard, label, and copy button while preserving 8-digit hex, rgba alpha, and oklch raw values', () => {
    const store = createJsonDocStore({
      hex8: '#4f9cf9cc',
      rgba: 'rgba(79, 156, 249, 0.5)',
      oklch: 'oklch(0.68 0.14 240)',
    });
    const reader = store.reader;
    const hexId = findNodeAt(reader, '/hex8');
    const rgbaId = findNodeAt(reader, '/rgba');
    const oklchId = findNodeAt(reader, '/oklch');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [hexId, makeEvaluated('/hex8', { format: 'color' })],
      [rgbaId, makeEvaluated('/rgba', { format: 'color' })],
      [oklchId, makeEvaluated('/oklch', { format: 'color' })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_COLOR);

    const cases: Array<[NodeId, string]> = [
      [hexId, '#4f9cf9cc'],
      [rgbaId, 'rgba(79, 156, 249, 0.5)'],
      [oklchId, 'oklch(0.68 0.14 240)'],
    ];
    const slots: MockElement[] = [];
    for (const [nodeId, raw] of cases) {
      const slot = mountWidget(descriptor, nodeId, reader);
      slots.push(slot);
      const root = find(slot, '.tt-json-widget-color');
      expect(root.className).toContain('tt-json-widget-color');
      const trigger = find(root, '.tt-json-color-trigger');
      expect(trigger.tagName).toBe('BUTTON');
      expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');

      const frame = find(trigger, '.tt-json-color-swatch-frame');
      expect(frame.style.width).toBe('12px');
      expect(frame.style.height).toBe('12px');
      expect(frame.style.background).toContain('repeating-conic-gradient');
      const swatch = find(frame, '.tt-json-color-swatch');
      expect(swatch.style.backgroundColor).toBe(raw);
      const label = find(trigger, '.tt-json-color-label');
      expect(label.textContent).toBe(raw);

      const copy = find(root, '.tt-json-widget-copy');
      expect(copy.className).toContain('tt-json-color-copy');
      expect(copy.getAttribute('aria-label')).toBe('Copy color');
      const copyIcon = find(copy, '.tt-json-widget-copy-icon');
      expect(copyIcon.getAttribute('data-icon')).toBe('copy');
    }

    for (const slot of slots) unmountWidget(descriptor, slot);
  });

  it('opens real color popover with document swatches, previews live without committing, and restores on Cancel/Escape', () => {
    const store = createJsonDocStore({ color: '#4f9cf9cc' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/color');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/color', { format: 'color' })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, {
      portal,
      getDocumentColors: () => ['#ff0000', 'oklch(0.5 0.1 200)'],
    });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_COLOR);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-color-trigger');
    const swatch = find(slot, '.tt-json-color-swatch');
    const label = find(slot, '.tt-json-color-label');
    const portalRoot = () => find(doc.body, '.tt-portal-root');

    fire(trigger, 'click');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const panel = find(portalRoot(), '.tt-portal-panel');
    const container = find(panel, '[data-tt-color-popover="true"]');
    expect(container).not.toBeNull();

    const documentRow = find(container, '[data-swatch-row="document"]');
    expect(documentRow.hidden).toBe(false);
    const documentSwatches = findAll(documentRow, '.swatch');
    expect(documentSwatches).toHaveLength(2);
    expect(documentSwatches[0]?.getAttribute('title')).toBe('#ff0000');
    expect(documentSwatches[1]?.getAttribute('title')).toBe(
      'oklch(0.5 0.1 200)',
    );

    const hexInput = find(container, '[data-channel="hex"]');
    expect(hexInput.value).toBe('#4f9cf9cc');
    hexInput.value = '#ff000080';
    fire(hexInput, 'input');
    expect(label.textContent).toBe('#ff000080');
    expect(swatch.style.backgroundColor).toBe('#ff000080');
    expect(harness.commits).toHaveLength(0);

    // Cancel restores the exact original raw value and never commits.
    const cancelButton = findAll(container, '.action').find(
      (button: any) => !button.classList.contains('action-primary'),
    );
    expect(cancelButton).toBeDefined();
    fire(cancelButton, 'click');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);
    expect(label.textContent).toBe('#4f9cf9cc');
    expect(swatch.style.backgroundColor).toBe('#4f9cf9cc');
    expect(harness.commits).toHaveLength(0);

    // Escape through FocusStack restores original and never commits.
    fire(trigger, 'click');
    const secondPanel = find(portalRoot(), '.tt-portal-panel');
    const secondHex = find(secondPanel, '[data-channel="hex"]');
    secondHex.value = '#00ff0080';
    fire(secondHex, 'input');
    expect(label.textContent).toBe('#00ff0080');
    expect(dispatchStackKey(stack, 'Escape')).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);
    expect(label.textContent).toBe('#4f9cf9cc');
    expect(swatch.style.backgroundColor).toBe('#4f9cf9cc');
    expect(harness.commits).toHaveLength(0);

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('commits edited 8-digit hex with alpha and preserves oklch(...) format', () => {
    const store = createJsonDocStore({
      hexColor: '#4f9cf9',
      oklchColor: 'oklch(0.68 0.14 240)',
    });
    const reader = store.reader;
    const hexId = findNodeAt(reader, '/hexColor');
    const oklchId = findNodeAt(reader, '/oklchColor');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [hexId, makeEvaluated('/hexColor', { format: 'color' })],
      [oklchId, makeEvaluated('/oklchColor', { format: 'color' })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_COLOR);
    const portalRoot = () => find(doc.body, '.tt-portal-root');

    // 8-digit hex commit.
    const hexSlot = mountWidget(descriptor, hexId, reader);
    const hexTrigger = find(hexSlot, '.tt-json-color-trigger');
    fire(hexTrigger, 'click');
    let panel = find(portalRoot(), '.tt-portal-panel');
    const hexInput = find(panel, '[data-channel="hex"]');
    hexInput.value = '#11223388';
    fire(hexInput, 'input');
    expect(harness.commits).toHaveLength(0);
    const apply = find(panel, '.action-primary');
    fire(apply, 'click');
    expect(harness.commits).toEqual([
      { nodeId: hexId, value: '#11223388' },
    ]);
    expect(find(hexSlot, '.tt-json-color-label').textContent).toBe('#11223388');
    expect(find(hexSlot, '.tt-json-color-swatch').style.backgroundColor).toBe(
      '#11223388',
    );
    expect(hexTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);

    // OKLCH commit preserves oklch(...) format (including alpha slash syntax).
    const oklchSlot = mountWidget(descriptor, oklchId, reader);
    const oklchTrigger = find(oklchSlot, '.tt-json-color-trigger');
    fire(oklchTrigger, 'click');
    panel = find(portalRoot(), '.tt-portal-panel');
    expect(panel.querySelector('[data-channel="l"]')).not.toBeNull();
    expect(panel.querySelector('[data-channel="c"]')).not.toBeNull();
    expect(panel.querySelector('[data-channel="h"]')).not.toBeNull();
    expect(panel.querySelector('[data-channel="a"]')).not.toBeNull();
    const lChannel = find(panel, '[data-channel="l"]');
    lChannel.value = '0.7';
    fire(lChannel, 'input');
    const aChannel = find(panel, '[data-channel="a"]');
    aChannel.value = '0.5';
    fire(aChannel, 'input');
    expect(harness.commits).toHaveLength(1);
    fire(find(panel, '.action-primary'), 'click');
    expect(harness.commits).toHaveLength(2);
    const oklchCommit = harness.commits[1]?.value;
    expect(typeof oklchCommit).toBe('string');
    expect(String(oklchCommit).startsWith('oklch(')).toBe(true);
    expect(String(oklchCommit)).toContain('/ 0.5)');
    expect(String(oklchCommit).startsWith('#')).toBe(false);
    expect(find(oklchSlot, '.tt-json-color-label').textContent).toBe(
      oklchCommit,
    );
    expect(find(oklchSlot, '.tt-json-color-swatch').style.backgroundColor).toBe(
      oklchCommit,
    );

    unmountWidget(descriptor, hexSlot);
    unmountWidget(descriptor, oklchSlot);
    portal.dispose();
    stack.clear();
  });

  it('copies raw value, swaps icon to check, reverts on timer, and cleans the timer up on unmount', () => {
    const store = createJsonDocStore({ color: '#4f9cf9cc' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/color');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/color', { format: 'color' })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_COLOR);
    const slot = mountWidget(descriptor, nodeId, reader);
    const copyButton = find(slot, '.tt-json-color-copy');
    const copyIcon = find(copyButton, '.tt-json-widget-copy-icon');

    vi.useFakeTimers();
    try {
      expect(copyIcon.getAttribute('data-icon')).toBe('copy');
      fire(copyButton, 'click');
      expect(clipboardWriteText).toHaveBeenCalledWith('#4f9cf9cc');
      expect(copyIcon.getAttribute('data-icon')).toBe('check');
      vi.advanceTimersByTime(999);
      expect(copyIcon.getAttribute('data-icon')).toBe('check');
      vi.advanceTimersByTime(1);
      expect(copyIcon.getAttribute('data-icon')).toBe('copy');

      // Start a second feedback timer, then unmount: cleanup must clear it.
      fire(copyButton, 'click');
      expect(clipboardWriteText).toHaveBeenCalledTimes(2);
      expect(copyIcon.getAttribute('data-icon')).toBe('check');
      unmountWidget(descriptor, slot);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(2000);
      expect(copyIcon.getAttribute('data-icon')).toBe('check');
    } finally {
      vi.useRealTimers();
    }
  });

  it('unmount while color popover is open removes the portal panel cleanly', () => {
    const store = createJsonDocStore({ color: '#4f9cf9cc' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/color');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/color', { format: 'color' })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_COLOR);
    const slot = mountWidget(descriptor, nodeId, reader);
    fire(find(slot, '.tt-json-color-trigger'), 'click');
    const portalRoot = find(doc.body, '.tt-portal-root');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(1);
    expect(find(portalRoot, '[data-tt-color-popover="true"]')).not.toBeNull();

    unmountWidget(descriptor, slot);
    expect(slot.children).toHaveLength(0);
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(0);
    expect(portalRoot.querySelector('[data-tt-color-popover="true"]')).toBeNull();

    portal.dispose();
    stack.clear();
  });
});

// ---------------------------------------------------------------------------
// 4. Date-Time Chip (JSON_WIDGET_DATETIME) — Real openDateTimePickerPopover
// ---------------------------------------------------------------------------

describe('date-time chip (JSON_WIDGET_DATETIME)', () => {
  it('mounts calendar icon + formatted UTC, offset, and date-mode labels', () => {
    const store = createJsonDocStore({
      utc: '2026-12-20T14:32:08Z',
      offset: '2024-02-29T12:34:56+02:00',
      date: '2026-12-20',
      rawDate: '2026-12-20',
    });
    const reader = store.reader;
    const utcId = findNodeAt(reader, '/utc');
    const offsetId = findNodeAt(reader, '/offset');
    const dateId = findNodeAt(reader, '/date');
    const rawDateId = findNodeAt(reader, '/rawDate');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [utcId, makeEvaluated('/utc', { format: 'date-time' })],
      [offsetId, makeEvaluated('/offset', { format: 'date-time' })],
      [dateId, makeEvaluated('/date', { format: 'date' })],
      [rawDateId, makeEvaluated('/rawDate', { types: ['string'] })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_DATETIME,
    );

    const cases: Array<[NodeId, string]> = [
      [utcId, '2026-12-20 14:32:08 UTC'],
      [offsetId, '2024-02-29 12:34:56 +02:00'],
      [dateId, '2026-12-20'],
      [rawDateId, '2026-12-20'],
    ];
    const slots: MockElement[] = [];
    for (const [nodeId, expectedLabel] of cases) {
      const slot = mountWidget(descriptor, nodeId, reader);
      slots.push(slot);
      const trigger = find(slot, '.tt-json-widget-datetime');
      expect(trigger.tagName).toBe('BUTTON');
      expect(trigger.className).toContain('tt-json-widget-datetime');
      expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      const icon = find(trigger, '.tt-json-datetime-icon');
      expect(icon.getAttribute('data-icon')).toBe('calendar');
      expect(icon.innerHTML).toContain('<svg');
      const label = find(trigger, '.tt-json-datetime-label');
      expect(label.textContent).toBe(expectedLabel);
    }

    for (const slot of slots) unmountWidget(descriptor, slot);
  });

  it('opens datetime mode for date-time and date mode for format date / YYYY-MM-DD and commits exact YYYY-MM-DD', () => {
    const store = createJsonDocStore({
      stamp: '2026-12-20T14:32:08Z',
      date: '2026-12-20',
      rawDate: '2026-12-20',
    });
    const reader = store.reader;
    const stampId = findNodeAt(reader, '/stamp');
    const dateId = findNodeAt(reader, '/date');
    const rawDateId = findNodeAt(reader, '/rawDate');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [stampId, makeEvaluated('/stamp', { format: 'date-time' })],
      [dateId, makeEvaluated('/date', { format: 'date' })],
      [rawDateId, makeEvaluated('/rawDate', { types: ['string'] })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_DATETIME,
    );
    const portalRoot = () => find(doc.body, '.tt-portal-root');

    // date-time mode opens the datetime picker.
    const stampSlot = mountWidget(descriptor, stampId, reader);
    const stampTrigger = find(stampSlot, '.tt-json-widget-datetime');
    fire(stampTrigger, 'click');
    let panel = find(portalRoot(), '.tt-portal-panel');
    let picker = find(panel, '.tt-datetime-popover');
    expect(picker.getAttribute('data-mode')).toBe('datetime');
    expect(find(panel, '[data-tt-time-unit="hour"]')).not.toBeNull();
    expect(dispatchStackKey(stack, 'Escape')).toBe(true);

    // format: 'date' opens date mode and commits exact YYYY-MM-DD.
    const dateSlot = mountWidget(descriptor, dateId, reader);
    const dateTrigger = find(dateSlot, '.tt-json-widget-datetime');
    fire(dateTrigger, 'click');
    panel = find(portalRoot(), '.tt-portal-panel');
    picker = find(panel, '.tt-datetime-popover');
    expect(picker.getAttribute('data-mode')).toBe('date');
    expect(panel.querySelector('[data-tt-time-unit]')).toBeNull();
    const dateIso = find(panel, '.iso-input');
    expect(dateIso.value).toBe('2026-12-20');
    expect(dateIso.getAttribute('placeholder')).toBe('YYYY-MM-DD');
    dateIso.value = '2026-12-25';
    fire(dateIso, 'change');
    fire(find(panel, '[data-tt-apply]'), 'click');
    expect(harness.commits).toEqual([
      { nodeId: dateId, value: '2026-12-25' },
    ]);
    expect(find(dateSlot, '.tt-json-datetime-label').textContent).toBe(
      '2026-12-25',
    );
    expect(dateTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);

    // Raw YYYY-MM-DD without explicit format also resolves to date mode.
    const rawSlot = mountWidget(descriptor, rawDateId, reader);
    const rawTrigger = find(rawSlot, '.tt-json-widget-datetime');
    fire(rawTrigger, 'click');
    panel = find(portalRoot(), '.tt-portal-panel');
    expect(find(panel, '.tt-datetime-popover').getAttribute('data-mode')).toBe(
      'date',
    );
    const rawIso = find(panel, '.iso-input');
    rawIso.value = '2027-01-02';
    fire(rawIso, 'input');
    fire(find(panel, '[data-tt-apply]'), 'click');
    expect(harness.commits[1]).toEqual({
      nodeId: rawDateId,
      value: '2027-01-02',
    });

    unmountWidget(descriptor, stampSlot);
    unmountWidget(descriptor, dateSlot);
    unmountWidget(descriptor, rawSlot);
    portal.dispose();
    stack.clear();
  });

  it('preserves seconds and timezone offsets through iso input and time inputs', () => {
    const store = createJsonDocStore({
      utc: '2026-12-20T14:32:08Z',
      offset: '2024-02-29T12:34:56+02:00',
    });
    const reader = store.reader;
    const utcId = findNodeAt(reader, '/utc');
    const offsetId = findNodeAt(reader, '/offset');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [utcId, makeEvaluated('/utc', { format: 'date-time' })],
      [offsetId, makeEvaluated('/offset', { format: 'date-time' })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_DATETIME,
    );
    const portalRoot = () => find(doc.body, '.tt-portal-root');

    // UTC seconds preservation via .iso-input.
    const utcSlot = mountWidget(descriptor, utcId, reader);
    const utcTrigger = find(utcSlot, '.tt-json-widget-datetime');
    const utcLabel = find(utcTrigger, '.tt-json-datetime-label');
    fire(utcTrigger, 'click');
    let panel = find(portalRoot(), '.tt-portal-panel');
    const utcIso = find(panel, '.iso-input');
    expect(utcIso.value).toBe('2026-12-20T14:32:08Z');
    utcIso.value = '2026-12-20T14:32:45Z';
    fire(utcIso, 'input');
    expect(utcLabel.textContent).toBe('2026-12-20 14:32:45 UTC');
    expect(harness.commits).toHaveLength(0);
    fire(find(panel, '[data-tt-apply]'), 'click');
    expect(harness.commits).toEqual([
      { nodeId: utcId, value: '2026-12-20T14:32:45Z' },
    ]);
    expect(utcLabel.textContent).toBe('2026-12-20 14:32:45 UTC');
    expect(utcTrigger.getAttribute('aria-expanded')).toBe('false');

    // Offset + seconds preservation via .iso-input.
    const offsetSlot = mountWidget(descriptor, offsetId, reader);
    const offsetTrigger = find(offsetSlot, '.tt-json-widget-datetime');
    const offsetLabel = find(offsetTrigger, '.tt-json-datetime-label');
    fire(offsetTrigger, 'click');
    panel = find(portalRoot(), '.tt-portal-panel');
    const offsetIso = find(panel, '.iso-input');
    offsetIso.value = '2026-12-20T09:15:33+02:00';
    fire(offsetIso, 'input');
    expect(offsetLabel.textContent).toBe('2026-12-20 09:15:33 +02:00');
    fire(find(panel, '[data-tt-apply]'), 'click');
    expect(harness.commits[1]).toEqual({
      nodeId: offsetId,
      value: '2026-12-20T09:15:33+02:00',
    });

    // Offset + seconds preservation via time inputs.
    fire(offsetTrigger, 'click');
    panel = find(portalRoot(), '.tt-portal-panel');
    const hourInput = find(panel, '[data-tt-time-unit="hour"]');
    const minuteInput = find(panel, '[data-tt-time-unit="minute"]');
    const secondInput = find(panel, '[data-tt-time-unit="second"]');
    hourInput.value = '10';
    fire(hourInput, 'change');
    minuteInput.value = '20';
    fire(minuteInput, 'change');
    secondInput.value = '45';
    fire(secondInput, 'change');
    fire(find(panel, '[data-tt-apply]'), 'click');
    expect(harness.commits[2]).toEqual({
      nodeId: offsetId,
      value: '2026-12-20T10:20:45+02:00',
    });

    unmountWidget(descriptor, utcSlot);
    unmountWidget(descriptor, offsetSlot);
    portal.dispose();
    stack.clear();
  });

  it('Cancel button and Escape restore the original label and never commit', () => {
    const store = createJsonDocStore({ stamp: '2026-12-20T14:32:08Z' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/stamp');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/stamp', { format: 'date-time' })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_DATETIME,
    );
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-datetime');
    const label = find(trigger, '.tt-json-datetime-label');
    const portalRoot = () => find(doc.body, '.tt-portal-root');

    fire(trigger, 'click');
    let panel = find(portalRoot(), '.tt-portal-panel');
    const iso = find(panel, '.iso-input');
    iso.value = '2026-12-21T01:02:03Z';
    fire(iso, 'input');
    expect(label.textContent).toBe('2026-12-21 01:02:03 UTC');
    fire(find(panel, '[data-tt-cancel]'), 'click');
    expect(harness.commits).toHaveLength(0);
    expect(label.textContent).toBe('2026-12-20 14:32:08 UTC');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);

    fire(trigger, 'click');
    panel = find(portalRoot(), '.tt-portal-panel');
    const secondIso = find(panel, '.iso-input');
    secondIso.value = '2026-12-22T04:05:06Z';
    fire(secondIso, 'input');
    expect(label.textContent).toBe('2026-12-22 04:05:06 UTC');
    expect(dispatchStackKey(stack, 'Escape')).toBe(true);
    expect(harness.commits).toHaveLength(0);
    expect(label.textContent).toBe('2026-12-20 14:32:08 UTC');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot(), '.tt-portal-panel')).toHaveLength(0);

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('unmount while datetime popover is open removes the portal panel cleanly', () => {
    const store = createJsonDocStore({ stamp: '2026-12-20T14:32:08Z' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/stamp');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/stamp', { format: 'date-time' })],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_DATETIME,
    );
    const slot = mountWidget(descriptor, nodeId, reader);
    fire(find(slot, '.tt-json-widget-datetime'), 'click');
    const portalRoot = find(doc.body, '.tt-portal-root');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(1);
    expect(portalRoot.querySelector('.tt-datetime-popover')).not.toBeNull();

    unmountWidget(descriptor, slot);
    expect(slot.children).toHaveLength(0);
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(0);
    expect(portalRoot.querySelector('.tt-datetime-popover')).toBeNull();

    portal.dispose();
    stack.clear();
  });
});

// ---------------------------------------------------------------------------
// 5. Number Scrubber / Slider Chip (JSON_WIDGET_SLIDER)
// ---------------------------------------------------------------------------

describe('number scrubber / slider chip (JSON_WIDGET_SLIDER)', () => {
  function sliderHarness(
    values: Record<string, number>,
    evaluatedEntries: Array<[string, Partial<Omit<EvaluatedJsonType, 'pointer'>>]>,
  ) {
    const store = createJsonDocStore(values);
    const reader = store.reader;
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>();
    for (const [pointer, extra] of evaluatedEntries) {
      evaluatedByNode.set(findNodeAt(reader, pointer), makeEvaluated(pointer, extra));
    }
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_SLIDER);
    return { store, reader, harness, descriptor };
  }

  it('mounts .tt-num inside .tt-json-widget-slider with progress bar and pointer scrub commits numeric value', () => {
    const { reader, harness, descriptor } = sliderHarness(
      { pct: 25 },
      [['/pct', { types: ['number'], minimum: 0, maximum: 100 }]],
    );
    const nodeId = findNodeAt(reader, '/pct');
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-slider');
    const num = find(root, '.tt-num');
    const bar = find(num, '.tt-num-bar');
    const valueSpan = find(num, '.tt-num-value');
    const handle = find(num, '.tt-num-handle');
    expect(num).not.toBeNull();
    expect(valueSpan.textContent).toBe('25');
    expect(bar.style.width).toBe('25%');

    fire(handle, 'pointerdown', {
      button: 0,
      pointerId: 1,
      clientX: 100,
    });
    fire(win as any, 'pointermove', {
      pointerId: 1,
      clientX: 140,
    });
    expect(valueSpan.textContent).toBe('35');
    expect(bar.style.width).toBe('35%');
    expect(harness.commits).toHaveLength(0);

    fire(win as any, 'pointerup', {
      pointerId: 1,
      clientX: 140,
    });
    expect(harness.commits).toEqual([{ nodeId, value: 35 }]);
    expect(typeof harness.commits[0]?.value).toBe('number');
    expect(bar.style.width).toBe('35%');

    // Extra pointer events after release are ignored.
    fire(win as any, 'pointermove', { pointerId: 1, clientX: 200 });
    fire(win as any, 'pointerup', { pointerId: 1, clientX: 200 });
    expect(harness.commits).toHaveLength(1);

    unmountWidget(descriptor, slot);
  });

  it('Escape on window during active drag cancels scrub, restores value 25, and does not commit', () => {
    const { reader, harness, descriptor } = sliderHarness(
      { pct: 25 },
      [['/pct', { types: ['number'], minimum: 0, maximum: 100 }]],
    );
    const nodeId = findNodeAt(reader, '/pct');
    const slot = mountWidget(descriptor, nodeId, reader);
    const num = find(slot, '.tt-num');
    const bar = find(num, '.tt-num-bar');
    const valueSpan = find(num, '.tt-num-value');
    const handle = find(num, '.tt-num-handle');

    fire(handle, 'pointerdown', {
      button: 0,
      pointerId: 2,
      clientX: 100,
    });
    fire(win as any, 'pointermove', {
      pointerId: 2,
      clientX: 140,
    });
    expect(valueSpan.textContent).toBe('35');
    expect(bar.style.width).toBe('35%');

    const escape = fire(win as any, 'keydown', keyEventInit('Escape'));
    expect(escape.defaultPrevented).toBe(true);
    expect(harness.commits).toHaveLength(0);
    expect(valueSpan.textContent).toBe('25');
    expect(bar.style.width).toBe('25%');
    expect(win.listenerCount('pointermove')).toBe(0);
    expect(win.listenerCount('pointerup')).toBe(0);

    fire(win as any, 'pointerup', { pointerId: 2, clientX: 140 });
    expect(harness.commits).toHaveLength(0);

    unmountWidget(descriptor, slot);
  });

  it('integer schema steps by 1 and rounds click-to-edit input; fractional bounded range steps by 0.1', () => {
    const { reader, harness, descriptor } = sliderHarness(
      { count: 10, frac: 0.25 },
      [
        [
          '/count',
          { types: ['integer'], minimum: 0, maximum: 100 },
        ],
        [
          '/frac',
          { types: ['number'], minimum: 0, maximum: 1 },
        ],
      ],
    );
    const countId = findNodeAt(reader, '/count');
    const fracId = findNodeAt(reader, '/frac');

    // Integer schema: scrub steps by exactly 1.
    const countSlot = mountWidget(descriptor, countId, reader);
    const countNum = find(countSlot, '.tt-num');
    const countBar = find(countNum, '.tt-num-bar');
    const countValue = find(countNum, '.tt-num-value');
    const countHandle = find(countNum, '.tt-num-handle');
    expect(countBar.style.width).toBe('10%');

    fire(countHandle, 'pointerdown', {
      button: 0,
      pointerId: 3,
      clientX: 100,
    });
    fire(win as any, 'pointermove', {
      pointerId: 3,
      clientX: 108,
    });
    expect(countValue.textContent).toBe('12');
    fire(win as any, 'pointerup', { pointerId: 3, clientX: 108 });
    expect(harness.commits).toEqual([{ nodeId: countId, value: 12 }]);
    expect(Number.isInteger(harness.commits[0]?.value)).toBe(true);

    // Click-to-edit rounds fractional input on integer schema.
    const readout = find(countNum, '.tt-num-readout');
    const editInput = find(countNum, '.tt-num-edit');
    fire(readout, 'click');
    expect(countNum.classList.contains('editing')).toBe(true);
    expect(editInput.value).toBe('12');
    editInput.value = '12.7';
    fire(editInput, 'keydown', keyEventInit('Enter'), { bubbles: false });
    expect(harness.commits).toHaveLength(2);
    expect(harness.commits[1]).toEqual({ nodeId: countId, value: 13 });
    expect(Number.isInteger(harness.commits[1]?.value)).toBe(true);
    expect(countValue.textContent).toBe('13');
    expect(countBar.style.width).toBe('13%');
    expect(countNum.classList.contains('editing')).toBe(false);

    // Fractional bounded range [0, 1] steps by 0.1.
    const fracSlot = mountWidget(descriptor, fracId, reader);
    const fracNum = find(fracSlot, '.tt-num');
    const fracBar = find(fracNum, '.tt-num-bar');
    const fracHandle = find(fracNum, '.tt-num-handle');
    expect(find(fracNum, '.tt-num-value').textContent).toBe('0.25');
    expect(Number.parseFloat(fracBar.style.width)).toBeCloseTo(25, 5);

    fire(fracHandle, 'pointerdown', {
      button: 0,
      pointerId: 4,
      clientX: 100,
    });
    fire(win as any, 'pointermove', {
      pointerId: 4,
      clientX: 108,
    });
    fire(win as any, 'pointerup', { pointerId: 4, clientX: 108 });
    expect(harness.commits).toHaveLength(3);
    expect(harness.commits[2]?.nodeId).toBe(fracId);
    expect(harness.commits[2]?.value).toBeCloseTo(0.45, 10);
    expect(Number.parseFloat(fracBar.style.width)).toBeCloseTo(45, 5);

    unmountWidget(descriptor, countSlot);
    unmountWidget(descriptor, fracSlot);
  });

  it('recycling slot to a node with different bounds disposes old scrubber and mounts a new bounded scrubber', () => {
    const { reader, harness, descriptor } = sliderHarness(
      { pct: 25, frac: 0.25 },
      [
        ['/pct', { types: ['number'], minimum: 0, maximum: 100 }],
        ['/frac', { types: ['number'], minimum: 0, maximum: 1 }],
      ],
    );
    const pctId = findNodeAt(reader, '/pct');
    const fracId = findNodeAt(reader, '/frac');
    const slot = mountWidget(descriptor, pctId, reader);
    const root = find(slot, '.tt-json-widget-slider');
    const oldNum = find(root, '.tt-num');
    const oldBar = find(oldNum, '.tt-num-bar');
    expect(oldBar.style.width).toBe('25%');
    expect(oldNum.listenerCount()).toBeGreaterThan(0);

    descriptor.update(asWidgetElement(slot), fracId, reader);

    const newNum = find(root, '.tt-num');
    expect(newNum).not.toBe(oldNum);
    expect(oldNum.parentNode).toBeNull();
    expect(oldNum.listenerCount()).toBe(0);
    expect(root.querySelectorAll('.tt-num')).toHaveLength(1);
    const newBar = find(newNum, '.tt-num-bar');
    expect(find(newNum, '.tt-num-value').textContent).toBe('0.25');
    expect(Number.parseFloat(newBar.style.width)).toBeCloseTo(25, 5);

    // New bounds/step apply: 0.1 per step instead of 1.
    fire(find(newNum, '.tt-num-handle'), 'pointerdown', {
      button: 0,
      pointerId: 5,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 5, clientX: 108 });
    fire(win as any, 'pointerup', { pointerId: 5, clientX: 108 });
    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]?.nodeId).toBe(fracId);
    expect(harness.commits[0]?.value).toBeCloseTo(0.45, 10);

    unmountWidget(descriptor, slot);
  });

  it('measure returns width 108 clamped to [92, maxWidth] and height 18', () => {
    const { reader, harness, descriptor } = sliderHarness(
      { pct: 25 },
      [['/pct', { types: ['number'], minimum: 0, maximum: 100 }]],
    );
    const nodeId = findNodeAt(reader, '/pct');
    expect(descriptor.measure(reader, nodeId, 300)).toEqual({
      width: 108,
      height: 18,
    });
    expect(descriptor.measure(reader, nodeId, 200)).toEqual({
      width: 108,
      height: 18,
    });
    expect(descriptor.measure(reader, nodeId, 100)).toEqual({
      width: 100,
      height: 18,
    });
    expect(descriptor.measure(reader, nodeId, 92)).toEqual({
      width: 92,
      height: 18,
    });
    expect(findAll(doc.body, '.tt-num')).toHaveLength(0);
    void harness;
  });

  it('unmount disposes scrubber and clears host, readout, input, and active window listeners', () => {
    const { reader, harness, descriptor } = sliderHarness(
      { pct: 25 },
      [['/pct', { types: ['number'], minimum: 0, maximum: 100 }]],
    );
    const nodeId = findNodeAt(reader, '/pct');
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-slider');
    const num = find(root, '.tt-num');
    const readout = find(num, '.tt-num-readout');
    const input = find(num, '.tt-num-edit');
    const handle = find(num, '.tt-num-handle');

    expect(num.listenerCount()).toBeGreaterThan(0);
    expect(readout.listenerCount()).toBeGreaterThan(0);
    expect(input.listenerCount()).toBeGreaterThan(0);

    // Start a drag so window listeners are active before unmount.
    fire(handle, 'pointerdown', {
      button: 0,
      pointerId: 6,
      clientX: 100,
    });
    expect(win.listenerCount('pointermove')).toBe(1);
    expect(win.listenerCount('pointerup')).toBe(1);
    expect(win.listenerCount('keydown')).toBe(1);

    unmountWidget(descriptor, slot);
    expect(slot.children).toHaveLength(0);
    expect(root.parentNode).toBeNull();
    expect(num.listenerCount()).toBe(0);
    expect(readout.listenerCount()).toBe(0);
    expect(input.listenerCount()).toBe(0);
    expect(win.listenerCount('pointermove')).toBe(0);
    expect(win.listenerCount('pointerup')).toBe(0);
    expect(win.listenerCount('pointercancel')).toBe(0);
    expect(win.listenerCount('keydown')).toBe(0);

    fire(win as any, 'pointermove', { pointerId: 6, clientX: 140 });
    fire(win as any, 'pointerup', { pointerId: 6, clientX: 140 });
    expect(harness.commits).toHaveLength(0);
  });

  it('stops propagation on pointerdown, mousedown, click, and dblclick', () => {
    const { reader, harness, descriptor } = sliderHarness(
      { pct: 25 },
      [['/pct', { types: ['number'], minimum: 0, maximum: 100 }]],
    );
    const nodeId = findNodeAt(reader, '/pct');
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-slider');

    for (const type of PROPAGATION_TYPES) {
      assertStopsPropagation(root, type);
    }
    expect(harness.commits).toHaveLength(0);

    unmountWidget(descriptor, slot);
  });
});

// ---------------------------------------------------------------------------
// 6. URL Action Chip (JSON_WIDGET_URL)
// ---------------------------------------------------------------------------

describe('URL action chip (JSON_WIDGET_URL)', () => {
  it('reflects https/http/other protocol dots, renders external-link/copy icons, and labels URL text', () => {
    const store = createJsonDocStore({
      https: 'https://example.com/docs',
      http: 'http://example.com/legacy',
      mail: 'mailto:ops@example.com',
      custom: 'ftp://example.com/archive.tar',
    });
    const reader = store.reader;
    const entries: Array<[string, string, string]> = [
      ['/https', 'https', 'https://example.com/docs'],
      ['/http', 'http', 'http://example.com/legacy'],
      ['/mail', 'other', 'mailto:ops@example.com'],
      ['/custom', 'other', 'ftp://example.com/archive.tar'],
    ];
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>();
    for (const [pointer] of entries) {
      evaluatedByNode.set(
        findNodeAt(reader, pointer),
        makeEvaluated(pointer, { format: 'uri' }),
      );
    }
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_URL);
    const slots: MockElement[] = [];

    for (const [pointer, protocol, url] of entries) {
      const nodeId = findNodeAt(reader, pointer);
      const slot = mountWidget(descriptor, nodeId, reader);
      slots.push(slot);
      const root = find(slot, '.tt-json-widget-url');
      const dot = find(root, '.tt-json-url-dot');
      expect(dot.getAttribute('data-protocol')).toBe(protocol);
      const text = find(root, '.tt-json-url-text');
      expect(text.textContent).toBe(url);
      const copy = find(root, '.tt-json-url-copy');
      expect(copy.getAttribute('aria-label')).toBe('Copy URL');
      expect(
        find(copy, '.tt-json-widget-copy-icon').getAttribute('data-icon'),
      ).toBe('copy');
      const open = find(root, '.tt-json-url-open');
      expect(open.getAttribute('aria-label')).toBe('Open URL');
      const openIcon = find(open, '.tt-json-url-open-icon');
      expect(openIcon.getAttribute('data-icon')).toBe('external-link');
      expect(openIcon.innerHTML).toContain('<svg');
    }

    for (const slot of slots) unmountWidget(descriptor, slot);
  });

  it('copy button writes the URL and swaps icon to check', () => {
    const store = createJsonDocStore({ url: 'https://example.com/docs' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/url');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/url', { format: 'uri' })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_URL);
    const slot = mountWidget(descriptor, nodeId, reader);
    const copy = find(slot, '.tt-json-url-copy');
    const icon = find(copy, '.tt-json-widget-copy-icon');
    expect(icon.getAttribute('data-icon')).toBe('copy');

    fire(copy, 'click');
    expect(clipboardWriteText).toHaveBeenCalledWith(
      'https://example.com/docs',
    );
    expect(icon.getAttribute('data-icon')).toBe('check');

    unmountWidget(descriptor, slot);
  });

  it('open button invokes onOpenUrl for https/http/mailto and blocks javascript:/data: XSS', () => {
    const store = createJsonDocStore({
      https: 'https://example.com/docs',
      http: 'http://example.com/legacy',
      mail: 'mailto:ops@example.com',
      js: 'javascript:alert(1)',
      data: 'data:text/html,<script>alert(1)</script>',
    });
    const reader = store.reader;
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>();
    for (const pointer of ['/https', '/http', '/mail', '/js', '/data']) {
      evaluatedByNode.set(
        findNodeAt(reader, pointer),
        makeEvaluated(pointer, { format: 'uri' }),
      );
    }
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_URL);

    const safeEntries: Array<[string, string]> = [
      ['/https', 'https://example.com/docs'],
      ['/http', 'http://example.com/legacy'],
      ['/mail', 'mailto:ops@example.com'],
    ];
    for (const [pointer, url] of safeEntries) {
      const nodeId = findNodeAt(reader, pointer);
      const slot = mountWidget(descriptor, nodeId, reader);
      fire(find(slot, '.tt-json-url-open'), 'click');
      expect(harness.openUrls.at(-1)).toEqual({ url, nodeId });
      unmountWidget(descriptor, slot);
    }
    expect(harness.openUrls).toHaveLength(3);

    for (const pointer of ['/js', '/data']) {
      const nodeId = findNodeAt(reader, pointer);
      const slot = mountWidget(descriptor, nodeId, reader);
      fire(find(slot, '.tt-json-url-open'), 'click');
      unmountWidget(descriptor, slot);
    }
    expect(harness.openUrls).toHaveLength(3);
    expect(win.open).not.toHaveBeenCalled();
  });

  it('fast-path updates preserve DOM, stops propagation, and unmount cleans all listeners', () => {
    const store = createJsonDocStore({ url: 'https://example.com/docs' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/url');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/url', { format: 'uri' })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_URL);
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-url');
    const text = find(root, '.tt-json-url-text');
    const textNode = text.firstChild;
    const dot = find(root, '.tt-json-url-dot');
    const copy = find(root, '.tt-json-url-copy');
    const open = find(root, '.tt-json-url-open');
    expect(textNode).not.toBeNull();

    descriptor.update(asWidgetElement(slot), nodeId, reader);
    descriptor.update(asWidgetElement(slot), nodeId, reader);
    expect(find(slot, '.tt-json-widget-url')).toBe(root);
    expect(find(root, '.tt-json-url-text')).toBe(text);
    expect(text.firstChild).toBe(textNode);
    expect(find(root, '.tt-json-url-dot')).toBe(dot);
    expect(find(root, '.tt-json-url-copy')).toBe(copy);
    expect(find(root, '.tt-json-url-open')).toBe(open);

    for (const type of PROPAGATION_TYPES) {
      assertStopsPropagation(root, type);
    }

    // Changed store value updates text and protocol through normal sync path.
    setScalar(
      store,
      nodeId,
      encodeJsonStringLiteral('http://example.org/new'),
      ScalarSubKind.String,
    );
    descriptor.update(asWidgetElement(slot), nodeId, reader);
    expect(text.textContent).toBe('http://example.org/new');
    expect(dot.getAttribute('data-protocol')).toBe('http');

    // Start a copy feedback timer, then unmount: listeners and timer are cleaned.
    fire(copy, 'click');
    expect(clipboardWriteText).toHaveBeenCalledWith(
      'http://example.org/new',
    );
    unmountWidget(descriptor, slot);
    expect(slot.children).toHaveLength(0);
    expect(root.listenerCount()).toBe(0);
    expect(copy.listenerCount()).toBe(0);
    expect(open.listenerCount()).toBe(0);
    expect(text.listenerCount()).toBe(0);

    fire(open, 'click');
    expect(harness.openUrls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 7. Multiline Chip (JSON_WIDGET_MULTILINE)
// ---------------------------------------------------------------------------

describe('multiline chip (JSON_WIDGET_MULTILINE)', () => {
  it('renders line-count badge, ↵ preview, maximize icon button, and invokes onOpenMultiline', () => {
    const store = createJsonDocStore({
      notes: 'line one\nline two\nline three',
      single: 'just one line',
    });
    const reader = store.reader;
    const notesId = findNodeAt(reader, '/notes');
    const singleId = findNodeAt(reader, '/single');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [notesId, makeEvaluated('/notes', { uiHint: { widget: 'multiline' } })],
      [singleId, makeEvaluated('/single', { uiHint: { widget: 'multiline' } })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_MULTILINE,
    );

    const notesSlot = mountWidget(descriptor, notesId, reader);
    const notesRoot = find(notesSlot, '.tt-json-widget-multiline');
    expect(find(notesRoot, '.tt-json-multiline-badge').textContent).toBe('3L');
    const notesPreview = find(notesRoot, '.tt-json-multiline-preview');
    expect(notesPreview.textContent).toBe('line one↵line two↵line three');
    expect(notesPreview.textContent).toContain('↵');
    const notesExpand = find(notesRoot, '.tt-json-multiline-expand');
    expect(notesExpand.tagName).toBe('BUTTON');
    const expandIcon = find(notesExpand, '.tt-json-multiline-expand-icon');
    expect(expandIcon.getAttribute('data-icon')).toBe('maximize');
    expect(expandIcon.innerHTML).toContain('<svg');

    const singleSlot = mountWidget(descriptor, singleId, reader);
    const singleRoot = find(singleSlot, '.tt-json-widget-multiline');
    expect(find(singleRoot, '.tt-json-multiline-badge').textContent).toBe('1L');
    expect(find(singleRoot, '.tt-json-multiline-preview').textContent).toBe(
      'just one line',
    );
    const singleExpand = find(singleRoot, '.tt-json-multiline-expand');

    fire(notesExpand, 'click');
    expect(harness.openMultiline).toEqual([notesId]);
    fire(singleExpand, 'click');
    expect(harness.openMultiline).toEqual([notesId, singleId]);

    unmountWidget(descriptor, notesSlot);
    unmountWidget(descriptor, singleSlot);
  });

  it('fast-path updates preserve DOM and later scalar changes refresh badge and preview', () => {
    const store = createJsonDocStore({
      notes: 'line one\nline two\nline three',
    });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/notes');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/notes', { uiHint: { widget: 'multiline' } })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_MULTILINE,
    );
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-multiline');
    const badge = find(root, '.tt-json-multiline-badge');
    const preview = find(root, '.tt-json-multiline-preview');
    const expand = find(root, '.tt-json-multiline-expand');
    const badgeText = badge.firstChild;
    const previewText = preview.firstChild;
    expect(badgeText).not.toBeNull();
    expect(previewText).not.toBeNull();

    descriptor.update(asWidgetElement(slot), nodeId, reader);
    descriptor.update(asWidgetElement(slot), nodeId, reader);
    expect(find(slot, '.tt-json-widget-multiline')).toBe(root);
    expect(find(root, '.tt-json-multiline-badge')).toBe(badge);
    expect(find(root, '.tt-json-multiline-preview')).toBe(preview);
    expect(find(root, '.tt-json-multiline-expand')).toBe(expand);
    expect(badge.firstChild).toBe(badgeText);
    expect(preview.firstChild).toBe(previewText);

    setScalar(
      store,
      nodeId,
      encodeJsonStringLiteral('alpha\nbeta'),
      ScalarSubKind.String,
    );
    descriptor.update(asWidgetElement(slot), nodeId, reader);
    expect(badge.textContent).toBe('2L');
    expect(preview.textContent).toBe('alpha↵beta');

    unmountWidget(descriptor, slot);
  });

  it('stops propagation on pointerdown, mousedown, click, and dblclick and unmount cleans up', () => {
    const store = createJsonDocStore({ notes: 'a\nb\nc' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/notes');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/notes', { uiHint: { widget: 'multiline' } })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_MULTILINE,
    );
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-multiline');
    const expand = find(root, '.tt-json-multiline-expand');

    for (const type of PROPAGATION_TYPES) {
      assertStopsPropagation(root, type);
      assertStopsPropagation(expand, type);
    }
    expect(harness.openMultiline).toEqual([nodeId, nodeId]);

    unmountWidget(descriptor, slot);
    expect(slot.children).toHaveLength(0);
    expect(root.listenerCount()).toBe(0);
    expect(expand.listenerCount()).toBe(0);
    expect(find(root, '.tt-json-multiline-preview').listenerCount()).toBe(0);
    const before = harness.openMultiline.length;
    fire(expand, 'click');
    expect(harness.openMultiline).toHaveLength(before);
  });
});

// ---------------------------------------------------------------------------
// 8. Lazy Per-Document Default Portal
// ---------------------------------------------------------------------------

describe('lazy per-document default portal', () => {
  it('opens and closes real popovers without callbacks.portal using one lazily reused portal manager per Document', () => {
    const store = createJsonDocStore({
      mode: 'a',
      color: '#4f9cf9',
    });
    const reader = store.reader;
    const modeId = findNodeAt(reader, '/mode');
    const colorId = findNodeAt(reader, '/color');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        modeId,
        makeEvaluated('/mode', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
      [colorId, makeEvaluated('/color', { format: 'color' })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    expect(harness.callbacks.portal).toBeUndefined();
    const enumDescriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_ENUM,
    );
    const colorDescriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_COLOR,
    );
    const enumSlot = mountWidget(enumDescriptor, modeId, reader);
    const colorSlot = mountWidget(colorDescriptor, colorId, reader);
    const enumTrigger = find(enumSlot, '.tt-json-widget-enum');
    const colorTrigger = find(colorSlot, '.tt-json-color-trigger');

    fire(enumTrigger, 'click');
    expect(enumTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(findAll(doc.body, '.tt-portal-root')).toHaveLength(1);
    const portalRoot = find(doc.body, '.tt-portal-root');
    expect(portalRoot.parentNode).toBe(doc.body);
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(1);
    expect(portalRoot.querySelector('.tt-combo')).not.toBeNull();

    // Close via trigger keyboard Escape without committing.
    fire(enumTrigger, 'keydown', keyEventInit('Escape'));
    expect(enumTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(0);
    expect(harness.commits).toHaveLength(0);
    // Portal root is created once and reused across widgets on this document.
    expect(find(doc.body, '.tt-portal-root')).toBe(portalRoot);

    fire(colorTrigger, 'click');
    expect(colorTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(findAll(doc.body, '.tt-portal-root')).toHaveLength(1);
    expect(find(doc.body, '.tt-portal-root')).toBe(portalRoot);
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(1);
    expect(portalRoot.querySelector('[data-tt-color-popover="true"]')).not.toBeNull();

    const cancel = findAll(portalRoot, '.action').find(
      (button: any) => !button.classList.contains('action-primary'),
    );
    expect(cancel).toBeDefined();
    fire(cancel, 'click');
    expect(colorTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(findAll(portalRoot, '.tt-portal-panel')).toHaveLength(0);
    expect(find(doc.body, '.tt-portal-root')).toBe(portalRoot);

    unmountWidget(enumDescriptor, enumSlot);
    unmountWidget(colorDescriptor, colorSlot);
  });

  it('creates a separate default portal manager and portal root for a second Document', () => {
    const store = createJsonDocStore({
      mode: 'a',
      other: 'b',
    });
    const reader = store.reader;
    const modeId = findNodeAt(reader, '/mode');
    const otherId = findNodeAt(reader, '/other');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        modeId,
        makeEvaluated('/mode', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
      [
        otherId,
        makeEvaluated('/other', {
          types: ['string'],
          enumValues: ['b', 'c'],
        }),
      ],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);

    const slotA = mountWidget(descriptor, modeId, reader);
    const triggerA = find(slotA, '.tt-json-widget-enum');
    fire(triggerA, 'click');
    const rootA = find(doc.body, '.tt-portal-root');
    expect(findAll(rootA, '.tt-portal-panel')).toHaveLength(1);

    const docB = new MockDocument();
    const winB = new MockWindow(docB);
    docB.defaultView = winB;
    const slotB1 = mountWidget(descriptor, modeId, reader, docB);
    const slotB2 = mountWidget(descriptor, otherId, reader, docB);
    const triggerB1 = find(slotB1, '.tt-json-widget-enum');
    fire(triggerB1, 'click');
    expect(findAll(docB.body, '.tt-portal-root')).toHaveLength(1);
    const rootB = find(docB.body, '.tt-portal-root');
    expect(rootB).not.toBe(rootA);
    expect(rootB.parentNode).toBe(docB.body);
    expect(findAll(rootB, '.tt-portal-panel')).toHaveLength(1);
    // Document A's root did not receive Document B's widget panel.
    expect(findAll(rootA, '[data-portal-id]')).toHaveLength(1);
    expect(harness.commits).toHaveLength(0);

    fire(triggerB1, 'keydown', keyEventInit('Escape'));
    expect(findAll(rootB, '.tt-portal-panel')).toHaveLength(0);

    const triggerB2 = find(slotB2, '.tt-json-widget-enum');
    fire(triggerB2, 'click');
    expect(findAll(docB.body, '.tt-portal-root')).toHaveLength(1);
    expect(find(docB.body, '.tt-portal-root')).toBe(rootB);
    expect(findAll(rootB, '.tt-portal-panel')).toHaveLength(1);
    fire(triggerB2, 'keydown', keyEventInit('Escape'));
    expect(findAll(rootB, '.tt-portal-panel')).toHaveLength(0);

    unmountWidget(descriptor, slotA);
    unmountWidget(descriptor, slotB1);
    unmountWidget(descriptor, slotB2);
  });

  it('enforces crisp 12px SVG icons, 6px URL dot, 14px multiline badge, block-flex zoom sizing, and integer measure() across all 6 widgets', () => {
    const store = createJsonDocStore({
      theme: 'dark',
      accentColor: '#4f9cf9',
      updatedAt: '2026-12-20T18:00:00Z',
      trafficPercent: 25,
      homepage: 'https://typetree.dev',
      notes: 'line one\nline two',
    });
    const reader = store.reader;
    const themeId = findNodeAt(reader, '/theme');
    const colorId = findNodeAt(reader, '/accentColor');
    const dtId = findNodeAt(reader, '/updatedAt');
    const sliderId = findNodeAt(reader, '/trafficPercent');
    const urlId = findNodeAt(reader, '/homepage');
    const multiId = findNodeAt(reader, '/notes');

    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        themeId,
        makeEvaluated('/theme', {
          types: ['string'],
          enumValues: ['dark', 'light'],
        }),
      ],
      [colorId, makeEvaluated('/accentColor', { format: 'color' })],
      [dtId, makeEvaluated('/updatedAt', { format: 'date-time' })],
      [
        sliderId,
        makeEvaluated('/trafficPercent', {
          types: ['integer'],
          minimum: 0,
          maximum: 100,
        }),
      ],
      [urlId, makeEvaluated('/homepage', { format: 'uri' })],
      [
        multiId,
        makeEvaluated('/notes', { uiHint: { widget: 'multiline' } }),
      ],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);

    const entries: Array<readonly [string, NodeId]> = [
      [widgetsMod.JSON_WIDGET_ENUM, themeId],
      [widgetsMod.JSON_WIDGET_COLOR, colorId],
      [widgetsMod.JSON_WIDGET_DATETIME, dtId],
      [widgetsMod.JSON_WIDGET_SLIDER, sliderId],
      [widgetsMod.JSON_WIDGET_URL, urlId],
      [widgetsMod.JSON_WIDGET_MULTILINE, multiId],
    ];

    for (const [slotKey, nodeId] of entries) {
      const descriptor = requireSlot(harness.slots, slotKey);
      // Fractional maxWidth must always produce exact integer { width, height: 18 }.
      for (const maxW of [Number.POSITIVE_INFINITY, 300.7, 120.4, 70.9]) {
        const measured = descriptor.measure(reader, nodeId, maxW);
        expect(Number.isInteger(measured.width)).toBe(true);
        expect(Number.isInteger(measured.height)).toBe(true);
        expect(measured.height).toBe(18);
        if (Number.isFinite(maxW)) {
          expect(measured.width).toBeLessThanOrEqual(maxW);
        }
      }

      const slot = mountWidget(descriptor, nodeId, reader);
      const root = find(slot, '.tt-json-widget');
      expect(root.style.display).toBe('flex');
      expect(root.style.width).toBe('100%');
      expect(root.style.height).toBe('100%');
      expect(root.style.margin).toBe('0');
      expect(root.style.boxSizing).toBe('border-box');
      expect(root.style.fontSize).toBe('var(--tt-slot-font, 11px)');
      expect(root.style.lineHeight).toBe('1');

      // Every icon span inside the widget must render a crisp 12x12 SVG (never 10px or 11px).
      for (const iconSpan of findAll(root, '[data-icon]')) {
        const html = String(iconSpan.innerHTML ?? '');
        expect(html).toContain('width="12"');
        expect(html).toContain('height="12"');
        expect(html).not.toContain('width="10"');
        expect(html).not.toContain('width="11"');
      }

      if (slotKey === widgetsMod.JSON_WIDGET_SLIDER) {
        const numEl = find(root, '.tt-num');
        expect(numEl.style.width).toBe('100%');
        expect(numEl.style.height).toBe('100%');
        expect(numEl.style.fontSize).toBe('inherit');
        expect(numEl.style.lineHeight).toBe('1');
      }

      if (slotKey === widgetsMod.JSON_WIDGET_URL) {
        const dot = find(root, '.tt-json-url-dot');
        expect(dot.style.width).toBe('6px');
        expect(dot.style.height).toBe('6px');
        expect(dot.style.flex).toBe('0 0 6px');
      }

      if (slotKey === widgetsMod.JSON_WIDGET_MULTILINE) {
        const badge = find(root, '.tt-json-multiline-badge');
        expect(badge.style.height).toBe('14px');
        expect(badge.style.lineHeight).toBe('12px');
      }

      unmountWidget(descriptor, slot);
    }
  });
});

// ---------------------------------------------------------------------------
// 9. Sharp 0px Constitution + Two-Stage Focus-Before-Mutate Contract
// ---------------------------------------------------------------------------

function buildAllSixEvaluatedMap(
  reader: DocReader,
): {
  readonly themeId: NodeId;
  readonly colorId: NodeId;
  readonly dtId: NodeId;
  readonly sliderId: NodeId;
  readonly urlId: NodeId;
  readonly multiId: NodeId;
  readonly evaluatedByNode: Map<NodeId, EvaluatedJsonType>;
} {
  const themeId = findNodeAt(reader, '/theme');
  const colorId = findNodeAt(reader, '/accentColor');
  const dtId = findNodeAt(reader, '/updatedAt');
  const sliderId = findNodeAt(reader, '/trafficPercent');
  const urlId = findNodeAt(reader, '/homepage');
  const multiId = findNodeAt(reader, '/notes');
  const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
    [
      themeId,
      makeEvaluated('/theme', {
        types: ['string'],
        enumValues: ['dark', 'light'],
      }),
    ],
    [colorId, makeEvaluated('/accentColor', { format: 'color' })],
    [dtId, makeEvaluated('/updatedAt', { format: 'date-time' })],
    [
      sliderId,
      makeEvaluated('/trafficPercent', {
        types: ['integer'],
        minimum: 0,
        maximum: 100,
      }),
    ],
    [urlId, makeEvaluated('/homepage', { format: 'uri' })],
    [
      multiId,
      makeEvaluated('/notes', { uiHint: { widget: 'multiline' } }),
    ],
  ]);
  return {
    themeId,
    colorId,
    dtId,
    sliderId,
    urlId,
    multiId,
    evaluatedByNode,
  };
}

type RestoreFocusElCallback = NonNullable<
  JsonWidgetCallbacks['restoreFocusEl']
>;
type RestoreFocusTarget = Exclude<
  ReturnType<RestoreFocusElCallback>,
  null
>;

function asRestoreFocusTarget(el: MockElement): RestoreFocusTarget {
  return el as unknown as RestoreFocusTarget;
}

function createAllSixStore(): DocStore {
  return createJsonDocStore({
    theme: 'dark',
    accentColor: '#4f9cf9',
    updatedAt: '2026-12-20T18:00:00Z',
    trafficPercent: 25,
    homepage: 'https://typetree.dev',
    notes: 'line one\nline two',
  });
}

describe('sharp 0px constitution and two-stage focus-before-mutate contract', () => {
  it('enforces zero 2px radius, blue focus-ring fallback, unified 4px left padding, and crisp SVG stroke in source and CSS', () => {
    const source = readFileSync(
      new URL('../src/schema/widgets.ts', import.meta.url),
      'utf8',
    );
    const css = widgetsMod.JSON_WIDGET_STYLE_CSS;

    expect(source).not.toMatch(/radius\s*[:=][^;\n]*2px/i);
    expect(css).not.toMatch(/radius\s*:\s*[^;\n]*2px/i);
    expect(source).not.toContain('var(--tt-radius, 2px)');
    expect(css).not.toContain('var(--tt-radius, 2px)');
    expect(css).not.toContain('--tt-radius: 2px');
    expect(source).not.toContain('calc(var(--tt-radius');
    expect(source).toContain("const RADIUS_TOKEN = 'var(--tt-radius, 0px)';");
    expect(css).toContain('var(--tt-radius, 0px)');
    expect(css).toContain('border-radius: 0px;');

    expect(css).toContain(
      '.tt-json-widget[aria-expanded="true"] {\n  border-color: var(--tt-focus-ring, var(--tt-selection));\n}',
    );
    expect(css).toContain(
      'outline: 1px solid var(--tt-focus-ring, var(--tt-selection));',
    );
    expect(css).not.toMatch(
      /(?:border-color|outline)\s*:[^;\n]*var\(--tt-focus-ring,\s*oklch\(0\.66 0\.12 148\)\)/,
    );

    expect(css).toContain('stroke-linecap: square;');
    expect(css).toContain('stroke-linejoin: miter;');

    expect(css).toMatch(
      /\.tt-json-widget-enum\s*\{[^}]*padding:\s*0 2px 0 4px;/,
    );
    expect(css).toMatch(
      /\.tt-json-widget-color\s*\{[^}]*padding:\s*0 2px 0 4px;/,
    );
    expect(css).toMatch(
      /\.tt-json-widget-datetime\s*\{[^}]*padding:\s*0 4px;/,
    );
    expect(css).toMatch(
      /\.tt-json-widget-slider \.tt-num\s*\{[^}]*border-radius:\s*var\(--tt-radius, 0px\);/,
    );
    expect(css).toMatch(
      /\.tt-json-widget-slider \.tt-num-readout\s*\{\s*padding:\s*0 4px;\s*\}/,
    );
    expect(css).toMatch(
      /\.tt-json-widget-url\s*\{[^}]*padding:\s*0 2px 0 4px;/,
    );
    expect(css).toMatch(
      /\.tt-json-widget-multiline\s*\{[^}]*padding:\s*0 2px 0 4px;/,
    );
  });

  it('renders crisp 12px miter/square SVG icons, 0px radii, and 4px left padding across all 6 widgets', () => {
    const store = createAllSixStore();
    const reader = store.reader;
    const ids = buildAllSixEvaluatedMap(reader);
    const harness = createWidgetHarness(ids.evaluatedByNode);
    const entries: Array<{
      readonly slotKey: string;
      readonly nodeId: NodeId;
      readonly padding: string;
    }> = [
      {
        slotKey: widgetsMod.JSON_WIDGET_ENUM,
        nodeId: ids.themeId,
        padding: '0 2px 0 4px',
      },
      {
        slotKey: widgetsMod.JSON_WIDGET_COLOR,
        nodeId: ids.colorId,
        padding: '0 2px 0 4px',
      },
      {
        slotKey: widgetsMod.JSON_WIDGET_DATETIME,
        nodeId: ids.dtId,
        padding: '0 4px',
      },
      {
        slotKey: widgetsMod.JSON_WIDGET_SLIDER,
        nodeId: ids.sliderId,
        padding: '0',
      },
      {
        slotKey: widgetsMod.JSON_WIDGET_URL,
        nodeId: ids.urlId,
        padding: '0 2px 0 4px',
      },
      {
        slotKey: widgetsMod.JSON_WIDGET_MULTILINE,
        nodeId: ids.multiId,
        padding: '0 2px 0 4px',
      },
    ];

    for (const entry of entries) {
      const descriptor = requireSlot(harness.slots, entry.slotKey);
      const slot = mountWidget(descriptor, entry.nodeId, reader);
      const root = find(slot, '.tt-json-widget');
      const iconSpans = findAll(root, '[data-icon]');
      if (entry.slotKey === widgetsMod.JSON_WIDGET_SLIDER) {
        expect(iconSpans).toHaveLength(0);
      } else {
        expect(iconSpans.length).toBeGreaterThan(0);
      }
      for (const iconSpan of iconSpans) {
        const html = String(iconSpan.innerHTML ?? '');
        expect(html).toContain('width="12"');
        expect(html).toContain('height="12"');
        expect(html).toContain('stroke-width="2"');
        expect(html).toContain('stroke-linecap="square"');
        expect(html).toContain('stroke-linejoin="miter"');
        expect(html).not.toContain('stroke-linecap="round"');
        expect(html).not.toContain('stroke-linejoin="round"');
      }

      if (entry.slotKey === widgetsMod.JSON_WIDGET_SLIDER) {
        expect(root.style.padding).toBe('0');
        const num = find(root, '.tt-num');
        expect(num.style.borderRadius).toBe('var(--tt-radius, 0px)');
        const readout = find(root, '.tt-num-readout');
        expect(readout.style.padding).toBe('0 4px');
      } else {
        expect(root.style.padding).toBe(entry.padding);
      }

      if (entry.slotKey === widgetsMod.JSON_WIDGET_COLOR) {
        expect(find(root, '.tt-json-color-swatch').style.borderRadius).toBe(
          '0px',
        );
        expect(
          find(root, '.tt-json-color-swatch-frame').style.borderRadius,
        ).toBe('var(--tt-radius, 0px)');
      }

      unmountWidget(descriptor, slot);
    }
  });

  it('marks data-tt-widget-control only on interactive triggers and controls', () => {
    const store = createAllSixStore();
    const reader = store.reader;
    const ids = buildAllSixEvaluatedMap(reader);
    const harness = createWidgetHarness(ids.evaluatedByNode);

    // Enum: trigger itself is the only control.
    {
      const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
      const slot = mountWidget(descriptor, ids.themeId, reader);
      const root = find(slot, '.tt-json-widget-enum');
      expect(root.getAttribute('data-tt-widget-control')).toBe('true');
      expect(findAll(root, '[data-tt-widget-control="true"]')).toHaveLength(0);
      expect(findAll(slot, '[data-tt-widget-control="true"]')).toHaveLength(1);
      unmountWidget(descriptor, slot);
    }

    // Color: trigger + copy button, not root.
    {
      const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_COLOR);
      const slot = mountWidget(descriptor, ids.colorId, reader);
      const root = find(slot, '.tt-json-widget-color');
      expect(root.getAttribute('data-tt-widget-control')).toBeNull();
      const controls = findAll(slot, '[data-tt-widget-control="true"]');
      expect(controls).toHaveLength(2);
      expect(find(root, '.tt-json-color-trigger').getAttribute('data-tt-widget-control')).toBe('true');
      expect(find(root, '.tt-json-color-copy').getAttribute('data-tt-widget-control')).toBe('true');
      expect(find(root, '.tt-json-color-label').getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-json-color-swatch').getAttribute('data-tt-widget-control')).toBeNull();
      unmountWidget(descriptor, slot);
    }

    // Datetime: trigger itself is the only control.
    {
      const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_DATETIME);
      const slot = mountWidget(descriptor, ids.dtId, reader);
      const root = find(slot, '.tt-json-widget-datetime');
      expect(root.getAttribute('data-tt-widget-control')).toBe('true');
      expect(findAll(slot, '[data-tt-widget-control="true"]')).toHaveLength(1);
      unmountWidget(descriptor, slot);
    }

    // Slider: handle + readout + edit input, not root.
    {
      const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_SLIDER);
      const slot = mountWidget(descriptor, ids.sliderId, reader);
      const root = find(slot, '.tt-json-widget-slider');
      expect(root.getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-num').getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-num-bar').getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-num-value').getAttribute('data-tt-widget-control')).toBeNull();
      const controls = findAll(slot, '[data-tt-widget-control="true"]');
      expect(controls).toHaveLength(3);
      expect(find(root, '.tt-num-handle').getAttribute('data-tt-widget-control')).toBe('true');
      expect(find(root, '.tt-num-readout').getAttribute('data-tt-widget-control')).toBe('true');
      expect(find(root, '.tt-num-edit').getAttribute('data-tt-widget-control')).toBe('true');
      unmountWidget(descriptor, slot);
    }

    // URL: copy + open buttons, not root/dot/text.
    {
      const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_URL);
      const slot = mountWidget(descriptor, ids.urlId, reader);
      const root = find(slot, '.tt-json-widget-url');
      expect(root.getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-json-url-dot').getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-json-url-text').getAttribute('data-tt-widget-control')).toBeNull();
      const controls = findAll(slot, '[data-tt-widget-control="true"]');
      expect(controls).toHaveLength(2);
      expect(find(root, '.tt-json-url-copy').getAttribute('data-tt-widget-control')).toBe('true');
      expect(find(root, '.tt-json-url-open').getAttribute('data-tt-widget-control')).toBe('true');
      unmountWidget(descriptor, slot);
    }

    // Multiline: expand button only, not root/badge/preview.
    {
      const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_MULTILINE);
      const slot = mountWidget(descriptor, ids.multiId, reader);
      const root = find(slot, '.tt-json-widget-multiline');
      expect(root.getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-json-multiline-badge').getAttribute('data-tt-widget-control')).toBeNull();
      expect(find(root, '.tt-json-multiline-preview').getAttribute('data-tt-widget-control')).toBeNull();
      const controls = findAll(slot, '[data-tt-widget-control="true"]');
      expect(controls).toHaveLength(1);
      expect(find(root, '.tt-json-multiline-expand').getAttribute('data-tt-widget-control')).toBe('true');
      unmountWidget(descriptor, slot);
    }
  });

  it('lets Shift/Ctrl/Meta modified pointer events bubble cleanly without opening popovers or mutating across all 6 widgets', () => {
    const store = createAllSixStore();
    const reader = store.reader;
    const ids = buildAllSixEvaluatedMap(reader);
    const harness = createWidgetHarness(ids.evaluatedByNode);
    const modifiers: Array<Record<string, boolean>> = [
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true },
    ];

    const targetsBySlot: Record<string, readonly string[]> = {
      [widgetsMod.JSON_WIDGET_ENUM]: ['.tt-json-widget-enum'],
      [widgetsMod.JSON_WIDGET_COLOR]: [
        '.tt-json-color-trigger',
        '.tt-json-color-copy',
      ],
      [widgetsMod.JSON_WIDGET_DATETIME]: ['.tt-json-widget-datetime'],
      [widgetsMod.JSON_WIDGET_SLIDER]: [
        '.tt-num',
        '.tt-num-handle',
        '.tt-num-readout',
      ],
      [widgetsMod.JSON_WIDGET_URL]: [
        '.tt-json-widget-url',
        '.tt-json-url-text',
        '.tt-json-url-copy',
        '.tt-json-url-open',
      ],
      [widgetsMod.JSON_WIDGET_MULTILINE]: [
        '.tt-json-widget-multiline',
        '.tt-json-multiline-preview',
        '.tt-json-multiline-expand',
      ],
    };
    const nodeBySlot: Record<string, NodeId> = {
      [widgetsMod.JSON_WIDGET_ENUM]: ids.themeId,
      [widgetsMod.JSON_WIDGET_COLOR]: ids.colorId,
      [widgetsMod.JSON_WIDGET_DATETIME]: ids.dtId,
      [widgetsMod.JSON_WIDGET_SLIDER]: ids.sliderId,
      [widgetsMod.JSON_WIDGET_URL]: ids.urlId,
      [widgetsMod.JSON_WIDGET_MULTILINE]: ids.multiId,
    };

    for (const slotKey of Object.keys(targetsBySlot)) {
      const descriptor = requireSlot(harness.slots, slotKey);
      const nodeId = nodeBySlot[slotKey];
      if (nodeId === undefined) continue;
      const slot = mountWidget(descriptor, nodeId, reader);
      const selectors = targetsBySlot[slotKey];
      const targets = selectors ?? [];
      for (const selector of targets) {
        const target = find(slot, selector);
        for (const modifier of modifiers) {
          for (const type of PROPAGATION_TYPES) {
            let ancestorSeen = 0;
            const listener = (): void => {
              ancestorSeen += 1;
            };
            slot.addEventListener(type, listener);
            const event = fire(target, type, {
              ...modifier,
              button: 0,
              pointerId: 1,
              clientX: 100,
            });
            slot.removeEventListener(type, listener);
            expect(
              ancestorSeen,
              `${slotKey} ${selector} ${type} should bubble with modifier`,
            ).toBe(1);
            expect(event.propagationStopped).toBe(false);
          }
        }
      }
      if (slotKey === widgetsMod.JSON_WIDGET_SLIDER) {
        const num = find(slot, '.tt-num');
        expect(num.classList.contains('editing')).toBe(false);
        expect(win.listenerCount('pointermove')).toBe(0);
        expect(win.listenerCount('pointerup')).toBe(0);
      }
      unmountWidget(descriptor, slot);
    }

    expect(harness.selectedNodes).toEqual([]);
    expect(harness.editedNodes).toEqual([]);
    expect(harness.commits).toEqual([]);
    expect(harness.openMultiline).toEqual([]);
    expect(harness.openUrls).toEqual([]);
    expect(findAll(doc.body, '.tt-portal-panel')).toHaveLength(0);
  });

  it('enum chip: unfocused click selects only, armed click/double-click/activateWidget open, and close restores custom focus', () => {
    const store = createJsonDocStore({ choice: 'a' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
    ]);
    let armed = false;
    const { stack, portal } = createPortalHarness();
    const restoreCanvas = doc.createElement('div');
    doc.body.appendChild(restoreCanvas);
    const harness = createWidgetHarness(evaluatedByNode, {
      portal,
      isNodeArmed: () => armed,
      restoreFocusEl: () => asRestoreFocusTarget(restoreCanvas),
    });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');
    const panels = () => findAll(doc.body, '.tt-portal-panel');

    fire(trigger, 'pointerdown', { button: 0 });
    fire(trigger, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(panels()).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    armed = true;
    fire(trigger, 'pointerdown', { button: 0 });
    fire(trigger, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(panels()).toHaveLength(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    trigger.focus();
    expect(doc.activeElement).toBe(trigger);
    fire(trigger, 'keydown', keyEventInit('Escape'));
    expect(panels()).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(doc.activeElement).toBe(restoreCanvas);

    armed = false;
    fire(trigger, 'dblclick');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId]);
    expect(panels()).toHaveLength(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fire(trigger, 'keydown', keyEventInit('Escape'));
    expect(panels()).toHaveLength(0);

    expect(harness.slots.activateWidget(nodeId)).toBe(true);
    expect(panels()).toHaveLength(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fire(trigger, 'keydown', keyEventInit('Escape'));

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('color chip: unfocused click selects only, armed click/double-click/activateWidget open, copy selects + copies, and close restores custom focus', () => {
    const store = createJsonDocStore({ color: '#4f9cf9cc' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/color');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/color', { format: 'color' })],
    ]);
    let armed = false;
    const { stack, portal } = createPortalHarness();
    const restoreCanvas = doc.createElement('div');
    doc.body.appendChild(restoreCanvas);
    const harness = createWidgetHarness(evaluatedByNode, {
      portal,
      isNodeArmed: () => armed,
      restoreFocusEl: () => asRestoreFocusTarget(restoreCanvas),
    });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_COLOR);
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-color-trigger');
    const copyButton = find(slot, '.tt-json-color-copy');
    const copyIcon = find(copyButton, '.tt-json-widget-copy-icon');
    const panels = () => findAll(doc.body, '.tt-portal-panel');

    fire(trigger, 'pointerdown', { button: 0 });
    fire(trigger, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(panels()).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    armed = true;
    fire(trigger, 'pointerdown', { button: 0 });
    fire(trigger, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(panels()).toHaveLength(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    trigger.focus();
    fire(trigger, 'keydown', keyEventInit('Escape'));
    expect(panels()).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(doc.activeElement).toBe(restoreCanvas);

    armed = false;
    fire(trigger, 'dblclick');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId]);
    expect(panels()).toHaveLength(1);
    fire(trigger, 'keydown', keyEventInit('Escape'));
    expect(panels()).toHaveLength(0);

    fire(copyButton, 'click');
    expect(clipboardWriteText).toHaveBeenCalledWith('#4f9cf9cc');
    expect(copyIcon.getAttribute('data-icon')).toBe('check');
    expect(copyIcon.innerHTML).toContain('stroke-linecap="square"');
    expect(copyIcon.innerHTML).toContain('stroke-linejoin="miter"');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId, nodeId]);
    expect(panels()).toHaveLength(0);

    expect(harness.slots.activateWidget(nodeId)).toBe(true);
    expect(panels()).toHaveLength(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fire(trigger, 'keydown', keyEventInit('Escape'));

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });

  it('datetime chip: unfocused click selects only, armed click/double-click/activateWidget open, and close restores custom focus', () => {
    const store = createJsonDocStore({ stamp: '2026-12-20T14:32:08Z' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/stamp');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/stamp', { format: 'date-time' })],
    ]);
    let armed = false;
    const { stack, portal } = createPortalHarness();
    const restoreCanvas = doc.createElement('div');
    doc.body.appendChild(restoreCanvas);
    const harness = createWidgetHarness(evaluatedByNode, {
      portal,
      isNodeArmed: () => armed,
      restoreFocusEl: () => asRestoreFocusTarget(restoreCanvas),
    });
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_DATETIME,
    );
    const slot = mountWidget(descriptor, nodeId, reader);
    const trigger = find(slot, '.tt-json-widget-datetime');
    const panels = () => findAll(doc.body, '.tt-portal-panel');

    fire(trigger, 'pointerdown', { button: 0 });
    fire(trigger, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(panels()).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    armed = true;
    fire(trigger, 'pointerdown', { button: 0 });
    fire(trigger, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(panels()).toHaveLength(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    trigger.focus();
    fire(trigger, 'keydown', keyEventInit('Escape'));
    expect(panels()).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(doc.activeElement).toBe(restoreCanvas);

    armed = false;
    fire(trigger, 'dblclick');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId]);
    expect(panels()).toHaveLength(1);
    fire(trigger, 'keydown', keyEventInit('Escape'));
    expect(panels()).toHaveLength(0);

    expect(harness.slots.activateWidget(nodeId)).toBe(true);
    expect(panels()).toHaveLength(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fire(trigger, 'keydown', keyEventInit('Escape'));

    unmountWidget(descriptor, slot);
    portal.dispose();
    stack.clear();
  });
});

describe('two-stage focus-before-mutate slider, url, and multiline widgets', () => {
  function setupSlider(
    armedProvider: () => boolean,
    restoreFocusEl?: RestoreFocusElCallback,
  ) {
    const store = createJsonDocStore({ pct: 25 });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/pct');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/pct', {
          types: ['number'],
          minimum: 0,
          maximum: 100,
        }),
      ],
    ]);
    const harness = createWidgetHarness(evaluatedByNode, {
      isNodeArmed: armedProvider,
      ...(restoreFocusEl !== undefined ? { restoreFocusEl } : {}),
    });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_SLIDER);
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-slider');
    const num = find(root, '.tt-num');
    const bar = find(num, '.tt-num-bar');
    const valueSpan = find(num, '.tt-num-value');
    const handle = find(num, '.tt-num-handle');
    const readout = find(num, '.tt-num-readout');
    const input = find(num, '.tt-num-edit');
    return {
      store,
      reader,
      nodeId,
      harness,
      descriptor,
      slot,
      root,
      num,
      bar,
      valueSpan,
      handle,
      readout,
      input,
    };
  }

  it('unfocused click/drag on slider handle or readout only selects with zero scrub, edit, or commit', () => {
    const setup = setupSlider(() => false);
    const { harness, descriptor, slot, nodeId, handle, readout, valueSpan, bar, num } = setup;

    fire(handle, 'pointerdown', { button: 0, pointerId: 1, clientX: 100 });
    fire(win, 'pointermove', { pointerId: 1, clientX: 140 });
    fire(win, 'pointerup', { pointerId: 1, clientX: 140 });
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(harness.commits).toEqual([]);
    expect(valueSpan.textContent).toBe('25');
    expect(bar.style.width).toBe('25%');
    expect(num.classList.contains('editing')).toBe(false);
    expect(win.listenerCount('pointermove')).toBe(0);

    fire(readout, 'pointerdown', { button: 0, pointerId: 2, clientX: 100 });
    fire(readout, 'click');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId]);
    expect(harness.commits).toEqual([]);
    expect(num.classList.contains('editing')).toBe(false);
    expect(valueSpan.textContent).toBe('25');

    fire(handle, 'pointerdown', { button: 0, pointerId: 3, clientX: 100 });
    fire(handle, 'click');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId, nodeId]);
    expect(harness.commits).toEqual([]);
    expect(num.classList.contains('editing')).toBe(false);

    unmountWidget(descriptor, slot);
  });

  it('armed handle drag scrubs and commits, while armed readout drag never scrubs', () => {
    const handleSetup = setupSlider(() => true);
    fire(handleSetup.handle, 'pointerdown', {
      button: 0,
      pointerId: 1,
      clientX: 100,
    });
    fire(win, 'pointermove', { pointerId: 1, clientX: 108 });
    expect(handleSetup.valueSpan.textContent).toBe('27');
    fire(win, 'pointerup', { pointerId: 1, clientX: 108 });
    expect(handleSetup.harness.commits).toEqual([
      { nodeId: handleSetup.nodeId, value: 27 },
    ]);
    expect(handleSetup.harness.selectedNodes).toEqual([]);
    unmountWidget(handleSetup.descriptor, handleSetup.slot);

    const readoutSetup = setupSlider(() => true);
    fire(readoutSetup.readout, 'pointerdown', {
      button: 0,
      pointerId: 2,
      clientX: 100,
    });
    fire(win, 'pointermove', { pointerId: 2, clientX: 140 });
    fire(win, 'pointerup', { pointerId: 2, clientX: 140 });
    expect(readoutSetup.harness.commits).toEqual([]);
    expect(readoutSetup.harness.selectedNodes).toEqual([]);
    expect(readoutSetup.valueSpan.textContent).toBe('25');
    expect(readoutSetup.bar.style.width).toBe('25%');
    expect(readoutSetup.num.classList.contains('editing')).toBe(false);
    expect(win.listenerCount('pointermove')).toBe(0);
    unmountWidget(readoutSetup.descriptor, readoutSetup.slot);
  });

  it('armed readout click, double-click, and activateWidget enter edit mode', () => {
    const setup = setupSlider(() => true);
    const { harness, descriptor, slot, nodeId, readout, input, num } = setup;

    fire(readout, 'pointerdown', { button: 0, pointerId: 1 });
    fire(readout, 'click');
    expect(num.classList.contains('editing')).toBe(true);
    expect(input.value).toBe('25');
    expect(harness.selectedNodes).toEqual([]);
    expect(harness.commits).toEqual([]);

    fire(input, 'keydown', keyEventInit('Escape'), { bubbles: false });
    expect(num.classList.contains('editing')).toBe(false);

    fire(readout, 'dblclick');
    expect(num.classList.contains('editing')).toBe(true);
    expect(harness.selectedNodes).toEqual([nodeId]);
    fire(input, 'keydown', keyEventInit('Escape'), { bubbles: false });
    expect(num.classList.contains('editing')).toBe(false);

    expect(harness.slots.activateWidget(nodeId)).toBe(true);
    expect(num.classList.contains('editing')).toBe(true);
    fire(input, 'keydown', keyEventInit('Escape'), { bubbles: false });
    expect(num.classList.contains('editing')).toBe(false);

    unmountWidget(descriptor, slot);
  });

  it('slider commit/cancel restores focus only when activeElement is body/null/inside root', () => {
    const restoreCanvas = doc.createElement('div');
    const otherEl = doc.createElement('div');
    doc.body.appendChild(restoreCanvas);
    doc.body.appendChild(otherEl);
    const setup = setupSlider(() => true, () =>
      asRestoreFocusTarget(restoreCanvas),
    );
    const { descriptor, slot, handle, readout, input, num } = setup;

    doc.activeElement = null;
    fire(handle, 'pointerdown', { button: 0, pointerId: 1, clientX: 100 });
    fire(win, 'pointermove', { pointerId: 1, clientX: 108 });
    fire(win, 'pointerup', { pointerId: 1, clientX: 108 });
    expect(doc.activeElement).toBe(restoreCanvas);

    doc.activeElement = otherEl;
    fire(handle, 'pointerdown', { button: 0, pointerId: 2, clientX: 100 });
    fire(win, 'pointermove', { pointerId: 2, clientX: 108 });
    fire(win, 'pointerup', { pointerId: 2, clientX: 108 });
    expect(doc.activeElement).toBe(otherEl);

    fire(readout, 'pointerdown', { button: 0, pointerId: 3 });
    fire(readout, 'click');
    expect(num.classList.contains('editing')).toBe(true);
    expect(doc.activeElement).toBe(input);
    fire(input, 'keydown', keyEventInit('Escape'), { bubbles: false });
    expect(num.classList.contains('editing')).toBe(false);
    expect(doc.activeElement).toBe(restoreCanvas);

    unmountWidget(descriptor, slot);
  });

  it('url chip: click/text selects, double-click/copy/open/activateWidget select and edit as specified', () => {
    const store = createJsonDocStore({ url: 'https://example.com/docs' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/url');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/url', { format: 'uri' })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_URL);
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-url');
    const text = find(root, '.tt-json-url-text');
    const copy = find(root, '.tt-json-url-copy');
    const open = find(root, '.tt-json-url-open');

    fire(text, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(harness.editedNodes).toEqual([]);

    fire(text, 'dblclick');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId]);
    expect(harness.editedNodes).toEqual([nodeId]);

    fire(copy, 'click');
    expect(clipboardWriteText).toHaveBeenCalledWith('https://example.com/docs');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId, nodeId]);
    expect(harness.openUrls).toEqual([]);

    fire(open, 'click');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId, nodeId, nodeId]);
    expect(harness.openUrls).toEqual([
      { url: 'https://example.com/docs', nodeId },
    ]);

    expect(harness.slots.activateWidget(nodeId)).toBe(true);
    expect(harness.editedNodes).toEqual([nodeId, nodeId]);

    fire(root, 'click');
    expect(harness.selectedNodes).toHaveLength(5);

    unmountWidget(descriptor, slot);

    // activateWidget returns false when onEditNode is omitted.
    const rawSlots = widgetsMod.createJsonAtomicWidgetSlots({
      onCommitScalar() {},
    });
    const rawDescriptor = requireSlot(rawSlots, widgetsMod.JSON_WIDGET_URL);
    const rawSlot = mountWidget(rawDescriptor, nodeId, reader);
    expect(rawSlots.activateWidget(nodeId)).toBe(false);
    expect(widgetsMod.activateWidget(nodeId)).toBe(false);
    unmountWidget(rawDescriptor, rawSlot);
  });

  it('multiline chip: click selects, double-click/expand/activateWidget select and open editor', () => {
    const store = createJsonDocStore({ notes: 'line one\nline two' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/notes');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [nodeId, makeEvaluated('/notes', { uiHint: { widget: 'multiline' } })],
    ]);
    const harness = createWidgetHarness(evaluatedByNode);
    const descriptor = requireSlot(
      harness.slots,
      widgetsMod.JSON_WIDGET_MULTILINE,
    );
    const slot = mountWidget(descriptor, nodeId, reader);
    const root = find(slot, '.tt-json-widget-multiline');
    const preview = find(root, '.tt-json-multiline-preview');
    const expand = find(root, '.tt-json-multiline-expand');

    fire(preview, 'click');
    expect(harness.selectedNodes).toEqual([nodeId]);
    expect(harness.openMultiline).toEqual([]);

    fire(preview, 'dblclick');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId]);
    expect(harness.openMultiline).toEqual([nodeId]);

    fire(expand, 'click');
    expect(harness.selectedNodes).toEqual([nodeId, nodeId, nodeId]);
    expect(harness.openMultiline).toEqual([nodeId, nodeId]);

    expect(harness.slots.activateWidget(nodeId)).toBe(true);
    expect(harness.selectedNodes).toEqual([nodeId, nodeId, nodeId, nodeId]);
    expect(harness.openMultiline).toEqual([nodeId, nodeId, nodeId]);

    unmountWidget(descriptor, slot);

    // activateWidget selects and returns false when onOpenMultiline is omitted.
    const rawSelected: NodeId[] = [];
    const rawSlots = widgetsMod.createJsonAtomicWidgetSlots({
      onCommitScalar() {},
      onSelectNode(id) {
        rawSelected.push(id);
      },
    });
    const rawDescriptor = requireSlot(
      rawSlots,
      widgetsMod.JSON_WIDGET_MULTILINE,
    );
    const rawSlot = mountWidget(rawDescriptor, nodeId, reader);
    expect(rawSlots.activateWidget(nodeId)).toBe(false);
    expect(rawSelected).toEqual([nodeId]);
    expect(widgetsMod.activateWidget(nodeId)).toBe(false);
    expect(rawSelected).toEqual([nodeId, nodeId]);
    unmountWidget(rawDescriptor, rawSlot);
  });
});

describe('activateWidget registry lifecycle and cleanup', () => {
  it('reindexes on slot recycling and returns false for old/unmounted nodeIds', () => {
    const store = createJsonDocStore({ first: 'a', second: 'b' });
    const reader = store.reader;
    const firstId = findNodeAt(reader, '/first');
    const secondId = findNodeAt(reader, '/second');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        firstId,
        makeEvaluated('/first', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
      [
        secondId,
        makeEvaluated('/second', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(evaluatedByNode, { portal });
    const descriptor = requireSlot(harness.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slot = mountWidget(descriptor, firstId, reader);
    const trigger = find(slot, '.tt-json-widget-enum');

    expect(harness.slots.activateWidget(firstId)).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(widgetsMod.activateWidget(firstId)).toBe(true);
    fire(trigger, 'keydown', keyEventInit('Escape'));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    descriptor.update(asWidgetElement(slot), secondId, reader);
    expect(harness.slots.activateWidget(firstId)).toBe(false);
    expect(widgetsMod.activateWidget(firstId)).toBe(false);
    expect(harness.slots.activateWidget(secondId)).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fire(trigger, 'keydown', keyEventInit('Escape'));

    unmountWidget(descriptor, slot);
    expect(harness.slots.activateWidget(secondId)).toBe(false);
    expect(widgetsMod.activateWidget(secondId)).toBe(false);
    portal.dispose();
    stack.clear();
  });

  it('prefers the most recent connected live widget and isolates per-factory slot maps', () => {
    const store = createJsonDocStore({ choice: 'a' });
    const reader = store.reader;
    const nodeId = findNodeAt(reader, '/choice');
    const evaluatedByNode = new Map<NodeId, EvaluatedJsonType>([
      [
        nodeId,
        makeEvaluated('/choice', {
          types: ['string'],
          enumValues: ['a', 'b'],
        }),
      ],
    ]);
    const { stack, portal } = createPortalHarness();
    const harnessA = createWidgetHarness(evaluatedByNode, { portal });
    const harnessB = createWidgetHarness(evaluatedByNode, { portal });
    const descriptorA = requireSlot(harnessA.slots, widgetsMod.JSON_WIDGET_ENUM);
    const descriptorB = requireSlot(harnessB.slots, widgetsMod.JSON_WIDGET_ENUM);
    const slotA1 = mountWidget(descriptorA, nodeId, reader);
    const slotA2 = mountWidget(descriptorA, nodeId, reader);
    const slotB = mountWidget(descriptorB, nodeId, reader);
    const triggerA1 = find(slotA1, '.tt-json-widget-enum');
    const triggerA2 = find(slotA2, '.tt-json-widget-enum');
    const triggerB = find(slotB, '.tt-json-widget-enum');

    expect(harnessB.slots.activateWidget(nodeId)).toBe(true);
    expect(triggerB.getAttribute('aria-expanded')).toBe('true');
    expect(triggerA1.getAttribute('aria-expanded')).toBe('false');
    expect(triggerA2.getAttribute('aria-expanded')).toBe('false');
    fire(triggerB, 'keydown', keyEventInit('Escape'));

    // Most recently mounted connected widget in A is slotA2.
    expect(harnessA.slots.activateWidget(nodeId)).toBe(true);
    expect(triggerA2.getAttribute('aria-expanded')).toBe('true');
    expect(triggerA1.getAttribute('aria-expanded')).toBe('false');

    // Standalone registry picks the most recently mounted live widget overall.
    unmountWidget(descriptorA, slotA2);
    unmountWidget(descriptorB, slotB);
    fire(triggerA2, 'keydown', keyEventInit('Escape'));
    expect(harnessA.slots.activateWidget(nodeId)).toBe(true);
    expect(triggerA1.getAttribute('aria-expanded')).toBe('true');
    expect(harnessA.slots.activateWidget(nodeId)).toBe(true);
    expect(findAll(doc.body, '.tt-portal-panel')).toHaveLength(1);
    // Re-open via standalone after unmounting everything else should target A1.
    expect(widgetsMod.activateWidget(nodeId)).toBe(true);
    expect(triggerA1.getAttribute('aria-expanded')).toBe('true');

    unmountWidget(descriptorA, slotA1);
    expect(widgetsMod.activateWidget(nodeId)).toBe(false);
    portal.dispose();
    stack.clear();
  });

  it('returns false after each of the 6 widgets is unmounted', () => {
    const store = createAllSixStore();
    const reader = store.reader;
    const ids = buildAllSixEvaluatedMap(reader);
    const { stack, portal } = createPortalHarness();
    const harness = createWidgetHarness(ids.evaluatedByNode, { portal });
    const entries: Array<readonly [string, NodeId]> = [
      [widgetsMod.JSON_WIDGET_ENUM, ids.themeId],
      [widgetsMod.JSON_WIDGET_COLOR, ids.colorId],
      [widgetsMod.JSON_WIDGET_DATETIME, ids.dtId],
      [widgetsMod.JSON_WIDGET_SLIDER, ids.sliderId],
      [widgetsMod.JSON_WIDGET_URL, ids.urlId],
      [widgetsMod.JSON_WIDGET_MULTILINE, ids.multiId],
    ];

    for (const [slotKey, nodeId] of entries) {
      const descriptor = requireSlot(harness.slots, slotKey);
      const slot = mountWidget(descriptor, nodeId, reader);
      expect(harness.slots.activateWidget(nodeId)).toBe(true);
      expect(widgetsMod.activateWidget(nodeId)).toBe(true);
      unmountWidget(descriptor, slot);
      expect(harness.slots.activateWidget(nodeId)).toBe(false);
      expect(widgetsMod.activateWidget(nodeId)).toBe(false);
    }

    portal.dispose();
    stack.clear();
  });
});
