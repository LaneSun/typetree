import {
  NONE_ID,
  type NodeId,
  type TriviaSlot,
} from '@typetree/core';
import type {
  FloatingInlineEditor,
  LayoutArena,
  TableCellCommentSummary,
  ViewportLayoutController,
} from '@typetree/layout-renderer';
import {
  jsonCommentSyntax,
  resolveJsonCommentTargets,
} from '@typetree/plugin-json';
import { renderIconSvg, type PortalHandle } from '@typetree/ui-shell';
import type {
  JsonWorkbenchState,
  UnifiedDiagnostic,
} from '../json-workbench-state.js';

export interface ViewportPopoverControllerDeps {
  readonly doc: Document;
  readonly wb: JsonWorkbenchState;
  readonly canvasHost: HTMLElement;
  readonly arena: LayoutArena;
  readonly clock: ViewportLayoutController;
  readonly inlineEditor: FloatingInlineEditor;
  readonly cameraListeners: Set<() => void>;
  readonly openCommentEditor: (nodeId: NodeId, slot: TriviaSlot) => void;
  readonly applyDiagnosticQuickFix: (
    diagnostic: UnifiedDiagnostic,
  ) => boolean;
  readonly markLayoutDirty: () => void;
  readonly getPointerMode: () => string;
  readonly isDisposed: () => boolean;
}

export interface ViewportPopoverController {
  readonly extraPopoverHandle: PortalHandle | null;
  readonly hoverCardHandle: PortalHandle | null;
  closeExtraPopover(): void;
  openExtraPropertiesPopover(
    tableId: NodeId,
    rowId: NodeId,
    clientX: number,
    clientY: number,
  ): void;
  closeHoverCard(): void;
  openCanvasHoverCard(clientX: number, clientY: number): void;
  dismissHoverCard(): void;
  dispose(): void;
}

