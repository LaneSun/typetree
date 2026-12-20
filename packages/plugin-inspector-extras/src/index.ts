import {
  DocStoreKey,
  I18nRegistryKey,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  WorkbenchServiceKey,
  defineExtension,
  effect,
  selectionEquals,
  signal,
  type CommandContext,
  type Disposer,
  type DocStore,
  type ExtensionAPI,
  type ExtensionDefinition,
  type ExtensionHostElement,
  type ExtensionSidebarPanel,
  type SemanticSelection,
  type TransformContext,
  type TransformPlugin,
} from '@typetree/plugin-sdk';
import {
  analyzeSelectedValue,
  type Base64Insight,
  type ColorInsight,
  type JwtInsight,
  type TimestampInsight,
  type UrlInsight,
  type ValueInsights,
} from './decoders.js';
import {
  inspectorExtrasBase64DecodeTransform,
  inspectorExtrasBase64EncodeTransform,
  inspectorExtrasTimestampToggleTransform,
  resolveSelectedScalarNodeId,
} from './transforms.js';

export * from './decoders.js';
export * from './transforms.js';

export const INSPECTOR_EXTRAS_I18N_EN: Readonly<
  Record<string, string>
> = Object.freeze({
  'inspectorExtras.panel.title': 'Value Decoders',
  'inspectorExtras.transform.base64Decode': 'Decode Base64',
  'inspectorExtras.transform.base64Encode': 'Encode Base64',
  'inspectorExtras.transform.timestampToggle': 'Toggle Timestamp',
  'inspectorExtras.command.decodeBase64': 'Decode Base64 Value',
  'inspectorExtras.command.encodeBase64': 'Encode Value as Base64',
  'inspectorExtras.command.toggleTimestamp':
    'Toggle Unix Timestamp / ISO-8601',
  'inspectorExtras.notify.decodedBase64': 'Decoded Base64 value in place',
  'inspectorExtras.notify.encodedBase64': 'Encoded string value as Base64',
  'inspectorExtras.notify.toggledTimestamp': 'Converted timestamp value',
});

export const INSPECTOR_EXTRAS_I18N_ZH: Readonly<
  Record<string, string>
> = Object.freeze({
  'inspectorExtras.panel.title': '值解码器',
  'inspectorExtras.transform.base64Decode': '解码 Base64',
  'inspectorExtras.transform.base64Encode': '编码 Base64',
  'inspectorExtras.transform.timestampToggle': '切换时间戳',
  'inspectorExtras.command.decodeBase64': '解码 Base64 值',
  'inspectorExtras.command.encodeBase64': '将值编码为 Base64',
  'inspectorExtras.command.toggleTimestamp':
    '切换 Unix 时间戳 / ISO-8601',
  'inspectorExtras.notify.decodedBase64': '已原地解码 Base64 值',
  'inspectorExtras.notify.encodedBase64': '已将字符串值编码为 Base64',
  'inspectorExtras.notify.toggledTimestamp': '已转换时间戳值',
});

