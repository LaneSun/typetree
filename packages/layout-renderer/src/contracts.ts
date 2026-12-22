import type {
  DocReader,
  DocStore,
  NodeId,
  SemanticSelection,
} from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import { createServiceKey } from '@typetree/kernel';

// ---------------------------------------------------------------------------
// Basic Geometry & Camera
// ---------------------------------------------------------------------------

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FrameCamera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

// ---------------------------------------------------------------------------
// Visual Grammar: Theme Hues, Frame Surfaces, Decorations & Containers
// ---------------------------------------------------------------------------

export type BuiltinHueName =
  | 'neutral'
  | 'cyan'
  | 'blue'
  | 'green'
  | 'amber'
  | 'purple'
  | 'red';

export type HueRef = BuiltinHueName | (string & {});

export interface ColorSpec {
  readonly hue: number; // OKLCH hue degrees (0..360)
  readonly sat?: number; // chroma scale multiplier, default 1 (0 for neutral)
  readonly lum?: number; // lightness multiplier, default 1
}

export interface ResolvedHueColors {
  readonly fg: string;
  readonly bg: string;
  readonly stroke: string;
  readonly fill: string;
}

export type FrameSurface =
  | 'none'
  | 'inline'
  | 'fill'
  | 'bg'
  | 'code'
  | 'badge'
  | 'placeholder'
  | 'error'
  | 'comment';

export type FrameDecorKind =
  | 'none'
  | 'hint-bar'
  | 'sbracket'
  | 'cbracket'
  | 'pbracket'
  | 'abracket'
  | 'quotes'
  | 'arrow'
  | 'tag-pill'
  | 'fold-chevron'
  | 'comment-bar'
  | 'comment-dog-ear';

export type CommentPlacement = 'leading' | 'trailing' | 'dangling';
export type CommentSyntaxStyle = 'line' | 'block';
export type CommentVisualMode = 'strip' | 'inline' | 'dog-ear' | 'row-bar';

export interface NodeCommentDescriptor {
  readonly text: string;
  readonly raw?: string;
  readonly prefix: string;
  readonly suffix?: string;
  readonly style?: CommentSyntaxStyle;
  readonly editable?: boolean;
  readonly ownerNodeId?: NodeId;
  readonly expanded?: boolean;
}

export interface TableCellCommentSummary {
  readonly leading?: NodeCommentDescriptor;
  readonly trailing?: NodeCommentDescriptor;
  readonly leadingTargetNodeId?: NodeId;
  readonly trailingTargetNodeId?: NodeId;
}

export interface CommentTargetKey {
  readonly ownerNodeId: NodeId;
  readonly placement: CommentPlacement;
}

export interface LayoutCommentBox {
  readonly ownerNodeId: NodeId;
  readonly placement: CommentPlacement;
  readonly containerId: NodeId;
  readonly rect: Rect;
  readonly textRect: Rect;
  readonly visualMode: CommentVisualMode;
  readonly descriptor: NodeCommentDescriptor;
  readonly displayText: string;
  readonly lineCount: number;
  readonly totalLineCount: number;
  readonly isTruncated: boolean;
  readonly expandHintText?: string;
}

export interface NearestNodeHitOptions {
  readonly mode?: 'drag' | 'seam';
  readonly maxSeamDistanceWorld?: number;
  readonly stickyState?: StickyFrameState;
}

export interface ColReorderGuide {
  readonly tableId: NodeId;
  readonly colKey: string;
  readonly title: string;
  readonly sourceRect: Rect;
  readonly ghostRect: Rect;
  readonly dropLineX: number;
  readonly dropLineY1: number;
  readonly dropLineY2: number;
  readonly showDropLine: boolean;
}

export type ContainerKind =
  | 'kv-grid'
  | 'matrix-grid'
  | 'data-table'
  | 'inline-flow'
  | 'stack';

export type TextAlign = 'left' | 'right' | 'center';

export type SceneRenderLayer =
  | 'body'
  | 'sticky-1d'
  | 'sticky-2d'
  | 'sticky-ancestor';

export const Z_LAYERS = {
  bgCanvas: 1,
  bodyDom: 2,
  bodyOverlay: 3,
  stickyCanvas: 4,
  stickyDom: 5,
  scrollbars: 15,
  inlineEditor: 20,
  completionPopup: 30,
} as const;

