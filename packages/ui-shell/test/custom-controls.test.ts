import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FocusLayer, FocusStack } from '@typetree/core';

// ---------------------------------------------------------------------------
// Lightweight Node DOM / ShadowRoot mock harness
// ---------------------------------------------------------------------------
// vitest.config.ts runs tests in `environment: 'node'`. The Wave A custom
// controls capture `HTMLElement` when their modules are evaluated, so every
// module that touches the DOM is imported dynamically AFTER the mock globals
// are installed in beforeEach. All globals are restored in afterEach.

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

  constructor(host: MockElement, init?: { mode?: string; delegatesFocus?: boolean }) {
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
            property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
          return attributes.has(attr) ? attributes.get(attr) : undefined;
        },
        set(_target, property, value): boolean {
          if (typeof property !== 'string') return false;
          const attr =
            'data-' +
            property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
          self.setAttribute(attr, String(value));
          return true;
        },
        has(_target, property): boolean {
          if (typeof property !== 'string') return false;
          const attr =
            'data-' +
            property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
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
    const doc = this.ownerDocument;
    if (doc === null) return;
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
      doc.activeElement = shadowRoot.host;
    } else {
      doc.activeElement = this;
    }
  }

  blur(): void {
    const doc = this.ownerDocument;
    if (doc === null) return;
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
      if (doc.activeElement === shadowRoot.host) doc.activeElement = null;
    } else if (doc.activeElement === this) {
      doc.activeElement = null;
    }
  }

  select(): void {
    const text = String(this.value ?? '');
    this.selectionStart = 0;
    this.selectionEnd = text.length;
  }

  setSelectionRange(start: number, end: number, direction = 'none'): void {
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
    // Defaults are only applied to plain elements created via the DOM API;
    // custom elements define their own accessor properties on their prototype.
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

  constructor(document: MockDocument) {
    super();
    this.document = document;
  }
}

let doc: MockDocument;
let win: MockWindow;

function installDomGlobals(): void {
  doc = new MockDocument();
  win = new MockWindow(doc);
  doc.defaultView = win;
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
}

// Dynamically loaded modules (evaluated after DOM globals exist).
let colorMath: typeof import('../src/pickers/color-math.js');
let colorPopover: typeof import('../src/pickers/color-popover.js');
let datetimePopover: typeof import('../src/pickers/datetime-popover.js');
let myersDiff: typeof import('../src/diff/myers-diff.js');
let highlighters: typeof import('../src/editors/highlighters.js');
let overlayPortal: typeof import('../src/portal/overlay-portal.js');
let focusBridge: typeof import('../src/overlays/focus-bridge.js');
let ttCombobox: typeof import('../src/elements/tt-combobox.js');
let ttSelect: typeof import('../src/elements/tt-select.js');
let ttToggle: typeof import('../src/elements/tt-toggle.js');
let ttInput: typeof import('../src/elements/tt-input.js');
let ttNumberInput: typeof import('../src/elements/tt-number-input.js');
let ttIcon: typeof import('../src/elements/tt-icon.js');
let ttColorPicker: typeof import('../src/elements/tt-color-picker.js');
let ttDatetimePicker: typeof import('../src/elements/tt-datetime-picker.js');
let ttCodeEditor: typeof import('../src/elements/tt-code-editor.js');

let modulesLoaded = false;

async function loadModules(): Promise<void> {
  if (modulesLoaded) return;
  const [
    cm,
    cp,
    dp,
    md,
    hl,
    op,
    fb,
    cb,
    sel,
    tg,
    inp,
    num,
    ic,
    col,
    dtp,
    ce,
  ] = await Promise.all([
    import('../src/pickers/color-math.js'),
    import('../src/pickers/color-popover.js'),
    import('../src/pickers/datetime-popover.js'),
    import('../src/diff/myers-diff.js'),
    import('../src/editors/highlighters.js'),
    import('../src/portal/overlay-portal.js'),
    import('../src/overlays/focus-bridge.js'),
    import('../src/elements/tt-combobox.js'),
    import('../src/elements/tt-select.js'),
    import('../src/elements/tt-toggle.js'),
    import('../src/elements/tt-input.js'),
    import('../src/elements/tt-number-input.js'),
    import('../src/elements/tt-icon.js'),
    import('../src/elements/tt-color-picker.js'),
    import('../src/elements/tt-datetime-picker.js'),
    import('../src/elements/tt-code-editor.js'),
  ]);
  colorMath = cm;
  colorPopover = cp;
  datetimePopover = dp;
  myersDiff = md;
  highlighters = hl;
  overlayPortal = op;
  focusBridge = fb;
  ttCombobox = cb;
  ttSelect = sel;
  ttToggle = tg;
  ttInput = inp;
  ttNumberInput = num;
  ttIcon = ic;
  ttColorPicker = col;
  ttDatetimePicker = dtp;
  ttCodeEditor = ce;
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
// Shared test helpers
// ---------------------------------------------------------------------------

function fire(
  target: any,
  type: string,
  props: Record<string, unknown> = {},
  init: { bubbles?: boolean; cancelable?: boolean; composed?: boolean } = {},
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

function fireCustom(target: any, type: string, detail: unknown): MockEvent {
  const event = new MockCustomEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    detail,
  });
  target.dispatchEvent(event);
  return event;
}

function setRect(
  el: any,
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  el._rect = { left, top, width, height, x: left, y: top };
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
  portal: ReturnType<typeof overlayPortal.createOverlayPortalManager>;
} {
  const stack = new FocusStack();
  const portal = overlayPortal.createOverlayPortalManager(stack, doc as any);
  return { stack, portal };
}

