import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { archiveDrift, packEach, PinRefusal, report } from "../../../scripts/catalog-drift.mjs";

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

test("verification packs every package after a refusal and reports each one", () => {
  const packed = [];
  const refusals = packEach([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], (entry) => {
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

test("archive drift names the inlined repository file that changed since the pin", (t) => {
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

test("archive drift without an inlined source change points at the toolchain", (t) => {
  const { root, write, git, pinned, bundle } = repo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write("packages/protocol/src/unused.ts", "export const b = 2;\n");
  git("commit", "-qam", "unrelated");
  assert.equal(
    archiveDrift(root, join(root, "plugins/p"), [bundle], PIN),
    `no inlined source changed since ${pinned}; check dependency and toolchain versions, then repack`,
  );
});
