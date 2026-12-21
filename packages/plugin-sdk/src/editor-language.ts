import type { Disposer } from '@typetree/kernel';
import { defineGlobalFacet } from '@typetree/core';

export interface EditorLanguageContribution {
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly extensions?: readonly string[];
  readonly mimeTypes?: readonly string[];
  readonly monarchTokensProvider?: Record<string, unknown>;
  readonly configuration?: Record<string, unknown>;
  readonly builtinMonacoLanguage?: 'json';
  readonly registerWithMonaco?: (monaco: unknown) => void | Disposer;
}

export const EditorLanguageFacet = defineGlobalFacet<EditorLanguageContribution>(
  'typetree.editorLanguage',
);
