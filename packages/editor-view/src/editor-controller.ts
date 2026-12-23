import {
  applyLocalReplicaEdit,
  clampSelection,
  createChangeSet,
  createOptimisticReplica,
  createSelection,
  hasPendingReplicaEdits,
  normalizeSelection,
  queueReplicaBarrier,
  reconcileCommitWithDisplayChange,
  resyncReplica,
  setReplicaSelection,
  takeOutboundReplicaEdit,
  takeReplicaBarrier,
  type ChangeSet,
  type DocumentUri,
  type OptimisticReplica,
  type OutboundLocalEdit,
  type SelectionRange,
  type Text,
  type TextChange,
  type ViewportLine,
  type ViewportSnapshot,
} from "@irudd-text/core";
import {
  snapToCodePointBoundary,
  stepBackwardCodePoint,
  stepForwardCodePoint,
} from "./code-point.ts";

export interface IncomingCommit {
  readonly rev: number;
  readonly clientEditId?: string | undefined;
  readonly changes: readonly TextChange[];
}

export interface EditorControllerOptions {
  readonly uri: DocumentUri;
  readonly content: string;
  readonly rev: number;
  readonly selection?: SelectionRange | undefined;
  readonly readOnly?: boolean | undefined;
  readonly sessionPrefix: string;
  readonly onSendEdit: (edit: OutboundLocalEdit) => void;
  readonly onRequestResync: () => void;
  readonly onTextChange?: ((change: ChangeSet | undefined) => void) | undefined;
}

interface QueuedOrderedAction {
  readonly id: string;
  readonly run: () => Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

export class EditorController {
  private currentUri: DocumentUri;
  private readOnlyFlag: boolean;
  private readonly sessionPrefix: string;
  private readonly onSendEdit: (edit: OutboundLocalEdit) => void;
  private readonly onRequestResync: () => void;
  private readonly onTextChange: (change: ChangeSet | undefined) => void;
  private replica: OptimisticReplica;
  private composing = false;
  private queuedCommits: IncomingCommit[] = [];
  private pendingResync:
    | { readonly content: string; readonly rev: number; readonly selection?: SelectionRange }
    | undefined;
  private readonly settleWaiters: Array<() => void> = [];
  private readonly queuedActions = new Map<string, QueuedOrderedAction>();
  private inFlightAction: QueuedOrderedAction | undefined;
  private nextEditSequence = 1;
  private nextActionSequence = 1;

  constructor(options: EditorControllerOptions) {
    this.currentUri = options.uri;
    this.readOnlyFlag = options.readOnly ?? false;
    this.sessionPrefix = options.sessionPrefix;
    this.onSendEdit = options.onSendEdit;
    this.onRequestResync = options.onRequestResync;
    this.onTextChange = options.onTextChange ?? (() => undefined);
    this.replica = createOptimisticReplica(options.content, options.rev, options.selection);
  }

  get uri(): DocumentUri {
    return this.currentUri;
  }

  moveTo(uri: DocumentUri): void {
    this.currentUri = uri;
  }

  get readOnly(): boolean {
    return this.readOnlyFlag;
  }

  get text(): Text {
    return this.replica.displayText;
  }

  get rev(): number {
    return this.replica.baseRev;
  }

  get selection(): SelectionRange {
    return this.replica.selection;
  }

  get isComposing(): boolean {
    return this.composing;
  }

  get queuedRemoteCount(): number {
    return this.queuedCommits.length;
  }

  get hasPendingEdits(): boolean {
    return (
      this.replica.inFlight !== undefined ||
      this.replica.pending.length > 0 ||
      this.inFlightAction !== undefined
    );
  }

  get hasUnconfirmedLocalEdits(): boolean {
    return hasPendingReplicaEdits(this.replica);
  }

  setReadOnly(readOnly: boolean): void {
    this.readOnlyFlag = readOnly;
  }

