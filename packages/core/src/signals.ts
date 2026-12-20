import {
  computed as rawComputed,
  effect as rawEffect,
  endBatch,
  setCurrentSub,
  signal as rawSignal,
  startBatch,
} from 'alien-signals';

export interface ReadonlySignal<T> {
  (): T;
  readonly value: T;
  peek(): T;
}

export interface WritableSignal<T> extends ReadonlySignal<T> {
  (next: T): void;
  value: T;
  set(next: T): void;
  update(updater: (prev: T) => T): void;
}

export function signal<T>(initialValue: T): WritableSignal<T> {
  const raw = rawSignal<T>(initialValue);

  const peek = (): T => {
    const prevSub = setCurrentSub(undefined);
    try {
      return raw();
    } finally {
      setCurrentSub(prevSub);
    }
  };

  const readOrWrite = function (this: unknown, ...args: [] | [T]): T | void {
    return arguments.length === 0 ? raw() : raw(args[0] as T);
  } as WritableSignal<T>;

  Object.defineProperty(readOrWrite, 'value', {
    get(): T {
      return raw();
    },
    set(next: T): void {
      raw(next);
    },
    enumerable: false,
    configurable: true,
  });

  Object.defineProperty(readOrWrite, 'set', {
    value(next: T): void {
      raw(next);
    },
    enumerable: false,
    configurable: true,
  });

  Object.defineProperty(readOrWrite, 'peek', {
    value: peek,
    enumerable: false,
    configurable: true,
  });

  Object.defineProperty(readOrWrite, 'update', {
    value(updater: (prev: T) => T): void {
      raw(updater(peek()));
    },
    enumerable: false,
    configurable: true,
  });

  return readOrWrite;
}

export function computed<T>(getter: (previousValue?: T) => T): ReadonlySignal<T> {
  const raw = rawComputed<T>(getter);

  const peek = (): T => {
    const prevSub = setCurrentSub(undefined);
    try {
      return raw();
    } finally {
      setCurrentSub(prevSub);
    }
  };

  const read = function (): T {
    return raw();
  } as ReadonlySignal<T>;

  Object.defineProperty(read, 'value', {
    get(): T {
      return raw();
    },
    enumerable: false,
    configurable: true,
  });

  Object.defineProperty(read, 'peek', {
    value: peek,
    enumerable: false,
    configurable: true,
  });

  return read;
}

export function effect(fn: () => void | (() => void)): () => void {
  let cleanup: (() => void) | undefined;
  let stopped = false;

  const runCleanup = (): void => {
    if (cleanup === undefined) return;
    const current = cleanup;
    cleanup = undefined;
    current();
  };

  const stopRaw = rawEffect(() => {
    runCleanup();
    const result = fn();
    if (typeof result === 'function') {
      cleanup = result;
    }
  });

  return () => {
    if (stopped) return;
    stopped = true;
    stopRaw();
    runCleanup();
  };
}

export function batchSignals<R>(fn: () => R): R {
  startBatch();
  try {
    return fn();
  } finally {
    endBatch();
  }
}

export function untracked<R>(fn: () => R): R {
  const prevSub = setCurrentSub(undefined);
  try {
    return fn();
  } finally {
    setCurrentSub(prevSub);
  }
}
