import { describe, expect, it, vi } from 'vitest';
import { FocusLayer, FocusStack, type FocusKeyEvent } from '@typetree/core';
import type { CommanderItem } from '../src/contracts.js';
import {
  filterCommanderItems,
  fuzzyScore,
  splitHighlightSegments,
} from '../src/overlays/fuzzy.js';
import {
  bindGlobalKeyboardToFocusStack,
  isEditableEventTarget,
  isTextInputFocused,
} from '../src/overlays/focus-bridge.js';

function assertValidRanges(
  text: string,
  ranges: readonly [number, number][],
): void {
  let previousEnd = 0;
  for (const range of ranges) {
    const start = range[0];
    const end = range[1];
    expect(Number.isInteger(start)).toBe(true);
    expect(Number.isInteger(end)).toBe(true);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(start).toBeLessThan(end);
    expect(end).toBeLessThanOrEqual(text.length);
    expect(start).toBeGreaterThanOrEqual(previousEnd);
    previousEnd = end;
  }
}

function matchedText(
  text: string,
  ranges: readonly [number, number][],
): string {
  return ranges.map(([start, end]) => text.slice(start, end)).join('');
}

describe('fuzzyScore', () => {
  it('returns score 1 with no ranges for empty or whitespace queries', () => {
    expect(fuzzyScore('', 'Anything')).toEqual({ score: 1, ranges: [] });
    expect(fuzzyScore('   \t\n ', 'Anything')).toEqual({
      score: 1,
      ranges: [],
    });
    expect(fuzzyScore('', '')).toEqual({ score: 1, ranges: [] });
  });

  it('returns score 0 with no ranges for non-matches or empty target', () => {
    expect(fuzzyScore('zzz', 'abc')).toEqual({ score: 0, ranges: [] });
    expect(fuzzyScore('abc', '')).toEqual({ score: 0, ranges: [] });
    expect(fuzzyScore('abcd', 'abc')).toEqual({ score: 0, ranges: [] });
    expect(fuzzyScore('acb', 'abc')).toEqual({ score: 0, ranges: [] });
  });

  it('ranks contiguous matches strictly above scattered matches', () => {
    const contiguous = fuzzyScore('str', 'String');
    const spread = fuzzyScore('str', 'Set Tree Root');
    const scattered = fuzzyScore('str', 'a_s_x_t_x_r');

    expect(contiguous.score).toBeGreaterThan(spread.score);
    expect(spread.score).toBeGreaterThan(scattered.score);
    expect(contiguous.ranges).toEqual([[0, 3]]);
    expect(scattered.score).toBeGreaterThan(0);
    assertValidRanges('String', contiguous.ranges);
    assertValidRanges('Set Tree Root', spread.ranges);
    assertValidRanges('a_s_x_t_x_r', scattered.ranges);
  });

  it('selects the globally optimal occurrence instead of the earliest', () => {
    const result = fuzzyScore('ab', 'a___ab');
    expect(result.score).toBeGreaterThan(0);
    expect(result.ranges).toEqual([[4, 6]]);
    assertValidRanges('a___ab', result.ranges);
  });

  it('prefers prefix and exact matches', () => {
    expect(fuzzyScore('map', 'Map').score).toBeGreaterThan(
      fuzzyScore('map', 'Map Entry').score,
    );
    expect(fuzzyScore('add', 'Add Node').score).toBeGreaterThan(
      fuzzyScore('add', 'Pad Add').score,
    );
  });

  it('is case-insensitive and produces valid merged half-open ranges', () => {
    const cases: Array<[string, string]> = [
      ['str', 'String'],
      ['node', 'Node Inspector'],
      ['ab', 'a___ab'],
      ['xyz', 'Xylophone Zephyr Yellow'],
      ['ins', 'Node Inspector'],
    ];

    for (const [query, target] of cases) {
      const result = fuzzyScore(query, target);
      expect(result.score).toBeGreaterThan(0);
      assertValidRanges(target, result.ranges);
      expect(matchedText(target, result.ranges).toLowerCase()).toBe(
        query.toLowerCase(),
      );
    }
  });

  it('matches Unicode and CJK text', () => {
    const result = fuzzyScore('新增', '新增子节点');
    expect(result.score).toBeGreaterThan(0);
    expect(result.ranges).toEqual([[0, 2]]);
    assertValidRanges('新增子节点', result.ranges);

    const spaced = fuzzyScore('节点', '新增子节点');
    expect(spaced.score).toBeGreaterThan(0);
    expect(spaced.ranges).toEqual([[3, 5]]);
    assertValidRanges('新增子节点', spaced.ranges);
  });

  it('keeps ranges within target bounds for expanding lowercase Unicode and large greedy fallback', () => {
    // Turkish U+0130 ('İ') expands to length 2 under String.prototype.toLowerCase().
    const expandingTarget = 'İnspect Node';
    const expandingMatch = fuzzyScore('node', expandingTarget);
    expect(expandingMatch.score).toBeGreaterThan(0);
    assertValidRanges(expandingTarget, expandingMatch.ranges);
    expect(matchedText(expandingTarget, expandingMatch.ranges).toLowerCase()).toBe('node');

    // Trigger MAX_DP_CELLS (25000) fallback cleanly without throwing or invalid ranges.
    const largeQuery = 'abcde'.repeat(12); // length 60
    const largeTarget = `${'x'.repeat(500)}${largeQuery}${'y'.repeat(100)}`; // 60 * 660 > 25000
    const largeMatch = fuzzyScore(largeQuery, largeTarget);
    expect(largeMatch.score).toBeGreaterThan(0);
    expect(largeMatch.ranges).toEqual([[500, 560]]);
    assertValidRanges(largeTarget, largeMatch.ranges);
  });
});

