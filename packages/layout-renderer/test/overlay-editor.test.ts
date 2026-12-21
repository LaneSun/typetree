import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DocReader,
  FLAG_IS_KEY,
  FocusLayer,
  FocusStack,
  KeyInternTable,
  NodeKind,
  NONE_ID,
  ScalarSubKind,
  TapeBuilder,
  type CellSelection,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
} from '@typetree/core';
import type {
  ContainerKind,
  FrameCamera,
  HandleGeometry,
  HandleKind,
  HitTarget,
  InlineEditRequest,
  LayoutNodeBox,
  LayoutReader,
  OverlayRangeVisual,
  PrimitiveDescriptor,
  Rect,
  Size,
  ThemePaletteSnapshot,
} from '../src/contracts.js';
import {
  collectScalableNodeIds,
  computeRangeVisual,
  hitTestHandles,
  isCornerHandle,
  isEdgeHandle,
  paintOverlayRange,
  paintSearchHighlights,
} from '../src/overlay/range-painter.js';
import {
  computeCursorVisual,
  paintOverlayCursor,
} from '../src/overlay/cursor-painter.js';
import {
  PointerController,
  computeCommonAncestorNodeSelection,
  type PointerControllerCallbacks,
  type PointerOverlaySnapshot,
} from '../src/overlay/pointer-controller.js';
import { createThemePalette } from '../src/theme/palette.js';
import { FloatingInlineEditor } from '../src/editor/inline-editor.js';

// ---------------------------------------------------------------------------
// Shared geometry & fixture helpers
// ---------------------------------------------------------------------------

function makeCamera(overrides: Partial<FrameCamera> = {}): FrameCamera {
  return {
    x: 0,
    y: 0,
    zoom: 1,
    viewportWidth: 800,
    viewportHeight: 600,
    ...overrides,
  };
}

function rectContainsPoint(rect: Rect, x: number, y: number): boolean {
  return (
    x >= rect.x &&
    x <= rect.x + rect.width &&
    y >= rect.y &&
    y <= rect.y + rect.height
  );
}

