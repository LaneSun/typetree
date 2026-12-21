import { describe, expect, it, vi } from 'vitest';
import {
  CommandFacet,
  Context,
  FacetRegistry,
  FacetRegistryKey,
  FocusLayer,
  FocusStack,
  FocusStackKey,
  KeymapFacet,
  NodeKind,
  Prec,
  defineExtension,
  formatKeyChordForPlatform,
  formatShortcutForPlatform,
  isEditableEventTarget,
  matchesKeyChord,
  parseKeyChord,
  type CommandContext,
  type CommandDefinition,
  type KeymapBinding,
  type KeyboardEventLike,
} from '@typetree/plugin-sdk';
import {
  KeymapDispatcher,
  createKeymapDispatcher,
} from '@typetree/plugin-sdk';

function createHost() {
  const rootCtx = new Context('root');
  const facets = new FacetRegistry(rootCtx);
  const focus = new FocusStack();
  rootCtx.provideService(FacetRegistryKey, facets);
  rootCtx.provideService(FocusStackKey, focus);
  return { rootCtx, facets, focus };
}

function keyEvent(
  init: Partial<KeyboardEventLike> & { key: string },
): KeyboardEventLike & { preventDefault: ReturnType<typeof vi.fn> } {
  const preventDefault = vi.fn();
  return { preventDefault, ...init };
}

function makeCommand(
  id: string,
  execute: CommandDefinition['execute'] = () => true,
  extra: Partial<CommandDefinition> = {},
): CommandDefinition {
  return {
    id,
    titleKey: `${id}.title`,
    category: 'test',
    execute,
    ...extra,
  };
}

function mockTarget(props: Record<string, unknown>): EventTarget {
  return props as unknown as EventTarget;
}

describe('EditableEventTarget firewall', () => {
  it('detects native editable controls', () => {
    expect(isEditableEventTarget(null)).toBe(false);
    expect(isEditableEventTarget(undefined)).toBe(false);
    expect(isEditableEventTarget(mockTarget({ tagName: 'DIV' }))).toBe(false);
    expect(isEditableEventTarget(mockTarget({ tagName: 'BUTTON' }))).toBe(false);
    expect(isEditableEventTarget(mockTarget({ tagName: 'INPUT' }))).toBe(true);
    expect(
      isEditableEventTarget(
        mockTarget({ tagName: 'INPUT', type: 'text' }),
      ),
    ).toBe(true);
    expect(
      isEditableEventTarget(
        mockTarget({ tagName: 'INPUT', type: 'checkbox' }),
      ),
    ).toBe(false);
    expect(isEditableEventTarget(mockTarget({ tagName: 'TEXTAREA' }))).toBe(
      true,
    );
    expect(isEditableEventTarget(mockTarget({ tagName: 'SELECT' }))).toBe(
      true,
    );
  });

  it('detects custom editable elements, contenteditable, roles, and shadow hosts', () => {
    expect(
      isEditableEventTarget(mockTarget({ tagName: 'TT-INPUT' })),
    ).toBe(true);
    expect(
      isEditableEventTarget(mockTarget({ tagName: 'tt-number-input' })),
    ).toBe(true);
    expect(
      isEditableEventTarget(mockTarget({ tagName: 'TT-CODE-EDITOR' })),
    ).toBe(true);
    expect(
      isEditableEventTarget(
        mockTarget({
          tagName: 'DIV',
          isContentEditable: true,
        }),
      ),
    ).toBe(true);
    expect(
      isEditableEventTarget(
        mockTarget({
          tagName: 'DIV',
          getAttribute: (name: string) =>
            name === 'contenteditable' ? 'plaintext-only' : null,
        }),
      ),
    ).toBe(true);
    expect(
      isEditableEventTarget(
        mockTarget({
          tagName: 'DIV',
          getAttribute: (name: string) => (name === 'role' ? 'textbox' : null),
        }),
      ),
    ).toBe(true);
    expect(
      isEditableEventTarget(
        mockTarget({
          tagName: 'TT-INPUT',
          getAttribute: (name: string) =>
            name === 'data-tt-text-input' ? 'true' : null,
        }),
      ),
    ).toBe(true);

    const innerInput = mockTarget({ tagName: 'INPUT', type: 'text' });
    const host = mockTarget({
      tagName: 'TT-CODE-EDITOR',
      shadowRoot: { activeElement: innerInput },
    });
    expect(isEditableEventTarget(host)).toBe(true);

    const child = mockTarget({
      tagName: 'SPAN',
      parentNode: mockTarget({ tagName: 'TEXTAREA' }),
    });
    expect(isEditableEventTarget(child)).toBe(true);
  });

  it('detects editable targets from composedPath and event-like objects', () => {
    const inner = mockTarget({ tagName: 'INPUT' });
    const outer = mockTarget({ tagName: 'DIV' });
    const eventTarget = mockTarget({
      tagName: 'DIV',
      composedPath: () => [outer, inner],
    });
    expect(isEditableEventTarget(eventTarget)).toBe(true);
    expect(isEditableEventTarget(outer)).toBe(false);
  });
});

