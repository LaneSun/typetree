import { existsSync } from 'node:fs';
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WalRecord } from '@typetree/core';
import {
  DocStore,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
  type SerializedSubtree,
  type Step,
} from '@typetree/core';
import {
  DEFAULT_WAL_DEBOUNCE_MS,
  FileWalSink,
  readFileBytes,
  readWalRecords,
  replayWalIntoStore,
  statFileFingerprint,
  watchFileFingerprint,
  writeFileAtomic,
  type AtomicChunk,
  type FileFingerprintEvent,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'typetree-node-host-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0, tempDirs.length);
  await Promise.all(
    dirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function concatBytes(chunks: readonly AtomicChunk[]): Uint8Array {
  const buffers = chunks.map((chunk) =>
    typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk),
  );
  return Buffer.concat(buffers);
}

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(Buffer.compare(Buffer.from(actual), Buffer.from(expected))).toBe(0);
}

async function listTmpFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir);
  return entries.filter((entry) => entry.endsWith('.tmp'));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(20);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function buildBaseStore(): {
  readonly store: DocStore;
  readonly titleId: NodeId;
  readonly itemsId: NodeId;
} {
  const keys = new KeyInternTable();
  let source = '';
  const nextSpan = (text: string): readonly [number, number] => {
    const start = source.length;
    source += text;
    return [start, source.length] as const;
  };
  const builder = new TapeBuilder(64);
  const addScalar = (subKind: ScalarSubKind, raw: string): NodeId => {
    const [spanStart, spanEnd] = nextSpan(raw);
    return builder.addScalar(subKind, spanStart, spanEnd);
  };
  const addKey = (key: string): NodeId => {
    const raw = JSON.stringify(key);
    const [spanStart, spanEnd] = nextSpan(raw);
    return builder.addKey(keys.intern(key), spanStart, spanEnd);
  };

  const root = builder.addContainer(NodeKind.Mapping, 0, 0);
  const titleKey = addKey('title');
  const title = addScalar(ScalarSubKind.String, '"hello"');
  builder.appendChild(root, titleKey);
  builder.appendChild(root, title);

  const itemsKey = addKey('items');
  const items = builder.addContainer(NodeKind.Sequence, 0, 0);
  builder.appendChild(root, itemsKey);
  builder.appendChild(root, items);

  const first = addScalar(ScalarSubKind.Number, '1');
  const second = addScalar(ScalarSubKind.Number, '2');
  builder.appendChild(items, first);
  builder.appendChild(items, second);

  const countKey = addKey('count');
  const count = addScalar(ScalarSubKind.Number, '0');
  builder.appendChild(root, countKey);
  builder.appendChild(root, count);

  const sourceBytes = new TextEncoder().encode(source);
  const finished = builder.finish(root);
  const store = new DocStore({
    tape: finished.tape,
    rootId: root,
    sourceBytes,
    keys,
  });
  return { store, titleId: title, itemsId: items };
}

function canonical(value: unknown): unknown {
  if (value === undefined) return { __undefined__: true };
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonical);
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    out[key] = canonical(record[key]);
  }
  return out;
}

function snapshotDocument(store: DocStore): unknown {
  const reader = store.reader;
  const visit = (id: NodeId): unknown => {
    const attrs = reader.attrsOf(id);
    return {
      id,
      kind: reader.kind(id),
      subKind: reader.subKind(id),
      rawText: reader.rawText(id),
      key: reader.keyOf(id) ?? null,
      attrs: attrs === undefined ? null : canonical(attrs),
      children: Array.from(reader.childrenOf(id), (childId) => visit(childId)),
    };
  };
  return {
    rootId: reader.rootId,
    rev: store.rev,
    selection: canonical(store.selection.peek()),
    tree: visit(reader.rootId),
  };
}

function makeMinimalWalRecord(seq: number): WalRecord {
  return {
    seq,
    type: 'dispatch',
    kind: 'dispatch',
    rev: seq + 1,
    label: 'minimal',
    forwardSteps: [],
    inverseSteps: [],
    viewEffects: [],
    selectionBefore: null,
    selectionAfter: null,
  };
}

