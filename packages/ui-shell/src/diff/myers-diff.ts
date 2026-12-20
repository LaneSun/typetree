// Pure, dependency-free Myers O(ND) line and inline diff engine.

export type DiffLineKind = 'context' | 'add' | 'del';

export interface InlineDiffSpan {
  readonly text: string;
  readonly changed: boolean;
}

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly spans?: readonly InlineDiffSpan[];
}

export interface DiffHunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: readonly DiffLine[];
}

export interface LineDiffResult {
  readonly lines: readonly DiffLine[];
  readonly additions: number;
  readonly deletions: number;
  readonly unchanged: number;
  readonly equal: boolean;
}

interface EditOp {
  readonly kind: DiffLineKind;
  readonly text: string;
}

// ---------------------------------------------------------------------------
// Core Myers O(ND) shortest edit script
// ---------------------------------------------------------------------------

function myersOps(
  a: readonly string[],
  b: readonly string[],
  maxD: number,
): EditOp[] | null {
  const n = a.length;
  const m = b.length;

  if (n === 0 && m === 0) return [];
  if (n === 0) return b.map((text) => ({ kind: 'add' as const, text }));
  if (m === 0) return a.map((text) => ({ kind: 'del' as const, text }));

  const total = n + m;
  const limit = Math.min(total, Math.max(0, Math.floor(maxD)));
  const offset = limit + 1;
  const size = 2 * offset + 1;
  const v = new Int32Array(size);
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0))) {
        x = v[offset + k + 1] ?? 0;
      } else {
        x = (v[offset + k - 1] ?? 0) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x === n && y === m) {
        foundD = d;
        break;
      }
    }
    trace.push(v.slice());
    if (foundD !== -1) break;
  }

  if (foundD === -1) return null;

  const reversed: EditOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d - 1];
    if (!prevV) return null;
    const k = x - y;
    let prevK: number;
    if (
      k === -d ||
      (k !== d &&
        (prevV[offset + k - 1] ?? 0) < (prevV[offset + k + 1] ?? 0))
    ) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[offset + prevK] ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      reversed.push({ kind: 'context', text: a[x - 1] ?? '' });
      x--;
      y--;
    }

    if (prevK === k + 1) {
      reversed.push({ kind: 'add', text: b[y - 1] ?? '' });
      y--;
    } else {
      reversed.push({ kind: 'del', text: a[x - 1] ?? '' });
      x--;
    }
  }

  // Remaining snake before the first edit (d === 0).
  while (x > 0 && y > 0) {
    reversed.push({ kind: 'context', text: a[x - 1] ?? '' });
    x--;
    y--;
  }
  while (x > 0) {
    reversed.push({ kind: 'del', text: a[x - 1] ?? '' });
    x--;
  }
  while (y > 0) {
    reversed.push({ kind: 'add', text: b[y - 1] ?? '' });
    y--;
  }

  reversed.reverse();
  return reversed;
}

// ---------------------------------------------------------------------------
// Inline character diff
// ---------------------------------------------------------------------------

interface InlineSpans {
  readonly oldSpans: readonly InlineDiffSpan[];
  readonly newSpans: readonly InlineDiffSpan[];
}

function appendSpan(
  spans: InlineDiffSpan[],
  text: string,
  changed: boolean,
): void {
  if (text.length === 0) return;
  const last = spans[spans.length - 1];
  if (last && last.changed === changed) {
    spans[spans.length - 1] = { text: last.text + text, changed };
  } else {
    spans.push({ text, changed });
  }
}

