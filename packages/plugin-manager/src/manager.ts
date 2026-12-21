import type { Context } from '@typetree/kernel';
import { createServiceKey, nowMs } from '@typetree/kernel';
import type {
  ExtensionCapabilities,
  MountedExtension,
} from '@typetree/plugin-sdk';
import type { ReadonlySignal, WritableSignal } from '@typetree/core';
import { signal } from '@typetree/core';
import type { PluginHostAdapter, ResolvedPluginSource } from './adapters.js';
import { ensureDefaultRuntimeBridge } from './bridge.js';
import {
  BUILTIN_OFFICIAL_INDEX_URL,
  OFFICIAL_BUILTIN_INDEX,
} from './builtin-index.js';
import type {
  InstalledPluginRecord,
  PersistedPluginStoreState,
  PluginIndexDocument,
  PluginManifest,
  PluginRecordStatus,
  PluginSourceSpec,
  PluginTelemetryEntry,
} from './schema.js';
import { validatePluginManifest } from './schema.js';
import { parseInstallSpec } from './spec-parser.js';

export const SLOW_PLUGIN_THRESHOLD_MS = 50;

export type PluginManagerRuntime = 'web' | 'desktop';

export interface PluginManagerOptions {
  readonly context: Context;
  readonly adapter: PluginHostAdapter;
  readonly defaultIndexUrls?: readonly string[];
  readonly slowPluginThresholdMs?: number;
  readonly runtime?: PluginManagerRuntime;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.length > 0 ? error.message : error.name;
  }
  try {
    return String(error);
  } catch {
    return 'Unknown plugin error';
  }
}

function snapshotCapabilities(
  capabilities: ExtensionCapabilities,
): ExtensionCapabilities {
  return Object.freeze({
    codecs: capabilities.codecs,
    lenses: capabilities.lenses,
    commands: capabilities.commands,
    panels: capabilities.panels,
    statusItems: capabilities.statusItems,
  });
}

function clearTransient(
  record: InstalledPluginRecord,
): InstalledPluginRecord {
  return {
    id: record.id,
    manifest: record.manifest,
    source: record.source,
    enabled: record.enabled,
    status: record.status,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
    reloadNonce: record.reloadNonce,
    ...(record.cachedCode !== undefined ? { cachedCode: record.cachedCode } : {}),
  };
}

function withStatus(
  record: InstalledPluginRecord,
  status: PluginRecordStatus,
): InstalledPluginRecord {
  return { ...clearTransient(record), status };
}

function hydrateRecord(record: InstalledPluginRecord): InstalledPluginRecord {
  return {
    id: record.id,
    manifest: record.manifest,
    source: record.source,
    enabled: record.enabled === true,
    status: 'disabled',
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
    reloadNonce:
      typeof record.reloadNonce === 'number' &&
      Number.isFinite(record.reloadNonce)
        ? record.reloadNonce
        : 1,
    ...(typeof record.cachedCode === 'string'
      ? { cachedCode: record.cachedCode }
      : {}),
  };
}

export class PluginManager {
  private readonly _context: Context;
  private readonly _adapter: PluginHostAdapter;
  private readonly _slowPluginThresholdMs: number;
  private readonly _indexUrls: string[] = [];
  private readonly _pluginsSignal: WritableSignal<
    readonly InstalledPluginRecord[]
  > = signal<readonly InstalledPluginRecord[]>([]);
  private readonly _indexesSignal: WritableSignal<
    readonly PluginIndexDocument[]
  > = signal<readonly PluginIndexDocument[]>([]);
  private readonly _safeModeSignal: WritableSignal<boolean> = signal(false);
  private readonly _loadingSignal: WritableSignal<boolean> = signal(false);
  private readonly _mounts = new Map<string, MountedExtension>();
  private readonly _pluginLocks = new Map<string, Promise<void>>();
  private _loadingCount = 0;
  private _cancelEpoch = 0;
  private _disposed = false;

  readonly plugins: ReadonlySignal<readonly InstalledPluginRecord[]> =
    this._pluginsSignal;
  readonly indexes: ReadonlySignal<readonly PluginIndexDocument[]> =
    this._indexesSignal;
  readonly safeMode: ReadonlySignal<boolean> = this._safeModeSignal;
  readonly loading: ReadonlySignal<boolean> = this._loadingSignal;
  readonly runtime: PluginManagerRuntime;

