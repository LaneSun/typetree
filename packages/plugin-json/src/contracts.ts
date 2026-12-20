import {
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TraitBit,
  type DocReader,
  type DocStore,
  type NodeId,
  type SerializedSubtree,
} from '@typetree/core';
import { createServiceKey } from '@typetree/kernel';
import type { CodecDiagnostic } from '@typetree/plugin-sdk';

// ---------------------------------------------------------------------------
// Strict RFC 8259 JSON Validation & Canonical Encoding Helpers
// ---------------------------------------------------------------------------

/** Strict RFC 8259 JSON number grammar — forbids trailing garbage ("429a0"), leading zeros ("01"), NaN/Infinity. */
export const RFC8259_NUMBER_RE =
  /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export function isValidJsonNumber(raw: string): boolean {
  return RFC8259_NUMBER_RE.test(raw);
}

/**
 * Returns true if the numeric lexeme is an exact integer outside IEEE-754 safe
 * integer range (`±(2^53 - 1)`), so it should be tagged `ScalarSubKind.BigInt`
 * while still preserving the exact `rawLexeme`.
 */
export function isJsonBigIntLexeme(raw: string): boolean {
  if (!/^-?(?:0|[1-9]\d*)$/.test(raw)) return false;
  try {
    const val = BigInt(raw);
    return (
      val > BigInt(Number.MAX_SAFE_INTEGER) ||
      val < BigInt(Number.MIN_SAFE_INTEGER)
    );
  } catch {
    return false;
  }
}

/**
 * Decodes a JSON string token (`"hello\\nworld"`) to its logical JS string
 * (`"hello\nworld"`). If the input is not wrapped in quotes (e.g. a legacy
 * unquoted override), returns it as-is.
 */
export function unquoteJsonString(raw: string): string {
  if (raw.length >= 2 && raw.charCodeAt(0) === 0x22 && raw.charCodeAt(raw.length - 1) === 0x22) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fallback: strip surrounding quotes if malformed escape sequence.
      return raw.slice(1, -1);
    }
  }
  return raw;
}

/** Encodes a logical JS string into a valid RFC 8259 JSON string literal. */
export function encodeJsonStringLiteral(text: string): string {
  return JSON.stringify(text);
}

/** Reads the logical unescaped key string for a `FLAG_IS_KEY` node. */
export function readJsonKey(reader: DocReader, keyNodeId: NodeId): string {
  const interned = reader.keyOf(keyNodeId);
  if (interned !== undefined) return interned;
  return unquoteJsonString(reader.rawText(keyNodeId));
}

/** Reads the logical unescaped string value for a `ScalarSubKind.String` node. */
export function readJsonString(reader: DocReader, nodeId: NodeId): string {
  return unquoteJsonString(reader.rawText(nodeId));
}

/** Reads the exact numeric raw lexeme (preserving BigInt & decimal precision). */
export function readJsonNumberRaw(reader: DocReader, nodeId: NodeId): string {
  return reader.rawText(nodeId).trim();
}

export interface JsonMappingPair {
  readonly keyId: NodeId;
  readonly valueId: NodeId;
  readonly key: string;
  readonly pairIndex: number;
  readonly childIndex: number; // index of keyId inside parent Mapping
}

export function childIdsOf(reader: DocReader, parentId: NodeId): NodeId[] {
  const ids: NodeId[] = [];
  for (const child of reader.childrenOf(parentId)) {
    ids.push(child);
  }
  return ids;
}

export function mappingPairsOf(
  reader: DocReader,
  mappingId: NodeId,
): JsonMappingPair[] {
  const children = childIdsOf(reader, mappingId);
  const pairs: JsonMappingPair[] = [];
  for (let i = 0; i + 1 < children.length; i += 2) {
    const keyId = children[i]!;
    const valueId = children[i + 1]!;
    pairs.push({
      keyId,
      valueId,
      key: readJsonKey(reader, keyId),
      pairIndex: i >> 1,
      childIndex: i,
    });
  }
  return pairs;
}

export function isJsonObject(reader: DocReader, nodeId: NodeId): boolean {
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Mapping) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Mapping) !== 0
  );
}

export function isJsonArray(reader: DocReader, nodeId: NodeId): boolean {
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Sequence) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Seq) !== 0
  );
}

export function isJsonError(reader: DocReader, nodeId: NodeId): boolean {
  return (
    reader.kind(nodeId) === NodeKind.Error ||
    (reader.flags(nodeId) & FLAG_HAS_ERROR) !== 0
  );
}

