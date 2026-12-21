import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocStore, NodeKind, ScalarSubKind } from '@typetree/core';
import {
  buildGhostCellInsertTransaction,
  buildMoveSiblingTransaction,
  childIdsOf,
  formatScalarForInlineEdit,
  mappingPairsOf,
  navigateWithFoldAction,
  parseJsoncWithMeta,
  parseLooseScalar,
  parseScalarInput,
  readJsonString,
  selectAllProgressive,
  validateKeyInput,
} from '@typetree/plugin-json';
import { SchemaFacet, CodecFacet } from '@typetree/plugin-sdk';
import { createThemeService } from '@typetree/ui-shell';
import { createEffectiveViewportPalette } from '../src/json-viewport.js';
import {
  createJsonWorkbenchState,
  type JsonWorkbenchState,
} from '../src/json-workbench-state.js';
import { computeRowHeightPx } from '../src/workspace/settings.js';
import { createWebPlatformHost } from '../src/workspace/index.js';

vi.mock('@typetree/ui-shell', async () => {
  const controls = await import('@typetree/ui-shell/controls');
  const service = await import('../../../packages/ui-shell/src/service.js');
  return { ...controls, ...service };
});

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));
const encoder = new TextEncoder();

function readViewportSource(): string {
  return readFileSync(join(SRC_DIR, 'json-viewport.ts'), 'utf8');
}

function makeBasePalette(): import('@typetree/layout-renderer').ThemePaletteSnapshot {
  return {
    mode: 'dark',
    bg: 'oklch(0.22 0 0)',
    bgSunken: 'oklch(0.19 0 0)',
    bgElevated: 'oklch(0.25 0 0)',
    border: 'oklch(0.28 0 0)',
    borderStrong: 'oklch(0.37 0 0)',
    fg: 'oklch(0.78 0 0)',
    fgBright: 'oklch(0.95 0 0)',
    fgMuted: 'oklch(0.54 0 0)',
    selection: 'oklch(0.58 0.14 240)',
    selectionFill: 'oklch(0.58 0.14 240 / 0.22)',
    cursorAccent: 'oklch(0.66 0.18 240)',
    searchHighlight: 'oklch(0.68 0.14 82 / 0.28)',
    searchActive: 'oklch(0.72 0.17 82 / 0.52)',
    radius: 2,
    fontMono: "'JetBrains Mono', ui-monospace, monospace",
    fontSans: 'system-ui, -apple-system, sans-serif',
    fontSizePx: 12,
    lineHeightPx: 18,
    resolveHue: () => ({
      fg: 'oklch(0.76 0.105 195)',
      bg: 'oklch(0.72 0.1 195 / 0.12)',
      stroke: 'oklch(0.68 0.11 195 / 0.45)',
      fill: 'oklch(0.72 0.11 195 / 0.22)',
    }),
  };
}

function parseStore(text: string): DocStore {
  const parsed = parseJsoncWithMeta(encoder.encode(text));
  return DocStore.fromTape(
    parsed.tape,
    parsed.rootId,
    parsed.sourceBytes,
    parsed.keys,
  );
}

function nodeSelection(nodeId: number) {
  return {
    type: 'nodes' as const,
    anchorId: nodeId,
    focusId: nodeId,
    nodeIds: [nodeId],
  };
}

function findValue(store: DocStore, mappingId: number, key: string): number {
  const pair = mappingPairsOf(store.reader, mappingId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) throw new Error(`Missing key ${key}`);
  return pair.valueId;
}

describe('createEffectiveViewportPalette density & legacy parity', () => {
  it('keeps 2-arg behavior as round(fontSize * 1.5)', () => {
    const base = makeBasePalette();
    for (const size of [10, 11, 12, 13, 14, 18]) {
      const result = createEffectiveViewportPalette(base, size);
      expect(result.fontSizePx).toBe(size);
      expect(result.lineHeightPx).toBe(Math.round(size * 1.5));
    }
    const exact = makeBasePalette();
    exact.fontSizePx = 14;
    exact.lineHeightPx = 21;
    expect(createEffectiveViewportPalette(exact, 14)).toBe(exact);
  });

  it('uses computeRowHeightPx when density is provided', () => {
    const base = makeBasePalette();
    const unique = makeBasePalette();
    unique.lineHeightPx = 1;
    for (const size of [11, 12, 13, 14]) {
      const compact = createEffectiveViewportPalette(unique, size, 'compact');
      const comfortable = createEffectiveViewportPalette(
        unique,
        size,
        'comfortable',
      );
      expect(compact.lineHeightPx).toBe(
        computeRowHeightPx({
          fontSizePx: size as 11 | 12 | 13 | 14,
          density: 'compact',
        }),
      );
      expect(comfortable.lineHeightPx).toBe(
        computeRowHeightPx({
          fontSizePx: size as 11 | 12 | 13 | 14,
          density: 'comfortable',
        }),
      );
      expect(comfortable.lineHeightPx).toBeGreaterThan(compact.lineHeightPx);
    }
    // Unified SSOT formula: compact = fontSizePx + 9, comfortable = fontSizePx + 13.
    expect(
      createEffectiveViewportPalette(base, 12, 'compact').lineHeightPx,
    ).toBe(21);
    expect(
      createEffectiveViewportPalette(base, 12, 'comfortable').lineHeightPx,
    ).toBe(25);
    expect(
      createEffectiveViewportPalette(base, 14, 'compact').lineHeightPx,
    ).toBe(23);
    expect(
      createEffectiveViewportPalette(base, 14, 'comfortable').lineHeightPx,
    ).toBe(27);
    // Legacy 2-arg behavior remains Math.round(fontSizePx * 1.5).
    expect(createEffectiveViewportPalette(base, 14).lineHeightPx).toBe(21);
  });
});

