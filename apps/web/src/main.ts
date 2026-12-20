import './app.css';
import { mount } from 'svelte';
import { createThemeService, registerAllElements } from '@typetree/ui-shell';
import JsonWorkbenchApp from './JsonWorkbenchApp.svelte';

registerAllElements();

const target = document.getElementById('app');
if (target === null) {
  throw new Error(
    'TypeTree web app could not mount: #app element is missing from index.html',
  );
}

const theme = createThemeService('dark');

mount(JsonWorkbenchApp, {
  target,
  props: { theme },
});
