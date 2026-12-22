#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const desktopPkg = JSON.parse(
  readFileSync(join(repoRoot, 'apps/desktop-electron/package.json'), 'utf8'),
);

const APP_NAME = 'TypeTree';
const EXEC_NAME = 'typetree';
const VERSION = String(desktopPkg.version || '2.0.0-alpha.1');
const ARCH = 'x86_64';

const releaseDir = join(repoRoot, 'release');
const stagingDir = join(releaseDir, '.appimage-staging');
const appDir = join(stagingDir, `${APP_NAME}.AppDir`);
const squashfsPath = join(stagingDir, `${APP_NAME}.squashfs`);
const outputAppImage = join(releaseDir, `${APP_NAME}-${VERSION}-${ARCH}.AppImage`);

function run(cmd, args, opts = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit', cwd: repoRoot, ...opts });
}

function compareSemverDesc(a, b) {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function findCachedElectronZip() {
  if (process.env.ELECTRON_ZIP && existsSync(process.env.ELECTRON_ZIP)) {
    return process.env.ELECTRON_ZIP;
  }
  const cacheDir = join(homedir(), '.cache', 'electron');
  if (!existsSync(cacheDir)) {
    throw new Error(
      `Electron cache directory not found at ${cacheDir}. Set ELECTRON_ZIP=/path/to/electron-v*-linux-x64.zip`,
    );
  }
  const zips = readdirSync(cacheDir)
    .filter((f) => /^electron-v\d+\.\d+\.\d+-linux-x64\.zip$/.test(f))
    .sort((a, b) => {
      const va = a.match(/v(\d+\.\d+\.\d+)/)?.[1] ?? '0.0.0';
      const vb = b.match(/v(\d+\.\d+\.\d+)/)?.[1] ?? '0.0.0';
      return compareSemverDesc(va, vb);
    });
  if (zips.length === 0) {
    throw new Error(
      `No cached linux-x64 Electron zip found in ${cacheDir}. Set ELECTRON_ZIP=/path/to/electron.zip`,
    );
  }
  return join(cacheDir, zips[0]);
}

function findCachedAppImageRuntime() {
  if (process.env.APPIMAGE_RUNTIME && existsSync(process.env.APPIMAGE_RUNTIME)) {
    return process.env.APPIMAGE_RUNTIME;
  }
  const ebCache = join(homedir(), '.cache', 'electron-builder');
  if (!existsSync(ebCache)) {
    throw new Error(
      `electron-builder cache not found at ${ebCache}. Set APPIMAGE_RUNTIME=/path/to/runtime-x64`,
    );
  }
  const candidates = [];
  for (const dir of readdirSync(ebCache)) {
    if (!dir.startsWith('appimage')) continue;
    const base = join(ebCache, dir);
    if (existsSync(join(base, 'runtime-x64'))) {
      candidates.push(join(base, 'runtime-x64'));
    }
    try {
      for (const sub of readdirSync(base)) {
        const runtime = join(base, sub, 'runtime-x64');
        if (existsSync(runtime)) candidates.push(runtime);
      }
    } catch {
      // Ignore non-directory entries.
    }
  }
  if (candidates.length === 0) {
    throw new Error(
      `No cached AppImage runtime-x64 found in ${ebCache}. Set APPIMAGE_RUNTIME=/path/to/runtime-x64`,
    );
  }
  return candidates[0];
}

function findEsbuildModulePath() {
  const pnpmDir = join(repoRoot, 'node_modules', '.pnpm');
  if (existsSync(pnpmDir)) {
    const dirs = readdirSync(pnpmDir)
      .filter((d) => d.startsWith('esbuild@'))
      .sort()
      .reverse();
    for (const d of dirs) {
      const entry = join(pnpmDir, d, 'node_modules', 'esbuild', 'lib', 'main.js');
      if (existsSync(entry)) return entry;
    }
  }
  throw new Error('Could not locate esbuild inside node_modules/.pnpm');
}

function findExecutable(name, fallbacks = []) {
  for (const candidate of fallbacks) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  try {
    const out = execFileSync('which', [name], { encoding: 'utf8' }).trim();
    if (out) return out;
  } catch {
    // Ignore missing executable.
  }
  return null;
}

async function concatBinaryFiles(parts, outputPath) {
  await new Promise((resolvePromise, reject) => {
    const ws = createWriteStream(outputPath);
    ws.on('error', reject);
    ws.on('finish', resolvePromise);
    try {
      for (const part of parts) {
        ws.write(readFileSync(part));
      }
      ws.end();
    } catch (err) {
      ws.destroy();
      reject(err);
    }
  });
}

async function main() {
  const electronZip = findCachedElectronZip();
  const runtimeX64 = findCachedAppImageRuntime();
  const esbuildPath = findEsbuildModulePath();
  const mksquashfsBin = findExecutable('mksquashfs', [
    '/usr/bin/mksquashfs',
    join(dirname(runtimeX64), 'linux-x64', 'mksquashfs'),
  ]);
  const desktopFileValidateBin = findExecutable('desktop-file-validate', [
    join(dirname(runtimeX64), 'linux-x64', 'desktop-file-validate'),
    '/usr/bin/desktop-file-validate',
  ]);

  if (!mksquashfsBin) {
    throw new Error('mksquashfs not found; install squashfs-tools.');
  }

  console.log(`Packaging ${APP_NAME} ${VERSION} (${ARCH} AppImage)`);
  console.log(`  Electron runtime: ${electronZip}`);
  console.log(`  AppImage runtime: ${runtimeX64}`);
  console.log(`  mksquashfs:       ${mksquashfsBin}`);

  // 1. Ensure all workspace packages and web bundle are freshly built.
  if (process.env.SKIP_BUILD !== '1') {
    run('pnpm', ['build']);
    run('pnpm', ['--filter', '@typetree/web', 'build']);
  }

  // 2. Clean staging and prepare AppDir.
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });
  mkdirSync(releaseDir, { recursive: true });

  // 3. Extract Electron runtime into AppDir.
  run('unzip', ['-q', electronZip, '-d', appDir]);

  // Rename electron binary to typetree and remove default_app.asar.
  renameSync(join(appDir, 'electron'), join(appDir, EXEC_NAME));
  chmodSync(join(appDir, EXEC_NAME), 0o755);
  rmSync(join(appDir, 'resources', 'default_app.asar'), { force: true });

  // 4. Bundle desktop-electron main (ESM) and preload (CJS) with esbuild.
  const resourcesAppDir = join(appDir, 'resources', 'app');
  mkdirSync(resourcesAppDir, { recursive: true });

  const esbuild = await import(pathToFileURL(esbuildPath).href);
  const workspaceAliases = {
    '@typetree/kernel': join(repoRoot, 'packages/kernel/src/index.ts'),
    '@typetree/core': join(repoRoot, 'packages/core/src/index.ts'),
    '@typetree/node-host': join(repoRoot, 'packages/node-host/src/index.ts'),
  };

  console.log('> esbuild bundle apps/desktop-electron main.mjs & preload.cjs');
  await esbuild.build({
    entryPoints: [join(repoRoot, 'apps/desktop-electron/src/main.ts')],
    outfile: join(resourcesAppDir, 'main.mjs'),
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
    outfile: join(resourcesAppDir, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    alias: workspaceAliases,
    sourcemap: false,
    minify: false,
  });

  // 5. Write standalone packaged app manifest & copy web dist + icon.
  writeFileSync(
    join(resourcesAppDir, 'package.json'),
    JSON.stringify(
      {
        name: EXEC_NAME,
        productName: APP_NAME,
        version: VERSION,
        description: 'High-density structural JSON/JSONC/CSV data workbench',
        type: 'module',
        main: 'main.mjs',
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  cpSync(join(repoRoot, 'apps/web/dist'), join(resourcesAppDir, 'web'), {
    recursive: true,
  });
  const iconPngSource = join(repoRoot, 'res/icons/512x512.png');
  const iconSvgSource = join(repoRoot, 'icon.svg');
  copyFileSync(iconPngSource, join(resourcesAppDir, 'icon.png'));

  const offlinePluginsDir = join(resourcesAppDir, 'offline-plugins');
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

  // 6. Populate AppDir icons, desktop entry, and AppRun launcher.
  copyFileSync(iconPngSource, join(appDir, `${EXEC_NAME}.png`));
  symlinkSync(`${EXEC_NAME}.png`, join(appDir, '.DirIcon'));

  const hicolorPngDir = join(appDir, 'usr/share/icons/hicolor/512x512/apps');
  const hicolorSvgDir = join(appDir, 'usr/share/icons/hicolor/scalable/apps');
  mkdirSync(hicolorPngDir, { recursive: true });
  mkdirSync(hicolorSvgDir, { recursive: true });
  copyFileSync(iconPngSource, join(hicolorPngDir, `${EXEC_NAME}.png`));
  if (existsSync(iconSvgSource)) {
    copyFileSync(iconSvgSource, join(hicolorSvgDir, `${EXEC_NAME}.svg`));
  }

  const desktopEntryPath = join(appDir, `${EXEC_NAME}.desktop`);
  const desktopEntry = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${APP_NAME}`,
    'GenericName=Structured Data Workbench',
    'Comment=High-density structural data workbench (JSON/JSONC built-in, extensible via codec plugins)',
    `Exec=${EXEC_NAME} %U`,
    `Icon=${EXEC_NAME}`,
    'Terminal=false',
    'Categories=Development;Utility;',
    'MimeType=application/json;application/jsonc;text/json;application/schema+json;application/geo+json;application/manifest+json;',
    'Keywords=json;jsonc;table;schema;editor;workbench;',
    'StartupNotify=true',
    'StartupWMClass=TypeTree',
    'X-AppImage-Name=TypeTree',
    `X-AppImage-Version=${VERSION}`,
    '',
  ].join('\n');
  writeFileSync(desktopEntryPath, desktopEntry, 'utf8');

  if (desktopFileValidateBin) {
    run(desktopFileValidateBin, [desktopEntryPath]);
  }

  const appRunPath = join(appDir, 'AppRun');
  const appRunScript = `#!/usr/bin/env bash
set -euo pipefail

HERE="$(dirname "$(readlink -f "\${0}")")"
export LD_LIBRARY_PATH="\${HERE}:\${HERE}/usr/lib\${LD_LIBRARY_PATH:+:\${LD_LIBRARY_PATH}}"
export APPDIR="\${HERE}"
export OWD="\${OWD:-\${PWD}}"

EXTRA_ARGS=()
if [[ -z "\${ELECTRON_OZONE_PLATFORM_HINT:-}" ]]; then
  EXTRA_ARGS+=("--ozone-platform-hint=auto")
fi

# AppImage squashfs mounts cannot carry root:4755 SUID chrome-sandbox permissions.
if [[ ! -u "\${HERE}/chrome-sandbox" ]] || [[ "\$(stat -c '%u' "\${HERE}/chrome-sandbox" 2>/dev/null || echo 1)" != "0" ]]; then
  EXTRA_ARGS+=("--no-sandbox")
fi

exec "\${HERE}/${EXEC_NAME}" "\${EXTRA_ARGS[@]}" "\$@"
`;
  writeFileSync(appRunPath, appRunScript, 'utf8');
  chmodSync(appRunPath, 0o755);

  // 7. Pack AppDir into SquashFS and prepend AppImage Type 2 ELF runtime.
  const compression = process.env.APPIMAGE_COMP || 'xz';
  const squashArgs = [
    appDir,
    squashfsPath,
    '-root-owned',
    '-noappend',
    '-comp',
    compression,
  ];
  if (compression === 'xz') {
    squashArgs.push('-Xdict-size', '100%');
  }
  run(mksquashfsBin, squashArgs);

  rmSync(outputAppImage, { force: true });
  await concatBinaryFiles([runtimeX64, squashfsPath], outputAppImage);
  chmodSync(outputAppImage, 0o755);

  // Clean up temporary staging dir (leave only the final AppImage).
  rmSync(stagingDir, { recursive: true, force: true });

  const sizeBytes = statSync(outputAppImage).size;
  const sizeMiB = (sizeBytes / (1024 * 1024)).toFixed(1);
  console.log(`\n✓ Built AppImage: ${outputAppImage} (${sizeMiB} MiB)`);
}

main().catch((err) => {
  console.error('\nFailed to build AppImage:', err);
  process.exit(1);
});
