import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  AuthorityIpcClient,
  resolveLocalIpcEndpoint,
  type T3Chat,
} from "../packages/authority/src/index.ts";
import { connectAgent } from "../simulation/fakes/agent-in-t3-code.ts";
import {
  installFakeT3Code,
  questionIdIn,
  type FakeT3Code,
} from "../simulation/fakes/fake-t3-code.ts";
import { callTool, type InMemoryMcpClient } from "../simulation/fakes/in-memory-mcp-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { changeUntilSeen } from "../simulation/fakes/outside-changes.ts";
import { moveMouse, whenStill } from "../tools/window-signals.ts";

const tempRoots: string[] = [];
const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

const STEP_TIMEOUT_MS = 8_000;
const BAR_HEIGHT = 46;

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = STEP_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for desktop E2E condition.");
}

afterAll(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function launchDesktopE2e(
  stateDir: string,
  open: { readonly openFilePath?: string; readonly openFolderPath?: string },
) {
  const profile = `e2e${crypto.randomBytes(4).toString("hex")}`;
  const endpoint = resolveLocalIpcEndpoint({ profile, stateDir });
  const app = await launchHiddenDesktopApp({
    profile: endpoint.profile,
    stateDir: endpoint.stateDir,
    ...open,
  });
  app.context().setDefaultTimeout(STEP_TIMEOUT_MS);
  const agentClient = new AuthorityIpcClient({
    endpoint,
    clientName: "e2e-agent",
    role: "agent",
  });
  return { app, agentClient, endpoint };
}

async function resultOf(
  agent: InMemoryMcpClient,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return (await callTool(agent, name, args)).result?.["structuredContent"] as Record<
    string,
    unknown
  >;
}

async function nextQuestionId(t3: FakeT3Code, count: number): Promise<string> {
  await waitForCondition(async () => (await t3.messages()).length === count);
  return questionIdIn((await t3.messages()).at(-1)!);
}

async function markFirstLine(page: Page, sheet: Locator, words: string): Promise<void> {
  const line = sheet.locator(".irudd-editor-line-text").first();
  await line.hover();
  await whenStill(page);
  const row = (await line.boundingBox())!;
  await page.getByRole("radio", { name: "Mark a box" }).click();
  await page.mouse.move(row.x, row.y + 2);
  await page.mouse.down();
  await moveMouse(page, row.x + 150, row.y + row.height - 2, { steps: 4 });
  await page.mouse.up();
  await page.getByRole("textbox", { name: "Words for mark 1" }).fill(words);
  await page.keyboard.press("Enter");
}

function copyWithoutTheSystemClipboard(page: Page): Promise<string> {
  return page.evaluate(() => {
    const clipboardData = new DataTransfer();
    const copying = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData });
    document.activeElement?.dispatchEvent(copying);
    return clipboardData.getData("text/plain");
  });
}

function pasteWithoutTheSystemClipboard(page: Page, text: string): Promise<void> {
  return page.evaluate((pasted) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", pasted);
    const pasting = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData });
    document.activeElement?.dispatchEvent(pasting);
  }, text);
}

