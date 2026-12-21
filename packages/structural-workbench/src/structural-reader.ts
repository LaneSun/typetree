import {
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TraitBit,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type { BuiltinHueName } from '@typetree/layout-renderer';

/**
 * A key/value pair inside a format-agnostic Mapping node.
 *
 * Mapping nodes always store their children as `[key, value, key, value, ...]`
 * regardless of whether the document originated from JSON, YAML, TOML, CSV,
 * or any other Tape-producing codec.
 */
export interface StructuralMappingPair {
  readonly keyId: NodeId;
  readonly valueId: NodeId;
  readonly key: string;
  readonly pairIndex: number;
  readonly childIndex: number;
}

function isValidNode(reader: DocReader, nodeId: NodeId): boolean {
  return nodeId !== NONE_ID && nodeId >= 0 && reader.exists(nodeId);
}

function isMappingKind(reader: DocReader, nodeId: NodeId): boolean {
  if (!isValidNode(reader, nodeId)) return false;
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Mapping) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Mapping) !== 0
  );
}

function isSequenceKind(reader: DocReader, nodeId: NodeId): boolean {
  if (!isValidNode(reader, nodeId)) return false;
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Sequence) return true;
  return (
    kind === NodeKind.Construct &&
    (reader.traits(nodeId) & TraitBit.Seq) !== 0
  );
}

export function isMappingNode(reader: DocReader, nodeId: NodeId): boolean {
  return isMappingKind(reader, nodeId);
}

export function isSequenceNode(reader: DocReader, nodeId: NodeId): boolean {
  return isSequenceKind(reader, nodeId);
}

export function isScalarNode(reader: DocReader, nodeId: NodeId): boolean {
  return isValidNode(reader, nodeId) && reader.kind(nodeId) === NodeKind.Scalar;
}

export function isErrorNode(reader: DocReader, nodeId: NodeId): boolean {
  if (!isValidNode(reader, nodeId)) return false;
  return (
    reader.kind(nodeId) === NodeKind.Error ||
    (reader.flags(nodeId) & FLAG_HAS_ERROR) !== 0
  );
}

export function isContainerNode(reader: DocReader, nodeId: NodeId): boolean {
  if (!isValidNode(reader, nodeId)) return false;
  const kind = reader.kind(nodeId);
  return (
    kind === NodeKind.Mapping ||
    kind === NodeKind.Sequence ||
    kind === NodeKind.Construct
  );
}

export function childIdsOf(reader: DocReader, parentId: NodeId): NodeId[] {
  if (!isValidNode(reader, parentId)) return [];
  const ids: NodeId[] = [];
  for (const childId of reader.childrenOf(parentId)) {
    ids.push(childId);
  }
  return ids;
}

function unquoteStructuralString(raw: string): string {
  if (raw.length >= 2) {
    const first = raw.charCodeAt(0);
    const last = raw.charCodeAt(raw.length - 1);
    if (first === 0x22 && last === 0x22) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === 'string') return parsed;
      } catch {
        return raw.slice(1, -1);
      }
      return raw.slice(1, -1);
    }
    if (first === 0x27 && last === 0x27) {
      // Single-quoted YAML/TOML-style scalar.
      return raw.slice(1, -1).replace(/''/g, "'");
    }
  }
  return raw;
}

export function readKeyText(reader: DocReader, keyNodeId: NodeId): string {
  if (!isValidNode(reader, keyNodeId)) return '';
  const interned = reader.keyOf(keyNodeId);
  if (interned !== undefined) return interned;
  return unquoteStructuralString(reader.rawText(keyNodeId));
}

export function mappingPairsOf(
  reader: DocReader,
  mappingId: NodeId,
): StructuralMappingPair[] {
  const children = childIdsOf(reader, mappingId);
  const pairs: StructuralMappingPair[] = [];
  for (let i = 0; i + 1 < children.length; i += 2) {
    const keyId = children[i]!;
    const valueId = children[i + 1]!;
    pairs.push({
      keyId,
      valueId,
      key: readKeyText(reader, keyId),
      pairIndex: i >> 1,
      childIndex: i,
    });
  }
  return pairs;
}

/**
 * Reads a scalar's logical text value: unquoted string, raw numeric lexeme,
 * `true` / `false`, or `null`. Works for both source-span Tapes and auxiliary
 * raw text Tapes (e.g. CSV cells flagged with `FLAG_AUX_RAW`).
 */
