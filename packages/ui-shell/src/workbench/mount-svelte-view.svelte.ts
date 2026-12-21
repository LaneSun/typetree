import { mount, unmount, type Component } from 'svelte';
import type { ReadonlySignal } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import MountedSvelteViewHost from './MountedSvelteViewHost.svelte';

export type SignalReader = <T>(sig: ReadonlySignal<T>) => T;

/**
 * Reactive prop reader passed to `mountSvelteView`. Accepts a `read` helper
 * that must be used to read signals so that each `alien-signals` subscription
 * is created inside the mounted Svelte component's effect tree and torn down
 * automatically when the view is hidden/collapsed/unmounted.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ReactiveSvelteViewProps<P extends Record<string, any>> = (
  read: SignalReader,
) => P;

/**
 * Mounts a Svelte 5 component into a host element with reactive props backed
 * by `alien-signals`, without any `$state` prop-mirroring glue.
 *
 * The returned function mounts the view into a target element and returns a
 * `Disposer`. Disposing calls Svelte's `unmount`, destroying the component's
 * effect tree and therefore unsubscribing every `fromSignal` reader that was
 * created while it was mounted.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountSvelteView<P extends Record<string, any>>(
  Component: Component<P>,
  readProps: ReactiveSvelteViewProps<P>,
): (target: HTMLElement) => Disposer {
  return (target: HTMLElement): Disposer => {
    const instance = mount(MountedSvelteViewHost, {
      target,
      props: {
        component: Component as unknown as Component<Record<string, unknown>>,
        readProps: readProps as unknown as (
          read: SignalReader,
        ) => Record<string, unknown>,
      },
    });
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      void unmount(instance);
    };
  };
}
