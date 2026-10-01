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
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import { openJournal, type Journal, type JournalScope } from "../storage/journal.ts";
import { searchFileRange } from "../tools/file-search.ts";
import { createOriginalStore } from "./originals.ts";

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
