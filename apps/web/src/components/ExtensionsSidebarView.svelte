<script lang="ts">
  import { untrack } from 'svelte';
  import type {
    InstalledPluginRecord,
    PluginContributesSummary,
    PluginIndexDocument,
    PluginIndexEntry,
  } from '@typetree/plugin-manager';
  import { renderIconSvg } from '@typetree/ui-shell';

  interface RecommendedPlugin {
    readonly fileName: string;
    readonly extension: string;
    readonly pluginId: string;
    readonly pluginName: string;
    readonly indexUrl: string;
  }

  interface Props {
    plugins: readonly InstalledPluginRecord[];
    indexes: readonly PluginIndexDocument[];
    loading?: boolean;
    safeMode?: boolean;
    isDesktop?: boolean;
    locale?: string;
    requestedTab?: 'installed' | 'discover' | 'sources';
    requestedTabNonce?: number;
    highlightPluginId?: string | null;
    recommendedPlugin?: RecommendedPlugin | null;
    onInstallIndexEntry: (indexUrl: string, pluginId: string) => Promise<void>;
    onInstallSpec: (spec: string) => Promise<void>;
    onEnable: (id: string) => Promise<void>;
    onDisable: (id: string) => Promise<void>;
    onReload: (id: string) => Promise<void>;
    onUninstall: (id: string) => Promise<void>;
    onToggleSafeMode: (enabled: boolean) => Promise<void>;
    onAddIndex: (url: string) => Promise<void>;
    onInstallRecommended?: () => Promise<void>;
    onDismissRecommended?: () => void;
  }

  let {
    plugins,
    indexes,
    loading = false,
    safeMode = false,
    isDesktop = false,
    locale,
    requestedTab,
    requestedTabNonce = 0,
    highlightPluginId = null,
    recommendedPlugin = null,
    onInstallIndexEntry,
    onInstallSpec,
    onEnable,
    onDisable,
    onReload,
    onUninstall,
    onToggleSafeMode,
    onAddIndex,
    onInstallRecommended,
    onDismissRecommended,
  }: Props = $props();

  type TabId = 'installed' | 'discover' | 'sources';

  interface CatalogEntry {
    readonly key: string;
    readonly indexUrl: string;
    readonly indexName: string;
    readonly entry: PluginIndexEntry;
    readonly installed: InstalledPluginRecord | undefined;
  }

  interface ContributeBadge {
    readonly key: string;
    readonly label: string;
    readonly count: number;
    readonly title: string;
  }

  interface InstallPreset {
    readonly label: string;
    readonly value: string;
  }

  const INSTALL_PRESETS: readonly InstallPreset[] = [
    { label: 'npm:', value: 'npm:' },
    { label: 'gh:owner/repo', value: 'gh:owner/repo' },
    { label: 'https://', value: 'https://' },
    { label: 'index:', value: 'index:' },
  ];

  const installPresets = $derived<readonly InstallPreset[]>(
    isDesktop
      ? [...INSTALL_PRESETS, { label: 'local:', value: 'local:' }]
      : INSTALL_PRESETS,
  );

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  let activeTab = $state<TabId>(
    untrack(() => requestedTab ?? (plugins.length > 0 ? 'installed' : 'discover')),
  );

  $effect(() => {
    if (requestedTabNonce > 0 && requestedTab !== undefined) {
      activeTab = requestedTab;
    }
  });

  let searchQuery = $state('');
  let specInput = $state('');
  let indexUrlInput = $state('');
  let specInputEl = $state<HTMLInputElement | undefined>();
  let busy = $state(false);
  let actionError = $state<string | null>(null);
  let actionStatus = $state<string | null>(null);

  const isBusy = $derived(busy || loading);

  const totalEntries = $derived(
    indexes.reduce((sum, index) => sum + index.plugins.length, 0),
  );

  const installedById = $derived.by(
    (): ReadonlyMap<string, InstalledPluginRecord> => {
      const map = new Map<string, InstalledPluginRecord>();
      for (const plugin of plugins) {
        map.set(plugin.id, plugin);
      }
      return map;
    },
  );

  const catalogEntries = $derived.by((): readonly CatalogEntry[] => {
    const entries: CatalogEntry[] = [];
    for (let indexIdx = 0; indexIdx < indexes.length; indexIdx++) {
      const index = indexes[indexIdx];
      if (index === undefined) continue;
      for (const entry of index.plugins) {
        entries.push({
          key: `${index.url}::${entry.id}::${indexIdx}`,
          indexUrl: index.url,
          indexName: index.name,
          entry,
          installed: installedById.get(entry.id),
        });
      }
    }
    return entries;
  });

  const filteredPlugins = $derived.by((): readonly InstalledPluginRecord[] => {
    const query = searchQuery.trim().toLowerCase();
    if (query.length === 0) return plugins;
    return plugins.filter((plugin) => {
      const haystack = [
        plugin.id,
        plugin.manifest.name,
        plugin.manifest.description,
        plugin.manifest.author ?? '',
        plugin.source.kind,
        ...(plugin.manifest.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  });

  const filteredCatalog = $derived.by((): readonly CatalogEntry[] => {
    const query = searchQuery.trim().toLowerCase();
    if (query.length === 0) return catalogEntries;
    return catalogEntries.filter((item) => {
      const entry = item.entry;
      const haystack = [
        entry.id,
        entry.name,
        entry.description,
        item.indexName,
        entry.author ?? '',
        ...(entry.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  });

  const specCanInstall = $derived(specInput.trim().length > 0 && !isBusy);
  const indexCanAdd = $derived(indexUrlInput.trim().length > 0 && !isBusy);

  function isBuiltinPlugin(plugin: InstalledPluginRecord): boolean {
    return (
      plugin.source.kind === 'index' &&
      plugin.source.indexUrl.startsWith('builtin://')
    );
  }

  function isDesktopRuntime(entry: unknown): boolean {
    if (typeof entry !== 'object' || entry === null) return false;
    const record = entry as {
      readonly runtime?: unknown;
      readonly manifest?: { readonly runtime?: unknown };
    };
    return (
      record.runtime === 'desktop' || record.manifest?.runtime === 'desktop'
    );
  }

  function requiresDesktop(entry: unknown): boolean {
    return isDesktopRuntime(entry) && !isDesktop;
  }

  function desktopRequirementTitle(): string {
    return isEn ? 'Requires TypeTree Desktop' : '需要 TypeTree 桌面版';
  }

  function isHighlighted(pluginId: string): boolean {
    return highlightPluginId !== null && highlightPluginId === pluginId;
  }

  function pluginStatusKind(
    plugin: InstalledPluginRecord,
  ): 'error' | 'disabled' | 'installed' {
    if (plugin.status === 'error') return 'error';
    if (!plugin.enabled) return 'disabled';
    return 'installed';
  }

  function pluginStatusBadge(plugin: InstalledPluginRecord): string {
    const kind = pluginStatusKind(plugin);
    if (kind === 'error') return isEn ? 'Error' : '错误';
    if (kind === 'disabled') return isEn ? 'Disabled' : '已禁用';
    return isEn ? 'Installed' : '已安装';
  }

  function contributesBadges(
    contributes: PluginContributesSummary | undefined,
  ): readonly ContributeBadge[] {
    if (contributes === undefined) return [];
    const specs: readonly {
      readonly key: string;
      readonly field: keyof PluginContributesSummary;
      readonly labelEn: string;
      readonly labelZh: string;
    }[] = [
      { key: 'codecs', field: 'codecs', labelEn: 'codecs', labelZh: '编解码' },
      { key: 'lenses', field: 'lenses', labelEn: 'lenses', labelZh: '视图' },
      { key: 'commands', field: 'commands', labelEn: 'commands', labelZh: '命令' },
      { key: 'transforms', field: 'transforms', labelEn: 'transforms', labelZh: '转换' },
      { key: 'panels', field: 'panels', labelEn: 'panels', labelZh: '面板' },
      { key: 'statusItems', field: 'statusItems', labelEn: 'status', labelZh: '状态' },
      { key: 'schemas', field: 'schemas', labelEn: 'schemas', labelZh: '模式' },
    ];
    const badges: ContributeBadge[] = [];
    for (const spec of specs) {
      const values = contributes[spec.field];
      if (values === undefined || values.length === 0) continue;
      const label = isEn ? spec.labelEn : spec.labelZh;
      badges.push({
        key: spec.key,
        label,
        count: values.length,
        title: `${label}: ${values.join(', ')}`,
      });
    }
    return badges;
  }

  async function runAction(
    fn: () => Promise<void>,
    status?: string,
  ): Promise<void> {
    if (isBusy) return;
    busy = true;
    actionError = null;
    actionStatus = null;
    try {
      await fn();
      if (status !== undefined) actionStatus = status;
    } catch (error: unknown) {
      actionError =
        error instanceof Error && error.message.length > 0
          ? error.message
          : String(error);
    } finally {
      busy = false;
    }
  }

  function handleInstall(item: CatalogEntry): void {
    void runAction(
      () => onInstallIndexEntry(item.indexUrl, item.entry.id),
      isEn ? `Installed ${item.entry.id}` : `已安装 ${item.entry.id}`,
    );
  }

  function handleEnable(plugin: InstalledPluginRecord): void {
    void runAction(
      () => onEnable(plugin.id),
      isEn ? `Enabled ${plugin.id}` : `已启用 ${plugin.id}`,
    );
  }

  function handleDisable(plugin: InstalledPluginRecord): void {
    void runAction(
      () => onDisable(plugin.id),
      isEn ? `Disabled ${plugin.id}` : `已禁用 ${plugin.id}`,
    );
  }

  function handleReload(plugin: InstalledPluginRecord): void {
    void runAction(
      () => onReload(plugin.id),
      isEn ? `Reloaded ${plugin.id}` : `已重载 ${plugin.id}`,
    );
  }

  function handleUninstall(plugin: InstalledPluginRecord): void {
    void runAction(
      () => onUninstall(plugin.id),
      isEn ? `Uninstalled ${plugin.id}` : `已卸载 ${plugin.id}`,
    );
  }

  function handleEnableItem(item: CatalogEntry): void {
    const plugin = item.installed;
    if (plugin !== undefined) handleEnable(plugin);
  }

  function handleDisableItem(item: CatalogEntry): void {
    const plugin = item.installed;
    if (plugin !== undefined) handleDisable(plugin);
  }

  function handleReloadItem(item: CatalogEntry): void {
    const plugin = item.installed;
    if (plugin !== undefined) handleReload(plugin);
  }

  function handleUninstallItem(item: CatalogEntry): void {
    const plugin = item.installed;
    if (plugin !== undefined) handleUninstall(plugin);
  }

  function handleInstallSpec(): void {
    const spec = specInput.trim();
    if (spec.length === 0 || isBusy) return;
    void runAction(
      async () => {
        await onInstallSpec(spec);
        specInput = '';
      },
      isEn ? `Installed ${spec}` : `已安装 ${spec}`,
    );
  }

  function handleAddIndex(): void {
    const url = indexUrlInput.trim();
    if (url.length === 0 || isBusy) return;
    void runAction(
      async () => {
        await onAddIndex(url);
        indexUrlInput = '';
      },
      isEn ? `Added index ${url}` : `已添加索引源 ${url}`,
    );
  }

  function handleToggleSafeMode(): void {
    void runAction(
      () => onToggleSafeMode(!safeMode),
      safeMode
        ? isEn
          ? 'Safe mode disabled'
          : '已关闭安全模式'
        : isEn
          ? 'Safe mode enabled'
          : '已开启安全模式',
    );
  }

  function handleInstallRecommended(): void {
    if (isBusy || onInstallRecommended === undefined) return;
    const pluginId = recommendedPlugin?.pluginId ?? '';
    void runAction(
      () => onInstallRecommended!(),
      pluginId.length > 0
        ? isEn
          ? `Installed ${pluginId}`
          : `已安装 ${pluginId}`
        : undefined,
    );
  }

  function applyPreset(preset: InstallPreset): void {
    specInput = preset.value;
    queueMicrotask(() => {
      specInputEl?.focus();
    });
  }

  function handleSpecKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleInstallSpec();
    }
  }

  function handleIndexKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleAddIndex();
    }
  }
</script>

<div class="tt-ext">
  {#if recommendedPlugin !== null}
    <div class="tt-ext-recommend" role="status">
      <span class="tt-ext-recommend-icon" aria-hidden="true">
        {@html renderIconSvg('puzzle', 12)}
      </span>
      <div class="tt-ext-recommend-body">
        <div class="tt-ext-recommend-title" title={recommendedPlugin.pluginName}>
          {isEn
            ? `Recommended for ${recommendedPlugin.extension}: ${recommendedPlugin.pluginName}`
            : `为 ${recommendedPlugin.extension} 推荐：${recommendedPlugin.pluginName}`}
        </div>
        <div
          class="tt-ext-recommend-meta"
          title={`${recommendedPlugin.fileName} · ${recommendedPlugin.pluginId} · ${recommendedPlugin.indexUrl}`}
        >
          <span class="tt-ext-recommend-file">{recommendedPlugin.fileName}</span>
          <code class="tt-ext-recommend-id">{recommendedPlugin.pluginId}</code>
        </div>
      </div>
      <div class="tt-ext-recommend-actions">
        <button
          type="button"
          class="tt-ext-btn tt-ext-btn--primary"
          disabled={isBusy || onInstallRecommended === undefined}
          onclick={handleInstallRecommended}
        >
          {isEn ? 'Install & Open' : '安装并打开'}
        </button>
        {#if onDismissRecommended !== undefined}
          <button
            type="button"
            class="tt-ext-recommend-dismiss"
            aria-label={isEn ? 'Dismiss recommendation' : '关闭推荐'}
            title={isEn ? 'Dismiss recommendation' : '关闭推荐'}
            onclick={() => onDismissRecommended?.()}
          >
            {@html renderIconSvg('x', 10)}
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <div class="tt-ext-filter-row">
    <div class="tt-ext-search">
      <span class="tt-ext-search-icon" aria-hidden="true">
        {@html renderIconSvg('search', 12)}
      </span>
      <input
        type="text"
        class="tt-ext-input"
        data-tt-text-input="true"
        bind:value={searchQuery}
        placeholder={isEn ? 'Filter extensions…' : '筛选扩展…'}
        aria-label={isEn ? 'Filter extensions' : '筛选扩展'}
        spellcheck="false"
        autocomplete="off"
        onkeydown={(event) => {
          event.stopPropagation();
          if (
            (event.key === 'Escape' || event.key === 'Esc') &&
            searchQuery.length > 0
          ) {
            event.preventDefault();
            searchQuery = '';
          }
        }}
      />
      {#if searchQuery.length > 0}
        <button
          type="button"
          class="tt-ext-clear"
          aria-label={isEn ? 'Clear filter' : '清除筛选'}
          title={isEn ? 'Clear filter' : '清除筛选'}
          onclick={() => {
            searchQuery = '';
          }}
        >
          {@html renderIconSvg('x', 10)}
        </button>
      {/if}
    </div>
  </div>

  <div
    class="tt-ext-tabs"
    role="tablist"
    aria-label={isEn ? 'Extensions sections' : '扩展分区'}
  >
    <button
      type="button"
      role="tab"
      class={['tt-ext-tab', activeTab === 'installed' && 'tt-ext-tab--active']}
      aria-selected={activeTab === 'installed'}
      onclick={() => {
        activeTab = 'installed';
      }}
    >
      {isEn ? 'Installed' : '已安装'} ({plugins.length})
    </button>
    <button
      type="button"
      role="tab"
      class={['tt-ext-tab', activeTab === 'discover' && 'tt-ext-tab--active']}
      aria-selected={activeTab === 'discover'}
      onclick={() => {
        activeTab = 'discover';
      }}
    >
      {isEn ? 'Discover' : '发现'} ({totalEntries})
    </button>
    <button
      type="button"
      role="tab"
      class={['tt-ext-tab', activeTab === 'sources' && 'tt-ext-tab--active']}
      aria-selected={activeTab === 'sources'}
      onclick={() => {
        activeTab = 'sources';
      }}
    >
      {isEn ? 'Sources' : '源与安装'}
    </button>
  </div>

  {#if safeMode}
    <div class="tt-ext-safe" role="status">
      <span class="tt-ext-banner-icon" aria-hidden="true">
        {@html renderIconSvg('alert', 12)}
      </span>
      <span class="tt-ext-banner-text">
        {isEn
          ? 'Safe Mode is active — third-party extensions are paused.'
          : '安全模式已启用 — 第三方扩展已暂停加载。'}
      </span>
    </div>
  {/if}

  {#if actionError !== null}
    <div class="tt-ext-error" role="alert">
      <span class="tt-ext-banner-icon" aria-hidden="true">
        {@html renderIconSvg('alert', 12)}
      </span>
      <span class="tt-ext-banner-text">{actionError}</span>
      <button
        type="button"
        class="tt-ext-error-close"
        aria-label={isEn ? 'Dismiss error' : '关闭错误'}
        title={isEn ? 'Dismiss error' : '关闭错误'}
        onclick={() => {
          actionError = null;
        }}
      >
        {@html renderIconSvg('x', 10)}
      </button>
    </div>
  {/if}

  {#if actionStatus !== null}
    <div class="tt-ext-status" role="status">
      <span class="tt-ext-banner-icon" aria-hidden="true">
        {@html renderIconSvg('check', 12)}
      </span>
      <span class="tt-ext-banner-text">{actionStatus}</span>
      <button
        type="button"
        class="tt-ext-error-close"
        aria-label={isEn ? 'Dismiss message' : '关闭提示'}
        title={isEn ? 'Dismiss message' : '关闭提示'}
        onclick={() => {
          actionStatus = null;
        }}
      >
        {@html renderIconSvg('x', 10)}
      </button>
    </div>
  {/if}

  <div class="tt-ext-body tt-scrollbar" role="tabpanel" aria-busy={loading}>
    {#if activeTab === 'installed'}
      {#if filteredPlugins.length === 0}
        <div class="tt-ext-empty">
          <span>
            {plugins.length === 0
              ? isEn
                ? 'No extensions installed yet.'
                : '尚未安装任何扩展。'
              : isEn
                ? 'No matching installed extensions.'
                : '没有匹配的已安装扩展。'}
          </span>
          <button
            type="button"
            class="tt-ext-btn tt-ext-btn--primary"
            onclick={() => {
              activeTab = 'discover';
            }}
          >
            {isEn ? 'Discover' : '前往发现'}
          </button>
        </div>
      {:else}
        {#each filteredPlugins as plugin (plugin.id)}
          <article
            class={[
              'tt-ext-row',
              isHighlighted(plugin.id) && 'tt-ext-row--highlight',
            ]}
            data-plugin-id={plugin.id}
          >
            <div class="tt-ext-row-top">
              <span
                class={`tt-ext-dot is-${plugin.status}`}
                title={pluginStatusBadge(plugin)}
                aria-hidden="true"
              ></span>
              <span
                class="tt-ext-name"
                title={`${plugin.manifest.name} (${plugin.id})`}
              >{plugin.manifest.name}</span>
              <div class="tt-ext-actions tt-ext-actions--inline">
                {#if plugin.enabled}
                  <button
                    type="button"
                    class="tt-ext-btn"
                    disabled={isBusy}
                    onclick={() => handleDisable(plugin)}
                  >
                    {isEn ? 'Disable' : '禁用'}
                  </button>
                {:else}
                  <button
                    type="button"
                    class="tt-ext-btn tt-ext-btn--primary"
                    disabled={isBusy || requiresDesktop(plugin)}
                    title={requiresDesktop(plugin)
                      ? desktopRequirementTitle()
                      : undefined}
                    onclick={() => handleEnable(plugin)}
                  >
                    {isEn ? 'Enable' : '启用'}
                  </button>
                {/if}
                <button
                  type="button"
                  class="tt-ext-btn"
                  disabled={isBusy}
                  onclick={() => handleReload(plugin)}
                >
                  {isEn ? 'Reload' : '重载'}
                </button>
                <button
                  type="button"
                  class="tt-ext-btn tt-ext-btn--danger"
                  disabled={isBusy}
                  onclick={() => handleUninstall(plugin)}
                >
                  {isEn ? 'Uninstall' : '卸载'}
                </button>
              </div>
            </div>
            <div class="tt-ext-row-meta">
              <span class="tt-ext-badge tt-ext-badge--version">
                v{plugin.manifest.version}
              </span>
              {#if isDesktopRuntime(plugin)}
                <span
                  class="tt-ext-badge tt-ext-badge--desktop"
                  title={isEn ? 'Desktop runtime' : '桌面端运行时'}
                >
                  {isEn ? 'Desktop' : '桌面端'}
                </span>
              {/if}
              {#if isBuiltinPlugin(plugin)}
                <span class="tt-ext-badge tt-ext-badge--builtin">
                  {isEn ? 'Built-in' : '内置'}
                </span>
              {/if}
              <span
                class={`tt-ext-badge tt-ext-badge--${pluginStatusKind(plugin)}`}
              >
                {pluginStatusBadge(plugin)}
              </span>
              <span class="tt-ext-badge tt-ext-badge--source">
                {plugin.source.kind}
              </span>
              {#if plugin.activateMs !== undefined}
                <span
                  class={[
                    'tt-ext-badge',
                    'tt-ext-badge--telemetry',
                    plugin.slowPlugin === true && 'is-slow',
                  ]}
                  title={plugin.slowPlugin === true
                    ? isEn
                      ? 'Slow activation'
                      : '插件激活较慢'
                    : isEn
                      ? 'Activation time'
                      : '激活耗时'}
                >
                  {plugin.activateMs.toFixed(1)}ms
                </span>
              {/if}
            </div>
            {#if plugin.manifest.description.length > 0}
              <div
                class="tt-ext-desc"
                title={plugin.manifest.description}
              >{plugin.manifest.description}</div>
            {/if}
            {#if plugin.capabilities !== undefined}
              <div class="tt-ext-chip-row">
                <span class="tt-ext-badge tt-ext-badge--cap">
                  {isEn ? 'cmds' : '命令'} {plugin.capabilities.commands}
                </span>
                <span class="tt-ext-badge tt-ext-badge--cap">
                  {isEn ? 'panels' : '面板'} {plugin.capabilities.panels}
                </span>
                <span class="tt-ext-badge tt-ext-badge--cap">
                  {isEn ? 'codecs' : '编解码'} {plugin.capabilities.codecs}
                </span>
                <span class="tt-ext-badge tt-ext-badge--cap">
                  {isEn ? 'status' : '状态'} {plugin.capabilities.statusItems}
                </span>
                {#if plugin.capabilities.lenses > 0}
                  <span class="tt-ext-badge tt-ext-badge--cap">
                    {isEn ? 'lenses' : '视图'} {plugin.capabilities.lenses}
                  </span>
                {/if}
              </div>
            {/if}
            {#if plugin.status === 'error' && plugin.error !== undefined && plugin.error.length > 0}
              <div class="tt-ext-plugin-error" role="alert">
                <span class="tt-ext-banner-icon" aria-hidden="true">
                  {@html renderIconSvg('alert', 12)}
                </span>
                <span>{plugin.error}</span>
              </div>
            {/if}
          </article>
        {/each}
      {/if}
    {:else if activeTab === 'discover'}
      {#if filteredCatalog.length === 0}
        <div class="tt-ext-empty">
          <span>
            {isEn
              ? 'No plugins found in configured indexes.'
              : '已配置索引中没有插件。'}
          </span>
        </div>
      {:else}
        {#each filteredCatalog as item (item.key)}
          <article
            class={[
              'tt-ext-row',
              isHighlighted(item.entry.id) && 'tt-ext-row--highlight',
            ]}
            data-plugin-id={item.entry.id}
          >
            <div class="tt-ext-row-top">
              <span class="tt-ext-puzzle" aria-hidden="true">
                {@html renderIconSvg('puzzle', 12)}
              </span>
              <span
                class="tt-ext-name"
                title={`${item.entry.name} (${item.entry.id})`}
              >{item.entry.name}</span>
              <div class="tt-ext-actions tt-ext-actions--inline">
                {#if item.installed === undefined}
                  <button
                    type="button"
                    class="tt-ext-btn tt-ext-btn--primary"
                    disabled={isBusy || requiresDesktop(item.entry)}
                    title={requiresDesktop(item.entry)
                      ? desktopRequirementTitle()
                      : undefined}
                    onclick={() => handleInstall(item)}
                  >
                    {isEn ? 'Install' : '安装'}
                  </button>
                {:else if item.installed.enabled}
                  <button
                    type="button"
                    class="tt-ext-btn"
                    disabled={isBusy}
                    onclick={() => handleDisableItem(item)}
                  >
                    {isEn ? 'Disable' : '禁用'}
                  </button>
                  <button
                    type="button"
                    class="tt-ext-btn"
                    disabled={isBusy}
                    onclick={() => handleReloadItem(item)}
                  >
                    {isEn ? 'Reload' : '重载'}
                  </button>
                  <button
                    type="button"
                    class="tt-ext-btn tt-ext-btn--danger"
                    disabled={isBusy}
                    onclick={() => handleUninstallItem(item)}
                  >
                    {isEn ? 'Uninstall' : '卸载'}
                  </button>
                {:else}
                  <button
                    type="button"
                    class="tt-ext-btn tt-ext-btn--primary"
                    disabled={isBusy || requiresDesktop(item.entry)}
                    title={requiresDesktop(item.entry)
                      ? desktopRequirementTitle()
                      : undefined}
                    onclick={() => handleEnableItem(item)}
                  >
                    {isEn ? 'Enable' : '启用'}
                  </button>
                  <button
                    type="button"
                    class="tt-ext-btn"
                    disabled={isBusy}
                    onclick={() => handleReloadItem(item)}
                  >
                    {isEn ? 'Reload' : '重载'}
                  </button>
                  <button
                    type="button"
                    class="tt-ext-btn tt-ext-btn--danger"
                    disabled={isBusy}
                    onclick={() => handleUninstallItem(item)}
                  >
                    {isEn ? 'Uninstall' : '卸载'}
                  </button>
                {/if}
              </div>
            </div>
            <div class="tt-ext-row-meta">
              <span class="tt-ext-badge tt-ext-badge--version">
                v{item.entry.version}
              </span>
              {#if isDesktopRuntime(item.entry)}
                <span
                  class="tt-ext-badge tt-ext-badge--desktop"
                  title={isEn ? 'Desktop runtime' : '桌面端运行时'}
                >
                  {isEn ? 'Desktop' : '桌面端'}
                </span>
              {/if}
              {#if item.entry.builtin === true}
                <span class="tt-ext-badge tt-ext-badge--builtin">
                  {isEn ? 'Built-in' : '内置'}
                </span>
              {/if}
              {#if item.entry.featured === true}
                <span class="tt-ext-badge tt-ext-badge--featured">
                  {isEn ? 'Featured' : '精选'}
                </span>
              {/if}
              {#if item.installed !== undefined}
                <span
                  class={`tt-ext-badge tt-ext-badge--${pluginStatusKind(item.installed)}`}
                >
                  {pluginStatusBadge(item.installed)}
                </span>
              {/if}
            </div>
            <div class="tt-ext-catalog-meta">
              <code class="tt-ext-mono tt-ext-plugin-id">{item.entry.id}</code>
              <span class="tt-ext-meta-sep">·</span>
              <span class="tt-ext-index-name">{item.indexName}</span>
            </div>
            {#if item.entry.description.length > 0}
              <div class="tt-ext-desc" title={item.entry.description}>
                {item.entry.description}
              </div>
            {/if}
            {#if (item.entry.tags ?? []).length > 0 || item.entry.contributes !== undefined}
              <div class="tt-ext-chip-row">
                {#each item.entry.tags ?? [] as tag, tagIndex (`${tag}-${tagIndex}`)}
                  <span class="tt-ext-tag">{tag}</span>
                {/each}
                {#each contributesBadges(item.entry.contributes) as badge (badge.key)}
                  <span
                    class="tt-ext-badge tt-ext-badge--contribute"
                    title={badge.title}
                  >
                    {badge.label} {badge.count}
                  </span>
                {/each}
              </div>
            {/if}
          </article>
        {/each}
      {/if}
    {:else}
      <div class="tt-ext-sources">
        <section class="tt-ext-section">
          <div class="tt-ext-section-title">
            {isEn
              ? 'Install from URL / GitHub / NPM'
              : '从 URL / GitHub / NPM 安装'}
          </div>
          <div class="tt-ext-presets">
            {#each installPresets as preset (preset.label)}
              <button
                type="button"
                class="tt-ext-preset"
                disabled={isBusy}
                onclick={() => applyPreset(preset)}
              >
                {preset.label}
              </button>
            {/each}
          </div>
          <div class="tt-ext-source-row">
            <input
              type="text"
              class="tt-ext-text-input tt-ext-mono-input"
              data-tt-text-input="true"
              bind:this={specInputEl}
              bind:value={specInput}
              placeholder={isEn
                ? 'npm:@scope/pkg, gh:owner/repo, https://…, index:…'
                : 'npm:、gh:owner/repo、https://…、index:…'}
              aria-label={isEn ? 'Plugin install spec' : '插件安装源'}
              spellcheck="false"
              autocomplete="off"
              onkeydown={handleSpecKeydown}
            />
            <button
              type="button"
              class="tt-ext-btn tt-ext-btn--primary"
              disabled={!specCanInstall}
              onclick={handleInstallSpec}
            >
              {isEn ? 'Install' : '安装'}
            </button>
          </div>
          <div class="tt-ext-source-line" aria-live="polite">
            {isEn
              ? 'Supports npm:, gh:, https:, and index: specs.'
              : '支持 npm:、gh:、https:、index: 安装源。'}
          </div>
        </section>

        <section class="tt-ext-section">
          <div class="tt-ext-section-title">
            {isEn ? 'Index Sources' : '插件索引源'}
          </div>
          {#if indexes.length === 0}
            <div class="tt-ext-index-empty">
              {isEn
                ? 'No index sources configured yet.'
                : '尚未配置任何插件索引源。'}
            </div>
          {:else}
            <div class="tt-ext-index-list">
              {#each indexes as index (index.url)}
                <div class="tt-ext-index-row">
                  <span class="tt-ext-index-row-name">{index.name}</span>
                  <code
                    class="tt-ext-mono tt-ext-index-row-url"
                    title={index.url}
                  >
                    {index.url}
                  </code>
                  <span class="tt-ext-badge tt-ext-badge--count">
                    {isEn
                      ? `${index.plugins.length} plugins`
                      : `${index.plugins.length} 个插件`}
                  </span>
                </div>
              {/each}
            </div>
          {/if}
          <div class="tt-ext-source-row">
            <input
              type="text"
              class="tt-ext-text-input tt-ext-mono-input"
              data-tt-text-input="true"
              bind:value={indexUrlInput}
              placeholder="https://example.com/index.json"
              aria-label={isEn ? 'Plugin index URL' : '插件索引 URL'}
              spellcheck="false"
              autocomplete="off"
              onkeydown={handleIndexKeydown}
            />
            <button
              type="button"
              class="tt-ext-btn tt-ext-btn--primary"
              disabled={!indexCanAdd}
              onclick={handleAddIndex}
            >
              {isEn ? '+ Add Index' : '+ 添加索引源'}
            </button>
          </div>
        </section>

        <section class="tt-ext-section">
          <div class="tt-ext-section-title">
            {isEn ? 'Safe Mode' : '安全模式'}
          </div>
          <div class="tt-ext-safe-row">
            <div class="tt-ext-safe-copy">
              <span class="tt-ext-safe-row-label">
                {isEn
                  ? 'Pause third-party extensions'
                  : '暂停加载第三方扩展'}
              </span>
              <span class="tt-ext-safe-row-hint">
                {isEn
                  ? 'Built-in formats and core workbench remain active.'
                  : '内置格式与核心工作台保持可用。'}
              </span>
            </div>
            <button
              type="button"
              class={[
                'tt-ext-btn',
                safeMode ? 'tt-ext-btn--warning' : 'tt-ext-btn--primary',
              ]}
              role="switch"
              aria-checked={safeMode}
              disabled={isBusy}
              onclick={handleToggleSafeMode}
            >
              {safeMode
                ? isEn
                  ? 'Disable'
                  : '关闭'
                : isEn
                  ? 'Enable Safe Mode'
                  : '开启安全模式'}
            </button>
          </div>
        </section>
      </div>
    {/if}
  </div>
</div>

<style>
  .tt-ext {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
    overflow: hidden;
    border-radius: 0px;
    box-shadow: none;
  }

  .tt-ext-recommend {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-blue-stroke);
    border-left: 2px solid var(--tt-cursor-accent);
    border-radius: 0px;
    background: var(--tt-hue-blue-bg);
    color: var(--tt-fg);
    box-shadow: none;
    min-width: 0;
  }

  .tt-ext-recommend-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-hue-blue-fg);
  }

  .tt-ext-recommend-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ext-recommend-body {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-width: 0;
    gap: 1px;
  }

  .tt-ext-recommend-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-size: 10px;
    font-weight: 600;
    line-height: 13px;
  }

  .tt-ext-recommend-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
  }

  .tt-ext-recommend-file {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-ext-recommend-id {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-hue-cyan-fg);
    font-family: inherit;
  }

  .tt-ext-recommend-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
  }

  .tt-ext-recommend-dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    outline: none;
  }

  .tt-ext-recommend-dismiss:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ext-recommend-dismiss :global(svg) {
    display: block;
    width: 10px;
    height: 10px;
  }

  .tt-ext-filter-row {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    padding: 4px 5px;
    box-sizing: border-box;
    min-width: 0;
  }

  .tt-ext-search {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 1 1 auto;
    min-width: 0;
    height: 20px;
    min-height: 20px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
  }

  .tt-ext-search:focus-within {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-ext-search-icon,
  .tt-ext-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
  }

  .tt-ext-search-icon {
    width: 12px;
    height: 12px;
    pointer-events: none;
  }

  .tt-ext-search-icon :global(svg),
  .tt-ext-clear :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  .tt-ext-input {
    flex: 1 1 auto;
    min-width: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: inherit;
    font-size: 11px;
    line-height: 18px;
    outline: none;
  }

  .tt-ext-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-ext-clear {
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    cursor: pointer;
    outline: none;
  }

  .tt-ext-clear:hover {
    color: var(--tt-fg-bright);
  }

  .tt-ext-tabs {
    flex: 0 0 auto;
    display: flex;
    align-items: stretch;
    gap: 2px;
    height: 20px;
    min-height: 20px;
    padding: 0 4px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg);
  }

  .tt-ext-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 10px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-ext-tab:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ext-tab--active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-ext-tab--active::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    background: var(--tt-cursor-accent);
  }

  .tt-ext-safe,
  .tt-ext-error,
  .tt-ext-status {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 20px;
    padding: 2px 5px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    min-width: 0;
  }

  .tt-ext-safe {
    border-bottom-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-ext-error {
    border-bottom-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-ext-status {
    border-bottom-color: var(--tt-hue-green-stroke);
    background: var(--tt-hue-green-bg);
    color: var(--tt-hue-green-fg);
  }

  .tt-ext-banner-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: inherit;
  }

  .tt-ext-banner-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ext-banner-text {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: break-word;
    word-break: normal;
  }

  .tt-ext-error-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 16px;
    width: 16px;
    height: 16px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    outline: none;
  }

  .tt-ext-error-close:hover {
    background: var(--tt-selection-fill);
  }

  .tt-ext-error-close :global(svg) {
    display: block;
    width: 10px;
    height: 10px;
  }

  .tt-ext-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    box-sizing: border-box;
  }

  .tt-ext-row {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 5px 6px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    border-left: 2px solid transparent;
    border-radius: 0px;
    background: transparent;
    min-width: 0;
  }

  .tt-ext-row--highlight {
    border-left: 2px solid var(--tt-cursor-accent);
    background: var(--tt-selection-fill);
  }

  .tt-ext-row:hover {
    background: var(--tt-bg-hover);
  }

  .tt-ext-row--highlight:hover {
    background: var(--tt-selection-fill);
  }

  .tt-ext-row-top {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    overflow: hidden;
  }

  .tt-ext-row-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px;
    padding-left: 16px;
    min-width: 0;
  }

  .tt-ext-chip-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px;
    padding-left: 16px;
    min-width: 0;
  }

  .tt-ext-dot {
    flex: 0 0 6px;
    width: 6px;
    height: 6px;
    border-radius: var(--tt-radius-dot, 9999px);
    background: var(--tt-fg-disabled);
  }

  .tt-ext-dot.is-active {
    background: var(--tt-hue-green-fg);
  }

  .tt-ext-dot.is-loading {
    background: var(--tt-hue-cyan-fg);
  }

  .tt-ext-dot.is-error {
    background: var(--tt-hue-red-fg);
  }

  .tt-ext-dot.is-disabled,
  .tt-ext-dot.is-installed {
    background: var(--tt-fg-muted);
  }

  .tt-ext-puzzle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-ext-puzzle :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ext-name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-size: 11px;
    font-weight: 600;
    line-height: 15px;
  }

  .tt-ext-badge {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-ext-badge--version {
    border-color: var(--tt-hue-cyan-stroke);
    background: var(--tt-hue-cyan-bg);
    color: var(--tt-hue-cyan-fg);
  }

  .tt-ext-badge--builtin,
  .tt-ext-badge--featured {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-ext-badge--desktop {
    border-color: var(--tt-hue-purple-stroke);
    background: var(--tt-hue-purple-bg);
    color: var(--tt-hue-purple-fg);
    border-radius: 0px;
    box-shadow: none;
  }

  .tt-ext-badge--source {
    border-color: var(--tt-hue-purple-stroke);
    background: var(--tt-hue-purple-bg);
    color: var(--tt-hue-purple-fg);
  }

  .tt-ext-badge--contribute {
    border-color: var(--tt-hue-blue-stroke);
    background: var(--tt-hue-blue-bg);
    color: var(--tt-hue-blue-fg);
  }

  .tt-ext-badge--cap {
    border-color: var(--tt-hue-green-stroke);
    background: var(--tt-hue-green-bg);
    color: var(--tt-hue-green-fg);
  }

  .tt-ext-badge--telemetry {
    color: var(--tt-fg-muted);
  }

  .tt-ext-badge--telemetry.is-slow {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-ext-badge--count {
    border-color: var(--tt-border);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
  }

  .tt-ext-badge--installed {
    border-color: var(--tt-hue-green-stroke);
    background: var(--tt-hue-green-bg);
    color: var(--tt-hue-green-fg);
  }

  .tt-ext-badge--disabled {
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
  }

  .tt-ext-badge--error {
    border-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-ext-desc {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 15px;
  }

  .tt-ext-catalog-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    padding-left: 16px;
    color: var(--tt-fg-muted);
    font-size: 9px;
    line-height: 13px;
  }

  .tt-ext-mono {
    color: var(--tt-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    overflow-wrap: anywhere;
  }

  .tt-ext-plugin-id {
    color: var(--tt-hue-cyan-fg);
  }

  .tt-ext-meta-sep {
    color: var(--tt-fg-disabled);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
  }

  .tt-ext-index-name {
    color: var(--tt-fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-ext-actions {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
  }

  .tt-ext-actions--inline {
    flex: 0 0 auto;
    margin-left: auto;
  }

  .tt-ext-tag {
    display: inline-flex;
    align-items: center;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-ext-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: inherit;
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-ext-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ext-btn:disabled {
    border-color: var(--tt-border);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }

  .tt-ext-btn--primary {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-ext-btn--primary:hover:not(:disabled) {
    background: var(--tt-bg-active);
  }

  .tt-ext-btn--warning {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-ext-btn--danger {
    border-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-ext-btn--danger:hover:not(:disabled) {
    background: var(--tt-hue-red-fill);
  }

  .tt-ext-plugin-error {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    padding: 3px 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-red-stroke);
    border-radius: 0px;
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    overflow-wrap: anywhere;
  }

  .tt-ext-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 76px;
    padding: 12px 8px;
    box-sizing: border-box;
    color: var(--tt-fg-muted);
    font-size: 11px;
    line-height: 16px;
    text-align: center;
  }

  .tt-ext-sources {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 5px;
    box-sizing: border-box;
    min-width: 0;
  }

  .tt-ext-section {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    min-width: 0;
    box-shadow: none;
  }

  .tt-ext-section-title {
    color: var(--tt-fg-muted);
    font-size: 10px;
    font-weight: 600;
    line-height: 14px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .tt-ext-presets {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 3px;
  }

  .tt-ext-preset {
    height: 18px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-ext-preset:hover:not(:disabled) {
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ext-preset:disabled {
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }

  .tt-ext-source-row {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
  }

  .tt-ext-text-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 20px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 10px;
    line-height: 18px;
    outline: none;
  }

  .tt-ext-text-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-ext-text-input:focus {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-ext-mono-input {
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .tt-ext-source-line {
    min-height: 13px;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 13px;
    overflow-wrap: anywhere;
  }

  .tt-ext-index-empty {
    padding: 2px 0;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 13px;
  }

  .tt-ext-index-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .tt-ext-index-row {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    height: 20px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
  }

  .tt-ext-index-row-name {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-ext-index-row-url {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
  }

  .tt-ext-index-row .tt-ext-badge {
    flex: 0 0 auto;
  }

  .tt-ext-safe-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .tt-ext-safe-copy {
    display: flex;
    flex-direction: column;
    gap: 1px;
    flex: 1 1 auto;
    min-width: 0;
  }

  .tt-ext-safe-row-label {
    color: var(--tt-fg-bright);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tt-ext-safe-row-hint {
    color: var(--tt-fg-muted);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tt-ext-tab:focus-visible,
  .tt-ext-error-close:focus-visible,
  .tt-ext-recommend-dismiss:focus-visible,
  .tt-ext-btn:focus-visible,
  .tt-ext-clear:focus-visible,
  .tt-ext-preset:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }
</style>
