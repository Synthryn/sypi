import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";

test("packed spec entrypoint imports from a clean consumer", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "sytui-spec-pack-"));
  const cache = await mkdtemp(join(tmpdir(), "sytui-spec-cache-"));
  const environment = { ...process.env, npm_config_cache: cache };

  try {
    const packOutput = execFileSync(
      NPM_COMMAND,
      ["pack", "--json", "--pack-destination", workspace],
      {
        cwd: PACKAGE_ROOT,
        encoding: "utf8",
        env: environment,
      },
    );
    const packed = JSON.parse(packOutput);
    assert.ok(Array.isArray(packed));
    const tarball = packed[0]?.filename;
    assert.equal(typeof tarball, "string");

    const consumer = join(workspace, "consumer");
    execFileSync(
      NPM_COMMAND,
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--offline",
        "--prefix",
        consumer,
        join(workspace, tarball),
      ],
      { cwd: PACKAGE_ROOT, env: environment, stdio: "ignore" },
    );

    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          'import { SYTUI_CORE_REVISION, getContractSchemaDocument } from "@sytui/spec";',
          'if (SYTUI_CORE_REVISION !== "0.5") process.exit(1);',
          'if (getContractSchemaDocument("SceneSnapshot").$schema !== "https://json-schema.org/draft/2020-12/schema") process.exit(1);',
        ].join("\n"),
      ],
      { cwd: consumer, env: environment, stdio: "ignore" },
    );
  } finally {
    await rm(workspace, { force: true, recursive: true });
    await rm(cache, { force: true, recursive: true });
  }
});
