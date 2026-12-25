import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  completedLazyLoadCount,
  lazyComponent,
  waitForPendingLazyViews,
} from "../apps/desktop/src/renderer/shared/lazy-component.tsx";

const THEME_DIR = path.resolve(import.meta.dirname, "../apps/desktop/src/renderer/theme");

interface ParsedFontFace {
  readonly family: string;
  readonly codePoints: ReadonlySet<number>;
}

function parseUnicodeRanges(rangeList: string): ReadonlySet<number> {
  const codePoints = new Set<number>();
  for (const match of rangeList.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/gi)) {
    const start = Number.parseInt(match[1]!, 16);
    const end = match[2] ? Number.parseInt(match[2], 16) : start;
    for (let point = start; point <= end; point++) {
      codePoints.add(point);
    }
  }
  return codePoints;
}

function readFontFaces(fileName: string): readonly ParsedFontFace[] {
  const css = fs.readFileSync(path.join(THEME_DIR, fileName), "utf8");
  return [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map((match) => {
    const body = match[1]!;
    const family = body.match(/font-family:\s*"([^"]+)"/)?.[1];
    const range = body.match(/unicode-range:\s*([^;]+)/)?.[1];
    if (!family || !range) {
      throw new Error(`Missing font-family or unicode-range in ${fileName}`);
    }
    return { family, codePoints: parseUnicodeRanges(range) };
  });
}

describe("lazyComponent tracking", () => {
  it("tracks in-flight preloads, drains chained loads, and recovers from failed loads", async () => {
    const first = Promise.withResolvers<() => null>();
    const second = Promise.withResolvers<() => null>();
    const lazyFirst = lazyComponent(() => first.promise);
    const lazySecond = lazyComponent(() => second.promise);

    expect(lazyFirst.isLoaded()).toBe(false);
    const beforeCount = completedLazyLoadCount();

    const firstPreload = lazyFirst.preload();
    void firstPreload.then(() => lazySecond.preload());

    let drained = false;
    const wait = waitForPendingLazyViews().then(() => {
      drained = true;
    });

    await Promise.resolve();
    expect(drained).toBe(false);

    first.resolve(() => null);
    await firstPreload;
    expect(lazyFirst.isLoaded()).toBe(true);
    expect(drained).toBe(false);

    second.resolve(() => null);
    await wait;
    expect(drained).toBe(true);
    expect(lazySecond.isLoaded()).toBe(true);
    expect(completedLazyLoadCount()).toBeGreaterThanOrEqual(beforeCount + 2);

    let attempts = 0;
    const flaky = lazyComponent(async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("load failed");
      }
      return () => null;
    });

    const failed = flaky.preload();
    await expect(failed).rejects.toThrow("load failed");
    await waitForPendingLazyViews();
    expect(flaky.isLoaded()).toBe(false);

    await flaky.preload();
    expect(flaky.isLoaded()).toBe(true);
  });
});

describe("font subset unicode ranges", () => {
  it("keeps extended font subsets disjoint from fonts-latin.css so latin wins without downloading extended subsets", () => {
    const latinByFamily = new Map<string, ReadonlySet<number>>();
    for (const face of readFontFaces("fonts-latin.css")) {
      latinByFamily.set(face.family, face.codePoints);
    }

    for (const extended of readFontFaces("fonts-extended.css")) {
      const latin = latinByFamily.get(extended.family);
      expect(latin).toBeDefined();
      const overlaps = [...extended.codePoints].filter((point) => latin?.has(point));
      expect(overlaps).toEqual([]);
    }
  });
});
