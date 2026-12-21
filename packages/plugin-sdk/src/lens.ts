/// <reference lib="dom" />
import type {
  DocReader,
  DocStore,
  NodeId,
  NodeKind,
  Prec,
  SemanticSelection,
} from '@typetree/core';
import { defineFacet, defineGlobalFacet } from '@typetree/core';

export interface LensCapabilities {
  readonly supportsCellSelection?: boolean;
  readonly supportsInlineEdit?: boolean;
  readonly supportsVirtualScroll?: boolean;
}

export interface LensMatchContext {
  readonly reader: DocReader;
  readonly nodeId: NodeId;
  readonly kind: NodeKind;
  readonly traits: number;
  readonly schemaType?: string;
}

export interface LensRenderContext {
  readonly reader: DocReader;
  readonly store: DocStore;
  readonly nodeId: NodeId;
  readonly selection: SemanticSelection | null;
}

export type LensFrameSurface =
  | 'none'
  | 'inline'
  | 'fill'
  | 'bg'
  | 'code'
  | 'badge'
  | 'placeholder'
  | 'error'
  | 'comment';

export type LensFrameDecorKind =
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

export type LensHueRef =
  | 'neutral'
  | 'cyan'
  | 'blue'
  | 'green'
  | 'amber'
  | 'purple'
  | 'red'
  | (string & {});

export type LensContainerKind =
  | 'kv-grid'
  | 'matrix-grid'
  | 'data-table'
  | 'inline-flow'
  | 'stack';

export type LensTextAlign = 'left' | 'right' | 'center';

/**
 * PrimitiveDescriptor-compatible fields a plugin lens may return from
 * `LensPlugin.render()`. Every field is optional so lenses can inherit the
 * host descriptor defaults while overriding rendering cues for the live
 * canvas/DOM renderer (surface, hue, text, badges, Level B painters and
 * Level C DOM slots).
 */
export interface LensDescriptorPatch {
  readonly nodeId?: NodeId;
  readonly surface?: LensFrameSurface;
  readonly decor?: LensFrameDecorKind;
  readonly hue?: LensHueRef;
  readonly container?: LensContainerKind;
  readonly columns?: number;
  readonly text?: string;
  readonly multiline?: boolean;
  readonly align?: LensTextAlign;
  readonly mono?: boolean;
  readonly placeholderText?: string;
  readonly tagText?: string;
  readonly stickyHeader?: boolean;
  readonly showArrow?: boolean;
  readonly editable?: boolean;
  readonly scalableRight?: boolean;
  readonly tableMeta?: unknown;
  readonly children?: readonly NodeId[];
  readonly customPainterId?: string;
  readonly domSlotId?: string;
  readonly badgeText?: string;
  readonly diagnosticSeverity?: 'error' | 'warning';
  readonly collapsible?: boolean;
  readonly collapsed?: boolean;
  readonly collapsedSummary?: string;
  readonly collapsedPreview?: string;
  readonly booleanPill?: boolean;
  readonly stickyTitle?: string;
  readonly stickySummary?: string;
  readonly leadingComment?: unknown;
  readonly trailingComment?: unknown;
  readonly danglingComment?: unknown;
}

/**
 * Browser-safe Level B custom painter contract shared by plugin extensions
 * and the layout renderer's canvas painter registry.
 */
export interface PluginCustomPainter {
  readonly id: string;
  readonly cachePolicy?: 'none' | 'offscreen-bitmap' | 'tiled-512';
  measure(
    reader: DocReader,
    nodeId: NodeId,
    maxWidth: number,
    maxHeight: number,
  ): { readonly width: number; readonly height: number };
  paint(
    ctx: CanvasRenderingContext2D,
    rect: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    },
    reader: DocReader,
    nodeId: NodeId,
    palette: unknown,
  ): void;
  hitTest?(
    localX: number,
    localY: number,
    rect: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    },
    reader: DocReader,
    nodeId: NodeId,
  ): unknown;
}

/**
 * Browser-safe Level C DOM slot contract shared by plugin extensions and the
 * layout renderer's pooled DOM slot runtime.
 */
export interface PluginDomSlot {
  readonly poolKey: string;
  readonly fastScrollFallback?: 'placeholder' | 'live';
  measure(
    reader: DocReader,
    nodeId: NodeId,
    maxWidth: number,
  ): { readonly width: number; readonly height: number };
  mount(el: HTMLElement, nodeId: NodeId, reader: DocReader): void;
  update(el: HTMLElement, nodeId: NodeId, reader: DocReader): void;
  unmount(el: HTMLElement): void;
}

export interface LensPlugin<TView = unknown> {
  readonly id: string;
  readonly labelKey: string;
  readonly icon?: string;
  readonly priority?: Prec;
  readonly supportedKinds?: readonly NodeKind[];
  readonly capabilities?: LensCapabilities;
  canRender(ctx: LensMatchContext): boolean;
  /**
   * Produce the lens' view. For live canvas/DOM rendering a plugin lens may
   * return a `PrimitiveDescriptor`-compatible descriptor (see
   * {@link LensDescriptorPatch}) carrying `surface`, `hue`, `text`,
   * `badgeText`, `customPainterId`, `domSlotId`, and related fields.
   */
  render?(ctx: LensRenderContext): TView;
}

export const LensFacet = defineFacet<LensPlugin>('typetree.lens');
export const CustomPainterFacet =
  defineGlobalFacet<PluginCustomPainter>('typetree.customPainter');
export const DomSlotFacet =
  defineGlobalFacet<PluginDomSlot>('typetree.domSlot');
