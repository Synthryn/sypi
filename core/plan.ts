/**
 * sypi-core/plan — the plan subsystem. A plan is a numbered, ordered list of
 * steps a human reviews and edits BEFORE any file is touched; on approval the
 * steps are materialized into the task store. Deterministic: no LLM call, and
 * the only I/O is the profile read and the approval write.
 */
import { resolveProfile } from "./profile.ts";
import { materializeTasks } from "./taskstore.ts";

export interface PlanState {
  /** Optional plan title (the task the plan is for). */
  title?: string;
  /** Ordered plan steps (1-based when rendered). */
  steps: string[];
  /** True once the plan has been approved and its steps materialized as tasks. */
  approved: boolean;
  /** Task ids created on approval (present only once approved). */
  taskIds?: string[];
}

/** Default minimum step count above which planning is recommended. */
export const DEFAULT_MIN_STEPS = 3;

/**
 * The whitespace collapse is load-bearing: a model-drafted step with an
 * embedded newline would otherwise break the materialized task frontmatter.
 */
export function normalizeSteps(raw: readonly string[]): string[] {
  return raw.map((step) => step.trim().replace(/\s+/g, " ")).filter((step) => step !== "");
}

/**
 * Render a plan as an ASCII, numbered block. The optional title heads the
 * list; an approved plan is annotated with the ids it produced.
 */
export function renderPlan(plan: PlanState): string {
  const lines: string[] = [];
  if (plan.title !== undefined && plan.title !== "") lines.push(`Plan: ${plan.title}`);
  plan.steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step}`);
  });
  if (plan.steps.length === 0) lines.push("(no steps)");
  if (plan.approved && plan.taskIds !== undefined && plan.taskIds.length > 0) {
    lines.push(`approved -> ${plan.taskIds.join(", ")}`);
  }
  return lines.join("\n");
}

/**
 * Materialize an unapproved plan's steps as tasks and mark it approved, in the
 * one order that keeps the two consistent: a failed write leaves the plan
 * unapproved. Re-approving an already-approved plan is a no-op returning the
 * ids it produced the first time. Throws `Error` when the write fails.
 */
export function approvePlan(plan: PlanState, cwd: string): string[] {
  if (plan.approved && plan.taskIds !== undefined) return plan.taskIds;
  const ids = materializeTasks(cwd, plan.steps);
  plan.approved = true;
  plan.taskIds = ids;
  return ids;
}

/** Read defensively: the `plan` key is not (yet) in core's profile schema. */
export function planMinSteps(cwd?: string, projectTrusted = false): number {
  const profile = resolveProfile(cwd, projectTrusted) as
    | { plan?: { minSteps?: unknown } }
    | undefined;
  const raw = profile?.plan?.minSteps;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return DEFAULT_MIN_STEPS;
}
