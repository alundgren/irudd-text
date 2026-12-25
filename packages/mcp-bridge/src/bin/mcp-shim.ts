import { createServerFinder } from "../relay/find-server.ts";
import { ServerRelay } from "../relay/server-relay.ts";

const relay = new ServerRelay({
  input: process.stdin,
  output: process.stdout,
  ...createServerFinder(import.meta.filename),
  onEnd: (exitCode) => process.exit(exitCode),
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    relay.stop();
    process.exit(0);
  });
}
process.stdout.on("error", () => undefined);
relay.start();
