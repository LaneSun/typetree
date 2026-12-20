import type { CommanderItem } from '../contracts.js';

export interface FuzzyScoreResult {
  readonly score: number;
  readonly ranges: readonly [number, number][];
}

export interface FuzzyMatchResult {
  readonly item: CommanderItem;
  readonly score: number;
  readonly ranges: readonly [number, number][];
}

export interface HighlightSegment {
  readonly text: string;
  readonly matched: boolean;
}

const NEG_INF = Number.NEGATIVE_INFINITY;
const LOOKBACK_WINDOW = 24;
const MAX_DP_CELLS = 25000;

const WORD_SEPARATORS = new Set([
  ' ',
  '-',
  '_',
  '/',
  ':',
  '.',
  '(',
  '[',
]);

function isAsciiUppercase(ch: string): boolean {
  return ch >= 'A' && ch <= 'Z';
}

function isAsciiLowercase(ch: string): boolean {
  return ch >= 'a' && ch <= 'z';
}

function boundaryBonus(target: string, j: number): number {
  if (j === 0) {
    return 0.35;
  }
  const prev = target[j - 1] ?? '';
  if (WORD_SEPARATORS.has(prev)) {
    return 0.25;
  }
  const current = target[j] ?? '';
  if (isAsciiUppercase(current) && isAsciiLowercase(prev)) {
    return 0.2;
  }
  return 0;
}

function indicesToRanges(indices: readonly number[]): readonly [number, number][] {
  if (indices.length === 0) {
    return [];
  }
  const ranges: [number, number][] = [];
  let start = indices[0]!;
  let prev = start;
  for (let i = 1; i < indices.length; i++) {
    const idx = indices[i]!;
    if (idx === prev + 1) {
      prev = idx;
    } else {
      ranges.push([start, prev + 1]);
      start = idx;
      prev = idx;
    }
  }
  ranges.push([start, prev + 1]);
  return ranges;
}

function finalizeScore(
  bestEndScore: number,
  queryLength: number,
  targetLength: number,
): number {
  const density = 0.15 * (queryLength / targetLength);
  const exactBonus = queryLength === targetLength ? 0.5 : 0;
  return bestEndScore + density + exactBonus;
}

function fuzzyScoreGreedy(
  q: string,
  t: string,
  target: string,
): FuzzyScoreResult {
  const positions = new Map<string, number[]>();
  for (let j = 0; j < t.length; j++) {
    const ch = t[j]!;
    const list = positions.get(ch);
    if (list === undefined) {
      positions.set(ch, [j]);
    } else {
      list.push(j);
    }
  }

  const firstPositions = positions.get(q[0]!) ?? [];
  let bestScore = NEG_INF;
  let bestIndices: number[] | undefined;

  for (const start of firstPositions) {
    const indices: number[] = [start];
    let prev = start;
    let valid = true;

    for (let i = 1; i < q.length; i++) {
      const candidates = positions.get(q[i]!);
      if (candidates === undefined) {
        valid = false;
        break;
      }
      let lo = 0;
      let hi = candidates.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (candidates[mid]! <= prev) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      const next = candidates[lo];
      if (next === undefined) {
        valid = false;
        break;
      }
      indices.push(next);
      prev = next;
    }

    if (!valid) {
      continue;
    }

    let score =
      1 + boundaryBonus(target, start) + 0.05 / (start + 1);
    for (let i = 1; i < indices.length; i++) {
      const j = indices[i]!;
      const k = indices[i - 1]!;
      score += 2 ** -(j - k - 1) + boundaryBonus(target, j);
    }
    score = finalizeScore(score, q.length, target.length);

    if (score > bestScore) {
      bestScore = score;
      bestIndices = indices;
    }
  }

  if (bestIndices === undefined) {
    return { score: 0, ranges: [] };
  }
  return { score: bestScore, ranges: indicesToRanges(bestIndices) };
}

