import type {
  LookAtStep,
  LooksAtWalk,
  WalkToLookAt,
  WindowAction,
  WindowOutcome,
} from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { isWalk } from "../shared/file-names.ts";
import { nextPaint } from "../shared/next-paint.ts";
import { sheetAt } from "../sheets/arrangement.ts";
import { notesOnPage } from "../walk/step-notes.ts";
import type { Walk } from "../walk/walk.ts";
import type { DeskWindow } from "./desk-window.ts";

const LONGEST_WAIT_FOR_CODE_MS = 2_000;
const LONGEST_LOOK_MS = 30_000;

type WalkAction = Extract<WindowAction, { readonly kind: "walk" }>;

async function requireWalk(desk: DeskWindow, uri: DocumentUri): Promise<Walk> {
  if (!isWalk(uri)) {
    throw new Error(`${uri} is not a walk. Walks are files whose name ends with .walk.json.`);
  }
  if (!desk.walks.readingOf(uri)) {
    await desk.openUri(uri);
    await desk.textReady(uri);
  }
  const reading = desk.walks.readingOf(uri);
  if (!reading?.walk) {
    throw new Error(
      `The walk cannot be played: ${reading?.problems?.join("; ") ?? "it has no text"}`,
    );
  }
  if (!desk.arrangement.get().shown.includes(uri) || desk.stage.isStashOpen) {
    desk.goTo(uri);
  }
  if (sheetAt(desk.arrangement.get(), uri)?.view === "text") {
    desk.changeView(uri, "preview");
  }
  return reading.walk;
}

function requireStep({ steps }: Walk, step: string): void {
  if (!steps.some(({ id }) => id === step)) {
    const ids = steps.map(({ id }) => id).join(", ");
    throw new Error(`The walk has no step "${step}". It has: ${ids}.`);
  }
}

export async function runWalkAction(
  desk: DeskWindow,
  { uri, step, everyStep, watch, stopWatching }: WalkAction,
): Promise<void> {
  const walk = await requireWalk(desk, uri);
  const { walks } = desk;
  if (step !== undefined) {
    requireStep(walk, step);
    walks.go(uri, step);
  }
  if (everyStep !== undefined) {
    walks.showSmall(uri, everyStep);
  }
  if (watch !== undefined) {
    walks.watch(uri, watch);
  }
  if (stopWatching !== undefined) {
    walks.stopWatching(uri, stopWatching);
  }
  await walks.showCode(uri);
}

async function codeProblem(desk: DeskWindow, uri: DocumentUri): Promise<string | undefined> {
  const code = desk.walks.codeOf(uri);
  if (!code) {
    return undefined;
  }
  const codeUri = desk.walks.codeUriOf(uri, code.file);
  const giveUpAt = performance.now() + LONGEST_WAIT_FOR_CODE_MS;
  while (!desk.walks.lightOn(codeUri)) {
    if (performance.now() > giveUpAt) {
      return `${code.file} could not be opened, so no code stands beside the step.`;
    }
    await nextPaint();
  }
  if (desk.walks.lightOn(codeUri)?.isSame === false) {
    return `The quote is not found in ${code.file}, so its lines may be wrong.`;
  }
  const lines = desk.surfaces.at(codeUri)?.grid().text.lines ?? 0;
  const last = Math.max(code.endLine, code.now ?? 0);
  return code.quote === undefined && last > lines
    ? `${code.file} has no line ${last}. It has ${lines}.`
    : undefined;
}

async function picturesLoaded(page: HTMLElement): Promise<void> {
  const pictures = [...page.querySelectorAll("img")];
  await Promise.allSettled(pictures.map((picture) => picture.decode()));
}

async function lookAtStep(
  desk: DeskWindow,
  uri: DocumentUri,
  step: string,
  takePicture: () => Promise<string>,
): Promise<LookAtStep> {
  desk.walks.go(uri, step);
  await nextPaint();
  const problem = await codeProblem(desk, uri);
  await desk.stage.whenStill();
  const page = desk.panes.at(uri, "page")?.element;
  if (!page) {
    throw new Error("The walk could not be shown.");
  }
  await picturesLoaded(page);
  await nextPaint();
  return {
    step,
    picturePath: await takePicture(),
    notes: [...(problem === undefined ? [] : [problem]), ...notesOnPage(page)],
  };
}

export async function lookAtWalk(
  desk: DeskWindow,
  { uri, steps }: WalkToLookAt,
  takePicture: () => Promise<string>,
): Promise<WindowOutcome> {
  const stopAt = performance.now() + LONGEST_LOOK_MS;
  const walk = await requireWalk(desk, uri);
  const wanted = steps ?? walk.steps.map(({ id }) => id);
  for (const step of wanted) {
    requireStep(walk, step);
  }
  const looks: LooksAtWalk["looks"][number][] = [];
  for (const step of wanted) {
    if (performance.now() > stopAt) {
      break;
    }
    looks.push(await lookAtStep(desk, uri, step, takePicture));
  }
  return { looksAtWalk: { looks, notLookedAt: wanted.slice(looks.length) } };
}
