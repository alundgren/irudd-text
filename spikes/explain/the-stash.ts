import { execFileSync } from "node:child_process";
import { fileAt, linesBetween } from "./old-code.ts";
import { code, link, ROOT, writeWalk, notIn } from "./walk-file.ts";

const BEFORE = "1691e5e";
const AFTER = "f015861";
const S = "apps/desktop/src/renderer/sheets";
const ARRANGEMENT = `${S}/arrangement.ts`;
const PARTS = `${S}/WindowParts.tsx`;
const WINDOW = "apps/desktop/src/renderer/app/desk-window.ts";

const changed = execFileSync("git", ["diff", "--stat=200", `${BEFORE}..${AFTER}`], {
  cwd: ROOT,
  maxBuffer: 1 << 24,
})
  .toString()
  .trim()
  .split("\n")
  .slice(0, -1)
  .map((line) => line.split("|")[0]!.trim())
  .map((file) => file.replace(/\{.* => (.*)\}/, "$1"));
const summary = execFileSync("git", ["diff", "--shortstat", `${BEFORE}..${AFTER}`], {
  cwd: ROOT,
}).toString();
const [, count, added, removed] = /(\d+) files.*?(\d+) insertions.*?(\d+) deletions/.exec(summary)!;

const names = ["a.ts", "b.md", "c.ts", "d.png", "e.md"];
interface At {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly tone?: string;
  readonly sub?: string;
}
const scene = (at: Record<string, At | undefined>, areas: readonly object[]): object => ({
  width: 640,
  height: 330,
  boxes: [
    ...areas,
    ...names.flatMap((name) => (at[name] ? [{ id: name, text: name, ...at[name] }] : [])),
  ],
  links: [],
});
const view = { id: "z view", x: 120, y: 34, w: 400, h: 250, look: "area", text: "", tone: "lit" };
const strip = (shift: number): Record<string, At> =>
  Object.fromEntries(
    names.map((name, index) => [name, { x: index * 200 - shift, y: 80, w: 186, h: 180 }]),
  );
const card = (index: number): At => ({ x: 14 + index * 126, y: 42, w: 112, h: 64 });
const stashArea = { id: "z stash", x: 0, y: 0, w: 640, h: 122, look: "area", text: "The stash" };
const windowArea = {
  id: "z view",
  x: 0,
  y: 138,
  w: 640,
  h: 192,
  look: "area",
  text: "The window",
  tone: "lit",
};
const left = { x: 16, y: 172, w: 296, h: 144 };
const right = { x: 328, y: 172, w: 296, h: 144 };

const byFolder = (rest: readonly string[]): readonly (readonly [string, number])[] => {
  const counts = new Map<string, number>();
  for (const file of rest) {
    const folder =
      /^(apps\/desktop\/src\/renderer\/\w+|packages\/[\w-]+|tests|docs)\//.exec(file)?.[1] ??
      "elsewhere";
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].sort((one, other) => other[1] - one[1]);
};

