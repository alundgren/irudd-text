import type { DocumentUri } from "@irudd-text/core";
import type { KeyboardEvent, ReactNode } from "react";
import { useArrangement, useDesk, useStage } from "../app/desk-context.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { mateOf } from "./arrangement.ts";

const KEY_DIRECTIONS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

export function SheetEdge({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const { stage } = useDesk();
  const mateUri = useArrangement((arrangement) => mateOf(arrangement, uri));
  const isLeft = useArrangement(({ shown }) => shown[0] === uri);
  const isStashOpen = useStage((view) => view.isStashOpen);
  if (isStashOpen || !isLeft || mateUri === undefined) {
    return null;
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const direction = KEY_DIRECTIONS[event.key];
    if (direction !== undefined) {
      event.preventDefault();
      stage.nudgeShare(direction);
    }
  };
  return (
    <div
      className="sheet-edge"
      data-sheet-edge
      role="separator"
      aria-orientation="vertical"
      aria-label={`Between ${fileNameOf(uri)} and ${fileNameOf(mateUri)}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
    />
  );
}
