import { describe, expect, it } from 'vitest';
import { HOTKEY_ACTIONS, detectConflicts, displayHotkey, eventHotkey, normalizeHotkey, platformForUserAgent } from './hotkeys';

describe('viewer hotkeys', () => {
  it('contains the approved core actions', () => {
    const ids = new Set(HOTKEY_ACTIONS.map((action) => action.id));
    for (const id of ['clear-current', 'clear-series', 'capture-pane', 'capture-select', 'capture-viewport', 'sync-index', 'smooth-scaling']) expect(ids.has(id)).toBe(true);
  });
  it('normalizes keyboard events and platform labels', () => {
    expect(eventHotkey({ key: 'p', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe('Ctrl+P');
    expect(normalizeHotkey('cmd+shift+z')).toBe('Meta+Shift+Z');
    expect(displayHotkey('Meta+Shift+P', 'macos')).toBe('⌘⇧P');
    expect(displayHotkey('Ctrl+Shift+P', 'windows')).toBe('Ctrl+Shift+P');
    expect(platformForUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toBe('macos');
  });
  it('detects duplicate bindings and ignores empty values', () => {
    const conflicts = detectConflicts({ one: 'Ctrl+P', two: 'ctrl+p', three: null });
    expect(conflicts.get('Ctrl+P')).toEqual(['one', 'two']);
  });
});
