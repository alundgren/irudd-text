import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { AuthorityIpcClient, resolveLocalIpcEndpoint } from "../packages/authority/src/index.ts";
import { createInMemoryStdioMcpClient } from "../simulation/fakes/in-memory-mcp-client.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";

const tempRoots: string[] = [];
const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

const STEP_TIMEOUT_MS = 8_000;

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

async function startAgent(endpoint: Parameters<typeof createInMemoryStdioMcpClient>[0]) {
  const mcp = await createInMemoryStdioMcpClient(endpoint);
  return {
    connect: async (): Promise<void> => {
      await mcp.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "helper", version: "1" },
      });
      await mcp.notify("notifications/initialized");
    },
    callTool: async (name: string, args: Readonly<Record<string, unknown>>) => {
      const reply = await mcp.request("tools/call", { name, arguments: args });
      return reply.result?.["structuredContent"] as Record<string, unknown>;
    },
    close: () => mcp.close(),
  };
}

async function markFirstLine(page: Page, sheet: Locator, words: string): Promise<void> {
  const line = sheet.locator(".irudd-editor-line-text").first();
  await line.hover();
  const row = (await line.boundingBox())!;
  await page.getByRole("radio", { name: "Mark a box" }).click();
  await page.mouse.move(row.x, row.y + 2);
  await page.mouse.down();
  await page.mouse.move(row.x + 150, row.y + row.height - 2, { steps: 4 });
  await page.mouse.up();
  await page.getByRole("textbox", { name: "Words for mark 1" }).fill(words);
  await page.keyboard.press("Enter");
}

