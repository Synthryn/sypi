import type { PluginHookTool } from "@synthryn/sypi/sdk/hooks";
import { plural, isRecord } from "@synthryn/sypi/sdk/host";

/** `off` → `planning` → `review` → `approved`; every transition is a function below, nothing else writes a phase. */
type Phase = "off" | "planning" | "review" | "approved";
interface Step {
  readonly text: string;
  readonly files: readonly string[];
}
export interface ModePlan {
  readonly title: string;
  readonly steps: readonly Step[];
  readonly risks: readonly string[];
}
export interface Mode {
  readonly schemaVersion: 1;
  readonly phase: Phase;
  /** What the user asked to plan when they started plan mode, if they said. */
  readonly objective: string | null;
  readonly plan: ModePlan | null;
  /** What the user asked to change when they sent the plan back. */
  readonly feedback: string | null;
  /** Counts the transitions of this session's mode; a client acts once per new value. */
  readonly transition: number;
}

export const OFF: Mode = {
  schemaVersion: 1,
  phase: "off",
  objective: null,
  plan: null,
  feedback: null,
  transition: 0,
};

/** A transition the current phase does not allow; the message is for the person or the model. */
export class ModeError extends Error {}

/** Serialized bytes a plan may take: it is pinned into every request once approved. */
const MAX_PLAN_BYTES = 5500;
const MAX_TEXT_BYTES = 2000;
const bytes = (text: string) => Buffer.byteLength(text);
function strings(value: unknown, what: string, max: number, length: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max)
    throw new ModeError(`${what} must be a list of at most ${max} items`);
  return value.map((item) => {
    const text = typeof item === "string" ? item.trim() : "";
    if (!text || text.length > length)
      throw new ModeError(`Each of ${what} must be 1–${length} characters`);
    return text;
  });
}

/** The plan the agent submitted, checked against the limits the manifest declares. */
export function parsePlan(value: unknown): ModePlan {
  if (!isRecord(value) || typeof value["title"] !== "string" || !Array.isArray(value["steps"]))
    throw new ModeError("Submit a title and a list of steps");
  const title = value["title"].trim();
  if (!title || title.length > 120) throw new ModeError("The title must be 1–120 characters");
  if (value["steps"].length < 1 || value["steps"].length > 20)
    throw new ModeError("Submit 1–20 steps");
  const steps = value["steps"].map((step: unknown): Step => {
    if (!isRecord(step) || typeof step["text"] !== "string")
      throw new ModeError("Each step needs its text");
    const text = step["text"].trim();
    if (!text || text.length > 240) throw new ModeError("Each step must be 1–240 characters");
    return { text, files: strings(step["files"], "a step's files", 8, 120) };
  });
  const plan = { title, steps, risks: strings(value["risks"], "the risks", 10, 240) };
  if (bytes(JSON.stringify(plan)) > MAX_PLAN_BYTES)
    throw new ModeError(`The plan is over ${MAX_PLAN_BYTES} bytes; condense it`);
  return plan;
}

/** Stored data back into a mode; anything else is refused, never guessed. */
export function parseMode(value: unknown): Mode {
  if (value === null || value === undefined) return OFF;
  const phases = ["off", "planning", "review", "approved"];
  if (
    !isRecord(value) ||
    value["schemaVersion"] !== 1 ||
    typeof value["phase"] !== "string" ||
    !phases.includes(value["phase"])
  )
    throw new Error("Unsupported or invalid plan-mode data; retained unchanged");
  const optional = (field: unknown): string | null => {
    if (field === null || field === undefined) return null;
    if (typeof field !== "string" || bytes(field) > MAX_TEXT_BYTES)
      throw new Error("Invalid plan-mode data; retained unchanged");
    return field;
  };
  const plan =
    value["plan"] === null || value["plan"] === undefined ? null : parsePlan(value["plan"]);
  const phase = value["phase"] as Phase;
  if ((phase === "review" || phase === "approved") && plan === null)
    throw new Error("Invalid plan-mode data; retained unchanged");
  const transition = value["transition"] ?? 0;
  if (!Number.isSafeInteger(transition) || (transition as number) < 0)
    throw new Error("Invalid plan-mode data; retained unchanged");
  return {
    schemaVersion: 1,
    phase,
    objective: optional(value["objective"]),
    plan,
    feedback: optional(value["feedback"]),
    transition: transition as number,
  };
}

