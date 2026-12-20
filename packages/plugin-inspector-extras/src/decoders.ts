import {
  NodeKind,
  NONE_ID,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';

export type JwtStatus = 'VALID' | 'EXPIRED' | 'NO_EXP';

export interface JwtInsight {
  readonly header: Record<string, unknown>;
  readonly payload: Record<string, unknown>;
  readonly signature: string;
  readonly algorithm?: string;
  readonly status: JwtStatus;
  readonly expiresAtIso?: string;
  readonly expiryDelta?: string;
}

export interface Base64Insight {
  readonly decoded: string;
  readonly preview: string;
  readonly byteLength: number;
  readonly isUrlSafe: boolean;
}

export type TimestampSourceFormat = 'unix-s' | 'unix-ms' | 'iso-8601';

export interface TimestampInsight {
  readonly sourceFormat: TimestampSourceFormat;
  readonly epochMs: number;
  readonly unixSeconds: number;
  readonly unixMillis: number;
  readonly utcIso: string;
  readonly localString: string;
  readonly relative: string;
}

export type WcagRating = 'AAA' | 'AA' | 'FAIL';

export interface ColorInsight {
  readonly input: string;
  readonly format: 'hex' | 'rgb' | 'oklch';
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly hex: string;
  readonly cssColor: string;
  readonly luminance: number;
  readonly contrastDark: number;
  readonly contrastLight: number;
  readonly ratingDark: WcagRating;
  readonly ratingLight: WcagRating;
}

export interface UrlInsight {
  readonly href: string;
  readonly protocol: string;
  readonly host: string;
  readonly pathname: string;
  readonly hash: string;
  readonly queryParams: readonly (readonly [string, string])[];
}

export interface ValueInsights {
  readonly nodeId: NodeId;
  readonly kind: NodeKind;
  readonly subKind: number;
  readonly rawText: string;
  readonly logicalValue: string | number | null;
  readonly jwt: JwtInsight | null;
  readonly base64: Base64Insight | null;
  readonly timestamp: TimestampInsight | null;
  readonly color: ColorInsight | null;
  readonly url: UrlInsight | null;
  readonly hasAny: boolean;
}

const PURE_NUMBER_RE = /^[+-]?\d+(\.\d+)?$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STANDARD_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const URL_SAFE_BASE64_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const BASE64_URL_SEGMENT_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const ISO_8601_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const HEX_COLOR_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR_RE = /^rgba?\(\s*([^()]+?)\s*\)$/i;
const OKLCH_COLOR_RE = /^oklch\(\s*([^()]+?)\s*\)$/i;
const NUMBER_WITH_UNIT_RE =
  /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|turn)?$/i;

const TIMESTAMP_SECONDS_MIN = 1_000_000_000;
const TIMESTAMP_SECONDS_MAX = 4_102_444_800;
const TIMESTAMP_MILLIS_MIN = 1_000_000_000_000;
const TIMESTAMP_MILLIS_MAX = 4_102_444_800_000;

const DARK_SURFACE: readonly [number, number, number] = [20, 21, 25];
const LIGHT_SURFACE: readonly [number, number, number] = [245, 245, 245];

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function pad4(value: number): string {
  return String(value).padStart(4, '0');
}

export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let piece = '';
    for (let j = 0; j < chunk.length; j += 1) {
      piece += String.fromCharCode(chunk[j]!);
    }
    binary += piece;
  }
  return btoa(binary);
}

function isPrintableUtf8(text: string): boolean {
  if (text.includes('\0') || text.includes('\uFFFD')) return false;
  const chars = Array.from(text);
  if (chars.length === 0) return false;
  let printable = 0;
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d) {
      printable += 1;
    } else if (cp >= 0x20 && cp !== 0x7f) {
      printable += 1;
    }
  }
  return printable / chars.length >= 0.9;
}

