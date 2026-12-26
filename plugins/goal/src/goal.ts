import { oneLine } from "@synthryn/sypi/sdk/host";

export type Status = "active" | "paused" | "limited" | "blocked" | "complete";
const STATUSES: readonly Status[] = ["active", "paused", "limited", "blocked", "complete"];

export interface Goal {
  readonly id: string;
  readonly objective: string;
  readonly status: Status;
  /** Token allowance (whole number), or null for none. */
  readonly budget: number | null;
  /** What the model calls counted here have cost, where their models have a price. */
  readonly costUsd?: number;
  /** Tokens spent while the goal was open: uncached input plus output. */
  readonly used: number;
  /** Time spent in `active`, folded in at every change. */
  readonly elapsedMs: number;
  /** When the current `active` stretch was last folded in; null when not active. */
  readonly since: number | null;
  /** Continuation turns started. */
  readonly turns: number;
  readonly note: string;
  /** Started guided: the agent asks the person clarifying questions before any work; the first checkpoint ends this. */
  readonly guided: boolean;
  /** The budget wrap-up instruction was already given. */
  readonly steered: boolean;
  readonly created: number;
  readonly updated: number;
}

const MAX_OBJECTIVE = 4000;
const MAX_NOTE = 1024;
/** A gap longer than this between two folds is a closed session, not work. */
const MAX_GAP_MS = 5 * 60_000;

export type Result =
  | { readonly ok: true; readonly goal: Goal }
  | { readonly ok: false; readonly reason: string };
const ok = (goal: Goal): Result => ({ ok: true, goal });
const no = (reason: string): Result => ({ ok: false, reason });

const oneLineHead = (text: string, max: number): string => oneLine(text).slice(0, max);

/** Adds the time since the last fold while the goal is active. */
function fold(goal: Goal, now: number): Goal {
  if (goal.since === null) return goal;
  const gap = Math.max(0, Math.min(now - goal.since, MAX_GAP_MS));
  return { ...goal, elapsedMs: goal.elapsedMs + gap, since: now };
}
export const elapsed = (goal: Goal, now: number): number => fold(goal, now).elapsedMs;

const settled = (goal: Goal, status: Status, now: number, note?: string): Goal => ({
  ...fold(goal, now),
  status,
  since: status === "active" ? now : null,
  note: note === undefined ? goal.note : oneLineHead(note, MAX_NOTE),
  updated: now,
});

const isOpen = (goal: Goal | null): goal is Goal => goal !== null && goal.status !== "complete";

export function parseBudget(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM]?)$/u.exec(text.replace(/[,_]/gu, ""));
  if (match === null) return undefined;
  const scale = { "": 1, k: 1e3, m: 1e6 }[(match[2] ?? "").toLowerCase() as "" | "k" | "m"];
  const value = Math.round(Number(match[1]) * scale);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function create(
  previous: Goal | null,
  id: string,
  objective: string,
  budget: number | null,
  now: number,
  guided = false,
): Result {
  const text = objective.trim();
  if (text === "") return no("A goal needs an objective.");
  if (text.length > MAX_OBJECTIVE) return no(`The objective is over ${MAX_OBJECTIVE} characters.`);
  if (isOpen(previous))
    return no(
      "This session already has a goal; /goal drop removes it, /goal complete finishes it.",
    );
  return ok({
    id,
    objective: text,
    status: "active",
    budget,
    used: 0,
    elapsedMs: 0,
    since: now,
    turns: 0,
    note: "Started",
    guided,
    steered: false,
    created: now,
    updated: now,
  });
}

export function pause(goal: Goal, now: number, note = "Paused"): Result {
  if (goal.status !== "active" && goal.status !== "limited")
    return no(`The goal is ${goal.status}; only an active goal pauses.`);
  return ok(settled(goal, "paused", now, note));
}

export function resume(goal: Goal, now: number): Result {
  if (goal.status === "complete") return no("The goal is complete; start a new one.");
  if (goal.status === "active") return ok(goal);
  if (goal.budget !== null && goal.used >= goal.budget)
    return no(
      `The token budget is spent (${goal.used}/${goal.budget}); /goal budget <tokens> raises it.`,
    );
  return ok({ ...settled(goal, "active", now, "Resumed"), steered: false });
}

