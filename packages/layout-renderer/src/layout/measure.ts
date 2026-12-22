import type { FrameDecorKind, NodeCommentDescriptor } from '../contracts.js';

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

// Comment layout constants (Wave 6B)
export const COMMENT_BAR_WIDTH = 2;
export const COMMENT_BAR_MARGIN_LEFT = 2;
export const COMMENT_BAR_GAP = 5;
export const COMMENT_LEADING_PAD_LEFT = 9;
export const COMMENT_LEADING_PAD_RIGHT = 6;
export const COMMENT_LEADING_PAD_Y = 1;
export const COMMENT_TRAILING_GAP = 8;
export const COMMENT_TRAILING_PAD_RIGHT = 4;
export const COMMENT_MIN_WRAP_WIDTH = 280;
export const COMMENT_LEADING_MAX_WIDTH = 560;
export const COMMENT_TRAILING_MAX_WIDTH = 320;
export const COMMENT_MAX_PREVIEW_LINES = 3;
export const COMMENT_DOG_EAR_SIZE = 4;
export const COMMENT_ROW_BAR_WIDTH = 2;

export interface MeasuredComment {
  readonly width: number;
  readonly height: number;
  readonly lineCount: number;
  readonly totalLineCount: number;
  readonly isTruncated: boolean;
  readonly displayText: string;
  readonly lines: readonly string[];
  readonly expandHintText?: string;
}

export function getCommentFontSize(measurer: TextMeasurer): number {
  return Math.max(10, measurer.fontSize - 1);
}

export function getCommentLineHeight(measurer: TextMeasurer): number {
  return Math.max(15, measurer.lineHeight - 2);
}

function measureCommentScaled(
  measurer: TextMeasurer,
  text: string,
  scale: number,
): number {
  if (text.length === 0) return 0;
  return measurer.measureLineWidth(text, true) * scale;
}

