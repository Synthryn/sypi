/**
 * jardopi-drift/classify — the ask-vs-assume classifier.
 *
 * Encodes Jarod's #1 house rule ([[ask-never-assume]]) as infrastructure: before
 * a CONSEQUENTIAL op (an edit, or a destructive command) the agent should surface
 * a clarifying question rather than guess. A gated cheapQuery reads the recent
 * task context plus the pending op and decides whether one genuinely-needed
 * question is warranted; if so the op is blocked and the question surfaced.
 *
 * Gating (deterministic, BEFORE any spawn — the anti-nag guarantees):
 *   1. only mutation/destructive ops are candidates (never a read);
 *   2. never headless (no UI = no one to answer — an overnight/subagent run);
 *   3. never at night; 4. rate-limited hard.
 * The cheapQuery runs only after all four pass, so at most one spawn per window.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { cheapQuery } from "../../core/llm-child.ts";

/** A candidate consequential op: the label surfaced to the classifier + user. */
export interface Candidate {
  /** Short human label, e.g. `edit src/a.ts` or `bash: rm -rf build`. */
  label: string;
}

/** Destructive shell patterns worth a second look before they run. */
const DESTRUCTIVE_BASH =
  /\b(rm\s+-\w*[rf]|rmdir\b|git\s+reset\s+--hard|git\s+clean\s+-\w*[fd]|git\s+checkout\s+--\s|git\s+push\s+.*--force|--force-with-lease|drop\s+(?:table|database)|truncate\s+table|delete\s+from\b|mkfs|dd\s+if=|>\s*\/dev\/|chmod\s+-R|chown\s+-R)/i;

/**
 * Is this tool call a consequential op the classifier should consider? Edits and
 * writes always qualify; a bash call qualifies only when its command matches a
 * destructive pattern. Reads/searches never qualify. `undefined` = not a
 * candidate (the fast path — most calls exit here with zero work).
 */
export function candidateOp(
  toolName: string,
  input: Record<string, unknown>,
): Candidate | undefined {
  if (toolName === "edit" || toolName === "write") {
    const path = typeof input["path"] === "string" ? input["path"] : "?";
    return { label: `${toolName} ${path}` };
  }
  if (toolName === "apply_patch") return { label: "apply_patch" };
  if (toolName === "ast_edit" && input["op"] === "apply") {
    const paths = Array.isArray(input["paths"]) ? input["paths"].join(", ") : "?";
    return { label: `ast_edit apply ${paths}` };
  }
  if (toolName === "bash") {
    const command = typeof input["command"] === "string" ? input["command"] : "";
    if (command !== "" && DESTRUCTIVE_BASH.test(command)) {
      return { label: `bash: ${command.length > 80 ? `${command.slice(0, 77)}...` : command}` };
    }
  }
  return undefined;
}

/** The classifier's verdict on whether to ask before the op proceeds. */
export interface AskDecision {
  /** True when a genuinely-needed clarifying question should precede the op. */
  needQuestion: boolean;
  /** The single most important question (empty when `needQuestion` is false). */
  question: string;
}

/** Typebox schema the cheapQuery answer must satisfy. */
export const ASK_DECISION_SCHEMA = Type.Object({
  needQuestion: Type.Boolean(),
  question: Type.String(),
});

/** Validate + narrow a cheapQuery JSON string into an `AskDecision`. */
export function parseDecision(json: string | undefined): AskDecision | undefined {
  if (json === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Check(ASK_DECISION_SCHEMA, parsed)) return undefined;
  return parsed;
}

/** System prompt: teach the classifier to be conservative — ask only when it matters. */
export const CLASSIFIER_SYSTEM =
  "You are a terse gate enforcing an ask-never-assume rule for a coding agent. " +
  "Given the recent task context and the action the agent is ABOUT to take, decide " +
  "whether the agent is about to guess on a genuinely ambiguous or consequential " +
  "point a careful engineer would clarify FIRST. Be conservative: most actions are " +
  "clear enough — return needQuestion:false for those. Only when a real, unstated " +
  "assumption could send the work the wrong way, return needQuestion:true with the " +
  "single most important clarifying question. Reply with ONLY a JSON object: " +
  '{"needQuestion": boolean, "question": string}. question is "" when needQuestion is false.';

/** Build the classifier user prompt from the recent context and the pending op. */
export function buildPrompt(context: string, candidate: Candidate): string {
  const ctx = context.trim() === "" ? "(no recent task context available)" : context.trim();
  return (
    `Recent task context:\n${ctx}\n\n` +
    `Action about to run: ${candidate.label}\n\n` +
    "Does the agent need to ask a clarifying question before this action?"
  );
}

/** Runs the classifier for a candidate op; `undefined` on any failure (fail-open). */
export type AskClassifier = (
  context: string,
  candidate: Candidate,
) => Promise<AskDecision | undefined>;

/**
 * The default classifier: a schema-constrained cheapQuery on the cheapest authed
 * provider, bounded by `timeoutMs`. Fail-open by contract — no auth, a spawn
 * failure, a timeout, or off-schema output all resolve `undefined`, and the
 * caller then lets the op proceed (a background helper must never block real work
 * on its own failure).
 */
export function defaultClassifier(timeoutMs: number): AskClassifier {
  return async (context, candidate) => {
    const json = await cheapQuery(buildPrompt(context, candidate), {
      system: CLASSIFIER_SYSTEM,
      schema: ASK_DECISION_SCHEMA,
      timeoutMs,
    });
    return parseDecision(json);
  };
}
