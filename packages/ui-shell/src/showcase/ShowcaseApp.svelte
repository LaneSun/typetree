<script lang="ts">
  import { untrack } from 'svelte';
  import {
    FLAG_HAS_ERROR,
    FLAG_IS_KEY,
    FocusLayer,
    NodeKind,
    ScalarSubKind,
    TraitBit,
    effect as runEffect,
    type DocReader,
    type FocusKeyEvent,
    type NodeId,
    type SemanticSelection,
  } from '@typetree/core';
  import type { Disposer } from '@typetree/kernel';
  import type {
    AnchorRect,
    FileMenuAction,
    ThemeService,
  } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import { createThemeService } from '../tokens/theme-service.js';
  import { fromSignal } from '../workbench/signal-bridge.svelte.js';
  import Workbench from '../workbench/Workbench.svelte';
  import {
    createShowcaseState,
    type ShowcaseState,
    type ShowcaseViewMode,
    type ShowcaseViewportRenderer,
  } from './demo-scene.js';

  interface Props {
    theme?: ThemeService;
    viewportRenderer?: ShowcaseViewportRenderer;
  }

  interface MappingPair {
    readonly keyId: NodeId | null;
    readonly valueId: NodeId;
  }

  function childIdsOf(reader: DocReader, parentId: NodeId): NodeId[] {
    const ids: NodeId[] = [];
    for (const child of reader.childrenOf(parentId)) ids.push(child);
    return ids;
  }

  function readKeyText(reader: DocReader, keyId: NodeId): string {
    return reader.keyOf(keyId) ?? reader.rawText(keyId);
  }

  function isMappingLike(reader: DocReader, nodeId: NodeId): boolean {
    const kind = reader.kind(nodeId);
    if (kind === NodeKind.Mapping) return true;
    return (
      kind === NodeKind.Construct &&
      (reader.traits(nodeId) & TraitBit.Mapping) !== 0
    );
  }

  function isSequenceLike(reader: DocReader, nodeId: NodeId): boolean {
    const kind = reader.kind(nodeId);
    if (kind === NodeKind.Sequence) return true;
    return (
      kind === NodeKind.Construct &&
      (reader.traits(nodeId) & TraitBit.Seq) !== 0
    );
  }

  function mappingPairs(reader: DocReader, mappingId: NodeId): MappingPair[] {
    const children = childIdsOf(reader, mappingId);
    const pairs: MappingPair[] = [];
    for (let i = 0; i + 1 < children.length; i += 2) {
      const keyId = children[i];
      const valueId = children[i + 1];
      if (valueId === undefined) break;
      pairs.push({
        keyId: keyId ?? null,
        valueId,
      });
    }
    return pairs;
  }

  function matrixColumns(reader: DocReader, sequenceId: NodeId): number {
    if (!isSequenceLike(reader, sequenceId)) return 0;
    const rows = childIdsOf(reader, sequenceId);
    if (rows.length === 0) return 0;
    let cols = 0;
    let hasCell = false;
    for (const rowId of rows) {
      if (!isSequenceLike(reader, rowId)) return 0;
      const cells = childIdsOf(reader, rowId);
      if (cells.length > cols) cols = cells.length;
      for (const cellId of cells) {
        if (reader.kind(cellId) !== NodeKind.Scalar) return 0;
        if (reader.subKind(cellId) !== ScalarSubKind.Number) return 0;
        hasCell = true;
      }
    }
    return hasCell ? cols : 0;
  }

  function isMappingRowArray(reader: DocReader, sequenceId: NodeId): boolean {
    if (!isSequenceLike(reader, sequenceId)) return false;
    const rows = childIdsOf(reader, sequenceId);
    if (rows.length === 0) return false;
    for (const rowId of rows) {
      if (!isMappingLike(reader, rowId)) return false;
    }
    return true;
  }

  function mappingColumnKeys(
    reader: DocReader,
    mappingId: NodeId,
  ): string[] {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const pair of mappingPairs(reader, mappingId)) {
      const key =
        pair.keyId !== null ? readKeyText(reader, pair.keyId) : '';
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
    return keys;
  }

  function findFirstMappingArray(
    reader: DocReader,
    rootId: NodeId,
  ): NodeId | null {
    const stack: NodeId[] = [rootId];
    const seen = new Set<NodeId>();
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (isMappingRowArray(reader, id)) return id;
      const children = childIdsOf(reader, id);
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push(children[i]!);
      }
    }
    return null;
  }

  function selectedNodeSet(
    selection: SemanticSelection | null,
  ): ReadonlySet<NodeId> {
    const ids = new Set<NodeId>();
    if (selection === null) return ids;
    switch (selection.type) {
      case 'nodes':
        for (const id of selection.nodeIds) ids.add(id);
        ids.add(selection.focusId);
        break;
      case 'slot':
        ids.add(selection.parentId);
        break;
      case 'cells':
        ids.add(selection.focus.cellNodeId ?? selection.focus.rowId);
        ids.add(selection.anchor.cellNodeId ?? selection.anchor.rowId);
        break;
      case 'text':
        ids.add(selection.nodeId);
        break;
    }
    return ids;
  }

  function eventElement(event: Event): Element | null {
    const target = event.target;
    if (
      target !== null &&
      typeof target === 'object' &&
      typeof (target as Element).closest === 'function'
    ) {
      return target as Element;
    }
    return null;
  }

  function inferScalarSubKind(
    current: number,
    nextValue: string,
  ): ScalarSubKind {
    if (current === ScalarSubKind.String) return ScalarSubKind.String;
    if (current === ScalarSubKind.Number) return ScalarSubKind.Number;
    if (current === ScalarSubKind.BigInt) return ScalarSubKind.BigInt;
    if (current === ScalarSubKind.BoolTrue || current === ScalarSubKind.BoolFalse) {
      if (nextValue === 'true') return ScalarSubKind.BoolTrue;
      if (nextValue === 'false') return ScalarSubKind.BoolFalse;
      return current as ScalarSubKind;
    }
    if (current === ScalarSubKind.Null) {
      if (nextValue === 'null') return ScalarSubKind.Null;
      if (nextValue === 'true') return ScalarSubKind.BoolTrue;
      if (nextValue === 'false') return ScalarSubKind.BoolFalse;
      if (nextValue.trim().length > 0 && Number.isFinite(Number(nextValue))) {
        return ScalarSubKind.Number;
      }
      return ScalarSubKind.String;
    }
    return current as ScalarSubKind;
  }

  function mountFallbackViewport(
    host: HTMLElement,
    showcase: ShowcaseState,
    theme: ThemeService,
  ): Disposer {
    const doc = host.ownerDocument;
    const win = doc.defaultView;
    const root = doc.createElement('div');
    root.className = 'tt-fb-root tt-scrollbar';
    root.dataset.view = 'tree';
    host.appendChild(root);

    const expandedExtras = new Set<NodeId>();
    let disposed = false;
    let cancelActiveEditor: (() => void) | null = null;

    const nowMs = (): number => {
      const perf =
        win?.performance ??
        (typeof performance !== 'undefined' ? performance : undefined);
      if (perf !== undefined && typeof perf.now === 'function') {
        return perf.now();
      }
      return Date.now();
    };

    const renderScalar = (reader: DocReader, nodeId: NodeId): HTMLElement => {
      const span = doc.createElement('span');
      span.classList.add('tt-fb-node', 'tt-fb-scalar');
      span.dataset.nodeId = String(nodeId);
      span.dataset.scalar = 'true';
      const subKind = reader.subKind(nodeId);
      const raw = reader.rawText(nodeId);
      switch (subKind) {
        case ScalarSubKind.Null:
          span.classList.add('tt-fb-null');
          span.textContent = raw.length > 0 ? raw : 'null';
          break;
        case ScalarSubKind.BoolTrue:
          span.classList.add('tt-fb-bool', 'tt-fb-bool-true');
          span.textContent = 'true';
          break;
        case ScalarSubKind.BoolFalse:
          span.classList.add('tt-fb-bool', 'tt-fb-bool-false');
          span.textContent = 'false';
          break;
        case ScalarSubKind.Number:
          span.classList.add('tt-fb-number');
          span.textContent = raw;
          break;
        case ScalarSubKind.String:
          span.classList.add('tt-fb-string');
          span.textContent = `"${raw}"`;
          break;
        default:
          span.classList.add('tt-fb-number');
          span.textContent = raw;
          break;
      }
      return span;
    };

    const renderErrored = (reader: DocReader, nodeId: NodeId): HTMLElement => {
      const box = doc.createElement('div');
      box.classList.add('tt-fb-node', 'tt-fb-error');
      box.dataset.nodeId = String(nodeId);
      const tag = doc.createElement('span');
      tag.className = 'tt-fb-err-tag';
      tag.textContent = 'ERR';
      const raw = doc.createElement('code');
      raw.className = 'tt-fb-err-raw';
      const text = reader.rawText(nodeId);
      raw.textContent = text.length > 160 ? `${text.slice(0, 157)}…` : text;
      box.append(tag, raw);
      return box;
    };

    const renderEmptyBadge = (
      nodeId: NodeId,
      text: string,
      title: string,
    ): HTMLElement => {
      const badge = doc.createElement('span');
      badge.classList.add('tt-fb-node', 'tt-fb-empty-badge');
      badge.dataset.nodeId = String(nodeId);
      badge.textContent = text;
      badge.title = title;
      return badge;
    };

    const renderMapping = (
      reader: DocReader,
      nodeId: NodeId,
      pairs: readonly MappingPair[],
      selected: ReadonlySet<NodeId>,
    ): HTMLElement => {
      const grid = doc.createElement('div');
      grid.classList.add('tt-fb-node', 'tt-fb-kv', 'kv-grid');
      grid.dataset.nodeId = String(nodeId);
      for (const pair of pairs) {
        const keyCell = doc.createElement('div');
        keyCell.className = 'tt-fb-key';
        if (pair.keyId !== null) {
          keyCell.dataset.nodeId = String(pair.keyId);
          if (selected.has(pair.keyId)) keyCell.classList.add('is-selected');
        }
        const keyText = doc.createElement('span');
        keyText.className = 'tt-fb-key-text';
        keyText.textContent =
          pair.keyId !== null ? readKeyText(reader, pair.keyId) : '';
        const arrow = doc.createElement('span');
        arrow.className = 'tt-fb-key-arrow';
        arrow.textContent = '→';
        arrow.setAttribute('aria-hidden', 'true');
        keyCell.append(keyText, arrow);

        const valueCell = doc.createElement('div');
        valueCell.className = 'tt-fb-kv-value';
        valueCell.appendChild(renderNode(reader, pair.valueId, selected));
        grid.append(keyCell, valueCell);
      }
      return grid;
    };

    const renderMatrix = (
      reader: DocReader,
      nodeId: NodeId,
      rows: readonly NodeId[],
      cols: number,
      selected: ReadonlySet<NodeId>,
    ): HTMLElement => {
      const grid = doc.createElement('div');
      grid.classList.add('tt-fb-node', 'tt-fb-matrix', 'matrix-grid');
      grid.dataset.nodeId = String(nodeId);
      grid.style.gridTemplateColumns = `repeat(${cols}, minmax(34px, 1fr))`;
      for (const rowId of rows) {
        const cells = childIdsOf(reader, rowId);
        for (let c = 0; c < cols; c++) {
          const cellId = cells[c];
          if (cellId === undefined) {
            const empty = doc.createElement('div');
            empty.className = 'tt-fb-matrix-empty';
            grid.appendChild(empty);
            continue;
          }
          const cell = renderNode(reader, cellId, selected);
          cell.classList.add('tt-fb-matrix-cell');
          grid.appendChild(cell);
        }
      }
      return grid;
    };

    const renderDataTable = (
      reader: DocReader,
      containerId: NodeId,
      rows: readonly NodeId[],
      selected: ReadonlySet<NodeId>,
    ): HTMLElement => {
      const table = doc.createElement('table');
      table.classList.add('tt-fb-node', 'tt-fb-table', 'data-table');
      table.dataset.nodeId = String(containerId);

      const firstRow = rows[0];
      const columns =
        firstRow !== undefined ? mappingColumnKeys(reader, firstRow) : [];
      const colIndex = new Map<string, number>();
      columns.forEach((column, index) => colIndex.set(column, index));

      const thead = doc.createElement('thead');
      const headRow = doc.createElement('tr');
      const indexHead = doc.createElement('th');
      indexHead.className = 'tt-fb-th tt-fb-row-index';
      indexHead.textContent = '#';
      headRow.appendChild(indexHead);
      for (const column of columns) {
        const th = doc.createElement('th');
        th.className = 'tt-fb-th';
        th.textContent = column;
        headRow.appendChild(th);
      }
      const extraHead = doc.createElement('th');
      extraHead.className = 'tt-fb-th tt-fb-extra-th';
      extraHead.textContent = '+';
      headRow.appendChild(extraHead);
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = doc.createElement('tbody');
      rows.forEach((rowId, rowIndex) => {
        const pairs = mappingPairs(reader, rowId);
        const byKey = new Map<string, NodeId>();
        const extras: Array<{ readonly key: string; readonly valueId: NodeId }> =
          [];
        for (const pair of pairs) {
          const key =
            pair.keyId !== null ? readKeyText(reader, pair.keyId) : '';
          if (colIndex.has(key)) {
            if (!byKey.has(key)) byKey.set(key, pair.valueId);
          } else {
            extras.push({ key, valueId: pair.valueId });
          }
        }

        const tr = doc.createElement('tr');
        tr.className = 'tt-fb-tr';
        tr.dataset.nodeId = String(rowId);
        if (selected.has(rowId)) tr.classList.add('is-selected');

        const indexCell = doc.createElement('td');
        indexCell.className = 'tt-fb-td tt-fb-row-index';
        indexCell.textContent = String(rowIndex);
        tr.appendChild(indexCell);

        for (const column of columns) {
          const td = doc.createElement('td');
          td.className = 'tt-fb-td';
          const valueId = byKey.get(column);
          if (valueId === undefined) {
            const ghost = doc.createElement('span');
            ghost.className = 'tt-fb-ghost';
            ghost.textContent = '∅';
            ghost.title = 'missing field';
            td.appendChild(ghost);
          } else {
            td.appendChild(renderCompactValue(reader, valueId, selected));
          }
          tr.appendChild(td);
        }

        const extraCell = doc.createElement('td');
        extraCell.className = 'tt-fb-td tt-fb-extra-cell';
        if (extras.length > 0) {
          const expanded = expandedExtras.has(rowId);
          const badge = doc.createElement('button');
          badge.type = 'button';
          badge.className = 'tt-fb-extra-badge';
          badge.dataset.extraToggle = String(rowId);
          badge.textContent = expanded
            ? `−${extras.length}`
            : `+${extras.length}`;
          badge.title = extras.map((entry) => entry.key).join(', ');
          badge.setAttribute('aria-expanded', expanded ? 'true' : 'false');
          extraCell.appendChild(badge);
        }
        tr.appendChild(extraCell);
        tbody.appendChild(tr);

        if (expandedExtras.has(rowId) && extras.length > 0) {
          const extraRow = doc.createElement('tr');
          extraRow.className = 'tt-fb-extra-row';
          const panel = doc.createElement('td');
          panel.className = 'tt-fb-extra-panel';
          panel.colSpan = columns.length + 2;
          const grid = doc.createElement('div');
          grid.className = 'tt-fb-extra-grid';
          for (const extra of extras) {
            const keyCell = doc.createElement('div');
            keyCell.className = 'tt-fb-extra-key';
            keyCell.textContent = extra.key;
            const valueCell = doc.createElement('div');
            valueCell.className = 'tt-fb-extra-value';
            valueCell.appendChild(
              renderCompactValue(reader, extra.valueId, selected),
            );
            grid.append(keyCell, valueCell);
          }
          panel.appendChild(grid);
          extraRow.appendChild(panel);
          tbody.appendChild(extraRow);
        }
      });
      table.appendChild(tbody);
      return table;
    };

    const renderRootKvTable = (
      reader: DocReader,
      rootId: NodeId,
      pairs: readonly MappingPair[],
      selected: ReadonlySet<NodeId>,
    ): HTMLElement => {
      const table = doc.createElement('table');
      table.classList.add(
        'tt-fb-node',
        'tt-fb-table',
        'data-table',
        'kv-table',
      );
      table.dataset.nodeId = String(rootId);
      const thead = doc.createElement('thead');
      const headRow = doc.createElement('tr');
      for (const label of ['Key', 'Value']) {
        const th = doc.createElement('th');
        th.className = 'tt-fb-th';
        th.textContent = label;
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = doc.createElement('tbody');
      for (const pair of pairs) {
        const tr = doc.createElement('tr');
        tr.className = 'tt-fb-tr';
        tr.dataset.nodeId = String(pair.valueId);
        if (selected.has(pair.valueId)) tr.classList.add('is-selected');
        const keyCell = doc.createElement('td');
        keyCell.className = 'tt-fb-td tt-fb-key';
        if (pair.keyId !== null) {
          keyCell.dataset.nodeId = String(pair.keyId);
          if (selected.has(pair.keyId)) keyCell.classList.add('is-selected');
        }
        const keyText = doc.createElement('span');
        keyText.className = 'tt-fb-key-text';
        keyText.textContent =
          pair.keyId !== null ? readKeyText(reader, pair.keyId) : '';
        const arrow = doc.createElement('span');
        arrow.className = 'tt-fb-key-arrow';
        arrow.textContent = '→';
        arrow.setAttribute('aria-hidden', 'true');
        keyCell.append(keyText, arrow);
        const valueCell = doc.createElement('td');
        valueCell.className = 'tt-fb-td';
        valueCell.appendChild(
          renderCompactValue(reader, pair.valueId, selected),
        );
        tr.append(keyCell, valueCell);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return table;
    };

    const renderCompactValue = (
      reader: DocReader,
      nodeId: NodeId,
      selected: ReadonlySet<NodeId>,
    ): HTMLElement => {
      if (!reader.exists(nodeId)) {
        const ghost = doc.createElement('span');
        ghost.className = 'tt-fb-ghost';
        ghost.textContent = '∅';
        return ghost;
      }
      const kind = reader.kind(nodeId);
      if (kind === NodeKind.Scalar || kind === NodeKind.Error) {
        return renderNode(reader, nodeId, selected);
      }
      const span = doc.createElement('span');
      span.classList.add('tt-fb-node', 'tt-fb-compact-container');
      span.dataset.nodeId = String(nodeId);
      const count = reader.childCount(nodeId);
      const sequence =
        kind === NodeKind.Sequence ||
        (kind === NodeKind.Construct &&
          (reader.traits(nodeId) & TraitBit.Seq) !== 0);
      span.textContent = sequence ? `[${count}]` : `{${count}}`;
      if (selected.has(nodeId)) span.classList.add('is-selected');
      return span;
    };

    const renderSequence = (
      reader: DocReader,
      nodeId: NodeId,
      selected: ReadonlySet<NodeId>,
    ): HTMLElement => {
      const rows = childIdsOf(reader, nodeId);
      if (rows.length === 0) {
        return renderEmptyBadge(nodeId, '[]', 'empty array');
      }
      const matrixCols = matrixColumns(reader, nodeId);
      if (matrixCols > 0) {
        return renderMatrix(reader, nodeId, rows, matrixCols, selected);
      }
      if (isMappingRowArray(reader, nodeId)) {
        return renderDataTable(reader, nodeId, rows, selected);
      }
      const stack = doc.createElement('div');
      stack.classList.add('tt-fb-node', 'tt-fb-array');
      stack.dataset.nodeId = String(nodeId);
      rows.forEach((childId, index) => {
        const row = doc.createElement('div');
        row.className = 'tt-fb-array-row';
        row.dataset.nodeId = String(childId);
        const gutter = doc.createElement('span');
        gutter.className = 'tt-fb-array-index';
        gutter.textContent = `[${index}]`;
        gutter.setAttribute('aria-hidden', 'true');
        const body = doc.createElement('div');
        body.className = 'tt-fb-array-item';
        body.appendChild(renderNode(reader, childId, selected));
        row.append(gutter, body);
        stack.appendChild(row);
      });
      return stack;
    };

    function renderNode(
      reader: DocReader,
      nodeId: NodeId,
      selected: ReadonlySet<NodeId>,
    ): HTMLElement {
      let element: HTMLElement;
      if (!reader.exists(nodeId)) {
        element = doc.createElement('span');
        element.classList.add('tt-fb-node', 'tt-fb-ghost');
        element.dataset.nodeId = String(nodeId);
        element.textContent = '∅';
        return element;
      }
      const kind = reader.kind(nodeId);
      if (
        kind === NodeKind.Error ||
        (reader.flags(nodeId) & FLAG_HAS_ERROR) !== 0
      ) {
        element = renderErrored(reader, nodeId);
      } else if (kind === NodeKind.Scalar) {
        element = renderScalar(reader, nodeId);
      } else if (isMappingLike(reader, nodeId)) {
        const pairs = mappingPairs(reader, nodeId);
        element =
          pairs.length === 0
            ? renderEmptyBadge(nodeId, '{}', 'empty object')
            : renderMapping(reader, nodeId, pairs, selected);
      } else if (isSequenceLike(reader, nodeId)) {
        element = renderSequence(reader, nodeId, selected);
      } else {
        element = doc.createElement('span');
        element.classList.add('tt-fb-node', 'tt-fb-unknown');
        element.dataset.nodeId = String(nodeId);
        const raw = reader.rawText(nodeId);
        element.textContent = raw.length > 0 ? raw : String(kind);
      }
      if (selected.has(nodeId)) element.classList.add('is-selected');
      return element;
    }

    const renderRawView = (): HTMLElement => {
      const wrap = doc.createElement('div');
      wrap.className = 'tt-fb-raw';
      const bar = doc.createElement('div');
      bar.className = 'tt-fb-raw-bar';
      const info = doc.createElement('span');
      info.className = 'tt-fb-raw-info';
      info.textContent = 'JSON';
      const action = doc.createElement('button');
      action.type = 'button';
      action.className = 'tt-fb-raw-action';
      action.textContent = showcase.i18n.t('raw.editPaste');
      action.addEventListener('click', (event) => {
        event.stopPropagation();
        showcase.openPasteModal();
      });
      bar.append(info, action);
      wrap.appendChild(bar);

      const source = showcase.exportJsonText();
      const lines = source.split('\n');
      const body = doc.createElement('div');
      body.className = 'tt-fb-raw-lines';
      lines.forEach((line, index) => {
        const row = doc.createElement('div');
        row.className = 'tt-fb-raw-line';
        const lineNo = doc.createElement('span');
        lineNo.className = 'tt-fb-raw-lineno';
        lineNo.textContent = String(index + 1);
        lineNo.setAttribute('aria-hidden', 'true');
        const code = doc.createElement('span');
        code.className = 'tt-fb-raw-code';
        code.textContent = line.length > 0 ? line : ' ';
        row.append(lineNo, code);
        body.appendChild(row);
      });
      wrap.appendChild(body);
      return wrap;
    };

    const renderDom = (): void => {
      if (disposed) return;
      const start = nowMs();
      const store = showcase.store.peek();
      const reader = store.reader;
      const selection = showcase.selection.peek();
      const selected = selectedNodeSet(selection);
      const viewMode = showcase.viewMode.peek();
      const rootId = reader.rootId;

      const view = doc.createElement('div');
      view.className = 'tt-fb-view';
      view.dataset.view = viewMode;

      if (viewMode === 'raw') {
        view.appendChild(renderRawView());
      } else if (viewMode === 'table') {
        if (rootId !== undefined && reader.exists(rootId)) {
          const arrayId = findFirstMappingArray(reader, rootId);
          if (arrayId !== null) {
            view.appendChild(
              renderDataTable(reader, arrayId, childIdsOf(reader, arrayId), selected),
            );
          } else if (isMappingLike(reader, rootId)) {
            const pairs = mappingPairs(reader, rootId);
            view.appendChild(
              pairs.length === 0
                ? renderEmptyBadge(rootId, '{}', 'empty object')
                : renderRootKvTable(reader, rootId, pairs, selected),
            );
          } else {
            view.appendChild(renderNode(reader, rootId, selected));
          }
        }
      } else if (rootId !== undefined && reader.exists(rootId)) {
        view.appendChild(renderNode(reader, rootId, selected));
      }

      const scrollTop = root.scrollTop;
      const scrollLeft = root.scrollLeft;
      root.dataset.view = viewMode;
      root.replaceChildren(view);
      root.scrollTop = scrollTop;
      root.scrollLeft = scrollLeft;

      const elapsed = Math.max(0, nowMs() - start);
      const activeSlow = showcase.slowPlugin.peek();
      showcase.setFrameSample(
        activeSlow !== null ? elapsed + activeSlow.ms : elapsed,
        activeSlow,
      );
    };

    const openInlineEditor = (nodeId: NodeId): void => {
      if (cancelActiveEditor !== null) cancelActiveEditor();
      const reader = showcase.store.peek().reader;
      if (!reader.exists(nodeId) || reader.kind(nodeId) !== NodeKind.Scalar) {
        return;
      }
      if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) return;
      const raw = reader.rawText(nodeId);
      const subKind = reader.subKind(nodeId);
      const multiline = subKind === ScalarSubKind.String && raw.includes('\n');
      const input = multiline
        ? doc.createElement('textarea')
        : doc.createElement('input');
      if (input.tagName === 'INPUT') {
        (input as HTMLInputElement).type = 'text';
      }
      input.className = 'tt-fb-inline-editor';
      input.value = raw;
      const cell =
        root.querySelector<HTMLElement>(`[data-node-id="${nodeId}"][data-scalar="true"]`);
      const rect = cell?.getBoundingClientRect();
      const left = rect !== undefined ? Math.max(0, rect.left) : 0;
      const top = rect !== undefined ? Math.max(0, rect.top) : 0;
      const width = rect !== undefined ? Math.max(80, rect.width) : 120;
      const height = rect !== undefined ? Math.max(20, rect.height) : 20;
      input.style.position = 'fixed';
      input.style.left = `${left}px`;
      input.style.top = `${top}px`;
      input.style.minWidth = `${width}px`;
      if (multiline) {
        input.style.width = `${Math.max(180, width + 32)}px`;
        input.style.height = `${Math.max(54, height + 36)}px`;
      }
      input.style.zIndex = '940';
      input.setAttribute('spellcheck', 'false');
      input.setAttribute('aria-label', 'Edit value');
      host.appendChild(input);

      let settled = false;
      let disposeFrame: Disposer | null = null;

      function cleanup(): void {
        input.removeEventListener('keydown', onEditorKeydown);
        input.removeEventListener('blur', onEditorBlur);
        if (disposeFrame !== null) {
          disposeFrame();
          disposeFrame = null;
        }
        input.remove();
        if (cancelActiveEditor === cancel) cancelActiveEditor = null;
      }

      function cancel(): void {
        if (settled) return;
        settled = true;
        cleanup();
      }

      function commit(): void {
        if (settled) return;
        settled = true;
        const nextValue = input.value;
        const nextSubKind = inferScalarSubKind(subKind, nextValue);
        cleanup();
        showcase.selectNode(nodeId);
        if (nextValue !== raw || nextSubKind !== subKind) {
          showcase.editScalar(nodeId, nextValue, nextSubKind);
        }
      }

      function onEditorBlur(): void {
        commit();
      }

      function onEditorKeydown(event: Event): void {
        const keyEvent = event as KeyboardEvent;
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          cancel();
          return;
        }
        if (keyEvent.key === 'Enter') {
          if (
            multiline &&
            keyEvent.shiftKey &&
            !keyEvent.ctrlKey &&
            !keyEvent.metaKey
          ) {
            return;
          }
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          commit();
        }
      }

      input.addEventListener('keydown', onEditorKeydown);
      input.addEventListener('blur', onEditorBlur);
      disposeFrame = showcase.focusStack.push({
        id: `showcase:inline-edit:${nodeId}`,
        layer: FocusLayer.InlineEdit,
        onKey: (event: FocusKeyEvent) => {
          if (event.key === 'Escape') {
            cancel();
            return true;
          }
          if (event.key === 'Enter') {
            if (multiline && event.shiftKey && !event.ctrlKey && !event.metaKey) {
              return false;
            }
            commit();
            return true;
          }
          return false;
        },
        onCancel: cancel,
      });
      cancelActiveEditor = cancel;
      if (!settled) {
        input.focus();
        if (input.tagName === 'INPUT') {
          (input as HTMLInputElement).select();
        } else {
          (input as HTMLTextAreaElement).select();
        }
      }
    };

    const handleClick = (event: MouseEvent): void => {
      const source = eventElement(event);
      if (source === null) return;
      const extraBadge = source.closest<HTMLElement>('[data-extra-toggle]');
      if (extraBadge !== null && root.contains(extraBadge)) {
        event.stopPropagation();
        const rawId = extraBadge.dataset.extraToggle;
        const rowId = rawId !== undefined ? Number(rawId) : Number.NaN;
        if (Number.isFinite(rowId)) {
          if (expandedExtras.has(rowId)) expandedExtras.delete(rowId);
          else expandedExtras.add(rowId);
          renderDom();
        }
        return;
      }
      const nodeEl = source.closest<HTMLElement>('[data-node-id]');
      if (nodeEl === null || !root.contains(nodeEl)) return;
      const rawId = nodeEl.dataset.nodeId;
      const nodeId = rawId !== undefined ? Number(rawId) : Number.NaN;
      if (!Number.isFinite(nodeId)) return;
      showcase.selectNode(nodeId);
    };

    const handleDoubleClick = (event: MouseEvent): void => {
      const source = eventElement(event);
      if (source === null) return;
      const nodeEl = source.closest<HTMLElement>('[data-node-id][data-scalar="true"]');
      if (nodeEl === null || !root.contains(nodeEl)) return;
      const rawId = nodeEl.dataset.nodeId;
      const nodeId = rawId !== undefined ? Number(rawId) : Number.NaN;
      if (!Number.isFinite(nodeId)) return;
      event.preventDefault();
      openInlineEditor(nodeId);
    };

    const handleContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      const source = eventElement(event);
      if (source === null) return;
      const nodeEl = source.closest<HTMLElement>('[data-node-id]');
      if (nodeEl === null || !root.contains(nodeEl)) return;
      const rawId = nodeEl.dataset.nodeId;
      const nodeId = rawId !== undefined ? Number(rawId) : Number.NaN;
      if (!Number.isFinite(nodeId)) return;
      showcase.selectNode(nodeId);
      showcase.ui.openContextMenu({
        x: event.clientX,
        y: event.clientY,
        items: showcase.getNodeContextMenu(nodeId),
      });
    };

    root.addEventListener('click', handleClick);
    root.addEventListener('dblclick', handleDoubleClick);
    root.addEventListener('contextmenu', handleContextMenu);

    const stopEffect = runEffect(() => {
      showcase.store();
      showcase.rev();
      showcase.selection();
      showcase.viewMode();
      showcase.locale();
      theme.palette();
      renderDom();
    });

    return () => {
      if (disposed) return;
      disposed = true;
      if (cancelActiveEditor !== null) cancelActiveEditor();
      stopEffect();
      root.removeEventListener('click', handleClick);
      root.removeEventListener('dblclick', handleDoubleClick);
      root.removeEventListener('contextmenu', handleContextMenu);
      root.remove();
    };
  }

  let { theme: propTheme, viewportRenderer }: Props = $props();

  const theme = untrack(() => propTheme) ?? createThemeService('dark');
  const showcase = createShowcaseState(theme);
  const activeState: ShowcaseState = showcase;

  const fileName = fromSignal(showcase.fileName);
  const dirty = fromSignal(showcase.dirty);
  const selectedPath = fromSignal(showcase.selectedPath);
  const selectionSummary = fromSignal(showcase.selectionSummary);
  const diagnosticCount = fromSignal(showcase.diagnosticCount);
  const frameMs = fromSignal(showcase.frameMs);
  const slowPlugin = fromSignal(showcase.slowPlugin);
  const locale = fromSignal(showcase.locale);
  const timeline = fromSignal(showcase.timeline);
  const currentViewMode = fromSignal(showcase.viewMode);
  const rev = fromSignal(showcase.rev);
  const store = fromSignal(showcase.store);

  const fileActions = $derived.by(() => {
    locale();
    return showcase.getFileMenuActions();
  });

  const viewModes = $derived.by((): readonly {
    readonly id: ShowcaseViewMode;
    readonly label: string;
    readonly icon: 'blocks' | 'table' | 'code';
  }[] => {
    locale();
    return [
      { id: 'tree', label: showcase.i18n.t('view.tree'), icon: 'blocks' },
      { id: 'table', label: showcase.i18n.t('view.table'), icon: 'table' },
      { id: 'raw', label: showcase.i18n.t('view.raw'), icon: 'code' },
    ];
  });

  const toolbarLabels = $derived.by(() => {
    locale();
    return {
      undo: showcase.i18n.t('toolbar.undo'),
      redo: showcase.i18n.t('toolbar.redo'),
      command: showcase.i18n.t('toolbar.command'),
      paste: showcase.i18n.t('toolbar.paste'),
      profiler: showcase.i18n.t('toolbar.profiler'),
    };
  });

  const timelineEmptyText = $derived.by(() => {
    locale();
    return showcase.i18n.t('timeline.empty');
  });

  const canUndo = $derived.by(() => {
    rev();
    store();
    return showcase.store.peek().history.undoCount > 0;
  });

  const canRedo = $derived.by(() => {
    rev();
    store();
    return showcase.store.peek().history.redoCount > 0;
  });

  let commandButtonEl: HTMLButtonElement | undefined = $state();

  function mountViewport(host: HTMLElement): void | Disposer {
    if (viewportRenderer !== undefined) {
      return viewportRenderer(host, activeState);
    }
    return mountFallbackViewport(host, activeState, theme);
  }

  function runFileAction(id: string): void {
    const action: FileMenuAction | undefined = showcase
      .getFileMenuActions()
      .find((entry) => entry.id === id);
    action?.onSelect();
  }

  function handleQuickCommand(): void {
    const rect = commandButtonEl?.getBoundingClientRect();
    if (rect !== undefined) {
      showcase.openCommandPalette({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      });
    } else {
      showcase.openCommandPalette();
    }
  }

  function handleUndo(): void {
    showcase.jumpHistory(showcase.rev(), false, 1);
  }

  function handleRedo(): void {
    showcase.jumpHistory(showcase.rev(), true, 1);
  }

  function handleCanvasKey(event: FocusKeyEvent): boolean {
    const mod = event.ctrlKey === true || event.metaKey === true;
    const key = event.key;
    if (mod) {
      const lower = key.length === 1 ? key.toLowerCase() : key;
      if (lower === 'k') {
        showcase.openCommandPalette();
        return true;
      }
      if (lower === 'b') {
        showcase.ui.toggleSidebar();
        return true;
      }
      if (lower === 'z') {
        showcase.jumpHistory(showcase.rev(), event.shiftKey === true, 1);
        return true;
      }
      if (lower === 'y') {
        showcase.jumpHistory(showcase.rev(), true, 1);
        return true;
      }
      if (lower === 's') {
        runFileAction(event.shiftKey === true ? 'file.saveAs' : 'file.save');
        return true;
      }
      if (lower === 'n') {
        runFileAction('file.new');
        return true;
      }
      if (lower === 'o') {
        runFileAction('file.open');
        return true;
      }
      if (lower === 'v' && event.shiftKey === true) {
        showcase.openPasteModal();
        return true;
      }
    }
    if (key === '?') {
      showcase.openShortcutsModal();
      return true;
    }
    if (key === 'Escape') {
      showcase.selectNode(null);
      return true;
    }
    return false;
  }

  $effect(() => {
    const disposeFrame = showcase.focusStack.push({
      id: 'showcase:canvas-nav',
      layer: FocusLayer.CanvasNav,
      onKey: handleCanvasKey,
      onCancel: () => {
        showcase.selectNode(null);
      },
    });
    return () => {
      disposeFrame();
      showcase.dispose();
    };
  });
