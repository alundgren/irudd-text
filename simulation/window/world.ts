import path from "node:path";
import {
  dispatchAuthorityMethod,
  documentUriToFilePath,
  filePathToDocumentUri,
  type AuthorityService,
  type StructuredBufferEdit,
} from "@irudd-text/authority";
import { HUMAN_ACTOR_ID, type DocumentUri } from "@irudd-text/core";
import type { DesktopBridge, MenuAction } from "@irudd-text/desktop/src/ipc.contract.ts";
import type { DesktopSessionStatus } from "@irudd-text/desktop/src/renderer/desktop-session.ts";
import {
  startAuthorityOnScheduledDisk,
  type AuthorityOnScheduledDisk,
} from "../authority/authority-on-scheduled-disk.ts";
import { withUnixLineEndings } from "../authority/model.ts";
import { waitForPendingWork } from "../engine/delivery-scheduler.ts";
import { BrokenRule, quote, requireRule } from "../engine/rules.ts";
import { ScheduledWire } from "../fakes/scheduled-wire.ts";
import { startSimulatedClock, type SimulatedClock } from "../fakes/simulated-clock.ts";
import { HeadlessWindow } from "./headless-window.ts";
import { WindowModel } from "./model.ts";
import { WINDOW_WORLD_FILE_COUNT, type WindowStep } from "./steps.ts";

const INITIAL_FILE_CONTENT = "one\ntwo\nthree\n";
const FIRST_HUMAN_CHARACTER = 0x4e00;
const FIRST_AGENT_CHARACTER = 0x3041;
const MAX_DELIVERIES_TO_SETTLE = 5_000;
const MAX_LOGGED_DELIVERIES = 80;

type StepOf<Kind extends WindowStep["kind"]> = Extract<WindowStep, { readonly kind: Kind }>;
type BufferSnapshot = NonNullable<ReturnType<AuthorityService["getBufferSnapshot"]>>;

function fileNameOf(index: number): string {
  return `file-${index}.txt`;
}

function buildAgentEdit(
  baseText: string,
  step: StepOf<"agentEdit">,
  insert: string,
): StructuredBufferEdit {
  const lineOccurringOnce = baseText
    .split("\n")
    .find((line) => line.length > 0 && baseText.split(line).length === 2);
  if (step.asLineMatch && lineOccurringOnce !== undefined) {
    return { kind: "match", oldText: lineOccurringOnce, newText: `${lineOccurringOnce}${insert}` };
  }
  const offset = Math.floor(step.positionFraction * (baseText.length + 1));
  return { kind: "replace", text: baseText.slice(0, offset) + insert + baseText.slice(offset) };
}

export class WindowWorld {
  private readonly model = new WindowModel();
  private readonly menuListeners = new Set<(action: MenuAction) => void>();
  private readonly host: AuthorityOnScheduledDisk;
  private readonly wire: ScheduledWire;
  private readonly clock: SimulatedClock;
  private readonly filePaths: readonly string[];
  private window: HeadlessWindow | undefined;
  private nextHumanCharacter = FIRST_HUMAN_CHARACTER;
  private nextAgentCharacter = FIRST_AGENT_CHARACTER;
  private failureOutsideDelivery: unknown;
  private viewportReportIsDue = false;
  private readonly deliveryLog: string[] = [];
  private readonly performedSteps: WindowStep[] = [];
  private clockAdvanceNotYetRecordedMs = 0;

  private constructor(host: AuthorityOnScheduledDisk, clock: SimulatedClock) {
    this.host = host;
    this.clock = clock;
    this.filePaths = Array.from({ length: WINDOW_WORLD_FILE_COUNT }, (_, index) =>
      host.pathOf(fileNameOf(index)),
    );
    this.wire = new ScheduledWire(host.scheduler, host.authority);
    host.authority.subscribe((event) => {
      if (event.kind === "active_buffer_changed") {
        this.model.recordBufferActivated(event.uri);
      }
    });
  }

  static async create(): Promise<WindowWorld> {
    const clock = startSimulatedClock();
    const host = await startAuthorityOnScheduledDisk(
      Object.fromEntries(
        Array.from({ length: WINDOW_WORLD_FILE_COUNT }, (_, index) => [
          fileNameOf(index),
          INITIAL_FILE_CONTENT,
        ]),
      ),
    );
    const world = new WindowWorld(host, clock);
    const opening = dispatchAuthorityMethod(host.authority, HUMAN_ACTOR_ID, "openFile", {
      path: world.filePaths[0],
    });
    await world.deliverEverything();
    await opening;

    const window = new HeadlessWindow({
      bridge: world.createBridge(),
      onMount: () => {
        world.viewportReportIsDue = true;
      },
    });
    world.window = window;
    const initializing = window.session.init();
    await world.deliverEverything();
    await initializing;
    return world;
  }