writeWalk("the-stash", {
  title: "A change explained: from the strip to the stash",
  steps: [
    {
      id: "size",
      part: "Before",
      title: `${count} files changed. Here are the four decisions`,
      words: `${Number(added).toLocaleString("en")} lines came and ${Number(removed).toLocaleString("en")} went. Read as a list of files, with the first letter deciding what comes first, that says very little.\n\nAlmost all of it follows from four decisions. This walk is about those. The last step says what was left out.`,
      alone: true,
      draw: [scene(strip(80), [{ ...view, text: "What you saw" }])],
    },
    {
      id: "strip",
      part: "Before",
      title: "Files stood on a long strip, going sideways",
      words: `Every open file stood beside the last one, and the window was a hole you looked through. To see two files together they had to be **next to each other**.\n\nSo reading turned into carrying: move this one there, scroll back, find the other. And the strip only got longer. The place of a file meant two things at once: *where I left it*, and *what I read it with*.`,
      code: code("docs/design/shell.md", "## The window and the stash", 6),
      draw: [scene(strip(200), [{ ...view, text: "What you saw" }])],
    },
    {
      id: "one-place",
      part: "The decisions",
      title: "1. Keeping and reading get a place each",
      words: `The strip is folded up into a *stash* above the window, and the window shows one or two files and nothing else. Now a file can lie where you left it and be read beside anything.\n\nThe sheets are the same as before. Go back and forth here to see where each one went.`,
      code: code(
        ARRANGEMENT,
        "export interface Arrangement {",
        6,
        "readonly shown: readonly DocumentUri[];",
      ),
      draw: [
        scene(
          {
            "a.ts": card(0),
            "b.md": { ...left, tone: "lit" },
            "c.ts": card(1),
            "d.png": card(2),
            "e.md": { ...right, tone: "lit" },
          },
          [stashArea, windowArea],
        ),
      ],
    },
    {
      id: "never-both",
      part: "The decisions",
      title: "2. A file is in the window or in the stash, never in both",
      words: `The first try let a file in the window keep a card in the stash, as an empty outline. It looked helpful. But then nobody could say what the ✕ would do: close the file, or only take it down?\n\nWith one place for each file there are two plain things to do with one, and they stand beside each other: **Stash** and **✕**. The rule is a single line: the stash is what was put there, minus what is shown.`,
      code: code(ARRANGEMENT, "export function stashOf(", 4, "!arrangement.shown.includes(uri)"),
      draw: [
        scene(
          {
            "a.ts": card(0),
            "b.md": { ...left, tone: "lit" },
            "c.ts": card(1),
            "d.png": card(2),
            "e.md": { ...card(3), tone: "lit", sub: "put away" },
          },
          [stashArea, windowArea],
        ),
      ],
    },
    {
      id: "nothing-lost",
      part: "The decisions",
      title: "3. Looking around never fills the stash, and never loses anything",
      words: `Click through ten files in the list and nine of them would pile up somewhere. So a file you only looked at is let go when the next takes its place.\n\nUnless it has something you would miss: unsaved text, marks not sent, a conflict. Then it goes to the stash by itself. That is all \`mustKeep\` asks, and why you are never asked *do you want to save?* on the way.`,
      code: code(
        ARRANGEMENT,
        "function withoutReplaced(",
        14,
        "const closed = replaced.filter((uri) => !mustKeep(uri));",
      ),
      draw: [
        scene(
          {
            "a.ts": card(0),
            "b.md": { ...card(3), sub: "had unsaved text", tone: "you" },
            "c.ts": card(1),
            "d.png": card(2),
            "e.md": { x: 16, y: 172, w: 608, h: 144, tone: "lit" },
          },
          [stashArea, windowArea],
        ),
      ],
    },
    {
      id: "buttons",
      part: "The decisions",
      title: "4. Every drag has a click beside it",
      words: `Dragging shows where a file lands and feels good with a mouse. On a touchpad it is a small chore. So the three places are also on each card, as faint lines until you point at them.\n\nA button and a drop end in ${link("the same function", WINDOW, "  arrangeSheet(uri: DocumentUri", 10)}, so they cannot come to mean different things. That is also why the buttons could be added late, in a small change.`,
      code: code(PARTS, "const show = (part: PartOfWindow", 10),
      draw: [
        {
          width: 1442,
          height: 903,
          boxes: [
            {
              id: "0",
              x: 0,
              y: 0,
              w: 1442,
              h: 903,
              look: "picture",
              picture: "pictures/stash.jpg",
              text: "The stash",
            },
          ],
          links: [],
        },
      ],
    },
    {
      id: "corrected",
      part: "Corrected on the way",
      title: "Two things that were wrong at first",
      words: `**The stash opened by itself** when the last file left the window, so as not to show an empty desk. It felt like being taken somewhere. Now an empty window stays empty, and the stash opens when you ask.\n\n**Dropping a file on the right side** of an empty window filled the whole window with it, as if you had missed. Now it stays on the right, and the other side waits for a second file. The place it waits in is \`loneAt\`.`,
      code: code(ARRANGEMENT, "export function shownWith(", 19, "const takesPlaceOfLone"),
      change: {
        file: "docs/design/shell.md",
        before: linesBetween(
          fileAt("dd10a64", "docs/design/shell.md"),
          "- **The stash fills the window while it is open.**",
          "- **Dragging from the file list",
        ),
        after: linesBetween(
          fileAt(AFTER, "docs/design/shell.md"),
          "- **The stash fills the window while it is open.**",
          "- **Dragging from the file list",
        ),
      },
    },
    (earlier: readonly object[]) => {
      const rest = notIn(earlier, changed);
      return {
        id: "left-out",
        part: "Left out",
        title: "What this walk did not show you",
        words: `Of the ${changed.length} files, ${changed.length - rest.length} were part of this. The others, by folder:\n\n${byFolder(
          rest,
        )
          .map(
            ([folder, number]) =>
              `- ${folder === "elsewhere" ? folder : `\`${folder}\``}: ${number}`,
          )
          .join(
            "\n",
          )}\n\nThe most worth your own look is ${link("how a file moves with your hand", `${S}/stage.ts`, "private moveEverything(seconds", 21)}. It is the part that is easiest to break and hardest to test, and it has not been tried on a Mac touchpad by anyone but you.`,
        code: code(`${S}/stage.ts`, "private moveEverything(seconds", 21),
      };
    },
  ],
});