function sheetOf(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

function sharing(page: Page): Locator {
  return page.getByRole("separator", { name: "Between plan.md and two.ts" });
}

async function expectOnlyTheDrawnCaretIsVisible(sheet: Locator): Promise<void> {
  const carets = await sheet.locator(".text-host").evaluate((host) => {
    const textboxStyle = getComputedStyle(host.querySelector('[role="textbox"]')!);
    const shownCarets = Array.from(
      host.querySelectorAll<HTMLElement>(".irudd-editor-caret"),
    ).filter((caret) => caret.style.display !== "none");
    return {
      browserCaretColor: textboxStyle.caretColor,
      browserCaretAnimation: textboxStyle.getPropertyValue("caret-animation").trim(),
      drawnCaretCount: shownCarets.length,
      drawnCaretTag: shownCarets[0]?.tagName ?? null,
    };
  });
  expect(carets).toEqual({
    browserCaretColor: "rgba(0, 0, 0, 0)",
    browserCaretAnimation: "manual",
    drawnCaretCount: 1,
    drawnCaretTag: "CANVAS",
  });
}

async function expectCaretStaysInViewOnLongLine(page: Page, sheet: Locator): Promise<void> {
  const readCaretPlacement = () =>
    sheet.locator(".text-host").evaluate((host) => {
      const hostRect = host.getBoundingClientRect();
      const caretRect = host.querySelector(".irudd-editor-caret")!.getBoundingClientRect();
      return {
        scrollLeft: host.scrollLeft,
        caretInView: caretRect.left >= hostRect.left && caretRect.right <= hostRect.right,
      };
    });
  await page.keyboard.insertText("long-unwrapped-line ".repeat(40));
  await waitForCondition(async () => {
    const placement = await readCaretPlacement();
    return placement.scrollLeft > 0 && placement.caretInView;
  });
  await page.keyboard.press("Home");
  await waitForCondition(async () => {
    const placement = await readCaretPlacement();
    return placement.scrollLeft === 0 && placement.caretInView;
  });
}

async function expectTextStartsInOneColumn(sheet: Locator, line: number): Promise<void> {
  const rows = sheet.locator(".irudd-editor-row:visible");
  await sheet.locator(".text-host").evaluate((host, lineAbove) => {
    const rowHeight = host.querySelector(".irudd-editor-row")!.clientHeight;
    host.scrollTop = lineAbove * rowHeight;
  }, line - 5);
  await waitForCondition(async () =>
    (await rows.locator(".irudd-editor-gutter").allTextContents()).includes(String(line)),
  );
  const starts = await rows
    .locator(".irudd-editor-line-text")
    .evaluateAll((texts) => texts.map((text) => (text as HTMLElement).offsetLeft));
  expect(new Set(starts).size).toBe(1);
}

describe("Electron 46 desktop shell E2E", () => {
  it.concurrent("handles rapid edit+save, hit-test padding, Enter, undo after agent edit, IME queueing, disk conflict, and 5k-line virtualization", async ({
    expect,
  }) => {
    const root = await makeTempDir("irudd-desktop-e2e-");
    const stateDir = path.join(root, "state");
    const filePath = path.join(root, "hello.txt");
    const bigFilePath = path.join(root, "big-5k.txt");
    await fs.writeFile(filePath, "alpha\nbeta\ngamma\n", "utf8");
    const fiveThousandLines = Array.from(
      { length: 5_000 },
      (_, index) => `line-${index + 1}-content`,
    ).join("\n");
    await fs.writeFile(bigFilePath, `${fiveThousandLines}\n`, "utf8");

    const { app, agentClient } = await launchDesktopE2e(stateDir, { openFilePath: filePath });

    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      const sheet = sheetOf(page, "hello.txt");
      await waitForCondition(async () => {
        const text = await sheet.locator(".irudd-editor-line-text").first().textContent();
        return text === "alpha";
      });

      const firstRow = sheet.locator(".irudd-editor-line-text").first();
      await firstRow.click({ position: { x: 1, y: 18 } });
      await expectOnlyTheDrawnCaretIsVisible(sheet);
      await page.keyboard.type("HELLO ");
      await page.keyboard.press(`${MOD_KEY}+s`);
      await waitForCondition(
        async () => (await fs.readFile(filePath, "utf8")) === "HELLO alpha\nbeta\ngamma\n",
      );

      await page.keyboard.press("Enter");
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", {
          uri: (await agentClient.call("getEditorState", {})).activeUri!,
        });
        return snap?.content === "HELLO \nalpha\nbeta\ngamma\n";
      });

      await waitForCondition(async () => {
        const { viewport } = await agentClient.call("getEditorState", {});
        return viewport?.visibleLines[0]?.text === "HELLO ";
      });
      const state = await agentClient.call("getEditorState", {});
      expect(state.windowAttached).toBe(true);
      const activeUri = state.activeUri!;

      const activeBuffer = state.buffers[0]!;
      const agentEdit = await agentClient.call("editBuffer", {
        uri: activeUri,
        loadId: activeBuffer.loadId,
        baseRev: activeBuffer.rev,
        edits: [{ kind: "match", oldText: "gamma", newText: "GAMMA_LIVE" }],
      });
      expect(agentEdit.applied).toBe(true);

      await waitForCondition(async () => {
        const lines = await sheet.locator(".irudd-editor-line-text").allTextContents();
        return lines.includes("GAMMA_LIVE");
      });

      await page.keyboard.press(`${MOD_KEY}+z`);
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: activeUri });
        return snap?.content === "HELLO alpha\nbeta\nGAMMA_LIVE\n";
      });

      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "漢",
        selectionStart: 1,
        selectionEnd: 1,
      });
      const beforeRemote = (await agentClient.call("getEditorState", {})).buffers[0]!;
      await agentClient.call("editBuffer", {
        uri: activeUri,
        loadId: beforeRemote.loadId,
        baseRev: beforeRemote.rev,
        edits: [{ kind: "match", oldText: "GAMMA_LIVE", newText: "GAMMA_REMOTE" }],
      });
      const linesDuringIme = await sheet.locator(".irudd-editor-line-text").allTextContents();
      expect(linesDuringIme.includes("GAMMA_LIVE")).toBe(true);

      await cdp.send("Input.insertText", { text: "漢字" });
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: activeUri });
        const domLines = await sheet.locator(".irudd-editor-line-text").allTextContents();
        return Boolean(
          snap?.content.includes("漢字") &&
          snap?.content.includes("GAMMA_REMOTE") &&
          domLines.includes("GAMMA_REMOTE"),
        );
      });

      const takeTheOneOnDisk = sheet.getByRole("button", { name: "Take the one on disk" });
      await changeUntilSeen(
        () => fs.writeFile(filePath, "EXTERNAL_DISK_CHANGE\n", "utf8"),
        () => takeTheOneOnDisk.isVisible(),
      );
      await takeTheOneOnDisk.click();
      await waitForCondition(async () => {
        const firstLine = await sheet.locator(".irudd-editor-line-text").first().textContent();
        const isAsking = await sheet.getByRole("alert").isVisible();
        return firstLine === "EXTERNAL_DISK_CHANGE" && !isAsking;
      });

      const openedBig = await agentClient.call("openFile", {
        path: bigFilePath,
        line: 500,
        column: 1,
        activate: true,
      });
      const bigSheet = sheetOf(page, "big-5k.txt");
      await waitForCondition(async () => {
        const lines = await bigSheet.locator(".irudd-editor-line-text").allTextContents();
        return lines.includes("line-500-content");
      });
      const renderedRows = await bigSheet.locator(".irudd-editor-row").count();
      expect(renderedRows).toBeLessThan(120);
      expect(renderedRows).toBeGreaterThan(10);

      await page.keyboard.type("AT500 ");
      await waitForCondition(async () => {
        const read = await agentClient.call("readBuffer", {
          uri: openedBig.uri,
          startLine: 500,
          endLine: 500,
        });
        return read.lines[0]?.text === "AT500 line-500-content";
      });
      await expectTextStartsInOneColumn(bigSheet, 1_000);

      await page.keyboard.press(`${MOD_KEY}+a`);
      await page.keyboard.press("Backspace");
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: openedBig.uri });
        return snap?.content === "";
      });

      await page.keyboard.type("CLIP_OK");
      await page.keyboard.press(`${MOD_KEY}+a`);
      await expect.poll(() => copyWithoutTheSystemClipboard(page)).toBe("CLIP_OK");
      await page.keyboard.press("ArrowRight");
      await pasteWithoutTheSystemClipboard(page, "CLIP_OK");
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", { uri: openedBig.uri });
        return snap?.content === "CLIP_OKCLIP_OK";
      });

      await expectCaretStaysInViewOnLongLine(page, bigSheet);
    } finally {
      agentClient.close();
      await app.close();
    }
  });

  it.concurrent("finds files, keeps them in the stash, shows two together and comes back to them", async () => {
    const root = await makeTempDir("irudd-desktop-stash-");
    const folder = path.join(root, "work");
    await fs.mkdir(path.join(folder, "notes"), { recursive: true });
    await fs.writeFile(path.join(folder, "notes", "plan.md"), "# The plan\n\nFirst *this*.\n");
    await fs.writeFile(path.join(folder, "one.ts"), "export const one = 1;\n");
    await fs.writeFile(path.join(folder, "two.ts"), "export const two = 2;\n");
    const longName = "a-file-name-too-long-for-one-line-when-seen-from-far-away.test.ts";
    await fs.writeFile(path.join(folder, longName), "export const three = 3;\n");
    const stateDir = path.join(root, "state");
    const open = { openFolderPath: folder };

    const first = await launchDesktopE2e(stateDir, open);
    try {
      const page = await first.app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      await page.getByRole("treeitem", { name: "one.ts" }).click();
      await sheetOf(page, "one.ts").waitFor();
      await page.getByRole("treeitem", { name: "two.ts" }).click();
      await sheetOf(page, "two.ts").waitFor();
      expect(await sheetOf(page, "one.ts").count()).toBe(0);

      await sheetOf(page, "two.ts").getByRole("button", { name: "Put in the stash" }).click();
      await page.keyboard.press(`${MOD_KEY}+p`);
      await page.getByRole("combobox", { name: "File name" }).fill("plan");
      const foundPlan = page.getByRole("option", { name: "plan.md" });
      await foundPlan.and(page.locator("[data-highlighted]")).waitFor();
      await page.keyboard.press("Enter");
      const plan = sheetOf(page, "plan.md");
      await plan.getByRole("heading", { name: "The plan" }).waitFor();
      await page.getByRole("button", { name: "Stash 1" }).waitFor();

      await plan.getByRole("radio", { name: "Both" }).click();
      await plan.locator(".irudd-editor-line-text").first().click();
      await page.keyboard.press("End");
      await page.keyboard.type(" for today");
      await plan.getByRole("heading", { name: "The plan for today" }).waitFor();
      await plan.getByText("Unsaved").waitFor();

      await page.keyboard.press(`${MOD_KEY}+w`);
      const question = page.getByRole("alertdialog", { name: "Close plan.md" });
      await question.getByRole("button", { name: "Stay" }).click();

      await page.getByRole("treeitem", { name: longName }).click();
      const longSheet = sheetOf(page, longName);
      await longSheet.waitFor();
      await page.getByRole("button", { name: "Stash 2", pressed: false }).click();
      await page.getByRole("button", { name: "Stash 2", pressed: true }).waitFor();
      await plan.getByRole("heading", { name: "plan.md" }).click();
      await page.getByRole("button", { name: "Stash 1", pressed: false }).waitFor();
      await longSheet.waitFor({ state: "detached" });

      await page.keyboard.press(`${MOD_KEY}+9`);
      await whenStill(page);
      await sheetOf(page, "two.ts").locator("header").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Show on the right" }).click();
      await sharing(page).waitFor();
      await waitForCondition(async () => {
        const { arrangement } = await first.agentClient.call("getEditorState", {});
        return arrangement?.shown.length === 2 && arrangement.share === 0.5;
      });
    } finally {
      first.agentClient.close();
      await first.app.close();
    }

    const second = await launchDesktopE2e(stateDir, open);
    try {
      const page = await second.app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      const plan = sheetOf(page, "plan.md");
      await plan.getByRole("heading", { name: "The plan for today" }).waitFor();
      await plan.getByText("Unsaved").waitFor();
      await sheetOf(page, "two.ts").waitFor();
      await sharing(page).waitFor();
    } finally {
      second.agentClient.close();
      await second.app.close();
    }
  });

  it.concurrent("carries marks to an agent and shows its answers beside them", async ({
    expect,
  }) => {
    const root = await makeTempDir("irudd-desktop-marks-");
    const filePath = path.join(root, "sum.ts");
    await fs.writeFile(filePath, "export const sum = 1;\nexport const rest = 2;\n");
    const { app, agentClient, endpoint } = await launchDesktopE2e(path.join(root, "state"), {
      openFolderPath: root,
      openFilePath: filePath,
    });
    const t3 = await installFakeT3Code(root);
    const page = await app.firstWindow();
    await page.waitForSelector(READY_WINDOW_SELECTOR);
    const agent = await connectAgent(endpoint, "helper", t3.chat("chat-1"), root);
    try {
      await page.getByRole("button", { name: "Write to the agent" }).waitFor();

      await markFirstLine(page, sheetOf(page, "sum.ts"), "Why one?");
      await page.getByRole("textbox", { name: "Message to the agent" }).fill("Quick look");
      await page.getByRole("button", { name: "Send" }).click();

      const { question } = (await resultOf(agent, "marks_read", {
        questionId: await nextQuestionId(t3, 1),
      })) as {
        question: {
          readonly questionId: string;
          readonly message: string;
          readonly picturePaths: readonly string[];
          readonly marks: readonly {
            readonly markId: string;
            readonly words: string;
            readonly startLine: number;
            readonly markedText: string;
          }[];
        };
      };
      expect(question.message).toBe("Quick look");
      expect(question.marks).toMatchObject([
        { words: "Why one?", startLine: 1, markedText: "export const sum = 1;" },
      ]);
      expect((await fs.stat(question.picturePaths[0]!)).size).toBeGreaterThan(1_000);

      await page.getByRole("status").filter({ hasText: "helper is looking" }).waitFor();
      await callTool(agent, "marks_answer", {
        questionId: question.questionId,
        answers: [{ markId: question.marks[0]!.markId, text: "It is only a **placeholder**." }],
      });
      const showAnswer = page.getByRole("button", { name: "Show the answer to mark 1" });
      await showAnswer.waitFor();
      expect(await page.getByRole("status").filter({ hasText: "answered" }).count()).toBe(0);
      const answer = page.getByRole("region", { name: "Answer to Why one?" });
      expect(await answer.count()).toBe(0);
      await showAnswer.click();
      await answer.getByText("placeholder").waitFor();

      await answer.hover();
      await answer.getByRole("button", { name: "Wipe this answer" }).click();
      await answer.waitFor({ state: "detached" });

      await page.getByRole("button", { name: "Write to the agent" }).click();
      const send = page.getByRole("button", { name: "Send" });
      expect(await send.isDisabled()).toBe(true);
      await send.click({ force: true });
      await page.locator(".composer textarea:focus").waitFor();
      await page.getByRole("textbox", { name: "Message to the agent" }).fill("What is this for?");
      await page.getByRole("button", { name: "Send" }).click();
      const questionId = await nextQuestionId(t3, 2);
      await page.getByRole("status").filter({ hasText: "Sent to helper" }).waitFor();
      await callTool(agent, "marks_answer", {
        questionId,
        answers: [{ text: "It adds **numbers**." }],
      });
      const answerNotice = page.getByRole("status").filter({ hasText: "helper answered" });
      await answerNotice.waitFor();
      await answerNotice.getByRole("button", { name: "Look" }).click();
      const reply = page.getByRole("region", { name: "Answer to your message" });
      await reply.getByText("numbers").waitFor();
      const questionIds = async () => {
        const { questions } = (await resultOf(agent, "editor_state", {})) as {
          readonly questions: readonly { readonly questionId: string }[];
        };
        return questions.map((asked) => asked.questionId);
      };
      expect(await questionIds()).toEqual([questionId]);
      await reply.getByRole("button", { name: "Close" }).click();
      await reply.waitFor({ state: "detached" });
      await expect.poll(questionIds).toEqual([]);

      const savedPath = path.join(root, "fresh.txt");
      await app.evaluate(({ dialog }, target) => {
        dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: target });
      }, savedPath);
      const sum = sheetOf(page, "sum.ts");
      await sum.getByRole("button", { name: "Put in the stash" }).click();
      await page.getByRole("button", { name: "New file", exact: true }).click();
      const fresh = page.getByRole("region", { name: "New file" });
      await fresh.waitFor();
      await page.keyboard.type("fresh text");
      await fresh.getByRole("button", { name: "Close New file" }).click();
      await fresh.getByRole("button", { name: "Save and close" }).click();
      await fresh.waitFor({ state: "detached" });
      expect(await fs.readFile(savedPath, "utf8")).toBe("fresh text");
      await page.getByRole("button", { name: "Stash 1" }).waitFor();
      await sheetOf(page, "fresh.txt").waitFor({ state: "detached" });
    } finally {
      await agent.close();
      agentClient.close();
      await app.close();
    }
  });

  it.concurrent("offers marks only when an agent can get them, and keeps them when T3 Code is closed", async ({
    expect,
  }) => {
    const root = await makeTempDir("irudd-desktop-no-marks-");
    const filePath = path.join(root, "sum.ts");
    await fs.writeFile(filePath, "export const sum = 1;\nexport const rest = 2;\n");
    const { app, agentClient, endpoint } = await launchDesktopE2e(path.join(root, "state"), {
      openFolderPath: root,
      openFilePath: filePath,
    });
    const agents: InMemoryMcpClient[] = [];
    const connect = async (
      ...agent: [name: string, chat?: T3Chat, workingFolder?: string]
    ): Promise<void> => {
      agents.push(await connectAgent(endpoint, ...agent));
    };
    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      await sheetOf(page, "sum.ts").waitFor();
      const box = page.getByRole("radio", { name: "Mark a box" });
      const composer = page.getByRole("form", { name: "Message to the agent" });
      const markItems = () =>
        app.evaluate(({ Menu }) =>
          ["markSelection", "sendMarks"].map(
            (id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.visible,
          ),
        );

      await page.getByRole("button", { name: "Drawer" }).click();
      const drawer = page.getByRole("dialog", { name: "Drawer" });
      await drawer.getByText("Text size").waitFor();
      expect(await drawer.getByRole("tab").allTextContents()).toEqual(["Settings", "Keys"]);
      expect((await drawer.boundingBox())!.y).toBeGreaterThanOrEqual(BAR_HEIGHT);
      await drawer.getByRole("button", { name: "Close the drawer" }).click();
      await drawer.waitFor({ state: "hidden" });

      await connect("terminal", undefined, root);
      await expect
        .poll(async () => (await agentClient.call("loadDesk", {})).presence.agents)
        .toContainEqual(expect.objectContaining({ name: "terminal", takesMarks: false }));
      expect(await box.count()).toBe(0);
      expect(await markItems()).toEqual([false, false]);
      await sheetOf(page, "sum.ts").locator(".irudd-editor-line-text").first().click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("ControlOrMeta+Shift+M");
      expect(await composer.count()).toBe(0);

      const t3 = await installFakeT3Code(root);
      await connect("helper", t3.chat("one"), root);
      await box.waitFor();
      await expect.poll(markItems).toEqual([true, true]);
      await page.getByRole("button", { name: "Stash 0" }).click();
      await page.waitForSelector("[data-desk][data-stash-open]");
      await box.click();
      await page.waitForSelector("[data-desk]:not([data-stash-open])");
      await whenStill(page);
      await markFirstLine(page, sheetOf(page, "sum.ts"), "Why one?");
      await composer.waitFor();
      expect(await composer.getByText("helper").count()).toBe(0);

      await connect("other", t3.chat("two"), root);
      await composer.getByRole("button", { name: "To helper: Chat one" }).click();
      await page.getByRole("menuitem", { name: "other: Chat two" }).click();
      await t3.failWith("No running T3 Code server.");
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByText("No running T3 Code server.").waitFor();
      await composer.getByRole("button", { name: "To other: Chat two" }).waitFor();

      await t3.failWith(undefined);
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByRole("status").filter({ hasText: "Sent to other" }).waitFor();
      await composer.waitFor({ state: "detached" });
      expect(await t3.messages()).toMatchObject([{ threadId: "two" }]);
    } finally {
      await Promise.all(agents.map((agent) => agent.close()));
      agentClient.close();
      await app.close();
    }
  });

  it.concurrent("keeps tokenized hit-testing, textbox focus, right-click editability, multi-line IME replacement, and scrolled current-line highlight accurate", async ({
    expect,
  }) => {
    const root = await makeTempDir("irudd-desktop-editor-fixes-");
    const filePath = path.join(root, "sample.ts");
    const tokenLine = 'const foo = bar("text", 42); // note';
    const longLine = `const wide = "${"x".repeat(320)}";`;
    const extraLines = Array.from(
      { length: 16 },
      (_, index) => `const line${index + 1} = ${index};`,
    );
    await fs.writeFile(filePath, [tokenLine, longLine, ...extraLines].join("\n"), "utf8");

    const { app, agentClient } = await launchDesktopE2e(path.join(root, "state"), {
      openFilePath: filePath,
    });

    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      const sheet = sheetOf(page, "sample.ts");
      await waitForCondition(
        async () =>
          (await sheet.locator(".irudd-editor-line-text").first().textContent()) === tokenLine,
      );

      const firstLineText = sheet.locator(".irudd-editor-line-text").first();
      await firstLineText.click({ position: { x: 2, y: 10 } });

      const focusedA11y = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return {
          role: active?.getAttribute("role"),
          label: active?.getAttribute("aria-label"),
          ariaHidden: active?.getAttribute("aria-hidden"),
        };
      });
      expect(focusedA11y).toEqual({
        role: "textbox",
        label: "sample.ts",
        ariaHidden: null,
      });

      const editablePromise = app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        const saved = win.webContents.listeners("context-menu") as Array<
          (...args: unknown[]) => void
        >;
        win.webContents.removeAllListeners("context-menu");
        return new Promise<boolean>((resolve) => {
          const restore = (): void => {
            for (const listener of saved) {
              win.webContents.on("context-menu", listener);
            }
          };
          win.webContents.once("context-menu", (_event, params: Electron.ContextMenuParams) => {
            restore();
            resolve(params.isEditable);
          });
        });
      });
      await firstLineText.click({ button: "right", position: { x: 20, y: 10 } });
      expect(await editablePromise).toBe(true);

      const metrics = await firstLineText.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      });
      const charWidth = metrics.width / tokenLine.length;
      const boundaryColumns = [5, 12, 15, 16, 22, 24, 26, 29];
      const readFirstLine = async (): Promise<string> => {
        const snap = await agentClient.call("getBufferSnapshot", {
          uri: (await agentClient.call("getEditorState", {})).activeUri!,
        });
        return snap!.content.split("\n")[0]!;
      };
      for (const col of boundaryColumns) {
        await page.mouse.click(
          metrics.left + (col + 0.3) * charWidth,
          metrics.top + metrics.height / 2,
        );
        await page.keyboard.type("|");
        await expect.poll(readFirstLine).toBe(`${tokenLine.slice(0, col)}|${tokenLine.slice(col)}`);
        await page.keyboard.press("Backspace");
        await expect.poll(readFirstLine).toBe(tokenLine);
        await expect.poll(() => firstLineText.textContent()).toBe(tokenLine);
      }

      const secondLineText = sheet.locator(".irudd-editor-line-text").nth(1);
      await secondLineText.click({ position: { x: 10, y: 10 } });
      await page.keyboard.press("End");
      const currentRowCoversViewport = () =>
        sheet.locator(".text-host").evaluate((host) => {
          const hostRect = host.getBoundingClientRect();
          const row = host.querySelector(".irudd-editor-row[data-current-line]");
          if (!row || host.scrollLeft <= 0) {
            return false;
          }
          const rowRect = row.getBoundingClientRect();
          return rowRect.left <= hostRect.left && rowRect.right >= hostRect.right - 2;
        });
      await expect.poll(currentRowCoversViewport).toBe(true);

      await firstLineText.click({ position: { x: 2, y: 10 } });
      await page.keyboard.press(`${MOD_KEY}+a`);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "é",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await cdp.send("Input.insertText", { text: "é" });
      await waitForCondition(async () => {
        const snap = await agentClient.call("getBufferSnapshot", {
          uri: (await agentClient.call("getEditorState", {})).activeUri!,
        });
        return snap?.content === "é";
      });
    } finally {
      agentClient.close();
      await app.close();
    }
  });
});
