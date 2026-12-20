import { effect, type ReadonlySignal } from '@typetree/core';
import { createSubscriber } from 'svelte/reactivity';

export function fromSignal<T>(sig: ReadonlySignal<T>): () => T {
  const subscribe = createSubscriber((update) => {
    let initialized = false;
    return effect(() => {
      sig();
      if (initialized) update();
      initialized = true;
    });
  });
  return () => {
    subscribe();
    return sig.peek();
  };
}
