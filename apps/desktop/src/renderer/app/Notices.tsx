import type { Answer, Question } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { UpdateStatus } from "../../ipc.contract.ts";
import { workingNoticeOf } from "../glass/agent-status.ts";
import { markAnswered, sheetOfAnswer } from "../glass/glass.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import { IconButton } from "../shared/IconButton.tsx";
import { useOnFrame } from "../sheets/use-on-frame.ts";
import { useArrangement, useDesk, useDeskState, useGlass, useStage } from "./desk-context.ts";
import { placeNoticesInDesk, type RectLike } from "./notice-layout.ts";
import { useUpdates } from "./use-updates.ts";

export function updateReadyKeyOf(updates: UpdateStatus | undefined): string | undefined {
  if (updates?.phase !== "ready" || updates.restarting) {
    return undefined;
  }
  return `${updates.nextCommit ?? ""}:${updates.message}`;
}

interface UnseenAnswerEntry {
  readonly question: Question;
  readonly answer: Answer;
  readonly uri: DocumentUri | undefined;
}

interface CornerNoticeItem {
  readonly id: string;
  readonly kind: "problem" | "damaged" | "answer" | "working";
  readonly isProblem: boolean;
  readonly content: ReactNode;
  readonly action?: ReactNode;
  readonly onDismiss: () => void;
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

function RestartingUpdateStrip({ updates }: { readonly updates: UpdateStatus }): ReactNode {
  const desk = useDesk();
  const [canceling, setCanceling] = useState(false);
  const [error, setError] = useState<string>();
  const canCancel = updates.phase === "checking" || updates.phase === "building";
  return (
    <div
      className="top-strip"
      role={error !== undefined ? "alert" : "status"}
      data-problem={error !== undefined || undefined}
    >
      <p>{error ?? updates.message}</p>
      <div className="top-strip-actions">
        <Button
          className="key small-key"
          disabled={!canCancel || canceling}
          onClick={() => {
            setCanceling(true);
            setError(undefined);
            desk.bridge
              .cancelUpdate()
              .catch((cause: unknown) => {
                setError(cause instanceof Error ? cause.message : "Could not cancel. Try again.");
              })
              .finally(() => setCanceling(false));
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

function RestartErrorUpdateStrip({
  message,
  onDismiss,
}: {
  readonly message: string;
  readonly onDismiss: () => void;
}): ReactNode {
  const desk = useDesk();
  const [error, setError] = useState<string>();
  return (
    <div className="top-strip" role="alert" data-problem>
      <p>{error ?? message}</p>
      <div className="top-strip-actions">
        <Button
          className="key small-key"
          onClick={() => {
            setError(undefined);
            desk.bridge.checkForUpdates().then(onDismiss, (cause: unknown) => {
              setError(
                cause instanceof Error ? cause.message : "Could not check for updates. Try again.",
              );
            });
          }}
        >
          Retry update
        </Button>
        <IconButton
          icon="close"
          name="Hide"
          isSmall
          onPress={() => {
            setError(undefined);
            onDismiss();
          }}
        />
      </div>
    </div>
  );
}

function ReadyUpdateStrip({
  message,
  updateKey,
  error,
  onRestart,
  onHide,
}: {
  readonly message: string;
  readonly updateKey: string;
  readonly error: string | undefined;
  readonly onRestart: () => void;
  readonly onHide: () => void;
}): ReactNode {
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    setRestarting(false);
  }, [updateKey, error]);

  return (
    <div
      className="top-strip"
      role={error !== undefined ? "alert" : "status"}
      data-problem={error !== undefined || undefined}
    >
      <p>{error ?? message}</p>
      <div className="top-strip-actions">
        <Button
          className="key small-key go"
          disabled={restarting}
          onClick={() => {
            setRestarting(true);
            onRestart();
          }}
        >
          Restart to update
        </Button>
        <IconButton icon="close" name="Hide" isSmall onPress={onHide} />
      </div>
    </div>
  );
}

function UpdateStrip({
  updates,
  showsRestartError,
  onDismissRestartError,
  activationError,
  onRestart,
  onHideReady,
}: {
  readonly updates: UpdateStatus | undefined;
  readonly showsRestartError: boolean;
  readonly onDismissRestartError: () => void;
  readonly activationError: string | undefined;
  readonly onRestart: () => void;
  readonly onHideReady: (updateKey: string) => void;
}): ReactNode {
  const hiddenUpdateKey = useDeskState((state) => state.hiddenUpdateKey);
  if (!updates) {
    return null;
  }
  if (updates.restarting) {
    return <RestartingUpdateStrip updates={updates} />;
  }
  if (showsRestartError) {
    return <RestartErrorUpdateStrip message={updates.message} onDismiss={onDismissRestartError} />;
  }
  const updateKey = updateReadyKeyOf(updates);
  if (updateKey === undefined || hiddenUpdateKey === updateKey) {
    return null;
  }
  return (
    <ReadyUpdateStrip
      message={updates.message}
      updateKey={updateKey}
      error={activationError}
      onRestart={onRestart}
      onHide={() => onHideReady(updateKey)}
    />
  );
}

function restartErrorKeyOf(updates: UpdateStatus | undefined): string | undefined {
  if (updates?.phase !== "error" || !updates.restartFailed) {
    return undefined;
  }
  return `${updates.message}:${updates.output ?? ""}`;
}

export function TopStrips(): ReactNode {
  const desk = useDesk();
  const authorityLost = useDeskState((state) => state.authorityLost);
  const recovery = useDeskState((state) => state.recovery);
  const updates = useUpdates();
  const hiddenUpdateKey = useDeskState((state) => state.hiddenUpdateKey);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string>();
  const [activationError, setActivationError] = useState<string>();

  const updateKey = updateReadyKeyOf(updates);
  const restartErrorKey = restartErrorKeyOf(updates);
  const showsRestartError = restartErrorKey !== undefined && dismissedErrorKey !== restartErrorKey;
  const showsUpdate =
    Boolean(updates?.restarting) ||
    showsRestartError ||
    (updateKey !== undefined && hiddenUpdateKey !== updateKey);
  const showsUnprotected = !authorityLost && !recovery.isProtected;
  if (!authorityLost && !showsUnprotected && !showsUpdate) {
    return null;
  }
  return (
    <div className="top-strips">
      {authorityLost && (
        <div className="top-strip" role="alert" data-problem>
          <p>The part that keeps your files stopped. Your changes are safe. Restart the app.</p>
        </div>
      )}
      {showsUnprotected && (
        <div className="top-strip" role="alert" data-problem>
          <p>
            Unsaved work is not being protected right now. Edits and saves still work — save your
            files to keep changes.
          </p>
        </div>
      )}
      <UpdateStrip
        updates={updates}
        showsRestartError={showsRestartError}
        onDismissRestartError={() => setDismissedErrorKey(restartErrorKey)}
        activationError={updateKey !== undefined ? activationError : undefined}
        onRestart={() => {
          setActivationError(undefined);
          desk.bridge.restartToUpdate().catch((cause: unknown) => {
            setActivationError(
              cause instanceof Error ? cause.message : "Could not restart. Try again.",
            );
          });
        }}
        onHideReady={(key) => {
          setActivationError(undefined);
          desk.state.patch({ hiddenUpdateKey: key });
        }}
      />
    </div>
  );
}

function NoticeRow({ item }: { readonly item: CornerNoticeItem }): ReactNode {
  return (
    <div
      className="notice-row"
      role={item.isProblem ? "alert" : "status"}
      data-problem={item.isProblem || undefined}
    >
      {item.content}
      <div className="notice-row-actions">
        {item.action}
        <button
          type="button"
          className="key icon-key small-key"
          aria-label="Hide"
          onClick={item.onDismiss}
        >
          <Icon name="close" />
        </button>
      </div>
    </div>
  );
}

function noticeCountLabel(count: number): string {
  return count === 1 ? "1 notice" : `${count} notices`;
}

function foldedLabelFor(items: readonly CornerNoticeItem[]): {
  readonly words: string;
  readonly ariaLabel: string;
  readonly signal: "answer" | "working" | "none";
  readonly isProblem: boolean;
} {
  const hasAnswer = items.some((item) => item.kind === "answer");
  const hasProblem = items.some((item) => item.isProblem);
  const count = noticeCountLabel(items.length);
  if (items.length === 1 && hasAnswer) {
    return {
      words: "1 new answer",
      ariaLabel: "Show 1 new answer",
      signal: "answer",
      isProblem: false,
    };
  }
  if (items.length === 1 && hasProblem) {
    return {
      words: "1 problem",
      ariaLabel: "Show 1 problem",
      signal: "none",
      isProblem: true,
    };
  }
  if (hasAnswer) {
    const words = `New answer · ${count}`;
    return {
      words,
      ariaLabel: `Show ${count}, including a new answer`,
      signal: "answer",
      isProblem: hasProblem,
    };
  }
  if (hasProblem) {
    const words = `Problem · ${count}`;
    return {
      words,
      ariaLabel: `Show ${count}, including a problem`,
      signal: "none",
      isProblem: true,
    };
  }
  return { words: count, ariaLabel: `Show ${count}`, signal: "working", isProblem: false };
}

function measureVisibleRect(element: Element): RectLike | undefined {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : undefined;
}

function useOffscreenAnswers(): readonly UnseenAnswerEntry[] {
  const desk = useDesk();
  const questions = useGlass((state) => state.questions);
  const unseen = useGlass((state) => state.unseenAnswerIds);
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const shown = useArrangement((arrangement) => arrangement.shown);
  const openReplyId = useDeskState((state) => state.openReplyId);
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

  return offscreen;
}

function useNoticePlacement(
  containerRef: RefObject<HTMLDivElement | null>,
  isVisible: boolean,
): void {
  const lastPlacementRef = useRef<string>("");

  const placeContainer = useCallback((): void => {
    const container = containerRef.current;
    const deskElement = container?.closest("[data-desk]");
    if (!container || !deskElement) {
      return;
    }
    const deskRect = measureVisibleRect(deskElement);
    if (!deskRect) {
      return;
    }
    let rightmostPaper: RectLike | undefined;
    for (const paper of deskElement.querySelectorAll(".sheet[data-shown] .paper")) {
      const rect = measureVisibleRect(paper);
      if (rect && (rightmostPaper === undefined || rect.right > rightmostPaper.right)) {
        rightmostPaper = rect;
      }
    }
    const obstacles: RectLike[] = [];
    for (const obstacle of deskElement.querySelectorAll(
      ".composer, .reply, .window-bar[data-shown]",
    )) {
      const rect = measureVisibleRect(obstacle);
      if (rect) {
        obstacles.push(rect);
      }
    }
    const placed = placeNoticesInDesk({ desk: deskRect, rightmostPaper, obstacles });
    const key = `${placed.right}:${placed.bottom}:${placed.maxWidth}:${placed.maxHeight}`;
    if (key === lastPlacementRef.current) {
      return;
    }
    lastPlacementRef.current = key;
    container.style.setProperty("--notices-right", `${placed.right}px`);
    container.style.setProperty("--notices-bottom", `${placed.bottom}px`);
    container.style.setProperty("--notices-max-width", `${placed.maxWidth}px`);
    container.style.setProperty("--notices-max-height", `${placed.maxHeight}px`);
  }, [containerRef]);

  useOnFrame(placeContainer);

  useEffect(() => {
    if (!isVisible) {
      lastPlacementRef.current = "";
      return;
    }
    const deskElement = containerRef.current?.closest("[data-desk]");
    if (!deskElement) {
      return;
    }
    placeContainer();
    const observer = new ResizeObserver(() => placeContainer());
    observer.observe(deskElement);
    return () => observer.disconnect();
  }, [containerRef, isVisible, placeContainer]);
}

function answerNoticeText(entries: readonly UnseenAnswerEntry[], who: string): ReactNode {
  if (entries.length > 1) {
    return `${entries.length} new answers`;
  }
  const first = entries[0]!;
  return first.uri !== undefined ? (
    <>
      {who} answered in <b>{fileNameOf(first.uri)}</b>
    </>
  ) : (
    `${who} answered`
  );
}

function useCornerNoticeItems(): readonly CornerNoticeItem[] {
  const desk = useDesk();
  const authorityLost = useDeskState((state) => state.authorityLost);
  const problem = useDeskState((state) => state.problem);
  const problemId = useDeskState((state) => state.problemId);
  const recovery = useDeskState((state) => state.recovery);
  const damagedNoticeDismissed = useDeskState((state) => state.damagedNoticeDismissed);
  const presence = useDeskState((state) => state.presence);
  const folderId = useDeskState((state) => state.folder?.folderId ?? null);
  const questions = useGlass((state) => state.questions);
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const offscreen = useOffscreenAnswers();

  const [dismissedWorkingQuestionId, setDismissedWorkingQuestionId] = useState<string>();
  const [dismissedAnswerIds, setDismissedAnswerIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  if (authorityLost) {
    return [];
  }

  const items: CornerNoticeItem[] = [];
  if (problem !== undefined) {
    items.push({
      id: `problem:${problemId}`,
      kind: "problem",
      isProblem: true,
      content: <p>{problem}</p>,
      onDismiss: () => desk.state.patch({ problem: undefined }),
    });
  }
  if (recovery.wasDamaged && !damagedNoticeDismissed) {
    items.push({
      id: "recovery-damaged",
      kind: "damaged",
      isProblem: true,
      content: (
        <div className="notice-body">
          <p>
            {recovery.damagedCopyPath
              ? `The recovery file was damaged, so irudd-text started fresh. A copy was kept at ${recovery.damagedCopyPath}.`
              : "The recovery file was damaged and could not be replaced. Nothing was deleted."}
          </p>
          {recovery.damagedCopyPath && (
            <Button
              className="key small-key"
              onClick={() => desk.copyText(recovery.damagedCopyPath!)}
            >
              Copy path
            </Button>
          )}
        </div>
      ),
      onDismiss: () => desk.state.patch({ damagedNoticeDismissed: true }),
    });
  }

  const visibleAnswers = offscreen.filter(
    (entry) => !dismissedAnswerIds.has(entry.answer.answerId),
  );
  const answerQuestionIds = new Set(visibleAnswers.map((entry) => entry.question.questionId));
  if (visibleAnswers.length > 0) {
    const first = visibleAnswers[0]!;
    const who =
      first.question.agentName ??
      presence.agents.find((agent) => agent.agentId === first.question.agentId)?.name ??
      "Agent";
    const idsToDismiss = visibleAnswers.map((entry) => entry.answer.answerId);
    items.push({
      id: `answers:${idsToDismiss.join(",")}`,
      kind: "answer",
      isProblem: false,
      content: <p>{answerNoticeText(visibleAnswers, who)}</p>,
      action: (
        <Button className="key small-key go" onClick={() => desk.goToAnswer(first.answer.answerId)}>
          Look
        </Button>
      ),
      onDismiss: () =>
        setDismissedAnswerIds((previous) => {
          const next = new Set(previous);
          for (const id of idsToDismiss) {
            next.add(id);
          }
          return next;
        }),
    });
  }

  const workingNotice = isStashOpen ? undefined : workingNoticeOf(presence, questions, folderId);
  if (
    workingNotice !== undefined &&
    workingNotice.questionId !== dismissedWorkingQuestionId &&
    !answerQuestionIds.has(workingNotice.questionId)
  ) {
    items.push({
      id: `working:${workingNotice.questionId}`,
      kind: "working",
      isProblem: false,
      content: (
        <>
          <span className="working-dot" aria-hidden="true" />
          <p>{workingNotice.words}</p>
        </>
      ),
      onDismiss: () => setDismissedWorkingQuestionId(workingNotice.questionId),
    });
  }

  return items;
}

function FoldedNotices({
  items,
  poppedProblem,
  onExpand,
}: {
  readonly items: readonly CornerNoticeItem[];
  readonly poppedProblem: CornerNoticeItem | undefined;
  readonly onExpand: () => void;
}): ReactNode {
  const foldedItems = poppedProblem ? items.filter((item) => item !== poppedProblem) : items;
  const summary = foldedItems.length > 0 ? foldedLabelFor(foldedItems) : undefined;
  return (
    <>
      {poppedProblem && (
        <div className="notice notice-pop">
          <NoticeRow item={poppedProblem} />
        </div>
      )}
      {summary && (
        <button
          type="button"
          className="key notice notice-folded"
          data-problem={summary.isProblem || undefined}
          aria-label={summary.ariaLabel}
          onClick={onExpand}
        >
          {summary.signal === "working" && <span className="working-dot" aria-hidden="true" />}
          {summary.signal === "answer" && <span className="notice-signal-dot" aria-hidden="true" />}
          <span>{summary.words}</span>
          <Icon name="down" />
        </button>
      )}
    </>
  );
}

export function Notices(): ReactNode {
  const problem = useDeskState((state) => state.problem);
  const problemId = useDeskState((state) => state.problemId);
  const items = useCornerNoticeItems();
  const [isFolded, setIsFolded] = useState(false);
  const [foldedProblemId, setFoldedProblemId] = useState<number>();
  const containerRef = useRef<HTMLDivElement>(null);

  useNoticePlacement(containerRef, items.length > 0);

  useEffect(() => {
    if (items.length === 0 && isFolded) {
      setIsFolded(false);
      setFoldedProblemId(undefined);
    }
  }, [isFolded, items.length]);

  if (items.length === 0) {
    return null;
  }

  const poppedProblem =
    isFolded && problem !== undefined && problemId !== foldedProblemId
      ? items.find((item) => item.kind === "problem")
      : undefined;

  return (
    <div ref={containerRef} className="notices" data-over-desk>
      {isFolded ? (
        <FoldedNotices
          items={items}
          poppedProblem={poppedProblem}
          onExpand={() => {
            setIsFolded(false);
            setFoldedProblemId(undefined);
          }}
        />
      ) : (
        <section className="notice notice-card" aria-label="Notices">
          <div className="notice-rows">
            {items.map((item) => (
              <NoticeRow key={item.id} item={item} />
            ))}
          </div>
          <footer className="notice-footer">
            <span>{noticeCountLabel(items.length)}</span>
            <button
              type="button"
              className="key icon-key small-key"
              aria-label="Fold notices"
              title="Fold notices"
              onClick={() => {
                setIsFolded(true);
                setFoldedProblemId(problem !== undefined ? problemId : undefined);
              }}
            >
              <Icon name="down" />
            </button>
          </footer>
        </section>
      )}
    </div>
  );
}
