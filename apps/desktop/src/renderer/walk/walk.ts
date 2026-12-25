import { WALK_NAME } from "../shared/file-names.ts";
import { WalkReader, type Read } from "./walk-reader.ts";

export const TONES = ["plain", "lit", "faint", "you", "agent", "new", "gone"] as const;
export const LOOKS = ["card", "pill", "area", "words", "picture"] as const;

export type Tone = (typeof TONES)[number];
export type Look = (typeof LOOKS)[number];

export type WalkValue =
  | null
  | string
  | number
  | boolean
  | readonly WalkValue[]
  | { readonly [name: string]: WalkValue };

export type WalkValues = Readonly<Record<string, WalkValue>>;

export interface PlaceInCode {
  readonly file: string;
  readonly line: number;
  readonly endLine: number;
  readonly now: number | undefined;
  readonly quote: string | undefined;
}

export interface BoxInDrawing {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly text: string | undefined;
  readonly sub: string | undefined;
  readonly tone: Tone;
  readonly look: Look;
  readonly picture: string | undefined;
  readonly walk: string | undefined;
}

export interface LinkInDrawing {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly text: string | undefined;
  readonly tone: Tone;
  readonly isDashed: boolean;
}

export interface Shapes {
  readonly width: number;
  readonly height: number;
  readonly boxes: readonly BoxInDrawing[];
  readonly links: readonly LinkInDrawing[];
}

export interface Lane {
  readonly id: string;
  readonly name: string;
  readonly sub: string | undefined;
}

export interface Message {
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly tone: Tone;
}

export interface TextPart {
  readonly id: string | undefined;
  readonly text: string;
  readonly tone: Tone;
}

export interface TextRow {
  readonly name: string;
  readonly parts: readonly TextPart[];
}

export interface TreeNode {
  readonly id: string;
  readonly text: string;
  readonly sub: string | undefined;
  readonly tone: Tone;
  readonly children: readonly TreeNode[];
}

export type Drawing = { readonly title: string | undefined } & (
  | { readonly kind: "shapes"; readonly shapes: Shapes }
  | {
      readonly kind: "messages";
      readonly lanes: readonly Lane[];
      readonly messages: readonly Message[];
    }
  | { readonly kind: "text"; readonly rows: readonly TextRow[] }
  | { readonly kind: "tree"; readonly tree: TreeNode }
);

export interface CodePiece {
  readonly file: string;
  readonly line: number;
  readonly endLine: number;
  readonly now: number | undefined;
  readonly quote: string;
}

