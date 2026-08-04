import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import {
  buildAstEdit,
  buildSgArgs,
  DEFAULT_CONFIG,
  parseSgMatches,
  readAstEditConfig,
  sgRunner,
} from "./index.js";
import {
  OPTIONAL_AST_GREP_TARGETS,
  astGrepInstallRemedy,
  installOptionalAstGrep,
  optionalAstGrepPath,
} from "./optional-tool.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  harness.cleanup();
});

const SEARCH = JSON.stringify({
  file: "src/a.ts",
  text: "console.log(value)",
  range: { start: { line: 2, column: 0 } },
});

function storedZip(name: string, data: Buffer): Buffer {
  const entry = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(entry.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(entry.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + entry.length, 12);
  end.writeUInt32LE(30 + entry.length + data.length, 16);
  return Buffer.concat([local, entry, data, central, entry, end]);
}

describe("sypi-ast-edit", () => {
  it("keeps optional target hashes explicit and never fetches without consent", async () => {
    expect(OPTIONAL_AST_GREP_TARGETS["darwin-arm64"]?.sha256).toMatch(/^[0-9a-f]{64}$/u);
    let calls = 0;
    const result = await installOptionalAstGrep({
      accepted: false,
      target: "darwin-arm64",
      fetch: async () => {
        calls += 1;
        throw new Error("must not fetch");
      },
    });
    expect(result).toEqual({ ok: false, message: "ast-grep optional install cancelled" });
    expect(calls).toBe(0);
  });

  it("installs only a checksum-verified optional artifact and leaves an offline remedy", async () => {
    const binary = Buffer.from("ast-grep fixture");
    const bytes = storedZip("release/ast-grep", binary);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const result = await installOptionalAstGrep({
      accepted: true,
      target: "darwin-arm64",
      root: harness.home,
      contract: { version: "fixture", asset: "fixture.zip", sha256: digest },
      fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes }),
    });
    expect(result.ok).toBe(true);
    const output = optionalAstGrepPath("darwin-arm64", harness.home) ?? "";
    expect(existsSync(output)).toBe(true);
    expect(readFileSync(output)).toEqual(binary);
    expect(astGrepInstallRemedy()).toContain("/ast-edit install");
  });

  it("uses named host settings and preserves the structural argv contract", () => {
    expect(readAstEditConfig(harness.ctx)).toEqual(DEFAULT_CONFIG);
    harness.scopedSettings.set("astEdit", { sgTimeoutMs: 5000, ignored: "host-owned" });
    expect(readAstEditConfig(harness.ctx)).toEqual({ sgTimeoutMs: 5000 });
    expect(buildSgArgs("apply", { pattern: "console.log($A)", rewrite: "log($A)" })).toEqual([
      "run",
      "--pattern",
      "console.log($A)",
      "--rewrite",
      "log($A)",
      "--update-all",
      "--json=stream",
      "--color",
      "never",
    ]);
  });

  it("keeps search and preview read-only while applying through public project authority", async () => {
    const calls: string[][] = [];
    await harness.load(
      buildAstEdit({
        run: async (args: readonly string[]) => {
          calls.push([...args]);
          return { stdout: SEARCH, stderr: "", code: 0 };
        },
      }),
    );

    const search = await harness.callTool("ast_edit", { op: "search", pattern: "console.log($A)" });
    expect(search.content[0]?.text).toContain("src/a.ts:3:1");

    harness.projectTrusted = false;
    const apply = await harness.callTool("ast_edit", {
      op: "apply",
      pattern: "console.log($A)",
      rewrite: "log($A)",
    });
    expect(apply.isError).toBe(true);
    expect(apply.content[0]?.text).toContain("requires a trusted project");
    expect(calls).toHaveLength(1);
  });

  it("passes structural preview options through ast-grep", async () => {
    const args = buildSgArgs("preview", {
      pattern: "if ($COND) { $CALL }",
      rewrite: "if ($COND) { await $CALL }",
      lang: "ts",
      paths: ["src"],
      globs: ["src/**/*.ts"],
    });
    expect(args).toEqual([
      "run",
      "--pattern",
      "if ($COND) { $CALL }",
      "--lang",
      "ts",
      "--rewrite",
      "if ($COND) { await $CALL }",
      "--color",
      "never",
      "--globs",
      "src/**/*.ts",
      "src",
    ]);
    expect(args).not.toContain("--update-all");
  });

  it("reports absent required binary without reaching host internals", async () => {
    await harness.load(
      buildAstEdit({ run: async () => ({ stdout: "", stderr: "not found", code: 127 }) }),
    );
    const result = await harness.callTool("ast_edit", { op: "search", pattern: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("/ast-edit install");
  });

  it("asks before optional installation and reports cancellation", async () => {
    await harness.load((await import("./index.js")).default);
    harness.queueConfirm(false);
    await harness.runCommand("ast-edit", "install");
    expect(harness.confirmations[0]?.title).toBe("install optional ast-grep");
    expect(harness.notifications.at(-1)?.message).toBe("ast-grep optional install cancelled");
  });

  it("runs a hermetic argv-only ast-grep executable through the shared host harness", async () => {
    const fake = join(harness.home, "ast-grep");
    writeFileSync(
      fake,
      `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(`${SEARCH}\n`)});\n`,
      "utf8",
    );
    chmodSync(fake, 0o755);
    await harness.load(buildAstEdit({ run: sgRunner(harness.pi, async () => fake) }));

    const result = await harness.callTool("ast_edit", { op: "search", pattern: "console.log($A)" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("1 match(es)");
  });

  it("ships no checkout or core import", () => {
    const source = readFileSync(new URL("./index.js", import.meta.url), "utf8");
    expect(source).toContain("@synthryn/sypi-coding-agent/extension-api");
    expect(source).not.toContain("../../");
    expect(source).not.toContain("child_process");
    expect(parseSgMatches(`[${SEARCH}]`)).toHaveLength(1);
  });
});
