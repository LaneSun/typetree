const rt = globalThis.__TYPETREE_RUNTIME__?.pluginSdk ?? {};
export default rt;
export const {
  defineExtension,
  CodecFacet,
  LensFacet,
  SchemaFacet,
  CommandFacet,
  KeymapFacet,
  TransformFacet,
  DocStoreKey,
  FacetRegistryKey,
  FocusStackKey,
  I18nRegistryKey,
  CodecServiceKey,
  SchemaServiceKey,
  WorkbenchServiceKey,
} = rt;
