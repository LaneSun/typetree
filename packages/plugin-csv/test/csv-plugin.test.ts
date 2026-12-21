import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@typetree/kernel';
import {
  DocStore,
  FacetRegistry,
  FLAG_IS_KEY,
  I18nRegistry,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  signal,
  type DocReader,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';
import {
  CodecFacet,
  CommandFacet,
  DocStoreKey,
  EditorLanguageFacet,
  FacetRegistryKey,
  I18nRegistryKey,
  MenuFacet,
  StatusBarFacet,
  TableExporterFacet,
  UiShellHostKey,
  WorkbenchServiceKey,
  ensureWorkbenchExtensionHost,
  type CommandDefinition,
  type ExtensionMenuItemDescriptor,
  type ExtensionNotifyOptions,
  type ExtensionStatusBarItem,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import * as csvPluginModule from '../src/index.js';
import csvPluginDefault, {
  CSV_I18N_EN,
  CSV_I18N_ZH,
  createCsvPluginExtension,
  csvCodecPlugin,
  csvPluginExtension,
  detectDelimiter,
  escapeCsvField,
  inferCsvCellValue,
  parseCsvRows,
  parseCsvToTape,
  serializeCsv,
  serializeNodeToCsv,
  serializeTableToCsv,
} from '../src/index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

const TEST_CSV_DATA: string = [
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function encode(text: string): Uint8Array {
  return encoder.encode(text);
}

function decode(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

function buildTapeFromValue(value: unknown): {
  readonly tape: Uint32Array;
  readonly rootId: NodeId;
  readonly keys: KeyInternTable;
  readonly sourceBytes: Uint8Array;
} {
  const builder = new TapeBuilder(256);
  const keys = new KeyInternTable();
  const chunks: string[] = [];
  let byteCursor = 0;

  const append = (token: string): { start: number; end: number } => {
    const start = byteCursor;
    byteCursor += encoder.encode(token).byteLength;
    chunks.push(token);
    return { start, end: byteCursor };
  };

  const build = (val: unknown): NodeId => {
    if (val === null) {
      const tok = append('null');
      return builder.addScalar(ScalarSubKind.Null, tok.start, tok.end);
    }
    if (typeof val === 'boolean') {
      const text = val ? 'true' : 'false';
      const tok = append(text);
      return builder.addScalar(
        val ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
        tok.start,
        tok.end,
      );
    }
    if (typeof val === 'number') {
      const text = Number.isFinite(val) ? String(val) : '0';
      const tok = append(text);
      return builder.addScalar(ScalarSubKind.Number, tok.start, tok.end);
    }
    if (typeof val === 'string') {
      const tok = append(JSON.stringify(val));
      return builder.addScalar(ScalarSubKind.String, tok.start, tok.end);
    }
    if (Array.isArray(val)) {
      const open = append('[');
      const id = builder.addContainer(NodeKind.Sequence, open.start, open.end);
      for (let i = 0; i < val.length; i += 1) {
        if (i > 0) append(',');
        const child = build(val[i]);
        builder.appendChild(id, child);
      }
      const close = append(']');
      builder.setSpan(id, open.start, close.end);
      return id;
    }
    if (typeof val === 'object') {
      const open = append('{');
      const id = builder.addContainer(NodeKind.Mapping, open.start, open.end);
      const obj = val as Record<string, unknown>;
      let first = true;
      for (const key of Object.keys(obj)) {
        if (!first) append(',');
        first = false;
        const keyTok = append(JSON.stringify(key));
        const keyNode = builder.addKey(
          keys.intern(key),
          keyTok.start,
          keyTok.end,
        );
        builder.appendChild(id, keyNode);
        append(':');
        const child = build(obj[key]);
        builder.appendChild(id, child);
      }
      const close = append('}');
      builder.setSpan(id, open.start, close.end);
      return id;
    }
    throw new Error('Unsupported test value');
  };

  const rootId = build(value);
  const sourceBytes = encoder.encode(chunks.join(''));
  if (sourceBytes.byteLength !== byteCursor) {
    throw new Error('Test tape byte cursor mismatch');
  }
  const finished = builder.finish(rootId);
  return {
    tape: finished.tape,
    rootId: finished.rootId,
    keys,
    sourceBytes,
  };
}

function storeFromValue(value: unknown): DocStore {
  const built = buildTapeFromValue(value);
  return DocStore.fromTape(
    built.tape,
    built.rootId,
    built.sourceBytes,
    built.keys,
  );
}

function storeFromCsv(text: string, delimiter?: ',' | '\t' | ';'): DocStore {
  const bytes = encode(text);
  const parsed = csvCodecPlugin.parse(
    bytes,
    delimiter !== undefined ? { delimiter } : undefined,
  );
  return DocStore.fromTape(
    parsed.tape,
    parsed.rootId,
    parsed.sourceBytes,
    parsed.keys,
    undefined,
    undefined,
    parsed.auxBytes,
  );
}

interface MappingPair {
  readonly key: string;
  readonly keyId: NodeId;
  readonly valueId: NodeId;
}

function mappingPairs(reader: DocReader, mappingId: NodeId): MappingPair[] {
  const childIds: NodeId[] = [];
  for (const child of reader.childrenOf(mappingId)) childIds.push(child);
  const pairs: MappingPair[] = [];
  for (let i = 0; i + 1 < childIds.length; i += 2) {
    const keyId = childIds[i]!;
    const valueId = childIds[i + 1]!;
    pairs.push({
      key: reader.keyOf(keyId) ?? '',
      keyId,
      valueId,
    });
  }
  return pairs;
}

interface HostOptions {
  readonly locale?: string;
  readonly store?: DocStore;
  readonly workbench?: WorkbenchService;
  readonly provideI18n?: boolean;
  readonly provideUi?: boolean;
}

type NotifyFn = (message: string, opts?: ExtensionNotifyOptions) => void;

function createHost(options: HostOptions = {}) {
  const rootCtx = new Context('test-host');
  const facets = new FacetRegistry(rootCtx);
  const i18n = new I18nRegistry(options.locale ?? 'en-US');
  rootCtx.provideService(FacetRegistryKey, facets);
  if (options.provideI18n !== false) {
    rootCtx.provideService(I18nRegistryKey, i18n);
  }
  if (options.store !== undefined) {
    rootCtx.provideService(DocStoreKey, options.store);
  }
  if (options.workbench !== undefined) {
    rootCtx.provideService(WorkbenchServiceKey, options.workbench);
  }

  const statusItems = new Map<string, ExtensionStatusBarItem>();
  const menuItems = new Map<string, ExtensionMenuItemDescriptor>();
  const notifySpy = vi.fn<NotifyFn>();
  if (options.provideUi !== false) {
    rootCtx.provideService(UiShellHostKey, {
      registerStatusItem(item) {
        statusItems.set(item.id, item);
        return () => {
          statusItems.delete(item.id);
        };
      },
      registerMenuItem(desc) {
        const key = `${desc.location}::${desc.id}`;
        menuItems.set(key, desc);
        return () => {
          menuItems.delete(key);
        };
      },
      notify: notifySpy,
    });
  }
  return { rootCtx, facets, i18n, statusItems, menuItems, notifySpy };
}

function getCommand(
  facets: FacetRegistry,
  id: string,
): CommandDefinition {
  const found = facets
    .query(CommandFacet, NodeKind.None)
    .find((cmd) => cmd.id === id);
  if (found === undefined) throw new Error(`Missing command ${id}`);
  return found;
}

function getMenuItem(
  menuItems: ReadonlyMap<string, ExtensionMenuItemDescriptor>,
  id: string,
): ExtensionMenuItemDescriptor {
  const found = [...menuItems.values()].find((item) => item.id === id);
  if (found === undefined) throw new Error(`Missing menu item ${id}`);
  return found;
}

function resolveMenuLabel(
  item: ExtensionMenuItemDescriptor,
): string {
  return typeof item.label === 'function' ? item.label() : item.label;
}

function stubClipboard(): ReturnType<
  typeof vi.fn<(text: string) => Promise<void>>
> {
  const writeText = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  return writeText;
}

function makeWorkbench(store: DocStore) {
  const storeSignal = signal(store);
  const revSignal = signal(0);
  const selectionSignal = signal<SemanticSelection | null>(null);
  const fileNameSignal = signal('');
  const activeCodecSignal = signal('');
  const loadSpy = vi.fn<
    (bytes: Uint8Array, fileName?: string, codecId?: string) => void
  >();
  const setViewMode = vi.fn<(mode: string) => void>();
  const workbench: WorkbenchService = {
    store: storeSignal,
    rev: revSignal,
    selection: selectionSignal,
    fileName: fileNameSignal,
    activeCodecId: activeCodecSignal,
    loadDocumentBytes: loadSpy,
    exportDocumentBytes: () => new Uint8Array(0),
    jumpToNode: () => {},
    setViewMode,
  };
  return {
    workbench,
    loadSpy,
    setViewMode,
    storeSignal,
    fileNameSignal,
    activeCodecSignal,
    selectionSignal,
  };
}

describe('detectDelimiter', () => {
  it('detects comma, tab, and semicolon delimiters', () => {
    expect(detectDelimiter('a,b,c\n1,2,3')).toBe(',');
    expect(detectDelimiter('a\tb\tc\n1\t2\t3')).toBe('\t');
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('\uFEFFa;b\n1;2')).toBe(';');
  });

  it('ignores delimiters inside RFC 4180 quoted fields', () => {
    expect(detectDelimiter('a;b\n"x,y,z";"p,q"\n1;2')).toBe(';');
    expect(detectDelimiter('a,b\n"x;y","p;q"\n1,2')).toBe(',');
    expect(detectDelimiter('a\tb\n"x,y;z"\t"p"\n1\t2')).toBe('\t');
    // Escaped quotes do not end the quoted region prematurely.
    expect(detectDelimiter('a,b\n"she said ""x,y""",2')).toBe(',');
  });

  it('falls back to comma when no candidate delimiter is present', () => {
    expect(detectDelimiter('')).toBe(',');
    expect(detectDelimiter('   \n  ')).toBe(',');
    expect(detectDelimiter('alpha\nbeta\ngamma')).toBe(',');
  });

  it('prefers consistent delimiter counts over inconsistent ones', () => {
    // Semicolons appear consistently on every line; commas only appear on line 2.
    expect(detectDelimiter('a;b\nc;d\ne,f;g')).toBe(';');
  });
});

describe('parseCsvRows', () => {
  it('parses RFC 4180 quoted fields, escaped quotes, and embedded newlines', () => {
    const text =
      'name,quote,multi\r\n' +
      '"Doe, Jane","She said ""Hi""","line1\nline2"\r\n' +
      '"Tab\tHere","plain",x\r\n';
    const parsed = parseCsvRows(text);
    expect(parsed.delimiter).toBe(',');
    expect(parsed.headers).toEqual(['name', 'quote', 'multi']);
    expect(parsed.rows).toEqual([
      ['Doe, Jane', 'She said "Hi"', 'line1\nline2'],
      ['Tab\tHere', 'plain', 'x'],
    ]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('preserves embedded CRLF and handles LF-only and standalone CR endings', () => {
    const parsed = parseCsvRows(
      'a,b\r\n"x\r\ny",2\r"p\nq",4\n',
    );
    expect(parsed.headers).toEqual(['a', 'b']);
    expect(parsed.rows).toEqual([
      ['x\r\ny', '2'],
      ['p\nq', '4'],
    ]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('strips a leading UTF-8 BOM', () => {
    const parsed = parseCsvRows('\uFEFFname,age\nAda,36');
    expect(parsed.headers).toEqual(['name', 'age']);
    expect(parsed.rows).toEqual([['Ada', '36']]);
  });

  it('does not emit a bogus row for a trailing newline', () => {
    expect(parseCsvRows('a,b\n1,2\n').rows).toEqual([['1', '2']]);
    expect(parseCsvRows('a,b\r\n1,2\r\n').rows).toEqual([['1', '2']]);
    expect(parseCsvRows('a,b\n1,2\n\n').rows).toEqual([['1', '2']]);
  });

  it('returns empty headers/rows for empty or whitespace-only input', () => {
    for (const input of ['', '   ', '   \n\t\n  ', '\uFEFF  \n']) {
      const parsed = parseCsvRows(input);
      expect(parsed.headers).toEqual([]);
      expect(parsed.rows).toEqual([]);
      expect(parsed.diagnostics).toEqual([]);
    }
  });

  it('disambiguates duplicate headers with skipping suffixes', () => {
    const duplicates = parseCsvRows('col,col,col\n1,2,3');
    expect(duplicates.headers).toEqual(['col', 'col_2', 'col_3']);
    expect(duplicates.rows).toEqual([['1', '2', '3']]);
    expect(duplicates.diagnostics).toHaveLength(2);
    for (const diag of duplicates.diagnostics) {
      expect(diag.severity).toBe('warning');
      expect(diag.code).toBe('csv.duplicate-header');
    }

    const skipUsed = parseCsvRows('col,col_2,col\n1,2,3');
    expect(skipUsed.headers).toEqual(['col', 'col_2', 'col_3']);
    expect(skipUsed.diagnostics).toHaveLength(1);
    expect(skipUsed.diagnostics[0]?.code).toBe('csv.duplicate-header');
  });

  it('falls back to col_N for empty/blank headers', () => {
    expect(parseCsvRows(',,\n1,2,3').headers).toEqual([
      'col_1',
      'col_2',
      'col_3',
    ]);
    expect(parseCsvRows('a,,c\n1,2,3').headers).toEqual([
      'a',
      'col_2',
      'c',
    ]);
  });

  it('pads short rows and emits a short-row warning with accurate spans', () => {
    const text = 'a,b,c\n1,2\n';
    const parsed = parseCsvRows(text);
    expect(parsed.headers).toEqual(['a', 'b', 'c']);
    expect(parsed.rows).toEqual([['1', '2', '']]);
    const diag = parsed.diagnostics.find((d) => d.code === 'csv.short-row');
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warning');
    expect(diag?.spanStart).toBeGreaterThanOrEqual(0);
    expect(diag?.spanEnd).toBeGreaterThan(diag!.spanStart);
    expect(diag?.spanEnd).toBeLessThanOrEqual(encode(text).byteLength);
    expect(decode(encode(text).subarray(diag!.spanStart, diag!.spanEnd))).toBe(
      '1,2',
    );
  });

  it('extends headers and back-pads previous rows for long rows', () => {
    const parsed = parseCsvRows('a,b\n1,2\n3,4,5');
    expect(parsed.headers).toEqual(['a', 'b', 'col_3']);
    expect(parsed.rows).toEqual([
      ['1', '2', ''],
      ['3', '4', '5'],
    ]);
    expect(parsed.diagnostics.map((d) => d.code)).toEqual(['csv.long-row']);
    expect(parsed.diagnostics[0]?.severity).toBe('warning');
  });

  it('handles both ragged long and ragged short rows together', () => {
    const parsed = parseCsvRows('a,b\n1,2,3\n4\n');
    expect(parsed.headers).toEqual(['a', 'b', 'col_3']);
    expect(parsed.rows).toEqual([
      ['1', '2', '3'],
      ['4', '', ''],
    ]);
    expect(parsed.diagnostics.map((d) => d.code)).toEqual([
      'csv.long-row',
      'csv.short-row',
    ]);
  });

  it('reports an unclosed quote at EOF with UTF-8 byte-accurate spans', () => {
    const text = '名称\n"你好';
    const parsed = parseCsvRows(text);
    expect(parsed.headers).toEqual(['名称']);
    expect(parsed.rows).toEqual([['你好']]);
    const diag = parsed.diagnostics.find(
      (d) => d.code === 'csv.unclosed-quote',
    );
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warning');
    expect(diag?.spanStart).toBe(encode('名称\n').byteLength);
    expect(diag?.spanEnd).toBe(encode(text).byteLength);
    expect(diag!.spanEnd).toBeGreaterThan(text.length);
  });

  it('warns on trailing characters after a closing quote and keeps the text', () => {
    const text = 'a,b\n"x"junk,2';
    const parsed = parseCsvRows(text);
    expect(parsed.rows).toEqual([['xjunk', '2']]);
    const diag = parsed.diagnostics.find(
      (d) => d.code === 'csv.trailing-chars',
    );
    expect(diag).toBeDefined();
    expect(diag?.severity).toBe('warning');
    expect(
      decode(encode(text).subarray(diag!.spanStart, diag!.spanEnd)),
    ).toBe('junk');
  });

  it('honors an explicit single-character delimiter override', () => {
    const parsed = parseCsvRows('a,b\n1,2', ';');
    expect(parsed.delimiter).toBe(';');
    expect(parsed.headers).toEqual(['a,b']);
    expect(parsed.rows).toEqual([['1,2']]);
  });
});

describe('inferCsvCellValue', () => {
  it('handles empty strings, booleans, numbers, and BigInts', () => {
    expect(inferCsvCellValue('')).toEqual({
      subKind: ScalarSubKind.String,
      raw: '""',
    });
    expect(inferCsvCellValue('true')).toEqual({
      subKind: ScalarSubKind.BoolTrue,
      raw: 'true',
    });
    expect(inferCsvCellValue('false')).toEqual({
      subKind: ScalarSubKind.BoolFalse,
      raw: 'false',
    });
    expect(inferCsvCellValue('42')).toEqual({
      subKind: ScalarSubKind.Number,
      raw: '42',
    });
    expect(inferCsvCellValue('-3.14')).toEqual({
      subKind: ScalarSubKind.Number,
      raw: '-3.14',
    });
    expect(inferCsvCellValue('1e-3')).toEqual({
      subKind: ScalarSubKind.Number,
      raw: '1e-3',
    });
    expect(inferCsvCellValue('1E+4')).toEqual({
      subKind: ScalarSubKind.Number,
      raw: '1E+4',
    });
    expect(inferCsvCellValue('1.500')).toEqual({
      subKind: ScalarSubKind.Number,
      raw: '1.500',
    });
    expect(inferCsvCellValue('9007199254740991')).toEqual({
      subKind: ScalarSubKind.Number,
      raw: '9007199254740991',
    });
    expect(inferCsvCellValue('9007199254740992')).toEqual({
      subKind: ScalarSubKind.BigInt,
      raw: '9007199254740992',
    });
    expect(inferCsvCellValue('-9007199254740992')).toEqual({
      subKind: ScalarSubKind.BigInt,
      raw: '-9007199254740992',
    });
    expect(inferCsvCellValue('123456789012345678901234567890')).toEqual({
      subKind: ScalarSubKind.BigInt,
      raw: '123456789012345678901234567890',
    });
  });

  it('keeps leading-zero identifiers and non-canonical numbers as strings', () => {
    for (const raw of [
      '00123',
      '07030',
      '01',
      '-007',
      '+1',
      'NaN',
      'Infinity',
      ' 42',
      '42 ',
      '1.',
      '.5',
    ]) {
      expect(inferCsvCellValue(raw)).toEqual({
        subKind: ScalarSubKind.String,
        raw: JSON.stringify(raw),
      });
    }
    expect(inferCsvCellValue('00123').subKind).toBe(ScalarSubKind.String);
    expect(inferCsvCellValue('07030').subKind).toBe(ScalarSubKind.String);
  });

  it('falls back to JSON-quoted strings for overflow and arbitrary text', () => {
    expect(inferCsvCellValue('1e400')).toEqual({
      subKind: ScalarSubKind.String,
      raw: '"1e400"',
    });
    const messy = 'a,"b"\n:c';
    expect(inferCsvCellValue(messy)).toEqual({
      subKind: ScalarSubKind.String,
      raw: JSON.stringify(messy),
    });
  });
});

describe('escapeCsvField', () => {
  it('leaves plain fields unquoted and quotes special fields', () => {
    expect(escapeCsvField('plain', ',')).toBe('plain');
    expect(escapeCsvField('a,b', ',')).toBe('"a,b"');
    expect(escapeCsvField('a;b', ';')).toBe('"a;b"');
    expect(escapeCsvField('a;b', ',')).toBe('a;b');
    expect(escapeCsvField('a\tb', '\t')).toBe('"a\tb"');
    expect(escapeCsvField('say "hi"', ',')).toBe('"say ""hi"""');
    expect(escapeCsvField('line1\nline2', ',')).toBe('"line1\nline2"');
    expect(escapeCsvField('line1\rline2', ',')).toBe('"line1\rline2"');
  });
});

describe('csvCodecPlugin parse and serialization', () => {
  it('keeps raw CSV bytes in sourceBytes and stores canonical scalar tokens in auxBytes with exact UTF-8 spans', () => {
    const text =
      '名称,备注,数量,启用\n' +
      '北京,"你好,世界 🚀",12,true\n' +
      '上海,"""引号"" 与\n换行",-3.5,false\n';
    const bytes = encode(text);
    const parsed = csvCodecPlugin.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.sourceBytes).toBe(bytes);
    expect(parsed.auxBytes).toBeInstanceOf(Uint8Array);
    const reader = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
      undefined,
      undefined,
      parsed.auxBytes,
    ).reader;

    expect(reader.kind(parsed.rootId)).toBe(NodeKind.Sequence);
    expect(reader.spanStart(parsed.rootId)).toBe(0);
    expect(reader.spanEnd(parsed.rootId)).toBe(parsed.sourceBytes.byteLength);
    expect(decode(parsed.sourceBytes)).toBe(text);

    const rows = Array.from(reader.childrenOf(parsed.rootId));
    expect(rows).toHaveLength(2);
    const expectedRowSource = [
      '北京,"你好,世界 🚀",12,true',
      '上海,"""引号"" 与\n换行",-3.5,false',
    ];
    const expectedRawFields = [
      ['北京', '"你好,世界 🚀"', '12', 'true'],
      ['上海', '"""引号"" 与\n换行"', '-3.5', 'false'],
    ];
    const expectedRawText = [
      [
        JSON.stringify('北京'),
        JSON.stringify('你好,世界 🚀'),
        '12',
        'true',
      ],
      [
        JSON.stringify('上海'),
        JSON.stringify('"引号" 与\n换行'),
        '-3.5',
        'false',
      ],
    ];
    for (let r = 0; r < rows.length; r += 1) {
      const rowId = rows[r]!;
      expect(reader.kind(rowId)).toBe(NodeKind.Mapping);
      expect(
        decode(
          parsed.sourceBytes.subarray(
            reader.spanStart(rowId),
            reader.spanEnd(rowId),
          ),
        ),
      ).toBe(expectedRowSource[r]);
      const pairs = mappingPairs(reader, rowId);
      expect(pairs.map((p) => p.key)).toEqual([
        '名称',
        '备注',
        '数量',
        '启用',
      ]);
      for (let c = 0; c < pairs.length; c += 1) {
        const pair = pairs[c]!;
        expect((reader.flags(pair.keyId) & FLAG_IS_KEY) !== 0).toBe(true);
        expect(reader.keyOf(pair.keyId)).toBe(pair.key);
        expect(reader.rawText(pair.valueId)).toBe(
          expectedRawText[r]![c],
        );
        expect(reader.auxText(pair.valueId)).toBe(
          expectedRawText[r]![c],
        );
        const spanStart = reader.spanStart(pair.valueId);
        const spanEnd = reader.spanEnd(pair.valueId);
        expect(spanStart).toBeLessThan(spanEnd);
        expect(spanEnd).toBeLessThanOrEqual(parsed.sourceBytes.byteLength);
        expect(
          decode(parsed.sourceBytes.subarray(spanStart, spanEnd)),
        ).toBe(expectedRawFields[r]![c]);
      }
    }
  });

  it('round-trips parse -> serialize / formatDocument / printSubtree', () => {
    const text =
      'city,note,count,ok\n' +
      '北京,"你好,世界",42,true\n' +
      'Paris,"say ""hi""",-3.5,false\n';
    const bytes = encode(text);
    const parsed = csvCodecPlugin.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
      undefined,
      undefined,
      parsed.auxBytes,
    );
    const reader = store.reader;

    const serialized = serializeCsv(reader);
    const reparsed = parseCsvRows(serialized);
    expect(reparsed.headers).toEqual(parseCsvRows(text).headers);
    expect(reparsed.rows).toEqual(parseCsvRows(text).rows);
    expect(reparsed.diagnostics).toEqual([]);
    expect(serialized).toContain('北京');
    expect(serialized).toContain('"say ""hi"""');

    expect(csvCodecPlugin.serialize(reader)).toEqual(encode(serialized));
    expect(csvCodecPlugin.encode(reader)).toEqual(encode(serialized));
    expect(csvCodecPlugin.serialize(reader, { delimiter: '\t' })).toEqual(
      encode(serializeCsv(reader, { delimiter: '\t' })),
    );
    expect(csvCodecPlugin.formatDocument?.(reader)).toEqual(
      encode(serialized),
    );
    expect(csvCodecPlugin.printSubtree(reader, parsed.rootId)).toEqual(
      encode(serialized),
    );

    const firstRowId = Array.from(reader.childrenOf(parsed.rootId))[0]!;
    const singleRowCsv = serializeNodeToCsv(reader, firstRowId);
    expect(singleRowCsv).toBe('city,note,count,ok\n北京,"你好,世界",42,true');
    expect(csvCodecPlugin.printSubtree(reader, firstRowId)).toEqual(
      encode(singleRowCsv),
    );
  });

  it('serializes sequences of mappings using the union of keys in first-seen order', () => {
    const store = storeFromValue([
      { a: 1, b: 2 },
      { b: 3, c: 'x' },
    ]);
    expect(serializeCsv(store.reader)).toBe('a,b,c\n1,2,\n,3,x');
  });

  it('serializes homogeneous mapping-of-mappings with a synthetic key column', () => {
    const store = storeFromValue({
      us: { a: 1, b: 'x' },
      eu: { a: 2, c: true },
    });
    expect(serializeCsv(store.reader)).toBe(
      '__key,a,b,c\nus,1,x,\neu,2,,true',
    );

    const colliding = storeFromValue({
      first: { __key: 'inner', v: 1 },
    });
    expect(serializeCsv(colliding.reader)).toBe(
      '__key_2,__key,v\nfirst,inner,1',
    );

    const doubleCollision = storeFromValue({
      first: { __key: 'one', __key_2: 'two', v: 1 },
    });
    expect(serializeCsv(doubleCollision.reader)).toBe(
      '__key_3,__key,__key_2,v\nfirst,one,two,1',
    );
  });

  it('serializes a single mapping of non-mapping values as header + row', () => {
    const store = storeFromValue({
      a: 1,
      b: 'x,y',
      c: true,
      d: null,
    });
    expect(serializeCsv(store.reader)).toBe('a,b,c,d\n1,"x,y",true,');
  });

  it('serializes nested containers as compact JSON cells and supports delimiter/line-ending options', () => {
    const store = storeFromValue({
      nested: { x: 1 },
      arr: [1, 'a'],
    });
    expect(serializeCsv(store.reader)).toBe(
      'nested,arr\n"{""x"":1}","[1,""a""]"',
    );
    expect(
      serializeCsv(store.reader, { delimiter: '\t', lineEnding: '\r\n' }),
    ).toBe('nested\tarr\r\n"{""x"":1}"\t"[1,""a""]"');
  });

  it('returns empty output for missing or empty nodes', () => {
    const emptyMapping = storeFromValue({});
    expect(serializeCsv(emptyMapping.reader)).toBe('');
    expect(serializeNodeToCsv(emptyMapping.reader, 999_999)).toBe('');

    const emptySequence = storeFromValue([]);
    expect(serializeCsv(emptySequence.reader)).toBe('');
  });

  it('supports explicit TSV parsing through parseCsvToTape', () => {
    const parsed = parseCsvToTape(encode('a\tb\n1\t2'), { delimiter: '\t' });
    expect(parsed.diagnostics).toEqual([]);
    const reader = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
      undefined,
      undefined,
      parsed.auxBytes,
    ).reader;
    const rows = Array.from(reader.childrenOf(parsed.rootId));
    expect(rows).toHaveLength(1);
    expect(mappingPairs(reader, rows[0]!).map((p) => p.key)).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('csvCodecPlugin metadata and detect', () => {
  it('declares identity, extensions, and mime types', () => {
    expect(csvCodecPlugin.id).toBe('typetree.csv.codec');
    expect(csvCodecPlugin.name).toBe('CSV / TSV');
    expect(csvCodecPlugin.extensions).toEqual(['.csv', '.tsv']);
    expect(csvCodecPlugin.mimeTypes).toEqual([
      'text/csv',
      'text/tab-separated-values',
    ]);
    expect(csvCodecPlugin.binary).toBe(false);
    expect(csvCodecPlugin.defaultViewMode).toBe('table');
    expect(csvCodecPlugin.resolveFileInfo('data.tsv')).toEqual({
      formatLabel: 'TSV',
      editorLanguage: 'tsv',
      mimeType: 'text/tab-separated-values',
    });
    expect(csvCodecPlugin.resolveFileInfo('DATA.TSV')).toEqual({
      formatLabel: 'TSV',
      editorLanguage: 'tsv',
      mimeType: 'text/tab-separated-values',
    });
    expect(csvCodecPlugin.resolveFileInfo('data.csv')).toEqual({
      formatLabel: 'CSV',
      editorLanguage: 'csv',
      mimeType: 'text/csv',
    });
    expect(csvCodecPlugin.resolveFileInfo('data.txt')).toEqual({
      formatLabel: 'CSV',
      editorLanguage: 'csv',
      mimeType: 'text/csv',
    });
  });

  it('keeps raw input bytes and auxBytes round-trip without fake JSON', () => {
    const bytes = encode('name,age\nAda,36\nBob,true');
    const parsed = csvCodecPlugin.parse(bytes);
    expect(parsed.sourceBytes).toBe(bytes);
    expect(decode(parsed.sourceBytes)).toBe('name,age\nAda,36\nBob,true');
    expect(parsed.auxBytes).toBeInstanceOf(Uint8Array);
    const reader = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
      undefined,
      undefined,
      parsed.auxBytes,
    ).reader;
    expect(reader.spanStart(parsed.rootId)).toBe(0);
    expect(reader.spanEnd(parsed.rootId)).toBe(bytes.byteLength);
    const rowIds = Array.from(reader.childrenOf(parsed.rootId));
    expect(rowIds).toHaveLength(2);
    const firstPairs = mappingPairs(reader, rowIds[0]!);
    expect(reader.rawText(firstPairs[0]!.valueId)).toBe('"Ada"');
    expect(reader.rawText(firstPairs[1]!.valueId)).toBe('36');
    const secondPairs = mappingPairs(reader, rowIds[1]!);
    expect(reader.rawText(secondPairs[1]!.valueId)).toBe('true');
    expect(decode(csvCodecPlugin.serialize(reader))).toBe(
      'name,age\nAda,36\nBob,true',
    );
  });

  it('scores extensions, delimited plain text, JSON, and binary negatives', () => {
    const detect = csvCodecPlugin.detect!;
    expect(detect(encode('a,b\n1,2'), 'data.csv')).toBeGreaterThanOrEqual(0.95);
    expect(detect(encode('a,b\n1,2'), 'data.CSV')).toBeGreaterThanOrEqual(0.95);
    expect(detect(encode('a\tb\n1\t2'), 'data.tsv')).toBeGreaterThanOrEqual(
      0.95,
    );
    expect(detect(encode('a,b\n1,2'))).toBeGreaterThanOrEqual(0.65);
    expect(detect(encode('a,b\n1,2'))).toBeLessThan(0.8);
    expect(detect(encode('a;b;c\n1;2;3'))).toBeGreaterThanOrEqual(0.65);
    expect(detect(encode('a,b\n1,2'), 'notes.txt')).toBeGreaterThanOrEqual(
      0.65,
    );

    expect(detect(encode('{"a":1}'))).toBe(0);
    expect(detect(encode('// JSONC comment\n{"a": 1, "b": 2}'), 'services-workbench.jsonc')).toBe(0);
    expect(detect(encode('/* block comment */\n{"a": 1, "b": 2}'))).toBe(0);
    expect(detect(encode('a,b\n1,2'), 'config.jsonc')).toBe(0);
    expect(detect(encode('[1,2]'), 'data.csv')).toBe(0);
    expect(detect(encode('{not csv'), 'data.tsv')).toBe(0);
    expect(detect(new Uint8Array([0x61, 0x00, 0x62]), 'data.csv')).toBe(0);
    expect(detect(new Uint8Array([0x61, 0x00, 0x62]))).toBe(0);
    expect(detect(encode('plain text without delimiters'))).toBe(0);
    expect(detect(new Uint8Array(0))).toBe(0);

    // Bounded prefix inspection works cleanly on large multi-KB CSV inputs.
    const bigRows = ['id,name,score'];
    for (let i = 0; i < 600; i += 1) {
      bigRows.push(`${i},service_${i},${(i * 1.25).toFixed(2)}`);
    }
    const bigBytes = encode(bigRows.join('\n'));
    expect(bigBytes.byteLength).toBeGreaterThan(12_000);
    expect(detect(bigBytes)).toBeGreaterThanOrEqual(0.65);
  });
});

describe('TEST_CSV_DATA', () => {
  it('parses cleanly with 12 rows and 9 columns', () => {
    const parsed = parseCsvRows(TEST_CSV_DATA);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.headers).toEqual([
      'service',
      'region',
      'requests',
      'p95_ms',
      'error_rate',
      'billable',
      'zip_code',
      'recorded_at',
      'notes',
    ]);
    expect(parsed.rows).toHaveLength(12);
    for (const row of parsed.rows) {
      expect(row).toHaveLength(9);
    }
  });

  it('contains typed metrics and preserves leading-zero zip codes', () => {
    const parsed = parseCsvRows(TEST_CSV_DATA);
    for (const row of parsed.rows) {
      expect(inferCsvCellValue(row[2]!).subKind).toBe(ScalarSubKind.Number);
      expect(inferCsvCellValue(row[3]!).subKind).toBe(ScalarSubKind.Number);
      expect(inferCsvCellValue(row[4]!).subKind).toBe(ScalarSubKind.Number);
      expect(
        inferCsvCellValue(row[5]!).subKind === ScalarSubKind.BoolTrue ||
          inferCsvCellValue(row[5]!).subKind === ScalarSubKind.BoolFalse,
      ).toBe(true);
      expect(inferCsvCellValue(row[6]!).subKind).toBe(ScalarSubKind.String);
      expect(inferCsvCellValue(row[7]!).subKind).toBe(ScalarSubKind.String);
      expect(inferCsvCellValue(row[8]!).subKind).toBe(ScalarSubKind.String);
    }
    expect(parsed.rows[0]?.[6]).toBe('02138');
    expect(parsed.rows[1]?.[6]).toBe('07030');
    expect(parsed.rows[2]?.[6]).toBe('00142');
    expect(TEST_CSV_DATA).toContain('""fast path""');

    const parsedBytes = encode(TEST_CSV_DATA);
    const tape = csvCodecPlugin.parse(parsedBytes);
    expect(tape.diagnostics).toEqual([]);
    const reader = DocStore.fromTape(
      tape.tape,
      tape.rootId,
      tape.sourceBytes,
      tape.keys,
      undefined,
      undefined,
      tape.auxBytes,
    ).reader;
    const rowIds = Array.from(reader.childrenOf(tape.rootId));
    expect(rowIds).toHaveLength(12);
    const firstPairs = mappingPairs(reader, rowIds[0]!);
    expect(firstPairs.map((p) => p.key)).toEqual(
      parseCsvRows(TEST_CSV_DATA).headers,
    );
    expect(reader.subKind(firstPairs[0]!.valueId)).toBe(ScalarSubKind.String);
    expect(reader.rawText(firstPairs[0]!.valueId)).toBe('"gateway"');
    expect(reader.subKind(firstPairs[2]!.valueId)).toBe(ScalarSubKind.Number);
    expect(reader.rawText(firstPairs[2]!.valueId)).toBe('18420');
    expect(reader.subKind(firstPairs[5]!.valueId)).toBe(ScalarSubKind.BoolTrue);
    expect(reader.subKind(firstPairs[6]!.valueId)).toBe(ScalarSubKind.String);
    expect(reader.rawText(firstPairs[6]!.valueId)).toBe('"02138"');

    const serialized = serializeCsv(reader);
    expect(serialized).toContain('02138');
    expect(serialized).toContain('00142');
    const roundTrip = parseCsvRows(serialized);
    expect(roundTrip.headers).toEqual(parseCsvRows(TEST_CSV_DATA).headers);
    expect(roundTrip.rows).toEqual(parseCsvRows(TEST_CSV_DATA).rows);
    expect(roundTrip.diagnostics).toEqual([]);
  });
});

describe('createCsvPluginExtension lifecycle', () => {
  it('mounts codec, commands, menu, reactive status item, and i18n then disposes with zero leaks', () => {
    const store = storeFromCsv(TEST_CSV_DATA);
    const { workbench, fileNameSignal, activeCodecSignal } = makeWorkbench(store);
    fileNameSignal.set('metrics.csv');
    activeCodecSignal.set(csvCodecPlugin.id);
    const host = createHost({ workbench });
    const extension = createCsvPluginExtension();
    expect(extension.id).toBe('@typetree/plugin-csv');
    expect(extension.version).toBe('2.0.0-alpha.1');
    expect(csvPluginExtension.id).toBe('@typetree/plugin-csv');
    expect(csvPluginDefault).toBe(csvPluginExtension);

    const mounted = extension.mount(host.rootCtx);
    expect(host.facets.query(CodecFacet, NodeKind.None)).toHaveLength(1);
    expect(host.facets.query(CodecFacet, NodeKind.None)[0]?.id).toBe(
      'typetree.csv.codec',
    );

    const commands = host.facets.query(CommandFacet, NodeKind.None);
    expect(commands.map((cmd) => cmd.id).sort()).toEqual([
      'csv.exportCsv',
      'csv.exportTsv',
      'csv.importCsv',
    ]);
    const titles = new Map(
      commands.map((cmd) => [cmd.id, `${cmd.titleKey}|${cmd.category}`]),
    );
    expect(titles.get('csv.exportCsv')).toBe('csv.command.exportCsv|CSV');
    expect(titles.get('csv.exportTsv')).toBe('csv.command.exportTsv|CSV');
    expect(titles.get('csv.importCsv')).toBe('csv.command.importCsv|CSV');
    expect(titles.has('csv.loadSample')).toBe(false);

    const requiredI18nKeys = [
      'csv.category',
      'csv.command.exportCsv',
      'csv.command.exportTsv',
      'csv.command.importCsv',
      'csv.menu.importCsv',
      'csv.menu.exportCsv',
      'csv.delimiter.comma',
      'csv.delimiter.tab',
      'csv.delimiter.semicolon',
      'csv.status.delimiterTitle',
      'csv.label.table',
      'csv.label.rows',
      'csv.label.columns',
      'csv.label.delimiter',
      'csv.notify.loaded',
      'csv.notify.exportedCsv',
      'csv.notify.exportedTsv',
      'csv.notify.delimiterChanged',
      'csv.notify.pickerUnavailable',
      'csv.notify.importFailed',
    ];
    for (const key of requiredI18nKeys) {
      expect(CSV_I18N_EN[key]).toBeDefined();
      expect(CSV_I18N_ZH[key]).toBeDefined();
    }
    for (const key of [
      'csv.command.loadSample',
      'csv.status.ready',
      'csv.status.title',
      'csv.menu.tableExportCsv',
      'csv.menu.tableExportDetail',
    ]) {
      expect(CSV_I18N_EN[key]).toBeUndefined();
      expect(CSV_I18N_ZH[key]).toBeUndefined();
    }
    expect(Object.isFrozen(CSV_I18N_EN)).toBe(true);
    expect(Object.isFrozen(CSV_I18N_ZH)).toBe(true);

    expect(host.facets.query(MenuFacet, NodeKind.None)).toHaveLength(2);
    expect(host.menuItems.size).toBe(2);
    const workbenchHost = ensureWorkbenchExtensionHost(host.rootCtx);
    const fileMenus = workbenchHost.getMenuItemsForLocation('menubar/file');
    expect(fileMenus.map((item) => item.id)).toEqual([
      'csv.menu.file.import',
      'csv.menu.file.export',
    ]);
    expect(fileMenus.map((item) => item.order)).toEqual([10, 20]);
    expect(fileMenus.map((item) => item.group)).toEqual([
      '3_import_export',
      '3_import_export',
    ]);
    expect(fileMenus.map((item) => item.icon)).toEqual([
      'upload',
      'download',
    ]);
    expect(fileMenus.map(resolveMenuLabel)).toEqual([
      'Import CSV…',
      'Export as CSV…',
    ]);
    expect(workbenchHost.getMenuItemsForLocation('table/toolbar')).toEqual([]);

    expect(host.facets.queryGlobal(EditorLanguageFacet).map((lang) => lang.id)).toEqual([
      'csv',
      'tsv',
    ]);
    expect(
      host.facets
        .queryGlobal(EditorLanguageFacet)
        .every((lang) => lang.monarchTokensProvider !== undefined),
    ).toBe(true);
    const exporters = host.facets.queryGlobal(TableExporterFacet);
    expect(exporters.map((exporter) => exporter.extension)).toEqual([
      '.csv',
      '.tsv',
    ]);
    expect(exporters.map((exporter) => exporter.order)).toEqual([10, 20]);
    expect(exporters.map((exporter) => exporter.mimeType)).toEqual([
      'text/csv',
      'text/tab-separated-values',
    ]);
    const csvStore = storeFromCsv('a,b\n1,2');
    const csvRoot = csvStore.reader.rootId;
    const csvRows = Array.from(csvStore.reader.childrenOf(csvRoot));
    const exportCtx = {
      reader: csvStore.reader,
      tableId: csvRoot,
      columns: [
        { key: 'a', title: 'a' },
        { key: 'b', title: 'b' },
      ],
      rowIds: csvRows,
    };
    expect(exporters[0]!.exportTable(exportCtx)).toBe('a,b\n1,2');
    expect(exporters[1]!.exportTable(exportCtx)).toBe('a\tb\n1\t2');
    expect(mounted.capabilities.editorLanguages).toBe(2);
    expect(mounted.capabilities.exporters).toBe(2);

    expect(host.statusItems.size).toBe(1);
    const statusItem = host.statusItems.get('csv.delimiter');
    expect(statusItem).toBeDefined();
    expect(statusItem).toMatchObject({
      id: 'csv.delimiter',
      align: 'right',
      order: 35,
      icon: 'table',
      text: 'CSV (,)',
      title: 'CSV Delimiter: Comma — Click to cycle',
      hue: 'cyan',
    });
    expect(typeof statusItem?.onClick).toBe('function');

    expect(mounted.capabilities).toEqual({
      codecs: 1,
      lenses: 0,
      commands: 3,
      panels: 0,
      statusItems: 1,
    });

    expect(host.i18n.t('csv.command.exportCsv')).toBe(
      CSV_I18N_EN['csv.command.exportCsv'],
    );
    expect(host.i18n.t('csv.command.importCsv')).toBe(
      CSV_I18N_EN['csv.command.importCsv'],
    );
    host.i18n.setLocale('zh-CN');
    expect(host.i18n.t('csv.command.importCsv')).toBe(
      CSV_I18N_ZH['csv.command.importCsv'],
    );
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV 分隔符：逗号 — 点击切换',
    );
    expect(fileMenus.map(resolveMenuLabel)).toEqual([
      '导入 CSV…',
      '导出为 CSV…',
    ]);
    host.i18n.setLocale('en-US');
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV Delimiter: Comma — Click to cycle',
    );

    mounted.dispose();
    expect(host.facets.query(CodecFacet, NodeKind.None)).toEqual([]);
    expect(host.facets.query(CommandFacet, NodeKind.None)).toEqual([]);
    expect(host.facets.query(MenuFacet, NodeKind.None)).toEqual([]);
    expect(host.menuItems.size).toBe(0);
    expect(workbenchHost.getMenuItemsForLocation('menubar/file')).toEqual([]);
    expect(workbenchHost.getMenuItemsForLocation('table/toolbar')).toEqual([]);
    expect(host.statusItems.size).toBe(0);
    expect(mounted.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 0,
      panels: 0,
      statusItems: 0,
    });
    host.i18n.setLocale('en-US');
    expect(host.i18n.t('csv.command.importCsv')).toBe('csv.command.importCsv');
    host.i18n.setLocale('zh-CN');
    expect(host.i18n.t('csv.command.importCsv')).toBe('csv.command.importCsv');
  });

  it('mounts without an i18n service and skips i18n registration cleanly', () => {
    const host = createHost({ provideI18n: false });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    expect(host.facets.query(CodecFacet, NodeKind.None)).toHaveLength(1);
    expect(host.facets.query(CommandFacet, NodeKind.None)).toHaveLength(3);
    expect(host.facets.query(MenuFacet, NodeKind.None)).toHaveLength(2);
    expect(host.menuItems.size).toBe(2);
    expect(host.statusItems.size).toBe(0);
    expect(
      resolveMenuLabel(
        getMenuItem(host.menuItems, 'csv.menu.file.import'),
      ),
    ).toBe('Import CSV…');
    mounted.dispose();
    expect(host.facets.query(CodecFacet, NodeKind.None)).toEqual([]);
    expect(host.facets.query(CommandFacet, NodeKind.None)).toEqual([]);
    expect(host.facets.query(MenuFacet, NodeKind.None)).toEqual([]);
    expect(host.menuItems.size).toBe(0);
  });
});

describe('commercial cleanup surface', () => {
  it('does not export SAMPLE_CSV_DATA and registers only the commercial commands and menus', () => {
    expect('SAMPLE_CSV_DATA' in csvPluginModule).toBe(false);
    const store = storeFromCsv(TEST_CSV_DATA);
    const host = createHost({ store });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    expect(
      host.facets
        .query(CommandFacet, NodeKind.None)
        .map((command) => command.id)
        .sort(),
    ).toEqual(['csv.exportCsv', 'csv.exportTsv', 'csv.importCsv']);
    expect(
      host.facets
        .query(MenuFacet, NodeKind.None)
        .map((item) => item.id)
        .sort(),
    ).toEqual(['csv.menu.file.export', 'csv.menu.file.import']);
    mounted.dispose();
  });
});

describe('csv.delimiter status bar item', () => {
  it('is hidden for non-CSV documents and cleanly reveals, cycles, syncs, localizes, and hides reactively', () => {
    const store = storeFromCsv(TEST_CSV_DATA);
    const { workbench, loadSpy, fileNameSignal, activeCodecSignal } =
      makeWorkbench(store);
    fileNameSignal.set('notes.json');
    activeCodecSignal.set('typetree.json.codec');
    const host = createHost({ workbench });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    expect(host.statusItems.has('csv.delimiter')).toBe(false);
    expect(host.facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);

    activeCodecSignal.set(csvCodecPlugin.id);
    fileNameSignal.set('metrics.csv');
    expect(host.statusItems.get('csv.delimiter')).toMatchObject({
      id: 'csv.delimiter',
      align: 'right',
      order: 35,
      icon: 'table',
      text: 'CSV (,)',
      title: 'CSV Delimiter: Comma — Click to cycle',
      hue: 'cyan',
    });

    const revBefore = store.rev;
    const sourceBefore = store.reader.rawText(store.reader.rootId);
    expect(loadSpy).not.toHaveBeenCalled();
    host.statusItems.get('csv.delimiter')?.onClick?.();
    expect(loadSpy).toHaveBeenCalledTimes(1);
    const [reparsedBytes, reparsedName, reparsedCodec] = loadSpy.mock.calls[0]!;
    expect(reparsedName).toBe('metrics.csv');
    expect(reparsedCodec).toBe(csvCodecPlugin.id);
    const reparsedText = decode(reparsedBytes);
    expect(reparsedText).toContain('\t');
    expect(parseCsvRows(reparsedText, '\t').headers).toEqual(
      parseCsvRows(TEST_CSV_DATA).headers,
    );
    expect(decode(csvCodecPlugin.serialize(store.reader))).toBe(reparsedText);
    expect(store.rev).toBe(revBefore);
    expect(store.reader.rawText(store.reader.rootId)).toBe(sourceBefore);
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('TSV (\\t)');
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV Delimiter: Tab — Click to cycle',
    );
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      'CSV delimiter changed to Tab',
    );

    host.statusItems.get('csv.delimiter')?.onClick?.();
    expect(loadSpy).toHaveBeenCalledTimes(2);
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('CSV (;)');
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV Delimiter: Semicolon — Click to cycle',
    );
    expect(host.notifySpy.mock.calls[1]?.[0]).toBe(
      'CSV delimiter changed to Semicolon',
    );

    host.statusItems.get('csv.delimiter')?.onClick?.();
    expect(loadSpy).toHaveBeenCalledTimes(3);
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('CSV (,)');
    expect(host.notifySpy.mock.calls[2]?.[0]).toBe(
      'CSV delimiter changed to Comma',
    );

    host.i18n.setLocale('zh-CN');
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV 分隔符：逗号 — 点击切换',
    );
    host.statusItems.get('csv.delimiter')?.onClick?.();
    expect(loadSpy).toHaveBeenCalledTimes(4);
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('TSV (\\t)');
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV 分隔符：制表符 — 点击切换',
    );
    expect(host.notifySpy.mock.calls[3]?.[0]).toBe(
      'CSV 分隔符已切换为 制表符',
    );
    host.i18n.setLocale('en-US');

    host.statusItems.get('csv.delimiter')?.onClick?.();
    expect(loadSpy).toHaveBeenCalledTimes(5);
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('CSV (;)');
    fileNameSignal.set('data.tsv');
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('TSV (\\t)');
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV Delimiter: Tab — Click to cycle',
    );

    fileNameSignal.set('metrics.csv');
    const loadCountBeforeImport = loadSpy.mock.calls.length;
    getCommand(host.facets, 'csv.importCsv').execute({
      ctx: host.rootCtx,
      args: { text: 'a;b\n1;2', fileName: 'metrics.csv' },
    });
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('CSV (;)');
    expect(host.statusItems.get('csv.delimiter')?.title).toBe(
      'CSV Delimiter: Semicolon — Click to cycle',
    );
    expect(loadSpy).toHaveBeenCalledTimes(loadCountBeforeImport + 1);
    expect(store.rev).toBe(revBefore);

    activeCodecSignal.set('typetree.json.codec');
    fileNameSignal.set('data.json');
    expect(host.statusItems.has('csv.delimiter')).toBe(false);
    expect(host.facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);
    expect(mounted.capabilities.statusItems).toBe(0);

    mounted.dispose();
    expect(host.statusItems.size).toBe(0);
  });
});