describe('filterCommanderItems', () => {
  const items: readonly CommanderItem[] = [
    {
      id: 'label-node',
      label: 'Node Inspector',
      category: 'Panel',
      keywords: ['tree'],
    },
    { id: 'category-node', label: 'Alpha', category: 'Node' },
    { id: 'keyword-node', label: 'Beta', keywords: ['node'] },
    { id: 'mixed-object', label: 'Object', category: 'Node' },
  ];

  it('preserves all items in original order for empty or whitespace query', () => {
    const empty = filterCommanderItems(items, '');
    expect(empty.map((entry) => entry.item.id)).toEqual(
      items.map((item) => item.id),
    );
    expect(empty.every((entry) => entry.score === 1)).toBe(true);
    expect(empty.every((entry) => entry.ranges.length === 0)).toBe(true);

    const whitespace = filterCommanderItems(items, '   ');
    expect(whitespace.map((entry) => entry.item.id)).toEqual(
      items.map((item) => item.id),
    );
  });

  it('matches label, category, and keywords fields', () => {
    const labelResults = filterCommanderItems(items, 'inspector');
    expect(labelResults.map((entry) => entry.item.id)).toEqual(['label-node']);

    const categoryResults = filterCommanderItems(items, 'node');
    const ids = categoryResults.map((entry) => entry.item.id);
    expect(ids).toContain('label-node');
    expect(ids).toContain('category-node');
    expect(ids).toContain('keyword-node');
    expect(ids).toContain('mixed-object');

    const keywordResults = filterCommanderItems(items, 'tree');
    expect(keywordResults.map((entry) => entry.item.id)).toEqual(['label-node']);
  });

  it('ranks label matches above category-only and keyword-only matches', () => {
    const results = filterCommanderItems(items, 'node');
    const byId = new Map(
      results.map((entry) => [entry.item.id, entry.score] as const),
    );

    const labelScore = byId.get('label-node');
    const categoryScore = byId.get('category-node');
    const keywordScore = byId.get('keyword-node');
    expect(labelScore).toBeDefined();
    expect(categoryScore).toBeDefined();
    expect(keywordScore).toBeDefined();
    expect(labelScore as number).toBeGreaterThan(categoryScore as number);
    expect(categoryScore as number).toBeGreaterThan(keywordScore as number);
    expect(results[0]?.item.id).toBe('label-node');
  });

  it('supports multi-token cross-field queries', () => {
    const results = filterCommanderItems(items, 'node obj');
    expect(results.map((entry) => entry.item.id)).toEqual(['mixed-object']);
    const match = results[0];
    expect(match).toBeDefined();
    expect(match!.score).toBeGreaterThan(0);
    expect(match!.ranges).toEqual([[0, 3]]);
    expect(
      splitHighlightSegments(match!.item.label, match!.ranges)
        .map((segment) => segment.text)
        .join(''),
    ).toBe(match!.item.label);
  });

  it('returns accurate label ranges for UI highlighting', () => {
    const results = filterCommanderItems(items, 'insp');
    expect(results).toHaveLength(1);
    const match = results[0]!;
    expect(match.item.id).toBe('label-node');
    expect(match.ranges).toEqual([[5, 9]]);
    assertValidRanges(match.item.label, match.ranges);

    const segments = splitHighlightSegments(match.item.label, match.ranges);
    expect(segments.map((segment) => segment.text).join('')).toBe(
      match.item.label,
    );
    expect(
      segments
        .filter((segment) => segment.matched)
        .map((segment) => segment.text)
        .join('')
        .toLowerCase(),
    ).toBe('insp');
  });

  it('merges multi-token label ranges when highlighting', () => {
    const results = filterCommanderItems(items, 'ins node');
    expect(results).toHaveLength(1);
    const match = results[0]!;
    expect(match.item.id).toBe('label-node');
    expect(match.ranges).toEqual([
      [0, 4],
      [5, 8],
    ]);
    assertValidRanges(match.item.label, match.ranges);

    const segments = splitHighlightSegments(match.item.label, match.ranges);
    expect(segments.map((segment) => segment.text).join('')).toBe(
      match.item.label,
    );
    expect(
      segments
        .filter((segment) => segment.matched)
        .map((segment) => segment.text)
        .join(' '),
    ).toBe('Node Ins');
  });

  it('excludes non-matching items', () => {
    const results = filterCommanderItems(items, 'zzzznothing');
    expect(results).toEqual([]);
  });
});

