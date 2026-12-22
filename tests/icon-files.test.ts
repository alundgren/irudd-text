import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { ICNS_SIZES, ICO_SIZES, icnsFrom, icoFrom } from "../tools/icon-files.ts";

const ICONS_FOLDER = path.resolve(import.meta.dirname, "../apps/desktop/icons");
const PNG_START = "89504e470d0a1a0a";
const PNG_WIDTH_AT = 16;

function solidPicture(size: number, colour: readonly number[]) {
  return {
    size,
    png: Buffer.from(PNG_START, "hex"),
    rgba: Buffer.alloc(size * size * 4, Buffer.from(colour)),
  };
}

function widthsInIco(file: Buffer): readonly number[] {
  return Array.from({ length: file.readUInt16LE(4) }, (_, index) => {
    const start = file.readUInt32LE(6 + index * 16 + 12);
    const isPng = file.toString("hex", start, start + 8) === PNG_START;
    return isPng ? file.readUInt32BE(start + PNG_WIDTH_AT) : file.readInt32LE(start + 4);
  });
}

function pngWidthsInIcns(file: Buffer): ReadonlySet<number> {
  expect(file.toString("ascii", 0, 4)).toBe("icns");
  expect(file.readUInt32BE(4)).toBe(file.length);
  const widths = new Set<number>();
  for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) {
    expect(file.toString("hex", at + 8, at + 16)).toBe(PNG_START);
    widths.add(file.readUInt32BE(at + 8 + PNG_WIDTH_AT));
  }
  return widths;
}

describe("icon files", () => {
  it("holds every size Windows asks for", async () => {
    const file = await fs.readFile(path.join(ICONS_FOLDER, "icon.ico"));
    expect(widthsInIco(file)).toEqual([...ICO_SIZES]);
  });

  it("holds every size macOS asks for", async () => {
    const file = await fs.readFile(path.join(ICONS_FOLDER, "icon.icns"));
    expect([...pngWidthsInIcns(file)]).toEqual(ICNS_SIZES);
  });

  it("stores small Windows sizes as plain pixels, blue first", () => {
    const file = icoFrom([solidPicture(16, [1, 2, 3, 255])]);
    const pixelsAt = file.readUInt32LE(6 + 12) + 40;
    expect([...file.subarray(pixelsAt, pixelsAt + 4)]).toEqual([3, 2, 1, 255]);
  });

  it("refuses sizes the formats cannot hold", () => {
    expect(() => icoFrom([solidPicture(512, [0, 0, 0, 0])])).toThrow(RangeError);
    expect(() => icnsFrom([solidPicture(48, [0, 0, 0, 0])])).toThrow(RangeError);
  });
});
