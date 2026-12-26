import type { MouseEvent } from "react";

export interface TurnedOffProps {
  readonly disabled: boolean;
  readonly focusableWhenDisabled: true;
  readonly onMouseDown: (event: MouseEvent) => void;
}

export function turnedOffWhen(isOff: boolean): TurnedOffProps {
  return {
    disabled: isOff,
    focusableWhenDisabled: true,
    onMouseDown: (event) => {
      if (isOff) {
        event.preventDefault();
      }
    },
  };
}