function centerOf(rect: Rect): { readonly x: number; readonly y: number } {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

interface BoxOpts {
  readonly parentId?: NodeId;
  readonly container?: ContainerKind;
  readonly columns?: number;
  readonly scalableRight?: boolean;
  readonly editable?: boolean;
  readonly descriptor?: Partial<PrimitiveDescriptor>;
}

function makeBox(nodeId: NodeId, rect: Rect, opts: BoxOpts = {}): LayoutNodeBox {
  const { container, columns, scalableRight } = opts;
  const descriptor: PrimitiveDescriptor = {
    nodeId,
    surface: 'inline',
    decor: 'none',
    hue: 'neutral',
    ...(container !== undefined ? { container } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(scalableRight !== undefined ? { scalableRight } : {}),
    ...opts.descriptor,
  };
  return {
    nodeId,
    rect,
    parentId: opts.parentId ?? NONE_ID,
    ...(container !== undefined ? { container } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(scalableRight !== undefined ? { scalableRight } : {}),
    ...(opts.editable !== undefined ? { editable: opts.editable } : {}),
    descriptor,
  };
}

function cellKey(tableId: NodeId, rowId: NodeId, colKey: string): string {
  return `${tableId}:${rowId}:${colKey}`;
}

interface HitEntry {
  readonly rect: Rect;
  readonly target: HitTarget;
}

class TestLayout implements LayoutReader {
  readonly contentSize: Size = { width: 4000, height: 4000 };
  private readonly _boxes = new Map<NodeId, LayoutNodeBox>();
  private readonly _cells = new Map<string, Rect>();
  private readonly _hits: HitEntry[] = [];

  addBox(box: LayoutNodeBox): LayoutNodeBox {
    this._boxes.set(box.nodeId, box);
    return box;
  }

  addCellRect(
    tableId: NodeId,
    rowId: NodeId,
    colKey: string,
    rect: Rect,
  ): void {
    this._cells.set(cellKey(tableId, rowId, colKey), rect);
  }

  addHit(rect: Rect, target: HitTarget): void {
    this._hits.push({ rect, target });
  }

  getBox(nodeId: NodeId): LayoutNodeBox | undefined {
    return this._boxes.get(nodeId);
  }

  getCellRect(
    tableId: NodeId,
    rowId: NodeId,
    colKey: string,
  ): Rect | undefined {
    return this._cells.get(cellKey(tableId, rowId, colKey));
  }

  hitTest(worldX: number, worldY: number, _camera: FrameCamera): HitTarget {
    for (let i = this._hits.length - 1; i >= 0; i--) {
      const entry = this._hits[i];
      if (entry === undefined) continue;
      if (rectContainsPoint(entry.rect, worldX, worldY)) {
        return entry.target;
      }
    }
    return { kind: 'none' };
  }
}

interface DocIds {
  readonly root: NodeId;
  readonly arr1: NodeId;
  readonly a0: NodeId;
  readonly a1: NodeId;
  readonly a2: NodeId;
  readonly arr2: NodeId;
  readonly b0: NodeId;
  readonly b1: NodeId;
  readonly b2: NodeId;
  readonly scalar: NodeId;
  readonly kv: NodeId;
  readonly key1: NodeId;
  readonly val1: NodeId;
  readonly key2: NodeId;
  readonly val2: NodeId;
  readonly matrix: NodeId;
  readonly m0: NodeId;
  readonly m1: NodeId;
  readonly m2: NodeId;
  readonly m3: NodeId;
  readonly m4: NodeId;
  readonly m5: NodeId;
  readonly table: NodeId;
  readonly row1: NodeId;
  readonly row2: NodeId;
  readonly row3: NodeId;
  readonly emptyStack: NodeId;
  readonly emptyFlow: NodeId;
  readonly detachedA: NodeId;
  readonly detachedB: NodeId;
}

interface DocFixture {
  readonly reader: DocReader;
  readonly ids: DocIds;
}

function createDocFixture(): DocFixture {
  const builder = new TapeBuilder(64);

  const root = builder.addContainer(NodeKind.Mapping, 0, 0);

  const arr1 = builder.addContainer(NodeKind.Sequence, 0, 0);
  const a0 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const a1 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const a2 = builder.addScalar(ScalarSubKind.Number, 0, 1);

  const arr2 = builder.addContainer(NodeKind.Sequence, 0, 0);
  const b0 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const b1 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const b2 = builder.addScalar(ScalarSubKind.Number, 0, 1);

  const scalar = builder.addScalar(ScalarSubKind.String, 0, 1);

  const kv = builder.addContainer(NodeKind.Mapping, 0, 0);
  const key1 = builder.addKey(0, 0, 1);
  const val1 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const key2 = builder.addKey(1, 0, 1);
  const val2 = builder.addScalar(ScalarSubKind.Number, 0, 1);

  const matrix = builder.addContainer(NodeKind.Sequence, 0, 0);
  const m0 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const m1 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const m2 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const m3 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const m4 = builder.addScalar(ScalarSubKind.Number, 0, 1);
  const m5 = builder.addScalar(ScalarSubKind.Number, 0, 1);

  const table = builder.addContainer(NodeKind.Sequence, 0, 0);
  const row1 = builder.addContainer(NodeKind.Mapping, 0, 0);
  const row2 = builder.addContainer(NodeKind.Mapping, 0, 0);
  const row3 = builder.addContainer(NodeKind.Mapping, 0, 0);

  const emptyStack = builder.addContainer(NodeKind.Sequence, 0, 0);
  const emptyFlow = builder.addContainer(NodeKind.Sequence, 0, 0);

  const detachedA = builder.addScalar(ScalarSubKind.String, 0, 1);
  const detachedB = builder.addScalar(ScalarSubKind.String, 0, 1);

  builder.appendChild(arr1, a0);
  builder.appendChild(arr1, a1);
  builder.appendChild(arr1, a2);

  builder.appendChild(arr2, b0);
  builder.appendChild(arr2, b1);
  builder.appendChild(arr2, b2);

  builder.appendChild(kv, key1);
  builder.appendChild(kv, val1);
  builder.appendChild(kv, key2);
  builder.appendChild(kv, val2);

  builder.appendChild(matrix, m0);
  builder.appendChild(matrix, m1);
  builder.appendChild(matrix, m2);
  builder.appendChild(matrix, m3);
  builder.appendChild(matrix, m4);
  builder.appendChild(matrix, m5);

  builder.appendChild(table, row1);
  builder.appendChild(table, row2);
  builder.appendChild(table, row3);

  builder.appendChild(root, arr1);
  builder.appendChild(root, arr2);
  builder.appendChild(root, scalar);
  builder.appendChild(root, kv);
  builder.appendChild(root, matrix);
  builder.appendChild(root, table);
  builder.appendChild(root, emptyStack);
  builder.appendChild(root, emptyFlow);

  const { tape, rootId } = builder.finish(root);
  const reader = new DocReader({
    tape,
    rootId,
    sourceBytes: new Uint8Array(0),
    keys: new KeyInternTable(),
  });

  return {
    reader,
    ids: {
      root,
      arr1,
      a0,
      a1,
      a2,
      arr2,
      b0,
      b1,
      b2,
      scalar,
      kv,
      key1,
      val1,
      key2,
      val2,
      matrix,
      m0,
      m1,
      m2,
      m3,
      m4,
      m5,
      table,
      row1,
      row2,
      row3,
      emptyStack,
      emptyFlow,
      detachedA,
      detachedB,
    },
  };
}

function handleOf(range: OverlayRangeVisual, kind: HandleKind): HandleGeometry {
  const handle = range.handles.find((entry) => entry.kind === kind);
  if (handle === undefined) {
    throw new Error(`missing handle ${kind}`);
  }
  return handle;
}

function nodeHit(nodeId: NodeId, rect: Rect, editable = true): HitTarget {
  return { kind: 'node', nodeId, rect, editable };
}

function cellHit(
  tableId: NodeId,
  rowId: NodeId,
  colKey: string,
  rect: Rect,
  cellNodeId?: NodeId,
): HitTarget {
  return {
    kind: 'cell',
    tableId,
    rowId,
    colKey,
    ...(cellNodeId !== undefined ? { cellNodeId } : {}),
    isGhost: false,
    rect,
  };
}

// ---------------------------------------------------------------------------
// Canvas 2D mock
// ---------------------------------------------------------------------------

interface RecordedOp {
  readonly op: string;
  readonly args: readonly number[];
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly shadowBlur: number;
  readonly text?: string;
  readonly font: string;
  readonly textAlign: string;
  readonly textBaseline: string;
}

class MockCanvasContext {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  globalAlpha = 1;
  shadowBlur = 0;
  shadowColor = 'transparent';
  font = '';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  readonly ops: RecordedOp[] = [];

  private record(op: string, args: readonly number[] = [], text?: string): void {
    this.ops.push({
      op,
      args,
      fillStyle: String(this.fillStyle),
      strokeStyle: String(this.strokeStyle),
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      shadowBlur: this.shadowBlur,
      ...(text !== undefined ? { text } : {}),
      font: this.font,
      textAlign: this.textAlign,
      textBaseline: this.textBaseline,
    });
  }

  save(): void {
    this.record('save');
  }

  restore(): void {
    this.record('restore');
  }

  beginPath(): void {
    this.record('beginPath');
  }

  moveTo(x: number, y: number): void {
    this.record('moveTo', [x, y]);
  }

  lineTo(x: number, y: number): void {
    this.record('lineTo', [x, y]);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.record('quadraticCurveTo', [cpx, cpy, x, y]);
  }

  closePath(): void {
    this.record('closePath');
  }

  fill(): void {
    this.record('fill');
  }

  stroke(): void {
    this.record('stroke');
  }

  fillRect(x: number, y: number, width: number, height: number): void {
    this.record('fillRect', [x, y, width, height]);
  }

  strokeRect(x: number, y: number, width: number, height: number): void {
    this.record('strokeRect', [x, y, width, height]);
  }

  rect(x: number, y: number, width: number, height: number): void {
    this.record('rect', [x, y, width, height]);
  }

  fillText(text: string, x: number, y: number): void {
    this.record('fillText', [x, y], text);
  }

  measureText(text: string): TextMetrics {
    return { width: text.length * 7 } as unknown as TextMetrics;
  }

  asContext(): CanvasRenderingContext2D {
    return this as unknown as CanvasRenderingContext2D;
  }
}

function hasFillRectOp(
  ctx: MockCanvasContext,
  args: readonly number[],
  style: { readonly fillStyle?: string } = {},
): boolean {
  return ctx.ops.some(
    (op) =>
      op.op === 'fillRect' &&
      op.args.length === args.length &&
      op.args.every((value, index) => value === args[index]) &&
      (style.fillStyle === undefined || op.fillStyle === style.fillStyle),
  );
}

// ---------------------------------------------------------------------------
// Fake DOM & events for PointerController / FloatingInlineEditor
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
  throwOnPointerCapture = false;
  rect: Rect = { x: 0, y: 0, width: 800, height: 600 };

  private readonly _listeners = new Map<string, Set<FakeListener>>();
  private readonly _capturedPointers = new Set<number>();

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
      toJSON: () => ({
        x,
        y,
        left: x,
        top: y,
        width,
        height,
        right: x + width,
        bottom: y + height,
      }),
    } as unknown as DOMRect;
  }

  addEventListener(type: string, listener: FakeListener): void {
    let set = this._listeners.get(type);
    if (set === undefined) {
      set = new Set<FakeListener>();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: FakeListener): void {
    this._listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown): void {
    const set = this._listeners.get(type);
    if (set === undefined) return;
    for (const listener of [...set]) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this._listeners.get(type)?.size ?? 0;
  }

  setPointerCapture(pointerId: number): void {
    if (this.throwOnPointerCapture) {
      throw new Error('capture failed');
    }
    this._capturedPointers.add(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this._capturedPointers.has(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    if (this.throwOnPointerCapture) {
      throw new Error('release failed');
    }
    this._capturedPointers.delete(pointerId);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const index = this.children.indexOf(child);
    if (index >= 0) {
      this.children.splice(index, 1);
    }
    if (child.parentNode === this) {
      child.parentNode = null;
    }
    return child;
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
}

interface PointerEventOptions {
  readonly button?: number;
  readonly pointerId?: number;
  readonly shiftKey?: boolean;
  readonly target?: unknown;
}

interface TestPointerEvent {
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly shiftKey: boolean;
  readonly target?: unknown;
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
}

function makePointerEvent(
  clientX: number,
  clientY: number,
  options: PointerEventOptions = {},
): TestPointerEvent {
  return {
    button: options.button ?? 0,
    clientX,
    clientY,
    pointerId: options.pointerId ?? 1,
    shiftKey: options.shiftKey ?? false,
    ...(options.target !== undefined ? { target: options.target } : {}),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

interface KeyEventOptions {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
}

interface TestKeyEvent {
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
}

function makeKeyEvent(key: string, options: KeyEventOptions = {}): TestKeyEvent {
  return {
    key,
    isComposing: options.isComposing ?? false,
    keyCode: options.keyCode ?? 0,
    shiftKey: options.shiftKey ?? false,
    ctrlKey: options.ctrlKey ?? false,
    metaKey: options.metaKey ?? false,
    altKey: options.altKey ?? false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

interface ControllerHarnessOptions {
  readonly reader: DocReader;
  readonly layout: TestLayout;
  readonly camera?: FrameCamera;
  readonly hostRect?: Rect;
  readonly initialSelection?: SemanticSelection | null;
  readonly getRange?: () => OverlayRangeVisual | null;
  readonly dragThresholdPx?: number;
  readonly defaultColumnStepPx?: number;
  readonly doubleClickMs?: number;
  readonly isEditing?: () => boolean;
  readonly isPanning?: () => boolean;
  readonly scrollBy?: (dxWorld: number, dyWorld: number) => void;
  readonly getSafeInsets?: () => import('../src/contracts.js').ViewportSafeInsets;
}

function createControllerHarness(options: ControllerHarnessOptions) {
  const host = new FakeElement(new FakeDocument());
  host.rect = options.hostRect ?? { x: 0, y: 0, width: 800, height: 600 };
  const camera = options.camera ?? makeCamera();
  let selection: SemanticSelection | null = options.initialSelection ?? null;

  const spies = {
    onSelectionChange: vi.fn((sel: SemanticSelection | null) => {
      selection = sel;
    }),
    onContextMenu: vi.fn(),
    onDoubleClick: vi.fn(),
    onEdgeCollapse: vi.fn(),
    onColumnScale: vi.fn(),
    onColumnScaleCommit: vi.fn(),
    onDrillDown: vi.fn(),
    onExtraBadgeClick: vi.fn(),
    onTableHeaderClick: vi.fn(),
    onHoverHandleChange: vi.fn(),
    onActiveHandleChange: vi.fn(),
    onScalerBadgeChange: vi.fn(),
    onOverlayChange: vi.fn(),
    onArmedClick: vi.fn(),
  };

  const callbacks: PointerControllerCallbacks = {
    onSelectionChange: (sel) => spies.onSelectionChange(sel),
    onContextMenu: (clientX, clientY, target) =>
      spies.onContextMenu(clientX, clientY, target),
    onDoubleClick: (target) => spies.onDoubleClick(target),
    onEdgeCollapse: (handle, nodeIds) =>
      spies.onEdgeCollapse(handle, nodeIds),
    onColumnScale: (nodeIds, deltaCols, previewCols) =>
      spies.onColumnScale(nodeIds, deltaCols, previewCols),
    onColumnScaleCommit: (nodeIds, targetCols) =>
      spies.onColumnScaleCommit(nodeIds, targetCols),
    onDrillDown: (nodeId) => spies.onDrillDown(nodeId),
    onExtraBadgeClick: (tableId, rowId, rect) =>
      spies.onExtraBadgeClick(tableId, rowId, rect),
    onTableHeaderClick: (tableId, colKey, rect) =>
      spies.onTableHeaderClick(tableId, colKey, rect),
    onHoverHandleChange: (handle) => spies.onHoverHandleChange(handle),
    onActiveHandleChange: (handle) => spies.onActiveHandleChange(handle),
    onScalerBadgeChange: (badge) => spies.onScalerBadgeChange(badge),
    onOverlayChange: (snapshot: PointerOverlaySnapshot) =>
      spies.onOverlayChange(snapshot),
    onArmedClick: (target) => spies.onArmedClick(target),
  };

  const controller = new PointerController({
    host: host as unknown as HTMLElement,
    getCamera: () => camera,
    getLayout: () => options.layout,
    getReader: () => options.reader,
    getSelection: () => selection,
    getRangeVisual:
      options.getRange ??
      (() => computeRangeVisual(selection, options.layout, options.reader, true)),
    callbacks,
    ...(options.dragThresholdPx !== undefined
      ? { dragThresholdPx: options.dragThresholdPx }
      : {}),
    ...(options.defaultColumnStepPx !== undefined
      ? { defaultColumnStepPx: options.defaultColumnStepPx }
      : {}),
    ...(options.doubleClickMs !== undefined
      ? { doubleClickMs: options.doubleClickMs }
      : {}),
    ...(options.isEditing !== undefined
      ? { isEditing: options.isEditing }
      : {}),
    ...(options.isPanning !== undefined
      ? { isPanning: options.isPanning }
      : {}),
    ...(options.scrollBy !== undefined ? { scrollBy: options.scrollBy } : {}),
    ...(options.getSafeInsets !== undefined
      ? { getSafeInsets: options.getSafeInsets }
      : {}),
  });

  return {
    host,
    controller,
    spies,
    camera,
    getSelection: () => selection,
    setSelection: (next: SemanticSelection | null) => {
      selection = next;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Handle geometry, hit-testing & painters
// ---------------------------------------------------------------------------

describe('overlay range handles & painting', () => {
  const fixture = createDocFixture();
  const { reader, ids } = fixture;

  function singleScalableRange(
    rect: Rect = { x: 100, y: 50, width: 200, height: 100 },
  ): { layout: TestLayout; range: OverlayRangeVisual } {
    const layout = new TestLayout();
    layout.addBox(makeBox(ids.arr1, rect, { scalableRight: true }));
    const range = computeRangeVisual(
      {
        type: 'nodes',
        anchorId: ids.arr1,
        focusId: ids.arr1,
        nodeIds: [ids.arr1],
      },
      layout,
      reader,
      true,
    );
    if (range === null) throw new Error('expected range');
    return { layout, range };
  }

  it('builds exact geometry for all 9 handles with separated hit rects', () => {
    const { range } = singleScalableRange();

    expect(range.handles).toHaveLength(9);
    expect(range.handles.map((handle) => handle.kind)).toEqual([
      'edge-top',
      'edge-bottom',
      'edge-left',
      'edge-right',
      'scaler-right',
      'corner-tl',
      'corner-tr',
      'corner-bl',
      'corner-br',
    ]);

    expect(handleOf(range, 'edge-top')).toEqual({
      kind: 'edge-top',
      rect: { x: 197, y: 49, width: 6, height: 2 },
      hitRect: { x: 193, y: 43, width: 14, height: 8 },
      cursor: 'pointer',
    });
    expect(handleOf(range, 'edge-bottom')).toEqual({
      kind: 'edge-bottom',
      rect: { x: 197, y: 149, width: 6, height: 2 },
      hitRect: { x: 193, y: 149, width: 14, height: 8 },
      cursor: 'pointer',
    });
    expect(handleOf(range, 'edge-left')).toEqual({
      kind: 'edge-left',
      rect: { x: 99, y: 97, width: 2, height: 6 },
      hitRect: { x: 93, y: 93, width: 8, height: 14 },
      cursor: 'pointer',
    });
    expect(handleOf(range, 'edge-right')).toEqual({
      kind: 'edge-right',
      rect: { x: 299, y: 97, width: 2, height: 6 },
      hitRect: { x: 298, y: 93, width: 5, height: 14 },
      cursor: 'pointer',
    });

    const scaler = handleOf(range, 'scaler-right');
    expect(scaler).toEqual({
      kind: 'scaler-right',
      rect: { x: 310, y: 88, width: 6, height: 24 },
      hitRect: { x: 308, y: 84, width: 14, height: 32 },
      cursor: 'ew-resize',
    });
    // Protrudes 10px to the right of bounds right edge (300).
    expect(scaler.rect.x - 300).toBe(10);
    // Exact 5px dead-zone [303, 308] between edge-right and scaler-right.
    const edgeRightHandle = handleOf(range, 'edge-right');
    expect(edgeRightHandle.hitRect.x + edgeRightHandle.hitRect.width).toBe(303);
    expect(scaler.hitRect.x).toBe(308);
    expect(scaler.hitRect.x - (edgeRightHandle.hitRect.x + edgeRightHandle.hitRect.width)).toBe(5);

    for (const kind of [
      'corner-tl',
      'corner-tr',
      'corner-bl',
      'corner-br',
    ] as const) {
      expect(handleOf(range, kind).hitRect).toEqual({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      });
      expect(handleOf(range, kind).cursor).toBe('default');
    }

    expect(handleOf(range, 'corner-tl').rect).toEqual({ x: 99, y: 49, width: 5, height: 5 });
    expect(handleOf(range, 'corner-tr').rect).toEqual({ x: 296, y: 49, width: 5, height: 5 });
    expect(handleOf(range, 'corner-bl').rect).toEqual({ x: 99, y: 146, width: 5, height: 5 });
    expect(handleOf(range, 'corner-br').rect).toEqual({ x: 296, y: 146, width: 5, height: 5 });

    for (const kind of [
      'edge-top',
      'edge-bottom',
      'edge-left',
      'edge-right',
    ] as const) {
      expect(isEdgeHandle(kind)).toBe(true);
      expect(isCornerHandle(kind)).toBe(false);
    }
    for (const kind of [
      'corner-tl',
      'corner-tr',
      'corner-bl',
      'corner-br',
    ] as const) {
      expect(isCornerHandle(kind)).toBe(true);
      expect(isEdgeHandle(kind)).toBe(false);
    }
    expect(isEdgeHandle('scaler-right')).toBe(false);
    expect(isCornerHandle('scaler-right')).toBe(false);

    const edgeRight = handleOf(range, 'edge-right');
    const overlapLeft = Math.max(edgeRight.hitRect.x, scaler.hitRect.x);
    const overlapRight = Math.min(
      edgeRight.hitRect.x + edgeRight.hitRect.width,
      scaler.hitRect.x + scaler.hitRect.width,
    );
    expect(overlapRight - overlapLeft).toBeLessThanOrEqual(0);
  });

  it('hit-tests scalable edge handles & scaler cleanly, corners are visual-only and dead-zone returns null', () => {
    const { range } = singleScalableRange();

    for (const kind of [
      'edge-top',
      'edge-bottom',
      'edge-left',
      'edge-right',
      'scaler-right',
    ] as const) {
      const handle = handleOf(range, kind);
      const point = centerOf(handle.rect);
      expect(hitTestHandles(point.x, point.y, range)?.kind).toBe(kind);
    }

    // Corners are purely visual decoration; their hit rects are empty.
    for (const kind of [
      'corner-tl',
      'corner-tr',
      'corner-bl',
      'corner-br',
    ] as const) {
      const point = centerOf(handleOf(range, kind).rect);
      expect(hitTestHandles(point.x, point.y, range)).toBeNull();
    }

    // Center and exterior are empty.
    expect(hitTestHandles(200, 100, range)).toBeNull();
    expect(hitTestHandles(400, 300, range)).toBeNull();
    expect(hitTestHandles(200, 100, null)).toBeNull();

    // Exact dead-zone [303, 308] between edge-right and scaler-right.
    expect(hitTestHandles(305, 100, range)).toBeNull();
    expect(hitTestHandles(308, 100, range)?.kind).toBe('scaler-right');
    expect(hitTestHandles(302, 100, range)?.kind).toBe('edge-right');
    // Shared boundary x=303 resolves to edge-right (scaler hit starts at 308).
    expect(hitTestHandles(303, 100, range)?.kind).toBe('edge-right');

    // Short nodes still have no corner hit interference.
    const { range: shortRange } = singleScalableRange({
      x: 100,
      y: 50,
      width: 200,
      height: 10,
    });
    const edgeLeft = handleOf(shortRange, 'edge-left');
    const edgeLeftPoint = centerOf(edgeLeft.rect);
    expect(hitTestHandles(edgeLeftPoint.x, edgeLeftPoint.y, shortRange)?.kind).toBe(
      'edge-left',
    );
    const cornerTlPoint = centerOf(handleOf(shortRange, 'corner-tl').rect);
    expect(hitTestHandles(cornerTlPoint.x, cornerTlPoint.y, shortRange)).toBeNull();
  });

  it('paints multi-node fill, sharp 2px border, hover edge expansion, scaler bars & badge', () => {
    const layout = new TestLayout();
    const arr1Rect: Rect = { x: 10, y: 20, width: 100, height: 30 };
    const arr2Rect: Rect = { x: 10, y: 60, width: 100, height: 30 };
    layout.addBox(makeBox(ids.arr1, arr1Rect, { scalableRight: true }));
    layout.addBox(makeBox(ids.arr2, arr2Rect, { scalableRight: true }));

    const selection: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr2,
      nodeIds: [ids.arr1, ids.arr2],
    };
    const range = computeRangeVisual(selection, layout, reader, true);
    if (range === null) throw new Error('expected range');
    const withBadge: OverlayRangeVisual = { ...range, scalerBadge: '×4' };
    const palette = createThemePalette('dark');
    const camera = makeCamera();

    const ctx = new MockCanvasContext();
    paintOverlayRange(
      ctx.asContext(),
      camera,
      withBadge,
      palette,
      null,
      null,
    );

    expect(ctx.ops.every((op) => op.shadowBlur === 0)).toBe(true);

    // Multi-node 32% translucent sharp fills for each selected rect.
    const nodeFills = ctx.ops.filter(
      (op) =>
        op.op === 'fillRect' &&
        Math.abs(op.globalAlpha - 0.32) < 1e-9 &&
        op.fillStyle === palette.selection,
    );
    expect(nodeFills).toHaveLength(2);
    expect(hasFillRectOp(ctx, [10, 20, 100, 30], { fillStyle: palette.selection })).toBe(true);
    expect(hasFillRectOp(ctx, [10, 60, 100, 30], { fillStyle: palette.selection })).toBe(true);

    // Outer 2px sharp border uses strokeRect (zero curves).
    const borderStrokes = ctx.ops.filter(
      (op) =>
        op.op === 'strokeRect' &&
        op.lineWidth === 2 &&
        op.strokeStyle === palette.selection,
    );
    expect(borderStrokes).toHaveLength(1);
    expect(borderStrokes[0]?.args).toEqual([10, 20, 100, 70]);
    expect(ctx.ops.some((op) => op.op === 'quadraticCurveTo')).toBe(false);
    expect(hasFillRectOp(ctx, [12, 20, 2, 10])).toBe(false);

    // Non-hovered edge-top bar is 6x2 at screen (57,19).
    expect(
      hasFillRectOp(ctx, [57, 19, 6, 2], { fillStyle: palette.selection }),
    ).toBe(true);

    // Scaler-right pill at sx = right + 10 = 120 with sharp fillRect + strokeRect.
    const scalerFill = ctx.ops.find(
      (op) =>
        op.op === 'fillRect' &&
        op.fillStyle === palette.bgElevated &&
        op.args[0] === 120 &&
        op.args[1] === 43,
    );
    expect(scalerFill?.args).toEqual([120, 43, 6, 24]);
    const scalerStroke = ctx.ops.find(
      (op) =>
        op.op === 'strokeRect' &&
        op.lineWidth === 1 &&
        op.strokeStyle === palette.selection,
    );
    expect(scalerStroke?.args).toEqual([120.5, 43.5, 5, 23]);
    // Grip bars at sx + 1 = 121 and sx + 4 = 124.
    expect(
      hasFillRectOp(ctx, [121, 45, 1, 20], { fillStyle: palette.selection }),
    ).toBe(true);
    expect(
      hasFillRectOp(ctx, [124, 45, 1, 20], { fillStyle: palette.selection }),
    ).toBe(true);
    for (const op of ctx.ops.filter((entry) => entry.op === 'fillRect')) {
      for (const value of op.args) {
        expect(Number.isInteger(value * 2)).toBe(true);
        expect(Math.abs(value - Math.floor(value) - 0.5)).toBeGreaterThan(1e-9);
      }
    }

    // ×4 badge at bx = right + 20 = 130 with sharp badge background.
    const badgeFill = ctx.ops.find(
      (op) =>
        op.op === 'fillRect' &&
        op.fillStyle === palette.selection &&
        op.args[0] === 130 &&
        op.args[1] === 46,
    );
    expect(badgeFill?.args).toEqual([130, 46, 24, 18]);
    const badgeStroke = ctx.ops.find(
      (op) =>
        op.op === 'strokeRect' &&
        op.strokeStyle === palette.bg &&
        op.lineWidth === 1,
    );
    expect(badgeStroke?.args).toEqual([130.5, 46.5, 23, 17]);
    const badgeText = ctx.ops.find(
      (op) => op.op === 'fillText' && op.text === '×4',
    );
    expect(badgeText).toBeDefined();
    expect(badgeText?.textAlign).toBe('center');
    expect(badgeText?.textBaseline).toBe('middle');
    expect(badgeText?.font).toBe(`600 11px ${palette.fontMono}`);
    expect(badgeText?.args).toEqual([142, 55]);

    // Hovered edge-top expands 6x2 -> 8x4 with cursorAccent.
    const hoverCtx = new MockCanvasContext();
    paintOverlayRange(
      hoverCtx.asContext(),
      camera,
      range,
      palette,
      'edge-top',
      null,
    );
    expect(
      hasFillRectOp(hoverCtx, [56, 18, 8, 4], {
        fillStyle: palette.cursorAccent,
      }),
    ).toBe(true);
    expect(
      hasFillRectOp(hoverCtx, [55, 17, 10, 6], { fillStyle: palette.bg }),
    ).toBe(true);
    expect(hoverCtx.ops.every((op) => op.shadowBlur === 0)).toBe(true);

    // Active scaler body/grip uses active accents and connector.
    const activeCtx = new MockCanvasContext();
    paintOverlayRange(
      activeCtx.asContext(),
      camera,
      range,
      palette,
      null,
      'scaler-right',
    );
    expect(
      activeCtx.ops.some(
        (op) => op.op === 'fillRect' && op.fillStyle === palette.cursorAccent,
      ),
    ).toBe(true);
    expect(
      hasFillRectOp(activeCtx, [121, 45, 1, 20], {
        fillStyle: palette.bg,
      }),
    ).toBe(true);
    expect(
      hasFillRectOp(activeCtx, [111, 55, 9, 1], {
        fillStyle: palette.cursorAccent,
      }),
    ).toBe(true);
  });

  it('paints normal + active search highlights with viewport culling', () => {
    const palette = createThemePalette('light');
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 200,
      viewportHeight: 100,
    });
    const ctx = new MockCanvasContext();
    const highlights: Rect[] = [
      { x: 10, y: 10, width: 40, height: 20 },
      { x: 250, y: 10, width: 40, height: 20 },
      { x: -100, y: 10, width: 40, height: 20 },
      { x: 10, y: 150, width: 20, height: 20 },
    ];
    const active: Rect = { x: 60, y: 30, width: 50, height: 20 };
    paintSearchHighlights(
      ctx.asContext(),
      camera,
      highlights,
      active,
      palette,
    );

    expect(ctx.ops.every((op) => op.shadowBlur === 0)).toBe(true);

    const normalFills = ctx.ops.filter(
      (op) =>
        op.op === 'fillRect' &&
        op.fillStyle === palette.searchHighlight &&
        op.globalAlpha === 1,
    );
    expect(normalFills).toHaveLength(1);
    expect(normalFills[0]?.args).toEqual([10, 10, 40, 20]);
    expect(ctx.ops.some((op) => op.op === 'quadraticCurveTo')).toBe(false);
    // Culled rects are never painted.
    expect(
      ctx.ops.some(
        (op) =>
          op.op === 'fillRect' &&
          (op.args[0] === 250 || op.args[0] === -100 || op.args[1] === 150),
      ),
    ).toBe(false);

    const activeFills = ctx.ops.filter(
      (op) =>
        op.op === 'fillRect' &&
        op.fillStyle === palette.searchActive &&
        Math.abs(op.globalAlpha - 0.28) < 1e-9,
    );
    expect(activeFills).toHaveLength(1);
    // Inset by stroke2W (2px) on all sides: [60+2, 30+2, 50-4, 20-4].
    expect(activeFills[0]?.args).toEqual([62, 32, 46, 16]);
    const activeStrokes = ctx.ops.filter(
      (op) =>
        op.op === 'strokeRect' &&
        op.strokeStyle === palette.searchActive &&
        op.lineWidth === 2,
    );
    expect(activeStrokes).toHaveLength(1);
    // Sharp outline offset by half stroke width (1px).
    expect(activeStrokes[0]?.args).toEqual([61, 31, 48, 18]);

    // Active highlight fully outside viewport is culled too.
    const cullCtx = new MockCanvasContext();
    paintSearchHighlights(
      cullCtx.asContext(),
      camera,
      [],
      { x: 300, y: 10, width: 20, height: 20 },
      palette,
    );
    expect(
      cullCtx.ops.some(
        (op) =>
          op.op === 'fillRect' ||
          op.op === 'strokeRect' ||
          op.op === 'fill' ||
          op.op === 'stroke',
      ),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. computeRangeVisual
// ---------------------------------------------------------------------------

describe('computeRangeVisual', () => {
  const { reader, ids } = createDocFixture();

  it('returns null when no selection or unsupported selection types', () => {
    const layout = new TestLayout();
    expect(computeRangeVisual(null, layout, reader, true)).toBeNull();
    expect(
      computeRangeVisual(
        { type: 'slot', parentId: ids.arr1, index: 0 },
        layout,
        reader,
        true,
      ),
    ).toBeNull();
    expect(
      computeRangeVisual(
        { type: 'text', nodeId: ids.a0, anchorOffset: 0, focusOffset: 1 },
        layout,
        reader,
        true,
      ),
    ).toBeNull();
  });

  it('single non-scalable node has 8 handles, no scaler and showBoxes false', () => {
    const layout = new TestLayout();
    const rect: Rect = { x: 10, y: 10, width: 80, height: 20 };
    layout.addBox(makeBox(ids.scalar, rect));
    const range = computeRangeVisual(
      {
        type: 'nodes',
        anchorId: ids.scalar,
        focusId: ids.scalar,
        nodeIds: [ids.scalar],
      },
      layout,
      reader,
      false,
    );
    if (range === null) throw new Error('expected range');
    expect(range.handles).toHaveLength(8);
    expect(range.handles.some((handle) => handle.kind === 'scaler-right')).toBe(
      false,
    );
    expect(range.showBoxes).toBe(false);
    expect(range.focused).toBe(false);
    expect(range.nodeRects).toEqual([rect]);
    expect(range.bounds).toEqual(rect);
    expect(range.nodeIds).toEqual([ids.scalar]);
    expect(range.scalerBadge).toBeUndefined();
  });

  it('single scalable array includes scaler-right (9 handles)', () => {
    const layout = new TestLayout();
    const rect: Rect = { x: 10, y: 10, width: 120, height: 40 };
    layout.addBox(makeBox(ids.arr1, rect, { scalableRight: true }));
    const range = computeRangeVisual(
      {
        type: 'nodes',
        anchorId: ids.arr1,
        focusId: ids.arr1,
        nodeIds: [ids.arr1],
      },
      layout,
      reader,
      true,
    );
    if (range === null) throw new Error('expected range');
    expect(range.handles).toHaveLength(9);
    expect(range.handles.some((handle) => handle.kind === 'scaler-right')).toBe(
      true,
    );
    expect(range.showBoxes).toBe(false);
    expect(collectScalableNodeIds(range, layout)).toEqual([ids.arr1]);
  });

  it('multi-selected arrays compute union bounds and scalable ids', () => {
    const layout = new TestLayout();
    const rect1: Rect = { x: 10, y: 20, width: 120, height: 40 };
    const rect2: Rect = { x: 10, y: 70, width: 120, height: 40 };
    layout.addBox(makeBox(ids.arr1, rect1, { scalableRight: true }));
    layout.addBox(makeBox(ids.arr2, rect2, { scalableRight: true }));
    const range = computeRangeVisual(
      {
        type: 'nodes',
        anchorId: ids.arr1,
        focusId: ids.arr2,
        nodeIds: [ids.arr1, ids.arr2],
      },
      layout,
      reader,
      true,
    );
    if (range === null) throw new Error('expected range');
    expect(range.bounds).toEqual({ x: 10, y: 20, width: 120, height: 90 });
    expect(range.showBoxes).toBe(true);
    expect(range.nodeRects).toHaveLength(2);
    expect(range.nodeIds).toEqual([ids.arr1, ids.arr2]);
    expect(range.handles).toHaveLength(9);
    expect(range.handles.some((handle) => handle.kind === 'scaler-right')).toBe(
      true,
    );
    expect(collectScalableNodeIds(range, layout)).toEqual([ids.arr1, ids.arr2]);
  });

  it('mixed scalar + arrays keeps scaler for arrays only', () => {
    const layout = new TestLayout();
    layout.addBox(makeBox(ids.scalar, { x: 10, y: 10, width: 50, height: 18 }));
    layout.addBox(
      makeBox(ids.arr1, { x: 10, y: 20, width: 120, height: 40 }, {
        scalableRight: true,
      }),
    );
    layout.addBox(
      makeBox(ids.arr2, { x: 10, y: 70, width: 120, height: 40 }, {
        scalableRight: true,
      }),
    );
    const range = computeRangeVisual(
      {
        type: 'nodes',
        anchorId: ids.scalar,
        focusId: ids.arr2,
        nodeIds: [ids.scalar, ids.arr1, ids.arr2],
      },
      layout,
      reader,
      true,
    );
    if (range === null) throw new Error('expected range');
    expect(range.nodeRects).toHaveLength(3);
    expect(range.showBoxes).toBe(true);
    expect(range.bounds).toEqual({ x: 10, y: 10, width: 120, height: 100 });
    expect(range.handles.some((handle) => handle.kind === 'scaler-right')).toBe(
      true,
    );
    expect(collectScalableNodeIds(range, layout)).toEqual([ids.arr1, ids.arr2]);
  });

  it('rectangular 2x2 CellSelection creates 4 nodeRects and union bounds without scaler', () => {
    const layout = new TestLayout();
    const tableMeta = {
      columns: [
        { key: 'colA', title: 'A' },
        { key: 'colB', title: 'B' },
        { key: 'colC', title: 'C' },
      ],
      rowIds: [ids.row1, ids.row2, ids.row3],
      totalRows: 3,
    };
    layout.addBox(
      makeBox(
        ids.table,
        { x: 100, y: 100, width: 243, height: 95 },
        { container: 'data-table', descriptor: { tableMeta } },
      ),
    );
    const rects = {
      r1a: { x: 100, y: 120, width: 80, height: 18 },
      r1b: { x: 181, y: 120, width: 80, height: 18 },
      r1c: { x: 262, y: 120, width: 80, height: 18 },
      r2a: { x: 100, y: 139, width: 80, height: 18 },
      r2b: { x: 181, y: 139, width: 80, height: 18 },
      r2c: { x: 262, y: 139, width: 80, height: 18 },
      r3a: { x: 100, y: 158, width: 80, height: 18 },
      r3b: { x: 181, y: 158, width: 80, height: 18 },
      r3c: { x: 262, y: 158, width: 80, height: 18 },
    };
    const cols = ['colA', 'colB', 'colC'];
    const rows = [ids.row1, ids.row2, ids.row3];
    const tableRows = [rects.r1a, rects.r1b, rects.r1c, rects.r2a, rects.r2b, rects.r2c, rects.r3a, rects.r3b, rects.r3c];
    let index = 0;
    for (const rowId of rows) {
      for (const colKey of cols) {
        const rect = tableRows[index];
        index++;
        if (rect !== undefined) {
          layout.addCellRect(ids.table, rowId, colKey, rect);
        }
      }
    }

    const selection: CellSelection = {
      type: 'cells',
      containerId: ids.table,
      anchor: { rowId: ids.row1, colKey: 'colA' },
      focus: { rowId: ids.row2, colKey: 'colB' },
    };
    const range = computeRangeVisual(selection, layout, reader, true);
    if (range === null) throw new Error('expected range');
    expect(range.nodeRects).toEqual([rects.r1a, rects.r1b, rects.r2a, rects.r2b]);
    expect(range.bounds).toEqual({ x: 100, y: 120, width: 161, height: 37 });
    expect(range.showBoxes).toBe(true);
    expect(range.handles).toHaveLength(6);
    expect(range.handles.map((handle) => handle.kind)).toEqual([
      'edge-top',
      'edge-bottom',
      'corner-tl',
      'corner-tr',
      'corner-bl',
      'corner-br',
    ]);
    expect(range.handles.some((handle) => handle.kind === 'edge-left')).toBe(
      false,
    );
    expect(range.handles.some((handle) => handle.kind === 'edge-right')).toBe(
      false,
    );
    expect(range.handles.some((handle) => handle.kind === 'scaler-right')).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// 3. computeCursorVisual & paintOverlayCursor
// ---------------------------------------------------------------------------

describe('computeCursorVisual and cursor painting', () => {
  const { reader, ids } = createDocFixture();

  function slot(parentId: NodeId, index: number): SemanticSelection {
    return { type: 'slot', parentId, index };
  }

  it('positions kv-grid row-between cursors and key/value vertical divider', () => {
    const layout = new TestLayout();
    layout.addBox(
      makeBox(ids.kv, { x: 0, y: 0, width: 161, height: 37 }, {
        container: 'kv-grid',
      }),
    );
    layout.addBox(makeBox(ids.key1, { x: 0, y: 0, width: 60, height: 18 }, { parentId: ids.kv }));
    layout.addBox(makeBox(ids.val1, { x: 61, y: 0, width: 100, height: 18 }, { parentId: ids.kv }));
    layout.addBox(makeBox(ids.key2, { x: 0, y: 19, width: 60, height: 18 }, { parentId: ids.kv }));
    layout.addBox(makeBox(ids.val2, { x: 61, y: 19, width: 100, height: 18 }, { parentId: ids.kv }));

    expect((reader.flags(ids.key1) & FLAG_IS_KEY) !== 0).toBe(true);

    expect(computeCursorVisual(slot(ids.kv, 0), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 0,
      length: 161,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.kv, 2), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 18.5,
      length: 161,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.kv, 4), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 37,
      length: 161,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.kv, 1), layout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 60.5,
      y: 0,
      length: 18,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.kv, 3), layout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 60.5,
      y: 19,
      length: 18,
      focused: true,
    });
  });

  it('positions matrix-grid multi-column vertical cursors and row-wrap', () => {
    const layout = new TestLayout();
    layout.addBox(
      makeBox(ids.matrix, { x: 0, y: 0, width: 122, height: 37 }, {
        container: 'matrix-grid',
        columns: 3,
      }),
    );
    const rects: Rect[] = [
      { x: 0, y: 0, width: 40, height: 18 },
      { x: 41, y: 0, width: 40, height: 18 },
      { x: 82, y: 0, width: 40, height: 18 },
      { x: 0, y: 19, width: 40, height: 18 },
      { x: 41, y: 19, width: 40, height: 18 },
      { x: 82, y: 19, width: 40, height: 18 },
    ];
    const childIds = [ids.m0, ids.m1, ids.m2, ids.m3, ids.m4, ids.m5];
    childIds.forEach((childId, index) => {
      const rect = rects[index];
      if (rect !== undefined) {
        layout.addBox(makeBox(childId, rect, { parentId: ids.matrix }));
      }
    });

    // Start.
    expect(computeCursorVisual(slot(ids.matrix, 0), layout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 0,
      y: 0,
      length: 18,
      focused: true,
    });
    // Between col0 and col1 inside same row.
    expect(computeCursorVisual(slot(ids.matrix, 1), layout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 40.5,
      y: 0,
      length: 18,
      focused: true,
    });
    // Row-wrap at index % cols === 0 -> vertical at next row's x/y.
    expect(computeCursorVisual(slot(ids.matrix, 3), layout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 0,
      y: 19,
      length: 18,
      focused: true,
    });
    // End.
    expect(computeCursorVisual(slot(ids.matrix, 6), layout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 122,
      y: 19,
      length: 18,
      focused: true,
    });
  });

  it('positions matrix-grid 1-column as horizontal row-between', () => {
    const layout = new TestLayout();
    layout.addBox(
      makeBox(ids.matrix, { x: 0, y: 0, width: 100, height: 113 }, {
        container: 'matrix-grid',
        columns: 1,
      }),
    );
    const childIds = [ids.m0, ids.m1, ids.m2, ids.m3, ids.m4, ids.m5];
    childIds.forEach((childId, index) => {
      layout.addBox(
        makeBox(
          childId,
          { x: 0, y: index * 19, width: 100, height: 18 },
          { parentId: ids.matrix },
        ),
      );
    });

    expect(computeCursorVisual(slot(ids.matrix, 0), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 0,
      length: 100,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.matrix, 1), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 18.5,
      length: 100,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.matrix, 6), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 113,
      length: 100,
      focused: true,
    });
  });

  it('positions data-table horizontal row-between via cell rects', () => {
    const layout = new TestLayout();
    const tableMeta = {
      columns: [
        { key: 'colA', title: 'A' },
        { key: 'colB', title: 'B' },
      ],
      rowIds: [ids.row1, ids.row2, ids.row3],
      totalRows: 3,
    };
    layout.addBox(
      makeBox(
        ids.table,
        { x: 0, y: 0, width: 121, height: 77 },
        { container: 'data-table', descriptor: { tableMeta } },
      ),
    );
    // Intentionally no row boxes: cursor fallback uses cell rects.
    const rows = [ids.row1, ids.row2, ids.row3];
    const ys = [21, 40, 59];
    rows.forEach((rowId, rowIndex) => {
      const y = ys[rowIndex] ?? 21;
      layout.addCellRect(ids.table, rowId, 'colA', { x: 0, y, width: 60, height: 18 });
      layout.addCellRect(ids.table, rowId, 'colB', { x: 61, y, width: 60, height: 18 });
    });

    expect(computeCursorVisual(slot(ids.table, 0), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 21,
      length: 121,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.table, 1), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 39.5,
      length: 121,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.table, 3), layout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 77,
      length: 121,
      focused: true,
    });
  });

  it('positions inline-flow and stack containers plus empty containers', () => {
    const flowLayout = new TestLayout();
    flowLayout.addBox(
      makeBox(ids.arr1, { x: 0, y: 0, width: 61, height: 37 }, {
        container: 'inline-flow',
      }),
    );
    flowLayout.addBox(makeBox(ids.a0, { x: 0, y: 0, width: 30, height: 18 }, { parentId: ids.arr1 }));
    flowLayout.addBox(makeBox(ids.a1, { x: 31, y: 0, width: 30, height: 18 }, { parentId: ids.arr1 }));
    flowLayout.addBox(makeBox(ids.a2, { x: 0, y: 19, width: 30, height: 18 }, { parentId: ids.arr1 }));

    expect(computeCursorVisual(slot(ids.arr1, 0), flowLayout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 0,
      y: 0,
      length: 18,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.arr1, 1), flowLayout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 30.5,
      y: 0,
      length: 18,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.arr1, 2), flowLayout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 0,
      y: 19,
      length: 18,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.arr1, 3), flowLayout, reader, true)).toEqual({
      orientation: 'vertical',
      x: 30,
      y: 19,
      length: 18,
      focused: true,
    });

    const stackLayout = new TestLayout();
    stackLayout.addBox(
      makeBox(ids.arr2, { x: 0, y: 0, width: 80, height: 56 }, {
        container: 'stack',
      }),
    );
    stackLayout.addBox(makeBox(ids.b0, { x: 0, y: 0, width: 80, height: 18 }, { parentId: ids.arr2 }));
    stackLayout.addBox(makeBox(ids.b1, { x: 0, y: 19, width: 80, height: 18 }, { parentId: ids.arr2 }));
    stackLayout.addBox(makeBox(ids.b2, { x: 0, y: 38, width: 80, height: 18 }, { parentId: ids.arr2 }));

    expect(computeCursorVisual(slot(ids.arr2, 0), stackLayout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 0,
      length: 80,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.arr2, 1), stackLayout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 18.5,
      length: 80,
      focused: true,
    });
    expect(computeCursorVisual(slot(ids.arr2, 3), stackLayout, reader, true)).toEqual({
      orientation: 'horizontal',
      x: 0,
      y: 56,
      length: 80,
      focused: true,
    });

    const emptyLayout = new TestLayout();
    emptyLayout.addBox(
      makeBox(ids.emptyStack, { x: 50, y: 60, width: 100, height: 40 }, {
        container: 'stack',
      }),
    );
    expect(computeCursorVisual(slot(ids.emptyStack, 0), emptyLayout, reader, false)).toEqual({
      orientation: 'horizontal',
      x: 54,
      y: 80,
      length: 92,
      focused: false,
    });

    emptyLayout.addBox(
      makeBox(ids.emptyFlow, { x: 20, y: 30, width: 50, height: 10 }, {
        container: 'inline-flow',
      }),
    );
    expect(computeCursorVisual(slot(ids.emptyFlow, 0), emptyLayout, reader, false)).toEqual({
      orientation: 'vertical',
      x: 24,
      y: 34,
      length: 2,
      focused: false,
    });
  });

  it('paints cursor with cutout backing, 2px shaft, 6px integer T-caps and cosine blink', () => {
    const palette = createThemePalette('dark');
    const camera = makeCamera();

    const vertical: Parameters<typeof paintOverlayCursor>[2] = {
      orientation: 'vertical',
      x: 20,
      y: 10,
      length: 30,
      focused: true,
    };
    const vCtx = new MockCanvasContext();
    paintOverlayCursor(vCtx.asContext(), camera, vertical, palette, 0);
    expect(vCtx.ops.every((op) => op.shadowBlur === 0)).toBe(true);

    const vFills = vCtx.ops.filter((op) => op.op === 'fillRect');
    expect(vFills).toHaveLength(6);
    // Layer 1: 3 strictly disjoint background knockout rects drawn first.
    expect(vFills.slice(0, 3).every((op) => op.fillStyle === palette.bg)).toBe(
      true,
    );
    expect(vFills[0]?.args).toEqual([16, 9, 8, 4]);
    expect(vFills[1]?.args).toEqual([18, 13, 4, 24]);
    expect(vFills[2]?.args).toEqual([16, 37, 8, 4]);
    // Layer 2: 3 strictly disjoint primary cursor shaft + T-cap rects.
    expect(
      vFills.slice(3).every((op) => op.fillStyle === palette.cursorAccent),
    ).toBe(true);
    expect(vFills[3]?.args).toEqual([17, 10, 6, 2]);
    expect(vFills[4]?.args).toEqual([19, 12, 2, 26]);
    expect(vFills[5]?.args).toEqual([17, 38, 6, 2]);
    // Strictly disjoint: no positive-area overlap between sequential rects.
    const rectsOverlap = (
      a: readonly number[],
      b: readonly number[],
    ): boolean => {
      const [ax = 0, ay = 0, aw = 0, ah = 0] = a;
      const [bx = 0, by = 0, bw = 0, bh = 0] = b;
      return (
        ax < bx + bw &&
        ax + aw > bx &&
        ay < by + bh &&
        ay + ah > by
      );
    };
    for (let i = 0; i < 3; i += 1) {
      for (let j = i + 1; j < 3; j += 1) {
        expect(rectsOverlap(vFills[i]!.args, vFills[j]!.args)).toBe(false);
        expect(rectsOverlap(vFills[i + 3]!.args, vFills[j + 3]!.args)).toBe(false);
      }
    }
    // Phase 0 -> full opacity.
    expect(vFills[0]?.globalAlpha).toBeCloseTo(1, 10);

    const halfCtx = new MockCanvasContext();
    paintOverlayCursor(halfCtx.asContext(), camera, vertical, palette, 0.5);
    const halfFill = halfCtx.ops.find((op) => op.op === 'fillRect');
    expect(halfFill?.globalAlpha).toBeCloseTo(0.32, 6);

    const horizontal: Parameters<typeof paintOverlayCursor>[2] = {
      orientation: 'horizontal',
      x: 10,
      y: 20,
      length: 30,
      focused: true,
    };
    const hCtx = new MockCanvasContext();
    paintOverlayCursor(hCtx.asContext(), camera, horizontal, palette, 0);
    expect(hCtx.ops.every((op) => op.shadowBlur === 0)).toBe(true);
    const hFills = hCtx.ops.filter((op) => op.op === 'fillRect');
    expect(hFills).toHaveLength(6);
    expect(hFills.slice(0, 3).every((op) => op.fillStyle === palette.bg)).toBe(
      true,
    );
    expect(hFills[0]?.args).toEqual([9, 16, 4, 8]);
    expect(hFills[1]?.args).toEqual([13, 18, 24, 4]);
    expect(hFills[2]?.args).toEqual([37, 16, 4, 8]);
    expect(
      hFills.slice(3).every((op) => op.fillStyle === palette.cursorAccent),
    ).toBe(true);
    expect(hFills[3]?.args).toEqual([10, 17, 2, 6]);
    expect(hFills[4]?.args).toEqual([12, 19, 26, 2]);
    expect(hFills[5]?.args).toEqual([38, 17, 2, 6]);
    for (let i = 0; i < 3; i += 1) {
      for (let j = i + 1; j < 3; j += 1) {
        expect(rectsOverlap(hFills[i]!.args, hFills[j]!.args)).toBe(false);
        expect(rectsOverlap(hFills[i + 3]!.args, hFills[j + 3]!.args)).toBe(false);
      }
    }

    // Every fillRect coordinate is integer (zero .5 coordinates at dpr = 1).
    for (const op of [...vFills, ...hFills]) {
      for (const value of op.args) {
        expect(Math.abs(value - Math.floor(value) - 0.5)).toBeGreaterThan(1e-9);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 4. PointerController state machine
// ---------------------------------------------------------------------------

describe('PointerController', () => {
  const { reader, ids } = createDocFixture();

  afterEach(() => {
    vi.useRealTimers();
  });

  it('converts client coordinates to world using host rect and safe camera zoom', () => {
    const layout = new TestLayout();
    const h = createControllerHarness({
      reader,
      layout,
      camera: makeCamera({ x: 10, y: 20, zoom: 2 }),
      hostRect: { x: 100, y: 50, width: 400, height: 300 },
    });
    expect(h.controller.clientToWorld(140, 90)).toEqual({ x: 30, y: 40 });

    const zeroZoom = createControllerHarness({
      reader,
      layout,
      camera: makeCamera({ x: 10, y: 20, zoom: 0 }),
      hostRect: { x: 100, y: 50, width: 400, height: 300 },
    });
    expect(zeroZoom.controller.clientToWorld(110, 60)).toEqual({
      x: 20,
      y: 30,
    });

    const nanZoom = createControllerHarness({
      reader,
      layout,
      camera: makeCamera({ x: 10, y: 20, zoom: Number.NaN }),
      hostRect: { x: 100, y: 50, width: 400, height: 300 },
    });
    expect(nanZoom.controller.clientToWorld(110, 60)).toEqual({
      x: 20,
      y: 30,
    });
  });

  it('updates hover cursor and handle callbacks only on change, then resets on leave', () => {
    const layout = new TestLayout();
    const arrRect: Rect = { x: 100, y: 50, width: 200, height: 100 };
    layout.addBox(makeBox(ids.arr1, arrRect, { scalableRight: true }));
    const arrSel: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr1,
      nodeIds: [ids.arr1],
    };
    const range = computeRangeVisual(arrSel, layout, reader, true);
    if (range === null) throw new Error('expected range');
    const scaler = handleOf(range, 'scaler-right');
    const edgeTop = handleOf(range, 'edge-top');

    const arrHit = nodeHit(ids.arr1, arrRect);
    layout.addHit(arrRect, arrHit);
    const headerRect: Rect = { x: 400, y: 10, width: 80, height: 20 };
    layout.addHit(headerRect, {
      kind: 'table-header',
      tableId: ids.table,
      colKey: 'colA',
      rect: headerRect,
    });
    const badgeRect: Rect = { x: 500, y: 10, width: 30, height: 18 };
    layout.addHit(badgeRect, {
      kind: 'extra-badge',
      tableId: ids.table,
      rowId: ids.row1,
      rect: badgeRect,
    });
    const drillRect: Rect = { x: 400, y: 200, width: 100, height: 20 };
    layout.addHit(drillRect, {
      kind: 'drill-down',
      nodeId: ids.table,
      rect: drillRect,
    });

    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: arrSel,
    });

    const scalerPoint = centerOf(scaler.rect);
    h.host.dispatch(
      'pointermove',
      makePointerEvent(scalerPoint.x, scalerPoint.y),
    );
    expect(h.controller.hoveredHandle).toBe('scaler-right');
    expect(h.host.style.cursor).toBe('ew-resize');
    expect(h.spies.onHoverHandleChange).toHaveBeenCalledTimes(1);
    expect(h.spies.onHoverHandleChange).toHaveBeenLastCalledWith(
      'scaler-right',
    );
    expect(h.spies.onOverlayChange).toHaveBeenLastCalledWith({
      hoveredHandle: 'scaler-right',
      activeHandle: null,
      hoveredFoldNodeId: null,
    });

    const edgePoint = centerOf(edgeTop.rect);
    h.host.dispatch('pointermove', makePointerEvent(edgePoint.x, edgePoint.y));
    expect(h.controller.hoveredHandle).toBe('edge-top');
    expect(h.host.style.cursor).toBe('pointer');
    expect(h.spies.onHoverHandleChange).toHaveBeenCalledTimes(2);
    expect(h.spies.onHoverHandleChange).toHaveBeenLastCalledWith('edge-top');

    // Node interior -> default cursor, no handle.
    h.host.dispatch('pointermove', makePointerEvent(200, 100));
    expect(h.controller.hoveredHandle).toBeNull();
    expect(h.host.style.cursor).toBe('default');
    expect(h.spies.onHoverHandleChange).toHaveBeenCalledTimes(3);
    expect(h.spies.onHoverHandleChange).toHaveBeenLastCalledWith(null);

    // Another interior move does not re-emit hover change.
    h.host.dispatch('pointermove', makePointerEvent(210, 100));
    expect(h.spies.onHoverHandleChange).toHaveBeenCalledTimes(3);

    // Action targets get pointer cursor.
    for (const rect of [headerRect, badgeRect, drillRect]) {
      const point = centerOf(rect);
      h.host.dispatch('pointermove', makePointerEvent(point.x, point.y));
      expect(h.host.style.cursor).toBe('pointer');
      expect(h.controller.hoveredHandle).toBeNull();
    }
    expect(h.spies.onHoverHandleChange).toHaveBeenCalledTimes(3);

    // Hover over handle then leave resets both.
    h.host.dispatch('pointermove', makePointerEvent(edgePoint.x, edgePoint.y));
    expect(h.controller.hoveredHandle).toBe('edge-top');
    h.host.dispatch('pointerleave', {});
    expect(h.controller.hoveredHandle).toBeNull();
    expect(h.host.style.cursor).toBe('default');
    expect(h.spies.onHoverHandleChange).toHaveBeenLastCalledWith(null);
  });

  it('selects on single click and fires onDoubleClick exactly once (even with trailing native dblclick)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);

    const layout = new TestLayout();
    const rect: Rect = { x: 20, y: 20, width: 100, height: 24 };
    layout.addBox(makeBox(ids.a0, rect));
    const target = nodeHit(ids.a0, rect);
    layout.addHit(rect, target);
    const h = createControllerHarness({ reader, layout });
    const point = centerOf(rect);

    // First click selects node, no double-click.
    h.host.dispatch('pointerdown', makePointerEvent(point.x, point.y));
    expect(h.controller.mode).toBe('pressing');
    expect(h.host.hasPointerCapture(1)).toBe(true);
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'nodes',
      anchorId: ids.a0,
      focusId: ids.a0,
      nodeIds: [ids.a0],
    });
    h.host.dispatch('pointerup', makePointerEvent(point.x, point.y));
    expect(h.controller.mode).toBe('idle');
    expect(h.host.hasPointerCapture(1)).toBe(false);
    expect(h.spies.onDoubleClick).not.toHaveBeenCalled();

    // Second click inside doubleClickMs and 6px radius.
    vi.setSystemTime(1200);
    h.host.dispatch(
      'pointerdown',
      makePointerEvent(point.x + 2, point.y + 1),
    );
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
    h.host.dispatch(
      'pointerup',
      makePointerEvent(point.x + 2, point.y + 1),
    );
    expect(h.spies.onDoubleClick).toHaveBeenCalledTimes(1);
    expect(h.spies.onDoubleClick).toHaveBeenLastCalledWith(target);

    // Trailing native dblclick is ignored (no double firing).
    h.host.dispatch('dblclick', makePointerEvent(point.x, point.y));
    expect(h.spies.onDoubleClick).toHaveBeenCalledTimes(1);

    // Third click much later is a fresh single click.
    vi.setSystemTime(2000);
    h.host.dispatch('pointerdown', makePointerEvent(point.x, point.y));
    h.host.dispatch('pointerup', makePointerEvent(point.x, point.y));
    expect(h.spies.onDoubleClick).toHaveBeenCalledTimes(1);
  });

  it('native dblclick fires once on node/cell and ignores edge/scaler handles', () => {
    vi.useFakeTimers();
    vi.setSystemTime(3000);
    const layout = new TestLayout();
    const arrRect: Rect = { x: 100, y: 50, width: 200, height: 100 };
    layout.addBox(makeBox(ids.arr1, arrRect, { scalableRight: true }));
    const target = nodeHit(ids.arr1, arrRect);
    layout.addHit(arrRect, target);
    const sel: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr1,
      nodeIds: [ids.arr1],
    };
    const range = computeRangeVisual(sel, layout, reader, true);
    if (range === null) throw new Error('expected range');
    const edge = handleOf(range, 'edge-top');
    const scaler = handleOf(range, 'scaler-right');
    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: sel,
    });

    const edgePoint = centerOf(edge.rect);
    h.host.dispatch('dblclick', makePointerEvent(edgePoint.x, edgePoint.y));
    const scalerPoint = centerOf(scaler.rect);
    h.host.dispatch('dblclick', makePointerEvent(scalerPoint.x, scalerPoint.y));
    expect(h.spies.onDoubleClick).not.toHaveBeenCalled();

    h.host.dispatch('dblclick', makePointerEvent(200, 100));
    expect(h.spies.onDoubleClick).toHaveBeenCalledTimes(1);
    expect(h.spies.onDoubleClick).toHaveBeenLastCalledWith(target);
    // Immediate native echo ignored.
    h.host.dispatch('dblclick', makePointerEvent(200, 100));
    expect(h.spies.onDoubleClick).toHaveBeenCalledTimes(1);
  });

  it('computeCommonAncestorNodeSelection handles same, ancestor, sibling and fallback cases', () => {
    expect(computeCommonAncestorNodeSelection(reader, ids.a0, ids.a0)).toEqual({
      type: 'nodes',
      anchorId: ids.a0,
      focusId: ids.a0,
      nodeIds: [ids.a0],
    });
    expect(
      computeCommonAncestorNodeSelection(reader, ids.arr1, ids.a1),
    ).toEqual({
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr1,
      nodeIds: [ids.arr1],
    });
    expect(
      computeCommonAncestorNodeSelection(reader, ids.a1, ids.arr1),
    ).toEqual({
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr1,
      nodeIds: [ids.arr1],
    });
    expect(computeCommonAncestorNodeSelection(reader, ids.a0, ids.a2)).toEqual({
      type: 'nodes',
      anchorId: ids.a0,
      focusId: ids.a2,
      nodeIds: [ids.a0, ids.a1, ids.a2],
    });
    expect(computeCommonAncestorNodeSelection(reader, ids.a0, ids.b1)).toEqual({
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr2,
      nodeIds: [ids.arr1, ids.arr2],
    });
    expect(computeCommonAncestorNodeSelection(reader, ids.b1, ids.a0)).toEqual({
      type: 'nodes',
      anchorId: ids.arr2,
      focusId: ids.arr1,
      nodeIds: [ids.arr1, ids.arr2],
    });
    // Detached nodes share no ancestor -> fallback to focus single.
    expect(
      computeCommonAncestorNodeSelection(reader, ids.detachedA, ids.detachedB),
    ).toEqual({
      type: 'nodes',
      anchorId: ids.detachedB,
      focusId: ids.detachedB,
      nodeIds: [ids.detachedB],
    });
  });

  it('supports common-ancestor drag selection across sibling arrays and shift-click extension', () => {
    const layout = new TestLayout();
    const a0Rect: Rect = { x: 20, y: 20, width: 50, height: 18 };
    const b1Rect: Rect = { x: 120, y: 80, width: 50, height: 18 };
    layout.addBox(makeBox(ids.a0, a0Rect));
    layout.addBox(makeBox(ids.b1, b1Rect));
    layout.addHit(a0Rect, nodeHit(ids.a0, a0Rect));
    layout.addHit(b1Rect, nodeHit(ids.b1, b1Rect));

    const h = createControllerHarness({ reader, layout });
    const start = centerOf(a0Rect);
    const end = centerOf(b1Rect);

    h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'nodes',
      anchorId: ids.a0,
      focusId: ids.a0,
      nodeIds: [ids.a0],
    });
    h.host.dispatch('pointermove', makePointerEvent(end.x, end.y));
    expect(h.controller.mode).toBe('dragging-select');
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr2,
      nodeIds: [ids.arr1, ids.arr2],
    });
    h.host.dispatch('pointerup', makePointerEvent(end.x, end.y));
    expect(h.controller.mode).toBe('idle');
    expect(h.getSelection()).toEqual({
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr2,
      nodeIds: [ids.arr1, ids.arr2],
    });

    // Shift-click extension from current anchor a0 to b1.
    const shiftHarness = createControllerHarness({
      reader,
      layout,
      initialSelection: {
        type: 'nodes',
        anchorId: ids.a0,
        focusId: ids.a0,
        nodeIds: [ids.a0],
      },
    });
    shiftHarness.host.dispatch(
      'pointerdown',
      makePointerEvent(end.x, end.y, { shiftKey: true }),
    );
    expect(shiftHarness.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr2,
      nodeIds: [ids.arr1, ids.arr2],
    });
    shiftHarness.host.dispatch('pointerup', makePointerEvent(end.x, end.y));
  });

  it('supports rectangular table cell drag selection and gridline nearest-cell fallback', () => {
    const layout = new TestLayout();
    const tableMeta = {
      columns: [
        { key: 'colA', title: 'A' },
        { key: 'colB', title: 'B' },
      ],
      rowIds: [ids.row1, ids.row2],
      totalRows: 2,
    };
    layout.addBox(
      makeBox(
        ids.table,
        { x: 100, y: 50, width: 161, height: 57 },
        { container: 'data-table', descriptor: { tableMeta } },
      ),
    );
    const r1a: Rect = { x: 100, y: 70, width: 80, height: 18 };
    const r1b: Rect = { x: 181, y: 70, width: 80, height: 18 };
    const r2a: Rect = { x: 100, y: 89, width: 80, height: 18 };
    const r2b: Rect = { x: 181, y: 89, width: 80, height: 18 };
    layout.addCellRect(ids.table, ids.row1, 'colA', r1a);
    layout.addCellRect(ids.table, ids.row1, 'colB', r1b);
    layout.addCellRect(ids.table, ids.row2, 'colA', r2a);
    layout.addCellRect(ids.table, ids.row2, 'colB', r2b);
    layout.addHit(r1a, cellHit(ids.table, ids.row1, 'colA', r1a));
    layout.addHit(r1b, cellHit(ids.table, ids.row1, 'colB', r1b));
    layout.addHit(r2a, cellHit(ids.table, ids.row2, 'colA', r2a));
    layout.addHit(r2b, cellHit(ids.table, ids.row2, 'colB', r2b));

    const h = createControllerHarness({ reader, layout });
    const start = centerOf(r1a);
    const end = centerOf(r2b);
    h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'cells',
      containerId: ids.table,
      anchor: { rowId: ids.row1, colKey: 'colA' },
      focus: { rowId: ids.row1, colKey: 'colA' },
    });
    h.host.dispatch('pointermove', makePointerEvent(end.x, end.y));
    expect(h.controller.mode).toBe('dragging-select');
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'cells',
      containerId: ids.table,
      anchor: { rowId: ids.row1, colKey: 'colA' },
      focus: { rowId: ids.row2, colKey: 'colB' },
    });
    h.host.dispatch('pointerup', makePointerEvent(end.x, end.y));

    // Drag onto the 1px gridline between columns (no direct cell hit) -> nearest cell.
    const gridHarness = createControllerHarness({ reader, layout });
    gridHarness.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
    // x=180.9 is just left of colB (181), y=98 inside row2 (89..107).
    gridHarness.host.dispatch('pointermove', makePointerEvent(180.9, 98));
    expect(layout.hitTest(180.9, 98, makeCamera()).kind).toBe('none');
    expect(gridHarness.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'cells',
      containerId: ids.table,
      anchor: { rowId: ids.row1, colKey: 'colA' },
      focus: { rowId: ids.row2, colKey: 'colB' },
    });
    gridHarness.host.dispatch('pointerup', makePointerEvent(180.9, 98));
  });

  it('fires onEdgeCollapse on edge handle click and tolerates throwing pointer capture', () => {
    const layout = new TestLayout();
    const arrRect: Rect = { x: 20, y: 10, width: 100, height: 40 };
    layout.addBox(makeBox(ids.arr1, arrRect, { scalableRight: true }));
    const sel: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr1,
      nodeIds: [ids.arr1],
    };
    const range = computeRangeVisual(sel, layout, reader, true);
    if (range === null) throw new Error('expected range');
    const edgeTop = handleOf(range, 'edge-top');
    const point = centerOf(edgeTop.rect);

    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: sel,
    });
    h.host.throwOnPointerCapture = true;

    const down = makePointerEvent(point.x, point.y);
    h.host.dispatch('pointerdown', down);
    expect(h.controller.mode).toBe('pressing');
    expect(h.controller.activeHandle).toBe('edge-top');
    expect(h.host.style.cursor).toBe('pointer');
    expect(down.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.spies.onActiveHandleChange).toHaveBeenLastCalledWith('edge-top');
    expect(h.spies.onEdgeCollapse).not.toHaveBeenCalled();

    h.host.dispatch('pointerup', makePointerEvent(point.x, point.y));
    expect(h.controller.mode).toBe('idle');
    expect(h.controller.activeHandle).toBeNull();
    expect(h.spies.onActiveHandleChange).toHaveBeenLastCalledWith(null);
    expect(h.spies.onEdgeCollapse).toHaveBeenCalledTimes(1);
    expect(h.spies.onEdgeCollapse).toHaveBeenLastCalledWith('edge-top', [
      ids.arr1,
    ]);
    expect(h.spies.onSelectionChange).not.toHaveBeenCalled();
  });

  function scalableArraysHarness(adaptive: boolean) {
    const layout = new TestLayout();
    const arr1Rect: Rect = { x: 10, y: 10, width: 130, height: 30 };
    const arr2Rect: Rect = { x: 10, y: 60, width: 130, height: 30 };
    layout.addBox(
      makeBox(ids.arr1, arr1Rect, {
        columns: 2,
        scalableRight: true,
        descriptor: { children: [ids.a0, ids.a1, ids.a2] },
      }),
    );
    layout.addBox(makeBox(ids.arr2, arr2Rect, { scalableRight: true }));
    if (adaptive) {
      // First row: two 60px boxes contiguous -> adaptive step = 60px.
      layout.addBox(
        makeBox(ids.a0, { x: 10, y: 10, width: 60, height: 15 }, {
          parentId: ids.arr1,
        }),
      );
      layout.addBox(
        makeBox(ids.a1, { x: 70, y: 10, width: 60, height: 15 }, {
          parentId: ids.arr1,
        }),
      );
      layout.addBox(
        makeBox(ids.a2, { x: 10, y: 26, width: 60, height: 15 }, {
          parentId: ids.arr1,
        }),
      );
    }
    const selection: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr2,
      nodeIds: [ids.arr1, ids.arr2],
    };
    const range = computeRangeVisual(selection, layout, reader, true);
    if (range === null) throw new Error('expected range');
    const scaler = handleOf(range, 'scaler-right');
    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: selection,
    });
    return { h, scaler };
  }

  function runScalerDrag(adaptive: boolean, stepPx: number): void {
    const { h, scaler } = scalableArraysHarness(adaptive);
    const start = centerOf(scaler.rect);

    expect(h.controller.mode).toBe('idle');
    h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
    expect(h.controller.mode).toBe('pressing');
    expect(h.controller.activeHandle).toBe('scaler-right');
    expect(h.host.style.cursor).toBe('ew-resize');
    expect(h.host.hasPointerCapture(1)).toBe(true);
    expect(h.spies.onActiveHandleChange).toHaveBeenLastCalledWith(
      'scaler-right',
    );
    expect(h.spies.onColumnScale).not.toHaveBeenCalled();

    // Below drag threshold stays pressing with no badge.
    h.host.dispatch('pointermove', makePointerEvent(start.x + 3, start.y));
    expect(h.controller.mode).toBe('pressing');
    expect(h.controller.scalerBadge).toBeUndefined();
    expect(h.spies.onColumnScale).not.toHaveBeenCalled();

    // Cross threshold -> dragging-scaler; dx=stepPx -> cols 2 -> 3.
    h.host.dispatch(
      'pointermove',
      makePointerEvent(start.x + stepPx, start.y),
    );
    expect(h.controller.mode).toBe('dragging-scaler');
    expect(h.controller.scalerBadge).toBe('×3');
    expect(h.spies.onScalerBadgeChange).toHaveBeenLastCalledWith('×3');
    expect(h.spies.onColumnScale).toHaveBeenCalledTimes(1);
    expect(h.spies.onColumnScale).toHaveBeenLastCalledWith(
      [ids.arr1, ids.arr2],
      1,
      3,
    );

    h.host.dispatch(
      'pointermove',
      makePointerEvent(start.x + stepPx * 2, start.y),
    );
    expect(h.controller.scalerBadge).toBe('×4');
    expect(h.spies.onColumnScale).toHaveBeenLastCalledWith(
      [ids.arr1, ids.arr2],
      2,
      4,
    );

    h.host.dispatch(
      'pointermove',
      makePointerEvent(start.x + stepPx * 3, start.y),
    );
    expect(h.controller.scalerBadge).toBe('×5');
    expect(h.spies.onColumnScale).toHaveBeenLastCalledWith(
      [ids.arr1, ids.arr2],
      3,
      5,
    );
    expect(h.spies.onOverlayChange).toHaveBeenLastCalledWith({
      hoveredHandle: null,
      activeHandle: 'scaler-right',
      scalerBadge: '×5',
      hoveredFoldNodeId: null,
    });

    // Pointer up commits target cols.
    h.host.dispatch(
      'pointerup',
      makePointerEvent(start.x + stepPx * 3, start.y),
    );
    expect(h.controller.mode).toBe('idle');
    expect(h.controller.activeHandle).toBeNull();
    expect(h.controller.scalerBadge).toBeUndefined();
    expect(h.host.hasPointerCapture(1)).toBe(false);
    expect(h.spies.onColumnScaleCommit).toHaveBeenCalledTimes(1);
    expect(h.spies.onColumnScaleCommit).toHaveBeenLastCalledWith(
      [ids.arr1, ids.arr2],
      5,
    );
  }

  it('scaler-right drag uses default 44px step across multi-selected arrays', () => {
    runScalerDrag(false, 44);
  });

  it('scaler-right drag uses adaptive first-row column width step', () => {
    runScalerDrag(true, 60);
  });

  it('pointercancel aborts scaler drag without committing', () => {
    const { h, scaler } = scalableArraysHarness(true);
    const start = centerOf(scaler.rect);
    h.host.dispatch('pointerdown', makePointerEvent(start.x, start.y));
    h.host.dispatch('pointermove', makePointerEvent(start.x + 60, start.y));
    expect(h.controller.mode).toBe('dragging-scaler');
    expect(h.controller.scalerBadge).toBe('×3');
    expect(h.spies.onColumnScale).toHaveBeenCalledTimes(1);

    h.host.dispatch('pointercancel', makePointerEvent(start.x + 60, start.y));
    expect(h.controller.mode).toBe('idle');
    expect(h.controller.activeHandle).toBeNull();
    expect(h.controller.scalerBadge).toBeUndefined();
    expect(h.host.style.cursor).toBe('default');
    expect(h.host.hasPointerCapture(1)).toBe(false);
    expect(h.spies.onColumnScaleCommit).not.toHaveBeenCalled();
    expect(h.spies.onDoubleClick).not.toHaveBeenCalled();
    expect(h.spies.onSelectionChange).not.toHaveBeenCalled();
  });

  it('contextmenu on node preserves in-selection and selects outside target first', () => {
    const layout = new TestLayout();
    const arr1Rect: Rect = { x: 20, y: 20, width: 100, height: 30 };
    const arr2Rect: Rect = { x: 20, y: 60, width: 100, height: 30 };
    const scalarRect: Rect = { x: 200, y: 20, width: 60, height: 20 };
    layout.addBox(makeBox(ids.arr1, arr1Rect, { scalableRight: true }));
    layout.addBox(makeBox(ids.arr2, arr2Rect, { scalableRight: true }));
    layout.addBox(makeBox(ids.scalar, scalarRect));
    const arr1Target = nodeHit(ids.arr1, arr1Rect);
    const scalarTarget = nodeHit(ids.scalar, scalarRect);
    layout.addHit(arr1Rect, arr1Target);
    layout.addHit(scalarRect, scalarTarget);

    const selection: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr2,
      nodeIds: [ids.arr1, ids.arr2],
    };
    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: selection,
    });

    // Inside multi-selection: preserve selection and fire contextmenu.
    const inside = makePointerEvent(70, 35, { button: 2 });
    h.host.dispatch('contextmenu', inside);
    expect(inside.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.spies.onSelectionChange).not.toHaveBeenCalled();
    expect(h.getSelection()).toEqual(selection);
    expect(h.spies.onContextMenu).toHaveBeenCalledTimes(1);
    expect(h.spies.onContextMenu).toHaveBeenLastCalledWith(
      70,
      35,
      arr1Target,
    );

    // Outside selection: select scalar first, then fire contextmenu.
    const outside = makePointerEvent(230, 30, { button: 2 });
    h.host.dispatch('contextmenu', outside);
    expect(outside.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'nodes',
      anchorId: ids.scalar,
      focusId: ids.scalar,
      nodeIds: [ids.scalar],
    });
    expect(h.spies.onContextMenu).toHaveBeenCalledTimes(2);
    expect(h.spies.onContextMenu).toHaveBeenLastCalledWith(
      230,
      30,
      scalarTarget,
    );
    const selectionOrder =
      h.spies.onSelectionChange.mock.invocationCallOrder[0] ?? 0;
    const menuOrder = h.spies.onContextMenu.mock.invocationCallOrder[1] ?? 0;
    expect(selectionOrder).toBeLessThan(menuOrder);

    // Right-click over a handle reports handle target without selection change.
    const range = computeRangeVisual(selection, layout, reader, true);
    if (range === null) throw new Error('expected range');
    const scaler = handleOf(range, 'scaler-right');
    const scalerPoint = centerOf(scaler.rect);
    h.setSelection(selection);
    h.spies.onSelectionChange.mockClear();
    h.host.dispatch(
      'contextmenu',
      makePointerEvent(scalerPoint.x, scalerPoint.y, { button: 2 }),
    );
    expect(h.spies.onSelectionChange).not.toHaveBeenCalled();
    expect(h.spies.onContextMenu).toHaveBeenLastCalledWith(
      scalerPoint.x,
      scalerPoint.y,
      {
        kind: 'handle',
        handle: 'scaler-right',
        nodeIds: [ids.arr1, ids.arr2],
      },
    );
  });

  it('contextmenu on cells preserves cells inside rectangle and selects cells outside', () => {
    const layout = new TestLayout();
    const tableMeta = {
      columns: [
        { key: 'colA', title: 'A' },
        { key: 'colB', title: 'B' },
        { key: 'colC', title: 'C' },
      ],
      rowIds: [ids.row1, ids.row2, ids.row3],
      totalRows: 3,
    };
    layout.addBox(
      makeBox(
        ids.table,
        { x: 100, y: 50, width: 243, height: 95 },
        { container: 'data-table', descriptor: { tableMeta } },
      ),
    );
    const cols = ['colA', 'colB', 'colC'];
    const rows = [ids.row1, ids.row2, ids.row3];
    const xs = [100, 181, 262];
    const ys = [70, 89, 108];
    rows.forEach((rowId, rowIndex) => {
      const y = ys[rowIndex] ?? 70;
      cols.forEach((colKey, colIndex) => {
        const x = xs[colIndex] ?? 100;
        const rect: Rect = { x, y, width: 80, height: 18 };
        layout.addCellRect(ids.table, rowId, colKey, rect);
        layout.addHit(rect, cellHit(ids.table, rowId, colKey, rect));
      });
    });

    const selection: CellSelection = {
      type: 'cells',
      containerId: ids.table,
      anchor: { rowId: ids.row1, colKey: 'colA' },
      focus: { rowId: ids.row2, colKey: 'colB' },
    };
    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: selection,
    });

    // row1 colB center is inside the 2x2 rectangle.
    const inside = makePointerEvent(221, 79, { button: 2 });
    h.host.dispatch('contextmenu', inside);
    expect(h.spies.onSelectionChange).not.toHaveBeenCalled();
    expect(h.spies.onContextMenu).toHaveBeenLastCalledWith(
      221,
      79,
      cellHit(ids.table, ids.row1, 'colB', { x: 181, y: 70, width: 80, height: 18 }),
    );

    // row3 colC center is outside -> selects single cell first.
    const outside = makePointerEvent(302, 117, { button: 2 });
    h.host.dispatch('contextmenu', outside);
    expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
    expect(h.spies.onSelectionChange).toHaveBeenLastCalledWith({
      type: 'cells',
      containerId: ids.table,
      anchor: { rowId: ids.row3, colKey: 'colC' },
      focus: { rowId: ids.row3, colKey: 'colC' },
    });
    expect(h.spies.onContextMenu).toHaveBeenLastCalledWith(
      302,
      117,
      cellHit(ids.table, ids.row3, 'colC', { x: 262, y: 108, width: 80, height: 18 }),
    );
  });

  it('fires table header, extra badge and drill-down callbacks; cancel does not fire', () => {
    const layout = new TestLayout();
    const headerRect: Rect = { x: 10, y: 10, width: 80, height: 20 };
    const badgeRect: Rect = { x: 100, y: 10, width: 30, height: 18 };
    const drillRect: Rect = { x: 10, y: 100, width: 120, height: 20 };
    layout.addHit(headerRect, {
      kind: 'table-header',
      tableId: ids.table,
      colKey: 'colA',
      rect: headerRect,
    });
    layout.addHit(badgeRect, {
      kind: 'extra-badge',
      tableId: ids.table,
      rowId: ids.row1,
      rect: badgeRect,
    });
    layout.addHit(drillRect, {
      kind: 'drill-down',
      nodeId: ids.table,
      rect: drillRect,
    });

    const h = createControllerHarness({ reader, layout });

    const clickAt = (rect: Rect) => {
      const point = centerOf(rect);
      h.host.dispatch('pointerdown', makePointerEvent(point.x, point.y));
      expect(h.controller.mode).toBe('pressing');
      h.host.dispatch('pointerup', makePointerEvent(point.x, point.y));
      expect(h.controller.mode).toBe('idle');
    };

    clickAt(headerRect);
    expect(h.spies.onTableHeaderClick).toHaveBeenCalledTimes(1);
    expect(h.spies.onTableHeaderClick).toHaveBeenLastCalledWith(
      ids.table,
      'colA',
      headerRect,
    );

    clickAt(badgeRect);
    expect(h.spies.onExtraBadgeClick).toHaveBeenCalledTimes(1);
    expect(h.spies.onExtraBadgeClick).toHaveBeenLastCalledWith(
      ids.table,
      ids.row1,
      badgeRect,
    );

    clickAt(drillRect);
    expect(h.spies.onDrillDown).toHaveBeenCalledTimes(1);
    expect(h.spies.onDrillDown).toHaveBeenLastCalledWith(ids.table);

    // pointercancel on an action suppresses click callback.
    const headerPoint = centerOf(headerRect);
    h.host.dispatch(
      'pointerdown',
      makePointerEvent(headerPoint.x, headerPoint.y),
    );
    h.host.dispatch(
      'pointercancel',
      makePointerEvent(headerPoint.x, headerPoint.y),
    );
    expect(h.spies.onTableHeaderClick).toHaveBeenCalledTimes(1);
    expect(h.spies.onSelectionChange).not.toHaveBeenCalled();
  });

  it('dispose removes listeners idempotently and resets state', () => {
    const layout = new TestLayout();
    const arrRect: Rect = { x: 100, y: 50, width: 200, height: 100 };
    layout.addBox(makeBox(ids.arr1, arrRect, { scalableRight: true }));
    const sel: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr1,
      nodeIds: [ids.arr1],
    };
    const range = computeRangeVisual(sel, layout, reader, true);
    if (range === null) throw new Error('expected range');
    const scalerPoint = centerOf(handleOf(range, 'scaler-right').rect);
    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: sel,
    });

    h.host.dispatch(
      'pointermove',
      makePointerEvent(scalerPoint.x, scalerPoint.y),
    );
    h.host.dispatch('pointerdown', makePointerEvent(scalerPoint.x, scalerPoint.y));
    expect(h.controller.mode).toBe('pressing');
    expect(h.controller.activeHandle).toBe('scaler-right');

    h.controller.dispose();
    h.controller.dispose();
    expect(h.controller.mode).toBe('idle');
    expect(h.controller.hoveredHandle).toBeNull();
    expect(h.controller.activeHandle).toBeNull();
    expect(h.controller.scalerBadge).toBeUndefined();
    expect(h.host.style.cursor).toBe('default');
    for (const type of [
      'pointermove',
      'pointerdown',
      'pointerup',
      'pointercancel',
      'pointerleave',
      'dblclick',
      'contextmenu',
    ]) {
      expect(h.host.listenerCount(type)).toBe(0);
    }

    h.spies.onOverlayChange.mockClear();
    h.spies.onHoverHandleChange.mockClear();
    h.host.dispatch(
      'pointermove',
      makePointerEvent(scalerPoint.x, scalerPoint.y),
    );
    expect(h.spies.onOverlayChange).not.toHaveBeenCalled();
    expect(h.spies.onHoverHandleChange).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 5. FloatingInlineEditor + FocusStack + IME + Validation
