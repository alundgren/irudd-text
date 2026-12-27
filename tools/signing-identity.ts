import path from "node:path";
import { resolveSigningIdentity } from "../apps/desktop/src/main/installation/signing-identity.ts";

const [root] = process.argv.slice(2);
if (!root || !path.isAbsolute(root)) {
  throw new Error("Expected an absolute installation root.");
}
await resolveSigningIdentity(root, process.env["IRUDD_TEXT_SIGNING_IDENTITY"]).then(
  (identity) => process.stdout.write(`${identity}\n`),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
