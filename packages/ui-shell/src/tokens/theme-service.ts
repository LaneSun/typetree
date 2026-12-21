import { computed, effect, signal } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type {
  BuiltinHueName,
  ColorSpec,
  HueRef,
  ResolvedHueColors,
  ThemePaletteSnapshot,
} from '@typetree/layout-renderer';
import type { ThemeMode, ThemeService } from '../contracts.js';

export const BUILTIN_HUE_SPECS: Readonly<Record<BuiltinHueName, ColorSpec>> = Object.freeze({
  neutral: Object.freeze({ hue: 0, sat: 0, lum: 1 }),
  cyan: Object.freeze({ hue: 195, sat: 1, lum: 1 }),
  blue: Object.freeze({ hue: 240, sat: 1, lum: 1 }),
  green: Object.freeze({ hue: 148, sat: 1, lum: 1 }),
  amber: Object.freeze({ hue: 82, sat: 1, lum: 1 }),
  purple: Object.freeze({ hue: 305, sat: 1, lum: 1 }),
  red: Object.freeze({ hue: 25, sat: 1, lum: 1 }),
});

interface NormalizedHueSpec {
  readonly hue: number;
  readonly sat: number;
  readonly lum: number;
}

interface HueThemeParams {
  readonly lFg: number;
  readonly lBg: number;
  readonly lStroke: number;
  readonly lFill: number;
  readonly cFg: number;
  readonly cBg: number;
  readonly cStroke: number;
  readonly cFill: number;
  readonly aBg: number;
  readonly aStroke: number;
  readonly aFill: number;
}

const HUE_THEME_PARAMS: Readonly<Record<'dark' | 'light', HueThemeParams>> = Object.freeze({
  dark: Object.freeze({
    lFg: 0.76,
    lBg: 0.72,
    lStroke: 0.68,
    lFill: 0.72,
    cFg: 0.105,
    cBg: 0.1,
    cStroke: 0.11,
    cFill: 0.11,
    aBg: 0.12,
    aStroke: 0.45,
    aFill: 0.22,
  }),
  light: Object.freeze({
    lFg: 0.44,
    lBg: 0.56,
    lStroke: 0.52,
    lFill: 0.56,
    cFg: 0.115,
    cBg: 0.1,
    cStroke: 0.11,
    cFill: 0.11,
    aBg: 0.11,
    aStroke: 0.42,
    aFill: 0.18,
  }),
});

const BUILTIN_HUE_LOOKUP = new Map<string, ColorSpec>(Object.entries(BUILTIN_HUE_SPECS));

const HUE_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatNumber(value: number): string {
  return String(Number(value.toFixed(4)));
}

function formatOklch(lightness: number, chroma: number, hue: number, alpha?: number): string {
  const base = `oklch(${formatNumber(lightness)} ${formatNumber(chroma)} ${formatNumber(hue)}`;
  return alpha === undefined ? `${base})` : `${base} / ${formatNumber(alpha)})`;
}

function normalizeHueSpec(spec: ColorSpec): NormalizedHueSpec {
  const rawHue = Number.isFinite(spec.hue) ? spec.hue : 0;
  const wrappedHue = rawHue === 0 ? 0 : ((rawHue % 360) + 360) % 360;

  const rawSat = spec.sat === undefined ? 1 : spec.sat;
  const sat = clamp(Number.isFinite(rawSat) ? rawSat : 1, 0, 3);

  const rawLum = spec.lum === undefined ? 1 : spec.lum;
  const lum = clamp(Number.isFinite(rawLum) ? rawLum : 1, 0.2, 1.8);

  return { hue: wrappedHue, sat, lum };
}

function computeHueColors(mode: 'dark' | 'light', spec: ColorSpec): ResolvedHueColors {
  const normalized = normalizeHueSpec(spec);
  const params = HUE_THEME_PARAMS[mode];
  const { hue, sat, lum } = normalized;

  return Object.freeze({
    fg: formatOklch(clamp(params.lFg * lum, 0, 1), clamp(params.cFg * sat, 0, 0.4), hue),
    bg: formatOklch(clamp(params.lBg * lum, 0, 1), clamp(params.cBg * sat, 0, 0.4), hue, params.aBg),
    stroke: formatOklch(
      clamp(params.lStroke * lum, 0, 1),
      clamp(params.cStroke * sat, 0, 0.4),
      hue,
      params.aStroke,
    ),
    fill: formatOklch(
      clamp(params.lFill * lum, 0, 1),
      clamp(params.cFill * sat, 0, 0.4),
      hue,
      params.aFill,
    ),
  });
}

