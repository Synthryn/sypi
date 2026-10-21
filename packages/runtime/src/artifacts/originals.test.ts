import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import { openJournal, type Journal, type JournalScope } from "../storage/journal.ts";
import { searchFileRange } from "../tools/file-search.ts";
import { createOriginalStore } from "./originals.ts";

it("stored original FIFO refuses without replay or an unresolved read", () => {
  const originalsModule = process.env["SYPI_ORIGINALS_COMPILED_MODULE"];
  const journalModule = process.env["SYPI_JOURNAL_COMPILED_MODULE"];
  const searchModule = process.env["SYPI_FILE_SEARCH_COMPILED_MODULE"];
  if (!originalsModule || !journalModule || !searchModule) {
    throw new Error(
      "FIFO regression requires prepared compiled originals, journal and search modules",
    );
  }
  const root = mkdtempSync(join(tmpdir(), "sypi-originals-fifo-"));
  try {
    const childPath = join(root, "read-original.mjs");
    writeFileSync(
      childPath,
      `
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { createOriginalStore } from ${JSON.stringify(pathToFileURL(originalsModule).href)};
import { openJournal } from ${JSON.stringify(pathToFileURL(journalModule).href)};
import { searchFileRange } from ${JSON.stringify(pathToFileURL(searchModule).href)};
const root = ${JSON.stringify(root)};
const scope = {
  identity: { runtimeId: "runtime-original", historyId: "history-original", sessionId: "session-original" },
  clientId: "client-original", submissionId: "submission-original",
};
const journal = await openJournal(join(root, "journal.sqlite"));
try {
  await journal.admit({ scope, payload: { message: "retain original" } });
  const { effect } = await journal.recordIntent(scope, "original", { kind: "file-search-range" });
  assert.ok(effect);
  const directory = join(root, "originals");
  const store = createOriginalStore({ directory, scope, journal });
  const sourcePath = join(root, "producer.txt");
  writeFileSync(sourcePath, "a🦊b🦊");
  const source = await open(sourcePath, "r");
  let producerRuns = 0;
  let original;
  try {
    producerRuns += 1;
    original = await searchFileRange(source, "🦊", { offset: 0, length: 10 }, 2);
  } finally {
    await source.close();
  }
  assert.deepEqual(original, { offset: 0, requestedBytes: 10, bytesRead: 10, matches: [1, 6], truncated: false });
  await store.capture(effect, original);
  await journal.recordResult(scope, "original", "completed");
  const before = await journal.readSubmission(scope);
  const sequence = await journal.lastSequence();
  const completed = before.effects.find((item) => item.effectId === "original");
  assert.deepEqual({ ...await store.read(completed) }, original);
  unlinkSync(sourcePath);
  const files = readdirSync(directory);
  assert.equal(files.length, 1);
  const path = join(directory, files[0]);
  unlinkSync(path);
  const fifo = spawnSync("/usr/bin/mkfifo", [path], {
    timeout: 1000, killSignal: "SIGKILL", maxBuffer: 16384, encoding: "utf8",
  });
  assert.ifError(fifo.error);
  assert.equal(fifo.status, 0, fifo.stderr);
  assert.equal(await store.read(completed), undefined);
  assert.deepEqual(await journal.readSubmission(scope), before);
  assert.equal(await journal.lastSequence(), sequence);
  assert.equal(producerRuns, 1);
} finally {
  await journal.close();
}
process.stdout.write("original-fifo-refused\\n");
`,
    );
    const child = spawnSync(process.execPath, [childPath], {
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024,
      encoding: "utf8",
    });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toBe("original-fifo-refused\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("stored originals survive reopen without rerunning producers", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-originals-candidate-"));
  const databasePath = join(root, "journal.sqlite");
  const originalDirectory = join(root, "originals");
  const sourcePath = join(root, "producer.txt");
  const sourceBytes = Buffer.from("a🦊b🦊", "utf8");
  writeFileSync(sourcePath, sourceBytes);
  const sourceStat = statSync(sourcePath, { bigint: true });
  const scope: JournalScope = {
    identity: {
      runtimeId: "runtime-original",
      historyId: "history-original",
      sessionId: "session-original",
    },
    clientId: "client-original",
    submissionId: "submission-original",
  };
  const operation = {
    kind: "file-search-range",
    query: "🦊",
    offset: 0,
    length: sourceBytes.length,
    maxResults: 2,
    resource: {
      path: sourcePath,
      device: String(sourceStat.dev),
      inode: String(sourceStat.ino),
      revision: `sha256:${createHash("sha256").update(sourceBytes).digest("hex")}`,
    },
  };

  let journal: Journal | undefined;
  try {
    journal = await openJournal(databasePath);
    const payload = { message: "find both foxes", query: "🦊" };
    await journal.admit({ scope, payload });
    const intent = await journal.recordIntent(scope, "search-original", operation);
    const effect = intent.effect;
    if (!effect) throw new Error("journal did not return the search intent");
    const store = createOriginalStore({ directory: originalDirectory, scope, journal });

    await expect(
      store.capture(effect, { matches: [Number.NaN] } as unknown as ControlValue),
    ).rejects.toThrow("JSON-compatible");
    expect(
      (await journal.readSubmission(scope))?.effects.find(
        (item) => item.effectId === "search-original",
      ),
    ).toMatchObject({ outcome: null, resultSequence: null });

    let producerRuns = 0;
    const source = await open(sourcePath, "r");
    let result: Awaited<ReturnType<typeof searchFileRange>>;
    try {
      producerRuns += 1;
      result = await searchFileRange(source, "🦊", { offset: 0, length: sourceBytes.length }, 2);
    } finally {
      await source.close();
    }
    expect(result).toEqual({
      offset: 0,
      requestedBytes: 10,
      bytesRead: 10,
      matches: [1, 6],
      truncated: false,
    });
    const original = {
      offset: result.offset,
      requestedBytes: result.requestedBytes,
      bytesRead: result.bytesRead,
      matches: result.matches,
      truncated: result.truncated,
    };
    await store.capture(effect, original);
    await expect(store.read(effect)).resolves.toBeUndefined();
    await expect(store.capture(effect, { ...original, matches: [2] })).rejects.toThrow(
      "immutable and already exists",
    );

    const uncommitted = await journal.readSubmission(scope);
    expect(uncommitted?.effects.find((item) => item.effectId === "search-original")).toMatchObject({
      outcome: null,
      resultSequence: null,
    });
    await journal.close();
    journal = await openJournal(databasePath);
    const reopenedStore = createOriginalStore({ directory: originalDirectory, scope, journal });
    await expect(reopenedStore.read(effect)).resolves.toBeUndefined();

    const duplicateIntent = await journal.recordIntent(scope, "search-original", operation);
    expect(duplicateIntent.created).toBe(false);
    expect(duplicateIntent.effect?.operationDigest).toBe(effect.operationDigest);
    expect(producerRuns).toBe(1);

    await journal.recordResult(scope, "search-original", "completed");
    unlinkSync(sourcePath);
    await journal.close();
    journal = await openJournal(databasePath);

    const completed = await journal.readSubmission(scope);
    const completedEffect = completed?.effects.find((item) => item.effectId === "search-original");
    if (!completedEffect) throw new Error("completed journal receipt is missing");
    const reopenedOriginals = createOriginalStore({
      directory: originalDirectory,
      scope,
      journal,
    });
    await expect(reopenedOriginals.read(completedEffect)).resolves.toEqual(original);
    expect(producerRuns).toBe(1);

    const wrongScope = createOriginalStore({
      directory: originalDirectory,
      scope: { ...scope, submissionId: "another-submission" },
      journal,
    });
    await expect(wrongScope.read(completedEffect)).resolves.toBeUndefined();
    const wrongDigest = {
      ...completedEffect,
      operationDigest: `${completedEffect.operationDigest[0] === "0" ? "1" : "0"}${completedEffect.operationDigest.slice(1)}`,
    };
    await expect(reopenedOriginals.read(wrongDigest)).resolves.toBeUndefined();

    const originalFile = readdirSync(originalDirectory).find((name) => name.endsWith(".json"));
    if (!originalFile) throw new Error("captured original file is missing");
    const originalPath = join(originalDirectory, originalFile);
    const originalBytes = readFileSync(originalPath);
    const changedRequest = JSON.parse(originalBytes.toString("utf8")) as Record<string, unknown>;
    const requestDigest = String(changedRequest["requestDigest"]);
    changedRequest["requestDigest"] =
      `${requestDigest[0] === "0" ? "1" : "0"}${requestDigest.slice(1)}`;
    writeFileSync(originalPath, `${JSON.stringify(changedRequest)}\n`);
    await expect(reopenedOriginals.read(completedEffect)).resolves.toBeUndefined();

    const corrupted = Buffer.from(originalBytes);
    corrupted[corrupted.length - 2] = 0x21;
    writeFileSync(originalPath, corrupted);
    await expect(reopenedOriginals.read(completedEffect)).resolves.toBeUndefined();
    writeFileSync(originalPath, originalBytes);
    await expect(reopenedOriginals.read(completedEffect)).resolves.toEqual(original);
  } finally {
    await journal?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
