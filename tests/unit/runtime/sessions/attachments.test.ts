import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_ATTACHED_BYTES,
  MAX_ATTACHMENT_BYTES,
  parseAttachmentRefs,
  resolveAttachments,
} from "../../../../packages/runtime/src/sessions/attachments.ts";
import {
  displayText,
  shellBlock,
  withContext,
} from "../../../../packages/runtime/src/sessions/user-context.ts";
import {
  placeUserCommands,
  UserShellLog,
} from "../../../../packages/runtime/src/sessions/user-shell.ts";

describe("parseAttachmentRefs", () => {
  it("accepts a path with an optional line or line range", () => {
    expect(
      parseAttachmentRefs([
        { path: "a.ts" },
        { path: "b.ts", from: 3 },
        { path: "c.ts", from: 3, to: 9 },
      ]),
    ).toEqual([{ path: "a.ts" }, { path: "b.ts", from: 3 }, { path: "c.ts", from: 3, to: 9 }]);
  });

  it("refuses malformed references, whatever the field", () => {
    const bad: unknown[] = [
      "a.ts",
      [{ path: "" }],
      [{ path: "a\0b" }],
      [{ path: "a.ts", from: 0 }],
      [{ path: "a.ts", from: 1.5 }],
      [{ path: "a.ts", to: 4 }],
      [{ path: "a.ts", from: 5, to: 4 }],
      [{ path: "a.ts", extra: true }],
      Array.from({ length: 17 }, () => ({ path: "a.ts" })),
    ];
    // test-lint-allow vacuous-universal: iterates a fixed literal list of invalid values.
    for (const value of bad) expect(parseAttachmentRefs(value)).toBeUndefined();
  });
});

const blocks = async (dir: string, refs: Parameters<typeof resolveAttachments>[1]) => {
  const result = await resolveAttachments(dir, refs);
  if (!result.ok) throw new Error(result.reason);
  return result.blocks;
};
const refusal = async (dir: string, path: string) => {
  const result = await resolveAttachments(dir, [{ path }]);
  return result.ok ? undefined : result.reason;
};
describe("resolveAttachments", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function workspace(): string {
    root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-attach-"));
    const dir = join(root, "w");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "a.ts"), "l1\nl2\nl3\nl4\n");
    writeFileSync(join(dir, "big.txt"), "x".repeat(MAX_ATTACHMENT_BYTES + 10));
    writeFileSync(join(dir, "bin.dat"), Buffer.from([1, 0, 2]));
    writeFileSync(join(dir, "ignored.log"), "secret\n");
    writeFileSync(join(dir, ".gitignore"), "*.log\n");
    writeFileSync(join(dir, "close.txt"), "a </attachment> b\n");
    writeFileSync(join(root, "outside.txt"), "out\n");
    symlinkSync(join(root, "outside.txt"), join(dir, "link.txt"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    return dir;
  }

  it("reads a whole file and a line range, naming the lines in the block", async () => {
    const dir = workspace();
    expect(await blocks(dir, [{ path: "src/a.ts" }])).toEqual([
      '<attachment path="src/a.ts">\nl1\nl2\nl3\nl4\n\n</attachment>',
    ]);
    expect(await blocks(dir, [{ path: "src/a.ts", from: 2, to: 3 }])).toEqual([
      '<attachment path="src/a.ts" lines="2-3">\nl2\nl3\n</attachment>',
    ]);
  });

  it("attaches a file of an added root by absolute path only, and refuses links out of it", async () => {
    const dir = workspace();
    const added = join(root ?? "", "added");
    mkdirSync(added);
    writeFileSync(join(added, "n.txt"), "note\n");
    symlinkSync(join(root ?? "", "outside.txt"), join(added, "link.txt"));
    const attach = async (path: string, roots: readonly string[]) => {
      const result = await resolveAttachments(dir, [{ path }], undefined, roots);
      return result.ok ? result.blocks : result.reason;
    };
    expect(await attach(join(added, "n.txt"), [added])).toEqual([
      `<attachment path="${join(added, "n.txt")}">\nnote\n\n</attachment>`,
    ]);
    // Removed from the session, the same mention is refused; so is a relative route into it.
    expect(await attach(join(added, "n.txt"), [])).toContain("outside the workspace");
    expect(await attach("../added/n.txt", [added])).toContain("outside the workspace");
    expect(await attach(join(added, "link.txt"), [added])).toContain("outside the workspace");
  });

  it("refuses SyPi's own state under a broad added root, by path or link", async () => {
    const dir = workspace();
    const broad = join(root ?? "", "broad");
    const state = join(broad, "state");
    const sypiHome = join(broad, "home");
    mkdirSync(state, { recursive: true });
    mkdirSync(sypiHome);
    writeFileSync(join(state, "x.txt"), "secret\n");
    writeFileSync(join(sypiHome, "auth.json"), "secret\n");
    writeFileSync(join(broad, "ok.txt"), "fine\n");
    symlinkSync(join(state, "x.txt"), join(broad, "link.txt"));
    const previous = process.env["SYPI_HOME"];
    process.env["SYPI_HOME"] = sypiHome;
    try {
      const attach = async (path: string) => {
        const result = await resolveAttachments(dir, [{ path }], undefined, [broad], state);
        return result.ok ? "attached" : result.reason;
      };
      expect(await attach(join(broad, "ok.txt"))).toBe("attached");
      expect(await attach(join(state, "x.txt"))).toContain("SyPi's own state");
      expect(await attach(join(sypiHome, "auth.json"))).toContain("SyPi's own state");
      expect(await attach(join(broad, "link.txt"))).toContain("SyPi's own state");
    } finally {
      if (previous === undefined) delete process.env["SYPI_HOME"];
      else process.env["SYPI_HOME"] = previous;
    }
  });

  it("cuts a large file at the limit and says so", async () => {
    const [block] = await blocks(workspace(), [{ path: "big.txt" }]);
    expect(block).toContain('truncated="true"');
    expect(block?.length).toBeLessThan(MAX_ATTACHMENT_BYTES + 200);
  });

  it("refuses paths outside the workspace, links out of it, ignored, hidden, binary and missing files", async () => {
    const dir = workspace();
    expect(await refusal(dir, "../outside.txt")).toContain("outside the workspace");
    expect(await refusal(dir, "link.txt")).toContain("outside the workspace");
    expect(await refusal(dir, join(dir, "..", "outside.txt"))).toContain("outside the workspace");
    expect(await refusal(dir, "ignored.log")).toContain("ignored");
    expect(await refusal(dir, ".git/HEAD")).toContain("not available");
    expect(await refusal(dir, "bin.dat")).toContain("binary");
    expect(await refusal(dir, "nope.txt")).toContain("no such file");
    expect(await refusal(dir, "src")).toContain("not a readable file");
  });

  it("refuses a line range past the end of the file", async () => {
    const result = await resolveAttachments(workspace(), [{ path: "src/a.ts", from: 40 }]);
    expect(result).toMatchObject({ ok: false, reason: "src/a.ts: the file has 4 lines" });
  });

  it("refuses the whole prompt when the files together exceed the budget", async () => {
    const dir = workspace();
    const refs = Array.from(
      { length: Math.ceil(MAX_ATTACHED_BYTES / MAX_ATTACHMENT_BYTES) + 1 },
      () => ({
        path: "big.txt",
      }),
    );
    const result = await resolveAttachments(dir, refs);
    expect(result).toMatchObject({ ok: false });
  });

  it("keeps attached bytes from closing the block they sit in", async () => {
    const [block] = await blocks(workspace(), [{ path: "close.txt" }]);
    expect(block?.match(/<\/attachment>/gu)).toHaveLength(1);
  });
});

