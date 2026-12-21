import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  DocReader,
  FocusLayer,
  FocusStack,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';
import type {
  ContainerKind,
  DataTableMeta,
  FrameCamera,
  HitTarget,
  InlineEditRequest,
  NodeCommentDescriptor,
  NodeDescriber,
  PrimitiveDescriptor,
  Rect,
  ThemePaletteSnapshot,
} from '../src/contracts.js';
import { LayoutArena, type LayoutOptions } from '../src/layout/arena.js';
import {
  COMMENT_LEADING_MAX_WIDTH,
  COMMENT_MAX_PREVIEW_LINES,
  COMMENT_MIN_WRAP_WIDTH,
  COMMENT_TRAILING_GAP,
  COMMENT_TRAILING_MAX_WIDTH,
  DEFAULT_CHAR_WIDTH,
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  MICRO_GUTTER,
  TextMeasurer,
  formatCommentPrefix,
  formatCommentSuffix,
  measureCommentText,
  getCommentFontSize,
  getCommentLineHeight,
} from '../src/layout/measure.js';
import { compileSceneIR } from '../src/layout/scene-compiler.js';
import {
  createThemePalette,
  resolveCommentPalette,
} from '../src/theme/palette.js';
import { computeCursorVisual } from '../src/overlay/cursor-painter.js';
import { FloatingInlineEditor } from '../src/editor/inline-editor.js';
import { FlatDomPool } from '../src/render/dom-pool.js';
import { createThemeService } from '../../ui-shell/src/tokens/theme-service.js';