describe('parseKeyChord', () => {
  it('parses Mod, Ctrl, Meta/Cmd, Alt/Option, Shift and keys', () => {
    expect(parseKeyChord('Mod+S')).toMatchObject({
      key: 's',
      mod: true,
      ctrl: true,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(parseKeyChord('Mod+S', true)).toMatchObject({
      key: 's',
      mod: true,
      ctrl: false,
      meta: true,
    });
    expect(parseKeyChord('Ctrl+Shift+C')).toMatchObject({
      key: 'c',
      ctrl: true,
      shift: true,
    });
    expect(parseKeyChord('Meta+Alt+X')).toMatchObject({
      key: 'x',
      meta: true,
      alt: true,
    });
    expect(parseKeyChord('Cmd+Option+ArrowUp')).toMatchObject({
      key: 'ArrowUp',
      meta: true,
      alt: true,
    });
  });

  it('supports special keys, aliases, function keys, letters, and punctuation', () => {
    expect(parseKeyChord('Escape')?.key).toBe('Escape');
    expect(parseKeyChord('Esc')?.key).toBe('Escape');
    expect(parseKeyChord('Enter')?.key).toBe('Enter');
    expect(parseKeyChord('Tab')?.key).toBe('Tab');
    expect(parseKeyChord('Space')?.key).toBe(' ');
    expect(parseKeyChord('Up')?.key).toBe('ArrowUp');
    expect(parseKeyChord('Del')?.key).toBe('Delete');
    expect(parseKeyChord('F8')?.key).toBe('F8');
    expect(parseKeyChord('f12')?.key).toBe('F12');
    expect(parseKeyChord('e')?.key).toBe('e');
    expect(parseKeyChord('E')?.key).toBe('e');
    expect(parseKeyChord(')')?.key).toBe(')');
    expect(parseKeyChord(')')?.requiresShift).toBe(true);
    expect(parseKeyChord('(')?.requiresShift).toBe(true);
    expect(parseKeyChord('{')?.requiresShift).toBe(true);
    expect(parseKeyChord('?')?.requiresShift).toBe(true);
    expect(parseKeyChord('+')?.key).toBe('+');
    expect(parseKeyChord('+')?.requiresShift).toBe(true);
    expect(parseKeyChord('Ctrl++')).toMatchObject({
      key: '+',
      ctrl: true,
      requiresShift: true,
    });
    expect(parseKeyChord('-')?.requiresShift).toBe(false);
    expect(parseKeyChord('[')?.requiresShift).toBe(false);
  });

  it('rejects malformed or unknown chords', () => {
    expect(parseKeyChord('')).toBeNull();
    expect(parseKeyChord('Mod')).toBeNull();
    expect(parseKeyChord('NotAKey')).toBeNull();
    expect(parseKeyChord('Ctrl+A+B')).toBeNull();
  });
});

describe('matchesKeyChord', () => {
  it('matches all canonical JSON keymap chords', () => {
    expect(
      matchesKeyChord(
        { key: 's', metaKey: true },
        'Mod+S',
        true,
      ),
    ).toBe(true);
    expect(
      matchesKeyChord(
        { key: 's', ctrlKey: true },
        'Mod+S',
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyChord(
        { key: 's', ctrlKey: true },
        'Mod+S',
        true,
      ),
    ).toBe(false);
    expect(
      matchesKeyChord(
        { key: 'C', ctrlKey: true, shiftKey: true },
        'Ctrl+Shift+C',
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyChord(
        { key: 'C', ctrlKey: true },
        'Ctrl+Shift+C',
        false,
      ),
    ).toBe(false);
    expect(
      matchesKeyChord(
        { key: 'c', ctrlKey: true, altKey: true },
        'Ctrl+Alt+C',
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyChord(
        { key: 'ArrowUp', altKey: true },
        'Alt+ArrowUp',
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyChord({ key: 'Up', altKey: true }, 'Alt+ArrowUp', false),
    ).toBe(true);
    expect(
      matchesKeyChord(
        { key: 'F8', shiftKey: true },
        'Shift+F8',
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyChord({ key: 'Escape' }, 'Escape', false),
    ).toBe(true);
    expect(matchesKeyChord({ key: 'Esc' }, 'Escape', false)).toBe(true);
    expect(matchesKeyChord({ key: ' ' }, 'Space', false)).toBe(true);
    expect(matchesKeyChord({ key: 'Enter' }, 'Enter', false)).toBe(true);
  });

  it('requires Shift implicitly for shifted symbols and case-insensitive letters', () => {
    expect(matchesKeyChord({ key: ')', shiftKey: true }, ')', false)).toBe(
      true,
    );
    expect(matchesKeyChord({ key: ')', shiftKey: false }, ')', false)).toBe(
      false,
    );
    expect(matchesKeyChord({ key: '(', shiftKey: true }, '(', false)).toBe(
      true,
    );
    expect(matchesKeyChord({ key: '+', shiftKey: true }, '+', false)).toBe(
      true,
    );
    expect(matchesKeyChord({ key: '?', shiftKey: true }, '?', false)).toBe(
      true,
    );
    expect(matchesKeyChord({ key: '{', shiftKey: true }, '{', false)).toBe(
      true,
    );
    expect(matchesKeyChord({ key: 'e' }, 'e', false)).toBe(true);
    expect(matchesKeyChord({ key: 'E' }, 'e', false)).toBe(true);
    expect(matchesKeyChord({ key: 'E', shiftKey: true }, 'e', false)).toBe(
      false,
    );
    expect(
      matchesKeyChord({ key: 'E', shiftKey: true }, 'Shift+E', false),
    ).toBe(true);
    expect(matchesKeyChord({ key: '[' }, '[', false)).toBe(true);
    expect(matchesKeyChord({ key: ']' }, ']', false)).toBe(true);
    expect(matchesKeyChord({ key: '=' }, '=', false)).toBe(true);
    expect(matchesKeyChord({ key: '-' }, '-', false)).toBe(true);
  });

  it('rejects extra modifiers', () => {
    expect(
      matchesKeyChord(
        { key: 's', ctrlKey: true, altKey: true },
        'Mod+S',
        false,
      ),
    ).toBe(false);
    expect(
      matchesKeyChord(
        { key: 's', ctrlKey: true, metaKey: true },
        'Mod+S',
        false,
      ),
    ).toBe(false);
  });
});

describe('formatKeyChordForPlatform', () => {
  it('formats Mac symbol shortcuts and Linux/Windows text shortcuts', () => {
    expect(formatKeyChordForPlatform('Mod+Shift+C', true)).toBe('⇧⌘C');
    expect(formatKeyChordForPlatform('Mod+Shift+C', false)).toBe(
      'Ctrl+Shift+C',
    );
    expect(formatShortcutForPlatform('Mod+Shift+C', true)).toBe('⇧⌘C');
    expect(formatKeyChordForPlatform('Ctrl+Alt+C', true)).toBe('⌃⌥C');
    expect(formatKeyChordForPlatform('Ctrl+Alt+C', false)).toBe(
      'Ctrl+Alt+C',
    );
    expect(formatKeyChordForPlatform('Alt+ArrowUp', true)).toBe('⌥↑');
    expect(formatKeyChordForPlatform('Alt+ArrowUp', false)).toBe('Alt+↑');
    expect(formatKeyChordForPlatform('Mod+S', true)).toBe('⌘S');
    expect(formatKeyChordForPlatform('Mod+S', false)).toBe('Ctrl+S');
    expect(formatKeyChordForPlatform('Escape', false)).toBe('Esc');
    expect(formatKeyChordForPlatform('Shift+F8', false)).toBe('Shift+F8');
    expect(formatKeyChordForPlatform(')', false)).toBe(')');
  });
});

describe('KeymapDispatcher', () => {
  function setup() {
    const { rootCtx, facets, focus } = createHost();
    const commandCtx: CommandContext = { ctx: rootCtx, focus };
    return { rootCtx, facets, focus, commandCtx };
  }

  it('dispatches the first matching command, passes args, and prevents default', () => {
    const { facets, commandCtx } = setup();
    const calls: unknown[] = [];
    facets.register(
      CommandFacet,
      makeCommand('save', (ctx) => {
        calls.push(ctx.args);
        return true;
      }),
    );
    facets.register(
      KeymapFacet,
      {
        key: 'Mod+S',
        commandId: 'save',
        args: { source: 'keyboard' },
      },
    );

    const dispatcher = createKeymapDispatcher({
      facets,
      commandContext: commandCtx,
      isMac: false,
    });

    const event = keyEvent({ key: 's', ctrlKey: true });
    const result = dispatcher.dispatch(event);
    expect(result).toEqual({ matched: true, commandId: 'save' });
    expect(calls).toEqual([{ source: 'keyboard' }]);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);

    const missed = keyEvent({ key: 's', ctrlKey: true, altKey: true });
    expect(dispatcher.dispatch(missed)).toEqual({ matched: false });
    expect(missed.preventDefault).not.toHaveBeenCalled();
  });

  it('does not prevent default when a command returns false, but still matches', () => {
    const { facets, commandCtx } = setup();
    facets.register(CommandFacet, makeCommand('noop', () => false));
    facets.register(KeymapFacet, {
      key: 'Ctrl+B',
      commandId: 'noop',
    });
    const dispatcher = createKeymapDispatcher({
      facets,
      commandContext: commandCtx,
    });
    const event = keyEvent({ key: 'b', ctrlKey: true });
    expect(dispatcher.dispatch(event)).toEqual({
      matched: true,
      commandId: 'noop',
    });
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('handles async commands and prevents default immediately', async () => {
    const { facets, commandCtx } = setup();
    let resolveCommand!: (value: boolean) => void;
    facets.register(
      CommandFacet,
      makeCommand(
        'asyncCmd',
        () =>
          new Promise<boolean>((resolve) => {
            resolveCommand = resolve;
          }),
      ),
    );
    facets.register(KeymapFacet, {
      key: 'Mod+S',
      commandId: 'asyncCmd',
      allowInEditable: true,
    });
    const dispatcher = createKeymapDispatcher({
      facets,
      commandContext: commandCtx,
      isMac: false,
    });
    const event = keyEvent({ key: 's', ctrlKey: true });
    const result = dispatcher.dispatch(event);
    expect(result).toEqual({ matched: true, commandId: 'asyncCmd' });
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    resolveCommand(false);
    await Promise.resolve();
  });

  it('orders by Prec descending and specific layer before global', () => {
    const { facets, focus, commandCtx } = setup();
    const order: string[] = [];
    for (const id of ['low', 'high', 'globalHigh', 'specific', 'globalDefault']) {
      facets.register(
        CommandFacet,
        makeCommand(id, () => {
          order.push(id);
          return true;
        }),
      );
    }
    facets.register(KeymapFacet, {
      key: 'Ctrl+K',
      commandId: 'low',
      prec: Prec.Core,
    });
    facets.register(KeymapFacet, {
      key: 'Ctrl+K',
      commandId: 'globalHigh',
      prec: Prec.UserProfile,
    });
    facets.register(KeymapFacet, {
      key: 'Ctrl+K',
      commandId: 'specific',
      layer: FocusLayer.CanvasNav,
      prec: Prec.Plugin,
    });
    facets.register(KeymapFacet, {
      key: 'Ctrl+K',
      commandId: 'globalDefault',
      prec: Prec.Plugin,
    });
    const dispatcher = new KeymapDispatcher(facets, focus, commandCtx);
    const frame = focus.push({ id: 'canvas', layer: FocusLayer.CanvasNav });

    expect(dispatcher.dispatch(keyEvent({ key: 'k', ctrlKey: true }))).toEqual({
      matched: true,
      commandId: 'globalHigh',
    });
    expect(order).toEqual(['globalHigh']);
    frame();

    // Dispatch with the same layer specificity but without the high binding.
    const fresh = setup();
    fresh.focus.push({ id: 'canvas', layer: FocusLayer.CanvasNav });
    const freshOrder: string[] = [];
    for (const id of ['specific', 'globalDefault']) {
      fresh.facets.register(
        CommandFacet,
        makeCommand(id, () => {
          freshOrder.push(id);
          return true;
        }),
      );
    }
    fresh.facets.register(KeymapFacet, {
      key: 'Ctrl+K',
      commandId: 'specific',
      layer: FocusLayer.CanvasNav,
      prec: Prec.Plugin,
    });
    fresh.facets.register(KeymapFacet, {
      key: 'Ctrl+K',
      commandId: 'globalDefault',
      prec: Prec.Plugin,
    });
    const freshDispatcher = createKeymapDispatcher({
      facets: fresh.facets,
      focusStack: fresh.focus,
      commandContext: fresh.commandCtx,
    });
    expect(
      freshDispatcher.dispatch(keyEvent({ key: 'k', ctrlKey: true })),
    ).toEqual({ matched: true, commandId: 'specific' });
    expect(freshOrder).toEqual(['specific']);
  });

  it('filters bindings by active FocusLayer and defaults to global', () => {
    const { facets, focus, commandCtx } = setup();
    const calls: string[] = [];
    facets.register(
      CommandFacet,
      makeCommand('nav', () => {
        calls.push('nav');
        return true;
      }),
    );
    facets.register(
      CommandFacet,
      makeCommand('global', () => {
        calls.push('global');
        return true;
      }),
    );
    facets.register(KeymapFacet, {
      key: 'ArrowDown',
      commandId: 'nav',
      layer: FocusLayer.CanvasNav,
    });
    facets.register(KeymapFacet, {
      key: 'Mod+S',
      commandId: 'global',
    });
    const dispatcher = createKeymapDispatcher({
      facets,
      focusStack: focus,
      commandContext: commandCtx,
      isMac: false,
    });

    expect(dispatcher.dispatch(keyEvent({ key: 'ArrowDown' }))).toEqual({
      matched: false,
    });
    expect(
      dispatcher.dispatch(keyEvent({ key: 's', ctrlKey: true })),
    ).toEqual({ matched: true, commandId: 'global' });

    const canvasFrame = focus.push({
      id: 'canvas',
      layer: FocusLayer.CanvasNav,
    });
    expect(dispatcher.dispatch(keyEvent({ key: 'ArrowDown' }))).toEqual({
      matched: true,
      commandId: 'nav',
    });
    expect(
      dispatcher.dispatch(keyEvent({ key: 's', ctrlKey: true })),
    ).toEqual({ matched: true, commandId: 'global' });
    canvasFrame();

    const edgeFrame = focus.push({
      id: 'edge',
      layer: FocusLayer.EdgeInsert,
    });
    expect(dispatcher.dispatch(keyEvent({ key: 'ArrowDown' }))).toEqual({
      matched: false,
    });
    expect(calls).toEqual(['global', 'nav', 'global']);
    edgeFrame();
  });

  it('blocks shortcuts inside editable targets unless allowInEditable is set', () => {
    const { facets, commandCtx } = setup();
    const calls: string[] = [];
    facets.register(
      CommandFacet,
      makeCommand('letter', () => {
        calls.push('letter');
        return true;
      }),
    );
    facets.register(
      CommandFacet,
      makeCommand('extract', () => {
        calls.push('extract');
        return true;
      }),
    );
    facets.register(
      CommandFacet,
      makeCommand('save', () => {
        calls.push('save');
        return true;
      }),
    );
    facets.register(
      CommandFacet,
      makeCommand('escape', () => {
        calls.push('escape');
        return true;
      }),
    );
    facets.register(KeymapFacet, {
      key: 'e',
      commandId: 'letter',
    });
    facets.register(KeymapFacet, {
      key: ')',
      commandId: 'extract',
    });
    facets.register(KeymapFacet, {
      key: 'Mod+S',
      commandId: 'save',
    });
    facets.register(KeymapFacet, {
      key: 'Escape',
      commandId: 'escape',
      allowInEditable: true,
    });

    const dispatcher = createKeymapDispatcher({
      facets,
      commandContext: commandCtx,
      isMac: false,
    });
    const input = mockTarget({ tagName: 'INPUT', type: 'text' });

    expect(
      dispatcher.dispatch(keyEvent({ key: 'e', target: input })),
    ).toEqual({ matched: false });
    expect(
      dispatcher.dispatch(
        keyEvent({ key: ')', shiftKey: true, target: input }),
      ),
    ).toEqual({ matched: false });
    expect(
      dispatcher.dispatch(
        keyEvent({ key: 's', ctrlKey: true, target: input }),
      ),
    ).toEqual({ matched: false });
    expect(calls).toEqual([]);

    const editableSave = keyEvent({
      key: 's',
      ctrlKey: true,
      target: input,
    });
    expect(dispatcher.dispatch(editableSave)).toEqual({ matched: false });

    const escapeEvent = keyEvent({ key: 'Escape', target: input });
    expect(dispatcher.dispatch(escapeEvent)).toEqual({
      matched: true,
      commandId: 'escape',
    });
    expect(escapeEvent.preventDefault).toHaveBeenCalledTimes(1);

    // Outside an input, the same bindings work normally.
    expect(dispatcher.dispatch(keyEvent({ key: 'e' }))).toEqual({
      matched: true,
      commandId: 'letter',
    });
    expect(
      dispatcher.dispatch(keyEvent({ key: 's', ctrlKey: true })),
    ).toEqual({ matched: true, commandId: 'save' });
    expect(calls).toEqual(['escape', 'letter', 'save']);
  });

  it('respects binding.when, command.when, missing commands, IME, and text symbols', () => {
    const { facets, commandCtx } = setup();
    const calls: string[] = [];
    facets.register(
      CommandFacet,
      makeCommand(
        'conditional',
        () => {
          calls.push('conditional');
          return true;
        },
        { when: (ctx) => ctx.args === 'enabled' },
      ),
    );
    facets.register(
      CommandFacet,
      makeCommand(
        'bindingDenied',
        () => {
          calls.push('bindingDenied');
          return true;
        },
        { when: () => false },
      ),
    );
    facets.register(KeymapFacet, {
      key: 'Ctrl+1',
      commandId: 'conditional',
    });
    facets.register(KeymapFacet, {
      key: 'Ctrl+1',
      commandId: 'conditional',
      args: 'enabled',
    });
    facets.register(KeymapFacet, {
      key: 'Ctrl+1',
      commandId: 'bindingDenied',
      when: () => false,
    });
    facets.register(KeymapFacet, {
      key: 'Ctrl+2',
      commandId: 'missingCommand',
    });
    facets.register(KeymapFacet, {
      key: 'Ctrl+3',
      commandId: 'bindingDenied',
    });

    const dispatcher = createKeymapDispatcher({
      facets,
      commandContext: commandCtx,
    });

    expect(
      dispatcher.dispatch(keyEvent({ key: '1', ctrlKey: true })),
    ).toEqual({ matched: true, commandId: 'conditional' });
    expect(calls).toEqual(['conditional']);
    expect(
      dispatcher.dispatch(keyEvent({ key: '2', ctrlKey: true })),
    ).toEqual({ matched: false });
    expect(
      dispatcher.dispatch(
        keyEvent({ key: '3', ctrlKey: true, isComposing: true }),
      ),
    ).toEqual({ matched: false });
    expect(
      dispatcher.dispatch(keyEvent({ key: '3', ctrlKey: true, keyCode: 229 })),
    ).toEqual({ matched: false });
    expect(
      dispatcher.dispatch(keyEvent({ key: '3', ctrlKey: true })),
    ).toEqual({ matched: false });

    // Escape and IME composition guard.
    expect(
      dispatcher.dispatch(
        keyEvent({ key: 'Escape', isComposing: true }),
      ),
    ).toEqual({ matched: false });
  });

  it('lists resolved bindings with platform-formatted shortcuts and metadata', () => {
    const { facets, commandCtx } = setup();
    facets.register(CommandFacet, makeCommand('copyPath'));
    facets.register(CommandFacet, makeCommand('save', undefined, {
      category: 'file',
    }));
    facets.register(KeymapFacet, {
      key: 'Ctrl+Shift+C',
      commandId: 'copyPath',
      layer: FocusLayer.CanvasNav,
      prec: Prec.Format,
      args: { path: true },
    });
    facets.register(KeymapFacet, {
      key: 'Mod+S',
      commandId: 'save',
      allowInEditable: true,
    });
    const dispatcher = createKeymapDispatcher({
      facets,
      commandContext: commandCtx,
    });

    const mac = dispatcher.listResolvedBindings(true);
    expect(mac).toHaveLength(2);
    expect(mac[0]).toMatchObject({
      key: 'Mod+S',
      chord: 'Mod+S',
      commandId: 'save',
      shortcut: '⌘S',
      formattedKey: '⌘S',
      titleKey: 'save.title',
      category: 'file',
      allowInEditable: true,
    });
    expect(mac[0]?.command?.id).toBe('save');
    expect(mac[1]).toMatchObject({
      key: 'Ctrl+Shift+C',
      commandId: 'copyPath',
      shortcut: '⌃⇧C',
      layer: FocusLayer.CanvasNav,
      prec: Prec.Format,
      args: { path: true },
    });

    const pc = dispatcher.listResolvedBindings(false);
    expect(pc.find((b) => b.commandId === 'save')?.shortcut).toBe('Ctrl+S');
    expect(pc.find((b) => b.commandId === 'copyPath')?.shortcut).toBe(
      'Ctrl+Shift+C',
    );
  });

  it('supports extension registrations, reactive focus changes, and command context factories', () => {
    const { rootCtx, facets, focus } = setup();
    const calls: string[] = [];
    let argsSeen: unknown;
    let titleSeen: string | undefined;
    const extension = defineExtension({
      id: 'keymap.ext',
      activate(api) {
        api.registerCommand({
          id: 'ext.cmd',
          titleKey: 'ext.cmd.title',
          execute: (ctx) => {
            calls.push('ext.cmd');
            argsSeen = ctx.args;
            titleSeen = ctx.focus === undefined ? undefined : 'has-focus';
            return true;
          },
        });
        api.registerKeymap(
          {
            key: 'Ctrl+Alt+C',
            commandId: 'ext.cmd',
            args: { kind: 'pointer' },
          },
          Prec.UserProfile,
        );
      },
    });
    const mounted = extension.mount(rootCtx);
    const dispatcher = createKeymapDispatcher({
      facets,
      focusStack: focus,
      commandContext: () => ({ ctx: rootCtx, focus }),
    });

    const event = keyEvent({ key: 'c', ctrlKey: true, altKey: true });
    expect(dispatcher.dispatch(event)).toEqual({
      matched: true,
      commandId: 'ext.cmd',
    });
    expect(calls).toEqual(['ext.cmd']);
    expect(argsSeen).toEqual({ kind: 'pointer' });
    expect(titleSeen).toBe('has-focus');
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(dispatcher.listResolvedBindings(false)).toHaveLength(1);

    mounted.dispose();
    expect(dispatcher.listResolvedBindings(false)).toHaveLength(0);
    expect(
      dispatcher.dispatch(keyEvent({ key: 'c', ctrlKey: true, altKey: true })),
    ).toEqual({ matched: false });
  });

  it('supports activeLayer option and isMac function', () => {
    const { facets, commandCtx } = setup();
    facets.register(CommandFacet, makeCommand('save'));
    facets.register(CommandFacet, makeCommand('nav'));
    facets.register(KeymapFacet, {
      key: 'Mod+S',
      commandId: 'save',
    });
    facets.register(KeymapFacet, {
      key: 'ArrowUp',
      commandId: 'nav',
      layer: FocusLayer.CanvasNav,
    });

    let layer: FocusLayer | null = null;
    let mac = true;
    const dispatcher = createKeymapDispatcher({
      facets,
      commandContext: commandCtx,
      isMac: () => mac,
      activeLayer: () => layer,
    });

    expect(
      dispatcher.dispatch(keyEvent({ key: 's', metaKey: true })),
    ).toEqual({ matched: true, commandId: 'save' });
    expect(
      dispatcher.dispatch(keyEvent({ key: 's', ctrlKey: true })),
    ).toEqual({ matched: false });
    mac = false;
    expect(
      dispatcher.dispatch(keyEvent({ key: 's', ctrlKey: true })),
    ).toEqual({ matched: true, commandId: 'save' });

    expect(dispatcher.dispatch(keyEvent({ key: 'ArrowUp' }))).toEqual({
      matched: false,
    });
    layer = FocusLayer.CanvasNav;
    expect(dispatcher.dispatch(keyEvent({ key: 'ArrowUp' }))).toEqual({
      matched: true,
      commandId: 'nav',
    });
  });
});
