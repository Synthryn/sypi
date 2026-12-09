import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyProposal,
  digest,
  mergeProposals,
  planWrites,
  propose,
  type Proposal,
  type RewriteInput,
  type Write,
} from "../src/rewrite.ts";
import { DEFAULT_LIMITS as LIMITS } from "../src/limits.ts";
let root = "";
const put = (name: string, text: string | Buffer) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
};
const read = (name: string) => readFileSync(join(root, name), "utf8");
const run = (input: RewriteInput, limits = LIMITS) =>
  propose(root, input, limits, new AbortController().signal);
/** Stands in for the host: checks the digest, replaces the one place `oldText` occurs, writes. */
const host =
  (writes: Write[] = []) =>
  async (write: Write) => {
    const file = join(root, write.path);
    const text = readFileSync(file, "utf8");
    if (digest(text) !== write.expectedDigest) throw new Error("host: digest mismatch");
    if (write.oldText !== undefined) {
      if (text.split(write.oldText).length !== 2) throw new Error("host: oldText not unique");
      writeFileSync(
        file,
        text.replace(write.oldText, () => write.newText),
      );
    } else writeFileSync(file, write.newText);
    writes.push(write);
  };
const rename = { pattern: "oldApi($A, $$$REST)", replacement: "newApi($A, $$$REST)" };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-rewrite-")));
  put("src/a.ts", "import { oldApi } from './x';\nexport const a = oldApi(1, 'x', true);\n");
  put("src/deep/b.tsx", "export const b = <p>{oldApi(2)}</p>;\nconst c = oldApi(3, 4);\n");
  put("src/c.ts", "function f() { return oldApi(Math.max(1, 2), 'z'); }\n");
  put("lib/d.js", "module.exports = oldApi('js', 1);\n");
  put("src/none.ts", "export const none = 1;\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const apply = (proposal: Proposal, only?: string[]) => applyProposal(root, proposal, only, host());

describe("structural rewrite", () => {
  it("renames a call across three TypeScript files and a JavaScript one, keeping captured arguments", async () => {
    const ts = await run(rename);
    expect(ts.files.map((f) => [f.path, f.edits.length])).toEqual([
      ["src/a.ts", 1],
      ["src/c.ts", 1],
      ["src/deep/b.tsx", 2],
    ]);
    expect(ts.files[0]?.diff).toContain("+export const a = newApi(1, 'x', true);");
    // Nothing is written by proposing.
    expect(read("src/a.ts")).toContain("oldApi(1");
    const js = await run({ ...rename, language: "javascript" });
    expect(js.files.map((f) => f.path)).toEqual(["lib/d.js"]);
    const done = await apply(ts);
    expect(done).toEqual({ applied: ["src/a.ts", "src/c.ts", "src/deep/b.tsx"], refused: [] });
    expect(read("src/a.ts")).toBe(
      "import { oldApi } from './x';\nexport const a = newApi(1, 'x', true);\n",
    );
    expect(read("src/c.ts")).toBe("function f() { return newApi(Math.max(1, 2), 'z'); }\n");
    expect(read("src/deep/b.tsx")).toBe(
      "export const b = <p>{newApi(2)}</p>;\nconst c = newApi(3, 4);\n",
    );
    await apply(js);
    expect(read("lib/d.js")).toBe("module.exports = newApi('js', 1);\n");
  });

  it("fills the replacement from named captures, in any order", async () => {
    put("src/s.ts", "swap(left(1), 'r');\n");
    const swapped = await run({
      pattern: "swap($A, $B)",
      replacement: "swap($B, /* was */ $A)",
      paths: ["src/s.ts"],
    });
    await apply(swapped);
    expect(read("src/s.ts")).toBe("swap('r', /* was */ left(1));\n");
  });

  it("leaves code nested inside a match for a second pass", async () => {
    put("src/n.ts", "oldApi(oldApi(1));\n");
    const first = await run({ ...rename, paths: ["src/n.ts"] });
    expect(first.files[0]?.edits).toHaveLength(1);
    await apply(first);
    expect(read("src/n.ts")).toBe("newApi(oldApi(1));\n");
  });

  it("proposes nothing when nothing matches", async () => {
    const none = await run({ pattern: "missing($A)", replacement: "present($A)" });
    expect(none.files).toEqual([]);
    expect(await apply(none)).toEqual({ applied: [], refused: [] });
  });

  it("reports an unsupported language without scanning", async () => {
    const result = await run({ ...rename, language: "cobol" });
    expect(result.message).toMatch(/Unsupported language: cobol/u);
    expect(result.files).toEqual([]);
  });

  it("refuses a file that changed after the proposal and still writes the others", async () => {
    const proposal = await run(rename);
    put("src/c.ts", "function f() { return oldApi(0); } // edited\n");
    const done = await apply(proposal);
    expect(done.applied).toEqual(["src/a.ts", "src/deep/b.tsx"]);
    expect(done.refused).toEqual([
      { path: "src/c.ts", reason: "changed since the proposal; propose again" },
    ]);
    expect(read("src/c.ts")).toContain("oldApi(0)");
  });

  it("leaves a deselected file untouched and does not write an applied file twice", async () => {
    const proposal = await run(rename);
    const writes: Write[] = [];
    const done = await applyProposal(root, proposal, ["src/a.ts"], host(writes));
    expect(done.applied).toEqual(["src/a.ts"]);
    expect(read("src/c.ts")).toContain("oldApi");
    expect(read("src/deep/b.tsx")).toContain("oldApi");
    await applyProposal(root, proposal, undefined, host(writes));
    expect(writes.map((w) => w.path)).toEqual(["src/a.ts", "src/c.ts", "src/deep/b.tsx"]);
    expect(await applyProposal(root, proposal, ["elsewhere.ts"], host(writes))).toEqual({
      applied: [],
      refused: [{ path: "elsewhere.ts", reason: "not in the proposal" }],
    });
  });

  it("refuses a proposal over the file or match limits", async () => {
    await expect(run(rename, { ...LIMITS, maxFiles: 2, maxMatches: 500 })).rejects.toThrow(
      /More than 2 files/u,
    );
    await expect(run(rename, { ...LIMITS, maxFiles: 50, maxMatches: 3 })).rejects.toThrow(
      /More than 3 matches/u,
    );
    expect((await run(rename, { ...LIMITS, maxFiles: 3, maxMatches: 4 })).files).toHaveLength(3);
  });

  it("skips binary, oversized and rewrite-breaking files and says so", async () => {
    put("src/bin.ts", Buffer.from("oldApi(1);\0"));
    put("src/huge.ts", `oldApi(1);\n${"//".padEnd(1024 * 1024, "x")}\n`);
    const proposal = await run({
      pattern: "oldApi($$$ARGS)",
      replacement: "(",
      paths: ["src/*.ts"],
    });
    expect(proposal.files).toEqual([]);
    expect(proposal.skipped).toEqual([
      { path: "src/a.ts", reason: "the rewrite would not parse" },
      { path: "src/bin.ts", reason: "binary or not UTF-8" },
      { path: "src/c.ts", reason: "the rewrite would not parse" },
      { path: "src/huge.ts", reason: "larger than 1048576 bytes" },
    ]);
  });

  it("maxFileBytes sets which files a rewrite reads", async () => {
    put("src/big.ts", `oldApi(1);\n${"//".padEnd(2000, "x")}\n`);
    const small = await run(
      { pattern: "oldApi($$$ARGS)", replacement: "newApi($$$ARGS)", paths: ["src/big.ts"] },
      { ...LIMITS, maxFileBytes: 1000 },
    );
    expect(small.files).toEqual([]);
    expect(small.skipped).toEqual([{ path: "src/big.ts", reason: "larger than 1000 bytes" }]);
    const roomy = await run(
      { pattern: "oldApi($$$ARGS)", replacement: "newApi($$$ARGS)", paths: ["src/big.ts"] },
      { ...LIMITS, maxFileBytes: 4000 },
    );
    expect(roomy.files).toHaveLength(1);
  });

  it("rejects a replacement that uses a metavariable the pattern does not name", async () => {
    await expect(run({ pattern: "f($A)", replacement: "g($B)" })).rejects.toThrow(/\$B/u);
    await expect(run({ pattern: "f($$$)", replacement: "g($$$)" })).rejects.toThrow(/bare/u);
  });

  it("writes a file too large for one host write in guarded windows", async () => {
    const filler = Array.from(
      { length: 900 },
      (_, i) => `const filler${i} = ${i}; // padding line`,
    );
    const lines = [...filler.slice(0, 450), "oldApi(1);", ...filler.slice(450), "oldApi(2);"];
    put("src/big.ts", `${lines.join("\n")}\n`);
    const proposal = await run({ ...rename, paths: ["src/big.ts"] });
    const writes: Write[] = [];
    expect(await applyProposal(root, proposal, undefined, host(writes))).toMatchObject({
      applied: ["src/big.ts"],
    });
    expect(writes.length).toBeGreaterThan(1);
    expect(writes.every((w) => w.oldText !== undefined)).toBe(true);
    expect(read("src/big.ts")).toBe(
      `${lines.join("\n").replace("oldApi(1)", "newApi(1)").replace("oldApi(2)", "newApi(2)")}\n`,
    );
  });

  it("plans a small file as one whole-file write", () => {
    const [only, ...rest] = planWrites("a.ts", "oldApi(1);\n", [
      { path: "a.ts", start: 0, length: 9, oldText: "oldApi(1)", newText: "newApi(1)" },
    ]);
    expect(rest).toEqual([]);
    expect(only).toEqual({
      path: "a.ts",
      expectedDigest: digest("oldApi(1);\n"),
      newText: "newApi(1);\n",
    });
  });
});

describe("batched rewrites", () => {
  it("merges two rewrites of one file into one proposal and applies both", async () => {
    put("src/m.ts", "oldApi(1);\nlegacy(2);\n");
    const only = { paths: ["src/m.ts"] };
    const a = await run({ ...rename, ...only });
    const b = await run({ pattern: "legacy($A)", replacement: "modern($A)", ...only });
    const merged = mergeProposals(root, [a, b], LIMITS);
    expect(merged.files.map((f) => [f.path, f.edits.length])).toEqual([["src/m.ts", 2]]);
    expect(merged.files[0]?.diff).toContain("+newApi(1);");
    expect(merged.files[0]?.diff).toContain("+modern(2);");
    await apply(merged);
    expect(read("src/m.ts")).toBe("newApi(1);\nmodern(2);\n");
  });
  it("leaves out a file where two rewrites overlap rather than corrupt it", async () => {
    put("src/o.ts", "outer(oldApi(1));\n");
    const only = { paths: ["src/o.ts"] };
    const a = await run({ ...rename, ...only });
    const b = await run({ pattern: "outer($A)", replacement: "wrapped($A)", ...only });
    const merged = mergeProposals(root, [a, b], LIMITS);
    expect(merged.files).toEqual([]);
    expect(merged.skipped).toEqual([{ path: "src/o.ts", reason: "the rewrites overlap" }]);
  });
});
