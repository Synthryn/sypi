import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";

/** One saved turn of a session: what was asked and the tool calls that finished in it. */
export interface RecordedTurn {
  readonly submissionId: string;
  readonly prompt: string;
  /** Whether the turn got any reply; a prompt stopped before one is not a turn the user counts. */
  readonly answered: boolean;
  readonly tools: readonly { readonly tool: string; readonly input: string }[];
}

export interface RecordedTurnPage {
  readonly identity: EventHistoryIdentity;
  /** Oldest first. */
  readonly turns: readonly RecordedTurn[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parseTurn(value: unknown): RecordedTurn | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 4) return undefined;
  const { submissionId, prompt, answered, tools } = value;
  if (
    typeof submissionId !== "string" ||
    typeof prompt !== "string" ||
    typeof answered !== "boolean" ||
    !Array.isArray(tools)
  )
    return undefined;
  const parsed: { tool: string; input: string }[] = [];
  for (const item of tools) {
    if (!isRecord(item) || Object.keys(item).length !== 2) return undefined;
    if (typeof item["tool"] !== "string" || typeof item["input"] !== "string") return undefined;
    parsed.push({ tool: item["tool"], input: item["input"] });
  }
  return { submissionId, prompt, answered, tools: parsed };
}

export function parseRecordedTurnPage(value: unknown): RecordedTurnPage | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 2) return undefined;
  const identity = value["identity"];
  const turns = value["turns"];
  if (!isRecord(identity) || !Array.isArray(turns)) return undefined;
  const { runtimeId, historyId, sessionId } = identity;
  if (
    Object.keys(identity).length !== 3 ||
    typeof runtimeId !== "string" ||
    typeof historyId !== "string" ||
    typeof sessionId !== "string"
  )
    return undefined;
  const parsed: RecordedTurn[] = [];
  for (const turn of turns) {
    const row = parseTurn(turn);
    if (row === undefined) return undefined;
    parsed.push(row);
  }
  return { identity: { runtimeId, historyId, sessionId }, turns: parsed };
}
