import {
  DocStoreKey,
  I18nRegistryKey,
  WorkbenchServiceKey,
  defineExtension,
  effect,
  signal,
  type Disposer,
  type DocStore,
  type ExtensionAPI,
  type ExtensionDefinition,
  type ExtensionHostElement,
  type NodeId,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import {
  computeDocumentStats,
  computeDocumentSummary,
  formatBytesCompact,
  type DocumentStats,
  type DocumentStatsSummary,
  type DuplicateKeyEntry,
  type EmptyContainerEntry,
  type SubtreeRankEntry,
} from './analyzer.js';

export * from './analyzer.js';

export const JSON_STATS_I18N_EN: Readonly<Record<string, string>> = Object.freeze({
  'jsonStats.command.showSummary': 'Show Document Statistics',
  'jsonStats.command.refresh': 'Refresh Document Statistics',
  'jsonStats.container.title': 'JSON Analytics',
  'jsonStats.panel.title': 'Document Statistics',
  'jsonStats.menu.analytics': 'JSON Analytics',
  'jsonStats.panel.nodes': 'Nodes',
  'jsonStats.panel.maxDepth': 'Max Depth',
  'jsonStats.panel.estimatedSize': 'Est. Size',
  'jsonStats.audit.title': 'Audit',
  'jsonStats.status.title': 'Document Statistics',
  'jsonStats.section.types': 'Type Distribution',
  'jsonStats.section.depth': 'Depth',
  'jsonStats.section.subtrees': 'Top Subtrees',
  'jsonStats.audit.duplicateKeys': 'Duplicate Keys',
  'jsonStats.audit.emptyContainers': 'Empty Containers',
  'jsonStats.empty.noNodes': 'No nodes',
  'jsonStats.empty.noSubtrees': 'No nested containers',
  'jsonStats.empty.noDuplicates': 'No duplicate keys',
  'jsonStats.empty.noEmptyContainers': 'No empty containers',
  'jsonStats.type.object': 'Obj',
  'jsonStats.type.array': 'Arr',
  'jsonStats.type.string': 'Str',
  'jsonStats.type.number': 'Num',
  'jsonStats.type.boolean': 'Bool',
  'jsonStats.type.null': 'Null',
  'jsonStats.type.error': 'Err',
  'jsonStats.audit.more': '+{count} more',
  'jsonStats.status.text': '{nodes}n · d{depth}',
  'jsonStats.status.tooltip':
    '{title}: {nodes} nodes, max depth {depth}, {size}',
  'jsonStats.notify.summary':
    'Doc Stats: {nodes} nodes · max depth {depth} · {size} · {dups} duplicate keys · {empty} empty containers',
  'jsonStats.fallback.summary': '{nodes} nodes · max depth {depth} · {size}',
});

export const JSON_STATS_I18N_ZH: Readonly<Record<string, string>> = Object.freeze({
  'jsonStats.command.showSummary': '显示文档统计',
  'jsonStats.command.refresh': '刷新文档统计',
  'jsonStats.container.title': 'JSON 分析',
  'jsonStats.panel.title': '文档统计',
  'jsonStats.menu.analytics': 'JSON 分析',
  'jsonStats.panel.nodes': '节点',
  'jsonStats.panel.maxDepth': '最大深度',
  'jsonStats.panel.estimatedSize': '预估大小',
  'jsonStats.audit.title': '审计',
  'jsonStats.status.title': '文档统计',
  'jsonStats.section.types': '类型分布',
  'jsonStats.section.depth': '深度',
  'jsonStats.section.subtrees': '最大子树',
  'jsonStats.audit.duplicateKeys': '重复键',
  'jsonStats.audit.emptyContainers': '空容器',
  'jsonStats.empty.noNodes': '无节点',
  'jsonStats.empty.noSubtrees': '无嵌套容器',
  'jsonStats.empty.noDuplicates': '无重复键',
  'jsonStats.empty.noEmptyContainers': '无空容器',
  'jsonStats.type.object': '对象',
  'jsonStats.type.array': '数组',
  'jsonStats.type.string': '字符串',
  'jsonStats.type.number': '数字',
  'jsonStats.type.boolean': '布尔',
  'jsonStats.type.null': '空',
  'jsonStats.type.error': '错误',
  'jsonStats.audit.more': '另有 {count} 项',
  'jsonStats.status.text': '{nodes} 节点 · 深度 {depth}',
  'jsonStats.status.tooltip':
    '{title}：{nodes} 个节点，最大深度 {depth}，{size}',
  'jsonStats.notify.summary':
    '文档统计：{nodes} 个节点 · 最大深度 {depth} · {size} · {dups} 个重复键 · {empty} 个空容器',
  'jsonStats.fallback.summary': '{nodes} 个节点 · 最大深度 {depth} · {size}',
});

const AUDIT_DISPLAY_LIMIT = 20;

const ZERO_STATS: DocumentStats = {
  totalNodes: 0,
  maxDepth: 0,
  estimatedBytes: 0,
  typeCounts: {
    object: 0,
    array: 0,
    string: 0,
    number: 0,
    bigint: 0,
    boolean: 0,
    null: 0,
    error: 0,
  },
  depthHistogram: [],
  topSubtrees: [],
  duplicateKeys: [],
  emptyContainers: [],
};

const ZERO_SUMMARY: DocumentStatsSummary = {
  totalNodes: 0,
  maxDepth: 0,
  estimatedBytes: 0,
  hasDuplicateKeys: false,
};

function summarizeStats(stats: DocumentStats): DocumentStatsSummary {
  return {
    totalNodes: stats.totalNodes,
    maxDepth: stats.maxDepth,
    estimatedBytes: stats.estimatedBytes,
    hasDuplicateKeys: stats.duplicateKeys.length > 0,
  };
}

type HueName = 'blue' | 'purple' | 'green' | 'amber' | 'cyan' | 'neutral' | 'red';

type DisplayTypeKey =
  | 'object'
  | 'array'
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'error';

interface TypeDef {
  readonly key: DisplayTypeKey;
  readonly label: string;
  readonly hue: HueName;
}

const TYPE_DEFS: readonly TypeDef[] = [
  { key: 'object', label: 'Obj', hue: 'blue' },
  { key: 'array', label: 'Arr', hue: 'purple' },
  { key: 'string', label: 'Str', hue: 'green' },
  { key: 'number', label: 'Num', hue: 'amber' },
  { key: 'boolean', label: 'Bool', hue: 'cyan' },
  { key: 'null', label: 'Null', hue: 'neutral' },
  { key: 'error', label: 'Err', hue: 'red' },
];

const PANEL_CSS = `
.tt-json-stats {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  background: transparent;
  color: var(--tt-fg);
  border: 0;
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  box-shadow: none;
}
.tt-json-stats * {
  box-sizing: border-box;
  box-shadow: none;
}
.tt-json-stats .tt-pane-grid,
.tt-json-stats .tt-js-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  background: var(--tt-border);
  border-bottom: 1px solid var(--tt-border);
}
.tt-json-stats .tt-pane-stat,
.tt-json-stats .tt-js-metric {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 4px 6px;
  background: var(--tt-bg-surface, var(--tt-bg-sunken));
  border: 0;
}
.tt-json-stats .tt-js-metric-label {
  color: var(--tt-fg-muted);
  font-size: 11px;
}
.tt-json-stats .tt-js-metric-value {
  color: var(--tt-fg-bright);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.tt-json-stats .tt-pane-section,
.tt-json-stats .tt-js-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--tt-border);
}
.tt-json-stats .tt-pane-section:last-child,
.tt-json-stats .tt-js-section:last-child {
  border-bottom: none;
}
.tt-json-stats .tt-js-section-title {
  color: var(--tt-fg-muted);
  font-size: 11px;
  text-transform: uppercase;
}
.tt-json-stats .tt-js-typebar {
  display: flex;
  height: 4px;
  gap: 1px;
  overflow: hidden;
  background: var(--tt-bg-surface, var(--tt-bg-sunken));
  border-radius: 0;
}
.tt-json-stats .tt-js-seg {
  min-width: 1px;
  height: 4px;
  background: currentColor;
  border-radius: 0;
}
.tt-json-stats .tt-js-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
}
.tt-json-stats .tt-js-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.tt-json-stats .tt-js-muted {
  color: var(--tt-fg-muted);
}
.tt-json-stats .tt-js-hue-blue { color: var(--tt-hue-blue-fg); }
.tt-json-stats .tt-js-hue-purple { color: var(--tt-hue-purple-fg); }
.tt-json-stats .tt-js-hue-green { color: var(--tt-hue-green-fg); }
.tt-json-stats .tt-js-hue-amber { color: var(--tt-hue-amber-fg); }
.tt-json-stats .tt-js-hue-cyan { color: var(--tt-hue-cyan-fg); }
.tt-json-stats .tt-js-hue-red { color: var(--tt-hue-red-fg); }
.tt-json-stats .tt-js-hue-neutral { color: var(--tt-fg-muted); }
.tt-json-stats .tt-js-depth-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.tt-json-stats .tt-js-depth-label {
  min-width: 22px;
  color: var(--tt-fg-muted);
}
.tt-json-stats .tt-js-depth-track {
  flex: 1 1 auto;
  height: 4px;
  overflow: hidden;
  background: var(--tt-bg-surface, var(--tt-bg-sunken));
  border-radius: 0;
}
.tt-json-stats .tt-js-depth-bar {
  height: 4px;
  background: var(--tt-hue-cyan-fg);
  border-radius: 0;
}
.tt-json-stats .tt-js-depth-count {
  min-width: 24px;
  color: var(--tt-fg);
  text-align: right;
}
.tt-json-stats .tt-pane-row,
.tt-json-stats .tt-js-row {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 20px;
  padding: 0 4px;
  color: var(--tt-fg);
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: 0;
  cursor: pointer;
  box-shadow: none;
}
.tt-json-stats .tt-pane-row:hover,
.tt-json-stats .tt-js-row:hover {
  background: var(--tt-bg-hover);
}
.tt-json-stats .tt-pane-row:focus-visible,
.tt-json-stats .tt-js-row:focus-visible {
  outline: 1px solid var(--tt-accent, var(--tt-focus-ring, var(--tt-cursor-accent)));
  outline-offset: -1px;
}
.tt-json-stats .tt-js-glyph {
  color: var(--tt-hue-blue-fg);
  white-space: nowrap;
}
.tt-json-stats .tt-js-key {
  color: var(--tt-hue-amber-fg);
  white-space: nowrap;
}
.tt-json-stats .tt-js-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tt-fg);
}
.tt-json-stats .tt-js-count {
  color: var(--tt-fg-muted);
  white-space: nowrap;
}
.tt-json-stats .tt-js-audit-summary {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 8px;
  color: var(--tt-fg-muted);
}
.tt-json-stats .tt-js-audit-summary span {
  white-space: nowrap;
}
.tt-json-stats .tt-js-audit-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.tt-json-stats .tt-js-audit-row {
  color: var(--tt-hue-amber-fg);
}
.tt-json-stats .tt-js-audit-row.tt-js-empty-row {
  color: var(--tt-fg);
}
.tt-json-stats .tt-js-more {
  padding: 1px 4px;
  color: var(--tt-fg-muted);
}
`;

type ClickAdder = (node: HTMLElement, handler: () => void) => void;

type TranslateParams = Readonly<Record<string, string | number>>;

type Translate = (
  key: string,
  fallback: string,
  params?: TranslateParams,
) => string;

function interpolate(template: string, params?: TranslateParams): string {
  if (params === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (match, token: string) =>
    Object.prototype.hasOwnProperty.call(params, token)
      ? String(params[token])
      : match,
  );
}

function translate(
  api: ExtensionAPI,
  key: string,
  fallback: string,
  params?: TranslateParams,
): string {
  const registry = api.ctx.getService(I18nRegistryKey);
  if (registry === undefined) return interpolate(fallback, params);
  const value = registry.t(key);
  return interpolate(value === key ? fallback : value, params);
}

function makeElement<K extends keyof HTMLElementTagNameMap>(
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

function makeSection(
  doc: Document,
  className: string,
  sectionName: string,
  title: string,
): HTMLDivElement {
  const section = makeElement(
    doc,
    'div',
    `tt-pane-section tt-js-section ${className}`,
  );
  section.setAttribute('data-section', sectionName);
  section.appendChild(makeElement(doc, 'div', 'tt-js-section-title', title));
  return section;
}

function appendMetric(
  doc: Document,
  parent: HTMLElement,
  key: string,
  label: string,
  value: string,
): void {
  const cell = makeElement(doc, 'div', 'tt-pane-stat tt-js-metric');
  cell.setAttribute('data-metric', key);
  cell.appendChild(makeElement(doc, 'span', 'tt-js-metric-label', label));
  cell.appendChild(makeElement(doc, 'span', 'tt-js-metric-value', value));
  parent.appendChild(cell);
}

function renderTypeDistribution(
  doc: Document,
  root: HTMLElement,
  stats: DocumentStats,
  t: Translate,
): void {
  const section = makeSection(
    doc,
    'tt-js-types',
    'types',
    t('jsonStats.section.types', 'Type Distribution'),
  );
  const bar = makeElement(doc, 'div', 'tt-js-typebar');
  const legend = makeElement(doc, 'div', 'tt-js-legend');
  const displayCounts: Readonly<Record<DisplayTypeKey, number>> = {
    object: stats.typeCounts.object,
    array: stats.typeCounts.array,
    string: stats.typeCounts.string,
    number: stats.typeCounts.number + stats.typeCounts.bigint,
    boolean: stats.typeCounts.boolean,
    null: stats.typeCounts.null,
    error: stats.typeCounts.error,
  };

  for (const def of TYPE_DEFS) {
    const count = displayCounts[def.key];
    const label = t(`jsonStats.type.${def.key}`, def.label);
    if (count > 0) {
      const segment = makeElement(
        doc,
        'div',
        `tt-js-seg tt-js-hue-${def.hue}`,
      );
      segment.setAttribute('data-type', def.key);
      segment.setAttribute('style', `flex:${count} 1 0`);
      segment.setAttribute('title', `${label}: ${count}`);
      bar.appendChild(segment);
    }
    if (def.key === 'error' && count === 0) continue;
    const item = makeElement(
      doc,
      'span',
      `tt-js-legend-item tt-js-hue-${def.hue}`,
    );
    item.setAttribute('data-legend', def.key);
    item.appendChild(makeElement(doc, 'span', 'tt-js-legend-label', label));
    item.appendChild(makeElement(doc, 'span', 'tt-js-muted', String(count)));
    legend.appendChild(item);
  }

  section.appendChild(bar);
  section.appendChild(legend);
  root.appendChild(section);
}

function renderDepthHistogram(
  doc: Document,
  root: HTMLElement,
  stats: DocumentStats,
  t: Translate,
): void {
  const section = makeSection(
    doc,
    'tt-js-depth',
    'depth',
    t('jsonStats.section.depth', 'Depth'),
  );
  if (stats.depthHistogram.length === 0) {
    section.appendChild(
      makeElement(
        doc,
        'span',
        'tt-js-muted',
        t('jsonStats.empty.noNodes', 'No nodes'),
      ),
    );
    root.appendChild(section);
    return;
  }

  let maxCount = 0;
  for (const bucket of stats.depthHistogram) {
    if (bucket.count > maxCount) maxCount = bucket.count;
  }

  for (const bucket of stats.depthHistogram) {
    const row = makeElement(doc, 'div', 'tt-js-depth-row');
    row.setAttribute('data-depth', String(bucket.depth));
    row.appendChild(
      makeElement(doc, 'span', 'tt-js-depth-label', `d${bucket.depth}`),
    );
    const track = makeElement(doc, 'div', 'tt-js-depth-track');
    const bar = makeElement(doc, 'div', 'tt-js-depth-bar');
    const width =
      maxCount > 0 ? Math.max(2, Math.round((bucket.count / maxCount) * 100)) : 0;
    bar.setAttribute('style', `width:${width}%`);
    track.appendChild(bar);
    row.appendChild(track);
    row.appendChild(
      makeElement(doc, 'span', 'tt-js-depth-count', String(bucket.count)),
    );
    section.appendChild(row);
  }

  root.appendChild(section);
}

function renderTopSubtrees(
  doc: Document,
  root: HTMLElement,
  stats: DocumentStats,
  addClick: ClickAdder,
  onSelect: (nodeId: NodeId) => void,
  t: Translate,
): void {
  const section = makeSection(
    doc,
    'tt-js-subtrees',
    'subtrees',
    t('jsonStats.section.subtrees', 'Top Subtrees'),
  );
  if (stats.topSubtrees.length === 0) {
    section.appendChild(
      makeElement(
        doc,
        'span',
        'tt-js-muted',
        t('jsonStats.empty.noSubtrees', 'No nested containers'),
      ),
    );
    root.appendChild(section);
    return;
  }

  for (const entry of stats.topSubtrees as readonly SubtreeRankEntry[]) {
    const row = makeElement(
      doc,
      'button',
      'tt-pane-row tt-js-row tt-js-subtree',
    );
    row.setAttribute('type', 'button');
    row.setAttribute('data-node-id', String(entry.nodeId));
    row.appendChild(
      makeElement(
        doc,
        'span',
        'tt-js-glyph',
        entry.kind === 'object' ? '{}' : '[]',
      ),
    );
    row.appendChild(makeElement(doc, 'span', 'tt-js-path', entry.path));
    row.appendChild(
      makeElement(
        doc,
        'span',
        'tt-js-count',
        String(entry.descendantCount),
      ),
    );
    addClick(row, () => onSelect(entry.nodeId));
    section.appendChild(row);
  }

  root.appendChild(section);
}

function renderDuplicateKeys(
  doc: Document,
  section: HTMLElement,
  duplicateKeys: readonly DuplicateKeyEntry[],
  addClick: ClickAdder,
  onSelect: (nodeId: NodeId) => void,
  t: Translate,
): void {
  const list = makeElement(doc, 'div', 'tt-js-audit-list');
  list.setAttribute('data-audit-list', 'duplicate-keys');
  if (duplicateKeys.length === 0) {
    list.appendChild(
      makeElement(
        doc,
        'span',
        'tt-js-muted',
        t('jsonStats.empty.noDuplicates', 'No duplicate keys'),
      ),
    );
  } else {
    const shown = duplicateKeys.slice(0, AUDIT_DISPLAY_LIMIT);
    for (const entry of shown) {
      const row = makeElement(
        doc,
        'button',
        'tt-pane-row tt-js-row tt-js-audit-row',
      );
      row.setAttribute('type', 'button');
      row.setAttribute('data-audit-node-id', String(entry.nodeId));
      row.setAttribute('data-audit-kind', 'duplicate-key');
      row.appendChild(makeElement(doc, 'span', 'tt-js-key', entry.key));
      row.appendChild(makeElement(doc, 'span', 'tt-js-path', entry.path));
      addClick(row, () => onSelect(entry.nodeId));
      list.appendChild(row);
    }
    if (duplicateKeys.length > AUDIT_DISPLAY_LIMIT) {
      list.appendChild(
        makeElement(
          doc,
          'span',
          'tt-js-more',
          t('jsonStats.audit.more', '+{count} more', {
            count: duplicateKeys.length - AUDIT_DISPLAY_LIMIT,
          }),
        ),
      );
    }
  }
  section.appendChild(list);
}

function renderEmptyContainers(
  doc: Document,
  section: HTMLElement,
  emptyContainers: readonly EmptyContainerEntry[],
  addClick: ClickAdder,
  onSelect: (nodeId: NodeId) => void,
  t: Translate,
): void {
  const list = makeElement(doc, 'div', 'tt-js-audit-list');
  list.setAttribute('data-audit-list', 'empty-containers');
  if (emptyContainers.length === 0) {
    list.appendChild(
      makeElement(
        doc,
        'span',
        'tt-js-muted',
        t('jsonStats.empty.noEmptyContainers', 'No empty containers'),
      ),
    );
  } else {
    const shown = emptyContainers.slice(0, AUDIT_DISPLAY_LIMIT);
    for (const entry of shown) {
      const row = makeElement(
        doc,
        'button',
        'tt-pane-row tt-js-row tt-js-audit-row tt-js-empty-row',
      );
      row.setAttribute('type', 'button');
      row.setAttribute('data-audit-node-id', String(entry.nodeId));
      row.setAttribute('data-audit-kind', 'empty-container');
      row.appendChild(
        makeElement(
          doc,
          'span',
          'tt-js-glyph',
          entry.kind === 'object' ? '{}' : '[]',
        ),
      );
      row.appendChild(makeElement(doc, 'span', 'tt-js-path', entry.path));
      addClick(row, () => onSelect(entry.nodeId));
      list.appendChild(row);
    }
    if (emptyContainers.length > AUDIT_DISPLAY_LIMIT) {
      list.appendChild(
        makeElement(
          doc,
          'span',
          'tt-js-more',
          t('jsonStats.audit.more', '+{count} more', {
            count: emptyContainers.length - AUDIT_DISPLAY_LIMIT,
          }),
        ),
      );
    }
  }
  section.appendChild(list);
}

function renderAudit(
  doc: Document,
  root: HTMLElement,
  stats: DocumentStats,
  addClick: ClickAdder,
  onSelect: (nodeId: NodeId) => void,
  t: Translate,
): void {
  const section = makeSection(
    doc,
    'tt-js-audit',
    'audit',
    t('jsonStats.audit.title', 'Audit'),
  );
  const summary = makeElement(doc, 'div', 'tt-js-audit-summary');
  summary.appendChild(
    makeElement(
      doc,
      'span',
      undefined,
      `${t('jsonStats.audit.duplicateKeys', 'Duplicate Keys')}: ${
        stats.duplicateKeys.length
      }`,
    ),
  );
  summary.appendChild(
    makeElement(
      doc,
      'span',
      undefined,
      `${t('jsonStats.audit.emptyContainers', 'Empty Containers')}: ${
        stats.emptyContainers.length
      }`,
    ),
  );
  section.appendChild(summary);
  renderDuplicateKeys(
    doc,
    section,
    stats.duplicateKeys,
    addClick,
    onSelect,
    t,
  );
  renderEmptyContainers(
    doc,
    section,
    stats.emptyContainers,
    addClick,
    onSelect,
    t,
  );
  root.appendChild(section);
}

function renderStatsPanel(
  doc: Document,
  root: HTMLElement,
  stats: DocumentStats,
  addClick: ClickAdder,
  onSelect: (nodeId: NodeId) => void,
  t: Translate,
): void {
  const metrics = makeElement(doc, 'div', 'tt-pane-grid tt-js-metrics');
  metrics.setAttribute('data-section', 'metrics');
  appendMetric(
    doc,
    metrics,
    'nodes',
    t('jsonStats.panel.nodes', 'Nodes'),
    String(stats.totalNodes),
  );
  appendMetric(
    doc,
    metrics,
    'maxDepth',
    t('jsonStats.panel.maxDepth', 'Max Depth'),
    String(stats.maxDepth),
  );
  appendMetric(
    doc,
    metrics,
    'estimatedBytes',
    t('jsonStats.panel.estimatedSize', 'Est. Size'),
    formatBytesCompact(stats.estimatedBytes),
  );
  root.appendChild(metrics);

  renderTypeDistribution(doc, root, stats, t);
  renderDepthHistogram(doc, root, stats, t);
  renderTopSubtrees(doc, root, stats, addClick, onSelect, t);
  renderAudit(doc, root, stats, addClick, onSelect, t);
}

export function createJsonStatsExtension(): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-json-stats',
    version: '2.0.0-alpha.0',
    activate(api: ExtensionAPI): void {
      const t: Translate = (key, fallback, params) =>
        translate(api, key, fallback, params);

      if (api.ctx.getService(I18nRegistryKey) !== undefined) {
        api.registerI18n('en-US', JSON_STATS_I18N_EN);
        api.registerI18n('zh-CN', JSON_STATS_I18N_ZH);
      }

      let currentStats: DocumentStats = ZERO_STATS;
      let currentSummary: DocumentStatsSummary = ZERO_SUMMARY;
      let activeStore: DocStore | undefined;
      let computedOnce = false;
      let lastStore: DocStore | undefined;
      let lastRev = -1;
      let lastHasOpenDoc = true;
      let lastLocale: string | undefined;
      let lastVisible: boolean | undefined;
      let statusRegistered = false;
      let statusDisposer: Disposer | undefined;
      let stopReactive: Disposer | undefined;
      const serviceTick = signal(0);
      const serviceOffs: Disposer[] = [];
      const panelRenderers = new Set<() => void>();
      const activePanelDisposers = new Set<() => void>();

      const selectNode = (nodeId: NodeId): void => {
        const store = activeStore;
        if (store === undefined) return;
        if (!store.reader.exists(nodeId)) return;
        store.setSelection({
          type: 'nodes',
          anchorId: nodeId,
          focusId: nodeId,
          nodeIds: [nodeId],
        });
        api.ctx.getService(WorkbenchServiceKey)?.jumpToNode(nodeId);
      };

      const renderPanels = (): void => {
        for (const render of [...panelRenderers]) render();
      };

      const showSummary = (): void => {
        const store = activeStore;
        const stats =
          store !== undefined ? computeDocumentStats(store.reader) : ZERO_STATS;
        api.notify(
          t(
            'jsonStats.notify.summary',
            'Doc Stats: {nodes} nodes · max depth {depth} · {size} · {dups} duplicate keys · {empty} empty containers',
            {
              nodes: stats.totalNodes,
              depth: stats.maxDepth,
              size: formatBytesCompact(stats.estimatedBytes),
              dups: stats.duplicateKeys.length,
              empty: stats.emptyContainers.length,
            },
          ),
        );
      };

      const isDocumentOpen = (
        workbench: WorkbenchService | undefined,
      ): boolean => {
        if (workbench === undefined) return true;
        return (
          workbench.hasOpenDocument?.() ??
          workbench.fileName().trim().length > 0
        );
      };

      const syncStatus = (hasOpenDoc: boolean): void => {
        if (api.scope.disposed) return;
        if (!hasOpenDoc) {
          if (statusDisposer !== undefined) {
            const disposeStatus = statusDisposer;
            statusDisposer = undefined;
            statusRegistered = false;
            disposeStatus();
          }
          return;
        }
        const summary = currentSummary;
        const hue = summary.hasDuplicateKeys ? 'amber' : 'neutral';
        const text = t('jsonStats.status.text', '{nodes}n · d{depth}', {
          nodes: summary.totalNodes,
          depth: summary.maxDepth,
        });
        const title = t(
          'jsonStats.status.tooltip',
          '{title}: {nodes} nodes, max depth {depth}, {size}',
          {
            title: t('jsonStats.status.title', 'Document Statistics'),
            nodes: summary.totalNodes,
            depth: summary.maxDepth,
            size: formatBytesCompact(summary.estimatedBytes),
          },
        );
        if (!statusRegistered) {
          statusRegistered = true;
          statusDisposer = api.registerStatusItem({
            id: 'json-stats.summary',
            align: 'right',
            order: 30,
            icon: 'bar-chart',
            text,
            title,
            hue,
            onClick: () => {
              api.revealView('json-stats.overview');
              recompute(true);
            },
          });
        } else {
          api.updateStatusItem('json-stats.summary', { text, title, hue });
        }
      };

      const isAnalyticsVisible = (
        workbench: WorkbenchService | undefined,
      ): boolean =>
        workbench?.isViewVisible?.('json-stats.panel') !== false;

      const recompute = (force = false): void => {
        if (api.scope.disposed) return;
        const store = activeStore;
        const rev = store?.rev ?? 0;
        const i18n = api.ctx.getService(I18nRegistryKey);
        const locale = i18n?.locale() ?? '';
        const workbench = api.ctx.getService(WorkbenchServiceKey);
        const hasOpenDoc = isDocumentOpen(workbench);
        const visible = isAnalyticsVisible(workbench);
        const dataChanged =
          !computedOnce || store !== lastStore || rev !== lastRev;
        const visibilityChanged = lastVisible !== visible;
        const localeChanged = locale !== lastLocale;
        const openChanged = hasOpenDoc !== lastHasOpenDoc;
        if (
          !force &&
          computedOnce &&
          !dataChanged &&
          !visibilityChanged &&
          !localeChanged &&
          !openChanged
        ) {
          return;
        }
        const previousVisible = lastVisible;
        const wasComputed = computedOnce;
        computedOnce = true;
        lastStore = store;
        lastRev = rev;
        lastHasOpenDoc = hasOpenDoc;
        lastLocale = locale;
        lastVisible = visible;

        if (!hasOpenDoc) {
          currentStats = ZERO_STATS;
          currentSummary = ZERO_SUMMARY;
          syncStatus(false);
          if (visible) renderPanels();
          return;
        }

        if (visible) {
          const stats =
            store !== undefined
              ? computeDocumentStats(store.reader)
              : ZERO_STATS;
          currentStats = stats;
          currentSummary = summarizeStats(stats);
          syncStatus(true);
          renderPanels();
          return;
        }

        if (
          store !== undefined &&
          (dataChanged ||
            wasComputed === false ||
            previousVisible !== false ||
            force)
        ) {
          currentSummary = computeDocumentSummary(store.reader);
        } else if (store === undefined) {
          currentSummary = ZERO_SUMMARY;
        }
        syncStatus(true);
      };

      const bindStore = (nextStore: DocStore | undefined): void => {
        activeStore = nextStore;
      };

      const mountStatsPanel = (el: ExtensionHostElement): Disposer => {
        if (api.scope.disposed) {
          el.replaceChildren();
          el.innerHTML = '';
          return () => {};
        }
        const ownerDocument = (
          el as unknown as { ownerDocument?: Document | null }
        ).ownerDocument;
        const doc =
          ownerDocument ??
          (typeof globalThis.document !== 'undefined'
            ? globalThis.document
            : undefined);
        if (
          doc === undefined ||
          typeof (el as unknown as { appendChild?: unknown }).appendChild !==
            'function'
        ) {
          let disposed = false;
          const renderFallback = (): void => {
            if (disposed) return;
            const stats = currentStats;
            el.innerHTML = `<div class="tt-pane-root tt-json-stats">${t(
              'jsonStats.fallback.summary',
              '{nodes} nodes · max depth {depth} · {size}',
              {
                nodes: stats.totalNodes,
                depth: stats.maxDepth,
                size: formatBytesCompact(stats.estimatedBytes),
              },
            )}</div>`;
          };
          const dispose = (): void => {
            if (disposed) return;
            disposed = true;
            panelRenderers.delete(renderFallback);
            activePanelDisposers.delete(dispose);
            el.replaceChildren();
            el.innerHTML = '';
          };
          panelRenderers.add(renderFallback);
          activePanelDisposers.add(dispose);
          renderFallback();
          return dispose;
        }

        const host = el as unknown as HTMLElement;
        el.replaceChildren();
        const style = doc.createElement('style');
        style.textContent = PANEL_CSS;
        const root = doc.createElement('div');
        root.className = 'tt-pane-root tt-json-stats';
        host.appendChild(style);
        host.appendChild(root);

        let disposed = false;
        const listenerCleanups: Array<() => void> = [];
        const clearListeners = (): void => {
          const cleanups = listenerCleanups.splice(0);
          for (const cleanup of cleanups) cleanup();
        };
        const addClick: ClickAdder = (node, handler) => {
          const listener = (): void => {
            handler();
          };
          node.addEventListener('click', listener);
          listenerCleanups.push(() => {
            node.removeEventListener('click', listener);
          });
        };
        const render = (): void => {
          if (disposed) return;
          clearListeners();
          root.replaceChildren();
          renderStatsPanel(doc, root, currentStats, addClick, selectNode, t);
        };
        const dispose = (): void => {
          if (disposed) return;
          disposed = true;
          clearListeners();
          panelRenderers.delete(render);
          activePanelDisposers.delete(dispose);
          el.replaceChildren();
          el.innerHTML = '';
        };

        panelRenderers.add(render);
        activePanelDisposers.add(dispose);
        render();
        return dispose;
      };

      api.registerViewContainer({
        id: 'analytics',
        title: () => t('jsonStats.container.title', 'JSON Analytics'),
        icon: 'bar-chart',
        location: 'sidebar',
        order: 30,
      });
      api.registerView({
        id: 'json-stats.overview',
        containerId: 'analytics',
        title: () => t('jsonStats.panel.title', 'Document Statistics'),
        icon: 'bar-chart',
        order: 10,
        collapsible: true,
        defaultCollapsed: false,
        keepAlive: true,
        mount: mountStatsPanel,
      });
      api.registerMenuItem({
        id: 'json-stats.view.analytics',
        location: 'menubar/view',
        group: '3_panels',
        order: 30,
        icon: 'bar-chart',
        label: () => t('jsonStats.menu.analytics', 'JSON Analytics'),
        run: () => {
          api.revealView('json-stats.overview');
        },
      });

      api.registerCommand({
        id: 'jsonStats.showSummary',
        titleKey: 'jsonStats.command.showSummary',
        category: 'Stats',
        execute: () => {
          showSummary();
        },
      });
      api.registerCommand({
        id: 'jsonStats.refresh',
        titleKey: 'jsonStats.command.refresh',
        category: 'Stats',
        execute: () => {
          recompute(true);
        },
      });

      serviceOffs.push(
        api.ctx.onServiceChange(WorkbenchServiceKey, () => {
          serviceTick(serviceTick.peek() + 1);
        }),
        api.ctx.onServiceChange(DocStoreKey, () => {
          serviceTick(serviceTick.peek() + 1);
        }),
        api.ctx.onServiceChange(I18nRegistryKey, () => {
          serviceTick(serviceTick.peek() + 1);
        }),
      );

      api.effect(() => {
        stopReactive?.();
        stopReactive = undefined;
        for (const off of serviceOffs.splice(0)) off();
        if (statusDisposer !== undefined) {
          const disposeStatus = statusDisposer;
          statusDisposer = undefined;
          disposeStatus();
        }
        statusRegistered = false;
        activeStore = undefined;
        currentStats = ZERO_STATS;
        currentSummary = ZERO_SUMMARY;
        computedOnce = false;
        lastStore = undefined;
        lastRev = -1;
        lastLocale = undefined;
        lastVisible = undefined;
        lastHasOpenDoc = true;
        for (const dispose of [...activePanelDisposers]) dispose();
        activePanelDisposers.clear();
        panelRenderers.clear();
      });

      stopReactive = effect(() => {
        serviceTick();
        const i18n = api.ctx.getService(I18nRegistryKey);
        i18n?.locale();
        const workbench = api.ctx.getService(WorkbenchServiceKey);
        const directStore = api.ctx.getService(DocStoreKey);
        const nextStore =
          workbench !== undefined ? workbench.store() : directStore;
        if (workbench !== undefined) {
          workbench.rev();
          workbench.fileName();
          workbench.hasOpenDocument?.();
        }
        nextStore?.revSignal();
        bindStore(nextStore);
        recompute();
      });
    },
  });
}

export const jsonStatsPluginExtension: ExtensionDefinition =
  createJsonStatsExtension();

export default jsonStatsPluginExtension;