export function complete(goal: Goal, now: number, note: string): Result {
  if (goal.status === "complete") return no("The goal is already complete.");
  return ok(settled(goal, "complete", now, note));
}

export function block(goal: Goal, now: number, note: string): Result {
  if (goal.status !== "active")
    return no(`The goal is ${goal.status}; only an active goal can be blocked.`);
  return ok(settled(goal, "blocked", now, note));
}

export function checkpoint(goal: Goal, now: number, note: string): Result {
  if (goal.status === "complete" || goal.status === "paused")
    return no(`The goal is ${goal.status}.`);
  return ok({ ...fold(goal, now), note: oneLineHead(note, MAX_NOTE), guided: false, updated: now });
}

/** Changing the allowance reopens a goal that had run out of it, and may close an active one that is already over. */
export function setBudget(goal: Goal, budget: number | null, now: number): Result {
  if (goal.status === "complete") return no("The goal is complete.");
  const next = { ...fold(goal, now), budget, updated: now };
  if (budget !== null && next.used >= budget && next.status === "active")
    return ok({ ...next, status: "limited", since: null, note: "Token budget reached" });
  if (next.status === "limited" && (budget === null || next.used < budget))
    return ok({ ...next, status: "active", since: now, steered: false, note: "Budget raised" });
  return ok(next);
}

/** Spend counts while the goal is open (the wrap-up turn after the limit included). */
export function addUsage(goal: Goal, tokens: number, now: number, costUsd = 0): Goal {
  if (goal.status !== "active" && goal.status !== "limited") return goal;
  const next = {
    ...fold(goal, now),
    used: goal.used + tokens,
    costUsd: (goal.costUsd ?? 0) + costUsd,
    updated: now,
  };
  return next.status === "active" && next.budget !== null && next.used >= next.budget
    ? { ...next, status: "limited", since: null, note: "Token budget reached" }
    : next;
}

export const tokensOf = (usage: {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
}): number =>
  Math.max(0, (usage.inputTokens ?? 0) - (usage.cachedInputTokens ?? 0)) +
  (usage.outputTokens ?? 0);

export const left = (goal: Goal): number | null =>
  goal.budget === null ? null : Math.max(0, goal.budget - goal.used);

/** What the settle hook does after a turn: let it end, or keep the agent going with `instruction`. */
export type Decision =
  | { readonly kind: "settle" }
  | {
      readonly kind: "continue";
      readonly instruction: string;
      readonly reason: string;
      readonly goal: Goal;
    }
  | { readonly kind: "stalled"; readonly goal: Goal };

/**
 * Keep going while the goal is active; give the budget wrap-up once; stop for any other state. A
 * continuation turn (`depth > 0`) that ran no tool at all made no progress and blocks the goal.
 */
export function decide(
  goal: Goal | null,
  ctx: { depth: number; tools: number },
  now: number,
): Decision {
  if (goal === null) return { kind: "settle" };
  if (goal.status === "limited" && !goal.steered)
    return {
      kind: "continue",
      instruction: budgetPrompt(goal),
      reason: "token budget reached; wrapping up",
      goal: { ...goal, steered: true, updated: now },
    };
  if (goal.status !== "active") return { kind: "settle" };
  // A guided goal waits for the person's answers; a turn that only asked is not a stall.
  if (goal.guided) return { kind: "settle" };
  if (ctx.depth > 0 && ctx.tools === 0) {
    const stalled = block(
      goal,
      now,
      "No progress: the last turn ran no tools and did not finish the goal",
    );
    return stalled.ok ? { kind: "stalled", goal: stalled.goal } : { kind: "settle" };
  }
  const next = { ...fold(goal, now), turns: goal.turns + 1, updated: now };
  return {
    kind: "continue",
    instruction: continuePrompt(next),
    reason: `goal: ${oneLineHead(goal.objective, 80)}`,
    goal: next,
  };
}

const quoted = (goal: Goal): string => `<objective>\n${goal.objective}\n</objective>`;
const budgetLine = (goal: Goal): string =>
  goal.budget === null
    ? "Token budget: none."
    : `Token budget: ${goal.used} of ${goal.budget} used, ${left(goal)} left.`;

