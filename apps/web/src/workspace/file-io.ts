export interface PickedFile {
  readonly name: string;
  readonly text: string;
  readonly bytes: Uint8Array;
  readonly handle?: FileSystemFileHandle;
}

interface FilePickerAcceptType {
  readonly description?: string;
  readonly accept: Readonly<Record<string, readonly string[]>>;
}

interface OpenFilePickerOptions {
  readonly multiple?: boolean;
  readonly excludeAcceptAllOption?: boolean;
  readonly types?: readonly FilePickerAcceptType[];
}

interface SaveFilePickerOptions {
  readonly suggestedName?: string;
  readonly excludeAcceptAllOption?: boolean;
  readonly types?: readonly FilePickerAcceptType[];
}

interface PermissionCapableFileHandle {
  queryPermission?: (descriptor: {
    readonly mode: 'read';
  }) => Promise<PermissionState>;
  requestPermission?: (descriptor: {
    readonly mode: 'read';
  }) => Promise<PermissionState>;
}

interface PickerWindow extends Window {
  showOpenFilePicker?: (
    options?: OpenFilePickerOptions,
  ) => Promise<readonly FileSystemFileHandle[]>;
  showSaveFilePicker?: (
    options?: SaveFilePickerOptions,
  ) => Promise<FileSystemFileHandle>;
}

interface FileSystemItem extends DataTransferItem {
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
}

interface DroppedEntry {
  readonly file: File;
  readonly handlePromise?: Promise<FileSystemHandle | null>;
}

const FILE_INPUT_ACCEPT = '.json,.jsonc,.csv,.tsv,.txt';

export const BINARY_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.tif',
  '.tiff',
  '.avif',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.7z',
  '.rar',
  '.xz',
  '.bz2',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dmg',
  '.msi',
  '.app',
  '.wasm',
  '.class',
  '.pyc',
  '.o',
  '.a',
  '.mp3',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.wav',
  '.flac',
  '.ogg',
  '.webm',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.eot',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.sqlite',
  '.db',
  '.parquet',
  '.arrow',
]);

function extractLowercaseExtension(fileName: string): string {
  const slash = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'));
  const basename = (
    slash >= 0 ? fileName.slice(slash + 1) : fileName
  ).toLowerCase();
  const dot = basename.lastIndexOf('.');
  if (dot < 0) return '';
  if (dot === 0 && basename.indexOf('.', 1) === -1) return '';
  return basename.slice(dot);
}

export function isBinaryFile(fileName: string, bytes: Uint8Array): boolean {
  if (BINARY_FILE_EXTENSIONS.has(extractLowercaseExtension(fileName))) {
    return true;
  }
  const limit = Math.min(bytes.byteLength, 4096);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0x00) return true;
  }
  return false;
}

const PICKER_TYPES: readonly FilePickerAcceptType[] = [
  {
    description: 'JSON, JSONC, CSV, TSV, and text files',
    accept: {
      'application/json': ['.json', '.jsonc'],
      'text/csv': ['.csv'],
      'text/tab-separated-values': ['.tsv'],
      'text/plain': ['.txt'],
    },
  },
];

const SAVE_PICKER_TYPES: readonly FilePickerAcceptType[] = [
  {
    description: 'JSON and JSONC files',
    accept: {
      'application/json': ['.json', '.jsonc'],
    },
  },
  {
    description: 'CSV, TSV, and text files',
    accept: {
      'text/csv': ['.csv'],
      'text/tab-separated-values': ['.tsv'],
      'text/plain': ['.txt'],
    },
  },
];

function inferDownloadMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv')) return 'text/csv;charset=utf-8';
  if (lower.endsWith('.tsv')) return 'text/tab-separated-values;charset=utf-8';
  if (lower.endsWith('.txt')) return 'text/plain;charset=utf-8';
  return 'application/json;charset=utf-8';
}

const utf8Decoder = new TextDecoder('utf-8');

function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = (error as { readonly name?: unknown }).name;
  return name === 'AbortError';
}

function isFileSystemFileHandle(
  handle: FileSystemHandle | null,
): handle is FileSystemFileHandle {
  return handle !== null && handle.kind === 'file';
}

async function readFileToPicked(
  file: File,
  handle?: FileSystemFileHandle,
): Promise<PickedFile> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const text = utf8Decoder.decode(bytes);
  return handle !== undefined
    ? { name: file.name, text, bytes, handle }
    : { name: file.name, text, bytes };
}

