import type { DocumentUri } from "@irudd-text/core";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useArrangement, useDesk, useDeskState, useStage } from "../app/desk-context.ts";
import { Icon } from "../shared/Icon.tsx";
import { useStore } from "../shared/store.ts";
import { stashOf } from "./arrangement.ts";
import type { StashFrame } from "./stage.ts";
import type { StashLayout } from "./stash-layout.ts";
import { useOnFrame } from "./use-on-frame.ts";
import { WindowParts } from "./WindowParts.tsx";

function moveWithStash(element: HTMLElement | null, { openness }: StashFrame): void {
  if (element) {
    const isMoving = openness > 0 && openness < 1;
    element.style.willChange = isMoving ? "transform" : "";
    element.style.transform = `translateY(${(openness - 1) * 100}%)`;
  }
}

function useStashSearch(): { readonly words: string; readonly pickedUri: DocumentUri | undefined } {
  return useStore(useDesk().stashSearch, (search) => search);
}

export function StashBack(): ReactNode {
  const { stage } = useDesk();
  const back = useRef<HTMLDivElement>(null);
  useOnFrame(() => moveWithStash(back.current, stage.stashFrame()));
  return <div ref={back} className="stash-back" />;
}

function stepFrom(index: number, key: string, columns: number): number | undefined {
  const steps: Readonly<Record<string, number>> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -columns,
    ArrowDown: columns,
  };
  const step = steps[key];
  return step === undefined ? undefined : index === -1 ? 0 : index + step;
}

function isTyped({ key, ctrlKey, metaKey, altKey }: globalThis.KeyboardEvent): boolean {
  return key.length === 1 && key !== " " && !ctrlKey && !metaKey && !altKey;
}

function StashSearchField(): ReactNode {
  const desk = useDesk();
  const { words, pickedUri } = useStashSearch();
  const isOpen = useStage(({ isStashOpen }) => isStashOpen);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    field.current?.focus({ preventScroll: true });
    const typeHere = (event: globalThis.KeyboardEvent): void => {
      const isElsewhere = document.activeElement === document.body;
      if (isElsewhere && isTyped(event)) {
        field.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", typeHere, true);
    return () => window.removeEventListener("keydown", typeHere, true);
  }, [isOpen]);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    const found = desk.stashOrder();
    const index = pickedUri === undefined ? -1 : found.indexOf(pickedUri);
    const next = stepFrom(index, event.key, desk.stage.columnsInStash());
    if (next !== undefined) {
      event.preventDefault();
      if (found[next] !== undefined) {
        desk.pickInStash(found[next]);
      }
    } else if (event.key === "Enter" && index !== -1 && pickedUri !== undefined) {
      event.preventDefault();
      if (event.shiftKey) {
        desk.showBeside(pickedUri);
      } else {
        desk.takeDown(pickedUri);
      }
    }
  };

  return (
    <label className="well stash-search" data-stash-search data-over-desk>
      <Icon name="search" />
      <input
        ref={field}
        type="text"
        aria-label="Find in the stash"
        placeholder="Find in the stash"
        spellCheck={false}
        value={words}
        onChange={(event) => desk.searchStash(event.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
    </label>
  );
}

function StashWords(): ReactNode {
  const desk = useDesk();
  const { words } = useStashSearch();
  const count = useArrangement((arrangement) => stashOf(arrangement).length);
  const isHolding = useStage(({ heldUri }) => heldUri !== undefined);
  if (isHolding || (count > 0 && desk.stashOrder().length > 0)) {
    return null;
  }
  return (
    <p className="stash-empty">
      {words === ""
        ? "Nothing here. Press Stash on a file to put it here, or pull its top edge up."
        : "No file in the stash has that name."}
    </p>
  );
}

function StashBar(): ReactNode {
  const desk = useDesk();
  const bar = useRef<HTMLDivElement>(null);
  const drawnLayout = useRef<StashLayout>(undefined);
  useOnFrame(() => {
    const { layout } = desk.stage.stashFrame();
    if (layout === drawnLayout.current) {
      return;
    }
    drawnLayout.current = layout;
    const style = bar.current?.closest<HTMLElement>("[data-desk]")?.style;
    style?.setProperty("--stash-bar-height", `${layout.bar.height}px`);
    style?.setProperty("--card-zoom", `${layout.zoom}`);
  });
  return (
    <div ref={bar} className="stash-bar">
      <WindowParts />
    </div>
  );
}

export function StashFront(): ReactNode {
  const { stage } = useDesk();
  const front = useRef<HTMLDivElement>(null);
  const isOpen = useStage(({ isStashOpen }) => isStashOpen);
  const isReady = useDeskState((state) => state.isReady);
  useOnFrame(() => moveWithStash(front.current, stage.stashFrame()));
  return (
    <section ref={front} className="stash-front" aria-label="Stash" inert={!isOpen || !isReady}>
      <div className="stash-top">
        <StashSearchField />
      </div>
      <StashWords />
      <StashBar />
    </section>
  );
}

export function StashEdge(): ReactNode {
  const isWanted = useStage(
    ({ isStashOpen, heldUri, pulledUri, dropping, isPuttingAway }) =>
      !isStashOpen && dropping !== "off" && (isPuttingAway || (heldUri ?? pulledUri) !== undefined),
  );
  const isHit = useStage(({ dropping, isPuttingAway }) => dropping === "away" || isPuttingAway);
  return (
    <div
      className="stash-edge"
      data-shown={isWanted || undefined}
      data-hit={isHit || undefined}
      aria-hidden="true"
    >
      <Icon name="stash" />
      Stash
    </div>
  );
}
