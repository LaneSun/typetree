<script module lang="ts">
  import type { IconName } from '@typetree/ui-shell';

  export interface TableColumnOption {
    readonly key: string;
    readonly title: string;
    readonly hidden: boolean;
    readonly width?: number;
  }
  export interface TableExporterOption {
    readonly id: string;
    readonly label: string;
    readonly extension: string;
    readonly mimeType: string;
    readonly detail?: string;
    readonly icon?: IconName;
  }
  export type TableExportFormat = string;
  export interface TableToolbarSort {
    readonly colKey: string;
    readonly dir: 'asc' | 'desc';
  }
</script>

<script lang="ts">
  import type { FocusStack } from '@typetree/core';
  import type { ExtensionMenuItemDescriptor } from '@typetree/plugin-sdk';
  import {
    MenuSurface,
    fromSignal,
    renderIconSvg,
    resolveMenuEntries,
    type AnchorRect,
    type MenuRegistry,
    type OverlayPortalManager,
    type PortalHandle,
    type ResolvedMenuEntry,
  } from '@typetree/ui-shell';

  interface Props {
    tableLabel: string;
    visibleRows: number;
    totalRows: number;
    filterQuery: string;
    filterColKey?: string;
    sort?: { readonly colKey: string; readonly dir: 'asc' | 'desc' } | null;
    columns: readonly TableColumnOption[];
    showSummaryRow: boolean;
    portal?: OverlayPortalManager;
    tableId?: number;
    menuRegistry?: MenuRegistry;
    menuContext?: unknown | (() => unknown);
    focusStack?: FocusStack;
    locale?: string;
    exporters?: readonly TableExporterOption[];
    onFilterChange: (query: string) => void;
    onFilterColumnChange?: (colKey: string | undefined, query: string) => void;
    onAddColumn?: (colKey: string) => void;
    onDeleteColumn?: (colKey: string) => void;
    onAddRow: () => void;
    onInsertRowAbove?: () => void;
    onInsertRowBelow?: () => void;
    onDuplicateRows?: () => void;
    onDeleteRows?: () => void;
    onToggleColumnHidden: (colKey: string) => void;
    onMoveColumn: (colKey: string, dir: -1 | 1) => void;
    onResetColumnWidths: () => void;
    onCommitSort?: () => void;
    onClearSort?: () => void;
    onToggleSummaryRow: () => void;
    onExport: (format: TableExportFormat) => void;
    flattenNestedPaths?: boolean;
    onToggleFlattenNestedPaths?: () => void;
  }

  let {
    tableLabel,
    visibleRows,
    totalRows,
    filterQuery,
    filterColKey,
    sort = null,
    columns,
    showSummaryRow,
    portal,
    tableId,
    menuRegistry,
    menuContext,
    focusStack,
    locale,
    exporters = [],
    onFilterChange,
    onFilterColumnChange,
    onAddColumn,
    onDeleteColumn,
    onAddRow,
    onInsertRowAbove,
    onInsertRowBelow,
    onDuplicateRows,
    onDeleteRows,
    onToggleColumnHidden,
    onMoveColumn,
    onResetColumnWidths,
    onCommitSort,
    onClearSort,
    onToggleSummaryRow,
    onExport,
    flattenNestedPaths = false,
    onToggleFlattenNestedPaths,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));
  const hiddenCount = $derived(
    columns.reduce((count, col) => count + (col.hidden ? 1 : 0), 0),
  );
  const isFiltered = $derived(visibleRows < totalRows);
  const hasRowActions = $derived(
    onInsertRowAbove !== undefined ||
      onInsertRowBelow !== undefined ||
      onDuplicateRows !== undefined ||
      onDeleteRows !== undefined,
  );

  let colsOpen = $state(false);
  let colsBtnEl = $state<HTMLButtonElement | null>(null);
  let colsPopEl = $state<HTMLDivElement | null>(null);
  let colsPortalPanel = $state<HTMLElement | null>(null);
  let exportOpen = $state(false);
  let exportBtnEl = $state<HTMLButtonElement | null>(null);
  let exportAnchor = $state<AnchorRect | null>(null);
  let filterColOpen = $state(false);
  let filterColBtnEl = $state<HTMLButtonElement | null>(null);
  let filterColAnchor = $state<AnchorRect | null>(null);
  let rowMenuOpen = $state(false);
  let rowMenuBtnEl = $state<HTMLButtonElement | null>(null);
  let rowMenuAnchor = $state<AnchorRect | null>(null);

  let colsHandle: PortalHandle | null = null;
  let unmounted = false;

  interface ColsRowDom {
    rowEl: HTMLDivElement;
    toggleBtn: HTMLButtonElement;
    titleEl: HTMLSpanElement;
    widthEl: HTMLSpanElement | null;
    upBtn: HTMLButtonElement;
    downBtn: HTMLButtonElement;
    deleteBtn: HTMLButtonElement;
  }

  interface ColsPanelDom {
    titleEl: HTMLSpanElement;
    resetBtnEl: HTMLButtonElement;
    listEl: HTMLDivElement;
    addEl: HTMLDivElement;
    addInputEl: HTMLInputElement;
    addBtnEl: HTMLButtonElement;
    rowsByKey: Map<string, ColsRowDom>;
  }

  const colsDomCache = new WeakMap<HTMLElement, ColsPanelDom>();

  const registryReaders = new WeakMap<
    MenuRegistry,
    () => readonly ExtensionMenuItemDescriptor[]
  >();

  function readRegistryItems(
    registry: MenuRegistry,
  ): readonly ExtensionMenuItemDescriptor[] {
    let reader = registryReaders.get(registry);
    if (reader === undefined) {
      reader = fromSignal(registry.items);
      registryReaders.set(registry, reader);
    }
    return reader();
  }

  function resolveBaseContext(): unknown {
    if (typeof menuContext === 'function') {
      return (menuContext as () => unknown)();
    }
    return menuContext;
  }

  const exportMenuContext = $derived.by((): unknown => {
    const base = resolveBaseContext();
    const baseObject: Record<string, unknown> =
      typeof base === 'object' && base !== null
        ? { ...(base as Record<string, unknown>) }
        : {};
    return {
      ...baseObject,
      ...(tableId !== undefined ? { tableId, nodeId: tableId } : {}),
    };
  });

  const exportMenuEntries = $derived.by((): readonly ResolvedMenuEntry[] => {
    const exporterItems: ExtensionMenuItemDescriptor[] = exporters.map(
      (exporter, index) => ({
        id: `table.export.${exporter.id}`,
        location: 'table/toolbar',
        group: '1_builtin_export',
        order: (index + 1) * 10,
        label: exporter.extension
          ? `${exporter.label} (${exporter.extension})`
          : exporter.label,
        ...(exporter.detail ? { detail: exporter.detail } : {}),
        icon:
          exporter.icon ??
          (exporter.extension === '.csv' || exporter.extension === '.tsv'
            ? 'table'
            : exporter.extension === '.json'
              ? 'brackets'
              : 'code'),
        run: () => onExport(exporter.id),
      }),
    );
    const registryItems =
      menuRegistry !== undefined ? readRegistryItems(menuRegistry) : [];
    return resolveMenuEntries(
      [...exporterItems, ...registryItems],
      'table/toolbar',
      exportMenuContext,
    );
  });

  const filterColEntries = $derived.by((): readonly ResolvedMenuEntry[] => {
    const en = isEn;
    const descriptorBase = {
      location: 'table/toolbar' as const,
      group: '1_columns',
    };
    const entries: ExtensionMenuItemDescriptor[] = [
      {
        ...descriptorBase,
        id: 'table.filter-col.all',
        order: 0,
        label: en ? 'All columns' : '全部列',
        checked: () => filterColKey === undefined,
        run: () => {
          onFilterColumnChange?.(undefined, filterQuery);
          closeFilterColMenu();
        },
      },
      ...columns
        .filter((col) => col.key !== '_extra')
        .map((col, index): ExtensionMenuItemDescriptor => ({
          ...descriptorBase,
          id: `table.filter-col.${col.key}`,
          order: index + 1,
          label: col.title.length > 0 ? col.title : col.key,
          checked: () => filterColKey === col.key,
          run: () => {
            onFilterColumnChange?.(col.key, filterQuery);
            closeFilterColMenu();
          },
        })),
    ];
    return resolveMenuEntries(entries, 'table/toolbar', exportMenuContext);
  });

  const rowMenuEntries = $derived.by((): readonly ResolvedMenuEntry[] => {
    const en = isEn;
    const entries: ExtensionMenuItemDescriptor[] = [];
    if (onInsertRowAbove !== undefined) {
      entries.push({
        id: 'table.row.insert-above',
        location: 'table/toolbar',
        group: '1_row',
        order: 10,
        label: en ? 'Insert Row Above' : '在上方插入行',
        icon: 'plus',
        run: () => {
          onInsertRowAbove();
          closeRowMenu();
        },
      });
    }
    if (onInsertRowBelow !== undefined) {
      entries.push({
        id: 'table.row.insert-below',
        location: 'table/toolbar',
        group: '1_row',
        order: 20,
        label: en ? 'Insert Row Below' : '在下方插入行',
        icon: 'plus',
        run: () => {
          onInsertRowBelow();
          closeRowMenu();
        },
      });
    }
    if (onDuplicateRows !== undefined) {
      entries.push({
        id: 'table.row.duplicate',
        location: 'table/toolbar',
        group: '1_row',
        order: 30,
        label: en ? 'Duplicate Selected Rows' : '复制选中行',
        icon: 'copy',
        run: () => {
          onDuplicateRows();
          closeRowMenu();
        },
      });
    }
    if (onDeleteRows !== undefined) {
      entries.push({
        id: 'table.row.delete',
        location: 'table/toolbar',
        group: '1_row',
        order: 40,
        label: en ? 'Delete Selected Rows' : '删除选中行',
        icon: 'trash',
        danger: true,
        run: () => {
          onDeleteRows();
          closeRowMenu();
        },
      });
    }
    return resolveMenuEntries(entries, 'table/toolbar', exportMenuContext);
  });

  function applyFilterValue(value: string): void {
    if (onFilterColumnChange !== undefined) {
      onFilterColumnChange(filterColKey, value);
    } else {
      onFilterChange(value);
    }
  }

  function onFilterKeydown(ev: KeyboardEvent): void {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || /^F\d+$/.test(ev.key)) return;
    ev.stopPropagation();
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      ev.preventDefault();
      const input = ev.currentTarget as HTMLInputElement;
      if (input.value.length > 0) {
        input.value = '';
        applyFilterValue('');
      } else {
        input.blur();
      }
    }
  }

  function onFilterInput(ev: Event): void {
    const input = ev.currentTarget as HTMLInputElement;
    applyFilterValue(input.value);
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

  function submitAddColumn(input: HTMLInputElement): void {
    const key = input.value.trim();
    if (key.length === 0 || onAddColumn === undefined) return;
    onAddColumn?.(key);
    input.value = '';
  }

  function createColsRow(doc: Document, key: string): ColsRowDom {
    const row = doc.createElement('div');
    row.className = 'tt-tbl-col-row';

    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.setAttribute('role', 'checkbox');
    toggle.appendChild(makeColsIcon(doc, 'eye', 12));
    toggle.addEventListener('click', () => onToggleColumnHidden(key));
    row.appendChild(toggle);

    const label = doc.createElement('span');
    label.className = 'tt-tbl-col-title';
    row.appendChild(label);

    const up = doc.createElement('button');
    up.type = 'button';
    up.className = 'tt-tbl-col-move';
    up.textContent = '↑';
    up.addEventListener('click', () => onMoveColumn(key, -1));
    row.appendChild(up);

    const down = doc.createElement('button');
    down.type = 'button';
    down.className = 'tt-tbl-col-move';
    down.textContent = '↓';
    down.addEventListener('click', () => onMoveColumn(key, 1));
    row.appendChild(down);

    const del = doc.createElement('button');
    del.type = 'button';
    del.className = 'tt-tbl-col-del';
    del.appendChild(makeColsIcon(doc, 'trash', 11));
    del.addEventListener('click', () => onDeleteColumn?.(key));
    row.appendChild(del);

    return {
      rowEl: row,
      toggleBtn: toggle,
      titleEl: label,
      widthEl: null,
      upBtn: up,
      downBtn: down,
      deleteBtn: del,
    };
  }

  function renderColsPanel(panelEl: HTMLElement): void {
    const doc = panelEl.ownerDocument;
    const cols = columns;
    const en = isEn;
    const hidden = cols.reduce((count, col) => count + (col.hidden ? 1 : 0), 0);
    const visible = cols.length - hidden;

    panelEl.classList.add('tt-tbl-cols-pop');
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-label', 'Table columns');

    let dom = colsDomCache.get(panelEl);
    if (dom === undefined) {
      const head = doc.createElement('div');
      head.className = 'tt-tbl-cols-head';

      const titleEl = doc.createElement('span');
      titleEl.className = 'tt-tbl-cols-title';
      head.appendChild(titleEl);

      const resetBtnEl = doc.createElement('button');
      resetBtnEl.type = 'button';
      resetBtnEl.className = 'tt-tbl-cols-reset';
      resetBtnEl.addEventListener('click', () => onResetColumnWidths());
      head.appendChild(resetBtnEl);

      const listEl = doc.createElement('div');
      listEl.className = 'tt-tbl-cols-list tt-scrollbar';

      const addEl = doc.createElement('div');
      addEl.className = 'tt-tbl-cols-add';
      const addInputEl = doc.createElement('input');
      addInputEl.type = 'text';
      addInputEl.className = 'tt-tbl-cols-add-input';
      addInputEl.setAttribute('data-tt-text-input', 'true');
      addInputEl.addEventListener('keydown', (ev) => {
        if (
          ev.ctrlKey ||
          ev.metaKey ||
          ev.altKey ||
          /^F\d+$/.test(ev.key) ||
          ev.key === 'Escape' ||
          ev.key === 'Esc'
        ) {
          return;
        }
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          submitAddColumn(addInputEl);
        }
      });
      const addBtnEl = doc.createElement('button');
      addBtnEl.type = 'button';
      addBtnEl.className = 'tt-tbl-cols-add-btn';
      addBtnEl.addEventListener('click', () => submitAddColumn(addInputEl));
      addEl.append(addInputEl, addBtnEl);

      panelEl.append(head, listEl, addEl);
      dom = {
        titleEl,
        resetBtnEl,
        listEl,
        addEl,
        addInputEl,
        addBtnEl,
        rowsByKey: new Map<string, ColsRowDom>(),
      };
      colsDomCache.set(panelEl, dom);
    }

    dom.titleEl.textContent = en
      ? `Columns (${visible}/${cols.length})`
      : `列 (${visible}/${cols.length})`;
    dom.resetBtnEl.textContent = en ? 'Reset widths' : '重置列宽';
    dom.addEl.style.display = onAddColumn !== undefined ? '' : 'none';
    dom.addInputEl.placeholder = en ? 'New column…' : '新增列名…';
    dom.addBtnEl.textContent = en ? '+ Add' : '+ 添加';

    const activeEl = doc.activeElement;
    let focusedKey: string | null = null;
    let focusedPart: 'toggle' | 'up' | 'down' | 'delete' | null = null;
    for (const [key, row] of dom.rowsByKey) {
      if (row.toggleBtn === activeEl) {
        focusedKey = key;
        focusedPart = 'toggle';
        break;
      }
      if (row.upBtn === activeEl) {
        focusedKey = key;
        focusedPart = 'up';
        break;
      }
      if (row.downBtn === activeEl) {
        focusedKey = key;
        focusedPart = 'down';
        break;
      }
      if (row.deleteBtn === activeEl) {
        focusedKey = key;
        focusedPart = 'delete';
        break;
      }
    }
    const scrollTop = dom.listEl.scrollTop;

    const nextKeys = new Set(cols.map((col) => col.key));
    for (const [key, row] of Array.from(dom.rowsByKey)) {
      if (!nextKeys.has(key)) {
        row.rowEl.remove();
        dom.rowsByKey.delete(key);
      }
    }

    for (let index = 0; index < cols.length; index++) {
      const col = cols[index];
      if (col === undefined) continue;
      let row = dom.rowsByKey.get(col.key);
      if (row === undefined) {
        row = createColsRow(doc, col.key);
        dom.rowsByKey.set(col.key, row);
      }

      row.toggleBtn.className =
        `tt-tbl-col-toggle${col.hidden ? ' tt-tbl-col-toggle--hidden' : ''}`;
      row.toggleBtn.setAttribute('aria-checked', col.hidden ? 'false' : 'true');
      row.toggleBtn.setAttribute('title', col.title);
      row.toggleBtn.setAttribute(
        'aria-label',
        `${en ? 'Toggle column' : '切换列'} ${col.title}`,
      );

      row.titleEl.textContent = col.title;
      row.titleEl.setAttribute('title', col.title);

      if (col.width !== undefined) {
        if (row.widthEl === null) {
          const widthEl = doc.createElement('span');
          widthEl.className = 'tt-tbl-col-width';
          row.rowEl.insertBefore(widthEl, row.upBtn);
          row.widthEl = widthEl;
        }
        row.widthEl.textContent = `${col.width}px`;
      } else if (row.widthEl !== null) {
        row.widthEl.remove();
        row.widthEl = null;
      }

      row.upBtn.disabled = index === 0;
      row.upBtn.setAttribute(
        'aria-label',
        `${en ? 'Move up' : '上移'} ${col.title}`,
      );
      row.upBtn.setAttribute('title', en ? 'Move up' : '上移');

      row.downBtn.disabled = index === cols.length - 1;
      row.downBtn.setAttribute(
        'aria-label',
        `${en ? 'Move down' : '下移'} ${col.title}`,
      );
      row.downBtn.setAttribute('title', en ? 'Move down' : '下移');

      if (onDeleteColumn === undefined || col.key === '_extra') {
        row.deleteBtn.style.display = 'none';
        row.deleteBtn.disabled = true;
      } else {
        row.deleteBtn.style.display = '';
        const isPrimary = col.key === '$key';
        row.deleteBtn.disabled = isPrimary;
        const delTitle = isPrimary
          ? en
            ? 'Primary key column cannot be deleted'
            : '主键列不可删除'
          : en
            ? `Delete column ${col.title}`
            : `删除列 ${col.title}`;
        row.deleteBtn.setAttribute('title', delTitle);
        row.deleteBtn.setAttribute('aria-label', delTitle);
      }

      const currentAt = dom.listEl.children[index] ?? null;
      if (currentAt !== row.rowEl) {
        dom.listEl.insertBefore(row.rowEl, currentAt);
      }
    }

    if (focusedKey !== null && focusedPart !== null) {
      const row = dom.rowsByKey.get(focusedKey);
      let target: HTMLButtonElement | null = null;
      if (row !== undefined) {
        if (focusedPart === 'toggle') {
          target = row.toggleBtn;
        } else if (focusedPart === 'up') {
          target = !row.upBtn.disabled
            ? row.upBtn
            : !row.downBtn.disabled
              ? row.downBtn
              : row.toggleBtn;
        } else if (focusedPart === 'delete') {
          target = !row.deleteBtn.disabled
            ? row.deleteBtn
            : row.toggleBtn;
        } else {
          target = !row.downBtn.disabled
            ? row.downBtn
            : !row.upBtn.disabled
              ? row.upBtn
              : row.toggleBtn;
        }
      }
      if (target === null) {
        const firstCol = cols[0];
        const firstRow =
          firstCol !== undefined ? dom.rowsByKey.get(firstCol.key) : undefined;
        target = firstRow?.toggleBtn ?? null;
      }
      if (target !== null && doc.activeElement !== target) {
        target.focus({ preventScroll: true });
      }
    }
    dom.listEl.scrollTop = scrollTop;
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

  function closeExportMenu(): void {
    exportOpen = false;
    exportAnchor = null;
  }

  function toggleExportMenu(): void {
    if (exportOpen) {
      closeExportMenu();
      return;
    }
    const btn = exportBtnEl;
    if (btn === null) return;
    const rect = btn.getBoundingClientRect();
    exportAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    exportOpen = true;
  }

  function closeFilterColMenu(): void {
    filterColOpen = false;
    filterColAnchor = null;
  }

  function toggleFilterColMenu(): void {
    if (filterColOpen) {
      closeFilterColMenu();
      return;
    }
    const btn = filterColBtnEl;
    if (btn === null) return;
    const rect = btn.getBoundingClientRect();
    filterColAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    filterColOpen = true;
  }

  function closeRowMenu(): void {
    rowMenuOpen = false;
    rowMenuAnchor = null;
  }

  function toggleRowMenu(): void {
    if (rowMenuOpen) {
      closeRowMenu();
      return;
    }
    const btn = rowMenuBtnEl;
    if (btn === null) return;
    const rect = btn.getBoundingClientRect();
    rowMenuAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    rowMenuOpen = true;
  }

  // Keep the portal/local column panel in sync in place with reactive props.
  $effect(() => {
    if (!colsOpen) return;
    void columns;
    void isEn;
    void onAddColumn;
    void onDeleteColumn;
    const portalPanel = colsPortalPanel;
    const localPanel = colsPopEl;
    if (portalPanel !== null) {
      renderColsPanel(portalPanel);
    } else if (localPanel !== null) {
      renderColsPanel(localPanel);
    }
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
    };
  });
