<script lang="ts">
  import { mount, unmount, untrack } from 'svelte';
  import { FocusLayer } from '@typetree/core';
  import type { Disposer } from '@typetree/kernel';
  import {
    BUILTIN_SCHEMA_CATALOG,
    type JsonLensMode,
  } from '@typetree/plugin-json';
  import {
    DiffModal,
    Workbench,
    createThemeService,
    fromSignal,
    isEditableEventTarget,
    renderIconSvg,
    type ThemeService,
  } from '@typetree/ui-shell';
  import {
    FindReplaceBar,
    JsTransformModal,
    NodeInspectorPanel,
    PluginManagerModal,
    ProblemsPanel,
    RenameColumnModal,
    SettingsModal,
    TableToolbar,
    type ColumnRenameConflictStrategy,
    type FindReplaceMode,
    type FindReplaceScope,
    type NodeInspectorSummary,
    type NodeSwitchTargetType,
    type ProblemItemView,
    type SettingsModalValues,
    type TableExportFormat,
  } from './components/index.js';
  import { attachWindowFileDrop } from './workspace/index.js';
  import {
    createJsonWorkbenchState,
    type WorkbenchViewMode,
  } from './json-workbench-state.js';
  import { mountJsonWorkbenchViewport } from './json-viewport.js';

  interface Props {
    theme?: ThemeService;
  }

  let { theme: propTheme }: Props = $props();

  const theme = untrack(() => propTheme) ?? createThemeService('dark');
  const wb = createJsonWorkbenchState(theme);

  // Core workbench signals
  const fileName = fromSignal(wb.fileName);
  const formatLabel = fromSignal(wb.formatLabel);
  const dirty = fromSignal(wb.dirty);
  const viewMode = fromSignal(wb.viewMode);
  const frameMs = fromSignal(wb.frameMs);
  const locale = fromSignal(wb.locale);
  const timeline = fromSignal(wb.timeline);
  const diagnostics = fromSignal(wb.diagnostics);
  const selectedPath = fromSignal(wb.selectedPath);
  const selectionSummary = fromSignal(wb.selectionSummary);
  const rev = fromSignal(wb.rev);
  const store = fromSignal(wb.store);

  // Multi-tab, Breadcrumbs, Table & Zoom signals
  const tabs = fromSignal(wb.tabs);
  const tabPresets = fromSignal(wb.tabPresets);
  const breadcrumbs = fromSignal(wb.breadcrumbs);
  const drillLabel = fromSignal(wb.drillLabel);
  const activeContainerId = fromSignal(wb.activeContainerId);
  const activeContainerLensMode = fromSignal(wb.activeContainerLensMode);
  const activeTableInfo = fromSignal(wb.activeTableInfo);
  const zoomPercent = fromSignal(wb.zoomPercent);
  const settings = fromSignal(wb.settings);
  const shortcuts = fromSignal(wb.shortcuts);
  const slowPlugin = fromSignal(wb.slowPlugin);

  // Search & Replace signals
  const searchOpen = fromSignal(wb.searchOpen);
  const replaceOpen = fromSignal(wb.replaceOpen);
  const searchQuery = fromSignal(wb.searchQuery);
  const replaceText = fromSignal(wb.replaceText);
  const searchMode = fromSignal(wb.searchMode);
  const searchScope = fromSignal(wb.searchScope);
  const searchCaseSensitive = fromSignal(wb.searchCaseSensitive);
  const replacePreserveType = fromSignal(wb.replacePreserveType);
  const searchMatches = fromSignal(wb.searchMatches);
  const searchActiveIndex = fromSignal(wb.searchActiveIndex);
  const searchError = fromSignal(wb.searchError);

  // Inspector & Schema signals
  const activeSchemaUri = fromSignal(wb.activeSchemaUri);
  const selectedSchemaType = fromSignal(wb.selectedSchemaType);
  const missingRequiredKeys = fromSignal(wb.missingRequiredKeys);
  const selectedNodeStats = fromSignal(wb.selectedNodeStats);
  const selectedNodeVariants = fromSignal(wb.selectedNodeVariants);

  // Modals signals
  const diffModalOpen = fromSignal(wb.diffModalOpen);
  const diffBaselineText = fromSignal(wb.diffBaselineText);
  const diffCurrentText = fromSignal(wb.diffCurrentText);
  const settingsModalOpen = fromSignal(wb.settingsModalOpen);
  const pluginManagerModalOpen = fromSignal(wb.pluginManagerModalOpen);
  const jsTransformModalOpen = fromSignal(wb.jsTransformModalOpen);
  const jsTransformExpression = fromSignal(wb.jsTransformExpression);
  const jsTransformPreview = fromSignal(wb.jsTransformPreview);
  const renameColumnModalState = fromSignal(wb.renameColumnModalState);
  const renameColumnConflictCount = fromSignal(wb.renameColumnConflictCount);

  // PluginManager reactive signals
  const installedPlugins = fromSignal(wb.pluginManager.plugins);
  const pluginIndexes = fromSignal(wb.pluginManager.indexes);
  const pluginSafeMode = fromSignal(wb.pluginManager.safeMode);
  const pluginLoading = fromSignal(wb.pluginManager.loading);

  let dropOverlayActive = $state(false);

  const isEn = $derived(locale().toLowerCase().startsWith('en'));
  const activePluginCount = $derived(
    installedPlugins().filter((p) => p.status === 'active').length,
  );
  const schemaOptions = BUILTIN_SCHEMA_CATALOG.map((entry) => ({
    uri: entry.uri,
    name: entry.name,
  }));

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

  const containerLensOptions: readonly {
    readonly id: JsonLensMode;
    readonly label: string;
    readonly labelZh: string;
  }[] = [
    { id: 'auto', label: 'Auto', labelZh: '自动' },
    { id: 'block', label: 'Block', labelZh: '块' },
    { id: 'table', label: 'Table', labelZh: '表格' },
    { id: 'matrix', label: 'Matrix', labelZh: '矩阵' },
  ];

  // Reactive $state props proxies for Svelte 5 mounted subtrees (InspectorDock & Viewport FindReplaceBar)
  const inspectorPanelProps = $state<{
    node: NodeInspectorSummary | null;
    activeSchemaUri: string | null;
    schemaOptions: readonly { readonly uri: string; readonly name: string }[];
    evaluatedSchema: ReturnType<typeof selectedSchemaType>;
    missingRequiredKeys: readonly string[];
    variants: ReturnType<typeof selectedNodeVariants>;
    portal: typeof wb.ui.portal;
    locale: string;
    onCopyPath: (path: string) => void;
    onCopyPointer: (pointer: string) => void;
    onSwitchType: (target: NodeSwitchTargetType) => void;
    onSelectSchema: (uri: string | null) => void;
    onInsertMissingKey: (key: string) => void;
    onSwitchVariant: (variant: ReturnType<typeof selectedNodeVariants>[number]) => void;
  }>({
    node: null,
    activeSchemaUri: null,
    schemaOptions,
    evaluatedSchema: null,
    missingRequiredKeys: [],
    variants: [],
    portal: wb.ui.portal,
    locale: 'zh-CN',
    onCopyPath: (path) => {
      void navigator.clipboard?.writeText(path).catch(() => {});
      wb.ui.notify(isEn ? `Copied ${path}` : `已复制 ${path}`, { hue: 'cyan' });
    },
    onCopyPointer: (pointer) => {
      const value = pointer || '/';
      void navigator.clipboard?.writeText(value).catch(() => {});
      wb.ui.notify(isEn ? `Copied ${value}` : `已复制 ${value}`, { hue: 'cyan' });
    },
    onSwitchType: (target) => wb.switchSelectedNodeType(target),
    onSelectSchema: (uri) => wb.setActiveSchemaUri(uri),
    onInsertMissingKey: (key) => {
      const stats = wb.selectedNodeStats.peek();
      if (stats === null) return;
      const reader = wb.store.peek().reader;
      const nodeId = stats.nodeId;
      const mappingId =
        reader.exists(nodeId) && reader.kind(nodeId) === 3
          ? nodeId
          : reader.parent(nodeId);
      wb.insertMissingRequiredKey(mappingId, key);
    },
    onSwitchVariant: (variant) => wb.switchSelectedVariant(variant.schema),
  });

  const problemsPanelProps = $state<{
    problems: readonly ProblemItemView[];
    locale: string;
    onJump: (nodeId: number) => void;
    onQuickFix: (item: ProblemItemView) => void;
  }>({
    problems: [],
    locale: 'zh-CN',
    onJump: (nodeId) => wb.revealNode(nodeId),
    onQuickFix: (item) => wb.applyDiagnosticQuickFix(item),
  });

  const findBarProps = $state<{
    open: boolean;
    replaceOpen: boolean;
    query: string;
    replacement: string;
    mode: FindReplaceMode;
    scope: FindReplaceScope;
    caseSensitive: boolean;
    preserveType: boolean;
    matchCount: number;
    activeIndex: number;
    error: string | null;
    focusStack: typeof wb.focusStack;
    locale: string;
    onQueryChange: (q: string) => void;
    onReplacementChange: (r: string) => void;
    onModeChange: (m: FindReplaceMode) => void;
    onScopeChange: (s: FindReplaceScope) => void;
    onCaseSensitiveChange: (v: boolean) => void;
    onPreserveTypeChange: (v: boolean) => void;
    onToggleReplace: () => void;
    onStep: (delta: 1 | -1) => void;
    onReplaceOne: () => void;
    onReplaceAll: () => void;
    onClose: () => void;
  }>({
    open: false,
    replaceOpen: false,
    query: '',
    replacement: '',
    mode: 'text',
    scope: 'all',
    caseSensitive: false,
    preserveType: true,
    matchCount: 0,
    activeIndex: 0,
    error: null,
    focusStack: wb.focusStack,
    locale: 'zh-CN',
    onQueryChange: (q) => {
      wb.setSearchQuery(q);
      if (q.startsWith('$') && wb.searchMode.peek() !== 'jsonpath') {
        wb.setSearchMode('jsonpath');
      } else if (!q.startsWith('$') && wb.searchMode.peek() === 'jsonpath') {
        wb.setSearchMode('text');
      }
    },
    onReplacementChange: (r) => wb.setReplaceText(r),
    onModeChange: (m) => wb.setSearchMode(m),
    onScopeChange: (s) => wb.setSearchScope(s),
    onCaseSensitiveChange: (v) => wb.setSearchCaseSensitive(v),
    onPreserveTypeChange: (v) => wb.setReplacePreserveType(v),
    onToggleReplace: () => wb.toggleReplaceOpen(),
    onStep: (delta) => wb.stepSearchMatch(delta),
    onReplaceOne: () => wb.replaceCurrentMatch(),
    onReplaceAll: () => wb.replaceAllMatches(),
    onClose: () => wb.closeSearch(),
  });

  // Keep mounted component props synchronized with workbench signals
  $effect(() => {
    inspectorPanelProps.node = selectedNodeStats();
    inspectorPanelProps.activeSchemaUri = activeSchemaUri();
    inspectorPanelProps.evaluatedSchema = selectedSchemaType();
    inspectorPanelProps.missingRequiredKeys = missingRequiredKeys();
    inspectorPanelProps.variants = selectedNodeVariants();
    inspectorPanelProps.locale = locale();
  });

  $effect(() => {
    problemsPanelProps.problems = diagnostics();
    problemsPanelProps.locale = locale();
  });

  $effect(() => {
    findBarProps.open = searchOpen();
    findBarProps.replaceOpen = replaceOpen();
    findBarProps.query = searchQuery();
    findBarProps.replacement = replaceText();
    findBarProps.mode = searchMode();
    findBarProps.scope = searchScope();
    findBarProps.caseSensitive = searchCaseSensitive();
    findBarProps.preserveType = replacePreserveType();
    findBarProps.matchCount = searchMatches().length;
    findBarProps.activeIndex = searchActiveIndex();
    findBarProps.error = searchError();
    findBarProps.locale = locale();
  });

  // Stable mount callbacks so InspectorDock never remounts when badges update
  function mountInspectorTab(el: HTMLElement): Disposer {
    const instance = mount(NodeInspectorPanel, {
      target: el,
      props: inspectorPanelProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  function mountProblemsTab(el: HTMLElement): Disposer {
    const instance = mount(ProblemsPanel, {
      target: el,
      props: problemsPanelProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  // Register Right InspectorDock tabs cleanly (register new BEFORE disposing old so active tab never flickers or remounts)
  let prevInspectorTabDispose: Disposer | null = null;
  let prevProblemsTabDispose: Disposer | null = null;

  $effect(() => {
    const titleInspector = isEn ? 'Inspector' : '检查器';
    const nextDispose = wb.ui.registerInspectorTab({
      id: 'inspector',
      title: titleInspector,
      icon: 'code',
      order: 10,
      mount: mountInspectorTab,
    });
    const oldDispose = prevInspectorTabDispose;
    prevInspectorTabDispose = nextDispose;
    oldDispose?.();
  });

  $effect(() => {
    const titleProblems = isEn ? 'Problems' : '问题';
    const diags = diagnostics();
    const diagCount = diags.length;
    const hasErrors = diags.some((d) => d.severity === 'error');
    const nextDispose = wb.ui.registerInspectorTab({
      id: 'problems',
      title: titleProblems,
      icon: 'alert',
      order: 20,
      badge: diagCount > 0 ? String(diagCount) : undefined,
      badgeHue: diagCount > 0 ? (hasErrors ? 'red' : 'amber') : undefined,
      mount: mountProblemsTab,
    });
    const oldDispose = prevProblemsTabDispose;
    prevProblemsTabDispose = nextDispose;
    oldDispose?.();
  });

  $effect(() => {
    return () => {
      prevInspectorTabDispose?.();
      prevInspectorTabDispose = null;
      prevProblemsTabDispose?.();
      prevProblemsTabDispose = null;
    };
  });

  // Open right InspectorDock by default on wide desktop screens
  $effect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1120) {
      wb.ui.setInspectorOpen(true);
    }
  });

  // DiffModal FocusStack registration (Escape closes cleanly)
  $effect(() => {
    if (!diffModalOpen()) return;
    const pop = wb.focusStack.push({
      id: 'json-workbench:diff-modal',
      layer: FocusLayer.Modal,
      onKey: (ev) => {
        if (ev.key === 'Escape') {
          wb.closeDiffModal();
          return true;
        }
        return false;
      },
      onCancel: () => wb.closeDiffModal(),
    });
    return () => pop();
  });

  // Full-window Drag-and-Drop file import
  $effect(() => {
    if (typeof window === 'undefined') return;
    return attachWindowFileDrop(
      window,
      (files) => {
        dropOverlayActive = false;
        wb.openDroppedFiles(files);
      },
      (dragging) => {
        dropOverlayActive = dragging;
      },
    );
  });

  // Commercial global shortcuts (respecting composedPath editable firewall!)
  $effect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.isComposing) return;
      const mod = ev.ctrlKey || ev.metaKey;
      const key = ev.key.toLowerCase();

      if (mod && key === ',') {
        ev.preventDefault();
        if (wb.settingsModalOpen.peek()) wb.closeSettingsModal();
        else wb.openSettingsModal();
        return;
      }

      if (mod && ev.shiftKey && key === 'x') {
        ev.preventDefault();
        if (wb.pluginManagerModalOpen.peek()) wb.closePluginManagerModal();
        else wb.openPluginManagerModal();
        return;
      }

      if (mod && ev.shiftKey && key === 'd') {
        ev.preventDefault();
        if (wb.diffModalOpen.peek()) wb.closeDiffModal();
        else wb.openDiffModal();
        return;
      }

      if (mod && !ev.shiftKey && !ev.altKey && key === 'i') {
        if (isEditableEventTarget(ev)) return;
        ev.preventDefault();
        wb.ui.toggleInspector();
        return;
      }

      if (mod && ev.altKey && key === 'n') {
        ev.preventDefault();
        wb.newTab();
        return;
      }

      if (mod && !ev.shiftKey && key === 'h') {
        ev.preventDefault();
        wb.openReplace();
        return;
      }

      if (
        !mod &&
        !ev.altKey &&
        ev.key === '?' &&
        !isEditableEventTarget(ev) &&
        (wb.focusStack.activeLayer.peek() ?? FocusLayer.CanvasNav) <=
          FocusLayer.EdgeInsert
      ) {
        ev.preventDefault();
        wb.openShortcutsModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Dispose workbench on unmount
  $effect(() => {
    return () => wb.dispose();
  });

  function mountViewport(host: HTMLElement): Disposer {
    const disposeViewport = mountJsonWorkbenchViewport(host, wb);
    const findHost = host.ownerDocument.createElement('div');
    findHost.className = 'tt-find-overlay-host';
    host.appendChild(findHost);
    const findInstance = mount(FindReplaceBar, {
      target: findHost,
      props: findBarProps,
    });
    return () => {
      void unmount(findInstance);
      findHost.remove();
      disposeViewport();
    };
  }

  function handleDiagnosticStatusClick(): void {
    wb.ui.setInspectorActiveTab('problems');
    wb.ui.setInspectorOpen(true);
    wb.jumpToFirstDiagnostic();
  }

  function handleCopyBreadcrumbPath(): void {
    const path = selectedPath();
    void navigator.clipboard?.writeText(path).catch(() => {});
    wb.ui.notify(isEn ? `Copied ${path}` : `已复制 ${path}`, { hue: 'cyan' });
  }

  function handleSettingsChange(next: SettingsModalValues): void {
    wb.updateSettings(next);
  }

  function handleTableExport(format: TableExportFormat): void {
    if (activeTableInfo() === null) return;
    wb.exportActiveTable(format);
  }

  async function handleInstallSpec(spec: string): Promise<void> {
    await wb.pluginManager.install(spec);
  }

  async function handleInstallIndexEntry(
    indexUrl: string,
    pluginId: string,
  ): Promise<void> {
    await wb.pluginManager.install({
      kind: 'index',
      indexUrl,
      pluginId,
    });
  }

  async function handleInstallInline(
    id: string,
    name: string,
    code: string,
  ): Promise<void> {
    await wb.pluginManager.installInline(id, code, { name });
  }

  async function handleEnablePlugin(id: string): Promise<void> {
    await wb.pluginManager.enable(id);
  }

  async function handleDisablePlugin(id: string): Promise<void> {
    await wb.pluginManager.disable(id);
  }

  async function handleReloadPlugin(id: string): Promise<void> {
    await wb.pluginManager.reload(id);
  }

  async function handleUninstallPlugin(id: string): Promise<void> {
    await wb.pluginManager.uninstall(id);
  }

  async function handleToggleSafeMode(enabled: boolean): Promise<void> {
    await wb.pluginManager.setSafeMode(enabled);
  }

  async function handleAddIndex(url: string): Promise<void> {
    await wb.pluginManager.addIndex(url);
  }

  function handleApplyRenameColumn(
    newKey: string,
    strategy: ColumnRenameConflictStrategy,
  ): void {
    wb.applyRenameColumn(newKey, strategy);
  }
</script>

<div class="tt-json-app">
  <Workbench
    service={wb.ui}
    fileName={fileName()}
    dirty={dirty()}
    formatLabel={formatLabel()}
    selectedPath={selectedPath()}
    selectionSummary={selectionSummary()}
    diagnosticCount={diagnostics().length}
    frameMs={frameMs()}
    slowPlugin={slowPlugin()}
    locale={locale()}
    timeline={timeline()}
    {timelineEmptyText}
    {fileActions}
    shortcuts={shortcuts()}
    tabs={tabs()}
    tabPresets={tabPresets()}
    onSelectTab={(id) => wb.selectTab(id)}
    onCloseTab={(id) => wb.closeTab(id)}
    onNewTab={() => wb.newTab()}
    onSelectPreset={(presetId) => wb.openPresetInTab(presetId)}
    onClickTabDirty={() => wb.openDiffModal()}
    breadcrumbs={breadcrumbs()}
    drillLabel={drillLabel()}
    onSelectBreadcrumb={(id) => wb.selectBreadcrumb(id)}
    onExitDrill={() => wb.exitDrill()}
    onCopyBreadcrumbPath={handleCopyBreadcrumbPath}
    zoomPercent={zoomPercent()}
    onZoomIn={() => wb.zoomIn()}
    onZoomOut={() => wb.zoomOut()}
    onZoomReset={() => wb.zoomReset()}
    onZoomFit={() => wb.zoomFit()}
    {mountViewport}
    onJumpHistory={(r, isRedo, steps) => wb.jumpHistory(r, isRedo, steps)}
    onOpenCommander={(anchor) => wb.openCommandPalette(anchor)}
    onDiagnosticClick={handleDiagnosticStatusClick}
    onToggleLocale={() => wb.toggleLocale()}
  >
    {#snippet headerLeftActions()}
      <div class="tt-wb-seg" role="group" aria-label={isEn ? 'View mode' : '视图模式'}>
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
        title={isEn ? 'Find & Replace (Ctrl+F / Ctrl+H)' : '查找替换 (Ctrl+F / Ctrl+H)'}
        onclick={() => (searchOpen() ? wb.closeSearch() : wb.openSearch())}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('search', 12)}
        </span>
        <span>{isEn ? 'Find' : '搜索'}</span>
      </button>
      <button
        type="button"
        class={`tt-wb-btn${jsTransformModalOpen() ? ' is-active' : ''}`}
        title={isEn ? 'JS Transform (Ctrl+Shift+T)' : 'JS 变换 (Ctrl+Shift+T)'}
        onclick={() => wb.openJsTransformModal()}
      >
        <span>JS</span>
      </button>
      <button
        type="button"
        class={`tt-wb-btn${diffModalOpen() ? ' is-active' : ''}${dirty() ? ' is-dirty' : ''}`}
        title={isEn ? 'Dirty-Span Diff (Ctrl+Shift+D)' : '最小差异预览 (Ctrl+Shift+D)'}
        onclick={() => wb.openDiffModal()}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('diff', 12)}
        </span>
        <span>{isEn ? 'Diff' : '差异'}</span>
      </button>
      <button
        type="button"
        class={`tt-wb-btn${pluginManagerModalOpen() ? ' is-active' : ''}`}
        title={isEn ? 'Plugin Manager (Ctrl+Shift+X)' : '插件管理 (Ctrl+Shift+X)'}
        onclick={() => wb.openPluginManagerModal()}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('plug', 12)}
        </span>
        <span>{isEn ? 'Plugins' : '插件'}</span>
        {#if activePluginCount > 0}
          <span class="tt-wb-count">{activePluginCount}</span>
        {/if}
      </button>
      <button
        type="button"
        class={`tt-wb-btn tt-wb-btn--icon${settingsModalOpen() ? ' is-active' : ''}`}
        title={isEn ? 'Settings (Ctrl+,)' : '设置 (Ctrl+,)'}
        aria-label={isEn ? 'Settings' : '设置'}
        onclick={() => wb.openSettingsModal()}
      >
        {@html renderIconSvg('settings', 12)}
      </button>
      <button
        type="button"
        class="tt-wb-btn"
        title={isEn ? 'Save (Ctrl+S)' : '保存 (Ctrl+S)'}
        onclick={() => void wb.saveFile(false)}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('save', 12)}
        </span>
        <span>{isEn ? 'Save' : '保存'}</span>
      </button>
    {/snippet}

    {#snippet breadcrumbRightActions()}
      {#if activeContainerId() !== null}
        <div
          class="tt-bc-lens-group"
          role="group"
          aria-label={isEn ? 'Container lens' : '容器视图'}
        >
          {#each containerLensOptions as opt (opt.id)}
            <button
              type="button"
              class={`tt-bc-lens-btn${activeContainerLensMode() === opt.id ? ' is-active' : ''}`}
              aria-pressed={activeContainerLensMode() === opt.id}
              onclick={() => wb.setSelectedContainerLensMode(opt.id)}
            >
              {isEn ? opt.label : opt.labelZh}
            </button>
          {/each}
        </div>
      {/if}
      <button
        type="button"
        class="tt-bc-action-btn"
        title={isEn ? 'Fold all containers' : '全部折叠'}
        onclick={() => wb.foldAll(1)}
      >
        {@html renderIconSvg('folder-minus', 11)}
      </button>
      <button
        type="button"
        class="tt-bc-action-btn"
        title={isEn ? 'Unfold all containers' : '全部展开'}
        onclick={() => wb.unfoldAll()}
      >
        {@html renderIconSvg('folder-plus', 11)}
      </button>
    {/snippet}

    {#snippet tableToolbar()}
      {#if activeTableInfo() !== null && viewMode() !== 'raw'}
        <TableToolbar
          tableLabel={activeTableInfo()!.tableLabel}
          visibleRows={activeTableInfo()!.visibleRows}
          totalRows={activeTableInfo()!.totalRows}
          filterQuery={activeTableInfo()!.filterQuery}
          sort={activeTableInfo()!.sort}
          columns={activeTableInfo()!.columns}
          showSummaryRow={activeTableInfo()!.showSummaryRow}
          portal={wb.ui.portal}
          locale={locale()}
          onFilterChange={(q) => wb.setTableFilter(activeTableInfo()!.tableId, q)}
          onAddRow={() => wb.insertTableRow(activeTableInfo()!.tableId)}
          onToggleColumnHidden={(colKey) =>
            wb.toggleTableColumnHidden(activeTableInfo()!.tableId, colKey)}
          onMoveColumn={(colKey, dir) =>
            wb.moveTableColumn(activeTableInfo()!.tableId, colKey, dir)}
          onResetColumnWidths={() =>
            wb.resetTableColumnWidths(activeTableInfo()!.tableId)}
          onCommitSort={() => wb.commitTableSort(activeTableInfo()!.tableId)}
          onClearSort={() => wb.clearTableSort(activeTableInfo()!.tableId)}
          onToggleSummaryRow={() =>
            wb.toggleTableSummaryRow(activeTableInfo()!.tableId)}
          onExport={handleTableExport}
        />
      {/if}
    {/snippet}
  </Workbench>

  {#if diffModalOpen()}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div
      class="tt-diff-backdrop"
      role="presentation"
      onclick={(ev) => {
        if (ev.target === ev.currentTarget) wb.closeDiffModal();
      }}
    >
      <div
        class="tt-diff-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={isEn ? 'Dirty-Span Diff' : '最小差异对比'}
      >
        <DiffModal
          before={diffBaselineText()}
          after={diffCurrentText()}
          fileName={fileName()}
          summaryTags={[
            formatLabel(),
            dirty()
              ? isEn
                ? 'Modified'
                : '已修改'
              : isEn
                ? 'Clean'
                : '无变更',
          ]}
          confirmLabel={isEn ? 'Save' : '保存'}
          revertLabel={isEn ? 'Revert' : '还原'}
          cancelLabel={isEn ? 'Close' : '关闭'}
          onSave={() => {
            void wb.saveFile(false);
            wb.closeDiffModal();
          }}
          onRevert={() => {
            wb.revertToBaseline();
            wb.closeDiffModal();
          }}
          onCancel={() => wb.closeDiffModal()}
        />
      </div>
    </div>
  {/if}

  <SettingsModal
    open={settingsModalOpen()}
    settings={settings()}
    focusStack={wb.focusStack}
    locale={locale()}
    onChange={handleSettingsChange}
    onResetDefaults={() => wb.resetSettings()}
    onClose={() => wb.closeSettingsModal()}
  />

  <PluginManagerModal
    open={pluginManagerModalOpen()}
    plugins={installedPlugins()}
    indexes={pluginIndexes()}
    safeMode={pluginSafeMode()}
    loading={pluginLoading()}
    focusStack={wb.focusStack}
    locale={locale()}
    onInstallSpec={handleInstallSpec}
    onInstallIndexEntry={handleInstallIndexEntry}
    onInstallInline={handleInstallInline}
    onEnable={handleEnablePlugin}
    onDisable={handleDisablePlugin}
    onReload={handleReloadPlugin}
    onUninstall={handleUninstallPlugin}
    onToggleSafeMode={handleToggleSafeMode}
    onAddIndex={handleAddIndex}
    onClose={() => wb.closePluginManagerModal()}
  />

  <JsTransformModal
    open={jsTransformModalOpen()}
    expression={jsTransformExpression()}
    preview={jsTransformPreview()}
    focusStack={wb.focusStack}
    locale={locale()}
    onExpressionChange={(expr) => wb.setJsTransformExpression(expr)}
    onApply={(expr) => wb.applyJsTransform(expr)}
    onClose={() => wb.closeJsTransformModal()}
  />

  <RenameColumnModal
    open={renameColumnModalState() !== null}
    oldKey={renameColumnModalState()?.oldKey ?? ''}
    conflictCount={renameColumnConflictCount()}
    focusStack={wb.focusStack}
    locale={locale()}
    onKeyPreview={(candidate) => wb.previewRenameColumnKey(candidate)}
    onApply={handleApplyRenameColumn}
    onClose={() => wb.closeRenameColumnModal()}
  />

  {#if dropOverlayActive}
    <div class="tt-drop-overlay" aria-live="polite">
      <div class="tt-drop-card">
        <span class="tt-drop-icon" aria-hidden="true">
          {@html renderIconSvg('upload', 20)}
        </span>
        <span class="tt-drop-title">
          {isEn
            ? 'Drop JSON / JSONC / CSV / TSV files to open'
            : '拖放 JSON / JSONC / CSV / TSV 文件以打开'}
        </span>
      </div>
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

  .tt-wb-btn.is-dirty {
    border-color: var(--tt-hue-amber-stroke);
    color: var(--tt-hue-amber-fg);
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

  .tt-wb-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 13px;
    height: 13px;
    padding: 0 3px;
    border-radius: var(--tt-radius);
    background: var(--tt-hue-cyan-bg);
    border: 1px solid var(--tt-hue-cyan-stroke);
    color: var(--tt-hue-cyan-fg);
    font-family: var(--tt-font-mono);
    font-size: 9px;
    line-height: 1;
  }

  .tt-bc-lens-group {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    padding: 1px;
    background: var(--tt-border);
    border-radius: var(--tt-radius);
  }

  .tt-bc-lens-btn {
    height: 16px;
    padding: 0 5px;
    border: 0;
    border-radius: var(--tt-radius);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 1;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-bc-lens-btn:hover {
    color: var(--tt-fg-bright);
    background: var(--tt-bg-hover);
  }

  .tt-bc-lens-btn.is-active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-bc-action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 16px;
    padding: 0;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    cursor: pointer;
    box-shadow: none;
  }

  .tt-bc-action-btn:hover {
    color: var(--tt-fg-bright);
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-hover);
  }

  .tt-diff-backdrop {
    position: fixed;
    inset: 0;
    z-index: 640;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: oklch(0 0 0 / 0.56);
    box-shadow: none;
  }

  .tt-diff-dialog {
    width: min(820px, 92vw);
    max-height: 82vh;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius);
    background: var(--tt-bg-elevated);
    overflow: hidden;
    box-shadow: none;
  }

  .tt-drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 800;
    display: flex;
    align-items: center;
    justify-content: center;
    background: oklch(0.14 0 0 / 0.78);
    border: 2px dashed var(--tt-selection);
    pointer-events: none;
  }

  .tt-drop-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 16px 24px;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 12px;
    box-shadow: none;
  }

  .tt-drop-icon {
    color: var(--tt-hue-cyan-fg);
  }

  :global(.tt-find-overlay-host) {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 420;
  }

  :global(.tt-find-overlay-host > *) {
    pointer-events: auto;
  }
</style>
