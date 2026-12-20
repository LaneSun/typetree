import {
  FLAG_IS_KEY,
  NodeKind,
  ScalarSubKind,
  type DocStore,
  type SerializedSubtree,
} from '@typetree/core';
import {
  DocStoreKey,
  I18nRegistryKey,
  WorkbenchServiceKey,
  defineExtension,
  type CommandContext,
  type CommandDefinition,
  type ExtensionAPI,
  type ExtensionDefinition,
  type ExtensionStatusBarItem,
} from '@typetree/plugin-sdk';
import {
  inferCsvCellValue,
  parseCsvRows,
  serializeCsv,
} from './csv-parser.js';
import { csvCodecPlugin } from './codec.js';

export * from './csv-parser.js';
export * from './codec.js';

export const SAMPLE_CSV_DATA: string = [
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

export const CSV_I18N_EN: Readonly<Record<string, string>> = {
  'csv.category': 'CSV',
  'csv.command.loadSample': 'Load Sample Metrics Table',
  'csv.command.exportCsv': 'Export Document as CSV',
  'csv.command.exportTsv': 'Export Document as TSV',
  'csv.status.ready': 'CSV · Ready',
  'csv.status.title': 'CSV: Load Sample Metrics Table',
  'csv.label.table': 'Table',
  'csv.label.rows': 'Rows',
  'csv.label.columns': 'Columns',
  'csv.label.delimiter': 'Delimiter',
  'csv.notify.loaded': 'Loaded {rows} rows × {cols} columns from CSV',
  'csv.notify.exportedCsv': 'Exported {rows} rows ({bytes} bytes) as CSV',
  'csv.notify.exportedTsv': 'Exported {rows} rows ({bytes} bytes) as TSV',
};

export const CSV_I18N_ZH: Readonly<Record<string, string>> = {
  'csv.category': 'CSV',
  'csv.command.loadSample': '加载示例指标表',
  'csv.command.exportCsv': '导出为 CSV',
  'csv.command.exportTsv': '导出为 TSV',
  'csv.status.ready': 'CSV · 就绪',
  'csv.status.title': 'CSV：加载示例指标表',
  'csv.label.table': '表格',
  'csv.label.rows': '行',
  'csv.label.columns': '列',
  'csv.label.delimiter': '分隔符',
  'csv.notify.loaded': '已从 CSV 加载 {rows} 行 × {cols} 列',
  'csv.notify.exportedCsv': '已导出 {rows} 行（{bytes} 字节）为 CSV',
  'csv.notify.exportedTsv': '已导出 {rows} 行（{bytes} 字节）为 TSV',
};

const sharedEncoder = new TextEncoder();

function allocCsvKeySubtree(store: DocStore, key: string): SerializedSubtree {
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind: ScalarSubKind.String,
    flags: FLAG_IS_KEY,
    typeExt: 0,
    raw: key,
    keyId: store.reader.keys.intern(key),
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

function allocCsvScalarSubtree(
  store: DocStore,
  subKind: ScalarSubKind,
  raw: string,
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind,
    flags: 0,
    typeExt: 0,
    raw,
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

function allocCsvContainerSubtree(
  store: DocStore,
  kind: typeof NodeKind.Sequence | typeof NodeKind.Mapping,
  children: readonly SerializedSubtree[],
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind,
    subKind: 0,
    flags: 0,
    typeExt: 0,
    spanStart: 0,
    spanEnd: 0,
    children,
  };
}

function allocCsvRowSubtree(
  store: DocStore,
  headers: readonly string[],
  row: readonly string[],
): SerializedSubtree {
  const children: SerializedSubtree[] = [];
  for (let col = 0; col < headers.length; col += 1) {
    const header = headers[col]!;
    children.push(allocCsvKeySubtree(store, header));
    const inferred = inferCsvCellValue(row[col] ?? '');
    children.push(
      allocCsvScalarSubtree(store, inferred.subKind, inferred.raw),
    );
  }
  return allocCsvContainerSubtree(store, NodeKind.Mapping, children);
}

function executeLoadSample(api: ExtensionAPI, cmdCtx?: CommandContext): void {
  const parsed = parseCsvRows(SAMPLE_CSV_DATA);
  const rowCount = parsed.rows.length;
  const colCount = parsed.headers.length;
  const workbench = api.ctx.getService(WorkbenchServiceKey);

  if (workbench !== undefined) {
    workbench.loadDocumentBytes(
      sharedEncoder.encode(SAMPLE_CSV_DATA),
      'api-metrics-sample.csv',
      csvCodecPlugin.id,
    );
    workbench.setViewMode?.('table');
    api.notify(
      `Loaded CSV sample: ${rowCount} rows × ${colCount} columns`,
    );
    return;
  }

  const store = cmdCtx?.store ?? api.ctx.getService(DocStoreKey);
  if (store === undefined) return;

  const rootId = store.reader.rootId;
  const rootKind = store.reader.kind(rootId);
  if (rootKind !== NodeKind.Sequence && rootKind !== NodeKind.Mapping) {
    return;
  }

  const rowSubtrees = parsed.rows.map((row) =>
    allocCsvRowSubtree(store, parsed.headers, row),
  );
  let insert: SerializedSubtree[];
  if (rootKind === NodeKind.Sequence) {
    insert = rowSubtrees;
  } else {
    insert = [
      allocCsvKeySubtree(store, 'rows'),
      allocCsvContainerSubtree(store, NodeKind.Sequence, rowSubtrees),
    ];
  }

  store.dispatch({
    steps: [
      {
        type: 'SpliceChildren',
        parentId: rootId,
        index: 0,
        deleteCount: store.reader.childCount(rootId),
        insert,
      },
    ],
    label: 'Load CSV sample',
    origin: '@typetree/plugin-csv',
  });

  api.notify(
    `Loaded CSV sample: ${rowCount} rows × ${colCount} columns`,
  );
}

function copyToClipboard(text: string): void {
  try {
    if (typeof navigator === 'undefined') return;
    const clipboard = navigator.clipboard as
      | {
          readonly writeText?: (value: string) => Promise<void>;
        }
      | undefined;
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
      return;
    }
    void Promise.resolve(clipboard.writeText(text)).catch(() => {
      // Clipboard permission denials and unavailable documents are non-fatal.
    });
  } catch {
    // Ignore clipboard access errors in restricted environments.
  }
}

function executeExport(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  delimiter: ',' | '\t',
): void {
  const workbench = api.ctx.getService(WorkbenchServiceKey);
  const store =
    workbench?.store.peek() ??
    cmdCtx?.store ??
    api.ctx.getService(DocStoreKey);
  if (store === undefined) return;

  const csvText = serializeCsv(store.reader, { delimiter });
  const byteCount = sharedEncoder.encode(csvText).byteLength;
  const parsed = parseCsvRows(csvText, delimiter);
  const rowCount = parsed.rows.length;
  copyToClipboard(csvText);
  const formatLabel = delimiter === '\t' ? 'TSV' : 'CSV';
  api.notify(
    `Exported ${rowCount} rows (${byteCount} bytes) as ${formatLabel}`,
  );
}

export function createCsvPluginExtension(): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-csv',
    version: '2.0.0-alpha.0',
    activate(api: ExtensionAPI): void {
      api.registerCodec(csvCodecPlugin);

      if (api.ctx.getService(I18nRegistryKey) !== undefined) {
        api.registerI18n('en-US', CSV_I18N_EN);
        api.registerI18n('zh-CN', CSV_I18N_ZH);
      }

      const loadSampleCommand: CommandDefinition = {
        id: 'csv.loadSample',
        titleKey: 'csv.command.loadSample',
        category: 'CSV',
        execute(cmdCtx: CommandContext): void {
          executeLoadSample(api, cmdCtx);
        },
      };
      const exportCsvCommand: CommandDefinition = {
        id: 'csv.exportCsv',
        titleKey: 'csv.command.exportCsv',
        category: 'CSV',
        execute(cmdCtx: CommandContext): void {
          executeExport(api, cmdCtx, ',');
        },
      };
      const exportTsvCommand: CommandDefinition = {
        id: 'csv.exportTsv',
        titleKey: 'csv.command.exportTsv',
        category: 'CSV',
        execute(cmdCtx: CommandContext): void {
          executeExport(api, cmdCtx, '\t');
        },
      };

      api.registerCommand(loadSampleCommand);
      api.registerCommand(exportCsvCommand);
      api.registerCommand(exportTsvCommand);

      const statusItem: ExtensionStatusBarItem = {
        id: 'csv.delimiter',
        align: 'right',
        order: 35,
        icon: 'table',
        text: 'CSV · Ready',
        title: 'CSV: Load Sample Metrics Table',
        hue: 'cyan',
        onClick(): void {
          executeLoadSample(api);
        },
      };
      api.registerStatusItem(statusItem);
    },
  });
}

export const csvPluginExtension: ExtensionDefinition =
  createCsvPluginExtension();

export default csvPluginExtension;