// ---------------------------------------------------------------------------
// Test document & descriptors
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
  if (value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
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

function computeArena(
  reader: DocReader,
  descriptors: readonly PrimitiveDescriptor[],
  options?: LayoutOptions,
): LayoutArena {
  const map = new Map<NodeId, PrimitiveDescriptor>();
  for (const descriptor of descriptors) map.set(descriptor.nodeId, descriptor);
  const describer: NodeDescriber = (_reader, nodeId) => {
    const descriptor = map.get(nodeId);
    if (descriptor === undefined) {
      throw new Error(`Missing descriptor for node ${nodeId}`);
    }
    return descriptor;
  };
  const arena = new LayoutArena(options?.measurer);
  arena.compute(reader, describer, options);
  return arena;
}

function makeCamera(overrides: Partial<FrameCamera> = {}): FrameCamera {
  return {
    x: 0,
    y: 0,
    zoom: 1,
    viewportWidth: 1200,
    viewportHeight: 900,
    ...overrides,
  };
}

const KEY = (text = 'k'): NodeCommentDescriptor => ({
  text,
  prefix: '// ',
});

function expectNodeHit(hit: HitTarget): Extract<HitTarget, { kind: 'node' }> {
  expect(hit.kind).toBe('node');
  if (hit.kind !== 'node') {
    throw new Error(`Expected node, got ${hit.kind}`);
  }
  return hit;
}

function expectCommentHit(
  hit: HitTarget,
): Extract<HitTarget, { kind: 'comment' }> {
  expect(hit.kind).toBe('comment');
  if (hit.kind !== 'comment') {
    throw new Error(`Expected comment, got ${hit.kind}`);
  }
  return hit;
}

// ---------------------------------------------------------------------------
// 1. OKLCH comment tokens in both packages
// ---------------------------------------------------------------------------

describe('Wave 6B comment tokens', () => {
  const DARK = {
    commentFg: 'oklch(0.62 0.032 165)',
    commentSigil: 'oklch(0.48 0.028 165)',
    commentBg: 'oklch(0.205 0.006 165)',
    commentBgHover: 'oklch(0.24 0.012 165)',
    commentBar: 'oklch(0.40 0.035 165)',
    commentMarker: 'oklch(0.66 0.09 165)',
  } as const;
  const LIGHT = {
    commentFg: 'oklch(0.46 0.038 165)',
    commentSigil: 'oklch(0.60 0.028 165)',
    commentBg: 'oklch(0.962 0.006 165)',
    commentBgHover: 'oklch(0.935 0.012 165)',
    commentBar: 'oklch(0.70 0.042 165)',
    commentMarker: 'oklch(0.52 0.10 165)',
  } as const;

  it('exposes dark/light comment tokens in layout-renderer palette and ui-shell theme service', () => {
    const dark = createThemePalette('dark');
    expect(dark).toMatchObject(DARK);
    const light = createThemePalette('light');
    expect(light).toMatchObject(LIGHT);

    const darkShell = createThemeService('dark').palette();
    expect(darkShell).toMatchObject(DARK);
    const lightShell = createThemeService('light').palette();
    expect(lightShell).toMatchObject(LIGHT);
  });

  it('resolveCommentPalette falls back to exact dark/light defaults when optional fields are absent', () => {
    const dark = createThemePalette('dark');
    const {
      commentFg: _dfg,
      commentSigil: _dsigil,
      commentBg: _dbg,
      commentBgHover: _dbgh,
      commentBar: _dbar,
      commentMarker: _dmarker,
      ...darkRest
    } = dark;
    const resolvedDark = resolveCommentPalette(
      darkRest as unknown as ThemePaletteSnapshot,
    );
    expect(resolvedDark).toEqual({
      fg: DARK.commentFg,
      sigil: DARK.commentSigil,
      bg: DARK.commentBg,
      bgHover: DARK.commentBgHover,
      bar: DARK.commentBar,
      marker: DARK.commentMarker,
    });

    const light = createThemePalette('light');
    const {
      commentFg: _lfg,
      commentSigil: _lsigil,
      commentBg: _lbg,
      commentBgHover: _lbgh,
      commentBar: _lbar,
      commentMarker: _lmarker,
      ...lightRest
    } = light;
    const resolvedLight = resolveCommentPalette(
      lightRest as unknown as ThemePaletteSnapshot,
    );
    expect(resolvedLight).toEqual({
      fg: LIGHT.commentFg,
      sigil: LIGHT.commentSigil,
      bg: LIGHT.commentBg,
      bgHover: LIGHT.commentBgHover,
      bar: LIGHT.commentBar,
      marker: LIGHT.commentMarker,
    });
  });

  it('declares exact comment CSS variables in both tokens.css files', () => {
    const layoutCss = readFileSync(
      new URL('../src/theme/tokens.css', import.meta.url),
      'utf8',
    );
    const shellCss = readFileSync(
      new URL('../../ui-shell/src/tokens/tokens.css', import.meta.url),
      'utf8',
    );
    for (const css of [layoutCss, shellCss]) {
      for (const value of Object.values(DARK)) expect(css).toContain(value);
      for (const value of Object.values(LIGHT)) expect(css).toContain(value);
      expect(css).toContain('--tt-comment-fg');
      expect(css).toContain('--tt-comment-sigil');
      expect(css).toContain('--tt-comment-bg');
      expect(css).toContain('--tt-comment-bg-hover');
      expect(css).toContain('--tt-comment-bar');
      expect(css).toContain('--tt-comment-marker');
    }
  });
});

// ---------------------------------------------------------------------------
// 2. KV-grid comments (spatial layout & gridlines)
// ---------------------------------------------------------------------------

describe('KV-grid comment layout', () => {
  it('keeps key/value column geometry data-only and emits disjoint grid lines across comment strips', () => {
    const doc = new TestDoc();
    const keys = [0, 1].map((i) => doc.allocLeaf(`key${i}`));
    const vals = [0, 1].map((i) => doc.allocLeaf(`val${i}`));
    const kvChildren = [
      must(keys[0], 'k0'),
      must(vals[0], 'v0'),
      must(keys[1], 'k1'),
      must(vals[1], 'v1'),
    ];
    doc.setRootChildren(kvChildren);
    const reader = doc.build();

    const valStackId = doc.allocContainer([]);
    const baselineDescriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', kvChildren),
      leaf(must(keys[0], 'k0'), undefined),
      leaf(must(vals[0], 'v0'), undefined),
      leaf(must(keys[1], 'k1'), undefined),
      leaf(must(vals[1], 'v1'), undefined),
    ];
    const baselineArena = computeArena(reader, baselineDescriptors, {
      padding: 0,
    });
    const baselineKey0 = must(
      baselineArena.getBox(must(keys[0], 'k0')),
      'baseline key0',
    );
    const baselineVal0 = must(
      baselineArena.getBox(must(vals[0], 'v0')),
      'baseline val0',
    );
    const baselineRoot = must(
      baselineArena.getBox(doc.rootId),
      'baseline root',
    );

    // comment wrappers attached to key0 leading + val0 is an expanded container footer.
    const val0StackChildren = [doc.allocLeaf('inner')];
    const val0Stack = doc.allocContainer(val0StackChildren);
    // rebuild doc with value replaced by container: create a fresh doc for clarity
    const doc2 = new TestDoc();
    const k0 = doc2.allocLeaf('key0');
    const k1 = doc2.allocLeaf('key1');
    const inner = doc2.allocLeaf('inner');
    const v0 = doc2.allocContainer([inner]);
    const v1 = doc2.allocLeaf('val1');
    doc2.setRootChildren([k0, v0, k1, v1]);
    const reader2 = doc2.build();

    const longLeading = 'x'.repeat(80);
    const descriptors: PrimitiveDescriptor[] = [
      container(doc2.rootId, 'kv-grid', [k0, v0, k1, v1], {
        leadingComment: KEY(),
        danglingComment: KEY('dangling bottom note'),
      }),
      leaf(k0, undefined, { leadingComment: KEY(longLeading) }),
      container(v0, 'stack', [inner], {
        trailingComment: KEY('value container footer'),
      }),
      leaf(inner),
      leaf(k1, undefined, { leadingComment: KEY('k1 leading') }),
      leaf(v1, undefined, {
        trailingComment: {
          text: 'inline value comment',
          prefix: '// ',
        },
      }),
    ];
    const arena = computeArena(reader2, descriptors, { padding: 0 });

    const key0Box = must(arena.getBox(k0), 'key0 box');
    const valStackBox = must(arena.getBox(v0), 'val0 stack box');
    const key1Box = must(arena.getBox(k1), 'key1 box');
    const val1Box = must(arena.getBox(v1), 'val1 box');
    const rootBox = must(arena.getBox(doc2.rootId), 'root box');

    // keyColWidth is identical with vs without a long leading comment.
    expect(key0Box.rect.width).toBe(baselineKey0.rect.width);
    expect(key1Box.rect.width).toBe(baselineKey0.rect.width);
    // value boxes are never inflated by comments.
    for (const child of [must(descriptors[2], 'v0 desc')]) {
      void child;
    }
    expect(val1Box.rect.width).toBeCloseTo(
      DEFAULT_CHAR_WIDTH * 4 + 8,
      10,
    );
    // Key0 rect height is the data row height, not leading comment height.
    expect(key0Box.rect.height).toBeGreaterThan(0);
    expect(key0Box.rect.y).toBeGreaterThan(
      must(arena.getCommentBox(k0, 'leading'), 'key0 leading').rect.y,
    );
    // Root width grows to fit the full-row leading comment/dangling strips.
    expect(rootBox.rect.width).toBeGreaterThanOrEqual(
      must(arena.getCommentBox(k0, 'leading'), 'key0 leading').rect.width,
    );
    // value inline trailing comment sits to the right of value data.
    const inlineComment = must(
      arena.getCommentBox(v1, 'trailing'),
      'val1 trailing inline',
    );
    expect(inlineComment.visualMode).toBe('inline');
    expect(inlineComment.rect.x).toBe(val1Box.rect.x + val1Box.rect.width + COMMENT_TRAILING_GAP);
    expect(inlineComment.rect.y).toBe(val1Box.rect.y);
    // footer strip flush below expanded value container
    const footer = must(
      arena.getCommentBox(v0, 'trailing'),
      'val0 trailing footer',
    );
    expect(footer.visualMode).toBe('strip');
    expect(footer.rect.y).toBe(valStackBox.rect.y + valStackBox.rect.height);
    // dangling strip at bottom
    const dangling = must(
      arena.getCommentBox(doc2.rootId, 'dangling'),
      'kv dangling',
    );
    expect(dangling.rect.width).toBe(rootBox.rect.width);

    // grid lines: horizontal line above next row's leading strip.
    const lines = arena.getContainerGridLines(doc2.rootId);
    const leadingKey1 = must(
      arena.getCommentBox(k1, 'leading'),
      'key1 leading',
    );
    const horizontalLines = lines.filter((l) => Math.abs(l.y1 - l.y2) < 1e-6);
    const firstHoriz = must(horizontalLines[0], 'first horizontal');
    // First horizontal gridline sits at row 0's rowGroupBottom (after footer)
    // and above row 1's leading strip.
    expect(firstHoriz.y1).toBe(footer.rect.y + footer.rect.height);
    expect(firstHoriz.y1).toBeLessThan(leadingKey1.rect.y);
    // Hairline separating last pair from dangling strip (1px gutter above strip).
    expect(
      horizontalLines.some(
        (l) => Math.abs(l.y1 - (dangling.rect.y - MICRO_GUTTER)) < 1e-6,
      ),
    ).toBe(true);

    // vertical divider emits disjoint segments ONLY in strict data row ranges;
    // never slices through key0 leading strip or val0 footer strip.
    const verticalSegments = lines.filter(
      (l) => Math.abs(l.x1 - l.x2) < 1e-6,
    );
    expect(verticalSegments.length).toBeGreaterThanOrEqual(2);
    const key0Leading = must(
      arena.getCommentBox(k0, 'leading'),
      'key0 leading',
    );
    const row0Top = key0Box.rect.y;
    const row0Bottom = key0Box.rect.y + key0Box.rect.height;
    const key1Bottom = key1Box.rect.y + key1Box.rect.height;
    // The divider never slices through full-row comment strips.
    const fullRowStrips = [
      key0Leading,
      leadingKey1,
      footer,
      dangling,
    ];
    for (const seg of verticalSegments) {
      const lo = Math.min(seg.y1, seg.y2);
      const hi = Math.max(seg.y1, seg.y2);
      expect(lo).toBeGreaterThanOrEqual(row0Top);
      expect(hi).toBeLessThanOrEqual(key1Bottom);
      for (const strip of fullRowStrips) {
        const overlaps =
          lo < strip.rect.y + strip.rect.height &&
          hi > strip.rect.y &&
          seg.x1 >= strip.rect.x &&
          seg.x1 <= strip.rect.x + strip.rect.width;
        expect(overlaps).toBe(false);
      }
      expect(hi - lo).toBeGreaterThanOrEqual(row0Bottom - row0Top - 1e-6);
    }
  });

  it('places both key leading and value leading comments without inflating keyColWidth (value sub-strip)', () => {
    const doc = new TestDoc();
    const k = doc.allocLeaf('k');
    const v = doc.allocLeaf('v');
    doc.setRootChildren([k, v]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'kv-grid', [k, v]),
        leaf(k, undefined, { leadingComment: KEY('row key header') }),
        leaf(v, undefined, { leadingComment: KEY('value column note') }),
      ],
      { padding: 0 },
    );
    const keyBox = must(arena.getBox(k), 'key box');
    const valBox = must(arena.getBox(v), 'val box');
    const keyLead = must(
      arena.getCommentBox(k, 'leading'),
      'key leading',
    );
    const valLead = must(
      arena.getCommentBox(v, 'leading'),
      'value leading',
    );
    expect(keyLead.rect.x).toBe(0);
    expect(keyLead.rect.y).toBeLessThanOrEqual(keyBox.rect.y);
    expect(valLead.rect.x).toBe(valBox.rect.x);
    expect(valLead.rect.y).toBeLessThanOrEqual(valBox.rect.y);
    expect(keyBox.rect.width).toBeCloseTo(
      DEFAULT_CHAR_WIDTH + 8,
      10,
    );
  });

  it('supports hoisting a value leading comment to full-row when key has none', () => {
    const doc = new TestDoc();
    const k = doc.allocLeaf('k');
    const v = doc.allocLeaf('v');
    doc.setRootChildren([k, v]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'kv-grid', [k, v]),
        leaf(k),
        leaf(v, undefined, { leadingComment: KEY('hoisted note') }),
      ],
      { padding: 0 },
    );
    const keyBox = must(arena.getBox(k), 'key box');
    const comment = must(
      arena.getCommentBox(v, 'leading'),
      'hoisted comment',
    );
    expect(comment.rect.x).toBe(0);
    expect(comment.rect.y).toBeLessThanOrEqual(keyBox.rect.y);
  });
});

