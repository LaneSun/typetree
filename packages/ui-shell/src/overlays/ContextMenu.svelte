<script lang="ts">
  import type { FocusStack } from '@typetree/core';
  import type { AnchorRect, ContextMenuRequest } from '../contracts.js';
  import {
    contextMenuItemsToResolvedEntries,
    resolveMenuEntries,
    type ResolvedMenuEntry,
  } from '../menus/menu-registry.js';
  import MenuSurface from '../menus/MenuSurface.svelte';

  interface Props {
    request: ContextMenuRequest | null;
    focusStack: FocusStack;
    locale?: string;
    onClose?: () => void;
  }

  let { request, focusStack, locale, onClose }: Props = $props();

  const isZh = $derived(locale !== undefined && locale.toLowerCase().startsWith('zh'));

  let handledRequest: ContextMenuRequest | null = null;

  const entries = $derived.by((): readonly ResolvedMenuEntry[] => {
    const req = request;
    if (req === null) return [];
    if (req.entries !== undefined) return req.entries;
    if (req.descriptors !== undefined) {
      return resolveMenuEntries(
        req.descriptors,
        req.location ?? 'editor/context',
        req.context,
      );
    }
    return contextMenuItemsToResolvedEntries(req.items ?? []);
  });

  const anchor = $derived.by((): AnchorRect | null => {
    const req = request;
    if (req === null) return null;
    return req.anchor ?? { x: req.x, y: req.y, width: 0, height: 0 };
  });

  const placement = $derived<'point' | 'bottom-start'>(
    request?.anchor !== undefined ? 'bottom-start' : 'point',
  );

  $effect(() => {
    if (request === null) {
      handledRequest = null;
    }
  });

  function handleClose(): void {
    const req = request;
    if (req === null) return;
    if (handledRequest === req) return;
    handledRequest = req;
    req.onClose?.();
    onClose?.();
  }
</script>

{#if request !== null && anchor !== null}
  <MenuSurface
    open={true}
    {entries}
    {anchor}
    {placement}
    ariaLabel={isZh ? '上下文菜单' : 'Context menu'}
    context={request?.context}
    {focusStack}
    depth={0}
    minWidth={168}
    maxWidth={320}
    onClose={handleClose}
  />
{/if}
