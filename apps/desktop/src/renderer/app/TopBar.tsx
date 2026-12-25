import { Button } from "@ui-sdk/react/button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { useState, type ReactNode } from "react";
import { lastNameIn } from "../shared/file-names.ts";
import { describeAgents } from "../glass/agent-status.ts";
import type { Tool } from "../glass/glass.ts";
import { Icon, type IconName } from "../shared/Icon.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { stashOf } from "../sheets/arrangement.ts";
import { toggleFileList } from "./close-up.ts";
import {
  useArrangement,
  useCanMark,
  useDesk,
  useDeskState,
  useGlass,
  useStage,
} from "./desk-context.ts";

const FOLDERS_IN_MENU = 8;

const TOOLS: readonly (readonly [Tool, IconName, string])[] = [
  ["cursor", "cursor", "Read and type"],
  ["box", "box", "Mark a box"],
  ["arrow", "arrow", "Draw an arrow"],
  ["line", "line", "Draw freely"],
  ["text", "text", "Write a note"],
];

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
        {folder ? lastNameIn(folder.rootPath) : "No folder"}
        <Icon name="next" />
      </MenuTrigger>
      <MenuContent className="menu">
        {others.map((known) => (
          <MenuItem key={known.folderId} value={known.folderId} title={known.rootPath}>
            {lastNameIn(known.rootPath)}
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
  const desk = useDesk();
  const tool = useGlass((state) => state.tool);
  const hasSheets = useArrangement(({ sheets }) => sheets.length > 0);
  const canMark = useCanMark();
  if (!hasSheets || !canMark) {
    return null;
  }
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

function StashButton(): ReactNode {
  const desk = useDesk();
  const isOpen = useStage((view) => view.isStashOpen);
  const hasSheets = useArrangement(({ sheets }) => sheets.length > 0);
  const count = useArrangement((arrangement) => stashOf(arrangement).length);
  const isReady = useDeskState((state) => state.isReady);
  const [counted, setCounted] = useState({ count, isNews: false });
  if (counted.count !== count) {
    setCounted({ count, isNews: isReady });
  }
  if (!hasSheets && !isOpen) {
    return null;
  }
  return (
    <Button
      className="key stash-button"
      aria-pressed={isOpen}
      title={shortcutText(isOpen ? "backToFiles" : "stash")}
      onClick={() => (isOpen ? desk.leaveStash() : desk.openStash())}
    >
      Stash{" "}
      <span key={count} className="stash-count" data-news={counted.isNews || undefined}>
        {count}
      </span>
    </Button>
  );
}

function AgentButton(): ReactNode {
  const desk = useDesk();
  const presence = useDeskState((state) => state.presence);
  const questions = useGlass((state) => state.questions);
  const canMark = useCanMark();
  const unseen = useGlass((state) => state.unseenAnswerIds);
  const status = describeAgents(presence, questions, unseen.size);
  const writesOnPress = status.mood === "calm" && canMark;
  const press = (): void => {
    const [answerId] = unseen;
    if (answerId !== undefined) {
      desk.goToAnswer(answerId);
    } else if (writesOnPress) {
      desk.leaveStash();
      desk.glass.writeToAgent(true);
    } else {
      desk.state.patch({ drawerPage: "agent" });
    }
  };
  return (
    <Button
      className="agent-button"
      data-mood={status.mood}
      title={writesOnPress ? "Write to the agent" : undefined}
      onClick={press}
    >
      <span aria-live="polite">{status.words}</span>
    </Button>
  );
}

export function TopBar(): ReactNode {
  const desk = useDesk();
  const isInCloseUp = useStage((stage) => stage.closeUp !== undefined);
  const isShown = useDeskState((state) => state.settings.filesOpen) && !isInCloseUp;
  return (
    <header className="top-bar">
      <div className="bar-group">
        <Button
          className="key icon-key"
          aria-label="Files"
          aria-pressed={isShown}
          title={`Files  ${shortcutText("toggleFiles")}`}
          onClick={() => toggleFileList(desk)}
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
        <StashButton />
      </div>
      <div className="bar-group bar-end">
        <AgentButton />
        <IconButton
          icon="menu"
          name="Drawer"
          hint={shortcutText("toggleDrawer")}
          onPress={() => desk.toggleDrawer()}
        />
      </div>
    </header>
  );
}
