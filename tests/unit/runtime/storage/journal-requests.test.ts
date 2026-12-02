import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openDatabase } from "../../../../packages/runtime/src/storage/journal/open.ts";
import {
  isJournalRequest,
  parseJournalMessage,
} from "../../../../packages/runtime/src/storage/journal/validators.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const strings = (text: string, pattern: RegExp) => [
  ...new Set([...text.matchAll(pattern)].map((match) => match[1] ?? "")),
];

// The request types the host side posts are the `type:` of each object it passes to `request(`;
// the worker's are its `case` labels. Both lists are read from the code, not copied here.
const hostTypes = [
  ...strings(
    source("../../../../packages/runtime/src/storage/journal.ts"),
    /request(?:<[^>(]*>)?\(\{\s*type: "([^"]+)"/gu,
  ),
  ...strings(
    source("../../../../packages/runtime/src/storage/journal.ts"),
    /^\s+type: "([a-z-]+)",$/gmu,
  ),
  ...strings(
    source("../../../../packages/runtime/src/storage/journal/paging.ts"),
    /type: "([a-z-]+)",/gu,
  ),
].filter((type, index, all) => all.indexOf(type) === index);
const workerTypes = strings(
  source("../../../../packages/runtime/src/storage/journal-worker.ts"),
  /case "([a-z-]+)":/gu,
);

it("accepts every request type the host posts and the worker handles", () => {
  expect(hostTypes.length).toBeGreaterThan(30);
  for (const type of hostTypes) expect(isJournalRequest({ id: 1, type }), type).toBe(true);
  expect([...hostTypes].toSorted()).toEqual([...workerTypes].toSorted());
});

it("rejects a request with an unknown type or a bad id", () => {
  expect(isJournalRequest({ id: 1, type: "drop-everything" })).toBe(false);
  expect(isJournalRequest({ id: "1", type: "close" })).toBe(false);
  expect(isJournalRequest({ id: 1.5, type: "close" })).toBe(false);
  expect(isJournalRequest({ type: "close" })).toBe(false);
  expect(isJournalRequest(null)).toBe(false);
});

it("rebuilds exactly the build the worker reports as ready", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-build-"));
  try {
    const { database, build } = await openDatabase(join(root, "journal.sqlite"));
    database.close();
    expect(parseJournalMessage({ kind: "ready", build })).toEqual({ kind: "ready", build });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
