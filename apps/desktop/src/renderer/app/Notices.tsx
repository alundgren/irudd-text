import type { Answer, Question, Scene } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import { useEffect, useState, type ReactNode } from "react";
import { workingNoticeOf } from "../glass/agent-status.ts";
import { markAnswered, sheetOfAnswer } from "../glass/glass.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import { MOST_SHOWN } from "../sheets/arrangement.ts";
import { useArrangement, useDesk, useDeskState, useGlass, useStage } from "./desk-context.ts";
import { useUpdates } from "./use-updates.ts";

function Notice({
  children,
  actions,
  isProblem = false,
  isScene = false,
  onHide,
}: {
  readonly children: ReactNode;
  readonly actions?: ReactNode;
  readonly isProblem?: boolean;
  readonly isScene?: boolean;
  readonly onHide?: (() => void) | undefined;
}): ReactNode {
  return (
    <div
      className="notice"
      role={isProblem ? "alert" : "status"}
      data-problem={isProblem || undefined}
      data-scene={isScene || undefined}
    >
      {children}
      {(actions !== undefined || onHide !== undefined) && (
        <div className="notice-actions">
          {actions}
          {onHide && (
            <button
              type="button"
              className="key icon-key small-key"
              aria-label="Hide"
              onClick={onHide}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface UnseenAnswerEntry {
  readonly question: Question;
  readonly answer: Answer;
  readonly uri: DocumentUri | undefined;
}

function isMarkVisibleOnDesk(markId: string): boolean {
  const viewport = document.querySelector("[data-desk]")?.getBoundingClientRect();
  if (!viewport) {
    return false;
  }
  const target =
    document.querySelector(`[data-mark="${CSS.escape(markId)}"] .mark-number`) ??
    document.querySelector(`[data-mark="${CSS.escape(markId)}"]`);
  if (!target) {
    return false;
  }
  const bounds = target.getBoundingClientRect();
  if (bounds.width === 0 && bounds.height === 0) {
    return false;
  }
  return (
    bounds.right > viewport.left &&
    bounds.left < viewport.right &&
    bounds.bottom > viewport.top &&
    bounds.top < viewport.bottom
  );
}

function findOffscreenAnswers(
  questions: readonly Question[],
  unseen: ReadonlySet<string>,
  shownUris: ReadonlySet<DocumentUri>,
  isStashOpen: boolean,
  openReplyId: string | undefined,
  isReadable: (uri: DocumentUri) => boolean,
): readonly UnseenAnswerEntry[] {
  const offscreen: UnseenAnswerEntry[] = [];
  for (const question of questions) {
    for (const answer of question.answers) {
      if (!unseen.has(answer.answerId)) {
        continue;
      }
      const mark = markAnswered(question, answer);
      const uri = sheetOfAnswer(question, answer);
      if (mark === undefined) {
        if (openReplyId !== question.questionId) {
          offscreen.push({ question, answer, uri });
        }
        continue;
      }
      const isOnScreen =
        !isStashOpen &&
        uri !== undefined &&
        shownUris.has(uri) &&
        isReadable(uri) &&
        isMarkVisibleOnDesk(mark.markId);
      if (!isOnScreen) {
        offscreen.push({ question, answer, uri });
      }
    }
  }
  return offscreen;
}

function AgentWorkingNotice(): ReactNode {
  const presence = useDeskState((state) => state.presence);
  const folderId = useDeskState((state) => state.folder?.folderId ?? null);
  const questions = useGlass((state) => state.questions);
  const [dismissedQuestionId, setDismissedQuestionId] = useState<string>();
  const notice = workingNoticeOf(presence, questions, folderId);
  if (!notice || notice.questionId === dismissedQuestionId) {
    return null;
  }
  return (
    <Notice onHide={() => setDismissedQuestionId(notice.questionId)}>
      <span className="working-dot" aria-hidden="true" />
      <p>{notice.words}</p>
    </Notice>
  );
}

function AnswerNotice(): ReactNode {
  const desk = useDesk();
  const agents = useDeskState((state) => state.presence.agents);
  const questions = useGlass((state) => state.questions);
  const unseen = useGlass((state) => state.unseenAnswerIds);
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const shown = useArrangement((arrangement) => arrangement.shown);
  const openReplyId = useDeskState((state) => state.openReplyId);
  const [dismissedKey, setDismissedKey] = useState<string>();
  const [offscreen, setOffscreen] = useState<readonly UnseenAnswerEntry[]>([]);

  useEffect(() => {
    if (unseen.size === 0 || isStashOpen) {
      setOffscreen([]);
      return;
    }
    const shownSet = new Set(shown);
    const compute = (): void => {
      setOffscreen(
        findOffscreenAnswers(questions, unseen, shownSet, isStashOpen, openReplyId, (uri) =>
          desk.stage.isReadable(uri),
        ),
      );
    };
    const frame = requestAnimationFrame(compute);
    const deskElement = document.querySelector("[data-desk]");
    const onViewChange = (): void => compute();
    deskElement?.addEventListener("scroll", onViewChange, { capture: true, passive: true });
    window.addEventListener("resize", onViewChange, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      deskElement?.removeEventListener("scroll", onViewChange, { capture: true });
      window.removeEventListener("resize", onViewChange);
    };
  }, [desk, isStashOpen, openReplyId, questions, shown, unseen]);

  if (offscreen.length === 0) {
    return null;
  }
  const noticeKey = offscreen.map((entry) => entry.answer.answerId).join(",");
  if (noticeKey === dismissedKey) {
    return null;
  }
  const first = offscreen[0]!;
  const who =
    first.question.agentName ??
    agents.find((agent) => agent.agentId === first.question.agentId)?.name ??
    "Agent";
  return (
    <Notice
      onHide={() => setDismissedKey(noticeKey)}
      actions={
        <Button className="key go" onClick={() => desk.goToAnswer(first.answer.answerId)}>
          Look
        </Button>
      }
    >
      <p>
        {offscreen.length > 1 ? (
          `${offscreen.length} new answers`
        ) : first.uri !== undefined ? (
          <>
            {who} answered in <b>{fileNameOf(first.uri)}</b>
          </>
        ) : (
          `${who} answered`
        )}
      </p>
    </Notice>
  );
}

function SceneNotice({ scene }: { readonly scene: Scene }): ReactNode {
  const desk = useDesk();
  const others = new Set(scene.sheets.map(({ place }) => place.uri)).size - MOST_SHOWN;
  const isShown = useDeskState((state) => state.shownScene?.sceneId === scene.sceneId);
  if (isShown) {
    return (
      <Notice isScene>
        <p>
          <b>{scene.title}</b> from {scene.agentName}
          {others > 0 && `. ${others} more in the stash`}
        </p>
        <Button className="key go" onClick={() => desk.backToOwnFiles()}>
          Back to yours
        </Button>
        <Button className="key" onClick={() => desk.keepScene()}>
          Keep these files
        </Button>
      </Notice>
    );
  }
  return (
    <Notice onHide={() => desk.removeScene(scene)}>
      <p>
        {scene.agentName} showed you <b>{scene.title}</b>
      </p>
      <Button className="key go" onClick={() => desk.lookAtScene(scene)}>
        Look
      </Button>
    </Notice>
  );
}

function UpdateNotice(): ReactNode {
  const { bridge } = useDesk();
  const updates = useUpdates();
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string>();
  if (updates?.phase !== "ready") {
    return null;
  }
  return (
    <Notice isProblem={error !== undefined}>
      <p>{error ?? updates.message}</p>
      <Button
        className="key go"
        disabled={restarting}
        onClick={() => {
          setRestarting(true);
          setError(undefined);
          bridge
            .restartToUpdate()
            .catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : "Could not restart. Try again.");
            })
            .finally(() => setRestarting(false));
        }}
      >
        Restart to update
      </Button>
    </Notice>
  );
}

function RecoveryNotices(): ReactNode {
  const desk = useDesk();
  const recovery = useDeskState((state) => state.recovery);
  const damagedNoticeDismissed = useDeskState((state) => state.damagedNoticeDismissed);
  return (
    <>
      {recovery.wasDamaged && !damagedNoticeDismissed && (
        <Notice isProblem onHide={() => desk.state.patch({ damagedNoticeDismissed: true })}>
          <div className="notice-body">
            <p>
              {recovery.damagedCopyPath
                ? `The recovery file was damaged, so irudd-text started fresh. A copy was kept at ${recovery.damagedCopyPath}.`
                : "The recovery file was damaged and could not be replaced. Nothing was deleted."}
            </p>
            {recovery.damagedCopyPath && (
              <Button className="key" onClick={() => desk.copyText(recovery.damagedCopyPath!)}>
                Copy path
              </Button>
            )}
          </div>
        </Notice>
      )}
      {!recovery.isProtected && (
        <Notice isProblem>
          <p>
            Unsaved work is not being protected right now. Edits and saves still work — save your
            files to keep changes.
          </p>
        </Notice>
      )}
    </>
  );
}

export function Notices(): ReactNode {
  const desk = useDesk();
  const scenes = useDeskState((state) => state.scenes);
  const problem = useDeskState((state) => state.problem);
  const authorityLost = useDeskState((state) => state.authorityLost);
  return (
    <div className="notices" data-over-desk>
      {authorityLost && (
        <Notice isProblem>
          <p>The part that keeps your files stopped. Your changes are safe. Restart the app.</p>
        </Notice>
      )}
      {!authorityLost && <RecoveryNotices />}
      {problem !== undefined && !authorityLost && (
        <Notice isProblem onHide={() => desk.state.patch({ problem: undefined })}>
          <p>{problem}</p>
        </Notice>
      )}
      <UpdateNotice />
      <AgentWorkingNotice />
      <AnswerNotice />
      {scenes.map((scene) => (
        <SceneNotice key={scene.sceneId} scene={scene} />
      ))}
    </div>
  );
}
