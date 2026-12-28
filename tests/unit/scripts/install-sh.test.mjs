import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const INSTALLER = fileURLToPath(new URL("../../../packaging/install.sh", import.meta.url));

/** Runs the installer with a mocked system; returns the result and the npm command lines. */
function install(args, { os = "Darwin", arch = "arm64", glibc = true, env = {}, ...fail } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "sypi-install-sh-"));
  try {
    const log = join(directory, "npm.log");
    const tool = (name, body) => {
      const path = join(directory, name);
      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);
    };
    tool("uname", `[ "$1" = -s ] && echo ${os} || echo ${arch}`);
    tool("getconf", `exit ${glibc ? 0 : 1}`);
    // `node -e` is the installer's native-library check.
    tool("node", `[ "$1" = -e ] && exit ${fail.native ? 1 : 0}\necho v0.0.0`);
    // An install also leaves the command the installer runs afterwards.
    tool(
      "npm",
      `echo "$@" >> '${log}'
[ "$1" = install ] || exit 0
${fail.npm ? `echo '${fail.npm}' >&2; exit 1` : ""}
mkdir -p "$4/bin"
printf '#!/bin/sh\\necho 0.0.0\\n' > "$4/bin/sypi"
chmod +x "$4/bin/sypi"`,
    );
    const result = spawnSync("/bin/sh", [INSTALLER, ...args], {
      encoding: "utf8",
      env: { PATH: `${directory}:/usr/bin:/bin`, HOME: directory, ...env },
    });
    let commands = [];
    try {
      commands = readFileSync(log, "utf8").trim().split("\n");
    } catch {
      // npm never ran.
    }
    return { ...result, commands, home: directory };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const installLine = (prefix, spec) =>
  `install --global --prefix ${prefix} --engine-strict --no-audit --no-fund @synthryn/sypi@${spec}`;

void test("installs the chosen channel or version into the user prefix", () => {
  for (const [args, spec] of [
    [[], "latest"],
    [["--channel", "next"], "next"],
    [["--version", "v0.1.0-alpha.1"], "0.1.0-alpha.1"],
  ]) {
    const run = install(args);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.commands, [installLine(join(run.home, ".local"), spec)]);
    assert.match(run.stdout, /is not on your PATH/u);
  }
});

void test("uses SYPI_PREFIX and uninstalls from it", () => {
  const env = { SYPI_PREFIX: join(tmpdir(), `sypi-prefix-${process.pid}`) };
  try {
    assert.deepEqual(install([], { env }).commands, [installLine(env.SYPI_PREFIX, "latest")]);
    assert.deepEqual(install(["--uninstall"], { env }).commands, [
      `uninstall --global --prefix ${env.SYPI_PREFIX} @synthryn/sypi`,
    ]);
  } finally {
    rmSync(env.SYPI_PREFIX, { recursive: true, force: true });
  }
});

void test("refuses bad arguments before npm runs", () => {
  for (const args of [
    ["--channel", "beta"],
    ["--channel"],
    ["--version", "latest"],
    ["--version", "https://example.com/x.tgz"],
    ["--version", "1.2.3/../x"],
    ["--prefix", "/usr"],
  ]) {
    const run = install(args);
    assert.equal(run.status, 2, `${args.join(" ")}: ${run.stderr}`);
    assert.deepEqual(run.commands, []);
  }
});

void test("refuses unsupported systems before npm runs", () => {
  for (const [system, message] of [
    [{ os: "MINGW64_NT" }, /unsupported system/u],
    [{ os: "Linux", arch: "riscv64" }, /unsupported processor/u],
    [{ os: "Linux", arch: "x86_64", glibc: false }, /needs glibc/u],
  ]) {
    const run = install([], system);
    assert.equal(run.status, 1);
    assert.match(run.stderr, message);
    assert.deepEqual(run.commands, []);
  }
  assert.equal(install([], { os: "Linux", arch: "aarch64" }).status, 0);
});

void test("names Node only for an engine error and says nothing was installed", () => {
  const engine = install([], { npm: "npm error code EBADENGINE" });
  assert.equal(engine.status, 1);
  assert.match(engine.stderr, /nothing was installed: this Node\.js, v0\.0\.0, is not supported/u);
  const other = install([], { npm: "npm error code ENOTFOUND" });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /ENOTFOUND[\s\S]*nothing was installed/u);
  assert.doesNotMatch(other.stderr, /Node\.js/u);
});

void test("fails when the native library does not load", () => {
  const run = install([], { native: true });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /native library does not load/u);
});

void test("refuses a relative prefix before npm runs", () => {
  const run = install([], { env: { SYPI_PREFIX: "tools" } });
  assert.equal(run.status, 2, run.stderr);
  assert.deepEqual(run.commands, []);
});

void test("the Homebrew formula starts both commands on Homebrew's Node with the entry's flags", () => {
  const formula = readFileSync(
    new URL("../../../packaging/homebrew/sypi.rb.tmpl", import.meta.url),
    "utf8",
  );
  const manifest = JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(Object.keys(manifest.bin), ["sypi", "sypi-runtime"]);
  for (const [command, built] of Object.entries(manifest.bin)) {
    const source = built.replace("./dist/", "../../../").replace(/\.js$/u, ".ts");
    const [shebang] = readFileSync(new URL(source, import.meta.url), "utf8").split("\n");
    const flags = shebang.split(" ").filter((part) => part.startsWith("--"));
    const line = [command, built.slice(2), ...flags];
    assert.ok(formula.includes(`"${line.join('", "')}"`), `${command}: ${line.join(" ")}`);
  }
});
