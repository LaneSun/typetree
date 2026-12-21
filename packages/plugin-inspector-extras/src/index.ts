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
  type NodeId,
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
  ALL_INSPECTOR_EXTRAS_TRANSFORMS,
  INSPECTOR_EXTRAS_STRING_TRANSFORMS,
  inspectorExtrasBase64DecodeTransform,
  inspectorExtrasBase64EncodeTransform,
  inspectorExtrasLowercaseTransform,
  inspectorExtrasTimestampToggleTransform,
  inspectorExtrasTrimTransform,
  inspectorExtrasUppercaseTransform,
  resolveSelectedNodeId,
  resolveSelectedScalarNodeId,
  serializeNodeToJson,
} from './transforms.js';

export * from './decoders.js';
export * from './transforms.js';

type Translator = (key: string, fallback: string) => string;

export const INSPECTOR_EXTRAS_I18N_EN: Readonly<
  Record<string, string>
> = Object.freeze({
  'inspectorExtras.panel.title': 'Inspector Extras',
  'inspectorExtras.category': 'Inspector',
  'inspectorExtras.transform.base64Decode': 'Decode Base64',
  'inspectorExtras.transform.base64Encode': 'Encode Base64',
  'inspectorExtras.transform.timestampToggle': 'Toggle Timestamp',
  'inspectorExtras.transform.uppercase': 'UPPERCASE',
  'inspectorExtras.transform.lowercase': 'lowercase',
  'inspectorExtras.transform.trim': 'Trim Whitespace',
  'inspectorExtras.command.decodeBase64': 'Decode Base64 Value',
  'inspectorExtras.command.encodeBase64': 'Encode Value as Base64',
  'inspectorExtras.command.toggleTimestamp':
    'Toggle Unix Timestamp / ISO-8601',
  'inspectorExtras.command.uppercase': 'Transform String to UPPERCASE',
  'inspectorExtras.command.lowercase': 'Transform String to lowercase',
  'inspectorExtras.command.trimWhitespace': 'Trim String Whitespace',
  'inspectorExtras.command.copyNodeJson': 'Copy Node as JSON',
  'inspectorExtras.menu.uppercase': 'Transform → UPPERCASE',
  'inspectorExtras.menu.lowercase': 'Transform → lowercase',
  'inspectorExtras.menu.trim': 'Transform → Trim Whitespace',
  'inspectorExtras.menu.decodeBase64': 'Decode Base64',
  'inspectorExtras.menu.toggleTimestamp': 'Toggle Timestamp',
  'inspectorExtras.menu.copyNodeJson': 'Copy Node as JSON',
  'inspectorExtras.notify.decodedBase64': 'Decoded Base64 value in place',
  'inspectorExtras.notify.encodedBase64': 'Encoded string value as Base64',
  'inspectorExtras.notify.toggledTimestamp': 'Converted timestamp value',
  'inspectorExtras.notify.transformedUppercase':
    'Converted string to UPPERCASE',
  'inspectorExtras.notify.transformedLowercase':
    'Converted string to lowercase',
  'inspectorExtras.notify.trimmedWhitespace': 'Trimmed string whitespace',
  'inspectorExtras.notify.copiedNodeJson': 'Copied node JSON to clipboard',
  'inspectorExtras.ui.empty.title': 'Value Decoders',
  'inspectorExtras.ui.empty.selectScalar': 'Select a scalar value to inspect.',
  'inspectorExtras.ui.empty.noDecoder':
    'No decoder matched this string value.',
  'inspectorExtras.ui.section.jwt': 'JWT',
  'inspectorExtras.ui.section.base64': 'Base64',
  'inspectorExtras.ui.section.timestamp': 'Timestamp',
  'inspectorExtras.ui.section.color': 'Color',
  'inspectorExtras.ui.section.url': 'URL',
  'inspectorExtras.ui.field.expiry': 'Expiry',
  'inspectorExtras.ui.field.delta': 'Delta',
  'inspectorExtras.ui.field.header': 'Header',
  'inspectorExtras.ui.field.payload': 'Payload',
  'inspectorExtras.ui.field.bytes': 'Bytes',
  'inspectorExtras.ui.field.preview': 'Decoded UTF-8',
  'inspectorExtras.ui.field.utc': 'UTC',
  'inspectorExtras.ui.field.local': 'Local',
  'inspectorExtras.ui.field.unixSeconds': 'Unix s',
  'inspectorExtras.ui.field.unixMillis': 'Unix ms',
  'inspectorExtras.ui.field.relative': 'Relative',
  'inspectorExtras.ui.field.hex': 'Hex',
  'inspectorExtras.ui.field.rgb': 'RGB',
  'inspectorExtras.ui.field.luminance': 'Luminance',
  'inspectorExtras.ui.field.darkContrast': 'Dark #141519',
  'inspectorExtras.ui.field.lightContrast': 'Light #f5f5f5',
  'inspectorExtras.ui.field.protocol': 'Protocol',
  'inspectorExtras.ui.field.host': 'Host',
  'inspectorExtras.ui.field.pathname': 'Pathname',
  'inspectorExtras.ui.field.hash': 'Hash',
  'inspectorExtras.ui.field.queryParams': 'Query Params',
  'inspectorExtras.ui.field.noQueryParams': 'No query parameters',
  'inspectorExtras.ui.badge.urlSafe': 'URL-safe',
  'inspectorExtras.ui.jwtStatus.VALID': 'VALID',
  'inspectorExtras.ui.jwtStatus.EXPIRED': 'EXPIRED',
  'inspectorExtras.ui.jwtStatus.NO_EXP': 'NO_EXP',
  'inspectorExtras.ui.timestampFormat.unix-s': 'unix-s',
  'inspectorExtras.ui.timestampFormat.unix-ms': 'unix-ms',
  'inspectorExtras.ui.timestampFormat.iso-8601': 'iso-8601',
  'inspectorExtras.ui.colorFormat.hex': 'hex',
  'inspectorExtras.ui.colorFormat.rgb': 'rgb',
  'inspectorExtras.ui.colorFormat.oklch': 'oklch',
  'inspectorExtras.ui.wcag.AAA': 'AAA',
  'inspectorExtras.ui.wcag.AA': 'AA',
  'inspectorExtras.ui.wcag.FAIL': 'FAIL',
  'inspectorExtras.ui.button.decodeInPlace': 'Decode in Place',
  'inspectorExtras.ui.button.encodeBase64': 'Encode Base64',
  'inspectorExtras.ui.button.convert': 'Convert',
});

export const INSPECTOR_EXTRAS_I18N_ZH: Readonly<
  Record<string, string>