function pickFilesWithInputFallback(): Promise<readonly PickedFile[]> {
  if (typeof document === 'undefined') return Promise.resolve([]);

  return new Promise<readonly PickedFile[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = FILE_INPUT_ACCEPT;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '-9999px';
    input.style.opacity = '0';
    input.setAttribute('aria-hidden', 'true');

    let settled = false;
    let focusTimer: number | undefined;

    const cleanup = (): void => {
      if (focusTimer !== undefined) {
        window.clearTimeout(focusTimer);
        focusTimer = undefined;
      }
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel);
      window.removeEventListener('focus', onFocus);
      if (input.parentNode !== null) {
        input.parentNode.removeChild(input);
      }
    };

    const settle = (result: readonly PickedFile[]): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onChange = (): void => {
      const files = input.files;
      if (files === null || files.length === 0) {
        settle([]);
        return;
      }
      const selected: File[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file !== undefined) selected.push(file);
      }
      if (selected.length === 0) {
        settle([]);
        return;
      }
      void Promise.all(selected.map((file) => readFileToPicked(file)))
        .then((picked) => {
          settle(picked);
        })
        .catch(() => {
          settle([]);
        });
    };

    const onCancel = (): void => {
      settle([]);
    };

    const onFocus = (): void => {
      if (settled) return;
      if (focusTimer !== undefined) window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => {
        if (settled) return;
        if (input.files === null || input.files.length === 0) {
          settle([]);
        }
      }, 300);
    };

    input.addEventListener('change', onChange);
    input.addEventListener('cancel', onCancel);
    window.addEventListener('focus', onFocus);
    document.body?.appendChild(input);
    input.click();
  });
}

export async function openFilesWithPicker(): Promise<readonly PickedFile[]> {
  if (typeof window !== 'undefined') {
    const pickerWindow = window as PickerWindow;
    if (typeof pickerWindow.showOpenFilePicker === 'function') {
      try {
        const handles = await pickerWindow.showOpenFilePicker({
          multiple: true,
          excludeAcceptAllOption: false,
          types: PICKER_TYPES,
        });
        const picked: PickedFile[] = [];
        for (const handle of handles) {
          const file = await handle.getFile();
          picked.push(await readFileToPicked(file, handle));
        }
        return picked;
      } catch (error) {
        if (isAbortError(error)) return [];
        // SecurityError and other picker failures fall through to <input>.
      }
    }
  }
  return pickFilesWithInputFallback();
}

export async function openFileWithPicker(): Promise<PickedFile | null> {
  const files = await openFilesWithPicker();
  return files[0] ?? null;
}

export async function readPickedFileFromHandle(
  handle: FileSystemFileHandle,
): Promise<PickedFile | null> {
  try {
    const permissionHandle =
      handle as FileSystemFileHandle & PermissionCapableFileHandle;
    if (typeof permissionHandle.queryPermission === 'function') {
      let state = await permissionHandle.queryPermission({ mode: 'read' });
      if (state === 'prompt') {
        if (typeof permissionHandle.requestPermission !== 'function') {
          return null;
        }
        state = await permissionHandle.requestPermission({ mode: 'read' });
      }
      if (state !== 'granted') return null;
    } else if (typeof permissionHandle.requestPermission === 'function') {
      const state = await permissionHandle.requestPermission({ mode: 'read' });
      if (state !== 'granted') return null;
    }
    const file = await handle.getFile();
    return await readFileToPicked(file, handle);
  } catch {
    return null;
  }
}

async function writeHandle(
  handle: FileSystemFileHandle,
  text: string,
): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
}

export async function saveFileWithPicker(
  text: string,
  opts: {
    readonly suggestedName: string;
    readonly existingHandle?: FileSystemFileHandle;
    readonly forcePicker?: boolean;
  },
): Promise<{
  readonly saved: boolean;
  readonly handle?: FileSystemFileHandle;
  readonly name: string;
}> {
  const existingHandle = opts.existingHandle;
  if (
    opts.forcePicker !== true &&
    existingHandle !== undefined &&
    typeof existingHandle.createWritable === 'function'
  ) {
    try {
      await writeHandle(existingHandle, text);
      return {
        saved: true,
        handle: existingHandle,
        name: existingHandle.name || opts.suggestedName,
      };
    } catch {
      // Fall through to the save picker or download fallback.
    }
  }

  if (typeof window !== 'undefined') {
    const pickerWindow = window as PickerWindow;
    if (typeof pickerWindow.showSaveFilePicker === 'function') {
      try {
        const handle = await pickerWindow.showSaveFilePicker({
          suggestedName: opts.suggestedName,
          excludeAcceptAllOption: false,
          types: SAVE_PICKER_TYPES,
        });
        await writeHandle(handle, text);
        return {
          saved: true,
          handle,
          name: handle.name || opts.suggestedName,
        };
      } catch (error) {
        if (isAbortError(error)) {
          return { saved: false, name: opts.suggestedName };
        }
        // Fall through to download fallback for non-Abort picker failures.
      }
    }
  }

  downloadTextFile(
    opts.suggestedName,
    text,
    inferDownloadMimeType(opts.suggestedName),
  );
  return { saved: true, name: opts.suggestedName };
}

