export interface WorkbenchPreset {
  readonly id: string;
  readonly label: string;
  readonly labelZh: string;
  readonly fileName: string;
  readonly formatLabel: string;
  readonly schemaUri: string | null;
  readonly getSource: () => string;
  readonly isStressTest?: boolean;
}

export const WORKBENCH_PRESETS: readonly WorkbenchPreset[] = Object.freeze([]);

export function getWorkbenchPresetById(_id: string): WorkbenchPreset | undefined {
  return undefined;
}