function sheetOf(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

function sharing(page: Page): Locator {
  return page.getByRole("separator", { name: "Between plan.md and two.ts" });
}

async function expectOnlyTheDrawnCaretIsVisible(sheet: Locator): Promise<void> {
  const carets = await sheet.locator(".text-host").evaluate((host) => ({
    browserCaretColor: getComputedStyle(host.querySelector('[role="textbox"]')!).caretColor,
    drawnCaretCount: Array.from(host.querySelectorAll<HTMLElement>(".irudd-editor-caret")).filter(
      (caret) => caret.style.display !== "none",
    ).length,
  }));
  expect(carets).toEqual({ browserCaretColor: "rgba(0, 0, 0, 0)", drawnCaretCount: 1 });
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
  it.concurrent("handles rapid edit+save, hit-test padding, Enter, undo after agent edit, IME queueing, disk conflict, and 5k-line virtualization", async () => {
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

      await fs.writeFile(filePath, "EXTERNAL_DISK_CHANGE\n", "utf8");
      await sheet.getByRole("button", { name: "Take the one on disk" }).click();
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
      await page.keyboard.press(`${MOD_KEY}+c`);
      await waitForCondition(async () => {
        const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
        return copied === "CLIP_OK";
      });
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press(`${MOD_KEY}+v`);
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

  it.concurrent("finds files, keeps them, moves them along the strip and comes back to them", async () => {
    const root = await makeTempDir("irudd-desktop-strip-");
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
      const stripOrder = () =>
        page
          .getByRole("main", { name: "Open files" })
          .getByRole("region")
          .evaluateAll((sheets) =>
            sheets
              .toSorted(
                (one, other) =>
                  one.getBoundingClientRect().left - other.getBoundingClientRect().left,
              )
              .map((sheet) => sheet.getAttribute("aria-label")),
          );
      const expectStripOrder = (...names: string[]) =>
        waitForCondition(async () => (await stripOrder()).join() === names.join());

      await page.getByRole("treeitem", { name: "one.ts" }).click();
      await sheetOf(page, "one.ts").waitFor();
      await page.getByRole("treeitem", { name: "two.ts" }).click();
      await sheetOf(page, "two.ts").waitFor();
      expect(await sheetOf(page, "one.ts").count()).toBe(0);

      await sheetOf(page, "two.ts").getByRole("button", { name: "Keep" }).click();
      await page.keyboard.press(`${MOD_KEY}+p`);
      await page.getByRole("combobox", { name: "File name" }).fill("plan");
      await page.keyboard.press("Enter");
      const plan = sheetOf(page, "plan.md");
      await plan.getByRole("heading", { name: "The plan" }).waitFor();
      await expectStripOrder("two.ts", "plan.md");

      await plan.locator("header").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Move left" }).click();
      await expectStripOrder("plan.md", "two.ts");

      await plan.getByRole("radio", { name: "Both" }).click();
      await plan.locator(".irudd-editor-line-text").first().click();
      await page.keyboard.press("End");
      await page.keyboard.type(" for today");
      await plan.getByRole("heading", { name: "The plan for today" }).waitFor();

      await page.keyboard.press(`${MOD_KEY}+w`);
      const question = page.getByRole("alertdialog", { name: "Close plan.md" });
      await question.getByRole("button", { name: "Stay" }).click();

      await page.getByRole("treeitem", { name: longName }).click();
      const longSheet = sheetOf(page, longName);
      await longSheet.waitFor();
      await page.getByRole("button", { name: "Overview" }).click();
      await page.getByRole("button", { name: "Overview", pressed: true }).waitFor();
      await longSheet.getByRole("heading", { name: longName }).click();
      await page.getByRole("button", { name: "Overview", pressed: false }).waitFor();

      await page.getByRole("treeitem", { name: "one.ts" }).click();
      await longSheet.waitFor({ state: "detached" });
      await sheetOf(page, "one.ts").getByRole("button", { name: "Close one.ts" }).click();

      await page.getByRole("treeitem", { name: "two.ts" }).click();
      await page.waitForTimeout(600);
      const twoBox = (await sheetOf(page, "two.ts").boundingBox())!;
      const planBox = (await plan.boundingBox())!;
      await page.mouse.move(twoBox.x + twoBox.width - 90, twoBox.y + 20);
      await page.mouse.down();
      await page.mouse.move(twoBox.x + twoBox.width - 110, twoBox.y + 40, { steps: 4 });
      await page.getByRole("button", { name: "Overview", pressed: true }).waitFor();
      await waitForCondition(
        async () => ((await plan.boundingBox())?.width ?? Infinity) < planBox.width / 2,
      );
      await page.waitForTimeout(400);
      const target = (await plan.boundingBox())!;
      await page.mouse.move(target.x + target.width * 0.75, target.y + 80, { steps: 5 });
      await page.mouse.up();
      await sharing(page).waitFor();
      await waitForCondition(async () => {
        const { strip } = await first.agentClient.call("getEditorState", {});
        return strip?.sheets[0]?.shareWithNext === 0.5;
      });
      await page.waitForTimeout(600);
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

  it.concurrent("carries marks to an agent and shows its answers beside them", async () => {
    const root = await makeTempDir("irudd-desktop-marks-");
    const filePath = path.join(root, "sum.ts");
    await fs.writeFile(filePath, "export const sum = 1;\nexport const rest = 2;\n");
    const { app, agentClient, endpoint } = await launchDesktopE2e(path.join(root, "state"), {
      openFilePath: filePath,
    });
    const agent = await startAgent(endpoint);
    const { callTool } = agent;
    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      await agent.connect();
      const asked = callTool("marks_wait", { waitSeconds: 20 });
      await page.getByRole("button", { name: "helper is ready" }).waitFor();

      await markFirstLine(page, sheetOf(page, "sum.ts"), "Why one?");
      await page.getByRole("textbox", { name: "Message to the agent" }).fill("Quick look");
      await page.getByRole("button", { name: "Send" }).click();

      const { question } = (await asked) as {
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

      await callTool("marks_answer", {
        questionId: question.questionId,
        answers: [{ markId: question.marks[0]!.markId, text: "It is only a **placeholder**." }],
      });
      const showAnswer = page.getByRole("button", { name: "Show the answer to mark 1" });
      await showAnswer.waitFor();
      const answer = page.getByRole("region", { name: "Answer to Why one?" });
      expect(await answer.count()).toBe(0);
      await showAnswer.click();
      await answer.getByText("placeholder").waitFor();

      await answer.hover();
      await answer.getByRole("button", { name: "Wipe this answer" }).click();
      await answer.waitFor({ state: "detached" });

      const askedAgain = callTool("marks_wait", { waitSeconds: 20 });
      await page.getByRole("button", { name: "helper is ready" }).click();
      await page.getByRole("textbox", { name: "Message to the agent" }).fill("What is this for?");
      await page.getByRole("button", { name: "Send" }).click();
      const message = (await askedAgain) as { question: { readonly questionId: string } };
      await callTool("marks_answer", {
        questionId: message.question.questionId,
        answers: [{ text: "It adds **numbers**." }],
      });
      await page.getByRole("button", { name: "1 new answer" }).click();
      const reply = page.getByRole("region", { name: "Answer to your message" });
      await reply.getByText("numbers").waitFor();
      await page.keyboard.press("Escape");
      await reply.waitFor({ state: "detached" });

      const savedPath = path.join(root, "fresh.txt");
      await app.evaluate(({ dialog }, target) => {
        dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: target });
      }, savedPath);
      await page.getByRole("button", { name: "New file" }).click();
      const fresh = page.getByRole("region", { name: "New file" });
      await fresh.waitFor();
      await page.keyboard.type("fresh text");
      await fresh.getByRole("button", { name: "Close New file" }).click();
      await fresh.getByRole("button", { name: "Save and close" }).click();
      await fresh.waitFor({ state: "detached" });
      expect(await fs.readFile(savedPath, "utf8")).toBe("fresh text");
      expect(await sheetOf(page, "sum.ts").count()).toBe(1);
      await sheetOf(page, "fresh.txt").waitFor({ state: "detached" });
    } finally {
      await agent.close();
      agentClient.close();
      await app.close();
    }
  });

  it.concurrent("marks without an agent, and hands the marks to the one that connects later", async () => {
    const root = await makeTempDir("irudd-desktop-early-marks-");
    const filePath = path.join(root, "sum.ts");
    await fs.writeFile(filePath, "export const sum = 1;\nexport const rest = 2;\n");
    const { app, agentClient, endpoint } = await launchDesktopE2e(path.join(root, "state"), {
      openFilePath: filePath,
    });
    const agent = await startAgent(endpoint);
    try {
      const page = await app.firstWindow();
      await page.waitForSelector(READY_WINDOW_SELECTOR);
      await sheetOf(page, "sum.ts").waitFor();
      const overview = page.getByRole("button", { name: "Overview" });
      await overview.click();
      await page.getByRole("radio", { name: "Mark a box" }).click();
      await page.waitForSelector("[data-strip]:not([data-overview])");
      await page.waitForTimeout(600);

      await markFirstLine(page, sheetOf(page, "sum.ts"), "Why one?");
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByRole("button", { name: "Waiting for an agent" }).waitFor();

      await agent.connect();
      expect(await agent.callTool("marks_wait", { waitSeconds: 5 })).toMatchObject({
        question: { marks: [{ words: "Why one?", markedText: "export const sum = 1;" }] },
      });
      await page.getByRole("button", { name: "helper is looking" }).waitFor();
    } finally {
      await agent.close();
      agentClient.close();
      await app.close();
    }
  });
});
