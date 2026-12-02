import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  MAX_FILE_READ_BYTES,
  readFileRange,
} from "../../../../packages/runtime/src/tools/file-read.ts";

it("bounded file reads preserve bytes and reject unsupported requests", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-read-"));
  const textBytes = Buffer.from("Aé🦊Z", "utf-8");
  const textPath = join(root, "unicode.txt");
  const invalidPath = join(root, "undecodable.bin");
  writeFileSync(textPath, textBytes);
  writeFileSync(invalidPath, Buffer.from([0x41, 0xff, 0x42]));

  let textHandle: FileHandle | undefined;
  let invalidHandle: FileHandle | undefined;
  try {
    textHandle = await open(textPath, "r+");
    invalidHandle = await open(invalidPath, "r");

    const cursorPrefix = Buffer.alloc(2);
    expect(await textHandle.read(cursorPrefix, 0, cursorPrefix.length)).toMatchObject({
      bytesRead: cursorPrefix.length,
    });
    expect(cursorPrefix).toEqual(textBytes.subarray(0, 2));

    const range = await readFileRange(textHandle, { offset: 1, length: 6 });
    expect(range).toMatchObject({
      offset: 1,
      requestedBytes: 6,
      bytesRead: 6,
      eof: false,
      encoding: "utf-8",
      text: "é🦊",
    });
    expect(range.bytes).toEqual(textBytes.subarray(1, 7));

    const atEnd = await readFileRange(textHandle, { offset: 7, length: 4 });
    expect(atEnd).toMatchObject({
      offset: 7,
      requestedBytes: 4,
      bytesRead: 1,
      eof: true,
      encoding: "utf-8",
      text: "Z",
    });
    expect(atEnd.bytes).toEqual(Buffer.from("Z"));

    const cursorNext = Buffer.alloc(1);
    expect(await textHandle.read(cursorNext, 0, 1)).toMatchObject({ bytesRead: 1 });
    expect(cursorNext).toEqual(textBytes.subarray(2, 3));
    expect((await textHandle.stat()).isFile()).toBe(true);

    const undecodable = await readFileRange(invalidHandle, { offset: 0, length: 3 });
    expect(undecodable).toMatchObject({
      offset: 0,
      requestedBytes: 3,
      bytesRead: 3,
      eof: true,
      encoding: "binary",
      diagnostic: { code: "invalid-utf-8" },
    });
    expect(undecodable.bytes).toEqual(Buffer.from([0x41, 0xff, 0x42]));

    await expect(readFileRange(textHandle, { offset: -1, length: 1 })).rejects.toThrow(
      "offset must be a non-negative safe integer",
    );
    await expect(readFileRange(textHandle, { offset: Number.NaN, length: 1 })).rejects.toThrow(
      "offset must be a non-negative safe integer",
    );
    await expect(
      readFileRange(textHandle, { offset: 0, length: MAX_FILE_READ_BYTES + 1 }),
    ).rejects.toThrow(`must not exceed ${MAX_FILE_READ_BYTES} bytes`);
    await expect(
      readFileRange(textHandle, { offset: Number.MAX_SAFE_INTEGER, length: 1 }),
    ).rejects.toThrow("range exceeds safe integer bounds");
    await expect(readFileRange({} as FileHandle, { offset: 0, length: 1 })).rejects.toThrow(
      "requires an open Node FileHandle",
    );
    expect((await textHandle.stat()).isFile()).toBe(true);
  } finally {
    await invalidHandle?.close().catch(() => undefined);
    await textHandle?.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