const PANEL_CSS = `
.tt-ie {
  --tt-radius: 2px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 2px;
  background: var(--tt-bg-panel, var(--tt-bg));
  color: var(--tt-fg);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  box-shadow: none;
}
.tt-ie * {
  box-sizing: border-box;
  box-shadow: none;
}
.tt-ie-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 6px;
  background: var(--tt-bg-elevated);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
}
.tt-ie-card-head {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.tt-ie-card-title {
  color: var(--tt-fg-bright);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.tt-ie-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  padding: 2px 0;
  border-bottom: 1px solid var(--tt-border);
}
.tt-ie-row:last-child {
  border-bottom: none;
}
.tt-ie-label {
  flex: 0 0 auto;
  color: var(--tt-fg-muted);
  font-size: 11px;
}
.tt-ie-value {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: right;
  color: var(--tt-fg);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.tt-ie-pill,
.tt-ie-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 4px;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  font-size: 11px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.tt-ie-pill--green {
  color: var(--tt-hue-green-fg);
  background: var(--tt-hue-green-bg);
  border-color: var(--tt-hue-green-stroke, var(--tt-border));
}
.tt-ie-pill--red {
  color: var(--tt-hue-red-fg);
  background: var(--tt-hue-red-bg);
  border-color: var(--tt-hue-red-stroke, var(--tt-border));
}
.tt-ie-pill--amber {
  color: var(--tt-hue-amber-fg);
  background: var(--tt-hue-amber-bg);
  border-color: var(--tt-hue-amber-stroke, var(--tt-border));
}
.tt-ie-pill--cyan {
  color: var(--tt-hue-cyan-fg);
  background: var(--tt-hue-cyan-bg);
  border-color: var(--tt-hue-cyan-stroke, var(--tt-border));
}
.tt-ie-pill--blue {
  color: var(--tt-hue-blue-fg);
  background: var(--tt-hue-blue-bg);
  border-color: var(--tt-hue-blue-stroke, var(--tt-border));
}
.tt-ie-pill--purple {
  color: var(--tt-hue-purple-fg);
  background: var(--tt-hue-purple-bg);
  border-color: var(--tt-hue-purple-stroke, var(--tt-border));
}
.tt-ie-hue-green { color: var(--tt-hue-green-fg); }
.tt-ie-hue-red { color: var(--tt-hue-red-fg); }
.tt-ie-hue-amber { color: var(--tt-hue-amber-fg); }
.tt-ie-hue-cyan { color: var(--tt-hue-cyan-fg); }
.tt-ie-hue-blue { color: var(--tt-hue-blue-fg); }
.tt-ie-hue-purple { color: var(--tt-hue-purple-fg); }
.tt-ie-pre {
  margin: 0;
  padding: 2px 4px;
  max-height: 160px;
  overflow: auto;
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  color: var(--tt-fg);
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tt-ie-swatch {
  height: 22px;
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  box-shadow: none;
}
.tt-ie-btn {
  align-self: flex-start;
  padding: 2px 6px;
  color: var(--tt-fg-bright);
  background: var(--tt-bg-sunken);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  cursor: pointer;
  box-shadow: none;
}
.tt-ie-btn:hover {
  background: var(--tt-bg-hover);
}
.tt-ie-btn:focus-visible {
  outline: 1px solid var(--tt-focus-ring, var(--tt-border-strong));
  outline-offset: 1px;
}
.tt-ie-params {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.tt-ie-params td {
  padding: 2px 4px;
  border: 1px solid var(--tt-border);
  vertical-align: top;
  overflow-wrap: anywhere;
}
.tt-ie-param-key {
  width: 40%;
  color: var(--tt-hue-amber-fg);
  background: var(--tt-bg-sunken);
}
.tt-ie-param-value {
  color: var(--tt-fg);
  background: var(--tt-bg);
}
.tt-ie-formats {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
}
.tt-ie-format {
  padding: 0 4px;
  color: var(--tt-hue-cyan-fg);
  background: var(--tt-hue-cyan-bg);
  border: 1px solid var(--tt-border);
  border-radius: var(--tt-radius, 2px);
  font-size: 11px;
}
.tt-ie-muted {
  color: var(--tt-fg-muted);
  font-size: 11px;
}
`;

interface PanelSnapshot {
  readonly insights: ValueInsights;
  readonly hasSelectedString: boolean;
}

function emptySnapshot(): PanelSnapshot {
  return {
    insights: {
      nodeId: NONE_ID,
      kind: NodeKind.None,
      subKind: 0,
      rawText: '',
      logicalValue: null,
      jwt: null,
      base64: null,
      timestamp: null,
      color: null,
      url: null,
      hasAny: false,
    },
    hasSelectedString: false,
  };
}

function computeSnapshot(
  store: DocStore | undefined,
  selection: SemanticSelection | null,
): PanelSnapshot {
  if (store === undefined) return emptySnapshot();
  const nodeId = resolveSelectedScalarNodeId(store.reader, selection);
  const insights = analyzeSelectedValue(store.reader, nodeId, Date.now());
  const hasSelectedString =
    nodeId !== NONE_ID &&
    store.reader.subKind(nodeId) === ScalarSubKind.String;
  return { insights, hasSelectedString };
}

type ClickAdder = (node: HTMLElement, handler: () => void) => void;
type ActionHandler = (action: string) => void;

function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statusHue(status: JwtInsight['status']): string {
  if (status === 'VALID') return 'green';
  if (status === 'EXPIRED') return 'red';
  return 'amber';
}

function ratingHue(rating: ColorInsight['ratingDark']): string {
  if (rating === 'AAA') return 'green';
  if (rating === 'AA') return 'cyan';
  return 'red';
}

function appendField(
  doc: Document,
  parent: HTMLElement,
  label: string,
  value: string,
  field: string,
): HTMLDivElement {
  const row = createEl(doc, 'div', 'tt-ie-row');
  row.setAttribute('data-field', field);
  row.appendChild(createEl(doc, 'span', 'tt-ie-label', label));
  row.appendChild(createEl(doc, 'span', 'tt-ie-value', value));
  parent.appendChild(row);
  return row;
}

