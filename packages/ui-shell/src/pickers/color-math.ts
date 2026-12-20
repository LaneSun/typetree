// Pure, dependency-free color math for the color picker.
// All channel values in RgbaColor / HsvaColor / OklchaColor are normalized.

export interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export interface HsvaColor {
  readonly h: number;
  readonly s: number;
  readonly v: number;
  readonly a: number;
}

export interface OklchaColor {
  readonly l: number;
  readonly c: number;
  readonly h: number;
  readonly a: number;
}

export interface OklchToSrgbResult extends RgbaColor {
  readonly inGamut: boolean;
  readonly unclampedR: number;
  readonly unclampedG: number;
  readonly unclampedB: number;
}

export type ColorFormat = 'hex' | 'rgb' | 'oklch';

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
};

const clampRange = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
};

const wrapHue = (h: number): number => {
  if (!Number.isFinite(h)) return 0;
  const wrapped = h % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
};

// ---------------------------------------------------------------------------
// Transfer functions (IEC 61966-2-1)
// ---------------------------------------------------------------------------

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

// ---------------------------------------------------------------------------
// HSV <-> sRGB
// ---------------------------------------------------------------------------

export function srgbToHsv(rgba: RgbaColor): HsvaColor {
  const r = clamp01(rgba.r);
  const g = clamp01(rgba.g);
  const b = clamp01(rgba.b);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta > 0) {
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    h *= 60;
  }

  const s = max === 0 ? 0 : delta / max;
  return {
    h: wrapHue(h),
    s: clamp01(s),
    v: clamp01(max),
    a: clamp01(rgba.a),
  };
}

export function hsvToSrgb(hsva: HsvaColor): RgbaColor {
  const h = wrapHue(hsva.h);
  const s = clamp01(hsva.s);
  const v = clamp01(hsva.v);

  const c = v * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const m = v - c;

  let rp = 0;
  let gp = 0;
  let bp = 0;

  if (hp < 1) {
    rp = c;
    gp = x;
  } else if (hp < 2) {
    rp = x;
    gp = c;
  } else if (hp < 3) {
    gp = c;
    bp = x;
  } else if (hp < 4) {
    gp = x;
    bp = c;
  } else if (hp < 5) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }

  return {
    r: clamp01(rp + m),
    g: clamp01(gp + m),
    b: clamp01(bp + m),
    a: clamp01(hsva.a),
  };
}

// ---------------------------------------------------------------------------
// OKLCH <-> sRGB (Björn Ottosson's OKLab matrices)
// ---------------------------------------------------------------------------

export function srgbToOklch(rgba: RgbaColor): OklchaColor {
  const lr = srgbToLinear(clamp01(rgba.r));
  const lg = srgbToLinear(clamp01(rgba.g));
  const lb = srgbToLinear(clamp01(rgba.b));

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.hypot(A, B);
  const H = C < 1e-7 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;

  return {
    l: clamp01(L),
    c: Math.max(0, C),
    h: wrapHue(H),
    a: clamp01(rgba.a),
  };
}

export function oklchToSrgb(oklcha: OklchaColor): OklchToSrgbResult {
  const L = clamp01(oklcha.l);
  const C = Number.isFinite(oklcha.c) ? Math.max(0, oklcha.c) : 0;
  const H = Number.isFinite(oklcha.h) ? oklcha.h : 0;

  const hRad = (H * Math.PI) / 180;
  const A = C * Math.cos(hRad);
  const B = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = L - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = L - 0.0894841775 * A - 1.291485548 * B;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  const eps = 1e-5;
  const inGamut =
    lr >= -eps &&
    lr <= 1 + eps &&
    lg >= -eps &&
    lg <= 1 + eps &&
    lb >= -eps &&
    lb <= 1 + eps;

  const r = clamp01(linearToSrgb(clamp01(lr)));
  const g = clamp01(linearToSrgb(clamp01(lg)));
  const b = clamp01(linearToSrgb(clamp01(lb)));

  return {
    r,
    g,
    b,
    a: clamp01(oklcha.a),
    inGamut,
    unclampedR: lr,
    unclampedG: lg,
    unclampedB: lb,
  };
}

// ---------------------------------------------------------------------------
// CSS color parsing
// ---------------------------------------------------------------------------

interface NumericToken {
  readonly value: number;
  readonly percent: boolean;
}

const NUMERIC_BODY_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseNumericToken(raw: string): NumericToken | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const percent = trimmed.endsWith('%');
  const body = percent ? trimmed.slice(0, -1) : trimmed;
  if (!NUMERIC_BODY_RE.test(body)) return null;
  const value = Number(body);
  if (!Number.isFinite(value)) return null;
  return { value, percent };
}

function parseAlphaToken(raw: string): number | null {
  const token = parseNumericToken(raw);
  if (!token) return null;
  const value = token.percent ? token.value / 100 : token.value;
  return clamp01(value);
}

