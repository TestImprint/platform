const paths = {
  folder: "M3 6a2 2 0 012-2h5l2 3h7a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z",
  library: "M4 4v16M8 4v16M12 8v12M15 4l5 16",
  team: "M16 20v-1a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v1M13 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3.5 3.5 0 0 1 0 7M18 14q3 1 3 5v1",
  review: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5M7.5 10.5l2 2 4-4",
  devices: "M11 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v1M9 17v4m-3 0h6M15 9h7v12h-7zM18 18.5h1",
  operations: "M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  workspace: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
  more: "M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 18h6m-3-3v6",
  admin: "M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5l-8-3ZM9 12l2 2 4-5",
  collapse: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM9 3v18m8-12-3 3 3 3",
  browser: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 9h18M6 6.5h.1M9 6.5h.1",
  hybrid: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 9h18m-11 3-3 2.5 3 2.5m4-5 3 2.5-3 2.5",
  mobile: "M7 2h10q1 0 1 2v16q0 2-1 2H7q-1 0-1-2V4q0-2 1-2ZM11 19h2",
  external: "M14 3h7v7M21 3 10 14M10 5H4v15h15v-6",
  types: "m8 3 6 9H2zM22 16.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0ZM3 15h6v6H3z",
  refresh: "M20 10a8 8 0 0 0-13.7-4L3 9m0-6v6h6M4 14a8 8 0 0 0 13.7 4l3.3-3m0 6v-6h-6",
  next: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  plus: "M12 5v14M5 12h14",
  help: "M9 9a3 3 0 1 1 5 2c-1 1-2 1-2 3M12 17v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  case: "M20 11v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9M8 11l4 4 9-11",
  run: "M6 3l15 9-15 9z",
  suite: "M3 4h18v6H3zM3 14h18v6H3z",
  api: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  record:
    "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  doc: "M12 6C8 3 5 3 2 4v15q5-2 10 1 5-3 10-1V4q-5-2-10 2v14",
  star: "m12 2 3.1 6.4 7 1.1-5.1 5 1.25 7L12 18l-6.25 3.5 1.25-7-5.1-5 7-1.1Z",
  bell: "M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7M10 20q2 3 4 0",
  ai: "M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6m-3-3h6M19 17v4m-2-2h4",
  focus:
    "M9 3H5a2 2 0 0 0-2 2v4m12-6h4a2 2 0 0 1 2 2v4M3 15v4a2 2 0 0 0 2 2h4m6 0h4a2 2 0 0 0 2-2v-4",
  tour: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16.5 7.5l-3 6-6 3 3-6z",
  keyboard:
    "M2 5h20v14H2zM6 9h.3m3 0h.3m3 0h.3m3 0h.3M6 12h.3m3 0h.3m3 0h.3m3 0h.3M8 15h8",
  close: "m6 6 12 12M6 18 18 6",
};
export type IconName = keyof typeof paths;

export default function Icon({
  name,
  filled = false,
}: {
  name: IconName;
  filled?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
