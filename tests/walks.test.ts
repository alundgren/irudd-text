import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ElectronApplication, Page } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { resolveLocalIpcEndpoint } from "@irudd-text/authority";
import {
  callTool,
  createInMemoryStdioMcpClient,
} from "../simulation/fakes/in-memory-mcp-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const STEP_TIMEOUT_MS = 8_000;
const LONGEST_CLOSE_MS = 5_000;
const LINES = Array.from({ length: 200 }, (_, index) => `const line${index + 1} = ${index + 1};`);

let root: string;
let walkPath: string;
let walkUri: string;
let endpoint: ReturnType<typeof resolveLocalIpcEndpoint>;
let app: ElectronApplication;
let page: Page;
let mcp: Awaited<ReturnType<typeof createInMemoryStdioMcpClient>>;

const boxes = [
  { id: "one", x: 0, y: 0, w: 100, h: 50, text: "One", walk: "other.walk.json" },
  { id: "two", x: 200, y: 0, w: 100, h: 50, text: "Two" },
];
const START = {
  title: "How it goes",
  drawings: { map: { width: 300, height: 60, boxes, links: [{ from: "one", to: "two" }] } },
  steps: [
    { id: "start", title: "It starts", alone: true, draw: [{ of: "map" }] },
    {
      id: "first",
      title: "First this",
      words: "Then see [the other file](src/two.ts#L5-L6), or [the end](#step-end).",
      code: {
        file: "src/one.ts",
        line: 150,
        endLine: 152,
        now: 151,
        quote: "const line150 = 150;",
      },
      draw: [{ of: "map", change: { one: { tone: "lit", x: 50 } } }],
      values: { line151: 151, queue: [{ insert: "a" }] },
    },
    { id: "detail", title: "A detail", small: true, values: { queue: [] } },
    { id: "end", title: "The end", values: { queue: [{ insert: "b" }] } },
  ],
};

async function ask(name: string, args: Record<string, unknown> = {}) {
  const reply = await callTool(mcp, name, args);
  expect(reply.result?.["isError"], JSON.stringify(reply.result)).not.toBe(true);
  return reply.result?.["structuredContent"] as Record<string, unknown>;
}

const sheet = (name: string) => page.getByRole("region", { name, exact: true });
const button = (name: string) => page.getByRole("button", { name, exact: true });
const title = (text: string) => sheet("how.walk.json").getByRole("heading", { name: text });
const act = (action: Record<string, unknown>) => ask("window_act", { action });
const state = async () =>
  (await ask("editor_state")) as {
    arrangement: {
      shown: string[];
      sheets: { uri: string; walk?: { step?: string; watched: string[] } }[];
    };
    questions: { message: string; about?: string }[];
  };
const lookAt = async (steps?: readonly string[]) =>
  (await ask("walk_look", { filePath: walkPath, ...(steps && { steps }) })) as {
    looks: { step: string; picturePath: string; notes: string[] }[];
    notLookedAt: string[];
  };
const uriOf = (name: string) => pathToFileURL(path.join(root, name)).href;

async function start(): Promise<void> {
  app = await launchHiddenDesktopApp({
    profile: endpoint.profile,
    stateDir: endpoint.stateDir,
    openFolderPath: root,
  });
  app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
  page = await app.firstWindow();
  await page.waitForSelector(READY_WINDOW_SELECTOR);
  mcp = await createInMemoryStdioMcpClient(endpoint);
  await mcp.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "helper", version: "1" },
  });
  await mcp.notify("notifications/initialized");
}

async function stop(): Promise<void> {
  await mcp.close();
  await app.close();
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-walks-")));
  await fs.mkdir(path.join(root, "src"));
  for (const name of ["one.ts", "two.ts"]) {
    await fs.writeFile(path.join(root, "src", name), LINES.join("\n"));
  }
  walkPath = path.join(root, "how.walk.json");
  walkUri = uriOf("how.walk.json");
  await fs.writeFile(walkPath, JSON.stringify(START, null, 2));
  endpoint = resolveLocalIpcEndpoint({
    profile: `walks${crypto.randomBytes(4).toString("hex")}`,
    stateDir: path.join(root, "state"),
  });
  await start();
});