describe('writeFileAtomic / readFileBytes', () => {
  it('writes mixed chunk types atomically, including async iterables, with zero temp leftovers', async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, 'mixed.txt');

    const chunks: AtomicChunk[] = [
      '你好，世界 ',
      new Uint8Array([0xe2, 0x9c, 0x93]),
      ' 🚀\nline 2\n',
      new Uint8Array([0x00, 0x7f, 0xff]),
    ];
    const expected = concatBytes(chunks);
    const result = await writeFileAtomic(filePath, chunks);

    expect(result.targetPath).toBe(resolve(filePath));
    expect(result.resolvedSymlink).toBe(false);
    expect(result.mode).toBe(0o644);
    expect(result.bytesWritten).toBe(expected.byteLength);
    expectBytesEqual(await readFileBytes(filePath), expected);
    expect(await listTmpFiles(dir)).toEqual([]);

    async function* asyncChunks(): AsyncGenerator<AtomicChunk> {
      yield '异步 ';
      yield new Uint8Array([0x41, 0x42, 0x43]);
      yield ' ✅ 完成';
    }
    const asyncList: AtomicChunk[] = [
      '异步 ',
      new Uint8Array([0x41, 0x42, 0x43]),
      ' ✅ 完成',
    ];
    const asyncExpected = concatBytes(asyncList);
    const asyncResult = await writeFileAtomic(filePath, asyncChunks());

    expect(asyncResult.bytesWritten).toBe(asyncExpected.byteLength);
    expectBytesEqual(await readFileBytes(filePath), asyncExpected);
    expect(await listTmpFiles(dir)).toEqual([]);
  });

  it('preserves symlinks and creates targets through dangling symlinks', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'target.txt');
    const linkPath = join(dir, 'link.txt');
    await writeFile(targetPath, 'original', 'utf8');
    await symlink(targetPath, linkPath);

    const content: AtomicChunk[] = ['updated ', '内容 🚀'];
    const expected = concatBytes(content);
    const result = await writeFileAtomic(linkPath, content);

    expect(result.resolvedSymlink).toBe(true);
    expect(result.targetPath).toBe(await realpath(targetPath));
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await realpath(linkPath)).toBe(await realpath(targetPath));
    expectBytesEqual(await readFileBytes(targetPath), expected);
    expectBytesEqual(await readFileBytes(linkPath), expected);
    expect(await listTmpFiles(dir)).toEqual([]);

    const danglingLink = join(dir, 'dangling.txt');
    const danglingTarget = join(dir, 'created-through-dangling.txt');
    await symlink('created-through-dangling.txt', danglingLink);
    const danglingResult = await writeFileAtomic(danglingLink, 'created 🧪');

    expect(danglingResult.resolvedSymlink).toBe(true);
    expect(danglingResult.targetPath).toBe(resolve(danglingTarget));
    expect((await lstat(danglingLink)).isSymbolicLink()).toBe(true);
    const danglingExpected = concatBytes(['created 🧪']);
    expectBytesEqual(await readFileBytes(danglingTarget), danglingExpected);
    expectBytesEqual(await readFileBytes(danglingLink), danglingExpected);
    expect(await listTmpFiles(dir)).toEqual([]);
  });

  it('preserves 0600 mode on regular files and symlink targets', async () => {
    const dir = await makeTempDir();
    const regularPath = join(dir, 'secret.txt');
    await writeFile(regularPath, 'initial', { mode: 0o600 });
    await chmod(regularPath, 0o600);

    const regularResult = await writeFileAtomic(regularPath, 'secret payload');
    expect(regularResult.mode).toBe(0o600);
    expect((await stat(regularPath)).mode & 0o777).toBe(0o600);
    expectBytesEqual(
      await readFileBytes(regularPath),
      concatBytes(['secret payload']),
    );

    const explicitModePath = join(dir, 'explicit.txt');
    const explicitResult = await writeFileAtomic(explicitModePath, 'explicit', {
      mode: 0o600,
    });
    expect(explicitResult.mode).toBe(0o600);
    expect((await stat(explicitModePath)).mode & 0o777).toBe(0o600);

    const symlinkTarget = join(dir, 'secret-target.txt');
    const symlinkPath = join(dir, 'secret-link.txt');
    await writeFile(symlinkTarget, 'old secret', { mode: 0o600 });
    await chmod(symlinkTarget, 0o600);
    await symlink(symlinkTarget, symlinkPath);

    const symlinkResult = await writeFileAtomic(symlinkPath, 'new secret');
    expect(symlinkResult.resolvedSymlink).toBe(true);
    expect(symlinkResult.mode).toBe(0o600);
    expect((await stat(symlinkTarget)).mode & 0o777).toBe(0o600);
    expect((await lstat(symlinkPath)).isSymbolicLink()).toBe(true);
    expectBytesEqual(
      await readFileBytes(symlinkTarget),
      concatBytes(['new secret']),
    );
    expect(await listTmpFiles(dir)).toEqual([]);
  });
});

