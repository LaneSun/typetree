<script lang="ts">
  import { untrack } from 'svelte';
  import { FocusLayer, effect as runEffect } from '@typetree/core';
  import type { Disposer } from '@typetree/kernel';
  import { BUILTIN_SCHEMA_CATALOG } from '@typetree/plugin-json';
  import {
    Workbench,
    createThemeService,
    fromSignal,
    renderIconSvg,
    type ThemeService,
  } from '@typetree/ui-shell';
  import {
    createJsonWorkbenchState,
    type SearchMode,
    type WorkbenchViewMode,
  } from './json-workbench-state.js';
  import { mountJsonWorkbenchViewport } from './json-viewport.js';

  interface Props {
    theme?: ThemeService;
  }

  let { theme: propTheme }: Props = $props();

  const theme = untrack(() => propTheme) ?? createThemeService('dark');
  const wb = createJsonWorkbenchState(theme);

  const fileName = fromSignal(wb.fileName);
  const dirty = fromSignal(wb.dirty);
  const viewMode = fromSignal(wb.viewMode);
  const frameMs = fromSignal(wb.frameMs);
  const locale = fromSignal(wb.locale);
  const timeline = fromSignal(wb.timeline);
  const diagnostics = fromSignal(wb.diagnostics);
  const selectedPath = fromSignal(wb.selectedPath);
  const selectionSummary = fromSignal(wb.selectionSummary);
  const drillBreadcrumbs = fromSignal(wb.drillBreadcrumbs);
  const searchOpen = fromSignal(wb.searchOpen);
  const searchQuery = fromSignal(wb.searchQuery);
  const searchMode = fromSignal(wb.searchMode);
  const searchMatches = fromSignal(wb.searchMatches);
  const searchActiveIndex = fromSignal(wb.searchActiveIndex);
  const searchError = fromSignal(wb.searchError);
  const rev = fromSignal(wb.rev);
  const store = fromSignal(wb.store);

  const isEn = $derived(locale().toLowerCase().startsWith('en'));
  const undoTitle = $derived.by(() => {
    locale();
    return wb.i18n.t('toolbar.undo');
  });
  const redoTitle = $derived.by(() => {
    locale();
    return wb.i18n.t('toolbar.redo');
  });
  const timelineEmptyText = $derived.by(() => {
    locale();
    return wb.i18n.t('timeline.empty');
  });

  const canUndo = $derived.by(() => {
    rev();
    store();
    return wb.store.peek().history.undoCount > 0;
  });

  const canRedo = $derived.by(() => {
    rev();
    store();
    return wb.store.peek().history.redoCount > 0;
  });

  const fileActions = $derived.by(() => {
    locale();
    return wb.getFileMenuActions();
  });

  const viewTabs = $derived.by(
    (): readonly {
      readonly id: WorkbenchViewMode;
      readonly label: string;
      readonly icon: 'blocks' | 'table' | 'code';
    }[] => {
      locale();
      return [
        { id: 'tree', label: wb.i18n.t('view.tree'), icon: 'blocks' },
        { id: 'table', label: wb.i18n.t('view.table'), icon: 'table' },
        { id: 'split', label: wb.i18n.t('view.split'), icon: 'code' },
        { id: 'raw', label: wb.i18n.t('view.raw'), icon: 'code' },
      ];
    },
  );

  // Register live Schema & Diagnostics panel inside Sidebar via official UiShellService!
  $effect(() => {
    const dispose = wb.ui.registerSidebarPanel({
      id: 'json-schema-panel',
      title: isEn ? 'Schema & Diagnostics' : 'Schema 与诊断',
      icon: 'code',
      order: 10,
      mount(container: HTMLElement): Disposer {
        const root = container.ownerDocument.createElement('div');
        root.className = 'tt-schema-panel';
        container.appendChild(root);

        const renderPanel = (): void => {
          const doc = container.ownerDocument;
          root.replaceChildren();

          // Schema Selector
          const selectRow = doc.createElement('div');
          selectRow.className = 'tt-schema-row';
          const select = doc.createElement('select');
          select.className = 'tt-schema-select';
          select.setAttribute('aria-label', 'Active JSON Schema');

          const noneOpt = doc.createElement('option');
          noneOpt.value = '';
          noneOpt.textContent = wb.locale.peek().startsWith('en')
            ? 'No Schema'
            : '无 Schema';
          select.appendChild(noneOpt);

          for (const entry of BUILTIN_SCHEMA_CATALOG) {
            const opt = doc.createElement('option');
            opt.value = entry.uri;
            opt.textContent = entry.name;
            select.appendChild(opt);
          }
          select.value = wb.activeSchemaUri.peek() ?? '';
          select.addEventListener('change', () => {
            wb.setActiveSchemaUri(select.value.length > 0 ? select.value : null);
          });
          selectRow.appendChild(select);
          root.appendChild(selectRow);

          // Selected Node Schema info + Missing Required quick-insert chips
          const evaluated = wb.selectedSchemaType.peek();
          const missing = wb.missingRequiredKeys.peek();
          if (evaluated !== null || missing.length > 0) {
            const infoBox = doc.createElement('div');
            infoBox.className = 'tt-schema-info';
            if (evaluated !== null) {
              const typeLine = doc.createElement('div');
              typeLine.className = 'tt-schema-meta';
              const parts: string[] = [];
              if (evaluated.types.length > 0) parts.push(evaluated.types.join('|'));
              if (evaluated.format !== undefined) parts.push(`@${evaluated.format}`);
              if (evaluated.uiHint?.widget !== undefined) {
                parts.push(`widget:${evaluated.uiHint.widget}`);
              }
              typeLine.textContent = parts.join(' · ') || 'schema';
              infoBox.appendChild(typeLine);
              if (evaluated.description !== undefined) {
                const desc = doc.createElement('div');
                desc.className = 'tt-schema-desc';
                desc.textContent = evaluated.description;
                infoBox.appendChild(desc);
              }
            }
            if (missing.length > 0) {
              const missWrap = doc.createElement('div');
              missWrap.className = 'tt-schema-missing';
              const label = doc.createElement('span');
              label.textContent = wb.locale.peek().startsWith('en')
                ? 'Missing required:'
                : '缺失必填键：';
              missWrap.appendChild(label);
              const sel = wb.selection.peek();
              const targetMapping =
                sel?.type === 'nodes'
                  ? sel.focusId
                  : sel?.type === 'cells'
                    ? sel.focus.rowId
                    : sel?.type === 'slot'
                      ? sel.parentId
                      : null;
              for (const reqKey of missing) {
                const chip = doc.createElement('button');
                chip.type = 'button';
                chip.className = 'tt-schema-req-chip';
                chip.textContent = `+ ${reqKey}`;
                chip.addEventListener('click', () => {
                  if (targetMapping !== null) {
                    const reader = wb.store.peek().reader;
                    const mappingId =
                      reader.exists(targetMapping) && reader.kind(targetMapping) === 3
                        ? targetMapping
                        : reader.parent(targetMapping);
                    wb.insertMissingRequiredKey(mappingId, reqKey);
                  }
                });
                missWrap.appendChild(chip);
              }
              infoBox.appendChild(missWrap);
            }
            root.appendChild(infoBox);
          }

          // Diagnostics list (click to jump!)
          const diags = wb.diagnostics.peek();
          const diagList = doc.createElement('div');
          diagList.className = 'tt-schema-diags';
          if (diags.length === 0) {
            const ok = doc.createElement('div');
            ok.className = 'tt-schema-ok';
            ok.textContent = wb.locale.peek().startsWith('en')
              ? '✓ Valid JSON & Schema'
              : '✓ JSON 与 Schema 校验通过';
            diagList.appendChild(ok);
          } else {
            for (const diag of diags.slice(0, 12)) {
              const row = doc.createElement('button');
              row.type = 'button';
              row.className = `tt-schema-diag tt-schema-diag--${diag.severity}`;
              const badge = doc.createElement('span');
              badge.className = 'tt-schema-diag-tag';
              badge.textContent =
                diag.source === 'syntax'
                  ? 'SYN'
                  : diag.source === 'duplicate'
                    ? 'DUP'
                    : 'SCH';
              const msg = doc.createElement('span');
              msg.className = 'tt-schema-diag-msg';
              msg.textContent = `${diag.path}: ${diag.message}`;
              row.title = `${diag.path} — ${diag.message}`;
              row.append(badge, msg);
              row.addEventListener('click', () => {
                wb.jumpToNode(diag.nodeId);
              });
              diagList.appendChild(row);
            }
          }
          root.appendChild(diagList);
        };

        const stopPanelEffect = runEffect(() => {
          wb.activeSchemaUri();
          wb.diagnostics();
          wb.selectedSchemaType();
          wb.missingRequiredKeys();
          wb.locale();
          renderPanel();
        });
        return () => {
          stopPanelEffect();
          root.remove();
        };
      },
    });
    return () => dispose();
  });

  // Search bar FocusStack integration so Escape cleanly closes Search!
  let searchInputEl: HTMLInputElement | undefined = $state();
  $effect(() => {
    if (!searchOpen()) return;
    const pop = wb.focusStack.push({
      id: 'json-workbench:search-bar',
      layer: FocusLayer.Overlay,
      onKey: (ev) => {
        if (ev.key === 'Escape') {
          wb.closeSearch();
          return true;
        }
        return false;
      },
      onCancel: () => wb.closeSearch(),
    });
    queueMicrotask(() => {
      searchInputEl?.focus();
      searchInputEl?.select();
    });
    return () => pop();
  });

  $effect(() => {
    return () => wb.dispose();
  });

  function mountViewport(host: HTMLElement): Disposer {
    return mountJsonWorkbenchViewport(host, wb);
  }

  function handleSearchKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      wb.closeSearch();
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      wb.stepSearchMatch(ev.shiftKey ? -1 : 1);
    }
  }

  function handleSearchInput(ev: Event): void {
    const val = (ev.currentTarget as HTMLInputElement).value;
    wb.setSearchQuery(val);
    if (val.startsWith('$') && searchMode() !== 'jsonpath') {
      wb.setSearchMode('jsonpath');
    } else if (!val.startsWith('$') && searchMode() === 'jsonpath') {
      wb.setSearchMode('text');
    }
  }
