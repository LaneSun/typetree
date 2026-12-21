import { FocusLayer, type FocusStack } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type {
  AnchorRect,
  OverlayPortalManager,
  PortalCloseReason,
  PortalHandle,
  PortalLayer,
  PortalOpenOptions,
} from '../contracts.js';
import {
  computePopoverPosition,
  type PopoverPlacement,
} from '../elements/tt-popover.js';

export const PORTAL_LAYER_Z_INDEX = {
  'inline-error': 910,
  completion: 925,
  popover: 940,
  'modal-popover': 985,
} as const;

interface PortalEntry {
  readonly id: string;
  readonly panelEl: HTMLElement;
  readonly backdropEl: HTMLElement | null;
  readonly parentPortalId: string | null;
  readonly close: (reason?: PortalCloseReason) => void;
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

function removeElement(node: HTMLElement): void {
  const parent = node.parentNode;
  if (parent !== null && parent !== undefined) {
    parent.removeChild(node);
    return;
  }
  if (typeof node.remove === 'function') node.remove();
}

function firstPositive(...values: readonly (number | undefined)[]): number {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return value;
    }
  }
  return 0;
}

function isNodeWithin(target: EventTarget | null, container: HTMLElement): boolean {
  let node: unknown = target;
  const visited = new Set<unknown>();
  while (
    node !== null &&
    node !== undefined &&
    (typeof node === 'object' || typeof node === 'function')
  ) {
    if (visited.has(node)) return false;
    visited.add(node);
    if (node === container) return true;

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
    return false;
  }
  return false;
}

function createDetachedHandle(id: string): PortalHandle {
  const panelEl = {} as HTMLElement;
  return {
    id,
    panelEl,
    isOpen: false,
    reposition: () => {},
    close: () => {},
    dispose: () => {},
  };
}

