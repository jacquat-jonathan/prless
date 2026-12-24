import { afterEach } from 'vitest';

/**
 * Preact runs the effect cleanups of an unmounted component after the next paint. After the last test of a file that can
 * be too late: jsdom is gone, and a cleanup that uses `document` or `window` fails the run. Mounting a component with an
 * effect inside `act` runs every waiting cleanup at once. This hook runs last, after each file's own `afterEach(cleanup)`.
 */
if (typeof document !== 'undefined') {
  const { h, render } = await import('preact');
  const { useEffect } = await import('preact/hooks');
  const { act } = await import('preact/test-utils');
  const Flush = () => {
    useEffect(() => undefined);
    return null;
  };
  afterEach(async () => {
    const root = document.createElement('div');
    await act(() => render(h(Flush, null), root));
    render(null, root);
  });
}
