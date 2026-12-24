import { Button } from "@ui-sdk/react/button";
import type { ReactNode } from "react";
import { Drawer } from "../drawer/DeskDrawer.tsx";
import { FilesPanel } from "../files/FilesPanel.tsx";
import { NameQuestion } from "../files/NameQuestion.tsx";
import { Finder } from "../find/Finder.tsx";
import { Composer } from "../glass/Composer.tsx";
import { Reply } from "../glass/Reply.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { DeskView } from "../sheets/DeskView.tsx";
import { useDesk, useDeskState, useStage, useArrangement } from "./desk-context.ts";
import { LinkQuestion } from "./LinkQuestion.tsx";
import { Notices } from "./Notices.tsx";
import { TopBar } from "./TopBar.tsx";

function EmptyDesk(): ReactNode {
  const desk = useDesk();
  const folder = useDeskState((state) => state.folder);
  const isReady = useDeskState((state) => state.isReady);
  const listsFiles = useDeskState(
    (state) => state.settings.filesOpen && state.folder !== undefined,
  );
  const isWindowEmpty = useArrangement(({ shown }) => shown.length === 0);
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  if (!isReady || !isWindowEmpty || isStashOpen || listsFiles) {
    return null;
  }
  return (
    <div className="empty-desk" data-over-desk>
      <Button className="key" onClick={() => void desk.openFolderDialog()}>
        Open folder <kbd>{shortcutText("openFolder")}</kbd>
      </Button>
      {folder && (
        <Button className="key" onClick={() => desk.state.patch({ finderPage: "files" })}>
          Go to a file <kbd>{shortcutText("goToFile")}</kbd>
        </Button>
      )}
      <Button className="key" onClick={() => void desk.openFileDialog()}>
        Open file <kbd>{shortcutText("open")}</kbd>
      </Button>
      <Button className="key" onClick={() => void desk.createFile()}>
        New file <kbd>{shortcutText("new")}</kbd>
      </Button>
    </div>
  );
}

export function App(): ReactNode {
  const isReady = useDeskState((state) => state.isReady);
  const filesOpen = useDeskState((state) => state.settings.filesOpen);
  const isInCloseUp = useStage((stage) => stage.closeUp !== undefined);
  const calmMotion = useDeskState((state) => state.settings.calmMotion);
  return (
    <div className="window" data-ready={isReady || undefined} data-calm={calmMotion || undefined}>
      <TopBar />
      <div className="desk-row" data-close-up={isInCloseUp || undefined}>
        {filesOpen && <FilesPanel />}
        <DeskView>
          <EmptyDesk />
          <Notices />
          <Reply />
          <Composer />
        </DeskView>
      </div>
      <Finder />
      <Drawer />
      <LinkQuestion />
      <NameQuestion />
    </div>
  );
}
