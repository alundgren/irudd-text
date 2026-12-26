import { Button } from "@ui-sdk/react/button";
import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon.tsx";

export interface IconButtonProps {
  readonly icon: IconName;
  readonly name: string;
  readonly hint?: string | undefined;
  readonly isSmall?: boolean;
  readonly className?: string | undefined;
  readonly onPress: () => void;
}

export function IconButton({
  icon,
  name,
  hint,
  isSmall = false,
  className = "",
  onPress,
}: IconButtonProps): ReactNode {
  return (
    <Button
      className={`key icon-key ${isSmall ? "small-key" : ""} ${className}`.trim()}
      aria-label={name}
      title={hint === undefined ? name : `${name}  ${hint}`}
      onClick={onPress}
    >
      <Icon name={icon} />
    </Button>
  );
}
