<script lang="ts">
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import type {
    InstalledPluginRecord,
    PluginContributesSummary,
    PluginIndexDocument,
    PluginIndexEntry,
  } from '@typetree/plugin-manager';
  import { renderIconSvg } from '@typetree/ui-shell';

  interface Props {
    open: boolean;
    plugins: readonly InstalledPluginRecord[];
    indexes: readonly PluginIndexDocument[];
    safeMode: boolean;
    loading: boolean;
    focusStack?: FocusStack;
    locale?: string;
    onInstallSpec: (spec: string) => Promise<void>;
    onInstallIndexEntry: (indexUrl: string, pluginId: string) => Promise<void>;
    onEnable: (id: string) => Promise<void>;
    onDisable: (id: string) => Promise<void>;
    onReload: (id: string) => Promise<void>;
    onUninstall: (id: string) => Promise<void>;
    onToggleSafeMode: (enabled: boolean) => Promise<void>;
    onAddIndex: (url: string) => Promise<void>;
    onClose: () => void;
  }

  let {
    open,
    plugins,
    indexes,
    safeMode,
    loading,
    focusStack,
    locale,
    onInstallSpec,
    onInstallIndexEntry,
    onEnable,
    onDisable,
    onReload,
    onUninstall,
    onToggleSafeMode,
    onAddIndex,
    onClose,
  }: Props = $props();

  type TabId = 'discover' | 'installed' | 'sources';

  interface CatalogEntry {
    readonly key: string;
    readonly indexUrl: string;
    readonly indexName: string;
    readonly entry: PluginIndexEntry;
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

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  let activeTab = $state<TabId>('discover');
  let searchQuery = $state('');
  let indexUrlInput = $state('');
  let specInput = $state('');
  let actionError = $state<string | null>(null);
  let actionStatus = $state<string | null>(null);
  let busy = $state(false);
  let specInputEl = $state<HTMLInputElement | undefined>();

  const activeCount = $derived(
    plugins.filter((plugin) => plugin.status === 'active').length,
  );
  const totalEntries = $derived(
    indexes.reduce((sum, index) => sum + index.plugins.length, 0),
  );
  const isBusy = $derived(busy || loading);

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
        });
      }
    }
    return entries;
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

  const indexCanAdd = $derived(
    indexUrlInput.trim().length > 0 && !isBusy,
  );
  const specCanInstall = $derived(specInput.trim().length > 0 && !isBusy);

  function statusLabel(status: InstalledPluginRecord['status']): string {
    if (isEn) {
      switch (status) {
        case 'active':
          return 'Active';
        case 'loading':
          return 'Loading';
        case 'error':
          return 'Error';
        case 'disabled':
          return 'Disabled';
        case 'installed':
          return 'Installed';
      }
    }
    switch (status) {
      case 'active':
        return '活跃';
      case 'loading':
        return '加载中';
      case 'error':
        return '错误';
      case 'disabled':
        return '已禁用';
      case 'installed':
        return '已安装';
    }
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
    label: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    if (busy || loading) return;
    busy = true;
    actionError = null;
    actionStatus = null;
    try {
      await fn();
      actionStatus = label;
    } catch (error: unknown) {
      actionError =
        error instanceof Error && error.message.length > 0
          ? error.message
          : String(error);
    } finally {
      busy = false;
    }
  }

  function dismissFeedback(): void {
    actionError = null;
    actionStatus = null;
  }

  function handleAddIndex(): void {
    const url = indexUrlInput.trim();
    if (url.length === 0 || isBusy) return;
    void runAction(
      isEn ? `Added index ${url}` : `已添加索引源 ${url}`,
      async () => {
        await onAddIndex(url);
        indexUrlInput = '';
      },
    );
  }

  function handleInstallSpec(): void {
    const spec = specInput.trim();
    if (spec.length === 0 || isBusy) return;
    void runAction(
      isEn ? `Installed ${spec}` : `已安装 ${spec}`,
      () => onInstallSpec(spec),
    );
  }

  function handleInstallIndex(entry: CatalogEntry): void {
    if (isBusy) return;
    void runAction(
      isEn ? `Installed ${entry.entry.id}` : `已安装 ${entry.entry.id}`,
      () => onInstallIndexEntry(entry.indexUrl, entry.entry.id),
    );
  }

  function handleEnable(plugin: InstalledPluginRecord): void {
    if (isBusy) return;
    void runAction(
      isEn ? `Enabled ${plugin.id}` : `已启用 ${plugin.id}`,
      () => onEnable(plugin.id),
    );
  }

  function handleDisable(plugin: InstalledPluginRecord): void {
    if (isBusy) return;
    void runAction(
      isEn ? `Disabled ${plugin.id}` : `已禁用 ${plugin.id}`,
      () => onDisable(plugin.id),
    );
  }

  function handleReload(plugin: InstalledPluginRecord): void {
    if (isBusy) return;
    void runAction(
      isEn ? `Reloaded ${plugin.id}` : `已重载 ${plugin.id}`,
      () => onReload(plugin.id),
    );
  }

  function handleUninstall(plugin: InstalledPluginRecord): void {
    if (isBusy) return;
    void runAction(
      isEn ? `Uninstalled ${plugin.id}` : `已卸载 ${plugin.id}`,
      () => onUninstall(plugin.id),
    );
  }

  function handleToggleSafeMode(): void {
    if (isBusy) return;
    void runAction(
      safeMode
        ? isEn
          ? 'Safe mode disabled'
          : '已关闭安全模式'
        : isEn
          ? 'Safe mode enabled'
          : '已开启安全模式',
      () => onToggleSafeMode(!safeMode),
    );
  }

  function handleSpecKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleInstallSpec();
    }
  }

  function applyPreset(preset: InstallPreset): void {
    specInput = preset.value;
    queueMicrotask(() => {
      specInputEl?.focus();
    });
  }

  function handleBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) onClose();
  }

  function handleModalKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' && event.key !== 'Esc') {
      event.stopPropagation();
    }
  }

  $effect(() => {
    if (!open) return;
    const stack = focusStack;
    if (stack !== undefined) {
      const dispose = stack.push({
        id: 'web:plugin-manager-modal',
        layer: FocusLayer.Modal,
        onKey(ev: FocusKeyEvent): boolean {
          if (ev.key === 'Escape' || ev.key === 'Esc') {
            onClose();
            return true;
          }
          return false;
        },
        onCancel: () => onClose(),
      });
      return () => {
        dispose();
      };
    }
    if (typeof window === 'undefined') return;
    const handleWindowKey = (ev: KeyboardEvent): void => {
      if (ev.isComposing) return;
      if (ev.key === 'Escape' || ev.key === 'Esc') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleWindowKey);
    return () => {
      window.removeEventListener('keydown', handleWindowKey);
    };
  });
