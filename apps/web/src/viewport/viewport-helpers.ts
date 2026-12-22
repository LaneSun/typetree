import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import {
  TextMeasurer,
  type InlineCompletionItem,
  type Rect,
  type ThemePaletteSnapshot,
} from '@typetree/layout-renderer';
import {
  JSON_WIDGET_STYLE_CSS,
  computeJsonPath,
  detectAnyTabularKind,
  detectTabularKind,
  isJsonError,
  readJsonKey,
  type JsonQuickInsertKind,
} from '@typetree/plugin-json';
import { computeRowHeightPx } from '../workspace/settings.js';

const WIDGET_STYLE_TAG_ID = 'tt-json-widgets-style';
const CELL_PAD_X = 4;

export function createEffectiveViewportPalette(
  base: ThemePaletteSnapshot,
  fontSizePx: number,
  density?: 'compact' | 'comfortable',
): ThemePaletteSnapshot {
  const safeFont =
    Number.isFinite(fontSizePx) && fontSizePx > 0
      ? Math.round(fontSizePx)
      : base.fontSizePx;
  const lineHeightPx =
    density === undefined
      ? Math.round(safeFont * 1.5)
      : computeRowHeightPx({
          fontSizePx: safeFont as 11 | 12 | 13 | 14,
          density,
        });
  if (base.fontSizePx === safeFont && base.lineHeightPx === lineHeightPx) {
    return base;
  }
  return {
    ...base,
    fontSizePx: safeFont,
    lineHeightPx,
  };
}

export function paddedCellTextRect(r: Rect): Rect {
  return {
    x: r.x + CELL_PAD_X,
    y: r.y,
    width: Math.max(0, r.width - CELL_PAD_X * 2),
    height: r.height,
  };
}

export function ensureWidgetStyleSheet(doc: Document): void {
  if (doc.getElementById(WIDGET_STYLE_TAG_ID) !== null) return;
  const style = doc.createElement('style');
  style.id = WIDGET_STYLE_TAG_ID;
  style.textContent = JSON_WIDGET_STYLE_CSS;
  doc.head.appendChild(style);
}

export function createCanvasTextMeasurer(
  doc: Document,
  fontSizePx: number,
  lineHeightPx: number,
  fontMono = "'JetBrains Mono', ui-monospace, monospace",
  fontSans = 'system-ui, -apple-system, sans-serif',
): {
  readonly measurer: TextMeasurer;
  readonly resetFontCache: () => void;
} {
  const measureCanvas = doc.createElement('canvas');
  const ctx = measureCanvas.getContext('2d');
  if (ctx === null) {
    const measurer = new TextMeasurer({
      fontSize: fontSizePx,
      lineHeight: lineHeightPx,
    });
    return { measurer, resetFontCache: () => measurer.clearCache() };
  }
  let lastFont = '';
  const measurer = new TextMeasurer({
    fontSize: fontSizePx,
    lineHeight: lineHeightPx,
    measureFn: (text: string, mono: boolean, fontSize: number): number => {
      const family = mono ? fontMono : fontSans;
      const nextFont = `${fontSize}px ${family}`;
      if (nextFont !== lastFont) {
        ctx.font = nextFont;
        lastFont = nextFont;
      }
      return Math.ceil(ctx.measureText(text).width + 0.5);
    },
  });
  return {
    measurer,
    resetFontCache: () => {
      lastFont = '';
      ctx.font = `${fontSizePx}px ${fontSans}`;
      measurer.clearCache();
    },
  };
}

/**
 * Finds the first structured tabular node (object-array / homogeneous-map) via
 * DFS. When none is present, falls back to the root if it is any tabular shape
 * (flat object, primitive array or 2D matrix array) so `'table'` view mode
 * works for non-typical tables too.
 */
export function findFirstTabularNodeForViewport(
  reader: DocReader,
  rootId: NodeId,
): NodeId | null {
  if (rootId === NONE_ID || !reader.exists(rootId)) return null;
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  let visited = 0;
  while (stack.length > 0 && visited < 5000) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    visited += 1;
    if (detectTabularKind(reader, id) !== null) return id;
    let child = reader.firstChild(id);
    const children: NodeId[] = [];
    while (child !== NONE_ID) {
      children.push(child);
      child = reader.nextSibling(child);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const next = children[i];
      if (next !== undefined) stack.push(next);
    }
  }
  if (detectAnyTabularKind(reader, rootId) !== null) return rootId;
  return null;
}

export const QUICK_INSERT_HOTKEYS: Readonly<Record<string, JsonQuickInsertKind>> = {
  c: 'null',
  n: 'number',
  x: 'string',
  b: 'boolean',
  '[': 'array',
  v: 'varray',
  '{': 'object',
  h: 'hobject',
};

