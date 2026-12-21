import type {
  DocReader,
  DocStore,
  FacetRegistry,
  NodeId,
} from '@typetree/core';
import type {
  CustomPainter,
  DomSlotDescriptor,
  HitTarget,
  NodeDescriber,
} from '@typetree/layout-renderer';
import {
  CustomPainterFacet,
  DomSlotFacet,
  type PluginCustomPainter,
} from '@typetree/plugin-sdk';
import type { JsonViewStateStore } from '@typetree/plugin-json';
import { createFacetAwareDescriber } from '@typetree/structural-workbench';

export const BUILTIN_JSON_LENS_IDS: ReadonlySet<string> = new Set([
  'json.block',
  'json.table',
  'json.matrix',
  'json.raw',
]);

export const BUILTIN_LENS_MODES: ReadonlySet<string> = new Set([
  'auto',
  'block',
  'table',
  'matrix',
  'raw',
]);

function bridgePluginCustomPainter(
  painter: PluginCustomPainter,
): CustomPainter {
  const bridged: CustomPainter = {
    id: painter.id,
    ...(painter.cachePolicy !== undefined
      ? { cachePolicy: painter.cachePolicy }
      : {}),
    measure: (reader, nodeId, maxWidth, maxHeight) =>
      painter.measure(reader, nodeId, maxWidth, maxHeight),
    paint: (ctx, rect, reader, nodeId, palette) =>
      painter.paint(ctx, rect, reader, nodeId, palette),
  };
  if (typeof painter.hitTest !== 'function') return bridged;
  const hitTest = painter.hitTest.bind(painter);
  return {
    ...bridged,
    hitTest: (localX, localY, rect, reader, nodeId) =>
      (hitTest(localX, localY, rect, reader, nodeId) ?? null) as HitTarget | null,
  };
}

export function collectPluginCustomPainters(
  facets: FacetRegistry,
): ReadonlyMap<string, CustomPainter> {
  const painters = new Map<string, CustomPainter>();
  for (const painter of facets.queryGlobal(CustomPainterFacet)) {
    if (typeof painter.id !== 'string' || painter.id.length === 0) continue;
    if (painters.has(painter.id)) continue;
    painters.set(painter.id, bridgePluginCustomPainter(painter));
  }
  return painters;
}

export function mergePluginDomSlots(
  baseSlots: ReadonlyMap<string, DomSlotDescriptor>,
  facets: FacetRegistry,
): ReadonlyMap<string, DomSlotDescriptor> {
  const merged = new Map<string, DomSlotDescriptor>(baseSlots);
  const seenPluginKeys = new Set<string>();
  for (const slot of facets.queryGlobal(DomSlotFacet)) {
    if (typeof slot.poolKey !== 'string' || slot.poolKey.length === 0) continue;
    if (seenPluginKeys.has(slot.poolKey)) continue;
    seenPluginKeys.add(slot.poolKey);
    merged.set(slot.poolKey, slot);
  }
  return merged;
}

export function createViewportDescriber(options: {
  readonly baseDescriber: NodeDescriber;
  readonly facets: FacetRegistry;
  readonly getStore: () => DocStore;
  readonly viewState: JsonViewStateStore;
  readonly resolveSchemaType?: (
    reader: DocReader,
    nodeId: NodeId,
  ) => string | undefined;
}): NodeDescriber {
  const { baseDescriber, facets, getStore, viewState, resolveSchemaType } =
    options;
  return createFacetAwareDescriber({
    baseDescriber,
    facets,
    getStore,
    ignoreLensIds: BUILTIN_JSON_LENS_IDS,
    getOverrideLensId: (nodeId) => {
      const mode: string | undefined = viewState.get(nodeId)?.lensMode;
      return mode !== undefined && !BUILTIN_LENS_MODES.has(mode)
        ? mode
        : undefined;
    },
    ...(resolveSchemaType !== undefined
      ? {
          getSchemaType: (nodeId: NodeId) =>
            resolveSchemaType(getStore().reader, nodeId),
        }
      : {}),
  });
}
