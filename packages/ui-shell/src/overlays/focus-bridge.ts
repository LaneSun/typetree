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

export function bindGlobalKeyboardToFocusStack(
  focusStack: FocusStack,
  target?: EventTarget,
): Disposer {
  const resolvedTarget =
    target ?? (globalThis as { window?: EventTarget }).window;
  if (resolvedTarget === undefined) {
    return () => {};
  }

  const listener = (event: Event): void => {
    const e = event as KeyboardLikeEvent;

    // IME composition must pass through untouched.
    if (e.isComposing === true || e.keyCode === 229) {
      return;
    }

    const key = typeof e.key === 'string' ? e.key : '';

    if (key === 'Escape' || key === 'Esc') {
      const layer = focusStack.activeLayer.peek();
      if (layer === FocusLayer.Overlay || layer === FocusLayer.InlineEdit) {
        const escaped = focusStack.escape();
        if (escaped) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') {
            e.stopImmediatePropagation();
          }
        }
        return;
      }
    }

    const focusEvent: FocusKeyEvent = {
      key,
      code: e.code,
      ctrlKey: Boolean(e.ctrlKey),
      metaKey: Boolean(e.metaKey),
      shiftKey: Boolean(e.shiftKey),
      altKey: Boolean(e.altKey),
    };

    const handled = focusStack.dispatchKey(focusEvent);
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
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
