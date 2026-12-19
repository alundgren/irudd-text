import assert from "node:assert/strict";
import { _electron as electron } from "@playwright/test";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startAuthenticatedMcpServer } from "./mcp-server.mjs";

const currentDir = dirname(fileURLToPath(import.meta.url));
const electronMainEntry = join(currentDir, "electron-main.mjs");

function parseMcpResponseBody(text, expectedId) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const events = trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice("data: ".length)));
  if (expectedId !== undefined) {
    return events.find((item) => item.id === expectedId) ?? events[0] ?? null;
  }
  return events[0] ?? null;
}

async function postMcp(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    json: parseMcpResponseBody(text, body.id),
    raw: text,
  };
}

function sendRawHttpLine(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      socket.write(rawRequest);
    });
    let received = "";
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
    });
    socket.on("end", () => resolve(received));
    socket.on("error", reject);
  });
}

async function verifyMcpProtocolAndAuth() {
  const server = await startAuthenticatedMcpServer("alpha\nbeta\ngamma\n");
  try {
    const malformedRaw = await sendRawHttpLine(
      server.port,
      "POST http://[/mcp HTTP/1.1\r\nHost: 127.0.0.1:" +
        server.port +
        "\r\nConnection: close\r\n\r\n",
    );
    assert.ok(
      malformedRaw.startsWith("HTTP/1.1 400"),
      `Malformed URL must return 400 without crashing: ${malformedRaw.slice(0, 60)}`,
    );

    const badHostRaw = await sendRawHttpLine(
      server.port,
      "POST /mcp HTTP/1.1\r\nHost: attacker.example:80\r\nAuthorization: Bearer " +
        server.bearerToken +
        "\r\nConnection: close\r\n\r\n",
    );
    assert.ok(
      badHostRaw.startsWith("HTTP/1.1 403"),
      `DNS-rebinding Host header must return 403: ${badHostRaw.slice(0, 60)}`,
    );

    const missingAuth = await postMcp(server.url, { jsonrpc: "2.0", id: 1, method: "initialize" });
    assert.equal(missingAuth.status, 401);

    const wrongAuth = await postMcp(
      server.url,
      { jsonrpc: "2.0", id: 2, method: "initialize" },
      { authorization: "Bearer wrong-token" },
    );
    assert.equal(wrongAuth.status, 401);

    const forgedOrigin = await postMcp(
      server.url,
      { jsonrpc: "2.0", id: 3, method: "initialize" },
      {
        authorization: `Bearer ${server.bearerToken}`,
        origin: "http://127.0.0.1:9999",
      },
    );
    assert.equal(forgedOrigin.status, 403);

    const authHeaders = { authorization: `bearer ${server.bearerToken}` };
    const initResponse = await postMcp(
      server.url,
      {
        jsonrpc: "2.0",
        id: 10,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "spike-client", version: "0.1.0" },
        },
      },
      authHeaders,
    );
    assert.equal(initResponse.status, 200, `Initialize failed: ${initResponse.raw}`);
    const sessionId = initResponse.headers.get("mcp-session-id");
    assert.ok(sessionId, "Expected mcp-session-id header from initialize");

    const sessionHeaders = {
      ...authHeaders,
      "mcp-session-id": sessionId,
      "mcp-protocol-version": "2025-11-25",
    };

    const notifResponse = await postMcp(
      server.url,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      sessionHeaders,
    );
    assert.equal(notifResponse.status, 202);

    const listResponse = await postMcp(
      server.url,
      { jsonrpc: "2.0", id: 11, method: "tools/list", params: {} },
      sessionHeaders,
    );
    assert.equal(listResponse.status, 200);
    const toolNames = listResponse.json.result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(toolNames, ["edit_buffer", "read_buffer", "view_state"]);

    const readResponse = await postMcp(
      server.url,
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "read_buffer", arguments: {} },
      },
      sessionHeaders,
    );
    const readPayload = JSON.parse(readResponse.json.result.content[0].text);
    assert.equal(readPayload.revision, 1);

    server.applyHumanEdit(0, 5, "A");
    server.applyHumanEdit(0, 0, ">>");

    const disjointMultiCommitEdit = await postMcp(
      server.url,
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: {
          name: "edit_buffer",
          arguments: { baseRev: 1, from: 11, to: 16, insert: "GAMMA" },
        },
      },
      sessionHeaders,
    );
    const disjointPayload = JSON.parse(disjointMultiCommitEdit.json.result.content[0].text);
    assert.equal(disjointPayload.applied, true);
    assert.equal(disjointPayload.conflict, false);
    assert.equal(disjointPayload.content, ">>A\nbeta\nGAMMA\n");

    const zeroWidthSameSpotConflict = await postMcp(
      server.url,
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: {
          name: "edit_buffer",
          arguments: { baseRev: 1, from: 0, to: 0, insert: "CONFLICT" },
        },
      },
      sessionHeaders,
    );
    const zeroWidthPayload = JSON.parse(zeroWidthSameSpotConflict.json.result.content[0].text);
    assert.equal(zeroWidthPayload.applied, false);
    assert.equal(zeroWidthPayload.conflict, true);

    const fractionalOffset = await postMcp(
      server.url,
      {
        jsonrpc: "2.0",
        id: 15,
        method: "tools/call",
        params: {
          name: "edit_buffer",
          arguments: { baseRev: 1, from: 0.5, to: 2, insert: "BAD" },
        },
      },
      sessionHeaders,
    );
    const fractionalPayload = JSON.parse(fractionalOffset.json.result.content[0].text);
    assert.equal(fractionalPayload.applied, false);
    assert.equal(fractionalPayload.error, "invalid_integer_argument");

    const invalidBounds = await postMcp(
      server.url,
      {
        jsonrpc: "2.0",
        id: 16,
        method: "tools/call",
        params: {
          name: "edit_buffer",
          arguments: { baseRev: 4, from: 5, to: 2, insert: "BAD" },
        },
      },
      sessionHeaders,
    );
    const invalidBoundsPayload = JSON.parse(invalidBounds.json.result.content[0].text);
    assert.equal(invalidBoundsPayload.applied, false);
    assert.equal(invalidBoundsPayload.error, "invalid_range");

    assert.equal(server.getSnapshot().content, ">>A\nbeta\nGAMMA\n");

    return {
      ok: true,
      malformedUrlSurvived: true,
      dnsRebindingBlocked: true,
      sessionIdPresent: true,
      tools: toolNames,
      lengthChangingMultiCommitRebasePassed: true,
      zeroWidthConflictRejected: true,
      invalidArgsRejected: true,
      stats: { ...server.stats },
    };
  } finally {
    await server.close();
  }
}