function computeInlineSpans(oldText: string, newText: string): InlineSpans {
  const oldLen = oldText.length;
  const newLen = newText.length;
  const minLen = Math.min(oldLen, newLen);

  let prefix = 0;
  while (
    prefix < minLen &&
    oldText.charAt(prefix) === newText.charAt(prefix)
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText.charAt(oldLen - 1 - suffix) === newText.charAt(newLen - 1 - suffix)
  ) {
    suffix++;
  }

  const prefixText = oldText.slice(0, prefix);
  const suffixText = oldText.slice(oldLen - suffix);
  const oldMid = oldText.slice(prefix, oldLen - suffix);
  const newMid = newText.slice(prefix, newLen - suffix);

  let ops = myersOps(oldMid.split(''), newMid.split(''), 256);
  if (ops === null) {
    const fallback: EditOp[] = [];
    for (const ch of oldMid.split('')) {
      fallback.push({ kind: 'del', text: ch });
    }
    for (const ch of newMid.split('')) {
      fallback.push({ kind: 'add', text: ch });
    }
    ops = fallback;
  }

  const oldSpans: InlineDiffSpan[] = [];
  const newSpans: InlineDiffSpan[] = [];

  if (prefixText.length > 0) {
    appendSpan(oldSpans, prefixText, false);
    appendSpan(newSpans, prefixText, false);
  }

  for (const op of ops) {
    if (op.kind === 'context') {
      appendSpan(oldSpans, op.text, false);
      appendSpan(newSpans, op.text, false);
    } else if (op.kind === 'del') {
      appendSpan(oldSpans, op.text, true);
    } else {
      appendSpan(newSpans, op.text, true);
    }
  }

  if (suffixText.length > 0) {
    appendSpan(oldSpans, suffixText, false);
    appendSpan(newSpans, suffixText, false);
  }

  return { oldSpans, newSpans };
}

// ---------------------------------------------------------------------------
// Line diff
// ---------------------------------------------------------------------------

function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

function applyInlineSpans(lines: DiffLine[]): void {
  const length = lines.length;
  let i = 0;

  while (i < length) {
    const first = lines[i];
    if (!first) break;
    if (first.kind === 'context') {
      i++;
      continue;
    }

    const start = i;
    let end = i;
    while (end < length) {
      const current = lines[end];
      if (!current || current.kind === 'context') break;
      end++;
    }

    const delIndices: number[] = [];
    const addIndices: number[] = [];
    for (let j = start; j < end; j++) {
      const line = lines[j];
      if (!line) continue;
      if (line.kind === 'del') delIndices.push(j);
      else if (line.kind === 'add') addIndices.push(j);
    }

    const pairCount = Math.min(delIndices.length, addIndices.length);
    for (let k = 0; k < pairCount; k++) {
      const delIndex = delIndices[k];
      const addIndex = addIndices[k];
      if (delIndex === undefined || addIndex === undefined) continue;
      const delLine = lines[delIndex];
      const addLine = lines[addIndex];
      if (!delLine || !addLine) continue;
      const { oldSpans, newSpans } = computeInlineSpans(delLine.text, addLine.text);
      lines[delIndex] = { ...delLine, spans: oldSpans };
      lines[addIndex] = { ...addLine, spans: newSpans };
    }

    i = end;
  }
}

export function computeLineDiff(before: string, after: string): LineDiffResult {
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const oldLen = oldLines.length;
  const newLen = newLines.length;

  let prefix = 0;
  while (
    prefix < oldLen &&
    prefix < newLen &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldLen - prefix &&
    suffix < newLen - prefix &&
    oldLines[oldLen - 1 - suffix] === newLines[newLen - 1 - suffix]
  ) {
    suffix++;
  }

  const oldMid = oldLines.slice(prefix, oldLen - suffix);
  const newMid = newLines.slice(prefix, newLen - suffix);

  let middleOps: EditOp[];
  if (oldMid.length === 0 && newMid.length === 0) {
    middleOps = [];
  } else if (oldMid.length === 0) {
    middleOps = newMid.map((text) => ({ kind: 'add' as const, text }));
  } else if (newMid.length === 0) {
    middleOps = oldMid.map((text) => ({ kind: 'del' as const, text }));
  } else {
    const computed = myersOps(oldMid, newMid, 2000);
    if (computed !== null) {
      middleOps = computed;
    } else {
      middleOps = [];
      for (const text of oldMid) middleOps.push({ kind: 'del', text });
      for (const text of newMid) middleOps.push({ kind: 'add', text });
    }
  }

  const allOps: EditOp[] = [];
  for (let i = 0; i < prefix; i++) {
    const text = oldLines[i];
    if (text !== undefined) allOps.push({ kind: 'context', text });
  }
  for (const op of middleOps) allOps.push(op);
  for (let i = 0; i < suffix; i++) {
    const text = oldLines[oldLen - suffix + i];
    if (text !== undefined) allOps.push({ kind: 'context', text });
  }

  const lines: DiffLine[] = [];
  let oldNo = 1;
  let newNo = 1;
  let additions = 0;
  let deletions = 0;
  let unchanged = 0;

  for (const op of allOps) {
    if (op.kind === 'context') {
      lines.push({
        kind: 'context',
        text: op.text,
        oldLine: oldNo,
        newLine: newNo,
      });
      oldNo++;
      newNo++;
      unchanged++;
    } else if (op.kind === 'del') {
      lines.push({
        kind: 'del',
        text: op.text,
        oldLine: oldNo,
        newLine: null,
      });
      oldNo++;
      deletions++;
    } else {
      lines.push({
        kind: 'add',
        text: op.text,
        oldLine: null,
        newLine: newNo,
      });
      newNo++;
      additions++;
    }
  }

  applyInlineSpans(lines);

  return {
    lines,
    additions,
    deletions,
    unchanged,
    equal: additions === 0 && deletions === 0,
  };
}