describe('csv.importCsv safety and localization', () => {
  it('never loads sample data on headless import, picker cancel, picker failure, or file read failure', async () => {
    const store = storeFromValue([1, 2]);
    const rootId = store.reader.rootId;
    const host = createHost({ store });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const importCommand = getCommand(host.facets, 'csv.importCsv');

    await importCommand.execute({ ctx: host.rootCtx });
    expect(store.rev).toBe(0);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      CSV_I18N_EN['csv.notify.pickerUnavailable'],
    );
    expect(host.notifySpy.mock.calls[0]?.[1]).toEqual({ hue: 'amber' });

    host.notifySpy.mockClear();
    host.i18n.setLocale('zh-CN');
    await importCommand.execute({ ctx: host.rootCtx });
    expect(store.rev).toBe(0);
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      CSV_I18N_ZH['csv.notify.pickerUnavailable'],
    );
    expect(host.notifySpy.mock.calls[0]?.[1]).toEqual({ hue: 'amber' });
    host.i18n.setLocale('en-US');
    host.notifySpy.mockClear();

    const abort = Object.assign(new Error('cancelled'), {
      name: 'AbortError',
    });
    vi.stubGlobal('window', {
      showOpenFilePicker: vi.fn(async () => {
        throw abort;
      }),
    });
    await expect(
      importCommand.execute({ ctx: host.rootCtx }),
    ).resolves.toBeUndefined();
    expect(store.rev).toBe(0);
    expect(host.notifySpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();

    vi.stubGlobal('window', {
      showOpenFilePicker: vi.fn(async () => {
        throw new Error('picker broken');
      }),
    });
    await importCommand.execute({ ctx: host.rootCtx });
    expect(store.rev).toBe(0);
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      CSV_I18N_EN['csv.notify.importFailed'],
    );
    expect(host.notifySpy.mock.calls[0]?.[1]).toEqual({ hue: 'red' });
    host.notifySpy.mockClear();
    vi.unstubAllGlobals();

    const failingInput = createFakeFileInput({
      action: 'change',
      readError: new Error('read failed'),
    });
    vi.stubGlobal('document', failingInput.documentStub);
    await importCommand.execute({ ctx: host.rootCtx });
    expect(store.rev).toBe(0);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(failingInput.removed).toHaveLength(1);
    expect(failingInput.getInput()?.onchange).toBeNull();
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      CSV_I18N_EN['csv.notify.importFailed'],
    );
    expect(host.notifySpy.mock.calls[0]?.[1]).toEqual({ hue: 'red' });

    host.notifySpy.mockClear();
    host.i18n.setLocale('zh-CN');
    const failingInputZh = createFakeFileInput({
      action: 'change',
      readError: new Error('read failed'),
    });
    vi.stubGlobal('document', failingInputZh.documentStub);
    await importCommand.execute({ ctx: host.rootCtx });
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      CSV_I18N_ZH['csv.notify.importFailed'],
    );
    host.i18n.setLocale('en-US');

    mounted.dispose();
  });

  it('localizes load and export notifications reactively in en-US and zh-CN', () => {
    const store = storeFromCsv('a,b\n1,2');
    const host = createHost({ store });
    const writeText = stubClipboard();
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    getCommand(host.facets, 'csv.importCsv').execute({
      ctx: host.rootCtx,
      args: { text: 'x,y\n3,4', fileName: 'two.csv' },
    });
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      'Loaded 1 rows × 2 columns from CSV',
    );
    host.notifySpy.mockClear();

    const csvText = serializeCsv(store.reader, { delimiter: ',' });
    const csvBytes = encode(csvText).byteLength;
    const csvRows = parseCsvRows(csvText, ',').rows.length;
    getCommand(host.facets, 'csv.exportCsv').execute({ ctx: host.rootCtx });
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      `Exported ${csvRows} rows (${csvBytes} bytes) as CSV`,
    );
    host.notifySpy.mockClear();

    const tsvText = serializeCsv(store.reader, { delimiter: '\t' });
    const tsvBytes = encode(tsvText).byteLength;
    const tsvRows = parseCsvRows(tsvText, '\t').rows.length;
    host.i18n.setLocale('zh-CN');
    getCommand(host.facets, 'csv.exportTsv').execute({ ctx: host.rootCtx });
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      `已导出 ${tsvRows} 行（${tsvBytes} 字节）为 TSV`,
    );
    host.notifySpy.mockClear();

    getCommand(host.facets, 'csv.importCsv').execute({
      ctx: host.rootCtx,
      args: { text: 'x,y\n3,4', fileName: 'two.csv' },
    });
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      '已从 CSV 加载 1 行 × 2 列',
    );
    expect(writeText).toHaveBeenCalledTimes(2);

    host.i18n.setLocale('en-US');
    host.notifySpy.mockClear();
    getCommand(host.facets, 'csv.exportCsv').execute({ ctx: host.rootCtx });
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      `Exported ${csvRows} rows (${csvBytes} bytes) as CSV`,
    );

    mounted.dispose();
  });
});

