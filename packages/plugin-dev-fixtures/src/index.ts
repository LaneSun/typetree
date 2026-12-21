import {
  CodecFacet,
  FacetRegistryKey,
  I18nRegistryKey,
  NodeKind,
  WorkbenchServiceKey,
  defineExtension,
  effect,
  signal,
  type Disposer,
  type ExtensionAPI,
  type ExtensionDefinition,
  type ExtensionHostElement,
  type FrameMetricSample,
  type WorkbenchService,
} from '@typetree/plugin-sdk';

import {
  PACKAGE_JSON_FIXTURE,
  PACKAGE_JSON_SCHEMA_URI,
  SAMPLE_CSV_METRICS,
  SERVICES_WORKBENCH_JSONC,
  SERVICES_WORKBENCH_SCHEMA,
  SERVICES_WORKBENCH_SCHEMA_URI,
  TSCONFIG_JSON_FIXTURE,
  TSCONFIG_JSON_SCHEMA_URI,
  generateStress5kJson,
  generateStressRowsJson,
} from './fixtures.js';

export * from './fixtures.js';

export const DEV_FIXTURES_I18N_EN: Readonly<Record<string, string>> =
  Object.freeze({
    'devFixtures.container.title': 'Dev Fixtures',
    'devFixtures.panel.title': 'Samples & Benchmarks',
    'devFixtures.menu.openPanel': 'Open Dev Fixtures',
    'devFixtures.section.samples': 'Sample Datasets',
    'devFixtures.section.benchmarks': 'Stress Benchmarks',
    'devFixtures.section.telemetry': 'Developer Telemetry',
    'devFixtures.sample.services': 'Services Workbench (JSONC)',
    'devFixtures.sample.packageJson': 'Monorepo package.json',
    'devFixtures.sample.tsconfig': 'TypeScript tsconfig.json',
    'devFixtures.sample.csv': 'CSV Metrics Table',
    'devFixtures.benchmark.1k': '1,000-Row Stress Test',
    'devFixtures.benchmark.5k': '5,000-Row Stress Test',
    'devFixtures.benchmark.20k': '20,000-Row Stress Test',
    'devFixtures.telemetry.frameHud': 'Frame Timing HUD',
    'devFixtures.telemetry.hudOff': 'OFF',
    'devFixtures.telemetry.hudOn': 'ON',
    'devFixtures.command.openServices': 'Open Services Workbench Sample',
    'devFixtures.command.openPackageJson': 'Open package.json Sample',
    'devFixtures.command.openTsconfig': 'Open tsconfig.json Sample',
    'devFixtures.command.openCsv': 'Open CSV Metrics Sample',
    'devFixtures.command.stress5k': 'Open 5,000-Row Stress Benchmark',
    'devFixtures.command.toggleFrameHud': 'Toggle Frame Timing HUD',
    'devFixtures.toast.opened': 'Opened {fileName}',
    'devFixtures.toast.unavailable':
      'Workbench is unavailable; cannot open {fileName}',
    'devFixtures.toast.csvPluginRequired':
      'Cannot open {fileName}: enable the @typetree/plugin-csv plugin to use CSV fixtures',
    'devFixtures.status.frameHud.waiting':
      'Frame Timing HUD — awaiting samples, click to toggle',
    'devFixtures.status.frameHud.tooltip':
      'Frame {frameMs}ms — click to toggle Frame Timing HUD',
  });