  async dispose(): Promise<void> {
    this.window?.session.dispose();
    await this.host.dispose();
    this.clock.stop();
  }

  async perform(step: WindowStep): Promise<void> {
    this.clock.advance(step.clockAdvanceMs);
    if (step.kind === "settleEverything") {
      this.clockAdvanceNotYetRecordedMs += step.clockAdvanceMs;
      this.recordStep(step);
      await this.deliverEverything();
      if (!this.window?.controller?.isComposing) {
        this.checkSettledRules();
      }
    } else {
      const isDelivery = step.kind === "deliver" || step.kind === "deliverNamed";
      this.clockAdvanceNotYetRecordedMs += step.clockAdvanceMs;
      if (!isDelivery) {
        this.deliveryLog.push(`-- ${step.kind} --`);
        this.recordStep(step);
      }
      this.dispatch(step);
      await waitForPendingWork();
    }
    this.throwFailureOutsideDelivery();
  }

  async finish(): Promise<void> {
    const window = this.window;
    if (window?.controller?.isComposing) {
      window.controller.endComposition();
    }
    await this.deliverEverything();
    this.checkSettledRules();

    const status = this.requireStatus();
    if (status.uri === undefined || documentUriToFilePath(status.uri) === undefined) {
      return;
    }
    if (status.hasDiskConflict) {
      void window?.session.resolveDiskConflict("keep_buffer");
      await this.deliverEverything();
    }
    window?.session.runMenuAction("save");
    await this.deliverEverything();
    this.checkSettledRules();

    const afterSave = this.requireStatus();
    const savedText = window?.controller?.text.toString();
    const diskText = withUnixLineEndings(
      this.host.disk.contentOf(documentUriToFilePath(status.uri)!) ?? "",
    );
    requireRule(
      !afterSave.dirty && !afterSave.hasDiskConflict && diskText === savedText,
      () =>
        `After everything settled, one more save had to leave the file equal to the editor text ${quote(savedText)}. File: ${quote(diskText)}, dirty=${afterSave.dirty}, conflict=${afterSave.hasDiskConflict}, message=${quote(afterSave.message)}.`,
    );
  }

  stepsWithNamedDeliveries(): readonly WindowStep[] {
    return this.performedSteps;
  }

  recentDeliveries(): readonly string[] {
    return this.deliveryLog.slice(-MAX_LOGGED_DELIVERIES);
  }

  private recordStep(step: WindowStep): void {
    this.performedSteps.push({ ...step, clockAdvanceMs: this.clockAdvanceNotYetRecordedMs });
    this.clockAdvanceNotYetRecordedMs = 0;
  }

  private logDelivery(label: string | undefined): void {
    if (label !== undefined) {
      this.deliveryLog.push(label);
    }
  }

  private throwFailureOutsideDelivery(): void {
    if (this.failureOutsideDelivery !== undefined) {
      throw this.failureOutsideDelivery;
    }
  }

  private async deliverEverything(): Promise<void> {
    const { scheduler } = this.host;
    await waitForPendingWork();
    for (let count = 0; count < MAX_DELIVERIES_TO_SETTLE; count++) {
      const delivered = scheduler.deliverOldestReady();
      this.logDelivery(delivered);
      if (delivered !== undefined) {
        await waitForPendingWork();
        continue;
      }
      requireRule(
        scheduler.pendingCount === 0,
        () => `Deliveries are stuck: ${scheduler.pendingLabels().join(", ")}.`,
      );
      if (this.reportViewportIfDue()) {
        await waitForPendingWork();
        continue;
      }
      if (!this.window?.controller?.isComposing) {
        this.model.recordEverythingDelivered();
      }
      return;
    }
    throw new BrokenRule(
      `The system did not settle within ${MAX_DELIVERIES_TO_SETTLE} deliveries. Still pending: ${scheduler.pendingLabels().slice(0, 8).join(", ")}.`,
    );
  }

  private reportViewportIfDue(): boolean {
    const controller = this.window?.controller;
    const surface = this.window?.surface;
    if (!this.viewportReportIsDue || !controller || !surface) {
      return false;
    }
    this.viewportReportIsDue = false;
    this.deliveryLog.push("-- the editor reports its viewport --");
    surface.onViewportChange(controller.buildViewportSnapshot(1, controller.text.lines));
    return true;
  }

  private requireStatus(): DesktopSessionStatus {
    const status = this.window?.status;
    requireRule(status !== undefined, () => "The session never reported a status.");
    return status;
  }

