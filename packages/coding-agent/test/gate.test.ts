import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  discoverGate,
  findGateRoot,
  findingFingerprint,
  parseGateOutput,
} from "../src/extension-api.ts";

/** Repo root resolved from this package-owned test, never from runner cwd. */
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

function tempRepo(): string {
  return mkdtempSync(join(tmpdir(), "sypi-gate-"));
}

describe("core/gate — discoverGate", () => {
  it("runs from package core without a root compatibility owner", () => {
    expect(existsSync(join(repoRoot, "core/gate.ts"))).toBe(false);
    expect(existsSync(join(repoRoot, "packages/coding-agent/src/core/gate.ts"))).toBe(true);
  });

  it("detects this repo's real gate as `npm run check`", () => {
    const gate = discoverGate(repoRoot);
    expect(gate.found).toBe(true);
    expect(gate.source).toBe("package.json");
    expect(gate.commands).toHaveLength(1);
    expect(gate.commands[0]?.label).toBe("npm run check");
    expect(gate.commands[0]?.command).toBe("npm");
    expect(gate.commands[0]?.args).toEqual(["run", "check"]);
  });

  it("reports no gate (not an error) for a repo that does not test", () => {
    const dir = tempRepo();
    // A package.json with only a non-gate script must not invent a gate.
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { build: "tsc" } }));
    const gate = discoverGate(dir);
    expect(gate.found).toBe(false);
    expect(gate.source).toBe("none");
    expect(gate.commands).toEqual([]);
    expect(gate.reason).toMatch(/no /i);
  });

  it("reports no gate for a bare directory", () => {
    expect(discoverGate(tempRepo()).found).toBe(false);
  });

  it("falls back to the test/lint/typecheck set when there is no `check`", () => {
    const dir = tempRepo();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { test: "vitest", typecheck: "tsc --noEmit" } }),
    );
    const gate = discoverGate(dir);
    expect(gate.found).toBe(true);
    expect(gate.source).toBe("package.json");
    // Preference order is typecheck > lint > test.
    expect(gate.commands.map((c) => c.label)).toEqual(["npm run typecheck", "npm run test"]);
  });

  it("honors the detected package manager", () => {
    const dir = tempRepo();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { check: "..." } }));
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");
    expect(discoverGate(dir).commands[0]?.label).toBe("pnpm run check");
  });

  it("tolerates a malformed package.json and reports no gate", () => {
    const dir = tempRepo();
    writeFileSync(join(dir, "package.json"), "{ not valid json");
    expect(discoverGate(dir).found).toBe(false);
  });

  it("discovers a Makefile `check` target when no package.json exists", () => {
    const dir = tempRepo();
    writeFileSync(join(dir, "Makefile"), "build:\n\ttsc\ncheck: build\n\tvitest run\n");
    const gate = discoverGate(dir);
    expect(gate.source).toBe("makefile");
    expect(gate.commands[0]?.label).toBe("make check");
  });

  it("does not mistake a `:=` variable for a Makefile target", () => {
    const dir = tempRepo();
    writeFileSync(join(dir, "Makefile"), "check := echo\nbuild:\n\ttsc\n");
    // No real gate target (`check` here is a variable, `build` is not a gate).
    expect(discoverGate(dir).found).toBe(false);
  });

  it("discovers a justfile recipe", () => {
    const dir = tempRepo();
    writeFileSync(join(dir, "justfile"), "build:\n    tsc\ntest:\n    vitest run\n");
    const gate = discoverGate(dir);
    expect(gate.source).toBe("justfile");
    expect(gate.commands[0]?.label).toBe("just test");
  });

  it("discovers a pre-commit config", () => {
    const dir = tempRepo();
    writeFileSync(join(dir, ".pre-commit-config.yaml"), "repos: []\n");
    const gate = discoverGate(dir);
    expect(gate.source).toBe("pre-commit");
    expect(gate.commands[0]?.label).toBe("pre-commit run --all-files");
  });
});

