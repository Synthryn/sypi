import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createStatsBook } from "./book.ts";
import { fileStorage } from "./file-storage.ts";
import { emptyLedger } from "./ledger.ts";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("stored ledger", () => {
  it("sets an unreadable file aside before the book writes its own", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
    const path = join(dir, "stats-ledger.json");
    writeFileSync(path, "{ truncated");

    const book = createStatsBook(fileStorage(path));
    book.commit();
    book.flush();

    expect(readFileSync(`${path}.bad`, "utf8")).toBe("{ truncated");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(emptyLedger());
  });

  it("reads a good ledger without setting anything aside", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
    const path = join(dir, "stats-ledger.json");
    writeFileSync(path, JSON.stringify(emptyLedger()));

    createStatsBook(fileStorage(path));

    expect(existsSync(`${path}.bad`)).toBe(false);
  });
});
