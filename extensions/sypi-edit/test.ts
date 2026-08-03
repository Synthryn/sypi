import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sypiHome } from "../../packages/coding-agent/src/core/paths.ts";
import { type ApplyDeps, applyEdits, planEdits } from "./apply.ts";
import {
  AST_LANGUAGES,
  AST_PARSER_BINARY,
  AST_PARSER_MIN_VERSION,
  isAstLanguage,
  meetsMinVersion,
  parseFailureMessage,
  parseProbeRule,
  unsupportedLanguageMessage,
  versionMessage,
} from "./ast-scope.ts";
import { lineHash } from "./anchors.ts";
import {
  type AstDeps,
  type AstRunner,
  type AstRunResult,
  buildProbeArgs,
  buildRewriteArgs,
  parseAstMatches,
  resolveAstEdit,
} from "./ast-resolve.ts";
import {
  enablement,
  type Enablement,
  enablementLines,
  isGreen,
  measurementCommitApplies,
  type KindResult,
  type KindStatus,
  readArchive,
  resultsDir,
  type ShipPolicy,
} from "./enablement.ts";
import {
  type FileEditContext,
  type ResolvedChange,
  type Resolution,
  resolveTextEdit,
  type TextEdit,
} from "./resolvers.ts";
import { routeExistingFile, routeMissingFile } from "./routing.ts";
import { EDIT_KINDS, EDIT_PARAMETERS, EDIT_SCHEMA_BUDGET_BYTES, schemaBytes } from "./schema.ts";
import {
  commit,
  contentSha,
  type Change,
  type EditTransactionError,
  isStagedLeftover,
  snapshot,
  type Snapshot,
  type TxFs,
  writeStagedBytes,
} from "./transaction.ts";

const check = (edits: unknown): boolean => Value.Check(EDIT_PARAMETERS, { edits });

describe("edit schema", () => {
  it("accepts one well-formed edit of every kind", () => {
    expect(check([{ kind: "create", path: "a.ts", content: "x" }])).toBe(true);
    expect(check([{ kind: "rewrite", path: "a.ts", content: "x" }])).toBe(true);
    expect(check([{ kind: "deleteFile", path: "a.ts" }])).toBe(true);
    expect(check([{ kind: "anchor", path: "a.ts", anchor: "1a2b3c4d", text: "x" }])).toBe(true);
    expect(check([{ kind: "range", path: "a.ts", anchor: "a", endAnchor: "b", text: "x" }])).toBe(
      true,
    );
    expect(check([{ kind: "insert", path: "a.ts", anchor: "@end", text: "x" }])).toBe(true);
    expect(check([{ kind: "delete", path: "a.ts", anchor: "a" }])).toBe(true);
    expect(
      check([{ kind: "ast", path: "src", lang: "ts", pattern: "f($A)", rewrite: "g($A)" }]),
    ).toBe(true);
  });

  it("covers every declared kind", () => {
    for (const kind of EDIT_KINDS) {
      expect(JSON.stringify(EDIT_PARAMETERS)).toContain(`"${kind}"`);
    }
  });

  it("rejects a malformed call before anything can touch disk", () => {
    expect(check([])).toBe(false);
    expect(check([{ kind: "patch", path: "a.ts" }])).toBe(false);
    expect(check([{ kind: "anchor", path: "a.ts", anchor: "a" }])).toBe(false);
    expect(check([{ kind: "range", path: "a.ts", anchor: "a", text: "x" }])).toBe(false);
    expect(check([{ kind: "create", path: "a.ts" }])).toBe(false);
  });

  it("rejects a field borrowed from another kind, so a mis-picked kind fails validation", () => {
    expect(check([{ kind: "anchor", path: "a.ts", anchor: "a", text: "x", pattern: "f()" }])).toBe(
      false,
    );
    expect(check([{ kind: "create", path: "a.ts", content: "x", anchor: "a" }])).toBe(false);
  });

  it("cannot escalate a line delete into a file delete by omission", () => {
    expect(check([{ kind: "delete", path: "a.ts" }])).toBe(false);
  });

  it("refuses an undeclared ast language at validation", () => {
    expect(
      check([{ kind: "ast", path: "src", lang: "php", pattern: "f($A)", rewrite: "g($A)" }]),
    ).toBe(false);
  });

  it("stays inside the schema budget", () => {
    expect(schemaBytes()).toBeLessThanOrEqual(EDIT_SCHEMA_BUDGET_BYTES);
  });
});

describe("kind routing", () => {
  it("routes an absent file to create rather than dead-ending", () => {
    expect(routeMissingFile("create", "a.ts")).toEqual({ action: "proceed" });
    const rerouted = routeMissingFile("rewrite", "a.ts");
    expect(rerouted).toMatchObject({ action: "reroute", kind: "create" });
  });

  it("names create in every refusal an absent file produces", () => {
    for (const kind of ["anchor", "range", "insert", "delete"] as const) {
      const decision = routeMissingFile(kind, "a.ts");
      expect(decision, kind).toMatchObject({
        action: "reject",
        message: expect.stringContaining("kind:create"),
      });
    }
  });

  it("says plainly that there is nothing to delete", () => {
    const decision = routeMissingFile("deleteFile", "a.ts");
    expect(decision).toEqual({
      action: "reject",
      message: "edit a.ts: file does not exist - nothing to delete",
    });
  });

  it("never overwrites an existing file through create", () => {
    const decision = routeExistingFile("create", "a.ts");
    expect(decision).toMatchObject({
      action: "reject",
      message: expect.stringContaining("kind:rewrite"),
    });
    expect(decision).toMatchObject({ message: expect.stringContaining("kind:anchor/range") });
  });

  it("lets every other kind through on an existing file", () => {
    for (const kind of EDIT_KINDS.filter((k) => k !== "create")) {
      expect(routeExistingFile(kind, "a.ts")).toEqual({ action: "proceed" });
    }
  });
});

describe("ast scope", () => {
  it("declares its languages and refuses the rest by naming a text kind", () => {
    expect(isAstLanguage("ts")).toBe(true);
    expect(isAstLanguage("php")).toBe(false);
    const message = unsupportedLanguageMessage("php");
    expect(message).toContain("kind:range");
    for (const lang of AST_LANGUAGES) expect(message).toContain(lang);
  });

  it("refuses a parser older than the pin", () => {
    expect(meetsMinVersion(AST_PARSER_MIN_VERSION)).toBe(true);
    expect(meetsMinVersion("1.0.0")).toBe(true);
    expect(meetsMinVersion("0.44.9")).toBe(false);
    expect(meetsMinVersion("not a version")).toBe(false);
    expect(versionMessage("0.30.0")).toContain("kind:range");
  });

  it("probes for parse errors by node kind, and refuses rather than falling back", () => {
    const rule: unknown = JSON.parse(parseProbeRule("ts"));
    expect(rule).toMatchObject({ language: "ts", rule: { kind: "ERROR" } });
    expect(parseFailureMessage("a.ts", 12)).toContain("refuses");
    expect(parseFailureMessage("a.ts", 12)).toContain("kind:range");
  });
});

