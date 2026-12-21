import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));

function readSource(relativePath: string): string {
  return readFileSync(join(SRC_DIR, relativePath), 'utf8');
}

function between(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe('Wave 5D-4 OutlineView tree behavior', () => {
  const source = readSource('components/OutlineView.svelte');

  it('supports expandable disclosure with depth-based default collapse at depth >= 2', () => {
    expect(source).toContain('let expandedOverrides = $state<Record<number, boolean>>({})');
    expect(source).toContain('item.parentId');
    expect(source).toContain('item.hasChildren');
    expect(source).toContain('const byId = $derived.by');
    expect(source).toContain('function isExpanded(item: DocumentOutlineItem): boolean');
    expect(source).toContain('return item.depth < 2;');
    expect(source).toContain('function setExpanded(nodeId: number, expanded: boolean)');
    expect(source).toContain('function toggleExpand(nodeId: number)');
    expect(source).toContain('class="tt-ov-twist"');
    expect(source).toContain('aria-expanded={isExpanded(item)}');
    expect(source).toContain("isExpanded(item) ? 'chevron-down' : 'chevron-right'");
    expect(source).toContain('event.stopPropagation();');
    expect(source).toContain('class="tt-ov-twist-spacer"');
    expect(source).toMatch(/\.tt-ov-twist,\s*\.tt-ov-twist-spacer\s*\{[^}]*width:\s*14px/s);
  });

  it('auto-expands search ancestors and clears false overrides when revealing deep nodes', () => {
    expect(source).toContain("if (query.trim().length > 0) return true;");
    expect(source).toContain('item.label.toLowerCase().includes(needle)');
    expect(source).toContain('item.path.toLowerCase().includes(needle)');
    expect(source).toContain('visibleIds.add(current);');
    expect(source).toContain('untrack(() =>');
    expect(source).toContain('if (next[id] === false)');
    expect(source).toContain('delete next[id];');
    expect(source).toContain('if (!isExpanded(parent)) return false;');
    expect(source).toContain('const selectedAncestorSet = $derived.by');
    expect(source).toContain('selectedAncestorSet.has(item.nodeId)');
  });

  it('highlights the nearest visible ancestor and auto-scrolls it into view', () => {
    expect(source).toContain('const highlightedNodeId = $derived.by');
    expect(source).toContain('if (visibleIdSet.has(selectedNodeId)) return selectedNodeId;');
    expect(source).toContain('if (visibleIdSet.has(current)) return current;');
    expect(source).toContain('if (!byId.has(selectedNodeId))');
    expect(source).toContain('selectedPath?: string | null;');
    expect(source).toContain('selectedPath = null,');
    expect(source).toContain('if (selectedPath === null || selectedPath.length === 0) return null;');
    expect(source).toContain('item.path === selectedPath ||');
    expect(source).toContain('selectedPath.startsWith(`${item.path}.`)');
    expect(source).toContain('selectedPath.startsWith(`${item.path}[`)');
    expect(source).toContain("(item.path === '$' && selectedPath.startsWith('$'))");
    expect(source).toContain('item.path.length > best.path.length');
    expect(source).toContain('data-node-id={item.nodeId}');
    expect(source).toContain("highlightedNodeId === item.nodeId ? ' tt-ov-row--active' : ''");
    expect(source).toContain('bind:this={listEl}');
    expect(source).toContain("listEl.querySelector<HTMLElement>(`[data-node-id=\"${id}\"]`)");
    expect(source).toContain("el.scrollIntoView({ block: 'nearest' });");
    expect(source).toContain("typeof el.scrollIntoView === 'function'");
  });

  it('provides full keyboard tree navigation', () => {
    expect(source).toContain("if (event.key === 'ArrowDown')");
    expect(source).toContain("if (event.key === 'ArrowUp')");
    expect(source).toContain("if (event.key === 'ArrowRight')");
    expect(source).toContain("if (event.key === 'ArrowLeft')");
    expect(source).toContain('focusAdjacentRow(event.currentTarget, 1)');
    expect(source).toContain('focusAdjacentRow(event.currentTarget, -1)');
    expect(source).toContain('if (!isExpanded(item))');
    expect(source).toContain('setExpanded(item.nodeId, true);');
    expect(source).toContain('setExpanded(item.nodeId, false);');
    expect(source).toContain('focusRow(item.parentId);');
    expect(source).toContain("event.key === 'Enter' && event.shiftKey && isContainer(item)");
    expect(source).toContain("event.key === 'Enter' || event.key === ' '");
    expect(source).toContain('onDrillInto(item.nodeId, item.label);');
    expect(source).toContain('onRevealNode(item.nodeId);');
  });
});

describe('Wave 5D-4 ProblemsPanel filters, selection, quick fixes, keyboard', () => {
  const source = readSource('components/ProblemsPanel.svelte');

  it('adds selectedNodeId and a Hints filter pill', () => {
    expect(source).toContain('selectedNodeId?: number | null;');
    expect(source).toContain('selectedNodeId = null,');
    expect(source).toContain("let filterMode = $state<'all' | 'error' | 'warning' | 'hint'>('all');");
    expect(source).toContain('const hintCount = $derived.by');
    expect(source).toContain("if (item.severity === 'hint') count += 1;");
    expect(source).toContain("if (filterMode === 'hint' && item.severity !== 'hint') continue;");
    expect(source).toContain("{isEn ? 'Hints' : '提示'} ({hintCount})");
  });

  it('highlights and scrolls the active problem row', () => {
    expect(source).toContain('bind:this={listEl}');
    expect(source).toContain('data-node-id={item.nodeId}');
    expect(source).toContain("selectedNodeId !== null && item.nodeId === selectedNodeId ? ' tt-prob-row--active' : ''");
    expect(source).toContain("listEl.querySelector<HTMLElement>(");
    expect(source).toContain("el.scrollIntoView({ block: 'nearest' });");
    expect(source).toContain("typeof el.scrollIntoView === 'function'");
    expect(source).toMatch(/\.tt-prob-row--active\s*\{[^}]*border-left:\s*2px solid var\(--tt-cursor-accent\);[^}]*background:\s*var\(--tt-selection-fill\);[^}]*color:\s*var\(--tt-fg-bright\);/s);
    const rowBlocks = [...source.matchAll(/\.tt-prob-row\s*\{([^}]*)\}/g)].map(
      (match) => match[1] ?? '',
    );
    expect(
      rowBlocks.some((block) =>
        block.includes('border-left: 2px solid transparent;'),
      ),
    ).toBe(true);
  });

  it('offers quick fixes for syntax and duplicate diagnostics', () => {
    expect(source).toContain("item.source === 'syntax' ||");
    expect(source).toContain("item.source === 'duplicate' ||");
    expect(source).toContain("if (item.source === 'syntax') return isEn ? 'Repair' : '修复';");
    expect(source).toContain("if (item.source === 'duplicate') return isEn ? 'Remove dup' : '移除重复';");
    expect(source).toContain("return isEn ? 'Repair syntax error node' : '修复语法错误节点';");
    expect(source).toContain("return isEn ? 'Remove duplicate key entry' : '移除重复键条目';");
  });

  it('supports ArrowUp/ArrowDown plus Enter/Space row activation', () => {
    expect(source).toContain("if (event.key === 'ArrowDown' || event.key === 'ArrowUp')");
    expect(source).toContain("listEl.querySelectorAll<HTMLElement>('.tt-prob-row')");
    expect(source).toContain('next?.focus();');
    expect(source).toContain("if (event.key === 'Enter' || event.key === ' ')");
    expect(source).toContain('onJump(item.nodeId);');
  });
});