</script>

{#if open}
  <div
    class="tt-pm-backdrop"
    role="presentation"
    onclick={handleBackdropClick}
  >
    <div
      class="tt-pm-modal"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Plugin Manager' : '插件管理器'}
      tabindex="-1"
      onclick={(event) => event.stopPropagation()}
      onkeydown={handleModalKeyDown}
    >
      <header class="tt-pm-header">
        <span class="tt-pm-title-icon" aria-hidden="true">
          {@html renderIconSvg('plug', 13)}
        </span>
        <span class="tt-pm-title">
          {isEn ? 'Plugin Manager' : '插件管理器'}
        </span>
        <span class="tt-pm-count-badge">
          {isEn
            ? `${activeCount} active / ${plugins.length} installed`
            : `${activeCount} 个活跃 / 已安装 ${plugins.length}`}
        </span>
        <span class="tt-pm-spacer"></span>
        <button
          type="button"
          class={['tt-pm-safe', safeMode && 'is-on']}
          aria-pressed={safeMode}
          disabled={isBusy}
          title={isEn ? 'Toggle safe mode' : '切换安全模式'}
          onclick={handleToggleSafeMode}
        >
          <span class="tt-pm-icon-btn" aria-hidden="true">
            {@html renderIconSvg('alert', 11)}
          </span>
          <span>{isEn ? 'Safe Mode' : '安全模式'}</span>
        </button>
        <button
          type="button"
          class="tt-pm-close"
          aria-label={isEn ? 'Close' : '关闭'}
          onclick={onClose}
        >
          {@html renderIconSvg('x', 13)}
        </button>
      </header>

      {#if safeMode}
        <div class="tt-pm-safe-banner" role="status">
          <span class="tt-pm-icon-btn" aria-hidden="true">
            {@html renderIconSvg('alert', 11)}
          </span>
          <span>
            {isEn
              ? 'Safe Mode is active — third-party plugins are paused.'
              : '安全模式已启用 — 第三方插件已暂停加载。'}
          </span>
        </div>
      {/if}

      {#if actionError !== null || actionStatus !== null}
        <div
          class={[
            'tt-pm-feedback',
            actionError !== null && 'is-error',
            actionError === null && actionStatus !== null && 'is-status',
          ]}
          role={actionError !== null ? 'alert' : 'status'}
        >
          <span class="tt-pm-feedback-text">
            {actionError !== null ? actionError : actionStatus}
          </span>
          <button
            type="button"
            class="tt-pm-feedback-close"
            aria-label={isEn ? 'Dismiss message' : '关闭提示'}
            onclick={dismissFeedback}
          >
            {@html renderIconSvg('x', 10)}
          </button>
        </div>
      {/if}

      <div
        class="tt-pm-tabs"
        role="tablist"
        aria-label={isEn ? 'Plugin manager sections' : '插件管理分区'}
      >
        <button
          type="button"
          role="tab"
          class={['tt-pm-tab', activeTab === 'discover' && 'is-active']}
          aria-selected={activeTab === 'discover'}
          onclick={() => {
            activeTab = 'discover';
          }}
        >
          <span>{isEn ? 'Discover' : '发现'}</span>
          <span class="tt-pm-tab-count">{totalEntries}</span>
        </button>
        <button
          type="button"
          role="tab"
          class={['tt-pm-tab', activeTab === 'installed' && 'is-active']}
          aria-selected={activeTab === 'installed'}
          onclick={() => {
            activeTab = 'installed';
          }}
        >
          <span>{isEn ? 'Installed' : '已安装'}</span>
          <span class="tt-pm-tab-count">{plugins.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          class={['tt-pm-tab', activeTab === 'sources' && 'is-active']}
          aria-selected={activeTab === 'sources'}
          onclick={() => {
            activeTab = 'sources';
          }}
        >
          <span>{isEn ? 'Sources' : '安装源'}</span>
        </button>
      </div>

      <div class="tt-pm-body tt-scrollbar">
        {#if activeTab === 'discover'}
          <div class="tt-pm-panel" role="tabpanel">
            <div class="tt-pm-discover-toolbar">
              <div class="tt-pm-search">
                <span class="tt-pm-search-icon" aria-hidden="true">
                  {@html renderIconSvg('search', 11)}
                </span>
                <input
                  type="text"
                  class="tt-pm-search-input"
                  data-tt-text-input="true"
                  bind:value={searchQuery}
                  placeholder={isEn ? 'Search plugin catalog…' : '搜索插件目录…'}
                  aria-label={isEn ? 'Search plugin catalog' : '搜索插件目录'}
                  spellcheck="false"
                  autocomplete="off"
                />
              </div>
              <input
                type="text"
                class="tt-pm-input tt-pm-index-input"
                data-tt-text-input="true"
                bind:value={indexUrlInput}
                placeholder={isEn ? 'Custom index URL…' : '自定义索引 URL…'}
                aria-label={isEn ? 'Plugin index URL' : '插件索引 URL'}
                spellcheck="false"
                autocomplete="off"
                onkeydown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleAddIndex();
                  }
                }}
              />
              <button
                type="button"
                class="tt-pm-btn tt-pm-btn--primary"
                disabled={!indexCanAdd}
                onclick={handleAddIndex}
              >
                {isEn ? '+ Index' : '+ 添加源'}
              </button>
            </div>

            {#if filteredCatalog.length === 0}
              <div class="tt-pm-empty">
                {isEn
                  ? 'No matching plugins in the configured indexes.'
                  : '已配置索引中没有匹配的插件。'}
              </div>
            {:else}
              <div class="tt-pm-catalog">
                {#each filteredCatalog as item (item.key)}
                  <article class="tt-pm-card">
                    <div class="tt-pm-card-head">
                      <div class="tt-pm-card-title-row">
                        <span class="tt-pm-card-name">{item.entry.name}</span>
                        <span class="tt-pm-badge tt-pm-badge--version">
                          v{item.entry.version}
                        </span>
                        {#if item.entry.builtin === true}
                          <span class="tt-pm-badge tt-pm-badge--builtin">
                            {isEn ? 'builtin' : '内置'}
                          </span>
                        {/if}
                        {#if item.entry.featured === true}
                          <span class="tt-pm-badge tt-pm-badge--featured">
                            {isEn ? 'featured' : '精选'}
                          </span>
                        {/if}
                      </div>
                      <div class="tt-pm-card-actions">
                        {#if !installedById.has(item.entry.id)}
                          <button
                            type="button"
                            class="tt-pm-btn tt-pm-btn--primary"
                            disabled={isBusy}
                            onclick={() => handleInstallIndex(item)}
                          >
                            {isEn ? 'Install' : '安装'}
                          </button>
                        {:else if installedById.get(item.entry.id)?.enabled === false}
                          <button
                            type="button"
                            class="tt-pm-btn tt-pm-btn--primary"
                            disabled={isBusy}
                            onclick={() => {
                              const rec = installedById.get(item.entry.id);
                              if (rec !== undefined) handleEnable(rec);
                            }}
                          >
                            {isEn ? 'Enable' : '启用'}
                          </button>
                        {:else}
                          <span class="tt-pm-installed-pill">
                            <span>{isEn ? 'Installed ✓' : '已安装 ✓'}</span>
                          </span>
                        {/if}
                      </div>
                    </div>
                    <div class="tt-pm-card-meta">
                      <code class="tt-pm-mono">{item.entry.id}</code>
                      <span class="tt-pm-meta-sep">·</span>
                      <span class="tt-pm-index-name">{item.indexName}</span>
                    </div>
                    {#if item.entry.description.length > 0}
                      <p class="tt-pm-card-desc">{item.entry.description}</p>
                    {/if}
                    {#if (item.entry.tags ?? []).length > 0 || item.entry.contributes !== undefined}
                      <div class="tt-pm-chip-row">
                        {#each item.entry.tags ?? [] as tag, tagIndex (`${tag}-${tagIndex}`)}
                          <span class="tt-pm-tag">{tag}</span>
                        {/each}
                        {#each contributesBadges(item.entry.contributes) as badge (badge.key)}
                          <span
                            class="tt-pm-badge tt-pm-badge--contribute"
                            title={badge.title}
                          >
                            {badge.label} {badge.count}
                          </span>
                        {/each}
                      </div>
                    {/if}
                  </article>
                {/each}
              </div>
            {/if}
          </div>
        {:else if activeTab === 'installed'}
          <div class="tt-pm-panel" role="tabpanel">
            {#if plugins.length === 0}
              <div class="tt-pm-empty">
                {isEn
                  ? 'No plugins installed yet. Browse Discover or add a source.'
                  : '尚未安装任何插件。可在“发现”中浏览或添加安装源。'}
              </div>
            {:else}
              <div class="tt-pm-installed-list">
                {#each plugins as plugin (plugin.id)}
                  <article class="tt-pm-plugin">
                    <div class="tt-pm-plugin-head">
                      <span
                        class={`tt-pm-status-dot is-${plugin.status}`}
                        title={statusLabel(plugin.status)}
                        aria-label={statusLabel(plugin.status)}
                      ></span>
                      <span class="tt-pm-card-name">
                        {plugin.manifest.name}
                      </span>
                      <span class="tt-pm-badge tt-pm-badge--version">
                        v{plugin.manifest.version}
                      </span>
                      <code class="tt-pm-mono tt-pm-plugin-id">
                        {plugin.id}
                      </code>
                      <span class="tt-pm-badge tt-pm-badge--source">
                        {plugin.source.kind}
                      </span>
                      {#if plugin.activateMs !== undefined}
                        <span
                          class={['tt-pm-badge', 'tt-pm-badge--telemetry', plugin.slowPlugin === true && 'is-slow']}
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
                      <span class="tt-pm-spacer"></span>
                      <div class="tt-pm-card-actions">
                        {#if plugin.enabled}
                          <button
                            type="button"
                            class="tt-pm-btn"
                            disabled={isBusy}
                            onclick={() => handleDisable(plugin)}
                          >
                            {isEn ? 'Disable' : '禁用'}
                          </button>
                        {:else}
                          <button
                            type="button"
                            class="tt-pm-btn"
                            disabled={isBusy}
                            onclick={() => handleEnable(plugin)}
                          >
                            {isEn ? 'Enable' : '启用'}
                          </button>
                        {/if}
                        <button
                          type="button"
                          class="tt-pm-btn"
                          disabled={isBusy}
                          onclick={() => handleReload(plugin)}
                        >
                          {isEn ? 'Reload' : '重载'}
                        </button>
                        <button
                          type="button"
                          class="tt-pm-btn tt-pm-btn--danger"
                          disabled={isBusy}
                          onclick={() => handleUninstall(plugin)}
                        >
                          {isEn ? 'Uninstall' : '卸载'}
                        </button>
                      </div>
                    </div>
                    {#if plugin.manifest.description.length > 0}
                      <div class="tt-pm-plugin-desc">
                        {plugin.manifest.description}
                      </div>
                    {/if}
                    {#if plugin.capabilities !== undefined}
                      <div class="tt-pm-chip-row">
                        <span class="tt-pm-badge tt-pm-badge--cap">
                          {isEn ? 'cmds' : '命令'} {plugin.capabilities.commands}
                        </span>
                        <span class="tt-pm-badge tt-pm-badge--cap">
                          {isEn ? 'panels' : '面板'} {plugin.capabilities.panels}
                        </span>
                        <span class="tt-pm-badge tt-pm-badge--cap">
                          {isEn ? 'codecs' : '编解码'} {plugin.capabilities.codecs}
                        </span>
                        <span class="tt-pm-badge tt-pm-badge--cap">
                          {isEn ? 'status' : '状态'} {plugin.capabilities.statusItems}
                        </span>
                        {#if plugin.capabilities.lenses > 0}
                          <span class="tt-pm-badge tt-pm-badge--cap">
                            {isEn ? 'lenses' : '视图'} {plugin.capabilities.lenses}
                          </span>
                        {/if}
                      </div>
                    {/if}
                    {#if plugin.status === 'error' && plugin.error !== undefined && plugin.error.length > 0}
                      <div class="tt-pm-plugin-error" role="alert">
                        <span class="tt-pm-icon-btn" aria-hidden="true">
                          {@html renderIconSvg('alert', 11)}
                        </span>
                        <span>{plugin.error}</span>
                      </div>
                    {/if}
                  </article>
                {/each}
              </div>
            {/if}
          </div>
        {:else}
          <div class="tt-pm-panel" role="tabpanel">
            <section class="tt-pm-section">
              <div class="tt-pm-section-title">
                {isEn
                  ? 'Install from URL / GitHub / NPM'
                  : '从 URL / GitHub / NPM 安装'}
              </div>
              <div class="tt-pm-presets">
                {#each INSTALL_PRESETS as preset (preset.label)}
                  <button
                    type="button"
                    class="tt-pm-preset"
                    onclick={() => applyPreset(preset)}
                  >
                    {preset.label}
                  </button>
                {/each}
              </div>
              <div class="tt-pm-source-row">
                <input
                  type="text"
                  class="tt-pm-input tt-pm-mono-input"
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
                  class="tt-pm-btn tt-pm-btn--primary"
                  disabled={!specCanInstall}
                  onclick={handleInstallSpec}
                >
                  {isEn ? 'Install' : '安装'}
                </button>
              </div>
              <div
                class={[
                  'tt-pm-source-line',
                  actionError !== null && 'is-error',
                  actionError === null && actionStatus !== null && 'is-status',
                ]}
                aria-live="polite"
              >
                {#if actionError !== null}
                  {actionError}
                {:else if actionStatus !== null}
                  {actionStatus}
                {:else}
                  {isEn
                    ? 'Supports npm:, gh:, https:, and index: specs.'
                    : '支持 npm:、gh:、https:、index: 安装源。'}
                {/if}
              </div>
            </section>

            <section class="tt-pm-section">
              <div class="tt-pm-section-title">
                {isEn ? 'Index Sources' : '插件索引源'}
              </div>
              {#if indexes.length === 0}
                <div class="tt-pm-index-empty">
                  {isEn
                    ? 'No index sources configured yet.'
                    : '尚未配置任何插件索引源。'}
                </div>
              {:else}
                <div class="tt-pm-index-list">
                  {#each indexes as index (index.url)}
                    <div class="tt-pm-index-row">
                      <span class="tt-pm-index-row-name">{index.name}</span>
                      <code class="tt-pm-mono tt-pm-index-row-url" title={index.url}>
                        {index.url}
                      </code>
                      <span class="tt-pm-badge tt-pm-badge--count">
                        {isEn
                          ? `${index.plugins.length} plugins`
                          : `${index.plugins.length} 个插件`}
                      </span>
                    </div>
                  {/each}
                </div>
              {/if}
              <div class="tt-pm-source-row">
                <input
                  type="text"
                  class="tt-pm-input tt-pm-mono-input"
                  data-tt-text-input="true"
                  bind:value={indexUrlInput}
                  placeholder={isEn
                    ? 'https://example.com/index.json'
                    : 'https://example.com/index.json'}
                  aria-label={isEn ? 'Plugin index URL' : '插件索引 URL'}
                  spellcheck="false"
                  autocomplete="off"
                  onkeydown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      handleAddIndex();
                    }
                  }}
                />
                <button
                  type="button"
                  class="tt-pm-btn tt-pm-btn--primary"
                  disabled={!indexCanAdd}
                  onclick={handleAddIndex}
                >
                  {isEn ? '+ Add Index' : '+ 添加索引源'}
                </button>
              </div>
            </section>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .tt-pm-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--tt-z-modal, 960);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    box-sizing: border-box;
    background: var(--tt-backdrop-dim);
  }

  .tt-pm-modal {
    display: flex;
    flex-direction: column;
    width: min(720px, calc(100vw - 24px));
    max-height: 82vh;
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 15px;
  }

  .tt-pm-header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 5px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    min-width: 0;
  }

  .tt-pm-title-icon,
  .tt-pm-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
  }

  .tt-pm-title-icon :global(svg),
  .tt-pm-icon-btn :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
  }

  .tt-pm-icon-btn :global(svg) {
    width: 11px;
    height: 11px;
  }

  .tt-pm-title {
    color: var(--tt-fg-bright);
    font-weight: 600;
    font-size: 12px;
    white-space: nowrap;
  }

  .tt-pm-count-badge {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-pm-spacer {
    flex: 1 1 auto;
    min-width: 0;
  }

  .tt-pm-safe {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 20px;
    padding: 0 7px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-pm-safe:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-pm-safe.is-on {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-pm-safe.is-on .tt-pm-icon-btn {
    color: var(--tt-hue-amber-fg);
  }

  .tt-pm-safe:disabled {
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }

  .tt-pm-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
  }

  .tt-pm-close:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-pm-close :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
  }

  .tt-pm-safe-banner {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 5px;
    min-height: 20px;
    padding: 2px 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-pm-safe-banner .tt-pm-icon-btn {
    color: var(--tt-hue-amber-fg);
  }

  .tt-pm-feedback {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 20px;
    padding: 2px 6px 2px 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-pm-feedback.is-error {
    border-bottom-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-pm-feedback.is-status {
    border-bottom-color: var(--tt-hue-green-stroke);
    background: var(--tt-hue-green-bg);
    color: var(--tt-hue-green-fg);
  }

  .tt-pm-feedback-text {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .tt-pm-feedback-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }

  .tt-pm-feedback-close:hover {
    background: var(--tt-bg-hover);
  }

  .tt-pm-feedback-close :global(svg) {
    display: block;
    width: 10px;
    height: 10px;
  }

  .tt-pm-tabs {
    flex: 0 0 auto;
    display: flex;
    align-items: stretch;
    gap: 2px;
    height: 26px;
    padding: 0 6px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg);
  }

  .tt-pm-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 25px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 14px;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-pm-tab:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-pm-tab.is-active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-pm-tab.is-active::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    background: var(--tt-selection);
  }

  .tt-pm-tab-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 16px;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 12px;
  }

  .tt-pm-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
  }

  .tt-pm-panel {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }

  .tt-pm-discover-toolbar {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }

  .tt-pm-search {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1 1 180px;
    min-width: 0;
    height: 20px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
  }

  .tt-pm-search:focus-within {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-pm-search-icon {
    flex: 0 0 12px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--tt-fg-muted);
  }

  .tt-pm-search-icon :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .tt-pm-search-input {
    border: 0;
    background: transparent;
    padding: 0;
    flex: 1 1 auto;
    min-width: 0;
    height: 18px;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 18px;
    outline: none;
  }

  .tt-pm-search-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-pm-index-input {
    flex: 1 1 180px;
    min-width: 0;
  }

  .tt-pm-input {
    height: 20px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 18px;
    outline: none;
  }

  .tt-pm-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-pm-input:focus {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-pm-mono-input {
    font-family: var(--tt-font-mono);
    font-size: 11px;
  }

  .tt-pm-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    height: 20px;
    padding: 0 7px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 10px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-pm-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-pm-btn:disabled {
    border-color: var(--tt-border);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }

  .tt-pm-btn--primary {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-pm-btn--primary:hover:not(:disabled) {
    background: var(--tt-bg-active);
  }

  .tt-pm-btn--danger {
    border-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-pm-btn--danger:hover:not(:disabled) {
    background: var(--tt-hue-red-fill);
    color: var(--tt-hue-red-fg);
  }

  .tt-pm-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 64px;
    padding: 12px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 16px;
    text-align: center;
  }

  .tt-pm-catalog,
  .tt-pm-installed-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .tt-pm-card,
  .tt-pm-plugin {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 6px 7px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    min-width: 0;
  }

  .tt-pm-card:hover,
  .tt-pm-plugin:hover {
    border-color: var(--tt-border-strong);
  }

  .tt-pm-card-head,
  .tt-pm-plugin-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    min-width: 0;
  }

  .tt-pm-card-title-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }

  .tt-pm-card-name {
    color: var(--tt-fg-bright);
    font-size: 11px;
    font-weight: 600;
    line-height: 15px;
    white-space: nowrap;
  }

  .tt-pm-card-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
  }

  .tt-pm-card-head .tt-pm-card-actions,
  .tt-pm-plugin-head .tt-pm-card-actions {
    margin-left: auto;
  }

  .tt-pm-card-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-pm-mono {
    color: var(--tt-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    overflow-wrap: anywhere;
  }

  .tt-pm-plugin-id {
    color: var(--tt-hue-cyan-fg);
  }

  .tt-pm-meta-sep {
    color: var(--tt-fg-disabled);
    font-family: var(--tt-font-mono);
  }

  .tt-pm-index-name {
    color: var(--tt-fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-pm-card-desc,
  .tt-pm-plugin-desc {
    margin: 0;
    color: var(--tt-fg-muted);
    font-size: 11px;
    line-height: 15px;
    overflow-wrap: anywhere;
  }

  .tt-pm-chip-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 3px;
    min-width: 0;
  }

  .tt-pm-tag {
    display: inline-flex;
    align-items: center;
    height: 15px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 13px;
    white-space: nowrap;
  }

  .tt-pm-badge {
    display: inline-flex;
    align-items: center;
    height: 15px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 13px;
    white-space: nowrap;
  }

  .tt-pm-badge--version {
    border-color: var(--tt-hue-cyan-stroke);
    background: var(--tt-hue-cyan-bg);
    color: var(--tt-hue-cyan-fg);
  }

  .tt-pm-badge--source {
    border-color: var(--tt-hue-purple-stroke);
    background: var(--tt-hue-purple-bg);
    color: var(--tt-hue-purple-fg);
  }

  .tt-pm-badge--contribute {
    border-color: var(--tt-hue-blue-stroke);
    background: var(--tt-hue-blue-bg);
    color: var(--tt-hue-blue-fg);
  }

  .tt-pm-badge--cap {
    border-color: var(--tt-hue-green-stroke);
    background: var(--tt-hue-green-bg);
    color: var(--tt-hue-green-fg);
  }

  .tt-pm-badge--builtin,
  .tt-pm-badge--featured {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-pm-badge--telemetry {
    color: var(--tt-fg-muted);
  }

  .tt-pm-badge--telemetry.is-slow {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-pm-installed-pill {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 20px;
    padding: 0 7px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-green-stroke);
    border-radius: 0px;
    background: var(--tt-hue-green-bg);
    color: var(--tt-hue-green-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 18px;
    white-space: nowrap;
  }

  .tt-pm-status-dot {
    flex: 0 0 6px;
    width: 6px;
    height: 6px;
    border-radius: var(--tt-radius-dot, 9999px);
    background: var(--tt-fg-disabled);
  }

  .tt-pm-status-dot.is-active {
    background: var(--tt-hue-green-fg);
  }

  .tt-pm-status-dot.is-loading {
    background: var(--tt-hue-cyan-fg);
  }

  .tt-pm-status-dot.is-error {
    background: var(--tt-hue-red-fg);
  }

  .tt-pm-status-dot.is-disabled,
  .tt-pm-status-dot.is-installed {
    background: var(--tt-fg-muted);
  }

  .tt-pm-plugin-error {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    padding: 3px 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-red-stroke);
    border-radius: 0px;
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    overflow-wrap: anywhere;
  }

  .tt-pm-plugin-error .tt-pm-icon-btn {
    color: var(--tt-hue-red-fg);
    margin-top: 1px;
  }

  .tt-pm-section {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 7px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    min-width: 0;
  }

  .tt-pm-section-title {
    color: var(--tt-fg-muted);
    font-size: 10px;
    font-weight: 600;
    line-height: 14px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .tt-pm-presets {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }

  .tt-pm-preset {
    height: 18px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-pm-preset:hover {
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-pm-source-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }

  .tt-pm-source-row .tt-pm-input {
    flex: 1 1 auto;
    min-width: 0;
  }

  .tt-pm-source-line {
    min-height: 14px;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    overflow-wrap: anywhere;
  }

  .tt-pm-source-line.is-error {
    color: var(--tt-hue-red-fg);
  }

  .tt-pm-source-line.is-status {
    color: var(--tt-hue-green-fg);
  }

  .tt-pm-index-empty {
    padding: 4px 0;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-pm-index-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .tt-pm-index-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 22px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
  }

  .tt-pm-index-row-name {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-size: 11px;
    line-height: 14px;
  }

  .tt-pm-index-row-url {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
  }

  .tt-pm-index-row .tt-pm-badge {
    flex: 0 0 auto;
  }

  .tt-pm-safe:focus-visible,
  .tt-pm-close:focus-visible,
  .tt-pm-tab:focus-visible,
  .tt-pm-btn:focus-visible,
  .tt-pm-preset:focus-visible,
  .tt-pm-feedback-close:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }
</style>
