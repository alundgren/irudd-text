import { Input } from "@ui-sdk/react/input";
import type { KeyboardEvent, ReactNode } from "react";
import { useDesk } from "../app/desk-context.ts";
import { IconButton } from "../shared/IconButton.tsx";
import { useStore } from "../shared/store.ts";

export function FindBarContent(): ReactNode {
  const { find } = useDesk();
  const { wanted, spans, currentIndex } = useStore(find.state, (state) => state);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      find.step(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      find.close();
    }
  };
  const isNothingFound = spans.length === 0;
  const found = isNothingFound ? "Not found" : `${currentIndex + 1} of ${spans.length}`;
  return (
    <div className="find-bar" role="search">
      <Input
        autoFocus
        className="well"
        aria-label="Find in this file"
        placeholder="Find in this file"
        value={wanted}
        onFocus={(event) => event.currentTarget.select()}
        onValueChange={(next) => find.look(next)}
        onKeyDown={onKeyDown}
      />
      <span aria-live="polite">{wanted.length === 0 ? "" : found}</span>
      <IconButton
        icon="previous"
        name="Previous"
        isSmall
        isDisabled={isNothingFound}
        onPress={() => find.step(-1)}
      />
      <IconButton
        icon="next"
        name="Next"
        isSmall
        isDisabled={isNothingFound}
        onPress={() => find.step(1)}
      />
      <IconButton icon="close" name="Close find" isSmall onPress={() => find.close()} />
    </div>
  );
}
