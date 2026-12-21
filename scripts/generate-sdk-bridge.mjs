#!/usr/bin/env node
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

const ENTRIES = [
  {
    specifier: '@typetree/kernel',
    bridgeProp: 'kernel',
    distEntry: 'packages/kernel/dist/index.js',
    outFile: 'apps/web/public/sdk-bridge/kernel.js',
    importPath: './sdk-bridge/kernel.js',
    pkgDir: 'packages/kernel',
    packageSubpath: '.',
    sourceEntry: 'packages/kernel/src/index.ts',
  },
  {
    specifier: '@typetree/core',
    bridgeProp: 'core',
    distEntry: 'packages/core/dist/index.js',
    outFile: 'apps/web/public/sdk-bridge/core.js',
    importPath: './sdk-bridge/core.js',
    pkgDir: 'packages/core',
    packageSubpath: '.',
    sourceEntry: 'packages/core/src/index.ts',
  },
  {
    specifier: '@typetree/plugin-sdk',
    bridgeProp: 'pluginSdk',
    distEntry: 'packages/plugin-sdk/dist/index.js',
    outFile: 'apps/web/public/sdk-bridge/plugin-sdk.js',
    importPath: './sdk-bridge/plugin-sdk.js',
    pkgDir: 'packages/plugin-sdk',
    packageSubpath: '.',
    sourceEntry: 'packages/plugin-sdk/src/index.ts',
  },
  {
    specifier: '@typetree/ui-shell',
    bridgeProp: 'uiShell',
    distEntry: 'packages/ui-shell/dist/index.js',
    outFile: 'apps/web/public/sdk-bridge/ui-shell.js',
    importPath: './sdk-bridge/ui-shell.js',
    pkgDir: 'packages/ui-shell',
    packageSubpath: '.',
    sourceEntry: 'packages/ui-shell/src/index.ts',
  },
  {
    specifier: '@typetree/ui-shell/controls',
    bridgeProp: 'uiShellControls',
    distEntry: 'packages/ui-shell/dist/controls.js',
    outFile: 'apps/web/public/sdk-bridge/ui-shell-controls.js',
    importPath: './sdk-bridge/ui-shell-controls.js',
    pkgDir: 'packages/ui-shell',
    packageSubpath: './controls',
    sourceEntry: 'packages/ui-shell/src/controls.ts',
  },
  {
    specifier: '@typetree/layout-renderer',
    bridgeProp: 'layoutRenderer',
    distEntry: 'packages/layout-renderer/dist/index.js',
    outFile: 'apps/web/public/sdk-bridge/layout-renderer.js',
    importPath: './sdk-bridge/layout-renderer.js',
    pkgDir: 'packages/layout-renderer',
    packageSubpath: '.',
    sourceEntry: 'packages/layout-renderer/src/index.ts',
  },
];

const IMPORTMAP_START = '<!-- typetree:importmap:start -->';
const IMPORTMAP_END = '<!-- typetree:importmap:end -->';
const VALID_EXPORT_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function isRuntimeExportName(name) {
  return name !== 'default' && VALID_EXPORT_NAME.test(name);
}

function readPackageExportImportTarget(pkgDir, exportKey) {
  const packageJsonPath = join(repoRoot, pkgDir, 'package.json');
  if (!existsSync(packageJsonPath)) return undefined;
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  } catch {
    return undefined;
  }
  const exportsField = pkg.exports;
  let target;
  if (typeof exportsField === 'string') {
    if (exportKey === '.') target = exportsField;
  } else if (exportsField && typeof exportsField === 'object') {
    const direct = exportsField[exportKey];
    if (typeof direct === 'string') {
      target = direct;
    } else if (direct && typeof direct === 'object') {
      target = direct.import ?? direct.default ?? direct.types;
    }
  }
  if (typeof target !== 'string' || target.length === 0) return undefined;
  return resolve(repoRoot, pkgDir, target);
}

function stripComments(source) {
  let output = '';
  let index = 0;
  let quote = null;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (quote !== null) {
      output += char;
      if (char === '\\') {
        output += next ?? '';
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index++;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      output += char;
      index++;
      continue;
    }
    if (char === '/' && next === '/') {
      index += 2;
      while (index < source.length && source[index] !== '\n') index++;
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (
        index < source.length &&
        !(source[index] === '*' && source[index + 1] === '/')
      ) {
        index++;
      }
      index += 2;
      continue;
    }
    output += char;
    index++;
  }
  return output;
}