afterEach(async () => {
  await stop();
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("a walk", () => {
  it("shows each step beside its code, and follows links and the file list", async () => {
    expect(await ask("walk_show", { filePath: walkPath })).toEqual({ uri: walkUri });
    await title("It starts").waitFor();
    expect((await state()).arrangement.shown).toEqual([walkUri]);

    await button("Next").click();
    await title("First this").waitFor();
    await sheet("one.ts").getByText("const line151 = 151;").waitFor();
    expect((await state()).arrangement.shown).toEqual([uriOf("src/one.ts"), walkUri]);

    await page.getByRole("link", { name: "the other file" }).click();
    await sheet("two.ts").waitFor();
    expect((await state()).arrangement.shown).toEqual([uriOf("src/two.ts"), walkUri]);
    await button("src/one.ts:151").click();
    await sheet("one.ts").waitFor();

    await ask("file_list_show", { path: path.join(root, "src") });
    await page.getByRole("treeitem", { name: "two.ts", exact: true }).click();
    await sheet("two.ts").waitFor();
    expect((await state()).arrangement.shown).toContain(walkUri);

    await page.getByRole("link", { name: "the end" }).click();
    await title("The end").waitFor();
    await button("Back").click();
    await title("First this").waitFor();
    await page.keyboard.press("ArrowLeft");
    await title("It starts").waitFor();
    await expect.poll(async () => (await state()).arrangement.shown).toEqual([walkUri]);
  });

  it("asks the agent about the step it is at, and leaves an unfinished message alone", async () => {
    await ask("walk_show", { filePath: walkPath, step: "first" });
    await title("First this").waitFor();
    await button("Watch queue").click();
    await button('queue became [{ insert: "b" }]').click();
    await title("The end").waitFor();
    await button("Back").click();

    await act({ kind: "mark", uri: uriOf("src/one.ts"), line: 151, words: "Why here?" });
    const message = page.getByRole("textbox", { name: "Message to the agent" });
    await message.fill("Half a mess");
    await button("Next").click();
    await button("Back").click();
    await act({ kind: "walk", uri: walkUri, watch: "queue[0].from" });
    await button("Ask the agent to record it").click();
    const { question } = (await ask("marks_wait", { waitSeconds: 5 })) as {
      question: { message: string; about: string; marks: unknown[] };
    };
    expect(question.message).toContain('Record "queue[0].from"');
    expect(question.marks).toEqual([]);
    expect(question.about).toContain('id "first"');
    expect(question.about).toContain("src/one.ts:151");
    expect(question.about).toContain('"line151":151');
    expect(await message.inputValue()).toBe("Half a mess");
  });

  it("keeps the user's place while the agent changes it, and over a restart", async () => {
    await ask("walk_show", { filePath: walkPath, step: "first" });
    await title("First this").waitFor();
    await button("Watch queue").click();
    const before = START.steps.slice(0, 1);
    const detour = { id: "detour", title: "A detour", words: "Because you asked." };
    const longer = {
      ...START,
      steps: [...before, detour, ...START.steps.slice(1, 2), detour, ...START.steps.slice(2)],
    };
    const write = (walk: object) => fs.writeFile(walkPath, JSON.stringify(walk, null, 2));
    await write(longer);
    await page.getByText("two steps have the same id").waitFor();
    longer.steps[1] = { ...detour, id: "earlier" };
    await write(longer);
    await title("First this").waitFor();
    await page.getByText("3 of 5").waitFor();
    await button("Next").click();
    await title("A detour").waitFor();
    await expect
      .poll(async () => (await state()).arrangement.sheets.find(({ uri }) => uri === walkUri))
      .toMatchObject({ walk: { step: "detour", watched: ["queue"] } });

    await stop();
    await start();
    await title("A detour").waitFor();
    await button("Stop watching queue").waitFor();
  });

  it("goes to another walk and back to the same step, and shows a page as text to light it", async () => {
    await fs.writeFile(path.join(root, "src", "notes.md"), "# One\n\nTwo\n");
    const other = {
      title: "Another",
      steps: [
        { id: "a", title: "In the notes", code: { file: "src/notes.md", line: 3 } },
        {
          id: "b",
          title: "Pieces",
          pieces: [{ file: "src/one.ts", line: 7, quote: "const line7 = 7;" }],
          calls: [{ name: "callsIt", file: "src/one.ts", line: 9 }],
        },
      ],
    };
    await fs.writeFile(path.join(root, "other.walk.json"), JSON.stringify(other));
    const steps = START.steps.map((step) =>
      step.id === "first" ? { ...step, words: "Read [another](other.walk.json)." } : step,
    );
    await fs.writeFile(walkPath, JSON.stringify({ ...START, steps }));
    await ask("editor_open", { filePath: path.join(root, "src", "notes.md") });
    await act({ kind: "change_view", uri: uriOf("src/notes.md"), view: "preview" });
    await ask("walk_show", { filePath: walkPath, step: "first" });
    await page.getByRole("link", { name: "another" }).click();

    const heading = (name: string) => sheet("other.walk.json").getByRole("heading", { name });
    await heading("In the notes").waitFor();
    await sheet("notes.md").locator(".walk-light-dim").first().waitFor({ state: "attached" });
    await button("Next").click();
    await button("src/one.ts:7").click();
    await sheet("one.ts").getByText("const line7 = 7;").waitFor();
    await button("Leave one.ts").click();
    await button("callsIt").click();
    await button("Leave one.ts").waitFor();
    await button("Back to “How it goes”").click();
    await title("First this").waitFor();
  });

  it("opens code beside the walk when a link is clicked in close-up", async () => {
    await ask("walk_show", { filePath: walkPath, step: "first" });
    await title("First this").waitFor();
    const closeUp = page.locator(".sheet[data-close-up]");
    await sheet("how.walk.json").getByRole("button", { name: "Close-up" }).click();
    await closeUp.waitFor();
    await button("Next").click();
    await button("Back").click();
    expect(await closeUp.count()).toBe(1);
    await page.getByRole("link", { name: "the other file" }).click();
    await closeUp.waitFor({ state: "detached" });
    await sheet("two.ts").getByText("const line5 = 5;").waitFor();
  });

  it("only makes buttons of boxes that open another walk", async () => {
    const other = { title: "Another", steps: [{ id: "a", title: "Elsewhere" }] };
    await fs.writeFile(path.join(root, "other.walk.json"), JSON.stringify(other));
    await ask("walk_show", { filePath: walkPath });
    await title("It starts").waitFor();
    await sheet("how.walk.json").getByText("Two", { exact: true }).waitFor();
    expect(await button("Two").count()).toBe(0);
    await button("One").click();
    await sheet("other.walk.json").getByRole("heading", { name: "Elsewhere" }).waitFor();
    await button("Back to “How it goes”").click();
    await title("It starts").waitFor();
  });

  it("is always shown as a preview, also when it is asked to be text", async () => {
    await ask("walk_show", { filePath: walkPath });
    await title("It starts").waitFor();
    expect(await sheet("how.walk.json").getByRole("radio", { name: "Text" }).count()).toBe(0);
    const reply = await callTool(mcp, "window_act", {
      action: { kind: "change_view", uri: walkUri, view: "text" },
    });
    expect(reply.result?.["isError"]).toBe(true);
    await page.keyboard.press("ControlOrMeta+f");
    expect(await title("It starts").isVisible()).toBe(true);
    expect((await state()).arrangement.sheets).toMatchObject([{ uri: walkUri, view: "preview" }]);
  });

  it("tells the agent what is wrong with a walk or a step", async () => {
    await fs.writeFile(walkPath, '{"title": "Broken", "steps": [{"id": "a"}]}');
    const broken = await callTool(mcp, "walk_show", { filePath: walkPath });
    expect(broken.result?.["isError"]).toBe(true);
    expect(JSON.stringify(broken.result)).toContain("title");
    const notAWalk = await callTool(mcp, "walk_show", { filePath: path.join(root, "src/one.ts") });
    expect(JSON.stringify(notAWalk.result)).toContain(".walk.json");
    await fs.writeFile(walkPath, JSON.stringify(START));
    await expect
      .poll(async () => {
        const reply = await callTool(mcp, "walk_show", { filePath: walkPath, step: "nowhere" });
        return JSON.stringify(reply.result);
      })
      .toContain("It has: start, first, detail, end.");
  });

  it("lets the agent look at a walk without anything changing for the user", async () => {
    await ask("editor_open", { filePath: path.join(root, "src", "two.ts"), line: 5 });
    await sheet("two.ts").waitFor();
    const { arrangement } = await state();

    const { looks, notLookedAt } = await lookAt();
    expect(looks.map(({ step }) => step)).toEqual(["start", "first", "detail", "end"]);
    expect(looks.flatMap(({ notes }) => notes)).toEqual([]);
    expect(notLookedAt).toEqual([]);
    const pictures = await Promise.all(
      looks.map(({ picturePath }) => fs.readFile(picturePath, "base64")),
    );
    expect(pictures.every((picture) => picture.startsWith("iVBOR"))).toBe(true);
    expect(new Set(pictures).size).toBe(looks.length);
    expect((await lookAt(["end"])).looks.map(({ step }) => step)).toEqual(["end"]);

    expect((await state()).arrangement).toEqual(arrangement);
    expect(await sheet("how.walk.json").count()).toBe(0);
    expect(app.windows()).toHaveLength(1);
  });

  it("tells the agent what looks wrong, from what is on disk now", async () => {
    const step = (id: string, more: object) => ({ id, title: id, ...more });
    const box = (id: string, x: number, more: object = {}) => {
      return { id, x, y: 0, w: 100, h: 40, text: id, ...more };
    };
    const drawing = (...drawn: object[]) => ({
      draw: [{ width: 300, height: 60, boxes: drawn, links: [] }],
    });
    const code = { file: "src/one.ts", line: 2 };
    const longText = "Far too many words to ever stand inside such a very small box";
    const steps = [
      step("cover", drawing(box("Left", 0), box("Right", 60))),
      step("spill", drawing(box("Small", 0, { text: longText }))),
      step("outside", drawing(box("Away", 280))),
      step("missing", { code: { file: "src/none.ts", line: 1 } }),
      step("moved", { code: { ...code, quote: "const never = 0;" } }),
      step("short", { code: { ...code, line: 900 } }),
      step("tall", { words: "One more line.\n\n".repeat(60) }),
      step("good", { ...drawing(box("Left", 0), box("Right", 120)), code }),
    ];
    await lookAt(["start"]);
    await fs.writeFile(walkPath, JSON.stringify({ title: "Not right", steps }));
    const { looks } = await lookAt();
    const wanted = [
      ["cover", ['"Left" and "Right" cover each other.']],
      ["spill", [`The text of "${longText}" does not fit in its box.`]],
      ["outside", ['"Away" reaches outside its drawing, where it is cut off.']],
      ["missing", ["src/none.ts could not be opened, so no code stands beside the step."]],
      ["moved", ["The quote is not found in src/one.ts, so its lines may be wrong."]],
      ["short", ["src/one.ts has no line 900. It has 200."]],
      ["tall", [expect.stringContaining("pixels taller than the window")]],
      ["good", []],
    ];
    expect(looks.map((look) => [look.step, look.notes])).toEqual(wanted);

    const refused = async (args: object) =>
      JSON.stringify((await callTool(mcp, "walk_look", { filePath: walkPath, ...args })).result);
    expect(await refused({ steps: ["nowhere"] })).toContain("It has: cover, spill");
    expect(await refused({ filePath: path.join(root, "src/one.ts") })).toContain(".walk.json");
    expect(await refused({ filePath: path.join(root, "gone.walk.json") })).toContain("gone");
    await fs.writeFile(walkPath, '{"title": "Broken", "steps": [{"id": "a"}]}');
    expect(await refused({})).toContain("steps[0]: title is missing");
  });

  it("closes while an agent looks at a walk", async () => {
    const slow = { id: "slow", title: "Slow", code: { file: "src/none.ts", line: 1 } };
    await fs.writeFile(walkPath, JSON.stringify({ title: "Slow", steps: [slow] }));
    const looking = callTool(mcp, "walk_look", { filePath: walkPath }).catch(() => undefined);
    await expect.poll(() => app.windows().length).toBe(2);
    await app.windows()[1]?.getByRole("heading", { name: "Slow" }).waitFor();
    const closedAt = performance.now();
    await stop();
    expect(performance.now() - closedAt).toBeLessThan(LONGEST_CLOSE_MS);
    await fs.writeFile(walkPath, JSON.stringify(START));
    await looking;
    await start();
    expect((await lookAt(["end"])).looks).toHaveLength(1);
  });
});