export function fuzzyScore(query: string, target: string): FuzzyScoreResult {
  const q = query.trim().toLowerCase();
  if (q.length === 0) {
    return { score: 1, ranges: [] };
  }
  if (target.length === 0 || q.length > target.length) {
    return { score: 0, ranges: [] };
  }

  const rawLower = target.toLowerCase();
  const t =
    rawLower.length === target.length
      ? rawLower
      : Array.from(target, (ch) => ch.toLowerCase()[0] ?? ch).join('');
  if (t.length === 0 || q.length > t.length) {
    return { score: 0, ranges: [] };
  }

  // O(n) subsequence feasibility check before allocating DP state.
  let queryIndex = 0;
  for (let j = 0; j < t.length && queryIndex < q.length; j++) {
    if (t[j] === q[queryIndex]) {
      queryIndex++;
    }
  }
  if (queryIndex < q.length) {
    return { score: 0, ranges: [] };
  }

  if (q.length * target.length > MAX_DP_CELLS) {
    return fuzzyScoreGreedy(q, t, target);
  }

  const m = q.length;
  const n = t.length;
  const parents = new Int32Array(m * n);
  parents.fill(-1);

  let prevRow = new Float64Array(n);
  prevRow.fill(NEG_INF);

  const firstChar = q[0]!;
  for (let j = 0; j < n; j++) {
    if (t[j] === firstChar) {
      prevRow[j] = 1 + boundaryBonus(target, j) + 0.05 / (j + 1);
    }
  }

  for (let i = 1; i < m; i++) {
    const row = new Float64Array(n);
    row.fill(NEG_INF);
    const queryChar = q[i]!;
    let farBest = NEG_INF;
    let farBestIdx = -1;

    for (let j = 0; j < n; j++) {
      const farCandidateIdx = j - LOOKBACK_WINDOW - 1;
      if (farCandidateIdx >= 0) {
        const farValue = prevRow[farCandidateIdx]!;
        if (farValue > farBest) {
          farBest = farValue;
          farBestIdx = farCandidateIdx;
        }
      }

      if (t[j] !== queryChar) {
        continue;
      }

      let best = NEG_INF;
      let bestK = -1;
      const windowStart = Math.max(0, j - LOOKBACK_WINDOW);
      for (let k = windowStart; k < j; k++) {
        const prevValue = prevRow[k]!;
        if (prevValue === NEG_INF) {
          continue;
        }
        const candidate = prevValue + 2 ** -(j - k - 1);
        if (candidate > best) {
          best = candidate;
          bestK = k;
        }
      }

      if (farBestIdx >= 0 && farBest !== NEG_INF) {
        const farCandidate =
          farBest + 2 ** -(j - farBestIdx - 1);
        if (farCandidate > best) {
          best = farCandidate;
          bestK = farBestIdx;
        }
      }

      if (bestK >= 0) {
        row[j] = best + boundaryBonus(target, j);
        parents[i * n + j] = bestK;
      }
    }

    prevRow = row;
  }

  let bestEndScore = NEG_INF;
  let bestEndIdx = -1;
  for (let j = 0; j < n; j++) {
    const value = prevRow[j]!;
    if (value > bestEndScore) {
      bestEndScore = value;
      bestEndIdx = j;
    }
  }
  if (bestEndIdx < 0 || bestEndScore === NEG_INF) {
    return { score: 0, ranges: [] };
  }

  const indices = new Array<number>(m);
  let current = bestEndIdx;
  indices[m - 1] = current;
  for (let i = m - 1; i > 0; i--) {
    const parent = parents[i * n + current] ?? -1;
    if (parent < 0) {
      return { score: 0, ranges: [] };
    }
    current = parent;
    indices[i - 1] = current;
  }

  const score = finalizeScore(bestEndScore, m, target.length);
  return { score, ranges: indicesToRanges(indices) };
}

function mergeRanges(
  ranges: readonly (readonly [number, number])[],
): [number, number][] {
  const normalized: [number, number][] = [];
  for (const range of ranges) {
    const start = range[0];
    const end = range[1];
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      continue;
    }
    const s = Math.floor(start);
    const e = Math.floor(end);
    if (e <= s) {
      continue;
    }
    normalized.push([s, e]);
  }
  normalized.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged: [number, number][] = [];
  for (const range of normalized) {
    const last = merged[merged.length - 1];
    if (last === undefined || range[0] > last[1]) {
      merged.push([range[0], range[1]]);
    } else if (range[1] > last[1]) {
      last[1] = range[1];
    }
  }
  return merged;
}

interface InternalMatch {
  readonly item: CommanderItem;
  readonly score: number;
  readonly ranges: readonly [number, number][];
  readonly index: number;
}

