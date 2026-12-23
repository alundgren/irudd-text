import type { SheetView } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuSeparator } from "@ui-sdk/react/menu";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useDesk, useDeskState, useStage, useStrip } from "../app/desk-context.ts";
import { fileNameOf, folderPathOf, hasNoText, previewKindOf } from "../files/file-names.ts";
import { FindBar } from "../find/FindBar.tsx";
import { Notes, SceneNote } from "../glass/Notes.tsx";
import { PagePane } from "../preview/PagePane.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { useStore } from "../shared/store.ts";
import { FarFace } from "./FarFace.tsx";
import { scrollTogether } from "./scroll-together.ts";
import type { Sheet } from "./strip-model.ts";
import { TextPane } from "./TextPane.tsx";

function useFileStatus(uri: DocumentUri): {
  readonly isUnsaved: boolean;
  readonly hasConflict: boolean;
  readonly isReadOnly: boolean;
} {
  const { fileStatus } = useDesk();
  const status = useStore(fileStatus, (statuses) => statuses.get(uri));
  return {
    isUnsaved: status?.dirty ?? false,
    hasConflict: status?.hasDiskConflict ?? false,
    isReadOnly: status?.readOnly ?? false,
  };
}

function SheetHeader({ sheet }: { readonly sheet: Sheet }): ReactNode {
  const desk = useDesk();
  const { uri, view, loose } = sheet;
  const name = fileNameOf(uri);
  const rootUri = useDeskState((state) => state.folder?.rootUri);
  const isReading = useStage((stage) => stage.readingUri === uri);
  const { isUnsaved, isReadOnly } = useFileStatus(uri);
  const canPreview = previewKindOf(uri) !== undefined && !hasNoText(uri);
  return (
    <header data-sheet-handle onDoubleClick={() => desk.keepSheet(uri)}>
      <h2 title={name}>{name}</h2>
      {!uri.startsWith("untitled:") && (
        <span className="sheet-folder">{folderPathOf(uri, rootUri)}</span>
      )}
      {isReadOnly && <span className="sheet-state">Can't be edited</span>}
      {isUnsaved && <em className="sheet-state">Unsaved</em>}
      <div className="sheet-actions">
        {loose && (
          <Button className="key" onClick={() => desk.keepSheet(uri)}>
            Keep
          </Button>
        )}
        {canPreview && (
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
        )}
        <Button className="key" onClick={() => desk.toggleRead(uri)}>
          {isReading ? "Back to strip" : "Read"}
        </Button>
        <IconButton
          icon="close"
          name={`Close ${name}`}
          className="plain-icon"
          onPress={() => desk.requestClose(uri)}
        />
      </div>
    </header>
  );
}

function SheetMenu({
  sheet,
  children,
}: {
  readonly sheet: Sheet;
  readonly children: ReactNode;
}): ReactNode {
  const desk = useDesk();
  const { uri, view, loose } = sheet;
  const actions: Readonly<Record<string, () => void>> = {
    read: () => desk.toggleRead(uri),
    keep: () => desk.keepSheet(uri),
    fit: () => desk.fitSheetToText(uri),
    left: () => desk.moveSheetBy(uri, -1),
    right: () => desk.moveSheetBy(uri, 1),
    close: () => desk.requestClose(uri),
    others: () => {
      for (const other of desk.strip.get().sheets) {
        if (other.uri !== uri && !desk.fileStatus.get().get(other.uri)?.dirty) {
          desk.requestClose(other.uri);
        }
      }
    },
  };
  return (
    <Menu onAction={(action) => actions[action]?.()}>
      <MenuContextTrigger render={<div className="sheet-top" />}>{children}</MenuContextTrigger>
      <MenuContent className="menu">
        <MenuItem value="read">Read</MenuItem>
        {loose && <MenuItem value="keep">Keep on the strip</MenuItem>}
        {view !== "preview" && <MenuItem value="fit">Fit the width to the text</MenuItem>}
        <MenuSeparator />
        <MenuItem value="left">Move left</MenuItem>
        <MenuItem value="right">Move right</MenuItem>
        <MenuSeparator />
        <MenuItem value="close">Close</MenuItem>
        <MenuItem value="others">Close the other saved files</MenuItem>
      </MenuContent>
    </Menu>
  );
}

function SheetQuestions({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const desk = useDesk();
  const isClosing = useDeskState((state) => state.closingUri === uri);
  const { hasConflict } = useFileStatus(uri);
  const name = fileNameOf(uri);
  if (isClosing) {
    return (
      <div className="sheet-question" role="alertdialog" aria-label={`Close ${name}`}>
        <p>{name} has changes that are not saved.</p>
        <Button className="key go" autoFocus onClick={() => desk.saveAndClose(uri)}>
          Save and close
        </Button>
        <Button className="key" data-agent-confirm onClick={() => desk.throwAway(uri)}>
          Throw them away
        </Button>
        <Button className="key" onClick={() => desk.stayOpen()}>
          Stay
        </Button>
      </div>
    );
  }
  if (hasConflict) {
    return (
      <div className="sheet-question" role="alert" data-conflict>
        <p>The file on disk changed while you had unsaved changes here.</p>
        <Button
          className="key"
          onClick={() => desk.session.fileAt(uri)?.resolveDiskConflict("keep_buffer")}
        >
          Keep mine
        </Button>
        <Button
          className="key"
          data-agent-confirm
          onClick={() => desk.session.fileAt(uri)?.resolveDiskConflict("reload_disk")}
        >
          Take the one on disk
        </Button>
      </div>
    );
  }
  return null;
}

function SheetBody({ sheet }: { readonly sheet: Sheet }): ReactNode {
  const desk = useDesk();
  const { surfaces, fileStatus } = desk;
  useStore(fileStatus, (statuses) => statuses.has(sheet.uri));
  const text = surfaces.at(sheet.uri);
  const isPicture = hasNoText(sheet.uri);
  const { uri } = sheet;
  const scrollsTogether =
    text?.isText === true && sheet.view === "both" && previewKindOf(uri) === "markdown";

  useEffect(
    () => (scrollsTogether ? scrollTogether(desk, uri) : undefined),
    [desk, scrollsTogether, uri],
  );

  if (!text && !isPicture) {
    return null;
  }
  if (text && !text.isText) {
    return <p className="not-text">This is not a text file, so there is nothing to show here.</p>;
  }
  return (
    <>
      {text && sheet.view !== "preview" && <TextPane uri={sheet.uri} text={text} />}
      {(isPicture || sheet.view !== "text") && <PagePane uri={sheet.uri} />}
    </>
  );
}

export function SheetCard({ sheet }: { readonly sheet: Sheet }): ReactNode {
  const desk = useDesk();
  const element = useRef<HTMLElement>(null);
  const { uri, view, loose } = sheet;
  const isActive = useStrip((strip) => strip.activeUri === uri);
  const isHeld = useStage((stage) => stage.heldUri === uri);
  const distance = useStage((stage) => stage.distance);
  const kind = previewKindOf(uri);
  const hasLivePage =
    view !== "text" && kind !== undefined && (kind !== "markdown" || distance === "overview");

  useLayoutEffect(
    () => (element.current ? desk.stage.attachSheet(uri, element.current) : undefined),
    [desk, uri],
  );

  return (
    <section
      ref={element}
      className="sheet"
      data-sheet={uri}
      data-view={view}
      data-active={isActive || undefined}
      data-loose={loose || undefined}
      data-held={isHeld || undefined}
      data-live-page={hasLivePage || undefined}
      aria-label={fileNameOf(uri)}
      onPointerDownCapture={() => {
        if (desk.stage.view.get().distance === "text") {
          desk.activateSheet(uri);
        }
      }}
    >
      <div className="paper">
        <SheetMenu sheet={sheet}>
          <SheetHeader sheet={sheet} />
        </SheetMenu>
        <SheetQuestions uri={uri} />
        <SceneNote uri={uri} />
        <FindBar uri={uri} />
        <div className="sheet-body">
          <SheetBody sheet={sheet} />
        </div>
        <FarFace uri={uri} hasLivePage={hasLivePage} />
      </div>
      <Notes uri={uri} />
      {view !== "preview" && (
        <div
          className="sheet-edge"
          data-sheet-edge
          onDoubleClick={() => desk.fitSheetToText(uri)}
        />
      )}
    </section>
  );
}
