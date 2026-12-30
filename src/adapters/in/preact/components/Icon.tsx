/** Small line icons, drawn with the text colour. They are decorative: the control that holds one names itself. */
const PATHS = {
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14z M20 20l-4-4',
  refresh: 'M20 11a8 8 0 0 0-14.9-3.5 M4 4v4h4 M4 13a8 8 0 0 0 14.9 3.5 M20 20v-4h-4',
  settings: 'M4 6h10 M18 6h2 M16 4v4 M4 12h4 M12 12h8 M10 10v4 M4 18h12 M20 18h0 M18 16v4',
  help: 'M12 21a9 9 0 1 0 0-18a9 9 0 0 0 0 18z M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6 M12 17h.01',
  copy: 'M9 9h10v11H9z M5 15H4V4h11v1',
  comment: 'M4 5h16v11H9l-5 4z',
  chevron: 'M6 9l6 6l6-6',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  expand: 'M12 4v16 M8 8l4-4l4 4 M8 16l4 4l4-4',
  sidebar: 'M4 5h16v14H4z M9 5v14',
  invite: 'M9 11a4 4 0 1 0 0-8a4 4 0 0 0 0 8z M3 20a6 6 0 0 1 12 0 M19 8v6 M16 11h6',
  history: 'M4 12a8 8 0 1 0 2.5-5.8 M4 4v4h4 M12 8v4l3 2',
  editor: 'M14 5h5v5 M19 5l-8 8 M17 14v5H5V7h5',
  send: 'M21 3L10 14 M21 3l-7 18l-4-7l-7-4z',
  'close-review': 'M12 21a9 9 0 1 0 0-18a9 9 0 0 0 0 18z M8 12.5l3 3l5-6',
  branch: 'M6 8a2 2 0 1 0 0-4a2 2 0 0 0 0 4z M6 20a2 2 0 1 0 0-4a2 2 0 0 0 0 4z M18 10a2 2 0 1 0 0-4a2 2 0 0 0 0 4z M6 8v8 M18 10c0 4-12 2-12 6',
  commit: 'M12 15a3 3 0 1 0 0-6a3 3 0 0 0 0 6z M3 12h6 M15 12h6',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg class={`icon icon-${name}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
