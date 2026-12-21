export {
  TYPETREE_MONACO_DARK_THEME,
  TYPETREE_MONACO_LIGHT_THEME,
  buildTypeTreeMonacoThemeData,
  normalizeSourceEditorLanguage,
  resolveMonacoLanguageId,
  resolveMonacoModelExtension,
  resolveMonacoThemeName,
  type MonacoTokenThemeRule,
  type SourceEditorLanguage,
  type TypeTreeMonacoThemeSpec,
} from './monaco-themes.js';

export {
  createMonacoSourcePane,
  type MonacoCursorPosition,
  type MonacoDiagnosticMarker,
  type MonacoSourcePane,
  type MonacoSourcePaneOptions,
} from './monaco-source-pane.js';

export {
  registerMonacoLanguageContributions,
  registerMonacoLanguages,
  type MonacoApi,
  type MonacoLanguageConfiguration,
  type MonacoLanguageMonarchTokensProvider,
  type MonacoLanguageRegistration,
  type MonacoLanguageRegistrationDisposer,
  type MonacoLanguageRuntime,
} from './monaco-languages.js';
