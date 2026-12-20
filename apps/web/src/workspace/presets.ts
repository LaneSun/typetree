import {
  PACKAGE_JSON_SCHEMA_URI,
  SERVICES_WORKBENCH_SCHEMA_URI,
  TSCONFIG_JSON_SCHEMA_URI,
} from '@typetree/plugin-json';
import { DEMO_JSONC_SOURCE } from '../demo-jsonc.js';

export interface WorkbenchPreset {
  readonly id: string;
  readonly label: string;
  readonly labelZh: string;
  readonly fileName: string;
  readonly formatLabel: string;
  readonly schemaUri: string | null;
  readonly getSource: () => string;
  readonly isStressTest?: boolean;
}

const PACKAGE_JSON_SOURCE = `{
  "name": "@acme/design-system",
  "version": "3.4.0",
  "description": "Commercial monorepo design system with shared UI controls and design tokens.",
  "private": true,
  "type": "module",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "default": "./dist/index.js"
    },
    "./controls": {
      "types": "./dist/controls.d.ts",
      "import": "./dist/controls.js",
      "default": "./dist/controls.js"
    },
    "./tokens.css": "./dist/tokens.css"
  },
  "repository": {
    "type": "git",
    "url": "https://github.com/acme/design-system.git",
    "directory": "packages/design-system"
  },
  "homepage": "https://design.acme.example/design-system",
  "bugs": {
    "url": "https://github.com/acme/design-system/issues",
    "email": "design-system@acme.example"
  },
  "author": {
    "name": "Acme Design Platform Team",
    "email": "design-platform@acme.example",
    "url": "https://acme.example/design"
  },
  "license": "MIT",
  "packageManager": "pnpm@9.12.0",
  "engines": {
    "node": ">=20.10.0",
    "pnpm": ">=9.0.0"
  },
  "workspaces": {
    "packages": [
      "packages/*",
      "apps/*"
    ]
  },
  "scripts": {
    "build": "tsc -b && vite build",
    "typecheck": "tsc -b --pretty false",
    "test": "vitest run",
    "lint": "eslint .",
    "format": "prettier --write ."
  },
  "dependencies": {
    "clsx": "^2.1.1",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "typescript": "^5.6.3",
    "vite": "^6.0.0",
    "vitest": "^2.1.4"
  },
  "keywords": [
    "design-system",
    "monorepo",
    "react",
    "typescript",
    "ui"
  ]
}
`;

const TSCONFIG_JSON_SOURCE = `{
  // Shared TypeScript project configuration for monorepo packages.
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    /* Emit modern ESM using NodeNext module resolution */
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "composite": true,
    "skipLibCheck": true,
    "rootDir": "src",
    "outDir": "dist",
    "baseUrl": ".",
    "paths": {
      "@workspace/core": ["../core/src/index.ts"],
      "@workspace/ui": ["../ui/src/index.ts"]
    }
  },
  "include": ["src/**/*.ts", "src/**/*.tsx"],
  "exclude": ["node_modules", "dist"],
  "references": [
    { "path": "../core" },
    { "path": "../ui" }
  ]
}
`;

const STRESS_SERVICE_NAMES = [
  'gateway',
  'auth',
  'search',
  'billing',
  'telemetry',
  'ledger',
  'notify',
  'analytics',
  'ml-ranking',
  'audit',
] as const;

const STRESS_REGION_NAMES = [
  'us-east-1',
  'us-west-2',
  'eu-west-1',
  'eu-central-1',
  'ap-southeast-1',
  'ap-northeast-1',
] as const;

const STRESS_STATUSES = ['healthy', 'degraded', 'down', 'maintenance'] as const;

interface StressRow {
  readonly id: string;
  readonly service: string;
  readonly region: string;
  readonly status: string;
  readonly latencyMs: number;
  readonly requests: number;
  readonly healthy: boolean;
  readonly costUsd: number;
  readonly canary?: boolean;
}

let cachedStress5kSource: string | null = null;

function buildStress5kSource(): string {
  if (cachedStress5kSource !== null) return cachedStress5kSource;

  const rows: StressRow[] = [];
  for (let i = 1; i <= 5000; i++) {
    const service =
      STRESS_SERVICE_NAMES[(i - 1) % STRESS_SERVICE_NAMES.length] ?? 'gateway';
    const region =
      STRESS_REGION_NAMES[(i * 5 + 1) % STRESS_REGION_NAMES.length] ??
      'us-east-1';
    const status =
      STRESS_STATUSES[(i * 7 + Math.floor(i / 5)) % STRESS_STATUSES.length] ??
      'healthy';
    const latencyMs = Math.round((((i * 7919) % 25000) + 50)) / 10;
    const requests = ((i * 104729) % 900000) + 1000;
    const costUsd = Math.round((((i * 3571) % 50000) + 500)) / 100;

    const row: StressRow = {
      id: `row-${String(i).padStart(4, '0')}`,
      service,
      region,
      status,
      latencyMs,
      requests,
      healthy: status === 'healthy',
      costUsd,
      ...(i % 500 === 0 ? { canary: true } : {}),
    };
    rows.push(row);
  }

  cachedStress5kSource = JSON.stringify(rows, null, 2);
  return cachedStress5kSource;
}

export const WORKBENCH_PRESETS: readonly WorkbenchPreset[] = [
  {
    id: 'services-workbench',
    label: 'Services Workbench (JSONC)',
    labelZh: '微服务工作台 (JSONC)',
    fileName: 'services-workbench.jsonc',
    formatLabel: 'JSONC',
    schemaUri: SERVICES_WORKBENCH_SCHEMA_URI,
    getSource: () => DEMO_JSONC_SOURCE,
  },
  {
    id: 'package-json',
    label: 'Monorepo package.json',
    labelZh: 'Monorepo package.json',
    fileName: 'package.json',
    formatLabel: 'JSON',
    schemaUri: PACKAGE_JSON_SCHEMA_URI,
    getSource: () => PACKAGE_JSON_SOURCE,
  },
  {
    id: 'tsconfig-json',
    label: 'TypeScript tsconfig.json',
    labelZh: 'TypeScript tsconfig.json',
    fileName: 'tsconfig.json',
    formatLabel: 'JSONC',
    schemaUri: TSCONFIG_JSON_SCHEMA_URI,
    getSource: () => TSCONFIG_JSON_SOURCE,
  },
  {
    id: 'stress-5k',
    label: '5,000-Row Stress Test',
    labelZh: '5,000 行压力测试',
    fileName: 'stress-5000-rows.json',
    formatLabel: 'JSON',
    schemaUri: null,
    getSource: buildStress5kSource,
    isStressTest: true,
  },
];

export function getWorkbenchPresetById(
  id: string,
): WorkbenchPreset | undefined {
  return WORKBENCH_PRESETS.find((preset) => preset.id === id);
}
