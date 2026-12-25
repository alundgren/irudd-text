import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { READY_WINDOW_SELECTOR, launchHiddenDesktopApp } from "../../tools/hidden-desktop-app.ts";
import { ROOT } from "./walk-file.ts";

const PICTURES = fileURLToPath(new URL("walks/pictures", import.meta.url));

export interface PlaceInPicture {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface PictureTaker {
  readonly page: Page;
  readonly take: (name: string) => Promise<string>;
  readonly placeOf: (selector: string) => Promise<PlaceInPicture>;
  readonly size: PlaceInPicture;
}

export async function withTheRealWindow<Result>(
  work: (taker: PictureTaker) => Promise<Result>,
): Promise<Result> {
  await fs.mkdir(PICTURES, { recursive: true });
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-picture-"));
  const app = await launchHiddenDesktopApp({
    profile: `p${crypto.randomBytes(4).toString("hex")}`,
    stateDir,
    openFolderPath: path.join(ROOT, "docs"),
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5_000);
    await page.waitForSelector(READY_WINDOW_SELECTOR, { state: "attached" });
    const [width, height] = await page.evaluate(() => [innerWidth, innerHeight] as const);
    return await work({
      page,
      size: { x: 0, y: 0, w: width, h: height },
      take: async (name) => {
        await page.waitForTimeout(900);
        await page.screenshot({
          path: path.join(PICTURES, `${name}.jpg`),
          type: "jpeg",
          quality: 82,
        });
        return `pictures/${name}.jpg`;
      },
      placeOf: async (selector) => {
        const place = await page.locator(selector).first().boundingBox();
        if (!place) {
          throw new Error(`Nothing on the screen is ${selector}.`);
        }
        return { x: place.x, y: place.y, w: place.width, h: place.height };
      },
    });
  } finally {
    await app.close();
    await fs.rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