// ---------------------------------------------------------------------------
// Level A / B / C Plugin Rendering Descriptors (Main-Thread Zero-Copy)
// ---------------------------------------------------------------------------

export interface TableColumnDef {
  readonly key: string;
  readonly title: string;
  readonly width?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly align?: TextAlign;
  readonly isExtra?: boolean;
  readonly pinned?: 'left';
}

export interface TableFooterCell {
  readonly text: string;
  readonly align?: TextAlign;
  readonly hue?: HueRef;
  readonly tooltip?: string;
}

export interface DataTableMeta {
  readonly columns: readonly TableColumnDef[];
  readonly rowIds: readonly NodeId[];
  readonly totalRows: number;
  readonly hasExtraData?: boolean;
  readonly maxPreviewRows?: number;
  readonly sortKey?: string;
  readonly sortDir?: 'asc' | 'desc';
  readonly extraCounts?: ReadonlyMap<NodeId, number>;
  readonly getExtraCount?: (rowId: NodeId) => number;
  readonly getCellNodeId?: (rowId: NodeId, colKey: string) => NodeId | undefined;
  readonly getCellText?: (rowId: NodeId, colKey: string) => string;
  readonly getCellHue?: (rowId: NodeId, colKey: string) => HueRef | undefined;
  readonly isGhostCell?: (rowId: NodeId, colKey: string) => boolean;
  readonly footerSummary?: Readonly<Record<string, TableFooterCell>>;
  readonly footerHeight?: number;
  readonly frozenLeftCols?: number;
  readonly stickyHeader?: boolean;
  readonly stickyFooter?: boolean;
  readonly getCellDiagnostic?: (
    rowId: NodeId,
    colKey: string,
  ) => 'error' | 'warning' | undefined;
  readonly getCellComment?: (
    rowId: NodeId,
    colKey: string,
  ) => TableCellCommentSummary | undefined;
  readonly getRowComment?: (rowId: NodeId) => TableCellCommentSummary | undefined;
}

export type TableRegionMeta = DataTableMeta;

export interface PrimitiveDescriptor {
  readonly nodeId: NodeId;
  readonly surface: FrameSurface;
  readonly decor: FrameDecorKind;
  readonly hue: HueRef;
  readonly container?: ContainerKind;
  readonly columns?: number; // for matrix-grid
  readonly text?: string;
  readonly multiline?: boolean;
  readonly wrappable?: boolean;
  readonly align?: TextAlign;
  readonly mono?: boolean;
  readonly placeholderText?: string; // e.g. '{}', '[]', '∅'
  readonly tagText?: string; // for tag-pill or key arrow
  readonly stickyHeader?: boolean; // virtual sticky for KV-Grid left column
  readonly showArrow?: boolean; // right-aligned '→' on key cells
  readonly editable?: boolean;
  readonly scalableRight?: boolean; // enables right column-scaler handle
  readonly tableMeta?: DataTableMeta;
  readonly children?: readonly NodeId[];
  readonly customPainterId?: string; // Level B painter hook
  readonly domSlotId?: string; // Level C DOM slot hook
  readonly badgeText?: string;
  readonly diagnosticSeverity?: 'error' | 'warning';
  readonly collapsible?: boolean;
  readonly collapsed?: boolean;
  readonly collapsedSummary?: string;
  readonly collapsedPreview?: string;
  readonly booleanPill?: boolean;
  readonly stickyTitle?: string;
  readonly stickySummary?: string;
  readonly leadingComment?: NodeCommentDescriptor;
  readonly trailingComment?: NodeCommentDescriptor;
  readonly danglingComment?: NodeCommentDescriptor;
}

export type DescribeParentSlot =
  | { readonly kind: 'mapping-value'; readonly key: string }
  | { readonly kind: 'sequence-item'; readonly index: number };

export type NodeDescriber = (
  reader: DocReader,
  nodeId: NodeId,
  store?: DocStore,
  parentSlot?: DescribeParentSlot,
) => PrimitiveDescriptor;