// ---------------------------------------------------------------------------
// Hunk grouping & unified patch
// ---------------------------------------------------------------------------

export function groupDiffHunks(
  diff: LineDiffResult | readonly DiffLine[],
  contextLines = 3,
): readonly DiffHunk[] {
  const lines: readonly DiffLine[] = Array.isArray(diff)
    ? (diff as readonly DiffLine[])
    : (diff as LineDiffResult).lines;

  const context = Number.isFinite(contextLines)
    ? Math.max(0, Math.floor(contextLines))
    : 3;
  const length = lines.length;
  if (length === 0) return [];

  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < length; i++) {
    const line = lines[i];
    if (!line || line.kind === 'context') continue;
    const start = Math.max(0, i - context);
    const end = Math.min(length - 1, i + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      if (end > last.end) last.end = end;
    } else {
      ranges.push({ start, end });
    }
  }

  if (ranges.length === 0) return [];

  const oldBefore = new Int32Array(length + 1);
  const newBefore = new Int32Array(length + 1);
  for (let i = 0; i < length; i++) {
    const line = lines[i];
    oldBefore[i + 1] = (oldBefore[i] ?? 0) + (line && line.oldLine !== null ? 1 : 0);
    newBefore[i + 1] = (newBefore[i] ?? 0) + (line && line.newLine !== null ? 1 : 0);
  }

  const hunks: DiffHunk[] = [];
  for (const range of ranges) {
    const hunkLines = lines.slice(range.start, range.end + 1);
    let oldCount = 0;
    let newCount = 0;
    let firstOldLine: number | null = null;
    let firstNewLine: number | null = null;

    for (const line of hunkLines) {
      if (line.oldLine !== null) {
        oldCount++;
        if (firstOldLine === null) firstOldLine = line.oldLine;
      }
      if (line.newLine !== null) {
        newCount++;
        if (firstNewLine === null) firstNewLine = line.newLine;
      }
    }

    const oldStart = firstOldLine !== null ? firstOldLine : (oldBefore[range.start] ?? 0);
    const newStart = firstNewLine !== null ? firstNewLine : (newBefore[range.start] ?? 0);

    hunks.push({
      oldStart,
      oldCount,
      newStart,
      newCount,
      lines: hunkLines,
    });
  }

  return hunks;
}

export function formatUnifiedPatch(
  before: string,
  after: string,
  fileName = 'document',
  contextLines = 3,
): string {
  const diff = computeLineDiff(before, after);
  if (diff.equal) return '';

  const hunks = groupDiffHunks(diff, contextLines);
  let output = `--- a/${fileName}\n+++ b/${fileName}\n`;

  for (const hunk of hunks) {
    output += `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@\n`;
    for (const line of hunk.lines) {
      const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
      output += `${prefix}${line.text}\n`;
    }
  }

  return output;
}
