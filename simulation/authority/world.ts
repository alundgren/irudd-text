import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthorityService, type AuthorityEvent } from "@irudd-text/authority";
import { createSelection, HUMAN_ACTOR_ID, type DocumentUri } from "@irudd-text/core";
import { describeFailure, quote, requireRule } from "../engine/rules.ts";
import { startSimulatedClock, type SimulatedClock } from "../fakes/simulated-clock.ts";
import {
  createFileModel,
  expectationForHistoryAction,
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
  type FileModel,
  type HistoryActionInProgress,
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
  private historyActionInProgress: HistoryActionInProgress | undefined;
  private failureInsideEvent: unknown;
  private readonly openedContentByUri = new Map<
    DocumentUri,
    {
      readonly loadId: string;
      readonly rev: number;
      readonly content: string;
      readonly readOnly: boolean;
    }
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
    await this.authority.close();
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
    if (event.kind === "buffer_opened") {
      this.openedContentByUri.set(event.buffer.uri, {
        loadId: event.buffer.loadId,
        rev: event.buffer.rev,
        content: event.content,
        readOnly: event.buffer.readOnly,
      });
      return;
    }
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
    followCommit(model, event, this.historyActionInProgress);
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
    const opened = this.openedContentByUri.get(result.uri);
    requireRule(
      opened !== undefined && opened.loadId === result.loadId,
      () => `Opening ${result.uri} did not announce the buffer.`,
    );
    recordOpened(
      file,
      {
        uri: result.uri,
        loadId: result.loadId,
        rev: opened.rev,
        content: opened.content,
        readOnly: opened.readOnly,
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
    const { baseRev, baseText, from, to }: EditBase = step.atCaret
      ? { baseRev: model.rev, baseText: model.text, from: caret, to: caret }
      : this.baseOf(model, step);
    if (from === to && step.insert === "") {
      return;
    }
    const madeAgainstCurrentText = baseRev === model.rev;
    const caretAfter = from + step.insert.length;
    const outcome = this.authority.applyRawChanges({
      uri: model.uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev,
      changes: [{ from, to, insert: step.insert }],
      clientEditId: `simulated-${this.nextClientEditNumber++}`,
      selectionAfter: madeAgainstCurrentText ? createSelection(caretAfter, caretAfter) : undefined,
      groupable: step.groupable,
    });
    if (model.readOnly) {
      requireRule(!outcome.applied, () => "Human typing on a read-only buffer was accepted.");
      this.requireTextAfterEdit(model, "Refused human typing", model.text);
      return;
    }
    requireRule(
      outcome.applied,
      () => `Human typing against rev ${baseRev} was refused: ${outcome.error}`,
    );
    if (madeAgainstCurrentText) {
      const expectedText = baseText.slice(0, from) + step.insert + baseText.slice(to);
      this.requireTextAfterEdit(model, "Human typing", expectedText);
    }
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
    const madeAgainstCurrentText = baseRev === model.rev;
    const outcome = this.authority.editBuffer({
      uri: model.uri,
      actorId: AGENT_ACTOR_ID,
      loadId: staleLoadId ?? model.loadId,
      baseRev,
      edits: [edit],
    });
    if (staleLoadId !== undefined) {
      requireRule(
        !outcome.applied && outcome.reloaded === true,
        () => `An agent edit made against the earlier load ${staleLoadId} was accepted.`,
      );
      return;
    }
    if (model.readOnly) {
      requireRule(!outcome.applied, () => "An agent edit on a read-only buffer was accepted.");
      this.requireTextAfterEdit(model, "Refused agent edit", model.text);
      return;
    }
    if (madeAgainstCurrentText) {
      requireRule(
        outcome.applied,
        () => `An agent edit against the current rev ${baseRev} was refused: ${outcome.error}`,
      );
      this.requireTextAfterEdit(model, "The agent edit", editedText);
      return;
    }
    requireRule(
      outcome.applied || outcome.conflict,
      () =>
        `An agent edit against rev ${baseRev} (current ${model.rev}) was refused without a conflict: ${outcome.error}`,
    );
  }

  private undoOrRedo(model: BufferModel, step: StepOf<"undo" | "redo">): void {
    const actorId = step.actor === "human" ? HUMAN_ACTOR_ID : AGENT_ACTOR_ID;
    const expectation = expectationForHistoryAction(model, actorId, step.kind);
    this.historyActionInProgress = { actorId, direction: step.kind };
    const revBefore = model.rev;
    let applied: boolean;
    try {
      applied =
        step.kind === "undo"
          ? this.authority.undo(model.uri, actorId).applied
          : this.authority.redo(model.uri, actorId).applied;
    } finally {
      this.historyActionInProgress = undefined;
    }
    if (model.readOnly) {
      requireRule(
        !applied,
        () => `${actorId} ran ${step.kind} on a read-only buffer and it was accepted.`,
      );
      return;
    }
    if (expectation === undefined) {
      return;
    }
    requireRule(
      !expectation.mustApply || (applied && model.rev === revBefore + 1),
      () =>
        `${actorId} pressed ${step.kind} right after their own ${expectation.cause} and nothing happened.`,
    );
    requireRule(
      !expectation.mustNotApply || !applied,
      () => `${actorId} pressed redo right after a fresh edit of their own and something changed.`,
    );
    if (applied && expectation.textOnceApplied !== undefined) {
      const content = this.snapshotOf(model).content;
      requireRule(
        content === expectation.textOnceApplied,
        () =>
          `${step.kind} right after ${expectation.cause} should bring back ${quote(expectation.textOnceApplied)}, got ${quote(content)}.`,
      );
    }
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
    const disk = await this.readDisk(file);
    const { expectedText, expectedReadOnly } = recordFileRead(
      file,
      textBefore,
      model.readOnly,
      disk.text,
      disk.readOnly,
    );
    model.readOnly = expectedReadOnly;

    await this.authority.syncFileFromDisk(model.uri);
    const snapshot = this.snapshotOf(model);
    requireRule(snapshot.content === expectedText, () =>
      expectedText === textBefore
        ? `A file change to ${quote(disk.text)} replaced the buffer text ${quote(textBefore)} with ${quote(snapshot.content)}.`
        : `A saved buffer must follow the file to ${quote(disk.text)}, got ${quote(snapshot.content)}.`,
    );
    requireRule(
      snapshot.summary.readOnly === expectedReadOnly,
      () =>
        `After syncing from disk, readOnly should be ${expectedReadOnly}, got ${snapshot.summary.readOnly}.`,
    );
  }

  private async resolveConflict(
    file: FileModel,
    model: BufferModel,
    step: StepOf<"resolveConflict">,
  ): Promise<void> {
    const textBefore = model.text;
    const disk = await this.readDisk(file);
    await this.authority.resolveDiskConflict(model.uri, step.resolution);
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
