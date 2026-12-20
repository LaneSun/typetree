import { describe, expect, it } from 'vitest';
import {
  CommandFacet,
  Context,
  DocStore,
  FacetRegistry,
  FacetRegistryKey,
  FocusStack,
  FocusStackKey,
  I18nRegistry,
  I18nRegistryKey,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  DocStoreKey,
  WorkbenchServiceKey,
  createServiceKey,
  signal,
  type CommandDefinition,
  type CellSelection,
  type Disposer,
  type ExtensionHostElement,
  type ExtensionNotifyOptions,
  type ExtensionSidebarPanel,
  type MountedExtension,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
  type TransformPlugin,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import {
  ALL_INSPECTOR_EXTRAS_TRANSFORMS,
  INSPECTOR_EXTRAS_I18N_EN,
  INSPECTOR_EXTRAS_I18N_ZH,
  analyzeSelectedValue,
  createInspectorExtrasExtension,
  decodeBase64Utf8,
  decodeColorInsight,
  decodeJwt,
  decodeTimestamp,
  decodeUrlInsight,
  encodeBase64Utf8,
  inspectorExtrasBase64DecodeTransform,
  inspectorExtrasBase64EncodeTransform,
  inspectorExtrasTimestampToggleTransform,
  inspectorExtrasPluginExtension,
  resolveSelectedScalarNodeId,
  unquoteScalarString,
} from '@typetree/plugin-inspector-extras';

const encoder = new TextEncoder();

function makeScalarStore(
  raw: string,
  subKind: ScalarSubKind = ScalarSubKind.String,
): { store: DocStore; nodeId: NodeId } {
  const bytes = encoder.encode(raw);
  const builder = new TapeBuilder();
  const nodeId = builder.addScalar(subKind, 0, bytes.length);
  const finished = builder.finish(nodeId);
  const store = DocStore.fromTape(finished.tape, finished.rootId, bytes);
  return { store, nodeId };
}

function makeMappingStore(): {
  store: DocStore;
  rootId: NodeId;
  alphaValueId: NodeId;
  betaValueId: NodeId;
  keyId: NodeId;
} {
  const keys = new KeyInternTable();
  const segments = ['alpha', '"hello world"', 'beta', '1700000000'];
  const starts: number[] = [];
  let offset = 0;
  for (const segment of segments) {
    starts.push(offset);
    offset += segment.length;
  }
  const source = encoder.encode(segments.join(''));
  const builder = new TapeBuilder();
  const rootId = builder.addContainer(NodeKind.Mapping, 0, source.length);
  const key1 = builder.addKey(keys.intern('alpha'), starts[0]!, starts[0]! + 5);
  const val1 = builder.addScalar(
    ScalarSubKind.String,
    starts[1]!,
    starts[1]! + 13,
  );
  const key2 = builder.addKey(keys.intern('beta'), starts[2]!, starts[2]! + 4);
  const val2 = builder.addScalar(
    ScalarSubKind.Number,
    starts[3]!,
    starts[3]! + 10,
  );
  builder.appendChild(rootId, key1);
  builder.appendChild(rootId, val1);
  builder.appendChild(rootId, key2);
  builder.appendChild(rootId, val2);
  const finished = builder.finish(rootId);
  const store = DocStore.fromTape(
    finished.tape,
    finished.rootId,
    source,
    keys,
  );
  return {
    store,
    rootId,
    alphaValueId: val1,
    betaValueId: val2,
    keyId: key1,
  };
}

function makeJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  signature = 'signature',
): string {
  const enc = (value: Record<string, unknown>): string =>
    encodeBase64Utf8(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${enc(header)}.${enc(payload)}.${signature}`;
}

function nodeSelection(nodeId: NodeId): NodeSelection {
  return {
    type: 'nodes',
    anchorId: nodeId,
    focusId: nodeId,
    nodeIds: [nodeId],
  };
}

function selectionAt(nodeId: NodeId): SemanticSelection {
  return nodeSelection(nodeId);
}

describe('decodeJwt', () => {
  const now = 1_700_000_000_000;

  it('decodes a future-exp JWT as VALID with algorithm, ISO expiry, and delta', () => {
    const exp = Math.floor(now / 1000) + 2 * 60 * 60;
    const token = makeJwt(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'alice', role: 'admin', exp },
      'sig-part',
    );
    const insight = decodeJwt(token, now);
    expect(insight).not.toBeNull();
    expect(insight!.header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(insight!.payload.sub).toBe('alice');
    expect(insight!.signature).toBe('sig-part');
    expect(insight!.algorithm).toBe('HS256');
    expect(insight!.status).toBe('VALID');
    expect(insight!.expiresAtIso).toBe(new Date(exp * 1000).toISOString());
    expect(insight!.expiryDelta).toBe('in 2h');
  });

  it('marks past and equal exp as EXPIRED', () => {
    const pastExp = Math.floor(now / 1000) - 3 * 24 * 60 * 60;
    const past = decodeJwt(
      makeJwt({ alg: 'none' }, { exp: pastExp }),
      now,
    );
    expect(past?.status).toBe('EXPIRED');
    expect(past?.expiryDelta).toBe('3d ago');
    expect(past?.algorithm).toBe('none');

    const equal = decodeJwt(
      makeJwt({ alg: 'HS256' }, { exp: Math.floor(now / 1000) }),
      now,
    );
    expect(equal?.status).toBe('EXPIRED');
    expect(equal?.expiryDelta).toBe('just now');
  });

  it('marks tokens without numeric exp as NO_EXP', () => {
    const missing = decodeJwt(makeJwt({ alg: 'HS256' }, { sub: 'x' }), now);
    expect(missing?.status).toBe('NO_EXP');
    expect(missing?.expiresAtIso).toBeUndefined();
    expect(missing?.expiryDelta).toBeUndefined();

    const nonNumeric = decodeJwt(
      makeJwt({ alg: 'HS256' }, { exp: 'not-a-number' }),
      now,
    );
    expect(nonNumeric?.status).toBe('NO_EXP');
  });

  it('omits algorithm when header.alg is not a string', () => {
    const insight = decodeJwt(makeJwt({ alg: 123 }, { sub: 'x' }), now);
    expect(insight).not.toBeNull();
    expect(insight!.algorithm).toBeUndefined();
  });

  it('decodes UTF-8 claims including Chinese and emoji', () => {
    const token = makeJwt(
      { alg: 'HS256' },
      { name: '世界 🚀', msg: '你好，TypeTree' },
    );
    const insight = decodeJwt(token, now);
    expect(insight).not.toBeNull();
    expect(insight!.payload.name).toBe('世界 🚀');
    expect(insight!.payload.msg).toBe('你好，TypeTree');
  });

  it('rejects malformed tokens', () => {
    const validHeader = encodeBase64Utf8(JSON.stringify({ alg: 'HS256' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const validPayload = encodeBase64Utf8(JSON.stringify({ sub: 'x' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(decodeJwt('', now)).toBeNull();
    expect(decodeJwt('a.b', now)).toBeNull();
    expect(decodeJwt(`${validHeader}.${validPayload}.sig.extra`, now)).toBeNull();
    expect(decodeJwt(`${validHeader}.${validPayload}.`, now)).toBeNull();
    expect(decodeJwt(`..${validPayload}`, now)).toBeNull();
    expect(decodeJwt(`!notbase64.${validPayload}.sig`, now)).toBeNull();
    expect(
      decodeJwt(
        `${encodeBase64Utf8('not json').replace(/=+$/, '')}.${validPayload}.sig`,
        now,
      ),
    ).toBeNull();
    const arrayHeader = encodeBase64Utf8('[1,2,3]')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(decodeJwt(`${arrayHeader}.${validPayload}.sig`, now)).toBeNull();
    const badPayload = encodeBase64Utf8('[1,2]')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(decodeJwt(`${validHeader}.${badPayload}.sig`, now)).toBeNull();
  });
});

describe('encodeBase64Utf8 and decodeBase64Utf8', () => {
  it('round-trips ASCII and UTF-8 strings', () => {
    for (const text of ['hello world', '你好世界', 'emoji 🚀🔥', 'line1\nline2']) {
      const encoded = encodeBase64Utf8(text);
      const insight = decodeBase64Utf8(encoded);
      expect(insight).not.toBeNull();
      expect(insight!.decoded).toBe(text);
      expect(insight!.byteLength).toBe(encoder.encode(text).byteLength);
      expect(insight!.preview).toBe(text);
      expect(insight!.isUrlSafe).toBe(false);
    }
    expect(decodeBase64Utf8('aGVsbG8gd29ybGQ=')?.decoded).toBe('hello world');
    expect(decodeBase64Utf8('aGVsbG8gd29ybGQ=')?.byteLength).toBe(11);
  });

  it('truncates long previews to 200 chars plus ellipsis', () => {
    const long = 'x'.repeat(250);
    const insight = decodeBase64Utf8(encodeBase64Utf8(long));
    expect(insight).not.toBeNull();
    expect(insight!.decoded).toBe(long);
    expect(insight!.preview).toBe(`${'x'.repeat(200)}…`);
    expect(insight!.preview.length).toBe(201);
  });

  it('decodes Base64URL segments with and without padding', () => {
    const padded = decodeBase64Utf8('aGVsbG8=');
    expect(padded?.decoded).toBe('hello');
    const unpaddedUrl = decodeBase64Utf8('aGVsbG8gd29ybGQ');
    expect(unpaddedUrl?.decoded).toBe('hello world');
    expect(unpaddedUrl?.isUrlSafe).toBe(true);
    const urlSafe = decodeBase64Utf8('fn5-aGVsbG8gd29ybGQ');
    expect(urlSafe?.decoded).toBe('~~~hello world');
    expect(urlSafe?.isUrlSafe).toBe(true);
  });

  it('rejects short strings, plain words, numbers, UUIDs, and whitespace', () => {
    expect(decodeBase64Utf8('')).toBeNull();
    expect(decodeBase64Utf8('   ')).toBeNull();
    expect(decodeBase64Utf8('abc')).toBeNull();
    expect(decodeBase64Utf8('short')).toBeNull();
    expect(decodeBase64Utf8('password')).toBeNull();
    expect(decodeBase64Utf8('testtest')).toBeNull();
    expect(decodeBase64Utf8('1234567890')).toBeNull();
    expect(decodeBase64Utf8('123.456789')).toBeNull();
    expect(decodeBase64Utf8('550e8400-e29b-41d4-a716-446655440000')).toBeNull();
    expect(decodeBase64Utf8('aGVs bG8=')).toBeNull();
    expect(decodeBase64Utf8('aGVsbG8=extra!')).toBeNull();
  });

  it('rejects invalid UTF-8 and non-printable payloads', () => {
    const invalidUtf8 = btoa(
      String.fromCharCode(0xff, 0xfe, 0xfd, 0xfc, 0xfb, 0xfa),
    );
    expect(decodeBase64Utf8(invalidUtf8)).toBeNull();
    const nulBytes = btoa(
      String.fromCharCode(0x00, 0x00, 0x00, 0x00, 0x00, 0x00),
    );
    expect(decodeBase64Utf8(nulBytes)).toBeNull();
    const controlHeavy = btoa(
      String.fromCharCode(
        0x01,
        0x02,
        0x03,
        0x04,
        0x05,
        0x06,
        0x07,
        0x08,
      ),
    );
    expect(decodeBase64Utf8(controlHeavy)).toBeNull();
  });
});

describe('decodeTimestamp', () => {
  it('decodes 10-digit Unix seconds from strings and numbers', () => {
    const expectedMs = 1_700_000_000_000;
    const fromString = decodeTimestamp('1700000000', expectedMs + 45_000);
    expect(fromString).not.toBeNull();
    expect(fromString!.sourceFormat).toBe('unix-s');
    expect(fromString!.epochMs).toBe(expectedMs);
    expect(fromString!.unixSeconds).toBe(1_700_000_000);
    expect(fromString!.unixMillis).toBe(expectedMs);
    expect(fromString!.utcIso).toBe(new Date(expectedMs).toISOString());
    expect(fromString!.localString).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(fromString!.relative).toBe('45s ago');

    const fromNumber = decodeTimestamp(1_700_000_000, expectedMs - 12 * 60_000);
    expect(fromNumber?.sourceFormat).toBe('unix-s');
    expect(fromNumber?.relative).toBe('in 12m');
  });

  it('decodes 13-digit Unix milliseconds', () => {
    const ms = 1_700_000_000_123;
    const insight = decodeTimestamp(ms, ms - 2 * 24 * 60 * 60 * 1000);
    expect(insight?.sourceFormat).toBe('unix-ms');
    expect(insight?.unixMillis).toBe(ms);
    expect(insight?.unixSeconds).toBe(1_700_000_000);
    expect(insight?.epochMs).toBe(ms);
    expect(insight?.utcIso).toBe('2023-11-14T22:13:20.123Z');
    expect(insight?.relative).toBe('in 2d');
  });

  it('decodes ISO-8601 strings with Z and offsets', () => {
    const zulu = decodeTimestamp('2026-01-15T12:34:56Z', 0);
    const offset = decodeTimestamp('2026-01-15T20:34:56+08:00', 0);
    expect(zulu).not.toBeNull();
    expect(offset).not.toBeNull();
    expect(zulu!.sourceFormat).toBe('iso-8601');
    expect(zulu!.utcIso).toBe('2026-01-15T12:34:56.000Z');
    expect(offset!.utcIso).toBe('2026-01-15T12:34:56.000Z');
    expect(offset!.unixSeconds).toBe(zulu!.unixSeconds);
    expect(offset!.unixMillis).toBe(zulu!.unixMillis);
    expect(zulu!.unixMillis).toBe(Date.parse('2026-01-15T12:34:56Z'));

    const spaced = decodeTimestamp('2026-01-15 12:34:56Z', 0);
    expect(spaced?.utcIso).toBe('2026-01-15T12:34:56.000Z');
    const compactOffset = decodeTimestamp('2026-01-15T20:34:56+0800', 0);
    expect(compactOffset?.utcIso).toBe('2026-01-15T12:34:56.000Z');
    const fractional = decodeTimestamp('2026-01-15T12:34:56.789Z', 0);
    expect(fractional?.utcIso).toBe('2026-01-15T12:34:56.789Z');
    const dateOnly = decodeTimestamp('2026-01-15', 0);
    expect(dateOnly?.sourceFormat).toBe('iso-8601');
    expect(dateOnly?.utcIso).toBe('2026-01-15T00:00:00.000Z');
  });

  it('rejects invalid calendar dates and malformed timestamps', () => {
    expect(decodeTimestamp('2026-02-31', 0)).toBeNull();
    expect(decodeTimestamp('2026-02-31T00:00:00Z', 0)).toBeNull();
    expect(decodeTimestamp('2025-02-29', 0)).toBeNull();
    expect(decodeTimestamp('2024-02-29T00:00:00Z', 0)).not.toBeNull();
    expect(decodeTimestamp('2026-13-01', 0)).toBeNull();
    expect(decodeTimestamp('2026-04-31T00:00:00Z', 0)).toBeNull();
    expect(decodeTimestamp('2026-01-01T25:00:00Z', 0)).toBeNull();
    expect(decodeTimestamp('2026-01-01T12:61:00Z', 0)).toBeNull();
    expect(decodeTimestamp('2026-01-01T12:00:60Z', 0)).toBeNull();
    expect(decodeTimestamp('hello', 0)).toBeNull();
    expect(decodeTimestamp('', 0)).toBeNull();
    expect(decodeTimestamp('2026-1-1', 0)).toBeNull();
    expect(decodeTimestamp(42, 0)).toBeNull();
    expect(decodeTimestamp(999_999_999, 0)).toBeNull();
    expect(decodeTimestamp(4_102_444_801, 0)).toBeNull();
    expect(decodeTimestamp('0999999999', 0)).toBeNull();
    expect(decodeTimestamp('1700000000.5', 0)).toBeNull();
  });

  it('formats relative deltas across units', () => {
    const iso = '2026-01-15T00:00:00Z';
    const epoch = Date.parse(iso);
    expect(decodeTimestamp(iso, epoch)?.relative).toBe('just now');
    expect(decodeTimestamp(iso, epoch + 45_000)?.relative).toBe('45s ago');
    expect(decodeTimestamp(iso, epoch - 12 * 60_000)?.relative).toBe('in 12m');
    expect(decodeTimestamp(iso, epoch + 3 * 3_600_000)?.relative).toBe(
      '3h ago',
    );
    expect(
      decodeTimestamp(iso, epoch + 365 * 24 * 3_600_000)?.relative,
    ).toBe('1y ago');
  });
});

describe('decodeColorInsight', () => {
  it('parses hex colors in all supported lengths', () => {
    const short = decodeColorInsight('#f00');
    expect(short).not.toBeNull();
    expect(short!.format).toBe('hex');
    expect(short!.r).toBe(255);
    expect(short!.g).toBe(0);
    expect(short!.b).toBe(0);
    expect(short!.a).toBe(1);
    expect(short!.hex).toBe('#ff0000');
    expect(short!.cssColor).toBe('rgb(255, 0, 0)');

    const full = decodeColorInsight('#336699');
    expect(full?.r).toBe(51);
    expect(full?.g).toBe(102);
    expect(full?.b).toBe(153);

    const withAlpha = decodeColorInsight('#ff000080');
    expect(withAlpha?.r).toBe(255);
    expect(withAlpha?.a).toBeCloseTo(128 / 255, 5);
    expect(withAlpha?.hex).toBe('#ff000080');
    expect(withAlpha?.cssColor.startsWith('rgba(255, 0, 0,')).toBe(true);

    const shortAlpha = decodeColorInsight('#f008');
    expect(shortAlpha?.a).toBeCloseTo(0x88 / 255, 5);
    expect(shortAlpha?.r).toBe(255);
  });

  it('parses rgb/rgba comma and CSS4 space/slash syntax', () => {
    const comma = decodeColorInsight('rgb(255, 0, 0)');
    expect(comma?.format).toBe('rgb');
    expect(comma?.r).toBe(255);

    const rgba = decodeColorInsight('rgba(0, 255, 0, 0.5)');
    expect(rgba?.r).toBe(0);
    expect(rgba?.g).toBe(255);
    expect(rgba?.a).toBe(0.5);

    const space = decodeColorInsight('rgb(0 0 255 / 50%)');
    expect(space?.r).toBe(0);
    expect(space?.b).toBe(255);
    expect(space?.a).toBe(0.5);

    const mixed = decodeColorInsight('rgb(100%, 50%, 0%)');
    expect(mixed?.r).toBe(255);
    expect(mixed?.g).toBe(128);
    expect(mixed?.b).toBe(0);
  });

  it('converts oklch to sRGB accurately', () => {
    const white = decodeColorInsight('oklch(1 0 0)');
    expect(white?.format).toBe('oklch');
    expect([white!.r, white!.g, white!.b]).toEqual([255, 255, 255]);
    expect(white?.hex).toBe('#ffffff');

    const black = decodeColorInsight('oklch(0 0 0)');
    expect([black!.r, black!.g, black!.b]).toEqual([0, 0, 0]);

    const red = decodeColorInsight('oklch(0.62796 0.25768 29.234)');
    expect(red!.r).toBe(255);
    expect(red!.g).toBe(0);
    expect(red!.b).toBe(0);

    const cyan = decodeColorInsight('oklch(0.7 0.15 200)');
    expect(cyan!.r).toBe(0);
    expect(cyan!.g).toBeGreaterThan(180);
    expect(cyan!.b).toBeGreaterThan(190);

    const percentL = decodeColorInsight('oklch(100% 0 0 / 50%)');
    expect(percentL?.r).toBe(255);
    expect(percentL?.a).toBe(0.5);
    expect(percentL?.hex).toBe('#ffffff80');

    const turn = decodeColorInsight('oklch(0.5 0.1 0.5turn)');
    const deg = decodeColorInsight('oklch(0.5 0.1 180deg)');
    const rad = decodeColorInsight('oklch(0.5 0.1 3.141592653589793rad)');
    expect(turn?.hex).toBe(deg?.hex);
    expect(rad?.hex).toBe(deg?.hex);
    expect(turn?.r).toBe(deg?.r);
    expect(rad?.g).toBe(deg?.g);
  });

  it('computes WCAG 2.1 luminance and contrast ratings', () => {
    const white = decodeColorInsight('#ffffff');
    expect(white!.luminance).toBeCloseTo(1, 6);
    expect(white!.contrastDark).toBeGreaterThan(18);
    expect(white!.contrastDark).toBeLessThan(19);
    expect(white!.ratingDark).toBe('AAA');
    expect(white!.contrastLight).toBeCloseTo(1.09, 2);
    expect(white!.ratingLight).toBe('FAIL');

    const black = decodeColorInsight('#000000');
    expect(black!.luminance).toBe(0);
    expect(black!.contrastLight).toBeGreaterThan(19);
    expect(black!.ratingLight).toBe('AAA');
    expect(black!.ratingDark).toBe('FAIL');

    const mid = decodeColorInsight('#777777');
    expect(mid!.ratingDark).toBe('FAIL');
    expect(mid!.ratingLight).toBe('FAIL');

    const transparent = decodeColorInsight('#00000000');
    expect(transparent!.a).toBe(0);
    expect(transparent!.contrastDark).toBeCloseTo(1, 5);
    expect(transparent!.contrastLight).toBeCloseTo(1, 5);
  });

  it('rejects malformed color strings', () => {
    expect(decodeColorInsight('')).toBeNull();
    expect(decodeColorInsight('#12')).toBeNull();
    expect(decodeColorInsight('#gggggg')).toBeNull();
    expect(decodeColorInsight('rgb(1, 2)')).toBeNull();
    expect(decodeColorInsight('rgb(a, b, c)')).toBeNull();
    expect(decodeColorInsight('oklch(0.5 0.1)')).toBeNull();
    expect(decodeColorInsight('oklch(0.5 0.1 120 / nope)')).toBeNull();
    expect(decodeColorInsight('red')).toBeNull();
  });
});

describe('decodeUrlInsight', () => {
  it('parses protocol, host, pathname, hash, and repeated query params', () => {
    const insight = decodeUrlInsight(
      'https://example.com:8443/api/v1/items?tag=one&tag=two&q=hello%20world#section',
    );
    expect(insight).not.toBeNull();
    expect(insight!.protocol).toBe('https:');
    expect(insight!.host).toBe('example.com:8443');
    expect(insight!.pathname).toBe('/api/v1/items');
    expect(insight!.hash).toBe('#section');
    expect(insight!.href).toContain('tag=one');
    expect(insight!.queryParams).toEqual([
      ['tag', 'one'],
      ['tag', 'two'],
      ['q', 'hello world'],
    ]);
  });

  it('accepts trimmed URLs and case-insensitive http schemes', () => {
    const insight = decodeUrlInsight('  HTTP://Example.COM/Path?x=1  ');
    expect(insight).not.toBeNull();
    expect(insight!.protocol).toBe('http:');
    expect(insight!.host).toBe('example.com');
    expect(insight!.pathname).toBe('/Path');
    expect(insight!.hash).toBe('');
    expect(insight!.queryParams).toEqual([['x', '1']]);
  });

  it('rejects non-http URLs and strings with whitespace', () => {
    expect(decodeUrlInsight('ftp://example.com')).toBeNull();
    expect(decodeUrlInsight('example.com')).toBeNull();
    expect(decodeUrlInsight('mailto:user@example.com')).toBeNull();
    expect(decodeUrlInsight('https://example.com/a b')).toBeNull();
    expect(decodeUrlInsight('https://exa mple.com')).toBeNull();
    expect(decodeUrlInsight('https://')).toBeNull();
    expect(decodeUrlInsight('')).toBeNull();
  });
});

describe('unquoteScalarString and analyzeSelectedValue', () => {
  it('unquotes double, single, and plain scalar strings', () => {
    expect(unquoteScalarString('"hello \\"world\\""')).toBe('hello "world"');
    expect(unquoteScalarString('"你好"')).toBe('你好');
    expect(unquoteScalarString("'single'")).toBe('single');
    expect(unquoteScalarString('  plain  ')).toBe('plain');
  });

  it('analyzes every supported string format and number timestamps', () => {
    const jwtRaw = JSON.stringify(
      makeJwt({ alg: 'HS256' }, { sub: 'alice', exp: 4_000_000_000 }),
    );
    const jwtStore = makeScalarStore(jwtRaw);
    const jwtAnalysis = analyzeSelectedValue(
      jwtStore.store.reader,
      jwtStore.nodeId,
      1_700_000_000_000,
    );
    expect(jwtAnalysis.hasAny).toBe(true);
    expect(jwtAnalysis.logicalValue).toBeTypeOf('string');
    expect(jwtAnalysis.jwt?.status).toBe('VALID');
    expect(jwtAnalysis.base64).toBeNull();

    const b64Store = makeScalarStore('"aGVsbG8gd29ybGQ="');
    const b64Analysis = analyzeSelectedValue(
      b64Store.store.reader,
      b64Store.nodeId,
    );
    expect(b64Analysis.base64?.decoded).toBe('hello world');
    expect(b64Analysis.jwt).toBeNull();
    expect(b64Analysis.hasAny).toBe(true);

    const isoStore = makeScalarStore('"2026-01-15T12:34:56Z"');
    expect(
      analyzeSelectedValue(isoStore.store.reader, isoStore.nodeId).timestamp
        ?.utcIso,
    ).toBe('2026-01-15T12:34:56.000Z');

    const colorStore = makeScalarStore('"#ff0000"');
    expect(
      analyzeSelectedValue(colorStore.store.reader, colorStore.nodeId).color
        ?.hex,
    ).toBe('#ff0000');

    const urlStore = makeScalarStore('"https://example.com/x"');
    expect(
      analyzeSelectedValue(urlStore.store.reader, urlStore.nodeId).url?.host,
    ).toBe('example.com');

    const numStore = makeScalarStore('1700000000', ScalarSubKind.Number);
    const numAnalysis = analyzeSelectedValue(
      numStore.store.reader,
      numStore.nodeId,
    );
    expect(numAnalysis.logicalValue).toBe(1_700_000_000);
    expect(numAnalysis.timestamp?.sourceFormat).toBe('unix-s');
    expect(numAnalysis.hasAny).toBe(true);

    const bigStore = makeScalarStore(
      '1700000000000',
      ScalarSubKind.BigInt,
    );
    expect(
      analyzeSelectedValue(bigStore.store.reader, bigStore.nodeId).timestamp
        ?.sourceFormat,
    ).toBe('unix-ms');

    const plainStore = makeScalarStore('"just a plain string"');
    const plain = analyzeSelectedValue(
      plainStore.store.reader,
      plainStore.nodeId,
    );
    expect(plain.logicalValue).toBe('just a plain string');
    expect(plain.hasAny).toBe(false);
  });

  it('returns empty insights for missing, non-scalar, and unsupported nodes', () => {
    const { store, nodeId } = makeScalarStore('"hello"');
    const missing = analyzeSelectedValue(store.reader, 9999);
    expect(missing.hasAny).toBe(false);
    expect(missing.kind).toBe(NodeKind.None);
    expect(missing.logicalValue).toBeNull();
    expect(missing.rawText).toBe('');

    const mapping = makeMappingStore();
    const container = analyzeSelectedValue(mapping.store.reader, mapping.rootId);
    expect(container.hasAny).toBe(false);
    expect(container.kind).toBe(NodeKind.Mapping);

    const nullStore = makeScalarStore('null', ScalarSubKind.Null);
    const nullAnalysis = analyzeSelectedValue(
      nullStore.store.reader,
      nullStore.nodeId,
    );
    expect(nullAnalysis.hasAny).toBe(false);
    expect(nullAnalysis.logicalValue).toBeNull();
    expect(nodeId).toBe(0);
  });
});

describe('resolveSelectedScalarNodeId', () => {
  it('resolves nodes and text selections', () => {
    const { store, nodeId } = makeScalarStore('"hello"');
    expect(
      resolveSelectedScalarNodeId(store.reader, nodeSelection(nodeId)),
    ).toBe(nodeId);

    const fallbackSelection: NodeSelection = {
      type: 'nodes',
      anchorId: nodeId,
      focusId: 0xffff_ffff >>> 0,
      nodeIds: [nodeId],
    };
    expect(
      resolveSelectedScalarNodeId(store.reader, fallbackSelection),
    ).toBe(nodeId);

    const textSelection: SemanticSelection = {
      type: 'text',
      nodeId,
      anchorOffset: 0,
      focusOffset: 0,
    };
    expect(resolveSelectedScalarNodeId(store.reader, textSelection)).toBe(nodeId);
    expect(resolveSelectedScalarNodeId(store.reader, null)).toBe(
      0xffff_ffff >>> 0,
    );
  });

  it('rejects keys, containers, missing nodes, and slot selections', () => {
    const mapping = makeMappingStore();
    expect(
      resolveSelectedScalarNodeId(
        mapping.store.reader,
        nodeSelection(mapping.keyId),
      ),
    ).toBe(0xffff_ffff >>> 0);
    expect(
      resolveSelectedScalarNodeId(
        mapping.store.reader,
        nodeSelection(mapping.rootId),
      ),
    ).toBe(0xffff_ffff >>> 0);
    expect(
      resolveSelectedScalarNodeId(mapping.store.reader, nodeSelection(9999)),
    ).toBe(0xffff_ffff >>> 0);
    const slotSelection: SemanticSelection = {
      type: 'slot',
      parentId: mapping.rootId,
      index: 0,
    };
    expect(
      resolveSelectedScalarNodeId(mapping.store.reader, slotSelection),
    ).toBe(0xffff_ffff >>> 0);
  });

  it('resolves cell selections via cellNodeId or mapping lookup', () => {
    const mapping = makeMappingStore();
    const explicit: CellSelection = {
      type: 'cells',
      containerId: mapping.rootId,
      anchor: {
        rowId: mapping.rootId,
        colKey: 'alpha',
        cellNodeId: mapping.alphaValueId,
      },
      focus: {
        rowId: mapping.rootId,
        colKey: 'alpha',
        cellNodeId: mapping.alphaValueId,
      },
    };
    expect(
      resolveSelectedScalarNodeId(mapping.store.reader, explicit),
    ).toBe(mapping.alphaValueId);

    const lookup: CellSelection = {
      type: 'cells',
      containerId: mapping.rootId,
      anchor: { rowId: mapping.rootId, colKey: 'beta' },
      focus: { rowId: mapping.rootId, colKey: 'beta' },
    };
    expect(
      resolveSelectedScalarNodeId(mapping.store.reader, lookup),
    ).toBe(mapping.betaValueId);

    const missing: CellSelection = {
      type: 'cells',
      containerId: mapping.rootId,
      anchor: { rowId: mapping.rootId, colKey: 'nope' },
      focus: { rowId: mapping.rootId, colKey: 'nope' },
    };
    expect(
      resolveSelectedScalarNodeId(mapping.store.reader, missing),
    ).toBe(0xffff_ffff >>> 0);
  });
});

describe('TransformPlugins', () => {
  function runTransform(
    store: DocStore,
    selection: SemanticSelection | null,
    transform: TransformPlugin,
  ): void {
    const tx = transform.buildTransaction({
      reader: store.reader,
      store,
      selection,
    });
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
  }

  it('exports all three transforms with stable ids and label keys', () => {
    expect(ALL_INSPECTOR_EXTRAS_TRANSFORMS).toHaveLength(3);
    expect(inspectorExtrasBase64DecodeTransform.id).toBe(
      'typetree.inspector-extras.base64-decode',
    );
    expect(inspectorExtrasBase64DecodeTransform.labelKey).toBe(
      'inspectorExtras.transform.base64Decode',
    );
    expect(inspectorExtrasBase64EncodeTransform.id).toBe(
      'typetree.inspector-extras.base64-encode',
    );
    expect(inspectorExtrasBase64EncodeTransform.labelKey).toBe(
      'inspectorExtras.transform.base64Encode',
    );
    expect(inspectorExtrasTimestampToggleTransform.id).toBe(
      'typetree.inspector-extras.timestamp-toggle',
    );
    expect(inspectorExtrasTimestampToggleTransform.labelKey).toBe(
      'inspectorExtras.transform.timestampToggle',
    );
  });

  it('base64 decode transform applies atomically and undo restores', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    const selection = selectionAt(nodeId);
    expect(
      inspectorExtrasBase64DecodeTransform.canApply({
        reader: store.reader,
        store,
        selection,
      }),
    ).toBe(true);
    const tx = inspectorExtrasBase64DecodeTransform.buildTransaction({
      reader: store.reader,
      store,
      selection,
    });
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(1);
    expect(tx!.steps[0]).toMatchObject({
      type: 'SetScalar',
      nodeId,
      value: '"hello world"',
      subKind: ScalarSubKind.String,
    });
    store.dispatch(tx!);
    expect(store.reader.rawText(nodeId)).toBe('"hello world"');
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.String);
    expect(store.history.canUndo()).toBe(true);
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"aGVsbG8gd29ybGQ="');
    expect(
      inspectorExtrasBase64DecodeTransform.canApply({
        reader: store.reader,
        store,
        selection,
      }),
    ).toBe(true);
  });

  it('base64 decode transform rejects non-base64, non-string, key, and empty selection', () => {
    const plain = makeScalarStore('"not base64!!"');
    expect(
      inspectorExtrasBase64DecodeTransform.canApply({
        reader: plain.store.reader,
        store: plain.store,
        selection: selectionAt(plain.nodeId),
      }),
    ).toBe(false);
    expect(
      inspectorExtrasBase64DecodeTransform.buildTransaction({
        reader: plain.store.reader,
        store: plain.store,
        selection: selectionAt(plain.nodeId),
      }),
    ).toBeNull();

    const numeric = makeScalarStore('1700000000', ScalarSubKind.Number);
    expect(
      inspectorExtrasBase64DecodeTransform.canApply({
        reader: numeric.store.reader,
        store: numeric.store,
        selection: selectionAt(numeric.nodeId),
      }),
    ).toBe(false);
    expect(
      inspectorExtrasBase64DecodeTransform.canApply({
        reader: plain.store.reader,
        store: plain.store,
        selection: null,
      }),
    ).toBe(false);

    const mapping = makeMappingStore();
    expect(
      inspectorExtrasBase64DecodeTransform.canApply({
        reader: mapping.store.reader,
        store: mapping.store,
        selection: selectionAt(mapping.keyId),
      }),
    ).toBe(false);
  });

  it('base64 encode transform encodes UTF-8 strings and undo restores', () => {
    const original = '你好, TypeTree 🚀';
    const { store, nodeId } = makeScalarStore(JSON.stringify(original));
    const selection = selectionAt(nodeId);
    expect(
      inspectorExtrasBase64EncodeTransform.canApply({
        reader: store.reader,
        store,
        selection,
      }),
    ).toBe(true);
    const tx = inspectorExtrasBase64EncodeTransform.buildTransaction({
      reader: store.reader,
      store,
      selection,
    });
    expect(tx).not.toBeNull();
    expect(tx!.steps).toHaveLength(1);
    const encoded = encodeBase64Utf8(original);
    expect(tx!.steps[0]).toMatchObject({
      type: 'SetScalar',
      nodeId,
      value: JSON.stringify(encoded),
      subKind: ScalarSubKind.String,
    });
    store.dispatch(tx!);
    expect(unquoteScalarString(store.reader.rawText(nodeId))).toBe(encoded);
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.String);
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(JSON.stringify(original));
  });

  it('base64 encode transform requires a selected string scalar', () => {
    const numeric = makeScalarStore('1234567890', ScalarSubKind.Number);
    expect(
      inspectorExtrasBase64EncodeTransform.canApply({
        reader: numeric.store.reader,
        store: numeric.store,
        selection: selectionAt(numeric.nodeId),
      }),
    ).toBe(false);
    expect(
      inspectorExtrasBase64EncodeTransform.buildTransaction({
        reader: numeric.store.reader,
        store: numeric.store,
        selection: selectionAt(numeric.nodeId),
      }),
    ).toBeNull();
  });

  it('timestamp toggle converts Unix seconds/ms to ISO and ISO back to seconds with undo', () => {
    const { store, nodeId } = makeScalarStore(
      '1700000000',
      ScalarSubKind.Number,
    );
    const selection = selectionAt(nodeId);
    expect(
      inspectorExtrasTimestampToggleTransform.canApply({
        reader: store.reader,
        store,
        selection,
      }),
    ).toBe(true);
    const toIso = inspectorExtrasTimestampToggleTransform.buildTransaction({
      reader: store.reader,
      store,
      selection,
    });
    expect(toIso).not.toBeNull();
    expect(toIso!.steps[0]).toMatchObject({
      type: 'SetScalar',
      nodeId,
      value: JSON.stringify('2023-11-14T22:13:20.000Z'),
      subKind: ScalarSubKind.String,
    });
    store.dispatch(toIso!);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('2023-11-14T22:13:20.000Z'),
    );
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.String);

    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('1700000000');
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.Number);

    store.dispatch(toIso!);
    const backToSeconds =
      inspectorExtrasTimestampToggleTransform.buildTransaction({
        reader: store.reader,
        store,
        selection,
      });
    expect(backToSeconds).not.toBeNull();
    expect(backToSeconds!.steps[0]).toMatchObject({
      type: 'SetScalar',
      nodeId,
      value: '1700000000',
      subKind: ScalarSubKind.Number,
    });
    store.dispatch(backToSeconds!);
    expect(store.reader.rawText(nodeId)).toBe('1700000000');
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.Number);
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('2023-11-14T22:13:20.000Z'),
    );
  });

  it('timestamp toggle handles Unix ms and rejects non-timestamps', () => {
    const msStore = makeScalarStore(
      '1700000000123',
      ScalarSubKind.Number,
    );
    const msSelection = selectionAt(msStore.nodeId);
    const msTx = inspectorExtrasTimestampToggleTransform.buildTransaction({
      reader: msStore.store.reader,
      store: msStore.store,
      selection: msSelection,
    });
    expect(msTx!.steps[0]).toMatchObject({
      value: JSON.stringify('2023-11-14T22:13:20.123Z'),
      subKind: ScalarSubKind.String,
    });
    runTransform(msStore.store, msSelection, inspectorExtrasTimestampToggleTransform);
    expect(msStore.store.reader.rawText(msStore.nodeId)).toBe(
      JSON.stringify('2023-11-14T22:13:20.123Z'),
    );

    const plainString = makeScalarStore('"hello"');
    expect(
      inspectorExtrasTimestampToggleTransform.canApply({
        reader: plainString.store.reader,
        store: plainString.store,
        selection: selectionAt(plainString.nodeId),
      }),
    ).toBe(false);
    const plainNumber = makeScalarStore('42', ScalarSubKind.Number);
    expect(
      inspectorExtrasTimestampToggleTransform.canApply({
        reader: plainNumber.store.reader,
        store: plainNumber.store,
        selection: selectionAt(plainNumber.nodeId),
      }),
    ).toBe(false);
  });
});

interface TestHarness {
  readonly rootCtx: Context;
  readonly facets: FacetRegistry;
  readonly i18n: I18nRegistry;
  readonly mounted: MountedExtension;
  readonly notifications: string[];
  readonly panel: ExtensionSidebarPanel;
  wasPanelUnregistered(): boolean;
}

interface WorkbenchSignalsOverride {
  readonly store: WorkbenchService['store'];
  readonly rev?: WorkbenchService['rev'];
  readonly selection?: WorkbenchService['selection'];
}

function setupExtension(
  store: DocStore,
  options?: {
    mode?: 'workbench' | 'direct';
    workbenchSignals?: WorkbenchSignalsOverride;
  },
): TestHarness {
  const rootCtx = new Context('inspector-extras-test');
  const facets = new FacetRegistry(rootCtx);
  const i18n = new I18nRegistry();
  const focus = new FocusStack();
  rootCtx.provideService(FacetRegistryKey, facets);
  rootCtx.provideService(I18nRegistryKey, i18n);
  rootCtx.provideService(FocusStackKey, focus);
  rootCtx.provideService(DocStoreKey, store);

  const mode = options?.mode ?? 'workbench';
  if (mode === 'workbench') {
    const storeSignal = signal(store);
    const fileName = signal('test.json');
    const activeCodecId = signal('json');
    const workbench: WorkbenchService = {
      store: options?.workbenchSignals?.store ?? storeSignal,
      rev: options?.workbenchSignals?.rev ?? store.revSignal,
      selection: options?.workbenchSignals?.selection ?? store.selection,
      fileName,
      activeCodecId,
      loadDocumentBytes() {},
      exportDocumentBytes() {
        return new Uint8Array(0);
      },
      jumpToNode() {},
    };
    rootCtx.provideService(WorkbenchServiceKey, workbench);
  }

  const uiKey = createServiceKey<{
    registerSidebarPanel(panel: ExtensionSidebarPanel): Disposer;
    notify(message: string, opts?: ExtensionNotifyOptions): void;
  }>('typetree.ui');
  const notifications: string[] = [];
  let registeredPanel: ExtensionSidebarPanel | undefined;
  let panelUnregistered = false;
  rootCtx.provideService(uiKey, {
    registerSidebarPanel(panel) {
      registeredPanel = panel;
      return () => {
        panelUnregistered = true;
      };
    },
    notify(message) {
      notifications.push(message);
    },
  });

  const mounted = createInspectorExtrasExtension().mount(rootCtx);
  return {
    rootCtx,
    facets,
    i18n,
    mounted,
    notifications,
    get panel(): ExtensionSidebarPanel {
      if (registeredPanel === undefined) {
        throw new Error('Panel was not registered');
      }
      return registeredPanel;
    },
    wasPanelUnregistered() {
      return panelUnregistered;
    },
  };
}

class MockTextNode {
  readonly nodeType = 3;
  parentNode: MockElement | null = null;
  data: string;
  constructor(data: string) {
    this.data = data;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(value: string) {
    this.data = value;
  }
  remove(): void {
    if (this.parentNode !== null) this.parentNode.removeChild(this);
  }
}

class MockElement {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly ownerDocument: MockDocument;
  parentNode: MockElement | null = null;
  children: Array<MockElement | MockTextNode> = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  private readonly listeners = new Map<
    string,
    Array<(event: unknown) => void>
  >();
  private classNameValue = '';
  private textValue = '';
  private innerHtmlValue = '';

  constructor(doc: MockDocument, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return this.classNameValue;
  }

  set className(value: string) {
    this.classNameValue = value;
    this.attributes.set('class', value);
  }

  get textContent(): string {
    if (this.children.length > 0) {
      return this.children.map((child) => child.textContent).join('');
    }
    return this.textValue;
  }

  set textContent(value: string) {
    this.children = [];
    this.textValue = value;
    this.innerHtmlValue = '';
  }

  get innerHTML(): string {
    return this.innerHtmlValue;
  }

  set innerHTML(value: string) {
    this.innerHtmlValue = value;
    this.children = [];
    this.textValue = value.replace(/<[^>]*>/g, '');
  }

  getAttribute(name: string): string | null {
    const value = this.attributes.get(name);
    return value === undefined ? null : value;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'class') this.classNameValue = value;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild<T extends MockElement | MockTextNode>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement | MockTextNode): void {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
  }

  replaceChildren(...nodes: Array<MockElement | MockTextNode | string>): void {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.textValue = '';
    this.innerHtmlValue = '';
    for (const node of nodes) {
      if (typeof node === 'string') {
        this.appendChild(new MockTextNode(node));
      } else {
        this.appendChild(node);
      }
    }
  }

  remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
      this.parentNode = null;
    }
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let list = this.listeners.get(type);
    if (list === undefined) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type);
    if (list === undefined) return;
    const index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  }

  click(): void {
    const list = this.listeners.get('click');
    if (list === undefined) return;
    for (const listener of [...list]) {
      listener({ type: 'click', target: this, preventDefault() {} });
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.length ?? 0;
  }
}

class MockDocument {
  createElement(tag: string): MockElement {
    return new MockElement(this, tag);
  }
}

function findAllElements(
  root: MockElement,
  predicate: (element: MockElement) => boolean,
): MockElement[] {
  const result: MockElement[] = [];
  const visit = (parent: MockElement): void => {
    for (const node of parent.children) {
      if (node instanceof MockElement) {
        if (predicate(node)) result.push(node);
        visit(node);
      }
    }
  };
  visit(root);
  return result;
}

function findOne(
  root: MockElement,
  predicate: (element: MockElement) => boolean,
): MockElement | null {
  return findAllElements(root, predicate)[0] ?? null;
}

function findCard(root: MockElement, card: string): MockElement | null {
  return findOne(root, (el) => el.getAttribute('data-card') === card);
}

function findAction(root: MockElement, action: string): MockElement | null {
  return findOne(root, (el) => el.getAttribute('data-action') === action);
}

function findField(root: MockElement, field: string): MockElement | null {
  return findOne(root, (el) => el.getAttribute('data-field') === field);
}

function fieldText(root: MockElement, field: string): string | null {
  const element = findField(root, field);
  if (element === null) return null;
  const value = findOne(
    element,
    (el) => el.className === 'tt-ie-value' || el.className === 'tt-ie-pre',
  );
  return value === null ? element.textContent : value.textContent;
}

function panelRoot(host: MockElement): MockElement {
  const root = findOne(host, (el) => el.className === 'tt-ie');
  if (root === null) throw new Error('Panel root not found');
  return root;
}

function mountPanel(
  harness: TestHarness,
): { host: MockElement; dispose: () => void } {
  const doc = new MockDocument();
  const host = new MockElement(doc, 'div');
  const result = harness.panel.mount?.(
    host as unknown as ExtensionHostElement,
  );
  expect(typeof result).toBe('function');
  return { host, dispose: result as () => void };
}

function attachStoreSelection(
  store: DocStore,
  nodeId: NodeId,
): void {
  store.setSelection(nodeSelection(nodeId));
}

describe('Extension registration and commands', () => {
  it('registers transforms, commands, i18n, and the sidebar panel', () => {
    const { store } = makeScalarStore('"hello"');
    const harness = setupExtension(store);
    expect(harness.mounted.id).toBe('@typetree/plugin-inspector-extras');
    expect(harness.mounted.version).toBe('2.0.0-alpha.0');
    expect(harness.mounted.capabilities.commands).toBe(3);
    expect(harness.mounted.capabilities.panels).toBe(1);
    expect(harness.panel.id).toBe('inspector-extras');
    expect(harness.panel.title).toBe('Value Decoders');
    expect(harness.panel.icon).toBe('sparkles');
    expect(harness.panel.order).toBe(40);
    expect(harness.i18n.t('inspectorExtras.transform.base64Decode')).toBe(
      'Decode Base64',
    );
    expect(harness.i18n.t('inspectorExtras.transform.base64Encode')).toBe(
      'Encode Base64',
    );
    expect(harness.i18n.t('inspectorExtras.transform.timestampToggle')).toBe(
      'Toggle Timestamp',
    );
    harness.i18n.setLocale('zh-CN');
    expect(harness.i18n.t('inspectorExtras.transform.base64Decode')).toBe(
      '解码 Base64',
    );
    expect(INSPECTOR_EXTRAS_I18N_EN['inspectorExtras.command.decodeBase64']).toBeTruthy();
    expect(INSPECTOR_EXTRAS_I18N_ZH['inspectorExtras.panel.title']).toBe('值解码器');
    expect(inspectorExtrasPluginExtension.id).toBe(
      '@typetree/plugin-inspector-extras',
    );
    harness.mounted.dispose();
    expect(harness.wasPanelUnregistered()).toBe(true);
  });

  it('executes decodeBase64, encodeBase64, and toggleTimestamp commands with undo', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    const harness = setupExtension(store);
    attachStoreSelection(store, nodeId);
    const commands = getCommands(harness.facets);
    const decode = commands.find((cmd) => cmd.id === 'inspectorExtras.decodeBase64');
    const encode = commands.find((cmd) => cmd.id === 'inspectorExtras.encodeBase64');
    const toggle = commands.find((cmd) => cmd.id === 'inspectorExtras.toggleTimestamp');
    expect(decode).toBeDefined();
    expect(encode).toBeDefined();
    expect(toggle).toBeDefined();

    expect(
      decode!.execute({ ctx: harness.mounted.context, store }),
    ).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"hello world"');
    expect(harness.notifications).toHaveLength(1);
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"aGVsbG8gd29ybGQ="');

    expect(
      encode!.execute({ ctx: harness.mounted.context, store }),
    ).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify(encodeBase64Utf8('aGVsbG8gd29ybGQ=')),
    );
    expect(harness.notifications).toHaveLength(2);
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"aGVsbG8gd29ybGQ="');

    const timestampStore = makeScalarStore('1700000000', ScalarSubKind.Number);
    const tsHarness = setupExtension(timestampStore.store);
    attachStoreSelection(timestampStore.store, timestampStore.nodeId);
    const tsCommands = getCommands(tsHarness.facets);
    const tsToggle = tsCommands.find(
      (cmd) => cmd.id === 'inspectorExtras.toggleTimestamp',
    );
    expect(tsToggle).toBeDefined();
    expect(
      tsToggle!.execute({
        ctx: tsHarness.mounted.context,
        store: timestampStore.store,
      }),
    ).toBe(true);
    expect(timestampStore.store.reader.rawText(timestampStore.nodeId)).toBe(
      JSON.stringify('2023-11-14T22:13:20.000Z'),
    );
    expect(tsHarness.notifications).toHaveLength(1);
    expect(timestampStore.store.history.undo()).toBe(true);

    const noSelection = makeScalarStore('"hello"');
    const noSelHarness = setupExtension(noSelection.store);
    const noSelCommands = getCommands(noSelHarness.facets);
    const noSelEncode = noSelCommands.find(
      (cmd) => cmd.id === 'inspectorExtras.encodeBase64',
    );
    expect(
      noSelEncode!.execute({
        ctx: noSelHarness.mounted.context,
        store: noSelection.store,
      }),
    ).toBe(false);
    expect(noSelHarness.notifications).toHaveLength(0);
  });

  it('resolves commands through WorkbenchService selection signals', () => {
    const { store, nodeId } = makeScalarStore('1700000000', ScalarSubKind.Number);
    const selectionSignal = signal<SemanticSelection | null>(
      nodeSelection(nodeId),
    );
    const revSignal = signal(store.rev);
    const storeSignal = signal(store);
    const harness = setupExtension(store, {
      workbenchSignals: {
        store: storeSignal,
        rev: revSignal,
        selection: selectionSignal,
      },
    });
    const toggle = getCommands(harness.facets).find(
      (cmd) => cmd.id === 'inspectorExtras.toggleTimestamp',
    );
    expect(toggle).toBeDefined();
    expect(
      toggle!.execute({ ctx: harness.mounted.context }),
    ).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('2023-11-14T22:13:20.000Z'),
    );
    expect(harness.notifications).toHaveLength(1);
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('1700000000');
  });

  it('works without WorkbenchService using DocStoreKey and store selection', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    const harness = setupExtension(store, { mode: 'direct' });
    attachStoreSelection(store, nodeId);
    const decode = getCommands(harness.facets).find(
      (cmd) => cmd.id === 'inspectorExtras.decodeBase64',
    );
    expect(decode).toBeDefined();
    expect(
      decode!.execute({ ctx: harness.mounted.context }),
    ).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"hello world"');
  });
});

describe('Sidebar panel DOM rendering and interaction', () => {
  it('renders JWT cards with status pill, JSON, and expiry', () => {
    const now = Date.now();
    const exp = Math.floor(now / 1000) + 2 * 60 * 60;
    const token = makeJwt(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'alice', name: '世界 🚀', exp },
    );
    const { store, nodeId } = makeScalarStore(JSON.stringify(token));
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    const root = panelRoot(host);
    const card = findCard(root, 'jwt');
    expect(card).not.toBeNull();
    expect(findField(root, 'algorithm')?.textContent).toBe('HS256');
    const pill = findOne(
      card!,
      (el) => el.getAttribute('data-status') === 'VALID',
    );
    expect(pill?.textContent).toBe('VALID');
    expect(findField(root, 'jwt-header')?.textContent).toContain('"alg": "HS256"');
    expect(findField(root, 'jwt-payload')?.textContent).toContain('世界 🚀');
    expect(fieldText(root, 'expiry-iso')).toBe(
      new Date(exp * 1000).toISOString(),
    );
    expect(fieldText(root, 'expiry-delta')).toMatch(/in \d+h/);
    expect(host.children.some((c) => c instanceof MockElement && c.tagName === 'STYLE')).toBe(true);
    dispose();
  });

  it('renders Base64 preview and decodes in place on click', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    const root = panelRoot(host);
    const card = findCard(root, 'base64');
    expect(card).not.toBeNull();
    expect(fieldText(root, 'byte-length')).toBe('11');
    expect(fieldText(root, 'preview')).toBe('hello world');
    const button = findAction(root, 'decode-base64');
    expect(button).not.toBeNull();
    expect(button!.textContent).toBe('Decode in Place');
    button!.click();
    expect(store.reader.rawText(nodeId)).toBe('"hello world"');
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.String);
    expect(harness.notifications).toHaveLength(1);
    expect(harness.notifications[0]).toContain('Decoded');

    const rerendered = panelRoot(host);
    expect(findCard(rerendered, 'base64')).toBeNull();
    expect(findCard(rerendered, 'empty')).not.toBeNull();
    const encodeButton = findAction(rerendered, 'encode-base64');
    expect(encodeButton).not.toBeNull();
    encodeButton!.click();
    expect(store.reader.rawText(nodeId)).toBe('"aGVsbG8gd29ybGQ="');
    expect(harness.notifications).toHaveLength(2);
    const afterEncode = panelRoot(host);
    expect(findCard(afterEncode, 'base64')).not.toBeNull();
    expect(afterEncode.textContent).toContain('hello world');
    dispose();
  });

  it('renders Timestamp card and toggles Unix <-> ISO on Convert click', () => {
    const { store, nodeId } = makeScalarStore(
      '1700000000',
      ScalarSubKind.Number,
    );
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    let root = panelRoot(host);
    expect(findCard(root, 'timestamp')).not.toBeNull();
    expect(fieldText(root, 'source-format')).toBe('unix-s');
    expect(fieldText(root, 'utc-iso')).toBe('2023-11-14T22:13:20.000Z');
    expect(fieldText(root, 'unix-seconds')).toBe('1700000000');
    expect(fieldText(root, 'unix-millis')).toBe('1700000000000');
    expect(fieldText(root, 'local')).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(fieldText(root, 'relative')).toBeTruthy();
    const convert = findAction(root, 'toggle-timestamp');
    expect(convert).not.toBeNull();
    expect(convert!.textContent).toBe('Convert');
    convert!.click();
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('2023-11-14T22:13:20.000Z'),
    );
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.String);
    expect(harness.notifications).toHaveLength(1);

    root = panelRoot(host);
    expect(fieldText(root, 'source-format')).toBe('iso-8601');
    const convertBack = findAction(root, 'toggle-timestamp');
    convertBack!.click();
    expect(store.reader.rawText(nodeId)).toBe('1700000000');
    expect(store.reader.subKind(nodeId)).toBe(ScalarSubKind.Number);
    expect(harness.notifications).toHaveLength(2);
    dispose();
  });

  it('renders Color card with swatch, hex, luminance, and WCAG badges', () => {
    const { store, nodeId } = makeScalarStore('"#ffffff"');
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    const root = panelRoot(host);
    const card = findCard(root, 'color');
    expect(card).not.toBeNull();
    const swatch = findField(root, 'swatch');
    expect(swatch?.style.background).toBe('rgb(255, 255, 255)');
    expect(fieldText(root, 'hex')).toBe('#ffffff');
    expect(fieldText(root, 'css-color')).toBe('rgb(255, 255, 255)');
    expect(fieldText(root, 'luminance')).toBe('1.0000');
    const darkRow = findField(root, 'contrast-dark');
    expect(darkRow?.textContent).toContain('18.24:1');
    expect(
      findOne(darkRow!, (el) => el.getAttribute('data-rating-dark') === 'AAA'),
    ).not.toBeNull();
    const lightRow = findField(root, 'contrast-light');
    expect(
      findOne(lightRow!, (el) => el.getAttribute('data-rating-light') === 'FAIL'),
    ).not.toBeNull();
    dispose();
  });

  it('renders URL card with parts and a 2-column query param table', () => {
    const { store, nodeId } = makeScalarStore(
      JSON.stringify(
        'https://example.com:8443/api/v1/items?tag=one&tag=two&q=hello%20world#section',
      ),
    );
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    const root = panelRoot(host);
    expect(findCard(root, 'url')).not.toBeNull();
    expect(fieldText(root, 'protocol')).toBe('https:');
    expect(fieldText(root, 'host')).toBe('example.com:8443');
    expect(fieldText(root, 'pathname')).toBe('/api/v1/items');
    expect(fieldText(root, 'hash')).toBe('#section');
    const rows = findAllElements(
      root,
      (el) => el.tagName === 'TR' && el.getAttribute('data-query-key') !== null,
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]!.getAttribute('data-query-key')).toBe('tag');
    expect(rows[2]!.textContent).toContain('hello world');
    const cellsInRow = findAllElements(
      rows[0]!,
      (el) => el.tagName === 'TD',
    );
    expect(cellsInRow).toHaveLength(2);
    dispose();
  });

  it('renders the empty hint card with supported formats and conditional encode button', () => {
    const plain = makeScalarStore('"just some text"');
    plain.store.setSelection(nodeSelection(plain.nodeId));
    const harness = setupExtension(plain.store);
    const { host, dispose } = mountPanel(harness);
    let root = panelRoot(host);
    expect(findCard(root, 'empty')).not.toBeNull();
    const formats = findAllElements(
      root,
      (el) => el.getAttribute('data-format') !== null,
    ).map((el) => el.textContent);
    expect(formats).toEqual(['JWT', 'Base64', 'Timestamp', 'Color', 'URL']);
    expect(findAction(root, 'encode-base64')?.textContent).toBe('Encode Base64');
    dispose();

    const untouched = makeScalarStore('"plain"');
    const harness2 = setupExtension(untouched.store);
    const mounted2 = mountPanel(harness2);
    root = panelRoot(mounted2.host);
    expect(findCard(root, 'empty')).not.toBeNull();
    expect(findAction(root, 'encode-base64')).toBeNull();
    mounted2.dispose();
  });

  it('reacts to selection and document mutations and switches stores cleanly', () => {
    const storeA = makeScalarStore('"aGVsbG8gd29ybGQ="');
    const storeB = makeScalarStore('"#ff0000"');
    const storeSignal = signal<DocStore>(storeA.store);
    const revSignal = signal(0);
    const selectionSignal = signal<SemanticSelection | null>(
      nodeSelection(storeA.nodeId),
    );
    const harness = setupExtension(storeA.store, {
      workbenchSignals: {
        store: storeSignal,
        rev: revSignal,
        selection: selectionSignal,
      },
    });
    const { host, dispose } = mountPanel(harness);
    let root = panelRoot(host);
    expect(findCard(root, 'base64')).not.toBeNull();

    selectionSignal(null);
    root = panelRoot(host);
    expect(findCard(root, 'empty')).not.toBeNull();

    selectionSignal(nodeSelection(storeA.nodeId));
    root = panelRoot(host);
    expect(findCard(root, 'base64')).not.toBeNull();

    storeA.store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId: storeA.nodeId,
          value: JSON.stringify('#00ff00'),
          subKind: ScalarSubKind.String,
        },
      ],
      label: 'Change scalar',
    });
    root = panelRoot(host);
    expect(findCard(root, 'color')).not.toBeNull();
    expect(fieldText(root, 'hex')).toBe('#00ff00');

    storeSignal(storeB.store);
    selectionSignal(nodeSelection(storeB.nodeId));
    root = panelRoot(host);
    expect(findCard(root, 'color')).not.toBeNull();
    expect(fieldText(root, 'hex')).toBe('#ff0000');

    storeB.store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId: storeB.nodeId,
          value: JSON.stringify('#0000ff'),
          subKind: ScalarSubKind.String,
        },
      ],
      label: 'Change second store scalar',
    });
    root = panelRoot(host);
    expect(fieldText(root, 'hex')).toBe('#0000ff');

    // Mutating the old store must not affect the panel after switching.
    storeA.store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId: storeA.nodeId,
          value: JSON.stringify('#123456'),
          subKind: ScalarSubKind.String,
        },
      ],
      label: 'Old store mutation',
    });
    root = panelRoot(host);
    expect(fieldText(root, 'hex')).toBe('#0000ff');
    dispose();
  });

  it('detaches subscriptions, removes listeners, and clears DOM on dispose', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    const root = panelRoot(host);
    const button = findAction(root, 'decode-base64');
    expect(button).not.toBeNull();
    expect(button!.listenerCount('click')).toBe(1);
    dispose();
    expect(button!.listenerCount('click')).toBe(0);
    expect(host.children).toHaveLength(0);
    expect(host.innerHTML).toBe('');

    // No live subscriptions or listeners remain after dispose.
    store.setSelection(null);
    store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId,
          value: '"#ff0000"',
          subKind: ScalarSubKind.String,
        },
      ],
      label: 'Mutate after dispose',
    });
    expect(host.children).toHaveLength(0);
    expect(host.innerHTML).toBe('');
    expect(harness.notifications).toHaveLength(0);
  });

  it('auto-disposes a mounted panel when the extension itself is disposed', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host } = mountPanel(harness);
    const root = panelRoot(host);
    const button = findAction(root, 'decode-base64');
    expect(button?.listenerCount('click')).toBe(1);

    harness.mounted.dispose();
    expect(button?.listenerCount('click')).toBe(0);
    expect(host.children).toHaveLength(0);
    expect(host.innerHTML).toBe('');
  });

  it('supports a minimal ExtensionHostElement stub via innerHTML fallback', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const stub = {
      textContent: '',
      innerHTML: '',
      className: '',
      attrs: new Map<string, string>(),
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      },
      setAttribute(name: string, value: string): void {
        this.attrs.set(name, value);
      },
      removeAttribute(name: string): void {
        this.attrs.delete(name);
      },
      replaceChildren(...nodes: string[]): void {
        this.textContent = nodes.join('');
        this.innerHTML = '';
      },
    };
    const dispose = harness.panel.mount?.(
      stub as unknown as ExtensionHostElement,
    );
    expect(typeof dispose).toBe('function');
    expect(stub.innerHTML).toContain('tt-ie');
    expect(stub.innerHTML).toContain('data-card="base64"');
    expect(stub.innerHTML).toContain('hello world');
    store.setSelection(nodeSelection(nodeId));
    (dispose as () => void)();
    expect(stub.innerHTML).toBe('');
    expect(stub.textContent).toBe('');
  });
});

function getCommands(facets: FacetRegistry): readonly CommandDefinition[] {
  return facets.query(CommandFacet, NodeKind.Scalar);
}