  constructor(options: PluginManagerOptions) {
    this._context = options.context;
    this._adapter = options.adapter;
    this._slowPluginThresholdMs =
      options.slowPluginThresholdMs ?? SLOW_PLUGIN_THRESHOLD_MS;
    this.runtime = options.runtime ?? 'web';
    this._appendIndexUrl(BUILTIN_OFFICIAL_INDEX_URL);
    for (const url of options.defaultIndexUrls ?? []) {
      this._appendIndexUrl(url);
    }
    ensureDefaultRuntimeBridge();
  }

  async boot(options?: { readonly safeMode?: boolean }): Promise<void> {
    const safe = options?.safeMode === true;
    this._safeModeSignal.set(safe);
    this._beginLoading();
    this._cancelEpoch++;
    this._disposeAllMounts();
    try {
      let persisted: PersistedPluginStoreState | null = null;
      try {
        persisted = await this._adapter.loadPersistedState();
      } catch {
        persisted = null;
      }

      if (persisted !== null) {
        for (const url of persisted.indexUrls) {
          this._appendIndexUrl(url);
        }
        this._pluginsSignal.set(
          persisted.plugins.map((record) => hydrateRecord(record)),
        );
      } else {
        this._pluginsSignal.set([]);
      }

      await this._refreshIndexesInternal();

      if (!safe && !this._disposed) {
        const ids = this._pluginsSignal
          .peek()
          .filter((record) => record.enabled)
          .map((record) => record.id);
        for (const id of ids) {
          if (this._safeModeSignal.peek() || this._disposed) break;
          await this._withPluginLock(id, async () => {
            if (this._safeModeSignal.peek() || this._disposed) return;
            const record = this._findRecord(id);
            if (record === undefined || !record.enabled) return;
            await this._activateRecord(id);
          });
        }
      }
    } finally {
      this._endLoading();
    }
  }

  async install(
    specOrString: PluginSourceSpec | string,
    options?: { readonly enable?: boolean },
  ): Promise<InstalledPluginRecord> {
    const spec: PluginSourceSpec =
      typeof specOrString === 'string'
        ? parseInstallSpec(
            specOrString,
            this._indexUrls[0] ?? BUILTIN_OFFICIAL_INDEX_URL,
          )
        : specOrString;
    this._beginLoading();
    try {
      const resolved = await this._adapter.resolveSource(
        spec,
        this._indexesSignal.peek(),
      );
      return await this._installResolved(spec, resolved, options);
    } finally {
      this._endLoading();
    }
  }

  async installInline(
    id: string,
    code: string,
    meta?: {
      readonly name?: string;
      readonly description?: string;
      readonly version?: string;
    },
  ): Promise<InstalledPluginRecord> {
    const trimmedId = id.trim();
    if (trimmedId.length === 0) {
      throw new Error('Inline plugin id must be a non-empty string.');
    }
    const spec: PluginSourceSpec = {
      kind: 'inline',
      id: trimmedId,
      ...(meta?.name ? { name: meta.name } : {}),
      code,
    };
    this._beginLoading();
    try {
      const resolved = await this._adapter.resolveSource(
        spec,
        this._indexesSignal.peek(),
      );
      let manifest = resolved.manifest;
      if (meta?.description !== undefined || meta?.version !== undefined) {
        const validated = validatePluginManifest({
          ...manifest,
          ...(meta.description !== undefined
            ? { description: meta.description }
            : {}),
          ...(meta.version !== undefined ? { version: meta.version } : {}),
        });
        if (!validated.ok) {
          throw new Error(`Invalid inline plugin manifest: ${validated.error}`);
        }
        manifest = validated.manifest;
      }
      return await this._installResolved(
        spec,
        { ...resolved, manifest },
        { enable: true },
      );
    } finally {
      this._endLoading();
    }
  }

  async enable(id: string): Promise<InstalledPluginRecord> {
    return this._withPluginLock(id, async () => {
      const existing = this._findRecord(id);
      if (existing === undefined) {
        throw new Error(`Plugin "${id}" is not installed.`);
      }
      this._replaceRecord(id, (current) => ({
        ...clearTransient(current),
        enabled: true,
        status: 'disabled',
      }));
      if (!this._safeModeSignal.peek() && !this._disposed) {
        await this._activateRecord(id);
      } else {
        this._replaceRecord(id, (current) => withStatus(current, 'disabled'));
      }
      await this._persistState();
      return this._requireRecord(id);
    });
  }

