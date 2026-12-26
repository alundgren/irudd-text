import "../theme/reading-font.css";
import type { Mark } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Textarea } from "@ui-sdk/react/textarea";
import type { KeyboardEvent, ReactNode } from "react";
import { useDesk, useDeskState, useDrafts, useGlass } from "../app/desk-context.ts";
import { Icon } from "../shared/Icon.tsx";
import { markAnswered } from "./glass.ts";
import type { PlacedMark } from "./mark-geometry.ts";

const ROOM_FOR_WORDS = 210;
const NARROWEST_WORDS = 140;
const WORDS_GAP = 12;

export interface MarkLayerProps {
  readonly uri: DocumentUri;
  readonly space: Mark["space"];
  readonly place: (mark: Mark) => PlacedMark | undefined;
  readonly width: number;
}

interface WordsPlace {
  readonly left: number;
  readonly top: number;
  readonly maxWidth: number;
}

function inside(left: number, top: number, width: number): WordsPlace {
  const within = Math.max(4, Math.min(left, width - NARROWEST_WORDS));
  return { left: within, top, maxWidth: Math.max(NARROWEST_WORDS, width - within - 8) };
}

function wordsPlace(mark: Mark, placed: PlacedMark, width: number): WordsPlace {
  if (mark.kind === "text") {
    return inside(placed.left, placed.top - 12, width);
  }
  const isRoomBeside = width - placed.right > ROOM_FOR_WORDS;
  return isRoomBeside
    ? inside(placed.right + WORDS_GAP, placed.top - 4, width)
    : inside(placed.left, placed.bottom + WORDS_GAP, width);
}

function MarkWords({ mark, isSent }: { readonly mark: Mark; readonly isSent: boolean }): ReactNode {
  const { glass } = useDesk();
  const isWriting = useGlass((state) => state.writingMarkId === mark.markId);
  const wipe = (
    <button
      type="button"
      className="key icon-key small-key mark-wipe"
      aria-label={`Wipe mark ${mark.number}`}
      onClick={() => glass.wipeMark(mark.markId)}
    >
      <Icon name="close" />
    </button>
  );
  if (!isWriting) {
    return (
      <>
        {mark.words && (
          <button
            type="button"
            className="mark-words"
            disabled={isSent}
            onClick={() => glass.write(mark.markId)}
          >
            {mark.words}
          </button>
        )}
        {wipe}
      </>
    );
  }
  const finishOnEnter = (event: KeyboardEvent): void => {
    const isDone = event.key === "Escape" || (event.key === "Enter" && !event.shiftKey);
    if (isDone && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      glass.write(undefined);
    }
  };
  return (
    <>
      <Textarea
        autoFocus
        autoResize
        rows={1}
        className="mark-words is-writing"
        aria-label={`Words for mark ${mark.number}`}
        placeholder={mark.kind === "text" ? "Write here" : "Say something, or leave it"}
        value={mark.words}
        onValueChange={(words) => glass.changeWords(mark.markId, words)}
        onKeyDown={finishOnEnter}
        onBlur={() => glass.write(undefined)}
      />
      {wipe}
    </>
  );
}

function nameOfNumber({ number }: Mark, isSent: boolean, hasNews: boolean): string {
  if (hasNews) {
    return `Show the answer to mark ${number}`;
  }
  return isSent ? `Mark ${number}` : `Write on mark ${number}`;
}

export function MarkLayer({ uri, space, place, width }: MarkLayerProps): ReactNode {
  const desk = useDesk();
  const { glass } = desk;
  const drafts = useDrafts();
  const questions = useGlass((state) => state.questions);
  const unseen = useGlass((state) => state.unseenAnswerIds);
  useDeskState((state) => state.settings.textSize);
  const isHere = (mark: Mark): boolean => mark.uri === uri && mark.space === space;
  const sent = questions.flatMap((question) => question.marks).filter(isHere);
  const shown = [...sent, ...drafts.filter(isHere)].flatMap((mark) => {
    const placed = place(mark);
    return placed ? [{ mark, isSent: sent.includes(mark), placed }] : [];
  });
  if (shown.length === 0) {
    return null;
  }
  return (
    <div className="mark-layer">
      <svg aria-hidden="true">
        {shown
          .filter(({ mark }) => mark.head === undefined)
          .map(({ mark, isSent, placed }) => (
            <path
              key={mark.markId}
              className="ink"
              data-kind={mark.kind}
              data-sent={isSent || undefined}
              d={placed.path}
            />
          ))}
      </svg>
      {shown.map(({ mark, isSent, placed }) => {
        const words = wordsPlace(mark, placed, width);
        const news = questions
          .flatMap((question) =>
            question.answers.filter((answer) => markAnswered(question, answer) === mark),
          )
          .find((answer) => unseen.has(answer.answerId));
        const corner = mark.kind === "box" ? { x: placed.left, y: placed.top } : placed.start;
        return (
          <div key={mark.markId} data-mark={mark.markId} data-mark-part>
            {mark.kind !== "text" && (
              <button
                type="button"
                className="mark-number"
                data-sent={isSent || undefined}
                data-news={news !== undefined || undefined}
                style={{ left: corner.x - 14, top: Math.max(1, corner.y - 13) }}
                aria-label={nameOfNumber(mark, isSent, news !== undefined)}
                onClick={() => {
                  if (news) {
                    desk.goToAnswer(news.answerId);
                  } else if (!isSent) {
                    glass.write(mark.markId);
                  }
                }}
              >
                {mark.number}
              </button>
            )}
            <div className="mark-says" style={words}>
              <MarkWords mark={mark} isSent={isSent} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
