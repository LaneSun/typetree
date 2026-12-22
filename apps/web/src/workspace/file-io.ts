import {
  extractBasename,
  resolvePlatformHost,
  type PlatformFileFingerprint,
  type PlatformHost,
} from './platform-host.js';

export interface PickedFile {
  readonly name: string;
  readonly text: string;
  readonly bytes: Uint8Array;
  readonly handle?: FileSystemFileHandle;
  readonly filePath?: string;
  readonly diskFingerprint?: PlatformFileFingerprint | null;
}

export interface CodecFilterDescriptor {
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly mimeTypes: readonly string[];
  readonly binary?: boolean;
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

export type DetectedTextEncoding =
  | 'utf-8'
  | 'utf-16le'
  | 'utf-16be'
  | 'utf-32le'
  | 'utf-32be';

export function detectTextBom(bytes: Uint8Array): DetectedTextEncoding | null {
  if (bytes.byteLength >= 4) {
    if (
      bytes[0] === 0xff &&
      bytes[1] === 0xfe &&
      bytes[2] === 0x00 &&
      bytes[3] === 0x00
    ) {
      return 'utf-32le';
    }
    if (
      bytes[0] === 0x00 &&
      bytes[1] === 0x00 &&
      bytes[2] === 0xfe &&
      bytes[3] === 0xff
    ) {
      return 'utf-32be';
    }
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return 'utf-8';
  }
  if (bytes.byteLength >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  }
  return null;
}

const utf8Decoder = new TextDecoder('utf-8');
const utf16LeDecoder = new TextDecoder('utf-16le');
const utf16BeDecoder = new TextDecoder('utf-16be');
const utf8Encoder = new TextEncoder();

function decodeUtf32CodeUnits(
  bytes: Uint8Array,
  littleEndian: boolean,
): string {
  const start = 4;
  const unitCount = Math.floor((bytes.byteLength - start) / 4);
  let text = '';
  for (let i = 0; i < unitCount; i++) {
    const offset = start + i * 4;
    const codePoint = littleEndian
      ? (bytes[offset]! |
          (bytes[offset + 1]! << 8) |
          (bytes[offset + 2]! << 16) |
          (bytes[offset + 3]! << 24)) >>>
        0
      : ((bytes[offset]! << 24) |
          (bytes[offset + 1]! << 16) |
          (bytes[offset + 2]! << 8) |
          bytes[offset + 3]!) >>>
        0;
    if (codePoint <= 0x10ffff) {
      text += String.fromCodePoint(codePoint);
    } else {
      text += '\ufffd';
    }
  }
  return text;
}

export function decodeTextBytesWithBom(bytes: Uint8Array): {
  readonly text: string;
  readonly encoding: DetectedTextEncoding;
  readonly utf8Bytes: Uint8Array;
} {
  const bom = detectTextBom(bytes);
  if (bom === 'utf-8' || bom === null) {
    return {
      text: utf8Decoder.decode(bytes),
      encoding: 'utf-8',
      utf8Bytes: bytes,
    };
  }
  if (bom === 'utf-16le') {
    const text = utf16LeDecoder.decode(bytes.subarray(2));
    return { text, encoding: bom, utf8Bytes: utf8Encoder.encode(text) };
  }
  if (bom === 'utf-16be') {
    const text = utf16BeDecoder.decode(bytes.subarray(2));
    return { text, encoding: bom, utf8Bytes: utf8Encoder.encode(text) };
  }
  if (bom === 'utf-32le') {
    const text = decodeUtf32CodeUnits(bytes, true);
    return { text, encoding: bom, utf8Bytes: utf8Encoder.encode(text) };
  }
  const text = decodeUtf32CodeUnits(bytes, false);
  return { text, encoding: bom, utf8Bytes: utf8Encoder.encode(text) };
}

export function isBinaryFile(
  fileName: string,
  bytes: Uint8Array,
  binaryCodecExtensions?: ReadonlySet<string>,
): boolean {
  const extension = extractLowercaseExtension(fileName);
  if (
    extension.length > 0 &&
    (binaryCodecExtensions?.has(extension) === true ||
      binaryCodecExtensions?.has(stripLeadingDot(extension)) === true)
  ) {
    return false;
  }
  if (detectTextBom(bytes) !== null) {
    return false;
  }
  if (BINARY_FILE_EXTENSIONS.has(extension)) {
    return true;
  }
  const limit = Math.min(bytes.byteLength, 4096);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0x00) return true;
  }
  return false;
}

