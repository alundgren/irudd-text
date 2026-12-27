import { describe, expect, it } from "vite-plus/test";
import {
  splitFileName,
  splitJoinedDirectories,
} from "../apps/desktop/src/renderer/files/row-label.ts";
import {
  EDGE_ZONE_PX,
  MAX_NATIVE_HEIGHT_PX,
  ScrollSpace,
} from "../apps/desktop/src/renderer/files/scroll-space.ts";
import { scrollTopThatShowsRow } from "../apps/desktop/src/renderer/files/scroll-target.ts";
import {
  findStickyHeaders,
  maxStickyHeaders,
} from "../apps/desktop/src/renderer/files/sticky-headers.ts";
import type {
  EntryRow,
  OpenBranch,
  RowWithAncestors,
} from "../apps/desktop/src/renderer/files/tree-rows.ts";

const ROW_HEIGHT = 24;
const VIEWPORT_HEIGHT = 480;

describe("scrolling content taller than the browser allows", () => {
  const contentHeight = 48_000_000;
  const highestContentTop = contentHeight - VIEWPORT_HEIGHT;
  const highestNativeTop = MAX_NATIVE_HEIGHT_PX - VIEWPORT_HEIGHT;

  function openSpace(height = contentHeight): ScrollSpace {
    const space = new ScrollSpace();
    space.resize(height, VIEWPORT_HEIGHT);
    return space;
  }

  it("uses real pixels while the content fits", () => {
    const space = openSpace(100_000);
    expect(space.nativeHeight).toBe(100_000);
    space.followNativeScroll(70_123.5);
    expect(space.contentTop).toBe(70_123.5);
    space.scrollTo(1_000_000);
    expect(space.nativeTop).toBe(100_000 - VIEWPORT_HEIGHT);
  });

  it("caps the native height and scrolls one to one near both ends", () => {
    const space = openSpace();
    expect(space.nativeHeight).toBe(MAX_NATIVE_HEIGHT_PX);
    space.scrollTo(EDGE_ZONE_PX - 10);
    expect(space.nativeTop).toBe(EDGE_ZONE_PX - 10);
    space.scrollTo(highestContentTop - 500);
    expect(space.nativeTop).toBe(highestNativeTop - 500);
    space.scrollTo(highestContentTop);
    expect(space.nativeTop).toBe(highestNativeTop);
  });

  it("maps the middle evenly, without jumps where the zones meet", () => {
    const space = openSpace();
    let previousContentTop = -1;
    for (let nativeTop = 0; nativeTop <= highestNativeTop; nativeTop += 10_000) {
      space.followNativeScroll(nativeTop);
      expect(space.contentTop).toBeGreaterThan(previousContentTop);
      expect(space.contentTop - previousContentTop).toBeLessThan(62_000);
      previousContentTop = space.contentTop;
    }
    space.followNativeScroll(highestNativeTop / 2);
    expect(space.contentTop).toBeCloseTo(highestContentTop / 2, 3);
  });

  it("moves content exactly as far as a small scroll, then realigns the scrollbar when it stops", () => {
    const space = openSpace();
    space.scrollTo(20_000_000);
    const startNativeTop = space.nativeTop;
    for (let step = 1; step <= 100; step++) {
      space.followNativeScroll(startNativeTop + step * 100);
    }
    expect(space.contentTop).toBeCloseTo(20_010_000, 6);

    expect(space.realignNativeTop()).toBe(true);
    expect(space.contentTop).toBeCloseTo(20_010_000, 6);
    expect(space.nativeTop - startNativeTop).toBeLessThan(2_000);
    expect(space.realignNativeTop()).toBe(false);
  });

  it("keeps the exact content position when the browser rounds the native one", () => {
    const space = openSpace();
    space.scrollTo(20_000_004);
    space.acceptRoundedNativeTop(Math.round(space.nativeTop));
    expect(space.followNativeScroll(space.nativeTop)).toBe(false);
    expect(space.contentTop).toBe(20_000_004);
  });

  it("stays inside the content when it shrinks", () => {
    const space = openSpace();
    space.scrollTo(highestContentTop);
    space.resize(240, VIEWPORT_HEIGHT);
    expect(space.contentTop).toBe(0);
    expect(space.nativeTop).toBe(0);
  });

  it("snaps cleanly to the exact start and end when continuous small scrolls reach the native edges", () => {
    const space = openSpace();
    space.scrollTo(20_000_000);
    space.followNativeScroll(highestNativeTop - 10);
    space.followNativeScroll(highestNativeTop);
    expect(space.contentTop).toBe(highestContentTop);

    space.scrollTo(20_000_000);
    space.followNativeScroll(10);
    space.followNativeScroll(0);
    expect(space.contentTop).toBe(0);
  });
});

