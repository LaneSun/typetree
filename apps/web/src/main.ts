import './app.css';
import { mount } from 'svelte';
import * as kernel from '@typetree/kernel';
import * as core from '@typetree/core';
import * as pluginSdk from '@typetree/plugin-sdk';
import * as uiShell from '@typetree/ui-shell';
import * as uiShellControls from '@typetree/ui-shell/controls';
import * as layoutRenderer from '@typetree/layout-renderer';
import { createThemeService, registerAllElements } from '@typetree/ui-shell';
import { installTypeTreeRuntimeBridge } from '@typetree/plugin-manager';
import { loadWorkbenchSettings } from './workspace/settings.js';
import JsonWorkbenchApp from './JsonWorkbenchApp.svelte';

declare const __TYPETREE_VERSION__: string | undefined;

const appVersion =
  typeof __TYPETREE_VERSION__ === 'string'
    ? __TYPETREE_VERSION__
    : '2.0.0-alpha.1';

installTypeTreeRuntimeBridge({
  version: appVersion,
  kernel,
  core,
  pluginSdk,
  uiShell: { ...uiShellControls, ...uiShell },
  uiShellControls,
  layoutRenderer,
});

registerAllElements();

const target = document.getElementById('app');
if (target === null) {
  throw new Error(
    'TypeTree web app could not mount: #app element is missing from index.html',
  );
}

const initialSettings = loadWorkbenchSettings();
const theme = createThemeService(initialSettings.themeMode);

mount(JsonWorkbenchApp, {
  target,
  props: { theme },
});
