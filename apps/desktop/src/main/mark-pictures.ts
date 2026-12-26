import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { nativeImage, type BrowserWindow, type NativeImage, type Rectangle } from "electron";
import type { PictureArea } from "../ipc.contract.ts";

const PICTURE_FOLDER_NAME = "pictures";
const KEEP_PICTURES_FOR_MS = 24 * 60 * 60 * 1_000;
export const MAX_PICTURES_AT_ONCE = 6;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_MIN_BYTES = 24;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;

export interface TakePicturesOptions {
  readonly maxWidth?: number | undefined;
}

export interface PngDimensions {
  readonly width: number;
  readonly height: number;
}

export function pngDimensions(png: Buffer): PngDimensions | undefined {
  if (
    png.length < PNG_IHDR_MIN_BYTES ||
    !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    return undefined;
  }
  const width = png.readUInt32BE(PNG_WIDTH_OFFSET);
  const height = png.readUInt32BE(PNG_HEIGHT_OFFSET);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

export function clampPictureArea(
  area: PictureArea,
  contentWidth: number,
  contentHeight: number,
): Rectangle | undefined {
  if (
    contentWidth < 1 ||
    contentHeight < 1 ||
    !Number.isFinite(area.x) ||
    !Number.isFinite(area.y) ||
    !Number.isFinite(area.width) ||
    !Number.isFinite(area.height) ||
    area.width <= 0 ||
    area.height <= 0
  ) {
    return undefined;
  }
  const left = Math.max(0, Math.floor(area.x));
  const top = Math.max(0, Math.floor(area.y));
  const right = Math.min(contentWidth, Math.ceil(area.x + area.width));
  const bottom = Math.min(contentHeight, Math.ceil(area.y + area.height));
  const width = right - left;
  const height = bottom - top;
  return width >= 1 && height >= 1 ? { x: left, y: top, width, height } : undefined;
}

function encodePicturePng(picture: NativeImage, maxWidth: number | undefined): Buffer | undefined {
  if (picture.isEmpty()) {
    return undefined;
  }
  if (maxWidth === undefined) {
    return picture.toPNG();
  }
  const scaleFactors = picture.getScaleFactors();
  const highestScale = scaleFactors.length > 0 ? Math.max(...scaleFactors) : 1;
  const fullPng = picture.toPNG({ scaleFactor: highestScale });
  const size = pngDimensions(fullPng);
  if (!size || size.width <= maxWidth) {
    return fullPng;
  }
  const resized = nativeImage
    .createFromBuffer(fullPng)
    .resize({ width: maxWidth, quality: "best" });
  return resized.isEmpty() ? undefined : resized.toPNG();
}

function isWindowUsable(window: BrowserWindow | undefined): window is BrowserWindow {
  return window !== undefined && !window.isDestroyed() && !window.webContents.isDestroyed();
}

async function captureWindowPage(
  window: BrowserWindow,
  rect?: Rectangle,
): Promise<NativeImage | undefined> {
  if (!isWindowUsable(window)) {
    return undefined;
  }
  try {
    return rect === undefined
      ? await window.webContents.capturePage()
      : await window.webContents.capturePage(rect);
  } catch (error) {
    if (!isWindowUsable(window)) {
      return undefined;
    }
    throw error;
  }
}

export class MarkPictures {
  private readonly folderPath: string;
  private readonly getWindow: () => BrowserWindow | undefined;

  constructor(stateDir: string, getWindow: () => BrowserWindow | undefined) {
    this.folderPath = path.join(stateDir, PICTURE_FOLDER_NAME);
    this.getWindow = getWindow;
  }

  async take(
    areas?: readonly PictureArea[],
    options: TakePicturesOptions = {},
  ): Promise<readonly string[]> {
    const window = this.getWindow();
    if (!isWindowUsable(window) || (areas !== undefined && areas.length === 0)) {
      return [];
    }
    await fs.mkdir(this.folderPath, { recursive: true, mode: 0o700 });
    await this.removeOldPictures();
    if (!isWindowUsable(window)) {
      return [];
    }
    if (areas === undefined) {
      const picturePath = await this.savePicture(window, undefined, options.maxWidth);
      return picturePath ? [picturePath] : [];
    }
    return this.takeAreas(window, areas, options.maxWidth);
  }

  private async takeAreas(
    window: BrowserWindow,
    areas: readonly PictureArea[],
    maxWidth: number | undefined,
  ): Promise<readonly string[]> {
    const [contentWidth = 0, contentHeight = 0] = window.getContentSize();
    if (contentWidth < 1 || contentHeight < 1) {
      return [];
    }
    const picturePaths: string[] = [];
    for (const area of areas.slice(0, MAX_PICTURES_AT_ONCE)) {
      if (!isWindowUsable(window)) {
        break;
      }
      const rect = clampPictureArea(area, contentWidth, contentHeight);
      if (!rect) {
        continue;
      }
      const picturePath = await this.savePicture(window, rect, maxWidth);
      if (picturePath) {
        picturePaths.push(picturePath);
      }
    }
    return picturePaths;
  }

  private async savePicture(
    window: BrowserWindow,
    rect: Rectangle | undefined,
    maxWidth: number | undefined,
  ): Promise<string | undefined> {
    const picture = await captureWindowPage(window, rect);
    const png = picture ? encodePicturePng(picture, maxWidth) : undefined;
    if (!png) {
      return undefined;
    }
    const picturePath = path.join(this.folderPath, `${crypto.randomUUID()}.png`);
    await fs.writeFile(picturePath, png, { mode: 0o600 });
    return picturePath;
  }

  async removeOldPictures(): Promise<void> {
    const names = await fs.readdir(this.folderPath).catch(() => []);
    await Promise.all(
      names.map(async (name) => {
        const picturePath = path.join(this.folderPath, name);
        const { mtimeMs } = await fs.stat(picturePath);
        if (Date.now() - mtimeMs > KEEP_PICTURES_FOR_MS) {
          await fs.rm(picturePath, { force: true });
        }
      }),
    ).catch(() => undefined);
  }
}
