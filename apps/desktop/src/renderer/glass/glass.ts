import type { Answer, KnownAgent, Mark, Point, Question } from "@irudd-text/authority";
import {
  followFile,
  followText,
  moveMark,
  moveQuestion,
  type ChangeSet,
  type DocumentUri,
  type FileMove,
} from "@irudd-text/core";
import type { DesktopBridge, PictureArea } from "../../ipc.contract.ts";
import { Store } from "../shared/store.ts";
import { askAgainTargetOf, receiverOf, receiversHere } from "./agent-status.ts";
import { PAGE_WIDTH } from "../sheets/window-layout.ts";
import type { Box } from "../sheets/window-layout.ts";
import {
  anchorAt,
  pointsInBox,
  toTextPoints,
  type MarkTool,
  type TextGrid,
} from "./mark-geometry.ts";

export type Tool = "cursor" | MarkTool;

export interface GlassState {
  readonly tool: Tool;
  readonly drafts: readonly Mark[];
  readonly questions: readonly Question[];
  readonly writingMarkId: string | undefined;
  readonly message: string;
  readonly isWritingToAgent: boolean;
  readonly isSending: boolean;
  readonly chosenAgentId: string | undefined;
  readonly unseenAnswerIds: ReadonlySet<string>;
}

export interface FinishedDrawing {
  readonly uri: DocumentUri;
  readonly space: Mark["space"];
  readonly tool: MarkTool;
  readonly points: readonly Point[];
  readonly grid: TextGrid | undefined;
  readonly words?: string | undefined;
  readonly sourceLines?: { readonly from: number; readonly to: number } | undefined;
  readonly blockTop?: number | undefined;
  readonly pageWidth?: number | undefined;
  readonly element?: string | undefined;
  readonly elementPath?: string | undefined;
  readonly box?: Box | undefined;
  readonly arrowHead?:
    | { readonly uri: DocumentUri; readonly grid: TextGrid; readonly point: Point }
    | undefined;
}

export interface GlassOptions {
  readonly bridge: DesktopBridge;
  readonly folderId: () => string | null;
  readonly agents: () => readonly KnownAgent[];
  readonly onMarksChanged: () => void;
  readonly areasToPicture: (uris: ReadonlySet<DocumentUri>) => Promise<readonly PictureArea[]>;
  readonly reportProblem: (problem: string) => void;
}

const EMPTY_GLASS: GlassState = {
  tool: "cursor",
  drafts: [],
  questions: [],
  writingMarkId: undefined,
  message: "",
  isWritingToAgent: false,
  isSending: false,
  chosenAgentId: undefined,
  unseenAnswerIds: new Set(),
};

function touchesFile(mark: Mark, uri: DocumentUri): boolean {
  return mark.uri === uri || mark.head?.uri === uri;
}

export class Glass {
  readonly state = new Store<GlassState>(EMPTY_GLASS);
  private readonly options: GlassOptions;

  constructor(options: GlassOptions) {
    this.options = options;
  }

  load(drafts: readonly Mark[], questions: readonly Question[]): void {
    this.state.patch({ drafts, questions });
  }

  hasUnsentMarksOn(uri: DocumentUri): boolean {
    return this.state.get().drafts.some((mark) => touchesFile(mark, uri));
  }

  replaceDrafts(drafts: readonly Mark[]): void {
    this.state.patch({ drafts, writingMarkId: undefined, chosenAgentId: undefined });
  }

  choose(tool: Tool): void {
    this.state.patch({ tool });
  }

  finishDrawing(drawing: FinishedDrawing): void {
    const { drafts, questions } = this.state.get();
    const numbers = [...drafts, ...questions.flatMap((question) => question.marks)];
    const mark: Mark = {
      markId: crypto.randomUUID(),
      number: Math.max(0, ...numbers.map((other) => other.number)) + 1,
      kind: drawing.tool,
      space: drawing.space,
      uri: drawing.uri,
      words: drawing.words ?? "",
      ...this.placeDrawing(drawing),
    };
    const needsWords = drawing.words === undefined && (mark.kind === "text" || mark.kind === "box");
    this.state.patch({
      chosenAgentId: this.state.get().chosenAgentId ?? this.receiver?.agentId,
      drafts: [...drafts, mark],
      writingMarkId: needsWords ? mark.markId : undefined,
    });
    this.options.onMarksChanged();
  }

  write(markId: string | undefined): void {
    const { writingMarkId, drafts } = this.state.get();
    const left = drafts.find((mark) => mark.markId === writingMarkId);
    const isEmptyNote = left?.kind === "text" && left.words.trim().length === 0;
    this.state.patch({
      writingMarkId: markId,
      drafts:
        isEmptyNote && writingMarkId !== markId ? drafts.filter((mark) => mark !== left) : drafts,
    });
    this.options.onMarksChanged();
  }

