/**
 * SyPi's enforcement-gate roster: every point in this repository
 * that refuses something the model or the user asked for.
 *
 * Not package core's gate discovery, which locates the build gate. This is the
 * other meaning of the word: authorization, guards, and tripwires.
 *
 * The three classes and their degradation contracts live in the tool-call
 * authority package; this module says which class each gate is. The
 * separation matters — the authority OWNS what a class does, and a gate only
 * gets to say which one it is. A gate cannot invent a fourth behaviour by
 * describing itself differently.
 *
 * The roster is data, not documentation, because `test/enforcement-gates.test.ts`
 * scans the source for the shapes that refuse a call and requires every one of
 * them to be accounted for here. A new gate that classifies itself by habit
 * rather than by declaration fails that test. That is the whole point: the
 * classification is only real if its absence is detectable.
 *
 * Deliberately imported by no runtime code: nothing should read this roster at
 * runtime. A gate that consulted it to decide how to behave would have inverted
 * the dependency the first paragraph describes.
 */
import type { GateClass } from "@synthryn/sypi-coding-agent";

/**
 * Where a gate sits. The seam decides what a refusal can even mean — a
 * `tool_call` block stops one call, an `input` refusal cancels a user turn, and
 * a `turn_end` correction refuses to let a claim stand.
 */
export type GateSeam = "authority" | "tool_call" | "input" | "turn_end";

/** The source shapes that constitute a refusal. Scanned for, not described. */
export type EnforcementShape = "block" | "handled" | "reject" | "triggerTurn";

interface GateFacts {
  /** `<domain>.<what it refuses>`. Stable; the audit log and tests name it. */
  readonly id: string;
  /** Directory under `extensions/`, or `core` for the authority itself. */
  readonly domain: string;
  /** Repo-relative file holding the refusal. Verified to exist and to contain {@link shape}. */
  readonly source: string;
  readonly seam: GateSeam;
  readonly shape: EnforcementShape;
  /** Why this class and not another. One sentence, load-bearing under review. */
  readonly rationale: string;
}

/**
 * Verbatim fragments of the remedy each refusal path hands the caller, one per
 * path, checked against the source so a declaration cannot outlive the text it
 * describes. A gate with three refusal branches declares three.
 */
export type RemedyEvidence = readonly [string, ...string[]];

/**
 * A gate whose class contract sets `requiresRemedy` cannot be declared without
 * naming the remedy it gives. `AuthorityVerdict` already makes this a compile
 * error for refusals decided at the authority; the seams the authority never
 * sees — a `tool_call` block, an `input` cancellation, a forced turn — return
 * plain strings it cannot type-check, so the obligation is carried here instead.
 * Same contract, enforced at the only point that sees every gate.
 */
export type EnforcementGate =
  | (GateFacts & { readonly gateClass: "security"; readonly remedy?: RemedyEvidence })
  | (GateFacts & {
      readonly gateClass: "correctness" | "policy";
      readonly remedy: RemedyEvidence;
    });

/**
 * Every classified gate.
 *
 * `security` is the only class that is replayed for the session, so it is the
 * only correct class for a refusal that must not be re-litigated by asking
 * again: a rule the user wrote, a boundary they declined to cross, a floor.
 *
 * `correctness` never degrades either but is deliberately NOT replayed, because
 * its remedy is almost always "change the context I am complaining about" and a
 * memo would answer before the changed context is seen. Read the file, raise the
 * cap, run it where a human can answer.
 *
 * `policy` rejects once and then lets an insistent caller through. It fits a
 * convention that should slow work down without being able to deadlock it.
 */
