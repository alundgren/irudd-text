import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const WORKSPACE_PARENT_FOLDERS = ["packages", "apps"];
const WORKSPACE_PACKAGES_OUTSIDE_PARENT_FOLDERS = ["simulation"];

function listWorkspacePackageFolders(): string[] {
  const packagesInParentFolders = WORKSPACE_PARENT_FOLDERS.flatMap((parentFolder) =>
    fs
      .readdirSync(path.join(REPO_ROOT, parentFolder), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parentFolder, entry.name)),
  );
  return [...packagesInParentFolders, ...WORKSPACE_PACKAGES_OUTSIDE_PARENT_FOLDERS];
}

describe("runtime zones", () => {
  it("every workspace package declares its zone in its own tsconfig.json", () => {
    const packagesWithoutZone = listWorkspacePackageFolders().filter(
      (packageFolder) => !fs.existsSync(path.join(REPO_ROOT, packageFolder, "tsconfig.json")),
    );

    expect(packagesWithoutZone).toEqual([]);
  });
});
