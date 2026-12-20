export type ProfilePhase = 'mount' | 'dispose' | 'recompose' | 'dispatch';

export interface PluginProfiler {
  onPhase(pluginId: string, phase: ProfilePhase, ms: number, meta?: Record<string, unknown>): void;
}

export function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
