const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

const HUE_RE = /^[a-zA-Z0-9_-]+$/;

const BADGE_CSS = `
:host {
  display: inline-flex;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
.badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  height: 16px;
  padding: 0 4px;
  font-family: inherit;
  font-size: 10px;
  line-height: 1;
  font-weight: 500;
  white-space: nowrap;
  border: 1px solid var(--_badge-stroke, var(--tt-border));
  border-radius: var(--tt-radius, 0px);
  box-shadow: none;
  color: var(--_badge-fg, var(--tt-fg));
  background: var(--_badge-bg, var(--tt-bg-elevated));
}
:host([mono]) .badge {
  font-family: var(--tt-font-mono);
}
:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
  outline-offset: -1px;
}
`;

let badgeSheet: CSSStyleSheet | null = null;

function attachBadgeStyles(root: ShadowRoot): void {
  if (
    typeof CSSStyleSheet !== 'undefined' &&
    'adoptedStyleSheets' in root &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  ) {
    try {
      if (badgeSheet === null) {
        const created = new CSSStyleSheet();
        created.replaceSync(BADGE_CSS);
        badgeSheet = created;
      }
      root.adoptedStyleSheets = [badgeSheet];
      return;
    } catch {
      // Fall through to the <style> element fallback.
    }
  }
  const style = document.createElement('style');
  style.textContent = BADGE_CSS;
  root.appendChild(style);
}

function sanitizeHue(raw: string | null): string {
  if (raw !== null && HUE_RE.test(raw)) return raw;
  return 'neutral';
}

export class TtBadgeElement extends BaseHTMLElement {
  static readonly observedAttributes = ['hue', 'mono'] as const;

  private readonly _root: ShadowRoot;
  private readonly _badge: HTMLSpanElement;

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    attachBadgeStyles(this._root);
    const badge = document.createElement('span');
    badge.setAttribute('part', 'badge');
    badge.className = 'badge';
    const slot = document.createElement('slot');
    badge.appendChild(slot);
    this._root.appendChild(badge);
    this._badge = badge;
    this.updateHue();
  }

  get hue(): string {
    return sanitizeHue(this.getAttribute('hue'));
  }

  set hue(value: string) {
    if (HUE_RE.test(value)) {
      this.setAttribute('hue', value);
    } else {
      this.removeAttribute('hue');
    }
  }

  get mono(): boolean {
    return this.hasAttribute('mono');
  }

  set mono(value: boolean) {
    if (value) {
      this.setAttribute('mono', '');
    } else {
      this.removeAttribute('mono');
    }
  }

  attributeChangedCallback(name: string): void {
    if (name === 'hue') this.updateHue();
  }

  connectedCallback(): void {
    this.updateHue();
  }

  private updateHue(): void {
    const hue = this.hue;
    this._badge.style.setProperty('--_badge-fg', `var(--tt-hue-${hue}-fg, var(--tt-fg))`);
    this._badge.style.setProperty('--_badge-bg', `var(--tt-hue-${hue}-bg, var(--tt-bg-elevated))`);
    this._badge.style.setProperty('--_badge-stroke', `var(--tt-hue-${hue}-stroke, var(--tt-border))`);
  }
}
