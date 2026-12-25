import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { code, lineWith, link, ROOT, writeWalk } from "./walk-file.ts";

const SERVICE = "packages/authority/src/authority/authority-service.ts";
const API = "packages/authority/src/ipc/authority-api.ts";
const DESK = "packages/authority/src/desk/desk.ts";
const STAGE = "apps/desktop/src/renderer/sheets/stage.ts";
const RULES = "vite.config.ts";
const LANES = "simulation/engine/delivery-scheduler.ts";
const SCHEMAS = "packages/authority/src/window/window-actions.ts";

const files = execFileSync("git", ["ls-files", "*.ts", "*.tsx"], { cwd: ROOT })
  .toString()
  .trim()
  .split("\n");
const sourceOf = (file: string): string => fs.readFileSync(path.join(ROOT, file), "utf8");
const places = {
  core: { folder: "packages/core/src", as: "core" },
  authority: { folder: "packages/authority/src", as: "authority" },
  editor: { folder: "packages/editor-view/src", as: "editor-view" },
  bridge: { folder: "packages/mcp-bridge/src", as: "mcp-bridge" },
  window: { folder: "apps/desktop/src/renderer", as: "" },
  shell: { folder: "apps/desktop/src/main", as: "" },
  simulation: { folder: "simulation", as: "" },
  tests: { folder: "tests", as: "" },
} as const;
type Name = keyof typeof places;
const names = Object.keys(places) as Name[];
const inPlace = (name: Name): readonly string[] =>
  files.filter((file) => file.startsWith(`${places[name].folder}/`));
const linesIn = Object.fromEntries(
  names.map((name) => [
    name,
    inPlace(name).reduce((sum, file) => sum + sourceOf(file).split("\n").length, 0),
  ]),
) as Record<Name, number>;
const uses = (from: Name, to: Name): number =>
  inPlace(from).filter((file) => sourceOf(file).includes(`from "@irudd-text/${places[to].as}`))
    .length;

const round = (lines: number): string => `${(Math.round(lines / 100) / 10).toFixed(1)}k lines`;

const map = {
  width: 640,
  height: 436,
  boxes: [
    { id: "app", x: 0, y: 0, w: 290, h: 236, look: "area", text: "The window" },
    {
      id: "auth",
      x: 350,
      y: 0,
      w: 290,
      h: 236,
      look: "area",
      text: "The authority, a program of its own",
    },
    {
      id: "window",
      x: 12,
      y: 40,
      w: 266,
      h: 54,
      text: "What you see and do",
      sub: "files, stash, glass, previews",
      file: "apps/desktop/src/renderer/app/App.tsx",
      line: 1,
    },
    {
      id: "editor",
      x: 12,
      y: 104,
      w: 266,
      h: 54,
      text: "Typing and drawing text",
      sub: "letters, cursor, colours",
      file: "packages/editor-view/src/editor-controller.ts",
      line: 1,
    },
    {
      id: "shell",
      x: 12,
      y: 168,
      w: 266,
      h: 54,
      text: "The shell",
      sub: "menus, dialogs, starts the rest",
      file: "apps/desktop/src/main/main.ts",
      line: 1,
    },
    {
      id: "service",
      x: 362,
      y: 40,
      w: 266,
      h: 54,
      text: "Open files and every change",
      sub: "the text that counts",
      file: SERVICE,
      line: lineWith(SERVICE, "export class AuthorityService"),
    },
    {
      id: "desk",
      x: 362,
      y: 104,
      w: 126,
      h: 54,
      text: "The desk",
      sub: "marks, answers",
      file: DESK,
      line: lineWith(DESK, "export class Desk"),
    },
    {
      id: "store",
      x: 502,
      y: 104,
      w: 126,
      h: 54,
      text: "Safe copies",
      sub: "a small database",
      file: "packages/authority/src/persistence/recovery-store.ts",
      line: 1,
    },
    {
      id: "disk",
      x: 362,
      y: 168,
      w: 266,
      h: 54,
      text: "Your disk",
      sub: "read, write, watch, search",
      file: "packages/authority/src/fs/file-io.ts",
      line: 1,
    },
    {
      id: "agent",
      x: 12,
      y: 299,
      w: 266,
      h: 48,
      look: "pill",
      text: "Agents",
      sub: "Claude, Codex and others",
      tone: "agent",
    },
    {
      id: "bridge",
      x: 362,
      y: 296,
      w: 266,
      h: 54,
      text: "The door for agents",
      sub: "packages/mcp-bridge",
      file: "packages/mcp-bridge/src/tools.ts",
      line: 1,
    },
    {
      id: "core",
      x: 0,
      y: 376,
      w: 640,
      h: 56,
      text: "The core: rules about text",
      sub: "used by everything above, and uses nothing itself",
      file: "packages/core/src/index.ts",
      line: 1,
    },
  ],
  links: [
    { id: "pipe", from: "app", to: "auth", text: "pipe", tone: "plain" },
    { id: "in", from: "agent", to: "bridge", tone: "agent" },
    { id: "up", from: "bridge", to: "auth", text: "the same pipe", tone: "agent" },
  ],
};
const lit = (...ids: string[]) => ({
  of: "map",
  change: Object.fromEntries([
    ...map.boxes
      .filter(({ look }) => look !== "area")
      .map(({ id }) => [id, { tone: ids.includes(id) ? "lit" : "faint" }]),
    ...map.links.map(({ id }) => [id, { tone: ids.includes(id) ? "lit" : "faint" }]),
  ]),
});

