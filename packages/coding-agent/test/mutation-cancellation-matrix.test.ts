import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyPatchTransaction,
  type PatchMutation,
  type PatchTransactionFs,
} from "../src/core/tools/patch-transaction.ts";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "sypi-mutation-cancellation-"));
  tempDirs.push(directory);
  return directory;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

type MutationMode = {
  name: string;
  before: string | undefined;
  after: string | undefined;
  mutation: (path: string) => PatchMutation;
};

const modes: readonly MutationMode[] = [
  {
    name: "add",
    before: undefined,
    after: "added\n",
    mutation: (path) => ({ type: "add", path, content: "added\n" }),
  },
  {
    name: "update",
    before: "before\n",
    after: "after\n",
    mutation: (path) => ({ type: "update", path, update: () => "after\n" }),
  },
  {
    name: "delete",
    before: "before\n",
    after: undefined,
    mutation: (path) => ({ type: "delete", path }),
  },
];

function createFs(files: Map<string, string>, afterMutation?: () => void): PatchTransactionFs {
  return {
    exists: async (path) => files.has(path),
    read: async (path) => files.get(path) ?? "",
    write: async (path, content) => {
      files.set(path, content);
      afterMutation?.();
    },
    remove: async (path) => {
      files.delete(path);
      afterMutation?.();
    },
  };
}

describe("mutation cancellation matrix", () => {
  it.each(modes)("does not enter %s mode when already aborted", async (mode) => {
    const cwd = await tempDir();
    const target = join(await realpath(cwd), `${mode.name}.txt`);
    const files = new Map<string, string>();
    if (mode.before !== undefined) files.set(target, mode.before);
    const controller = new AbortController();
    controller.abort();
    let mutations = 0;

    await expect(
      applyPatchTransaction([mode.mutation(`${mode.name}.txt`)], {
        cwd,
        fs: createFs(files, () => {
          mutations += 1;
        }),
        signal: controller.signal,
      }),
    ).rejects.toThrow("aborted");
    expect(mutations).toBe(0);
    expect(files.get(target)).toBe(mode.before);
  });

  it.each(modes)(
    "restores completed %s mode when abort follows its filesystem await",
    async (mode) => {
      const cwd = await tempDir();
      const target = join(await realpath(cwd), `${mode.name}.txt`);
      const files = new Map<string, string>();
      if (mode.before !== undefined) files.set(target, mode.before);
      const controller = new AbortController();
      let mutations = 0;

      await expect(
        applyPatchTransaction([mode.mutation(`${mode.name}.txt`)], {
          cwd,
          fs: createFs(files, () => {
            mutations += 1;
            controller.abort();
          }),
          signal: controller.signal,
        }),
      ).rejects.toThrow("aborted");
      expect(mutations).toBe(2);
      expect(files.get(target)).toBe(mode.before);
    },
  );

  it("holds shared queue until an aborted write rolls back", async () => {
    const cwd = await tempDir();
    const target = join(await realpath(cwd), "shared.txt");
    const files = new Map([[target, "before\n"]]);
    const controller = new AbortController();
    const firstEntered = deferred();
    const releaseFirst = deferred();
    let secondEntered = false;

    const first = applyPatchTransaction(
      [{ type: "update", path: "shared.txt", update: () => "first\n" }],
      {
        cwd,
        fs: {
          exists: async (path) => files.has(path),
          read: async (path) => files.get(path) ?? "",
          write: async (path, content) => {
            firstEntered.resolve();
            controller.abort();
            await releaseFirst.promise;
            files.set(path, content);
          },
          remove: async (path) => {
            files.delete(path);
          },
        },
        signal: controller.signal,
      },
    );
    await firstEntered.promise;

    const second = applyPatchTransaction(
      [{ type: "update", path: "shared.txt", update: () => "second\n" }],
      {
        cwd,
        fs: createFs(files, () => {
          secondEntered = true;
        }),
      },
    );
    await Promise.resolve();
    expect(secondEntered).toBe(false);

    releaseFirst.resolve();
    await expect(first).rejects.toThrow("aborted");
    expect(files.get(target)).toBe("before\n");
    await second;
    expect(files.get(target)).toBe("second\n");
  });
});