export const DEV_FIXTURES_I18N_ZH: Readonly<Record<string, string>> =
  Object.freeze({
    'devFixtures.container.title': '开发与示例',
    'devFixtures.panel.title': '示例数据与压测',
    'devFixtures.menu.openPanel': '打开开发与示例',
    'devFixtures.section.samples': '示例数据集',
    'devFixtures.section.benchmarks': '压力测试基准',
    'devFixtures.section.telemetry': '开发者遥测',
    'devFixtures.sample.services': '微服务工作台 (JSONC)',
    'devFixtures.sample.packageJson': 'Monorepo package.json',
    'devFixtures.sample.tsconfig': 'TypeScript tsconfig.json',
    'devFixtures.sample.csv': 'CSV 指标表',
    'devFixtures.benchmark.1k': '1,000 行压力测试',
    'devFixtures.benchmark.5k': '5,000 行压力测试',
    'devFixtures.benchmark.20k': '20,000 行压力测试',
    'devFixtures.telemetry.frameHud': '帧耗时 HUD',
    'devFixtures.telemetry.hudOff': '关闭',
    'devFixtures.telemetry.hudOn': '开启',
    'devFixtures.command.openServices': '打开微服务工作台示例',
    'devFixtures.command.openPackageJson': '打开 package.json 示例',
    'devFixtures.command.openTsconfig': '打开 tsconfig.json 示例',
    'devFixtures.command.openCsv': '打开 CSV 指标示例',
    'devFixtures.command.stress5k': '打开 5,000 行压力测试',
    'devFixtures.command.toggleFrameHud': '切换帧耗时 HUD',
    'devFixtures.toast.opened': '已打开 {fileName}',
    'devFixtures.toast.unavailable': '工作台不可用，无法打开 {fileName}',
    'devFixtures.toast.csvPluginRequired':
      '无法打开 {fileName}：请启用 @typetree/plugin-csv 插件以使用 CSV 示例',
    'devFixtures.status.frameHud.waiting':
      '帧耗时 HUD — 等待采样，点击切换',
    'devFixtures.status.frameHud.tooltip':
      '帧耗时 {frameMs}ms — 点击切换帧耗时 HUD',
  });

const CSV_CODEC_ID = 'typetree.csv.codec';
const FRAME_HUD_STATUS_ID = 'dev-fixtures.frameHud';
const FRAME_HUD_PANEL_ACTION = 'toggle-frame-hud';

type TranslateParams = Readonly<Record<string, string | number>>;
type Translate = (
  key: string,
  fallback: string,
  params?: TranslateParams,
) => string;
type HudHue = 'green' | 'amber' | 'red' | 'neutral';

interface FixtureDocumentSpec {
  readonly fileName: string;
  readonly getSource: () => string;
  readonly codecId?: string;
  readonly schemaUri?: string | null;
  readonly viewMode?: string;
}

const sharedEncoder = new TextEncoder();

const SERVICES_SAMPLE_DOCUMENT: FixtureDocumentSpec = {
  fileName: 'services-workbench.jsonc',
  getSource: () => SERVICES_WORKBENCH_JSONC,
  schemaUri: SERVICES_WORKBENCH_SCHEMA_URI,
  viewMode: 'tree',
};

const PACKAGE_JSON_SAMPLE_DOCUMENT: FixtureDocumentSpec = {
  fileName: 'package.json',
  getSource: () => PACKAGE_JSON_FIXTURE,
  schemaUri: PACKAGE_JSON_SCHEMA_URI,
  viewMode: 'tree',
};

const TSCONFIG_SAMPLE_DOCUMENT: FixtureDocumentSpec = {
  fileName: 'tsconfig.json',
  getSource: () => TSCONFIG_JSON_FIXTURE,
  schemaUri: TSCONFIG_JSON_SCHEMA_URI,
  viewMode: 'tree',
};

const CSV_SAMPLE_DOCUMENT: FixtureDocumentSpec = {
  fileName: 'api-metrics-sample.csv',
  getSource: () => SAMPLE_CSV_METRICS,
  codecId: CSV_CODEC_ID,
  schemaUri: null,
  viewMode: 'table',
};

const STRESS_1K_DOCUMENT: FixtureDocumentSpec = {
  fileName: 'stress-1000-rows.json',
  getSource: () => generateStressRowsJson(1000),
  schemaUri: null,
  viewMode: 'table',
};

