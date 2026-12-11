import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

async function withArchive(run) {
  const root = mkdtempSync(join(tmpdir(), "sypi-setup-archives-"));
  try {
    const scripts = join(root, "scripts");
    const bundle = join(root, "bundle");
    mkdirSync(scripts);
    mkdirSync(join(bundle, "packages"), { recursive: true });
    const setup = join(scripts, "setup.mjs");
    copyFileSync(new URL("../../../scripts/setup.mjs", import.meta.url), setup);
    copyFileSync(
      new URL("../../../scripts/plugin-deps.mjs", import.meta.url),
      join(scripts, "plugin-deps.mjs"),
    );
    const { materialize, PINS } = await import(pathToFileURL(setup).href);
    const bytes = Buffer.from("verified archive payload");
    const entry = {
      name: "sytui",
      archive: "packages/sytui-test.tgz",
      bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    const source = join(bundle, entry.archive);
    writeFileSync(source, bytes);
    const prepare = (pin) => materialize(bundle, { packages: [entry] }, pin);
    await run({ root, source, bytes, prepare, PINS });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void test("materialization refuses source bytes changed after entry verification", async () => {
  await withArchive(({ root, source, bytes, prepare }) => {
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    writeFileSync(source, changed);
    assert.throws(prepare, /SyTUI archive does not match manifest/u);
    const cache = join(root, ".cache", "sytui");
    assert.deepEqual(
      readdirSync(cache, { recursive: true }).filter((path) => path.endsWith(".tgz")),
      [],
    );
  });
});

void test("materialization publishes exact verified bytes and source mode through a regular symlink", async () => {
  await withArchive(({ source, bytes, prepare }) => {
    const original = `${source}.original`;
    writeFileSync(original, bytes);
    chmodSync(original, 0o751);
    rmSync(source);
    symlinkSync(original, source);
    const destination = join(prepare(), "sytui-test.tgz");
    assert.deepEqual(readFileSync(destination), bytes);
    assert.equal(statSync(destination).mode & 0o777, 0o751);
  });
});

void test("materialization preserves matching prepared bytes and mode", async () => {
  await withArchive(({ bytes, prepare }) => {
    const destination = join(prepare(), "sytui-test.tgz");
    chmodSync(destination, 0o600);
    const before = statSync(destination);
    assert.equal(join(prepare(), "sytui-test.tgz"), destination);
    assert.deepEqual(readFileSync(destination), bytes);
    assert.equal(statSync(destination).mode & 0o777, 0o600);
    assert.equal(statSync(destination).ino, before.ino);
  });
});

void test("materialization refuses to overwrite conflicting prepared bytes", async () => {
  await withArchive(({ prepare }) => {
    const destination = join(prepare(), "sytui-test.tgz");
    const conflicting = Buffer.from("different prepared archive");
    writeFileSync(destination, conflicting);
    assert.throws(prepare, /refusing to overwrite a different prepared archive/u);
    assert.deepEqual(readFileSync(destination), conflicting);
  });
});

for (const operation of ["writeFileSync", "fchmodSync"]) {
  void test(`materialization cleans staging after ${operation} failure and permits retry`, async () => {
    await withArchive(({ root, bytes, prepare }) => {
      const original = fs[operation];
      let failed = false;
      fs[operation] = (fd, value) => {
        if (operation === "writeFileSync") original(fd, value.subarray(0, 3));
        assert.equal(fs.fstatSync(fd).size, operation === "writeFileSync" ? 3 : bytes.length);
        failed = true;
        throw new Error("injected archive I/O failure");
      };
      syncBuiltinESMExports();
      try {
        assert.throws(prepare, /injected archive I\/O failure/u);
        assert.equal(failed, true);
      } finally {
        fs[operation] = original;
        syncBuiltinESMExports();
      }
      const cacheEntries = readdirSync(join(root, ".cache", "sytui"), { recursive: true });
      assert.equal(
        cacheEntries.some((path) => path.endsWith(".tgz") || path.includes(".prepare-")),
        false,
      );
      const destination = join(prepare(), "sytui-test.tgz");
      assert.deepEqual(readFileSync(destination), bytes);
    });
  });
}

void test("materialization leaves a concurrently published destination untouched", async () => {
  await withArchive(({ root, prepare }) => {
    const original = fs.linkSync;
    const concurrent = Buffer.from("concurrent prepared archive");
    let destination;
    fs.linkSync = (source, target) => {
      destination = target;
      writeFileSync(target, concurrent, { flag: "wx" });
      return original(source, target);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(prepare, { code: "EEXIST" });
    } finally {
      fs.linkSync = original;
      syncBuiltinESMExports();
    }
    assert.deepEqual(readFileSync(destination), concurrent);
    assert.equal(
      readdirSync(join(root, ".cache", "sytui"), { recursive: true }).some((path) =>
        path.includes(".prepare-"),
      ),
      false,
    );
  });
});

void test("the pinned SyTUI set lands under its source revision and only its own packages", async () => {
  await withArchive(({ bytes, prepare, PINS }) => {
    const [single] = PINS;
    assert.equal(PINS.length, 1);
    assert.deepEqual([...single.packages], ["sytui"]);
    const target = prepare(single);
    assert.ok(target.endsWith(join(".cache", "sytui", single.revision, "packages")), target);
    assert.deepEqual(readFileSync(join(target, "sytui-test.tgz")), bytes);
    const other = { ...single, revision: "f".repeat(40), packages: new Set(["other"]) };
    assert.deepEqual(readdirSync(prepare(other)), []);
  });
});
