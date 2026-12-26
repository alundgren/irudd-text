import { Button } from "@ui-sdk/react/button";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { describeAgents } from "../glass/agent-status.ts";
import { lastNameIn } from "../shared/file-names.ts";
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
  useGlass,
  useStage,
} from "./desk-context.ts";
import type { FolderMenuOpenRequest } from "./FolderMenuPopup.tsx";
import { LazyFolderMenuPopup, LazyMarkTools } from "./lazy-views.ts";

function FolderMenu(): ReactNode {
  const folder = useDeskState((state) => state.folder);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpenOnPointerDown = useRef(false);
  const pointerPressId = useRef(0);
  const [openRequest, setOpenRequest] = useState<FolderMenuOpenRequest>();

  const openMenu = (focus: FolderMenuOpenRequest["focus"], event?: Event): void => {
    wasOpenOnPointerDown.current = false;
    if (trigger.current) {
      setOpenRequest({ anchor: trigger.current, focus, event });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openMenu(event.key === "ArrowUp" ? "last" : "first", event.nativeEvent);
    }
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="key folder-button"
        aria-haspopup="menu"
        aria-expanded={openRequest !== undefined}
        title={folder?.rootPath}
        onPointerDown={() => {
          const isOpen = openRequest !== undefined;
          const pressId = ++pointerPressId.current;
          wasOpenOnPointerDown.current = isOpen;
          if (isOpen) {
            const clear = (): void => {
              window.removeEventListener("pointerup", clear);
              window.removeEventListener("pointercancel", clear);
              setTimeout(() => {
                if (pointerPressId.current === pressId) {
                  wasOpenOnPointerDown.current = false;
                }
              }, 0);
            };
            window.addEventListener("pointerup", clear);
            window.addEventListener("pointercancel", clear);
          }
        }}
        onPointerCancel={() => {
          wasOpenOnPointerDown.current = false;
        }}
        onClick={(event) => {
          const isPointer = event.detail !== 0;
          const suppress = isPointer && wasOpenOnPointerDown.current;
          wasOpenOnPointerDown.current = false;
          if (suppress) {
            return;
          }
          openMenu(isPointer ? "popup" : "first", event.nativeEvent);
        }}
        onKeyDown={onKeyDown}
      >
        <span>{folder ? lastNameIn(folder.rootPath) : "No folder"}</span>
        <Icon name="down" />
      </button>
      {openRequest !== undefined && (
        <LazyFolderMenuPopup.Component
          request={openRequest}
          onClose={() => setOpenRequest(undefined)}
        />
      )}
    </>
  );
}

function MarkToolsSlot(): ReactNode {
  const hasSheets = useArrangement(({ sheets }) => sheets.length > 0);
  const canMark = useCanMark();
  return hasSheets && canMark ? <LazyMarkTools.Component /> : null;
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
      className={status.mood === "news" ? "key go agent-button" : "key agent-button"}
      data-mood={status.mood}
      title={writesOnPress ? "Write to the agent" : status.words}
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
          className="find-file"
          hint={shortcutText("goToFile")}
          onPress={() => desk.state.patch({ finderPage: "files" })}
        />
        <IconButton
          icon="plus"
          name="New file"
          className="new-file"
          hint={shortcutText("new")}
          onPress={() => void desk.createFile()}
        />
      </div>
      <div className="bar-group bar-middle">
        <MarkToolsSlot />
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
