import { describe, expect, it } from 'vitest';
import {
  DocReader,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
} from '@typetree/core';
import type {
  ContainerKind,
  CustomPainter,
  DataTableMeta,
  DomSlotDescriptor,
  FrameCamera,
  HitTarget,
  NodeDescriber,
  PrimitiveDescriptor,
  Rect,
  TableColumnDef,
} from '../src/contracts.js';
import { LayoutArena, type LayoutOptions } from '../src/layout/arena.js';
import {
  TABLE_DRILLDOWN_HEIGHT,
  TABLE_EXTRA_COL_KEY,
  TABLE_EXTRA_COL_WIDTH,
  TABLE_HEADER_HEIGHT,
  TABLE_MAX_COL_WIDTH,
  TABLE_MIN_COL_WIDTH,
  TABLE_ROW_HEIGHT,
  computeVirtualStickyY,
  layoutDataTable,
  layoutKvGrid,
  layoutMatrixGrid,
} from '../src/layout/containers.js';
import { hitTestLayout } from '../src/layout/hit-test.js';
import {
  CELL_PAD_X,
  CELL_PAD_Y,
  DECOR_ARROW_RIGHT,
  DECOR_BRACKET_X,
  DECOR_HINT_BAR_LEFT,
  DECOR_QUOTES_X,
  DEFAULT_CHAR_WIDTH,
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  MICRO_GUTTER,
  MIN_PLACEHOLDER_HEIGHT,
  MIN_PLACEHOLDER_WIDTH,
  TextMeasurer,
  getDecorInsets,
  isWideCodePoint,
  isZeroWidthCodePoint,
} from '../src/layout/measure.js';
import {
  DEFAULT_GRID_LINE_COLOR,
  VIEWPORT_CULL_BUFFER,
  compileSceneIR,
  computeCullRect,
} from '../src/layout/scene-compiler.js';

// ---------------------------------------------------------------------------
// Test document & descriptor helpers
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();

class TestDoc {
  private readonly builder = new TapeBuilder();
  private readonly keys = new KeyInternTable();
  private readonly chunks: Uint8Array[] = [];
  private byteLength = 0;
  readonly rootId: NodeId;

  constructor() {
    this.rootId = this.builder.addContainer(NodeKind.Sequence, 0, 0);
  }

  allocLeaf(text: string): NodeId {
    const bytes = textEncoder.encode(text);
    const start = this.byteLength;
    this.chunks.push(bytes);
    this.byteLength += bytes.length;
    return this.builder.addScalar(
      ScalarSubKind.String,
      start,
      this.byteLength,
    );
  }

  allocContainer(children: readonly NodeId[] = []): NodeId {
    const id = this.builder.addContainer(NodeKind.Sequence, 0, 0);
    this.builder.setChildren(id, children);
    return id;
  }

  setRootChildren(children: readonly NodeId[]): void {
    this.builder.setChildren(this.rootId, children);
  }

  build(): DocReader {
    const sourceBytes = new Uint8Array(this.byteLength);
    let offset = 0;
    for (const chunk of this.chunks) {
      sourceBytes.set(chunk, offset);
      offset += chunk.length;
    }
    const finished = this.builder.finish(this.rootId);
    return new DocReader({
      tape: finished.tape,
      rootId: finished.rootId,
      sourceBytes,
      keys: this.keys,
    });
  }
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function findOrThrow<T>(
  items: readonly T[],
  predicate: (item: T) => boolean,
  label: string,
): T {
  const found = items.find(predicate);
  if (found === undefined) {
    throw new Error(`Expected to find ${label}`);
  }
  return found;
}

function leaf(
  nodeId: NodeId,
  text?: string,
  overrides: Partial<Omit<PrimitiveDescriptor, 'nodeId' | 'text'>> = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'inline',
    decor: 'none',
    hue: 'neutral',
    ...(text !== undefined ? { text } : {}),
    ...overrides,
  };
}

function container(
  nodeId: NodeId,
  kind: ContainerKind,
  children: readonly NodeId[],
  overrides: Partial<
    Omit<PrimitiveDescriptor, 'nodeId' | 'container' | 'children'>
  > = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'none',
    decor: 'none',
    hue: 'neutral',
    container: kind,
    children,
    ...overrides,
  };
}

function tableDescriptor(
  nodeId: NodeId,
  tableMeta: DataTableMeta,
  overrides: Partial<
    Omit<PrimitiveDescriptor, 'nodeId' | 'container' | 'tableMeta'>
  > = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'none',
    decor: 'none',
    hue: 'blue',
    container: 'data-table',
    tableMeta,
    ...overrides,
  };
}

function descriptorMap(
  descriptors: readonly PrimitiveDescriptor[],
): ReadonlyMap<NodeId, PrimitiveDescriptor> {
  const map = new Map<NodeId, PrimitiveDescriptor>();
  for (const descriptor of descriptors) {
    map.set(descriptor.nodeId, descriptor);
  }
  return map;
}

function describerFrom(
  map: ReadonlyMap<NodeId, PrimitiveDescriptor>,
): NodeDescriber {
  return (_reader, nodeId) => {
    const descriptor = map.get(nodeId);
    if (descriptor === undefined) {
      throw new Error(`Missing descriptor for node ${nodeId}`);
    }
    return descriptor;
  };
}

function computeArena(
  reader: DocReader,
  descriptors: readonly PrimitiveDescriptor[],
  options?: LayoutOptions,
): LayoutArena {
  const arena = new LayoutArena(options?.measurer);
  arena.compute(
    reader,
    describerFrom(descriptorMap(descriptors)),
    options,
  );
  return arena;
}

function makeCamera(overrides: Partial<FrameCamera> = {}): FrameCamera {
  return {
    x: 0,
    y: 0,
    zoom: 1,
    viewportWidth: 2000,
    viewportHeight: 2000,
    ...overrides,
  };
}

function paddedRect(rect: Rect): Rect {
  return {
    x: rect.x + CELL_PAD_X,
    y: rect.y,
    width: Math.max(0, rect.width - CELL_PAD_X * 2),
    height: rect.height,
  };
}

// ---------------------------------------------------------------------------
// HitTarget narrowing helpers
// ---------------------------------------------------------------------------

function expectNodeHit(
  hit: HitTarget,
): Extract<HitTarget, { kind: 'node' }> {
  expect(hit.kind).toBe('node');
  if (hit.kind !== 'node') {
    throw new Error(`Expected node hit, got ${hit.kind}`);
  }
  return hit;
}

function expectCellHit(
  hit: HitTarget,
): Extract<HitTarget, { kind: 'cell' }> {
  expect(hit.kind).toBe('cell');
  if (hit.kind !== 'cell') {
    throw new Error(`Expected cell hit, got ${hit.kind}`);
  }
  return hit;
}

function expectTableHeaderHit(
  hit: HitTarget,
): Extract<HitTarget, { kind: 'table-header' }> {
  expect(hit.kind).toBe('table-header');
  if (hit.kind !== 'table-header') {
    throw new Error(`Expected table-header hit, got ${hit.kind}`);
  }
  return hit;
}

function expectExtraBadgeHit(
  hit: HitTarget,
): Extract<HitTarget, { kind: 'extra-badge' }> {
  expect(hit.kind).toBe('extra-badge');
  if (hit.kind !== 'extra-badge') {
    throw new Error(`Expected extra-badge hit, got ${hit.kind}`);
  }
  return hit;
}

function expectDrillDownHit(
  hit: HitTarget,
): Extract<HitTarget, { kind: 'drill-down' }> {
  expect(hit.kind).toBe('drill-down');
  if (hit.kind !== 'drill-down') {
    throw new Error(`Expected drill-down hit, got ${hit.kind}`);
  }
  return hit;
}

// ---------------------------------------------------------------------------
// Shared DataTable fixture
// ---------------------------------------------------------------------------

interface TableFixture {
  readonly rows: readonly NodeId[];
  readonly row0: NodeId;
  readonly row1: NodeId;
  readonly row2: NodeId;
  readonly columns: readonly TableColumnDef[];
  readonly meta: DataTableMeta;
  readonly midWidth: number;
  readonly expectedWidths: readonly number[];
  readonly expectedTotalWidth: number;
}

function createTableFixture(doc: TestDoc): TableFixture {
  const rows = Array.from({ length: 25 }, (_, i) =>
    doc.allocLeaf(`row-${i}`),
  );
  const row0 = must(rows[0], 'row0');
  const row1 = must(rows[1], 'row1');
  const row2 = must(rows[2], 'row2');
  const columns: readonly TableColumnDef[] = [
    { key: 'narrow', title: 'a' },
    { key: 'huge', title: 'huge' },
    { key: 'mid', title: 'mid' },
    { key: 'fixed', title: 'fixed', width: 100 },
  ];
  const extraCounts = new Map<NodeId, number>();
  extraCounts.set(row0, 3);
  extraCounts.set(row2, 1);
  const meta: DataTableMeta = {
    columns,
    rowIds: rows,
    totalRows: 25,
    maxPreviewRows: 5,
    extraCounts,
    getCellNodeId: (rowId, colKey) => {
      if (rowId === row1 && colKey === 'mid') return undefined;
      if (rowId === row2 && colKey === 'fixed') return undefined;
      return rowId;
    },
    getCellText: (rowId, colKey) => {
      if (colKey === 'narrow') return 'a';
      if (colKey === 'huge') return 'x'.repeat(100);
      if (colKey === 'mid') {
        return rowId === row1 ? 'ghost' : 'hello world';
      }
      if (colKey === 'fixed') return rowId === row2 ? '' : 'f';
      return '';
    },
  };
  const measurer = new TextMeasurer();
  const midWidth =
    measurer.measure('hello world', true).width + CELL_PAD_X * 2;
  const expectedWidths = [
    TABLE_MIN_COL_WIDTH,
    TABLE_MAX_COL_WIDTH,
    midWidth,
    100,
    TABLE_EXTRA_COL_WIDTH,
  ] as const;
  let sum = 0;
  for (const width of expectedWidths) sum += width;
  const expectedTotalWidth =
    sum + (expectedWidths.length - 1) * MICRO_GUTTER;
  return {
    rows,
    row0,
    row1,
    row2,
    columns,
    meta,
    midWidth,
    expectedWidths,
    expectedTotalWidth,
  };
}

// ---------------------------------------------------------------------------
// 1. TextMeasurer & visual density constants
// ---------------------------------------------------------------------------