export interface CustomPainter {
  readonly id: string;
  readonly cachePolicy?: 'none' | 'offscreen-bitmap' | 'tiled-512';
  measure(
    reader: DocReader,
    nodeId: NodeId,
    maxWidth: number,
    maxHeight: number,
  ): Size;
  paint(
    ctx: CanvasRenderingContext2D,
    rect: Rect,
    reader: DocReader,
    nodeId: NodeId,
    palette: ThemePaletteSnapshot,
  ): void;
  hitTest?(
    localX: number,
    localY: number,
    rect: Rect,
    reader: DocReader,
    nodeId: NodeId,
  ): HitTarget | null;
}

export interface DomSlotDescriptor {
  readonly poolKey: string;
  readonly fastScrollFallback?: 'placeholder' | 'live';
  readonly styleSheet?: CSSStyleSheet;
  measure(reader: DocReader, nodeId: NodeId, maxWidth: number): Size;
  mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void;
  update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void;
  unmount(el: HTMLElement): void;
}

// ---------------------------------------------------------------------------
// Compiled SceneIRPacket (Produced by LayoutArena, Consumed by IRenderer)
// ---------------------------------------------------------------------------

export interface SceneFrameRect {
  readonly nodeId: NodeId;
  readonly rect: Rect;
  readonly surface: FrameSurface;
  readonly hue: HueRef;
  readonly layer?: SceneRenderLayer;
  readonly isGhost?: boolean;
  readonly isHeader?: boolean;
  readonly isFooter?: boolean;
  readonly booleanPill?: boolean;
  readonly diagnosticSeverity?: 'error' | 'warning';
  readonly customPainterId?: string;
  readonly domSlotId?: string;
  readonly isCollapsedChip?: boolean;
  readonly isHovered?: boolean;
  readonly badgeText?: string;
  readonly showArrow?: boolean;
  readonly badgeAnchorY?: number;
  readonly hasWidget?: boolean;
  readonly commentPlacement?: CommentPlacement;
  readonly gutterTop?: number;
  readonly gutterLeft?: number;
}

export interface SceneDecor {
  readonly nodeId: NodeId;
  readonly kind: FrameDecorKind;
  readonly rect: Rect;
  readonly hue: HueRef;
  readonly layer?: SceneRenderLayer;
  /** For multiline paired quotes: exact end x/y of last text line. */
  readonly lastLineEndX?: number;
  readonly lastLineBaselineY?: number;
  readonly label?: string;
  readonly collapsed?: boolean;
  readonly isHovered?: boolean;
  readonly hideClosingQuote?: boolean;
  readonly commentPlacement?: CommentPlacement;
  readonly hasDiagnostic?: boolean;
}

export interface SceneTextRun {
  readonly nodeId: NodeId;
  readonly rect: Rect;
  readonly text: string;
  readonly hue: HueRef;
  readonly mono: boolean;
  readonly align: TextAlign;
  readonly multiline: boolean;
  readonly wrappedLines?: readonly string[];
  readonly layer?: SceneRenderLayer;
  readonly isPlaceholder?: boolean;
  readonly isGhost?: boolean;
  readonly isSticky?: boolean;
  readonly isError?: boolean;
  readonly showArrow?: boolean;
  readonly colKey?: string;
  readonly rowId?: NodeId;
  readonly badgeText?: string;
  readonly collapsedPreview?: string;
  readonly isCollapsedChip?: boolean;
  readonly isComment?: boolean;
  readonly commentPlacement?: CommentPlacement;
  readonly commentPrefix?: string;
  readonly commentSuffix?: string;
  readonly commentExpandHint?: string;
  readonly gutterTop?: number;
  readonly gutterLeft?: number;
}

export interface SceneWidgetSlot {
  readonly nodeId: NodeId;
  readonly domSlotId: string;
  readonly rect: Rect;
}

export interface SceneGridLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly color: string;
  readonly layer?: SceneRenderLayer;
}

export interface StickyBlockHeader {
  readonly nodeId: NodeId;
  readonly depth: number;
  readonly label: string;
  readonly summary?: string;
  readonly hue: HueRef;
  readonly decor: FrameDecorKind;
  readonly rect: Rect;
  readonly foldRect?: Rect;
  readonly blockRect: Rect;
}