// ---------------------------------------------------------------------------

function makeEditRequest(
  overrides: Partial<InlineEditRequest> & { readonly nodeId: NodeId },
): InlineEditRequest {
  const onCommit = overrides.onCommit ?? vi.fn();
  return {
    nodeId: overrides.nodeId,
    rect: overrides.rect ?? { x: 10, y: 10, width: 100, height: 20 },
    initialText: overrides.initialText ?? 'initial',
    multiline: overrides.multiline ?? false,
    mono: overrides.mono ?? true,
    hue: overrides.hue ?? 'neutral',
    ...(overrides.align !== undefined ? { align: overrides.align } : {}),
    ...(overrides.validate !== undefined
      ? { validate: overrides.validate }
      : {}),
    onCommit,
    ...(overrides.onCancel !== undefined
      ? { onCancel: overrides.onCancel }
      : {}),
    ...(overrides.onHeightChange !== undefined
      ? { onHeightChange: overrides.onHeightChange }
      : {}),
    ...(overrides.textRect !== undefined ? { textRect: overrides.textRect } : {}),
    ...(overrides.numericStep !== undefined
      ? { numericStep: overrides.numericStep }
      : {}),
    ...(overrides.completions !== undefined
      ? { completions: overrides.completions }
      : {}),
    ...(overrides.onAcceptCompletion !== undefined
      ? { onAcceptCompletion: overrides.onAcceptCompletion }
      : {}),
    ...(overrides.onTabCommit !== undefined
      ? { onTabCommit: overrides.onTabCommit }
      : {}),
    ...(overrides.portalRoot !== undefined
      ? { portalRoot: overrides.portalRoot }
      : {}),
    ...(overrides.forceMultiline !== undefined
      ? { forceMultiline: overrides.forceMultiline }
      : {}),
    ...(overrides.onInvalidBlur !== undefined
      ? { onInvalidBlur: overrides.onInvalidBlur }
      : {}),
  };
}