function truncateCommentToWidth(
  measurer: TextMeasurer,
  text: string,
  maxWidth: number,
  scale: number,
): string {
  if (text.length === 0) return '';
  if (measureCommentScaled(measurer, text, scale) <= maxWidth) return text;
  const ellipsis = '…';
  if (measureCommentScaled(measurer, ellipsis, scale) > maxWidth) {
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
    const end = boundaries[mid] ?? 0;
    const prefix = text.slice(0, end);
    if (
      measureCommentScaled(measurer, prefix + ellipsis, scale) <=
      maxWidth + 1e-9
    ) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const end = boundaries[best] ?? 0;
  const prefix = text.slice(0, end);
  const trimmed = prefix.trimEnd();
  return (trimmed.length > 0 ? trimmed : prefix) + ellipsis;
}

function trimCommentToWidth(
  measurer: TextMeasurer,
  text: string,
  maxWidth: number,
  scale: number,
): string {
  if (measureCommentScaled(measurer, text, scale) <= maxWidth + 1e-9) {
    return text;
  }
  const codepoints: string[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const step = cp > 0xffff ? 2 : 1;
    codepoints.push(text.slice(i, i + step));
    i += step;
  }
  let lo = 0;
  let hi = codepoints.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = codepoints.slice(0, mid).join('');
    if (measureCommentScaled(measurer, candidate, scale) <= maxWidth + 1e-9) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return codepoints.slice(0, lo).join('').trimEnd();
}

function isCjkLineStartForbidden(cp: number): boolean {
  return (
    cp === 0x3001 || // 、
    cp === 0x3002 || // 。
    cp === 0x3009 || // 〉
    cp === 0x300b || // 》
    cp === 0x300d || // 」
    cp === 0x300f || // 』
    cp === 0x3011 || // 】
    cp === 0x3015 || // 〕
    cp === 0xff01 || // ！
    cp === 0xff09 || // ）
    cp === 0xff0c || // ，
    cp === 0xff0e || // ．
    cp === 0xff1a || // ：
    cp === 0xff1b || // ；
    cp === 0xff1f || // ？
    cp === 0xff3d || // ］
    cp === 0xff5d // ｝
  );
}

function isCjkLineEndForbidden(cp: number): boolean {
  return (
    cp === 0x3008 || // 〈
    cp === 0x300a || // 《
    cp === 0x300c || // 「
    cp === 0x300e || // 『
    cp === 0x3010 || // 【
    cp === 0x3014 || // 〔
    cp === 0xff08 || // （
    cp === 0xff3b || // ［
    cp === 0xff5b // ｛
  );
}

function isSoftBreakDelimiter(cp: number): boolean {
  return (
    cp === 0x2f || // /
    cp === 0x5c || // \
    cp === 0x2d || // -
    cp === 0x5f || // _
    cp === 0x2c || // ,
    cp === 0x3b || // ;
    cp === 0x2e || // .
    cp === 0x3a || // :
    cp === 0x3f || // ?
    cp === 0x26 || // &
    cp === 0x3d // =
  );
}

function chooseSoftBreakBoundary(
  line: string,
  boundaries: readonly number[],
  startIdx: number,
  maxFitIdx: number,
): number {
  if (maxFitIdx <= startIdx + 1) return maxFitIdx;
  const span = maxFitIdx - startIdx;
  const minDelimIdx = startIdx + Math.max(1, Math.ceil(span * 0.4));
  let bestDelimIdx = -1;

  for (let k = maxFitIdx; k > startIdx; k--) {
    const prevStart = boundaries[k - 1]!;
    const prevEnd = boundaries[k]!;
    const prevCp = line.codePointAt(prevStart);
    const nextCp = line.codePointAt(prevEnd);
    if (prevCp === undefined || nextCp === undefined) continue;
    // Prefer breaking right after whitespace (preserves every character losslessly).
    if (prevCp === 0x20 || prevCp === 0x09) {
      return k;
    }
    // Natural CJK / wide character boundary with kinsoku punctuation rules.
    if (
      (isWideCodePoint(prevCp) || isWideCodePoint(nextCp)) &&
      !isCjkLineStartForbidden(nextCp) &&
      !isCjkLineEndForbidden(prevCp)
    ) {
      return k;
    }
    if (bestDelimIdx < 0 && k >= minDelimIdx && isSoftBreakDelimiter(prevCp)) {
      bestDelimIdx = k;
    }
  }
  return bestDelimIdx >= 0 ? bestDelimIdx : maxFitIdx;
}

function collectCodePointBoundaries(line: string): number[] {
  const boundaries: number[] = [0];
  for (let i = 0; i < line.length; ) {
    const cp = line.codePointAt(i);
    const step = cp !== undefined && cp > 0xffff ? 2 : 1;
    i += step;
    boundaries.push(i);
  }
  return boundaries;
}

function wrapCommentText(
  measurer: TextMeasurer,
  text: string,
  wrapLimit: number,
  scale: number,
): string[] {
  const result: string[] = [];
  const hardLines = text.split(/\r\n|\r|\n/);
  const limit = Math.max(1, wrapLimit);

  for (const hardLine of hardLines) {
    if (hardLine.length === 0) {
      result.push('');
      continue;
    }
    const tokens: Array<{ readonly text: string; readonly isSpace: boolean }> = [];
    let word = '';
    const flushWord = (): void => {
      if (word.length > 0) {
        tokens.push({ text: word, isSpace: false });
        word = '';
      }
    };
    for (let i = 0; i < hardLine.length; ) {
      const cp = hardLine.codePointAt(i);
      if (cp === undefined) break;
      const step = cp > 0xffff ? 2 : 1;
      const ch = hardLine.slice(i, i + step);
      i += step;
      if (cp === 0x20 || cp === 0x09) {
        flushWord();
        tokens.push({ text: ch, isSpace: true });
      } else if (isWideCodePoint(cp)) {
        if (isCjkLineStartForbidden(cp)) {
          if (word.length > 0) {
            word += ch;
          } else if (
            tokens.length > 0 &&
            !tokens[tokens.length - 1]!.isSpace
          ) {
            const prev = tokens[tokens.length - 1]!;
            tokens[tokens.length - 1] = {
              text: prev.text + ch,
              isSpace: false,
            };
          } else {
            tokens.push({ text: ch, isSpace: false });
          }
        } else {
          flushWord();
          tokens.push({ text: ch, isSpace: false });
        }
      } else if (isZeroWidthCodePoint(cp)) {
        word += ch;
      } else {
        word += ch;
      }
    }
    flushWord();

    const startCount = result.length;
    let current = '';
    const emit = (): void => {
      result.push(current.trimEnd());
      current = '';
    };
    for (const token of tokens) {
      if (token.isSpace) {
        if (current.length === 0) continue;
        const candidate = current + token.text;
        if (measureCommentScaled(measurer, candidate, scale) <= limit + 1e-9) {
          current = candidate;
        } else {
          emit();
        }
        continue;
      }
      const candidate = current + token.text;
      if (
        current.length === 0 ||
        measureCommentScaled(measurer, candidate, scale) <= limit + 1e-9
      ) {
        if (measureCommentScaled(measurer, candidate, scale) <= limit + 1e-9) {
          current = candidate;
          continue;
        }
      }
      if (current.length > 0) {
        emit();
      }
      if (measureCommentScaled(measurer, token.text, scale) <= limit + 1e-9) {
        current = token.text;
        continue;
      }
      // Hard-break an overly long token at code-point boundaries.
      for (let i = 0; i < token.text.length; ) {
        const cp = token.text.codePointAt(i);
        if (cp === undefined) break;
        const step = cp > 0xffff ? 2 : 1;
        const piece = token.text.slice(i, i + step);
        i += step;
        if (
          current.length > 0 &&
          measureCommentScaled(measurer, current + piece, scale) >
            limit + 1e-9
        ) {
          emit();
        }
        current += piece;
      }
    }
    if (current.length > 0 || result.length === startCount) {
      emit();
    }
  }
  return result.length > 0 ? result : [''];
}

export function formatCommentPrefix(
  prefix: string,
  hasBody: boolean,
): string {
  return prefix.length > 0 && hasBody && !/\s$/.test(prefix)
    ? prefix + ' '
    : prefix;
}

export function formatCommentSuffix(
  suffix: string | undefined,
  hasBody: boolean,
): string {
  return suffix !== undefined &&
    suffix.length > 0 &&
    hasBody &&
    !/^\s/.test(suffix)
    ? ' ' + suffix
    : (suffix ?? '');
}

export function measureCommentText(
  measurer: TextMeasurer,
  descriptor: NodeCommentDescriptor,
  visualMode: 'strip' | 'inline',
  maxWidth: number,
): MeasuredComment {
  const commentFontSize = getCommentFontSize(measurer);
  const commentLineHeight = getCommentLineHeight(measurer);
  const scale = commentFontSize / Math.max(1, measurer.fontSize);
  const hasBody = descriptor.text.length > 0;
  const prefix = formatCommentPrefix(descriptor.prefix ?? '', hasBody);
  const suffix = formatCommentSuffix(descriptor.suffix, hasBody);
  const prefixW = measureCommentScaled(measurer, prefix, scale);
  const suffixW = measureCommentScaled(measurer, suffix, scale);
  const safeMaxWidth = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1;

  if (visualMode === 'inline') {
    const budget = Math.max(
      1,
      Math.min(safeMaxWidth, COMMENT_TRAILING_MAX_WIDTH),
    );
    const rawLines = descriptor.text.split(/\r\n|\r|\n/);
    const totalLineCount = Math.max(1, rawLines.length);
    const collapsed = rawLines.join(' ↵ ');
    const availBody = Math.max(
      1,
      budget - prefixW - suffixW - COMMENT_TRAILING_PAD_RIGHT,
    );
    let body = collapsed;
    let isTruncated = false;
    if (measureCommentScaled(measurer, body, scale) > availBody + 1e-9) {
      body = truncateCommentToWidth(measurer, body, availBody, scale);
      isTruncated = true;
    }
    const contentW =
      prefixW +
      measureCommentScaled(measurer, body, scale) +
      suffixW +
      COMMENT_TRAILING_PAD_RIGHT;
    const width = Math.min(budget, Math.ceil(contentW));
    return {
      width,
      height: measurer.lineHeight,
      lineCount: 1,
      totalLineCount,
      isTruncated,
      displayText: body,
      lines: [body],
    };
  }

  const innerBodyWidth = Math.max(
    40,
    safeMaxWidth -
      COMMENT_LEADING_PAD_LEFT -
      COMMENT_LEADING_PAD_RIGHT -
      prefixW,
  );
  const wrapped = wrapCommentText(measurer, descriptor.text, innerBodyWidth, scale);
  const totalLineCount = Math.max(1, wrapped.length);
  let displayLines = wrapped;
  let isTruncated = false;
  let expandHintText: string | undefined;

  if (
    descriptor.expanded !== true &&
    totalLineCount > COMMENT_MAX_PREVIEW_LINES
  ) {
    isTruncated = true;
    const hiddenCount = totalLineCount - COMMENT_MAX_PREVIEW_LINES;
    expandHintText = `… (+${hiddenCount} ${hiddenCount === 1 ? 'line' : 'lines'})`;
    displayLines = wrapped.slice(0, COMMENT_MAX_PREVIEW_LINES);
    const hintW = measureCommentScaled(
      measurer,
      ' ' + expandHintText,
      scale,
    );
    const lastBudget = Math.max(0, innerBodyWidth - hintW);
    const lastLine = displayLines[COMMENT_MAX_PREVIEW_LINES - 1] ?? '';
    if (measureCommentScaled(measurer, lastLine, scale) > lastBudget + 1e-9) {
      const trimmed = trimCommentToWidth(measurer, lastLine, lastBudget, scale);
      displayLines = [
        displayLines[0] ?? '',
        displayLines[1] ?? '',
        trimmed,
      ];
    }
  }

  const lineCount = Math.max(1, displayLines.length);
  let maxLineW = 0;
  for (const line of displayLines) {
    const w = measureCommentScaled(measurer, line, scale);
    if (w > maxLineW) maxLineW = w;
  }
  const suffixOrHintW =
    isTruncated && expandHintText !== undefined
      ? measureCommentScaled(measurer, ' ' + expandHintText, scale)
      : suffixW;
  const width = Math.min(
    safeMaxWidth,
    Math.ceil(
      COMMENT_LEADING_PAD_LEFT +
        prefixW +
        maxLineW +
        suffixOrHintW +
        COMMENT_LEADING_PAD_RIGHT,
    ),
  );
  const height =
    lineCount * commentLineHeight + COMMENT_LEADING_PAD_Y * 2;

  return {
    width,
    height,
    lineCount,
    totalLineCount,
    isTruncated,
    displayText: displayLines.join('\n'),
    lines: displayLines,
    ...(expandHintText !== undefined ? { expandHintText } : {}),
  };
}

export interface TextMetrics {
  readonly width: number;
  readonly height: number;
  readonly lineCount: number;
  readonly lastLineWidth: number;
  readonly wrappedLines?: readonly string[];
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
    let didSoftWrap = false;
    const wrappedLines: string[] = [];
    const emit = (segment: string, width: number): void => {
      wrappedLines.push(segment);
      totalLines++;
      lastLineW = width;
      if (width > maxLineW) maxLineW = width;
    };

    for (const line of lines) {
      if (line.length === 0) {
        emit('', 0);
        continue;
      }
      const fullWidth = this.measureLineWidth(line, mono);
      if (fullWidth <= wrapLimit + 1e-9) {
        emit(line, fullWidth);
        continue;
      }
      didSoftWrap = true;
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
      ...(didSoftWrap ? { wrappedLines } : {}),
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
    emit: (segment: string, width: number) => void,
  ): void {
    const unitWidth = mono ? this.charWidth : this.sansCharWidth;
    const boundaries = collectCodePointBoundaries(line);
    const cumWidth: number[] = new Array<number>(boundaries.length);
    cumWidth[0] = 0;
    for (let idx = 0; idx < boundaries.length - 1; idx++) {
      const cp = line.codePointAt(boundaries[idx]!);
      const w = cp !== undefined ? this._codePointWidth(cp, unitWidth) : 0;
      cumWidth[idx + 1] = cumWidth[idx]! + w;
    }

    const lastIdx = boundaries.length - 1;
    let startIdx = 0;
    while (startIdx < lastIdx) {
      const baseW = cumWidth[startIdx]!;
      if (cumWidth[lastIdx]! - baseW <= wrapLimit + 1e-9) {
        emit(line.slice(boundaries[startIdx]!), cumWidth[lastIdx]! - baseW);
        break;
      }
      let lo = startIdx + 1;
      let hi = lastIdx - 1;
      let maxFitIdx = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const w = cumWidth[mid]! - baseW;
        if (w <= wrapLimit + 1e-9) {
          maxFitIdx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (maxFitIdx < 0) {
        // Single glyph exceeds wrapLimit; advance by 1 code point to guarantee progress.
        const endIdx = startIdx + 1;
        emit(
          line.slice(boundaries[startIdx]!, boundaries[endIdx]!),
          cumWidth[endIdx]! - baseW,
        );
        startIdx = endIdx;
        continue;
      }
      const breakIdx = chooseSoftBreakBoundary(
        line,
        boundaries,
        startIdx,
        maxFitIdx,
      );
      emit(
        line.slice(boundaries[startIdx]!, boundaries[breakIdx]!),
        cumWidth[breakIdx]! - baseW,
      );
      startIdx = breakIdx;
    }
  }

  private _wrapLineCustom(
    line: string,
    mono: boolean,
    wrapLimit: number,
    emit: (segment: string, width: number) => void,
  ): void {
    const fn = this._measureFn;
    if (fn === undefined) return;

    const boundaries = collectCodePointBoundaries(line);
    const measureSlice = (s: string): number =>
      this.measureLineWidth(s, mono);

    let startIdx = 0;
    while (startIdx < boundaries.length - 1) {
      const pos = boundaries[startIdx]!;

      if (startIdx > 0) {
        const remText = line.slice(pos);
        const remW = measureSlice(remText);
        if (remW <= wrapLimit + 1e-9) {
          emit(remText, remW);
          break;
        }
        if (startIdx === boundaries.length - 2) {
          // Only one code point remains and it already exceeded wrapLimit.
          emit(remText, remW);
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
        const w = measureSlice(line.slice(pos, end));
        if (w <= wrapLimit + 1e-9) {
          bestIdx = mid;
          bestWidth = w;
          lo = mid + 1;
        } else {
          if (mid === startIdx + 1) minStepWidth = w;
          hi = mid - 1;
        }
      }

      if (bestIdx >= 0) {
        const breakIdx = chooseSoftBreakBoundary(
          line,
          boundaries,
          startIdx,
          bestIdx,
        );
        const seg = line.slice(pos, boundaries[breakIdx]!);
        const segW = breakIdx === bestIdx ? bestWidth : measureSlice(seg);
        emit(seg, segW);
        startIdx = breakIdx;
      } else {
        const stepEnd = boundaries[startIdx + 1]!;
        const stepText = line.slice(pos, stepEnd);
        const stepWidth = minStepWidth ?? measureSlice(stepText);
        emit(stepText, stepWidth);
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
    case 'comment-bar':
    case 'comment-dog-ear':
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
