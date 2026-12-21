import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effect } from '@typetree/core';
import { createThemeService } from '../src/tokens/theme-service.js';
import {
  ICON_PATHS,
  ICON_RECTS,
  computeIconStrokeWidth,
  isIconName,
  renderIconSvg,
} from '../src/tokens/icons.js';
import {
  ELEMENT_TAG_MAP,
  TtBadgeElement,
  TtButtonElement,
  TtChipElement,
  TtIconElement,
  TtInputElement,
  TtPopoverElement,
  TtSelectElement,
  computePopoverPosition,
  registerAllElements,
} from '../src/elements/register.js';

// ---------------------------------------------------------------------------
// Mock infrastructure (node test environment has no DOM globals)
// ---------------------------------------------------------------------------

class MockCSSStyleSheet {
  cssText = '';

  replaceSync(cssText: string): void {
    this.cssText = cssText;
  }
}

interface MockMediaListener {
  (event: { matches: boolean }): void;
}

function createMockMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<MockMediaListener>();
  const queries: string[] = [];

  const mql = {
    get matches(): boolean {
      return matches;
    },
    addEventListener(type: string, listener: MockMediaListener): void {
      if (type === 'change') listeners.add(listener);
    },
    removeEventListener(type: string, listener: MockMediaListener): void {
      if (type === 'change') listeners.delete(listener);
    },
  };

  const matchMedia = vi.fn((query: string) => {
    queries.push(query);
    return mql;
  });

  return {
    matchMedia,
    mql,
    queries,
    setMatchesSilently(next: boolean): void {
      matches = next;
    },
    dispatch(next: boolean): void {
      matches = next;
      for (const listener of [...listeners]) listener({ matches: next });
    },
  };
}

type MockMatchMediaState = ReturnType<typeof createMockMatchMedia>;

interface MockTarget {
  readonly attributes: Map<string, string>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  readonly ownerDocument: { adoptedStyleSheets: unknown[] };
}

function createMockTarget(): MockTarget {
  const attributes = new Map<string, string>();
  return {
    attributes,
    setAttribute(name: string, value: string): void {
      attributes.set(name, String(value));
    },
    getAttribute(name: string): string | null {
      return attributes.has(name) ? (attributes.get(name) as string) : null;
    },
    ownerDocument: { adoptedStyleSheets: [] },
  };
}

const originalCSSStyleSheetDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'CSSStyleSheet',
);
const originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'matchMedia',
);
const originalCustomElementsDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'customElements',
);

function restoreGlobalProperty(
  name: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(globalThis, name);
  } else {
    Object.defineProperty(globalThis, name, descriptor);
  }
}

let matchMediaState: MockMatchMediaState;

beforeEach(() => {
  (globalThis as unknown as Record<string, unknown>).CSSStyleSheet =
    MockCSSStyleSheet;
  matchMediaState = createMockMatchMedia(false);
  (globalThis as unknown as Record<string, unknown>).matchMedia =
    matchMediaState.matchMedia;
});

afterEach(() => {
  restoreGlobalProperty('CSSStyleSheet', originalCSSStyleSheetDescriptor);
  restoreGlobalProperty('matchMedia', originalMatchMediaDescriptor);
  restoreGlobalProperty('customElements', originalCustomElementsDescriptor);
});

interface ParsedOklch {
  readonly lightness: number;
  readonly chroma: number;
  readonly hue: number;
  readonly alpha: number | null;
}

function parseOklch(value: string): ParsedOklch {
  const match =
    /^oklch\((-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)(?: \/ (-?\d+(?:\.\d+)?))?\)$/.exec(
      value,
    );
  if (match === null) {
    throw new Error(`Invalid oklch() string: ${value}`);
  }
  return {
    lightness: Number(match[1]),
    chroma: Number(match[2]),
    hue: Number(match[3]),
    alpha: match[4] === undefined ? null : Number(match[4]),
  };
}

// ---------------------------------------------------------------------------
// 1. createThemeService: modes, DOM attribute, palette ladder, system tracking
// ---------------------------------------------------------------------------

const EXPECTED_DARK_PALETTE = {
  bg: 'oklch(0.22 0 0)',
  bgSunken: 'oklch(0.19 0 0)',
  bgElevated: 'oklch(0.25 0 0)',
  border: 'oklch(0.28 0 0)',
  borderStrong: 'oklch(0.37 0 0)',
  fg: 'oklch(0.78 0 0)',
  fgBright: 'oklch(0.95 0 0)',
  fgMuted: 'oklch(0.54 0 0)',
  selection: 'oklch(0.58 0.14 240)',
  selectionFill: 'oklch(0.58 0.14 240 / 0.22)',
  cursorAccent: 'oklch(0.66 0.18 240)',
  searchHighlight: 'oklch(0.68 0.14 82 / 0.28)',
  searchActive: 'oklch(0.72 0.17 82 / 0.52)',
  radius: 0,
  fontMono: "'JetBrains Mono', ui-monospace, monospace",
  fontSans: 'system-ui, -apple-system, sans-serif',
  fontSizePx: 12,
  lineHeightPx: 18,
} as const;

const EXPECTED_LIGHT_PALETTE = {
  bg: 'oklch(0.99 0 0)',
  bgSunken: 'oklch(0.935 0 0)',
  bgElevated: 'oklch(0.96 0 0)',
  border: 'oklch(0.80 0 0)',
  borderStrong: 'oklch(0.62 0 0)',
  fg: 'oklch(0.32 0 0)',
  fgBright: 'oklch(0.15 0 0)',
  fgMuted: 'oklch(0.56 0 0)',
  selection: 'oklch(0.48 0.17 250)',
  selectionFill: 'oklch(0.48 0.17 250 / 0.18)',
  cursorAccent: 'oklch(0.46 0.19 250)',
  searchHighlight: 'oklch(0.53 0.14 82 / 0.28)',
  searchActive: 'oklch(0.49 0.17 82 / 0.52)',
  radius: 0,
  fontMono: "'JetBrains Mono', ui-monospace, monospace",
  fontSans: 'system-ui, -apple-system, sans-serif',
  fontSizePx: 12,
  lineHeightPx: 18,
} as const;