function createEditorHarness(options: {
  readonly onInvalidBlur?: (error: string) => void;
  readonly onRestoreFocus?: () => void;
} = {}) {
  const doc = new FakeDocument();
  const host = new FakeElement(doc);
  host.rect = { x: 0, y: 0, width: 600, height: 400 };
  const focusStack = new FocusStack();
  const canvasFrame = { id: 'canvas', layer: FocusLayer.CanvasNav };
  focusStack.push(canvasFrame);
  const editor = new FloatingInlineEditor({
    host: host as unknown as HTMLElement,
    focusStack,
    ...(options.onInvalidBlur !== undefined
      ? { onInvalidBlur: options.onInvalidBlur }
      : {}),
    ...(options.onRestoreFocus !== undefined
      ? { onRestoreFocus: options.onRestoreFocus }
      : {}),
  });
  const input = editor.element as unknown as FakeElement;
  return { doc, host, focusStack, canvasFrame, editor, input };
}

describe('FloatingInlineEditor integration', () => {
  const { ids } = createDocFixture();

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reuses a singleton textarea across sessions and positions with zoom, quotes inset & outward chrome', () => {
    const { host, editor } = createEditorHarness();
    const palette: ThemePaletteSnapshot = createThemePalette('dark');
    const onCommit = vi.fn();

    const textarea = editor.element;
    const request1 = makeEditRequest({
      nodeId: ids.a0,
      rect: { x: 50, y: 30, width: 200, height: 24 },
      initialText: 'hello',
      multiline: false,
      mono: true,
      hue: 'blue',
      align: 'right',
      onCommit,
    });

    editor.open(request1, {
      camera: makeCamera({ x: 10, y: 5, zoom: 2 }),
      palette,
      decor: 'quotes',
    });

    expect(host.children).toHaveLength(1);
    const wrapper = host.children[0];
    if (wrapper === undefined) throw new Error('missing wrapper');
    expect(wrapper.children[0]).toBe(textarea);
    expect(wrapper.children).toHaveLength(2);
    expect(editor.element).toBe(textarea);
    expect(editor.isOpen).toBe(true);

    // Screen rect: tx0=(50-10+13)*2=106, ty0=(30-5)*2=50; right-aligned wrapper
    // width = tw(348) + chrome(8) = 356, left = tx1(454) + 4 - 356 = 102, top = 49.
    expect(wrapper.style.left).toBe('102px');
    expect(wrapper.style.top).toBe('49px');
    expect(wrapper.style.width).toBe('356px');
    expect(wrapper.style.height).toBe('50px');
    expect(wrapper.style.padding).toBe('0px 3px 0px 3px');
    expect(wrapper.style.border).toBe(`1px solid ${palette.selection}`);
    expect(wrapper.style.backgroundColor).toBe(palette.bgSunken);
    expect(wrapper.style.borderRadius).toBe('var(--tt-radius, 0px)');
    expect(textarea.style.overflow).toBe('hidden');
    expect(textarea.className).toContain('tt-inline-single');
    expect(wrapper.style.boxShadow).toBe('none');
    expect(textarea.style.boxShadow).toBe('none');
    expect(editor.errorElement.style.boxShadow).toBe('none');
    expect(textarea.style.border).toBe('0');
    expect(textarea.style.padding).toBe('0');
    expect(textarea.style.backgroundColor).toBe('transparent');
    expect(textarea.style.borderRadius).toBe('0px');
    expect(editor.errorElement.style.height).toBe('18px');
    expect(textarea.style.fontFamily).toBe(palette.fontMono);
    expect(textarea.style.fontSize).toBe('24px');
    expect(textarea.style.lineHeight).toBe('48px');
    const blue = palette.resolveHue('blue');
    expect(textarea.style.color).toBe(blue.fg);
    expect(textarea.style.textAlign).toBe('right');
    expect(textarea.style.whiteSpace).toBe('nowrap');

    expect(editor.commit()).toBe(true);
    expect(onCommit).toHaveBeenCalledWith('hello');
    expect(editor.isOpen).toBe(false);
    expect(host.children).toHaveLength(1);
    expect(editor.element).toBe(textarea);

    // Reopen: exact same textarea / wrapper DOM node.
    const onCommit2 = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a1,
        rect: { x: 10, y: 10, width: 120, height: 20 },
        initialText: 'world',
        mono: false,
        hue: 'green',
        onCommit: onCommit2,
      }),
      { camera: makeCamera(), palette, decor: 'none' },
    );
    expect(host.children).toHaveLength(1);
    expect(host.children[0]).toBe(wrapper);
    expect(wrapper.children[0]).toBe(textarea);
    expect(editor.element).toBe(textarea);
    expect(wrapper.style.left).toBe('6px');
    expect(wrapper.style.top).toBe('9px');
    expect(wrapper.style.width).toBe('128px');
    expect(textarea.style.fontFamily).toBe(palette.fontSans);
    expect(textarea.style.fontSize).toBe(`${palette.fontSizePx}px`);
    expect(textarea.style.lineHeight).toBe('20px');
    expect(textarea.style.border).toBe('0');
    expect(textarea.style.padding).toBe('0');
    expect(textarea.style.backgroundColor).toBe('transparent');
    expect(textarea.style.borderRadius).toBe('0px');
    expect(editor.cancel()).toBeUndefined();
    expect(editor.isOpen).toBe(false);
    expect(editor.value).toBe('world');
  });

  it('ignores Enter/Escape during IME composition by flag, keyCode 229 and composition events', () => {
    const { editor, input } = createEditorHarness();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        initialText: 'abc',
        onCommit,
        onCancel,
      }),
    );

    // isComposing flag on keydown.
    const composingEnter = makeKeyEvent('Enter', { isComposing: true });
    input.dispatch('keydown', composingEnter);
    expect(editor.isOpen).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(composingEnter.preventDefault).not.toHaveBeenCalled();

    // Legacy keyCode 229 on Escape.
    const legacyEscape = makeKeyEvent('Escape', { keyCode: 229 });
    input.dispatch('keydown', legacyEscape);
    expect(editor.isOpen).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
    expect(legacyEscape.preventDefault).not.toHaveBeenCalled();

    // compositionstart ... compositionend lifecycle.
    input.dispatch('compositionstart', {});
    expect(editor.isComposing).toBe(true);
    const lifecycleEnter = makeKeyEvent('Enter');
    input.dispatch('keydown', lifecycleEnter);
    const lifecycleEscape = makeKeyEvent('Escape');
    input.dispatch('keydown', lifecycleEscape);
    expect(editor.isOpen).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(lifecycleEnter.preventDefault).not.toHaveBeenCalled();
    expect(lifecycleEscape.preventDefault).not.toHaveBeenCalled();

    input.dispatch('compositionend', {});
    expect(editor.isComposing).toBe(false);
    expect(editor.isOpen).toBe(true);

    // After composition ends, Enter commits normally.
    const normalEnter = makeKeyEvent('Enter');
    input.dispatch('keydown', normalEnter);
    expect(normalEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith('abc');
    expect(editor.isOpen).toBe(false);
  });

  it('integrates with 4-layer FocusStack: Escape cancels once, restores focus, blur does not commit; external escape works too', () => {
    const { host, focusStack, editor, input } = createEditorHarness();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        initialText: 'draft',
        onCommit,
        onCancel,
      }),
    );

    expect(FocusLayer.InlineEdit).toBeGreaterThan(FocusLayer.CanvasNav);
    expect(focusStack.size).toBe(2);
    expect(focusStack.frames.map((frame) => frame.layer)).toEqual([
      FocusLayer.CanvasNav,
      FocusLayer.InlineEdit,
    ]);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.InlineEdit);
    expect(focusStack.top.peek()?.id).toBe(`inline-editor:${ids.a0}`);
    expect(host.ownerDocument.activeElement).toBe(input);

    const escape = makeKeyEvent('Escape');
    input.dispatch('keydown', escape);
    expect(escape.preventDefault).toHaveBeenCalledTimes(1);
    expect(escape.stopPropagation).toHaveBeenCalledTimes(1);
    expect(editor.isOpen).toBe(false);
    expect(focusStack.size).toBe(1);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(host.focused).toBe(true);
    expect(host.ownerDocument.activeElement).toBe(host);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();

    // Blur after close does not commit.
    input.dispatch('blur', {});
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Reopen and cancel via external focusStack.escape().
    const onCommit2 = vi.fn();
    const onCancel2 = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a1,
        initialText: 'second',
        onCommit: onCommit2,
        onCancel: onCancel2,
      }),
    );
    expect(focusStack.size).toBe(2);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.InlineEdit);
    expect(focusStack.escape()).toBe(true);
    expect(editor.isOpen).toBe(false);
    expect(focusStack.size).toBe(1);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(host.focused).toBe(true);
    expect(host.ownerDocument.activeElement).toBe(host);
    expect(onCancel2).toHaveBeenCalledTimes(1);
    expect(onCommit2).not.toHaveBeenCalled();

    input.dispatch('blur', {});
    expect(onCancel2).toHaveBeenCalledTimes(1);
    expect(onCommit2).not.toHaveBeenCalled();
  });

  it('validates in real time: red wrapper border, blocks Enter without truncating, blur rolls back invalid input, and fix commits on Enter', () => {
    const { host, focusStack, editor, input } = createEditorHarness();
    const palette = createThemePalette('dark');
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onInvalidBlur = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        rect: { x: 0, y: 0, width: 80, height: 22 },
        initialText: '4290',
        validate: (value) =>
          /^\d+$/.test(value) ? null : 'Numeric value required',
        onCommit,
        onCancel,
        onInvalidBlur,
      }),
      { palette },
    );
    const wrapper = host.children[0];
    if (wrapper === undefined) throw new Error('missing wrapper');
    const error = editor.errorElement;

    expect(host.children).toHaveLength(1);
    expect(editor.validationError).toBeNull();
    expect(error.style.display).toBe('none');

    input.value = '429a0';
    input.dispatch('input', {});
    expect(editor.validationError).toBe('Numeric value required');
    expect(editor.value).toBe('429a0');
    expect(error.style.display).toBe('block');
    expect(error.style.height).toBe('18px');
    expect(error.style.lineHeight).toBe('18px');
    expect(error.textContent).toBe('Numeric value required');
    const redStroke = palette.resolveHue('red').stroke;
    expect(error.style.backgroundColor).toBe('oklch(0.46 0.18 25)');
    expect(error.style.color).toBe('#ffffff');
    expect(wrapper.style.border).toBe(`1px solid ${redStroke}`);
    expect(input.style.border).toBe('0');

    // Enter is blocked and does not truncate the text.
    const blockedEnter = makeKeyEvent('Enter');
    input.dispatch('keydown', blockedEnter);
    expect(blockedEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(editor.isOpen).toBe(true);
    expect(editor.value).toBe('429a0');
    expect(input.value).toBe('429a0');

    // Blur on invalid text auto-cancels, pops FocusLayer.InlineEdit, fires
    // onCancel + onInvalidBlur, and does not restore focus to the host.
    expect(focusStack.size).toBe(2);
    input.dispatch('blur', {});
    expect(onCommit).not.toHaveBeenCalled();
    expect(editor.isOpen).toBe(false);
    expect(focusStack.size).toBe(1);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onInvalidBlur).toHaveBeenCalledTimes(1);
    expect(onInvalidBlur).toHaveBeenLastCalledWith('Numeric value required');
    expect(host.focused).toBe(false);
    expect(host.ownerDocument.activeElement).not.toBe(host);

    // Fixing text clears the error and Enter commits cleanly in a fresh session.
    const onCommitFix = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        rect: { x: 0, y: 0, width: 80, height: 22 },
        initialText: '4290',
        validate: (value) =>
          /^\d+$/.test(value) ? null : 'Numeric value required',
        onCommit: onCommitFix,
      }),
      { palette },
    );
    const wrapper2 = host.children[0];
    if (wrapper2 === undefined) throw new Error('missing wrapper');
    input.value = '429a0';
    input.dispatch('input', {});
    expect(editor.validationError).toBe('Numeric value required');
    expect(wrapper2.style.border).toBe(`1px solid ${redStroke}`);

    input.value = '4290';
    input.dispatch('input', {});
    expect(editor.validationError).toBeNull();
    expect(error.style.display).toBe('none');
    expect(error.textContent).toBe('');
    expect(wrapper2.style.border).toBe(`1px solid ${palette.selection}`);

    // Now Enter commits and pops the FocusStack.
    const enter = makeKeyEvent('Enter');
    input.dispatch('keydown', enter);
    expect(enter.preventDefault).toHaveBeenCalledTimes(1);
    expect(onCommitFix).toHaveBeenCalledTimes(1);
    expect(onCommitFix).toHaveBeenLastCalledWith('4290');
    expect(editor.isOpen).toBe(false);
    expect(focusStack.size).toBe(1);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(host.focused).toBe(true);

    input.dispatch('blur', {});
    expect(onCommitFix).toHaveBeenCalledTimes(1);
  });

  it('multiline mode: Shift+Enter inserts newline & calls onHeightChange; Ctrl/Cmd/plain Enter commit', () => {
    const { host, focusStack, editor, input } = createEditorHarness();
    const palette = createThemePalette('light');
    const onCommit = vi.fn();
    const onHeightChange = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        rect: { x: 0, y: 0, width: 120, height: 40 },
        initialText: 'line1',
        multiline: true,
        onCommit,
        onHeightChange,
      }),
      { palette },
    );
    const wrapper = host.children[0];
    if (wrapper === undefined) throw new Error('missing wrapper');
    expect(input.style.whiteSpace).toBe('pre-wrap');
    expect(input.className).toContain('tt-inline-multi');
    // minHeight = lineHeight * 3 + chromeH(2 border + 2 top + 2 bottom) = 18*3 + 6 = 60.
    expect(input.style.overflowY).toBe('hidden');
    expect(input.style.lineHeight).toBe('18px');
    expect(input.style.border).toBe('0');
    expect(input.style.padding).toBe('0');
    expect(input.style.backgroundColor).toBe('transparent');
    expect(input.style.borderRadius).toBe('0px');
    expect(wrapper.style.padding).toBe('2px 4px 2px 4px');
    expect(wrapper.style.borderRadius).toBe('var(--tt-radius, 0px)');
    expect(wrapper.style.height).toBe('60px');
    expect(onHeightChange).not.toHaveBeenCalled();

    const shiftEnter = makeKeyEvent('Enter', { shiftKey: true });
    input.dispatch('keydown', shiftEnter);
    expect(shiftEnter.preventDefault).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(editor.isOpen).toBe(true);

    // Simulate browser inserting newline and increasing scrollHeight.
    input.value = 'line1\nline2';
    input.scrollHeight = 80;
    input.dispatch('input', {});
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.style.overflowY).toBe('hidden');
    expect(onHeightChange).toHaveBeenCalledTimes(1);
    expect(onHeightChange).toHaveBeenLastCalledWith(86);
    expect(wrapper.style.height).toBe('86px');

    // When content exceeds maxHeight (240), enable internal scrolling and clamp.
    input.scrollHeight = 300;
    input.dispatch('input', {});
    expect(input.style.overflowY).toBe('auto');
    expect(onHeightChange).toHaveBeenLastCalledWith(240);
    expect(wrapper.style.height).toBe('240px');
    input.scrollHeight = 80;
    input.dispatch('input', {});
    expect(input.style.overflowY).toBe('hidden');
    expect(wrapper.style.height).toBe('86px');

    const ctrlEnter = makeKeyEvent('Enter', { ctrlKey: true });
    input.dispatch('keydown', ctrlEnter);
    expect(ctrlEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith('line1\nline2');
    expect(editor.isOpen).toBe(false);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);

    // Plain Enter commits.
    const commit2 = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a1,
        rect: { x: 0, y: 0, width: 120, height: 40 },
        initialText: 'one',
        multiline: true,
        onCommit: commit2,
      }),
      { palette },
    );
    input.scrollHeight = 20;
    input.value = 'plain';
    input.dispatch('keydown', makeKeyEvent('Enter'));
    expect(commit2).toHaveBeenCalledTimes(1);
    expect(commit2).toHaveBeenLastCalledWith('plain');

    // Cmd+Enter commits.
    const commit3 = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a2,
        rect: { x: 0, y: 0, width: 120, height: 40 },
        initialText: 'cmd',
        multiline: true,
        onCommit: commit3,
      }),
      { palette },
    );
    input.scrollHeight = 20;
    input.value = 'mac';
    const metaEnter = makeKeyEvent('Enter', { metaKey: true });
    input.dispatch('keydown', metaEnter);
    expect(metaEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(commit3).toHaveBeenCalledTimes(1);
    expect(commit3).toHaveBeenLastCalledWith('mac');
    expect(editor.isOpen).toBe(false);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
  });
});