export const ENFORCEMENT_GATES: readonly EnforcementGate[] = [
  // --- core: the authority's own two refusals ------------------------------
  {
    id: "authority.subagent-ceiling",
    domain: "core",
    source: "packages/coding-agent/src/core/tool-authority.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "authority a parent never granted cannot be granted by asking again, and no decider is consulted so no prompt can widen it",
  },
  {
    id: "authority.decider-failure",
    domain: "core",
    source: "packages/coding-agent/src/core/tool-authority.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "correctness",
    rationale:
      "a policy source that threw has not said yes, and the remedy is to fix the source rather than to re-ask it",
    remedy: ["repair or remove this policy source, then retry the call"],
  },
  {
    id: "authority-loopguard.budget-cap",
    domain: "core",
    source: "packages/coding-agent/src/core/loop-guard.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "correctness",
    rationale:
      "a budget cap is reached from current session state, so the caller must be able to change that state or ask the user to change it",
    remedy: ["tell the user; they can raise or clear loopguard.budgetUsd in the active profile"],
  },
  {
    id: "authority-loopguard.repeat-cycle",
    domain: "core",
    source: "packages/coding-agent/src/core/loop-guard.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "correctness",
    rationale:
      "the repeated call is unfounded rather than forbidden, and changing the call or asking the user removes the reason to reject it",
    remedy: ["reuse the earlier result, change the arguments or tool, or ask the user"],
  },
  {
    id: "project-write.authorization",
    domain: "core",
    source: "packages/coding-agent/src/core/project-write-authority.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "a project write authority's denial is a consent boundary, so retrying the operation must not turn that decision into an advisory warning",
  },
  {
    id: "hashline.project-trust",
    domain: "core",
    source: "packages/coding-agent/src/core/tools/hashline.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "project trust is a user-controlled write boundary, so repeating an edit cannot convert an untrusted project into an authorized target",
  },
  {
    id: "permission-authority.policy-failure",
    domain: "core",
    source: "packages/coding-agent/src/core/permission-authority-service.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "correctness",
    rationale:
      "an unavailable or malformed policy cannot yield permission, and retry is valid only after the caller repairs or removes that policy",
    remedy: ["fix or remove the malformed permission policy, then retry"],
  },
  {
    id: "permission-authority.security-boundaries",
    domain: "core",
    source: "packages/coding-agent/src/core/permission-authority-service.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "quarantine, learned denial, explicit deny rules, safety floors, and human refusal are consent boundaries that repetition cannot weaken",
    remedy: ["ask the user to approve it when prompted, or add an allow rule"],
  },

  // --- sypi-permissions: the approval policy source ------------------------
  // Every refusal here is security. The posture depends on it: an approval
  // decision that could be re-litigated by retrying, or that went advisory
  // after one rejection, would be a fail-open bypass rather than a gate.
  {
    id: "permissions.ruleset-deny",
    domain: "sypi-permissions",
    source: "extensions/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale: "a deny rule is a decision the user wrote down; retrying must not re-open it",
  },
  {
    id: "permissions.catastrophic-floor",
    domain: "sypi-permissions",
    source: "extensions/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "the floor exists precisely so no ruleset can wave a proven catastrophe through, which a degrading class would undo",
  },
  {
    id: "permissions.learned-deny",
    domain: "sypi-permissions",
    source: "extensions/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale: "a compiled-in repeated human denial is a standing decision, not a suggestion",
  },
  {
    id: "permissions.quarantine-egress",
    domain: "sypi-permissions",
    source: "extensions/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "the caller asking again may be the injected instruction asking again, so this is the one refusal that must never soften on repetition",
  },
  {
    id: "permissions.owner-denied",
    domain: "sypi-permissions",
    source: "extensions/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale: "the owning session answered no on the child's behalf; the child cannot appeal it",
  },
  {
    id: "permissions.user-denied",
    domain: "sypi-permissions",
    source: "extensions/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "a human said no at the prompt, and a dismissal is recorded as no decision rather than as consent",
  },
  {
    id: "permissions.unanswerable",
    domain: "sypi-permissions",
    source: "extensions/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "correctness",
    rationale:
      "nobody refused this - there was nobody to ask, so the remedy is to move the run somewhere a human can answer",
    remedy: ["re-run interactively, or have the user add an explicit allow rule"],
  },
  {
    id: "permissions.port-decider",
    domain: "sypi-permissions",
    source: "packages/extensions/core/sypi-permissions/index.ts",
    seam: "authority",
    shape: "reject",
    gateClass: "security",
    rationale:
      "the ported decider keeps the same refusal surface as the legacy source: a deny, a floor hit, or a human no is a consent boundary repetition cannot weaken",
  },

  // --- sypi-sandbox: the filesystem boundary -------------------------------
  {
    id: "sandbox.shadow-user-denied",
    domain: "sypi-sandbox",
    source: "extensions/sypi-sandbox/index.ts",
    seam: "tool_call",
    shape: "block",
    gateClass: "security",
    rationale: "same shape as a prompt denial: the human chose block, and a retry is not an appeal",
  },
  {
    id: "sandbox.enforce-boundary",
    domain: "sypi-sandbox",
    source: "extensions/sypi-sandbox/index.ts",
    seam: "tool_call",
    shape: "block",
    gateClass: "security",
    rationale:
      "a declared workspace boundary the user declined to step outside of is a boundary, not a preference",
  },
  {
    id: "sandbox.port-boundary",
    domain: "sypi-sandbox",
    source: "packages/extensions/core/sypi-sandbox/index.ts",
    seam: "tool_call",
    shape: "block",
    gateClass: "security",
    rationale:
      "the ported hook wraps the same seatbelt decisions as the legacy source, so its blocks stay consent boundaries",
  },

  // --- sypi-scope: read-before-edit and blast radius -----------------------
  {
    id: "scope.read-before-edit",
    domain: "sypi-scope",
    source: "packages/extensions/optional/sypi-scope/index.js",
    seam: "tool_call",
    shape: "block",
    gateClass: "correctness",
    rationale:
      "the edit is not forbidden, it is unfounded, and reading the file is a remedy that must not be answered by a memo of the old refusal",
    remedy: ["use the read tool first, then edit."],
  },
  {
    id: "scope.blast-radius",
    domain: "sypi-scope",
    source: "packages/extensions/optional/sypi-scope/index.js",
    seam: "tool_call",
    shape: "block",
    gateClass: "policy",
    rationale:
      "already advisory-after-rejection in its own code - it blocks a large batch once and honors an identical repeat as deliberate",
    remedy: [
      "repeat this exact change to proceed deliberately",
      "split it into smaller verifiable edits or repeat exactly to proceed deliberately",
    ],
  },

  // --- sypi-plan: mutation while a plan awaits review ----------------------
  {
    id: "plan.draft-mutation",
    domain: "sypi-plan",
    source: "packages/extensions/core/sypi-plan/gate.ts",
    seam: "tool_call",
    shape: "block",
    gateClass: "correctness",
    rationale:
      "the edit is not forbidden, it is premature: approving the plan makes it legal, and a replayed memo would still refuse after the approval that lifted the reason",
    remedy: ["is blocked while the plan is a draft.", "read-only commands are fine."],
  },

  {
    id: "skills.unavailable-invocation",
    domain: "sypi-skills",
    source: "extensions/sypi-skills/index.ts",
    seam: "input",
    shape: "handled",
    gateClass: "correctness",
    rationale:
      "the skill is off, absent or unreadable; each refusal names the command that changes that, and none is a policy the user is arguing with",
    remedy: [
      "globally off — run /skills on",
      "is not an enabled sypi skill — see /skills",
      "check the file exists and is readable, then run /skills",
    ],
  },
  {
    id: "skills.port-invocation",
    domain: "sypi-skills",
    source: "packages/extensions/core/sypi-skills/index.ts",
    seam: "input",
    shape: "handled",
    gateClass: "correctness",
    rationale:
      "the ported input hook declines the same unverifiable /skill: invocations as the legacy source, and each refusal still names the command that fixes it",
    remedy: [
      "globally off — run /skills on",
      "is not an enabled sypi skill — see /skills",
      "check the file exists and is readable, then run /skills",
    ],
  },

  // --- sypi-verify: refusing a done-claim ----------------------------------
  {
    id: "verify.done-gate",
    domain: "sypi-verify",
    source: "packages/extensions/optional/sypi-verify/src/index.ts",
    seam: "turn_end",
    shape: "triggerTurn",
    gateClass: "correctness",
    rationale:
      "the claim is wrong rather than forbidden, and its remedy is the gate output that comes with it",
    remedy: ["Fix before claiming done."],
  },
  {
    id: "verify.green-lie-tripwire",
    domain: "sypi-verify",
    source: "packages/extensions/optional/sypi-verify/src/index.ts",
    seam: "turn_end",
    shape: "triggerTurn",
    gateClass: "correctness",
    rationale:
      "re-running the named command green is the remedy, and it is only reachable because this is not replayed",
    remedy: ["Re-run it and fix the failure before claiming done"],
  },
];