describe("attached context in a prompt", () => {
  it("shows only what the user typed", () => {
    const sent = withContext("explain @a.ts", [
      '<attachment path="a.ts">\nx\n</attachment>',
      shellBlock({ command: "ls", exitCode: 0, output: "a.ts\n" }),
    ]);
    expect(sent).toContain("a.ts\n\n</user-shell>");
    expect(displayText(sent)).toBe("explain @a.ts");
    expect(displayText("plain")).toBe("plain");
    expect(withContext("plain", [])).toBe("plain");
  });
});

describe("user shell log", () => {
  it("places a command after the entry it followed and keeps it out of other sessions", () => {
    const log = new UserShellLog();
    log.start({ id: "1", sessionId: "s", command: "ls", addToContext: true });
    expect(log.entries("other", "x")).toEqual([]);
    const rows = log.entries("s", "assistant-1");
    const placed = placeUserCommands(
      [{ id: "user-1" }, { id: "assistant-1" }, { id: "user-2" }],
      rows,
    ).map((entry) => entry.id);
    expect(placed).toEqual(["user-1", "assistant-1", "shell-1", "user-2"]);
    // Later turns do not move it: its place was fixed when it was first shown.
    expect(log.entries("s", "user-2")[0]?.after).toBe("assistant-1");
  });

  it("hands each shared command to one prompt, and only once the prompt was admitted", () => {
    const log = new UserShellLog();
    log.start({ id: "1", sessionId: "s", command: "echo a", addToContext: true });
    log.start({ id: "2", sessionId: "s", command: "echo b", addToContext: false });
    log.start({ id: "3", sessionId: "s", command: "sleep 9", addToContext: true });
    log.append("1", "a\n");
    log.finish("1", { status: "completed", exitCode: 0, durationMs: 3 });
    log.finish("2", { status: "completed", exitCode: 0, durationMs: 3, output: "b\n" });
    const first = log.pendingContext("s");
    expect(first.blocks).toEqual([shellBlock({ command: "echo a", exitCode: 0, output: "a\n" })]);
    expect(log.pendingContext("s").blocks).toHaveLength(1);
    first.markSent();
    expect(log.pendingContext("s").blocks).toEqual([]);
  });
});