const HUE_ANGLES = {
  neutral: 0,
  cyan: 195,
  blue: 240,
  green: 148,
  amber: 82,
  purple: 305,
  red: 25,
} as const;

const HUE_ROLES = ['fg', 'bg', 'stroke', 'fill'] as const;

const HUE_PARAMS_BY_MODE = {
  dark: {
    fg: { lightness: 0.76, chroma: 0.105, alpha: null },
    bg: { lightness: 0.72, chroma: 0.1, alpha: 0.12 },
    stroke: { lightness: 0.68, chroma: 0.11, alpha: 0.45 },
    fill: { lightness: 0.72, chroma: 0.11, alpha: 0.22 },
  },
  light: {
    fg: { lightness: 0.44, chroma: 0.115, alpha: null },
    bg: { lightness: 0.56, chroma: 0.1, alpha: 0.11 },
    stroke: { lightness: 0.52, chroma: 0.11, alpha: 0.42 },
    fill: { lightness: 0.56, chroma: 0.11, alpha: 0.18 },
  },
} as const;

describe('createThemeService', () => {
  it('initializes in dark mode, writes data-theme, and exposes the exact OKLCH ladder', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'dark',
      target as unknown as HTMLElement,
    );

    expect(matchMediaState.queries).toEqual(['(prefers-color-scheme: dark)']);
    expect(service.mode()).toBe('dark');
    expect(service.resolvedMode()).toBe('dark');
    expect(target.getAttribute('data-theme')).toBe('dark');

    const palette = service.palette();
    expect(palette.mode).toBe('dark');
    expect(palette).toMatchObject(EXPECTED_DARK_PALETTE);
  });

  it('initializes in light mode, writes data-theme, and exposes the exact OKLCH ladder', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'light',
      target as unknown as HTMLElement,
    );

    expect(matchMediaState.queries).toEqual(['(prefers-color-scheme: dark)']);
    expect(service.mode()).toBe('light');
    expect(service.resolvedMode()).toBe('light');
    expect(target.getAttribute('data-theme')).toBe('light');

    const palette = service.palette();
    expect(palette.mode).toBe('light');
    expect(palette).toMatchObject(EXPECTED_LIGHT_PALETTE);
  });

  it('reactively updates mode, resolvedMode, data-theme, and palette via setMode and toggleMode', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'dark',
      target as unknown as HTMLElement,
    );

    const observed: Array<{
      mode: string;
      resolved: string;
      dataTheme: string | null;
      bg: string;
    }> = [];
    const stop = effect(() => {
      observed.push({
        mode: service.mode(),
        resolved: service.resolvedMode(),
        dataTheme: target.getAttribute('data-theme'),
        bg: service.palette().bg,
      });
    });

    try {
      expect(observed).toEqual([
        {
          mode: 'dark',
          resolved: 'dark',
          dataTheme: 'dark',
          bg: 'oklch(0.22 0 0)',
        },
      ]);

      service.setMode('light');
      expect(service.mode()).toBe('light');
      expect(service.resolvedMode()).toBe('light');
      expect(target.getAttribute('data-theme')).toBe('light');
      expect(service.palette()).toMatchObject(EXPECTED_LIGHT_PALETTE);
      expect(observed.at(-1)).toEqual({
        mode: 'light',
        resolved: 'light',
        dataTheme: 'light',
        bg: 'oklch(0.99 0 0)',
      });

      service.setMode('dark');
      expect(service.mode()).toBe('dark');
      expect(service.resolvedMode()).toBe('dark');
      expect(target.getAttribute('data-theme')).toBe('dark');
      expect(service.palette()).toMatchObject(EXPECTED_DARK_PALETTE);
      expect(observed.at(-1)).toEqual({
        mode: 'dark',
        resolved: 'dark',
        dataTheme: 'dark',
        bg: 'oklch(0.22 0 0)',
      });

      service.toggleMode();
      expect(service.mode()).toBe('light');
      expect(service.resolvedMode()).toBe('light');
      expect(target.getAttribute('data-theme')).toBe('light');
      expect(observed.at(-1)).toEqual({
        mode: 'light',
        resolved: 'light',
        dataTheme: 'light',
        bg: 'oklch(0.99 0 0)',
      });

      service.toggleMode();
      expect(service.mode()).toBe('dark');
      expect(service.resolvedMode()).toBe('dark');
      expect(target.getAttribute('data-theme')).toBe('dark');
      expect(observed.at(-1)).toEqual({
        mode: 'dark',
        resolved: 'dark',
        dataTheme: 'dark',
        bg: 'oklch(0.22 0 0)',
      });

      expect(observed).toHaveLength(5);
    } finally {
      stop();
    }
  });

  it("tracks live matchMedia changes in 'system' mode (dark -> light -> dark)", () => {
    matchMediaState.setMatchesSilently(false);
    const target = createMockTarget();
    const service = createThemeService(
      'system',
      target as unknown as HTMLElement,
    );

    const observed: string[] = [];
    const stop = effect(() => {
      observed.push(
        `${service.resolvedMode()}:${target.getAttribute('data-theme')}:${service.palette().bg}`,
      );
    });

    try {
      expect(service.mode()).toBe('system');
      expect(service.resolvedMode()).toBe('light');
      expect(target.getAttribute('data-theme')).toBe('light');
      expect(service.palette()).toMatchObject(EXPECTED_LIGHT_PALETTE);
      expect(observed).toEqual(['light:light:oklch(0.99 0 0)']);

      matchMediaState.dispatch(true);
      expect(service.mode()).toBe('system');
      expect(service.resolvedMode()).toBe('dark');
      expect(target.getAttribute('data-theme')).toBe('dark');
      expect(service.palette()).toMatchObject(EXPECTED_DARK_PALETTE);
      expect(observed.at(-1)).toBe('dark:dark:oklch(0.22 0 0)');

      matchMediaState.dispatch(false);
      expect(service.resolvedMode()).toBe('light');
      expect(target.getAttribute('data-theme')).toBe('light');
      expect(service.palette()).toMatchObject(EXPECTED_LIGHT_PALETTE);
      expect(observed.at(-1)).toBe('light:light:oklch(0.99 0 0)');

      matchMediaState.dispatch(true);
      expect(service.resolvedMode()).toBe('dark');
      expect(target.getAttribute('data-theme')).toBe('dark');
      expect(service.palette()).toMatchObject(EXPECTED_DARK_PALETTE);
      expect(observed.at(-1)).toBe('dark:dark:oklch(0.22 0 0)');

      expect(observed).toHaveLength(4);
    } finally {
      stop();
    }
  });

  it('resolves all 7 built-in hues to exact valid OKLCH colors in dark and light modes', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'dark',
      target as unknown as HTMLElement,
    );

    for (const mode of ['dark', 'light'] as const) {
      service.setMode(mode);
      const palette = service.palette();
      expect(palette.mode).toBe(mode);

      for (const [hueName, hueAngle] of Object.entries(HUE_ANGLES)) {
        const resolved = service.resolveHue(hueName);
        expect(palette.resolveHue(hueName)).toEqual(resolved);

        for (const role of HUE_ROLES) {
          const value = resolved[role];
          const parsed = parseOklch(value);
          const params = HUE_PARAMS_BY_MODE[mode][role];

          expect(parsed.lightness).toBe(params.lightness);
          expect(parsed.chroma).toBe(
            hueName === 'neutral' ? 0 : params.chroma,
          );
          expect(parsed.hue).toBe(hueAngle);
          expect(parsed.alpha).toBe(params.alpha);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2. registerHue hot registration, sheet lifecycle, stacking, clamping, security
// ---------------------------------------------------------------------------

function adoptedSheets(target: MockTarget): MockCSSStyleSheet[] {
  return target.ownerDocument.adoptedStyleSheets as MockCSSStyleSheet[];
}

describe('theme service registerHue', () => {
  it('injects a dedicated stylesheet, updates palette reactively, adapts to theme toggles, and cleans up idempotently', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'dark',
      target as unknown as HTMLElement,
    );

    const observed: string[] = [];
    const stopEffect = effect(() => {
      observed.push(service.palette().resolveHue('teal').fg);
    });

    try {
      expect(observed).toEqual(['oklch(0.76 0 0)']);

      const dispose = service.registerHue('teal', {
        hue: 175,
        sat: 0.9,
        lum: 1.05,
      });

      expect(target.ownerDocument.adoptedStyleSheets).toHaveLength(1);
      const sheet = adoptedSheets(target)[0];
      expect(sheet).toBeInstanceOf(MockCSSStyleSheet);
      expect(sheet!.cssText).toContain(
        ':root, [data-theme="dark"], [data-theme="light"] {',
      );

      const expectedDeclarations = [
        '--tt-hue-teal-fg: oklch(calc(var(--tt-hue-l-fg) * 1.05) calc(var(--tt-hue-c-fg) * 0.9) 175);',
        '--tt-hue-teal-bg: oklch(calc(var(--tt-hue-l-bg) * 1.05) calc(var(--tt-hue-c-bg) * 0.9) 175 / var(--tt-hue-a-bg));',
        '--tt-hue-teal-stroke: oklch(calc(var(--tt-hue-l-stroke) * 1.05) calc(var(--tt-hue-c-stroke) * 0.9) 175 / var(--tt-hue-a-stroke));',
        '--tt-hue-teal-fill: oklch(calc(var(--tt-hue-l-fill) * 1.05) calc(var(--tt-hue-c-fill) * 0.9) 175 / var(--tt-hue-a-fill));',
      ];
      for (const declaration of expectedDeclarations) {
        expect(sheet!.cssText).toContain(declaration);
      }

      const darkColors = {
        fg: 'oklch(0.798 0.0945 175)',
        bg: 'oklch(0.756 0.09 175 / 0.12)',
        stroke: 'oklch(0.714 0.099 175 / 0.45)',
        fill: 'oklch(0.756 0.099 175 / 0.22)',
      };
      expect(service.resolveHue('teal')).toEqual(darkColors);
      expect(service.palette().resolveHue('teal')).toEqual(darkColors);
      expect(observed).toEqual(['oklch(0.76 0 0)', 'oklch(0.798 0.0945 175)']);

      service.toggleMode();
      expect(service.resolvedMode()).toBe('light');
      const lightColors = {
        fg: 'oklch(0.462 0.1035 175)',
        bg: 'oklch(0.588 0.09 175 / 0.11)',
        stroke: 'oklch(0.546 0.099 175 / 0.42)',
        fill: 'oklch(0.588 0.099 175 / 0.18)',
      };
      expect(service.resolveHue('teal')).toEqual(lightColors);
      expect(service.palette().resolveHue('teal')).toEqual(lightColors);
      expect(observed.at(-1)).toBe('oklch(0.462 0.1035 175)');

      service.toggleMode();
      expect(service.resolvedMode()).toBe('dark');
      expect(service.resolveHue('teal')).toEqual(darkColors);
      expect(observed.at(-1)).toBe('oklch(0.798 0.0945 175)');

      dispose();
      expect(target.ownerDocument.adoptedStyleSheets).toEqual([]);
      expect(sheet!.cssText).toBe('');
      expect(service.resolveHue('teal')).toEqual({
        fg: 'oklch(0.76 0 0)',
        bg: 'oklch(0.72 0 0 / 0.12)',
        stroke: 'oklch(0.68 0 0 / 0.45)',
        fill: 'oklch(0.72 0 0 / 0.22)',
      });
      expect(observed.at(-1)).toBe('oklch(0.76 0 0)');

      const observedCountAfterDispose = observed.length;
      dispose();
      expect(observed).toHaveLength(observedCountAfterDispose);
      expect(target.ownerDocument.adoptedStyleSheets).toEqual([]);
      expect(sheet!.cssText).toBe('');
    } finally {
      stopEffect();
    }
  });

  it('supports stacked overrides on the same hue with LIFO restoration and final cleanup', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'dark',
      target as unknown as HTMLElement,
    );

    const disposeFirst = service.registerHue('teal', {
      hue: 175,
      sat: 0.9,
      lum: 1,
    });
    expect(target.ownerDocument.adoptedStyleSheets).toHaveLength(1);
    const sheet = adoptedSheets(target)[0]!;
    const firstSelector =
      'calc(var(--tt-hue-l-fg) * 1) calc(var(--tt-hue-c-fg) * 0.9) 175';
    expect(sheet.cssText).toContain(firstSelector);
    expect(service.resolveHue('teal').fg).toBe('oklch(0.76 0.0945 175)');

    const disposeSecond = service.registerHue('teal', {
      hue: 210,
      sat: 0.5,
      lum: 0.8,
    });
    expect(target.ownerDocument.adoptedStyleSheets).toHaveLength(1);
    expect(adoptedSheets(target)[0]).toBe(sheet);
    const secondSelector =
      'calc(var(--tt-hue-l-fg) * 0.8) calc(var(--tt-hue-c-fg) * 0.5) 210';
    expect(sheet.cssText).toContain(secondSelector);
    expect(sheet.cssText).not.toContain(firstSelector);
    expect(service.resolveHue('teal').fg).toBe('oklch(0.608 0.0525 210)');

    disposeSecond();
    expect(target.ownerDocument.adoptedStyleSheets).toHaveLength(1);
    expect(sheet.cssText).toContain(firstSelector);
    expect(sheet.cssText).not.toContain(secondSelector);
    expect(service.resolveHue('teal').fg).toBe('oklch(0.76 0.0945 175)');

    disposeFirst();
    expect(sheet.cssText).toBe('');
    expect(target.ownerDocument.adoptedStyleSheets).toEqual([]);
    expect(service.resolveHue('teal').fg).toBe('oklch(0.76 0 0)');

    disposeFirst();
    expect(sheet.cssText).toBe('');
    expect(target.ownerDocument.adoptedStyleSheets).toEqual([]);
  });

  it('clamps extreme lum to lightness <= 1 and wraps negative hues modulo 360', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'dark',
      target as unknown as HTMLElement,
    );

    service.registerHue('extreme', { hue: 30, sat: 10, lum: 1.8 });
    const sheet = adoptedSheets(target)[0]!;
    expect(sheet.cssText).toContain(
      'calc(var(--tt-hue-l-fg) * 1.8) calc(var(--tt-hue-c-fg) * 3) 30',
    );
    expect(sheet.cssText).not.toContain('* 10)');

    const extreme = service.resolveHue('extreme');
    expect(extreme).toEqual({
      fg: 'oklch(1 0.315 30)',
      bg: 'oklch(1 0.3 30 / 0.12)',
      stroke: 'oklch(1 0.33 30 / 0.45)',
      fill: 'oklch(1 0.33 30 / 0.22)',
    });
    for (const role of HUE_ROLES) {
      const parsed = parseOklch(extreme[role]);
      expect(parsed.lightness).toBeGreaterThanOrEqual(0);
      expect(parsed.lightness).toBeLessThanOrEqual(1);
      expect(parsed.hue).toBe(30);
    }

    service.registerHue('wrapped', { hue: -30, sat: 1, lum: 1 });
    expect(sheet.cssText).toContain(
      'calc(var(--tt-hue-l-fg) * 1) calc(var(--tt-hue-c-fg) * 1) 330',
    );
    expect(sheet.cssText).not.toContain('-30');
    expect(service.resolveHue('wrapped')).toEqual({
      fg: 'oklch(0.76 0.105 330)',
      bg: 'oklch(0.72 0.1 330 / 0.12)',
      stroke: 'oklch(0.68 0.11 330 / 0.45)',
      fill: 'oklch(0.72 0.11 330 / 0.22)',
    });
  });

  it('throws RangeError for unsafe or empty hue names before touching the stylesheet', () => {
    const target = createMockTarget();
    const service = createThemeService(
      'dark',
      target as unknown as HTMLElement,
    );
    const spec = { hue: 175, sat: 1, lum: 1 };

    expect(() => service.registerHue('', spec)).toThrow(RangeError);
    expect(() => service.registerHue('bad; color: red', spec)).toThrow(
      RangeError,
    );
    expect(() => service.registerHue('bad name', spec)).toThrow(RangeError);
    expect(target.ownerDocument.adoptedStyleSheets).toEqual([]);
    expect(service.resolveHue('bad; color: red')).toEqual(
      service.resolveHue('neutral'),
    );
  });
});

