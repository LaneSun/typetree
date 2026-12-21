<script module lang="ts">
  export type NodeSwitchTargetType =
    | 'string'
    | 'number'
    | 'boolean'
    | 'null'
    | 'object'
    | 'array';

  export interface NodeInspectorSummary {
    readonly nodeId: number;
    readonly path: string;
    readonly pointer: string;
    readonly kindLabel: string;
    readonly scalarSubKind?: string;
    readonly byteSpan?: { readonly start: number; readonly end: number };
    readonly childCount?: number;
    readonly subtreeNodes?: number;
    readonly rawPreview?: string;
    readonly isKey: boolean;
    readonly canSwitchType: boolean;
    readonly currentTypeKind?:
      | 'string'
      | 'number'
      | 'boolean'
      | 'null'
      | 'object'
      | 'array';
    readonly comments?: {
      readonly leadingTargetId: number;
      readonly trailingTargetId: number;
      readonly danglingTargetId: number;
      readonly leadingText: string;
      readonly trailingText: string;
      readonly danglingText: string;
      readonly hasLeading: boolean;
      readonly hasTrailing: boolean;
      readonly hasDangling: boolean;
      readonly isContainer: boolean;
    };
  }

  export interface SchemaOptionItem {
    readonly uri: string;
    readonly name: string;
  }
</script>

