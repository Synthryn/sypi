/** jardopi-drift/classify — the ask-vs-assume classifier. */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { cheapQuery } from "../../core/llm-child.ts";

export interface Candidate {
  label: string;
}

const DESTRUCTIVE_BASH =
  /\b(rm\s+-\w*[rf]|rmdir\b|git\s+reset\s+--hard|git\s+clean\s+-\w*[fd]|git\s+checkout\s+--\s|git\s+push\s+.*--force|--force-with-lease|drop\s+(?:table|database)|truncate\s+table|delete\s+from\b|mkfs|dd\s+if=|>\s*\/dev\/|chmod\s+-R|chown\s+-R)/i;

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

export interface AskDecision {
  needQuestion: boolean;
  /** Empty when `needQuestion` is false. */
  question: string;
}

export const ASK_DECISION_SCHEMA = Type.Object({
  needQuestion: Type.Boolean(),
  question: Type.String(),
});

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

export const CLASSIFIER_SYSTEM =
  "You are a terse gate enforcing an ask-never-assume rule for a coding agent. " +
  "Given the recent task context and the action the agent is ABOUT to take, decide " +
  "whether the agent is about to guess on a genuinely ambiguous or consequential " +
  "point a careful engineer would clarify FIRST. Be conservative: most actions are " +
  "clear enough — return needQuestion:false for those. Only when a real, unstated " +
  "assumption could send the work the wrong way, return needQuestion:true with the " +
  "single most important clarifying question. Reply with ONLY a JSON object: " +
  '{"needQuestion": boolean, "question": string}. question is "" when needQuestion is false.';

export function buildPrompt(context: string, candidate: Candidate): string {
  const ctx = context.trim() === "" ? "(no recent task context available)" : context.trim();
  return (
    `Recent task context:\n${ctx}\n\n` +
    `Action about to run: ${candidate.label}\n\n` +
    "Does the agent need to ask a clarifying question before this action?"
  );
}

/** `undefined` on any failure (fail-open — the caller lets the op proceed). */
export type AskClassifier = (
  context: string,
  candidate: Candidate,
) => Promise<AskDecision | undefined>;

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