</script>

<div class="tt-json-app">
  <Workbench
    service={wb.ui}
    fileName={fileName()}
    dirty={dirty()}
    formatLabel="JSONC"
    selectedPath={selectedPath()}
    selectionSummary={selectionSummary()}
    diagnosticCount={diagnostics().length}
    frameMs={frameMs()}
    locale={locale()}
    timeline={timeline()}
    {timelineEmptyText}
    {fileActions}
    {mountViewport}
    onJumpHistory={(r, isRedo, steps) => wb.jumpHistory(r, isRedo, steps)}
    onOpenCommander={(anchor) => wb.openCommandPalette(anchor)}
    onDiagnosticClick={() => wb.jumpToFirstDiagnostic()}
    onToggleLocale={() => wb.toggleLocale()}
  >
    {#snippet headerLeftActions()}
      <div class="tt-wb-seg" role="group" aria-label="View mode">
        {#each viewTabs as tab (tab.id)}
          <button
            type="button"
            class={`tt-wb-btn${viewMode() === tab.id ? ' is-active' : ''}`}
            aria-pressed={viewMode() === tab.id}
            onclick={() => wb.setViewMode(tab.id)}
          >
            <span class="tt-wb-btn-icon" aria-hidden="true">
              {@html renderIconSvg(tab.icon, 12)}
            </span>
            <span>{tab.label}</span>
          </button>
        {/each}
      </div>

      <span class="tt-wb-sep" aria-hidden="true"></span>

      <button
        type="button"
        class="tt-wb-btn tt-wb-btn--icon"
        title={undoTitle}
        disabled={!canUndo}
        onclick={() => wb.jumpHistory(rev(), false, 1)}
      >
        {@html renderIconSvg('arrow-back', 12)}
      </button>
      <button
        type="button"
        class="tt-wb-btn tt-wb-btn--icon"
        title={redoTitle}
        disabled={!canRedo}
        onclick={() => wb.jumpHistory(rev(), true, 1)}
      >
        {@html renderIconSvg('arrow-forward', 12)}
      </button>
    {/snippet}

    {#snippet headerRightActions()}
      <button
        type="button"
        class={`tt-wb-btn${searchOpen() ? ' is-active' : ''}`}
        title="Ctrl+F"
        onclick={() => (searchOpen() ? wb.closeSearch() : wb.openSearch())}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('search', 12)}
        </span>
        <span>{isEn ? 'Find / $' : '搜索 / $'}</span>
      </button>
      <button
        type="button"
        class="tt-wb-btn"
        title="Ctrl+Shift+T"
        onclick={() => wb.openJsTransformModal()}
      >
        <span>{isEn ? 'JS' : 'JS 变换'}</span>
      </button>
      <button
        type="button"
        class="tt-wb-btn"
        title="Ctrl+S"
        onclick={() => wb.savePatchedDocument()}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('save', 12)}
        </span>
        <span>{isEn ? 'Save' : '保存'}</span>
      </button>
    {/snippet}
  </Workbench>

  {#if searchOpen()}
    <div class="tt-search-strip" role="search" aria-label="Search and JSONPath">
      <div class="tt-search-modes">
        {#each (['text', 'regex', 'jsonpath'] as readonly SearchMode[]) as m (m)}
          <button
            type="button"
            class={`tt-search-mode${searchMode() === m ? ' is-active' : ''}`}
            onclick={() => wb.setSearchMode(m)}
          >
            {m === 'text' ? 'Aa' : m === 'regex' ? '.*' : '$.'}
          </button>
        {/each}
      </div>
      <input
        bind:this={searchInputEl}
        type="text"
        class="tt-search-input"
        value={searchQuery()}
        placeholder={searchMode() === 'jsonpath'
          ? '$.services[?(@.latencyMs > 20)]'
          : isEn
            ? 'Search keys/values or $.jsonpath…'
            : '搜索键值或输入 $.jsonpath…'}
        oninput={handleSearchInput}
        onkeydown={handleSearchKeydown}
      />
      {#if searchError() !== null}
        <span class="tt-search-err" title={searchError() ?? ''}>ERR</span>
      {:else}
        <span class="tt-search-count">
          {searchMatches().length > 0
            ? `${Math.min(searchActiveIndex() + 1, searchMatches().length)}/${searchMatches().length}`
            : '0/0'}
        </span>
      {/if}
      <button
        type="button"
        class="tt-search-nav"
        aria-label="Previous match"
        onclick={() => wb.stepSearchMatch(-1)}
      >↑</button>
      <button
        type="button"
        class="tt-search-nav"
        aria-label="Next match"
        onclick={() => wb.stepSearchMatch(1)}
      >↓</button>
      <button
        type="button"
        class="tt-search-nav"
        aria-label="Close search"
        onclick={() => wb.closeSearch()}
      >×</button>
    </div>
  {/if}

  {#if drillBreadcrumbs().length > 0}
    <div class="tt-drill-strip" aria-label="Drill-down breadcrumbs">
      <button type="button" class="tt-drill-crumb" onclick={() => wb.jumpDrill(-1)}>
        $
      </button>
      {#each drillBreadcrumbs() as crumb, idx (crumb.nodeId)}
        <span class="tt-drill-sep">/</span>
        <button
          type="button"
          class="tt-drill-crumb"
          onclick={() => wb.jumpDrill(idx)}
        >
          {crumb.label}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .tt-json-app {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .tt-wb-seg {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    background: var(--tt-border);
    padding: 1px;
    border-radius: var(--tt-radius);
  }

  .tt-wb-sep {
    width: 1px;
    height: 14px;
    background: var(--tt-border);
    margin: 0 2px;
  }

  .tt-wb-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 18px;
    padding: 0 6px;
    border: 1px solid transparent;
    border-radius: var(--tt-radius);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 1;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-wb-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-wb-btn.is-active {
    background: var(--tt-selection-fill);
    border-color: var(--tt-selection);
    color: var(--tt-fg-bright);
  }

  .tt-wb-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .tt-wb-btn--icon {
    padding: 0 4px;
  }

  .tt-wb-btn-icon {
    display: inline-flex;
    align-items: center;
  }

  .tt-search-strip {
    position: fixed;
    top: 30px;
    right: 10px;
    z-index: 420;
    display: flex;
    align-items: center;
    gap: 3px;
    height: 24px;
    padding: 0 4px;
    background: var(--tt-bg-elevated);
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius);
    box-shadow: none;
  }

  .tt-search-modes {
    display: inline-flex;
    gap: 1px;
  }

  .tt-search-mode,
  .tt-search-nav {
    height: 18px;
    min-width: 20px;
    padding: 0 4px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius);
    background: var(--tt-bg);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-search-mode.is-active {
    background: var(--tt-selection-fill);
    border-color: var(--tt-selection);
    color: var(--tt-fg-bright);
  }

  .tt-search-input {
    width: 220px;
    height: 18px;
    padding: 0 5px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    outline: none;
    box-shadow: none;
  }

  .tt-search-input:focus {
    border-color: var(--tt-selection);
  }

  .tt-search-count {
    font-family: var(--tt-font-mono);
    font-size: 11px;
    color: var(--tt-fg-muted);
    min-width: 34px;
    text-align: center;
  }

  .tt-search-err {
    font-family: var(--tt-font-mono);
    font-size: 10px;
    padding: 1px 4px;
    border-radius: var(--tt-radius);
    background: oklch(0.46 0.18 25);
    color: #ffffff;
  }

  .tt-drill-strip {
    position: fixed;
    top: 30px;
    left: 230px;
    z-index: 400;
    display: flex;
    align-items: center;
    gap: 3px;
    height: 20px;
    padding: 0 6px;
    background: var(--tt-bg-elevated);
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    box-shadow: none;
  }

  .tt-drill-crumb {
    border: 0;
    background: transparent;
    color: var(--tt-hue-cyan-fg);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    cursor: pointer;
    padding: 0 2px;
  }

  .tt-drill-sep {
    color: var(--tt-fg-muted);
  }

  :global(.tt-schema-panel) {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 4px 6px;
    font-size: 11px;
  }

  :global(.tt-schema-select) {
    width: 100%;
    height: 20px;
    padding: 0 4px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    box-shadow: none;
  }

  :global(.tt-schema-info) {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 3px 4px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius);
    background: var(--tt-bg-sunken);
  }

  :global(.tt-schema-meta) {
    font-family: var(--tt-font-mono);
    color: var(--tt-hue-cyan-fg);
    font-size: 10px;
  }

  :global(.tt-schema-desc) {
    color: var(--tt-fg-muted);
    font-size: 10px;
  }

  :global(.tt-schema-missing) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px;
    margin-top: 2px;
    font-size: 10px;
    color: var(--tt-hue-amber-fg);
  }

  :global(.tt-schema-req-chip) {
    height: 16px;
    padding: 0 4px;
    border: 1px solid var(--tt-hue-amber-stroke);
    border-radius: var(--tt-radius);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    cursor: pointer;
    box-shadow: none;
  }

  :global(.tt-schema-diags) {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  :global(.tt-schema-ok) {
    color: var(--tt-hue-green-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    padding: 2px 0;
  }

  :global(.tt-schema-diag) {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    padding: 2px 4px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg);
    text-align: left;
    font-family: var(--tt-font-mono);
    font-size: 10px;
    cursor: pointer;
    box-shadow: none;
  }

  :global(.tt-schema-diag:hover) {
    background: var(--tt-bg-hover);
  }

  :global(.tt-schema-diag--error .tt-schema-diag-tag) {
    background: oklch(0.46 0.18 25);
    color: #ffffff;
  }

  :global(.tt-schema-diag--warning .tt-schema-diag-tag) {
    background: var(--tt-hue-amber-fill);
    color: var(--tt-hue-amber-fg);
  }

  :global(.tt-schema-diag-tag) {
    padding: 0 3px;
    border-radius: var(--tt-radius);
    font-size: 9px;
    flex-shrink: 0;
  }

  :global(.tt-schema-diag-msg) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
