import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../test/harness.ts";
import {
  buildAstEdit,
  buildSgArgs,
  DEFAULT_CONFIG,
  parseSgMatches,
  readAstEditConfig,
  sgRunner,
} from "./index.js";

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

describe("sypi-ast-edit", () => {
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

  it("reports absent required binary without reaching host internals", async () => {
    await harness.load(
      buildAstEdit({ run: async () => ({ stdout: "", stderr: "not found", code: 127 }) }),
    );
    const result = await harness.callTool("ast_edit", { op: "search", pattern: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("ast-grep not found on PATH");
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