function keyEventInit(key: string, extra: Record<string, unknown> = {}) {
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

// ---------------------------------------------------------------------------
// 1. color-math.ts
// ---------------------------------------------------------------------------

describe('color-math', () => {
  it('round-trips sRGB <-> HSV exactly across primaries, grays, black, white and mid-tones', () => {
    const colors = [
      { r: 0, g: 0, b: 0, a: 1 },
      { r: 1, g: 1, b: 1, a: 1 },
      { r: 0.5, g: 0.5, b: 0.5, a: 1 },
      { r: 0.25, g: 0.25, b: 0.25, a: 0.4 },
      { r: 1, g: 0, b: 0, a: 1 },
      { r: 0, g: 1, b: 0, a: 1 },
      { r: 0, g: 0, b: 1, a: 1 },
      { r: 1, g: 1, b: 0, a: 1 },
      { r: 0, g: 1, b: 1, a: 1 },
      { r: 1, g: 0, b: 1, a: 1 },
      { r: 0.2, g: 0.6, b: 0.8, a: 0.75 },
      { r: 0.91, g: 0.34, b: 0.12, a: 1 },
    ];

    for (const color of colors) {
      const hsv = colorMath.srgbToHsv(color);
      expect(hsv.h).toBeGreaterThanOrEqual(0);
      expect(hsv.h).toBeLessThan(360);
      expect(hsv.s).toBeGreaterThanOrEqual(0);
      expect(hsv.s).toBeLessThanOrEqual(1);
      expect(hsv.v).toBeGreaterThanOrEqual(0);
      expect(hsv.v).toBeLessThanOrEqual(1);
      const roundTripped = colorMath.hsvToSrgb(hsv);
      expect(roundTripped.r).toBeCloseTo(color.r, 10);
      expect(roundTripped.g).toBeCloseTo(color.g, 10);
      expect(roundTripped.b).toBeCloseTo(color.b, 10);
      expect(roundTripped.a).toBeCloseTo(color.a, 10);
    }

    // Primary hues.
    expect(colorMath.srgbToHsv({ r: 1, g: 0, b: 0, a: 1 }).h).toBeCloseTo(0, 10);
    expect(colorMath.srgbToHsv({ r: 0, g: 1, b: 0, a: 1 }).h).toBeCloseTo(120, 10);
    expect(colorMath.srgbToHsv({ r: 0, g: 0, b: 1, a: 1 }).h).toBeCloseTo(240, 10);
    // Achromatic colors have zero saturation/value-safe hue.
    expect(colorMath.srgbToHsv({ r: 0, g: 0, b: 0, a: 1 })).toEqual({
      h: 0,
      s: 0,
      v: 0,
      a: 1,
    });
    expect(colorMath.srgbToHsv({ r: 1, g: 1, b: 1, a: 1 })).toEqual({
      h: 0,
      s: 0,
      v: 1,
      a: 1,
    });

    // Negative and wrapped hues normalize modulo 360.
    const negativeBlue = colorMath.hsvToSrgb({ h: -120, s: 1, v: 1, a: 1 });
    expect(negativeBlue.r).toBeCloseTo(0, 10);
    expect(negativeBlue.g).toBeCloseTo(0, 10);
    expect(negativeBlue.b).toBeCloseTo(1, 10);
    expect(
      colorMath.hsvToSrgb({ h: 480, s: 1, v: 1, a: 1 }).g,
    ).toBeCloseTo(1, 10);
    expect(colorMath.srgbToHsv(negativeBlue).h).toBeCloseTo(240, 10);
  });

  it('round-trips sRGB <-> OKLCH within 1e-4 and reports gamut membership', () => {
    const colors = [
      { r: 0, g: 0, b: 0, a: 1 },
      { r: 1, g: 1, b: 1, a: 1 },
      { r: 0.5, g: 0.5, b: 0.5, a: 1 },
      { r: 1, g: 0, b: 0, a: 1 },
      { r: 0, g: 1, b: 0, a: 1 },
      { r: 0, g: 0, b: 1, a: 1 },
      { r: 1, g: 1, b: 0, a: 1 },
      { r: 0, g: 1, b: 1, a: 1 },
      { r: 1, g: 0, b: 1, a: 1 },
      { r: 0.2, g: 0.6, b: 0.8, a: 0.75 },
      { r: 0.91, g: 0.34, b: 0.12, a: 1 },
    ];

    for (const color of colors) {
      const oklch = colorMath.srgbToOklch(color);
      expect(oklch.l).toBeGreaterThanOrEqual(0);
      expect(oklch.l).toBeLessThanOrEqual(1);
      expect(oklch.c).toBeGreaterThanOrEqual(0);
      expect(oklch.h).toBeGreaterThanOrEqual(0);
      expect(oklch.h).toBeLessThan(360);

      const back = colorMath.oklchToSrgb(oklch);
      expect(back.inGamut).toBe(true);
      expect(Math.abs(back.r - color.r)).toBeLessThan(1e-4);
      expect(Math.abs(back.g - color.g)).toBeLessThan(1e-4);
      expect(Math.abs(back.b - color.b)).toBeLessThan(1e-4);
      expect(back.a).toBeCloseTo(color.a, 10);
      expect(back.unclampedR).toBeGreaterThanOrEqual(-1e-4);
      expect(back.unclampedR).toBeLessThanOrEqual(1 + 1e-4);
    }

    const outOfGamut = colorMath.oklchToSrgb({
      l: 0.7,
      c: 0.35,
      h: 145,
      a: 1,
    });
    expect(outOfGamut.inGamut).toBe(false);
    expect(
      outOfGamut.unclampedR < 0 ||
        outOfGamut.unclampedR > 1 ||
        outOfGamut.unclampedG < 0 ||
        outOfGamut.unclampedG > 1 ||
        outOfGamut.unclampedB < 0 ||
        outOfGamut.unclampedB > 1,
    ).toBe(true);
    for (const channel of [outOfGamut.r, outOfGamut.g, outOfGamut.b]) {
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(1);
    }
  });

  it('parses hex, rgb/rgba, CSS4 space rgb, hsl, oklch and transparent; rejects malformed strings', () => {
    expect(colorMath.parseCssColor('#f00')).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(colorMath.parseCssColor('#F00')).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(colorMath.parseCssColor('#f008')).toEqual({
      r: 1,
      g: 0,
      b: 0,
      a: 0x88 / 255,
    });
    expect(colorMath.parseCssColor('#ff8000')).toEqual({
      r: 1,
      g: 128 / 255,
      b: 0,
      a: 1,
    });
    expect(colorMath.parseCssColor('#ff800080')).toEqual({
      r: 1,
      g: 128 / 255,
      b: 0,
      a: 128 / 255,
    });

    expect(colorMath.parseCssColor('rgb(255, 128, 0)')).toEqual({
      r: 1,
      g: 128 / 255,
      b: 0,
      a: 1,
    });
    expect(colorMath.parseCssColor('rgba(255, 0, 0, 0.5)')).toEqual({
      r: 1,
      g: 0,
      b: 0,
      a: 0.5,
    });
    expect(colorMath.parseCssColor('rgb(255 128 0 / 50%)')).toEqual({
      r: 1,
      g: 128 / 255,
      b: 0,
      a: 0.5,
    });
    expect(colorMath.parseCssColor('rgb(100% 50% 0% / 25%)')).toEqual({
      r: 1,
      g: 0.5,
      b: 0,
      a: 0.25,
    });

    const green = colorMath.parseCssColor('hsl(120, 100%, 50%)');
    expect(green).toEqual({ r: 0, g: 1, b: 0, a: 1 });
    expect(colorMath.parseCssColor('hsl(0 100% 50% / 50%)')).toEqual({
      r: 1,
      g: 0,
      b: 0,
      a: 0.5,
    });
    const wrappedHsl = colorMath.parseCssColor('hsl(-120, 100%, 50%)');
    expect(wrappedHsl).not.toBeNull();
    expect(wrappedHsl!.r).toBeCloseTo(0, 10);
    expect(wrappedHsl!.g).toBeCloseTo(0, 10);
    expect(wrappedHsl!.b).toBeCloseTo(1, 10);

    const oklchParsed = colorMath.parseCssColor('oklch(0.7 0.35 145)');
    const expectedOklch = colorMath.oklchToSrgb({
      l: 0.7,
      c: 0.35,
      h: 145,
      a: 1,
    });
    expect(oklchParsed).not.toBeNull();
    expect(oklchParsed!.r).toBeCloseTo(expectedOklch.r, 12);
    expect(oklchParsed!.g).toBeCloseTo(expectedOklch.g, 12);
    expect(oklchParsed!.b).toBeCloseTo(expectedOklch.b, 12);
    expect(oklchParsed!.a).toBe(1);

    const oklchAlpha = colorMath.parseCssColor('oklch(0.6 0.14 240 / 50%)');
    expect(oklchAlpha).not.toBeNull();
    expect(oklchAlpha!.a).toBe(0.5);

    expect(colorMath.parseCssColor('transparent')).toEqual({
      r: 0,
      g: 0,
      b: 0,
      a: 0,
    });

    for (const malformed of [
      '',
      '   ',
      'not-a-color',
      '#12',
      '#ggg',
      'rgb(1, 2)',
      'rgb(1 2 3 / )',
      'rgb(1, 2, 3 / 0.5)',
      'rgba(1, 2, 3, 4, 5)',
      'hsl(abc, 100%, 50%)',
      'oklch(0.5 0.1)',
      'oklch(0.5 0.1 20 / 0.5 0.2)',
      'rgb(NaN 0 0)',
    ]) {
      expect(colorMath.parseCssColor(malformed), malformed).toBeNull();
    }
  });

  it('formats hex, rgb and oklch while always preserving alpha', () => {
    const opaque = { r: 1, g: 128 / 255, b: 0, a: 1 };
    const half = { r: 1, g: 128 / 255, b: 0, a: 0.5 };
    const transparent = { r: 0, g: 0, b: 0, a: 0 };

    expect(colorMath.formatColor(opaque, 'hex')).toBe('#ff8000');
    expect(colorMath.formatColor(half, 'hex')).toBe('#ff800080');
    expect(colorMath.formatColor(transparent, 'hex')).toBe('#00000000');

    expect(colorMath.formatColor(opaque, 'rgb')).toBe('rgb(255, 128, 0)');
    expect(colorMath.formatColor(half, 'rgb')).toBe(
      'rgba(255, 128, 0, 0.5)',
    );
    expect(colorMath.formatColor(transparent, 'rgb')).toBe(
      'rgba(0, 0, 0, 0)',
    );

    const oklchOpaque = colorMath.formatColor(opaque, 'oklch');
    expect(oklchOpaque).toMatch(/^oklch\([^()]+\)$/);
    expect(oklchOpaque).not.toContain('/');
    const oklchHalf = colorMath.formatColor(half, 'oklch');
    expect(oklchHalf).toContain('/ 0.5)');
    const oklchTransparent = colorMath.formatColor(transparent, 'oklch');
    expect(oklchTransparent).toBe('oklch(0 0 0 / 0)');

    // Alpha values < 1 always get the alpha suffix in hex.
    for (const alpha of [0, 0.25, 0.5, 0.75, 0.99]) {
      const formatted = colorMath.formatColor(
        { r: 0.2, g: 0.4, b: 0.6, a: alpha },
        'hex',
      );
      expect(formatted).toMatch(/^#[0-9a-f]{8}$/);
    }
    // Alpha === 1 omits the alpha suffix.
    expect(
      colorMath.formatColor({ r: 0.2, g: 0.4, b: 0.6, a: 1 }, 'hex'),
    ).toMatch(/^#[0-9a-f]{6}$/);
  });
});

// ---------------------------------------------------------------------------
// 2. datetime-popover.ts
// ---------------------------------------------------------------------------

describe('datetime-popover pure functions', () => {
  it('parses and formats ISO datetimes preserving seconds, milliseconds and fractional digits', () => {
    const withMs = datetimePopover.parseIsoDateTime(
      '2026-12-20T18:30:45.123Z',
    );
    expect(withMs).not.toBeNull();
    expect(withMs).toMatchObject({
      kind: 'datetime',
      year: 2026,
      month: 12,
      day: 20,
      hour: 18,
      minute: 30,
      second: 45,
      millisecond: 123,
      hasSeconds: true,
      hasMilliseconds: true,
      fractionalDigits: '123',
      tzOffsetMinutes: 0,
      isUtc: true,
    });
    expect(withMs!.epochMs).toBe(Date.UTC(2026, 11, 20, 18, 30, 45, 123));
    expect(datetimePopover.formatIsoDateTime(withMs!)).toBe(
      '2026-12-20T18:30:45.123Z',
    );

    const fineFraction = datetimePopover.parseIsoDateTime(
      '2026-12-20T18:30:45.123456Z',
    );
    expect(fineFraction).not.toBeNull();
    expect(fineFraction!.millisecond).toBe(123);
    expect(fineFraction!.fractionalDigits).toBe('123456');
    expect(datetimePopover.formatIsoDateTime(fineFraction!)).toBe(
      '2026-12-20T18:30:45.123456Z',
    );

    const shortFraction = datetimePopover.parseIsoDateTime(
      '2026-12-20T18:30:45.5Z',
    );
    expect(shortFraction!.millisecond).toBe(500);
    expect(shortFraction!.fractionalDigits).toBe('5');
    expect(datetimePopover.formatIsoDateTime(shortFraction!)).toBe(
      '2026-12-20T18:30:45.5Z',
    );

    const offset = datetimePopover.parseIsoDateTime(
      '2026-12-20T18:30:45+08:00',
    );
    expect(offset).not.toBeNull();
    expect(offset).toMatchObject({
      kind: 'datetime',
      hour: 18,
      minute: 30,
      second: 45,
      tzOffsetMinutes: 480,
      isUtc: false,
    });
    expect(offset!.epochMs).toBe(
      Date.UTC(2026, 11, 20, 18, 30, 45) - 480 * 60_000,
    );
    expect(datetimePopover.formatIsoDateTime(offset!)).toBe(
      '2026-12-20T18:30:45+08:00',
    );
    expect(
      datetimePopover.formatIsoDateTime(offset!, { zone: 'utc' }),
    ).toBe('2026-12-20T10:30:45Z');

    const negativeOffset = datetimePopover.parseIsoDateTime(
      '2026-12-20T18:30:45.250-05:30',
    );
    expect(negativeOffset).not.toBeNull();
    expect(negativeOffset!.tzOffsetMinutes).toBe(-330);
    expect(datetimePopover.formatIsoDateTime(negativeOffset!)).toBe(
      '2026-12-20T18:30:45.250-05:30',
    );
  });

  it('validates Gregorian leap years and parses date-only/time-only values', () => {
    expect(datetimePopover.parseIsoDateTime('2024-02-29')).not.toBeNull();
    expect(datetimePopover.parseIsoDateTime('2026-02-29')).toBeNull();
    expect(datetimePopover.parseIsoDateTime('2000-02-29')).not.toBeNull();
    expect(datetimePopover.parseIsoDateTime('1900-02-29')).toBeNull();

    expect(datetimePopover.daysInMonth(2024, 2)).toBe(29);
    expect(datetimePopover.daysInMonth(2026, 2)).toBe(28);
    expect(datetimePopover.daysInMonth(2000, 2)).toBe(29);
    expect(datetimePopover.daysInMonth(1900, 2)).toBe(28);
    expect(datetimePopover.daysInMonth(2026, 4)).toBe(30);
    expect(datetimePopover.daysInMonth(2026, 1)).toBe(31);
    expect(datetimePopover.daysInMonth(2026, 13)).toBe(0);

    const dateOnly = datetimePopover.parseIsoDateTime('2026-12-20');
    expect(dateOnly).toMatchObject({
      kind: 'date',
      year: 2026,
      month: 12,
      day: 20,
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
      hasSeconds: false,
      hasMilliseconds: false,
      tzOffsetMinutes: null,
    });
    expect(dateOnly!.epochMs).toBe(Date.UTC(2026, 11, 20));
    expect(datetimePopover.formatIsoDateTime(dateOnly!)).toBe('2026-12-20');

    const timeOnly = datetimePopover.parseIsoDateTime('18:30:45.123');
    expect(timeOnly).toMatchObject({
      kind: 'time',
      hour: 18,
      minute: 30,
      second: 45,
      millisecond: 123,
      hasSeconds: true,
      hasMilliseconds: true,
      fractionalDigits: '123',
    });
    expect(timeOnly!.epochMs).toBe((((18 * 60 + 30) * 60 + 45) * 1000) + 123);
    expect(datetimePopover.formatIsoDateTime(timeOnly!)).toBe(
      '18:30:45.123',
    );

    const timeNoSeconds = datetimePopover.parseIsoDateTime('06:05');
    expect(timeNoSeconds).toMatchObject({
      kind: 'time',
      hour: 6,
      minute: 5,
      second: 0,
      hasSeconds: false,
    });
    expect(datetimePopover.formatIsoDateTime(timeNoSeconds!)).toBe('06:05');

    for (const invalid of [
      '2026-13-01',
      '2026-00-10',
      '2026-04-31',
      '2026-12-20T24:00:00Z',
      '2026-12-20T12:60:00Z',
      '2026-12-20T12:30:60Z',
      '18:30:99',
      '2026-12-20+08:00',
      '',
      'not-a-date',
    ]) {
      expect(datetimePopover.parseIsoDateTime(invalid), invalid).toBeNull();
    }
  });

  it('converts UTC <-> Local preserving epochMs, seconds, milliseconds and fractional digits', () => {
    const original = datetimePopover.parseIsoDateTime(
      '2026-12-20T18:30:45.123456Z',
    )!;
    const local = datetimePopover.convertDateTimeZone(original, 'local');
    expect(local.epochMs).toBe(original.epochMs);
    expect(local.second).toBe(45);
    expect(local.millisecond).toBe(123);
    expect(local.fractionalDigits).toBe('123456');
    expect(local.hasSeconds).toBe(original.hasSeconds);
    expect(local.hasMilliseconds).toBe(original.hasMilliseconds);

    const backToUtc = datetimePopover.convertDateTimeZone(local, 'utc');
    expect(backToUtc.epochMs).toBe(original.epochMs);
    expect(backToUtc.second).toBe(45);
    expect(backToUtc.millisecond).toBe(123);
    expect(backToUtc.fractionalDigits).toBe('123456');
    expect(backToUtc.hasSeconds).toBe(original.hasSeconds);
    expect(backToUtc.hasMilliseconds).toBe(original.hasMilliseconds);

    const formattedUtc = datetimePopover.formatIsoDateTime(backToUtc, {
      zone: 'utc',
    });
    expect(formattedUtc).toBe('2026-12-20T18:30:45.123456Z');
    const reparsed = datetimePopover.parseIsoDateTime(formattedUtc)!;
    expect(reparsed.epochMs).toBe(original.epochMs);

    // Offset-bearing input converts to exact UTC fields and epoch.
    const offset = datetimePopover.parseIsoDateTime(
      '2026-12-20T18:30:45+08:00',
    )!;
    const utc = datetimePopover.convertDateTimeZone(offset, 'utc');
    expect(utc).toMatchObject({
      hour: 10,
      minute: 30,
      second: 45,
      tzOffsetMinutes: 0,
      isUtc: true,
      epochMs: offset.epochMs,
    });
    expect(datetimePopover.formatIsoDateTime(utc, { zone: 'utc' })).toBe(
      '2026-12-20T10:30:45Z',
    );
    expect(
      datetimePopover.parseIsoDateTime(
        datetimePopover.formatIsoDateTime(utc, { zone: 'utc' }),
      )!.epochMs,
    ).toBe(offset.epochMs);
  });
});

describe('openDateTimePickerPopover', () => {
  function openPicker(
    opts: Partial<
      Parameters<typeof datetimePopover.openDateTimePickerPopover>[1]
    > = {},
  ) {
    const { stack, portal } = createPortalHarness();
    const anchor = doc.createElement('button');
    appendToBody(anchor);
    setRect(anchor, 100, 100, 120, 22);
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const handle = datetimePopover.openDateTimePickerPopover(portal as any, {
      anchor: { kind: 'dom', el: anchor as any },
      value: '2026-12-20T18:30:45Z',
      onPreview,
      onCommit,
      onCancel,
      ...opts,
    });
    return { stack, portal, anchor, handle, onPreview, onCommit, onCancel };
  }

  function appendToBody(el: any): any {
    doc.body.appendChild(el);
    return el;
  }

  it('supports draft/preview, Apply commit and Cancel without committing', () => {
    const { stack, portal, handle, onPreview, onCommit, onCancel } =
      openPicker();
    const panel = handle.panelEl;
    expect(handle.isOpen).toBe(true);

    const isoInput = find(panel, '[data-tt-iso-input]');
    expect(isoInput.getAttribute('type')).toBe('text');
    expect(isoInput.getAttribute('data-tt-text-input')).toBe('true');
    expect(isoInput.value).toBe('2026-12-20T18:30:45Z');

    isoInput.value = '2026-12-21T08:15:00Z';
    fire(isoInput, 'input');
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenCalled();
    const lastPreview = onPreview.mock.calls.at(-1);
    expect(lastPreview?.[0]).toBe('2026-12-21T08:15:00Z');
    expect(lastPreview?.[1].epochMs).toBe(Date.UTC(2026, 11, 21, 8, 15, 0));

    const apply = find(panel, '[data-tt-apply]');
    expect(apply.disabled).toBe(false);
    fire(apply, 'click');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0]?.[0]).toBe('2026-12-21T08:15:00Z');
    expect(onCommit.mock.calls[0]?.[1].epochMs).toBe(
      Date.UTC(2026, 11, 21, 8, 15, 0),
    );
    expect(onCancel).not.toHaveBeenCalled();
    expect(handle.isOpen).toBe(false);

    // Cancel path.
    const second = openPicker({ value: '2026-12-20T18:30:45Z' });
    const secondIso = find(second.handle.panelEl, '[data-tt-iso-input]');
    secondIso.value = '2026-12-22T09:00:00Z';
    fire(secondIso, 'input');
    expect(second.onCommit).not.toHaveBeenCalled();
    fire(find(second.handle.panelEl, '[data-tt-cancel]'), 'click');
    expect(second.onCommit).not.toHaveBeenCalled();
    expect(second.onCancel).toHaveBeenCalledTimes(1);
    expect(second.handle.isOpen).toBe(false);

    // Escape via the portal focus frame also cancels without committing.
    const third = openPicker();
    const thirdIso = find(third.handle.panelEl, '[data-tt-iso-input]');
    thirdIso.value = '2026-12-23T09:00:00Z';
    fire(thirdIso, 'input');
    expect(dispatchStackKey(third.stack, 'Escape')).toBe(true);
    expect(third.onCommit).not.toHaveBeenCalled();
    expect(third.onCancel).toHaveBeenCalledTimes(1);
    expect(third.handle.isOpen).toBe(false);

    portal.dispose();
    second.portal.dispose();
    third.portal.dispose();
  });

  it('disables Apply for live invalid ISO input and re-enables it when valid', () => {
    const { stack, portal, handle, onCommit } = openPicker();
    const panel = handle.panelEl;
    const isoInput = find(panel, '[data-tt-iso-input]');
    const apply = find(panel, '[data-tt-apply]');
    const validation = find(panel, '[data-tt-validation-message]');
    expect(validation.hasAttribute('hidden')).toBe(true);

    isoInput.value = '2026-02-29T10:00:00Z';
    fire(isoInput, 'input');
    expect(apply.disabled).toBe(true);
    expect(apply.hasAttribute('disabled')).toBe(true);
    expect(isoInput.getAttribute('aria-invalid')).toBe('true');
    expect(validation.hasAttribute('hidden')).toBe(false);
    expect(validation.textContent).toBe('Invalid ISO-8601 date/time');

    // Enter / Apply cannot commit while invalid.
    fire(apply, 'click');
    expect(onCommit).not.toHaveBeenCalled();
    expect(dispatchStackKey(stack, 'Enter')).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(handle.isOpen).toBe(true);

    const validIso = find(panel, '[data-tt-iso-input]');
    validIso.value = '2026-12-21T10:00:00Z';
    fire(validIso, 'input');
    expect(apply.disabled).toBe(false);
    expect(apply.hasAttribute('disabled')).toBe(false);
    expect(validIso.hasAttribute('aria-invalid')).toBe(false);
    expect(validation.hasAttribute('hidden')).toBe(true);

    fire(apply, 'click');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0]?.[0]).toBe('2026-12-21T10:00:00Z');
    portal.dispose();
  });

  it('toggles the Month/Year fast picker and closes it on Escape before closing the popover', () => {
    const { stack, portal, handle, onCancel, onCommit } = openPicker();
    const panel = handle.panelEl;
    const toggle = find(panel, '[data-tt-month-year-toggle]');
    const calendarBody = find(panel, '[data-tt-calendar-body]');
    const monthYearView = find(panel, '[data-tt-month-year-view]');

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(calendarBody.hasAttribute('hidden')).toBe(false);
    expect(monthYearView.hasAttribute('hidden')).toBe(true);

    fire(toggle, 'click');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(calendarBody.hasAttribute('hidden')).toBe(true);
    expect(monthYearView.hasAttribute('hidden')).toBe(false);

    // Escape closes only the sub-view first.
    expect(dispatchStackKey(stack, 'Escape')).toBe(true);
    expect(handle.isOpen).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(calendarBody.hasAttribute('hidden')).toBe(false);
    expect(monthYearView.hasAttribute('hidden')).toBe(true);

    // Second Escape closes the popover and cancels.
    expect(dispatchStackKey(stack, 'Escape')).toBe(true);
    expect(handle.isOpen).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    portal.dispose();
  });

  it('renders zero native <select> and zero native date/datetime-local inputs', () => {
    const { portal, handle } = openPicker({ mode: 'datetime' });
    const panel = handle.panelEl;
    expect(panel.querySelectorAll('select')).toHaveLength(0);
    const inputs = panel.querySelectorAll('input');
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      const type = input.getAttribute('type');
      expect(type).not.toBe('date');
      expect(type).not.toBe('datetime-local');
      expect(type).not.toBe('color');
    }
    portal.dispose();

    const datePicker = openPicker({ mode: 'date', value: '2026-12-20' });
    expect(datePicker.handle.panelEl.querySelectorAll('select')).toHaveLength(0);
    for (const input of datePicker.handle.panelEl.querySelectorAll('input')) {
      expect(input.getAttribute('type')).not.toBe('date');
      expect(input.getAttribute('type')).not.toBe('datetime-local');
    }
    datePicker.portal.dispose();
  });
});

// Note: helper declared below its first use above is hoisted (function declaration).

// ---------------------------------------------------------------------------
// 3. myers-diff.ts
// ---------------------------------------------------------------------------

