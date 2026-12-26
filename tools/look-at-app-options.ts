import { parseArgs } from "node:util";
import type { WindowSize } from "./window-signals.ts";

export type LookStep =
  | { readonly kind: "click"; readonly x: number; readonly y: number }
  | { readonly kind: "choose"; readonly name: string }
  | {
      readonly kind: "drag";
      readonly fromX: number;
      readonly fromY: number;
      readonly toX: number;
      readonly toY: number;
    }
  | { readonly kind: "type"; readonly text: string }
  | { readonly kind: "press"; readonly keys: string }
  | { readonly kind: "wait"; readonly milliseconds: number };

export interface LookOptions {
  readonly showHelp: boolean;
  readonly openFilePath: string | undefined;
  readonly openFolderPath: string | undefined;
  readonly picturePath: string | undefined;
  readonly size: WindowSize | undefined;
  readonly checksPage: boolean;
  readonly steps: readonly LookStep[];
}

export const LOOK_USAGE = `Save a picture of the running desktop app.

Usage: vp run look [options]

  --open <file>    Open a copy of this file. The file itself is never changed.
  --folder <dir>   Open this folder. It is not copied, so a save changes it.
  --out <png>      Where to save the picture. Defaults to a new file in the
                   system temp folder. The path is printed when done.
  --size <w>x<h>   Make the window this big first, for example 480x600.
  --check          Also look for mistakes a program can measure: content that is
                   cut off, controls you cannot reach, words on top of each
                   other, two gold buttons at once, and errors in the console.
                   Fails when it finds one. "note" lines never fail.
  --help           Show this text.

Steps run in the order given, before the picture is taken:

  --click <x>,<y>  Click at this point, in pixels from the window's top left.
  --choose <name>  Click the control with this name, for example "Files".
  --drag <x>,<y>,<x>,<y>
                   Drag from the first point to the second.
  --type <text>    Type this text.
  --press <keys>   Press a key or chord, for example Enter or Control+a.
  --wait <ms>      Wait, for example for a save to finish.

Example:
  vp run look --open README.md --click 200,90 --type hello --out look.png
  vp run look --open README.md --size 480x600 --check

The window stays hidden, so nothing appears on screen. The picture shows the
page only. It cannot show the native menu bar, and keys are sent to the page
directly, so it does not prove that a real key press reaches the app.
`;

const MAX_WAIT_MILLISECONDS = 10_000;
const CLICK_POINT_PATTERN = /^(\d+),(\d+)$/;
const DRAG_PATTERN = /^\d+,\d+,\d+,\d+$/;
const SIZE_PATTERN = /^([1-9]\d*)x([1-9]\d*)$/;
const WHOLE_NUMBER_PATTERN = /^\d+$/;

function parseClick(value: string): LookStep {
  const match = CLICK_POINT_PATTERN.exec(value);
  if (!match) {
    throw new Error(`--click needs <x>,<y> in whole pixels, for example 200,90. Got "${value}".`);
  }
  return { kind: "click", x: Number(match[1]), y: Number(match[2]) };
}

function parseDrag(value: string): LookStep {
  if (!DRAG_PATTERN.test(value)) {
    throw new Error(
      `--drag needs <x>,<y>,<x>,<y> in whole pixels, for example 20,90,400,90. Got "${value}".`,
    );
  }
  const [fromX = 0, fromY = 0, toX = 0, toY = 0] = value.split(",").map(Number);
  return { kind: "drag", fromX, fromY, toX, toY };
}

function parseWait(value: string): LookStep {
  const milliseconds = WHOLE_NUMBER_PATTERN.test(value) ? Number(value) : Number.NaN;
  if (!(milliseconds <= MAX_WAIT_MILLISECONDS)) {
    throw new Error(
      `--wait needs whole milliseconds up to ${MAX_WAIT_MILLISECONDS}. Got "${value}".`,
    );
  }
  return { kind: "wait", milliseconds };
}

function parseSize(value: string): WindowSize {
  const match = SIZE_PATTERN.exec(value);
  if (!match) {
    throw new Error(`--size needs <width>x<height>, for example 480x600. Got "${value}".`);
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

const STEP_PARSERS: Readonly<Record<string, (value: string) => LookStep>> = {
  click: parseClick,
  choose: (name) => ({ kind: "choose", name }),
  drag: parseDrag,
  type: (text) => ({ kind: "type", text }),
  press: (keys) => ({ kind: "press", keys }),
  wait: parseWait,
};

export function parseLookOptions(commandLineArguments: readonly string[]): LookOptions {
  const { values, tokens } = parseArgs({
    args: [...commandLineArguments],
    options: {
      help: { type: "boolean", default: false },
      open: { type: "string" },
      folder: { type: "string" },
      out: { type: "string" },
      size: { type: "string" },
      check: { type: "boolean", default: false },
      click: { type: "string", multiple: true },
      choose: { type: "string", multiple: true },
      drag: { type: "string", multiple: true },
      type: { type: "string", multiple: true },
      press: { type: "string", multiple: true },
      wait: { type: "string", multiple: true },
    },
    strict: true,
    allowPositionals: false,
    tokens: true,
  });

  const steps: LookStep[] = [];
  for (const token of tokens) {
    if (token.kind !== "option" || token.value === undefined) {
      continue;
    }
    const parseStep = STEP_PARSERS[token.name];
    if (parseStep) {
      steps.push(parseStep(token.value));
    }
  }

  return {
    showHelp: values.help,
    openFilePath: values.open,
    openFolderPath: values.folder,
    picturePath: values.out,
    size: values.size === undefined ? undefined : parseSize(values.size),
    checksPage: values.check,
    steps,
  };
}