// ---------------------------------------------------------------------------
// 6. Inline editor vNext: 0.0px zero-jump alignment
// ---------------------------------------------------------------------------

function parsePx(value: string | undefined): number {
  if (value === undefined) throw new Error('missing px style');
  return Number.parseFloat(value);
}

describe('Inline editor vNext — 0.0px zero-jump text alignment', () => {
  const { ids } = createDocFixture();

  it('left-aligned string with explicit textRect has exact 0.0px shift at zoom 1/2 and dpr 1/2', () => {
    const palette = createThemePalette('dark');
    for (const zoom of [1, 2]) {
      for (const dpr of [1, 2]) {
        const { host, editor } = createEditorHarness();
        const camera = makeCamera({
          x: 20,
          y: 10,
          zoom,
          viewportWidth: 800,
          viewportHeight: 600,
        });
        const textRect: Rect = { x: 120, y: 100, width: 220, height: 24 };
        editor.open(
          makeEditRequest({
            nodeId: ids.a0,
            rect: textRect,
            textRect,
            initialText: 'hello',
          }),
          { camera, palette, dpr },
        );
        const wrapper = host.children[0];
        if (wrapper === undefined) throw new Error('missing wrapper');
        const tx0 = (textRect.x - camera.x) * zoom;
        const ty0 = (textRect.y - camera.y) * zoom;
        const wrapperLeft = parsePx(wrapper.style.left);
        const wrapperTop = parsePx(wrapper.style.top);
        // border(1) + padLeft(3) -> text origin; border(1) + padTop(0) -> text top.
        expect(wrapperLeft + 1 + 3).toBe(tx0);
        expect(wrapperTop + 1 + 0).toBe(ty0);
        editor.cancel('programmatic');
      }
    }
  });

  it('right-aligned numeric textRect stays pinned at exact tx1 while wrapper grows leftward on extra digits', () => {
    const palette = createThemePalette('dark');
    for (const zoom of [1, 2]) {
      for (const dpr of [1, 2]) {
        const { host, editor, input } = createEditorHarness();
        const camera = makeCamera({
          x: 0,
          y: 0,
          zoom,
          viewportWidth: 800,
          viewportHeight: 600,
        });
        const textRect: Rect = { x: 120, y: 80, width: 50, height: 22 };
        editor.open(
          makeEditRequest({
            nodeId: ids.a0,
            rect: textRect,
            textRect,
            initialText: '42',
            align: 'right',
            numericStep: { step: 1 },
          }),
          { camera, palette, dpr },
        );
        const wrapper = host.children[0];
        if (wrapper === undefined) throw new Error('missing wrapper');
        const tx1 = (textRect.x + textRect.width - camera.x) * zoom;
        const left0 = parsePx(wrapper.style.left);
        const width0 = parsePx(wrapper.style.width);
        // border(1) + padRight(3) inset from wrapper right edge.
        expect(left0 + width0 - 1 - 3).toBe(tx1);

        // Type 10 more digits: width grows, left shrinks, right anchor stays exact.
        input.value = '420123456789';
        input.dispatch('input', {});
        const left1 = parsePx(wrapper.style.left);
        const width1 = parsePx(wrapper.style.width);
        expect(width1).toBeGreaterThan(width0);
        expect(left1).toBeLessThan(left0);
        expect(left1 + width1 - 1 - 3).toBe(tx1);
        // Growth is strictly leftward: right edge unchanged.
        expect(left1 + width1).toBe(left0 + width0);
        editor.cancel('programmatic');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Inline editor vNext: ironclad event firewall & lifecycle
// ---------------------------------------------------------------------------

describe('Inline editor vNext — event firewall & lifecycle', () => {
  const { ids } = createDocFixture();

  it('tags wrapper/error/completion popup and firewalls pointer/mouse/wheel events', () => {
    const { doc, host, editor, input } = createEditorHarness();
    const items = [{ label: 'alpha', insertText: 'A' }];
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        initialText: 'x',
        completions: () => items,
      }),
      { palette: createThemePalette('dark') },
    );
    const wrapper = host.children[0];
    if (wrapper === undefined) throw new Error('missing wrapper');
    const error = editor.errorElement as unknown as FakeElement;
    const popup = editor.completionElement as unknown as FakeElement | null;
    if (popup === null) throw new Error('missing popup');
    expect(wrapper.getAttribute('data-tt-inline-editor')).toBe('true');
    expect(error.getAttribute('data-tt-inline-editor')).toBe('true');
    expect(popup.getAttribute('data-tt-inline-editor')).toBe('true');

    // Border/padding target !== input: stop + prevent + re-focus input.
    for (const type of ['pointerdown', 'mousedown']) {
      input.blur();
      expect(doc.activeElement).not.toBe(input);
      const ev = makePointerEvent(5, 5, { target: wrapper });
      wrapper.dispatch(type, ev);
      expect(ev.stopPropagation).toHaveBeenCalledTimes(1);
      expect(ev.preventDefault).toHaveBeenCalledTimes(1);
      expect(doc.activeElement).toBe(input);
      expect(input.focused).toBe(true);
    }

    for (const type of ['pointerdown', 'mousedown']) {
      const errorEv = makePointerEvent(5, 5, { target: error });
      error.dispatch(type, errorEv);
      expect(errorEv.stopPropagation).toHaveBeenCalledTimes(1);
      expect(errorEv.preventDefault).toHaveBeenCalledTimes(1);

      const popupEv = makePointerEvent(5, 5, { target: popup });
      popup.dispatch(type, popupEv);
      expect(popupEv.stopPropagation).toHaveBeenCalledTimes(1);
      expect(popupEv.preventDefault).toHaveBeenCalledTimes(1);
    }

    // Single-line non-scrollable editor lets wheel events pass through to the canvas.
    const wheelSingle = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
    wrapper.dispatch('wheel', wheelSingle);
    expect(wheelSingle.stopPropagation).not.toHaveBeenCalled();
    expect(wheelSingle.preventDefault).not.toHaveBeenCalled();

    // Multiline editor consumes wheel events so internal scrolling works.
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        initialText: 'line1',
        multiline: true,
      }),
      { palette: createThemePalette('dark') },
    );
    const wheelMulti = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
    wrapper.dispatch('wheel', wheelMulti);
    expect(wheelMulti.stopPropagation).toHaveBeenCalledTimes(1);

    editor.cancel('programmatic');
    const wheelClosed = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
    wrapper.dispatch('wheel', wheelClosed);
    expect(wheelClosed.stopPropagation).not.toHaveBeenCalled();
  });

  it('cancels via input keydown, wrapper keydown, and FocusStack dispatchKey after a blocked Enter', () => {
    for (const route of ['input', 'wrapper', 'focusStack'] as const) {
      const { host, focusStack, editor, input } = createEditorHarness();
      const onCancel = vi.fn();
      const onCommit = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: ids.a0,
          initialText: 'bad',
          validate: () => 'Invalid',
          onCancel,
          onCommit,
        }),
      );
      expect(editor.isOpen).toBe(true);

      // Invalid Enter is blocked and keeps the session open.
      const enter = makeKeyEvent('Enter');
      input.dispatch('keydown', enter);
      expect(enter.preventDefault).toHaveBeenCalledTimes(1);
      expect(onCommit).not.toHaveBeenCalled();
      expect(editor.isOpen).toBe(true);

      if (route === 'input') {
        const esc = makeKeyEvent('Escape');
        input.dispatch('keydown', esc);
        expect(esc.preventDefault).toHaveBeenCalledTimes(1);
        expect(esc.stopPropagation).toHaveBeenCalledTimes(1);
      } else if (route === 'wrapper') {
        const wrapper = host.children[0];
        if (wrapper === undefined) throw new Error('missing wrapper');
        const esc = makeKeyEvent('Escape');
        wrapper.dispatch('keydown', esc);
        expect(esc.preventDefault).toHaveBeenCalledTimes(1);
        expect(esc.stopPropagation).toHaveBeenCalledTimes(1);
      } else {
        expect(focusStack.dispatchKey({ key: 'Escape' })).toBe(true);
      }

      expect(editor.isOpen).toBe(false);
      expect(onCommit).not.toHaveBeenCalled();
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(focusStack.size).toBe(1);
      expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
      expect(host.focused).toBe(true);
    }
  });

  it('commit restores focus to host only for keyboard reason, never for blur/programmatic', () => {
    const { doc, host, editor, input } = createEditorHarness();
    const palette = createThemePalette('dark');
    const onCommit = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        initialText: 'ok',
        onCommit,
      }),
      { palette },
    );
    expect(doc.activeElement).toBe(input);
    expect(editor.commit('keyboard')).toBe(true);
    expect(onCommit).toHaveBeenLastCalledWith('ok');
    expect(host.focused).toBe(true);
    expect(doc.activeElement).toBe(host);
    host.blur();

    for (const reason of ['blur', 'programmatic'] as const) {
      const committed = vi.fn();
      editor.open(
        makeEditRequest({
          nodeId: ids.a0,
          initialText: 'ok',
          onCommit: committed,
        }),
        { palette },
      );
      expect(doc.activeElement).toBe(input);
      const other = doc.createElement('div');
      other.focus();
      expect(doc.activeElement).toBe(other);
      expect(editor.commit(reason)).toBe(true);
      expect(committed).toHaveBeenCalledWith('ok');
      expect(other.focused).toBe(true);
      expect(doc.activeElement).toBe(other);
      expect(host.focused).toBe(false);
    }
  });

  it('blur-on-invalid auto-cancels, pops InlineEdit layer, calls onCancel/onInvalidBlur and does not refocus host', () => {
    const rootInvalidBlur = vi.fn();
    const { doc, host, focusStack, editor, input } = createEditorHarness({
      onInvalidBlur: rootInvalidBlur,
    });
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onInvalidBlur = vi.fn();
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        initialText: 'bad',
        validate: (value) => (value === 'good' ? null : 'Invalid value'),
        onCommit,
        onCancel,
        onInvalidBlur,
      }),
      { palette: createThemePalette('dark') },
    );
    expect(focusStack.size).toBe(2);
    expect(focusStack.frames.map((frame) => frame.layer)).toEqual([
      FocusLayer.CanvasNav,
      FocusLayer.InlineEdit,
    ]);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.InlineEdit);

    input.dispatch('blur', {});
    expect(editor.isOpen).toBe(false);
    expect(editor.validationError).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onInvalidBlur).toHaveBeenCalledTimes(1);
    expect(onInvalidBlur).toHaveBeenLastCalledWith('Invalid value');
    expect(rootInvalidBlur).toHaveBeenCalledTimes(1);
    expect(rootInvalidBlur).toHaveBeenLastCalledWith('Invalid value');
    expect(focusStack.size).toBe(1);
    expect(focusStack.activeLayer.peek()).toBe(FocusLayer.CanvasNav);
    expect(host.focused).toBe(false);
    expect(doc.activeElement).not.toBe(host);
  });

  it('hides portaled error and completion popup when anchor moves offscreen and restores them onscreen', () => {
    const { doc, host, editor } = createEditorHarness();
    const portalRoot = doc.createElement('div');
    portalRoot.rect = { x: 0, y: 0, width: 400, height: 300 };
    const camera = makeCamera({
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 400,
      viewportHeight: 300,
    });
    editor.open(
      makeEditRequest({
        nodeId: ids.a0,
        rect: { x: 50, y: 50, width: 120, height: 20 },
        initialText: '',
        validate: () => 'Err',
        completions: () => [{ label: 'alpha', insertText: 'A' }],
        portalRoot: portalRoot as unknown as HTMLElement,
      }),
      { camera },
    );
    const wrapper = host.children[0];
    if (wrapper === undefined) throw new Error('missing wrapper');
    const error = editor.errorElement as unknown as FakeElement;
    const popup = editor.completionElement as unknown as FakeElement | null;
    if (popup === null) throw new Error('missing popup');
    expect(wrapper.style.display).toBe('block');
    expect(error.parentNode).toBe(portalRoot);
    expect(popup.parentNode).toBe(portalRoot);
    expect(error.style.display).toBe('block');
    expect(popup.style.display).toBe('block');

    // Move anchor fully offscreen to the left; wrapper stays hidden? overlays hide.
    editor.reposition({ x: -300, y: 50, width: 120, height: 20 }, camera);
    expect(error.style.display).toBe('none');
    expect(popup.style.display).toBe('none');

    // Scroll back onscreen -> both overlays restore.
    editor.reposition({ x: 50, y: 50, width: 120, height: 20 }, camera);
    expect(error.style.display).toBe('block');
    expect(popup.style.display).toBe('block');
    editor.cancel('programmatic');
  });
});

