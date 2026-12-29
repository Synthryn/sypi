import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  archiveDrift,
  inlinedDrift,
  packEach,
  PinRefusal,
  pinRefusal,
  report,
  unsendableStrings,
} from "../../../scripts/catalog-drift.mjs";

const PIN = "sha256:aaaa";

function repo() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-catalog-drift-"));
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const git = (...args) => {
    const result = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  write("packages/protocol/src/shared.ts", "export const a = 1;\n");
  write("packages/protocol/src/unused.ts", "export const b = 1;\n");
  write("plugins/p/src/own.ts", "export const c = 1;\n");
  write("catalog/packages.json", JSON.stringify({ artifactSha256: "sha256:old" }));
  git("add", ".");
  git("commit", "-qm", "base");
  write("catalog/packages.json", JSON.stringify({ artifactSha256: PIN }));
  git("commit", "-qam", "pin");
  const pinned = git("rev-parse", "--short", "HEAD");
  const bundle = join(root, "plugins/p/dist/main.js");
  write(
    "plugins/p/dist/main.js",
    [
      "// ../../packages/protocol/src/shared.ts",
      "var a = 1;",
      "// src/own.ts",
      "var c = 1;",
      "// ../../node_modules/dep/index.js",
      "var d = 1;",
      "// ../../../outside/host.js",
      "var e = 1;",
    ].join("\n"),
  );
  return { root, write, git, pinned, bundle };
}

void test("verification packs every package after a refusal and reports each one", async () => {
  const packed = [];
  const refusals = await packEach([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], (entry) => {
    packed.push(entry.id);
    if (entry.id === "a") throw new PinRefusal("archive", "differs", "inlined x.ts changed");
    if (entry.id === "c") throw new PinRefusal("source", "differs", "point source at HEAD");
    if (entry.id === "d") throw new Error("tar exploded");
  });
  assert.deepEqual(packed, ["a", "b", "c", "d"]);
  assert.deepEqual(report(refusals).split("\n"), [
    "Catalog verification refused 3 package(s):",
    "  a: archive: inlined x.ts changed",
    "  c: source: point source at HEAD",
    "  d: error: tar exploded",
    "After fixing any source or build lines, run: node scripts/catalog.mjs --update",
  ]);
});

void test("parallel packs stay within the limit and report refusals in catalog order", async () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g"];
  let running = 0;
  let peak = 0;
  const refusals = await packEach(
    ids.map((id) => ({ id })),
    async (entry) => {
      running++;
      peak = Math.max(peak, running);
      // Earlier packages take the most turns, so they finish after the later ones.
      for (let turns = ids.length - ids.indexOf(entry.id); turns > 0; turns--)
        await new Promise(setImmediate);
      running--;
      if (entry.id !== "c") throw new PinRefusal("archive", "differs", `repack ${entry.id}`);
    },
    3,
  );
  assert.equal(peak, 3);
  assert.deepEqual(
    refusals.map(({ id }) => id),
    ["a", "b", "d", "e", "f", "g"],
  );
});

void test("archive drift names the inlined repository file that changed since the pin", (t) => {
  const { root, write, git, pinned, bundle } = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write("packages/protocol/src/shared.ts", "export const a = 2;\n");
  write("packages/protocol/src/unused.ts", "export const b = 2;\n");
  git("commit", "-qam", "rewrite shared");
  assert.equal(
    archiveDrift(root, join(root, "plugins/p"), [bundle], PIN),
    `inlined packages/protocol/src/shared.ts changed since ${pinned}; repack`,
  );
});

void test("archive drift without an inlined source change points at the toolchain", (t) => {
  const { root, write, git, pinned, bundle } = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write("packages/protocol/src/unused.ts", "export const b = 2;\n");
  git("commit", "-qam", "unrelated");
  assert.equal(
    archiveDrift(root, join(root, "plugins/p"), [bundle], PIN),
    `no inlined source changed since ${pinned}; check dependency and toolchain versions, then repack`,
  );
});

