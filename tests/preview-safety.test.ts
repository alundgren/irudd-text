import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { findPreviewFile } from "../apps/desktop/src/main/preview-files.ts";
import { whereLinkGoes } from "../apps/desktop/src/renderer/preview/links.ts";

let root: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-preview-")));
  await fs.mkdir(path.join(root, "site", ".hidden"), { recursive: true });
  await fs.mkdir(path.join(root, "site", "css"));
  await fs.writeFile(path.join(root, "secret.json"), "{}");
  await fs.writeFile(path.join(root, "site", ".hidden", "secret.json"), "{}");
  await fs.writeFile(path.join(root, "site", "css", "page.css"), "");
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("files a preview may ask for", () => {
  it("finds files in the previewed folder", async () => {
    const site = path.join(root, "site");
    expect(await findPreviewFile(site, "/css/page.css")).toBe(path.join(site, "css", "page.css"));
  });

  it.each([
    "/../secret.json",
    "/css/../../secret.json",
    "/.hidden/secret.json",
    "/css\\..\\.hidden\\secret.json",
    "/css\\..\\..\\secret.json",
  ])("refuses %s", async (requested) => {
    await expect(findPreviewFile(path.join(root, "site"), requested)).rejects.toThrow();
  });

  it("refuses a hidden folder reached through a link with an ordinary name", async () => {
    const site = path.join(root, "site");
    await fs.symlink(path.join(site, ".hidden"), path.join(site, "shown"), "junction");
    await expect(findPreviewFile(site, "/shown/secret.json")).rejects.toThrow("Outside");
  });
});

describe("links in Markdown", () => {
  const from = "file:///C:/repo/docs/README.md";

  it("opens files beside the page, the web and headings", () => {
    expect(whereLinkGoes("../src/a.ts#L3", from)).toEqual({ fileUri: "file:///C:/repo/src/a.ts" });
    expect(whereLinkGoes("https://example.com", from)).toEqual({ address: "https://example.com" });
    expect(whereLinkGoes("#the%20plan", from)).toEqual({ heading: "the plan" });
    expect(whereLinkGoes("#100%", from)).toEqual({ heading: "100%" });
  });

  it.each([
    "//evil.example/share/a.txt",
    "\\\\evil.example\\share",
    "/\\evil.example/a",
    "file://x/a",
  ])("never reaches for another computer through %s", (href) => {
    expect(whereLinkGoes(href, from)).toBeUndefined();
  });

  it("does nothing for a relative link in a file without a folder", () => {
    expect(whereLinkGoes("a.md", "untitled:1")).toBeUndefined();
  });
});
