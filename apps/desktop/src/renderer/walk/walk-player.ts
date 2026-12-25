import type { Mark, SavedWalk } from "@irudd-text/authority";
import { uriAfterMove, type DocumentUri, type FileMove, type Text } from "@irudd-text/core";
import type { DeskWindow } from "../app/desk-window.ts";
import { fileNameOf, isWalk } from "../shared/file-names.ts";
import { Store } from "../shared/store.ts";
import type { Arrangement } from "../sheets/arrangement.ts";
import { findCode, type FoundCode } from "./find-code.ts";
import {
  readWalk,
  type PlaceInCode,
  type Walk,
  type WalkOrProblems,
  type WalkStep,
  type WalkValues,
} from "./walk.ts";

const LINES_ABOVE_CODE = 5;
const LONGEST_VALUES = 4_000;

export interface PlayedWalk {
  readonly stepId: string | undefined;
  readonly index: number;
  readonly showsSmall: boolean;
  readonly watched: readonly string[];
  readonly lookingAt?: PlaceInCode | undefined;
  readonly cameFrom?: WalkBefore | undefined;
}

export interface WalkBefore {
  readonly uri: DocumentUri;
  readonly title: string;
  readonly played: PlayedWalk;
}

export interface StepNow {
  readonly walk: Walk;
  readonly step: WalkStep;
  readonly index: number;
}

export interface LightOnCode extends FoundCode {
  readonly values: WalkValues;
}

const NOT_STARTED: PlayedWalk = {
  stepId: undefined,
  index: 0,
  showsSmall: false,
  watched: [],
};

export function walkIn({
  shown,
  activeUri,
}: Pick<Arrangement, "shown" | "activeUri">): DocumentUri | undefined {
  return activeUri !== undefined && shown.includes(activeUri) && isWalk(activeUri)
    ? activeUri
    : shown.find(isWalk);
}

