import { Button } from "@ui-sdk/react/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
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
    <Tooltip>
      <TooltipTrigger
        render={<Button className={className ?? "key icon-key"} onClick={onPress} />}
        aria-label={name}
      >
        <Icon name={icon} />
      </TooltipTrigger>
      <TooltipContent side="bottom" className="tip">
        {hint === undefined ? name : `${name}  ${hint}`}
      </TooltipContent>
    </Tooltip>
  );
}
