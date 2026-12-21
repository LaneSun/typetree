<script lang="ts">
  import { mount, unmount, untrack } from 'svelte';
  import { FocusLayer } from '@typetree/core';
  import type { Disposer } from '@typetree/kernel';
  import { BUILTIN_SCHEMA_CATALOG } from '@typetree/plugin-json';
  import {
    MenuBar,
    MenuSurface,
    TimelinePanel,
    Workbench,
    createThemeService,
    fromSignal,
    isEditableEventTarget,
    renderIconSvg,
    type ActivityBarUtilityAction,
    type AnchorRect,
    type FileMenuAction,
    type MenuBarEntry,
    type ResolvedMenuEntry,
    type ThemeService,
    type TimelineItemView,
    type WorkbenchTabPreset,
    type WorkbenchTabView,
  } from '@typetree/ui-shell';
  import {
    ExplorerEditorsView,
    ExplorerSamplesView,
    ExtensionsSidebarView,
    FindReplaceBar,
    JsTransformModal,
    NodeInspectorPanel,
    OutputPanel,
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
  const outputLog = fromSignal(wb.outputLog);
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
  const availableContainerLenses = fromSignal(wb.availableContainerLenses);
  const activeContainerLensMode = fromSignal(wb.activeContainerLensMode);
  const bottomPanelOpen = fromSignal(wb.ui.bottomPanelOpen);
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
  let headerOverflowOpen = $state(false);
  let headerOverflowAnchor = $state<AnchorRect | null>(null);
  let headerOverflowBtnEl: HTMLButtonElement | undefined = $state();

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

  const menuBarEntries = $derived.by(
    (): readonly MenuBarEntry[] => {
      locale();
      return [
        {
          id: 'file',
          label: isEn ? 'File' : '文件',
          location: 'menubar/file',
          mnemonic: 'f',
        },
        {
          id: 'edit',
          label: isEn ? 'Edit' : '编辑',
          location: 'menubar/edit',
          mnemonic: 'e',
        },
        {
          id: 'view',
          label: isEn ? 'View' : '视图',
          location: 'menubar/view',
          mnemonic: 'v',
        },
        {
          id: 'transform',
          label: isEn ? 'Transform' : '变换',
          location: 'menubar/transform',
          mnemonic: 't',
        },
        {
          id: 'help',
          label: isEn ? 'Help' : '帮助',
          location: 'menubar/help',
          mnemonic: 'h',
        },
      ];
    },
  );

  const activityBarBottomActions = $derived.by(
    (): readonly ActivityBarUtilityAction[] => {
      const diags = diagnostics();
      const diagCount = diags.length;
      const hasErr = diags.some((d) => d.severity === 'error');
      return [
        {
          id: 'toggle-bottom-panel',
          title: isEn
            ? 'Toggle bottom panel (Ctrl+J)'
            : '切换底部面板 (Ctrl+J)',
          icon: 'panel-bottom',
          active: bottomPanelOpen(),
          ...(diagCount > 0
            ? {
                badge: {
                  count: diagCount,
                  tone: hasErr ? 'error' : 'warning',
                },
              }
            : {}),
          onClick: () => wb.ui.toggleBottomPanel(),
        },
        {
          id: 'open-settings',
          title: isEn ? 'Settings (Ctrl+,)' : '设置 (Ctrl+,)',
          icon: 'settings',
          active: settingsModalOpen(),
          onClick: () => wb.openSettingsModal(),
        },
      ];
    },
  );

  const headerOverflowEntries = $derived.by(
    (): readonly ResolvedMenuEntry[] => [
      {
        kind: 'item',
        id: 'overflow.jsTransform',
        group: '1_transform',
        order: 10,
        label: isEn ? 'JS Transform' : 'JS 变换',
        shortcut: 'Ctrl+Shift+T',
        icon: 'sparkles',
        disabled: false,
        danger: false,
        run: () => wb.openJsTransformModal(),
      },
      {
        kind: 'item',
        id: 'overflow.diff',
        group: '1_transform',
        order: 20,
        label: isEn ? 'Dirty-Span Diff' : '最小差异对比',
        shortcut: 'Ctrl+Shift+D',
        icon: 'diff',
        disabled: false,
        danger: false,
        run: () => wb.openDiffModal(),
      },
      { kind: 'separator', id: 'overflow.sep.tools' },
      {
        kind: 'item',
        id: 'overflow.plugins',
        group: '2_tools',
        order: 10,
        label: isEn ? 'Plugins' : '插件',
        shortcut: 'Ctrl+Shift+X',
        icon: 'plug',
        ...(activePluginCount > 0
          ? { detail: String(activePluginCount) }
          : {}),
        disabled: false,
        danger: false,
        run: () => wb.openPluginManagerModal(),
      },
      {
        kind: 'item',
        id: 'overflow.settings',
        group: '2_tools',
        order: 20,
        label: isEn ? 'Settings' : '设置',
        shortcut: 'Ctrl+,',
        icon: 'settings',
        disabled: false,
        danger: false,
        run: () => wb.openSettingsModal(),
      },
      {
        kind: 'item',
        id: 'overflow.shortcuts',
        group: '2_tools',
        order: 30,
        label: isEn ? 'Keyboard Shortcuts' : '键盘快捷键',
        shortcut: '?',
        icon: 'keyboard',
        disabled: false,
        danger: false,
        run: () => wb.openShortcutsModal(),
      },
    ],
  );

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

  // Reactive $state props proxies for built-in Workbench views
  const explorerEditorsProps = $state<{
    tabs: readonly WorkbenchTabView[];
    locale: string;
    onSelectTab: (tabId: string) => void;
    onCloseTab: (tabId: string) => void;
    onNewTab: () => void;
  }>({
    tabs: [],
    locale: 'zh-CN',
    onSelectTab: (tabId) => wb.selectTab(tabId),
    onCloseTab: (tabId) => wb.closeTab(tabId),
    onNewTab: () => wb.newTab(),
  });

  const explorerSamplesProps = $state<{
    presets: readonly WorkbenchTabPreset[];
    fileActions: readonly FileMenuAction[];
    locale: string;
    onSelectPreset: (presetId: string) => void;
  }>({
    presets: [],
    fileActions: [],
    locale: 'zh-CN',
    onSelectPreset: (presetId) => wb.openPresetInTab(presetId),
  });

  const timelinePanelProps = $state<{
    items: readonly TimelineItemView[];
    emptyText: string;
    onJump: (rev: number, isRedo: boolean, steps: number) => void;
  }>({
    items: [],
    emptyText: '',
    onJump: (rev, isRedo, steps) => wb.jumpHistory(rev, isRedo, steps),
  });

  const extensionsSidebarProps = $state<{
    plugins: ReturnType<typeof installedPlugins>;
    indexes: ReturnType<typeof pluginIndexes>;
    loading: boolean;
    safeMode: boolean;
    locale: string;
    onInstallIndexEntry: (indexUrl: string, pluginId: string) => Promise<void>;
    onEnable: (id: string) => Promise<void>;
    onDisable: (id: string) => Promise<void>;
    onUninstall: (id: string) => Promise<void>;
    onOpenManager: () => void;
  }>({
    plugins: [],
    indexes: [],
    loading: false,
    safeMode: false,
    locale: 'zh-CN',
    onInstallIndexEntry: handleInstallIndexEntry,
    onEnable: handleEnablePlugin,
    onDisable: handleDisablePlugin,
    onUninstall: handleUninstallPlugin,
    onOpenManager: () => wb.openPluginManagerModal(),
  });

  const outputPanelProps = $state<{
    entries: ReturnType<typeof outputLog>;
    locale: string;
    onClear: () => void;
  }>({
    entries: [],
    locale: 'zh-CN',
    onClear: () => wb.clearOutputLog(),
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

  $effect(() => {
    explorerEditorsProps.tabs = tabs();
    explorerEditorsProps.locale = locale();
  });

  $effect(() => {
    explorerSamplesProps.presets = tabPresets();
    explorerSamplesProps.fileActions = fileActions;
    explorerSamplesProps.locale = locale();
  });

  $effect(() => {
    timelinePanelProps.items = timeline();
    timelinePanelProps.emptyText = timelineEmptyText;
  });

  $effect(() => {
    extensionsSidebarProps.plugins = installedPlugins();
    extensionsSidebarProps.indexes = pluginIndexes();
    extensionsSidebarProps.loading = pluginLoading();
    extensionsSidebarProps.safeMode = pluginSafeMode();
    extensionsSidebarProps.locale = locale();
  });

  $effect(() => {
    outputPanelProps.entries = outputLog();
    outputPanelProps.locale = locale();
  });

  // Built-in view mounters (Svelte 5 mount with reactive $state props)
  function mountExplorerEditors(el: HTMLElement): Disposer {
    const instance = mount(ExplorerEditorsView, {
      target: el,
      props: explorerEditorsProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  function mountExplorerSamples(el: HTMLElement): Disposer {
    const instance = mount(ExplorerSamplesView, {
      target: el,
      props: explorerSamplesProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  function mountTimelinePanel(el: HTMLElement): Disposer {
    const instance = mount(TimelinePanel, {
      target: el,
      props: timelinePanelProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  function mountExtensionsSidebar(el: HTMLElement): Disposer {
    const instance = mount(ExtensionsSidebarView, {
      target: el,
      props: extensionsSidebarProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  function mountInspectorNode(el: HTMLElement): Disposer {
    const instance = mount(NodeInspectorPanel, {
      target: el,
      props: inspectorPanelProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  function mountProblems(el: HTMLElement): Disposer {
    const instance = mount(ProblemsPanel, {
      target: el,
      props: problemsPanelProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  function mountOutput(el: HTMLElement): Disposer {
    const instance = mount(OutputPanel, {
      target: el,
      props: outputPanelProps,
    });
    return () => {
      void unmount(instance);
    };
  }

  // Register built-in view bindings synchronously before <Workbench> renders
  wb.setBuiltinViewBinding('explorer.editors', {
    mount: mountExplorerEditors,
  });
  wb.setBuiltinViewBinding('explorer.samples', {
    mount: mountExplorerSamples,
  });
  wb.setBuiltinViewBinding('history.timeline', {
    mount: mountTimelinePanel,
  });
  wb.setBuiltinViewBinding('extensions.list', {
    mount: mountExtensionsSidebar,
  });
  wb.setBuiltinViewBinding('inspector.node', {
    mount: mountInspectorNode,
  });
  wb.setBuiltinViewBinding('problems', {
    mount: mountProblems,
    badge: () => {
      const list = diagnostics();
      if (list.length === 0) return undefined;
      const hasErr = list.some((d) => d.severity === 'error');
      return { count: list.length, tone: hasErr ? 'error' : 'warning' };
    },
  });
  wb.setBuiltinViewBinding('output', {
    mount: mountOutput,
    badge: () => {
      const list = outputLog();
      const errCount = list.filter((e) => e.level === 'error').length;
      if (errCount > 0) return { count: errCount, tone: 'error' };
      return list.length > 0
        ? { count: list.length, tone: 'neutral' }
        : undefined;
    },
  });
  wb.setBuiltinContainerBadge('extensions', () => {
    const count = installedPlugins().length;
    return count > 0 ? { count, tone: 'accent' } : undefined;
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

      if (mod && !ev.shiftKey && !ev.altKey && key === 'b') {
        if (isEditableEventTarget(ev)) return;
        ev.preventDefault();
        wb.ui.toggleSidebar();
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

  // Dispose workbench and clear built-in view bindings on unmount
  $effect(() => {
    return () => {
      for (const viewId of [
        'explorer.editors',
        'explorer.samples',
        'history.timeline',
        'extensions.list',
        'inspector.node',
        'problems',
        'output',
      ]) {
        wb.setBuiltinViewBinding(viewId, null);
      }
      wb.setBuiltinContainerBadge('extensions', null);
      wb.dispose();
    };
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

  function getMenuContext(): Record<string, unknown> {
    const currentStore = wb.store.peek();
    const sel = currentStore.selection.peek();
    const tbl = wb.activeTableInfo.peek();
    let nodeId = currentStore.reader.rootId;
    if (sel?.type === 'nodes') nodeId = sel.focusId;
    else if (sel?.type === 'cells') {
      nodeId = sel.focus.cellNodeId ?? sel.focus.rowId;
    } else if (sel?.type === 'text') nodeId = sel.nodeId;
    else if (sel?.type === 'slot') nodeId = sel.parentId;
    return {
      store: currentStore,
      reader: currentStore.reader,
      selection: sel,
      nodeId,
      ...(tbl !== null ? { tableId: tbl.tableId } : {}),
    };
  }

  function toggleHeaderOverflow(): void {
    if (headerOverflowOpen) {
      headerOverflowOpen = false;
      return;
    }
    const btn = headerOverflowBtnEl;
    if (btn === undefined) return;
    const rect = btn.getBoundingClientRect();
    headerOverflowAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    headerOverflowOpen = true;
  }

  function closeHeaderOverflow(): void {
    headerOverflowOpen = false;
  }

  function handleDiagnosticStatusClick(): void {
    if (
      wb.ui.bottomPanelOpen.peek() &&
      wb.ui.activeBottomViewId.peek() === 'problems' &&
      wb.diagnostics.peek().length === 0
    ) {
      wb.ui.setBottomPanelOpen(false);
      return;
    }
    wb.ui.revealView('problems');
    if (wb.diagnostics.peek().length > 0) {
      wb.jumpToFirstDiagnostic();
    }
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
    pluginContext={wb.kernelCtx}
    menuContext={getMenuContext}
    {activityBarBottomActions}
    onCloseOtherTabs={(id) => wb.closeOtherTabs(id)}
    onCloseAllTabs={() => wb.closeAllTabs()}
    onDuplicateTab={(id) => wb.duplicateTab(id)}
    onCopyTabPath={(id) => wb.copyTabPath(id)}
  >
    {#snippet menubar()}
      <span class="tt-brand-mark" title="TypeTree">
        <span class="tt-brand-glyph" aria-hidden="true">
          {@html renderIconSvg('blocks', 12)}
        </span>
        <span class="tt-brand-name">TypeTree</span>
      </span>
      <MenuBar
        menus={menuBarEntries}
        registry={wb.ui.menuRegistry}
        context={getMenuContext}
        focusStack={wb.focusStack}
      />
    {/snippet}

    {#snippet headerRightActions()}
      <div
        class="tt-wb-seg"
        role="group"
        aria-label={isEn ? 'View mode' : '视图模式'}
      >
        {#each viewTabs as tab (tab.id)}
          <button
            type="button"
            class={`tt-wb-seg-btn${viewMode() === tab.id ? ' is-active' : ''}`}
            aria-pressed={viewMode() === tab.id}
            title={tab.label}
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
        aria-label={undoTitle}
        disabled={!canUndo}
        onclick={() => wb.jumpHistory(rev(), false, 1)}
      >
        {@html renderIconSvg('arrow-back', 12)}
      </button>
      <button
        type="button"
        class="tt-wb-btn tt-wb-btn--icon"
        title={redoTitle}
        aria-label={redoTitle}
        disabled={!canRedo}
        onclick={() => wb.jumpHistory(rev(), true, 1)}
      >
        {@html renderIconSvg('arrow-forward', 12)}
      </button>
      <button
        type="button"
        class={`tt-wb-btn tt-wb-btn--icon${searchOpen() ? ' is-active' : ''}`}
        title={isEn
          ? 'Find & Replace (Ctrl+F / Ctrl+H)'
          : '查找替换 (Ctrl+F / Ctrl+H)'}
        aria-label={isEn ? 'Find' : '搜索'}
        aria-pressed={searchOpen()}
        onclick={() => (searchOpen() ? wb.closeSearch() : wb.openSearch())}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('search', 12)}
        </span>
      </button>
      <button
        type="button"
        class={`tt-wb-btn tt-wb-btn--icon${dirty() ? ' is-dirty' : ''}`}
        title={isEn ? 'Save (Ctrl+S)' : '保存 (Ctrl+S)'}
        aria-label={isEn ? 'Save' : '保存'}
        onclick={() => void wb.saveFile(false)}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('save', 12)}
        </span>
      </button>
      <button
        type="button"
        class={`tt-wb-btn tt-wb-btn--icon${headerOverflowOpen ? ' is-active' : ''}`}
        title={isEn ? 'More actions' : '更多操作'}
        aria-label={isEn ? 'More actions' : '更多操作'}
        aria-haspopup="menu"
        aria-expanded={headerOverflowOpen}
        bind:this={headerOverflowBtnEl}
        onclick={toggleHeaderOverflow}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('ellipsis', 12)}
        </span>
      </button>
    {/snippet}

    {#snippet breadcrumbRightActions()}
      {#if activeContainerId() !== null}
        <div
          class="tt-bc-lens-group"
          role="group"
          aria-label={isEn ? 'Container lens' : '容器视图'}
        >
          {#each availableContainerLenses() as opt (opt.id)}
            <button
              type="button"
              class={`tt-bc-lens-btn${activeContainerLensMode() === opt.id ? ' is-active' : ''}`}
              aria-pressed={activeContainerLensMode() === opt.id}
              title={opt.label}
              onclick={() => wb.setSelectedContainerLensMode(opt.id)}
            >
              <span class="tt-bc-lens-icon" aria-hidden="true">
                {@html renderIconSvg(opt.icon, 12)}
              </span>
              <span>{opt.label}</span>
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
        {@html renderIconSvg('folder-minus', 12)}
      </button>
      <button
        type="button"
        class="tt-bc-action-btn"
        title={isEn ? 'Unfold all containers' : '全部展开'}
        onclick={() => wb.unfoldAll()}
      >
        {@html renderIconSvg('folder-plus', 12)}
      </button>
    {/snippet}

    {#snippet tableToolbar()}
      {#if activeTableInfo() !== null && viewMode() !== 'raw'}
        <TableToolbar
          tableId={activeTableInfo()!.tableId}
          tableLabel={activeTableInfo()!.tableLabel}
          visibleRows={activeTableInfo()!.visibleRows}
          totalRows={activeTableInfo()!.totalRows}
          filterQuery={activeTableInfo()!.filterQuery}
          sort={activeTableInfo()!.sort}
          columns={activeTableInfo()!.columns}
          showSummaryRow={activeTableInfo()!.showSummaryRow}
          portal={wb.ui.portal}
          menuRegistry={wb.ui.menuRegistry}
          menuContext={getMenuContext}
          focusStack={wb.focusStack}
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

  <MenuSurface
    open={headerOverflowOpen}
    entries={headerOverflowEntries}
    anchor={headerOverflowAnchor}
    placement="bottom-end"
    minWidth={200}
    context={headerOverflowOpen ? getMenuContext() : undefined}
    focusStack={wb.focusStack}
    ignoreElements={[headerOverflowBtnEl]}
    ariaLabel={isEn ? 'More actions' : '更多操作'}
    onClose={closeHeaderOverflow}
    onCloseAll={closeHeaderOverflow}
  />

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

  .tt-json-app :global(.tt-hdr-theme) {
    display: none;
  }

  .tt-brand-mark {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 20px;
    padding: 0 4px;
    box-sizing: border-box;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 11px;
    font-weight: 600;
    line-height: 20px;
    white-space: nowrap;
    user-select: none;
  }

  .tt-brand-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-cursor-accent);
  }

  .tt-brand-glyph :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-brand-name {
    line-height: 20px;
  }

  .tt-wb-seg {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
    height: 20px;
    box-sizing: border-box;
    background: var(--tt-border);
    padding: 1px;
    border-radius: var(--tt-radius, 2px);
  }

  .tt-wb-seg-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 18px;
    padding: 0 5px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 11px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-wb-seg-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-wb-seg-btn.is-active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-wb-sep {
    flex: 0 0 1px;
    width: 1px;
    height: 14px;
    background: var(--tt-border);
    margin: 0 2px;
  }

  .tt-wb-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    height: 20px;
    min-width: 20px;
    padding: 0 6px;
    margin: 0;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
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
    width: 20px;
    padding: 0;
  }

  .tt-wb-btn-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
  }

  .tt-wb-btn-icon :global(svg),
  .tt-wb-btn--icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-wb-seg-btn:focus-visible,
  .tt-wb-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-bc-lens-group {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    height: 18px;
    padding: 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    background: var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    overflow: hidden;
  }

  .tt-bc-lens-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 16px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 0;
    border-radius: 0;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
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

  .tt-bc-lens-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
  }

  .tt-bc-lens-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-bc-action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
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

  .tt-bc-action-btn :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-bc-lens-btn:focus-visible,
  .tt-bc-action-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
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
