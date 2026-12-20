import type { FrameDecorKind } from '../contracts.js';

export const DEFAULT_FONT_SIZE = 12;
export const DEFAULT_LINE_HEIGHT = 18;
export const DEFAULT_CHAR_WIDTH = 7.2;
export const CELL_PAD_X = 4;
export const CELL_PAD_Y = 1;
export const MICRO_GUTTER = 1;

export const DECOR_HINT_BAR_LEFT = 7; // 3px color bar + 4px gap
export const DECOR_BRACKET_X = 8; // sbracket/cbracket/pbracket/abracket left & right
export const DECOR_QUOTES_X = 7; // quotes leading & trailing
export const DECOR_ARROW_RIGHT = 14; // right reserve for '→'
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

const DEFAULT_MAX_CACHE_SIZE = 4096;

export class TextMeasurer {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly charWidth: number;
  readonly sansCharWidth: number;

  private readonly _cache: Map<string, TextMetrics> = new Map();
  private readonly _maxCacheSize: number;
  private _measureFn: CustomMeasureFn | undefined;

  constructor(options?: TextMeasurerOptions) {
    this.fontSize = options?.fontSize ?? DEFAULT_FONT_SIZE;
    this.lineHeight = options?.lineHeight ?? DEFAULT_LINE_HEIGHT;
    this.charWidth = options?.charWidth ?? DEFAULT_CHAR_WIDTH;
    this.sansCharWidth = options?.sansCharWidth ?? this.charWidth;
    const rawMaxCache = options?.maxCacheSize ?? DEFAULT_MAX_CACHE_SIZE;
    this._maxCacheSize = Number.isFinite(rawMaxCache) ? Math.floor(rawMaxCache) : 0;
    this._measureFn = options?.measureFn;
  }

  get cacheSize(): number {
    return this._cache.size;
  }

  clearCache(): void {
    this._cache.clear();
  }

  setMeasureFn(fn: CustomMeasureFn | undefined): void {
    this._measureFn = fn;
    this._cache.clear();
  }

  getBaselineOffset(): number {
    return (this.lineHeight - this.fontSize) / 2 + this.fontSize * 0.8;
  }

  measureLineWidth(line: string, mono = true): number {
    if (line.length === 0) return 0;
    if (this._measureFn !== undefined) {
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
    let pos = 0;
    while (pos < line.length) {
      const firstCp = line.codePointAt(pos);
      const firstStep = firstCp !== undefined && firstCp > 0xffff ? 2 : 1;
      // Always consume at least one code point to guarantee forward progress.
      let bestEnd = pos + firstStep;
      let bestWidth = fn(line.slice(pos, bestEnd), mono, this.fontSize);
      let probe = bestEnd;
      while (probe < line.length) {
        const cp = line.codePointAt(probe);
        if (cp === undefined) break;
        const step = cp > 0xffff ? 2 : 1;
        const candidateEnd = probe + step;
        const candidateWidth = fn(line.slice(pos, candidateEnd), mono, this.fontSize);
        if (candidateWidth <= wrapLimit) {
          bestEnd = candidateEnd;
          bestWidth = candidateWidth;
          probe = candidateEnd;
        } else {
          break;
        }
      }
      emit(bestWidth);
      pos = bestEnd;
    }
  }
}

export function getDecorInsets(
  decor: FrameDecorKind,
  showArrow = false,
  tagText?: string,
  measurer?: TextMeasurer,
): DecorInsets {
  const arrowRight = showArrow ? DECOR_ARROW_RIGHT : 0;
  switch (decor) {
    case 'none':
      return { left: 0, right: arrowRight, top: 0, bottom: 0 };
    case 'hint-bar':
      return { left: DECOR_HINT_BAR_LEFT, right: arrowRight, top: 0, bottom: 0 };
    case 'sbracket':
    case 'cbracket':
    case 'pbracket':
    case 'abracket':
      return {
        left: DECOR_BRACKET_X,
        right: DECOR_BRACKET_X + arrowRight,
        top: 0,
        bottom: 0,
      };
    case 'quotes':
      return {
        left: DECOR_QUOTES_X,
        right: DECOR_QUOTES_X + arrowRight,
        top: 0,
        bottom: 0,
      };
    case 'arrow':
      // Never double-count the arrow decor.
      return { left: 0, right: DECOR_ARROW_RIGHT, top: 0, bottom: 0 };
    case 'tag-pill': {
      let left = 0;
      if (tagText !== undefined && tagText.length > 0) {
        const textW = measurer
          ? measurer.measureLineWidth(tagText, true)
          : tagText.length * DEFAULT_CHAR_WIDTH;
        left = Math.ceil(textW) + CELL_PAD_X * 2 + 4;
      }
      return { left, right: arrowRight, top: 0, bottom: 0 };
    }
  }
}
