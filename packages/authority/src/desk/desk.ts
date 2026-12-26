import crypto from "node:crypto";
import {
  anchorForLines,
  createChangeSet,
  followFile,
  followText,
  isInFolder,
  linesOfAnchor,
  moveMark,
  moveQuestion,
  moveScene,
  sceneTouches,
  arrangementAfterMove,
  type DocumentUri,
  type FileMove,
  type MovePlace,
  type Text,
  type TextChange,
} from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type { AuthorityEvent } from "../authority/authority-types.ts";
import { documentUriToFilePath, filePathToDocumentUri } from "../fs/uri.ts";
import type { PersistedFolderRecord } from "../ipc/authority-api.ts";
import type { DeskStore } from "../persistence/desk-store.ts";
import type { T3Chat } from "../chats/t3-chat.ts";
import type { ChatDetails } from "../chats/t3-command.ts";
import { KnownAgents } from "./known-agents.ts";
import { messageForChat } from "./message-for-chat.ts";
import { findAgainIn, quoteAt } from "./quotes.ts";
import type {
  AgentPresence,
  AnswerFromAgent,
  LineInFile,
  Mark,
  MarkForAgent,
  NewQuestion,
  NewScene,
  Place,
  Question,
  QuestionForAgent,
  Scene,
  SavedArrangement,
  WindowSettings,
} from "./desk-schemas.ts";

const MAX_SCENES_KEPT = 10;
const MAX_MARKED_TEXT_LENGTH = 6_000;
const MAX_AGENT_NAME_LENGTH = 40;

export interface DeskOptions {
  readonly store: DeskStore;
  readonly emit: (event: AuthorityEvent) => void;
  readonly openForAgent: (actorId: string, filePath: string) => Promise<DocumentUri>;
  readonly getText: (uri: DocumentUri) => Text | undefined;
  readonly listFolders: () => readonly PersistedFolderRecord[];
  readonly sendToChat: (chat: T3Chat, message: string) => Promise<void>;
  readonly readChatDetails: (chat: T3Chat) => Promise<ChatDetails>;
}

export interface DeskState {
  readonly settings: WindowSettings | null;
  readonly folder: PersistedFolderRecord | null;
  readonly recentFolders: readonly PersistedFolderRecord[];
  readonly arrangement: SavedArrangement | null;
  readonly questions: readonly Question[];
  readonly scenes: readonly Scene[];
  readonly presence: AgentPresence;
}

function urisOf(question: Question): readonly DocumentUri[] {
  return [
    ...question.marks.flatMap((mark) => (mark.head ? [mark.uri, mark.head.uri] : [mark.uri])),
    ...question.answers.flatMap((answer) => (answer.place ? [answer.place.uri] : [])),
  ];
}

function touches(question: Question, uri: DocumentUri): boolean {
  return urisOf(question).includes(uri);
}

export class Desk {
  private readonly options: DeskOptions;
  private readonly questions = new Map<string, Question>();
  private readonly claims = new Map<string, string>();
  private readonly agents: KnownAgents;
  private scenes: readonly Scene[] = [];
  private arrangement: SavedArrangement | undefined;
  private readonly pendingArrangements = new Map<string | null, SavedArrangement>();
  private readonly movedSinceSaved = new Set<string>();
  private readonly deletedSinceSaved = new Set<string>();

  constructor(options: DeskOptions) {
    this.options = options;
    const lastFolderId = options.store.loadLastFolderId();
    const initialFolder = options
      .listFolders()
      .find((candidate) => candidate.folderId === lastFolderId);
    this.agents = new KnownAgents(
      {
        readChatDetails: options.readChatDetails,
        onChange: (presence) => options.emit({ kind: "agent_presence", presence }),
      },
      initialFolder?.rootPath,
    );
    for (const question of options.store.listQuestions()) {
      const wasClaimed = question.status === "looking";
      this.questions.set(
        question.questionId,
        wasClaimed ? { ...question, status: "waiting" } : question,
      );
    }
  }

  get presence(): AgentPresence {
    return this.agents.presence;
  }

  get currentArrangement(): SavedArrangement | undefined {
    return this.arrangement;
  }

