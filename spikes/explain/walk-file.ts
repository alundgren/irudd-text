import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RecordedCall } from "./record-run.ts";
import { readWalk } from "../../apps/desktop/src/renderer/walk/walk.ts";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WALKS = fileURLToPath(new URL("walks", import.meta.url));

export interface CodePlace {
  readonly file: string;
  readonly line: number;
  readonly endLine: number;
  readonly now?: number;
  readonly quote: string;
}

function linesOf(file: string): readonly string[] {
  return fs.readFileSync(path.join(ROOT, file), "utf8").split(/\r?\n/);
}

export function lineWith(file: string, words: string, after = 0): number {
  const index = linesOf(file).findIndex((line, at) => at >= after && line.includes(words));
  if (index < 0) {
    throw new Error(`${file} has no line with "${words}" after line ${after}.`);
  }
  return index + 1;
}

export function code(
  file: string,
  from: string | number,
  to?: string | number,
  now?: string | number,
): CodePlace {
  const line = typeof from === "number" ? from : lineWith(file, from);
  const endLine =
    to === undefined ? line : typeof to === "number" ? line + to : lineWith(file, to, line);
  const nowLine =
    now === undefined ? undefined : typeof now === "number" ? now : lineWith(file, now, line - 1);
  return {
    file,
    line,
    endLine,
    ...(nowLine === undefined ? {} : { now: nowLine }),
    quote: linesOf(file)
      .slice(line - 1, endLine)
      .join("\n"),
  };
}

export function link(words: string, file: string, from: string, to?: string | number): string {
  const { line, endLine } = code(file, from, to);
  return `[${words}](${file}#L${line}${endLine > line ? `-L${endLine}` : ""})`;
}

export function callsOf({ calls }: { readonly calls: readonly RecordedCall[] }): RecordedCall[] {
  return calls.filter(({ name }) => name !== "(top)" && name !== "").toReversed();
}

export function notIn(steps: readonly object[], files: readonly string[]): readonly string[] {
  const shown = JSON.stringify(steps);
  return files.filter((file) => !shown.includes(file));
}

export function commitNow(): string {
  return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
}

export function recorded(script: string): { script: string; commit: string } {
  const generator = path.relative(ROOT, process.argv[1]!).replaceAll("\\", "/");
  return { script: `node ${generator}, which runs ${script}`, commit: commitNow() };
}

type StepAfter = (earlier: readonly object[]) => object;

export function writeWalk(
  name: string,
  { steps, ...walk }: { readonly steps: readonly (object | StepAfter)[]; readonly title: string },
): void {
  const written: object[] = [];
  for (const step of steps) {
    written.push(typeof step === "function" ? (step as StepAfter)(written) : step);
  }
  const source =
    `${JSON.stringify({ root: "../../..", ...walk, steps: written }, undefined, 2)}\n`.replace(
      /file:\/\/\/[^"]*\/irudd-[\w-]+\//g,
      "file:///somewhere/",
    );
  const { problems, walk: read } = readWalk(source);
  if (!read) {
    throw new Error(`${name}: ${problems.join("\n")}`);
  }
  fs.mkdirSync(WALKS, { recursive: true });
  fs.writeFileSync(path.join(WALKS, `${name}.walk.json`), source);
  const main = read.steps.filter(({ isSmall }) => !isSmall).length;
  process.stdout.write(`${name}: ${main} steps, ${read.steps.length} with the small ones\n`);
}
