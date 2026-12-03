import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  callDeadlineMs,
  setCommandTimeoutMax,
} from "../../../../packages/runtime/src/sessions/command-policy.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { setGlobLimits } from "../../../../packages/runtime/src/tools/glob.ts";
import { setImageMaxBytes } from "../../../../packages/runtime/src/tools/image-read.ts";
import { setListMaxEntries } from "../../../../packages/runtime/src/tools/directory-tree.ts";
import { setMaxLineChars } from "../../../../packages/runtime/src/tools/line-cap.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import { setSearchDefaults } from "../../../../packages/runtime/src/tools/workspace-search.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  setMaxLineChars(2000);
  setImageMaxBytes(600_000);
  setListMaxEntries(200);
  setGlobLimits({ maxResults: 200, timeoutSeconds: 10 });
  setSearchDefaults({ regex: true, gitignore: true });
  setCommandTimeoutMax(300);
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function workspace(files: Record<string, string | Buffer>) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-core-tools-"));
  const root = join(temporary, "workspace");
  mkdirSync(root);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "client",
    submissionId: "submission",
  };
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  await journal.admit({ scope, payload: { message: "go" } });
  const tools = await createManagedFileTools({
    root,
    scope,
    journal,
    execution: { profileId: "p", runId: "r", generation: "g", configRevision: "c" },
    policy: { grants: [{ id: "read", directory: ".", operations: ["read"] }] },
    originalStore: createOriginalStore({ directory: join(temporary, "originals"), scope, journal }),
    owner: {
      requestEdit: async () => undefined,
      isRevokedNow: () => false,
      isRevoked: () => false,
    },
  });
  cleanups.push(async () => {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  });
  let n = 0;
  return { root, tools, id: () => `call-${(n += 1)}` };
}

const search = (query: string, extra: Record<string, unknown> = {}) => ({
  query,
  excludes: [],
  maxFiles: 50,
  maxBytes: 65_536,
  maxResults: 50,
  ...extra,
});

describe("command time limit", () => {
  it("lowers a request above the ceiling and keeps one under it", () => {
    setCommandTimeoutMax(60);
    expect(callDeadlineMs(600, 30_000)).toBe(60_000);
    expect(callDeadlineMs(45, 30_000)).toBe(45_000);
    expect(callDeadlineMs(undefined, 30_000)).toBe(30_000);
  });
});

describe("glob", () => {
  it("matches the pattern, hides dot names unless asked, and never follows links", async () => {
    const { root, tools, id } = await workspace({
      "src/a.ts": "",
      "src/deep/b.ts": "",
      "src/c.js": "",
      ".hidden/d.ts": "",
    });
    symlinkSync(join(root, "src"), join(root, "link"));
    const run = (extra: Record<string, unknown> = {}) =>
      tools.glob({
        callId: id(),
        pattern: "**/*.ts",
        hidden: false,
        gitignore: false,
        limit: 50,
        ...extra,
      } as never);
    expect(await run()).toMatchObject({ paths: ["src/a.ts", "src/deep/b.ts"], truncated: false });
    expect(await run({ hidden: true })).toMatchObject({
      paths: [".hidden/d.ts", "src/a.ts", "src/deep/b.ts"],
    });
  });

  it("stops at the limit and says so", async () => {
    const { tools, id } = await workspace({ "a.ts": "", "b.ts": "", "c.ts": "" });
    const result = await tools.glob({
      callId: id(),
      pattern: "*.ts",
      hidden: false,
      gitignore: false,
      limit: 2,
    });
    expect(result).toMatchObject({ paths: ["a.ts", "b.ts"], truncated: true });
  });

  it("leaves out what git ignores only when asked to", async () => {
    const { root, tools, id } = await workspace({
      "keep.ts": "",
      "skip.ts": "",
      ".gitignore": "skip.ts\n",
    });
    execFileSync("git", ["init", "-q"], { cwd: root });
    const run = (gitignore: boolean) =>
      tools.glob({ callId: id(), pattern: "*.ts", hidden: false, gitignore, limit: 50 });
    expect(await run(true)).toMatchObject({ paths: ["keep.ts"] });
    expect(await run(false)).toMatchObject({ paths: ["keep.ts", "skip.ts"] });
  });
});

