import {
  Menu,
  MenuContent,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { useSyncExternalStore, type ReactNode } from "react";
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

const tooNarrowForAllTools = window.matchMedia("(max-width: 600px)");

function onWidthChange(notify: () => void): () => void {
  tooNarrowForAllTools.addEventListener("change", notify);
  return () => tooNarrowForAllTools.removeEventListener("change", notify);
}

interface ToolsProps {
  readonly tool: Tool;
  readonly onChoose: (tool: Tool | null) => void;
}

function ToolMenu({ tool, onChoose }: ToolsProps): ReactNode {
  const [, icon, name] = TOOLS.find(([value]) => value === tool)!;
  return (
    <Menu>
      <MenuTrigger
        className="key tool-key"
        aria-label={`Tool: ${name}`}
        title={name}
        data-marking={tool !== "cursor" || undefined}
      >
        <Icon name={icon} />
        <Icon name="down" />
      </MenuTrigger>
      <MenuContent className="menu">
        <MenuRadioGroup value={tool} onValueChange={onChoose}>
          {TOOLS.map(([value, itemIcon, itemName]) => (
            <MenuRadioItem key={value} value={value} closeOnSelect>
              <Icon name={itemIcon} />
              {itemName}
              <MenuItemIndicator className="menu-check">
                <Icon name="check" />
              </MenuItemIndicator>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

function ToolChoice({ tool, onChoose }: ToolsProps): ReactNode {
  return (
    <SegmentedControl
      className="choice tools"
      aria-label="Tool"
      value={tool}
      onValueChange={onChoose}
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

export function MarkTools(): ReactNode {
  const desk = useDesk();
  const tool = useGlass((state) => state.tool);
  const isNarrow = useSyncExternalStore(onWidthChange, () => tooNarrowForAllTools.matches);
  const Tools = isNarrow ? ToolMenu : ToolChoice;
  return <Tools tool={tool} onChoose={(next) => next && desk.chooseTool(next)} />;
}
