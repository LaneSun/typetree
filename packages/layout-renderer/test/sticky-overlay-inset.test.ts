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
  DataTableMeta,
  FrameCamera,
  IRenderer,
  NodeDescriber,
  OverlayState,
  PrimitiveDescriptor,
  Rect,
  SceneIRPacket,
  TableColumnDef,
  ThemePaletteSnapshot,
} from '../src/contracts.js';
import { LayoutArena, type LayoutOptions } from '../src/layout/arena.js';
import { solveStickyLayout } from '../src/layout/sticky-solver.js';
import {
  ViewportLayoutController,
  type ComputedFrame,
} from '../src/viewport/clock.js';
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
    ...values.map((id) =>
      leaf(id, 'line1\nline2\nline3\nline4\nline5', { multiline: true }),
    ),
  ];
  const arena = computeArena(reader, descriptors, { padding: 0 });
  return { doc, reader, arena, keys, values };
}

// ---------------------------------------------------------------------------
// 1. Sticky solver topInset
// ---------------------------------------------------------------------------

describe('StickyLayoutSolver — topInset overlay inset', () => {
  it('pins ancestor block headers below viewTop + topInset and reports safe top insets', () => {
    const { arena } = makeNestedDoc();
    const camera = makeCamera({
      x: 0,
      y: 50,
      viewportWidth: 300,
      viewportHeight: 400,
    });
    const state = solveStickyLayout(arena, camera, { topInset: 24 });

    expect(state.blockHeaders.length).toBeGreaterThanOrEqual(1);
    const outer = must(state.blockHeaders[0], 'outer header');
    expect(outer.rect.y).toBe(50 + 24);
    const nested = must(state.blockHeaders[1], 'nested header');
    expect(nested.rect.y).toBe(outer.rect.y + outer.rect.height);
    expect(state.blockTopInset).toBeGreaterThanOrEqual(24);

    const sampleRect: Rect = {
      x: 0,
      y: 50,
      width: 100,
      height: 20,
    };
    expect(state.getSafeInsetsForRect(sampleRect).top).toBeGreaterThanOrEqual(
      24,
    );

    // At scrollTop === 0, topInset must NOT trigger spurious root ancestor
    // sticky headers, while still preserving safe top inset >= 24.
    const unscrolled = solveStickyLayout(
      arena,
      makeCamera({ x: 0, y: 0, viewportWidth: 300, viewportHeight: 400 }),
      { topInset: 24 },
    );
    expect(unscrolled.blockHeaders).toHaveLength(0);
    expect(unscrolled.getSafeInsetsForRect(sampleRect).top).toBeGreaterThanOrEqual(
      24,
    );
  });

  it('pins DataTable sticky headers below viewTop + topInset and reports header-aware safe insets', () => {
    const doc = new TestDoc();
    const fixture = createTableFixture(doc, 20);
    const reader = doc.build();
    const arena = computeArena(
      reader,
      [tableDescriptor(doc.rootId, fixture.meta)],
      { padding: 0 },
    );
    const tableId = doc.rootId;
    const table = must(arena.getTableRegion(tableId), 'table region');
    const camera = makeCamera({
      x: 50,
      y: 100,
      viewportWidth: 300,
      viewportHeight: 180,
    });
    const state = solveStickyLayout(arena, camera, { topInset: 24 });

    const geom = must(state.tables.get(tableId), 'table geometry');
    expect(geom.isHeaderSticky).toBe(true);
    expect(geom.headerY).toBe(100 + 24);
    expect(geom.headerY).toBeGreaterThanOrEqual(100 + 24);
    expect(geom.headerBandRect?.y).toBe(100 + 24);

    const dataCell: Rect = {
      x: must(table.colX[2], 'colX2'),
      y: must(table.rowsStartY, 'rowsStartY'),
      width: must(table.colWidths[2], 'colW2'),
      height: table.rowHeight,
    };
    const cellInsets = state.getSafeInsetsForRect(dataCell);
    expect(cellInsets.top).toBeGreaterThanOrEqual(24);
    expect(cellInsets.top).toBeGreaterThanOrEqual(24 + table.headerHeight);
    expect(cellInsets.top).toBe(24 + table.headerHeight);

    const headerTarget: Rect = {
      x: 222,
      y: table.rect.y,
      width: 100,
      height: table.headerHeight,
    };
    expect(state.getSafeInsetsForRect(headerTarget).top).toBe(24);
  });

  it('clamps KV-grid sticky keys below viewTop + topInset + kvTopInset', () => {
    const { arena, keys } = makeKvDoc();
    const key0 = must(keys[0], 'key0');
    const camera = makeCamera({
      x: 0,
      y: 30,
      viewportWidth: 200,
      viewportHeight: 120,
    });

    const state = solveStickyLayout(arena, camera, { topInset: 24 });
    const geom = must(state.kvKeys.get(key0), 'key0 geometry');
    expect(geom.stickyY).toBe(30 + 24 + 2);
    expect(geom.stickyY).toBeGreaterThanOrEqual(30 + 24 + 2);
    expect(geom.isSticky).toBe(true);

    const custom = solveStickyLayout(arena, camera, {
      topInset: 24,
      kvTopInset: 10,
    });
    expect(must(custom.kvKeys.get(key0), 'custom key0').stickyY).toBe(
      30 + 24 + 10,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. ViewportLayoutController topInsetPx
// ---------------------------------------------------------------------------

function createPacket(contentSize: {
  width: number;
  height: number;
}): SceneIRPacket {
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

function createClock() {
  const renderer: IRenderer = {
    id: 'test-overlay-inset-renderer',
    attach: () => {},
    resize: () => {},
    commitFrame: () => {},
    detach: () => {},
  };
  const controller = new ViewportLayoutController({
    renderer,
    initialCamera: {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    },
    requestFrame: () => 0,
    cancelFrame: () => {},
    onComputeFrame: (): ComputedFrame => ({
      packet: createPacket({ width: 1000, height: 1000 }),
      overlay: createOverlay(),
      palette: darkPalette,
    }),
  });
  controller.setContentSize({ width: 1000, height: 1000 });
  return controller;
}

describe('ViewportLayoutController — setTopInsetPx non-jumping overscroll', () => {
  it('does not change camera.y when toggling topInsetPx 0 -> 24 -> 0', () => {
    const controller = createClock();
    controller.scrollTo(0, 50);
    expect(controller.getCamera().y).toBe(50);

    controller.setTopInsetPx(24);
    expect(controller.getTopInsetPx()).toBe(24);
    expect(controller.getCamera().y).toBe(50);

    controller.setTopInsetPx(0);
    expect(controller.getTopInsetPx()).toBe(0);
    expect(controller.getCamera().y).toBe(50);
  });

  it('reports minScrollY = -topInsetPx / zoom and topInsetPx in ScrollBounds', () => {
    const controller = createClock();
    controller.setTopInsetPx(24);

    let bounds = controller.getScrollBounds();
    expect(bounds.topInsetPx).toBe(24);
    expect(bounds.minScrollY).toBe(-24);

    controller.setZoom(2, 0, 0);
    bounds = controller.getScrollBounds();
    expect(bounds.topInsetPx).toBe(24);
    expect(bounds.minScrollY).toBe(-24 / 2);
  });

  it('clamps upward scrollBy to minScrollY', () => {
    const controller = createClock();
    controller.setTopInsetPx(24);
    controller.scrollTo(0, 0);
    controller.scrollBy(0, -30);
    expect(controller.getCamera().y).toBe(-24);

    controller.scrollBy(0, 10);
    expect(controller.getCamera().y).toBe(-14);

    controller.scrollBy(0, -100);
    expect(controller.getCamera().y).toBe(-24);
  });

  it('ensureVisible scrolls a top row cleanly up to -topInsetPx', () => {
    const controller = createClock();
    controller.setTopInsetPx(24);
    controller.scrollTo(0, 0);
    controller.ensureVisible(
      { x: 0, y: 10, width: 100, height: 18 },
      { insets: { top: 24 } },
    );
    expect(controller.getCamera().y).toBe(-24);
  });
});
