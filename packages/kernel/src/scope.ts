export type Disposer = () => void;

export const DISPOSE_SYMBOL: typeof Symbol.dispose =
  (Symbol as unknown as { dispose?: typeof Symbol.dispose }).dispose ??
  (Symbol.for('Symbol.dispose') as unknown as typeof Symbol.dispose);

export class PluginScope {
  readonly id: string;
  private readonly _controller = new AbortController();
  private _disposed = false;
  private readonly _disposers: Array<Disposer | null> = [];
  private readonly _errors: unknown[] = [];
  private readonly _onDisposeHook?: ((id: string, fn: () => void) => void) | undefined;

  constructor(id: string, onDisposeHook?: (id: string, fn: () => void) => void) {
    this.id = id;
    this._onDisposeHook = onDisposeHook;
  }

  get signal(): AbortSignal { return this._controller.signal; }
  get disposed(): boolean { return this._disposed; }
  get errors(): readonly unknown[] { return this._errors; }

  effect(fn: Disposer): Disposer {
    if (this._disposed) {
      try {
        fn();
      } catch (err) {
        this._errors.push(err);
      }
      return () => {};
    }
    const idx = this._disposers.length;
    this._disposers.push(fn);
    let active = true;
    return () => {
      if (!active || this._disposers[idx] !== fn) return;
      active = false;
      this._disposers[idx] = null;
      try {
        fn();
      } catch (err) {
        this._errors.push(err);
      }
    };
  }

  use<T extends { [Symbol.dispose](): void }>(res: T): T {
    const disposeFn =
      (res as unknown as Record<symbol, (() => void) | undefined>)[Symbol.dispose] ??
      (res as unknown as Record<symbol, (() => void) | undefined>)[DISPOSE_SYMBOL];
    if (typeof disposeFn === 'function') this.effect(() => disposeFn.call(res));
    return res;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    const run = (): void => {
      try {
        this._controller.abort();
      } catch (err) {
        this._errors.push(err);
      }
      for (let i = this._disposers.length - 1; i >= 0; i--) {
        const d = this._disposers[i];
        this._disposers[i] = null;
        if (d !== null && d !== undefined) {
          try {
            d();
          } catch (err) {
            this._errors.push(err);
          }
        }
      }
      this._disposers.length = 0;
    };

    if (this._onDisposeHook) this._onDisposeHook(this.id, run);
    else run();
  }

  [DISPOSE_SYMBOL](): void { this.dispose(); }
}