</script>

{#snippet headerLeftActions()}
  <div class="tt-showcase-seg" role="group" aria-label="View mode">
    {#each viewModes as mode (mode.id)}
      <button
        type="button"
        class={`tt-showcase-seg-btn${currentViewMode() === mode.id ? ' is-active' : ''}`}
        aria-pressed={currentViewMode() === mode.id}
        title={mode.label}
        onclick={() => showcase.setViewMode(mode.id)}
      >
        <span class="tt-showcase-btn-icon" aria-hidden="true">
          {@html renderIconSvg(mode.icon, 12)}
        </span>
        <span>{mode.label}</span>
      </button>
    {/each}
  </div>
  <div class="tt-showcase-tool-group" role="group" aria-label="History">
    <button
      type="button"
      class="tt-showcase-icon-btn"
      title={`${toolbarLabels.undo} (Ctrl+Z)`}
      aria-label={toolbarLabels.undo}
      disabled={!canUndo}
      onclick={handleUndo}
    >
      {@html renderIconSvg('arrow-back', 14)}
    </button>
    <button
      type="button"
      class="tt-showcase-icon-btn"
      title={`${toolbarLabels.redo} (Ctrl+Y)`}
      aria-label={toolbarLabels.redo}
      disabled={!canRedo}
      onclick={handleRedo}
    >
      {@html renderIconSvg('arrow-forward', 14)}
    </button>
  </div>
{/snippet}

{#snippet headerRightActions()}
  <div class="tt-showcase-tool-group" role="group" aria-label="Tools">
    <button
      type="button"
      class="tt-showcase-icon-btn"
      bind:this={commandButtonEl}
      title={`${toolbarLabels.command} (Ctrl+K)`}
      aria-label={toolbarLabels.command}
      onclick={handleQuickCommand}
    >
      {@html renderIconSvg('sparkles', 14)}
    </button>
    <button
      type="button"
      class="tt-showcase-icon-btn"
      title={`${toolbarLabels.paste} (Ctrl+Shift+V)`}
      aria-label={toolbarLabels.paste}
      onclick={() => showcase.openPasteModal()}
    >
      {@html renderIconSvg('clipboard', 14)}
    </button>
    <button
      type="button"
      class={`tt-showcase-icon-btn${slowPlugin() !== null ? ' is-active' : ''}`}
      title={toolbarLabels.profiler}
      aria-label={toolbarLabels.profiler}
      aria-pressed={slowPlugin() !== null}
      onclick={() => showcase.toggleSlowPluginDemo()}
    >
      {@html renderIconSvg('sliders', 14)}
    </button>
  </div>
{/snippet}

<Workbench
  service={showcase.ui}
  fileName={fileName()}
  dirty={dirty()}
  formatLabel="JSON"
  selectedPath={selectedPath()}
  selectionSummary={selectionSummary()}
  diagnosticCount={diagnosticCount()}
  frameMs={frameMs()}
  slowPlugin={slowPlugin()}
  locale={locale()}
  timeline={timeline()}
  timelineEmptyText={timelineEmptyText}
  fileActions={fileActions}
  {mountViewport}
  onJumpHistory={(revValue, isRedo, steps) =>
    showcase.jumpHistory(revValue, isRedo, steps)}
  onOpenCommander={(anchor: AnchorRect | null | undefined) =>
    showcase.openCommandPalette(anchor)}
  onDiagnosticClick={() => showcase.jumpToFirstError()}
  onToggleLocale={() => showcase.toggleLocale()}
  {headerLeftActions}
  {headerRightActions}
/>

<style>
  .tt-showcase-seg {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
    padding: 1px;
    box-sizing: border-box;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-border);
  }

  .tt-showcase-seg-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 20px;
    padding: 0 6px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 20px;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-showcase-seg-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-showcase-seg-btn.is-active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-showcase-seg-btn:focus-visible,
  .tt-showcase-icon-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-showcase-btn-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex: 0 0 12px;
  }

  .tt-showcase-btn-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-showcase-tool-group {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
    padding: 1px;
    box-sizing: border-box;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-border);
  }

  .tt-showcase-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg);
    color: var(--tt-fg-muted);
    cursor: pointer;
  }

  .tt-showcase-icon-btn :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
  }

  .tt-showcase-icon-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-showcase-icon-btn.is-active {
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-showcase-icon-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  :global(.tt-fb-root) {
    width: 100%;
    height: 100%;
    overflow: auto;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg);
    font-family: var(--tt-font-mono);
    font-size: var(--tt-font-size, 12px);
    line-height: var(--tt-line-height, 18px);
    outline: none;
  }

  :global(.tt-fb-view) {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 1px;
    min-width: 100%;
    width: max-content;
    min-height: 100%;
    padding: 4px;
    box-sizing: border-box;
  }

  :global(.tt-fb-view[data-view='table']),
  :global(.tt-fb-view[data-view='raw']) {
    width: 100%;
  }

  :global(.tt-fb-kv.kv-grid) {
    display: grid;
    grid-template-columns: minmax(108px, max-content) minmax(0, 1fr);
    align-items: stretch;
    gap: 1px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-border);
    overflow: hidden;
  }

  :global(.tt-fb-key) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-height: var(--tt-item-h, 21px);
    padding: 1px 6px;
    box-sizing: border-box;
    background: var(--tt-bg);
    color: var(--tt-fg-bright);
    white-space: nowrap;
  }

  :global(.tt-fb-key-text) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  :global(.tt-fb-key-arrow) {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
  }

  :global(.tt-fb-kv-value) {
    display: flex;
    align-items: stretch;
    min-width: 0;
    min-height: var(--tt-item-h, 21px);
    padding: 1px 6px;
    box-sizing: border-box;
    background: var(--tt-bg);
  }

  :global(.tt-fb-kv-value > .tt-fb-node) {
    flex: 1 1 auto;
    min-width: 0;
  }

  :global(.tt-fb-array) {
    display: flex;
    flex-direction: column;
    gap: 1px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-border);
    overflow: hidden;
  }

  :global(.tt-fb-array-row) {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: stretch;
    gap: 1px;
    background: var(--tt-border);
  }

  :global(.tt-fb-array-index) {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 30px;
    padding: 1px 5px;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: var(--tt-font-size-xs, 11px);
    user-select: none;
  }

  :global(.tt-fb-array-item) {
    display: flex;
    align-items: stretch;
    min-width: 0;
    padding: 1px 6px;
    box-sizing: border-box;
    background: var(--tt-bg);
  }

  :global(.tt-fb-matrix.matrix-grid) {
    display: grid;
    gap: 1px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-border);
    overflow: hidden;
  }

  :global(.tt-fb-matrix-cell) {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-height: var(--tt-item-h, 21px);
    padding: 1px 6px;
    box-sizing: border-box;
    background: var(--tt-bg);
    color: var(--tt-hue-cyan-fg);
    font-family: var(--tt-font-mono);
    font-variant-numeric: tabular-nums;
    text-align: right;
    border: 0;
    white-space: nowrap;
  }

  :global(.tt-fb-matrix-empty) {
    min-height: var(--tt-item-h, 21px);
    background: var(--tt-bg-sunken);
  }

  :global(.tt-fb-table.data-table) {
    width: 100%;
    min-width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    table-layout: auto;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: var(--tt-font-mono);
    font-size: var(--tt-font-size, 12px);
    line-height: var(--tt-line-height, 18px);
  }

  :global(.tt-fb-table th) {
    height: 22px;
    padding: 0 6px;
    box-sizing: border-box;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: var(--tt-font-size-xs, 11px);
    font-weight: 600;
    text-align: left;
    white-space: nowrap;
    border-right: 1px solid var(--tt-border);
    border-bottom: 1px solid var(--tt-border);
  }

  :global(.tt-fb-table th:last-child) {
    border-right: 0;
  }

  :global(.tt-fb-table td) {
    height: var(--tt-item-h, 21px);
    padding: 1px 6px;
    box-sizing: border-box;
    background: var(--tt-bg);
    border-right: 1px solid var(--tt-border);
    border-bottom: 1px solid var(--tt-border);
    vertical-align: middle;
    white-space: nowrap;
  }

  :global(.tt-fb-table td:last-child) {
    border-right: 0;
  }

  :global(.tt-fb-table tbody tr:last-child td) {
    border-bottom: 0;
  }

  :global(.tt-fb-row-index) {
    width: 1%;
    color: var(--tt-fg-muted);
    background: var(--tt-bg-sunken);
    font-family: var(--tt-font-mono);
    font-size: var(--tt-font-size-xs, 11px);
    text-align: right;
    user-select: none;
  }

  :global(.tt-fb-extra-cell) {
    width: 1%;
    white-space: nowrap;
  }

  :global(.tt-fb-ghost) {
    color: var(--tt-fg-disabled);
  }

  :global(.tt-fb-extra-badge) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 18px;
    padding: 0 5px;
    margin: 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-purple-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-purple-bg);
    color: var(--tt-hue-purple-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 16px;
    cursor: pointer;
  }

  :global(.tt-fb-extra-badge:hover) {
    background: var(--tt-hue-purple-fill);
    color: var(--tt-fg-bright);
  }

  :global(.tt-fb-extra-panel) {
    background: var(--tt-bg-sunken);
    white-space: normal;
  }

  :global(.tt-fb-extra-grid) {
    display: grid;
    grid-template-columns: minmax(90px, max-content) minmax(0, 1fr);
    gap: 1px;
    margin: 2px 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-border);
    overflow: hidden;
  }

  :global(.tt-fb-extra-key) {
    padding: 1px 6px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-muted);
    white-space: nowrap;
  }

  :global(.tt-fb-extra-value) {
    padding: 1px 6px;
    background: var(--tt-bg);
  }

  :global(.tt-fb-scalar) {
    display: inline-block;
    padding: 0 2px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: var(--tt-radius, 2px);
    font-family: var(--tt-font-mono);
    line-height: var(--tt-line-height, 18px);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  :global(.tt-fb-null) {
    color: var(--tt-hue-neutral-fg);
    font-style: italic;
  }

  :global(.tt-fb-bool-true) {
    color: var(--tt-hue-green-fg);
  }

  :global(.tt-fb-bool-false) {
    color: var(--tt-hue-amber-fg);
  }

  :global(.tt-fb-number) {
    color: var(--tt-hue-cyan-fg);
    font-variant-numeric: tabular-nums;
  }

  :global(.tt-fb-string) {
    color: var(--tt-hue-green-fg);
  }

  :global(.tt-fb-compact-container) {
    display: inline-block;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
  }

  :global(.tt-fb-empty-badge) {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: var(--tt-line-height, 18px);
  }

  :global(.tt-fb-error) {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-red-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono);
  }

  :global(.tt-fb-err-tag) {
    flex: 0 0 auto;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-red-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-red-fill);
    color: var(--tt-hue-red-fg);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }

  :global(.tt-fb-err-raw) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-hue-red-fg);
  }

  :global(.tt-fb-root .tt-fb-node.is-selected) {
    border-color: var(--tt-selection);
    background-color: var(--tt-selection-fill);
  }

  :global(.tt-fb-root .tt-fb-key.is-selected) {
    background-color: var(--tt-selection-fill);
  }

  :global(.tt-fb-table tr.is-selected > td) {
    background-color: var(--tt-selection-fill);
  }

  :global(.tt-fb-raw) {
    display: flex;
    flex-direction: column;
    width: 100%;
    min-height: 100%;
    background: var(--tt-bg-sunken);
  }

  :global(.tt-fb-raw-bar) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 26px;
    padding: 0 8px;
    box-sizing: border-box;
    background: var(--tt-bg-elevated);
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: var(--tt-font-size-xs, 11px);
  }

  :global(.tt-fb-raw-action) {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 8px;
    margin: 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 18px;
    cursor: pointer;
  }

  :global(.tt-fb-raw-action:hover) {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  :global(.tt-fb-raw-lines) {
    padding: 4px 0;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: var(--tt-font-size, 12px);
    line-height: var(--tt-line-height, 18px);
  }

  :global(.tt-fb-raw-line) {
    display: flex;
    align-items: flex-start;
  }

  :global(.tt-fb-raw-lineno) {
    flex: 0 0 38px;
    width: 38px;
    padding: 0 8px 0 0;
    box-sizing: border-box;
    color: var(--tt-fg-muted);
    font-variant-numeric: tabular-nums;
    text-align: right;
    user-select: none;
  }

  :global(.tt-fb-raw-code) {
    flex: 1 1 auto;
    min-width: 0;
    white-space: pre;
  }

  :global(.tt-fb-inline-editor) {
    margin: 0;
    padding: 2px 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-selection);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-bright);
    caret-color: var(--tt-cursor-accent);
    font-family: var(--tt-font-mono);
    font-size: var(--tt-font-size, 12px);
    line-height: var(--tt-line-height, 18px);
    outline: none;
    resize: none;
  }
</style>
