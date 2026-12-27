import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { hasCloseUp } from "../app/close-up.ts";
import { useArrangement, useDesk, useDeskState, useStage } from "../app/desk-context.ts";
import {
  LazyPagePane,
  LazySheetMenuPopup,
  LazySheetViewChoice,
  LazyStashTextPreview,
} from "../app/lazy-views.ts";
import { FindBar } from "../find/FindBar.tsx";
import { Notes } from "../glass/Notes.tsx";
import { usePreviewUrl } from "../preview/use-preview-url.ts";
import {
  fileNameOf,
  filePathOf,
  folderPathOf,
  hasNoText,
  isGuest,
  parentPathOf,
  pathFromHome,
  previewKindOf,
} from "../shared/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { useStore } from "../shared/store.ts";
import type { Sheet } from "./arrangement.ts";
import { CloseUpControls } from "./CloseUpControls.tsx";
import { scrollTogether } from "./scroll-together.ts";
import { SheetEdge } from "./SheetEdge.tsx";
import type { SheetMenuOpenRequest } from "./SheetMenuPopup.tsx";
import { TextPane } from "./TextPane.tsx";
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

function useIsGuest(uri: DocumentUri): boolean {
  return useDeskState(({ folder }) => isGuest(uri, folder?.rootUri));
}

function useGuestPath(uri: DocumentUri): string | undefined {
  const homePath = useDeskState((state) => state.homePath);
  return useIsGuest(uri) ? pathFromHome(filePathOf(uri), homePath) : undefined;
}

function useFolderAround(uri: DocumentUri): string | undefined {
  const { bridge } = useDesk();
  const isFromElsewhere = useIsGuest(uri);
  const [found, setFound] = useState<{ readonly uri: DocumentUri; readonly path: string }>();
  useEffect(() => {
    let isWanted = isFromElsewhere;
    if (isWanted) {
      void bridge.folderAround({ uri }).then(
        ({ path }) => isWanted && setFound({ uri, path }),
        () => undefined,
      );
    }
    return () => {
      isWanted = false;
    };
  }, [bridge, isFromElsewhere, uri]);
  return isFromElsewhere && found?.uri === uri ? found.path : undefined;
}

function GuestFold({ path }: { readonly path: string | undefined }): ReactNode {
  return path === undefined ? null : (
    <span className="guest-fold" role="img" aria-label="From another folder" title={path} />
  );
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
  const guestPath = useGuestPath(uri);
  const { isUnsaved, isReadOnly } = useFileStatus(uri);
  const canPreview = isLive && previewKindOf(uri) !== undefined && !hasNoText(uri);
  return (
    <header data-sheet-handle>
      <GuestFold path={guestPath} />
      <h2 title={guestPath ?? name}>{name}</h2>
      {!uri.startsWith("untitled:") && (
        <span className="sheet-folder">
          {guestPath === undefined ? folderPathOf(uri, rootUri) : parentPathOf(guestPath)}
        </span>
      )}
      {isReadOnly && <span className="sheet-state">Can't be edited</span>}
      {isUnsaved && <em className="sheet-state">Unsaved</em>}
      <div className="sheet-actions">
        {canPreview && <LazySheetViewChoice.Component uri={uri} name={name} view={view} />}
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
          isSmall
          className="sheet-close"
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
  const [openRequest, setOpenRequest] = useState<SheetMenuOpenRequest>();
  const folderAround = useFolderAround(sheet.uri);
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
        <LazySheetMenuPopup.Component
          uri={sheet.uri}
          folderAround={folderAround}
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
      {showsPage && <LazyPagePane.Component uri={sheet.uri} />}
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
  return <LazyStashTextPreview.Component uri={sheet.uri} text={text} />;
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
