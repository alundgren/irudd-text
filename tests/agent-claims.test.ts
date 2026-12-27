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
    saveQuestion: () => true,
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
    sendToChat: () => Promise.resolve(),
    readChatDetails: () => Promise.resolve({ title: "A chat", isClosed: false, isSubagent: false }),
  });
  return { desk, finishOpening: () => finishOpening(FILE) };
}

describe("who works on a question", () => {
  it("stays with the second agent when the first one's last words arrive late", async () => {
    const { desk, finishOpening } = startDesk();
    desk.agentConnected("agent:1", "First", { threadId: "1", cliPath: "/t3" });
    desk.agentConnected("agent:2", "Second");
    desk.agentActed("agent:1");
    await Promise.resolve();
    const { questionId } = await desk.askQuestion({
      agentId: "t3:1",
      folderId: null,
      message: "Why?",
      marks: [],
      picturePaths: [],
    });
    await desk.readQuestion("agent:1");
    const lastWords = desk.answerQuestion(
      "agent:1",
      questionId,
      [{ text: "I was thinking", filePath: "/a.txt" }],
      false,
    );
    desk.agentDisconnected("agent:1");
    expect((await desk.readQuestion("agent:2", questionId))?.questionId).toBe(questionId);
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