// ---------------------------------------------------------------------------
// 3. Icons: ICON_PATHS, isIconName, renderIconSvg
// ---------------------------------------------------------------------------

const REQUIRED_ICON_NAMES = [
  'sidebar',
  'history',
  'menu',
  'file-plus',
  'folder-open',
  'save',
  'copy',
  'clipboard',
  'search',
  'terminal',
  'table',
  'grid',
  'code',
  'blocks',
  'plus',
  'trash',
  'switch',
  'check',
  'x',
  'chevron-right',
  'chevron-down',
  'arrow-back',
  'arrow-forward',
  'sun',
  'moon',
  'alert',
  'info',
  'sliders',
  'sparkles',
  'columns-plus',
  'columns-minus',
  'brackets',
  'dots',
  'toggle',
  'filter',
  'sort-asc',
  'sort-desc',
  'eye',
  'maximize',
  'minimize',
  'external-link',
  'calendar',
  'clock',
  'chevron-left',
  'chevron-up',
  'chevrons-left',
  'chevrons-right',
  'grip-vertical',
  'plug',
  'diff',
  'settings',
  'help',
  'download',
  'upload',
  'replace',
  'folder-minus',
  'folder-plus',
  'explorer',
  'files',
  'bar-chart',
  'analytics',
  'puzzle',
  'extensions',
  'panel-bottom',
  'panel-left',
  'panel-right',
  'ellipsis',
  'more-horizontal',
  'alert-triangle',
  'refresh',
  'file',
  'edit',
  'layers',
  'list',
  'keyboard',
  'command',
  'outline',
  'list-tree',
  'clipboard-paste',
  'window-minimize',
  'window-maximize',
  'window-restore',
] as const;

