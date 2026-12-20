import './app.css';
import { mount } from 'svelte';
import {
  createThemeService,
  registerAllElements,
  ShowcaseApp,
} from '@typetree/ui-shell';
import { createHybridViewportRenderer } from './hybrid-viewport.js';

registerAllElements();

const target = document.getElementById('app');
if (target === null) {
  throw new Error(
    'TypeTree web app could not mount: #app element is missing from index.html',
  );
}

const theme = createThemeService('dark');

mount(ShowcaseApp, {
  target,
  props: {
    theme,
    viewportRenderer: createHybridViewportRenderer(theme),
  },
});