export const active = (mode: Mode): boolean => mode.phase === "planning" || mode.phase === "review";

/** Starts plan mode; already on stays as it is, and an approved plan gives way to a new one. */
export function enter(mode: Mode, objective?: string): Mode {
  if (active(mode)) return mode;
  const said = objective?.trim() ?? "";
  if (bytes(said) > MAX_TEXT_BYTES) throw new ModeError("Say what to plan in under 2000 bytes");
  return {
    ...OFF,
    phase: "planning",
    objective: said === "" ? null : said,
    transition: mode.transition + 1,
  };
}

/** The agent's plan; a second one while the first awaits the decision replaces it. */
export function submit(mode: Mode, plan: ModePlan): Mode {
  if (mode.phase === "off")
    throw new ModeError("Plan mode is off. Ask the user to start it with /plan.");
  if (mode.phase === "approved")
    throw new ModeError(
      "The plan is already approved. Carry it out; the user can start a new one.",
    );
  return { ...mode, phase: "review", plan, feedback: null, transition: mode.transition + 1 };
}

export function approve(mode: Mode): Mode {
  if (mode.phase === "review")
    return { ...mode, phase: "approved", feedback: null, transition: mode.transition + 1 };
  throw new ModeError(
    mode.phase === "planning"
      ? "No plan to approve yet: the agent has not submitted one"
      : mode.phase === "approved"
        ? "The plan is already approved"
        : "Plan mode is off",
  );
}

/** Sends the plan back to planning with what should change. */
export function revise(mode: Mode, feedback: string): Mode {
  const said = feedback.trim();
  if (mode.phase !== "review") throw new ModeError("There is no submitted plan to revise");
  if (said === "") throw new ModeError("Say what should change");
  if (bytes(said) > MAX_TEXT_BYTES) throw new ModeError("Keep the feedback under 2000 bytes");
  return { ...mode, phase: "planning", feedback: said, transition: mode.transition + 1 };
}

/** Leaves plan mode and drops the plan, approved or not; already off stays as it is. */
export const cancel = (mode: Mode): Mode =>
  mode.phase === "off" ? mode : { ...OFF, transition: mode.transition + 1 };

/** Tool kinds plan mode refuses: everything that changes the workspace or runs a program. */
const HELD: readonly PluginHookTool["kind"][] = ["edit", "write", "command"];
/**
 * Delegating runs no edit of its own: a child's edits and commands meet this same hold. An external
 * agent (`backend`) works outside these hooks, so it stays held, as does a call too large to read.
 */
const delegatesInside = (tool: Extract<PluginHookTool, { kind: "mcp-tool" }>): boolean => {
  const input = tool.arguments;
  if (tool.source !== "plugin" || tool.owner !== "subagents" || !isRecord(input)) return false;
  if (!tool.alias.endsWith("delegate-tool")) return false;
  const tasks = Array.isArray(input["tasks"]) ? input["tasks"] : [];
  return [input, ...tasks].every((task) => isRecord(task) && task["backend"] === undefined);
};
/** MCP and package tools are held unless they declare themselves read-only. */
export const holds = (mode: Mode, tool: PluginHookTool): boolean =>
  active(mode) &&
  (tool.kind === "mcp-tool" ? !tool.readOnly && !delegatesInside(tool) : HELD.includes(tool.kind));

/** A tool call as the agent is told about it: the kind and what it aims at. */
export function label(tool: PluginHookTool): string {
  const target =
    tool.kind === "command"
      ? [tool.executable, ...tool.argv].join(" ")
      : tool.kind === "mcp-tool"
        ? `${tool.owner} ${tool.alias}`
        : "path" in tool
          ? tool.path
          : "";
  return `${tool.kind} ${target}`.replaceAll(/\s+/gu, " ").trim().slice(0, 160).toWellFormed();
}

const listing = (plan: ModePlan): string =>
  plan.steps
    .map(
      (step, index) =>
        `${index + 1}. ${step.text}${step.files.length > 0 ? ` [files: ${step.files.join(", ")}]` : ""}`,
    )
    .join("\n");

/**
 * What the model is told on each request in this mode: the rules while planning and waiting, the
 * approved plan itself afterwards (so compaction cannot lose it). `held` explains a refused call once;
 * `below` are the calls refused in the agent's subagents, for the plan to cover.
 */