describe('splitHighlightSegments', () => {
  it('returns an empty array for empty text', () => {
    expect(splitHighlightSegments('', [])).toEqual([]);
    expect(splitHighlightSegments('', [[0, 1]])).toEqual([]);
  });

  it('returns a single unmatched segment when there are no ranges', () => {
    expect(splitHighlightSegments('hello', [])).toEqual([
      { text: 'hello', matched: false },
    ]);
  });

  it('splits text into alternating matched and unmatched segments', () => {
    const segments = splitHighlightSegments('abcdefg', [
      [0, 3],
      [5, 7],
    ]);
    expect(segments).toEqual([
      { text: 'abc', matched: true },
      { text: 'de', matched: false },
      { text: 'fg', matched: true },
    ]);
  });

  it('handles unsorted, overlapping, adjacent, and out-of-bounds ranges', () => {
    expect(
      splitHighlightSegments('abcdef', [
        [4, 10],
        [2, 2],
        [1, 3],
        [-2, 1],
      ]),
    ).toEqual([
      { text: 'abc', matched: true },
      { text: 'd', matched: false },
      { text: 'ef', matched: true },
    ]);

    expect(
      splitHighlightSegments('abcdef', [
        [2, 5],
        [1, 4],
      ]),
    ).toEqual([
      { text: 'a', matched: false },
      { text: 'bcde', matched: true },
      { text: 'f', matched: false },
    ]);
  });
});

