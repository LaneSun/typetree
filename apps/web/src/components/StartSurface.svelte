<script lang="ts">
  import type { IconName } from '@typetree/ui-shell';
  import { renderIconSvg } from '@typetree/ui-shell';
  import type { RecentFileEntry } from '../workspace/index.js';
  import { formatShortcutForPlatform } from '../workspace/shortcuts-catalog.js';
  import { appLogoUrl } from '../assets/app-logo.js';

  interface Props {
    recentFiles: readonly RecentFileEntry[];
    locale?: string;
    supportedExtensions?: readonly string[];
    isMac?: boolean;
    onNewDocument: () => void;
    onOpenFile: () => void;
    onNewFromClipboard: () => void;
    onOpenRecentFile: (id: string) => void;
    onRemoveRecentFile: (id: string) => void;
    onClearRecentFiles: () => void;
    onOpenExtensions: () => void;
  }

  let {
    recentFiles,
    locale,
    supportedExtensions = [],
    isMac,
    onNewDocument,
    onOpenFile,
    onNewFromClipboard,
    onOpenRecentFile,
    onRemoveRecentFile,
    onClearRecentFiles,
    onOpenExtensions,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  const normalizedExtensions = $derived.by((): readonly string[] => {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const raw of supportedExtensions) {
      const ext = String(raw).trim().toLowerCase();
      if (ext.length === 0) continue;
      const withDot = ext.startsWith('.') ? ext : `.${ext}`;
      if (seen.has(withDot)) continue;
      seen.add(withDot);
      result.push(withDot);
    }
    return result;
  });

  const dropHintText = $derived.by((): string => {
    const extensions = normalizedExtensions;
    if (extensions.length === 0) {
      return isEn
        ? 'Drop files anywhere — or click to browse'
        : '拖拽文件到窗口任意位置，或点击选择文件';
    }
    const first = extensions[0] ?? '';
    const second = extensions[1] ?? '';
    const last = extensions[extensions.length - 1] ?? '';
    let listed: string;
    if (extensions.length === 1) {
      listed = first;
    } else if (extensions.length === 2) {
      listed = isEn ? `${first} or ${second}` : `${first} 或 ${second}`;
    } else {
      const head = extensions.slice(0, -1).join(isEn ? ', ' : '、');
      listed = isEn ? `${head}, or ${last}` : `${head} 或 ${last}`;
    }
    return isEn
      ? `Drop ${listed} files anywhere — or click to browse`
      : `拖拽 ${listed} 文件到窗口任意位置，或点击选择文件`;
  });

  const newDocumentShortcut = $derived(
    formatShortcutForPlatform('Ctrl+Alt+N', isMac),
  );
  const openFileShortcut = $derived(
    formatShortcutForPlatform('Ctrl+O', isMac),
  );
  const newFromClipboardShortcut = $derived(
    formatShortcutForPlatform('Ctrl+Shift+V', isMac),
  );

  function formatBytes(byteSize: number): string {
    if (!Number.isFinite(byteSize) || byteSize < 0) return '0 B';
    if (byteSize < 1024) return `${Math.round(byteSize)} B`;
    if (byteSize < 1024 * 1024) return `${(byteSize / 1024).toFixed(1)} KB`;
    return `${(byteSize / (1024 * 1024)).toFixed(1)} MB`;
  }

  function handleRecentKeyDown(event: KeyboardEvent, id: string): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpenRecentFile(id);
    }
  }

  function icon(name: IconName, size: number): string {
    return renderIconSvg(name, size);
  }
</script>