export function filterCommanderItems(
  items: readonly CommanderItem[],
  query: string,
): FuzzyMatchResult[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return items.map((item) => ({ item, score: 1, ranges: [] }));
  }

  const tokens = trimmed.split(/\s+/).filter((token) => token.length > 0);
  const matches: InternalMatch[] = [];

  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    const labelMatch = fuzzyScore(trimmed, item.label);
    const categoryMatch = item.category
      ? fuzzyScore(trimmed, item.category)
      : { score: 0, ranges: [] as readonly [number, number][] };

    let bestKeywordScore = 0;
    if (item.keywords !== undefined) {
      for (const keyword of item.keywords) {
        const keywordMatch = fuzzyScore(trimmed, keyword);
        if (keywordMatch.score > bestKeywordScore) {
          bestKeywordScore = keywordMatch.score;
        }
      }
    }

    let bestScore = labelMatch.score;
    const categoryScore = categoryMatch.score * 0.72;
    const keywordScore = bestKeywordScore * 0.65;
    if (categoryScore > bestScore) {
      bestScore = categoryScore;
    }
    if (keywordScore > bestScore) {
      bestScore = keywordScore;
    }

    let ranges: readonly [number, number][] =
      labelMatch.score > 0 ? labelMatch.ranges : [];

    if (tokens.length > 1) {
      let allTokensMatched = true;
      let sumOfBestTokenScores = 0;
      const labelTokenRanges: Array<readonly [number, number]> = [];

      for (const token of tokens) {
        let tokenBest = 0;

        const tokenLabelMatch = fuzzyScore(token, item.label);
        if (tokenLabelMatch.score > 0) {
          if (tokenLabelMatch.score > tokenBest) {
            tokenBest = tokenLabelMatch.score;
          }
          labelTokenRanges.push(...tokenLabelMatch.ranges);
        }

        if (item.category) {
          const tokenCategoryMatch = fuzzyScore(token, item.category);
          if (tokenCategoryMatch.score > 0) {
            const weighted = tokenCategoryMatch.score * 0.72;
            if (weighted > tokenBest) {
              tokenBest = weighted;
            }
          }
        }

        if (item.keywords !== undefined) {
          for (const keyword of item.keywords) {
            const tokenKeywordMatch = fuzzyScore(token, keyword);
            if (tokenKeywordMatch.score > 0) {
              const weighted = tokenKeywordMatch.score * 0.65;
              if (weighted > tokenBest) {
                tokenBest = weighted;
              }
            }
          }
        }

        if (tokenBest <= 0) {
          allTokensMatched = false;
          break;
        }
        sumOfBestTokenScores += tokenBest;
      }

      if (allTokensMatched) {
        const multiScore =
          0.85 * (sumOfBestTokenScores / tokens.length);
        if (multiScore > bestScore) {
          bestScore = multiScore;
        }
        if (ranges.length === 0 && labelTokenRanges.length > 0) {
          ranges = mergeRanges(labelTokenRanges);
        }
      }
    }

    if (bestScore <= 0) {
      continue;
    }

    matches.push({ item, score: bestScore, ranges, index });
  }

  matches.sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) <= 1e-9) {
      return a.index - b.index;
    }
    return scoreDiff;
  });

  return matches.map(({ item, score, ranges }) => ({
    item,
    score,
    ranges,
  }));
}

export function splitHighlightSegments(
  text: string,
  ranges: readonly [number, number][],
): HighlightSegment[] {
  if (text.length === 0) {
    return [];
  }

  const length = text.length;
  const clamped: Array<readonly [number, number]> = [];
  for (const range of ranges) {
    const start = range[0];
    const end = range[1];
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      continue;
    }
    const s = Math.max(0, Math.min(length, start));
    const e = Math.max(0, Math.min(length, end));
    if (e <= s) {
      continue;
    }
    clamped.push([s, e]);
  }

  const merged = mergeRanges(clamped);
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const range of merged) {
    const start = range[0];
    const end = range[1];
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), matched: false });
    }
    segments.push({ text: text.slice(start, end), matched: true });
    cursor = end;
  }

  if (cursor < length) {
    segments.push({ text: text.slice(cursor, length), matched: false });
  }

  return segments;
}
