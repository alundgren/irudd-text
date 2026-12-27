import { Button } from "@ui-sdk/react/button";
import { useState, type ReactNode } from "react";
import { Icon } from "../shared/Icon.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { stashOf } from "../sheets/arrangement.ts";
import { toggleFileList } from "./close-up.ts";
import {
  useArrangement,
  useCanMark,
  useDesk,
  useDeskState,
  useIsOnNewEmptyFile,
  useStage,
} from "./desk-context.ts";
import { LazyMarkTools } from "./lazy-views.ts";

function MarkToolsSlot(): ReactNode {
  const desk = useDesk();
  const hasSheets = useArrangement(({ sheets }) => sheets.length > 0);
  const canMark = useCanMark();
  if (!canMark) {
    return null;
  }
  return (
    <>
      {hasSheets && <LazyMarkTools.Component />}
      <IconButton
        icon="message"
        name="Write to the agent"
        className="message-agent"
        onPress={() => {
          desk.leaveStash();
          desk.glass.writeToAgent(true);
        }}
      />
    </>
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
      <Icon name="stash" />
      <span className="stash-word">Stash</span>{" "}
      <span key={count} className="stash-count" data-news={counted.isNews || undefined}>
        {count}
      </span>
    </Button>
  );
}

export function TopBar(): ReactNode {
  const desk = useDesk();
  const isInCloseUp = useStage((stage) => stage.closeUp !== undefined);
  const isShown = useDeskState((state) => state.settings.filesOpen) && !isInCloseUp;
  const isOnNewEmptyFile = useIsOnNewEmptyFile();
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
        <IconButton
          icon="search"
          name="Go to a file"
          className="find-file"
          hint={shortcutText("goToFile")}
          onPress={() => desk.state.patch({ finderPage: "files" })}
        />
        <IconButton
          icon="plus"
          name="New file"
          className="new-file"
          isDisabled={isOnNewEmptyFile}
          hint={shortcutText("new")}
          onPress={() => void desk.createFile()}
        />
      </div>
      <div className="bar-group bar-middle">
        <MarkToolsSlot />
        <StashButton />
      </div>
      <div className="bar-group bar-end">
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
