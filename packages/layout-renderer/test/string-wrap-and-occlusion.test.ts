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
  FrameCamera,
  NodeDescriber,
  PrimitiveDescriptor,
  SceneTextRun,
  StickyOcclusionRect,
} from '../src/contracts.js';
import {
  LayoutArena,
  MIN_WRAP_LEAF_WIDTH,
  type LayoutOptions,
} from '../src/layout/arena.js';
import { MICRO_GUTTER, TextMeasurer } from '../src/layout/measure.js';
import { compileSceneIR } from '../src/layout/scene-compiler.js';
import {
  FlatDomPool,
  computeOcclusionClip,
} from '../src/render/dom-pool.js';
import { createThemePalette } from '../src/theme/palette.js';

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

function leaf(
  nodeId: NodeId,
  text: string,
  overrides: Partial<Omit<PrimitiveDescriptor, 'nodeId' | 'text'>> = {},
): PrimitiveDescriptor {
  return {
    nodeId,
    surface: 'inline',
    decor: 'none',
    hue: 'neutral',
    text,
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

function describerFrom(
  descriptors: readonly PrimitiveDescriptor[],
): NodeDescriber {
  const map = new Map<NodeId, PrimitiveDescriptor>();
  for (const descriptor of descriptors) {
    map.set(descriptor.nodeId, descriptor);
  }
  return (_reader, nodeId) => {
    const descriptor = map.get(nodeId);
    if (descriptor === undefined) {
      throw new Error(`Missing descriptor for node ${nodeId}`);
    }
    return descriptor;
  };
}

function makeCamera(overrides: Partial<FrameCamera> = {}): FrameCamera {
  return {
    x: 0,
    y: 0,
    zoom: 1,
    viewportWidth: 1000,
    viewportHeight: 600,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Lightweight in-file DOM mock for FlatDomPool (vitest runs in node)
// ---------------------------------------------------------------------------

class FakeDocument {
  adoptedStyleSheets: unknown[] = [];

  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(this, tag);
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement(this, '#text');
    node.textContent = text;
    return node;
  }
}

class FakeElement {
  readonly ownerDocument: FakeDocument;
  readonly tagName: string;
  className = '';
  textContent = '';
  parentNode: FakeElement | null = null;
  children: FakeElement[] = [];
  readonly style: Record<string, string> & {
    setProperty?: (name: string, value: string) => void;
  } = {};
  readonly attributes = new Map<string, string>();

  constructor(doc: FakeDocument, tagName = 'div') {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.style.setProperty = (name: string, value: string): void => {
      this.style[name] = value;
    };
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    for (const node of nodes) this.appendChild(node);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getRootNode(): unknown {
    return this.ownerDocument;
  }
}

function asElement(el: FakeElement): HTMLElement {
  return el as unknown as HTMLElement;
}

// ---------------------------------------------------------------------------
// Suite 1: Tall-string occlusion clipping
// ---------------------------------------------------------------------------

describe('Suite 1: tall-string viewport occlusion clipping', () => {
  it('clips only the scrolled-off top behind a sticky ancestor header', () => {
    const clip = computeOcclusionClip(
      100,
      -350,
      400,
      600,
      [{ x: 0, y: 0, width: 1000, height: 22, rank: 3 }],
      1000,
      600,
    );
    expect(clip.hidden).toBe(false);
    expect(clip.clipPath).toBe('inset(372px 0px 0px 0px)');
  });

  it('clips an extremely tall string scrolled far past the top edge', () => {
    const clip = computeOcclusionClip(
      100,
      -4000,
      400,
      4200,
      [{ x: 0, y: 0, width: 1000, height: 44, rank: 3 }],
      1000,
      600,
    );
    expect(clip.hidden).toBe(false);
    expect(clip.clipPath).toBe('inset(4044px 0px 0px 0px)');
  });

  it('clips both top sticky header and bottom sticky footer simultaneously', () => {
    const clip = computeOcclusionClip(
      100,
      -300,
      400,
      1100,
      [
        { x: 0, y: 0, width: 1000, height: 22, rank: 3 },
        { x: 0, y: 580, width: 1000, height: 20, rank: 3 },
      ],
      1000,
      600,
    );
    expect(clip.hidden).toBe(false);
    expect(clip.clipPath).toBe('inset(322px 0px 220px 0px)');
  });

  it('marks the element hidden when the only on-screen sliver is fully occluded', () => {
    const clip = computeOcclusionClip(
      100,
      -350,
      400,
      365,
      [{ x: 0, y: 0, width: 1000, height: 22, rank: 3 }],
      1000,
      600,
    );
    expect(clip.hidden).toBe(true);
  });

  it('clips only the scrolled-off left portion behind a frozen column', () => {
    const clip = computeOcclusionClip(
      -350,
      100,
      500,
      30,
      [{ x: 0, y: 0, width: 80, height: 600, rank: 2 }],
      1000,
      600,
    );
    expect(clip.hidden).toBe(false);
    expect(clip.clipPath).toBe('inset(0px 0px 0px 430px)');
  });

  it('FlatDomPool.sync keeps the on-screen part of a tall scrolled text run visible', () => {
    const doc = new FakeDocument();
    const containerEl = doc.createElement('div');
    const pool = new FlatDomPool(asElement(containerEl), {
      maxActiveDom: 50,
    });
    const palette = createThemePalette('dark');
    const camera = makeCamera({
      y: 400,
      viewportWidth: 1000,
      viewportHeight: 600,
    });
    const tallRun: SceneTextRun = {
      nodeId: 1,
      rect: { x: 100, y: 0, width: 400, height: 1200 },
      text: 'line one\nline two\nline three\nline four',
      hue: 'blue',
      mono: true,
      align: 'left',
      multiline: true,
    };
    const occlusionRects: readonly StickyOcclusionRect[] = [
      {
        rect: { x: 0, y: 400, width: 1000, height: 22 },
        layer: 'sticky-ancestor',
      },
    ];

    const result = pool.sync(
      camera,
      { textRuns: [tallRun], widgetSlots: [] },
      palette,
      { occlusionRects },
    );

    expect(result.activeTextCount).toBe(1);
    const leafEl = must(containerEl.children[0], 'text leaf');
    expect(leafEl.style.visibility).not.toBe('hidden');
    expect(leafEl.style.visibility).toBe('');
    expect(leafEl.style.clipPath).toBe('inset(422px 0px 0px 0px)');
    pool.dispose();
  });

  it('FlatDomPool.sync renders wrappedLines as fixed-pitch .tt-dom-line rows with pre whitespace', () => {
    const doc = new FakeDocument();
    const containerEl = doc.createElement('div');
    const pool = new FlatDomPool(asElement(containerEl), {
      maxActiveDom: 50,
    });
    const palette = createThemePalette('dark');
    const wrappedRun: SceneTextRun = {
      nodeId: 2,
      rect: { x: 20, y: 20, width: 200, height: palette.lineHeightPx * 2 },
      text: 'line one line two',
      wrappedLines: ['line one ', 'line two'],
      hue: 'blue',
      mono: true,
      align: 'left',
      multiline: false,
    };

    pool.sync(
      makeCamera({ viewportWidth: 1000, viewportHeight: 600 }),
      { textRuns: [wrappedRun], widgetSlots: [] },
      palette,
      { occlusionRects: [] },
    );

    const leafEl = must(containerEl.children[0], 'wrapped text leaf');
    expect(leafEl.style.whiteSpace).toBe('pre');
    expect(leafEl.style.visibility).toBe('');
    expect(leafEl.children).toHaveLength(2);
    expect(leafEl.children[0]!.className).toBe('tt-dom-line');
    expect(leafEl.children[0]!.textContent).toBe('line one ');
    expect(leafEl.children[0]!.style.top).toBe('0px');
    expect(leafEl.children[0]!.style.height).toBe(`${palette.lineHeightPx}px`);
    expect(leafEl.children[0]!.style.lineHeight).toBe(`${palette.lineHeightPx}px`);
    expect(leafEl.children[0]!.style.whiteSpace).toBe('pre');
    expect(leafEl.children[1]!.className).toBe('tt-dom-line');
    expect(leafEl.children[1]!.textContent).toBe('line two');
    expect(leafEl.children[1]!.style.top).toBe(`${palette.lineHeightPx}px`);
    expect(leafEl.children[1]!.style.height).toBe(`${palette.lineHeightPx}px`);
    pool.dispose();
  });

  it('locks multiline CJK rows to exact i * lineHeight pitch and preserves exact last-line alignment at fractional zoom', () => {
    const doc = new FakeDocument();
    const containerEl = doc.createElement('div');
    const pool = new FlatDomPool(asElement(containerEl), {
      maxActiveDom: 50,
    });
    const palette = {
      ...createThemePalette('dark'),
      lineHeightPx: 21,
    };
    const lines = Array.from(
      { length: 60 },
      (_, idx) => `第 ${idx + 1} 行：中文与 ASCII 混排测试 \`{{原词→译文}}\``,
    );
    const totalWorldH = lines.length * palette.lineHeightPx;
    const zoom = 0.85;
    const expectedPitch = palette.lineHeightPx * zoom; // 17.85px (unrounded)
    const run: SceneTextRun = {
      nodeId: 3,
      rect: { x: 40, y: 0, width: 640, height: totalWorldH },
      text: lines.join('\n'),
      wrappedLines: lines,
      hue: 'amber',
      mono: true,
      align: 'left',
      multiline: true,
    };

    pool.sync(
      makeCamera({ x: 0, y: 0, zoom, viewportWidth: 1000, viewportHeight: 2000 }),
      { textRuns: [run], widgetSlots: [] },
      palette,
      { occlusionRects: [] },
    );

    const leafEl = must(containerEl.children[0], 'multiline CJK leaf');
    expect(leafEl.children).toHaveLength(60);
    const lastSpan = must(leafEl.children[59], 'last line span');
    expect(lastSpan.textContent).toBe(lines[59]);
    const lastTop = Number.parseFloat(lastSpan.style.top);
    const lastH = Number.parseFloat(lastSpan.style.height);
    expect(lastTop).toBeCloseTo(59 * expectedPitch, 2);
    expect(lastH).toBeCloseTo(expectedPitch, 2);
    // Exact bottom edge matches leaf box height with zero cumulative drift.
    expect(lastTop + lastH).toBeCloseTo(totalWorldH * zoom, 1);
    pool.dispose();
  });

  it('virtualizes huge multiline strings to visible viewport lines and recycles cleanly to single-line leaves', () => {
    const doc = new FakeDocument();
    const containerEl = doc.createElement('div');
    const pool = new FlatDomPool(asElement(containerEl), {
      maxActiveDom: 50,
    });
    const palette = {
      ...createThemePalette('dark'),
      lineHeightPx: 21,
    };
    const lines = Array.from({ length: 500 }, (_, idx) => `Row ${idx}: 中文内容`);
    const hugeRun: SceneTextRun = {
      nodeId: 4,
      rect: { x: 20, y: 0, width: 500, height: lines.length * 21 },
      text: lines.join('\n'),
      hue: 'amber',
      mono: true,
      align: 'left',
      multiline: true,
    };

    // Scroll so line 200 is near the top of a 600px tall viewport.
    pool.sync(
      makeCamera({ x: 0, y: 4200, zoom: 1, viewportWidth: 1000, viewportHeight: 600 }),
      { textRuns: [hugeRun], widgetSlots: [] },
      palette,
      { occlusionRects: [] },
    );

    const leafEl = must(containerEl.children[0], 'virtualized multiline leaf');
    expect(leafEl.children.length).toBeGreaterThan(25);
    expect(leafEl.children.length).toBeLessThan(45);
    expect(leafEl.children[0]!.textContent).toBe('Row 198: 中文内容');
    expect(leafEl.children[0]!.style.top).toBe(`${198 * 21}px`);

    // Recycle the same pooled leaf to a single-line run and ensure zero stale line spans remain.
    const singleRun: SceneTextRun = {
      nodeId: 4,
      rect: { x: 20, y: 4220, width: 120, height: 21 },
      text: 'single',
      hue: 'cyan',
      mono: true,
      align: 'left',
      multiline: false,
    };
    pool.sync(
      makeCamera({ x: 0, y: 4200, zoom: 1, viewportWidth: 1000, viewportHeight: 600 }),
      { textRuns: [singleRun], widgetSlots: [] },
      palette,
      { occlusionRects: [] },
    );

    expect(leafEl.children).toHaveLength(0);
    expect(leafEl.textContent).toBe('single');
    expect(leafEl.style.whiteSpace).toBe('');
    pool.dispose();
  });
});

// ---------------------------------------------------------------------------
// Suite 2: Lossless soft wrapping in TextMeasurer.measure
// ---------------------------------------------------------------------------

describe('Suite 2: lossless soft wrapping in TextMeasurer.measure', () => {
  it('wraps English text at word boundaries without dropping spaces or characters', () => {
    const measurer = new TextMeasurer();
    const original =
      'The quick brown fox jumps over the lazy dog while repeated words keep the sentence long enough to wrap naturally.';
    const maxWidth = 180;
    const metrics = measurer.measure(original, true, maxWidth);

    expect(metrics.wrappedLines).toBeDefined();
    const lines = must(metrics.wrappedLines, 'wrappedLines');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(original);
    expect(metrics.lineCount).toBe(lines.length);
    for (const line of lines) {
      expect(measurer.measureLineWidth(line, true)).toBeLessThanOrEqual(
        maxWidth + 1e-9,
      );
    }
    // Word-boundary wrapping keeps the trailing space on every non-final line.
    for (const line of lines.slice(0, -1)) {
      expect(line.endsWith(' ')).toBe(true);
    }
  });

  it('wraps CJK text with kinsoku punctuation rules and stays lossless', () => {
    const measurer = new TextMeasurer();
    const original =
      '中文排版测试，需要确保标点符号不会被放到行首。这是第二句话！你能确认吗？当然可以（测试通过）还有《书名号》“引号”等内容继续延伸。';
    const maxWidth = 166;
    const metrics = measurer.measure(original, true, maxWidth);

    expect(metrics.wrappedLines).toBeDefined();
    const lines = must(metrics.wrappedLines, 'wrappedLines');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(original);
    expect(metrics.lineCount).toBe(lines.length);

    const forbiddenLineStart = /^[，。！？）]/;
    for (const line of lines.slice(1)) {
      expect(forbiddenLineStart.test(line)).toBe(false);
    }
    // Opening brackets handled by kinsoku must not be stranded at line end.
    for (const line of lines.slice(0, -1)) {
      expect(line.endsWith('（')).toBe(false);
      expect(line.endsWith('《')).toBe(false);
    }
    for (const line of lines) {
      expect(measurer.measureLineWidth(line, true)).toBeLessThanOrEqual(
        maxWidth + 1e-9,
      );
    }
  });

  it('wraps a long URL preferentially at path/query delimiters', () => {
    const measurer = new TextMeasurer();
    const original =
      'https://example.com/api/v2/workspaces/projects/items?page=1&limit=50';
    const maxWidth = 180;
    const metrics = measurer.measure(original, true, maxWidth);

    expect(metrics.wrappedLines).toBeDefined();
    const lines = must(metrics.wrappedLines, 'wrappedLines');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(original);
    expect(metrics.lineCount).toBe(lines.length);

    const delimiterEnd = /[/?&=.:_-]$/;
    for (const line of lines.slice(0, -1)) {
      expect(delimiterEnd.test(line)).toBe(true);
      expect(/[A-Za-z0-9]$/.test(line)).toBe(false);
    }
    for (const line of lines) {
      expect(measurer.measureLineWidth(line, true)).toBeLessThanOrEqual(
        maxWidth + 1e-9,
      );
    }
  });

  it('hard-breaks unbroken ASCII tokens and emoji without splitting surrogate pairs', () => {
    const measurer = new TextMeasurer();
    const ascii = 'A'.repeat(40);
    const asciiMetrics = measurer.measure(ascii, true, 50);
    const asciiLines = must(asciiMetrics.wrappedLines, 'ascii wrappedLines');
    expect(asciiLines.length).toBeGreaterThan(1);
    expect(asciiLines.join('')).toBe(ascii);
    expect(asciiMetrics.lineCount).toBe(asciiLines.length);
    for (const line of asciiLines) {
      expect(measurer.measureLineWidth(line, true)).toBeLessThanOrEqual(
        50 + 1e-9,
      );
    }

    const emoji = '🚀'.repeat(16);
    const emojiMetrics = measurer.measure(emoji, true, 45);
    const emojiLines = must(emojiMetrics.wrappedLines, 'emoji wrappedLines');
    expect(emojiLines.length).toBeGreaterThan(1);
    expect(emojiLines.join('')).toBe(emoji);
    expect(emojiMetrics.lineCount).toBe(emojiLines.length);
    for (const line of emojiLines) {
      // Spreading by code point exposes any unpaired surrogate as its own item.
      expect([...line].every((cp) => cp === '🚀')).toBe(true);
      expect(measurer.measureLineWidth(line, true)).toBeLessThanOrEqual(
        45 + 1e-9,
      );
    }
  });

  it('preserves explicit newlines while soft-wrapping a long later line', () => {
    const measurer = new TextMeasurer();
    const longLine =
      'This second line is intentionally long enough to wrap across multiple soft lines after the explicit newline.';
    const original = `short\n${longLine}`;
    const metrics = measurer.measure(original, true, 180);

    expect(metrics.wrappedLines).toBeDefined();
    const lines = must(metrics.wrappedLines, 'wrappedLines');
    expect(lines[0]).toBe('short');
    expect(lines.slice(1).join('')).toBe(longLine);
    expect(metrics.lineCount).toBe(lines.length);
    expect(metrics.height).toBe(metrics.lineCount * measurer.lineHeight);
  });

  it('omits wrappedLines when text fits and populates it when a custom measureFn forces wrap', () => {
    const measurer = new TextMeasurer();
    const single = measurer.measure('fits fine', true, 200);
    expect(single.wrappedLines).toBeUndefined();
    expect(single.lineCount).toBe(1);

    const custom = new TextMeasurer({
      charWidth: 1,
      measureFn: (text) => text.length * 20,
    });
    const original = 'a b c d e';
    const metrics = custom.measure(original, true, 90);
    expect(metrics.wrappedLines).toBeDefined();
    const lines = must(metrics.wrappedLines, 'custom wrappedLines');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(original);
    expect(metrics.lineCount).toBe(lines.length);
    for (const line of lines) {
      expect(custom.measureLineWidth(line, true)).toBeLessThanOrEqual(
        90 + 1e-9,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Suite 3: Body-width-driven wrapping in LayoutArena + compileSceneIR
// ---------------------------------------------------------------------------

const PADDING = 8;
const LONG_SUMMARY =
  'The quick brown fox jumps over the lazy dog while the summary sentence keeps going to exercise wrapping across several lines without dropping any characters at default font metrics.';
const LONG_DESCRIPTION =
  'Nested description text must wrap more tightly than the outer summary because both the outer key column and the nested hint bar plus inner key column consume horizontal space before the leaf text can start.';
const LONG_ITEM =
  'Matrix grid item text is also long enough to require multiple wrapped lines within the narrow single column body of the array container.';
const LONG_NON_WRAPPABLE = '1234567890'.repeat(5);

function createBodyWidthFixture(): {
  reader: DocReader;
  descriptors: readonly PrimitiveDescriptor[];
  ids: {
    rootId: NodeId;
    summaryKey: NodeId;
    summaryValue: NodeId;
    countKey: NodeId;
    countValue: NodeId;
    nestedKey: NodeId;
    nestedContainer: NodeId;
    descriptionKey: NodeId;
    descriptionValue: NodeId;
    itemsKey: NodeId;
    itemsContainer: NodeId;
    itemValue: NodeId;
  };
} {
  const doc = new TestDoc();
  const summaryKey = doc.allocLeaf('summary');
  const summaryValue = doc.allocLeaf(LONG_SUMMARY);
  const countKey = doc.allocLeaf('count');
  const countValue = doc.allocLeaf(LONG_NON_WRAPPABLE);
  const nestedKey = doc.allocLeaf('nested');
  const descriptionKey = doc.allocLeaf('description');
  const descriptionValue = doc.allocLeaf(LONG_DESCRIPTION);
  const nestedContainer = doc.allocContainer([
    descriptionKey,
    descriptionValue,
  ]);
  const itemsKey = doc.allocLeaf('items');
  const itemValue = doc.allocLeaf(LONG_ITEM);
  const itemsContainer = doc.allocContainer([itemValue]);

  doc.setRootChildren([
    summaryKey,
    summaryValue,
    countKey,
    countValue,
    nestedKey,
    nestedContainer,
    itemsKey,
    itemsContainer,
  ]);

  const descriptors: PrimitiveDescriptor[] = [
    container(
      doc.rootId,
      'kv-grid',
      [
        summaryKey,
        summaryValue,
        countKey,
        countValue,
        nestedKey,
        nestedContainer,
        itemsKey,
        itemsContainer,
      ],
      { decor: 'hint-bar', hue: 'purple' },
    ),
    leaf(summaryKey, 'summary', { wrappable: false }),
    leaf(summaryValue, LONG_SUMMARY, {
      wrappable: true,
      decor: 'quotes',
      hue: 'green',
    }),
    leaf(countKey, 'count', { wrappable: false }),
    leaf(countValue, LONG_NON_WRAPPABLE, { wrappable: false }),
    leaf(nestedKey, 'nested', { wrappable: false }),
    container(nestedContainer, 'kv-grid', [descriptionKey, descriptionValue], {
      decor: 'hint-bar',
      hue: 'blue',
    }),
    leaf(descriptionKey, 'description', { wrappable: false }),
    leaf(descriptionValue, LONG_DESCRIPTION, {
      wrappable: true,
      decor: 'quotes',
      hue: 'blue',
    }),
    leaf(itemsKey, 'items', { wrappable: false }),
    container(itemsContainer, 'matrix-grid', [itemValue], {
      columns: 1,
      decor: 'sbracket',
      hue: 'orange',
    }),
    leaf(itemValue, LONG_ITEM, {
      wrappable: true,
      decor: 'quotes',
      hue: 'orange',
    }),
  ];

  return {
    reader: doc.build(),
    descriptors,
    ids: {
      rootId: doc.rootId,
      summaryKey,
      summaryValue,
      countKey,
      countValue,
      nestedKey,
      nestedContainer,
      descriptionKey,
      descriptionValue,
      itemsKey,
      itemsContainer,
      itemValue,
    },
  };
}

describe('Suite 3: body-width-driven string wrapping', () => {
  it('wraps depth-1, depth-2, and matrix items within the body width while preserving logical text and quote decor', () => {
    const fixture = createBodyWidthFixture();
    const { reader, descriptors, ids } = fixture;
    const measurer = new TextMeasurer();
    const arena = new LayoutArena(measurer);
    const options: LayoutOptions = {
      padding: PADDING,
      maxWidth: 480,
      wrapStrings: true,
      layoutCacheKey: 'body-width-doc',
    };
    arena.compute(reader, describerFrom(descriptors), options);

    const rootBox = must(arena.getBox(ids.rootId), 'root box');
    expect(rootBox.rect.width).toBeLessThanOrEqual(480);
    const maxRootRight = PADDING + 480;

    const summaryBox = must(
      arena.getBox(ids.summaryValue),
      'summary value box',
    );
    const summaryExtras = must(
      arena.getExtras(ids.summaryValue),
      'summary value extras',
    );
    const summaryMetrics = must(
      summaryExtras.textMetrics,
      'summary text metrics',
    );
    expect(summaryMetrics.lineCount).toBeGreaterThan(1);
    expect(summaryMetrics.wrappedLines).toBeDefined();
    expect(summaryMetrics.wrappedLines!.join('')).toBe(LONG_SUMMARY);
    expect(summaryBox.rect.x + summaryBox.rect.width).toBeLessThanOrEqual(
      maxRootRight + 1e-9,
    );

    const descriptionBox = must(
      arena.getBox(ids.descriptionValue),
      'description value box',
    );
    const descriptionExtras = must(
      arena.getExtras(ids.descriptionValue),
      'description value extras',
    );
    const descriptionMetrics = must(
      descriptionExtras.textMetrics,
      'description text metrics',
    );
    expect(descriptionMetrics.lineCount).toBeGreaterThan(1);
    expect(descriptionMetrics.wrappedLines).toBeDefined();
    expect(descriptionMetrics.wrappedLines!.join('')).toBe(LONG_DESCRIPTION);
    // Outer key column + nested hint-bar decor + inner key column must tighten
    // the nested leaf relative to the depth-1 leaf.
    expect(descriptionBox.rect.width).toBeLessThan(summaryBox.rect.width);
    expect(descriptionMetrics.width).toBeLessThan(summaryMetrics.width);
    expect(descriptionBox.rect.x).toBeGreaterThan(summaryBox.rect.x);
    expect(descriptionBox.rect.x + descriptionBox.rect.width).toBeLessThanOrEqual(
      maxRootRight + 1e-9,
    );

    const itemBox = must(arena.getBox(ids.itemValue), 'matrix item box');
    const itemExtras = must(
      arena.getExtras(ids.itemValue),
      'matrix item extras',
    );
    const itemMetrics = must(itemExtras.textMetrics, 'matrix item metrics');
    expect(itemMetrics.lineCount).toBeGreaterThan(1);
    expect(itemMetrics.wrappedLines).toBeDefined();
    expect(itemMetrics.wrappedLines!.join('')).toBe(LONG_ITEM);
    expect(itemBox.rect.x + itemBox.rect.width).toBeLessThanOrEqual(
      maxRootRight + 1e-9,
    );

    // Non-wrappable values and all keys stay single-line and unwrapped.
    const countExtras = must(
      arena.getExtras(ids.countValue),
      'count value extras',
    );
    expect(countExtras.textMetrics!.lineCount).toBe(1);
    expect(countExtras.textMetrics!.wrappedLines).toBeUndefined();
    for (const keyId of [
      ids.summaryKey,
      ids.countKey,
      ids.nestedKey,
      ids.descriptionKey,
      ids.itemsKey,
    ]) {
      const keyExtras = must(arena.getExtras(keyId), `key extras ${keyId}`);
      expect(keyExtras.textMetrics!.lineCount).toBe(1);
      expect(keyExtras.textMetrics!.wrappedLines).toBeUndefined();
    }

    const camera = makeCamera({
      viewportWidth: 2000,
      viewportHeight: 4000,
    });
    const packet = compileSceneIR(arena, camera, reader, 1);

    const summaryRun = must(
      packet.textRuns.find((run) => run.nodeId === ids.summaryValue),
      'summary text run',
    );
    expect(summaryRun.text).toBe(LONG_SUMMARY);
    expect(summaryRun.wrappedLines).toEqual(summaryMetrics.wrappedLines);
    expect(summaryRun.multiline).toBe(true);

    const summaryDecor = must(
      packet.decors.find(
        (decor) =>
          decor.nodeId === ids.summaryValue && decor.kind === 'quotes',
      ),
      'summary quotes decor',
    );
    const summaryTextRect = must(
      summaryExtras.textRect,
      'summary text rect',
    );
    expect(summaryDecor.lastLineEndX).toBeCloseTo(
      summaryTextRect.x + summaryMetrics.lastLineWidth,
      5,
    );
    expect(
      summaryDecor.lastLineEndX! - summaryTextRect.x,
    ).toBeCloseTo(summaryMetrics.lastLineWidth, 5);
    expect(summaryDecor.lastLineBaselineY).toBeCloseTo(
      summaryTextRect.y +
        (summaryMetrics.lineCount - 1) * measurer.lineHeight +
        measurer.getBaselineOffset(),
      5,
    );

    const descriptionDecor = must(
      packet.decors.find(
        (decor) =>
          decor.nodeId === ids.descriptionValue && decor.kind === 'quotes',
      ),
      'description quotes decor',
    );
    const descriptionTextRect = must(
      descriptionExtras.textRect,
      'description text rect',
    );
    expect(descriptionDecor.lastLineEndX).toBeCloseTo(
      descriptionTextRect.x + descriptionMetrics.lastLineWidth,
      5,
    );
    expect(descriptionDecor.lastLineBaselineY).toBeCloseTo(
      descriptionTextRect.y +
        (descriptionMetrics.lineCount - 1) * measurer.lineHeight +
        measurer.getBaselineOffset(),
      5,
    );
  });

  it('reflows cleanly when body width changes from 480 to 800 with the same cache key', () => {
    const fixture = createBodyWidthFixture();
    const { reader, descriptors, ids } = fixture;
    const measurer = new TextMeasurer();
    const arena = new LayoutArena(measurer);
    const describer = describerFrom(descriptors);
    const baseOptions: LayoutOptions = {
      padding: PADDING,
      wrapStrings: true,
      layoutCacheKey: 'body-width-reflow-doc',
    };

    arena.compute(reader, describer, { ...baseOptions, maxWidth: 480 });
    const summaryMetrics480 = must(
      must(arena.getExtras(ids.summaryValue), 'summary extras 480').textMetrics,
      'summary metrics 480',
    );
    const summaryBox480 = must(arena.getBox(ids.summaryValue), 'summary box 480');
    const descriptionMetrics480 = must(
      must(
        arena.getExtras(ids.descriptionValue),
        'description extras 480',
      ).textMetrics,
      'description metrics 480',
    );

    arena.compute(reader, describer, { ...baseOptions, maxWidth: 800 });
    expect(arena.lastComputeWasIncremental).toBe(false);
    const summaryMetrics800 = must(
      must(arena.getExtras(ids.summaryValue), 'summary extras 800').textMetrics,
      'summary metrics 800',
    );
    const summaryBox800 = must(arena.getBox(ids.summaryValue), 'summary box 800');
    const descriptionMetrics800 = must(
      must(
        arena.getExtras(ids.descriptionValue),
        'description extras 800',
      ).textMetrics,
      'description metrics 800',
    );

    expect(summaryMetrics800.wrappedLines).toBeDefined();
    expect(summaryMetrics800.wrappedLines!.join('')).toBe(LONG_SUMMARY);
    expect(summaryMetrics800.lineCount).toBeLessThan(
      summaryMetrics480.lineCount,
    );
    expect(summaryBox800.rect.width).toBeGreaterThan(summaryBox480.rect.width);
    expect(descriptionMetrics800.wrappedLines).toBeDefined();
    expect(descriptionMetrics800.wrappedLines!.join('')).toBe(
      LONG_DESCRIPTION,
    );
    expect(descriptionMetrics800.lineCount).toBeLessThan(
      descriptionMetrics480.lineCount,
    );
    expect(
      summaryBox800.rect.x + summaryBox800.rect.width,
    ).toBeLessThanOrEqual(PADDING + 800 + 1e-9);
  });

  it('disables soft wrapping on wrappable leaves when wrapStrings is false', () => {
    const fixture = createBodyWidthFixture();
    const { reader, descriptors, ids } = fixture;
    const arena = new LayoutArena(new TextMeasurer());
    arena.compute(reader, describerFrom(descriptors), {
      padding: PADDING,
      maxWidth: 480,
      wrapStrings: false,
      layoutCacheKey: 'body-width-nowrap-doc',
    });

    const summaryExtras = must(
      arena.getExtras(ids.summaryValue),
      'summary extras',
    );
    expect(summaryExtras.textMetrics!.lineCount).toBe(1);
    expect(summaryExtras.textMetrics!.wrappedLines).toBeUndefined();

    const descriptionExtras = must(
      arena.getExtras(ids.descriptionValue),
      'description extras',
    );
    expect(descriptionExtras.textMetrics!.lineCount).toBe(1);
    expect(descriptionExtras.textMetrics!.wrappedLines).toBeUndefined();

    const itemExtras = must(arena.getExtras(ids.itemValue), 'item extras');
    expect(itemExtras.textMetrics!.lineCount).toBe(1);
    expect(itemExtras.textMetrics!.wrappedLines).toBeUndefined();
  });

  it('keeps a usable minimum leaf width for deeply nested strings instead of collapsing into a vertical ribbon', () => {
    const doc = new TestDoc();
    const descriptors: PrimitiveDescriptor[] = [];
    const deepText = 'X'.repeat(200);
    const wrapperKeyText = 'kk';
    const deepestKeyText = 'descriptivekey';
    const totalContainers = 11;

    const deepestKey = doc.allocLeaf(deepestKeyText);
    const deepestValue = doc.allocLeaf(deepText);
    descriptors.push(
      leaf(deepestKey, deepestKeyText, { wrappable: false }),
      leaf(deepestValue, deepText, { wrappable: true, decor: 'quotes' }),
    );
    let currentContainer = doc.allocContainer([deepestKey, deepestValue]);
    descriptors.push(
      container(
        currentContainer,
        'kv-grid',
        [deepestKey, deepestValue],
        { decor: 'hint-bar', hue: 'blue' },
      ),
    );

    for (let i = 1; i < totalContainers - 1; i++) {
      const keyId = doc.allocLeaf(wrapperKeyText);
      descriptors.push(
        leaf(keyId, wrapperKeyText, { wrappable: false }),
      );
      const children = [keyId, currentContainer];
      const parentId = doc.allocContainer(children);
      descriptors.push(
        container(parentId, 'kv-grid', children, {
          decor: 'hint-bar',
          hue: 'blue',
        }),
      );
      currentContainer = parentId;
    }

    const rootKey = doc.allocLeaf(wrapperKeyText);
    descriptors.push(leaf(rootKey, wrapperKeyText, { wrappable: false }));
    const rootChildren = [rootKey, currentContainer];
    doc.setRootChildren(rootChildren);
    descriptors.push(
      container(doc.rootId, 'kv-grid', rootChildren, {
        decor: 'hint-bar',
        hue: 'purple',
      }),
    );

    const reader = doc.build();
    const arena = new LayoutArena(new TextMeasurer());
    arena.compute(reader, describerFrom(descriptors), {
      padding: PADDING,
      maxWidth: 480,
      wrapStrings: true,
      layoutCacheKey: 'deep-wrap-doc',
    });

    const deepBox = must(arena.getBox(deepestValue), 'deep value box');
    const deepExtras = must(
      arena.getExtras(deepestValue),
      'deep value extras',
    );
    const deepMetrics = must(deepExtras.textMetrics, 'deep value metrics');
    const lines = must(deepMetrics.wrappedLines, 'deep wrappedLines');

    expect(lines.join('')).toBe(deepText);
    expect(deepMetrics.lineCount).toBe(lines.length);
    expect(deepMetrics.lineCount).toBeLessThan(30);
    expect(Math.max(...lines.map((line) => line.length))).toBeGreaterThanOrEqual(
      12,
    );
    // With the MIN_WRAP_LEAF_WIDTH floor (140) minus quote insets, a 15-char
    // ASCII line (108px) yields a ~134px leaf box instead of a ~1-char ribbon.
    expect(deepBox.rect.width).toBeGreaterThanOrEqual(120);
    expect(deepBox.rect.width).toBeLessThanOrEqual(MIN_WRAP_LEAF_WIDTH);
    expect(deepMetrics.width).toBeGreaterThanOrEqual(100);
    expect(deepExtras.decorInsets.left + deepExtras.decorInsets.right).toBe(26);
    expect(MICRO_GUTTER).toBe(1);
  });
});