<div class="tt-ss-root tt-scrollbar">
  <div class="tt-ss-column">
    <header class="tt-ss-header">
      <img
        class="tt-ss-logo"
        src={appLogoUrl}
        alt="TypeTree"
        draggable="false"
      />
      <div class="tt-ss-heading">
        <h1 class="tt-ss-title">TypeTree</h1>
        <p class="tt-ss-subtitle">
          {isEn ? 'Structured Data Workbench' : '结构化数据工作台'}
        </p>
      </div>
    </header>

    <div
      class="tt-ss-actions"
      role="group"
      aria-label={isEn ? 'Start actions' : '开始操作'}
    >
      <button type="button" class="tt-ss-action" onclick={onNewDocument}>
        <span class="tt-ss-action-icon" aria-hidden="true">
          {@html icon('file-plus', 13)}
        </span>
        <span class="tt-ss-action-label">
          {isEn ? 'New JSON Document' : '新建 JSON 文档'}
        </span>
        <kbd class="tt-ss-kbd">{newDocumentShortcut}</kbd>
      </button>

      <button type="button" class="tt-ss-action" onclick={onOpenFile}>
        <span class="tt-ss-action-icon" aria-hidden="true">
          {@html icon('folder-open', 13)}
        </span>
        <span class="tt-ss-action-label">
          {isEn ? 'Open File…' : '打开文件…'}
        </span>
        <kbd class="tt-ss-kbd">{openFileShortcut}</kbd>
      </button>

      <button type="button" class="tt-ss-action" onclick={onNewFromClipboard}>
        <span class="tt-ss-action-icon" aria-hidden="true">
          {@html icon('clipboard-paste', 13)}
        </span>
        <span class="tt-ss-action-label">
          {isEn ? 'New from Clipboard' : '从剪贴板新建'}
        </span>
        <kbd class="tt-ss-kbd">{newFromClipboardShortcut}</kbd>
      </button>
    </div>

    <button
      type="button"
      class="tt-ss-drop-hint"
      onclick={onOpenFile}
    >
      <span class="tt-ss-drop-icon" aria-hidden="true">
        {@html icon('upload', 12)}
      </span>
      <span>{dropHintText}</span>
    </button>

    {#if recentFiles.length > 0}
      <section class="tt-ss-recent">
        <div class="tt-ss-recent-head">
          <span class="tt-ss-recent-title">
            {isEn ? 'Recent Files' : '最近文件'}
          </span>
          <span class="tt-ss-recent-count">{recentFiles.length}</span>
          <button
            type="button"
            class="tt-ss-clear"
            onclick={onClearRecentFiles}
          >
            {isEn ? 'Clear' : '清空'}
          </button>
        </div>

        <div class="tt-ss-recent-list tt-scrollbar">
          {#each recentFiles as entry (entry.id)}
            <div
              class="tt-ss-recent-row"
              role="button"
              tabindex="0"
              title={entry.fileName}
              onclick={() => onOpenRecentFile(entry.id)}
              onkeydown={(event) => handleRecentKeyDown(event, entry.id)}
            >
              <span class="tt-ss-format">{entry.formatLabel}</span>
              <span class="tt-ss-file-name" title={entry.fileName}>
                {entry.fileName}
              </span>
              <span class="tt-ss-size">{formatBytes(entry.byteSize)}</span>
              <button
                type="button"
                class="tt-ss-remove"
                aria-label={isEn
                  ? `Remove ${entry.fileName} from recent files`
                  : `从最近文件中移除 ${entry.fileName}`}
                title={isEn ? 'Remove from recent files' : '从最近文件中移除'}
                onclick={(event) => {
                  event.stopPropagation();
                  onRemoveRecentFile(entry.id);
                }}
                onkeydown={(event) => event.stopPropagation()}
              >
                {@html icon('x', 11)}
              </button>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    <footer class="tt-ss-footer">
      <button
        type="button"
        class="tt-ss-footer-link"
        onclick={onOpenExtensions}
      >
        {isEn ? 'Manage Extensions →' : '浏览格式与功能扩展 →'}
      </button>
    </footer>
  </div>
</div>

<style>
  .tt-ss-root {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    box-sizing: border-box;
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-ss-column {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: 100%;
    max-width: 520px;
    margin: auto;
    padding: 28px 20px 24px;
    box-sizing: border-box;
  }

  .tt-ss-header {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .tt-ss-logo {
    display: block;
    flex: 0 0 36px;
    width: 36px;
    height: 36px;
    object-fit: contain;
    user-select: none;
    pointer-events: none;
  }

  .tt-ss-heading {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .tt-ss-title {
    margin: 0;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 15px;
    font-weight: 600;
    line-height: 18px;
    letter-spacing: 0.01em;
  }

  .tt-ss-subtitle {
    margin: 0;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tt-ss-actions {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .tt-ss-action {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 34px;
    min-height: 34px;
    margin: 0;
    padding: 0 10px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: inherit;
    font-size: 11px;
    line-height: 16px;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-ss-action:hover {
    background: var(--tt-bg-hover);
    border-color: var(--tt-border-strong);
    color: var(--tt-fg-bright);
  }

  .tt-ss-action:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ss-action-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 14px;
    height: 14px;
    color: var(--tt-fg-muted);
  }

  .tt-ss-action:hover .tt-ss-action-icon {
    color: var(--tt-cursor-accent);
  }

  .tt-ss-action-icon :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
  }

  .tt-ss-action-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tt-ss-kbd {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-ss-drop-hint {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    margin: 0;
    padding: 7px 10px;
    box-sizing: border-box;
    border: 1px dashed var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 10px;
    line-height: 14px;
    text-align: left;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-ss-drop-hint:hover {
    border-color: var(--tt-selection, var(--tt-cursor-accent));
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ss-drop-hint:hover .tt-ss-drop-icon {
    color: var(--tt-cursor-accent);
  }

  .tt-ss-drop-hint:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ss-drop-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
  }

  .tt-ss-drop-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ss-recent {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .tt-ss-recent-head {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 18px;
    min-width: 0;
  }

  .tt-ss-recent-title {
    color: var(--tt-fg-muted);
    font-size: 9px;
    font-weight: 600;
    line-height: 18px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }

  .tt-ss-recent-count {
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
    font-variant-numeric: tabular-nums;
  }

  .tt-ss-clear {
    margin: 0 0 0 auto;
    padding: 0 4px;
    height: 18px;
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
    box-shadow: none;
  }

  .tt-ss-clear:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ss-clear:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ss-recent-list {
    max-height: 200px;
    overflow-y: auto;
    overflow-x: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    box-shadow: none;
  }

  .tt-ss-recent-row {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    min-height: 24px;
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

  .tt-ss-recent-row:last-child {
    border-bottom: 0;
  }

  .tt-ss-recent-row:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ss-recent-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ss-format {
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

  .tt-ss-file-name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-ss-size {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 14px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .tt-ss-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 18px;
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
    box-shadow: none;
  }

  .tt-ss-remove:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-ss-remove:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ss-remove :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .tt-ss-footer {
    border-top: 1px solid var(--tt-border);
    padding-top: 10px;
    box-sizing: border-box;
  }

  .tt-ss-footer-link {
    display: inline-block;
    max-width: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 10px;
    line-height: 14px;
    text-align: left;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-ss-footer-link:hover {
    color: var(--tt-fg-bright);
    text-decoration: underline;
  }

  .tt-ss-footer-link:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: 1px;
  }
</style>
