import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useDesk, useGlass, useStage, useStrip } from "../app/desk-context.ts";
import { Pointers } from "../glass/Pointers.tsx";
import { SheetCard } from "./SheetCard.tsx";
import { bindStripGestures } from "./strip-gestures.ts";
import { WIDTH_NAMES } from "./WidthMenu.tsx";

export function StripView({ children }: { readonly children?: ReactNode }): ReactNode {
  const desk = useDesk();
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const sheets = useStrip((strip) => strip.sheets);
  const isFar = useStage((stage) => stage.isFar);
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
      data-far={isFar || undefined}
      data-tool={tool}
    >
      <div ref={world} className="world">
        {inStableOrder.map((sheet) => (
          <SheetCard key={sheet.uri} sheet={sheet} />
        ))}
      </div>
      <Pointers />
      <Extent />
      <CaughtWidth />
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
  return caught ? (
    <div className="caught-width" style={{ left: caught.left }} aria-hidden="true">
      {WIDTH_NAMES[caught.width]}
    </div>
  ) : null;
}