const layers = (() => {
  const place: Record<string, { x: number; y: number; w: number; text: string }> = {
    window: { x: 0, y: 0, w: 300, text: "The window" },
    shell: { x: 330, y: 0, w: 140, text: "The shell" },
    bridge: { x: 500, y: 0, w: 140, text: "The agents’ door" },
    editor: { x: 0, y: 140, w: 210, text: "Typing and drawing text" },
    authority: { x: 330, y: 140, w: 310, text: "The authority" },
    core: { x: 60, y: 280, w: 520, text: "The core" },
  };
  const pairs: readonly (readonly [Name, Name])[] = [
    ["window", "editor"],
    ["window", "authority"],
    ["shell", "authority"],
    ["bridge", "authority"],
    ["editor", "core"],
    ["authority", "core"],
  ];
  return {
    width: 640,
    height: 344,
    boxes: Object.entries(place).map(([id, box]) => ({
      id,
      ...box,
      h: 58,
      sub:
        id === "core"
          ? `${inPlace("core").length} files, used by all the others`
          : `${inPlace(id as Name).length} files`,
      tone: id === "core" ? "lit" : "plain",
    })),
    links: pairs.map(([from, to]) => ({
      from,
      to,
      text: `${uses(from, to)}${from === "window" && to === "authority" ? ", types only" : ""}`,
    })),
  };
})();
const against = names
  .flatMap((from) => names.map((to) => [from, to] as const))
  .filter(
    ([from, to]) =>
      places[to].as !== "" &&
      ((from === "core" && to !== "core") ||
        (from === "authority" && ["editor", "bridge"].includes(to)) ||
        (from === "editor" && ["authority", "bridge"].includes(to))) &&
      uses(from, to) > 0,
  );
if (against.length > 0) {
  throw new Error(`These imports go the wrong way: ${JSON.stringify(against)}`);
}

const sizes = (() => {
  const shown: readonly (readonly [Name, string])[] = [
    ["window", "The window"],
    ["authority", "The authority"],
    ["editor", "Typing and drawing text"],
    ["core", "The core"],
    ["shell", "The shell"],
    ["bridge", "The agents’ door"],
    ["simulation", "The simulation"],
    ["tests", "Tests"],
  ];
  const most = Math.max(...shown.map(([name]) => linesIn[name]));
  return {
    width: 640,
    height: shown.length * 38,
    boxes: shown.flatMap(([name, text], index) => [
      { id: `name ${name}`, x: 0, y: index * 38, w: 176, h: 30, look: "words", text },
      {
        id: `bar ${name}`,
        x: 190,
        y: index * 38,
        w: (linesIn[name] / most) * 360,
        h: 30,
        tone: name === "tests" || name === "simulation" ? "new" : "plain",
      },
      {
        id: `size ${name}`,
        x: 200 + (linesIn[name] / most) * 360,
        y: index * 38,
        w: 76,
        h: 30,
        look: "words",
        text: round(linesIn[name]),
      },
    ]),
    links: [],
  };
})();

