import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { vi } from "vite-plus/test";
import { AuthorityService, type AuthorityEvent } from "../../packages/authority/src/index.ts";
import {
  createSelection,
  HUMAN_ACTOR_ID,
  type DocumentUri,
} from "../../packages/core/src/index.ts";
import {
  buildAgentEdit,
  FUZZ_FILE_COUNT,
  MAX_REVISIONS_BEHIND,
  type AuthorityFuzzAction,
} from "./authority-fuzz-actions.ts";
import { InvariantViolation, requireInvariant } from "./fuzz-runner.ts";
import { quote, withUnixLineEndings } from "./fuzz-text.ts";

const AGENT_ACTOR_ID = "agent-fuzz";
const WRITER_OF_LOADED_TEXT = "disk";
const INITIAL_FILE_CONTENT = "a\nb\n";
const FUZZ_CLOCK_START_MS = Date.UTC(2026, 0, 1);

type HistoryAction = "undo" | "redo";
interface EditBase {
  readonly baseRev: number;
  readonly baseText: string;
  readonly from: number;
  readonly to: number;
}
type CommitEvent = Extract<AuthorityEvent, { readonly kind: "buffer_committed" }>;
type ActionOf<Kind extends AuthorityFuzzAction["kind"]> = Extract<
  AuthorityFuzzAction,
  { readonly kind: Kind }
>;

interface BufferModel {
  readonly uri: DocumentUri;
  readonly loadId: string;
  rev: number;
  text: string;
  lastWriterOfEachCharacter: string[];
  readonly textAtRevision: Map<number, string>;
  latestCommit:
    | {
        readonly actorId: string;
        readonly cause: HistoryAction | "edit";
        readonly textBefore: string;
      }
    | undefined;
}

interface FileModel {
  readonly path: string;
  buffer: BufferModel | undefined;
  savedText: string | undefined;
  fileTextThatRaisedConflict: string | undefined;
  unsavedTextKeptForRecovery: string | undefined;
  readonly earlierLoadIds: string[];
}

class AuthorityFuzzWorld {
  private authority: AuthorityService;
  private clockMs = FUZZ_CLOCK_START_MS;
  private nextClientEditNumber = 1;
  private historyActionInProgress:
    | { readonly actorId: string; readonly direction: HistoryAction }
    | undefined;
  private failureInsideEvent: unknown;
  private readonly openedContentByUri = new Map<
    DocumentUri,
    { readonly loadId: string; readonly rev: number; readonly content: string }
  >();

  private readonly root: string;
  private readonly files: readonly FileModel[];

  private constructor(root: string, files: readonly FileModel[]) {
    this.root = root;
    this.files = files;
    this.authority = this.startAuthority();
  }

