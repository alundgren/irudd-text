import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { vi } from "vite-plus/test";
import type { DesktopBridge, MenuAction } from "../../apps/desktop/src/ipc.contract.ts";
import {
  DesktopSession,
  type DesktopSessionStatus,
  type MountSurfaceOptions,
} from "../../apps/desktop/src/renderer/desktop-session.ts";
import {
  AuthorityService,
  dispatchAuthorityMethod,
  documentUriToFilePath,
  filePathToDocumentUri,
  type AuthorityEvent,
  type StructuredBufferEdit,
} from "../../packages/authority/src/index.ts";
import { HUMAN_ACTOR_ID, type DocumentUri } from "../../packages/core/src/index.ts";
import type { EditorController } from "../../packages/editor-view/src/index.ts";
import { DeliveryScheduler } from "./delivery-scheduler.ts";
import { InvariantViolation, requireInvariant } from "./fuzz-runner.ts";
import { quote, withUnixLineEndings } from "./fuzz-text.ts";
import { ScheduledDisk } from "./scheduled-disk.ts";
import { SESSION_FUZZ_FILE_COUNT, type SessionFuzzAction } from "./session-fuzz-actions.ts";

const AGENT_ACTOR_ID = "agent:fuzz:1";
const RENDERER_REQUESTS = "1 renderer to authority";
const RENDERER_REPLIES = "2 authority replies to renderer";
const RENDERER_EVENTS = "3 authority events to renderer";
const AGENT_REQUESTS = "4 agent to authority";
const AGENT_REPLIES = "5 authority replies to agent";
const INITIAL_FILE_CONTENT = "one\ntwo\nthree\n";
const FIRST_HUMAN_CHARACTER = 0x4e00;
const FIRST_AGENT_CHARACTER = 0x3041;
const FUZZ_CLOCK_START_MS = Date.UTC(2026, 0, 1);
const MAX_DELIVERIES_TO_SETTLE = 5_000;
const MAX_LOGGED_DELIVERIES = 80;

type ActionOf<Kind extends SessionFuzzAction["kind"]> = Extract<
  SessionFuzzAction,
  { readonly kind: Kind }
>;
type BufferSnapshot = NonNullable<ReturnType<AuthorityService["getBufferSnapshot"]>>;

function throughTheWire<Value>(value: Value): Value {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as Value);
}

function settleMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function buildAgentEdit(
  baseText: string,
  action: ActionOf<"agentEdit">,
  insert: string,
): StructuredBufferEdit {
  const lineOccurringOnce = baseText
    .split("\n")
    .find((line) => line.length > 0 && baseText.split(line).length === 2);
  if (action.asLineMatch && lineOccurringOnce !== undefined) {
    return { kind: "match", oldText: lineOccurringOnce, newText: `${lineOccurringOnce}${insert}` };
  }
  const offset = Math.floor(action.positionFraction * (baseText.length + 1));
  return { kind: "replace", text: baseText.slice(0, offset) + insert + baseText.slice(offset) };
}

export class SessionFuzzWorld {
  private readonly scheduler = new DeliveryScheduler();
  private readonly disk = new ScheduledDisk(this.scheduler);
  private readonly eventListeners = new Set<(event: AuthorityEvent) => void>();
  private readonly menuListeners = new Set<(action: MenuAction) => void>();
  private readonly charactersThatMustSurvive = new Map<DocumentUri, Set<string>>();
  private readonly buffersWhereTypingMayBeReplaced = new Set<DocumentUri>();
  private readonly root: string;
  private readonly filePaths: readonly string[];
  private readonly authority: AuthorityService;
  private session: DesktopSession | undefined;
  private controller: EditorController | undefined;
  private surfaceOptions: MountSurfaceOptions | undefined;
  private latestStatus: DesktopSessionStatus | undefined;
  private clockMs = FUZZ_CLOCK_START_MS;
  private eventsProduced = 0;
  private eventsDelivered = 0;
  private nextHumanCharacter = FIRST_HUMAN_CHARACTER;
  private nextAgentCharacter = FIRST_AGENT_CHARACTER;
  private failureOutsideDelivery: unknown;
  private viewportReportIsDue = false;
  private bufferActivatedLast: DocumentUri | undefined;
  private readonly deliveryLog: string[] = [];
  private readonly performedSteps: SessionFuzzAction[] = [];
  private clockAdvanceNotYetRecordedMs = 0;

