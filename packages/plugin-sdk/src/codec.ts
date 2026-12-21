import type {
  DocReader,
  KeyInternTable,
  NodeId,
  TriviaEntry,
  TriviaSlot,
} from '@typetree/core';
import { defineGlobalFacet } from '@typetree/core';
import { createServiceKey } from '@typetree/kernel';

export type MaybePromise<T> = T | Promise<T>;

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
  readonly auxBytes?: Uint8Array;
  readonly diagnostics: readonly CodecDiagnostic[];
  readonly trivia?: ReadonlyMap<NodeId, TriviaEntry>;
}

export interface CodecFormatOptions {
  readonly indent?: number | string;
  readonly preserveTrivia?: boolean;
}

export interface CodecFileInfo {
  readonly formatLabel: string;
  readonly editorLanguage?: string;
  readonly mimeType?: string;
}

export interface CodecCommentSyntax {
  readonly linePrefix?: string;
  readonly blockStart?: string;
  readonly blockEnd?: string;
  decode(raw: string): string;
  encode(text: string, slot: TriviaSlot): string | undefined;
}

export interface CodecPlugin {
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly mimeTypes: readonly string[];
  readonly badgeLabel?: string;
  readonly editorLanguage?: string;
  readonly binary?: boolean;
  readonly defaultViewMode?: 'tree' | 'table' | 'split' | 'raw';
  readonly comments?: CodecCommentSyntax;
  resolveFileInfo?(fileName: string): CodecFileInfo;
  detect?(bytes: Uint8Array, fileName?: string): number;
  parse(bytes: Uint8Array): CodecParseResult;
  parseAsync?(bytes: Uint8Array): Promise<CodecParseResult>;
  encode?(
    reader: DocReader,
    options?: CodecFormatOptions,
  ): MaybePromise<Uint8Array>;
  printSubtree(
    reader: DocReader,
    nodeId: NodeId,
    options?: CodecFormatOptions,
  ): Uint8Array;
  formatDocument?(
    reader: DocReader,
    options?: CodecFormatOptions,
  ): Uint8Array;
  minifyDocument?(reader: DocReader): Uint8Array;
}

export const CodecFacet = defineGlobalFacet<CodecPlugin>('typetree.codec');
export const CodecServiceKey = createServiceKey<CodecPlugin>('typetree.codec');

export async function parseCodecBytes(
  codec: CodecPlugin,
  bytes: Uint8Array,
): Promise<CodecParseResult> {
  if (typeof codec.parseAsync === 'function') {
    return codec.parseAsync(bytes);
  }
  return codec.parse(bytes);
}

const sharedEncoder = new TextEncoder();

function normalizeEncoded(
  value: Uint8Array | string | undefined,
): Uint8Array | undefined {
  if (value === undefined) return undefined;
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') return sharedEncoder.encode(value);
  return undefined;
}

export async function encodeCodecDocument(
  codec: CodecPlugin,
  reader: DocReader,
  options?: CodecFormatOptions,
): Promise<Uint8Array | null> {
  if (typeof codec.encode === 'function') {
    const encoded = normalizeEncoded(await codec.encode(reader, options));
    if (encoded !== undefined) return encoded;
  }
  if (typeof codec.formatDocument === 'function') {
    const formatted = normalizeEncoded(codec.formatDocument(reader, options));
    if (formatted !== undefined) return formatted;
  }
  const legacy = codec as CodecPlugin & {
    serialize?(
      reader: DocReader,
      options?: CodecFormatOptions,
    ): Uint8Array | string | Promise<Uint8Array | string>;
  };
  if (typeof legacy.serialize === 'function') {
    const serialized = normalizeEncoded(await legacy.serialize(reader, options));
    if (serialized !== undefined) return serialized;
  }
  if (typeof codec.printSubtree === 'function') {
    const printed = normalizeEncoded(
      codec.printSubtree(reader, reader.rootId, options),
    );
    if (printed !== undefined) return printed;
  }
  return null;
}
