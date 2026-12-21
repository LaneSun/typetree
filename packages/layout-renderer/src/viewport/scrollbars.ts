import type { Disposer } from '@typetree/kernel';
import type { ViewportLayoutController, ScrollBounds } from './clock.js';

export interface ScrollbarOverlayOptions {
  readonly trackPx?: number; // default 10
  readonly thumbPx?: number; // default 5
  readonly minThumbPx?: number; // default 24
}

export interface ScrollbarThumbMetrics {
  readonly visible: boolean;
  readonly trackLen: number;
  readonly thumbLen: number;
  readonly thumbPos: number;
}

export function computeScrollbarMetrics(
  scrollPos: number,
  maxScroll: number,
  viewDim: number,
  contentDim: number,
  trackLen: number,
  minThumbPx = 24,
): ScrollbarThumbMetrics {
  if (maxScroll <= 0.5 || trackLen <= 0 || contentDim <= 0) {
    return {
      visible: false,
      trackLen: Math.max(0, trackLen),
      thumbLen: 0,
      thumbPos: 0,
    };
  }
  const ratio = Math.min(1, Math.max(0, viewDim / contentDim));
  const thumbLen = Math.min(
    trackLen,
    Math.max(minThumbPx, Math.round(trackLen * ratio)),
  );
  const travel = Math.max(0, trackLen - thumbLen);
  const progress = Math.min(1, Math.max(0, scrollPos / maxScroll));
  const thumbPos = Math.round(progress * travel);
  return { visible: true, trackLen, thumbLen, thumbPos };
}

export function computeScrollFromThumbDelta(
  startScroll: number,
  deltaPx: number,
  maxScroll: number,
  travel: number,
): number {
  if (travel <= 0 || maxScroll <= 0) return 0;
  return Math.min(
    maxScroll,
    Math.max(0, startScroll + (deltaPx / travel) * maxScroll),
  );
}

interface ScrollbarDragState {
  readonly axis: 'x' | 'y';
  readonly pointerId: number;
  readonly startClient: number;
  readonly startScroll: number;
  readonly maxScroll: number;
  readonly travel: number;
  readonly thumb: HTMLElement;
}

function createElementFor(host: HTMLElement, tag: string): HTMLElement {
  const owner = host.ownerDocument;
  if (owner !== null && owner !== undefined && typeof owner.createElement === 'function') {
    return owner.createElement(tag);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    return document.createElement(tag);
  }
  throw new Error('CanvasScrollbarOverlay requires a DOM document');
}

function removeElementSafely(el: HTMLElement): void {
  try {
    const parent = el.parentNode;
    if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
      parent.removeChild(el);
      return;
    }
    if (typeof el.remove === 'function') {
      el.remove();
    }
  } catch {
    // ignore removal failures
  }
}

export class CanvasScrollbarOverlay {
  private readonly _host: HTMLElement;
  private readonly _clock: ViewportLayoutController;
  private readonly _trackPx: number;
  private readonly _thumbPx: number;
  private readonly _minThumbPx: number;
  private readonly _vTrack: HTMLElement;
  private readonly _vThumb: HTMLElement;
  private readonly _hTrack: HTMLElement;
  private readonly _hThumb: HTMLElement;
  private readonly _listeners: Array<{
    readonly target: HTMLElement;
    readonly type: string;
    readonly listener: EventListener;
  }> = [];
  private readonly _unsubscribeMetrics: Disposer;
  private _drag: ScrollbarDragState | null = null;
  private _hoveredY = false;
  private _hoveredX = false;
  private _disposed = false;
  private _lastVerticalMetrics: ScrollbarThumbMetrics;
  private _lastHorizontalMetrics: ScrollbarThumbMetrics;

