import { recordRun } from "./record-run.ts";
import { code, lineWith, link, recorded, ROOT, writeWalk } from "./walk-file.ts";

const SCRIPT = "spikes/explain/runs/text-in-pieces.ts";
const ROPE = "packages/core/src/text/rope-text.ts";

interface Piece {
  readonly id: string;
  readonly length: number;
  readonly lineBreaks: number;
  readonly children?: readonly Piece[];
}

const run = await recordRun({
  script: SCRIPT,
  root: ROOT,
  stops: [
    {
      name: "before",
      file: SCRIPT,
      at: "const undone = after.apply(",
      watch: {
        before: "globalThis.__whole(before)",
        after: "globalThis.__whole(after)",
        place: "place",
      },
    },
    {
      name: "undone",
      file: SCRIPT,
      at: "const isSame = undone.equals(before);",
      watch: { undone: "globalThis.__whole(undone)" },
    },
    {
      name: "down",
      file: ROPE,
      at: "const firstChild = node.children[first.index]!;",
      watch: {
        from: "from",
        "first.index": "first.index",
        "first.start": "first.start",
        "node.children.length": "node.children.length",
        node: "globalThis.nameOf(node)",
      },
    },
    {
      name: "leaf",
      file: ROPE,
      at: "return splitIntoLeaves(node.text.slice(0, from) + insert + node.text.slice(to));",
      watch: {
        from: "from",
        insert: "insert",
        "node.length": "node.length",
        around: "node.text.slice(from - 12, from + 12)",
        node: "globalThis.nameOf(node)",
      },
    },
    {
      name: "compare",
      file: ROPE,
      at: "if (left === right) {",
      most: 300,
      watch: {
        "left.length": "left.length",
        isSamePiece: "left === right",
        isLeaf: "'text' in left",
      },
    },
    {
      name: "line down",
      file: ROPE,
      at: "node = node.children[index]!;",
      after: "function offsetOfLineBreak(",
      watch: {
        index: "index",
        offset: "offset",
        remaining: "remaining",
        breakNumber: "breakNumber",
      },
    },
  ],
});
if (run.neverReached.length > 0) {
  throw new Error(`Never reached: ${run.neverReached.join(", ")}`);
}
const named = (name: string) => run.steps.filter(({ stop }) => stop === name);
const whole = named("before")[0]!.values;
const before = whole["before"] as Piece;
const after = whole["after"] as Piece;
const undone = named("undone")[0]!.values["undone"] as Piece;
const downs = named("down").slice(0, 2);
const leaf = named("leaf")[0]!;
const compares = named("compare");
const lineDowns = named("line down");

const allOf = (piece: Piece): Piece[] => [piece, ...(piece.children ?? []).flatMap(allOf)];
const oldIds = new Set(allOf(before).map(({ id }) => id));
const newPieces = allOf(after).filter(({ id }) => !oldIds.has(id));
const newAfterUndo = allOf(undone).filter(({ id }) => !oldIds.has(id));
const kept = allOf(after).length - newPieces.length;
const total = allOf(before).length;
if (newPieces.length !== downs.length + 1) {
  throw new Error("The drawing expects one new piece on each level.");
}

const path = [
  String(downs[0]!.values["node"]),
  String(downs[1]!.values["node"]),
  String(leaf.values["node"]),
];
const size = (piece: Piece): string => `${piece.length.toLocaleString("en")} letters`;

function treeOf(
  root: Piece,
  toneOf: (piece: Piece) => string,
  touched: (piece: Piece) => boolean,
): object {
  const rename = (piece: Piece): string => {
    return oldIds.has(piece.id) ? piece.id : `new ${piece.id}`;
  };
  return {
    id: rename(root),
    text: "The text",
    sub: size(root),
    tone: toneOf(root),
    children: (root.children ?? []).map((branch, number) => {
      const leaves = branch.children ?? [];
      const at = leaves.findIndex(touched);
      const group = (key: string, some: readonly Piece[]) =>
        some.length === 0
          ? []
          : [
              {
                id: `${number} ${key}`,
                text: some.length === 1 ? "1 piece" : `${some.length} pieces`,
                tone: toneOf(some[0]!),
              },
            ];
      return {
        id: rename(branch),
        text: size(branch),
        sub: `${branch.lineBreaks} lines`,
        tone: toneOf(branch),
        children:
          at < 0
            ? group("all", leaves)
            : [
                ...group("before", leaves.slice(0, at)),
                { id: rename(leaves[at]!), text: size(leaves[at]!), tone: toneOf(leaves[at]!) },
                ...group("after", leaves.slice(at + 1)),
              ],
      };
    }),
  };
}

const isOnPath = (depth: number) => (piece: Piece) => path.slice(0, depth).includes(piece.id);
const isTouched = (piece: Piece): boolean => piece.id === path[2] || !oldIds.has(piece.id);
const oldTree = (depth: number) => ({
  tree: treeOf(before, (piece) => (isOnPath(depth)(piece) ? "lit" : "plain"), isTouched),
});
const newTree = (isNew: (piece: Piece) => boolean) => ({
  tree: treeOf(after, (piece) => (isNew(piece) ? "new" : "faint"), isTouched),
});
const isNewPiece = (piece: Piece): boolean => !oldIds.has(piece.id);
const lengthBefore = before.length.toLocaleString("en");
const compared = compares.length;
const skipped = compares.filter(({ values }) => values["isSamePiece"] === true).length;