export function readScalarText(reader: DocReader, nodeId: NodeId): string {
  if (!isValidNode(reader, nodeId)) return '';
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Error || kind === NodeKind.AliasRef) {
    return reader.rawText(nodeId);
  }
  if (kind !== NodeKind.Scalar) return '';
  switch (reader.subKind(nodeId)) {
    case ScalarSubKind.Null:
      return 'null';
    case ScalarSubKind.BoolFalse:
      return 'false';
    case ScalarSubKind.BoolTrue:
      return 'true';
    case ScalarSubKind.Number:
    case ScalarSubKind.BigInt:
      return reader.rawText(nodeId).trim();
    case ScalarSubKind.String:
    default:
      return unquoteStructuralString(reader.rawText(nodeId));
  }
}

export function resolveStructuralHue(
  reader: DocReader,
  nodeId: NodeId,
): BuiltinHueName {
  if (!isValidNode(reader, nodeId)) return 'neutral';
  if (isErrorNode(reader, nodeId)) return 'red';
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) return 'cyan';

  if (reader.kind(nodeId) === NodeKind.Scalar) {
    switch (reader.subKind(nodeId)) {
      case ScalarSubKind.Null:
        return 'neutral';
      case ScalarSubKind.BoolTrue:
      case ScalarSubKind.BoolFalse:
        return 'blue';
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt:
        return 'green';
      case ScalarSubKind.String:
      default:
        return 'amber';
    }
  }

  if (isMappingKind(reader, nodeId)) return 'cyan';
  if (isSequenceKind(reader, nodeId)) return 'purple';
  return 'neutral';
}

function sanitizePreviewText(raw: string): string {
  return raw
    .replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Produces a compact, single-line preview for any node. Uses
 * `DocReader.previewText` with a bounded byte budget so huge nodes never copy
 * their entire source text.
 */
export function formatStructuralPreview(
  reader: DocReader,
  nodeId: NodeId,
  maxChars = 60,
): string {
  if (!isValidNode(reader, nodeId)) return '';
  const limit = Number.isFinite(maxChars)
    ? Math.max(0, Math.floor(maxChars))
    : 60;
  if (limit <= 0) return '';

  let raw = '';
  try {
    raw = reader.previewText(nodeId, Math.max(4, limit * 4));
  } catch {
    raw = '';
  }
  if (raw.length === 0) {
    try {
      raw = reader.rawText(nodeId);
    } catch {
      raw = '';
    }
  }

  const clean = sanitizePreviewText(raw);
  const chars = Array.from(clean);
  if (chars.length <= limit) return clean;
  if (limit === 1) return '…';
  return `${chars.slice(0, limit - 1).join('')}…`;
}

const IDENTIFIER_SEGMENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Computes a canonical JSONPath-style path (`$.services[0].name`). */
export function computeNodePath(reader: DocReader, nodeId: NodeId): string {
  if (!isValidNode(reader, nodeId)) return '$';
  const rootId = reader.rootId;
  if (nodeId === rootId) return '$';
  const segments: string[] = [];
  let cur = nodeId;
  let guard = 0;
  while (cur !== rootId && cur !== NONE_ID && guard++ < 100_000) {
    const parentId = reader.parent(cur);
    if (parentId === NONE_ID) break;
    if (isMappingKind(reader, parentId)) {
      const pairs = mappingPairsOf(reader, parentId);
      const found = pairs.find(
        (pair) => pair.valueId === cur || pair.keyId === cur,
      );
      if (found !== undefined) {
        segments.unshift(
          IDENTIFIER_SEGMENT_RE.test(found.key)
            ? `.${found.key}`
            : `[${JSON.stringify(found.key)}]`,
        );
      } else {
        segments.unshift('[?]');
      }
    } else {
      const kids = childIdsOf(reader, parentId);
      const index = kids.indexOf(cur);
      segments.unshift(`[${index >= 0 ? index : 0}]`);
    }
    cur = parentId;
  }
  return `$${segments.join('')}`;
}

/** Computes an RFC 6901 JSON Pointer (`/services/0/name`). */
export function computeJsonPointer(reader: DocReader, nodeId: NodeId): string {
  if (!isValidNode(reader, nodeId)) return '';
  const rootId = reader.rootId;
  if (nodeId === rootId) return '';
  const segments: string[] = [];
  let cur = nodeId;
  let guard = 0;
  while (cur !== rootId && cur !== NONE_ID && guard++ < 100_000) {
    const parentId = reader.parent(cur);
    if (parentId === NONE_ID) break;
    if (isMappingKind(reader, parentId)) {
      const pairs = mappingPairsOf(reader, parentId);
      const found = pairs.find(
        (pair) => pair.valueId === cur || pair.keyId === cur,
      );
      const key = found?.key ?? '';
      segments.unshift(key.replace(/~/g, '~0').replace(/\//g, '~1'));
    } else {
      const kids = childIdsOf(reader, parentId);
      const index = kids.indexOf(cur);
      segments.unshift(String(index >= 0 ? index : 0));
    }
    cur = parentId;
  }
  return `/${segments.join('/')}`;
}