  constructor(
    host: HTMLElement,
    clock: ViewportLayoutController,
    options?: ScrollbarOverlayOptions,
  ) {
    this._host = host;
    this._clock = clock;
    this._trackPx = options?.trackPx ?? 10;
    this._thumbPx = options?.thumbPx ?? 5;
    this._minThumbPx = options?.minThumbPx ?? 24;

    this._vTrack = createElementFor(host, 'div');
    this._vThumb = createElementFor(host, 'div');
    this._hTrack = createElementFor(host, 'div');
    this._hThumb = createElementFor(host, 'div');

    const thumbOffset = Math.floor((this._trackPx - this._thumbPx) / 2);

    // Track base styles
    for (const track of [this._vTrack, this._hTrack]) {
      track.setAttribute?.('data-tt-scrollbar', 'true');
      track.style.position = 'absolute';
      track.style.zIndex = '15';
      track.style.display = 'none';
      track.style.background = 'transparent';
      track.style.boxShadow = 'none';
      track.style.touchAction = 'none';
      track.style.userSelect = 'none';
    }
    this._vTrack.style.top = '0';
    this._vTrack.style.right = '0';
    this._vTrack.style.width = `${this._trackPx}px`;
    this._vTrack.style.bottom = '0';
    this._hTrack.style.left = '0';
    this._hTrack.style.bottom = '0';
    this._hTrack.style.height = `${this._trackPx}px`;
    this._hTrack.style.right = '0';

    // Thumb base styles
    for (const thumb of [this._vThumb, this._hThumb]) {
      thumb.setAttribute?.('data-tt-scrollbar', 'true');
      thumb.style.position = 'absolute';
      thumb.style.zIndex = '15';
      thumb.style.background = 'var(--tt-border-strong)';
      thumb.style.boxShadow = 'none';
      thumb.style.touchAction = 'none';
      thumb.style.userSelect = 'none';
    }
    this._vThumb.style.top = '0';
    this._vThumb.style.left = `${thumbOffset}px`;
    this._vThumb.style.width = `${this._thumbPx}px`;
    this._vThumb.style.height = '0px';
    this._hThumb.style.left = '0';
    this._hThumb.style.top = `${thumbOffset}px`;
    this._hThumb.style.height = `${this._thumbPx}px`;
    this._hThumb.style.width = '0px';

    this._vTrack.appendChild(this._vThumb);
    this._hTrack.appendChild(this._hThumb);
    this._host.appendChild(this._vTrack);
    this._host.appendChild(this._hTrack);

    this._lastVerticalMetrics = {
      visible: false,
      trackLen: 0,
      thumbLen: 0,
      thumbPos: 0,
    };
    this._lastHorizontalMetrics = {
      visible: false,
      trackLen: 0,
      thumbLen: 0,
      thumbPos: 0,
    };

    this._bindAxisEvents('y', this._vTrack, this._vThumb);
    this._bindAxisEvents('x', this._hTrack, this._hThumb);

    this._unsubscribeMetrics = clock.subscribeMetrics((bounds) => {
      this.sync(bounds);
    });
    this.sync(clock.getScrollBounds());
  }

  get verticalTrack(): HTMLElement {
    return this._vTrack;
  }

  get verticalThumb(): HTMLElement {
    return this._vThumb;
  }

  get horizontalTrack(): HTMLElement {
    return this._hTrack;
  }

  get horizontalThumb(): HTMLElement {
    return this._hThumb;
  }

  get lastVerticalMetrics(): ScrollbarThumbMetrics {
    return this._lastVerticalMetrics;
  }

  get lastHorizontalMetrics(): ScrollbarThumbMetrics {
    return this._lastHorizontalMetrics;
  }

