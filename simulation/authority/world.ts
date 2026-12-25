import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthorityService, type AuthorityEvent } from "@irudd-text/authority";
import { createSelection, HUMAN_ACTOR_ID } from "@irudd-text/core";
import { describeFailure, quote, requireRule } from "../engine/rules.ts";
import { startSimulatedClock, type SimulatedClock } from "../fakes/simulated-clock.ts";
import {
  createFileModel,
  expectationForAgentEdit,
  expectationForHistoryAction,
  expectationForHumanEdit,
  followCommit,
  mustBeDirty,
  mustShowConflict,
  recordClosed,
  recordKeptBuffer,
  recordOpened,
  recordReloaded,
  recordRestart,
  recordSaved,
  recordSaveRefused,
  saveMustRefuse,
  textAtRevisionOf,
  verifyFileReadAndRecord,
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

interface DiskSnapshot {
  readonly rawBytes: Buffer;
  readonly text: string;
  readonly readOnly: boolean;
}

function decodeDiskBytes(rawBytes: Buffer): DiskSnapshot {
  const hasNul = rawBytes.includes(0);
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawBytes);
    const withoutBom = decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded;
    return { rawBytes, text: withUnixLineEndings(withoutBom), readOnly: hasNul };
  } catch {
    const decoded = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(rawBytes);
    const withoutBom = decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded;
    return { rawBytes, text: withUnixLineEndings(withoutBom), readOnly: true };
  }
}

type StepOf<Kind extends AuthorityStep["kind"]> = Extract<AuthorityStep, { readonly kind: Kind }>;