  async disable(id: string): Promise<InstalledPluginRecord> {
    return this._withPluginLock(id, async () => {
      const existing = this._findRecord(id);
      if (existing === undefined) {
        throw new Error(`Plugin "${id}" is not installed.`);
      }
      this._disposeMount(id);
      this._replaceRecord(id, (current) => ({
        ...clearTransient(current),
        enabled: false,
        status: 'disabled',
      }));
      await this._persistState();
      return this._requireRecord(id);
    });
  }

  async reload(id: string): Promise<InstalledPluginRecord> {
    return this._withPluginLock(id, async () => {
      const existing = this._findRecord(id);
      if (existing === undefined) {
        throw new Error(`Plugin "${id}" is not installed.`);
      }
      this._disposeMount(id);
      const nextNonce = existing.reloadNonce + 1;
      const updatedAt = new Date().toISOString();

      let nextManifest: PluginManifest = existing.manifest;
      let nextCachedCode: string | undefined = existing.cachedCode;

      const isRemote =
        existing.source.kind === 'url' ||
        existing.source.kind === 'npm' ||
        existing.source.kind === 'github';
      if (isRemote) {
        try {
          const resolved = await this._adapter.resolveSource(
            existing.source,
            this._indexesSignal.peek(),
          );
          nextManifest = { ...resolved.manifest, id: existing.id };
          nextCachedCode = resolved.code;
        } catch (error) {
          const failed: InstalledPluginRecord = {
            ...clearTransient(existing),
            status: 'error',
            reloadNonce: nextNonce,
            updatedAt,
            error: errorMessage(error),
          };
          this._replaceRecord(id, () => failed);
          await this._persistState();
          return failed;
        }
      }

      const record: InstalledPluginRecord = {
        id: existing.id,
        manifest: nextManifest,
        source: existing.source,
        enabled: existing.enabled,
        status: 'disabled',
        installedAt: existing.installedAt,
        updatedAt,
        reloadNonce: nextNonce,
        ...(nextCachedCode !== undefined ? { cachedCode: nextCachedCode } : {}),
      };
      this._replaceRecord(id, () => record);

      if (record.enabled && !this._safeModeSignal.peek() && !this._disposed) {
        await this._activateRecord(id);
      }
      await this._persistState();
      return this._requireRecord(id);
    });
  }

  async uninstall(id: string): Promise<void> {
    await this._withPluginLock(id, async () => {
      this._disposeMount(id);
      const current = this._pluginsSignal.peek();
      const next = current.filter((record) => record.id !== id);
      if (next.length !== current.length) {
        this._pluginsSignal.set(next);
      }
      try {
        if (this._adapter.onUninstall !== undefined) {
          await this._adapter.onUninstall(id);
        }
      } finally {
        await this._persistState();
      }
    });
  }

  async setSafeMode(enabled: boolean): Promise<void> {
    if (enabled) {
      this._safeModeSignal.set(true);
      this._cancelEpoch++;
      this._disposeAllMounts();
      this._pluginsSignal.set(
        this._pluginsSignal.peek().map((record) => ({
          ...clearTransient(record),
          status: 'disabled',
        })),
      );
      return;
    }

    this._safeModeSignal.set(false);
    if (this._disposed) return;
    this._beginLoading();
    try {
      const ids = this._pluginsSignal
        .peek()
        .filter((record) => record.enabled)
        .map((record) => record.id);
      for (const id of ids) {
        if (this._safeModeSignal.peek() || this._disposed) break;
        await this._withPluginLock(id, async () => {
          if (this._safeModeSignal.peek() || this._disposed) return;
          const record = this._findRecord(id);
          if (record === undefined || !record.enabled) return;
          await this._activateRecord(id);
        });
      }
    } finally {
      this._endLoading();
    }
  }

  async addIndex(url: string): Promise<PluginIndexDocument> {
    const trimmed = url.trim();
    if (trimmed.length === 0) {
      throw new Error('Plugin index URL must be a non-empty string.');
    }
    this._beginLoading();
    try {
      const document = await this._adapter.fetchIndex(trimmed);
      this._appendIndexUrl(trimmed);
      const remaining = this._indexesSignal
        .peek()
        .filter(
          (index) => index.url !== document.url && index.url !== trimmed,
        );
      this._indexesSignal.set([...remaining, document]);
      await this._persistState();
      return document;
    } finally {
      this._endLoading();
    }
  }