function assertValidSvgPath(path: string): void {
  expect(path.length).toBeGreaterThan(0);
  expect(path.startsWith('M')).toBe(true);
  expect(path).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]+$/);
  expect(path).not.toContain('undefined');
  expect(path).not.toContain('NaN');
}

describe('icons', () => {
  it('defines all 82 required icon paths as valid SVG path strings', () => {
    expect(REQUIRED_ICON_NAMES).toHaveLength(82);
    expect(Object.keys(ICON_PATHS).sort()).toEqual(
      [...REQUIRED_ICON_NAMES].sort(),
    );

    for (const name of REQUIRED_ICON_NAMES) {
      expect(Object.prototype.hasOwnProperty.call(ICON_PATHS, name)).toBe(true);
      expect(isIconName(name)).toBe(true);
      const path = ICON_PATHS[name];
      expect(typeof path).toBe('string');
      assertValidSvgPath(path);
    }

    for (const dotsName of ['ellipsis', 'more-horizontal', 'dots'] as const) {
      expect(ICON_PATHS[dotsName]).not.toContain('M5 12h.01');
    }
  });

  it('computes constant physical stroke width from icon pixel size', () => {
    expect(computeIconStrokeWidth(12)).toBe(2);
    expect(computeIconStrokeWidth(16)).toBe(1.5);
    expect(computeIconStrokeWidth(18)).toBe(1.33);
    expect(computeIconStrokeWidth(10)).toBe(2.4);
    expect(computeIconStrokeWidth(20)).toBe(1.2);
    expect(computeIconStrokeWidth(6)).toBe(3);
    for (const invalid of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(computeIconStrokeWidth(invalid)).toBe(2);
    }
  });

  it('renders default 12px SVG markup with exact accessible attributes and path', () => {
    const svg = renderIconSvg('search');
    const expected = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="${ICON_PATHS.search}"/></svg>`;

    expect(svg).toBe(expected);
    expect(svg).toContain('width="12" height="12"');
    expect(svg).toContain('stroke-width="2"');
    expect(svg).toContain('stroke-linecap="square" stroke-linejoin="miter"');
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('fill="none"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain(`<path d="${ICON_PATHS.search}"/>`);
  });

  it('honors valid custom sizes, custom stroke widths, and falls back to 12 for invalid sizes', () => {
    const custom = renderIconSvg('check', 18);
    expect(custom).toContain('width="18" height="18"');
    expect(custom).toContain('stroke-width="1.33"');
    expect(custom).toContain(`<path d="${ICON_PATHS.check}"/>`);

    const customStroke = renderIconSvg('explorer', 16, 1.5);
    expect(customStroke).toContain('width="16" height="16"');
    expect(customStroke).toContain('stroke-width="1.5"');
    expect(customStroke).toContain(`<path d="${ICON_PATHS.explorer}"/>`);
    expect(customStroke).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="${ICON_PATHS.explorer}"/></svg>`,
    );

    const explicitStroke = renderIconSvg('explorer', 16, 2.5);
    expect(explicitStroke).toContain('stroke-width="2.5"');
    expect(explicitStroke).toContain(`<path d="${ICON_PATHS.explorer}"/>`);

    for (const invalid of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
      const svg = renderIconSvg('check', invalid);
      expect(svg).toContain('width="12" height="12"');
      expect(svg).toContain('stroke-width="2"');
      expect(svg).toContain(`<path d="${ICON_PATHS.check}"/>`);
    }

    for (const invalidStroke of [
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      const svg = renderIconSvg('check', 12, invalidStroke);
      expect(svg).toContain('stroke-width="2"');
      const svg16 = renderIconSvg('check', 16, invalidStroke);
      expect(svg16).toContain('stroke-width="1.5"');
    }
  });

  it('rejects prototype keys and renders unknown icons as empty SVGs without undefined', () => {
    expect(isIconName('toString')).toBe(false);
    expect(isIconName('__proto__')).toBe(false);
    expect(isIconName('constructor')).toBe(false);
    expect(isIconName('not-an-icon')).toBe(false);

    for (const invalidName of ['toString', '__proto__', 'constructor']) {
      const svg = renderIconSvg(invalidName);
      const expected = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"></svg>`;
      expect(svg).toBe(expected);
      expect(svg).not.toContain('<path');
      expect(svg).not.toContain('undefined');
    }
  });

  it('renders ellipsis, more-horizontal, and dots as three filled 2x2 rects without path dots', () => {
    const rectNames = ['ellipsis', 'more-horizontal', 'dots'] as const;
    const expectedRects = [
      { x: 4, y: 11, width: 2, height: 2 },
      { x: 11, y: 11, width: 2, height: 2 },
      { x: 18, y: 11, width: 2, height: 2 },
    ] as const;
    const expectedMarkup = expectedRects.map(
      (rect) =>
        `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" fill="currentColor" stroke="none"/>`,
    );

    for (const name of rectNames) {
      expect(ICON_RECTS[name]).toEqual(expectedRects);
      const svg = renderIconSvg(name);
      expect(svg).toContain(
        'stroke-linecap="square" stroke-linejoin="miter"',
      );
      expect(svg).not.toContain('<path');
      expect(svg).not.toContain('M5 12h.01');
      expect(svg).toContain(expectedMarkup.join(''));
      expect([...svg.matchAll(/<rect\b[^>]*\/>/g)]).toHaveLength(3);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. tokens.css static visual constitution audit
// ---------------------------------------------------------------------------

function extractBraceBlock(source: string, openBraceIndex: number): string {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex + 1, i);
      }
    }
  }
  throw new Error('Unbalanced braces in CSS source');
}

function findCssBlock(source: string, selectorPattern: RegExp): string {
  const match = selectorPattern.exec(source);
  if (match === null) {
    throw new Error(`CSS block not found for ${selectorPattern}`);
  }
  const braceIndex = source.indexOf('{', match.index + match[0].length);
  if (braceIndex === -1) {
    throw new Error(`Opening brace not found for ${selectorPattern}`);
  }
  return extractBraceBlock(source, braceIndex);
}

describe('tokens.css static visual constitution', () => {
  const css = readFileSync(
    new URL('../src/tokens/tokens.css', import.meta.url),
    'utf8',
  );

  it('imports tailwindcss and locks @theme radius to 0px and shadows to none', () => {
    expect(css).toContain('@import "tailwindcss";');

    const theme = findCssBlock(css, /@theme\b/);
    expect(theme).toContain('--radius-*: initial;');
    expect(theme).toContain('--shadow-*: initial;');
    expect(theme).toContain('--inset-shadow-*: initial;');
    expect(theme).toContain('--drop-shadow-*: initial;');

    const radiusValues = [
      ...theme.matchAll(/--radius-[\w-]+:\s*([^;]+);/g),
    ].map((match) => match[1]!.trim());
    expect(radiusValues).toHaveLength(8);
    expect(radiusValues.every((value) => value === '0px')).toBe(true);

    const shadowValues = [
      ...theme.matchAll(/--shadow-[\w-]+:\s*([^;]+);/g),
    ].map((match) => match[1]!.trim());
    expect(shadowValues).toHaveLength(8);
    expect(shadowValues.every((value) => value === 'none')).toBe(true);

    const root = findCssBlock(css, /:root(?=\s*\{)/);
    expect(root).toContain('--tt-radius: 0px;');
    expect(root).toContain('--tt-font-size: 12px;');
    expect(root).toContain('--tt-line-height: 18px;');
    expect(root).toContain(
      "--tt-font-mono: 'JetBrains Mono', ui-monospace, monospace;",
    );
    expect(root).toContain(
      '--tt-font-sans: system-ui, -apple-system, sans-serif;',
    );
  });

  it('defines the exact dark and light OKLCH lightness parameter ladders', () => {
    const dark = findCssBlock(
      css,
      /:root,\s*\[data-theme="dark"\](?=\s*\{)/,
    );
    const darkExpectations = [
      '--tt-l-base: 0.22;',
      '--tt-l-dir: 1;',
      '--tt-l-fbase: 0.78;',
      '--tt-l-fdir: 1;',
      '--tt-hue-l-fg: 0.76;',
      '--tt-hue-l-bg: 0.72;',
      '--tt-hue-l-stroke: 0.68;',
      '--tt-hue-l-fill: 0.72;',
      '--tt-backdrop-dim: oklch(0 0 0 / 0.35);',
      'color-scheme: dark;',
    ];
    for (const declaration of darkExpectations) {
      expect(dark).toContain(declaration);
    }

    const light = findCssBlock(
      css,
      /\n\n\[data-theme="light"\](?=\s*\{)/,
    );
    const lightExpectations = [
      '--tt-l-base: 0.99;',
      '--tt-l-dir: -1;',
      '--tt-l-fbase: 0.32;',
      '--tt-l-fdir: -1;',
      '--tt-hue-l-fg: 0.44;',
      '--tt-hue-l-bg: 0.56;',
      '--tt-hue-l-stroke: 0.52;',
      '--tt-hue-l-fill: 0.56;',
      '--tt-hue-c-fg: 0.115;',
      '--tt-hue-c-bg: 0.10;',
      '--tt-hue-c-stroke: 0.11;',
      '--tt-hue-c-fill: 0.11;',
      '--tt-hue-a-bg: 0.11;',
      '--tt-hue-a-stroke: 0.42;',
      '--tt-hue-a-fill: 0.18;',
      '--tt-bg: oklch(0.99 0 0);',
      '--tt-bg-sunken: oklch(0.935 0 0);',
      '--tt-bg-chrome: oklch(0.945 0 0);',
      '--tt-bg-elevated: oklch(0.96 0 0);',
      '--tt-border: oklch(0.80 0 0);',
      '--tt-border-strong: oklch(0.62 0 0);',
      '--tt-selection: oklch(0.48 0.17 250);',
      '--tt-cursor-accent: oklch(0.46 0.19 250);',
      '--tt-focus-ring: oklch(0.48 0.17 250);',
      '--tt-accent: oklch(0.48 0.17 250);',
      '--tt-backdrop-dim: oklch(0 0 0 / 0.18);',
      'color-scheme: light;',
    ];
    for (const declaration of lightExpectations) {
      expect(light).toContain(declaration);
    }

    const media = findCssBlock(
      css,
      /@media \(prefers-color-scheme: light\)/,
    );
    expect(media).toContain(':root:not([data-theme])');
    for (const declaration of lightExpectations) {
      expect(media).toContain(declaration);
    }
  });

  it('defines all 7 semantic hue families with exact OKLCH hue angles', () => {
    for (const [hueName, hueAngle] of Object.entries(HUE_ANGLES)) {
      for (const role of HUE_ROLES) {
        const declarationMatch = new RegExp(
          `--tt-hue-${hueName}-${role}:\\s*([^;]+);`,
        ).exec(css);
        expect(
          declarationMatch,
          `missing --tt-hue-${hueName}-${role}`,
        ).not.toBeNull();

        const chromaMultiplier = hueName === 'neutral' ? '0' : '1';
        const alphaSuffix =
          role === 'fg' ? '' : ` / var(--tt-hue-a-${role})`;
        const expected = `oklch(calc(var(--tt-hue-l-${role}) * 1) calc(var(--tt-hue-c-${role}) * ${chromaMultiplier}) ${hueAngle}${alphaSuffix})`;
        expect(declarationMatch![1]!.trim()).toBe(expected);
      }
    }
  });

  it('defines scrollbar fade timings and 4px webkit scrollbar dimensions', () => {
    const base = findCssBlock(css, /(?:^|\n)\.tt-scrollbar(?=\s*\{)/);
    expect(base).toContain('--tt-scrollbar-alpha: 0;');
    expect(base).toContain(
      'transition: --tt-scrollbar-alpha 1800ms ease-in, scrollbar-color 1800ms ease-in;',
    );

    const hover = findCssBlock(
      css,
      /\.tt-scrollbar:hover,\s*\.tt-scrollbar:focus-within(?=\s*\{)/,
    );
    expect(hover).toContain('--tt-scrollbar-alpha: 0.85;');
    expect(hover).toContain(
      'transition: --tt-scrollbar-alpha 150ms ease-out, scrollbar-color 150ms ease-out;',
    );

    const webkit = findCssBlock(
      css,
      /\.tt-scrollbar::-webkit-scrollbar(?=\s*\{)/,
    );
    expect(webkit).toMatch(/width:\s*4px;/);
    expect(webkit).toMatch(/height:\s*4px;/);
  });

  it('defines all 9 z-index custom properties in the canonical stacking order', () => {
    const root = findCssBlock(css, /:root(?=\s*\{)/);
    const expectedZIndexes: readonly (readonly [string, string])[] = [
      ['--tt-z-canvas-overlay', '420'],
      ['--tt-z-drop-overlay', '800'],
      ['--tt-z-portal-root', '900'],
      ['--tt-z-menu', '940'],
      ['--tt-z-submenu', '945'],
      ['--tt-z-modal', '960'],
      ['--tt-z-commander', '970'],
      ['--tt-z-toast', '980'],
      ['--tt-z-modal-popover', '985'],
    ];
    for (const [name, value] of expectedZIndexes) {
      expect(root).toContain(`${name}: ${value};`);
    }
    const zIndexDeclarations = [
      ...root.matchAll(/(--tt-z-[\w-]+)\s*:\s*([^;]+);/g),
    ].map((match) => `${match[1]!}:${match[2]!.trim()}`);
    expect(zIndexDeclarations).toEqual(
      expectedZIndexes.map(([name, value]) => `${name}:${value}`),
    );
  });

  it('defines the Parity Law chrome height tokens', () => {
    const root = findCssBlock(css, /:root(?=\s*\{)/);
    const chromeTokens = [
      '--tt-header-h: 27px;',
      '--tt-tabbar-h: 25px;',
      '--tt-breadcrumb-h: 23px;',
      '--tt-status-h: 23px;',
      '--tt-activity-w: 32px;',
    ];
    for (const declaration of chromeTokens) {
      expect(root).toContain(declaration);
    }
  });

  it('defines all shared flat pane utility classes', () => {
    const paneClasses = [
      'tt-pane-body',
      'tt-pane-section',
      'tt-pane-row',
      'tt-pane-kv',
      'tt-pane-btn',
      'tt-pane-badge',
      'tt-pane-empty',
      'tt-pane-list',
      'tt-pane-item',
    ];
    for (const className of paneClasses) {
      const block = findCssBlock(
        css,
        new RegExp(`\\.${className}(?=\\s*\\{)`),
      );
      expect(block.trim().length).toBeGreaterThan(0);
    }

    const body = findCssBlock(css, /\.tt-pane-body(?=\s*\{)/);
    expect(body).toContain('display: flex;');
    expect(body).toContain('flex-direction: column;');
    const list = findCssBlock(css, /\.tt-pane-list(?=\s*\{)/);
    expect(list).toContain('display: flex;');
    expect(list).toContain('flex-direction: column;');
    const kv = findCssBlock(css, /\.tt-pane-kv(?=\s*\{)/);
    expect(kv).toContain('display: grid;');
    const btn = findCssBlock(css, /\.tt-pane-btn(?=\s*\{)/);
    expect(btn).toContain('box-shadow: none;');
    const item = findCssBlock(css, /\.tt-pane-item(?=\s*\{)/);
    expect(item).toContain('box-shadow: none;');
  });

  it('contains zero non-none box-shadow declarations', () => {
    const boxShadowDeclarations = [
      ...css.matchAll(/box-shadow\s*:\s*([^;]+);/gi),
    ].map((match) => match[1]!.trim().replace(/\s*!important$/i, ''));
    expect(
      boxShadowDeclarations.filter(
        (value) => value.toLowerCase() !== 'none',
      ),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 5. Custom element registration & computePopoverPosition
// ---------------------------------------------------------------------------

const EXPECTED_TAGS = [
  'tt-icon',
  'tt-button',
  'tt-input',
  'tt-select',
  'tt-badge',
  'tt-chip',
  'tt-popover',
  'tt-combobox',
  'tt-toggle',
  'tt-segmented',
  'tt-number-input',
  'tt-color-picker',
  'tt-datetime-picker',
  'tt-code-editor',
] as const;

function createMockRegistry() {
  const entries = new Map<string, CustomElementConstructor>();
  const define = vi.fn((tag: string, ctor: CustomElementConstructor) => {
    if (entries.has(tag)) {
      throw new Error(`Element already defined: ${tag}`);
    }
    entries.set(tag, ctor);
  });
  const get = vi.fn((tag: string) => entries.get(tag));
  return {
    registry: { get, define } as unknown as CustomElementRegistry,
    entries,
    define,
    get,
  };
}

describe('registerAllElements', () => {
  it('registers all 14 custom element tags with their constructors', () => {
    const { registry, entries, define, get } = createMockRegistry();

    registerAllElements(registry);

    expect(define).toHaveBeenCalledTimes(14);
    expect(get).toHaveBeenCalledTimes(14);
    expect([...entries.keys()]).toEqual([...EXPECTED_TAGS]);
    expect(entries.get('tt-icon')).toBe(TtIconElement);
    expect(entries.get('tt-button')).toBe(TtButtonElement);
    expect(entries.get('tt-input')).toBe(TtInputElement);
    expect(entries.get('tt-select')).toBe(TtSelectElement);
    expect(entries.get('tt-badge')).toBe(TtBadgeElement);
    expect(entries.get('tt-chip')).toBe(TtChipElement);
    expect(entries.get('tt-popover')).toBe(TtPopoverElement);
    expect(ELEMENT_TAG_MAP.map(([tag]) => tag)).toEqual([...EXPECTED_TAGS]);
  });

  it('is strictly idempotent on repeated calls', () => {
    const { registry, entries, define, get } = createMockRegistry();

    registerAllElements(registry);
    registerAllElements(registry);

    expect(define).toHaveBeenCalledTimes(14);
    expect(get).toHaveBeenCalledTimes(28);
    expect(entries.size).toBe(14);
    expect([...entries.keys()]).toEqual([...EXPECTED_TAGS]);
  });

  it('is a safe no-op when no customElements global exists', () => {
    Reflect.deleteProperty(globalThis, 'customElements');
    expect('customElements' in globalThis).toBe(false);

    expect(() => registerAllElements()).not.toThrow();
    expect(() => registerAllElements(undefined)).not.toThrow();
  });
});

describe('computePopoverPosition', () => {
  it('places default bottom-start with the configured offset', () => {
    const anchor = { x: 100, y: 100, width: 40, height: 20 };
    const result = computePopoverPosition(
      anchor,
      { width: 100, height: 60 },
      { width: 800, height: 600 },
    );

    expect(result).toEqual({
      x: 100,
      y: 122,
      placement: 'bottom-start',
      flipped: false,
    });

    const customOffset = computePopoverPosition(
      anchor,
      { width: 100, height: 60 },
      { width: 800, height: 600 },
      'bottom-start',
      8,
    );
    expect(customOffset).toEqual({
      x: 100,
      y: 128,
      placement: 'bottom-start',
      flipped: false,
    });
  });

  it('flips bottom-start to top-start when overflowing the bottom edge', () => {
    const result = computePopoverPosition(
      { x: 100, y: 520, width: 40, height: 20 },
      { width: 100, height: 60 },
      { width: 800, height: 600 },
      'bottom-start',
    );

    expect(result).toEqual({
      x: 100,
      y: 458,
      placement: 'top-start',
      flipped: true,
    });
  });

  it('flips top-start to bottom-start when overflowing the top edge', () => {
    const result = computePopoverPosition(
      { x: 100, y: 30, width: 40, height: 20 },
      { width: 100, height: 60 },
      { width: 800, height: 600 },
      'top-start',
    );

    expect(result).toEqual({
      x: 100,
      y: 52,
      placement: 'bottom-start',
      flipped: true,
    });
  });

  it('flips bottom-start to bottom-end when overflowing the right edge', () => {
    const result = computePopoverPosition(
      { x: 430, y: 100, width: 40, height: 20 },
      { width: 100, height: 60 },
      { width: 500, height: 600 },
      'bottom-start',
    );

    expect(result).toEqual({
      x: 370,
      y: 122,
      placement: 'bottom-end',
      flipped: true,
    });
  });

  it('flips right-start to left-start when overflowing the right edge', () => {
    const rightResult = computePopoverPosition(
      { x: 430, y: 100, width: 40, height: 20 },
      { width: 100, height: 60 },
      { width: 500, height: 600 },
      'right-start',
    );

    expect(rightResult).toEqual({
      x: 328,
      y: 100,
      placement: 'left-start',
      flipped: true,
    });
  });

  it('flips left-start to right-start when overflowing the left edge', () => {
    const result = computePopoverPosition(
      { x: 20, y: 100, width: 40, height: 20 },
      { width: 100, height: 60 },
      { width: 500, height: 600 },
      'left-start',
    );

    expect(result).toEqual({
      x: 62,
      y: 100,
      placement: 'right-start',
      flipped: true,
    });
  });

  it('clamps to the maximum viewport bounds when space is tight on all edges', () => {
    const result = computePopoverPosition(
      { x: 40, y: 30, width: 40, height: 20 },
      { width: 100, height: 60 },
      { width: 120, height: 80 },
      'bottom-start',
    );

    expect(result).toEqual({
      x: 16,
      y: 16,
      placement: 'bottom-start',
      flipped: false,
    });
  });

  it('clamps to the minimum margin bounds when space is tight on all edges', () => {
    const result = computePopoverPosition(
      { x: 20, y: 40, width: 40, height: 20 },
      { width: 100, height: 60 },
      { width: 120, height: 80 },
      'top-end',
    );

    expect(result).toEqual({
      x: 4,
      y: 4,
      placement: 'top-end',
      flipped: false,
    });
  });
});
