import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { MAX_FILE_READ_BYTES } from "../../../../packages/runtime/src/tools/file-read.ts";
import {
  MAX_FILE_SEARCH_QUERY_BYTES,
  MAX_FILE_SEARCH_RESULTS,
  searchFileRange,
} from "../../../../packages/runtime/src/tools/file-search.ts";

it("bounded file search preserves cross-chunk match offsets", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-search-"));
  const path = join(root, "unicode.txt");
  const prefix = Buffer.from("前:", "utf8");
  const query = Buffer.from("🦊", "utf8");
  const filler = Buffer.alloc(MAX_FILE_READ_BYTES - 2, 0x78);
  const fileBytes = Buffer.concat([
    prefix,
    filler,
    query,
    Buffer.from("|", "utf8"),
    query,
    Buffer.from("|", "utf8"),
    query,
    Buffer.from("|🦊", "utf8"),
  ]);
  writeFileSync(path, fileBytes);

  let handle: FileHandle | undefined;
  try {
    handle = await open(path, "r+");
    const rangeOffset = prefix.length;
    const firstMatch = rangeOffset + filler.length;
    const secondMatch = firstMatch + query.length + 1;
    const rangeLength = secondMatch + query.length - rangeOffset;

    const cursorByte = Buffer.alloc(1);
    expect((await handle.read(cursorByte, 0, 1)).bytesRead).toBe(1);
    expect(cursorByte[0]).toBe(fileBytes[0]);

    await expect(
      searchFileRange(handle, "🦊", { offset: rangeOffset, length: rangeLength }, 3),
    ).resolves.toMatchObject({
      offset: rangeOffset,
      requestedBytes: rangeLength,
      bytesRead: rangeLength,
      matches: [firstMatch, secondMatch],
      truncated: false,
    });
    await expect(
      searchFileRange(
        handle,
        "🦊",
        { offset: rangeOffset, length: fileBytes.length - rangeOffset },
        2,
      ),
    ).resolves.toMatchObject({
      matches: [firstMatch, secondMatch],
      truncated: true,
    });

    await expect(
      searchFileRange(handle, "", { offset: rangeOffset, length: 0 }, 1),
    ).rejects.toThrow("non-empty string");
    await expect(
      searchFileRange(handle, "\ud800", { offset: rangeOffset, length: 0 }, 1),
    ).rejects.toThrow("well-formed Unicode");
    await expect(
      searchFileRange(
        handle,
        "x".repeat(MAX_FILE_SEARCH_QUERY_BYTES + 1),
        { offset: rangeOffset, length: 0 },
        1,
      ),
    ).rejects.toThrow("must not exceed");
    await expect(
      searchFileRange(handle, "🦊", { offset: rangeOffset, length: -1 }, 1),
    ).rejects.toThrow(RangeError);
    await expect(
      searchFileRange(handle, "🦊", { offset: rangeOffset, length: 0 }, 0),
    ).rejects.toThrow("result limit");
    await expect(
      searchFileRange(
        handle,
        "🦊",
        { offset: rangeOffset, length: 0 },
        MAX_FILE_SEARCH_RESULTS + 1,
      ),
    ).rejects.toThrow("result limit");

    expect((await handle.stat()).isFile()).toBe(true);
    const cursorNext = Buffer.alloc(1);
    expect((await handle.read(cursorNext, 0, 1)).bytesRead).toBe(1);
    expect(cursorNext[0]).toBe(fileBytes[1]);
    const controller = new AbortController();
    const stats = await handle.stat({ bigint: true });
    const reads = vi.spyOn(handle, "read");
    const stat = vi
      .spyOn(handle, "stat")
      .mockResolvedValueOnce(stats)
      .mockImplementationOnce(async () => {
        controller.abort(new Error("cancel after first chunk"));
        return stats;
      });
    try {
      await expect(
        searchFileRange(
          handle,
          "missing",
          { offset: 0, length: fileBytes.length },
          10,
          true,
          controller.signal,
        ),
      ).rejects.toThrow("cancel after first chunk");
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
      stat.mockRestore();
    }
  } finally {
    await handle?.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
