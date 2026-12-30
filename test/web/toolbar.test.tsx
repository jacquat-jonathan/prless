// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { CompareBar, Toolbar } from '../../src/adapters/in/preact/components/Toolbar';

afterEach(cleanup);

it('switches repository and comparison, selects a base, adds a repository and refreshes', async () => {
  const onRepo = vi.fn(); const onQuery = vi.fn(); const onAddRepo = vi.fn(async () => true); const onRefresh = vi.fn();
  const props = {
    repos: [{ id: 'one', name: 'One', path: '/one' }, { id: 'two', name: 'Two', path: '/two' }],
    repoId: 'one',
    branch: 'main',
    query: { mode: 'uncommitted' as const },
    branches: { local: ['main'], remote: ['origin/main'], defaultBase: 'main' },
    recentBases: ['main'],
    onRepo,
    onQuery,
    onAddRepo,
    onRefresh,
  };
  const view = render(<Toolbar {...props} />);
  expect(screen.getByTitle('Current branch').textContent).toBe('main');

  fireEvent.click(screen.getByRole('combobox', { name: 'Repo' }));
  fireEvent.click(screen.getByRole('option', { name: /Two/ }));
  expect(onRepo).toHaveBeenCalledWith('two');

  fireEvent.click(screen.getByText('Branch vs base'));
  expect(onQuery).toHaveBeenCalledWith({ mode: 'branch', base: 'main' });

  view.rerender(<Toolbar {...props} query={{ mode: 'branch', base: 'main' }} />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Base' }));
  fireEvent.input(screen.getByRole('searchbox', { name: 'Search Base' }), { target: { value: 'origin' } });
  fireEvent.click(screen.getByRole('option', { name: /origin\/main/ }));
  expect(onQuery).toHaveBeenLastCalledWith({ mode: 'branch', base: 'origin/main' });

  fireEvent.click(screen.getByText('Uncommitted vs HEAD'));
  expect(onQuery).toHaveBeenLastCalledWith({ mode: 'uncommitted' });

  // Adding a repository is a footer action in the repository menu: it opens a dialog and keeps the current repo selected.
  fireEvent.click(screen.getByRole('combobox', { name: 'Repo' }));
  fireEvent.click(screen.getByRole('button', { name: '+ Add repository…' }));
  expect(onRepo).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('combobox', { name: 'Repo' }).textContent).toContain('One');
  const path = screen.getByPlaceholderText('Add repo by path…');
  fireEvent.input(path, { target: { value: '/new' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(onAddRepo).toHaveBeenCalledWith('/new'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(onRefresh).toHaveBeenCalledOnce();
});

it('keeps the add-repository dialog open with the path when adding fails, and cancels it', async () => {
  const onAddRepo = vi.fn(async () => false);
  render(<Toolbar repos={[]} repoId={null} query={{ mode: 'uncommitted' }} branches={null} onRepo={vi.fn()} onQuery={vi.fn()} onAddRepo={onAddRepo} onRefresh={vi.fn()} />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Repo' }));
  fireEvent.click(screen.getByRole('button', { name: '+ Add repository…' }));
  const path = screen.getByPlaceholderText('Add repo by path…') as HTMLInputElement;
  expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.input(path, { target: { value: '  /bad ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(onAddRepo).toHaveBeenCalledWith('/bad'));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(path.value).toBe('  /bad ');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not invent a base when branches are unavailable', () => {
  const onQuery = vi.fn();
  render(<Toolbar repos={[]} repoId={null} query={{ mode: 'uncommitted' }} branches={null} onRepo={vi.fn()} onQuery={onQuery} onAddRepo={vi.fn()} onRefresh={vi.fn()} />);
  expect(screen.queryByTitle('Current branch')).toBeNull();
  fireEvent.click(screen.getByText('Branch vs base'));
  expect(onQuery).toHaveBeenCalledWith({ mode: 'branch', base: undefined });
});

it('lists a recent base once, under Recent', () => {
  render(<Toolbar repos={[]} repoId={null} query={{ mode: 'branch', base: 'main' }} recentBases={['main']} branches={{ local: ['main', 'feat/a'], remote: ['origin/main'], defaultBase: 'main' }} onRepo={vi.fn()} onQuery={vi.fn()} onAddRepo={vi.fn()} onRefresh={vi.fn()} />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Base' }));
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['maindefault', 'feat/a', 'origin/main']);
  expect(screen.getAllByRole('option', { selected: true })).toHaveLength(1);
});

it('names a working tree compared with a stack layer, and goes back to HEAD from it', () => {
  const onQuery = vi.fn();
  render(<Toolbar repos={[]} repoId={null} query={{ mode: 'uncommitted', head: 'feat/1' }} branches={null} onRepo={vi.fn()} onQuery={onQuery} onAddRepo={vi.fn()} onRefresh={vi.fn()} />);
  fireEvent.click(screen.getByText('Working tree vs feat/1'));
  expect(onQuery).toHaveBeenCalledWith({ mode: 'uncommitted' });
});

it('compares a picked stack layer with its own base from the working tree', () => {
  const onQuery = vi.fn();
  const branches = { local: ['main', 'feat/1', 'feat/2'], remote: [], defaultBase: 'main', stack: [
    { name: 'feat/1', base: 'main', commits: 1, current: false },
    { name: 'feat/2', base: 'feat/1', commits: 1, current: true },
  ] };
  render(<Toolbar repos={[]} repoId={null} query={{ mode: 'uncommitted', head: 'feat/2' }} branches={branches} onRepo={vi.fn()} onQuery={onQuery} onAddRepo={vi.fn()} onRefresh={vi.fn()} />);
  fireEvent.click(screen.getByText('Branch vs base'));
  expect(onQuery).toHaveBeenCalledWith({ mode: 'branch', base: 'feat/1', head: 'feat/2' });
});

it('fills the path from the folder picker and keeps it when the picker is cancelled', async () => {
  const onPickRepo = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce('/picked').mockResolvedValueOnce(null);
  render(<Toolbar repos={[]} repoId={null} query={{ mode: 'uncommitted' }} branches={null} onRepo={vi.fn()} onQuery={vi.fn()} onAddRepo={vi.fn()} onPickRepo={onPickRepo} onRefresh={vi.fn()} />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Repo' }));
  fireEvent.click(screen.getByRole('button', { name: '+ Add repository…' }));
  const path = screen.getByPlaceholderText('Add repo by path…') as HTMLInputElement;
  fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
  await waitFor(() => expect(path.value).toBe('/picked'));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Browse…' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
  await waitFor(() => expect(onPickRepo).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Browse…' })).toBeTruthy());
  expect(path.value).toBe('/picked');
});

it('shows the repository name read-only instead of the picker in an agent review', () => {
  render(<Toolbar hideRepo repos={[{ id: 'r1', name: 'checkout', path: '/repos/checkout' }]} repoId="r1" query={{ mode: 'uncommitted' }} branches={null} onRepo={vi.fn()} onQuery={vi.fn()} onAddRepo={vi.fn()} onRefresh={vi.fn()} />);
  expect(screen.queryByRole('combobox', { name: 'Repo' })).toBeNull();
  const name = screen.getByText('checkout');
  expect(name.getAttribute('title')).toBe('/repos/checkout');
});

it('locks the comparison but keeps refresh when the range cannot change', () => {
  const onQuery = vi.fn(); const onRefresh = vi.fn();
  const reason = 'The agent is working on a batch; the compared range can change once it answers.';
  render(
    <CompareBar
      branch="feature" query={{ mode: 'branch', base: 'main' }} branches={{ local: ['main', 'feature'], remote: [], defaultBase: 'main' }}
      onQuery={onQuery} onRefresh={onRefresh} disabled lockedReason={reason}
    />,
  );
  for (const control of [
    screen.getByRole('button', { name: 'Uncommitted vs HEAD' }), screen.getByRole('button', { name: 'Branch vs base' }),
    screen.getByRole('combobox', { name: 'Base' }),
  ]) {
    expect((control as HTMLButtonElement).disabled, control.textContent ?? '').toBe(true);
    expect(control.getAttribute('title')).toBe(reason);
    fireEvent.click(control);
  }
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(onQuery).not.toHaveBeenCalled();
  const refresh = screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement;
  expect(refresh.disabled).toBe(false);
  fireEvent.click(refresh);
  expect(onRefresh).toHaveBeenCalledOnce();
});

it.each([
  ['the checked-out branch', { mode: 'branch' as const, base: 'main' }, 'Comparingfeatureagainstmain'],
  ['a head other than the checked-out branch', { mode: 'branch' as const, base: 'main', head: 'layer' }, 'Comparinglayeragainstmain'],
])('says in words what is compared: %s', (_, query, text) => {
  const view = render(<CompareBar branch="feature" query={query} branches={null} onQuery={vi.fn()} onRefresh={vi.fn()} />);
  expect(view.container.querySelector('.base-picker')?.textContent).toBe(text);
});
