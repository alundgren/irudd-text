import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "./walk-file.ts";

export function codeAsItWas(commit: string): string {
  const name = execFileSync("git", ["rev-parse", "--short", commit], { cwd: ROOT })
    .toString()
    .trim();
  const folder = path.join(os.tmpdir(), `irudd-code-at-${name}`);
  if (fs.existsSync(folder)) {
    return folder;
  }
  const unfinished = `${folder}-unfinished-${process.pid}`;
  fs.mkdirSync(unfinished, { recursive: true });
  const archive = execFileSync("git", ["archive", commit, "packages", "simulation", "apps"], {
    cwd: ROOT,
    maxBuffer: 1 << 28,
  });
  execFileSync("tar", ["-x", "-C", "."], { cwd: unfinished, input: archive });
  const modules = path.join(unfinished, "node_modules");
  fs.mkdirSync(path.join(modules, "@irudd-text"), { recursive: true });
  const effect = fs.realpathSync(path.join(ROOT, "packages/authority/node_modules/effect"));
  fs.symlinkSync(effect, path.join(modules, "effect"), "junction");
  for (const [link, target] of [
    ["core", "packages/core"],
    ["authority", "packages/authority"],
    ["editor-view", "packages/editor-view"],
    ["desktop", "apps/desktop"],
  ] as const) {
    fs.symlinkSync(path.join(folder, target), path.join(modules, "@irudd-text", link), "junction");
  }
  fs.renameSync(unfinished, folder);
  return folder;
}

export function fileAt(commit: string, file: string): string {
  return execFileSync("git", ["show", `${commit}:${file}`], { cwd: ROOT, maxBuffer: 1 << 26 })
    .toString()
    .replaceAll("\r\n", "\n");
}

export function linesBetween(source: string, from: string, to: string): string {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.includes(from));
  const end = lines.findIndex((line, at) => at >= start && line.includes(to));
  if (start < 0 || end < 0) {
    throw new Error(`No lines from "${from}" to "${to}".`);
  }
  return lines.slice(start, end + 1).join("\n");
}
