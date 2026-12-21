import type { FrameDecorKind } from '../contracts.js';

export const DEFAULT_FONT_SIZE = 12;
export const DEFAULT_LINE_HEIGHT = 18;
export const DEFAULT_CHAR_WIDTH = 7.2;
export const CELL_PAD_X = 4;
export const CELL_PAD_Y = 1;
export const MICRO_GUTTER = 1;

export const DECOR_HINT_BAR_LEFT = 8; // 2px margin + 2px bar + 4px gap
export const DECOR_BRACKET_X = 10; // 2px pad + 4px ear + 4px gap
export const DECOR_QUOTES_X = 13; // 3px outer margin + 8px quote glyph + 2px inner gap at 12px mono
export const DECOR_ARROW_RIGHT = 14; // right reserve for '→'
export const DECOR_FOLD_GUTTER = 14; // tightened fold gutter
export const COLLAPSED_PREVIEW_MAX_WIDTH = 220;
export const COLLAPSED_PREVIEW_GAP = 8;
export const MIN_PLACEHOLDER_WIDTH = 28;
export const MIN_PLACEHOLDER_HEIGHT = 18;

export interface TextMetrics {
  readonly width: number;
  readonly height: number;
  readonly lineCount: number;
  readonly lastLineWidth: number;
}

export type CustomMeasureFn = (text: string, mono: boolean, fontSize: number) => number;

export interface TextMeasurerOptions {
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly charWidth?: number;
  readonly sansCharWidth?: number;
  readonly maxCacheSize?: number;
  readonly measureFn?: CustomMeasureFn;
  readonly baselineOffset?: number;
}

export interface DecorInsets {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export function isZeroWidthCodePoint(cp: number): boolean {
  return (
    (cp >= 0x200b && cp <= 0x200d) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    cp === 0xfeff
  );
}

export function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2329 && cp <= 0x232a) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f000 && cp <= 0x1fbff) ||
    (cp >= 0x20000 && cp <= 0x3ffff)
  );
}

export function isPrintableAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

const DEFAULT_MAX_CACHE_SIZE = 16384;
const MONO_PROBE_WARMUP_CALLS = 4;

export class TextMeasurer {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly charWidth: number;
  readonly sansCharWidth: number;

  private readonly _cache: Map<string, TextMetrics> = new Map();
  private readonly _maxCacheSize: number;
  private _measureFn: CustomMeasureFn | undefined;
  private _monoProbeState: 'unprobed' | 'mono' | 'proportional' = 'unprobed';
  private _monoAdvance = 0;
  private _monoWarmupCount = 0;
  private readonly _baselineOffset: number | undefined;

  constructor(options?: TextMeasurerOptions) {
    this.fontSize = options?.fontSize ?? DEFAULT_FONT_SIZE;
    this.lineHeight = options?.lineHeight ?? DEFAULT_LINE_HEIGHT;
    this.charWidth = options?.charWidth ?? DEFAULT_CHAR_WIDTH;
    this.sansCharWidth = options?.sansCharWidth ?? this.charWidth;
    const rawMaxCache = options?.maxCacheSize ?? DEFAULT_MAX_CACHE_SIZE;
    this._maxCacheSize = Number.isFinite(rawMaxCache) ? Math.floor(rawMaxCache) : 0;
    this._measureFn = options?.measureFn;
    this._baselineOffset = options?.baselineOffset;
  }

  get cacheSize(): number {
    return this._cache.size;
  }

  clearCache(): void {
    this._cache.clear();
    this._monoProbeState = 'unprobed';
    this._monoAdvance = 0;
    this._monoWarmupCount = 0;
  }

  setMeasureFn(fn: CustomMeasureFn | undefined): void {
    this._measureFn = fn;
    this._cache.clear();
    this._monoProbeState = 'unprobed';
    this._monoAdvance = 0;
    this._monoWarmupCount = 0;
  }

