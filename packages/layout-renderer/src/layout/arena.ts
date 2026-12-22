import { NONE_ID, NodeKind, TraitBit } from '@typetree/core';
import type { DocReader, DocStore, NodeId } from '@typetree/core';
import type {
  CommentPlacement,
  CustomPainter,
  DescribeParentSlot,
  DomSlotDescriptor,
  FrameCamera,
  HitTarget,
  LayoutCommentBox,
  LayoutNodeBox,
  LayoutReader,
  NearestNodeHitOptions,
  NodeCommentDescriptor,
  NodeDescriber,
  PrimitiveDescriptor,
  Rect,
  Size,
  StickyFrameState,
} from '../contracts.js';
import {
  computeVirtualStickyY,
  layoutDataTable,
  layoutInlineFlow,
  layoutKvGrid,
  layoutMatrixGrid,
  layoutStack,
  translateDataTableLayout,
  type DataTableLayoutResult,
  type KvGridResult,
  type KvPairInput,
  type LayoutChildInput,
  type MatrixGridResult,
} from './containers.js';
import {
  hitTestLayout,
  hitTestNearestNode as hitTestNearestNodeImpl,
  pointInRect,
} from './hit-test.js';
import { solveStickyLayout, type StickySolverConfig } from './sticky-solver.js';
import {
  CELL_PAD_X,
  COLLAPSED_PREVIEW_GAP,
  COLLAPSED_PREVIEW_MAX_WIDTH,
  COMMENT_LEADING_MAX_WIDTH,
  COMMENT_LEADING_PAD_LEFT,
  COMMENT_LEADING_PAD_RIGHT,
  COMMENT_LEADING_PAD_Y,
  COMMENT_MIN_WRAP_WIDTH,
  COMMENT_TRAILING_GAP,
  COMMENT_TRAILING_MAX_WIDTH,
  COMMENT_TRAILING_PAD_RIGHT,
  DECOR_FOLD_GUTTER,
  MICRO_GUTTER,
  MIN_PLACEHOLDER_HEIGHT,
  MIN_PLACEHOLDER_WIDTH,
  TextMeasurer,
  getDecorInsets,
  measureCommentText,
  truncateTextToWidth,
  type DecorInsets,
  type MeasuredComment,
  type TextMetrics,
} from './measure.js';

function computeBadgeExtraW(
  descriptor: PrimitiveDescriptor,
  measurer: TextMeasurer,
): number {
  if (descriptor.badgeText === undefined || descriptor.badgeText.length === 0) {
    return 0;
  }
  const badgeFontPx = Math.max(9, measurer.fontSize - 2);
  const fontRatio = badgeFontPx / Math.max(1, measurer.fontSize);
  const badgeTextW = Math.ceil(
    measurer.measureLineWidth(descriptor.badgeText, true) * fontRatio,
  );
  const pillW = badgeTextW + CELL_PAD_X * 2;
  const arrowBreathGap =
    descriptor.showArrow === true || descriptor.decor === 'arrow' ? 4 : 0;
  return pillW + 4 + arrowBreathGap;
}

function commentsEquivalent(
  a: NodeCommentDescriptor | undefined,
  b: NodeCommentDescriptor | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.text === b.text &&
    a.raw === b.raw &&
    a.prefix === b.prefix &&
    a.suffix === b.suffix &&
    a.style === b.style &&
    a.editable === b.editable &&
    a.ownerNodeId === b.ownerNodeId &&
    a.expanded === b.expanded
  );
}

function descriptorsEquivalent(
  a: PrimitiveDescriptor,
  b: PrimitiveDescriptor,
): boolean {
  if (a === b) return true;
  if (
    a.nodeId !== b.nodeId ||
    a.surface !== b.surface ||
    a.decor !== b.decor ||
    a.hue !== b.hue ||
    a.container !== b.container ||
    a.columns !== b.columns ||
    a.text !== b.text ||
    a.multiline !== b.multiline ||
    a.wrappable !== b.wrappable ||
    a.align !== b.align ||
    a.mono !== b.mono ||
    a.placeholderText !== b.placeholderText ||
    a.tagText !== b.tagText ||
    a.stickyHeader !== b.stickyHeader ||
    a.showArrow !== b.showArrow ||
    a.editable !== b.editable ||
    a.scalableRight !== b.scalableRight ||
    a.tableMeta !== b.tableMeta ||
    a.customPainterId !== b.customPainterId ||
    a.domSlotId !== b.domSlotId ||
    a.badgeText !== b.badgeText ||
    a.diagnosticSeverity !== b.diagnosticSeverity ||
    a.collapsible !== b.collapsible ||
    a.collapsed !== b.collapsed ||
    a.collapsedSummary !== b.collapsedSummary ||
    a.collapsedPreview !== b.collapsedPreview ||
    a.booleanPill !== b.booleanPill ||
    a.stickyTitle !== b.stickyTitle ||
    a.stickySummary !== b.stickySummary
  ) {
    return false;
  }
  if (a.children !== b.children) {
    if (a.children === undefined || b.children === undefined) return false;
    if (a.children.length !== b.children.length) return false;
    for (let i = 0; i < a.children.length; i++) {
      if (a.children[i] !== b.children[i]) return false;
    }
  }
  return (
    commentsEquivalent(a.leadingComment, b.leadingComment) &&
    commentsEquivalent(a.trailingComment, b.trailingComment) &&
    commentsEquivalent(a.danglingComment, b.danglingComment)
  );
}

export const MIN_WRAP_LEAF_WIDTH = 140;

export interface LayoutOptions {
  readonly rootId?: NodeId; // default reader.rootId
  readonly store?: DocStore; // forwarded to describer(reader, nodeId, store)
  readonly measurer?: TextMeasurer;
  readonly customPainters?: ReadonlyMap<string, CustomPainter>;
  readonly domSlots?: ReadonlyMap<string, DomSlotDescriptor>;
  readonly padding?: number; // outer canvas padding around root, default 8
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly wrapStrings?: boolean;
  readonly layoutCacheKey?: string;
}

export type LayoutArenaOptions = LayoutOptions;

export interface ContainerGridLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface KvLayoutMeta {
  readonly rowTops: readonly number[];
  readonly rowBottoms: readonly number[];
  readonly rowGroupTops: readonly number[];
  readonly rowGroupBottoms: readonly number[];
}

export interface StackLayoutMeta {
  readonly rowGroupTops: readonly number[];
  readonly rowGroupBottoms: readonly number[];
}

export interface MatrixLayoutMeta {
  readonly cols: number;
  readonly rowY: readonly number[];
  readonly rowHeights: readonly number[];
  readonly colX: readonly number[];
  readonly colWidths: readonly number[];
  readonly rowGroupTops?: readonly number[];
  readonly rowGroupBottoms?: readonly number[];
}

export interface LayoutNodeExtras {
  readonly text?: string;
  readonly textRect?: Rect;
  readonly textMetrics?: TextMetrics;
  readonly lastLineEndX?: number;
  readonly lastLineBaselineY?: number;
  readonly isKvKey?: boolean;
  readonly kvRowTop?: number;
  readonly kvRowBottom?: number;
  readonly kvLabelHeight?: number;
  readonly isEmptyContainer?: boolean;
  readonly decorInsets: DecorInsets;
  readonly customPainter?: CustomPainter;
  readonly customPainterId?: string;
  readonly domSlot?: DomSlotDescriptor;
  readonly domSlotId?: string;
  readonly matrixMeta?: MatrixLayoutMeta;
  readonly kvMeta?: KvLayoutMeta;
  readonly stackMeta?: StackLayoutMeta;
  readonly rowGroupTops?: readonly number[];
  readonly rowGroupBottoms?: readonly number[];
  readonly commentDogEar?: boolean;
  readonly foldRect?: Rect;
  readonly isCollapsed?: boolean;
  readonly collapsedPreview?: string;
}

interface LocalCommentPlace {
  readonly ownerNodeId: NodeId;
  readonly placement: CommentPlacement;
  readonly visualMode: 'strip' | 'inline';
  readonly descriptor: NodeCommentDescriptor;
  readonly measured: MeasuredComment;
  readonly rect: Rect;
}

interface LocalChildPlace {
  readonly nodeId: NodeId;
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly forcedWidth?: number;
  readonly forcedHeight?: number;
  readonly kv?: {
    readonly rowTop: number;
    readonly rowBottom: number;
    readonly labelHeight: number;
  };
  readonly dogEar?: boolean;
}

interface LocalGridLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

interface LocalMatrixMeta {
  readonly cols: number;
  readonly rowY: readonly number[];
  readonly rowHeights: readonly number[];
  readonly colX: readonly number[];
  readonly colWidths: readonly number[];
  readonly rowGroupTops?: readonly number[];
  readonly rowGroupBottoms?: readonly number[];
}

interface CommentLayout {
  readonly width: number;
  readonly height: number;
  readonly childPlaces: readonly LocalChildPlace[];
  readonly commentPlaces: readonly LocalCommentPlace[];
  readonly gridLines?: readonly LocalGridLine[];
  readonly matrixMetaLocal?: LocalMatrixMeta;
  readonly kvMetaLocal?: KvLayoutMeta;
  readonly stackMetaLocal?: StackLayoutMeta;
}

const EMPTY_COMMENT_BOXES: readonly LayoutCommentBox[] = [];

function commentBoxTextRect(
  rect: Rect,
  visualMode: 'strip' | 'inline',
  measured: MeasuredComment,
): Rect {
  if (visualMode === 'strip') {
    const contentW = Math.max(
      0,
      measured.width - COMMENT_LEADING_PAD_LEFT - COMMENT_LEADING_PAD_RIGHT,
    );
    const availW = Math.max(
      0,
      rect.width - COMMENT_LEADING_PAD_LEFT - COMMENT_LEADING_PAD_RIGHT,
    );
    return {
      x: rect.x + COMMENT_LEADING_PAD_LEFT,
      y: rect.y + COMMENT_LEADING_PAD_Y,
      width: Math.min(availW, contentW),
      height: Math.max(0, rect.height - COMMENT_LEADING_PAD_Y * 2),
    };
  }
  const contentW = Math.max(0, measured.width - COMMENT_TRAILING_PAD_RIGHT);
  const availW = Math.max(0, rect.width - COMMENT_TRAILING_PAD_RIGHT);
  return {
    x: rect.x,
    y: rect.y,
    width: Math.min(availW, contentW),
    height: rect.height,
  };
}

function unionRectsForOuter(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    const right = r.x + r.width;
    const bottom = r.y + r.height;
    if (right > maxX) maxX = right;
    if (bottom > maxY) maxY = bottom;
  }
  if (!Number.isFinite(minX)) return undefined;
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

type NodeLayoutKind =
  | 'leaf'
  | 'empty'
  | 'dom-slot'
  | 'custom'
  | 'kv'
  | 'matrix'
  | 'table'
  | 'flow'
  | 'stack'
  | 'collapsed';

interface ContainerPlacement {
  readonly index: number;
  readonly rect: Rect;
}

interface KvPlacementOverride {
  readonly kvRowTop: number;
  readonly kvRowBottom: number;
  readonly kvLabelHeight: number;
}

interface MeasureNode {
  readonly nodeId: NodeId;
  readonly descriptor: PrimitiveDescriptor;
  readonly size: Size;
  readonly decorInsets: DecorInsets;
  readonly layout: NodeLayoutKind;
  readonly padLeft: number;
  readonly padRight: number;
  readonly badgeExtraW: number;
  readonly text?: string;
  readonly textMetrics?: TextMetrics;
  readonly isEmptyContainer?: boolean;
  readonly isCollapsed?: boolean;
  readonly isCollapsible?: boolean;
  readonly collapsedPreview?: string;
  readonly isCycle?: boolean;
  readonly customPainter?: CustomPainter;
  readonly domSlot?: DomSlotDescriptor;
  readonly childIds?: readonly NodeId[];
  readonly measuredChildren?: readonly MeasureNode[];
  readonly kvResult?: KvGridResult;
  readonly matrixResult?: MatrixGridResult;
  readonly tableResult?: DataTableLayoutResult;
  readonly placements?: readonly ContainerPlacement[];
  readonly commentLayout?: CommentLayout;
  readonly danglingPlace?: LocalCommentPlace;
  readonly measureMaxW?: number;
}

const EMPTY_NODE_IDS: readonly NodeId[] = [];
const EMPTY_GRID_LINES: readonly ContainerGridLine[] = [];

function sanitizeMeasuredExtent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function clampPositiveInt(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.ceil(value));
}

function toChildInputs(children: readonly MeasureNode[]): LayoutChildInput[] {
  return children.map((child) => ({
    nodeId: child.nodeId,
    size: child.size,
    isError:
      child.descriptor.surface === 'error' ||
      child.descriptor.diagnosticSeverity === 'error',
  }));
}

