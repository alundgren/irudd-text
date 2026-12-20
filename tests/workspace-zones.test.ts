import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const WORKSPACE_PARENT_FOLDERS = ["packages", "apps"];

function listWorkspacePackageFolders(): string[] {
  return WORKSPACE_PARENT_FOLDERS.flatMap((parentFolder) =>
    fs
      .readdirSync(path.join(REPO_ROOT, parentFolder), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parentFolder, entry.name)),
  );
}

describe("runtime zones", () => {
  it("every workspace package declares its zone in its own tsconfig.json", () => {
    const packagesWithoutZone = listWorkspacePackageFolders().filter(
      (packageFolder) => !fs.existsSync(path.join(REPO_ROOT, packageFolder, "tsconfig.json")),
    );

    expect(packagesWithoutZone).toEqual([]);
  });
});