describe('watchFileFingerprint', () => {
  it('detects atomic replacement and stops firing after dispose', async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, 'watched.txt');
    await writeFile(filePath, 'v1', 'utf8');

    const missing = await statFileFingerprint(join(dir, 'missing.txt'));
    expect(missing).toEqual({
      exists: false,
      mtimeMs: 0,
      size: 0,
      ino: 0,
    });

    const events: FileFingerprintEvent[] = [];
    const dispose = watchFileFingerprint(
      filePath,
      (event) => {
        events.push(event);
      },
      { debounceMs: 20, pollIntervalMs: 0 },
    );

    await delay(60);
    const baseline = await statFileFingerprint(filePath);
    expect(baseline.exists).toBe(true);

    const newContent = 'version 2 payload 🚀';
    await writeFileAtomic(filePath, [newContent]);
    await waitFor(() => events.length > 0, 3000);

    const first = events[0]!;
    expect(first.path).toBe(resolve(filePath));
    expect(first.previous.exists).toBe(true);
    expect(first.current.exists).toBe(true);
    expect(first.current.ino).not.toBe(first.previous.ino);
    expect(first.current.size).toBeGreaterThan(first.previous.size);
    expect(first.current.mtimeMs).toBeGreaterThanOrEqual(
      first.previous.mtimeMs,
    );

    const countBeforeDispose = events.length;
    dispose();
    dispose();
    await writeFileAtomic(filePath, ['version 3 after dispose']);
    await delay(240);
    expect(events.length).toBe(countBeforeDispose);
  });
});

