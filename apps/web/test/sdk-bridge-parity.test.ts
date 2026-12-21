import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as core from '@typetree/core';
import * as kernel from '@typetree/kernel';
import * as layoutRenderer from '@typetree/layout-renderer';
import * as pluginSdk from '@typetree/plugin-sdk';
import * as uiShellControls from '@typetree/ui-shell/controls';

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_PUBLIC_DIR = join(WEB_ROOT, 'public');
const BRIDGE_DIR = join(WEB_PUBLIC_DIR, 'sdk-bridge');

const NODE_IMPORTABLE_BRIDGES = [
  {
    specifier: '@typetree/kernel',
    file: 'kernel.js',
    module: kernel,
  },
  {
    specifier: '@typetree/core',
    file: 'core.js',
    module: core,
  },
  {
    specifier: '@typetree/plugin-sdk',
    file: 'plugin-sdk.js',
    module: pluginSdk,
  },
  {
    specifier: '@typetree/ui-shell/controls',
    file: 'ui-shell-controls.js',
    module: uiShellControls,
  },
  {
    specifier: '@typetree/layout-renderer',
    file: 'layout-renderer.js',
    module: layoutRenderer,
  },
] as const;

const ALL_BRIDGE_FILES = [
  { specifier: '@typetree/kernel', file: 'kernel.js' },
  { specifier: '@typetree/core', file: 'core.js' },
  { specifier: '@typetree/plugin-sdk', file: 'plugin-sdk.js' },
  { specifier: '@typetree/ui-shell', file: 'ui-shell.js' },
  { specifier: '@typetree/ui-shell/controls', file: 'ui-shell-controls.js' },
  { specifier: '@typetree/layout-renderer', file: 'layout-renderer.js' },
] as const;

function readBridge(fileName: string): string {
  return readFileSync(join(BRIDGE_DIR, fileName), 'utf8');
}

function parseBridgeExports(source: string): string[] {
  const match = /export\s+const\s*\{([\s\S]*?)\}\s*=\s*rt\s*;/.exec(source);
  expect(match, 'bridge file must contain an `export const { ... } = rt;` block').not.toBeNull();
  return (match?.[1] ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function runtimeExportNames(module: object): string[] {
  return Object.keys(module)
    .filter((name) => name !== 'default')
    .sort();
}

function readImportMap(html: string): Record<string, string> {
  const matches = [
    ...html.matchAll(
      /<script\s+type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/g,
    ),
  ];
  expect(matches.length, 'index.html must contain exactly one importmap').toBe(1);
  const parsed: unknown = JSON.parse(matches[0]?.[1] ?? '{}');
  expect(parsed, 'importmap must be a JSON object').toBeTypeOf('object');
  expect(parsed).not.toBeNull();
  const imports = (parsed as { readonly imports?: unknown }).imports;
  expect(imports, 'importmap must contain an imports map').toBeTypeOf('object');
  expect(imports).not.toBeNull();
  return imports as Record<string, string>;
}

describe('auto-generated SDK bridge parity', () => {
  it('includes 100% of runtime exports from every Node-importable host package', () => {
    for (const bridge of NODE_IMPORTABLE_BRIDGES) {
      const exported = parseBridgeExports(readBridge(bridge.file));
      const exportedSet = new Set(exported);
      expect(exported.length, `${bridge.file} should not contain duplicate exports`).toBe(
        exportedSet.size,
      );
      const expected = runtimeExportNames(bridge.module);
      const missing = expected.filter((name) => !exportedSet.has(name));
      expect(
        missing,
        `${bridge.file} is missing runtime exports from ${bridge.specifier}: ${missing.join(', ')}`,
      ).toEqual([]);
    }
  });

  it('maps all six @typetree/* specifiers in index.html importmap to existing bridge files', () => {
    const html = readFileSync(join(WEB_ROOT, 'index.html'), 'utf8');
    expect(html).toContain('<!-- typetree:importmap:start -->');
    expect(html).toContain('<!-- typetree:importmap:end -->');
    const imports = readImportMap(html);
    for (const bridge of ALL_BRIDGE_FILES) {
      expect(imports[bridge.specifier], `missing importmap entry for ${bridge.specifier}`).toBe(
        `./sdk-bridge/${bridge.file}`,
      );
      expect(
        existsSync(join(WEB_PUBLIC_DIR, 'sdk-bridge', bridge.file)),
        `missing generated bridge file ${bridge.file}`,
      ).toBe(true);
    }
    for (const target of Object.values(imports)) {
      if (typeof target !== 'string' || !target.startsWith('./')) continue;
      expect(
        existsSync(resolve(WEB_PUBLIC_DIR, target.slice(2))),
        `importmap target does not exist: ${target}`,
      ).toBe(true);
    }
  });

  it('exposes ui-shell runtime exports and component aliases in ui-shell.js', () => {
    const exported = new Set(parseBridgeExports(readBridge('ui-shell.js')));
    for (const key of [
      'createUiShellService',
      'createThemeService',
      'fromSignal',
      'renderIconSvg',
      'Workbench',
      'MenuSurface',
    ]) {
      expect(exported.has(key), `ui-shell.js is missing ${key}`).toBe(true);
    }
  });
});
