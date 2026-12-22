import { Button } from "@ui-sdk/react/button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { ReactNode } from "react";
import { describeAgents } from "../glass/agent-status.ts";
import type { Tool } from "../glass/glass.ts";
import { Icon, type IconName } from "../shared/Icon.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import type { Distance } from "../strip/strip-layout.ts";
import { useDesk, useDeskState, useGlass, useStage, useStrip } from "./desk-context.ts";

const FOLDERS_IN_MENU = 8;

const TOOLS: readonly (readonly [Tool, IconName, string])[] = [
  ["cursor", "cursor", "Read and type"],
  ["box", "box", "Mark a box"],
  ["arrow", "arrow", "Draw an arrow"],
  ["line", "line", "Draw freely"],
  ["text", "text", "Write a note"],
];

function lastPartOf(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part.length > 0) ?? path;
}

function FolderMenu(): ReactNode {
  const desk = useDesk();
  const folder = useDeskState((state) => state.folder);
  const recentFolders = useDeskState((state) => state.recentFolders);
  const others = recentFolders
    .filter((known) => known.folderId !== folder?.folderId)
    .slice(0, FOLDERS_IN_MENU);
  const runAction = (action: string): void => {
    const chosen = others.find((known) => known.folderId === action);
    if (chosen) {
      void desk.openFolder(chosen);
    } else if (action === "open-folder") {
      void desk.openFolderDialog();
    } else {
      void desk.openFileDialog();
    }
  };
  return (
    <Menu onAction={runAction}>
      <MenuTrigger className="folder-button" title={folder?.rootPath}>
        {folder ? lastPartOf(folder.rootPath) : "No folder"}
        <Icon name="next" />
      </MenuTrigger>
      <MenuContent className="menu">
        {others.map((known) => (
          <MenuItem key={known.folderId} value={known.folderId} title={known.rootPath}>
            {lastPartOf(known.rootPath)}
          </MenuItem>
        ))}
        {others.length > 0 && <MenuSeparator />}
        <MenuItem value="open-folder">Open folder</MenuItem>
        <MenuItem value="open-file">Open file</MenuItem>
      </MenuContent>
    </Menu>
  );
}

function MarkTools(): ReactNode {
  const { glass } = useDesk();
  const tool = useGlass((state) => state.tool);
  const hasMarks = useGlass((state) => state.drafts.length + state.questions.length > 0);
  const hasAgent = useDeskState((state) => state.presence.agents.length > 0);
  const hasSheets = useStrip((strip) => strip.sheets.length > 0);
  if (!hasSheets || (!hasAgent && !hasMarks && tool === "cursor")) {
    return null;
  }
  return (
    <SegmentedControl
      className="choice tools"
      aria-label="Tool"
      value={tool}
      onValueChange={(next) => glass.choose(next as Tool)}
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

function DistanceChoice(): ReactNode {
  const desk = useDesk();
  const distance = useStage((stage) => stage.distance);
  const isReading = useStage((stage) => stage.readingUri !== undefined);
  const hasSheets = useStrip((strip) => strip.sheets.length > 0);
  if (!hasSheets) {
    return null;
  }
  return (
    <SegmentedControl
      className="choice"
      aria-label="How close to look"
      value={isReading ? "read" : distance}
      onValueChange={(next) => {
        if (next === "read") {
          desk.toggleRead();
        } else {
          desk.stage.lookFrom(next as Distance);
        }
      }}
    >
      <SegmentedControlIndicator className="choice-indicator" />
      <SegmentedControlItem value="overview">All</SegmentedControlItem>
      <SegmentedControlItem value="outline">Outline</SegmentedControlItem>
      <SegmentedControlItem value="text">Strip</SegmentedControlItem>
      <SegmentedControlItem value="read">Read</SegmentedControlItem>
    </SegmentedControl>
  );
}

function AgentButton(): ReactNode {
  const desk = useDesk();
  const presence = useDeskState((state) => state.presence);
  const questions = useGlass((state) => state.questions);
  const unseen = useGlass((state) => state.unseenAnswerIds);
  const status = describeAgents(presence, questions, unseen.size);
  const press = (): void => {
    const [answerId] = unseen;
    if (answerId !== undefined) {
      desk.goToAnswer(answerId);
      desk.glass.answersSeen([answerId]);
    } else if (status.mood === "calm") {
      desk.glass.writeToAgent(true);
    } else {
      desk.state.patch({ drawerPage: "agent" });
    }
  };
  return (
    <Button
      className="agent-button"
      data-mood={status.mood}
      title={status.mood === "calm" ? "Write to the agent" : undefined}
      onClick={press}
    >
      <span aria-live="polite">{status.words}</span>
    </Button>
  );
}

export function TopBar(): ReactNode {
  const desk = useDesk();
  const filesOpen = useDeskState((state) => state.settings.filesOpen);
  const drawerPage = useDeskState((state) => state.drawerPage);
  return (
    <header className="top-bar">
      <div className="bar-group">
        <Button
          className="key icon-key"
          aria-label="Files"
          aria-pressed={filesOpen}
          title={`Files  ${shortcutText("toggleFiles")}`}
          onClick={() => desk.changeSettings({ filesOpen: !filesOpen })}
        >
          <Icon name="files" />
        </Button>
        <FolderMenu />
        <IconButton
          icon="search"
          name="Go to a file"
          hint={shortcutText("goToFile")}
          onPress={() => desk.state.patch({ finderPage: "files" })}
        />
        <IconButton
          icon="plus"
          name="New file"
          hint={shortcutText("new")}
          onPress={() => void desk.createFile()}
        />
      </div>
      <div className="bar-group bar-middle">
        <MarkTools />
        <DistanceChoice />
      </div>
      <div className="bar-group bar-end">
        <AgentButton />
        <IconButton
          icon="menu"
          name="Drawer"
          hint={shortcutText("toggleDrawer")}
          onPress={() => desk.state.patch({ drawerPage: drawerPage ? undefined : "agent" })}
        />
      </div>
    </header>
  );
}
