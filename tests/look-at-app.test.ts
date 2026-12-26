import { describe, expect, it } from "vite-plus/test";
import { parseLookOptions } from "../tools/look-at-app-options.ts";

describe("look at app options", () => {
  it("keeps steps in the order they were given", () => {
    const options = parseLookOptions([
      "--type",
      "first",
      "--click",
      "200,90",
      "--press",
      "Control+a",
      "--wait",
      "250",
      "--type",
      "last",
    ]);

    expect(options.steps).toEqual([
      { kind: "type", text: "first" },
      { kind: "click", x: 200, y: 90 },
      { kind: "press", keys: "Control+a" },
      { kind: "wait", milliseconds: 250 },
      { kind: "type", text: "last" },
    ]);
  });

  it("reads the file to open and where to save the picture", () => {
    const options = parseLookOptions(["--open", "notes.txt", "--out", "look.png"]);

    expect(options).toEqual({
      showHelp: false,
      openFilePath: "notes.txt",
      openFolderPath: undefined,
      picturePath: "look.png",
      size: undefined,
      checksPage: false,
      steps: [],
    });
  });

  it("reads the folder to open, controls to choose and what to drag", () => {
    const options = parseLookOptions(["--folder", "docs", "--choose", "Read", "--drag", "1,2,3,4"]);

    expect(options.openFolderPath).toBe("docs");
    expect(options.steps).toEqual([
      { kind: "choose", name: "Read" },
      { kind: "drag", fromX: 1, fromY: 2, toX: 3, toY: 4 },
    ]);
    expect(() => parseLookOptions(["--drag", "1,2,3"])).toThrow("--drag needs");
  });

  it("needs nothing to take a picture of an empty desk", () => {
    expect(parseLookOptions([])).toEqual({
      showHelp: false,
      openFilePath: undefined,
      openFolderPath: undefined,
      picturePath: undefined,
      size: undefined,
      checksPage: false,
      steps: [],
    });
  });

  it("rejects a click that is not two whole pixel numbers", () => {
    expect(() => parseLookOptions(["--click", "200"])).toThrow("--click needs <x>,<y>");
    expect(() => parseLookOptions(["--click", "20.5,90"])).toThrow("--click needs <x>,<y>");
  });

  it("rejects a wait that is not a bounded whole number", () => {
    expect(() => parseLookOptions(["--wait", "soon"])).toThrow("--wait needs whole milliseconds");
    expect(() => parseLookOptions(["--wait", "60000"])).toThrow("--wait needs whole milliseconds");
  });

  it("reads the window size and whether to check the page", () => {
    const options = parseLookOptions(["--size", "480x600", "--check"]);

    expect(options.size).toEqual({ width: 480, height: 600 });
    expect(options.checksPage).toBe(true);
    expect(() => parseLookOptions(["--size", "480"])).toThrow("--size needs <width>x<height>");
    expect(() => parseLookOptions(["--size", "0x600"])).toThrow("--size needs <width>x<height>");
  });

  it("rejects options it does not know", () => {
    expect(() => parseLookOptions(["--record-video"])).toThrow();
  });
});
