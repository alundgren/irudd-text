import type { Answer, Question } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { useMemo, type ReactNode } from "react";
import { useDesk, useDeskState, useGlass } from "../app/desk-context.ts";
import { LazyNotesOverlay, LazySceneNoteContent } from "../app/lazy-views.ts";
import { markAnswered, sheetOfAnswer } from "./glass.ts";
import type { NoteToShow } from "./NotesOverlay.tsx";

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

export function SceneNote({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const words = useDeskState(
    (state) => state.shownScene?.sheets.find((sheet) => sheet.place.uri === uri)?.note,
  );
  return words === undefined ? null : <LazySceneNoteContent.Component words={words} />;
}

export function Notes({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const notes = useNotes(uri);
  return notes.length === 0 ? null : <LazyNotesOverlay.Component uri={uri} notes={notes} />;
}