export class LayoutArena implements LayoutReader {
  private _nodeBoxes = new Map<NodeId, LayoutNodeBox>();
  private _orderedBoxes: LayoutNodeBox[] = [];
  private _childrenMap = new Map<NodeId, readonly NodeId[]>();
  private _nodeMeta = new Map<NodeId, LayoutNodeExtras>();
  private _tables = new Map<NodeId, DataTableLayoutResult>();
  private _tableList: DataTableLayoutResult[] = [];
  private _gridLinesMap = new Map<NodeId, readonly ContainerGridLine[]>();
  private _rootId: NodeId = NONE_ID;
  private _contentSize: Size = { width: 0, height: 0 };
  private _measurer: TextMeasurer;
  private _reader: DocReader | undefined;
  private _stickyConfig: StickySolverConfig | undefined = undefined;
  private _rootComments: readonly LayoutCommentBox[] = EMPTY_COMMENT_BOXES;
  private _commentBoxesByKey = new Map<string, LayoutCommentBox>();
  private _commentBoxesByOwner = new Map<NodeId, LayoutCommentBox[]>();
  private _commentBoxesByContainer = new Map<NodeId, LayoutCommentBox[]>();
  private _allCommentBoxes: readonly LayoutCommentBox[] = EMPTY_COMMENT_BOXES;
  private _outerExtraRects = new Map<NodeId, Rect[]>();
  private _customPainters: ReadonlyMap<string, CustomPainter> | undefined;
  private _domSlots: ReadonlyMap<string, DomSlotDescriptor> | undefined;
  private _leafMeasureMaxW = new Map<NodeId, number | undefined>();
  private _orderedIndexById = new Map<NodeId, number>();
  private _lastComputeMeta: {
    readonly store: DocStore | undefined;
    readonly tape: Uint32Array;
    readonly sourceBytes: Uint8Array;
    readonly rootId: NodeId;
    readonly cacheKey: string;
    readonly measurerFontSize: number;
    readonly measurerLineHeight: number;
    readonly padding: number;
    readonly maxWidth: number | undefined;
    readonly maxHeight: number | undefined;
    readonly wrapStrings: boolean | undefined;
    readonly customPainters: ReadonlyMap<string, CustomPainter> | undefined;
    readonly domSlots: ReadonlyMap<string, DomSlotDescriptor> | undefined;
    readonly rev: number;
    readonly lastIncrementalHit: boolean;
  } | null = null;

  constructor(measurer?: TextMeasurer) {
    this._measurer = measurer ?? new TextMeasurer();
  }

  get lastComputeWasIncremental(): boolean {
    return this._lastComputeMeta?.lastIncrementalHit ?? false;
  }

  setCustomPainters(
    painters: ReadonlyMap<string, CustomPainter> | undefined,
  ): void {
    this._customPainters = painters;
  }

  setDomSlots(
    slots: ReadonlyMap<string, DomSlotDescriptor> | undefined,
  ): void {
    this._domSlots = slots;
  }

  setStickyConfig(config: StickySolverConfig | undefined): void {
    this._stickyConfig = config;
  }

  getStickyConfig(): StickySolverConfig | undefined {
    return this._stickyConfig;
  }

  private _tryIncrementalCompute(
    reader: DocReader,
    describer: NodeDescriber,
    store: DocStore | undefined,
    measurer: TextMeasurer,
    rootId: NodeId,
    cacheKey: string,
    meta: NonNullable<LayoutArena['_lastComputeMeta']>,
    padding: number,
    maxWidthOption: number | undefined,
    maxHeightOption: number | undefined,
    wrapStringsOption: boolean | undefined,
    customPainters: ReadonlyMap<string, CustomPainter> | undefined,
    domSlots: ReadonlyMap<string, DomSlotDescriptor> | undefined,
  ): boolean {
    if (
      meta.store !== store ||
      meta.tape !== reader.baseTape ||
      meta.sourceBytes !== reader.sourceBytes ||
      meta.cacheKey !== cacheKey ||
      meta.rootId !== rootId ||
      meta.padding !== padding ||
      meta.maxWidth !== maxWidthOption ||
      meta.maxHeight !== maxHeightOption ||
      meta.wrapStrings !== wrapStringsOption ||
      meta.measurerFontSize !== measurer.fontSize ||
      meta.measurerLineHeight !== measurer.lineHeight ||
      meta.customPainters !== customPainters ||
      meta.domSlots !== domSlots
    ) {
      return false;
    }
    // Table cells are not first-class node boxes; fall back to full layout.
    if (this._tableList.length > 0 || this._tables.size > 0) return false;
    if (this._nodeBoxes.size === 0) return false;

    const structureWords = reader.overlay.structureDirty.words;
    for (let i = 0; i < structureWords.length; i++) {
      if (structureWords[i] !== 0) return false;
    }

    const dirtyWords = reader.overlay.dirty.words;
    const dirtyIds: NodeId[] = [];
    for (let wi = 0; wi < dirtyWords.length; wi++) {
      let word = dirtyWords[wi]!;
      while (word !== 0) {
        const lsb = word & -word;
        const bitIndex = 31 - Math.clz32(lsb);
        dirtyIds.push((wi << 5) + bitIndex);
        if (dirtyIds.length > 32) return false;
        word = (word & (word - 1)) >>> 0;
      }
    }

    if (dirtyIds.length === 0) {
      if (reader.rev !== meta.rev) return false;
      this._reader = reader;
      this._lastComputeMeta = {
        ...meta,
        store,
        tape: reader.baseTape,
        sourceBytes: reader.sourceBytes,
        rev: reader.rev,
        lastIncrementalHit: true,
      };
      return true;
    }

    interface PendingLeafUpdate {
      readonly nodeId: NodeId;
      readonly prevBox: LayoutNodeBox;
      readonly nextDesc: PrimitiveDescriptor;
      readonly decorInsets: ReturnType<typeof getDecorInsets>;
      readonly padLeft: number;
      readonly padRight: number;
      readonly badgeExtraW: number;
      readonly text: string;
      readonly textMetrics: TextMetrics;
    }
    const pending: PendingLeafUpdate[] = [];

    for (const dirtyId of dirtyIds) {
      const prevBox = this._nodeBoxes.get(dirtyId);
      const prevExtras = this._nodeMeta.get(dirtyId);
      if (prevBox === undefined || prevExtras === undefined) return false;

      const prevDesc = prevBox.descriptor;
      if (prevDesc.container !== undefined) {
        // Dirty bits include ancestor chain markers from markDirtyChain. Allow
        // unchanged container descriptors to pass through only if their
        // descriptor is equivalent to the freshly described one.
        if (prevDesc.collapsed === true) return false;
        let nextContainerDesc: PrimitiveDescriptor;
        try {
          nextContainerDesc = describer(reader, dirtyId, store);
        } catch {
          return false;
        }
        if (!descriptorsEquivalent(prevDesc, nextContainerDesc)) return false;
        continue;
      }

      if (
        prevDesc.collapsed === true ||
        prevDesc.collapsible === true ||
        prevBox.container !== undefined ||
        !this._leafMeasureMaxW.has(dirtyId) ||
        !this._orderedIndexById.has(dirtyId)
      ) {
        return false;
      }
      if (
        prevDesc.leadingComment !== undefined ||
        prevDesc.trailingComment !== undefined ||
        prevDesc.danglingComment !== undefined
      ) {
        return false;
      }

      let nextDesc: PrimitiveDescriptor;
      try {
        nextDesc = describer(reader, dirtyId, store);
      } catch {
        return false;
      }
      if (
        nextDesc.container !== undefined ||
        nextDesc.collapsed === true ||
        nextDesc.collapsible === true ||
        nextDesc.leadingComment !== undefined ||
        nextDesc.trailingComment !== undefined ||
        nextDesc.danglingComment !== undefined ||
        nextDesc.decor !== prevDesc.decor ||
        nextDesc.customPainterId !== prevDesc.customPainterId ||
        nextDesc.domSlotId !== prevDesc.domSlotId ||
        nextDesc.multiline !== prevDesc.multiline ||
        nextDesc.wrappable !== prevDesc.wrappable
      ) {
        return false;
      }

      const maxW = this._leafMeasureMaxW.get(dirtyId);
      const isPlaceholder = nextDesc.surface === 'placeholder';
      const text = isPlaceholder
        ? (nextDesc.placeholderText ?? nextDesc.text ?? '')
        : (nextDesc.text ?? reader.rawText(dirtyId));
      const mono = nextDesc.mono ?? true;
      const isCollapsible = false;
      const decorInsets = getDecorInsets(
        nextDesc.decor,
        nextDesc.showArrow === true,
        nextDesc.tagText,
        measurer,
        isCollapsible,
      );
      const padLeft =
        nextDesc.booleanPill === true
          ? (decorInsets.left > 0 ? decorInsets.left : 0) + 16
          : decorInsets.left > 0
            ? decorInsets.left
            : CELL_PAD_X;
      const padRight =
        decorInsets.right > 0 ? decorInsets.right : CELL_PAD_X;
      const badgeExtraW = computeBadgeExtraW(nextDesc, measurer);
      const allowLeafWrap =
        wrapStringsOption !== false && nextDesc.wrappable !== false;
      const availW =
        allowLeafWrap && maxW !== undefined
          ? Math.max(1, maxW - padLeft - padRight - badgeExtraW)
          : undefined;
      const textMetrics = measurer.measure(text, mono, availW);
      let width = textMetrics.width + padLeft + padRight + badgeExtraW;
      let height = Math.max(
        measurer.lineHeight,
        textMetrics.height + decorInsets.top + decorInsets.bottom,
      );
      if (isPlaceholder || nextDesc.surface === 'error') {
        width = Math.max(MIN_PLACEHOLDER_WIDTH, width);
        height = Math.max(MIN_PLACEHOLDER_HEIGHT, height);
      }
      if (
        width !== prevBox.rect.width ||
        height !== prevBox.rect.height
      ) {
        return false;
      }

      pending.push({
        nodeId: dirtyId,
        prevBox,
        nextDesc,
        decorInsets,
        padLeft,
        padRight,
        badgeExtraW,
        text,
        textMetrics,
      });
    }

    for (const update of pending) {
      const { nodeId, prevBox, nextDesc, decorInsets } = update;
      const rect = prevBox.rect;
      const nextBox: LayoutNodeBox = {
        nodeId,
        rect,
        parentId: prevBox.parentId,
        ...(nextDesc.container !== undefined
          ? { container: nextDesc.container }
          : {}),
        ...(nextDesc.columns !== undefined
          ? { columns: nextDesc.columns }
          : {}),
        ...(nextDesc.scalableRight !== undefined
          ? { scalableRight: nextDesc.scalableRight }
          : {}),
        ...(nextDesc.editable !== undefined
          ? { editable: nextDesc.editable }
          : {}),
        ...(nextDesc.customPainterId !== undefined
          ? { customPainterId: nextDesc.customPainterId }
          : {}),
        ...(nextDesc.domSlotId !== undefined
          ? { domSlotId: nextDesc.domSlotId }
          : {}),
        descriptor: nextDesc,
      };
      this._nodeBoxes.set(nodeId, nextBox);
      const orderedIndex = this._orderedIndexById.get(nodeId);
      if (orderedIndex !== undefined) {
        this._orderedBoxes[orderedIndex] = nextBox;
      }

      const prevExtras = this._nodeMeta.get(nodeId);
      let nextExtras: LayoutNodeExtras =
        prevExtras !== undefined
          ? { ...prevExtras, decorInsets }
          : { decorInsets };
      const textRect: Rect = {
        x: rect.x + update.padLeft,
        y: rect.y + decorInsets.top,
        width: Math.max(
          0,
          rect.width - update.padLeft - update.padRight - update.badgeExtraW,
        ),
        height: Math.max(
          0,
          rect.height - decorInsets.top - decorInsets.bottom,
        ),
      };
      const align = nextDesc.align ?? 'left';
      let lastLineEndX: number;
      if (align === 'right') {
        lastLineEndX = textRect.x + textRect.width;
      } else if (align === 'center') {
        lastLineEndX =
          textRect.x + (textRect.width + update.textMetrics.lastLineWidth) / 2;
      } else {
        lastLineEndX = textRect.x + update.textMetrics.lastLineWidth;
      }
      const lastLineBaselineY =
        textRect.y +
        (update.textMetrics.lineCount - 1) * measurer.lineHeight +
        measurer.getBaselineOffset();
      nextExtras = {
        ...nextExtras,
        text: update.text,
        textRect,
        textMetrics: update.textMetrics,
        lastLineEndX,
        lastLineBaselineY,
        isEmptyContainer: false,
      };
      this._nodeMeta.set(nodeId, nextExtras);
    }

    this._measurer = measurer;
    this._reader = reader;
    this._lastComputeMeta = {
      ...meta,
      store,
      tape: reader.baseTape,
      sourceBytes: reader.sourceBytes,
      rev: reader.rev,
      lastIncrementalHit: true,
    };
    return true;
  }