  private checkSettledRules(): void {
    const status = this.requireStatus();
    const controller = this.window?.controller;
    const { authority } = this.host;
    requireRule(
      status.uri !== undefined && controller !== undefined && controller.uri === status.uri,
      () => `The session shows ${status.uri} but the editor holds ${controller?.uri}.`,
    );
    const mustBeShown = this.model.bufferThatMustBeShown;
    requireRule(
      mustBeShown === undefined || mustBeShown === status.uri,
      () =>
        `The buffer that was opened or created last is ${mustBeShown} but the window shows ${status.uri}.`,
    );
    const activeUri = authority.getEditorState().activeUri;
    requireRule(
      activeUri === status.uri,
      () => `The authority's active buffer is ${activeUri} but the window shows ${status.uri}.`,
    );
    const snapshot = authority.getBufferSnapshot(status.uri);
    requireRule(snapshot !== undefined, () => `The window shows ${status.uri}, which is closed.`);

    const editorText = controller.text.toString();
    requireRule(
      editorText === snapshot.content &&
        controller.rev === snapshot.summary.rev &&
        !controller.hasPendingEdits &&
        controller.queuedRemoteCount === 0,
      () =>
        `The editor and the authority disagree after everything was delivered. Editor: ${quote(editorText)} at rev ${controller.rev} (pending edits: ${controller.hasPendingEdits}, queued commits: ${controller.queuedRemoteCount}). Authority: ${quote(snapshot.content)} at rev ${snapshot.summary.rev}.`,
    );
    requireRule(
      status.dirty === snapshot.summary.dirty &&
        status.hasDiskConflict === snapshot.summary.hasDiskConflict,
      () =>
        `The window shows dirty=${status.dirty} conflict=${status.hasDiskConflict}; the authority has dirty=${snapshot.summary.dirty} conflict=${snapshot.summary.hasDiskConflict}.`,
    );
    this.checkSavedFlagAgainstDisk(status.uri, snapshot);
    this.checkTypedCharactersSurvived();
  }

  private checkSavedFlagAgainstDisk(uri: DocumentUri, snapshot: BufferSnapshot): void {
    const filePath = documentUriToFilePath(uri);
    if (filePath === undefined || snapshot.summary.hasDiskConflict) {
      return;
    }
    const diskText = withUnixLineEndings(this.host.disk.contentOf(filePath) ?? "");
    requireRule(
      snapshot.summary.dirty === (snapshot.content !== diskText),
      () =>
        `With every file change noticed, dirty=${snapshot.summary.dirty} but the buffer holds ${quote(snapshot.content)} and the file holds ${quote(diskText)}.`,
    );
  }

  private checkTypedCharactersSurvived(): void {
    for (const [uri, characters] of this.model.charactersThatMustSurvive) {
      const content = this.host.authority.getBufferSnapshot(uri)?.content;
      if (content === undefined) {
        continue;
      }
      for (const character of characters) {
        requireRule(
          content.includes(character),
          () =>
            `The human typed ${quote(character)} into ${path.basename(uri)} and nothing since should have removed it, but the buffer holds ${quote(content)}.`,
        );
      }
    }
  }

  private createBridge(): DesktopBridge {
    const { wire } = this;
    return {
      getEditorState: () => wire.callFromRenderer("getEditorState", {}),
      createUntitled: (content) => wire.callFromRenderer("createUntitled", { content }),
      getBufferSnapshot: (uri) => wire.callFromRenderer("getBufferSnapshot", { uri }),
      applyRawChanges: (options) => wire.callFromRenderer("applyRawChanges", options),
      saveBuffer: (uri, options) =>
        wire.callFromRenderer("saveBuffer", { uri, force: options?.force }),
      undo: (uri) => wire.callFromRenderer("undo", { uri }),
      redo: (uri) => wire.callFromRenderer("redo", { uri }),
      resolveDiskConflict: (uri, resolution) =>
        wire.callFromRenderer("resolveDiskConflict", { uri, resolution }),
      updateSelection: async (uri, selection) => {
        await wire.callFromRenderer("updateSelection", { uri, selection });
      },
      updateViewport: async (snapshot) => {
        await wire.callFromRenderer("updateViewport", snapshot);
      },
      openFileDialog: () => Promise.resolve(null),
      onAuthorityEvent: (listener) => wire.onEventForRenderer(listener),
      onMenuAction: (listener) => {
        this.menuListeners.add(listener);
        return () => {
          this.menuListeners.delete(listener);
        };
      },
      onAuthorityLost: () => () => undefined,
    };
  }

