import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { BrowserWindow } from "electron";
import type { PictureArea } from "../ipc.contract.ts";

const PICTURE_FOLDER_NAME = "pictures";
const KEEP_PICTURES_FOR_MS = 24 * 60 * 60 * 1_000;
const MAX_PICTURES_AT_ONCE = 6;

export class MarkPictures {
  private readonly folderPath: string;
  private readonly getWindow: () => BrowserWindow | undefined;

  constructor(stateDir: string, getWindow: () => BrowserWindow | undefined) {
    this.folderPath = path.join(stateDir, PICTURE_FOLDER_NAME);
    this.getWindow = getWindow;
  }

  async take(areas: readonly PictureArea[]): Promise<readonly string[]> {
    const window = this.getWindow();
    if (!window) {
      return [];
    }
    await fs.mkdir(this.folderPath, { recursive: true, mode: 0o700 });
    await this.removeOldPictures();
    const picturePaths: string[] = [];
    for (const area of areas.slice(0, MAX_PICTURES_AT_ONCE)) {
      const picture = await window.webContents.capturePage({
        x: Math.round(area.x),
        y: Math.round(area.y),
        width: Math.max(1, Math.round(area.width)),
        height: Math.max(1, Math.round(area.height)),
      });
      if (!picture.isEmpty()) {
        const picturePath = path.join(this.folderPath, `${crypto.randomUUID()}.png`);
        await fs.writeFile(picturePath, picture.toPNG(), { mode: 0o600 });
        picturePaths.push(picturePath);
      }
    }
    return picturePaths;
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