const STRESS_5K_DOCUMENT: FixtureDocumentSpec = {
  fileName: 'stress-5000-rows.json',
  getSource: () => generateStress5kJson(),
  schemaUri: null,
  viewMode: 'table',
};

const STRESS_20K_DOCUMENT: FixtureDocumentSpec = {
  fileName: 'stress-20000-rows.json',
  getSource: () => generateStressRowsJson(20000),
  schemaUri: null,
  viewMode: 'table',
};

const PANEL_CSS = `
.tt-dev-fixtures {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  background: transparent;
  color: var(--tt-fg);
  border: 0;
  border-radius: 0;
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  box-shadow: none;
}
.tt-dev-fixtures * {
  box-sizing: border-box;
  border-radius: 0;
  box-shadow: none;
}
.tt-dev-fixtures .tt-df-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--tt-border);
  border-radius: 0;
}
.tt-dev-fixtures .tt-df-section:last-child {
  border-bottom: none;
}
.tt-dev-fixtures .tt-df-section-title {
  color: var(--tt-fg-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-transform: uppercase;
}
.tt-dev-fixtures .tt-df-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  height: 20px;
  min-height: 20px;
  padding: 0 6px;
  color: var(--tt-fg);
  font-family: var(--tt-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  text-align: left;
  background: transparent;
  border: 1px solid var(--tt-border);
  border-radius: 0;
  cursor: pointer;
  box-shadow: none;
}
.tt-dev-fixtures .tt-df-btn:hover {
  background: var(--tt-bg-hover, var(--tt-bg-surface, var(--tt-bg-sunken)));
}
.tt-dev-fixtures .tt-df-btn:focus-visible {
  outline: 1px solid var(--tt-accent, var(--tt-focus-ring, var(--tt-cursor-accent)));
  outline-offset: -1px;
}
.tt-dev-fixtures .tt-df-hud-toggle {
  justify-content: space-between;
}
.tt-dev-fixtures .tt-df-hud-pill {
  display: inline-flex;
  align-items: center;
  height: 14px;
  padding: 0 4px;
  color: var(--tt-fg-muted);
  font-size: 11px;
  line-height: 14px;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--tt-border);
  border-radius: 0;
  box-shadow: none;
}
.tt-dev-fixtures .tt-df-hud-pill[data-hue="green"] {
  color: var(--tt-hue-green-fg);
}
.tt-dev-fixtures .tt-df-hud-pill[data-hue="amber"] {
  color: var(--tt-hue-amber-fg);
}
.tt-dev-fixtures .tt-df-hud-pill[data-hue="red"] {
  color: var(--tt-hue-red-fg);
}
.tt-dev-fixtures .tt-df-hud-pill[data-hue="neutral"] {
  color: var(--tt-fg-muted);
}
`;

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
  const value = registry.t(key, params);
  return value === key || value.length === 0
    ? interpolate(fallback, params)
    : value;
}

