export const SERVICES_WORKBENCH_SCHEMA_URI =
  'typetree://schemas/services-workbench.schema.json' as const;

export const PACKAGE_JSON_SCHEMA_URI =
  'https://json.schemastore.org/package.json' as const;

export const TSCONFIG_JSON_SCHEMA_URI =
  'https://json.schemastore.org/tsconfig.json' as const;

export const SERVICES_WORKBENCH_SCHEMA: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SERVICES_WORKBENCH_SCHEMA_URI,
  type: 'object',
  required: ['name', 'version', 'services'],
  properties: {
    name: {
      type: 'string',
      minLength: 1,
      description: 'Workspace display name',
    },
    version: {
      type: 'string',
      pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$',
      description: 'Semantic version',
    },
    theme: {
      type: 'string',
      enum: ['dark', 'light', 'system'],
      default: 'dark',
      description: 'Workbench theme mode',
      'x-typetree': { widget: 'enum' },
    },
    accentColor: {
      type: 'string',
      format: 'color',
      default: '#4f9cf9',
      description: 'Primary accent color',
      'x-typetree': { widget: 'color' },
    },
    updatedAt: {
      type: 'string',
      format: 'date-time',
      description: 'Last updated timestamp',
      'x-typetree': { widget: 'date-time' },
    },
    homepage: {
      type: 'string',
      format: 'uri',
      description: 'Project homepage URL',
      'x-typetree': { widget: 'url' },
    },
    notes: {
      type: 'string',
      description: 'Operational notes',
      'x-typetree': { widget: 'multiline' },
    },
    services: {
      type: 'array',
      description: 'Deployed services table',
      'x-typetree': {
        view: 'table',
        columns: ['id', 'service', 'status', 'latencyMs', 'tier'],
      },
      items: { $ref: '#/$defs/ServiceEntry' },
    },
    deployment: {
      description: 'Deployment rollout strategy',
      oneOf: [
        {
          title: 'RollingDeployment',
          description: 'Gradual rolling instance replacement',
          type: 'object',
          required: ['strategy', 'maxSurge'],
          additionalProperties: false,
          properties: {
            strategy: {
              type: 'string',
              const: 'rolling',
            },
            maxSurge: {
              type: 'integer',
              minimum: 0,
              maximum: 100,
              default: 25,
              description: 'Maximum surge percentage during rollout',
            },
          },
        },
        {
          title: 'CanaryDeployment',
          description: 'Progressive traffic-splitting canary rollout',
          type: 'object',
          required: ['strategy', 'trafficPercent'],
          additionalProperties: false,
          properties: {
            strategy: {
              type: 'string',
              const: 'canary',
            },
            trafficPercent: {
              type: 'integer',
              minimum: 0,
              maximum: 100,
              default: 10,
              description: 'Percentage of traffic routed to canary',
              'x-typetree': { widget: 'slider' },
            },
          },
        },
      ],
    },
  },
  $defs: {
    ServiceEntry: {
      type: 'object',
      required: ['id', 'service', 'status', 'latencyMs', 'tier'],
      properties: {
        id: {
          type: 'string',
          minLength: 1,
        },
        service: {
          type: 'string',
          minLength: 1,
        },
        status: {
          type: 'string',
          enum: ['healthy', 'degraded', 'down', 'maintenance'],
          default: 'healthy',
          'x-typetree': { widget: 'enum' },
        },
        latencyMs: {
          type: 'number',
          minimum: 0,
          default: 12,
        },
        tier: {
          type: 'string',
          enum: ['edge', 'core', 'batch'],
          default: 'core',
          'x-typetree': { widget: 'enum' },
        },
        endpoint: {
          type: 'string',
          format: 'uri',
          'x-typetree': { widget: 'url' },
        },
        owner: {
          type: 'string',
          format: 'email',
        },
        lastCheck: {
          type: 'string',
          format: 'date-time',
          'x-typetree': { widget: 'date-time' },
        },
      },
    },
  },
};