  changeWords(markId: string, words: string): void {
    this.state.patch({
      drafts: this.state
        .get()
        .drafts.map((mark) => (mark.markId === markId ? { ...mark, words } : mark)),
    });
    this.options.onMarksChanged();
  }

  wipeMark(markId: string): void {
    const { drafts, questions } = this.state.get();
    if (drafts.some((mark) => mark.markId === markId)) {
      this.state.patch({ drafts: drafts.filter((mark) => mark.markId !== markId) });
      this.options.onMarksChanged();
      return;
    }
    const question = questions.find((asked) => asked.marks.some((mark) => mark.markId === markId));
    if (question) {
      this.run(
        this.options.bridge.wipeMarks({ questionId: question.questionId, markIds: [markId] }),
      );
    }
  }

  wipeDrafts(): void {
    this.state.patch({
      drafts: [],
      message: "",
      isWritingToAgent: false,
      tool: "cursor",
      chosenAgentId: undefined,
    });
    this.options.onMarksChanged();
  }

  wipeQuestion(questionId: string): void {
    this.run(this.options.bridge.wipeQuestion({ questionId }));
  }

  wipeAnswer(questionId: string, answerId: string): void {
    this.run(this.options.bridge.wipeAnswer({ questionId, answerId }));
  }

  askAgain(questionId: string): void {
    const { questions } = this.state.get();
    const asked = questions.find((question) => question.questionId === questionId);
    const target = askAgainTargetOf(this.options.agents(), asked?.agentId);
    if (target) {
      this.run(this.options.bridge.askAgain({ questionId, agentId: target.agent.agentId }));
    }
  }

  inviteAgent(agentId: string): void {
    this.run(this.options.bridge.inviteAgent({ agentId }));
  }

  wipeEverythingAnswered(): void {
    for (const question of this.state.get().questions) {
      if (question.status === "answered") {
        this.wipeQuestion(question.questionId);
      }
    }
  }

  setMessage(message: string): void {
    this.state.patch({ message });
  }

  writeToAgent(isWritingToAgent: boolean): void {
    this.state.patch({
      isWritingToAgent,
      chosenAgentId: this.state.get().chosenAgentId ?? this.receiver?.agentId,
    });
  }

  chooseAgent(agentId: string): void {
    this.state.patch({ chosenAgentId: agentId });
  }

  agentsChanged(): void {
    if (receiversHere(this.options.agents()).length === 0) {
      this.write(undefined);
      this.choose("cursor");
    }
  }

  private get receiver(): KnownAgent | undefined {
    return receiverOf(this.options.agents(), this.state.get().chosenAgentId);
  }

  async send(): Promise<void> {
    this.write(undefined);
    const { drafts: chosen, message, isSending } = this.state.get();
    const { receiver } = this;
    if (!receiver || isSending || (chosen.length === 0 && message.trim().length === 0)) {
      return;
    }
    const chosenIds = new Set(chosen.map((mark) => mark.markId));
    this.state.patch({ isSending: true, tool: "cursor" });
    try {
      const areas = await this.options.areasToPicture(new Set(chosen.map((mark) => mark.uri)));
      const picturePaths =
        areas.length === 0 ? [] : await this.options.bridge.takePictures({ areas });
      const drafts = this.state.get().drafts.filter((mark) => chosenIds.has(mark.markId));
      if (drafts.length === 0 && message.trim().length === 0) {
        return;
      }
      const question = await this.options.bridge.askQuestion({
        agentId: receiver.agentId,
        folderId: this.options.folderId(),
        message: message.trim(),
        marks: drafts,
        picturePaths,
      });
      const left = this.state.get();
      this.state.patch({
        drafts: left.drafts.filter((mark) => !chosenIds.has(mark.markId)),
        message: left.message === message ? "" : left.message,
        isWritingToAgent: false,
        chosenAgentId: undefined,
        questions: [
          ...left.questions.filter((other) => other.questionId !== question.questionId),
          left.questions.find((other) => other.questionId === question.questionId) ?? question,
        ],
      });
      this.options.onMarksChanged();
    } catch (error) {
      this.options.reportProblem(error instanceof Error ? error.message : String(error));
    } finally {
      this.state.patch({ isSending: false });
    }
  }

  questionChanged(question: Question): void {
    const { questions, unseenAnswerIds } = this.state.get();
    const before = questions.find((asked) => asked.questionId === question.questionId);
    const known = new Set(before?.answers.map((answer) => answer.answerId));
    const arrived = question.answers.filter((answer) => !known.has(answer.answerId));
    const left = new Set(question.answers.map((answer) => answer.answerId));
    const stillUnseen = [...unseenAnswerIds].filter((id) => !known.has(id) || left.has(id));
    this.state.patch({
      questions: before
        ? questions.map((asked) => (asked === before ? question : asked))
        : [...questions, question],
      unseenAnswerIds: new Set([...stillUnseen, ...arrived.map((answer) => answer.answerId)]),
    });
  }

