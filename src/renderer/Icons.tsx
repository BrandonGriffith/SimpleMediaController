const PATHS = {
  library: 'M4 5v14M8.5 5v14M13 5.5l5.5 13',
  music: 'M9 17.5V5.5l10-2v12M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  video: 'M3.5 5.5h17v13h-17zM10 9.2v5.6l4.8-2.8z',
  star: 'm12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z',
  clock: 'M12 7.5V12l3 2M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0Z',
  history: 'M4 4.5V9h4.5M4.3 9A8.5 8.5 0 1 1 3.5 12M12 8v4.3l3 1.7',
  playlist: 'M4 6.5h16M4 12h9M4 17.5h9M16.5 11.5v7l5-3.5z',
  folder: 'M3.5 18.5v-13h6l2 2.5h9v10.5z',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M19.5 5v4.5H15M19 9.5A8 8 0 1 0 20 13',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M17 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  play: 'M7.5 5v14l11-7z',
  shuffle: 'M3.5 7h3C12 7 11 17 16.5 17h4M3.5 17h3c2 0 3-1.3 3.9-2.9M13 9.8C13.8 8.2 14.7 7 16.5 7h4M18 4.5 20.5 7 18 9.5M18 14.5l2.5 2.5-2.5 2.5',
  search: 'm20 20-4.7-4.7M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z',
  list: 'M4 6.5h16M4 12h16M4 17.5h16',
  grid: 'M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z',
  big: 'M4.5 4.5h15v15h-15zM4.5 15.5l4-4 3.5 3.5 2.5-2.5 5 5',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  right: 'm9.5 6 6 6-6 6',
  open: 'm7 10 5 5 5-5',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  close: 'm6 6 12 12M18 6 6 18',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5',
  panel: 'M3.5 5h17v14h-17zM9.5 5v14',
};
export type IconName = keyof typeof PATHS;

export function Icon({ name, filled }: { name: IconName; filled?: boolean }) {
  return (
    <svg className={`icon icon-${name}${filled ? ' filled' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