function buildHueCss(name: string, spec: ColorSpec): string {
  const { hue, sat, lum } = normalizeHueSpec(spec);
  const l = formatNumber(lum);
  const s = formatNumber(sat);
  const h = formatNumber(hue);

  const fg = `oklch(calc(var(--tt-hue-l-fg) * ${l}) calc(var(--tt-hue-c-fg) * ${s}) ${h})`;
  const bg = `oklch(calc(var(--tt-hue-l-bg) * ${l}) calc(var(--tt-hue-c-bg) * ${s}) ${h} / var(--tt-hue-a-bg))`;
  const stroke = `oklch(calc(var(--tt-hue-l-stroke) * ${l}) calc(var(--tt-hue-c-stroke) * ${s}) ${h} / var(--tt-hue-a-stroke))`;
  const fill = `oklch(calc(var(--tt-hue-l-fill) * ${l}) calc(var(--tt-hue-c-fill) * ${s}) ${h} / var(--tt-hue-a-fill))`;

  return `  --tt-hue-${name}-fg: ${fg}; --tt-hue-${name}-bg: ${bg}; --tt-hue-${name}-stroke: ${stroke}; --tt-hue-${name}-fill: ${fill};`;
}

function createPaletteSnapshot(
  mode: 'dark' | 'light',
  customHues: ReadonlyMap<string, ColorSpec>,
): ThemePaletteSnapshot {
  const cache = new Map<string, ResolvedHueColors>();

  const resolveHue = (hue: HueRef): ResolvedHueColors => {
    const key = String(hue);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const spec =
      customHues.get(key) ?? BUILTIN_HUE_LOOKUP.get(key) ?? BUILTIN_HUE_SPECS.neutral;
    const resolved = computeHueColors(mode, spec);
    cache.set(key, resolved);
    return resolved;
  };

  const dark = mode === 'dark';
  const palette: ThemePaletteSnapshot = {
    mode,
    bg: dark ? 'oklch(0.22 0 0)' : 'oklch(0.99 0 0)',
    bgSunken: dark ? 'oklch(0.19 0 0)' : 'oklch(0.935 0 0)',
    bgElevated: dark ? 'oklch(0.25 0 0)' : 'oklch(0.96 0 0)',
    border: dark ? 'oklch(0.28 0 0)' : 'oklch(0.80 0 0)',
    borderStrong: dark ? 'oklch(0.37 0 0)' : 'oklch(0.62 0 0)',
    fg: dark ? 'oklch(0.78 0 0)' : 'oklch(0.22 0 0)',
    fgBright: dark ? 'oklch(0.95 0 0)' : 'oklch(0.10 0 0)',
    fgMuted: dark ? 'oklch(0.54 0 0)' : 'oklch(0.45 0 0)',
    selection: dark ? 'oklch(0.58 0.14 240)' : 'oklch(0.48 0.17 250)',
    selectionFill: dark ? 'oklch(0.58 0.14 240 / 0.22)' : 'oklch(0.48 0.17 250 / 0.18)',
    cursorAccent: dark ? 'oklch(0.66 0.18 240)' : 'oklch(0.46 0.19 250)',
    searchHighlight: dark ? 'oklch(0.68 0.14 82 / 0.28)' : 'oklch(0.53 0.14 82 / 0.28)',
    searchActive: dark ? 'oklch(0.72 0.17 82 / 0.52)' : 'oklch(0.49 0.17 82 / 0.52)',
    radius: 0,
    fontMono: "'JetBrains Mono', ui-monospace, monospace",
    fontSans: 'system-ui, -apple-system, sans-serif',
    fontSizePx: 12,
    lineHeightPx: 18,
    commentFg: dark ? 'oklch(0.62 0.032 165)' : 'oklch(0.46 0.038 165)',
    commentSigil: dark ? 'oklch(0.48 0.028 165)' : 'oklch(0.60 0.028 165)',
    commentBg: dark ? 'oklch(0.205 0.006 165)' : 'oklch(0.962 0.006 165)',
    commentBgHover: dark ? 'oklch(0.24 0.012 165)' : 'oklch(0.935 0.012 165)',
    commentBar: dark ? 'oklch(0.40 0.035 165)' : 'oklch(0.70 0.042 165)',
    commentMarker: dark ? 'oklch(0.66 0.09 165)' : 'oklch(0.52 0.10 165)',
    resolveHue,
  };

  return Object.freeze(palette);
}