export function isNonKeyBooleanScalar(
  reader: DocReader,
  nodeId: NodeId,
): boolean {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
  if (reader.kind(nodeId) !== NodeKind.Scalar) return false;
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) return false;
  const sub = reader.subKind(nodeId);
  return sub === ScalarSubKind.BoolTrue || sub === ScalarSubKind.BoolFalse;
}

export function isEditableScalar(reader: DocReader, nodeId: NodeId): boolean {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
  if (reader.kind(nodeId) !== NodeKind.Scalar) return false;
  return !isJsonError(reader, nodeId);
}

export function isTabTextEditableScalar(
  reader: DocReader,
  nodeId: NodeId,
): boolean {
  return isEditableScalar(reader, nodeId) && !isNonKeyBooleanScalar(reader, nodeId);
}

export function resolveDrillLabel(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '$';
  if (nodeId === reader.rootId) return '$';
  const parentId = reader.parent(nodeId);
  if (parentId !== NONE_ID && reader.exists(parentId)) {
    if (reader.kind(parentId) === NodeKind.Mapping) {
      let cur = reader.firstChild(parentId);
      let prevKey: NodeId = NONE_ID;
      while (cur !== NONE_ID && cur !== nodeId) {
        if ((reader.flags(cur) & FLAG_IS_KEY) !== 0) prevKey = cur;
        cur = reader.nextSibling(cur);
      }
      if (
        cur === nodeId &&
        prevKey !== NONE_ID &&
        (reader.flags(prevKey) & FLAG_IS_KEY) !== 0
      ) {
        return readJsonKey(reader, prevKey);
      }
    }
    if (reader.kind(parentId) === NodeKind.Sequence) {
      let cur = reader.firstChild(parentId);
      let idx = 0;
      while (cur !== NONE_ID) {
        if (cur === nodeId) return `[${idx}]`;
        idx += 1;
        cur = reader.nextSibling(cur);
      }
    }
  }
  return computeJsonPath(reader, nodeId);
}

export function formatCompletionValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object') {
    try {
      const text = JSON.stringify(value);
      return text === undefined ? String(value) : text;
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function normalizeCompletionQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function filterCompletionQuery(
  items: readonly InlineCompletionItem[],
  query: string,
): readonly InlineCompletionItem[] {
  const needle = normalizeCompletionQuery(query);
  if (needle.length === 0) return items;
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(needle) ||
      item.insertText.toLowerCase().includes(needle),
  );
}

export interface ViewportLayoutCacheKeyInput {
  readonly tabId: string;
  readonly rootId: NodeId;
  readonly viewMode: string;
  readonly viewStateVersion: number;
  readonly storeEpoch: number;
  readonly diagEpoch: number;
  readonly facetsVersion: number;
  readonly showComments: boolean;
  readonly showTableSummaryRow: boolean;
  readonly stringWordWrap?: boolean;
  readonly bodyMaxWidth?: number | null;
  readonly maxInlinePreviewRows: number;
  readonly activeSchemaUri: string | null;
  readonly schemaEpoch: number;
  readonly hasWidgets: boolean;
  readonly density: string;
  readonly fontSizePx: number;
  readonly themeMode: string;
  readonly columnPreviews: ReadonlyMap<NodeId, number>;
  readonly colWidthPreviews: ReadonlyMap<string, number>;
}

export function buildViewportLayoutCacheKey(
  input: ViewportLayoutCacheKeyInput,
): string {
  const columnPreviews =
    input.columnPreviews.size === 0
      ? ''
      : [...input.columnPreviews.entries()]
          .sort((a, b) => a[0] - b[0] || a[1] - b[1])
          .map(([id, count]) => `${id}:${count}`)
          .join(',');
  const colWidthPreviews =
    input.colWidthPreviews.size === 0
      ? ''
      : [...input.colWidthPreviews.entries()]
          .sort((a, b) =>
            a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1],
          )
          .map(([key, width]) => `${key}=${width}`)
          .join(',');
  return JSON.stringify([
    input.tabId,
    input.rootId,
    input.viewMode,
    input.viewStateVersion,
    input.storeEpoch,
    input.diagEpoch,
    input.facetsVersion,
    input.showComments,
    input.showTableSummaryRow,
    input.stringWordWrap ?? false,
    input.bodyMaxWidth ?? null,
    input.maxInlinePreviewRows,
    input.activeSchemaUri,
    input.schemaEpoch,
    input.hasWidgets,
    input.density,
    input.fontSizePx,
    input.themeMode,
    columnPreviews,
    colWidthPreviews,
  ]);
}
