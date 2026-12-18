import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';

/** Renders its children only once it has scrolled near the viewport (lazy rendering for big diffs). */
export function LazyBody({ children }: { children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !ref.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '800px' },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [visible]);
  return visible ? <>{children}</> : <div ref={ref} class="placeholder-body">Loading…</div>;
}