  load(): DeskState {
    const folders = this.options.listFolders();
    const lastFolderId = this.options.store.loadLastFolderId();
    const folder = folders.find((candidate) => candidate.folderId === lastFolderId);
    return {
      settings: this.options.store.loadSettings() ?? null,
      folder: folder ?? null,
      recentFolders: [...folders].sort((left, right) => right.openedAtMs - left.openedAtMs),
      arrangement: this.loadArrangement(folder?.folderId ?? null),
      questions: [...this.questions.values()],
      scenes: this.scenes,
      presence: this.presence,
    };
  }

  loadArrangement(folderId: string | null): SavedArrangement | null {
    const folder = folderId
      ? this.options.listFolders().find((candidate) => candidate.folderId === folderId)
      : undefined;
    this.agents.setFolder(folder?.rootPath);
    const stored =
      this.pendingArrangements.get(folderId) ?? this.options.store.loadArrangement(folderId);
    this.arrangement = stored ?? { folderId, sheets: [], shown: [], share: 0.5, drafts: [] };
    return stored ?? null;
  }

  folderOpened(folderId: string): void {
    this.options.store.saveLastFolderId(folderId);
    this.loadArrangement(folderId);
  }

  saveArrangement(arrangement: SavedArrangement): void {
    this.arrangement = arrangement;
    this.persistArrangement(arrangement);
  }

  saveSettings(settings: WindowSettings): void {
    this.options.store.saveSettings(settings);
  }

  async askQuestion(asked: NewQuestion): Promise<Question> {
    const question: Question = {
      ...asked,
      questionId: crypto.randomUUID(),
      marks: asked.marks.map((mark) => this.withQuote(mark)),
      askedAtMs: Date.now(),
      status: "waiting",
      answers: [],
    };
    this.questions.set(question.questionId, question);
    try {
      await this.sendToAgent(question, asked.agentId);
    } catch (error) {
      this.wipeQuestion(question.questionId);
      throw error;
    }
    const sent = this.requireQuestion(question.questionId);
    this.keep(sent);
    return sent;
  }

  async askAgain(questionId: string, agentId: string): Promise<void> {
    const before = this.requireQuestion(questionId);
    const { agentName: _before, ...question } = before;
    this.claims.delete(questionId);
    this.keep({ ...question, agentId, status: "waiting" });
    try {
      await this.sendToAgent(before, agentId);
    } catch (error) {
      const now = this.questions.get(questionId);
      if (now?.status === "waiting") {
        this.keep({ ...before, status: before.status === "looking" ? "waiting" : before.status });
      }
      throw error;
    }
  }

  private async sendToAgent(question: Question, agentId: string): Promise<void> {
    const receiver = this.agents.reachableChat(agentId);
    if (!receiver) {
      throw new AuthorityError({
        code: "chat_unreachable",
        message: "That agent cannot be reached any more.",
      });
    }
    await this.options.sendToChat(receiver.chat, messageForChat(this.describeForAgent(question)));
  }

  wipeMarks(questionId: string, markIds: readonly string[]): void {
    const question = this.requireQuestion(questionId);
    const marks = question.marks.filter((mark) => !markIds.includes(mark.markId));
    const answers = question.answers.filter(
      (answer) => answer.markId === undefined || !markIds.includes(answer.markId),
    );
    if (marks.length === 0) {
      this.wipeQuestion(questionId);
    } else {
      this.keep({ ...question, marks, answers });
    }
  }

  wipeAnswer(questionId: string, answerId: string): void {
    const question = this.requireQuestion(questionId);
    const wiped = question.answers.find((answer) => answer.answerId === answerId);
    const answers = question.answers.filter((answer) => answer !== wiped);
    const isMarkDone = !answers.some((answer) => answer.markId === wiped?.markId);
    const marks = question.marks.filter((mark) => mark.markId !== wiped?.markId || !isMarkDone);
    const isNothingLeft = answers.length === 0 && question.status === "answered";
    if (isNothingLeft || (marks.length === 0 && answers.length === 0)) {
      this.wipeQuestion(questionId);
    } else {
      this.keep({ ...question, marks, answers });
    }
  }

  wipeQuestion(questionId: string): void {
    this.claims.delete(questionId);
    this.movedSinceSaved.delete(questionId);
    if (this.questions.delete(questionId)) {
      this.deletedSinceSaved.delete(questionId);
      if (!this.options.store.deleteQuestion(questionId)) {
        this.deletedSinceSaved.add(questionId);
      }
      this.options.emit({ kind: "question_removed", questionId });
    }
  }

