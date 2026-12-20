import { TtBadgeElement } from './tt-badge.js';
import { TtButtonElement } from './tt-button.js';
import { TtChipElement } from './tt-chip.js';
import { TtCodeEditorElement } from './tt-code-editor.js';
import { TtColorPickerElement } from './tt-color-picker.js';
import { TtComboboxElement } from './tt-combobox.js';
import { TtDateTimePickerElement } from './tt-datetime-picker.js';
import { TtIconElement } from './tt-icon.js';
import { TtInputElement } from './tt-input.js';
import { TtNumberInputElement } from './tt-number-input.js';
import { TtPopoverElement } from './tt-popover.js';
import { TtSelectElement } from './tt-select.js';
import { TtSegmentedElement, TtToggleElement } from './tt-toggle.js';

export { TtBadgeElement } from './tt-badge.js';
export { TtButtonElement } from './tt-button.js';
export type { TtButtonSize, TtButtonVariant } from './tt-button.js';
export { TtChipElement } from './tt-chip.js';
export { TtCodeEditorElement } from './tt-code-editor.js';
export { TtColorPickerElement } from './tt-color-picker.js';
export {
  TtComboboxElement,
  openComboboxPopover,
  type ComboboxPopoverOptions,
} from './tt-combobox.js';
export { TtDateTimePickerElement } from './tt-datetime-picker.js';
export { TtIconElement } from './tt-icon.js';
export { TtInputElement } from './tt-input.js';
export {
  TtNumberInputElement,
  createNumberScrubberControl,
  stepNumberString,
  type NumberScrubberHandle,
  type NumberScrubberOptions,
} from './tt-number-input.js';
export { TtPopoverElement, computePopoverPosition } from './tt-popover.js';
export type { PopoverPlacement, PopoverPositionResult } from './tt-popover.js';
export { TtSelectElement } from './tt-select.js';
export type { TtSelectOption } from './tt-select.js';
export {
  TtToggleElement,
  TtSegmentedElement,
  type TtSegmentedOption,
} from './tt-toggle.js';

export const ELEMENT_TAG_MAP: readonly (readonly [
  tagName: string,
  constructor: CustomElementConstructor,
])[] = [
  ['tt-icon', TtIconElement],
  ['tt-button', TtButtonElement],
  ['tt-input', TtInputElement],
  ['tt-select', TtSelectElement],
  ['tt-badge', TtBadgeElement],
  ['tt-chip', TtChipElement],
  ['tt-popover', TtPopoverElement],
  ['tt-combobox', TtComboboxElement],
  ['tt-toggle', TtToggleElement],
  ['tt-segmented', TtSegmentedElement],
  ['tt-number-input', TtNumberInputElement],
  ['tt-color-picker', TtColorPickerElement],
  ['tt-datetime-picker', TtDateTimePickerElement],
  ['tt-code-editor', TtCodeEditorElement],
] as const;

export function registerAllElements(registry?: CustomElementRegistry): void {
  const target =
    registry ?? (typeof customElements !== 'undefined' ? customElements : undefined);
  if (target === undefined) return;
  for (const [tag, ctor] of ELEMENT_TAG_MAP) {
    if (!target.get(tag)) target.define(tag, ctor);
  }
}