interface SyntheticKeyInit {
  readonly key?: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

interface SyntheticKeyEvent {
  readonly event: Event;
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
}

function createKeyboardEvent(init: SyntheticKeyInit): SyntheticKeyEvent {
  const event = new Event('keydown', { cancelable: true });
  Object.assign(event, init);

  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  Object.defineProperty(event, 'preventDefault', {
    value: preventDefault,
    configurable: true,
  });
  Object.defineProperty(event, 'stopPropagation', {
    value: stopPropagation,
    configurable: true,
  });

  // Node's native stopImmediatePropagation() delegates to this.stopPropagation().
  // Temporarily shield the spy so both calls are counted exactly once each.
  const nativeStopImmediatePropagation =
    Event.prototype.stopImmediatePropagation;
  const stopImmediatePropagation = vi.fn(() => {
    const savedStopPropagation = event.stopPropagation;
    Object.defineProperty(event, 'stopPropagation', {
      value: () => {},
      configurable: true,
    });
    try {
      nativeStopImmediatePropagation.call(event);
    } finally {
      Object.defineProperty(event, 'stopPropagation', {
        value: savedStopPropagation,
        configurable: true,
      });
    }
  });
  Object.defineProperty(event, 'stopImmediatePropagation', {
    value: stopImmediatePropagation,
    configurable: true,
  });

  return { event, preventDefault, stopPropagation };
}

interface MockShadowRoot {
  readonly activeElement?: MockDomNode | null;
}

interface MockDomNode {
  readonly tagName?: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
  readonly shadowRoot?: MockShadowRoot | null;
  readonly parentNode?: MockDomNode | null;
  readonly host?: MockDomNode | null;
  getAttribute(name: string): string | null;
}

interface MockDomNodeOptions {
  readonly tagName?: string;
  readonly type?: string;
  readonly attributes?: Readonly<Record<string, string>>;
  readonly isContentEditable?: boolean;
  readonly shadowRoot?: MockShadowRoot | null;
  readonly parentNode?: MockDomNode | null;
  readonly host?: MockDomNode | null;
}

function createMockDomNode(options: MockDomNodeOptions = {}): MockDomNode {
  const attributes = options.attributes ?? {};
  return {
    tagName: options.tagName?.toUpperCase(),
    type: options.type,
    isContentEditable: options.isContentEditable,
    shadowRoot: options.shadowRoot ?? null,
    parentNode: options.parentNode ?? null,
    host: options.host ?? null,
    getAttribute(name: string): string | null {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]!
        : null;
    },
  };
}

function createKeyboardEventForTarget(
  init: SyntheticKeyInit,
  target?: unknown,
  composedPath?: readonly unknown[],
): SyntheticKeyEvent {
  const result = createKeyboardEvent(init);
  if (target !== undefined) {
    Object.defineProperty(result.event, 'target', {
      value: target,
      configurable: true,
    });
  }
  if (composedPath !== undefined) {
    Object.defineProperty(result.event, 'composedPath', {
      value: () => [...composedPath],
      configurable: true,
    });
  }
  return result;
}

const FIREWALLED_KEYS: readonly SyntheticKeyInit[] = [
  { key: 'Backspace', code: 'Backspace' },
  { key: 'a', code: 'KeyA', ctrlKey: true },
  { key: 'w', code: 'KeyW' },
  { key: 'a', code: 'KeyA' },
  { key: 's', code: 'KeyS' },
  { key: 'd', code: 'KeyD' },
  { key: 'Escape', code: 'Escape' },
];

const ESCAPE_FOCUS_EVENT = {
  key: 'Escape',
  code: 'Escape',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
};

