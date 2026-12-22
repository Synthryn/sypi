import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GRAMMARS,
  defaultFetch,
  grammarBytes,
  grammarOf,
  type Fetcher,
  type Grammar,
} from "../src/grammars.ts";
import { astSearch } from "../src/ast-search.ts";
import { DEFAULT_LIMITS, limitsOf } from "../src/limits.ts";
import { applyProposal, digest, propose, type Write } from "../src/rewrite.ts";
import { parses, treePropose, treeSearch } from "../src/tree.ts";

const fixtures = join(import.meta.dirname, "fixtures/grammars");
const limits = { ...DEFAULT_LIMITS, languages: ["typescript", "javascript", "python", "json"] };
const signal = new AbortController().signal;
let root = "";
let cache = "";
const put = (name: string, text: string) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
};
const python = grammarOf("python") as Grammar;
const json = grammarOf("json") as Grammar;
/** A cache that already holds the grammars, as after a consented download. */
const seed = (...names: string[]) => {
  for (const name of names)
    copyFileSync(
      join(fixtures, `tree-sitter-${name}.wasm`),
      join(cache, `tree-sitter-${name}.wasm`),
    );
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-tree-")));
  cache = join(root, ".grammars");
  mkdirSync(cache);
  put("a.py", "def old_name(x, y):\n    return x + y\n\nz = old_name(1, 2)\n");
  put("sub/b.py", "def other():\n    return old_name('é', 3)\n");
  put("c.json", '{"name": "a", "port": 80}\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("pinned grammars", () => {
  it("fixtures are the pinned release files", () => {
    for (const grammar of [python, json]) {
      const data = readFileSync(join(fixtures, grammar.file));
      expect(data.length).toBe(grammar.bytes);
      expect(createHash("sha256").update(data).digest("hex")).toBe(grammar.sha256);
    }
  });
  it("pins a grammar for every language", () => {
    expect(GRAMMARS.map((g) => g.name).toSorted()).toEqual([
      "bash",
      "c",
      "cpp",
      "css",
      "go",
      "html",
      "java",
      "json",
      "markdown",
      "python",
      "rust",
      "toml",
      "yaml",
    ]);
    for (const grammar of GRAMMARS) expect(grammar.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });
});

const served = (bytes: Buffer): Fetcher => vi.fn<Fetcher>(async () => new Uint8Array(bytes));

describe("download", () => {
  it("declined consent downloads nothing", async () => {
    const fetch = vi.fn<Fetcher>();
    const ask = vi.fn<() => Promise<boolean>>(async () => false);
    await expect(parses("python", "x = 1", { directory: cache, fetch, ask })).rejects.toThrow(
      /Declined/u,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(existsSync(join(cache, python.file))).toBe(false);
  });
  it("no way to ask means no download", async () => {
    const fetch = vi.fn<Fetcher>();
    await expect(parses("python", "x = 1", { directory: cache, fetch })).rejects.toThrow(
      /Consent required/u,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it("a checksum mismatch is refused and nothing is kept", async () => {
    const tampered = Buffer.from(readFileSync(join(fixtures, python.file)));
    tampered[100] = (tampered[100] ?? 0) ^ 0xff;
    const ask = vi.fn<() => Promise<boolean>>(async () => true);
    await expect(
      parses("python", "x = 1", { directory: cache, fetch: served(tampered), ask }),
    ).rejects.toThrow(/checksum mismatch/u);
    expect(existsSync(join(cache, python.file))).toBe(false);
  });
  it("an agreed, matching download is cached and used without asking again", async () => {
    const fetch = served(readFileSync(join(fixtures, python.file)));
    const ask = vi.fn<() => Promise<boolean>>(async () => true);
    const store = { directory: cache, fetch, ask };
    expect((await parses("python", "x = 1", store)).ok).toBe(true);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ name: "python", url: python.url }));
    expect(existsSync(join(cache, python.file))).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("a cached file that no longer matches is not used", async () => {
    writeFileSync(join(cache, python.file), "junk");
    await expect(grammarBytes(python, { directory: cache })).rejects.toThrow(/Consent required/u);
  });
});

const streamed = (chunks: number, size: number, headers: Record<string, string> = {}) => {
  let read = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (read === chunks) return controller.close();
      read++;
      controller.enqueue(new Uint8Array(size));
    },
  });
  return { body, reads: () => read, headers };
};
const stub = (answer: ReturnType<typeof streamed>) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(answer.body, { headers: answer.headers })),
  );

describe("bounded download", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("stops reading an answer that outgrows the limit", async () => {
    const answer = streamed(1000, 1024);
    stub(answer);
    await expect(defaultFetch("https://x/g.wasm", undefined, 4096)).rejects.toThrow(/larger than/u);
    expect(answer.reads()).toBeLessThan(10);
  });
  it("refuses a declared size over the limit without reading", async () => {
    const answer = streamed(1, 10, { "content-length": "99999" });
    stub(answer);
    await expect(defaultFetch("https://x/g.wasm", undefined, 4096)).rejects.toThrow(/larger than/u);
    expect(answer.reads()).toBeLessThanOrEqual(1);
  });
  it("accepts an answer within the limit", async () => {
    stub(streamed(4, 1024));
    expect((await defaultFetch("https://x/g.wasm", undefined, 4096)).length).toBe(4096);
  });
});

describe("parses", () => {
  it("reports where broken code goes wrong", async () => {
    seed("python");
    const store = { directory: cache };
    expect(await parses("python", "def f():\n    return 1\n", store)).toEqual({
      ok: true,
      errorRanges: [],
    });
    const broken = await parses("py", "x = 1\ndef f(:\n    return 1\n", store);
    expect(broken.ok).toBe(false);
    const [range] = broken.errorRanges;
    if (!range) throw new Error("expected an error range");
    expect(range).toMatchObject({ startLine: 2 });
    expect(range.end).toBeGreaterThanOrEqual(range.start);
  });
});

