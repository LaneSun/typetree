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
      ext: 'geojson',
      name: 'GeoJSON Document',
      role: 'Editor',
      mimeType: 'application/geo+json',
    },
    {
      ext: 'webmanifest',
      name: 'Web App Manifest',
      role: 'Editor',
      mimeType: 'application/manifest+json',
    },
  ],
  linux: {
    executableName: 'typetree',
    syncDesktopName: true,
    icon: 'res/icons',
    category: 'Development;Utility;',
    synopsis:
      'High-density structural data workbench (JSON/JSONC built-in, extensible via codec plugins)',
    description:
      'High-density structural data workbench with built-in JSON and JSONC support, virtualized Tree & DataTable lenses, JSON Schema validation, Monaco source editing, and extensible codec plugins.',
    mimeTypes: [
      'application/json',
      'application/jsonc',
      'text/json',
      'application/schema+json',
      'application/geo+json',
      'application/manifest+json',
    ],
    desktop: {
      entry: {
        Name: 'TypeTree',
        GenericName: 'Structured Data Workbench',
        Comment:
          'High-density structural data workbench (JSON/JSONC built-in, extensible via codec plugins)',
        Keywords: 'json;jsonc;table;schema;editor;workbench;',
        StartupNotify: 'true',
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