describe("edit transaction", () => {
  let root: string;
  let recoveryDir: string;

  const write = (name: string, text: string): string => {
    const path = join(root, name);
    writeFileSync(path, text);
    return path;
  };

  const options = (fs?: TxFs): { recoveryDir: string; fs?: TxFs } =>
    fs === undefined ? { recoveryDir } : { recoveryDir, fs };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sypi-edit-"));
    recoveryDir = join(root, "recovery");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps writing staged UTF-8 bytes after short writes", () => {
    const chunks: Buffer[] = [];
    writeStagedBytes(7, "aéz", (_fd, data, offset, length) => {
      const written = Math.min(1, length);
      chunks.push(Buffer.from(data.subarray(offset, offset + written)));
      return written;
    });
    expect(Buffer.concat(chunks).toString("utf8")).toBe("aéz");
  });

  it("refuses a staging writer that makes no progress", () => {
    expect(() => writeStagedBytes(7, "x", () => 0)).toThrowError(
      "staging write did not make progress",
    );
  });

  it("snapshots an absent file without inventing one", () => {
    const snap = snapshot("new.ts", root);
    expect(snap.existed).toBe(false);
    expect(snap.sha).toBe("");
    expect(snap.mode).toBeUndefined();
  });

  it("refuses an uninspectable target instead of treating it as a new file", () => {
    const blocker = write("blocker", "not a directory\n");
    const target = join(blocker, "new.ts");

    expect(() => snapshot(target, root)).toThrowError(
      expect.objectContaining({ code: "unreadable" }),
    );
  });

  it("creates a file, reports it, and returns its sha", () => {
    const snap = snapshot("new.ts", root);
    const report = commit([snap], [{ resolved: snap.resolved, next: "hello\n" }], options());
    expect(readFileSync(snap.resolved, "utf8")).toBe("hello\n");
    expect(report.created).toEqual(["new.ts"]);
    expect(report.hashes["new.ts"]).toBe(contentSha("hello\n"));
  });

  it("preserves the mode of a file it rewrites", () => {
    const path = write("script.sh", "old\n");
    chmodSync(path, 0o750);
    const snap = snapshot(path, root);
    commit([snap], [{ resolved: snap.resolved, next: "new\n" }], options());
    expect(statSync(path).mode & 0o777).toBe(0o750);
  });

  it("removes a file when the change carries no content", () => {
    const path = write("gone.ts", "bye\n");
    const snap = snapshot(path, root);
    const report = commit([snap], [{ resolved: snap.resolved, next: undefined }], options());
    expect(existsSync(path)).toBe(false);
    expect(report.removed).toEqual([path]);
  });

  it("writes through a symlink instead of replacing it", () => {
    const real = write("real.ts", "old\n");
    const link = join(root, "link.ts");
    symlinkSync(real, link);
    const snap = snapshot(link, root);
    expect(snap.resolved).toBe(realpathSync(real));
    const report = commit([snap], [{ resolved: snap.resolved, next: "new\n" }], options());
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, "utf8")).toBe("new\n");
    expect(report.warnings.join(" ")).toContain("symlink");
  });

  it("refuses a dangling symlink and names the remedy", () => {
    const link = join(root, "dangling.ts");
    symlinkSync(join(root, "nowhere.ts"), link);
    expect(() => snapshot(link, root)).toThrowError(/does not exist - create the target first/);
    expect(() => snapshot(link, root)).toThrowError(
      expect.objectContaining({ code: "dangling-symlink" }),
    );
  });

  it("refuses a path that is not a regular file", () => {
    mkdirSync(join(root, "adir"));
    expect(() => snapshot(join(root, "adir"), root)).toThrowError(/not a regular file/);
  });

  it("warns that a hard-linked file loses its other names", () => {
    const path = write("linked.ts", "old\n");
    linkSync(path, join(root, "other.ts"));
    const snap = snapshot(path, root);
    const report = commit([snap], [{ resolved: snap.resolved, next: "new\n" }], options());
    expect(report.warnings.join(" ")).toContain("hard links");
  });

  it("refuses to write when the file changed under it, and writes nothing", () => {
    const path = write("busy.ts", "old\n");
    const snap = snapshot(path, root);
    writeFileSync(path, "somebody else\n");
    expect(() =>
      commit([snap], [{ resolved: snap.resolved, next: "mine\n" }], options()),
    ).toThrowError(/changed on disk/);
    expect(readFileSync(path, "utf8")).toBe("somebody else\n");
  });

  it("refuses an absent target replaced by a dangling symlink", () => {
    const path = join(root, "new.ts");
    const snap = snapshot(path, root);
    symlinkSync(join(root, "outside.ts"), path);

    expect(() =>
      commit([snap], [{ resolved: snap.resolved, next: "mine\n" }], options()),
    ).toThrowError(expect.objectContaining({ code: "concurrent-modification" }));
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(existsSync(join(root, "outside.ts"))).toBe(false);
  });

  it("refuses an existing target replaced by a symlink with identical bytes", () => {
    const path = write("safe.ts", "old\n");
    const elsewhere = write("elsewhere.ts", "old\n");
    const snap = snapshot(path, root);
    unlinkSync(path);
    symlinkSync(elsewhere, path);

    expect(() =>
      commit([snap], [{ resolved: snap.resolved, next: "mine\n" }], options()),
    ).toThrowError(expect.objectContaining({ code: "concurrent-modification" }));
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(elsewhere, "utf8")).toBe("old\n");
  });

  it("refuses an existing target replaced by an identical regular file", () => {
    const path = write("safe.ts", "old\n");
    const snap = snapshot(path, root);
    unlinkSync(path);
    writeFileSync(path, "old\n");

    expect(() =>
      commit([snap], [{ resolved: snap.resolved, next: "mine\n" }], options()),
    ).toThrowError(expect.objectContaining({ code: "concurrent-modification" }));
    expect(readFileSync(path, "utf8")).toBe("old\n");
  });

  it("refuses metadata changes even when file bytes are unchanged", () => {
    const path = write("safe.ts", "old\n");
    chmodSync(path, 0o600);
    const snap = snapshot(path, root);
    chmodSync(path, 0o640);

    expect(() =>
      commit([snap], [{ resolved: snap.resolved, next: "mine\n" }], options()),
    ).toThrowError(expect.objectContaining({ code: "concurrent-modification" }));
    expect(readFileSync(path, "utf8")).toBe("old\n");
    expect(statSync(path).mode & 0o777).toBe(0o640);
  });

  it("refuses duplicate transaction targets before staging either change", () => {
    const path = write("once.ts", "original\n");
    const snap = snapshot(path, root);
    const changes: Change[] = [
      { resolved: snap.resolved, next: "first\n" },
      { resolved: snap.resolved, next: "second\n" },
    ];

    expect(() => commit([snap], changes, options())).toThrowError(
      expect.objectContaining({ code: "invalid-transaction" }),
    );
    expect(readFileSync(path, "utf8")).toBe("original\n");
    expect(readdirSync(root).filter(isStagedLeftover)).toEqual([]);
  });

  it("refuses duplicate snapshots before staging a change", () => {
    const path = write("once.ts", "original\n");
    const snap = snapshot(path, root);

    expect(() =>
      commit([snap, snap], [{ resolved: snap.resolved, next: "edited\n" }], options()),
    ).toThrowError(expect.objectContaining({ code: "invalid-transaction" }));
    expect(readFileSync(path, "utf8")).toBe("original\n");
    expect(readdirSync(root).filter(isStagedLeftover)).toEqual([]);
  });

  it("refuses an unsnapshotted target before staging a change", () => {
    const path = write("once.ts", "original\n");
    const snap = snapshot(path, root);
    const other = join(root, "other.ts");

    expect(() => commit([snap], [{ resolved: other, next: "new\n" }], options())).toThrowError(
      expect.objectContaining({ code: "invalid-transaction" }),
    );
    expect(readFileSync(path, "utf8")).toBe("original\n");
    expect(existsSync(other)).toBe(false);
    expect(readdirSync(root).filter(isStagedLeftover)).toEqual([]);
  });

  it("rolls every earlier file back when file three of five fails", () => {
    const snaps: Snapshot[] = [];
    for (let i = 1; i <= 5; i += 1) {
      write(`f${i}.ts`, `original ${i}\n`);
      snaps.push(snapshot(join(root, `f${i}.ts`), root));
    }
    const changes: Change[] = snaps.map((snap, i) => ({
      resolved: snap.resolved,
      next: `edited ${i + 1}\n`,
    }));
    const failing = failRenameOnce(snaps[2]?.resolved ?? "");

    expect(() => commit(snaps, changes, options(failing.fs))).toThrowError(/failed partway/);
    for (let i = 1; i <= 5; i += 1) {
      expect(readFileSync(join(root, `f${i}.ts`), "utf8")).toBe(`original ${i}\n`);
    }
    expect(existsSync(recoveryDir)).toBe(false);
  });

  it("rolls a newly created file back by removing it", () => {
    const existing = write("kept.ts", "original\n");
    const snaps = [snapshot(existing, root), snapshot(join(root, "born.ts"), root)];
    const changes: Change[] = [
      { resolved: snaps[0]?.resolved ?? "", next: "edited\n" },
      { resolved: snaps[1]?.resolved ?? "", next: "new\n" },
    ];
    const failing = failRenameOnce(snaps[1]?.resolved ?? "");

    expect(() => commit(snaps, changes, options(failing.fs))).toThrowError(/failed partway/);
    expect(readFileSync(existing, "utf8")).toBe("original\n");
    expect(existsSync(join(root, "born.ts"))).toBe(false);
  });

  it("removes directories created only for a new file when commit rolls it back", () => {
    const nested = join(root, "generated", "born.ts");
    const later = write("later.ts", "original\n");
    const snaps = [snapshot(nested, root), snapshot(later, root)];
    const changes: Change[] = [
      { resolved: snaps[0]?.resolved ?? "", next: "new\n" },
      { resolved: snaps[1]?.resolved ?? "", next: "edited\n" },
    ];
    const failing = failRenameOnce(snaps[1]?.resolved ?? "");

    expect(() => commit(snaps, changes, options(failing.fs))).toThrowError(/failed partway/);
    expect(existsSync(nested)).toBe(false);
    expect(existsSync(join(root, "generated"))).toBe(false);
  });

  it("does not create directories when a later target cannot be inspected", () => {
    const nested = join(root, "generated", "born.ts");
    const blocker = write("blocker", "not a directory\n");
    const first = snapshot(nested, root);

    expect(() => snapshot(join(blocker, "later.ts"), root)).toThrowError(
      expect.objectContaining({ code: "unreadable" }),
    );
    expect(existsSync(first.resolved)).toBe(false);
    expect(existsSync(nested)).toBe(false);
    expect(existsSync(join(root, "generated"))).toBe(false);
  });

  it("names every stranded file and its recovery copy when rollback also fails", () => {
    const a = write("a.ts", "original a\n");
    const b = write("b.ts", "original b\n");
    const snaps = [snapshot(a, root), snapshot(b, root)];
    const changes: Change[] = snaps.map((snap) => ({ resolved: snap.resolved, next: "edited\n" }));
    // a commits, b's rename fails, and a's rollback fails too - the one path
    // where the transaction cannot put the tree back on its own.
    let renames = 0;
    const fs: TxFs = {
      rename: (from, to) => {
        renames += 1;
        if (renames === 1) renameSync(from, to);
        else throw new Error("EIO");
      },
      unlink: (path) => unlinkSync(path),
    };

    let caught: EditTransactionError | undefined;
    try {
      commit(snaps, changes, options(fs));
    } catch (error) {
      caught = error as EditTransactionError;
    }
    expect(caught?.code).toBe("rollback-failed");
    expect(caught?.stranded).toHaveLength(1);
    const stranded = caught?.stranded[0];
    expect(stranded?.path).toBe(snaps[0]?.resolved);
    expect(readFileSync(stranded?.recovery ?? "", "utf8")).toBe("original a\n");
    expect(readdirSync(root).filter(isStagedLeftover)).toEqual([]);
  });

  it("does not overwrite another writer while rolling an earlier file back", () => {
    const a = write("a.ts", "original a\n");
    const b = write("b.ts", "original b\n");
    const snaps = [snapshot(a, root), snapshot(b, root)];
    const changes: Change[] = snaps.map((snap) => ({ resolved: snap.resolved, next: "edited\n" }));
    let renames = 0;
    const fs: TxFs = {
      rename: (from, to) => {
        renames += 1;
        if (renames === 1) {
          renameSync(from, to);
          return;
        }
        writeFileSync(a, "other writer\n");
        throw new Error("ENOSPC");
      },
      unlink: (path) => unlinkSync(path),
    };

    let caught: EditTransactionError | undefined;
    try {
      commit(snaps, changes, options(fs));
    } catch (error) {
      caught = error as EditTransactionError;
    }
    expect(caught?.code).toBe("rollback-failed");
    expect(readFileSync(a, "utf8")).toBe("other writer\n");
    const stranded = caught?.stranded[0];
    expect(readFileSync(stranded?.recovery ?? "", "utf8")).toBe("original a\n");
  });

  it("does not replace a dangling symlink another writer adds after a delete", () => {
    const a = write("a.ts", "original a\n");
    const b = write("b.ts", "original b\n");
    const outside = join(root, "outside.ts");
    const snaps = [snapshot(a, root), snapshot(b, root)];
    const changes: Change[] = [
      { resolved: snaps[0]?.resolved ?? "", next: undefined },
      { resolved: snaps[1]?.resolved ?? "", next: "edited b\n" },
    ];
    const fs: TxFs = {
      rename: (_from, to) => {
        if (to === snaps[1]?.resolved) {
          symlinkSync(outside, a);
          throw new Error("ENOSPC");
        }
        throw new Error(`unexpected rename to ${to}`);
      },
      unlink: (path) => unlinkSync(path),
    };

    let caught: EditTransactionError | undefined;
    try {
      commit(snaps, changes, options(fs));
    } catch (error) {
      caught = error as EditTransactionError;
    }
    expect(caught?.code).toBe("rollback-failed");
    expect(lstatSync(a).isSymbolicLink()).toBe(true);
    expect(existsSync(outside)).toBe(false);
    const stranded = caught?.stranded[0];
    expect(stranded?.path).toBe(snaps[0]?.resolved);
    expect(readFileSync(stranded?.recovery ?? "", "utf8")).toBe("original a\n");
  });

  it("leaves no staging file behind on the success path", () => {
    const path = write("clean.ts", "old\n");
    const snap = snapshot(path, root);
    commit([snap], [{ resolved: snap.resolved, next: "new\n" }], options());
    expect(readdirSync(root).filter(isStagedLeftover)).toEqual([]);
  });

  it("syncs every touched directory after a successful commit", () => {
    const first = write("first.ts", "old\n");
    const nested = join(root, "nested", "second.ts");
    const snaps = [snapshot(first, root), snapshot(nested, root)];
    const synced: string[] = [];
    const fs: TxFs = {
      rename: (from, to) => renameSync(from, to),
      unlink: (path) => unlinkSync(path),
      syncDirectory: (path) => synced.push(path),
    };

    commit(
      snaps,
      snaps.map((snap) => ({ resolved: snap.resolved, next: "new\n" })),
      options(fs),
    );

    expect(synced).toEqual(snaps.map((snap) => dirname(snap.resolved)));
  });

  it("syncs restored directories after a failed commit rolls back", () => {
    const first = write("first.ts", "old first\n");
    const second = write("second.ts", "old second\n");
    const snaps = [snapshot(first, root), snapshot(second, root)];
    let renames = 0;
    const synced: string[] = [];
    const fs: TxFs = {
      rename: (from, to) => {
        renames += 1;
        if (renames === 2) throw new Error("ENOSPC");
        renameSync(from, to);
      },
      unlink: (path) => unlinkSync(path),
      syncDirectory: (path) => synced.push(path),
    };

    expect(() =>
      commit(
        snaps,
        snaps.map((snap) => ({ resolved: snap.resolved, next: "new\n" })),
        options(fs),
      ),
    ).toThrowError(expect.objectContaining({ code: "commit-failed" }));

    expect(synced).toEqual([dirname(snaps[0]?.resolved ?? "")]);
    expect(readFileSync(first, "utf8")).toBe("old first\n");
  });

  it("recognises its own staging files for a crash sweep", () => {
    expect(isStagedLeftover(".a.ts.sypi-edit-deadbeef.tmp")).toBe(true);
    expect(isStagedLeftover("a.ts")).toBe(false);
    expect(isStagedLeftover(".a.ts.other.tmp")).toBe(false);
  });
});