export function createThemeService(
  initialMode: ThemeMode = 'system',
  targetEl?: HTMLElement,
): ThemeService {
  const mode = signal<ThemeMode>(initialMode);

  const matchMediaFn =
    typeof targetEl?.ownerDocument?.defaultView?.matchMedia === 'function'
      ? targetEl.ownerDocument.defaultView.matchMedia.bind(targetEl.ownerDocument.defaultView)
      : typeof globalThis.matchMedia === 'function'
        ? globalThis.matchMedia.bind(globalThis)
        : undefined;
  const mediaQuery = matchMediaFn?.('(prefers-color-scheme: dark)');
  const systemPrefersDark = signal<boolean>(mediaQuery?.matches ?? true);
  if (mediaQuery !== undefined && typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', (event) => {
      systemPrefersDark.set(Boolean(event.matches));
    });
  }

  const resolvedMode = computed<'dark' | 'light'>(() => {
    const current = mode();
    if (current === 'system') {
      return systemPrefersDark() ? 'dark' : 'light';
    }
    return current;
  });

  const target =
    targetEl ?? (typeof document !== 'undefined' ? document.documentElement : undefined);

  effect(() => {
    const resolved = resolvedMode();
    if (target !== undefined) {
      target.setAttribute('data-theme', resolved);
    }
  });

  const doc =
    targetEl?.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined);

  const registry = new Map<string, Array<{ readonly id: symbol; readonly spec: ColorSpec }>>();
  const hueRevision = signal(0);

  let sheet: CSSStyleSheet | undefined;

  const getSheet = (): CSSStyleSheet | undefined => {
    if (doc === undefined || typeof CSSStyleSheet === 'undefined') return undefined;
    if (sheet === undefined) sheet = new CSSStyleSheet();
    return sheet;
  };

  const rebuildSheet = (): void => {
    const activeSheet = getSheet();
    if (activeSheet === undefined || doc === undefined) return;

    if (registry.size === 0) {
      activeSheet.replaceSync('');
      const current = doc.adoptedStyleSheets;
      doc.adoptedStyleSheets = Array.isArray(current)
        ? current.filter((entry) => entry !== activeSheet)
        : [];
      return;
    }

    const blocks: string[] = [];
    for (const [name, stack] of registry) {
      const top = stack[stack.length - 1];
      if (top !== undefined) {
        blocks.push(buildHueCss(name, top.spec));
      }
    }
    activeSheet.replaceSync(
      `:root, [data-theme="dark"], [data-theme="light"] {\n${blocks.join('\n')}\n}`,
    );

    const current = doc.adoptedStyleSheets;
    const list = Array.isArray(current) ? current.slice() : [];
    if (!list.includes(activeSheet)) {
      list.push(activeSheet);
      doc.adoptedStyleSheets = list;
    }
  };

  const palette = computed<ThemePaletteSnapshot>(() => {
    const resolved = resolvedMode();
    hueRevision();

    const customHues = new Map<string, ColorSpec>();
    for (const [name, stack] of registry) {
      const top = stack[stack.length - 1];
      if (top !== undefined) customHues.set(name, top.spec);
    }

    return createPaletteSnapshot(resolved, customHues);
  });

  const setMode = (nextMode: ThemeMode): void => {
    mode.set(nextMode);
  };

  const toggleMode = (): void => {
    setMode(resolvedMode() === 'dark' ? 'light' : 'dark');
  };

  const registerHue = (name: string, spec: ColorSpec): Disposer => {
    if (!HUE_NAME_PATTERN.test(name)) {
      throw new RangeError(`Invalid hue name: ${name}`);
    }

    const normalized = normalizeHueSpec(spec);
    const storedSpec: ColorSpec = Object.freeze({
      hue: normalized.hue,
      sat: normalized.sat,
      lum: normalized.lum,
    });
    const id = Symbol(name);

    const existing = registry.get(name);
    if (existing === undefined) {
      registry.set(name, [{ id, spec: storedSpec }]);
    } else {
      existing.push({ id, spec: storedSpec });
    }

    rebuildSheet();
    hueRevision.set(hueRevision.peek() + 1);

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;

      const stack = registry.get(name);
      if (stack !== undefined) {
        const index = stack.findIndex((entry) => entry.id === id);
        if (index >= 0) stack.splice(index, 1);
        if (stack.length === 0) registry.delete(name);
      }

      rebuildSheet();
      hueRevision.set(hueRevision.peek() + 1);
    };
  };

  return {
    mode,
    resolvedMode,
    palette,
    setMode,
    toggleMode,
    registerHue,
    resolveHue: (name) => palette().resolveHue(name),
  };
}
