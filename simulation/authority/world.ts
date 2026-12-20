import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthorityService, type AuthorityEvent } from "@irudd-text/authority";
import { createSelection, HUMAN_ACTOR_ID, type DocumentUri } from "@irudd-text/core";
import { describeFailure, quote, requireRule } from "../engine/rules.ts";
import { startSimulatedClock, type SimulatedClock } from "../fakes/simulated-clock.ts";
import {
  checkUserDiskSyncRules,
  createFileModel,
  expectationForAgentEdit,
  expectationForHistoryAction,
  expectedTextAfterHumanEdit,
  followCommit,
  mustBeDirty,
  mustShowConflict,
  recordClosed,
  recordFileRead,
  recordKeptBuffer,
  recordOpened,
  recordReloaded,
  recordRestart,
  recordSaved,
  recordSaveRefused,
  saveMustRefuse,
  withUnixLineEndings,
  type BufferModel,
  type CommitContext,
  type FileModel,
} from "./model.ts";
import { AUTHORITY_WORLD_FILE_COUNT, buildAgentEdit, type AuthorityStep } from "./steps.ts";

const AGENT_ACTOR_ID = "agent-simulated";
const INITIAL_FILE_CONTENT = "a\nb\n";

interface EditBase {
  readonly baseRev: number;
  readonly baseText: string;
  readonly from: number;
  readonly to: number;
}
type StepOf<Kind extends AuthorityStep["kind"]> = Extract<AuthorityStep, { readonly kind: Kind }>;

class AuthorityWorld {
  private authority: AuthorityService;
  private nextClientEditNumber = 1;
  private commitContext: CommitContext;
  private failureInsideEvent: unknown;
  private readonly openedContentByUri = new Map<
    DocumentUri,
    { readonly loadId: string; readonly rev: number; readonly content: string }
  >();

  private readonly root: string;
  private readonly files: readonly FileModel[];
  private readonly clock: SimulatedClock;

  private constructor(root: string, files: readonly FileModel[], clock: SimulatedClock) {
    this.root = root;
    this.files = files;
    this.clock = clock;
    this.authority = this.startAuthority();
  }

