import type { DocStore, FacetRegistry, NodeId } from '@typetree/core';
import type {
  NodeDescriber,
  PrimitiveDescriptor,
} from '@typetree/layout-renderer';
import { LensFacet, type LensPlugin } from '@typetree/plugin-sdk';

export interface FacetAwareDescriberOptions {
  readonly baseDescriber: NodeDescriber;
  readonly facets: FacetRegistry;
  readonly getStore: () => DocStore;
  readonly getOverrideLensId?: (nodeId: NodeId) => string | undefined;
  readonly getSchemaType?: (nodeId: NodeId) => string | undefined;
  /**
   * Optional set of built-in lens IDs already handled by `baseDescriber`
   * (e.g. `json.block`, `json.table`, `json.matrix`, `json.raw`). Skipped
   * during default dispatch unless explicitly selected by `getOverrideLensId`.
   */
  readonly ignoreLensIds?: ReadonlySet<string>;
}

type DescriptorPatch = Partial<Omit<PrimitiveDescriptor, 'nodeId'>>;

const PATCH_STRING_KEYS = [
  'surface',
  'decor',
  'hue',
  'container',
  'text',
  'align',
  'placeholderText',
  'tagText',
  'customPainterId',
  'domSlotId',
  'badgeText',
  'collapsedSummary',
  'collapsedPreview',
  'stickyTitle',
  'stickySummary',
] as const;

const PATCH_BOOLEAN_KEYS = [
  'multiline',
  'mono',
  'stickyHeader',
  'showArrow',
  'editable',
  'scalableRight',
  'collapsible',
  'collapsed',
  'booleanPill',
] as const;

const PATCH_OBJECT_KEYS = [
  'tableMeta',
  'leadingComment',
  'trailingComment',
  'danglingComment',
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPrimitiveDescriptor(value: unknown): value is PrimitiveDescriptor {
  if (!isPlainObject(value)) return false;
  return (
    typeof value['surface'] === 'string' &&
    typeof value['hue'] === 'string' &&
    typeof value['decor'] === 'string'
  );
}

function extractPatch(value: unknown): DescriptorPatch | undefined {
  if (!isPlainObject(value)) return undefined;
  const patch: Record<string, unknown> = {};
  let hasField = false;

  for (const key of PATCH_STRING_KEYS) {
    const field = value[key];
    if (typeof field === 'string') {
      patch[key] = field;
      hasField = true;
    }
  }
  for (const key of PATCH_BOOLEAN_KEYS) {
    const field = value[key];
    if (typeof field === 'boolean') {
      patch[key] = field;
      hasField = true;
    }
  }
  const diagnosticSeverity = value['diagnosticSeverity'];
  if (diagnosticSeverity === 'error' || diagnosticSeverity === 'warning') {
    patch['diagnosticSeverity'] = diagnosticSeverity;
    hasField = true;
  }
  const columns = value['columns'];
  if (typeof columns === 'number' && Number.isFinite(columns)) {
    patch['columns'] = columns;
    hasField = true;
  }
  const children = value['children'];
  if (
    Array.isArray(children) &&
    children.every((child) => typeof child === 'number')
  ) {
    patch['children'] = children;
    hasField = true;
  }
  for (const key of PATCH_OBJECT_KEYS) {
    const field = value[key];
    if (isPlainObject(field)) {
      patch[key] = field;
      hasField = true;
    }
  }

  return hasField ? (patch as DescriptorPatch) : undefined;
}

function orderCandidates(
  candidates: readonly LensPlugin[],
  overrideLensId: string | undefined,
): readonly LensPlugin[] {
  if (overrideLensId === undefined || overrideLensId.length === 0) {
    return candidates;
  }
  const preferred = candidates.find((lens) => lens.id === overrideLensId);
  if (preferred === undefined) return candidates;
  return [
    preferred,
    ...candidates.filter((candidate) => candidate !== preferred),
  ];
}

/**
 * Wraps a base `NodeDescriber` with plugin-contributed `LensFacet` entries.
 *
 * A lens may return a complete `PrimitiveDescriptor` (used as-is with the
 * requested `nodeId` enforced), or a partial descriptor patch (surface/hue/
 * decor/text/badges/painters/DOM slots/...) merged over the base descriptor.
 * Lens failures are isolated: a throwing `canRender`/`render` never breaks the
 * describer and simply falls through to the next candidate or base describer.
 */
export function createFacetAwareDescriber(
  options: FacetAwareDescriberOptions,
): NodeDescriber {
  return (reader, nodeId, store, parentSlot): PrimitiveDescriptor => {
    const { facets, baseDescriber } = options;
    const resolvedStore = store ?? options.getStore();
    const kind = reader.kind(nodeId);
    const traits = reader.traits(nodeId);
    const schemaType = options.getSchemaType?.(nodeId);
    const overrideLensId = options.getOverrideLensId?.(nodeId);
    const ignoreLensIds = options.ignoreLensIds;
    const candidates = orderCandidates(
      facets.query(LensFacet, kind),
      overrideLensId,
    );

    for (const lens of candidates) {
      if (
        ignoreLensIds !== undefined &&
        ignoreLensIds.has(lens.id) &&
        lens.id !== overrideLensId
      ) {
        continue;
      }
      if (typeof lens.render !== 'function') continue;
      let canRender = false;
      try {
        canRender = lens.canRender({
          reader,
          nodeId,
          kind,
          traits,
          ...(schemaType !== undefined ? { schemaType } : {}),
        });
      } catch {
        continue;
      }
      if (!canRender) continue;

      let rendered: unknown;
      try {
        rendered = lens.render({
          reader,
          store: resolvedStore,
          nodeId,
          selection: null,
        });
      } catch {
        continue;
      }
      if (rendered === undefined || rendered === null) continue;

      if (isPrimitiveDescriptor(rendered)) {
        return { ...rendered, nodeId };
      }

      const patch = extractPatch(rendered);
      if (patch !== undefined) {
        const base = baseDescriber(reader, nodeId, resolvedStore, parentSlot);
        return { ...base, ...patch, nodeId };
      }
    }

    return baseDescriber(reader, nodeId, resolvedStore, parentSlot);
  };
}
