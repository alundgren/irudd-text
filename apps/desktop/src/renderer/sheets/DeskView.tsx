import type { DocumentUri } from "@irudd-text/core";
import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useArrangement, useDesk, useGlass, useStage } from "../app/desk-context.ts";
import { Pointers } from "../glass/Pointers.tsx";
import { fileNameOf } from "../shared/file-names.ts";
import { useStore } from "../shared/store.ts";
import { bindDeskGestures } from "./desk-gestures.ts";
import { SheetCard } from "./SheetCard.tsx";
import { StashBack, StashEdge, StashFront } from "./Stash.tsx";
import { WindowBar } from "./WindowParts.tsx";
import { putAt, useOnFrame } from "./use-on-frame.ts";

export function DeskView({ children }: { readonly children?: ReactNode }): ReactNode {
  const desk = useDesk();
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const sheets = useArrangement((arrangement) => arrangement.sheets);
  const shown = useArrangement((arrangement) => arrangement.shown);
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const visibleStashRange = useStage((stage) => stage.visibleStashRange);
  const leavingUris = useStage((stage) => stage.leavingUris);
  const heldUri = useStage((stage) => stage.heldUri);
  const closeUpUri = useStage((stage) => stage.closeUp?.uri);
  const isCloseUp = closeUpUri !== undefined;
  const isShareCaught = useStage((stage) => stage.isShareCaught);
  const dropping = useStage((stage) => stage.dropping);
  const isFromList = useStage((stage) => stage.isFromList);
  const stashSearch = useStore(desk.stashSearch, (search) => search);
  const tool = useGlass((glass) => glass.tool);
  const inStableOrder = useMemo(() => {
    const mountedUris = new Set<DocumentUri>(shown);
    for (const uri of leavingUris) {
      mountedUris.add(uri);
    }
    if (heldUri !== undefined) {
      mountedUris.add(heldUri);
    }
    if (closeUpUri !== undefined) {
      mountedUris.add(closeUpUri);
    }
    if (visibleStashRange !== undefined) {
      const order = desk.stashOrder();
      const end = Math.min(order.length, visibleStashRange.end);
      for (let index = visibleStashRange.start; index < end; index++) {
        const uri = order[index];
        if (uri !== undefined) {
          mountedUris.add(uri);
        }
      }
      if (stashSearch.pickedUri !== undefined && order.includes(stashSearch.pickedUri)) {
        mountedUris.add(stashSearch.pickedUri);
      }
    }
    return sheets
      .filter((sheet) => mountedUris.has(sheet.uri))
      .toSorted((left, right) => (left.uri < right.uri ? -1 : 1));
  }, [closeUpUri, desk, heldUri, leavingUris, sheets, shown, stashSearch, visibleStashRange]);

  useLayoutEffect(() => {
    if (!viewport.current || !world.current) {
      return undefined;
    }
    const detach = desk.stage.attach(viewport.current, world.current);
    const stopGestures = bindDeskGestures(viewport.current, desk);
    return () => {
      stopGestures();
      detach();
    };
  }, [desk]);

  return (
    <main
      ref={viewport}
      className="desk"
      aria-label="Open files"
      data-desk
      data-stash-open={isStashOpen || undefined}
      data-close-up={isCloseUp || undefined}
      data-dropping={dropping}
      data-from-list={isFromList || undefined}
      data-share-caught={isShareCaught || undefined}
      data-tool={tool}
    >
      <StashBack />
      <DropMarks />
      <div ref={world} className="world">
        {inStableOrder.map((sheet) => (
          <SheetCard key={sheet.uri} sheet={sheet} />
        ))}
      </div>
      <StashFront />
      <Pointers />
      <StashEdge />
      <WindowBar />
      <NameInHand />
      {children}
    </main>
  );
}

function DropMarks(): ReactNode {
  const { stage } = useDesk();
  const home = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  useOnFrame(() => {
    const marks = stage.dropMarks();
    putAt(home.current, marks.home);
    putAt(mark.current, marks.mark);
  });
  return (
    <div aria-hidden="true">
      <div ref={home} className="drop-home" hidden />
      <div ref={mark} className="drop-mark" hidden />
    </div>
  );
}

function NameInHand(): ReactNode {
  const { stage } = useDesk();
  const uri = useStage(({ heldUri, isFromList, dropping }) =>
    isFromList || dropping === "off" ? heldUri : undefined,
  );
  const isShownRef = useRef(false);
  isShownRef.current = uri !== undefined;
  const card = useRef<HTMLDivElement>(null);
  useOnFrame(() => {
    if (!isShownRef.current) {
      return;
    }
    const point = stage.handPoint();
    const desk = point && card.current?.parentElement?.getBoundingClientRect();
    if (card.current && point && desk) {
      const { left, top } = desk;
      card.current.style.transform = `translate(${left + point.x}px, ${top + point.y}px)`;
    }
  });
  return (
    <div ref={card} className="sheet-at-hand" hidden={uri === undefined} aria-hidden="true">
      {uri !== undefined && fileNameOf(uri)}
    </div>
  );
}
