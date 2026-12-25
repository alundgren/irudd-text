import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { ReactNode } from "react";
import type { Tool } from "../glass/glass.ts";
import { Icon, type IconName } from "../shared/Icon.tsx";
import { useDesk, useGlass } from "./desk-context.ts";

const TOOLS: readonly (readonly [Tool, IconName, string])[] = [
  ["cursor", "cursor", "Read and type"],
  ["box", "box", "Mark a box"],
  ["arrow", "arrow", "Draw an arrow"],
  ["line", "line", "Draw freely"],
  ["text", "text", "Write a note"],
];

export function MarkTools(): ReactNode {
  const desk = useDesk();
  const tool = useGlass((state) => state.tool);
  return (
    <SegmentedControl
      className="choice tools"
      aria-label="Tool"
      value={tool}
      onValueChange={(next) => desk.chooseTool(next as Tool)}
    >
      <SegmentedControlIndicator className="choice-indicator" />
      {TOOLS.map(([value, icon, name]) => (
        <SegmentedControlItem key={value} value={value} aria-label={name} title={name}>
          <Icon name={icon} />
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
