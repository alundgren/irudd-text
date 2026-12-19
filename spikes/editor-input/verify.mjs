import assert from "node:assert/strict";
import { _electron as electron } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const mainEntry = join(currentDir, "main.mjs");

const childEnv = { ...process.env, SPIKE_HEADLESS: "1" };
delete childEnv.ELECTRON_RUN_AS_NODE;

const electronApp = await electron.launch({
  args: [mainEntry],
  env: childEnv,
});

const pageErrors = [];
try {
  const page = await electronApp.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.waitForFunction(() => Boolean(window.__spikeApi));

  const runtime = await page.evaluate(() => window.spikeBridge.getRuntimeInfo());
  assert.ok(runtime.electron.startsWith("46."), `Expected Electron 46, got ${runtime.electron}`);
  assert.ok(runtime.node.startsWith("26."), `Expected Node 26, got ${runtime.node}`);

  const largePayload = "export const line = 'payload-test';\n".repeat(50_000);
  const sqliteResult = await page.evaluate(
    (payload) => window.__spikeApi.pingSqlite(payload),
    largePayload,
  );
  assert.equal(sqliteResult.ok, true);
  assert.equal(sqliteResult.journalMode, "wal");
  assert.equal(sqliteResult.stored.id, "spike-doc");
  assert.equal(sqliteResult.stored.byte_length, largePayload.length);

  const initialState = await page.evaluate(() => window.__spikeApi.getState());
  assert.equal(initialState.hasEditContext, true);
  assert.equal(initialState.mode, "editcontext");
  assert.ok(
    initialState.searchHighlightCount > 0,
    "Expected active CSS.highlights ranges for editor-search",
  );

  await page.evaluate(() => window.__spikeApi.setSelection(0, 0));
  await page.locator("#editorPane").focus();
  await page.keyboard.type("synthetic åäö ");
  const afterEditContextType = await page.evaluate(() => window.__spikeApi.getState());
  assert.ok(
    afterEditContextType.text.startsWith("synthetic åäö "),
    `EditContext synthetic typing failed: ${afterEditContextType.text.slice(0, 40)}`,
  );

  await page.evaluate(() => window.__spikeApi.setSelection(0, 9));
  const afterSelection = await page.evaluate(() => window.__spikeApi.getState());
  assert.ok(
    afterSelection.selectionHighlightCount > 0,
    "Expected active CSS.highlights ranges for editor-selection",
  );

  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => window.__spikeApi.setSelection(0, 0));
  await page.locator("#editorPane").focus();
  await cdp.send("Input.imeSetComposition", {
    text: "nihon",
    selectionStart: 5,
    selectionEnd: 5,
  });
  const duringComposition = await page.evaluate(() => window.__spikeApi.getState());
  await page.evaluate(() => window.__spikeApi.injectRemoteEditAboveCaret());
  await cdp.send("Input.insertText", { text: "日本" });
  const afterMidImeCommit = await page.evaluate(() => window.__spikeApi.getState());
  const midImeBehavior = {
    enteredRealComposition: duringComposition.composing,
    prefixIntact: afterMidImeCommit.text.startsWith("const remote_1 = 1;\n"),
    committedTextPresent: afterMidImeCommit.text.includes("日本"),
    committedAfterPrefix: afterMidImeCommit.text.indexOf("日本") >= "const remote_1 = 1;\n".length,
  };
  assert.equal(midImeBehavior.prefixIntact, true, "Remote edit prefix must stay intact");

  await page.evaluate(() => window.__spikeApi.setInputMode("textarea"));
  const paneBox = await page.locator("#editorPane").boundingBox();
  assert.ok(paneBox, "Editor pane bounding box required");
  await page.mouse.click(paneBox.x + 80, paneBox.y + 10);
  const afterTextareaClick = await page.evaluate(() => window.__spikeApi.getState());
  assert.equal(
    afterTextareaClick.activeElementId,
    "hiddenSink",
    "Clicking editor in textarea mode must keep focus on textarea sink",
  );
  await page.keyboard.type("clicked-");
  const afterTextareaType = await page.evaluate(() => window.__spikeApi.getState());
  assert.ok(
    afterTextareaType.text.includes("clicked-"),
    `Textarea typing after mouse click failed: ${afterTextareaType.text.slice(0, 60)}`,
  );

  await page.evaluate(() => window.__spikeApi.setInputMode("editcontext"));
  const bench = await page.evaluate(() => window.__spikeApi.runFrameBenchmark());
  assert.ok(
    bench.wheelP50 < 16,
    `Expected 60fps wheel scroll p50 (<16ms), got ${bench.wheelP50}ms`,
  );
  assert.ok(bench.typeP50 < 16, `Expected 60fps typing p50 (<16ms), got ${bench.typeP50}ms`);

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);

  process.stdout.write(
    JSON.stringify({
      ok: true,
      runtime,
      sqliteFullSnapshot: {
        journalMode: sqliteResult.journalMode,
        synchronous: sqliteResult.synchronous,
        bytes: sqliteResult.stored.byte_length,
        elapsedMs: sqliteResult.elapsedMs,
        workerNode: sqliteResult.nodeVersion,
      },
      editContextSyntheticText: afterEditContextType.text.startsWith("synthetic åäö "),
      midImeRemoteEditCdp: midImeBehavior,
      textareaClickAndType: afterTextareaType.text.includes("clicked-"),
      cssHighlightsActive: {
        searchRanges: initialState.searchHighlightCount,
        selectionRanges: afterSelection.selectionHighlightCount,
      },
      bench50kLinesWithLayoutMs: bench,
    }) + "\n",
  );
} finally {
  await electronApp.close();
}
