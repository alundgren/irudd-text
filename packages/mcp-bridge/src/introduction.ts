import * as Effect from "effect/Effect";
import { McpServer } from "effect/ai";
import type { AuthorityIpcClient } from "@irudd-text/authority";

const NAMES_PEOPLE_KNOW: Readonly<Record<string, string>> = {
  "antigravity-client": "Antigravity",
};

export function introduction(client: AuthorityIpcClient) {
  return McpServer.visibility(({ requestContext: { clientInfo } }) =>
    Effect.sync(() => {
      if (clientInfo) {
        const name = clientInfo.title ?? NAMES_PEOPLE_KNOW[clientInfo.name] ?? clientInfo.name;
        client.introduceAs(name).catch(() => undefined);
      }
      return true;
    }),
  );
}
