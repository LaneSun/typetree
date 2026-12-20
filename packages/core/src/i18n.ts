import type { Disposer } from '@typetree/kernel';
import { signal, type ReadonlySignal, type WritableSignal } from './signals.js';

interface DictEntry {
  readonly value: string;
}

export class I18nRegistry {
  private readonly _locale: WritableSignal<string>;
  private readonly _version: WritableSignal<number> = signal(0);
  private readonly _dicts = new Map<string, Map<string, DictEntry[]>>();

  constructor(initialLocale = 'en-US') {
    this._locale = signal(initialLocale);
  }
  get locale(): ReadonlySignal<string> { return this._locale; }
  setLocale(locale: string): void { this._locale.set(locale); }
  private _bump(): void { this._version.set(this._version.peek() + 1); }

  register(locale: string, dict: Readonly<Record<string, string>>, ns?: string): Disposer {
    let localeMap = this._dicts.get(locale);
    if (localeMap === undefined) {
      localeMap = new Map();
      this._dicts.set(locale, localeMap);
    }
    const added: Array<{ key: string; entry: DictEntry }> = [];
    for (const k of Object.keys(dict)) {
      const key = ns ? `${ns}.${k}` : k;
      const entry: DictEntry = { value: dict[k]! };
      let stack = localeMap.get(key);
      if (stack === undefined) {
        stack = [];
        localeMap.set(key, stack);
      }
      stack.push(entry);
      added.push({ key, entry });
    }
    this._bump();
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const current = this._dicts.get(locale);
      if (current !== undefined) {
        for (const { key, entry } of added) {
          const stack = current.get(key);
          if (stack === undefined) continue;
          const index = stack.indexOf(entry);
          if (index >= 0) stack.splice(index, 1);
          if (stack.length === 0) current.delete(key);
        }
        if (current.size === 0) this._dicts.delete(locale);
      }
      this._bump();
    };
  }

  private _lookup(locale: string, key: string): string | undefined {
    const stack = this._dicts.get(locale)?.get(key);
    return stack === undefined || stack.length === 0
      ? undefined
      : stack[stack.length - 1]!.value;
  }

  t(key: string, params?: Readonly<Record<string, string | number>>): string {
    const active = this._locale();
    this._version();
    const result =
      this._lookup(active, key) ??
      (active !== 'en-US' ? this._lookup('en-US', key) : undefined) ??
      key;
    if (params === undefined) return result;
    return result.replace(/\{(\w+)\}/g, (match, token: string) =>
      Object.prototype.hasOwnProperty.call(params, token)
        ? String(params[token])
        : match,
    );
  }
}
