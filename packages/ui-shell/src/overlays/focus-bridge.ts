import { FocusLayer, type FocusKeyEvent, type FocusStack } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';

interface KeyboardLikeEvent extends Event {
  readonly key?: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

function readProp(node: unknown, key: string): unknown {
  if (
    node === null ||
    node === undefined ||
    (typeof node !== 'object' && typeof node !== 'function')
  ) {
    return undefined;
  }
  return (node as Record<string, unknown>)[key];
}

function readAttribute(node: unknown, name: string): string | null {
  const getAttribute = readProp(node, 'getAttribute');
  if (typeof getAttribute !== 'function') return null;
  const value = (getAttribute as (attributeName: string) => unknown).call(node, name);
  return typeof value === 'string' ? value : null;
}

function isEditableElement(node: unknown): boolean {
  if (
    node === null ||
    node === undefined ||
    (typeof node !== 'object' && typeof node !== 'function')
  ) {
    return false;
  }

  if (readAttribute(node, 'data-tt-text-input') === 'true') return true;

  const dataset = readProp(node, 'dataset');
  if (
    dataset !== null &&
    dataset !== undefined &&
    typeof dataset === 'object' &&
    (dataset as Record<string, unknown>).ttTextInput === 'true'
  ) {
    return true;
  }

  const tagName = readProp(node, 'tagName');
  let upperTag = '';
  if (typeof tagName === 'string') {
    upperTag = tagName.toUpperCase();
    if (upperTag === 'TEXTAREA' || upperTag === 'SELECT') return true;
    if (upperTag === 'INPUT') {
      const rawType = readProp(node, 'type');
      let typeValue: unknown = rawType;
      if (typeValue === null || typeValue === undefined) {
        typeValue = readAttribute(node, 'type');
      }
      const type =
        (typeof typeValue === 'string' ? typeValue : 'text').toLowerCase();
      if (
        type !== 'button' &&
        type !== 'submit' &&
        type !== 'reset' &&
        type !== 'checkbox' &&
        type !== 'radio'
      ) {
        return true;
      }
    }
  }

  if (readProp(node, 'isContentEditable') === true) return true;

  const contentEditable = readAttribute(node, 'contenteditable');
  if (contentEditable !== null) {
    const lower = contentEditable.toLowerCase();
    if (lower === '' || lower === 'true' || lower === 'plaintext-only') {
      return true;
    }
  }

  // Non-text <button> triggers (e.g. custom enum combobox buttons) must not
  // block global FocusStack shortcuts like Ctrl+Z once their popover closes.
  if (upperTag === 'BUTTON') return false;

  const role = readAttribute(node, 'role');
  if (role !== null) {
    const lowerRole = role.toLowerCase();
    if (
      lowerRole === 'textbox' ||
      lowerRole === 'combobox' ||
      lowerRole === 'searchbox' ||
      lowerRole === 'spinbutton'
    ) {
      return true;
    }
  }

  return false;
}

function checkWithShadowDescent(node: unknown, visited: Set<unknown>): boolean {
  if (node === null || node === undefined) return false;
  if (visited.has(node)) return false;
  visited.add(node);

  if (isEditableElement(node)) return true;

  const shadowRoot = readProp(node, 'shadowRoot');
  if (shadowRoot !== null && shadowRoot !== undefined) {
    const active = readProp(shadowRoot, 'activeElement');
    if (active !== null && active !== undefined) {
      if (checkWithShadowDescent(active, visited)) return true;
    }
  }

  return false;
}

export function isEditableEventTarget(event: Event): boolean {
  const visited = new Set<unknown>();

  if (typeof event.composedPath === 'function') {
    const path = event.composedPath();
    for (const node of path) {
      if (checkWithShadowDescent(node, visited)) return true;
    }
  }

  let node: unknown = readProp(event, 'target');
  const walkVisited = new Set<unknown>();
  while (
    node !== null &&
    node !== undefined &&
    (typeof node === 'object' || typeof node === 'function')
  ) {
    if (walkVisited.has(node)) break;
    walkVisited.add(node);

    if (checkWithShadowDescent(node, visited)) return true;

    const parentNode = readProp(node, 'parentNode');
    if (parentNode !== null && parentNode !== undefined) {
      node = parentNode;
      continue;
    }
    const host = readProp(node, 'host');
    if (host !== null && host !== undefined) {
      node = host;
      continue;
    }
    break;
  }

  return false;
}

export function isTextInputFocused(doc?: Document): boolean {
  const resolvedDoc =
    doc ?? (globalThis as { document?: Document }).document;
  if (resolvedDoc === undefined || resolvedDoc === null) return false;

  const activeElement = readProp(resolvedDoc, 'activeElement');
  if (activeElement === null || activeElement === undefined) return false;

  return checkWithShadowDescent(activeElement, new Set<unknown>());
}

function stopKeyEvent(e: Event): void {
  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') {
    e.stopImmediatePropagation();
  }
}

export function bindGlobalKeyboardToFocusStack(
  focusStack: FocusStack,
  target?: EventTarget,
): Disposer {
  const resolvedTarget =
    target ?? (globalThis as { window?: EventTarget }).window;
  if (resolvedTarget === undefined || resolvedTarget === null) {
    return () => {};
  }

  const listener = (event: Event): void => {
    const e = event as KeyboardLikeEvent;

    // Step 1: IME composition must pass through untouched.
    if (e.isComposing === true || e.keyCode === 229) {
      return;
    }

    // Step 2: Inspect the top focus frame and its layer.
    const top = focusStack.top.peek();
    const layer = top?.layer ?? null;

    // Step 3: Editable-target firewall below InlineEdit.
    if (
      isEditableEventTarget(event) &&
      (layer === null || layer <= FocusLayer.EdgeInsert)
    ) {
      return;
    }

    // Step 4: Build the normalized focus key event.
    const key = typeof e.key === 'string' ? e.key : '';
    const focusEvent: FocusKeyEvent = {
      key,
      code: typeof e.code === 'string' ? e.code : undefined,
      ctrlKey: Boolean(e.ctrlKey),
      metaKey: Boolean(e.metaKey),
      shiftKey: Boolean(e.shiftKey),
      altKey: Boolean(e.altKey),
    };

    // Step 5: Escape handling for InlineEdit and above.
    if (key === 'Escape' || key === 'Esc') {
      if (layer !== null && layer >= FocusLayer.InlineEdit) {
        if (top?.onKey?.(focusEvent) === true) {
          stopKeyEvent(e);
          return;
        }
        if (focusStack.top.peek() === top) {
          const escaped = focusStack.escape();
          if (escaped) {
            stopKeyEvent(e);
          }
        }
        return;
      }
      // CanvasNav / EdgeInsert fall through so CanvasNav receives Escape.
    }

    // Step 6: Dispatch to the focus stack.
    if (focusStack.dispatchKey(focusEvent)) {
      stopKeyEvent(e);
    }
  };

  resolvedTarget.addEventListener('keydown', listener, { capture: true });

  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    resolvedTarget.removeEventListener('keydown', listener, { capture: true });
  };
}