  getBaselineOffset(): number {
    if (
      this._baselineOffset !== undefined &&
      Number.isFinite(this._baselineOffset) &&
      this._baselineOffset > 0
    ) {
      return this._baselineOffset;
    }
    return (this.lineHeight - this.fontSize) / 2 + this.fontSize * 0.8;
  }

  getQuotesInset(): number {
    const mOut = 3;
    const wQuote = Math.ceil(this.measureLineWidth('"', true));
    const gQuote = Math.max(2, Math.round(this.fontSize * 0.17));
    return mOut + wQuote + gQuote;
  }

  measureLineWidth(line: string, mono = true): number {
    if (line.length === 0) return 0;
    if (this._measureFn !== undefined) {
      if (
        mono &&
        this._monoProbeState === 'mono' &&
        isPrintableAscii(line)
      ) {
        return Math.ceil(line.length * this._monoAdvance);
      }
      return this._measureFn(line, mono, this.fontSize);
    }
    const unitWidth = mono ? this.charWidth : this.sansCharWidth;
    let width = 0;
    let i = 0;
    while (i < line.length) {
      const cp = line.codePointAt(i);
      if (cp === undefined) break;
      width += this._codePointWidth(cp, unitWidth);
      i += cp > 0xffff ? 2 : 1;
    }
    return width;
  }

  measure(text: string, mono = true, maxWidth?: number): TextMetrics {
    const wrapLimit =
      maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0
        ? maxWidth
        : undefined;
    const cacheKey = `${mono ? '1' : '0'}:${wrapLimit === undefined ? '' : wrapLimit}:${text}`;

    if (this._maxCacheSize > 0) {
      const cached = this._cache.get(cacheKey);
      if (cached !== undefined) {
        // Refresh LRU recency.
        this._cache.delete(cacheKey);
        this._cache.set(cacheKey, cached);
        return cached;
      }
    }

    const result = this._measureUncached(text, mono, wrapLimit);

    if (this._maxCacheSize > 0) {
      while (this._cache.size >= this._maxCacheSize) {
        const oldestKey = this._cache.keys().next().value;
        if (oldestKey === undefined) break;
        this._cache.delete(oldestKey);
      }
      this._cache.set(cacheKey, result);
    }

    return result;
  }

  private _measureUncached(
    text: string,
    mono: boolean,
    wrapLimit: number | undefined,
  ): TextMetrics {
    if (
      wrapLimit === undefined &&
      mono &&
      this._measureFn !== undefined &&
      text.length > 0 &&
      isPrintableAscii(text)
    ) {
      const width = this._measureAsciiMonoSingleLine(text);
      return {
        width,
        height: this.lineHeight,
        lineCount: 1,
        lastLineWidth: width,
      };
    }

    const lines = text.split(/\r\n|\r|\n/);

    if (wrapLimit === undefined) {
      let maxLineW = 0;
      let lastLineW = 0;
      for (const line of lines) {
        const w = this.measureLineWidth(line, mono);
        if (w > maxLineW) maxLineW = w;
        lastLineW = w;
      }
      const lineCount = lines.length;
      return {
        width: maxLineW,
        height: lineCount * this.lineHeight,
        lineCount,
        lastLineWidth: lastLineW,
      };
    }

    let totalLines = 0;
    let maxLineW = 0;
    let lastLineW = 0;
    const emit = (width: number): void => {
      totalLines++;
      lastLineW = width;
      if (width > maxLineW) maxLineW = width;
    };

    for (const line of lines) {
      if (line.length === 0) {
        emit(0);
        continue;
      }
      const fullWidth = this.measureLineWidth(line, mono);
      if (fullWidth <= wrapLimit) {
        emit(fullWidth);
        continue;
      }
      if (this._measureFn !== undefined) {
        this._wrapLineCustom(line, mono, wrapLimit, emit);
      } else {
        this._wrapLineDeterministic(line, mono, wrapLimit, emit);
      }
    }

    return {
      width: maxLineW,
      height: totalLines * this.lineHeight,
      lineCount: totalLines,
      lastLineWidth: lastLineW,
    };
  }

