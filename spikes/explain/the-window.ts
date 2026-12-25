import { withTheRealWindow, type PlaceInPicture } from "./pictures.ts";
import { code, link, writeWalk } from "./walk-file.ts";

const R = "apps/desktop/src/renderer";

const { places, size, main, stash, marked } = await withTheRealWindow(async (taker) => {
  const { page, take, placeOf, size } = taker;
  const item = (name: string) => page.getByRole("treeitem", { name, exact: true });
  await item("design").click();
  await item("architecture.md").click();
  await page.waitForTimeout(500);
  const architecture = page.getByRole("region", { name: "architecture.md", exact: true });
  await architecture.getByRole("button", { name: "Put in the stash" }).click();
  await item("shell-wireframe.html").click();
  await page.waitForTimeout(500);
  await page
    .getByRole("region", { name: "shell-wireframe.html", exact: true })
    .getByRole("button", { name: "Put in the stash" })
    .click();
  await item("shell.md").click();
  await page.waitForTimeout(700);
  await page
    .getByRole("region", { name: "shell.md", exact: true })
    .getByRole("radio", { name: "Preview" })
    .click();
  const stashButton = page.getByRole("button", { name: /^Stash \d/ });
  await stashButton.click();
  await page.waitForTimeout(900);
  await architecture.locator("header h2").hover();
  const stashPicture = await take("stash");
  const stashCard = await placeOf('[aria-label="architecture.md"] .paper');
  const stashBar = await placeOf(".stash-bar");
  const stashSearch = await placeOf(".stash-search");
  await architecture.getByRole("button", { name: "Show architecture.md on the left" }).click();
  await page.waitForTimeout(600);
  await architecture.getByRole("radio", { name: "Text" }).click();
  const mainPicture = await take("window");
  const found: Record<string, PlaceInPicture> = {
    bar: await placeOf(".top-bar"),
    files: await placeOf(".files-panel"),
    sheet: await placeOf('[aria-label="architecture.md"] .paper'),
    header: await placeOf('[aria-label="architecture.md"] header'),
    text: await placeOf('[aria-label="architecture.md"] .text-pane'),
    page: await placeOf('[aria-label="shell.md"] .page-pane'),
    middle: await placeOf(".sheet-edge"),
    tools: await placeOf(".tools"),
    stashButton: await placeOf(".stash-button"),
    agent: await placeOf(".agent-button"),
    stashCard,
    stashBar,
    stashSearch,
  };
  await page.getByRole("radio", { name: "Box" }).click();
  const text = found["text"]!;
  await page.mouse.move(text.x + 90, text.y + 130);
  await page.mouse.down();
  await page.mouse.move(text.x + 330, text.y + 215, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.type("Why is this a program of its own?");
  const markedPicture = await take("marks");
  found["composer"] = await placeOf(".composer");
  found["mark"] = { x: text.x + 80, y: text.y + 120, w: 380, h: 170 };
  return { places: found, size, main: mainPicture, stash: stashPicture, marked: markedPicture };
});

const whole = { x: 0, y: 0, w: size.w, h: size.h };
const picture = (
  file: string,
  ...frames: readonly (readonly [string, PlaceInPicture, object?])[]
) => ({
  width: size.w,
  height: size.h,
  boxes: [
    { id: `0 ${file}`, ...whole, look: "picture", picture: file, text: "The window" },
    ...frames.map(([id, place, more]) => ({
      id,
      ...place,
      look: "area",
      tone: "lit",
      ...more,
    })),
  ],
  links: [],
});
const here = (file: string, name: string) => [picture(file, ["here", places[name]!])];

const parts: readonly (readonly [string, string, string, string])[] = [
  ["bar", "the bar", `${R}/app/TopBar.tsx`, "export function TopBar("],
  ["files", "the file list", `${R}/files/FilesPanel.tsx`, "export function FilesPanel("],
  ["text", "the text", `${R}/sheets/TextPane.tsx`, "export function TextPane("],
  ["page", "the preview", `${R}/preview/PagePane.tsx`, "export function PagePane("],
];
const links = new Intl.ListFormat("en").format(
  parts.map(([, name, file, line]) => link(name, file, line)),
);

writeWalk("the-window", {
  title: "The window, part by part",
  steps: [
    {
      id: "all",
      part: "What you see",
      title: "Four parts, and the file that draws each",
      words: `This is a picture of the real window, taken when this walk was made. The parts are ${links}.\n\nThe steps after this go through them one by one: what it is for, and where the surprising things are.`,
      code: code(`${R}/app/App.tsx`, "export function App(", 10),
      draw: [
        picture(main, ...parts.map(([name]) => [name, places[name]!, { tone: "plain" }] as const)),
      ],
    },
    {
      id: "bar",
      part: "What you see",
      title: "The bar holds what is about the whole window",
      words: `The folder and finding on the left, the drawing tools and the stash in the middle, agents on the right. What is about **one file** is on that file instead.\n\nNothing in the bar knows how to do anything itself. It asks ${link("`DeskWindow`", `${R}/app/desk-window.ts`, "export class DeskWindow {", 6)}, and so does the keyboard, the menu and the agent.`,
      code: code(`${R}/app/TopBar.tsx`, "export function TopBar(", 12),
      draw: here(main, "bar"),
    },
    {
      id: "files",
      part: "What you see",
      title: "The file list draws only the rows you can see",
      words: `A folder may hold tens of thousands of files, so the list does not make a row for each. It works out which rows are in view and makes only those. A row that scrolls out of view is thrown away.\n\nA folder is read from disk when you open it, not before. That is why opening a large repository takes no time.`,
      code: code(`${R}/files/file-tree-view.ts`, "export class FileTreeView", 12),
      draw: here(main, "files"),
    },
    {
      id: "sheet",
      part: "Files",
      title: "A file is a sheet of paper that can be picked up",
      words: `React makes the sheet. But where it is, and how large, is decided for each picture on the screen by the *stage*, which eases everything towards where it should be.\n\nThat is how a sheet can be thrown into the stash and caught on the way.`,
      code: code(
        `${R}/sheets/stage.ts`,
        "private moveEverything(seconds",
        21,
        "standing.easeTo(goal",
      ),
      draw: here(main, "sheet"),
    },
    {
      id: "text",
      part: "Files",
      title: "The text is our own, not a ready-made editor",
      words: `Letters, cursor, selection and colours are drawn by the app itself. This is what makes it possible for the glass to know exactly which word you drew a line under, and for an agent’s letters to appear above yours without your cursor jumping.\n\nColours are painted on top of plain text, not made with an element for each word. So a line is one piece of text, however colourful.`,
      code: code(
        "packages/editor-view/src/surface/editor-surface.ts",
        "export class EditorSurface",
        14,
      ),
      draw: here(main, "text"),
    },
    {
      id: "page",
      part: "Files",
      title: "A page is made from the file, never let in",
      words: `Markdown is read into headings, lists and paragraphs, and each of them is drawn as an element. Nothing written in the file is ever put into the window as HTML.\n\nReal HTML files are shown too, but in a closed frame that cannot reach the network or the editor.\n\nThe page you read now is drawn here as well: a walk is just another kind of file with a preview.`,
      code: code(`${R}/preview/PagePane.tsx`, "export function PagePane(", 17, 'case "walk":'),
      draw: here(main, "page"),
    },
    {
      id: "middle",
      part: "Files",
      title: "Two files, and one edge between them",
      words: `At most two files share the window, and what one gains the other gives. More than two and you would be tending windows instead of reading.\n\nIt also keeps this simple: the whole arrangement is a short list of files, and one number for how much the left one gets.`,
      code: code(`${R}/sheets/arrangement.ts`, "export interface Arrangement {", 6),
      draw: [
        picture(main, [
          "here",
          { ...places["middle"]!, x: places["middle"]!.x - 14, w: places["middle"]!.w + 28 },
        ]),
      ],
    },
    {
      id: "marks",
      part: "The glass",
      title: "Over it all lies a sheet of glass",
      words: `Draw on anything, write a few words, and send it to an agent. A mark is not a picture on top: it holds on to the **text** under it, and stays with it when lines are added above.\n\nMarks are placed from where the text is, on both text and pages, by the same few functions.`,
      code: code(`${R}/glass/mark-geometry.ts`, "export function placeShape(", 10),
      draw: here(marked, "mark"),
    },
    {
      id: "composer",
      part: "The glass",
      title: "Marks are sent together, as one question",
      words: `An agent takes a while to answer. So you can mark several things, say something about all of them, and go on reading while it thinks. The answer lands beside each mark.\n\nThe agent gets the marked words as they are **when it reads them**, and a picture of what you drew.`,
      code: code(`${R}/glass/Composer.tsx`, "export function Composer(", 14),
      draw: here(marked, "composer"),
    },
    {
      id: "stash",
      part: "The stash",
      title: "Above the window is the stash",
      words: `The files you want at hand but not in view. They lie where you put them, and nothing is sorted for you. Typing finds one by name.\n\nThe cards are the **same sheets** as in the window, only smaller, so what you see on a card is really the file.`,
      code: code(`${R}/sheets/stash-layout.ts`, "export function", 14),
      draw: here(stash, "stashCard"),
    },
    {
      id: "stash-bar",
      part: "The stash",
      title: "The bottom is the window you came from",
      words: `Left, full and right are the three places a file can go. Drop a card on one, or press its button on the card.\n\nHow it came to be this way is a walk of its own: [from the strip to the stash](spikes/explain/walks/the-stash.walk.json).`,
      code: code(`${R}/sheets/WindowParts.tsx`, "export function WindowParts(", 20),
      draw: here(stash, "stashBar"),
    },
  ],
});
