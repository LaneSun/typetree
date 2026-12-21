import type { Context } from '@typetree/kernel';
import { Context as ContextValue } from '@typetree/kernel';
import type { DocStore, FacetRegistry, FocusStack } from '@typetree/core';
import {
  FocusLayer,
  NodeKind,
  Prec,
} from '@typetree/core';
import {
  CommandFacet,
  KeymapFacet,
  getKeymapBindingPrec,
} from './index.js';
import type {
  CommandContext,
  CommandDefinition,
  KeymapBinding,
} from './index.js';

export interface KeyboardEventLike {
  readonly key?: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly target?: EventTarget | null;
  composedPath?(): EventTarget[];
  preventDefault?(): void;
}

export interface ParsedKeyChord {
  readonly chord: string;
  readonly key: string;
  readonly mod: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly requiresShift: boolean;
}

const SHIFTED_SYMBOLS = new Set([
  '~',
  '!',
  '@',
  '#',
  '$',
  '%',
  '^',
  '&',
  '*',
  '(',
  ')',
  '_',
  '+',
  '{',
  '}',
  '|',
  ':',
  '"',
  '<',
  '>',
  '?',
]);

const SPECIAL_KEY_NAMES: Readonly<Record<string, string>> = {
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  tab: 'Tab',
  space: ' ',
  spacebar: ' ',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  ins: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdn: 'PageDown',
  arrowup: 'ArrowUp',
  up: 'ArrowUp',
  arrowdown: 'ArrowDown',
  down: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  left: 'ArrowLeft',
  arrowright: 'ArrowRight',
  right: 'ArrowRight',
  f1: 'F1',
  f2: 'F2',
  f3: 'F3',
  f4: 'F4',
  f5: 'F5',
  f6: 'F6',
  f7: 'F7',
  f8: 'F8',
  f9: 'F9',
  f10: 'F10',
  f11: 'F11',
  f12: 'F12',
};

function canonicalKey(token: string): string | null {
  if (token.length === 0) return null;
  if (token.length === 1) {
    const lower = token.toLowerCase();
    if (lower >= 'a' && lower <= 'z') return lower;
    return token;
  }
  const mapped = SPECIAL_KEY_NAMES[token.toLowerCase()];
  return mapped ?? null;
}