// ---------------------------------------------------------------------------
// 8. vNext handle collision, clear interior & vertical-flow suppression
// ---------------------------------------------------------------------------

describe('vNext handles — dead-zone, clear interior & vertical-flow suppression', () => {
  const { reader, ids } = createDocFixture();

  function scalableRange(rect: Rect): OverlayRangeVisual {
    const layout = new TestLayout();
    layout.addBox(makeBox(ids.arr1, rect, { scalableRight: true }));
    const range = computeRangeVisual(
      {
        type: 'nodes',
        anchorId: ids.arr1,
        focusId: ids.arr1,
        nodeIds: [ids.arr1],
      },
      layout,
      reader,
      true,
    );
    if (range === null) throw new Error('expected range');
    return range;
  }

  it('keeps the exact 5px dead-zone [right+3, right+8] at screen zoom 1, 0.5 and 2.0', () => {
    const range = scalableRange({ x: 100, y: 50, width: 200, height: 100 });
    for (const zoom of [1, 0.5, 2]) {
      const camera = makeCamera({
        x: 10,
        y: 20,
        zoom,
        viewportWidth: 800,
        viewportHeight: 600,
      });
      const screenRight = (100 + 200 - camera.x) * zoom;
      const screenCy = (50 + 100 / 2 - camera.y) * zoom;
      const hitAt = (screenX: number): HandleGeometry | null =>
        hitTestHandles(
          screenX / zoom + camera.x,
          screenCy / zoom + camera.y,
          range,
          camera,
        );

      expect(hitAt(screenRight - 1)?.kind).toBe('edge-right');
      expect(hitAt(screenRight + 3)?.kind).toBe('edge-right');
      expect(hitAt(screenRight + 3.001)).toBeNull();
      expect(hitAt(screenRight + 5.5)).toBeNull();
      expect(hitAt(screenRight + 7.999)).toBeNull();
      expect(hitAt(screenRight + 8)?.kind).toBe('scaler-right');
      expect(hitAt(screenRight + 9)?.kind).toBe('scaler-right');
    }
  });

  it('retains a 16px clear interior on an 18px-tall node with zero edge interference', () => {
    const top = 50;
    const bottom = 68;
    const range = scalableRange({ x: 100, y: top, width: 200, height: 18 });
    const edgeTop = handleOf(range, 'edge-top');
    const edgeBottom = handleOf(range, 'edge-bottom');
    expect(edgeTop.hitRect.y + edgeTop.hitRect.height).toBe(top + 1);
    expect(edgeBottom.hitRect.y).toBe(bottom - 1);
    const clearSpan =
      edgeBottom.hitRect.y - (edgeTop.hitRect.y + edgeTop.hitRect.height);
    expect(clearSpan).toBe(16);
    expect(clearSpan).toBe(bottom - 1 - (top + 1));

    const cx = 200;
    expect(hitTestHandles(cx, top - 1, range)?.kind).toBe('edge-top');
    expect(hitTestHandles(cx, bottom + 1, range)?.kind).toBe('edge-bottom');
    // Every point strictly inside [top + 1, bottom - 1] is clear.
    for (let step = 1; step < 16; step += 1) {
      expect(hitTestHandles(cx, top + 1 + step, range)).toBeNull();
    }
    expect(hitTestHandles(cx, top + 1.001, range)).toBeNull();
    expect(hitTestHandles(cx, bottom - 1.001, range)).toBeNull();
  });

  it('suppresses side edges for vertical-flow parents and keeps them for multi-col matrix & inline-flow', () => {
    const cases: Array<{
      readonly name: string;
      readonly parentId: NodeId;
      readonly container: ContainerKind;
      readonly columns?: number;
      readonly suppress: boolean;
    }> = [
      { name: 'kv-grid', parentId: ids.kv, container: 'kv-grid', suppress: true },
      { name: 'stack', parentId: ids.arr2, container: 'stack', suppress: true },
      { name: 'data-table', parentId: ids.table, container: 'data-table', suppress: true },
      {
        name: 'matrix-grid cols=1',
        parentId: ids.matrix,
        container: 'matrix-grid',
        columns: 1,
        suppress: true,
      },
      {
        name: 'matrix-grid cols=3',
        parentId: ids.matrix,
        container: 'matrix-grid',
        columns: 3,
        suppress: false,
      },
      {
        name: 'inline-flow',
        parentId: ids.arr1,
        container: 'inline-flow',
        suppress: false,
      },
    ];
    for (const entry of cases) {
      const layout = new TestLayout();
      layout.addBox(
        makeBox(entry.parentId, { x: 0, y: 0, width: 200, height: 100 }, {
          container: entry.container,
          ...(entry.columns !== undefined ? { columns: entry.columns } : {}),
        }),
      );
      layout.addBox(
        makeBox(
          ids.a0,
          { x: 10, y: 10, width: 80, height: 20 },
          { parentId: entry.parentId },
        ),
      );
      const range = computeRangeVisual(
        {
          type: 'nodes',
          anchorId: ids.a0,
          focusId: ids.a0,
          nodeIds: [ids.a0],
        },
        layout,
        reader,
        true,
      );
      if (range === null) throw new Error(`expected range for ${entry.name}`);
      const kinds = range.handles.map((handle) => handle.kind);
      expect(kinds.includes('edge-left'), entry.name).toBe(!entry.suppress);
      expect(kinds.includes('edge-right'), entry.name).toBe(!entry.suppress);
      expect(kinds.includes('edge-top'), entry.name).toBe(true);
      expect(kinds.includes('edge-bottom'), entry.name).toBe(true);
      expect(range.handles).toHaveLength(entry.suppress ? 6 : 8);
    }
  });
});

