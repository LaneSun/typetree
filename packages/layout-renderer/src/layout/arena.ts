import { NONE_ID } from '@typetree/core';
import type { DocReader, DocStore, NodeId } from '@typetree/core';
import type {
  CustomPainter,
  DomSlotDescriptor,
  FrameCamera,
  HitTarget,
  LayoutNodeBox,
  LayoutReader,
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
import { hitTestLayout } from './hit-test.js';
import { solveStickyLayout, type StickySolverConfig } from './sticky-solver.js';
import {
  CELL_PAD_X,
  COLLAPSED_PREVIEW_GAP,
  COLLAPSED_PREVIEW_MAX_WIDTH,
  DECOR_FOLD_GUTTER,
  MIN_PLACEHOLDER_HEIGHT,
  MIN_PLACEHOLDER_WIDTH,
  TextMeasurer,
  getDecorInsets,
  truncateTextToWidth,
  type DecorInsets,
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

export interface LayoutOptions {
  readonly rootId?: NodeId; // default reader.rootId
  readonly store?: DocStore; // forwarded to describer(reader, nodeId, store)
  readonly measurer?: TextMeasurer;
  readonly customPainters?: ReadonlyMap<string, CustomPainter>;
  readonly domSlots?: ReadonlyMap<string, DomSlotDescriptor>;
  readonly padding?: number; // outer canvas padding around root, default 8
  readonly maxWidth?: number;
  readonly maxHeight?: number;
}

export interface ContainerGridLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface MatrixLayoutMeta {
  readonly cols: number;
  readonly rowY: readonly number[];
  readonly rowHeights: readonly number[];
  readonly colX: readonly number[];
  readonly colWidths: readonly number[];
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
  readonly matrixMeta?: MatrixLayoutMeta;
  readonly foldRect?: Rect;
  readonly isCollapsed?: boolean;
  readonly collapsedPreview?: string;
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
  readonly childIds?: readonly NodeId[];
  readonly measuredChildren?: readonly MeasureNode[];
  readonly kvResult?: KvGridResult;
  readonly matrixResult?: MatrixGridResult;
  readonly tableResult?: DataTableLayoutResult;
  readonly placements?: readonly ContainerPlacement[];
}

const EMPTY_NODE_IDS: readonly NodeId[] = [];
const EMPTY_GRID_LINES: readonly ContainerGridLine[] = [];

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

  constructor(measurer?: TextMeasurer) {
    this._measurer = measurer ?? new TextMeasurer();
  }

  setStickyConfig(config: StickySolverConfig | undefined): void {
    this._stickyConfig = config;
  }

  getStickyConfig(): StickySolverConfig | undefined {
    return this._stickyConfig;
  }

  compute(
    reader: DocReader,
    describer: NodeDescriber,
    options?: LayoutOptions,
  ): void {
    const measurer = options?.measurer ?? this._measurer;
    const rootId = options?.rootId ?? reader.rootId;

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
      return;
    }

    const nodeBoxes = new Map<NodeId, LayoutNodeBox>();
    const orderedBoxes: LayoutNodeBox[] = [];
    const childrenMap = new Map<NodeId, readonly NodeId[]>();
    const nodeMeta = new Map<NodeId, LayoutNodeExtras>();
    const tables = new Map<NodeId, DataTableLayoutResult>();
    const tableList: DataTableLayoutResult[] = [];
    const gridLinesMap = new Map<NodeId, readonly ContainerGridLine[]>();

    const maxWidthOption = options?.maxWidth;
    const maxHeightOption = options?.maxHeight;
    const customPainters = options?.customPainters;
    const domSlots = options?.domSlots;
    const store = options?.store;
    const rawPadding = options?.padding ?? 8;
    const padding = Math.max(0, rawPadding);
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

    function measureNode(
      nodeId: NodeId,
      maxW: number | undefined,
      maxH: number | undefined,
    ): MeasureNode {
      if (visiting.has(nodeId)) {
        return makeCyclePlaceholder(nodeId);
      }
      visiting.add(nodeId);
      try {
        const descriptor = describer(reader, nodeId, store);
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
          const size: Size = {
            width:
              Math.max(0, raw.width) + decorInsets.left + decorInsets.right,
            height:
              Math.max(measurer.lineHeight, raw.height) +
              decorInsets.top +
              decorInsets.bottom,
          };
          return { ...base, size, layout: 'dom-slot' };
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
          const size: Size = {
            width:
              Math.max(0, raw.width) + decorInsets.left + decorInsets.right,
            height:
              Math.max(measurer.lineHeight, raw.height) +
              decorInsets.top +
              decorInsets.bottom,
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
          const size: Size = {
            width: Math.max(
              MIN_PLACEHOLDER_WIDTH,
              tableResult.width + decorInsets.left + decorInsets.right,
            ),
            height: Math.max(
              MIN_PLACEHOLDER_HEIGHT,
              tableResult.height + decorInsets.top + decorInsets.bottom,
            ),
          };
          return {
            ...base,
            size,
            layout: 'table',
            tableResult,
          };
        }

        // 4. Container
        if (descriptor.container !== undefined) {
          const childIds: readonly NodeId[] =
            descriptor.children !== undefined
              ? descriptor.children.filter((id) => id !== NONE_ID)
              : Array.from(reader.childrenOf(nodeId));

          if (childIds.length === 0) {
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
          const measuredChildren = childIds.map((childId) =>
            measureNode(childId, childMaxW, maxH),
          );

          if (descriptor.container === 'kv-grid') {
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
            const size: Size = {
              width:
                decorInsets.left + matrixResult.width + decorInsets.right,
              height:
                decorInsets.top + matrixResult.height + decorInsets.bottom,
            };
            return {
              ...base,
              size,
              layout: 'matrix',
              childIds,
              measuredChildren: effectiveChildren,
              matrixResult,
            };
          }

          if (descriptor.container === 'inline-flow') {
            const flowResult = layoutInlineFlow(
              toChildInputs(measuredChildren),
              { maxWidth: childMaxW },
            );
            const size: Size = {
              width: decorInsets.left + flowResult.width + decorInsets.right,
              height:
                decorInsets.top + flowResult.height + decorInsets.bottom,
            };
            return {
              ...base,
              size,
              layout: 'flow',
              childIds,
              measuredChildren,
              placements: flowResult.items,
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
        const availW =
          maxW !== undefined
            ? Math.max(1, maxW - padLeft - padRight - badgeExtraW)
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
        descriptor,
      };
      orderedBoxes.push(box);
      nodeBoxes.set(m.nodeId, box);

      let extras: LayoutNodeExtras = {
        decorInsets: m.decorInsets,
        ...(m.customPainter !== undefined
          ? { customPainter: m.customPainter }
          : {}),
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

      if (m.layout === 'matrix' && m.matrixResult !== undefined) {
        const innerX = worldX + m.decorInsets.left;
        const innerY = worldY + m.decorInsets.top;
        const matrixMeta: MatrixLayoutMeta = {
          cols: m.matrixResult.columns,
          rowY: m.matrixResult.rowY.map((y) => innerY + y),
          rowHeights: m.matrixResult.rowHeights,
          colX: m.matrixResult.colX.map((x) => innerX + x),
          colWidths: m.matrixResult.colWidths,
        };
        extras = { ...extras, matrixMeta };
      }

      nodeMeta.set(m.nodeId, extras);

      if (textMetrics !== undefined) {
        return;
      }

      const innerX = worldX + m.decorInsets.left;
      const innerY = worldY + m.decorInsets.top;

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
          if (childM.textMetrics !== undefined) {
            placeNode(
              childM,
              innerX + cell.rect.x,
              innerY + cell.rect.y,
              m.nodeId,
              cell.rect.width,
              cell.rect.height,
            );
          } else {
            placeNode(
              childM,
              innerX + cell.rect.x,
              innerY + cell.rect.y,
              m.nodeId,
            );
          }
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
          placeNode(
            childM,
            innerX + placement.rect.x,
            innerY + placement.rect.y,
            m.nodeId,
          );
        }
      }
    }

    placeNode(rootMeasure, padding, padding, NONE_ID);
    const contentSize: Size = {
      width: rootMeasure.size.width + padding * 2,
      height: rootMeasure.size.height + padding * 2,
    };

    this._nodeBoxes = nodeBoxes;
    this._orderedBoxes = orderedBoxes;
    this._childrenMap = childrenMap;
    this._nodeMeta = nodeMeta;
    this._tables = tables;
    this._tableList = tableList;
    this._gridLinesMap = gridLinesMap;
    this._rootId = rootId;
    this._contentSize = contentSize;
    this._measurer = measurer;
    this._reader = reader;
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

  hitTest(
    worldX: number,
    worldY: number,
    camera: FrameCamera,
    stickyState?: StickyFrameState,
  ): HitTarget {
    return hitTestLayout(this, worldX, worldY, camera, stickyState);
  }
}
