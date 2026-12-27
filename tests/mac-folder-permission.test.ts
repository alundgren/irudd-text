import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { AuthorityService } from "@irudd-text/authority";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

describe.runIf(process.platform === "darwin")("folders macOS asks about", () => {
  it("does not hold up other files while macOS waits for an answer", async () => {
    const root = await fsPromises.realpath(
      await fsPromises.mkdtemp(path.join(os.tmpdir(), "irudd-permission-")),
    );
    onTestFinished(() => fsPromises.rm(root, { recursive: true, force: true }));
    const askedFolder = path.join(root, "asked");
    const askedFile = path.join(askedFolder, "a.txt");
    const otherFile = path.join(root, "other.txt");
    await fsPromises.mkdir(askedFolder);
    await fsPromises.writeFile(askedFile, "a");
    await fsPromises.writeFile(otherFile, "b");

    const { opendir } = fsPromises;
    const { watch } = fs;
    const answer = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const watched: string[] = [];
    fsPromises.opendir = async (folder, options) => {
      if (folder === askedFolder) {
        asked.resolve();
        await answer.promise;
      }
      return opendir(folder, options);
    };
    fs.watch = ((folder: string, ...rest: unknown[]) => {
      watched.push(folder);
      return Reflect.apply(watch, fs, [folder, ...rest]) as fs.FSWatcher;
    }) as typeof fs.watch;
    syncBuiltinESMExports();
    onTestFinished(() => {
      fsPromises.opendir = opendir;
      fs.watch = watch;
      syncBuiltinESMExports();
    });

    const authority = new AuthorityService({ stateDir: path.join(root, "state") });
    onTestFinished(() => authority.close());
    const opening = authority.openFile(askedFile);
    await asked.promise;
    await authority.openFile(otherFile);
    expect(watched).toEqual([root]);

    answer.resolve();
    await opening;
    expect(watched).toEqual([root, askedFolder]);
  });

  it("says that the folder is not allowed when the person refuses", async () => {
    const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), "irudd-refused-"));
    onTestFinished(() => fsPromises.rm(root, { recursive: true, force: true }));
    const file = path.join(root, "a.txt");
    await fsPromises.writeFile(file, "a");
    const { opendir } = fsPromises;
    fsPromises.opendir = () =>
      Promise.reject(Object.assign(new Error("not permitted"), { code: "EPERM" }));
    syncBuiltinESMExports();
    onTestFinished(() => {
      fsPromises.opendir = opendir;
      syncBuiltinESMExports();
    });
    const authority = new AuthorityService({ stateDir: path.join(root, "state") });
    onTestFinished(() => authority.close());
    await expect(authority.openFile(file)).rejects.toMatchObject({ code: "folder_not_allowed" });
  });
});