export function downloadTextFile(
  fileName: string,
  content: string,
  mimeType = 'text/plain;charset=utf-8',
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body?.appendChild(anchor);
  anchor.click();
  if (anchor.parentNode !== null) {
    anchor.parentNode.removeChild(anchor);
  }

  const revoke = (): void => {
    URL.revokeObjectURL(url);
  };
  if (typeof window !== 'undefined') {
    window.setTimeout(revoke, 1000);
  } else {
    revoke();
  }
}

function dataTransferHasFiles(dataTransfer: DataTransfer | null): boolean {
  if (dataTransfer === null) return false;
  const types: readonly string[] = dataTransfer.types;
  for (const type of types) {
    if (type === 'Files') return true;
  }
  return false;
}

async function resolveDroppedEntries(
  entries: readonly DroppedEntry[],
): Promise<PickedFile[]> {
  const picked: PickedFile[] = [];
  for (const entry of entries) {
    let handle: FileSystemFileHandle | undefined;
    if (entry.handlePromise !== undefined) {
      try {
        const resolved = await entry.handlePromise;
        if (isFileSystemFileHandle(resolved)) {
          handle = resolved;
        }
      } catch {
        handle = undefined;
      }
    }
    try {
      picked.push(await readFileToPicked(entry.file, handle));
    } catch {
      // Skip unreadable dropped files without rejecting the whole batch.
    }
  }
  return picked;
}

export function attachWindowFileDrop(
  target: HTMLElement | Window,
  onDropFiles: (files: readonly PickedFile[]) => void,
  onDragStateChange?: (dragging: boolean) => void,
): () => void {
  let dragDepth = 0;

  const resetDragState = (): void => {
    if (dragDepth > 0) {
      dragDepth = 0;
      onDragStateChange?.(false);
    } else {
      dragDepth = 0;
    }
  };

  const onDragEnter = (event: Event): void => {
    const dragEvent = event as DragEvent;
    if (!dataTransferHasFiles(dragEvent.dataTransfer)) return;
    event.preventDefault();
    dragDepth += 1;
    if (dragDepth === 1) {
      onDragStateChange?.(true);
    }
  };

  const onDragOver = (event: Event): void => {
    const dragEvent = event as DragEvent;
    if (!dataTransferHasFiles(dragEvent.dataTransfer)) return;
    event.preventDefault();
    if (dragEvent.dataTransfer !== null) {
      dragEvent.dataTransfer.dropEffect = 'copy';
    }
  };

  const onDragLeave = (): void => {
    if (dragDepth <= 0) return;
    dragDepth -= 1;
    if (dragDepth === 0) {
      onDragStateChange?.(false);
    }
  };

  const onBlur = (): void => {
    resetDragState();
  };

  const onDrop = (event: Event): void => {
    const dragEvent = event as DragEvent;
    const dataTransfer = dragEvent.dataTransfer;
    if (dataTransfer === null) {
      resetDragState();
      return;
    }
    if (!dataTransferHasFiles(dataTransfer)) {
      resetDragState();
      return;
    }

    event.preventDefault();
    resetDragState();

    const entries: DroppedEntry[] = [];
    const items: DataTransferItemList | null | undefined = dataTransfer.items;
    if (items !== null && items !== undefined && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const rawItem = items[i];
        if (rawItem === undefined || rawItem.kind !== 'file') continue;
        const file = rawItem.getAsFile();
        if (file === null) continue;
        const item = rawItem as FileSystemItem;
        let handlePromise: Promise<FileSystemHandle | null> | undefined;
        if (typeof item.getAsFileSystemHandle === 'function') {
          try {
            handlePromise = item.getAsFileSystemHandle();
          } catch {
            handlePromise = undefined;
          }
        }
        entries.push(
          handlePromise !== undefined ? { file, handlePromise } : { file },
        );
      }
    }

    if (entries.length === 0) {
      const files: FileList | null | undefined = dataTransfer.files;
      if (files !== null && files !== undefined) {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          if (file !== undefined) entries.push({ file });
        }
      }
    }

    if (entries.length === 0) return;
    void resolveDroppedEntries(entries).then((files) => {
      if (files.length > 0) {
        onDropFiles(files);
      }
    });
  };

  target.addEventListener('dragenter', onDragEnter);
  target.addEventListener('dragover', onDragOver);
  target.addEventListener('dragleave', onDragLeave);
  target.addEventListener('drop', onDrop);
  target.addEventListener('blur', onBlur);

  return () => {
    target.removeEventListener('dragenter', onDragEnter);
    target.removeEventListener('dragover', onDragOver);
    target.removeEventListener('dragleave', onDragLeave);
    target.removeEventListener('drop', onDrop);
    target.removeEventListener('blur', onBlur);
    resetDragState();
  };
}