describe('Wave 5D-3 viewport wiring audit', () => {
  const source = readViewportSource();

  it('passes density, font parity and live duplicate-key into layout', () => {
    expect(source).toContain('wb.settings.peek().density');
    expect(source).toContain('settings.density');
    expect(source).toContain('computeRowHeightPx');
    expect(source).toContain('appliedDensity');
    expect(source).toContain('palette.fontMono');
    expect(source).toContain('palette.fontSans');
    expect(source).toContain('isDuplicateKey: (nid) => wb.isDuplicateKey(nid)');
  });

  it('wires sticky insets, single-snap renderCamera, zoom actions and circuit breaker', () => {
    expect(source).toContain('createEmptyStickyFrameState');
    expect(source).toContain('lastStickyState = packet.sticky');
    expect(source).toContain('ensureRectVisibleWithSticky');
    expect(source).toContain('lastStickyState.getSafeInsetsForRect');
    expect(source).toContain('clock.getRenderCamera()');
    expect(source).not.toContain('clock.zoomAt');
    expect(source).toContain('clock.setZoom');
    expect(source).toContain('selectRawRange: (start, end)');
    expect(source).toContain('rawEditor.setSelectionRange(start, end)');
    expect(source).toContain('onPainterError');
    expect(source).toContain('reportPluginCircuitBreak');
    expect(source).toContain('onTabClosed');
    expect(source).toContain('cameraByTab.delete(tabId)');
    expect(source).toContain("tbl.getCellRect(rowValueId, '$key')");
    expect(source).toContain('onStickyAncestorClick');
    expect(source).toContain('isPanning: () => clock.isPanning()');
    expect(source).toContain('scrollBy: (dxWorld, dyWorld) => clock.scrollBy(dxWorld, dyWorld)');
  });

  it('wires ScalarCodec, schema/ghost completions and dual-MIME clipboard', () => {
    expect(source).toContain('formatScalarForInlineEdit(reader, nodeId)');
    expect(source).toContain('parseScalarInput(nextText');
    expect(source).toContain('parseLooseScalar(nextText)');
    expect(source).toContain('validateKeyInput(nextText)');
    expect(source).toContain("'ENUM'");
    expect(source).toContain("'VAL'");
    expect(source).toContain('const rich = ev.clipboardData?.getData(TYPETREE_CLIPBOARD_MIME)');
    expect(source).toContain('serializeClipboardPayload(payload)');
    expect(source).toContain('clipboardData.setData(');
    expect(source).toContain('TYPETREE_CLIPBOARD_MIME');
    expect(source).toContain("setData('text/plain'");
  });

  it('retires the global switchboard and keeps fold-aware canvas navigation', () => {
    expect(source).not.toContain('onHostKeyDownCapture');
    expect(source).toContain('navigateWithFoldAction');
    expect(source).toContain('selectAllProgressive');
    expect(source).toContain('buildMoveSiblingTransaction');
    expect(source).toContain('projectSelectionForViewMode');
    expect(source).toContain('openCanvasHoverCard');
    expect(source).toContain('applyDiagnosticQuickFix');
    expect(source).not.toContain('box-shadow');
    expect(source).not.toContain('boxShadow');
  });

  it('implements priority Escape unwind ordering', () => {
    const escapeBlock = source.slice(
      source.indexOf("if (key === 'Escape')"),
      source.indexOf("if (mod && lowerKey === 'z')"),
    );
    const markers = [
      'extraPopoverHandle !== null',
      'hoverCardHandle !== null',
      'wb.searchOpen.peek()',
      "sel?.type === 'slot'",
      "sel?.type === 'nodes' && sel.nodeIds.length > 1",
      "sel?.type === 'cells' &&",
      'wb.drillStack.canPop',
      'wb.setSelection(null)',
    ];
    let lastIndex = -1;
    for (const marker of markers) {
      const index = escapeBlock.indexOf(marker);
      expect(index, marker).toBeGreaterThan(lastIndex);
      lastIndex = index;
    }
  });

  it('wires split sash, raw draft and codec editorLanguage sync', () => {
    expect(source).toContain('tt-json-split-sash');
    expect(source).toContain("setAttribute('role', 'separator')");
    expect(source).toContain('wb.setSplitPaneRatio');
    expect(source).toContain('wb.setRawDraft');
    expect(source).toContain('wb.rawDraftText()');
    expect(source).toContain('wb.rawDraftDirty()');
    expect(source).toContain('CodecFacet');
    expect(source).toContain('editorLanguage');
    expect(source).toContain("rawEditor.language = 'jsonc'");
    expect(source).toContain("rawEditor.language = 'plain'");
  });

  it('decouples splitPaneRatio updates from full-tree relayout', () => {
    const layoutStart = source.indexOf('const stopLayoutEffect = runEffect');
    const splitStart = source.indexOf('const stopSplitRatioEffect = runEffect');
    const overlayStart = source.indexOf('const stopOverlayEffect = runEffect');
    expect(layoutStart).toBeGreaterThan(-1);
    expect(splitStart).toBeGreaterThan(layoutStart);
    expect(overlayStart).toBeGreaterThan(splitStart);

    const layoutBlock = source.slice(layoutStart, splitStart);
    expect(layoutBlock).not.toContain('splitPaneRatio');

    const splitBlock = source.slice(splitStart, overlayStart);
    expect(splitBlock).toContain('wb.splitPaneRatio()');
    expect(splitBlock).not.toContain('layoutDirty');
    expect(splitBlock).toContain('rawPane.style.flex');
    expect(splitBlock).toContain('renderer.resize');
    expect(splitBlock).toContain('rawEditor.layout()');
    expect(splitBlock).toContain('clock.markDirty()');
  });
});

