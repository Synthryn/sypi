import { access, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEditTool } from "../src/core/tools/edit.ts";
import { withFileMutationQueue } from "../src/core/tools/file-mutation-queue.ts";
import type { PatchTransactionFs } from "../src/core/tools/patch-transaction.ts";
import { createWriteTool } from "../src/core/tools/write.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
}

function createWriteFs(
  write: (path: string, content: string) => Promise<void>,
): PatchTransactionFs {
  return {
    exists: async (path) => {
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    read: (path) => readFile(path, "utf8"),
    write: (path, content) => write(path, content),
    remove: (path) => rm(path),
  };
}

async function resolvesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([promise.then(() => true), delay(ms).then(() => false)]);
}

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sypi-file-mutation-queue-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("withFileMutationQueue", () => {
  it("serializes operations for the same file", async () => {
    const order: string[] = [];
    const path = "/tmp/file-mutation-queue-same";

    const first = withFileMutationQueue(path, async () => {
      order.push("first:start");
      await delay(30);
      order.push("first:end");
    });
    const second = withFileMutationQueue(path, async () => {
      order.push("second:start");
      order.push("second:end");
    });

    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  it("allows different files to proceed in parallel", async () => {
    const order: string[] = [];
    const secondStarted = createDeferred();
    let startedWhileFirstHeld = false;

    await Promise.all([
      withFileMutationQueue("/tmp/file-mutation-queue-a", async () => {
        order.push("a:start");
        // Hold a's queue open until b enters its callback. A shared queue can
        // only fail this by timing out, so the proof does not race a fixed
        // delay against however long registration takes under load.
        startedWhileFirstHeld = await resolvesWithin(secondStarted.promise, 5000);
        order.push("a:end");
      }),
      withFileMutationQueue("/tmp/file-mutation-queue-b", async () => {
        order.push("b:start");
        secondStarted.resolve();
        order.push("b:end");
      }),
    ]);

    expect(startedWhileFirstHeld).toBe(true);
    expect(order).toEqual(["a:start", "b:start", "b:end", "a:end"]);
  });

  it("uses the same queue for symlink aliases", async () => {
    const dir = await createTempDir();
    const targetPath = join(dir, "target.txt");
    const symlinkPath = join(dir, "alias.txt");
    await writeFile(targetPath, "hello\n", "utf8");
    await symlink(targetPath, symlinkPath);

    const order: string[] = [];
    await Promise.all([
      withFileMutationQueue(targetPath, async () => {
        order.push("target:start");
        await delay(30);
        order.push("target:end");
      }),
      withFileMutationQueue(symlinkPath, async () => {
        order.push("alias:start");
        order.push("alias:end");
      }),
    ]);

    expect(order).toEqual(["target:start", "target:end", "alias:start", "alias:end"]);
  });
});

describe("built-in edit and write tools", () => {
  it("preserves both parallel edits on the same file", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "parallel-edit.txt");
    await writeFile(filePath, "alpha\nbeta\ngamma\n", "utf8");

    const editTool = createEditTool(dir, {
      operations: {
        access,
        readFile: async (path) => {
          const buffer = await readFile(path);
          await delay(30);
          return buffer;
        },
        writeFile: async (path, content) => {
          await delay(30);
          await writeFile(path, content, "utf8");
        },
      },
    });

    await Promise.all([
      editTool.execute("call-1", {
        kind: "replace",
        path: filePath,
        edits: [{ oldText: "alpha", newText: "ALPHA" }],
      }),
      editTool.execute("call-2", {
        kind: "replace",
        path: filePath,
        edits: [{ oldText: "beta", newText: "BETA" }],
      }),
    ]);

    const content = await readFile(filePath, "utf8");
    expect(content).toBe("ALPHA\nBETA\ngamma\n");
  });

  it("writes through the canonical target for a symlink alias", async () => {
    const dir = await createTempDir();
    const targetPath = join(dir, "target.txt");
    const symlinkPath = join(dir, "alias.txt");
    await writeFile(targetPath, "before\n", "utf8");
    await symlink(targetPath, symlinkPath);
    let writtenPath = "";
    const editTool = createEditTool(dir, {
      operations: {
        access,
        readFile: (path) => readFile(path),
        writeFile: async (path, content) => {
          writtenPath = path;
          await writeFile(path, content, "utf8");
        },
      },
    });

    await editTool.execute("edit-symlink", {
      kind: "replace",
      path: symlinkPath,
      edits: [{ oldText: "before", newText: "after" }],
    });

    expect(writtenPath).toBe(await realpath(targetPath));
    expect(await readFile(targetPath, "utf8")).toBe("after\n");
  });

  it("authorizes edit inside the shared transaction before writing", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "denied-edit.txt");
    await writeFile(filePath, "before\n", "utf8");
    let authorizationCalls = 0;
    const editTool = createEditTool(dir, {
      projectWrite: {
        authority: {
          resolveTrust: () => ({ projectRoot: dir, projectTrusted: false }),
          authorize: () => {
            authorizationCalls += 1;
            return { outcome: "reject", reason: "edit denied" };
          },
        },
      },
    });

    await expect(
      editTool.execute("edit-denied", {
        kind: "replace",
        path: filePath,
        edits: [{ oldText: "before", newText: "after" }],
      }),
    ).rejects.toThrow("edit denied");
    expect(authorizationCalls).toBe(1);
    expect(await readFile(filePath, "utf8")).toBe("before\n");
  });

  it("authorizes write inside the shared transaction before replacing bytes", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "denied-write.txt");
    await writeFile(filePath, "before\n", "utf8");
    let authorizationCalls = 0;
    const writeTool = createWriteTool(dir, {
      projectWrite: {
        authority: {
          resolveTrust: () => ({ projectRoot: dir, projectTrusted: false }),
          authorize: () => {
            authorizationCalls += 1;
            return { outcome: "reject", reason: "write denied" };
          },
        },
      },
    });

    await expect(
      writeTool.execute("write-denied", { path: filePath, content: "after\n" }),
    ).rejects.toThrow("write denied");
    expect(authorizationCalls).toBe(1);
    expect(await readFile(filePath, "utf8")).toBe("before\n");
  });

  it("rolls back edit when its transaction write fails", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "failed-edit.txt");
    await writeFile(filePath, "before\n", "utf8");
    let failWrite = true;
    const editTool = createEditTool(dir, {
      operations: {
        access,
        readFile,
        writeFile: async (path, content) => {
          await writeFile(path, content, "utf8");
          if (failWrite) {
            failWrite = false;
            throw new Error("disk full");
          }
        },
      },
    });

    await expect(
      editTool.execute("edit-failed", {
        kind: "replace",
        path: filePath,
        edits: [{ oldText: "before", newText: "after" }],
      }),
    ).rejects.toThrow("disk full");
    expect(await readFile(filePath, "utf8")).toBe("before\n");
  });

  it("rejects a dangling symlink before writing through it", async () => {
    const dir = await createTempDir();
    const outside = join(dir, "outside");
    const aliasPath = join(dir, "alias.txt");
    await symlink(join(outside, "created.txt"), aliasPath);
    const writeTool = createWriteTool(dir);

    await expect(
      writeTool.execute("write-dangling-symlink", { path: aliasPath, content: "escape" }),
    ).rejects.toThrow("Mutation target symlink cannot be resolved");
    await expect(readFile(join(outside, "created.txt"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("shares the queue between edit and write", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "mixed.txt");
    await writeFile(filePath, "original\n", "utf8");

    const editTool = createEditTool(dir, {
      operations: {
        access,
        readFile: async (path) => {
          const buffer = await readFile(path);
          await delay(30);
          return buffer;
        },
        writeFile: async (path, content) => {
          await delay(30);
          await writeFile(path, content, "utf8");
        },
      },
    });
    const writeTool = createWriteTool(dir, {
      operations: {
        fs: createWriteFs(async (path, content) => {
          await delay(10);
          await writeFile(path, content, "utf8");
        }),
      },
    });

    const editPromise = editTool.execute("call-1", {
      kind: "replace",
      path: filePath,
      edits: [{ oldText: "original", newText: "edited" }],
    });
    await delay(5);
    const writePromise = writeTool.execute("call-2", {
      path: filePath,
      content: "replacement\n",
    });

    await Promise.all([editPromise, writePromise]);

    const content = await readFile(filePath, "utf8");
    expect(content).toBe("replacement\n");
  });

  it("keeps write queue locked while an aborted write is still in flight", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "abort-write.txt");
    const firstWriteStarted = createDeferred();
    const finishFirstWrite = createDeferred();
    const secondWriteStarted = createDeferred();
    let firstWriteSettled = false;

    const writeTool = createWriteTool(dir, {
      operations: {
        fs: createWriteFs(async (path, content) => {
          if (content === "first\n") {
            firstWriteStarted.resolve();
            await finishFirstWrite.promise;
            await writeFile(path, content, "utf8");
            firstWriteSettled = true;
            return;
          }

          if (content === "second\n") {
            secondWriteStarted.resolve();
          }
          expect(firstWriteSettled || content !== "second\n").toBe(true);
          await writeFile(path, content, "utf8");
        }),
      },
    });

    const controller = new AbortController();
    const firstWrite = writeTool.execute(
      "call-1",
      { path: filePath, content: "first\n" },
      controller.signal,
    );
    await firstWriteStarted.promise;
    controller.abort();

    const secondWrite = writeTool.execute("call-2", { path: filePath, content: "second\n" });
    expect(await resolvesWithin(secondWriteStarted.promise, 20)).toBe(false);

    finishFirstWrite.resolve();
    await expect(firstWrite).rejects.toThrow("Operation aborted");
    await secondWrite;

    const content = await readFile(filePath, "utf8");
    expect(content).toBe("second\n");
  });

  it("keeps edit queue locked while an aborted edit write is still in flight", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "abort-edit.txt");
    await writeFile(filePath, "alpha\nbeta\n", "utf8");
    const firstWriteStarted = createDeferred();
    const finishFirstWrite = createDeferred();
    const secondWriteStarted = createDeferred();
    let firstWriteSettled = false;

    const editTool = createEditTool(dir, {
      operations: {
        access,
        readFile,
        writeFile: async (path, content) => {
          if (content === "ALPHA\nbeta\n") {
            firstWriteStarted.resolve();
            await finishFirstWrite.promise;
            await writeFile(path, content, "utf8");
            firstWriteSettled = true;
            return;
          }

          if (content === "ALPHA\nBETA\n" || content === "alpha\nBETA\n") {
            secondWriteStarted.resolve();
          }
          expect(
            firstWriteSettled || (content !== "ALPHA\nBETA\n" && content !== "alpha\nBETA\n"),
          ).toBe(true);
          await writeFile(path, content, "utf8");
        },
      },
    });

    const controller = new AbortController();
    const firstEdit = editTool.execute(
      "call-1",
      { kind: "replace", path: filePath, edits: [{ oldText: "alpha", newText: "ALPHA" }] },
      controller.signal,
    );
    await firstWriteStarted.promise;
    controller.abort();

    const secondEdit = editTool.execute("call-2", {
      kind: "replace",
      path: filePath,
      edits: [{ oldText: "beta", newText: "BETA" }],
    });
    expect(await resolvesWithin(secondWriteStarted.promise, 20)).toBe(false);

    finishFirstWrite.resolve();
    await expect(firstEdit).rejects.toThrow("Operation aborted");
    await secondEdit;

    const content = await readFile(filePath, "utf8");
    expect(content).toBe("alpha\nBETA\n");
  });
});