const FIXTURE = `${["const a = 1;", "const b = 2;", "const c = 3;", "const b = 2;", "export {};"].join("\n")}\n`;

/** An indented tree-drawing block inside a fenced code block. */
const MD_FIXTURE = `${[
  "# doc",
  "",
  "layout:",
  "",
  "```text",
  "    src/",
  "    ├── core/",
  "    │   └── card.ts",
  "    └── extensions/",
  "        └── hashline/",
  "```",
  "",
  "after",
].join("\n")}\n`;

function fileAt(path: string, text: string): FileEditContext {
  return { path, text, existed: true };
}

function absent(path: string): FileEditContext {
  return { path, text: "", existed: false };
}

function applied(result: Resolution): ResolvedChange {
  if (!result.ok) throw new Error(`expected a resolution, got a refusal: ${result.message}`);
  const change = result.changes[0];
  if (change === undefined) throw new Error("resolution carried no change");
  return change;
}

function nextText(result: Resolution): string {
  return applied(result).next ?? "";
}

function receipt(result: Resolution): string {
  const change = applied(result);
  return [change.summary, ...change.notes, ...change.warnings].join("\n");
}

function refusal(result: Resolution): string {
  if (result.ok) throw new Error("expected a refusal, got a resolution");
  return result.message;
}

/** Every refusal states what happened AND what to do about it, on its first line. */
function expectRemedy(message: string): void {
  expect(message.split("\n")[0]).toContain(" - ");
}

/** Pull the fresh anchor a receipt reports for a line, as a chained edit would. */
function hashFromReceipt(text: string, lineText: string): string {
  for (const row of text.split("\n")) {
    const match = /^([0-9a-f]{8})  L\d+  (.*)$/.exec(row);
    if (match !== null && match[2] === lineText) return match[1] ?? "";
  }
  throw new Error(`receipt carries no anchor for "${lineText}":\n${text}`);
}

describe("anchor kind", () => {
  const file = (): FileEditContext => fileAt("fixture.ts", FIXTURE);

  it("replaces one line addressed by its anchor hash", () => {
    const result = resolveTextEdit(
      {
        kind: "anchor",
        path: "fixture.ts",
        anchor: lineHash("const a = 1;"),
        text: "const a = 42;",
      },
      file(),
    );
    expect(nextText(result)).toBe(FIXTURE.replace("const a = 1;", "const a = 42;"));
    expect(receipt(result)).toContain(lineHash("const a = 42;"));
  });

  it("keeps exact-match behaviour when an exact line exists", () => {
    const result = resolveTextEdit(
      { kind: "anchor", path: "fixture.ts", anchor: "const a = 1;", text: "const a = 8;" },
      file(),
    );
    expect(receipt(result)).not.toContain("whitespace relaxed");
  });

  it("auto-resolves a unique whitespace-relaxed anchor and discloses it", () => {
    const result = resolveTextEdit(
      { kind: "anchor", path: "fixture.ts", anchor: "      const a = 1;", text: "const a = 7;" },
      file(),
    );
    expect(nextText(result)).toContain("const a = 7;");
    expect(receipt(result)).toContain("matched L1 (whitespace relaxed)");
  });

  it("refuses an ambiguous whitespace-relaxed anchor and resolves nothing", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "anchor", path: "fixture.ts", anchor: "   const b = 2;", text: "x" },
        file(),
      ),
    );
    expect(message).toContain("match ignoring whitespace");
    expect(message).toContain("L2");
    expect(message).toContain("L4");
    expect(message).toContain(lineHash("const b = 2;"));
    expectRemedy(message);
  });

  it("hard-fails an ambiguous anchor with a candidate table carrying hashes", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "anchor", path: "fixture.ts", anchor: "const b = 2;", text: "x" },
        file(),
      ),
    );
    expect(message).toContain("anchor matches 2 lines");
    expect(message).toContain("pass occurrence 1-2");
    expect(message).toContain("L2");
    expect(message).toContain("L4");
    expect(message).toContain(lineHash("const b = 2;"));
  });

  it("resolves occurrence deterministically top to bottom", () => {
    const result = resolveTextEdit(
      {
        kind: "anchor",
        path: "fixture.ts",
        anchor: "const b = 2;",
        text: "const b = 20;",
        occurrence: 1,
      },
      file(),
    );
    expect(nextText(result).split("\n")[1]).toBe("const b = 20;");
    expect(nextText(result).split("\n")[3]).toBe("const b = 2;");
  });

  it("names the range that exists when occurrence is out of range", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "anchor", path: "fixture.ts", anchor: "const b = 2;", text: "x", occurrence: 9 },
        file(),
      ),
    );
    expect(message).toContain("occurrence 9 is out of range");
    expectRemedy(message);
  });

  it("returns nearest candidates on a stale text anchor", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "anchor", path: "fixture.ts", anchor: "const a = 999;", text: "x" },
        file(),
      ),
    );
    expect(message).toContain("nearest candidates");
    expect(message).toContain("const a = 1;");
  });

  it("tells the caller to re-read on a stale hash anchor", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "anchor", path: "fixture.ts", anchor: "deadbeef", text: "x" },
        file(),
      ),
    );
    expect(message).toContain("re-read the file");
    expectRemedy(message);
  });

  it("rejects a multi-line anchor with the range remedy", () => {
    const message = refusal(
      resolveTextEdit(
        {
          kind: "anchor",
          path: "fixture.ts",
          anchor: "const a = 1;\nconst b = 2;",
          text: "x",
        },
        file(),
      ),
    );
    expect(message).toContain("anchors address one line");
    expect(message).toContain("endAnchor");
  });

  it("returns fresh anchors either side of the change", () => {
    const text = receipt(
      resolveTextEdit(
        { kind: "anchor", path: "fixture.ts", anchor: "const c = 3;", text: "const c = 30;" },
        file(),
      ),
    );
    expect(hashFromReceipt(text, "const a = 1;")).toBe(lineHash("const a = 1;"));
    expect(hashFromReceipt(text, "const c = 30;")).toBe(lineHash("const c = 30;"));
    expect(hashFromReceipt(text, "export {};")).toBe(lineHash("export {};"));
  });

  it("chains a second edit using only anchors from the first receipt", () => {
    const rows = Array.from({ length: 14 }, (_, i) => `line ${String(i + 1).padStart(2, "0")}`);
    const first = resolveTextEdit(
      { kind: "anchor", path: "chained.ts", anchor: "line 03", text: "line 03 edited" },
      fileAt("chained.ts", `${rows.join("\n")}\n`),
    );
    const anchor = hashFromReceipt(receipt(first), "line 08");
    const second = resolveTextEdit(
      { kind: "anchor", path: "chained.ts", anchor, text: "line 08 edited" },
      fileAt("chained.ts", nextText(first)),
    );
    const lines = nextText(second).split("\n");
    expect(lines[2]).toBe("line 03 edited");
    expect(lines[7]).toBe("line 08 edited");
  });

  it("caps the post-edit context on a large edit", () => {
    const text = receipt(
      resolveTextEdit(
        {
          kind: "anchor",
          path: "fixture.ts",
          anchor: "const a = 1;",
          text: Array.from({ length: 200 }, (_, i) => `const x${i} = ${i};`).join("\n"),
        },
        file(),
      ),
    );
    expect(text.split("\n").length).toBeLessThanOrEqual(45);
    expect(text).toContain("more line(s)");
    expect(text).toContain("re-read the file");
  });

  it("warns with a signed delta when an edit unbalances a balanced file, and still resolves", () => {
    const result = resolveTextEdit(
      { kind: "anchor", path: "fixture.ts", anchor: "const a = 1;", text: "}}" },
      file(),
    );
    expect(nextText(result).split("\n")[0]).toBe("}}");
    expect(applied(result).warnings.join("\n")).toContain("+2 close }");
    expect(applied(result).warnings.join("\n")).toContain("verify structure");
  });

  it("stays silent on a balanced edit", () => {
    const result = resolveTextEdit(
      { kind: "anchor", path: "fixture.ts", anchor: "const a = 1;", text: "const a = 100;" },
      file(),
    );
    expect(applied(result).warnings).toEqual([]);
  });
});

describe("range kind", () => {
  const file = (): FileEditContext => fileAt("fixture.ts", FIXTURE);
  const md = (): FileEditContext => fileAt("fixture.md", MD_FIXTURE);

  it("replaces the full inclusive span and names both resolved anchors", () => {
    const result = resolveTextEdit(
      {
        kind: "range",
        path: "fixture.ts",
        anchor: "const a = 1;",
        endAnchor: "const c = 3;",
        text: "A\nB",
      },
      file(),
    );
    expect(nextText(result)).toBe(["A", "B", "const b = 2;", "export {};", ""].join("\n"));
    expect(receipt(result)).toContain("replaced L1-L3");
    expect(receipt(result)).toContain(`anchor ${lineHash("const a = 1;")}`);
    expect(receipt(result)).toContain(`endAnchor ${lineHash("const c = 3;")}`);
  });

  it("binds endAnchor to the nearest match at or after the start anchor", () => {
    const result = resolveTextEdit(
      {
        kind: "range",
        path: "fixture.ts",
        anchor: "const c = 3;",
        endAnchor: "const b = 2;",
        text: "merged",
      },
      file(),
    );
    expect(nextText(result)).toBe(
      ["const a = 1;", "const b = 2;", "merged", "export {};", ""].join("\n"),
    );
  });

  it("resolves nothing when the end anchor has no match at or after the start", () => {
    const message = refusal(
      resolveTextEdit(
        {
          kind: "range",
          path: "fixture.ts",
          anchor: "const c = 3;",
          endAnchor: "const a = 1;",
          text: "x",
        },
        file(),
      ),
    );
    expect(message).toContain("end anchor not found at or after");
    expectRemedy(message);
  });

  it("rejects a multi-line endAnchor", () => {
    const message = refusal(
      resolveTextEdit(
        {
          kind: "range",
          path: "fixture.ts",
          anchor: "const a = 1;",
          endAnchor: "const b = 2;\nconst c = 3;",
          text: "x",
        },
        file(),
      ),
    );
    expect(message).toContain("anchors address one line");
  });

  it("replaces the full range on a relaxed md tree block without duplicating it", () => {
    const result = resolveTextEdit(
      {
        kind: "range",
        path: "fixture.md",
        anchor: "src/",
        endAnchor: "└── hashline/",
        text: ["    src/", "    └── flat.ts"].join("\n"),
      },
      md(),
    );
    const content = nextText(result);
    expect(content).toBe(
      [
        "# doc",
        "",
        "layout:",
        "",
        "```text",
        "    src/",
        "    └── flat.ts",
        "```",
        "",
        "after",
        "",
      ].join("\n"),
    );
    expect(content).not.toContain("core/");
    expect(content.split("src/").length - 1).toBe(1);
    expect(content.split("```").length - 1).toBe(2);
    expect(receipt(result)).toContain("replaced L6-L10");
    expect(receipt(result)).toContain("matched L6-L10 (whitespace relaxed)");
  });

  it("fails closed when a relaxed range would split a code fence", () => {
    const message = refusal(
      resolveTextEdit(
        {
          kind: "range",
          path: "fixture.md",
          anchor: "└── hashline/",
          endAnchor: "after",
          text: "x",
        },
        md(),
      ),
    );
    expect(message).toContain("would split the code fence at L11");
    expect(message).toContain("pass an anchor hash");
    expect(message).toContain(lineHash("```"));
  });

  it("refuses a relaxed range that ends on the closing fence", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "range", path: "fixture.md", anchor: "src/", endAnchor: "```", text: "    src/" },
        md(),
      ),
    );
    expect(message).toContain("would split the code fence at L11");
  });
});

