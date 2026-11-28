import { afterAll, expect, it } from "vitest";
import { parseNameStatus, parseNumstat, readDetail, readDiff } from "../src/detail.ts";
import { cleanup, fixture } from "./helpers.ts";

afterAll(cleanup);

it("lists the files of a merge against its first parent", async () => {
  const { workspace, sha } = fixture();
  const detail = await readDetail(workspace, sha["M"] as string, 24);
  expect(detail.base).toBe(sha["E"]);
  expect(detail.changes.map((c) => `${c.status} ${c.path}`)).toEqual(["A f.txt"]);
  expect(detail.changes[0]).toMatchObject({ added: 2, deleted: 0 });
  expect(detail.commit.parents).toHaveLength(2);
});

it("names a rename with its old path and marks a binary file", async () => {
  const { workspace, sha } = fixture();
  const detail = await readDetail(workspace, sha["R"] as string, 24);
  const rename = detail.changes.find((c) => c.status === "R");
  expect(rename).toMatchObject({ from: "a.txt", path: "renamed.txt", added: 0, deleted: 0 });
  expect(detail.changes.find((c) => c.path === "logo.bin")).toMatchObject({
    status: "A",
    added: null,
    deleted: null,
  });
});

it("compares a root commit with the empty tree and counts lines", async () => {
  const { workspace, sha } = fixture();
  const detail = await readDetail(workspace, sha["A"] as string, 24);
  expect(detail.changes.map((c) => c.path)).toEqual(["a.txt"]);
  expect(detail).toMatchObject({ added: 3, deleted: 0, totalFiles: 1 });
});

it("lists at most maxFiles files and says how many there are", async () => {
  const { workspace, sha } = fixture();
  const detail = await readDetail(workspace, sha["R"] as string, 1);
  expect(detail.changes).toHaveLength(1);
  expect(detail.totalFiles).toBe(2);
});

it("reads one file's diff from its first hunk, cut at the byte limit", async () => {
  const { workspace, sha } = fixture();
  const detail = await readDetail(workspace, sha["B"] as string, 24);
  const change = detail.changes.find((c) => c.path === "a.txt");
  const diff = await readDiff(workspace, detail, change as NonNullable<typeof change>, 20_000);
  expect(diff.startsWith("@@")).toBe(true);
  expect(diff).toContain("-two");
  expect(diff).toContain("+TWO");
  const cut = await readDiff(workspace, detail, change as NonNullable<typeof change>, 20);
  expect(cut).toContain("diff cut at 20 bytes");
});

it("shows a binary file's header and a rename's pure move", async () => {
  const { workspace, sha } = fixture();
  const detail = await readDetail(workspace, sha["R"] as string, 24);
  const binary = detail.changes.find((c) => c.path === "logo.bin");
  expect(await readDiff(workspace, detail, binary as NonNullable<typeof binary>, 20_000)).toContain(
    "Binary files",
  );
  const move = detail.changes.find((c) => c.status === "R");
  expect(await readDiff(workspace, detail, move as NonNullable<typeof move>, 20_000)).toContain(
    "rename to renamed.txt",
  );
});

it("parses -z records with renames and binary counts", () => {
  expect(parseNameStatus("M\0a b\0R100\0old\0new\0A\0c\0")).toEqual([
    { status: "M", from: "", path: "a b" },
    { status: "R", from: "old", path: "new" },
    { status: "A", from: "", path: "c" },
  ]);
  const counts = parseNumstat(["3\t1\ta b", "-\t-\tbin", "0\t0\t", "old", "new", ""].join("\0"));
  expect(counts.get("a b")).toEqual([3, 1]);
  expect(counts.get("bin")).toEqual([null, null]);
  expect(counts.get("new")).toEqual([0, 0]);
});
