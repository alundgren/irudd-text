import { parseArgs } from "node:util";

export type LookStep =
  | { readonly kind: "click"; readonly x: number; readonly y: number }
  | { readonly kind: "type"; readonly text: string }
  | { readonly kind: "press"; readonly keys: string }
  | { readonly kind: "wait"; readonly milliseconds: number };

export interface LookOptions {
  readonly showHelp: boolean;
  readonly openFilePath: string | undefined;
  readonly picturePath: string | undefined;
  readonly steps: readonly LookStep[];
}

export const LOOK_USAGE = `Save a picture of the running desktop app.

Usage: vp run look [options]

  --open <file>    Open a copy of this file. The file itself is never changed.
                   Without it the app starts with an empty untitled buffer.
  --out <png>      Where to save the picture. Defaults to a new file in the
                   system temp folder. The path is printed when done.
  --help           Show this text.

Steps run in the order given, before the picture is taken:

  --click <x>,<y>  Click at this point, in pixels from the window's top left.
  --type <text>    Type this text.
  --press <keys>   Press a key or chord, for example Enter or Control+a.
  --wait <ms>      Wait, for example for a save to finish.

Example:
  vp run look --open README.md --click 200,90 --type hello --out look.png

The window stays hidden, so nothing appears on screen. The picture shows the
page only. It cannot show the native menu bar, and keys are sent to the page
directly, so it does not prove that a real key press reaches the app.
`;

const MAX_WAIT_MILLISECONDS = 10_000;
const CLICK_POINT_PATTERN = /^(\d+),(\d+)$/;
const WHOLE_NUMBER_PATTERN = /^\d+$/;

function parseClick(value: string): LookStep {
  const match = CLICK_POINT_PATTERN.exec(value);
  if (!match) {
    throw new Error(`--click needs <x>,<y> in whole pixels, for example 200,90. Got "${value}".`);
  }
  return { kind: "click", x: Number(match[1]), y: Number(match[2]) };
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

const STEP_PARSERS: Readonly<Record<string, (value: string) => LookStep>> = {
  click: parseClick,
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
      out: { type: "string" },
      click: { type: "string", multiple: true },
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
    picturePath: values.out,
    steps,
  };
}