describe('Wave 5D-3 workbench state behaviors', () => {
  let live: JsonWorkbenchState[] = [];

  beforeEach(() => {
    live = [];
  });

  afterEach(() => {
    for (const wb of live.splice(0)) {
      try {
        wb.dispose();
      } catch {
        // keep teardown moving
      }
    }
  });

  function createWorkbench(): JsonWorkbenchState {
    const wb = createJsonWorkbenchState(createThemeService('dark'), {
      platformHost: createWebPlatformHost(),
    });
    live.push(wb);
    return wb;
  }

  it('clamps splitPaneRatio and persists it through the state signal', () => {
    const wb = createWorkbench();
    wb.setSplitPaneRatio(0.65);
    expect(wb.splitPaneRatio()).toBe(0.65);
    wb.setSplitPaneRatio(0.01);
    expect(wb.splitPaneRatio()).toBe(0.2);
    wb.setSplitPaneRatio(0.99);
    expect(wb.splitPaneRatio()).toBe(0.8);
    wb.setSplitPaneRatio(Number.NaN);
    expect(wb.splitPaneRatio()).toBe(0.8);
  });

  it('tracks raw drafts per tab and clears dirty state when draft is cleared', () => {
    const wb = createWorkbench();
    wb.loadJsoncText('{"a": 1}', 'a.json');
    const firstTab = wb.activeTabId();
    expect(wb.rawDraftText()).toBeNull();
    expect(wb.rawDraftDirty()).toBe(false);

    wb.setRawDraft('{"a": 2}');
    expect(wb.rawDraftText()).toBe('{"a": 2}');
    expect(wb.rawDraftDirty()).toBe(true);

    wb.newTab();
    expect(wb.activeTabId()).not.toBe(firstTab);
    wb.loadJsoncText('{"b": 1}', 'b.json');
    expect(wb.rawDraftText()).toBeNull();

    wb.selectTab(firstTab);
    expect(wb.rawDraftText()).toBe('{"a": 2}');
    expect(wb.rawDraftDirty()).toBe(true);

    expect(wb.applyRawSourceText('{"a": 2}')).toBe(true);
    wb.setRawDraft(null);
    expect(wb.rawDraftText()).toBeNull();
    expect(wb.rawDraftDirty()).toBe(false);
  });
});

