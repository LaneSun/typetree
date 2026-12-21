import {
  I18nRegistry,
  NONE_ID,
  type DocReader,
  type NodeId,
  type ReadonlySignal,
  type WritableSignal,
  signal,
} from '@typetree/core';
import {
  buildReplaceMatchesTransaction,
  queryJsonPath,
  searchJsonDocument,
  type JsonSearchMatch,
} from '@typetree/plugin-json';
import type { DocStore } from '@typetree/core';
import { isNodeAncestorOf, findFirstTabularNode } from './helpers.js';
import type {
  RawSearchMatch,
  SearchMode,
  SearchScope,
  WorkbenchViewMode,
} from './types.js';

export interface SearchTabLike {
  rawDraftText: string | null;
  readonly rawDraftDirtySignal: WritableSignal<boolean>;
  readonly session: {
    readonly drillStack: {
      readonly activeRootId: NodeId;
      readonly canPop: boolean;
    };
  };
}

export interface SearchControllerDeps {
  readonly storeSignal: ReadonlySignal<DocStore>;
  readonly viewModeSignal: ReadonlySignal<WorkbenchViewMode>;
  readonly tabStateVersionSignal: WritableSignal<number>;
  readonly ui: {
    notify(message: string, opts?: { hue?: string }): void;
  };
  readonly i18n: I18nRegistry;
  getActiveTab(): SearchTabLike | null;
  getActiveTableId(): NodeId | null;
  getRawSearchMatches(): readonly RawSearchMatch[];
  getSearchMatches(): readonly JsonSearchMatch[];
  getSearchTruncated(): boolean;
  selectRawRange(start: number, end: number): void;
  applyRawSourceTextInternal(nextText: string, label: string): boolean;
  exportTabText(tab: SearchTabLike): string;
  scheduleSessionSave(): void;
  markInteracted(): void;
  revealNode(nodeId: NodeId): void;
}

export interface SearchController {
  readonly searchOpenSignal: WritableSignal<boolean>;
  readonly searchQuerySignal: WritableSignal<string>;
  readonly searchModeSignal: WritableSignal<SearchMode>;
  readonly searchActiveIndexSignal: WritableSignal<number>;
  readonly replaceOpenSignal: WritableSignal<boolean>;
  readonly replaceTextSignal: WritableSignal<string>;
  readonly replacePreserveTypeSignal: WritableSignal<boolean>;
  readonly searchScopeSignal: WritableSignal<SearchScope>;
  readonly searchCaseSensitiveSignal: WritableSignal<boolean>;
  resolveSearchVisibleRoot(
    reader: DocReader,
    tab: SearchTabLike,
    viewMode: WorkbenchViewMode,
  ): NodeId;
  applyRawReplacementText(nextText: string, label: string): boolean;
  stepSearchMatch(delta: 1 | -1): void;
  openSearch(mode?: SearchMode): void;
  closeSearch(): void;
  setSearchQuery(q: string): void;
  setSearchMode(mode: SearchMode): void;
  openReplace(): void;
  setReplaceOpen(open: boolean): void;
  toggleReplaceOpen(): void;
  setReplaceText(text: string): void;
  setReplacePreserveType(preserve: boolean): void;
  setSearchScope(scope: SearchScope): void;
  setSearchCaseSensitive(sensitive: boolean): void;
  runReplace(matches: readonly JsonSearchMatch[]): number;
  replaceRawText(
    rawText: string,
    query: string,
    replacement: string,
    regex: boolean,
    caseSensitive: boolean,
    global: boolean,
  ): { readonly text: string; readonly count: number };
  replaceCurrentMatch(): number;
  replaceAllMatches(): number;
}

