import { createChangeSet, StringText } from "@irudd-text/core";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";
import { Effect, Layer, Schema } from "effect";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

const ReadBufferTool = Tool.make("read_buffer", {
  description: "Read the authoritative buffer content and current revision.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    revision: Schema.Number,
    length: Schema.Number,
    lines: Schema.Number,
    content: Schema.String,
  }),
});

const EditBufferTool = Tool.make("edit_buffer", {
  description:
    "Apply an integer UTF-16 range edit checked against baseRev for overlapping changes.",
  parameters: Schema.Struct({
    baseRev: Schema.Number,
    from: Schema.Number,
    to: Schema.Number,
    insert: Schema.String,
  }),
  success: Schema.Struct({
    applied: Schema.Boolean,
    conflict: Schema.Boolean,
    error: Schema.optional(Schema.String),
    revision: Schema.Number,
    content: Schema.String,
  }),
});

const ViewStateTool = Tool.make("view_state", {
  description: "Read structured visible viewport lines.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    revision: Schema.Number,
    firstLine: Schema.Number,
    lastLine: Schema.Number,
    visibleLines: Schema.Array(Schema.String),
  }),
});

const EditorToolkit = Toolkit.make(ReadBufferTool, EditBufferTool, ViewStateTool);

function timingSafeTokenMatch(expectedToken, providedHeader) {
  if (typeof providedHeader !== "string") {
    return false;
  }
  const spaceIndex = providedHeader.indexOf(" ");
  if (spaceIndex <= 0) return false;
  const scheme = providedHeader.slice(0, spaceIndex).toLowerCase();
  if (scheme !== "bearer") return false;
  const provided = Buffer.from(providedHeader.slice(spaceIndex + 1).trim(), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(provided, expected);
}

function isAllowedLoopbackHost(hostHeader, port) {
  if (typeof hostHeader !== "string") return false;
  const normalized = hostHeader.toLowerCase();
  return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
}

async function readNodeRequestBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    totalBytes += buffer.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new RangeError("body_too_large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function startAuthenticatedMcpServer(initialContent) {
  const bearerToken = randomBytes(32).toString("hex");
  const stats = {
    rejectedHost: 0,
    rejectedOrigin: 0,
    rejectedAuth: 0,
    rejectedMalformed: 0,
    authorizedCalls: 0,
  };

  let document = StringText.of(initialContent);
  let revision = 1;
  const history = [];

  function historySince(baseRev) {
    return history.filter((entry) => entry.revision > baseRev);
  }

  function applyHumanEdit(from, to, insert) {
    const changeSet = createChangeSet(document.length, [{ from, to, insert }]);
    document = document.apply(changeSet);
    revision++;
    history.push({ revision, changeSet, actor: "human" });
    return { revision, content: document.toString() };
  }

  function applyMcpEdit(baseRev, from, to, insert) {
    if (!Number.isInteger(baseRev) || !Number.isInteger(from) || !Number.isInteger(to)) {
      return {
        applied: false,
        conflict: false,
        error: "invalid_integer_argument",
        revision,
        content: document.toString(),
      };
    }
    if (baseRev < 1 || baseRev > revision) {
      return {
        applied: false,
        conflict: true,
        error: "stale_or_invalid_revision",
        revision,
        content: document.toString(),
      };
    }

    const missed = historySince(baseRev);
    const baseLength = missed.length === 0 ? document.length : missed[0].changeSet.baseLength;
    if (from < 0 || to < from || to > baseLength) {
      return {
        applied: false,
        conflict: false,
        error: "invalid_range",
        revision,
        content: document.toString(),
      };
    }

    let mapped = createChangeSet(baseLength, [{ from, to, insert }]);
    let currentFrom = from;
    let currentTo = to;

    for (const past of missed) {
      if (past.changeSet.touchesRange(currentFrom, currentTo)) {
        return {
          applied: false,
          conflict: true,
          error: "range_conflict",
          revision,
          content: document.toString(),
        };
      }
      currentFrom = past.changeSet.mapPos(currentFrom, 1);
      currentTo = past.changeSet.mapPos(currentTo, -1);
      mapped = mapped.map(past.changeSet, 1);
    }

    document = document.apply(mapped);
    revision++;
    history.push({ revision, changeSet: mapped, actor: "mcp" });
    return { applied: true, conflict: false, revision, content: document.toString() };
  }

  const toolkitHandlers = EditorToolkit.toLayer({
    read_buffer: () =>
      Effect.sync(() => ({
        revision,
        length: document.length,
        lines: document.lines,
        content: document.toString(),
      })),
    edit_buffer: ({ baseRev, from, to, insert }) =>
      Effect.sync(() => applyMcpEdit(baseRev, from, to, insert)),
    view_state: () =>
      Effect.sync(() => {
        const lastLine = Math.min(document.lines, 40);
        const visibleLines = [];
        for (let lineNumber = 1; lineNumber <= lastLine; lineNumber++) {
          visibleLines.push(document.line(lineNumber).text);
        }
        return { revision, firstLine: 1, lastLine, visibleLines };
      }),
  });

  const registrations = McpServer.toolkit(EditorToolkit).pipe(Layer.provide(toolkitHandlers));
  const mcpLayer = McpServer.layerHttp({
    name: "irudd-text-spike",
    version: "0.1.0",
    path: "/mcp",
    protocols: [McpProtocol.v2025_11_25],
    allowedOrigins: [],
    registrations,
  });

  const { handler, dispose } = HttpRouter.toWebHandler(mcpLayer, { disableLogger: true });

  let boundPort = 0;

  const server = createServer(async (req, res) => {
    try {
      const rawUrl = req.url ?? "/";
      if (!rawUrl.startsWith("/")) {
        stats.rejectedMalformed++;
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "malformed_request_target" }));
        return;
      }

      const parsedUrl = new URL(rawUrl, `http://127.0.0.1:${boundPort}`);
      if (!isAllowedLoopbackHost(req.headers.host, boundPort)) {
        stats.rejectedHost++;
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "host_forbidden" }));
        return;
      }

      if (parsedUrl.pathname !== "/mcp") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }

      if (req.headers.origin !== undefined) {
        stats.rejectedOrigin++;
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "origin_forbidden" }));
        return;
      }

      if (!timingSafeTokenMatch(bearerToken, req.headers.authorization)) {
        stats.rejectedAuth++;
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }

      stats.authorizedCalls++;
      const bodyBytes =
        req.method === "GET" || req.method === "HEAD" ? undefined : await readNodeRequestBody(req);

      const abortController = new AbortController();
      req.once("close", () => {
        if (!res.writableEnded) abortController.abort();
      });

      const webHeaders = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) webHeaders.append(key, item);
        } else if (typeof value === "string") {
          webHeaders.set(key, value);
        }
      }

      const webRequest = new Request(parsedUrl.toString(), {
        method: req.method ?? "POST",
        headers: webHeaders,
        body: bodyBytes && bodyBytes.length > 0 ? bodyBytes : undefined,
        signal: abortController.signal,
      });

      const webResponse = await handler(webRequest);
      const outHeaders = {};
      webResponse.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      res.writeHead(webResponse.status, outHeaders);
      if (webResponse.body) {
        const nodeStream = Readable.fromWeb(webResponse.body);
        nodeStream.pipe(res);
        await new Promise((resolve, reject) => {
          res.once("finish", resolve);
          res.once("close", resolve);
          nodeStream.once("error", reject);
        });
      } else {
        res.end();
      }
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof RangeError && error.message === "body_too_large") {
        res.writeHead(413, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "payload_too_large" }));
        return;
      }
      stats.rejectedMalformed++;
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "bad_request" }));
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  boundPort = typeof address === "object" && address ? address.port : 0;

  return {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}/mcp`,
    bearerToken,
    stats,
    applyHumanEdit,
    getSnapshot: () => ({ revision, content: document.toString() }),
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await dispose();
    },
  };
}