function withoutBrokenPercent(path: string): string {
  return path.replace(/[%?#]/g, encodeURIComponent);
}

export class WalkPlayer {
  readonly played = new Store<ReadonlyMap<DocumentUri, PlayedWalk>>(new Map());
  private readonly desk: DeskWindow;
  private readonly read = new WeakMap<Text, WalkOrProblems>();
  private readonly found = new WeakMap<Text, WeakMap<PlaceInCode, FoundCode>>();
  private lastAsked = 0;

  constructor(desk: DeskWindow) {
    this.desk = desk;
  }

  readingOf(uri: DocumentUri): WalkOrProblems | undefined {
    const text = this.desk.surfaces.at(uri)?.grid().text;
    if (!text) {
      return undefined;
    }
    const known = this.read.get(text);
    if (known) {
      return known;
    }
    const reading = readWalk(text.toString());
    this.read.set(text, reading);
    return reading;
  }

  playOf(uri: DocumentUri): PlayedWalk {
    return this.played.get().get(uri) ?? NOT_STARTED;
  }

  now(uri: DocumentUri): StepNow | undefined {
    const walk = this.readingOf(uri)?.walk;
    if (!walk) {
      return undefined;
    }
    const { stepId, index: lastIndex, showsSmall } = this.playOf(uri);
    const found = walk.steps.findIndex((step) => step.id === stepId);
    const nearest = walk.steps
      .slice(0, lastIndex + 1)
      .findLastIndex((step) => showsSmall || !step.isSmall);
    const index = found < 0 ? Math.max(0, nearest) : found;
    const step = walk.steps[index];
    return step && { walk, step, index };
  }

  shownWalk(): DocumentUri | undefined {
    const uri = this.desk.stage.isStashOpen ? undefined : walkIn(this.desk.arrangement.get());
    return uri !== undefined && this.now(uri) ? uri : undefined;
  }

  restore(uri: DocumentUri, { step, everyStep, watched }: SavedWalk): void {
    this.change(uri, { stepId: step, showsSmall: everyStep, watched });
  }

  toSave(uri: DocumentUri): SavedWalk | undefined {
    if (!this.played.get().has(uri)) {
      return undefined;
    }
    const { stepId, showsSmall, watched } = this.playOf(uri);
    const step = this.now(uri)?.step.id ?? stepId;
    return { ...(step === undefined ? {} : { step }), everyStep: showsSmall, watched };
  }

  forget(uri: DocumentUri): void {
    if (this.played.get().has(uri)) {
      this.played.set(new Map([...this.played.get()].filter(([other]) => other !== uri)));
    }
  }

  entryMoved(move: FileMove): void {
    this.played.set(
      new Map(
        [...this.played.get()].map(([uri, { cameFrom, ...played }]) => [
          uriAfterMove(uri, move),
          {
            ...played,
            ...(cameFrom && {
              cameFrom: { ...cameFrom, uri: uriAfterMove(cameFrom.uri, move) },
            }),
          },
        ]),
      ),
    );
  }

  go(uri: DocumentUri, stepId: string): void {
    const steps = this.now(uri)?.walk.steps ?? [];
    const index = steps.findIndex(({ id }) => id === stepId);
    this.change(uri, {
      stepId,
      index: Math.max(0, index),
      lookingAt: undefined,
      ...(steps[index]?.isSmall ? { showsSmall: true } : {}),
    });
    this.desk.panes.moved();
  }

  lookAt(uri: DocumentUri, lookingAt: PlaceInCode | undefined): void {
    const target = lookingAt && this.codeUriOf(uri, lookingAt.file);
    if (target && isWalk(target)) {
      this.openWalk(uri, target);
      return;
    }
    this.change(uri, { lookingAt });
    if (this.codeOf(uri)) {
      this.desk.stage.leaveCloseUp();
    }
    void this.showCode(uri);
  }

  openWalk(from: DocumentUri, target: DocumentUri): void {
    const now = this.now(from);
    this.change(target, {
      cameFrom: now && { uri: from, title: now.walk.title, played: this.playOf(from) },
    });
    void this.desk.openUri(target);
  }

  goBack(uri: DocumentUri): void {
    const { cameFrom } = this.playOf(uri);
    if (cameFrom) {
      this.change(cameFrom.uri, cameFrom.played);
      void this.desk.openUri(cameFrom.uri);
    }
  }

  codeOf(uri: DocumentUri): PlaceInCode | undefined {
    return this.playOf(uri).lookingAt ?? this.now(uri)?.step.code;
  }

  move(uri: DocumentUri, way: 1 | -1): void {
    const next = this.neighbour(uri, way);
    if (next) {
      this.go(uri, next.id);
    }
  }

  neighbour(uri: DocumentUri, way: 1 | -1): WalkStep | undefined {
    const now = this.now(uri);
    if (!now) {
      return undefined;
    }
    const { showsSmall } = this.playOf(uri);
    const others =
      way === 1 ? now.walk.steps.slice(now.index + 1) : now.walk.steps.slice(0, now.index);
    const isStop = (step: WalkStep): boolean => showsSmall || !step.isSmall;
    return way === 1 ? others.find(isStop) : others.findLast(isStop);
  }

  showSmall(uri: DocumentUri, showsSmall: boolean): void {
    const now = this.now(uri);
    this.change(uri, { showsSmall });
    if (!showsSmall && now?.step.isSmall) {
      this.move(uri, -1);
    }
  }

  watch(uri: DocumentUri, expression: string): void {
    const { watched } = this.playOf(uri);
    const wanted = expression.trim();
    if (wanted !== "" && !watched.includes(wanted)) {
      this.change(uri, { watched: [...watched, wanted] });
    }
  }

  stopWatching(uri: DocumentUri, expression: string): void {
    const { watched } = this.playOf(uri);
    this.change(uri, { watched: watched.filter((other) => other !== expression) });
  }

  codeUriOf(uri: DocumentUri, file: string): DocumentUri {
    const root = this.readingOf(uri)?.walk?.root ?? ".";
    const folder = new URL(`${withoutBrokenPercent(root)}/`, uri);
    return new URL(`./${withoutBrokenPercent(file)}`, folder).href as DocumentUri;
  }

  lightOn(codeUri: DocumentUri): LightOnCode | undefined {
    const walkUri = this.shownWalk();
    const code = walkUri && this.codeOf(walkUri);
    const text = this.desk.surfaces.at(codeUri)?.grid().text;
    if (!walkUri || !code || !text || this.codeUriOf(walkUri, code.file) !== codeUri) {
      return undefined;
    }
    const isOfStep = this.playOf(walkUri).lookingAt === undefined;
    const values = isOfStep ? (this.now(walkUri)?.step.values ?? {}) : {};
    return { ...this.findIn(text, code), values };
  }

  private findIn(text: Text, code: PlaceInCode): FoundCode {
    const inText = this.found.get(text) ?? new WeakMap<PlaceInCode, FoundCode>();
    const found = inText.get(code) ?? findCode(text, code);
    this.found.set(text, inText.set(code, found));
    return found;
  }

  async showCode(uri: DocumentUri): Promise<void> {
    const code = this.codeOf(uri);
    const asked = ++this.lastAsked;
    if (this.desk.stage.isStashOpen || !this.desk.arrangement.get().shown.includes(uri)) {
      return;
    }
    if (!code) {
      if (this.now(uri)?.step.isAlone) {
        this.desk.fillWindow(uri);
      }
      return;
    }
    const codeUri = this.codeUriOf(uri, code.file);
    const isStillWanted = (): boolean => asked === this.lastAsked;
    const isShown = await this.desk.showBesideWalk(uri, codeUri, isStillWanted);
    if (isShown && isStillWanted()) {
      requestAnimationFrame(() => isStillWanted() && this.scrollToCode(codeUri));
    }
  }

  scrollToCode(codeUri: DocumentUri): void {
    const light = this.lightOn(codeUri);
    const host = this.desk.surfaces.at(codeUri)?.host;
    const grid = this.desk.surfaces.at(codeUri)?.grid();
    if (!light || !host || !grid) {
      return;
    }
    const focus = light.now ?? light.line;
    const isTall = (light.endLine - light.line + 3) * grid.lineHeight > host.clientHeight;
    const first = isTall ? focus : light.line;
    const room = Math.max(
      LINES_ABOVE_CODE * grid.lineHeight,
      isTall
        ? host.clientHeight * 0.36
        : (host.clientHeight - (light.endLine - light.line + 1) * grid.lineHeight) * 0.36,
    );
    const top = Math.max(0, (first - 1) * grid.lineHeight - room);
    const isNear = Math.abs(host.scrollTop - top) < host.clientHeight * 3;
    const isCalm = this.desk.state.get().settings.calmMotion;
    host.scrollTo({ top, behavior: isNear && !isCalm ? "smooth" : "instant" });
  }

  aboutNow(marks: readonly Mark[]): string | undefined {
    const uri = this.shownWalk();
    const now = uri && this.now(uri);
    if (!uri || !now) {
      return undefined;
    }
    const { step, index, walk } = now;
    const { code } = step;
    const { recorded } = walk;
    const { watched } = this.playOf(uri);
    const values = JSON.stringify(step.values);
    const elsewhere = marks.filter(
      (mark) => mark.uri === uri && mark.elementPath !== undefined && mark.elementPath !== step.id,
    );
    return [
      `The user is in the walk "${walk.title}" (${uri}), at step ${index + 1} of ${walk.steps.length}, id "${step.id}": "${step.title}".`,
      code && `It shows ${code.file}:${code.now ?? code.line}.`,
      values !== "{}" && `The values shown: ${values.slice(0, LONGEST_VALUES)}`,
      watched.length > 0 && `The user watches ${watched.join(", ")}.`,
      recorded && `Recorded with ${recorded.script}, at commit ${recorded.commit ?? "unknown"}.`,
      ...elsewhere.map(
        ({ number, elementPath }) =>
          `Mark ${number} was drawn at another step, id "${elementPath}", which the picture does not show.`,
      ),
    ]
      .filter(Boolean)
      .join(" ");
  }

  askToRecord(uri: DocumentUri, expression: string): void {
    void this.desk.glass.ask(
      `Record "${expression}" at each step of ${fileNameOf(uri)} where it exists, and add it to the values there.`,
    );
  }

  private change(uri: DocumentUri, change: Partial<PlayedWalk>): void {
    this.played.set(new Map(this.played.get()).set(uri, { ...this.playOf(uri), ...change }));
  }
}