export function decodeBase64Utf8(text: string): Base64Insight | null {
  if (text.length === 0 || /\s/.test(text)) return null;
  if (text.length < 8) return null;
  if (PURE_NUMBER_RE.test(text)) return null;
  if (UUID_RE.test(text)) return null;

  const standardValid =
    text.length % 4 === 0 && STANDARD_BASE64_RE.test(text);
  const urlSafeValid =
    text.length % 4 !== 1 && URL_SAFE_BASE64_RE.test(text);
  if (!standardValid && !urlSafeValid) return null;

  const isUrlSafe = !standardValid;
  let normalized = text;
  if (isUrlSafe) {
    normalized = normalized.replace(/-/g, '+').replace(/_/g, '/');
    const pad = (4 - (normalized.length % 4)) % 4;
    if (pad > 0) normalized += '='.repeat(pad);
  }

  let binary: string;
  try {
    binary = atob(normalized);
  } catch {
    return null;
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }

  if (!isPrintableUtf8(decoded)) return null;

  return {
    decoded,
    preview: decoded.length > 200 ? `${decoded.slice(0, 200)}…` : decoded,
    byteLength: bytes.byteLength,
    isUrlSafe,
  };
}

function decodeBase64UrlSegment(segment: string): Uint8Array | null {
  if (segment.length === 0) return null;
  if (!BASE64_URL_SEGMENT_RE.test(segment)) return null;
  const unpadded = segment.replace(/=+$/, '');
  if (unpadded.length === 0 || unpadded.length % 4 === 1) return null;
  const base64 = unpadded.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJsonObjectSegment(
  segment: string,
): Record<string, unknown> | null {
  const bytes = decodeBase64UrlSegment(segment);
  if (bytes === null) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function formatRelativeDelta(deltaMs: number): string {
  const abs = Math.abs(deltaMs);
  if (abs < 1000) return 'just now';
  const future = deltaMs > 0;
  const totalSeconds = Math.floor(abs / 1000);
  let unit: 's' | 'm' | 'h' | 'd' | 'y';
  let value: number;
  if (totalSeconds < 60) {
    unit = 's';
    value = totalSeconds;
  } else {
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes < 60) {
      unit = 'm';
      value = totalMinutes;
    } else {
      const totalHours = Math.floor(totalMinutes / 60);
      if (totalHours < 24) {
        unit = 'h';
        value = totalHours;
      } else {
        const totalDays = Math.floor(totalHours / 24);
        if (totalDays < 365) {
          unit = 'd';
          value = totalDays;
        } else {
          unit = 'y';
          value = Math.floor(totalDays / 365);
        }
      }
    }
  }
  const label = `${value}${unit}`;
  return future ? `in ${label}` : `${label} ago`;
}

export function decodeJwt(text: string, nowMs?: number): JwtInsight | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  const segments = trimmed.split('.');
  if (segments.length !== 3) return null;
  const headerSeg = segments[0]!;
  const payloadSeg = segments[1]!;
  const sigSeg = segments[2]!;
  if (
    headerSeg.length === 0 ||
    payloadSeg.length === 0 ||
    sigSeg.length === 0
  ) {
    return null;
  }
  if (!BASE64_URL_SEGMENT_RE.test(sigSeg)) return null;

  const header = decodeJsonObjectSegment(headerSeg);
  if (header === null) return null;
  const payload = decodeJsonObjectSegment(payloadSeg);
  if (payload === null) return null;

  const algorithm =
    typeof header.alg === 'string' ? header.alg : undefined;

  let status: JwtStatus = 'NO_EXP';
  let expiresAtIso: string | undefined;
  let expiryDelta: string | undefined;

  const rawExp = payload.exp;
  if (typeof rawExp === 'number' && Number.isFinite(rawExp)) {
    const expMs = rawExp * 1000;
    const expiryDate = new Date(expMs);
    if (Number.isFinite(expMs) && Number.isFinite(expiryDate.getTime())) {
      const now = nowMs ?? Date.now();
      status = expMs > now ? 'VALID' : 'EXPIRED';
      expiresAtIso = expiryDate.toISOString();
      expiryDelta = formatRelativeDelta(expMs - now);
    }
  }

  const insight: {
    header: Record<string, unknown>;
    payload: Record<string, unknown>;
    signature: string;
    status: JwtStatus;
    algorithm?: string;
    expiresAtIso?: string;
    expiryDelta?: string;
  } = {
    header,
    payload,
    signature: sigSeg,
    status,
  };
  if (algorithm !== undefined) insight.algorithm = algorithm;
  if (expiresAtIso !== undefined) insight.expiresAtIso = expiresAtIso;
  if (expiryDelta !== undefined) insight.expiryDelta = expiryDelta;
  return insight;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function parseIso8601Timestamp(input: string): number | null {
  const match = ISO_8601_RE.exec(input);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;

  const hasTime = match[4] !== undefined;
  const hour = hasTime ? Number(match[4]) : 0;
  const minute = hasTime ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const tz = match[8];
  if (tz !== undefined && tz !== 'Z') {
    const digits = tz.slice(1).replace(':', '');
    const offsetHours = Number(digits.slice(0, 2));
    const offsetMinutes = Number(digits.slice(2, 4));
    if (offsetHours > 23 || offsetMinutes > 59) return null;
  }

  let normalized = input;
  if (hasTime && normalized.charAt(10) === ' ') {
    normalized = `${normalized.slice(0, 10)}T${normalized.slice(11)}`;
  }
  if (
    tz !== undefined &&
    tz !== 'Z' &&
    normalized.length >= 5 &&
    normalized.charAt(normalized.length - 3) !== ':'
  ) {
    const colonPos = normalized.length - 2;
    normalized = `${normalized.slice(0, colonPos)}:${normalized.slice(colonPos)}`;
  }

  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatLocalTimestamp(date: Date): string {
  return `${pad4(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate(),
  )} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(
    date.getSeconds(),
  )}`;
}

export function decodeTimestamp(
  value: string | number,
  nowMs?: number,
): TimestampInsight | null {
  const now = nowMs ?? Date.now();
  let sourceFormat: TimestampSourceFormat;
  let epochMs: number;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
    if (value >= TIMESTAMP_SECONDS_MIN && value <= TIMESTAMP_SECONDS_MAX) {
      sourceFormat = 'unix-s';
      epochMs = value * 1000;
    } else if (
      value >= TIMESTAMP_MILLIS_MIN &&
      value <= TIMESTAMP_MILLIS_MAX
    ) {
      sourceFormat = 'unix-ms';
      epochMs = value;
    } else {
      return null;
    }
  } else {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    if (/^\d{10}$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (seconds < TIMESTAMP_SECONDS_MIN || seconds > TIMESTAMP_SECONDS_MAX) {
        return null;
      }
      sourceFormat = 'unix-s';
      epochMs = seconds * 1000;
    } else if (/^\d{13}$/.test(trimmed)) {
      const millis = Number(trimmed);
      if (millis < TIMESTAMP_MILLIS_MIN || millis > TIMESTAMP_MILLIS_MAX) {
        return null;
      }
      sourceFormat = 'unix-ms';
      epochMs = millis;
    } else {
      const parsed = parseIso8601Timestamp(trimmed);
      if (parsed === null) return null;
      sourceFormat = 'iso-8601';
      epochMs = parsed;
    }
  }

  const date = new Date(epochMs);
  const time = date.getTime();
  if (!Number.isFinite(epochMs) || !Number.isFinite(time)) return null;

  const unixMillis = Math.trunc(epochMs);
  return {
    sourceFormat,
    epochMs: unixMillis,
    unixSeconds: Math.floor(unixMillis / 1000),
    unixMillis,
    utcIso: date.toISOString(),
    localString: formatLocalTimestamp(date),
    relative: formatRelativeDelta(unixMillis - now),
  };
}

function parseAlphaToken(token: string): number | null {
  const trimmed = token.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.endsWith('%')) {
    const raw = trimmed.slice(0, -1);
    if (raw.length === 0) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    return clamp(value / 100, 0, 1);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return clamp(value, 0, 1);
}

function parseRgbChannelToken(token: string): number | null {
  const trimmed = token.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.endsWith('%')) {
    const raw = trimmed.slice(0, -1);
    if (raw.length === 0) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    return clamp((value / 100) * 255, 0, 255);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return clamp(value, 0, 255);
}

function parseRgbColor(
  inner: string,
): { r: number; g: number; b: number; a: number } | null {
  let componentTokens: string[];
  let alphaToken: string | undefined;

  if (inner.includes(',')) {
    const parts = inner.split(',').map((part) => part.trim());
    if (parts.some((part) => part.length === 0)) return null;
    if (parts.length === 3) {
      componentTokens = parts;
    } else if (parts.length === 4) {
      componentTokens = parts.slice(0, 3);
      alphaToken = parts[3]!;
    } else {
      return null;
    }
  } else {
    const slashParts = inner.split('/');
    if (slashParts.length > 2) return null;
    if (slashParts.length === 2) {
      alphaToken = slashParts[1]!.trim();
      if (alphaToken.length === 0) return null;
    }
    const components = slashParts[0]!.trim().split(/\s+/).filter(Boolean);
    if (components.length === 3) {
      componentTokens = components;
    } else if (components.length === 4 && alphaToken === undefined) {
      componentTokens = components.slice(0, 3);
      alphaToken = components[3]!;
    } else {
      return null;
    }
  }

  const r = parseRgbChannelToken(componentTokens[0]!);
  const g = parseRgbChannelToken(componentTokens[1]!);
  const b = parseRgbChannelToken(componentTokens[2]!);
  if (r === null || g === null || b === null) return null;
  const a = alphaToken === undefined ? 1 : parseAlphaToken(alphaToken);
  if (a === null) return null;
  return { r, g, b, a };
}

function parseOklchColor(
  inner: string,
): { L: number; C: number; hRad: number; a: number } | null {
  const slashIndex = inner.indexOf('/');
  let componentPart = inner;
  let alphaToken: string | undefined;
  if (slashIndex >= 0) {
    if (inner.indexOf('/', slashIndex + 1) >= 0) return null;
    componentPart = inner.slice(0, slashIndex).trim();
    alphaToken = inner.slice(slashIndex + 1).trim();
    if (alphaToken.length === 0) return null;
  }
  const components = componentPart.split(/\s+/).filter(Boolean);
  if (components.length !== 3) return null;
  if (alphaToken === undefined && components.length !== 3) return null;

  const lToken = components[0]!;
  let L: number;
  if (lToken.endsWith('%')) {
    const raw = lToken.slice(0, -1);
    if (raw.length === 0) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    L = clamp(value / 100, 0, 1);
  } else {
    const value = Number(lToken);
    if (!Number.isFinite(value)) return null;
    L = clamp(value, 0, 1);
  }

  const cValue = Number(components[1]!);
  if (!Number.isFinite(cValue) || cValue < 0) return null;
  const C = cValue;

  const hMatch = NUMBER_WITH_UNIT_RE.exec(components[2]!);
  if (hMatch === null) return null;
  const hValue = Number(hMatch[1]);
  if (!Number.isFinite(hValue)) return null;
  const unit = (hMatch[2] ?? 'deg').toLowerCase();
  let hRad: number;
  if (unit === 'deg') {
    hRad = (hValue * Math.PI) / 180;
  } else if (unit === 'rad') {
    hRad = hValue;
  } else if (unit === 'turn') {
    hRad = hValue * Math.PI * 2;
  } else {
    return null;
  }

  const a = alphaToken === undefined ? 1 : parseAlphaToken(alphaToken);
  if (a === null) return null;
  return { L, C, hRad, a };
}

function oklabLinearToSrgb(linear: number): number {
  if (linear <= 0.0031308) return 12.92 * linear;
  return 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
}

function oklchToRgb(
  L: number,
  C: number,
  hRad: number,
): { r: number; g: number; b: number } {
  const okA = C * Math.cos(hRad);
  const okB = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * okA + 0.2158037573 * okB;
  const m_ = L - 0.1055613458 * okA - 0.0638541728 * okB;
  const s_ = L - 0.0894841775 * okA - 1.291485548 * okB;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const linearR =
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const linearG =
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const linearB =
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  const sr = clamp(oklabLinearToSrgb(linearR), 0, 1);
  const sg = clamp(oklabLinearToSrgb(linearG), 0, 1);
  const sb = clamp(oklabLinearToSrgb(linearB), 0, 1);

  return {
    r: Math.round(sr * 255),
    g: Math.round(sg * 255),
    b: Math.round(sb * 255),
  };
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  if (c <= 0.04045) return c / 12.92;
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * srgbToLinear(r) +
    0.7152 * srgbToLinear(g) +
    0.0722 * srgbToLinear(b)
  );
}