describe("scrolling a row into view", () => {
  const base = { rowHeight: ROW_HEIGHT, scrollTop: 1_000, viewportHeight: 480, topInset: 48 };

  it("moves only as far as needed for nearest", () => {
    const nearest = { ...base, alignment: "nearest" } as const;
    expect(scrollTopThatShowsRow({ ...nearest, rowTop: 1_200 })).toBe(1_000);
    expect(scrollTopThatShowsRow({ ...nearest, rowTop: 1_048 })).toBe(1_000);
    expect(scrollTopThatShowsRow({ ...nearest, rowTop: 1_024 })).toBe(976);
    expect(scrollTopThatShowsRow({ ...nearest, rowTop: 1_470 })).toBe(1_014);
    expect(scrollTopThatShowsRow({ ...nearest, rowTop: 0 })).toBe(0);
  });

  it("places the row under the sticky headers, or in the middle of what they leave free", () => {
    expect(scrollTopThatShowsRow({ ...base, rowTop: 1_200, alignment: "top" })).toBe(1_152);
    expect(scrollTopThatShowsRow({ ...base, rowTop: 1_200, alignment: "center" })).toBe(948);
  });

  it("prefers the top when the viewport has no room to spare", () => {
    const tiny = { ...base, viewportHeight: 60, rowTop: 1_200 };
    expect(scrollTopThatShowsRow({ ...tiny, alignment: "nearest" })).toBe(1_152);
  });
});