  private dispatch(step: Exclude<WindowStep, { readonly kind: "settleEverything" }>): void {
    switch (step.kind) {
      case "deliver":
      case "deliverNamed":
        this.deliver(step);
        return;
      case "humanType":
        this.humanType(step);
        return;
      case "editorReportsViewport":
        this.reportViewportIfDue();
        return;
      case "compositionStart":
      case "compositionEnd":
        this.setComposing(step.kind === "compositionStart");
        return;
      case "humanMenu":
        this.humanMenu(step);
        return;
      case "humanResolveConflict":
        this.humanResolveConflict(step);
        return;
      case "agentEdit":
      case "agentOpen":
      case "agentSave":
        this.runAgentProgram(this.agentProgram(step));
        return;
      case "externalWrite": {
        const filePath = this.filePaths[step.file]!;
        this.model.recordFileReplacedFromOutside(filePathToDocumentUri(filePath));
        this.host.disk.writeNow(filePath, step.content);
        return;
      }
    }
  }

  private agentProgram(step: StepOf<"agentEdit" | "agentOpen" | "agentSave">): Promise<unknown> {
    if (step.kind === "agentEdit") {
      return this.agentEdit(step);
    }
    const filePath = this.filePaths[step.file]!;
    if (step.kind === "agentOpen") {
      return this.wire.callFromAgent("openFile", {
        path: filePath,
        line: step.line,
        activate: true,
      });
    }
    return this.wire.callFromAgent("saveBuffer", { uri: filePathToDocumentUri(filePath) });
  }

  private deliver(step: StepOf<"deliver" | "deliverNamed">): void {
    const { scheduler } = this.host;
    const delivered =
      step.kind === "deliver"
        ? scheduler.deliverFromReadyLane(step.laneFraction)
        : scheduler.deliverOldestReadyLabelled(step.label);
    requireRule(
      step.kind === "deliver" || step.onlyIfReady === true || delivered !== undefined,
      () =>
        `This scenario expects "${step.kind === "deliverNamed" ? step.label : ""}" to be next in a queue, but the queues hold: ${scheduler.readyLabels().join(", ")}. The messages a step sends have changed; record the scenario again.`,
    );
    if (delivered !== undefined) {
      this.logDelivery(delivered);
      this.recordStep({ kind: "deliverNamed", clockAdvanceMs: 0, label: delivered });
    }
  }

  private setComposing(composing: boolean): void {
    const controller = this.window?.controller;
    if (!controller || controller.isComposing === composing) {
      return;
    }
    if (composing) {
      controller.beginComposition();
    } else {
      controller.endComposition();
    }
  }

  private humanType(step: StepOf<"humanType">): void {
    const controller = this.window?.controller;
    if (!controller) {
      return;
    }
    const offset = Math.floor(step.positionFraction * (controller.text.length + 1));
    const typed = step.newline ? "\n" : String.fromCharCode(this.nextHumanCharacter++);
    if (!controller.applyLocalReplace(offset, offset, typed)) {
      return;
    }
    if (!step.newline) {
      this.model.recordHumanTyped(controller.uri, typed);
    }
    this.window?.surface?.onSelectionChange(controller.selection);
  }

  private humanMenu(step: StepOf<"humanMenu">): void {
    const shownUri = this.window?.status?.uri;
    if ((step.menu === "undo" || step.menu === "redo") && shownUri !== undefined) {
      this.model.recordHistoryOrReloadRequested(shownUri);
    }
    for (const listener of this.menuListeners) {
      listener(step.menu);
    }
  }

  private humanResolveConflict(step: StepOf<"humanResolveConflict">): void {
    const status = this.window?.status;
    if (!status?.hasDiskConflict || status.uri === undefined) {
      return;
    }
    if (step.resolution === "reload_disk") {
      this.model.recordHistoryOrReloadRequested(status.uri);
    }
    void this.window?.session.resolveDiskConflict(step.resolution);
  }

  private runAgentProgram(program: Promise<unknown>): void {
    program.catch((error: unknown) => {
      if (error instanceof BrokenRule) {
        this.failureOutsideDelivery ??= error;
      }
    });
  }

  private async agentEdit(step: StepOf<"agentEdit">): Promise<void> {
    const filePath = this.filePaths[step.file]!;
    const uri = filePathToDocumentUri(filePath);
    let snapshot = await this.wire.callFromAgent<BufferSnapshot | null>("getBufferSnapshot", {
      uri,
    });
    if (!snapshot) {
      await this.wire.callFromAgent("openFile", { path: filePath, activate: false });
      snapshot = await this.wire.callFromAgent<BufferSnapshot | null>("getBufferSnapshot", { uri });
    }
    if (!snapshot) {
      return;
    }
    const insert = String.fromCharCode(this.nextAgentCharacter++);
    await this.wire.callFromAgent("editBuffer", {
      uri,
      loadId: snapshot.summary.loadId,
      baseRev: snapshot.summary.rev,
      edits: [buildAgentEdit(snapshot.content, step, insert)],
    });
  }
}
