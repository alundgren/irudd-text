import type { KnownAgent, Question } from "@irudd-text/authority";
import { Button } from "@ui-sdk/react/button";
import { useEffect, useState, type ReactNode } from "react";
import type { AgentSetup } from "../../ipc.contract.ts";
import { useDesk, useDeskState, useGlass } from "../app/desk-context.ts";
import { askAgainTargetOf, nameOfAgent } from "../glass/agent-status.ts";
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
  const agents = useDeskState((state) => state.presence.agents);
  const target = askAgainTargetOf(agents, question.agentId);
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
        {target && (
          <Button
            className="key small-key"
            title={nameOfAgent(target.agent)}
            onClick={() => desk.glass.askAgain(question.questionId)}
          >
            {target.isDifferent
              ? `Ask ${
                  target.agent.name === question.agentName && target.agent.chatTitle !== undefined
                    ? nameOfAgent(target.agent)
                    : target.agent.name
                }`
              : "Ask again"}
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

function AgentRow({
  agent,
  action,
}: {
  readonly agent: KnownAgent;
  readonly action?: ReactNode;
}): ReactNode {
  const capability =
    agent.place === "elsewhere"
      ? agent.takesMarks
        ? "Can get your marks here"
        : "Reads and edits files"
      : agent.takesMarks
        ? "Gets your marks"
        : "Reads and edits files";
  return (
    <li>
      <b>{agent.name}</b>
      {agent.chatTitle !== undefined && <span>{agent.chatTitle}</span>}
      {agent.place !== "resident" && agent.folderName !== undefined && (
        <span>{agent.place === "visitor" ? `From ${agent.folderName}` : agent.folderName}</span>
      )}
      <span>{capability}</span>
      {action && <div className="row-actions">{action}</div>}
    </li>
  );
}

export function AgentPage(): ReactNode {
  const desk = useDesk();
  const agents = useDeskState((state) => state.presence.agents);
  const questions = useGlass((state) => state.questions);
  const [showsSetup, setShowsSetup] = useState(false);
  const hasAnswered = questions.some((question) => question.status === "answered");
  const here = agents.filter((agent) => agent.place !== "elsewhere");
  const elsewhere = agents.filter((agent) => agent.place === "elsewhere");
  return (
    <>
      {here.length > 0 && (
        <section aria-label="Here">
          <h3>Here</h3>
          <ul className="rows">
            {here.map((agent) => (
              <AgentRow key={agent.agentId} agent={agent} />
            ))}
          </ul>
        </section>
      )}
      {elsewhere.length > 0 && (
        <section aria-label="Somewhere else">
          <h3>Somewhere else</h3>
          <p className="drawer-note">Use one here, or ask it to look at irudd-text.</p>
          <ul className="rows">
            {elsewhere.map((agent) => (
              <AgentRow
                key={agent.agentId}
                agent={agent}
                action={
                  agent.takesMarks ? (
                    <Button
                      className="key small-key"
                      onClick={() => desk.glass.inviteAgent(agent.agentId)}
                    >
                      Use here
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </ul>
        </section>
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