describe('Wave 5D-4 FindReplaceBar F3, truncation, raw-mode states', () => {
  const source = readSource('components/FindReplaceBar.svelte');

  it('adds truncated and isRawMode props', () => {
    expect(source).toContain('truncated?: boolean;');
    expect(source).toContain('isRawMode?: boolean;');
    expect(source).toContain('truncated = false,');
    expect(source).toContain('isRawMode = false,');
  });

  it('keeps Replace open on Ctrl+F and always focuses the search field', () => {
    const fn = between(source, 'function handleFindShortcut(): void {', 'function handleReplaceShortcut()');
    expect(fn).not.toContain('onToggleReplace');
    expect(fn).toContain('focusAndSelectSearch();');
  });

  it('handles F3 and Shift+F3 in bar keydown and FocusStack frame', () => {
    expect(source).toContain("if (ev.key === 'F3' && !ev.ctrlKey && !ev.metaKey && !ev.altKey)");
    expect(source.match(/ev\.key === 'F3'/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(source.match(/onStep\(ev\.shiftKey \? -1 : 1\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    const barKeyDown = between(source, 'function handleBarKeyDown', 'function cycleScope');
    expect(barKeyDown).toContain('ev.preventDefault();');
    expect(barKeyDown).toContain('ev.stopPropagation();');
    expect(barKeyDown).toContain("if (matchCount > 0)");
    const focusFrame = between(source, 'onKey(ev) {', 'onCancel:');
    expect(focusFrame).toContain("ev.key === 'F3'");
    expect(focusFrame).toContain('return true;');
  });

  it('shows truncated match counter and explanation title', () => {
    expect(source).toContain('{:else if truncated && matchCount > 0}');
    expect(source).toContain('{matchCount > 0 ? activeIndex + 1 : 0}/{matchCount}+');
    expect(source).toContain('more matches exist; Replace All applies to all');
    expect(source).toContain('存在更多匹配，全部替换将覆盖全部');
    expect(source).toContain('{matchCount > 0 ? activeIndex + 1 : 0}/{matchCount}</span>');
  });

  it('disables JSONPath, Scope, and Preserve Type in Raw mode', () => {
    expect(source).toContain("disabled={isRawMode && option.value === 'jsonpath'}");
    expect(source).toContain("'JSONPath is unavailable in Raw mode'");
    expect(source).toContain("'源码模式下不可用 JSONPath'");
    expect(source).toContain('disabled={isRawMode}');
    expect(source).toContain("'Field scope is unavailable in Raw mode'");
    expect(source).toContain("'源码模式下不支持键值范围筛选'");
    expect(source).toContain("'Preserve Type is unavailable in Raw mode'");
    expect(source).toContain("'源码模式下不支持保持类型'");
  });
});

describe('Wave 5D-4 TableToolbar filter columns, row actions, add/delete columns', () => {
  const source = readSource('components/TableToolbar.svelte');

  it('preserves existing static invariants', () => {
    expect(source).toContain('height: 23px');
    expect(source).toContain('aria-label="Table columns"');
    expect(source).not.toContain('replaceChildren(');
    expect(source).not.toContain('openComboboxPopover');
    expect(source).toContain('MenuSurface');
    expect(source).toContain('TableExporterOption');
    expect(source).toContain('exporters?: readonly TableExporterOption[]');
    expect(source).toContain('exporters.map(');
    expect(source).not.toContain("'ndjson'");
    expect(source).not.toMatch(
      /['"]table\.export\.(?:csv|tsv|json|ndjson|markdown)['"]/,
    );
    expect(/<select\b/i.test(source)).toBe(false);
    const disabledMoveBlock =
      /\.tt-tbl-col-move:disabled\)?\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(disabledMoveBlock).toContain('opacity: 0.28');
    expect(disabledMoveBlock).toContain('cursor: not-allowed');
  });

  it('adds all new optional filter and row/column callbacks', () => {
    expect(source).toContain('filterColKey?: string;');
    expect(source).toContain('onFilterColumnChange?: (colKey: string | undefined, query: string) => void;');
    expect(source).toContain('onAddColumn?: (colKey: string) => void;');
    expect(source).toContain('onDeleteColumn?: (colKey: string) => void;');
    expect(source).toContain('onInsertRowAbove?: () => void;');
    expect(source).toContain('onInsertRowBelow?: () => void;');
    expect(source).toContain('onDuplicateRows?: () => void;');
    expect(source).toContain('onDeleteRows?: () => void;');
  });

  it('renders column-specific filter picker via MenuSurface', () => {
    expect(source).toContain('class={`tt-toolbar-filter-col${filterColOpen ?');
    expect(source).toContain('onFilterColumnChange !== undefined && columns.length > 0');
    expect(source).toContain('const filterColEntries = $derived.by');
    expect(source).toContain("label: en ? 'All columns' : '全部列'");
    expect(source).toContain('checked: () => filterColKey === undefined');
    expect(source).toContain('checked: () => filterColKey === col.key');
    expect(source).toContain("col.key !== '_extra'");
    expect(source).toContain('onFilterColumnChange?.(col.key, filterQuery);');
    expect(source).toContain('onFilterColumnChange(filterColKey, value);');
    expect(source).toContain('onFilterChange(value);');
    expect(source).toContain('open={filterColOpen}');
  });

  it('renders Row Actions dropdown with provided callbacks', () => {
    expect(source).toContain('tt-toolbar-btn--row-menu');
    expect(source).toContain('const hasRowActions = $derived');
    expect(source).toContain("'Insert Row Above' : '在上方插入行'");
    expect(source).toContain("'Insert Row Below' : '在下方插入行'");
    expect(source).toContain("'Duplicate Selected Rows' : '复制选中行'");
    expect(source).toContain("'Delete Selected Rows' : '删除选中行'");
    expect(source).toContain('danger: true');
    expect(source).toContain('onInsertRowAbove();');
    expect(source).toContain('onInsertRowBelow();');
    expect(source).toContain('onDuplicateRows();');
    expect(source).toContain('onDeleteRows();');
    expect(source).toContain('open={rowMenuOpen}');
  });

  it('adds delete-column button and add-column footer inside the columns popover', () => {
    expect(source).toContain('deleteBtn: HTMLButtonElement;');
    expect(source).toContain("del.className = 'tt-tbl-col-del';");
    expect(source).toContain("del.appendChild(makeColsIcon(doc, 'trash', 11));");
    expect(source).toContain('onDeleteColumn?.(key)');
    expect(source).toContain("col.key === '$key'");
    expect(source).toContain("'Primary key column cannot be deleted'");
    expect(source).toContain("'主键列不可删除'");
    expect(source).toContain('row.deleteBtn.style.display =');
    expect(source).toContain('addEl: HTMLDivElement;');
    expect(source).toContain("addEl.className = 'tt-tbl-cols-add';");
    expect(source).toContain("addInputEl.className = 'tt-tbl-cols-add-input';");
    expect(source).toContain("addInputEl.setAttribute('data-tt-text-input', 'true');");
    expect(source).toContain("addInputEl.addEventListener('keydown', (ev) => {");
    expect(source).toContain('ev.stopPropagation();');
    expect(source).toContain("if (ev.key === 'Enter')");
    expect(source).toContain('submitAddColumn(addInputEl);');
    expect(source).toContain('onAddColumn?.(key);') ;
    expect(source).toContain("en ? 'New column…' : '新增列名…'");
    expect(source).toContain("en ? '+ Add' : '+ 添加'");
    expect(source).toContain("col.key === '_extra'");
  });
});

describe('Wave 5D-4 filter inputs let modifier and function shortcuts bubble', () => {
  it('TableToolbar filter and add-column inputs do not swallow modifier/function shortcuts', () => {
    const source = readSource('components/TableToolbar.svelte');

    const filterFn = between(
      source,
      'function onFilterKeydown(ev: KeyboardEvent): void {',
      'function onFilterInput',
    );
    const filterGuard = filterFn.match(
      /if \(ev\.ctrlKey \|\| ev\.metaKey \|\| ev\.altKey \|\| \/\^F\\d\+\$\/\.test\(ev\.key\)\) return;/,
    );
    expect(filterGuard).not.toBeNull();
    expect(filterFn.indexOf('ev.stopPropagation();')).toBeGreaterThan(
      filterGuard!.index!,
    );

    const addBlock = between(
      source,
      "addInputEl.addEventListener('keydown', (ev) => {",
      'const addBtnEl',
    );
    const addGuard = addBlock.match(
      /if \(\s*ev\.ctrlKey \|\|[\s\S]*?\/\^F\\d\+\$\/\.test\(ev\.key\)[\s\S]*?ev\.key === 'Esc'[\s\S]*?\)\s*\{\s*return;\s*\}/,
    );
    expect(addGuard).not.toBeNull();
    expect(addBlock.indexOf('ev.stopPropagation();')).toBeGreaterThan(
      addGuard!.index!,
    );
  });

  it('OutlineView and ProblemsPanel filter keydown handlers do not swallow modifier/function shortcuts', () => {
    for (const file of [
      'components/OutlineView.svelte',
      'components/ProblemsPanel.svelte',
    ]) {
      const source = readSource(file);
      const fn = between(
        source,
        'function handleFilterKeyDown(event: KeyboardEvent): void {',
        '\n  function ',
      );
      const guard = fn.match(
        /if \(\s*event\.ctrlKey \|\|[\s\S]*?event\.altKey \|\|[\s\S]*?\/\^F\\d\+\$\/\.test\(event\.key\)[\s\S]*?\)\s*\{\s*return;\s*\}/,
      );
      expect(guard, file).not.toBeNull();
      expect(fn.indexOf('event.stopPropagation();'), file).toBeGreaterThan(
        guard!.index!,
      );
    }
  });
});

describe('Wave 5D-4 ExplorerEditorsView shared tab context menu and navigation', () => {
  const source = readSource('components/ExplorerEditorsView.svelte');

  it('uses shared buildTabContextMenuEntries and new tab actions', () => {
    expect(source).toContain('buildTabContextMenuEntries,');
    expect(source).toContain('const builtins = buildTabContextMenuEntries(');
    expect(source).toContain('onSaveTab?: (tabId: string) => void;');
    expect(source).toContain('onCloseTabsToRight?: (tabId: string) => void;');
    expect(source).toContain('onCloseSavedTabs?: () => void;');
    expect(source).toContain('onRevealInFolder?: (tabId: string) => void;');
    expect(source).toContain('onSaveTab,');
    expect(source).toContain('onCloseTabsToRight,');
    expect(source).toContain('onCloseSavedTabs,');
    expect(source).toContain('onRevealInFolder,');
    expect(source).not.toContain("id: 'tt-tab-close'");
    expect(source).toContain("[...builtins, ...registryDescriptors]");
  });

  it('supports middle-click close, full path tooltip, and arrow navigation', () => {
    expect(source).toContain('onauxclick={(event) => {');
    expect(source).toContain('if (event.button === 1)');
    expect(source).toContain('onCloseTab(tab.id);');
    expect(source).toContain('title={tab.filePath ?? tab.title}');
    expect(source).toContain("if (event.key === 'ArrowDown' || event.key === 'ArrowUp')");
    expect(source).toContain("listEl.querySelectorAll<HTMLElement>('.tt-ed-row')");
    expect(source).toContain('bind:this={listEl}');
    expect(source).toContain('focusAdjacentRow(');
  });
});

describe('Wave 5D-4 JsonWorkbenchApp wiring', () => {
  const source = readSource('JsonWorkbenchApp.svelte');

  it('delegates global keydown to keymapDispatcher and preserves native clipboard chords', () => {
    expect(source).toContain('wb.keymapDispatcher.dispatch(ev);');
    expect(source).toContain('if (ev.isComposing || ev.defaultPrevented) return;');
    expect(source).toContain('const lowerKey = ev.key.toLowerCase();');
    expect(source).toContain('const isNativeClipboardChord =');
    expect(source).toContain("lowerKey === 'c' || lowerKey === 'x' || lowerKey === 'v'");
    expect(source).toContain("document.activeElement.closest('.tt-hybrid-canvas-host') !== null");
    expect(source).toContain('isEditableEventTarget(ev)');
    expect(source).toContain("window.addEventListener('keydown', onKeyDown);");
    expect(source).not.toContain('FocusLayer');
  });

  it('guards beforeunload for Electron desktop', () => {
    const effectBlock = between(source, '// Guard against closing the window with unsaved changes', '// Dispose workbench');
    expect(effectBlock).toContain('if (wb.isDesktop) return;');
    expect(effectBlock).toContain("window.addEventListener('beforeunload', onBeforeUnload);");
  });

  it('has zero PluginManagerModal references and no hardcoded CSV / TSV drop overlay text', () => {
    expect(source).not.toContain('PluginManagerModal');
    expect(source).not.toContain('pluginManagerModalOpen');
    expect(source).not.toContain('CSV / TSV');
    expect(source).toContain('wb.supportedExtensions');
    expect(source).toMatch(/(?:Drop|拖放)\s*\$\{/);
  });

  it('passes dynamic exporters to TableToolbar and supportedExtensions to StartSurface', () => {
    expect(source).toContain('wb.tableExporters');
    expect(source).toContain('wb.supportedExtensions');
    expect(source).toContain('<TableToolbar');
    expect(source).toMatch(/<TableToolbar[\s\S]*?exporters=\{(?!\[)[^}]+\}/);
    expect(source).toContain('mountSvelteView(StartSurface');
    expect(source).toMatch(/supportedExtensions:\s*read\(wb\.supportedExtensions\)/);
    expect(readSource('components/StartSurface.svelte')).toContain(
      'supportedExtensions?: readonly string[];',
    );
  });

  it('renders TableToolbar export menu from TableExporterOption entries without hardcoded arrays', () => {
    const toolbarSource = readSource('components/TableToolbar.svelte');
    expect(toolbarSource).toContain('TableExporterOption');
    expect(toolbarSource).toContain('MenuSurface');
    expect(toolbarSource).toContain('exporters.map(');
    expect(toolbarSource).toContain('onExport(exporter.id)');
    expect(toolbarSource).not.toContain("'ndjson'");
    expect(toolbarSource).not.toMatch(
      /['"]table\.export\.(?:csv|tsv|json|ndjson|markdown)['"]/,
    );
    expect(toolbarSource).not.toMatch(
      /\{\s*id:\s*['"](?:csv|tsv|json|ndjson|markdown)['"]/,
    );
  });

  it('subscribes to workbench status, search and external-change signals', () => {
    for (const signalName of [
      'errorCount',
      'warningCount',
      'activeTabExternalChange',
      'searchTruncated',
      'rawSearchMatches',
    ]) {
      expect(source).toContain(`wb.${signalName}`);
    }
  });

  it('wires workbench status, tab and breadcrumb callbacks', () => {
    expect(source).toMatch(/\berrorCount=\{/);
    expect(source).toMatch(/\bwarningCount=\{/);
    for (const prop of [
      'onSaveTab=',
      'onCloseTabsToRight=',
      'onCloseSavedTabs=',
      'onRevealInFolder=',
      'onReorderTab=',
      'onGetBreadcrumbSiblings=',
      'onSelectBreadcrumbSibling=',
    ]) {
      expect(source, prop).toContain(prop);
    }
    for (const method of [
      'wb.saveTab',
      'wb.requestCloseTabsToRight',
      'wb.requestCloseSavedTabs',
      'wb.revealTabInFolder',
      'wb.reorderTab',
      'wb.getBreadcrumbSiblings',
      'wb.selectBreadcrumbSibling',
    ]) {
      expect(source, method).toContain(method);
    }
  });

  it('wires timeline, explorer, outline and problems state into their views', () => {
    for (const method of [
      'wb.jumpTimelineBaseline',
      'wb.diffTimelineEntry',
      'wb.jumpHistory',
    ]) {
      expect(source, method).toContain(method);
    }
    expect(source).toContain('wb.selectedNodeStats');
    expect(source).toContain('wb.selectedPath');
    for (const component of [
      'TimelinePanel',
      'ExplorerEditorsView',
      'OutlineView',
      'ProblemsPanel',
    ]) {
      expect(source, component).toContain(component);
    }
    const timelineSources = [
      source,
      readSource('../../../packages/ui-shell/src/workbench/TimelinePanel.svelte'),
    ].join('\n');
    expect(timelineSources).toContain("'Initial baseline'");
    expect(timelineSources).toContain("'初始基线'");
    expect(readSource('components/ProblemsPanel.svelte')).toContain(
      'selectedNodeId?: number | null;',
    );
    expect(readSource('components/OutlineView.svelte')).toContain(
      'selectedPath?: string | null;',
    );
  });

  it('wires FindReplaceBar search state and TableToolbar table actions', () => {
    expect(source).toContain('FindReplaceBar');
    expect(source).toMatch(/matchCount=\{/);
    expect(source).toMatch(/truncated=\{/);
    expect(source).toMatch(/isRawMode=\{/);
    expect(source).toContain('wb.rawSearchMatches');
    expect(source).toContain('wb.searchTruncated');

    for (const prop of [
      'onFilterColumnChange=',
      'onAddColumn=',
      'onDeleteColumn=',
      'onInsertRowAbove=',
      'onInsertRowBelow=',
      'onDuplicateRows=',
      'onDeleteRows=',
    ]) {
      expect(source, prop).toContain(prop);
    }
    for (const method of [
      'wb.setTableColumnFilter',
      'wb.addTableColumn',
      'wb.deleteTableColumn',
      'wb.insertTableRowAbove',
      'wb.insertTableRowBelow',
      'wb.duplicateSelectedTableRows',
      'wb.deleteSelectedTableRows',
    ]) {
      expect(source, method).toContain(method);
    }
  });

  it('mounts every built-in view through mountSvelteView without $state prop mirrors', () => {
    for (const component of [
      'ExplorerEditorsView',
      'OutlineView',
      'RecentFilesView',
      'TimelinePanel',
      'ExtensionsSidebarView',
      'NodeInspectorPanel',
      'ProblemsPanel',
      'OutputPanel',
      'StartSurface',
    ]) {
      expect(source, component).toContain(`mountSvelteView(${component}`);
    }
    for (const proxy of [
      'inspectorPanelProps',
      'problemsPanelProps',
      'explorerEditorsProps',
      'explorerOutlineProps',
      'recentFilesViewProps',
      'startSurfaceProps',
      'timelinePanelProps',
      'extensionsSidebarProps',
      'outputPanelProps',
    ]) {
      expect(source, proxy).not.toContain(proxy);
    }
    expect(source).not.toContain('fromSignal(wb.documentOutline)');
    expect(source).toContain('read(wb.documentOutline)');
  });

  it('wires flattenNestedPaths and onToggleFlattenNestedPaths onto TableToolbar', () => {
    expect(source).toContain(
      'flattenNestedPaths={activeTableInfo()!.flattenNestedPaths ?? false}',
    );
    expect(source).toContain('onToggleFlattenNestedPaths=');
    expect(source).toContain('wb.toggleTableFlattenNestedPaths');
    expect(source).toMatch(
      /<TableToolbar[\s\S]*?onToggleFlattenNestedPaths=\{/,
    );
  });

  it('renders external file change banner with localized messages and actions', () => {
    expect(source).toContain("hasOpenDocument() && activeTabExternalChange() !== 'none'");
    expect(source).toContain('tt-ext-change-banner');
    expect(source).toContain('tt-ext-change-banner--removed');
    expect(source).toContain('role="status"');
    expect(source).toContain('aria-live="polite"');
    expect(source).toContain("renderIconSvg('alert', 12)");
    expect(source).toContain("'This file changed on disk.'");
    expect(source).toContain("'此文件已在磁盘上被外部修改。'");
    expect(source).toContain("'This file was removed or moved on disk.'");
    expect(source).toContain("'此文件已在磁盘上被删除或移动。'");
    expect(source).toContain("wb.reloadActiveTabFromDisk()");
    expect(source).toContain("wb.openExternalChangeDiff()");
    expect(source).toContain("wb.dismissExternalChange()");
    expect(source).toContain("isEn ? 'Reload' : '重新加载'");
    expect(source).toContain("isEn ? 'Diff' : '对比差异'");
    expect(source).toContain("isEn ? 'Keep Local' : '保留本地版本'");
  });
});

describe('Wave 5D-4 app.css sharp styling', () => {
  const source = readSource('app.css');

  it('preserves the extra-properties popover contract', () => {
    const block = /\.tt-extra-popover\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(block).toBeDefined();
    expect(block).toContain('z-index: var(--tt-z-menu, 940)');
    expect(block).toContain('box-shadow: none');
  });

  it('styles split sash with crisp accent hover and no radius/shadow', () => {
    expect(source).toMatch(/\.tt-json-split-sash\s*\{[^}]*background:\s*var\(--tt-border\);[^}]*border-radius:\s*0px;[^}]*box-shadow:\s*none;/s);
    expect(source).toMatch(/\.tt-json-split-sash:hover,\s*\.tt-json-split-sash:active\s*\{[^}]*background:\s*var\(--tt-selection, var\(--tt-cursor-accent\)\);/s);
    const viewport = readSource('json-viewport.ts');
    expect(viewport).not.toContain('splitSash.style.background');
    expect(viewport).not.toContain('fixBtn.style.border =');
    expect(viewport).not.toContain('fixBtn.style.background =');
    expect(viewport).not.toContain('fixBtn.style.color =');
  });

  it('styles canvas hover card and children on popover layer with sharp corners', () => {
    const card = /\.tt-canvas-hover-card\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(card).toBeDefined();
    expect(card).toContain('z-index: var(--tt-z-popover, 920)');
    expect(card).toContain('border-radius: 0px');
    expect(card).toContain('box-shadow: none');
    for (const cls of [
      '.tt-canvas-hover-head',
      '.tt-canvas-hover-badge',
      '.tt-canvas-hover-message',
      '.tt-canvas-hover-fix',
      '.tt-canvas-hover-schema',
      '.tt-canvas-hover-schema-title',
      '.tt-canvas-hover-schema-types',
      '.tt-canvas-hover-schema-description',
      '.tt-canvas-hover-footer',
    ]) {
      expect(source).toContain(`${cls} {`);
    }
    expect(source).toMatch(/\.tt-canvas-hover-fix:hover\s*\{[^}]*background:\s*var\(--tt-hue-amber-bg\);/s);
  });

  it('styles external change banner compactly with amber and removed red variants', () => {
    const banner = /\.tt-ext-change-banner\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(banner).toBeDefined();
    expect(banner).toContain('min-height: 24px');
    expect(banner).toContain('border-bottom: 1px solid var(--tt-hue-amber-stroke)');
    expect(banner).toContain('border-left: 2px solid var(--tt-hue-amber-fg)');
    expect(banner).toContain('background: var(--tt-hue-amber-bg)');
    expect(banner).toContain('border-radius: 0px');
    expect(banner).toContain('box-shadow: none');
    const removed = /\.tt-ext-change-banner--removed\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(removed).toBeDefined();
    expect(removed).toContain('var(--tt-hue-red-stroke)');
    expect(removed).toContain('var(--tt-hue-red-fg)');
    expect(removed).toContain('var(--tt-hue-red-bg)');
    for (const cls of [
      '.tt-ext-change-icon',
      '.tt-ext-change-text',
      '.tt-ext-change-actions',
      '.tt-ext-change-btn',
      '.tt-ext-change-btn--primary',
    ]) {
      expect(source).toContain(`${cls} {`);
    }
  });

  it('keeps zero non-none box-shadows and non-zero radii across web sources', () => {
    for (const file of [
      'app.css',
      'JsonWorkbenchApp.svelte',
      'components/OutlineView.svelte',
      'components/ProblemsPanel.svelte',
      'components/FindReplaceBar.svelte',
      'components/TableToolbar.svelte',
      'components/ExplorerEditorsView.svelte',
    ]) {
      const text = readSource(file);
      const shadows = [...text.matchAll(/box-shadow\s*:\s*([^;]+);/g)]
        .map((match) => match[1]?.trim() ?? '')
        .filter((value) => value !== 'none');
      expect(shadows).toEqual([]);
      const allowedRadii = new Set([
        '0px',
        '0',
        'var(--tt-radius)',
        'var(--tt-radius, 0px)',
        'var(--tt-radius-dot)',
        'var(--tt-radius-dot, 9999px)',
      ]);
      const radii = [...text.matchAll(/border-radius\s*:\s*([^;]+);/g)]
        .map((match) => match[1]?.trim() ?? '')
        .filter((value) => !allowedRadii.has(value));
      expect(radii).toEqual([]);
    }
  });
});