  async refreshIndexes(): Promise<readonly PluginIndexDocument[]> {
    this._beginLoading();
    try {
      return await this._refreshIndexesInternal();
    } finally {
      this._endLoading();
    }
  }

  getPlugin(id: string): InstalledPluginRecord | undefined {
    return this._findRecord(id);
  }

  getTelemetry(): readonly PluginTelemetryEntry[] {
    return this._pluginsSignal.peek().map((record) => ({
      id: record.id,
      name: record.manifest.name,
      status: record.status,
      activateMs: record.activateMs,
      slowPlugin: record.slowPlugin === true,
      capabilities: record.capabilities,
      ...(record.error !== undefined ? { error: record.error } : {}),
    }));
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._cancelEpoch++;
    this._disposeAllMounts();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  private async _installResolved(
    spec: PluginSourceSpec,
    resolved: ResolvedPluginSource,
    options?: { readonly enable?: boolean },
  ): Promise<InstalledPluginRecord> {
    const id = resolved.manifest.id;
    return this._withPluginLock(id, async () => {
      const now = new Date().toISOString();
      const existing = this._findRecord(id);
      this._disposeMount(id);
      const record: InstalledPluginRecord = {
        id,
        manifest: resolved.manifest,
        source: spec,
        enabled: options?.enable !== false,
        status: 'disabled',
        installedAt: existing !== undefined ? existing.installedAt : now,
        updatedAt: now,
        reloadNonce: existing !== undefined ? existing.reloadNonce + 1 : 1,
        ...(resolved.code !== undefined ? { cachedCode: resolved.code } : {}),
      };
      this._upsertRecord(record);
      if (record.enabled && !this._safeModeSignal.peek() && !this._disposed) {
        await this._activateRecord(id);
      }
      await this._persistState();
      return this._requireRecord(id);
    });
  }

  private async _activateRecord(id: string): Promise<void> {
    const existing = this._findRecord(id);
    if (existing === undefined) return;
    if (this._disposed || this._safeModeSignal.peek()) return;

    this._disposeMount(id);
    const epoch = this._cancelEpoch;
    const startMs = nowMs();
    if (existing.manifest.runtime === 'desktop' && this.runtime === 'web') {
      this._replaceRecord(id, (current) => ({
        ...clearTransient(current),
        status: 'error',
        activateMs: Math.max(0, nowMs() - startMs),
        slowPlugin: false,
        error:
          'This plugin requires TypeTree Desktop (native host capabilities).',
      }));
      return;
    }
    const loadingRecord: InstalledPluginRecord = {
      ...clearTransient(existing),
      status: 'loading',
    };
    this._replaceRecord(id, () => loadingRecord);

    try {
      const definition = await this._adapter.loadExtension(loadingRecord);
      if (this._isActivationCancelled(epoch)) return;
      const mounted = await definition.mountAsync(this._context);
      if (this._isActivationCancelled(epoch)) {
        try {
          mounted.dispose();
        } catch {
          // Ignore late mount disposal errors.
        }
        return;
      }

      this._mounts.set(id, mounted);
      const activateMs =
        typeof mounted.mountMs === 'number' && Number.isFinite(mounted.mountMs)
          ? mounted.mountMs
          : Math.max(0, nowMs() - startMs);
      const capabilities = snapshotCapabilities(mounted.capabilities);
      const slowPlugin = activateMs > this._slowPluginThresholdMs;
      this._replaceRecord(id, (current) => ({
        ...clearTransient(current),
        status: 'active',
        activateMs,
        slowPlugin,
        capabilities,
      }));
    } catch (error) {
      if (this._isActivationCancelled(epoch)) return;
      this._disposeMount(id);
      const message = errorMessage(error);
      this._replaceRecord(id, (current) => ({
        ...clearTransient(current),
        status: 'error',
        activateMs: Math.max(0, nowMs() - startMs),
        slowPlugin: false,
        error: message,
      }));
    }
  }

  private _beginLoading(): void {
    this._loadingCount++;
    if (this._loadingCount === 1) {
      this._loadingSignal.set(true);
    }
  }

  private _endLoading(): void {
    this._loadingCount = Math.max(0, this._loadingCount - 1);
    if (this._loadingCount === 0) {
      this._loadingSignal.set(false);
    }
  }

  private _isActivationCancelled(epoch: number): boolean {
    return (
      this._disposed ||
      this._safeModeSignal.peek() ||
      epoch !== this._cancelEpoch
    );
  }

  private _disposeMount(id: string): void {
    const mounted = this._mounts.get(id);
    if (mounted === undefined) return;
    this._mounts.delete(id);
    try {
      mounted.dispose();
    } catch {
      // Isolate individual dispose failures.
    }
  }

  private _disposeAllMounts(): void {
    for (const id of [...this._mounts.keys()]) {
      this._disposeMount(id);
    }
  }

  private _findRecord(id: string): InstalledPluginRecord | undefined {
    return this._pluginsSignal.peek().find((record) => record.id === id);
  }

  private _requireRecord(id: string): InstalledPluginRecord {
    const record = this._findRecord(id);
    if (record === undefined) {
      throw new Error(`Plugin "${id}" disappeared from manager state.`);
    }
    return record;
  }

  private _replaceRecord(
    id: string,
    updater: (record: InstalledPluginRecord) => InstalledPluginRecord,
  ): InstalledPluginRecord | undefined {
    const current = this._pluginsSignal.peek();
    let updated: InstalledPluginRecord | undefined;
    const next = current.map((record) => {
      if (record.id !== id) return record;
      updated = updater(record);
      return updated;
    });
    if (updated !== undefined) {
      this._pluginsSignal.set(next);
    }
    return updated;
  }

  private _upsertRecord(record: InstalledPluginRecord): void {
    const current = this._pluginsSignal.peek();
    const index = current.findIndex((item) => item.id === record.id);
    if (index === -1) {
      this._pluginsSignal.set([...current, record]);
      return;
    }
    this._pluginsSignal.set(
      current.map((item, itemIndex) =>
        itemIndex === index ? record : item,
      ),
    );
  }

  private _appendIndexUrl(rawUrl: string): void {
    const url = rawUrl.trim();
    if (url.length === 0) return;
    if (!this._indexUrls.includes(url)) {
      this._indexUrls.push(url);
    }
  }

  private async _refreshIndexesInternal(): Promise<
    readonly PluginIndexDocument[]
  > {
    const previous = this._indexesSignal.peek();
    const loaded: PluginIndexDocument[] = [];
    const seen = new Set<string>();

    for (const url of [...this._indexUrls]) {
      let document: PluginIndexDocument | undefined;
      try {
        document = await this._adapter.fetchIndex(url);
      } catch {
        if (url === BUILTIN_OFFICIAL_INDEX_URL) {
          document = OFFICIAL_BUILTIN_INDEX;
        } else {
          document = previous.find((index) => index.url === url);
        }
      }
      if (document === undefined) continue;
      if (seen.has(document.url)) continue;
      seen.add(document.url);
      loaded.push(document);
    }

    if (!seen.has(BUILTIN_OFFICIAL_INDEX_URL)) {
      const builtin =
        previous.find(
          (index) => index.url === BUILTIN_OFFICIAL_INDEX_URL,
        ) ?? OFFICIAL_BUILTIN_INDEX;
      loaded.push(builtin);
      seen.add(BUILTIN_OFFICIAL_INDEX_URL);
    }

    this._indexesSignal.set(loaded);
    return loaded;
  }

  private _withPluginLock<T>(
    id: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previous = this._pluginLocks.get(id) ?? Promise.resolve();
    const run = previous.then(task, task);
    let tail: Promise<void>;
    tail = run.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      if (this._pluginLocks.get(id) === tail) {
        this._pluginLocks.delete(id);
      }
    });
    this._pluginLocks.set(id, tail);
    return run;
  }

  private async _persistState(): Promise<void> {
    const state: PersistedPluginStoreState = {
      schemaVersion: 1,
      indexUrls: [...this._indexUrls],
      plugins: this._pluginsSignal.peek(),
    };
    await this._adapter.savePersistedState(state);
  }
}

export const PluginManagerKey = createServiceKey<PluginManager>(
  'typetree.pluginManager',
);

declare module '@typetree/kernel' {
  interface ServiceMap {
    'typetree.pluginManager': PluginManager;
  }
}