export function instruction(
  mode: Mode,
  held?: string,
  below: readonly string[] = [],
): string | undefined {
  const parts: string[] = [];
  if (mode.phase === "planning") {
    parts.push(
      "Plan mode is on. You may read, search and think. Edits, writes, commands and MCP or package tools that change anything are refused until the user approves a plan.\n" +
        "Research first: read the code the task touches and its callers, tests and config; do not guess at what you can look up. If something only the user can decide is unclear, ask one short question and wait.\n" +
        "Then call the plan submit tool (plan__submit) once, not a prose plan. Give a short title, ordered steps and the risks. Make each step one concrete change that names the files it touches, ordered so the work can be checked as it goes. " +
        "Leave out steps that are obvious or only restate the task, and include the step that verifies the result (the test or check to run). " +
        "List the risks: what could break, what you could not check, what needs the user's say-so. Keep the whole plan under about 4 KB. After submitting, stop and wait for the answer.",
    );
    if (mode.objective) parts.push(`What the user wants planned: ${mode.objective}`);
    if (mode.feedback)
      parts.push(
        `The user sent your plan back: ${mode.feedback}\nAddress it, then call plan__submit again.`,
      );
    if (below.length > 0)
      parts.push(
        `Plan mode held these calls of your subagents:\n${below.map((call) => `- ${call}`).join("\n")}\nPut the ones the task still needs into the plan as steps.`,
      );
  } else if (mode.phase === "review" && mode.plan) {
    parts.push(
      `Plan mode: your plan "${mode.plan.title}" is waiting for the user to approve, revise or cancel it. Do not edit files, run commands or call MCP and package tools that change anything. Answer questions briefly; if the user asks for changes, call plan__submit again with the revised plan.`,
    );
  } else if (mode.phase === "approved" && mode.plan) {
    parts.push(
      `The user approved this plan; it is pinned here and applies for the rest of the task. Follow it and do not plan again.\n${mode.plan.title}\n${listing(mode.plan)}${mode.plan.risks.length > 0 ? `\nRisks to watch:\n${mode.plan.risks.map((risk) => `- ${risk}`).join("\n")}` : ""}`,
      `Before the first change, call the todo tool with op init: one phase named "${mode.plan.title.replaceAll('"', "'")}" whose items are these steps, in order, and mark each done as you finish it. If the todo list already holds them, continue with it. Say so if you must deviate from the plan.`,
    );
  }
  if (parts.length > 0 && held)
    parts.push(
      `Plan mode refused your ${held} call: nothing is edited or run until a plan is approved. Keep researching, then call plan__submit.`,
    );
  return parts.length === 0 ? undefined : parts.join("\n\n");
}

/** What the agent is told when plan mode is on and it ended its turn without submitting a plan. */
export const SUBMIT_REMINDER =
  "Plan mode is on and you have not submitted a plan. If you have what you need, call plan__submit now. If you need an answer from the user, ask your question in one sentence and stop.";

/** The result card when `autoApprove` approved the plan at once: nothing waits for the user. */
export const approvedCard = (plan: ModePlan) => ({
  ...card(plan),
  text: "Approved automatically (autoApprove is on). Carry out the plan now.",
  meta: [{ key: "State", value: "Approved" }],
});

/** The structured card the tool returns: the steps as a table, the risks and where the plan stands. */
export function card(plan: ModePlan) {
  return {
    type: "plan",
    summary: `${plan.title} · ${plural(plan.steps.length, "step")}`,
    columns: ["#", "Step", "Files"],
    rows: plan.steps.map((step, index) => [String(index + 1), step.text, step.files.join(", ")]),
    text:
      (plan.risks.length > 0
        ? `Risks:\n${plan.risks.map((risk) => `- ${risk}`).join("\n")}\n\n`
        : "") +
      "Waiting for the user to approve, revise or cancel. Do not edit files or run commands until it is approved.",
    truncated: false,
    meta: [
      { key: "State", value: "Awaiting approval" },
      { key: "Files", value: String(new Set(plan.steps.flatMap((step) => step.files)).size) },
    ],
  };
}

/** What the agent reads when its plan is not taken: the same card shape, with the reason as its text. */
export const refusal = (reason: string) => ({
  type: "plan",
  summary: "Plan not submitted",
  columns: [],
  rows: [],
  text: reason,
  truncated: false,
  meta: [{ key: "State", value: "Not submitted" }],
});