  compute(
    reader: DocReader,
    describer: NodeDescriber,
    options?: LayoutOptions,
  ): void {
    const measurer = options?.measurer ?? this._measurer;
    const rootId = options?.rootId ?? reader.rootId;
    const maxWidthOption = options?.maxWidth;
    const maxHeightOption = options?.maxHeight;
    const wrapStringsOption = options?.wrapStrings;
    const customPainters = options?.customPainters ?? this._customPainters;
    const domSlots = options?.domSlots ?? this._domSlots;
    const store = options?.store;
    const rawPadding = options?.padding ?? 8;
    const padding = Math.max(0, rawPadding);

    if (rootId === NONE_ID || !reader.exists(rootId)) {
      this._nodeBoxes = new Map();
      this._orderedBoxes = [];
      this._childrenMap = new Map();
      this._nodeMeta = new Map();
      this._tables = new Map();
      this._tableList = [];
      this._gridLinesMap = new Map();
      this._rootId = NONE_ID;
      this._contentSize = { width: 0, height: 0 };
      this._measurer = measurer;
      this._reader = reader;
      this._rootComments = EMPTY_COMMENT_BOXES;
      this._commentBoxesByKey = new Map();
      this._commentBoxesByOwner = new Map();
      this._commentBoxesByContainer = new Map();
      this._allCommentBoxes = EMPTY_COMMENT_BOXES;
      this._outerExtraRects = new Map();
      this._leafMeasureMaxW = new Map();
      this._orderedIndexById = new Map();
      this._lastComputeMeta = null;
      return;
    }

    const cacheKey = options?.layoutCacheKey;
    if (cacheKey !== undefined && this._lastComputeMeta !== null) {
      if (
        this._tryIncrementalCompute(
          reader,
          describer,
          store,
          measurer,
          rootId,
          cacheKey,
          this._lastComputeMeta,
          padding,
          maxWidthOption,
          maxHeightOption,
          wrapStringsOption,
          customPainters,
          domSlots,
        )
      ) {
        return;
      }
    }

    const nodeBoxes = new Map<NodeId, LayoutNodeBox>();
    const orderedBoxes: LayoutNodeBox[] = [];
    const orderedIndexById = new Map<NodeId, number>();
    const leafMeasureMaxW = new Map<NodeId, number | undefined>();
    const childrenMap = new Map<NodeId, readonly NodeId[]>();
    const nodeMeta = new Map<NodeId, LayoutNodeExtras>();
    const tables = new Map<NodeId, DataTableLayoutResult>();
    const tableList: DataTableLayoutResult[] = [];
    const gridLinesMap = new Map<NodeId, readonly ContainerGridLine[]>();
    const rootCommentsList: LayoutCommentBox[] = [];
    const commentBoxesByKey = new Map<string, LayoutCommentBox>();
    const commentBoxesByOwner = new Map<NodeId, LayoutCommentBox[]>();
    const commentBoxesByContainer = new Map<NodeId, LayoutCommentBox[]>();
    const allCommentBoxesList: LayoutCommentBox[] = [];
    const outerExtraRects = new Map<NodeId, Rect[]>();
    const commentKey = (ownerNodeId: NodeId, placement: CommentPlacement): string =>
      `${String(ownerNodeId)}:${placement}`;

    function registerCommentBox(
      box: LayoutCommentBox,
      toContainerMap: boolean,
    ): void {
      allCommentBoxesList.push(box);
      commentBoxesByKey.set(commentKey(box.ownerNodeId, box.placement), box);
      let ownerList = commentBoxesByOwner.get(box.ownerNodeId);
      if (ownerList === undefined) {
        ownerList = [];
        commentBoxesByOwner.set(box.ownerNodeId, ownerList);
      }
      ownerList.push(box);
      if (toContainerMap) {
        let containerList = commentBoxesByContainer.get(box.containerId);
        if (containerList === undefined) {
          containerList = [];
          commentBoxesByContainer.set(box.containerId, containerList);
        }
        containerList.push(box);
      }
    }

    function makeLayoutCommentBox(
      containerId: NodeId,
      ownerNodeId: NodeId,
      placement: CommentPlacement,
      visualMode: 'strip' | 'inline',
      descriptor: NodeCommentDescriptor,
      measured: MeasuredComment,
      rect: Rect,
    ): LayoutCommentBox {
      return {
        ownerNodeId,
        placement,
        containerId,
        rect,
        textRect: commentBoxTextRect(rect, visualMode, measured),
        visualMode,
        descriptor,
        displayText: measured.displayText,
        lineCount: measured.lineCount,
        totalLineCount: measured.totalLineCount,
        isTruncated: measured.isTruncated,
        ...(measured.expandHintText !== undefined
          ? { expandHintText: measured.expandHintText }
          : {}),
      };
    }

    const visiting = new Set<NodeId>();

    function makeCyclePlaceholder(nodeId: NodeId): MeasureNode {
      const descriptor: PrimitiveDescriptor = {
        nodeId,
        surface: 'placeholder',
        decor: 'none',
        hue: 'neutral',
        text: '',
      };
      const decorInsets = getDecorInsets('none', false, undefined, measurer);
      const textMetrics = measurer.measure('', true);
      return {
        nodeId,
        descriptor,
        size: {
          width: MIN_PLACEHOLDER_WIDTH,
          height: MIN_PLACEHOLDER_HEIGHT,
        },
        decorInsets,
        layout: 'leaf',
        padLeft: CELL_PAD_X,
        padRight: CELL_PAD_X,
        badgeExtraW: 0,
        text: '',
        textMetrics,
        isEmptyContainer: false,
        isCycle: true,
      };
    }

    function measureStripComment(
      descriptor: NodeCommentDescriptor,
      wrapWidth: number,
    ): MeasuredComment {
      return measureCommentText(measurer, descriptor, 'strip', wrapWidth);
    }

    function measureInlineComment(
      descriptor: NodeCommentDescriptor,
    ): MeasuredComment {
      return measureCommentText(
        measurer,
        descriptor,
        'inline',
        COMMENT_TRAILING_MAX_WIDTH,
      );
    }

    function isExpandedContainerChild(child: MeasureNode): boolean {
      const d = child.descriptor;
      if (d.container === undefined || child.isCollapsed === true) return false;
      if (child.layout === 'empty' && d.danglingComment === undefined) {
        return false;
      }
      return true;
    }

    function resolveStripCommentWrapW(
      contentWidth: number,
      containerMaxW?: number,
    ): number {
      const base = Math.min(
        COMMENT_LEADING_MAX_WIDTH,
        Math.max(COMMENT_MIN_WRAP_WIDTH, contentWidth),
      );
      if (containerMaxW === undefined) return base;
      return Math.max(
        Math.min(containerMaxW, 120),
        Math.min(base, containerMaxW),
      );
    }

    function layoutStackLikeWithComments(
      containerId: NodeId,
      children: readonly MeasureNode[],
      danglingDesc: NodeCommentDescriptor | undefined,
      variant: 'stack' | 'matrix1',
      containerMaxW?: number,
    ): CommentLayout {
      let maxChildWidth = 0;
      for (const child of children) {
        if (child.size.width > maxChildWidth) maxChildWidth = child.size.width;
      }
      const wrapW = resolveStripCommentWrapW(maxChildWidth, containerMaxW);
      interface ChildInfo {
        readonly child: MeasureNode;
        readonly leadingM?: MeasuredComment;
        readonly trailingM?: MeasuredComment;
        readonly trailingMode?: 'inline' | 'strip';
      }
      const infos: ChildInfo[] = [];
      let totalWidth = maxChildWidth;
      const inlineColumnBase = variant === 'matrix1' ? maxChildWidth : undefined;
      for (const child of children) {
        const leadDesc = child.descriptor.leadingComment;
        const leadM =
          leadDesc !== undefined
            ? measureStripComment(leadDesc, wrapW)
            : undefined;
        if (leadM !== undefined && leadM.width > totalWidth) {
          totalWidth = leadM.width;
        }
        const trailDesc = child.descriptor.trailingComment;
        let trailM: MeasuredComment | undefined;
        let trailMode: 'inline' | 'strip' | undefined;
        if (trailDesc !== undefined) {
          if (isExpandedContainerChild(child)) {
            trailMode = 'strip';
            trailM = measureStripComment(trailDesc, wrapW);
            if (trailM.width > totalWidth) totalWidth = trailM.width;
          } else {
            trailMode = 'inline';
            trailM = measureInlineComment(trailDesc);
            const baseW = inlineColumnBase ?? child.size.width;
            const extent = baseW + COMMENT_TRAILING_GAP + trailM.width;
            if (extent > totalWidth) totalWidth = extent;
          }
        }
        infos.push({
          child,
          ...(leadM !== undefined ? { leadingM: leadM } : {}),
          ...(trailM !== undefined ? { trailingM: trailM } : {}),
          ...(trailMode !== undefined ? { trailingMode: trailMode } : {}),
        });
      }
      const danglingM =
        danglingDesc !== undefined
          ? measureStripComment(danglingDesc, wrapW)
          : undefined;
      if (danglingM !== undefined && danglingM.width > totalWidth) {
        totalWidth = danglingM.width;
      }

      const childPlaces: LocalChildPlace[] = [];
      const commentPlaces: LocalCommentPlace[] = [];
      const rowGroupTops: number[] = [];
      const rowGroupBottoms: number[] = [];
      const matrixRowY: number[] = [];
      const matrixRowHeights: number[] = [];
      let y = 0;
      for (let i = 0; i < infos.length; i++) {
        const info = infos[i];
        if (info === undefined) continue;
        const child = info.child;
        const groupTop = y;
        const leadDesc = child.descriptor.leadingComment;
        if (leadDesc !== undefined && info.leadingM !== undefined) {
          commentPlaces.push({
            ownerNodeId: child.nodeId,
            placement: 'leading',
            visualMode: 'strip',
            descriptor: leadDesc,
            measured: info.leadingM,
            rect: {
              x: 0,
              y,
              width: totalWidth,
              height: info.leadingM.height,
            },
          });
          y += info.leadingM.height;
        }
        const childTop = y;
        const forceLeaf =
          variant === 'matrix1' && child.textMetrics !== undefined;
        childPlaces.push({
          nodeId: child.nodeId,
          index: i,
          x: 0,
          y: childTop,
          ...(forceLeaf
            ? {
                forcedWidth: maxChildWidth,
                forcedHeight: child.size.height,
              }
            : {}),
        });
        y += child.size.height;
        const trailDesc = child.descriptor.trailingComment;
        if (trailDesc !== undefined && info.trailingM !== undefined) {
          if (info.trailingMode === 'strip') {
            commentPlaces.push({
              ownerNodeId: child.nodeId,
              placement: 'trailing',
              visualMode: 'strip',
              descriptor: trailDesc,
              measured: info.trailingM,
              rect: {
                x: 0,
                y,
                width: totalWidth,
                height: info.trailingM.height,
              },
            });
            y += info.trailingM.height;
          } else {
            const baseW = inlineColumnBase ?? child.size.width;
            commentPlaces.push({
              ownerNodeId: child.nodeId,
              placement: 'trailing',
              visualMode: 'inline',
              descriptor: trailDesc,
              measured: info.trailingM,
              rect: {
                x: baseW + COMMENT_TRAILING_GAP,
                y: childTop,
                width: info.trailingM.width,
                height: measurer.lineHeight,
              },
            });
          }
        }
        rowGroupTops.push(groupTop);
        rowGroupBottoms.push(y);
        matrixRowY.push(childTop);
        matrixRowHeights.push(child.size.height);
        if (i < infos.length - 1) y += MICRO_GUTTER;
      }
      let danglingTop: number | undefined;
      if (danglingDesc !== undefined && danglingM !== undefined) {
        if (infos.length > 0) y += MICRO_GUTTER;
        danglingTop = y;
        commentPlaces.push({
          ownerNodeId: containerId,
          placement: 'dangling',
          visualMode: 'strip',
          descriptor: danglingDesc,
          measured: danglingM,
          rect: { x: 0, y: danglingTop, width: totalWidth, height: danglingM.height },
        });
        y += danglingM.height;
      }
      const gridLines: LocalGridLine[] = [];
      if (variant === 'matrix1') {
        for (let i = 0; i < rowGroupBottoms.length - 1; i++) {
          const gy = rowGroupBottoms[i];
          if (gy === undefined) continue;
          gridLines.push({
            x1: 0,
            y1: gy,
            x2: totalWidth,
            y2: gy,
          });
        }
        if (danglingTop !== undefined && infos.length > 0) {
          const separatorY = danglingTop - MICRO_GUTTER;
          gridLines.push({
            x1: 0,
            y1: separatorY,
            x2: totalWidth,
            y2: separatorY,
          });
        }
      }
      const height = y;
      if (variant === 'matrix1') {
        return {
          width: totalWidth,
          height,
          childPlaces,
          commentPlaces,
          gridLines,
          matrixMetaLocal: {
            cols: 1,
            rowY: matrixRowY,
            rowHeights: matrixRowHeights,
            colX: [0],
            colWidths: [maxChildWidth],
            rowGroupTops,
            rowGroupBottoms,
          },
        };
      }
      return {
        width: totalWidth,
        height,
        childPlaces,
        commentPlaces,
        stackMetaLocal: { rowGroupTops, rowGroupBottoms },
      };
    }

    function layoutKvWithCommentsLayout(
      containerId: NodeId,
      children: readonly MeasureNode[],
      danglingDesc: NodeCommentDescriptor | undefined,
      containerMaxW?: number,
    ): CommentLayout {
      const pairCount = Math.ceil(children.length / 2);
      interface KvPairInfo {
        readonly rowIndex: number;
        readonly key: MeasureNode;
        readonly value?: MeasureNode;
        readonly keyLeadDesc?: NodeCommentDescriptor;
        readonly valLeadDesc?: NodeCommentDescriptor;
        readonly valTrailDesc?: NodeCommentDescriptor;
        readonly keyDogEar: boolean;
        readonly valExpanded: boolean;
        readonly valInlineM?: MeasuredComment;
      }
      let keyColWidth = 0;
      let valueColWidth = 0;
      let hasAnyValue = false;
      const infos: KvPairInfo[] = [];
      for (let r = 0; r < pairCount; r++) {
        const key = children[r * 2];
        if (key === undefined) continue;
        const value = children[r * 2 + 1];
        if (key.size.width > keyColWidth) keyColWidth = key.size.width;
        let valExpanded = false;
        let valInlineM: MeasuredComment | undefined;
        if (value !== undefined) {
          hasAnyValue = true;
          valExpanded = isExpandedContainerChild(value);
          const trailDesc = value.descriptor.trailingComment;
          if (trailDesc !== undefined && !valExpanded) {
            valInlineM = measureInlineComment(trailDesc);
          }
          const trailingW =
            valInlineM !== undefined
              ? COMMENT_TRAILING_GAP + valInlineM.width
              : 0;
          const w = value.size.width + trailingW;
          if (w > valueColWidth) valueColWidth = w;
        }
        const keyLeadDesc = key.descriptor.leadingComment;
        const valLeadDesc = value?.descriptor.leadingComment;
        const valTrailDesc = value?.descriptor.trailingComment;
        infos.push({
          rowIndex: r,
          key,
          ...(value !== undefined ? { value } : {}),
          ...(keyLeadDesc !== undefined ? { keyLeadDesc } : {}),
          ...(valLeadDesc !== undefined ? { valLeadDesc } : {}),
          ...(valTrailDesc !== undefined ? { valTrailDesc } : {}),
          keyDogEar: key.descriptor.trailingComment !== undefined,
          valExpanded,
          ...(valInlineM !== undefined ? { valInlineM } : {}),
        });
      }
      const valueX = keyColWidth + MICRO_GUTTER;
      const stripWrapW = resolveStripCommentWrapW(
        keyColWidth + MICRO_GUTTER + valueColWidth,
        containerMaxW,
      );
      let maxStripW = 0;
      let minDualTotalWidth = 0;
      const strips = infos.map((info) => {
        const dualLeading =
          info.keyLeadDesc !== undefined && info.valLeadDesc !== undefined;
        const keyLeadM =
          info.keyLeadDesc !== undefined
            ? measureStripComment(info.keyLeadDesc, stripWrapW)
            : undefined;
        const valWrapW = dualLeading
          ? Math.max(COMMENT_MIN_WRAP_WIDTH, valueColWidth)
          : stripWrapW;
        const valLeadM =
          info.valLeadDesc !== undefined
            ? measureStripComment(info.valLeadDesc, valWrapW)
            : undefined;
        const valFooterM =
          info.valTrailDesc !== undefined && info.valExpanded
            ? measureStripComment(info.valTrailDesc, stripWrapW)
            : undefined;
        for (const m of [keyLeadM, valLeadM, valFooterM]) {
          if (m !== undefined && m.width > maxStripW) maxStripW = m.width;
        }
        if (dualLeading && valLeadM !== undefined) {
          minDualTotalWidth = Math.max(
            minDualTotalWidth,
            valueX + valLeadM.width,
          );
        }
        return { keyLeadM, valLeadM, valFooterM };
      });
      const danglingM =
        danglingDesc !== undefined
          ? measureStripComment(danglingDesc, stripWrapW)
          : undefined;
      if (danglingM !== undefined && danglingM.width > maxStripW) {
        maxStripW = danglingM.width;
      }
      const dataRowWidth = hasAnyValue
        ? keyColWidth + MICRO_GUTTER + valueColWidth
        : keyColWidth;
      const totalWidth = Math.max(
        dataRowWidth,
        maxStripW,
        minDualTotalWidth,
      );

      const childPlaces: LocalChildPlace[] = [];
      const commentPlaces: LocalCommentPlace[] = [];
      const rowTops: number[] = [];
      const rowBottoms: number[] = [];
      const rowGroupTops: number[] = [];
      const rowGroupBottoms: number[] = [];
      const rowSegments: Array<{ readonly top: number; readonly bottom: number }> =
        [];
      let y = 0;
      for (let r = 0; r < infos.length; r++) {
        const info = infos[r];
        if (info === undefined) continue;
        const sd = strips[r];
        if (sd === undefined) continue;
        const pairTop = y;
        let leadingH = 0;
        if (
          info.keyLeadDesc !== undefined &&
          sd.keyLeadM !== undefined
        ) {
          leadingH = sd.keyLeadM.height;
          commentPlaces.push({
            ownerNodeId: info.key.nodeId,
            placement: 'leading',
            visualMode: 'strip',
            descriptor: info.keyLeadDesc,
            measured: sd.keyLeadM,
            rect: { x: 0, y: pairTop, width: totalWidth, height: leadingH },
          });
        } else if (
          info.valLeadDesc !== undefined &&
          sd.valLeadM !== undefined &&
          info.value !== undefined
        ) {
          leadingH = sd.valLeadM.height;
          commentPlaces.push({
            ownerNodeId: info.value.nodeId,
            placement: 'leading',
            visualMode: 'strip',
            descriptor: info.valLeadDesc,
            measured: sd.valLeadM,
            rect: { x: 0, y: pairTop, width: totalWidth, height: leadingH },
          });
        }
        y += leadingH;
        const rowTop = y;
        let subH = 0;
        if (
          info.keyLeadDesc !== undefined &&
          info.valLeadDesc !== undefined &&
          sd.valLeadM !== undefined &&
          info.value !== undefined
        ) {
          subH = sd.valLeadM.height;
          const subW = Math.max(
            0,
            Math.min(
              totalWidth - valueX,
              Math.max(info.value.size.width, sd.valLeadM.width),
            ),
          );
          commentPlaces.push({
            ownerNodeId: info.value.nodeId,
            placement: 'leading',
            visualMode: 'strip',
            descriptor: info.valLeadDesc,
            measured: sd.valLeadM,
            rect: { x: valueX, y: rowTop, width: subW, height: subH },
          });
        }
        const keyH = info.key.size.height;
        const valH = info.value !== undefined ? info.value.size.height : 0;
        const inlineH =
          info.valInlineM !== undefined ? measurer.lineHeight : 0;
        const rowHeight = Math.max(keyH, subH + valH, inlineH);
        const rowBottom = rowTop + rowHeight;
        childPlaces.push({
          nodeId: info.key.nodeId,
          index: info.rowIndex * 2,
          x: 0,
          y: rowTop,
          forcedWidth: keyColWidth,
          forcedHeight: rowHeight,
          kv: {
            rowTop,
            rowBottom,
            labelHeight: info.key.size.height,
          },
          ...(info.keyDogEar ? { dogEar: true } : {}),
        });
        const valTop = rowTop + subH;
        if (info.value !== undefined) {
          childPlaces.push({
            nodeId: info.value.nodeId,
            index: info.rowIndex * 2 + 1,
            x: valueX,
            y: valTop,
          });
        }
        let groupBottom = rowBottom;
        if (
          info.valTrailDesc !== undefined &&
          info.value !== undefined
        ) {
          if (info.valExpanded && sd.valFooterM !== undefined) {
            commentPlaces.push({
              ownerNodeId: info.value.nodeId,
              placement: 'trailing',
              visualMode: 'strip',
              descriptor: info.valTrailDesc,
              measured: sd.valFooterM,
              rect: {
                x: 0,
                y: rowBottom,
                width: totalWidth,
                height: sd.valFooterM.height,
              },
            });
            groupBottom = rowBottom + sd.valFooterM.height;
          } else if (info.valInlineM !== undefined) {
            commentPlaces.push({
              ownerNodeId: info.value.nodeId,
              placement: 'trailing',
              visualMode: 'inline',
              descriptor: info.valTrailDesc,
              measured: info.valInlineM,
              rect: {
                x: valueX + info.value.size.width + COMMENT_TRAILING_GAP,
                y: valTop,
                width: info.valInlineM.width,
                height: measurer.lineHeight,
              },
            });
          }
        }
        y = groupBottom;
        rowTops.push(rowTop);
        rowBottoms.push(rowBottom);
        rowGroupTops.push(pairTop);
        rowGroupBottoms.push(groupBottom);
        rowSegments.push({ top: rowTop, bottom: rowBottom });
        if (r < infos.length - 1) y += MICRO_GUTTER;
      }
      let danglingTop: number | undefined;
      if (danglingDesc !== undefined && danglingM !== undefined) {
        if (infos.length > 0) y += MICRO_GUTTER;
        danglingTop = y;
        commentPlaces.push({
          ownerNodeId: containerId,
          placement: 'dangling',
          visualMode: 'strip',
          descriptor: danglingDesc,
          measured: danglingM,
          rect: { x: 0, y: danglingTop, width: totalWidth, height: danglingM.height },
        });
        y += danglingM.height;
      }
      const height = y;
      const gridLines: LocalGridLine[] = [];
      for (let r = 0; r < infos.length - 1; r++) {
        const gy = rowGroupBottoms[r];
        if (gy === undefined) continue;
        gridLines.push({ x1: 0, y1: gy, x2: totalWidth, y2: gy });
      }
      if (danglingTop !== undefined) {
        const separatorY =
          infos.length > 0 ? danglingTop - MICRO_GUTTER : danglingTop;
        gridLines.push({
          x1: 0,
          y1: separatorY,
          x2: totalWidth,
          y2: separatorY,
        });
      }
      if (hasAnyValue) {
        let segStart: number | undefined;
        let segEnd: number | undefined;
        for (const seg of rowSegments) {
          if (segStart === undefined) {
            segStart = seg.top;
            segEnd = seg.bottom;
            continue;
          }
          if (
            seg.top - (segEnd ?? 0) <=
            MICRO_GUTTER + 1e-6
          ) {
            segEnd = seg.bottom;
          } else {
            gridLines.push({
              x1: keyColWidth,
              y1: segStart,
              x2: keyColWidth,
              y2: segEnd ?? segStart,
            });
            segStart = seg.top;
            segEnd = seg.bottom;
          }
        }
        if (segStart !== undefined && segEnd !== undefined) {
          gridLines.push({
            x1: keyColWidth,
            y1: segStart,
            x2: keyColWidth,
            y2: segEnd,
          });
        }
      }
      return {
        width: totalWidth,
        height,
        childPlaces,
        commentPlaces,
        gridLines,
        kvMetaLocal: {
          rowTops,
          rowBottoms,
          rowGroupTops,
          rowGroupBottoms,
        },
      };
    }

    function makeLocalCommentPlace(
      ownerNodeId: NodeId,
      placement: CommentPlacement,
      visualMode: 'strip' | 'inline',
      descriptor: NodeCommentDescriptor,
      measured: MeasuredComment,
      rect: Rect,
    ): LocalCommentPlace {
      return {
        ownerNodeId,
        placement,
        visualMode,
        descriptor,
        measured,
        rect,
      };
    }

    function measureNode(
      nodeId: NodeId,
      maxW: number | undefined,
      maxH: number | undefined,
      parentSlot?: DescribeParentSlot,
    ): MeasureNode {
      if (visiting.has(nodeId)) {
        return makeCyclePlaceholder(nodeId);
      }
      visiting.add(nodeId);
      try {
        const descriptor = describer(reader, nodeId, store, parentSlot);
        const isCollapsible =
          descriptor.collapsible === true || descriptor.collapsed === true;

        // 0. Collapsed node: short-circuit before measuring children/slots/etc.
        if (descriptor.collapsed === true) {
          const decorInsets = getDecorInsets(
            'fold-chevron',
            descriptor.showArrow === true,
            undefined,
            measurer,
            true,
          );
          const base = {
            nodeId,
            descriptor,
            decorInsets,
            padLeft: 0,
            padRight: 0,
            badgeExtraW: 0,
            ...(isCollapsible ? { isCollapsible: true } : {}),
          } as const;
          const text =
            descriptor.collapsedSummary ??
            descriptor.text ??
            descriptor.placeholderText ??
            '…';
          const mono = descriptor.mono ?? true;
          const padLeft = DECOR_FOLD_GUTTER + CELL_PAD_X;
          const padRight =
            decorInsets.right > 0 ? decorInsets.right : CELL_PAD_X;
          const summaryMetrics = measurer.measure(text, mono);
          const summaryW = summaryMetrics.width;
          const badgeExtraW = computeBadgeExtraW(descriptor, measurer);
          let collapsedPreview: string | undefined;
          let previewW = 0;
          if (descriptor.collapsedPreview !== undefined) {
            const rawPreview = descriptor.collapsedPreview.trim();
            if (rawPreview.length > 0) {
              const maxPreviewW =
                maxW !== undefined
                  ? Math.min(
                      COLLAPSED_PREVIEW_MAX_WIDTH,
                      Math.max(
                        0,
                        maxW -
                          padLeft -
                          padRight -
                          badgeExtraW -
                          summaryW -
                          COLLAPSED_PREVIEW_GAP,
                      ),
                    )
                  : COLLAPSED_PREVIEW_MAX_WIDTH;
              if (maxPreviewW > 0) {
                const truncated = truncateTextToWidth(
                  rawPreview,
                  maxPreviewW,
                  measurer,
                  mono,
                );
                if (truncated.length > 0) {
                  collapsedPreview = truncated;
                  previewW = measurer.measureLineWidth(truncated, mono);
                }
              }
            }
          }
          const contentW =
            summaryW +
            (collapsedPreview !== undefined
              ? COLLAPSED_PREVIEW_GAP + previewW
              : 0);
          const size: Size = {
            width: Math.max(
              MIN_PLACEHOLDER_WIDTH,
              contentW + padLeft + padRight + badgeExtraW,
            ),
            height: measurer.lineHeight,
          };
          return {
            ...base,
            size,
            layout: 'collapsed',
            padLeft,
            padRight,
            badgeExtraW,
            text,
            ...(collapsedPreview !== undefined ? { collapsedPreview } : {}),
            textMetrics: {
              width: contentW,
              height: measurer.lineHeight,
              lineCount: 1,
              lastLineWidth: contentW,
            },
            isCollapsed: true,
            isCollapsible: true,
          };
        }

        const decorInsets = getDecorInsets(
          descriptor.decor,
          descriptor.showArrow === true,
          descriptor.tagText,
          measurer,
          isCollapsible,
        );
        const base = {
          nodeId,
          descriptor,
          decorInsets,
          padLeft: 0,
          padRight: 0,
          badgeExtraW: 0,
          ...(isCollapsible ? { isCollapsible: true } : {}),
        } as const;

        // 1. DOM slot
        const slot =
          descriptor.domSlotId !== undefined
            ? domSlots?.get(descriptor.domSlotId)
            : undefined;
        if (slot !== undefined) {
          const innerMaxW =
            maxW !== undefined
              ? Math.max(1, maxW - decorInsets.left - decorInsets.right)
              : Number.POSITIVE_INFINITY;
          const raw = slot.measure(reader, nodeId, innerMaxW);
          const rawW = sanitizeMeasuredExtent(raw?.width);
          const rawH = sanitizeMeasuredExtent(raw?.height);
          const size: Size = {
            width: clampPositiveInt(
              rawW + decorInsets.left + decorInsets.right,
            ),
            height: clampPositiveInt(
              Math.max(measurer.lineHeight, rawH) +
                decorInsets.top +
                decorInsets.bottom,
            ),
          };
          return { ...base, size, layout: 'dom-slot', domSlot: slot };
        }

        // 2. Custom painter
        const painter =
          descriptor.customPainterId !== undefined
            ? customPainters?.get(descriptor.customPainterId)
            : undefined;
        if (painter !== undefined) {
          const innerMaxW =
            maxW !== undefined
              ? Math.max(1, maxW - decorInsets.left - decorInsets.right)
              : Number.POSITIVE_INFINITY;
          const innerMaxH =
            maxH !== undefined
              ? Math.max(1, maxH - decorInsets.top - decorInsets.bottom)
              : Number.POSITIVE_INFINITY;
          const raw = painter.measure(reader, nodeId, innerMaxW, innerMaxH);
          const rawW = sanitizeMeasuredExtent(raw?.width);
          const rawH = sanitizeMeasuredExtent(raw?.height);
          const size: Size = {
            width: clampPositiveInt(
              rawW + decorInsets.left + decorInsets.right,
            ),
            height: clampPositiveInt(
              Math.max(measurer.lineHeight, rawH) +
                decorInsets.top +
                decorInsets.bottom,
            ),
          };
          return {
            ...base,
            size,
            layout: 'custom',
            customPainter: painter,
          };
        }

        // 3. DataTable
        if (
          descriptor.container === 'data-table' &&
          descriptor.tableMeta !== undefined
        ) {
          if (
            descriptor.tableMeta.columns.length === 0 &&
            descriptor.tableMeta.totalRows === 0
          ) {
            const text =
              descriptor.placeholderText ?? descriptor.text ?? '';
            const mono = descriptor.mono ?? true;
            const padLeft =
              decorInsets.left > 0 ? decorInsets.left : CELL_PAD_X;
            const padRight =
              decorInsets.right > 0 ? decorInsets.right : CELL_PAD_X;
            const textMetrics = measurer.measure(text, mono);
            const size: Size = {
              width: Math.max(
                MIN_PLACEHOLDER_WIDTH,
                textMetrics.width + padLeft + padRight,
              ),
              height: Math.max(
                MIN_PLACEHOLDER_HEIGHT,
                textMetrics.height + decorInsets.top + decorInsets.bottom,
              ),
            };
            return {
              ...base,
              size,
              layout: 'empty',
              padLeft,
              padRight,
              text,
              textMetrics,
              isEmptyContainer: true,
            };
          }

          const tableResult = layoutDataTable(
            nodeId,
            descriptor.tableMeta,
            measurer,
            { originX: 0, originY: 0 },
          );
          let tableDanglingPlace: LocalCommentPlace | undefined;
          let tableContentWidth = tableResult.width;
          let tableContentHeight = tableResult.height;
          if (descriptor.danglingComment !== undefined) {
            const wrapW = Math.min(
              COMMENT_LEADING_MAX_WIDTH,
              Math.max(COMMENT_MIN_WRAP_WIDTH, tableResult.width),
            );
            const danglingM = measureStripComment(
              descriptor.danglingComment,
              wrapW,
            );
            const finalWidth = Math.max(tableResult.width, danglingM.width);
            tableContentWidth = finalWidth;
            tableContentHeight = tableResult.height + 2 + danglingM.height;
            tableDanglingPlace = makeLocalCommentPlace(
              nodeId,
              'dangling',
              'strip',
              descriptor.danglingComment,
              danglingM,
              {
                x: 0,
                y: tableResult.height + 2,
                width: finalWidth,
                height: danglingM.height,
              },
            );
          }
          const size: Size = {
            width: Math.max(
              MIN_PLACEHOLDER_WIDTH,
              tableContentWidth + decorInsets.left + decorInsets.right,
            ),
            height: Math.max(
              MIN_PLACEHOLDER_HEIGHT,
              tableContentHeight + decorInsets.top + decorInsets.bottom,
            ),
          };
          return {
            ...base,
            size,
            layout: 'table',
            tableResult,
            ...(tableDanglingPlace !== undefined
              ? { danglingPlace: tableDanglingPlace }
              : {}),
          };
        }

        // 4. Container
        if (descriptor.container !== undefined) {
          const childIds: readonly NodeId[] =
            descriptor.children !== undefined
              ? descriptor.children.filter((id) => id !== NONE_ID)
              : Array.from(reader.childrenOf(nodeId));

          if (childIds.length === 0) {
            const danglingDesc = descriptor.danglingComment;
            if (danglingDesc !== undefined) {
              const danglingM = measureStripComment(
                danglingDesc,
                COMMENT_MIN_WRAP_WIDTH,
              );
              const size: Size = {
                width: Math.max(
                  MIN_PLACEHOLDER_WIDTH,
                  decorInsets.left + danglingM.width + decorInsets.right,
                ),
                height: Math.max(
                  MIN_PLACEHOLDER_HEIGHT,
                  decorInsets.top + danglingM.height + decorInsets.bottom,
                ),
              };
              return {
                ...base,
                size,
                layout: 'empty',
                padLeft: decorInsets.left,
                padRight: decorInsets.right,
                text: '',
                isEmptyContainer: true,
                commentLayout: {
                  width: danglingM.width,
                  height: danglingM.height,
                  childPlaces: [],
                  commentPlaces: [
                    makeLocalCommentPlace(
                      nodeId,
                      'dangling',
                      'strip',
                      danglingDesc,
                      danglingM,
                      { x: 0, y: 0, width: danglingM.width, height: danglingM.height },
                    ),
                  ],
                },
              };
            }
            const text =
              descriptor.placeholderText ?? descriptor.text ?? '';
            const mono = descriptor.mono ?? true;
            const padLeft =
              decorInsets.left > 0 ? decorInsets.left : CELL_PAD_X;
            const padRight =
              decorInsets.right > 0 ? decorInsets.right : CELL_PAD_X;
            const textMetrics = measurer.measure(text, mono);
            const size: Size = {
              width: Math.max(
                MIN_PLACEHOLDER_WIDTH,
                textMetrics.width + padLeft + padRight,
              ),
              height: Math.max(
                MIN_PLACEHOLDER_HEIGHT,
                textMetrics.height + decorInsets.top + decorInsets.bottom,
              ),
            };
            return {
              ...base,
              size,
              layout: 'empty',
              padLeft,
              padRight,
              text,
              textMetrics,
              isEmptyContainer: true,
            };
          }

          const childMaxW =
            maxW !== undefined
              ? Math.max(1, maxW - decorInsets.left - decorInsets.right)
              : undefined;
          const parentKind = reader.kind(nodeId);
          const parentIsMapping =
            parentKind === NodeKind.Mapping ||
            (parentKind === NodeKind.Construct &&
              (reader.traits(nodeId) & TraitBit.Mapping) !== 0);
          const parentIsSequence =
            parentKind === NodeKind.Sequence ||
            (parentKind === NodeKind.Construct &&
              (reader.traits(nodeId) & TraitBit.Seq) !== 0);
          const slotForChild = (index: number): DescribeParentSlot | undefined => {
            if (parentIsMapping) {
              if (index % 2 === 1) {
                const keyId = childIds[index - 1];
                if (keyId !== undefined) {
                  return {
                    kind: 'mapping-value',
                    key: reader.keyOf(keyId) ?? '',
                  };
                }
              }
              return undefined;
            }
            if (parentIsSequence) {
              return { kind: 'sequence-item', index };
            }
            return undefined;
          };

          let measuredChildren: MeasureNode[];
          if (descriptor.container === 'kv-grid') {
            // Two-pass body-width propagation for KV-grid: measure keys first
            // without wrapping to determine keyColWidth, then pass the exact
            // remaining body width (childMaxW - keyColWidth - MICRO_GUTTER)
            // to every value so nested wrapped strings align to the main body
            // width rather than overflowing by ancestor key columns.
            measuredChildren = new Array<MeasureNode>(childIds.length);
            let keyColWidth = 0;
            for (let i = 0; i < childIds.length; i += 2) {
              const keyId = childIds[i];
              if (keyId === undefined) continue;
              const keyM = measureNode(keyId, undefined, maxH, slotForChild(i));
              measuredChildren[i] = keyM;
              if (keyM.size.width > keyColWidth) {
                keyColWidth = keyM.size.width;
              }
            }
            const valueMaxW =
              childMaxW !== undefined
                ? Math.max(
                    Math.min(childMaxW, MIN_WRAP_LEAF_WIDTH),
                    childMaxW - keyColWidth - MICRO_GUTTER,
                  )
                : undefined;
            for (let i = 1; i < childIds.length; i += 2) {
              const valId = childIds[i];
              if (valId === undefined) continue;
              measuredChildren[i] = measureNode(
                valId,
                valueMaxW,
                maxH,
                slotForChild(i),
              );
            }
          } else if (descriptor.container === 'matrix-grid') {
            const cols = Math.max(
              1,
              Math.floor(
                Number.isFinite(descriptor.columns)
                  ? (descriptor.columns ?? 1)
                  : 1,
              ),
            );
            const itemMaxW =
              childMaxW !== undefined
                ? cols > 1
                  ? Math.max(
                      Math.min(childMaxW, MIN_WRAP_LEAF_WIDTH),
                      Math.floor(
                        (childMaxW - (cols - 1) * MICRO_GUTTER) / cols,
                      ),
                    )
                  : childMaxW
                : undefined;
            measuredChildren = childIds.map((childId, index) =>
              measureNode(childId, itemMaxW, maxH, slotForChild(index)),
            );
          } else {
            measuredChildren = childIds.map((childId, index) =>
              measureNode(childId, childMaxW, maxH, slotForChild(index)),
            );
          }

          if (descriptor.container === 'kv-grid') {
            const hasDirectKvComments =
              descriptor.danglingComment !== undefined ||
              measuredChildren.some((child, index) => {
                if (index % 2 === 0) {
                  return (
                    child.descriptor.leadingComment !== undefined ||
                    child.descriptor.trailingComment !== undefined
                  );
                }
                return (
                  child.descriptor.leadingComment !== undefined ||
                  child.descriptor.trailingComment !== undefined
                );
              });
            if (hasDirectKvComments) {
              const layout = layoutKvWithCommentsLayout(
                nodeId,
                measuredChildren,
                descriptor.danglingComment,
                childMaxW,
              );
              const size: Size = {
                width:
                  decorInsets.left + layout.width + decorInsets.right,
                height:
                  decorInsets.top + layout.height + decorInsets.bottom,
              };
              return {
                ...base,
                size,
                layout: 'kv',
                childIds,
                measuredChildren,
                commentLayout: layout,
              };
            }
            const pairs: KvPairInput[] = [];
            for (let i = 0; i < measuredChildren.length; i += 2) {
              const key = measuredChildren[i];
              if (key === undefined) continue;
              const value = measuredChildren[i + 1];
              pairs.push({
                keyId: key.nodeId,
                keySize: key.size,
                ...(value !== undefined
                  ? { valueId: value.nodeId, valueSize: value.size }
                  : {}),
              });
            }
            const kvResult = layoutKvGrid(pairs);
            const size: Size = {
              width:
                decorInsets.left + kvResult.width + decorInsets.right,
              height:
                decorInsets.top + kvResult.height + decorInsets.bottom,
            };
            return {
              ...base,
              size,
              layout: 'kv',
              childIds,
              measuredChildren,
              kvResult,
            };
          }

          if (descriptor.container === 'matrix-grid') {
            const cols = Math.max(
              1,
              Math.floor(
                Number.isFinite(descriptor.columns)
                  ? (descriptor.columns ?? 1)
                  : 1,
              ),
            );
            let effectiveChildren = measuredChildren;
            if (cols === 1 && measuredChildren.length > 1) {
              const singleRowRows = measuredChildren.filter(
                (child) =>
                  child.layout === 'matrix' &&
                  child.matrixResult !== undefined &&
                  child.matrixResult.rows === 1 &&
                  child.matrixResult.columns > 1,
              );
              if (singleRowRows.length >= 2) {
                const sharedColWidths: number[] = [];
                for (const child of singleRowRows) {
                  const mr = child.matrixResult;
                  if (mr === undefined) continue;
                  for (let c = 0; c < mr.colWidths.length; c++) {
                    const w = mr.colWidths[c];
                    if (w !== undefined && w > (sharedColWidths[c] ?? 0)) {
                      sharedColWidths[c] = w;
                    }
                  }
                }
                effectiveChildren = measuredChildren.map((child) => {
                  if (
                    child.layout !== 'matrix' ||
                    child.matrixResult === undefined ||
                    child.matrixResult.rows !== 1 ||
                    child.matrixResult.columns <= 1
                  ) {
                    return child;
                  }
                  const rebuilt = layoutMatrixGrid(
                    toChildInputs(child.measuredChildren ?? []),
                    {
                      columns:
                        child.descriptor.columns ??
                        child.matrixResult.columns,
                      minColWidths: sharedColWidths,
                    },
                  );
                  return {
                    ...child,
                    matrixResult: rebuilt,
                    size: {
                      width:
                        child.decorInsets.left +
                        rebuilt.width +
                        child.decorInsets.right,
                      height:
                        child.decorInsets.top +
                        rebuilt.height +
                        child.decorInsets.bottom,
                    },
                  };
                });
              }
            }
            const matrixResult = layoutMatrixGrid(
              toChildInputs(effectiveChildren),
              { columns: cols },
            );
            const hasDirectMatrixComments =
              cols === 1 &&
              (descriptor.danglingComment !== undefined ||
                effectiveChildren.some(
                  (child) =>
                    child.descriptor.leadingComment !== undefined ||
                    child.descriptor.trailingComment !== undefined,
                ));
            if (hasDirectMatrixComments) {
              const layout = layoutStackLikeWithComments(
                nodeId,
                effectiveChildren,
                descriptor.danglingComment,
                'matrix1',
                childMaxW,
              );
              const size: Size = {
                width:
                  decorInsets.left + layout.width + decorInsets.right,
                height:
                  decorInsets.top + layout.height + decorInsets.bottom,
              };
              return {
                ...base,
                size,
                layout: 'matrix',
                childIds,
                measuredChildren: effectiveChildren,
                matrixResult,
                commentLayout: layout,
              };
            }
            let danglingPlace: LocalCommentPlace | undefined;
            let finalMatrixWidth = matrixResult.width;
            let finalMatrixHeight = matrixResult.height;
            if (descriptor.danglingComment !== undefined) {
              const wrapW = Math.min(
                COMMENT_LEADING_MAX_WIDTH,
                Math.max(COMMENT_MIN_WRAP_WIDTH, matrixResult.width),
              );
              const danglingM = measureStripComment(
                descriptor.danglingComment,
                wrapW,
              );
              finalMatrixWidth = Math.max(matrixResult.width, danglingM.width);
              finalMatrixHeight = matrixResult.height + danglingM.height;
              danglingPlace = makeLocalCommentPlace(
                nodeId,
                'dangling',
                'strip',
                descriptor.danglingComment,
                danglingM,
                {
                  x: 0,
                  y: matrixResult.height,
                  width: finalMatrixWidth,
                  height: danglingM.height,
                },
              );
            }
            const size: Size = {
              width:
                decorInsets.left + finalMatrixWidth + decorInsets.right,
              height:
                decorInsets.top + finalMatrixHeight + decorInsets.bottom,
            };
            return {
              ...base,
              size,
              layout: 'matrix',
              childIds,
              measuredChildren: effectiveChildren,
              matrixResult,
              ...(danglingPlace !== undefined ? { danglingPlace } : {}),
            };
          }

          if (descriptor.container === 'inline-flow') {
            const flowResult = layoutInlineFlow(
              toChildInputs(measuredChildren),
              { maxWidth: childMaxW },
            );
            let danglingPlace: LocalCommentPlace | undefined;
            let finalFlowWidth = flowResult.width;
            let finalFlowHeight = flowResult.height;
            if (descriptor.danglingComment !== undefined) {
              const wrapW = Math.min(
                COMMENT_LEADING_MAX_WIDTH,
                Math.max(COMMENT_MIN_WRAP_WIDTH, flowResult.width),
              );
              const danglingM = measureStripComment(
                descriptor.danglingComment,
                wrapW,
              );
              finalFlowWidth = Math.max(flowResult.width, danglingM.width);
              finalFlowHeight = flowResult.height + danglingM.height;
              danglingPlace = makeLocalCommentPlace(
                nodeId,
                'dangling',
                'strip',
                descriptor.danglingComment,
                danglingM,
                {
                  x: 0,
                  y: flowResult.height,
                  width: finalFlowWidth,
                  height: danglingM.height,
                },
              );
            }
            const size: Size = {
              width: decorInsets.left + finalFlowWidth + decorInsets.right,
              height:
                decorInsets.top + finalFlowHeight + decorInsets.bottom,
            };
            return {
              ...base,
              size,
              layout: 'flow',
              childIds,
              measuredChildren,
              placements: flowResult.items,
              ...(danglingPlace !== undefined ? { danglingPlace } : {}),
            };
          }

          const hasDirectStackComments =
            descriptor.danglingComment !== undefined ||
            measuredChildren.some(
              (child) =>
                child.descriptor.leadingComment !== undefined ||
                child.descriptor.trailingComment !== undefined,
            );
          if (hasDirectStackComments) {
            const layout = layoutStackLikeWithComments(
              nodeId,
              measuredChildren,
              descriptor.danglingComment,
              'stack',
              childMaxW,
            );
            const size: Size = {
              width: decorInsets.left + layout.width + decorInsets.right,
              height: decorInsets.top + layout.height + decorInsets.bottom,
            };
            return {
              ...base,
              size,
              layout: 'stack',
              childIds,
              measuredChildren,
              commentLayout: layout,
            };
          }

          const stackResult = layoutStack(toChildInputs(measuredChildren));
          const size: Size = {
            width: decorInsets.left + stackResult.width + decorInsets.right,
            height:
              decorInsets.top + stackResult.height + decorInsets.bottom,
          };
          return {
            ...base,
            size,
            layout: 'stack',
            childIds,
            measuredChildren,
            placements: stackResult.items,
          };
        }

        // 5. Leaf
        const isPlaceholder = descriptor.surface === 'placeholder';
        const text = isPlaceholder
          ? (descriptor.placeholderText ?? descriptor.text ?? '')
          : (descriptor.text ?? reader.rawText(nodeId));
        const mono = descriptor.mono ?? true;
        const padLeft =
          descriptor.booleanPill === true
            ? (decorInsets.left > 0 ? decorInsets.left : 0) + 16
            : decorInsets.left > 0
              ? decorInsets.left
              : CELL_PAD_X;
        const padRight =
          decorInsets.right > 0 ? decorInsets.right : CELL_PAD_X;
        const badgeExtraW = computeBadgeExtraW(descriptor, measurer);
        const allowLeafWrap =
          wrapStringsOption !== false && descriptor.wrappable !== false;
        const effectiveMaxW = allowLeafWrap ? maxW : undefined;
        const availW =
          effectiveMaxW !== undefined
            ? Math.max(1, effectiveMaxW - padLeft - padRight - badgeExtraW)
            : undefined;
        const textMetrics = measurer.measure(text, mono, availW);
        let width = textMetrics.width + padLeft + padRight + badgeExtraW;
        let height = Math.max(
          measurer.lineHeight,
          textMetrics.height + decorInsets.top + decorInsets.bottom,
        );
        if (isPlaceholder || descriptor.surface === 'error') {
          width = Math.max(MIN_PLACEHOLDER_WIDTH, width);
          height = Math.max(MIN_PLACEHOLDER_HEIGHT, height);
        }
        return {
          ...base,
          size: { width, height },
          layout: 'leaf',
          padLeft,
          padRight,
          badgeExtraW,
          text,
          textMetrics,
          isEmptyContainer: false,
          measureMaxW: effectiveMaxW,
        };
      } finally {
        visiting.delete(nodeId);
      }
    }

    const rootMeasure = measureNode(rootId, maxWidthOption, maxHeightOption);

    function placeNode(
      m: MeasureNode,
      worldX: number,
      worldY: number,
      parentId: NodeId,
      forcedW?: number,
      forcedH?: number,
      kv?: KvPlacementOverride,
      dogEar = false,
    ): void {
      const rect: Rect = {
        x: worldX,
        y: worldY,
        width: forcedW ?? m.size.width,
        height: forcedH ?? m.size.height,
      };
      if (m.isCycle === true) {
        return;
      }
      const innerX = worldX + m.decorInsets.left;
      const innerY = worldY + m.decorInsets.top;
      const descriptor = m.descriptor;
      const box: LayoutNodeBox = {
        nodeId: m.nodeId,
        rect,
        parentId,
        ...(descriptor.container !== undefined
          ? { container: descriptor.container }
          : {}),
        ...(descriptor.columns !== undefined
          ? { columns: descriptor.columns }
          : {}),
        ...(descriptor.scalableRight !== undefined
          ? { scalableRight: descriptor.scalableRight }
          : {}),
        ...(descriptor.editable !== undefined
          ? { editable: descriptor.editable }
          : {}),
        ...(descriptor.customPainterId !== undefined
          ? { customPainterId: descriptor.customPainterId }
          : {}),
        ...(descriptor.domSlotId !== undefined
          ? { domSlotId: descriptor.domSlotId }
          : {}),
        descriptor,
      };
      orderedIndexById.set(m.nodeId, orderedBoxes.length);
      orderedBoxes.push(box);
      nodeBoxes.set(m.nodeId, box);
      if (m.layout === 'leaf') {
        leafMeasureMaxW.set(m.nodeId, m.measureMaxW);
      }

      let extras: LayoutNodeExtras = {
        decorInsets: m.decorInsets,
        ...(m.customPainter !== undefined
          ? { customPainter: m.customPainter }
          : {}),
        ...(descriptor.customPainterId !== undefined
          ? { customPainterId: descriptor.customPainterId }
          : {}),
        ...(m.domSlot !== undefined ? { domSlot: m.domSlot } : {}),
        ...(descriptor.domSlotId !== undefined
          ? { domSlotId: descriptor.domSlotId }
          : {}),
        ...(dogEar ? { commentDogEar: true } : {}),
        ...(m.isEmptyContainer === true ? { isEmptyContainer: true } : {}),
      };

      if (m.isCollapsible === true) {
        extras = {
          ...extras,
          foldRect: {
            x: worldX,
            y: worldY,
            width: DECOR_FOLD_GUTTER,
            height: Math.min(rect.height, measurer.lineHeight),
          },
        };
      }
      if (m.isCollapsed === true) {
        extras = { ...extras, isCollapsed: true };
      }
      if (m.collapsedPreview !== undefined) {
        extras = { ...extras, collapsedPreview: m.collapsedPreview };
      }

      const textMetrics = m.textMetrics;
      if (textMetrics !== undefined) {
        const textRect: Rect = {
          x: worldX + m.padLeft,
          y: worldY + m.decorInsets.top,
          width: Math.max(
            0,
            rect.width - m.padLeft - m.padRight - m.badgeExtraW,
          ),
          height: Math.max(
            0,
            rect.height - m.decorInsets.top - m.decorInsets.bottom,
          ),
        };
        const align = descriptor.align ?? 'left';
        let lastLineEndX: number;
        if (align === 'right') {
          lastLineEndX = textRect.x + textRect.width;
        } else if (align === 'center') {
          lastLineEndX =
            textRect.x + (textRect.width + textMetrics.lastLineWidth) / 2;
        } else {
          lastLineEndX = textRect.x + textMetrics.lastLineWidth;
        }
        const lastLineBaselineY =
          textRect.y +
          (textMetrics.lineCount - 1) * measurer.lineHeight +
          measurer.getBaselineOffset();
        extras = {
          ...extras,
          text: m.text ?? '',
          textRect,
          textMetrics,
          lastLineEndX,
          lastLineBaselineY,
          isEmptyContainer: m.isEmptyContainer === true,
        };
      }

      if (kv !== undefined) {
        extras = {
          ...extras,
          isKvKey: true,
          kvRowTop: kv.kvRowTop,
          kvRowBottom: kv.kvRowBottom,
          kvLabelHeight: kv.kvLabelHeight,
        };
      }

      const layoutMeta = m.commentLayout;
      if (layoutMeta?.matrixMetaLocal !== undefined) {
        const localMeta = layoutMeta.matrixMetaLocal;
        const matrixMeta: MatrixLayoutMeta = {
          cols: localMeta.cols,
          rowY: localMeta.rowY.map((y) => innerY + y),
          rowHeights: localMeta.rowHeights,
          colX: localMeta.colX.map((x) => innerX + x),
          colWidths: localMeta.colWidths,
          ...(localMeta.rowGroupTops !== undefined
            ? { rowGroupTops: localMeta.rowGroupTops.map((y) => innerY + y) }
            : {}),
          ...(localMeta.rowGroupBottoms !== undefined
            ? {
                rowGroupBottoms: localMeta.rowGroupBottoms.map(
                  (y) => innerY + y,
                ),
              }
            : {}),
        };
        extras = {
          ...extras,
          matrixMeta,
          ...(matrixMeta.rowGroupTops !== undefined
            ? { rowGroupTops: matrixMeta.rowGroupTops }
            : {}),
          ...(matrixMeta.rowGroupBottoms !== undefined
            ? { rowGroupBottoms: matrixMeta.rowGroupBottoms }
            : {}),
        };
      } else if (m.layout === 'matrix' && m.matrixResult !== undefined) {
        const matrixMeta: MatrixLayoutMeta = {
          cols: m.matrixResult.columns,
          rowY: m.matrixResult.rowY.map((y) => innerY + y),
          rowHeights: m.matrixResult.rowHeights,
          colX: m.matrixResult.colX.map((x) => innerX + x),
          colWidths: m.matrixResult.colWidths,
        };
        extras = { ...extras, matrixMeta };
      }
      if (layoutMeta?.kvMetaLocal !== undefined) {
        const local = layoutMeta.kvMetaLocal;
        const kvMeta: KvLayoutMeta = {
          rowTops: local.rowTops.map((y) => innerY + y),
          rowBottoms: local.rowBottoms.map((y) => innerY + y),
          rowGroupTops: local.rowGroupTops.map((y) => innerY + y),
          rowGroupBottoms: local.rowGroupBottoms.map((y) => innerY + y),
        };
        extras = {
          ...extras,
          kvMeta,
          rowGroupTops: kvMeta.rowGroupTops,
          rowGroupBottoms: kvMeta.rowGroupBottoms,
        };
      }
      if (layoutMeta?.stackMetaLocal !== undefined) {
        const local = layoutMeta.stackMetaLocal;
        const stackMeta: StackLayoutMeta = {
          rowGroupTops: local.rowGroupTops.map((y) => innerY + y),
          rowGroupBottoms: local.rowGroupBottoms.map((y) => innerY + y),
        };
        extras = {
          ...extras,
          stackMeta,
          rowGroupTops: stackMeta.rowGroupTops,
          rowGroupBottoms: stackMeta.rowGroupBottoms,
        };
      }

      nodeMeta.set(m.nodeId, extras);

      if (m.commentLayout !== undefined) {
        const layout = m.commentLayout;
        for (const cp of layout.commentPlaces) {
          const rectWorld: Rect = {
            x: innerX + cp.rect.x,
            y: innerY + cp.rect.y,
            width: cp.rect.width,
            height: cp.rect.height,
          };
          const commentBox = makeLayoutCommentBox(
            m.nodeId,
            cp.ownerNodeId,
            cp.placement,
            cp.visualMode,
            cp.descriptor,
            cp.measured,
            rectWorld,
          );
          registerCommentBox(commentBox, true);
        }
        if (
          m.layout === 'kv' ||
          m.layout === 'matrix' ||
          m.layout === 'table' ||
          m.layout === 'flow' ||
          m.layout === 'stack'
        ) {
          childrenMap.set(m.nodeId, m.childIds ?? []);
        }
        for (const childPlace of layout.childPlaces) {
          const childM = m.measuredChildren?.[childPlace.index];
          if (childM === undefined) continue;
          const childKv =
            childPlace.kv !== undefined
              ? {
                  kvRowTop: innerY + childPlace.kv.rowTop,
                  kvRowBottom: innerY + childPlace.kv.rowBottom,
                  kvLabelHeight: childPlace.kv.labelHeight,
                }
              : undefined;
          placeNode(
            childM,
            innerX + childPlace.x,
            innerY + childPlace.y,
            m.nodeId,
            childPlace.forcedWidth,
            childPlace.forcedHeight,
            childKv,
            childPlace.dogEar === true,
          );
        }
        if (m.layout === 'kv') {
          const childIds = m.childIds ?? [];
          const pairCount = Math.ceil(childIds.length / 2);
          for (let r = 0; r < pairCount; r++) {
            const keyId = childIds[r * 2];
            if (keyId === undefined) continue;
            const valueId = childIds[r * 2 + 1];
            for (const cp of layout.commentPlaces) {
              if (cp.placement !== 'leading') continue;
              if (cp.ownerNodeId !== keyId && cp.ownerNodeId !== valueId) {
                continue;
              }
              const rectWorld: Rect = {
                x: innerX + cp.rect.x,
                y: innerY + cp.rect.y,
                width: cp.rect.width,
                height: cp.rect.height,
              };
              let keyExtras = outerExtraRects.get(keyId);
              if (keyExtras === undefined) {
                keyExtras = [];
                outerExtraRects.set(keyId, keyExtras);
              }
              keyExtras.push(rectWorld);
              if (valueId !== undefined) {
                let valExtras = outerExtraRects.get(valueId);
                if (valExtras === undefined) {
                  valExtras = [];
                  outerExtraRects.set(valueId, valExtras);
                }
                valExtras.push(rectWorld);
              }
            }
          }
        }
        if (
          layout.gridLines !== undefined &&
          layout.gridLines.length > 0
        ) {
          gridLinesMap.set(
            m.nodeId,
            layout.gridLines.map((line) => ({
              x1: innerX + line.x1,
              y1: innerY + line.y1,
              x2: innerX + line.x2,
              y2: innerY + line.y2,
            })),
          );
        }
        return;
      }

      if (textMetrics !== undefined) {
        return;
      }

      if (m.danglingPlace !== undefined) {
        // Registered after child placement below for matrix/flow branches.
      }

      if (
        m.layout === 'kv' ||
        m.layout === 'matrix' ||
        m.layout === 'table' ||
        m.layout === 'flow' ||
        m.layout === 'stack'
      ) {
        childrenMap.set(m.nodeId, m.childIds ?? []);
      }

      if (m.layout === 'kv') {
        const kvResult = m.kvResult;
        const measuredChildren = m.measuredChildren;
        if (kvResult === undefined || measuredChildren === undefined) return;
        const lines: ContainerGridLine[] = [];
        if (kvResult.valueColWidth > 0) {
          const separatorX = innerX + kvResult.keyColWidth;
          lines.push({
            x1: separatorX,
            y1: innerY,
            x2: separatorX,
            y2: innerY + kvResult.height,
          });
        }
        for (let i = 0; i < kvResult.rows.length; i++) {
          const row = kvResult.rows[i];
          if (row === undefined) continue;
          const keyM = measuredChildren[row.rowIndex * 2];
          const valueM = measuredChildren[row.rowIndex * 2 + 1];
          if (keyM !== undefined) {
            placeNode(
              keyM,
              innerX + row.keyRect.x,
              innerY + row.keyRect.y,
              m.nodeId,
              row.keyRect.width,
              row.keyRect.height,
              {
                kvRowTop: innerY + row.rowTop,
                kvRowBottom: innerY + row.rowBottom,
                kvLabelHeight: row.keyLabelHeight,
              },
              keyM.descriptor.trailingComment !== undefined,
            );
          }
          if (valueM !== undefined && row.valueRect !== undefined) {
            placeNode(
              valueM,
              innerX + row.valueRect.x,
              innerY + row.valueRect.y,
              m.nodeId,
            );
          }
          if (i < kvResult.rows.length - 1) {
            const separatorY = innerY + row.rowBottom;
            lines.push({
              x1: innerX,
              y1: separatorY,
              x2: innerX + kvResult.width,
              y2: separatorY,
            });
          }
        }
        gridLinesMap.set(m.nodeId, lines);
        return;
      }

      if (m.layout === 'matrix') {
        const matrixResult = m.matrixResult;
        const measuredChildren = m.measuredChildren;
        if (matrixResult === undefined || measuredChildren === undefined) {
          return;
        }
        const lines: ContainerGridLine[] = [];
        for (let c = 0; c < matrixResult.colWidths.length - 1; c++) {
          const colX = matrixResult.colX[c];
          const colW = matrixResult.colWidths[c];
          if (colX === undefined || colW === undefined) continue;
          const separatorX = innerX + colX + colW;
          lines.push({
            x1: separatorX,
            y1: innerY,
            x2: separatorX,
            y2: innerY + matrixResult.height,
          });
        }
        for (let r = 0; r < matrixResult.rowHeights.length - 1; r++) {
          const rowY = matrixResult.rowY[r];
          const rowH = matrixResult.rowHeights[r];
          if (rowY === undefined || rowH === undefined) continue;
          const separatorY = innerY + rowY + rowH;
          lines.push({
            x1: innerX,
            y1: separatorY,
            x2: innerX + matrixResult.width,
            y2: separatorY,
          });
        }
        gridLinesMap.set(m.nodeId, lines);

        for (const cell of matrixResult.cells) {
          const childM = measuredChildren[cell.index];
          if (childM === undefined) continue;
          const multiColMatrix =
            (descriptor.columns ?? 1) > 1 || matrixResult.columns > 1;
          const childDogEar =
            multiColMatrix &&
            (childM.descriptor.leadingComment !== undefined ||
              childM.descriptor.trailingComment !== undefined);
          if (childM.textMetrics !== undefined) {
            placeNode(
              childM,
              innerX + cell.rect.x,
              innerY + cell.rect.y,
              m.nodeId,
              cell.rect.width,
              cell.rect.height,
              undefined,
              childDogEar,
            );
          } else {
            placeNode(
              childM,
              innerX + cell.rect.x,
              innerY + cell.rect.y,
              m.nodeId,
              undefined,
              undefined,
              undefined,
              childDogEar,
            );
          }
        }
        if (m.danglingPlace !== undefined) {
          const dp = m.danglingPlace;
          registerCommentBox(
            makeLayoutCommentBox(
              m.nodeId,
              dp.ownerNodeId,
              dp.placement,
              dp.visualMode,
              dp.descriptor,
              dp.measured,
              {
                x: innerX + dp.rect.x,
                y: innerY + dp.rect.y,
                width: dp.rect.width,
                height: dp.rect.height,
              },
            ),
            true,
          );
        }
        return;
      }

      if (m.layout === 'table') {
        const tableResult = m.tableResult;
        if (tableResult === undefined) return;
        const worldTable = translateDataTableLayout(
          tableResult,
          innerX,
          innerY,
        );
        tables.set(m.nodeId, worldTable);
        tableList.push(worldTable);
        if (m.danglingPlace !== undefined) {
          const dp = m.danglingPlace;
          registerCommentBox(
            makeLayoutCommentBox(
              m.nodeId,
              dp.ownerNodeId,
              dp.placement,
              dp.visualMode,
              dp.descriptor,
              dp.measured,
              {
                x: innerX + dp.rect.x,
                y: innerY + dp.rect.y,
                width: dp.rect.width,
                height: dp.rect.height,
              },
            ),
            true,
          );
        }
        return;
      }

      if (m.layout === 'flow' || m.layout === 'stack') {
        const measuredChildren = m.measuredChildren;
        if (measuredChildren === undefined) return;
        const placements = m.placements;
        if (placements === undefined) return;
        for (const placement of placements) {
          const childM = measuredChildren[placement.index];
          if (childM === undefined) continue;
          const flowDogEar =
            m.layout === 'flow' &&
            (childM.descriptor.leadingComment !== undefined ||
              childM.descriptor.trailingComment !== undefined);
          placeNode(
            childM,
            innerX + placement.rect.x,
            innerY + placement.rect.y,
            m.nodeId,
            undefined,
            undefined,
            undefined,
            flowDogEar,
          );
        }
        if (m.danglingPlace !== undefined) {
          const dp = m.danglingPlace;
          registerCommentBox(
            makeLayoutCommentBox(
              m.nodeId,
              dp.ownerNodeId,
              dp.placement,
              dp.visualMode,
              dp.descriptor,
              dp.measured,
              {
                x: innerX + dp.rect.x,
                y: innerY + dp.rect.y,
                width: dp.rect.width,
                height: dp.rect.height,
              },
            ),
            true,
          );
        }
      }
    }

    const rootDescriptor = rootMeasure.descriptor;
    let rootY = padding;
    const rootCommentBoxes: LayoutCommentBox[] = [];
    if (rootDescriptor.leadingComment !== undefined) {
      const wrapW = Math.min(
        COMMENT_LEADING_MAX_WIDTH,
        Math.max(COMMENT_MIN_WRAP_WIDTH, rootMeasure.size.width),
      );
      const measured = measureStripComment(
        rootDescriptor.leadingComment,
        wrapW,
      );
      const rect: Rect = {
        x: padding,
        y: padding,
        width: Math.max(rootMeasure.size.width, measured.width),
        height: measured.height,
      };
      rootCommentBoxes.push(
        makeLayoutCommentBox(
          rootId,
          rootId,
          'leading',
          'strip',
          rootDescriptor.leadingComment,
          measured,
          rect,
        ),
      );
      rootY = padding + measured.height + 2;
    }

    placeNode(rootMeasure, padding, rootY, NONE_ID);

    let maxRight = padding + rootMeasure.size.width;
    let maxBottom = rootY + rootMeasure.size.height;
    if (rootDescriptor.trailingComment !== undefined) {
      if (
        rootDescriptor.container !== undefined &&
        rootMeasure.isCollapsed !== true
      ) {
        const wrapW = Math.min(
          COMMENT_LEADING_MAX_WIDTH,
          Math.max(COMMENT_MIN_WRAP_WIDTH, rootMeasure.size.width),
        );
        const measured = measureStripComment(
          rootDescriptor.trailingComment,
          wrapW,
        );
        const rect: Rect = {
          x: padding,
          y: rootY + rootMeasure.size.height + 2,
          width: Math.max(rootMeasure.size.width, measured.width),
          height: measured.height,
        };
        rootCommentBoxes.push(
          makeLayoutCommentBox(
            rootId,
            rootId,
            'trailing',
            'strip',
            rootDescriptor.trailingComment,
            measured,
            rect,
          ),
        );
      } else {
        const measured = measureInlineComment(
          rootDescriptor.trailingComment,
        );
        const rect: Rect = {
          x: padding + rootMeasure.size.width + COMMENT_TRAILING_GAP,
          y: rootY,
          width: measured.width,
          height: measurer.lineHeight,
        };
        rootCommentBoxes.push(
          makeLayoutCommentBox(
            rootId,
            rootId,
            'trailing',
            'inline',
            rootDescriptor.trailingComment,
            measured,
            rect,
          ),
        );
      }
    }
    for (const box of rootCommentBoxes) {
      registerCommentBox(box, false);
      rootCommentsList.push(box);
      const right = box.rect.x + box.rect.width;
      const bottom = box.rect.y + box.rect.height;
      if (right > maxRight) maxRight = right;
      if (bottom > maxBottom) maxBottom = bottom;
    }
    const contentSize: Size = {
      width: maxRight + padding,
      height: maxBottom + padding,
    };

    this._nodeBoxes = nodeBoxes;
    this._orderedBoxes = orderedBoxes;
    this._orderedIndexById = orderedIndexById;
    this._leafMeasureMaxW = leafMeasureMaxW;
    this._childrenMap = childrenMap;
    this._nodeMeta = nodeMeta;
    this._tables = tables;
    this._tableList = tableList;
    this._gridLinesMap = gridLinesMap;
    this._rootId = rootId;
    this._contentSize = contentSize;
    this._measurer = measurer;
    this._reader = reader;
    this._rootComments = rootCommentsList;
    this._commentBoxesByKey = commentBoxesByKey;
    this._commentBoxesByOwner = commentBoxesByOwner;
    for (const list of commentBoxesByContainer.values()) {
      list.sort(
        (a, b) =>
          a.rect.y - b.rect.y ||
          a.rect.x - b.rect.x ||
          String(a.ownerNodeId).localeCompare(String(b.ownerNodeId)) ||
          a.placement.localeCompare(b.placement),
      );
    }
    this._commentBoxesByContainer = commentBoxesByContainer;
    this._allCommentBoxes = allCommentBoxesList;
    this._outerExtraRects = outerExtraRects;
    this._lastComputeMeta = {
      store,
      tape: reader.baseTape,
      sourceBytes: reader.sourceBytes,
      rootId,
      cacheKey: options?.layoutCacheKey ?? '',
      measurerFontSize: measurer.fontSize,
      measurerLineHeight: measurer.lineHeight,
      padding,
      maxWidth: maxWidthOption,
      maxHeight: maxHeightOption,
      wrapStrings: wrapStringsOption,
      customPainters,
      domSlots,
      rev: reader.rev,
      lastIncrementalHit: false,
    };
  }

