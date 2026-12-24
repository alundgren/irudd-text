import type { DocumentUri } from "@irudd-text/core";
import { describe, expect, it } from "vite-plus/test";
import { Desk, type DeskOptions } from "../packages/authority/src/desk/desk.ts";

const FILE = "file:///a.txt";

function startDesk() {
  let finishOpening: (uri: DocumentUri) => void = () => undefined;
  const store: Partial<DeskOptions["store"]> = {
    listQuestions: () => [],
    loadLastFolderId: () => undefined,
    loadSettings: () => undefined,
    loadArrangement: () => undefined,
    saveQuestion: () => undefined,
  };
  const desk = new Desk({
    store: store as DeskOptions["store"],
    emit: () => undefined,
    openForAgent: () =>
      new Promise((resolve) => {
        finishOpening = resolve;
      }),
    getText: () => undefined,
    listFolders: () => [],
  });
  return { desk, finishOpening: () => finishOpening(FILE) };
}

describe("who works on a question", () => {
  it("stays with the second agent when the first one's last words arrive late", async () => {
    const { desk, finishOpening } = startDesk();
    desk.agentConnected("agent:1", "First");
    desk.agentConnected("agent:2", "Second");
    const { questionId } = desk.askQuestion({
      folderId: null,
      message: "Why?",
      marks: [],
      picturePaths: [],
    });
    await desk.takeQuestion("agent:1", 0);
    const secondAgentWaits = desk.takeQuestion("agent:2", 1_000);
    const lastWords = desk.answerQuestion(
      "agent:1",
      questionId,
      [{ text: "I was thinking", filePath: "/a.txt" }],
      false,
    );
    desk.agentDisconnected("agent:1");
    expect((await secondAgentWaits)?.questionId).toBe(questionId);
    finishOpening();
    await lastWords;

    const [question] = desk.load().questions;
    expect(question).toMatchObject({ status: "looking", agentName: "Second" });
    expect(question?.answers).toHaveLength(1);

    desk.agentDisconnected("agent:2");
    expect(desk.load().questions[0]?.status).toBe("waiting");
    desk.close();
  });
});