export const SERVICES_WORKBENCH_JSONC: string = `// TypeTree vNext — Precision JSONC Workbench
{
  "$schema": "typetree://schemas/services-workbench.schema.json",
  "name": "TypeTree",
  "version": "2.0.0-next",
  "theme": "dark",
  "accentColor": "#4f9cf9",
  "updatedAt": "2026-12-20T18:00:00Z",
  "homepage": "https://typetree.dev",
  "deployment": {
    "strategy": "canary",
    "trafficPercent": 25
  },
  /* Exact IEEE-754 >2^53 BigInt lexeme preserved verbatim */
  "bigInt": 9007199254740993,
  "null": null,
  "boolean": [true, false],
  "string": [
    "hello",
    "{",
    "'",
    "}",
    "some text",
    "TypeTree vNext\\nMulti-line precision\\n1px OKLCH micro-gutter",
  ],
  "matrix": [
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    [2, 4, 6, 8, 10, 12, 14, 16, 18],
    [3, 6, 9, 12, 15, 18, 21, 24, 27],
    [4, 8, 12, 16, 20, 24, 28, 32, 36],
    [5, 10, 15, 20, 25, 30, 35, 40, 45],
    [6, 12, 18, 24, 30, 36, 42, 48, 54],
    [7, 14, 21, 28, 35, 42, 49, 56, 63],
    [8, 16, 24, 32, 40, 48, 56, 64, 72],
    [9, 18, 27, 36, 45, 54, 63, 72, 81],
  ],
  "object": {
    "alias": "Gson",
    "alias": "TypeTree",
    "density": "ultra-compact",
  },
  "services": [
    { "id": "svc-0", "service": "gateway", "status": "healthy", "latencyMs": 12, "tier": "edge" },
    { "id": "svc-1", "service": "auth", "status": "healthy", "latencyMs": 24, "tier": "core" },
    { "id": "svc-2", "service": "search", "status": "degraded", "latencyMs": 48, "canary": true },
    { "id": "svc-3", "service": "billing", "status": "healthy", "latencyMs": 31, "tier": "core" },
    { "id": "svc-4", "service": "telemetry", "status": "healthy", "latencyMs": 17, "tier": "edge" },
  ],
  "emptyObject": {},
  "emptyArray": [],
  "unlicense": "This is free and unencumbered software released into the public domain.\\n\\nAnyone is free to copy, modify, publish, use, compile, sell, or\\ndistribute this software, either in source code form or as a compiled\\nbinary, for any purpose, commercial or non-commercial, and by any\\nmeans.",
  "syntaxRecovery": [1, 2, },
}
`;

export const PACKAGE_JSON_FIXTURE: string = `{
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

export const TSCONFIG_JSON_FIXTURE: string = `{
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

export const SAMPLE_CSV_METRICS: string = [
  'service,region,requests,p95_ms,error_rate,billable,zip_code,recorded_at,notes',
  'gateway,us-east-1,18420,42.5,0.0012,true,02138,2026-12-01T00:00:00Z,"Primary edge ingress, healthy"',
  'auth,us-west-2,9321,18.75,0.0004,true,07030,2026-12-01T00:01:00Z,"Token exchange ""fast path"" under 20ms"',
  'billing,eu-west-1,4120,128.4,0.0041,true,00142,2026-12-01T00:02:00Z,"Invoice settlement, retries enabled"',
  'search,us-east-1,27504,63.2,0.0020,false,01001,2026-12-01T00:03:00Z,"Full-text index ""hot"" shard, ranked"',
  'ledger,eu-central-1,2870,211.9,0.0085,true,08030,2026-12-01T00:04:00Z,"Double-entry commits, fsync on"',
  'notify,ap-southeast-1,15600,37.4,0.0018,true,04107,2026-12-01T00:05:00Z,"Push fanout, batching enabled"',
  'analytics,us-west-2,1240,640.25,0.012,false,03031,2026-12-01T00:06:00Z,"Columnar rollups, cold tier"',
  'ml-ranking,eu-west-1,7892,89.6,0.0034,true,02139,2026-12-01T00:07:00Z,"Embedding lookup, ""v2"" model, shaded"',
  'support,ap-northeast-1,3390,55.1,0.0022,true,06103,2026-12-01T00:08:00Z,"Ticket routing, SLA guarded"',
  'audit,us-east-1,890,310.0,0.0009,true,02001,2026-12-01T00:09:00Z,"Compliance trail, immutable"',
  'export,eu-central-1,640,415.7,0.0064,false,00142,2026-12-01T00:10:00Z,"CSV batch export, compressed"',
  'health-check,global,52000,12.5,0.0001,true,07030,2026-12-01T00:11:00Z,"Synthetic probes, ""global"" anycast"',
].join('\n');

export interface StressRow {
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

const STRESS_STATUSES = [
  'healthy',
  'degraded',
  'down',
  'maintenance',
] as const;

const STANDARD_STRESS_ROW_COUNTS: ReadonlySet<number> = new Set([
  1000,
  5000,
  20000,
]);

const stressJsonCache = new Map<number, string>();

function buildStressRowsJson(count: number): string {
  const rows: StressRow[] = [];
  const idWidth = Math.max(4, String(count).length);
  for (let i = 1; i <= count; i++) {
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
      id: `row-${String(i).padStart(idWidth, '0')}`,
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
  return JSON.stringify(rows, null, 2);
}

export function generateStressRowsJson(rowCount: number): string {
  const count = Number.isFinite(rowCount)
    ? Math.max(0, Math.floor(rowCount))
    : 0;
  if (STANDARD_STRESS_ROW_COUNTS.has(count)) {
    const cached = stressJsonCache.get(count);
    if (cached !== undefined) return cached;
    const generated = buildStressRowsJson(count);
    stressJsonCache.set(count, generated);
    return generated;
  }
  return buildStressRowsJson(count);
}

export function generateStress5kJson(): string {
  return generateStressRowsJson(5000);
}