  get contentSize(): Size {
    return this._contentSize;
  }

  get rootId(): NodeId {
    return this._rootId;
  }

  get measurer(): TextMeasurer {
    return this._measurer;
  }

  get lastReader(): DocReader | undefined {
    return this._reader;
  }

  getBox(nodeId: NodeId): LayoutNodeBox | undefined {
    return this._nodeBoxes.get(nodeId);
  }

  getExtras(nodeId: NodeId): LayoutNodeExtras | undefined {
    return this._nodeMeta.get(nodeId);
  }

  getTextRect(nodeId: NodeId, camera?: FrameCamera): Rect | undefined {
    const box = this._nodeBoxes.get(nodeId);
    if (box === undefined) return undefined;
    const extras = this._nodeMeta.get(nodeId);
    const baseTextRect = extras?.textRect;
    if (baseTextRect === undefined) return undefined;
    if (
      camera !== undefined &&
      extras?.isKvKey === true &&
      box.descriptor.stickyHeader !== false &&
      extras.kvRowTop !== undefined &&
      extras.kvRowBottom !== undefined &&
      extras.kvLabelHeight !== undefined
    ) {
      const stickyState = solveStickyLayout(this, camera);
      const kvGeom = stickyState.kvKeys.get(nodeId);
      const stickyY =
        kvGeom !== undefined
          ? kvGeom.stickyY
          : computeVirtualStickyY(
              camera.y,
              extras.kvRowTop,
              extras.kvRowBottom,
              extras.kvLabelHeight,
              Math.max(2, stickyState.blockTopInset),
            );
      return {
        x: baseTextRect.x,
        y: stickyY,
        width: baseTextRect.width,
        height: extras.kvLabelHeight,
      };
    }
    return baseTextRect;
  }