describe("sticky folder headers", () => {
  interface Folder {
    readonly name: string;
    readonly children: readonly (Folder | string)[];
  }

  function layOut(folders: readonly (Folder | string)[]): readonly RowWithAncestors[] {
    const located: RowWithAncestors[] = [];
    const visit = (item: Folder | string, ancestors: readonly OpenBranch[]): void => {
      const isFolder = typeof item !== "string";
      const name = isFolder ? item.name : item;
      const row = { kind: "entry", key: name, expanded: isFolder } as EntryRow;
      const rowIndex = located.length;
      const placed = { row, rowIndex, endRowIndex: rowIndex + 1, ancestors };
      located.push(placed);
      if (isFolder) {
        const branch = { row, rowIndex, endRowIndex: rowIndex + countRows(item) };
        located[rowIndex] = { ...branch, ancestors };
        for (const child of item.children) {
          visit(child, [...ancestors, branch]);
        }
      }
    };
    for (const folder of folders) {
      visit(folder, []);
    }
    return located;
  }

  function countRows(item: Folder | string): number {
    return typeof item === "string"
      ? 1
      : 1 + item.children.reduce((total, child) => total + countRows(child), 0);
  }

  const files = (prefix: string, count: number): readonly string[] =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`);

  const layout = layOut([
    { name: "a", children: [{ name: "a/b", children: files("ab", 5) }, ...files("a", 2)] },
    { name: "c", children: [{ name: "c/d", children: files("cd", 3) }] },
    ...files("z", 30),
  ]);

  function headersAt(scrollTop: number): readonly string[] {
    return findStickyHeaders({
      scrollTop,
      viewportHeight: VIEWPORT_HEIGHT,
      rowHeight: ROW_HEIGHT,
      getRowWithAncestors: (rowIndex) => layout[rowIndex],
    }).map(({ row, top }) => `${row.key}@${top}`);
  }

  it("pins nothing at rest and pins a folder as soon as it is scrolled past", () => {
    expect(headersAt(0)).toEqual([]);
    expect(headersAt(1)).toEqual(["a@0", "a/b@24"]);
  });

  it("pushes the inner folder out first, then the outer one", () => {
    expect(headersAt(5 * ROW_HEIGHT)).toEqual(["a@0", "a/b@24"]);
    expect(headersAt(5 * ROW_HEIGHT + 10)).toEqual(["a@0", "a/b@14"]);
    expect(headersAt(6 * ROW_HEIGHT)).toEqual(["a@0"]);
    expect(headersAt(8 * ROW_HEIGHT + 10)).toEqual(["a@-10"]);
    expect(headersAt(9 * ROW_HEIGHT)).toEqual([]);
    expect(headersAt(9 * ROW_HEIGHT + 1)).toEqual(["c@0", "c/d@24"]);
  });

  it("never covers a row that was scrolled to just below its own folders", () => {
    for (const { rowIndex, ancestors } of layout) {
      const scrollTop = scrollTopThatShowsRow({
        rowTop: rowIndex * ROW_HEIGHT,
        rowHeight: ROW_HEIGHT,
        scrollTop: 0,
        viewportHeight: VIEWPORT_HEIGHT,
        topInset: ancestors.length * ROW_HEIGHT,
        alignment: "top",
      });
      const headers = headersAt(scrollTop);
      const rowTopInViewport = rowIndex * ROW_HEIGHT - scrollTop;
      expect(headers.length * ROW_HEIGHT).toBeLessThanOrEqual(rowTopInViewport);
    }
  });

  it("leaves most of a short viewport for ordinary rows", () => {
    expect(maxStickyHeaders(2_000, ROW_HEIGHT)).toBe(7);
    expect(maxStickyHeaders(120, ROW_HEIGHT)).toBe(2);
    expect(maxStickyHeaders(40, ROW_HEIGHT)).toBe(0);
  });
});

describe("splitting names for middle truncation", () => {
  const whole = (name: string) => ({ start: name, end: "" });

  it("keeps the extension and a short stem tail apart so numbered files stay distinct", () => {
    expect(splitFileName("component.tsx")).toEqual({ start: "compon", end: "ent.tsx" });
    expect(splitFileName("file-tree.test.ts")).toEqual({ start: "file-tre", end: "e.test.ts" });
    expect(splitFileName("backup.tar.gz")).toEqual({ start: "backup", end: ".tar.gz" });
    expect(splitFileName("release-1.2.zip")).toEqual({ start: "release-", end: "1.2.zip" });
    expect(splitFileName(".env.production")).toEqual({ start: ".env", end: ".production" });
    expect(splitFileName(".test.tsx")).toEqual({ start: ".tes", end: "t.tsx" });
    expect(splitFileName("Meeting notes 12.docx")).toEqual({
      start: "Meeting notes",
      end: " 12.docx",
    });
    expect(splitFileName("very-long-module-file-01.ts").end).toBe("-01.ts");
    expect(splitFileName("very-long-module-file-02.ts").end).toBe("-02.ts");
  });

  it("leaves short names without a real extension whole and splits long extensionless names", () => {
    for (const name of ["Makefile", ".gitignore", "trailing."]) {
      expect(splitFileName(name)).toEqual(whole(name));
    }
    const longWithoutExt = "very-long-configuration-manifest-v2";
    const splitLong = splitFileName(longWithoutExt);
    expect(splitLong.start + splitLong.end).toBe(longWithoutExt);
    expect(splitLong.end.length).toBeGreaterThan(0);

    const longBogusExt = "notes.this-is-not-really-an-extension";
    const splitBogus = splitFileName(longBogusExt);
    expect(splitBogus.start + splitBogus.end).toBe(longBogusExt);
    expect(splitBogus.end.length).toBeGreaterThan(0);
  });

  it("leaves right-to-left names whole", () => {
    expect(splitFileName("דוח.pdf")).toEqual(whole("דוח.pdf"));
    expect(splitFileName("report-تقرير.txt")).toEqual(whole("report-تقرير.txt"));
  });

  it("never cuts through a character made of several code points", () => {
    const family = "👨‍👩‍👧‍👦";
    expect(splitFileName(`${family}.${family}`)).toEqual({ start: family, end: `.${family}` });
    const dotWithAccent = `name.\u0301ext`;
    expect(splitFileName(dotWithAccent)).toEqual(whole(dotWithAccent));
  });

  it("keeps the end of a long folder name, dots and all", () => {
    expect(splitJoinedDirectories(["t3-3ff01c12-bd9d283a34946b63"])).toEqual({
      start: "t3-3ff01c12-bd9d283a",
      end: "34946b63",
    });
    expect(splitJoinedDirectories(["very-long-folder-1.2.zip"]).end).toBe("-1.2.zip");
  });

  it("keeps the last folder of a joined row apart", () => {
    expect(splitJoinedDirectories(["src"])).toEqual(whole("src"));
    expect(splitJoinedDirectories(["src", "main", "java"])).toEqual({
      start: "src/main/",
      end: "java",
    });
  });
});
