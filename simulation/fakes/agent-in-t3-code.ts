import type { LocalIpcEndpoint, T3Chat } from "@irudd-text/authority";
import { installFakeT3Code, type FakeT3Code } from "./fake-t3-code.ts";
import { createInMemoryStdioMcpClient, type InMemoryMcpClient } from "./in-memory-mcp-client.ts";

export async function connectAgent(
  endpoint: LocalIpcEndpoint,
  name: string,
  chat?: T3Chat,
  workingFolder?: string,
): Promise<InMemoryMcpClient> {
  const agent = await createInMemoryStdioMcpClient(endpoint, chat, workingFolder);
  await agent.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name, version: "1" },
  });
  await agent.notify("notifications/initialized");
  await agent.request("tools/list");
  return agent;
}

export async function connectAgentInT3Code(
  endpoint: LocalIpcEndpoint,
  root: string,
  workingFolder = root,
): Promise<{ readonly agent: InMemoryMcpClient; readonly t3: FakeT3Code }> {
  const t3 = await installFakeT3Code(root);
  return { agent: await connectAgent(endpoint, "helper", t3.chat("chat-1"), workingFolder), t3 };
}