describe("insert kind", () => {
  it("inserts after an anchor, at @start and at @end", () => {
    const afterAnchor = resolveTextEdit(
      { kind: "insert", path: "fixture.ts", anchor: "const a = 1;", text: "const a2 = 1.5;" },
      fileAt("fixture.ts", FIXTURE),
    );
    const atStart = resolveTextEdit(
      { kind: "insert", path: "fixture.ts", anchor: "@start", text: "// top" },
      fileAt("fixture.ts", nextText(afterAnchor)),
    );
    const atEnd = resolveTextEdit(
      { kind: "insert", path: "fixture.ts", anchor: "@end", text: "// bottom" },
      fileAt("fixture.ts", nextText(atStart)),
    );
    const lines = nextText(atEnd).split("\n");
    expect(lines[0]).toBe("// top");
    expect(lines[2]).toBe("const a2 = 1.5;");
    expect(lines.at(-2)).toBe("// bottom");
    expect(receipt(atStart)).toContain("at the start of the file");
    expect(receipt(atEnd)).toContain("at the end of the file");
  });

  it("inserts into an empty file without leaving a phantom blank line", () => {
    const result = resolveTextEdit(
      { kind: "insert", path: "empty.ts", anchor: "@end", text: "first" },
      fileAt("empty.ts", ""),
    );
    expect(nextText(result)).toBe("first");
  });
});

