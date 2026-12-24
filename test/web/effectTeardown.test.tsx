// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import { useEffect } from 'preact/hooks';

afterEach(cleanup);

const calls: string[] = [];

function Listener() {
  useEffect(() => {
    calls.push('effect');
    return () => { calls.push('cleanup'); };
  }, []);
  return null;
}

// Preact runs these cleanups after the next paint, by when jsdom may be gone. test/setup.ts runs them before the test ends.
it('mounts a component with an effect', () => {
  render(<Listener />);
  expect(calls).toEqual(['effect']);
});

it('starts after the effect cleanups of the test before it', () => {
  expect(calls).toEqual(['effect', 'cleanup']);
});
