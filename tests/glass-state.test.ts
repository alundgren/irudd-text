import { describe, expect, it } from "vite-plus/test";
import type { KnownAgent, Mark, NewQuestion, Question } from "@irudd-text/authority";
import { createChangeSet } from "@irudd-text/core";
import type { DesktopBridge } from "../apps/desktop/src/ipc.contract.ts";
import { Glass } from "../apps/desktop/src/renderer/glass/glass.ts";

const FILE = "file:///a.ts";
const FIRST: KnownAgent = { agentId: "first", name: "First", takesMarks: true };
const SECOND: KnownAgent = { agentId: "second", name: "Second", takesMarks: true };

function markAt(markId: string, from: number): Mark {
  return {
    markId,
    number: 1,
    kind: "box",
    space: "text",
    uri: FILE,
    words: "",
    points: [],
    anchor: { from, to: from + 1 },
  };
}

function questionWith(...answerIds: readonly string[]): Question {
  return {
    questionId: "q",
    folderId: null,
    message: "",
    marks: [markAt("m", 0)],
    picturePaths: [],
    askedAtMs: 0,
    status: "answered",
    answers: answerIds.map((answerId) => ({ answerId, text: "", markId: "m" })),
  };
}

function startGlass(takePictures: () => Promise<readonly string[]> = () => Promise.resolve([])) {
  const asked: NewQuestion[] = [];
  let agents: readonly KnownAgent[] = [FIRST, SECOND];
  let changes = 0;
  const bridge: Partial<DesktopBridge> = {
    takePictures,
    askQuestion: (question) => {
      asked.push(question);
      return Promise.resolve({ ...questionWith(), ...question, status: "waiting" });
    },
  };
  const glass = new Glass({
    bridge: bridge as DesktopBridge,
    folderId: () => null,
    agents: () => agents,
    onMarksChanged: () => {
      changes++;
    },
    areasToPicture: () => Promise.resolve([{ x: 0, y: 0, width: 1, height: 1 }]),
    reportProblem: (problem) => {
      throw new Error(problem);
    },
  });
  const setAgents = (next: readonly KnownAgent[]): void => {
    agents = next;
    glass.agentsChanged();
  };
  return { glass, asked, setAgents, changes: () => changes };
}

describe("the glass", () => {
  it("stops announcing answers that were wiped before they were seen", () => {
    const { glass } = startGlass();
    glass.questionChanged(questionWith("one", "two"));
    expect(glass.state.get().unseenAnswerIds.size).toBe(2);

    glass.questionChanged(questionWith("two"));
    expect([...glass.state.get().unseenAnswerIds]).toEqual(["two"]);

    glass.questionRemoved("q");
    expect(glass.state.get().unseenAnswerIds.size).toBe(0);
  });

  it("saves marks that moved with the text", () => {
    const { glass, changes } = startGlass();
    glass.load([markAt("m", 4)], []);
    glass.textChanged(FILE, createChangeSet(10, [{ from: 0, to: 0, insert: "abc" }]));

    expect(glass.state.get().drafts[0]?.anchor).toEqual({ from: 7, to: 8 });
    expect(changes()).toBe(1);
  });

  it("sends marks as they are once the pictures are taken", async () => {
    let finishPictures: (paths: readonly string[]) => void = () => undefined;
    const { glass, asked } = startGlass(
      () =>
        new Promise((resolve) => {
          finishPictures = resolve;
        }),
    );
    glass.load([markAt("kept", 4), markAt("wiped", 5)], []);
    const sending = glass.send();
    await Promise.resolve();
    await Promise.resolve();
    glass.textChanged(FILE, createChangeSet(10, [{ from: 0, to: 0, insert: "abc" }]));
    glass.wipeMark("wiped");
    finishPictures(["picture.png"]);
    await sending;

    expect(asked[0]?.marks).toMatchObject([{ markId: "kept", anchor: { from: 7, to: 8 } }]);
    expect(glass.state.get().drafts).toEqual([]);
  });

  it("keeps sending to the agent it was written for when another one becomes busier", async () => {
    const { glass, asked, setAgents } = startGlass();
    glass.writeToAgent(true);
    glass.setMessage("Hello");
    setAgents([SECOND, FIRST]);
    await glass.send();
    expect(asked[0]?.agentId).toBe("first");

    glass.writeToAgent(true);
    glass.chooseAgent("first");
    glass.setMessage("Hello again");
    await glass.send();
    expect(asked[1]?.agentId).toBe("first");
  });

  it("puts the pen down and keeps the marks when no agent can get them", async () => {
    const { glass, asked, setAgents } = startGlass();
    glass.load([markAt("m", 4)], []);
    glass.choose("box");
    setAgents([{ ...FIRST, takesMarks: false }]);
    await glass.send();

    expect(asked).toEqual([]);
    expect(glass.state.get()).toMatchObject({ tool: "cursor", drafts: [{ markId: "m" }] });
  });
});
