import type {
  BuiltinHueName,
  ColorSpec,
  HueRef,
  ResolvedHueColors,
  ThemePaletteSnapshot,
} from '../contracts.js';
import { DEFAULT_FONT_SIZE, DEFAULT_LINE_HEIGHT } from '../layout/measure.js';

export interface ResolvedCommentPalette {
  readonly fg: string;
  readonly sigil: string;
  readonly bg: string;
  readonly bgHover: string;
  readonly bar: string;
  readonly marker: string;
}

const COMMENT_TOKENS_DARK = Object.freeze({
  fg: 'oklch(0.62 0.032 165)',
  sigil: 'oklch(0.48 0.028 165)',
  bg: 'oklch(0.205 0.006 165)',
  bgHover: 'oklch(0.24 0.012 165)',
  bar: 'oklch(0.40 0.035 165)',
  marker: 'oklch(0.66 0.09 165)',
});

const COMMENT_TOKENS_LIGHT = Object.freeze({
  fg: 'oklch(0.46 0.038 165)',
  sigil: 'oklch(0.60 0.028 165)',
  bg: 'oklch(0.962 0.006 165)',
  bgHover: 'oklch(0.935 0.012 165)',
  bar: 'oklch(0.70 0.042 165)',
  marker: 'oklch(0.52 0.10 165)',
});

export function resolveCommentPalette(
  palette: ThemePaletteSnapshot,
): ResolvedCommentPalette {
  const defaults =
    palette.mode === 'light' ? COMMENT_TOKENS_LIGHT : COMMENT_TOKENS_DARK;
  return {
    fg: palette.commentFg ?? defaults.fg,
    sigil: palette.commentSigil ?? defaults.sigil,
    bg: palette.commentBg ?? defaults.bg,
    bgHover: palette.commentBgHover ?? defaults.bgHover,
    bar: palette.commentBar ?? defaults.bar,
    marker: palette.commentMarker ?? defaults.marker,
  };
}

const freezeSpec = (spec: ColorSpec): ColorSpec => Object.freeze({ ...spec });

const builtinHueSpecs: Record<BuiltinHueName, ColorSpec> = {
  neutral: freezeSpec({ hue: 0, sat: 0, lum: 1 }),
  cyan: freezeSpec({ hue: 195, sat: 1, lum: 1 }),
  blue: freezeSpec({ hue: 240, sat: 1, lum: 1 }),
  green: freezeSpec({ hue: 148, sat: 1, lum: 1 }),
  amber: freezeSpec({ hue: 82, sat: 1, lum: 1 }),
  purple: freezeSpec({ hue: 305, sat: 1, lum: 1 }),
  red: freezeSpec({ hue: 25, sat: 1, lum: 1 }),
};

export const BUILTIN_HUE_SPECS: Readonly<Record<BuiltinHueName, ColorSpec>> = Object.freeze(builtinHueSpecs);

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

function isPrototypeKey(key: string): boolean {
  return (
    key === '__proto__' ||
    key === 'prototype' ||
    Object.prototype.hasOwnProperty.call(Object.prototype, key)
  );
}

function isValidColorSpec(value: unknown): value is ColorSpec {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ColorSpec>;
  if (typeof candidate.hue !== 'number' || !Number.isFinite(candidate.hue)) return false;
  if (candidate.sat !== undefined && (typeof candidate.sat !== 'number' || !Number.isFinite(candidate.sat))) {
    return false;
  }
  if (candidate.lum !== undefined && (typeof candidate.lum !== 'number' || !Number.isFinite(candidate.lum))) {
    return false;
  }
  return true;
}

interface NormalizedHueSpec {
  readonly hue: number;
  readonly sat: number;
  readonly lum: number;
}

function normalizeHueSpec(spec: ColorSpec): NormalizedHueSpec {
  const rawHue = Number.isFinite(spec.hue) ? spec.hue : 0;
  const rawSat = spec.sat === undefined ? 1 : Number.isFinite(spec.sat) ? spec.sat : 0;
  const rawLum = spec.lum === undefined ? 1 : Number.isFinite(spec.lum) ? spec.lum : 1;
  const sat = clamp(rawSat, 0, 2);
  const lum = clamp(rawLum, 0.2, 2);
  const wrappedHue = rawHue === 0 ? 0 : ((rawHue % 360) + 360) % 360;
  return {
    hue: sat === 0 ? 0 : wrappedHue,
    sat,
    lum,
  };
}

