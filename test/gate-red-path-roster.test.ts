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
import { ENFORCEMENT_GATES } from "../tooling/enforcement-gates.ts";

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
  "hashline.project-trust": {
    test: "packages/coding-agent/test/extensions-runner.test.ts",
    title: "registers from an external package and keeps writes behind host project trust",
  },
  "permission-authority.policy-failure": {
    test: "packages/coding-agent/test/permission-authority-service.test.ts",
    title: "fails closed when trusted ruleset cannot be read",
  },
  "permission-authority.security-boundaries": {
    test: "packages/coding-agent/test/permission-authority-service.test.ts",
    title: "preserves explicit deny above every approval path",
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
  "permissions.port-decider": {
    test: "packages/extensions/core/sypi-permissions/test.ts",
    title: "allows allow-rules and blocks deny-rules",
  },
  "sandbox.shadow-user-denied": {
    test: "extensions/sypi-sandbox/test.ts",
    title: "with approval on-request, a human block stops the command",
  },
  "sandbox.enforce-boundary": {
    test: "extensions/sypi-sandbox/test.ts",
    title: "blocks when the human declines the escalation",
  },
  "sandbox.port-boundary": {
    test: "packages/extensions/core/sypi-sandbox/test.ts",
    title: "blocks when the human declines the escalation",
  },
  "scope.read-before-edit": {
    test: "packages/extensions/optional/sypi-scope/test.ts",
    title:
      "blocks unread edits, records one exact large-patch override, and rejects a changed retry",
  },
  "scope.blast-radius": {
    test: "packages/extensions/optional/sypi-scope/test.ts",
    title:
      "blocks unread edits, records one exact large-patch override, and rejects a changed retry",
  },
  "plan.draft-mutation": {
    test: "packages/extensions/core/sypi-plan/test.ts",
    title: "blocks file-mutating tools while a draft awaits approval",
  },
  "skills.unavailable-invocation": {
    test: "extensions/sypi-skills/test.ts",
    title: "input hook declines unknown, disabled, and globally-off /skill: invocations",
  },
  "skills.port-invocation": {
    test: "packages/extensions/core/sypi-skills/test.ts",
    title: "input hook declines unknown, disabled, and globally-off /skill: invocations",
  },
  "verify.done-gate": {
    test: "packages/extensions/optional/sypi-verify/test.ts",
    title: "blocks a claim of success when the last verification command exited nonzero",
  },
  "verify.green-lie-tripwire": {
    test: "packages/extensions/optional/sypi-verify/test.ts",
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
};

const CHECK_STAGES = [
  "build:packages",
  "typecheck",
  "typecheck:packages",
  "lint",
  "format:check",
  "boundaries",
  "commands",
  "spec:check",
  "profile:readers",
  "test",
  "test:optional-packages",
  "test:packages",
] as const;

function testText(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

/** Script names `npm run <x>` invokes (transitively), including run-parallel.mjs arg lists. */
function reachableStages(
  scripts: Readonly<Record<string, string>>,
  name: string,
  seen: ReadonlySet<string> = new Set(),
): Set<string> {
  if (seen.has(name)) return new Set();
  const body = scripts[name] ?? "";
  const stages = new Set<string>();
  for (const match of body.matchAll(/\bnpm run (\S+)/gu)) {
    const invoked = match[1];
    if (invoked === undefined) continue;
    stages.add(invoked);
    for (const next of reachableStages(scripts, invoked, new Set([...seen, name]))) {
      stages.add(next);
    }
  }
  // run-parallel.mjs takes bare script names after `--limit N` (or at the end).
  const parallel = /run-parallel\.mjs(?: --limit \d+)? ([\w:-]+(?: [\w:-]+)*)/u.exec(body);
  const parallelStages = parallel?.[1];
  if (parallelStages !== undefined) {
    for (const stage of parallelStages.split(" ")) stages.add(stage);
  }
  return stages;
}

describe("gate red-path meta-roster", () => {
  it("keeps every release check stage live in npm run check", () => {
    const packageJson = JSON.parse(testText("package.json")) as {
      scripts?: Record<string, string>;
    };
    const check = packageJson.scripts?.["check"];
    expect(check).toBeTypeOf("string");
    const stages = reachableStages(packageJson.scripts ?? {}, "check");
    for (const stage of CHECK_STAGES) {
      expect(stages.has(stage), `stage ${stage} not reachable from npm run check`).toBe(true);
    }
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
