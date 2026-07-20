/**
 * Plan model — the pure, deterministic core of jardopi-plan (T-231). A plan is a
 * numbered, ordered list of steps that a human reviews and edits BEFORE any file
 * is touched; on approval the steps are materialized into the task store. No LLM
 * call, no I/O here — just shape, rendering, and edits.
 */
import { readProfile, activeProfile } from "../../core/index.ts";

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

/** Default minimum step count above which planning is recommended (AC "N steps"). */
export const DEFAULT_MIN_STEPS = 3;

/**
 * Trim each step, collapse internal whitespace to single spaces, and drop blank
 * ones — the canonical form stored and rendered. The whitespace collapse is
 * load-bearing: a model-drafted step with an embedded newline would otherwise
 * become a bare line in the materialized task frontmatter and make the file
 * unparseable (single-line, like an ordna title).
 */
export function normalizeSteps(raw: readonly string[]): string[] {
  return raw.map((step) => step.trim().replace(/\s+/g, " ")).filter((step) => step !== "");
}

/**
 * Render a plan as an ASCII, numbered block (glyph policy: no check/cross glyphs
 * in source). The optional title heads the list; an approved plan is annotated
 * with the ids it produced.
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
 * The active profile's `plan.minSteps`, read defensively: the `plan` key is not
 * (yet) in core's profile schema, but the schema tolerates unknown keys and
 * `readProfile` preserves them, so a profile may still carry it (mirrors the
 * jardopi-verify pattern). Falls back to {@link DEFAULT_MIN_STEPS} for any
 * missing/invalid value.
 */
export function planMinSteps(cwd?: string): number {
  const profile = readProfile(activeProfile(cwd)) as { plan?: { minSteps?: unknown } } | undefined;
  const raw = profile?.plan?.minSteps;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return DEFAULT_MIN_STEPS;
}