export interface StickyTableGeometry {
  readonly tableId: NodeId;
  readonly headerY: number;
  readonly isHeaderSticky: boolean;
  readonly footerY?: number;
  readonly isFooterSticky: boolean;
  readonly frozenColCount: number;
  readonly frozenOriginX: number;
  readonly frozenWidth: number;
  readonly isLeftFrozen: boolean;
  readonly headerBandRect?: Rect;
  readonly footerBandRect?: Rect;
  readonly frozenBandRect?: Rect;
  readonly topLeftCornerRect?: Rect;
  readonly bottomLeftCornerRect?: Rect;
}

export interface StickyKvKeyGeometry {
  readonly nodeId: NodeId;
  readonly stickyY: number;
  readonly deltaY: number;
  readonly isSticky: boolean;
  readonly visualRect: Rect;
  readonly foldRect?: Rect;
}

export interface ViewportSafeInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface StickyOcclusionRect {
  readonly rect: Rect;
  readonly layer: SceneRenderLayer;
}

export interface StickyFrameState {
  readonly blockHeaders: readonly StickyBlockHeader[];
  readonly blockTopInset: number;
  readonly topOverlayInset?: number;
  readonly tables: ReadonlyMap<NodeId, StickyTableGeometry>;
  readonly kvKeys: ReadonlyMap<NodeId, StickyKvKeyGeometry>;
  readonly occlusionRects: readonly StickyOcclusionRect[];
  readonly hasActiveSticky: boolean;
  getSafeInsetsForRect(
    targetWorldRect: Rect,
    tableId?: NodeId,
  ): ViewportSafeInsets;
}

export interface SceneIRPacket {
  readonly rev: number;
  readonly contentSize: Size;
  readonly frames: readonly SceneFrameRect[];
  readonly decors: readonly SceneDecor[];
  readonly textRuns: readonly SceneTextRun[];
  readonly widgetSlots: readonly SceneWidgetSlot[];
  readonly gridLines: readonly SceneGridLine[];
  readonly sticky?: StickyFrameState;
}

// ---------------------------------------------------------------------------
// LayoutReader & Hit-Testing
// ---------------------------------------------------------------------------

export type HandleKind =
  | 'edge-top'
  | 'edge-bottom'
  | 'edge-left'
  | 'edge-right'
  | 'scaler-right'
  | 'corner-tl'
  | 'corner-tr'
  | 'corner-bl'
  | 'corner-br';

export type HitTarget =
  | { readonly kind: 'none' }
  | { readonly kind: 'handle'; readonly handle: HandleKind; readonly nodeIds: readonly NodeId[] }
  | { readonly kind: 'node'; readonly nodeId: NodeId; readonly rect: Rect; readonly editable: boolean }
  | {
      readonly kind: 'cell';
      readonly tableId: NodeId;
      readonly rowId: NodeId;
      readonly colKey: string;
      readonly cellNodeId?: NodeId;
      readonly isGhost: boolean;
      readonly rect: Rect;
    }
  | { readonly kind: 'table-header'; readonly tableId: NodeId; readonly colKey: string; readonly rect: Rect }
  | { readonly kind: 'extra-badge'; readonly tableId: NodeId; readonly rowId: NodeId; readonly rect: Rect }
  | { readonly kind: 'drill-down'; readonly nodeId: NodeId; readonly rect: Rect }
  | { readonly kind: 'fold-toggle'; readonly nodeId: NodeId; readonly collapsed: boolean; readonly rect: Rect }
  | {
      readonly kind: 'table-col-resize';
      readonly tableId: NodeId;
      readonly colKey: string;
      readonly colIndex: number;
      readonly currentWidth: number;
      readonly minWidth: number;
      readonly maxWidth: number;
      readonly rect: Rect;
    }
  | { readonly kind: 'table-summary'; readonly tableId: NodeId; readonly colKey: string; readonly rect: Rect }
  | { readonly kind: 'sticky-ancestor'; readonly nodeId: NodeId; readonly rect: Rect }
  | {
      readonly kind: 'comment';
      readonly ownerNodeId: NodeId;
      readonly placement: CommentPlacement;
      readonly rect: Rect;
      readonly textRect: Rect;
      readonly visualMode: CommentVisualMode;
      readonly isTruncated: boolean;
      readonly editable: boolean;
    };

export interface LayoutNodeBox {
  readonly nodeId: NodeId;
  readonly rect: Rect;
  readonly parentId: NodeId;
  readonly container?: ContainerKind;
  readonly columns?: number;
  readonly scalableRight?: boolean;
  readonly editable?: boolean;
  readonly customPainterId?: string;
  readonly domSlotId?: string;
  readonly descriptor: PrimitiveDescriptor;
}