function contrastAgainstSurface(
  r: number,
  g: number,
  b: number,
  a: number,
  surface: readonly [number, number, number],
): number {
  const cr = clamp(r * a + surface[0] * (1 - a), 0, 255);
  const cg = clamp(g * a + surface[1] * (1 - a), 0, 255);
  const cb = clamp(b * a + surface[2] * (1 - a), 0, 255);
  const l1 = relativeLuminance(cr, cg, cb);
  const l2 = relativeLuminance(surface[0], surface[1], surface[2]);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function wcagRating(ratio: number): WcagRating {
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  return 'FAIL';
}

function toHexByte(value: number): string {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
}

function buildColorInsight(
  input: string,
  format: 'hex' | 'rgb' | 'oklch',
  r: number,
  g: number,
  b: number,
  a: number,
): ColorInsight {
  const rr = clamp(Math.round(r), 0, 255);
  const gg = clamp(Math.round(g), 0, 255);
  const bb = clamp(Math.round(b), 0, 255);
  const aa = clamp(a, 0, 1);
  const hex =
    aa < 1
      ? `#${toHexByte(rr)}${toHexByte(gg)}${toHexByte(bb)}${toHexByte(aa * 255)}`
      : `#${toHexByte(rr)}${toHexByte(gg)}${toHexByte(bb)}`;
  const cssColor =
    aa < 1
      ? `rgba(${rr}, ${gg}, ${bb}, ${aa})`
      : `rgb(${rr}, ${gg}, ${bb})`;
  const luminance = relativeLuminance(rr, gg, bb);
  const contrastDark = contrastAgainstSurface(
    rr,
    gg,
    bb,
    aa,
    DARK_SURFACE,
  );
  const contrastLight = contrastAgainstSurface(
    rr,
    gg,
    bb,
    aa,
    LIGHT_SURFACE,
  );
  return {
    input,
    format,
    r: rr,
    g: gg,
    b: bb,
    a: aa,
    hex,
    cssColor,
    luminance,
    contrastDark,
    contrastLight,
    ratingDark: wcagRating(contrastDark),
    ratingLight: wcagRating(contrastLight),
  };
}

export function decodeColorInsight(text: string): ColorInsight | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  const hexMatch = HEX_COLOR_RE.exec(trimmed);
  if (hexMatch !== null) {
    const digits = hexMatch[1]!;
    let r: number;
    let g: number;
    let b: number;
    let a = 1;
    if (digits.length === 3 || digits.length === 4) {
      r = parseInt(`${digits[0]!}${digits[0]!}`, 16);
      g = parseInt(`${digits[1]!}${digits[1]!}`, 16);
      b = parseInt(`${digits[2]!}${digits[2]!}`, 16);
      if (digits.length === 4) {
        a = parseInt(`${digits[3]!}${digits[3]!}`, 16) / 255;
      }
    } else {
      r = parseInt(digits.slice(0, 2), 16);
      g = parseInt(digits.slice(2, 4), 16);
      b = parseInt(digits.slice(4, 6), 16);
      if (digits.length === 8) {
        a = parseInt(digits.slice(6, 8), 16) / 255;
      }
    }
    return buildColorInsight(trimmed, 'hex', r, g, b, a);
  }

  const rgbMatch = RGB_COLOR_RE.exec(trimmed);
  if (rgbMatch !== null) {
    const parsed = parseRgbColor(rgbMatch[1]!);
    if (parsed === null) return null;
    return buildColorInsight(
      trimmed,
      'rgb',
      parsed.r,
      parsed.g,
      parsed.b,
      parsed.a,
    );
  }

  const oklchMatch = OKLCH_COLOR_RE.exec(trimmed);
  if (oklchMatch !== null) {
    const parsed = parseOklchColor(oklchMatch[1]!);
    if (parsed === null) return null;
    const rgb = oklchToRgb(parsed.L, parsed.C, parsed.hRad);
    return buildColorInsight(
      trimmed,
      'oklch',
      rgb.r,
      rgb.g,
      rgb.b,
      parsed.a,
    );
  }

  return null;
}

