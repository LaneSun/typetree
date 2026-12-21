import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { ThemePaletteSnapshot } from '@typetree/layout-renderer';
import { createEffectiveViewportPalette } from '../src/json-viewport.js';

vi.mock('@typetree/ui-shell', async () => {
  const controls = await import('@typetree/ui-shell/controls');
  const service = await import('../../../packages/ui-shell/src/service.js');
  return { ...controls, ...service };
});

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));

function makeBasePalette(
  overrides: Partial<ThemePaletteSnapshot> = {},
): ThemePaletteSnapshot {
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
    ...overrides,
  };
}

function readSource(relativePath: string): string {
  return readFileSync(join(SRC_DIR, relativePath), 'utf8');
}

function listSvelteFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSvelteFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.svelte')) {
      files.push(fullPath);
    }
  }
  return files;
}

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(fullPath));
    } else if (
      entry.isFile() &&
      /\.(?:svelte|ts|css)$/.test(entry.name)
    ) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('createEffectiveViewportPalette', () => {
  it('computes lineHeightPx as Math.round(fontSizePx * 1.5)', () => {
    const base = makeBasePalette({ fontSizePx: 12, lineHeightPx: 18 });
    for (const size of [10, 12, 13, 14, 16, 18]) {
      const result = createEffectiveViewportPalette(base, size);
      expect(result.fontSizePx).toBe(size);
      expect(result.lineHeightPx).toBe(Math.round(size * 1.5));
    }
  });

  it('returns the identical base reference when size and line height already match', () => {
    const base = makeBasePalette({ fontSizePx: 14, lineHeightPx: 21 });
    expect(createEffectiveViewportPalette(base, 14)).toBe(base);
    expect(createEffectiveViewportPalette(base, 14).lineHeightPx).toBe(21);
  });

  it('preserves colors and mode while updating font metrics', () => {
    const base = makeBasePalette({
      mode: 'light',
      bg: 'rgb(250, 250, 250)',
      fg: 'rgb(20, 20, 20)',
      selection: 'rgb(10, 20, 30)',
      radius: 4,
      fontSizePx: 12,
      lineHeightPx: 18,
    });
    const result = createEffectiveViewportPalette(base, 16);
    expect(result).not.toBe(base);
    expect(result.mode).toBe('light');
    expect(result.bg).toBe(base.bg);
    expect(result.bgSunken).toBe(base.bgSunken);
    expect(result.fg).toBe(base.fg);
    expect(result.fgBright).toBe(base.fgBright);
    expect(result.selection).toBe(base.selection);
    expect(result.cursorAccent).toBe(base.cursorAccent);
    expect(result.radius).toBe(4);
    expect(result.fontMono).toBe(base.fontMono);
    expect(result.fontSans).toBe(base.fontSans);
    expect(result.resolveHue).toBe(base.resolveHue);
    expect(result.fontSizePx).toBe(16);
    expect(result.lineHeightPx).toBe(24);
  });

  it('handles invalid font sizes safely', () => {
    const base = makeBasePalette({ fontSizePx: 13, lineHeightPx: 20 });
    for (const invalid of [Number.NaN, 0, -5]) {
      const result = createEffectiveViewportPalette(base, invalid);
      expect(result.fontSizePx).toBe(13);
      expect(result.lineHeightPx).toBe(Math.round(13 * 1.5));
      expect(Number.isFinite(result.fontSizePx)).toBe(true);
      expect(Number.isFinite(result.lineHeightPx)).toBe(true);
      expect(result.mode).toBe(base.mode);
      expect(result.bg).toBe(base.bg);
    }
  });
});

describe('static vNext UI regression invariants', () => {
  it('TableToolbar is single-height, portal/MenuSurface based, and complete', () => {
    const source = readSource('components/TableToolbar.svelte');
    expect(source).toContain('height: 23px');
    expect(source).toContain('aria-label="Table columns"');
    expect(source).not.toContain('replaceChildren(');
    expect(source).not.toContain('openComboboxPopover');
    expect(source).toContain('MenuSurface');
    expect(source).toContain('TableExporterOption');
    expect(source).toContain('exporters?: readonly TableExporterOption[]');
    expect(source).toContain('exporters.map(');
    expect(source).not.toContain("'ndjson'");
    expect(source).not.toContain("'table.export.csv'");
    expect(source).not.toContain("'table.export.tsv'");
    expect(/<select\b/i.test(source)).toBe(false);

    const disabledMoveBlock =
      /\.tt-tbl-col-move:disabled\)?\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(disabledMoveBlock).toBeDefined();
    expect(disabledMoveBlock).toContain('opacity: 0.28');
    expect(disabledMoveBlock).toContain('cursor: not-allowed');
  });

  it('NodeInspectorPanel wraps words without break-all', () => {
    const source = readSource('components/NodeInspectorPanel.svelte');
    expect(source).not.toContain('word-break: break-all');
    expect(source).toContain('overflow-wrap: break-word');
    expect(source).toContain('word-break: normal');
  });

  it('JsonWorkbenchApp removes legacy diff/theme chrome and inline view rendering', () => {
    const source = readSource('JsonWorkbenchApp.svelte');
    expect(source).not.toContain('tt-diff-backdrop');
    expect(source).not.toContain('z-index: 640');
    expect(source).not.toContain('renderView');
    expect(source).not.toContain('.tt-hdr-theme');
    expect(source).not.toContain('headerOverflow');
    expect(source).not.toContain('ExplorerSamplesView');
  });

  it('app.css positions the extra-properties popover on the menu layer without a shadow', () => {
    const source = readSource('app.css');
    const block = /\.tt-extra-popover\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(block).toBeDefined();
    expect(block).toContain('z-index: var(--tt-z-menu, 940)');
    expect(block).toContain('box-shadow: none');
  });

  it('uses zero native select elements or color/date/range inputs across all svelte files', () => {
    const violations: string[] = [];
    for (const file of listSvelteFiles(SRC_DIR)) {
      const source = readFileSync(file, 'utf8');
      if (/<select\b/i.test(source)) {
        violations.push(`${file}: native <select>`);
      }
      if (
        /<input\b[^>]*\btype\s*=\s*["']?(?:color|date|range)\b/i.test(source)
      ) {
        violations.push(`${file}: native color/date/range <input>`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('static source audit finds zero legacy radius, samples view, autosave copy, dirty-span labels or native controls', () => {
    const files = listSourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (source.includes('var(--tt-radius, 2px)')) {
        violations.push(`${file}: var(--tt-radius, 2px)`);
      }
      if (source.includes('ExplorerSamplesView')) {
        violations.push(`${file}: ExplorerSamplesView`);
      }
      if (source.includes('自动保存 IndexedDB')) {
        violations.push(`${file}: 自动保存 IndexedDB`);
      }
      if (source.includes('Dirty-Span')) {
        violations.push(`${file}: Dirty-Span`);
      }
    }
    expect(violations).toEqual([]);

    const controlViolations: string[] = [];
    for (const file of listSvelteFiles(SRC_DIR)) {
      const source = readFileSync(file, 'utf8');
      if (/<select\b/i.test(source)) {
        controlViolations.push(`${file}: native <select>`);
      }
      if (
        /<input\b[^>]*\btype\s*=\s*["']?(?:color|date|range)\b/i.test(source)
      ) {
        controlViolations.push(`${file}: native color/date/range <input>`);
      }
    }
    expect(controlViolations).toEqual([]);
  });
});