void test("a cached archive is stale once a repository file it inlines changes after the pin", (t) => {
  const { root, write, pinned, bundle } = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const texts = [readFileSync(bundle, "utf8")];
  const cwd = join(root, "plugins/p");
  // Uncommitted edits count: the warm cache must not outlive a working-tree change either.
  write("packages/protocol/src/unused.ts", "export const b = 2;\n");
  write("packages/protocol/src/shared.ts", "export const a = 2;\n");
  assert.deepEqual(inlinedDrift(root, cwd, texts, PIN), {
    pinned,
    changed: ["packages/protocol/src/shared.ts"],
  });
});

void test("moving a repository file the archive inlines counts as a change to that file", (t) => {
  const { root, git, pinned, bundle } = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git("mv", "packages/protocol/src/shared.ts", "packages/protocol/src/moved.ts");
  assert.deepEqual(
    inlinedDrift(root, join(root, "plugins/p"), [readFileSync(bundle, "utf8")], PIN),
    {
      pinned,
      changed: ["packages/protocol/src/shared.ts"],
    },
  );
});

void test("a digest pinned again later is checked against its newest pin", (t) => {
  const { root, write, git } = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write("catalog/packages.json", JSON.stringify({ artifactSha256: "sha256:bbbb" }));
  git("commit", "-qam", "other");
  write("packages/protocol/src/shared.ts", "export const a = 2;\n");
  write("catalog/packages.json", JSON.stringify({ artifactSha256: PIN }));
  git("commit", "-qam", "shared changed and repinned");
  const repinned = git("rev-parse", "--short", "HEAD");
  assert.deepEqual(
    inlinedDrift(root, join(root, "plugins/p"), ["// ../../packages/protocol/src/shared.ts"], PIN),
    {
      pinned: repinned,
      changed: [],
    },
  );
  assert.equal(inlinedDrift(root, join(root, "plugins/p"), [], "sha256:cccc").pinned, undefined);
});

const text = (maxLength) => ({
  type: "object",
  properties: { text: { type: "string", maxLength } },
});

void test("names each tool string declared longer than a host frame carries", () => {
  const tool = (contributionId, input, output) => ({
    contributionId,
    inputSchema: text(input),
    outputSchema: text(output),
  });
  assert.deepEqual(
    unsendableStrings({ tools: [tool("fits", 16_384, 65_000), tool("long", 16_385, 65_001)] }),
    [
      "long.inputSchema.properties.text.maxLength is 16385; at most 16384 fits",
      "long.outputSchema.properties.text.maxLength is 65001; at most 65000 fits",
    ],
  );
  assert.deepEqual(unsendableStrings({}), []);
});

void test("a pin the clone does not hold names the fetch command, not changed sources", () => {
  const { root, pinned, git } = repo();
  const clone = mkdtempSync(join(realpathSync(tmpdir()), "sypi-catalog-shallow-"));
  try {
    const sha = git("rev-parse", pinned);
    writeFileSync(join(root, ".git/info/exclude"), "dist/\n");
    git("commit", "--allow-empty", "-qm", "later");
    git("clone", "-q", "--depth=1", `file://${root}`, clone);
    const missing = pinRefusal(clone, "p", sha);
    assert.equal(missing.kind, "history");
    assert.match(missing.fix, new RegExp(`git fetch --depth=1 origin ${sha}`));
    assert.equal(pinRefusal(root, "p", sha), undefined);
    writeFileSync(join(root, "plugins/p/src/own.ts"), "export const c = 2;\n");
    assert.equal(pinRefusal(root, "p", sha).kind, "source");
    const broken = pinRefusal(join(root, ".."), "p", sha);
    assert.match(broken.fix, /git exited with \d+: .*not a git repository/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(clone, { recursive: true, force: true });
  }
});