export interface Call {
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

export interface CodeChange {
  readonly file: string;
  readonly before: string;
  readonly after: string;
}

export interface WalkStep {
  readonly id: string;
  readonly part: string | undefined;
  readonly title: string;
  readonly words: string;
  readonly isSmall: boolean;
  readonly isAlone: boolean;
  readonly code: PlaceInCode | undefined;
  readonly drawings: readonly Drawing[];
  readonly values: WalkValues;
  readonly change: CodeChange | undefined;
  readonly pieces: readonly CodePiece[];
  readonly calls: readonly Call[];
}

export interface Recorded {
  readonly script: string;
  readonly commit: string | undefined;
}

export interface Walk {
  readonly title: string;
  readonly recorded: Recorded | undefined;
  readonly root: string;
  readonly steps: readonly WalkStep[];
}

export type WalkOrProblems =
  | { readonly walk: Walk; readonly problems?: undefined }
  | { readonly walk?: undefined; readonly problems: readonly string[] };

const STEP_KEYS = [
  "id",
  "part",
  "title",
  "words",
  "small",
  "alone",
  "code",
  "draw",
  "values",
  "change",
  "pieces",
  "calls",
];
const DEEPEST_TREE = 24;

function readWalkToOpen(read: Read): string | undefined {
  const file = read.maybePath("walk");
  if (file !== undefined && !WALK_NAME.test(file)) {
    read.fail("walk has to be a file whose name ends with .walk.json");
  }
  return file;
}

function readBox(read: Read): BoxInDrawing {
  read.allowOnly(["id", "x", "y", "w", "h", "text", "sub", "tone", "look", "picture", "walk"]);
  return {
    id: read.text("id"),
    x: read.number("x"),
    y: read.number("y"),
    w: read.number("w"),
    h: read.number("h"),
    text: read.maybeText("text"),
    sub: read.maybeText("sub"),
    tone: read.oneOf("tone", TONES, "plain"),
    look: read.oneOf("look", LOOKS, "card"),
    picture: read.maybeText("picture"),
    walk: readWalkToOpen(read),
  };
}

function readLink(read: Read): LinkInDrawing {
  read.allowOnly(["id", "from", "to", "text", "tone", "dashed"]);
  const from = read.text("from");
  const to = read.text("to");
  return {
    id: read.maybeText("id") ?? `${from} to ${to}`,
    from,
    to,
    text: read.maybeText("text"),
    tone: read.oneOf("tone", TONES, "plain"),
    isDashed: read.flag("dashed"),
  };
}

function differentIds(
  read: Read,
  what: string,
  parts: readonly { readonly id: string }[],
): ReadonlySet<string> {
  const ids = new Set(parts.map(({ id }) => id));
  if (ids.size !== parts.length) {
    read.fail(`two ${what} have the same id`);
  }
  return ids;
}

function readShapes(read: Read): Shapes {
  const boxes = read.list("boxes", readBox);
  const links = read.list("links", readLink);
  const ids = differentIds(read, "boxes", boxes);
  for (const { from, to } of links) {
    if (!ids.has(from) || !ids.has(to)) {
      read.fail(`a link goes from "${from}" to "${to}", and one of them is not a box`);
    }
  }
  return { width: read.size("width"), height: read.size("height"), boxes, links };
}

function withChanges(shapes: Shapes, read: Read): Shapes {
  const changes = new Map(Object.entries(read.record("change")));
  const known = new Set([...shapes.boxes, ...shapes.links].map(({ id }) => id));
  for (const id of changes.keys()) {
    if (!known.has(id)) {
      read.fail(`changes "${id}", which is not in that drawing`);
    }
  }
  const changed = <Part extends { readonly id: string }>(
    parts: readonly Part[],
    reread: (read: Read) => Part,
  ): Part[] =>
    parts.flatMap((part) => {
      const change = changes.get(part.id);
      if (change === undefined) {
        return [part];
      }
      return change === null ? [] : [reread(read.inside(part.id, { ...part, ...Object(change) }))];
    });
  const plainLink = (link: LinkInDrawing): object => {
    const { isDashed, ...rest } = link;
    return { ...rest, dashed: isDashed };
  };
  const links = shapes.links.flatMap((link) => {
    const change = changes.get(link.id);
    if (change === undefined) {
      return [link];
    }
    return change === null
      ? []
      : [readLink(read.inside(link.id, { ...plainLink(link), ...Object(change) }))];
  });
  const boxes = [...changed(shapes.boxes, readBox), ...read.list("boxes", readBox)];
  const here = differentIds(read, "boxes", boxes);
  return {
    ...shapes,
    width: read.has("width") ? read.size("width") : shapes.width,
    height: read.has("height") ? read.size("height") : shapes.height,
    boxes,
    links: [...links, ...read.list("links", readLink)].filter(
      ({ from, to }) => here.has(from) && here.has(to),
    ),
  };
}

function readTree(read: Read, ids = new Set<string>(), depth = 1): TreeNode {
  read.allowOnly(["id", "text", "sub", "tone", "children"]);
  const id = read.text("id");
  if (ids.has(id)) {
    read.fail(`"${id}" is in the tree twice`);
  }
  ids.add(id);
  if (depth > DEEPEST_TREE) {
    read.fail(`the tree is deeper than ${DEEPEST_TREE}`);
  }
  return {
    id,
    text: read.text("text"),
    sub: read.maybeText("sub"),
    tone: read.oneOf("tone", TONES, "plain"),
    children:
      depth > DEEPEST_TREE ? [] : read.list("children", (child) => readTree(child, ids, depth + 1)),
  };
}

function readMessage(read: Read): Message {
  read.allowOnly(["from", "to", "text", "tone"]);
  return {
    from: read.text("from"),
    to: read.text("to"),
    text: read.text("text"),
    tone: read.oneOf("tone", TONES, "plain"),
  };
}

function readTextPart(read: Read): TextPart {
  read.allowOnly(["id", "text", "tone"]);
  return {
    id: read.maybeText("id"),
    text: read.text("text"),
    tone: read.oneOf("tone", TONES, "plain"),
  };
}

function readRow(read: Read): TextRow {
  read.allowOnly(["name", "parts"]);
  return { name: read.text("name"), parts: read.list("parts", readTextPart) };
}

function readLane(read: Read): Lane {
  read.allowOnly(["id", "name", "sub"]);
  return { id: read.text("id"), name: read.text("name"), sub: read.maybeText("sub") };
}

function readDrawing(read: Read, named: ReadonlyMap<string, Shapes>): Drawing {
  const title = read.maybeText("title");
  if (read.has("lanes")) {
    read.allowOnly(["title", "lanes", "messages"]);
    const lanes = read.list("lanes", readLane);
    const messages = read.list("messages", readMessage);
    const ids = differentIds(read, "lanes", lanes);
    if (messages.some(({ from, to }) => !ids.has(from) || !ids.has(to))) {
      read.fail("a message goes to or from something that is not a lane");
    }
    return { title, kind: "messages", lanes, messages };
  }
  if (read.has("rows")) {
    read.allowOnly(["title", "rows"]);
    return { title, kind: "text", rows: read.list("rows", readRow) };
  }
  if (read.has("tree")) {
    read.allowOnly(["title", "tree"]);
    return { title, kind: "tree", tree: readTree(read.part("tree")) };
  }
  read.allowOnly(["title", "of", "change", "width", "height", "boxes", "links"]);
  const of = read.maybeText("of");
  if (of === undefined) {
    return { title, kind: "shapes", shapes: readShapes(read) };
  }
  const base = named.get(of);
  if (!base) {
    read.fail(`there is no drawing named "${of}"`);
    return { title, kind: "text", rows: [] };
  }
  return { title, kind: "shapes", shapes: withChanges(base, read) };
}

function readCode(read: Read): PlaceInCode {
  read.allowOnly(["file", "line", "endLine", "now", "quote"]);
  const line = read.line("line");
  return {
    file: read.path("file"),
    line,
    endLine: Math.max(line, read.maybeLine("endLine") ?? line),
    now: read.maybeLine("now"),
    quote: read.maybeText("quote"),
  };
}

function readPiece(read: Read): CodePiece {
  return { ...readCode(read), quote: read.text("quote") };
}

function readCall(read: Read): Call {
  read.allowOnly(["name", "file", "line"]);
  return { name: read.text("name"), file: read.path("file"), line: read.line("line") };
}

function readChange(read: Read): CodeChange {
  read.allowOnly(["file", "before", "after"]);
  return { file: read.path("file"), before: read.text("before"), after: read.text("after") };
}

function readRecorded(read: Read): Recorded {
  read.allowOnly(["script", "commit"]);
  return { script: read.text("script"), commit: read.maybeText("commit") };
}

function readStep(read: Read, named: ReadonlyMap<string, Shapes>): WalkStep {
  read.allowOnly(STEP_KEYS);
  return {
    id: read.text("id"),
    part: read.maybeText("part"),
    title: read.text("title"),
    words: read.maybeText("words") ?? "",
    isSmall: read.flag("small"),
    isAlone: read.flag("alone"),
    code: read.has("code") ? readCode(read.part("code")) : undefined,
    drawings: read.list("draw", (drawing) => readDrawing(drawing, named)),
    values: read.record("values") as WalkValues,
    change: read.has("change") ? readChange(read.part("change")) : undefined,
    pieces: read.list("pieces", readPiece),
    calls: read.list("calls", readCall),
  };
}

export function readWalk(source: string): WalkOrProblems {
  let content: unknown;
  try {
    content = JSON.parse(source);
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)] };
  }
  const read = new WalkReader(content);
  read.allowOnly(["title", "root", "recorded", "drawings", "steps"]);
  const drawings = read.record("drawings");
  const named = new Map(
    Object.entries(drawings).map(([name, drawing]) => [
      name,
      readShapes(read.inside(`drawings.${name}`, drawing)),
    ]),
  );
  const steps = read.list("steps", (step) => readStep(step, named));
  if (steps.length === 0) {
    read.fail("a walk needs at least one step");
  }
  if (steps[0]?.isSmall) {
    read.fail("the first step cannot be small");
  }
  differentIds(read, "steps", steps);
  const walk = {
    title: read.text("title"),
    root: read.maybePath("root") ?? ".",
    recorded: read.has("recorded") ? readRecorded(read.part("recorded")) : undefined,
    steps,
  };
  return read.problems.length > 0 ? { problems: read.problems } : { walk };
}