function tokenizeChord(chord: string): readonly string[] | null {
  if (chord.length === 0) return null;
  const tokens: string[] = [];
  let current = '';
  for (let i = 0; i < chord.length; i++) {
    const ch = chord.charAt(i);
    if (ch === '+') {
      if (i === chord.length - 1 && current.length === 0) {
        tokens.push('+');
        break;
      }
      if (current.length === 0) return null;
      tokens.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens.length > 0 ? tokens : null;
}

function detectIsMac(): boolean {
  const nav = (
    globalThis as {
      navigator?: {
        platform?: string;
        userAgent?: string;
        userAgentData?: { readonly platform?: string };
      };
    }
  ).navigator;
  if (nav === undefined || nav === null) return false;
  const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function parseKeyChord(
  chord: string,
  isMac = false,
): ParsedKeyChord | null {
  if (typeof chord !== 'string') return null;
  const tokens = tokenizeChord(chord.trim());
  if (tokens === null) return null;

  let mod = false;
  let ctrl = false;
  let meta = false;
  let alt = false;
  let shift = false;
  let key: string | undefined;

  for (const token of tokens) {
    if (token.length > 1) {
      const lower = token.toLowerCase();
      if (lower === 'mod') {
        mod = true;
        continue;
      }
      if (lower === 'ctrl' || lower === 'control') {
        ctrl = true;
        continue;
      }
      if (lower === 'meta' || lower === 'cmd' || lower === 'command') {
        meta = true;
        continue;
      }
      if (lower === 'alt' || lower === 'option' || lower === 'opt') {
        alt = true;
        continue;
      }
      if (lower === 'shift') {
        shift = true;
        continue;
      }
    }
    if (key !== undefined) return null;
    const canonical = canonicalKey(token);
    if (canonical === null) return null;
    key = canonical;
  }

  if (key === undefined) return null;
  if (mod) {
    if (isMac) {
      meta = true;
    } else {
      ctrl = true;
    }
  }

  return {
    chord,
    key,
    mod,
    ctrl,
    meta,
    alt,
    shift,
    requiresShift: key.length === 1 && SHIFTED_SYMBOLS.has(key),
  };
}

export function matchesKeyChord(
  event: KeyboardEventLike,
  chord: string,
  isMac = detectIsMac(),
): boolean {
  if (typeof event.key !== 'string' || event.key.length === 0) return false;
  const parsed = parseKeyChord(chord, isMac);
  if (parsed === null) return false;
  const eventKey = canonicalKey(event.key) ?? event.key;
  if (eventKey !== parsed.key) return false;

  const expectedCtrl = parsed.ctrl;
  const expectedMeta = parsed.meta;
  const expectedAlt = parsed.alt;
  const expectedShift = parsed.shift || parsed.requiresShift;

  return (
    Boolean(event.ctrlKey) === expectedCtrl &&
    Boolean(event.metaKey) === expectedMeta &&
    Boolean(event.altKey) === expectedAlt &&
    Boolean(event.shiftKey) === expectedShift
  );
}

function displayKey(key: string, isMac: boolean): string {
  switch (key) {
    case ' ':
      return 'Space';
    case 'Escape':
      return 'Esc';
    case 'ArrowUp':
      return '↑';
    case 'ArrowDown':
      return '↓';
    case 'ArrowLeft':
      return '←';
    case 'ArrowRight':
      return '→';
    case 'PageUp':
      return 'PgUp';
    case 'PageDown':
      return 'PgDn';
    case 'Delete':
      return isMac ? '⌦' : 'Del';
    case 'Backspace':
      return isMac ? '⌫' : 'Backspace';
    default:
      if (key.length === 1) {
        const lower = key.toLowerCase();
        if (lower >= 'a' && lower <= 'z') return key.toUpperCase();
      }
      return key;
  }
}

export function formatKeyChordForPlatform(
  chord: string,
  isMac = detectIsMac(),
): string {
  const parsed = parseKeyChord(chord, isMac);
  if (parsed === null) return chord;
  const key = displayKey(parsed.key, isMac);

  if (isMac) {
    let out = '';
    if (parsed.ctrl) out += '⌃';
    if (parsed.alt) out += '⌥';
    if (parsed.shift) out += '⇧';
    if (parsed.meta) out += '⌘';
    return out + key;
  }

  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Meta');
  parts.push(key);
  return parts.join('+');
}

export const formatShortcutForPlatform = formatKeyChordForPlatform;

function readProp(node: unknown, key: string): unknown {
  if (
    node === null ||
    node === undefined ||
    (typeof node !== 'object' && typeof node !== 'function')
  ) {
    return undefined;
  }
  return (node as Record<string, unknown>)[key];
}

function readAttribute(node: unknown, name: string): string | null {
  const getAttribute = readProp(node, 'getAttribute');
  if (typeof getAttribute !== 'function') return null;
  const value = (getAttribute as (attributeName: string) => unknown).call(
    node,
    name,
  );
  return typeof value === 'string' ? value : null;
}

const EDITABLE_CUSTOM_TAGS = new Set([
  'TT-INPUT',
  'TT-NUMBER-INPUT',
  'TT-CODE-EDITOR',
]);

function isEditableElement(node: unknown): boolean {
  if (
    node === null ||
    node === undefined ||
    (typeof node !== 'object' && typeof node !== 'function')
  ) {
    return false;
  }

  if (readAttribute(node, 'data-tt-text-input') === 'true') return true;
  const dataset = readProp(node, 'dataset');
  if (
    dataset !== null &&
    dataset !== undefined &&
    typeof dataset === 'object' &&
    (dataset as Record<string, unknown>).ttTextInput === 'true'
  ) {
    return true;
  }

  const tagName = readProp(node, 'tagName');
  if (typeof tagName === 'string') {
    const upperTag = tagName.toUpperCase();
    if (upperTag === 'TEXTAREA' || upperTag === 'SELECT') return true;
    if (EDITABLE_CUSTOM_TAGS.has(upperTag)) return true;
    if (upperTag === 'INPUT') {
      const rawType = readProp(node, 'type');
      let typeValue: unknown = rawType;
      if (typeValue === null || typeValue === undefined) {
        typeValue = readAttribute(node, 'type');
      }
      const type =
        (typeof typeValue === 'string' ? typeValue : 'text').toLowerCase();
      if (
        type !== 'button' &&
        type !== 'submit' &&
        type !== 'reset' &&
        type !== 'checkbox' &&
        type !== 'radio'
      ) {
        return true;
      }
    }
  }

  if (readProp(node, 'isContentEditable') === true) return true;

  const contentEditable = readAttribute(node, 'contenteditable');
  if (contentEditable !== null) {
    const lower = contentEditable.toLowerCase();
    if (lower === '' || lower === 'true' || lower === 'plaintext-only') {
      return true;
    }
  }

  if (typeof tagName === 'string' && tagName.toUpperCase() === 'BUTTON') {
    return false;
  }

  const role = readAttribute(node, 'role');
  if (role !== null) {
    const lowerRole = role.toLowerCase();
    if (
      lowerRole === 'textbox' ||
      lowerRole === 'combobox' ||
      lowerRole === 'searchbox' ||
      lowerRole === 'spinbutton'
    ) {
      return true;
    }
  }

  return false;
}

function checkWithShadowDescent(node: unknown, visited: Set<unknown>): boolean {
  if (node === null || node === undefined) return false;
  if (visited.has(node)) return false;
  visited.add(node);

  if (isEditableElement(node)) return true;

  const shadowRoot = readProp(node, 'shadowRoot');
  if (shadowRoot !== null && shadowRoot !== undefined) {
    const active = readProp(shadowRoot, 'activeElement');
    if (active !== null && active !== undefined) {
      if (checkWithShadowDescent(active, visited)) return true;
    }
  }

  return false;
}

function isEditableTarget(
  target: unknown,
  composedPath?: readonly unknown[],
): boolean {
  const visited = new Set<unknown>();

  if (composedPath !== undefined) {
    for (const node of composedPath) {
      if (checkWithShadowDescent(node, visited)) return true;
    }
  }

  let node: unknown = target;
  const walkVisited = new Set<unknown>();
  while (
    node !== null &&
    node !== undefined &&
    (typeof node === 'object' || typeof node === 'function')
  ) {
    if (walkVisited.has(node)) break;
    walkVisited.add(node);

    if (checkWithShadowDescent(node, visited)) return true;

    const parentNode = readProp(node, 'parentNode');
    if (parentNode !== null && parentNode !== undefined) {
      node = parentNode;
      continue;
    }
    const host = readProp(node, 'host');
    if (host !== null && host !== undefined) {
      node = host;
      continue;
    }
    break;
  }

  return false;
}

export function isEditableEventTarget(
  target: EventTarget | null | undefined,
): boolean {
  if (target === null || target === undefined) return false;
  let composedPath: readonly unknown[] | undefined;
  const composedPathFn = readProp(target, 'composedPath');
  if (typeof composedPathFn === 'function') {
    try {
      const path = (composedPathFn as () => unknown).call(target);
      if (Array.isArray(path)) composedPath = path;
    } catch {
      // Ignore composedPath failures from detached or synthetic events.
    }
  }
  return isEditableTarget(target, composedPath);
}

function globalFocusLayer(): FocusLayer | undefined {
  const value = (
    FocusLayer as unknown as { readonly Global?: FocusLayer }
  ).Global;
  return typeof value === 'number' ? value : undefined;
}

function isGlobalLayer(layer: FocusLayer | undefined): boolean {
  if (layer === undefined) return true;
  const global = globalFocusLayer();
  return global !== undefined && layer === global;
}

function layerMatches(
  bindingLayer: FocusLayer | undefined,
  activeLayer: FocusLayer | undefined,
): boolean {
  if (isGlobalLayer(bindingLayer)) return true;
  if (activeLayer === undefined) return false;
  if (isGlobalLayer(activeLayer)) return false;
  return bindingLayer === activeLayer;
}

export interface KeymapDispatcherOptions {
  readonly facets: FacetRegistry;
  readonly focusStack?: FocusStack;
  readonly focus?: FocusStack;
  readonly commandContext?: CommandContext | (() => CommandContext);
  readonly cmdCtx?: CommandContext | (() => CommandContext);
  readonly ctx?: Context;
  readonly store?: DocStore;
  readonly isMac?: boolean | (() => boolean);
  readonly activeLayer?: () => FocusLayer | null | undefined;
}

export interface ResolvedKeymapBinding {
  readonly key: string;
  readonly chord: string;
  readonly commandId: string;
  readonly shortcut: string;
  readonly formattedKey: string;
  readonly binding: KeymapBinding;
  readonly command?: CommandDefinition;
  readonly titleKey?: string;
  readonly category?: string;
  readonly layer?: FocusLayer;
  readonly prec?: Prec;
  readonly allowInEditable?: boolean;
  readonly args?: unknown;
}

export type KeymapDispatchResult =
  | {
      readonly matched: true;
      readonly commandId: string;
    }
  | {
      readonly matched: false;
    };

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isFacetRegistryLike(value: unknown): value is FacetRegistry {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { query?: unknown }).query === 'function' &&
    typeof (value as { register?: unknown }).register === 'function'
  );
}

export class KeymapDispatcher {
  private readonly facets: FacetRegistry;
  private readonly focusStack: FocusStack | undefined;
  private readonly commandContextOption:
    | CommandContext
    | (() => CommandContext)
    | undefined;
  private readonly ctxOption: Context | undefined;
  private readonly storeOption: DocStore | undefined;
  private readonly isMacOption: boolean | (() => boolean) | undefined;
  private readonly activeLayerOption:
    | (() => FocusLayer | null | undefined)
    | undefined;
  private fallbackContext: Context | undefined;

  constructor(options: KeymapDispatcherOptions);
  constructor(
    facets: FacetRegistry,
    focusStack?: FocusStack,
    commandContext?: CommandContext | (() => CommandContext),
  );
  constructor(
    arg:
      | KeymapDispatcherOptions
      | FacetRegistry,
    focusStack?: FocusStack,
    commandContext?: CommandContext | (() => CommandContext),
  ) {
    if (isFacetRegistryLike(arg)) {
      this.facets = arg;
      this.focusStack = focusStack;
      this.commandContextOption = commandContext;
      this.ctxOption = undefined;
      this.storeOption = undefined;
      this.isMacOption = undefined;
      this.activeLayerOption = undefined;
      return;
    }
    const options = arg as KeymapDispatcherOptions;
    if (!isFacetRegistryLike(options.facets)) {
      throw new Error('KeymapDispatcher requires a FacetRegistry.');
    }
    this.facets = options.facets;
    this.focusStack = options.focusStack ?? options.focus;
    this.commandContextOption =
      options.commandContext ?? options.cmdCtx;
    this.ctxOption = options.ctx;
    this.storeOption = options.store;
    this.isMacOption = options.isMac;
    this.activeLayerOption = options.activeLayer;
  }

  private resolveIsMac(): boolean {
    if (typeof this.isMacOption === 'function') {
      return this.isMacOption();
    }
    if (typeof this.isMacOption === 'boolean') {
      return this.isMacOption;
    }
    return detectIsMac();
  }

  private resolveActiveLayer(): FocusLayer | undefined {
    if (this.activeLayerOption !== undefined) {
      const layer = this.activeLayerOption();
      return layer === null ? undefined : layer;
    }
    const stack = this.focusStack;
    if (stack === undefined) return undefined;
    try {
      const activeSignal = stack.activeLayer;
      if (activeSignal !== undefined) {
        const value =
          typeof activeSignal === 'function'
            ? activeSignal()
            : (activeSignal as { readonly value?: FocusLayer | null }).value;
        if (value !== null && value !== undefined) return value;
      }
    } catch {
      // Fall through to top-frame lookup.
    }
    try {
      const topSignal = stack.top;
      if (topSignal !== undefined) {
        const top =
          typeof topSignal === 'function'
            ? topSignal()
            : (topSignal as { readonly value?: { readonly layer: FocusLayer } | null })
                .value;
        if (top !== null && top !== undefined) return top.layer;
      }
    } catch {
      // Empty focus stack falls back to global.
    }
    return undefined;
  }

  private collectBindings(): readonly KeymapBinding[] {
    const queried = this.facets.query(KeymapFacet, NodeKind.None);
    if (queried.length <= 1) return queried;
    return queried
      .map((binding, index) => ({ binding, index }))
      .sort((a, b) => {
        const precA = getKeymapBindingPrec(a.binding) ?? Prec.Plugin;
        const precB = getKeymapBindingPrec(b.binding) ?? Prec.Plugin;
        if (precA !== precB) return precB - precA;
        const specificA = isGlobalLayer(a.binding.layer) ? 0 : 1;
        const specificB = isGlobalLayer(b.binding.layer) ? 0 : 1;
        if (specificA !== specificB) return specificB - specificA;
        return a.index - b.index;
      })
      .map((entry) => entry.binding);
  }

  private collectCommands(): ReadonlyMap<string, CommandDefinition> {
    const commands = new Map<string, CommandDefinition>();
    for (const command of this.facets.query(CommandFacet, NodeKind.None)) {
      if (!commands.has(command.id)) commands.set(command.id, command);
    }
    return commands;
  }

  private getFallbackContext(): Context {
    if (this.fallbackContext === undefined) {
      this.fallbackContext = new ContextValue('keymap-dispatcher');
    }
    return this.fallbackContext;
  }

  private makeCommandContext(binding: KeymapBinding): CommandContext {
    const raw =
      typeof this.commandContextOption === 'function'
        ? this.commandContextOption()
        : this.commandContextOption;
    const ctx = raw?.ctx ?? this.ctxOption ?? this.getFallbackContext();
    let cmdCtx: CommandContext = raw !== undefined ? { ...raw, ctx } : { ctx };
    if (cmdCtx.store === undefined && this.storeOption !== undefined) {
      cmdCtx = { ...cmdCtx, store: this.storeOption };
    }
    if (cmdCtx.focus === undefined && this.focusStack !== undefined) {
      cmdCtx = { ...cmdCtx, focus: this.focusStack };
    }
    if (binding.args !== undefined) {
      cmdCtx = { ...cmdCtx, args: binding.args };
    }
    return cmdCtx;
  }

  dispatch(event: KeyboardEventLike): KeymapDispatchResult {
    if (event.isComposing === true || event.keyCode === 229) {
      return { matched: false };
    }

    let composedPath: readonly unknown[] | undefined;
    if (typeof event.composedPath === 'function') {
      try {
        const path = event.composedPath();
        if (Array.isArray(path)) composedPath = path;
      } catch {
        // Ignore synthetic event composedPath failures.
      }
    }
    const editable = isEditableTarget(event.target, composedPath);
    const activeLayer = this.resolveActiveLayer();
    const isMac = this.resolveIsMac();
    const commands = this.collectCommands();

    for (const binding of this.collectBindings()) {
      if (!layerMatches(binding.layer, activeLayer)) continue;
      if (!matchesKeyChord(event, binding.key, isMac)) continue;
      if (editable && binding.allowInEditable !== true) continue;

      const command = commands.get(binding.commandId);
      if (command === undefined) continue;
      const cmdCtx = this.makeCommandContext(binding);
      if (binding.when !== undefined && !binding.when(cmdCtx)) continue;
      if (command.when !== undefined && !command.when(cmdCtx)) continue;

      const result = command.execute(cmdCtx);
      if (isPromiseLike<boolean | void>(result)) {
        Promise.resolve(result).catch(() => {
          // Command async errors are handled by the command itself.
        });
        event.preventDefault?.();
      } else if (result !== false) {
        event.preventDefault?.();
      }
      return { matched: true, commandId: binding.commandId };
    }

    return { matched: false };
  }

  handleKeyDown(event: KeyboardEventLike): KeymapDispatchResult {
    return this.dispatch(event);
  }

  handleEvent(event: KeyboardEventLike): KeymapDispatchResult {
    return this.dispatch(event);
  }

  handle(event: KeyboardEventLike): KeymapDispatchResult {
    return this.dispatch(event);
  }

  dispatchEvent(event: KeyboardEventLike): KeymapDispatchResult {
    return this.dispatch(event);
  }

  listResolvedBindings(
    isMac = this.resolveIsMac(),
  ): readonly ResolvedKeymapBinding[] {
    const commands = this.collectCommands();
    return this.collectBindings().map((binding) => {
      const command = commands.get(binding.commandId);
      const shortcut = formatKeyChordForPlatform(binding.key, isMac);
      const resolved: {
        key: string;
        chord: string;
        commandId: string;
        shortcut: string;
        formattedKey: string;
        binding: KeymapBinding;
        command?: CommandDefinition;
        titleKey?: string;
        category?: string;
        layer?: FocusLayer;
        prec?: Prec;
        allowInEditable?: boolean;
        args?: unknown;
      } = {
        key: binding.key,
        chord: binding.key,
        commandId: binding.commandId,
        shortcut,
        formattedKey: shortcut,
        binding,
      };
      if (command !== undefined) {
        resolved.command = command;
        resolved.titleKey = command.titleKey;
        if (command.category !== undefined) resolved.category = command.category;
      }
      if (binding.layer !== undefined) resolved.layer = binding.layer;
      if (binding.prec !== undefined) resolved.prec = binding.prec;
      if (binding.allowInEditable !== undefined) {
        resolved.allowInEditable = binding.allowInEditable;
      }
      if (binding.args !== undefined) resolved.args = binding.args;
      return resolved;
    });
  }
}

export function createKeymapDispatcher(
  options: KeymapDispatcherOptions,
): KeymapDispatcher {
  return new KeymapDispatcher(options);
}
