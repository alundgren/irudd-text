import type { Question } from "@irudd-text/authority";
import { Button } from "@ui-sdk/react/button";
import { useEffect, useState, type ReactNode } from "react";
import type { AgentSetup } from "../../ipc.contract.ts";
import { useCanMark, useDesk, useDeskState, useGlass } from "../app/desk-context.ts";
import { fileNameOf } from "../shared/file-names.ts";

const OUTCOME_SHOWS_MS = 1_600;
const HIDDEN_PICTURE_NOTE = "See the picture";

const STATUS_WORDS: Readonly<Record<Question["status"], string>> = {
  waiting: "Waiting",
  looking: "Being looked at",
  answered: "Answered",
};

function CopyText({ name, text }: { readonly name: string; readonly text: string }): ReactNode {
  const [outcome, setOutcome] = useState<string>();
  useEffect(() => {
    if (outcome === undefined) {
      return undefined;
    }
    const timer = setTimeout(() => setOutcome(undefined), OUTCOME_SHOWS_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [outcome]);
  return (
    <div className="copy-text">
      <h3>{name}</h3>
      <pre tabIndex={0}>{text}</pre>
      <Button
        className="key"
        aria-label={`Copy for ${name}`}
        onClick={() => {
          navigator.clipboard.writeText(text).then(
            () => setOutcome("Copied"),
            () => setOutcome("Could not copy"),
          );
        }}
      >
        {outcome ?? "Copy"}
      </Button>
    </div>
  );
}

function QuestionRow({ question }: { readonly question: Question }): ReactNode {
  const desk = useDesk();
  const canMark = useCanMark();
  const first = question.marks[0];
  const words =
    question.message ||
    question.marks.find((mark) => mark.words)?.words ||
    (first ? `Marks in ${fileNameOf(first.uri)}` : HIDDEN_PICTURE_NOTE);
  return (
    <li>
      <button
        type="button"
        className="key row-key question-words"
        onClick={() => {
          const answer = question.answers.at(-1);
          desk.state.patch({ drawerPage: undefined });
          if (first || !answer) {
            desk.goToPlace(first?.uri, first?.anchor);
          } else {
            desk.goToAnswer(answer.answerId);
          }
        }}
      >
        {words}
      </button>
      <span className="question-status">
        {STATUS_WORDS[question.status]}
        {question.agentName ? `, ${question.agentName}` : ""}
      </span>
      <div className="row-actions">
        {canMark && (
          <Button
            className="key small-key"
            onClick={() => desk.glass.askAgain(question.questionId)}
          >
            Ask again
          </Button>
        )}
        <Button
          className="key small-key"
          onClick={() => desk.glass.wipeQuestion(question.questionId)}
        >
          Wipe
        </Button>
      </div>
    </li>
  );
}

function ConnectAgent(): ReactNode {
  const { bridge } = useDesk();
  const [setup, setSetup] = useState<AgentSetup>();
  useEffect(() => {
    bridge.getAgentSetup().then(setSetup, () => undefined);
  }, [bridge]);
  if (!setup) {
    return null;
  }
  return (
    <>
      <p>Run one of these once. Then start the agent as you normally do.</p>
      <CopyText name="Claude Code" text={setup.claudeCommand} />
      <CopyText name="Codex" text={setup.codexCommand} />
      <CopyText name="Other agents" text={setup.otherClients} />
      <p>
        An agent in a T3 Code chat also gets the marks you draw on your files. Other agents can read
        and edit your files, but a mark cannot reach them.
      </p>
    </>
  );
}

export function AgentPage(): ReactNode {
  const desk = useDesk();
  const agents = useDeskState((state) => state.presence.agents);
  const questions = useGlass((state) => state.questions);
  const [showsSetup, setShowsSetup] = useState(false);
  const hasAnswered = questions.some((question) => question.status === "answered");
  return (
    <>
      {agents.length > 0 && (
        <ul className="rows">
          {agents.map((agent) => (
            <li key={agent.agentId}>
              <b>{agent.name}</b>
              {agent.chatTitle !== undefined && <span>{agent.chatTitle}</span>}
              <span>{agent.takesMarks ? "Gets your marks" : "Reads and edits files"}</span>
            </li>
          ))}
        </ul>
      )}
      {questions.length > 0 && (
        <section aria-label="What you asked">
          <h3>What you asked</h3>
          <ul className="rows">
            {questions.map((question) => (
              <QuestionRow key={question.questionId} question={question} />
            ))}
          </ul>
          {hasAnswered && (
            <Button className="key small-key" onClick={() => desk.glass.wipeEverythingAnswered()}>
              Wipe everything answered
            </Button>
          )}
        </section>
      )}
      {agents.length === 0 || showsSetup ? (
        <ConnectAgent />
      ) : (
        <Button className="key small-key" onClick={() => setShowsSetup(true)}>
          Connect another agent
        </Button>
      )}
    </>
  );
}
