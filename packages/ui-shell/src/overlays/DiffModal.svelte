<script lang="ts">
  import {
    computeLineDiff,
    formatUnifiedPatch,
    groupDiffHunks,
    type DiffLine,
  } from '../diff/myers-diff.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    before: string;
    after: string;
    fileName?: string;
    summaryTags?: readonly string[];
    confirmLabel?: string;
    revertLabel?: string;
    cancelLabel?: string;
    embedded?: boolean;
    locale?: string;
    onSave?: () => void;
    onRevert?: () => void;
    onCancel?: () => void;
  }

  let {
    before,
    after,
    fileName,
    summaryTags,
    confirmLabel,
    revertLabel,
    cancelLabel,
    embedded = false,
    locale,
    onSave,
    onRevert,
    onCancel,
  }: Props = $props();

  const isZh = $derived(locale !== undefined && locale.toLowerCase().startsWith('zh'));

  type ViewMode = 'hunks' | 'full';

  type ViewRow =
    | { readonly kind: 'hunk'; readonly header: string }
    | { readonly kind: 'line'; readonly line: DiffLine };

  let viewMode = $state<ViewMode>('hunks');
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const diff = $derived(computeLineDiff(before, after));
  const hunks = $derived(groupDiffHunks(diff, 3));
  const patch = $derived(
    formatUnifiedPatch(before, after, fileName ?? 'document', 3),
  );
  const displayName = $derived(fileName ?? (isZh ? '文档' : 'document'));

  const viewRows = $derived.by((): ViewRow[] => {
    if (diff.equal) return [];
    if (viewMode === 'full') {
      return diff.lines.map((line): ViewRow => ({ kind: 'line', line }));
    }
    const rows: ViewRow[] = [];
    for (const hunk of hunks) {
      rows.push({
        kind: 'hunk',
        header: `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`,
      });
      for (const line of hunk.lines) {
        rows.push({ kind: 'line', line });
      }
    }
    return rows;
  });

  async function copyPatch(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    const clipboard = navigator.clipboard;
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
      return;
    }
    try {
      await clipboard.writeText(patch);
    } catch {
      return;
    }
    copied = true;
    if (copyTimer !== null) {
      clearTimeout(copyTimer);
    }
    copyTimer = setTimeout(() => {
      copied = false;
      copyTimer = null;
    }, 1400);
  }

  $effect(() => {
    return () => {
      if (copyTimer !== null) {
        clearTimeout(copyTimer);
        copyTimer = null;
      }
    };
  });
</script>

