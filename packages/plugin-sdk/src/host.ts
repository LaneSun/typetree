import { createServiceKey } from '@typetree/kernel';

/**
 * Browser-safe host capability contracts exposed to plugins via `api.host`.
 *
 * On the web runtime only the always-available fields (`runtime`, `platform`)
 * are present. Desktop hosts may additionally provide high-privilege `fs`,
 * `proc`, and `net` capabilities.
 */

export interface PluginHostFs {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  stat(path: string): Promise<{
    readonly exists: boolean;
    readonly isFile: boolean;
    readonly isDirectory: boolean;
    readonly size: number;
    readonly mtimeMs: number;
  }>;
  readdir(
    path: string,
  ): Promise<
    readonly {
      readonly name: string;
      readonly isFile: boolean;
      readonly isDirectory: boolean;
    }[]
  >;
  mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
  rm(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): Promise<void>;
}

export interface PluginHostProcExecOptions {
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly stdin?: string;
}

export interface PluginHostProcResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface PluginHostProc {
  exec(
    command: string,
    options?: PluginHostProcExecOptions,
  ): Promise<PluginHostProcResult>;
}

export interface PluginHostNetFetchOptions {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
}

export interface PluginHostNetResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  text(): string;
  json(): unknown;
}

export interface PluginHostNet {
  fetch(
    url: string,
    options?: PluginHostNetFetchOptions,
  ): Promise<PluginHostNetResponse>;
}

export interface PluginHostCapabilities {
  readonly runtime: 'desktop' | 'web';
  readonly platform: string;
  readonly fs?: PluginHostFs;
  readonly proc?: PluginHostProc;
  readonly net?: PluginHostNet;
}

export const PluginHostKey =
  createServiceKey<PluginHostCapabilities>('typetree.host');