describe('bindGlobalKeyboardToFocusStack', () => {
  it('pops only the Overlay frame on Escape above CanvasNav and stops event flow', () => {
    const stack = new FocusStack();
    const canvasKey = vi.fn(() => false);
    const canvasCancel = vi.fn();
    const overlayKey = vi.fn((_event: FocusKeyEvent) => false);
    const overlayCancel = vi.fn();

    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey: canvasKey,
      onCancel: canvasCancel,
    });
    stack.push({
      id: 'overlay',
      layer: FocusLayer.Overlay,
      onKey: overlayKey,
      onCancel: overlayCancel,
    });
    expect(stack.activeLayer.peek()).toBe(FocusLayer.Overlay);

    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);
    const subsequentListener = vi.fn();
    target.addEventListener('keydown', subsequentListener, { capture: true });

    const { event, preventDefault, stopPropagation } = createKeyboardEvent({
      key: 'Escape',
      code: 'Escape',
    });
    target.dispatchEvent(event);

    expect(stack.size).toBe(1);
    expect(stack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(overlayKey).toHaveBeenCalledTimes(1);
    expect(overlayKey).toHaveBeenCalledWith(ESCAPE_FOCUS_EVENT);
    expect(overlayKey.mock.results[0]?.value).toBe(false);
    expect(overlayCancel).toHaveBeenCalledTimes(1);
    expect(canvasCancel).not.toHaveBeenCalled();
    expect(canvasKey).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(subsequentListener).not.toHaveBeenCalled();

    dispose();
  });

  it('lets top.onKey intercept Escape and stops propagation without popping the stack', () => {
    const stack = new FocusStack();
    const overlayKey = vi.fn((_event: FocusKeyEvent) => true);
    const overlayCancel = vi.fn();
    const canvasKey = vi.fn(() => false);

    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey: canvasKey,
    });
    stack.push({
      id: 'overlay',
      layer: FocusLayer.Overlay,
      onKey: overlayKey,
      onCancel: overlayCancel,
    });

    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);
    const subsequentListener = vi.fn();
    target.addEventListener('keydown', subsequentListener, { capture: true });

    const { event, preventDefault, stopPropagation } = createKeyboardEvent({
      key: 'Escape',
      code: 'Escape',
    });
    target.dispatchEvent(event);

    expect(overlayKey).toHaveBeenCalledTimes(1);
    expect(overlayKey).toHaveBeenCalledWith(ESCAPE_FOCUS_EVENT);
    expect(overlayKey.mock.results[0]?.value).toBe(true);
    expect(overlayCancel).not.toHaveBeenCalled();
    expect(canvasKey).not.toHaveBeenCalled();
    expect(stack.size).toBe(2);
    expect(stack.activeLayer.peek()).toBe(FocusLayer.Overlay);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(subsequentListener).not.toHaveBeenCalled();

    dispose();
  });

  it('unwinds Popover before Modal on sequential Escape presses', () => {
    const stack = new FocusStack();
    const canvasKey = vi.fn(() => false);
    const modalKey = vi.fn((_event: FocusKeyEvent) => false);
    const modalCancel = vi.fn();
    const popoverKey = vi.fn((_event: FocusKeyEvent) => false);
    const popoverCancel = vi.fn();

    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey: canvasKey,
    });
    stack.push({
      id: 'modal',
      layer: FocusLayer.Modal,
      onKey: modalKey,
      onCancel: modalCancel,
    });
    stack.push({
      id: 'popover',
      layer: FocusLayer.Popover,
      onKey: popoverKey,
      onCancel: popoverCancel,
    });
    expect(stack.activeLayer.peek()).toBe(FocusLayer.Popover);

    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);

    const first = createKeyboardEvent({ key: 'Escape', code: 'Escape' });
    target.dispatchEvent(first.event);

    expect(popoverKey).toHaveBeenCalledTimes(1);
    expect(popoverCancel).toHaveBeenCalledTimes(1);
    expect(modalKey).not.toHaveBeenCalled();
    expect(modalCancel).not.toHaveBeenCalled();
    expect(stack.size).toBe(2);
    expect(stack.activeLayer.peek()).toBe(FocusLayer.Modal);
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(first.stopPropagation).toHaveBeenCalledTimes(1);

    const second = createKeyboardEvent({ key: 'Escape', code: 'Escape' });
    target.dispatchEvent(second.event);

    expect(modalKey).toHaveBeenCalledTimes(1);
    expect(modalCancel).toHaveBeenCalledTimes(1);
    expect(canvasKey).not.toHaveBeenCalled();
    expect(stack.size).toBe(1);
    expect(stack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(second.preventDefault).toHaveBeenCalledTimes(1);
    expect(second.stopPropagation).toHaveBeenCalledTimes(1);

    dispose();
  });

  it('pops only the InlineEdit frame on Escape above CanvasNav', () => {
    const stack = new FocusStack();
    const canvasKey = vi.fn(() => false);
    const canvasCancel = vi.fn();
    const inlineKey = vi.fn(() => false);
    const inlineCancel = vi.fn();

    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey: canvasKey,
      onCancel: canvasCancel,
    });
    stack.push({
      id: 'inline',
      layer: FocusLayer.InlineEdit,
      onKey: inlineKey,
      onCancel: inlineCancel,
    });

    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);

    const { event, preventDefault, stopPropagation } = createKeyboardEvent({
      key: 'Escape',
      code: 'Escape',
    });
    target.dispatchEvent(event);

    expect(stack.size).toBe(1);
    expect(stack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(inlineKey).toHaveBeenCalledTimes(1);
    expect(inlineKey).toHaveBeenCalledWith(ESCAPE_FOCUS_EVENT);
    expect(inlineKey.mock.results[0]?.value).toBe(false);
    expect(inlineCancel).toHaveBeenCalledTimes(1);
    expect(canvasCancel).not.toHaveBeenCalled();
    expect(canvasKey).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);

    dispose();
  });

  it('routes Escape through dispatchKey when CanvasNav is active instead of auto-popping', () => {
    const stack = new FocusStack();
    const onKey = vi.fn((_event: FocusKeyEvent) => true);
    const onCancel = vi.fn();

    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey,
      onCancel,
    });

    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);

    const { event, preventDefault, stopPropagation } = createKeyboardEvent({
      key: 'Escape',
      code: 'Escape',
    });
    target.dispatchEvent(event);

    expect(stack.size).toBe(1);
    expect(stack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onKey).toHaveBeenCalledTimes(1);
    expect(onKey).toHaveBeenCalledWith({
      key: 'Escape',
      code: 'Escape',
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);

    dispose();
  });

  it('ignores events during IME composition regardless of key', () => {
    const cases: SyntheticKeyInit[] = [
      { key: 'Escape', isComposing: true },
      { key: 'Enter', isComposing: true },
      { key: 'Escape', keyCode: 229 },
      { key: 'Enter', keyCode: 229 },
      { key: 'Escape', isComposing: true, keyCode: 229 },
    ];

    for (const init of cases) {
      const stack = new FocusStack();
      const canvasKey = vi.fn(() => false);
      const overlayKey = vi.fn(() => true);
      const overlayCancel = vi.fn();

      stack.push({
        id: 'canvas',
        layer: FocusLayer.CanvasNav,
        onKey: canvasKey,
      });
      stack.push({
        id: 'overlay',
        layer: FocusLayer.Overlay,
        onKey: overlayKey,
        onCancel: overlayCancel,
      });

      const target = new EventTarget();
      const dispose = bindGlobalKeyboardToFocusStack(stack, target);
      const subsequentListener = vi.fn();
      target.addEventListener('keydown', subsequentListener, { capture: true });

      const { event, preventDefault, stopPropagation } =
        createKeyboardEvent(init);
      target.dispatchEvent(event);

      expect(stack.size).toBe(2);
      expect(stack.activeLayer.peek()).toBe(FocusLayer.Overlay);
      expect(overlayCancel).not.toHaveBeenCalled();
      expect(overlayKey).not.toHaveBeenCalled();
      expect(canvasKey).not.toHaveBeenCalled();
      expect(preventDefault).not.toHaveBeenCalled();
      expect(stopPropagation).not.toHaveBeenCalled();
      expect(subsequentListener).toHaveBeenCalledTimes(1);

      dispose();
    }
  });

  it('routes non-Escape keys through dispatchKey and honors the handled return value', () => {
    const stack = new FocusStack();
    const handledOnKey = vi.fn((_event: FocusKeyEvent) => true);
    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey: handledOnKey,
    });

    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);

    const handledEvent = createKeyboardEvent({
      key: 'k',
      code: 'KeyK',
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
    });
    target.dispatchEvent(handledEvent.event);

    expect(handledOnKey).toHaveBeenCalledTimes(1);
    expect(handledOnKey).toHaveBeenCalledWith({
      key: 'k',
      code: 'KeyK',
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
    });
    expect(handledEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(handledEvent.stopPropagation).toHaveBeenCalledTimes(1);

    stack.clear();
    const unhandledOnKey = vi.fn((_event: FocusKeyEvent) => false);
    stack.push({
      id: 'canvas-2',
      layer: FocusLayer.CanvasNav,
      onKey: unhandledOnKey,
    });

    const unhandledTarget = new EventTarget();
    const disposeUnhandled = bindGlobalKeyboardToFocusStack(
      stack,
      unhandledTarget,
    );
    const subsequentListener = vi.fn();
    unhandledTarget.addEventListener('keydown', subsequentListener, {
      capture: true,
    });

    const unhandledEvent = createKeyboardEvent({ key: 'a', code: 'KeyA' });
    unhandledTarget.dispatchEvent(unhandledEvent.event);

    expect(unhandledOnKey).toHaveBeenCalledTimes(1);
    expect(unhandledOnKey).toHaveBeenCalledWith({
      key: 'a',
      code: 'KeyA',
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    });
    expect(unhandledEvent.preventDefault).not.toHaveBeenCalled();
    expect(unhandledEvent.stopPropagation).not.toHaveBeenCalled();
    expect(subsequentListener).toHaveBeenCalledTimes(1);

    dispose();
    disposeUnhandled();
  });

  it('removes the listener cleanly with an idempotent disposer', () => {
    const stack = new FocusStack();
    const onKey = vi.fn(() => true);
    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey,
    });

    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);
    dispose();
    dispose();

    const { event, preventDefault, stopPropagation } = createKeyboardEvent({
      key: 'x',
      code: 'KeyX',
    });
    target.dispatchEvent(event);

    expect(onKey).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
  });

  it('identifies native, custom, contenteditable, and ARIA editable targets', () => {
    for (const [, editableTarget] of createEditableTargets()) {
      const { event } = createKeyboardEventForTarget(
        { key: 'a', code: 'KeyA' },
        editableTarget,
        [editableTarget],
      );
      expect(isEditableEventTarget(event)).toBe(true);
    }
  });

  it('blocks Backspace, Ctrl+A, typing, and Escape from editable targets for CanvasNav and EdgeInsert (E4 zero-leak firewall)', () => {
    for (const [label, editableTarget] of createEditableTargets()) {
      for (const layer of [FocusLayer.CanvasNav, FocusLayer.EdgeInsert]) {
        const stack = new FocusStack();
        const onKey = vi.fn((_event: FocusKeyEvent) => true);
        const onCancel = vi.fn();
        stack.push({
          id: `${label}-${layer}`,
          layer,
          onKey,
          onCancel,
        });

        const target = new EventTarget();
        const dispose = bindGlobalKeyboardToFocusStack(stack, target);
        const subsequentListener = vi.fn();
        target.addEventListener('keydown', subsequentListener, {
          capture: true,
        });

        for (const init of FIREWALLED_KEYS) {
          const { event, preventDefault, stopPropagation } =
            createKeyboardEventForTarget(init, editableTarget, [
              editableTarget,
            ]);
          target.dispatchEvent(event);
          expect(onKey).not.toHaveBeenCalled();
          expect(onCancel).not.toHaveBeenCalled();
          expect(preventDefault).not.toHaveBeenCalled();
          expect(stopPropagation).not.toHaveBeenCalled();
        }

        expect(stack.size).toBe(1);
        expect(stack.activeLayer.peek()).toBe(layer);
        expect(subsequentListener).toHaveBeenCalledTimes(
          FIREWALLED_KEYS.length,
        );
        dispose();
      }
    }
  });

  it('detects shadow DOM nested editable targets via composedPath and recursive activeElement descent', () => {
    const deepInput = createMockDomNode({ tagName: 'input', type: 'text' });
    const middleHost = createMockDomNode({
      tagName: 'div',
      shadowRoot: { activeElement: deepInput },
    });
    const outerHost = createMockDomNode({
      tagName: 'div',
      shadowRoot: { activeElement: middleHost },
    });
    const plainTarget = createMockDomNode({ tagName: 'div' });

    const pathEvent = createKeyboardEventForTarget(
      { key: 'a', code: 'KeyA' },
      plainTarget,
      [plainTarget, outerHost, deepInput],
    );
    expect(isEditableEventTarget(pathEvent.event)).toBe(true);

    const descentEvent = createKeyboardEventForTarget(
      { key: 'a', code: 'KeyA' },
      outerHost,
      [outerHost],
    );
    expect(isEditableEventTarget(descentEvent.event)).toBe(true);

    const stack = new FocusStack();
    const onKey = vi.fn((_event: FocusKeyEvent) => true);
    stack.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
      onKey,
    });
    const target = new EventTarget();
    const dispose = bindGlobalKeyboardToFocusStack(stack, target);
    const { event, preventDefault, stopPropagation } =
      createKeyboardEventForTarget(
        { key: 'Escape', code: 'Escape' },
        outerHost,
        [outerHost],
      );
    target.dispatchEvent(event);
    expect(onKey).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    dispose();
  });

  it('treats non-text input types as non-editable and lets their key events reach the focus stack', () => {
    for (const type of [
      'button',
      'submit',
      'reset',
      'checkbox',
      'radio',
    ] as const) {
      const input = createMockDomNode({ tagName: 'input', type });
      const detection = createKeyboardEventForTarget(
        { key: 'a', code: 'KeyA' },
        input,
        [input],
      );
      expect(isEditableEventTarget(detection.event)).toBe(false);

      const stack = new FocusStack();
      const onKey = vi.fn((_event: FocusKeyEvent) => false);
      stack.push({
        id: `canvas-${type}`,
        layer: FocusLayer.CanvasNav,
        onKey,
      });
      const target = new EventTarget();
      const dispose = bindGlobalKeyboardToFocusStack(stack, target);

      for (const init of FIREWALLED_KEYS) {
        const { event, preventDefault, stopPropagation } =
          createKeyboardEventForTarget(init, input, [input]);
        target.dispatchEvent(event);
        expect(preventDefault).not.toHaveBeenCalled();
        expect(stopPropagation).not.toHaveBeenCalled();
      }
      expect(onKey).toHaveBeenCalledTimes(FIREWALLED_KEYS.length);
      dispose();
    }
  });

  it('detects focused text inputs through document.activeElement and nested shadow roots', () => {
    const input = createMockDomNode({ tagName: 'input', type: 'text' });
    expect(
      isTextInputFocused({ activeElement: input } as unknown as Document),
    ).toBe(true);

    const deepInput = createMockDomNode({ tagName: 'textarea' });
    const middleHost = createMockDomNode({
      tagName: 'div',
      shadowRoot: { activeElement: deepInput },
    });
    const outerHost = createMockDomNode({
      tagName: 'div',
      shadowRoot: { activeElement: middleHost },
    });
    expect(
      isTextInputFocused({ activeElement: outerHost } as unknown as Document),
    ).toBe(true);

    const button = createMockDomNode({ tagName: 'input', type: 'button' });
    expect(
      isTextInputFocused({ activeElement: button } as unknown as Document),
    ).toBe(false);
    expect(
      isTextInputFocused({ activeElement: null } as unknown as Document),
    ).toBe(false);
  });

  it('does not let editable targets block Escape handling at InlineEdit and above', () => {
    const textarea = createMockDomNode({ tagName: 'textarea' });
    for (const layer of [
      FocusLayer.InlineEdit,
      FocusLayer.Modal,
      FocusLayer.Popover,
    ]) {
      for (const handled of [true, false]) {
        const stack = new FocusStack();
        const onKey = vi.fn((_event: FocusKeyEvent) => handled);
        const onCancel = vi.fn();
        stack.push({
          id: `frame-${layer}-${handled}`,
          layer,
          onKey,
          onCancel,
        });
        const target = new EventTarget();
        const dispose = bindGlobalKeyboardToFocusStack(stack, target);

        const { event, preventDefault, stopPropagation } =
          createKeyboardEventForTarget(
            { key: 'Escape', code: 'Escape' },
            textarea,
            [textarea],
          );
        target.dispatchEvent(event);

        expect(onKey).toHaveBeenCalledTimes(1);
        expect(onKey).toHaveBeenCalledWith(ESCAPE_FOCUS_EVENT);
        expect(onCancel).toHaveBeenCalledTimes(handled ? 0 : 1);
        expect(stack.size).toBe(handled ? 1 : 0);
        expect(stack.activeLayer.peek()).toBe(handled ? layer : null);
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(stopPropagation).toHaveBeenCalledTimes(1);
        dispose();
      }
    }
  });
});