  private _measureAsciiMonoSingleLine(line: string): number {
    const fn = this._measureFn;
    if (fn === undefined) return 0;
    if (this._monoProbeState === 'mono') {
      return Math.ceil(line.length * this._monoAdvance);
    }
    if (this._monoProbeState === 'unprobed') {
      if (this._monoWarmupCount < MONO_PROBE_WARMUP_CALLS) {
        this._monoWarmupCount++;
        return fn(line, true, this.fontSize);
      }
      const wM = fn('MMMMMMMMMM', true, this.fontSize) / 10;
      const wI = fn('iiiiiiiiii', true, this.fontSize) / 10;
      if (
        Number.isFinite(wM) &&
        Number.isFinite(wI) &&
        wM > 0 &&
        Math.abs(wM - wI) <= 0.05
      ) {
        this._monoProbeState = 'mono';
        this._monoAdvance = (wM + wI) / 2;
        return Math.ceil(line.length * this._monoAdvance);
      }
      this._monoProbeState = 'proportional';
      return fn(line, true, this.fontSize);
    }
    return fn(line, true, this.fontSize);
  }

  private _codePointWidth(cp: number, unitWidth: number): number {
    if (isZeroWidthCodePoint(cp)) return 0;
    if (cp === 0x09) return 2 * unitWidth;
    if (isWideCodePoint(cp)) return 2 * unitWidth;
    return unitWidth;
  }

  private _wrapLineDeterministic(
    line: string,
    mono: boolean,
    wrapLimit: number,
    emit: (width: number) => void,
  ): void {
    const unitWidth = mono ? this.charWidth : this.sansCharWidth;
    let currentWidth = 0;
    let i = 0;
    while (i < line.length) {
      const cp = line.codePointAt(i);
      if (cp === undefined) break;
      const step = cp > 0xffff ? 2 : 1;
      const w = this._codePointWidth(cp, unitWidth);
      if (w > 0 && currentWidth > 0 && currentWidth + w > wrapLimit) {
        emit(currentWidth);
        currentWidth = 0;
      }
      currentWidth += w;
      i += step;
    }
    emit(currentWidth);
  }

  private _wrapLineCustom(
    line: string,
    mono: boolean,
    wrapLimit: number,
    emit: (width: number) => void,
  ): void {
    const fn = this._measureFn;
    if (fn === undefined) return;

    // Code-point boundary offsets so surrogate pairs are never split.
    const boundaries: number[] = [0];
    for (let i = 0; i < line.length; ) {
      const cp = line.codePointAt(i);
      const step = cp !== undefined && cp > 0xffff ? 2 : 1;
      i += step;
      boundaries.push(i);
    }

    let startIdx = 0;
    while (startIdx < boundaries.length - 1) {
      const pos = boundaries[startIdx]!;

      if (startIdx > 0) {
        const remW = fn(line.slice(pos), mono, this.fontSize);
        if (remW <= wrapLimit) {
          emit(remW);
          break;
        }
        if (startIdx === boundaries.length - 2) {
          // Only one code point remains and it already exceeded wrapLimit.
          emit(remW);
          break;
        }
      }

      let bestIdx = -1;
      let bestWidth = 0;
      let minStepWidth: number | undefined;
      let lo = startIdx + 1;
      let hi = boundaries.length - 2;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const end = boundaries[mid]!;
        const w = fn(line.slice(pos, end), mono, this.fontSize);
        if (w <= wrapLimit) {
          bestIdx = mid;
          bestWidth = w;
          lo = mid + 1;
        } else {
          if (mid === startIdx + 1) minStepWidth = w;
          hi = mid - 1;
        }
      }

      if (bestIdx >= 0) {
        emit(bestWidth);
        startIdx = bestIdx;
      } else {
        const stepEnd = boundaries[startIdx + 1]!;
        const stepWidth =
          minStepWidth ?? fn(line.slice(pos, stepEnd), mono, this.fontSize);
        emit(stepWidth);
        startIdx = startIdx + 1;
      }
    }
  }
}