describe('csv.exportCsv and csv.exportTsv commands', () => {
  it('copies CSV/TSV to clipboard and notifies exact row and UTF-8 byte counts', () => {
    const store = storeFromCsv(TEST_CSV_DATA);
    const host = createHost({ store });
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    const exportCsvCommand = getCommand(host.facets, 'csv.exportCsv');
    exportCsvCommand.execute({ ctx: host.rootCtx });
    const expectedCsv = serializeCsv(store.reader, { delimiter: ',' });
    const expectedCsvBytes = encode(expectedCsv).byteLength;
    const expectedCsvRows = parseCsvRows(expectedCsv, ',').rows.length;
    expect(expectedCsvRows).toBe(12);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toBe(expectedCsv);
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    const csvMessage = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(csvMessage).toContain('CSV');
    expect(csvMessage.match(/Exported (\d+) rows/)?.at(1)).toBe('12');
    expect(csvMessage.match(/\((\d+) bytes\)/)?.at(1)).toBe(
      String(expectedCsvBytes),
    );

    host.notifySpy.mockClear();
    writeText.mockClear();
    const exportTsvCommand = getCommand(host.facets, 'csv.exportTsv');
    exportTsvCommand.execute({ ctx: host.rootCtx });
    const expectedTsv = serializeCsv(store.reader, { delimiter: '\t' });
    const expectedTsvBytes = encode(expectedTsv).byteLength;
    const expectedTsvRows = parseCsvRows(expectedTsv, '\t').rows.length;
    expect(expectedTsvRows).toBe(12);
    expect(expectedTsv).toContain('\t');
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toBe(expectedTsv);
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    const tsvMessage = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(tsvMessage).toContain('TSV');
    expect(tsvMessage.match(/Exported (\d+) rows/)?.at(1)).toBe('12');
    expect(tsvMessage.match(/\((\d+) bytes\)/)?.at(1)).toBe(
      String(expectedTsvBytes),
    );

    mounted.dispose();
  });

  it('uses WorkbenchService store and counts multi-byte UTF-8 bytes accurately', () => {
    const csv =
      '名称,备注\n北京,"你好,世界"\n上海,"🚀 emoji"\n';
    const store = storeFromCsv(csv);
    const { workbench } = makeWorkbench(store);
    const host = createHost({ workbench });
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    const exportCsvCommand = getCommand(host.facets, 'csv.exportCsv');
    exportCsvCommand.execute({ ctx: host.rootCtx });
    const expected = serializeCsv(store.reader, { delimiter: ',' });
    const expectedBytes = encode(expected).byteLength;
    expect(writeText.mock.calls[0]?.[0]).toBe(expected);
    const message = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(message.match(/Exported (\d+) rows/)?.at(1)).toBe('2');
    expect(message.match(/\((\d+) bytes\)/)?.at(1)).toBe(
      String(expectedBytes),
    );
    expect(expectedBytes).toBeGreaterThan(expected.length);

    mounted.dispose();
  });

  it('ignores clipboard rejection and missing clipboard safely', async () => {
    const store = storeFromCsv(TEST_CSV_DATA);
    const host = createHost({ store });
    const rejectingWrite = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValue(new Error('permission denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText: rejectingWrite } });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    const exportCsvCommand = getCommand(host.facets, 'csv.exportCsv');
    expect(() => exportCsvCommand.execute({ ctx: host.rootCtx })).not.toThrow();
    await Promise.resolve();
    expect(rejectingWrite).toHaveBeenCalledTimes(1);
    expect(host.notifySpy).toHaveBeenCalledTimes(1);

    host.notifySpy.mockClear();
    vi.stubGlobal('navigator', {});
    expect(() => exportCsvCommand.execute({ ctx: host.rootCtx })).not.toThrow();
    expect(host.notifySpy).toHaveBeenCalledTimes(1);

    mounted.dispose();
  });
});

interface FakeInputFile {
  readonly name: string;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

interface FakeInputElement {
  type: string;
  accept: string;
  style: { display: string };
  files: readonly FakeInputFile[] | null;
  parentNode: { removeChild(node: unknown): void } | null;
  onchange: (() => void) | null;
  oncancel: (() => void) | null;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  click(): void;
}

function createFakeFileInput(options: {
  readonly action: 'change' | 'cancel';
  readonly bytes?: Uint8Array;
  readonly fileName?: string;
  readonly readError?: Error;
}) {
  const listeners = new Map<string, Set<() => void>>();
  const appended: unknown[] = [];
  const removed: unknown[] = [];
  const bytes = options.bytes ?? new Uint8Array(0);
  const file: FakeInputFile = {
    name: options.fileName ?? 'input.csv',
    arrayBuffer: () =>
      options.readError !== undefined
        ? Promise.reject(options.readError)
        : Promise.resolve(bytes.buffer as ArrayBuffer),
  };
  const body = {
    appendChild(node: unknown): void {
      appended.push(node);
      (node as FakeInputElement).parentNode = body;
    },
    removeChild(node: unknown): void {
      removed.push(node);
      (node as FakeInputElement).parentNode = null;
    },
  };
  let created: FakeInputElement | undefined;
  const documentStub = {
    body,
    createElement(tag: string): FakeInputElement {
      if (tag !== 'input') throw new Error(`Unexpected tag ${tag}`);
      const input: FakeInputElement = {
        type: '',
        accept: '',
        style: { display: '' },
        files: null,
        parentNode: null,
        onchange: null,
        oncancel: null,
        addEventListener(type, listener) {
          let bucket = listeners.get(type);
          if (bucket === undefined) {
            bucket = new Set();
            listeners.set(type, bucket);
          }
          bucket.add(listener);
        },
        removeEventListener(type, listener) {
          listeners.get(type)?.delete(listener);
        },
        click() {
          if (options.action === 'cancel') {
            input.oncancel?.();
            for (const listener of [...(listeners.get('cancel') ?? [])]) {
              listener();
            }
            return;
          }
          input.files = [file];
          input.onchange?.();
          for (const listener of [...(listeners.get('change') ?? [])]) {
            listener();
          }
        },
      };
      created = input;
      return input;
    },
  };
  return {
    documentStub,
    listeners,
    appended,
    removed,
    getInput: () => created,
  };
}

describe('csv.importCsv command and file import menu', () => {
  it('imports programmatic text and bytes into workbench and standalone stores', () => {
    const workbenchStore = new DocStore();
    const { workbench, loadSpy, setViewMode } = makeWorkbench(workbenchStore);
    const host = createHost({ workbench });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    const text = 'service,requests\napi,10\nweb,20';
    getCommand(host.facets, 'csv.importCsv').execute({
      ctx: host.rootCtx,
      args: { text, fileName: 'metrics.csv' },
    });
    expect(loadSpy).toHaveBeenCalledTimes(1);
    const [textBytes, textName, textCodecId] = loadSpy.mock.calls[0]!;
    expect(decode(textBytes)).toBe(text);
    expect(textName).toBe('metrics.csv');
    expect(textCodecId).toBe('typetree.csv.codec');
    expect(setViewMode).toHaveBeenCalledWith('table');
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    const textMessage = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(textMessage).toContain('2 rows');
    expect(textMessage).toContain('2 columns');

    host.notifySpy.mockClear();
    loadSpy.mockClear();
    setViewMode.mockClear();
    const importMenu = getMenuItem(host.menuItems, 'csv.menu.file.import');
    expect(resolveMenuLabel(importMenu)).toBe('Import CSV…');
    const rawBytes = new Uint8Array(encode(text));
    const result = importMenu.run?.({
      args: { bytes: rawBytes, fileName: 'bytes.csv' },
    });
    expect(result).toBeUndefined();
    expect(loadSpy).toHaveBeenCalledTimes(1);
    const [byteBytes, byteName, byteCodecId] = loadSpy.mock.calls[0]!;
    expect(byteBytes).toBe(rawBytes);
    expect(byteName).toBe('bytes.csv');
    expect(byteCodecId).toBe('typetree.csv.codec');
    expect(setViewMode).toHaveBeenCalledWith('table');
    mounted.dispose();

    const store = storeFromValue([1, 2]);
    const rootId = store.reader.rootId;
    const standaloneHost = createHost();
    const standaloneMounted = createCsvPluginExtension().mount(
      standaloneHost.rootCtx,
    );
    const csvBytes = encode('name,age\nAda,36\nBob,41');
    getCommand(standaloneHost.facets, 'csv.importCsv').execute({
      ctx: standaloneHost.rootCtx,
      store,
      args: { bytes: csvBytes, fileName: 'people.csv' },
    });
    expect(store.rev).toBe(1);
    expect(store.reader.childCount(rootId)).toBe(2);
    const rowIds = Array.from(store.reader.childrenOf(rootId));
    const firstPairs = mappingPairs(store.reader, rowIds[0]!);
    expect(firstPairs.map((pair) => pair.key)).toEqual(['name', 'age']);
    expect(store.reader.rawText(firstPairs[1]!.valueId)).toBe('36');
    const importMessage = standaloneHost.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(importMessage).toContain('2 rows');
    expect(importMessage).toContain('2 columns');

    expect(store.history.undo()).toBe(true);
    expect(store.rev).toBe(2);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(
      Array.from(store.reader.childrenOf(rootId)).map((id) =>
        store.reader.rawText(id),
      ),
    ).toEqual(['1', '2']);
    expect(store.history.redo()).toBe(true);
    expect(store.rev).toBe(3);
    expect(store.reader.kind(Array.from(store.reader.childrenOf(rootId))[0]!)).toBe(
      NodeKind.Mapping,
    );

    standaloneHost.notifySpy.mockClear();
    const standaloneMenu = getMenuItem(
      standaloneHost.menuItems,
      'csv.menu.file.import',
    );
    standaloneMenu.run?.({
      store,
      text: 'x,y\n7,8',
      fileName: 'direct.tsv',
      delimiter: '\t',
    });
    expect(store.rev).toBe(4);
    const updatedRows = Array.from(store.reader.childrenOf(rootId));
    expect(updatedRows).toHaveLength(1);
    expect(
      mappingPairs(store.reader, updatedRows[0]!).map((pair) => pair.key),
    ).toEqual(['x,y']);
    expect(standaloneHost.notifySpy).toHaveBeenCalledTimes(1);
    standaloneMounted.dispose();
  });

  it('imports via showOpenFilePicker and cancels cleanly on AbortError or empty selection', async () => {
    const workbenchStore = new DocStore();
    const { workbench, loadSpy, setViewMode } = makeWorkbench(workbenchStore);
    const host = createHost({ workbench });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const menu = getMenuItem(host.menuItems, 'csv.menu.file.import');
    const bytes = encode('id,label\n1,alpha\n2,beta');
    const picker = vi.fn<
      () => Promise<
        readonly {
          readonly name: string;
          getFile: () => Promise<{
            readonly name: string;
            arrayBuffer: () => Promise<ArrayBuffer>;
          }>;
        }[]
      >
    >(async () => [
      {
        name: 'picked.csv',
        getFile: async () => ({
          name: 'picked.csv',
          arrayBuffer: async () => bytes.buffer as ArrayBuffer,
        }),
      },
    ]);
    vi.stubGlobal('window', { showOpenFilePicker: picker });

    await menu.run?.();
    expect(picker).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    const [pickedBytes, pickedName, pickedCodec] = loadSpy.mock.calls[0]!;
    expect(decode(pickedBytes)).toBe('id,label\n1,alpha\n2,beta');
    expect(pickedName).toBe('picked.csv');
    expect(pickedCodec).toBe('typetree.csv.codec');
    expect(setViewMode).toHaveBeenCalledWith('table');
    expect(host.notifySpy).toHaveBeenCalledTimes(1);

    loadSpy.mockClear();
    host.notifySpy.mockClear();
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    picker.mockRejectedValueOnce(abort);
    await expect(menu.run?.()).resolves.toBeUndefined();
    expect(loadSpy).not.toHaveBeenCalled();
    expect(host.notifySpy).not.toHaveBeenCalled();

    picker.mockResolvedValueOnce([]);
    await expect(menu.run?.()).resolves.toBeUndefined();
    expect(loadSpy).not.toHaveBeenCalled();
    expect(host.notifySpy).not.toHaveBeenCalled();
    mounted.dispose();
  });

  it('falls back to hidden file input on non-abort picker failure and cleans up', async () => {
    const store = storeFromValue([1, 2]);
    const rootId = store.reader.rootId;
    const host = createHost({ store });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const menu = getMenuItem(host.menuItems, 'csv.menu.file.import');
    const bytes = encode('a,b\n1,2\n3,4');
    const fakeInput = createFakeFileInput({
      action: 'change',
      bytes,
      fileName: 'fallback.csv',
    });
    vi.stubGlobal('window', {
      showOpenFilePicker: vi.fn(async () => {
        throw new Error('picker unavailable');
      }),
    });
    vi.stubGlobal('document', fakeInput.documentStub);

    await menu.run?.();
    expect(store.rev).toBe(1);
    expect(store.reader.childCount(rootId)).toBe(2);
    expect(fakeInput.appended).toHaveLength(1);
    expect(fakeInput.removed).toHaveLength(1);
    expect(fakeInput.getInput()?.onchange).toBeNull();
    expect(fakeInput.getInput()?.oncancel).toBeNull();
    expect(fakeInput.listeners.get('change')?.size ?? 0).toBe(0);
    expect(fakeInput.listeners.get('cancel')?.size ?? 0).toBe(0);
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    const message = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(message).toContain('2 rows');
    mounted.dispose();
  });

  it('cleans up hidden input on cancel without importing and never falls back to sample data headlessly', async () => {
    const store = storeFromValue([1, 2]);
    const host = createHost({ store });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const menu = getMenuItem(host.menuItems, 'csv.menu.file.import');
    const fakeInput = createFakeFileInput({ action: 'cancel' });
    vi.stubGlobal('document', fakeInput.documentStub);

    await menu.run?.();
    expect(store.rev).toBe(0);
    expect(store.reader.childCount(store.reader.rootId)).toBe(2);
    expect(fakeInput.removed).toHaveLength(1);
    expect(fakeInput.getInput()?.onchange).toBeNull();
    expect(fakeInput.getInput()?.oncancel).toBeNull();
    expect(host.notifySpy).not.toHaveBeenCalled();
    mounted.dispose();

    const workbenchStore = new DocStore();
    const { workbench, loadSpy, setViewMode } = makeWorkbench(workbenchStore);
    const headlessHost = createHost({ workbench });
    const headlessMounted = createCsvPluginExtension().mount(
      headlessHost.rootCtx,
    );
    vi.unstubAllGlobals();
    await getMenuItem(headlessHost.menuItems, 'csv.menu.file.import').run?.();
    expect(loadSpy).not.toHaveBeenCalled();
    expect(setViewMode).not.toHaveBeenCalled();
    expect(headlessHost.notifySpy).toHaveBeenCalledTimes(1);
    expect(headlessHost.notifySpy.mock.calls[0]?.[0]).toBe(
      CSV_I18N_EN['csv.notify.pickerUnavailable'],
    );
    expect(headlessHost.notifySpy.mock.calls[0]?.[1]).toEqual({ hue: 'amber' });
    headlessMounted.dispose();
  });
});

describe('csv file export', () => {
  it('menubar/file export copies CSV, notifies, and downloads with workbench file stem', () => {
    const store = storeFromCsv(TEST_CSV_DATA);
    const { workbench, fileNameSignal } = makeWorkbench(store);
    fileNameSignal.set('reports/metrics.json');
    const host = createHost({ workbench });
    const writeText = stubClipboard();
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    const anchors: Array<{
      href: string;
      download: string;
      style: { display: string };
      parentNode: { removeChild(node: unknown): void } | null;
      click: ReturnType<typeof vi.fn>;
    }> = [];
    const appended: unknown[] = [];
    const removed: unknown[] = [];
    const body = {
      appendChild(node: unknown): void {
        appended.push(node);
        const anchor = node as (typeof anchors)[number];
        anchor.parentNode = body;
      },
      removeChild(node: unknown): void {
        removed.push(node);
        const anchor = node as (typeof anchors)[number];
        anchor.parentNode = null;
      },
    };
    const documentStub = {
      body,
      createElement(tag: string) {
        if (tag !== 'a') throw new Error(`Unexpected tag ${tag}`);
        const anchor = {
          href: '',
          download: '',
          style: { display: '' },
          parentNode: null as { removeChild(node: unknown): void } | null,
          click: vi.fn(),
        };
        anchors.push(anchor);
        return anchor;
      },
    };
    const createdBlobs: Blob[] = [];
    const createObjectURL = vi.fn<(value: Blob) => string>((value) => {
      createdBlobs.push(value);
      return 'blob:mock-download';
    });
    const revokeObjectURL = vi.fn<(url: string) => void>();
    vi.stubGlobal('document', documentStub);
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const exportMenu = getMenuItem(host.menuItems, 'csv.menu.file.export');
    expect(resolveMenuLabel(exportMenu)).toBe('Export as CSV…');
    exportMenu.run?.();

    const expected = serializeCsv(store.reader, { delimiter: ',' });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toBe(expected);
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      `Exported 12 rows (${encode(expected).byteLength} bytes) as CSV`,
    );
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createdBlobs[0]).toBeInstanceOf(Blob);
    expect(createdBlobs[0]?.type).toBe('text/csv');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.href).toBe('blob:mock-download');
    expect(anchors[0]?.download).toBe('metrics.csv');
    expect(anchors[0]?.click).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(1);
    expect(removed).toHaveLength(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-download');
    mounted.dispose();
  });
});

describe('multi-tab CSV delimiter isolation', () => {
  it('preserves independent delimiters when serializing simultaneous .tsv and semicolon .csv documents', () => {
    const tsvParsed = csvCodecPlugin.parse(encode('name\tage\nAda\t36'), {
      delimiter: '\t',
    });
    const csvParsed = csvCodecPlugin.parse(encode('name;city\nAda;Paris'), {
      delimiter: ';',
    });
    const tsvStore = DocStore.fromTape(
      tsvParsed.tape,
      tsvParsed.rootId,
      tsvParsed.sourceBytes,
      tsvParsed.keys,
      undefined,
      undefined,
      tsvParsed.auxBytes,
    );
    const semicolonStore = DocStore.fromTape(
      csvParsed.tape,
      csvParsed.rootId,
      csvParsed.sourceBytes,
      csvParsed.keys,
      undefined,
      undefined,
      csvParsed.auxBytes,
    );
    const tsvReader = tsvStore.reader;
    const semicolonReader = semicolonStore.reader;

    expect(csvPluginModule.getCsvDelimiterForReader(tsvReader)).toBe('\t');
    expect(csvPluginModule.getCsvDelimiterForReader(semicolonReader)).toBe(';');
    expect(decode(csvCodecPlugin.serialize(tsvReader))).toBe(
      'name\tage\nAda\t36',
    );
    expect(decode(csvCodecPlugin.serialize(semicolonReader))).toBe(
      'name;city\nAda;Paris',
    );

    const { workbench, storeSignal, fileNameSignal, activeCodecSignal } =
      makeWorkbench(tsvStore);
    fileNameSignal.set('table.tsv');
    activeCodecSignal.set(csvCodecPlugin.id);
    const host = createHost({ workbench });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('TSV (\\t)');

    storeSignal.set(semicolonStore);
    fileNameSignal.set('finance.csv');
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('CSV (;)');

    expect(decode(csvCodecPlugin.serialize(tsvReader))).toBe(
      'name\tage\nAda\t36',
    );
    expect(decode(csvCodecPlugin.serialize(semicolonReader))).toBe(
      'name;city\nAda;Paris',
    );
    expect(csvPluginModule.getCsvDelimiterForReader(tsvReader)).toBe('\t');
    expect(csvPluginModule.getCsvDelimiterForReader(semicolonReader)).toBe(';');

    storeSignal.set(tsvStore);
    fileNameSignal.set('table.tsv');
    expect(host.statusItems.get('csv.delimiter')?.text).toBe('TSV (\\t)');
    expect(decode(csvCodecPlugin.serialize(semicolonReader))).toBe(
      'name;city\nAda;Paris',
    );
    mounted.dispose();
  });

  it('TableExporterFacet honors ctx.tableId, subset/reordered columns, $key, and filtered rowIds', () => {
    const store = storeFromValue({
      services: {
        us: { name: 'Gateway', latency: 12, region: 'us-east' },
        eu: { name: 'Edge', latency: 34, region: 'eu-west' },
      },
      unrelated: [1, 2, 3],
    });
    const host = createHost({ store });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const exporters = host.facets.queryGlobal(TableExporterFacet);
    const csvExporter = exporters.find((e) => e.id === 'typetree.tableExporter.csv');
    const tsvExporter = exporters.find((e) => e.id === 'typetree.tableExporter.tsv');
    expect(csvExporter).toBeDefined();
    expect(tsvExporter).toBeDefined();

    const rootPairs = mappingPairs(store.reader, store.reader.rootId);
    const servicesId = rootPairs.find((p) => p.key === 'services')!.valueId;
    const serviceRows = mappingPairs(store.reader, servicesId);
    const euRowId = serviceRows.find((p) => p.key === 'eu')!.valueId;

    const csvOut = csvExporter!.exportTable({
      reader: store.reader,
      tableId: servicesId,
      columns: [
        { key: '$key', title: 'Key' },
        { key: 'latency', title: 'Latency' },
        { key: 'name', title: 'Service' },
      ],
      rowIds: [euRowId],
    });
    expect(csvOut).toBe('Key,Latency,Service\neu,34,Edge');

    const tsvOut = tsvExporter!.exportTable({
      reader: store.reader,
      tableId: servicesId,
      columns: [
        { key: '$key', title: 'Key' },
        { key: 'region', title: 'Region' },
      ],
      rowIds: serviceRows.map((p) => p.valueId),
    });
    expect(tsvOut).toBe('Key\tRegion\nus\tus-east\neu\teu-west');

    mounted.dispose();
  });
});

describe('serializeTableToCsv flattened and synthetic columns', () => {
  it('exports flattened nested columns via callbacks and via dotted-path fallback', () => {
    const store = storeFromValue({
      users: [
        {
          id: 1,
          name: 'Alice',
          meta: { role: 'admin', score: 98 },
        },
        {
          id: 2,
          name: 'Bob',
          meta: { role: 'editor', score: 87 },
        },
      ],
    });
    const reader = store.reader;
    const usersId = mappingPairs(reader, reader.rootId).find(
      (pair) => pair.key === 'users',
    )!.valueId;
    const rowIds: NodeId[] = [];
    for (const child of reader.childrenOf(usersId)) rowIds.push(child);
    const columns = [
      { key: 'id', title: 'id' },
      { key: 'name', title: 'name' },
      { key: 'meta.role', title: 'meta.role' },
      { key: 'meta.score', title: 'meta.score' },
    ];
    const resolveDotted = (
      rowId: NodeId,
      colKey: string,
    ): NodeId | undefined => {
      let current = rowId;
      for (const segment of colKey.split('.')) {
        if (reader.kind(current) !== NodeKind.Mapping) return undefined;
        const pair = mappingPairs(reader, current).find(
          (entry) => entry.key === segment,
        );
        if (pair === undefined) return undefined;
        current = pair.valueId;
      }
      return current;
    };
    const expected =
      'id,name,meta.role,meta.score\n1,Alice,admin,98\n2,Bob,editor,87';

    const withCallback = serializeTableToCsv(
      reader,
      usersId,
      columns,
      rowIds,
      { getCellNodeId: resolveDotted },
    );
    expect(withCallback).toBe(expected);

    const fallback = serializeTableToCsv(reader, usersId, columns, rowIds);
    expect(fallback).toBe(expected);
  });

  it('exports flat-object synthetic $key, $type, $value cells via getCellNodeId and getCellText', () => {
    const store = storeFromValue({
      host: 'localhost',
      port: 8080,
      tls: true,
    });
    const reader = store.reader;
    const pairs = mappingPairs(reader, reader.rootId);
    const keyByRow = new Map<NodeId, NodeId>();
    for (const pair of pairs) keyByRow.set(pair.valueId, pair.keyId);
    const rowIds = pairs.map((pair) => pair.valueId);
    const columns = [
      { key: '$key', title: 'Key' },
      { key: '$type', title: 'Type' },
      { key: '$value', title: 'Value' },
    ];
    const out = serializeTableToCsv(reader, reader.rootId, columns, rowIds, {
      getCellNodeId: (rowId, colKey) => {
        if (colKey === '$key') return keyByRow.get(rowId);
        if (colKey === '$value') return rowId;
        return undefined;
      },
      getCellText: (rowId, colKey) => {
        if (colKey !== '$type') return '';
        if (reader.kind(rowId) !== NodeKind.Scalar) return '';
        switch (reader.subKind(rowId)) {
          case ScalarSubKind.String:
            return 'string';
          case ScalarSubKind.Number:
          case ScalarSubKind.BigInt:
            return 'number';
          case ScalarSubKind.BoolTrue:
          case ScalarSubKind.BoolFalse:
            return 'boolean';
          case ScalarSubKind.Null:
            return 'null';
          default:
            return '';
        }
      },
    });
    expect(out).toBe(
      'Key,Type,Value\nhost,string,localhost\nport,number,8080\ntls,boolean,true',
    );
  });
});