function appendLabeledPre(
  doc: Document,
  parent: HTMLElement,
  label: string,
  content: string,
  field: string,
): void {
  const wrapper = createEl(doc, 'div', 'tt-ie-card');
  wrapper.setAttribute('data-field', field);
  wrapper.appendChild(createEl(doc, 'span', 'tt-ie-label', label));
  wrapper.appendChild(createEl(doc, 'pre', 'tt-ie-pre', content));
  parent.appendChild(wrapper);
}

function makeActionButton(
  doc: Document,
  label: string,
  action: string,
  addClick: ClickAdder,
  onAction: ActionHandler,
): HTMLButtonElement {
  const button = createEl(doc, 'button', 'tt-ie-btn', label);
  button.setAttribute('type', 'button');
  button.setAttribute('data-action', action);
  addClick(button, () => onAction(action));
  return button;
}

function renderJwtCard(doc: Document, jwt: JwtInsight): HTMLElement {
  const card = createEl(doc, 'div', 'tt-ie-card');
  card.setAttribute('data-card', 'jwt');
  const head = createEl(doc, 'div', 'tt-ie-card-head');
  head.appendChild(createEl(doc, 'span', 'tt-ie-card-title', 'JWT'));
  const pill = createEl(
    doc,
    'span',
    `tt-ie-pill tt-ie-pill--${statusHue(jwt.status)}`,
    jwt.status,
  );
  pill.setAttribute('data-status', jwt.status);
  head.appendChild(pill);
  if (jwt.algorithm !== undefined) {
    const alg = createEl(
      doc,
      'span',
      'tt-ie-badge tt-ie-pill--purple',
      jwt.algorithm,
    );
    alg.setAttribute('data-field', 'algorithm');
    head.appendChild(alg);
  }
  card.appendChild(head);
  if (jwt.expiresAtIso !== undefined) {
    appendField(doc, card, 'Expiry', jwt.expiresAtIso, 'expiry-iso');
  }
  if (jwt.expiryDelta !== undefined) {
    appendField(doc, card, 'Delta', jwt.expiryDelta, 'expiry-delta');
  }
  appendLabeledPre(
    doc,
    card,
    'Header',
    JSON.stringify(jwt.header, null, 2),
    'jwt-header',
  );
  appendLabeledPre(
    doc,
    card,
    'Payload',
    JSON.stringify(jwt.payload, null, 2),
    'jwt-payload',
  );
  return card;
}

function renderBase64Card(
  doc: Document,
  base64: Base64Insight,
  addClick: ClickAdder,
  onAction: ActionHandler,
): HTMLElement {
  const card = createEl(doc, 'div', 'tt-ie-card');
  card.setAttribute('data-card', 'base64');
  const head = createEl(doc, 'div', 'tt-ie-card-head');
  head.appendChild(createEl(doc, 'span', 'tt-ie-card-title', 'Base64'));
  if (base64.isUrlSafe) {
    const badge = createEl(
      doc,
      'span',
      'tt-ie-pill tt-ie-pill--blue',
      'URL-safe',
    );
    badge.setAttribute('data-field', 'url-safe');
    head.appendChild(badge);
  }
  card.appendChild(head);
  appendField(
    doc,
    card,
    'Bytes',
    String(base64.byteLength),
    'byte-length',
  );
  appendLabeledPre(doc, card, 'Decoded UTF-8', base64.preview, 'preview');
  card.appendChild(
    makeActionButton(
      doc,
      'Decode in Place',
      'decode-base64',
      addClick,
      onAction,
    ),
  );
  return card;
}

function renderTimestampCard(
  doc: Document,
  timestamp: TimestampInsight,
  addClick: ClickAdder,
  onAction: ActionHandler,
): HTMLElement {
  const card = createEl(doc, 'div', 'tt-ie-card');
  card.setAttribute('data-card', 'timestamp');
  const head = createEl(doc, 'div', 'tt-ie-card-head');
  head.appendChild(createEl(doc, 'span', 'tt-ie-card-title', 'Timestamp'));
  const badge = createEl(
    doc,
    'span',
    'tt-ie-pill tt-ie-pill--cyan',
    timestamp.sourceFormat,
  );
  badge.setAttribute('data-field', 'source-format');
  head.appendChild(badge);
  card.appendChild(head);
  appendField(doc, card, 'UTC', timestamp.utcIso, 'utc-iso');
  appendField(doc, card, 'Local', timestamp.localString, 'local');
  appendField(
    doc,
    card,
    'Unix s',
    String(timestamp.unixSeconds),
    'unix-seconds',
  );
  appendField(
    doc,
    card,
    'Unix ms',
    String(timestamp.unixMillis),
    'unix-millis',
  );
  appendField(doc, card, 'Relative', timestamp.relative, 'relative');
  card.appendChild(
    makeActionButton(
      doc,
      'Convert',
      'toggle-timestamp',
      addClick,
      onAction,
    ),
  );
  return card;
}

