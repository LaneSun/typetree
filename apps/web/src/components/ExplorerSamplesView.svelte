<script lang="ts">
  import {
    isIconName,
    renderIconSvg,
    type FileMenuAction,
    type WorkbenchTabPreset,
  } from '@typetree/ui-shell';

  interface Props {
    presets: readonly WorkbenchTabPreset[];
    fileActions: readonly FileMenuAction[];
    locale?: string;
    onSelectPreset: (presetId: string) => void;
  }

  let { presets, fileActions, locale, onSelectPreset }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  function resolvePresetIcon(preset: WorkbenchTabPreset): string {
    if (preset.icon !== undefined && isIconName(preset.icon)) {
      return preset.icon;
    }
    const haystack =
      `${preset.id} ${preset.label} ${preset.detail ?? ''}`.toLowerCase();
    if (haystack.includes('json') || haystack.includes('object')) {
      return 'brackets';
    }
    if (
      haystack.includes('array') ||
      haystack.includes('table') ||
      haystack.includes('csv')
    ) {
      return 'table';
    }
    if (haystack.includes('code')) return 'code';
    return 'file';
  }

  function resolveActionIcon(action: FileMenuAction): string {
    return isIconName(action.icon) ? action.icon : 'file';
  }
</script>

<div class="tt-es-root tt-scrollbar">
  <div class="tt-es-list">
      <div class="tt-es-subhead">{isEn ? 'SAMPLES' : '示例'}</div>
      {#if presets.length === 0}
        <div class="tt-es-empty">{isEn ? 'No samples' : '暂无示例'}</div>
      {:else}
        {#each presets as preset (preset.id)}
          <button
            type="button"
            class="tt-es-row"
            title={preset.label}
            onclick={() => onSelectPreset(preset.id)}
          >
            <span class="tt-es-icon" aria-hidden="true">
              {@html renderIconSvg(resolvePresetIcon(preset), 12)}
            </span>
            <span class="tt-es-label">{preset.label}</span>
            {#if preset.detail !== undefined && preset.detail.length > 0}
              <span class="tt-es-detail" title={preset.detail}>
                {preset.detail}
              </span>
            {/if}
          </button>
        {/each}
      {/if}

      <div class="tt-es-divider" role="separator"></div>

      <div class="tt-es-subhead">{isEn ? 'ACTIONS' : '文件操作'}</div>
      {#if fileActions.length === 0}
        <div class="tt-es-empty">{isEn ? 'No actions' : '暂无操作'}</div>
      {:else}
        {#each fileActions as action (action.id)}
          <button
            type="button"
            class="tt-es-row"
            disabled={action.disabled === true}
            title={action.label}
            onclick={() => action.onSelect()}
          >
            <span class="tt-es-icon" aria-hidden="true">
              {@html renderIconSvg(resolveActionIcon(action), 12)}
            </span>
            <span class="tt-es-label">{action.label}</span>
            {#if action.shortcut}
              <kbd class="tt-es-kbd">{action.shortcut}</kbd>
            {/if}
          </button>
        {/each}
      {/if}
    </div>
</div>

<style>
  .tt-es-root {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 2px 0;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-es-list {
    display: flex;
    flex-direction: column;
    min-width: 0;
    box-sizing: border-box;
  }

  .tt-es-subhead {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    height: 18px;
    min-height: 18px;
    padding: 0 5px;
    box-sizing: border-box;
    color: var(--tt-fg-muted);
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.06em;
    line-height: 18px;
    text-transform: uppercase;
    white-space: nowrap;
  }

  .tt-es-row {
    display: flex;
    align-items: center;
    gap: 5px;
    width: 100%;
    height: 21px;
    min-height: 21px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg);
    font-family: inherit;
    font-size: 11px;
    line-height: 20px;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-es-row:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-es-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-es-row:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .tt-es-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-es-row:hover:not(:disabled) .tt-es-icon {
    color: currentColor;
  }

  .tt-es-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-es-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-es-detail {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    max-width: 84px;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    overflow: hidden;
    text-overflow: ellipsis;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-es-kbd {
    flex: 0 0 auto;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 20px;
    text-align: right;
    white-space: nowrap;
  }

  .tt-es-divider {
    flex: 0 0 auto;
    height: 0;
    margin: 3px 0;
    border: 0;
    border-top: 1px solid var(--tt-border);
  }

  .tt-es-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 6px 8px;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 16px;
  }
</style>
