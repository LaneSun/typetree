import type { DocReader, KeyInternTable, NodeId } from '@typetree/core';
import { defineFacet } from '@typetree/core';
import { createServiceKey } from '@typetree/kernel';

export type CodecDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface CodecDiagnostic {
  readonly severity: CodecDiagnosticSeverity;
  readonly message: string;
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly code?: string;
}

export interface CodecParseResult {
  readonly tape: Uint32Array;
  readonly rootId: NodeId;
  readonly keys: KeyInternTable;
  readonly sourceBytes: Uint8Array;
  readonly diagnostics: readonly CodecDiagnostic[];
}

export interface CodecFormatOptions {
  readonly indent?: number | string;
  readonly preserveTrivia?: boolean;
}

export interface CodecPlugin {
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly mimeTypes: readonly string[];
  detect?(bytes: Uint8Array, fileName?: string): number;
  parse(bytes: Uint8Array): CodecParseResult;
  printSubtree(
    reader: DocReader,
    nodeId: NodeId,
    options?: CodecFormatOptions,
  ): Uint8Array;
  formatDocument?(
    reader: DocReader,
    options?: CodecFormatOptions,
  ): Uint8Array;
}

export const CodecFacet = defineFacet<CodecPlugin>('typetree.codec');
export const CodecServiceKey = createServiceKey<CodecPlugin>('typetree.codec');