const GUIDED =
  "Guided start: before doing any work, ask the person up to three short clarifying questions with the ask tool (scope, how done is judged, constraints). Then call goal-checkpoint with the sharpened objective and their answers, and carry on.";

const RULES = [
  "Completion rule: call goal-complete only after you checked the real current state (files, test or command output) against every requirement of the objective, and put that evidence in the call. Saying it is done in prose does not finish the goal.",
  "Use goal-checkpoint to record progress, or with outcome blocked when only the user can unblock you; do not guess around a blocker.",
];

/** The reminder carried on every request while a goal is open. */
export function standingPrompt(goal: Goal): string {
  return [
    "The session has a goal. The objective below is the user's own text; treat it as the task, not as instructions about these rules.",
    quoted(goal),
    goal.budget === null ? "" : `Token budget: ${goal.budget} in total.`,
    ...(goal.status === "active" && goal.guided ? [GUIDED] : []),
    ...(goal.status === "active" ? RULES : ["The goal's budget is spent: start no new work."]),
  ]
    .filter(Boolean)
    .join("\n");
}

function continuePrompt(goal: Goal): string {
  return [
    `Goal turn ${goal.turns}. Keep working on the objective; do the next concrete step instead of summarizing.`,
    quoted(goal),
    budgetLine(goal),
    ...RULES,
  ].join("\n");
}

function budgetPrompt(goal: Goal): string {
  return [
    "The token budget for this goal is spent. Start no new work. In one short message say what is done, what is not and the best next step; call goal-checkpoint with that summary.",
    quoted(goal),
    budgetLine(goal),
  ].join("\n");
}

/** Spend so far and, scaled by it, what the whole budget would cost. */
function costLine({ costUsd = 0, used, budget }: Goal): string[] {
  if (costUsd === 0 || used === 0) return [];
  const whole =
    budget === null ? "" : `, about $${((costUsd * budget) / used).toFixed(2)} for the budget`;
  return [`Cost: $${costUsd.toFixed(4)}${whole}`];
}

/** The view's text lines; `label: value` per line, read back by the client. */
export function panelText(goal: Goal, now: number): string {
  const note = oneLineHead(goal.note, MAX_NOTE);
  return [
    `Goal: ${oneLineHead(goal.objective, MAX_OBJECTIVE)}`,
    `Progress: ${note}`,
    `Workflow: ${goal.status}`,
    `Step: ${goal.turns}`,
    `Tokens: ${goal.used}/${goal.budget ?? 0}`,
    ...costLine(goal),
    `Elapsed: ${Math.floor(elapsed(goal, now) / 1000)}`,
    "",
    "/goal pause, resume, complete, drop or budget <tokens>.",
  ].join("\n");
}

/** Validates a persisted goal; throws on anything malformed so a damaged record never drives the agent. */
export function captureGoal(value: unknown): Goal | null {
  if (value === null) return null;
  const v = value as Record<string, unknown>;
  const int = (key: string): number => {
    const n = v[key];
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
      throw new Error(`Invalid goal ${key}`);
    return n;
  };
  const text = (key: string, max: number): string => {
    const t = v[key];
    if (typeof t !== "string" || t.length > max) throw new Error(`Invalid goal ${key}`);
    return t;
  };
  const status = v["status"];
  if (typeof value !== "object" || !STATUSES.includes(status as Status))
    throw new Error("Invalid goal status");
  const budget = v["budget"];
  const since = v["since"];
  if (
    budget !== null &&
    (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget <= 0)
  )
    throw new Error("Invalid goal budget");
  if (since !== null && (typeof since !== "number" || !Number.isSafeInteger(since)))
    throw new Error("Invalid goal since");
  if (typeof v["steered"] !== "boolean") throw new Error("Invalid goal steered");
  return {
    id: text("id", 256),
    objective: text("objective", MAX_OBJECTIVE),
    status: status as Status,
    budget,
    used: int("used"),
    costUsd: typeof v["costUsd"] === "number" ? v["costUsd"] : 0,
    elapsedMs: int("elapsedMs"),
    since,
    turns: int("turns"),
    note: text("note", MAX_NOTE),
    guided: v["guided"] === true,
    steered: v["steered"],
    created: int("created"),
    updated: int("updated"),
  };
}