export interface NonGate {
  readonly source: string;
  /** The shapes at this source that are NOT refusals. Anything else still needs a class. */
  readonly shapes: readonly EnforcementShape[];
  readonly reason: string;
}

/**
 * Sources carrying a shape the scanner looks for that is not a refusal. Listed
 * per shape rather than per file, so a file that later grows a real gate is not
 * excused by an entry written about something else.
 */
export const DECLARED_NON_GATES: readonly NonGate[] = [
  {
    source: "packages/extensions/core/sypi-checkpoint/index.ts",
    shapes: ["triggerTurn"],
    reason:
      "hands a prepared diff to the model to review - it starts work rather than refusing any",
  },
  {
    source: "packages/coding-agent/src/core/extensions/types.ts",
    shapes: ["handled"],
    reason:
      "the host's declaration of what an input handler may return - the shape's definition, not a use of it",
  },
];

/**
 * Extensions the extension triage marked kill or merge. Their gates are left
 * UNCLASSIFIED on purpose: classifying a gate inside something scheduled for
 * deletion records a decision about code nobody will run, and quietly makes the
 * deletion look like a regression later. The entry is the decision.
 */
export const UNCLASSIFIED_PENDING_REMOVAL: readonly NonGate[] = [];

/** The declared class for a gate id, or `undefined` when it is not registered. */
export function gateClassOf(id: string): GateClass | undefined {
  return ENFORCEMENT_GATES.find((gate) => gate.id === id)?.gateClass;
}

/** Every gate declared against one source file. */
export function gatesInSource(source: string): readonly EnforcementGate[] {
  return ENFORCEMENT_GATES.filter((gate) => gate.source === source);
}
