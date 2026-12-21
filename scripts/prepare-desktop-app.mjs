#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
const desktopPkg = JSON.parse(
  readFileSync(join(repoRoot, 'apps/desktop-electron/package.json'), 'utf8'),
);

const APP_NAME = 'TypeTree';
const EXEC_NAME = 'typetree';
const VERSION = String(
  process.env.TYPETREE_RELEASE_VERSION ||
    desktopPkg.version ||
    rootPkg.version ||
    '2.0.0-alpha.1',
);

const stageDir = join(repoRoot, 'release', '.desktop-app');

function runPnpm(args) {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'pnpm.cmd' : 'pnpm';
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, {
    stdio: 'inherit',
    cwd: repoRoot,
    shell: isWin,
  });
}

async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    const pnpmDir = join(repoRoot, 'node_modules', '.pnpm');
    if (existsSync(pnpmDir)) {
      const dirs = readdirSync(pnpmDir)
        .filter((d) => d.startsWith('esbuild@'))
        .sort()
        .reverse();
      for (const d of dirs) {
        const entry = join(
          pnpmDir,
          d,
          'node_modules',
          'esbuild',
          'lib',
          'main.js',
        );
        if (existsSync(entry)) {
          return await import(pathToFileURL(entry).href);
        }
      }
    }
    throw new Error('Could not locate esbuild module');
  }
}

async function main() {
  if (process.env.SKIP_BUILD !== '1') {
    runPnpm(['build']);
    runPnpm(['--filter', '@typetree/web', 'build']);
  }

  const webDistDir = join(repoRoot, 'apps/web/dist');
  if (!existsSync(join(webDistDir, 'index.html'))) {
    throw new Error(`Missing built web dist at ${webDistDir}`);
  }

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const esbuild = await loadEsbuild();
  const workspaceAliases = {
    '@typetree/kernel': join(repoRoot, 'packages/kernel/src/index.ts'),
    '@typetree/core': join(repoRoot, 'packages/core/src/index.ts'),
    '@typetree/node-host': join(repoRoot, 'packages/node-host/src/index.ts'),
  };

  console.log(
    `> Staging ${APP_NAME} ${VERSION} Electron bundle into release/.desktop-app`,
  );

  await esbuild.build({
    entryPoints: [join(repoRoot, 'apps/desktop-electron/src/main.ts')],
    outfile: join(stageDir, 'main.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron'],
    alias: workspaceAliases,
    sourcemap: false,
    minify: false,
  });

  await esbuild.build({
    entryPoints: [join(repoRoot, 'apps/desktop-electron/src/preload.ts')],
    outfile: join(stageDir, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    alias: workspaceAliases,
    sourcemap: false,
    minify: false,
  });

  cpSync(webDistDir, join(stageDir, 'web'), { recursive: true });
  copyFileSync(join(repoRoot, 'res/icons/512x512.png'), join(stageDir, 'icon.png'));

  const offlinePluginsDir = join(stageDir, 'offline-plugins');
  mkdirSync(offlinePluginsDir, { recursive: true });
  const offlinePluginPackages = [
    '@typetree/plugin-csv',
    '@typetree/plugin-inspector-extras',
    '@typetree/plugin-json-stats',
  ];
  const offlinePluginIndex = [];
  for (const packageName of offlinePluginPackages) {
    const dirName = packageName.replace(/^@typetree\//, '');
    const packageDir = join(repoRoot, 'packages', dirName);
    const metadata = JSON.parse(
      readFileSync(join(packageDir, 'package.json'), 'utf8'),
    );
    const sourceEntry = join(packageDir, 'src/index.ts');
    const distEntry = join(packageDir, 'dist/index.js');
    const entryPoint = existsSync(sourceEntry) ? sourceEntry : distEntry;
    const outfile = join(offlinePluginsDir, dirName, 'index.js');
    mkdirSync(dirname(outfile), { recursive: true });
    await esbuild.build({
      entryPoints: [entryPoint],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      external: ['@typetree/*'],
      sourcemap: false,
      minify: false,
    });
    offlinePluginIndex.push({
      id: packageName,
      dirName,
      entry: `${dirName}/index.js`,
      package: metadata,
      ...metadata,
    });
  }
  writeFileSync(
    join(offlinePluginsDir, 'index.json'),
    `${JSON.stringify({ schemaVersion: 1, plugins: offlinePluginIndex }, null, 2)}\n`,
    'utf8',
  );

  writeFileSync(
    join(stageDir, 'package.json'),
    `${JSON.stringify(
      {
        name: EXEC_NAME,
        productName: APP_NAME,
        desktopName: `${EXEC_NAME}.desktop`,
        version: VERSION,
        description: 'High-density structural data workbench',
        homepage: rootPkg.homepage ?? 'https://anlbrain.com/',
        author:
          rootPkg.author ??
          'Lane Sun <lanesun@anlbrain.com> (https://lanesun.neocities.org/)',
        type: 'module',
        main: 'main.mjs',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log(`✓ Staged desktop app at ${stageDir}`);
}

main().catch((err) => {
  console.error('\nFailed to stage desktop app:', err);
  process.exit(1);
});
