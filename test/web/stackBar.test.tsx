// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { StackBar } from '../../src/adapters/in/preact/components/StackBar';

afterEach(cleanup);

describe('StackBar', () => {
  const layers = [
    { name: 'feat/1-types', base: 'main', commits: 1, current: false },
    { name: 'feat/2-api', base: 'feat/1-types', commits: 2, current: true },
    { name: 'feat/3-ui', base: 'feat/2-api', commits: 1, current: false },
  ];

  it('selects individual layers, full stack, and steps with Alt+Arrow keys', () => {
    const onQuery = vi.fn();
    const view = render(
      <StackBar layers={layers} defaultBase="main" query={{ mode: 'uncommitted' }} onQuery={onQuery} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /feat\/1-types/ }));
    expect(onQuery).toHaveBeenLastCalledWith({ mode: 'uncommitted', head: 'feat/1-types' });

    view.rerender(
      <StackBar layers={layers} defaultBase="main" query={{ mode: 'branch', base: 'main' }} onQuery={onQuery} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /feat\/1-types/ }));
    expect(onQuery).toHaveBeenLastCalledWith({ mode: 'branch', base: 'main', head: 'feat/1-types' });

    // The top layer is not checked out: the full stack runs to it, past the current branch.
    fireEvent.click(screen.getByRole('button', { name: 'Full stack' }));
    expect(onQuery).toHaveBeenLastCalledWith({ mode: 'branch', base: 'main', head: 'feat/3-ui' });

    view.rerender(
      <StackBar layers={layers} defaultBase="main" query={{ mode: 'branch', base: 'main', head: 'feat/1-types' }} onQuery={onQuery} />,
    );
    fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true });
    expect(onQuery).toHaveBeenLastCalledWith({ mode: 'branch', base: 'feat/1-types', head: 'feat/2-api' });

    view.rerender(
      <StackBar layers={layers} defaultBase="main" query={{ mode: 'branch', base: 'feat/1-types', head: 'feat/2-api' }} onQuery={onQuery} />,
    );
    fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true });
    expect(onQuery).toHaveBeenLastCalledWith({ mode: 'branch', base: 'main', head: 'feat/1-types' });

    // Stepping past either end does nothing
    view.rerender(
      <StackBar layers={layers} defaultBase="main" query={{ mode: 'branch', base: 'main', head: 'feat/1-types' }} onQuery={onQuery} />,
    );
    fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true });

    // Non-Alt keys and non-arrow keys are ignored
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'a', altKey: true });
    expect(onQuery).toHaveBeenCalledTimes(5);

    // Stepping when no layer is active starts from current layer, keeping the uncommitted scope
    view.rerender(<StackBar layers={layers} defaultBase={null} query={{ mode: 'uncommitted' }} onQuery={onQuery} />);
    fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true });
    expect(onQuery).toHaveBeenLastCalledWith({ mode: 'uncommitted', head: 'feat/3-ui' });

    // Uncommitted scope on a layer: stepping stays uncommitted
    view.rerender(
      <StackBar layers={layers} defaultBase="main" query={{ mode: 'uncommitted', head: 'feat/2-api' }} onQuery={onQuery} />,
    );
    expect(screen.getByRole('button', { name: /feat\/2-api/ }).getAttribute('aria-current')).toBe('step');
    fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true });
    expect(onQuery).toHaveBeenLastCalledWith({ mode: 'uncommitted', head: 'feat/1-types' });
  });

  it('ignores Alt+Arrow while typing in a field', () => {
    const onQuery = vi.fn();
    render(
      <div>
        <textarea aria-label="Comment" />
        <StackBar layers={layers} defaultBase="main" query={{ mode: 'uncommitted' }} onQuery={onQuery} />
      </div>,
    );
    fireEvent.keyDown(screen.getByLabelText('Comment'), { key: 'ArrowLeft', altKey: true });
    expect(onQuery).not.toHaveBeenCalled();
  });

  it('reviews the full stack up to the working tree when the top layer is checked out', () => {
    const onQuery = vi.fn();
    const atTop = layers.map((l) => ({ ...l, current: l.name === 'feat/3-ui' }));
    render(<StackBar layers={atTop} defaultBase="main" query={{ mode: 'branch', base: 'main' }} onQuery={onQuery} />);
    const full = screen.getByRole('button', { name: 'Full stack' });
    expect(full.className).toContain('on');
    fireEvent.click(full);
    expect(onQuery).toHaveBeenCalledWith({ mode: 'branch', base: 'main' });
  });

  it('locks every step and Alt+Arrow when the range cannot change', () => {
    const onQuery = vi.fn();
    render(<StackBar layers={layers} defaultBase="main" query={{ mode: 'branch', base: 'main' }} onQuery={onQuery} disabled lockedReason="Locked for now" />);
    const steps = screen.getAllByRole('button');
    expect(steps).toHaveLength(4);
    for (const step of steps) {
      expect((step as HTMLButtonElement).disabled).toBe(true);
      expect(step.getAttribute('title')).toBe('Locked for now');
    }
    fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true });
    fireEvent.click(steps[0]);
    expect(onQuery).not.toHaveBeenCalled();
  });
});