class AuthorityWorld {
  private authority: AuthorityService;
  private nextClientEditNumber = 1;
  private elapsedMs = 0;
  private commitContext: CommitContext | undefined;
  private failureInsideEvent: unknown;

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
    await this.authority.close();
    await fs.rm(this.root, { recursive: true, force: true }).catch(() => undefined);
  }

  async perform(step: AuthorityStep): Promise<void> {
    this.clock.advance(step.clockAdvanceMs);
    this.elapsedMs += step.clockAdvanceMs;
    await this.dispatch(step);
    this.rethrowEventFailureIfAny();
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
    const { summary, content, selection, diskConflictContent } = snapshot;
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
    requireRule(
      diskConflictContent === file.fileTextThatRaisedConflict,
      () =>
        `The reported conflict disk text should be ${quote(file.fileTextThatRaisedConflict)}, got ${quote(diskConflictContent)}.`,
    );
    requireRule(
      summary.readOnly === model.readOnly && model.announcedReadOnly === model.readOnly,
      () =>
        `readOnly should be ${model.readOnly}, got snapshot=${summary.readOnly} announced=${model.announcedReadOnly}.`,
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
    if (event.kind === "buffer_status_changed") {
      const model = this.files.find((file) => file.buffer?.uri === event.uri)?.buffer;
      if (model) {
        model.announcedReadOnly = event.readOnly;
      }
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
    const context = this.commitContext ?? {
      kind: "edit",
      groupable: false,
      recordUndo: false,
      timestampMs: this.elapsedMs,
    };
    followCommit(model, event, context);
  }

  private rethrowEventFailureIfAny(): void {
    if (this.failureInsideEvent !== undefined) {
      throw this.failureInsideEvent;
    }
  }

  private withCommitContext<Result>(context: CommitContext, action: () => Result): Result {
    this.commitContext = context;
    let result: Result;
    try {
      result = action();
    } finally {
      this.commitContext = undefined;
    }
    this.rethrowEventFailureIfAny();
    return result;
  }

  private async withAsyncCommitContext<Result>(
    context: CommitContext,
    action: () => Promise<Result>,
  ): Promise<Result> {
    this.commitContext = context;
    let result: Result;
    try {
      result = await action();
    } finally {
      this.commitContext = undefined;
    }
    this.rethrowEventFailureIfAny();
    return result;
  }

  private snapshotOf(model: BufferModel) {
    const snapshot = this.authority.getBufferSnapshot(model.uri);
    requireRule(snapshot !== undefined, () => `${model.uri} should be open but is not.`);
    return snapshot;
  }

  private async readDisk(file: FileModel): Promise<DiskSnapshot> {
    return decodeDiskBytes(await fs.readFile(file.path));
  }

  private async dispatch(step: AuthorityStep): Promise<void> {
    if (step.kind === "restart") {
      await this.restart();
      return;
    }
    const file = this.files[step.file]!;
    if (step.kind === "open") {
      await this.open(file);
      return;
    }
    if (step.kind === "externalWrite") {
      const data = typeof step.content === "string" ? step.content : Buffer.from(step.content);
      await fs.writeFile(file.path, data);
      return;
    }
    const model = file.buffer;
    if (!model) {
      return;
    }
    switch (step.kind) {
      case "close":
        this.authority.closeBuffer(model.uri);
        requireRule(
          this.authority.getBufferSnapshot(model.uri) === undefined,
          () => `Closing ${model.uri} left a buffer snapshot behind.`,
        );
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

  private async restart(): Promise<void> {
    for (const file of this.files) {
      recordRestart(file);
    }
    await this.authority.close();
    this.authority = this.startAuthority();
  }

  private async open(file: FileModel): Promise<void> {
    const disk = await this.readDisk(file);
    const result = await this.authority.openFile(file.path, { activate: false });
    if (file.buffer) {
      requireRule(
        result.loadId === file.buffer.loadId,
        () => "Opening a file that is already open must not load it again.",
      );
      return;
    }
    const opened = this.authority.getBufferSnapshot(result.uri);
    requireRule(
      opened !== undefined && opened.summary.loadId === result.loadId,
      () => `${result.uri} was opened but is not among the open files.`,
    );
    recordOpened(
      file,
      {
        uri: result.uri,
        loadId: result.loadId,
        rev: opened.summary.rev,
        content: opened.content,
        dirty: opened.summary.dirty,
        hasDiskConflict: opened.summary.hasDiskConflict,
        readOnly: opened.summary.readOnly,
        recoveredFromStore: result.recoveredFromStore === true,
      },
      disk.text,
      disk.readOnly,
    );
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
      if (model.tokensAtRevision.has(model.rev - behind)) {
        baseRev = model.rev - behind;
        break;
      }
    }
    const baseText = textAtRevisionOf(model, baseRev)!;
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
    const revBefore = model.rev;
    const textBefore = model.text;
    const madeAgainstCurrentText = baseRev === revBefore;
    const expected = expectationForHumanEdit(model, { baseRev, from, to, insert: step.insert });
    const caretAfter = from + step.insert.length;
    const outcome = this.withCommitContext(
      { kind: "edit", groupable: step.groupable, recordUndo: true, timestampMs: this.elapsedMs },
      () =>
        this.authority.applyRawChanges({
          uri: model.uri,
          actorId: HUMAN_ACTOR_ID,
          baseRev,
          changes: [{ from, to, insert: step.insert }],
          clientEditId: `simulated-${this.nextClientEditNumber++}`,
          selectionAfter: madeAgainstCurrentText
            ? createSelection(caretAfter, caretAfter)
            : undefined,
          groupable: step.groupable,
        }),
    );
    if (model.readOnly) {
      requireRule(!outcome.applied, () => "Human typing on a read-only buffer was accepted.");
      this.requireUnchanged(model, "Refused human typing", textBefore, revBefore);
      return;
    }
    requireRule(
      outcome.applied && outcome.rebased === !madeAgainstCurrentText && model.rev === revBefore + 1,
      () =>
        `Human typing against rev ${baseRev} was refused or misreported rebase: ${JSON.stringify(outcome)}`,
    );
    this.requireTextAfterEdit(
      model,
      madeAgainstCurrentText
        ? "Human typing"
        : `Human typing against older rev ${baseRev} (current ${revBefore})`,
      expected.expectedText,
    );
  }

  private requireTextAfterEdit(model: BufferModel, editName: string, expectedText: string): void {
    const content = this.snapshotOf(model).content;
    requireRule(
      content === expectedText,
      () => `${editName} should have produced ${quote(expectedText)}, got ${quote(content)}.`,
    );
  }

  private requireUnchanged(
    model: BufferModel,
    actionName: string,
    textBefore: string,
    revBefore: number,
  ): void {
    const snapshot = this.snapshotOf(model);
    requireRule(
      snapshot.content === textBefore && snapshot.summary.rev === revBefore,
      () =>
        `${actionName} should have left rev ${revBefore} text ${quote(textBefore)} unchanged, got rev ${snapshot.summary.rev} text ${quote(snapshot.content)}.`,
    );
  }

  private agentEdit(file: FileModel, model: BufferModel, step: StepOf<"agentEdit">): void {
    const { baseRev, baseText, from, to } = this.baseOf(model, step);
    const { edit, editedText } = buildAgentEdit(baseText, from, to, step);
    if (editedText === baseText) {
      return;
    }
    const revBefore = model.rev;
    const textBefore = model.text;
    const staleLoadId = step.useStaleLoadId ? file.earlierLoadIds.at(-1) : undefined;
    const expected = expectationForAgentEdit(model, { baseRev, edit });
    const outcome = this.withCommitContext(
      { kind: "edit", groupable: false, recordUndo: true, timestampMs: this.elapsedMs },
      () =>
        this.authority.editBuffer({
          uri: model.uri,
          actorId: AGENT_ACTOR_ID,
          loadId: staleLoadId ?? model.loadId,
          baseRev,
          edits: [edit],
        }),
    );
    if (staleLoadId !== undefined) {
      requireRule(
        !outcome.applied && outcome.reloaded === true,
        () => `An agent edit made against the earlier load ${staleLoadId} was accepted.`,
      );
      this.requireUnchanged(model, "Stale-load agent edit", textBefore, revBefore);
      return;
    }
    if (model.readOnly) {
      requireRule(!outcome.applied, () => "An agent edit on a read-only buffer was accepted.");
      this.requireUnchanged(model, "Refused read-only agent edit", textBefore, revBefore);
      return;
    }
    if (expected.mustConflict) {
      requireRule(
        !outcome.applied && outcome.conflict,
        () =>
          `An agent edit against rev ${baseRev} (current ${revBefore}) overlapped intervening changes and had to refuse with conflict, got ${JSON.stringify(outcome)}.`,
      );
      this.requireUnchanged(model, "Conflicting agent edit", textBefore, revBefore);
      return;
    }
    requireRule(
      outcome.applied &&
        !outcome.conflict &&
        outcome.rebased === baseRev < revBefore &&
        model.rev === revBefore + 1,
      () =>
        `An agent edit against rev ${baseRev} (current ${revBefore}) did not overlap intervening changes and had to apply, got ${JSON.stringify(outcome)}.`,
    );
    this.requireTextAfterEdit(
      model,
      baseRev === revBefore
        ? "The agent edit"
        : `The agent edit against older rev ${baseRev} (current ${revBefore})`,
      expected.expectedText,
    );
  }

  private undoOrRedo(model: BufferModel, step: StepOf<"undo" | "redo">): void {
    const actorId = step.actor === "human" ? HUMAN_ACTOR_ID : AGENT_ACTOR_ID;
    const expectation = expectationForHistoryAction(model, actorId, step.kind);
    const revBefore = model.rev;
    const textBefore = model.text;
    const applied = this.withCommitContext(
      { kind: step.kind, actorId, timestampMs: this.elapsedMs },
      () =>
        step.kind === "undo"
          ? this.authority.undo(model.uri, actorId).applied
          : this.authority.redo(model.uri, actorId).applied,
    );
    if (model.readOnly) {
      requireRule(
        !applied,
        () => `${actorId} ran ${step.kind} on a read-only buffer and it was accepted.`,
      );
      this.requireUnchanged(model, `Read-only ${step.kind}`, textBefore, revBefore);
      return;
    }
    if (!expectation.mustApply) {
      requireRule(
        !applied,
        () => `${actorId} ran ${step.kind} with an empty ${step.kind} stack and it applied.`,
      );
      this.requireUnchanged(model, `Empty-stack ${step.kind}`, textBefore, revBefore);
      return;
    }
    requireRule(
      applied && model.rev === revBefore + 1,
      () => `${actorId} ran ${step.kind} with history available and nothing happened.`,
    );
    this.requireTextAfterEdit(model, `${actorId} ${step.kind}`, expectation.expectedText!);
  }

  private async save(file: FileModel, model: BufferModel, step: StepOf<"save">): Promise<void> {
    const textBefore = model.text;
    const diskBefore = await this.readDisk(file);
    const mustRefuseForConflict =
      !model.readOnly && saveMustRefuse(file, diskBefore.text, step.force);

    const result = await this.authority.saveBuffer(model.uri, { force: step.force });
    const diskAfter = await this.readDisk(file);

    if (model.readOnly) {
      requireRule(
        !result.saved && !result.conflict && diskAfter.rawBytes.equals(diskBefore.rawBytes),
        () =>
          `Save on a read-only buffer had to refuse without conflict or modifying the file. Result ${JSON.stringify(result)}.`,
      );
      return;
    }
    if (mustRefuseForConflict) {
      requireRule(
        !result.saved && result.conflict && diskAfter.rawBytes.equals(diskBefore.rawBytes),
        () =>
          `Save had to refuse because the file changed to ${quote(diskBefore.text)} behind the editor. Result ${JSON.stringify(result)}, file now ${quote(diskAfter.text)}.`,
      );
      recordSaveRefused(file, diskBefore.text);
      return;
    }
    requireRule(
      result.saved && diskAfter.text === textBefore,
      () =>
        `Save had to write ${quote(textBefore)}. Result ${JSON.stringify(result)}, file now ${quote(diskAfter.text)}.`,
    );
    recordSaved(file, textBefore);
  }

  private async syncFromDisk(file: FileModel, model: BufferModel): Promise<void> {
    const textBefore = model.text;
    const readOnlyBefore = model.readOnly;
    const disk = await this.readDisk(file);

    await this.withAsyncCommitContext(
      { kind: "edit", groupable: false, recordUndo: false, timestampMs: this.elapsedMs },
      () => this.authority.syncFileFromDisk(model.uri),
    );
    const snapshot = this.snapshotOf(model);
    const expectation = verifyFileReadAndRecord(
      file,
      textBefore,
      readOnlyBefore,
      disk.text,
      disk.readOnly,
      {
        textAfter: snapshot.content,
        dirtyAfter: snapshot.summary.dirty,
        conflictAfter: snapshot.summary.hasDiskConflict,
        readOnlyAfter: snapshot.summary.readOnly,
      },
    );
    model.readOnly = expectation.expectedReadOnly;
  }

  private async resolveConflict(
    file: FileModel,
    model: BufferModel,
    step: StepOf<"resolveConflict">,
  ): Promise<void> {
    const textBefore = model.text;
    const disk = await this.readDisk(file);
    await this.withAsyncCommitContext(
      { kind: "edit", groupable: false, recordUndo: false, timestampMs: this.elapsedMs },
      () => this.authority.resolveDiskConflict(model.uri, step.resolution),
    );
    const snapshot = this.snapshotOf(model);

    if (step.resolution === "keep_buffer") {
      requireRule(
        snapshot.content === textBefore,
        () =>
          `Keeping the buffer must leave ${quote(textBefore)} in place, got ${quote(snapshot.content)}.`,
      );
      recordKeptBuffer(file);
      return;
    }
    requireRule(
      snapshot.content === disk.text && snapshot.summary.readOnly === disk.readOnly,
      () =>
        `Reloading from disk must show ${quote(disk.text)} (readOnly=${disk.readOnly}), got ${quote(snapshot.content)} (readOnly=${snapshot.summary.readOnly}).`,
    );
    recordReloaded(file, model, disk.text, disk.readOnly);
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
