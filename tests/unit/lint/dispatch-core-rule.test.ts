import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const FIXTURES: Record<string, { code: string; findings: number }> = {
  "marked.ts": { code: "ctx.dispatchCore(f, 'user', s, c, true);", findings: 0 },
  "marked-optional.ts": { code: "ctx.dispatchCore?.(f, 'user', s, c, true);", findings: 0 },
  "destructured.ts": {
    code: "const { dispatchCore } = ctx; dispatchCore(f, 'user', s, c, true);",
    findings: 0,
  },
  "unmarked.ts": { code: "ctx.dispatchCore(f, 'user', s, c);", findings: 1 },
  "forwarded-flag.ts": { code: "ctx.dispatchCore(f, 'user', s, c, reentry);", findings: 1 },
  "unmarked-destructured.ts": {
    code: "const { dispatchCore } = ctx; dispatchCore(f, 'user', s, c);",
    findings: 1,
  },
  "unmarked-element.ts": { code: "ctx['dispatchCore'](f, 'user', s, c);", findings: 1 },
  "aliased.ts": { code: "const go = ctx.dispatchCore; go(f, 'user', s, c, true);", findings: 1 },
  "renamed.ts": { code: "const { dispatchCore: go } = ctx; go(f, 'user', s, c);", findings: 1 },
  "passed-on.ts": { code: "const { dispatchCore } = ctx; run(dispatchCore);", findings: 1 },
  "stored.ts": { code: "run({ dispatchCore });", findings: 1 },
  "called-through.ts": { code: "ctx.dispatchCore.call(ctx, f, 'user', s, c, true);", findings: 1 },
};

it("the dispatchCore rule accepts only marked re-entries and flags every unmarked call or alias", () => {
  const directory = mkdtempSync(join(tmpdir(), "dispatch-core-rule-"));
  try {
    const config = join(directory, "oxlintrc.json");
    writeFileSync(
      config,
      JSON.stringify({
        categories: { correctness: "off" },
        plugins: [],
        jsPlugins: [resolve("scripts/lint/dispatch-core.mjs")],
        rules: { "dispatch-core/marked-reentry": "error" },
      }),
    );
    for (const [name, { code }] of Object.entries(FIXTURES))
      writeFileSync(join(directory, name), `${code}\n`);
    const result = spawnSync(
      process.execPath,
      [
        resolve("node_modules/oxlint/bin/oxlint"),
        "--config",
        config,
        "--format",
        "json",
        directory,
      ],
      { encoding: "utf8" },
    );
    const diagnostics = (JSON.parse(result.stdout) as { diagnostics: { filename: string }[] })
      .diagnostics;
    const found = Object.fromEntries(
      Object.keys(FIXTURES).map((name) => [
        name,
        diagnostics.filter((diagnostic) => diagnostic.filename.endsWith(`/${name}`)).length,
      ]),
    );
    expect(found).toEqual(
      Object.fromEntries(Object.entries(FIXTURES).map(([name, { findings }]) => [name, findings])),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
