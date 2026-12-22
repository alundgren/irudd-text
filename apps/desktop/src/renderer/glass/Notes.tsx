import type { Answer, Mark, Question } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Fragment, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useDesk, useDeskState, useGlass, useStrip } from "../app/desk-context.ts";
import { InlineContent, type PageLinks } from "../preview/InlineContent.tsx";
import { MarkdownPage } from "../preview/MarkdownPage.tsx";
import { parseInline } from "../preview/markdown/inline.ts";
import { Icon } from "../shared/Icon.tsx";
import { sheetAt } from "../strip/strip-model.ts";
import { stackNotes } from "./mark-geometry.ts";
import { drawnScaleOf, toPanePoint, type Pane, type Panes } from "./panes.ts";

const NOTE_GAP = 12;
const NOTE_LIFT = 14;
const LEADER_ENTERS_AT = 22;
const SEEN_AFTER_MS = 700;

interface NoteToShow {
  readonly key: string;
  readonly answerId: string;
  readonly heading: string;
  readonly text: string;
  readonly picture: string | undefined;
  readonly mark: Mark | undefined;
  readonly offset: number | undefined;
  readonly wipe: () => void;
}

function noteForAnswer(
  uri: DocumentUri,
  question: Question,
  answer: Answer,
): Omit<NoteToShow, "wipe"> | undefined {
  const isGeneral = answer.markId === undefined && answer.place === undefined;
  const mark = isGeneral
    ? question.marks[0]
    : question.marks.find((candidate) => candidate.markId === answer.markId);
  const place = answer.place;
  const isAtPlace = place?.uri === uri;
  if (!isAtPlace && (place !== undefined || mark?.uri !== uri)) {
    return undefined;
  }
  return {
    key: answer.answerId,
    answerId: answer.answerId,
    heading: mark?.words || question.message,
    text: answer.text,
    picture: answer.picture,
    mark: isAtPlace ? undefined : mark,
    offset: isAtPlace ? place.anchor.from : mark?.anchor?.from,
  };
}

function useNotes(uri: DocumentUri): readonly NoteToShow[] {
  const { glass } = useDesk();
  const questions = useGlass((state) => state.questions);
  const isSceneShown = useDeskState((state) => state.shownScene !== undefined);
  return useMemo(() => {
    const answers = questions.flatMap((question) =>
      question.answers.flatMap((answer) => {
        const note = noteForAnswer(uri, question, answer);
        const { mark } = note ?? {};
        const wipe = (): void => {
          if (mark) {
            glass.wipeMark(mark.markId);
          } else {
            glass.wipeQuestion(question.questionId);
          }
        };
        return note ? [{ ...note, wipe }] : [];
      }),
    );
    return isSceneShown ? [] : answers;
  }, [glass, isSceneShown, questions, uri]);
}

interface NotePlace {
  readonly right: number | undefined;
  readonly top: number;
}

function findPlace(panes: Panes, uri: DocumentUri, note: NoteToShow): NotePlace | undefined {
  const own = note.mark ? panes.at(uri, note.mark.space) : undefined;
  if (own && note.mark) {
    const placed = own.place(note.mark);
    const words = own.element
      .querySelector<HTMLElement>(`[data-mark="${note.mark.markId}"] .mark-words`)
      ?.getBoundingClientRect();
    const right = words ? toPanePoint(own, words.right, words.top).x : placed.right;
    return inSheet(own, placed.top, Math.max(placed.right, right));
  }
  for (const pane of [panes.at(uri, "text"), panes.at(uri, "page")]) {
    const top = note.offset === undefined ? undefined : pane?.topOfOffset(note.offset);
    if (pane && top !== undefined) {
      return inSheet(pane, top, undefined);
    }
  }
  return undefined;
}

function inSheet(pane: Pane, top: number, right: number | undefined): NotePlace | undefined {
  const sheet = pane.element.closest<HTMLElement>("[data-sheet]");
  if (!sheet) {
    return undefined;
  }
  const scale = drawnScaleOf(sheet);
  const bounds = sheet.getBoundingClientRect();
  const origin = pane.origin();
  const paneRight = pane.element.getBoundingClientRect().right;
  const toSheetX = (clientX: number): number => (clientX - bounds.left) / scale;
  return {
    top: (origin.y - bounds.top) / scale + top,
    right:
      right === undefined ? undefined : Math.min(toSheetX(paneRight), toSheetX(origin.x) + right),
  };
}

function useNoteLinks(): PageLinks {
  const desk = useDesk();
  return useMemo(
    (): PageLinks => ({
      pictureUrl: () => undefined,
      follow: (href) => desk.state.patch({ linkToConfirm: href }),
    }),
    [desk],
  );
}