<div class={`tt-diff-modal${embedded ? ' tt-diff-modal--embedded' : ''}`}>
  <div class="tt-diff-summary">
    <span class="tt-diff-filename" title={displayName}>{displayName}</span>
    <span class="tt-diff-stat tt-diff-stat--add">+{diff.additions}</span>
    <span class="tt-diff-stat tt-diff-stat--del">-{diff.deletions}</span>
    {#if summaryTags && summaryTags.length > 0}
      <span class="tt-diff-tags">
        {#each summaryTags as tag, tagIndex (tagIndex)}
          <span class="tt-diff-tag">{tag}</span>
        {/each}
      </span>
    {/if}
    <span class="tt-diff-view-toggle" role="group" aria-label={isZh ? '差异视图模式' : 'Diff view mode'}>
      <button
        type="button"
        class={`tt-diff-view-btn${viewMode === 'hunks' ? ' tt-diff-view-btn--active' : ''}`}
        aria-pressed={viewMode === 'hunks'}
        onclick={() => {
          viewMode = 'hunks';
        }}
      >
        {isZh ? '变更块' : 'Hunks'}
      </button>
      <button
        type="button"
        class={`tt-diff-view-btn${viewMode === 'full' ? ' tt-diff-view-btn--active' : ''}`}
        aria-pressed={viewMode === 'full'}
        onclick={() => {
          viewMode = 'full';
        }}
      >
        {isZh ? '全文' : 'Full'}
      </button>
    </span>
  </div>

  {#if diff.equal}
    <div class="tt-diff-empty">{isZh ? '无变更' : 'No changes'}</div>
  {:else}
    <div class="tt-diff-viewer tt-scrollbar" role="region" aria-label={isZh ? '差异内容' : 'Diff'}>
      {#each viewRows as row}
        {#if row.kind === 'hunk'}
          <div class="tt-diff-hunk">{row.header}</div>
        {:else}
          <div class={`tt-diff-row tt-diff-row--${row.line.kind}`}>
            <span class="tt-diff-num tt-diff-num--old">{row.line.oldLine ?? ''}</span>
            <span class="tt-diff-num tt-diff-num--new">{row.line.newLine ?? ''}</span>
            <span class="tt-diff-sign">{row.line.kind === 'add' ? '+' : row.line.kind === 'del' ? '-' : ' '}</span>
            <span class="tt-diff-content">
              {#if row.line.spans}
                {#each row.line.spans as span, spanIndex (spanIndex)}
                  {#if span.changed}
                    <span
                      class={`changed${row.line.kind === 'add' ? ' changed-add' : row.line.kind === 'del' ? ' changed-del' : ''}`}
                    >{span.text}</span>
                  {:else}
                    <span>{span.text}</span>
                  {/if}
                {/each}
              {:else}
                {row.line.text}
              {/if}
            </span>
          </div>
        {/if}
      {/each}
    </div>
  {/if}

  <div class="tt-diff-footer">
    <button
      type="button"
      class="tt-diff-btn"
      onclick={() => {
        void copyPatch();
      }}
    >
      <span class="tt-diff-icon" aria-hidden="true">
        {@html renderIconSvg(copied ? 'check' : 'copy', 12)}
      </span>
      {copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制补丁' : 'Copy Patch')}
    </button>
    <span class="tt-diff-spacer"></span>
    {#if onRevert}
      <button
        type="button"
        class="tt-diff-btn"
        onclick={() => onRevert?.()}
      >
        {revertLabel ?? (isZh ? '还原' : 'Revert')}
      </button>
    {/if}
    <button
      type="button"
      class="tt-diff-btn"
      onclick={() => onCancel?.()}
    >
      {cancelLabel ?? (isZh ? '取消' : 'Cancel')}
    </button>
    <button
      type="button"
      class="tt-diff-btn tt-diff-btn--primary"
      disabled={diff.equal}
      onclick={() => onSave?.()}
    >
      {confirmLabel ?? (isZh ? '保存' : 'Save')}
    </button>
  </div>
</div>

<style>
  .tt-diff-modal {
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    box-shadow: none;
  }

  .tt-diff-modal--embedded {
    border: 0;
  }

  .tt-diff-summary {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 5px 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg);
    font-size: 11px;
    line-height: 16px;
    box-shadow: none;
  }

  .tt-diff-filename {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-weight: 600;
  }

  .tt-diff-stat {
    flex: 0 0 auto;
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-diff-stat--add {
    color: var(--tt-hue-green-fg);
  }

  .tt-diff-stat--del {
    color: var(--tt-hue-red-fg);
  }

  .tt-diff-tags {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }

  .tt-diff-tag {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-diff-view-toggle {
    margin-left: auto;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .tt-diff-view-btn {
    height: 20px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 18px;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-diff-view-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-diff-view-btn--active {
    border-color: var(--tt-border-strong);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-diff-empty {
    padding: 20px 8px;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 18px;
    text-align: center;
    box-shadow: none;
  }

  .tt-diff-viewer {
    flex: 1 1 auto;
    min-height: 120px;
    max-height: 320px;
    overflow: auto;
    padding: 2px 0;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 18px;
    box-shadow: none;
  }

  .tt-diff-hunk {
    padding: 0 8px;
    background: var(--tt-hue-blue-bg);
    color: var(--tt-hue-blue-fg);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 18px;
    white-space: pre;
    box-shadow: none;
  }

  .tt-diff-row {
    display: grid;
    grid-template-columns: 42px 42px 18px minmax(0, 1fr);
    min-width: max-content;
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 18px;
    box-shadow: none;
  }

  .tt-diff-row--add {
    background: var(--tt-hue-green-bg);
  }

  .tt-diff-row--del {
    background: var(--tt-hue-red-bg);
  }

  .tt-diff-num {
    padding: 0 4px;
    box-sizing: border-box;
    border-right: 1px solid var(--tt-border);
    color: var(--tt-fg-muted);
    text-align: right;
    user-select: none;
    white-space: nowrap;
  }

  .tt-diff-sign {
    padding: 0 2px;
    box-sizing: border-box;
    color: var(--tt-fg-muted);
    text-align: center;
    user-select: none;
    white-space: pre;
  }

  .tt-diff-row--add .tt-diff-sign {
    color: var(--tt-hue-green-fg);
  }

  .tt-diff-row--del .tt-diff-sign {
    color: var(--tt-hue-red-fg);
  }

  .tt-diff-content {
    padding: 0 6px;
    white-space: pre;
    color: var(--tt-fg-bright);
  }

  .tt-diff-content .changed {
    border-radius: var(--tt-radius, 0px);
  }

  .tt-diff-content .changed-add {
    background: var(--tt-hue-green-fill);
  }

  .tt-diff-content .changed-del {
    background: var(--tt-hue-red-fill);
  }

  .tt-diff-footer {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg);
    box-shadow: none;
  }

  .tt-diff-spacer {
    flex: 1 1 auto;
  }

  .tt-diff-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    line-height: 20px;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-diff-btn:hover:not(:disabled) {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-diff-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .tt-diff-btn--primary {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-diff-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
  }

  .tt-diff-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }
</style>