describe('Wave 5D-3 navigation, reorder and ScalarCodec', () => {
  it('selectAllProgressive escalates siblings then parent', () => {
    const store = parseStore('{"a":1,"b":2,"c":3}');
    const root = store.reader.rootId;
    const b = findValue(store, root, 'b');
    const first = selectAllProgressive(store.reader, nodeSelection(b));
    expect(first?.type).toBe('nodes');
    if (first?.type !== 'nodes') return;
    expect(first.nodeIds.length).toBe(3);

    const container = selectAllProgressive(store.reader, first);
    expect(container?.type).toBe('nodes');
    if (container?.type !== 'nodes') return;
    expect(container.focusId).toBe(root);
  });

  it('buildMoveSiblingTransaction reorders and preserves selection', () => {
    const store = parseStore('{"a":1,"b":2,"c":3}');
    const root = store.reader.rootId;
    const b = findValue(store, root, 'b');
    const sel = nodeSelection(b);
    store.setSelection(sel);
    const tx = buildMoveSiblingTransaction(store, sel, 'up');
    expect(tx).not.toBeNull();
    if (tx !== null) store.dispatch(tx);
    expect(mappingPairsOf(store.reader, root).map((p) => p.key)).toEqual([
      'b',
      'a',
      'c',
    ]);
    expect(store.selection.peek()).toEqual(sel);
  });

  it('navigateWithFoldAction reports collapse/unfold and pages by pageSize', () => {
    const store = parseStore('[1,2,3,4,5,6,7,8]');
    const root = store.reader.rootId;
    const kids = childIdsOf(store.reader, root);
    const firstId = kids[0]!;

    const collapse = navigateWithFoldAction(
      store.reader,
      nodeSelection(root),
      'left',
      { isCollapsed: () => false },
    );
    expect(collapse.foldNodeId).toBe(root);
    expect(collapse.selection?.type).toBe('nodes');

    const unfold = navigateWithFoldAction(
      store.reader,
      nodeSelection(root),
      'right',
      { isCollapsed: () => true },
    );
    expect(unfold.unfoldNodeId).toBe(root);

    const paged = navigateWithFoldAction(
      store.reader,
      nodeSelection(firstId),
      'pageDown',
      { pageSize: 3 },
    );
    expect(paged.selection?.type).toBe('nodes');
    if (paged.selection?.type !== 'nodes') return;
    expect(paged.selection.focusId).toBe(kids[3]);
  });

  it('ScalarCodec preserves explicit quotes, empty strings, booleans and bigints in ghost cells', () => {
    const store = parseStore('{"row":{"a":1}}');
    const root = store.reader.rootId;
    const rowId = findValue(store, root, 'row');

    const quoted = parseLooseScalar('"123"');
    expect(quoted.subKind).toBe(ScalarSubKind.String);
    expect(quoted.value).toBe('123');
    const txQuoted = buildGhostCellInsertTransaction(
      store,
      rowId,
      'quoted',
      quoted.value,
    );
    expect(txQuoted).not.toBeNull();
    if (txQuoted !== null) store.dispatch(txQuoted);
    const quotedValue = findValue(store, rowId, 'quoted');
    expect(store.reader.kind(quotedValue)).toBe(NodeKind.Scalar);
    expect(store.reader.subKind(quotedValue)).toBe(ScalarSubKind.String);
    expect(readJsonString(store.reader, quotedValue)).toBe('123');

    const empty = parseLooseScalar('""');
    expect(empty.value).toBe('');
    const txEmpty = buildGhostCellInsertTransaction(
      store,
      rowId,
      'empty',
      empty.value,
    );
    if (txEmpty !== null) store.dispatch(txEmpty);
    const emptyValue = findValue(store, rowId, 'empty');
    expect(store.reader.subKind(emptyValue)).toBe(ScalarSubKind.String);
    expect(readJsonString(store.reader, emptyValue)).toBe('');

    const number = parseLooseScalar('123');
    expect(number.value).toBe(123);
    const txNum = buildGhostCellInsertTransaction(
      store,
      rowId,
      'number',
      number.value,
    );
    if (txNum !== null) store.dispatch(txNum);
    const numberValue = findValue(store, rowId, 'number');
    expect(store.reader.subKind(numberValue)).toBe(ScalarSubKind.Number);

    const big = parseLooseScalar('9007199254740993');
    expect(typeof big.value).toBe('bigint');
    expect(big.value).toBe(9007199254740993n);

    expect(parseScalarInput('true', { mode: 'strict-boolean' }).ok).toBe(true);
    expect(parseScalarInput('nope', { mode: 'strict-number' }).ok).toBe(false);
    expect(validateKeyInput('').ok).toBe(false);
    expect(validateKeyInput('key').ok).toBe(true);

    const originalNum = findValue(store, root, 'row');
    const scalarSource = parseStore('[true, 12, "text"]');
    const arr = scalarSource.reader.rootId;
    const arrKids = childIdsOf(scalarSource.reader, arr);
    expect(formatScalarForInlineEdit(scalarSource.reader, arrKids[0]!)).toBe(
      'true',
    );
    expect(formatScalarForInlineEdit(scalarSource.reader, arrKids[1]!)).toBe(
      '12',
    );
    expect(formatScalarForInlineEdit(scalarSource.reader, arrKids[2]!)).toBe(
      'text',
    );
    expect(originalNum).toBe(rowId);
  });

});
