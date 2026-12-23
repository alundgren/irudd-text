import { expect, it } from "vite-plus/test";
import { DeskStore } from "../packages/authority/src/persistence/desk-store.ts";
import { StateDatabase } from "../packages/authority/src/persistence/state-database.ts";

it("opens a strip saved before widths and zoom went away", () => {
  const database = new StateDatabase(":memory:");
  const saved = {
    folderId: null,
    sheets: [
      { uri: "file:///a.ts", view: "text", loose: false, width: "twoThirds" },
      { uri: "file:///b.ts", view: "both", loose: true, width: "half" },
    ],
    activeUri: "file:///b.ts",
    zoom: 0.4,
    drafts: [],
  };
  database.sqlite
    .prepare("INSERT INTO window_state (key, value) VALUES ('strip', :value)")
    .run({ value: JSON.stringify(saved) });

  const strip = new DeskStore(database).loadStrip(null);

  expect(strip?.activeUri).toBe("file:///b.ts");
  expect(strip?.sheets.map(({ uri, width }) => [uri, width])).toEqual([
    ["file:///a.ts", undefined],
    ["file:///b.ts", "half"],
  ]);
});
