<script module lang="ts">
  export interface TableColumnOption {
    readonly key: string;
    readonly title: string;
    readonly hidden: boolean;
    readonly width?: number;
  }
  export type TableExportFormat = 'csv' | 'tsv' | 'markdown' | 'json';
  export interface TableToolbarSort {
    readonly colKey: string;
    readonly dir: 'asc' | 'desc';
  }
</script>

<script lang="ts">
  import { FocusStack } from '@typetree/core';
  import {
    createOverlayPortalManager,
    openComboboxPopover,
    renderIconSvg,
    type ComboboxOption,
    type IconName,
    type OverlayPortalManager,
    type PortalHandle,
  } from '@typetree/ui-shell';

  interface Props {
    tableLabel: string;
    visibleRows: number;
    totalRows: number;
    filterQuery: string;
    sort?: { readonly colKey: string; readonly dir: 'asc' | 'desc' } | null;
    columns: readonly TableColumnOption[];
    showSummaryRow: boolean;
    portal?: OverlayPortalManager;
    locale?: string;
    onFilterChange: (query: string) => void;
    onAddRow: () => void;
    onToggleColumnHidden: (colKey: string) => void;
    onMoveColumn: (colKey: string, dir: -1 | 1) => void;
    onResetColumnWidths: () => void;
    onCommitSort?: () => void;
    onClearSort?: () => void;
    onToggleSummaryRow: () => void;
    onExport: (format: 'csv' | 'tsv' | 'markdown' | 'json') => void;
  }

  let {
    tableLabel,
    visibleRows,
    totalRows,
    filterQuery,
    sort = null,
    columns,
    showSummaryRow,
    portal,
    locale,
    onFilterChange,
    onAddRow,
    onToggleColumnHidden,
    onMoveColumn,
    onResetColumnWidths,
    onCommitSort,
    onClearSort,
    onToggleSummaryRow,
    onExport,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));
  const hiddenCount = $derived(
    columns.reduce((count, col) => count + (col.hidden ? 1 : 0), 0),
  );
  const visibleColumnCount = $derived(columns.length - hiddenCount);
  const isFiltered = $derived(visibleRows < totalRows);

  let colsOpen = $state(false);
  let colsBtnEl = $state<HTMLButtonElement | null>(null);
  let colsPopEl = $state<HTMLDivElement | null>(null);
  let colsPortalPanel = $state<HTMLElement | null>(null);
  let exportOpen = $state(false);
  let exportBtnEl = $state<HTMLButtonElement | null>(null);

  let colsHandle: PortalHandle | null = null;
  let exportHandle: PortalHandle | null = null;
  let lazyPortal: OverlayPortalManager | null = null;
  let unmounted = false;

  function onFilterKeydown(ev: KeyboardEvent): void {
    ev.stopPropagation();
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      ev.preventDefault();
      const input = ev.currentTarget as HTMLInputElement;
      if (input.value.length > 0) {
        input.value = '';
        onFilterChange('');
      } else {
        input.blur();
      }
    }
  }

  function onFilterInput(ev: Event): void {
    const input = ev.currentTarget as HTMLInputElement;
    onFilterChange(input.value);
  }

  function ensurePortal(): OverlayPortalManager {
    if (portal !== undefined) return portal;
    if (lazyPortal === null) {
      lazyPortal = createOverlayPortalManager(new FocusStack());
    }
    return lazyPortal;
  }

  function makeColsIcon(
    doc: Document,
    name: IconName,
    size: number,
  ): HTMLSpanElement {
    const span = doc.createElement('span');
    span.className = 'tt-tbl-cols-icon';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = renderIconSvg(name, size);
    return span;
  }

  function renderColsPanel(panelEl: HTMLElement): void {
    const doc = panelEl.ownerDocument;
    const cols = columns;
    const en = isEn;
    const hidden = cols.reduce((count, col) => count + (col.hidden ? 1 : 0), 0);
    const visible = cols.length - hidden;

    panelEl.replaceChildren();
    panelEl.classList.add('tt-tbl-cols-pop');
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-label', en ? 'Columns' : '列');

    const head = doc.createElement('div');
    head.className = 'tt-tbl-cols-head';

    const title = doc.createElement('span');
    title.className = 'tt-tbl-cols-title';
    title.textContent = en
      ? `Columns (${visible}/${cols.length})`
      : `列 (${visible}/${cols.length})`;
    head.appendChild(title);

    const reset = doc.createElement('button');
    reset.type = 'button';
    reset.className = 'tt-tbl-cols-reset';
    reset.textContent = en ? 'Reset widths' : '重置列宽';
    reset.addEventListener('click', () => onResetColumnWidths());
    head.appendChild(reset);
    panelEl.appendChild(head);

    const list = doc.createElement('div');
    list.className = 'tt-tbl-cols-list tt-scrollbar';

    cols.forEach((col, index) => {
      const row = doc.createElement('div');
      row.className = 'tt-tbl-col-row';

      const toggle = doc.createElement('button');
      toggle.type = 'button';
      toggle.className = `tt-tbl-col-toggle${col.hidden ? ' tt-tbl-col-toggle--hidden' : ''}`;
      toggle.setAttribute('role', 'checkbox');
      toggle.setAttribute('aria-checked', col.hidden ? 'false' : 'true');
      toggle.setAttribute('title', col.title);
      toggle.setAttribute(
        'aria-label',
        `${en ? 'Toggle column' : '切换列'} ${col.title}`,
      );
      toggle.appendChild(makeColsIcon(doc, 'eye', 11));
      toggle.addEventListener('click', () => onToggleColumnHidden(col.key));
      row.appendChild(toggle);

      const label = doc.createElement('span');
      label.className = 'tt-tbl-col-title';
      label.textContent = col.title;
      label.setAttribute('title', col.title);
      row.appendChild(label);

      if (col.width !== undefined) {
        const width = doc.createElement('span');
        width.className = 'tt-tbl-col-width';
        width.textContent = `${col.width}px`;
        row.appendChild(width);
      }

      const up = doc.createElement('button');
      up.type = 'button';
      up.className = 'tt-tbl-col-move';
      up.textContent = '↑';
      up.disabled = index === 0;
      up.setAttribute(
        'aria-label',
        `${en ? 'Move up' : '上移'} ${col.title}`,
      );
      up.setAttribute('title', en ? 'Move up' : '上移');
      up.addEventListener('click', () => onMoveColumn(col.key, -1));
      row.appendChild(up);

      const down = doc.createElement('button');
      down.type = 'button';
      down.className = 'tt-tbl-col-move';
      down.textContent = '↓';
      down.disabled = index === cols.length - 1;
      down.setAttribute(
        'aria-label',
        `${en ? 'Move down' : '下移'} ${col.title}`,
      );
      down.setAttribute('title', en ? 'Move down' : '下移');
      down.addEventListener('click', () => onMoveColumn(col.key, 1));
      row.appendChild(down);

      list.appendChild(row);
    });

    panelEl.appendChild(list);
  }

  function toggleColsPopover(): void {
    if (colsOpen) {
      if (colsHandle !== null) {
        const handle = colsHandle;
        colsHandle = null;
        handle.close('programmatic');
      }
      colsOpen = false;
      return;
    }
    const btn = colsBtnEl;
    if (btn === null) return;
    colsOpen = true;
    if (portal !== undefined) {
      colsHandle = portal.open({
        id: 'tt-table-cols-popover',
        anchor: { kind: 'dom', el: btn },
        preferredPlacement: 'bottom-end',
        minWidth: 220,
        maxWidth: 280,
        maxHeight: 280,
        outsideClick: 'swallow',
        restoreFocusEl: btn,
        onClose: () => {
          colsHandle = null;
          if (!unmounted) {
            colsPortalPanel = null;
            colsOpen = false;
          }
        },
        render: (panelEl) => {
          if (!unmounted) colsPortalPanel = panelEl;
          renderColsPanel(panelEl);
          return () => {
            if (!unmounted && colsPortalPanel === panelEl) {
              colsPortalPanel = null;
            }
          };
        },
      });
    }
  }

  function toggleExportPopover(): void {
    if (exportHandle !== null && exportHandle.isOpen) {
      const handle = exportHandle;
      exportHandle = null;
      handle.close('programmatic');
      exportOpen = false;
      return;
    }
    const btn = exportBtnEl;
    if (btn === null) return;
    const manager = ensurePortal();
    const options: ComboboxOption<TableExportFormat>[] = [
      {
        id: 'csv',
        value: 'csv',
        label: 'CSV (.csv)',
        detail: 'RFC 4180',
        icon: 'table',
      },
      {
        id: 'tsv',
        value: 'tsv',
        label: 'TSV (.tsv)',
        detail: isEn ? 'Tab-separated' : '制表符分隔',
        icon: 'table',
      },
      {
        id: 'markdown',
        value: 'markdown',
        label: 'Markdown (.md)',
        detail: isEn ? 'GFM Table' : 'GFM 表格',
        icon: 'code',
      },
      {
        id: 'json',
        value: 'json',
        label: 'JSON (.json)',
        detail: isEn ? 'Array of objects' : '对象数组',
        icon: 'brackets',
      },
    ];
    exportOpen = true;
    exportHandle = openComboboxPopover<TableExportFormat>(manager, {
      id: 'tt-table-export-popover',
      anchor: { kind: 'dom', el: btn },
      options,
      searchable: false,
      preferredPlacement: 'bottom-end',
      minWidth: 168,
      maxWidth: 240,
      maxHeight: 220,
      restoreFocusEl: btn,
      outsideClick: 'swallow',
      onSelect: (option) => {
        exportHandle = null;
        if (!unmounted) exportOpen = false;
        onExport(option.value);
      },
      onCancel: () => {
        exportHandle = null;
        if (!unmounted) exportOpen = false;
      },
    });
  }

  // Keep portal-rendered column panel in sync with reactive prop changes.
  $effect(() => {
    if (!colsOpen || colsPortalPanel === null) return;
    // Explicitly track the reactive inputs that affect the panel contents.
    void columns;
    void isEn;
    renderColsPanel(colsPortalPanel);
  });

  // Local (non-portal) popover outside-click + Escape handling.
  $effect(() => {
    if (portal !== undefined || !colsOpen) return;
    const doc =
      colsPopEl?.ownerDocument ??
      (typeof document !== 'undefined' ? document : null);
    if (doc === null) return;
    const onPointerDown = (ev: PointerEvent): void => {
      const target = ev.target;
      if (typeof Node !== 'undefined' && target instanceof Node) {
        if (colsBtnEl?.contains(target) === true) return;
        if (colsPopEl?.contains(target) === true) return;
      }
      colsOpen = false;
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' || ev.key === 'Esc') {
        colsOpen = false;
      }
    };
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
    };
  });

  // Cleanup on unmount.
  $effect(() => {
    return () => {
      unmounted = true;
      if (colsHandle !== null) {
        const handle = colsHandle;
        colsHandle = null;
        handle.dispose();
      }
      if (exportHandle !== null) {
        const handle = exportHandle;
        exportHandle = null;
        handle.dispose();
      }
      if (lazyPortal !== null) {
        const manager = lazyPortal;
        lazyPortal = null;
        manager.dispose();
      }
    };
  });
