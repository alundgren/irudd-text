import type { Answer, Mark, Question } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Fragment, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useDesk, useDeskState, useGlass, useArrangement } from "../app/desk-context.ts";
import { InlineContent, type PageLinks } from "../preview/InlineContent.tsx";
import { MarkdownPage } from "../preview/MarkdownPage.tsx";
import { parseInline } from "../preview/markdown/inline.ts";
import { Icon } from "../shared/Icon.tsx";
import { sheetAt } from "../sheets/arrangement.ts";
import { AnswerPicture } from "./AnswerPicture.tsx";
import { markAnswered, sheetOfAnswer } from "./glass.ts";
import { stackNotes } from "./mark-geometry.ts";
import { toClientPoint, toPanePoint, type Pane, type Panes } from "./panes.ts";
import { drawnScaleOf } from "@irudd-text/editor-view";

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
  if (sheetOfAnswer(question, answer) !== uri) {
    return undefined;
  }
  const mark = markAnswered(question, answer);
  const { place } = answer;
  return {
    key: answer.answerId,
    answerId: answer.answerId,
    heading: mark?.words || question.message,
    text: answer.text,
    picture: answer.picture,
    mark: place ? undefined : mark,
    offset: place ? place.anchor.from : mark?.anchor?.from,
  };
}

const EMPTY_NOTES: readonly NoteToShow[] = [];

function useNotes(uri: DocumentUri): readonly NoteToShow[] {
  const { glass } = useDesk();
  const questions = useGlass((state) => state.questions);
  const isSceneShown = useDeskState((state) => state.shownScene !== undefined);
  const isOpen = useGlass(() => glass.showsAnswersOn(uri));
  const isHidden = isSceneShown || !isOpen;
  return useMemo(() => {
    if (isHidden || questions.length === 0) {
      return EMPTY_NOTES;
    }
    return questions.flatMap((question) =>
      question.answers.flatMap((answer) => {
        const note = noteForAnswer(uri, question, answer);
        const wipe = (): void => glass.wipeAnswer(question.questionId, answer.answerId);
        return note ? [{ ...note, wipe }] : [];
      }),
    );
  }, [glass, isHidden, questions, uri]);
}

interface NotePlace {
  readonly right: number | undefined;
  readonly top: number;
}

function findPlace(panes: Panes, uri: DocumentUri, note: NoteToShow): NotePlace | undefined {
  const own = note.mark ? panes.at(uri, note.mark.space) : undefined;
  const placed = note.mark && own?.place(note.mark);
  if (own && note.mark && placed) {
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
  const at = toClientPoint(pane, { x: right ?? 0, y: top });
  const paneRight = pane.element.getBoundingClientRect().right;
  const toSheetX = (clientX: number): number => (clientX - bounds.left) / scale;
  return {
    top: (at.y - bounds.top) / scale,
    right: right === undefined ? undefined : toSheetX(Math.min(paneRight, at.x)),
  };
}

export function useNoteLinks(): PageLinks {
  const desk = useDesk();
  return useMemo(
    (): PageLinks => ({
      pictureUrl: () => undefined,
      follow: (href) => desk.state.patch({ linkToConfirm: href }),
    }),
    [desk],
  );
}

function SceneNoteContent({ words }: { readonly words: string }): ReactNode {
  const links = useNoteLinks();
  return (
    <div className="scene-note" role="note">
      <MarkdownPage markdown={words} links={links} />
    </div>
  );
}

export function SceneNote({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const words = useDeskState(
    (state) => state.shownScene?.sheets.find((sheet) => sheet.place.uri === uri)?.note,
  );
  return words === undefined ? null : <SceneNoteContent words={words} />;
}

function NotesOverlay({
  uri,
  notes,
}: {
  readonly uri: DocumentUri;
  readonly notes: readonly NoteToShow[];
}): ReactNode {
  const desk = useDesk();
  const view = useArrangement((arrangement) => sheetAt(arrangement, uri)?.view);
  const elements = useRef(new Map<string, HTMLElement>());
  const leaders = useRef(new Map<string, SVGPathElement>());
  const column = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    let seenTimer: ReturnType<typeof setTimeout> | undefined;
    const markSeen = (): void => {
      seenTimer = undefined;
      const viewport = document.querySelector("[data-desk]")?.getBoundingClientRect();
      if (!viewport || !desk.stage.isReadable(uri) || document.hidden) {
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
      const sheetWidth = column.current?.offsetLeft ?? 0;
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
    const sheet = column.current?.parentElement;
    if (sheet) {
      observer.observe(sheet);
    }
    const stopListening = [desk.panes.onMoved(place), desk.stage.view.subscribe(place)];
    return () => {
      clearTimeout(seenTimer);
      observer.disconnect();
      stopListening.forEach((stop) => stop());
    };
  }, [desk, notes, uri, view]);

  const links = useNoteLinks();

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
              <AnswerPicture svg={note.picture} />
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

export function Notes({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const notes = useNotes(uri);
  return notes.length === 0 ? null : <NotesOverlay uri={uri} notes={notes} />;
}
