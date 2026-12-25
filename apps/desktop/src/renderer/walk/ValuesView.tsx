import type { DocumentUri } from "@irudd-text/core";
import { useState, type ReactNode } from "react";
import { useDesk } from "../app/desk-context.ts";
import { Icon } from "../shared/Icon.tsx";
import { useStore } from "../shared/store.ts";
import { partsOfValue, valueInLine, type PartOfValue } from "./value-text.ts";
import type { WalkValues } from "./walk.ts";
import { isSameValue, valueOf } from "./watch.ts";

const LONGEST_VALUE = 90;

function ValueRow({
  uri,
  part,
  before,
}: {
  readonly uri: DocumentUri;
  readonly part: PartOfValue;
  readonly before: WalkValues | undefined;
}): ReactNode {
  const { walks } = useDesk();
  const [isOpen, setIsOpen] = useState(false);
  const isWatched = useStore(
    walks.played,
    (played) => played.get(uri)?.watched.includes(part.path) ?? false,
  );
  const inside = partsOfValue(part.value, part.path);
  const valueBefore = before && valueOf(before, part.path);
  const hasChanged = valueBefore !== undefined && !isSameValue(valueBefore, part.value);
  return (
    <li data-changed={hasChanged || undefined}>
      <div className="walk-value">
        <button
          type="button"
          className="walk-value-open"
          disabled={inside.length === 0}
          aria-expanded={inside.length > 0 ? isOpen : undefined}
          onClick={() => setIsOpen(!isOpen)}
        >
          {inside.length > 0 && <Icon name="next" />}
          <code>{part.name}</code>
          <span>{valueInLine(part.value, LONGEST_VALUE)}</span>
        </button>
        <button
          type="button"
          className="walk-value-watch"
          aria-pressed={isWatched}
          aria-label={`Watch ${part.path}`}
          onClick={() =>
            isWatched ? walks.stopWatching(uri, part.path) : walks.watch(uri, part.path)
          }
        >
          {isWatched ? "Watched" : "Watch"}
        </button>
      </div>
      {isOpen && inside.length > 0 && (
        <ul>
          {inside.map((child) => (
            <ValueRow key={child.path} uri={uri} part={child} before={before} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function ValuesView({
  uri,
  values,
  before,
}: {
  readonly uri: DocumentUri;
  readonly values: WalkValues;
  readonly before: WalkValues | undefined;
}): ReactNode {
  const names = Object.entries(values);
  return (
    names.length > 0 && (
      <section className="walk-values" aria-label="Values">
        <ul>
          {names.map(([name, value]) => (
            <ValueRow key={name} uri={uri} part={{ name, path: name, value }} before={before} />
          ))}
        </ul>
      </section>
    )
  );
}
