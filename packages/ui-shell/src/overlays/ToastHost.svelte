<script lang="ts">
  import type { ToastNotice } from '../contracts.js';
  import { renderIconSvg, type IconName } from '../tokens/icons.js';

  type ToastHue = NonNullable<ToastNotice['hue']>;

  interface Props {
    notices: readonly ToastNotice[];
    locale?: string;
    onDismiss?: (id: string) => void;
  }

  let { notices, locale, onDismiss }: Props = $props();

  const isZh = $derived(locale !== undefined && locale.toLowerCase().startsWith('zh'));

  const HUE_ICON: Record<string, IconName> = {
    neutral: 'info',
    cyan: 'info',
    blue: 'info',
    green: 'check',
    amber: 'alert',
    purple: 'info',
    red: 'alert',
  };

  function hueOf(notice: ToastNotice): ToastHue {
    return notice.hue ?? 'neutral';
  }

  function iconOf(notice: ToastNotice): IconName {
    return HUE_ICON[hueOf(notice)] ?? 'info';
  }

  function roleOf(notice: ToastNotice): 'alert' | 'status' {
    const hue = hueOf(notice);
    return hue === 'red' || hue === 'amber' ? 'alert' : 'status';
  }

  function handleAction(notice: ToastNotice): void {
    notice.onAction?.();
    onDismiss?.(notice.id);
  }
</script>

<div
  class="tt-toast-host"
  role="region"
  aria-label={isZh ? '通知' : 'Notifications'}
  aria-live="polite"
>
  {#each notices as notice (notice.id)}
    <div
      class={`tt-toast tt-toast--${hueOf(notice)}`}
      role={roleOf(notice)}
    >
      <span class="tt-toast-icon" aria-hidden="true">
        {@html renderIconSvg(iconOf(notice), 12)}
      </span>
      <span class="tt-toast-message">{notice.message}</span>
      {#if notice.actionLabel}
        <button
          type="button"
          class="tt-toast-action"
          onclick={() => handleAction(notice)}
        >
          {notice.actionLabel}
        </button>
      {/if}
      <button
        type="button"
        class="tt-toast-dismiss"
        aria-label={isZh ? '关闭通知' : 'Dismiss notification'}
        onclick={() => onDismiss?.(notice.id)}
      >
        {@html renderIconSvg('x', 12)}
      </button>
    </div>
  {/each}
</div>

<style>
  .tt-toast-host {
    position: fixed;
    right: 10px;
    bottom: 28px;
    z-index: var(--tt-z-toast, 980);
    pointer-events: none;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    max-width: min(360px, calc(100vw - 20px));
    box-sizing: border-box;
  }

  .tt-toast {
    --tt-toast-accent: var(--tt-hue-neutral-fg, oklch(0.65 0.006 250));
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 26px;
    padding: 4px 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong, oklch(0.36 0.01 250));
    border-left: 2px solid var(--tt-toast-accent);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated, oklch(0.22 0.008 250));
    color: var(--tt-fg, oklch(0.82 0.008 250));
    box-shadow: none;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 12px;
    line-height: 16px;
  }

  .tt-toast--neutral {
    --tt-toast-accent: var(--tt-hue-neutral-fg, oklch(0.65 0.006 250));
  }

  .tt-toast--cyan {
    --tt-toast-accent: var(--tt-hue-cyan-fg, oklch(0.74 0.11 200));
  }

  .tt-toast--blue {
    --tt-toast-accent: var(--tt-hue-blue-fg, oklch(0.68 0.16 245));
  }

  .tt-toast--green {
    --tt-toast-accent: var(--tt-hue-green-fg, oklch(0.72 0.16 148));
  }

  .tt-toast--amber {
    --tt-toast-accent: var(--tt-hue-amber-fg, oklch(0.78 0.15 82));
  }

  .tt-toast--purple {
    --tt-toast-accent: var(--tt-hue-purple-fg, oklch(0.72 0.16 305));
  }

  .tt-toast--red {
    --tt-toast-accent: var(--tt-hue-red-fg, oklch(0.70 0.17 24));
  }

  .tt-toast-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex: 0 0 12px;
    color: var(--tt-toast-accent);
  }

  .tt-toast-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-toast-message {
    min-width: 0;
    flex: 1 1 auto;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .tt-toast-action {
    flex: 0 0 auto;
    height: 20px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong, oklch(0.36 0.01 250));
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 11px;
    line-height: 18px;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-toast-action:hover {
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
  }

  .tt-toast-dismiss {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    cursor: pointer;
    box-shadow: none;
  }

  .tt-toast-dismiss:hover {
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
  }

  .tt-toast-dismiss :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }
</style>