export function hasDuplicateKeyFlag(reader: DocReader, nodeId: NodeId): boolean {
  return (reader.flags(nodeId) & FLAG_HAS_DUP_KEY) !== 0;
}

/** Allocates a fresh `SerializedSubtree` for a `FLAG_IS_KEY` node. */
export function allocJsonKeySubtree(
  store: DocStore,
  key: string,
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind: ScalarSubKind.String,
    flags: FLAG_IS_KEY,
    typeExt: 0,
    raw: key,
    keyId: store.reader.keys.intern(key),
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

/** Allocates a fresh `SerializedSubtree` for a JSON scalar value. */
export function allocJsonScalarSubtree(
  store: DocStore,
  subKind: ScalarSubKind,
  rawOrLogicalString: string,
  alreadyQuoted = false,
): SerializedSubtree {
  const raw =
    subKind === ScalarSubKind.String && !alreadyQuoted
      ? encodeJsonStringLiteral(rawOrLogicalString)
      : rawOrLogicalString;
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind,
    flags: 0,
    typeExt: 0,
    raw,
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

/** Allocates a fresh `SerializedSubtree` for a JSON container (`[]` or `{}`). */
export function allocJsonContainerSubtree(
  store: DocStore,
  kind: typeof NodeKind.Sequence | typeof NodeKind.Mapping,
  children: readonly SerializedSubtree[] = [],
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind,
    subKind: 0,
    flags: 0,
    typeExt: 0,
    spanStart: 0,
    spanEnd: 0,
    children,
  };
}

/** Converts an arbitrary JS value into a `SerializedSubtree` with fresh IDs. */
export function buildJsonSubtreeFromValue(
  store: DocStore,
  value: unknown,
): SerializedSubtree {
  if (value === null || value === undefined) {
    return allocJsonScalarSubtree(store, ScalarSubKind.Null, 'null');
  }
  if (typeof value === 'boolean') {
    return allocJsonScalarSubtree(
      store,
      value ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
      value ? 'true' : 'false',
    );
  }
  if (typeof value === 'bigint') {
    return allocJsonScalarSubtree(store, ScalarSubKind.BigInt, value.toString());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return allocJsonScalarSubtree(store, ScalarSubKind.Null, 'null');
    }
    return allocJsonScalarSubtree(store, ScalarSubKind.Number, String(value));
  }
  if (typeof value === 'string') {
    return allocJsonScalarSubtree(store, ScalarSubKind.String, value, false);
  }
  if (Array.isArray(value)) {
    return allocJsonContainerSubtree(
      store,
      NodeKind.Sequence,
      value.map((item) => buildJsonSubtreeFromValue(store, item)),
    );
  }
  if (typeof value === 'object') {
    const children: SerializedSubtree[] = [];
    for (const key of Object.keys(value as Record<string, unknown>)) {
      children.push(
        allocJsonKeySubtree(store, key),
        buildJsonSubtreeFromValue(
          store,
          (value as Record<string, unknown>)[key],
        ),
      );
    }
    return allocJsonContainerSubtree(store, NodeKind.Mapping, children);
  }
  return allocJsonScalarSubtree(store, ScalarSubKind.Null, 'null');
}