  async readQuestion(actorId: string, questionId?: string): Promise<QuestionForAgent | null> {
    const wanted =
      questionId === undefined ? this.nextQuestionFor(actorId) : this.requireQuestion(questionId);
    if (!wanted) {
      return null;
    }
    if (wanted.status === "waiting") {
      this.claim(wanted.questionId, actorId);
    }
    await this.openMarkedFiles(wanted.questionId, actorId);
    const question = this.questions.get(wanted.questionId);
    return question ? this.describeForAgent(question) : null;
  }

  async answerQuestion(
    actorId: string,
    questionId: string,
    answersFromAgent: readonly AnswerFromAgent[],
    isDone: boolean,
  ): Promise<void> {
    this.requireQuestion(questionId);
    const places = await Promise.all(
      answersFromAgent.map(async ({ filePath, line, endLine }) =>
        filePath === undefined ? undefined : this.findPlace(actorId, { filePath, line, endLine }),
      ),
    );
    const question = this.requireQuestion(questionId);
    const answers = answersFromAgent.map((answer, index) => ({
      answerId: crypto.randomUUID(),
      text: answer.text,
      ...(answer.markId === undefined ? {} : { markId: answer.markId }),
      ...(answer.picture === undefined ? {} : { picture: answer.picture }),
      ...(places[index] === undefined ? {} : { place: places[index] }),
    }));
    this.keep({
      ...question,
      agentName: question.agentName ?? this.agents.nameOf(actorId),
      status: isDone ? "answered" : this.claimUnfinished(question, actorId),
      answers: [...question.answers, ...answers],
    });
    if (isDone) {
      this.claims.delete(questionId);
    }
  }

  private claimUnfinished(question: Question, actorId: string): Question["status"] {
    const claimedBy = this.claims.get(question.questionId);
    if (claimedBy !== undefined && claimedBy !== actorId) {
      return question.status;
    }
    if (this.agents.isConnected(actorId)) {
      this.claims.set(question.questionId, actorId);
      return "looking";
    }
    this.claims.delete(question.questionId);
    return "waiting";
  }

  async showScene(actorId: string, wanted: NewScene): Promise<string> {
    const sheets = await Promise.all(
      wanted.sheets.map(async (sheet) => ({
        place: await this.findPlace(actorId, sheet),
        ...(sheet.note === undefined ? {} : { note: sheet.note }),
      })),
    );
    const pointers = await Promise.all(
      wanted.pointers.map(async (pointer) => ({
        from: await this.findPlace(actorId, pointer.from),
        to: await this.findPlace(actorId, pointer.to),
        ...(pointer.label === undefined ? {} : { label: pointer.label }),
      })),
    );
    const listed = new Set(sheets.map((sheet) => sheet.place.uri));
    const pointedAt = pointers
      .flatMap((pointer) => [pointer.from, pointer.to])
      .filter((place) => {
        const isNew = !listed.has(place.uri);
        listed.add(place.uri);
        return isNew;
      })
      .map((place) => ({ place }));
    const scene: Scene = {
      sceneId: crypto.randomUUID(),
      title: wanted.title,
      agentName: this.agents.nameOf(actorId),
      shownAtMs: Date.now(),
      sheets: [...sheets, ...pointedAt],
      pointers,
    };
    this.scenes = [...this.scenes, scene];
    this.options.emit({ kind: "scene_shown", scene });
    for (const { sceneId } of this.scenes.slice(0, -MAX_SCENES_KEPT)) {
      this.removeScene(sceneId);
    }
    return scene.sceneId;
  }

  removeScene(sceneId: string): void {
    this.scenes = this.scenes.filter((scene) => scene.sceneId !== sceneId);
    this.options.emit({ kind: "scene_removed", sceneId });
  }

  agentConnected(actorId: string, name: string, chat?: T3Chat, workingFolder?: string): void {
    this.agents.connect(
      actorId,
      name.trim().slice(0, MAX_AGENT_NAME_LENGTH) || "Agent",
      chat,
      workingFolder,
    );
  }

  inviteAgent(agentId: string): void {
    this.agents.invite(agentId);
  }

  agentActed(actorId: string): void {
    this.agents.acted(actorId);
  }

  agentIntroduced(actorId: string, name: string): void {
    const trimmed = name.trim().slice(0, MAX_AGENT_NAME_LENGTH);
    if (trimmed.length > 0) {
      this.agents.rename(actorId, trimmed);
    }
  }

