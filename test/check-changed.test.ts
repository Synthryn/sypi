import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "check-changed.mjs");

function runCheck(...paths: string[]) {
  return spawnSync(process.execPath, [SCRIPT, "--", ...paths], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

describe("fast changed-file check", () => {
  it("is a separate command from the full release gate", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(manifest.scripts?.["check:fast"]).toBe("node scripts/check-changed.mjs");
    expect(readFileSync(SCRIPT, "utf8")).not.toContain("npm run check");
  });

  it("leaves SyTUI-only paths to the SyTUI gate", () => {
    const result = runCheck("packages/sytui-core/src/index.ts");
    expect(result.status).toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("no non-SyTUI changed files");
  });

  it("keeps the SyTUI umbrella package out of the fast gate", () => {
    const script = readFileSync(SCRIPT, "utf8");
    expect(script).toContain('path.startsWith("packages/sytui/")');
    expect(script).not.toContain("shell: true");
  });

  it("runs root tooling tests instead of reporting no changed tests", () => {
    const result = runCheck("tooling/board-report.test.ts");
    expect(result.status).toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain(
      "running vitest run --config vitest.config.ts tooling/board-report.test.ts",
    );
  });

  it("runs extension test.ts files instead of skipping them", () => {
    const result = runCheck("packages/extensions/core/sypi-ask/test.ts");
    expect(result.status).toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain(
      "running vitest run --config vitest.optional-packages.config.ts packages/extensions/core/sypi-ask/test.ts",
    );
  });
});
