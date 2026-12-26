import { Button } from "@ui-sdk/react/button";
import { useEffect, useState, type ReactNode } from "react";
import { FilesPanel } from "../files/FilesPanel.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { DeskView } from "../sheets/DeskView.tsx";
import {
  useArrangement,
  useCanMark,
  useDesk,
  useDeskState,
  useDrafts,
  useGlass,
  useStage,
} from "./desk-context.ts";
import {
  LazyComposer,
  LazyDrawer,
  LazyFinder,
  LazyLinkQuestion,
  LazyNameQuestion,
  LazyReply,
} from "./lazy-views.ts";
import { Notices } from "./Notices.tsx";
import { TopBar } from "./TopBar.tsx";

function DeferredDialog({
  isOpen,
  children,
}: {
  readonly isOpen: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const [hasOpened, setHasOpened] = useState(false);
  if (isOpen && !hasOpened) {
    setHasOpened(true);
  }
  return hasOpened ? children : null;
}

function DeferredDrawer(): ReactNode {
  const isOpen = useDeskState((state) => state.drawerPage !== undefined);
  return (
    <DeferredDialog isOpen={isOpen}>
      <LazyDrawer.Component />
    </DeferredDialog>
  );
}

function DeferredFinder(): ReactNode {
  const isOpen = useDeskState((state) => state.finderPage !== undefined);
  return (
    <DeferredDialog isOpen={isOpen}>
      <LazyFinder.Component />
    </DeferredDialog>
  );
}

function DeferredLinkQuestion(): ReactNode {
  const isOpen = useDeskState((state) => state.linkToConfirm !== undefined);
  return (
    <DeferredDialog isOpen={isOpen}>
      <LazyLinkQuestion.Component />
    </DeferredDialog>
  );
}

function DeferredNameQuestion(): ReactNode {
  const isOpen = useDeskState((state) => state.naming !== undefined);
  return (
    <DeferredDialog isOpen={isOpen}>
      <LazyNameQuestion.Component />
    </DeferredDialog>
  );
}

function DeferredReply(): ReactNode {
  const isOpen = useDeskState((state) => state.openReplyId !== undefined);
  return isOpen ? <LazyReply.Component /> : null;
}

function DeferredComposer(): ReactNode {
  const drafts = useDrafts();
  const hasMessage = useGlass((state) => state.message.length > 0);
  const isWritingToAgent = useGlass((state) => state.isWritingToAgent);
  const canMark = useCanMark();
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const isVisible =
    canMark && !isStashOpen && (drafts.length > 0 || isWritingToAgent || hasMessage);
  return isVisible ? <LazyComposer.Component /> : null;
}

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
  useEffect(() => {
    document.documentElement.toggleAttribute("data-calm", calmMotion);
  }, [calmMotion]);
  return (
    <div className="window" data-ready={isReady || undefined}>
      <TopBar />
      <div className="desk-row" data-close-up={isInCloseUp || undefined}>
        {filesOpen && <FilesPanel />}
        <DeskView>
          <EmptyDesk />
          <Notices />
          <DeferredReply />
          <DeferredComposer />
        </DeskView>
      </div>
      <DeferredFinder />
      <DeferredDrawer />
      <DeferredLinkQuestion />
      <DeferredNameQuestion />
    </div>
  );
}
