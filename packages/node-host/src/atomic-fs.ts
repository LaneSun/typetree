import { randomBytes } from 'node:crypto';
import type { FSWatcher } from 'node:fs';
import {
  watch as fsWatch,
  statSync,
} from 'node:fs';
import {
  lstat,
  open,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  unlink,
} from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  resolve,
} from 'node:path';
import type { Disposer } from '@typetree/kernel';

export type AtomicChunk = string | Uint8Array;

export interface WriteAtomicOptions {
  readonly encoding?: BufferEncoding;
  readonly mode?: number;
  readonly fsyncDir?: boolean;
}

export interface WriteAtomicResult {
  readonly targetPath: string;
  readonly bytesWritten: number;
  readonly mode: number;
  readonly resolvedSymlink: boolean;
}

export interface FileFingerprint {
  readonly exists: boolean;
  readonly mtimeMs: number;
  readonly size: number;
  readonly ino: number;
}

export interface FileFingerprintEvent {
  readonly path: string;
  readonly previous: FileFingerprint;
  readonly current: FileFingerprint;
}

export interface WatchFileOptions {
  readonly debounceMs?: number;
  readonly pollIntervalMs?: number;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

interface ResolvedTarget {
  readonly targetPath: string;
  readonly targetMode: number;
  readonly resolvedSymlink: boolean;
}

async function resolveDanglingSymlinkTarget(linkPath: string): Promise<string> {
  let current = resolve(linkPath);
  for (let hops = 0; hops < 40; hops++) {
    let linkTarget: string;
    try {
      linkTarget = await readlink(current);
    } catch (error) {
      const code = getErrorCode(error);
      if (code === 'ENOENT' || code === 'EINVAL') return current;
      throw error;
    }
    current = isAbsolute(linkTarget)
      ? resolve(linkTarget)
      : resolve(dirname(current), linkTarget);
    try {
      const nextStat = await lstat(current);
      if (!nextStat.isSymbolicLink()) return current;
    } catch (error) {
      if (getErrorCode(error) === 'ENOENT') return current;
      throw error;
    }
  }
  throw new Error(`Too many symbolic links while resolving ${linkPath}`);
}

async function resolveWriteTarget(
  filePath: string,
  options: WriteAtomicOptions | undefined,
): Promise<ResolvedTarget> {
  let st;
  try {
    st = await lstat(filePath);
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return {
        targetPath: resolve(filePath),
        targetMode: options?.mode ?? 0o644,
        resolvedSymlink: false,
      };
    }
    throw error;
  }

  if (st.isSymbolicLink()) {
    let realTarget: string | undefined;
    try {
      realTarget = await realpath(filePath);
    } catch (error) {
      if (getErrorCode(error) !== 'ENOENT') throw error;
    }

    if (realTarget !== undefined) {
      try {
        const targetStat = await stat(realTarget);
        const existingMode = targetStat.mode & 0o7777;
        return {
          targetPath: realTarget,
          targetMode: options?.mode ?? existingMode,
          resolvedSymlink: true,
        };
      } catch (error) {
        if (getErrorCode(error) !== 'ENOENT') throw error;
      }
    }

    const danglingTarget = await resolveDanglingSymlinkTarget(filePath);
    return {
      targetPath: danglingTarget,
      targetMode: options?.mode ?? 0o644,
      resolvedSymlink: true,
    };
  }

  const existingMode = st.mode & 0o7777;
  return {
    targetPath: resolve(filePath),
    targetMode: options?.mode ?? existingMode,
    resolvedSymlink: false,
  };
}

async function copyOverwrite(
  tmpPath: string,
  targetPath: string,
  targetMode: number,
): Promise<void> {
  const data = await readFile(tmpPath);
  const fh = await open(targetPath, 'w', targetMode);
  let closed = false;
  try {
    let offset = 0;
    while (offset < data.byteLength) {
      const { bytesWritten } = await fh.write(
        data,
        offset,
        data.byteLength - offset,
        null,
      );
      if (bytesWritten <= 0) throw new Error('Failed to copy temporary file');
      offset += bytesWritten;
    }
    await fh.chmod(targetMode).catch(() => {});
    await fh.sync();
    await fh.close();
    closed = true;
  } finally {
    if (!closed) await fh.close().catch(() => {});
  }
}

async function renameWithFallback(
  tmpPath: string,
  targetPath: string,
  targetMode: number,
): Promise<void> {
  const retryDelays = [15, 40, 80];
  let lastError: unknown;

  try {
    await rename(tmpPath, targetPath);
    return;
  } catch (error) {
    const code = getErrorCode(error);
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
      throw error;
    }
    lastError = error;
  }

  for (const delay of retryDelays) {
    await sleep(delay);
    try {
      await rename(tmpPath, targetPath);
      return;
    } catch (error) {
      const code = getErrorCode(error);
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
        throw error;
      }
      lastError = error;
    }
  }

  if (process.platform === 'win32') {
    await copyOverwrite(tmpPath, targetPath, targetMode);
    await unlink(tmpPath).catch(() => {});
    return;
  }

  throw lastError instanceof Error ? lastError : new Error('Atomic rename failed');
}

