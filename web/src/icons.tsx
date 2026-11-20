import type { ReactElement } from "react";
const outlines: Record<string, string> = {
  file: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h5",
  phone: "M6 3.5h2l2 4-2.1 2a13 13 0 0 0 6.6 6.6l2-2.1 4 2v2c0 1.7-1.4 3.1-3.2 2.8C10.2 19.8 4.2 13.8 3.2 6.7 3 4.9 4.3 3.5 6 3.5z",
  "arrow-left": "M20 12H4 M10 6l-6 6 6 6",
  check: "m4.5 12 5 5 10-11",
  "chevron-down": "m6 9 6 6 6-6",
  "chevron-right": "m9 5 7 7-7 7",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0z M12 7v5l3.5 2",
  edit: "m14.5 5.5 4 4 M4 20l4.5-1 12-12a1.5 1.5 0 0 0 0-2.1l-1.4-1.4a1.5 1.5 0 0 0-2.1 0l-12 12z",
  quote: "M4 13h5v7H3v-6c0-4 1.8-7.5 6-9 M15 13h5v7h-6v-6c0-4 1.8-7.5 6-9",
  save: "M4 3.5h13l3 3V20H4z M8 3.5v5h7v-5 M8 20v-7h8v7",
  "arrow-up-right": "m5 19 14-14 M8 5h11v11",
  message: "M20 15a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z M8 9h8 M8 13h5",
  close: "m6 6 12 12 M18 6 6 18",
  calendar: "M5 5h14a1.5 1.5 0 0 1 1.5 1.5v12A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5v-12A1.5 1.5 0 0 1 5 5z M8 3v4 M16 3v4 M4 10h16 M8 14h3",
  headphones: "M4 14v-3a8 8 0 0 1 16 0v3 M4 12h4v8H6a2 2 0 0 1-2-2z M20 12h-4v8h2a2 2 0 0 0 2-2z",
  plus: "M12 4v16 M4 12h16",
  people: "M14 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0z M3.5 20v-1.5A5.5 5.5 0 0 1 9 13h3a5.5 5.5 0 0 1 5.5 5.5V20 M17 5.2a3.5 3.5 0 0 1 0 6.6 M20.5 20v-2a5.5 5.5 0 0 0-2.1-4.3",
  search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0z M15.3 15.3l5.2 5.2",
  inbox: "m3 14 3-9h12l3 9v5H3z M3 14h5l1.5 2h5l1.5-2h5",
  grid: "M3.5 3.5h7v7h-7z M13.5 3.5h7v7h-7z M3.5 13.5h7v7h-7z M13.5 13.5h7v7h-7z",
  "phone-in": "M5 4h3l2 4-2 1.8a12.8 12.8 0 0 0 6.3 6.3L16 14l4 2v3c0 1.2-1 2-2.3 1.8C10.2 19.9 4.1 13.8 3.2 6.3 3.1 5 3.8 4 5 4z M20.5 3.5l-6 6 M14.5 5v4.5H19",
  "phone-off": "M6 14.8v3H3v-3.5a2 2 0 0 1 .8-1.6c4.3-3.7 12.1-3.7 16.4 0a2 2 0 0 1 .8 1.6v3.5h-3v-3a15 15 0 0 0-12 0z",
  list: "M8.5 6h12 M8.5 12h12 M8.5 18h12 M3.5 6H4 M3.5 12H4 M3.5 18H4",
  link: "m10 13 4-4 M8.7 11.3l-2.4 2.4a3.5 3.5 0 0 0 5 5l3.2-3.1 M15.3 12.7l2.4-2.4a3.5 3.5 0 0 0-5-5l-3.2 3.1",
  mic: "M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5.5 11.5v.5a6.5 6.5 0 0 0 13 0v-.5 M12 18.5V21 M8.5 21h7",
  volume: "M3 9h4l5-4v14l-5-4H3z M15 9a4 4 0 0 1 0 6 M18 6a8.5 8.5 0 0 1 0 12",
  menu: "M3.5 6h17 M3.5 12h17 M3.5 18h17",
  filter: "M3.5 6h17 M6.5 12h11 M9.5 18h5",
  "arrow-right": "M4 12h16 M14 6l6 6-6 6",
  activity: "M2.5 12h4l3-8 5 16 3-8h4",
  history: "M3 4v5h5 M3.8 9A8.5 8.5 0 1 1 4 16 M12 7.5V12l3 2",
  book: "M12 5.5c-2.8-1.6-6.1-2-9-1v14c2.9-1 6.2-.6 9 1 2.8-1.6 6.1-2 9-1v-14c-2.9-1-6.2-.6-9 1z M12 5.5v14",
  "chevron-left": "m15 5-7 7 7 7",
  print: "M7 8V3.5h10V8 M7 17H3.5V9h17v8H17 M7 14.5h10v6H7z M16.5 11.5h1",
  bell: "M5 17c1-.8 1.5-2.4 1.5-4V10a5.5 5.5 0 0 1 11 0v3c0 1.6.5 3.2 1.5 4H5z M10 20a2.5 2.5 0 0 0 4 0 M12 3v1.5",
  "check-circle": "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0z m-13 .2 2.7 2.6 5.4-5.6",
  shield: "m12 3 7.5 3v5c0 4.6-2.7 7.6-7.5 10-4.8-2.4-7.5-5.4-7.5-10V6z M8.5 12l2.5 2.5 4.5-5"
};
export function Icon({
  name,
  size = 18,
  className
}: {
  name: string;
  size?: number;
  className?: string;
}): ReactElement {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className={className} style={{
    flexShrink: 0
  }}>
      <path d={outlines[name] ?? outlines.file} />
    </svg>;
}