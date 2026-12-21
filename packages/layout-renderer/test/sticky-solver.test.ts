import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DocReader,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
} from '@typetree/core';
import type {
  DataTableMeta,
  FrameCamera,
  HitTarget,
  IRenderer,
  NodeDescriber,
  OverlayState,
  PrimitiveDescriptor,
  Rect,
  SceneIRPacket,
  StickyFrameState,
  TableColumnDef,
  ThemePaletteSnapshot,
  ViewportSafeInsets,
} from '../src/contracts.js';
import { Z_LAYERS } from '../src/contracts.js';
import { LayoutArena, type LayoutOptions } from '../src/layout/arena.js';
import {
  computeVirtualStickyX,
  computeVirtualStickyY,
} from '../src/layout/containers.js';
import {
  createEmptyStickyFrameState,
  solveStickyLayout,
  type StickySolverConfig,
} from '../src/layout/sticky-solver.js';
import {
  ViewportLayoutController,
  type ComputedFrame,
} from '../src/viewport/clock.js';
import {
  attachCanvasScrollbars,
  CanvasScrollbarOverlay,
} from '../src/viewport/scrollbars.js';
import { createThemePalette } from '../src/theme/palette.js';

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

function leaf(
  nodeId: NodeId,
  text = 'value',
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
  kind: PrimitiveDescriptor['container'] & string,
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
    container: kind as NonNullable<PrimitiveDescriptor['container']>,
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
  arena.compute(reader, describerFrom(descriptorMap(descriptors)), options);
  return arena;
}