export async function writeFileAtomic(
  filePath: string,
  chunks: Iterable<AtomicChunk> | AsyncIterable<AtomicChunk> | AtomicChunk,
  options?: WriteAtomicOptions,
): Promise<WriteAtomicResult> {
  const { targetPath, targetMode, resolvedSymlink } = await resolveWriteTarget(
    filePath,
    options,
  );
  const targetDir = dirname(targetPath);
  const tmpPath = join(
    targetDir,
    `.${basename(targetPath)}.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const encoding = options?.encoding ?? 'utf8';
  const iterable: Iterable<AtomicChunk> | AsyncIterable<AtomicChunk> =
    typeof chunks === 'string' || chunks instanceof Uint8Array
      ? [chunks]
      : chunks;

  let fh: FileHandle | undefined;
  let bytesWritten = 0;
  let renamed = false;

  try {
    fh = await open(tmpPath, 'wx', targetMode);
    for await (const chunk of iterable) {
      const buf: Uint8Array =
        typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk;
      let offset = 0;
      while (offset < buf.byteLength) {
        const { bytesWritten: written } = await fh.write(
          buf,
          offset,
          buf.byteLength - offset,
          null,
        );
        if (written <= 0) throw new Error('Failed to write temporary file');
        offset += written;
        bytesWritten += written;
      }
    }
    await fh.chmod(targetMode);
    await fh.sync();
    await fh.close();
    fh = undefined;

    await renameWithFallback(tmpPath, targetPath, targetMode);
    renamed = true;
  } catch (error) {
    if (fh !== undefined) {
      await fh.close().catch(() => {});
    }
    if (!renamed) {
      await unlink(tmpPath).catch(() => {});
    }
    throw error;
  }

  if (options?.fsyncDir !== false && process.platform !== 'win32') {
    let dirFh: FileHandle | undefined;
    try {
      dirFh = await open(targetDir, 'r');
      await dirFh.sync().catch(() => {});
    } catch {
      // Best-effort directory fsync.
    } finally {
      if (dirFh !== undefined) {
        await dirFh.close().catch(() => {});
      }
    }
  }

  return {
    targetPath,
    bytesWritten,
    mode: targetMode,
    resolvedSymlink,
  };
}

export async function readFileBytes(filePath: string): Promise<Uint8Array> {
  const buf = await readFile(filePath);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export async function statFileFingerprint(
  filePath: string,
): Promise<FileFingerprint> {
  try {
    const st = await stat(filePath);
    return {
      exists: true,
      mtimeMs: st.mtimeMs,
      size: st.size,
      ino: st.ino,
    };
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return { exists: false, mtimeMs: 0, size: 0, ino: 0 };
    }
    throw error;
  }
}

function readFingerprintSync(filePath: string): FileFingerprint {
  try {
    const st = statSync(filePath);
    return {
      exists: true,
      mtimeMs: st.mtimeMs,
      size: st.size,
      ino: st.ino,
    };
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return { exists: false, mtimeMs: 0, size: 0, ino: 0 };
    }
    throw error;
  }
}

function sameFingerprint(a: FileFingerprint, b: FileFingerprint): boolean {
  return (
    a.exists === b.exists &&
    a.mtimeMs === b.mtimeMs &&
    a.size === b.size &&
    a.ino === b.ino
  );
}

export function watchFileFingerprint(
  filePath: string,
  onChange: (event: FileFingerprintEvent) => void,
  options?: WatchFileOptions,
): Disposer {
  const resolvedPath = resolve(filePath);
  const watchDir = dirname(resolvedPath);
  const targetName = basename(resolvedPath);
  const debounceMs = options?.debounceMs ?? 50;
  const pollIntervalMs = options?.pollIntervalMs ?? 0;

  let last = readFingerprintSync(resolvedPath);
  let disposed = false;
  let checkSeq = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let watcher: FSWatcher | undefined;

  const runCheck = (): void => {
    if (disposed) return;
    const seq = ++checkSeq;
    void statFileFingerprint(resolvedPath)
      .then((current) => {
        if (disposed || seq !== checkSeq) return;
        if (sameFingerprint(last, current)) return;
        const previous = last;
        last = current;
        if (!disposed) {
          onChange({ path: resolvedPath, previous, current });
        }
      })
      .catch(() => {});
  };

  const scheduleCheck = (): void => {
    if (disposed) return;
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      runCheck();
    }, debounceMs);
  };

  try {
    watcher = fsWatch(
      watchDir,
      { persistent: false },
      (_eventType, filename) => {
        if (disposed) return;
        if (filename === null || filename === targetName) {
          scheduleCheck();
        }
      },
    );
    watcher.on('error', () => {});
  } catch {
    watcher = undefined;
  }

  if (pollIntervalMs > 0) {
    pollTimer = setInterval(() => {
      if (!disposed) runCheck();
    }, pollIntervalMs);
    const maybeUnref = pollTimer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === 'function') maybeUnref.unref();
  }

  let disposeCalled = false;
  return (): void => {
    if (disposeCalled) return;
    disposeCalled = true;
    disposed = true;
    checkSeq++;
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    if (watcher !== undefined) {
      try {
        watcher.close();
      } catch {
        // Ignore watcher close failures during disposal.
      }
      watcher = undefined;
    }
  };
}