  sync(bounds?: ScrollBounds): void {
    if (this._disposed) return;
    const b = bounds ?? this._clock.getScrollBounds();
    const hasVerticalOverflow = b.maxScrollY > 0.5;
    const hasHorizontalOverflow = b.maxScrollX > 0.5;
    const verticalTrackLen = Math.max(
      0,
      b.viewportHeight - (hasHorizontalOverflow ? this._trackPx : 0),
    );
    const horizontalTrackLen = Math.max(
      0,
      b.viewportWidth - (hasVerticalOverflow ? this._trackPx : 0),
    );

    const vMetrics = computeScrollbarMetrics(
      b.scrollY,
      b.maxScrollY,
      b.viewHeight,
      b.contentHeight,
      verticalTrackLen,
      this._minThumbPx,
    );
    const hMetrics = computeScrollbarMetrics(
      b.scrollX,
      b.maxScrollX,
      b.viewWidth,
      b.contentWidth,
      horizontalTrackLen,
      this._minThumbPx,
    );
    this._lastVerticalMetrics = vMetrics;
    this._lastHorizontalMetrics = hMetrics;

    this._vTrack.style.display = vMetrics.visible ? 'block' : 'none';
    this._hTrack.style.display = hMetrics.visible ? 'block' : 'none';
    this._vTrack.style.bottom = hMetrics.visible ? `${this._trackPx}px` : '0';
    this._hTrack.style.right = vMetrics.visible ? `${this._trackPx}px` : '0';

    if (vMetrics.visible) {
      this._vThumb.style.height = `${vMetrics.thumbLen}px`;
      this._vThumb.style.transform = `translate3d(0, ${vMetrics.thumbPos}px, 0)`;
    } else {
      this._vThumb.style.height = '0px';
      this._vThumb.style.transform = 'translate3d(0, 0px, 0)';
    }
    if (hMetrics.visible) {
      this._hThumb.style.width = `${hMetrics.thumbLen}px`;
      this._hThumb.style.transform = `translate3d(${hMetrics.thumbPos}px, 0, 0)`;
    } else {
      this._hThumb.style.width = '0px';
      this._hThumb.style.transform = 'translate3d(0px, 0, 0)';
    }
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._unsubscribeMetrics();
    for (const entry of this._listeners) {
      entry.target.removeEventListener(entry.type, entry.listener);
    }
    this._listeners.length = 0;
    if (this._drag !== null) {
      const { thumb, pointerId } = this._drag;
      try {
        thumb.releasePointerCapture?.(pointerId);
      } catch {
        // ignore pointer capture release failures
      }
      thumb.style.background = 'var(--tt-border-strong)';
      this._drag = null;
    }
    this._hoveredY = false;
    this._hoveredX = false;
    removeElementSafely(this._vTrack);
    removeElementSafely(this._hTrack);
  }

  private _applyThumbThickness(axis: 'x' | 'y', expanded: boolean): void {
    const hoverThumbPx = Math.min(this._trackPx, Math.max(this._thumbPx, this._thumbPx + 2));
    const hoverThumbOffset = Math.floor((this._trackPx - hoverThumbPx) / 2);
    const thumbOffset = Math.floor((this._trackPx - this._thumbPx) / 2);
    const thickness = expanded ? hoverThumbPx : this._thumbPx;
    const offset = expanded ? hoverThumbOffset : thumbOffset;
    if (axis === 'y') {
      this._vThumb.style.width = `${thickness}px`;
      this._vThumb.style.left = `${offset}px`;
    } else {
      this._hThumb.style.height = `${thickness}px`;
      this._hThumb.style.top = `${offset}px`;
    }
  }