  questionRemoved(questionId: string): void {
    const { questions } = this.state.get();
    const removed = questions.find((asked) => asked.questionId === questionId);
    this.answersSeen(removed?.answers.map((answer) => answer.answerId) ?? []);
    this.state.patch({ questions: questions.filter((asked) => asked !== removed) });
  }

  answersSeen(answerIds: readonly string[]): void {
    const { unseenAnswerIds } = this.state.get();
    if (answerIds.some((answerId) => unseenAnswerIds.has(answerId))) {
      this.state.patch({
        unseenAnswerIds: new Set(
          [...unseenAnswerIds].filter((answerId) => !answerIds.includes(answerId)),
        ),
      });
    }
  }

  showsAnswersOn(uri: DocumentUri): boolean {
    const { questions, unseenAnswerIds } = this.state.get();
    return questions.some((question) =>
      question.answers.some(
        (answer) =>
          sheetOfAnswer(question, answer) === uri && !unseenAnswerIds.has(answer.answerId),
      ),
    );
  }

  showAnswersOn(uri: DocumentUri): void {
    this.answersSeen(
      this.state
        .get()
        .questions.flatMap((question) =>
          question.answers
            .filter((answer) => sheetOfAnswer(question, answer) === uri)
            .map((answer) => answer.answerId),
        ),
    );
  }

  textChanged(uri: DocumentUri, change: ChangeSet | undefined): void {
    const { drafts, questions } = this.state.get();
    const isTouched =
      drafts.some((mark) => touchesFile(mark, uri)) ||
      questions.some((question) => questionTouches(question, uri));
    if (!change || !isTouched) {
      return;
    }
    const follow = followText(uri, change);
    this.state.patch({
      drafts: drafts.map((mark) => moveMark(mark, follow)),
      questions: questions.map((question) =>
        questionTouches(question, uri) ? moveQuestion(question, follow) : question,
      ),
    });
    if (drafts.some((mark) => touchesFile(mark, uri))) {
      this.options.onMarksChanged();
    }
  }

  entryMoved(move: FileMove): void {
    this.state.patch({
      drafts: this.state.get().drafts.map((mark) => moveMark(mark, followFile(move))),
    });
  }

  private placeDrawing(drawing: FinishedDrawing): Partial<Mark> & Pick<Mark, "points"> {
    const { tool, points, grid, arrowHead, sourceLines, element, elementPath, box } = drawing;
    const about = element === undefined ? {} : { element };
    if (box) {
      const where = elementPath === undefined ? {} : { elementPath };
      return { points: pointsInBox(points, box), ...about, ...where };
    }
    if (drawing.space === "page" || !grid) {
      const anchor =
        grid && sourceLines
          ? {
              from: anchorAt(grid, (sourceLines.from - 1) * grid.lineHeight).from,
              to: anchorAt(grid, (sourceLines.to - 1) * grid.lineHeight).to,
            }
          : undefined;
      const top = anchor ? (drawing.blockTop ?? 0) : 0;
      const scale = anchor && drawing.pageWidth ? PAGE_WIDTH / drawing.pageWidth : 1;
      return {
        points: points.map((point) => ({ x: point.x * scale, y: point.y - top })),
        ...about,
        ...(anchor ? { anchor } : {}),
      };
    }
    if (!arrowHead) {
      return toTextPoints(grid, tool, points);
    }
    const start = toTextPoints(grid, "arrow", points.slice(0, 1));
    const end = toTextPoints(arrowHead.grid, "arrow", [arrowHead.point]);
    return {
      anchor: start.anchor,
      points: [...start.points, ...end.points],
      head: { uri: arrowHead.uri, anchor: end.anchor },
    };
  }

  private run(work: Promise<unknown>): void {
    work.catch((error: unknown) => {
      this.options.reportProblem(error instanceof Error ? error.message : String(error));
    });
  }
}

export function markAnswered(question: Question, answer: Answer): Mark | undefined {
  const isGeneral = answer.markId === undefined && answer.place === undefined;
  return isGeneral
    ? question.marks[0]
    : question.marks.find((candidate) => candidate.markId === answer.markId);
}

export function sheetOfAnswer(question: Question, answer: Answer): DocumentUri | undefined {
  return answer.place?.uri ?? markAnswered(question, answer)?.uri;
}

export function questionTouches(question: Question, uri: DocumentUri): boolean {
  return (
    question.marks.some((mark) => touchesFile(mark, uri)) ||
    question.answers.some((answer) => answer.place?.uri === uri)
  );
}
