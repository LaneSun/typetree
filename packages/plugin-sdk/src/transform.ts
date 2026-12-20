import type {
  DocReader,
  DocStore,
  SemanticSelection,
  Transaction,
} from '@typetree/core';
import { defineFacet } from '@typetree/core';

export interface TransformContext {
  readonly reader: DocReader;
  readonly store: DocStore;
  readonly selection: SemanticSelection | null;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface TransformPlugin {
  readonly id: string;
  readonly labelKey: string;
  readonly descriptionKey?: string;
  canApply(ctx: TransformContext): boolean;
  buildTransaction(ctx: TransformContext): Transaction | null;
}

export const TransformFacet = defineFacet<TransformPlugin>('typetree.transform');
