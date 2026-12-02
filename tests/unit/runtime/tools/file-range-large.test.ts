import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  MAX_FILE_READ_BYTES,
  readFileRange,
} from "../../../../packages/runtime/src/tools/file-read.ts";
import { searchFileRange } from "../../../../packages/runtime/src/tools/file-search.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import { type ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";

interface FileReadObservation {
  readonly bufferBytes: number;
  readonly backingBytes: number;
  readonly requestedBytes: number;
  readonly position: number | bigint | null;
}

function observeFileHandle(handle: FileHandle, observations: FileReadObservation[]): FileHandle {
  return new Proxy(handle, {
    get(target, property) {
      if (property === "read") {
        return (
          buffer: Buffer,
          offset: number,
          length: number,
          position: number | bigint | null,
        ) => {
          observations.push({
            bufferBytes: buffer.byteLength,
            backingBytes: buffer.buffer.byteLength,
            requestedBytes: length,
            position,
          });
          return target.read(buffer, offset, length, position);
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function expectBoundedReads(
  observations: readonly FileReadObservation[],
  firstRead: number,
  offset: number,
  length: number,
): void {
  const reads = observations.slice(firstRead);
  expect(reads.length).toBeGreaterThan(0);
  const firstPosition = reads[0]?.position;
  expect(
    firstPosition === null || firstPosition === undefined ? undefined : BigInt(firstPosition),
  ).toBe(BigInt(offset));
  expect(
    reads.every((read) => {
      const position = read.position === null ? undefined : BigInt(read.position);
      return (
        read.bufferBytes <= MAX_FILE_READ_BYTES &&
        read.backingBytes <= MAX_FILE_READ_BYTES &&
        read.requestedBytes > 0 &&
        read.requestedBytes <= MAX_FILE_READ_BYTES &&
        read.requestedBytes <= read.bufferBytes &&
        position !== undefined &&
        position >= BigInt(offset) &&
        position + BigInt(read.requestedBytes) <= BigInt(offset + length)
      );
    }),
  ).toBe(true);
}

it("large Unicode file windows preserve bounded reads and managed search authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-large-file-window-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const privateDirectory = join(workspace, "private");
  const filePath = join(allowed, "large.txt");
  const privatePath = join(privateDirectory, "secret.txt");
  const aliasPath = join(allowed, "alias");
  const logicalFileBytes = 128 * 1024 * 1024;
  const searchRange = {
    offset: logicalFileBytes - MAX_FILE_READ_BYTES,
    length: MAX_FILE_READ_BYTES,
  };
  const textOffset = searchRange.offset + 512;
  const sampleText = "large 🦊 window λ 🦊\n";
  const sampleBytes = Buffer.from(sampleText, "utf8");
  const cursorPrefix = Buffer.from("AB");
  const holeOffset = searchRange.offset + 1;
  const holeLength = 8;
  const query = "🦊";
  const queryBytes = Buffer.from(query, "utf8");
  const firstTextMatch = sampleBytes.indexOf(queryBytes);
  const secondTextMatch = sampleBytes.indexOf(queryBytes, firstTextMatch + queryBytes.length);
  const matches = [textOffset + firstTextMatch, textOffset + secondTextMatch];
  const searchInput = {
    callId: "search-large-window",
    path: "allowed/large.txt",
    query,
    range: searchRange,
    maxResults: 3,
  };
  const scope: JournalScope = {
    identity: {
      runtimeId: "runtime-large-window",
      historyId: "history-large-window",
      sessionId: "session-large-window",
    },
    clientId: "client-large-window",
    submissionId: "submission-large-window",
  };
  const execution = {
    profileId: "profile-large-window",
    runId: "run-large-window",
    generation: "generation-large-window",
    configRevision: "revision-large-window",
  };
  let fixtureHandle: FileHandle | undefined;
  let readHandle: FileHandle | undefined;
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  let bodyFailed = false;
  let bodyFailure: unknown;

  try {
    mkdirSync(allowed, { recursive: true });
    mkdirSync(privateDirectory);
    writeFileSync(privatePath, "private sentinel\n");
    symlinkSync(privateDirectory, aliasPath, "junction");

    fixtureHandle = await open(filePath, "w+");
    await fixtureHandle.truncate(logicalFileBytes);
    expect((await fixtureHandle.write(cursorPrefix, 0, cursorPrefix.length, 0)).bytesWritten).toBe(
      cursorPrefix.length,
    );
    expect(
      (await fixtureHandle.write(sampleBytes, 0, sampleBytes.length, textOffset)).bytesWritten,
    ).toBe(sampleBytes.length);
    expect((await fixtureHandle.stat()).size).toBe(logicalFileBytes);
    await fixtureHandle.close();
    fixtureHandle = undefined;

    const observations: FileReadObservation[] = [];
    readHandle = await open(filePath, "r");
    const cursorBefore = Buffer.alloc(1);
    expect((await readHandle.read(cursorBefore, 0, cursorBefore.length)).bytesRead).toBe(1);
    expect(cursorBefore).toEqual(cursorPrefix.subarray(0, 1));
    const observedHandle = observeFileHandle(readHandle, observations);

    const textReadStart = observations.length;
    const textRead = await readFileRange(observedHandle, {
      offset: textOffset,
      length: sampleBytes.length,
    });
    expect(textRead).toMatchObject({
      offset: textOffset,
      requestedBytes: sampleBytes.length,
      bytesRead: sampleBytes.length,
      eof: false,
      encoding: "utf-8",
      text: sampleText,
    });
    expect(textRead.bytes).toEqual(sampleBytes);
    expectBoundedReads(observations, textReadStart, textOffset, sampleBytes.length);

    const holeReadStart = observations.length;
    const holeRead = await readFileRange(observedHandle, {
      offset: holeOffset,
      length: holeLength,
    });
    expect(holeRead.bytes).toEqual(Buffer.alloc(holeLength));
    expect(holeRead).toMatchObject({
      offset: holeOffset,
      bytesRead: holeLength,
      encoding: "binary",
      diagnostic: { code: "nul-byte", byteOffset: 0 },
    });
    expectBoundedReads(observations, holeReadStart, holeOffset, holeLength);

    const directSearchStart = observations.length;
    await expect(
      searchFileRange(observedHandle, query, searchRange, searchInput.maxResults),
    ).resolves.toMatchObject({
      offset: searchRange.offset,
      requestedBytes: searchRange.length,
      bytesRead: searchRange.length,
      matches,
      truncated: false,
    });
    expectBoundedReads(observations, directSearchStart, searchRange.offset, searchRange.length);

    const cursorAfter = Buffer.alloc(1);
    expect((await readHandle.read(cursorAfter, 0, cursorAfter.length)).bytesRead).toBe(1);
    expect(cursorAfter).toEqual(cursorPrefix.subarray(1));
    expect((await readHandle.stat()).isFile()).toBe(true);
    await readHandle.close();
    readHandle = undefined;

    journal = await openJournal(join(temporary, "journal.sqlite"));
    await journal.admit({ scope, payload: { message: "search a bounded large-file window" } });
    const originalStore = createOriginalStore({
      directory: join(temporary, "originals"),
      scope,
      journal,
    });
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      isRevoked: async () => false,
      isRevokedNow: () => false,
    };
    const tools = await createManagedFileTools({
      root: workspace,
      execution,
      scope,
      policy: {
        grants: [{ id: "allowed-read", directory: "allowed", operations: ["read"] }],
      },
      owner,
      journal,
      originalStore,
    });

    const beforeRefusals = await journal.lastSequence();
    await expect(
      tools.search({
        ...searchInput,
        callId: "search-ungranted",
        path: "private/secret.txt",
      }),
    ).resolves.toEqual({ status: "denied", reason: "policy" });
    await expect(
      tools.search({
        ...searchInput,
        callId: "search-symlink",
        path: "allowed/alias/secret.txt",
      }),
    ).rejects.toThrow("managed file tools do not follow symlinks");
    expect(await journal.lastSequence()).toBe(beforeRefusals);
    expect((await journal.readSubmission(scope))?.effects).toEqual([]);

    const expectedSearch = {
      status: "completed",
      operation: "search",
      offset: searchRange.offset,
      requestedBytes: searchRange.length,
      bytesRead: searchRange.length,
      matches,
      truncated: false,
    } as const;
    await expect(tools.search(searchInput)).resolves.toEqual(expectedSearch);
    const submission = await journal.readSubmission(scope);
    const effect = submission?.effects.find(
      (candidate) => candidate.effectId === searchInput.callId,
    );
    if (!effect) throw new Error("managed search receipt is missing");
    expect(effect).toMatchObject({ outcome: "completed", recovery: "completed" });
    await expect(originalStore.read(effect)).resolves.toMatchObject({
      operation: {
        kind: "managed-file-search",
        path: searchInput.path,
        query,
        offset: searchRange.offset,
        length: searchRange.length,
        maxResults: searchInput.maxResults,
      },
      result: expectedSearch,
    });

    const sequenceAfterSearch = await journal.lastSequence();
    rmSync(filePath);
    await expect(tools.search(searchInput)).resolves.toEqual(expectedSearch);
    expect(await journal.lastSequence()).toBe(sequenceAfterSearch);
  } catch (error) {
    bodyFailed = true;
    bodyFailure = error;
  }

  const cleanupFailures: unknown[] = [];
  for (const handle of [readHandle, fixtureHandle]) {
    if (!handle) continue;
    try {
      await handle.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }
  if (journal) {
    try {
      await journal.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }
  if (cleanupFailures.length === 0) {
    try {
      rmSync(temporary, { recursive: true });
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (bodyFailed && cleanupFailures.length > 0) {
    throw new AggregateError(
      [bodyFailure, ...cleanupFailures],
      "large file-window test and cleanup failed",
    );
  }
  if (bodyFailed) throw bodyFailure;
  if (cleanupFailures.length > 0) {
    throw new AggregateError(cleanupFailures, "large file-window test cleanup failed");
  }
});