export function createOverlayPortalManager(
  focusStack: FocusStack,
  doc?: Document,
): OverlayPortalManager {
  let rootEl: HTMLElement | null = null;
  const active: PortalEntry[] = [];

  function resolveDocument(): Document | null {
    const resolved =
      doc ?? (globalThis as { document?: Document }).document;
    return resolved ?? null;
  }

  function ensureRoot(targetDoc: Document): HTMLElement | null {
    if (rootEl !== null) return rootEl;
    const body = readProp(targetDoc, 'body') as HTMLElement | null | undefined;
    if (body === null || body === undefined) return null;
    const el = targetDoc.createElement('div');
    el.className = 'tt-portal-root';
    el.setAttribute('data-tt-portal-root', 'true');
    el.style.cssText =
      'position: fixed; inset: 0; pointer-events: none; z-index: var(--tt-z-portal-root, 900); contain: none; transform: none;';
    body.appendChild(el);
    rootEl = el;
    return el;
  }

  function collectOwnedIds(ownerId?: string): Set<string> {
    const owned = new Set<string>();
    if (ownerId === undefined) {
      for (const entry of active) owned.add(entry.id);
      return owned;
    }
    owned.add(ownerId);
    let changed = true;
    while (changed) {
      changed = false;
      for (const entry of active) {
        if (owned.has(entry.id)) continue;
        if (
          entry.parentPortalId !== null &&
          owned.has(entry.parentPortalId)
        ) {
          owned.add(entry.id);
          changed = true;
        }
      }
    }
    return owned;
  }

  function containsOwnedNode(
    target: EventTarget | null,
    ownerId?: string,
  ): boolean {
    if (target === null) return false;
    const owned = collectOwnedIds(ownerId);
    if (owned.size === 0) return false;
    for (const entry of active) {
      if (!owned.has(entry.id)) continue;
      if (isNodeWithin(target, entry.panelEl)) return true;
    }
    return false;
  }

  function open(options: PortalOpenOptions): PortalHandle {
    const targetDoc = resolveDocument();
    if (targetDoc === null) {
      return createDetachedHandle(options.id);
    }
    const portalDoc: Document = targetDoc;

    const existing = active.find((entry) => entry.id === options.id);
    if (existing !== undefined) existing.close('programmatic');

    const root = ensureRoot(targetDoc);
    if (root === null) {
      return createDetachedHandle(options.id);
    }

    const id = options.id;
    const layer: PortalLayer = options.layer ?? 'popover';
    const zIndex =
      options.parentPortalId !== undefined && layer === 'popover'
        ? 945
        : PORTAL_LAYER_Z_INDEX[layer];
    const outsideClick = options.outsideClick ?? 'passthrough';
    const scrollBehavior = options.scrollBehavior ?? 'reposition';

    const panelEl = targetDoc.createElement('div');
    panelEl.className = 'tt-portal-panel';
    panelEl.setAttribute('data-portal-id', id);
    panelEl.setAttribute('data-portal-layer', layer);
    panelEl.style.cssText =
      `position: fixed; left: 0px; top: 0px; pointer-events: auto; box-sizing: border-box; box-shadow: none; border-radius: var(--tt-radius, 0px); z-index: ${zIndex};`;

    let backdropEl: HTMLElement | null = null;
    if (outsideClick === 'swallow') {
      const backdrop = targetDoc.createElement('div');
      backdrop.setAttribute('data-portal-backdrop', id);
      backdrop.style.cssText =
        `position: fixed; inset: 0; background: transparent; pointer-events: auto; z-index: ${zIndex};`;
      root.appendChild(backdrop);
      backdropEl = backdrop;
    }
    root.appendChild(panelEl);

    const cleanups: Disposer[] = [];
    let closed = false;
    let renderDisposer: Disposer | null = null;
    let frameDisposer: Disposer | null = null;
    let cameraDisposer: Disposer | null = null;

    const entry: PortalEntry = {
      id,
      panelEl,
      backdropEl,
      parentPortalId: options.parentPortalId ?? null,
      close: (reason?: PortalCloseReason) => close(reason),
    };

    const handle: PortalHandle = {
      id,
      panelEl,
      get isOpen(): boolean {
        return !closed;
      },
      reposition(): void {
        reposition();
      },
      close(reason?: PortalCloseReason): void {
        close(reason);
      },
      dispose(): void {
        close('unmount');
      },
    };

    function close(reason: PortalCloseReason = 'programmatic'): void {
      if (closed) return;
      closed = true;

      const children = active.filter(
        (candidate) => candidate.parentPortalId === id,
      );
      for (const child of children) {
        child.close(reason);
      }

      if (frameDisposer !== null) {
        const disposeFrame = frameDisposer;
        frameDisposer = null;
        disposeFrame();
      }
      if (cameraDisposer !== null) {
        const disposeCamera = cameraDisposer;
        cameraDisposer = null;
        disposeCamera();
      }
      while (cleanups.length > 0) {
        const cleanup = cleanups.pop();
        if (cleanup !== undefined) {
          cleanup();
        }
      }
      if (renderDisposer !== null) {
        const disposeRender = renderDisposer;
        renderDisposer = null;
        disposeRender();
      }

      if (backdropEl !== null) {
        removeElement(backdropEl);
      }
      removeElement(panelEl);

      const index = active.indexOf(entry);
      if (index >= 0) active.splice(index, 1);

      options.onClose?.(reason);

      if (reason !== 'outside' && reason !== 'unmount') {
        const restore = options.restoreFocusEl;
        if (
          restore !== null &&
          restore !== undefined &&
          restore.isConnected
        ) {
          try {
            restore.focus?.({ preventScroll: true });
          } catch {
            // Ignore focus restoration errors on detached/synthetic elements.
          }
        }
      }
    }

    function computeAnchorRect(): AnchorRect | null {
      const anchor = options.anchor;
      if (anchor.kind === 'dom') {
        if (anchor.el.isConnected === false) return null;
        const r = anchor.el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
      }
      if (anchor.kind === 'rect') {
        return {
          x: anchor.rect.x,
          y: anchor.rect.y,
          width: anchor.rect.width ?? 0,
          height: anchor.rect.height ?? 0,
        };
      }
      if (anchor.host.isConnected === false) return null;
      const worldRect = anchor.getWorldRect();
      if (worldRect === null) return null;
      const hostRect = anchor.host.getBoundingClientRect();
      const cam = anchor.getCamera();
      const zoom = Number.isFinite(cam.zoom) && cam.zoom > 0 ? cam.zoom : 1;
      return {
        x: hostRect.left + (worldRect.x - cam.x) * zoom,
        y: hostRect.top + (worldRect.y - cam.y) * zoom,
        width: worldRect.width * zoom,
        height: worldRect.height * zoom,
      };
    }

    function reposition(): void {
      if (closed) return;

      const anchorRect = computeAnchorRect();
      if (anchorRect === null) {
        close('anchor-lost');
        return;
      }

      const clipBoundaryEl = options.clipBoundaryEl;
      if (clipBoundaryEl !== null && clipBoundaryEl !== undefined) {
        const clip = clipBoundaryEl.getBoundingClientRect();
        if (clip.width > 0 && clip.height > 0) {
          const anchorWidth = anchorRect.width ?? 0;
          const anchorHeight = anchorRect.height ?? 0;
          if (
            anchorRect.x + anchorWidth <= clip.left ||
            anchorRect.x >= clip.right ||
            anchorRect.y + anchorHeight <= clip.top ||
            anchorRect.y >= clip.bottom
          ) {
            close('anchor-lost');
            return;
          }
        }
      }

      const view =
        portalDoc.defaultView ??
        (globalThis as { window?: Window }).window;
      const vw =
        firstPositive(
          view?.innerWidth,
          portalDoc.documentElement?.clientWidth,
        );
      const vh =
        firstPositive(
          view?.innerHeight,
          portalDoc.documentElement?.clientHeight,
        );

      const effectiveMinWidth = options.matchAnchorWidth
        ? Math.max(
            options.minWidth ?? 0,
            Math.round(anchorRect.width ?? 0),
          )
        : (options.minWidth ?? 0);
      if (options.matchAnchorWidth || options.minWidth !== undefined) {
        panelEl.style.minWidth = `${effectiveMinWidth}px`;
      }
      if (vw > 12) {
        const viewportMaxW = vw - 12;
        const clampedMaxWidth =
          options.maxWidth !== undefined
            ? Math.min(options.maxWidth, viewportMaxW)
            : viewportMaxW;
        panelEl.style.maxWidth = `${clampedMaxWidth}px`;
      } else if (options.maxWidth !== undefined) {
        panelEl.style.maxWidth = `${options.maxWidth}px`;
      }

      const measured =
        typeof panelEl.getBoundingClientRect === 'function'
          ? panelEl.getBoundingClientRect()
          : null;
      const pw = firstPositive(
        measured?.width,
        panelEl.offsetWidth,
        effectiveMinWidth,
      );
      const ph = firstPositive(measured?.height, panelEl.offsetHeight);

      const offset = options.offset ?? 2;
      const preferredPlacement: PopoverPlacement =
        options.preferredPlacement ?? 'bottom-start';
      const result = computePopoverPosition(
        anchorRect,
        { width: pw, height: ph },
        { width: vw, height: vh },
        preferredPlacement,
        offset,
        6,
      );

      let x = result.x;
      let y = result.y;
      const placement = result.placement;

      if (vh > 12) {
        let availableHeight: number;
        if (placement.startsWith('bottom')) {
          availableHeight =
            vh -
            6 -
            (anchorRect.y + (anchorRect.height ?? 0)) -
            offset;
        } else if (placement.startsWith('top')) {
          availableHeight = anchorRect.y - 6 - offset;
        } else {
          availableHeight = vh - 12;
        }

        const boundedAvailable =
          availableHeight <= 0
            ? Math.max(0, vh - 12)
            : availableHeight;
        const rawMaxHeight = Math.min(
          options.maxHeight ?? Infinity,
          boundedAvailable,
        );
        const effMaxH = Number.isFinite(rawMaxHeight)
          ? Math.max(0, rawMaxHeight)
          : Math.max(0, vh - 12);
        panelEl.style.maxHeight = `${Math.floor(effMaxH)}px`;

        if (ph > effMaxH && placement.startsWith('top')) {
          const visibleHeight = Math.min(ph, effMaxH);
          y = anchorRect.y - offset - visibleHeight;
          const maxY = Math.max(6, vh - 6 - visibleHeight);
          y = Math.min(maxY, Math.max(6, y));
        }
      } else if (options.maxHeight !== undefined) {
        panelEl.style.maxHeight = `${Math.floor(Math.max(0, options.maxHeight))}px`;
      }

      panelEl.style.transform =
        `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      panelEl.setAttribute('data-placement', placement);
    }

    active.push(entry);

    let renderResult: void | Disposer;
    try {
      renderResult = options.render(panelEl, (reason) =>
        close(reason ?? 'programmatic'),
      );
    } catch (error) {
      close('programmatic');
      throw error;
    }
    if (closed) {
      if (typeof renderResult === 'function') renderResult();
      return handle;
    }
    renderDisposer = typeof renderResult === 'function' ? renderResult : null;

    reposition();
    if (closed) return handle;

    if (backdropEl !== null) {
      const backdrop = backdropEl;
      const onBackdropPointerDown = (event: Event): void => {
        event.preventDefault();
        event.stopPropagation();
        close('outside');
      };
      backdrop.addEventListener('pointerdown', onBackdropPointerDown);
      cleanups.push(() =>
        backdrop.removeEventListener('pointerdown', onBackdropPointerDown),
      );
    }

    if (options.subscribeCamera !== undefined) {
      const unsubscribe = options.subscribeCamera(() => {
        if (closed) return;
        if (scrollBehavior === 'dismiss') close('scroll');
        else if (scrollBehavior === 'reposition') reposition();
      });
      if (typeof unsubscribe === 'function') {
        cameraDisposer = unsubscribe;
      }
    }

    const view =
      portalDoc.defaultView ??
      (globalThis as { window?: Window }).window;
    if (view !== null && view !== undefined) {
      const onResize = (): void => {
        if (!closed) reposition();
      };
      view.addEventListener('resize', onResize);
      cleanups.push(() => view.removeEventListener('resize', onResize));
    }

    if (scrollBehavior !== 'none') {
      const onScroll = (event: Event): void => {
        if (closed) return;
        if (containsOwnedNode(event.target, id)) return;
        if (scrollBehavior === 'dismiss') close('scroll');
        else if (scrollBehavior === 'reposition') reposition();
      };
      targetDoc.addEventListener('scroll', onScroll, { capture: true });
      cleanups.push(() =>
        portalDoc.removeEventListener('scroll', onScroll, { capture: true }),
      );
    }

    if (outsideClick === 'passthrough') {
      const onDocumentPointerDown = (event: Event): void => {
        if (closed) return;
        const path =
          typeof event.composedPath === 'function'
            ? event.composedPath()
            : [event.target];
        for (const node of path) {
          if (containsOwnedNode(node, id)) return;
        }
        close('outside');
      };
      targetDoc.addEventListener('pointerdown', onDocumentPointerDown, {
        capture: true,
      });
      cleanups.push(() =>
        portalDoc.removeEventListener(
          'pointerdown',
          onDocumentPointerDown,
          { capture: true },
        ),
      );
    }

    const focusLayer = options.focusLayer ?? 'popover';
    if (focusLayer !== 'none') {
      const popoverLayer = ((FocusLayer as unknown as Record<string, number>)
        .Popover ?? 4) as FocusLayer;
      frameDisposer = focusStack.push({
        id: `ui-shell:portal:${id}`,
        layer: popoverLayer,
        onKey: options.onKey,
        onCancel: () => close('escape'),
      });
    }

    return handle;
  }

  function closeAll(reason: PortalCloseReason = 'programmatic'): void {
    const snapshot = active.slice().reverse();
    for (const entry of snapshot) entry.close(reason);
  }

  function dispose(): void {
    closeAll('unmount');
    if (rootEl !== null) {
      removeElement(rootEl);
      rootEl = null;
    }
  }

  return {
    get rootEl(): HTMLElement | null {
      return rootEl;
    },
    open,
    closeAll,
    containsOwnedNode,
    dispose,
  };
}