describe('myers-diff', () => {
  it('reports equal inputs with zero edits, no hunks and an empty patch', () => {
    const diff = myersDiff.computeLineDiff('alpha\nbeta\ngamma', 'alpha\nbeta\ngamma');
    expect(diff.equal).toBe(true);
    expect(diff.additions).toBe(0);
    expect(diff.deletions).toBe(0);
    expect(diff.unchanged).toBe(3);
    expect(diff.lines.map((line) => line.kind)).toEqual([
      'context',
      'context',
      'context',
    ]);
    expect(diff.lines.map((line) => line.text)).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
    expect(myersDiff.groupDiffHunks(diff)).toEqual([]);
    expect(myersDiff.formatUnifiedPatch('alpha\nbeta', 'alpha\nbeta')).toBe('');

    const empty = myersDiff.computeLineDiff('', '');
    expect(empty.equal).toBe(true);
    expect(empty.lines).toEqual([]);
    expect(myersDiff.formatUnifiedPatch('', '')).toBe('');
  });

  it('handles insertions, deletions, replacements, CRLF normalization and prefix/suffix trimming', () => {
    const inserted = myersDiff.computeLineDiff('a\nb', 'a\nx\nb');
    expect(inserted.equal).toBe(false);
    expect(inserted.additions).toBe(1);
    expect(inserted.deletions).toBe(0);
    expect(inserted.unchanged).toBe(2);
    expect(inserted.lines.map((line) => line.kind)).toEqual([
      'context',
      'add',
      'context',
    ]);
    expect(inserted.lines[1]).toMatchObject({
      kind: 'add',
      text: 'x',
      oldLine: null,
      newLine: 2,
    });

    const deleted = myersDiff.computeLineDiff('a\nx\nb', 'a\nb');
    expect(deleted.additions).toBe(0);
    expect(deleted.deletions).toBe(1);
    expect(deleted.lines[1]).toMatchObject({
      kind: 'del',
      text: 'x',
      oldLine: 2,
      newLine: null,
    });

    const replaced = myersDiff.computeLineDiff('foo\nbar', 'foo\nbaz');
    expect(replaced.additions).toBe(1);
    expect(replaced.deletions).toBe(1);
    expect(replaced.lines.map((line) => line.kind)).toEqual([
      'context',
      'del',
      'add',
    ]);

    const crlf = myersDiff.computeLineDiff('a\r\nb\r\nc', 'a\nb\nc');
    expect(crlf.equal).toBe(true);
    expect(crlf.additions).toBe(0);
    expect(crlf.deletions).toBe(0);
    expect(crlf.lines.map((line) => line.text)).toEqual(['a', 'b', 'c']);

    const beforeLines = Array.from({ length: 10 }, (_, i) => `line-${i + 1}`);
    const afterLines = [...beforeLines];
    afterLines[4] = 'line-5-changed';
    const trimmed = myersDiff.computeLineDiff(
      beforeLines.join('\n'),
      afterLines.join('\n'),
    );
    expect(trimmed.additions).toBe(1);
    expect(trimmed.deletions).toBe(1);
    expect(trimmed.unchanged).toBe(9);
    expect(trimmed.lines).toHaveLength(11);
    // Prefix lines keep original numbering, suffix keeps both old/new numbering.
    expect(trimmed.lines.slice(0, 4).map((line) => line.oldLine)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(trimmed.lines.slice(-5).map((line) => line.oldLine)).toEqual([
      6, 7, 8, 9, 10,
    ]);
    expect(trimmed.lines.slice(-5).map((line) => line.newLine)).toEqual([
      6, 7, 8, 9, 10,
    ]);
  });

  it('attaches contiguous inline character diff spans on paired del+add lines', () => {
    const diff = myersDiff.computeLineDiff(
      'same\nconst value = "hello";\nnext',
      'same\nconst value = "world";\nnext',
    );
    const del = diff.lines.find((line) => line.kind === 'del');
    const add = diff.lines.find((line) => line.kind === 'add');
    expect(del).toBeDefined();
    expect(add).toBeDefined();
    expect(del!.spans).toBeDefined();
    expect(add!.spans).toBeDefined();

    for (const line of [del!, add!]) {
      const spans = line.spans!;
      expect(spans.length).toBeGreaterThan(0);
      expect(spans.map((span) => span.text).join('')).toBe(line.text);
      expect(spans.some((span) => span.changed)).toBe(true);
      for (const span of spans) {
        expect(span.text.length).toBeGreaterThan(0);
      }
    }

    // Unchanged lines do not receive inline spans.
    for (const line of diff.lines.filter((entry) => entry.kind === 'context')) {
      expect(line.spans).toBeUndefined();
    }

    // A second replacement shape: pure prefix/suffix common characters.
    const shortDiff = myersDiff.computeLineDiff('abcd', 'abXd');
    const shortDel = shortDiff.lines.find((line) => line.kind === 'del')!;
    const shortAdd = shortDiff.lines.find((line) => line.kind === 'add')!;
    for (const line of [shortDel, shortAdd]) {
      const spans = line.spans!;
      expect(spans.map((span) => span.text).join('')).toBe(line.text);
      expect(spans.some((span) => span.changed)).toBe(true);
    }
  });

  it('merges overlapping context windows and separates distant hunks with accurate ranges', () => {
    const beforeLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const afterLines = [...beforeLines];
    afterLines[2] = 'line 3 changed';
    afterLines[4] = 'line 5 changed';
    const mergedDiff = myersDiff.computeLineDiff(
      beforeLines.join('\n'),
      afterLines.join('\n'),
    );
    const mergedHunks = myersDiff.groupDiffHunks(mergedDiff, 2);
    expect(mergedHunks).toHaveLength(1);
    expect(mergedHunks[0]).toMatchObject({
      oldStart: 1,
      oldCount: 7,
      newStart: 1,
      newCount: 7,
    });
    expect(mergedHunks[0]!.lines).toHaveLength(9);

    const distantAfter = [...beforeLines];
    distantAfter[2] = 'line 3 changed';
    distantAfter[17] = 'line 18 changed';
    const distantDiff = myersDiff.computeLineDiff(
      beforeLines.join('\n'),
      distantAfter.join('\n'),
    );
    const distantHunks = myersDiff.groupDiffHunks(distantDiff, 2);
    expect(distantHunks).toHaveLength(2);
    expect(distantHunks[0]).toMatchObject({
      oldStart: 1,
      oldCount: 5,
      newStart: 1,
      newCount: 5,
    });
    expect(distantHunks[1]).toMatchObject({
      oldStart: 16,
      oldCount: 5,
      newStart: 16,
      newCount: 5,
    });
    expect(distantHunks[0]!.lines[0]!.text).toBe('line 1');
    expect(distantHunks[1]!.lines[0]!.text).toBe('line 16');
    expect(distantHunks[1]!.lines.at(-1)!.text).toBe('line 20');

    // Accepts a raw DiffLine[] as well as the result object.
    expect(myersDiff.groupDiffHunks(mergedDiff.lines, 2)).toEqual(mergedHunks);
  });

  it('formats valid unified patches with headers, hunk ranges and line prefixes', () => {
    const patch = myersDiff.formatUnifiedPatch(
      'a\nb\nc',
      'a\nB\nc',
      'sample.json',
    );
    expect(patch).toBe(
      [
        '--- a/sample.json',
        '+++ b/sample.json',
        '@@ -1,3 +1,3 @@',
        ' a',
        '-b',
        '+B',
        ' c',
        '',
      ].join('\n'),
    );
    expect(patch.startsWith('--- a/sample.json\n+++ b/sample.json\n')).toBe(true);
    expect(patch).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@$/m);
    for (const line of patch.split('\n').slice(3).filter((l) => l.length > 0)) {
      expect([' ', '+', '-']).toContain(line[0]);
    }

    const defaultNamePatch = myersDiff.formatUnifiedPatch('one', 'two');
    expect(defaultNamePatch).toContain('--- a/document\n+++ b/document\n');
    expect(defaultNamePatch).toContain('@@ -1,1 +1,1 @@\n');
    expect(defaultNamePatch).toContain('-one\n+two\n');

    const insertionPatch = myersDiff.formatUnifiedPatch(
      'one\nthree',
      'one\ntwo\nthree',
      'doc.txt',
      1,
    );
    expect(insertionPatch).toContain('@@ -1,2 +1,3 @@');
    expect(insertionPatch).toContain(' one\n+two\n three\n');
  });
});

// ---------------------------------------------------------------------------
// 4. highlighters.ts
// ---------------------------------------------------------------------------

function expectContiguousTokens(input: string, tokens: readonly any[]): void {
  let previousEnd = 0;
  let joined = '';
  for (const token of tokens) {
    expect(token.start).toBe(previousEnd);
    expect(token.end).toBeGreaterThan(token.start);
    expect(token.end).toBeLessThanOrEqual(input.length);
    expect(token.text).toBe(input.slice(token.start, token.end));
    joined += token.text;
    previousEnd = token.end;
  }
  expect(previousEnd).toBe(input.length);
  expect(joined).toBe(input);
  if (input.length === 0) {
    expect(tokens).toEqual([]);
  } else {
    expect(tokens[0]!.start).toBe(0);
  }
}

describe('highlighters', () => {
  it('tokenizes plain text and keeps the contiguous partition invariant', () => {
    expect(highlighters.tokenizePlain('')).toEqual([]);
    const tokens = highlighters.tokenizePlain('hello <world>\n');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({
      kind: 'plain',
      text: 'hello <world>\n',
      start: 0,
      end: 14,
    });
    expectContiguousTokens('hello <world>\n', tokens);
  });

  it('tokenizes JSONC keys, string values, comments, numbers, booleans, null and invalid strings', () => {
    const input = [
      '{',
      '  // line comment',
      '  "key": "value",',
      '  "num": -42.5,',
      '  "exp": 1e3,',
      '  "ok": true,',
      '  "no": null,',
      '  /* block comment */',
      '  "bad": "unterminated',
      '}',
    ].join('\n');
    const tokens = highlighters.tokenizeJsonc(input);
    expectContiguousTokens(input, tokens);
    const byText = (text: string) => tokens.find((token) => token.text === text);
    expect(byText('"key"')?.kind).toBe('key');
    expect(byText('"value"')?.kind).toBe('string');
    expect(byText('// line comment')?.kind).toBe('comment');
    expect(byText('/* block comment */')?.kind).toBe('comment');
    expect(byText('-42.5')?.kind).toBe('number');
    expect(byText('1e3')?.kind).toBe('number');
    expect(byText('true')?.kind).toBe('boolean');
    expect(byText('null')?.kind).toBe('null');
    expect(byText('"unterminated')?.kind).toBe('invalid');
    expect(tokens.some((token) => token.kind === 'punctuation')).toBe(true);
  });

  it('tokenizes JS keywords, functions, spread, strings/templates, comments, hex and BigInt numbers', () => {
    const input = [
      '// line comment',
      'const fn = (...args) => helper(0xFF, 123n, "hi", `tpl ${x}`);',
      '/* block comment */',
      'if (true) return null;',
    ].join('\n');
    const tokens = highlighters.tokenizeJs(input);
    expectContiguousTokens(input, tokens);
    const byText = (text: string) => tokens.find((token) => token.text === text);
    expect(byText('const')?.kind).toBe('keyword');
    expect(byText('...')?.kind).toBe('operator');
    expect(byText('=>')?.kind).toBe('operator');
    expect(byText('helper')?.kind).toBe('function');
    expect(byText('0xFF')?.kind).toBe('number');
    expect(byText('123n')?.kind).toBe('number');
    expect(byText('"hi"')?.kind).toBe('string');
    expect(byText('`tpl ${x}`')?.kind).toBe('string');
    expect(byText('// line comment')?.kind).toBe('comment');
    expect(byText('/* block comment */')?.kind).toBe('comment');
    expect(byText('if')?.kind).toBe('keyword');
    expect(byText('true')?.kind).toBe('boolean');
    expect(byText('return')?.kind).toBe('keyword');
    expect(byText('null')?.kind).toBe('null');
    expect(byText('fn')?.kind).toBe('plain');

    // Unterminated quotes are invalid and still partition the input.
    const malformed = 'const bad = "oops\nconst ok = 1;';
    const malformedTokens = highlighters.tokenizeJs(malformed);
    expectContiguousTokens(malformed, malformedTokens);
    expect(malformedTokens.some((token) => token.kind === 'invalid')).toBe(true);
  });

  it('partitions every tokenizer input strictly contiguously', () => {
    const samples = [
      '',
      '   \n\t  ',
      'plain text with symbols <>&"\'',
      '{ "a": [1, true, false, null, "x"] }',
      '// c\n/* d */\n{ bad: @ ?, "s": "ok" }',
      'const x = 0b1010n + 0o77 + 1_000.5e-2;',
      "let s = 'single'; let t = `multi\nline`;",
      'unterminated "string',
    ];
    for (const sample of samples) {
      expectContiguousTokens(sample, highlighters.tokenizePlain(sample));
      expectContiguousTokens(sample, highlighters.tokenizeJsonc(sample));
      expectContiguousTokens(sample, highlighters.tokenizeJs(sample));
    }
  });

  it('supports custom tokenizer registration overrides with LIFO dispose restoration', () => {
    const customA = (text: string) =>
      text.length === 0
        ? []
        : [{ kind: 'keyword' as const, text, start: 0, end: text.length }];
    const customB = (text: string) =>
      text.length === 0
        ? []
        : [{ kind: 'string' as const, text, start: 0, end: text.length }];

    expect(highlighters.getCodeTokenizer('plain')).toBe(
      highlighters.tokenizePlain,
    );
    expect(highlighters.getCodeTokenizer('jsonc')).toBe(
      highlighters.tokenizeJsonc,
    );
    expect(highlighters.getCodeTokenizer('js')).toBe(highlighters.tokenizeJs);
    expect(highlighters.getCodeTokenizer('ts')).toBe(highlighters.tokenizeJs);
    expect(highlighters.getCodeTokenizer('unknown-lang')).toBe(
      highlighters.tokenizePlain,
    );

    const disposeA = highlighters.registerCodeTokenizer('WaveLang', customA);
    const disposeB = highlighters.registerCodeTokenizer('wavelang', customB);
    try {
      expect(highlighters.getCodeTokenizer('WAVELANG')).toBe(customB);
      expect(highlighters.renderHighlightedHtml('token', 'wavelang')).toBe(
        '<span class="tt-tok-string">token</span>',
      );

      disposeB();
      expect(highlighters.getCodeTokenizer('wavelang')).toBe(customA);
      expect(highlighters.renderHighlightedHtml('token', 'wavelang')).toBe(
        '<span class="tt-tok-keyword">token</span>',
      );

      disposeA();
      expect(highlighters.getCodeTokenizer('wavelang')).toBe(
        highlighters.tokenizePlain,
      );
      // Idempotent double dispose.
      disposeA();
      expect(highlighters.getCodeTokenizer('wavelang')).toBe(
        highlighters.tokenizePlain,
      );
    } finally {
      disposeA();
      disposeB();
    }

    // Overriding a built-in language restores it after dispose.
    const disposeOverride = highlighters.registerCodeTokenizer(
      'jsonc',
      customA,
    );
    try {
      expect(highlighters.getCodeTokenizer('jsonc')).toBe(customA);
    } finally {
      disposeOverride();
    }
    expect(highlighters.getCodeTokenizer('jsonc')).toBe(
      highlighters.tokenizeJsonc,
    );
  });

  it('renders escaped HTML and appends a trailing newline sentinel', () => {
    expect(
      highlighters.renderHighlightedHtml(`<>&"'`, 'plain'),
    ).toBe('&lt;&gt;&amp;&quot;&#39;');
    expect(
      highlighters.renderHighlightedHtml('<tag attr="x">&\'</tag>', 'plain'),
    ).toBe('&lt;tag attr=&quot;x&quot;&gt;&amp;&#39;&lt;/tag&gt;');
    expect(highlighters.renderHighlightedHtml('abc', 'plain')).toBe('abc');
    expect(highlighters.renderHighlightedHtml('abc\n', 'plain')).toBe('abc\n ');
    expect(highlighters.renderHighlightedHtml('', 'plain')).toBe('');

    const jsHtml = highlighters.renderHighlightedHtml(
      'const x = "a<b";\n',
      'js',
    );
    expect(jsHtml).toContain('<span class="tt-tok-keyword">const</span>');
    expect(jsHtml).toContain(
      '<span class="tt-tok-string">&quot;a&lt;b&quot;</span>',
    );
    expect(jsHtml.endsWith(' ')).toBe(true);

    const jsonHtml = highlighters.renderHighlightedHtml('{"k":"v"}', 'jsonc');
    expect(jsonHtml).toContain('<span class="tt-tok-key">&quot;k&quot;</span>');
    expect(jsonHtml).toContain('<span class="tt-tok-string">&quot;v&quot;</span>');
  });
});

// ---------------------------------------------------------------------------
// 5. overlay-portal.ts
// ---------------------------------------------------------------------------