  static async create(): Promise<AuthorityFuzzWorld> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-fuzz-"));
    const files: FileModel[] = [];
    for (let index = 0; index < FUZZ_FILE_COUNT; index++) {
      const filePath = path.join(root, `file-${index}.txt`);
      await fs.writeFile(filePath, INITIAL_FILE_CONTENT, "utf8");
      files.push({
        path: filePath,
        buffer: undefined,
        savedText: undefined,
        fileTextThatRaisedConflict: undefined,
        unsavedTextKeptForRecovery: undefined,
        earlierLoadIds: [],
      });
    }
    const world = new AuthorityFuzzWorld(root, files);
    await world.open(files[0]!);
    return world;
  }

  async dispose(): Promise<void> {
    this.authority.close();
    await fs.rm(this.root, { recursive: true, force: true }).catch(() => undefined);
  }

  async perform(action: AuthorityFuzzAction): Promise<void> {
    this.clockMs += action.clockAdvanceMs;
    vi.setSystemTime(this.clockMs);
    await this.dispatch(action);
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
    requireInvariant(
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
    requireInvariant(
      content === model.text,
      () =>
        `The announced commits add up to ${quote(model.text)} but the buffer holds ${quote(content)}.`,
    );
    requireInvariant(
      summary.rev === model.rev && summary.loadId === model.loadId,
      () =>
        `The buffer is at load ${summary.loadId} rev ${summary.rev}; the announced commits say load ${model.loadId} rev ${model.rev}.`,
    );
    requireInvariant(
      Math.max(selection.anchor, selection.head) <= content.length &&
        Math.min(selection.anchor, selection.head) >= 0,
      () => `The human selection ${JSON.stringify(selection)} is outside ${quote(content)}.`,
    );
    const shouldBeDirty = content !== file.savedText;
    requireInvariant(
      summary.dirty === shouldBeDirty,
      () =>
        `dirty should be ${shouldBeDirty}: the buffer holds ${quote(content)} and the text the authority last read from or wrote to the file, or the human accepted, is ${quote(file.savedText)}. Got dirty=${summary.dirty}.`,
    );
    const shouldHaveConflict = file.fileTextThatRaisedConflict !== undefined;
    requireInvariant(
      summary.hasDiskConflict === shouldHaveConflict,
      () =>
        `The conflict flag should be ${shouldHaveConflict} (file text that raised it: ${quote(file.fileTextThatRaisedConflict)}), got ${summary.hasDiskConflict}.`,
    );
  }

  private expectedTextOnceFileIsRead(file: FileModel, textBefore: string, disk: string): string {
    if (disk === textBefore) {
      file.savedText = disk;
      file.fileTextThatRaisedConflict = undefined;
      return textBefore;
    }
    if (disk === file.savedText) {
      file.fileTextThatRaisedConflict = undefined;
      return textBefore;
    }
    if (textBefore !== file.savedText) {
      file.fileTextThatRaisedConflict = disk;
      return textBefore;
    }
    file.savedText = disk;
    file.fileTextThatRaisedConflict = undefined;
    return disk;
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
    requireInvariant(
      model !== undefined,
      () => `A commit was announced for ${event.uri}, which is not open.`,
    );
    this.followCommit(model, event);
  }

  private followCommit(model: BufferModel, event: CommitEvent): void {
    requireInvariant(
      event.rev === model.rev + 1,
      () => `Commit rev ${event.rev} was announced after rev ${model.rev}.`,
    );
    const undoingActor = this.historyActionInProgress?.actorId;
    const textBefore = model.text;
    let nextText = "";
    const nextWriters: string[] = [];
    let cursor = 0;
    for (const change of event.changes) {
      requireInvariant(
        change.from >= cursor && change.to >= change.from && change.to <= model.text.length,
        () => `Commit rev ${event.rev} has a change outside the text: ${JSON.stringify(change)}.`,
      );
      nextText += model.text.slice(cursor, change.from);
      nextWriters.push(...model.lastWriterOfEachCharacter.slice(cursor, change.from));
      for (let offset = change.from; offset < change.to; offset++) {
        const writer = model.lastWriterOfEachCharacter[offset]!;
        requireInvariant(
          undoingActor === undefined || writer === undoingActor,
          () =>
            `Undo or redo by ${undoingActor} removed ${quote(model.text[offset])} at offset ${offset} of ${quote(model.text)}, which ${writer} wrote last.`,
        );
      }
      nextText += change.insert;
      nextWriters.push(...Array.from(change.insert, () => event.actorId));
      cursor = change.to;
    }
    nextText += model.text.slice(cursor);
    nextWriters.push(...model.lastWriterOfEachCharacter.slice(cursor));

    model.text = nextText;
    model.lastWriterOfEachCharacter = nextWriters;
    model.rev = event.rev;
    const cause = this.historyActionInProgress?.direction ?? "edit";
    const changedTheText = nextText !== textBefore;
    model.latestCommit = changedTheText ? { actorId: event.actorId, cause, textBefore } : undefined;
    model.textAtRevision.set(event.rev, nextText);
    model.textAtRevision.delete(event.rev - MAX_REVISIONS_BEHIND - 1);
    requireInvariant(
      Math.max(event.humanSelection.anchor, event.humanSelection.head) <= nextText.length,
      () =>
        `Commit rev ${event.rev} reports the human selection ${JSON.stringify(event.humanSelection)} outside ${quote(nextText)}.`,
    );
  }

  private snapshotOf(model: BufferModel) {
    const snapshot = this.authority.getBufferSnapshot(model.uri);
    requireInvariant(snapshot !== undefined, () => `${model.uri} should be open but is not.`);
    return snapshot;
  }

  private async readDisk(file: FileModel): Promise<string> {
    return fs.readFile(file.path, "utf8");
  }

  private async dispatch(action: AuthorityFuzzAction): Promise<void> {
    if (action.kind === "restart") {
      this.restart();
      return;
    }
    const file = this.files[action.file]!;
    if (action.kind === "open") {
      await this.open(file);
      return;
    }
    if (action.kind === "externalWrite") {
      await fs.writeFile(file.path, action.content, "utf8");
      return;
    }
    const model = file.buffer;
    if (!model) {
      return;
    }
    switch (action.kind) {
      case "close":
        this.close(file, model);
        return;
      case "humanEdit":
        this.humanEdit(model, action);
        return;
      case "agentEdit":
        this.agentEdit(file, model, action);
        return;
      case "undo":
      case "redo":
        this.undoOrRedo(model, action);
        return;
      case "save":
        await this.save(file, model, action);
        return;
      case "syncFromDisk":
        await this.syncFromDisk(file, model);
        return;
      case "resolveConflict":
        await this.resolveConflict(file, model, action);
        return;
    }
  }

  private restart(): void {
    for (const file of this.files) {
      if (file.buffer) {
        const snapshot = this.snapshotOf(file.buffer);
        file.unsavedTextKeptForRecovery =
          snapshot.content === file.savedText ? undefined : snapshot.content;
        file.fileTextThatRaisedConflict = undefined;
        file.earlierLoadIds.push(file.buffer.loadId);
        file.buffer = undefined;
      }
    }
    this.authority.close();
    this.authority = this.startAuthority();
  }

  private async open(file: FileModel): Promise<void> {
    const disk = withUnixLineEndings(await this.readDisk(file));
    const result = await this.authority.openFile(file.path, { activate: false });
    if (file.buffer) {
      requireInvariant(
        result.loadId === file.buffer.loadId,
        () => "Opening a file that is already open must not load it again.",
      );
      return;
    }
    const opened = this.openedContentByUri.get(result.uri);
    requireInvariant(
      opened !== undefined && opened.loadId === result.loadId,
      () => `Opening ${result.uri} did not announce the buffer.`,
    );
    const recovered = file.unsavedTextKeptForRecovery;
    file.fileTextThatRaisedConflict = undefined;
    if (recovered === undefined) {
      requireInvariant(
        opened.content === disk && !result.recoveredFromStore,
        () =>
          `A file with no unsaved work to recover must open showing the disk text ${quote(disk)}, got ${quote(opened.content)} (recovered=${result.recoveredFromStore}).`,
      );
      file.savedText = disk;
    } else {
      requireInvariant(
        opened.content === recovered && result.recoveredFromStore,
        () =>
          `Unsaved text ${quote(recovered)} should come back after a restart, got ${quote(opened.content)} (recovered=${result.recoveredFromStore}).`,
      );
      if (file.savedText !== disk) {
        this.expectedTextOnceFileIsRead(file, recovered, disk);
      }
    }
    file.buffer = {
      uri: result.uri,
      loadId: result.loadId,
      rev: opened.rev,
      text: opened.content,
      lastWriterOfEachCharacter: Array.from(opened.content, () => WRITER_OF_LOADED_TEXT),
      textAtRevision: new Map([[opened.rev, opened.content]]),
      latestCommit: undefined,
    };
    file.unsavedTextKeptForRecovery = undefined;
  }

  private close(file: FileModel, model: BufferModel): void {
    this.authority.closeBuffer(model.uri);
    file.earlierLoadIds.push(model.loadId);
    file.buffer = undefined;
    file.unsavedTextKeptForRecovery = undefined;
    file.fileTextThatRaisedConflict = undefined;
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

  private humanEdit(model: BufferModel, action: ActionOf<"humanEdit">): void {
    const caret = this.snapshotOf(model).selection.head;
    const { baseRev, baseText, from, to }: EditBase = action.atCaret
      ? { baseRev: model.rev, baseText: model.text, from: caret, to: caret }
      : this.baseOf(model, action);
    if (from === to && action.insert === "") {
      return;
    }
    const madeAgainstCurrentText = baseRev === model.rev;
    const caretAfter = from + action.insert.length;
    const outcome = this.authority.applyRawChanges({
      uri: model.uri,
      actorId: HUMAN_ACTOR_ID,
      baseRev,
      changes: [{ from, to, insert: action.insert }],
      clientEditId: `fuzz-${this.nextClientEditNumber++}`,
      selectionAfter: madeAgainstCurrentText ? createSelection(caretAfter, caretAfter) : undefined,
      groupable: action.groupable,
    });
    requireInvariant(
      outcome.applied,
      () => `Human typing against rev ${baseRev} was refused: ${outcome.error}`,
    );
    if (madeAgainstCurrentText) {
      const expectedText = baseText.slice(0, from) + action.insert + baseText.slice(to);
      this.requireTextAfterEdit(model, "Human typing", expectedText);
    }
  }

  private requireTextAfterEdit(model: BufferModel, editName: string, expectedText: string): void {
    const content = this.snapshotOf(model).content;
    requireInvariant(
      content === expectedText,
      () => `${editName} should have produced ${quote(expectedText)}, got ${quote(content)}.`,
    );
  }

  private agentEdit(file: FileModel, model: BufferModel, action: ActionOf<"agentEdit">): void {
    const { baseRev, baseText, from, to } = this.baseOf(model, action);
    const { edit, editedText } = buildAgentEdit(baseText, from, to, action);
    if (editedText === baseText) {
      return;
    }
    const staleLoadId = action.useStaleLoadId ? file.earlierLoadIds.at(-1) : undefined;
    const madeAgainstCurrentText = baseRev === model.rev;
    const outcome = this.authority.editBuffer({
      uri: model.uri,
      actorId: AGENT_ACTOR_ID,
      loadId: staleLoadId ?? model.loadId,
      baseRev,
      edits: [edit],
    });
    if (staleLoadId !== undefined) {
      requireInvariant(
        !outcome.applied && outcome.reloaded === true,
        () => `An agent edit made against the earlier load ${staleLoadId} was accepted.`,
      );
      return;
    }
    if (madeAgainstCurrentText) {
      requireInvariant(
        outcome.applied,
        () => `An agent edit against the current rev ${baseRev} was refused: ${outcome.error}`,
      );
      this.requireTextAfterEdit(model, "The agent edit", editedText);
      return;
    }
    requireInvariant(
      outcome.applied || outcome.conflict,
      () =>
        `An agent edit against rev ${baseRev} (current ${model.rev}) was refused without a conflict: ${outcome.error}`,
    );
  }

  private undoOrRedo(model: BufferModel, action: ActionOf<"undo" | "redo">): void {
    const actorId = action.actor === "human" ? HUMAN_ACTOR_ID : AGENT_ACTOR_ID;
    const commitBefore = model.latestCommit;
    const ownCommitCameLast = commitBefore?.actorId === actorId ? commitBefore : undefined;
    this.historyActionInProgress = { actorId, direction: action.kind };
    const revBefore = model.rev;
    let applied: boolean;
    try {
      applied =
        action.kind === "undo"
          ? this.authority.undo(model.uri, actorId).applied
          : this.authority.redo(model.uri, actorId).applied;
    } finally {
      this.historyActionInProgress = undefined;
    }
    if (ownCommitCameLast === undefined) {
      return;
    }
    const mustApply =
      action.kind === "undo"
        ? ownCommitCameLast.cause !== "undo"
        : ownCommitCameLast.cause === "undo";
    const mustNotApply = action.kind === "redo" && ownCommitCameLast.cause === "edit";
    requireInvariant(
      !mustApply || (applied && model.rev === revBefore + 1),
      () =>
        `${actorId} pressed ${action.kind} right after their own ${ownCommitCameLast.cause} and nothing happened.`,
    );
    requireInvariant(
      !mustNotApply || !applied,
      () => `${actorId} pressed redo right after a fresh edit of their own and something changed.`,
    );
    const exactlyReversesLatestCommit =
      applied && ownCommitCameLast.cause !== "edit" && ownCommitCameLast.cause !== action.kind;
    if (exactlyReversesLatestCommit) {
      const content = this.snapshotOf(model).content;
      requireInvariant(
        content === ownCommitCameLast.textBefore,
        () =>
          `${action.kind} right after ${ownCommitCameLast.cause} should bring back ${quote(ownCommitCameLast.textBefore)}, got ${quote(content)}.`,
      );
    }
  }

  private async save(file: FileModel, model: BufferModel, action: ActionOf<"save">): Promise<void> {
    const textBefore = model.text;
    const rawDiskBefore = await this.readDisk(file);
    const diskBefore = withUnixLineEndings(rawDiskBefore);
    const conflictAlreadyPending = file.fileTextThatRaisedConflict !== undefined;
    const mustRefuse = !action.force && (conflictAlreadyPending || diskBefore !== file.savedText);

    const result = await this.authority.saveBuffer(model.uri, { force: action.force });
    const rawDiskAfter = await this.readDisk(file);

    if (mustRefuse) {
      requireInvariant(
        !result.saved && result.conflict && rawDiskAfter === rawDiskBefore,
        () =>
          `Save had to refuse because the file changed to ${quote(rawDiskBefore)} behind the editor. Result ${JSON.stringify(result)}, file now ${quote(rawDiskAfter)}.`,
      );
      if (!conflictAlreadyPending) {
        file.fileTextThatRaisedConflict = diskBefore;
      }
      return;
    }
    requireInvariant(
      result.saved && withUnixLineEndings(rawDiskAfter) === textBefore,
      () =>
        `Save had to write ${quote(textBefore)}. Result ${JSON.stringify(result)}, file now ${quote(rawDiskAfter)}.`,
    );
    file.savedText = textBefore;
    file.fileTextThatRaisedConflict = undefined;
  }

  private async syncFromDisk(file: FileModel, model: BufferModel): Promise<void> {
    const textBefore = model.text;
    const disk = withUnixLineEndings(await this.readDisk(file));
    const expectedText = this.expectedTextOnceFileIsRead(file, textBefore, disk);

    await this.authority.syncFileFromDisk(model.uri);
    const content = this.snapshotOf(model).content;
    requireInvariant(content === expectedText, () =>
      expectedText === textBefore
        ? `A file change to ${quote(disk)} replaced the buffer text ${quote(textBefore)} with ${quote(content)}.`
        : `A saved buffer must follow the file to ${quote(disk)}, got ${quote(content)}.`,
    );
  }

  private async resolveConflict(
    file: FileModel,
    model: BufferModel,
    action: ActionOf<"resolveConflict">,
  ): Promise<void> {
    const textBefore = model.text;
    const disk = withUnixLineEndings(await this.readDisk(file));
    await this.authority.resolveDiskConflict(model.uri, action.resolution);
    const content = this.snapshotOf(model).content;

    if (action.resolution === "keep_buffer") {
      requireInvariant(
        content === textBefore,
        () => `Keeping the buffer must leave ${quote(textBefore)} in place, got ${quote(content)}.`,
      );
      if (file.fileTextThatRaisedConflict !== undefined) {
        file.savedText = file.fileTextThatRaisedConflict;
        file.fileTextThatRaisedConflict = undefined;
      }
      return;
    }
    requireInvariant(
      content === disk,
      () => `Reloading from disk must show ${quote(disk)}, got ${quote(content)}.`,
    );
    file.savedText = disk;
    file.fileTextThatRaisedConflict = undefined;
  }
}

export async function runAuthorityScenario(
  actions: readonly AuthorityFuzzAction[],
): Promise<string | undefined> {
  vi.useFakeTimers({ toFake: ["Date"] });
  const world = await AuthorityFuzzWorld.create();
  try {
    for (const [index, action] of actions.entries()) {
      try {
        await world.perform(action);
        world.checkRulesThatAlwaysHold();
      } catch (error) {
        const detail =
          error instanceof InvariantViolation
            ? error.message
            : error instanceof Error
              ? (error.stack ?? error.message)
              : String(error);
        return `After step ${index + 1} (${JSON.stringify(action)}):\n${detail}`;
      }
    }
    return undefined;
  } finally {
    await world.dispose();
    vi.useRealTimers();
  }
}
