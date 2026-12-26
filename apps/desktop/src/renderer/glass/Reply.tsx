import "../theme/reading-font.css";
import { Button } from "@ui-sdk/react/button";
import { Fragment, type ReactNode } from "react";
import { useDesk, useDeskState, useGlass } from "../app/desk-context.ts";
import { useMessagePlace } from "./message-place.ts";
import { MarkdownPage } from "../preview/MarkdownPage.tsx";
import { AnswerPicture } from "./AnswerPicture.tsx";
import { useNoteLinks } from "./NotesOverlay.tsx";

export function Reply(): ReactNode {
  const desk = useDesk();
  const place = useMessagePlace();
  const links = useNoteLinks();
  const openReplyId = useDeskState((state) => state.openReplyId);
  const question = useGlass((state) =>
    state.questions.find((asked) => asked.questionId === openReplyId),
  );
  if (!question) {
    return null;
  }
  const close = (): void => desk.state.patch({ openReplyId: undefined });
  return (
    <section className="reply" aria-label="Answer to your message" data-over-desk {...place}>
      <h3>{question.message}</h3>
      <div className="reply-text">
        {question.answers
          .filter((answer) => answer.place === undefined)
          .map((answer) => (
            <Fragment key={answer.answerId}>
              <MarkdownPage markdown={answer.text} links={links} />
              <AnswerPicture svg={answer.picture} />
            </Fragment>
          ))}
      </div>
      <div className="composer-actions">
        <Button
          className="key small-key"
          onClick={() => desk.glass.wipeQuestion(question.questionId)}
        >
          Wipe
        </Button>
        <Button className="key" onClick={close}>
          Close
        </Button>
      </div>
    </section>
  );
}