function makeCamera(overrides: Partial<FrameCamera> = {}): FrameCamera {
  return {
    x: 0,
    y: 0,
    zoom: 1,
    viewportWidth: 300,
    viewportHeight: 300,
    ...overrides,
  };
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Expected ${label}`);
  return value;
}

function createTableFixture(doc: TestDoc, rowCount = 20) {
  const rowIds = Array.from({ length: rowCount }, (_, i) =>
    doc.allocLeaf(`row-${i}`),
  );
  const columns: readonly TableColumnDef[] = [
    { key: 'a', title: 'A', width: 100, pinned: 'left' },
    { key: 'b', title: 'B', width: 120, pinned: 'left' },
    { key: 'c', title: 'C', width: 100 },
    { key: 'd', title: 'D', width: 100 },
    { key: 'e', title: 'E', width: 100 },
  ];
  const footerSummary: Record<string, { text: string }> = {};
  for (const col of columns) {
    footerSummary[col.key] = { text: col.title };
  }
  const meta: DataTableMeta = {
    columns,
    rowIds,
    totalRows: rowCount,
    maxPreviewRows: rowCount,
    getCellText: (_rowId, colKey) => colKey,
    footerSummary,
  };
  return { rowIds, columns, meta };
}

// ---------------------------------------------------------------------------
// 0. Contracts
// ---------------------------------------------------------------------------

describe('Wave 5A contracts & sticky helper', () => {
  it('exposes Z_LAYERS constants and sticky HitTarget variant', () => {
    expect(Z_LAYERS).toEqual({
      bgCanvas: 1,
      bodyDom: 2,
      bodyOverlay: 3,
      stickyCanvas: 4,
      stickyDom: 5,
      scrollbars: 15,
      inlineEditor: 20,
      completionPopup: 30,
    });
    const hit: HitTarget = {
      kind: 'sticky-ancestor',
      nodeId: 3,
      rect: { x: 1, y: 2, width: 3, height: 4 },
    };
    expect(hit.kind).toBe('sticky-ancestor');
  });

  it('computeVirtualStickyX clamps at all boundaries and honors leftInset', () => {
    expect(computeVirtualStickyX(0, 10, 110, 30)).toBe(10);
    expect(computeVirtualStickyX(5, 10, 110, 30)).toBe(10);
    expect(computeVirtualStickyX(20, 10, 110, 30)).toBe(20);
    expect(computeVirtualStickyX(50, 10, 110, 30)).toBe(50);
    expect(computeVirtualStickyX(80, 10, 110, 30)).toBe(80);
    expect(computeVirtualStickyX(90, 10, 110, 30)).toBe(80);
    expect(computeVirtualStickyX(500, 10, 110, 30)).toBe(80);

    // leftInset shifts desired position.
    expect(computeVirtualStickyX(0, 10, 110, 30, 15)).toBe(15);
    expect(computeVirtualStickyX(10, 10, 110, 30, 15)).toBe(25);
    expect(computeVirtualStickyX(10, 10, 110, 30, 80)).toBe(80);

    // colRight - stickyWidth <= colLeft clamps to colLeft.
    expect(computeVirtualStickyX(0, 10, 30, 40)).toBe(10);
    expect(computeVirtualStickyX(50, 10, 30, 40)).toBe(10);
    expect(computeVirtualStickyX(10, 10, 10, 5)).toBe(10);
  });

  it('createEmptyStickyFrameState returns an inert safe state', () => {
    const empty = createEmptyStickyFrameState();
    expect(empty.hasActiveSticky).toBe(false);
    expect(empty.blockHeaders).toEqual([]);
    expect(empty.blockTopInset).toBe(0);
    expect(empty.tables.size).toBe(0);
    expect(empty.kvKeys.size).toBe(0);
    expect(empty.occlusionRects).toEqual([]);
    expect(
      empty.getSafeInsetsForRect({ x: 0, y: 0, width: 10, height: 10 }),
    ).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });
});

// ---------------------------------------------------------------------------
// 1. Ancestor block sticky stack
// ---------------------------------------------------------------------------

describe('StickyLayoutSolver — ancestor block headers', () => {
  function makeNestedDoc() {
    const doc = new TestDoc();
    const topLeaf = doc.allocLeaf('top');
    const rowLeaves = Array.from({ length: 10 }, (_, i) =>
      doc.allocLeaf(`rowvalue-${i}`),
    );
    const nestedId = doc.allocContainer(rowLeaves);
    const outerId = doc.allocContainer([topLeaf, nestedId]);
    doc.setRootChildren([outerId]);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', [outerId]),
      container(outerId, 'stack', [topLeaf, nestedId], {
        stickyTitle: 'Outer',
        stickySummary: '{10 keys}',
        hue: 'purple',
        decor: 'sbracket',
        collapsible: true,
      }),
      leaf(topLeaf, 'top', { hue: 'neutral' }),
      container(nestedId, 'stack', rowLeaves, {
        stickyTitle: 'Nested',
        hue: 'blue',
        decor: 'hint-bar',
      }),
      ...rowLeaves.map((id) => leaf(id, 'rowvalue-0')),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    return { doc, reader, arena, outerId, nestedId, topLeaf, rowLeaves };
  }

  it('emits nested ancestor bars with depth, summary, decor, foldRect and stack insets', () => {
    const { doc, arena, outerId, nestedId } = makeNestedDoc();
    const camera = makeCamera({
      x: 0,
      y: 50,
      viewportWidth: 300,
      viewportHeight: 400,
    });
    const state = solveStickyLayout(arena, camera);

    expect(state.hasActiveSticky).toBe(true);
    expect(state.blockTopInset).toBe(40);
    expect(state.blockHeaders).toHaveLength(2);

    const outer = must(state.blockHeaders[0], 'outer header');
    const nested = must(state.blockHeaders[1], 'nested header');
    expect(outer.nodeId).toBe(outerId);
    expect(outer.depth).toBe(0);
    expect(outer.label).toBe('Outer');
    expect(outer.summary).toBe('{10 keys}');
    expect(outer.hue).toBe('purple');
    expect(outer.decor).toBe('sbracket');
    expect(outer.rect).toEqual({
      x: 0,
      y: 50,
      width: must(arena.getBox(outerId), 'outer box').rect.width,
      height: 20,
    });
    expect(outer.blockRect).toEqual(must(arena.getBox(outerId), 'outer box').rect);
    // Fold rect is vertically centered inside the 20px bar (18px fold rect).
    expect(outer.foldRect).toBeDefined();
    expect(outer.foldRect?.x).toBe(2);
    expect(outer.foldRect?.y).toBe(51);
    expect(outer.foldRect?.height).toBe(18);

    expect(nested.nodeId).toBe(nestedId);
    expect(nested.depth).toBe(1);
    expect(nested.label).toBe('Nested');
    expect(nested.rect.y).toBe(70);
    expect(nested.rect.height).toBe(20);
    expect(state.occlusionRects.slice(0, 2)).toEqual([
      { rect: outer.rect, layer: 'sticky-ancestor' },
      { rect: nested.rect, layer: 'sticky-ancestor' },
    ]);

    // Header rects clamp horizontally to the viewport.
    const shifted = solveStickyLayout(arena, {
      ...camera,
      x: 4,
      viewportWidth: 30,
    });
    const clampedOuter = must(shifted.blockHeaders[0], 'clamped outer');
    expect(clampedOuter.rect.x).toBe(4);
    expect(clampedOuter.rect.width).toBeLessThanOrEqual(30);
    expect(clampedOuter.rect.width).toBeGreaterThanOrEqual(24);

    // Unscrolled viewport at y=0 must NOT emit ancestor sticky headers.
    const unscrolled = solveStickyLayout(
      arena,
      makeCamera({ x: 0, y: 0, viewportWidth: 300, viewportHeight: 400 }),
    );
    expect(unscrolled.blockHeaders).toHaveLength(0);
    expect(unscrolled.blockTopInset).toBe(0);

    // Disabled state is inert.
    const disabled = solveStickyLayout(arena, camera, { enabled: false });
    expect(disabled.hasActiveSticky).toBe(false);
    expect(disabled.blockHeaders).toEqual([]);
  });

  it('respects maxAncestorDepth and maxAncestorViewportFraction', () => {
    const { arena } = makeNestedDoc();
    const camera = makeCamera({
      x: 0,
      y: 50,
      viewportWidth: 300,
      viewportHeight: 400,
    });
    const one = solveStickyLayout(arena, camera, { maxAncestorDepth: 1 });
    expect(one.blockHeaders).toHaveLength(1);
    expect(one.blockTopInset).toBe(20);

    const tiny = solveStickyLayout(arena, camera, {
      maxAncestorViewportFraction: 0.04,
    });
    // maxStackH = min(60, 16) = 16 < 20 => no header fits.
    expect(tiny.blockHeaders).toHaveLength(0);
    expect(tiny.blockTopInset).toBe(0);
  });

  it('smoothly pushes a header out against the bottom of its block', () => {
    const { arena, outerId } = makeNestedDoc();
    const outerBottom = must(arena.getBox(outerId), 'outer box').rect.y +
      must(arena.getBox(outerId), 'outer box').rect.height;
    const state = solveStickyLayout(
      arena,
      makeCamera({
        x: 0,
        y: outerBottom - 13,
        viewportWidth: 300,
        viewportHeight: 100,
      }),
    );
    expect(state.blockHeaders).toHaveLength(1);
    expect(state.blockHeaders[0]?.rect.y).toBe(outerBottom - 20);
    expect(state.blockTopInset).toBe(13);
  });

  it('suppresses a KV-value ancestor header while its sibling key is horizontally visible', () => {
    const doc = new TestDoc();
    const keyId = doc.allocLeaf('longkeyname');
    const rows = Array.from({ length: 5 }, (_, i) =>
      doc.allocLeaf(`rowvalue-${i}`),
    );
    const valueId = doc.allocContainer(rows);
    doc.setRootChildren([keyId, valueId]);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', [keyId, valueId]),
      leaf(keyId, 'longkeyname'),
      container(valueId, 'stack', rows, {
        stickyTitle: 'ValueBox',
        hue: 'green',
        decor: 'hint-bar',
      }),
      ...rows.map((id) => leaf(id, 'rowvalue-0')),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const keyBox = must(arena.getBox(keyId), 'key box');
    const valueBox = must(arena.getBox(valueId), 'value box');

    // Key visible on screen => value ancestor header suppressed.
    const visible = solveStickyLayout(
      arena,
      makeCamera({
        x: 0,
        y: 30,
        viewportWidth: 300,
        viewportHeight: 120,
      }),
    );
    expect(visible.blockHeaders).toHaveLength(0);

    // Key scrolled off-left (right edge <= viewLeft + 24) => header appears.
    const offLeft = solveStickyLayout(
      arena,
      makeCamera({
        x: keyBox.rect.x + keyBox.rect.width - 24,
        y: 30,
        viewportWidth: 300,
        viewportHeight: 120,
      }),
    );
    expect(offLeft.blockHeaders).toHaveLength(1);
    const header = must(offLeft.blockHeaders[0], 'value header');
    expect(header.nodeId).toBe(valueId);
    expect(header.label).toBe('ValueBox');
    expect(header.blockRect).toEqual(valueBox.rect);
    expect(header.rect.x).toBe(valueBox.rect.x);
    expect(header.rect.width).toBeCloseTo(valueBox.rect.width, 10);
  });
});

// ---------------------------------------------------------------------------
// 2. KV-grid sticky keys
// ---------------------------------------------------------------------------

describe('StickyLayoutSolver — KV-grid sticky keys', () => {
  function makeKvDoc(pairCount = 12) {
    const doc = new TestDoc();
    const keys: NodeId[] = [];
    const values: NodeId[] = [];
    const children: NodeId[] = [];
    for (let i = 0; i < pairCount; i++) {
      const keyId = doc.allocLeaf(`k${i}`);
      const valueId = doc.allocLeaf('line1\nline2\nline3\nline4\nline5');
      keys.push(keyId);
      values.push(valueId);
      children.push(keyId, valueId);
    }
    doc.setRootChildren(children);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', children),
      ...keys.map((id, i) =>
        leaf(id, `k${i}`, i === 0 ? { collapsible: true } : {}),
      ),
      ...values.map((id) => leaf(id, 'line1\nline2\nline3\nline4\nline5', {
        multiline: true,
      })),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    return { doc, reader, arena, keys, values };
  }

  it('solves sticky visual rect, delta, foldRect and non-sticky visible rows', () => {
    const { doc, arena, keys } = makeKvDoc();
    const key0 = must(keys[0], 'key0');
    const key1 = must(keys[1], 'key1');
    const key0Box = must(arena.getBox(key0), 'key0 box');
    const key1Box = must(arena.getBox(key1), 'key1 box');
    const camera = makeCamera({
      x: 0,
      y: 40,
      viewportWidth: 200,
      viewportHeight: 120,
    });
    const state = solveStickyLayout(arena, camera);

    expect(state.hasActiveSticky).toBe(true);
    expect(state.kvKeys.size).toBe(2);
    const g0 = must(state.kvKeys.get(key0), 'key0 geometry');
    expect(g0.nodeId).toBe(key0);
    expect(g0.stickyY).toBe(42);
    expect(g0.deltaY).toBe(42);
    expect(g0.isSticky).toBe(true);
    expect(g0.visualRect).toEqual({
      x: key0Box.rect.x,
      y: 42,
      width: key0Box.rect.width,
      height: 18,
    });
    expect(g0.foldRect).toBeDefined();
    expect(g0.foldRect?.y).toBe(42);
    expect(g0.foldRect?.height).toBe(18);

    const g1 = must(state.kvKeys.get(key1), 'key1 geometry');
    expect(g1.stickyY).toBe(key1Box.rect.y);
    expect(g1.deltaY).toBe(0);
    expect(g1.isSticky).toBe(false);

    // Past the bottom of row 0 the sticky label is clamped to rowBottom - height.
    const bottomState = solveStickyLayout(arena, {
      ...camera,
      y: 85,
    });
    const bottom0 = must(bottomState.kvKeys.get(key0), 'key0 bottom geometry');
    expect(bottom0.stickyY).toBe(90 - 18);
    expect(bottom0.isSticky).toBe(true);

    // Config override enabled false.
    expect(solveStickyLayout(arena, camera, { enabled: false }).kvKeys.size).toBe(0);

    // Existing virtual sticky helper remains consistent.
    expect(computeVirtualStickyY(40, 0, 90, 18, 2)).toBe(42);
  });

  it('offsets sticky keys beneath ancestor block headers and kvTopInset', () => {
    const doc = new TestDoc();
    const pairCount = 6;
    const keys: NodeId[] = [];
    const values: NodeId[] = [];
    const children: NodeId[] = [];
    for (let i = 0; i < pairCount; i++) {
      const keyId = doc.allocLeaf(`k${i}`);
      const valueId = doc.allocLeaf('line1\nline2\nline3\nline4\nline5');
      keys.push(keyId);
      values.push(valueId);
      children.push(keyId, valueId);
    }
    doc.setRootChildren(children);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'kv-grid', children, {
        stickyTitle: 'KV Root',
        stickySummary: '{6 keys}',
        hue: 'green',
      }),
      ...keys.map((id, i) => leaf(id, `k${i}`)),
      ...values.map((id) =>
        leaf(id, 'line1\nline2\nline3\nline4\nline5', { multiline: true }),
      ),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const key0 = must(keys[0], 'key0');
    const camera = makeCamera({
      x: 0,
      y: 40,
      viewportWidth: 200,
      viewportHeight: 120,
    });
    const state = solveStickyLayout(arena, camera);
    expect(state.blockHeaders).toHaveLength(1);
    const header = must(state.blockHeaders[0], 'root header');
    expect(header.label).toBe('KV Root');
    expect(header.summary).toBe('{6 keys}');
    expect(header.rect.y).toBe(40);
    expect(state.blockTopInset).toBe(20);

    const g0 = must(state.kvKeys.get(key0), 'key0 geometry');
    // max(kvTopInset=2, ancestorInset=20) => stickyY = viewTop + 20.
    expect(g0.stickyY).toBe(60);
    expect(g0.deltaY).toBe(60);

    const override = solveStickyLayout(arena, camera, { kvTopInset: 30 });
    expect(must(override.kvKeys.get(key0), 'override key0').stickyY).toBe(70);
  });

  it('walks only visible KV rows in a large grid', () => {
    const { arena, keys } = makeKvDoc(600);
    const camera = makeCamera({
      x: 0,
      y: 2000,
      viewportWidth: 200,
      viewportHeight: 60,
    });
    const state = solveStickyLayout(arena, camera);
    expect(state.kvKeys.size).toBeGreaterThan(0);
    expect(state.kvKeys.size).toBeLessThan(10);
    for (const geometry of state.kvKeys.values()) {
      expect(keys).toContain(geometry.nodeId);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. DataTable 2D sticky headers/footers/frozen columns
// ---------------------------------------------------------------------------

describe('StickyLayoutSolver — DataTable 2D sticky', () => {
  it('solves sticky header, sticky footer, frozen left columns, bands and occlusion', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const reader = doc.build();
    const arena = computeArena(reader, [tableDescriptor(doc.rootId, fixture.meta)], {
      padding: 0,
    });
    const tableId = doc.rootId;
    const table = must(arena.getTableRegion(tableId), 'table region');
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });
    const state = solveStickyLayout(arena, camera);

    expect(state.blockHeaders).toHaveLength(0);
    expect(state.hasActiveSticky).toBe(true);
    expect(state.tables.size).toBe(1);
    const geom = must(state.tables.get(tableId), 'table geometry');
    expect(geom.tableId).toBe(tableId);
    expect(geom.isHeaderSticky).toBe(true);
    expect(geom.headerY).toBe(100);
    expect(geom.isFooterSticky).toBe(true);
    expect(geom.footerY).toBe(262);
    expect(geom.frozenColCount).toBe(2);
    expect(geom.frozenWidth).toBe(221);
    expect(geom.frozenOriginX).toBe(50);
    expect(geom.isLeftFrozen).toBe(true);

    expect(geom.headerBandRect).toEqual({
      x: 50,
      y: 100,
      width: 300,
      height: 20,
    });
    expect(geom.footerBandRect).toEqual({
      x: 50,
      y: 262,
      width: 300,
      height: 18,
    });
    expect(geom.frozenBandRect).toEqual({
      x: 50,
      y: 120,
      width: 221,
      height: 142,
    });
    expect(geom.topLeftCornerRect).toEqual({
      x: 50,
      y: 100,
      width: 221,
      height: 20,
    });
    expect(geom.bottomLeftCornerRect).toEqual({
      x: 50,
      y: 262,
      width: 221,
      height: 18,
    });

    expect(state.occlusionRects).toEqual([
      { rect: geom.headerBandRect, layer: 'sticky-1d' },
      { rect: geom.footerBandRect, layer: 'sticky-1d' },
      { rect: geom.frozenBandRect, layer: 'sticky-1d' },
      { rect: geom.topLeftCornerRect, layer: 'sticky-2d' },
      { rect: geom.bottomLeftCornerRect, layer: 'sticky-2d' },
    ]);

    // Safe insets for a scrolling-column data cell.
    const scrollingCell: Rect = {
      x: must(table.colX[2], 'colX2'),
      y: must(table.rowsStartY, 'rowsStartY'),
      width: must(table.colWidths[2], 'colW2'),
      height: table.rowHeight,
    };
    expect(scrollingCell.x).toBe(222);
    expect(state.getSafeInsetsForRect(scrollingCell)).toEqual({
      top: 20,
      bottom: 18,
      left: 221,
      right: 0,
    });

    // Safe insets for a frozen-column data cell do not reserve left.
    const frozenCell: Rect = {
      x: must(table.colX[0], 'colX0'),
      y: must(table.rowsStartY, 'rowsStartY'),
      width: must(table.colWidths[0], 'colW0'),
      height: table.rowHeight,
    };
    expect(state.getSafeInsetsForRect(frozenCell)).toEqual({
      top: 20,
      bottom: 18,
      left: 0,
      right: 0,
    });

    // Header target only reserves left (target is not a data row).
    const headerTarget: Rect = {
      x: 222,
      y: table.rect.y,
      width: 100,
      height: table.headerHeight,
    };
    expect(state.getSafeInsetsForRect(headerTarget)).toEqual({
      top: 0,
      bottom: 0,
      left: 221,
      right: 0,
    });

    // Explicit tableId lookup and no-table lookup.
    expect(
      state.getSafeInsetsForRect({ x: 0, y: 0, width: 1, height: 1 }, tableId),
    ).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    expect(
      state.getSafeInsetsForRect({ x: 5000, y: 5000, width: 10, height: 10 }),
    ).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });

    // Off-screen table target still resolves potential sticky header/footer/frozen insets.
    const farAwayState = solveStickyLayout(
      arena,
      makeCamera({ x: 0, y: 5000, viewportWidth: 300, viewportHeight: 180 }),
    );
    expect(farAwayState.tables.size).toBe(0);
    expect(farAwayState.getSafeInsetsForRect(scrollingCell, tableId)).toEqual({
      top: 20,
      bottom: 18,
      left: 221,
      right: 0,
    });
  });

  it('does not emit a Pass A ancestor bar for a root data-table with stickyTitle', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [
        tableDescriptor(doc.rootId, fixture.meta, {
          stickyTitle: 'Table',
        }),
      ],
      { padding: 0 },
    );
    const tableId = doc.rootId;
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });
    const state = solveStickyLayout(arena, camera);

    expect(state.blockHeaders).toHaveLength(0);
    expect(state.blockTopInset).toBe(0);
    const geom = must(state.tables.get(tableId), 'root table geometry');
    expect(geom.isHeaderSticky).toBe(true);
    expect(geom.headerY).toBe(100);
    expect(geom.headerBandRect?.y).toBe(100);
  });

  it('shifts sticky footer up by footerBottomInset from config or arena sticky config', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, fixture.meta)],
      { padding: 0 },
    );
    const tableId = doc.rootId;
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });

    const direct = solveStickyLayout(arena, camera, { footerBottomInset: 10 });
    const directGeom = must(direct.tables.get(tableId), 'direct footer geom');
    expect(directGeom.isFooterSticky).toBe(true);
    expect(directGeom.footerY).toBe(252);

    arena.setStickyConfig({ footerBottomInset: 10 });
    expect(arena.getStickyConfig()).toEqual({ footerBottomInset: 10 });
    const viaArena = solveStickyLayout(arena, camera);
    const arenaGeom = must(viaArena.tables.get(tableId), 'arena footer geom');
    expect(arenaGeom.isFooterSticky).toBe(true);
    expect(arenaGeom.footerY).toBe(252);

    arena.setStickyConfig(undefined);
    const reset = solveStickyLayout(arena, camera);
    expect(must(reset.tables.get(tableId), 'reset footer geom').footerY).toBe(
      262,
    );
  });

  it('honors stickyHeader/stickyFooter/meta flags and minScrollingTableWidth', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const reader = doc.build();
    const arena = computeArena(reader, [tableDescriptor(doc.rootId, fixture.meta)], {
      padding: 0,
    });
    const tableId = doc.rootId;
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });

    const noHeader = solveStickyLayout(arena, camera, {
      enableTableStickyHeader: false,
    });
    const gNoHeader = must(noHeader.tables.get(tableId), 'no header geom');
    expect(gNoHeader.isHeaderSticky).toBe(false);
    expect(gNoHeader.headerBandRect).toBeUndefined();
    expect(gNoHeader.topLeftCornerRect).toBeUndefined();

    const noFooter = solveStickyLayout(arena, camera, {
      enableTableStickyFooter: false,
    });
    const gNoFooter = must(noFooter.tables.get(tableId), 'no footer geom');
    expect(gNoFooter.isFooterSticky).toBe(false);
    expect(gNoFooter.footerBandRect).toBeUndefined();
    expect(gNoFooter.bottomLeftCornerRect).toBeUndefined();

    const noFreeze = solveStickyLayout(arena, camera, {
      minScrollingTableWidth: 400,
    });
    const gNoFreeze = must(noFreeze.tables.get(tableId), 'no freeze geom');
    expect(gNoFreeze.isLeftFrozen).toBe(false);
    expect(gNoFreeze.frozenOriginX).toBe(0);
    expect(gNoFreeze.frozenBandRect).toBeUndefined();
    expect(gNoFreeze.topLeftCornerRect).toBeUndefined();

    const disabledAll = solveStickyLayout(arena, camera, {
      enableTableStickyHeader: false,
      enableTableStickyFooter: false,
      enableTableFrozenLeft: false,
    });
    const gDisabled = must(disabledAll.tables.get(tableId), 'disabled geom');
    expect(gDisabled.isHeaderSticky).toBe(false);
    expect(gDisabled.isFooterSticky).toBe(false);
    expect(gDisabled.isLeftFrozen).toBe(false);
    expect(disabledAll.hasActiveSticky).toBe(false);
    expect(disabledAll.occlusionRects).toEqual([]);
  });

  it('stacks a table sticky header below ancestor block headers', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const tableId = doc.allocContainer();
    doc.setRootChildren([tableId]);
    const reader = doc.build();
    const descriptors: PrimitiveDescriptor[] = [
      container(doc.rootId, 'stack', [tableId], {
        stickyTitle: 'Root',
        hue: 'blue',
        decor: 'hint-bar',
      }),
      tableDescriptor(tableId, fixture.meta),
    ];
    const arena = computeArena(reader, descriptors, { padding: 0 });
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });
    const state = solveStickyLayout(arena, camera);
    expect(state.blockHeaders).toHaveLength(1);
    expect(state.blockTopInset).toBe(20);

    const geom = must(state.tables.get(tableId), 'nested table geom');
    expect(geom.isHeaderSticky).toBe(true);
    expect(geom.headerY).toBe(120);
    expect(geom.headerBandRect?.y).toBe(120);
    expect(geom.frozenBandRect?.y).toBe(140);

    const region = must(arena.getTableRegion(tableId), 'nested region');
    const cell: Rect = {
      x: must(region.colX[2], 'colX'),
      y: region.rowsStartY,
      width: must(region.colWidths[2], 'colW'),
      height: region.rowHeight,
    };
    expect(state.getSafeInsetsForRect(cell, tableId).top).toBe(40);
  });
});

// ---------------------------------------------------------------------------
// 4. Minimal fake DOM for clock & scrollbars tests
// ---------------------------------------------------------------------------

type Listener = (event: any) => void;

class TestWindow {
  devicePixelRatio = 1;
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string, event: any = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

class TestDocument {
  defaultView: TestWindow | null = null;
  activeElement: TestElement | null = null;
  createElement(tag: string): TestElement {
    return new TestElement(this, tag.toUpperCase());
  }
}

class TestElement {
  readonly ownerDocument: TestDocument;
  readonly tagName: string;
  readonly style: Record<string, string>;
  styleWriteCount = 0;
  readonly children: TestElement[] = [];
  parentNode: TestElement | null = null;
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly captured = new Set<number>();
  className = '';
  textContent = '';
  clientWidth = 0;
  clientHeight = 0;
  rect: Rect = { x: 0, y: 0, width: 400, height: 300 };

  constructor(doc: TestDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName;
    this.style = new Proxy({} as Record<string, string>, {
      set: (target, prop, value) => {
        this.styleWriteCount += 1;
        target[prop as string] = String(value);
        return true;
      },
    });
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
      toJSON: () => ({ ...this.rect }),
    } as unknown as DOMRect;
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: any): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  setPointerCapture(pointerId: number): void {
    this.captured.add(pointerId);
  }
  releasePointerCapture(pointerId: number): void {
    this.captured.delete(pointerId);
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.captured.has(pointerId);
  }

  appendChild(child: TestElement): TestElement {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: TestElement): TestElement {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
}

function asElement<T>(el: T): HTMLElement {
  return el as unknown as HTMLElement;
}

function createPacket(contentSize: { width: number; height: number }): SceneIRPacket {
  return {
    rev: 1,
    contentSize,
    frames: [],
    decors: [],
    textRuns: [],
    widgetSlots: [],
    gridLines: [],
  };
}

function createOverlay(): OverlayState {
  return {
    range: null,
    cursor: null,
    hoveredHandle: null,
    activeHandle: null,
    searchHighlights: [],
    activeSearchHighlight: null,
  };
}

const darkPalette: ThemePaletteSnapshot = createThemePalette('dark');

function createClock(options: {
  camera?: Partial<FrameCamera>;
  size?: { width: number; height: number } | (() => { width: number; height: number });
  overscrollPad?: number;
  stickyInsetsProvider?: () => Partial<ViewportSafeInsets>;
} = {}) {
  const computes: FrameCamera[] = [];
  const commits: FrameCamera[] = [];
  const renderer: IRenderer = {
    id: 'test-clock-renderer',
    attach: () => {},
    resize: () => {},
    commitFrame: (camera) => {
      commits.push(camera);
    },
    detach: () => {},
  };
  const sizeOption = options.size;
  const getSize =
    typeof sizeOption === 'function'
      ? sizeOption
      : () => sizeOption ?? { width: 1000, height: 1000 };
  const controller = new ViewportLayoutController({
    renderer,
    initialCamera: options.camera ?? {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    },
    ...(options.overscrollPad !== undefined
      ? { overscrollPad: options.overscrollPad }
      : {}),
    ...(options.stickyInsetsProvider !== undefined
      ? { stickyInsetsProvider: options.stickyInsetsProvider }
      : {}),
    requestFrame: () => 0,
    cancelFrame: () => {},
    onComputeFrame: (camera): ComputedFrame => {
      computes.push(camera);
      return {
        packet: createPacket(getSize()),
        overlay: createOverlay(),
        palette: darkPalette,
      };
    },
  });
  return { controller, computes, commits };
}

function makeWheelEvent(overrides: Record<string, unknown>): any {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    clientX: 0,
    clientY: 0,
    preventDefault: vi.fn(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 5. ViewportLayoutController — single-snap, overscroll, ensureVisible, input
// ---------------------------------------------------------------------------

describe('ViewportLayoutController — Wave 5A upgrades', () => {
  it('uses one single-snapped render camera for compute, commit and getRenderCamera', () => {
    const doc = new TestDocument();
    const win = new TestWindow();
    win.devicePixelRatio = 2;
    doc.defaultView = win;
    const host = doc.createElement('DIV');
    host.clientWidth = 400;
    host.clientHeight = 300;
    const { controller, computes, commits } = createClock({
      camera: {
        x: 0.3,
        y: 0.7,
        zoom: 1,
        viewportWidth: 400,
        viewportHeight: 300,
      },
      size: { width: 1000, height: 1000 },
    });
    controller.attach(asElement(host));
    computes.length = 0;
    commits.length = 0;
    controller.scrollTo(0.3, 0.7);
    controller.flushNow();

    expect(computes).toHaveLength(1);
    expect(commits).toHaveLength(1);
    const computeCamera = must(computes[0], 'compute camera');
    const commitCamera = must(commits[0], 'commit camera');
    expect(computeCamera).toEqual(commitCamera);
    expect(computeCamera.x).toBe(0.5);
    expect(computeCamera.y).toBe(0.5);
    expect(controller.getRenderCamera()).toEqual(computeCamera);
    controller.detach();
  });

  it('applies overscrollPad only on axes whose content overflows', () => {
    const { controller } = createClock({
      camera: { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
      overscrollPad: 40,
    });

    controller.setContentSize({ width: 300, height: 200 });
    let bounds = controller.getScrollBounds();
    expect(bounds).toMatchObject({
      maxScrollX: 0,
      maxScrollY: 0,
      contentWidth: 300,
      contentHeight: 200,
      viewWidth: 400,
      viewHeight: 300,
      worldViewWidth: 400,
      worldViewHeight: 300,
    });
    controller.scrollTo(100, 100);
    expect(controller.getCamera()).toMatchObject({ x: 0, y: 0 });

    controller.setContentSize({ width: 500, height: 250 });
    bounds = controller.getScrollBounds();
    expect(bounds).toMatchObject({
      maxScrollX: 140,
      maxScrollY: 0,
      contentWidth: 540,
      contentHeight: 250,
    });
    controller.scrollTo(999, 999);
    expect(controller.getCamera()).toMatchObject({ x: 140, y: 0 });

    controller.setContentSize({ width: 800, height: 600 });
    bounds = controller.getScrollBounds();
    expect(bounds).toMatchObject({
      maxScrollX: 440,
      maxScrollY: 340,
      contentWidth: 840,
      contentHeight: 640,
    });
    controller.scrollTo(9999, 9999);
    expect(controller.getCamera()).toMatchObject({ x: 440, y: 340 });
  });

  it('ensureVisible scales pad by zoom and respects sticky insets', () => {
    const { controller } = createClock({
      camera: { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
    });
    controller.setContentSize({ width: 1000, height: 1000 });

    controller.ensureVisible(
      { x: 700, y: 750, width: 60, height: 30 },
      {
        padPx: 16,
        insets: { top: 40, bottom: 20, left: 30, right: 10 },
      },
    );
    expect(controller.getCamera()).toMatchObject({ x: 386, y: 516 });

    controller.scrollTo(0, 0);
    controller.ensureVisible(
      { x: 120, y: 110, width: 500, height: 400 },
      { padPx: 16, insets: { top: 40, bottom: 20, left: 30, right: 10 } },
    );
    expect(controller.getCamera()).toMatchObject({ x: 74, y: 54 });

    // Degenerate huge insets are clamped to 70% of each viewport span.
    controller.scrollTo(0, 0);
    controller.ensureVisible(
      { x: 500, y: 500, width: 10, height: 10 },
      {
        padPx: 16,
        insets: { top: 400, bottom: 400, left: 400, right: 400 },
      },
    );
    expect(controller.getCamera()).toMatchObject({ x: 266, y: 331 });

    // Zoom 2: padPx 16 becomes 8 world units.
    controller.setZoom(2, 0, 0);
    controller.scrollTo(0, 0);
    controller.ensureVisible(
      { x: 180, y: 130, width: 30, height: 20 },
      { padPx: 16, insets: { top: 20, bottom: 10 } },
    );
    expect(controller.getCamera()).toMatchObject({ x: 18, y: 18, zoom: 2 });
  });

  it('clamps wheel zoom deltas, boosts trackpad pinch, and hard-locks Shift+Wheel horizontally', () => {
    const doc = new TestDocument();
    const win = new TestWindow();
    doc.defaultView = win;
    const host = doc.createElement('DIV');
    host.clientWidth = 400;
    host.clientHeight = 300;
    host.rect = { x: 10, y: 20, width: 400, height: 300 };
    const { controller } = createClock({
      camera: { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
      size: { width: 2000, height: 2000 },
    });
    controller.attach(asElement(host));

    // Huge discrete tick is clamped (dy <= 240) and factor capped at 1.33.
    const huge = makeWheelEvent({
      deltaY: -10000,
      ctrlKey: true,
      clientX: 110,
      clientY: 70,
    });
    host.dispatch('wheel', huge);
    expect(huge.preventDefault).toHaveBeenCalledTimes(1);
    expect(controller.getCamera().zoom).toBeCloseTo(1.33, 10);

    // Lower cap too.
    controller.setZoom(1, 0, 0);
    const shrink = makeWheelEvent({
      deltaY: 10000,
      ctrlKey: true,
    });
    host.dispatch('wheel', shrink);
    expect(controller.getCamera().zoom).toBeCloseTo(0.75, 10);

    // Trackpad pinch (fractional small delta) uses 4x sensitivity.
    controller.setZoom(1, 0, 0);
    const pinch = makeWheelEvent({
      deltaY: -4.25,
      ctrlKey: true,
      deltaMode: 0,
    });
    host.dispatch('wheel', pinch);
    expect(controller.getCamera().zoom).toBeCloseTo(
      Math.exp(4.25 * 0.0015 * 4),
      10,
    );

    // Shift+Wheel picks dominant delta and never drifts vertically.
    controller.setZoom(1, 0, 0);
    controller.scrollTo(0, 0);
    host.dispatch(
      'wheel',
      makeWheelEvent({ deltaX: 30, deltaY: 50, shiftKey: true }),
    );
    expect(controller.getCamera()).toMatchObject({ x: 50, y: 0 });

    controller.scrollTo(0, 0);
    host.dispatch(
      'wheel',
      makeWheelEvent({ deltaX: 80, deltaY: 10, shiftKey: true }),
    );
    expect(controller.getCamera()).toMatchObject({ x: 80, y: 0 });

    controller.detach();
  });

  it('implements Space+Drag hand pan, ignores controls, and clears on blur/keyup/detach', () => {
    const doc = new TestDocument();
    const win = new TestWindow();
    doc.defaultView = win;
    const host = doc.createElement('DIV');
    host.clientWidth = 400;
    host.clientHeight = 300;
    const { controller } = createClock({
      camera: { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
      size: { width: 2000, height: 2000 },
    });
    controller.attach(asElement(host));
    host.style.cursor = '';

    // Plain left drag does nothing without Space held.
    const plainDown = { button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault: vi.fn() };
    host.dispatch('pointerdown', plainDown);
    expect(plainDown.preventDefault).not.toHaveBeenCalled();
    expect(host.hasPointerCapture(1)).toBe(false);
    expect(controller.isPanning()).toBe(false);

    // Space keydown sets panning readiness without preventing default.
    const spaceDown = {
      key: ' ',
      code: 'Space',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: vi.fn(),
    };
    host.dispatch('keydown', spaceDown);
    expect(controller.isPanning()).toBe(true);
    expect(spaceDown.preventDefault).not.toHaveBeenCalled();

    // Ignored interactive controls skip Space+Drag pan.
    const controlTarget = {
      closest: (selector: string) =>
        selector.includes('data-tt-widget-control') ? { tagName: 'DIV' } : null,
    };
    const blockedDown = {
      button: 0,
      pointerId: 2,
      clientX: 100,
      clientY: 100,
      target: controlTarget,
      preventDefault: vi.fn(),
    };
    host.dispatch('pointerdown', blockedDown);
    expect(blockedDown.preventDefault).not.toHaveBeenCalled();
    expect(host.hasPointerCapture(2)).toBe(false);
    expect(host.style.cursor).toBe('');

    // Space+Left drag pans.
    const panDown = {
      button: 0,
      pointerId: 5,
      clientX: 200,
      clientY: 150,
      preventDefault: vi.fn(),
    };
    host.dispatch('pointerdown', panDown);
    expect(panDown.preventDefault).toHaveBeenCalledTimes(1);
    expect(host.hasPointerCapture(5)).toBe(true);
    expect(host.style.cursor).toBe('grabbing');
    host.dispatch('pointermove', {
      pointerId: 5,
      clientX: 170,
      clientY: 120,
    });
    expect(controller.getCamera()).toMatchObject({ x: 30, y: 30 });
    host.dispatch('pointerup', { pointerId: 5 });
    expect(host.hasPointerCapture(5)).toBe(false);
    expect(host.style.cursor).toBe('');
    expect(controller.isPanning()).toBe(true);

    // Keyup clears spaceHeld.
    host.dispatch('keyup', { code: 'Space' });
    expect(controller.isPanning()).toBe(false);

    // Editable targets do not arm Space pan.
    host.dispatch('keydown', {
      key: ' ',
      code: 'Space',
      target: { tagName: 'TEXTAREA' },
      preventDefault: vi.fn(),
    });
    expect(controller.isPanning()).toBe(false);

    // Window blur clears spaceHeld.
    host.dispatch('keydown', spaceDown);
    expect(controller.isPanning()).toBe(true);
    win.dispatch('blur');
    expect(controller.isPanning()).toBe(false);

    // detach clears spaceHeld too.
    host.dispatch('keydown', spaceDown);
    expect(controller.isPanning()).toBe(true);
    controller.detach();
    expect(controller.isPanning()).toBe(false);
  });

  it('supports inset-aware PageUp/PageDown, Shift horizontal paging and Ctrl/Cmd Home/End', () => {
    const doc = new TestDocument();
    const win = new TestWindow();
    doc.defaultView = win;
    const host = doc.createElement('DIV');
    host.clientWidth = 400;
    host.clientHeight = 300;
    const { controller } = createClock({
      camera: { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
      size: { width: 1000, height: 1000 },
      stickyInsetsProvider: () => ({ top: 20, bottom: 10, left: 40, right: 20 }),
    });
    controller.attach(asElement(host));

    const keyPageDown = {
      key: 'PageDown',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
    };
    expect(controller.handleKeyDown(keyPageDown as unknown as KeyboardEvent)).toBe(true);
    expect(keyPageDown.preventDefault).toHaveBeenCalledTimes(1);
    expect(controller.getCamera().y).toBeCloseTo((300 - 20 - 10) * 0.85, 10);

    controller.scrollTo(0, 0);
    controller.handleKeyDown({
      key: 'PageDown',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(controller.getCamera().y).toBeCloseTo(229.5, 10);

    controller.scrollTo(0, 0);
    controller.handleKeyDown({
      key: 'PageDown',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(controller.getCamera().x).toBeCloseTo((400 - 40 - 20) * 0.85, 10);
    expect(controller.getCamera().y).toBe(0);

    controller.scrollTo(400, 200);
    controller.handleKeyDown({
      key: 'PageUp',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(controller.getCamera().x).toBeCloseTo(
      400 - (400 - 40 - 20) * 0.85,
      10,
    );
    expect(controller.getCamera().y).toBe(200);

    // Explicit insets override provider for PageDown/PageUp.
    controller.scrollTo(0, 0);
    controller.handleKeyDown(
      {
        key: 'PageDown',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent,
      { top: 100, bottom: 100 },
    );
    expect(controller.getCamera().y).toBeCloseTo(100 * 0.85, 10);

    controller.scrollTo(120, 300);
    controller.handleKeyDown({
      key: 'End',
      shiftKey: false,
      ctrlKey: true,
      metaKey: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(controller.getCamera()).toMatchObject({ x: 0, y: 700 });

    controller.handleKeyDown({
      key: 'Home',
      shiftKey: false,
      ctrlKey: false,
      metaKey: true,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(controller.getCamera()).toMatchObject({ x: 0, y: 0 });

    controller.detach();
  });
});

// ---------------------------------------------------------------------------
// 6. CanvasScrollbarOverlay — live drag, shift click, hold repeat, dirty styles
// ---------------------------------------------------------------------------

function createScrollbarHarness(size: { width: number; height: number }) {
  const doc = new TestDocument();
  const host = doc.createElement('DIV');
  host.rect = { x: 0, y: 0, width: 400, height: 300 };
  host.clientWidth = 400;
  host.clientHeight = 300;
  const { controller } = createClock({
    camera: { x: 0, y: 0, zoom: 1, viewportWidth: 400, viewportHeight: 300 },
    size,
  });
  controller.setContentSize(size);
  const overlay = attachCanvasScrollbars(asElement(host), controller);
  const vTrack = overlay.verticalTrack as unknown as TestElement;
  const vThumb = overlay.verticalThumb as unknown as TestElement;
  const hTrack = overlay.horizontalTrack as unknown as TestElement;
  const hThumb = overlay.horizontalThumb as unknown as TestElement;
  return { doc, host, controller, overlay, vTrack, vThumb, hTrack, hThumb };
}

function makePointer(
  clientX: number,
  clientY: number,
  overrides: Record<string, unknown> = {},
): any {
  return {
    button: 0,
    pointerId: 7,
    clientX,
    clientY,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  };
}

describe('CanvasScrollbarOverlay — Wave 5A upgrades', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('recomputes live drag metrics when content size changes mid-drag', () => {
    const h = createScrollbarHarness({ width: 800, height: 600 });
    h.vTrack.rect = { x: 390, y: 0, width: 10, height: 290 };

    h.vThumb.dispatch('pointerdown', makePointer(0, 50, { pointerId: 7 }));
    h.controller.setContentSize({ width: 1600, height: 1200 });
    h.vThumb.dispatch('pointermove', makePointer(0, 50 + 73, { pointerId: 7 }));

    // viewHeight=300, contentHeight=1200, trackLen=290:
    // thumbLen = round(290 * 0.25) = 73, travel = 217, maxScroll = 900.
    const expected = (73 / 217) * 900;
    expect(h.controller.getCamera().y).toBeCloseTo(expected, 10);
    h.vThumb.dispatch('pointerup', makePointer(0, 123, { pointerId: 7 }));
    h.overlay.dispose();
  });

  it('Shift+Click on track jumps to the ratio centering the thumb on the click point', () => {
    const h = createScrollbarHarness({ width: 800, height: 600 });
    h.vTrack.rect = { x: 390, y: 0, width: 10, height: 290 };

    h.vTrack.dispatch(
      'pointerdown',
      makePointer(0, 200, { target: h.vTrack, shiftKey: true, pointerId: 3 }),
    );
    // thumbLen=145, travel=145, maxScroll=300, desired=200-72.5=127.5.
    expect(h.controller.getCamera().y).toBeCloseTo((127.5 / 145) * 300, 10);
    expect(h.controller.getCamera().x).toBe(0);

    h.controller.scrollTo(0, 0);
    h.vTrack.dispatch(
      'pointerdown',
      makePointer(0, 5, { target: h.vTrack, shiftKey: true, pointerId: 4 }),
    );
    expect(h.controller.getCamera().y).toBe(0);

    h.vTrack.dispatch(
      'pointerdown',
      makePointer(0, 289, { target: h.vTrack, shiftKey: true, pointerId: 5 }),
    );
    expect(h.controller.getCamera().y).toBe(300);
    h.overlay.dispose();
  });

  it('plain track click steps immediately and holds-to-repeat 320ms then 70ms, stopping on pointer events', () => {
    vi.useFakeTimers();
    const h = createScrollbarHarness({ width: 800, height: 3000 });
    h.vTrack.rect = { x: 390, y: 0, width: 10, height: 290 };

    const click = makePointer(0, 285, { target: h.vTrack, pointerId: 9 });
    h.vTrack.dispatch('pointerdown', click);
    expect(click.stopPropagation).toHaveBeenCalled();
    expect(click.preventDefault).toHaveBeenCalled();
    expect(h.controller.getCamera().y).toBe(255);

    vi.advanceTimersByTime(319);
    expect(h.controller.getCamera().y).toBe(255);
    vi.advanceTimersByTime(1);
    expect(h.controller.getCamera().y).toBe(510);
    vi.advanceTimersByTime(69);
    expect(h.controller.getCamera().y).toBe(510);
    vi.advanceTimersByTime(1);
    expect(h.controller.getCamera().y).toBe(765);

    h.vTrack.dispatch('pointerup', { pointerId: 9 });
    vi.advanceTimersByTime(1000);
    expect(h.controller.getCamera().y).toBe(765);

    // lostpointercapture stops repeat too.
    h.vTrack.dispatch(
      'pointerdown',
      makePointer(0, 285, { target: h.vTrack, pointerId: 10 }),
    );
    expect(h.controller.getCamera().y).toBe(1020);
    vi.advanceTimersByTime(320);
    expect(h.controller.getCamera().y).toBe(1275);
    h.vTrack.dispatch('lostpointercapture', { pointerId: 10 });
    vi.advanceTimersByTime(1000);
    expect(h.controller.getCamera().y).toBe(1275);

    // dispose stops repeat too.
    h.vTrack.dispatch(
      'pointerdown',
      makePointer(0, 285, { target: h.vTrack, pointerId: 11 }),
    );
    expect(h.controller.getCamera().y).toBe(1530);
    vi.advanceTimersByTime(320);
    expect(h.controller.getCamera().y).toBe(1785);
    h.overlay.dispose();
    vi.advanceTimersByTime(1000);
    expect(h.controller.getCamera().y).toBe(1785);
  });

  it('hold repeat stops once the thumb reaches the pointer', () => {
    vi.useFakeTimers();
    const h = createScrollbarHarness({ width: 800, height: 600 });
    h.vTrack.rect = { x: 390, y: 0, width: 10, height: 290 };

    h.vTrack.dispatch(
      'pointerdown',
      makePointer(0, 280, { target: h.vTrack, pointerId: 12 }),
    );
    expect(h.controller.getCamera().y).toBe(255);
    vi.advanceTimersByTime(320);
    expect(h.controller.getCamera().y).toBe(300);
    vi.advanceTimersByTime(1000);
    expect(h.controller.getCamera().y).toBe(300);
    h.overlay.dispose();
  });

  it('only writes scrollbar styles when values actually change', () => {
    const h = createScrollbarHarness({ width: 800, height: 600 });
    h.vTrack.styleWriteCount = 0;
    h.hTrack.styleWriteCount = 0;
    h.vThumb.styleWriteCount = 0;
    h.hThumb.styleWriteCount = 0;

    h.overlay.sync(h.controller.getScrollBounds());
    expect(h.vTrack.styleWriteCount).toBe(0);
    expect(h.hTrack.styleWriteCount).toBe(0);
    expect(h.vThumb.styleWriteCount).toBe(0);
    expect(h.hThumb.styleWriteCount).toBe(0);

    h.controller.scrollTo(0, 10);
    expect(h.vThumb.styleWriteCount).toBeGreaterThan(0);
    expect(h.vTrack.styleWriteCount).toBe(0);
    expect(h.hTrack.styleWriteCount).toBe(0);
    expect(h.hThumb.styleWriteCount).toBe(0);

    h.vThumb.styleWriteCount = 0;
    h.overlay.sync(h.controller.getScrollBounds());
    expect(h.vThumb.styleWriteCount).toBe(0);
    h.overlay.dispose();
  });
});