export interface LayoutReader {
  readonly contentSize: Size;
  getBox(nodeId: NodeId): LayoutNodeBox | undefined;
  getCellRect(tableId: NodeId, rowId: NodeId, colKey: string): Rect | undefined;
  getTextRect?(nodeId: NodeId, camera?: FrameCamera): Rect | undefined;
  hitTest(worldX: number, worldY: number, camera: FrameCamera): HitTarget;
  hitTestNearestNode?(
    worldX: number,
    worldY: number,
    camera: FrameCamera,
    options?: NearestNodeHitOptions,
  ): Extract<HitTarget, { readonly kind: 'node' }> | null;
  getCommentBox?(
    ownerNodeId: NodeId,
    placement: CommentPlacement,
  ): LayoutCommentBox | undefined;
  getCommentBoxesForNode?(ownerNodeId: NodeId): readonly LayoutCommentBox[];
  getOuterRect?(nodeId: NodeId): Rect | undefined;
}

// ---------------------------------------------------------------------------
// Selection Overlay & Floating IME InlineEditor
// ---------------------------------------------------------------------------

export interface HandleGeometry {
  readonly kind: HandleKind;
  readonly rect: Rect;
  readonly hitRect: Rect;
  readonly cursor: string;
}

export interface OverlayRangeVisual {
  readonly bounds: Rect;
  readonly nodeRects: readonly Rect[];
  readonly nodeIds: readonly NodeId[];
  readonly showBoxes: boolean;
  readonly contiguousFill?: boolean;
  readonly gutterTop?: number;
  readonly gutterLeft?: number;
  readonly handles: readonly HandleGeometry[];
  readonly scalerBadge?: string; // e.g. '×6' while dragging
  readonly focused: boolean;
}

export interface OverlayCursorVisual {
  readonly orientation: 'vertical' | 'horizontal';
  readonly x: number;
  readonly y: number;
  readonly length: number;
  readonly focused: boolean;
}

export interface ColResizeGuide {
  readonly x: number;
  readonly y1: number;
  readonly y2: number;
}

export interface EditingCellKey {
  readonly tableId: NodeId;
  readonly rowId: NodeId;
  readonly colKey: string;
}

export interface RenderHoverState {
  readonly hoveredFoldNodeId?: NodeId | null;
  readonly editingNodeId?: NodeId | null;
  readonly editingCellKey?: EditingCellKey | null;
  readonly hoveredComment?: CommentTargetKey | null;
  readonly editingComment?: CommentTargetKey | null;
}

export interface OverlayState {
  readonly range: OverlayRangeVisual | null;
  readonly cursor: OverlayCursorVisual | null;
  readonly hoveredHandle: HandleKind | null;
  readonly activeHandle: HandleKind | null;
  readonly searchHighlights: readonly Rect[];
  readonly activeSearchHighlight: Rect | null;
  readonly colResizeGuide?: ColResizeGuide | null;
  readonly hoveredFoldNodeId?: NodeId | null;
  readonly colReorderGuide?: ColReorderGuide | null;
  readonly hoveredComment?: CommentTargetKey | null;
}

export interface InlineCompletionItem {
  readonly label: string;
  readonly insertText: string;
  readonly detail?: string;
  readonly badge?: string;
  readonly kind?: 'key' | 'value' | 'snippet';
}

export interface InlineNumericStep {
  readonly step: number;
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  readonly bigint?: boolean;
}

export interface InlineEditRequest {
  readonly nodeId: NodeId;
  readonly rect: Rect;
  readonly initialText: string;
  readonly multiline: boolean;
  readonly mono: boolean;
  readonly hue: HueRef;
  readonly align?: TextAlign;
  readonly validate?: (nextText: string) => string | null; // returns error msg or null
  readonly onCommit: (nextText: string) => void;
  readonly onCancel?: () => void;
  readonly onHeightChange?: (nextHeight: number) => void;
  readonly numericStep?: InlineNumericStep;
  readonly completions?: (query: string) => readonly InlineCompletionItem[];
  readonly onAcceptCompletion?: (item: InlineCompletionItem) => void;
  readonly onTabCommit?: (direction: 1 | -1, nextText: string) => void;
  readonly portalRoot?: HTMLElement;
  readonly forceMultiline?: boolean;
  readonly textRect?: Rect;
  readonly onInvalidBlur?: (error: string) => void;
  readonly styleVariant?: 'default' | 'comment';
  readonly prefixText?: string;
}

