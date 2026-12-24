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
import { hasCloseUp } from "../app/close-up.ts";
import { useDesk, useDeskState, useStage, useArrangement } from "../app/desk-context.ts";
import { fileNameOf, folderPathOf, hasNoText, previewKindOf } from "../shared/file-names.ts";
import { FindBar } from "../find/FindBar.tsx";
import { Notes, SceneNote } from "../glass/Notes.tsx";
import { PagePane } from "../preview/PagePane.tsx";
import { Icon } from "../shared/Icon.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { useStore } from "../shared/store.ts";
import { scrollTogether } from "./scroll-together.ts";
import { CloseUpControls } from "./CloseUpControls.tsx";
import type { Sheet } from "./arrangement.ts";
import { TextPane } from "./TextPane.tsx";
import { SheetEdge } from "./SheetEdge.tsx";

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
  const { uri, view, stashed } = sheet;
  const name = fileNameOf(uri);
  const rootUri = useDeskState((state) => state.folder?.rootUri);
  const { isUnsaved, isReadOnly } = useFileStatus(uri);
  const canPreview = previewKindOf(uri) !== undefined && !hasNoText(uri);
  return (
    <header data-sheet-handle>
      <h2 title={name}>{name}</h2>
      {!uri.startsWith("untitled:") && (
        <span className="sheet-folder">{folderPathOf(uri, rootUri)}</span>
      )}
      {isReadOnly && <span className="sheet-state">Can't be edited</span>}
      {isUnsaved && <em className="sheet-state">Unsaved</em>}
      <div className="sheet-actions">
        <Button
          className="key icon-key stash-toggle"
          aria-label="Keep in the stash"
          aria-pressed={stashed}
          title={`${stashed ? "Kept in the stash" : "Keep in the stash"}  ${shortcutText("keepInStash")}`}
          onClick={() => desk.keepInStash(uri, !stashed)}
        >
          <Icon name="stash" />
        </Button>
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
        {hasCloseUp(uri) && <CloseUpControls uri={uri} />}
        <IconButton
          icon="close"
          name={`Close ${name}`}
          className="plain-icon sheet-close"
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
  const { uri, stashed } = sheet;
  const isShown = useArrangement(({ shown }) => shown.includes(uri));
  const actions: Readonly<Record<string, () => void>> = {
    keep: () => desk.keepInStash(uri, !stashed),
    away: () => desk.putAway(uri),
    full: () => desk.fillWindow(uri),
    left: () => desk.showAt(uri, "left"),
    right: () => desk.showAt(uri, "right"),
    close: () => desk.requestClose(uri),
    others: () => {
      for (const other of desk.arrangement.get().sheets) {
        if (other.uri !== uri && !desk.fileStatus.get().get(other.uri)?.dirty) {
          desk.requestClose(other.uri);
        }
      }
    },
  };
  return (
    <Menu onAction={(action) => actions[action]?.()}>
      <MenuContextTrigger render={<div className="sheet-top" data-sheet-top />}>
        {children}
      </MenuContextTrigger>
      <MenuContent className="menu">
        <MenuItem value="full">Fill the window</MenuItem>
        <MenuItem value="left">Show on the left</MenuItem>
        <MenuItem value="right">Show on the right</MenuItem>
        <MenuSeparator />
        {isShown && (
          <>
            <MenuItem value="keep">
              {stashed ? "Take out of the stash" : "Keep in the stash"}
            </MenuItem>
            <MenuItem value="away">Put away</MenuItem>
            <MenuSeparator />
          </>
        )}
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
        <Button className="key" onClick={() => desk.throwAway(uri)}>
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
  const isCloseUp = useStage((stage) => stage.closeUp?.uri === uri);
  const showsText = sheet.view !== "preview";
  const showsPage = isPicture || isCloseUp || sheet.view !== "text";
  const scrollsTogether =
    text?.isText === true && showsText && showsPage && previewKindOf(uri) === "markdown";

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
      {text && showsText && <TextPane uri={sheet.uri} text={text} />}
      {showsPage && <PagePane uri={sheet.uri} />}
    </>
  );
}

export function SheetCard({ sheet }: { readonly sheet: Sheet }): ReactNode {
  const desk = useDesk();
  const element = useRef<HTMLElement>(null);
  const { uri, view, stashed } = sheet;
  const isActive = useArrangement(({ activeUri }) => activeUri === uri);
  const isShown = useArrangement(({ shown }) => shown.includes(uri));
  const isReadable = useStage(({ isStashOpen }) => !isStashOpen) && isShown;
  const isPicked = useStore(desk.stashSearch, ({ pickedUri }) => pickedUri === uri);
  const isCloseUp = useStage((stage) => stage.closeUp?.uri === uri);
  const isHeld = useStage((stage) => stage.heldUri === uri);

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
      data-shown={isShown || undefined}
      data-passing={!stashed || undefined}
      data-picked={isPicked || undefined}
      data-held={isHeld || undefined}
      data-close-up={isCloseUp || undefined}
      aria-label={fileNameOf(uri)}
      onPointerDownCapture={() => {
        if (isReadable) {
          desk.activateSheet(uri);
        }
      }}
    >
      <div className="paper">
        <SheetMenu sheet={sheet}>
          <SheetHeader sheet={sheet} />
        </SheetMenu>
        <div className="sheet-below" data-sheet-below inert={!isReadable}>
          <SheetQuestions uri={uri} />
          <SceneNote uri={uri} />
          <FindBar uri={uri} />
          <div className="sheet-body">
            <SheetBody sheet={sheet} />
          </div>
        </div>
      </div>
      <Notes uri={uri} />
      <SheetEdge uri={uri} />
    </section>
  );
}
