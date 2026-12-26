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
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPdfOptions } from "../../../../packages/runtime/src/tools/pdf/read.ts";
import { objectStreamPdf, samplePdf, scannedPdf } from "./pdf-fixtures.ts";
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
import { setImageMaxBytes } from "../../../../packages/runtime/src/tools/image-types.ts";
import { setListMaxEntries } from "../../../../packages/runtime/src/tools/directory-tree.ts";
import { setMaxLineChars } from "../../../../packages/runtime/src/tools/line-cap.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import { setDeniedPaths } from "../../../../packages/runtime/src/tools/denied-paths.ts";
import { setSearchDefaults } from "../../../../packages/runtime/src/tools/workspace-search.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  setMaxLineChars(2000);
  setImageMaxBytes(600_000);
  setPdfOptions({ pageImages: "auto", maxImagePages: 4, imageScale: 150 });
  setListMaxEntries(200);
  setGlobLimits({ maxResults: 200, timeoutSeconds: 10 });
  setSearchDefaults({ regex: true, gitignore: true });
  setCommandTimeoutMax(300);
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * Puts a `pdftoppm` on PATH that writes a PNG header and 2 * dpi * dpi bytes, so page images are
 * tested where poppler is not installed. Its last argument is the output name without extension.
 */
function fakePdftoppm(): void {
  const bin = mkdtempSync(join(realpathSync(tmpdir()), "sypi-poppler-"));
  writeFileSync(
    join(bin, "pdftoppm"),
    `#!/bin/sh
dpi=0
while [ $# -gt 1 ]; do [ "$1" = -r ] && dpi=$2; shift; done
{ printf '\\211PNG\\r\\n\\032\\n'; head -c $((2 * dpi * dpi)) /dev/zero; } > "$1.png"
`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${bin}:${process.env["PATH"]}`);
  cleanups.push(() => rmSync(bin, { recursive: true, force: true }));
}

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
      });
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

const readPath = (w: Awaited<ReturnType<typeof workspace>>, path: string) =>
  w.tools.read({ callId: w.id(), path });

describe("pdf read", () => {
  it("reads text and metadata, selects pages by a suffix, finds object streams", async () => {
    setPdfOptions({ pageImages: "off" });
    const w = await workspace({ "a.pdf": samplePdf(), "os.pdf": objectStreamPdf() });
    expect(await readPath(w, "a.pdf")).toMatchObject({
      status: "completed",
      operation: "read-pdf",
      pages: 2,
      shown: [1, 2],
      text: "--- page 1 ---\nHello (PDF) world\nSecond line\n\n--- page 2 ---\nCabbc",
      meta: { Title: "Quarterly (draft)", Author: "Ada" },
    });
    expect(await readPath(w, "a.pdf:2")).toMatchObject({
      shown: [2],
      text: "--- page 2 ---\nCabbc",
    });
    expect(await readPath(w, "a.pdf:-1")).toMatchObject({ shown: [2] });
    expect(await readPath(w, "a.pdf:9")).toMatchObject({ status: "rejected" });
    expect(await readPath(w, "os.pdf")).toMatchObject({
      text: "--- page 1 ---\nFrom object stream",
    });
  });

  it("answers a file that is not a readable PDF instead of throwing", async () => {
    const w = await workspace({
      "bad.pdf": "hello",
      "enc.pdf": "%PDF-1.4\ntrailer << /Encrypt 5 0 R >>",
    });
    expect(await readPath(w, "bad.pdf")).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("Not a PDF"),
    });
    expect(await readPath(w, "enc.pdf")).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("Encrypted"),
    });
  });

  it("attaches page images per pdf.pageImages: none, scanned pages only, or the first pages", async () => {
    fakePdftoppm();
    const w = await workspace({ "a.pdf": samplePdf() });
    setPdfOptions({ pageImages: "off" });
    expect(await readPath(w, "a.pdf")).not.toHaveProperty("images");
    // Both pages have text, so auto attaches nothing.
    setPdfOptions({ pageImages: "auto" });
    expect(await readPath(w, "a.pdf")).not.toHaveProperty("images");
    setPdfOptions({ pageImages: "always", maxImagePages: 1 });
    const one = await readPath(w, "a.pdf");
    if (one.status !== "completed" || one.operation !== "read-pdf") throw new Error("not a pdf");
    expect(one.images).toHaveLength(1);
    expect(one.images?.[0]).toMatchObject({ page: 1, mimeType: "image/png" });
    expect(
      Buffer.from(one.images?.[0]?.data ?? "", "base64")
        .subarray(1, 4)
        .toString(),
    ).toBe("PNG");
  });

  it("attaches a scanned page in auto mode, and leaves out a page image over the byte limit", async () => {
    fakePdftoppm();
    const w = await workspace({ "scan.pdf": scannedPdf() });
    setPdfOptions({ pageImages: "auto" });
    const scan = await readPath(w, "scan.pdf");
    if (scan.status !== "completed" || scan.operation !== "read-pdf") throw new Error("not a pdf");
    expect(scan.text).toContain("(no extractable text)");
    expect(scan.images).toHaveLength(1);
    setImageMaxBytes(16_384);
    setPdfOptions({ imageScale: 300 });
    const big = await readPath(w, "scan.pdf");
    expect(big).not.toHaveProperty("images");
    expect(big).toMatchObject({ imageNote: expect.stringContaining("left out") });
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
    });
    expect(regex).toMatchObject({
      matches: [{ path: "a.txt", line: 4, text: "four 4", before: ["three"] }],
    });
    const folded = await tools.workspaceSearch({
      callId: id(),
      ...search("two", { caseInsensitive: true }),
    });
    expect(folded).toMatchObject({ matches: [{ text: "Two 22" }] });
    const exact = await tools.workspaceSearch({ callId: id(), ...search("two") });
    expect(exact).toMatchObject({ matches: [] });
    const first = await tools.workspaceSearch({
      callId: id(),
      ...search("[oe]", { regex: true, maxResults: 2 }),
    });
    expect(first).toMatchObject({ truncated: true, nextOffset: 2 });
    const second = await tools.workspaceSearch({
      callId: id(),
      ...search("[oe]", { regex: true, maxResults: 2, skip: 2 }),
    });
    expect(first).toMatchObject({ matches: [{ text: "one" }, { text: "Two 22" }] });
    expect(second).toMatchObject({ matches: [{ text: "three" }, { text: "four 4" }] });
  });

  it("refuses a regular expression when the setting is off or the pattern is invalid", async () => {
    const { tools, id } = await workspace({ "a.txt": "abc\n" });
    const ask = (query: string) =>
      tools.workspaceSearch({ callId: id(), ...search(query, { regex: true }) });
    expect(await ask("a.c")).toMatchObject({ status: "completed" });
    expect(await ask("(")).toMatchObject({ status: "rejected" });
    setSearchDefaults({ regex: false });
    expect(await ask("a.c")).toMatchObject({ status: "rejected" });
  });
});

const paths = (result: unknown) =>
  (result as { matches: { path: string }[] }).matches.map((match) => match.path);

describe("workspace search limits", () => {
  it("counts files only and continues after a file or byte limit", async () => {
    const { tools, id } = await workspace({
      "d1/e/a.txt": "needle 001",
      "d1/e/b.txt": "needle 002",
      "d2/c.txt": "needle 003",
    });
    for (const limit of [{ maxFiles: 2 }, { maxBytes: 25 }]) {
      const first = await tools.workspaceSearch({ callId: id(), ...search("needle", limit) });
      expect(paths(first)).toEqual(["d1/e/a.txt", "d1/e/b.txt"]);
      expect(first).toMatchObject({ truncated: true, resumeAfter: "d1/e/b.txt" });
      const next = await tools.workspaceSearch({
        callId: id(),
        ...search("needle", { ...limit, resumeAfter: "d1/e/b.txt" }),
      });
      expect(paths(next)).toEqual(["d2/c.txt"]);
      expect(next).toMatchObject({ truncated: false });
    }
  });

  it("moves past a file larger than the whole byte limit", async () => {
    const { tools, id } = await workspace({ "a.txt": "x".repeat(100), "b.txt": "needle" });
    const first = await tools.workspaceSearch({
      callId: id(),
      ...search("needle", { maxBytes: 50 }),
    });
    expect(first).toMatchObject({
      resumeAfter: "a.txt",
      diagnostics: [{ path: "a.txt", reason: "partly-searched:byte-limit" }],
    });
  });

  it.each([{}, { caseInsensitive: true }])("leaves a binary file early %o", async (mode) => {
    const { tools, id } = await workspace({
      "a.bin": Buffer.alloc(100_000),
      "b.txt": "needle",
    });
    const result = await tools.workspaceSearch({ callId: id(), ...search("needle", mode) });
    expect(paths(result)).toEqual(["b.txt"]);
    expect(result).toMatchObject({ truncated: false, bytesRead: 8 * 1024 + 6 });
  });

  it("keeps denied and linked files out of a folder search and a resumed one", async () => {
    const { root, tools, id } = await workspace({
      "open/a.txt": "needle",
      "open/key.txt": "needle",
      "open/z.txt": "needle",
      "secret/s.txt": "needle",
      "top.txt": "needle",
    });
    symlinkSync(join(root, "secret"), join(root, "open/link"));
    symlinkSync(join(root, "secret"), join(root, "shortcut"));
    setDeniedPaths(["secret", "open/key.txt"], root);
    cleanups.push(() => setDeniedPaths([], root));
    const run = (extra: Record<string, unknown>) =>
      tools.workspaceSearch({ callId: id(), ...search("needle", extra) });
    expect(paths(await run({ path: "open" }))).toEqual(["open/a.txt", "open/z.txt"]);
    expect(paths(await run({ path: "open", resumeAfter: "open/a.txt" }))).toEqual(["open/z.txt"]);
    for (const path of ["secret", "shortcut", "open/link"]) {
      expect(paths(await run({ path }))).toEqual([]);
      expect(paths(await run({ resumeAfter: path }))).not.toContain("secret/s.txt");
    }
    for (const outside of [{ path: "../x" }, { path: root }, { resumeAfter: "../x" }])
      await expect(run(outside)).rejects.toThrow("relative");
  });
});
