import type { ReactNode } from "react";

const SHAPES = {
  files: "M3 4h6l1.5 2H17v10H3zM3 8.5h14",
  plus: "M10 4v12M4 10h12",
  less: "M4 10h12",
  cursor: "M5 3l10 7.5-4.6.7L13 16l-2 .9-2.4-4.7L5 15z",
  box: "M3.5 5h13v10h-13z",
  arrow: "M4 16L16 4M8 4h8v8",
  line: "M3 14c3-9 5-9 6-4s3 5 8-4",
  text: "M5 5h10M10 5v11",
  close: "M5 5l10 10M15 5L5 15",
  keep: "M7 3h6l-1 5 3 3H5l3-3zM10 11v6",
  send: "M3 10L17 3l-4 14-3.5-5.5z",
  menu: "M4 6h12M4 10h12M4 14h12",
  search: "M9 4a5 5 0 1 0 0 10A5 5 0 1 0 9 4M12.7 12.7L17 17",
  wipe: "M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11",
  next: "M8 4l6 6-6 6",
  previous: "M12 4l-6 6 6 6",
  read: "M10 5C8 3.8 5.500 3.500 3 4v11c2.500-.5 5-.2 7 1 2-1.200 4.500-1.500 7-1V4c-2.500-.5-5-.2-7 1zM10 5v11",
  check: "M4 10.500l4 4L16 6",
} as const;

export type IconName = keyof typeof SHAPES;

export function Icon({ name }: { readonly name: IconName }): ReactNode {
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d={SHAPES[name]} />
    </svg>
  );
}
