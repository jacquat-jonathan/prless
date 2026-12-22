/** A page checks in every few seconds, less often in a background tab; past this it counts as closed. */
const PAGE_MS = 90_000;

/** The open pages that show new agent reviews themselves, so that a joining agent need not open another tab. */
export function createPresence(clock: () => number = Date.now) {
  const pages = new Map<string, number>();
  return {
    seen: (page: string) => void pages.set(page, clock()),
    left: (page: string) => void pages.delete(page),
    anyOpen() {
      for (const [page, at] of pages) if (clock() - at > PAGE_MS) pages.delete(page);
      return pages.size > 0;
    },
  };
}
export type Presence = ReturnType<typeof createPresence>;