  private constructor(root: string) {
    this.root = root;
    this.filePaths = Array.from({ length: SESSION_FUZZ_FILE_COUNT }, (_, index) =>
      path.join(root, `file-${index}.txt`),
    );
    for (const filePath of this.filePaths) {
      this.disk.writeNow(filePath, INITIAL_FILE_CONTENT);
    }
    this.authority = new AuthorityService({
      stateDir: path.join(root, "state"),
      diskFiles: this.disk.diskFiles,
      watchFile: (filePath, onChange) => this.disk.watchFile(filePath, onChange),
    });
    this.authority.subscribe((event) => {
      this.eventsProduced++;
      if (event.kind === "active_buffer_changed") {
        this.bufferActivatedLast = event.uri;
      }
      const wireEvent = throughTheWire(event);
      this.scheduler.enqueue(RENDERER_EVENTS, {
        label: `event ${event.kind}`,
        deliver: () => {
          this.eventsDelivered++;
          for (const listener of this.eventListeners) {
            listener(wireEvent);
          }
        },
      });
    });
  }

  static async create(): Promise<SessionFuzzWorld> {
    vi.useFakeTimers({ toFake: ["Date"] });
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "irudd-schedule-")));
    const world = new SessionFuzzWorld(root);
    const opening = dispatchAuthorityMethod(world.authority, HUMAN_ACTOR_ID, "openFile", {
      path: world.filePaths[0],
    });
    await world.deliverEverything();
    await opening;

    const session = new DesktopSession({
      bridge: world.createBridge(),
      mountSurface: (options) => world.mountSurface(options),
      onStatusChange: (status) => {
        world.latestStatus = status;
      },
    });
    world.session = session;
    const initializing = session.init();
    await world.deliverEverything();
    await initializing;
    return world;
  }

  async dispose(): Promise<void> {
    this.session?.dispose();
    this.authority.close();
    await fs.rm(this.root, { recursive: true, force: true }).catch(() => undefined);
    vi.useRealTimers();
  }

  async perform(action: SessionFuzzAction): Promise<void> {
    this.clockMs += action.clockAdvanceMs;
    vi.setSystemTime(this.clockMs);
    if (action.kind === "settleEverything") {
      this.clockAdvanceNotYetRecordedMs += action.clockAdvanceMs;
      this.recordStep(action);
      await this.deliverEverything();
      if (!this.controller?.isComposing) {
        this.checkSettledRules();
      }
    } else {
      const isDelivery = action.kind === "deliver" || action.kind === "deliverNamed";
      this.clockAdvanceNotYetRecordedMs += action.clockAdvanceMs;
      if (!isDelivery) {
        this.deliveryLog.push(`-- ${action.kind} --`);
        this.recordStep(action);
      }
      this.dispatch(action);
      await settleMicrotasks();
    }
    this.throwFailureOutsideDelivery();
  }

  async finish(): Promise<void> {
    if (this.controller?.isComposing) {
      this.controller.endComposition();
    }
    await this.deliverEverything();
    this.checkSettledRules();

    const status = this.requireStatus();
    if (status.uri === undefined || documentUriToFilePath(status.uri) === undefined) {
      return;
    }
    if (status.hasDiskConflict) {
      void this.session?.resolveDiskConflict("keep_buffer");
      await this.deliverEverything();
    }
    this.session?.runMenuAction("save");
    await this.deliverEverything();
    this.checkSettledRules();

    const afterSave = this.requireStatus();
    const savedText = this.controller?.text.toString();
    const diskText = withUnixLineEndings(
      this.disk.contentOf(documentUriToFilePath(status.uri)!) ?? "",
    );
    requireInvariant(
      !afterSave.dirty && !afterSave.hasDiskConflict && diskText === savedText,
      () =>
        `After everything settled, one more save had to leave the file equal to the editor text ${quote(savedText)}. File: ${quote(diskText)}, dirty=${afterSave.dirty}, conflict=${afterSave.hasDiskConflict}, message=${quote(afterSave.message)}.`,
    );
  }

  stepsWithNamedDeliveries(): readonly SessionFuzzAction[] {
    return this.performedSteps;
  }

  private recordStep(action: SessionFuzzAction): void {
    this.performedSteps.push({ ...action, clockAdvanceMs: this.clockAdvanceNotYetRecordedMs });
    this.clockAdvanceNotYetRecordedMs = 0;
  }

  recentDeliveries(): readonly string[] {
    return this.deliveryLog.slice(-MAX_LOGGED_DELIVERIES);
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
    await settleMicrotasks();
    for (let count = 0; count < MAX_DELIVERIES_TO_SETTLE; count++) {
      const delivered = this.scheduler.deliverOldestReady();
      this.logDelivery(delivered);
      if (delivered !== undefined) {
        await settleMicrotasks();
        continue;
      }
      requireInvariant(
        this.scheduler.pendingCount === 0,
        () => `Deliveries are stuck: ${this.scheduler.pendingLabels().join(", ")}.`,
      );
      if (this.reportViewportIfDue()) {
        await settleMicrotasks();
        continue;
      }
      if (!this.controller?.isComposing) {
        this.buffersWhereTypingMayBeReplaced.clear();
      }
      return;
    }
    throw new InvariantViolation(
      `The system did not settle within ${MAX_DELIVERIES_TO_SETTLE} deliveries. Still pending: ${this.scheduler.pendingLabels().slice(0, 8).join(", ")}.`,
    );
  }

  private reportViewportIfDue(): boolean {
    if (!this.viewportReportIsDue || !this.controller || !this.surfaceOptions) {
      return false;
    }
    this.viewportReportIsDue = false;
    this.deliveryLog.push("-- the editor reports its viewport --");
    this.surfaceOptions.onViewportChange(
      this.controller.buildViewportSnapshot(1, this.controller.text.lines),
    );
    return true;
  }

  private requireStatus(): DesktopSessionStatus {
    requireInvariant(this.latestStatus !== undefined, () => "The session never reported a status.");
    return this.latestStatus;
  }

  private checkSettledRules(): void {
    const status = this.requireStatus();
    const controller = this.controller;
    requireInvariant(
      status.uri !== undefined && controller !== undefined && controller.uri === status.uri,
      () => `The session shows ${status.uri} but the editor holds ${controller?.uri}.`,
    );
    const activatedLast = this.bufferActivatedLast;
    requireInvariant(
      activatedLast === undefined || activatedLast === status.uri,
      () =>
        `The buffer that was opened or created last is ${activatedLast} but the window shows ${status.uri}.`,
    );
    const activeUri = this.authority.getEditorState().activeUri;
    requireInvariant(
      activeUri === status.uri,
      () => `The authority's active buffer is ${activeUri} but the window shows ${status.uri}.`,
    );
    const snapshot = this.authority.getBufferSnapshot(status.uri);
    requireInvariant(
      snapshot !== undefined,
      () => `The window shows ${status.uri}, which is closed.`,
    );

    const editorText = controller.text.toString();
    requireInvariant(
      editorText === snapshot.content &&
        controller.rev === snapshot.summary.rev &&
        !controller.hasPendingEdits &&
        controller.queuedRemoteCount === 0,
      () =>
        `The editor and the authority disagree after everything was delivered. Editor: ${quote(editorText)} at rev ${controller.rev} (pending edits: ${controller.hasPendingEdits}, queued commits: ${controller.queuedRemoteCount}). Authority: ${quote(snapshot.content)} at rev ${snapshot.summary.rev}.`,
    );
    requireInvariant(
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
    const diskText = withUnixLineEndings(this.disk.contentOf(filePath) ?? "");
    requireInvariant(
      snapshot.summary.dirty === (snapshot.content !== diskText),
      () =>
        `With every file change noticed, dirty=${snapshot.summary.dirty} but the buffer holds ${quote(snapshot.content)} and the file holds ${quote(diskText)}.`,
    );
  }

  private checkTypedCharactersSurvived(): void {
    for (const [uri, characters] of this.charactersThatMustSurvive) {
      const content = this.authority.getBufferSnapshot(uri)?.content;
      if (content === undefined) {
        continue;
      }
      for (const character of characters) {
        requireInvariant(
          content.includes(character),
          () =>
            `The human typed ${quote(character)} into ${path.basename(uri)} and nothing since should have removed it, but the buffer holds ${quote(content)}.`,
        );
      }
    }
  }

  private callFromRenderer<Result>(method: string, params: unknown): Promise<Result> {
    return new Promise<Result>((resolve, reject) => {
      const wireParams = throughTheWire(params);
      const reply = (settle: () => void): void => {
        const eventsProducedBeforeReply = this.eventsProduced;
        this.scheduler.enqueue(RENDERER_REPLIES, {
          label: `reply to renderer for ${method}`,
          isReady: () => this.eventsDelivered >= eventsProducedBeforeReply,
          deliver: settle,
        });
      };
      this.scheduler.enqueue(RENDERER_REQUESTS, {
        label: `renderer calls ${method}`,
        deliver: () => {
          dispatchAuthorityMethod(this.authority, HUMAN_ACTOR_ID, method, wireParams).then(
            (result) => {
              reply(() => {
                resolve(throughTheWire(result) as Result);
              });
            },
            (error: unknown) => {
              reply(() => {
                reject(error instanceof Error ? error : new Error(String(error)));
              });
            },
          );
        },
      });
    });
  }

  private callFromAgent<Result>(method: string, params: unknown): Promise<Result> {
    return new Promise<Result>((resolve, reject) => {
      const wireParams = throughTheWire(params);
      this.scheduler.enqueue(AGENT_REQUESTS, {
        label: `agent calls ${method}`,
        deliver: () => {
          dispatchAuthorityMethod(this.authority, AGENT_ACTOR_ID, method, wireParams).then(
            (result) => {
              this.scheduler.enqueue(AGENT_REPLIES, {
                label: `reply to agent for ${method}`,
                deliver: () => {
                  resolve(throughTheWire(result) as Result);
                },
              });
            },
            (error: unknown) => {
              this.scheduler.enqueue(AGENT_REPLIES, {
                label: `error reply to agent for ${method}`,
                deliver: () => {
                  reject(error instanceof Error ? error : new Error(String(error)));
                },
              });
            },
          );
        },
      });
    });
  }

  private createBridge(): DesktopBridge {
    return {
      getEditorState: () => this.callFromRenderer("getEditorState", {}),
      createUntitled: (content) => this.callFromRenderer("createUntitled", { content }),
      getBufferSnapshot: (uri) => this.callFromRenderer("getBufferSnapshot", { uri }),
      applyRawChanges: (options) => this.callFromRenderer("applyRawChanges", options),
      saveBuffer: (uri, options) =>
        this.callFromRenderer("saveBuffer", { uri, force: options?.force }),
      undo: (uri) => this.callFromRenderer("undo", { uri }),
      redo: (uri) => this.callFromRenderer("redo", { uri }),
      resolveDiskConflict: (uri, resolution) =>
        this.callFromRenderer("resolveDiskConflict", { uri, resolution }),
      updateSelection: async (uri, selection) => {
        await this.callFromRenderer("updateSelection", { uri, selection });
      },
      updateViewport: async (snapshot) => {
        await this.callFromRenderer("updateViewport", snapshot);
      },
      openFileDialog: () => Promise.resolve(null),
      onAuthorityEvent: (listener) => {
        this.eventListeners.add(listener);
        return () => {
          this.eventListeners.delete(listener);
        };
      },
      onMenuAction: (listener) => {
        this.menuListeners.add(listener);
        return () => {
          this.menuListeners.delete(listener);
        };
      },
      onAuthorityLost: () => () => undefined,
    };
  }

  private mountSurface(options: MountSurfaceOptions) {
    const { controller } = options;
    this.controller = controller;
    this.surfaceOptions = options;
    this.viewportReportIsDue = true;
    return {
      focus: () => undefined,
      receiveCommit: (commit: Parameters<EditorController["receiveAuthorityCommit"]>[0]) => {
        controller.receiveAuthorityCommit(commit);
      },
      resync: (...resyncArguments: Parameters<EditorController["resync"]>) => {
        controller.resync(...resyncArguments);
      },
      revealSelection: () => undefined,
      refresh: () => undefined,
      destroy: () => undefined,
    };
  }

  private dispatch(
    action: Exclude<SessionFuzzAction, { readonly kind: "settleEverything" }>,
  ): void {
    switch (action.kind) {
      case "deliver":
      case "deliverNamed":
        this.deliver(action);
        return;
      case "humanType":
        this.humanType(action);
        return;
      case "editorReportsViewport":
        this.reportViewportIfDue();
        return;
      case "compositionStart":
      case "compositionEnd":
        this.setComposing(action.kind === "compositionStart");
        return;
      case "humanMenu":
        this.humanMenu(action);
        return;
      case "humanResolveConflict":
        this.humanResolveConflict(action);
        return;
      case "agentEdit":
      case "agentOpen":
      case "agentSave":
        this.runAgentProgram(this.agentProgram(action));
        return;
      case "externalWrite": {
        const filePath = this.filePaths[action.file]!;
        this.charactersThatMustSurvive.delete(filePathToDocumentUri(filePath));
        this.disk.writeNow(filePath, action.content);
        return;
      }
    }
  }

  private agentProgram(
    action: ActionOf<"agentEdit" | "agentOpen" | "agentSave">,
  ): Promise<unknown> {
    if (action.kind === "agentEdit") {
      return this.agentEdit(action);
    }
    const filePath = this.filePaths[action.file]!;
    if (action.kind === "agentOpen") {
      return this.callFromAgent("openFile", { path: filePath, line: action.line, activate: true });
    }
    return this.callFromAgent("saveBuffer", { uri: filePathToDocumentUri(filePath) });
  }

  private deliver(action: ActionOf<"deliver" | "deliverNamed">): void {
    const delivered =
      action.kind === "deliver"
        ? this.scheduler.deliverFromReadyLane(action.laneFraction)
        : this.scheduler.deliverOldestReadyLabelled(action.label);
    requireInvariant(
      action.kind === "deliver" || action.onlyIfReady === true || delivered !== undefined,
      () =>
        `This scenario expects "${action.kind === "deliverNamed" ? action.label : ""}" to be next in a queue, but the queues hold: ${this.scheduler.readyLabels().join(", ")}. The messages a step sends have changed; record the scenario again.`,
    );
    if (delivered !== undefined) {
      this.logDelivery(delivered);
      this.recordStep({ kind: "deliverNamed", clockAdvanceMs: 0, label: delivered });
    }
  }

  private setComposing(composing: boolean): void {
    if (!this.controller || this.controller.isComposing === composing) {
      return;
    }
    if (composing) {
      this.controller.beginComposition();
    } else {
      this.controller.endComposition();
    }
  }

  private humanType(action: ActionOf<"humanType">): void {
    const controller = this.controller;
    if (!controller) {
      return;
    }
    const offset = Math.floor(action.positionFraction * (controller.text.length + 1));
    const typed = action.newline ? "\n" : String.fromCharCode(this.nextHumanCharacter++);
    if (!controller.applyLocalReplace(offset, offset, typed)) {
      return;
    }
    if (!action.newline && !this.buffersWhereTypingMayBeReplaced.has(controller.uri)) {
      const characters = this.charactersThatMustSurvive.get(controller.uri) ?? new Set();
      characters.add(typed);
      this.charactersThatMustSurvive.set(controller.uri, characters);
    }
    this.surfaceOptions?.onSelectionChange(controller.selection);
  }

  private humanMenu(action: ActionOf<"humanMenu">): void {
    const shownUri = this.latestStatus?.uri;
    if ((action.menu === "undo" || action.menu === "redo") && shownUri !== undefined) {
      this.charactersThatMustSurvive.delete(shownUri);
      this.buffersWhereTypingMayBeReplaced.add(shownUri);
    }
    for (const listener of this.menuListeners) {
      listener(action.menu);
    }
  }

  private humanResolveConflict(action: ActionOf<"humanResolveConflict">): void {
    const status = this.latestStatus;
    if (!status?.hasDiskConflict || status.uri === undefined) {
      return;
    }
    if (action.resolution === "reload_disk") {
      this.charactersThatMustSurvive.delete(status.uri);
      this.buffersWhereTypingMayBeReplaced.add(status.uri);
    }
    void this.session?.resolveDiskConflict(action.resolution);
  }

  private runAgentProgram(program: Promise<unknown>): void {
    program.catch((error: unknown) => {
      if (error instanceof InvariantViolation) {
        this.failureOutsideDelivery ??= error;
      }
    });
  }

  private async agentEdit(action: ActionOf<"agentEdit">): Promise<void> {
    const filePath = this.filePaths[action.file]!;
    const uri = filePathToDocumentUri(filePath);
    let snapshot = await this.callFromAgent<BufferSnapshot | null>("getBufferSnapshot", { uri });
    if (!snapshot) {
      await this.callFromAgent("openFile", { path: filePath, activate: false });
      snapshot = await this.callFromAgent<BufferSnapshot | null>("getBufferSnapshot", { uri });
    }
    if (!snapshot) {
      return;
    }
    const insert = String.fromCharCode(this.nextAgentCharacter++);
    await this.callFromAgent("editBuffer", {
      uri,
      loadId: snapshot.summary.loadId,
      baseRev: snapshot.summary.rev,
      edits: [buildAgentEdit(snapshot.content, action, insert)],
    });
  }
}
