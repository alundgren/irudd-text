import { opendir } from "node:fs/promises";

export async function waitForMacFolderPermission(folderPath: string): Promise<void> {
  if (process.platform !== "darwin") {
    return;
  }
  const folder = await opendir(folderPath);
  await folder.close();
}