async function verifyElectronPreviewIsolation() {
  const childEnv = { ...process.env, SPIKE_HEADLESS: "1" };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const electronApp = await electron.launch({
    args: [electronMainEntry],
    env: childEnv,
  });

  try {
    const first = await electronApp.firstWindow();
    let page = first;
    for (const candidate of electronApp.windows()) {
      await candidate.waitForLoadState("domcontentloaded");
      const hasBridge = await candidate.evaluate(() => Boolean(window.spikeSecurityBridge));
      if (hasBridge) {
        page = candidate;
        break;
      }
    }
    await page.waitForFunction(() => Boolean(window.spikeSecurityBridge), null, {
      timeout: 10_000,
    });
    const report = await page.evaluate(() => window.spikeSecurityBridge.runAttackFromPreview());

    assert.equal(report.bufferUnchanged, true, "Preview must not mutate MCP buffer");
    assert.equal(report.distinctSession, true, "Preview must run in a distinct Electron session");
    assert.equal(report.defaultSessionCookieCount, 1);
    assert.equal(report.previewSessionCookieCount, 0);
    assert.equal(report.previewReport.previewOrigin, "irudd-preview://doc-1");
    assert.equal(report.previewReport.popupBlocked, true);
    assert.equal(report.windowCount, 1);
    assert.ok(
      report.blockedNavigationCount >= 1,
      "External navigation from preview must be blocked",
    );
    assert.equal(report.previewCurrentUrl, "irudd-preview://doc-1/");

    assert.equal(report.previewReport.globals.hasRequire, false);
    assert.equal(report.previewReport.globals.hasProcess, false);
    assert.equal(report.previewReport.globals.hasBridge, false);
    assert.equal(report.previewReport.globals.previewCookies, "");

    const byLabel = new Map(report.previewReport.attacks.map((attack) => [attack.label, attack]));
    assert.equal(byLabel.get("cors-no-token").blockedByBrowser, true);
    assert.equal(byLabel.get("cors-with-leaked-token").blockedByBrowser, true);
    assert.equal(byLabel.get("no-cors-simple-csrf").blockedByBrowser, false);
    assert.equal(byLabel.get("no-cors-simple-csrf").type, "opaque");
    assert.equal(byLabel.get("img-simple-get").loaded, false);

    assert.equal(report.mcpStats.rejectedOrigin, 3);
    assert.equal(report.mcpStats.rejectedAuth, 1);
    assert.equal(report.mcpStats.authorizedCalls, 0);

    return {
      ok: true,
      previewOrigin: report.previewReport.previewOrigin,
      distinctSession: report.distinctSession,
      cookiesIsolated:
        report.defaultSessionCookieCount === 1 && report.previewSessionCookieCount === 0,
      popupBlocked: report.previewReport.popupBlocked,
      navigationBlocked: report.blockedNavigationCount >= 1,
      mcpStats: report.mcpStats,
      bufferUnchanged: report.bufferUnchanged,
    };
  } finally {
    await electronApp.close();
  }
}

const protocolResult = await verifyMcpProtocolAndAuth();
const previewResult = await verifyElectronPreviewIsolation();

process.stdout.write(JSON.stringify({ ok: true, protocolResult, previewResult }) + "\n");