const tour = (id: string, name: string, words: string, y: number) => ({
  id,
  x: 0,
  y,
  w: 640,
  h: 50,
  text: name,
  sub: words,
  file: `spikes/explain/walks/${id}.walk.json`,
});

writeWalk("whole-repo", {
  title: "The whole repository",
  drawings: { map, layers, sizes },
  steps: [
    {
      id: "map",
      part: "The idea",
      title: "One text, and everyone writes in the same one",
      words: `This is a text editor where you and your agents work in the same open files, at the same time, with the same rights. Almost every choice in the code follows from that one sentence.\n\nAn agent that edits files on disk behind your back does not need any of this. An agent that writes in the line above yours, while you type, needs all of it.\n\nClick any part to open the file where it starts.`,
      alone: true,
      draw: [{ of: "map" }],
    },
    {
      id: "authority",
      part: "Who decides",
      title: "The text does not live in the window",
      words: `The text that counts is kept by a separate program without a window, the *authority*. Every change goes through it, whoever makes it, and it puts them in order.\n\n**Why not simply keep it in the window?** Then an agent would have to go through the window, a slow disk would make typing stutter, and a window that crashed would take your text with it.`,
      code: code(SERVICE, "export class AuthorityService", 14, "export class AuthorityService"),
      draw: [lit("service")],
    },
    {
      id: "copy",
      part: "Who decides",
      title: "The window has a copy, and is allowed to run ahead",
      words: `Asking another program before showing each letter would feel slow. So the window writes in its own copy first and sorts it out afterwards.\n\nThat is the hardest part of the whole repository, and there are two walks about it: [what happens when you press a key](spikes/explain/walks/one-keystroke.walk.json), and [when you and an agent type at the same moment](spikes/explain/walks/two-at-once.walk.json).`,
      code: code(
        "packages/core/src/sync/optimistic-replica.ts",
        "export interface OptimisticReplica {",
        7,
      ),
      draw: [lit("window", "editor", "pipe", "service")],
    },
    {
      id: "core",
      part: "Who decides",
      title: "Both sides must work it out the same way",
      words: `If the window and the authority had each their own idea of how two changes fit together, the texts would slowly drift apart. So there is one set of rules, the *core*, and both use the very same code.\n\nIt may not use the disk, the screen, the clock or any library. It only knows text. That is what makes it possible to test it hard: see [how a large file stays quick](spikes/explain/walks/text-in-pieces.walk.json).`,
      code: code("packages/core/src/text/types.ts", "export interface Text ", 12),
      draw: [lit("core")],
    },
    {
      id: "one-way",
      part: "Keeping it apart",
      title: "The arrows only go down",
      words: `The numbers are how many files use the part below, counted in the code just now. The top row uses the core directly too: ${uses("window", "core")} files in the window, ${uses("shell", "core")} in the shell and ${uses("bridge", "core")} at the agents’ door. Those arrows are left out to keep the picture readable.\n\nNothing points up: the core uses nothing from the others, and the authority uses nothing from the window.\n\nThis is not a promise in a document. The check that must pass before a push fails if someone breaks it, and says why. Documents get old, a failing check does not.`,
      code: code(RULES, 'files: ["packages/core/**"]', 19, "packages/core stays zero-dependency"),
      draw: [{ of: "layers" }],
    },
    {
      id: "agents",
      part: "Agents",
      title: "Agents come in by the same door as you",
      words: `Everything that can be asked of the authority is in one table. The window uses it, and so does the small program that agents talk to. There is no smaller, safer table for agents.\n\nThat follows from the rule in the architecture notes: *agents can see and do literally everything that a human can in the app*. With one door, that is what you get unless you work against it.`,
      code: code(API, "applyRawChanges: defineCall({", 13),
      draw: [lit("agent", "in", "bridge", "up", "service")],
    },
    {
      id: "window-for-agents",
      part: "Agents",
      title: "What only a window can do, agents ask the window to do",
      words: `Showing a file, opening the stash, scrolling to a line: those belong to the window. So the authority passes the wish on, and the window does it **with the same functions your clicks use**. If a click works, so does the agent’s wish.\n\nThis walk is shown that way too.`,
      code: code(SCHEMAS, "export const WindowActionSchema", 16),
      draw: [lit("agent", "in", "bridge", "up", "window", "pipe")],
    },
    {
      id: "desk",
      part: "What is kept",
      title: "The desk is kept too, not only the text",
      words: `Which files are in the window, what is in the stash, marks you drew and answers you got: all of it is with the authority, next to the text. So it survives a restart, and an agent can read your marks although the window is closed.\n\nA mark holds on to **text**, not to a place on the screen. It moves when the lines above it change.`,
      code: code(DESK, "export class Desk {", 20),
      draw: [lit("desk", "store")],
    },
    {
      id: "disk",
      part: "What is kept",
      title: "The disk is just another one who writes",
      words: `Other programs change files too: a formatter, git, an agent with its own tools. A change on disk comes in as a change like any other. If you had nothing unsaved it goes straight in, and your cursor and undo stay as they were. If you did, you are asked.`,
      code: code(
        "packages/authority/src/authority/authority-service.ts",
        "private startWatchingFile(",
        16,
      ),
      draw: [lit("disk", "service")],
    },
    {
      id: "speed",
      part: "The window",
      title: "React decides what is there. It does not move it",
      words: `Buttons, menus and lists are drawn with React. Typing, scrolling and sheets that glide are not: they write to the page directly, once for each picture the screen shows, and stop by themselves when nothing moves any more.\n\nThe reason is time. There are about 8 to 16 thousandths of a second for each picture, and going through React for every one would use too much of it.\n\n[The window, part by part](spikes/explain/walks/the-window.walk.json) shows what is where.`,
      code: code(
        STAGE,
        "private runFrame(now: number): void {",
        10,
        "const isMoving = this.moveEverything(",
      ),
      draw: [lit("window", "editor")],
    },
    {
      id: "time",
      part: "Trusting it",
      title: "In the tests, time does what it is told",
      words: `The worst bugs here are about order: a reply that comes after the news it was about, a save that finishes late. You cannot find them by trying, because the order is different each time.\n\nSo the tests hold back every message and every disk read, and let them go in an order picked at random from a number. When a run fails, the same number gives the same order again, and the run is made shorter and shorter until only what matters is left.\n\n${link("The model", "simulation/window/model.ts", "export class WindowModel", 12)} that says what must be true may not use the app’s own logic. Otherwise it would agree with the app’s bugs.`,
      code: code(LANES, "deliverFromReadyLane(", 9),
      draw: [
        {
          lanes: [
            { id: "w", name: "The window" },
            { id: "t", name: "The test", sub: "decides who is next" },
            { id: "a", name: "The authority" },
          ],
          messages: [
            { from: "w", to: "t", text: "a change" },
            { from: "a", to: "t", text: "news from the disk" },
            { from: "t", to: "t", text: "hold both back" },
            { from: "t", to: "w", text: "the news first" },
            { from: "t", to: "a", text: "then the change" },
          ],
        },
      ],
    },
    {
      id: "sizes",
      part: "Trusting it",
      title: "Where the code is",
      words: `Counted just now. The window is the largest part, because how it feels is the product. The core is small, and should stay so. Green is there only to check the rest.`,
      alone: true,
      draw: [{ of: "sizes" }],
    },
    {
      id: "next",
      part: "Go on",
      title: "Where do you want to go next?",
      words: `Click one to open it. Or draw on this page, or write to the agent, and ask about anything here. The agent sees which step you were at.`,
      alone: true,
      draw: [
        {
          width: 640,
          height: 356,
          boxes: [
            tour(
              "one-keystroke",
              "What happens when you press a key",
              "through every part and back again, recorded",
              0,
            ),
            tour(
              "two-at-once",
              "When you and an agent type at the same moment",
              "the hardest piece of reasoning, letter by letter",
              60,
            ),
            tour(
              "text-in-pieces",
              "How a large file stays quick to type in",
              "the tree the text is kept in",
              120,
            ),
            tour(
              "the-window",
              "The window, part by part",
              "what you see, and the file that draws it",
              180,
            ),
            tour(
              "undo-order",
              "A change explained: undo, and then typing on",
              "the old code and the new code, side by side",
              240,
            ),
            tour(
              "the-stash",
              "A change explained: from the strip to the stash",
              "a large change, by its decisions",
              300,
            ),
          ],
          links: [],
        },
      ],
    },
  ],
});
