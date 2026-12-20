const rt = globalThis.__TYPETREE_RUNTIME__?.uiShell ?? {};
export default rt;
export const {
  createOverlayPortalManager,
  openComboboxPopover,
  openColorPickerPopover,
  openDateTimePickerPopover,
  createNumberScrubberControl,
  renderIconSvg,
  parseCssColor,
  formatColor,
  parseIsoDateTime,
  formatIsoDateTime,
} = rt;