function parseAngleToken(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase();
  const match =
    /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(deg|rad|grad|turn)?$/.exec(
      trimmed,
    );
  if (!match) return null;
  const numRaw = match[1];
  if (numRaw === undefined) return null;
  const value = Number(numRaw);
  if (!Number.isFinite(value)) return null;
  const unit = match[2] ?? 'deg';
  let degrees: number;
  switch (unit) {
    case 'rad':
      degrees = (value * 180) / Math.PI;
      break;
    case 'grad':
      degrees = value * 0.9;
      break;
    case 'turn':
      degrees = value * 360;
      break;
    default:
      degrees = value;
      break;
  }
  if (!Number.isFinite(degrees)) return null;
  return wrapHue(degrees);
}

function parseHexColor(raw: string): RgbaColor | null {
  const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(raw);
  if (!match) return null;
  const hex = match[1];
  if (!hex) return null;

  if (hex.length === 3 || hex.length === 4) {
    const r = parseInt(hex.charAt(0) + hex.charAt(0), 16) / 255;
    const g = parseInt(hex.charAt(1) + hex.charAt(1), 16) / 255;
    const b = parseInt(hex.charAt(2) + hex.charAt(2), 16) / 255;
    const a =
      hex.length === 4
        ? parseInt(hex.charAt(3) + hex.charAt(3), 16) / 255
        : 1;
    return { r, g, b, a };
  }

  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

function splitFunctionArgs(
  content: string,
): { readonly colorTokens: readonly string[]; readonly alphaToken: string | null } | null {
  if (content.includes(',')) {
    if (content.includes('/')) return null;
    const parts = content.split(',').map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    if (parts.some((part) => part === '')) return null;
    const colorTokens = parts.slice(0, 3);
    const alphaToken = parts.length === 4 ? (parts[3] ?? null) : null;
    return { colorTokens, alphaToken };
  }

  const slashParts = content.split('/');
  if (slashParts.length > 2) return null;
  const mainRaw = slashParts[0] ?? '';
  const colorTokens = mainRaw.trim().split(/\s+/).filter((p) => p !== '');
  if (colorTokens.length !== 3) return null;

  let alphaToken: string | null = null;
  if (slashParts.length === 2) {
    const alphaRaw = (slashParts[1] ?? '').trim();
    if (alphaRaw === '' || /\s/.test(alphaRaw)) return null;
    alphaToken = alphaRaw;
  }
  return { colorTokens, alphaToken };
}

function parseRgbFunction(content: string): RgbaColor | null {
  const args = splitFunctionArgs(content);
  if (!args) return null;
  const { colorTokens, alphaToken } = args;

  const channels: number[] = [];
  for (const tokenRaw of colorTokens) {
    const token = parseNumericToken(tokenRaw ?? '');
    if (!token) return null;
    const scaled = token.percent ? (token.value * 255) / 100 : token.value;
    channels.push(clamp01(scaled / 255));
  }

  const r = channels[0];
  const g = channels[1];
  const b = channels[2];
  if (r === undefined || g === undefined || b === undefined) return null;

  let alpha = 1;
  if (alphaToken !== null) {
    const parsed = parseAlphaToken(alphaToken);
    if (parsed === null) return null;
    alpha = parsed;
  }

  return { r, g, b, a: alpha };
}

function hslToRgb(h: number, s: number, l: number): { readonly r: number; readonly g: number; readonly b: number } {
  const hp = wrapHue(h) / 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hp * 6) % 2) - 1));
  const m = l - c / 2;

  let rp = 0;
  let gp = 0;
  let bp = 0;
  const sector = hp * 6;

  if (sector < 1) {
    rp = c;
    gp = x;
  } else if (sector < 2) {
    rp = x;
    gp = c;
  } else if (sector < 3) {
    gp = c;
    bp = x;
  } else if (sector < 4) {
    gp = x;
    bp = c;
  } else if (sector < 5) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }

  return {
    r: clamp01(rp + m),
    g: clamp01(gp + m),
    b: clamp01(bp + m),
  };
}

function parseHslFunction(content: string): RgbaColor | null {
  const args = splitFunctionArgs(content);
  if (!args) return null;
  const { colorTokens, alphaToken } = args;

  const hRaw = colorTokens[0];
  const sRaw = colorTokens[1];
  const lRaw = colorTokens[2];
  if (hRaw === undefined || sRaw === undefined || lRaw === undefined) return null;

  const h = parseAngleToken(hRaw);
  if (h === null) return null;

  const sToken = parseNumericToken(sRaw);
  const lToken = parseNumericToken(lRaw);
  if (!sToken || !lToken) return null;

  const s = clampRange(sToken.value, 0, 100) / 100;
  const l = clampRange(lToken.value, 0, 100) / 100;

  const rgb = hslToRgb(h, s, l);

  let alpha = 1;
  if (alphaToken !== null) {
    const parsed = parseAlphaToken(alphaToken);
    if (parsed === null) return null;
    alpha = parsed;
  }

  return { r: rgb.r, g: rgb.g, b: rgb.b, a: alpha };
}