export function createSearchController(
  deps: SearchControllerDeps,
): SearchController {
  const {
    storeSignal,
    viewModeSignal,
    ui,
    i18n,
    getActiveTab,
    markInteracted,
  } = deps;

  const searchOpenSignal = signal<boolean>(false);
  const searchQuerySignal = signal<string>('');
  const searchModeSignal = signal<SearchMode>('text');
  const searchActiveIndexSignal = signal<number>(0);
  const replaceOpenSignal = signal<boolean>(false);
  const replaceTextSignal = signal<string>('');
  const replacePreserveTypeSignal = signal<boolean>(true);
  const searchScopeSignal = signal<SearchScope>('all');
  const searchCaseSensitiveSignal = signal<boolean>(false);

  function openSearch(mode?: SearchMode): void {
    if (mode !== undefined) {
      searchModeSignal.set(mode);
      searchActiveIndexSignal.set(0);
    }
    searchOpenSignal.set(true);
  }

  function closeSearch(): void {
    searchOpenSignal.set(false);
  }

  function setSearchQuery(q: string): void {
    searchQuerySignal.set(q);
    searchActiveIndexSignal.set(0);
  }

  function setSearchMode(mode: SearchMode): void {
    searchModeSignal.set(mode);
    searchActiveIndexSignal.set(0);
  }

  function resolveSearchVisibleRoot(
    reader: DocReader,
    tab: SearchTabLike,
    viewMode: WorkbenchViewMode,
  ): NodeId {
    const drillRoot = tab.session.drillStack.activeRootId;
    if (tab.session.drillStack.canPop && reader.exists(drillRoot)) {
      return drillRoot;
    }
    if (viewMode === 'table') {
      return (
        deps.getActiveTableId() ??
        findFirstTabularNode(reader, reader.rootId, true) ??
        reader.rootId
      );
    }
    return reader.rootId;
  }

  function applyRawReplacementText(nextText: string, label: string): boolean {
    const tab = getActiveTab();
    if (tab === null) return false;
    const applied = deps.applyRawSourceTextInternal(nextText, label);
    if (applied) {
      tab.rawDraftText = null;
      tab.rawDraftDirtySignal.set(false);
      deps.tabStateVersionSignal.set(deps.tabStateVersionSignal.peek() + 1);
      deps.scheduleSessionSave();
      return true;
    }
    tab.rawDraftText = nextText;
    tab.rawDraftDirtySignal.set(nextText !== deps.exportTabText(tab));
    deps.tabStateVersionSignal.set(deps.tabStateVersionSignal.peek() + 1);
    deps.scheduleSessionSave();
    return false;
  }

  function stepSearchMatch(delta: 1 | -1): void {
    if (viewModeSignal.peek() === 'raw') {
      const rawMatches = deps.getRawSearchMatches();
      if (rawMatches.length === 0) return;
      const nextIdx =
        (searchActiveIndexSignal.peek() + delta + rawMatches.length) %
        rawMatches.length;
      searchActiveIndexSignal.set(nextIdx);
      const hit = rawMatches[nextIdx];
      if (hit !== undefined) {
        deps.selectRawRange?.(hit.start, hit.end);
      }
      return;
    }
    const matches = deps.getSearchMatches();
    if (matches.length === 0) return;
    const nextIdx =
      (searchActiveIndexSignal.peek() + delta + matches.length) % matches.length;
    searchActiveIndexSignal.set(nextIdx);
    const hit = matches[nextIdx];
    if (hit !== undefined) deps.revealNode(hit.nodeId);
  }

  function openReplace(): void {
    replaceOpenSignal.set(true);
    searchOpenSignal.set(true);
  }

  function setReplaceOpen(open: boolean): void {
    replaceOpenSignal.set(open);
  }

  function toggleReplaceOpen(): void {
    replaceOpenSignal.set(!replaceOpenSignal.peek());
  }

  function setReplaceText(text: string): void {
    replaceTextSignal.set(text);
  }

  function setReplacePreserveType(preserve: boolean): void {
    replacePreserveTypeSignal.set(preserve);
  }

  function setSearchScope(scope: SearchScope): void {
    searchScopeSignal.set(scope);
    searchActiveIndexSignal.set(0);
  }

  function setSearchCaseSensitive(sensitive: boolean): void {
    searchCaseSensitiveSignal.set(sensitive);
    searchActiveIndexSignal.set(0);
  }

  function runReplace(matches: readonly JsonSearchMatch[]): number {
    const query = searchQuerySignal.peek().trim();
    if (query.length === 0 || matches.length === 0) return 0;
    deps.markInteracted();
    const store = storeSignal.peek();
    const scope = searchScopeSignal.peek();
    const result = buildReplaceMatchesTransaction(store, matches, {
      query,
      replacement: replaceTextSignal.peek(),
      caseSensitive: searchCaseSensitiveSignal.peek(),
      regex: searchModeSignal.peek() === 'regex',
      preserveType: replacePreserveTypeSignal.peek(),
      scope,
    });
    if (result.error !== undefined) {
      ui.notify(result.error, { hue: 'red' });
      return 0;
    }
    if (result.tx !== null) store.dispatch(result.tx);
    if (result.replacedCount > 0) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? `Replaced ${result.replacedCount} match(es)`
          : `已替换 ${result.replacedCount} 处匹配`,
        { hue: 'green' },
      );
    }
    return result.replacedCount;
  }

  function replaceRawText(
    rawText: string,
    query: string,
    replacement: string,
    regex: boolean,
    caseSensitive: boolean,
    global: boolean,
  ): { readonly text: string; readonly count: number } {
    if (query.length === 0) return { text: rawText, count: 0 };
    if (regex) {
      let pattern: RegExp;
      try {
        pattern = new RegExp(query, caseSensitive ? 'g' : 'gi');
      } catch {
        return { text: rawText, count: 0 };
      }
      const counter = new RegExp(pattern.source, pattern.flags);
      let count = 0;
      let match: RegExpExecArray | null;
      while ((match = counter.exec(rawText)) !== null) {
        count++;
        if (match[0].length === 0) {
          counter.lastIndex++;
          if (counter.lastIndex > rawText.length) break;
        }
      }
      if (count === 0) return { text: rawText, count: 0 };
      if (!global) {
        const single = new RegExp(query, caseSensitive ? '' : 'i');
        return {
          text: rawText.replace(single, replacement),
          count: 1,
        };
      }
      return {
        text: rawText.replace(pattern, replacement),
        count,
      };
    }
    if (caseSensitive) {
      let count = 0;
      let index = 0;
      let text = '';
      let found = false;
      while (true) {
        const next = rawText.indexOf(query, index);
        if (next < 0) break;
        found = true;
        text += rawText.slice(index, next) + replacement;
        index = next + query.length;
        count++;
        if (!global) break;
      }
      if (!found) return { text: rawText, count: 0 };
      if (global) text += rawText.slice(index);
      else text += rawText.slice(index);
      return { text, count };
    }
    const lowerText = rawText.toLowerCase();
    const lowerQuery = query.toLowerCase();
    let count = 0;
    let index = 0;
    let text = '';
    let found = false;
    while (true) {
      const next = lowerText.indexOf(lowerQuery, index);
      if (next < 0) break;
      found = true;
      text += rawText.slice(index, next) + replacement;
      index = next + query.length;
      count++;
      if (!global) break;
    }
    if (!found) return { text: rawText, count: 0 };
    text += rawText.slice(index);
    return { text, count };
  }

  function replaceCurrentMatch(): number {
    if (viewModeSignal.peek() === 'raw') {
      const tab = getActiveTab();
      if (tab === null) return 0;
      const hits = deps.getRawSearchMatches();
      if (hits.length === 0) return 0;
      const idx = Math.min(
        Math.max(searchActiveIndexSignal.peek(), 0),
        hits.length - 1,
      );
      const hit = hits[idx];
      if (hit === undefined) return 0;
      const query = searchQuerySignal.peek().trim();
      if (query.length === 0) return 0;
      const rawText = tab.rawDraftText ?? deps.exportTabText(tab);
      const nextText =
        rawText.slice(0, hit.start) +
        replaceTextSignal.peek() +
        rawText.slice(hit.end);
      deps.markInteracted();
      applyRawReplacementText(nextText, 'Replace match (raw)');
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? 'Replaced 1 match'
          : '已替换 1 处匹配',
        { hue: 'green' },
      );
      return 1;
    }
    const matches = deps.getSearchMatches();
    if (matches.length === 0) return 0;
    const idx = Math.min(
      Math.max(searchActiveIndexSignal.peek(), 0),
      matches.length - 1,
    );
    const match = matches[idx];
    if (match === undefined) return 0;
    return runReplace([match]);
  }

  function replaceAllMatches(): number {
    if (viewModeSignal.peek() === 'raw') {
      const tab = getActiveTab();
      if (tab === null) return 0;
      const query = searchQuerySignal.peek().trim();
      if (query.length === 0) return 0;
      const rawText = tab.rawDraftText ?? deps.exportTabText(tab);
      const mode = searchModeSignal.peek();
      const result = replaceRawText(
        rawText,
        query,
        replaceTextSignal.peek(),
        mode === 'regex',
        searchCaseSensitiveSignal.peek(),
        true,
      );
      if (result.count === 0) return 0;
      deps.markInteracted();
      applyRawReplacementText(result.text, 'Replace all (raw)');
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? `Replaced ${result.count} match(es)`
          : `已替换 ${result.count} 处匹配`,
        { hue: 'green' },
      );
      return result.count;
    }
    if (deps.getSearchTruncated()) {
      const query = searchQuerySignal.peek().trim();
      if (query.length === 0) return 0;
      const store = storeSignal.peek();
      const tab = getActiveTab();
      if (tab === null) return 0;
      const reader = store.reader;
      const scope = searchScopeSignal.peek();
      const mode = searchModeSignal.peek();
      const caseSensitive = searchCaseSensitiveSignal.peek();
      const viewMode = viewModeSignal.peek();
      const visibleRootId = resolveSearchVisibleRoot(reader, tab, viewMode);
      let matches: readonly JsonSearchMatch[];
      if (mode === 'jsonpath' || query.startsWith('$')) {
        matches = queryJsonPath(reader, query).matches;
      } else {
        matches = searchJsonDocument(reader, query, {
          regex: mode === 'regex',
          caseSensitive,
          keysOnly: scope === 'keys',
          valuesOnly: scope === 'values',
          maxResults: Number.MAX_SAFE_INTEGER,
        });
      }
      const scoped =
        visibleRootId === reader.rootId
          ? matches
          : matches.filter((match) =>
              isNodeAncestorOf(reader, visibleRootId, match.nodeId),
            );
      return runReplace(scoped);
    }
    return runReplace(deps.getSearchMatches());
  }

  return {
    searchOpenSignal,
    searchQuerySignal,
    searchModeSignal,
    searchActiveIndexSignal,
    replaceOpenSignal,
    replaceTextSignal,
    replacePreserveTypeSignal,
    searchScopeSignal,
    searchCaseSensitiveSignal,
    resolveSearchVisibleRoot,
    applyRawReplacementText,
    stepSearchMatch,
    openSearch,
    closeSearch,
    setSearchQuery,
    setSearchMode,
    openReplace,
    setReplaceOpen,
    toggleReplaceOpen,
    setReplaceText,
    setReplacePreserveType,
    setSearchScope,
    setSearchCaseSensitive,
    runReplace,
    replaceRawText,
    replaceCurrentMatch,
    replaceAllMatches,
  };
}