/** Materializes a `DocReader` subtree to a plain JS value (for Schema, JSONPath, Transform, Clipboard). */
export function materializeJsonValue(
  reader: DocReader,
  nodeId: NodeId,
): unknown {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return undefined;
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    const sub = reader.subKind(nodeId);
    switch (sub) {
      case ScalarSubKind.Null:
        return null;
      case ScalarSubKind.BoolFalse:
        return false;
      case ScalarSubKind.BoolTrue:
        return true;
      case ScalarSubKind.Number: {
        const raw = readJsonNumberRaw(reader, nodeId);
        const n = Number(raw);
        return Number.isFinite(n) ? n : raw;
      }
      case ScalarSubKind.BigInt: {
        const raw = readJsonNumberRaw(reader, nodeId);
        const n = Number(raw);
        return Number.isFinite(n) ? n : raw;
      }
      case ScalarSubKind.String:
      default:
        return readJsonString(reader, nodeId);
    }
  }
  if (isJsonArray(reader, nodeId)) {
    const arr: unknown[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      arr.push(materializeJsonValue(reader, child));
    }
    return arr;
  }
  if (isJsonObject(reader, nodeId)) {
    const obj: Record<string, unknown> = {};
    for (const pair of mappingPairsOf(reader, nodeId)) {
      Object.defineProperty(obj, pair.key, {
        value: materializeJsonValue(reader, pair.valueId),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return obj;
  }
  if (kind === NodeKind.Error) {
    return reader.rawText(nodeId);
  }
  return null;
}

/** Computes canonical JSONPath (`$.a.b[0]["x y"]`) for a node. */
export function computeJsonPath(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '$';
  const rootId = reader.rootId;
  if (nodeId === rootId) return '$';
  const segments: string[] = [];
  let cur = nodeId;
  let guard = 0;
  while (cur !== rootId && cur !== NONE_ID && guard++ < 100_000) {
    const parent = reader.parent(cur);
    if (parent === NONE_ID) break;
    if (isJsonObject(reader, parent)) {
      const pairs = mappingPairsOf(reader, parent);
      const found = pairs.find((p) => p.valueId === cur || p.keyId === cur);
      if (found !== undefined) {
        segments.unshift(
          /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(found.key)
            ? `.${found.key}`
            : `[${JSON.stringify(found.key)}]`,
        );
      } else {
        segments.unshift('[?]');
      }
    } else {
      const kids = childIdsOf(reader, parent);
      const idx = kids.indexOf(cur);
      segments.unshift(`[${idx >= 0 ? idx : 0}]`);
    }
    cur = parent;
  }
  return `$${segments.join('')}`;
}

/** Computes RFC 6901 JSON Pointer (`/a/b/0`) for a node. */
export function computeJsonPointer(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '';
  const rootId = reader.rootId;
  if (nodeId === rootId) return '';
  const segments: string[] = [];
  let cur = nodeId;
  let guard = 0;
  while (cur !== rootId && cur !== NONE_ID && guard++ < 100_000) {
    const parent = reader.parent(cur);
    if (parent === NONE_ID) break;
    if (isJsonObject(reader, parent)) {
      const pairs = mappingPairsOf(reader, parent);
      const found = pairs.find((p) => p.valueId === cur || p.keyId === cur);
      const key = found?.key ?? '';
      segments.unshift(key.replace(/~/g, '~0').replace(/\//g, '~1'));
    } else {
      const kids = childIdsOf(reader, parent);
      const idx = kids.indexOf(cur);
      segments.unshift(String(idx >= 0 ? idx : 0));
    }
    cur = parent;
  }
  return `/${segments.join('/')}`;
}

// ---------------------------------------------------------------------------
// Format Sniffing & Style Metadata (W3-A)
// ---------------------------------------------------------------------------

export interface JsonFormatStyle {
  readonly indent: string; // e.g. '  ', '    ', '\t'
  readonly eol: '\n' | '\r\n';
  readonly trailingNewline: boolean;
  readonly hasComments: boolean;
  readonly hasTrailingCommas: boolean;
  readonly isMinified: boolean;
}

export interface JsonDuplicateKeyDiagnostic {
  readonly mappingId: NodeId;
  readonly key: string;
  readonly keyNodeIds: readonly NodeId[];
  readonly firstKeyNodeId: NodeId;
  readonly duplicateKeyNodeId: NodeId;
}

export interface JsonCodecMetadata {
  readonly style: JsonFormatStyle;
  readonly diagnostics: readonly CodecDiagnostic[];
  readonly duplicateKeys: readonly JsonDuplicateKeyDiagnostic[];
  readonly errorNodeIds: readonly NodeId[];
}

// ---------------------------------------------------------------------------
// View State & Lens Types (W3-B)
// ---------------------------------------------------------------------------

export type JsonLensMode = 'auto' | 'block' | 'table' | 'matrix' | 'raw';

export interface JsonTableSort {
  readonly colKey: string;
  readonly dir: 'asc' | 'desc';
}

export interface JsonTableFilter {
  readonly colKey?: string;
  readonly query: string;
  readonly isJsonPath?: boolean;
}

export type TableAggMode =
  | 'none'
  | 'count'
  | 'non-empty'
  | 'sum'
  | 'avg'
  | 'min'
  | 'max';

export interface JsonTableConfig {
  readonly promotedColumns?: readonly string[];
  readonly hiddenColumns?: readonly string[];
  readonly columnOrder?: readonly string[];
  readonly columnWidths?: Readonly<Record<string, number>>;
  readonly columnAggregations?: Readonly<Record<string, TableAggMode>>;
  readonly showSummaryRow?: boolean;
  readonly sort?: JsonTableSort;
  readonly filter?: JsonTableFilter;
  readonly maxPreviewRows?: number;
}

export interface JsonNodeViewState {
  readonly lensMode?: JsonLensMode;
  readonly matrixColumns?: number;
  readonly collapsed?: boolean;
  readonly tableConfig?: JsonTableConfig;
}

/**
 * Reactive ViewState store for JSON per-node visual preferences (matrix
 * column count, lens mode, collapsed state, table sort/filter/column order).
 * Supports undoable `ViewStateEffect` playback when wired to `DocStore`.
 */
export interface JsonViewStateStore {
  get(nodeId: NodeId): JsonNodeViewState | undefined;
  setLensMode(nodeId: NodeId, mode: JsonLensMode): void;
  getMatrixColumns(nodeId: NodeId): number | undefined;
  setMatrixColumns(nodeId: NodeId, cols: number | undefined): void;
  getTableConfig(nodeId: NodeId): JsonTableConfig | undefined;
  updateTableConfig(
    nodeId: NodeId,
    updater: (prev: JsonTableConfig) => JsonTableConfig,
  ): void;
  isCollapsed(nodeId: NodeId): boolean;
  setCollapsed(nodeId: NodeId, collapsed: boolean): void;
  toggleCollapsed(nodeId: NodeId): boolean;
  foldAll(reader: DocReader, minDepth?: number): void;
  unfoldAll(): void;
  clear(): void;
  exportByPointer(reader: DocReader): Readonly<Record<string, JsonNodeViewState>>;
  importByPointer(
    reader: DocReader,
    snapshot: Readonly<Record<string, JsonNodeViewState>>,
  ): void;
  applyViewEffect(nodeId: NodeId, key: string, value: unknown): void;
  subscribe(listener: () => void): () => void;
  readonly version: number;
}

export const VIEW_KEY_LENS_MODE = 'json.lensMode' as const;
export const VIEW_KEY_MATRIX_COLS = 'json.matrixColumns' as const;
export const VIEW_KEY_TABLE_CONFIG = 'json.tableConfig' as const;
export const VIEW_KEY_COLLAPSED = 'json.collapsed' as const;

export const MAX_AUTO_TABLE_COLS = 32 as const;

// ---------------------------------------------------------------------------
// Schema Engine Types (W3-D)
// ---------------------------------------------------------------------------

export interface SchemaVariantInfo {
  readonly index: number;
  readonly kind: 'oneOf' | 'anyOf';
  readonly title: string;
  readonly description?: string;
  readonly discriminatorHint?: string;
  readonly matchesCurrent: boolean;
  readonly schema: Record<string, unknown>;
}

export interface JsonSchemaHint {
  readonly view?: 'block' | 'table' | 'matrix' | 'raw';
  readonly widget?: 'enum' | 'color' | 'date-time' | 'url' | 'multiline' | 'slider';
  readonly columns?: readonly string[];
  readonly hue?: string;
}

export interface EvaluatedJsonType {
  readonly pointer: string;
  readonly title?: string;
  readonly description?: string;
  readonly types: readonly string[];
  readonly enumValues?: readonly unknown[];
  readonly constValue?: unknown;
  readonly defaultValue?: unknown;
  readonly examples?: readonly unknown[];
  readonly format?: string;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly requiredKeys?: readonly string[];
  readonly properties?: Readonly<Record<string, Record<string, unknown>>>;
  readonly oneOf?: readonly Record<string, unknown>[];
  readonly anyOf?: readonly Record<string, unknown>[];
  readonly uiHint?: JsonSchemaHint;
}

export interface JsonSchemaBinding {
  readonly uri: string;
  readonly name: string;
  readonly schema: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Search, Clipboard & Transform Types (W3-C)
// ---------------------------------------------------------------------------

export interface JsonSearchMatch {
  readonly nodeId: NodeId;
  readonly path: string;
  readonly matchKind: 'key' | 'value' | 'jsonpath';
  readonly preview: string;
}

export interface JsonClipboardPayload {
  readonly mime: 'application/x-typetree-ir+json';
  readonly version: 1;
  readonly subtrees: readonly SerializedSubtree[];
  readonly sourceKind: 'nodes' | 'cells' | 'mapping-entries';
  readonly tsv?: string;
  readonly jsonText: string;
}

// ---------------------------------------------------------------------------
// Service Keys (Provided by @typetree/plugin-json)
// ---------------------------------------------------------------------------

export const JsonViewStateKey = createServiceKey<JsonViewStateStore>(
  'typetree.json.viewState',
);