const DEFAULT_CODEC_FILTER_DESCRIPTORS: readonly CodecFilterDescriptor[] = [];

function normalizeCodecExtension(extension: string): string {
  const trimmed = extension.trim().toLowerCase();
  if (trimmed.length === 0) return '';
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

function stripLeadingDot(extension: string): string {
  return extension.startsWith('.') ? extension.slice(1) : extension;
}

function buildBinaryCodecExtensionSet(
  codecs: readonly CodecFilterDescriptor[],
): ReadonlySet<string> {
  const extensions = new Set<string>();
  for (const codec of codecs) {
    if (codec.binary !== true) continue;
    for (const raw of codec.extensions) {
      const ext = normalizeCodecExtension(raw);
      if (ext.length > 0) extensions.add(ext);
    }
  }
  return extensions;
}

export function buildFileFiltersFromCodecs(
  codecs: readonly CodecFilterDescriptor[],
  locale?: string,
): {
  readonly inputAccept: string;
  readonly pickerTypes: readonly FilePickerAcceptType[];
  readonly desktopOpenFilters: readonly {
    readonly name: string;
    readonly extensions: readonly string[];
  }[];
  readonly desktopSaveFilters: readonly {
    readonly name: string;
    readonly extensions: readonly string[];
  }[];
  readonly supportedExtensions: readonly string[];
  resolveMimeType(fileName: string): string;
} {
  const isEn = (locale ?? 'zh-CN').toLowerCase().startsWith('en');
  const supportedLabel = isEn ? 'Supported Files' : '支持的文件';
  const allFilesLabel = isEn ? 'All Files' : '所有文件';

  interface NormalizedCodec {
    readonly codec: CodecFilterDescriptor;
    readonly extensions: readonly string[];
    readonly explicitMime: string | null;
    readonly pickerMime: string;
  }

  const supportedExtensions: string[] = [];
  const seenSupported = new Set<string>();
  const normalizedCodecs: NormalizedCodec[] = [];

  for (const codec of codecs) {
    const extensions: string[] = [];
    const seenWithin = new Set<string>();
    for (const raw of codec.extensions ?? []) {
      const ext = normalizeCodecExtension(raw);
      if (ext.length === 0 || seenWithin.has(ext)) continue;
      seenWithin.add(ext);
      extensions.push(ext);
      if (!seenSupported.has(ext)) {
        seenSupported.add(ext);
        supportedExtensions.push(ext);
      }
    }
    const firstMime = codec.mimeTypes?.[0];
    const explicitMime =
      typeof firstMime === 'string' && firstMime.trim().length > 0
        ? firstMime.trim()
        : null;
    normalizedCodecs.push({
      codec,
      extensions,
      explicitMime,
      pickerMime: explicitMime ?? 'application/octet-stream',
    });
  }

  const pickerTypes: FilePickerAcceptType[] = [];
  const combinedAccept: Record<string, string[]> = {};
  for (const item of normalizedCodecs) {
    if (item.extensions.length === 0) continue;
    pickerTypes.push({
      description:
        item.codec.name.length > 0 ? item.codec.name : item.codec.id,
      accept: { [item.pickerMime]: [...item.extensions] },
    });
    const existing = combinedAccept[item.pickerMime];
    if (existing === undefined) {
      combinedAccept[item.pickerMime] = [...item.extensions];
    } else {
      for (const ext of item.extensions) {
        if (!existing.includes(ext)) existing.push(ext);
      }
    }
  }
  if (Object.keys(combinedAccept).length > 0) {
    pickerTypes.unshift({
      description: supportedLabel,
      accept: combinedAccept,
    });
  }

  const desktopOpenFilters: Array<{
    readonly name: string;
    readonly extensions: readonly string[];
  }> = [];
  if (supportedExtensions.length > 0) {
    desktopOpenFilters.push({
      name: supportedLabel,
      extensions: supportedExtensions.map(stripLeadingDot),
    });
  }
  for (const item of normalizedCodecs) {
    if (item.extensions.length === 0) continue;
    desktopOpenFilters.push({
      name: item.codec.name.length > 0 ? item.codec.name : item.codec.id,
      extensions: item.extensions.map(stripLeadingDot),
    });
  }
  desktopOpenFilters.push({ name: allFilesLabel, extensions: ['*'] });

  const desktopSaveFilters: Array<{
    readonly name: string;
    readonly extensions: readonly string[];
  }> = [];
  for (const item of normalizedCodecs) {
    if (item.extensions.length === 0) continue;
    desktopSaveFilters.push({
      name: item.codec.name.length > 0 ? item.codec.name : item.codec.id,
      extensions: item.extensions.map(stripLeadingDot),
    });
  }
  desktopSaveFilters.push({ name: allFilesLabel, extensions: ['*'] });

  const inputAccept = supportedExtensions.join(',');

  return {
    inputAccept,
    pickerTypes,
    desktopOpenFilters,
    desktopSaveFilters,
    supportedExtensions,
    resolveMimeType(fileName: string): string {
      const extension = extractLowercaseExtension(fileName);
      for (const item of normalizedCodecs) {
        if (!item.extensions.includes(extension)) continue;
        if (item.explicitMime !== null) return item.explicitMime;
        return item.codec.binary === true
          ? 'application/octet-stream'
          : 'text/plain;charset=utf-8';
      }
      if (BINARY_FILE_EXTENSIONS.has(extension)) {
        return 'application/octet-stream';
      }
      return 'text/plain;charset=utf-8';
    },
  };
}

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

function decodePickedBytes(
  name: string,
  rawBytes: Uint8Array,
  binaryCodecExtensions?: ReadonlySet<string>,
): { readonly text: string; readonly bytes: Uint8Array } {
  if (isBinaryFile(name, rawBytes, binaryCodecExtensions)) {
    return { text: utf8Decoder.decode(rawBytes), bytes: rawBytes };
  }
  const decoded = decodeTextBytesWithBom(rawBytes);
  return { text: decoded.text, bytes: decoded.utf8Bytes };
}

async function readFileToPicked(
  file: File,
  handle?: FileSystemFileHandle,
  binaryCodecExtensions?: ReadonlySet<string>,
): Promise<PickedFile> {
  const buffer = await file.arrayBuffer();
  const rawBytes = new Uint8Array(buffer);
  const { text, bytes } = decodePickedBytes(
    file.name,
    rawBytes,
    binaryCodecExtensions,
  );
  return handle !== undefined
    ? { name: file.name, text, bytes, handle }
    : { name: file.name, text, bytes };
}

export async function openFilesFromHostPaths(
  host: PlatformHost,
  filePaths: readonly string[],
  binaryCodecExtensions?: ReadonlySet<string>,
  onError?: (filePath: string, error: unknown) => void,
): Promise<readonly PickedFile[]> {
  const picked: PickedFile[] = [];
  for (const filePath of filePaths) {
    try {
      const rawBytes = await host.fs.readFile(filePath);
      let diskFingerprint: PlatformFileFingerprint | null = null;
      try {
        diskFingerprint = await host.fs.statFingerprint(filePath);
      } catch {
        diskFingerprint = null;
      }
      const name = extractBasename(filePath);
      const { text, bytes } = decodePickedBytes(
        name,
        rawBytes,
        binaryCodecExtensions,
      );
      picked.push({
        name,
        text,
        bytes,
        filePath,
        diskFingerprint,
      });
    } catch (error) {
      onError?.(filePath, error);
    }
  }
  return picked;
}

function pickFilesWithInputFallback(
  inputAccept: string,
  binaryCodecExtensions?: ReadonlySet<string>,
): Promise<readonly PickedFile[]> {
  if (typeof document === 'undefined') return Promise.resolve([]);

  return new Promise<readonly PickedFile[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = inputAccept;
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
      void Promise.all(
        selected.map((file) =>
          readFileToPicked(file, undefined, binaryCodecExtensions),
        ),
      )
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

export interface OpenFilesWithPickerOptions {
  readonly codecs?: readonly CodecFilterDescriptor[];
  readonly locale?: string;
}

export async function openFilesWithPicker(
  host?: PlatformHost,
  options?: OpenFilesWithPickerOptions,
): Promise<readonly PickedFile[]> {
  const effectiveHost = host ?? resolvePlatformHost();
  const codecs = options?.codecs ?? DEFAULT_CODEC_FILTER_DESCRIPTORS;
  const filters = buildFileFiltersFromCodecs(codecs, options?.locale);
  const binaryCodecExtensions = buildBinaryCodecExtensionSet(codecs);
  if (effectiveHost.isDesktop) {
    try {
      const paths = await effectiveHost.fs.openDialog({
        multiple: true,
        filters: filters.desktopOpenFilters,
      });
      return await openFilesFromHostPaths(
        effectiveHost,
        paths,
        binaryCodecExtensions,
      );
    } catch {
      return [];
    }
  }
  if (typeof window !== 'undefined') {
    const pickerWindow = window as PickerWindow;
    if (typeof pickerWindow.showOpenFilePicker === 'function') {
      try {
        const handles = await pickerWindow.showOpenFilePicker({
          multiple: true,
          excludeAcceptAllOption: false,
          types: filters.pickerTypes,
        });
        const picked: PickedFile[] = [];
        for (const handle of handles) {
          const file = await handle.getFile();
          picked.push(await readFileToPicked(file, handle, binaryCodecExtensions));
        }
        return picked;
      } catch (error) {
        if (isAbortError(error)) return [];
        // SecurityError and other picker failures fall through to <input>.
      }
    }
  }
  return pickFilesWithInputFallback(
    filters.inputAccept,
    binaryCodecExtensions,
  );
}

export async function openFileWithPicker(
  host?: PlatformHost,
  options?: OpenFilesWithPickerOptions,
): Promise<PickedFile | null> {
  const files = await openFilesWithPicker(host, options);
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
  bytes: Uint8Array,
): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(bytes);
  await writable.close();
}

export interface SaveFileWithPickerOptions {
  readonly suggestedName: string;
  readonly existingHandle?: FileSystemFileHandle;
  readonly forcePicker?: boolean;
  readonly existingPath?: string;
  readonly host?: PlatformHost;
  readonly bytes?: Uint8Array;
  readonly codecs?: readonly CodecFilterDescriptor[];
  readonly mimeType?: string;
  readonly locale?: string;
}

function resolveSavePayloadBytes(
  content: string | Uint8Array,
  explicitBytes: Uint8Array | undefined,
): Uint8Array {
  if (content instanceof Uint8Array) return content;
  return explicitBytes ?? utf8Encoder.encode(content);
}

export async function saveFileWithPicker(
  textOrBytes: string | Uint8Array,
  opts: SaveFileWithPickerOptions,
): Promise<{
  readonly saved: boolean;
  readonly handle?: FileSystemFileHandle;
  readonly name: string;
  readonly filePath?: string;
  readonly diskFingerprint?: PlatformFileFingerprint | null;
}> {
  const effectiveHost = opts.host ?? resolvePlatformHost();
  const codecs = opts.codecs ?? DEFAULT_CODEC_FILTER_DESCRIPTORS;
  const filters = buildFileFiltersFromCodecs(codecs, opts.locale);
  const payloadBytes = resolveSavePayloadBytes(textOrBytes, opts.bytes);
  if (effectiveHost.isDesktop) {
    let targetPath: string | null;
    if (
      opts.forcePicker !== true &&
      opts.existingPath !== undefined &&
      opts.existingPath.length > 0
    ) {
      targetPath = opts.existingPath;
    } else {
      targetPath = await effectiveHost.fs.saveDialog({
        defaultPath: opts.existingPath ?? opts.suggestedName,
        filters: filters.desktopSaveFilters,
      });
    }
    if (targetPath === null || targetPath.length === 0) {
      return { saved: false, name: opts.suggestedName };
    }
    await effectiveHost.fs.writeFile(targetPath, payloadBytes);
    let diskFingerprint: PlatformFileFingerprint | null = null;
    try {
      diskFingerprint = await effectiveHost.fs.statFingerprint(targetPath);
    } catch {
      diskFingerprint = null;
    }
    return {
      saved: true,
      name: extractBasename(targetPath),
      filePath: targetPath,
      diskFingerprint,
    };
  }
  const existingHandle = opts.existingHandle;
  if (
    opts.forcePicker !== true &&
    existingHandle !== undefined &&
    typeof existingHandle.createWritable === 'function'
  ) {
    try {
      await writeHandle(existingHandle, payloadBytes);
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
          types: filters.pickerTypes,
        });
        await writeHandle(handle, payloadBytes);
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

  downloadBytesFile(
    opts.suggestedName,
    payloadBytes,
    opts.mimeType ?? filters.resolveMimeType(opts.suggestedName),
  );
  return { saved: true, name: opts.suggestedName };
}

export function downloadBytesFile(
  fileName: string,
  content: Uint8Array,
  mimeType = 'application/octet-stream',
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }

  const blob = new Blob([content as unknown as BlobPart], { type: mimeType });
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
  const types: readonly string[] | undefined = dataTransfer.types;
  if (types !== undefined && types !== null) {
    for (let i = 0; i < types.length; i++) {
      const type = types[i];
      if (type === 'Files' || type === 'application/x-moz-file') {
        return true;
      }
    }
  }
  const files: FileList | null | undefined = dataTransfer.files;
  return files !== null && files !== undefined && files.length > 0;
}

function isDroppedDirectoryItem(item: FileSystemItem): boolean {
  if (typeof item.webkitGetAsEntry !== 'function') return false;
  try {
    return item.webkitGetAsEntry()?.isDirectory === true;
  } catch {
    return false;
  }
}

async function resolveDroppedEntries(
  entries: readonly DroppedEntry[],
  host: PlatformHost,
): Promise<PickedFile[]> {
  const picked: PickedFile[] = [];
  for (const entry of entries) {
    let handle: FileSystemFileHandle | undefined;
    if (entry.handlePromise !== undefined) {
      try {
        const resolved = await entry.handlePromise;
        if (resolved !== null && resolved.kind === 'directory') {
          continue;
        }
        if (isFileSystemFileHandle(resolved)) {
          handle = resolved;
        }
      } catch {
        handle = undefined;
      }
    }
    let base: PickedFile;
    try {
      base = await readFileToPicked(entry.file, handle);
    } catch {
      // Skip unreadable dropped files without rejecting the whole batch.
      continue;
    }
    let filePath: string | null = null;
    try {
      filePath = host.fs.getPathForFile(entry.file);
    } catch {
      filePath = null;
    }
    if (filePath !== null && filePath.length > 0) {
      let diskFingerprint: PlatformFileFingerprint | null = null;
      try {
        diskFingerprint = await host.fs.statFingerprint(filePath);
      } catch {
        diskFingerprint = null;
      }
      picked.push({ ...base, filePath, diskFingerprint });
    } else {
      picked.push(base);
    }
  }
  return picked;
}

export async function readDroppedFileList(
  files: FileList | readonly File[],
  host?: PlatformHost,
): Promise<readonly PickedFile[]> {
  const effectiveHost = host ?? resolvePlatformHost();
  const entries: DroppedEntry[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (file !== undefined) {
      entries.push({ file });
    }
  }
  if (entries.length === 0) return [];
  return resolveDroppedEntries(entries, effectiveHost);
}

export function attachWindowFileDrop(
  target: HTMLElement | Window,
  onDropFiles: (files: readonly PickedFile[]) => void,
  onDragStateChange?: (dragging: boolean) => void,
  host?: PlatformHost,
): () => void {
  const effectiveHost = host ?? resolvePlatformHost();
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
    event.stopPropagation?.();
    dragDepth += 1;
    if (dragDepth === 1) {
      onDragStateChange?.(true);
    }
  };

  const onDragOver = (event: Event): void => {
    const dragEvent = event as DragEvent;
    if (!dataTransferHasFiles(dragEvent.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation?.();
    if (dragEvent.dataTransfer !== null) {
      dragEvent.dataTransfer.dropEffect = 'copy';
    }
    if (dragDepth === 0) {
      dragDepth = 1;
      onDragStateChange?.(true);
    }
  };

  const onDragLeave = (event: Event): void => {
    if (dragDepth <= 0) return;
    const dragEvent = event as DragEvent;
    if (dragEvent.relatedTarget === null) {
      resetDragState();
      return;
    }
    dragDepth -= 1;
    if (dragDepth === 0) {
      onDragStateChange?.(false);
    }
  };

  const onDragEnd = (): void => {
    resetDragState();
  };

  const onBlur = (): void => {
    resetDragState();
  };

  const onKeyDown = (event: Event): void => {
    if (dragDepth <= 0) return;
    if ((event as KeyboardEvent).key === 'Escape') {
      resetDragState();
    }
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
    event.stopPropagation?.();
    resetDragState();

    const entries: DroppedEntry[] = [];
    let sawDirectoryItem = false;
    const items: DataTransferItemList | null | undefined = dataTransfer.items;
    if (items !== null && items !== undefined && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const rawItem = items[i];
        if (rawItem === undefined || rawItem.kind !== 'file') continue;
        const item = rawItem as FileSystemItem;
        if (isDroppedDirectoryItem(item)) {
          sawDirectoryItem = true;
          continue;
        }
        const file = rawItem.getAsFile();
        if (file === null) continue;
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

    if (entries.length === 0 && !sawDirectoryItem) {
      const files: FileList | null | undefined = dataTransfer.files;
      if (files !== null && files !== undefined) {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          if (file !== undefined) entries.push({ file });
        }
      }
    }

    if (entries.length === 0) return;
    void resolveDroppedEntries(entries, effectiveHost).then((files) => {
      if (files.length > 0) {
        onDropFiles(files);
      }
    });
  };

  target.addEventListener('dragenter', onDragEnter, true);
  target.addEventListener('dragover', onDragOver, true);
  target.addEventListener('dragleave', onDragLeave, true);
  target.addEventListener('drop', onDrop, true);
  target.addEventListener('dragend', onDragEnd, true);
  target.addEventListener('blur', onBlur);
  target.addEventListener('keydown', onKeyDown, true);

  return () => {
    target.removeEventListener('dragenter', onDragEnter, true);
    target.removeEventListener('dragover', onDragOver, true);
    target.removeEventListener('dragleave', onDragLeave, true);
    target.removeEventListener('drop', onDrop, true);
    target.removeEventListener('dragend', onDragEnd, true);
    target.removeEventListener('blur', onBlur);
    target.removeEventListener('keydown', onKeyDown, true);
    resetDragState();
  };
}
