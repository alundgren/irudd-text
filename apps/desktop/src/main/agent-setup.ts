import type { AgentSetup } from "../ipc.contract.ts";

const SERVER_NAME = "irudd-text";
const PASSED_ON_VARIABLES = ["IRUDD_PROFILE", "IRUDD_STATE_DIR"] as const;

function quoted(value: string): string {
  return `"${value}"`;
}

export function describeAgentSetup(options: {
  readonly shimPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): AgentSetup {
  const env = Object.fromEntries(
    PASSED_ON_VARIABLES.flatMap((name) => {
      const value = options.env[name];
      return value === undefined ? [] : [[name, value] as const];
    }),
  );
  const flagsFor = (flag: string): string =>
    Object.entries(env)
      .map(([name, value]) => `${flag} ${quoted(`${name}=${value}`)} `)
      .join("");
  const program = `node ${quoted(options.shimPath)}`;
  return {
    claudeCommand: `claude mcp add ${SERVER_NAME} --scope user ${flagsFor("-e")}-- ${program}`,
    codexCommand: `codex mcp add ${SERVER_NAME} ${flagsFor("--env")}-- ${program}`,
    otherClients: JSON.stringify(
      { mcpServers: { [SERVER_NAME]: { command: "node", args: [options.shimPath], env } } },
      null,
      2,
    ),
  };
}
