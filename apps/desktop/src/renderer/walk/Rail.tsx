import type { DocumentUri } from "@irudd-text/core";
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useDesk, useGlass } from "../app/desk-context.ts";
import { Icon } from "../shared/Icon.tsx";
import type { PlayedWalk } from "./walk-player.ts";
import type { Walk, WalkStep } from "./walk.ts";
import { historyOf } from "./watch.ts";
import { valueInLine } from "./value-text.ts";

const LONGEST_WATCHED = 34;

interface PartOfWalk {
  readonly name: string | undefined;
  readonly steps: WalkStep[];
}

function partsOfWalk(steps: readonly WalkStep[]): readonly PartOfWalk[] {
  const parts: PartOfWalk[] = [];
  for (const step of steps) {
    const last = parts.at(-1);
    if (last && last.name === step.part) {
      last.steps.push(step);
    } else {
      parts.push({ name: step.part, steps: [step] });
    }
  }
  return parts;
}

function placeOf(index: number, count: number): string {
  return `${((index + 0.5) / count) * 100}%`;
}

function WatchedRow({
  uri,
  expression,
  stops,
  step,
}: {
  readonly uri: DocumentUri;
  readonly expression: string;
  readonly stops: readonly WalkStep[];
  readonly step: WalkStep;
}): ReactNode {
  const { walks } = useDesk();
  const history = useMemo(() => historyOf(stops, expression), [stops, expression]);
  const isRecorded = history.some(({ value }) => value !== undefined);
  const until = stops.indexOf(step);
  const latest = history.slice(0, until + 1).findLast(({ value }) => value !== undefined);
  return (
    <div className="walk-watched">
      <code title={expression}>{expression}</code>
      {isRecorded ? (
        <>
          <span className="walk-watched-now" data-old={latest?.stepId !== step.id || undefined}>
            {latest?.value === undefined ? "not yet" : valueInLine(latest.value, LONGEST_WATCHED)}
          </span>
          <div className="walk-watched-line">
            {history.map(
              ({ stepId, value, hasChanged }, index) =>
                hasChanged &&
                value !== undefined && (
                  <button
                    key={stepId}
                    type="button"
                    style={{ left: placeOf(index, stops.length) }}
                    data-now={stepId === latest?.stepId || undefined}
                    title={valueInLine(value, LONGEST_WATCHED * 3)}
                    aria-label={`${expression} became ${valueInLine(value, LONGEST_WATCHED)}`}
                    onClick={() => walks.go(uri, stepId)}
                  />
                ),
            )}
          </div>
        </>
      ) : (
        <span className="walk-not-recorded">
          Not in this recording.
          <button type="button" onClick={() => walks.askToRecord(uri, expression)}>
            Ask the agent to record it
          </button>
        </span>
      )}
      <button
        type="button"
        className="walk-stop-watching"
        aria-label={`Stop watching ${expression}`}
        onClick={() => walks.stopWatching(uri, expression)}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}

function useRoomAboveRail(isShown: boolean): RefObject<HTMLElement | null> {
  const rail = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = rail.current;
    const window = element?.closest<HTMLElement>(".window");
    if (!isShown || !element || !window) {
      return undefined;
    }
    const observer = new ResizeObserver(() =>
      window.style.setProperty("--rail-room", `${element.offsetHeight}px`),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.style.removeProperty("--rail-room");
    };
  }, [isShown]);
  return rail;
}

