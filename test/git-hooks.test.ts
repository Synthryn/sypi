/**
 * Wiring parity for the local commit hooks: installation is explicit, hooks
 * stay executable, and the commit gate remains narrower than repository CI.
 */
import { execFileSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GATE_STAGES, directStages } from "../tooling/gate-stages.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_PATH = "scripts/git-hooks";
const HOOKS = ["pre-commit", "commit-msg"];

type Manifest = { scripts?: Record<string, string> };

const scripts =
  (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest).scripts ?? {};

const hookSource = (name: string): string => readFileSync(join(ROOT, HOOKS_PATH, name), "utf8");

describe("git hooks", () => {
  it("installs hooks only on explicit request and never builds during startup", () => {
    expect(scripts["prepare"]).toBeUndefined();
    expect(scripts["hooks:install"]).toBe("node scripts/install-git-hooks.mjs");
    expect(scripts["start"]).toBe("node packages/coding-agent/dist/cli.js");
    expect(scripts["build"]).toBe("npm run build:extensions && npm run build:packages");
  });

  it("keeps every hook executable", () => {
    for (const hook of HOOKS) {
      expect(() => accessSync(join(ROOT, HOOKS_PATH, hook), constants.X_OK), hook).not.toThrow();
    }
  });

  it("does not advertise bypassing repository verification", () => {
    for (const hook of HOOKS) {
      expect(hookSource(hook), `${hook} must not normalize skipping verification`).not.toContain(
        "--no-verify",
      );
    }
  });

  it("passes hook syntax checking", () => {
    for (const hook of HOOKS) {
      expect(
        () =>
          hook === "pre-commit"
            ? execFileSync("sh", ["-n", join(ROOT, HOOKS_PATH, hook)], { stdio: "ignore" })
            : execFileSync(process.execPath, ["--check", join(ROOT, HOOKS_PATH, hook)], {
                stdio: "ignore",
              }),
        hook,
      ).not.toThrow();
    }
  });
});

describe("green gate", () => {
  it("runs the complete release gate in one fail-fast chain", () => {
    const check = scripts["check"] ?? "";
    for (const step of GATE_STAGES) {
      expect(scripts[step], `missing script: ${step}`).toBeTypeOf("string");
    }
    // The gate stays one fail-fast chain; the leaf stages it used to name
    // inline now run under the check:static / check:tests parallel groups.
    expect(check.split(" && ")).toEqual(
      ["build:packages", "check:extensions", "check:static", "check:tests"].map(
        (step) => `npm run ${step}`,
      ),
    );
    const covered = new Set<string>(GATE_STAGES);
    covered.delete("build:packages");
    const grouped = new Set<string>();
    for (const group of ["check:static", "check:tests"]) {
      for (const stage of directStages(scripts[group] ?? "")) grouped.add(stage);
    }
    expect([...grouped].toSorted()).toEqual([...covered].toSorted());
  });

  it("is the command CI runs, so local and CI verdicts cannot diverge", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toMatch(/^      - run: npm run check$/mu);
  });

  it("runs the credentialless gate on pull requests and protected branch pushes only", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toMatch(/^  pull_request:\n  push:\n    branches: \[dev, master\]$/mu);
    expect(workflow).not.toContain("npm publish");
    expect(workflow).not.toContain("git push");
    expect(workflow).not.toContain("contents: write");
  });

  it("fails closed when the required check job is skipped or cancelled", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toMatch(
      /\n  gate:\n    name: green gate\n    needs: \[scope, check, model_catalog\]\n    if: always\(\)/u,
    );
    expect(workflow).toContain("- name: require successful check receipt");
    expect(workflow).toContain("CHECK_RESULT: ${{ needs.check.result }}");
    expect(workflow).toContain('run: test "$CHECK_RESULT" = success');
    expect(workflow).toContain("- name: require successful model catalog receipt");
    expect(workflow).toContain("MODEL_CATALOG_RESULT: ${{ needs.model_catalog.result }}");
  });

  it("keeps credentialless three-OS checks cost-gated and isolated", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toContain("permissions:\n  contents: read");
    expect(workflow).not.toMatch(/^  SYPI_CODING_AGENT_DIR:/mu);
    expect(
      workflow.match(/^          SYPI_CODING_AGENT_DIR: \$\{\{ runner\.temp \}\}\/sypi-state$/gmu),
    ).toHaveLength(3);
    expect(workflow).toContain('GIT_TERMINAL_PROMPT: "0"');
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).not.toContain("secrets.");
    expect(workflow).not.toContain("github.token");
    expect(workflow).toContain('["ubuntu-latest","macos-latest","windows-latest"]');
    expect(workflow).toContain("|| '[\"ubuntu-latest\"]'");
    expect(workflow).toContain("fail-fast: false");
  });

  it("reserves the expensive matrix for master and explicit dispatch", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toContain("github.event_name == 'push' && github.ref == 'refs/heads/master'");
    expect(workflow).toContain("github.event_name == 'workflow_dispatch' && inputs.full_matrix");
    expect(workflow).toContain("|| '[\"ubuntu-latest\"]'");
  });
});
