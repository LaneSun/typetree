import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NodeId } from '@typetree/core';
import {
  BODY_MAX_WIDTH_MAX,
  BODY_MAX_WIDTH_MIN,
  BODY_MAX_WIDTH_PRESETS,
  clampBodyMaxWidthPx,
  DEFAULT_WORKBENCH_SETTINGS,
  loadWorkbenchSettings,
  saveWorkbenchSettings,
  WORKBENCH_SETTINGS_STORAGE_KEY,
} from '../src/workspace/index.js';
import {
  buildViewportLayoutCacheKey,
  type ViewportLayoutCacheKeyInput,
} from '../src/viewport/viewport-helpers.js';

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length(): number {
      return data.size;
    },
    clear(): void {
      data.clear();
    },
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    setItem(key: string, value: string): void {
      data.set(key, String(value));
    },
  } as unknown as Storage;
}

let memoryStorage: Storage;
let originalLocalStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  );
  memoryStorage = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    configurable: true,
    writable: true,
    enumerable: true,
  });
});

afterEach(() => {
  if (originalLocalStorageDescriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'localStorage');
  } else {
    Object.defineProperty(
      globalThis,
      'localStorage',
      originalLocalStorageDescriptor,
    );
  }
});

describe('string word wrap and body width settings', () => {
  it('defaults stringWordWrap to false and bodyMaxWidthPx to null', () => {
    expect(DEFAULT_WORKBENCH_SETTINGS.stringWordWrap).toBe(false);
    expect(DEFAULT_WORKBENCH_SETTINGS.bodyMaxWidthPx).toBeNull();
    expect(BODY_MAX_WIDTH_MIN).toBe(320);
    expect(BODY_MAX_WIDTH_MAX).toBe(4000);
    expect(BODY_MAX_WIDTH_PRESETS).toEqual([640, 800, 960, 1200]);
  });

  it('clamps and parses body max width values', () => {
    expect(clampBodyMaxWidthPx(null)).toBeNull();
    expect(clampBodyMaxWidthPx(undefined)).toBeNull();
    expect(clampBodyMaxWidthPx('')).toBeNull();
    expect(clampBodyMaxWidthPx(0)).toBeNull();
    expect(clampBodyMaxWidthPx(-100)).toBeNull();
    expect(clampBodyMaxWidthPx(Number.NaN)).toBeNull();
    expect(clampBodyMaxWidthPx(Number.POSITIVE_INFINITY)).toBeNull();
    expect(clampBodyMaxWidthPx('abc')).toBeNull();

    expect(clampBodyMaxWidthPx(100)).toBe(320);
    expect(clampBodyMaxWidthPx(319.4)).toBe(320);
    expect(clampBodyMaxWidthPx(5000)).toBe(4000);
    expect(clampBodyMaxWidthPx(799.6)).toBe(800);
    expect(clampBodyMaxWidthPx('960')).toBe(960);
  });

  it('round-trips word wrap and body width through storage', () => {
    saveWorkbenchSettings({
      ...DEFAULT_WORKBENCH_SETTINGS,
      stringWordWrap: true,
      bodyMaxWidthPx: 800,
    });
    expect(loadWorkbenchSettings().stringWordWrap).toBe(true);
    expect(loadWorkbenchSettings().bodyMaxWidthPx).toBe(800);

    saveWorkbenchSettings({
      ...DEFAULT_WORKBENCH_SETTINGS,
      stringWordWrap: false,
      bodyMaxWidthPx: null,
    });
    expect(loadWorkbenchSettings().stringWordWrap).toBe(false);
    expect(loadWorkbenchSettings().bodyMaxWidthPx).toBeNull();

    saveWorkbenchSettings({
      ...DEFAULT_WORKBENCH_SETTINGS,
      bodyMaxWidthPx: 9999,
    });
    expect(loadWorkbenchSettings().bodyMaxWidthPx).toBe(4000);
  });

  it('falls back gracefully for legacy or corrupt persisted values', () => {
    const legacy = { ...DEFAULT_WORKBENCH_SETTINGS } as Record<string, unknown>;
    delete legacy.stringWordWrap;
    delete legacy.bodyMaxWidthPx;
    memoryStorage.setItem(
      WORKBENCH_SETTINGS_STORAGE_KEY,
      JSON.stringify(legacy),
    );
    const fromLegacy = loadWorkbenchSettings();
    expect(fromLegacy.stringWordWrap).toBe(false);
    expect(fromLegacy.bodyMaxWidthPx).toBeNull();

    memoryStorage.setItem(
      WORKBENCH_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_WORKBENCH_SETTINGS,
        stringWordWrap: 'yes',
        bodyMaxWidthPx: 'corrupt',
      }),
    );
    const fromCorruptText = loadWorkbenchSettings();
    expect(fromCorruptText.stringWordWrap).toBe(false);
    expect(fromCorruptText.bodyMaxWidthPx).toBeNull();

    memoryStorage.setItem(
      WORKBENCH_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_WORKBENCH_SETTINGS,
        stringWordWrap: 1,
        bodyMaxWidthPx: -42,
      }),
    );
    const fromCorruptNumber = loadWorkbenchSettings();
    expect(fromCorruptNumber.stringWordWrap).toBe(false);
    expect(fromCorruptNumber.bodyMaxWidthPx).toBeNull();

    memoryStorage.setItem(
      WORKBENCH_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_WORKBENCH_SETTINGS,
        bodyMaxWidthPx: 10,
      }),
    );
    expect(loadWorkbenchSettings().bodyMaxWidthPx).toBe(320);
  });

  it('produces distinct viewport cache keys for wrap and width changes', () => {
    const base: ViewportLayoutCacheKeyInput = {
      tabId: 'tab-1',
      rootId: 1 as NodeId,
      viewMode: 'tree',
      viewStateVersion: 0,
      storeEpoch: 0,
      diagEpoch: 0,
      facetsVersion: 0,
      showComments: true,
      showTableSummaryRow: true,
      maxInlinePreviewRows: 50,
      activeSchemaUri: null,
      schemaEpoch: 0,
      hasWidgets: false,
      density: 'compact',
      fontSizePx: 12,
      themeMode: 'dark',
      columnPreviews: new Map(),
      colWidthPreviews: new Map(),
    };
    const baseKey = buildViewportLayoutCacheKey(base);
    expect(buildViewportLayoutCacheKey({ ...base })).toBe(baseKey);
    expect(
      buildViewportLayoutCacheKey({ ...base, stringWordWrap: false }),
    ).toBe(baseKey);
    expect(
      buildViewportLayoutCacheKey({ ...base, bodyMaxWidth: null }),
    ).toBe(baseKey);

    const wrapKey = buildViewportLayoutCacheKey({
      ...base,
      stringWordWrap: true,
    });
    expect(wrapKey).not.toBe(baseKey);

    const widthNullKey = buildViewportLayoutCacheKey({
      ...base,
      bodyMaxWidth: null,
    });
    const width640Key = buildViewportLayoutCacheKey({
      ...base,
      bodyMaxWidth: 640,
    });
    const width960Key = buildViewportLayoutCacheKey({
      ...base,
      bodyMaxWidth: 960,
    });
    expect(width640Key).not.toBe(widthNullKey);
    expect(width960Key).not.toBe(widthNullKey);
    expect(width960Key).not.toBe(width640Key);
    expect(
      buildViewportLayoutCacheKey({
        ...base,
        stringWordWrap: true,
        bodyMaxWidth: 800,
      }),
    ).not.toBe(wrapKey);
  });
});