function renderColorCard(
  doc: Document,
  color: ColorInsight,
): HTMLElement {
  const card = createEl(doc, 'div', 'tt-ie-card');
  card.setAttribute('data-card', 'color');
  const head = createEl(doc, 'div', 'tt-ie-card-head');
  head.appendChild(createEl(doc, 'span', 'tt-ie-card-title', 'Color'));
  const badge = createEl(
    doc,
    'span',
    'tt-ie-pill tt-ie-pill--purple',
    color.format,
  );
  badge.setAttribute('data-field', 'format');
  head.appendChild(badge);
  card.appendChild(head);

  const swatch = createEl(doc, 'div', 'tt-ie-swatch');
  swatch.setAttribute('data-field', 'swatch');
  swatch.style.background = color.cssColor;
  card.appendChild(swatch);

  appendField(doc, card, 'Hex', color.hex, 'hex');
  appendField(doc, card, 'RGB', color.cssColor, 'css-color');
  appendField(
    doc,
    card,
    'Luminance',
    color.luminance.toFixed(4),
    'luminance',
  );

  const darkRow = appendField(
    doc,
    card,
    'Dark #141519',
    `${color.contrastDark.toFixed(2)}:1`,
    'contrast-dark',
  );
  const darkPill = createEl(
    doc,
    'span',
    `tt-ie-pill tt-ie-pill--${ratingHue(color.ratingDark)}`,
    color.ratingDark,
  );
  darkPill.setAttribute('data-rating', color.ratingDark);
  darkPill.setAttribute('data-rating-dark', color.ratingDark);
  darkRow.appendChild(darkPill);

  const lightRow = appendField(
    doc,
    card,
    'Light #f5f5f5',
    `${color.contrastLight.toFixed(2)}:1`,
    'contrast-light',
  );
  const lightPill = createEl(
    doc,
    'span',
    `tt-ie-pill tt-ie-pill--${ratingHue(color.ratingLight)}`,
    color.ratingLight,
  );
  lightPill.setAttribute('data-rating', color.ratingLight);
  lightPill.setAttribute('data-rating-light', color.ratingLight);
  lightRow.appendChild(lightPill);

  return card;
}