describe('overlay-portal', () => {
  function openBasicPortal(
    portal: ReturnType<typeof overlayPortal.createOverlayPortalManager>,
    opts: Partial<Parameters<typeof overlayPortal.createOverlayPortalManager>[0] & any> & {
      id?: string;
      render?: any;
    } = {},
  ) {
    const anchorEl = opts.anchor?.kind === 'dom' ? opts.anchor.el : null;
    const handle = portal.open({
      id: opts.id ?? 'portal-1',
      anchor:
        opts.anchor ??
        ({ kind: 'rect', rect: { x: 50, y: 60, width: 30, height: 10 } } as any),
      render:
        opts.render ??
        ((panel: any) => {
          panel.offsetWidth = 100;
          panel.offsetHeight = 50;
        }),
      ...opts,
    });
    return { handle, anchorEl };
  }

  it('lazily creates tt-portal-root on document.body with exact styles and removes it on dispose', () => {
    const { portal } = createPortalHarness();
    expect(portal.rootEl).toBeNull();
    expect(doc.querySelector('.tt-portal-root')).toBeNull();

    const { handle } = openBasicPortal(portal, { id: 'lazy-root' });
    const root = portal.rootEl;
    expect(root).not.toBeNull();
    expect(root!.className).toBe('tt-portal-root');
    expect(root!.getAttribute('data-tt-portal-root')).toBe('true');
    expect(root!.parentNode).toBe(doc.body);
    expect(root!.style.cssText).toBe(
      'position: fixed; inset: 0; pointer-events: none; z-index: var(--tt-z-portal-root, 900); contain: none; transform: none;',
    );
    expect(root!.style.cssText).toContain(
      'z-index: var(--tt-z-portal-root, 900);',
    );
    expect(root!.style.position).toBe('fixed');
    expect(root!.style.zIndex).toBe('var(--tt-z-portal-root, 900)');
    expect(root!.style.contain).toBe('none');
    expect(handle.isOpen).toBe(true);
    expect(handle.panelEl.parentNode).toBe(root);

    portal.dispose();
    expect(handle.isOpen).toBe(false);
    expect(portal.rootEl).toBeNull();
    expect(doc.querySelector('.tt-portal-root')).toBeNull();
    expect(doc.body.contains(handle.panelEl)).toBe(false);
  });

  it('maps portal layers to exact z-index values', () => {
    const { portal } = createPortalHarness();
    expect(overlayPortal.PORTAL_LAYER_Z_INDEX).toEqual({
      'inline-error': 910,
      completion: 925,
      popover: 940,
      'modal-popover': 985,
    });
    const layers = [
      ['inline-error', 910],
      ['completion', 925],
      ['popover', 940],
      ['modal-popover', 985],
    ] as const;
    for (const [index, [layer, zIndex]] of layers.entries()) {
      const handle = portal.open({
        id: `layer-${layer}`,
        anchor: { kind: 'rect', rect: { x: 10, y: 10 } },
        layer,
        render: (panel: any) => {
          panel.offsetWidth = 100;
          panel.offsetHeight = 50;
        },
      });
      expect(handle.panelEl.style.zIndex).toBe(String(zIndex));
      expect(handle.panelEl.getAttribute('data-portal-layer')).toBe(layer);
      expect(handle.panelEl.getAttribute('data-portal-id')).toBe(
        `layer-${layer}`,
      );
      expect(handle.panelEl.style.cssText).toContain(`z-index: ${zIndex};`);
      expect(handle.panelEl.style.boxShadow).toBe('none');
      void index;
    }
    portal.dispose();
  });

  it('gives nested parentPortalId popovers the submenu z-index 945 while top-level popovers stay at 940', () => {
    const { portal } = createPortalHarness();
    const parent = portal.open({
      id: 'root-menu',
      layer: 'popover',
      anchor: { kind: 'rect', rect: { x: 20, y: 30, width: 40, height: 20 } },
      render: (panel) => {
        const sized = panel as unknown as {
          offsetWidth: number;
          offsetHeight: number;
        };
        sized.offsetWidth = 120;
        sized.offsetHeight = 60;
      },
    });
    expect(parent.panelEl.style.zIndex).toBe('940');
    expect(parent.panelEl.style.cssText).toContain('z-index: 940;');

    const nested = portal.open({
      id: 'submenu-menu',
      layer: 'popover',
      parentPortalId: 'root-menu',
      anchor: { kind: 'rect', rect: { x: 160, y: 30, width: 40, height: 20 } },
      render: (panel) => {
        const sized = panel as unknown as {
          offsetWidth: number;
          offsetHeight: number;
        };
        sized.offsetWidth = 100;
        sized.offsetHeight = 50;
      },
    });
    expect(nested.panelEl.style.zIndex).toBe('945');
    expect(nested.panelEl.style.cssText).toContain('z-index: 945;');
    expect(nested.panelEl.style.cssText).not.toContain('z-index: 940;');

    const tokensCss = readFileSync(
      new URL('../src/tokens/tokens.css', import.meta.url),
      'utf8',
    );
    expect(tokensCss).toContain('--tt-z-submenu: 945;');

    portal.dispose();
  });

  it('positions dom, rect and world anchors via translate3d with exact zero-frame-lag world math', () => {
    const { portal } = createPortalHarness();
    win.innerWidth = 800;
    win.innerHeight = 600;

    // DOM anchor.
    const anchorEl = doc.createElement('button');
    doc.body.appendChild(anchorEl);
    setRect(anchorEl, 100, 100, 40, 20);
    const dom = portal.open({
      id: 'dom-anchor',
      anchor: { kind: 'dom', el: anchorEl as any },
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 60;
      },
    });
    expect(dom.panelEl.style.transform).toBe('translate3d(100px, 122px, 0)');
    expect(dom.panelEl.getAttribute('data-placement')).toBe('bottom-start');
    dom.close();

    // Rect anchor.
    const rect = portal.open({
      id: 'rect-anchor',
      anchor: { kind: 'rect', rect: { x: 50, y: 60, width: 30, height: 10 } },
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    expect(rect.panelEl.style.transform).toBe('translate3d(50px, 72px, 0)');
    expect(rect.panelEl.getAttribute('data-placement')).toBe('bottom-start');
    rect.close();

    // World anchor: hostRect + (worldRect - camera) * zoom with no rAF lag.
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    setRect(host, 200, 100, 500, 400);
    let camera = { x: 10, y: 20, zoom: 2 };
    const worldRect = { x: 50, y: 30, width: 20, height: 10 };
    let worldCallbacks: Array<() => void> = [];
    const world = portal.open({
      id: 'world-anchor',
      anchor: {
        kind: 'world',
        host: host as any,
        getWorldRect: () => worldRect,
        getCamera: () => camera,
      },
      subscribeCamera: (cb) => {
        worldCallbacks.push(cb);
        return () => {
          worldCallbacks = worldCallbacks.filter((entry) => entry !== cb);
        };
      },
      scrollBehavior: 'reposition',
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    // x = 200 + (50 - 10) * 2 = 280; y = 100 + (30 - 20) * 2 = 120; bottom = 120+20+2 = 142
    expect(world.panelEl.style.transform).toBe(
      'translate3d(280px, 142px, 0)',
    );

    camera = { x: 60, y: 20, zoom: 2 };
    for (const cb of [...worldCallbacks]) cb();
    // x = 200 + (50 - 60) * 2 = 180; y stays 142.
    expect(world.panelEl.style.transform).toBe(
      'translate3d(180px, 142px, 0)',
    );

    camera = { x: 0, y: 0, zoom: 1 };
    world.reposition();
    // x = 200 + 50 = 250; y = 100 + 30 = 130; bottom = 130 + 10 + 2 = 142.
    expect(world.panelEl.style.transform).toBe(
      'translate3d(250px, 142px, 0)',
    );

    world.close();
    portal.dispose();
  });

  it('flips viewport placement and clamps maxHeight/maxWidth', () => {
    const { portal } = createPortalHarness();
    win.innerWidth = 800;
    win.innerHeight = 600;

    const anchorEl = doc.createElement('button');
    doc.body.appendChild(anchorEl);
    setRect(anchorEl, 100, 520, 40, 20);
    const topFlipped = portal.open({
      id: 'flip-top',
      anchor: { kind: 'dom', el: anchorEl as any },
      maxHeight: 10000,
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 60;
      },
    });
    expect(topFlipped.panelEl.getAttribute('data-placement')).toBe(
      'top-start',
    );
    expect(topFlipped.panelEl.style.transform).toBe(
      'translate3d(100px, 458px, 0)',
    );
    // availableHeight for top placement = 520 - 6 - 2 = 512
    expect(topFlipped.panelEl.style.maxHeight).toBe('512px');
    expect(topFlipped.panelEl.style.maxWidth).toBe('788px');
    topFlipped.close();

    const explicitMax = portal.open({
      id: 'explicit-max',
      anchor: { kind: 'dom', el: anchorEl as any },
      maxHeight: 200,
      maxWidth: 180,
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 60;
      },
    });
    expect(explicitMax.panelEl.style.maxHeight).toBe('200px');
    expect(explicitMax.panelEl.style.maxWidth).toBe('180px');
    explicitMax.close();

    // Right edge start -> end flip.
    win.innerWidth = 500;
    win.innerHeight = 600;
    setRect(anchorEl, 430, 100, 40, 20);
    const rightFlipped = portal.open({
      id: 'flip-right',
      anchor: { kind: 'dom', el: anchorEl as any },
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 60;
      },
    });
    expect(rightFlipped.panelEl.getAttribute('data-placement')).toBe(
      'bottom-end',
    );
    expect(rightFlipped.panelEl.style.transform).toBe(
      'translate3d(370px, 122px, 0)',
    );
    rightFlipped.close();
    portal.dispose();
  });

  it('dismisses on camera or external scroll with scroll, repositions on camera scroll, and ignores scrolls inside the panel', () => {
    const { portal } = createPortalHarness();
    win.innerWidth = 800;
    win.innerHeight = 600;

    // dismiss + camera scroll.
    let cameraCallback: (() => void) | null = null;
    const onDismissClose = vi.fn();
    const dismissCamera = portal.open({
      id: 'dismiss-camera',
      anchor: { kind: 'rect', rect: { x: 10, y: 10, width: 20, height: 20 } },
      scrollBehavior: 'dismiss',
      subscribeCamera: (cb) => {
        cameraCallback = cb;
        return () => {};
      },
      onClose: onDismissClose,
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    cameraCallback!();
    expect(dismissCamera.isOpen).toBe(false);
    expect(onDismissClose).toHaveBeenCalledWith('scroll');

    // dismiss + external document scroll.
    const onExternalClose = vi.fn();
    const dismissExternal = portal.open({
      id: 'dismiss-external',
      anchor: { kind: 'rect', rect: { x: 10, y: 10, width: 20, height: 20 } },
      scrollBehavior: 'dismiss',
      onClose: onExternalClose,
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    doc.dispatchEvent(new MockEvent('scroll', { bubbles: true }));
    expect(dismissExternal.isOpen).toBe(false);
    expect(onExternalClose).toHaveBeenCalledWith('scroll');

    // scrolling inside the portal panel is ignored and does not dismiss.
    const onInsideClose = vi.fn();
    let insideChild: any = null;
    const inside = portal.open({
      id: 'inside-scroll',
      anchor: { kind: 'rect', rect: { x: 10, y: 10, width: 20, height: 20 } },
      scrollBehavior: 'dismiss',
      onClose: onInsideClose,
      render: (panel: any) => {
        insideChild = doc.createElement('div');
        panel.appendChild(insideChild);
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    insideChild.dispatchEvent(new MockEvent('scroll', { bubbles: true }));
    expect(inside.isOpen).toBe(true);
    expect(onInsideClose).not.toHaveBeenCalled();
    inside.close();

    // reposition + camera scroll updates the transform immediately.
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    setRect(host, 0, 0, 800, 600);
    let camera = { x: 0, y: 0, zoom: 1 };
    let repositionCallback: (() => void) | null = null;
    const repositionHandle = portal.open({
      id: 'reposition-camera',
      anchor: {
        kind: 'world',
        host: host as any,
        getWorldRect: () => ({ x: 100, y: 100, width: 20, height: 20 }),
        getCamera: () => camera,
      },
      scrollBehavior: 'reposition',
      subscribeCamera: (cb) => {
        repositionCallback = cb;
        return () => {};
      },
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    expect(repositionHandle.panelEl.style.transform).toBe(
      'translate3d(100px, 122px, 0)',
    );
    camera = { x: 30, y: 10, zoom: 1 };
    repositionCallback!();
    expect(repositionHandle.panelEl.style.transform).toBe(
      'translate3d(70px, 112px, 0)',
    );
    repositionHandle.close();

    // reposition + external document scroll also repositions.
    const externalReposition = portal.open({
      id: 'reposition-external',
      anchor: { kind: 'rect', rect: { x: 20, y: 30, width: 10, height: 10 } },
      scrollBehavior: 'reposition',
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    expect(externalReposition.panelEl.style.transform).toBe(
      'translate3d(20px, 42px, 0)',
    );
    const outer = doc.createElement('div');
    doc.body.appendChild(outer);
    // External scroll event target is not owned; reposition keeps panel open.
    outer.dispatchEvent(new MockEvent('scroll', { bubbles: true }));
    expect(externalReposition.isOpen).toBe(true);
    expect(externalReposition.panelEl.style.transform).toBe(
      'translate3d(20px, 42px, 0)',
    );
    externalReposition.close();
    portal.dispose();
  });

  it('renders a swallow backdrop that closes on pointerdown and prevents default', () => {
    const { portal } = createPortalHarness();
    const onClose = vi.fn();
    const handle = portal.open({
      id: 'swallow-portal',
      anchor: { kind: 'rect', rect: { x: 10, y: 10 } },
      layer: 'popover',
      outsideClick: 'swallow',
      onClose,
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });
    const root = portal.rootEl!;
    const backdrop = find(root, '[data-portal-backdrop="swallow-portal"]');
    expect(backdrop.style.position).toBe('fixed');
    expect(backdrop.style.inset).toBe('0');
    expect(backdrop.style.background).toBe('transparent');
    expect(backdrop.style.pointerEvents).toBe('auto');
    expect(backdrop.style.zIndex).toBe('940');

    const event = fire(backdrop, 'pointerdown');
    expect(event.defaultPrevented).toBe(true);
    expect(event.propagationStopped).toBe(true);
    expect(handle.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalledWith('outside');
    expect(root.querySelector('[data-portal-backdrop="swallow-portal"]')).toBeNull();
    portal.dispose();
  });

  it('handles passthrough outside clicks while keeping nested parentPortalId child and Shadow DOM nodes owned', () => {
    const { portal } = createPortalHarness();
    const parentClose = vi.fn();
    const childClose = vi.fn();
    let parentChildNode: any = null;
    let shadowHost: any = null;
    let shadowInner: any = null;
    const parent = portal.open({
      id: 'parent-portal',
      anchor: { kind: 'rect', rect: { x: 10, y: 10 } },
      outsideClick: 'passthrough',
      onClose: parentClose,
      render: (panel: any) => {
        parentChildNode = doc.createElement('div');
        parentChildNode.textContent = 'inside parent';
        panel.appendChild(parentChildNode);

        shadowHost = doc.createElement('div');
        const shadow = shadowHost.attachShadow({ mode: 'open' });
        shadowInner = doc.createElement('span');
        shadowInner.textContent = 'shadow child';
        shadow.appendChild(shadowInner);
        panel.appendChild(shadowHost);

        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });

    let childNode: any = null;
    let childShadowInner: any = null;
    const child = portal.open({
      id: 'child-portal',
      anchor: { kind: 'rect', rect: { x: 20, y: 20 } },
      parentPortalId: 'parent-portal',
      outsideClick: 'passthrough',
      onClose: childClose,
      render: (panel: any) => {
        childNode = doc.createElement('button');
        childNode.textContent = 'child';
        panel.appendChild(childNode);

        const childShadowHost = doc.createElement('div');
        const childShadow = childShadowHost.attachShadow({ mode: 'open' });
        childShadowInner = doc.createElement('span');
        childShadowInner.textContent = 'child shadow';
        childShadow.appendChild(childShadowInner);
        panel.appendChild(childShadowHost);

        panel.offsetWidth = 80;
        panel.offsetHeight = 40;
      },
    });

    expect(portal.containsOwnedNode(parentChildNode)).toBe(true);
    expect(portal.containsOwnedNode(childNode)).toBe(true);
    expect(portal.containsOwnedNode(childNode, 'parent-portal')).toBe(true);
    expect(portal.containsOwnedNode(childNode, 'child-portal')).toBe(true);
    expect(portal.containsOwnedNode(shadowInner, 'parent-portal')).toBe(true);
    expect(portal.containsOwnedNode(childShadowInner, 'parent-portal')).toBe(
      true,
    );
    expect(portal.containsOwnedNode(childShadowInner, 'child-portal')).toBe(
      true,
    );

    const outside = doc.createElement('div');
    doc.body.appendChild(outside);
    // Also ensure an unrelated body element is not owned.
    expect(portal.containsOwnedNode(outside, 'parent-portal')).toBe(false);

    // Clicking inside the child portal (owned transitively by parent) and on
    // its shadow DOM descendant must not close either portal.
    fire(childNode, 'pointerdown');
    expect(parent.isOpen).toBe(true);
    expect(child.isOpen).toBe(true);
    fire(childShadowInner, 'pointerdown');
    expect(parent.isOpen).toBe(true);
    expect(child.isOpen).toBe(true);
    expect(parentClose).not.toHaveBeenCalled();
    expect(childClose).not.toHaveBeenCalled();

    // Outside pointerdown closes both through the parent cascade.
    fire(outside, 'pointerdown');
    expect(parent.isOpen).toBe(false);
    expect(child.isOpen).toBe(false);
    expect(parentClose).toHaveBeenCalledWith('outside');
    expect(childClose).toHaveBeenCalledWith('outside');
    portal.dispose();
  });

  it('unwinds FocusLayer.Popover (4) before FocusLayer.Modal (3) on Escape and restores focus', () => {
    const { stack, portal } = createPortalHarness();
    const modalCancel = vi.fn();
    stack.push({
      id: 'modal-frame',
      layer: FocusLayer.Modal,
      onCancel: modalCancel,
    });

    const restoreEl = doc.createElement('button');
    doc.body.appendChild(restoreEl);
    const focusSpy = vi.spyOn(restoreEl, 'focus');
    const onClose = vi.fn();

    expect(FocusLayer.Popover).toBe(4);
    expect(FocusLayer.Modal).toBe(3);

    const handle = portal.open({
      id: 'popover-frame',
      anchor: { kind: 'rect', rect: { x: 10, y: 10 } },
      restoreFocusEl: restoreEl as any,
      onClose,
      render: (panel: any) => {
        panel.offsetWidth = 100;
        panel.offsetHeight = 50;
      },
    });

    expect(stack.activeLayer.peek()).toBe(FocusLayer.Popover);
    expect(stack.frames.map((frame) => frame.layer)).toEqual([
      FocusLayer.Modal,
      FocusLayer.Popover,
    ]);

    // First Escape unwinds only the Popover layer.
    expect(stack.escape()).toBe(true);
    expect(handle.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalledWith('escape');
    expect(modalCancel).not.toHaveBeenCalled();
    expect(stack.size).toBe(1);
    expect(stack.activeLayer.peek()).toBe(FocusLayer.Modal);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(doc.activeElement).toBe(restoreEl);

    // Second Escape unwinds the Modal layer.
    expect(stack.escape()).toBe(true);
    expect(modalCancel).toHaveBeenCalledTimes(1);
    expect(stack.size).toBe(0);
    portal.dispose();
  });
});

// ---------------------------------------------------------------------------
// 6. focus-bridge.ts Experiment E4 Zero-Leak Firewall
// ---------------------------------------------------------------------------

describe('focus-bridge Experiment E4 zero-leak firewall', () => {
  const FIREWALL_KEYS: Array<{ key: string; extra?: Record<string, unknown> }> =
    [
      { key: 'Backspace', extra: { code: 'Backspace' } },
      { key: 'a', extra: { code: 'KeyA', ctrlKey: true } },
      { key: 'w', extra: { code: 'KeyW' } },
      { key: 's', extra: { code: 'KeyS' } },
      { key: 'Escape', extra: { code: 'Escape' } },
    ];

  function createEditableTargets(): Array<{ name: string; el: any }> {
    const targets: Array<{ name: string; el: any }> = [];

    const inputHost = new ttInput.TtInputElement() as any;
    doc.body.appendChild(inputHost);
    const inputInner = find(inputHost.shadowRoot, 'input');
    inputHost.shadowRoot.activeElement = inputInner;
    targets.push({ name: 'shadow tt-input', el: inputInner });

    const codeHost = new ttCodeEditor.TtCodeEditorElement() as any;
    doc.body.appendChild(codeHost);
    const codeTextarea = find(codeHost.shadowRoot, '[part="textarea"]');
    codeHost.shadowRoot.activeElement = codeTextarea;
    targets.push({ name: 'shadow tt-code-editor', el: codeTextarea });

    for (const role of [
      'textbox',
      'combobox',
      'searchbox',
      'spinbutton',
    ]) {
      const div = doc.createElement('div');
      div.setAttribute('role', role);
      div.tabIndex = 0;
      doc.body.appendChild(div);
      targets.push({ name: `role=${role}`, el: div });
    }

    const dataAttr = doc.createElement('div');
    dataAttr.setAttribute('data-tt-text-input', 'true');
    doc.body.appendChild(dataAttr);
    targets.push({ name: 'data-tt-text-input', el: dataAttr });

    const contentEditable = doc.createElement('div');
    contentEditable.setAttribute('contenteditable', 'true');
    doc.body.appendChild(contentEditable);
    targets.push({ name: 'contenteditable=true', el: contentEditable });

    const contentEditableEmpty = doc.createElement('div');
    contentEditableEmpty.setAttribute('contenteditable', '');
    doc.body.appendChild(contentEditableEmpty);
    targets.push({ name: 'contenteditable=""', el: contentEditableEmpty });

    const contentEditableProp = doc.createElement('div');
    contentEditableProp.isContentEditable = true;
    doc.body.appendChild(contentEditableProp);
    targets.push({ name: 'isContentEditable', el: contentEditableProp });

    return targets;
  }

  it('leaks zero Backspace/Ctrl+A/w/s/Escape keystrokes to CanvasNav from every editable target shape', () => {
    const stack = new FocusStack();
    const canvasOnKey = vi.fn(() => true);
    const canvasOnCancel = vi.fn();
    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey: canvasOnKey,
      onCancel: canvasOnCancel,
    });

    const dispose = focusBridge.bindGlobalKeyboardToFocusStack(
      stack,
      doc as any,
    );
    try {
      const targets = createEditableTargets();
      for (const target of targets) {
        for (const { key, extra } of FIREWALL_KEYS) {
          const event = fire(target.el, 'keydown', {
            ...keyEventInit(key),
            ...extra,
          });
          expect(canvasOnKey, `${target.name} leaked ${key}`).not.toHaveBeenCalled();
          expect(canvasOnCancel).not.toHaveBeenCalled();
          expect(event.defaultPrevented, `${target.name} preventDefault ${key}`).toBe(false);
          expect(event.propagationStopped, `${target.name} stopPropagation ${key}`).toBe(false);
          expect(stack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
          expect(stack.size).toBe(1);
        }
      }
      expect(canvasOnKey).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('detects focused text inputs including Shadow DOM descent and still forwards non-editable keys to CanvasNav', () => {
    const inputHost = new ttInput.TtInputElement() as any;
    doc.body.appendChild(inputHost);
    const inputInner = find(inputHost.shadowRoot, 'input');
    inputInner.focus();
    expect(doc.activeElement).toBe(inputHost);
    expect(inputHost.shadowRoot.activeElement).toBe(inputInner);
    expect(focusBridge.isTextInputFocused(doc as any)).toBe(true);

    const plain = doc.createElement('div');
    doc.body.appendChild(plain);
    plain.focus();
    expect(focusBridge.isTextInputFocused(doc as any)).toBe(false);

    const stack = new FocusStack();
    const canvasOnKey = vi.fn(() => true);
    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey: canvasOnKey,
    });
    const dispose = focusBridge.bindGlobalKeyboardToFocusStack(
      stack,
      doc as any,
    );
    try {
      const event = fire(plain, 'keydown', keyEventInit('w', { code: 'KeyW' }));
      expect(canvasOnKey).toHaveBeenCalledTimes(1);
      expect(canvasOnKey.mock.calls[0]?.[0]).toMatchObject({
        key: 'w',
        code: 'KeyW',
      });
      expect(event.defaultPrevented).toBe(true);
      expect(event.propagationStopped).toBe(true);
    } finally {
      dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Custom Elements & Popovers
// ---------------------------------------------------------------------------

describe('openComboboxPopover and <tt-combobox>', () => {
  function makeComboboxOptions(count: number) {
    const labels = [
      'Alpha',
      'Beta',
      'Gamma',
      'Delta',
      'Epsilon',
      'Zeta',
      'Eta',
      'Theta',
      'Iota',
      'Kappa',
    ];
    return Array.from({ length: count }, (_, index) => ({
      id: `opt-${index}`,
      value: `value-${index}`,
      label: labels[index] ?? `Option ${index + 1}`,
    }));
  }

  it('auto-enables search when there are more than 7 options with data-tt-text-input and fuzzy <mark> highlighting', () => {
    const { portal } = createPortalHarness();
    const anchor = doc.createElement('button');
    doc.body.appendChild(anchor);
    setRect(anchor, 10, 10, 100, 22);
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const handle = ttCombobox.openComboboxPopover(portal as any, {
      id: 'auto-search',
      anchor: { kind: 'dom', el: anchor as any },
      options: makeComboboxOptions(8),
      onSelect,
      onCancel,
    });
    const panel = handle.panelEl;
    const searchInput = find(panel, 'input');
    expect(searchInput.getAttribute('data-tt-text-input')).toBe('true');
    expect(searchInput.getAttribute('type')).toBe('text');
    expect(panel.querySelectorAll('.tt-combo-row')).toHaveLength(8);

    searchInput.value = 'bet';
    fire(searchInput, 'input');
    const rows = panel.querySelectorAll('.tt-combo-row');
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const betaRow = rows.find((row: any) => row.textContent.includes('Beta'));
    expect(betaRow).toBeDefined();
    const marks = betaRow.querySelectorAll('mark');
    expect(marks.length).toBeGreaterThanOrEqual(1);
    expect(marks.map((mark: any) => mark.textContent).join('').toLowerCase()).toBe('bet');
    expect(marks[0].className).toBe('tt-combo-hl');

    // Keyboard selection from searchable popover.
    fire(searchInput, 'keydown', keyEventInit('Enter'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0].label).toBe('Beta');
    expect(onCancel).not.toHaveBeenCalled();
    expect(handle.isOpen).toBe(false);
    portal.dispose();
  });

  it('uses compact typeahead for <= 7 options with a 500ms buffer and no search input', () => {
    vi.useFakeTimers();
    const { portal } = createPortalHarness();
    const anchor = doc.createElement('button');
    doc.body.appendChild(anchor);
    const onSelect = vi.fn();
    const handle = ttCombobox.openComboboxPopover(portal as any, {
      id: 'compact-combo',
      anchor: { kind: 'dom', el: anchor as any },
      options: [
        { id: 'a', value: 'apple', label: 'Apple' },
        { id: 'b', value: 'banana', label: 'Banana' },
        { id: 'c', value: 'cherry', label: 'Cherry' },
      ],
      onSelect,
    });
    const panel = handle.panelEl;
    expect(panel.querySelector('input')).toBeNull();
    const rows = panel.querySelectorAll('.tt-combo-row');
    expect(rows).toHaveLength(3);
    expect(rows[0].getAttribute('data-active')).toBe('true');

    // Type 'b' -> active moves to Banana.
    fire(panel, 'keydown', keyEventInit('b'));
    expect(rows[1].getAttribute('data-active')).toBe('true');
    expect(rows[0].hasAttribute('data-active')).toBe(false);

    // After the 500ms typeahead buffer window, typing 'c' starts a new search.
    vi.advanceTimersByTime(500);
    fire(panel, 'keydown', keyEventInit('c'));
    const rowsAfterReset = panel.querySelectorAll('.tt-combo-row');
    expect(rowsAfterReset[2].getAttribute('data-active')).toBe('true');
    expect(rowsAfterReset[2].textContent).toContain('Cherry');

    fire(panel, 'keydown', keyEventInit('Escape'));
    expect(handle.isOpen).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    portal.dispose();
  });

  it('renders invalidCurrent warning indicators in rows and on the trigger', () => {
    const { portal } = createPortalHarness();
    const anchor = doc.createElement('button');
    doc.body.appendChild(anchor);
    const options = [
      {
        id: 'legacy',
        value: 'legacy',
        label: 'Legacy Value',
        invalidCurrent: true,
      },
      { id: 'other', value: 'other', label: 'Other' },
    ];
    const handle = ttCombobox.openComboboxPopover(portal as any, {
      id: 'invalid-row',
      anchor: { kind: 'dom', el: anchor as any },
      options,
      value: 'legacy',
      onSelect: vi.fn(),
    });
    const panel = handle.panelEl;
    const invalidRow = find(panel, '.tt-combo-row[data-invalid="true"]');
    expect(invalidRow.textContent).toContain('Legacy Value');
    const indicator = find(invalidRow, '.tt-combo-invalid');
    expect(indicator.getAttribute('data-invalid')).toBe('true');
    expect(indicator.getAttribute('title')).toBe('Invalid current value');
    expect(indicator.getAttribute('aria-label')).toBe('Invalid current value');
    handle.close();
    portal.dispose();

    const host = new ttCombobox.TtComboboxElement() as any;
    host.options = options;
    host.value = 'legacy';
    host.placeholder = 'Choose';
    doc.body.appendChild(host);
    const triggerInvalid = find(host.shadowRoot, '.invalid[data-invalid="true"]');
    expect(triggerInvalid.getAttribute('title')).toBe('Invalid current value');
    expect(find(host.shadowRoot, '.label').textContent).toBe('Legacy Value');
    // Trigger exposes the selected label and aria state.
    const trigger = find(host.shadowRoot, 'button.trigger');
    expect(trigger.getAttribute('role')).toBe('combobox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('supports ArrowUp/Down/Home/End/Enter/Tab/Escape keyboard navigation', () => {
    const { portal } = createPortalHarness();
    const anchor = doc.createElement('button');
    doc.body.appendChild(anchor);
    const options = [
      { id: 'a', value: 'a', label: 'Alpha' },
      { id: 'b', value: 'b', label: 'Beta' },
      { id: 'c', value: 'c', label: 'Gamma' },
      { id: 'd', value: 'd', label: 'Delta' },
    ];
    const activeOf = (panel: any) =>
      panel
        .querySelectorAll('.tt-combo-row')
        .find((row: any) => row.getAttribute('data-active') === 'true')
        ?.textContent ?? '';

    const onSelect = vi.fn();
    const handle = ttCombobox.openComboboxPopover(portal as any, {
      id: 'keyboard-nav',
      anchor: { kind: 'dom', el: anchor as any },
      options,
      onSelect,
    });
    const panel = handle.panelEl;
    expect(activeOf(panel)).toBe('Alpha');
    fire(panel, 'keydown', keyEventInit('ArrowDown'));
    expect(activeOf(panel)).toBe('Beta');
    fire(panel, 'keydown', keyEventInit('ArrowDown'));
    expect(activeOf(panel)).toBe('Gamma');
    fire(panel, 'keydown', keyEventInit('ArrowUp'));
    expect(activeOf(panel)).toBe('Beta');
    fire(panel, 'keydown', keyEventInit('Home'));
    expect(activeOf(panel)).toBe('Alpha');
    fire(panel, 'keydown', keyEventInit('End'));
    expect(activeOf(panel)).toBe('Delta');
    const enterEvent = fire(panel, 'keydown', keyEventInit('Enter'));
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0].value).toBe('d');
    expect(handle.isOpen).toBe(false);

    // Tab commits the active option.
    const tabSelect = vi.fn();
    const tabHandle = ttCombobox.openComboboxPopover(portal as any, {
      id: 'keyboard-tab',
      anchor: { kind: 'dom', el: anchor as any },
      options,
      onSelect: tabSelect,
    });
    const tabPanel = tabHandle.panelEl;
    fire(tabPanel, 'keydown', keyEventInit('ArrowDown'));
    const tabEvent = fire(tabPanel, 'keydown', keyEventInit('Tab'));
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(tabSelect).toHaveBeenCalledTimes(1);
    expect(tabSelect.mock.calls[0]?.[0].value).toBe('b');
    expect(tabHandle.isOpen).toBe(false);

    // Escape cancels and reports onCancel without selecting.
    const cancelHandler = vi.fn();
    const cancelSelect = vi.fn();
    const escapeHandle = ttCombobox.openComboboxPopover(portal as any, {
      id: 'keyboard-escape',
      anchor: { kind: 'dom', el: anchor as any },
      options,
      onSelect: cancelSelect,
      onCancel: cancelHandler,
    });
    const escapeEvent = fire(
      escapeHandle.panelEl,
      'keydown',
      keyEventInit('Escape'),
    );
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(escapeHandle.isOpen).toBe(false);
    expect(cancelSelect).not.toHaveBeenCalled();
    expect(cancelHandler).toHaveBeenCalledTimes(1);
    portal.dispose();
  });

  it('integrates with <tt-combobox> trigger opening, selection and change events', () => {
    const { portal } = createPortalHarness();
    const host = new ttCombobox.TtComboboxElement() as any;
    host.options = makeComboboxOptions(3);
    host.value = 'value-1';
    host.placeholder = 'Pick one';
    doc.body.appendChild(host);
    host.portal = portal;

    const changes = vi.fn();
    const ttChanges = vi.fn();
    host.addEventListener('change', changes);
    host.addEventListener('tt-change', ttChanges);

    const trigger = find(host.shadowRoot, 'button.trigger');
    expect(find(host.shadowRoot, '.label').textContent).toBe('Beta');
    fire(trigger, 'click');
    expect(host.isOpen).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const panel = portal.rootEl!.querySelector('.tt-portal-panel');
    expect(panel).not.toBeNull();
    const rows = panel.querySelectorAll('.tt-combo-row');
    fire(rows[2], 'click');
    expect(host.value).toBe('value-2');
    expect(host.isOpen).toBe(false);
    expect(find(host.shadowRoot, '.label').textContent).toBe('Gamma');
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    expect(ttChanges.mock.calls[0]?.[0].detail.value).toBe('value-2');
    expect(ttChanges.mock.calls[0]?.[0].detail.option.label).toBe('Gamma');
    portal.dispose();
  });
});

describe('<tt-select>', () => {
  it('renders zero native <select> elements inside Shadow DOM and mirrors light <option> children', () => {
    const host = new ttSelect.TtSelectElement() as any;
    const optA = doc.createElement('option');
    optA.setAttribute('value', 'a');
    optA.textContent = 'Alpha';
    const optB = doc.createElement('option');
    optB.setAttribute('value', 'b');
    optB.textContent = 'Beta';
    optB.setAttribute('selected', '');
    const optC = doc.createElement('option');
    optC.setAttribute('value', 'c');
    optC.textContent = 'Gamma';
    optC.setAttribute('disabled', '');
    host.append(optA, optB, optC);
    doc.body.appendChild(host);

    expect(host.shadowRoot.querySelectorAll('select')).toHaveLength(0);
    expect(
      host.shadowRoot
        .querySelectorAll('*')
        .every((el: any) => el.tagName !== 'SELECT'),
    ).toBe(true);
    expect(host.options).toEqual([
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta' },
      { value: 'c', label: 'Gamma', disabled: true },
    ]);
    expect(host.value).toBe('b');
    expect(find(host.shadowRoot, '.label').textContent).toBe('Beta');
    expect(host.shadowRoot.querySelectorAll('select')).toHaveLength(0);

    // Imperative options override and disable-aware display.
    host.options = [
      { value: 'x', label: 'X Ray' },
      { value: 'y', label: 'Yankee', disabled: true },
    ];
    host.value = 'y';
    expect(host.options).toEqual([
      { value: 'x', label: 'X Ray' },
      { value: 'y', label: 'Yankee', disabled: true },
    ]);
    expect(find(host.shadowRoot, '.label').textContent).toBe('Yankee');
    expect(host.shadowRoot.querySelectorAll('select')).toHaveLength(0);
  });

  it('opens a custom popover and emits change + tt-change on selection without native select', () => {
    const { portal } = createPortalHarness();
    const host = new ttSelect.TtSelectElement() as any;
    host.options = [
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta' },
      { value: 'c', label: 'Gamma' },
    ];
    host.value = 'a';
    host.placeholder = 'Choose';
    doc.body.appendChild(host);
    host.portal = portal;

    const changes = vi.fn();
    const ttChanges = vi.fn();
    host.addEventListener('change', changes);
    host.addEventListener('tt-change', ttChanges);

    const trigger = find(host.shadowRoot, 'button.trigger');
    setRect(trigger, 40, 40, 160, 22);
    fire(trigger, 'click');
    expect(host.isOpen).toBe(true);
    const panel = portal.rootEl!.querySelector('.tt-portal-panel');
    expect(panel).not.toBeNull();
    expect(panel.querySelectorAll('select')).toHaveLength(0);
    const rows = panel.querySelectorAll('.tt-combo-row');
    expect(rows).toHaveLength(3);
    fire(rows[1], 'click');
    expect(host.value).toBe('b');
    expect(host.isOpen).toBe(false);
    expect(find(host.shadowRoot, '.label').textContent).toBe('Beta');
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    expect(ttChanges.mock.calls[0]?.[0].detail).toEqual({ value: 'b' });
    expect(portal.rootEl!.querySelector('.tt-portal-panel')).toBeNull();
    portal.dispose();
  });
});

describe('<tt-toggle> and <tt-segmented>', () => {
  it('toggles <tt-toggle> on click, Space and Enter and emits tt-change', () => {
    const host = new ttToggle.TtToggleElement() as any;
    host.label = 'Enable feature';
    host.hue = 'green';
    doc.body.appendChild(host);
    const button = find(host.shadowRoot, 'button.toggle');
    expect(button.getAttribute('role')).toBe('switch');
    expect(button.getAttribute('aria-checked')).toBe('false');
    expect(host.checked).toBe(false);

    const changes = vi.fn();
    const ttChanges = vi.fn();
    host.addEventListener('change', changes);
    host.addEventListener('tt-change', ttChanges);

    fire(button, 'click');
    expect(host.checked).toBe(true);
    expect(button.getAttribute('aria-checked')).toBe('true');
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    expect(ttChanges.mock.calls[0]?.[0].detail).toEqual({ checked: true });

    const spaceEvent = fire(button, 'keydown', keyEventInit(' '));
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(host.checked).toBe(false);
    expect(button.getAttribute('aria-checked')).toBe('false');
    expect(changes).toHaveBeenCalledTimes(2);
    expect(ttChanges.mock.calls[1]?.[0].detail).toEqual({ checked: false });

    const enterEvent = fire(button, 'keydown', keyEventInit('Enter'));
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(host.checked).toBe(true);
    expect(button.getAttribute('aria-checked')).toBe('true');
    expect(changes).toHaveBeenCalledTimes(3);
    expect(ttChanges.mock.calls[2]?.[0].detail).toEqual({ checked: true });
  });

  it('selects <tt-segmented> options by click and ArrowLeft/Right/Home/End with tt-change', () => {
    const host = new ttToggle.TtSegmentedElement() as any;
    host.options = [
      { value: 'a', label: 'Alpha' },
      { value: 'b', label: 'Beta' },
      { value: 'c', label: 'Gamma' },
    ];
    host.value = 'a';
    doc.body.appendChild(host);

    const group = find(host.shadowRoot, '.group');
    const buttons = host.shadowRoot.querySelectorAll('button[data-value]');
    expect(buttons).toHaveLength(3);
    expect(buttons[0].getAttribute('aria-checked')).toBe('true');
    expect(buttons[1].getAttribute('aria-checked')).toBe('false');

    const changes = vi.fn();
    const ttChanges = vi.fn();
    host.addEventListener('change', changes);
    host.addEventListener('tt-change', ttChanges);

    fire(buttons[1], 'click');
    expect(host.value).toBe('b');
    expect(buttons[1].getAttribute('aria-checked')).toBe('true');
    expect(buttons[0].getAttribute('aria-checked')).toBe('false');
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    expect(ttChanges.mock.calls[0]?.[0].detail).toEqual({ value: 'b' });

    // ArrowRight from b -> c.
    const rightEvent = fire(group, 'keydown', keyEventInit('ArrowRight'));
    expect(rightEvent.defaultPrevented).toBe(true);
    expect(host.value).toBe('c');
    expect(ttChanges.mock.calls.at(-1)?.[0].detail).toEqual({ value: 'c' });

    // ArrowLeft from c -> b.
    fire(group, 'keydown', keyEventInit('ArrowLeft'));
    expect(host.value).toBe('b');

    // Home -> a.
    fire(group, 'keydown', keyEventInit('Home'));
    expect(host.value).toBe('a');

    // End -> c.
    fire(group, 'keydown', keyEventInit('End'));
    expect(host.value).toBe('c');

    // Wrap-around: ArrowRight from c -> a, ArrowLeft from a -> c.
    fire(group, 'keydown', keyEventInit('ArrowRight'));
    expect(host.value).toBe('a');
    fire(group, 'keydown', keyEventInit('ArrowLeft'));
    expect(host.value).toBe('c');
    expect(changes.mock.calls.length).toBeGreaterThanOrEqual(6);
  });
});

describe('<tt-input>', () => {
  it('supports invalid, error, clearable/tt-clear and data-tt-text-input attributes', () => {
    const host = new ttInput.TtInputElement() as any;
    host.setAttribute('value', 'hello');
    host.placeholder = 'Type here';
    doc.body.appendChild(host);
    const inner = find(host.shadowRoot, 'input');
    expect(inner.getAttribute('data-tt-text-input')).toBe('true');
    expect(inner.type).toBe('text');
    expect(inner.value).toBe('hello');

    host.invalid = true;
    expect(inner.classList.contains('invalid')).toBe(true);
    expect(inner.getAttribute('aria-invalid')).toBe('true');

    host.invalid = false;
    expect(inner.classList.contains('invalid')).toBe(false);
    expect(inner.hasAttribute('aria-invalid')).toBe(false);

    host.error = 'Name is required';
    expect(inner.classList.contains('invalid')).toBe(true);
    expect(inner.getAttribute('aria-invalid')).toBe('true');
    const errorEl = find(host.shadowRoot, '.error');
    expect(errorEl.textContent).toBe('Name is required');
    expect(errorEl.getAttribute('role')).toBe('alert');
    expect(errorEl.getAttribute('id')).toBe('tt-input-error');
    expect(inner.getAttribute('aria-describedby')).toBe('tt-input-error');

    host.error = '';
    expect(host.shadowRoot.querySelector('.error')).toBeNull();
    expect(inner.hasAttribute('aria-describedby')).toBe(false);

    host.clearable = true;
    const clearButton = find(host.shadowRoot, '.clear');
    expect(clearButton.getAttribute('aria-label')).toBe('Clear');
    const ttClearEvents: any[] = [];
    host.addEventListener('tt-clear', (event: any) => ttClearEvents.push(event));
    fire(clearButton, 'click');
    expect(host.value).toBe('');
    expect(inner.value).toBe('');
    expect(ttClearEvents).toHaveLength(1);
    expect(ttClearEvents[0].detail).toEqual({ value: '' });
    expect(host.shadowRoot.querySelector('.clear')).toBeNull();

    // Clear button is not rendered when empty.
    expect(host.shadowRoot.querySelector('.clear')).toBeNull();
  });

  it('normalizes forbidden native input types (color/date/datetime-local) to text', () => {
    const host = new ttInput.TtInputElement() as any;
    doc.body.appendChild(host);
    const inner = find(host.shadowRoot, 'input');
    for (const forbidden of [
      'color',
      'date',
      'datetime-local',
      'time',
      'month',
      'week',
    ]) {
      host.setAttribute('type', forbidden);
      expect(host.type).toBe('text');
      expect(inner.type).toBe('text');
      host.type = forbidden;
      expect(host.type).toBe('text');
      expect(inner.type).toBe('text');
    }
    // Allowed text/search types remain intact.
    host.type = 'search';
    expect(host.type).toBe('search');
    expect(inner.type).toBe('search');
    host.type = 'text';
    expect(inner.getAttribute('data-tt-text-input')).toBe('true');
  });
});

describe('number stepping and scrubber controls', () => {
  it('steps BigInt-safe 64-bit integers and cleans up float precision', () => {
    expect(ttNumberInput.stepNumberString('9007199254740993', 1, 1)).toBe(
      '9007199254740994',
    );
    expect(ttNumberInput.stepNumberString('9007199254740993', -1, 1)).toBe(
      '9007199254740992',
    );
    expect(
      ttNumberInput.stepNumberString('9007199254740993', 3, 1),
    ).toBe('9007199254740996');
    expect(
      ttNumberInput.stepNumberString('18446744073709551615', 1, 1),
    ).toBe('18446744073709551616');

    expect(ttNumberInput.stepNumberString('0.1', 2, 0.1)).toBe('0.3');
    expect(ttNumberInput.stepNumberString('0.1', 1, 0.2)).toBe('0.3');
    expect(ttNumberInput.stepNumberString('0.3', -1, 0.1)).toBe('0.2');
    expect(ttNumberInput.stepNumberString('', 1, 1)).toBe('1');
    expect(
      ttNumberInput.stepNumberString('10', -5, 1, { min: 6, max: 8 }),
    ).toBe('6');
    expect(
      ttNumberInput.stepNumberString('10', 5, 1, { min: 6, max: 8 }),
    ).toBe('8');
    expect(ttNumberInput.stepNumberString('1.234', 1, 0.001, { precision: 3 })).toBe(
      '1.235',
    );
  });

  function makeScrubber(
    value = '10',
    extra: Partial<
      Parameters<typeof ttNumberInput.createNumberScrubberControl>[0]
    > = {},
  ) {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const handle = ttNumberInput.createNumberScrubberControl(
      {
        value,
        step: 1,
        onPreview,
        onCommit,
        onCancel,
        ...extra,
      },
      false,
    );
    doc.body.appendChild(handle.el);
    const handleEl = find(handle.el, '.tt-num-handle');
    const readout = find(handle.el, '.tt-num-readout');
    const input = find(handle.el, '.tt-num-edit');
    const valueSpan = find(handle.el, '.tt-num-value');
    return { handle, handleEl, readout, input, valueSpan, onPreview, onCommit, onCancel };
  }

  it('drag-scrubs with preview and atomically commits once on pointer release', () => {
    const { handle, handleEl, input, valueSpan, onPreview, onCommit, onCancel } =
      makeScrubber('10');
    void input;
    fire(handleEl, 'pointerdown', {
      button: 0,
      pointerId: 1,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 1, clientX: 112 });
    expect(onPreview).toHaveBeenLastCalledWith('13');
    expect(valueSpan.textContent).toBe('13');
    expect(onCommit).not.toHaveBeenCalled();

    fire(win as any, 'pointermove', { pointerId: 1, clientX: 120 });
    expect(onPreview).toHaveBeenLastCalledWith('15');
    expect(valueSpan.textContent).toBe('15');
    expect(onCommit).not.toHaveBeenCalled();

    fire(win as any, 'pointerup', { pointerId: 1, clientX: 120 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('15');
    expect(onCancel).not.toHaveBeenCalled();
    expect(valueSpan.textContent).toBe('15');
    expect(handle.el.classList.contains('editing')).toBe(false);

    // Extra pointer events after release are ignored.
    fire(win as any, 'pointerup', { pointerId: 1, clientX: 120 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    handle.dispose();
  });

  it('applies Shift x10 and Alt x0.1 drag multipliers', () => {
    const shiftScrub = makeScrubber('10');
    fire(shiftScrub.handleEl, 'pointerdown', {
      button: 0,
      pointerId: 2,
      clientX: 100,
    });
    fire(win as any, 'pointermove', {
      pointerId: 2,
      clientX: 108,
      shiftKey: true,
    });
    expect(shiftScrub.valueSpan.textContent).toBe('30');
    expect(shiftScrub.onPreview).toHaveBeenLastCalledWith('30');
    fire(win as any, 'pointerup', {
      pointerId: 2,
      clientX: 108,
      shiftKey: true,
    });
    expect(shiftScrub.onCommit).toHaveBeenCalledWith('30');
    shiftScrub.handle.dispose();

    const altScrub = makeScrubber('10');
    fire(altScrub.handleEl, 'pointerdown', {
      button: 0,
      pointerId: 3,
      clientX: 100,
    });
    fire(win as any, 'pointermove', {
      pointerId: 3,
      clientX: 140,
      altKey: true,
    });
    expect(altScrub.valueSpan.textContent).toBe('11');
    expect(altScrub.onPreview).toHaveBeenLastCalledWith('11');
    fire(win as any, 'pointerup', {
      pointerId: 3,
      clientX: 140,
      altKey: true,
    });
    expect(altScrub.onCommit).toHaveBeenCalledWith('11');
    altScrub.handle.dispose();
  });

  it('cancels a drag with Escape without committing and restores the starting value', () => {
    const { handle, handleEl, valueSpan, onPreview, onCommit, onCancel } =
      makeScrubber('10');
    fire(handleEl, 'pointerdown', {
      button: 0,
      pointerId: 4,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 4, clientX: 120 });
    expect(valueSpan.textContent).toBe('15');
    expect(onPreview).toHaveBeenLastCalledWith('15');

    const escapeEvent = fire(win as any, 'keydown', keyEventInit('Escape'));
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenLastCalledWith('10');
    expect(valueSpan.textContent).toBe('10');

    fire(win as any, 'pointerup', { pointerId: 4, clientX: 120 });
    expect(onCommit).not.toHaveBeenCalled();
    handle.dispose();
  });

  it('enters inline edit on a click without drag and commits on Enter', () => {
    const { handle, readout, input, valueSpan, onCommit, onCancel } =
      makeScrubber('10');
    fire(readout, 'pointerdown', {
      button: 0,
      pointerId: 5,
      clientX: 100,
    });
    fire(win as any, 'pointerup', { pointerId: 5, clientX: 101 });
    expect(handle.el.classList.contains('editing')).toBe(true);
    expect(input.value).toBe('10');
    expect(doc.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(2);

    input.value = '20';
    const enterEvent = fire(
      input,
      'keydown',
      keyEventInit('Enter'),
      { bubbles: false },
    );
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(handle.el.classList.contains('editing')).toBe(false);
    expect(valueSpan.textContent).toBe('20');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('20');
    expect(onCancel).not.toHaveBeenCalled();

    // Direct readout click also enters edit; Escape cancels without commit.
    fire(readout, 'click');
    expect(handle.el.classList.contains('editing')).toBe(true);
    input.value = '99';
    const editEscape = fire(
      input,
      'keydown',
      keyEventInit('Escape'),
      { bubbles: false },
    );
    expect(editEscape.defaultPrevented).toBe(true);
    expect(handle.el.classList.contains('editing')).toBe(false);
    expect(valueSpan.textContent).toBe('20');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    handle.dispose();
  });

  it('integrates scrubber previews/commits with <tt-number-input> events and attributes', () => {
    const host = new ttNumberInput.TtNumberInputElement() as any;
    host.setAttribute('step', '1');
    host.setAttribute('value', '9');
    host.setAttribute('unit', 'px');
    doc.body.appendChild(host);
    expect(host.value).toBe('9');
    expect(host.numericValue).toBe(9);
    expect(find(host.shadowRoot, '.tt-num-value').textContent).toBe('9');
    expect(find(host.shadowRoot, '.tt-num-unit').textContent).toBe('px');

    const ttInputs = vi.fn();
    const ttChanges = vi.fn();
    const changes = vi.fn();
    host.addEventListener('tt-input', ttInputs);
    host.addEventListener('tt-change', ttChanges);
    host.addEventListener('change', changes);

    const handleEl = find(host.shadowRoot, '.tt-num-handle');
    fire(handleEl, 'pointerdown', {
      button: 0,
      pointerId: 6,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 6, clientX: 108 });
    expect(ttInputs).toHaveBeenCalled();
    expect(ttInputs.mock.calls.at(-1)?.[0].detail).toEqual({ value: '11' });
    expect(ttChanges).not.toHaveBeenCalled();

    fire(win as any, 'pointerup', { pointerId: 6, clientX: 108 });
    expect(host.value).toBe('11');
    expect(ttChanges).toHaveBeenCalledTimes(1);
    expect(ttChanges.mock.calls[0]?.[0].detail).toEqual({ value: '11' });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(find(host.shadowRoot, '.tt-num-value').textContent).toBe('11');
  });

  it('never scrubs when dragging across .tt-num-readout and suppresses the trailing click', () => {
    const { handle, readout, input, valueSpan, onPreview, onCommit } =
      makeScrubber('10');
    fire(readout, 'pointerdown', {
      button: 0,
      pointerId: 14,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 14, clientX: 160 });
    fire(win as any, 'pointerup', { pointerId: 14, clientX: 160 });
    expect(onPreview).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(valueSpan.textContent).toBe('10');
    expect(handle.el.classList.contains('editing')).toBe(false);

    // The synthetic click that follows a readout drag is suppressed.
    fire(readout, 'click');
    expect(handle.el.classList.contains('editing')).toBe(false);
    expect(onPreview).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();

    // A fresh click with dx <= 3 enters edit mode cleanly.
    fire(readout, 'pointerdown', {
      button: 0,
      pointerId: 15,
      clientX: 100,
    });
    fire(win as any, 'pointerup', { pointerId: 15, clientX: 102 });
    expect(handle.el.classList.contains('editing')).toBe(true);
    expect(input.value).toBe('10');
    expect(doc.activeElement).toBe(input);
    fire(readout, 'click');
    expect(handle.el.classList.contains('editing')).toBe(true);
    handle.dispose();
  });

  it('gates scrubbing and inline edit on armed state for controls and <tt-number-input>, dispatching tt-select when unarmed', () => {
    const onSelect = vi.fn();
    const { handle, handleEl, readout, input, valueSpan, onPreview, onCommit } =
      makeScrubber('10', { armed: false, onSelect });
    expect(handle.el.classList.contains('unarmed')).toBe(true);

    fire(handleEl, 'pointerdown', {
      button: 0,
      pointerId: 20,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 20, clientX: 120 });
    fire(win as any, 'pointerup', { pointerId: 20, clientX: 120 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onPreview).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(valueSpan.textContent).toBe('10');
    expect(handle.el.classList.contains('editing')).toBe(false);

    // Pointerdown + drag + click on the readout only selects once.
    fire(readout, 'pointerdown', {
      button: 0,
      pointerId: 21,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 21, clientX: 160 });
    fire(win as any, 'pointerup', { pointerId: 21, clientX: 160 });
    fire(readout, 'click');
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onPreview).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(handle.el.classList.contains('editing')).toBe(false);

    const enterUnarmed = fire(readout, 'keydown', keyEventInit('Enter'));
    expect(enterUnarmed.defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(handle.el.classList.contains('editing')).toBe(false);

    const f2Unarmed = fire(readout, 'keydown', keyEventInit('F2'));
    expect(f2Unarmed.defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(4);
    expect(handle.el.classList.contains('editing')).toBe(false);

    handle.setArmed(true);
    expect(handle.el.classList.contains('unarmed')).toBe(false);
    fire(handleEl, 'pointerdown', {
      button: 0,
      pointerId: 22,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 22, clientX: 112 });
    expect(onPreview).toHaveBeenLastCalledWith('13');
    fire(win as any, 'pointerup', { pointerId: 22, clientX: 112 });
    expect(onCommit).toHaveBeenCalledWith('13');
    expect(valueSpan.textContent).toBe('13');
    fire(readout, 'pointerdown', {
      button: 0,
      pointerId: 23,
      clientX: 100,
    });
    fire(win as any, 'pointerup', { pointerId: 23, clientX: 101 });
    expect(handle.el.classList.contains('editing')).toBe(true);
    expect(input.value).toBe('13');
    handle.dispose();

    const host = new ttNumberInput.TtNumberInputElement() as any;
    host.setAttribute('value', '10');
    host.setAttribute('step', '1');
    host.setAttribute('armed', 'false');
    doc.body.appendChild(host);
    expect(host.armed).toBe(false);
    const hostRoot = find(host.shadowRoot, '.tt-num');
    const hostHandle = find(hostRoot, '.tt-num-handle');
    const hostReadout = find(hostRoot, '.tt-num-readout');
    expect(hostRoot.classList.contains('unarmed')).toBe(true);

    const selects = vi.fn();
    const inputs = vi.fn();
    const changes = vi.fn();
    host.addEventListener('tt-select', selects);
    host.addEventListener('tt-input', inputs);
    host.addEventListener('change', changes);

    fire(hostHandle, 'pointerdown', {
      button: 0,
      pointerId: 30,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 30, clientX: 130 });
    fire(win as any, 'pointerup', { pointerId: 30, clientX: 130 });
    expect(selects).toHaveBeenCalledTimes(1);
    expect(inputs).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
    expect(host.value).toBe('10');
    expect(hostRoot.classList.contains('editing')).toBe(false);

    fire(hostReadout, 'pointerdown', {
      button: 0,
      pointerId: 31,
      clientX: 100,
    });
    fire(hostReadout, 'click');
    expect(selects).toHaveBeenCalledTimes(2);
    expect(hostRoot.classList.contains('editing')).toBe(false);
    expect(host.value).toBe('10');

    const hostEnter = fire(hostReadout, 'keydown', keyEventInit('Enter'));
    expect(hostEnter.defaultPrevented).toBe(true);
    expect(selects).toHaveBeenCalledTimes(3);
    expect(hostRoot.classList.contains('editing')).toBe(false);

    const hostF2 = fire(hostReadout, 'keydown', keyEventInit('F2'));
    expect(hostF2.defaultPrevented).toBe(true);
    expect(selects).toHaveBeenCalledTimes(4);
    expect(hostRoot.classList.contains('editing')).toBe(false);

    host.armed = true;
    expect(host.armed).toBe(true);
    expect(hostRoot.classList.contains('unarmed')).toBe(false);
    fire(hostHandle, 'pointerdown', {
      button: 0,
      pointerId: 32,
      clientX: 100,
    });
    fire(win as any, 'pointermove', { pointerId: 32, clientX: 112 });
    expect(inputs).toHaveBeenCalled();
    expect(inputs.mock.calls.at(-1)?.[0].detail).toEqual({ value: '13' });
    fire(win as any, 'pointerup', { pointerId: 32, clientX: 112 });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(host.value).toBe('13');
    fire(hostReadout, 'pointerdown', {
      button: 0,
      pointerId: 33,
      clientX: 100,
    });
    fire(win as any, 'pointerup', { pointerId: 33, clientX: 101 });
    expect(hostRoot.classList.contains('editing')).toBe(true);

    host.armed = false;
    expect(host.armed).toBe(false);
    expect(hostRoot.classList.contains('unarmed')).toBe(true);
    expect(hostRoot.classList.contains('editing')).toBe(false);
    fire(hostReadout, 'pointerdown', {
      button: 0,
      pointerId: 34,
      clientX: 100,
    });
    fire(hostReadout, 'click');
    expect(selects).toHaveBeenCalledTimes(5);
    expect(hostRoot.classList.contains('editing')).toBe(false);
    host.armed = true;
    expect(hostRoot.classList.contains('unarmed')).toBe(false);
  });

  it('stops Enter and Escape propagation from inline edit inputs to parent and host listeners', () => {
    const { handle, readout, input, valueSpan } = makeScrubber('10');
    const controlBubbled: string[] = [];
    const bodyControlListener = (event: any): void => {
      controlBubbled.push(`body:${event.key}`);
    };
    doc.body.addEventListener('keydown', bodyControlListener);
    try {
      fire(readout, 'pointerdown', {
        button: 0,
        pointerId: 40,
        clientX: 100,
      });
      fire(win as any, 'pointerup', { pointerId: 40, clientX: 101 });
      expect(handle.el.classList.contains('editing')).toBe(true);
      input.value = '20';
      const enter = fire(input, 'keydown', keyEventInit('Enter'));
      expect(enter.defaultPrevented).toBe(true);
      expect(controlBubbled).toEqual([]);
      expect(valueSpan.textContent).toBe('20');

      fire(readout, 'click');
      expect(handle.el.classList.contains('editing')).toBe(true);
      input.value = '30';
      const escape = fire(input, 'keydown', keyEventInit('Escape'));
      expect(escape.defaultPrevented).toBe(true);
      expect(controlBubbled).toEqual([]);
      expect(valueSpan.textContent).toBe('20');
    } finally {
      doc.body.removeEventListener('keydown', bodyControlListener);
      handle.dispose();
    }

    const host = new ttNumberInput.TtNumberInputElement() as any;
    host.setAttribute('value', '10');
    host.setAttribute('step', '1');
    doc.body.appendChild(host);
    const hostRoot = find(host.shadowRoot, '.tt-num');
    const hostReadout = find(hostRoot, '.tt-num-readout');
    const hostInput = find(hostRoot, '.tt-num-edit');
    const hostBubbled: string[] = [];
    const hostListener = (event: any): void => {
      hostBubbled.push(`host:${event.key}`);
    };
    const bodyHostListener = (event: any): void => {
      hostBubbled.push(`body:${event.key}`);
    };
    host.addEventListener('keydown', hostListener);
    doc.body.addEventListener('keydown', bodyHostListener);
    try {
      fire(hostReadout, 'pointerdown', {
        button: 0,
        pointerId: 41,
        clientX: 100,
      });
      fire(win as any, 'pointerup', { pointerId: 41, clientX: 101 });
      expect(hostRoot.classList.contains('editing')).toBe(true);
      hostInput.value = '25';
      const enter = fire(hostInput, 'keydown', keyEventInit('Enter'));
      expect(enter.defaultPrevented).toBe(true);
      expect(hostBubbled).toEqual([]);
      expect(host.value).toBe('25');

      fire(hostReadout, 'click');
      expect(hostRoot.classList.contains('editing')).toBe(true);
      hostInput.value = '40';
      const escape = fire(hostInput, 'keydown', keyEventInit('Escape'));
      expect(escape.defaultPrevented).toBe(true);
      expect(hostBubbled).toEqual([]);
      expect(host.value).toBe('25');
    } finally {
      host.removeEventListener('keydown', hostListener);
      doc.body.removeEventListener('keydown', bodyHostListener);
    }
  });
});

describe('color picker popover and <tt-color-picker>', () => {
  function openColor(
    opts: Partial<
      Parameters<typeof colorPopover.openColorPickerPopover>[1]
    > = {},
  ) {
    const { stack, portal } = createPortalHarness();
    const anchor = doc.createElement('button');
    doc.body.appendChild(anchor);
    setRect(anchor, 50, 50, 120, 22);
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const handle = colorPopover.openColorPickerPopover(portal as any, {
      anchor: { kind: 'dom', el: anchor as any },
      value: '#ff8000',
      onPreview,
      onCommit,
      onCancel,
      ...opts,
    });
    return { stack, portal, anchor, handle, onPreview, onCommit, onCancel };
  }

  function channelInput(panel: any, channel: string): any {
    const inputs = panel.querySelectorAll('input');
    const input = inputs.find(
      (candidate: any) => candidate.getAttribute('data-channel') === channel,
    );
    if (input === undefined) {
      throw new Error(`Missing color channel input: ${channel}`);
    }
    return input;
  }

  function channelsOf(panel: any): string[] {
    return panel
      .querySelectorAll('input')
      .map((input: any) => input.getAttribute('data-channel'));
  }

  function colorCancelButton(panel: any): any {
    const button = panel
      .querySelectorAll('.action')
      .find((candidate: any) => !candidate.classList.contains('action-primary'));
    if (button === undefined) throw new Error('Color cancel button not found');
    return button;
  }

  it('isolates draft/preview from commit and cancel, including Cancel button and Escape', () => {
    const { stack, portal, handle, onPreview, onCommit, onCancel } =
      openColor();
    const panel = handle.panelEl;
    const container = find(panel, '[data-tt-color-popover="true"]');
    const hexInput = channelInput(panel, 'hex');
    expect(hexInput.getAttribute('data-tt-text-input')).toBe('true');
    expect(hexInput.value).toBe('#ff8000');
    expect(channelInput(panel, 'alpha').value).toBe('100');

    hexInput.value = '#00ff00';
    fire(hexInput, 'input');
    expect(onPreview).toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    const preview = onPreview.mock.calls.at(-1);
    expect(preview?.[0]).toBe('#00ff00');
    expect(preview?.[1].g).toBeCloseTo(1, 6);

    const apply = find(container, '.action-primary');
    fire(apply, 'click');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0]?.[0]).toBe('#00ff00');
    expect(onCommit.mock.calls[0]?.[1].r).toBeCloseTo(0, 6);
    expect(onCommit.mock.calls[0]?.[1].g).toBeCloseTo(1, 6);
    expect(onCancel).not.toHaveBeenCalled();
    expect(handle.isOpen).toBe(false);

    // Cancel button never commits.
    const second = openColor({ value: '#ff0000' });
    const secondHex = channelInput(second.handle.panelEl, 'hex');
    secondHex.value = '#00ff00';
    fire(secondHex, 'input');
    expect(second.onCommit).not.toHaveBeenCalled();
    fire(colorCancelButton(second.handle.panelEl), 'click');
    expect(second.onCancel).toHaveBeenCalledTimes(1);
    expect(second.onCommit).not.toHaveBeenCalled();
    expect(second.handle.isOpen).toBe(false);

    // Escape via portal onKey cancels without committing.
    const third = openColor({ value: '#0000ff' });
    const thirdHex = channelInput(third.handle.panelEl, 'hex');
    thirdHex.value = '#112233';
    fire(thirdHex, 'input');
    expect(dispatchStackKey(third.stack, 'Escape')).toBe(true);
    expect(third.onCommit).not.toHaveBeenCalled();
    expect(third.onCancel).toHaveBeenCalledTimes(1);
    expect(third.handle.isOpen).toBe(false);

    portal.dispose();
    second.portal.dispose();
    third.portal.dispose();
    stack.clear();
  });

  it('resets the draft when the Before swatch is clicked and switches formats', () => {
    const { portal, handle, onPreview, onCommit } = openColor({
      value: '#ff8000',
    });
    const panel = handle.panelEl;
    const hexInput = channelInput(panel, 'hex');
    hexInput.value = '#00ff00';
    fire(hexInput, 'input');
    expect(onPreview.mock.calls.at(-1)?.[0]).toBe('#00ff00');

    const beforeSwatch = find(panel, '[data-swatch="before"]');
    fire(beforeSwatch, 'click');
    expect(channelInput(panel, 'hex').value).toBe('#ff8000');
    expect(onPreview.mock.calls.at(-1)?.[0]).toBe('#ff8000');
    expect(onCommit).not.toHaveBeenCalled();

    // Switch to RGB via the segmented control event.
    const formatSegmented = find(panel, '[data-tt-color-format]');
    fireCustom(formatSegmented, 'tt-change', { value: 'rgb' });
    expect(formatSegmented.value).toBe('rgb');
    expect(channelsOf(panel)).toEqual(['r', 'g', 'b', 'alpha']);
    expect(channelInput(panel, 'r').value).toBe('255');
    expect(channelInput(panel, 'g').value).toBe('128');
    expect(channelInput(panel, 'b').value).toBe('0');

    // Switch to OKLCH.
    fireCustom(formatSegmented, 'tt-change', { value: 'oklch' });
    expect(formatSegmented.value).toBe('oklch');
    expect(channelsOf(panel)).toEqual(['l', 'c', 'h', 'a']);
    expect(find(panel, '[data-gamut-warning]')).not.toBeNull();

    // Zero native color inputs.
    for (const input of panel.querySelectorAll('input')) {
      expect(input.getAttribute('type')).not.toBe('color');
    }
    expect(panel.querySelectorAll('input[type="color"]')).toHaveLength(0);
    expect(panel.querySelectorAll('select')).toHaveLength(0);
    portal.dispose();
  });

  it('integrates <tt-color-picker> open/commit/cancel with change and tt-change', () => {
    const { portal } = createPortalHarness();
    const host = new ttColorPicker.TtColorPickerElement() as any;
    host.value = '#ff8000';
    host.format = 'hex';
    doc.body.appendChild(host);
    host.portal = portal;

    const changes = vi.fn();
    const ttChanges = vi.fn();
    host.addEventListener('change', changes);
    host.addEventListener('tt-change', ttChanges);

    const trigger = find(host.shadowRoot, 'button.trigger');
    expect(find(host.shadowRoot, '.value').textContent).toBe('#ff8000');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(host.shadowRoot.querySelectorAll('input[type="color"]')).toHaveLength(
      0,
    );

    fire(trigger, 'click');
    expect(host.isOpen).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const panel = portal.rootEl!.querySelector('.tt-portal-panel');
    expect(panel).not.toBeNull();
    expect(panel.querySelectorAll('input[type="color"]')).toHaveLength(0);

    const hexInput = channelInput(panel, 'hex');
    hexInput.value = '#0000ff';
    fire(hexInput, 'input');
    expect(changes).not.toHaveBeenCalled();
    fire(find(panel, '.action-primary'), 'click');
    expect(host.value).toBe('#0000ff');
    expect(host.isOpen).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    const detail = ttChanges.mock.calls[0]?.[0].detail;
    expect(detail.value).toBe('#0000ff');
    expect(detail.rgba.b).toBeCloseTo(1, 6);

    // Cancel leaves the value unchanged and emits no change event.
    fire(trigger, 'click');
    expect(host.isOpen).toBe(true);
    const cancelPanel = portal.rootEl!.querySelector('.tt-portal-panel');
    const cancelHex = channelInput(cancelPanel, 'hex');
    cancelHex.value = '#00ff00';
    fire(cancelHex, 'input');
    fire(colorCancelButton(cancelPanel), 'click');
    expect(host.value).toBe('#0000ff');
    expect(host.isOpen).toBe(false);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    portal.dispose();
  });

  it('splits compare-before and compare-draft into equal flex halves with zero border radius', () => {
    const { portal, handle } = openColor({ value: '#ff8000' });
    const panel = handle.panelEl;
    const beforeHalf = find(panel, '.compare-before');
    const draftHalf = find(panel, '.compare-draft');
    expect(beforeHalf).toBe(find(panel, '[data-swatch="before"]'));
    expect(draftHalf).toBe(find(panel, '[data-swatch="draft"]'));

    for (const half of [beforeHalf, draftHalf]) {
      expect(half.className).toContain('compare-half');
      expect(half.style.flex).toBe('1 1 0');
      expect(half.style.width ?? '').not.toBe('18px');
      expect(half.style.width ?? '').toBe('');
      const inlineRadius = half.style.borderRadius;
      expect(
        inlineRadius === undefined ||
          inlineRadius === '' ||
          inlineRadius === '0' ||
          inlineRadius === '0px',
      ).toBe(true);
    }

    const styleEl = doc.querySelector(
      'style[data-tt-color-popover-styles]',
    );
    expect(styleEl).not.toBeNull();
    const cssText = styleEl?.textContent ?? '';
    const compareHalfRule =
      /\.compare-half\s*\{([^}]*)\}/.exec(cssText)?.[1] ?? '';
    expect(compareHalfRule).toMatch(/flex:\s*1 1 0\s*;/);
    expect(compareHalfRule).toMatch(/border-radius:\s*(?:0|0px)\s*;/);
    expect(cssText).not.toMatch(
      /\.compare-(?:before|draft)\s*\{[^}]*width:\s*18px/,
    );
    portal.dispose();
  });
});

describe('<tt-icon>', () => {
  it('renders ellipsis as three filled rects with square/miter constant stroke', () => {
    const host = new ttIcon.TtIconElement() as any;
    host.setAttribute('name', 'ellipsis');
    host.setAttribute('size', '14');
    doc.body.appendChild(host);
    const svg = find(host.shadowRoot, 'svg');
    expect(svg.getAttribute('width')).toBe('14');
    expect(svg.getAttribute('height')).toBe('14');
    expect(svg.getAttribute('stroke-width')).toBe('1.71');
    expect(svg.getAttribute('stroke-linecap')).toBe('square');
    expect(svg.getAttribute('stroke-linejoin')).toBe('miter');

    const rects = svg.querySelectorAll('rect');
    expect(rects).toHaveLength(3);
    expect(rects.map((rect: any) => rect.getAttribute('x'))).toEqual([
      '4',
      '11',
      '18',
    ]);
    for (const rect of rects) {
      expect(rect.getAttribute('y')).toBe('11');
      expect(rect.getAttribute('width')).toBe('2');
      expect(rect.getAttribute('height')).toBe('2');
      expect(rect.getAttribute('fill')).toBe('currentColor');
      expect(rect.getAttribute('stroke')).toBe('none');
    }
    expect(svg.querySelectorAll('path')).toHaveLength(0);
  });

  it('renders command path with constant 1.5px physical stroke at 16px', () => {
    const host = new ttIcon.TtIconElement() as any;
    host.setAttribute('name', 'command');
    host.setAttribute('size', '16');
    doc.body.appendChild(host);
    const svg = find(host.shadowRoot, 'svg');
    expect(svg.getAttribute('stroke-width')).toBe('1.5');
    expect(svg.getAttribute('stroke-linecap')).toBe('square');
    expect(svg.getAttribute('stroke-linejoin')).toBe('miter');
    const pathEl = find(svg, 'path');
    expect(pathEl.getAttribute('d')).toContain('M9 3v18');
  });
});

describe('<tt-datetime-picker>', () => {
  it('exposes value/mode/placeholder, opens the custom popover, and commits change + tt-change', () => {
    const { portal } = createPortalHarness();
    const host = new ttDatetimePicker.TtDateTimePickerElement() as any;
    host.value = '2026-12-20T18:30:45Z';
    host.mode = 'datetime';
    doc.body.appendChild(host);
    host.portal = portal;

    const trigger = find(host.shadowRoot, 'button.trigger');
    const valueEl = find(host.shadowRoot, '.value');
    expect(valueEl.textContent).toBe('2026-12-20T18:30:45Z');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');

    const changes = vi.fn();
    const ttChanges = vi.fn();
    host.addEventListener('change', changes);
    host.addEventListener('tt-change', ttChanges);

    fire(trigger, 'click');
    expect(host.isOpen).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const panel = portal.rootEl!.querySelector('.tt-portal-panel');
    expect(panel).not.toBeNull();
    expect(panel.querySelectorAll('select')).toHaveLength(0);
    const isoInput = find(panel, '[data-tt-iso-input]');
    isoInput.value = '2026-12-21T08:15:30.250Z';
    fire(isoInput, 'input');
    expect(changes).not.toHaveBeenCalled();
    fire(find(panel, '[data-tt-apply]'), 'click');
    expect(host.value).toBe('2026-12-21T08:15:30.250Z');
    expect(host.isOpen).toBe(false);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    const detail = ttChanges.mock.calls[0]?.[0].detail;
    expect(detail.value).toBe('2026-12-21T08:15:30.250Z');
    expect(detail.parsed.epochMs).toBe(
      Date.UTC(2026, 11, 21, 8, 15, 30, 250),
    );

    // Cancel does not update value or events.
    fire(trigger, 'click');
    const cancelPanel = portal.rootEl!.querySelector('.tt-portal-panel');
    const cancelIso = find(cancelPanel, '[data-tt-iso-input]');
    cancelIso.value = '2026-12-22T00:00:00Z';
    fire(cancelIso, 'input');
    fire(find(cancelPanel, '[data-tt-cancel]'), 'click');
    expect(host.value).toBe('2026-12-21T08:15:30.250Z');
    expect(host.isOpen).toBe(false);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ttChanges).toHaveBeenCalledTimes(1);
    portal.dispose();

    // Placeholder / mode rendering.
    const placeholderHost = new ttDatetimePicker.TtDateTimePickerElement() as any;
    placeholderHost.placeholder = 'Pick a date';
    placeholderHost.mode = 'date';
    doc.body.appendChild(placeholderHost);
    expect(find(placeholderHost.shadowRoot, '.value').textContent).toBe(
      'Pick a date',
    );
    expect(find(placeholderHost.shadowRoot, '.value').getAttribute('data-placeholder')).toBe(
      'true',
    );
    expect(find(placeholderHost.shadowRoot, '.value').classList.contains('placeholder')).toBe(
      true,
    );
  });
});

describe('<tt-code-editor>', () => {
  function makeEditor(value: string, language = 'jsonc') {
    const host = new ttCodeEditor.TtCodeEditorElement() as any;
    host.setAttribute('value', value);
    host.setAttribute('language', language);
    doc.body.appendChild(host);
    const textarea = find(host.shadowRoot, '[part="textarea"]');
    const gutter = find(host.shadowRoot, '[part="gutter"]');
    const statusLeft = find(host.shadowRoot, '.tt-code-status-left');
    const statusRight = find(host.shadowRoot, '.tt-code-status-right');
    return { host, textarea, gutter, statusLeft, statusRight };
  }

  it('renders gutter line count, active cursor line and error line highlighting', () => {
    const { host, gutter, statusLeft } = makeEditor('line1\nline2\nline3');
    expect(host.lineCount).toBe(3);
    expect(gutter.childElementCount).toBe(3);
    const rows = gutter.children;
    expect(rows[0].textContent).toBe('1');
    expect(rows[1].textContent).toBe('2');
    expect(rows[2].textContent).toBe('3');
    expect(rows[0].classList.contains('active')).toBe(true);
    expect(rows[1].classList.contains('active')).toBe(false);

    host.setSelectionRange(6, 6); // start of line 2
    expect(host.cursorLine).toBe(2);
    expect(host.cursorColumn).toBe(1);
    expect(rows[1].classList.contains('active')).toBe(true);
    expect(rows[0].classList.contains('active')).toBe(false);
    expect(statusLeft.textContent).toBe('Ln 2, Col 1 · 3 lines');

    host.errorLine = 2;
    expect(host.errorLine).toBe(2);
    expect(rows[1].classList.contains('error')).toBe(true);
    expect(rows[1].classList.contains('active')).toBe(true);
    expect(rows[0].classList.contains('error')).toBe(false);

    host.errorLine = 3;
    expect(rows[1].classList.contains('error')).toBe(false);
    expect(rows[2].classList.contains('error')).toBe(true);
  });

  it('handles Tab/Shift+Tab 2-space indent/dedent and calls preventDefault', () => {
    const { host, textarea } = makeEditor('abc');
    host.setSelectionRange(0, 0);
    const tabEvent = fire(textarea, 'keydown', keyEventInit('Tab'));
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(host.value).toBe('  abc');
    expect(textarea.selectionStart).toBe(2);

    host.value = '  abc';
    host.setSelectionRange(2, 2);
    const shiftTabEvent = fire(
      textarea,
      'keydown',
      keyEventInit('Tab', { shiftKey: true }),
    );
    expect(shiftTabEvent.defaultPrevented).toBe(true);
    expect(host.value).toBe('abc');

    // Multi-line selection indent and dedent.
    host.value = 'a\nb';
    host.setSelectionRange(0, 3);
    fire(textarea, 'keydown', keyEventInit('Tab'));
    expect(host.value).toBe('  a\n  b');
    host.setSelectionRange(0, host.value.length);
    fire(textarea, 'keydown', keyEventInit('Tab', { shiftKey: true }));
    expect(host.value).toBe('a\nb');
  });

  it('auto-indents Enter and splits brace pairs', () => {
    const { host, textarea } = makeEditor('  foo');
    host.setSelectionRange(5, 5);
    const enterEvent = fire(textarea, 'keydown', keyEventInit('Enter'));
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(host.value).toBe('  foo\n  ');
    expect(textarea.selectionStart).toBe(8);

    host.value = '  {}';
    host.setSelectionRange(3, 3); // between { and }
    fire(textarea, 'keydown', keyEventInit('Enter'));
    expect(host.value).toBe('  {\n    \n  }');
    expect(textarea.selectionStart).toBe(8);
  });

  it('auto-pairs brackets/quotes, leaves a quote before a letter untouched, and deletes pairs on Backspace', () => {
    const { host, textarea } = makeEditor('');
    host.setSelectionRange(0, 0);
    const parenEvent = fire(textarea, 'keydown', keyEventInit('('));
    expect(parenEvent.defaultPrevented).toBe(true);
    expect(host.value).toBe('()');
    expect(textarea.selectionStart).toBe(1);

    host.value = '';
    host.setSelectionRange(0, 0);
    fire(textarea, 'keydown', keyEventInit('"'));
    expect(host.value).toBe('""');
    expect(textarea.selectionStart).toBe(1);

    // Quote immediately before a letter is not swallowed into a pair.
    host.value = 'abc';
    host.setSelectionRange(0, 0);
    const quoteBeforeLetter = fire(
      textarea,
      'keydown',
      keyEventInit('"'),
    );
    expect(quoteBeforeLetter.defaultPrevented).toBe(false);
    expect(host.value).toBe('abc');
    expect(textarea.selectionStart).toBe(0);

    // Backspace between a matching pair deletes both characters.
    host.value = '()';
    host.setSelectionRange(1, 1);
    const backspaceEvent = fire(textarea, 'keydown', keyEventInit('Backspace'));
    expect(backspaceEvent.defaultPrevented).toBe(true);
    expect(host.value).toBe('');
    expect(textarea.selectionStart).toBe(0);

    host.value = '""';
    host.setSelectionRange(1, 1);
    fire(textarea, 'keydown', keyEventInit('Backspace'));
    expect(host.value).toBe('');
  });

  it('emits tt-submit on Ctrl+Enter and mirrors live validate errors in the status strip', () => {
    const { host, textarea, statusRight } = makeEditor('good', 'js');
    const submits = vi.fn();
    host.addEventListener('tt-submit', submits);
    host.setSelectionRange(2, 2);
    const submitEvent = fire(
      textarea,
      'keydown',
      keyEventInit('Enter', { ctrlKey: true }),
    );
    expect(submitEvent.defaultPrevented).toBe(true);
    expect(submits).toHaveBeenCalledTimes(1);
    expect(submits.mock.calls[0]?.[0].detail).toEqual({ value: 'good' });

    host.validate = (text: string) =>
      text.includes('bad') ? 'Contains forbidden word' : null;
    expect(statusRight.textContent).toBe('JS');
    expect(statusRight.classList.contains('error')).toBe(false);

    textarea.value = 'bad';
    fire(textarea, 'input');
    expect(host.value).toBe('bad');
    expect(host.error).toBe('Contains forbidden word');
    expect(statusRight.textContent).toBe('Contains forbidden word');
    expect(statusRight.classList.contains('error')).toBe(true);

    textarea.value = 'good';
    fire(textarea, 'input');
    expect(host.error).toBeNull();
    expect(statusRight.textContent).toBe('JS');
    expect(statusRight.classList.contains('error')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 8. Static Visual Constitution Audit
// ---------------------------------------------------------------------------

const WAVE_A_VISUAL_AUDIT_FILES = [
  'elements/tt-combobox.ts',
  'elements/tt-select.ts',
  'elements/tt-toggle.ts',
  'elements/tt-input.ts',
  'elements/tt-number-input.ts',
  'elements/tt-color-picker.ts',
  'elements/tt-datetime-picker.ts',
  'elements/tt-code-editor.ts',
  'elements/tt-popover.ts',
  'pickers/color-math.ts',
  'pickers/color-popover.ts',
  'pickers/datetime-popover.ts',
  'portal/overlay-portal.ts',
  'overlays/ModalHost.svelte',
  'overlays/DiffModal.svelte',
  'overlays/Commander.svelte',
  'overlays/ContextMenu.svelte',
  'overlays/ToastHost.svelte',
  'menus/MenuSurface.svelte',
  'menus/MenuBar.svelte',
  'workbench/ActivityBar.svelte',
  'workbench/ViewPane.svelte',
  'workbench/ViewContainerHost.svelte',
  'workbench/PanelDock.svelte',
  'workbench/Header.svelte',
  'workbench/TabBar.svelte',
  'workbench/BreadcrumbBar.svelte',
  'workbench/StatusBar.svelte',
  'workbench/Workbench.svelte',
  'tokens/tokens.css',
  'tokens/icons.ts',
  'elements/tt-icon.ts',
  'elements/tt-badge.ts',
  'elements/tt-button.ts',
  'elements/tt-chip.ts',
  'workbench/InspectorDock.svelte',
  'workbench/Sidebar.svelte',
  'workbench/FileMenuPanel.svelte',
  'workbench/TimelinePanel.svelte',
] as const;

describe('Wave A static visual constitution audit', () => {
  for (const relativeFile of WAVE_A_VISUAL_AUDIT_FILES) {
    it(`keeps ${relativeFile} free of shadows, native select, and forbidden native input types`, () => {
      const source = readFileSync(
        new URL(`../src/${relativeFile}`, import.meta.url),
        'utf8',
      );

      // ZERO non-none box-shadow declarations.
      const boxShadowValues = [
        ...source.matchAll(/box-shadow\s*:\s*([^;]+);/gi),
      ].map((match) =>
        match[1]!.trim().replace(/\s*!important$/i, ''),
      );
      const forbiddenShadows = boxShadowValues.filter(
        (value) => value.toLowerCase() !== 'none',
      );
      expect(
        forbiddenShadows,
        `${relativeFile} has non-none box-shadow declarations`,
      ).toEqual([]);

      // ZERO non-zero border-radius declarations (except semantic circular indicator dots).
      const allowedRadiusValues = new Set([
        '0',
        '0px',
        'var(--tt-radius)',
        'var(--tt-radius, 0px)',
        'var(--tt-radius-dot)',
        'var(--tt-radius-dot, 9999px)',
      ]);
      const borderRadiusDeclarations = [
        ...source.matchAll(/border-radius\s*:\s*([^;}"'\n]+)/gi),
      ].map((match) =>
        match[1]!.trim().replace(/\s*!important$/i, ''),
      );
      expect(
        borderRadiusDeclarations.filter(
          (value) => !allowedRadiusValues.has(value),
        ),
        `${relativeFile} has non-zero border-radius declarations`,
      ).toEqual([]);

      // ZERO non-zero inline borderRadius assignments.
      const inlineBorderRadiusValues: string[] = [];
      const inlineBorderRadiusPattern =
        /(?:borderRadius\s*[:=]\s*|setInlineStyle\([^)]*?['"]borderRadius['"]\s*,\s*)(['"])(.*?)\1/g;
      for (const match of source.matchAll(inlineBorderRadiusPattern)) {
        inlineBorderRadiusValues.push(match[2]!);
      }
      expect(
        inlineBorderRadiusValues.filter(
          (value) => value !== '0' && value !== '0px',
        ),
        `${relativeFile} has non-zero inline borderRadius assignments`,
      ).toEqual([]);

      // ZERO round linecaps/linejoins or stale M5 12h.01 dot paths.
      expect(
        source,
        `${relativeFile} uses round stroke-linecap`,
      ).not.toMatch(/stroke-linecap\s*=\s*["']round["']/i);
      expect(
        source,
        `${relativeFile} uses round stroke-linejoin`,
      ).not.toMatch(/stroke-linejoin\s*=\s*["']round["']/i);
      expect(
        source,
        `${relativeFile} sets round stroke-linecap programmatically`,
      ).not.toMatch(
        /setAttribute\(\s*['"]stroke-linecap['"]\s*,\s*['"]round['"]\s*\)/i,
      );
      expect(
        source,
        `${relativeFile} sets round stroke-linejoin programmatically`,
      ).not.toMatch(
        /setAttribute\(\s*['"]stroke-linejoin['"]\s*,\s*['"]round['"]\s*\)/i,
      );
      expect(
        source,
        `${relativeFile} contains stale M5 12h.01 dot path`,
      ).not.toContain('M5 12h.01');

      // ZERO <select> elements (template or programmatic).
      expect(source, `${relativeFile} contains <select`).not.toMatch(
        /<select\b/i,
      );
      expect(
        source,
        `${relativeFile} creates a native select element`,
      ).not.toMatch(/createElement\(\s*['"]select['"]\s*\)/i);

      // ZERO native color/date/datetime-local input types.
      for (const forbiddenType of ['color', 'date', 'datetime-local']) {
        expect(
          source,
          `${relativeFile} renders type="${forbiddenType}"`,
        ).not.toMatch(
          new RegExp(
            `\\btype\\s*=\\s*["']${forbiddenType}["']`,
            'i',
          ),
        );
        expect(
          source,
          `${relativeFile} sets type="${forbiddenType}" programmatically`,
        ).not.toMatch(
          new RegExp(
            `setAttribute\\(\\s*['"]type['"]\\s*,\\s*['"]${forbiddenType}['"]\\s*\\)`,
            'i',
          ),
        );
      }
    });
  }
});
