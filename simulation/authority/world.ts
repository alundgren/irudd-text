import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthorityService, nodeDiskFiles, type AuthorityEvent } from "@irudd-text/authority";
import { createSelection, HUMAN_ACTOR_ID, type DocumentUri } from "@irudd-text/core";
import { describeFailure, quote, requireRule } from "../engine/rules.ts";
import { startSimulatedClock, type SimulatedClock } from "../fakes/simulated-clock.ts";
import {
  expectationForOlderBlockEdit,
  requireOlderEditLanded,
  requireOnlySeenTextWasRemoved,
  type OlderEdit,
  type OlderEditExpectation,
} from "./edit-model.ts";
import { historyActionMustApply, recordHistoryAction, recordOwnEdit } from "./history-model.ts";
import {
  createFileModel,
  followCommit,
  mustBeDirty,
  mustShowConflict,
  recordClosed,
  recordEditorSawFile,
  recordFileRead,
  recordKeptBuffer,
  recordOpened,
  recordReloaded,
  recordRestart,
  recordSaveAttempt,
  requireFileReadKeptUserPromises,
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
type StepOf<Kind extends AuthorityStep["kind"]> = Extract<AuthorityStep, { readonly kind: Kind }>;

class AuthorityWorld {
  private authority: AuthorityService;
  private nextClientEditNumber = 1;
  private fileWritesByTheEditor = 0;
  private historyActionInProgress: HistoryActionInProgress | undefined;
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
    const fileWritesBefore = this.fileWritesByTheEditor;
    await this.dispatch(step);
    const fileWrites = this.fileWritesByTheEditor - fileWritesBefore;
    requireRule(
      step.kind === "save" || fileWrites === 0,
      () => `Only a save may write a file. This step wrote ${fileWrites} time(s).`,
    );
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
      diskFiles: {
        readBytes: nodeDiskFiles.readBytes,
        replaceContent: (filePath, serialized) => {
          this.fileWritesByTheEditor++;
          return nodeDiskFiles.replaceContent(filePath, serialized);
        },
      },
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
    const file = this.files.find((candidate) => candidate.buffer?.uri === event.uri);
    requireRule(
      file?.buffer !== undefined,
      () => `A commit was announced for ${event.uri}, which is not open.`,
    );
    followCommit(file, file.buffer, event, this.historyActionInProgress);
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
    const rawDisk = await this.readDisk(file);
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
        recoveredFromStore: result.recoveredFromStore === true,
      },
      rawDisk,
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
    const textTheHumanSaw = model.charactersAtRevision.get(baseRev)!;
    const revBefore = model.rev;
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
    requireRule(
      outcome.applied && model.rev === revBefore + 1,
      () =>
        `Human typing against rev ${baseRev} must always go in as one commit. Applied: ${outcome.applied}, rev ${revBefore} became ${model.rev}, error: ${outcome.error}`,
    );
    if (madeAgainstCurrentText) {
      const expectedText = baseText.slice(0, from) + step.insert + baseText.slice(to);
      this.requireTextAfterEdit(model, "Human typing", expectedText);
    }
    requireOlderEditLanded(model, {
      editor: HUMAN_ACTOR_ID,
      textTheEditorSaw: textTheHumanSaw,
      from,
      to,
      insert: step.insert,
    });
    recordOwnEdit(model, HUMAN_ACTOR_ID, step.groupable);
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
    const built = buildAgentEdit(baseText, from, to, step);
    if (built.editedText === baseText) {
      return;
    }
    const textTheAgentSaw = model.charactersAtRevision.get(baseRev)!;
    const blockEdit: OlderEdit | undefined = built.replacedBlock && {
      editor: AGENT_ACTOR_ID,
      textTheEditorSaw: textTheAgentSaw,
      ...built.replacedBlock,
    };
    const madeAgainstCurrentText = baseRev === model.rev;
    let expectation: OlderEditExpectation = "may do either";
    if (madeAgainstCurrentText) {
      expectation = "must apply";
    } else if (blockEdit) {
      expectation = expectationForOlderBlockEdit(model, blockEdit);
    }
    const staleLoadId = step.useStaleLoadId ? file.earlierLoadIds.at(-1) : undefined;
    const textBefore = model.text;
    const revBefore = model.rev;
    const outcome = this.authority.editBuffer({
      uri: model.uri,
      actorId: AGENT_ACTOR_ID,
      loadId: staleLoadId ?? model.loadId,
      baseRev,
      edits: [built.edit],
    });
    const described = `The agent sent ${JSON.stringify(built.edit)} against rev ${baseRev}, which held ${quote(baseText)}; the buffer was at rev ${revBefore} holding ${quote(textBefore)}.`;
    if (staleLoadId !== undefined) {
      requireRule(
        !outcome.applied && outcome.reloaded === true && model.rev === revBefore,
        () => `An agent edit made against the earlier load ${staleLoadId} was accepted.`,
      );
      return;
    }
    if (!outcome.applied) {
      requireRule(
        expectation !== "must apply",
        () =>
          `${described} Nothing changed in or next to the text it replaces, so it had to go in. It was refused: ${outcome.error}`,
      );
      requireRule(
        outcome.conflict && model.rev === revBefore,
        () =>
          `${described} A refused edit must report a conflict and change nothing. Conflict: ${outcome.conflict}, rev now ${model.rev}, error: ${outcome.error}`,
      );
      return;
    }
    requireRule(
      expectation !== "must be refused" && model.rev === revBefore + 1,
      () =>
        `${described} The text it replaces is no longer there in one piece, so it had to be refused. It went in and the buffer holds ${quote(model.text)} at rev ${model.rev}.`,
    );
    if (madeAgainstCurrentText) {
      this.requireTextAfterEdit(model, "The agent edit", built.editedText);
    }
    if (blockEdit) {
      requireOlderEditLanded(model, blockEdit);
    } else {
      requireOnlySeenTextWasRemoved(model, AGENT_ACTOR_ID, textTheAgentSaw);
    }
    recordOwnEdit(model, AGENT_ACTOR_ID, false);
  }

  private undoOrRedo(model: BufferModel, step: StepOf<"undo" | "redo">): void {
    const actorId = step.actor === "human" ? HUMAN_ACTOR_ID : AGENT_ACTOR_ID;
    const mustApply = historyActionMustApply(model, actorId, step.kind);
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
    requireRule(
      mustApply === undefined || applied === mustApply,
      () =>
        `${actorId} pressed ${step.kind} with ${mustApply ? "a change" : "nothing"} of their own to ${step.kind}. Applied: ${applied}.`,
    );
    requireRule(
      model.rev === revBefore + (applied ? 1 : 0),
      () =>
        `${step.kind} by ${actorId} reported applied=${applied} and the rev went from ${revBefore} to ${model.rev}.`,
    );
    if (applied) {
      recordHistoryAction(model, actorId, step.kind);
    }
  }

  private async save(file: FileModel, model: BufferModel, step: StepOf<"save">): Promise<void> {
    const textBefore = model.text;
    const rawDiskBefore = await this.readDisk(file);
    const fileTextBefore = withUnixLineEndings(rawDiskBefore);
    const saveReadsTheFile = !step.force && !mustShowConflict(file);
    const expected = recordSaveAttempt(file, textBefore, rawDiskBefore, step.force);

    const fileWritesBefore = this.fileWritesByTheEditor;
    const result = await this.authority.saveBuffer(model.uri, { force: step.force });
    const fileWrites = this.fileWritesByTheEditor - fileWritesBefore;
    const rawDiskAfter = await this.readDisk(file);
    const content = this.snapshotOf(model).content;
    const found = `Result ${JSON.stringify(result)}, file now ${quote(rawDiskAfter)} after ${fileWrites} write(s), buffer now ${quote(content)}.`;

    if (expected.save === "refuses") {
      requireRule(
        !result.saved &&
          result.conflict &&
          fileWrites === 0 &&
          rawDiskAfter === rawDiskBefore &&
          content === textBefore,
        () =>
          `Save had to refuse and leave the file ${quote(rawDiskBefore)} and the buffer ${quote(textBefore)} alone: the buffer has unsaved text and the file does not hold what the editor last saw. ${found}`,
      );
    }
    if (saveReadsTheFile) {
      requireFileReadKeptUserPromises(file, {
        reader: "Save",
        textBefore,
        fileText: fileTextBefore,
        textAfter: content,
      });
    }
    if (expected.save === "refuses") {
      return;
    }
    const fileMustHold = expected.save === "writes" ? expected.rawFileText : rawDiskBefore;
    const writesNeeded = expected.save === "writes" ? 1 : 0;
    requireRule(
      result.saved &&
        fileWrites === writesNeeded &&
        rawDiskAfter === fileMustHold &&
        content === expected.bufferText,
      () =>
        `Save ${expected.save === "writes" ? "had to write" : "had nothing to write, so the file had to stay"} ${quote(fileMustHold)}, with ${quote(expected.bufferText)} in the buffer. ${found}`,
    );
    recordEditorSawFile(file, withUnixLineEndings(rawDiskAfter), content);
  }

  private async syncFromDisk(file: FileModel, model: BufferModel): Promise<void> {
    const textBefore = model.text;
    const rawDisk = await this.readDisk(file);
    const expectedText = recordFileRead(file, textBefore, rawDisk);

    await this.authority.syncFileFromDisk(model.uri);
    const content = this.snapshotOf(model).content;
    requireFileReadKeptUserPromises(file, {
      reader: "A file sync",
      textBefore,
      fileText: withUnixLineEndings(rawDisk),
      textAfter: content,
    });
    requireRule(content === expectedText, () =>
      expectedText === textBefore
        ? `A file change to ${quote(rawDisk)} replaced the buffer text ${quote(textBefore)} with ${quote(content)}.`
        : `A saved buffer must follow the file to ${quote(rawDisk)}, got ${quote(content)}.`,
    );
  }

  private async resolveConflict(
    file: FileModel,
    model: BufferModel,
    step: StepOf<"resolveConflict">,
  ): Promise<void> {
    const textBefore = model.text;
    const rawDisk = await this.readDisk(file);
    const disk = withUnixLineEndings(rawDisk);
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
    recordReloaded(file, rawDisk);
    recordEditorSawFile(file, disk, content);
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