function renderUrlCard(doc: Document, url: UrlInsight): HTMLElement {
  const card = createEl(doc, 'div', 'tt-ie-card');
  card.setAttribute('data-card', 'url');
  const head = createEl(doc, 'div', 'tt-ie-card-head');
  head.appendChild(createEl(doc, 'span', 'tt-ie-card-title', 'URL'));
  card.appendChild(head);
  appendField(doc, card, 'Protocol', url.protocol, 'protocol');
  appendField(doc, card, 'Host', url.host, 'host');
  appendField(doc, card, 'Pathname', url.pathname, 'pathname');
  appendField(doc, card, 'Hash', url.hash, 'hash');

  const section = createEl(doc, 'div', 'tt-ie-card');
  section.setAttribute('data-field', 'query-params');
  section.appendChild(createEl(doc, 'span', 'tt-ie-label', 'Query Params'));
  if (url.queryParams.length === 0) {
    section.appendChild(
      createEl(doc, 'span', 'tt-ie-muted', 'No query parameters'),
    );
  } else {
    const table = createEl(doc, 'table', 'tt-ie-params');
    const tbody = doc.createElement('tbody');
    for (const [key, value] of url.queryParams) {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-query-key', key);
      const keyCell = createEl(doc, 'td', 'tt-ie-param-key', key);
      const valueCell = createEl(doc, 'td', 'tt-ie-param-value', value);
      tr.appendChild(keyCell);
      tr.appendChild(valueCell);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    section.appendChild(table);
  }
  card.appendChild(section);
  return card;
}

function renderEmptyCard(
  doc: Document,
  hasSelectedString: boolean,
  addClick: ClickAdder,
  onAction: ActionHandler,
): HTMLElement {
  const card = createEl(doc, 'div', 'tt-ie-card');
  card.setAttribute('data-card', 'empty');
  const head = createEl(doc, 'div', 'tt-ie-card-head');
  head.appendChild(createEl(doc, 'span', 'tt-ie-card-title', 'Value Decoders'));
  card.appendChild(head);
  card.appendChild(
    createEl(
      doc,
      'span',
      'tt-ie-muted',
      hasSelectedString
        ? 'No decoder matched this string value.'
        : 'Select a scalar value to inspect.',
    ),
  );
  const formats = createEl(doc, 'div', 'tt-ie-formats');
  formats.setAttribute('data-field', 'supported-formats');
  for (const name of ['JWT', 'Base64', 'Timestamp', 'Color', 'URL']) {
    const chip = createEl(doc, 'span', 'tt-ie-format', name);
    chip.setAttribute('data-format', name);
    formats.appendChild(chip);
  }
  card.appendChild(formats);
  if (hasSelectedString) {
    card.appendChild(
      makeActionButton(
        doc,
        'Encode Base64',
        'encode-base64',
        addClick,
        onAction,
      ),
    );
  }
  return card;
}

function renderCardsDom(
  doc: Document,
  root: HTMLElement,
  snapshot: PanelSnapshot,
  addClick: ClickAdder,
  onAction: ActionHandler,
): void {
  root.replaceChildren();
  const { insights } = snapshot;
  if (insights.jwt !== null) {
    root.appendChild(renderJwtCard(doc, insights.jwt));
  }
  if (insights.base64 !== null) {
    root.appendChild(
      renderBase64Card(doc, insights.base64, addClick, onAction),
    );
  }
  if (insights.timestamp !== null) {
    root.appendChild(
      renderTimestampCard(doc, insights.timestamp, addClick, onAction),
    );
  }
  if (insights.color !== null) {
    root.appendChild(renderColorCard(doc, insights.color));
  }
  if (insights.url !== null) {
    root.appendChild(renderUrlCard(doc, insights.url));
  }
  if (!insights.hasAny) {
    root.appendChild(
      renderEmptyCard(
        doc,
        snapshot.hasSelectedString,
        addClick,
        onAction,
      ),
    );
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function rowHtml(label: string, value: string, field: string): string {
  return `<div class="tt-ie-row" data-field="${escapeHtml(
    field,
  )}"><span class="tt-ie-label">${escapeHtml(
    label,
  )}</span><span class="tt-ie-value">${escapeHtml(value)}</span></div>`;
}

function buildFallbackHtml(snapshot: PanelSnapshot): string {
  const { insights } = snapshot;
  const parts: string[] = [];
  if (insights.jwt !== null) {
    const jwt = insights.jwt;
    parts.push(
      `<div class="tt-ie-card" data-card="jwt"><div class="tt-ie-card-head"><span class="tt-ie-card-title">JWT</span><span class="tt-ie-pill tt-ie-pill--${statusHue(
        jwt.status,
      )}" data-status="${escapeHtml(
        jwt.status,
      )}">${escapeHtml(jwt.status)}</span></div>${rowHtml(
        'Expiry',
        jwt.expiresAtIso ?? '',
        'expiry-iso',
      )}${rowHtml('Delta', jwt.expiryDelta ?? '', 'expiry-delta')}<pre class="tt-ie-pre" data-field="jwt-header">${escapeHtml(
        JSON.stringify(jwt.header, null, 2),
      )}</pre><pre class="tt-ie-pre" data-field="jwt-payload">${escapeHtml(
        JSON.stringify(jwt.payload, null, 2),
      )}</pre></div>`,
    );
  }
  if (insights.base64 !== null) {
    const b64 = insights.base64;
    parts.push(
      `<div class="tt-ie-card" data-card="base64"><div class="tt-ie-card-head"><span class="tt-ie-card-title">Base64</span></div>${rowHtml(
        'Bytes',
        String(b64.byteLength),
        'byte-length',
      )}<pre class="tt-ie-pre" data-field="preview">${escapeHtml(
        b64.preview,
      )}</pre><button type="button" class="tt-ie-btn" data-action="decode-base64">Decode in Place</button></div>`,
    );
  }
  if (insights.timestamp !== null) {
    const ts = insights.timestamp;
    parts.push(
      `<div class="tt-ie-card" data-card="timestamp"><div class="tt-ie-card-head"><span class="tt-ie-card-title">Timestamp</span><span class="tt-ie-pill tt-ie-pill--cyan" data-field="source-format">${escapeHtml(
        ts.sourceFormat,
      )}</span></div>${rowHtml('UTC', ts.utcIso, 'utc-iso')}${rowHtml(
        'Local',
        ts.localString,
        'local',
      )}${rowHtml('Unix s', String(ts.unixSeconds), 'unix-seconds')}${rowHtml(
        'Unix ms',
        String(ts.unixMillis),
        'unix-millis',
      )}${rowHtml('Relative', ts.relative, 'relative')}<button type="button" class="tt-ie-btn" data-action="toggle-timestamp">Convert</button></div>`,
    );
  }
  if (insights.color !== null) {
    const color = insights.color;
    parts.push(
      `<div class="tt-ie-card" data-card="color"><div class="tt-ie-card-head"><span class="tt-ie-card-title">Color</span></div><div class="tt-ie-swatch" data-field="swatch" style="background:${escapeHtml(
        color.cssColor,
      )}"></div>${rowHtml('Hex', color.hex, 'hex')}${rowHtml(
        'RGB',
        color.cssColor,
        'css-color',
      )}${rowHtml(
        'Luminance',
        color.luminance.toFixed(4),
        'luminance',
      )}${rowHtml(
        'Dark #141519',
        `${color.contrastDark.toFixed(2)}:1`,
        'contrast-dark',
      )}${rowHtml(
        'Light #f5f5f5',
        `${color.contrastLight.toFixed(2)}:1`,
        'contrast-light',
      )}</div>`,
    );
  }
  if (insights.url !== null) {
    const url = insights.url;
    const rows = url.queryParams
      .map(
        ([key, value]) =>
          `<tr data-query-key="${escapeHtml(key)}"><td class="tt-ie-param-key">${escapeHtml(
            key,
          )}</td><td class="tt-ie-param-value">${escapeHtml(
            value,
          )}</td></tr>`,
      )
      .join('');
    parts.push(
      `<div class="tt-ie-card" data-card="url"><div class="tt-ie-card-head"><span class="tt-ie-card-title">URL</span></div>${rowHtml(
        'Protocol',
        url.protocol,
        'protocol',
      )}${rowHtml('Host', url.host, 'host')}${rowHtml(
        'Pathname',
        url.pathname,
        'pathname',
      )}${rowHtml('Hash', url.hash, 'hash')}<table class="tt-ie-params" data-field="query-params"><tbody>${rows}</tbody></table></div>`,
    );
  }
  if (!insights.hasAny) {
    const button = snapshot.hasSelectedString
      ? '<button type="button" class="tt-ie-btn" data-action="encode-base64">Encode Base64</button>'
      : '';
    parts.push(
      `<div class="tt-ie-card" data-card="empty"><div class="tt-ie-card-head"><span class="tt-ie-card-title">Value Decoders</span></div><span class="tt-ie-muted">${
        snapshot.hasSelectedString
          ? 'No decoder matched this string value.'
          : 'Select a scalar value to inspect.'
      }</span><div class="tt-ie-formats" data-field="supported-formats">${[
        'JWT',
        'Base64',
        'Timestamp',
        'Color',
        'URL',
      ]
        .map(
          (name) =>
            `<span class="tt-ie-format" data-format="${name}">${name}</span>`,
        )
        .join('')}</div>${button}</div>`,
    );
  }
  return `<style>${PANEL_CSS}</style><div class="tt-ie">${parts.join(
    '',
  )}</div>`;
}

function translate(
  api: ExtensionAPI,
  key: string,
  fallback: string,
): string {
  const registry = api.ctx.getService(I18nRegistryKey);
  if (registry === undefined) return fallback;
  const value = registry.t(key);
  return value === key ? fallback : value;
}

function resolveCommandTarget(
  cmdCtx: CommandContext,
): { store: DocStore; selection: SemanticSelection | null } | null {
  const ctx = cmdCtx.ctx;
  const workbench = ctx.getService(WorkbenchServiceKey);
  const wbStore = workbench?.store.peek();
  const store =
    cmdCtx.store ?? wbStore ?? ctx.getService(DocStoreKey);
  if (store === undefined) return null;
  let selection: SemanticSelection | null;
  if (
    workbench !== undefined &&
    (cmdCtx.store === undefined || cmdCtx.store === wbStore)
  ) {
    selection = workbench.selection.peek();
  } else {
    selection = store.selection.peek();
  }
  return { store, selection };
}

function executeTransformCommand(
  api: ExtensionAPI,
  cmdCtx: CommandContext,
  transform: TransformPlugin,
  notifyKey: string,
  fallbackMessage: string,
): boolean {
  const target = resolveCommandTarget(cmdCtx);
  if (target === null) return false;
  const transformCtx: TransformContext = {
    reader: target.store.reader,
    store: target.store,
    selection: target.selection,
  };
  const tx = transform.buildTransaction(transformCtx);
  if (tx === null) return false;
  target.store.dispatch(tx);
  api.notify(translate(api, notifyKey, fallbackMessage));
  return true;
}

function mountInspectorExtrasPanel(
  api: ExtensionAPI,
  el: ExtensionHostElement,
): Disposer {
  if (api.scope.disposed) {
    el.replaceChildren();
    el.innerHTML = '';
    return () => {};
  }

  const host = el as unknown as HTMLElement;
  const ownerDocument = (
    el as unknown as { ownerDocument?: Document | null }
  ).ownerDocument;
  const doc =
    ownerDocument ??
    (typeof document !== 'undefined' ? document : undefined);
  const canUseDom =
    doc !== undefined &&
    typeof doc.createElement === 'function' &&
    typeof host.appendChild === 'function';

  let disposed = false;
  let currentStore: DocStore | undefined;
  let currentSelection: SemanticSelection | null = null;
  let storeUnsub: Disposer | undefined;
  let lastStore: DocStore | undefined;
  let lastRev = -1;
  let lastSelection: SemanticSelection | null = null;
  let hasRendered = false;
  const listenerCleanups: Array<() => void> = [];

  let style: HTMLStyleElement | undefined;
  let root: HTMLDivElement | undefined;

  if (canUseDom && doc !== undefined) {
    el.replaceChildren();
    style = doc.createElement('style');
    style.textContent = PANEL_CSS;
    root = doc.createElement('div');
    root.className = 'tt-ie';
    host.appendChild(style);
    host.appendChild(root);
  }

  const clearListeners = (): void => {
    const cleanups = listenerCleanups.splice(0);
    for (const cleanup of cleanups) cleanup();
  };

  const addClick: ClickAdder = (node, handler) => {
    const listener: EventListener = () => {
      if (!disposed) handler();
    };
    node.addEventListener('click', listener);
    listenerCleanups.push(() => {
      node.removeEventListener('click', listener);
    });
  };

  const runTransform = (
    transform: TransformPlugin,
    notifyKey: string,
    fallbackMessage: string,
  ): void => {
    if (disposed) return;
    const store = currentStore;
    if (store === undefined) return;
    const transformCtx: TransformContext = {
      reader: store.reader,
      store,
      selection: currentSelection,
    };
    const tx = transform.buildTransaction(transformCtx);
    if (tx === null) return;
    store.dispatch(tx);
    api.notify(translate(api, notifyKey, fallbackMessage));
  };

  const onAction: ActionHandler = (action) => {
    if (action === 'decode-base64') {
      runTransform(
        inspectorExtrasBase64DecodeTransform,
        'inspectorExtras.notify.decodedBase64',
        'Decoded Base64 value',
      );
    } else if (action === 'encode-base64') {
      runTransform(
        inspectorExtrasBase64EncodeTransform,
        'inspectorExtras.notify.encodedBase64',
        'Encoded string value as Base64',
      );
    } else if (action === 'toggle-timestamp') {
      runTransform(
        inspectorExtrasTimestampToggleTransform,
        'inspectorExtras.notify.toggledTimestamp',
        'Converted timestamp value',
      );
    }
  };

  const renderPanel = (): void => {
    if (disposed) return;
    const store = currentStore;
    const selection = currentSelection;
    const rev = store?.rev ?? -1;
    if (
      hasRendered &&
      store === lastStore &&
      rev === lastRev &&
      selectionEquals(selection, lastSelection)
    ) {
      return;
    }
    hasRendered = true;
    lastStore = store;
    lastRev = rev;
    lastSelection = selection;
    const snapshot = computeSnapshot(store, selection);
    if (canUseDom && doc !== undefined && root !== undefined) {
      clearListeners();
      renderCardsDom(doc, root, snapshot, addClick, onAction);
    } else {
      clearListeners();
      el.innerHTML = buildFallbackHtml(snapshot);
    }
  };

  const bindStore = (nextStore: DocStore | undefined): void => {
    if (nextStore === currentStore) {
      if (nextStore !== undefined && storeUnsub === undefined) {
        storeUnsub = nextStore.subscribe(() => {
          if (disposed) return;
          renderPanel();
        });
      }
      return;
    }
    if (storeUnsub !== undefined) {
      const off = storeUnsub;
      storeUnsub = undefined;
      off();
    }
    currentStore = nextStore;
    if (nextStore !== undefined) {
      storeUnsub = nextStore.subscribe(() => {
        if (disposed) return;
        renderPanel();
      });
    }
  };

  const serviceTick = signal(0);
  const serviceOffs: Disposer[] = [
    api.ctx.onServiceChange(WorkbenchServiceKey, () => {
      if (!disposed) serviceTick(serviceTick.peek() + 1);
    }),
    api.ctx.onServiceChange(DocStoreKey, () => {
      if (!disposed) serviceTick(serviceTick.peek() + 1);
    }),
  ];

  const stopEffect = effect(() => {
    if (disposed) return;
    serviceTick();
    const workbench = api.ctx.getService(WorkbenchServiceKey);
    const directStore = api.ctx.getService(DocStoreKey);
    let store: DocStore | undefined;
    let selection: SemanticSelection | null = null;
    if (workbench !== undefined) {
      store = workbench.store();
      workbench.rev();
      selection = workbench.selection();
      if (store === undefined) {
        store = directStore;
        if (store !== undefined) {
          store.revSignal();
          selection = store.selection();
        }
      }
    } else if (directStore !== undefined) {
      store = directStore;
      directStore.revSignal();
      selection = directStore.selection();
    }
    bindStore(store);
    currentSelection = selection;
    renderPanel();
  });

  let unhookScope: Disposer | undefined;

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const unhook = unhookScope;
    unhookScope = undefined;
    unhook?.();
    stopEffect();
    if (storeUnsub !== undefined) {
      const off = storeUnsub;
      storeUnsub = undefined;
      off();
    }
    for (const off of serviceOffs.splice(0)) off();
    clearListeners();
    if (style !== undefined) {
      style.remove();
    }
    if (root !== undefined) {
      root.replaceChildren();
    }
    el.replaceChildren();
    el.innerHTML = '';
  };

  unhookScope = api.effect(dispose);

  return dispose;
}

export function createInspectorExtrasExtension(): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-inspector-extras',
    version: '2.0.0-alpha.0',
    activate(api: ExtensionAPI): void {
      for (const transform of [
        inspectorExtrasBase64DecodeTransform,
        inspectorExtrasBase64EncodeTransform,
        inspectorExtrasTimestampToggleTransform,
      ]) {
        api.registerTransform(transform);
      }

      api.registerCommand({
        id: 'inspectorExtras.decodeBase64',
        titleKey: 'inspectorExtras.command.decodeBase64',
        category: 'Inspector',
        execute: (cmdCtx: CommandContext) =>
          executeTransformCommand(
            api,
            cmdCtx,
            inspectorExtrasBase64DecodeTransform,
            'inspectorExtras.notify.decodedBase64',
            'Decoded Base64 value',
          ),
      });
      api.registerCommand({
        id: 'inspectorExtras.encodeBase64',
        titleKey: 'inspectorExtras.command.encodeBase64',
        category: 'Inspector',
        execute: (cmdCtx: CommandContext) =>
          executeTransformCommand(
            api,
            cmdCtx,
            inspectorExtrasBase64EncodeTransform,
            'inspectorExtras.notify.encodedBase64',
            'Encoded string value as Base64',
          ),
      });
      api.registerCommand({
        id: 'inspectorExtras.toggleTimestamp',
        titleKey: 'inspectorExtras.command.toggleTimestamp',
        category: 'Inspector',
        execute: (cmdCtx: CommandContext) =>
          executeTransformCommand(
            api,
            cmdCtx,
            inspectorExtrasTimestampToggleTransform,
            'inspectorExtras.notify.toggledTimestamp',
            'Converted timestamp value',
          ),
      });

      if (api.ctx.getService(I18nRegistryKey) !== undefined) {
        api.registerI18n('en-US', INSPECTOR_EXTRAS_I18N_EN);
        api.registerI18n('zh-CN', INSPECTOR_EXTRAS_I18N_ZH);
      }

      const panel: ExtensionSidebarPanel = {
        id: 'inspector-extras',
        title: 'Value Decoders',
        icon: 'sparkles',
        order: 40,
        mount: (el: ExtensionHostElement): Disposer =>
          mountInspectorExtrasPanel(api, el),
      };
      api.registerSidebarPanel(panel);
    },
  });
}

export const inspectorExtrasPluginExtension: ExtensionDefinition =
  createInspectorExtrasExtension();

export default inspectorExtrasPluginExtension;