export function truncateTextToWidth(
  text: string,
  maxWidth: number,
  measurer: TextMeasurer,
  mono = true,
): string {
  if (text.length === 0 || !Number.isFinite(maxWidth) || maxWidth <= 0) {
    return '';
  }
  if (measurer.measureLineWidth(text, mono) <= maxWidth) {
    return text;
  }
  const ellipsis = '…';
  if (measurer.measureLineWidth(ellipsis, mono) > maxWidth) {
    return ellipsis;
  }
  const boundaries: number[] = [0];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    const step = cp !== undefined && cp > 0xffff ? 2 : 1;
    i += step;
    boundaries.push(i);
  }
  let lo = 0;
  let hi = boundaries.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const end = boundaries[mid]!;
    const prefix = text.slice(0, end);
    if (measurer.measureLineWidth(prefix + ellipsis, mono) <= maxWidth) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const end = boundaries[best]!;
  const prefix = text.slice(0, end);
  const trimmed = prefix.trimEnd();
  return (trimmed.length > 0 ? trimmed : prefix) + ellipsis;
}

export function getDecorInsets(
  decor: FrameDecorKind,
  showArrow?: boolean,
  collapsible?: boolean,
): DecorInsets;
export function getDecorInsets(
  decor: FrameDecorKind,
  showArrow?: boolean,
  tagText?: string,
  measurer?: TextMeasurer,
  collapsible?: boolean,
): DecorInsets;
export function getDecorInsets(
  decor: FrameDecorKind,
  showArrow = false,
  tagTextOrCollapsible?: string | boolean,
  measurer?: TextMeasurer,
  collapsibleArg?: boolean,
): DecorInsets {
  const collapsible =
    typeof tagTextOrCollapsible === 'boolean'
      ? tagTextOrCollapsible
      : collapsibleArg === true;
  const tagText =
    typeof tagTextOrCollapsible === 'string'
      ? tagTextOrCollapsible
      : undefined;
  const arrowRight = showArrow ? DECOR_ARROW_RIGHT : 0;
  const foldLeft = collapsible ? DECOR_FOLD_GUTTER : 0;
  switch (decor) {
    case 'fold-chevron':
      // The chevron itself occupies the fold gutter; never double-count.
      return {
        left: DECOR_FOLD_GUTTER,
        right: arrowRight,
        top: 0,
        bottom: 0,
      };
    case 'none':
      return { left: foldLeft, right: arrowRight, top: 0, bottom: 0 };
    case 'hint-bar':
      return {
        left: DECOR_HINT_BAR_LEFT + foldLeft,
        right: arrowRight,
        top: 0,
        bottom: 0,
      };
    case 'sbracket':
    case 'cbracket':
    case 'pbracket':
    case 'abracket':
      return {
        left: DECOR_BRACKET_X + foldLeft,
        right: DECOR_BRACKET_X + arrowRight,
        top: 0,
        bottom: 0,
      };
    case 'quotes': {
      const qInset = measurer ? measurer.getQuotesInset() : DECOR_QUOTES_X;
      return {
        left: qInset + foldLeft,
        right: qInset + arrowRight,
        top: 0,
        bottom: 0,
      };
    }
    case 'arrow':
      // Never double-count the arrow decor.
      return {
        left: foldLeft,
        right: DECOR_ARROW_RIGHT,
        top: 0,
        bottom: 0,
      };
    case 'tag-pill': {
      let left = 0;
      if (tagText !== undefined && tagText.length > 0) {
        const textW = measurer
          ? measurer.measureLineWidth(tagText, true)
          : tagText.length * DEFAULT_CHAR_WIDTH;
        left = Math.ceil(textW) + CELL_PAD_X * 2 + 4;
      }
      return { left: left + foldLeft, right: arrowRight, top: 0, bottom: 0 };
    }
  }
}