describe("delete kind", () => {
  it("deletes the anchor line alone when no endAnchor is given", () => {
    const result = resolveTextEdit(
      { kind: "delete", path: "fixture.ts", anchor: "const b = 2;", occurrence: 2 },
      fileAt("fixture.ts", FIXTURE),
    );
    expect(nextText(result)).toBe(
      ["const a = 1;", "const b = 2;", "const c = 3;", "export {};", ""].join("\n"),
    );
  });

  it("deletes an inclusive span", () => {
    const result = resolveTextEdit(
      { kind: "delete", path: "fixture.ts", anchor: "const a = 1;", endAnchor: "const c = 3;" },
      fileAt("fixture.ts", FIXTURE),
    );
    expect(nextText(result)).toBe(["const b = 2;", "export {};", ""].join("\n"));
  });

  it("warns when a markdown delete leaves a fence unmatched", () => {
    const result = resolveTextEdit(
      { kind: "delete", path: "fixture.md", anchor: "```" },
      fileAt("fixture.md", MD_FIXTURE),
    );
    const warnings = applied(result).warnings.join("\n");
    expect(warnings).toContain("code fence unmatched after edit");
    expect(warnings).toContain("L5: ```text");
    expect(warnings).toContain("restore the fence");
  });

  it("says nothing about fences on a file that is not markdown", () => {
    const result = resolveTextEdit(
      { kind: "anchor", path: "fixture.ts", anchor: "const a = 1;", text: "const md = '```';" },
      fileAt("fixture.ts", FIXTURE),
    );
    expect(applied(result).warnings.join("\n")).not.toContain("code fence");
  });
});

describe("whole-file kinds", () => {
  it("creates an absent file and ends it with a newline", () => {
    const result = resolveTextEdit(
      { kind: "create", path: "new.ts", content: "export const x = 1;" },
      absent("new.ts"),
    );
    expect(nextText(result)).toBe("export const x = 1;\n");
    expect(receipt(result)).toContain("created new.ts");
  });

  it("auto-selects create for a rewrite of an absent file and discloses the reroute", () => {
    const result = resolveTextEdit(
      { kind: "rewrite", path: "new.ts", content: "export const x = 1;\n" },
      absent("new.ts"),
    );
    expect(nextText(result)).toBe("export const x = 1;\n");
    expect(applied(result).notes.join("\n")).toContain("did not exist - written as a new file");
  });

  it("refuses create over an existing file and names both alternatives", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "create", path: "fixture.ts", content: "x" },
        fileAt("fixture.ts", FIXTURE),
      ),
    );
    expect(message).toContain("kind:rewrite");
    expect(message).toContain("kind:anchor/range");
  });

  it("replaces a whole file that is genuinely being replaced", () => {
    const result = resolveTextEdit(
      { kind: "rewrite", path: "fixture.ts", content: "export const only = 1;" },
      fileAt("fixture.ts", FIXTURE),
    );
    expect(nextText(result)).toBe("export const only = 1;\n");
    expect(receipt(result)).toContain("rewrote fixture.ts");
  });

  it("refuses a rewrite that resends a large file to change a few lines", () => {
    const rows = Array.from({ length: 60 }, (_, i) => `const v${i} = ${i};`);
    const changed = [...rows];
    changed[10] = "const v10 = 999;";
    const message = refusal(
      resolveTextEdit(
        { kind: "rewrite", path: "big.ts", content: changed.join("\n") },
        fileAt("big.ts", `${rows.join("\n")}\n`),
      ),
    );
    expect(message).toContain("resends 60 lines to change 1 of them");
    expect(message).toContain("kind:anchor");
    expect(message).toContain("kind:range");
  });

  it("refuses a rewrite that changes nothing", () => {
    const message = refusal(
      resolveTextEdit(
        { kind: "rewrite", path: "fixture.ts", content: FIXTURE },
        fileAt("fixture.ts", FIXTURE),
      ),
    );
    expect(message).toContain("already has this content");
    expectRemedy(message);
  });

  it("refuses a whole-file kind whose expectSha no longer matches", () => {
    const stale = contentSha("something else");
    for (const edit of [
      { kind: "rewrite", path: "fixture.ts", content: "x", expectSha: stale },
      { kind: "deleteFile", path: "fixture.ts", expectSha: stale },
    ] as const satisfies readonly TextEdit[]) {
      const message = refusal(resolveTextEdit(edit, fileAt("fixture.ts", FIXTURE)));
      expect(message).toContain("no longer matches sha");
      expectRemedy(message);
    }
  });

  it("accepts a whole-file kind whose expectSha still matches", () => {
    const result = resolveTextEdit(
      { kind: "deleteFile", path: "fixture.ts", expectSha: contentSha(FIXTURE) },
      fileAt("fixture.ts", FIXTURE),
    );
    expect(applied(result).next).toBeUndefined();
    expect(receipt(result)).toContain("removed fixture.ts");
  });
});

describe("the routing dead end", () => {
  const fragments = [
    { kind: "anchor", path: "gone.ts", anchor: "a", text: "x" },
    { kind: "range", path: "gone.ts", anchor: "a", endAnchor: "b", text: "x" },
    { kind: "insert", path: "gone.ts", anchor: "@end", text: "x" },
    { kind: "delete", path: "gone.ts", anchor: "a" },
  ] as const satisfies readonly TextEdit[];

  // The two former dead ends: an edit tool that could not create a file, and a
  // patch tool that deferred to it. Neither error named a path that worked.
  it("never dead-ends a missing file: it is created, or the refusal names create", () => {
    for (const edit of fragments) {
      const message = refusal(resolveTextEdit(edit, absent("gone.ts")));
      expect(message).toContain("kind:create");
      expectRemedy(message);
    }
    expect(
      nextText(
        resolveTextEdit({ kind: "rewrite", path: "gone.ts", content: "made" }, absent("gone.ts")),
      ),
    ).toBe("made\n");
    expect(
      applied(
        resolveTextEdit({ kind: "create", path: "gone.ts", content: "made" }, absent("gone.ts")),
      ).next,
    ).toBe("made\n");
  });

  it("never says a file cannot be read without naming the kind that can write it", () => {
    for (const edit of fragments) {
      const message = refusal(resolveTextEdit(edit, absent("gone.ts")));
      expect(message).not.toMatch(/cannot read/);
      expect(message).toContain("gone.ts");
    }
  });
});

/** A TxFs that fails the rename onto `target` once, then behaves normally. */
function failRenameOnce(target: string): { fs: TxFs } {
  let fired = false;
  return {
    fs: {
      rename: (from, to) => {
        if (to === target && !fired) {
          fired = true;
          throw new Error("ENOSPC");
        }
        renameSync(from, to);
      },
      unlink: (path) => unlinkSync(path),
    },
  };
}

const AST_OK_VERSION: AstRunResult = { stdout: "ast-grep 0.45.0\n", stderr: "", code: 0 };
const AST_MISSING: AstRunResult = { stdout: "", stderr: "command not found", code: 127 };
const AST_SILENT: AstRunResult = { stdout: "", stderr: "", code: 0 };

interface AstScript {
  version?: AstRunResult;
  legacy?: AstRunResult;
  probe?: AstRunResult;
  rewrite?: AstRunResult;
  files?: Record<string, string>;
  exists?: boolean;
}

interface AstCall {
  binary: string;
  args: string[];
}