// ---------------------------------------------------------------------------
// 3. Root leading/trailing comments & sticky suppression
// ---------------------------------------------------------------------------

describe('Root comments and sticky interaction', () => {
  it('places root leading strip above rootBox.rect and keeps sticky header from firing', () => {
    const doc = new TestDoc();
    const children = Array.from({ length: 4 }, (_, i) =>
      doc.allocLeaf(`row${i}`),
    );
    doc.setRootChildren(children);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', children, {
        stickyTitle: '$',
        leadingComment: KEY('header note'),
        trailingComment: KEY('footer note'),
      }),
      ...children.map((id) => leaf(id)),
    ];
    const padding = 8;
    const arena = computeArena(reader, descriptors, { padding });
    const rootBox = must(arena.getBox(doc.rootId), 'root box');
    const leading = must(
      arena.getCommentBox(doc.rootId, 'leading'),
      'root leading',
    );
    const trailing = must(
      arena.getCommentBox(doc.rootId, 'trailing'),
      'root trailing',
    );
    expect(leading.rect.x).toBe(padding);
    expect(leading.rect.y).toBe(padding);
    expect(rootBox.rect.y).toBe(padding + leading.rect.height + 2);
    expect(trailing.visualMode).toBe('strip');
    expect(trailing.rect.y).toBe(rootBox.rect.y + rootBox.rect.height + 2);
    expect(arena.contentSize.height).toBeGreaterThanOrEqual(
      trailing.rect.y + trailing.rect.height + padding,
    );

    const camera = makeCamera({ viewportWidth: 600, viewportHeight: 300 });
    const packet = compileSceneIR(arena, camera, reader, 1);
    expect(packet.sticky?.blockHeaders ?? []).toHaveLength(0);

    // Hit test root leading/trailing comments outside rootBox.rect.
    const leadHit = expectCommentHit(
      arena.hitTest(padding + 4, padding + 4, camera),
    );
    expect(leadHit.ownerNodeId).toBe(doc.rootId);
    expect(leadHit.placement).toBe('leading');
    const trailHit = expectCommentHit(
      arena.hitTest(
        padding + 4,
        trailing.rect.y + trailing.rect.height / 2,
        camera,
      ),
    );
    expect(trailHit.ownerNodeId).toBe(doc.rootId);
    expect(trailHit.placement).toBe('trailing');
  });

  it('places scalar root trailing comment inline at right of root box', () => {
    const doc = new TestDoc();
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        leaf(doc.rootId, 'value', {
          trailingComment: KEY('scalar note'),
        }),
      ],
      { padding: 4 },
    );
    const rootBox = must(arena.getBox(doc.rootId), 'root scalar box');
    const box = must(
      arena.getCommentBox(doc.rootId, 'trailing'),
      'scalar trailing',
    );
    expect(box.visualMode).toBe('inline');
    expect(box.rect.x).toBe(
      rootBox.rect.x + rootBox.rect.width + COMMENT_TRAILING_GAP,
    );
    expect(box.rect.y).toBe(rootBox.rect.y);
    expect(box.rect.height).toBe(DEFAULT_LINE_HEIGHT);
  });
});

// ---------------------------------------------------------------------------
// 4. Empty container with dangling comment
// ---------------------------------------------------------------------------

describe('Empty containers with dangling comments', () => {
  it('renders inner dangling comment box instead of placeholder chip and keeps plain empty container unchanged', () => {
    const doc = new TestDoc();
    const withComment = doc.allocContainer([]);
    const without = doc.allocContainer([]);
    doc.setRootChildren([withComment, without]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'stack', [withComment, without]),
        container(withComment, 'stack', [], {
          danglingComment: KEY('empty container note that is reasonably long'),
        }),
        container(without, 'stack', []),
      ],
      { padding: 0 },
    );
    const withBox = must(arena.getBox(withComment), 'with comment box');
    const withoutBox = must(arena.getBox(without), 'without comment box');
    const dangling = must(
      arena.getCommentBox(withComment, 'dangling'),
      'dangling box',
    );
    expect(dangling.placement).toBe('dangling');
    expect(dangling.visualMode).toBe('strip');
    expect(dangling.rect.x).toBeGreaterThanOrEqual(withBox.rect.x);
    expect(dangling.rect.y).toBeGreaterThanOrEqual(withBox.rect.y);
    expect(dangling.rect.x + dangling.rect.width).toBeLessThanOrEqual(
      withBox.rect.x + withBox.rect.width,
    );
    expect(dangling.rect.y + dangling.rect.height).toBeLessThanOrEqual(
      withBox.rect.y + withBox.rect.height,
    );
    expect((arena.getExtras(withComment)?.isEmptyContainer ?? false)).toBe(
      true,
    );

    // Without dangling stays exact compact placeholder dimensions.
    expect(withoutBox.rect.height).toBe(18);
    expect(withoutBox.rect.width).toBeGreaterThanOrEqual(28);
    expect(arena.getCommentBox(without, 'dangling')).toBeUndefined();

    // Hit-testing the dangling comment returns a comment target.
    const hit = expectCommentHit(
      arena.hitTest(
        dangling.rect.x + 2,
        dangling.rect.y + 2,
        makeCamera(),
      ),
    );
    expect(hit.ownerNodeId).toBe(withComment);
    expect(hit.placement).toBe('dangling');

    // Scene compiler text run is marked as comment instead of placeholder.
    const packet = compileSceneIR(arena, makeCamera(), reader, 1);
    const run = packet.textRuns.find(
      (r) => r.isComment === true && r.nodeId === withComment,
    );
    expect(run).toBeDefined();
    expect(run?.commentPlacement).toBe('dangling');
    expect(
      packet.textRuns
        .filter((r) => r.nodeId === without)
        .every((r) => r.isComment !== true),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. 1-col matrix right annotation column
// ---------------------------------------------------------------------------

describe('1-col matrix comment annotation column', () => {
  it('keeps colWidths[0] strictly data-only and puts trailing comments in a right gutter', () => {
    const doc = new TestDoc();
    const rows = ['100', '2000', '5'].map((t) => doc.allocLeaf(t));
    doc.setRootChildren(rows);
    const reader = doc.build();

    const baseline = computeArena(
      reader,
      [
        container(doc.rootId, 'matrix-grid', rows, { columns: 1 }),
        ...rows.map((id) => leaf(id, undefined, { align: 'right' })),
      ],
      { padding: 0 },
    );
    const baseColWidth = must(
      baseline.getExtras(doc.rootId)?.matrixMeta,
      'baseline matrix meta',
    ).colWidths[0];
    const baseBoxes = rows.map((id) => must(baseline.getBox(id), 'baseline row'));

    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'matrix-grid', rows, { columns: 1 }),
        leaf(must(rows[0], 'r0'), undefined, {
          align: 'right',
          trailingComment: KEY('first row note'),
        }),
        leaf(must(rows[1], 'r1'), undefined, { align: 'right' }),
        leaf(must(rows[2], 'r2'), undefined, {
          align: 'right',
          trailingComment: KEY('last row note'),
        }),
      ],
      { padding: 0 },
    );
    const matrixMeta = must(
      arena.getExtras(doc.rootId)?.matrixMeta,
      'matrix meta',
    );
    expect(matrixMeta.colWidths[0]).toBe(baseColWidth);
    for (let i = 0; i < rows.length; i++) {
      const box = must(arena.getBox(must(rows[i], `row${i}`)), `row${i} box`);
      expect(box.rect.width).toBe(baseBoxes[i]!.rect.width);
      expect(box.rect.x + box.rect.width).toBe(
        baseBoxes[i]!.rect.x + baseBoxes[i]!.rect.width,
      );
    }
    const note0 = must(
      arena.getCommentBox(must(rows[0], 'r0'), 'trailing'),
      'row0 trailing',
    );
    expect(note0.visualMode).toBe('inline');
    expect(note0.rect.x).toBe(baseColWidth + COMMENT_TRAILING_GAP);
    const note2 = must(
      arena.getCommentBox(must(rows[2], 'r2'), 'trailing'),
      'row2 trailing',
    );
    expect(note2.rect.x).toBe(baseColWidth + COMMENT_TRAILING_GAP);
  });
});