describe('TextMeasurer and visual density constants', () => {
  it('exposes exact visual density constants and baseline offset', () => {
    expect(DEFAULT_FONT_SIZE).toBe(12);
    expect(DEFAULT_LINE_HEIGHT).toBe(18);
    expect(DEFAULT_CHAR_WIDTH).toBe(7.2);
    expect(CELL_PAD_X).toBe(4);
    expect(CELL_PAD_Y).toBe(1);
    expect(MICRO_GUTTER).toBe(1);
    expect(MIN_PLACEHOLDER_WIDTH).toBe(28);
    expect(MIN_PLACEHOLDER_HEIGHT).toBe(18);

    const measurer = new TextMeasurer();
    expect(measurer.fontSize).toBe(DEFAULT_FONT_SIZE);
    expect(measurer.lineHeight).toBe(DEFAULT_LINE_HEIGHT);
    expect(measurer.charWidth).toBe(DEFAULT_CHAR_WIDTH);
    expect(measurer.sansCharWidth).toBe(DEFAULT_CHAR_WIDTH);
    expect(measurer.getBaselineOffset()).toBeCloseTo(
      (DEFAULT_LINE_HEIGHT - DEFAULT_FONT_SIZE) / 2 +
        DEFAULT_FONT_SIZE * 0.8,
      10,
    );
    expect(measurer.getBaselineOffset()).toBeCloseTo(12.6, 10);
  });

  it('measures ASCII, CJK, fullwidth, surrogate emoji, and zero-width marks', () => {
    const measurer = new TextMeasurer();

    expect(measurer.measureLineWidth('hello')).toBeCloseTo(
      5 * DEFAULT_CHAR_WIDTH,
      10,
    );
    expect(measurer.measureLineWidth('你好')).toBeCloseTo(
      2 * 2 * DEFAULT_CHAR_WIDTH,
      10,
    );
    expect(measurer.measureLineWidth('ＡＢ')).toBeCloseTo(
      2 * 2 * DEFAULT_CHAR_WIDTH,
      10,
    );
    // A surrogate-pair emoji is counted once as a wide code point, not as
    // two UTF-16 code units times two.
    expect(measurer.measureLineWidth('🚀')).toBeCloseTo(
      2 * DEFAULT_CHAR_WIDTH,
      10,
    );
    expect(measurer.measureLineWidth('🚀🚀')).toBeCloseTo(
      4 * DEFAULT_CHAR_WIDTH,
      10,
    );
    expect(measurer.measureLineWidth('e\u0301')).toBeCloseTo(
      DEFAULT_CHAR_WIDTH,
      10,
    );
    expect(measurer.measureLineWidth('a\u200db')).toBeCloseTo(
      2 * DEFAULT_CHAR_WIDTH,
      10,
    );
    expect(measurer.measureLineWidth('\u0301\u200d')).toBe(0);

    expect(isZeroWidthCodePoint(0x0301)).toBe(true);
    expect(isZeroWidthCodePoint(0x200d)).toBe(true);
    expect(isZeroWidthCodePoint(0x41)).toBe(false);
    expect(isWideCodePoint(0x1f680)).toBe(true);
    expect(isWideCodePoint(0x4f60)).toBe(true);
    expect(isWideCodePoint(0x41)).toBe(false);
  });

  it('handles LF, CRLF, and trailing newline multiline metrics exactly', () => {
    const measurer = new TextMeasurer();

    const lf = measurer.measure('hello\nworld!');
    expect(lf.lineCount).toBe(2);
    expect(lf.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(lf.width).toBeCloseTo(6 * DEFAULT_CHAR_WIDTH, 10);
    expect(lf.lastLineWidth).toBeCloseTo(6 * DEFAULT_CHAR_WIDTH, 10);

    const crlf = measurer.measure('hello\r\nhi');
    expect(crlf.lineCount).toBe(2);
    expect(crlf.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(crlf.width).toBeCloseTo(5 * DEFAULT_CHAR_WIDTH, 10);
    expect(crlf.lastLineWidth).toBeCloseTo(2 * DEFAULT_CHAR_WIDTH, 10);

    const trailing = measurer.measure('hello\n');
    expect(trailing.lineCount).toBe(2);
    expect(trailing.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(trailing.width).toBeCloseTo(5 * DEFAULT_CHAR_WIDTH, 10);
    expect(trailing.lastLineWidth).toBe(0);

    const empty = measurer.measure('');
    expect(empty.lineCount).toBe(1);
    expect(empty.height).toBe(DEFAULT_LINE_HEIGHT);
    expect(empty.width).toBe(0);
    expect(empty.lastLineWidth).toBe(0);
  });

  it('soft-wraps with maxWidth and always makes forward progress', () => {
    const measurer = new TextMeasurer();

    const exact = measurer.measure(
      'abcdef',
      true,
      3 * DEFAULT_CHAR_WIDTH,
    );
    expect(exact.lineCount).toBe(2);
    expect(exact.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(exact.width).toBeCloseTo(3 * DEFAULT_CHAR_WIDTH, 10);
    expect(exact.lastLineWidth).toBeCloseTo(3 * DEFAULT_CHAR_WIDTH, 10);

    const uneven = measurer.measure(
      'abcde',
      true,
      3 * DEFAULT_CHAR_WIDTH,
    );
    expect(uneven.lineCount).toBe(2);
    expect(uneven.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(uneven.width).toBeCloseTo(3 * DEFAULT_CHAR_WIDTH, 10);
    expect(uneven.lastLineWidth).toBeCloseTo(2 * DEFAULT_CHAR_WIDTH, 10);

    // Pathological limit smaller than a single glyph width must not hang:
    // every code point becomes one line and progress is guaranteed.
    const tiny = measurer.measure('abc', true, 1);
    expect(tiny.lineCount).toBe(3);
    expect(tiny.height).toBe(3 * DEFAULT_LINE_HEIGHT);
    expect(tiny.width).toBeCloseTo(DEFAULT_CHAR_WIDTH, 10);
    expect(tiny.lastLineWidth).toBeCloseTo(DEFAULT_CHAR_WIDTH, 10);

    // Non-positive maxWidth disables wrapping.
    const disabled = measurer.measure('abc', true, 0);
    expect(disabled.lineCount).toBe(1);
    expect(disabled.width).toBeCloseTo(3 * DEFAULT_CHAR_WIDTH, 10);
  });

  it('maintains an LRU cache keyed by (text, mono, maxWidth)', () => {
    let calls = 0;
    const measureFn = (
      text: string,
      _mono: boolean,
      _fontSize: number,
    ): number => {
      calls++;
      return text.length * 10;
    };
    const measurer = new TextMeasurer({
      maxCacheSize: 2,
      measureFn,
    });

    expect(measurer.cacheSize).toBe(0);
    const first = measurer.measure('aaa');
    expect(first.width).toBe(30);
    expect(calls).toBe(1);
    expect(measurer.cacheSize).toBe(1);

    const second = measurer.measure('aaa');
    expect(second).toEqual(first);
    expect(calls).toBe(1);
    expect(measurer.cacheSize).toBe(1);

    measurer.measure('bbb');
    expect(calls).toBe(2);
    expect(measurer.cacheSize).toBe(2);

    // Refresh "aaa" so "bbb" becomes the least-recently-used entry.
    measurer.measure('aaa');
    expect(calls).toBe(2);

    measurer.measure('ccc');
    expect(calls).toBe(3);
    expect(measurer.cacheSize).toBe(2);

    // "aaa" survived eviction ...
    measurer.measure('aaa');
    expect(calls).toBe(3);
    // ... while "bbb" was evicted and must recompute.
    measurer.measure('bbb');
    expect(calls).toBe(4);
    expect(measurer.cacheSize).toBe(2);

    const keyed = new TextMeasurer({ maxCacheSize: 10 });
    expect(keyed.cacheSize).toBe(0);
    keyed.measure('abc', true);
    expect(keyed.cacheSize).toBe(1);
    keyed.measure('abc', false);
    expect(keyed.cacheSize).toBe(2);
    keyed.measure('abc', true, 100);
    expect(keyed.cacheSize).toBe(3);
    keyed.measure('abc', true, 100);
    expect(keyed.cacheSize).toBe(3);
  });

  it('supports custom measureFn injection and invalidates cache on setMeasureFn', () => {
    let calls = 0;
    const customFn = (
      text: string,
      _mono: boolean,
      _fontSize: number,
    ): number => {
      calls++;
      return text.length * 10;
    };
    const measurer = new TextMeasurer({ measureFn: customFn });

    const a = measurer.measure('abc');
    expect(a.width).toBe(30);
    expect(a.lineCount).toBe(1);
    expect(calls).toBe(1);
    expect(measurer.cacheSize).toBe(1);

    measurer.measure('abc');
    expect(calls).toBe(1);

    const wrapped = measurer.measure('abcd', true, 25);
    expect(wrapped.lineCount).toBe(2);
    expect(wrapped.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(wrapped.width).toBe(20);
    expect(wrapped.lastLineWidth).toBe(20);

    measurer.setMeasureFn((text) => text.length * 20);
    expect(measurer.cacheSize).toBe(0);
    const wide = measurer.measure('abc');
    expect(wide.width).toBe(60);

    measurer.setMeasureFn(undefined);
    expect(measurer.cacheSize).toBe(0);
    const builtin = measurer.measure('abc');
    expect(builtin.width).toBeCloseTo(3 * DEFAULT_CHAR_WIDTH, 10);
  });

  it('computes decor insets for all visual decorations', () => {
    const measurer = new TextMeasurer();

    expect(getDecorInsets('none')).toEqual({
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
    });
    expect(getDecorInsets('none', true).right).toBe(DECOR_ARROW_RIGHT);

    const hint = getDecorInsets('hint-bar');
    expect(hint.left).toBe(DECOR_HINT_BAR_LEFT);
    expect(hint.left).toBe(8);
    expect(hint.right).toBe(0);
    expect(getDecorInsets('hint-bar', true).right).toBe(
      DECOR_ARROW_RIGHT,
    );

    for (const decor of [
      'sbracket',
      'cbracket',
      'pbracket',
      'abracket',
    ] as const) {
      const insets = getDecorInsets(decor);
      expect(insets.left).toBe(DECOR_BRACKET_X);
      expect(insets.left).toBe(10);
      expect(insets.right).toBe(10);
      expect(getDecorInsets(decor, true).right).toBe(
        DECOR_BRACKET_X + DECOR_ARROW_RIGHT,
      );
    }

    const quotes = getDecorInsets('quotes');
    expect(quotes.left).toBe(DECOR_QUOTES_X);
    expect(quotes.left).toBe(13);
    expect(quotes.right).toBe(13);

    // Arrow insets are never double counted with showArrow.
    const arrow = getDecorInsets('arrow');
    expect(arrow.left).toBe(0);
    expect(arrow.right).toBe(DECOR_ARROW_RIGHT);
    expect(arrow.right).toBe(14);
    expect(getDecorInsets('arrow', true).right).toBe(14);

    const tagText = 'abc';
    const tagLeft =
      Math.ceil(measurer.measureLineWidth(tagText, true)) +
      CELL_PAD_X * 2 +
      4;
    const tag = getDecorInsets('tag-pill', false, tagText, measurer);
    expect(tag.left).toBe(tagLeft);
    expect(tag.left).toBe(34);
    expect(tag.right).toBe(0);
    expect(getDecorInsets('tag-pill', true, tagText, measurer).right).toBe(
      14,
    );
    expect(getDecorInsets('tag-pill', false, undefined, measurer).left).toBe(
      0,
    );
    expect(getDecorInsets('tag-pill', false, '', measurer).left).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 2. KV-grid spanning, virtual sticky, and sticky SceneIR
// ---------------------------------------------------------------------------

describe('KV-grid spanning and virtual sticky', () => {
  it('lays out standalone KV rows with uniform key widths, stretched keys, and 1px gutters', () => {
    const result = layoutKvGrid(
      [
        {
          keyId: 1,
          keySize: { width: 15.2, height: 18 },
          valueId: 2,
          valueSize: { width: 30, height: 18 },
        },
        {
          keyId: 3,
          keySize: { width: 101.6, height: 18 },
          valueId: 4,
          valueSize: { width: 50, height: 189 },
        },
      ],
      { originX: 0, originY: 0 },
    );

    expect(result.keyColWidth).toBeCloseTo(101.6, 10);
    expect(result.valueColWidth).toBe(50);
    expect(result.width).toBeCloseTo(101.6 + 1 + 50, 10);
    expect(result.height).toBe(18 + 1 + 189);
    expect(result.rows).toHaveLength(2);

    const row0 = must(result.rows[0], 'row0');
    const row1 = must(result.rows[1], 'row1');
    expect(row0.keyRect.width).toBeCloseTo(result.keyColWidth, 10);
    expect(row1.keyRect.width).toBeCloseTo(result.keyColWidth, 10);
    expect(row0.keyRect.height).toBe(18);
    expect(row1.keyRect.height).toBe(189);
    expect(row1.valueRect?.height).toBe(189);
    expect(row1.keyRect.height).toBe(must(row1.valueRect, 'row1 valueRect').height);
    expect(must(row0.valueRect, 'row0 valueRect').x - (row0.keyRect.x + row0.keyRect.width)).toBe(
      MICRO_GUTTER,
    );
    expect(must(row1.valueRect, 'row1 valueRect').x - (row1.keyRect.x + row1.keyRect.width)).toBe(
      MICRO_GUTTER,
    );
    expect(row1.rowTop - row0.rowBottom).toBe(MICRO_GUTTER);
    expect(row0.rowBottom).toBe(18);
    expect(row1.rowTop).toBe(19);
  });

  it('stretches tall KV keys to match nested 10-row stack values in LayoutArena', () => {
    const doc = new TestDoc();
    const key0 = doc.allocLeaf('a');
    const val0 = doc.allocLeaf('v');
    const key1 = doc.allocLeaf('long_key_name');
    const stackRows = Array.from({ length: 10 }, (_, i) =>
      doc.allocLeaf(`r${i}`),
    );
    const stackId = doc.allocContainer(stackRows);
    const reader = doc.build();

    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', [key0, val0, key1, stackId]),
      leaf(key0),
      leaf(val0),
      leaf(key1),
      container(stackId, 'stack', stackRows),
      ...stackRows.map((id) => leaf(id)),
    ];

    const arena = computeArena(reader, descriptors, { padding: 0 });
    const rootBox = must(arena.getBox(doc.rootId), 'rootBox');
    const key0Box = must(arena.getBox(key0), 'key0Box');
    const val0Box = must(arena.getBox(val0), 'val0Box');
    const key1Box = must(arena.getBox(key1), 'key1Box');
    const stackBox = must(arena.getBox(stackId), 'stackBox');

    const longKeyWidth = 13 * DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2;
    const key0Width = DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2;
    const stackRowWidth = 2 * DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2;
    const stackHeight = 10 * DEFAULT_LINE_HEIGHT + 9 * MICRO_GUTTER;

    expect(stackHeight).toBe(189);
    expect(stackHeight).toBeGreaterThan(180);
    expect(stackBox.rect.height).toBe(stackHeight);
    expect(stackBox.rect.width).toBeCloseTo(stackRowWidth, 10);

    expect(key0Box.rect.width).toBeCloseTo(longKeyWidth, 10);
    expect(key1Box.rect.width).toBeCloseTo(longKeyWidth, 10);
    expect(key0Box.rect.width).toBeCloseTo(key1Box.rect.width, 10);
    expect(key0Box.rect.width).toBeGreaterThan(key0Width);
    expect(key1Box.rect.height).toBe(stackBox.rect.height);
    expect(key1Box.rect.y).toBe(stackBox.rect.y);

    expect(stackBox.rect.x - (key1Box.rect.x + key1Box.rect.width)).toBe(
      MICRO_GUTTER,
    );
    expect(val0Box.rect.x - (key0Box.rect.x + key0Box.rect.width)).toBe(
      MICRO_GUTTER,
    );
    expect(key1Box.rect.y - (key0Box.rect.y + key0Box.rect.height)).toBe(
      MICRO_GUTTER,
    );
    expect(rootBox.rect.height).toBe(18 + MICRO_GUTTER + 189);
    expect(rootBox.rect.width).toBeCloseTo(
      longKeyWidth + MICRO_GUTTER + stackRowWidth,
      10,
    );
  });

  it('computes virtual sticky Y at all boundaries including short rows and topInset', () => {
    const rowTop = 100;
    const rowBottom = 300;
    const labelHeight = 18;

    expect(computeVirtualStickyY(0, rowTop, rowBottom, labelHeight)).toBe(
      rowTop,
    );
    expect(computeVirtualStickyY(50, rowTop, rowBottom, labelHeight)).toBe(
      rowTop,
    );
    expect(computeVirtualStickyY(150, rowTop, rowBottom, labelHeight)).toBe(
      150,
    );
    expect(computeVirtualStickyY(270, rowTop, rowBottom, labelHeight)).toBe(
      270,
    );
    expect(
      computeVirtualStickyY(
        rowBottom - labelHeight,
        rowTop,
        rowBottom,
        labelHeight,
      ),
    ).toBe(rowBottom - labelHeight);
    expect(computeVirtualStickyY(290, rowTop, rowBottom, labelHeight)).toBe(
      rowBottom - labelHeight,
    );
    expect(computeVirtualStickyY(500, rowTop, rowBottom, labelHeight)).toBe(
      rowBottom - labelHeight,
    );

    // Short row shorter than the label height never leaves its top edge.
    expect(computeVirtualStickyY(0, 100, 110, 18)).toBe(100);
    expect(computeVirtualStickyY(105, 100, 110, 18)).toBe(100);
    expect(computeVirtualStickyY(500, 100, 110, 18)).toBe(100);

    // Non-zero topInset shifts the desired sticky position.
    expect(
      computeVirtualStickyY(150, rowTop, rowBottom, labelHeight, 30),
    ).toBe(180);
    expect(
      computeVirtualStickyY(60, rowTop, rowBottom, labelHeight, 30),
    ).toBe(rowTop);
    expect(
      computeVirtualStickyY(280, rowTop, rowBottom, labelHeight, 30),
    ).toBe(rowBottom - labelHeight);
  });

  it('emits sticky key text and arrow decor while keeping the key frame full-row', () => {
    const doc = new TestDoc();
    const key0 = doc.allocLeaf('a');
    const val0 = doc.allocLeaf('v');
    const key1 = doc.allocLeaf('long_key_name');
    const stackRows = Array.from({ length: 10 }, (_, i) =>
      doc.allocLeaf(`r${i}`),
    );
    const stackId = doc.allocContainer(stackRows);
    const reader = doc.build();

    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', [key0, val0, key1, stackId]),
      leaf(key0),
      leaf(val0),
      leaf(key1, undefined, { surface: 'fill', decor: 'arrow' }),
      container(stackId, 'stack', stackRows),
      ...stackRows.map((id) => leaf(id)),
    ];

    const arena = computeArena(reader, descriptors, { padding: 0 });
    const key1Box = must(arena.getBox(key1), 'key1Box');
    const key1Extras = must(arena.getExtras(key1), 'key1Extras');
    const rowTop = key1Box.rect.y;
    const rowBottom = key1Box.rect.y + key1Box.rect.height;
    const labelHeight = must(key1Extras.kvLabelHeight, 'kvLabelHeight');
    expect(rowTop).toBe(19);
    expect(rowBottom).toBe(208);
    expect(labelHeight).toBe(18);

    const cameraAtTop = makeCamera({ x: 0, y: 0, zoom: 1 });
    const packetTop = compileSceneIR(arena, cameraAtTop, reader, 1);
    expect(packetTop.rev).toBe(1);
    expect(packetTop.contentSize).toEqual(arena.contentSize);
    const runTop = findOrThrow(
      packetTop.textRuns,
      (run) => run.nodeId === key1,
      'key1 top text run',
    );
    expect(runTop.text).toBe('long_key_name');
    expect(runTop.rect.y).toBe(rowTop);
    expect(runTop.isSticky).toBeFalsy();
    expect(runTop.showArrow).toBe(true);
    const decorTop = findOrThrow(
      packetTop.decors,
      (decor) => decor.nodeId === key1 && decor.kind === 'arrow',
      'key1 arrow decor',
    );
    expect(decorTop.rect.y).toBe(rowTop);
    expect(decorTop.rect.height).toBe(labelHeight);
    const frameTop = findOrThrow(
      packetTop.frames,
      (frame) => frame.nodeId === key1 && frame.surface === 'fill',
      'key1 frame',
    );
    expect(frameTop.rect.y).toBe(rowTop);
    expect(frameTop.rect.height).toBe(rowBottom - rowTop);
    expect(frameTop.rect.height).toBe(189);

    const midCameraY = rowTop + 100;
    const packetMid = compileSceneIR(
      arena,
      makeCamera({ x: 0, y: midCameraY, zoom: 1 }),
      reader,
      2,
    );
    const runMid = findOrThrow(
      packetMid.textRuns,
      (run) => run.nodeId === key1,
      'key1 mid text run',
    );
    // Default kvTopInset is 2px, matching the unified sticky solver.
    expect(runMid.rect.y).toBe(midCameraY + 2);
    expect(runMid.isSticky).toBe(true);
    const decorMid = findOrThrow(
      packetMid.decors,
      (decor) => decor.nodeId === key1 && decor.kind === 'arrow',
      'key1 mid arrow decor',
    );
    expect(decorMid.rect.y).toBe(midCameraY + 2);
    const frameMid = findOrThrow(
      packetMid.frames,
      (frame) => frame.nodeId === key1 && frame.surface === 'fill',
      'key1 mid frame',
    );
    expect(frameMid.rect.y).toBe(rowTop);
    expect(frameMid.rect.height).toBe(rowBottom - rowTop);

    const packetPastBottom = compileSceneIR(
      arena,
      makeCamera({ x: 0, y: rowBottom, zoom: 1 }),
      reader,
      3,
    );
    const runBottom = findOrThrow(
      packetPastBottom.textRuns,
      (run) => run.nodeId === key1,
      'key1 bottom text run',
    );
    expect(runBottom.rect.y).toBe(rowBottom - labelHeight);
    expect(runBottom.isSticky).toBe(true);
    const decorBottom = findOrThrow(
      packetPastBottom.decors,
      (decor) => decor.nodeId === key1 && decor.kind === 'arrow',
      'key1 bottom arrow decor',
    );
    expect(decorBottom.rect.y).toBe(rowBottom - labelHeight);
    const frameBottom = findOrThrow(
      packetPastBottom.frames,
      (frame) => frame.nodeId === key1 && frame.surface === 'fill',
      'key1 bottom frame',
    );
    expect(frameBottom.rect.y).toBe(rowTop);
    expect(frameBottom.rect.height).toBe(rowBottom - rowTop);
  });
});

// ---------------------------------------------------------------------------
// 3. 9x9 matrix grid & dynamic column re-layout
// ---------------------------------------------------------------------------

describe('9x9 matrix grid and dynamic column re-layout', () => {
  it('re-lays out an 81-cell matrix through 9 -> 6 -> 1 columns', () => {
    const doc = new TestDoc();
    const cells = Array.from({ length: 81 }, (_, i) =>
      doc.allocLeaf(i === 3 ? '10000' : String(i % 10)),
    );
    doc.setRootChildren(cells);
    const reader = doc.build();

    const singleWidth = DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2;
    const wideWidth = 5 * DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2;
    expect(singleWidth).toBeCloseTo(15.2, 10);
    expect(wideWidth).toBe(44);

    // Direct standalone helper check for 9 columns.
    const direct = layoutMatrixGrid(
      cells.map((nodeId, index) => ({
        nodeId,
        size: {
          width: index % 9 === 3 ? wideWidth : singleWidth,
          height: DEFAULT_LINE_HEIGHT,
        },
      })),
      { columns: 9 },
    );
    expect(direct.columns).toBe(9);
    expect(direct.rows).toBe(9);
    expect(direct.width).toBeCloseTo(8 * singleWidth + wideWidth + 8 * 1, 10);
    expect(direct.height).toBe(9 * DEFAULT_LINE_HEIGHT + 8 * 1);
    expect(direct.colWidths[3]).toBeCloseTo(wideWidth, 10);
    for (let c = 0; c < 9; c++) {
      expect(direct.colX[c]).toBeCloseTo(
        c * (singleWidth + 1) + (c > 3 ? wideWidth - singleWidth : 0),
        10,
      );
    }

    const arena = new LayoutArena();
    const makeDescriptors = (columns: number): PrimitiveDescriptor[] => [
      container(doc.rootId, 'matrix-grid', cells, { columns }),
      ...cells.map((id) => leaf(id)),
    ];

    arena.compute(
      reader,
      describerFrom(descriptorMap(makeDescriptors(9))),
      { padding: 0 },
    );

    const root9 = must(arena.getBox(doc.rootId), 'root9');
    expect(root9.columns).toBe(9);
    expect(root9.rect.x).toBe(0);
    expect(root9.rect.y).toBe(0);
    expect(root9.rect.width).toBeCloseTo(
      8 * singleWidth + wideWidth + 8 * MICRO_GUTTER,
      10,
    );
    expect(root9.rect.width).toBeCloseTo(173.6, 10);
    expect(root9.rect.height).toBe(
      9 * DEFAULT_LINE_HEIGHT + 8 * MICRO_GUTTER,
    );
    expect(root9.rect.height).toBe(170);

    const expected9Widths = [
      singleWidth,
      singleWidth,
      singleWidth,
      wideWidth,
      singleWidth,
      singleWidth,
      singleWidth,
      singleWidth,
      singleWidth,
    ];
    const colX9: number[] = [];
    {
      let cursor = 0;
      for (let c = 0; c < 9; c++) {
        colX9.push(cursor);
        cursor += must(expected9Widths[c], `col width ${c}`) + MICRO_GUTTER;
      }
    }
    for (let c = 0; c < 9; c++) {
      const cx = must(colX9[c], `colX ${c}`);
      const cw = must(expected9Widths[c], `colW ${c}`);
      for (let r = 0; r < 9; r++) {
        const box = must(
          arena.getBox(must(cells[r * 9 + c], `cell ${r},${c}`)),
          `box ${r},${c}`,
        );
        expect(box.rect.x).toBeCloseTo(cx, 10);
        expect(box.rect.width).toBeCloseTo(cw, 10);
        expect(box.rect.y).toBe(r * (DEFAULT_LINE_HEIGHT + MICRO_GUTTER));
        expect(box.rect.height).toBe(DEFAULT_LINE_HEIGHT);
      }
    }
    for (let c = 0; c < 8; c++) {
      const nextX = must(colX9[c + 1], `colX ${c + 1}`);
      const curX = must(colX9[c], `colX ${c}`);
      const curW = must(expected9Widths[c], `colW ${c}`);
      expect(nextX - (curX + curW)).toBe(MICRO_GUTTER);
    }
    const col3Cell = must(arena.getBox(must(cells[3], 'cell3')), 'cell3 box');
    const col0Cell = must(arena.getBox(must(cells[0], 'cell0')), 'cell0 box');
    expect(col3Cell.rect.width).toBeCloseTo(44, 10);
    expect(col0Cell.rect.width).toBeCloseTo(15.2, 10);
    expect(col3Cell.rect.width).toBeGreaterThan(col0Cell.rect.width);

    arena.compute(
      reader,
      describerFrom(descriptorMap(makeDescriptors(6))),
      { padding: 0 },
    );
    const root6 = must(arena.getBox(doc.rootId), 'root6');
    expect(root6.columns).toBe(6);
    expect(root6.rect.width).toBeCloseTo(
      5 * singleWidth + wideWidth + 5 * MICRO_GUTTER,
      10,
    );
    expect(root6.rect.width).toBeCloseTo(125, 10);
    expect(root6.rect.width).toBeLessThan(root9.rect.width);
    expect(root6.rect.height).toBe(
      14 * DEFAULT_LINE_HEIGHT + 13 * MICRO_GUTTER,
    );
    expect(root6.rect.height).toBe(265);
    expect(root6.rect.height).toBeGreaterThan(root9.rect.height);

    // Columns 0..5 get their own vertical runs; last row has 3 items.
    const expected6Widths = [
      singleWidth,
      singleWidth,
      singleWidth,
      wideWidth,
      singleWidth,
      singleWidth,
    ];
    for (let i = 0; i < 81; i++) {
      const r = Math.floor(i / 6);
      const c = i % 6;
      const box = must(
        arena.getBox(must(cells[i], `cell ${i}`)),
        `box ${i}`,
      );
      let expectedX = 0;
      for (let k = 0; k < c; k++) {
        expectedX += must(expected6Widths[k], `width6 ${k}`) + MICRO_GUTTER;
      }
      expect(box.rect.x).toBeCloseTo(expectedX, 10);
      expect(box.rect.width).toBeCloseTo(
        must(expected6Widths[c], `width6 ${c}`),
        10,
      );
      expect(box.rect.y).toBe(r * (DEFAULT_LINE_HEIGHT + MICRO_GUTTER));
      expect(box.rect.height).toBe(DEFAULT_LINE_HEIGHT);
    }
    const lastRowCells = cells.slice(78, 81);
    const lastRowY = 13 * (DEFAULT_LINE_HEIGHT + MICRO_GUTTER);
    for (let i = 0; i < lastRowCells.length; i++) {
      const box = must(
        arena.getBox(must(lastRowCells[i], `last row cell ${i}`)),
        `last row box ${i}`,
      );
      expect(box.rect.y).toBe(lastRowY);
      expect(box.rect.x).toBeCloseTo(
        i * (singleWidth + MICRO_GUTTER),
        10,
      );
    }
    // (The final row has only cells 78, 79, 80 in columns 0..2.)
    expect(lastRowCells).toHaveLength(3);

    arena.compute(
      reader,
      describerFrom(descriptorMap(makeDescriptors(1))),
      { padding: 0 },
    );
    const root1 = must(arena.getBox(doc.rootId), 'root1');
    expect(root1.columns).toBe(1);
    expect(root1.rect.width).toBeCloseTo(wideWidth, 10);
    expect(root1.rect.height).toBe(
      81 * DEFAULT_LINE_HEIGHT + 80 * MICRO_GUTTER,
    );
    expect(root1.rect.height).toBe(1538);
    const innerX = root1.rect.x;
    for (let i = 0; i < 81; i++) {
      const box = must(
        arena.getBox(must(cells[i], `cell ${i}`)),
        `box ${i}`,
      );
      expect(box.rect.x).toBe(innerX);
      expect(box.rect.width).toBeCloseTo(wideWidth, 10);
      expect(box.rect.y).toBe(i * (DEFAULT_LINE_HEIGHT + MICRO_GUTTER));
      expect(box.rect.height).toBe(DEFAULT_LINE_HEIGHT);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. DataTable
// ---------------------------------------------------------------------------

describe('DataTable fixed columns, overflow badges, ghosts, drill-down, and nested cells', () => {
  it('lays out clamped columns, preview rows, ghosts, extras, and drill-down with exact heights', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc);
    const reader = doc.build();
    const measurer = new TextMeasurer();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, fixture.meta)],
      { padding: 0, measurer },
    );

    const tableId = doc.rootId;
    const tableBox = must(arena.getBox(tableId), 'tableBox');
    const region = must(arena.getTableRegion(tableId), 'tableRegion');

    expect(tableBox.rect).toEqual({
      x: 0,
      y: 0,
      width: fixture.expectedTotalWidth,
      height: 136,
    });
    expect(region.rect).toEqual(tableBox.rect);
    expect(region.width).toBeCloseTo(fixture.expectedTotalWidth, 10);
    expect(region.height).toBe(136);
    expect(
      TABLE_HEADER_HEIGHT +
        MICRO_GUTTER +
        5 * TABLE_ROW_HEIGHT +
        4 * MICRO_GUTTER +
        MICRO_GUTTER +
        TABLE_DRILLDOWN_HEIGHT,
    ).toBe(136);
    expect(region.headerHeight).toBe(TABLE_HEADER_HEIGHT);
    expect(region.headerHeight).toBe(20);
    expect(region.rowHeight).toBe(TABLE_ROW_HEIGHT);
    expect(region.rowHeight).toBe(18);
    expect(region.visibleRowCount).toBe(5);
    expect(region.rows).toEqual(fixture.rows.slice(0, 5));
    expect(region.columns).toHaveLength(5);
    expect(region.columns[4]?.key).toBe(TABLE_EXTRA_COL_KEY);
    expect(region.columns[4]?.isExtra).toBe(true);
    expect(region.colWidths).toHaveLength(5);
    for (let c = 0; c < fixture.expectedWidths.length; c++) {
      expect(region.colWidths[c]).toBeCloseTo(
        must(fixture.expectedWidths[c], `width ${c}`),
        10,
      );
    }
    expect(region.colWidths[0]).toBe(48);
    expect(region.colWidths[1]).toBe(260);
    expect(region.colWidths[2]).toBeCloseTo(fixture.midWidth, 10);
    expect(region.colWidths[2] ?? 0).toBeGreaterThan(48);
    expect(region.colWidths[2] ?? 0).toBeLessThan(260);
    expect(region.colWidths[3]).toBe(100);
    expect(region.colWidths[4]).toBe(42);

    for (const header of region.headers) {
      expect(header.rect.height).toBe(20);
      expect(header.rect.y).toBe(0);
    }
    expect(region.headers[4]?.colKey).toBe('_extra');
    expect(region.headers[4]?.title).toBe('+…');
    expect(region.headers[4]?.align).toBe('center');
    expect(region.headers[4]?.isExtra).toBe(true);

    const drillDown = must(region.drillDownRect, 'drillDownRect');
    expect(drillDown).toEqual({
      x: 0,
      y: 116,
      width: fixture.expectedTotalWidth,
      height: 20,
    });
    expect(region.drillDownLabel).toBe('▸ Focus (25 rows, +20 more)');

    expect(region.extraBadges).toHaveLength(2);
    const badge0 = findOrThrow(
      region.extraBadges,
      (badge) => badge.rowId === fixture.row0,
      'row0 badge',
    );
    expect(badge0.count).toBe(3);
    expect(badge0.label).toBe('+3');
    expect(badge0.rect).toEqual({
      x: region.colX[4] ?? 0,
      y: 21,
      width: 42,
      height: 18,
    });

    const rowCells0 = must(
      region.cellIndex.get(fixture.row0),
      'row0 cells',
    );
    expect(rowCells0.get('narrow')?.isGhost).toBe(false);
    expect(rowCells0.get('narrow')?.cellNodeId).toBe(fixture.row0);
    const row1Mid = must(
      region.cellIndex.get(fixture.row1)?.get('mid'),
      'row1 mid ghost cell',
    );
    expect(row1Mid.isGhost).toBe(true);
    expect(row1Mid.cellNodeId).toBeUndefined();
    const row2Fixed = must(
      region.cellIndex.get(fixture.row2)?.get('fixed'),
      'row2 fixed ghost cell',
    );
    expect(row2Fixed.isGhost).toBe(true);
    expect(row2Fixed.cellNodeId).toBeUndefined();
    expect(row2Fixed.text).toBe('');

    // Exact world rect through getCellRect.
    const expectedColX: number[] = [];
    {
      let cursor = 0;
      for (const width of fixture.expectedWidths) {
        expectedColX.push(cursor);
        cursor += width + MICRO_GUTTER;
      }
    }
    expect(
      arena.getCellRect(tableId, fixture.row0, 'mid'),
    ).toEqual({
      x: must(expectedColX[2], 'colX2'),
      y: 21,
      width: fixture.midWidth,
      height: 18,
    });
    expect(
      arena.getCellRect(tableId, fixture.row1, 'mid'),
    ).toEqual({
      x: must(expectedColX[2], 'colX2'),
      y: 40,
      width: fixture.midWidth,
      height: 18,
    });
    expect(
      arena.getCellRect(tableId, fixture.rows[20] ?? 0, 'narrow'),
    ).toBeUndefined();
  });

  it('omits drill-down when totalRows <= maxPreviewRows and honors explicit isGhostCell', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc);
    const measurer = new TextMeasurer();

    const shortMeta: DataTableMeta = {
      columns: fixture.columns.slice(0, 2),
      rowIds: fixture.rows.slice(0, 3),
      totalRows: 3,
      maxPreviewRows: 5,
      getCellText: (rowId, colKey) =>
        colKey === 'huge'
          ? 'x'.repeat(100)
          : rowId === fixture.row0
            ? 'a'
            : '',
    };
    const shortResult = layoutDataTable(55, shortMeta, measurer);
    expect(shortResult.drillDownRect).toBeUndefined();
    expect(shortResult.visibleRowCount).toBe(3);
    expect(shortResult.height).toBe(
      TABLE_HEADER_HEIGHT +
        MICRO_GUTTER +
        3 * TABLE_ROW_HEIGHT +
        2 * MICRO_GUTTER,
    );
    expect(shortResult.height).toBe(77);

    const equalMeta: DataTableMeta = {
      columns: fixture.columns.slice(0, 1),
      rowIds: fixture.rows.slice(0, 5),
      totalRows: 5,
      maxPreviewRows: 5,
      getCellText: () => 'a',
    };
    const equalResult = layoutDataTable(56, equalMeta, measurer);
    expect(equalResult.drillDownRect).toBeUndefined();
    expect(equalResult.visibleRowCount).toBe(5);
    expect(equalResult.height).toBe(
      TABLE_HEADER_HEIGHT +
        MICRO_GUTTER +
        5 * TABLE_ROW_HEIGHT +
        4 * MICRO_GUTTER,
    );
    expect(equalResult.height).toBe(115);

    const explicitGhostMeta: DataTableMeta = {
      columns: fixture.columns.slice(0, 1),
      rowIds: [fixture.row0, fixture.row1],
      totalRows: 2,
      maxPreviewRows: 5,
      getCellNodeId: () => fixture.row0,
      isGhostCell: (rowId, colKey) =>
        rowId === fixture.row1 && colKey === 'narrow',
      getCellText: () => '',
    };
    const explicitResult = layoutDataTable(57, explicitGhostMeta, measurer);
    const explicitGhost = must(
      explicitResult.cellIndex.get(fixture.row1)?.get('narrow'),
      'explicit ghost cell',
    );
    expect(explicitGhost.isGhost).toBe(true);
    expect(explicitGhost.cellNodeId).toBe(fixture.row0);
  });

  it('translates every nested DataTable map and rect inside a KV-grid value', () => {
    const doc = new TestDoc();
    const keyId = doc.allocLeaf('rows');
    const tableId = doc.allocContainer();
    const fixture = createTableFixture(doc);
    const reader = doc.build();
    const measurer = new TextMeasurer();

    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', [keyId, tableId]),
      leaf(keyId),
      tableDescriptor(tableId, fixture.meta),
    ];
    const arena = computeArena(reader, descriptors, {
      padding: 0,
      measurer,
    });

    const keyWidth = 4 * DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2;
    const tableX = keyWidth + MICRO_GUTTER;
    const keyBox = must(arena.getBox(keyId), 'keyBox');
    const tableBox = must(arena.getBox(tableId), 'tableBox');
    expect(tableBox.rect.x).toBeCloseTo(tableX, 10);
    expect(tableBox.rect.y).toBe(0);
    expect(tableBox.rect.width).toBeCloseTo(fixture.expectedTotalWidth, 10);
    expect(tableBox.rect.height).toBe(136);
    expect(keyBox.rect.width).toBeCloseTo(keyWidth, 10);
    expect(keyBox.rect.height).toBe(136);
    expect(arena.getExtras(keyId)?.isKvKey).toBe(true);

    const region = must(arena.getTableRegion(tableId), 'nested region');
    expect(region.rect.x).toBeCloseTo(tableX, 10);
    expect(region.rect.y).toBe(0);
    expect(region.rect.width).toBeCloseTo(fixture.expectedTotalWidth, 10);
    expect(region.rect.height).toBe(136);
    expect(region.colX[0]).toBeCloseTo(tableX, 10);
    expect(region.rowY[0]).toBe(21);

    const colX: number[] = [];
    {
      let cursor = 0;
      for (const width of fixture.expectedWidths) {
        colX.push(cursor);
        cursor += width + MICRO_GUTTER;
      }
    }
    for (let r = 0; r < 5; r++) {
      const rowId = must(fixture.rows[r], `row ${r}`);
      for (let c = 0; c < 5; c++) {
        const col = must(region.columns[c], `column ${c}`);
        const expectedRect: Rect = {
          x: tableX + must(colX[c], `colX ${c}`),
          y: 21 + r * (TABLE_ROW_HEIGHT + MICRO_GUTTER),
          width: must(fixture.expectedWidths[c], `width ${c}`),
          height: TABLE_ROW_HEIGHT,
        };
        const cellRect = must(
          arena.getCellRect(tableId, rowId, col.key),
          `cell rect ${r},${col.key}`,
        );
        expect(cellRect.x).toBeCloseTo(expectedRect.x, 10);
        expect(cellRect.y).toBe(expectedRect.y);
        expect(cellRect.width).toBeCloseTo(expectedRect.width, 10);
        expect(cellRect.height).toBe(expectedRect.height);
      }
    }

    const headerMid = must(region.headers[2], 'header mid');
    expect(headerMid.rect.x).toBeCloseTo(tableX + must(colX[2], 'colX2'), 10);
    expect(headerMid.rect.y).toBe(0);
    expect(headerMid.rect.width).toBeCloseTo(fixture.midWidth, 10);
    expect(headerMid.rect.height).toBe(20);

    const badge0 = findOrThrow(
      region.extraBadges,
      (badge) => badge.rowId === fixture.row0,
      'nested badge0',
    );
    expect(badge0.rect.x).toBeCloseTo(tableX + must(colX[4], 'colX4'), 10);
    expect(badge0.rect.y).toBe(21);
    expect(badge0.rect.width).toBe(42);
    expect(badge0.rect.height).toBe(18);

    const drill = must(region.drillDownRect, 'nested drillDownRect');
    expect(drill.x).toBeCloseTo(tableX, 10);
    expect(drill.y).toBe(116);
    expect(drill.width).toBeCloseTo(fixture.expectedTotalWidth, 10);
    expect(drill.height).toBe(20);

    // Hit testing uses the translated table region too.
    const headerHit = expectTableHeaderHit(
      hitTestLayout(
        arena,
        headerMid.rect.x + 5,
        headerMid.rect.y + 5,
        makeCamera(),
      ),
    );
    expect(headerHit.tableId).toBe(tableId);
    expect(headerHit.colKey).toBe('mid');
    expect(headerHit.rect.x).toBeCloseTo(headerMid.rect.x, 10);
  });

  it('compiles header, ghost, badge, drill-down, and non-duplicated grid lines', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, fixture.meta)],
      { padding: 0, measurer: new TextMeasurer() },
    );
    const packet = compileSceneIR(arena, makeCamera(), reader, 7);
    const tableId = doc.rootId;
    const region = must(arena.getTableRegion(tableId), 'region');

    expect(packet.rev).toBe(7);
    expect(packet.contentSize).toEqual(arena.contentSize);

    // Header frames + runs.
    const headerFrames = packet.frames.filter(
      (frame) => frame.isHeader === true,
    );
    expect(headerFrames).toHaveLength(5);
    for (let i = 0; i < region.headers.length; i++) {
      const header = must(region.headers[i], `header ${i}`);
      const frame = must(headerFrames[i], `headerFrame ${i}`);
      expect(frame.nodeId).toBe(tableId);
      expect(frame.surface).toBe('bg');
      expect(frame.hue).toBe('blue');
      expect(frame.rect).toEqual(header.rect);
    }
    const headerRuns = packet.textRuns.filter(
      (run) =>
        run.nodeId === tableId &&
        run.colKey !== undefined &&
        run.rowId === undefined,
    );
    expect(headerRuns).toHaveLength(5);
    for (let i = 0; i < region.headers.length; i++) {
      const header = must(region.headers[i], `header ${i}`);
      const run = must(headerRuns[i], `headerRun ${i}`);
      expect(run.text).toBe(header.title);
      expect(run.colKey).toBe(header.colKey);
      expect(run.align).toBe(header.align);
      expect(run.mono).toBe(true);
      expect(run.multiline).toBe(false);
      expect(run.rect).toEqual(paddedRect(header.rect));
    }

    // Normal data cell frame/run.
    const normalRect = must(
      arena.getCellRect(tableId, fixture.row0, 'narrow'),
      'normal cell rect',
    );
    const normalFrame = findOrThrow(
      packet.frames,
      (frame) =>
        frame.nodeId === fixture.row0 &&
        frame.rect.x === normalRect.x &&
        frame.rect.y === normalRect.y,
      'normal cell frame',
    );
    expect(normalFrame.surface).toBe('inline');
    expect(normalFrame.hue).toBe('blue');
    expect(normalFrame.rect).toEqual(normalRect);
    const normalRun = findOrThrow(
      packet.textRuns,
      (run) =>
        run.nodeId === fixture.row0 &&
        run.colKey === 'narrow' &&
        run.rowId === fixture.row0,
      'normal cell run',
    );
    expect(normalRun.text).toBe('a');
    expect(normalRun.align).toBe('left');
    expect(normalRun.mono).toBe(true);
    expect(normalRun.rect).toEqual(paddedRect(normalRect));

    // Ghost frames and runs.
    const ghostFrames = packet.frames.filter(
      (frame) => frame.isGhost === true,
    );
    expect(ghostFrames).toHaveLength(2);
    for (const frame of ghostFrames) {
      expect(frame.surface).toBe('placeholder');
      expect(frame.hue).toBe('neutral');
    }
    const ghostMidRect = must(
      arena.getCellRect(tableId, fixture.row1, 'mid'),
      'ghost mid rect',
    );
    const ghostFixedRect = must(
      arena.getCellRect(tableId, fixture.row2, 'fixed'),
      'ghost fixed rect',
    );
    const ghostMidFrame = findOrThrow(
      ghostFrames,
      (frame) =>
        frame.rect.x === ghostMidRect.x &&
        frame.rect.y === ghostMidRect.y,
      'ghost mid frame',
    );
    expect(ghostMidFrame.rect).toEqual(ghostMidRect);
    const ghostFixedFrame = findOrThrow(
      ghostFrames,
      (frame) =>
        frame.rect.x === ghostFixedRect.x &&
        frame.rect.y === ghostFixedRect.y,
      'ghost fixed frame',
    );
    expect(ghostFixedFrame.rect).toEqual(ghostFixedRect);

    const ghostRuns = packet.textRuns.filter(
      (run) => run.isGhost === true,
    );
    expect(ghostRuns).toHaveLength(2);
    const ghostMidRun = findOrThrow(
      ghostRuns,
      (run) =>
        run.rowId === fixture.row1 && run.colKey === 'mid',
      'ghost mid run',
    );
    expect(ghostMidRun.text).toBe('ghost');
    expect(ghostMidRun.align).toBe('center');
    expect(ghostMidRun.mono).toBe(true);
    expect(ghostMidRun.nodeId).toBe(tableId);
    expect(ghostMidRun.rect).toEqual(paddedRect(ghostMidRect));
    const ghostFixedRun = findOrThrow(
      ghostRuns,
      (run) =>
        run.rowId === fixture.row2 && run.colKey === 'fixed',
      'ghost fixed run',
    );
    expect(ghostFixedRun.text).toBe('—');
    expect(ghostFixedRun.align).toBe('center');
    expect(ghostFixedRun.rect).toEqual(paddedRect(ghostFixedRect));

    // _extra badge frames/runs.
    const badgeFrames = packet.frames.filter(
      (frame) => frame.surface === 'badge',
    );
    expect(badgeFrames).toHaveLength(2);
    for (const frame of badgeFrames) {
      expect(frame.hue).toBe('amber');
      expect(frame.nodeId).toBe(tableId);
    }
    for (const badge of region.extraBadges) {
      const cellRect = badge.rect;
      const expectedFrameRect: Rect = {
        x: cellRect.x + 2,
        y: cellRect.y + 1,
        width: Math.max(4, cellRect.width - 4),
        height: Math.max(4, cellRect.height - 2),
      };
      const frame = findOrThrow(
        badgeFrames,
        (candidate) =>
          candidate.rect.x === expectedFrameRect.x &&
          candidate.rect.y === expectedFrameRect.y &&
          candidate.rect.width === expectedFrameRect.width &&
          candidate.rect.height === expectedFrameRect.height,
        `badge frame for row ${badge.rowId}`,
      );
      expect(frame.rect).toEqual(expectedFrameRect);
    }
    const badgeRuns = packet.textRuns.filter(
      (run) => run.badgeText !== undefined,
    );
    expect(badgeRuns).toHaveLength(2);
    const badgeRun3 = findOrThrow(
      badgeRuns,
      (run) => run.badgeText === '+3',
      'badge run +3',
    );
    expect(badgeRun3.text).toBe('+3');
    expect(badgeRun3.rowId).toBe(fixture.row0);
    expect(badgeRun3.colKey).toBe('_extra');
    expect(badgeRun3.hue).toBe('amber');
    expect(badgeRun3.align).toBe('center');
    expect(badgeRun3.mono).toBe(true);
    expect(badgeRun3.rect).toEqual(
      paddedRect(
        must(
          arena.getCellRect(tableId, fixture.row0, '_extra'),
          'extra cell rect row0',
        ),
      ),
    );
    const badgeRun1 = findOrThrow(
      badgeRuns,
      (run) => run.badgeText === '+1',
      'badge run +1',
    );
    expect(badgeRun1.rowId).toBe(fixture.row2);
    expect(badgeRun1.rect).toEqual(
      paddedRect(
        must(
          arena.getCellRect(tableId, fixture.row2, '_extra'),
          'extra cell rect row2',
        ),
      ),
    );

    // Drill-down frame and text run.
    const drillRect = must(region.drillDownRect, 'drillDownRect');
    const drillFrame = findOrThrow(
      packet.frames,
      (frame) => frame.surface === 'fill',
      'drill-down frame',
    );
    expect(drillFrame.nodeId).toBe(tableId);
    expect(drillFrame.hue).toBe('blue');
    expect(drillFrame.rect).toEqual(drillRect);
    const drillRun = findOrThrow(
      packet.textRuns,
      (run) => run.text.startsWith('▸ Focus'),
      'drill-down text run',
    );
    expect(drillRun.text).toBe('▸ Focus (25 rows, +20 more)');
    expect(drillRun.nodeId).toBe(tableId);
    expect(drillRun.align).toBe('center');
    expect(drillRun.mono).toBe(true);
    expect(drillRun.multiline).toBe(false);
    expect(drillRun.rect).toEqual(paddedRect(drillRect));

    // Grid lines: exact unique horizontal and vertical lines.
    const seen = new Set<string>();
    for (const line of packet.gridLines) {
      expect(line.color).toBe(DEFAULT_GRID_LINE_COLOR);
      const key = `${line.x1},${line.y1},${line.x2},${line.y2}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    const horizontal = packet.gridLines
      .filter((line) => line.y1 === line.y2 && line.x1 < line.x2)
      .map((line) => line.y1)
      .sort((a, b) => a - b);
    expect(horizontal).toEqual([39, 58, 77, 96, 115]);
    for (const line of packet.gridLines.filter(
      (item) => item.y1 === item.y2,
    )) {
      expect(line.x1).toBe(0);
      expect(line.x2).toBeCloseTo(fixture.expectedTotalWidth, 10);
    }
    const vertical = packet.gridLines.filter(
      (line) => line.x1 === line.x2 && line.y1 < line.y2,
    );
    expect(vertical).toHaveLength(4);
    for (let c = 0; c < 4; c++) {
      const expectedX =
        must(colXAt(fixture, c), `colX ${c}`) +
        must(fixture.expectedWidths[c], `width ${c}`);
      const line = findOrThrow(
        vertical,
        (item) => Math.abs(item.x1 - expectedX) < 1e-9,
        `vertical line ${c}`,
      );
      expect(line.y1).toBe(0);
      expect(line.y2).toBe(115);
    }
    expect(packet.gridLines).toHaveLength(9);
  });

  it('emits zero duplicate horizontal grid lines when maxPreviewRows is 0', () => {
    const doc = new TestDoc();
    const rows = Array.from({ length: 5 }, (_, i) =>
      doc.allocLeaf(`value-${i}`),
    );
    const reader = doc.build();
    const meta: DataTableMeta = {
      columns: [
        { key: 'left', title: 'left' },
        { key: 'right', title: 'right' },
      ],
      rowIds: rows,
      totalRows: 5,
      maxPreviewRows: 0,
      getCellText: () => 'abcd',
    };
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, meta)],
      { padding: 0, measurer: new TextMeasurer() },
    );
    const region = must(
      arena.getTableRegion(doc.rootId),
      'zero-preview region',
    );
    expect(region.visibleRowCount).toBe(0);
    expect(region.rows).toEqual([]);
    expect(region.rowY).toEqual([]);
    const drill = must(region.drillDownRect, 'zero-preview drillDownRect');
    expect(drill.y).toBe(21);
    expect(drill.height).toBe(20);
    expect(region.height).toBe(41);

    const packet = compileSceneIR(arena, makeCamera(), reader, 8);
    const horizontal = packet.gridLines.filter(
      (line) => line.y1 === line.y2,
    );
    expect(horizontal).toHaveLength(0);
    expect(
      packet.gridLines.some(
        (line) => line.y1 === 20 && line.y2 === 20,
      ),
    ).toBe(false);
    const seen = new Set<string>();
    for (const line of packet.gridLines) {
      const key = `${line.x1},${line.y1},${line.x2},${line.y2}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    expect(packet.frames.filter((frame) => frame.isHeader)).toHaveLength(2);
    expect(packet.frames.filter((frame) => frame.surface === 'inline')).toHaveLength(0);
    const drillFrame = findOrThrow(
      packet.frames,
      (frame) => frame.surface === 'fill',
      'zero-preview drill frame',
    );
    expect(drillFrame.rect).toEqual(drill);
    const drillRun = findOrThrow(
      packet.textRuns,
      (run) => run.text.startsWith('▸ Focus'),
      'zero-preview drill run',
    );
    expect(drillRun.text).toBe('▸ Focus (5 rows, +5 more)');
  });
});

function colXAt(fixture: TableFixture, index: number): number | undefined {
  let cursor = 0;
  for (let c = 0; c < index; c++) {
    const width = fixture.expectedWidths[c];
    if (width === undefined) return undefined;
    cursor += width + MICRO_GUTTER;
  }
  return cursor;
}

// ---------------------------------------------------------------------------
// 5. Empty containers, placeholders, decorations & ErrorNode blocks
// ---------------------------------------------------------------------------

describe('Empty containers, placeholders, decorations, and ErrorNode blocks', () => {
  it('never collapses empty containers below minimum placeholder dimensions', () => {
    const containerKinds: readonly ContainerKind[] = [
      'kv-grid',
      'matrix-grid',
      'inline-flow',
      'stack',
    ];
    const placeholders: readonly (string | undefined)[] = [
      undefined,
      '{}',
      '[]',
    ];

    for (const kind of containerKinds) {
      for (const placeholderText of placeholders) {
        const doc = new TestDoc();
        const reader = doc.build();
        const descriptor: PrimitiveDescriptor = {
          nodeId: doc.rootId,
          surface: 'none',
          decor: 'none',
          hue: 'neutral',
          container: kind,
          children: [],
          ...(placeholderText !== undefined ? { placeholderText } : {}),
        };
        const arena = computeArena(reader, [descriptor], { padding: 0 });
        const box = must(arena.getBox(doc.rootId), `${kind} empty box`);
        expect(box.rect.width).toBeGreaterThanOrEqual(
          MIN_PLACEHOLDER_WIDTH,
        );
        expect(box.rect.height).toBeGreaterThanOrEqual(
          MIN_PLACEHOLDER_HEIGHT,
        );
        expect(box.rect.width).toBeGreaterThanOrEqual(28);
        expect(box.rect.height).toBeGreaterThanOrEqual(18);
        expect(arena.getExtras(doc.rootId)?.isEmptyContainer).toBe(true);
      }
    }

    // Empty container with placeholder text emits placeholder frame/run.
    const doc = new TestDoc();
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        {
          nodeId: doc.rootId,
          surface: 'none',
          decor: 'none',
          hue: 'neutral',
          container: 'kv-grid',
          children: [],
          placeholderText: '{}',
        },
      ],
      { padding: 0 },
    );
    const packet = compileSceneIR(arena, makeCamera(), reader, 1);
    const frame = findOrThrow(
      packet.frames,
      (item) => item.nodeId === doc.rootId,
      'empty container placeholder frame',
    );
    expect(frame.surface).toBe('placeholder');
    const run = findOrThrow(
      packet.textRuns,
      (item) => item.nodeId === doc.rootId,
      'empty container placeholder run',
    );
    expect(run.text).toBe('{}');
    expect(run.isPlaceholder).toBe(true);
  });

  it('shifts children by decor insets for hint-bar and sbracket', () => {
    const doc = new TestDoc();
    const childId = doc.allocLeaf('x');
    const reader = doc.build();

    const hintArena = computeArena(
      reader,
      [
        container(doc.rootId, 'stack', [childId], {
          decor: 'hint-bar',
        }),
        leaf(childId),
      ],
      { padding: 0 },
    );
    const hintRoot = must(hintArena.getBox(doc.rootId), 'hint root');
    const hintChild = must(hintArena.getBox(childId), 'hint child');
    expect(hintChild.rect.x).toBe(hintRoot.rect.x + 8);
    expect(hintChild.rect.x - hintRoot.rect.x).toBe(8);
    expect(hintRoot.rect.width).toBeCloseTo(
      hintChild.rect.width + 8,
      10,
    );
    expect(hintChild.rect.y).toBe(hintRoot.rect.y);

    const bracketArena = computeArena(
      reader,
      [
        container(doc.rootId, 'stack', [childId], {
          decor: 'sbracket',
        }),
        leaf(childId),
      ],
      { padding: 0 },
    );
    const bracketRoot = must(bracketArena.getBox(doc.rootId), 'bracket root');
    const bracketChild = must(
      bracketArena.getBox(childId),
      'bracket child',
    );
    expect(bracketChild.rect.x).toBe(bracketRoot.rect.x + 10);
    expect(bracketChild.rect.x - bracketRoot.rect.x).toBe(10);
    expect(
      bracketRoot.rect.width - bracketChild.rect.width,
    ).toBeCloseTo(20, 10);
    expect(
      bracketRoot.rect.x +
        bracketRoot.rect.width -
        (bracketChild.rect.x + bracketChild.rect.width),
    ).toBeCloseTo(10, 10);
  });

  it('lays out ErrorNode in a stack and emits error frame and text run', () => {
    const doc = new TestDoc();
    const errorId = doc.allocLeaf('!');
    const normalId = doc.allocLeaf('ok');
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', [errorId, normalId]),
      leaf(errorId, undefined, {
        surface: 'error',
        hue: 'red',
        diagnosticSeverity: 'error',
      }),
      leaf(normalId),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const errorBox = must(arena.getBox(errorId), 'errorBox');
    const normalBox = must(arena.getBox(normalId), 'normalBox');
    expect(errorBox.rect.width).toBeGreaterThanOrEqual(28);
    expect(errorBox.rect.height).toBeGreaterThanOrEqual(18);
    expect(errorBox.rect.width).toBe(28);
    expect(errorBox.rect.height).toBe(18);
    expect(normalBox.rect.y).toBe(
      errorBox.rect.y + errorBox.rect.height + MICRO_GUTTER,
    );

    const packet = compileSceneIR(arena, makeCamera(), reader, 1);
    const frame = findOrThrow(
      packet.frames,
      (item) => item.nodeId === errorId,
      'error frame',
    );
    expect(frame.surface).toBe('error');
    expect(frame.hue).toBe('red');
    expect(frame.diagnosticSeverity).toBe('error');
    expect(frame.rect).toEqual(errorBox.rect);
    const run = findOrThrow(
      packet.textRuns,
      (item) => item.nodeId === errorId,
      'error run',
    );
    expect(run.isError).toBe(true);
    expect(run.text).toBe('!');
    expect(run.hue).toBe('red');
  });

  it('lays out ErrorNode inside a wrapping inline-flow with maxWidth', () => {
    const doc = new TestDoc();
    const errorShortId = doc.allocLeaf('!');
    const normalId = doc.allocLeaf('ok');
    const errorLongText = 'E'.repeat(20);
    const errorLongId = doc.allocLeaf(errorLongText);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'inline-flow', [
        errorShortId,
        normalId,
        errorLongId,
      ]),
      leaf(errorShortId, undefined, {
        surface: 'error',
        hue: 'red',
        diagnosticSeverity: 'error',
      }),
      leaf(normalId),
      leaf(errorLongId, undefined, {
        surface: 'error',
        hue: 'red',
        diagnosticSeverity: 'error',
      }),
    ];
    const arena = computeArena(reader, descriptors, {
      padding: 0,
      maxWidth: 52,
    });
    const shortBox = must(arena.getBox(errorShortId), 'short error box');
    const normalBox = must(arena.getBox(normalId), 'normal box');
    const longBox = must(arena.getBox(errorLongId), 'long error box');

    expect(shortBox.rect.width).toBeGreaterThanOrEqual(28);
    expect(shortBox.rect.height).toBeGreaterThanOrEqual(18);
    expect(longBox.rect.width).toBeGreaterThanOrEqual(28);
    expect(longBox.rect.height).toBeGreaterThanOrEqual(18);
    expect(longBox.rect.height).toBeGreaterThan(shortBox.rect.height);
    expect(longBox.rect.y).toBeGreaterThan(shortBox.rect.y);
    expect(longBox.rect.y).toBe(
      shortBox.rect.y +
        shortBox.rect.height +
        MICRO_GUTTER,
    );
    expect(normalBox.rect.y).toBe(shortBox.rect.y);
    expect(normalBox.rect.x).toBe(
      shortBox.rect.x + shortBox.rect.width + MICRO_GUTTER,
    );
    expect(longBox.rect.x).toBe(arena.getBox(doc.rootId)?.rect.x);
    expect(arena.getExtras(errorLongId)?.textMetrics?.lineCount).toBe(4);

    const packet = compileSceneIR(arena, makeCamera(), reader, 2);
    for (const id of [errorShortId, errorLongId]) {
      const frame = findOrThrow(
        packet.frames,
        (item) => item.nodeId === id,
        `error frame ${id}`,
      );
      expect(frame.surface).toBe('error');
      expect(frame.hue).toBe('red');
      expect(frame.diagnosticSeverity).toBe('error');
      const run = findOrThrow(
        packet.textRuns,
        (item) => item.nodeId === id,
        `error run ${id}`,
      );
      expect(run.isError).toBe(true);
      expect(run.hue).toBe('red');
    }
    const longRun = findOrThrow(
      packet.textRuns,
      (item) => item.nodeId === errorLongId,
      'long error run',
    );
    expect(longRun.text).toBe(errorLongText);
    expect(longRun.multiline).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 6. Multiline string last-line coordinates
// ---------------------------------------------------------------------------

describe('Multiline string exact last-line coordinates', () => {
  it('tracks lastLineEndX and lastLineBaselineY through KV-grid and SceneIR', () => {
    const doc = new TestDoc();
    const keyId = doc.allocLeaf('k');
    const text = 'this first line is quite long\nhi';
    const strId = doc.allocLeaf(text);
    const reader = doc.build();
    const measurer = new TextMeasurer();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', [keyId, strId]),
      leaf(keyId),
      leaf(strId, undefined, { decor: 'quotes' }),
    ];
    const arena = computeArena(reader, descriptors, {
      padding: 0,
      measurer,
    });
    const box = must(arena.getBox(strId), 'quoted string box');
    const extras = must(arena.getExtras(strId), 'quoted string extras');
    const firstLineWidth = measurer.measure(
      'this first line is quite long',
      true,
    ).width;
    expect(box.rect.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    expect(box.rect.width).toBeCloseTo(
      firstLineWidth + DECOR_QUOTES_X * 2,
      10,
    );

    const expectedEndX =
      box.rect.x + DECOR_QUOTES_X + 2 * DEFAULT_CHAR_WIDTH;
    expect(extras.lastLineEndX).toBeCloseTo(expectedEndX, 10);
    expect(extras.lastLineEndX ?? 0).toBeLessThan(
      box.rect.x + box.rect.width - DECOR_QUOTES_X,
    );
    expect(
      (box.rect.x + box.rect.width - DECOR_QUOTES_X) -
        (extras.lastLineEndX ?? 0),
    ).toBeGreaterThan(100);

    const expectedBaseline =
      box.rect.y +
      DEFAULT_LINE_HEIGHT +
      measurer.getBaselineOffset();
    expect(extras.lastLineBaselineY).toBeCloseTo(expectedBaseline, 10);
    expect(extras.lastLineBaselineY ?? 0).toBeGreaterThan(
      box.rect.y + DEFAULT_LINE_HEIGHT,
    );
    expect(extras.lastLineBaselineY ?? 0).toBeLessThan(
      box.rect.y + 2 * DEFAULT_LINE_HEIGHT,
    );
    expect(extras.textMetrics?.lineCount).toBe(2);
    expect(extras.textRect?.x).toBe(box.rect.x + DECOR_QUOTES_X);

    const packet = compileSceneIR(arena, makeCamera(), reader, 3);
    const decor = findOrThrow(
      packet.decors,
      (item) => item.nodeId === strId && item.kind === 'quotes',
      'quotes decor',
    );
    expect(decor.rect).toEqual(box.rect);
    expect(decor.lastLineEndX).toBeCloseTo(expectedEndX, 10);
    expect(decor.lastLineEndX).toBe(extras.lastLineEndX);
    expect(decor.lastLineBaselineY).toBeCloseTo(
      expectedBaseline,
      10,
    );
    expect(decor.lastLineBaselineY).toBe(extras.lastLineBaselineY);
    const run = findOrThrow(
      packet.textRuns,
      (item) => item.nodeId === strId,
      'quoted string run',
    );
    expect(run.text).toBe(text);
    expect(run.multiline).toBe(true);
  });

  it('places lastLineEndX at textRect.x for a trailing newline', () => {
    const doc = new TestDoc();
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      leaf(doc.rootId, 'abc\n'),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const box = must(arena.getBox(doc.rootId), 'trailing newline box');
    const extras = must(arena.getExtras(doc.rootId), 'trailing extras');
    expect(extras.textMetrics?.lineCount).toBe(2);
    expect(box.rect.height).toBe(2 * DEFAULT_LINE_HEIGHT);
    const textRect = must(extras.textRect, 'trailing textRect');
    expect(textRect.x).toBe(box.rect.x + CELL_PAD_X);
    expect(extras.lastLineEndX).toBe(textRect.x);
  });
});

// ---------------------------------------------------------------------------
// 7. Level B CustomPainter, Level C DomSlotDescriptor, safety & cycles
// ---------------------------------------------------------------------------

describe('CustomPainter, DomSlotDescriptor, transactional safety, and cycle guard', () => {
  it('uses CustomPainter measure, emits customPainterId, and routes local hit-tests', () => {
    const doc = new TestDoc();
    const reader = doc.build();
    let measuredNodeId: NodeId | undefined;
    const hitCalls: { localX: number; localY: number; nodeId: NodeId }[] = [];
    const painter: CustomPainter = {
      id: 'painter-1',
      measure(_reader, nodeId, _maxWidth, _maxHeight) {
        measuredNodeId = nodeId;
        return { width: 120, height: 80 };
      },
      paint(_ctx, _rect, _reader, _nodeId, _palette) {
        // Not invoked by layout/scene compilation.
      },
      hitTest(localX, localY, rect, _reader, nodeId) {
        hitCalls.push({ localX, localY, nodeId });
        if (
          localX >= 10 &&
          localX <= 20 &&
          localY >= 5 &&
          localY <= 15
        ) {
          return { kind: 'node', nodeId, rect, editable: true };
        }
        return null;
      },
    };
    const arena = computeArena(
      reader,
      [
        leaf(doc.rootId, undefined, {
          surface: 'none',
          customPainterId: 'painter-1',
        }),
      ],
      {
        padding: 8,
        customPainters: new Map([['painter-1', painter]]),
      },
    );
    const box = must(arena.getBox(doc.rootId), 'custom painter box');
    expect(measuredNodeId).toBe(doc.rootId);
    expect(box.rect).toEqual({
      x: 8,
      y: 8,
      width: 120,
      height: 80,
    });
    expect(box.descriptor.customPainterId).toBe('painter-1');

    const packet = compileSceneIR(arena, makeCamera(), reader, 1);
    const frame = findOrThrow(
      packet.frames,
      (item) => item.nodeId === doc.rootId,
      'custom painter frame',
    );
    expect(frame.customPainterId).toBe('painter-1');
    expect(frame.rect).toEqual(box.rect);
    expect(
      packet.textRuns.some((run) => run.nodeId === doc.rootId),
    ).toBe(false);

    const intercepted = expectNodeHit(
      arena.hitTest(8 + 15, 8 + 10, makeCamera()),
    );
    expect(intercepted.nodeId).toBe(doc.rootId);
    expect(intercepted.rect).toEqual(box.rect);
    expect(intercepted.editable).toBe(true);
    const lastCall = must(hitCalls[hitCalls.length - 1], 'last hit call');
    expect(lastCall.localX).toBe(15);
    expect(lastCall.localY).toBe(10);
    expect(lastCall.nodeId).toBe(doc.rootId);

    const fallback = expectNodeHit(
      arena.hitTest(8 + 50, 8 + 50, makeCamera()),
    );
    expect(fallback.nodeId).toBe(doc.rootId);
    expect(fallback.rect).toEqual(box.rect);
    expect(fallback.editable).toBe(false);
    const fallbackCall = must(hitCalls[hitCalls.length - 1], 'fallback call');
    expect(fallbackCall.localX).toBe(50);
    expect(fallbackCall.localY).toBe(50);
  });

  it('uses DomSlotDescriptor measure and emits/culls SceneWidgetSlot', () => {
    const doc = new TestDoc();
    const reader = doc.build();
    let measuredNodeId: NodeId | undefined;
    const slot: DomSlotDescriptor = {
      poolKey: 'pool-1',
      measure(_reader, nodeId, _maxWidth) {
        measuredNodeId = nodeId;
        return { width: 90, height: 50 };
      },
      mount() {},
      update() {},
      unmount() {},
    };
    const arena = computeArena(
      reader,
      [
        leaf(doc.rootId, undefined, {
          surface: 'none',
          domSlotId: 'slot-1',
        }),
      ],
      {
        padding: 8,
        domSlots: new Map([['slot-1', slot]]),
      },
    );
    const box = must(arena.getBox(doc.rootId), 'dom slot box');
    expect(measuredNodeId).toBe(doc.rootId);
    expect(box.rect).toEqual({
      x: 8,
      y: 8,
      width: 90,
      height: 50,
    });
    expect(box.descriptor.domSlotId).toBe('slot-1');

    const inView = compileSceneIR(arena, makeCamera(), reader, 1);
    expect(inView.widgetSlots).toEqual([
      {
        nodeId: doc.rootId,
        domSlotId: 'slot-1',
        rect: box.rect,
      },
    ]);

    const offView = compileSceneIR(
      arena,
      makeCamera({ x: 5000, y: 5000 }),
      reader,
      2,
    );
    expect(offView.widgetSlots).toEqual([]);
  });

  it('preserves previous layout state when describer throws', () => {
    const doc = new TestDoc();
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      leaf(doc.rootId, 'keep'),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const oldSize = arena.contentSize;
    const oldBox = must(arena.getBox(doc.rootId), 'old box');
    const oldRect = oldBox.rect;
    const oldDescriptor = oldBox.descriptor;
    expect(oldSize).toEqual({
      width: 4 * DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2,
      height: DEFAULT_LINE_HEIGHT,
    });

    // Throw after the root and first child have already been measured in the
    // transient local maps, proving no half-mutated state leaks to the arena.
    let describerCalls = 0;
    expect(() =>
      arena.compute(
        reader,
        (_reader, nodeId) => {
          describerCalls++;
          if (nodeId === doc.rootId) {
            return container(doc.rootId, 'stack', [9001, 9002]);
          }
          if (nodeId === 9001) {
            return leaf(9001, 'partial');
          }
          throw new Error('describer exploded');
        },
        { padding: 0 },
      ),
    ).toThrow('describer exploded');
    expect(describerCalls).toBe(3);

    expect(arena.contentSize).toEqual(oldSize);
    expect(arena.rootId).toBe(doc.rootId);
    const retainedBox = must(
      arena.getBox(doc.rootId),
      'retained box',
    );
    expect(retainedBox.rect).toEqual(oldRect);
    expect(retainedBox.descriptor).toBe(oldDescriptor);
    const hit = expectNodeHit(
      arena.hitTest(oldRect.x + 1, oldRect.y + 1, makeCamera()),
    );
    expect(hit.nodeId).toBe(doc.rootId);
  });

  it('terminates cycle-guarded cyclic descriptor children without corrupting the ancestor box', () => {
    const doc = new TestDoc();
    const leafId = doc.allocLeaf('leaf');
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', [leafId, doc.rootId]),
      leaf(leafId),
    ];

    const arena = computeArena(reader, descriptors, { padding: 0 });
    const rootBox = must(arena.getBox(doc.rootId), 'cycle root box');
    const leafBox = must(arena.getBox(leafId), 'cycle leaf box');
    const leafWidth = 4 * DEFAULT_CHAR_WIDTH + CELL_PAD_X * 2;

    expect(rootBox.nodeId).toBe(doc.rootId);
    expect(rootBox.descriptor.container).toBe('stack');
    expect(rootBox.descriptor.surface).toBe('none');
    expect(rootBox.rect.x).toBe(0);
    expect(rootBox.rect.y).toBe(0);
    expect(rootBox.rect.width).toBeCloseTo(leafWidth, 10);
    expect(rootBox.rect.height).toBe(
      2 * DEFAULT_LINE_HEIGHT + MICRO_GUTTER,
    );
    expect(rootBox.rect.height).toBe(37);
    expect(leafBox.rect.x).toBe(0);
    expect(leafBox.rect.y).toBe(0);
    expect(leafBox.rect.width).toBeCloseTo(leafWidth, 10);
    expect(leafBox.rect.height).toBe(18);
    expect(arena.allBoxes().map((box) => box.nodeId)).toEqual([
      doc.rootId,
      leafId,
    ]);
  });
});

// ---------------------------------------------------------------------------
// 8. Viewport culling
// ---------------------------------------------------------------------------

describe('Viewport culling with 200px buffer', () => {
  function buildStack200(): {
    reader: DocReader;
    arena: LayoutArena;
    rows: readonly NodeId[];
  } {
    const doc = new TestDoc();
    const rows = Array.from({ length: 200 }, (_, i) =>
      doc.allocLeaf(`row-${i}`),
    );
    doc.setRootChildren(rows);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', rows),
      ...rows.map((id) => leaf(id)),
    ];
    const arena = computeArena(reader, descriptors, { padding: 8 });
    return { reader, arena, rows };
  }

  it('culls rows inside the top viewport and leaves off-screen rows untouched', () => {
    expect(VIEWPORT_CULL_BUFFER).toBe(200);
    const { reader, arena, rows } = buildStack200();
    const rootBox = must(arena.getBox(arena.rootId), 'stack root');
    expect(rootBox.rect.height).toBe(
      200 * DEFAULT_LINE_HEIGHT + 199 * MICRO_GUTTER,
    );
    expect(rootBox.rect.height).toBe(3799);
    expect(rootBox.rect.height).toBeGreaterThan(3700);
    expect(arena.contentSize.height).toBe(3799 + 16);

    const cameraTop: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 600,
      viewportHeight: 400,
    };
    expect(computeCullRect(cameraTop)).toEqual({
      x: -200,
      y: -200,
      width: 1000,
      height: 800,
    });

    const packet = compileSceneIR(arena, cameraTop, reader, 1);
    // Rows with y < cullBottom (600): indices 0..31 (row31 y=597).
    expect(packet.frames).toHaveLength(32);
    expect(packet.textRuns).toHaveLength(32);
    for (let i = 0; i < 32; i++) {
      const rowId = must(rows[i], `row ${i}`);
      const frame = must(packet.frames[i], `frame ${i}`);
      const run = must(packet.textRuns[i], `run ${i}`);
      expect(frame.nodeId).toBe(rowId);
      expect(frame.rect.y).toBe(8 + i * 19);
      expect(run.nodeId).toBe(rowId);
    }
    const row0Id = must(rows[0], 'row0');
    expect(
      packet.frames.some((frame) => frame.nodeId === row0Id),
    ).toBe(true);
    expect(
      packet.textRuns.some((run) => run.nodeId === row0Id),
    ).toBe(true);

    const offScreenId = must(rows[50], 'row50');
    const offScreenBox = must(arena.getBox(offScreenId), 'row50 box');
    expect(offScreenBox.rect.y).toBeGreaterThan(700);
    expect(
      packet.frames.some((frame) => frame.nodeId === offScreenId),
    ).toBe(false);
    expect(
      packet.textRuns.some((run) => run.nodeId === offScreenId),
    ).toBe(false);
    expect(
      packet.decors.some((decor) => decor.nodeId === offScreenId),
    ).toBe(false);
    expect(
      packet.gridLines.some(
        (line) => line.y1 > 600 || line.y2 > 600,
      ),
    ).toBe(false);
    expect(packet.decors).toEqual([]);
    expect(packet.gridLines).toEqual([]);
  });

  it('emits middle rows and culls top rows when scrolled to y=2000', () => {
    const { reader, arena, rows } = buildStack200();
    const camera: FrameCamera = {
      x: 0,
      y: 2000,
      zoom: 1,
      viewportWidth: 600,
      viewportHeight: 400,
    };
    expect(computeCullRect(camera)).toEqual({
      x: -200,
      y: 1800,
      width: 1000,
      height: 800,
    });
    const packet = compileSceneIR(arena, camera, reader, 2);
    // Rows intersecting [1800, 2600): 94..136 inclusive => 43 rows.
    expect(packet.frames).toHaveLength(43);
    expect(packet.textRuns).toHaveLength(43);
    for (let i = 0; i < 43; i++) {
      const rowIndex = 94 + i;
      const rowId = must(rows[rowIndex], `row ${rowIndex}`);
      const frame = must(packet.frames[i], `frame ${rowIndex}`);
      expect(frame.nodeId).toBe(rowId);
      expect(frame.rect.y).toBe(8 + rowIndex * 19);
    }
    for (const topIndex of [0, 50, 93]) {
      const id = must(rows[topIndex], `top row ${topIndex}`);
      expect(
        packet.frames.some((frame) => frame.nodeId === id),
      ).toBe(false);
      expect(
        packet.textRuns.some((run) => run.nodeId === id),
      ).toBe(false);
    }
    for (const midIndex of [100, 120, 136]) {
      const id = must(rows[midIndex], `mid row ${midIndex}`);
      expect(
        packet.frames.some((frame) => frame.nodeId === id),
      ).toBe(true);
      expect(
        packet.textRuns.some((run) => run.nodeId === id),
      ).toBe(true);
    }
    const bottomId = must(rows[137], 'row137');
    expect(
      packet.frames.some((frame) => frame.nodeId === bottomId),
    ).toBe(false);
  });

  it('scales the world cull rect by 2x at zoom 0.5', () => {
    const { reader, arena, rows } = buildStack200();
    const camera: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 0.5,
      viewportWidth: 600,
      viewportHeight: 400,
    };
    expect(computeCullRect(camera)).toEqual({
      x: -400,
      y: -400,
      width: 2000,
      height: 1600,
    });
    const packet = compileSceneIR(arena, camera, reader, 3);
    // cullBottom = 1200; rows 0..62 (row62 y=1186) fit.
    expect(packet.frames).toHaveLength(63);
    expect(packet.textRuns).toHaveLength(63);
    for (let i = 0; i < 63; i++) {
      const rowId = must(rows[i], `zoom row ${i}`);
      const frame = must(packet.frames[i], `zoom frame ${i}`);
      expect(frame.nodeId).toBe(rowId);
    }
    const row40 = must(rows[40], 'row40');
    const row62 = must(rows[62], 'row62');
    const row63 = must(rows[63], 'row63');
    expect(
      packet.frames.some((frame) => frame.nodeId === row40),
    ).toBe(true);
    expect(
      packet.frames.some((frame) => frame.nodeId === row62),
    ).toBe(true);
    expect(
      packet.frames.some((frame) => frame.nodeId === row63),
    ).toBe(false);
    expect(
      packet.textRuns.some((run) => run.nodeId === row63),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 9. Hit-testing priority & O(D log C) tree accuracy
// ---------------------------------------------------------------------------

describe('Hit-testing priority and tree accuracy', () => {
  it('resolves DataTable hit priorities for headers, badges, drill-down, cells, and ghosts', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, fixture.meta)],
      { padding: 0, measurer: new TextMeasurer() },
    );
    const tableId = doc.rootId;
    const region = must(arena.getTableRegion(tableId), 'region');
    const camera = makeCamera();

    const headerMid = must(region.headers[2], 'headerMid');
    const headerHit = expectTableHeaderHit(
      hitTestLayout(
        arena,
        headerMid.rect.x + headerMid.rect.width / 2,
        headerMid.rect.y + headerMid.rect.height / 2,
        camera,
      ),
    );
    expect(headerHit.tableId).toBe(tableId);
    expect(headerHit.colKey).toBe('mid');
    expect(headerHit.rect).toEqual(headerMid.rect);

    const extraRect = must(
      arena.getCellRect(tableId, fixture.row0, '_extra'),
      'extra badge rect',
    );
    const badgeHit = expectExtraBadgeHit(
      arena.hitTest(
        extraRect.x + extraRect.width / 2,
        extraRect.y + extraRect.height / 2,
        camera,
      ),
    );
    expect(badgeHit.tableId).toBe(tableId);
    expect(badgeHit.rowId).toBe(fixture.row0);
    expect(badgeHit.rect).toEqual(extraRect);

    const drillRect = must(region.drillDownRect, 'drillDownRect');
    const drillHit = expectDrillDownHit(
      arena.hitTest(
        drillRect.x + drillRect.width / 2,
        drillRect.y + drillRect.height / 2,
        camera,
      ),
    );
    expect(drillHit.nodeId).toBe(tableId);
    expect(drillHit.rect).toEqual(drillRect);

    const normalRect = must(
      arena.getCellRect(tableId, fixture.row0, 'narrow'),
      'normal cell rect',
    );
    const normalHit = expectCellHit(
      arena.hitTest(
        normalRect.x + normalRect.width / 2,
        normalRect.y + normalRect.height / 2,
        camera,
      ),
    );
    expect(normalHit.tableId).toBe(tableId);
    expect(normalHit.rowId).toBe(fixture.row0);
    expect(normalHit.colKey).toBe('narrow');
    expect(normalHit.cellNodeId).toBe(fixture.row0);
    expect(normalHit.isGhost).toBe(false);
    expect(normalHit.rect).toEqual(normalRect);

    const ghostRect = must(
      arena.getCellRect(tableId, fixture.row1, 'mid'),
      'ghost cell rect',
    );
    const ghostHit = expectCellHit(
      arena.hitTest(
        ghostRect.x + ghostRect.width / 2,
        ghostRect.y + ghostRect.height / 2,
        camera,
      ),
    );
    expect(ghostHit.tableId).toBe(tableId);
    expect(ghostHit.rowId).toBe(fixture.row1);
    expect(ghostHit.colKey).toBe('mid');
    expect(ghostHit.isGhost).toBe(true);
    expect(ghostHit.cellNodeId).toBeUndefined();
    expect(ghostHit.rect).toEqual(ghostRect);
  });

  it('hits the deepest leaf through KV-grid -> matrix-grid -> editable scalar', () => {
    const doc = new TestDoc();
    const keyId = doc.allocLeaf('long_key_name');
    const matrixId = doc.allocContainer();
    const scalars = Array.from({ length: 4 }, (_, i) =>
      doc.allocLeaf(`s${i}`),
    );
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', [keyId, matrixId]),
      leaf(keyId),
      container(matrixId, 'matrix-grid', scalars, { columns: 2 }),
      ...scalars.map((id) => leaf(id, undefined, { editable: true })),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const s1 = must(scalars[1], 'scalar1');
    const s1Box = must(arena.getBox(s1), 'scalar1 box');
    const hit = expectNodeHit(
      arena.hitTest(
        s1Box.rect.x + 5,
        s1Box.rect.y + 5,
        makeCamera(),
      ),
    );
    expect(hit.nodeId).toBe(s1);
    expect(hit.rect).toEqual(s1Box.rect);
    expect(hit.editable).toBe(true);

    const s3 = must(scalars[3], 'scalar3');
    const s3Box = must(arena.getBox(s3), 'scalar3 box');
    const hitRow1 = expectNodeHit(
      arena.hitTest(
        s3Box.rect.x + s3Box.rect.width - 2,
        s3Box.rect.y + s3Box.rect.height - 2,
        makeCamera(),
      ),
    );
    expect(hitRow1.nodeId).toBe(s3);
    expect(hitRow1.rect).toEqual(s3Box.rect);
    expect(hitRow1.editable).toBe(true);
  });

  it('hits the KV-grid left key along the full stretched tall row', () => {
    const doc = new TestDoc();
    const key0 = doc.allocLeaf('a');
    const val0 = doc.allocLeaf('v');
    const key1 = doc.allocLeaf('long_key_name');
    const tallRows = Array.from({ length: 10 }, (_, i) =>
      doc.allocLeaf(`t${i}`),
    );
    const tallId = doc.allocContainer(tallRows);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', [key0, val0, key1, tallId]),
      leaf(key0),
      leaf(val0),
      leaf(key1),
      container(tallId, 'stack', tallRows),
      ...tallRows.map((id) => leaf(id)),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const key1Box = must(arena.getBox(key1), 'key1Box');
    const tallBox = must(arena.getBox(tallId), 'tallBox');
    expect(key1Box.rect.height).toBe(tallBox.rect.height);
    expect(key1Box.rect.height).toBe(189);

    const hit = expectNodeHit(
      arena.hitTest(
        key1Box.rect.x + 10,
        key1Box.rect.y + key1Box.rect.height - 10,
        makeCamera(),
      ),
    );
    expect(hit.nodeId).toBe(key1);
    expect(hit.rect).toEqual(key1Box.rect);

    const lastRowId = must(tallRows[9], 'last tall row');
    const lastRowBox = must(arena.getBox(lastRowId), 'last tall row box');
    const valueHit = expectNodeHit(
      arena.hitTest(
        tallBox.rect.x + 5,
        tallBox.rect.y + tallBox.rect.height - 10,
        makeCamera(),
      ),
    );
    expect(valueHit.nodeId).toBe(lastRowId);
    expect(valueHit.rect).toEqual(lastRowBox.rect);
  });

  it('returns the container itself for hint-bar and sbracket decor insets', () => {
    const doc = new TestDoc();
    const childId = doc.allocLeaf('x');
    const reader = doc.build();

    const hintArena = computeArena(
      reader,
      [
        container(doc.rootId, 'stack', [childId], {
          decor: 'hint-bar',
        }),
        leaf(childId),
      ],
      { padding: 0 },
    );
    const hintRoot = must(hintArena.getBox(doc.rootId), 'hintRoot');
    const hintHit = expectNodeHit(
      hintArena.hitTest(
        hintRoot.rect.x + 3,
        hintRoot.rect.y + hintRoot.rect.height / 2,
        makeCamera(),
      ),
    );
    expect(hintHit.nodeId).toBe(doc.rootId);
    expect(hintHit.rect).toEqual(hintRoot.rect);
    expect(hintHit.editable).toBe(false);

    const bracketArena = computeArena(
      reader,
      [
        container(doc.rootId, 'stack', [childId], {
          decor: 'sbracket',
        }),
        leaf(childId),
      ],
      { padding: 0 },
    );
    const bracketRoot = must(
      bracketArena.getBox(doc.rootId),
      'bracketRoot',
    );
    const bracketChild = must(
      bracketArena.getBox(childId),
      'bracketChild',
    );
    const leftInset = expectNodeHit(
      bracketArena.hitTest(
        bracketRoot.rect.x + 4,
        bracketRoot.rect.y + bracketRoot.rect.height / 2,
        makeCamera(),
      ),
    );
    expect(leftInset.nodeId).toBe(doc.rootId);
    expect(leftInset.rect).toEqual(bracketRoot.rect);
    const rightInsetX =
      bracketChild.rect.x + bracketChild.rect.width + 4;
    const rightInset = expectNodeHit(
      bracketArena.hitTest(
        rightInsetX,
        bracketRoot.rect.y + bracketRoot.rect.height / 2,
        makeCamera(),
      ),
    );
    expect(rightInset.nodeId).toBe(doc.rootId);
    expect(rightInset.rect).toEqual(bracketRoot.rect);
  });

  it('hits wrapped mixed-height inline-flow items and falls back to the container under short siblings', () => {
    const doc = new TestDoc();
    const tallId = doc.allocLeaf('a\nb\nc');
    const shortId = doc.allocLeaf('xy');
    const nextId = doc.allocLeaf('z');
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'inline-flow', [tallId, shortId, nextId]),
      leaf(tallId, undefined, { multiline: true }),
      leaf(shortId),
      leaf(nextId),
    ];
    const arena = computeArena(reader, descriptors, {
      padding: 0,
      maxWidth: 45,
    });
    const rootBox = must(arena.getBox(doc.rootId), 'flow root');
    const tallBox = must(arena.getBox(tallId), 'tall box');
    const shortBox = must(arena.getBox(shortId), 'short box');
    const nextBox = must(arena.getBox(nextId), 'next box');

    expect(rootBox.rect.width).toBeCloseTo(38.6, 10);
    expect(rootBox.rect.height).toBe(73);
    expect(tallBox.rect).toEqual({
      x: 0,
      y: 0,
      width: tallBox.rect.width,
      height: 54,
    });
    expect(tallBox.rect.width).toBeCloseTo(15.2, 10);
    expect(shortBox.rect.y).toBe(0);
    expect(shortBox.rect.x).toBeCloseTo(15.2 + MICRO_GUTTER, 10);
    expect(shortBox.rect.width).toBeCloseTo(22.4, 10);
    expect(shortBox.rect.height).toBe(18);
    expect(nextBox.rect.x).toBe(0);
    expect(nextBox.rect.y).toBe(54 + MICRO_GUTTER);
    expect(nextBox.rect.y).toBe(55);
    expect(nextBox.rect.width).toBeCloseTo(15.2, 10);
    expect(nextBox.rect.height).toBe(18);

    // Exact hit on the tall item's lower half.
    const tallHit = expectNodeHit(
      arena.hitTest(
        tallBox.rect.x + 5,
        tallBox.rect.y + 45,
        makeCamera(),
      ),
    );
    expect(tallHit.nodeId).toBe(tallId);
    expect(tallHit.rect).toEqual(tallBox.rect);

    // Empty space under the short sibling on line 0 returns the container.
    const fallbackHit = expectNodeHit(
      arena.hitTest(
        shortBox.rect.x + 10,
        shortBox.rect.y + 30,
        makeCamera(),
      ),
    );
    expect(fallbackHit.nodeId).toBe(doc.rootId);
    expect(fallbackHit.rect).toEqual(rootBox.rect);
    expect(fallbackHit.editable).toBe(false);

    // Line 1 item is hit normally.
    const nextHit = expectNodeHit(
      arena.hitTest(
        nextBox.rect.x + 5,
        nextBox.rect.y + 5,
        makeCamera(),
      ),
    );
    expect(nextHit.nodeId).toBe(nextId);
    expect(nextHit.rect).toEqual(nextBox.rect);
  });

  it('returns none outside the root bounds', () => {
    const doc = new TestDoc();
    const reader = doc.build();
    const arena = computeArena(reader, [leaf(doc.rootId, 'x')], {
      padding: 0,
    });
    const box = must(arena.getBox(doc.rootId), 'root box');
    expect(arena.hitTest(-1, box.rect.y + 1, makeCamera())).toEqual({
      kind: 'none',
    });
    expect(arena.hitTest(box.rect.x + 1, -1, makeCamera())).toEqual({
      kind: 'none',
    });
    expect(
      arena.hitTest(
        box.rect.x + box.rect.width,
        box.rect.y + 1,
        makeCamera(),
      ),
    ).toEqual({ kind: 'none' });
    expect(
      arena.hitTest(
        box.rect.x + 1,
        box.rect.y + box.rect.height,
        makeCamera(),
      ),
    ).toEqual({ kind: 'none' });
    const inside = expectNodeHit(
      arena.hitTest(
        box.rect.x + 1,
        box.rect.y + 1,
        makeCamera(),
      ),
    );
    expect(inside.nodeId).toBe(doc.rootId);
  });

  it('hits rows 0, 999, and 1999 in a 2000-row stack in sub-millisecond time', () => {
    const doc = new TestDoc();
    const rows = Array.from({ length: 2000 }, (_, i) =>
      doc.allocLeaf(`r${i}`),
    );
    doc.setRootChildren(rows);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', rows),
      ...rows.map((id) => leaf(id, undefined, { editable: true })),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const rootBox = must(arena.getBox(doc.rootId), '2000 stack root');
    expect(rootBox.rect.height).toBe(
      2000 * DEFAULT_LINE_HEIGHT + 1999 * MICRO_GUTTER,
    );
    expect(rootBox.rect.height).toBe(37999);

    const camera = makeCamera();
    for (const rowIndex of [0, 999, 1999]) {
      const rowId = must(rows[rowIndex], `stack row ${rowIndex}`);
      const rowBox = must(
        arena.getBox(rowId),
        `stack box ${rowIndex}`,
      );
      expect(rowBox.rect.y).toBe(rowIndex * 19);
      const hit = expectNodeHit(
        arena.hitTest(5, rowBox.rect.y + 9, camera),
      );
      expect(hit.nodeId).toBe(rowId);
      expect(hit.rect).toEqual(rowBox.rect);
      expect(hit.editable).toBe(true);
    }

    const targets = [0, 999, 1999] as const;
    const warmup = arena.hitTest(5, 9, camera);
    expect(warmup.kind).toBe('node');
    const iterations = 1200;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      const index = must(targets[i % targets.length], 'perf index');
      const hit = arena.hitTest(5, index * 19 + 9, camera);
      if (hit.kind !== 'node') {
        throw new Error(`Unexpected hit kind ${hit.kind}`);
      }
    }
    const averageMs = (performance.now() - start) / iterations;
    expect(averageMs).toBeLessThan(1);
  });

  it('hits rows 0, 999, and 1999 in a 2000-row kv-grid in sub-millisecond time', () => {
    const doc = new TestDoc();
    const keys: NodeId[] = [];
    const values: NodeId[] = [];
    const descriptors: PrimitiveDescriptor[] = [];
    for (let i = 0; i < 2000; i++) {
      const keyId = doc.allocLeaf(`k${i}`);
      const valueId = doc.allocLeaf(`v${i}`);
      keys.push(keyId);
      values.push(valueId);
    }
    const children: NodeId[] = [];
    for (let i = 0; i < 2000; i++) {
      children.push(must(keys[i], `key ${i}`));
      children.push(must(values[i], `value ${i}`));
    }
    doc.setRootChildren(children);
    const reader = doc.build();
    descriptors.push(container(doc.rootId, 'kv-grid', children));
    for (const id of keys) descriptors.push(leaf(id));
    for (const id of values) descriptors.push(leaf(id));
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const rootBox = must(arena.getBox(doc.rootId), '2000 kv root');
    expect(rootBox.rect.height).toBe(
      2000 * DEFAULT_LINE_HEIGHT + 1999 * MICRO_GUTTER,
    );
    expect(rootBox.rect.height).toBe(37999);

    const camera = makeCamera();
    for (const rowIndex of [0, 999, 1999]) {
      const keyId = must(keys[rowIndex], `kv key ${rowIndex}`);
      const valueId = must(values[rowIndex], `kv value ${rowIndex}`);
      const keyBox = must(arena.getBox(keyId), `kv key box ${rowIndex}`);
      const valueBox = must(
        arena.getBox(valueId),
        `kv value box ${rowIndex}`,
      );
      expect(keyBox.rect.y).toBe(rowIndex * 19);
      expect(valueBox.rect.y).toBe(rowIndex * 19);
      const keyHit = expectNodeHit(
        arena.hitTest(5, keyBox.rect.y + 9, camera),
      );
      expect(keyHit.nodeId).toBe(keyId);
      expect(keyHit.rect).toEqual(keyBox.rect);
      const valueHit = expectNodeHit(
        arena.hitTest(
          valueBox.rect.x + 5,
          valueBox.rect.y + 9,
          camera,
        ),
      );
      expect(valueHit.nodeId).toBe(valueId);
      expect(valueHit.rect).toEqual(valueBox.rect);
    }

    const targets = [0, 999, 1999] as const;
    const warmup = arena.hitTest(5, 9, camera);
    expect(warmup.kind).toBe('node');
    const iterations = 1200;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      const index = must(targets[i % targets.length], 'kv perf index');
      const keyId = must(keys[index], 'kv perf key');
      const hit = arena.hitTest(5, index * 19 + 9, camera);
      if (hit.kind !== 'node' || hit.nodeId !== keyId) {
        throw new Error(`Unexpected kv hit kind ${hit.kind}`);
      }
    }
    const averageMs = (performance.now() - start) / iterations;
    expect(averageMs).toBeLessThan(1);
  });
});
