import type { AgentSetup } from "../ipc.contract.ts";

const SERVER_NAME = "irudd-text";
const PASSED_ON_VARIABLES = ["IRUDD_PROFILE", "IRUDD_STATE_DIR"] as const;

function quoted(value: string): string {
  return `"${value}"`;
}

export function describeAgentSetup(options: {
  readonly launcherPath?: string | undefined;
  readonly shimPath?: string | undefined;
  readonly nodeExecutable?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
}): AgentSetup {
  const env: Record<string, string> = Object.fromEntries(
    PASSED_ON_VARIABLES.flatMap((name) => {
      const value = options.env[name];
      return value === undefined ? [] : [[name, value] as const];
    }),
  );
  const command = options.launcherPath ?? options.nodeExecutable ?? "node";
  const args = options.launcherPath ? [] : options.shimPath === undefined ? [] : [options.shimPath];
  if (!options.launcherPath && options.nodeExecutable !== undefined) {
    env["ELECTRON_RUN_AS_NODE"] = "1";
  }

  const flagsFor = (flag: string): string =>
    Object.entries(env)
      .map(([name, value]) => `${flag} ${quoted(`${name}=${value}`)} `)
      .join("");
  const formattedCommand = command === "node" ? command : quoted(command);
  const program = [formattedCommand, ...args.map(quoted)].join(" ");
  const hasEnv = Object.keys(env).length > 0;
  const serverEntry = {
    command,
    ...(args.length > 0 ? { args } : {}),
    ...(hasEnv ? { env } : {}),
  };
  return {
    claudeCommand: `claude mcp add ${SERVER_NAME} --scope user ${flagsFor("-e")}-- ${program}`,
    codexCommand: `codex mcp add ${SERVER_NAME} ${flagsFor("--env")}-- ${program}`,
    otherClients: JSON.stringify({ mcpServers: { [SERVER_NAME]: serverEntry } }, null, 2),
  };
}
