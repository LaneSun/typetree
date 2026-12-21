import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootPkg = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'));

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'com.anlbrain.typetree',
  productName: 'TypeTree',
  copyright: 'Copyright © 2024-2026 Lane Sun',
  electronVersion: '40.9.3',
  asar: false,
  npmRebuild: false,
  buildDependenciesFromSource: false,
  directories: {
    app: 'release/.desktop-app',
    output: 'release',
    buildResources: 'res',
  },
  files: ['**/*'],
  extraMetadata: {
    version: process.env.TYPETREE_RELEASE_VERSION || rootPkg.version,
  },
  fileAssociations: [
    {
      ext: 'json',
      name: 'JSON Document',
      role: 'Editor',
      mimeType: 'application/json',
    },
    {
      ext: 'jsonc',
      name: 'JSON with Comments',
      role: 'Editor',
      mimeType: 'application/json',
    },
    {
      ext: 'csv',
      name: 'CSV Table',
      role: 'Editor',
      mimeType: 'text/csv',
    },
    {
      ext: 'tsv',
      name: 'TSV Table',
      role: 'Editor',
      mimeType: 'text/tab-separated-values',
    },
  ],
  linux: {
    executableName: 'typetree',
    syncDesktopName: true,
    icon: 'res/icons',
    category: 'Development;Utility;',
    synopsis: 'High-density structural JSON, JSONC, and CSV data workbench',
    description:
      'High-density structural data workbench for JSON, JSONC, and CSV with virtualized Tree & DataTable lenses, JSON Schema validation, Monaco source editing, and extensible plugins.',
    mimeTypes: [
      'application/json',
      'text/csv',
      'text/tab-separated-values',
    ],
    desktop: {
      entry: {
        Name: 'TypeTree',
        Comment: 'High-density structural data workbench for JSON, JSONC, and CSV',
        StartupWMClass: 'TypeTree',
      },
    },
    target: [
      { target: 'AppImage', arch: ['x64'] },
      { target: 'deb', arch: ['x64'] },
      { target: 'rpm', arch: ['x64'] },
    ],
  },
  appImage: {
    artifactName: 'TypeTree-${version}-${arch}.AppImage',
  },
  deb: {
    artifactName: 'typetree_${version}_${arch}.deb',
  },
  rpm: {
    artifactName: 'typetree-${version}.${arch}.rpm',
  },
  win: {
    icon: 'res/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }],
    artifactName: 'TypeTree-Setup-${version}-${arch}.exe',
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'TypeTree',
  },
};

export default config;
