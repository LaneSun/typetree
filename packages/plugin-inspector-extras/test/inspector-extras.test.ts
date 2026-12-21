import { describe, expect, it } from 'vitest';
import {
  CommandFacet,
  Context,
  DocStore,
  DocStoreKey,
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
  TransformFacet,
  UiShellHostKey,
  WorkbenchServiceKey,
  ensureWorkbenchExtensionHost,
  extensionSdkHelpers,
  resolveLocalizedText,
  signal,
  type CommandDefinition,
  type CellSelection,
  type Disposer,
  type ExtensionAPI,
  type ExtensionHostElement,
  type ExtensionMenuItemDescriptor,
  type ExtensionNotifyOptions,
  type ExtensionSidebarPanel,
  type ExtensionUiShellHost,
  type ExtensionViewDescriptor,
  type MountedExtension,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
  type TransformPlugin,
  type WorkbenchExtensionHost,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import {
  ALL_INSPECTOR_EXTRAS_TRANSFORMS,
  INSPECTOR_EXTRAS_I18N_EN,
  INSPECTOR_EXTRAS_I18N_ZH,
  INSPECTOR_EXTRAS_STRING_TRANSFORMS,
  analyzeSelectedValue,
  buildScalarStringTransformTransaction,
  createInspectorExtrasExtension,
  decodeBase64Utf8,
  decodeColorInsight,
  decodeJwt,
  decodeTimestamp,
  decodeUrlInsight,
  encodeBase64Utf8,
  inspectorExtrasBase64DecodeTransform,
  inspectorExtrasBase64EncodeTransform,
  inspectorExtrasLowercaseTransform,
  inspectorExtrasTimestampToggleTransform,
  inspectorExtrasTrimTransform,
  inspectorExtrasUppercaseTransform,
  inspectorExtrasPluginExtension,
  resolveSelectedNodeId,
  resolveSelectedScalarNodeId,
  serializeNodeToJson,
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

function makeSequenceStore(): { store: DocStore; rootId: NodeId } {
  const segments = ['"hello"', '42', 'true', 'false', 'null', '[]', '{}'];
  const starts: number[] = [];
  let offset = 0;
  for (const segment of segments) {
    starts.push(offset);
    offset += segment.length;
  }
  const source = encoder.encode(segments.join(''));
  const builder = new TapeBuilder();
  const rootId = builder.addContainer(NodeKind.Sequence, 0, source.length);
  const addLeaf = (
    subKind: ScalarSubKind,
    index: number,
  ): NodeId =>
    builder.addScalar(
      subKind,
      starts[index]!,
      starts[index]! + segments[index]!.length,
    );
  builder.appendChild(rootId, addLeaf(ScalarSubKind.String, 0));
  builder.appendChild(rootId, addLeaf(ScalarSubKind.Number, 1));
  builder.appendChild(rootId, addLeaf(ScalarSubKind.BoolTrue, 2));
  builder.appendChild(rootId, addLeaf(ScalarSubKind.BoolFalse, 3));
  builder.appendChild(rootId, addLeaf(ScalarSubKind.Null, 4));
  builder.appendChild(
    rootId,
    builder.addContainer(
      NodeKind.Sequence,
      starts[5]!,
      starts[5]! + segments[5]!.length,
    ),
  );
  builder.appendChild(
    rootId,
    builder.addContainer(
      NodeKind.Mapping,
      starts[6]!,
      starts[6]! + segments[6]!.length,
    ),
  );
  const finished = builder.finish(rootId);
  return {
    store: DocStore.fromTape(finished.tape, finished.rootId, source),
    rootId,
  };
}

function makeUnpairedMappingStore(): {
  store: DocStore;
  rootId: NodeId;
  alphaValueId: NodeId;
  trailingKeyId: NodeId;
} {
  const keys = new KeyInternTable();
  const source = encoder.encode('"value"');
  const builder = new TapeBuilder();
  const rootId = builder.addContainer(NodeKind.Mapping, 0, source.length);
  const alphaKey = builder.addKey(keys.intern('alpha'), 0, 0);
  const alphaValue = builder.addScalar(
    ScalarSubKind.String,
    0,
    source.length,
  );
  const trailingKey = builder.addKey(keys.intern('trailing'), 0, 0);
  builder.appendChild(rootId, alphaKey);
  builder.appendChild(rootId, alphaValue);
  builder.appendChild(rootId, trailingKey);
  const finished = builder.finish(rootId);
  return {
    store: DocStore.fromTape(
      finished.tape,
      finished.rootId,
      source,
      keys,
    ),
    rootId,
    alphaValueId: alphaValue,
    trailingKeyId: trailingKey,
  };
}

function makeDeepMappingStore(depth: number): {
  store: DocStore;
  rootId: NodeId;
  leafId: NodeId;
} {
  const keys = new KeyInternTable();
  const keyId = keys.intern('a');
  const source = encoder.encode('"leaf"');
  const builder = new TapeBuilder(depth * 2 + 4);
  const mappings: NodeId[] = [];
  for (let i = 0; i < depth; i += 1) {
    mappings.push(builder.addContainer(NodeKind.Mapping, 0, source.length));
  }
  const leafId = builder.addScalar(
    ScalarSubKind.String,
    0,
    source.length,
  );
  for (let i = 0; i < depth; i += 1) {
    const mapping = mappings[i]!;
    const key = builder.addKey(keyId, 0, 0);
    const value = i === depth - 1 ? leafId : mappings[i + 1]!;
    builder.appendChild(mapping, key);
    builder.appendChild(mapping, value);
  }
  const rootId = mappings[0]!;
  const finished = builder.finish(rootId);
  return {
    store: DocStore.fromTape(
      finished.tape,
      finished.rootId,
      source,
      keys,
    ),
    rootId,
    leafId,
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

describe('resolveSelectedNodeId', () => {
  it('resolves any existing node from nodes, text, and cells selections', () => {
    const mapping = makeMappingStore();
    const reader = mapping.store.reader;
    expect(resolveSelectedNodeId(reader, nodeSelection(mapping.rootId))).toBe(
      mapping.rootId,
    );
    expect(resolveSelectedNodeId(reader, nodeSelection(mapping.keyId))).toBe(
      mapping.keyId,
    );
    expect(
      resolveSelectedNodeId(reader, nodeSelection(mapping.alphaValueId)),
    ).toBe(mapping.alphaValueId);

    const fallbackNodes: NodeSelection = {
      type: 'nodes',
      anchorId: mapping.rootId,
      focusId: 0xffff_ffff >>> 0,
      nodeIds: [mapping.rootId],
    };
    expect(resolveSelectedNodeId(reader, fallbackNodes)).toBe(mapping.rootId);

    const textSelection: SemanticSelection = {
      type: 'text',
      nodeId: mapping.betaValueId,
      anchorOffset: 0,
      focusOffset: 0,
    };
    expect(resolveSelectedNodeId(reader, textSelection)).toBe(
      mapping.betaValueId,
    );

    const explicitCell: CellSelection = {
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
    expect(resolveSelectedNodeId(reader, explicitCell)).toBe(
      mapping.alphaValueId,
    );

    const lookedUpCell: CellSelection = {
      type: 'cells',
      containerId: mapping.rootId,
      anchor: { rowId: mapping.rootId, colKey: 'beta' },
      focus: { rowId: mapping.rootId, colKey: 'beta' },
    };
    expect(resolveSelectedNodeId(reader, lookedUpCell)).toBe(
      mapping.betaValueId,
    );
  });

  it('returns NONE_ID for null, slot, and nonexistent node selections', () => {
    const mapping = makeMappingStore();
    const reader = mapping.store.reader;
    expect(resolveSelectedNodeId(reader, null)).toBe(0xffff_ffff >>> 0);
    expect(resolveSelectedNodeId(reader, nodeSelection(9999))).toBe(
      0xffff_ffff >>> 0,
    );
    const slotSelection: SemanticSelection = {
      type: 'slot',
      parentId: mapping.rootId,
      index: 0,
    };
    expect(resolveSelectedNodeId(reader, slotSelection)).toBe(
      0xffff_ffff >>> 0,
    );
    const missingCell: CellSelection = {
      type: 'cells',
      containerId: mapping.rootId,
      anchor: { rowId: mapping.rootId, colKey: 'missing' },
      focus: { rowId: mapping.rootId, colKey: 'missing' },
    };
    expect(resolveSelectedNodeId(reader, missingCell)).toBe(
      0xffff_ffff >>> 0,
    );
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

describe('String transforms and JSON serialization', () => {
  it('exports string transforms with stable ids, labels, canApply, and transforms', () => {
    expect(ALL_INSPECTOR_EXTRAS_TRANSFORMS).toHaveLength(3);
    expect(INSPECTOR_EXTRAS_STRING_TRANSFORMS).toHaveLength(3);
    expect(Object.isFrozen(INSPECTOR_EXTRAS_STRING_TRANSFORMS)).toBe(true);
    expect(inspectorExtrasUppercaseTransform.id).toBe(
      'typetree.inspector-extras.uppercase',
    );
    expect(inspectorExtrasUppercaseTransform.labelKey).toBe(
      'inspectorExtras.transform.uppercase',
    );
    expect(inspectorExtrasLowercaseTransform.id).toBe(
      'typetree.inspector-extras.lowercase',
    );
    expect(inspectorExtrasLowercaseTransform.labelKey).toBe(
      'inspectorExtras.transform.lowercase',
    );
    expect(inspectorExtrasTrimTransform.id).toBe(
      'typetree.inspector-extras.trim',
    );
    expect(inspectorExtrasTrimTransform.labelKey).toBe(
      'inspectorExtras.transform.trim',
    );

    const { store, nodeId } = makeScalarStore('"  Hello World  "');
    const baseSelection = selectionAt(nodeId);
    for (const transform of INSPECTOR_EXTRAS_STRING_TRANSFORMS) {
      expect(
        transform.canApply({
          reader: store.reader,
          store,
          selection: baseSelection,
        }),
      ).toBe(true);
      const tx = transform.buildTransaction({
        reader: store.reader,
        store,
        selection: baseSelection,
      });
      expect(tx).not.toBeNull();
      expect(tx!.steps).toHaveLength(1);
      expect(tx!.steps[0]).toMatchObject({
        type: 'SetScalar',
        nodeId,
        subKind: ScalarSubKind.String,
      });
      expect(tx!.origin).toBe('inspector-extras');
    }

    const numberStore = makeScalarStore('42', ScalarSubKind.Number);
    const mapping = makeMappingStore();
    for (const transform of INSPECTOR_EXTRAS_STRING_TRANSFORMS) {
      expect(
        transform.canApply({
          reader: numberStore.store.reader,
          store: numberStore.store,
          selection: selectionAt(numberStore.nodeId),
        }),
      ).toBe(false);
      expect(
        transform.canApply({
          reader: store.reader,
          store,
          selection: null,
        }),
      ).toBe(false);
      expect(
        transform.canApply({
          reader: mapping.store.reader,
          store: mapping.store,
          selection: selectionAt(mapping.rootId),
        }),
      ).toBe(false);
      expect(
        transform.canApply({
          reader: mapping.store.reader,
          store: mapping.store,
          selection: selectionAt(mapping.keyId),
        }),
      ).toBe(false);
      expect(
        transform.buildTransaction({
          reader: numberStore.store.reader,
          store: numberStore.store,
          selection: selectionAt(numberStore.nodeId),
        }),
      ).toBeNull();
    }
  });

  it('validates targets in buildScalarStringTransformTransaction', () => {
    const mapping = makeMappingStore();
    const valid = buildScalarStringTransformTransaction(
      mapping.store.reader,
      mapping.alphaValueId,
      (value) => value.toUpperCase(),
      'Uppercase',
    );
    expect(valid).not.toBeNull();
    expect(valid!.label).toBe('Uppercase');
    expect(valid!.origin).toBe('inspector-extras');
    expect(valid!.steps).toHaveLength(1);
    expect(valid!.steps[0]).toMatchObject({
      type: 'SetScalar',
      nodeId: mapping.alphaValueId,
      value: JSON.stringify('HELLO WORLD'),
      subKind: ScalarSubKind.String,
    });

    expect(
      buildScalarStringTransformTransaction(
        mapping.store.reader,
        0xffff_ffff >>> 0,
        (value) => value,
        'Noop',
      ),
    ).toBeNull();
    expect(
      buildScalarStringTransformTransaction(
        mapping.store.reader,
        9999,
        (value) => value,
        'Noop',
      ),
    ).toBeNull();
    expect(
      buildScalarStringTransformTransaction(
        mapping.store.reader,
        mapping.rootId,
        (value) => value,
        'Noop',
      ),
    ).toBeNull();
    expect(
      buildScalarStringTransformTransaction(
        mapping.store.reader,
        mapping.keyId,
        (value) => value,
        'Noop',
      ),
    ).toBeNull();

    const numeric = makeScalarStore('42', ScalarSubKind.Number);
    expect(
      buildScalarStringTransformTransaction(
        numeric.store.reader,
        numeric.nodeId,
        (value) => value,
        'Noop',
      ),
    ).toBeNull();
  });

  it('applies uppercase, lowercase, and trim transforms with undo and redo', () => {
    const { store, nodeId } = makeScalarStore('"  Hello World  "');
    const selection = selectionAt(nodeId);
    const run = (transform: TransformPlugin): void => {
      const tx = transform.buildTransaction({
        reader: store.reader,
        store,
        selection,
      });
      expect(tx).not.toBeNull();
      store.dispatch(tx!);
    };

    run(inspectorExtrasUppercaseTransform);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  HELLO WORLD  '),
    );
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"  Hello World  "');
    expect(store.history.redo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  HELLO WORLD  '),
    );
    expect(store.history.undo()).toBe(true);

    run(inspectorExtrasLowercaseTransform);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  hello world  '),
    );
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"  Hello World  "');

    run(inspectorExtrasTrimTransform);
    expect(store.reader.rawText(nodeId)).toBe(JSON.stringify('Hello World'));
    expect(store.history.undo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe('"  Hello World  "');
    expect(store.history.redo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(JSON.stringify('Hello World'));
  });

  it('serializes scalar nodes and keys to JSON', () => {
    const stringStore = makeScalarStore('"hello \\"world\\""');
    expect(
      serializeNodeToJson(stringStore.store.reader, stringStore.nodeId),
    ).toBe('"hello \\"world\\""');

    const numberStore = makeScalarStore('42', ScalarSubKind.Number);
    expect(
      serializeNodeToJson(numberStore.store.reader, numberStore.nodeId),
    ).toBe('42');

    const bigIntStore = makeScalarStore(
      '1700000000000',
      ScalarSubKind.BigInt,
    );
    expect(
      serializeNodeToJson(bigIntStore.store.reader, bigIntStore.nodeId),
    ).toBe('1700000000000');

    const emptyNumber = makeScalarStore('   ', ScalarSubKind.Number);
    expect(
      serializeNodeToJson(emptyNumber.store.reader, emptyNumber.nodeId),
    ).toBe('0');

    const boolTrue = makeScalarStore('true', ScalarSubKind.BoolTrue);
    expect(serializeNodeToJson(boolTrue.store.reader, boolTrue.nodeId)).toBe(
      'true',
    );
    const boolFalse = makeScalarStore('false', ScalarSubKind.BoolFalse);
    expect(serializeNodeToJson(boolFalse.store.reader, boolFalse.nodeId)).toBe(
      'false',
    );
    const nullStore = makeScalarStore('null', ScalarSubKind.Null);
    expect(serializeNodeToJson(nullStore.store.reader, nullStore.nodeId)).toBe(
      'null',
    );

    const mapping = makeMappingStore();
    expect(
      serializeNodeToJson(mapping.store.reader, mapping.keyId),
    ).toBe('"alpha"');
    expect(
      serializeNodeToJson(mapping.store.reader, 0xffff_ffff >>> 0),
    ).toBeNull();
    expect(
      serializeNodeToJson(mapping.store.reader, 9999),
    ).toBeNull();
  });

  it('serializes sequences and mappings with 2-space pretty JSON and ignores trailing keys', () => {
    const sequence = makeSequenceStore();
    expect(
      serializeNodeToJson(sequence.store.reader, sequence.rootId),
    ).toBe(
      JSON.stringify(
        ['hello', 42, true, false, null, [], {}],
        null,
        2,
      ),
    );

    const mapping = makeMappingStore();
    expect(
      serializeNodeToJson(mapping.store.reader, mapping.rootId),
    ).toBe(
      JSON.stringify(
        { alpha: 'hello world', beta: 1700000000 },
        null,
        2,
      ),
    );

    const unpaired = makeUnpairedMappingStore();
    expect(
      serializeNodeToJson(unpaired.store.reader, unpaired.rootId),
    ).toBe(JSON.stringify({ alpha: 'value' }, null, 2));
    expect(
      serializeNodeToJson(unpaired.store.reader, unpaired.trailingKeyId),
    ).toBe('"trailing"');
  });

  it('serializes deep nested trees iteratively without stack overflow', () => {
    const depth = 1600;
    const deep = makeDeepMappingStore(depth);
    const json = serializeNodeToJson(deep.store.reader, deep.rootId);
    expect(json).not.toBeNull();
    expect(json!.startsWith('{\n  "a": {\n    "a": {')).toBe(true);
    expect(json!.match(/"a":/g)).toHaveLength(depth);
    expect(json).toContain('"leaf"');
    const parsed = JSON.parse(json!) as unknown;
    let cursor: unknown = parsed;
    for (let i = 0; i < depth - 1; i += 1) {
      cursor = (cursor as Record<string, unknown>)['a'];
    }
    expect(cursor).toEqual({ a: 'leaf' });
  });
});

interface TestHarness {
  readonly rootCtx: Context;
  readonly facets: FacetRegistry;
  readonly i18n: I18nRegistry;
  readonly mounted: MountedExtension;
  readonly notifications: string[];
  readonly host: WorkbenchExtensionHost;
  readonly view: ExtensionViewDescriptor;
  wasViewUnregistered(): boolean;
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

  const notifications: string[] = [];
  let registeredView: ExtensionViewDescriptor | undefined;
  let viewUnregistered = false;
  const registeredMenuItems = new Map<string, ExtensionMenuItemDescriptor>();
  const ui: ExtensionUiShellHost = {
    registerView(desc) {
      registeredView = desc;
      return () => {
        if (registeredView === desc) registeredView = undefined;
        viewUnregistered = true;
      };
    },
    registerMenuItem(desc) {
      registeredMenuItems.set(desc.id, desc);
      return () => {
        if (registeredMenuItems.get(desc.id) === desc) {
          registeredMenuItems.delete(desc.id);
        }
      };
    },
    notify(message: string, _opts?: ExtensionNotifyOptions) {
      notifications.push(message);
    },
  };
  rootCtx.provideService(UiShellHostKey, ui);

  const mounted = createInspectorExtrasExtension().mount(rootCtx);
  const host = ensureWorkbenchExtensionHost(rootCtx);
  return {
    rootCtx,
    facets,
    i18n,
    mounted,
    notifications,
    host,
    get view(): ExtensionViewDescriptor {
      if (registeredView === undefined) {
        throw new Error('View was not registered');
      }
      return registeredView;
    },
    wasViewUnregistered() {
      return viewUnregistered;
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
  const root = findOne(host, (el) => el.className === 'tt-pane-root tt-ie');
  if (root === null) throw new Error('Panel root not found');
  return root;
}

function mountPanel(
  harness: TestHarness,
): { host: MockElement; dispose: () => void } {
  const doc = new MockDocument();
  const host = new MockElement(doc, 'div');
  const result = harness.view.mount(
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
  it('registers transforms, commands, i18n, view, and context menu items', () => {
    const { store } = makeScalarStore('"hello"');
    const harness = setupExtension(store);
    const view = harness.view;
    expect(harness.mounted.id).toBe('@typetree/plugin-inspector-extras');
    expect(harness.mounted.version).toBe('2.0.0-alpha.0');
    expect(harness.mounted.capabilities.commands).toBe(7);
    expect(harness.mounted.capabilities.panels).toBe(1);
    expect(view.id).toBe('inspector-extras.tools');
    expect(view.containerId).toBe('inspector');
    expect(typeof view.title).toBe('function');
    expect(resolveLocalizedText(view.title)).toBe('Inspector Extras');
    expect(view.icon).toBe('sparkles');
    expect(view.order).toBe(20);
    expect(view.collapsible).toBe(true);
    expect(view.defaultCollapsed).toBe(false);
    expect(view.keepAlive).toBe(true);
    expect(harness.host.getViewsForContainer('inspector')).toContain(view);
    expect(harness.host.views()).toHaveLength(1);

    const transforms = harness.facets.query(TransformFacet, NodeKind.None);
    expect(transforms).toHaveLength(6);
    const transformIds = transforms.map((transform) => transform.id);
    expect(transformIds).toContain(
      'typetree.inspector-extras.base64-decode',
    );
    expect(transformIds).toContain(
      'typetree.inspector-extras.base64-encode',
    );
    expect(transformIds).toContain(
      'typetree.inspector-extras.timestamp-toggle',
    );
    expect(transformIds).toContain('typetree.inspector-extras.uppercase');
    expect(transformIds).toContain('typetree.inspector-extras.lowercase');
    expect(transformIds).toContain('typetree.inspector-extras.trim');

    const menuItems = harness.host.getMenuItemsForLocation('editor/context');
    expect(menuItems.map((item) => item.id).sort()).toEqual(
      [
        'inspector-extras.transform.uppercase',
        'inspector-extras.transform.lowercase',
        'inspector-extras.transform.trim',
        'inspector-extras.decodeBase64',
        'inspector-extras.toggleTimestamp',
        'inspector-extras.copyNodeJson',
      ].sort(),
    );
    expect(menuItems.every((item) => item.group === '5_plugin_transform')).toBe(
      true,
    );
    const byId = new Map(menuItems.map((item) => [item.id, item]));
    expect(byId.get('inspector-extras.transform.uppercase')?.order).toBe(10);
    expect(byId.get('inspector-extras.transform.lowercase')?.order).toBe(20);
    expect(byId.get('inspector-extras.transform.trim')?.order).toBe(30);
    expect(byId.get('inspector-extras.decodeBase64')?.order).toBe(35);
    expect(byId.get('inspector-extras.toggleTimestamp')?.order).toBe(36);
    expect(byId.get('inspector-extras.copyNodeJson')?.order).toBe(40);
    expect(byId.get('inspector-extras.transform.uppercase')?.icon).toBe(
      'sparkles',
    );
    expect(byId.get('inspector-extras.toggleTimestamp')?.icon).toBe('clock');
    expect(byId.get('inspector-extras.copyNodeJson')?.icon).toBe('copy');
    expect(byId.get('inspector-extras.transform.uppercase')?.label?.()).toBe(
      'Transform → UPPERCASE',
    );

    expect(harness.i18n.t('inspectorExtras.panel.title')).toBe(
      'Inspector Extras',
    );
    expect(harness.i18n.t('inspectorExtras.transform.base64Decode')).toBe(
      'Decode Base64',
    );
    expect(harness.i18n.t('inspectorExtras.transform.base64Encode')).toBe(
      'Encode Base64',
    );
    expect(harness.i18n.t('inspectorExtras.transform.timestampToggle')).toBe(
      'Toggle Timestamp',
    );
    expect(harness.i18n.t('inspectorExtras.transform.uppercase')).toBe(
      'UPPERCASE',
    );
    expect(harness.i18n.t('inspectorExtras.transform.lowercase')).toBe(
      'lowercase',
    );
    expect(harness.i18n.t('inspectorExtras.transform.trim')).toBe(
      'Trim Whitespace',
    );
    harness.i18n.setLocale('zh-CN');
    expect(harness.i18n.t('inspectorExtras.panel.title')).toBe('检查器扩展');
    expect(resolveLocalizedText(view.title)).toBe('检查器扩展');
    expect(harness.i18n.t('inspectorExtras.transform.base64Decode')).toBe(
      '解码 Base64',
    );
    expect(harness.i18n.t('inspectorExtras.menu.uppercase')).toBe('转换 → 大写');
    expect(INSPECTOR_EXTRAS_I18N_EN['inspectorExtras.command.decodeBase64']).toBeTruthy();
    expect(INSPECTOR_EXTRAS_I18N_ZH['inspectorExtras.panel.title']).toBe('检查器扩展');
    expect(inspectorExtrasPluginExtension.id).toBe(
      '@typetree/plugin-inspector-extras',
    );
    harness.mounted.dispose();
    expect(harness.wasViewUnregistered()).toBe(true);
    expect(harness.host.views()).toHaveLength(0);
    expect(harness.host.menuItems()).toHaveLength(0);
    expect(getCommands(harness.facets)).toHaveLength(0);
    expect(harness.facets.query(TransformFacet, NodeKind.None)).toHaveLength(0);
    expect(harness.i18n.t('inspectorExtras.panel.title')).toBe(
      'inspectorExtras.panel.title',
    );
  });

  it('falls back to registerSidebarPanel when registerView is unavailable', () => {
    const rootCtx = new Context('legacy-host');
    const facets = new FacetRegistry(rootCtx);
    const i18n = new I18nRegistry();
    rootCtx.provideService(FacetRegistryKey, facets);
    rootCtx.provideService(I18nRegistryKey, i18n);
    const panels: ExtensionSidebarPanel[] = [];
    let disposedPanel = false;
    const api = {
      ctx: rootCtx,
      scope: rootCtx.scope,
      registerI18n(
        locale: string,
        dict: Readonly<Record<string, string>>,
      ): Disposer {
        return i18n.register(locale, dict);
      },
      registerTransform(transform: TransformPlugin): Disposer {
        return facets.register(TransformFacet, transform);
      },
      registerCommand(command: CommandDefinition): Disposer {
        return facets.register(CommandFacet, command);
      },
      registerSidebarPanel(panel: ExtensionSidebarPanel): Disposer {
        panels.push(panel);
        return rootCtx.scope.effect(() => {
          disposedPanel = true;
          const index = panels.indexOf(panel);
          if (index >= 0) panels.splice(index, 1);
        });
      },
      registerMenuItem(): Disposer {
        return () => {};
      },
      notify(): void {},
      effect(disposer: Disposer): Disposer {
        return rootCtx.scope.effect(disposer);
      },
    } as unknown as ExtensionAPI;

    createInspectorExtrasExtension().activate(api, extensionSdkHelpers);
    expect(panels).toHaveLength(1);
    expect(panels[0]!.id).toBe('inspector-extras.tools');
    expect(typeof panels[0]!.title).toBe('function');
    expect(resolveLocalizedText(panels[0]!.title)).toBe('Inspector Extras');
    i18n.setLocale('zh-CN');
    expect(resolveLocalizedText(panels[0]!.title)).toBe('检查器扩展');
    expect(panels[0]!.icon).toBe('sparkles');
    expect(panels[0]!.order).toBe(20);
    expect(typeof panels[0]!.mount).toBe('function');
    rootCtx.scope.dispose();
    expect(disposedPanel).toBe(true);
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

function menuItemsFor(
  harness: TestHarness,
  location: 'editor/context' = 'editor/context',
): readonly ExtensionMenuItemDescriptor[] {
  return harness.host.getMenuItemsForLocation(location);
}

function menuItem(
  harness: TestHarness,
  id: string,
): ExtensionMenuItemDescriptor {
  const item = menuItemsFor(harness).find((entry) => entry.id === id);
  if (item === undefined) throw new Error(`Menu item ${id} not registered`);
  return item;
}

function installClipboard(
  clipboard: { writeText?: (text: string) => Promise<void> } | undefined,
): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: clipboard === undefined ? {} : { clipboard },
    configurable: true,
  });
  return () => {
    if (original !== undefined) {
      Object.defineProperty(globalThis, 'navigator', original);
    } else {
      Reflect.deleteProperty(globalThis, 'navigator');
    }
  };
}

describe('Context menu actions and clipboard JSON', () => {
  it('evaluates when predicates for strings, numbers, containers, keys, empty selections, and explicit targets', () => {
    const mapping = makeMappingStore();
    mapping.store.setSelection(null);
    const harness = setupExtension(mapping.store);
    const upper = menuItem(harness, 'inspector-extras.transform.uppercase');
    const lower = menuItem(harness, 'inspector-extras.transform.lowercase');
    const trim = menuItem(harness, 'inspector-extras.transform.trim');
    const decode = menuItem(harness, 'inspector-extras.decodeBase64');
    const toggle = menuItem(harness, 'inspector-extras.toggleTimestamp');
    const copy = menuItem(harness, 'inspector-extras.copyNodeJson');

    const ctxParts = { store: mapping.store };
    const whenAll = (
      ctx: unknown,
    ): Record<string, boolean | undefined> => ({
      upper: upper.when?.(ctx),
      lower: lower.when?.(ctx),
      trim: trim.when?.(ctx),
      decode: decode.when?.(ctx),
      toggle: toggle.when?.(ctx),
      copy: copy.when?.(ctx),
    });

    expect(whenAll({ store: mapping.store })).toEqual({
      upper: false,
      lower: false,
      trim: false,
      decode: false,
      toggle: false,
      copy: false,
    });

    mapping.store.setSelection(nodeSelection(mapping.alphaValueId));
    expect(whenAll(ctxParts)).toEqual({
      upper: true,
      lower: true,
      trim: true,
      decode: false,
      toggle: false,
      copy: true,
    });

    mapping.store.setSelection(nodeSelection(mapping.betaValueId));
    expect(whenAll(ctxParts)).toEqual({
      upper: false,
      lower: false,
      trim: false,
      decode: false,
      toggle: true,
      copy: true,
    });

    mapping.store.setSelection(nodeSelection(mapping.rootId));
    expect(whenAll(ctxParts)).toEqual({
      upper: false,
      lower: false,
      trim: false,
      decode: false,
      toggle: false,
      copy: true,
    });

    mapping.store.setSelection(nodeSelection(mapping.keyId));
    expect(whenAll(ctxParts)).toEqual({
      upper: false,
      lower: false,
      trim: false,
      decode: false,
      toggle: false,
      copy: true,
    });

    const sequence = makeSequenceStore();
    const seqHarness = setupExtension(sequence.store);
    sequence.store.setSelection(nodeSelection(sequence.rootId));
    const seqCopy = menuItem(seqHarness, 'inspector-extras.copyNodeJson');
    const seqUpper = menuItem(
      seqHarness,
      'inspector-extras.transform.uppercase',
    );
    expect(seqCopy.when?.({ store: sequence.store })).toBe(true);
    expect(seqUpper.when?.({ store: sequence.store })).toBe(false);

    const base64 = makeScalarStore('"aGVsbG8gd29ybGQ="');
    base64.store.setSelection(nodeSelection(base64.nodeId));
    const b64Harness = setupExtension(base64.store);
    expect(
      menuItem(b64Harness, 'inspector-extras.decodeBase64').when?.({
        store: base64.store,
      }),
    ).toBe(true);
    expect(
      menuItem(b64Harness, 'inspector-extras.toggleTimestamp').when?.({
        store: base64.store,
      }),
    ).toBe(false);

    const iso = makeScalarStore('"2026-01-15T12:34:56Z"');
    iso.store.setSelection(nodeSelection(iso.nodeId));
    const isoHarness = setupExtension(iso.store);
    expect(
      menuItem(isoHarness, 'inspector-extras.toggleTimestamp').when?.({
        store: iso.store,
      }),
    ).toBe(true);

    const tinyNumber = makeScalarStore('42', ScalarSubKind.Number);
    tinyNumber.store.setSelection(nodeSelection(tinyNumber.nodeId));
    const tinyHarness = setupExtension(tinyNumber.store);
    expect(
      menuItem(tinyHarness, 'inspector-extras.toggleTimestamp').when?.({
        store: tinyNumber.store,
      }),
    ).toBe(false);

    // Explicit numeric target overrides the active string selection.
    mapping.store.setSelection(nodeSelection(mapping.alphaValueId));
    expect(
      upper.when?.({
        store: mapping.store,
        nodeId: mapping.betaValueId,
      }),
    ).toBe(false);
    expect(
      lower.when?.({ store: mapping.store, targetNodeId: mapping.betaValueId }),
    ).toBe(false);
    expect(
      trim.when?.({ store: mapping.store, focusId: mapping.betaValueId }),
    ).toBe(false);
    expect(
      decode.when?.({
        store: mapping.store,
        nodeId: mapping.betaValueId,
      }),
    ).toBe(false);
    expect(
      toggle.when?.({
        store: mapping.store,
        nodeId: mapping.betaValueId,
      }),
    ).toBe(true);
    expect(
      copy.when?.({
        store: mapping.store,
        nodeId: mapping.betaValueId,
      }),
    ).toBe(true);

    // Explicit target can also select a string while active selection is numeric.
    mapping.store.setSelection(nodeSelection(mapping.betaValueId));
    expect(upper.when?.({ store: mapping.store, nodeId: mapping.alphaValueId })).toBe(
      true,
    );
    expect(upper.when?.(mapping.alphaValueId)).toBe(true);
    expect(
      upper.when?.({
        store: mapping.store,
        selection: nodeSelection(mapping.alphaValueId),
      }),
    ).toBe(true);
    expect(
      upper.when?.({ store: mapping.store, selection: null }),
    ).toBe(false);
    expect(
      upper.when?.({ store: mapping.store, nodeId: 9999 }),
    ).toBe(false);
    expect(
      copy.when?.({ store: mapping.store, nodeId: 9999 }),
    ).toBe(false);
    expect(
      upper.when?.({ store: mapping.store, targetNodeId: 9999 }),
    ).toBe(false);
  });

  it('executes uppercase, lowercase, and trim via menu and commands with undo/redo', () => {
    const { store, nodeId } = makeScalarStore('"  Hello World  "');
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const upper = menuItem(harness, 'inspector-extras.transform.uppercase');
    const lower = menuItem(harness, 'inspector-extras.transform.lowercase');
    const trim = menuItem(harness, 'inspector-extras.transform.trim');

    expect(upper.label?.()).toBe('Transform → UPPERCASE');
    upper.run?.({ store });
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  HELLO WORLD  '),
    );
    expect(harness.notifications[0]).toBe('Converted string to UPPERCASE');
    expect(store.history.undo()).toBe(true);
    expect(store.history.redo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  HELLO WORLD  '),
    );
    expect(store.history.undo()).toBe(true);

    lower.run?.({ store });
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  hello world  '),
    );
    expect(harness.notifications[1]).toBe('Converted string to lowercase');
    expect(store.history.undo()).toBe(true);

    trim.run?.({ store });
    expect(store.reader.rawText(nodeId)).toBe(JSON.stringify('Hello World'));
    expect(harness.notifications[2]).toBe('Trimmed string whitespace');
    expect(store.history.undo()).toBe(true);
    expect(store.history.redo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(JSON.stringify('Hello World'));
    expect(store.history.undo()).toBe(true);

    harness.i18n.setLocale('zh-CN');
    expect(upper.label?.()).toBe('转换 → 大写');
    expect(lower.label?.()).toBe('转换 → 小写');
    expect(trim.label?.()).toBe('转换 → 去除首尾空白');
    harness.i18n.setLocale('en-US');

    const commands = getCommands(harness.facets);
    const upperCmd = commands.find(
      (cmd) => cmd.id === 'inspectorExtras.uppercase',
    );
    const lowerCmd = commands.find(
      (cmd) => cmd.id === 'inspectorExtras.lowercase',
    );
    const trimCmd = commands.find(
      (cmd) => cmd.id === 'inspectorExtras.trimWhitespace',
    );
    expect(upperCmd).toBeDefined();
    expect(lowerCmd).toBeDefined();
    expect(trimCmd).toBeDefined();
    expect(
      upperCmd!.execute({ ctx: harness.mounted.context, store }),
    ).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  HELLO WORLD  '),
    );
    expect(store.history.undo()).toBe(true);
    expect(
      lowerCmd!.execute({ ctx: harness.mounted.context, store }),
    ).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(
      JSON.stringify('  hello world  '),
    );
    expect(store.history.undo()).toBe(true);
    expect(
      trimCmd!.execute({ ctx: harness.mounted.context, store }),
    ).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(JSON.stringify('Hello World'));
    expect(store.history.undo()).toBe(true);
    expect(store.history.redo()).toBe(true);
    expect(store.reader.rawText(nodeId)).toBe(JSON.stringify('Hello World'));

    const numberStore = makeScalarStore('42', ScalarSubKind.Number);
    numberStore.store.setSelection(nodeSelection(numberStore.nodeId));
    const numberHarness = setupExtension(numberStore.store);
    const numberUpper = getCommands(numberHarness.facets).find(
      (cmd) => cmd.id === 'inspectorExtras.uppercase',
    );
    expect(
      numberUpper!.execute({
        ctx: numberHarness.mounted.context,
        store: numberStore.store,
      }),
    ).toBe(false);
    expect(numberHarness.notifications).toHaveLength(0);
  });

  it('executes decodeBase64 and toggleTimestamp menu actions with notifications', () => {
    const base64 = makeScalarStore('"aGVsbG8gd29ybGQ="');
    base64.store.setSelection(nodeSelection(base64.nodeId));
    const b64Harness = setupExtension(base64.store);
    const decode = menuItem(b64Harness, 'inspector-extras.decodeBase64');
    expect(decode.label?.()).toBe('Decode Base64');
    decode.run?.({ store: base64.store });
    expect(base64.store.reader.rawText(base64.nodeId)).toBe('"hello world"');
    expect(b64Harness.notifications).toEqual(['Decoded Base64 value in place']);
    expect(base64.store.history.undo()).toBe(true);
    expect(base64.store.reader.rawText(base64.nodeId)).toBe(
      '"aGVsbG8gd29ybGQ="',
    );

    const timestamp = makeScalarStore('1700000000', ScalarSubKind.Number);
    timestamp.store.setSelection(nodeSelection(timestamp.nodeId));
    const tsHarness = setupExtension(timestamp.store);
    const toggle = menuItem(tsHarness, 'inspector-extras.toggleTimestamp');
    expect(toggle.label?.()).toBe('Toggle Timestamp');
    toggle.run?.({ store: timestamp.store });
    expect(timestamp.store.reader.rawText(timestamp.nodeId)).toBe(
      JSON.stringify('2023-11-14T22:13:20.000Z'),
    );
    expect(tsHarness.notifications).toEqual(['Converted timestamp value']);
    expect(timestamp.store.history.undo()).toBe(true);
    expect(timestamp.store.reader.rawText(timestamp.nodeId)).toBe(
      '1700000000',
    );
  });

  it('copies scalar, mapping, sequence, key, and deep node JSON safely', async () => {
    const clipboardValues: string[] = [];
    const restore = installClipboard({
      writeText(text: string): Promise<void> {
        clipboardValues.push(text);
        return Promise.resolve();
      },
    });
    try {
      const scalar = makeScalarStore('"hello"');
      scalar.store.setSelection(nodeSelection(scalar.nodeId));
      const harness = setupExtension(scalar.store);
      const copy = menuItem(harness, 'inspector-extras.copyNodeJson');
      expect(copy.label?.()).toBe('Copy Node as JSON');
      copy.run?.({ store: scalar.store });
      expect(clipboardValues[0]).toBe('"hello"');
      expect(harness.notifications).toEqual(['Copied node JSON to clipboard']);

      const copyCmd = getCommands(harness.facets).find(
        (cmd) => cmd.id === 'inspectorExtras.copyNodeJson',
      );
      expect(copyCmd).toBeDefined();
      expect(
        copyCmd!.execute({ ctx: harness.mounted.context, store: scalar.store }),
      ).toBe(true);
      expect(clipboardValues[1]).toBe('"hello"');

      const mapping = makeMappingStore();
      mapping.store.setSelection(nodeSelection(mapping.rootId));
      const mapHarness = setupExtension(mapping.store);
      menuItem(mapHarness, 'inspector-extras.copyNodeJson').run?.({
        store: mapping.store,
      });
      expect(clipboardValues[2]).toBe(
        JSON.stringify({ alpha: 'hello world', beta: 1700000000 }, null, 2),
      );

      mapping.store.setSelection(nodeSelection(mapping.keyId));
      const keyHarness = setupExtension(mapping.store);
      menuItem(keyHarness, 'inspector-extras.copyNodeJson').run?.({
        store: mapping.store,
      });
      expect(clipboardValues[3]).toBe('"alpha"');

      const sequence = makeSequenceStore();
      sequence.store.setSelection(nodeSelection(sequence.rootId));
      const seqHarness = setupExtension(sequence.store);
      menuItem(seqHarness, 'inspector-extras.copyNodeJson').run?.({
        store: sequence.store,
      });
      expect(clipboardValues[4]).toBe(
        JSON.stringify(
          ['hello', 42, true, false, null, [], {}],
          null,
          2,
        ),
      );

      const depth = 1500;
      const deep = makeDeepMappingStore(depth);
      deep.store.setSelection(nodeSelection(deep.rootId));
      const deepHarness = setupExtension(deep.store);
      menuItem(deepHarness, 'inspector-extras.copyNodeJson').run?.({
        store: deep.store,
      });
      const deepJson = clipboardValues[5]!;
      expect(deepJson.startsWith('{\n  "a": {\n    "a": {')).toBe(true);
      expect(deepJson.match(/"a":/g)).toHaveLength(depth);
      expect(deepJson).toContain('"leaf"');

      const noSelection = makeScalarStore('"hello"');
      noSelection.store.setSelection(null);
      const noSelHarness = setupExtension(noSelection.store);
      const before = clipboardValues.length;
      const notificationsBefore = noSelHarness.notifications.length;
      menuItem(noSelHarness, 'inspector-extras.copyNodeJson').run?.({
        store: noSelection.store,
      });
      expect(clipboardValues).toHaveLength(before);
      expect(noSelHarness.notifications).toHaveLength(notificationsBefore);
      const noSelCmd = getCommands(noSelHarness.facets).find(
        (cmd) => cmd.id === 'inspectorExtras.copyNodeJson',
      );
      expect(
        noSelCmd!.execute({
          ctx: noSelHarness.mounted.context,
          store: noSelection.store,
        }),
      ).toBe(false);
    } finally {
      restore();
    }

    const missingRestore = installClipboard(undefined);
    try {
      const { store, nodeId } = makeScalarStore('"hello"');
      store.setSelection(nodeSelection(nodeId));
      const harness = setupExtension(store);
      expect(() =>
        menuItem(harness, 'inspector-extras.copyNodeJson').run?.({ store }),
      ).not.toThrow();
      expect(harness.notifications).toHaveLength(1);
    } finally {
      missingRestore();
    }

    const rejectingRestore = installClipboard({
      writeText(): Promise<void> {
        return Promise.reject(new Error('clipboard denied'));
      },
    });
    try {
      const { store, nodeId } = makeScalarStore('"hello"');
      store.setSelection(nodeSelection(nodeId));
      const harness = setupExtension(store);
      expect(() =>
        menuItem(harness, 'inspector-extras.copyNodeJson').run?.({ store }),
      ).not.toThrow();
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.notifications).toHaveLength(1);
    } finally {
      rejectingRestore();
    }

    const throwingRestore = installClipboard({
      writeText(): Promise<void> {
        throw new Error('clipboard unavailable');
      },
    });
    try {
      const { store, nodeId } = makeScalarStore('"hello"');
      store.setSelection(nodeSelection(nodeId));
      const harness = setupExtension(store);
      expect(() =>
        menuItem(harness, 'inspector-extras.copyNodeJson').run?.({ store }),
      ).not.toThrow();
      expect(harness.notifications).toHaveLength(1);
    } finally {
      throwingRestore();
    }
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
    const dispose = harness.view.mount(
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

  it('uses flat tt-pane tokens with zero nested card frames or non-none shadows', () => {
    const now = Date.now();
    const exp = Math.floor(now / 1000) + 2 * 60 * 60;
    const token = makeJwt(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'alice', exp },
    );
    const { store, nodeId } = makeScalarStore(JSON.stringify(token));
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    const root = panelRoot(host);
    expect(root.className).toBe('tt-pane-root tt-ie');

    const styleEl = findOne(host, (el) => el.tagName === 'STYLE');
    expect(styleEl).not.toBeNull();
    const css = styleEl!.textContent;
    expect(css).not.toContain('--tt-radius: 2px');
    expect(css).not.toContain('var(--tt-radius, 2px)');
    expect(css).toContain('border-radius: 0');
    expect(css).not.toMatch(/border-radius[^;]*2px/);
    expect(css).toContain('var(--tt-bg-surface');
    expect(css).toContain('var(--tt-bg-hover)');
    expect(css).toContain('var(--tt-accent');
    expect(css).toContain('var(--tt-border)');
    expect(css).toContain('var(--tt-fg-muted)');
    expect(css).toContain('var(--tt-fg-bright)');
    expect(css).toContain('min-height: 20px');
    expect(css).toContain('height: 20px');
    expect(css).not.toContain('tt-ie-card');

    const shadows = Array.from(
      css.matchAll(/box-shadow\s*:\s*([^;]+);/g),
      (match) => match[1]!.trim(),
    );
    expect(shadows.length).toBeGreaterThan(0);
    expect(shadows.every((value) => value === 'none')).toBe(true);

    const allElements = findAllElements(root, () => true);
    expect(
      allElements.some((el) => el.className.includes('tt-ie-card')),
    ).toBe(false);
    const sections = allElements.filter(
      (el) => el.className === 'tt-pane-section tt-ie-section',
    );
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      const sectionClassToken = (el: MockElement): boolean =>
        el.className.split(/\s+/).includes('tt-pane-section');
      expect(findAllElements(section, sectionClassToken)).toHaveLength(0);
    }
    const headerBlock = findField(root, 'jwt-header');
    expect(headerBlock?.className).toBe('tt-pane-block tt-ie-block');
    expect(
      findAllElements(headerBlock!, (el) =>
        el.className.split(/\s+/).includes('tt-pane-section'),
      ),
    ).toHaveLength(0);
    dispose();

    const urlStore = makeScalarStore(
      JSON.stringify('https://example.com/path?x=1&y=2'),
    );
    urlStore.store.setSelection(nodeSelection(urlStore.nodeId));
    const urlHarness = setupExtension(urlStore.store);
    const mounted = mountPanel(urlHarness);
    const urlRoot = panelRoot(mounted.host);
    const row = findField(urlRoot, 'protocol');
    expect(row?.className).toBe('tt-pane-row tt-ie-row');
    const queryBlock = findField(urlRoot, 'query-params');
    expect(queryBlock?.className).toBe('tt-pane-block tt-ie-block');
    const urlSection = findCard(urlRoot, 'url');
    expect(urlSection).not.toBeNull();
    expect(
      findAllElements(urlSection!, (el) =>
        el.className.split(/\s+/).includes('tt-pane-section'),
      ),
    ).toHaveLength(0);
    mounted.dispose();

    const { store: buttonStore, nodeId: buttonNode } = makeScalarStore(
      '"aGVsbG8gd29ybGQ="',
    );
    buttonStore.setSelection(nodeSelection(buttonNode));
    const buttonHarness = setupExtension(buttonStore);
    const buttonMounted = mountPanel(buttonHarness);
    const button = findAction(panelRoot(buttonMounted.host), 'decode-base64');
    expect(button?.className).toBe('tt-pane-btn tt-ie-btn');
    buttonMounted.dispose();
  });

  it('re-renders localized labels on live locale switches and in fallback HTML', () => {
    const { store, nodeId } = makeScalarStore('"aGVsbG8gd29ybGQ="');
    store.setSelection(nodeSelection(nodeId));
    const harness = setupExtension(store);
    const { host, dispose } = mountPanel(harness);
    let root = panelRoot(host);
    expect(findAction(root, 'decode-base64')?.textContent).toBe(
      'Decode in Place',
    );
    expect(fieldText(root, 'byte-length')).toBe('11');

    harness.i18n.setLocale('zh-CN');
    root = panelRoot(host);
    expect(findAction(root, 'decode-base64')?.textContent).toBe('原地解码');
    expect(fieldText(root, 'byte-length')).toBe('11');
    const preview = findField(root, 'preview');
    expect(preview?.textContent).toContain('解码后的 UTF-8');
    const button = findAction(root, 'decode-base64');
    expect(button?.listenerCount('click')).toBe(1);
    button!.click();
    expect(store.reader.rawText(nodeId)).toBe('"hello world"');
    expect(harness.notifications[0]).toBe('已原地解码 Base64 值');
    dispose();

    const plain = makeScalarStore('"hello"');
    plain.store.setSelection(nodeSelection(plain.nodeId));
    const fallbackHarness = setupExtension(plain.store);
    fallbackHarness.i18n.setLocale('zh-CN');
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
    const disposeFallback = fallbackHarness.view.mount(
      stub as unknown as ExtensionHostElement,
    );
    expect(stub.innerHTML).toContain('tt-pane-root tt-ie');
    expect(stub.innerHTML).toContain('tt-pane-section tt-ie-section');
    expect(stub.innerHTML).not.toContain('tt-ie-card');
    expect(stub.innerHTML).toContain('值解码器');
    expect(stub.innerHTML).toContain('没有解码器匹配此字符串值。');
    expect(stub.innerHTML).toContain('编码为 Base64');
    expect(stub.innerHTML).toContain('data-format="JWT"');
    expect(stub.innerHTML).toContain('data-format="Timestamp"');
    expect(stub.innerHTML).toContain('>时间戳</span>');
    expect(stub.innerHTML).toContain('>颜色</span>');
    (disposeFallback as () => void)();
    expect(stub.innerHTML).toBe('');

    const colorStore = makeScalarStore('"#ffffff"');
    colorStore.store.setSelection(nodeSelection(colorStore.nodeId));
    const colorFallbackHarness = setupExtension(colorStore.store);
    colorFallbackHarness.i18n.setLocale('zh-CN');
    const colorStub = {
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
    const disposeColorFallback = colorFallbackHarness.view.mount(
      colorStub as unknown as ExtensionHostElement,
    );
    expect(colorStub.innerHTML).toContain('十六进制');
    expect(colorStub.innerHTML).toContain('data-rating="AAA"');
    expect(colorStub.innerHTML).toContain('data-rating="FAIL"');
    expect(colorStub.innerHTML).toContain('未通过');
    (disposeColorFallback as () => void)();
  });

  it('localizes decoder chips, JWT status, timestamp format, color format, WCAG rating, and toasts on live locale switches', () => {
    const now = Date.now();
    const exp = Math.floor(now / 1000) + 2 * 60 * 60;
    const token = makeJwt(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'alice', exp },
    );
    const jwtStore = makeScalarStore(JSON.stringify(token));
    jwtStore.store.setSelection(nodeSelection(jwtStore.nodeId));
    const jwtHarness = setupExtension(jwtStore.store);
    const jwtMounted = mountPanel(jwtHarness);
    let root = panelRoot(jwtMounted.host);
    const statusPill = (panelRootEl: MockElement): MockElement | null =>
      findOne(panelRootEl, (el) => el.getAttribute('data-status') !== null);
    expect(statusPill(root)?.textContent).toBe('VALID');
    expect(statusPill(root)?.getAttribute('data-status')).toBe('VALID');
    jwtHarness.i18n.setLocale('zh-CN');
    root = panelRoot(jwtMounted.host);
    expect(statusPill(root)?.textContent).toBe('有效');
    expect(statusPill(root)?.getAttribute('data-status')).toBe('VALID');
    jwtMounted.dispose();

    const tsStore = makeScalarStore('1700000000', ScalarSubKind.Number);
    tsStore.store.setSelection(nodeSelection(tsStore.nodeId));
    const tsHarness = setupExtension(tsStore.store);
    const tsMounted = mountPanel(tsHarness);
    root = panelRoot(tsMounted.host);
    expect(fieldText(root, 'source-format')).toBe('unix-s');
    tsHarness.i18n.setLocale('zh-CN');
    root = panelRoot(tsMounted.host);
    expect(fieldText(root, 'source-format')).toBe('Unix 秒');
    const convert = findAction(root, 'toggle-timestamp');
    expect(convert).not.toBeNull();
    convert!.click();
    expect(tsHarness.notifications[0]).toBe('已转换时间戳值');
    tsMounted.dispose();

    const colorStore = makeScalarStore('"#ffffff"');
    colorStore.store.setSelection(nodeSelection(colorStore.nodeId));
    const colorHarness = setupExtension(colorStore.store);
    const colorMounted = mountPanel(colorHarness);
    root = panelRoot(colorMounted.host);
    expect(fieldText(root, 'format')).toBe('hex');
    colorHarness.i18n.setLocale('zh-CN');
    root = panelRoot(colorMounted.host);
    expect(fieldText(root, 'format')).toBe('十六进制');
    const darkRow = findField(root, 'contrast-dark');
    const darkRating = findOne(
      darkRow!,
      (el) => el.getAttribute('data-rating-dark') === 'AAA',
    );
    expect(darkRating?.textContent).toBe('AAA');
    expect(darkRating?.getAttribute('data-rating')).toBe('AAA');
    const lightRow = findField(root, 'contrast-light');
    const lightRating = findOne(
      lightRow!,
      (el) => el.getAttribute('data-rating-light') === 'FAIL',
    );
    expect(lightRating?.textContent).toBe('未通过');
    expect(lightRating?.getAttribute('data-rating')).toBe('FAIL');
    colorMounted.dispose();

    const plain = makeScalarStore('"plain"');
    plain.store.setSelection(nodeSelection(plain.nodeId));
    const emptyHarness = setupExtension(plain.store);
    const emptyMounted = mountPanel(emptyHarness);
    root = panelRoot(emptyMounted.host);
    const formatChips = (
      panelRootEl: MockElement,
    ): { format: string | null; text: string }[] =>
      findAllElements(
        panelRootEl,
        (el) => el.getAttribute('data-format') !== null,
      ).map((el) => ({
        format: el.getAttribute('data-format'),
        text: el.textContent,
      }));
    expect(formatChips(root).map((chip) => chip.text)).toEqual([
      'JWT',
      'Base64',
      'Timestamp',
      'Color',
      'URL',
    ]);
    emptyHarness.i18n.setLocale('zh-CN');
    root = panelRoot(emptyMounted.host);
    expect(formatChips(root).map((chip) => chip.text)).toEqual([
      'JWT',
      'Base64',
      '时间戳',
      '颜色',
      'URL',
    ]);
    expect(formatChips(root).map((chip) => chip.format)).toEqual([
      'JWT',
      'Base64',
      'Timestamp',
      'Color',
      'URL',
    ]);
    const encode = findAction(root, 'encode-base64');
    expect(encode).not.toBeNull();
    encode!.click();
    expect(emptyHarness.notifications[0]).toBe('已将字符串值编码为 Base64');
    emptyMounted.dispose();
  });
});

function getCommands(facets: FacetRegistry): readonly CommandDefinition[] {
  return facets.query(CommandFacet, NodeKind.Scalar);
}
