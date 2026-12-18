// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { Dropdown } from '../../src/adapters/in/preact/components/Dropdown';

afterEach(cleanup);

describe('Dropdown', () => {
  const groups = [
    { label: 'Local', options: [{ value: 'main', label: 'main', badge: 'default' }, { value: 'feat/a', label: 'feat/a' }] },
    { label: 'Remote', options: [{ value: 'origin/main', label: 'origin/main', hint: 'remote' }] },
  ];

  it('opens, filters, navigates with keyboard, and selects an option', () => {
    const onChange = vi.fn();
    render(<Dropdown label="Base" value="main" groups={groups} searchable onChange={onChange} />);
    const trigger = screen.getByRole('combobox', { name: 'Base' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox', { name: 'Base' })).toBeTruthy();

    const search = screen.getByRole('searchbox', { name: 'Search Base' });
    fireEvent.input(search, { target: { value: 'feat' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);

    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('feat/a');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('supports ArrowUp/ArrowDown wrap, Escape, click-outside, empty state, and footer action', () => {
    const onChange = vi.fn();
    const onFooter = vi.fn();
    render(
      <div>
        <button type="button">Outside</button>
        <Dropdown label="Base" value="main" groups={groups} searchable onChange={onChange} footerAction={{ label: '+ Add', onClick: onFooter }} />
      </div>,
    );
    const trigger = screen.getByRole('combobox', { name: 'Base' });
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('No matches')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    expect(onFooter).toHaveBeenCalledOnce();

    fireEvent.click(trigger);
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

it('keeps the typed search when its options change while open', () => {
  const groups = [{ options: [{ value: 'main', label: 'main' }, { value: 'feat/a', label: 'feat/a' }] }];
  const view = render(<Dropdown label="Base" value="main" groups={groups} searchable onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Base' }));
  fireEvent.input(screen.getByRole('searchbox', { name: 'Search Base' }), { target: { value: 'feat' } });
  view.rerender(<Dropdown label="Base" value="main" groups={[{ options: [...groups[0].options] }]} searchable onChange={vi.fn()} />);
  expect((screen.getByRole('searchbox', { name: 'Search Base' }) as HTMLInputElement).value).toBe('feat');
  expect(screen.getAllByRole('option')).toHaveLength(1);
});

it('opens with Enter or Space, and closes from its trigger', () => {
  const groups = [{ options: [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }] }];
  render(<Dropdown label="Repo" value="b" groups={groups} onChange={vi.fn()} />);
  const trigger = screen.getByRole('combobox', { name: 'Repo' });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(trigger.getAttribute('aria-controls')).toBeTruthy();
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.keyDown(trigger, { key: ' ' });
  expect(screen.getByRole('listbox')).toBeTruthy();
  fireEvent.keyDown(trigger, { key: 'x' });
  expect(screen.getByRole('listbox')).toBeTruthy();
});
