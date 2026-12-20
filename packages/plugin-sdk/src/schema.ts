import type {
  DocReader,
  NodeId,
  NodeKind,
  SemanticSelection,
} from '@typetree/core';
import { defineFacet } from '@typetree/core';
import { createServiceKey } from '@typetree/kernel';

export interface SchemaFieldDescriptor {
  readonly key: string;
  readonly required?: boolean;
  readonly description?: string;
  readonly valueKinds?: readonly NodeKind[];
  readonly defaultRaw?: string;
}

export interface SchemaValidationIssue {
  readonly nodeId: NodeId;
  readonly severity: 'error' | 'warning' | 'hint';
  readonly message: string;
  readonly code?: string;
}

export interface SchemaCompletionItem {
  readonly label: string;
  readonly kind: 'key' | 'value' | 'snippet';
  readonly insertText: string;
  readonly detail?: string;
}

export interface SchemaProvider {
  readonly id: string;
  validate(reader: DocReader, rootId?: NodeId): readonly SchemaValidationIssue[];
  fieldsFor?(
    reader: DocReader,
    mappingNodeId: NodeId,
  ): readonly SchemaFieldDescriptor[];
  complete?(
    reader: DocReader,
    selection: SemanticSelection,
  ): readonly SchemaCompletionItem[];
  inferType?(reader: DocReader, nodeId: NodeId): string | undefined;
}

export const SchemaFacet = defineFacet<SchemaProvider>('typetree.schema');
export const SchemaServiceKey = createServiceKey<SchemaProvider>(
  'typetree.schema',
);
