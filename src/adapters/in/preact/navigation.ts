/** Moving around the diff from the keyboard. Positions are read from the page, so they follow
 *  whatever is rendered: collapsed files, filtered comments, either layout. */

/** Height of the sticky top bar: content scrolled above it is out of sight. */
function topOffset(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 0;
}

const top = (el: Element) => el.getBoundingClientRect().top;

export function fileSections(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('section.file[id^="file-"]'));
}

/** The file being read: the last one whose top has reached the top bar, else the first one. */
export function currentFileSection(): HTMLElement | null {
  const sections = fileSections();
  const line = topOffset() + 1;
  return sections.filter((s) => top(s) <= line).at(-1) ?? sections[0] ?? null;
}

/** The index of a file section in the diff's file list (its id is file-<index>). */
export const fileIndex = (section: HTMLElement) => Number(section.id.slice('file-'.length));

/** Scroll the next (or previous) file's header to the top. Returns false when there is none. */
export function jumpToFile(direction: 1 | -1): boolean {
  const sections = fileSections();
  const line = topOffset();
  const target = direction === 1 ? sections.find((s) => top(s) > line + 1) : sections.filter((s) => top(s) < line - 1).at(-1);
  target?.scrollIntoView({ block: 'start' });
  return !!target;
}

/** Scroll a file's header to the top, by its index in the diff. */
export function jumpToFileIndex(index: number): void {
  document.getElementById(`file-${index}`)?.scrollIntoView({ block: 'start' });
}

/** Bring the next (or previous) comment to the middle of the screen and flash it. Returns false when there is none. */
export function jumpToComment(direction: 1 | -1): boolean {
  const comments = Array.from(document.querySelectorAll<HTMLElement>('.comment'));
  const middle = window.innerHeight / 2;
  const target = direction === 1 ? comments.find((c) => top(c) > middle + 1) : comments.filter((c) => top(c) < middle - 1).at(-1);
  if (!target) return false;
  target.scrollIntoView({ block: 'center' });
  target.animate?.([{ boxShadow: '0 0 0 3px var(--accent)' }, { boxShadow: '0 0 0 3px transparent' }], { duration: 1200, easing: 'ease-out' });
  return true;
}