describe("search and rewrite", () => {
  it("finds a python function and its calls by pattern", async () => {
    seed("python");
    const store = { directory: cache };
    const defs = await treeSearch(
      root,
      python,
      { pattern: "def old_name($$$ARGS): $$$BODY" },
      signal,
      limits,
      store,
    );
    expect(defs).toMatchObject({ language: "python", count: 1, files: 1 });
    expect(defs.matches[0]).toMatchObject({ path: "a.py", startLine: 1, endLine: 2 });
    expect(defs.matches[0]?.captures).toContainEqual({ key: "ARGS", value: "x, y" });
    const calls = await treeSearch(
      root,
      python,
      { pattern: "old_name($A, $B)" },
      signal,
      limits,
      store,
    );
    expect(calls.matches.map((m) => [m.path, m.captures])).toEqual([
      [
        "a.py",
        [
          { key: "A", value: "1" },
          { key: "B", value: "2" },
        ],
      ],
      [
        "sub/b.py",
        [
          { key: "A", value: "'é'" },
          { key: "B", value: "3" },
        ],
      ],
    ]);
    expect(
      (await treeSearch(root, python, { pattern: "old_name($A, $A)" }, signal, limits, store))
        .count,
    ).toBe(0);
  });

  it("is off until the language is enabled", async () => {
    const result = await treeSearch(root, python, { pattern: "x" }, signal, DEFAULT_LIMITS, {
      directory: undefined,
    });
    expect(result).toMatchObject({ count: 0, message: expect.stringMatching(/not enabled/u) });
  });

  it("proposes a rename and applies it through the host write path", async () => {
    seed("python");
    const store = { directory: cache };
    const proposal = await treePropose(
      root,
      python,
      { pattern: "old_name($$$A)", replacement: "new_name($$$A)" },
      limits,
      signal,
      store,
    );
    expect(proposal.files.map((f) => f.path)).toEqual(["a.py", "sub/b.py"]);
    const writes: Write[] = [];
    const done = await applyProposal(root, proposal, undefined, async (write) => {
      const file = join(root, write.path);
      expect(digest(readFileSync(file, "utf8"))).toBe(write.expectedDigest);
      writeFileSync(file, write.newText);
      writes.push(write);
    });
    expect(done.refused).toEqual([]);
    expect(readFileSync(join(root, "a.py"), "utf8")).toBe(
      "def old_name(x, y):\n    return x + y\n\nz = new_name(1, 2)\n",
    );
    expect(readFileSync(join(root, "sub/b.py"), "utf8")).toContain("new_name('é', 3)");
    const def = await treePropose(
      root,
      python,
      { pattern: "def old_name($$$A): $$$B", replacement: "def new_name($$$A): $$$B" },
      limits,
      signal,
      store,
    );
    expect(def.files.map((f) => f.path)).toEqual(["a.py"]);
  });

  it("skips a file the rewrite would break", async () => {
    seed("python");
    const proposal = await treePropose(
      root,
      python,
      { pattern: "old_name($A, $B)", replacement: "old_name($A, $B" },
      limits,
      signal,
      { directory: cache },
    );
    expect(proposal.files).toEqual([]);
    expect(proposal.skipped.map((s) => s.reason)).toContain("the rewrite would not parse");
  });

  it("json metavariables are strings", async () => {
    seed("json");
    const store = { directory: cache };
    const found = await treeSearch(
      root,
      json,
      { pattern: '{"port": "$P"}' },
      signal,
      limits,
      store,
    );
    expect(found.count).toBe(0);
    const pair = await treeSearch(
      root,
      json,
      { pattern: '{"name": "$N", "port": "$P"}' },
      signal,
      limits,
      store,
    );
    expect(pair.matches[0]?.captures).toEqual([
      { key: "N", value: '"a"' },
      { key: "P", value: "80" },
    ]);
    await expect(
      treeSearch(root, json, { pattern: '{"port": $P}' }, signal, limits, store),
    ).rejects.toThrow(/Invalid pattern/u);
  });
});

describe("languages setting", () => {
  it("defaults to TypeScript and JavaScript and accepts the grammar languages", () => {
    expect(limitsOf({}).languages).toEqual(["typescript", "javascript"]);
    expect(limitsOf({ languages: "Python, go" }).languages).toEqual(["python", "go"]);
    expect(() => limitsOf({ languages: "cobol" })).toThrow(/unknown language "cobol"/u);
  });
  it("turns TypeScript off when it is not listed, and keeps other listed languages working", async () => {
    put("a.ts", "foo(1);\n");
    put("b.py", "foo(1)\n");
    seed("python");
    const only = { ...DEFAULT_LIMITS, languages: ["python"] };
    const ts = await astSearch(root, { pattern: "foo($A)", language: "typescript" }, signal, only);
    expect(ts.message).toMatch(/typescript is not enabled/u);
    expect(ts.count).toBe(0);
    const py = await treeSearch(
      root,
      python,
      { pattern: "foo($A)", language: "python" },
      signal,
      only,
      { directory: cache },
    );
    expect(py.count).toBe(1);
    const rewrite = { pattern: "foo($A)", replacement: "bar($A)", language: "ts" };
    expect((await propose(root, rewrite, only, signal)).message).toMatch(
      /typescript is not enabled/u,
    );
    const allowed = await astSearch(root, { pattern: "foo($A)" }, signal, DEFAULT_LIMITS);
    expect(allowed.count).toBe(1);
  });
});
