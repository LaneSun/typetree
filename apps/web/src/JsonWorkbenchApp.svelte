<script lang="ts">
  import { untrack } from 'svelte';
  import { effect as runCoreEffect } from '@typetree/core';
  import type { Disposer } from '@typetree/kernel';
  import {
    MenuBar,
    TimelinePanel,
    Workbench,
    createThemeService,
    fromSignal,
    isEditableEventTarget,
    mountSvelteView,
    renderIconSvg,
    type ActivityBarUtilityAction,
    type MenuBarEntry,
    type ThemeService,
  } from '@typetree/ui-shell';
  import {
    CloseConfirmModal,
    ExplorerEditorsView,
    ExtensionsSidebarView,
    FindReplaceBar,
    JsTransformModal,
    NodeInspectorPanel,
    OutlineView,
    OutputPanel,
    ProblemsPanel,
    RecentFilesView,
    RenameColumnModal,
    SettingsModal,
    StartSurface,
    TableToolbar,
    type ColumnRenameConflictStrategy,
    type SettingsModalValues,
    type TableExportFormat,
    type TableExporterOption,
  } from './components/index.js';
  import {
    attachWindowFileDrop,
    readDroppedFileList,
  } from './workspace/index.js';
  import { appLogoUrl } from './assets/app-logo.js';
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
  const hasOpenDocument = fromSignal(wb.hasOpenDocument);
  const hasComments = fromSignal(wb.hasComments);
  const pendingCloseConfirm = fromSignal(wb.pendingCloseConfirm);
  const errorCount = fromSignal(wb.errorCount);
  const warningCount = fromSignal(wb.warningCount);
  const activeTabExternalChange = fromSignal(wb.activeTabExternalChange);
  const windowMaximized = fromSignal(wb.windowMaximized);
  const windowFocused = fromSignal(wb.windowFocused);

  // Multi-tab, Breadcrumbs, Table & Zoom signals
  const tabs = fromSignal(wb.tabs);
  const breadcrumbs = fromSignal(wb.breadcrumbs);
  const drillLabel = fromSignal(wb.drillLabel);
  const activeContainerId = fromSignal(wb.activeContainerId);
  const availableContainerLenses = fromSignal(wb.availableContainerLenses);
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
  const searchTruncated = fromSignal(wb.searchTruncated);
  const rawSearchMatches = fromSignal(wb.rawSearchMatches);

  // Modals signals
  const settingsModalOpen = fromSignal(wb.settingsModalOpen);
  const jsTransformModalOpen = fromSignal(wb.jsTransformModalOpen);
  const jsTransformExpression = fromSignal(wb.jsTransformExpression);
  const jsTransformPreview = fromSignal(wb.jsTransformPreview);
  const renameColumnModalState = fromSignal(wb.renameColumnModalState);
  const renameColumnConflictCount = fromSignal(wb.renameColumnConflictCount);

  // PluginManager reactive signals
  const installedPlugins = fromSignal(wb.pluginManager.plugins);
  const supportedExtensions = fromSignal(wb.supportedExtensions);
  const tableExporters = fromSignal(wb.tableExporters);

  const isMacPlatform =
    wb.platformHost.platform === 'darwin' ||
    (typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? ''));

  let dropOverlayActive = $state(false);

  const isEn = $derived(locale().toLowerCase().startsWith('en'));

  const tableExporterOptions = $derived.by((): readonly TableExporterOption[] => {
    locale();
    return tableExporters().map((exporter) => ({
      id: exporter.id,
      label:
        typeof exporter.label === 'function' ? exporter.label() : exporter.label,
      extension: exporter.extension,
      mimeType: exporter.mimeType,
    }));
  });

  const dropOverlayLabel = $derived.by((): string => {
    const extensions = supportedExtensions()
      .map((raw) => String(raw).trim().replace(/^\./, '').toUpperCase())
      .filter((value) => value.length > 0);
    const unique = [...new Set(extensions)];
    const joined = unique.join(' / ');
    if (isEn) {
      return unique.length > 0
        ? `Drop ${joined} files to open`
        : 'Drop files to open';
    }
    return unique.length > 0
      ? `拖放 ${joined} 文件以打开`
      : '拖放文件以打开';
  });
  const timelineEmptyText = $derived.by(() => {
    locale();
    return wb.i18n.t('timeline.empty');
  });

  const viewTabs = $derived.by(
    (): readonly {
      readonly id: WorkbenchViewMode;
      readonly label: string;
      readonly icon: 'blocks' | 'table' | 'code';
    }[] => [
      { id: 'tree', label: isEn ? 'Tree' : '树形', icon: 'blocks' },
      { id: 'table', label: isEn ? 'Table' : '表格', icon: 'table' },
      { id: 'split', label: isEn ? 'Split' : '分屏', icon: 'code' },
      { id: 'raw', label: isEn ? 'Raw' : '源码', icon: 'code' },
    ],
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
          id: 'tools',
          label: isEn ? 'Tools' : '工具',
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
    (): readonly ActivityBarUtilityAction[] => [
      {
        id: 'open-settings',
        title: isEn ? 'Settings (Ctrl+,)' : '设置 (Ctrl+,)',
        icon: 'settings',
        active: settingsModalOpen(),
        onClick: () => wb.openSettingsModal(),
      },
    ],
  );

  // Built-in view mounters read reactive props directly from workbench signals
  // inside each mounted Svelte subtree (no top-level subscriptions or $state mirrors)
  function mountExplorerEditors(el: HTMLElement): Disposer {
    return mountSvelteView(ExplorerEditorsView, (read) => ({
      tabs: read(wb.tabs),
      locale: read(wb.locale),
      menuRegistry: wb.ui.menuRegistry,
      menuContext: getMenuContext,
      focusStack: wb.focusStack,
      onSelectTab: (tabId) => wb.selectTab(tabId),
      onCloseTab: (tabId) => wb.requestCloseTab(tabId),
      onNewTab: () => wb.newDocument(),
      onCloseOtherTabs: (tabId) => wb.requestCloseOtherTabs(tabId),
      onCloseAllTabs: () => wb.requestCloseAllTabs(),
      onDuplicateTab: (tabId) => wb.duplicateTab(tabId),
      onCopyTabPath: (tabId) => wb.copyTabPath(tabId),
      onSaveTab: (tabId) => void wb.saveTab(tabId),
      onCloseTabsToRight: (tabId) => wb.requestCloseTabsToRight(tabId),
      onCloseSavedTabs: () => wb.requestCloseSavedTabs(),
      onRevealInFolder: wb.isDesktop
        ? (tabId) => void wb.revealTabInFolder(tabId)
        : undefined,
    }))(el);
  }

  function mountOutlineView(el: HTMLElement): Disposer {
    return mountSvelteView(OutlineView, (read) => {
      const hasOpen = read(wb.hasOpenDocument);
      return {
        items: read(wb.documentOutline),
        hasOpenDocument: hasOpen,
        selectedNodeId: read(wb.selectedNodeStats)?.nodeId ?? null,
        selectedPath: hasOpen ? read(wb.selectedPath) : '',
        locale: read(wb.locale),
        onRevealNode: (nodeId) => wb.revealNode(nodeId),
        onDrillInto: (nodeId, label) => wb.drillInto(nodeId, label),
      };
    })(el);
  }

  function mountRecentFilesView(el: HTMLElement): Disposer {
    return mountSvelteView(RecentFilesView, (read) => ({
      entries: read(wb.recentFiles),
      locale: read(wb.locale),
      onOpenRecent: (id) => void wb.openRecentFile(id),
      onRemoveRecent: (id) => wb.removeRecentFile(id),
      onClearRecent: () => wb.clearRecentFiles(),
    }))(el);
  }

  function mountTimelinePanel(el: HTMLElement): Disposer {
    return mountSvelteView(TimelinePanel, (read) => {
      const locale = read(wb.locale);
      const hasOpen = read(wb.hasOpenDocument);
      return {
        items: read(wb.timeline),
        emptyText: (() => {
          read(wb.locale);
          return wb.i18n.t('timeline.empty');
        })(),
        locale,
        baselineLabel: hasOpen
          ? locale.toLowerCase().startsWith('en')
            ? 'Initial baseline'
            : '初始基线'
          : '',
        onJumpBaseline: () => wb.jumpTimelineBaseline(),
        onDiffEntry: (rev) => wb.diffTimelineEntry(rev),
        onJump: (rev, isRedo, steps) => wb.jumpHistory(rev, isRedo, steps),
      };
    })(el);
  }

  function mountExtensionsSidebar(el: HTMLElement): Disposer {
    return mountSvelteView(ExtensionsSidebarView, (read) => ({
      plugins: read(wb.pluginManager.plugins),
      indexes: read(wb.pluginManager.indexes),
      loading: read(wb.pluginManager.loading),
      safeMode: read(wb.pluginManager.safeMode),
      isDesktop: wb.isDesktop,
      locale: read(wb.locale),
      requestedTab: read(wb.extensionsRequestedTab),
      requestedTabNonce: read(wb.extensionsRequestedTabNonce),
      highlightPluginId: read(wb.extensionsHighlightPluginId),
      recommendedPlugin: read(wb.recommendedPlugin),
      onInstallIndexEntry: handleInstallIndexEntry,
      onInstallSpec: handleInstallSpec,
      onEnable: handleEnablePlugin,
      onDisable: handleDisablePlugin,
      onReload: handleReloadPlugin,
      onUninstall: handleUninstallPlugin,
      onToggleSafeMode: handleToggleSafeMode,
      onAddIndex: handleAddIndex,
      onInstallRecommended: async () => {
        await wb.installRecommendedPlugin();
      },
      onDismissRecommended: () => wb.dismissRecommendedPlugin(),
    }))(el);
  }

  function mountInspectorNode(el: HTMLElement): Disposer {
    return mountSvelteView(NodeInspectorPanel, (read) => ({
      node: read(wb.selectedNodeStats),
      activeSchemaUri: read(wb.activeSchemaUri),
      schemaOptions: read(wb.schemaCatalog).map((entry) => ({
        uri: entry.uri,
        name: entry.name,
      })),
      evaluatedSchema: read(wb.selectedSchemaType),
      missingRequiredKeys: read(wb.missingRequiredKeys),
      variants: read(wb.selectedNodeVariants),
      portal: wb.ui.portal,
      locale: read(wb.locale),
      onCopyPath: (path) => {
        void navigator.clipboard?.writeText(path).catch(() => {});
        const en = wb.locale.peek().toLowerCase().startsWith('en');
        wb.ui.notify(en ? `Copied ${path}` : `已复制 ${path}`, { hue: 'cyan' });
      },
      onCopyPointer: (pointer) => {
        const value = pointer || '/';
        void navigator.clipboard?.writeText(value).catch(() => {});
        const en = wb.locale.peek().toLowerCase().startsWith('en');
        wb.ui.notify(en ? `Copied ${value}` : `已复制 ${value}`, {
          hue: 'cyan',
        });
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
      onLoadSchema: () => wb.openLoadSchemaModal(),
      onSetComment: (nodeId, slot, text) => {
        wb.setNodeComment(nodeId, slot, text);
      },
    }))(el);
  }

  function mountProblems(el: HTMLElement): Disposer {
    return mountSvelteView(ProblemsPanel, (read) => ({
      problems: read(wb.diagnostics),
      locale: read(wb.locale),
      selectedNodeId: read(wb.selectedNodeStats)?.nodeId ?? null,
      onJump: (nodeId) => wb.revealNode(nodeId),
      onQuickFix: (item) => wb.applyDiagnosticQuickFix(item),
    }))(el);
  }

  function mountOutput(el: HTMLElement): Disposer {
    return mountSvelteView(OutputPanel, (read) => ({
      entries: read(wb.outputLog),
      locale: read(wb.locale),
      onClear: () => wb.clearOutputLog(),
    }))(el);
  }

  // Register built-in view bindings synchronously before <Workbench> renders
  wb.setBuiltinViewBinding('explorer.editors', {
    mount: mountExplorerEditors,
  });
  wb.setBuiltinViewBinding('explorer.outline', {
    mount: mountOutlineView,
  });
  wb.setBuiltinViewBinding('explorer.recent', {
    mount: mountRecentFilesView,
  });
  wb.setBuiltinViewBinding('explorer.history', {
    mount: mountTimelinePanel,
  });
  wb.setBuiltinViewBinding('extensions.list', {
    mount: mountExtensionsSidebar,
  });
  wb.setBuiltinViewBinding('inspector.node', {
    mount: mountInspectorNode,
  });
  wb.setBuiltinViewBinding('bottom.problems', {
    mount: mountProblems,
    badge: () => {
      const list = diagnostics();
      if (list.length === 0) return undefined;
      const hasErr = list.some((d) => d.severity === 'error');
      return { count: list.length, tone: hasErr ? 'error' : 'warning' };
    },
  });
  wb.setBuiltinViewBinding('bottom.output', {
    mount: mountOutput,
    badge: () => {
      const list = outputLog();
      if (list.length === 0) return undefined;
      const errCount = list.filter((e) => e.level === 'error').length;
      return { count: list.length, tone: errCount > 0 ? 'error' : 'neutral' };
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

  // Allow direct Ctrl/Cmd+V paste of files or raw JSON/JSONC/CSV on Start Surface
  $effect(() => {
    if (typeof window === 'undefined') return;
    const onWindowPaste = (ev: ClipboardEvent): void => {
      if (wb.hasOpenDocument.peek()) return;
      if (isEditableEventTarget(ev)) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[role="dialog"], [aria-modal="true"]') !== null
      ) {
        return;
      }
      const clipboardData = ev.clipboardData;
      if (clipboardData === null || clipboardData === undefined) return;
      if (clipboardData.files.length > 0) {
        ev.preventDefault();
        void readDroppedFileList(clipboardData.files).then((files) => {
          if (files.length > 0) {
            wb.openDroppedFiles(files);
          }
        });
        return;
      }
      const plain = clipboardData.getData('text/plain');
      if (plain.trim().length > 0) {
        ev.preventDefault();
        wb.newFromText(plain, 'clipboard.jsonc');
      }
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  });

  // Global shortcuts delegated to the workbench keymap dispatcher
  $effect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.isComposing || ev.defaultPrevented) return;
      const lowerKey = ev.key.toLowerCase();
      const inMonaco =
        typeof Element !== 'undefined' &&
        ((ev.target instanceof Element &&
          ev.target.closest('.tt-monaco-host') !== null) ||
          (document.activeElement instanceof Element &&
            document.activeElement.closest('.tt-monaco-host') !== null));
      if (
        inMonaco &&
        (ev.ctrlKey || ev.metaKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        (lowerKey === '=' || lowerKey === '+' || lowerKey === '-' || lowerKey === '0')
      ) {
        return;
      }
      const isNativeClipboardChord =
        (ev.ctrlKey || ev.metaKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        (lowerKey === 'c' || lowerKey === 'x' || lowerKey === 'v');
      if (
        isNativeClipboardChord &&
        (inMonaco ||
          isEditableEventTarget(ev) ||
          (typeof Element !== 'undefined' &&
            document.activeElement instanceof Element &&
            document.activeElement.closest('.tt-hybrid-canvas-host') !== null))
      ) {
        return;
      }
      wb.keymapDispatcher.dispatch(ev);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Guard against closing the window with unsaved changes (web only)
  $effect(() => {
    if (typeof window === 'undefined') return;
    if (wb.isDesktop) return;
    const onBeforeUnload = (ev: BeforeUnloadEvent): void => {
      if (wb.tabs.peek().some((tab) => tab.dirty)) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  });

  // Dispose workbench and clear built-in view bindings on unmount
  $effect(() => {
    return () => {
      for (const viewId of [
        'explorer.editors',
        'explorer.outline',
        'explorer.recent',
        'explorer.history',
        'extensions.list',
        'inspector.node',
        'bottom.problems',
        'bottom.output',
      ]) {
        wb.setBuiltinViewBinding(viewId, null);
      }
      wb.setBuiltinContainerBadge('extensions', null);
      wb.dispose();
    };
  });

  function mountViewport(host: HTMLElement): Disposer {
    const disposeViewport = mountJsonWorkbenchViewport(host, wb);
    const startHost = host.ownerDocument.createElement('div');
    startHost.className = 'tt-start-surface-host';
    host.appendChild(startHost);
    const disposeStartSurface = mountSvelteView(StartSurface, (read) => ({
      recentFiles: read(wb.recentFiles),
      locale: read(wb.locale),
      supportedExtensions: read(wb.supportedExtensions),
      isMac: isMacPlatform,
      onNewDocument: () => wb.newDocument(),
      onOpenFile: () => void wb.openFile(),
      onNewFromClipboard: () => void wb.newFromClipboard(),
      onOpenRecentFile: (id: string) => void wb.openRecentFile(id),
      onRemoveRecentFile: (id: string) => wb.removeRecentFile(id),
      onClearRecentFiles: () => wb.clearRecentFiles(),
      onOpenExtensions: () => wb.openExtensionsSidebar('discover'),
    }))(startHost);
    const stopStartSurfaceVis = runCoreEffect(() => {
      startHost.style.display = wb.hasOpenDocument() ? 'none' : 'flex';
    });
    return () => {
      stopStartSurfaceVis();
      disposeStartSurface();
      startHost.remove();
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

  function handleDiagnosticStatusClick(): void {
    if (
      wb.ui.bottomPanelOpen.peek() &&
      wb.ui.activeBottomViewId.peek() === 'bottom.problems' &&
      wb.diagnostics.peek().length === 0
    ) {
      wb.ui.setBottomPanelOpen(false);
      return;
    }
    wb.ui.revealView('bottom.problems');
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
    fileName={hasOpenDocument() ? fileName() : ''}
    dirty={hasOpenDocument() && dirty()}
    formatLabel={hasOpenDocument() ? formatLabel() : ''}
    selectedPath={hasOpenDocument() ? selectedPath() : ''}
    selectionSummary={hasOpenDocument() ? selectionSummary() : ''}
    diagnosticCount={diagnostics().length}
    errorCount={errorCount()}
    warningCount={warningCount()}
    frameMs={frameMs()}
    slowPlugin={slowPlugin()}
    locale={locale()}
    timeline={timeline()}
    {timelineEmptyText}
    shortcuts={shortcuts()}
    tabs={tabs()}
    onSelectTab={(id) => wb.selectTab(id)}
    onCloseTab={(id) => wb.requestCloseTab(id)}
    onNewTab={() => wb.newDocument()}
    onOpenFile={() => void wb.openFile()}
    onClickTabDirty={() => wb.openDiffModal()}
    onSaveTab={(id) => void wb.saveTab(id)}
    onCloseTabsToRight={(id) => wb.requestCloseTabsToRight(id)}
    onCloseSavedTabs={() => wb.requestCloseSavedTabs()}
    onRevealInFolder={
      wb.isDesktop ? (id) => void wb.revealTabInFolder(id) : undefined
    }
    onReorderTab={(fromId, toId, pos) => wb.reorderTab(fromId, toId, pos)}
    breadcrumbs={hasOpenDocument() ? breadcrumbs() : []}
    drillLabel={hasOpenDocument() ? drillLabel() : null}
    onSelectBreadcrumb={(id) => wb.selectBreadcrumb(id)}
    onGetBreadcrumbSiblings={(id) => wb.getBreadcrumbSiblings(id)}
    onSelectBreadcrumbSibling={(segId, sibId) =>
      wb.selectBreadcrumbSibling(segId, sibId)}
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
    onCloseOtherTabs={(id) => wb.requestCloseOtherTabs(id)}
    onCloseAllTabs={() => wb.requestCloseAllTabs()}
    onDuplicateTab={(id) => wb.duplicateTab(id)}
    onCopyTabPath={(id) => wb.copyTabPath(id)}
    hideBreadcrumbTreeControls={viewMode() === 'raw' || viewMode() === 'table'}
    showHeaderPanelToggles={true}
    hideStatusZoom={!hasOpenDocument() || viewMode() === 'raw'}
    showFrameBudget={false}
    showStatusSelectedPath={false}
    showStatusLayoutToggles={false}
    framelessWindow={wb.isDesktop}
    windowMaximized={windowMaximized()}
    windowFocused={windowFocused()}
    onMinimizeWindow={wb.isDesktop ? () => wb.minimizeWindow() : undefined}
    onToggleMaximizeWindow={
      wb.isDesktop ? () => wb.toggleMaximizeWindow() : undefined
    }
    onCloseWindow={wb.isDesktop ? () => wb.closeWindow() : undefined}
  >
    {#snippet menubar()}
      <span class="tt-brand-mark" title="TypeTree">
        <img
          class="tt-brand-logo"
          src={appLogoUrl}
          alt=""
          aria-hidden="true"
          draggable="false"
        />
        <span class="tt-brand-name">TypeTree</span>
      </span>
      <MenuBar
        menus={menuBarEntries}
        registry={wb.ui.menuRegistry}
        context={getMenuContext}
        focusStack={wb.focusStack}
        locale={locale()}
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
            class={`tt-wb-seg-btn${hasOpenDocument() && viewMode() === tab.id ? ' is-active' : ''}`}
            aria-pressed={hasOpenDocument() && viewMode() === tab.id}
            title={tab.label}
            disabled={!hasOpenDocument()}
            onclick={() => wb.setViewMode(tab.id)}
          >
            <span class="tt-wb-btn-icon" aria-hidden="true">
              {@html renderIconSvg(tab.icon, 12)}
            </span>
            <span class="tt-wb-seg-label">{tab.label}</span>
          </button>
        {/each}
      </div>

      <span class="tt-wb-sep" aria-hidden="true"></span>

      {#if hasOpenDocument()}
        <button
          type="button"
          class={`tt-wb-btn tt-wb-btn--icon tt-hdr-comments${settings().showComments ? ' is-active' : ''}`}
          title={isEn ? 'Toggle comments (//)' : '切换显示注释 (//)'}
          aria-label={isEn ? 'Toggle comments' : '切换显示注释'}
          aria-pressed={settings().showComments}
          onclick={() => wb.toggleShowComments()}
        >
          <span class="tt-hdr-comments-glyph" aria-hidden="true">//</span>
          {#if hasComments()}
            <span class="tt-hdr-comments-dot" aria-hidden="true"></span>
          {/if}
        </button>
        <button
          type="button"
          class={`tt-wb-btn tt-wb-btn--icon${settings().stringWordWrap ? ' is-active' : ''}`}
          title={isEn ? 'Toggle string word wrap (Alt+Z)' : '切换字符串自动换行 (Alt+Z)'}
          aria-label={isEn ? 'Toggle string word wrap' : '切换字符串自动换行'}
          aria-pressed={settings().stringWordWrap}
          data-tt-word-wrap-toggle
          onclick={() => wb.toggleStringWordWrap()}
        >
          <span class="tt-wb-btn-icon" aria-hidden="true">
            {@html renderIconSvg('wrap-text', 12)}
          </span>
        </button>
      {/if}

      <button
        type="button"
        class={`tt-wb-btn tt-wb-btn--icon${searchOpen() ? ' is-active' : ''}`}
        title={isEn ? 'Find (Ctrl+F)' : '查找 (Ctrl+F)'}
        aria-label={isEn ? 'Find' : '查找'}
        aria-pressed={searchOpen()}
        disabled={!hasOpenDocument()}
        onclick={() => (searchOpen() ? wb.closeSearch() : wb.openSearch())}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('search', 12)}
        </span>
      </button>
      <button
        type="button"
        class={`tt-wb-btn tt-wb-btn--icon${hasOpenDocument() && dirty() ? ' is-dirty' : ''}`}
        title={isEn ? 'Save (Ctrl+S)' : '保存 (Ctrl+S)'}
        aria-label={isEn ? 'Save' : '保存'}
        disabled={!hasOpenDocument()}
        onclick={() => void wb.saveFile(false)}
      >
        <span class="tt-wb-btn-icon" aria-hidden="true">
          {@html renderIconSvg('save', 12)}
        </span>
      </button>
    {/snippet}

    {#snippet breadcrumbRightActions()}
      {#if activeContainerId() !== null && availableContainerLenses().length > 2}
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
      {#if hasOpenDocument() && activeTabExternalChange() !== 'none'}
        <div
          class={`tt-ext-change-banner${activeTabExternalChange() === 'removed' ? ' tt-ext-change-banner--removed' : ''}`}
          role="status"
          aria-live="polite"
        >
          <span class="tt-ext-change-icon" aria-hidden="true">
            {@html renderIconSvg('alert', 12)}
          </span>
          <span class="tt-ext-change-text">
            {activeTabExternalChange() === 'removed'
              ? isEn
                ? 'This file was removed or moved on disk.'
                : '此文件已在磁盘上被删除或移动。'
              : isEn
                ? 'This file changed on disk.'
                : '此文件已在磁盘上被外部修改。'}
          </span>
          <span class="tt-ext-change-actions">
            {#if activeTabExternalChange() === 'changed'}
              <button
                type="button"
                class="tt-ext-change-btn tt-ext-change-btn--primary"
                onclick={() => void wb.reloadActiveTabFromDisk()}
              >{isEn ? 'Reload' : '重新加载'}</button>
              <button
                type="button"
                class="tt-ext-change-btn"
                onclick={() => void wb.openExternalChangeDiff()}
              >{isEn ? 'Diff' : '对比差异'}</button>
            {/if}
            <button
              type="button"
              class="tt-ext-change-btn"
              onclick={() => wb.dismissExternalChange()}
            >{isEn ? 'Keep Local' : '保留本地版本'}</button>
          </span>
        </div>
      {/if}
      {#if hasOpenDocument() && activeTableInfo() !== null && viewMode() !== 'raw'}
        <div
          class={`tt-table-toolbar-slot${viewMode() === 'split' ? ' is-split' : ''}`}
          data-tt-table-toolbar-slot
        >
          <TableToolbar
            tableId={activeTableInfo()!.tableId}
            tableLabel={activeTableInfo()!.tableLabel}
            visibleRows={activeTableInfo()!.visibleRows}
            totalRows={activeTableInfo()!.totalRows}
            filterQuery={activeTableInfo()!.filterQuery}
            filterColKey={activeTableInfo()!.filterColKey}
            sort={activeTableInfo()!.sort}
            columns={activeTableInfo()!.columns}
            showSummaryRow={activeTableInfo()!.showSummaryRow}
            flattenNestedPaths={activeTableInfo()!.flattenNestedPaths ?? false}
            onToggleFlattenNestedPaths={activeTableInfo()!.supportsFlatten
              ? () => wb.toggleTableFlattenNestedPaths(activeTableInfo()!.tableId)
              : undefined}
            portal={wb.ui.portal}
            menuRegistry={wb.ui.menuRegistry}
            menuContext={getMenuContext}
            focusStack={wb.focusStack}
            locale={locale()}
            exporters={tableExporterOptions}
            onFilterChange={(q) => wb.setTableFilter(activeTableInfo()!.tableId, q)}
            onFilterColumnChange={(colKey, q) =>
              wb.setTableColumnFilter(
                activeTableInfo()!.tableId,
                colKey,
                q,
              )}
            onAddColumn={(key) =>
              wb.addTableColumn(activeTableInfo()!.tableId, key)}
            onDeleteColumn={(key) =>
              wb.deleteTableColumn(activeTableInfo()!.tableId, key)}
            onAddRow={() => wb.insertTableRow(activeTableInfo()!.tableId)}
            onInsertRowAbove={() =>
              wb.insertTableRowAbove(activeTableInfo()!.tableId)}
            onInsertRowBelow={() =>
              wb.insertTableRowBelow(activeTableInfo()!.tableId)}
            onDuplicateRows={() =>
              wb.duplicateSelectedTableRows(activeTableInfo()!.tableId)}
            onDeleteRows={() =>
              wb.deleteSelectedTableRows(activeTableInfo()!.tableId)}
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
        </div>
      {/if}
      {#if hasOpenDocument() && searchOpen()}
        <FindReplaceBar
          open={searchOpen()}
          replaceOpen={replaceOpen()}
          query={searchQuery()}
          replacement={replaceText()}
          mode={searchMode()}
          scope={searchScope()}
          caseSensitive={searchCaseSensitive()}
          preserveType={replacePreserveType()}
          matchCount={viewMode() === 'raw'
            ? rawSearchMatches().length
            : searchMatches().length}
          activeIndex={searchActiveIndex()}
          error={searchError()}
          truncated={viewMode() === 'raw' ? false : searchTruncated()}
          isRawMode={viewMode() === 'raw'}
          focusStack={wb.focusStack}
          locale={locale()}
          onQueryChange={(q) => wb.setSearchQuery(q)}
          onReplacementChange={(r) => wb.setReplaceText(r)}
          onModeChange={(m) => wb.setSearchMode(m)}
          onScopeChange={(s) => wb.setSearchScope(s)}
          onCaseSensitiveChange={(v) => wb.setSearchCaseSensitive(v)}
          onPreserveTypeChange={(v) => wb.setReplacePreserveType(v)}
          onToggleReplace={() => wb.toggleReplaceOpen()}
          onStep={(delta) => wb.stepSearchMatch(delta)}
          onReplaceOne={() => wb.replaceCurrentMatch()}
          onReplaceAll={() => wb.replaceAllMatches()}
          onClose={() => wb.closeSearch()}
        />
      {/if}
    {/snippet}
  </Workbench>

  <CloseConfirmModal
    pending={pendingCloseConfirm()}
    focusStack={wb.focusStack}
    locale={locale()}
    onSave={() => wb.confirmCloseSave()}
    onDiscard={() => wb.confirmCloseDiscard()}
    onCancel={() => wb.cancelCloseConfirm()}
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
        <span class="tt-drop-title">{dropOverlayLabel}</span>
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

  .tt-brand-mark {
    display: inline-flex;
    align-items: center;
    gap: 5px;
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

  .tt-brand-logo {
    display: block;
    flex: 0 0 18px;
    width: 18px;
    height: 18px;
    object-fit: contain;
    user-select: none;
    pointer-events: none;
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
    border-radius: 0px;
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
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 11px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-wb-seg-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-wb-seg-btn.is-active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-wb-seg-btn:disabled {
    opacity: 0.4;
    cursor: default;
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
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 11px;
    line-height: 1;
    cursor: pointer;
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

  .tt-hdr-comments {
    position: relative;
    font-family: var(--tt-font-mono, ui-monospace, monospace);
  }

  .tt-hdr-comments-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: inherit;
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 1;
    font-style: normal;
  }

  .tt-hdr-comments-dot {
    position: absolute;
    top: 2px;
    right: 2px;
    width: 5px;
    height: 5px;
    border-radius: var(--tt-radius-dot, 9999px);
    background: var(--tt-comment-marker);
    pointer-events: none;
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
    border-radius: 0px;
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
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    cursor: pointer;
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

  .tt-table-toolbar-slot {
    width: calc(100% - var(--tt-canvas-pane-right-inset, 0px));
    max-width: 100%;
    box-sizing: border-box;
    pointer-events: auto;
  }

  .tt-table-toolbar-slot.is-split {
    border-right: 1px solid var(--tt-border-strong);
  }

  .tt-drop-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--tt-z-drop-overlay, 800);
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--tt-backdrop-dim);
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
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 12px;
  }

  .tt-drop-icon {
    color: var(--tt-hue-cyan-fg);
  }

  :global(.tt-start-surface-host) {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  @media (max-width: 1080px) {
    .tt-wb-seg-label {
      display: none;
    }
  }

  @media (max-width: 860px) {
    .tt-brand-name {
      display: none;
    }
  }
</style>
