// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/preact';
import { afterEach, expect, it, vi } from 'vitest';
import { LazyBody } from '../../src/adapters/in/preact/components/LazyBody';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('leaves an offscreen diff collapsed until an observed row approaches the viewport', async () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  let report!: (entries: Pick<IntersectionObserverEntry, 'isIntersecting'>[]) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof report) { report = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  render(<LazyBody><code>diff content</code></LazyBody>);
  expect(observe).toHaveBeenCalledWith(screen.getByText('Loading…'));
  await act(() => report([{ isIntersecting: false }]));
  expect(screen.queryByText('diff content')).toBeNull();
  await act(() => report([{ isIntersecting: true }]));
  expect(screen.getByText('diff content')).toBeTruthy();
  expect(disconnect).toHaveBeenCalled();
});
