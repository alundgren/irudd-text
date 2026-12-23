import { Button } from "@ui-sdk/react/button";
import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon.tsx";

export interface IconButtonProps {
  readonly icon: IconName;
  readonly name: string;
  readonly hint?: string | undefined;
  readonly className?: string | undefined;
  readonly onPress: () => void;
}

export function IconButton({ icon, name, hint, className, onPress }: IconButtonProps): ReactNode {
  return (
    <Button
      className={className ?? "key icon-key"}
      aria-label={name}
      title={hint === undefined ? name : `${name}  ${hint}`}
      onClick={onPress}
    >
      <Icon name={icon} />
    </Button>
  );
}