export function createViewportPopoverController(
  deps: ViewportPopoverControllerDeps,
): ViewportPopoverController {
  const {
    doc,
    wb,
    canvasHost,
    arena,
    clock,
    inlineEditor,
    cameraListeners,
    openCommentEditor,
    applyDiagnosticQuickFix,
    markLayoutDirty,
    getPointerMode,
    isDisposed,
  } = deps;

  let extraPopoverHandle: PortalHandle | null = null;
  let hoverCardHandle: PortalHandle | null = null;
  let hoverCardTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverLeaveTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverPointerInPanel = false;
  let canvasPointerInside = false;
  let disposed = false;

  function closeExtraPopover(): void {
    const handle = extraPopoverHandle;
    if (handle === null) return;
    extraPopoverHandle = null;
    handle.close('programmatic');
  }

  function openExtraPropertiesPopover(
    tableId: NodeId,
    rowId: NodeId,
    clientX: number,
    clientY: number,
  ): void {
    closeExtraPopover();
    const entries = wb.getExtraRowProperties(tableId, rowId);
    if (entries.length === 0) return;
    const isEn = wb.locale.peek().toLowerCase().startsWith('en');
    extraPopoverHandle = wb.ui.portal.open({
      id: 'tt-extra-popover',
      anchor: {
        kind: 'rect',
        rect: {
          x: Math.round(clientX),
          y: Math.round(clientY),
          width: 0,
          height: 0,
        },
      },
      layer: 'popover',
      preferredPlacement: 'bottom-start',
      minWidth: 240,
      maxWidth: 380,
      maxHeight: 280,
      scrollBehavior: 'dismiss',
      outsideClick: 'swallow',
      focusLayer: 'popover',
      restoreFocusEl: canvasHost,
      onClose: () => {
        extraPopoverHandle = null;
      },
      render: (panelEl, close) => {
        panelEl.classList.add('tt-extra-popover');
        panelEl.setAttribute('role', 'dialog');
        const titleText = isEn
          ? `Extra properties (${entries.length})`
          : `额外属性 (${entries.length})`;
        panelEl.setAttribute('aria-label', titleText);
        panelEl.tabIndex = -1;

        const head = doc.createElement('div');
        head.className = 'tt-extra-popover-head';

        const title = doc.createElement('div');
        title.className = 'tt-extra-popover-title';
        title.textContent = titleText;

        const closeBtn = doc.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'tt-extra-popover-close';
        closeBtn.title = isEn ? 'Close' : '关闭';
        closeBtn.setAttribute('aria-label', isEn ? 'Close' : '关闭');
        closeBtn.innerHTML = renderIconSvg('x', 12);
        closeBtn.addEventListener('click', () => {
          close('programmatic');
        });
        head.append(title, closeBtn);

        const grid = doc.createElement('div');
        grid.className = 'tt-extra-popover-grid tt-scrollbar';

        for (const entry of entries) {
          const row = doc.createElement('div');
          row.className = 'tt-extra-popover-row';

          const cell = doc.createElement('button');
          cell.type = 'button';
          cell.className = 'tt-extra-popover-cell';
          const keyEl = doc.createElement('span');
          keyEl.className = 'tt-extra-popover-key';
          keyEl.textContent = entry.key;
          const valEl = doc.createElement('span');
          valEl.className = 'tt-extra-popover-val';
          valEl.textContent = entry.rawValue;
          valEl.title = entry.rawValue;
          cell.append(keyEl, valEl);
          cell.addEventListener('click', () => {
            close('programmatic');
            wb.revealNode(entry.valueId);
            try {
              const clipboard =
                typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
              const result = clipboard?.writeText(entry.rawValue);
              if (result !== undefined && typeof result.catch === 'function') {
                void result.catch(() => {});
              }
            } catch {
              // Ignore clipboard failures.
            }
            wb.ui.notify(
              isEn ? `Copied ${entry.key}` : `已复制 ${entry.key}`,
              { hue: 'cyan' },
            );
          });

          const promoteBtn = doc.createElement('button');
          promoteBtn.type = 'button';
          promoteBtn.className = 'tt-extra-popover-promote';
          promoteBtn.textContent = isEn ? '+ Col' : '+ 列';
          promoteBtn.title = isEn
            ? `Promote "${entry.key}" to column`
            : `将 "${entry.key}" 提升为列`;
          promoteBtn.addEventListener('click', () => {
            close('programmatic');
            wb.promoteExtraProperty(tableId, entry.key);
            wb.ui.notify(
              isEn
                ? `Promoted column "${entry.key}"`
                : `已提升列 "${entry.key}"`,
              { hue: 'cyan' },
            );
          });

          row.append(cell, promoteBtn);
          grid.append(row);
        }

        panelEl.append(head, grid);

        const dismiss = (): void => {
          close('programmatic');
        };
        cameraListeners.add(dismiss);
        const view = doc.defaultView;
        view?.addEventListener('resize', dismiss);
        return () => {
          cameraListeners.delete(dismiss);
          view?.removeEventListener('resize', dismiss);
        };
      },
    });
  }

  function closeHoverCard(): void {
    if (hoverCardTimer !== null) {
      clearTimeout(hoverCardTimer);
      hoverCardTimer = null;
    }
    if (hoverLeaveTimer !== null) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
    hoverPointerInPanel = false;
    const handle = hoverCardHandle;
    if (handle === null) return;
    hoverCardHandle = null;
    handle.close('programmatic');
  }

  const dismissHoverCard = (): void => {
    closeHoverCard();
  };

  function openCanvasHoverCard(clientX: number, clientY: number): void {
    if (
      disposed ||
      isDisposed() ||
      inlineEditor.isOpen ||
      clock.isPanning() ||
      !wb.hasOpenDocument.peek()
    ) {
      return;
    }
    const store = wb.store.peek();
    const reader = store.reader;
    const renderCam = clock.getRenderCamera();
    const zoom = Math.max(0.25, renderCam.zoom > 0 ? renderCam.zoom : 1);
    const hostRect = canvasHost.getBoundingClientRect();
    const worldX = renderCam.x + (clientX - hostRect.left) / zoom;
    const worldY = renderCam.y + (clientY - hostRect.top) / zoom;
    const hit = arena.hitTest(worldX, worldY, renderCam);
    let targetNodeId: NodeId | null = null;
    let footerTooltip: string | null = null;
    const hoverComments: Array<{
      readonly ownerNodeId: NodeId;
      readonly placement: TriviaSlot;
      readonly label: string;
      readonly text: string;
    }> = [];
    const seenHoverComments = new Set<string>();
    const placementLabel = (placement: TriviaSlot): string =>
      placement === 'leading'
        ? 'LEADING'
        : placement === 'trailing'
          ? 'INLINE'
          : 'DANGLING';
    const addHoverComment = (
      ownerNodeId: NodeId,
      placement: TriviaSlot,
      label: string,
      text: string,
    ): void => {
      if (ownerNodeId === NONE_ID || text.length === 0) return;
      const key = `${ownerNodeId}:${placement}`;
      if (seenHoverComments.has(key)) return;
      seenHoverComments.add(key);
      hoverComments.push({ ownerNodeId, placement, label, text });
    };
    const collectSummaryComments = (
      summary: TableCellCommentSummary | undefined,
      rowLabel: boolean,
    ): void => {
      if (summary === undefined) return;
      if (summary.leading !== undefined) {
        const owner =
          summary.leading.ownerNodeId ?? summary.leadingTargetNodeId;
        if (owner !== undefined) {
          addHoverComment(
            owner,
            'leading',
            rowLabel ? 'ROW' : 'LEADING',
            summary.leading.text,
          );
        }
      }
      if (summary.trailing !== undefined) {
        const owner =
          summary.trailing.ownerNodeId ?? summary.trailingTargetNodeId;
        if (owner !== undefined) {
          addHoverComment(
            owner,
            'trailing',
            rowLabel ? 'ROW' : 'INLINE',
            summary.trailing.text,
          );
        }
      }
    };
    if (hit.kind === 'table-summary') {
      const region = arena.getTableRegion(hit.tableId);
      const meta = region?.meta ?? arena.getBox(hit.tableId)?.descriptor.tableMeta;
      const metaWithSummary = meta as
        | (typeof meta & {
            readonly getSummaryCell?: (
              colKey: string,
            ) => { readonly tooltip?: string; readonly text?: string } | undefined;
          })
        | undefined;
      const summaryCell =
        metaWithSummary?.getSummaryCell?.(hit.colKey) ??
        meta?.footerSummary?.[hit.colKey];
      if (summaryCell !== undefined) {
        if (
          typeof summaryCell.tooltip === 'string' &&
          summaryCell.tooltip.length > 0
        ) {
          footerTooltip = summaryCell.tooltip;
        } else if (
          typeof summaryCell.text === 'string' &&
          summaryCell.text.length > 0
        ) {
          footerTooltip = summaryCell.text;
        }
      }
    } else if (hit.kind === 'comment') {
      const raw = reader.triviaOf(hit.ownerNodeId)?.[hit.placement];
      if (raw !== undefined) {
        addHoverComment(
          hit.ownerNodeId,
          hit.placement,
          placementLabel(hit.placement),
          jsonCommentSyntax.decode(raw),
        );
      }
    } else if (hit.kind === 'node') {
      targetNodeId = hit.nodeId;
      const targets = resolveJsonCommentTargets(reader, hit.nodeId);
      const addNodeSlot = (
        targetId: NodeId | undefined,
        slot: TriviaSlot,
      ): void => {
        if (
          targetId === undefined ||
          targetId === NONE_ID ||
          !reader.exists(targetId)
        ) {
          return;
        }
        const raw = reader.triviaOf(targetId)?.[slot];
        if (raw === undefined || raw.trim().length === 0) return;
        const decoded = jsonCommentSyntax.decode(raw);
        if (decoded.length === 0) return;
        addHoverComment(targetId, slot, placementLabel(slot), decoded);
      };
      if (wb.settings.peek().showComments) {
        addNodeSlot(targets.leadingTargetId, 'leading');
        addNodeSlot(targets.trailingTargetId, 'trailing');
        addNodeSlot(targets.danglingTargetId, 'dangling');
      }
    } else if (hit.kind === 'cell') {
      if (hit.cellNodeId !== undefined && hit.cellNodeId !== NONE_ID) {
        targetNodeId = hit.cellNodeId;
      } else if (!hit.isGhost) {
        const resolved =
          arena
            .getTableRegion(hit.tableId)
            ?.meta.getCellNodeId?.(hit.rowId, hit.colKey) ?? null;
        targetNodeId = resolved;
      }
      const cellMeta =
        arena.getTableRegion(hit.tableId)?.meta ??
        arena.getBox(hit.tableId)?.descriptor.tableMeta;
      collectSummaryComments(cellMeta?.getRowComment?.(hit.rowId), true);
      collectSummaryComments(
        cellMeta?.getCellComment?.(hit.rowId, hit.colKey),
        false,
      );
    }
    let diagnostic: UnifiedDiagnostic | null = null;
    if (targetNodeId !== null) {
      const rank = (severity: string): number =>
        severity === 'error' ? 0 : severity === 'warning' ? 1 : 2;
      let bestRank = Number.POSITIVE_INFINITY;
      for (const candidate of wb.diagnostics.peek()) {
        if (candidate.nodeId !== targetNodeId) continue;
        const nextRank = rank(candidate.severity);
        if (nextRank < bestRank) {
          bestRank = nextRank;
          diagnostic = candidate;
        }
      }
    }
    const evaluated =
      targetNodeId !== null
        ? wb.resolveSchemaForNode(reader, targetNodeId)
        : null;
    const schemaTitle = evaluated?.title ?? null;
    const schemaDescription = evaluated?.description ?? null;
    const schemaTypes = evaluated?.types ?? [];
    const hasSchemaInfo =
      schemaTitle !== null ||
      schemaDescription !== null ||
      schemaTypes.length > 0;
    if (
      diagnostic === null &&
      !hasSchemaInfo &&
      footerTooltip === null &&
      hoverComments.length === 0
    ) {
      closeHoverCard();
      return;
    }
    closeHoverCard();
    const isEn = wb.locale.peek().toLowerCase().startsWith('en');
    const diag = diagnostic;
    const canQuickFix =
      diag !== null &&
      (diag.source === 'syntax' ||
        diag.source === 'duplicate' ||
        diag.missingKey !== undefined ||
        diag.additionalKey !== undefined ||
        diag.allowedValues !== undefined ||
        diag.expectedType !== undefined);
    const handle = wb.ui.portal.open({
      id: 'tt-canvas-hover-card',
      anchor: {
        kind: 'rect',
        rect: {
          x: Math.round(clientX),
          y: Math.round(clientY + 14),
          width: 0,
          height: 0,
        },
      },
      layer: 'popover',
      preferredPlacement: 'bottom-start',
      minWidth: 180,
      maxWidth: 340,
      maxHeight: 220,
      scrollBehavior: 'dismiss',
      outsideClick: 'passthrough',
      focusLayer: 'none',
      onClose: () => {
        if (hoverCardHandle === handle) hoverCardHandle = null;
      },
      render: (panelEl) => {
        panelEl.classList.add('tt-canvas-hover-card');
        panelEl.style.borderRadius = '0px';
        panelEl.style.background = 'var(--tt-bg-elevated)';
        panelEl.style.border = '1px solid var(--tt-border-strong)';
        panelEl.style.color = 'var(--tt-fg)';
        panelEl.style.fontSize = '11px';
        panelEl.style.lineHeight = '15px';
        panelEl.style.padding = '6px 8px';
        panelEl.style.display = 'flex';
        panelEl.style.flexDirection = 'column';
        panelEl.style.gap = '4px';
        panelEl.style.overflow = 'auto';
        panelEl.style.pointerEvents = 'auto';
        const onPanelEnter = (): void => {
          hoverPointerInPanel = true;
          if (hoverCardTimer !== null) {
            clearTimeout(hoverCardTimer);
            hoverCardTimer = null;
          }
          if (hoverLeaveTimer !== null) {
            clearTimeout(hoverLeaveTimer);
            hoverLeaveTimer = null;
          }
        };
        const onPanelLeave = (): void => {
          hoverPointerInPanel = false;
          if (canvasPointerInside) return;
          if (hoverLeaveTimer !== null) clearTimeout(hoverLeaveTimer);
          hoverLeaveTimer = setTimeout(() => {
            hoverLeaveTimer = null;
            if (!hoverPointerInPanel && !canvasPointerInside) {
              closeHoverCard();
            }
          }, 140);
        };
        panelEl.addEventListener('pointerenter', onPanelEnter);
        panelEl.addEventListener('pointerleave', onPanelLeave);
        if (diag !== null) {
          const head = doc.createElement('div');
          head.className = 'tt-canvas-hover-head';
          head.style.display = 'flex';
          head.style.alignItems = 'center';
          head.style.gap = '6px';
          const badge = doc.createElement('span');
          badge.className = 'tt-canvas-hover-badge';
          badge.textContent =
            diag.severity === 'error'
              ? isEn
                ? 'ERROR'
                : '错误'
              : diag.severity === 'warning'
                ? isEn
                  ? 'WARN'
                  : '警告'
                : isEn
                  ? 'HINT'
                  : '提示';
          badge.style.color =
            diag.severity === 'error'
              ? 'var(--tt-hue-red-fg, oklch(0.68 0.19 25))'
              : diag.severity === 'warning'
                ? 'var(--tt-hue-amber-fg, oklch(0.84 0.12 75))'
                : 'var(--tt-fg-muted)';
          badge.style.fontWeight = '600';
          const message = doc.createElement('span');
          message.className = 'tt-canvas-hover-message';
          message.textContent = diag.message;
          message.style.whiteSpace = 'pre-wrap';
          head.append(badge, message);
          panelEl.append(head);
          if (canQuickFix) {
            const fixBtn = doc.createElement('button');
            fixBtn.type = 'button';
            fixBtn.className = 'tt-canvas-hover-fix';
            fixBtn.textContent = isEn ? 'Quick Fix' : '快速修复';
            fixBtn.style.alignSelf = 'flex-start';
            fixBtn.style.height = '20px';
            fixBtn.style.padding = '0 6px';
            fixBtn.style.borderRadius = '0px';
            fixBtn.style.cursor = 'pointer';
            fixBtn.style.fontSize = '11px';
            fixBtn.addEventListener('click', () => {
              const applied = applyDiagnosticQuickFix(diag);
              if (!applied) {
                wb.ui.notify(
                  isEn
                    ? 'No quick fix available'
                    : '没有可用的快速修复',
                  { hue: 'amber' },
                );
              }
              closeHoverCard();
            });
            panelEl.append(fixBtn);
          }
        }
        if (hoverComments.length > 0) {
          const commentBlock = doc.createElement('div');
          commentBlock.className = 'tt-hover-comment';
          commentBlock.style.borderLeft =
            '2px solid var(--tt-comment-bar)';
          commentBlock.style.paddingLeft = '6px';
          commentBlock.style.fontStyle = 'normal';
          commentBlock.style.whiteSpace = 'pre-wrap';
          commentBlock.style.borderRadius = '0px';
          for (const entry of hoverComments) {
            const item = doc.createElement('div');
            item.className = 'tt-hover-comment-item';
            if (hoverComments.length > 1) {
              const labelEl = doc.createElement('span');
              labelEl.className = 'tt-hover-comment-label';
              labelEl.textContent = entry.label;
              item.append(labelEl);
            }
            const textEl = doc.createElement('span');
            textEl.className = 'tt-hover-comment-text';
            textEl.textContent = entry.text;
            textEl.style.fontStyle = 'normal';
            item.append(textEl);
            const actionsEl = doc.createElement('span');
            actionsEl.className = 'tt-hover-comment-actions';
            const editBtn = doc.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'tt-hover-comment-btn';
            editBtn.textContent = isEn ? 'Edit' : '编辑';
            editBtn.title = isEn ? 'Edit comment' : '编辑注释';
            editBtn.setAttribute(
              'aria-label',
              isEn ? 'Edit comment' : '编辑注释',
            );
            editBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              closeHoverCard();
              openCommentEditor(entry.ownerNodeId, entry.placement);
            });
            const removeBtn = doc.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'tt-hover-comment-btn';
            removeBtn.textContent = '×';
            removeBtn.title = isEn ? 'Remove comment' : '删除注释';
            removeBtn.setAttribute(
              'aria-label',
              isEn ? 'Remove comment' : '删除注释',
            );
            removeBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              closeHoverCard();
              wb.setNodeComment(entry.ownerNodeId, entry.placement, '', {
                direct: true,
              });
              markLayoutDirty();
              clock.markDirty();
            });
            actionsEl.append(editBtn, removeBtn);
            item.append(actionsEl);
            commentBlock.append(item);
          }
          panelEl.append(commentBlock);
        }
        if (hasSchemaInfo) {
          const schemaEl = doc.createElement('div');
          schemaEl.className = 'tt-canvas-hover-schema';
          schemaEl.style.display = 'flex';
          schemaEl.style.flexDirection = 'column';
          schemaEl.style.gap = '2px';
          if (schemaTitle !== null) {
            const titleEl = doc.createElement('div');
            titleEl.className = 'tt-canvas-hover-schema-title';
            titleEl.textContent = schemaTitle;
            titleEl.style.fontWeight = '600';
            titleEl.style.color = 'var(--tt-fg-bright)';
            schemaEl.append(titleEl);
          }
          if (schemaTypes.length > 0) {
            const typesEl = doc.createElement('div');
            typesEl.className = 'tt-canvas-hover-schema-types';
            typesEl.textContent = schemaTypes.join(' | ');
            typesEl.style.color = 'var(--tt-fg-muted)';
            schemaEl.append(typesEl);
          }
          if (schemaDescription !== null) {
            const descEl = doc.createElement('div');
            descEl.className = 'tt-canvas-hover-schema-description';
            descEl.textContent = schemaDescription;
            descEl.style.whiteSpace = 'pre-wrap';
            schemaEl.append(descEl);
          }
          panelEl.append(schemaEl);
        }
        if (footerTooltip !== null) {
          const footerEl = doc.createElement('div');
          footerEl.className = 'tt-canvas-hover-footer';
          footerEl.textContent = footerTooltip;
          footerEl.style.color = 'var(--tt-fg-muted)';
          footerEl.style.whiteSpace = 'pre-wrap';
          panelEl.append(footerEl);
        }
        return () => {
          panelEl.removeEventListener('pointerenter', onPanelEnter);
          panelEl.removeEventListener('pointerleave', onPanelLeave);
          hoverPointerInPanel = false;
        };
      },
    });
    hoverCardHandle = handle;
  }

  const onCanvasPointerMove = (ev: PointerEvent): void => {
    canvasPointerInside = true;
    if (hoverLeaveTimer !== null) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
    if (getPointerMode() !== 'idle') {
      dismissHoverCard();
      return;
    }
    if (isDisposed() || inlineEditor.isOpen || clock.isPanning()) {
      closeHoverCard();
      return;
    }
    const target = ev.target as
      | ({ readonly closest?: (selector: string) => Element | null } | null)
      | undefined;
    if (
      target !== null &&
      target !== undefined &&
      typeof target.closest === 'function'
    ) {
      try {
        if (
          target.closest(
            '[data-tt-inline-editor], [data-tt-scrollbar], [data-tt-widget-control]',
          ) !== null
        ) {
          closeHoverCard();
          return;
        }
      } catch {
        // Ignore selector failures in synthetic hosts.
      }
    }
    if (hoverCardTimer !== null) clearTimeout(hoverCardTimer);
    const px = ev.clientX;
    const py = ev.clientY;
    hoverCardTimer = setTimeout(() => {
      hoverCardTimer = null;
      if (getPointerMode() !== 'idle') {
        dismissHoverCard();
        return;
      }
      if (!canvasPointerInside) return;
      openCanvasHoverCard(px, py);
    }, 240);
  };
  const onCanvasPointerLeave = (): void => {
    canvasPointerInside = false;
    if (hoverPointerInPanel) return;
    if (hoverCardHandle === null) {
      closeHoverCard();
      return;
    }
    if (hoverLeaveTimer !== null) clearTimeout(hoverLeaveTimer);
    hoverLeaveTimer = setTimeout(() => {
      hoverLeaveTimer = null;
      if (!hoverPointerInPanel && !canvasPointerInside) {
        closeHoverCard();
      }
    }, 180);
  };
  const onCanvasHoverCancel = (): void => {
    closeHoverCard();
  };
  const onHoverWindowBlur = (): void => {
    closeHoverCard();
  };
  canvasHost.addEventListener('pointermove', onCanvasPointerMove);
  canvasHost.addEventListener('pointerleave', onCanvasPointerLeave);
  canvasHost.addEventListener('pointerdown', onCanvasHoverCancel);
  canvasHost.addEventListener('wheel', onCanvasHoverCancel, { passive: true });
  const hoverWindow = doc.defaultView;
  hoverWindow?.addEventListener('blur', onHoverWindowBlur);

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    closeHoverCard();
    const pendingExtraPopover = extraPopoverHandle;
    extraPopoverHandle = null;
    pendingExtraPopover?.dispose();
    canvasHost.removeEventListener('pointermove', onCanvasPointerMove);
    canvasHost.removeEventListener('pointerleave', onCanvasPointerLeave);
    canvasHost.removeEventListener('pointerdown', onCanvasHoverCancel);
    canvasHost.removeEventListener('wheel', onCanvasHoverCancel);
    hoverWindow?.removeEventListener('blur', onHoverWindowBlur);
  }

  return {
    get extraPopoverHandle(): PortalHandle | null {
      return extraPopoverHandle;
    },
    get hoverCardHandle(): PortalHandle | null {
      return hoverCardHandle;
    },
    closeExtraPopover,
    openExtraPropertiesPopover,
    closeHoverCard,
    openCanvasHoverCard,
    dismissHoverCard,
    dispose,
  };
}