export function decodeUrlInsight(text: string): UrlInsight | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (/\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  return {
    href: url.href,
    protocol: url.protocol,
    host: url.host,
    pathname: url.pathname,
    hash: url.hash,
    queryParams: Array.from(url.searchParams.entries()),
  };
}

export function unquoteScalarString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed.charAt(0);
    const last = trimmed.charAt(trimmed.length - 1);
    if (first === '"' && last === '"') {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'string') return parsed;
      } catch {
        // Fall through to literal slice below.
      }
      return trimmed.slice(1, -1);
    }
    if (first === "'" && last === "'") {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function emptyValueInsights(
  nodeId: NodeId,
  kind: NodeKind,
  subKind: number,
  rawText: string,
  logicalValue: string | number | null,
): ValueInsights {
  return {
    nodeId,
    kind,
    subKind,
    rawText,
    logicalValue,
    jwt: null,
    base64: null,
    timestamp: null,
    color: null,
    url: null,
    hasAny: false,
  };
}

export function analyzeSelectedValue(
  reader: DocReader,
  nodeId: NodeId,
  nowMs?: number,
): ValueInsights {
  const kind = reader.kind(nodeId);
  const subKind = reader.subKind(nodeId);
  if (
    nodeId === NONE_ID ||
    !reader.exists(nodeId) ||
    kind !== NodeKind.Scalar
  ) {
    return emptyValueInsights(nodeId, kind, subKind, '', null);
  }

  const rawText = reader.rawText(nodeId);

  if (subKind === ScalarSubKind.String) {
    const logicalValue = unquoteScalarString(rawText);
    const jwt = decodeJwt(logicalValue, nowMs);
    const base64 =
      jwt === null ? decodeBase64Utf8(logicalValue) : null;
    const timestamp = decodeTimestamp(logicalValue, nowMs);
    const color = decodeColorInsight(logicalValue);
    const url = decodeUrlInsight(logicalValue);
    return {
      nodeId,
      kind,
      subKind,
      rawText,
      logicalValue,
      jwt,
      base64,
      timestamp,
      color,
      url,
      hasAny:
        jwt !== null ||
        base64 !== null ||
        timestamp !== null ||
        color !== null ||
        url !== null,
    };
  }

  if (
    subKind === ScalarSubKind.Number ||
    subKind === ScalarSubKind.BigInt
  ) {
    const trimmed = rawText.trim();
    const numeric = Number(trimmed);
    const logicalValue = Number.isFinite(numeric) ? numeric : null;
    const timestamp = decodeTimestamp(trimmed, nowMs);
    return {
      nodeId,
      kind,
      subKind,
      rawText,
      logicalValue,
      jwt: null,
      base64: null,
      timestamp,
      color: null,
      url: null,
      hasAny: timestamp !== null,
    };
  }

  return emptyValueInsights(nodeId, kind, subKind, rawText, null);
}
