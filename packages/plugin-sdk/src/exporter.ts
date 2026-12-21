import type { DocReader, NodeId } from '@typetree/core';
import { defineGlobalFacet } from '@typetree/core';

export interface TableExporterColumn {
  readonly key: string;
  readonly title: string;
}

export interface TableExportContext {
  readonly reader: DocReader;
  readonly tableId: NodeId;
  readonly columns: readonly TableExporterColumn[];
  readonly rowIds: readonly NodeId[];
  readonly delimiter?: string;
  readonly getCellNodeId?: (rowId: NodeId, colKey: string) => NodeId | undefined;
  readonly getCellText?: (rowId: NodeId, colKey: string) => string;
  readonly isGhostCell?: (rowId: NodeId, colKey: string) => boolean;
}

export interface TableExporterContribution {
  readonly id: string;
  readonly label: string | (() => string);
  readonly extension: string;
  readonly mimeType: string;
  readonly order?: number;
  exportTable(ctx: TableExportContext): Uint8Array | string;
}

export const TableExporterFacet =
  defineGlobalFacet<TableExporterContribution>('typetree.tableExporter');