function WatchField({ uri, walk }: { readonly uri: DocumentUri; readonly walk: Walk }): ReactNode {
  const { walks } = useDesk();
  const [words, setWords] = useState("");
  const listId = useId();
  const names = useMemo(
    () => [...new Set(walk.steps.flatMap(({ values }) => Object.keys(values)))],
    [walk],
  );
  return (
    names.length > 0 && (
      <form
        className="walk-watch"
        onSubmit={(event) => {
          event.preventDefault();
          walks.watch(uri, words);
          setWords("");
        }}
      >
        <input
          aria-label="Watch a value"
          placeholder="Watch a value"
          list={listId}
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
        <datalist id={listId}>
          {names.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </form>
    )
  );
}

export function Rail({
  uri,
  walk,
  step,
  played,
  isShown,
}: {
  readonly uri: DocumentUri;
  readonly walk: Walk;
  readonly step: WalkStep;
  readonly played: PlayedWalk;
  readonly isShown: boolean;
}): ReactNode {
  const { walks } = useDesk();
  const line = useRef<HTMLDivElement>(null);
  const rail = useRoomAboveRail(isShown);
  const drafts = useGlass((state) => state.drafts);
  const questions = useGlass((state) => state.questions);
  const marked = useMemo(
    () =>
      new Set(
        [...drafts, ...questions.flatMap(({ marks }) => marks)]
          .filter((mark) => mark.uri === uri)
          .map(({ elementPath }) => elementPath),
      ),
    [drafts, questions, uri],
  );
  const { showsSmall, watched } = played;
  const stops = useMemo(
    () => walk.steps.filter((other) => showsSmall || !other.isSmall),
    [walk, showsSmall],
  );
  const parts = useMemo(() => partsOfWalk(stops), [stops]);
  const at = Math.max(0, stops.indexOf(step));
  const hasSmall = walk.steps.some(({ isSmall }) => isSmall);

  const goToPointer = (event: PointerEvent): void => {
    const bounds = line.current?.getBoundingClientRect();
    if (!bounds) {
      return;
    }
    const part = (event.clientX - bounds.left) / bounds.width;
    const index = Math.max(0, Math.min(stops.length - 1, Math.floor(part * stops.length)));
    const wanted = stops[index];
    if (wanted && wanted.id !== walks.now(uri)?.step.id) {
      walks.go(uri, wanted.id);
    }
  };

  return (
    <footer ref={rail} className="walk-rail" data-over-desk>
      {watched.map((expression) => (
        <WatchedRow key={expression} uri={uri} expression={expression} stops={stops} step={step} />
      ))}
      <div
        ref={line}
        className="walk-line-of-steps"
        role="slider"
        tabIndex={0}
        aria-label="Step"
        aria-valuemin={1}
        aria-valuemax={stops.length}
        aria-valuenow={at + 1}
        aria-valuetext={step.title}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          goToPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            goToPointer(event);
          }
        }}
      >
        {parts.map(({ name, steps }) => (
          <div
            key={steps[0]?.id}
            className="walk-part"
            data-now={steps.includes(step) || undefined}
            style={{ flexGrow: steps.length }}
          >
            {name !== undefined && <span>{name}</span>}
            <div>
              {steps.map((other) => (
                <i
                  key={other.id}
                  title={other.title}
                  data-small={other.isSmall || undefined}
                  data-marked={marked.has(other.id) || undefined}
                  data-done={stops.indexOf(other) < at || undefined}
                />
              ))}
            </div>
          </div>
        ))}
        <b style={{ left: placeOf(at, stops.length) }} />
      </div>
      <div className="walk-keys">
        <button
          type="button"
          className="key"
          disabled={!walks.neighbour(uri, -1)}
          onClick={() => walks.move(uri, -1)}
        >
          <Icon name="previous" />
          Back
        </button>
        <button
          type="button"
          className="key go"
          disabled={!walks.neighbour(uri, 1)}
          onClick={() => walks.move(uri, 1)}
        >
          Next
          <Icon name="next" />
        </button>
        <span>
          {at + 1} of {stops.length}
        </span>
        {hasSmall && (
          <label>
            <input
              type="checkbox"
              checked={showsSmall}
              onChange={(event) => walks.showSmall(uri, event.target.checked)}
            />
            Every step
          </label>
        )}
        <WatchField uri={uri} walk={walk} />
      </div>
    </footer>
  );
}
