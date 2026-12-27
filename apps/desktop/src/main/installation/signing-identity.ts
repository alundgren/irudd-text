import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import {
  installationAppDirectory,
  readInstallation,
  readInstallationLink,
} from "./installation-files.ts";

export const AD_HOC_IDENTITY = "-";
const IDENTITY_LINE = /^\s*\d+\) ([0-9A-Fa-f]{40}) "(.*)"/;
const LOOKUP_TIMEOUT_MS = 15_000;

export function findIdentity(identityList: string, nameOrFingerprint: string): string {
  const wanted = nameOrFingerprint.trim();
  const fingerprints = new Set<string>();
  for (const line of identityList.split("\n")) {
    const [, fingerprint, name] = IDENTITY_LINE.exec(line) ?? [];
    if (fingerprint && (name === wanted || fingerprint.toUpperCase() === wanted.toUpperCase())) {
      fingerprints.add(fingerprint.toUpperCase());
    }
  }
  const [found, ...others] = fingerprints;
  if (!found) {
    throw new Error(
      `No code signing certificate called ${wanted} was found in Keychain Access. Set IRUDD_TEXT_SIGNING_IDENTITY to another one, or to - to install without it.`,
    );
  }
  if (others.length > 0) {
    throw new Error(
      `Several code signing certificates are called ${wanted}. Set IRUDD_TEXT_SIGNING_IDENTITY to the fingerprint of one of them.`,
    );
  }
  return found;
}

async function currentIdentity(root: string): Promise<string | undefined> {
  const build = await readInstallationLink(root, "current");
  return build === undefined
    ? undefined
    : readInstallation(installationAppDirectory(path.resolve(root, build))).then(
        ({ signingIdentity }) => signingIdentity,
        () => undefined,
      );
}

export async function resolveSigningIdentity(
  root: string,
  requested: string | undefined,
): Promise<string> {
  const wanted = requested || (await currentIdentity(root)) || AD_HOC_IDENTITY;
  if (wanted === AD_HOC_IDENTITY) {
    return AD_HOC_IDENTITY;
  }
  const { stdout } = await promisify(execFile)(
    "/usr/bin/security",
    ["find-identity", "-p", "codesigning"],
    { timeout: LOOKUP_TIMEOUT_MS },
  );
  return findIdentity(stdout, wanted);
}
