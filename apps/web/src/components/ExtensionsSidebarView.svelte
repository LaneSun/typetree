<script lang="ts">
  import { untrack } from 'svelte';
  import type {
    InstalledPluginRecord,
    PluginIndexDocument,
    PluginIndexEntry,
  } from '@typetree/plugin-manager';
  import { renderIconSvg } from '@typetree/ui-shell';

  interface Props {
    plugins: readonly InstalledPluginRecord[];
    indexes: readonly PluginIndexDocument[];
    loading?: boolean;
    safeMode?: boolean;
    locale?: string;
    requestedTab?: 'installed' | 'discover';
    requestedTabNonce?: number;
    onInstallIndexEntry: (indexUrl: string, pluginId: string) => Promise<void>;
    onEnable: (id: string) => Promise<void>;
    onDisable: (id: string) => Promise<void>;
    onUninstall: (id: string) => Promise<void>;
    onOpenManager: () => void;
  }

  let {
    plugins,
    indexes,
    loading = false,
    safeMode = false,
    locale,
    requestedTab,
    requestedTabNonce = 0,
    onInstallIndexEntry,
    onEnable,
    onDisable,
    onUninstall,
    onOpenManager,
  }: Props = $props();

  type TabId = 'installed' | 'discover';

  interface CatalogEntry {
    readonly key: string;
    readonly indexUrl: string;
    readonly indexName: string;
    readonly entry: PluginIndexEntry;
    readonly installed: InstalledPluginRecord | undefined;
  }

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
  let busy = $state(false);
  let actionError = $state<string | null>(null);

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

  function isBuiltinPlugin(plugin: InstalledPluginRecord): boolean {
    return (
      plugin.source.kind === 'index' &&
      plugin.source.indexUrl.startsWith('builtin://')
    );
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

  async function runAction(fn: () => Promise<void>): Promise<void> {
    if (isBusy) return;
    busy = true;
    actionError = null;
    try {
      await fn();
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
    if (isBusy) return;
    void runAction(() => onInstallIndexEntry(item.indexUrl, item.entry.id));
  }

  function handleEnable(plugin: InstalledPluginRecord): void {
    if (isBusy) return;
    void runAction(() => onEnable(plugin.id));
  }

  function handleDisable(plugin: InstalledPluginRecord): void {
    if (isBusy) return;
    void runAction(() => onDisable(plugin.id));
  }

  function handleUninstall(plugin: InstalledPluginRecord): void {
    if (isBusy) return;
    void runAction(() => onUninstall(plugin.id));
  }

  function handleEnableItem(item: CatalogEntry): void {
    const plugin = item.installed;
    if (plugin !== undefined) handleEnable(plugin);
  }

  function handleDisableItem(item: CatalogEntry): void {
    const plugin = item.installed;
    if (plugin !== undefined) handleDisable(plugin);
  }

  function handleUninstallItem(item: CatalogEntry): void {
    const plugin = item.installed;
    if (plugin !== undefined) handleUninstall(plugin);
  }
</script>

<div class="tt-ext">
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
          <article class="tt-ext-row" data-plugin-id={plugin.id}>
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
            </div>
            <div class="tt-ext-row-meta">
              <span class="tt-ext-badge tt-ext-badge--version">
                v{plugin.manifest.version}
              </span>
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
            </div>
            <div
              class="tt-ext-desc"
              title={plugin.manifest.description}
            >{plugin.manifest.description}</div>
            <div class="tt-ext-actions">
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
                  disabled={isBusy}
                  onclick={() => handleEnable(plugin)}
                >
                  {isEn ? 'Enable' : '启用'}
                </button>
              {/if}
              <button
                type="button"
                class="tt-ext-btn tt-ext-btn--danger"
                disabled={isBusy}
                onclick={() => handleUninstall(plugin)}
              >
                {isEn ? 'Uninstall' : '卸载'}
              </button>
            </div>
          </article>
        {/each}
      {/if}
    {:else if filteredCatalog.length === 0}
      <div class="tt-ext-empty">
        <span>
          {isEn
            ? 'No plugins found in configured indexes.'
            : '已配置索引中没有插件。'}
        </span>
      </div>
    {:else}
      {#each filteredCatalog as item (item.key)}
        <article class="tt-ext-row" data-plugin-id={item.entry.id}>
          <div class="tt-ext-row-top">
            <span class="tt-ext-puzzle" aria-hidden="true">
              {@html renderIconSvg('puzzle', 12)}
            </span>
            <span
              class="tt-ext-name"
              title={`${item.entry.name} (${item.entry.id})`}
            >{item.entry.name}</span>
          </div>
          <div class="tt-ext-row-meta">
            <span class="tt-ext-badge tt-ext-badge--version">
              v{item.entry.version}
            </span>
            {#if item.entry.builtin === true}
              <span class="tt-ext-badge tt-ext-badge--builtin">
                {isEn ? 'Built-in' : '内置'}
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
          <div class="tt-ext-desc" title={item.entry.description}>
            {item.entry.description}
          </div>
          <div class="tt-ext-actions">
            {#if item.installed === undefined}
              <button
                type="button"
                class="tt-ext-btn tt-ext-btn--primary"
                disabled={isBusy}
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
                disabled={isBusy}
                onclick={() => handleEnableItem(item)}
              >
                {isEn ? 'Enable' : '启用'}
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
        </article>
      {/each}
    {/if}
  </div>

  <div class="tt-ext-footer">
    <button
      type="button"
      class="tt-ext-footer-btn"
      onclick={onOpenManager}
    >
      <span class="tt-ext-footer-icon" aria-hidden="true">
        {@html renderIconSvg('plug', 12)}
      </span>
      <span class="tt-ext-footer-text">
        {isEn ? 'Manage Plugin Sources…' : '管理插件源…'}
      </span>
    </button>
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
  .tt-ext-error {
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
    border-radius: 0px;
    background: transparent;
    min-width: 0;
  }

  .tt-ext-row:hover {
    background: var(--tt-bg-hover);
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

  .tt-ext-badge--builtin {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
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

  .tt-ext-actions {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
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

  .tt-ext-btn--danger {
    border-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-ext-btn--danger:hover:not(:disabled) {
    background: var(--tt-hue-red-fill);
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

  .tt-ext-footer {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    height: 24px;
    min-height: 24px;
    padding: 0 4px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg);
  }

  .tt-ext-footer-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    min-width: 0;
    height: 20px;
    margin: 0;
    padding: 0 2px;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 10px;
    line-height: 18px;
    text-align: left;
    cursor: pointer;
    outline: none;
  }

  .tt-ext-footer-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ext-footer-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: currentColor;
  }

  .tt-ext-footer-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ext-footer-text {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-ext-tab:focus-visible,
  .tt-ext-error-close:focus-visible,
  .tt-ext-btn:focus-visible,
  .tt-ext-footer-btn:focus-visible,
  .tt-ext-clear:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }
</style>