  agentDisconnected(actorId: string): void {
    this.agents.disconnect(actorId);
    for (const [questionId, claimedBy] of this.claims) {
      const question = this.questions.get(questionId);
      if (claimedBy === actorId && question) {
        this.claims.delete(questionId);
        this.keep({ ...question, status: "waiting" });
      }
    }
  }

  fileChanged(uri: DocumentUri, baseLength: number, changes: readonly TextChange[]): void {
    this.movePlaces(uri, followText(uri, createChangeSet(baseLength, changes)));
  }

  fileLoaded(uri: DocumentUri, text: Text): void {
    if (this.questions.size === 0 && this.scenes.length === 0) {
      return;
    }
    for (const question of this.movePlaces(uri, findAgainIn(uri, text))) {
      this.options.emit({ kind: "question_changed", question });
    }
  }

  entryMoved(move: FileMove): void {
    const isAffected = (uri: DocumentUri): boolean =>
      uri === move.from || isInFolder(uri, move.from);
    const follow = followFile(move);
    for (const question of this.questions.values()) {
      if (urisOf(question).some(isAffected)) {
        this.keep(moveQuestion(question, follow));
      }
    }
    this.scenes = this.scenes.map((scene) => moveScene(scene, follow));
    const moveSavedArrangement = (arrangement: SavedArrangement): SavedArrangement => ({
      ...arrangementAfterMove(arrangement, move),
      drafts: arrangement.drafts.map((mark) => moveMark(mark, follow)),
    });
    const toUpdate = new Map<string | null, SavedArrangement>();
    for (const arrangement of this.options.store.listArrangements()) {
      toUpdate.set(arrangement.folderId, moveSavedArrangement(arrangement));
    }
    for (const [folderId, arrangement] of this.pendingArrangements) {
      toUpdate.set(folderId, moveSavedArrangement(arrangement));
    }
    if (this.arrangement !== undefined) {
      this.arrangement = moveSavedArrangement(this.arrangement);
      if (toUpdate.has(this.arrangement.folderId)) {
        toUpdate.set(this.arrangement.folderId, this.arrangement);
      }
    }
    for (const [folderId, arrangement] of toUpdate) {
      if (this.pendingArrangements.has(folderId)) {
        this.pendingArrangements.set(folderId, arrangement);
      }
    }
    for (const arrangement of toUpdate.values()) {
      this.persistArrangement(arrangement);
    }
  }

  saveMovedPlaces(uri: DocumentUri): void {
    this.saveMovedQuestions((question) => touches(question, uri));
  }

  flushUnsaved(): boolean {
    let allSaved = this.saveMovedQuestions(() => true);
    for (const questionId of Array.from(this.deletedSinceSaved)) {
      this.deletedSinceSaved.delete(questionId);
      if (!this.options.store.deleteQuestion(questionId)) {
        this.deletedSinceSaved.add(questionId);
        allSaved = false;
      }
    }
    for (const arrangement of Array.from(this.pendingArrangements.values())) {
      if (!this.persistArrangement(arrangement)) {
        allSaved = false;
      }
    }
    return allSaved;
  }

  private persistArrangement(arrangement: SavedArrangement): boolean {
    this.pendingArrangements.delete(arrangement.folderId);
    if (this.options.store.saveArrangement(arrangement)) {
      return true;
    }
    this.pendingArrangements.set(arrangement.folderId, arrangement);
    return false;
  }

  close(): void {
    this.saveMovedQuestions(() => true);
    this.claims.clear();
    this.agents.close();
  }

  private saveMovedQuestions(isWanted: (question: Question) => boolean): boolean {
    let allSaved = true;
    for (const questionId of Array.from(this.movedSinceSaved)) {
      const question = this.questions.get(questionId);
      if (question && isWanted(question)) {
        this.movedSinceSaved.delete(questionId);
        if (!this.options.store.saveQuestion(question)) {
          this.movedSinceSaved.add(questionId);
          allSaved = false;
        }
      }
    }
    return allSaved;
  }

  private movePlaces(uri: DocumentUri, move: MovePlace): readonly Question[] {
    const moved: Question[] = [];
    for (const question of this.questions.values()) {
      if (touches(question, uri)) {
        const next = moveQuestion(question, move);
        this.questions.set(question.questionId, next);
        this.movedSinceSaved.add(question.questionId);
        moved.push(next);
      }
    }
    this.scenes = this.scenes.map((scene) =>
      sceneTouches(scene, uri) ? moveScene(scene, move) : scene,
    );
    return moved;
  }