function computeHueColors(mode: 'dark' | 'light', spec: ColorSpec): ResolvedHueColors {
  const { hue, sat, lum } = normalizeHueSpec(spec);
  const isNeutral = sat === 0;

  if (mode === 'dark') {
    const fgLightness = clamp((isNeutral ? 0.78 : 0.77) + (lum - 1) * 0.18, 0.45, 0.96);
    const fgChroma = isNeutral ? 0 : 0.115 * sat;

    const bgLightness = clamp(0.62 + (lum - 1) * 0.14, 0.30, 0.85);
    const bgChroma = isNeutral ? 0 : 0.095 * sat;
    const bgAlpha = isNeutral ? 0.11 : 0.13;

    const strokeLightness = clamp((isNeutral ? 0.60 : 0.68) + (lum - 1) * 0.14, 0.35, 0.90);
    const strokeChroma = isNeutral ? 0 : 0.135 * sat;
    const strokeAlpha = isNeutral ? 0.55 : 0.62;

    const fillLightness = clamp(0.64 + (lum - 1) * 0.14, 0.30, 0.88);
    const fillChroma = isNeutral ? 0 : 0.125 * sat;
    const fillAlpha = isNeutral ? 0.18 : 0.24;

    return Object.freeze({
      fg: formatOklch(fgLightness, fgChroma, hue),
      bg: formatOklch(bgLightness, bgChroma, hue, bgAlpha),
      stroke: formatOklch(strokeLightness, strokeChroma, hue, strokeAlpha),
      fill: formatOklch(fillLightness, fillChroma, hue, fillAlpha),
    });
  }

  const fgLightness = clamp((isNeutral ? 0.32 : 0.40) + (lum - 1) * 0.16, 0.18, 0.62);
  const fgChroma = isNeutral ? 0 : 0.135 * sat;

  const bgLightness = clamp(0.58 + (lum - 1) * 0.14, 0.32, 0.82);
  const bgChroma = isNeutral ? 0 : 0.105 * sat;
  const bgAlpha = isNeutral ? 0.08 : 0.11;

  const strokeLightness = clamp(0.52 + (lum - 1) * 0.14, 0.28, 0.78);
  const strokeChroma = isNeutral ? 0 : 0.14 * sat;
  const strokeAlpha = 0.58;

  const fillLightness = clamp(0.58 + (lum - 1) * 0.14, 0.30, 0.82);
  const fillChroma = isNeutral ? 0 : 0.13 * sat;
  const fillAlpha = isNeutral ? 0.15 : 0.22;

  return Object.freeze({
    fg: formatOklch(fgLightness, fgChroma, hue),
    bg: formatOklch(bgLightness, bgChroma, hue, bgAlpha),
    stroke: formatOklch(strokeLightness, strokeChroma, hue, strokeAlpha),
    fill: formatOklch(fillLightness, fillChroma, hue, fillAlpha),
  });
}

export function createThemePalette(
  mode: 'dark' | 'light',
  customHues?: ReadonlyMap<string, ColorSpec>,
): ThemePaletteSnapshot {
  const hueSpecs = new Map<string, ColorSpec>();
  for (const [name, spec] of Object.entries(BUILTIN_HUE_SPECS)) {
    hueSpecs.set(name, spec);
  }
  if (customHues !== undefined) {
    for (const [name, spec] of customHues) {
      if (typeof name !== 'string' || isPrototypeKey(name)) continue;
      if (!isValidColorSpec(spec)) continue;
      hueSpecs.set(name, freezeSpec(spec));
    }
  }

  const resolvedCache = new Map<string, ResolvedHueColors>();
  const neutralResolved = computeHueColors(mode, BUILTIN_HUE_SPECS.neutral);

  const resolveHue = (hue: HueRef): ResolvedHueColors => {
    const key = typeof hue === 'string' ? hue : String(hue);
    const cached = resolvedCache.get(key);
    if (cached !== undefined) return cached;

    const spec = isPrototypeKey(key) ? undefined : hueSpecs.get(key);
    const resolved = spec === undefined ? neutralResolved : computeHueColors(mode, spec);
    resolvedCache.set(key, resolved);
    return resolved;
  };

  const dark = mode === 'dark';
  const palette: ThemePaletteSnapshot = {
    mode,
    bg: dark ? 'oklch(0.22 0 0)' : 'oklch(0.985 0 0)',
    bgSunken: dark ? 'oklch(0.19 0 0)' : 'oklch(0.945 0 0)',
    bgElevated: dark ? 'oklch(0.25 0 0)' : 'oklch(0.995 0 0)',
    border: dark ? 'oklch(0.30 0 0)' : 'oklch(0.78 0 0)',
    borderStrong: dark ? 'oklch(0.38 0 0)' : 'oklch(0.58 0 0)',
    fg: dark ? 'oklch(0.78 0 0)' : 'oklch(0.22 0 0)',
    fgBright: dark ? 'oklch(0.92 0 0)' : 'oklch(0.10 0 0)',
    fgMuted: dark ? 'oklch(0.56 0 0)' : 'oklch(0.45 0 0)',
    selection: dark ? 'oklch(0.68 0.16 240)' : 'oklch(0.48 0.17 250)',
    selectionFill: dark ? 'oklch(0.62 0.16 240 / 0.22)' : 'oklch(0.48 0.17 250 / 0.18)',
    cursorAccent: dark ? 'oklch(0.74 0.20 240)' : 'oklch(0.46 0.19 250)',
    searchHighlight: dark ? 'oklch(0.78 0.15 85 / 0.28)' : 'oklch(0.82 0.16 85 / 0.35)',
    searchActive: dark ? 'oklch(0.80 0.19 75 / 0.55)' : 'oklch(0.74 0.20 75 / 0.55)',
    radius: 0,
    fontMono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontSans: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    fontSizePx: DEFAULT_FONT_SIZE,
    lineHeightPx: DEFAULT_LINE_HEIGHT,
    commentFg: dark ? COMMENT_TOKENS_DARK.fg : COMMENT_TOKENS_LIGHT.fg,
    commentSigil: dark
      ? COMMENT_TOKENS_DARK.sigil
      : COMMENT_TOKENS_LIGHT.sigil,
    commentBg: dark ? COMMENT_TOKENS_DARK.bg : COMMENT_TOKENS_LIGHT.bg,
    commentBgHover: dark
      ? COMMENT_TOKENS_DARK.bgHover
      : COMMENT_TOKENS_LIGHT.bgHover,
    commentBar: dark ? COMMENT_TOKENS_DARK.bar : COMMENT_TOKENS_LIGHT.bar,
    commentMarker: dark
      ? COMMENT_TOKENS_DARK.marker
      : COMMENT_TOKENS_LIGHT.marker,
    resolveHue,
  };

  return Object.freeze(palette);
}

export const DARK_THEME_PALETTE: ThemePaletteSnapshot = createThemePalette('dark');
export const LIGHT_THEME_PALETTE: ThemePaletteSnapshot = createThemePalette('light');
