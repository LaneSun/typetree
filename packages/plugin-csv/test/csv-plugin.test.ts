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
  FacetRegistryKey,
  I18nRegistryKey,
  MenuFacet,
  UiShellHostKey,
  WorkbenchServiceKey,
  ensureWorkbenchExtensionHost,
  type CommandContext,
  type CommandDefinition,
  type ExtensionMenuItemDescriptor,
  type ExtensionNotifyOptions,
  type ExtensionStatusBarItem,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import csvPluginDefault, {
  CSV_I18N_EN,
  CSV_I18N_ZH,
  SAMPLE_CSV_DATA,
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
} from '../src/index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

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

function resolveMenuDetail(
  item: ExtensionMenuItemDescriptor,
): string | undefined {
  if (item.detail === undefined) return undefined;
  return typeof item.detail === 'function' ? item.detail() : item.detail;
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
    fileNameSignal,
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
  it('builds exact UTF-8 byte spans in canonical sourceBytes for multibyte text', () => {
    const text =
      '名称,备注,数量,启用\n' +
      '北京,"你好,世界 🚀",12,true\n' +
      '上海,"""引号"" 与\n换行",-3.5,false\n';
    const bytes = encode(text);
    const parsed = csvCodecPlugin.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const reader = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    ).reader;

    expect(reader.kind(parsed.rootId)).toBe(NodeKind.Sequence);
    expect(reader.spanStart(parsed.rootId)).toBe(0);
    expect(reader.spanEnd(parsed.rootId)).toBe(parsed.sourceBytes.byteLength);
    expect(JSON.parse(decode(parsed.sourceBytes))).toEqual([
      { 名称: '北京', 备注: '你好,世界 🚀', 数量: 12, 启用: true },
      { 名称: '上海', 备注: '"引号" 与\n换行', 数量: -3.5, 启用: false },
    ]);

    const rows = Array.from(reader.childrenOf(parsed.rootId));
    expect(rows).toHaveLength(2);
    for (let r = 0; r < rows.length; r += 1) {
      const rowId = rows[r]!;
      expect(reader.kind(rowId)).toBe(NodeKind.Mapping);
      const rowSlice = decode(
        parsed.sourceBytes.subarray(
          reader.spanStart(rowId),
          reader.spanEnd(rowId),
        ),
      );
      expect(rowSlice.startsWith('{')).toBe(true);
      expect(rowSlice.endsWith('}')).toBe(true);
      const pairs = mappingPairs(reader, rowId);
      expect(pairs.map((p) => p.key)).toEqual([
        '名称',
        '备注',
        '数量',
        '启用',
      ]);
      for (const pair of pairs) {
        expect((reader.flags(pair.keyId) & FLAG_IS_KEY) !== 0).toBe(true);
        const keySlice = decode(
          parsed.sourceBytes.subarray(
            reader.spanStart(pair.keyId),
            reader.spanEnd(pair.keyId),
          ),
        );
        expect(keySlice).toBe(JSON.stringify(pair.key));
        expect(reader.keyOf(pair.keyId)).toBe(pair.key);
        expect(reader.rawText(pair.keyId)).toBe(JSON.stringify(pair.key));
        expect(reader.spanStart(pair.valueId)).toBeGreaterThanOrEqual(
          reader.spanEnd(pair.keyId),
        );
        expect(reader.spanEnd(pair.valueId)).toBeLessThanOrEqual(
          reader.spanEnd(rowId),
        );
        expect(reader.rawText(pair.valueId)).toBe(
          decode(
            parsed.sourceBytes.subarray(
              reader.spanStart(pair.valueId),
              reader.spanEnd(pair.valueId),
            ),
          ),
        );
      }
      const notePair = pairs[1]!;
      expect(reader.rawText(notePair.valueId)).toBe(
        r === 0 ? '"你好,世界 🚀"' : JSON.stringify('"引号" 与\n换行'),
      );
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

describe('SAMPLE_CSV_DATA', () => {
  it('parses cleanly with 12 rows and 9 columns', () => {
    const parsed = parseCsvRows(SAMPLE_CSV_DATA);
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
    const parsed = parseCsvRows(SAMPLE_CSV_DATA);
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
    expect(SAMPLE_CSV_DATA).toContain('""fast path""');

    const parsedBytes = encode(SAMPLE_CSV_DATA);
    const tape = csvCodecPlugin.parse(parsedBytes);
    expect(tape.diagnostics).toEqual([]);
    const reader = DocStore.fromTape(
      tape.tape,
      tape.rootId,
      tape.sourceBytes,
      tape.keys,
    ).reader;
    const rowIds = Array.from(reader.childrenOf(tape.rootId));
    expect(rowIds).toHaveLength(12);
    const firstPairs = mappingPairs(reader, rowIds[0]!);
    expect(firstPairs.map((p) => p.key)).toEqual(
      parseCsvRows(SAMPLE_CSV_DATA).headers,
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
    expect(roundTrip.headers).toEqual(parseCsvRows(SAMPLE_CSV_DATA).headers);
    expect(roundTrip.rows).toEqual(parseCsvRows(SAMPLE_CSV_DATA).rows);
    expect(roundTrip.diagnostics).toEqual([]);
  });
});

describe('createCsvPluginExtension lifecycle', () => {
  it('mounts codec, commands, status item, and i18n then disposes with zero leaks', () => {
    const host = createHost();
    const extension = createCsvPluginExtension();
    expect(extension.id).toBe('@typetree/plugin-csv');
    expect(extension.version).toBe('2.0.0-alpha.0');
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
      'csv.loadSample',
    ]);
    const titles = new Map(
      commands.map((cmd) => [cmd.id, `${cmd.titleKey}|${cmd.category}`]),
    );
    expect(titles.get('csv.loadSample')).toBe(
      'csv.command.loadSample|CSV',
    );
    expect(titles.get('csv.exportCsv')).toBe('csv.command.exportCsv|CSV');
    expect(titles.get('csv.exportTsv')).toBe('csv.command.exportTsv|CSV');
    expect(titles.get('csv.importCsv')).toBe('csv.command.importCsv|CSV');

    for (const key of [
      'csv.command.importCsv',
      'csv.menu.importCsv',
      'csv.menu.exportCsv',
      'csv.menu.tableExportCsv',
      'csv.menu.tableExportDetail',
    ]) {
      expect(CSV_I18N_EN[key]).toBeDefined();
      expect(CSV_I18N_ZH[key]).toBeDefined();
    }

    expect(host.facets.query(MenuFacet, NodeKind.None)).toHaveLength(3);
    expect(host.menuItems.size).toBe(3);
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

    const tableMenus = workbenchHost.getMenuItemsForLocation('table/toolbar');
    expect(tableMenus.map((item) => item.id)).toEqual([
      'csv.menu.table.exportCsv',
    ]);
    expect(tableMenus[0]).toMatchObject({
      id: 'csv.menu.table.exportCsv',
      location: 'table/toolbar',
      group: '2_plugin_export',
      order: 10,
      icon: 'table',
    });
    expect(resolveMenuLabel(tableMenus[0]!)).toBe('CSV · Plugin (.csv)');
    expect(resolveMenuDetail(tableMenus[0]!)).toBe(
      'RFC 4180 · plugin',
    );

    expect(host.statusItems.size).toBe(1);
    const statusItem = host.statusItems.get('csv.delimiter');
    expect(statusItem).toBeDefined();
    expect(statusItem).toMatchObject({
      id: 'csv.delimiter',
      align: 'right',
      order: 35,
      icon: 'table',
      text: 'CSV · Ready',
      title: 'CSV: Load Sample Metrics Table',
      hue: 'cyan',
    });
    expect(typeof statusItem?.onClick).toBe('function');

    expect(mounted.capabilities).toEqual({
      codecs: 1,
      lenses: 0,
      commands: 4,
      panels: 0,
      statusItems: 1,
    });

    expect(host.i18n.t('csv.command.loadSample')).toBe('Load Sample Metrics Table');
    expect(host.i18n.t('csv.command.exportCsv')).toBe(
      CSV_I18N_EN['csv.command.exportCsv'],
    );
    expect(host.i18n.t('csv.command.importCsv')).toBe(
      CSV_I18N_EN['csv.command.importCsv'],
    );
    host.i18n.setLocale('zh-CN');
    expect(host.i18n.t('csv.command.loadSample')).toBe(
      CSV_I18N_ZH['csv.command.loadSample'],
    );
    expect(host.i18n.t('csv.command.importCsv')).toBe(
      CSV_I18N_ZH['csv.command.importCsv'],
    );
    expect(host.i18n.t('csv.status.ready')).toBe(CSV_I18N_ZH['csv.status.ready']);
    expect(fileMenus.map(resolveMenuLabel)).toEqual([
      '导入 CSV…',
      '导出为 CSV…',
    ]);
    expect(resolveMenuLabel(tableMenus[0]!)).toBe('CSV · 插件 (.csv)');
    expect(resolveMenuDetail(tableMenus[0]!)).toBe(
      'RFC 4180 · 插件',
    );
    host.i18n.setLocale('en-US');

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
    expect(host.i18n.t('csv.command.loadSample')).toBe('csv.command.loadSample');
    host.i18n.setLocale('zh-CN');
    expect(host.i18n.t('csv.command.loadSample')).toBe('csv.command.loadSample');
  });

  it('mounts without an i18n service and skips i18n registration cleanly', () => {
    const host = createHost({ provideI18n: false });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    expect(host.facets.query(CodecFacet, NodeKind.None)).toHaveLength(1);
    expect(host.facets.query(CommandFacet, NodeKind.None)).toHaveLength(4);
    expect(host.facets.query(MenuFacet, NodeKind.None)).toHaveLength(3);
    expect(host.menuItems.size).toBe(3);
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

describe('csv.loadSample command', () => {
  it('loads through WorkbenchServiceKey and status bar click', () => {
    const workbenchStore = new DocStore();
    const { workbench, loadSpy, setViewMode } = makeWorkbench(workbenchStore);
    const host = createHost({ workbench });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);

    const command = getCommand(host.facets, 'csv.loadSample');
    command.execute({ ctx: host.rootCtx });

    expect(loadSpy).toHaveBeenCalledTimes(1);
    const [bytes, fileName, codecId] = loadSpy.mock.calls[0]!;
    expect(Array.from(bytes)).toEqual(Array.from(encode(SAMPLE_CSV_DATA)));
    expect(fileName).toBe('api-metrics-sample.csv');
    expect(codecId).toBe('typetree.csv.codec');
    expect(setViewMode).toHaveBeenCalledWith('table');
    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    const message = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(message).toContain('12');
    expect(message).toContain('9');

    host.statusItems.get('csv.delimiter')?.onClick?.();
    expect(loadSpy).toHaveBeenCalledTimes(2);
    expect(host.notifySpy).toHaveBeenCalledTimes(2);

    mounted.dispose();
  });

  it('loads into a standalone Sequence DocStore with atomic undo/redo', () => {
    const store = storeFromValue([1, 2]);
    const rootId = store.reader.rootId;
    expect(store.reader.kind(rootId)).toBe(NodeKind.Sequence);
    expect(store.reader.childCount(rootId)).toBe(2);

    const host = createHost();
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const command = getCommand(host.facets, 'csv.loadSample');
    const cmdCtx: CommandContext = { ctx: host.rootCtx, store };
    command.execute(cmdCtx);

    expect(store.rev).toBe(1);
    expect(store.reader.childCount(rootId)).toBe(12);
    const rowIds = Array.from(store.reader.childrenOf(rootId));
    expect(rowIds).toHaveLength(12);
    for (const rowId of rowIds) {
      expect(store.reader.kind(rowId)).toBe(NodeKind.Mapping);
      expect(store.reader.childCount(rowId)).toBe(18);
    }
    const expectedHeaders = parseCsvRows(SAMPLE_CSV_DATA).headers;
    const firstPairs = mappingPairs(store.reader, rowIds[0]!);
    expect(firstPairs.map((p) => p.key)).toEqual(expectedHeaders);
    expect(store.reader.subKind(firstPairs[0]!.valueId)).toBe(
      ScalarSubKind.String,
    );
    expect(store.reader.rawText(firstPairs[0]!.valueId)).toBe('"gateway"');
    expect(store.reader.subKind(firstPairs[2]!.valueId)).toBe(
      ScalarSubKind.Number,
    );
    expect(store.reader.rawText(firstPairs[2]!.valueId)).toBe('18420');
    expect(store.reader.subKind(firstPairs[5]!.valueId)).toBe(
      ScalarSubKind.BoolTrue,
    );
    expect(store.reader.subKind(firstPairs[6]!.valueId)).toBe(
      ScalarSubKind.String,
    );
    expect(store.reader.rawText(firstPairs[6]!.valueId)).toBe('"02138"');

    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    const message = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(message).toContain('12');
    expect(message).toContain('9');

    expect(store.history.undo()).toBe(true);
    expect(store.rev).toBe(2);
    expect(store.reader.kind(rootId)).toBe(NodeKind.Sequence);
    expect(store.reader.childCount(rootId)).toBe(2);
    const restored = Array.from(store.reader.childrenOf(rootId));
    expect(restored.map((id) => store.reader.kind(id))).toEqual([
      NodeKind.Scalar,
      NodeKind.Scalar,
    ]);
    expect(restored.map((id) => store.reader.rawText(id))).toEqual(['1', '2']);

    expect(store.history.redo()).toBe(true);
    expect(store.rev).toBe(3);
    expect(store.reader.childCount(rootId)).toBe(12);
    expect(
      store.reader.kind(Array.from(store.reader.childrenOf(rootId))[0]!),
    ).toBe(NodeKind.Mapping);

    mounted.dispose();
  });

  it('loads into a standalone Mapping DocStore via DocStoreKey with undo/redo', () => {
    const store = storeFromValue({ existing: 1 });
    const rootId = store.reader.rootId;
    expect(store.reader.kind(rootId)).toBe(NodeKind.Mapping);
    expect(store.reader.childCount(rootId)).toBe(2);

    const host = createHost({ store });
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const command = getCommand(host.facets, 'csv.loadSample');
    command.execute({ ctx: host.rootCtx });

    expect(store.rev).toBe(1);
    expect(store.reader.kind(rootId)).toBe(NodeKind.Mapping);
    expect(store.reader.childCount(rootId)).toBe(2);
    const pairs = mappingPairs(store.reader, rootId);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.key).toBe('rows');
    const sequenceId = pairs[0]!.valueId;
    expect(store.reader.kind(sequenceId)).toBe(NodeKind.Sequence);
    expect(store.reader.childCount(sequenceId)).toBe(12);
    const firstRowId = Array.from(store.reader.childrenOf(sequenceId))[0]!;
    expect(store.reader.kind(firstRowId)).toBe(NodeKind.Mapping);
    const firstRowPairs = mappingPairs(store.reader, firstRowId);
    expect(firstRowPairs.map((p) => p.key)).toEqual(
      parseCsvRows(SAMPLE_CSV_DATA).headers,
    );
    expect(store.reader.rawText(firstRowPairs[6]!.valueId)).toBe('"02138"');

    expect(host.notifySpy).toHaveBeenCalledTimes(1);
    const message = host.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(message).toContain('12');
    expect(message).toContain('9');

    expect(store.history.undo()).toBe(true);
    expect(store.reader.kind(rootId)).toBe(NodeKind.Mapping);
    expect(store.reader.childCount(rootId)).toBe(2);
    const restoredPairs = mappingPairs(store.reader, rootId);
    expect(restoredPairs).toHaveLength(1);
    expect(restoredPairs[0]?.key).toBe('existing');
    expect(store.reader.rawText(restoredPairs[0]!.valueId)).toBe('1');

    expect(store.history.redo()).toBe(true);
    const redonePairs = mappingPairs(store.reader, rootId);
    expect(redonePairs[0]?.key).toBe('rows');
    expect(store.reader.kind(redonePairs[0]!.valueId)).toBe(
      NodeKind.Sequence,
    );
    expect(store.reader.childCount(redonePairs[0]!.valueId)).toBe(12);

    mounted.dispose();
  });
});

describe('csv.exportCsv and csv.exportTsv commands', () => {
  it('copies CSV/TSV to clipboard and notifies exact row and UTF-8 byte counts', () => {
    const store = storeFromCsv(SAMPLE_CSV_DATA);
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
    const store = storeFromCsv(SAMPLE_CSV_DATA);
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
}) {
  const listeners = new Map<string, Set<() => void>>();
  const appended: unknown[] = [];
  const removed: unknown[] = [];
  const bytes = options.bytes ?? new Uint8Array(0);
  const file: FakeInputFile = {
    name: options.fileName ?? 'input.csv',
    arrayBuffer: () => Promise.resolve(bytes.buffer as ArrayBuffer),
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

function makeNestedTableDoc() {
  const store = storeFromValue({
    meta: { title: 'report', version: 2 },
    metrics: [
      { service: 'api', requests: 10 },
      { service: 'web', requests: 20 },
    ],
    notes: 'keep out',
  });
  const reader = store.reader;
  const rootPairs = mappingPairs(reader, reader.rootId);
  const metricsPair = rootPairs.find((pair) => pair.key === 'metrics');
  if (metricsPair === undefined) throw new Error('Missing metrics table');
  const tableId = metricsPair.valueId;
  const rowIds = Array.from(reader.childrenOf(tableId));
  const firstRowId = rowIds[0];
  if (firstRowId === undefined) throw new Error('Missing table row');
  const rowPairs = mappingPairs(reader, firstRowId);
  const requestsPair = rowPairs.find((pair) => pair.key === 'requests');
  if (requestsPair === undefined) throw new Error('Missing cell');
  return {
    store,
    reader,
    tableId,
    rowIds,
    firstRowId,
    cellNodeId: requestsPair.valueId,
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

  it('cleans up hidden input on cancel without importing and falls back to sample headlessly', async () => {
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
    expect(loadSpy).toHaveBeenCalledTimes(1);
    const [sampleBytes, sampleName, sampleCodec] = loadSpy.mock.calls[0]!;
    expect(decode(sampleBytes)).toBe(SAMPLE_CSV_DATA);
    expect(sampleName).toBe('api-metrics-sample.csv');
    expect(sampleCodec).toBe('typetree.csv.codec');
    expect(setViewMode).toHaveBeenCalledWith('table');
    expect(headlessHost.notifySpy).toHaveBeenCalledTimes(1);
    const sampleMessage = headlessHost.notifySpy.mock.calls[0]?.[0] ?? '';
    expect(sampleMessage).toContain('12');
    expect(sampleMessage).toContain('9');
    headlessMounted.dispose();
  });
});

describe('csv file export and table toolbar menu', () => {
  it('menubar/file export copies CSV, notifies, and downloads with workbench file stem', () => {
    const store = storeFromCsv(SAMPLE_CSV_DATA);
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

  it('table/toolbar exports only the nested table subtree for explicit menuCtx targets', () => {
    const { store, reader, tableId } = makeNestedTableDoc();
    const host = createHost({ store });
    const writeText = stubClipboard();
    const mounted = createCsvPluginExtension().mount(host.rootCtx);
    const menu = getMenuItem(host.menuItems, 'csv.menu.table.exportCsv');
    const expected = serializeNodeToCsv(reader, tableId, { delimiter: ',' });
    expect(expected).toBe('service,requests\napi,10\nweb,20');

    menu.run?.({ tableId });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toBe(expected);
    expect(writeText.mock.calls[0]?.[0]).not.toContain('meta');
    expect(writeText.mock.calls[0]?.[0]).not.toContain('keep out');
    expect(host.notifySpy.mock.calls[0]?.[0]).toBe(
      `Exported 2 rows (${encode(expected).byteLength} bytes) as CSV`,
    );

    for (const target of [
      { containerId: tableId },
      { nodeId: tableId },
      tableId,
      { tableId, containerId: 0 },
    ]) {
      writeText.mockClear();
      host.notifySpy.mockClear();
      menu.run?.(target);
      expect(writeText.mock.calls[0]?.[0]).toBe(expected);
    }
    mounted.dispose();
  });

  it('table/toolbar exports the enclosing table for cells and nodes selections', () => {
    const cellsDoc = makeNestedTableDoc();
    cellsDoc.store.setSelection({
      type: 'cells',
      containerId: cellsDoc.tableId,
      anchor: { rowId: cellsDoc.firstRowId, colKey: 'service' },
      focus: { rowId: cellsDoc.firstRowId, colKey: 'service' },
    });
    const cellsHost = createHost({ store: cellsDoc.store });
    const cellsWrite = stubClipboard();
    const cellsMounted = createCsvPluginExtension().mount(cellsHost.rootCtx);
    const cellsMenu = getMenuItem(
      cellsHost.menuItems,
      'csv.menu.table.exportCsv',
    );
    cellsMenu.run?.();
    expect(cellsWrite.mock.calls[0]?.[0]).toBe(
      serializeNodeToCsv(cellsDoc.reader, cellsDoc.tableId),
    );
    cellsMounted.dispose();

    vi.unstubAllGlobals();
    const nodesDoc = makeNestedTableDoc();
    nodesDoc.store.setSelection({
      type: 'nodes',
      anchorId: nodesDoc.cellNodeId,
      focusId: nodesDoc.cellNodeId,
      nodeIds: [nodesDoc.cellNodeId],
    });
    const nodesHost = createHost({ store: nodesDoc.store });
    const nodesWrite = stubClipboard();
    const nodesMounted = createCsvPluginExtension().mount(nodesHost.rootCtx);
    const nodesMenu = getMenuItem(
      nodesHost.menuItems,
      'csv.menu.table.exportCsv',
    );
    nodesMenu.run?.();
    expect(nodesWrite.mock.calls[0]?.[0]).toBe(
      serializeNodeToCsv(nodesDoc.reader, nodesDoc.tableId),
    );
    nodesMounted.dispose();

    vi.unstubAllGlobals();
    const textDoc = makeNestedTableDoc();
    textDoc.store.setSelection({
      type: 'text',
      nodeId: textDoc.cellNodeId,
      anchorOffset: 0,
      focusOffset: 0,
    });
    const textHost = createHost({ store: textDoc.store });
    const textWrite = stubClipboard();
    const textMounted = createCsvPluginExtension().mount(textHost.rootCtx);
    getMenuItem(textHost.menuItems, 'csv.menu.table.exportCsv').run?.();
    expect(textWrite.mock.calls[0]?.[0]).toBe(
      serializeNodeToCsv(textDoc.reader, textDoc.tableId),
    );
    textMounted.dispose();

    vi.unstubAllGlobals();
    const slotDoc = makeNestedTableDoc();
    slotDoc.store.setSelection({
      type: 'slot',
      parentId: slotDoc.tableId,
      index: 0,
    });
    const slotHost = createHost({ store: slotDoc.store });
    const slotWrite = stubClipboard();
    const slotMounted = createCsvPluginExtension().mount(slotHost.rootCtx);
    getMenuItem(slotHost.menuItems, 'csv.menu.table.exportCsv').run?.();
    expect(slotWrite.mock.calls[0]?.[0]).toBe(
      serializeNodeToCsv(slotDoc.reader, slotDoc.tableId),
    );
    slotMounted.dispose();
  });

  it('table/toolbar resolves mapping-of-mappings selections and falls back to root', () => {
    const mappingDoc = storeFromValue({
      users: {
        alice: { age: 30 },
        bob: { age: 40 },
      },
    });
    const reader = mappingDoc.reader;
    const usersPair = mappingPairs(reader, reader.rootId).find(
      (pair) => pair.key === 'users',
    );
    if (usersPair === undefined) throw new Error('Missing users mapping');
    const alicePair = mappingPairs(reader, usersPair.valueId).find(
      (pair) => pair.key === 'alice',
    );
    if (alicePair === undefined) throw new Error('Missing alice mapping');
    const agePair = mappingPairs(reader, alicePair.valueId).find(
      (pair) => pair.key === 'age',
    );
    if (agePair === undefined) throw new Error('Missing age scalar');
    mappingDoc.setSelection({
      type: 'nodes',
      anchorId: agePair.valueId,
      focusId: agePair.valueId,
      nodeIds: [agePair.valueId],
    });
    const mappingHost = createHost({ store: mappingDoc });
    const mappingWrite = stubClipboard();
    const mappingMounted = createCsvPluginExtension().mount(
      mappingHost.rootCtx,
    );
    getMenuItem(mappingHost.menuItems, 'csv.menu.table.exportCsv').run?.();
    expect(mappingWrite.mock.calls[0]?.[0]).toBe(
      serializeNodeToCsv(mappingDoc.reader, usersPair.valueId),
    );
    expect(mappingWrite.mock.calls[0]?.[0]).toBe(
      '__key,age\nalice,30\nbob,40',
    );
    mappingMounted.dispose();

    vi.unstubAllGlobals();
    const rootStore = storeFromValue({ alpha: 1, beta: 'two' });
    const rootHost = createHost({ store: rootStore });
    const rootWrite = stubClipboard();
    const rootMounted = createCsvPluginExtension().mount(rootHost.rootCtx);
    getMenuItem(rootHost.menuItems, 'csv.menu.table.exportCsv').run?.();
    const expected = serializeCsv(rootStore.reader, { delimiter: ',' });
    expect(expected).toBe('alpha,beta\n1,two');
    expect(rootWrite.mock.calls[0]?.[0]).toBe(expected);
    expect(rootHost.notifySpy.mock.calls[0]?.[0]).toBe(
      `Exported 1 rows (${encode(expected).byteLength} bytes) as CSV`,
    );
    rootMounted.dispose();
  });
});
