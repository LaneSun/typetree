import type { AnchorRect } from '../contracts.js';

export type PopoverPlacement =
  | 'bottom-start'
  | 'bottom-end'
  | 'top-start'
  | 'top-end'
  | 'right-start'
  | 'left-start';

export interface PopoverPositionResult {
  readonly x: number;
  readonly y: number;
  readonly placement: PopoverPlacement;
  readonly flipped: boolean;
}

export function computePopoverPosition(
  anchor: AnchorRect,
  popoverSize: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  preferred: PopoverPlacement = 'bottom-start',
  offset = 2,
  margin = 4,
): PopoverPositionResult {
  const aw = anchor.width ?? 0;
  const ah = anchor.height ?? 0;
  const pw = popoverSize.width;
  const ph = popoverSize.height;
  const vw = viewport.width;
  const vh = viewport.height;

  const maxX = Math.max(margin, vw - pw - margin);
  const maxY = Math.max(margin, vh - ph - margin);
  const clampX = (value: number): number => Math.min(maxX, Math.max(margin, value));
  const clampY = (value: number): number => Math.min(maxY, Math.max(margin, value));

  if (preferred === 'right-start' || preferred === 'left-start') {
    const rightX = anchor.x + aw + offset;
    const leftX = anchor.x - offset - pw;
    const currentX = preferred === 'right-start' ? rightX : leftX;
    const fitsX = (x: number): boolean => x >= margin && x + pw <= vw - margin;

    let placement: PopoverPlacement = preferred;
    if (!fitsX(currentX)) {
      const currentSpace =
        preferred === 'right-start'
          ? vw - margin - (anchor.x + aw) - offset
          : anchor.x - margin - offset;
      const oppositeSpace =
        preferred === 'right-start'
          ? anchor.x - margin - offset
          : vw - margin - (anchor.x + aw) - offset;
      if (oppositeSpace > currentSpace) {
        placement = preferred === 'right-start' ? 'left-start' : 'right-start';
      }
    }

    const finalX = placement === 'right-start' ? rightX : leftX;
    return {
      x: clampX(finalX),
      y: clampY(anchor.y),
      placement,
      flipped: placement !== preferred,
    };
  }

  let primary: 'top' | 'bottom' = preferred.startsWith('bottom') ? 'bottom' : 'top';
  let align: 'start' | 'end' = preferred.endsWith('end') ? 'end' : 'start';

  const topY = anchor.y - offset - ph;
  const bottomY = anchor.y + ah + offset;
  const yFor = (side: 'top' | 'bottom'): number => (side === 'bottom' ? bottomY : topY);
  const fitsY = (y: number): boolean => y >= margin && y + ph <= vh - margin;

  if (!fitsY(yFor(primary))) {
    const bottomSpace = vh - margin - (anchor.y + ah) - offset;
    const topSpace = anchor.y - margin - offset;
    const opposite = primary === 'bottom' ? 'top' : 'bottom';
    const oppositeFits = fitsY(yFor(opposite));
    const currentSpace = primary === 'bottom' ? bottomSpace : topSpace;
    const oppositeSpace = primary === 'bottom' ? topSpace : bottomSpace;
    if (oppositeFits || oppositeSpace > currentSpace) {
      primary = opposite;
    }
  }

  const xFor = (value: 'start' | 'end'): number =>
    value === 'start' ? anchor.x : anchor.x + aw - pw;
  const fitsX = (x: number): boolean => x >= margin && x + pw <= vw - margin;

  if (!fitsX(xFor(align))) {
    const oppositeAlign: 'start' | 'end' = align === 'start' ? 'end' : 'start';
    if (fitsX(xFor(oppositeAlign))) {
      align = oppositeAlign;
    }
  }

  const placement: PopoverPlacement = `${primary}-${align}`;
  return {
    x: clampX(xFor(align)),
    y: clampY(yFor(primary)),
    placement,
    flipped: placement !== preferred,
  };
}

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const POPOVER_CSS = `
:host {
  position: fixed;
  z-index: 1000;
  display: block;
  box-sizing: border-box;
  box-shadow: none;
}
:host(:not([open])) {
  display: none;
}
.surface {
  background: var(--tt-bg-elevated);
  color: var(--tt-fg);
  border: 1px solid var(--tt-border-strong);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
  box-sizing: border-box;
}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

let popoverSheet: CSSStyleSheet | null = null;

function attachPopoverStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (popoverSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(POPOVER_CSS);
        popoverSheet = created;
      }
      root.adoptedStyleSheets = [popoverSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = POPOVER_CSS;
  root.appendChild(style);
}

function isPopoverPlacement(value: string | null): value is PopoverPlacement {
  return (
    value === 'bottom-start' ||
    value === 'bottom-end' ||
    value === 'top-start' ||
    value === 'top-end' ||
    value === 'right-start' ||
    value === 'left-start'
  );
}

export class TtPopoverElement extends BaseHTMLElement {
  static readonly observedAttributes = ['placement', 'open', 'offset'] as const;

  private readonly _root: ShadowRoot;
  private readonly _surface: HTMLDivElement;
  private _anchor: AnchorRect | null = null;
  private _listening = false;

  private readonly _onResize = (): void => {
    if (this.open) this.reposition();
  };

  private readonly _onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    const closeEvent = new CustomEvent('tt-close', {
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    const notPrevented = this.dispatchEvent(closeEvent);
    if (notPrevented) this.hide();
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    attachPopoverStyles(this._root);

    const surface = document.createElement('div');
    surface.setAttribute('part', 'surface');
    surface.className = 'surface';
    const slot = document.createElement('slot');
    surface.appendChild(slot);
    this._root.appendChild(surface);
    this._surface = surface;
  }

  get placement(): PopoverPlacement {
    const raw = this.getAttribute('placement');
    return isPopoverPlacement(raw) ? raw : 'bottom-start';
  }

  set placement(value: PopoverPlacement) {
    this.setAttribute('placement', value);
  }

  get open(): boolean {
    return this.hasAttribute('open');
  }

  set open(value: boolean) {
    if (value) {
      this.setAttribute('open', '');
    } else {
      this.removeAttribute('open');
    }
  }

  get offset(): number {
    const raw = this.getAttribute('offset');
    if (raw === null) return 2;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : 2;
  }

  set offset(value: number) {
    if (Number.isFinite(value)) {
      this.setAttribute('offset', String(value));
    } else {
      this.removeAttribute('offset');
    }
  }

  get anchor(): AnchorRect | null {
    return this._anchor;
  }

  set anchor(value: AnchorRect | null) {
    this._anchor = value;
    if (value !== null && this.open) this.reposition();
  }

  showAt(anchor: AnchorRect, placement?: PopoverPlacement): void {
    this._anchor = anchor;
    if (placement !== undefined) this.placement = placement;
    if (!this.open) this.open = true;
    this.attachOpenListeners();
    this.reposition();
  }

  hide(): void {
    if (this.open) this.removeAttribute('open');
    this.detachOpenListeners();
  }

  reposition(): PopoverPositionResult | null {
    const anchor = this._anchor;
    if (anchor === null) return null;

    const rect = this._surface.getBoundingClientRect();
    const width = rect.width || this._surface.offsetWidth || 0;
    const height = rect.height || this._surface.offsetHeight || 0;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 0;

    const result = computePopoverPosition(
      anchor,
      { width, height },
      { width: vw, height: vh },
      this.placement,
      this.offset,
    );

    this.style.left = `${result.x}px`;
    this.style.top = `${result.y}px`;
    this.setAttribute('data-resolved-placement', result.placement);
    return result;
  }

  attributeChangedCallback(name: string): void {
    if (name === 'open') {
      this.syncOpen();
    } else if ((name === 'placement' || name === 'offset') && this.open) {
      this.reposition();
    }
  }

  connectedCallback(): void {
    if (!this.hasAttribute('role')) {
      this.setAttribute('role', 'dialog');
    }
    if (this.open) {
      this.syncOpen();
    }
  }

  disconnectedCallback(): void {
    this.detachOpenListeners();
  }

  private syncOpen(): void {
    if (this.open) {
      this.attachOpenListeners();
      if (this._anchor !== null) this.reposition();
    } else {
      this.detachOpenListeners();
    }
  }

  private attachOpenListeners(): void {
    if (this._listening) return;
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this._onResize);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this._onKeyDown);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this._onKeyDown);
    }
    this._listening = true;
  }

  private detachOpenListeners(): void {
    if (!this._listening) return;
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this._onResize);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this._onKeyDown);
    } else if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this._onKeyDown);
    }
    this._listening = false;
  }
}