  whenSettled(): Promise<void> {
    if (!this.hasPendingEdits) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.settleWaiters.push(resolve);
    });
  }

  enqueueOrderedAction(run: () => Promise<void>): Promise<void> {
    const id = String(this.nextActionSequence++);
    return new Promise<void>((resolve, reject) => {
      this.queuedActions.set(id, { id, run, resolve, reject });
      this.replica = queueReplicaBarrier(this.replica, id);
      if (!this.composing) {
        this.flushOutbound();
      }
    });
  }

  setSelection(selection: SelectionRange): void {
    const content = this.text;
    const snapped = createSelection(
      snapToCodePointBoundary(content, selection.anchor),
      snapToCodePointBoundary(content, selection.head),
    );
    this.replica = setReplicaSelection(this.replica, snapped);
  }

  moveToLineColumn(line: number, column = 1): void {
    const clampedLine = Math.max(1, Math.min(this.text.lines, Math.trunc(line)));
    const info = this.text.line(clampedLine);
    const clampedCol = Math.max(0, Math.min(info.text.length, Math.trunc(column - 1)));
    const offset = snapToCodePointBoundary(this.text, info.from + clampedCol);
    this.setSelection(createSelection(offset, offset));
  }

  selectAll(): void {
    this.replica = setReplicaSelection(this.replica, createSelection(0, this.text.length));
  }

  getSelectedText(): string {
    const normalized = normalizeSelection(this.replica.selection);
    return this.text.slice(normalized.from, normalized.to);
  }

  beginComposition(): void {
    this.composing = true;
  }

  endComposition(): boolean {
    this.composing = false;
    let hadPendingWork = false;
    if (this.pendingResync) {
      const target = this.pendingResync;
      const commitsAfterResync = this.queuedCommits.filter((commit) => commit.rev > target.rev);
      this.pendingResync = undefined;
      this.queuedCommits = [];
      this.replica = resyncReplica(
        target.content,
        target.rev,
        target.selection ?? this.replica.selection,
      );
      this.onTextChange(undefined);
      for (const commit of commitsAfterResync) {
        this.applyCommitNow(commit);
      }
      this.dropQueuedActions();
      this.notifySettledIfIdle();
      return true;
    }
    if (this.queuedCommits.length > 0) {
      hadPendingWork = true;
      const pending = this.queuedCommits;
      this.queuedCommits = [];
      for (const commit of pending) {
        this.applyCommitNow(commit);
      }
    }
    this.flushOutbound();
    this.notifySettledIfIdle();
    return hadPendingWork;
  }

  applyLocalReplace(
    from: number,
    to: number,
    insert: string,
    selectionAfter?: SelectionRange,
  ): boolean {
    if (this.readOnlyFlag) {
      return false;
    }
    const clampedFrom = Math.max(0, Math.min(this.text.length, from));
    const clampedTo = Math.max(clampedFrom, Math.min(this.text.length, to));
    const normalizedInsert = insert.replace(/\r\n/g, "\n");
    const nextCaret = clampedFrom + normalizedInsert.length;
    const targetSelection = selectionAfter ?? createSelection(nextCaret, nextCaret);

    const applied = applyLocalReplicaEdit(this.replica, {
      changes: [{ from: clampedFrom, to: clampedTo, insert: normalizedInsert }],
      selectionAfter: targetSelection,
    });
    this.replica = applied.replica;
    this.onTextChange(applied.changeSet);
    if (!this.composing) {
      this.flushOutbound();
    }
    return true;
  }

  replaceSelection(insert: string): boolean {
    const normalized = normalizeSelection(this.replica.selection);
    return this.applyLocalReplace(normalized.from, normalized.to, insert);
  }

  deleteBackward(): boolean {
    const normalized = normalizeSelection(this.replica.selection);
    if (normalized.from !== normalized.to) {
      return this.applyLocalReplace(normalized.from, normalized.to, "");
    }
    if (normalized.from === 0) {
      return false;
    }
    const prev = stepBackwardCodePoint(this.text, normalized.from);
    return this.applyLocalReplace(prev, normalized.from, "");
  }

  deleteForward(): boolean {
    const normalized = normalizeSelection(this.replica.selection);
    if (normalized.from !== normalized.to) {
      return this.applyLocalReplace(normalized.from, normalized.to, "");
    }
    if (normalized.to >= this.text.length) {
      return false;
    }
    const next = stepForwardCodePoint(this.text, normalized.to);
    return this.applyLocalReplace(normalized.to, next, "");
  }

  moveCaretTo(offset: number, extendSelection: boolean): void {
    const head = snapToCodePointBoundary(this.text, offset);
    this.setSelection(
      createSelection(extendSelection ? this.replica.selection.anchor : head, head),
    );
  }

  deleteTo(offset: number): boolean {
    const { from, to } = normalizeSelection(this.replica.selection);
    if (from !== to) {
      return this.applyLocalReplace(from, to, "");
    }
    return (
      offset !== from && this.applyLocalReplace(Math.min(from, offset), Math.max(from, offset), "")
    );
  }

  moveCaretHorizontal(direction: -1 | 1, extendSelection: boolean): void {
    const current = this.replica.selection;
    if (!extendSelection && current.anchor !== current.head) {
      const normalized = normalizeSelection(current);
      const target = direction < 0 ? normalized.from : normalized.to;
      this.setSelection(createSelection(target, target));
      return;
    }
    const content = this.text;
    const nextHead =
      direction < 0
        ? stepBackwardCodePoint(content, current.head)
        : stepForwardCodePoint(content, current.head);
    this.setSelection(createSelection(extendSelection ? current.anchor : nextHead, nextHead));
  }

  moveCaretVertical(lineDelta: number, extendSelection: boolean): void {
    const current = this.replica.selection;
    const currentLine = this.text.lineAt(current.head);
    const column = current.head - currentLine.from;
    const targetLineNumber = Math.max(1, Math.min(this.text.lines, currentLine.number + lineDelta));
    const targetLine = this.text.line(targetLineNumber);
    const rawHead = targetLine.from + Math.min(column, targetLine.text.length);
    const nextHead = snapToCodePointBoundary(this.text, rawHead);
    this.setSelection(createSelection(extendSelection ? current.anchor : nextHead, nextHead));
  }

  moveCaretLineBoundary(boundary: "start" | "end", extendSelection: boolean): void {
    const current = this.replica.selection;
    const line = this.text.lineAt(current.head);
    const nextHead = boundary === "start" ? line.from : line.to;
    this.setSelection(createSelection(extendSelection ? current.anchor : nextHead, nextHead));
  }

  receiveAuthorityCommit(commit: IncomingCommit): boolean {
    if (this.composing) {
      this.queuedCommits.push(commit);
      return false;
    }
    this.applyCommitNow(commit);
    this.flushOutbound();
    this.notifySettledIfIdle();
    return true;
  }

  resync(content: string, rev: number, selection?: SelectionRange): void {
    if (this.composing) {
      this.pendingResync = { content, rev, selection };
      return;
    }
    this.queuedCommits = [];
    this.pendingResync = undefined;
    this.replica = resyncReplica(content, rev, selection ?? this.replica.selection);
    this.onTextChange(undefined);
    this.dropQueuedActions();
    this.notifySettledIfIdle();
  }

  buildViewportSnapshot(firstVisibleLine: number, lastVisibleLine: number): ViewportSnapshot {
    const clampedFirst = Math.max(1, Math.min(this.text.lines, firstVisibleLine));
    const clampedLast = Math.max(clampedFirst, Math.min(this.text.lines, lastVisibleLine));
    const visibleLines: ViewportLine[] = [];
    for (let lineNumber = clampedFirst; lineNumber <= clampedLast; lineNumber++) {
      const info = this.text.line(lineNumber);
      visibleLines.push({ number: info.number, text: info.text });
    }
    const clampedHead = clampSelection(this.replica.selection, this.text.length).head;
    const cursorLineInfo = this.text.lineAt(clampedHead);
    return {
      uri: this.uri,
      rev: this.replica.baseRev,
      firstVisibleLine: clampedFirst,
      lastVisibleLine: clampedLast,
      cursorLine: cursorLineInfo.number,
      cursorColumn: clampedHead - cursorLineInfo.from + 1,
      selection: this.replica.selection,
      visibleLines,
    };
  }

  private applyCommitNow(commit: IncomingCommit): void {
    if (commit.rev <= this.replica.baseRev) {
      return;
    }
    if (commit.rev !== this.replica.baseRev + 1) {
      this.onRequestResync();
      return;
    }
    const changeSet = createChangeSet(this.replica.baseText.length, commit.changes);
    const { replica, displayChange } = reconcileCommitWithDisplayChange(this.replica, {
      rev: commit.rev,
      clientEditId: commit.clientEditId,
      changeSet,
    });
    this.replica = replica;
    if (displayChange) {
      this.onTextChange(displayChange);
    }
  }

  private flushOutbound(): void {
    if (
      this.composing ||
      this.inFlightAction !== undefined ||
      this.replica.inFlight !== undefined
    ) {
      return;
    }
    const clientEditId = `${this.sessionPrefix}-${this.nextEditSequence}`;
    const taken = takeOutboundReplicaEdit(this.replica, clientEditId);
    if (taken.outbound) {
      this.nextEditSequence++;
      this.replica = taken.replica;
      this.onSendEdit(taken.outbound);
      return;
    }
    const barrier = takeReplicaBarrier(this.replica);
    if (barrier.barrierId === undefined) {
      return;
    }
    this.replica = barrier.replica;
    const entry = this.queuedActions.get(barrier.barrierId);
    if (!entry) {
      this.flushOutbound();
      return;
    }
    this.queuedActions.delete(barrier.barrierId);
    this.startInFlightAction(entry);
  }

  private startInFlightAction(entry: QueuedOrderedAction): void {
    this.inFlightAction = entry;
    let execution: Promise<void>;
    try {
      execution = Promise.resolve(entry.run());
    } catch (error) {
      execution = Promise.reject(error);
    }
    void execution.then(
      () => {
        this.completeInFlightAction(entry);
        entry.resolve();
      },
      (error: unknown) => {
        this.completeInFlightAction(entry);
        entry.reject(error);
      },
    );
  }

  private completeInFlightAction(entry: QueuedOrderedAction): void {
    if (this.inFlightAction === entry) {
      this.inFlightAction = undefined;
    }
    this.flushOutbound();
    this.notifySettledIfIdle();
  }

  private dropQueuedActions(): void {
    if (this.queuedActions.size === 0) {
      return;
    }
    const pending = [...this.queuedActions.values()];
    this.queuedActions.clear();
    for (const entry of pending) {
      entry.resolve();
    }
  }

  private notifySettledIfIdle(): void {
    if (this.hasPendingEdits || this.settleWaiters.length === 0) {
      return;
    }
    const waiters = this.settleWaiters.splice(0, this.settleWaiters.length);
    for (const resolve of waiters) {
      resolve();
    }
  }
}
