import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  cutChangelog,
  driftedFiles,
  nextVersion,
  releaseNotes,
  setVersion,
} from "../../../scripts/version.mjs";

const next = (...tags) => nextVersion(tags, "20261221");

void test("the nightly version sorts after the latest production tag", () => {
  assert.equal(next(), "0.1.0-alpha.0.next.20261221");
  // Old beta and nightly-shaped tags never count.
  assert.equal(next("v0.6.0-beta.20260816.6a00fcae", ""), "0.1.0-alpha.0.next.20261221");
  assert.equal(next("v0.1.0-alpha.2", "v0.1.0-alpha.10"), "0.1.0-alpha.10.next.20261221");
  assert.equal(next("v0.1.0", "v0.1.0-alpha.3"), "0.1.1-next.20261221");
  assert.equal(next("v0.1.0", "v0.2.0-alpha.1"), "0.2.0-alpha.1.next.20261221");
  assert.throws(() => nextVersion([], "2026-12-21"), /YYYYMMDD/u);
});

void test("set rewrites every versioned manifest and check reports drift", () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-version-"));
  const write = (file, value) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), `${JSON.stringify(value, null, 2)}\n`);
  };
  const json = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
  try {
    write("package.json", { name: "@synthryn/sypi", version: "0.1.0" });
    write("apps/sypi/package.json", { name: "sypi-app", version: "0.0.0" });
    write("plugins/git/package.json", {
      version: "0.1.0",
      scripts: { pack: "tar -czf sypi-git-0.1.0.tgz ." },
      devDependencies: {
        "@synthryn/sypi": "file:../../.cache/package/synthryn-sypi-0.1.0.tgz",
      },
    });
    write("plugins/git/sypi-plugin.json", {
      manifestVersion: 1,
      identity: { id: "git", version: "0.1.0" },
    });
    write("catalog/packages.json", {
      packages: [{ id: "git", version: "0.1.0", manifestSha256: "sha256:old" }],
    });
    assert.deepEqual(driftedFiles(root), ["apps/sypi/package.json"]);

    setVersion(root, "0.2.0-alpha.1");
    assert.deepEqual(driftedFiles(root), []);
    assert.equal(json("apps/sypi/package.json").version, "0.2.0-alpha.1");
    assert.equal(json("plugins/git/sypi-plugin.json").identity.version, "0.2.0-alpha.1");
    const plugin = json("plugins/git/package.json");
    assert.equal(plugin.scripts.pack, "tar -czf sypi-git-0.2.0-alpha.1.tgz .");
    assert.match(plugin.devDependencies["@synthryn/sypi"], /synthryn-sypi-0\.2\.0-alpha\.1\.tgz$/u);
    const [entry] = json("catalog/packages.json").packages;
    assert.equal(entry.version, "0.2.0-alpha.1");
    assert.notEqual(entry.manifestSha256, "sha256:old");
    assert.throws(() => setVersion(root, "v1"), /Not a version/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("a release dates the written Unreleased notes and publishes exactly them", () => {
  const written =
    "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- A thing.\n\n## [0.1.0]\n\n- Old.\n";
  const cut = cutChangelog(written, "0.2.0", "2026-12-27");
  assert.equal(releaseNotes(cut, "0.2.0"), "### Fixed\n\n- A thing.");
  assert.equal(releaseNotes(cut, "0.1.0"), "- Old.");
  assert.match(cut, /## \[Unreleased\]\n\n## \[0\.2\.0\]/u);
  assert.throws(() => cutChangelog(cut, "0.3.0", "2026-12-28"), /no notes for Unreleased/u);
  assert.throws(() => cutChangelog(written, "0.1.0", "2026-12-28"), /already there/u);
});
