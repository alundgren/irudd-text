import {
  applyLocalReplicaEdit,
  clampSelection,
  createChangeSet,
  createOptimisticReplica,
  createSelection,
  normalizeSelection,
  reconcileAuthorityCommit,
  resyncReplica,
  setReplicaSelection,
  takeOutboundReplicaEdit,
  type DocumentUri,
  type OptimisticReplica,
  type OutboundLocalEdit,
  type SelectionRange,
  type Text,
  type TextChange,
  type ViewportLine,
  type ViewportSnapshot,
} from "@irudd-text/core";

const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;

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
}

export function snapToCodePointBoundary(content: string, offset: number): number {
  const clamped = Math.max(0, Math.min(content.length, Math.trunc(offset)));
  if (
    clamped > 0 &&
    clamped < content.length &&
    content.charCodeAt(clamped) >= LOW_SURROGATE_START &&
    content.charCodeAt(clamped) <= LOW_SURROGATE_END &&
    content.charCodeAt(clamped - 1) >= HIGH_SURROGATE_START &&
    content.charCodeAt(clamped - 1) <= HIGH_SURROGATE_END
  ) {
    return clamped - 1;
  }
  return clamped;
}

function stepBackwardCodePoint(content: string, offset: number): number {
  if (offset <= 0) {
    return 0;
  }
  const prev = content.charCodeAt(offset - 1);
  if (
    offset >= 2 &&
    prev >= LOW_SURROGATE_START &&
    prev <= LOW_SURROGATE_END &&
    content.charCodeAt(offset - 2) >= HIGH_SURROGATE_START &&
    content.charCodeAt(offset - 2) <= HIGH_SURROGATE_END
  ) {
    return offset - 2;
  }
  return offset - 1;
}

function stepForwardCodePoint(content: string, offset: number): number {
  if (offset >= content.length) {
    return content.length;
  }
  const current = content.charCodeAt(offset);
  if (
    offset + 1 < content.length &&
    current >= HIGH_SURROGATE_START &&
    current <= HIGH_SURROGATE_END &&
    content.charCodeAt(offset + 1) >= LOW_SURROGATE_START &&
    content.charCodeAt(offset + 1) <= LOW_SURROGATE_END
  ) {
    return offset + 2;
  }
  return offset + 1;
}

export class EditorController {
  readonly uri: DocumentUri;
  private readOnlyFlag: boolean;
  private readonly sessionPrefix: string;
  private readonly onSendEdit: (edit: OutboundLocalEdit) => void;
  private readonly onRequestResync: () => void;
  private replica: OptimisticReplica;
  private composing = false;
  private queuedCommits: IncomingCommit[] = [];
  private pendingResync:
    | { readonly content: string; readonly rev: number; readonly selection?: SelectionRange }
    | undefined;
  private readonly settleWaiters: Array<() => void> = [];
  private nextEditSequence = 1;

  constructor(options: EditorControllerOptions) {
    this.uri = options.uri;
    this.readOnlyFlag = options.readOnly ?? false;
    this.sessionPrefix = options.sessionPrefix;
    this.onSendEdit = options.onSendEdit;
    this.onRequestResync = options.onRequestResync;
    this.replica = createOptimisticReplica(options.content, options.rev, options.selection);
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
    return this.replica.inFlight !== undefined || this.replica.buffered !== undefined;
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

  setSelection(selection: SelectionRange): void {
    const content = this.text.toString();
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
    const offset = snapToCodePointBoundary(this.text.toString(), info.from + clampedCol);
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
      this.pendingResync = undefined;
      this.queuedCommits = [];
      this.replica = resyncReplica(
        target.content,
        target.rev,
        target.selection ?? this.replica.selection,
      );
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
    const prev = stepBackwardCodePoint(this.text.toString(), normalized.from);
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
    const next = stepForwardCodePoint(this.text.toString(), normalized.to);
    return this.applyLocalReplace(normalized.to, next, "");
  }

  moveCaretHorizontal(direction: -1 | 1, extendSelection: boolean): void {
    const current = this.replica.selection;
    if (!extendSelection && current.anchor !== current.head) {
      const normalized = normalizeSelection(current);
      const target = direction < 0 ? normalized.from : normalized.to;
      this.setSelection(createSelection(target, target));
      return;
    }
    const content = this.text.toString();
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
    const nextHead = snapToCodePointBoundary(this.text.toString(), rawHead);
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
    this.replica = reconcileAuthorityCommit(this.replica, {
      rev: commit.rev,
      clientEditId: commit.clientEditId,
      changeSet,
    });
  }

  private flushOutbound(): void {
    const clientEditId = `${this.sessionPrefix}-${this.nextEditSequence}`;
    const taken = takeOutboundReplicaEdit(this.replica, clientEditId);
    if (taken.outbound) {
      this.nextEditSequence++;
      this.replica = taken.replica;
      this.onSendEdit(taken.outbound);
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
