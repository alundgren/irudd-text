import type { SheetView } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  createMenuController,
} from "@ui-sdk/react/menu";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { hasCloseUp } from "../app/close-up.ts";
import { useDesk, useDeskState, useStage, useArrangement } from "../app/desk-context.ts";
import { fileNameOf, folderPathOf, hasNoText, previewKindOf } from "../shared/file-names.ts";
import { FindBar } from "../find/FindBar.tsx";
import { Notes, SceneNote } from "../glass/Notes.tsx";
import { PagePane } from "../preview/PagePane.tsx";
import { usePreviewUrl } from "../preview/use-preview-url.ts";
import { Icon } from "../shared/Icon.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { useStore } from "../shared/store.ts";
import { scrollTogether } from "./scroll-together.ts";
import { CloseUpControls } from "./CloseUpControls.tsx";
import type { Sheet } from "./arrangement.ts";
import { StashTextPreview } from "./StashTextPreview.tsx";
import { TextPane } from "./TextPane.tsx";
import { SheetEdge } from "./SheetEdge.tsx";
import { PartsOnCard } from "./WindowParts.tsx";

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

function SheetHeader({
  sheet,
  isLive,
}: {
  readonly sheet: Sheet;
  readonly isLive: boolean;
}): ReactNode {
  const desk = useDesk();
  const { uri, view } = sheet;
  const name = fileNameOf(uri);
  const rootUri = useDeskState((state) => state.folder?.rootUri);
  const { isUnsaved, isReadOnly } = useFileStatus(uri);
  const canPreview = isLive && previewKindOf(uri) !== undefined && !hasNoText(uri);
  return (
    <header data-sheet-handle>
      <h2 title={name}>{name}</h2>
      {!uri.startsWith("untitled:") && (
        <span className="sheet-folder">{folderPathOf(uri, rootUri)}</span>
      )}
      {isReadOnly && <span className="sheet-state">Can't be edited</span>}
      {isUnsaved && <em className="sheet-state">Unsaved</em>}
      <div className="sheet-actions">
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
        {isLive && hasCloseUp(uri) && <CloseUpControls uri={uri} />}
        {isLive && (
          <Button
            className="key stash-key"
            aria-label="Put in the stash"
            title={`Put in the stash  ${shortcutText("putAway")}`}
            onClick={() => desk.putAway(uri)}
          >
            <Icon name="stash" />
            <span>Stash</span>
          </Button>
        )}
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

type SheetMenuAnchor = HTMLElement | { readonly x: number; readonly y: number };

interface SheetMenuOpenRequest {
  readonly anchor: SheetMenuAnchor;
  readonly isKeyboard: boolean;
  readonly event: globalThis.MouseEvent;
}

function SheetMenuPopup({
  uri,
  request,
  onClose,
}: {
  readonly uri: DocumentUri;
  readonly request: SheetMenuOpenRequest;
  readonly onClose: () => void;
}): ReactNode {
  const desk = useDesk();
  const isShown = useArrangement(({ shown }) => shown.includes(uri));
  const [controller] = useState(() => createMenuController<SheetMenuOpenRequest>());
  const actions: Readonly<Record<string, () => void>> = {
    away: () => desk.putAway(uri),
    full: () => desk.fillWindow(uri),
    left: () => desk.showAt(uri, "left"),
    right: () => desk.showAt(uri, "right"),
    close: () => desk.requestClose(uri),
    others: () => {
      for (const other of desk.arrangement.get().sheets) {
        if (other.uri !== uri && desk.isSavedAndLoaded(other.uri)) {
          desk.requestClose(other.uri);
        }
      }
    },
  };

  useLayoutEffect(() => {
    void controller.open({
      anchor: request.anchor,
      payload: request,
      focus: request.isKeyboard ? "first" : "popup",
      event: request.event,
    });
  }, [controller, request]);

  return (
    <Menu
      controller={controller}
      onOpenChangeComplete={(open) => {
        if (!open) {
          onClose();
        }
      }}
      onAction={(action) => actions[action]?.()}
    >
      <MenuContent className="menu" sideOffset={0}>
        <MenuItem value="full">Fill the window</MenuItem>
        <MenuItem value="left">Show on the left</MenuItem>
        <MenuItem value="right">Show on the right</MenuItem>
        <MenuSeparator />
        {isShown && (
          <>
            <MenuItem value="away">Put in the stash</MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuItem value="close">Close</MenuItem>
        <MenuItem value="others">Close the other saved files</MenuItem>
      </MenuContent>
    </Menu>
  );
}

function SheetMenu({
  sheet,
  children,
}: {
  readonly sheet: Sheet;
  readonly children: ReactNode;
}): ReactNode {
  const [openRequest, setOpenRequest] = useState<SheetMenuOpenRequest>();
  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const pointer = (event.nativeEvent as Partial<PointerEvent>).pointerType;
    const isKeyboard =
      event.button !== 2 && !event.ctrlKey && pointer !== "touch" && pointer !== "pen";
    const nextAnchor = isKeyboard
      ? event.target instanceof HTMLElement
        ? event.target
        : event.currentTarget
      : { x: event.clientX, y: event.clientY };
    setOpenRequest({ anchor: nextAnchor, isKeyboard, event: event.nativeEvent });
  };
  return (
    <>
      <div className="sheet-top" data-sheet-top onContextMenu={onContextMenu}>
        {children}
      </div>
      {openRequest !== undefined && (
        <SheetMenuPopup
          uri={sheet.uri}
          request={openRequest}
          onClose={() => setOpenRequest(undefined)}
        />
      )}
    </>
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

function StashedPicture({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const url = usePreviewUrl(uri);
  return (
    <div className="page-pane picture-pane">
      <div className="page-content">
        {url && <img className="picture" src={url} alt={fileNameOf(uri)} draggable={false} />}
      </div>
    </div>
  );
}

function StashedSheetBody({ sheet }: { readonly sheet: Sheet }): ReactNode {
  const { surfaces, fileStatus } = useDesk();
  useStore(fileStatus, (statuses) => statuses.has(sheet.uri));
  const isPicture = hasNoText(sheet.uri);
  if (isPicture) {
    return <StashedPicture uri={sheet.uri} />;
  }
  const text = surfaces.at(sheet.uri);
  if (!text) {
    return null;
  }
  if (!text.isText) {
    return <p className="not-text">This is not a text file, so there is nothing to show here.</p>;
  }
  return <StashTextPreview uri={sheet.uri} text={text} />;
}

export function SheetCard({ sheet }: { readonly sheet: Sheet }): ReactNode {
  const desk = useDesk();
  const element = useRef<HTMLElement>(null);
  const { uri, view } = sheet;
  const isActive = useArrangement(({ activeUri }) => activeUri === uri);
  const isShown = useArrangement(({ shown }) => shown.includes(uri));
  const isLeaving = useStage((stage) => stage.leavingUris.includes(uri));
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const isReadable = !isStashOpen && isShown;
  const isPicked = useStore(desk.stashSearch, ({ pickedUri }) => pickedUri === uri);
  const isCloseUp = useStage((stage) => stage.closeUp?.uri === uri);
  const isHeld = useStage((stage) => stage.heldUri === uri);
  const isLive = isShown || isLeaving || isCloseUp;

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
          <SheetHeader sheet={sheet} isLive={isLive} />
        </SheetMenu>
        <div className="sheet-below" data-sheet-below inert={!isReadable}>
          {isLive && (
            <>
              <SheetQuestions uri={uri} />
              <SceneNote uri={uri} />
              <FindBar uri={uri} />
            </>
          )}
          <div className="sheet-body">
            {isLive ? <SheetBody sheet={sheet} /> : <StashedSheetBody sheet={sheet} />}
          </div>
        </div>
        {isStashOpen && !isShown && <PartsOnCard uri={uri} />}
      </div>
      {isLive && <Notes uri={uri} />}
      {isLive && <SheetEdge uri={uri} />}
    </section>
  );
}
