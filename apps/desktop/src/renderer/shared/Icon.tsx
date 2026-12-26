import type { ReactNode } from "react";
import { ICONS, type IconName } from "./icons.ts";

export type { IconName } from "./icons.ts";

export function Icon({ name }: { readonly name: IconName }): ReactNode {
  const { frame, path } = ICONS[name];
  return (
    <svg className="icon" viewBox={frame} aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