function createEditableTargets(): Array<readonly [string, MockDomNode]> {
  return [
    ['native textarea', createMockDomNode({ tagName: 'textarea' })],
    ['native select', createMockDomNode({ tagName: 'select' })],
    [
      'input type=text',
      createMockDomNode({ tagName: 'input', type: 'text' }),
    ],
    [
      'input type=search',
      createMockDomNode({ tagName: 'input', type: 'search' }),
    ],
    [
      'contenteditable=true',
      createMockDomNode({
        tagName: 'div',
        attributes: { contenteditable: 'true' },
      }),
    ],
    [
      'data-tt-text-input=true',
      createMockDomNode({
        tagName: 'div',
        attributes: { 'data-tt-text-input': 'true' },
      }),
    ],
    [
      'role=textbox',
      createMockDomNode({ tagName: 'div', attributes: { role: 'textbox' } }),
    ],
    [
      'role=combobox',
      createMockDomNode({ tagName: 'div', attributes: { role: 'combobox' } }),
    ],
    [
      'role=searchbox',
      createMockDomNode({
        tagName: 'div',
        attributes: { role: 'searchbox' },
      }),
    ],
    [
      'role=spinbutton',
      createMockDomNode({
        tagName: 'div',
        attributes: { role: 'spinbutton' },
      }),
    ],
  ];
}
