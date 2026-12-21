import {
  ICON_PATHS,
  ICON_RECTS,
  computeIconStrokeWidth,
  isIconName,
} from '../tokens/icons.js';

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const ICON_CSS = `
:host {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
  vertical-align: middle;
}
svg {
  display: block;
  flex: none;
}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

let iconSheet: CSSStyleSheet | null = null;

function attachIconStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (iconSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(ICON_CSS);
        iconSheet = created;
      }
      root.adoptedStyleSheets = [iconSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = ICON_CSS;
  root.appendChild(style);
}

function sanitizeSize(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 12;
}

export class TtIconElement extends BaseHTMLElement {
  static readonly observedAttributes = ['name', 'size', 'label'] as const;

  private readonly _root: ShadowRoot;

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    attachIconStyles(this._root);
    this.render();
  }

  get name(): string {
    return this.getAttribute('name') ?? '';
  }

  set name(value: string) {
    this.setAttribute('name', value);
  }

  get size(): number {
    const raw = this.getAttribute('size');
    if (raw === null) return 12;
    return sanitizeSize(Number(raw));
  }

  set size(value: number) {
    this.setAttribute('size', String(sanitizeSize(value)));
  }

  get label(): string | null {
    return this.getAttribute('label');
  }

  set label(value: string | null) {
    if (value === null) {
      this.removeAttribute('label');
    } else {
      this.setAttribute('label', value);
    }
  }

  attributeChangedCallback(): void {
    this.render();
  }

  connectedCallback(): void {
    this.render();
  }

  private render(): void {
    if (!this._root) return;

    const existing = this._root.querySelector('svg');
    if (existing !== null) existing.remove();

    const size = this.size;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(computeIconStrokeWidth(size)));
    svg.setAttribute('stroke-linecap', 'square');
    svg.setAttribute('stroke-linejoin', 'miter');
    const label = this.label;
    if (label !== null && label.trim().length > 0) {
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', label);
    } else {
      svg.setAttribute('aria-hidden', 'true');
    }

    const name = this.name;
    if (isIconName(name)) {
      const rects = ICON_RECTS[name];
      if (rects !== undefined) {
        for (const rect of rects) {
          const rectEl = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          rectEl.setAttribute('x', String(rect.x));
          rectEl.setAttribute('y', String(rect.y));
          rectEl.setAttribute('width', String(rect.width));
          rectEl.setAttribute('height', String(rect.height));
          rectEl.setAttribute('fill', 'currentColor');
          rectEl.setAttribute('stroke', 'none');
          svg.appendChild(rectEl);
        }
      } else {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', ICON_PATHS[name]);
        svg.appendChild(path);
      }
    }

    this._root.appendChild(svg);
  }
}
