import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import { useDesk, useGlass, useStage, useStrip } from "../app/desk-context.ts";
import { fileNameOf } from "../files/file-names.ts";
import { Pointers } from "../glass/Pointers.tsx";
import { SheetCard } from "./SheetCard.tsx";
import { bindStripGestures } from "./strip-gestures.ts";

export function StripView({ children }: { readonly children?: ReactNode }): ReactNode {
  const desk = useDesk();
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const sheets = useStrip((strip) => strip.sheets);
  const distance = useStage((stage) => stage.distance);
  const farScale = useStage((stage) => stage.farScale);
  const isReading = useStage((stage) => stage.readingUri !== undefined);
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
      data-distance={distance}
      data-reading={isReading || undefined}
      data-tool={tool}
      style={{ "--far-scale": farScale } as CSSProperties}
    >
      <div ref={world} className="world">
        {inStableOrder.map((sheet) => (
          <SheetCard key={sheet.uri} sheet={sheet} />
        ))}
      </div>
      <Pointers />
      {sheets.length > 1 && <Rail />}
      {children}
    </main>
  );
}

function Rail(): ReactNode {
  const desk = useDesk();
  const sheets = useStrip((strip) => strip.sheets);
  const activeUri = useStrip((strip) => strip.activeUri);
  const rail = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const show = (): void => {
      for (const segment of rail.current?.querySelectorAll<HTMLElement>("[data-segment]") ?? []) {
        const uri = segment.dataset["segment"] as (typeof sheets)[number]["uri"];
        const { from, to } = desk.stage.visiblePartOf(uri);
        segment.style.setProperty("--from", `${from * 100}%`);
        segment.style.setProperty("--to", `${(1 - to) * 100}%`);
        segment.toggleAttribute("data-visible", to > from);
      }
    };
    show();
    return desk.stage.onFrame(show);
  }, [desk, sheets]);

  return (
    <nav ref={rail} className="rail" aria-label="Go to a file on the strip" data-over-desk>
      {sheets.map((sheet) => (
        <button
          key={sheet.uri}
          type="button"
          data-segment={sheet.uri}
          aria-current={sheet.uri === activeUri || undefined}
          aria-label={fileNameOf(sheet.uri)}
          title={fileNameOf(sheet.uri)}
          onClick={() => desk.goTo(sheet.uri)}
        />
      ))}
    </nav>
  );
}
