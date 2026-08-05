/**
 * Wiring parity for the local commit hooks: `prepare` arms them on
 * every install, they stay executable, and the gate they run stays a strict
 * subset of `npm run check` so a passing hook never contradicts CI.
 */
import { execFileSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_PATH = "scripts/git-hooks";
const HOOKS = ["pre-commit", "commit-msg"];

type Manifest = { scripts?: Record<string, string> };

const scripts =
  (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest).scripts ?? {};

const GREEN_GATE_STAGES = [
  "build:packages",
  "typecheck",
  "typecheck:packages",
  "lint",
  "format:check",
  "boundaries",
  "commands",
  "spec:check",
  "profile:readers",
  "package-gate-policy",
  "color-literals",
  "test",
  "test:optional-packages",
  "test:packages",
] as const;

const hookSource = (name: string): string => readFileSync(join(ROOT, HOOKS_PATH, name), "utf8");

function git(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv): void {
  execFileSync("git", ["-C", cwd, ...args], { env, stdio: "ignore" });
}

function writeHookBinary(root: string, name: string): void {
  const path = join(root, "node_modules", ".bin", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '#!/usr/bin/env sh\nprintf \'%s\\n\' "$PWD" >> "$HOOK_CWD"\n');
  chmodSync(path, 0o755);
}

describe("git hooks", () => {
  it("installs itself on dependency install", () => {
    expect(scripts["prepare"]).toBe("node scripts/install-git-hooks.mjs");
    const installer = readFileSync(join(ROOT, "scripts/install-git-hooks.mjs"), "utf8");
    expect(installer).toContain(`const HOOKS_PATH = "${HOOKS_PATH}"`);
  });

  it("keeps every hook executable", () => {
    for (const hook of HOOKS) {
      expect(() => accessSync(join(ROOT, HOOKS_PATH, hook), constants.X_OK), hook).not.toThrow();
    }
  });

  it("runs lint and format, and no slower check, in pre-commit", () => {
    const source = hookSource("pre-commit");
    expect(source).toContain("oxlint");
    expect(source).toContain("oxfmt");
    for (const slow of ["tsc", "vitest", "check-boundaries"]) {
      expect(source, `pre-commit must stay fast: ${slow}`).not.toContain(slow);
    }
  });

  it("does not advertise bypassing repository verification", () => {
    for (const hook of HOOKS) {
      expect(hookSource(hook), `${hook} must not normalize skipping verification`).not.toContain(
        "--no-verify",
      );
    }
  });

  it("passes shell syntax checking", () => {
    for (const hook of HOOKS) {
      expect(
        () => execFileSync("sh", ["-n", join(ROOT, HOOKS_PATH, hook)], { stdio: "ignore" }),
        hook,
      ).not.toThrow();
    }
  });

  it("runs the shared hook from the committing worktree", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "sypi-hook-worktree-"));
    const primary = join(sandbox, "primary");
    const worker = join(sandbox, "worker");
    const hooks = join(sandbox, "hooks");
    const captured = join(sandbox, "cwd.log");
    try {
      mkdirSync(primary);
      git(primary, ["init"]);
      git(primary, ["config", "user.email", "test@example.invalid"]);
      git(primary, ["config", "user.name", "hook test"]);
      writeFileSync(join(primary, "tracked.txt"), "base\n");
      git(primary, ["add", "tracked.txt"]);
      git(primary, ["commit", "-m", "base"]);

      mkdirSync(hooks);
      writeFileSync(join(hooks, "pre-commit"), hookSource("pre-commit"));
      chmodSync(join(hooks, "pre-commit"), 0o755);
      git(primary, ["config", "core.hooksPath", hooks]);
      git(primary, ["worktree", "add", "-b", "worker", worker]);
      writeHookBinary(worker, "oxlint");
      writeHookBinary(worker, "oxfmt");
      writeFileSync(join(worker, "worker.txt"), "worker\n");
      git(worker, ["add", "worker.txt"]);
      git(worker, ["commit", "-m", "worker"], { ...process.env, HOOK_CWD: captured });

      expect(readFileSync(captured, "utf8").trim().split("\n")).toEqual([
        realpathSync(worker),
        realpathSync(worker),
      ]);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

describe("green gate", () => {
  it("runs the complete release gate in one fail-fast chain", () => {
    const check = scripts["check"] ?? "";
    for (const step of GREEN_GATE_STAGES) {
      expect(scripts[step], `missing script: ${step}`).toBeTypeOf("string");
    }
    // The gate stays one fail-fast chain; the leaf stages it used to name
    // inline now run under the check:static / check:tests parallel groups.
    expect(check.split(" && ")).toEqual(
      ["build:packages", "check:extensions", "check:static", "check:tests"].map(
        (step) => `npm run ${step}`,
      ),
    );
    const covered = new Set<string>(GREEN_GATE_STAGES);
    covered.delete("build:packages");
    const grouped = new Set<string>();
    for (const group of ["check:static", "check:tests"]) {
      const body = scripts[group] ?? "";
      for (const match of body.matchAll(/\bnpm run (\S+)/gu)) {
        const invoked = match[1];
        if (invoked !== undefined) grouped.add(invoked);
      }
      const parallel = /run-parallel\.mjs(?: --limit \d+)? ([\w:-]+(?: [\w:-]+)*)/u.exec(body);
      const parallelStages = parallel?.[1];
      if (parallelStages !== undefined) {
        parallelStages.split(" ").forEach((stage) => grouped.add(stage));
      }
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
      /\n  gate:\n    name: green gate\n    needs: check\n    if: always\(\)/u,
    );
    expect(workflow).toContain("- name: require successful check receipt");
    expect(workflow).toContain("CHECK_RESULT: ${{ needs.check.result }}");
    expect(workflow).toContain('run: test "$CHECK_RESULT" = success');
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
