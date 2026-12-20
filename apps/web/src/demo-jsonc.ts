/**
 * Default Wave 3 JSONC showcase document.
 *
 * Deliberately exercises every TypeTree vNext capability in one crisp,
 * high-density scene:
 *  - Line (`//`) & block (`/* *\/`) comments + trailing commas (Dirty-Span 1-line diff!)
 *  - `$schema` auto-binding (`typetree://schemas/services-workbench.schema.json`)
 *  - Schema atomic widgets (`enum`, `color`, `date-time`, `url`)
 *  - Exact BigInt precision (`9007199254740993`)
 *  - Ordered duplicate key preservation & `DUP` diagnostic (`object.alias`)
 *  - 9×9 numeric matrix (`matrix`) with synchronized multi-row right-scaler drag
 *  - Heterogeneous object array (`services`) auto-rendered as Tabular DataTable:
 *      • missing required `tier` on `svc-2` -> `—` ghost cell + live AJV diagnostic
 *      • extra field `canary: true` on `svc-2` -> `+1` `_extra` badge & promote-to-column
 *  - Empty `{}` / `[]` placeholders, multiline paired quotes (`unlicense`), and
 *    fault-tolerant inline `ErrorNode` recovery (`syntaxRecovery: [1, 2, }`).
 */
export const DEMO_JSONC_SOURCE = `// TypeTree vNext — Precision JSONC Workbench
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