> = Object.freeze({
  'inspectorExtras.panel.title': '检查器扩展',
  'inspectorExtras.category': '检查器',
  'inspectorExtras.transform.base64Decode': '解码 Base64',
  'inspectorExtras.transform.base64Encode': '编码 Base64',
  'inspectorExtras.transform.timestampToggle': '切换时间戳',
  'inspectorExtras.transform.uppercase': '转为大写',
  'inspectorExtras.transform.lowercase': '转为小写',
  'inspectorExtras.transform.trim': '去除首尾空白',
  'inspectorExtras.command.decodeBase64': '解码 Base64 值',
  'inspectorExtras.command.encodeBase64': '将值编码为 Base64',
  'inspectorExtras.command.toggleTimestamp':
    '切换 Unix 时间戳 / ISO-8601',
  'inspectorExtras.command.uppercase': '将字符串转为大写',
  'inspectorExtras.command.lowercase': '将字符串转为小写',
  'inspectorExtras.command.trimWhitespace': '去除字符串首尾空白',
  'inspectorExtras.command.copyNodeJson': '复制节点为 JSON',
  'inspectorExtras.menu.uppercase': '转换 → 大写',
  'inspectorExtras.menu.lowercase': '转换 → 小写',
  'inspectorExtras.menu.trim': '转换 → 去除首尾空白',
  'inspectorExtras.menu.decodeBase64': '解码 Base64',
  'inspectorExtras.menu.toggleTimestamp': '切换时间戳',
  'inspectorExtras.menu.copyNodeJson': '复制节点为 JSON',
  'inspectorExtras.notify.decodedBase64': '已原地解码 Base64 值',
  'inspectorExtras.notify.encodedBase64': '已将字符串值编码为 Base64',
  'inspectorExtras.notify.toggledTimestamp': '已转换时间戳值',
  'inspectorExtras.notify.transformedUppercase': '已将字符串转为大写',
  'inspectorExtras.notify.transformedLowercase': '已将字符串转为小写',
  'inspectorExtras.notify.trimmedWhitespace': '已去除字符串首尾空白',
  'inspectorExtras.notify.copiedNodeJson': '已复制节点 JSON 到剪贴板',
  'inspectorExtras.ui.empty.title': '值解码器',
  'inspectorExtras.ui.empty.selectScalar': '选择一个标量值以检查。',
  'inspectorExtras.ui.empty.noDecoder': '没有解码器匹配此字符串值。',
  'inspectorExtras.ui.section.jwt': 'JWT',
  'inspectorExtras.ui.section.base64': 'Base64',
  'inspectorExtras.ui.section.timestamp': '时间戳',
  'inspectorExtras.ui.section.color': '颜色',
  'inspectorExtras.ui.section.url': 'URL',
  'inspectorExtras.ui.field.expiry': '过期时间',
  'inspectorExtras.ui.field.delta': '剩余',
  'inspectorExtras.ui.field.header': '头部',
  'inspectorExtras.ui.field.payload': '载荷',
  'inspectorExtras.ui.field.bytes': '字节数',
  'inspectorExtras.ui.field.preview': '解码后的 UTF-8',
  'inspectorExtras.ui.field.utc': 'UTC',
  'inspectorExtras.ui.field.local': '本地时间',
  'inspectorExtras.ui.field.unixSeconds': 'Unix 秒',
  'inspectorExtras.ui.field.unixMillis': 'Unix 毫秒',
  'inspectorExtras.ui.field.relative': '相对时间',
  'inspectorExtras.ui.field.hex': '十六进制',
  'inspectorExtras.ui.field.rgb': 'RGB',
  'inspectorExtras.ui.field.luminance': '亮度',
  'inspectorExtras.ui.field.darkContrast': '深色 #141519',
  'inspectorExtras.ui.field.lightContrast': '浅色 #f5f5f5',
  'inspectorExtras.ui.field.protocol': '协议',
  'inspectorExtras.ui.field.host': '主机',
  'inspectorExtras.ui.field.pathname': '路径',
  'inspectorExtras.ui.field.hash': '片段',
  'inspectorExtras.ui.field.queryParams': '查询参数',
  'inspectorExtras.ui.field.noQueryParams': '无查询参数',
  'inspectorExtras.ui.badge.urlSafe': 'URL 安全',
  'inspectorExtras.ui.jwtStatus.VALID': '有效',
  'inspectorExtras.ui.jwtStatus.EXPIRED': '已过期',
  'inspectorExtras.ui.jwtStatus.NO_EXP': '无过期',
  'inspectorExtras.ui.timestampFormat.unix-s': 'Unix 秒',
  'inspectorExtras.ui.timestampFormat.unix-ms': 'Unix 毫秒',
  'inspectorExtras.ui.timestampFormat.iso-8601': 'ISO-8601',
  'inspectorExtras.ui.colorFormat.hex': '十六进制',
  'inspectorExtras.ui.colorFormat.rgb': 'RGB',
  'inspectorExtras.ui.colorFormat.oklch': 'OKLCH',
  'inspectorExtras.ui.wcag.AAA': 'AAA',
  'inspectorExtras.ui.wcag.AA': 'AA',
  'inspectorExtras.ui.wcag.FAIL': '未通过',
  'inspectorExtras.ui.button.decodeInPlace': '原地解码',
  'inspectorExtras.ui.button.encodeBase64': '编码为 Base64',
  'inspectorExtras.ui.button.convert': '转换',
});