describe("directory read", () => {
  it("lists two levels, newest first, and stops at the entry limit", async () => {
    const { root, tools, id } = await workspace({
      "old.txt": "x",
      "new.txt": "xx",
      "dir/inner.txt": "x",
      "dir/deeper/third.txt": "x",
    });
    utimesSync(join(root, "old.txt"), 1000, 1000);
    const result = await tools.read({ callId: id(), path: "." });
    if (result.status !== "completed" || result.operation !== "read-directory")
      throw new Error("not a tree");
    expect(result.text).toContain("inner.txt");
    expect(result.text).toContain("deeper");
    expect(result.text).not.toContain("third.txt");
    expect(result.text.indexOf("new.txt")).toBeLessThan(result.text.indexOf("old.txt"));
    setListMaxEntries(10);
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}.txt`, ""]));
    const big = await workspace(files);
    const capped = await big.tools.read({ callId: big.id(), path: "." });
    expect(capped).toMatchObject({ operation: "read-directory", entries: 10, truncated: true });
  });
});

describe("image read", () => {
  it("returns a real image and refuses oversize or mislabelled files", async () => {
    const { tools, id } = await workspace({
      "ok.png": PNG,
      "fake.png": Buffer.from("not an image at all"),
    });
    expect(await tools.read({ callId: id(), path: "ok.png" })).toMatchObject({
      status: "completed",
      operation: "read-image",
      mimeType: "image/png",
      data: PNG.toString("base64"),
    });
    expect(await tools.read({ callId: id(), path: "fake.png" })).toMatchObject({
      status: "rejected",
    });
    setImageMaxBytes(16_384);
    const { tools: big, id: bigId } = await workspace({
      "big.png": Buffer.concat([PNG, Buffer.alloc(20_000)]),
    });
    expect(await big.read({ callId: bigId(), path: "big.png" })).toMatchObject({
      status: "rejected",
    });
  });
});

describe("line cap", () => {
  it("marks a cut line in a read and keeps short lines whole", async () => {
    setMaxLineChars(80);
    const { tools, id } = await workspace({ "wide.txt": `${"x".repeat(200)}\nshort\n` });
    const result = await tools.read({ callId: id(), path: "wide.txt" });
    expect(result).toMatchObject({
      status: "completed",
      text: `${"x".repeat(80)}… [120 more characters]\nshort\n`,
    });
  });
});

describe("workspace search", () => {
  it("takes a regular expression, context and a case toggle, and pages", async () => {
    const { tools, id } = await workspace({ "a.txt": "one\nTwo 22\nthree\nfour 4\n" });
    const regex = await tools.workspaceSearch({
      callId: id(),
      ...search("\\b[a-z]+ \\d+", { regex: true, before: 1, after: 1 }),
    } as never);
    expect(regex).toMatchObject({
      matches: [{ path: "a.txt", line: 4, text: "four 4", before: ["three"] }],
    });
    const folded = await tools.workspaceSearch({
      callId: id(),
      ...search("two", { caseInsensitive: true }),
    } as never);
    expect(folded).toMatchObject({ matches: [{ text: "Two 22" }] });
    const exact = await tools.workspaceSearch({ callId: id(), ...search("two") } as never);
    expect(exact).toMatchObject({ matches: [] });
    const first = await tools.workspaceSearch({
      callId: id(),
      ...search("[oe]", { regex: true, maxResults: 2 }),
    } as never);
    expect(first).toMatchObject({ truncated: true, nextOffset: 2 });
    const second = await tools.workspaceSearch({
      callId: id(),
      ...search("[oe]", { regex: true, maxResults: 2, skip: 2 }),
    } as never);
    expect(first).toMatchObject({ matches: [{ text: "one" }, { text: "Two 22" }] });
    expect(second).toMatchObject({ matches: [{ text: "three" }, { text: "four 4" }] });
  });

  it("refuses a regular expression when the setting is off or the pattern is invalid", async () => {
    const { tools, id } = await workspace({ "a.txt": "abc\n" });
    const ask = (query: string) =>
      tools.workspaceSearch({ callId: id(), ...search(query, { regex: true }) } as never);
    expect(await ask("a.c")).toMatchObject({ status: "completed" });
    expect(await ask("(")).toMatchObject({ status: "rejected" });
    setSearchDefaults({ regex: false });
    expect(await ask("a.c")).toMatchObject({ status: "rejected" });
  });
});