  private withQuote(mark: Mark): Mark {
    const quoteFor = (place: Place): string => {
      const text = this.options.getText(place.uri);
      return text ? quoteAt(text, place.anchor) : (place.quote ?? "");
    };
    const isInText = mark.space === "text" && mark.anchor !== undefined;
    return {
      ...mark,
      ...(isInText && mark.anchor
        ? { quote: quoteFor({ uri: mark.uri, anchor: mark.anchor }) }
        : {}),
      ...(mark.head ? { head: { ...mark.head, quote: quoteFor(mark.head) } } : {}),
    };
  }

  private nextQuestionFor(actorId: string): Question | undefined {
    const agentId = this.agents.agentIdOf(actorId);
    return [...this.questions.values()].find(
      (question) => question.status === "waiting" && question.agentId === agentId,
    );
  }

  private claim(questionId: string, actorId: string): void {
    this.claims.set(questionId, actorId);
    this.keep({
      ...this.requireQuestion(questionId),
      status: "looking",
      agentName: this.agents.nameOf(actorId),
    });
  }

  private async openMarkedFiles(questionId: string, actorId: string): Promise<void> {
    const uris = this.questions
      .get(questionId)
      ?.marks.flatMap((mark) => (mark.head ? [mark.uri, mark.head.uri] : [mark.uri]));
    await Promise.all(
      [...new Set(uris)]
        .map(documentUriToFilePath)
        .filter((filePath) => filePath !== undefined)
        .map((filePath) => this.options.openForAgent(actorId, filePath).catch(() => undefined)),
    );
  }

  private describeForAgent(question: Question): QuestionForAgent {
    return {
      questionId: question.questionId,
      message: question.message,
      marks: question.marks.map((mark) => this.describeMark(mark)),
      picturePaths: question.picturePaths,
    };
  }

  private describeMark(mark: Mark): MarkForAgent {
    const text = this.options.getText(mark.uri);
    const lines = text && mark.anchor ? linesOfAnchor(text, mark.anchor) : undefined;
    const markedText =
      text && lines
        ? text.slice(text.line(lines.startLine).from, text.line(lines.endLine).to)
        : mark.quote;
    const filePath = documentUriToFilePath(mark.uri);
    const headText = mark.head && this.options.getText(mark.head.uri);
    const headPath = mark.head && documentUriToFilePath(mark.head.uri);
    return {
      markId: mark.markId,
      number: mark.number,
      kind: mark.kind,
      words: mark.words,
      uri: mark.uri,
      ...(filePath === undefined ? {} : { filePath }),
      ...lines,
      ...(markedText === undefined
        ? {}
        : { markedText: markedText.slice(0, MAX_MARKED_TEXT_LENGTH) }),
      ...(mark.element === undefined ? {} : { element: mark.element }),
      ...(headPath === undefined ? {} : { pointsToFilePath: headPath }),
      ...(headText && mark.head
        ? { pointsToLine: linesOfAnchor(headText, mark.head.anchor).startLine }
        : {}),
    };
  }

  private async findPlace(actorId: string, target: LineInFile): Promise<Place> {
    const uri = await this.options.openForAgent(actorId, target.filePath);
    const text = this.options.getText(uri);
    if (!text) {
      return { uri: filePathToDocumentUri(target.filePath), anchor: { from: 0, to: 0 } };
    }
    const line = target.line ?? 1;
    const anchor = anchorForLines(text, line, target.endLine ?? line);
    return { uri, anchor, quote: quoteAt(text, anchor) };
  }

  private requireQuestion(questionId: string): Question {
    const question = this.questions.get(questionId);
    if (!question) {
      throw new AuthorityError({
        code: "question_not_found",
        message: `There is no question ${questionId}. The user may have wiped it.`,
      });
    }
    return question;
  }

  private keep(question: Question): void {
    this.questions.set(question.questionId, question);
    this.deletedSinceSaved.delete(question.questionId);
    this.movedSinceSaved.delete(question.questionId);
    if (!this.options.store.saveQuestion(question)) {
      this.movedSinceSaved.add(question.questionId);
    }
    this.options.emit({ kind: "question_changed", question });
  }
}
