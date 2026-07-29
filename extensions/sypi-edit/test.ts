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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AST_LANGUAGES,
  AST_PARSER_MIN_VERSION,
  isAstLanguage,
  meetsMinVersion,
  parseFailureMessage,
  parseProbeRule,
  unsupportedLanguageMessage,
  versionMessage,
} from "./ast-scope.ts";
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
      expect(decision.action).toBe("reject");
      if (decision.action === "reject") expect(decision.message).toContain("kind:create");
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
    expect(decision.action).toBe("reject");
    if (decision.action === "reject") {
      expect(decision.message).toContain("kind:rewrite");
      expect(decision.message).toContain("kind:anchor/range");
    }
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

  it("snapshots an absent file without inventing one", () => {
    const snap = snapshot("new.ts", root);
    expect(snap.existed).toBe(false);
    expect(snap.sha).toBe("");
    expect(snap.mode).toBeUndefined();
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
    try {
      snapshot(link, root);
    } catch (error) {
      expect((error as EditTransactionError).code).toBe("dangling-symlink");
    }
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
  });

  it("leaves no staging file behind on the success path", () => {
    const path = write("clean.ts", "old\n");
    const snap = snapshot(path, root);
    commit([snap], [{ resolved: snap.resolved, next: "new\n" }], options());
    expect(readdirSync(root).filter(isStagedLeftover)).toEqual([]);
  });

  it("recognises its own staging files for a crash sweep", () => {
    expect(isStagedLeftover(".a.ts.sypi-edit-deadbeef.tmp")).toBe(true);
    expect(isStagedLeftover("a.ts")).toBe(false);
    expect(isStagedLeftover(".a.ts.other.tmp")).toBe(false);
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
