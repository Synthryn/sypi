/**
 * sypi-core/subagents/report — what the orchestrating MODEL is told.
 *
 * Every string here lands in a model's context, so each is budgeted: a settle
 * notice carries enough to route and no more, and the full answer is fetched on
 * demand. The op:status and op:wait renderers are deliberately the same
 * function, so a settled agent reads identically whichever asked for it.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentDef } from "./agentdefs.ts";
import { projectAgentsDir } from "./agentdefs.ts";
import type { CooldownRegistry } from "./auth.ts";
import { isExhaustionSignal } from "./auth.ts";
import type { ChildOutcome } from "./child.ts";
import { renderHandoff } from "@synthryn/sypi-coding-agent";
import type { AgentRecord } from "./manager.ts";
import { isRoleId } from "./roster.ts";

/** Where a roster agent's def was loaded from — the "prompt source". */
export type AgentSource = "built-in" | "user" | "project";

/**
 * Prompt-source scope of a roster name: a project override wins → "project"; a
 * built-in roster role id → "built-in"; anything else → "user". Mirrors the
 * layered load's precedence.
 */
export function agentSource(cwd: string, name: string, projectTrusted = false): AgentSource {
  const projectDir = projectAgentsDir(cwd, projectTrusted);
  if (projectDir !== undefined && existsSync(join(projectDir, `${name}.md`))) return "project";
  return isRoleId(name) ? "built-in" : "user";
}

/**
 * The active agent's system-prompt persona, injected per turn. The neutral
 * default injects nothing — it is the normal main session.
 */
export function personaBlock(def: AgentDef): string {
  return (
    `<sypi-active-agent name="${def.name}">\n` +
    `You are now acting as the "${def.name}" agent for this session.\n${def.prompt}\n` +
    `</sypi-active-agent>`
  );
}

/**
 * Mark a failed child's provider cooling-down when its failure reason carries
 * an exhaustion signal. The def's model here is the resolved provider/model
 * ref, so its prefix is the provider that just exhausted.
 */
export function noteExhaustion(
  registry: CooldownRegistry,
  def: AgentDef,
  outcome: ChildOutcome,
): string | undefined {
  if (outcome.ok || outcome.result === undefined || !isExhaustionSignal(outcome.result)) {
    return undefined;
  }
  const slash = def.model?.indexOf("/") ?? -1;
  if (def.model === undefined || slash <= 0) return undefined;
  const provider = def.model.slice(0, slash);
  registry.noteExhausted(provider);
  return provider;
}

export function renderRecord(record: AgentRecord): string {
  return `${record.id}  ${record.name}  [${record.status}]  ${record.summary}`;
}

// Fail-closed op:ask results. Neither fabricates an answer: when the
// ambiguity cannot be resolved the model is told to STOP the ambiguous path and
// hand off `blocked` naming the open question — the ask-never-assume house rule.
export const ASK_NO_PARENT =
  "UNRESOLVED — you have no parent to ask (you are the top-level agent). Do NOT guess: " +
  "you are talking to the user directly, so put the clarifying question to them in your reply " +
  "before proceeding (use whatever ask-the-user tool your host offers if one exists).";
export const ASK_TIMED_OUT =
  "UNRESOLVED — your parent did not answer in time. Do NOT guess or assume a default. Stop this " +
  "ambiguous path and end your run with a `blocked` handoff naming the open question.";

/**
 * Drained parent notes rendered for the child model — the op:ask ride-along
 * and the turn-boundary system-prompt block share this text, so an op:send
 * note reads identically wherever it lands.
 */
export function parentNotesText(notes: readonly string[]): string {
  return (
    "MESSAGE FROM YOUR PARENT (mid-task update — adjust course accordingly):\n" +
    notes.map((note) => `- ${note}`).join("\n")
  );
}

/** Longest settled-notice brief (the result's first line, capped). */
const NOTICE_BRIEF_MAX = 120;

/**
 * One settled-notice line (model-facing): id, name, outcome, and the first
 * line of the result as a brief — enough to route, never the whole answer
 * (op:status serves that on demand; keeping the push itself cheap).
 */
export function settledNoticeText(record: AgentRecord, outcome: ChildOutcome): string {
  const first = (outcome.result ?? "").split("\n", 1)[0]?.trim() ?? "";
  const brief =
    first.length > NOTICE_BRIEF_MAX ? `${first.slice(0, NOTICE_BRIEF_MAX - 1)}…` : first;
  const head = `${record.id} (${record.name}) ${outcome.ok ? "done" : "failed"}`;
  return brief === "" ? head : `${head} — ${brief}`;
}

/** The completion-push block appended to the orchestrator's next-turn prompt. */
export function settledNoticesBlock(notices: readonly string[]): string {
  return (
    "<sypi-subagents-settled>\nBackground subagents settled since your last turn:\n" +
    `${notices.join("\n")}\n` +
    "Fetch a full result with the agent tool (op:status <id>); op:merge <id> lands an " +
    "isolated worktree.\n</sypi-subagents-settled>"
  );
}

/** Tail rows echoed under a RUNNING agent's op:status one-liner. */
const STATUS_TAIL_ROWS = 8;

/**
 * The op:status text for one record — the ONE renderer shared by op:status
 * and op:wait, so a settled agent reads identically whichever asked. A
 * running one shows its one-liner plus recent activity.
 */
export function statusText(record: AgentRecord): string {
  if (record.status === "done" || record.status === "failed") {
    // a structured handoff is served as the parent-actionable result;
    // branch artifacts name the worktree merge target. Fall back to the verbatim
    // freeform answer when the child emitted no valid handoff.
    if (record.handoff !== undefined) {
      const mergeTarget = record.isolated === true ? record.worktree : undefined;
      return `${renderRecord(record)}\n--- handoff ---\n${renderHandoff(record.handoff, mergeTarget)}`;
    }
    if (record.result !== undefined) {
      return `${renderRecord(record)}\n--- result ---\n${record.result}`;
    }
  }
  const recent = (record.tail ?? []).slice(-STATUS_TAIL_ROWS);
  return recent.length === 0
    ? renderRecord(record)
    : `${renderRecord(record)}\n${recent.join("\n")}`;
}

/** Manager surface op:wait needs (structural, so a fake is trivial to test). */
interface WaitableManager {
  waitFor: (id: string) => Promise<AgentRecord | undefined>;
  status: (id: string) => AgentRecord | undefined;
}

/** Safety timeout so op:wait on a hung child returns instead of blocking forever. */
export const WAIT_TIMEOUT_MS = 10 * 60 * 1_000;

/**
 * Await an agent's settle with a timeout: resolves the finished record,
 * or — if `timeoutMs` elapses first — the still-running record so the tool reports
 * live status instead of hanging. Unknown id resolves `undefined`.
 */
export async function waitForSettle(
  manager: WaitableManager,
  id: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<AgentRecord | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let removeAbort: (() => void) | undefined;
  const onTimeout = new Promise<AgentRecord | undefined>((resolve) => {
    timer = setTimeout(() => resolve(manager.status(id)), timeoutMs);
    timer.unref?.();
  });
  const onAbort = new Promise<never>((_resolve, reject) => {
    const abort = (): void => reject(new Error("Operation aborted"));
    if (signal?.aborted === true) {
      abort();
      return;
    }
    if (signal !== undefined) {
      signal.addEventListener("abort", abort, { once: true });
      removeAbort = (): void => signal.removeEventListener("abort", abort);
    }
  });
  try {
    return await Promise.race([manager.waitFor(id), onTimeout, onAbort]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    removeAbort?.();
  }
}