describe('FileWalSink / replayed history', () => {
  it('coalesces rapid appends with the 200ms debounce, skips corrupt crash tails, and replays dispatch/undo/redo exactly', async () => {
    expect(DEFAULT_WAL_DEBOUNCE_MS).toBe(200);
    const dir = await makeTempDir();
    const walPath = join(dir, 'nested', 'history.wal.jsonl');

    const original = buildBaseStore();
    const store = original.store;
    const sink = new FileWalSink(walPath);
    store.history.setWalSink(sink);

    const insertedNodeId = store.allocId();
    const insertedSubtree: SerializedSubtree = {
      id: insertedNodeId,
      kind: NodeKind.Scalar,
      subKind: ScalarSubKind.String,
      flags: 0,
      typeExt: 0,
      raw: '"插入 🚀"',
      spanStart: 0,
      spanEnd: 0,
      children: [],
    };

    const setTitle: Step = {
      type: 'SetScalar',
      nodeId: original.titleId,
      value: '"你好，世界 🚀"',
      subKind: ScalarSubKind.String,
    };
    const spliceItems: Step = {
      type: 'SpliceChildren',
      parentId: original.itemsId,
      index: 1,
      deleteCount: 0,
      insert: [insertedSubtree],
    };
    const setAttr: Step = {
      type: 'SetAttr',
      nodeId: original.titleId,
      key: 'meta',
      value: {
        author: '测试者',
        tags: ['a', '🚀'],
        nested: { count: 2, ok: true },
      },
    };

    store.dispatch({ steps: [setTitle], label: 'set-title', origin: 'test' });
    store.dispatch({ steps: [spliceItems], label: 'splice-items' });
    store.dispatch({ steps: [setAttr], label: 'set-attr', origin: 'test' });

    expect(store.history.undo(1)).toBe(true);
    expect(store.history.redo(1)).toBe(true);
    expect(store.history.undo(1)).toBe(true);

    expect(store.history.undoCount).toBe(2);
    expect(store.history.redoCount).toBe(1);

    expect(sink.pendingCount).toBe(6);
    expect(existsSync(walPath)).toBe(false);

    await waitFor(() => existsSync(walPath), 3000);
    await waitFor(async () => {
      const result = await readWalRecords(walPath);
      return result.records.length === 6;
    }, 3000);

    const flushed = await readWalRecords(walPath);
    expect(flushed.skippedCorruptLines).toBe(0);
    expect(flushed.records.map((record) => record.type)).toEqual([
      'dispatch',
      'dispatch',
      'dispatch',
      'undo',
      'redo',
      'undo',
    ]);
    expect(sink.pendingCount).toBe(0);

    await sink.close();

    await appendFile(
      walPath,
      '{"seq":9999,"type":"dispatch","forwardSteps":[',
      'utf8',
    );

    const withCorrupt = await readWalRecords(walPath);
    expect(withCorrupt.skippedCorruptLines).toBe(1);
    expect(withCorrupt.records).toHaveLength(flushed.records.length);

    const replayedStore = buildBaseStore().store;
    const replayResult = await replayWalIntoStore(walPath, replayedStore);
    expect(replayResult.skippedCorruptLines).toBe(1);
    expect(replayResult.records).toHaveLength(6);
    expect(replayResult.replayedCount).toBe(6);

    expect(replayedStore.history.undoCount).toBe(store.history.undoCount);
    expect(replayedStore.history.redoCount).toBe(store.history.redoCount);
    expect(replayedStore.rev).toBe(store.rev);
    expect(snapshotDocument(replayedStore)).toEqual(snapshotDocument(store));

    const replaySink = new FileWalSink(walPath);
    const secondReplayedStore = buildBaseStore().store;
    const sinkReplayResult = await replaySink.replayInto(secondReplayedStore);
    expect(sinkReplayResult.replayedCount).toBe(6);
    expect(sinkReplayResult.skippedCorruptLines).toBe(1);
    expect(snapshotDocument(secondReplayedStore)).toEqual(
      snapshotDocument(store),
    );
    await replaySink.dispose();
  });

  it('supports missing files, blank/corrupt lines, truncate, close flush, and ignores appends after close', async () => {
    const dir = await makeTempDir();
    const walPath = join(dir, 'wal.jsonl');

    const beforeCreate = await readWalRecords(walPath);
    expect(beforeCreate).toEqual({ records: [], skippedCorruptLines: 0 });

    const sink = new FileWalSink(walPath, { debounceMs: 5 });
    sink.append(makeMinimalWalRecord(0));
    const closed = sink.close();
    expect(sink.pendingCount).toBe(0);
    sink.append(makeMinimalWalRecord(1));
    expect(sink.pendingCount).toBe(0);
    await closed;

    const stored = await readWalRecords(walPath);
    expect(stored.records).toHaveLength(1);
    expect(stored.skippedCorruptLines).toBe(0);

    await appendFile(
      walPath,
      '\nnot-json\n{"seq":1}\n{"seq":2,"type":"bogus","forwardSteps":[]}\n',
      'utf8',
    );
    const mixed = await readWalRecords(walPath);
    expect(mixed.records).toHaveLength(1);
    expect(mixed.skippedCorruptLines).toBe(3);

    const truncateSink = new FileWalSink(walPath);
    truncateSink.append(makeMinimalWalRecord(3));
    expect(truncateSink.pendingCount).toBe(1);
    await truncateSink.truncate();
    expect(truncateSink.pendingCount).toBe(0);
    expect(existsSync(walPath)).toBe(false);
    await truncateSink.dispose();
  });

  it('reports write errors via onError and keeps the flush chain usable afterward', async () => {
    const dir = await makeTempDir();
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'not a directory', 'utf8');
    const badWalPath = join(blocker, 'nested', 'wal.jsonl');

    const errors: unknown[] = [];
    const sink = new FileWalSink(badWalPath, {
      onError: (error) => {
        errors.push(error);
      },
    });
    sink.append(makeMinimalWalRecord(0));
    await expect(sink.flush()).rejects.toBeDefined();
    expect(errors).toHaveLength(1);

    await rm(blocker, { force: true });
    await mkdir(join(dir, 'blocker'), { recursive: true });

    sink.append(makeMinimalWalRecord(1));
    await expect(sink.flush()).resolves.toBeUndefined();
    const recovered = await readWalRecords(badWalPath);
    expect(recovered.records).toHaveLength(1);
    expect(recovered.records[0]?.seq).toBe(1);
    await sink.dispose();
  });
});