const PANEL_CSS = `
.tt-pane-root.tt-ie {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--tt-fg);
  border-radius: 0;
  box-shadow: none;
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
}
.tt-ie * {
  box-sizing: border-box;
  box-shadow: none;
}
.tt-pane-section.tt-ie-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 0;
  border-bottom: 1px solid var(--tt-border);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.tt-pane-section.tt-ie-section:last-child {
  border-bottom: none;
}
.tt-pane-section-head.tt-ie-section-head {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  min-height: 20px;
}
.tt-pane-section-title.tt-ie-section-title {
  color: var(--tt-fg-bright);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.tt-pane-block.tt-ie-block {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.tt-pane-row.tt-ie-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  min-height: 20px;
  padding: 0;
  border: 0;
  background: transparent;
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
  border-radius: 0;
  background: var(--tt-bg-surface, var(--tt-bg-sunken));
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
  background: var(--tt-bg-surface, var(--tt-bg-sunken));
  border: 1px solid var(--tt-border);
  border-radius: 0;
  color: var(--tt-fg);
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  box-shadow: none;
}
.tt-ie-swatch {
  height: 20px;
  border: 1px solid var(--tt-border);
  border-radius: 0;
  box-shadow: none;
}
.tt-pane-btn.tt-ie-btn {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--tt-border);
  border-radius: 0;
  background: var(--tt-bg-surface, var(--tt-bg-elevated));
  color: var(--tt-fg);
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  box-shadow: none;
}
.tt-pane-btn.tt-ie-btn:hover {
  background: var(--tt-bg-hover);
  border-color: var(--tt-accent, var(--tt-focus-ring, var(--tt-cursor-accent)));
}
.tt-pane-btn.tt-ie-btn:focus-visible {
  outline: 1px solid var(--tt-accent, var(--tt-focus-ring, var(--tt-cursor-accent)));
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
  border: 0;
  border-bottom: 1px solid var(--tt-border);
  vertical-align: top;
  overflow-wrap: anywhere;
}
.tt-ie-params tr:last-child td {
  border-bottom: none;
}
.tt-ie-param-key {
  width: 40%;
  color: var(--tt-hue-amber-fg);
  background: var(--tt-bg-surface, var(--tt-bg-sunken));
}
.tt-ie-param-value {
  color: var(--tt-fg);
  background: transparent;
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
  border: 1px solid var(--tt-hue-cyan-stroke, var(--tt-border));
  border-radius: 0;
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

function localizeJwtStatus(
  status: JwtInsight['status'],
  t: Translator,
): string {
  switch (status) {
    case 'VALID':
      return t('inspectorExtras.ui.jwtStatus.VALID', 'VALID');
    case 'EXPIRED':
      return t('inspectorExtras.ui.jwtStatus.EXPIRED', 'EXPIRED');
    case 'NO_EXP':
      return t('inspectorExtras.ui.jwtStatus.NO_EXP', 'NO_EXP');
  }
}

function localizeTimestampFormat(
  format: TimestampInsight['sourceFormat'],
  t: Translator,
): string {
  switch (format) {
    case 'unix-s':
      return t('inspectorExtras.ui.timestampFormat.unix-s', 'unix-s');
    case 'unix-ms':
      return t('inspectorExtras.ui.timestampFormat.unix-ms', 'unix-ms');
    case 'iso-8601':
      return t('inspectorExtras.ui.timestampFormat.iso-8601', 'iso-8601');
  }
}

function localizeColorFormat(
  format: ColorInsight['format'],
  t: Translator,
): string {
  switch (format) {
    case 'hex':
      return t('inspectorExtras.ui.colorFormat.hex', 'hex');
    case 'rgb':
      return t('inspectorExtras.ui.colorFormat.rgb', 'rgb');
    case 'oklch':
      return t('inspectorExtras.ui.colorFormat.oklch', 'oklch');
  }
}

function localizeWcagRating(
  rating: ColorInsight['ratingDark'],
  t: Translator,
): string {
  switch (rating) {
    case 'AAA':
      return t('inspectorExtras.ui.wcag.AAA', 'AAA');
    case 'AA':
      return t('inspectorExtras.ui.wcag.AA', 'AA');
    case 'FAIL':
      return t('inspectorExtras.ui.wcag.FAIL', 'FAIL');
  }
}

const EMPTY_FORMAT_CHIPS: readonly {
  readonly format: 'JWT' | 'Base64' | 'Timestamp' | 'Color' | 'URL';
  readonly key: string;
  readonly fallback: string;
}[] = [
  {
    format: 'JWT',
    key: 'inspectorExtras.ui.section.jwt',
    fallback: 'JWT',
  },
  {
    format: 'Base64',
    key: 'inspectorExtras.ui.section.base64',
    fallback: 'Base64',
  },
  {
    format: 'Timestamp',
    key: 'inspectorExtras.ui.section.timestamp',
    fallback: 'Timestamp',
  },
  {
    format: 'Color',
    key: 'inspectorExtras.ui.section.color',
    fallback: 'Color',
  },
  {
    format: 'URL',
    key: 'inspectorExtras.ui.section.url',
    fallback: 'URL',
  },
];

function appendField(
  doc: Document,
  parent: HTMLElement,
  label: string,
  value: string,
  field: string,
): HTMLDivElement {
  const row = createEl(doc, 'div', 'tt-pane-row tt-ie-row');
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
  const wrapper = createEl(doc, 'div', 'tt-pane-block tt-ie-block');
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
  const button = createEl(doc, 'button', 'tt-pane-btn tt-ie-btn', label);
  button.setAttribute('type', 'button');
  button.setAttribute('data-action', action);
  addClick(button, () => onAction(action));
  return button;
}

function createSection(
  doc: Document,
  card: string,
  title: string,
): { section: HTMLDivElement; head: HTMLDivElement } {
  const section = createEl(doc, 'div', 'tt-pane-section tt-ie-section');
  section.setAttribute('data-card', card);
  const head = createEl(doc, 'div', 'tt-pane-section-head tt-ie-section-head');
  head.appendChild(
    createEl(doc, 'span', 'tt-pane-section-title tt-ie-section-title', title),
  );
  section.appendChild(head);
  return { section, head };
}

function renderJwtCard(
  doc: Document,
  jwt: JwtInsight,
  t: Translator,
): HTMLElement {
  const { section, head } = createSection(
    doc,
    'jwt',
    t('inspectorExtras.ui.section.jwt', 'JWT'),
  );
  const pill = createEl(
    doc,
    'span',
    `tt-ie-pill tt-ie-pill--${statusHue(jwt.status)}`,
    localizeJwtStatus(jwt.status, t),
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
  if (jwt.expiresAtIso !== undefined) {
    appendField(
      doc,
      section,
      t('inspectorExtras.ui.field.expiry', 'Expiry'),
      jwt.expiresAtIso,
      'expiry-iso',
    );
  }
  if (jwt.expiryDelta !== undefined) {
    appendField(
      doc,
      section,
      t('inspectorExtras.ui.field.delta', 'Delta'),
      jwt.expiryDelta,
      'expiry-delta',
    );
  }
  appendLabeledPre(
    doc,
    section,
    t('inspectorExtras.ui.field.header', 'Header'),
    JSON.stringify(jwt.header, null, 2),
    'jwt-header',
  );
  appendLabeledPre(
    doc,
    section,
    t('inspectorExtras.ui.field.payload', 'Payload'),
    JSON.stringify(jwt.payload, null, 2),
    'jwt-payload',
  );
  return section;
}

function renderBase64Card(
  doc: Document,
  base64: Base64Insight,
  t: Translator,
  addClick: ClickAdder,
  onAction: ActionHandler,
): HTMLElement {
  const { section, head } = createSection(
    doc,
    'base64',
    t('inspectorExtras.ui.section.base64', 'Base64'),
  );
  if (base64.isUrlSafe) {
    const badge = createEl(
      doc,
      'span',
      'tt-ie-pill tt-ie-pill--blue',
      t('inspectorExtras.ui.badge.urlSafe', 'URL-safe'),
    );
    badge.setAttribute('data-field', 'url-safe');
    head.appendChild(badge);
  }
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.bytes', 'Bytes'),
    String(base64.byteLength),
    'byte-length',
  );
  appendLabeledPre(
    doc,
    section,
    t('inspectorExtras.ui.field.preview', 'Decoded UTF-8'),
    base64.preview,
    'preview',
  );
  section.appendChild(
    makeActionButton(
      doc,
      t('inspectorExtras.ui.button.decodeInPlace', 'Decode in Place'),
      'decode-base64',
      addClick,
      onAction,
    ),
  );
  return section;
}

function renderTimestampCard(
  doc: Document,
  timestamp: TimestampInsight,
  t: Translator,
  addClick: ClickAdder,
  onAction: ActionHandler,
): HTMLElement {
  const { section, head } = createSection(
    doc,
    'timestamp',
    t('inspectorExtras.ui.section.timestamp', 'Timestamp'),
  );
  const badge = createEl(
    doc,
    'span',
    'tt-ie-pill tt-ie-pill--cyan',
    localizeTimestampFormat(timestamp.sourceFormat, t),
  );
  badge.setAttribute('data-field', 'source-format');
  head.appendChild(badge);
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.utc', 'UTC'),
    timestamp.utcIso,
    'utc-iso',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.local', 'Local'),
    timestamp.localString,
    'local',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.unixSeconds', 'Unix s'),
    String(timestamp.unixSeconds),
    'unix-seconds',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.unixMillis', 'Unix ms'),
    String(timestamp.unixMillis),
    'unix-millis',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.relative', 'Relative'),
    timestamp.relative,
    'relative',
  );
  section.appendChild(
    makeActionButton(
      doc,
      t('inspectorExtras.ui.button.convert', 'Convert'),
      'toggle-timestamp',
      addClick,
      onAction,
    ),
  );
  return section;
}

function renderColorCard(
  doc: Document,
  color: ColorInsight,
  t: Translator,
): HTMLElement {
  const { section, head } = createSection(
    doc,
    'color',
    t('inspectorExtras.ui.section.color', 'Color'),
  );
  const badge = createEl(
    doc,
    'span',
    'tt-ie-pill tt-ie-pill--purple',
    localizeColorFormat(color.format, t),
  );
  badge.setAttribute('data-field', 'format');
  head.appendChild(badge);

  const swatch = createEl(doc, 'div', 'tt-ie-swatch');
  swatch.setAttribute('data-field', 'swatch');
  swatch.style.background = color.cssColor;
  section.appendChild(swatch);

  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.hex', 'Hex'),
    color.hex,
    'hex',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.rgb', 'RGB'),
    color.cssColor,
    'css-color',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.luminance', 'Luminance'),
    color.luminance.toFixed(4),
    'luminance',
  );

  const darkRow = appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.darkContrast', 'Dark #141519'),
    `${color.contrastDark.toFixed(2)}:1`,
    'contrast-dark',
  );
  const darkPill = createEl(
    doc,
    'span',
    `tt-ie-pill tt-ie-pill--${ratingHue(color.ratingDark)}`,
    localizeWcagRating(color.ratingDark, t),
  );
  darkPill.setAttribute('data-rating', color.ratingDark);
  darkPill.setAttribute('data-rating-dark', color.ratingDark);
  darkRow.appendChild(darkPill);

  const lightRow = appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.lightContrast', 'Light #f5f5f5'),
    `${color.contrastLight.toFixed(2)}:1`,
    'contrast-light',
  );
  const lightPill = createEl(
    doc,
    'span',
    `tt-ie-pill tt-ie-pill--${ratingHue(color.ratingLight)}`,
    localizeWcagRating(color.ratingLight, t),
  );
  lightPill.setAttribute('data-rating', color.ratingLight);
  lightPill.setAttribute('data-rating-light', color.ratingLight);
  lightRow.appendChild(lightPill);

  return section;
}

function renderUrlCard(
  doc: Document,
  url: UrlInsight,
  t: Translator,
): HTMLElement {
  const { section } = createSection(
    doc,
    'url',
    t('inspectorExtras.ui.section.url', 'URL'),
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.protocol', 'Protocol'),
    url.protocol,
    'protocol',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.host', 'Host'),
    url.host,
    'host',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.pathname', 'Pathname'),
    url.pathname,
    'pathname',
  );
  appendField(
    doc,
    section,
    t('inspectorExtras.ui.field.hash', 'Hash'),
    url.hash,
    'hash',
  );

  const block = createEl(doc, 'div', 'tt-pane-block tt-ie-block');
  block.setAttribute('data-field', 'query-params');
  block.appendChild(
    createEl(
      doc,
      'span',
      'tt-ie-label',
      t('inspectorExtras.ui.field.queryParams', 'Query Params'),
    ),
  );
  if (url.queryParams.length === 0) {
    block.appendChild(
      createEl(
        doc,
        'span',
        'tt-ie-muted',
        t('inspectorExtras.ui.field.noQueryParams', 'No query parameters'),
      ),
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
    block.appendChild(table);
  }
  section.appendChild(block);
  return section;
}

function renderEmptyCard(
  doc: Document,
  hasSelectedString: boolean,
  t: Translator,
  addClick: ClickAdder,
  onAction: ActionHandler,
): HTMLElement {
  const { section } = createSection(
    doc,
    'empty',
    t('inspectorExtras.ui.empty.title', 'Value Decoders'),
  );
  section.appendChild(
    createEl(
      doc,
      'span',
      'tt-ie-muted',
      hasSelectedString
        ? t(
            'inspectorExtras.ui.empty.noDecoder',
            'No decoder matched this string value.',
          )
        : t(
            'inspectorExtras.ui.empty.selectScalar',
            'Select a scalar value to inspect.',
          ),
    ),
  );
  const formats = createEl(doc, 'div', 'tt-ie-formats');
  formats.setAttribute('data-field', 'supported-formats');
  for (const chipSpec of EMPTY_FORMAT_CHIPS) {
    const chip = createEl(
      doc,
      'span',
      'tt-ie-format',
      t(chipSpec.key, chipSpec.fallback),
    );
    chip.setAttribute('data-format', chipSpec.format);
    formats.appendChild(chip);
  }
  section.appendChild(formats);
  if (hasSelectedString) {
    section.appendChild(
      makeActionButton(
        doc,
        t('inspectorExtras.ui.button.encodeBase64', 'Encode Base64'),
        'encode-base64',
        addClick,
        onAction,
      ),
    );
  }
  return section;
}

function renderCardsDom(
  doc: Document,
  root: HTMLElement,
  snapshot: PanelSnapshot,
  t: Translator,
  addClick: ClickAdder,
  onAction: ActionHandler,
): void {
  root.replaceChildren();
  const { insights } = snapshot;
  if (insights.jwt !== null) {
    root.appendChild(renderJwtCard(doc, insights.jwt, t));
  }
  if (insights.base64 !== null) {
    root.appendChild(
      renderBase64Card(doc, insights.base64, t, addClick, onAction),
    );
  }
  if (insights.timestamp !== null) {
    root.appendChild(
      renderTimestampCard(doc, insights.timestamp, t, addClick, onAction),
    );
  }
  if (insights.color !== null) {
    root.appendChild(renderColorCard(doc, insights.color, t));
  }
  if (insights.url !== null) {
    root.appendChild(renderUrlCard(doc, insights.url, t));
  }
  if (!insights.hasAny) {
    root.appendChild(
      renderEmptyCard(
        doc,
        snapshot.hasSelectedString,
        t,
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

function rowHtml(
  label: string,
  value: string,
  field: string,
  extras = '',
): string {
  return `<div class="tt-pane-row tt-ie-row" data-field="${escapeHtml(
    field,
  )}"><span class="tt-ie-label">${escapeHtml(
    label,
  )}</span><span class="tt-ie-value">${escapeHtml(
    value,
  )}</span>${extras}</div>`;
}

function preBlockHtml(label: string, content: string, field: string): string {
  return `<div class="tt-pane-block tt-ie-block" data-field="${escapeHtml(
    field,
  )}"><span class="tt-ie-label">${escapeHtml(
    label,
  )}</span><pre class="tt-ie-pre">${escapeHtml(content)}</pre></div>`;
}

function sectionHeadHtml(title: string, extras = ''): string {
  return `<div class="tt-pane-section-head tt-ie-section-head"><span class="tt-pane-section-title tt-ie-section-title">${escapeHtml(
    title,
  )}</span>${extras}</div>`;
}

function buildFallbackHtml(snapshot: PanelSnapshot, t: Translator): string {
  const { insights } = snapshot;
  const parts: string[] = [];
  if (insights.jwt !== null) {
    const jwt = insights.jwt;
    const alg =
      jwt.algorithm !== undefined
        ? `<span class="tt-ie-badge tt-ie-pill--purple" data-field="algorithm">${escapeHtml(
            jwt.algorithm,
          )}</span>`
        : '';
    parts.push(
      `<div class="tt-pane-section tt-ie-section" data-card="jwt">${sectionHeadHtml(
        t('inspectorExtras.ui.section.jwt', 'JWT'),
        `<span class="tt-ie-pill tt-ie-pill--${statusHue(
          jwt.status,
        )}" data-status="${escapeHtml(jwt.status)}">${escapeHtml(
          localizeJwtStatus(jwt.status, t),
        )}</span>${alg}`,
      )}${
        jwt.expiresAtIso !== undefined
          ? rowHtml(
              t('inspectorExtras.ui.field.expiry', 'Expiry'),
              jwt.expiresAtIso,
              'expiry-iso',
            )
          : ''
      }${
        jwt.expiryDelta !== undefined
          ? rowHtml(
              t('inspectorExtras.ui.field.delta', 'Delta'),
              jwt.expiryDelta,
              'expiry-delta',
            )
          : ''
      }${preBlockHtml(
        t('inspectorExtras.ui.field.header', 'Header'),
        JSON.stringify(jwt.header, null, 2),
        'jwt-header',
      )}${preBlockHtml(
        t('inspectorExtras.ui.field.payload', 'Payload'),
        JSON.stringify(jwt.payload, null, 2),
        'jwt-payload',
      )}</div>`,
    );
  }
  if (insights.base64 !== null) {
    const b64 = insights.base64;
    const urlSafe = b64.isUrlSafe
      ? `<span class="tt-ie-pill tt-ie-pill--blue" data-field="url-safe">${escapeHtml(
          t('inspectorExtras.ui.badge.urlSafe', 'URL-safe'),
        )}</span>`
      : '';
    parts.push(
      `<div class="tt-pane-section tt-ie-section" data-card="base64">${sectionHeadHtml(
        t('inspectorExtras.ui.section.base64', 'Base64'),
        urlSafe,
      )}${rowHtml(
        t('inspectorExtras.ui.field.bytes', 'Bytes'),
        String(b64.byteLength),
        'byte-length',
      )}${preBlockHtml(
        t('inspectorExtras.ui.field.preview', 'Decoded UTF-8'),
        b64.preview,
        'preview',
      )}<button type="button" class="tt-pane-btn tt-ie-btn" data-action="decode-base64">${escapeHtml(
        t('inspectorExtras.ui.button.decodeInPlace', 'Decode in Place'),
      )}</button></div>`,
    );
  }
  if (insights.timestamp !== null) {
    const ts = insights.timestamp;
    parts.push(
      `<div class="tt-pane-section tt-ie-section" data-card="timestamp">${sectionHeadHtml(
        t('inspectorExtras.ui.section.timestamp', 'Timestamp'),
        `<span class="tt-ie-pill tt-ie-pill--cyan" data-field="source-format">${escapeHtml(
          localizeTimestampFormat(ts.sourceFormat, t),
        )}</span>`,
      )}${rowHtml(
        t('inspectorExtras.ui.field.utc', 'UTC'),
        ts.utcIso,
        'utc-iso',
      )}${rowHtml(
        t('inspectorExtras.ui.field.local', 'Local'),
        ts.localString,
        'local',
      )}${rowHtml(
        t('inspectorExtras.ui.field.unixSeconds', 'Unix s'),
        String(ts.unixSeconds),
        'unix-seconds',
      )}${rowHtml(
        t('inspectorExtras.ui.field.unixMillis', 'Unix ms'),
        String(ts.unixMillis),
        'unix-millis',
      )}${rowHtml(
        t('inspectorExtras.ui.field.relative', 'Relative'),
        ts.relative,
        'relative',
      )}<button type="button" class="tt-pane-btn tt-ie-btn" data-action="toggle-timestamp">${escapeHtml(
        t('inspectorExtras.ui.button.convert', 'Convert'),
      )}</button></div>`,
    );
  }
  if (insights.color !== null) {
    const color = insights.color;
    parts.push(
      `<div class="tt-pane-section tt-ie-section" data-card="color">${sectionHeadHtml(
        t('inspectorExtras.ui.section.color', 'Color'),
        `<span class="tt-ie-pill tt-ie-pill--purple" data-field="format">${escapeHtml(
          localizeColorFormat(color.format, t),
        )}</span>`,
      )}<div class="tt-ie-swatch" data-field="swatch" style="background:${escapeHtml(
        color.cssColor,
      )}"></div>${rowHtml(
        t('inspectorExtras.ui.field.hex', 'Hex'),
        color.hex,
        'hex',
      )}${rowHtml(
        t('inspectorExtras.ui.field.rgb', 'RGB'),
        color.cssColor,
        'css-color',
      )}${rowHtml(
        t('inspectorExtras.ui.field.luminance', 'Luminance'),
        color.luminance.toFixed(4),
        'luminance',
      )}${rowHtml(
        t('inspectorExtras.ui.field.darkContrast', 'Dark #141519'),
        `${color.contrastDark.toFixed(2)}:1`,
        'contrast-dark',
        `<span class="tt-ie-pill tt-ie-pill--${ratingHue(
          color.ratingDark,
        )}" data-rating="${escapeHtml(
          color.ratingDark,
        )}" data-rating-dark="${escapeHtml(
          color.ratingDark,
        )}">${escapeHtml(localizeWcagRating(color.ratingDark, t))}</span>`,
      )}${rowHtml(
        t('inspectorExtras.ui.field.lightContrast', 'Light #f5f5f5'),
        `${color.contrastLight.toFixed(2)}:1`,
        'contrast-light',
        `<span class="tt-ie-pill tt-ie-pill--${ratingHue(
          color.ratingLight,
        )}" data-rating="${escapeHtml(
          color.ratingLight,
        )}" data-rating-light="${escapeHtml(
          color.ratingLight,
        )}">${escapeHtml(localizeWcagRating(color.ratingLight, t))}</span>`,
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
    const queryBlock =
      rows.length > 0
        ? `<table class="tt-ie-params"><tbody>${rows}</tbody></table>`
        : `<span class="tt-ie-muted">${escapeHtml(
            t(
              'inspectorExtras.ui.field.noQueryParams',
              'No query parameters',
            ),
          )}</span>`;
    parts.push(
      `<div class="tt-pane-section tt-ie-section" data-card="url">${sectionHeadHtml(
        t('inspectorExtras.ui.section.url', 'URL'),
      )}${rowHtml(
        t('inspectorExtras.ui.field.protocol', 'Protocol'),
        url.protocol,
        'protocol',
      )}${rowHtml(
        t('inspectorExtras.ui.field.host', 'Host'),
        url.host,
        'host',
      )}${rowHtml(
        t('inspectorExtras.ui.field.pathname', 'Pathname'),
        url.pathname,
        'pathname',
      )}${rowHtml(
        t('inspectorExtras.ui.field.hash', 'Hash'),
        url.hash,
        'hash',
      )}<div class="tt-pane-block tt-ie-block" data-field="query-params"><span class="tt-ie-label">${escapeHtml(
        t('inspectorExtras.ui.field.queryParams', 'Query Params'),
      )}</span>${queryBlock}</div></div>`,
    );
  }
  if (!insights.hasAny) {
    const button = snapshot.hasSelectedString
      ? `<button type="button" class="tt-pane-btn tt-ie-btn" data-action="encode-base64">${escapeHtml(
          t('inspectorExtras.ui.button.encodeBase64', 'Encode Base64'),
        )}</button>`
      : '';
    const hint = snapshot.hasSelectedString
      ? t(
          'inspectorExtras.ui.empty.noDecoder',
          'No decoder matched this string value.',
        )
      : t(
          'inspectorExtras.ui.empty.selectScalar',
          'Select a scalar value to inspect.',
        );
    parts.push(
      `<div class="tt-pane-section tt-ie-section" data-card="empty">${sectionHeadHtml(
        t('inspectorExtras.ui.empty.title', 'Value Decoders'),
      )}<span class="tt-ie-muted">${escapeHtml(
        hint,
      )}</span><div class="tt-ie-formats" data-field="supported-formats">${EMPTY_FORMAT_CHIPS.map(
        (chip) =>
          `<span class="tt-ie-format" data-format="${escapeHtml(
            chip.format,
          )}">${escapeHtml(t(chip.key, chip.fallback))}</span>`,
      ).join('')}</div>${button}</div>`,
    );
  }
  return `<style>${PANEL_CSS}</style><div class="tt-pane-root tt-ie">${parts.join(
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

type LocalizedCategory = (() => string) & {
  trim(): string;
  toLowerCase(): string;
  toString(): string;
  valueOf(): string;
};

function localizedCategory(api: ExtensionAPI): string {
  const resolve = (): string =>
    translate(api, 'inspectorExtras.category', 'Inspector');
  const category = (() => resolve()) as unknown as LocalizedCategory;
  category.trim = () => resolve().trim();
  category.toLowerCase = () => resolve().toLowerCase();
  category.toString = () => resolve();
  category.valueOf = () => resolve();
  return category as unknown as string;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isDocStore(value: unknown): value is DocStore {
  if (!isRecord(value)) return false;
  const reader = (value as { reader?: unknown }).reader;
  return (
    isRecord(reader) &&
    typeof (reader as { exists?: unknown }).exists === 'function' &&
    typeof (value as { selection?: unknown }).selection === 'function' &&
    typeof (value as { dispatch?: unknown }).dispatch === 'function' &&
    typeof (value as { subscribe?: unknown }).subscribe === 'function'
  );
}

function isNodeIdNumber(value: unknown): value is NodeId {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
  );
}

function isSemanticSelection(value: unknown): value is SemanticSelection {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'nodes':
      return Array.isArray(value.nodeIds);
    case 'text':
      return typeof value.nodeId === 'number';
    case 'cells':
      return isRecord(value.focus) && typeof value.focus.colKey === 'string';
    case 'slot':
      return true;
    default:
      return false;
  }
}

function nodeSelectionFor(nodeId: NodeId): SemanticSelection {
  return {
    type: 'nodes',
    anchorId: nodeId,
    focusId: nodeId,
    nodeIds: [nodeId],
  };
}

function resolveExplicitMenuTarget(
  rawCtx: unknown,
): { readonly selection: SemanticSelection | null } | null {
  if (typeof rawCtx === 'number') {
    return {
      selection: isNodeIdNumber(rawCtx) ? nodeSelectionFor(rawCtx) : null,
    };
  }
  if (!isRecord(rawCtx)) return null;
  if (isNodeIdNumber(rawCtx.nodeId)) {
    return { selection: nodeSelectionFor(rawCtx.nodeId) };
  }
  if (isNodeIdNumber(rawCtx.targetNodeId)) {
    return { selection: nodeSelectionFor(rawCtx.targetNodeId) };
  }
  if (isNodeIdNumber(rawCtx.focusId)) {
    return { selection: nodeSelectionFor(rawCtx.focusId) };
  }
  if (
    Object.prototype.hasOwnProperty.call(rawCtx, 'selection') &&
    rawCtx.selection !== undefined
  ) {
    return {
      selection: isSemanticSelection(rawCtx.selection)
        ? rawCtx.selection
        : null,
    };
  }
  return null;
}

function resolveMenuTarget(
  api: ExtensionAPI,
  rawCtx: unknown,
): { readonly store: DocStore; readonly selection: SemanticSelection | null } | null {
  const workbench = api.ctx.getService(WorkbenchServiceKey);
  const rawStore = isRecord(rawCtx) ? rawCtx.store : undefined;
  const explicitStore = isDocStore(rawStore)
    ? rawStore
    : isDocStore(rawCtx)
      ? rawCtx
      : undefined;
  const wbStore = workbench?.store.peek();
  const store =
    explicitStore ??
    wbStore ??
    api.ctx.getService(DocStoreKey);
  if (store === undefined) return null;
  const explicit = resolveExplicitMenuTarget(rawCtx);
  const selection =
    explicit !== null
      ? explicit.selection
      : workbench !== undefined &&
          (explicitStore === undefined || explicitStore === wbStore)
        ? workbench.selection.peek()
        : store.selection.peek();
  return { store, selection };
}

function writeClipboardText(text: string): void {
  if (typeof navigator === 'undefined') return;
  const clipboard: Clipboard | undefined = navigator.clipboard;
  if (
    clipboard === undefined ||
    typeof clipboard.writeText !== 'function'
  ) {
    return;
  }
  try {
    const pending: unknown = clipboard.writeText(text);
    if (isPromiseLike(pending)) {
      pending.then(undefined, () => {});
    }
  } catch {
    // Clipboard access can fail in restricted environments.
  }
}

function copySelectedNodeJson(
  api: ExtensionAPI,
  target: { readonly store: DocStore; readonly selection: SemanticSelection | null },
): boolean {
  const nodeId = resolveSelectedNodeId(target.store.reader, target.selection);
  if (nodeId === NONE_ID) return false;
  const json = serializeNodeToJson(target.store.reader, nodeId);
  if (json === null) return false;
  writeClipboardText(json);
  api.notify(
    translate(
      api,
      'inspectorExtras.notify.copiedNodeJson',
      'Copied node JSON to clipboard',
    ),
  );
  return true;
}

function executeCopyNodeJsonCommand(
  api: ExtensionAPI,
  cmdCtx: CommandContext,
): boolean {
  const target = resolveCommandTarget(cmdCtx);
  if (target === null) return false;
  return copySelectedNodeJson(api, target);
}

function menuTransformCanApply(
  api: ExtensionAPI,
  rawCtx: unknown,
  transform: TransformPlugin,
): boolean {
  const target = resolveMenuTarget(api, rawCtx);
  if (target === null) return false;
  return transform.canApply({
    reader: target.store.reader,
    store: target.store,
    selection: target.selection,
  });
}

function runMenuTransform(
  api: ExtensionAPI,
  rawCtx: unknown,
  transform: TransformPlugin,
  notifyKey: string,
  fallbackMessage: string,
): void {
  const target = resolveMenuTarget(api, rawCtx);
  if (target === null) return;
  const transformCtx: TransformContext = {
    reader: target.store.reader,
    store: target.store,
    selection: target.selection,
  };
  const tx = transform.buildTransaction(transformCtx);
  if (tx === null) return;
  target.store.dispatch(tx);
  api.notify(translate(api, notifyKey, fallbackMessage));
}

function menuCanCopyNodeJson(api: ExtensionAPI, rawCtx: unknown): boolean {
  const target = resolveMenuTarget(api, rawCtx);
  if (target === null) return false;
  return (
    resolveSelectedNodeId(target.store.reader, target.selection) !== NONE_ID
  );
}

function runMenuCopyNodeJson(api: ExtensionAPI, rawCtx: unknown): void {
  const target = resolveMenuTarget(api, rawCtx);
  if (target === null) return;
  copySelectedNodeJson(api, target);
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
  let currentLocale =
    api.ctx.getService(I18nRegistryKey)?.locale.peek() ?? 'en-US';
  let storeUnsub: Disposer | undefined;
  let lastStore: DocStore | undefined;
  let lastRev = -1;
  let lastSelection: SemanticSelection | null = null;
  let lastLocale = '';
  let hasRendered = false;
  const listenerCleanups: Array<() => void> = [];

  let style: HTMLStyleElement | undefined;
  let root: HTMLDivElement | undefined;

  if (canUseDom && doc !== undefined) {
    el.replaceChildren();
    style = doc.createElement('style');
    style.textContent = PANEL_CSS;
    root = doc.createElement('div');
    root.className = 'tt-pane-root tt-ie';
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

  const t: Translator = (key, fallback) => translate(api, key, fallback);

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
      selectionEquals(selection, lastSelection) &&
      currentLocale === lastLocale
    ) {
      return;
    }
    hasRendered = true;
    lastStore = store;
    lastRev = rev;
    lastSelection = selection;
    lastLocale = currentLocale;
    const snapshot = computeSnapshot(store, selection);
    if (canUseDom && doc !== undefined && root !== undefined) {
      clearListeners();
      renderCardsDom(doc, root, snapshot, t, addClick, onAction);
    } else {
      clearListeners();
      el.innerHTML = buildFallbackHtml(snapshot, t);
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
  const i18nTick = signal(0);
  const serviceOffs: Disposer[] = [
    api.ctx.onServiceChange(WorkbenchServiceKey, () => {
      if (!disposed) serviceTick(serviceTick.peek() + 1);
    }),
    api.ctx.onServiceChange(DocStoreKey, () => {
      if (!disposed) serviceTick(serviceTick.peek() + 1);
    }),
    api.ctx.onServiceChange(I18nRegistryKey, () => {
      if (!disposed) i18nTick(i18nTick.peek() + 1);
    }),
  ];

  const stopEffect = effect(() => {
    if (disposed) return;
    serviceTick();
    i18nTick();
    const i18n = api.ctx.getService(I18nRegistryKey);
    currentLocale = i18n?.locale() ?? 'en-US';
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
    style = undefined;
    root = undefined;
    el.replaceChildren();
    el.innerHTML = '';
    currentStore = undefined;
    currentSelection = null;
    lastStore = undefined;
    lastRev = -1;
    lastSelection = null;
    lastLocale = '';
    hasRendered = false;
  };

  unhookScope = api.effect(dispose);

  return dispose;
}

export function createInspectorExtrasExtension(): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-inspector-extras',
    version: '2.0.0-alpha.1',
    activate(api: ExtensionAPI): void {
      if (api.ctx.getService(I18nRegistryKey) !== undefined) {
        api.registerI18n('en-US', INSPECTOR_EXTRAS_I18N_EN);
        api.registerI18n('zh-CN', INSPECTOR_EXTRAS_I18N_ZH);
      }

      for (const transform of [
        ...ALL_INSPECTOR_EXTRAS_TRANSFORMS,
        ...INSPECTOR_EXTRAS_STRING_TRANSFORMS,
      ]) {
        api.registerTransform(transform);
      }

      const category = localizedCategory(api);

      api.registerCommand({
        id: 'inspectorExtras.decodeBase64',
        titleKey: 'inspectorExtras.command.decodeBase64',
        category,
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
        category,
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
        category,
        execute: (cmdCtx: CommandContext) =>
          executeTransformCommand(
            api,
            cmdCtx,
            inspectorExtrasTimestampToggleTransform,
            'inspectorExtras.notify.toggledTimestamp',
            'Converted timestamp value',
          ),
      });
      api.registerCommand({
        id: 'inspectorExtras.uppercase',
        titleKey: 'inspectorExtras.command.uppercase',
        category,
        execute: (cmdCtx: CommandContext) =>
          executeTransformCommand(
            api,
            cmdCtx,
            inspectorExtrasUppercaseTransform,
            'inspectorExtras.notify.transformedUppercase',
            'Converted string to UPPERCASE',
          ),
      });
      api.registerCommand({
        id: 'inspectorExtras.lowercase',
        titleKey: 'inspectorExtras.command.lowercase',
        category,
        execute: (cmdCtx: CommandContext) =>
          executeTransformCommand(
            api,
            cmdCtx,
            inspectorExtrasLowercaseTransform,
            'inspectorExtras.notify.transformedLowercase',
            'Converted string to lowercase',
          ),
      });
      api.registerCommand({
        id: 'inspectorExtras.trimWhitespace',
        titleKey: 'inspectorExtras.command.trimWhitespace',
        category,
        execute: (cmdCtx: CommandContext) =>
          executeTransformCommand(
            api,
            cmdCtx,
            inspectorExtrasTrimTransform,
            'inspectorExtras.notify.trimmedWhitespace',
            'Trimmed string whitespace',
          ),
      });
      api.registerCommand({
        id: 'inspectorExtras.copyNodeJson',
        titleKey: 'inspectorExtras.command.copyNodeJson',
        category,
        execute: (cmdCtx: CommandContext) =>
          executeCopyNodeJsonCommand(api, cmdCtx),
      });

      const title = (): string =>
        translate(api, 'inspectorExtras.panel.title', 'Inspector Extras');
      const mount = (el: ExtensionHostElement): Disposer =>
        mountInspectorExtrasPanel(api, el);
      if (typeof api.registerView === 'function') {
        api.registerView({
          id: 'inspector-extras.tools',
          containerId: 'inspector',
          title,
          icon: 'sparkles',
          order: 20,
          collapsible: true,
          defaultCollapsed: false,
          keepAlive: true,
          mount,
        });
      } else if (typeof api.registerSidebarPanel === 'function') {
        api.registerSidebarPanel({
          id: 'inspector-extras.tools',
          title,
          icon: 'sparkles',
          order: 20,
          mount,
        });
      }

      if (typeof api.registerMenuItem === 'function') {
        api.registerMenuItem({
          id: 'inspector-extras.transform.uppercase',
          location: 'editor/context',
          group: '5_plugin_transform',
          order: 10,
          icon: 'sparkles',
          label: () =>
            translate(
              api,
              'inspectorExtras.menu.uppercase',
              'Transform → UPPERCASE',
            ),
          when: (ctx) =>
            menuTransformCanApply(api, ctx, inspectorExtrasUppercaseTransform),
          run: (ctx) =>
            runMenuTransform(
              api,
              ctx,
              inspectorExtrasUppercaseTransform,
              'inspectorExtras.notify.transformedUppercase',
              'Converted string to UPPERCASE',
            ),
        });
        api.registerMenuItem({
          id: 'inspector-extras.transform.lowercase',
          location: 'editor/context',
          group: '5_plugin_transform',
          order: 20,
          icon: 'sparkles',
          label: () =>
            translate(
              api,
              'inspectorExtras.menu.lowercase',
              'Transform → lowercase',
            ),
          when: (ctx) =>
            menuTransformCanApply(api, ctx, inspectorExtrasLowercaseTransform),
          run: (ctx) =>
            runMenuTransform(
              api,
              ctx,
              inspectorExtrasLowercaseTransform,
              'inspectorExtras.notify.transformedLowercase',
              'Converted string to lowercase',
            ),
        });
        api.registerMenuItem({
          id: 'inspector-extras.transform.trim',
          location: 'editor/context',
          group: '5_plugin_transform',
          order: 30,
          icon: 'sparkles',
          label: () =>
            translate(
              api,
              'inspectorExtras.menu.trim',
              'Transform → Trim Whitespace',
            ),
          when: (ctx) =>
            menuTransformCanApply(api, ctx, inspectorExtrasTrimTransform),
          run: (ctx) =>
            runMenuTransform(
              api,
              ctx,
              inspectorExtrasTrimTransform,
              'inspectorExtras.notify.trimmedWhitespace',
              'Trimmed string whitespace',
            ),
        });
        api.registerMenuItem({
          id: 'inspector-extras.decodeBase64',
          location: 'editor/context',
          group: '5_plugin_transform',
          order: 35,
          icon: 'sparkles',
          label: () =>
            translate(
              api,
              'inspectorExtras.menu.decodeBase64',
              'Decode Base64',
            ),
          when: (ctx) =>
            menuTransformCanApply(
              api,
              ctx,
              inspectorExtrasBase64DecodeTransform,
            ),
          run: (ctx) =>
            runMenuTransform(
              api,
              ctx,
              inspectorExtrasBase64DecodeTransform,
              'inspectorExtras.notify.decodedBase64',
              'Decoded Base64 value',
            ),
        });
        api.registerMenuItem({
          id: 'inspector-extras.toggleTimestamp',
          location: 'editor/context',
          group: '5_plugin_transform',
          order: 36,
          icon: 'clock',
          label: () =>
            translate(
              api,
              'inspectorExtras.menu.toggleTimestamp',
              'Toggle Timestamp',
            ),
          when: (ctx) =>
            menuTransformCanApply(
              api,
              ctx,
              inspectorExtrasTimestampToggleTransform,
            ),
          run: (ctx) =>
            runMenuTransform(
              api,
              ctx,
              inspectorExtrasTimestampToggleTransform,
              'inspectorExtras.notify.toggledTimestamp',
              'Converted timestamp value',
            ),
        });
        api.registerMenuItem({
          id: 'inspector-extras.copyNodeJson',
          location: 'editor/context',
          group: '5_plugin_transform',
          order: 40,
          icon: 'copy',
          label: () =>
            translate(
              api,
              'inspectorExtras.menu.copyNodeJson',
              'Copy Node as JSON',
            ),
          when: (ctx) => menuCanCopyNodeJson(api, ctx),
          run: (ctx) => runMenuCopyNodeJson(api, ctx),
        });
      }
    },
  });
}

export const inspectorExtrasPluginExtension: ExtensionDefinition =
  createInspectorExtrasExtension();

export default inspectorExtrasPluginExtension;