<script lang="ts">
  import {
    FocusStack,
    type NodeId,
    type TriviaSlot,
  } from '@typetree/core';
  import type {
    EvaluatedJsonType,
    SchemaVariantInfo,
  } from '@typetree/plugin-json';
  import {
    createOverlayPortalManager,
    openComboboxPopover,
    renderIconSvg,
    type ComboboxOption,
    type OverlayPortalManager,
    type PortalHandle,
  } from '@typetree/ui-shell';

  interface Props {
    node: NodeInspectorSummary | null;
    activeSchemaUri: string | null;
    schemaOptions: readonly { readonly uri: string; readonly name: string }[];
    evaluatedSchema: EvaluatedJsonType | null;
    missingRequiredKeys: readonly string[];
    variants: readonly SchemaVariantInfo[];
    portal?: OverlayPortalManager;
    locale?: string;
    onCopyPath: (path: string) => void;
    onCopyPointer: (pointer: string) => void;
    onSwitchType: (target: NodeSwitchTargetType) => void;
    onSelectSchema: (uri: string | null) => void;
    onInsertMissingKey: (key: string) => void;
    onSwitchVariant: (variant: SchemaVariantInfo) => void;
    onLoadSchema?: () => void;
    onSetComment?: (nodeId: NodeId, slot: TriviaSlot, text: string) => void;
  }

  let {
    node,
    activeSchemaUri,
    schemaOptions,
    evaluatedSchema,
    missingRequiredKeys,
    variants,
    portal,
    locale,
    onCopyPath,
    onCopyPointer,
    onSwitchType,
    onSelectSchema,
    onInsertMissingKey,
    onSwitchVariant,
    onLoadSchema,
    onSetComment,
  }: Props = $props();

  const isEn = $derived(
    (locale ?? 'zh-CN').toLowerCase().startsWith('en'),
  );
  const nodeComments = $derived(node?.comments ?? null);

  let schemaPopoverOpen = $state(false);
  let schemaTriggerEl = $state<HTMLButtonElement | null>(null);
  let techOpen = $state(false);
  let popoverHandle: PortalHandle | null = null;
  let lazyPortal: OverlayPortalManager | null = null;

  let copiedField = $state<'path' | 'pointer' | null>(null);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  let commentFormOpen = $state(false);
  let inlineOpen = $state(false);
  let danglingOpen = $state(false);
  let leadingDraft = $state('');
  let trailingDraft = $state('');
  let danglingDraft = $state('');
  let lastCommentNodeId = -1;

  const activeSchema = $derived.by(() => {
    if (activeSchemaUri === null) return null;
    for (const option of schemaOptions) {
      if (option.uri === activeSchemaUri) return option;
    }
    return null;
  });

  const activeSchemaLabel = $derived.by(() => {
    const found = activeSchema;
    if (found !== null) return found.name;
    if (activeSchemaUri !== null && activeSchemaUri.length > 0) {
      return activeSchemaUri;
    }
    return isEn ? 'No Schema' : '无 Schema';
  });

  const kindHue = $derived.by(() => {
    const current = node;
    if (current === null) return 'neutral';
    const raw = (current.currentTypeKind ?? current.kindLabel).toLowerCase();
    if (raw.includes('str') || raw.includes('key')) return 'green';
    if (raw.includes('num')) return 'blue';
    if (raw.includes('bool')) return 'purple';
    if (raw.includes('object') || raw.includes('map')) return 'cyan';
    if (raw.includes('array') || raw.includes('seq')) return 'amber';
    return 'neutral';
  });

  function displayKindLabel(current: NodeInspectorSummary): string {
    switch (current.kindLabel.trim().toLowerCase()) {
      case 'object':
        return isEn ? 'Object' : '对象';
      case 'array':
        return isEn ? 'Array' : '数组';
      case 'string':
        return isEn ? 'String' : '字符串';
      case 'number':
        return isEn ? 'Number' : '数字';
      case 'boolean':
        return isEn ? 'Boolean' : '布尔';
      case 'null':
        return isEn ? 'Null' : '空';
      case 'key':
        return isEn ? 'Key' : '键';
      case 'error':
        return isEn ? 'Error' : '错误';
      default:
        return current.kindLabel;
    }
  }

  const typeSwitchTargets = $derived.by(
    (): readonly {
      readonly target: NodeSwitchTargetType;
      readonly label: string;
    }[] => [
      { target: 'string', label: isEn ? 'String' : '字符串' },
      { target: 'number', label: isEn ? 'Number' : '数字' },
      { target: 'boolean', label: isEn ? 'Boolean' : '布尔' },
      { target: 'null', label: isEn ? 'Null' : '空' },
      { target: 'object', label: '{}' },
      { target: 'array', label: '[]' },
    ],
  );

  function ensurePortal(): OverlayPortalManager {
    if (portal !== undefined) return portal;
    if (lazyPortal === null) {
      const doc =
        schemaTriggerEl?.ownerDocument ??
        (typeof document !== 'undefined' ? document : undefined);
      lazyPortal = createOverlayPortalManager(new FocusStack(), doc);
    }
    return lazyPortal;
  }

  function closeSchemaPopover(): void {
    const handle = popoverHandle;
    popoverHandle = null;
    if (handle !== null && handle.isOpen) {
      handle.close('programmatic');
    }
    schemaPopoverOpen = false;
  }

  function toggleSchemaPopover(): void {
    if (schemaPopoverOpen) {
      closeSchemaPopover();
      return;
    }
    const trigger = schemaTriggerEl;
    if (trigger === null) return;
    const manager = ensurePortal();
    const options: ComboboxOption<string>[] = [
      {
        id: '__none__',
        value: '',
        label: isEn ? 'No Schema' : '无 Schema',
        detail: isEn ? 'Validation off' : '关闭校验',
        icon: 'x',
      },
      ...schemaOptions.map((option): ComboboxOption<string> => ({
        id: option.uri,
        value: option.uri,
        label: option.name,
        detail: option.uri,
        icon: 'code',
      })),
    ];
    const handle = openComboboxPopover(manager, {
      id: 'tt-inspector-schema',
      anchor: { kind: 'dom', el: trigger },
      options,
      value: activeSchemaUri ?? '',
      searchable: true,
      restoreFocusEl: trigger,
      preferredPlacement: 'bottom-start',
      matchAnchorWidth: true,
      minWidth: 180,
      outsideClick: 'swallow',
      onSelect: (option) => {
        popoverHandle = null;
        schemaPopoverOpen = false;
        onSelectSchema(option.value === '' ? null : option.value);
      },
      onCancel: () => {
        popoverHandle = null;
        schemaPopoverOpen = false;
      },
    });
    popoverHandle = handle;
    schemaPopoverOpen = true;
  }

  function markCopied(field: 'path' | 'pointer'): void {
    copiedField = field;
    if (copyTimer !== null) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copiedField = null;
      copyTimer = null;
    }, 1200);
  }

  function copyPathValue(): void {
    const current = node;
    if (current === null) return;
    onCopyPath(current.path);
    markCopied('path');
  }

  function copyPointerValue(): void {
    const current = node;
    if (current === null) return;
    onCopyPointer(current.pointer);
    markCopied('pointer');
  }

  function formatValue(value: unknown): string {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (typeof value === 'bigint') return value.toString();
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }

  function formatNumber(value: number): string {
    return Number.isFinite(value) ? String(value) : String(value);
  }

  function handleSwitchVariant(variant: SchemaVariantInfo): void {
    onSwitchVariant(variant);
  }

  function commitLeadingComment(): void {
    const current = node;
    if (current === null || current.comments === undefined) return;
    if (leadingDraft.trim().length === 0) {
      commentFormOpen = false;
    }
    if (leadingDraft === current.comments.leadingText) return;
    onSetComment?.(current.nodeId, 'leading', leadingDraft);
  }

  function commitInlineComment(): void {
    const current = node;
    if (current === null || current.comments === undefined) return;
    if (trailingDraft.trim().length === 0) {
      inlineOpen = false;
    }
    if (trailingDraft === current.comments.trailingText) return;
    onSetComment?.(current.nodeId, 'trailing', trailingDraft);
  }

  function commitDanglingComment(): void {
    const current = node;
    if (current === null || current.comments === undefined) return;
    if (danglingDraft.trim().length === 0) {
      danglingOpen = false;
    }
    if (danglingDraft === current.comments.danglingText) return;
    onSetComment?.(current.nodeId, 'dangling', danglingDraft);
  }

  function handleCommentTextareaKeyDown(
    ev: KeyboardEvent,
    commit: () => void,
  ): void {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      commit();
    }
  }

  function handleInlineCommentKeyDown(ev: KeyboardEvent): void {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      commitInlineComment();
    }
  }

  function clearCommentSlot(slot: TriviaSlot): void {
    const current = node;
    if (current === null) return;
    if (slot === 'leading') {
      leadingDraft = '';
      commentFormOpen = false;
    } else if (slot === 'trailing') {
      trailingDraft = '';
      inlineOpen = false;
    } else {
      danglingDraft = '';
      danglingOpen = false;
    }
    onSetComment?.(current.nodeId, slot, '');
  }

  $effect(() => {
    const current = node;
    const comments = current?.comments;
    const nodeId = current?.nodeId ?? -1;
    if (nodeId !== lastCommentNodeId) {
      lastCommentNodeId = nodeId;
      commentFormOpen = false;
      inlineOpen = false;
      danglingOpen = false;
    }
    leadingDraft = comments?.leadingText ?? '';
    trailingDraft = comments?.trailingText ?? '';
    danglingDraft = comments?.danglingText ?? '';
  });

  $effect(() => {
    return () => {
      const handle = popoverHandle;
      popoverHandle = null;
      if (handle !== null) handle.dispose();
      if (lazyPortal !== null) {
        lazyPortal.dispose();
        lazyPortal = null;
      }
      if (copyTimer !== null) {
        clearTimeout(copyTimer);
        copyTimer = null;
      }
    };
  });