</script>

{#snippet colsContent()}
  <div class="tt-tbl-cols-head">
    <span class="tt-tbl-cols-title">
      {isEn
        ? `Columns (${visibleColumnCount}/${columns.length})`
        : `列 (${visibleColumnCount}/${columns.length})`}
    </span>
    <button
      type="button"
      class="tt-tbl-cols-reset"
      onclick={onResetColumnWidths}
    >{isEn ? 'Reset widths' : '重置列宽'}</button>
  </div>
  <div class="tt-tbl-cols-list tt-scrollbar">
    {#each columns as col, index (col.key)}
      <div class="tt-tbl-col-row">
        <button
          type="button"
          class={`tt-tbl-col-toggle${col.hidden ? ' tt-tbl-col-toggle--hidden' : ''}`}
          role="checkbox"
          aria-checked={!col.hidden}
          aria-label={`${isEn ? 'Toggle column' : '切换列'} ${col.title}`}
          title={col.title}
          onclick={() => onToggleColumnHidden(col.key)}
        >
          <span class="tt-tbl-cols-icon" aria-hidden="true">
            {@html renderIconSvg('eye', 11)}
          </span>
        </button>
        <span class="tt-tbl-col-title" title={col.title}>{col.title}</span>
        {#if col.width !== undefined}
          <span class="tt-tbl-col-width">{col.width}px</span>
        {/if}
        <button
          type="button"
          class="tt-tbl-col-move"
          disabled={index === 0}
          aria-label={`${isEn ? 'Move up' : '上移'} ${col.title}`}
          title={isEn ? 'Move up' : '上移'}
          onclick={() => onMoveColumn(col.key, -1)}
        >↑</button>
        <button
          type="button"
          class="tt-tbl-col-move"
          disabled={index === columns.length - 1}
          aria-label={`${isEn ? 'Move down' : '下移'} ${col.title}`}
          title={isEn ? 'Move down' : '下移'}
          onclick={() => onMoveColumn(col.key, 1)}
        >↓</button>
      </div>
    {/each}
  </div>
{/snippet}

<div class="tt-toolbar" role="toolbar" aria-label={tableLabel}>
  <div class="tt-toolbar-left">
    <span class="tt-toolbar-icon" aria-hidden="true">
      {@html renderIconSvg('table', 12)}
    </span>
    <span class="tt-toolbar-label" title={tableLabel}>{tableLabel}</span>
    <span
      class={`tt-toolbar-count${isFiltered ? ' tt-toolbar-count--filtered' : ''}`}
      title={`${visibleRows} / ${totalRows}`}
    >{visibleRows}/{totalRows}</span>
    <span class="tt-toolbar-filter">
      <span class="tt-toolbar-filter-icon" aria-hidden="true">
        {@html renderIconSvg('search', 10)}
      </span>
      <input
        type="text"
        class="tt-toolbar-filter-input"
        data-tt-text-input="true"
        value={filterQuery}
        placeholder={isEn ? 'Filter rows...' : '过滤行...'}
        aria-label={isEn ? 'Filter rows' : '过滤行'}
        spellcheck="false"
        autocomplete="off"
        oninput={onFilterInput}
        onkeydown={onFilterKeydown}
      />
      {#if filterQuery.length > 0}
        <button
          type="button"
          class="tt-toolbar-filter-clear"
          aria-label={isEn ? 'Clear filter' : '清除过滤'}
          title={isEn ? 'Clear filter' : '清除过滤'}
          onclick={() => onFilterChange('')}
        >×</button>
      {/if}
    </span>
  </div>

  {#if sort !== null}
    <div class="tt-toolbar-sort" role="status">
      <span class="tt-toolbar-sort-dir" aria-hidden="true">
        {sort.dir === 'asc' ? '↑' : '↓'}
      </span>
      <span class="tt-toolbar-sort-key" title={sort.colKey}>{sort.colKey}</span>
      {#if onCommitSort !== undefined}
        <button
          type="button"
          class="tt-toolbar-sort-commit"
          onclick={() => onCommitSort?.()}
        >{isEn ? 'Write-back' : '写回'}</button>
      {/if}
      {#if onClearSort !== undefined}
        <button
          type="button"
          class="tt-toolbar-sort-clear"
          aria-label={isEn ? 'Clear sort' : '清除排序'}
          title={isEn ? 'Clear sort' : '清除排序'}
          onclick={() => onClearSort?.()}
        >×</button>
      {/if}
    </div>
  {/if}

  <div class="tt-toolbar-right">
    <button
      type="button"
      class="tt-toolbar-btn tt-toolbar-btn--primary"
      title={isEn ? 'Add row' : '添加行'}
      aria-label={isEn ? '+ Row' : '+ 行'}
      onclick={onAddRow}
    >
      <span class="tt-toolbar-icon" aria-hidden="true">
        {@html renderIconSvg('plus', 11)}
      </span>
      <span>{isEn ? 'Row' : '行'}</span>
    </button>

    <button
      type="button"
      class={`tt-toolbar-btn${colsOpen ? ' tt-toolbar-btn--active' : ''}`}
      bind:this={colsBtnEl}
      aria-haspopup="dialog"
      aria-expanded={colsOpen}
      aria-label={isEn ? 'Columns' : '列'}
      title={isEn ? 'Columns' : '列'}
      onclick={toggleColsPopover}
    >
      <span class="tt-toolbar-icon" aria-hidden="true">
        {@html renderIconSvg('sliders', 11)}
      </span>
      <span>{isEn ? 'Cols' : '列'}</span>
      {#if hiddenCount > 0}
        <span
          class="tt-toolbar-hidden-count"
          title={isEn ? `${hiddenCount} hidden` : `${hiddenCount} 列已隐藏`}
        >{hiddenCount}</span>
      {/if}
    </button>

    <button
      type="button"
      class={`tt-toolbar-btn${showSummaryRow ? ' tt-toolbar-btn--active' : ''}`}
      aria-pressed={showSummaryRow}
      aria-label={isEn ? 'Summary row' : '汇总行'}
      title={isEn ? 'Summary row' : '汇总行'}
      onclick={onToggleSummaryRow}
    >Σ</button>

    <button
      type="button"
      class={`tt-toolbar-btn${exportOpen ? ' tt-toolbar-btn--active' : ''}`}
      bind:this={exportBtnEl}
      aria-haspopup="listbox"
      aria-expanded={exportOpen}
      aria-label={isEn ? 'Export' : '导出'}
      title={isEn ? 'Export' : '导出'}
      onclick={toggleExportPopover}
    >
      <span class="tt-toolbar-icon" aria-hidden="true">
        {@html renderIconSvg('download', 11)}
      </span>
      <span>{isEn ? 'Export' : '导出'}</span>
      <span class="tt-toolbar-chevron" aria-hidden="true">
        {@html renderIconSvg('chevron-down', 10)}
      </span>
    </button>
  </div>

  {#if colsOpen && portal === undefined}
    <div
      class="tt-tbl-cols-pop tt-tbl-cols-pop--local"
      role="dialog"
      aria-label={isEn ? 'Columns' : '列'}
      bind:this={colsPopEl}
    >
      {@render colsContent()}
    </div>
  {/if}
</div>

<style>
  .tt-toolbar {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
    height: 22px;
    min-height: 22px;
    padding: 0 4px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 22px;
    box-shadow: none;
    white-space: nowrap;
  }

  .tt-toolbar-left {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 1 auto;
    min-width: 0;
    height: 100%;
  }

  .tt-toolbar-label {
    min-width: 0;
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg);
    font-size: 11px;
  }

  .tt-toolbar-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-toolbar-icon :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  .tt-toolbar-chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 10px;
    width: 10px;
    height: 10px;
    color: var(--tt-fg-muted);
  }

  .tt-toolbar-chevron :global(svg) {
    display: block;
    width: 10px;
    height: 10px;
  }

  .tt-toolbar-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-neutral-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-neutral-bg);
    color: var(--tt-hue-neutral-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-toolbar-count--filtered {
    border-color: var(--tt-hue-cyan-stroke);
    background: var(--tt-hue-cyan-bg);
    color: var(--tt-hue-cyan-fg);
  }

  .tt-toolbar-filter {
    display: inline-flex;
    align-items: center;
    flex: 0 0 140px;
    width: 140px;
    height: 18px;
    min-height: 18px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    overflow: hidden;
    box-shadow: none;
  }

  .tt-toolbar-filter:focus-within {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-toolbar-filter-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 14px;
    width: 14px;
    height: 14px;
    margin-left: 2px;
    color: var(--tt-fg-muted);
    pointer-events: none;
  }

  .tt-toolbar-filter-icon :global(svg) {
    display: block;
    width: 10px;
    height: 10px;
  }

  .tt-toolbar-filter-input {
    flex: 1 1 auto;
    min-width: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
    outline: none;
    box-shadow: none;
  }

  .tt-toolbar-filter-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-toolbar-filter-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 16px;
    width: 16px;
    height: 16px;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 12px;
    line-height: 16px;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-toolbar-filter-clear:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-toolbar-filter-clear:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-toolbar-sort {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 18px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg);
    font-size: 10px;
    line-height: 16px;
    box-shadow: none;
  }

  .tt-toolbar-sort-dir {
    flex: 0 0 auto;
    color: var(--tt-cursor-accent);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    line-height: 16px;
  }

  .tt-toolbar-sort-key {
    max-width: 96px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
  }

  .tt-toolbar-sort-commit,
  .tt-toolbar-sort-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 14px;
    margin: 0;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 10px;
    line-height: 12px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-toolbar-sort-clear {
    padding: 0 2px;
    font-size: 12px;
  }

  .tt-toolbar-sort-commit:hover,
  .tt-toolbar-sort-clear:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-toolbar-sort-commit:focus-visible,
  .tt-toolbar-sort-clear:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-toolbar-right {
    display: flex;
    align-items: center;
    gap: 3px;
    margin-left: auto;
    flex: 0 0 auto;
    height: 100%;
  }

  .tt-toolbar-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
    user-select: none;
  }

  .tt-toolbar-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-toolbar-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-toolbar-btn:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .tt-toolbar-btn--primary {
    border-color: var(--tt-border-strong);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-toolbar-btn--primary:hover:not(:disabled) {
    background: var(--tt-bg-active);
    color: var(--tt-fg-bright);
  }

  .tt-toolbar-btn--active,
  .tt-toolbar-btn[aria-pressed='true'] {
    border-color: var(--tt-border-strong);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-toolbar-hidden-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 12px;
    height: 12px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-cyan-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-cyan-bg);
    color: var(--tt-hue-cyan-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 10px;
  }

  /* Columns popover (shared by portal DOM and local popover) */
  :global(.tt-tbl-cols-pop) {
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    box-shadow: none;
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
    overflow: hidden;
  }

  :global(.tt-tbl-cols-pop--local) {
    position: absolute;
    top: calc(100% + 2px);
    right: 0;
    z-index: 450;
    width: 236px;
  }

  :global(.tt-tbl-cols-head) {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
    height: 24px;
    min-height: 24px;
    padding: 0 4px 0 6px;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    border-bottom: 1px solid var(--tt-border);
    white-space: nowrap;
  }

  :global(.tt-tbl-cols-title) {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.03em;
    line-height: 16px;
    text-transform: uppercase;
  }

  :global(.tt-tbl-cols-reset) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 16px;
    margin: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  :global(.tt-tbl-cols-reset:hover) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  :global(.tt-tbl-cols-reset:focus-visible) {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  :global(.tt-tbl-cols-list) {
    flex: 1 1 auto;
    min-height: 0;
    max-height: 220px;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 2px;
    box-sizing: border-box;
  }

  :global(.tt-tbl-col-row) {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 20px;
    min-height: 20px;
    padding: 0 2px;
    box-sizing: border-box;
    border-radius: var(--tt-radius, 2px);
  }

  :global(.tt-tbl-col-row:hover) {
    background: var(--tt-bg-hover);
  }

  :global(.tt-tbl-cols-icon) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 11px;
    height: 11px;
    flex: 0 0 11px;
  }

  :global(.tt-tbl-cols-icon svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  :global(.tt-tbl-col-toggle) {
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
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-bright);
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  :global(.tt-tbl-col-toggle:hover) {
    background: var(--tt-bg-active);
  }

  :global(.tt-tbl-col-toggle:focus-visible) {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  :global(.tt-tbl-col-toggle--hidden) {
    color: var(--tt-fg-muted);
  }

  :global(.tt-tbl-col-title) {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 16px;
  }

  :global(.tt-tbl-col-width) {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
  }

  :global(.tt-tbl-col-move) {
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
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 16px;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  :global(.tt-tbl-col-move:hover:not(:disabled)) {
    background: var(--tt-bg-active);
    color: var(--tt-fg-bright);
  }

  :global(.tt-tbl-col-move:focus-visible) {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  :global(.tt-tbl-col-move:disabled) {
    color: var(--tt-fg-disabled);
    cursor: default;
  }
</style>
