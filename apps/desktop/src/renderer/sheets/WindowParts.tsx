import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import { useRef, type ReactNode } from "react";
import { useArrangement, useDesk, useStage } from "../app/desk-context.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { shownWith, type Arrangement, type PartOfWindow } from "./arrangement.ts";
import { putAt, useOnFrame } from "./use-on-frame.ts";

const PARTS: readonly (readonly [PartOfWindow, string])[] = [
  ["left", "Left"],
  ["full", "Full"],
  ["right", "Right"],
];

function whatHappens(arrangement: Arrangement, uri: DocumentUri, at: PartOfWindow): string {
  const { shown } = shownWith(arrangement, uri, at);
  const replaced = arrangement.shown.filter((other) => !shown.includes(other));
  const stays = shown.filter((other) => other !== uri);
  return replaced.length > 0
    ? `Replaces ${replaced.map(fileNameOf).join(" and ")}`
    : `Beside ${stays.map(fileNameOf).join("")}`;
}

function PartOfBar({
  part,
  name,
  words,
}: {
  readonly part: PartOfWindow;
  readonly name: string;
  readonly words?: string | undefined;
}): ReactNode {
  const { stage } = useDesk();
  const place = useRef<HTMLDivElement>(null);
  const isHit = useStage(({ aimedAt }) => aimedAt === part);
  useOnFrame(() => {
    const { bar, parts } = stage.stashFrame().layout;
    putAt(place.current, { ...parts[part], top: parts[part].top - bar.top });
  });
  return (
    <div ref={place} className="window-part" data-part={part} data-hit={isHit || undefined}>
      <b>{name}</b>
      {words !== undefined && <span>{words}</span>}
    </div>
  );
}

export function WindowParts({
  heldUri,
}: {
  readonly heldUri?: DocumentUri | undefined;
}): ReactNode {
  const arrangement = useArrangement((current) => current);
  return PARTS.map(([part, name]) => (
    <PartOfBar
      key={part}
      part={part}
      name={name}
      words={heldUri && whatHappens(arrangement, heldUri, part)}
    />
  ));
}

const NAMES_ON_CARD: Readonly<Record<PartOfWindow, (name: string) => string>> = {
  left: (name) => `Show ${name} on the left`,
  full: (name) => `Show ${name} in the full window`,
  right: (name) => `Show ${name} on the right`,
};

export function PartsOnCard({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const desk = useDesk();
  const arrangement = useArrangement((current) => current);
  const show = (part: PartOfWindow, clicks: number): void => {
    if (clicks > 1) {
      return;
    }
    if (part === "full") {
      desk.takeDown(uri);
    } else {
      desk.showAt(uri, part);
    }
  };
  return (
    <div className="parts-on-card" data-parts-on-card>
      {PARTS.map(([part, name]) => (
        <Button
          key={part}
          className="part-on-card"
          aria-label={NAMES_ON_CARD[part](fileNameOf(uri))}
          title={arrangement.shown.length > 0 ? whatHappens(arrangement, uri, part) : undefined}
          onClick={(event) => show(part, event.detail)}
        >
          <span>{name}</span>
        </Button>
      ))}
    </div>
  );
}

export function WindowBar(): ReactNode {
  const shown = useArrangement((arrangement) => arrangement.shown);
  const heldUri = useStage((stage) => (stage.isStashOpen ? undefined : stage.heldUri));
  const isWanted = heldUri !== undefined && shown.length > 0 && !shown.includes(heldUri);
  return (
    <div className="window-bar" data-shown={isWanted || undefined} aria-hidden="true">
      <WindowParts heldUri={isWanted ? heldUri : undefined} />
    </div>
  );
}