// ---------------------------------------------------------------------------
// 6. Auto-fold comments >3 lines
// ---------------------------------------------------------------------------

describe('Comment auto-fold and measurement', () => {
  it('exposes exact comment measurement constants and folds 4+ lines to 3 with expand hint', () => {
    expect(COMMENT_TRAILING_MAX_WIDTH).toBe(320);
    expect(COMMENT_MIN_WRAP_WIDTH).toBe(280);
    expect(COMMENT_LEADING_MAX_WIDTH).toBe(560);
    expect(COMMENT_MAX_PREVIEW_LINES).toBe(3);

    const measurer = new TextMeasurer();
    expect(getCommentFontSize(measurer)).toBe(11);
    expect(getCommentLineHeight(measurer)).toBe(16);

    const desc: NodeCommentDescriptor = {
      text: 'one\ntwo\nthree\nfour\nfive',
      prefix: '// ',
    };
    const folded = measureCommentText(measurer, desc, 'strip', 280);
    expect(folded.isTruncated).toBe(true);
    expect(folded.lineCount).toBe(3);
    expect(folded.totalLineCount).toBe(5);
    expect(folded.expandHintText).toContain('(+');
    expect(folded.height).toBe(3 * 16 + 2);

    const expanded = measureCommentText(
      measurer,
      { ...desc, expanded: true },
      'strip',
      280,
    );
    expect(expanded.isTruncated).toBe(false);
    expect(expanded.lineCount).toBe(5);
    expect(expanded.height).toBe(5 * 16 + 2);

    const inline = measureCommentText(
      measurer,
      {
        text: 'one\ntwo\nthree',
        prefix: '// ',
      },
      'inline',
      500,
    );
    expect(inline.height).toBe(18);
    expect(inline.lineCount).toBe(1);
    expect(inline.totalLineCount).toBe(3);
    expect(inline.displayText).toContain('↵');

    // Arena integration exposes same folding fields on LayoutCommentBox.
    const doc = new TestDoc();
    const child = doc.allocLeaf('v');
    doc.setRootChildren([child]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'stack', [child]),
        leaf(child, undefined, { leadingComment: desc }),
      ],
      { padding: 0 },
    );
    const box = must(
      arena.getCommentBox(child, 'leading'),
      'child leading comment',
    );
    expect(box.isTruncated).toBe(true);
    expect(box.lineCount).toBe(3);
    expect(box.totalLineCount).toBe(5);
    expect(box.expandHintText).toContain('(+');
    expect(box.rect.height).toBe(3 * 16 + 2);
    const packet = compileSceneIR(arena, makeCamera(), reader, 1);
    const run = packet.textRuns.find(
      (r) => r.isComment === true && r.nodeId === child,
    );
    expect(run?.commentExpandHint).toBe(box.expandHintText);
    expect(run?.multiline).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 7. DataTable comments
// ---------------------------------------------------------------------------

describe('DataTable comment decorations', () => {
  it('emits cell dog-ears (diagnostic-aware) and row comment bars on frozen/body layers', () => {
    const doc = new TestDoc();
    const rowIds = [doc.allocLeaf('row0'), doc.allocLeaf('row1')];
    doc.setRootChildren([doc.rootId]);
    const reader = doc.build();
    const row0 = must(rowIds[0], 'row0');
    const row1 = must(rowIds[1], 'row1');
    const columns = [
      { key: 'a', title: 'A', width: 100, pinned: 'left' as const },
      { key: 'b', title: 'B', width: 200 },
    ];
    const meta: DataTableMeta = {
      columns,
      rowIds,
      totalRows: 2,
      maxPreviewRows: 2,
      getCellText: (rowId, colKey) => `${rowId}:${colKey}`,
      getCellComment: (rowId, colKey) => {
        if (rowId === row0 && colKey === 'a') return { leading: KEY('frozen cell') };
        if (rowId === row0 && colKey === 'b') return { trailing: KEY('body cell') };
        return undefined;
      },
      getCellDiagnostic: (rowId, colKey) =>
        rowId === row0 && colKey === 'a' ? 'error' : undefined,
      getRowComment: (rowId) =>
        rowId === row0 ? { leading: KEY('row note') } : undefined,
    };
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'data-table', [], { tableMeta: meta }),
      ],
      { padding: 0 },
    );
    const tableId = doc.rootId;
    const cellRectA = must(
      arena.getCellRect(tableId, row0, 'a'),
      'cell a rect',
    );
    const cellRectB = must(
      arena.getCellRect(tableId, row0, 'b'),
      'cell b rect',
    );
    // scroll horizontally to activate frozen left column
    const camera = makeCamera({
      x: 30,
      y: 0,
      viewportWidth: 200,
      viewportHeight: 300,
    });
    const packet = compileSceneIR(arena, camera, reader, 1);
    const frozenOriginX =
      packet.sticky?.tables.get(tableId)?.frozenOriginX ?? 0;
    expect(packet.sticky?.tables.get(tableId)?.isLeftFrozen).toBe(true);

    const cellDogEars = packet.decors.filter(
      (d) => d.kind === 'comment-dog-ear',
    );
    expect(cellDogEars).toHaveLength(2);
    const frozenDog = must(
      cellDogEars.find((d) => d.rect.width === cellRectA.width && d.layer === 'sticky-1d'),
      'frozen dog ear',
    );
    expect(frozenDog.hasDiagnostic).toBe(true);
    expect(frozenDog.rect.x).toBe(frozenOriginX);
    expect(frozenDog.rect.y).toBe(cellRectA.y);
    const bodyDog = must(
      cellDogEars.find((d) => d.rect.width === cellRectB.width && d.layer === 'body'),
      'body dog ear',
    );
    expect(bodyDog.hasDiagnostic).toBe(false);
    expect(bodyDog.rect.x).toBe(cellRectB.x);

    const rowBars = packet.decors.filter(
      (d) => d.kind === 'comment-bar',
    );
    expect(rowBars).toHaveLength(1);
    const bar = must(rowBars[0], 'row bar');
    expect(bar.layer).toBe('sticky-1d');
    expect(bar.rect.width).toBe(2);
    expect(bar.rect.x).toBe(frozenOriginX);
    expect(bar.rect.height).toBe(16);
  });
});