/** Canned parser output: the resolver is driven with no binary installed. */
function astDeps(script: AstScript): { deps: AstDeps; calls: AstCall[] } {
  const calls: AstCall[] = [];
  const files = script.files ?? {};
  const deps: AstDeps = {
    run: (binary, args) => {
      calls.push({ binary, args: [...args] });
      if (args[0] === "--version") {
        return Promise.resolve(
          binary === AST_PARSER_BINARY
            ? (script.version ?? AST_OK_VERSION)
            : (script.legacy ?? AST_MISSING),
        );
      }
      if (args[0] === "scan") return Promise.resolve(script.probe ?? AST_SILENT);
      return Promise.resolve(script.rewrite ?? AST_SILENT);
    },
    readFile: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT: ${path}`);
      return text;
    },
    exists: () => script.exists ?? true,
  };
  return { deps, calls };
}

/** One `--json=stream` match line, with byte offsets measured off the fixture. */
function matchJson(
  file: string,
  source: string,
  needle: string,
  replacement: string | undefined,
  occurrence = 1,
): string {
  let index = -1;
  for (let n = 0; n < occurrence; n += 1) index = source.indexOf(needle, index + 1);
  if (index < 0) throw new Error(`fixture has no "${needle}"`);
  const before = source.slice(0, index);
  const byteStart = Buffer.byteLength(before, "utf8");
  return JSON.stringify({
    text: needle,
    file,
    ...(replacement !== undefined ? { replacement } : {}),
    range: {
      byteOffset: { start: byteStart, end: byteStart + Buffer.byteLength(needle, "utf8") },
      start: { line: before.split("\n").length - 1, column: 0 },
      end: { line: before.split("\n").length - 1, column: needle.length },
    },
  });
}

const AST_EDIT = {
  kind: "ast",
  path: "src",
  lang: "ts",
  pattern: "console.log($A)",
  rewrite: "log($A)",
} as const;

describe("ast kind", () => {
  const SRC_A = "console.log(x);\nconst k = 1;\nconsole.log(z);\n";
  const SRC_B = "const y = 1;\nconsole.log(y);\n";

  it("previews the rewrite and never passes the flag that writes to disk", () => {
    const args = buildRewriteArgs({ ...AST_EDIT, globs: ["!**/*.test.ts"] });
    expect(args).not.toContain("--update-all");
    expect(args).toContain("--json=stream");
    expect(args[args.indexOf("--rewrite") + 1]).toBe("log($A)");
    expect(args[args.indexOf("--lang") + 1]).toBe("ts");
    expect(args[args.indexOf("--globs") + 1]).toBe("!**/*.test.ts");
    expect(args.at(-1)).toBe("src");
  });

  it("probes for parse errors with the inline ERROR rule", () => {
    const args = buildProbeArgs(AST_EDIT);
    expect(args[0]).toBe("scan");
    expect(args[args.indexOf("--inline-rules") + 1]).toBe(parseProbeRule("ts"));
  });

  it("parses stream and array output, keeping byte offsets", () => {
    const line = matchJson("src/a.ts", SRC_A, "console.log(x)", "log(x)");
    const stream = parseAstMatches(`progress noise\n${line}\n`);
    expect(stream).toHaveLength(1);
    expect(stream[0]).toMatchObject({ file: "src/a.ts", line: 1, byteStart: 0, byteEnd: 14 });
    expect(parseAstMatches(JSON.stringify([JSON.parse(line)]))).toHaveLength(1);
    expect(parseAstMatches("")).toEqual([]);
  });

  it("applies replacements in memory across every matched file", async () => {
    const { deps, calls } = astDeps({
      files: { "src/a.ts": SRC_A, "src/b.ts": SRC_B },
      rewrite: {
        stdout: [
          matchJson("src/a.ts", SRC_A, "console.log(x)", "log(x)"),
          matchJson("src/a.ts", SRC_A, "console.log(z)", "log(z)"),
          matchJson("src/b.ts", SRC_B, "console.log(y)", "log(y)"),
        ].join("\n"),
        stderr: "",
        code: 0,
      },
    });
    const result = await resolveAstEdit(AST_EDIT, deps);
    if (!result.ok) throw new Error(result.message);
    expect(result.changes).toHaveLength(2);
    expect(result.changes[0]?.next).toBe("log(x);\nconst k = 1;\nlog(z);\n");
    expect(result.changes[1]?.next).toBe("const y = 1;\nlog(y);\n");
    expect(result.changes[0]?.summary).toContain("2 match(es)");
    expect(calls.every((call) => !call.args.includes("--update-all"))).toBe(true);
  });

  it("splices on byte offsets, not character indexes", async () => {
    const source = "const é = 1;\nconsole.log(é);\n";
    const { deps } = astDeps({
      files: { "src/u.ts": source },
      rewrite: {
        stdout: matchJson("src/u.ts", source, "console.log(é)", "log(é)"),
        stderr: "",
        code: 0,
      },
    });
    const result = await resolveAstEdit(AST_EDIT, deps);
    if (!result.ok) throw new Error(result.message);
    expect(result.changes[0]?.next).toBe("const é = 1;\nlog(é);\n");
  });

  it("refuses when the parser is not installed, naming the install and the text kind", async () => {
    const { deps } = astDeps({ version: AST_MISSING, legacy: AST_MISSING });
    const result = await resolveAstEdit(AST_EDIT, deps);
    expect(refusal(result)).toContain("not installed");
    expect(refusal(result)).toContain("kind:range");
  });

  it("falls back to the deprecated alias and says so on the receipt", async () => {
    const { deps } = astDeps({
      version: AST_MISSING,
      legacy: AST_OK_VERSION,
      files: { "src/b.ts": SRC_B },
      rewrite: {
        stdout: matchJson("src/b.ts", SRC_B, "console.log(y)", "log(y)"),
        stderr: "",
        code: 0,
      },
    });
    const result = await resolveAstEdit(AST_EDIT, deps);
    if (!result.ok) throw new Error(result.message);
    expect(result.changes[0]?.notes.join("\n")).toContain("deprecated");
  });

  it("refuses a parser older than the pin", async () => {
    const { deps } = astDeps({ version: { stdout: "ast-grep 0.30.0", stderr: "", code: 0 } });
    const message = refusal(await resolveAstEdit(AST_EDIT, deps));
    expect(message).toContain("older than the supported");
    expect(message).toContain("kind:range");
  });

  it("refuses a target holding syntax errors rather than editing it as text", async () => {
    const broken = "function f( {\n";
    const { deps, calls } = astDeps({
      files: { "src/broken.ts": broken },
      probe: {
        stdout: matchJson("src/broken.ts", broken, "function f( {", undefined),
        stderr: "",
        code: 0,
      },
    });
    const message = refusal(await resolveAstEdit(AST_EDIT, deps));
    expect(message).toContain("src/broken.ts");
    expect(message).toContain("refuses");
    expect(message).toContain("kind:range");
    // the rewrite never ran: the probe aborted the call before it
    expect(calls.some((call) => call.args.includes("--rewrite"))).toBe(false);
  });

  it("refuses a pattern that does not parse, and never retries it as a text search", async () => {
    const { deps, calls } = astDeps({
      rewrite: { stdout: "", stderr: "invalid pattern: unexpected token", code: 2 },
    });
    const message = refusal(await resolveAstEdit(AST_EDIT, deps));
    expect(message).toContain("does not parse");
    expect(message).toContain("console.log($A)");
    expect(calls.filter((call) => call.args.includes("--rewrite"))).toHaveLength(1);
  });

  it("surfaces a parser failure that is not about the pattern", async () => {
    const { deps } = astDeps({ rewrite: { stdout: "", stderr: "permission denied", code: 3 } });
    const message = refusal(await resolveAstEdit(AST_EDIT, deps));
    expect(message).toContain("exited 3");
    expect(message).toContain("permission denied");
    expectRemedy(message);
  });

  it("refuses when the pattern matched nothing", async () => {
    const { deps } = astDeps({});
    const message = refusal(await resolveAstEdit(AST_EDIT, deps));
    expect(message).toContain("matched nothing");
    expectRemedy(message);
  });

  it("refuses overlapping rewrites rather than corrupting the file", async () => {
    const source = "console.log(console.log(x));\n";
    const outer = matchJson("src/o.ts", source, "console.log(console.log(x))", "log(inner)");
    const inner = matchJson("src/o.ts", source, "console.log(x)", "log(x)");
    const { deps } = astDeps({
      files: { "src/o.ts": source },
      rewrite: { stdout: [outer, inner].join("\n"), stderr: "", code: 0 },
    });
    const message = refusal(await resolveAstEdit(AST_EDIT, deps));
    expect(message).toContain("overlapping rewrites");
    expectRemedy(message);
  });

  it("names create when the path does not exist", async () => {
    const { deps } = astDeps({ exists: false });
    const message = refusal(await resolveAstEdit(AST_EDIT, deps));
    expect(message).toContain("kind:create");
    expectRemedy(message);
  });
});

describe("edit batch", () => {
  let root: string;
  let deps: ApplyDeps;

  const write = (name: string, text: string): string => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };

  const read = (name: string): string => readFileSync(join(root, name), "utf8");

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sypi-batch-"));
    deps = { cwd: root, recoveryDir: join(root, "recovery") };
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("edits three files in one call", async () => {
    for (const name of ["a.ts", "b.ts", "c.ts"]) write(name, `const port = 8080;\n`);
    const result = await applyEdits(
      ["a.ts", "b.ts", "c.ts"].map((path) => ({
        kind: "anchor" as const,
        path,
        anchor: "const port = 8080;",
        text: "const port = 9090;",
      })),
      deps,
    );
    expect(result.ok).toBe(true);
    for (const name of ["a.ts", "b.ts", "c.ts"]) expect(read(name)).toBe("const port = 9090;\n");
  });

  it("chains two edits to one file against the text the first produced", async () => {
    write("chain.ts", "const a = 1;\nconst b = 2;\n");
    const result = await applyEdits(
      [
        { kind: "anchor", path: "chain.ts", anchor: "const a = 1;", text: "const a = 10;" },
        { kind: "insert", path: "chain.ts", anchor: "const a = 10;", text: "const mid = 5;" },
      ],
      deps,
    );
    expect(result.ok).toBe(true);
    expect(read("chain.ts")).toBe("const a = 10;\nconst mid = 5;\nconst b = 2;\n");
  });

  it("creates one file and edits another in the same call", async () => {
    write("index.ts", 'export { one } from "./one.ts";\n');
    const result = await applyEdits(
      [
        { kind: "create", path: "two.ts", content: "export const two = 2;" },
        {
          kind: "insert",
          path: "index.ts",
          anchor: "@end",
          text: 'export { two } from "./two.ts";',
        },
      ],
      deps,
    );
    expect(result.ok).toBe(true);
    expect(read("two.ts")).toBe("export const two = 2;\n");
    expect(read("index.ts")).toContain('export { two } from "./two.ts";');
  });

  it("writes nothing when one anchor in the last file fails", async () => {
    write("first.ts", "const a = 1;\n");
    write("second.ts", "const b = 2;\n");
    const result = await applyEdits(
      [
        { kind: "anchor", path: "first.ts", anchor: "const a = 1;", text: "const a = 11;" },
        { kind: "anchor", path: "second.ts", anchor: "const nope = 0;", text: "x" },
      ],
      deps,
    );
    expect(result.ok).toBe(false);
    expect(read("first.ts")).toBe("const a = 1;\n");
    expect(read("second.ts")).toBe("const b = 2;\n");
    expect(readdirSync(root).filter(isStagedLeftover)).toEqual([]);
  });

  it("names every file and anchor that failed, not just the first", async () => {
    write("one.ts", "const a = 1;\n");
    write("two.ts", "const b = 2;\n");
    const result = await applyEdits(
      [
        { kind: "anchor", path: "one.ts", anchor: "missing one", text: "x" },
        { kind: "anchor", path: "two.ts", anchor: "missing two", text: "y" },
      ],
      deps,
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.failures).toHaveLength(2);
    expect(result.message).toContain("one.ts");
    expect(result.message).toContain("missing one");
    expect(result.message).toContain("two.ts");
    expect(result.message).toContain("missing two");
    expectRemedy(result.message);
  });

  it("reports a file it cannot snapshot alongside an unresolved anchor", async () => {
    write("real.ts", "const a = 1;\n");
    symlinkSync(join(root, "nowhere.ts"), join(root, "dangling.ts"));
    const result = await applyEdits(
      [
        { kind: "anchor", path: "dangling.ts", anchor: "const a = 1;", text: "x" },
        { kind: "anchor", path: "real.ts", anchor: "not here", text: "y" },
      ],
      deps,
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.failures.map((failure) => failure.path)).toEqual(["dangling.ts", "real.ts"]);
    expect(result.message).toContain("symlink");
  });

  it("refuses a whole-file kind mixed with a line kind on one path", async () => {
    write("mixed.ts", "const a = 1;\nconst b = 2;\n");
    const result = await applyEdits(
      [
        { kind: "rewrite", path: "mixed.ts", content: "const a = 1;\nconst b = 3;\n" },
        { kind: "anchor", path: "mixed.ts", anchor: "const a = 1;", text: "const a = 9;" },
      ],
      deps,
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.message).toContain("kind:rewrite");
    expect(result.message).toContain("kind:anchor");
    expect(read("mixed.ts")).toBe("const a = 1;\nconst b = 2;\n");
  });

  it("refuses two whole-file edits addressing one path", async () => {
    write("twice.ts", "const a = 1;\n");
    const result = await applyEdits(
      [
        { kind: "rewrite", path: "twice.ts", content: "one\n" },
        { kind: "rewrite", path: "twice.ts", content: "two\n" },
      ],
      deps,
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.message).toContain("two whole-file edits");
    expect(read("twice.ts")).toBe("const a = 1;\n");
  });

  it("groups a symlink and its target as one file", async () => {
    write("target.ts", "const a = 1;\nconst b = 2;\n");
    symlinkSync(join(root, "target.ts"), join(root, "alias.ts"));
    const result = await applyEdits(
      [
        { kind: "anchor", path: "target.ts", anchor: "const a = 1;", text: "const a = 10;" },
        { kind: "anchor", path: "alias.ts", anchor: "const b = 2;", text: "const b = 20;" },
      ],
      deps,
    );
    expect(result.ok).toBe(true);
    expect(read("target.ts")).toBe("const a = 10;\nconst b = 20;\n");
  });

  it("plans without touching the tree", async () => {
    write("dry.ts", "const a = 1;\n");
    const planned = await planEdits(
      [{ kind: "anchor", path: "dry.ts", anchor: "const a = 1;", text: "const a = 2;" }],
      deps,
    );
    if (!planned.ok) throw new Error("expected a plan");
    expect(planned.plan.changes[0]?.next).toBe("const a = 2;\n");
    expect(read("dry.ts")).toBe("const a = 1;\n");
  });

  it("puts every file back when a rename fails partway through the batch", async () => {
    for (const name of ["r1.ts", "r2.ts", "r3.ts"]) write(name, `const v = "${name}";\n`);
    const failing = failRenameOnce(realpathSync(join(root, "r3.ts")));
    const result = await applyEdits(
      ["r1.ts", "r2.ts", "r3.ts"].map((path) => ({
        kind: "anchor" as const,
        path,
        anchor: `const v = "${path}";`,
        text: "const v = 0;",
      })),
      { ...deps, fs: failing.fs },
    );
    expect(result.ok).toBe(false);
    for (const name of ["r1.ts", "r2.ts", "r3.ts"])
      expect(read(name)).toBe(`const v = "${name}";\n`);
  });

  it("routes an absent file to create instead of dead-ending mid-batch", async () => {
    write("kept.ts", "const a = 1;\n");
    const result = await applyEdits(
      [
        { kind: "anchor", path: "kept.ts", anchor: "const a = 1;", text: "const a = 2;" },
        { kind: "rewrite", path: "born.ts", content: "export const born = true;" },
      ],
      deps,
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.report.created).toEqual(["born.ts"]);
    expect(result.receipts.join("\n")).toContain("did not exist");
  });

  it("refuses a structural edit with no parser rather than guessing", async () => {
    write("src/a.ts", "console.log(1);\n");
    const result = await applyEdits(
      [{ kind: "ast", path: "src", lang: "ts", pattern: "console.log($A)", rewrite: "log($A)" }],
      deps,
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.message).toContain("kind:range");
  });

  it("commits a structural rewrite through the transaction", async () => {
    const source = "console.log(1);\n";
    write("src/a.ts", source);
    const match = matchJson(join(root, "src/a.ts"), source, "console.log(1)", "log(1)");
    const result = await applyEdits(
      [{ kind: "ast", path: "src", lang: "ts", pattern: "console.log($A)", rewrite: "log($A)" }],
      { ...deps, run: batchAstRunner({ rewrite: { stdout: match, stderr: "", code: 0 } }) },
    );
    if (!result.ok) throw new Error(result.message);
    expect(read("src/a.ts")).toBe("log(1);\n");
  });

  it("refuses a structural edit over a file another edit already changed", async () => {
    const source = "console.log(1);\nconst a = 1;\n";
    write("src/a.ts", source);
    const match = matchJson(join(root, "src/a.ts"), source, "console.log(1)", "log(1)");
    const result = await applyEdits(
      [
        { kind: "anchor", path: "src/a.ts", anchor: "const a = 1;", text: "const a = 2;" },
        { kind: "ast", path: "src", lang: "ts", pattern: "console.log($A)", rewrite: "log($A)" },
      ],
      { ...deps, run: batchAstRunner({ rewrite: { stdout: match, stderr: "", code: 0 } }) },
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.message).toContain("its own call");
    expect(read("src/a.ts")).toBe(source);
  });
});

/** A kind measured correct on every case it was given. */
function green(cases = 3): KindResult {
  return { cases, success: cases, exact: cases, wrongKind: 0, failedCalls: 0 };
}

function statusOf(state: Enablement, kind: string): KindStatus | undefined {
  return state.statuses.find((status) => status.kind === kind);
}

describe("edit kind enablement", () => {
  const MODEL = "test-provider/cheap-test-model";
  const COMMIT = "abc1234";
  let archive: string;

  const policy = (): ShipPolicy => ({ model: MODEL, commit: COMMIT, dir: archive });

  const record = (file: string, result: Record<string, unknown>): void => {
    writeFileSync(join(archive, file), JSON.stringify(result));
  };

  const stamped = (
    kinds: Record<string, unknown>,
    over?: Record<string, unknown>,
  ): Record<string, unknown> => ({
    run: "run-a",
    model: MODEL,
    commit: COMMIT,
    date: "2026-07-30",
    kinds,
    ...over,
  });

  beforeEach(() => {
    archive = mkdtempSync(join(tmpdir(), "sypi-edit-archive-"));
  });

  afterEach(() => {
    rmSync(archive, { recursive: true, force: true });
  });

  it("ships nothing, and says so, when nothing has been measured", () => {
    const state = enablement(policy());
    expect(state.enabled).toEqual([]);
    expect(state.statuses).toHaveLength(EDIT_KINDS.length);
    expect(state.statuses.every((status) => !status.enabled)).toBe(true);
    const lines = enablementLines(state, policy());
    expect(lines[0]).toContain("no archived benchmark result");
    expect(lines[0]).toContain(archive);
  });

  it("reads a missing archive as an empty one rather than throwing", () => {
    const absentDir = join(archive, "never-created");
    expect(readArchive(absentDir).results).toEqual([]);
    expect(readArchive(absentDir).diagnostics).toEqual([]);
  });

  it("keeps the archive out of any repository, and reads it without creating it", () => {
    const before = process.env["SYPI_CODING_AGENT_DIR"];
    const home = mkdtempSync(join(tmpdir(), "sypi-edit-home-"));
    try {
      process.env["SYPI_CODING_AGENT_DIR"] = home;
      const dir = resultsDir();
      expect(dir.startsWith(sypiHome())).toBe(true);
      expect(dir).toContain("edit");
      expect(existsSync(dir)).toBe(false);
    } finally {
      if (before === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = before;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("enables only the kinds an archived result measured green", () => {
    record(
      "run-a.json",
      stamped({
        anchor: green(),
        range: { cases: 3, success: 2, exact: 2, wrongKind: 0, failedCalls: 1 },
      }),
    );
    const state = enablement(policy());
    expect(state.enabled).toEqual(["anchor"]);
    expect(statusOf(state, "range")).toMatchObject({ enabled: false, blocked: "not-green" });
    expect(statusOf(state, "ast")).toMatchObject({ enabled: false, blocked: "unmeasured" });
    const lines = enablementLines(state, policy()).join("\n");
    expect(lines).toContain(`1 of ${EDIT_KINDS.length} kinds enabled`);
    expect(lines).toContain("ast disabled - no archived result measures this kind");
  });

  it("requires a current green record for every shipped edit kind independently", () => {
    const allGreen = Object.fromEntries(EDIT_KINDS.map((kind) => [kind, green()]));
    record("all-green.json", stamped(allGreen));

    const greenState = enablement(policy());
    expect(greenState.enabled).toEqual([...EDIT_KINDS]);

    record(
      "one-red.json",
      stamped(
        {
          insert: { cases: 2, success: 1, exact: 1, wrongKind: 0, failedCalls: 1 },
        },
        { run: "newer", date: "2026-07-31" },
      ),
    );
    const redState = enablement(policy());
    expect(statusOf(redState, "insert")).toMatchObject({ enabled: false, blocked: "not-green" });
    expect(statusOf(redState, "anchor")).toMatchObject({ enabled: true });
    expect(redState.enabled).not.toContain("insert");
  });

  it("counts a whitespace-only pass as green and a single wrong-kind pick as not", () => {
    expect(isGreen({ cases: 3, success: 3, exact: 1, wrongKind: 0, failedCalls: 0 })).toBe(true);
    expect(isGreen({ cases: 3, success: 3, exact: 3, wrongKind: 1, failedCalls: 0 })).toBe(false);
    expect(isGreen({ cases: 3, success: 2, exact: 2, wrongKind: 0, failedCalls: 0 })).toBe(false);
  });

  it("ignores a green result taken on another model", () => {
    record("other.json", stamped({ anchor: green() }, { model: "test-provider/frontier-model" }));
    const state = enablement(policy());
    expect(state.enabled).toEqual([]);
    expect(statusOf(state, "anchor")).toMatchObject({ blocked: "other-model" });
    expect(enablementLines(state, policy()).join("\n")).toContain(
      `measured on test-provider/frontier-model, not ${MODEL}`,
    );
  });

  it("disables a kind measured at another commit once a commit is pinned", () => {
    record("run-a.json", stamped({ anchor: green() }));
    expect(enablement({ model: MODEL, dir: archive, commit: COMMIT }).enabled).toEqual(["anchor"]);
    const stale = enablement({ model: MODEL, dir: archive, commit: "9999999" });
    expect(stale.enabled).toEqual([]);
    expect(statusOf(stale, "anchor")).toMatchObject({ blocked: "stale-commit" });
  });

  it("keeps the measured commit across irrelevant descendants and expires source changes", () => {
    const repo = mkdtempSync(join(tmpdir(), "sypi-edit-freshness-"));
    const git = (args: string[]): string =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    try {
      mkdirSync(join(repo, "extensions", "sypi-edit"), { recursive: true });
      writeFileSync(join(repo, "extensions", "sypi-edit", "schema.ts"), "export const v = 1;\n");
      writeFileSync(join(repo, "README.md"), "one\n");
      git(["init", "--quiet"]);
      git(["config", "user.name", "Test"]);
      git(["config", "user.email", "test@example.invalid"]);
      git(["add", "."]);
      git(["commit", "--quiet", "-m", "base"]);
      const measuredCommit = git(["rev-parse", "HEAD"]);
      record("run-a.json", stamped({ anchor: green() }, { commit: measuredCommit }));

      writeFileSync(join(repo, "README.md"), "two\n");
      git(["add", "README.md"]);
      git(["commit", "--quiet", "-m", "docs"]);
      const irrelevantCommit = git(["rev-parse", "HEAD"]);
      expect(measurementCommitApplies(measuredCommit, irrelevantCommit, repo)).toBe(true);
      const current = enablement({
        model: MODEL,
        commit: irrelevantCommit,
        cwd: repo,
        dir: archive,
      });
      expect(statusOf(current, "anchor")).toMatchObject({
        enabled: true,
        stamp: { commit: measuredCommit },
      });

      writeFileSync(join(repo, "extensions", "sypi-edit", "schema.ts"), "export const v = 2;\n");
      git(["add", "extensions/sypi-edit/schema.ts"]);
      git(["commit", "--quiet", "-m", "source"]);
      const relevantCommit = git(["rev-parse", "HEAD"]);
      expect(measurementCommitApplies(measuredCommit, relevantCommit, repo)).toBe(false);
      expect(
        statusOf(
          enablement({ model: MODEL, commit: relevantCommit, cwd: repo, dir: archive }),
          "anchor",
        ),
      ).toMatchObject({ enabled: false, blocked: "stale-commit" });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("authorises nothing from a result that cannot say what it measured", () => {
    // The shape of a run recorded before per-kind numbers existed: candidate
    // aggregates, no commit, no date, nothing keyed by kind.
    record("shape-only.json", {
      run: "live-1",
      model: MODEL,
      aggregate: { "unified-model": { success: 0, of: 9, failedCalls: 60 } },
    });
    const state = enablement(policy());
    expect(state.enabled).toEqual([]);
    expect(state.diagnostics).toHaveLength(1);
    expect(state.diagnostics[0]).toContain("shape-only.json");
    expect(state.diagnostics[0]).toContain("authorises nothing");
    expect(enablementLines(state, policy())).toContain(state.diagnostics[0]);
  });

  it("rejects counts that exceed the cases they were counted over", () => {
    record(
      "impossible.json",
      stamped({ anchor: { cases: 3, success: 4, exact: 4, wrongKind: 0, failedCalls: 0 } }),
    );
    const state = enablement(policy());
    expect(state.enabled).toEqual([]);
    expect(state.diagnostics.join("\n")).toContain("impossible counts for kind:anchor");
  });

  it("reports a file it cannot read and still decides on the rest", () => {
    writeFileSync(join(archive, "broken.json"), "{ not json");
    record("good.json", stamped({ anchor: green() }));
    const state = enablement(policy());
    expect(state.enabled).toEqual(["anchor"]);
    expect(state.diagnostics).toHaveLength(1);
    expect(state.diagnostics[0]).toContain("broken.json");
  });

  it("lets the newest result supersede an older one, per kind", () => {
    record(
      "a.json",
      stamped({ anchor: green(), insert: green() }, { run: "older", date: "2026-07-01" }),
    );
    record(
      "b.json",
      stamped(
        { anchor: { cases: 3, success: 3, exact: 3, wrongKind: 2, failedCalls: 0 } },
        { run: "newer", date: "2026-07-30" },
      ),
    );
    const state = enablement(policy());
    expect(state.enabled).toEqual(["insert"]);
    expect(statusOf(state, "anchor")).toMatchObject({
      blocked: "not-green",
      stamp: { run: "newer" },
    });
    expect(statusOf(state, "insert")).toMatchObject({ enabled: true, stamp: { run: "older" } });
  });

  it("orders results by the date they record, never by file name", () => {
    record("z-first.json", stamped({ anchor: green() }, { run: "newer", date: "2026-07-30" }));
    record("a-second.json", stamped({ anchor: green() }, { run: "older", date: "2026-07-01" }));
    expect(readArchive(archive).results.map((result) => result.run)).toEqual(["newer", "older"]);
  });
});

/** The parser seam for batch tests: a version probe, a clean parse probe, then the rewrite. */
function batchAstRunner(script: { rewrite: AstRunResult }): AstRunner {
  return (binary, args) => {
    if (args[0] === "--version") {
      return Promise.resolve(
        binary === AST_PARSER_BINARY ? AST_OK_VERSION : { stdout: "", stderr: "", code: 127 },
      );
    }
    if (args[0] === "scan") return Promise.resolve({ stdout: "", stderr: "", code: 0 });
    return Promise.resolve(script.rewrite);
  };
}