writeWalk("text-in-pieces", {
  title: "How a large file stays quick to type in",
  recorded: recorded(SCRIPT),
  steps: [
    {
      id: "one-string",
      part: "Why",
      title: "A new letter must not cost a whole new file",
      words: `This file has ${lengthBefore} letters. Kept as one long string, a letter in the middle means a new string of ${(before.length + 1).toLocaleString("en")} letters, for each key you press. In a file of many megabytes you would feel it.\n\nSo the text is kept as a tree of small pieces, a *rope*. The text itself is only in the bottom row. Everything above it is there to find the way.`,
      code: code(ROPE, "const MAX_LEAF_LENGTH", "type RopeNode = Leaf | Branch;"),
      draw: [oldTree(0)],
      values: { letters: before.length, pieces: total },
    },
    {
      id: "down-1",
      part: "Putting in a letter",
      title: "Which part has the place?",
      words: `You type a “!” at letter ${Number(downs[0]!.values["from"]).toLocaleString("en")}. Each part knows how long it is, so the lengths are added up until the place is reached: part ${Number(downs[0]!.values["first.index"]) + 1} of ${downs[0]!.values["node.children.length"]}, which starts at letter ${Number(downs[0]!.values["first.start"]).toLocaleString("en")}.\n\nNo text has been read yet.`,
      code: code(ROPE, "function replaceInNode(", 28, "const first = findChild(node, from);"),
      draw: [oldTree(1)],
      values: downs[0]!.values,
    },
    {
      id: "down-2",
      part: "Putting in a letter",
      title: "The same question, one level down",
      words: `Now it counts from the start of this part, so the place is letter ${Number(downs[1]!.values["from"]).toLocaleString("en")} here. It is in piece ${Number(downs[1]!.values["first.index"]) + 1} of ${downs[1]!.values["node.children.length"]}.\n\nTwo questions were enough. A file a thousand times larger needs only two or three more.`,
      code: code(ROPE, "function replaceInNode(", 28, "? replaceInNode(firstChild"),
      draw: [oldTree(2)],
      values: downs[1]!.values,
    },
    {
      id: "leaf",
      part: "Putting in a letter",
      title: "Only this small piece is written again",
      words: `Here is the text at last, ${leaf.values["node.length"]} letters of it. A new piece is made with the “!” in it. **The old piece is not changed.** It stays as it was, and that turns out to be the best part.\n\nHad the piece become larger than 2,048 letters, it would have been cut up.`,
      code: code(
        ROPE,
        "function replaceInNode(",
        28,
        "return splitIntoLeaves(node.text.slice(0, from)",
      ),
      draw: [oldTree(3)],
      values: leaf.values,
    },
    {
      id: "up",
      part: "Putting in a letter",
      title: `${newPieces.length} new pieces, ${kept} used again`,
      words: `On the way back up each part above needs a new version too, because its length changed. But a new version only *points* at the pieces below, so all the others are simply used again.\n\nGreen is new. The rest is the very same pieces the old text is made of, not copies.`,
      code: code(ROPE, "return groupIntoBranches(", 7, "node.children.slice(0, first.index)"),
      draw: [newTree(isNewPiece)],
      values: { "new pieces": newPieces.length, "used again": kept },
    },
    {
      id: "both",
      part: "What it gives",
      title: "The old text still exists, for next to nothing",
      words: `Both trees are whole texts, and they share nearly everything. So the app can hold on to old texts without thinking twice: the text as it was last saved, the text the authority has, the text on your screen.\n\nThis is what makes [two people typing at once](spikes/explain/walks/two-at-once.walk.json) affordable, where several texts are around for every key.`,
      alone: true,
      draw: [
        { title: "Before", ...oldTree(0) },
        { title: "After", ...newTree(isNewPiece) },
      ],
    },
    {
      id: "same",
      part: "What it gives",
      title: `Is it saved? ${compared} looks instead of ${lengthBefore} letters`,
      words: `“Is this the same text as on disk?” is asked after every change. Reading both texts to find out would be slow. But if two parts are the *same piece*, not only alike, everything below them is equal, and it can be skipped unread. (Texts of different length are not even looked at.)\n\nThis was recorded while comparing the text after taking the “!” back with the text from before it. ${skipped} of the ${compared} looks ended right there. The others were the ${newAfterUndo.length} new pieces, and what is inside them.\n\nThat is why there is no “has been changed” flag that someone could forget to set. It is ${link("worked out each time", "packages/core/src/state/document-state.ts", "export function isDirty(", 3)}, so undoing back to the saved text really counts as saved.`,
      code: code(ROPE, "function haveSameText(", "continue;", "if (left === right) {"),
      draw: [
        {
          title: "The text after taking the “!” back. Faint pieces are the old ones",
          tree: treeOf(undone, (piece) => (isNewPiece(piece) ? "new" : "faint"), isTouched),
        },
      ],
      values: { looks: compared, "skipped unread": skipped, ...compares.at(-1)!.values },
    },
    {
      id: "lines",
      part: "What it gives",
      title: "Go to line 900 without counting lines",
      words: `Each part also knows how many lines are in it. So the same walk down finds a line: skip whole parts while the line is further on, and only count line by line inside the last small piece.\n\nThis is asked for every line that is drawn, each time you scroll.`,
      code: code(
        ROPE,
        "function offsetOfLineBreak(",
        lineWith(ROPE, "return offset + breakIndex;") -
          lineWith(ROPE, "function offsetOfLineBreak("),
        "while (remaining > node.children[index]!.lineBreaks) {",
      ),
      draw: [newTree(() => false)],
      values: Object.fromEntries(
        lineDowns.slice(0, 2).map(({ values }, index) => [`level ${index + 1}`, values]),
      ),
    },
  ],
});
