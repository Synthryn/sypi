import type { HandoffConfig } from "../../config/domains/handoff.ts";
import type { ClientState } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { selectChanges } from "../changes/model.ts";
import { fill } from "../../text/template.ts";

/** The declared action behind `/handoff`. */
export const SESSION_HANDOFF = "session.handoff";

export interface HandoffRequest {
  readonly instructions: string;
  readonly material: string;
}

const textOf = (state: ClientState, blockIds: readonly string[]): string =>
  blockIds
    .flatMap((id) => {
      const block = state.entities.blocks[id];
      return block?.kind === "text" && block.text.trim() !== "" ? [block.text.trim()] : [];
    })
    .join("\n");

/**
 * What the user and the assistant said in a session, oldest first, as `User: …` / `Assistant: …`
 * entries; with `after`, only what came after that message.
 */
export function conversation(state: ClientState, sessionId: string, after?: string): string[] {
  const entries: string[] = [];
  const ids = selectMessageIds(state, sessionId);
  for (const id of after === undefined ? ids : ids.slice(ids.indexOf(after) + 1)) {
    const message = state.entities.messages[id];
    if (message === undefined || message.failure !== undefined || message.role === "system")
      continue;
    const text = textOf(state, message.blockIds);
    if (text !== "") entries.push(`${message.role === "user" ? "User" : "Assistant"}: ${text}`);
  }
  return entries;
}

/** The newest entries that fit in `limit` characters; a single entry longer than that keeps its end. */
export function newest(entries: readonly string[], limit: number): string {
  const kept: string[] = [];
  let used = 0;
  for (const entry of entries.toReversed()) {
    const cost = entry.length + 2;
    if (used + cost > limit) {
      if (kept.length === 0) kept.push(entry.slice(-limit));
      break;
    }
    kept.push(entry);
    used += cost;
  }
  return kept.toReversed().join("\n\n");
}

/** The open to-dos and changed files the settings include, each under its heading. */
function sections(state: ClientState, sessionId: string, ui: HandoffConfig): string[] {
  const parts: string[] = [];
  const todos = ui.includeTodos
    ? (state.entities.activity[sessionId]?.todos ?? []).flatMap((phase) =>
        phase.items
          .filter((item) => item.status === "pending" || item.status === "in_progress")
          .map((item) => `- [${item.status}] ${item.content}`),
      )
    : [];
  if (todos.length > 0) parts.push(`${ui.todosHeading}:\n${todos.join("\n")}`);
  const files = ui.includeFiles ? selectChanges(state).map((change) => `- ${change.path}`) : [];
  if (files.length > 0) parts.push(`${ui.filesHeading}:\n${files.join("\n")}`);
  return parts;
}

/** The role value that writes the brief on this machine instead of asking a model. */
export const LOCAL_BRIEF_ROLE = "none";

/** The first message is the goal's best record; the brief quotes it, capped, then the newest exchange. */
const GOAL_CHARS = 2_000;
const RECENT_CHARS = 6_000;

/**
 * A brief assembled from the transcript alone, with no model request: the opening message as the
 * goal, open to-dos, changed files and the newest exchange. `undefined` when there is nothing to hand off.
 */
export function localBrief(
  state: ClientState,
  sessionId: string,
  ui: HandoffConfig,
  focus: string,
): string | undefined {
  const entries = conversation(state, sessionId);
  if (entries.length === 0) return undefined;
  const goal = (entries.find((entry) => entry.startsWith("User: ")) ?? "").slice("User: ".length);
  const parts = [`${ui.briefGoalHeading}:\n${goal.slice(0, GOAL_CHARS)}`];
  if (focus !== "") parts.push(fill(ui.focusLine, { focus }));
  parts.push(...sections(state, sessionId, ui));
  parts.push(`${ui.briefRecentHeading}:\n${newest(entries, Math.min(RECENT_CHARS, ui.maxChars))}`);
  return parts.join("\n\n");
}

/**
 * What the summary request carries: the model's instructions (with the person's focus), and the
 * material: open to-dos and changed files when the settings include them, then the conversation.
 * `undefined` when the session has no conversation to summarize.
 */
export function handoffRequest(
  state: ClientState,
  sessionId: string,
  ui: HandoffConfig,
  focus: string,
): HandoffRequest | undefined {
  const entries = conversation(state, sessionId);
  if (entries.length === 0) return undefined;
  const parts = sections(state, sessionId, ui);
  const head = parts.join("\n\n");
  const room = Math.max(0, ui.maxChars - head.length);
  parts.push(newest(entries, room));
  return {
    instructions: focus === "" ? ui.prompt : `${ui.prompt}\n\n${fill(ui.focusLine, { focus })}`,
    material: parts.join("\n\n"),
  };
}

/** The first message of the new session. */
export const seedMessage = (ui: HandoffConfig, summary: string): string =>
  fill(ui.seedTemplate, { summary: summary.trim() });
