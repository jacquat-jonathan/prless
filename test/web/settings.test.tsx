// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { DEFAULT_SETTINGS, FONT_SIZES, applySettings, loadSettings, resolvedTheme, saveSettings, useSettings } from '../../src/adapters/in/preact/settings';
import { SettingsDialog } from '../../src/adapters/in/preact/components/SettingsDialog';

function mockSystem(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = { matches: dark, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) };
  vi.stubGlobal('matchMedia', () => query);
  return { set: (d: boolean) => { query.matches = d; listeners.forEach((f) => f()); }, listeners };
}

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('loadSettings', () => {
  it('uses the defaults when nothing is saved', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it('picks up the theme and layout saved before the settings panel existed', () => {
    localStorage.setItem('reviewer.theme', 'dark');
    localStorage.setItem('reviewer.layout', 'split');
    expect(loadSettings()).toMatchObject({ theme: 'dark', layout: 'split' });
  });
  it('keeps each valid value and replaces each invalid one with its default', () => {
    localStorage.setItem('reviewer.settings', JSON.stringify({ layout: 'split', fontSize: 14, tabSize: 3, wrap: 'yes', highlight: false, collapseViewed: false, hideViewed: true, promptBefore: 'hi', promptAfter: 7 }));
    localStorage.setItem('reviewer.theme', 'purple');
    expect(loadSettings()).toEqual({ ...DEFAULT_SETTINGS, layout: 'split', fontSize: 14, highlight: false, collapseViewed: false, hideViewed: true, promptBefore: 'hi' });
  });
  it('defaults to 12px code, offers 10 to 15, and brings a larger size saved earlier down to the largest', () => {
    expect(DEFAULT_SETTINGS.fontSize).toBe(12);
    expect(FONT_SIZES).toEqual([10, 11, 12, 13, 14, 15]);
    localStorage.setItem('reviewer.settings', JSON.stringify({ fontSize: 20 }));
    expect(loadSettings().fontSize).toBe(15);
  });
  it('survives corrupt or non-object JSON', () => {
    localStorage.setItem('reviewer.settings', '{oops');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    localStorage.setItem('reviewer.settings', 'null');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it('uses the defaults when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('no', 'SecurityError'); });
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
});

describe('saveSettings', () => {
  it('stores the theme where the pre-paint script reads it, and forgets it to follow the system', () => {
    saveSettings({ ...DEFAULT_SETTINGS, theme: 'light', fontSize: 13 });
    expect(localStorage.getItem('reviewer.theme')).toBe('light');
    expect(JSON.parse(localStorage.getItem('reviewer.settings')!)).toMatchObject({ fontSize: 13 });
    saveSettings(DEFAULT_SETTINGS);
    expect(localStorage.getItem('reviewer.theme')).toBeNull();
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it('does not throw when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('no', 'SecurityError'); });
    expect(() => saveSettings({ ...DEFAULT_SETTINGS, theme: 'dark' })).not.toThrow();
  });
});

describe('applySettings', () => {
  it('puts the settings on the root element for the CSS', () => {
    const root = document.createElement('html');
    applySettings({ ...DEFAULT_SETTINGS, theme: 'dark', wrap: true, highlight: false, fontSize: 14, tabSize: 2 }, root);
    expect(root.dataset).toMatchObject({ theme: 'dark', wrap: 'on', highlight: 'off' });
    expect(root.style.getPropertyValue('--code-size')).toBe('14px');
    expect(root.style.getPropertyValue('--tab-size')).toBe('2');
    applySettings(DEFAULT_SETTINGS, root);
    expect(root.dataset).toMatchObject({ wrap: 'off', highlight: 'on' });
  });
  it('resolves the system theme, and falls back to light without matchMedia', () => {
    mockSystem(true);
    expect(resolvedTheme('system')).toBe('dark');
    expect(resolvedTheme('light')).toBe('light');
    vi.stubGlobal('matchMedia', undefined);
    expect(resolvedTheme('system')).toBe('light');
  });
});

function Harness() {
  const [settings, update] = useSettings();
  return <SettingsDialog settings={settings} onChange={update} onClose={vi.fn()} />;
}

describe('settings dialog', () => {
  it('changes, saves and applies each setting, then resets them', () => {
    mockSystem(false);
    render(<Harness />);
    const root = document.documentElement;
    expect(root.dataset.theme).toBe('light');
    fireEvent.click(within(screen.getByRole('group', { name: 'Theme' })).getByText('Dark'));
    expect(root.dataset.theme).toBe('dark');
    fireEvent.change(screen.getByLabelText('Code font size'), { target: { value: '14' } });
    expect(root.style.getPropertyValue('--code-size')).toBe('14px');
    fireEvent.click(within(screen.getByRole('group', { name: 'Diff layout' })).getByText('Split'));
    expect(within(screen.getByRole('group', { name: 'Diff layout' })).getByText('Split').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByLabelText('Wrap long lines'));
    fireEvent.click(screen.getByLabelText('Syntax highlighting'));
    fireEvent.change(screen.getByLabelText('Tab width'), { target: { value: '8' } });
    fireEvent.click(screen.getByLabelText('Collapse files marked as viewed'));
    fireEvent.input(screen.getByLabelText('Text before the prompt'), { target: { value: 'Be brief.' } });
    fireEvent.input(screen.getByLabelText('Text after the prompt'), { target: { value: 'Run tests.' } });
    fireEvent.click(screen.getByLabelText('Quote the commented code'));
    expect(loadSettings()).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark', layout: 'split', fontSize: 14, tabSize: 8, wrap: true, highlight: false, collapseViewed: false, hideViewed: false, promptBefore: 'Be brief.', promptAfter: 'Run tests.', promptCode: false });
    expect(root.dataset).toMatchObject({ wrap: 'on', highlight: 'off' });
    fireEvent.click(screen.getByText('Reset to defaults'));
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it('follows the system theme while it is chosen, and stops once a theme is picked', () => {
    const system = mockSystem(false);
    render(<Harness />);
    system.set(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    fireEvent.click(within(screen.getByRole('group', { name: 'Theme' })).getByText('Light'));
    expect(system.listeners.size).toBe(0);
    system.set(true);
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});

it('turns the settings into prompt options', async () => {
  const { promptOptions } = await import('../../src/adapters/in/preact/settings');
  expect(promptOptions({ ...DEFAULT_SETTINGS, promptBefore: 'b', promptAfter: 'a', promptCode: false })).toEqual({ before: 'b', after: 'a', includeCode: false });
});

describe('answer notices', () => {
  it('tells the reviewer when the agent answers by default, and keeps a saved choice', () => {
    expect(DEFAULT_SETTINGS.notifyOnAnswer).toBe(true);
    localStorage.setItem('reviewer.settings', JSON.stringify({ notifyOnAnswer: false }));
    expect(loadSettings().notifyOnAnswer).toBe(false);
    localStorage.setItem('reviewer.settings', JSON.stringify({ notifyOnAnswer: 'no' }));
    expect(loadSettings().notifyOnAnswer).toBe(true);
  });

  it.each([
    ['default', 'Allow desktop notifications'],
    ['granted', 'Desktop notifications on.'],
    ['denied', "Blocked by the browser. Allow notifications for this page in the browser's site settings."],
    ['unsupported', 'Not available in this browser; the tab title and the page show it instead.'],
  ] as const)('says what desktop notifications do when their permission is %s', (state, text) => {
    const request = vi.fn();
    const onChange = vi.fn();
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onChange={onChange} onClose={vi.fn()} notifications={{ state, request }} />);
    expect(screen.getByText(text)).toBeTruthy();
    if (state === 'default') {
      fireEvent.click(screen.getByRole('button', { name: text }));
      expect(request).toHaveBeenCalledTimes(1);
    } else {
      expect(screen.queryByRole('button', { name: 'Allow desktop notifications' })).toBeNull();
    }
    fireEvent.click(screen.getByLabelText('Tell me when the agent answers'));
    expect(onChange).toHaveBeenCalledWith({ notifyOnAnswer: false });
  });

  it('has no answer setting outside an agent review', () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onChange={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByLabelText('Tell me when the agent answers')).toBeNull();
  });
});
