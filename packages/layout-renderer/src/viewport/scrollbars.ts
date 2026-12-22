import type { Disposer } from '@typetree/kernel';
import { Z_LAYERS } from '../contracts.js';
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
  readonly thumb: HTMLElement;
  readonly track: HTMLElement;
}

interface TrackHoldState {
  readonly axis: 'x' | 'y';
  readonly pointerId: number;
  readonly direction: 1 | -1;
  readonly clientX: number;
  readonly clientY: number;
  readonly track: HTMLElement;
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
  private _lastVVisible: string | null = null;
  private _lastVTop: string | null = null;
  private _lastVTopOffset: number | null = null;
  private _lastVHeight: string | null = null;
  private _lastVTransform: string | null = null;
  private _lastHVisible: string | null = null;
  private _lastHLeft: string | null = null;
  private _lastHWidth: string | null = null;
  private _lastHTransform: string | null = null;
  private _trackHold: TrackHoldState | null = null;
  private _trackHoldTimer: ReturnType<typeof setTimeout> | null = null;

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
      track.style.zIndex = String(Z_LAYERS.scrollbars);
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
    this._hTrack.style.background = 'var(--tt-bg)';
    this._hTrack.style.borderTop = '1px solid var(--tt-border)';
    this._hTrack.style.boxSizing = 'border-box';

    // Thumb base styles
    for (const thumb of [this._vThumb, this._hThumb]) {
      thumb.setAttribute?.('data-tt-scrollbar', 'true');
      thumb.style.position = 'absolute';
      thumb.style.zIndex = String(Z_LAYERS.scrollbars);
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
    const topInsetPx = Math.max(0, b.topInsetPx ?? 0);
    const minScrollY = b.minScrollY ?? 0;
    const effectiveContentHeight = b.contentHeight + Math.max(0, -minScrollY);
    const hasVerticalOverflow =
      b.maxScrollY > 0.5 || effectiveContentHeight > b.viewHeight + 0.5;
    const hasHorizontalOverflow = b.maxScrollX > 0.5;
    const verticalTrackLen = Math.max(
      0,
      b.viewportHeight -
        topInsetPx -
        (hasHorizontalOverflow ? this._trackPx : 0),
    );
    const horizontalTrackLen = Math.max(
      0,
      b.viewportWidth - (hasVerticalOverflow ? this._trackPx : 0),
    );

    if (this._lastVTopOffset !== topInsetPx) {
      this._vTrack.style.top = `${topInsetPx}px`;
      this._lastVTopOffset = topInsetPx;
    }

    const vScrollSpan = Math.max(0, b.maxScrollY - minScrollY);
    const vScrollOffset = Math.max(0, b.scrollY - minScrollY);
    const vMetricsRaw = computeScrollbarMetrics(
      vScrollOffset,
      vScrollSpan,
      b.viewHeight,
      b.contentHeight + Math.max(0, -minScrollY),
      verticalTrackLen,
      this._minThumbPx,
    );
    const vMetrics: ScrollbarThumbMetrics = hasVerticalOverflow
      ? vMetricsRaw
      : {
          visible: false,
          trackLen: vMetricsRaw.trackLen,
          thumbLen: 0,
          thumbPos: 0,
        };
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

    const vDisplay = vMetrics.visible ? 'block' : 'none';
    if (this._lastVVisible !== vDisplay) {
      this._vTrack.style.display = vDisplay;
      this._lastVVisible = vDisplay;
    }
    const hDisplay = hMetrics.visible ? 'block' : 'none';
    if (this._lastHVisible !== hDisplay) {
      this._hTrack.style.display = hDisplay;
      this._lastHVisible = hDisplay;
    }
    const vBottom = hMetrics.visible ? `${this._trackPx}px` : '0';
    if (this._lastVTop !== vBottom) {
      this._vTrack.style.bottom = vBottom;
      this._lastVTop = vBottom;
    }
    const hRight = vMetrics.visible ? `${this._trackPx}px` : '0';
    if (this._lastHLeft !== hRight) {
      this._hTrack.style.right = hRight;
      this._lastHLeft = hRight;
    }

    const vThumbHeight = vMetrics.visible
      ? `${vMetrics.thumbLen}px`
      : '0px';
    const vThumbTransform = vMetrics.visible
      ? `translate3d(0, ${vMetrics.thumbPos}px, 0)`
      : 'translate3d(0, 0px, 0)';
    if (this._lastVHeight !== vThumbHeight) {
      this._vThumb.style.height = vThumbHeight;
      this._lastVHeight = vThumbHeight;
    }
    if (this._lastVTransform !== vThumbTransform) {
      this._vThumb.style.transform = vThumbTransform;
      this._lastVTransform = vThumbTransform;
    }

    const hThumbWidth = hMetrics.visible
      ? `${hMetrics.thumbLen}px`
      : '0px';
    const hThumbTransform = hMetrics.visible
      ? `translate3d(${hMetrics.thumbPos}px, 0, 0)`
      : 'translate3d(0px, 0, 0)';
    if (this._lastHWidth !== hThumbWidth) {
      this._hThumb.style.width = hThumbWidth;
      this._lastHWidth = hThumbWidth;
    }
    if (this._lastHTransform !== hThumbTransform) {
      this._hThumb.style.transform = hThumbTransform;
      this._lastHTransform = hThumbTransform;
    }
  }