// ---------------------------------------------------------------------------
// 9. PointerController vNext: firewall, editing bypass, pan cursor & two-stage armed click
// ---------------------------------------------------------------------------

describe('PointerController vNext — firewall, editing bypass, pan & two-stage armed click', () => {
  const { reader, ids } = createDocFixture();

  afterEach(() => {
    vi.useRealTimers();
  });

  function controllerWithScalable() {
    const layout = new TestLayout();
    const rect: Rect = { x: 100, y: 50, width: 200, height: 100 };
    layout.addBox(makeBox(ids.arr1, rect, { scalableRight: true }));
    const selection: NodeSelection = {
      type: 'nodes',
      anchorId: ids.arr1,
      focusId: ids.arr1,
      nodeIds: [ids.arr1],
    };
    const range = computeRangeVisual(selection, layout, reader, true);
    if (range === null) throw new Error('expected range');
    return { layout, selection, scaler: handleOf(range, 'scaler-right') };
  }

  it('ignores events originating inside inline editor, scrollbar and widget-control roots', () => {
    const layout = new TestLayout();
    const rect: Rect = { x: 20, y: 20, width: 100, height: 24 };
    layout.addBox(makeBox(ids.a0, rect));
    layout.addHit(rect, nodeHit(ids.a0, rect));
    const h = createControllerHarness({ reader, layout });
    const doc = h.host.ownerDocument;
    const point = centerOf(rect);

    for (const attr of [
      'data-tt-inline-editor',
      'data-tt-scrollbar',
      'data-tt-widget-control',
    ]) {
      const root = doc.createElement('div');
      root.setAttribute(attr, 'true');
      const child = doc.createElement('span');
      root.appendChild(child);

      h.host.style.cursor = 'grab';
      h.host.dispatch(
        'pointermove',
        makePointerEvent(point.x, point.y, { target: child }),
      );
      expect(h.host.style.cursor).toBe('grab');
      expect(h.controller.hoveredHandle).toBeNull();

      h.host.dispatch(
        'pointerdown',
        makePointerEvent(point.x, point.y, { target: child }),
      );
      expect(h.controller.mode).toBe('idle');
      expect(h.spies.onSelectionChange).not.toHaveBeenCalled();

      const menu = makePointerEvent(point.x, point.y, {
        button: 2,
        target: child,
      });
      h.host.dispatch('contextmenu', menu);
      expect(menu.preventDefault).not.toHaveBeenCalled();
      expect(h.spies.onContextMenu).not.toHaveBeenCalled();

      h.host.dispatch(
        'dblclick',
        makePointerEvent(point.x, point.y, { target: child }),
      );
      expect(h.spies.onDoubleClick).not.toHaveBeenCalled();
    }
  });

  it('skips handle hit-testing while isEditing returns true', () => {
    const { layout, selection, scaler } = controllerWithScalable();
    const point = centerOf(scaler.rect);
    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: selection,
      isEditing: () => true,
    });

    h.host.dispatch('pointermove', makePointerEvent(point.x, point.y));
    expect(h.controller.hoveredHandle).toBeNull();
    expect(h.host.style.cursor).toBe('default');
    expect(h.spies.onHoverHandleChange).not.toHaveBeenCalled();

    h.host.dispatch('pointerdown', makePointerEvent(point.x, point.y));
    expect(h.controller.activeHandle).toBeNull();
    expect(h.controller.mode).toBe('pressing');
    h.host.dispatch('pointerup', makePointerEvent(point.x, point.y));
    expect(h.controller.mode).toBe('idle');
    expect(h.spies.onColumnScale).not.toHaveBeenCalled();

    h.host.dispatch(
      'contextmenu',
      makePointerEvent(point.x, point.y, { button: 2 }),
    );
    expect(h.spies.onContextMenu).toHaveBeenLastCalledWith(point.x, point.y, {
      kind: 'none',
    });
  });

  it('preserves the grabbing pan cursor across pointermove and pointerleave via explicit isPanning', () => {
    const { layout, selection, scaler } = controllerWithScalable();
    const point = centerOf(scaler.rect);
    const h = createControllerHarness({
      reader,
      layout,
      initialSelection: selection,
      isPanning: () => true,
    });
    h.host.style.cursor = 'grabbing';
    h.host.dispatch('pointermove', makePointerEvent(point.x, point.y));
    expect(h.host.style.cursor).toBe('grabbing');
    expect(h.controller.hoveredHandle).toBeNull();
    expect(h.spies.onHoverHandleChange).not.toHaveBeenCalled();

    h.host.dispatch('pointerleave', {});
    expect(h.host.style.cursor).toBe('grabbing');
    expect(h.controller.hoveredHandle).toBeNull();
  });

  it('two-stage wasArmedOnDown / onArmedClick fires once for focused sole-selected click and suppresses dblclick', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const layout = new TestLayout();
    const rectA: Rect = { x: 20, y: 20, width: 100, height: 24 };
    const rectB: Rect = { x: 20, y: 60, width: 100, height: 24 };
    layout.addBox(makeBox(ids.a0, rectA));
    layout.addBox(makeBox(ids.a1, rectB));
    const targetA = nodeHit(ids.a0, rectA);
    const targetB = nodeHit(ids.a1, rectB);
    layout.addHit(rectA, targetA);
    layout.addHit(rectB, targetB);
    const selectedA: NodeSelection = {
      type: 'nodes',
      anchorId: ids.a0,
      focusId: ids.a0,
      nodeIds: [ids.a0],
    };
    const pointA = centerOf(rectA);
    const pointB = centerOf(rectB);

    // 1. Unfocused host clicking already-selected node -> not armed.
    {
      const h = createControllerHarness({
        reader,
        layout,
        initialSelection: selectedA,
      });
      h.host.dispatch('pointerdown', makePointerEvent(pointA.x, pointA.y));
      h.host.dispatch('pointerup', makePointerEvent(pointA.x, pointA.y));
      expect(h.spies.onArmedClick).not.toHaveBeenCalled();
      h.controller.dispose();
    }

    // 2. Focused host clicking an unselected node -> selects, not armed.
    {
      const h = createControllerHarness({
        reader,
        layout,
        initialSelection: selectedA,
      });
      h.host.focus();
      h.host.dispatch('pointerdown', makePointerEvent(pointB.x, pointB.y));
      expect(h.spies.onSelectionChange).toHaveBeenCalledTimes(1);
      expect(h.spies.onArmedClick).not.toHaveBeenCalled();
      h.host.dispatch('pointerup', makePointerEvent(pointB.x, pointB.y));
      expect(h.spies.onArmedClick).not.toHaveBeenCalled();
      h.controller.dispose();
    }

    // 3. Focused host clicking already sole-selected node (non-drag) -> armed
    //    fires once on pointerup, trailing native dblclick suppressed.
    {
      vi.setSystemTime(2000);
      const h = createControllerHarness({
        reader,
        layout,
        initialSelection: selectedA,
      });
      h.host.focus();
      h.host.dispatch('pointerdown', makePointerEvent(pointA.x, pointA.y));
      expect(h.spies.onArmedClick).not.toHaveBeenCalled();
      h.host.dispatch('pointerup', makePointerEvent(pointA.x, pointA.y));
      expect(h.spies.onArmedClick).toHaveBeenCalledTimes(1);
      expect(h.spies.onArmedClick).toHaveBeenLastCalledWith(targetA);

      vi.setSystemTime(2100);
      h.host.dispatch('dblclick', makePointerEvent(pointA.x, pointA.y));
      expect(h.spies.onDoubleClick).not.toHaveBeenCalled();
      expect(h.spies.onArmedClick).toHaveBeenCalledTimes(1);
      h.controller.dispose();
    }

    // 4. Focused host dragging from already sole-selected node -> not armed.
    {
      vi.setSystemTime(3000);
      const h = createControllerHarness({
        reader,
        layout,
        initialSelection: selectedA,
      });
      h.host.focus();
      h.host.dispatch('pointerdown', makePointerEvent(pointA.x, pointA.y));
      h.host.dispatch(
        'pointermove',
        makePointerEvent(pointA.x + 30, pointA.y),
      );
      expect(h.controller.mode).toBe('dragging-select');
      h.host.dispatch(
        'pointerup',
        makePointerEvent(pointA.x + 30, pointA.y),
      );
      expect(h.spies.onArmedClick).not.toHaveBeenCalled();
      h.controller.dispose();
    }
    expect(targetB).toBeDefined();
  });
});