// ---------------------------------------------------------------------------
// 8. hitTestNearestNode drag/seam modes
// ---------------------------------------------------------------------------

describe('hitTestNearestNode gap-proof selection', () => {
  it('drag mode resolves gaps, right whitespace, and points outside rootBox to nearest leaf for kv-grid', () => {
    const doc = new TestDoc();
    const k0 = doc.allocLeaf('k0');
    const v0 = doc.allocLeaf('v0');
    const k1 = doc.allocLeaf('k1');
    const v1 = doc.allocLeaf('v1');
    doc.setRootChildren([k0, v0, k1, v1]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'kv-grid', [k0, v0, k1, v1]),
        leaf(k0),
        leaf(v0),
        leaf(k1),
        leaf(v1),
      ],
      { padding: 0 },
    );
    const root = must(arena.getBox(doc.rootId), 'kv root');
    const key0 = must(arena.getBox(k0), 'key0');
    const key1 = must(arena.getBox(k1), 'key1');
    const camera = makeCamera();
    // vertical 1px seam nearest row0 / row1 by gap midpoint
    const upper = arena.hitTestNearestNode(2, key0.rect.y + key0.rect.height + 0.25, camera, { mode: 'drag' });
    expect(upper?.nodeId).toBe(k0);
    const lowerNear = arena.hitTestNearestNode(2, key1.rect.y - 0.25, camera, { mode: 'drag' });
    expect(lowerNear?.nodeId).toBe(k1);
    // horizontal gutter split between key and value
    const keyEdge = key0.rect.x + key0.rect.width;
    const valueX = must(arena.getBox(v0), 'v0 box').rect.x;
    const splitX = (keyEdge + valueX) / 2;
    expect(
      arena.hitTestNearestNode(splitX - 0.25, key0.rect.y + 4, camera, { mode: 'drag' })?.nodeId,
    ).toBe(k0);
    expect(
      arena.hitTestNearestNode(splitX + 0.25, key0.rect.y + 4, camera, { mode: 'drag' })?.nodeId,
    ).toBe(v0);
    // far right whitespace and outside root still resolve to a leaf
    expect(
      arena.hitTestNearestNode(root.rect.x + root.rect.width + 500, key0.rect.y + 4, camera, { mode: 'drag' })?.nodeId,
    ).toBe(v0);
    expect(
      arena.hitTestNearestNode(-100, -100, camera, { mode: 'drag' })?.nodeId,
    ).toBe(k0);
  });

  it('drag mode resolves stack, matrix-grid, and inline-flow gaps/whitespace to leaves', () => {
    // stack
    {
      const doc = new TestDoc();
      const rows = [doc.allocLeaf('a'), doc.allocLeaf('b')];
      doc.setRootChildren(rows);
      const reader = doc.build();
      const arena = computeArena(
        reader,
        [
          container(doc.rootId, 'stack', rows),
          leaf(must(rows[0], 'a')),
          leaf(must(rows[1], 'b')),
        ],
        { padding: 0 },
      );
      const b0 = must(arena.getBox(must(rows[0], 'a')), 'stack row0');
      const b1 = must(arena.getBox(must(rows[1], 'b')), 'stack row1');
      const camera = makeCamera();
      expect(
        arena.hitTestNearestNode(b0.rect.x + 2, b0.rect.y + b0.rect.height + 0.25, camera)?.nodeId,
      ).toBe(must(rows[0], 'a'));
      expect(
        arena.hitTestNearestNode(b0.rect.x + 2, b1.rect.y - 0.25, camera)?.nodeId,
      ).toBe(must(rows[1], 'b'));
      expect(
        arena.hitTestNearestNode(9999, b0.rect.y + 4, camera)?.nodeId,
      ).toBe(must(rows[0], 'a'));
    }
    // matrix-grid 2 columns
    {
      const doc = new TestDoc();
      const cells = ['a', 'longer', 'c', 'd'].map((t) => doc.allocLeaf(t));
      doc.setRootChildren(cells);
      const reader = doc.build();
      const arena = computeArena(
        reader,
        [
          container(doc.rootId, 'matrix-grid', cells, { columns: 2 }),
          ...cells.map((id) => leaf(id)),
        ],
        { padding: 0 },
      );
      const meta = must(
        arena.getExtras(doc.rootId)?.matrixMeta,
        'matrix meta',
      );
      const camera = makeCamera();
      // horizontal gap between col0/col1 at row1
      const yRow1 = meta.rowY[1]! + 4;
      const c0End = meta.colX[0]! + meta.colWidths[0]!;
      const c1Start = meta.colX[1]!;
      const midX = (c0End + c1Start) / 2;
      expect(
        arena.hitTestNearestNode(c1Start + 0.1, yRow1, camera)?.nodeId,
      ).toBe(must(cells[3], 'd'));
      expect(
        arena.hitTestNearestNode(midX - 0.01, yRow1, camera)?.nodeId,
      ).toBe(must(cells[2], 'c'));
      const row0End = meta.rowY[0]! + meta.rowHeights[0]!;
      const row1Start = meta.rowY[1]!;
      const yMid = (row0End + row1Start) / 2;
      expect(
        arena.hitTestNearestNode(meta.colX[0]! + 2, row0End + 0.01, camera)?.nodeId,
      ).toBe(must(cells[0], 'a'));
      expect(
        arena.hitTestNearestNode(meta.colX[0]! + 2, row1Start - 0.01, camera)?.nodeId,
      ).toBe(must(cells[2], 'c'));
      expect(
        arena.hitTestNearestNode(meta.colX[1]! + 5, yMid + 0.5, camera)?.nodeId,
      ).toBe(must(cells[3], 'd'));
    }
    // inline-flow (wraps onto 2 lines)
    {
      const doc = new TestDoc();
      const items = ['aa', 'bb', 'cc'].map((t) => doc.allocLeaf(t));
      doc.setRootChildren(items);
      const reader = doc.build();
      const arena = computeArena(
        reader,
        [
          container(doc.rootId, 'inline-flow', items),
          ...items.map((id) => leaf(id)),
        ],
        { padding: 0, maxWidth: 60 },
      );
      const boxes = items.map((id) => must(arena.getBox(id), 'flow item'));
      expect(boxes[2]!.rect.y).toBeGreaterThan(boxes[0]!.rect.y);
      const camera = makeCamera();
      expect(
        arena.hitTestNearestNode(
          boxes[0]!.rect.x + 2,
          boxes[0]!.rect.y + boxes[0]!.rect.height + 0.25,
          camera,
        )?.nodeId,
      ).toBe(must(items[0], 'item0'));
      expect(
        arena.hitTestNearestNode(
          boxes[2]!.rect.x + 2,
          boxes[2]!.rect.y - 0.25,
          camera,
        )?.nodeId,
      ).toBe(must(items[2], 'item2'));
      expect(
        arena.hitTestNearestNode(9999, boxes[2]!.rect.y + 4, camera)?.nodeId,
      ).toBe(must(items[2], 'item2'));
    }
  });

  it('seam mode snaps 1px seams to children, stays on container for rails/far whitespace, and rejects outside root', () => {
    const doc = new TestDoc();
    const short = doc.allocLeaf('a');
    const long = doc.allocLeaf('longer');
    doc.setRootChildren([short, long]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'stack', [short, long], { decor: 'sbracket' }),
        leaf(short),
        leaf(long),
      ],
      { padding: 0 },
    );
    const root = must(arena.getBox(doc.rootId), 'root');
    const bShort = must(arena.getBox(short), 'short box');
    const bLong = must(arena.getBox(long), 'long box');
    const camera = makeCamera();
    // click outside rootBox -> null
    expect(
      arena.hitTestNearestNode(root.rect.x - 2, root.rect.y + 2, camera, {
        mode: 'seam',
      }),
    ).toBeNull();
    // rail click inside rootBox but outside decorInsets inner rect -> container
    const railHit = expectNodeHit(
      arena.hitTestNearestNode(
        root.rect.x + 3,
        bShort.rect.y + 4,
        camera,
        { mode: 'seam' },
      ) ??
        ({ kind: 'none' } as HitTarget),
    );
    expect(railHit.nodeId).toBe(doc.rootId);
    // 1px inter-child seam snaps to nearest child
    const seamY = bShort.rect.y + bShort.rect.height + 0.25;
    const snapTop = expectNodeHit(
      arena.hitTestNearestNode(
        bShort.rect.x + 3,
        seamY,
        camera,
        { mode: 'seam' },
      ) ?? { kind: 'none' },
    );
    expect(snapTop.nodeId).toBe(short);
    const snapBottom = expectNodeHit(
      arena.hitTestNearestNode(
        bShort.rect.x + 3,
        bLong.rect.y - 0.25,
        camera,
        { mode: 'seam' },
      ) ?? { kind: 'none' },
    );
    expect(snapBottom.nodeId).toBe(long);
    // far whitespace inside rootBox (>3px from short child) stays on container
    const farHit = expectNodeHit(
      arena.hitTestNearestNode(
        root.rect.x + root.rect.width - 2,
        bShort.rect.y + 4,
        camera,
        { mode: 'seam' },
      ) ?? { kind: 'none' },
    );
    expect(farHit.nodeId).toBe(doc.rootId);
    // near whitespace (<=3px from child) snaps to child
    const nearHit = expectNodeHit(
      arena.hitTestNearestNode(
        bShort.rect.x + bShort.rect.width + 2,
        bShort.rect.y + 4,
        camera,
        { mode: 'seam' },
      ) ?? { kind: 'none' },
    );
    expect(nearHit.nodeId).toBe(short);
  });
});

