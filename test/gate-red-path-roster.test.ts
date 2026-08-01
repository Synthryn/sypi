/**
 * Red-path evidence for every declared enforcement gate and every named stage
 * of the release check.  The enforcement roster remains the source of truth;
 * this map is deliberately only its executable-test evidence.  Adding a gate
 * without an adversarial test therefore breaks this meta-gate.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ENFORCEMENT_GATES } from "../core/enforcement-gates.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface RedPathProof {
  readonly test: string;
  readonly title: string;
}

const ENFORCEMENT_RED_PATHS: Readonly<Record<string, RedPathProof>> = {
  "authority.subagent-ceiling": {
    test: "packages/coding-agent/test/tool-authority.test.ts",
    title: "rejects a tool the child was not granted, before any decider runs",
  },
  "authority.decider-failure": {
    test: "packages/coding-agent/test/tool-authority.test.ts",
    title: "treats a decider that throws as not having said yes",
  },
  "authority-loopguard.budget-cap": {
    test: "packages/coding-agent/test/loop-guard.test.ts",
    title: "halts all tools once the active profile budget is reached",
  },
  "authority-loopguard.repeat-cycle": {
    test: "packages/coding-agent/test/loop-guard.test.ts",
    title: "blocks the configured repeat and resets with its session authority",
  },
  "project-write.authorization": {
    test: "packages/coding-agent/test/project-write-authority.test.ts",
    title: "fails closed when explicit authority rejects a target",
  },
  "ast-edit.project-write-authorization": {
    test: "extensions/sypi-ast-edit/test.ts",
    title: "op:apply refuses an untrusted project before spawning ast-grep",
  },
  "permissions.ruleset-deny": {
    test: "extensions/sypi-permissions/test.ts",
    title: "allows allow-rules and blocks deny-rules",
  },
  "permissions.catastrophic-floor": {
    test: "extensions/sypi-permissions/test.ts",
    title: "keeps the catastrophic floor above that fallback",
  },
  "permissions.learned-deny": {
    test: "extensions/sypi-permissions/test.ts",
    title: "a learned deny can NEVER be re-approved by an autonomous posture",
  },
  "permissions.quarantine-egress": {
    test: "extensions/sypi-permissions/test.ts",
    title: "judges a rewrite into egress against the armed quarantine",
  },
  "permissions.owner-denied": {
    test: "extensions/sypi-permissions/test.ts",
    title: "still hard-blocks an explicit deny rule for a subagent",
  },
  "permissions.user-denied": {
    test: "extensions/sypi-permissions/test.ts",
    title: "'deny once' blocks without persisting",
  },
  "permissions.unanswerable": {
    test: "extensions/sypi-permissions/test.ts",
    title: "denies by default when headless (no UI)",
  },
  "sandbox.shadow-user-denied": {
    test: "extensions/sypi-sandbox/test.ts",
    title: "with approval on-request, a human block stops the command",
  },
  "sandbox.enforce-boundary": {
    test: "extensions/sypi-sandbox/test.ts",
    title: "blocks when the human declines the escalation",
  },
  "scope.read-before-edit": {
    test: "extensions/sypi-scope/test.ts",
    title: "blocks an edit to an existing file not read this session",
  },
  "scope.blast-radius": {
    test: "extensions/sypi-scope/test.ts",
    title: "gates an oversized multi-file batch with a summary, then allows the repeat",
  },
  "loopguard.repeat-cycle": {
    test: "extensions/sypi-loopguard/test.ts",
    title: "blocks a near-duplicate cycle with a reason and lets the first tries through",
  },
  "loopguard.budget-cap": {
    test: "extensions/sypi-loopguard/test.ts",
    title: "trips the budget breaker at the cap and passes under it",
  },
  "plan.draft-mutation": {
    test: "extensions/sypi-plan/test.ts",
    title: "blocks file-mutating tools while a draft awaits approval",
  },
  "slashguard.unknown-command": {
    test: "packages/extensions/sypi-slashguard/test.ts",
    title: "blocks an unknown slash command and notifies with a suggestion",
  },
  "skills.unavailable-invocation": {
    test: "extensions/sypi-skills/test.ts",
    title: "input hook declines unknown, disabled, and globally-off /skill: invocations",
  },
  "verify.done-gate": {
    test: "extensions/sypi-verify/test.ts",
    title: "blocks a claim of success when the last verification command exited nonzero",
  },
  "verify.green-lie-tripwire": {
    test: "extensions/sypi-verify/test.ts",
    title: "re-runs the gate after unverified edits and blocks on failure",
  },
};

/** Quality gates that can accumulate advisory debt need the same red evidence. */
const ADVISORY_DEBT_RED_PATHS: Readonly<Record<string, RedPathProof>> = {
  "boundaries.advisory-debt": {
    test: "test/boundaries.test.ts",
    title: "fails new or increased oversize advisory debt",
  },
  "commands.advisory-debt": {
    test: "test/commands.test.ts",
    title: "fails when unused command capacity grows past the advisory-debt ceiling",
  },
  "naming.advisory-debt": {
    test: "test/naming.test.ts",
    title: "fails a new dead permit advisory debt",
  },
};

const CHECK_STAGES = [
  "build:packages",
  "typecheck",
  "typecheck:packages",
  "lint",
  "format:check",
  "boundaries",
  "commands",
  "identity",
  "naming",
  "spec:check",
  "test",
  "test:packages",
] as const;

function testText(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

describe("gate red-path meta-roster", () => {
  it("keeps every release check stage live in npm run check", () => {
    const packageJson = JSON.parse(testText("package.json")) as {
      scripts?: Record<string, string>;
    };
    const check = packageJson.scripts?.["check"];
    expect(check).toBeTypeOf("string");
    for (const stage of CHECK_STAGES) expect(check).toContain(`npm run ${stage}`);
  });

  it("requires one named adversarial test for every declared enforcement gate", () => {
    const declared = ENFORCEMENT_GATES.map((gate) => gate.id).toSorted();
    expect(Object.keys(ENFORCEMENT_RED_PATHS).toSorted()).toEqual(declared);

    for (const gate of ENFORCEMENT_GATES) {
      const proof = ENFORCEMENT_RED_PATHS[gate.id];
      expect(proof, `${gate.id} has no red-path proof`).toBeDefined();
      if (proof === undefined) {
        throw new Error(`${gate.id} has no red-path proof`);
      }
      expect(
        testText(proof.test),
        `${gate.id} proof points at missing or renamed red-path test: ${proof.test}`,
      ).toContain(`it("${proof.title}"`);
    }
  });

  it("keeps one named adversarial test for every advisory-debt ratchet", () => {
    for (const [id, proof] of Object.entries(ADVISORY_DEBT_RED_PATHS)) {
      expect(
        testText(proof.test),
        `${id} proof points at missing or renamed red-path test: ${proof.test}`,
      ).toContain(`it("${proof.title}"`);
    }
  });
});
