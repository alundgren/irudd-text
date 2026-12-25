import type { ReactNode } from "react";
import type { MenuAction } from "../../ipc.contract.ts";
import { useCanMark } from "../app/desk-context.ts";
import { IS_MAC, shortcutText } from "../shared/shortcut-text.ts";

const KEYS: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  [
    "Files",
    [
      ["Go to a file", "goToFile"],
      ["Find in this file", "find"],
      ["Find in all files", "findInFolder"],
      ["Show or hide the files", "toggleFiles"],
      ["Back to the file before", "previousFile"],
      ["Save", "save"],
      ["Close", "close"],
    ],
  ],
  [
    "Stash",
    [
      ["Open or close the stash", "stash"],
      ["Put a file in the stash", "putAway"],
      ["Next file in the stash", "nextInStash"],
      ["Previous file in the stash", "previousInStash"],
    ],
  ],
  [
    "Looking",
    [
      ["Back to the files", "backToFiles"],
      ["Close-up of a preview or picture", "closeUp"],
      ["Zoom in on the close-up", "zoomIn"],
      ["Zoom out", "zoomOut"],
    ],
  ],
];

const MARK_KEYS: (typeof KEYS)[number] = [
  "Marks",
  [
    ["Mark what is selected", "markSelection"],
    ["Send", "sendMarks"],
  ],
];

const MOUSE: readonly (readonly [string, string])[] = [
  ["Put a file in the stash", "Drag its top edge up. Settings has quicker ways"],
  ["Open the stash and go back", `Pinch, or ${IS_MAC ? "⌘" : "Ctrl"} + wheel`],
  ["Zoom in a close-up", `Pinch, or ${IS_MAC ? "⌘" : "Ctrl"} + wheel`],
  ["Take a file from the stash", "Click it, or drag it to Left, Full or Right"],
  ["Pick a file by name", "Type in the open stash, then Enter. Shift + Enter shows it beside"],
  ["Let two files share the window", "Drag one from the file list to Left or Right"],
  ["Share the window differently", "Drag the middle between the two"],
  ["Close a file", "Drag it to the file list"],
  ["Undo a move", `${IS_MAC ? "⌘" : "Ctrl"} + Z in the stash`],
];

const MARK_MOUSE: typeof MOUSE = [
  ["Move the message box", "Drag it. Double-click puts it back"],
  ["Mark without choosing a tool", `${IS_MAC ? "⌥" : "Alt"} + drag`],
];

export function KeysPage(): ReactNode {
  const canMark = useCanMark();
  const keys = canMark ? [...KEYS, MARK_KEYS] : KEYS;
  const mouse = canMark ? [...MOUSE, ...MARK_MOUSE] : MOUSE;
  return (
    <>
      {keys.map(([title, shortcuts]) => (
        <section key={title} aria-label={title}>
          <h3>{title}</h3>
          <dl className="keys">
            {shortcuts.map(([words, action]) => (
              <div key={action}>
                <dt>{words}</dt>
                <dd>{shortcutText(action as MenuAction)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <section aria-label="Mouse">
        <h3>Mouse</h3>
        <dl className="keys">
          {mouse.map(([words, how]) => (
            <div key={words}>
              <dt>{words}</dt>
              <dd>{how}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}