// ---------------------------------------------------------------------------
// 9. Cursor painter uses getOuterRect
// ---------------------------------------------------------------------------

describe('cursor-painter comment-aware horizontal slot', () => {
  it('places insertion slot line above a commented KV property leading strip', () => {
    const doc = new TestDoc();
    const k0 = doc.allocLeaf('k0');
    const v0 = doc.allocLeaf('v0');
    const k1 = doc.allocLeaf('k1');
    const v1 = doc.allocLeaf('v1');
    doc.setRootChildren([k0, v0, k1, v1]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'kv-grid', [k0, v0, k1, v1]),
        leaf(k0),
        leaf(v0),
        leaf(k1, undefined, { leadingComment: KEY('leading before row1') }),
        leaf(v1),
      ],
      { padding: 0 },
    );
    const leading = must(
      arena.getCommentBox(k1, 'leading'),
      'k1 leading',
    );
    const selection: SemanticSelection = {
      type: 'slot',
      parentId: doc.rootId,
      index: 2,
    };
    const cursor = computeCursorVisual(selection, arena, reader, true);
    expect(cursor).not.toBeNull();
    expect(cursor?.orientation).toBe('horizontal');
    expect(cursor?.y).toBeLessThan(leading.rect.y);
  });
});

// ---------------------------------------------------------------------------
// 10. FloatingInlineEditor comment variant
// ---------------------------------------------------------------------------

type FakeListener = (event: unknown) => void;

class FakeDocument {
  activeElement: FakeElement | null = null;
  createElement(_tag: string): FakeElement {
    return new FakeElement(this);
  }
}

class FakeElement {
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  readonly ownerDocument: FakeDocument;
  className = '';
  textContent = '';
  value = '';
  spellcheck = true;
  scrollHeight = 20;
  focused = false;
  selected = false;
  selectionStart = 0;
  selectionEnd = 0;
  rect: Rect = { x: 0, y: 0, width: 800, height: 600 };
  private readonly listeners = new Map<string, Set<FakeListener>>();

  constructor(doc: FakeDocument) {
    this.ownerDocument = doc;
  }

  getBoundingClientRect(): DOMRect {
    const { x, y, width, height } = this.rect;
    return {
      x,
      y,
      left: x,
      top: y,
      width,
      height,
      right: x + width,
      bottom: y + height,
    } as unknown as DOMRect;
  }

