const rt = globalThis.__TYPETREE_RUNTIME__?.core ?? {};
export default rt;
export const {
  DocStore,
  TapeBuilder,
  KeyInternTable,
  FacetRegistry,
  FocusStack,
  FocusLayer,
  I18nRegistry,
  NodeKind,
  ScalarSubKind,
  TraitBit,
  Prec,
  NONE_ID,
  FLAG_IS_KEY,
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  signal,
  computed,
  effect,
  batch,
  defineFacet,
} = rt;
