import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ExecutionEnv,
  ExecutionError,
  FileError,
  UnavailableExecutionEnv,
} from "../../src/index.ts";
import { createTempDir } from "./session-test-utils.ts";

function expectFilesystemUnavailable(result: { ok: boolean; error?: FileError }): void {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("Expected an unavailable filesystem result");
  expect(result.error).toBeInstanceOf(FileError);
  expect(result.error).toMatchObject({
    code: "not_supported",
    message: expect.stringContaining("Filesystem access is unavailable"),
  });
}

describe("UnavailableExecutionEnv", () => {
  it("denies every filesystem and shell operation without modifying the host", async () => {
    const root = createTempDir();
    const sentinel = join(root, "sentinel.txt");
    await writeFile(sentinel, "unchanged");
    const env: ExecutionEnv = new UnavailableExecutionEnv({ cwd: root });

    const filesystemResults = await Promise.all([
      env.absolutePath("sentinel.txt"),
      env.joinPath([root, "joined.txt"]),
      env.readTextFile("sentinel.txt"),
      env.readTextLines("sentinel.txt"),
      env.readBinaryFile("sentinel.txt"),
      env.writeFile("sentinel.txt", "changed"),
      env.appendFile("sentinel.txt", "changed"),
      env.fileInfo("sentinel.txt"),
      env.listDir("."),
      env.canonicalPath("sentinel.txt"),
      env.exists("sentinel.txt"),
      env.createDir("created"),
      env.remove("sentinel.txt"),
      env.createTempDir("unavailable-"),
      env.createTempFile({ prefix: "unavailable-", suffix: ".txt" }),
    ]);

    for (const result of filesystemResults) expectFilesystemUnavailable(result);

    let streamedOutput = "";
    const execution = await env.exec("printf changed > sentinel.txt", {
      onStdout: (chunk) => {
        streamedOutput += chunk;
      },
    });
    expect(execution.ok).toBe(false);
    if (execution.ok) throw new Error("Expected an unavailable shell result");
    expect(execution.error).toBeInstanceOf(ExecutionError);
    expect(execution.error).toMatchObject({
      code: "shell_unavailable",
      message: expect.stringContaining("Shell execution is unavailable"),
    });
    expect(streamedOutput).toBe("");
    await expect(readFile(sentinel, "utf8")).resolves.toBe("unchanged");
  });

  it("has safe, deterministic cleanup", async () => {
    const env = new UnavailableExecutionEnv({ cwd: "/unavailable" });

    await expect(Promise.all([env.cleanup(), env.cleanup()])).resolves.toEqual([
      undefined,
      undefined,
    ]);
  });
});
