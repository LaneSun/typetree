<script lang="ts">
  import type { Component } from 'svelte';
  import type { ReadonlySignal } from '@typetree/core';
  import { fromSignal } from './signal-bridge.svelte.js';

  type SignalReader = <T>(sig: ReadonlySignal<T>) => T;

  interface Props {
    component: Component<Record<string, unknown>>;
    readProps: (read: SignalReader) => Record<string, unknown>;
  }

  let { component: View, readProps }: Props = $props();

  const signalReaders = new WeakMap<
    ReadonlySignal<unknown>,
    () => unknown
  >();

  function read<T>(sig: ReadonlySignal<T>): T {
    const key = sig as ReadonlySignal<unknown>;
    let reader = signalReaders.get(key);
    if (reader === undefined) {
      reader = fromSignal(key);
      signalReaders.set(key, reader);
    }
    return reader() as T;
  }

  const resolvedProps = $derived.by(() => readProps(read));
</script>

{#if View}
  <View {...resolvedProps} />
{/if}