</script>

<div class="tt-inspector tt-scrollbar">
  <!-- Schema Selector Section -->
  <section class="tt-section">
    <div class="tt-section-head">
      <span class="tt-section-title">{isEn ? 'Schema' : '模式'}</span>
      {#if onLoadSchema !== undefined}
        <button
          type="button"
          class="tt-load-schema-btn"
          onclick={onLoadSchema}
        >{isEn ? 'Load Schema…' : '加载 Schema…'}</button>
      {/if}
    </div>
    <button
      bind:this={schemaTriggerEl}
      type="button"
      class="tt-schema-trigger"
      role="combobox"
      aria-haspopup="listbox"
      aria-controls="tt-inspector-schema-listbox"
      aria-expanded={schemaPopoverOpen}
      aria-label={isEn ? 'Select schema' : '选择 Schema'}
      onclick={toggleSchemaPopover}
    >
      <span class="tt-schema-icon" aria-hidden="true">
        {@html renderIconSvg('code', 11)}
      </span>
      <span class="tt-schema-label" title={activeSchemaUri ?? activeSchemaLabel}>
        {activeSchemaLabel}
      </span>
      <span class="tt-schema-chevron" aria-hidden="true">
        {@html renderIconSvg('chevron-down', 10)}
      </span>
    </button>
  </section>

  {#if node === null}
    <!-- Empty State -->
    <section class="tt-section tt-empty-section">
      <div class="tt-empty">
        <span class="tt-empty-icon" aria-hidden="true">
          {@html renderIconSvg('info', 12)}
        </span>
        <span>{isEn ? 'Select a node to inspect' : '选中节点以查看详情'}</span>
      </div>
    </section>
  {:else}
    <!-- Addressing & Span Section -->
    <section class="tt-section">
      <div class="tt-node-head">
        <span class="tt-kind-badge" data-hue={kindHue}>
          {displayKindLabel(node)}
        </span>
        {#if node.scalarSubKind !== undefined && node.scalarSubKind.length > 0 && node.scalarSubKind.toLowerCase() !== node.kindLabel.toLowerCase()}
          <span class="tt-subkind-badge">{node.scalarSubKind}</span>
        {/if}
        {#if node.isKey}
          <span class="tt-key-badge">{isEn ? 'KEY' : '键'}</span>
        {/if}
      </div>

      <div class="tt-address-row">
        <span class="tt-address-label">{isEn ? 'Path' : '路径'}</span>
        <span class="tt-address-value" title={node.path}>{node.path}</span>
        <button
          type="button"
          class="tt-copy-btn"
          title={copiedField === 'path'
            ? isEn
              ? 'Copied'
              : '已复制'
            : isEn
              ? 'Copy path'
              : '复制路径'}
          aria-label={isEn ? 'Copy path' : '复制路径'}
          onclick={copyPathValue}
        >
          {@html renderIconSvg(copiedField === 'path' ? 'check' : 'copy', 11)}
        </button>
      </div>

      <div class="tt-address-row">
        <span class="tt-address-label">{isEn ? 'Pointer' : '指针'}</span>
        <span class="tt-address-value" title={node.pointer || '/'}>
          {node.pointer || '/'}
        </span>
        <button
          type="button"
          class="tt-copy-btn"
          title={copiedField === 'pointer'
            ? isEn
              ? 'Copied'
              : '已复制'
            : isEn
              ? 'Copy JSON Pointer'
              : '复制 JSON Pointer'}
          aria-label={isEn ? 'Copy JSON Pointer' : '复制 JSON Pointer'}
          onclick={copyPointerValue}
        >
          {@html renderIconSvg(copiedField === 'pointer' ? 'check' : 'copy', 11)}
        </button>
      </div>

      {#if node.childCount !== undefined || node.subtreeNodes !== undefined}
        <div class="tt-stats-row">
          {#if node.childCount !== undefined}
            <span class="tt-stat-chip">
              <span class="tt-stat-key">{isEn ? 'Children' : '子项'}</span>
              <span class="tt-stat-value">{node.childCount}</span>
            </span>
          {/if}
          {#if node.subtreeNodes !== undefined}
            <span class="tt-stat-chip">
              <span class="tt-stat-key">{isEn ? 'Subtree' : '子树节点'}</span>
              <span class="tt-stat-value">{node.subtreeNodes}</span>
            </span>
          {/if}
        </div>
      {/if}

      {#if node.rawPreview !== undefined && node.rawPreview.length > 0}
        <pre class="tt-raw-preview tt-scrollbar">{node.rawPreview}</pre>
      {/if}

      <div class="tt-tech">
        <button
          type="button"
          class="tt-tech-toggle"
          aria-expanded={techOpen}
          aria-controls="tt-technical-details"
          onclick={() => (techOpen = !techOpen)}
        >
          <span class="tt-tech-chevron" aria-hidden="true">
            {@html renderIconSvg(techOpen ? 'chevron-down' : 'chevron-right', 10)}
          </span>
          <span>{isEn ? 'Technical Details' : '技术详情'}</span>
        </button>
        {#if techOpen}
          <div id="tt-technical-details" class="tt-tech-panel">
            <div class="tt-tech-row">
              <span class="tt-tech-key">{isEn ? 'Node ID' : '节点 ID'}</span>
              <span class="tt-tech-val">#{node.nodeId}</span>
            </div>
            {#if node.byteSpan !== undefined}
              <div class="tt-tech-row">
                <span class="tt-tech-key">{isEn ? 'Byte Span' : '字节范围'}</span>
                <span class="tt-tech-val">
                  {node.byteSpan.start}..{node.byteSpan.end}
                  ({node.byteSpan.end - node.byteSpan.start}B)
                </span>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </section>

    {#if nodeComments !== null}
      <!-- Comment Section -->
      <section class="tt-section tt-comment-section">
        {#if !nodeComments.hasLeading && !nodeComments.hasTrailing && !nodeComments.hasDangling && !commentFormOpen && !inlineOpen && !danglingOpen}
          <button
            type="button"
            class="tt-comment-add"
            onclick={() => {
              commentFormOpen = true;
            }}
          >
            <span>{isEn ? '+ Add comment' : '+ 添加注释'}</span>
            <span class="tt-comment-hint">Ctrl+/</span>
          </button>
        {:else}
          <div class="tt-section-head">
            <span class="tt-section-title">{isEn ? 'Comment' : '注释'}</span>
            <span class="tt-comment-actions">
              {#if !nodeComments.hasLeading && !commentFormOpen}
                <button
                  type="button"
                  class="tt-comment-mini"
                  onclick={() => {
                    commentFormOpen = true;
                    leadingDraft = '';
                  }}
                >{isEn ? '+ Leading' : '+ 前导'}</button>
              {/if}
              {#if !nodeComments.hasTrailing && !inlineOpen}
                <button
                  type="button"
                  class="tt-comment-mini"
                  onclick={() => {
                    inlineOpen = true;
                    trailingDraft = '';
                  }}
                >{isEn ? '+ Inline' : '+ 行内'}</button>
              {/if}
              {#if nodeComments.isContainer && !nodeComments.hasDangling && !danglingOpen}
                <button
                  type="button"
                  class="tt-comment-mini"
                  onclick={() => {
                    danglingOpen = true;
                    danglingDraft = '';
                  }}
                >{isEn ? '+ Inner' : '+ 内部'}</button>
              {/if}
            </span>
          </div>

          {#if nodeComments.hasLeading || commentFormOpen}
            <div class="tt-comment-slot">
              <div class="tt-comment-slot-head">
                <span class="tt-comment-slot-label">{isEn ? 'Leading' : '前导'}</span>
                {#if nodeComments.hasLeading}
                  <button
                    type="button"
                    class="tt-comment-clear"
                    title={isEn ? 'Remove leading comment' : '删除前导注释'}
                    aria-label={isEn ? 'Remove leading comment' : '删除前导注释'}
                    onmousedown={(ev) => ev.preventDefault()}
                    onclick={() => clearCommentSlot('leading')}
                  >×</button>
                {/if}
              </div>
              <textarea
                class="tt-comment-textarea"
                rows={leadingDraft.includes('\n') ? 3 : 1}
                bind:value={leadingDraft}
                onblur={commitLeadingComment}
                onkeydown={(ev) => handleCommentTextareaKeyDown(ev, commitLeadingComment)}
                placeholder={isEn ? 'Add a comment…' : '添加注释…'}
              ></textarea>
            </div>
          {/if}

          {#if nodeComments.hasTrailing || inlineOpen}
            <div class="tt-comment-slot">
              <div class="tt-comment-slot-head">
                <span class="tt-comment-slot-label">{isEn ? 'Inline' : '行内'}</span>
                {#if nodeComments.hasTrailing}
                  <button
                    type="button"
                    class="tt-comment-clear"
                    title={isEn ? 'Remove inline comment' : '删除行内注释'}
                    aria-label={isEn ? 'Remove inline comment' : '删除行内注释'}
                    onmousedown={(ev) => ev.preventDefault()}
                    onclick={() => clearCommentSlot('trailing')}
                  >×</button>
                {/if}
              </div>
              <input
                type="text"
                class="tt-comment-input"
                bind:value={trailingDraft}
                onblur={commitInlineComment}
                onkeydown={handleInlineCommentKeyDown}
                placeholder={isEn ? 'Add an inline comment…' : '添加行内注释…'}
              />
            </div>
          {/if}

          {#if nodeComments.isContainer && (nodeComments.hasDangling || danglingOpen)}
            <div class="tt-comment-slot">
              <div class="tt-comment-slot-head">
                <span class="tt-comment-slot-label">{isEn ? 'Inner / Dangling' : '内部 / 尾部'}</span>
                {#if nodeComments.hasDangling}
                  <button
                    type="button"
                    class="tt-comment-clear"
                    title={isEn ? 'Remove inner comment' : '删除内部注释'}
                    aria-label={isEn ? 'Remove inner comment' : '删除内部注释'}
                    onmousedown={(ev) => ev.preventDefault()}
                    onclick={() => clearCommentSlot('dangling')}
                  >×</button>
                {/if}
              </div>
              <textarea
                class="tt-comment-textarea"
                rows={danglingDraft.includes('\n') ? 3 : 1}
                bind:value={danglingDraft}
                onblur={commitDanglingComment}
                onkeydown={(ev) => handleCommentTextareaKeyDown(ev, commitDanglingComment)}
                placeholder={isEn ? 'Add an inner comment…' : '添加内部注释…'}
              ></textarea>
            </div>
          {/if}
        {/if}
      </section>
    {/if}

    {#if node.canSwitchType}
      <!-- Quick Type Switcher Section -->
      <section class="tt-section">
        <div class="tt-section-head">
          <span class="tt-section-title">{isEn ? 'Convert Type' : '类型转换'}</span>
        </div>
        <div class="tt-type-bar" role="group" aria-label={isEn ? 'Switch node type' : '转换节点类型'}>
          {#each typeSwitchTargets as entry (entry.target)}
            <button
              type="button"
              class={['tt-type-btn', node.currentTypeKind === entry.target && 'tt-type-btn-active']}
              aria-pressed={node.currentTypeKind === entry.target}
              onclick={() => onSwitchType(entry.target)}
            >
              {entry.label}
            </button>
          {/each}
        </div>
      </section>
    {/if}

    <!-- Schema Info & Constraints Section -->
    {#if evaluatedSchema !== null || missingRequiredKeys.length > 0}
      <section class="tt-section">
        <div class="tt-section-head">
          <span class="tt-section-title">
            {isEn ? 'Schema Info' : '模式约束'}
          </span>
        </div>

        {#if evaluatedSchema !== null}
          {#if evaluatedSchema.title !== undefined && evaluatedSchema.title.length > 0}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Title' : '标题'}</span>
              <span class="tt-info-val tt-info-title">{evaluatedSchema.title}</span>
            </div>
          {/if}
          {#if evaluatedSchema.description !== undefined && evaluatedSchema.description.length > 0}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Description' : '说明'}</span>
              <span class="tt-info-val tt-info-desc">{evaluatedSchema.description}</span>
            </div>
          {/if}
          {#if evaluatedSchema.types.length > 0}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Types' : '类型'}</span>
              <span class="tt-info-val tt-chip-wrap">
                {#each evaluatedSchema.types as typeName, index (`${typeName}:${index}`)}
                  <span class="tt-pill">{typeName}</span>
                {/each}
              </span>
            </div>
          {/if}
          {#if evaluatedSchema.format !== undefined && evaluatedSchema.format.length > 0}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Format' : '格式'}</span>
              <span class="tt-info-val">
                <span class="tt-cyan-badge">{evaluatedSchema.format}</span>
              </span>
            </div>
          {/if}
          {#if evaluatedSchema.pattern !== undefined && evaluatedSchema.pattern.length > 0}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Pattern' : '正则'}</span>
              <span class="tt-info-val">
                <code class="tt-code-chip">{evaluatedSchema.pattern}</code>
              </span>
            </div>
          {/if}
          {#if evaluatedSchema.minimum !== undefined || evaluatedSchema.maximum !== undefined}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Range' : '范围'}</span>
              <span class="tt-info-val tt-chip-wrap">
                {#if evaluatedSchema.minimum !== undefined}
                  <span class="tt-pill">
                    {isEn ? 'min' : '最小'} {formatNumber(evaluatedSchema.minimum)}
                  </span>
                {/if}
                {#if evaluatedSchema.maximum !== undefined}
                  <span class="tt-pill">
                    {isEn ? 'max' : '最大'} {formatNumber(evaluatedSchema.maximum)}
                  </span>
                {/if}
              </span>
            </div>
          {/if}
          {#if evaluatedSchema.constValue !== undefined}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Const' : '常量'}</span>
              <span class="tt-info-val">
                <code class="tt-code-chip">{formatValue(evaluatedSchema.constValue)}</code>
              </span>
            </div>
          {/if}
          {#if evaluatedSchema.enumValues !== undefined && evaluatedSchema.enumValues.length > 0}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Enum' : '枚举'}</span>
              <span class="tt-info-val tt-chip-wrap">
                {#each evaluatedSchema.enumValues.slice(0, 8) as value, index (`enum:${index}`)}
                  <span class="tt-pill">{formatValue(value)}</span>
                {/each}
                {#if evaluatedSchema.enumValues.length > 8}
                  <span class="tt-overflow-badge">
                    +{evaluatedSchema.enumValues.length - 8}
                  </span>
                {/if}
              </span>
            </div>
          {/if}
          {#if evaluatedSchema.defaultValue !== undefined}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'Default' : '默认值'}</span>
              <span class="tt-info-val">
                <code class="tt-code-chip">{formatValue(evaluatedSchema.defaultValue)}</code>
              </span>
            </div>
          {/if}
          {#if evaluatedSchema.uiHint?.widget !== undefined || evaluatedSchema.uiHint?.view !== undefined}
            <div class="tt-info-row">
              <span class="tt-info-key">{isEn ? 'UI' : '界面'}</span>
              <span class="tt-info-val tt-chip-wrap">
                {#if evaluatedSchema.uiHint?.widget !== undefined}
                  <span class="tt-pill">widget: {evaluatedSchema.uiHint.widget}</span>
                {/if}
                {#if evaluatedSchema.uiHint?.view !== undefined}
                  <span class="tt-pill">view: {evaluatedSchema.uiHint.view}</span>
                {/if}
              </span>
            </div>
          {/if}
        {/if}

        {#if missingRequiredKeys.length > 0}
          <div class="tt-missing-block">
            <div class="tt-missing-label">
              {isEn ? 'Missing required' : '缺失必填字段'}
            </div>
            <div class="tt-missing-chips">
              {#each missingRequiredKeys as key (key)}
                <button
                  type="button"
                  class="tt-missing-chip"
                  onclick={() => onInsertMissingKey(key)}
                >
                  + {key}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </section>
    {/if}

    {#if variants.length > 0}
      <!-- oneOf / anyOf Variant Switcher Section -->
      <section class="tt-section">
        <div class="tt-section-head">
          <span class="tt-section-title">
            {isEn ? 'Variants' : '模式变体'}
          </span>
          {#if variants[0] !== undefined}
            <span class="tt-variant-kind-badge">{variants[0].kind}</span>
          {/if}
        </div>
        <div class="tt-variant-list">
          {#each variants as variant (`${variant.kind}:${variant.index}`)}
            <button
              type="button"
              class={['tt-variant-row', variant.matchesCurrent && 'tt-variant-row-active']}
              aria-pressed={variant.matchesCurrent}
              onclick={() => handleSwitchVariant(variant)}
            >
              <span
                class={['tt-variant-indicator', variant.matchesCurrent && 'tt-variant-indicator-active']}
                aria-hidden="true"
              >
                {variant.matchesCurrent ? '●' : '○'}
              </span>
              <span class="tt-variant-body">
                <span class="tt-variant-title-row">
                  <span class="tt-variant-title">{variant.title}</span>
                  {#if variant.discriminatorHint !== undefined && variant.discriminatorHint.length > 0}
                    <span class="tt-variant-hint">{variant.discriminatorHint}</span>
                  {/if}
                </span>
                {#if variant.description !== undefined && variant.description.length > 0}
                  <span class="tt-variant-desc">{variant.description}</span>
                {/if}
              </span>
            </button>
          {/each}
        </div>
      </section>
    {/if}
  {/if}
</div>

<style>
  .tt-inspector {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    overflow-x: hidden;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-section {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 6px 8px;
    border-bottom: 1px solid var(--tt-border);
    box-sizing: border-box;
  }

  .tt-section:last-child {
    border-bottom: 0;
  }

  .tt-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-height: 14px;
  }

  .tt-section-title {
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 14px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  /* Schema selector */
  .tt-schema-trigger {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    min-width: 0;
    height: 20px;
    margin: 0;
    padding: 0 4px 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg);
    color: var(--tt-fg-bright);
    font-family: inherit;
    font-size: 11px;
    line-height: 18px;
    text-align: left;
    cursor: pointer;
    outline: none;
  }

  .tt-schema-trigger:hover {
    border-color: var(--tt-selection);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-schema-trigger[aria-expanded='true'] {
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-schema-trigger:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-schema-icon,
  .tt-schema-chevron,
  .tt-empty-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
  }

  .tt-schema-icon {
    width: 11px;
    height: 11px;
  }

  .tt-schema-chevron {
    width: 10px;
    height: 10px;
    color: var(--tt-fg);
  }

  .tt-load-schema-btn {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 16px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: inherit;
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-load-schema-btn:hover {
    border-color: var(--tt-selection);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-load-schema-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-schema-icon :global(svg),
  .tt-schema-chevron :global(svg),
  .tt-empty-icon :global(svg),
  .tt-copy-btn :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  .tt-schema-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Empty state */
  .tt-empty-section {
    padding: 12px 8px;
  }

  .tt-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    color: var(--tt-fg-muted);
    font-size: 11px;
  }

  .tt-empty-icon {
    width: 12px;
    height: 12px;
  }

  /* Node header */
  .tt-node-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }

  .tt-kind-badge,
  .tt-subkind-badge,
  .tt-key-badge,
  .tt-variant-kind-badge,
  .tt-cyan-badge,
  .tt-overflow-badge,
  .tt-pill {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-kind-badge {
    font-weight: 600;
  }

  .tt-kind-badge[data-hue='green'] {
    color: var(--tt-hue-green-fg);
    background: var(--tt-hue-green-bg);
    border-color: var(--tt-hue-green-stroke);
  }
  .tt-kind-badge[data-hue='blue'] {
    color: var(--tt-hue-blue-fg);
    background: var(--tt-hue-blue-bg);
    border-color: var(--tt-hue-blue-stroke);
  }
  .tt-kind-badge[data-hue='purple'] {
    color: var(--tt-hue-purple-fg);
    background: var(--tt-hue-purple-bg);
    border-color: var(--tt-hue-purple-stroke);
  }
  .tt-kind-badge[data-hue='cyan'] {
    color: var(--tt-hue-cyan-fg);
    background: var(--tt-hue-cyan-bg);
    border-color: var(--tt-hue-cyan-stroke);
  }
  .tt-kind-badge[data-hue='amber'] {
    color: var(--tt-hue-amber-fg);
    background: var(--tt-hue-amber-bg);
    border-color: var(--tt-hue-amber-stroke);
  }
  .tt-kind-badge[data-hue='neutral'] {
    color: var(--tt-hue-neutral-fg);
    background: var(--tt-hue-neutral-bg);
    border-color: var(--tt-hue-neutral-stroke);
  }

  .tt-subkind-badge {
    border-color: var(--tt-border);
    color: var(--tt-fg-muted);
  }

  .tt-key-badge {
    color: var(--tt-hue-cyan-fg);
    background: var(--tt-hue-cyan-bg);
    border-color: var(--tt-hue-cyan-stroke);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-weight: 600;
    letter-spacing: 0.04em;
  }

  /* Technical details disclosure */
  .tt-tech {
    display: flex;
    flex-direction: column;
    gap: 3px;
    margin-top: 1px;
  }

  .tt-tech-toggle {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    align-self: flex-start;
    height: 16px;
    margin: 0;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 10px;
    line-height: 14px;
    cursor: pointer;
    outline: none;
  }

  .tt-tech-toggle:hover {
    border-color: var(--tt-border);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-tech-toggle:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-tech-chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 10px;
    width: 10px;
    height: 10px;
  }

  .tt-tech-chevron :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  .tt-tech-panel {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 3px 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
  }

  .tt-tech-row {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    min-width: 0;
  }

  .tt-tech-key {
    flex: 0 0 52px;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 16px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }

  .tt-tech-val {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    overflow-wrap: break-word;
    word-break: normal;
  }

  /* Addressing rows */
  .tt-address-row {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    min-height: 18px;
  }

  .tt-address-label {
    flex: 0 0 44px;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 14px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .tt-address-value {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
  }

  .tt-copy-btn {
    flex: 0 0 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    outline: none;
  }

  .tt-copy-btn:hover {
    border-color: var(--tt-border);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-copy-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  /* Stats */
  .tt-stats-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }

  .tt-stat-chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-stat-key {
    color: var(--tt-fg-muted);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }

  .tt-stat-value {
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
  }

  .tt-raw-preview {
    margin: 0;
    padding: 4px 5px;
    box-sizing: border-box;
    max-height: 54px;
    overflow: auto;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    word-break: normal;
  }

  /* Type switcher */
  .tt-type-bar {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 2px;
    width: 100%;
  }

  .tt-type-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    min-width: 0;
    margin: 0;
    padding: 0 2px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
    cursor: pointer;
    outline: none;
    white-space: nowrap;
  }

  .tt-type-btn:hover {
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-type-btn-active,
  .tt-type-btn-active:hover {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-type-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  /* Schema info */
  .tt-info-row {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    min-width: 0;
  }

  .tt-info-key {
    flex: 0 0 52px;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 16px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }

  .tt-info-val {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--tt-fg);
    font-size: 11px;
    line-height: 16px;
    overflow-wrap: break-word;
    word-break: normal;
  }

  .tt-info-title {
    color: var(--tt-fg-bright);
    font-weight: 600;
  }

  .tt-info-desc {
    color: var(--tt-fg-muted);
  }

  .tt-chip-wrap {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px;
  }

  .tt-pill {
    color: var(--tt-fg);
  }

  .tt-cyan-badge {
    color: var(--tt-hue-cyan-fg);
    background: var(--tt-hue-cyan-bg);
    border-color: var(--tt-hue-cyan-stroke);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
  }

  .tt-overflow-badge {
    color: var(--tt-fg-muted);
  }

  .tt-code-chip {
    display: inline-block;
    max-width: 100%;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    overflow-wrap: break-word;
    word-break: normal;
  }

  .tt-missing-block {
    display: flex;
    flex-direction: column;
    gap: 3px;
    margin-top: 2px;
  }

  .tt-missing-label {
    color: var(--tt-hue-amber-fg);
    font-size: 10px;
    line-height: 14px;
    font-weight: 600;
  }

  .tt-missing-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
  }

  .tt-missing-chip {
    display: inline-flex;
    align-items: center;
    height: 18px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-amber-stroke);
    border-radius: 0px;
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    cursor: pointer;
    outline: none;
    white-space: nowrap;
  }

  .tt-missing-chip:hover {
    background: var(--tt-hue-amber-fill);
  }

  .tt-missing-chip:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  /* Variants */
  .tt-variant-kind-badge {
    color: var(--tt-hue-purple-fg);
    background: var(--tt-hue-purple-bg);
    border-color: var(--tt-hue-purple-stroke);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
  }

  .tt-variant-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .tt-variant-row {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    width: 100%;
    min-width: 0;
    margin: 0;
    padding: 4px 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg);
    font-family: inherit;
    font-size: 11px;
    line-height: 16px;
    text-align: left;
    cursor: pointer;
    outline: none;
  }

  .tt-variant-row:hover {
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-hover);
  }

  .tt-variant-row-active,
  .tt-variant-row-active:hover {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-variant-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-variant-indicator {
    flex: 0 0 10px;
    width: 10px;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 16px;
    text-align: center;
  }

  .tt-variant-indicator-active {
    color: var(--tt-selection);
  }

  .tt-variant-body {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .tt-variant-title-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }

  .tt-variant-title {
    font-weight: 600;
    color: var(--tt-fg-bright);
    overflow-wrap: break-word;
    word-break: normal;
  }

  .tt-variant-hint {
    display: inline-flex;
    align-items: center;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-variant-desc {
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 14px;
    overflow-wrap: break-word;
    word-break: normal;
  }

  /* Comment section */
  .tt-comment-section {
    gap: 4px;
  }

  .tt-comment-actions {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }

  .tt-comment-add {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    width: 100%;
    height: 20px;
    min-height: 20px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-comment-bg);
    color: var(--tt-comment-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
    font-style: normal;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-comment-add:hover {
    border-color: var(--tt-comment-bar);
    background: var(--tt-comment-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-comment-add:focus-visible,
  .tt-comment-mini:focus-visible,
  .tt-comment-clear:focus-visible,
  .tt-comment-textarea:focus-visible,
  .tt-comment-input:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-comment-hint {
    color: var(--tt-comment-sigil);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 16px;
    font-style: normal;
  }

  .tt-comment-mini {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-comment-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
    font-style: normal;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-comment-mini:hover {
    border-color: var(--tt-comment-bar);
    background: var(--tt-comment-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-comment-slot {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .tt-comment-slot-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
  }

  .tt-comment-slot-label {
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    font-style: normal;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .tt-comment-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    cursor: pointer;
    outline: none;
  }

  .tt-comment-clear:hover {
    border-color: var(--tt-border);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-comment-textarea,
  .tt-comment-input {
    display: block;
    width: 100%;
    min-width: 0;
    margin: 0;
    padding: 2px 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-left: 2px solid var(--tt-comment-bar);
    border-radius: 0px;
    background: var(--tt-comment-bg);
    color: var(--tt-comment-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 15px;
    font-style: normal;
    overflow-wrap: break-word;
    word-break: normal;
    outline: none;
    resize: vertical;
  }

  .tt-comment-input {
    height: 20px;
    padding: 0 5px;
    resize: none;
  }

  .tt-comment-textarea:focus,
  .tt-comment-input:focus {
    border-color: var(--tt-comment-bar);
    background: var(--tt-comment-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-comment-textarea::placeholder,
  .tt-comment-input::placeholder {
    color: var(--tt-fg-muted);
  }
</style>