export function SceneNote({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const links = useNoteLinks();
  const words = useDeskState(
    (state) => state.shownScene?.sheets.find((sheet) => sheet.place.uri === uri)?.note,
  );
  return words === undefined ? null : (
    <div className="scene-note" role="note">
      <MarkdownPage markdown={words} links={links} />
    </div>
  );
}

export function Notes({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const desk = useDesk();
  const notes = useNotes(uri);
  const view = useStrip((strip) => sheetAt(strip, uri)?.view);
  const elements = useRef(new Map<string, HTMLElement>());
  const leaders = useRef(new Map<string, SVGPathElement>());
  const column = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    let seenTimer: ReturnType<typeof setTimeout> | undefined;
    const markSeen = (): void => {
      seenTimer = undefined;
      const viewport = document.querySelector("[data-strip]")?.getBoundingClientRect();
      if (!viewport || desk.stage.view.get().distance !== "text" || document.hidden) {
        return;
      }
      const seen = notes.flatMap(({ key, answerId }) => {
        const bounds = elements.current.get(key)?.getBoundingClientRect();
        const isShown =
          bounds !== undefined &&
          bounds.left < viewport.right - bounds.width / 2 &&
          bounds.right > viewport.left + bounds.width / 2 &&
          bounds.top < viewport.bottom - LEADER_ENTERS_AT &&
          bounds.bottom > viewport.top + LEADER_ENTERS_AT;
        return isShown ? [answerId] : [];
      });
      desk.glass.answersSeen(seen);
    };
    const place = (): void => {
      const sheetWidth = column.current?.parentElement?.offsetWidth ?? 0;
      const placed = notes.flatMap((note) => {
        const found = findPlace(desk.panes, uri, note);
        const height = elements.current.get(note.key)?.offsetHeight ?? 0;
        return found ? [{ ...found, key: note.key, height, wantedTop: found.top - NOTE_LIFT }] : [];
      });
      const tops = stackNotes(placed, NOTE_GAP);
      for (const { key, right, top } of placed) {
        const noteTop = tops.get(key) ?? 0;
        elements.current.get(key)?.style.setProperty("transform", `translateY(${noteTop}px)`);
        const from = { x: (right ?? sheetWidth - 24) + 6, y: top + LEADER_ENTERS_AT / 2 };
        const to = { x: sheetWidth + 18, y: noteTop + LEADER_ENTERS_AT };
        const bend = (to.x - from.x) / 2;
        leaders.current
          .get(key)
          ?.setAttribute(
            "d",
            `M${from.x},${from.y}C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}`,
          );
      }
      seenTimer ??= setTimeout(markSeen, SEEN_AFTER_MS);
    };
    place();
    const observer = new ResizeObserver(place);
    for (const element of elements.current.values()) {
      observer.observe(element);
    }
    const stopListening = [desk.panes.onMoved(place), desk.stage.view.subscribe(place)];
    return () => {
      clearTimeout(seenTimer);
      observer.disconnect();
      stopListening.forEach((stop) => stop());
    };
  }, [desk, notes, uri, view]);

  const links = useNoteLinks();

  if (notes.length === 0) {
    return null;
  }
  const register = <E extends Element>(map: Map<string, E>, key: string) => {
    return (element: E | null): void => {
      if (element) {
        map.set(key, element);
      } else {
        map.delete(key);
      }
    };
  };
  return (
    <>
      <svg className="leaders" aria-hidden="true">
        {notes.map((note) => (
          <path key={note.key} ref={register(leaders.current, note.key)} />
        ))}
      </svg>
      <div ref={column} className="notes" data-over-desk>
        {notes.map((note) => (
          <Fragment key={note.key}>
            <section
              ref={register(elements.current, note.key)}
              className="note"
              aria-label={note.heading ? `Answer to ${note.heading}` : "Answer"}
            >
              {note.heading && (
                <h3>
                  <InlineContent content={parseInline(note.heading)} links={links} />
                </h3>
              )}
              <MarkdownPage markdown={note.text} links={links} />
              {note.picture && (
                <img
                  src={`data:image/svg+xml;utf8,${encodeURIComponent(note.picture)}`}
                  alt="Picture that belongs to the answer"
                />
              )}
              <button
                type="button"
                className="mark-wipe"
                aria-label="Wipe this answer"
                onClick={note.wipe}
              >
                <Icon name="close" />
              </button>
            </section>
          </Fragment>
        ))}
      </div>
    </>
  );
}