  getChildren(nodeId: NodeId): readonly NodeId[] {
    return this._childrenMap.get(nodeId) ?? EMPTY_NODE_IDS;
  }

  getCellRect(
    tableId: NodeId,
    rowId: NodeId,
    colKey: string,
  ): Rect | undefined {
    return this._tables.get(tableId)?.getCellRect(rowId, colKey);
  }

  getTableRegion(tableId: NodeId): DataTableLayoutResult | undefined {
    return this._tables.get(tableId);
  }

  allBoxes(): readonly LayoutNodeBox[] {
    return this._orderedBoxes;
  }

  tableRegions(): readonly DataTableLayoutResult[] {
    return this._tableList;
  }

  getContainerGridLines(nodeId: NodeId): readonly ContainerGridLine[] {
    return this._gridLinesMap.get(nodeId) ?? EMPTY_GRID_LINES;
  }

  getRootComments(): readonly LayoutCommentBox[] {
    return this._rootComments;
  }

  getCommentBox(
    ownerNodeId: NodeId,
    placement: CommentPlacement,
  ): LayoutCommentBox | undefined {
    return this._commentBoxesByKey.get(`${String(ownerNodeId)}:${placement}`);
  }

  getCommentBoxesForNode(ownerNodeId: NodeId): readonly LayoutCommentBox[] {
    return this._commentBoxesByOwner.get(ownerNodeId) ?? EMPTY_COMMENT_BOXES;
  }

