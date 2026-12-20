import type {
  DocReader,
  DocStore,
  NodeId,
  NodeKind,
  Prec,
  SemanticSelection,
} from '@typetree/core';
import { defineFacet } from '@typetree/core';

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

export interface LensPlugin<TView = unknown> {
  readonly id: string;
  readonly labelKey: string;
  readonly icon?: string;
  readonly priority?: Prec;
  readonly supportedKinds?: readonly NodeKind[];
  readonly capabilities?: LensCapabilities;
  canRender(ctx: LensMatchContext): boolean;
  render?(ctx: LensRenderContext): TView;
}

export const LensFacet = defineFacet<LensPlugin>('typetree.lens');