function resolveModulePath(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base];
  if (base.endsWith('.js')) {
    const stem = base.slice(0, -3);
    candidates.push(
      `${stem}.ts`,
      `${stem}.tsx`,
      `${stem}.mts`,
      `${stem}.d.ts`,
      `${stem}.js`,
    );
  } else if (base.endsWith('.mjs')) {
    const stem = base.slice(0, -4);
    candidates.push(`${stem}.mts`, `${stem}.ts`, `${stem}.d.ts`);
  }
  candidates.push(
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.svelte`,
    `${base}.d.ts`,
    join(base, 'index.ts'),
    join(base, 'index.js'),
    join(base, 'index.d.ts'),
  );
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore unreadable candidates and keep probing.
    }
  }
  return null;
}

function parseNamedExportList(body, exportedNames) {
  for (const rawSpecifier of body.split(',')) {
    const specifier = rawSpecifier.trim();
    if (specifier.length === 0) continue;
    if (/^type\s+/.test(specifier)) continue;
    const parts = specifier.split(/\s+as\s+/);
    const exportedName =
      parts.length >= 2 ? parts[parts.length - 1].trim() : parts[0].trim();
    if (
      exportedName === 'default' ||
      !VALID_EXPORT_NAME.test(exportedName)
    ) {
      continue;
    }
    exportedNames.add(exportedName);
  }
}

function collectStaticExports(entryFile, seen = new Set()) {
  const exported = new Set();
  const absoluteEntry = resolve(entryFile);
  if (!existsSync(absoluteEntry)) return exported;
  if (seen.has(absoluteEntry)) return exported;
  seen.add(absoluteEntry);
  const source = stripComments(readFileSync(absoluteEntry, 'utf8'));

  for (const match of source.matchAll(
    /\bexport\s+\*\s+from\s+['"]([^'"]+)['"]/g,
  )) {
    const target = resolveModulePath(absoluteEntry, match[1] ?? '');
    if (target === null) continue;
    for (const name of collectStaticExports(target, seen)) {
      exported.add(name);
    }
  }

  for (const match of source.matchAll(
    /\bexport\s+\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]([^'"]+)['"]/g,
  )) {
    const name = match[1];
    if (name !== undefined && name !== 'default') exported.add(name);
  }

  for (const match of source.matchAll(
    /\bexport\s+(type\s+)?\{([\s\S]*?)\}\s*(?:from\s+['"]([^'"]+)['"])?/g,
  )) {
    if (match[1] !== undefined) continue;
    parseNamedExportList(match[2] ?? '', exported);
  }

  for (const match of source.matchAll(
    /(?:^|\n)[ \t]*export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(const\s+enum|const|let|var|function|class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
  )) {
    const name = match[2];
    if (name !== undefined) exported.add(name);
  }

  for (const match of source.matchAll(
    /(?:^|\n)[ \t]*export\s+(?:declare\s+)?(?:const|let|var)\s*\{([\s\S]*?)\}\s*=/g,
  )) {
    for (const rawEntry of (match[1] ?? '').split(',')) {
      const entry = rawEntry.trim();
      if (entry.length === 0 || entry.startsWith('...')) continue;
      const binding = entry.split(':')[0]?.trim() ?? '';
      if (VALID_EXPORT_NAME.test(binding) && binding !== 'default') {
        exported.add(binding);
      }
    }
  }

  return exported;
}

async function collectRuntimeExports(entry) {
  const importCandidates = [join(repoRoot, entry.distEntry)];
  const packageTarget = readPackageExportImportTarget(
    entry.pkgDir,
    entry.packageSubpath,
  );
  if (packageTarget !== undefined) importCandidates.push(packageTarget);

  const tried = new Set();
  for (const candidate of importCandidates) {
    if (tried.has(candidate)) continue;
    tried.add(candidate);
    if (
      !existsSync(candidate) ||
      !candidate.endsWith('.js') ||
      candidate.includes('node_modules')
    ) {
      continue;
    }
    try {
      const moduleUrl = `${pathToFileURL(candidate).href}?sdkBridge=${Date.now()}`;
      const imported = await import(moduleUrl);
      return Object.keys(imported)
        .filter(isRuntimeExportName)
        .sort();
    } catch {
      // Svelte/component entries cannot be imported directly in plain Node;
      // fall back to deterministic static export-graph introspection below.
    }
  }

  const staticCandidates = [];
  if (packageTarget !== undefined) staticCandidates.push(packageTarget);
  if (entry.distEntry.endsWith('.js')) {
    staticCandidates.push(
      join(repoRoot, entry.distEntry.replace(/\.js$/, '.d.ts')),
    );
  }
  staticCandidates.push(join(repoRoot, entry.pkgDir, 'src', 'index.ts'));
  if (typeof entry.sourceEntry === 'string') {
    staticCandidates.push(join(repoRoot, entry.sourceEntry));
  }

  const checked = new Set();
  for (const sourcePath of staticCandidates) {
    if (checked.has(sourcePath)) continue;
    checked.add(sourcePath);
    if (!existsSync(sourcePath)) continue;
    const names = collectStaticExports(sourcePath);
    if (names.size > 0) {
      return [...names].filter(isRuntimeExportName).sort();
    }
  }
  throw new Error(
    `Unable to introspect runtime exports for ${entry.specifier}: no built module or source entry found.`,
  );
}

function renderBridgeFile(entry, exportNames) {
  const lines = [
    '// AUTO-GENERATED by scripts/generate-sdk-bridge.mjs — DO NOT EDIT MANUALLY.',
    `const rt = globalThis.__TYPETREE_RUNTIME__?.${entry.bridgeProp} ?? {};`,
    'export default rt;',
  ];
  if (exportNames.length === 0) {
    lines.push('export const {} = rt;');
  } else {
    lines.push('export const {');
    for (const name of exportNames) {
      lines.push(`  ${name},`);
    }
    lines.push('} = rt;');
  }
  return `${lines.join('\n')}\n`;
}

function renderImportMapBlock(indent) {
  const imports = {};
  for (const entry of ENTRIES) {
    imports[entry.specifier] = entry.importPath;
  }
  const jsonLines = JSON.stringify({ imports }, null, 2).split('\n');
  return [
    `${indent}${IMPORTMAP_START}`,
    `${indent}<script type="importmap">`,
    ...jsonLines.map((line) => `${indent}  ${line}`),
    `${indent}</script>`,
    `${indent}${IMPORTMAP_END}`,
  ].join('\n');
}

function buildUpdatedHtml(html) {
  const startIndex = html.indexOf(IMPORTMAP_START);
  const endIndex = html.indexOf(IMPORTMAP_END);
  if (startIndex < 0 || endIndex < 0 || endIndex < startIndex) {
    throw new Error(
      `apps/web/index.html must contain ${IMPORTMAP_START} and ${IMPORTMAP_END} markers.`,
    );
  }
  const lineStart = html.lastIndexOf('\n', startIndex) + 1;
  const indent = /^[ \t]*/.exec(html.slice(lineStart, startIndex))?.[0] ?? '    ';
  let endLineEnd = html.indexOf('\n', endIndex);
  if (endLineEnd < 0) endLineEnd = html.length;
  return (
    html.slice(0, lineStart) +
    renderImportMapBlock(indent) +
    html.slice(endLineEnd)
  );
}

async function main() {
  const check = process.argv.includes('--check');
  const results = [];
  for (const entry of ENTRIES) {
    const exportNames = await collectRuntimeExports(entry);
    results.push({
      entry,
      exportNames,
      content: renderBridgeFile(entry, exportNames),
      outPath: join(repoRoot, entry.outFile),
    });
  }

  const htmlPath = join(repoRoot, 'apps/web/index.html');
  const currentHtml = existsSync(htmlPath)
    ? readFileSync(htmlPath, 'utf8')
    : '';
  const expectedHtml = buildUpdatedHtml(currentHtml);

  if (check) {
    const drift = [];
    for (const result of results) {
      if (!existsSync(result.outPath)) {
        drift.push(`${result.entry.outFile}: missing`);
      } else if (readFileSync(result.outPath, 'utf8') !== result.content) {
        drift.push(`${result.entry.outFile}: out of date`);
      }
    }
    if (currentHtml !== expectedHtml) {
      drift.push('apps/web/index.html: importmap out of date');
    }
    if (drift.length > 0) {
      console.error('SDK bridge drift detected:');
      for (const line of drift) console.error(`  - ${line}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      `SDK bridge is up to date (${ENTRIES.length} modules, importmap synced).`,
    );
    return;
  }

  for (const result of results) {
    const existing = existsSync(result.outPath)
      ? readFileSync(result.outPath, 'utf8')
      : null;
    if (existing !== result.content) {
      mkdirSync(dirname(result.outPath), { recursive: true });
      writeFileSync(result.outPath, result.content, 'utf8');
    }
  }
  if (currentHtml !== expectedHtml) {
    writeFileSync(htmlPath, expectedHtml, 'utf8');
  }

  console.log(`Generated ${ENTRIES.length} SDK bridge modules:`);
  for (const result of results) {
    console.log(
      `  ${result.entry.outFile}: ${result.exportNames.length} exports`,
    );
  }
  console.log(
    `Synced apps/web/index.html importmap (${ENTRIES.length} specifiers).`,
  );
}

main().catch((error) => {
  console.error('Failed to generate SDK bridge:', error);
  process.exitCode = 1;
});
