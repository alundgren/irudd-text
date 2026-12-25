import type { SheetView } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { ReactNode } from "react";
import { useDesk } from "../app/desk-context.ts";

export function SheetViewChoice({
  uri,
  name,
  view,
}: {
  readonly uri: DocumentUri;
  readonly name: string;
  readonly view: SheetView;
}): ReactNode {
  const desk = useDesk();
  return (
    <SegmentedControl
      className="choice"
      aria-label={`How to show ${name}`}
      value={view}
      onValueChange={(next) => desk.changeView(uri, next as SheetView)}
    >
      <SegmentedControlIndicator className="choice-indicator" />
      <SegmentedControlItem value="text">Text</SegmentedControlItem>
      <SegmentedControlItem value="both">Both</SegmentedControlItem>
      <SegmentedControlItem value="preview">Preview</SegmentedControlItem>
    </SegmentedControl>
  );
}
