import type { ReactNode } from "react";

const stroke = (children: ReactNode, width = 1.75) => ({ children, width, fill: false });
const ICONS = {
  plus: stroke(<path d="M12 5v14M5 12h14" />),
  search: stroke(<><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>),
  panel: stroke(<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>),
  menu: stroke(<path d="M4 7h16M4 12h16M4 17h16" />),
  close: stroke(<path d="M6 6l12 12M18 6L6 18" />),
  more: { children: <><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></>, width: 0, fill: true },
  copy: stroke(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" /></>),
  quote: stroke(<path d="M5 5v14M10 7h9M10 12h9M10 17h6" />),
  edit: stroke(<><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></>),
  regenerate: stroke(<><path d="M20 12a8 8 0 1 1-2.3-5.7" /><path d="M20 4v5h-5" /></>),
  shuffle: stroke(<path d="M4 7h3c4.5 0 5.5 10 10 10h3M4 17h3c1.6 0 2.8-1.3 3.8-3M14 7h6M17 4l3 3-3 3M17 14l3 3-3 3" />),
  like: stroke(<><path d="M7.5 11v9H4v-9z" /><path d="M7.5 11l3.6-6.4a1.8 1.8 0 0 1 3.3 1.3L13.6 10h5.1a1.8 1.8 0 0 1 1.8 2.1l-1.2 6.4A1.8 1.8 0 0 1 17.5 20H7.5" /></>),
  dislike: stroke(<><path d="M7.5 13V4H4v9z" /><path d="M7.5 13l3.6 6.4a1.8 1.8 0 0 0 3.3-1.3L13.6 14h5.1a1.8 1.8 0 0 0 1.8-2.1l-1.2-6.4A1.8 1.8 0 0 0 17.5 4H7.5" /></>),
  branch: stroke(<><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="7" r="2" /><path d="M6 7v10M18 9v1a4 4 0 0 1-4 4H6" /></>),
  trash: stroke(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />),
  attach: stroke(<path d="M20 11.5l-8.3 8.3a5 5 0 0 1-7-7l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" />),
  send: stroke(<path d="M12 19V5M6 11l6-6 6 6" />, 2.2),
  stop: { children: <rect x="6" y="6" width="12" height="12" rx="2" />, width: 0, fill: true },
  chevronDown: stroke(<path d="M6 9l6 6 6-6" />, 2),
  chevronUp: stroke(<path d="M6 15l6-6 6 6" />, 2),
  chevronLeft: stroke(<path d="M15 18l-6-6 6-6" />, 2),
  chevronRight: stroke(<path d="M9 6l6 6-6 6" />, 2),
  check: stroke(<path d="M5 12l5 5 9-10" />, 2),
  alert: stroke(<><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.5v.01" /></>),
  terminal: stroke(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 10l3 2-3 2M12 15h5" /></>),
  home: stroke(<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />),
  chat: stroke(<path d="M5 5h14v10H9l-4 4z" />),
  settings: stroke(<><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>),
  back: stroke(<path d="M19 12H5M11 6l-6 6 6 6" />),
  person: stroke(<><circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8" /></>),
  people: stroke(<><circle cx="9" cy="8.5" r="3" /><path d="M3.5 19c.9-2.8 3-4.3 5.5-4.3s4.6 1.5 5.5 4.3" /><circle cx="16.5" cy="9.5" r="2.5" /><path d="M15.8 14.7c2.1.1 3.8 1.5 4.7 4.3" /></>),
  pin: stroke(<path d="M9 4h6M10 4v5.5L7 13h10l-3-3.5V4M12 13v7" />),
  image: stroke(<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="M20.5 16l-5-5-9 8.5" /></>),
  video: stroke(<><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" /><path d="M10 9.5v5l4.5-2.5z" /></>),
  folder: stroke(<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />),
  archive: stroke(<><rect x="3.5" y="4.5" width="17" height="4" rx="1" /><path d="M5 8.5V19h14V8.5M10 12h4" /></>),
  star: stroke(<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.3L12 16l-4.9 2.6 1.1-5.3-4-3.7 5.4-.6z" />),
  download: stroke(<path d="M12 4v11M7 10l5 5 5-5M5 20h14" />),
  upload: stroke(<path d="M12 20V9M7 14l5-5 5 5M5 4h14" />),
  refresh: stroke(<><path d="M20 12a8 8 0 1 1-2.3-5.7" /><path d="M20 4v5h-5" /></>),
  compact: stroke(<path d="M4 7h16M7 12h10M10 17h4" />),
  label: stroke(<><path d="M4 12V5h7l9 9-7 7z" /><circle cx="8" cy="9" r="1.2" /></>),
  pause: stroke(<path d="M9 6v12M15 6v12" />),
  play: stroke(<path d="M8 5.5v13l10-6.5z" />),
  lock: stroke(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  info: stroke(<><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.01" /></>),
  expand: stroke(<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />),
  calendar: stroke(<><rect x="4" y="5.5" width="16" height="14.5" rx="2.5" /><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" /></>),
  reply: stroke(<path d="M10 7.5L5 12.5l5 5M5.5 12.5H14a5 5 0 0 1 5 5V19" />),
  clock: stroke(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>),
  dot: { children: <circle cx="12" cy="12" r="4.5" />, width: 0, fill: true },
  flag: stroke(<path d="M6 21V4M6 4.5h11l-2.5 4 2.5 4H6" />),
  filter: stroke(<path d="M4 5.5h16l-6.2 7.3V18l-3.6 1.8v-7z" />),
  ban: stroke(<><circle cx="12" cy="12" r="8" /><path d="M6.4 6.4l11.2 11.2" /></>),
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  const icon = ICONS[name];
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill={icon.fill ? "currentColor" : "none"} stroke={icon.fill ? "none" : "currentColor"} strokeWidth={icon.width} strokeLinecap="round" strokeLinejoin="round">{icon.children}</svg>;
}
