import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchHiddenDesktopApp } from "./hidden-desktop-app.ts";
import { ICNS_SIZES, ICO_SIZES, icnsFrom, icoFrom, type IconPicture } from "./icon-files.ts";

const ICONS_FOLDER = path.resolve(import.meta.dirname, "../apps/desktop/icons");
const LARGEST_SIZE_FOR_SMALL_DRAWING = 40;
const DOCK_PICTURE_SIZE = 512;

interface Drawings {
  readonly large: string;
  readonly small: string;
}

interface Placement {
  readonly share: number;
  readonly hasShadow: boolean;
}

const FILLS_THE_CANVAS: Placement = { share: 1, hasShadow: false };
const AS_MACOS_EXPECTS: Placement = { share: 824 / 1_024, hasShadow: true };

async function openEmptyWindow(app: ElectronApplication): Promise<Page> {
  const opened = app.waitForEvent("window");
  await app.evaluate(({ BrowserWindow }) => {
    void new BrowserWindow({ show: false }).loadURL("about:blank");
  });
  return opened;
}

async function drawIcon(
  page: Page,
  drawings: Drawings,
  size: number,
  placement: Placement,
): Promise<IconPicture> {
  const svg = size <= LARGEST_SIZE_FOR_SMALL_DRAWING ? drawings.small : drawings.large;
  const { png, rgba } = await page.evaluate(
    async ({ svg: source, size: pixels, share, hasShadow }) => {
      const image = new Image();
      image.src = `data:image/svg+xml,${encodeURIComponent(source)}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = pixels;
      canvas.height = pixels;
      const pen = canvas.getContext("2d")!;
      if (hasShadow) {
        pen.shadowColor = "rgb(0 0 0 / 0.35)";
        pen.shadowBlur = pixels * 0.027;
        pen.shadowOffsetY = pixels * 0.012;
      }
      const drawn = pixels * share;
      const edge = (pixels - drawn) / 2;
      pen.drawImage(image, edge, edge, drawn, drawn);
      return {
        png: canvas.toDataURL("image/png").split(",")[1]!,
        rgba: new Uint8Array(pen.getImageData(0, 0, pixels, pixels).data.buffer).toBase64(),
      };
    },
    { svg, size, ...placement },
  );
  return { size, png: Buffer.from(png, "base64"), rgba: Buffer.from(rgba, "base64") };
}

async function drawAll(
  page: Page,
  drawings: Drawings,
  sizes: readonly number[],
  placement: Placement,
): Promise<readonly IconPicture[]> {
  const pictures: IconPicture[] = [];
  for (const size of sizes) {
    pictures.push(await drawIcon(page, drawings, size, placement));
  }
  return pictures;
}

const drawings: Drawings = {
  large: await fs.readFile(path.join(ICONS_FOLDER, "icon.svg"), "utf8"),
  small: await fs.readFile(path.join(ICONS_FOLDER, "icon-small.svg"), "utf8"),
};
const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "irudd-text-icons-"));
const app = await launchHiddenDesktopApp({ profile: `icons${process.pid}`, stateDir });
try {
  await app.firstWindow();
  const page = await openEmptyWindow(app);
  const forWindows = await drawAll(page, drawings, ICO_SIZES, FILLS_THE_CANVAS);
  const forMac = await drawAll(page, drawings, ICNS_SIZES, AS_MACOS_EXPECTS);
  const forDock = await drawIcon(page, drawings, DOCK_PICTURE_SIZE, AS_MACOS_EXPECTS);
  await fs.writeFile(path.join(ICONS_FOLDER, "icon.ico"), icoFrom(forWindows));
  await fs.writeFile(path.join(ICONS_FOLDER, "icon.icns"), icnsFrom(forMac));
  await fs.writeFile(path.join(ICONS_FOLDER, "dock.png"), forDock.png);
} finally {
  await app.close();
  await fs.rm(stateDir, { recursive: true, force: true });
}
process.stdout.write(`${ICONS_FOLDER}\n`);