describe("core/gate — findGateRoot", () => {
  it("returns the nearest enclosing repo, not the session ceiling", () => {
    const workspace = tempRepo();
    const repo = join(workspace, "acme");
    const srcDir = join(repo, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { check: "..." } }));
    // Walking up from the file's dir finds acme/, not the workspace ceiling.
    expect(findGateRoot(srcDir, workspace)).toBe(repo);
  });

  it("stops at and includes the ceiling when the marker lives there", () => {
    const workspace = tempRepo();
    const srcDir = join(workspace, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(workspace, "Makefile"), "check:\n\ttrue\n");
    expect(findGateRoot(srcDir, workspace)).toBe(workspace);
  });

  it("returns undefined when no marker exists between the file and the ceiling", () => {
    const workspace = tempRepo();
    const srcDir = join(workspace, "a", "b");
    mkdirSync(srcDir, { recursive: true });
    expect(findGateRoot(srcDir, workspace)).toBeUndefined();
  });

  it("never climbs above the ceiling even when an ancestor has a marker", () => {
    const outer = tempRepo();
    writeFileSync(join(outer, "package.json"), JSON.stringify({ scripts: { check: "..." } }));
    const ceiling = join(outer, "workspace");
    const srcDir = join(ceiling, "sub");
    mkdirSync(srcDir, { recursive: true });
    // The marker is above the ceiling, so it must not be found.
    expect(findGateRoot(srcDir, ceiling)).toBeUndefined();
  });

  it("recognizes each marker kind (justfile, pre-commit)", () => {
    const just = tempRepo();
    writeFileSync(join(just, "justfile"), "test:\n    true\n");
    expect(findGateRoot(just, just)).toBe(just);

    const pc = tempRepo();
    writeFileSync(join(pc, ".pre-commit-config.yml"), "repos: []\n");
    expect(findGateRoot(pc, pc)).toBe(pc);
  });
});

describe("core/gate — parseGateOutput", () => {
  const tscOutput = [
    "core/gate.ts(12,5): error TS2345: Argument of type 'string' is not assignable.",
    "core/gate.ts(40,1): warning TS6133: 'x' is declared but never read.",
  ].join("\n");

  it("parses tsc diagnostics into normalized findings", () => {
    const { findings, ok } = parseGateOutput(tscOutput);
    expect(findings).toHaveLength(2);
    const [first, second] = findings;
    expect(first?.file).toBe("core/gate.ts");
    expect(first?.line).toBe(12);
    expect(first?.column).toBe(5);
    expect(first?.severity).toBe("error");
    expect(first?.ruleId).toBe("TS2345");
    expect(second?.severity).toBe("warning");
    // An error present with no exit code → not ok.
    expect(ok).toBe(false);
  });

  it("parses gcc/eslint style lines and a trailing [rule]", () => {
    const out = "src/a.js:3:10: error: Unexpected console statement [no-console]";
    const { findings } = parseGateOutput(out);
    expect(findings[0]?.ruleId).toBe("no-console");
    expect(findings[0]?.message).toBe("Unexpected console statement");
    expect(findings[0]?.line).toBe(3);
    expect(findings[0]?.column).toBe(10);
  });

  it("ignores unrecognized lines without throwing", () => {
    const out = "Running tests...\nAll good\n\n> vitest run";
    expect(parseGateOutput(out).findings).toEqual([]);
    expect(parseGateOutput(out).ok).toBe(true);
  });

  it("gives every finding a stable fingerprint across runs", () => {
    const a = parseGateOutput(tscOutput);
    const b = parseGateOutput(tscOutput);
    expect(a.findings.map((f) => f.fingerprint)).toEqual(b.findings.map((f) => f.fingerprint));
    expect(a.findings[0]?.fingerprint).not.toBe(a.findings[1]?.fingerprint);
  });

  it("keeps fingerprint identity when only the line number shifts", () => {
    const before = "core/gate.ts(12,5): error TS2345: bad arg";
    const after = "core/gate.ts(99,5): error TS2345: bad arg";
    const fpBefore = parseGateOutput(before).findings[0]?.fingerprint;
    const fpAfter = parseGateOutput(after).findings[0]?.fingerprint;
    expect(fpBefore).toBeDefined();
    expect(fpBefore).toBe(fpAfter);
  });

  it("relativizes absolute paths so fingerprints do not depend on cwd", () => {
    const abs = "/some/where/repo/core/gate.ts(1,1): error TS1005: ';' expected.";
    const rel = "core/gate.ts(1,1): error TS1005: ';' expected.";
    const withCwd = parseGateOutput(abs, { cwd: "/some/where/repo" });
    const plain = parseGateOutput(rel);
    expect(withCwd.findings[0]?.file).toBe("core/gate.ts");
    expect(withCwd.findings[0]?.fingerprint).toBe(plain.findings[0]?.fingerprint);
  });

  it("lets exitCode override the inferred ok state", () => {
    // Warnings only, but the gate failed (warnings-as-errors).
    const out = "core/gate.ts(1,1): warning TS6133: 'x' unused.";
    expect(parseGateOutput(out).ok).toBe(true);
    expect(parseGateOutput(out, { exitCode: 1 }).ok).toBe(false);
    expect(parseGateOutput(tscOutput, { exitCode: 0 }).ok).toBe(true);
  });

  it("exposes a stable fingerprint helper decoupled from line/column", () => {
    const base = { file: "a.ts", severity: "error" as const, ruleId: "TS1", message: "boom" };
    // Pinned sha256("a.ts error TS1 boom") prefix: fingerprints outlive a process
    // (baselines), so the value itself is the contract.
    expect(findingFingerprint(base)).toBe("ddf25e4c5aeed89e");
    expect(findingFingerprint(base)).not.toBe(findingFingerprint({ ...base, message: "other" }));
  });
});