  getCommentBoxesForContainer(containerId: NodeId): readonly LayoutCommentBox[] {
    return (
      this._commentBoxesByContainer.get(containerId) ?? EMPTY_COMMENT_BOXES
    );
  }

  hitTestContainerComments(
    containerId: NodeId,
    worldX: number,
    worldY: number,
  ): LayoutCommentBox | undefined {
    const list = this._commentBoxesByContainer.get(containerId);
    if (list === undefined || list.length === 0) return undefined;
    let lo = 0;
    let hi = list.length - 1;
    let upper = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const box = list[mid];
      if (box !== undefined && box.rect.y <= worldY) {
        upper = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (upper < 0) return undefined;
    const upperBox = list[upper];
    if (upperBox === undefined) return undefined;
    const bandY = upperBox.rect.y;
    // Find the start of the equal-y band around the binary-search hit.
    let bandLo = 0;
    let bandHi = upper;
    while (bandLo < bandHi) {
      const mid = (bandLo + bandHi) >> 1;
      const box = list[mid];
      if (box !== undefined && box.rect.y < bandY) {
        bandLo = mid + 1;
      } else {
        bandHi = mid;
      }
    }
    for (let i = upper; i >= bandLo; i--) {
      const box = list[i];
      if (box !== undefined && pointInRect(worldX, worldY, box.rect)) {
        return box;
      }
    }
    // Check any immediately preceding tall boxes that may still overlap y.
    for (let i = bandLo - 1; i >= 0; i--) {
      const box = list[i];
      if (box === undefined) continue;
      if (box.rect.y + box.rect.height <= worldY) break;
      if (pointInRect(worldX, worldY, box.rect)) return box;
    }
    return undefined;
  }

  getAllCommentBoxes(): readonly LayoutCommentBox[] {
    return this._allCommentBoxes;
  }

  getOuterRect(nodeId: NodeId): Rect | undefined {
    const box = this._nodeBoxes.get(nodeId);
    if (box === undefined) return undefined;
    const rects: Rect[] = [box.rect];
    const owned = this._commentBoxesByOwner.get(nodeId);
    if (owned !== undefined) {
      for (const comment of owned) {
        if (
          comment.placement === 'leading' ||
          (comment.placement === 'trailing' &&
            comment.visualMode === 'strip')
        ) {
          rects.push(comment.rect);
        }
      }
    }
    const extra = this._outerExtraRects.get(nodeId);
    if (extra !== undefined) {
      for (const rect of extra) rects.push(rect);
    }
    return unionRectsForOuter(rects);
  }

  hitTest(
    worldX: number,
    worldY: number,
    camera: FrameCamera,
    stickyState?: StickyFrameState,
  ): HitTarget {
    return hitTestLayout(this, worldX, worldY, camera, stickyState);
  }

  hitTestNearestNode(
    worldX: number,
    worldY: number,
    camera: FrameCamera,
    options?: NearestNodeHitOptions,
  ): Extract<HitTarget, { readonly kind: 'node' }> | null {
    return hitTestNearestNodeImpl(this, worldX, worldY, camera, options);
  }
}
