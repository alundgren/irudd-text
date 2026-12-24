import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { useDesk, useGlass, useStage, useStrip } from "../app/desk-context.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { Pointers } from "../glass/Pointers.tsx";
import { SheetCard } from "./SheetCard.tsx";
import type { Box } from "./stage.ts";
import type { CatchingWidth } from "./strip-layout.ts";
import { bindStripGestures } from "./strip-gestures.ts";
import { placesOf } from "./strip-model.ts";

const WIDTH_NAMES: Readonly<Record<CatchingWidth, string>> = {
  half: "Half",
  normal: "Normal",
  window: "Whole window",
};

export function StripView({ children }: { readonly children?: ReactNode }): ReactNode {
  const desk = useDesk();
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const sheets = useStrip((strip) => strip.sheets);
  const isOverview = useStage((stage) => stage.isOverview);
  const isCloseUp = useStage((stage) => stage.closeUp !== undefined);
  const dropping = useStage((stage) => stage.dropping);
  const isCaught = useStage((stage) => stage.caught !== undefined);
  const tool = useGlass((glass) => glass.tool);
  const inStableOrder = useMemo(
    () => sheets.toSorted((left, right) => (left.uri < right.uri ? -1 : 1)),
    [sheets],
  );

  useLayoutEffect(() => {
    if (!viewport.current || !world.current) {
      return undefined;
    }
    const detach = desk.stage.attach(viewport.current, world.current);
    const stopGestures = bindStripGestures(viewport.current, desk);
    return () => {
      stopGestures();
      detach();
    };
  }, [desk]);

  return (
    <main
      ref={viewport}
      className="strip"
      aria-label="Open files"
      data-strip
      data-overview={isOverview || undefined}
      data-close-up={isCloseUp || undefined}
      data-dropping={dropping}
      data-caught={isCaught || undefined}
      data-tool={tool}
    >
      <PairFrames />
      <DropMarks />
      <div ref={world} className="world">
        {inStableOrder.map((sheet) => (
          <SheetCard key={sheet.uri} sheet={sheet} />
        ))}
      </div>
      <Pointers />
      <Extent />
      <CaughtWidth />
      <NewSheetInHand />
      {children}
    </main>
  );
}

const NEARLY_ALL = 0.99;

function Extent(): ReactNode {
  const { stage } = useDesk();
  const shown = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const show = (): void => {
      const { from, to } = stage.shownPart();
      const { current } = shown;
      if (current) {
        current.hidden = to - from > NEARLY_ALL;
        current.style.left = `${from * 100}%`;
        current.style.width = `${(to - from) * 100}%`;
      }
    };
    show();
    return stage.onFrame(show);
  }, [stage]);

  return (
    <div className="extent" aria-hidden="true">
      <div ref={shown} />
    </div>
  );
}

function CaughtWidth(): ReactNode {
  const caught = useStage((stage) => stage.caught);
  return caught?.name ? (
    <div className="caught-width" style={{ left: caught.left }} aria-hidden="true">
      {WIDTH_NAMES[caught.name]}
    </div>
  ) : null;
}

function putAt(element: HTMLElement | null | undefined, box: Box | undefined): void {
  if (!element) {
    return;
  }
  element.hidden = box === undefined;
  if (box) {
    element.style.transform = `translate(${box.left}px, ${box.top}px)`;
    element.style.width = `${box.width}px`;
    element.style.height = `${box.height}px`;
  }
}

function useOnFrame(place: () => void): void {
  const { stage } = useDesk();
  const latest = useRef(place);
  useLayoutEffect(() => {
    latest.current = place;
    place();
  });
  useLayoutEffect(() => stage.onFrame(() => latest.current()), [stage]);
}

function PairFrames(): ReactNode {
  const { stage } = useDesk();
  const holder = useRef<HTMLDivElement>(null);
  const pairs = useStrip(
    (strip) => placesOf(strip.sheets).filter((place) => place.length === 2).length,
  );
  useOnFrame(() => {
    const frames = stage.isOverview ? stage.pairFrames() : [];
    for (const [index, element] of [...(holder.current?.children ?? [])].entries()) {
      putAt(element as HTMLElement, frames[index]);
    }
  });
  return (
    <div ref={holder} aria-hidden="true">
      {Array.from({ length: pairs + 1 }, (_, index) => (
        <div key={index} className="pair-frame" hidden />
      ))}
    </div>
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

function useAtHand(): RefObject<HTMLDivElement | null> {
  const { stage } = useDesk();
  const card = useRef<HTMLDivElement>(null);
  useOnFrame(() => {
    const point = stage.handPoint();
    const strip = card.current?.parentElement?.getBoundingClientRect();
    if (card.current && point && strip) {
      const { left, top } = strip;
      card.current.style.transform = `translate(${left + point.x}px, ${top + point.y}px)`;
    }
  });
  return card;
}

function NewSheetInHand(): ReactNode {
  const uri = useStage(({ heldUri, isHeldNew, dropping }) =>
    isHeldNew || dropping === "off" ? heldUri : undefined,
  );
  const card = useAtHand();
  return (
    <div ref={card} className="sheet-at-hand" hidden={uri === undefined} aria-hidden="true">
      {uri !== undefined && fileNameOf(uri)}
    </div>
  );
}
