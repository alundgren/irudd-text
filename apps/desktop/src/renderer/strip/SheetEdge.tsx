import type { DocumentUri } from "@irudd-text/core";
import type { KeyboardEvent, ReactNode } from "react";
import { useDesk, useStage, useStrip } from "../app/desk-context.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { mateOf, sheetAt } from "./strip-model.ts";

const KEY_DIRECTIONS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

export function SheetEdge({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const desk = useDesk();
  const mateUri = useStrip((strip) => mateOf(strip, uri)?.uri);
  const isLeft = useStrip((strip) => sheetAt(strip, uri)?.shareWithNext !== undefined);
  const isOverview = useStage((stage) => stage.isOverview);
  if (isOverview || (mateUri !== undefined && !isLeft)) {
    return null;
  }
  const name = fileNameOf(uri);
  const onKeyDown = (event: KeyboardEvent): void => {
    const direction = KEY_DIRECTIONS[event.key];
    if (direction !== undefined) {
      event.preventDefault();
      desk.stage.nudgeWidth(uri, direction);
    }
  };
  return (
    <div
      className="sheet-edge"
      data-sheet-edge
      data-middle={mateUri !== undefined || undefined}
      role="separator"
      aria-orientation="vertical"
      aria-label={
        mateUri === undefined ? `Width of ${name}` : `Between ${name} and ${fileNameOf(mateUri)}`
      }
      tabIndex={0}
      onKeyDown={onKeyDown}
    />
  );
}
