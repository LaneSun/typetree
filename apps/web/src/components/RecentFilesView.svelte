<script lang="ts">
  import { renderIconSvg } from '@typetree/ui-shell';
  import type { RecentFileEntry } from '../workspace/index.js';

  interface Props {
    entries: readonly RecentFileEntry[];
    locale?: string;
    onOpenRecent: (id: string) => void;
    onRemoveRecent: (id: string) => void;
    onClearRecent: () => void;
  }

  let {
    entries,
    locale,
    onOpenRecent,
    onRemoveRecent,
    onClearRecent,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  function formatBytes(byteSize: number): string {
    if (!Number.isFinite(byteSize) || byteSize < 0) return '0 B';
    if (byteSize < 1024) return `${Math.round(byteSize)} B`;
    if (byteSize < 1024 * 1024) return `${(byteSize / 1024).toFixed(1)} KB`;
    return `${(byteSize / (1024 * 1024)).toFixed(1)} MB`;
  }

  function handleRowKeyDown(event: KeyboardEvent, id: string): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpenRecent(id);
    }
  }
</script>

<div class="tt-rf-root">
  <div class="tt-rf-list tt-scrollbar">
    {#if entries.length === 0}
      <div class="tt-rf-empty">
        {isEn ? 'No recent files' : '暂无最近文件'}
      </div>
    {:else}
      {#each entries as entry (entry.id)}
        <div
          class="tt-rf-row"
          role="button"
          tabindex="0"
          title={`${entry.fileName} · ${formatBytes(entry.byteSize)}`}
          onclick={() => onOpenRecent(entry.id)}
          onkeydown={(event) => handleRowKeyDown(event, entry.id)}
        >
          <span class="tt-rf-badge">{entry.formatLabel}</span>
          <span
            class="tt-rf-name"
            title={`${entry.fileName} · ${formatBytes(entry.byteSize)}`}
          >
            {entry.fileName}
          </span>
          <button
            type="button"
            class="tt-rf-remove"
            aria-label={isEn
              ? `Remove ${entry.fileName} from recent files`
              : `从最近文件中移除 ${entry.fileName}`}
            title={isEn ? 'Remove from recent files' : '从最近文件中移除'}
            onclick={(event) => {
              event.stopPropagation();
              onRemoveRecent(entry.id);
            }}
            onkeydown={(event) => event.stopPropagation()}
          >
            {@html renderIconSvg('x', 11)}
          </button>
        </div>
      {/each}
    {/if}
  </div>

  {#if entries.length > 0}
    <button type="button" class="tt-rf-footer" onclick={onClearRecent}>
      {isEn ? 'Clear Recent' : '清空最近文件'}
    </button>
  {/if}
</div>

<style>
  .tt-rf-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-rf-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .tt-rf-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px 8px;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 16px;
    text-align: center;
  }

  .tt-rf-row {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 21px;
    min-height: 21px;
    padding: 0 4px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: transparent;
    color: var(--tt-fg);
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    user-select: none;
  }

  .tt-rf-row:last-child {
    border-bottom: 0;
  }

  .tt-rf-row:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-rf-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-rf-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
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

  .tt-rf-name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-rf-remove {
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
    color: var(--tt-fg-muted);
    cursor: pointer;
    opacity: 0;
    outline: none;
    box-shadow: none;
  }

  .tt-rf-row:hover .tt-rf-remove,
  .tt-rf-row:focus-within .tt-rf-remove,
  .tt-rf-row:focus-visible .tt-rf-remove {
    opacity: 1;
  }

  .tt-rf-remove:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-rf-remove:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-rf-remove :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .tt-rf-footer {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    width: 100%;
    height: 21px;
    min-height: 21px;
    margin: 0;
    padding: 0 8px;
    box-sizing: border-box;
    border: 0;
    border-top: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 11px;
    line-height: 20px;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-rf-footer:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-rf-footer:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }
</style>