function frameHue(frameMs: number): HudHue {
  if (!Number.isFinite(frameMs)) return 'neutral';
  if (frameMs <= 8) return 'green';
  if (frameMs <= 16.7) return 'amber';
  return 'red';
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

export function createDevFixturesPluginExtension(): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-dev-fixtures',
    version: '2.0.0-alpha.0',
    activate(api: ExtensionAPI): void {
      const t: Translate = (key, fallback, params) =>
        translate(api, key, fallback, params);

      if (api.ctx.getService(I18nRegistryKey) !== undefined) {
        api.registerI18n('en-US', DEV_FIXTURES_I18N_EN);
        api.registerI18n('zh-CN', DEV_FIXTURES_I18N_ZH);
      }

      let disposed = false;
      let schemaDisposer: Disposer | undefined;
      let hudEnabled = false;
      let latestFrameMs: number | null = null;
      let hudStatusDisposer: Disposer | undefined;
      let hudMetricsDisposer: Disposer | undefined;

      const serviceTick = signal(0);
      const panelRenderers = new Set<() => void>();
      const panelHudUpdaters = new Set<() => void>();
      const activePanelDisposers = new Set<() => void>();
      const serviceOffs: Disposer[] = [];

      const updatePanelsHud = (): void => {
        for (const update of [...panelHudUpdaters]) update();
      };

      const hudPillText = (): string => {
        if (!hudEnabled) {
          return t('devFixtures.telemetry.hudOff', 'OFF');
        }
        if (latestFrameMs !== null) {
          return `${latestFrameMs.toFixed(1)}ms`;
        }
        return t('devFixtures.telemetry.hudOn', 'ON');
      };

      const hudPillHue = (): HudHue => {
        if (!hudEnabled || latestFrameMs === null) return 'neutral';
        return frameHue(latestFrameMs);
      };

      const hudTooltip = (): string => {
        if (latestFrameMs === null) {
          return t(
            'devFixtures.status.frameHud.waiting',
            'Frame Timing HUD — awaiting samples, click to toggle',
          );
        }
        return t(
          'devFixtures.status.frameHud.tooltip',
          'Frame {frameMs}ms — click to toggle Frame Timing HUD',
          { frameMs: latestFrameMs.toFixed(1) },
        );
      };

      const isCodecAvailable = (codecId: string): boolean => {
        const facets = api.ctx.getService(FacetRegistryKey);
        if (facets === undefined || typeof facets.query !== 'function') {
          return false;
        }
        try {
          return facets
            .query(CodecFacet, NodeKind.None)
            .some((codec) => codec.id === codecId);
        } catch {
          return false;
        }
      };

      const openFixtureDocument = (spec: FixtureDocumentSpec): void => {
        if (disposed || api.scope.disposed) return;
        if (
          spec.codecId !== undefined &&
          !isCodecAvailable(spec.codecId)
        ) {
          api.notify(
            t(
              'devFixtures.toast.csvPluginRequired',
              'Cannot open {fileName}: enable the @typetree/plugin-csv plugin to use CSV fixtures',
              { fileName: spec.fileName },
            ),
            { hue: 'amber' },
          );
          return;
        }
        const workbench = api.ctx.getService(WorkbenchServiceKey);
        if (workbench === undefined) {
          api.notify(
            t(
              'devFixtures.toast.unavailable',
              'Workbench is unavailable; cannot open {fileName}',
              { fileName: spec.fileName },
            ),
          );
          return;
        }
        const bytes = sharedEncoder.encode(spec.getSource());
        if (typeof workbench.openDocument === 'function') {
          workbench.openDocument({
            fileName: spec.fileName,
            bytes,
            ...(spec.codecId !== undefined ? { codecId: spec.codecId } : {}),
            ...(spec.schemaUri !== undefined
              ? { schemaUri: spec.schemaUri }
              : {}),
            ...(spec.viewMode !== undefined
              ? { viewMode: spec.viewMode }
              : {}),
            openInNewTab: true,
          });
        } else {
          workbench.loadDocumentBytes(bytes, spec.fileName, spec.codecId);
          if (spec.viewMode !== undefined) {
            workbench.setViewMode?.(spec.viewMode);
          }
        }
        api.notify(
          t('devFixtures.toast.opened', 'Opened {fileName}', {
            fileName: spec.fileName,
          }),
        );
      };

      const disposeSchema = (): void => {
        const dispose = schemaDisposer;
        schemaDisposer = undefined;
        dispose?.();
      };

      const registerSchemaFor = (
        workbench: WorkbenchService | undefined,
      ): void => {
        disposeSchema();
        if (
          workbench === undefined ||
          typeof workbench.registerSchema !== 'function'
        ) {
          return;
        }
        schemaDisposer = workbench.registerSchema({
          uri: SERVICES_WORKBENCH_SCHEMA_URI,
          name: 'Services Workbench',
          schema: SERVICES_WORKBENCH_SCHEMA,
          fileMatch: [
            'services-workbench.json',
            'services-workbench.jsonc',
            'services.json',
            'workbench-services.json',
            '*.services.json',
          ],
        });
      };

      const disposeHudMetrics = (): void => {
        const dispose = hudMetricsDisposer;
        hudMetricsDisposer = undefined;
        dispose?.();
      };

      const disposeHudStatus = (): void => {
        const dispose = hudStatusDisposer;
        hudStatusDisposer = undefined;
        dispose?.();
      };

      const applyFrameSample = (sample: FrameMetricSample): void => {
        if (disposed || !hudEnabled || !Number.isFinite(sample.frameMs)) return;
        latestFrameMs = sample.frameMs;
        api.updateStatusItem(FRAME_HUD_STATUS_ID, {
          text: `${sample.frameMs.toFixed(1)}ms`,
          hue: frameHue(sample.frameMs),
          title: hudTooltip(),
        });
        updatePanelsHud();
      };

      const subscribeHudFor = (
        workbench: WorkbenchService | undefined,
      ): void => {
        disposeHudMetrics();
        if (
          workbench === undefined ||
          typeof workbench.subscribeFrameMetrics !== 'function'
        ) {
          return;
        }
        hudMetricsDisposer = workbench.subscribeFrameMetrics((sample) => {
          applyFrameSample(sample);
        });
      };

      const toggleFrameHud = (): void => {
        if (disposed || api.scope.disposed) return;
        if (hudEnabled) {
          hudEnabled = false;
          latestFrameMs = null;
          disposeHudMetrics();
          disposeHudStatus();
          updatePanelsHud();
          return;
        }
        hudEnabled = true;
        latestFrameMs = null;
        hudStatusDisposer = api.registerStatusItem({
          id: FRAME_HUD_STATUS_ID,
          align: 'right',
          order: 95,
          icon: 'terminal',
          text: '--',
          hue: 'neutral',
          title: hudTooltip(),
          onClick: () => {
            toggleFrameHud();
          },
        });
        subscribeHudFor(api.ctx.getService(WorkbenchServiceKey));
        updatePanelsHud();
      };

      const renderPanelContent = (
        doc: Document,
        root: HTMLElement,
        addClick: (node: HTMLElement, handler: () => void) => void,
        setHudUpdater: (updater: (() => void) | undefined) => void,
      ): void => {
        const appendSection = (
          sectionName: string,
          title: string,
        ): HTMLElement => {
          const section = makeElement(doc, 'div', 'tt-df-section');
          section.setAttribute('data-section', sectionName);
          section.appendChild(
            makeElement(doc, 'div', 'tt-df-section-title', title),
          );
          root.appendChild(section);
          return section;
        };

        const appendActionButton = (
          parent: HTMLElement,
          action: string,
          label: string,
          handler: () => void,
        ): HTMLButtonElement => {
          const button = makeElement(doc, 'button', 'tt-df-btn');
          button.setAttribute('type', 'button');
          button.setAttribute('data-action', action);
          button.textContent = label;
          addClick(button, handler);
          parent.appendChild(button);
          return button;
        };

        const samplesSection = appendSection(
          'samples',
          t('devFixtures.section.samples', 'Sample Datasets'),
        );
        appendActionButton(
          samplesSection,
          'sample-services',
          t('devFixtures.sample.services', 'Services Workbench (JSONC)'),
          () => openFixtureDocument(SERVICES_SAMPLE_DOCUMENT),
        );
        appendActionButton(
          samplesSection,
          'sample-package-json',
          t('devFixtures.sample.packageJson', 'Monorepo package.json'),
          () => openFixtureDocument(PACKAGE_JSON_SAMPLE_DOCUMENT),
        );
        appendActionButton(
          samplesSection,
          'sample-tsconfig',
          t('devFixtures.sample.tsconfig', 'TypeScript tsconfig.json'),
          () => openFixtureDocument(TSCONFIG_SAMPLE_DOCUMENT),
        );
        appendActionButton(
          samplesSection,
          'sample-csv',
          t('devFixtures.sample.csv', 'CSV Metrics Table'),
          () => openFixtureDocument(CSV_SAMPLE_DOCUMENT),
        );

        const benchmarksSection = appendSection(
          'benchmarks',
          t('devFixtures.section.benchmarks', 'Stress Benchmarks'),
        );
        appendActionButton(
          benchmarksSection,
          'stress-1k',
          t('devFixtures.benchmark.1k', '1,000-Row Stress Test'),
          () => openFixtureDocument(STRESS_1K_DOCUMENT),
        );
        appendActionButton(
          benchmarksSection,
          'stress-5k',
          t('devFixtures.benchmark.5k', '5,000-Row Stress Test'),
          () => openFixtureDocument(STRESS_5K_DOCUMENT),
        );
        appendActionButton(
          benchmarksSection,
          'stress-20k',
          t('devFixtures.benchmark.20k', '20,000-Row Stress Test'),
          () => openFixtureDocument(STRESS_20K_DOCUMENT),
        );

        const telemetrySection = appendSection(
          'telemetry',
          t('devFixtures.section.telemetry', 'Developer Telemetry'),
        );
        const toggleButton = makeElement(
          doc,
          'button',
          'tt-df-btn tt-df-hud-toggle',
        );
        toggleButton.setAttribute('type', 'button');
        toggleButton.setAttribute('data-action', FRAME_HUD_PANEL_ACTION);
        toggleButton.setAttribute('aria-pressed', String(hudEnabled));
        toggleButton.appendChild(
          makeElement(
            doc,
            'span',
            'tt-df-btn-label',
            t('devFixtures.telemetry.frameHud', 'Frame Timing HUD'),
          ),
        );
        const pill = makeElement(doc, 'span', 'tt-df-hud-pill');
        pill.setAttribute('data-role', 'frame-hud-status');
        toggleButton.appendChild(pill);
        addClick(toggleButton, () => toggleFrameHud());
        telemetrySection.appendChild(toggleButton);

        const applyHudState = (): void => {
          const pillText = hudPillText();
          toggleButton.setAttribute('aria-pressed', String(hudEnabled));
          pill.textContent = pillText;
          pill.setAttribute('data-hue', hudPillHue());
        };
        applyHudState();
        setHudUpdater(applyHudState);
      };

      const renderFallbackHtml = (): string => {
        const pillHue = hudPillHue();
        return `<style>${PANEL_CSS}</style><div class="tt-pane-root tt-dev-fixtures"><div class="tt-df-section" data-section="samples"><div class="tt-df-section-title">${escapeHtml(
          t('devFixtures.section.samples', 'Sample Datasets'),
        )}</div><button class="tt-df-btn" type="button" data-action="sample-services">${escapeHtml(
          t('devFixtures.sample.services', 'Services Workbench (JSONC)'),
        )}</button><button class="tt-df-btn" type="button" data-action="sample-package-json">${escapeHtml(
          t('devFixtures.sample.packageJson', 'Monorepo package.json'),
        )}</button><button class="tt-df-btn" type="button" data-action="sample-tsconfig">${escapeHtml(
          t('devFixtures.sample.tsconfig', 'TypeScript tsconfig.json'),
        )}</button><button class="tt-df-btn" type="button" data-action="sample-csv">${escapeHtml(
          t('devFixtures.sample.csv', 'CSV Metrics Table'),
        )}</button></div><div class="tt-df-section" data-section="benchmarks"><div class="tt-df-section-title">${escapeHtml(
          t('devFixtures.section.benchmarks', 'Stress Benchmarks'),
        )}</div><button class="tt-df-btn" type="button" data-action="stress-1k">${escapeHtml(
          t('devFixtures.benchmark.1k', '1,000-Row Stress Test'),
        )}</button><button class="tt-df-btn" type="button" data-action="stress-5k">${escapeHtml(
          t('devFixtures.benchmark.5k', '5,000-Row Stress Test'),
        )}</button><button class="tt-df-btn" type="button" data-action="stress-20k">${escapeHtml(
          t('devFixtures.benchmark.20k', '20,000-Row Stress Test'),
        )}</button></div><div class="tt-df-section" data-section="telemetry"><div class="tt-df-section-title">${escapeHtml(
          t('devFixtures.section.telemetry', 'Developer Telemetry'),
        )}</div><button class="tt-df-btn tt-df-hud-toggle" type="button" data-action="${FRAME_HUD_PANEL_ACTION}" aria-pressed="${String(
          hudEnabled,
        )}"><span class="tt-df-btn-label">${escapeHtml(
          t('devFixtures.telemetry.frameHud', 'Frame Timing HUD'),
        )}</span><span class="tt-df-hud-pill" data-role="frame-hud-status" data-hue="${pillHue}">${escapeHtml(
          hudPillText(),
        )}</span></button></div></div>`;
      };

      const mountPanel = (el: ExtensionHostElement): Disposer => {
        if (disposed || api.scope.disposed) {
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
        const hasAppendChild =
          typeof (el as unknown as { appendChild?: unknown }).appendChild ===
          'function';

        if (
          doc === undefined ||
          !hasAppendChild ||
          typeof doc.createElement !== 'function'
        ) {
          let panelDisposed = false;
          const renderFallback = (): void => {
            if (panelDisposed) return;
            el.innerHTML = renderFallbackHtml();
          };
          const disposeFallback = (): void => {
            if (panelDisposed) return;
            panelDisposed = true;
            panelRenderers.delete(renderFallback);
            panelHudUpdaters.delete(renderFallback);
            activePanelDisposers.delete(disposeFallback);
            el.replaceChildren();
            el.innerHTML = '';
          };
          panelRenderers.add(renderFallback);
          panelHudUpdaters.add(renderFallback);
          activePanelDisposers.add(disposeFallback);
          renderFallback();
          return disposeFallback;
        }

        const host = el as unknown as HTMLElement;
        el.replaceChildren();
        const style = doc.createElement('style');
        style.textContent = PANEL_CSS;
        const root = doc.createElement('div');
        root.className = 'tt-pane-root tt-dev-fixtures';
        host.appendChild(style);
        host.appendChild(root);

        let panelDisposed = false;
        let currentHudUpdater: (() => void) | undefined;
        const listenerCleanups: Array<() => void> = [];
        const clearListeners = (): void => {
          const cleanups = listenerCleanups.splice(0);
          for (const cleanup of cleanups) cleanup();
        };
        const addClick = (node: HTMLElement, handler: () => void): void => {
          const listener = (): void => {
            handler();
          };
          node.addEventListener('click', listener);
          listenerCleanups.push(() => {
            node.removeEventListener('click', listener);
          });
        };
        const setHudUpdater = (
          updater: (() => void) | undefined,
        ): void => {
          if (currentHudUpdater !== undefined) {
            panelHudUpdaters.delete(currentHudUpdater);
          }
          currentHudUpdater = updater;
          if (updater !== undefined) panelHudUpdaters.add(updater);
        };
        const render = (): void => {
          if (panelDisposed) return;
          clearListeners();
          root.replaceChildren();
          renderPanelContent(doc, root, addClick, setHudUpdater);
        };
        const disposePanel = (): void => {
          if (panelDisposed) return;
          panelDisposed = true;
          clearListeners();
          setHudUpdater(undefined);
          panelRenderers.delete(render);
          activePanelDisposers.delete(disposePanel);
          el.replaceChildren();
          el.innerHTML = '';
        };

        panelRenderers.add(render);
        activePanelDisposers.add(disposePanel);
        render();
        return disposePanel;
      };

      api.registerViewContainer({
        id: 'dev-fixtures',
        location: 'sidebar',
        icon: 'terminal',
        order: 90,
        title: () => t('devFixtures.container.title', 'Dev Fixtures'),
      });

      api.registerView({
        id: 'dev-fixtures.panel',
        containerId: 'dev-fixtures',
        icon: 'terminal',
        order: 10,
        collapsible: true,
        defaultCollapsed: false,
        keepAlive: true,
        title: () =>
          t('devFixtures.panel.title', 'Samples & Benchmarks'),
        mount: mountPanel,
      });

      api.registerCommand({
        id: 'dev.openSample.services',
        titleKey: 'devFixtures.command.openServices',
        category: 'Dev Fixtures',
        execute: () => {
          openFixtureDocument(SERVICES_SAMPLE_DOCUMENT);
        },
      });
      api.registerCommand({
        id: 'dev.openSample.packageJson',
        titleKey: 'devFixtures.command.openPackageJson',
        category: 'Dev Fixtures',
        execute: () => {
          openFixtureDocument(PACKAGE_JSON_SAMPLE_DOCUMENT);
        },
      });
      api.registerCommand({
        id: 'dev.openSample.tsconfig',
        titleKey: 'devFixtures.command.openTsconfig',
        category: 'Dev Fixtures',
        execute: () => {
          openFixtureDocument(TSCONFIG_SAMPLE_DOCUMENT);
        },
      });
      api.registerCommand({
        id: 'dev.openSample.csv',
        titleKey: 'devFixtures.command.openCsv',
        category: 'Dev Fixtures',
        execute: () => {
          openFixtureDocument(CSV_SAMPLE_DOCUMENT);
        },
      });
      api.registerCommand({
        id: 'dev.benchmark.stress5k',
        titleKey: 'devFixtures.command.stress5k',
        category: 'Dev Fixtures',
        execute: () => {
          openFixtureDocument(STRESS_5K_DOCUMENT);
        },
      });
      api.registerCommand({
        id: 'dev.toggleFrameHud',
        titleKey: 'devFixtures.command.toggleFrameHud',
        category: 'Dev Fixtures',
        execute: () => {
          toggleFrameHud();
        },
      });

      api.registerMenuItem({
        id: 'dev-fixtures.help.open',
        location: 'menubar/help',
        group: '8_dev',
        order: 10,
        icon: 'terminal',
        label: () => t('devFixtures.menu.openPanel', 'Open Dev Fixtures'),
        run: () => {
          api.revealView('dev-fixtures.panel');
        },
      });

      const initialWorkbench = api.ctx.getService(WorkbenchServiceKey);
      registerSchemaFor(initialWorkbench);

      serviceOffs.push(
        api.ctx.onServiceChange(WorkbenchServiceKey, (next) => {
          if (disposed) return;
          registerSchemaFor(next);
          if (hudEnabled) subscribeHudFor(next);
        }),
        api.ctx.onServiceChange(I18nRegistryKey, () => {
          if (disposed) return;
          serviceTick.set(serviceTick.peek() + 1);
        }),
      );

      let stopReactive: Disposer | undefined;
      stopReactive = effect(() => {
        serviceTick();
        const i18n = api.ctx.getService(I18nRegistryKey);
        i18n?.locale();
        if (disposed) return;
        if (hudEnabled) {
          api.updateStatusItem(FRAME_HUD_STATUS_ID, { title: hudTooltip() });
        }
        for (const render of [...panelRenderers]) render();
      });

      api.effect(() => {
        if (disposed) return;
        disposed = true;
        const stop = stopReactive;
        stopReactive = undefined;
        stop?.();
        for (const off of serviceOffs.splice(0)) off();
        disposeSchema();
        hudEnabled = false;
        latestFrameMs = null;
        disposeHudMetrics();
        disposeHudStatus();
        for (const disposePanel of [...activePanelDisposers]) disposePanel();
        activePanelDisposers.clear();
        panelHudUpdaters.clear();
        panelRenderers.clear();
      });
    },
  });
}

export const devFixturesPluginExtension: ExtensionDefinition =
  createDevFixturesPluginExtension();

export default devFixturesPluginExtension;