  addEventListener(type: string, listener: FakeListener): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: FakeListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown): void {
    const set = this.listeners.get(type);
    if (set === undefined) return;
    for (const listener of [...set]) listener(event);
  }

  appendChild(child: FakeElement): FakeElement {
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

  replaceChildren(...children: FakeElement[]): void {
    for (const child of this.children) {
      if (child.parentNode === this) child.parentNode = null;
    }
    this.children.length = 0;
    for (const child of children) {
      this.appendChild(child);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  focus(): void {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    this.focused = false;
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  select(): void {
    this.selected = true;
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

function makeEditRequest(
  overrides: Partial<InlineEditRequest> & { readonly nodeId: NodeId },
): InlineEditRequest {
  const onCommit = overrides.onCommit ?? vi.fn();
  return {
    nodeId: overrides.nodeId,
    rect: overrides.rect ?? { x: 10, y: 10, width: 160, height: 18 },
    initialText: overrides.initialText ?? 'hello',
    multiline: overrides.multiline ?? false,
    mono: overrides.mono ?? true,
    hue: overrides.hue ?? 'neutral',
    onCommit,
    ...(overrides.validate !== undefined ? { validate: overrides.validate } : {}),
    ...(overrides.onCancel !== undefined ? { onCancel: overrides.onCancel } : {}),
    ...(overrides.onHeightChange !== undefined
      ? { onHeightChange: overrides.onHeightChange }
      : {}),
    ...(overrides.textRect !== undefined ? { textRect: overrides.textRect } : {}),
    ...(overrides.portalRoot !== undefined
      ? { portalRoot: overrides.portalRoot }
      : {}),
    ...(overrides.forceMultiline !== undefined
      ? { forceMultiline: overrides.forceMultiline }
      : {}),
    ...(overrides.styleVariant !== undefined
      ? { styleVariant: overrides.styleVariant }
      : {}),
    ...(overrides.prefixText !== undefined
      ? { prefixText: overrides.prefixText }
      : {}),
  };
}

function makeKeyEvent(
  key: string,
  overrides: Partial<{
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly isComposing: boolean;
    readonly keyCode: number;
  }> = {},
) {
  return {
    key,
    shiftKey: overrides.shiftKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    isComposing: overrides.isComposing ?? false,
    keyCode: overrides.keyCode ?? 0,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

describe('FloatingInlineEditor comment variant', () => {
  it('renders sharp comment styling with non-editable prefix span', () => {
    const doc = new FakeDocument();
    const host = new FakeElement(doc);
    host.rect = { x: 0, y: 0, width: 800, height: 600 };
    const focusStack = new FocusStack();
    focusStack.push({ id: 'canvas', layer: FocusLayer.CanvasNav });
    const editor = new FloatingInlineEditor({
      host: host as unknown as HTMLElement,
      focusStack,
    });
    const palette = createThemePalette('dark');
    const cPal = resolveCommentPalette(palette);
    const onCommit = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: 1,
        initialText: 'hello',
        multiline: false,
        styleVariant: 'comment',
        prefixText: '// ',
        onCommit,
      }),
      {
        camera: makeCamera({ viewportWidth: 800, viewportHeight: 600 }),
        palette,
      },
    );
    const wrapper = must(host.children[0], 'editor wrapper');
    expect(wrapper.style.borderRadius).toBe('0px');
    expect(wrapper.style.boxShadow).toBe('none');
    expect(wrapper.style.backgroundColor).toBe(cPal.bg);
    expect(wrapper.style.border).toBe(`1px solid ${cPal.bar}`);
    expect(wrapper.style.borderLeft).toBe(`2px solid ${cPal.bar}`);
    expect(wrapper.style.display).toBe('flex');

    const prefix = wrapper.children[0];
    expect(prefix?.className).toBe('tt-inline-editor-prefix');
    expect(prefix?.textContent).toBe('// ');
    expect(prefix?.style.color).toBe(cPal.sigil);
    expect(prefix?.style.userSelect).toBe('none');
    expect(prefix?.style.borderRadius).toBe('0px');
    expect(prefix?.style.boxShadow).toBe('none');
    expect(wrapper.children[1]).toBe(editor.element);

    const input = editor.element;
    expect(input.style.fontFamily).toBe(palette.fontMono);
    expect(input.style.fontSize).toBe('11px');
    expect(input.style.lineHeight).toBe('16px');
    expect(input.style.fontStyle).toBe('normal');
    expect(input.style.color).toBe(cPal.fg);
    expect(input.style.borderRadius).toBe('0px');
    expect(input.style.boxShadow).toBe('none');
    expect(wrapper.style.borderRadius).toBe('0px');
    expect(editor.isOpen).toBe(true);
  });

  it('promotes a single-line comment editor to multiline on Shift+Enter without closing or losing focus', () => {
    const doc = new FakeDocument();
    const host = new FakeElement(doc);
    host.rect = { x: 0, y: 0, width: 800, height: 600 };
    const focusStack = new FocusStack();
    focusStack.push({ id: 'canvas', layer: FocusLayer.CanvasNav });
    const editor = new FloatingInlineEditor({
      host: host as unknown as HTMLElement,
      focusStack,
    });
    const palette = createThemePalette('dark');
    const onCommit = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: 2,
        initialText: 'hello',
        multiline: false,
        styleVariant: 'comment',
        prefixText: '// ',
        onCommit,
      }),
      {
        camera: makeCamera({ viewportWidth: 800, viewportHeight: 600 }),
        palette,
      },
    );
    const input = editor.element as unknown as FakeElement;
    input.value = 'hello';
    input.selectionStart = 2;
    input.selectionEnd = 2;
    const ev = makeKeyEvent('Enter', { shiftKey: true });
    input.dispatch('keydown', ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(ev.stopPropagation).toHaveBeenCalled();
    expect(editor.isOpen).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe('he\nllo');
    expect(input.className).toContain('tt-inline-multi');
    expect(input.style.whiteSpace).toBe('pre-wrap');
    expect(input.focused).toBe(true);
    // Inserted newline at caret.
    expect(input.selectionStart).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Wave 6B review regressions
// ---------------------------------------------------------------------------

describe('Wave 6B review fixes', () => {
  it('suppresses editing comment text runs and only frames inline comments while hovered', () => {
    const doc = new TestDoc();
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        leaf(doc.rootId, 'value', {
          leadingComment: KEY('strip note'),
          trailingComment: KEY('inline note'),
        }),
      ],
      { padding: 4 },
    );
    const camera = makeCamera();
    const rest = compileSceneIR(arena, camera, reader, 1);
    expect(
      rest.frames.some(
        (f) => f.surface === 'comment' && f.commentPlacement === 'leading',
      ),
    ).toBe(true);
    expect(
      rest.frames.some(
        (f) => f.surface === 'comment' && f.commentPlacement === 'trailing',
      ),
    ).toBe(false);
    expect(
      rest.textRuns.some(
        (r) => r.isComment === true && r.commentPlacement === 'leading',
      ),
    ).toBe(true);
    expect(
      rest.textRuns.some(
        (r) => r.isComment === true && r.commentPlacement === 'trailing',
      ),
    ).toBe(true);

    const hovered = compileSceneIR(arena, camera, reader, 2, {
      hoveredComment: { ownerNodeId: doc.rootId, placement: 'trailing' },
    });
    const inlineFrame = hovered.frames.find(
      (f) => f.surface === 'comment' && f.commentPlacement === 'trailing',
    );
    expect(inlineFrame).toBeDefined();
    expect(inlineFrame?.isHovered).toBe(true);

    const editing = compileSceneIR(arena, camera, reader, 3, {
      editingComment: { ownerNodeId: doc.rootId, placement: 'leading' },
    });
    expect(
      editing.textRuns.some(
        (r) => r.isComment === true && r.commentPlacement === 'leading',
      ),
    ).toBe(false);
    expect(
      editing.textRuns.some(
        (r) => r.isComment === true && r.commentPlacement === 'trailing',
      ),
    ).toBe(true);

    const editingInline = compileSceneIR(arena, camera, reader, 4, {
      editingComment: { ownerNodeId: doc.rootId, placement: 'trailing' },
    });
    expect(
      editingInline.textRuns.some(
        (r) => r.isComment === true && r.commentPlacement === 'trailing',
      ),
    ).toBe(false);
  });

  it('formats prefix/suffix spacing consistently in measurement, canvas runs, and DOM pool', () => {
    expect(formatCommentPrefix('//', true)).toBe('// ');
    expect(formatCommentPrefix('// ', true)).toBe('// ');
    expect(formatCommentPrefix('/*', true)).toBe('/* ');
    expect(formatCommentPrefix('//', false)).toBe('//');
    expect(formatCommentPrefix('', true)).toBe('');
    expect(formatCommentSuffix('*/', true)).toBe(' */');
    expect(formatCommentSuffix(' */', true)).toBe(' */');
    expect(formatCommentSuffix('*/', false)).toBe('*/');
    expect(formatCommentSuffix(undefined, true)).toBe('');

    const measurer = new TextMeasurer();
    const compactPrefix = measureCommentText(
      measurer,
      { text: 'HTTP port', prefix: '//' },
      'strip',
      300,
    );
    const spacedPrefix = measureCommentText(
      measurer,
      { text: 'HTTP port', prefix: '// ' },
      'strip',
      300,
    );
    expect(compactPrefix.width).toBe(spacedPrefix.width);

    const compactBlock = measureCommentText(
      measurer,
      { text: 'todo', prefix: '/*', suffix: '*/' },
      'strip',
      300,
    );
    const spacedBlock = measureCommentText(
      measurer,
      { text: 'todo', prefix: '/* ', suffix: ' */' },
      'strip',
      300,
    );
    expect(compactBlock.width).toBe(spacedBlock.width);

    const doc = new FakeDocument();
    const container = new FakeElement(doc);
    const pool = new FlatDomPool(container as unknown as HTMLElement);
    const camera = makeCamera({
      viewportWidth: 400,
      viewportHeight: 300,
    });
    const palette = createThemePalette('dark');
    const multilineComment = {
      nodeId: 1,
      rect: { x: 10, y: 10, width: 200, height: 50 },
      text: 'line1\nline2',
      hue: 'neutral' as const,
      mono: true,
      align: 'left' as const,
      multiline: true,
      isComment: true,
      commentPlacement: 'leading' as const,
      commentPrefix: '/*',
      commentSuffix: '*/',
    };
    const first = pool.sync(
      camera,
      { textRuns: [multilineComment], widgetSlots: [] },
      palette,
    );
    expect(first.activeTextCount).toBe(1);
    const leafEl = must(container.children[0], 'comment leaf');
    expect(leafEl.className).toContain('tt-dom-leaf');
    expect(leafEl.className).toContain('tt-dom-comment');
    expect(leafEl.style.display).toBe('flex');
    expect(leafEl.style.alignItems).toBe('flex-start');
    expect(leafEl.style.fontStyle).toBe('normal');
    expect(leafEl.style.borderRadius).toBe('0px');
    expect(leafEl.style.boxShadow).toBe('none');
    expect(leafEl.children).toHaveLength(2);
    const prefixEl = must(leafEl.children[0], 'prefix span');
    expect(prefixEl.className).toBe('tt-comment-sigil');
    expect(prefixEl.textContent).toBe('/* ');
    expect(prefixEl.style.flexShrink).toBe('0');
    expect(prefixEl.style.whiteSpace).toBe('pre');
    const contentEl = must(leafEl.children[1], 'content span');
    expect(contentEl.className).toBe('tt-comment-content');
    expect(contentEl.style.flex).toBe('1 1 auto');
    expect(contentEl.style.minWidth).toBe('0');
    expect(contentEl.style.whiteSpace).toBe('pre-wrap');
    expect(contentEl.children).toHaveLength(2);
    expect(contentEl.children[0]?.className).toBe('tt-comment-body');
    expect(contentEl.children[0]?.textContent).toBe('line1\nline2');
    expect(contentEl.children[1]?.textContent).toBe(' */');

    const inlineComment = {
      nodeId: 2,
      rect: { x: 10, y: 80, width: 120, height: 18 },
      text: 'note',
      hue: 'neutral' as const,
      mono: true,
      align: 'left' as const,
      multiline: false,
      isComment: true,
      commentPlacement: 'trailing' as const,
      commentPrefix: '//',
    };
    const second = pool.sync(
      camera,
      { textRuns: [inlineComment], widgetSlots: [] },
      palette,
    );
    expect(second.activeTextCount).toBe(1);
    expect(container.children[0]).toBe(leafEl);
    expect(leafEl.style.display).toBe('');
    expect(leafEl.style.alignItems).toBe('');
    expect(leafEl.style.lineHeight).toBe('18px');
    expect(leafEl.style.whiteSpace).toBe('pre');
    expect(leafEl.children[0]?.textContent).toBe('// ');
    expect(leafEl.children).toHaveLength(2);

    const normalRun = {
      nodeId: 3,
      rect: { x: 20, y: 30, width: 80, height: 20 },
      text: 'normal',
      hue: 'blue' as const,
      mono: true,
      align: 'left' as const,
      multiline: false,
    };
    const third = pool.sync(
      camera,
      { textRuns: [normalRun], widgetSlots: [] },
      palette,
    );
    expect(third.activeTextCount).toBe(1);
    expect(container.children[0]).toBe(leafEl);
    expect(leafEl.className).toBe('tt-dom-leaf');
    expect(leafEl.style.display).toBe('');
    expect(leafEl.style.alignItems).toBe('');
    expect(leafEl.style.fontStyle).toBe('');
    expect(leafEl.style.overflow).toBe('');
    expect(leafEl.style.whiteSpace).toBe('');
    expect(leafEl.textContent).toBe('normal');
  });

  it('drag mode over the upper half of row 1 tall leading comment resolves to row 1', () => {
    const doc = new TestDoc();
    const k0 = doc.allocLeaf('k0');
    const v0 = doc.allocLeaf('v0');
    const k1 = doc.allocLeaf('k1');
    const v1 = doc.allocLeaf('v1');
    doc.setRootChildren([k0, v0, k1, v1]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'kv-grid', [k0, v0, k1, v1]),
        leaf(k0),
        leaf(v0),
        leaf(k1, undefined, {
          leadingComment: {
            text: 'line one\nline two\nline three',
            prefix: '// ',
          },
        }),
        leaf(v1),
      ],
      { padding: 0 },
    );
    const leading = must(
      arena.getCommentBox(k1, 'leading'),
      'row1 leading comment',
    );
    const k1Box = must(arena.getBox(k1), 'k1 box');
    expect(leading.rect.height).toBe(3 * 16 + 2);
    expect(leading.rect.y).toBeLessThan(k1Box.rect.y);
    const camera = makeCamera();
    const upperHalfY = leading.rect.y + leading.rect.height * 0.25;
    const keyHit = arena.hitTestNearestNode(1, upperHalfY, camera, {
      mode: 'drag',
    });
    expect(keyHit?.nodeId).toBe(k1);
    const valueX =
      must(arena.getBox(v1), 'v1 box').rect.x + 2;
    const valueHit = arena.hitTestNearestNode(valueX, upperHalfY, camera, {
      mode: 'drag',
    });
    expect(valueHit?.nodeId).toBe(v1);
  });

  it('handles dual KV leading comments without clipping the value sub-strip and supports table dangling comments', () => {
    const doc = new TestDoc();
    const k = doc.allocLeaf('k');
    const v = doc.allocLeaf('v');
    doc.setRootChildren([k, v]);
    const reader = doc.build();
    const longValueLeading = 'value leading comment '.repeat(20);
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'kv-grid', [k, v]),
        leaf(k, undefined, { leadingComment: KEY('row key header') }),
        leaf(v, undefined, {
          leadingComment: { text: longValueLeading, prefix: '// ' },
        }),
      ],
      { padding: 0 },
    );
    const rootBox = must(arena.getBox(doc.rootId), 'kv root');
    const valLead = must(
      arena.getCommentBox(v, 'leading'),
      'value leading',
    );
    expect(valLead.rect.x + valLead.rect.width).toBeLessThanOrEqual(
      rootBox.rect.x + rootBox.rect.width + 1e-6,
    );
    expect(rootBox.rect.width).toBeGreaterThanOrEqual(
      valLead.rect.x + valLead.rect.width - 1e-6,
    );

    const tableDoc = new TestDoc();
    const rowId = tableDoc.allocLeaf('r0');
    tableDoc.setRootChildren([]);
    const tableReader = tableDoc.build();
    const meta: DataTableMeta = {
      columns: [{ key: 'a', title: 'A', width: 100 }],
      rowIds: [rowId],
      totalRows: 1,
      maxPreviewRows: 1,
      getCellText: () => 'x',
    };
    const tableArena = computeArena(
      tableReader,
      [
        container(tableDoc.rootId, 'data-table', [], {
          tableMeta: meta,
          danglingComment: KEY('table dangling note'),
        }),
      ],
      { padding: 0 },
    );
    const tableRegion = must(
      tableArena.getTableRegion(tableDoc.rootId),
      'table region',
    );
    const tableBox = must(
      tableArena.getBox(tableDoc.rootId),
      'table box',
    );
    const dangling = must(
      tableArena.getCommentBox(tableDoc.rootId, 'dangling'),
      'table dangling',
    );
    expect(dangling.rect.y).toBe(
      tableRegion.rect.y + tableRegion.rect.height + 2,
    );
    expect(dangling.rect.x).toBe(tableRegion.rect.x);
    expect(tableBox.rect.height).toBeGreaterThanOrEqual(
      tableRegion.rect.height + 2 + dangling.rect.height,
    );
  });

  it('places the kv dangling separator hairline in the 1px gutter above the strip', () => {
    const doc = new TestDoc();
    const k = doc.allocLeaf('k');
    const v = doc.allocLeaf('v');
    doc.setRootChildren([k, v]);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        container(doc.rootId, 'kv-grid', [k, v], {
          danglingComment: KEY('dangling note'),
        }),
        leaf(k),
        leaf(v),
      ],
      { padding: 0 },
    );
    const dangling = must(
      arena.getCommentBox(doc.rootId, 'dangling'),
      'dangling',
    );
    const keyBox = must(arena.getBox(k), 'key box');
    expect(dangling.rect.y).toBe(
      keyBox.rect.y + keyBox.rect.height + MICRO_GUTTER,
    );
    const lines = arena.getContainerGridLines(doc.rootId);
    const hairline = lines.find(
      (l) => Math.abs(l.y1 - l.y2) < 1e-6,
    );
    expect(hairline?.y1).toBe(dangling.rect.y - MICRO_GUTTER);
  });
});
