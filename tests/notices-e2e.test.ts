import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { AuthorityIpcClient, resolveLocalIpcEndpoint } from "@irudd-text/authority";
import { connectAgent } from "../simulation/fakes/agent-in-t3-code.ts";
import { installFakeT3Code } from "../simulation/fakes/fake-t3-code.ts";
import { callTool, type InMemoryMcpClient } from "../simulation/fakes/in-memory-mcp-client.ts";
import { checkPage, describeFindings, watchPageErrors } from "../tools/check-page.ts";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../tools/hidden-desktop-app.ts";
import { resizeWindow } from "../tools/window-signals.ts";

let root: string;
let app: ElectronApplication;
let page: Page;
let mcp: InMemoryMcpClient;
let human: AuthorityIpcClient;
let pageErrors: readonly string[];

beforeAll(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-notices-e2e-")));
  const folder = path.join(root, "workspace");
  const stateDir = path.join(root, "state");
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const openFile = path.join(folder, "main.txt");
  const otherFile = path.join(folder, "other.txt");
  await fs.writeFile(openFile, "alpha\nbeta\ngamma\ndelta\n", "utf8");
  await fs.writeFile(otherFile, "one\ntwo\nthree\n", "utf8");

  await fs.writeFile(path.join(stateDir, "authority.sqlite"), Buffer.from("corrupt-db"));

  const endpoint = resolveLocalIpcEndpoint({
    profile: `ntc${crypto.randomBytes(4).toString("hex")}`,
    stateDir,
  });
  app = await launchHiddenDesktopApp({
    profile: endpoint.profile,
    stateDir: endpoint.stateDir,
    openFolderPath: folder,
    openFilePath: openFile,
  });
  page = await app.firstWindow();
  pageErrors = watchPageErrors(page);
  await page.waitForSelector(READY_WINDOW_SELECTOR);

  const t3 = await installFakeT3Code(root);
  mcp = await connectAgent(endpoint, "Codex", t3.chat("chat-notices"), folder);
  await page.getByRole("button", { name: "Write to the agent" }).waitFor();

  human = new AuthorityIpcClient({ endpoint, clientName: "notices-test", role: "renderer" });
  const desk = await human.call("loadDesk", {});
  const agent = desk.presence.agents[0]!;
  const question = await human.call("askQuestion", {
    agentId: agent.agentId,
    folderId: desk.folder?.folderId ?? null,
    message: "Check other file",
    marks: [],
    picturePaths: [],
  });
  await callTool(mcp, "marks_read", { questionId: question.questionId });
  await callTool(mcp, "marks_answer", {
    questionId: question.questionId,
    answers: [{ filePath: otherFile, line: 2, text: "Look at line two here." }],
  });

  await page.getByRole("button", { name: "Look" }).waitFor();
});

afterAll(async () => {
  human?.close();
  await mcp?.close();
  await app?.close();
  await fs.rm(root, { recursive: true, force: true });
});

describe("unified lower-right notice card", () => {
  it("stacks notices in one card clear of scrollbars, folds all at once, and dismisses one row at a time", async () => {
    const card = page.locator(".notice-card");
    await card.waitFor();

    await resizeWindow(app, page, { width: 1280, height: 800 });
    const geometry = await page.evaluate(() => {
      const cardRect = document.querySelector(".notice-card")!.getBoundingClientRect();
      const paperRect = document
        .querySelector(".sheet[data-shown] .paper")!
        .getBoundingClientRect();
      return {
        rightClearance: Math.round(paperRect.right - cardRect.right),
        bottomClearance: Math.round(paperRect.bottom - cardRect.bottom),
      };
    });
    expect(geometry.rightClearance).toBeGreaterThanOrEqual(22);
    expect(geometry.bottomClearance).toBeGreaterThanOrEqual(22);

    expect(describeFindings(await checkPage(page, pageErrors))).toContain("No mistakes found.");

    await card.getByRole("button", { name: "Fold notices" }).click();
    const foldedKey = page.getByRole("button", { name: /Show 2 notices/i });
    await foldedKey.waitFor();
    await expect.poll(() => card.count()).toBe(0);
    expect(describeFindings(await checkPage(page, pageErrors))).toContain("No mistakes found.");

    await foldedKey.click();
    await card.waitFor();

    await resizeWindow(app, page, { width: 480, height: 600 });
    expect(describeFindings(await checkPage(page, pageErrors))).toContain("No mistakes found.");

    const damagedAlert = page.getByRole("alert").filter({ hasText: /recovery file was damaged/i });
    await damagedAlert.getByRole("button", { name: "Hide" }).click();
    await expect.poll(() => damagedAlert.count()).toBe(0);
    await page.getByRole("button", { name: "Look" }).waitFor();
    await expect.poll(() => card.getByText("1 notice").count()).toBe(1);

    await card.getByRole("button", { name: "Fold notices" }).click();
    const foldedAnswer = page.getByRole("button", { name: /Show 1 new answer/i });
    await foldedAnswer.waitFor();
    await foldedAnswer.click();
    await page.getByRole("button", { name: "Look" }).waitFor();
  });
});
