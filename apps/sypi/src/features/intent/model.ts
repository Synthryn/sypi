import type { IntentConfig } from "../../config/domains/intent.ts";
import type { ClientState } from "../../state/client-store.ts";
import { selectWaiting } from "../../state/selectors.ts";

export interface IntentModel {
  readonly intent: string;
  readonly tool: string | undefined;
  readonly elapsedMs: number;
  /** An approval or a question for this session is waiting: nothing runs until the person answers. */
  readonly waiting: boolean;
}

export const sameIntent = (a: IntentModel | undefined, b: IntentModel | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.intent === b.intent &&
    a.tool === b.tool &&
    a.elapsedMs === b.elapsedMs &&
    a.waiting === b.waiting);

/**
 * What the agent is doing in the active session: the newest running tool, else the stated intent
 * while a run is active, else nothing.
 */
export function selectIntent(state: ClientState): IntentModel | undefined {
  const sessionId = state.activeSessionId;
  if (sessionId === undefined) return undefined;
  const { entities } = state;
  const intent = entities.activity[sessionId]?.intent ?? "";
  let tool: { tool: string; elapsedMs: number; startedAt: number } | undefined;
  for (const timing of Object.values(entities.toolTimings)) {
    if (timing.sessionId !== sessionId || timing.status !== "running") continue;
    if (tool === undefined || timing.startedAt >= tool.startedAt) tool = timing;
  }
  const waiting = selectWaiting(state, { sessionId });
  if (tool !== undefined) return { intent, tool: tool.tool, elapsedMs: tool.elapsedMs, waiting };
  const runIds = entities.sessions[sessionId]?.runIds ?? [];
  const last = runIds.at(-1);
  if (last === undefined || entities.runs[last]?.status !== "running") return undefined;
  return { intent, tool: undefined, elapsedMs: 0, waiting };
}

export function formatElapsed(ms: number, config: IntentConfig): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}${config.unitSeconds}`;
  if (ms < 60_000) return `${Math.floor(ms / 1000)}${config.unitSeconds}`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${minutes}${config.unitMinutes}${String(seconds).padStart(2, "0")}${config.unitSeconds}`;
}

export function intentText(model: IntentModel, config: IntentConfig): string {
  const parts: string[] = [];
  if (model.intent !== "") parts.push(model.intent);
  if (model.tool !== undefined) {
    const time = formatElapsed(model.elapsedMs, config);
    parts.push(config.hiddenTools.includes(model.tool) ? time : `${model.tool} ${time}`);
  }
  return parts.length === 0 ? config.working : parts.join(config.separator);
}