  static async create(clock: SimulatedClock): Promise<AuthorityWorld> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-simulation-"));
    const files: FileModel[] = [];
    for (let index = 0; index < AUTHORITY_WORLD_FILE_COUNT; index++) {
      const filePath = path.join(root, `file-${index}.txt`);
      await fs.writeFile(filePath, INITIAL_FILE_CONTENT, "utf8");
      files.push(createFileModel(filePath));
    }
    const world = new AuthorityWorld(root, files, clock);
    await world.open(files[0]!);
    return world;
  }

  async dispose(): Promise<void> {
    this.authority.close();
    await fs.rm(this.root, { recursive: true, force: true }).catch(() => undefined);
  }

  async perform(step: AuthorityStep): Promise<void> {
    this.clock.advance(step.clockAdvanceMs);
    await this.dispatch(step);
    if (this.failureInsideEvent !== undefined) {
      throw this.failureInsideEvent;
    }
  }

  checkRulesThatAlwaysHold(): void {
    const openUris = this.files.flatMap((file) => (file.buffer ? [file.buffer.uri] : [])).sort();
    const reportedUris = this.authority
      .getEditorState()
      .buffers.map((buffer) => buffer.uri)
      .sort();
    requireRule(
      JSON.stringify(openUris) === JSON.stringify(reportedUris),
      () => `Open buffers should be ${quote(openUris.join())}, got ${quote(reportedUris.join())}.`,
    );

    for (const file of this.files) {
      if (file.buffer) {
        this.checkOpenBuffer(file, file.buffer);
      }
    }
  }

  private checkOpenBuffer(file: FileModel, model: BufferModel): void {
    const snapshot = this.snapshotOf(model);
    const { summary, content, selection } = snapshot;
    requireRule(
      content === model.text,
      () =>
        `The announced commits add up to ${quote(model.text)} but the buffer holds ${quote(content)}.`,
    );
    requireRule(
      summary.rev === model.rev && summary.loadId === model.loadId,
      () =>
        `The buffer is at load ${summary.loadId} rev ${summary.rev}; the announced commits say load ${model.loadId} rev ${model.rev}.`,
    );
    requireRule(
      Math.max(selection.anchor, selection.head) <= content.length &&
        Math.min(selection.anchor, selection.head) >= 0,
      () => `The human selection ${JSON.stringify(selection)} is outside ${quote(content)}.`,
    );
    const shouldBeDirty = mustBeDirty(file, content);
    requireRule(
      summary.dirty === shouldBeDirty,
      () =>
        `dirty should be ${shouldBeDirty}: the buffer holds ${quote(content)} and the text the authority last read from or wrote to the file, or the human accepted, is ${quote(file.savedText)}. Got dirty=${summary.dirty}.`,
    );
    const shouldHaveConflict = mustShowConflict(file);
    requireRule(
      summary.hasDiskConflict === shouldHaveConflict,
      () =>
        `The conflict flag should be ${shouldHaveConflict} (file text that raised it: ${quote(file.fileTextThatRaisedConflict)}), got ${summary.hasDiskConflict}.`,
    );
  }

  private startAuthority(): AuthorityService {
    const authority = new AuthorityService({
      stateDir: path.join(this.root, "state"),
      enableDiskWatcher: false,
    });
    authority.subscribe((event) => {
      try {
        this.followEvent(event);
      } catch (error) {
        this.failureInsideEvent ??= error;
      }
    });
    return authority;
  }

  private followEvent(event: AuthorityEvent): void {
    if (event.kind === "buffer_opened") {
      this.openedContentByUri.set(event.buffer.uri, {
        loadId: event.buffer.loadId,
        rev: event.buffer.rev,
        content: event.content,
      });
      return;
    }
    if (event.kind !== "buffer_committed") {
      return;
    }
    const model = this.files.find((file) => file.buffer?.uri === event.uri)?.buffer;
    requireRule(
      model !== undefined,
      () => `A commit was announced for ${event.uri}, which is not open.`,
    );
    followCommit(model, event, this.commitContext);
  }

  private snapshotOf(model: BufferModel) {
    const snapshot = this.authority.getBufferSnapshot(model.uri);
    requireRule(snapshot !== undefined, () => `${model.uri} should be open but is not.`);
    return snapshot;
  }

  private async readDisk(file: FileModel): Promise<string> {
    return fs.readFile(file.path, "utf8");
  }

  private async dispatch(step: AuthorityStep): Promise<void> {
    if (step.kind === "restart") {
      this.restart();
      return;
    }
    const file = this.files[step.file]!;
    if (step.kind === "open") {
      await this.open(file);
      return;
    }
    if (step.kind === "externalWrite") {
      await fs.writeFile(file.path, step.content, "utf8");
      return;
    }
    const model = file.buffer;
    if (!model) {
      return;
    }
    switch (step.kind) {
      case "close":
        this.authority.closeBuffer(model.uri);
        recordClosed(file, model);
        return;
      case "humanEdit":
        this.humanEdit(model, step);
        return;
      case "agentEdit":
        this.agentEdit(file, model, step);
        return;
      case "undo":
      case "redo":
        this.undoOrRedo(model, step);
        return;
      case "save":
        await this.save(file, model, step);
        return;
      case "syncFromDisk":
        await this.syncFromDisk(file, model);
        return;
      case "resolveConflict":
        await this.resolveConflict(file, model, step);
        return;
    }
  }

  private restart(): void {
    for (const file of this.files) {
      recordRestart(file);
    }
    this.authority.close();
    this.authority = this.startAuthority();
  }

  private async open(file: FileModel): Promise<void> {
    const disk = withUnixLineEndings(await this.readDisk(file));
    const result = await this.authority.openFile(file.path, { activate: false });
    if (file.buffer) {
      requireRule(
        result.loadId === file.buffer.loadId,
        () => "Opening a file that is already open must not load it again.",
      );
      return;
    }
    const opened = this.openedContentByUri.get(result.uri);
    requireRule(
      opened !== undefined && opened.loadId === result.loadId,
      () => `Opening ${result.uri} did not announce the buffer.`,
    );
    const savedTextBefore = file.savedText;
    const recoveredBefore = file.unsavedTextKeptForRecovery;
    recordOpened(
      file,
      {
        uri: result.uri,
        loadId: result.loadId,
        rev: opened.rev,
        content: opened.content,
        recoveredFromStore: result.recoveredFromStore === true,
      },
      disk,
    );
    if (recoveredBefore !== undefined && file.buffer) {
      const snapshot = this.snapshotOf(file.buffer);
      checkUserDiskSyncRules({
        textBefore: recoveredBefore,
        savedTextBefore,
        diskText: disk,
        textAfter: snapshot.content,
        dirtyAfter: snapshot.summary.dirty,
        hasConflictAfter: snapshot.summary.hasDiskConflict,
      });
    }
  }

  private baseOf(
    model: BufferModel,
    edit: {
      readonly revisionsBehind: number;
      readonly positionFraction: number;
      readonly deleteLength: number;
    },
  ): EditBase {
    let baseRev = model.rev;
    for (let behind = edit.revisionsBehind; behind > 0; behind--) {
      if (model.textAtRevision.has(model.rev - behind)) {
        baseRev = model.rev - behind;
        break;
      }
    }
    const baseText = model.textAtRevision.get(baseRev)!;
    const from = Math.min(
      baseText.length,
      Math.floor(edit.positionFraction * (baseText.length + 1)),
    );
    const to = Math.min(baseText.length, from + edit.deleteLength);
    return { baseRev, baseText, from, to };
  }

  private humanEdit(model: BufferModel, step: StepOf<"humanEdit">): void {
    const caret = this.snapshotOf(model).selection.head;
    const { baseRev, from, to }: EditBase = step.atCaret
      ? { baseRev: model.rev, baseText: model.text, from: caret, to: caret }
      : this.baseOf(model, step);
    if (from === to && step.insert === "") {
      return;
    }
    const madeAgainstCurrentText = baseRev === model.rev;
    const expectedText = expectedTextAfterHumanEdit(model, baseRev, {
      from,
      to,
      insert: step.insert,
    });
    const caretAfter = from + step.insert.length;
    this.commitContext = { kind: "edit", groupable: step.groupable, timestampMs: Date.now() };
    let outcome;
    try {
      outcome = this.authority.applyRawChanges({
        uri: model.uri,
        actorId: HUMAN_ACTOR_ID,
        baseRev,
        changes: [{ from, to, insert: step.insert }],
        clientEditId: `simulated-${this.nextClientEditNumber++}`,
        selectionAfter: madeAgainstCurrentText
          ? createSelection(caretAfter, caretAfter)
          : undefined,
        groupable: step.groupable,
      });
    } finally {
      this.commitContext = undefined;
    }
    requireRule(
      outcome.applied,
      () => `Human typing against rev ${baseRev} was refused: ${outcome.error}`,
    );
    this.requireTextAfterEdit(model, "Human typing", expectedText);
  }

  private requireTextAfterEdit(model: BufferModel, editName: string, expectedText: string): void {
    const content = this.snapshotOf(model).content;
    requireRule(
      content === expectedText,
      () => `${editName} should have produced ${quote(expectedText)}, got ${quote(content)}.`,
    );
  }

  private agentEdit(file: FileModel, model: BufferModel, step: StepOf<"agentEdit">): void {
    const { baseRev, baseText, from, to } = this.baseOf(model, step);
    const { edit, editedText } = buildAgentEdit(baseText, from, to, step);
    if (editedText === baseText) {
      return;
    }
    const staleLoadId = step.useStaleLoadId ? file.earlierLoadIds.at(-1) : undefined;
    const expectation =
      staleLoadId === undefined ? expectationForAgentEdit(model, baseRev, edit) : undefined;
    this.commitContext = { kind: "edit", groupable: false, timestampMs: Date.now() };
    let outcome;
    try {
      outcome = this.authority.editBuffer({
        uri: model.uri,
        actorId: AGENT_ACTOR_ID,
        loadId: staleLoadId ?? model.loadId,
        baseRev,
        edits: [edit],
      });
    } finally {
      this.commitContext = undefined;
    }
    if (staleLoadId !== undefined) {
      requireRule(
        !outcome.applied && outcome.reloaded === true,
        () => `An agent edit made against the earlier load ${staleLoadId} was accepted.`,
      );
      return;
    }
    if (expectation!.mustConflict) {
      requireRule(
        !outcome.applied && outcome.conflict,
        () =>
          `An overlapping agent edit against rev ${baseRev} (current ${model.rev}) had to conflict, got ${JSON.stringify(outcome)}.`,
      );
      return;
    }
    requireRule(
      outcome.applied,
      () =>
        `A non-overlapping agent edit against rev ${baseRev} (current ${model.rev}) was refused: ${outcome.error}`,
    );
    this.requireTextAfterEdit(model, "The agent edit", expectation!.expectedText!);
  }

  private undoOrRedo(model: BufferModel, step: StepOf<"undo" | "redo">): void {
    const actorId = step.actor === "human" ? HUMAN_ACTOR_ID : AGENT_ACTOR_ID;
    const expectation = expectationForHistoryAction(model, actorId, step.kind);
    this.commitContext = { kind: "history", actorId, direction: step.kind };
    const revBefore = model.rev;
    let applied: boolean;
    try {
      applied =
        step.kind === "undo"
          ? this.authority.undo(model.uri, actorId).applied
          : this.authority.redo(model.uri, actorId).applied;
    } finally {
      this.commitContext = undefined;
    }
    requireRule(
      !expectation.mustApply || (applied && model.rev === revBefore + 1),
      () => `${actorId} pressed ${step.kind} with an entry to apply and nothing happened.`,
    );
    requireRule(
      !expectation.mustNotApply || !applied,
      () => `${actorId} pressed ${step.kind} with nothing on that stack and something changed.`,
    );
    if (applied && expectation.textOnceApplied !== undefined) {
      const content = this.snapshotOf(model).content;
      requireRule(
        content === expectation.textOnceApplied,
        () =>
          `${actorId}'s ${step.kind} should bring back ${quote(expectation.textOnceApplied)}, got ${quote(content)}.`,
      );
    }
  }

  private async save(file: FileModel, model: BufferModel, step: StepOf<"save">): Promise<void> {
    const textBefore = model.text;
    const rawDiskBefore = await this.readDisk(file);
    const diskBefore = withUnixLineEndings(rawDiskBefore);
    const mustRefuse = saveMustRefuse(file, diskBefore, step.force);

    const result = await this.authority.saveBuffer(model.uri, { force: step.force });
    const rawDiskAfter = await this.readDisk(file);

    if (mustRefuse) {
      requireRule(
        !result.saved && result.conflict && rawDiskAfter === rawDiskBefore,
        () =>
          `Save had to refuse because the file changed to ${quote(rawDiskBefore)} behind the editor. Result ${JSON.stringify(result)}, file now ${quote(rawDiskAfter)}.`,
      );
      recordSaveRefused(file, diskBefore);
      return;
    }
    requireRule(
      result.saved && withUnixLineEndings(rawDiskAfter) === textBefore,
      () =>
        `Save had to write ${quote(textBefore)}. Result ${JSON.stringify(result)}, file now ${quote(rawDiskAfter)}.`,
    );
    recordSaved(file, textBefore);
  }

  private async syncFromDisk(file: FileModel, model: BufferModel): Promise<void> {
    const textBefore = model.text;
    const savedTextBefore = file.savedText;
    const disk = withUnixLineEndings(await this.readDisk(file));
    const expectedText = recordFileRead(file, textBefore, disk);

    await this.authority.syncFileFromDisk(model.uri);
    const snapshot = this.snapshotOf(model);
    const content = snapshot.content;
    requireRule(content === expectedText, () =>
      expectedText === textBefore
        ? `A file change to ${quote(disk)} replaced the buffer text ${quote(textBefore)} with ${quote(content)}.`
        : `A saved buffer must follow the file to ${quote(disk)}, got ${quote(content)}.`,
    );
    checkUserDiskSyncRules({
      textBefore,
      savedTextBefore,
      diskText: disk,
      textAfter: content,
      dirtyAfter: snapshot.summary.dirty,
      hasConflictAfter: snapshot.summary.hasDiskConflict,
    });
  }

  private async resolveConflict(
    file: FileModel,
    model: BufferModel,
    step: StepOf<"resolveConflict">,
  ): Promise<void> {
    const textBefore = model.text;
    const disk = withUnixLineEndings(await this.readDisk(file));
    await this.authority.resolveDiskConflict(model.uri, step.resolution);
    const content = this.snapshotOf(model).content;

    if (step.resolution === "keep_buffer") {
      requireRule(
        content === textBefore,
        () => `Keeping the buffer must leave ${quote(textBefore)} in place, got ${quote(content)}.`,
      );
      recordKeptBuffer(file);
      return;
    }
    requireRule(
      content === disk,
      () => `Reloading from disk must show ${quote(disk)}, got ${quote(content)}.`,
    );
    recordReloaded(file, disk);
  }
}

export async function runAuthorityScenario(
  steps: readonly AuthorityStep[],
): Promise<string | undefined> {
  const clock = startSimulatedClock();
  const world = await AuthorityWorld.create(clock);
  try {
    for (const [index, step] of steps.entries()) {
      try {
        await world.perform(step);
        world.checkRulesThatAlwaysHold();
      } catch (error) {
        return `After step ${index + 1} (${JSON.stringify(step)}):\n${describeFailure(error)}`;
      }
    }
    return undefined;
  } finally {
    await world.dispose();
    clock.stop();
  }
}