function parseOklchFunction(content: string): RgbaColor | null {
  const slashParts = content.split('/');
  if (slashParts.length > 2) return null;
  const mainRaw = slashParts[0] ?? '';
  const mainTokens = mainRaw.trim().split(/\s+/).filter((p) => p !== '');
  if (mainTokens.length !== 3) return null;

  let alphaToken: string | null = null;
  if (slashParts.length === 2) {
    const alphaRaw = (slashParts[1] ?? '').trim();
    if (alphaRaw === '' || /\s/.test(alphaRaw)) return null;
    alphaToken = alphaRaw;
  }

  const lRaw = mainTokens[0] ?? '';
  const cRaw = mainTokens[1] ?? '';
  const hRaw = mainTokens[2] ?? '';

  const lToken = parseNumericToken(lRaw);
  const cToken = parseNumericToken(cRaw);
  if (!lToken || !cToken) return null;

  const l = clamp01(lToken.percent ? lToken.value / 100 : lToken.value);
  const cRawValue = cToken.percent ? (cToken.value * 0.4) / 100 : cToken.value;
  if (!Number.isFinite(cRawValue)) return null;
  const c = Math.max(0, cRawValue);

  let h = 0;
  const hLower = hRaw.trim().toLowerCase();
  if (hLower !== 'none') {
    const parsedH = parseAngleToken(hRaw);
    if (parsedH === null) return null;
    h = parsedH;
  }

  let alpha = 1;
  if (alphaToken !== null) {
    const parsed = parseAlphaToken(alphaToken);
    if (parsed === null) return null;
    alpha = parsed;
  }

  const result = oklchToSrgb({ l, c, h, a: alpha });
  return {
    r: result.r,
    g: result.g,
    b: result.b,
    a: result.a,
  };
}

export function parseCssColor(raw: string): RgbaColor | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '') return null;

  if (normalized === 'transparent') {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  if (normalized.startsWith('#')) {
    return parseHexColor(normalized);
  }

  const fnMatch = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/.exec(normalized);
  if (!fnMatch) return null;
  const name = fnMatch[1];
  const content = fnMatch[2];
  if (name === undefined || content === undefined) return null;

  if (name === 'rgb' || name === 'rgba') {
    return parseRgbFunction(content);
  }
  if (name === 'hsl' || name === 'hsla') {
    return parseHslFunction(content);
  }
  if (name === 'oklch') {
    return parseOklchFunction(content);
  }
  return null;
}

export function detectColorFormat(raw: string): ColorFormat {
  const normalized = raw.trim().toLowerCase();
  if (normalized.startsWith('oklch(')) return 'oklch';
  if (normalized.startsWith('rgb')) return 'rgb';
  return 'hex';
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function formatDecimal(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '0';
  let text = value.toFixed(decimals);
  if (text.includes('.')) {
    text = text.replace(/0+$/, '').replace(/\.$/, '');
  }
  if (text === '-0' || text === '') return '0';
  return text;
}

function channelToByte(channel: number): number {
  return Math.max(0, Math.min(255, Math.round(clamp01(channel) * 255)));
}

function byteToHex(byte: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(byte)));
  return clamped.toString(16).padStart(2, '0');
}

export function formatColor(rgba: RgbaColor, format: ColorFormat): string {
  const r = clamp01(rgba.r);
  const g = clamp01(rgba.g);
  const b = clamp01(rgba.b);
  const a = clamp01(rgba.a);

  if (format === 'hex') {
    const alphaByte = Math.round(a * 255);
    const base = `#${byteToHex(r * 255)}${byteToHex(g * 255)}${byteToHex(b * 255)}`;
    return alphaByte < 255 ? `${base}${byteToHex(alphaByte)}` : base;
  }

  if (format === 'rgb') {
    const rr = channelToByte(r);
    const gg = channelToByte(g);
    const bb = channelToByte(b);
    if (a < 0.9995) {
      return `rgba(${rr}, ${gg}, ${bb}, ${formatDecimal(a, 4)})`;
    }
    return `rgb(${rr}, ${gg}, ${bb})`;
  }

  const oklch = srgbToOklch({ r, g, b, a });
  const lStr = formatDecimal(oklch.l, 4);
  const cStr = formatDecimal(oklch.c, 4);
  const hStr = formatDecimal(oklch.h, 4);
  if (a < 0.9995) {
    return `oklch(${lStr} ${cStr} ${hStr} / ${formatDecimal(a, 4)})`;
  }
  return `oklch(${lStr} ${cStr} ${hStr})`;
}
