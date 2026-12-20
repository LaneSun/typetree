import { TtBadgeElement } from './tt-badge.js';
import { TtButtonElement } from './tt-button.js';
import { TtChipElement } from './tt-chip.js';
import { TtIconElement } from './tt-icon.js';
import { TtInputElement } from './tt-input.js';
import { TtPopoverElement } from './tt-popover.js';
import { TtSelectElement } from './tt-select.js';

export { TtBadgeElement } from './tt-badge.js';
export { TtButtonElement } from './tt-button.js';
export type { TtButtonSize, TtButtonVariant } from './tt-button.js';
export { TtChipElement } from './tt-chip.js';
export { TtIconElement } from './tt-icon.js';
export { TtInputElement } from './tt-input.js';
export { TtPopoverElement, computePopoverPosition } from './tt-popover.js';
export type { PopoverPlacement, PopoverPositionResult } from './tt-popover.js';
export { TtSelectElement } from './tt-select.js';
export type { TtSelectOption } from './tt-select.js';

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
] as const;

export function registerAllElements(registry?: CustomElementRegistry): void {
  const target =
    registry ?? (typeof customElements !== 'undefined' ? customElements : undefined);
  if (target === undefined) return;
  for (const [tag, ctor] of ELEMENT_TAG_MAP) {
    if (!target.get(tag)) target.define(tag, ctor);
  }
}