  detach(): void {
    this.dispose();
  }

  dispose(): void {
    if (this._disposed) return;
    this._stopTrackHold();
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

  private _computeLiveTrackLen(
    axis: 'x' | 'y',
    bounds: ScrollBounds,
    track: HTMLElement,
  ): number {
    const hasV = bounds.maxScrollY > 0.5;
    const hasH = bounds.maxScrollX > 0.5;
    const computed =
      axis === 'y'
        ? Math.max(
            0,
            bounds.viewportHeight -
              Math.max(0, bounds.topInsetPx ?? 0) -
              (hasH ? this._trackPx : 0),
          )
        : Math.max(0, bounds.viewportWidth - (hasV ? this._trackPx : 0));
    let rectLen = 0;
    try {
      const rect = track.getBoundingClientRect();
      rectLen = axis === 'y' ? rect.height : rect.width;
    } catch {
      rectLen = 0;
    }
    if (!(rectLen > 0) || !Number.isFinite(rectLen)) return computed;
    // A track can never extend beyond the viewport-derived track span; if the
    // DOM rect looks stale/oversized, trust the live layout-derived length.
    const upper = computed > 0 ? computed : rectLen;
    return Math.min(rectLen, upper);
  }

  private _stepTrackHold(hold: TrackHoldState): boolean {
    const bounds = this._clock.getScrollBounds();
    const maxScroll = hold.axis === 'y' ? bounds.maxScrollY : bounds.maxScrollX;
    const minScroll =
      hold.axis === 'y' ? (bounds.minScrollY ?? 0) : 0;
    const viewDim = hold.axis === 'y' ? bounds.viewHeight : bounds.viewWidth;
    const currentScroll =
      hold.axis === 'y' ? bounds.scrollY : bounds.scrollX;
    const pageStep = 0.85 * viewDim;
    const target = Math.min(
      maxScroll,
      Math.max(minScroll, currentScroll + hold.direction * pageStep),
    );
    if (Math.abs(target - currentScroll) <= 1e-6) return false;
    if (hold.axis === 'y') {
      this._clock.scrollTo(bounds.scrollX, target);
    } else {
      this._clock.scrollTo(target, bounds.scrollY);
    }

    const after = this._clock.getScrollBounds();
    this.sync(after);
    const metrics =
      hold.axis === 'y'
        ? this._lastVerticalMetrics
        : this._lastHorizontalMetrics;
    const rect = hold.track.getBoundingClientRect();
    const local =
      hold.axis === 'y'
        ? hold.clientY - rect.top
        : hold.clientX - rect.left;
    if (
      local >= metrics.thumbPos &&
      local <= metrics.thumbPos + metrics.thumbLen
    ) {
      return false;
    }
    const afterScroll =
      hold.axis === 'y' ? after.scrollY : after.scrollX;
    const afterMax =
      hold.axis === 'y' ? after.maxScrollY : after.maxScrollX;
    const afterMin =
      hold.axis === 'y' ? (after.minScrollY ?? 0) : 0;
    if (hold.direction > 0 && afterScroll >= afterMax - 0.5) return false;
    if (hold.direction < 0 && afterScroll <= afterMin + 0.5) return false;
    return true;
  }

  private _scheduleTrackHold(delay: number): void {
    const hold = this._trackHold;
    if (hold === null || this._disposed) return;
    if (this._trackHoldTimer !== null) {
      clearTimeout(this._trackHoldTimer);
    }
    this._trackHoldTimer = setTimeout(() => {
      this._trackHoldTimer = null;
      if (this._disposed) return;
      const current = this._trackHold;
      if (current === null || current !== hold) return;
      const continueHold = this._stepTrackHold(current);
      if (continueHold) {
        this._scheduleTrackHold(70);
      } else {
        this._stopTrackHold();
      }
    }, delay);
  }

  private _stopTrackHold(): void {
    if (this._trackHoldTimer !== null) {
      clearTimeout(this._trackHoldTimer);
      this._trackHoldTimer = null;
    }
    const hold = this._trackHold;
    this._trackHold = null;
    if (hold !== null) {
      try {
        hold.track.releasePointerCapture?.(hold.pointerId);
      } catch {
        // ignore pointer capture release failures
      }
    }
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
      this._stopTrackHold();
      const bounds = this._clock.getScrollBounds();
      this.sync(bounds);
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
        thumb,
        track,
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
      const bounds = this._clock.getScrollBounds();
      const trackLen = this._computeLiveTrackLen(axis, bounds, drag.track);
      const minScrollY = axis === 'y' ? (bounds.minScrollY ?? 0) : 0;
      const maxScroll = axis === 'y' ? bounds.maxScrollY : bounds.maxScrollX;
      const vScrollSpan = Math.max(0, maxScroll - minScrollY);
      const metrics = computeScrollbarMetrics(
        axis === 'y'
          ? Math.max(0, bounds.scrollY - minScrollY)
          : bounds.scrollX,
        axis === 'y' ? vScrollSpan : maxScroll,
        axis === 'y' ? bounds.viewHeight : bounds.viewWidth,
        axis === 'y'
          ? bounds.contentHeight + Math.max(0, -minScrollY)
          : bounds.contentWidth,
        trackLen,
        this._minThumbPx,
      );
      const travel = Math.max(0, metrics.trackLen - metrics.thumbLen);
      const nextScroll = computeScrollFromThumbDelta(
        axis === 'y' ? drag.startScroll - minScrollY : drag.startScroll,
        deltaPx,
        axis === 'y' ? vScrollSpan : maxScroll,
        travel,
      );
      if (axis === 'y') {
        this._clock.scrollTo(bounds.scrollX, minScrollY + nextScroll);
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
      this._stopTrackHold();
      const bounds = this._clock.getScrollBounds();
      this.sync(bounds);
      const metrics =
        axis === 'y' ? this._lastVerticalMetrics : this._lastHorizontalMetrics;
      if (!metrics.visible) return;
      const rect = track.getBoundingClientRect();
      const local =
        axis === 'y' ? e.clientY - rect.top : e.clientX - rect.left;
      const maxScroll = axis === 'y' ? bounds.maxScrollY : bounds.maxScrollX;
      const minScroll = axis === 'y' ? (bounds.minScrollY ?? 0) : 0;
      const scrollSpan = Math.max(0, maxScroll - minScroll);
      if (e.shiftKey) {
        const travel = Math.max(0, metrics.trackLen - metrics.thumbLen);
        const desiredThumbPos =
          travel > 0
            ? Math.min(travel, Math.max(0, local - metrics.thumbLen / 2))
            : 0;
        const nextScroll =
          travel > 0
            ? minScroll + (desiredThumbPos / travel) * scrollSpan
            : minScroll;
        if (axis === 'y') {
          this._clock.scrollTo(bounds.scrollX, nextScroll);
        } else {
          this._clock.scrollTo(nextScroll, bounds.scrollY);
        }
        return;
      }
      let direction: 1 | -1;
      if (local < metrics.thumbPos) {
        direction = -1;
      } else if (local > metrics.thumbPos + metrics.thumbLen) {
        direction = 1;
      } else {
        return;
      }
      try {
        track.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore pointer capture failures
      }
      const hold: TrackHoldState = {
        axis,
        pointerId: e.pointerId,
        direction,
        clientX: e.clientX,
        clientY: e.clientY,
        track,
      };
      this._trackHold = hold;
      const continueHold = this._stepTrackHold(hold);
      if (continueHold) {
        this._scheduleTrackHold(320);
      } else {
        this._stopTrackHold();
      }
    };
    add(track, 'pointerdown', onTrackPointerDown);

    const onTrackPointerEnd = (e: PointerEvent): void => {
      const hold = this._trackHold;
      if (hold === null || hold.axis !== axis) return;
      if (e.pointerId !== undefined && e.pointerId !== hold.pointerId) return;
      this._stopTrackHold();
    };
    add(track, 'pointerup', onTrackPointerEnd);
    add(track, 'pointercancel', onTrackPointerEnd);
    add(track, 'lostpointercapture', onTrackPointerEnd);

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
