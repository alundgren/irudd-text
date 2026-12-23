import type { ReactNode } from "react";
import type { MenuAction } from "../../ipc.contract.ts";
import { IS_MAC, shortcutText } from "../shared/shortcut-text.ts";

const KEYS: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  [
    "Files",
    [
      ["Go to a file", "goToFile"],
      ["Find in this file", "find"],
      ["Find in all files", "findInFolder"],
      ["Show or hide the files", "toggleFiles"],
      ["Next file", "nextSheet"],
      ["Previous file", "previousSheet"],
      ["Save", "save"],
      ["Close", "close"],
    ],
  ],
  [
    "Looking",
    [
      ["Show all", "showAll"],
      ["Normal size", "normalSize"],
      ["Closer", "zoomIn"],
      ["Further away", "zoomOut"],
    ],
  ],
  [
    "Marks",
    [
      ["Mark what is selected", "markSelection"],
      ["Send", "sendMarks"],
    ],
  ],
];

const MOUSE: readonly (readonly [string, string])[] = [
  ["Move along the strip", "Shift + wheel, or drag the desk"],
  ["Look closer or further away", `Pinch, or ${IS_MAC ? "⌘" : "Ctrl"} + wheel`],
  ["Move a file", "Drag its top edge, or any part from further away"],
  ["Change how wide a file is", "Drag its right edge. Double-click the edge to fit the text"],
  ["Keep a file on the strip", "Double-click its top edge"],
  ["Mark without choosing a tool", `${IS_MAC ? "⌥" : "Alt"} + drag`],
];

export function KeysPage(): ReactNode {
  return (
    <>
      {KEYS.map(([title, keys]) => (
        <section key={title} aria-label={title}>
          <h3>{title}</h3>
          <dl className="keys">
            {keys.map(([words, action]) => (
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
          {MOUSE.map(([words, how]) => (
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