</script>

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
      {#if onFilterColumnChange !== undefined && columns.length > 0}
        <button
          type="button"
          class={`tt-toolbar-filter-col${filterColOpen ? ' tt-toolbar-filter-col--active' : ''}`}
          bind:this={filterColBtnEl}
          aria-haspopup="menu"
          aria-expanded={filterColOpen}
          aria-label={isEn ? 'Filter column' : '筛选列'}
          title={filterColKey !== undefined
            ? filterColKey
            : isEn
              ? 'All columns'
              : '全部列'}
          onclick={toggleFilterColMenu}
        >
          <span class="tt-toolbar-filter-col-label"
            >{filterColKey !== undefined
              ? filterColKey
              : isEn
                ? 'All'
                : '全部'}</span
          >
          <span class="tt-toolbar-filter-col-chevron" aria-hidden="true">
            {@html renderIconSvg('chevron-down', 9)}
          </span>
        </button>
      {/if}
      <span class="tt-toolbar-filter-icon" aria-hidden="true">
        {@html renderIconSvg('search', 12)}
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
          onclick={() => applyFilterValue('')}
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
          title={isEn ? 'Commit current sort order to document' : '将当前排序结果写入文档'}
          onclick={() => onCommitSort?.()}
        >{isEn ? 'Apply Sort' : '应用排序'}</button>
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
        {@html renderIconSvg('plus', 12)}
      </span>
      <span class="tt-toolbar-btn-text">{isEn ? 'Row' : '行'}</span>
    </button>

    {#if hasRowActions}
      <button
        type="button"
        class={`tt-toolbar-btn tt-toolbar-btn--row-menu${rowMenuOpen ? ' tt-toolbar-btn--active' : ''}`}
        bind:this={rowMenuBtnEl}
        aria-haspopup="menu"
        aria-expanded={rowMenuOpen}
        aria-label={isEn ? 'Row actions' : '行操作'}
        title={isEn ? 'Row actions' : '行操作'}
        onclick={toggleRowMenu}
      >
        <span class="tt-toolbar-chevron" aria-hidden="true">
          {@html renderIconSvg('chevron-down', 10)}
        </span>
      </button>
    {/if}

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
        {@html renderIconSvg('sliders', 12)}
      </span>
      <span class="tt-toolbar-btn-text">{isEn ? 'Cols' : '列'}</span>
      {#if hiddenCount > 0}
        <span
          class="tt-toolbar-hidden-count"
          title={isEn ? `${hiddenCount} hidden` : `${hiddenCount} 列已隐藏`}
        >{hiddenCount}</span>
      {/if}
    </button>

    {#if onToggleFlattenNestedPaths !== undefined}
      <button
        type="button"
        class={`tt-toolbar-btn${flattenNestedPaths ? ' tt-toolbar-btn--active' : ''}`}
        aria-pressed={flattenNestedPaths}
        aria-label={isEn ? 'Flatten nested columns' : '扁平展开嵌套列'}
        title={isEn ? 'Flatten nested object columns (a.b.c)' : '扁平展开嵌套对象列 (a.b.c)'}
        onclick={onToggleFlattenNestedPaths}
      >
        <span class="tt-toolbar-btn-text">{isEn ? 'Flat' : '扁平'}</span>
      </button>
    {/if}

    <button
      type="button"
      class={`tt-toolbar-btn${showSummaryRow ? ' tt-toolbar-btn--active' : ''}`}
      aria-pressed={showSummaryRow}
      aria-label={isEn ? 'Summary row' : '汇总行'}
      title={isEn ? 'Toggle summary row (Sum / Avg / Count)' : '切换汇总行（求和 / 均值 / 计数）'}
      onclick={onToggleSummaryRow}
    >Σ</button>

    <button
      type="button"
      class={`tt-toolbar-btn${exportOpen ? ' tt-toolbar-btn--active' : ''}`}
      bind:this={exportBtnEl}
      aria-haspopup="menu"
      aria-expanded={exportOpen}
      aria-label={isEn ? 'Export' : '导出'}
      title={isEn ? 'Export' : '导出'}
      onclick={toggleExportMenu}
    >
      <span class="tt-toolbar-icon" aria-hidden="true">
        {@html renderIconSvg('download', 12)}
      </span>
      <span class="tt-toolbar-btn-text">{isEn ? 'Export' : '导出'}</span>
      <span class="tt-toolbar-chevron" aria-hidden="true">
        {@html renderIconSvg('chevron-down', 12)}
      </span>
    </button>
  </div>

  {#if colsOpen && portal === undefined}
    <div
      class="tt-tbl-cols-pop tt-tbl-cols-pop--local"
      role="dialog"
      aria-label="Table columns"
      bind:this={colsPopEl}
    ></div>
  {/if}

  <MenuSurface
    open={exportOpen}
    entries={exportMenuEntries}
    anchor={exportAnchor}
    placement="bottom-end"
    minWidth={210}
    maxWidth={300}
    ariaLabel={isEn ? 'Export table' : '导出表格'}
    context={exportMenuContext}
    {focusStack}
    ignoreElements={[exportBtnEl]}
    onClose={closeExportMenu}
    onCloseAll={closeExportMenu}
  />

  <MenuSurface
    open={filterColOpen}
    entries={filterColEntries}
    anchor={filterColAnchor}
    placement="bottom-start"
    minWidth={180}
    maxWidth={280}
    ariaLabel={isEn ? 'Filter column' : '筛选列'}
    context={exportMenuContext}
    {focusStack}
    ignoreElements={[filterColBtnEl]}
    onClose={closeFilterColMenu}
    onCloseAll={closeFilterColMenu}
  />

  <MenuSurface
    open={rowMenuOpen}
    entries={rowMenuEntries}
    anchor={rowMenuAnchor}
    placement="bottom-end"
    minWidth={180}
    maxWidth={280}
    ariaLabel={isEn ? 'Row actions' : '行操作'}
    context={exportMenuContext}
    {focusStack}
    ignoreElements={[rowMenuBtnEl]}
    onClose={closeRowMenu}
    onCloseAll={closeRowMenu}
  />
</div>

<style>
  .tt-toolbar {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
    height: 23px;
    min-height: 23px;
    min-width: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border-strong);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 22px;
    overflow: visible;
    white-space: nowrap;
  }

  .tt-toolbar-left {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    overflow: hidden;
  }

  .tt-toolbar-label {
    flex: 0 1 auto;
    min-width: 24px;
    max-width: 140px;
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
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-toolbar-chevron :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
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
    border-radius: 0px;
    background: var(--tt-hue-neutral-bg);
    color: var(--tt-hue-neutral-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .tt-toolbar-count--filtered {
    border-color: var(--tt-hue-cyan-stroke);
    background: var(--tt-hue-cyan-bg);
    color: var(--tt-hue-cyan-fg);
  }

  .tt-toolbar-filter {
    display: inline-flex;
    align-items: center;
    flex: 1 1 130px;
    min-width: 110px;
    max-width: 220px;
    width: auto;
    height: 18px;
    min-height: 18px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    overflow: hidden;
  }

  .tt-toolbar-filter:focus-within {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-toolbar-filter-col {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 2px;
    flex: 0 1 auto;
    max-width: 58px;
    height: 100%;
    margin: 0;
    padding: 0 3px;
    box-sizing: border-box;
    border: 0;
    border-right: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 16px;
    box-shadow: none;
    cursor: pointer;
    outline: none;
  }

  .tt-toolbar-filter-col:hover,
  .tt-toolbar-filter-col--active {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-toolbar-filter-col:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-toolbar-filter-col-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-toolbar-filter-col-chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 9px;
    width: 9px;
    height: 9px;
  }

  .tt-toolbar-filter-col-chevron :global(svg) {
    display: block;
    width: 9px;
    height: 9px;
  }

  .tt-toolbar-filter-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    margin-left: 2px;
    color: var(--tt-fg-muted);
    pointer-events: none;
  }

  .tt-toolbar-filter-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-toolbar-filter-input {
    flex: 1 1 auto;
    min-width: 56px;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
    outline: none;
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
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 12px;
    line-height: 16px;
    cursor: pointer;
    outline: none;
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
    flex: 0 1 auto;
    min-width: 0;
    max-width: 180px;
    overflow: hidden;
    height: 18px;
    min-height: 18px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg);
    font-size: 10px;
    line-height: 16px;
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
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 10px;
    line-height: 12px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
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
    gap: 2px;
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
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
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

  .tt-toolbar-btn--row-menu {
    width: 16px;
    min-width: 16px;
    padding: 0;
    border-radius: 0px;
    box-shadow: none;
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
    border-radius: 0px;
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
    border-radius: 0px;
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
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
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
    border-radius: 0px;
  }

  :global(.tt-tbl-col-row:hover) {
    background: var(--tt-bg-hover);
  }

  :global(.tt-tbl-cols-icon) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex: 0 0 12px;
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
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-bright);
    cursor: pointer;
    outline: none;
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
    flex: 0 0 18px;
    width: 18px;
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 16px;
    cursor: pointer;
    outline: none;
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
    opacity: 0.28;
    cursor: not-allowed;
  }

  :global(.tt-tbl-col-del) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 18px;
    width: 18px;
    height: 18px;
    min-height: 18px;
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

  :global(.tt-tbl-col-del:hover:not(:disabled)) {
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  :global(.tt-tbl-col-del:focus-visible) {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  :global(.tt-tbl-col-del:disabled) {
    color: var(--tt-fg-disabled);
    opacity: 0.28;
    cursor: not-allowed;
  }

  :global(.tt-tbl-cols-add) {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    padding: 3px 4px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg-sunken);
    box-shadow: none;
  }

  :global(.tt-tbl-cols-add-input) {
    flex: 1 1 auto;
    min-width: 0;
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    outline: none;
    box-shadow: none;
  }

  :global(.tt-tbl-cols-add-input:focus) {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  :global(.tt-tbl-cols-add-input::placeholder) {
    color: var(--tt-fg-muted);
  }

  :global(.tt-tbl-cols-add-btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  :global(.tt-tbl-cols-add-btn:hover) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  :global(.tt-tbl-cols-add-btn:focus-visible) {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  @media (max-width: 1080px) {
    .tt-toolbar-btn-text {
      display: none;
    }

    .tt-toolbar-label {
      max-width: 96px;
    }
  }
</style>