  private _bindAxisEvents(
    axis: 'x' | 'y',
    track: HTMLElement,
    thumb: HTMLElement,
  ): void {
    const addRaw = (
      target: HTMLElement,
      type: string,
      listener: (event: Event) => void,
    ): void => {
      target.addEventListener(type, listener);
      this._listeners.push({ target, type, listener });
    };
    const add = (
      target: HTMLElement,
      type: string,
      handler: (e: PointerEvent) => void,
    ): void => {
      addRaw(target, type, (event) => {
        handler(event as PointerEvent);
      });
    };

    const isHovered = (): boolean => (axis === 'y' ? this._hoveredY : this._hoveredX);
    const setHovered = (value: boolean): void => {
      if (axis === 'y') {
        this._hoveredY = value;
      } else {
        this._hoveredX = value;
      }
    };

    const onThumbPointerDown = (e: PointerEvent): void => {
      e.stopPropagation?.();
      if (e.button !== 0) return;
      e.preventDefault?.();
      const bounds = this._clock.getScrollBounds();
      this.sync(bounds);
      const metrics =
        axis === 'y' ? this._lastVerticalMetrics : this._lastHorizontalMetrics;
      const maxScroll = axis === 'y' ? bounds.maxScrollY : bounds.maxScrollX;
      const startScroll = axis === 'y' ? bounds.scrollY : bounds.scrollX;
      const startClient = axis === 'y' ? e.clientY : e.clientX;
      try {
        thumb.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore pointer capture failures
      }
      this._drag = {
        axis,
        pointerId: e.pointerId,
        startClient,
        startScroll,
        maxScroll,
        travel: Math.max(0, metrics.trackLen - metrics.thumbLen),
        thumb,
      };
      thumb.style.background = 'var(--tt-selection)';
    };

    const onThumbPointerMove = (e: PointerEvent): void => {
      e.stopPropagation?.();
      const drag = this._drag;
      if (drag === null || drag.axis !== axis || drag.pointerId !== e.pointerId) {
        return;
      }
      const client = axis === 'y' ? e.clientY : e.clientX;
      const deltaPx = client - drag.startClient;
      const nextScroll = computeScrollFromThumbDelta(
        drag.startScroll,
        deltaPx,
        drag.maxScroll,
        drag.travel,
      );
      const bounds = this._clock.getScrollBounds();
      if (axis === 'y') {
        this._clock.scrollTo(bounds.scrollX, nextScroll);
      } else {
        this._clock.scrollTo(nextScroll, bounds.scrollY);
      }
    };

    const onThumbPointerFinish = (e: PointerEvent): void => {
      const drag = this._drag;
      if (drag === null || drag.axis !== axis || drag.pointerId !== e.pointerId) {
        return;
      }
      e.stopPropagation?.();
      this._drag = null;
      try {
        drag.thumb.releasePointerCapture?.(drag.pointerId);
      } catch {
        // ignore pointer capture release failures
      }
      drag.thumb.style.background = 'var(--tt-border-strong)';
      if (!isHovered()) {
        this._applyThumbThickness(axis, false);
      }
    };

    add(thumb, 'pointerdown', onThumbPointerDown);
    add(thumb, 'pointermove', onThumbPointerMove);
    add(thumb, 'pointerup', onThumbPointerFinish);
    add(thumb, 'pointercancel', onThumbPointerFinish);
    add(thumb, 'lostpointercapture', onThumbPointerFinish);

    const onTrackPointerDown = (e: PointerEvent): void => {
      e.stopPropagation?.();
      if (e.button !== 0) return;
      const target = e.target;
      if (target !== undefined && target !== null && target !== track) {
        return;
      }
      e.preventDefault?.();
      const bounds = this._clock.getScrollBounds();
      this.sync(bounds);
      const metrics =
        axis === 'y' ? this._lastVerticalMetrics : this._lastHorizontalMetrics;
      if (!metrics.visible) return;
      const rect = track.getBoundingClientRect();
      const local =
        axis === 'y' ? e.clientY - rect.top : e.clientX - rect.left;
      if (local < metrics.thumbPos) {
        if (axis === 'y') {
          this._clock.scrollBy(0, -0.85 * bounds.viewHeight);
        } else {
          this._clock.scrollBy(-0.85 * bounds.viewWidth, 0);
        }
      } else if (local > metrics.thumbPos + metrics.thumbLen) {
        if (axis === 'y') {
          this._clock.scrollBy(0, 0.85 * bounds.viewHeight);
        } else {
          this._clock.scrollBy(0.85 * bounds.viewWidth, 0);
        }
      }
    };
    add(track, 'pointerdown', onTrackPointerDown);

    const onTrackPointerEnter = (): void => {
      setHovered(true);
      this._applyThumbThickness(axis, true);
    };
    const onTrackPointerLeave = (): void => {
      setHovered(false);
      if (this._drag === null || this._drag.axis !== axis) {
        this._applyThumbThickness(axis, false);
      }
    };
    add(track, 'pointerenter', onTrackPointerEnter);
    add(track, 'pointerleave', onTrackPointerLeave);

    const blockInteraction = (event: Event): void => {
      event.stopPropagation?.();
      event.preventDefault?.();
    };
    addRaw(track, 'pointermove', (event) => {
      event.stopPropagation?.();
    });
    addRaw(track, 'dblclick', blockInteraction);
    addRaw(track, 'contextmenu', blockInteraction);
    addRaw(thumb, 'dblclick', blockInteraction);
    addRaw(thumb, 'contextmenu', blockInteraction);
  }
}

export function attachCanvasScrollbars(
  host: HTMLElement,
  clock: ViewportLayoutController,
  options?: ScrollbarOverlayOptions,
): CanvasScrollbarOverlay {
  return new CanvasScrollbarOverlay(host, clock, options);
}