// ---------------------------------------------------------------------------
// Theme Palette Snapshot, Profiler & Pluggable IRenderer
// ---------------------------------------------------------------------------

export interface ThemePaletteSnapshot {
  readonly mode: 'dark' | 'light';
  readonly bg: string;
  readonly bgSunken: string;
  readonly bgElevated: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly fg: string;
  readonly fgBright: string;
  readonly fgMuted: string;
  readonly selection: string;
  readonly selectionFill: string;
  readonly cursorAccent: string;
  readonly searchHighlight: string;
  readonly searchActive: string;
  readonly radius: number;
  readonly fontMono: string;
  readonly fontSans: string;
  readonly fontSizePx: number;
  readonly lineHeightPx: number;
  readonly commentFg?: string;
  readonly commentSigil?: string;
  readonly commentBg?: string;
  readonly commentBgHover?: string;
  readonly commentBar?: string;
  readonly commentMarker?: string;
  resolveHue(hue: HueRef): ResolvedHueColors;
}

export interface FrameBudgetSample {
  readonly frameMs: number;
  readonly layoutMs: number;
  readonly paintMs: number;
  readonly domPoolActive: number;
  readonly slowPluginId?: string;
  readonly slowPluginMs?: number;
}

export interface RenderFrameProfiler {
  onFrame(sample: FrameBudgetSample): void;
  onPluginCircuitBreak?(pluginId: string, error: unknown): void;
}

export interface IRenderer {
  readonly id: string;
  attach(host: HTMLElement): void;
  resize(width: number, height: number, dpr: number): void;
  commitFrame(
    camera: FrameCamera,
    packet: SceneIRPacket,
    overlay: OverlayState,
    palette: ThemePaletteSnapshot,
    reader?: DocReader,
  ): void;
  detach(): void;
}

export interface ViewportControllerCallbacks {
  onSelectionChange?(sel: SemanticSelection | null): void;
  onContextMenu?(clientX: number, clientY: number, target: HitTarget): void;
  onDoubleClick?(target: HitTarget): void;
  onEdgeCollapse?(handle: HandleKind, nodeIds: readonly NodeId[]): void;
  onColumnScale?(nodeIds: readonly NodeId[], deltaCols: number, previewCols: number): void;
  onColumnScaleCommit?(nodeIds: readonly NodeId[], targetCols: number): void;
  onDrillDown?(nodeId: NodeId): void;
  onExtraBadgeClick?(tableId: NodeId, rowId: NodeId, rect: Rect): void;
  onTableHeaderClick?(tableId: NodeId, colKey: string, rect: Rect): void;
  onFoldToggle?(nodeId: NodeId, collapsed: boolean, recursive?: boolean): void;
  onTableColumnResize?(tableId: NodeId, colKey: string, previewWidth: number): void;
  onTableColumnResizeCommit?(tableId: NodeId, colKey: string, finalWidth: number): void;
  onTableColumnAutoFit?(tableId: NodeId, colKey: string): void;
  onTableSummaryClick?(tableId: NodeId, colKey: string, rect: Rect): void;
  onArmedClick?(target: HitTarget): void;
  onStickyAncestorClick?(nodeId: NodeId, rect: Rect): void;
  onTableColumnReorder?(tableId: NodeId, colKey: string, fromIndex: number, toIndex: number): void;
  onTableColumnResizeCancel?(tableId: NodeId, colKey: string): void;
  onColumnScaleCancel?(nodeIds: readonly NodeId[]): void;
  onHoverCommentChange?(target: CommentTargetKey | null): void;
  onCommentClick?(target: Extract<HitTarget, { readonly kind: 'comment' }>, opts: { readonly armed: boolean; readonly altKey: boolean }): void;
  onCommentDoubleClick?(target: Extract<HitTarget, { readonly kind: 'comment' }>): void;
}

export const RendererServiceKey = createServiceKey<IRenderer>('typetree.renderer');
