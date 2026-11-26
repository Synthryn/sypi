import { DatabaseSync } from "node:sqlite";
import { diffLines } from "./diff.ts";

export interface SessionScope {
  readonly runtimeId: string;
  readonly historyId: string;
  readonly sessionId: string;
}

/** One stored conversation row, as the journal keeps it (JSON still encoded). */
export interface StoredRow {
  readonly kind: "user-message" | "assistant-message" | "tool-result";
  readonly effectId: string | null;
  readonly contentJson: string;
  readonly opaqueJson: string | null;
}

export type Item =
  | { readonly kind: "message"; readonly role: "user" | "assistant"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly target: string;
      readonly status: string;
      /** The call's own input as short lines (command, query...), without file bodies. */
      readonly summary: string;
      readonly output: string;
      readonly diff: string;
    };

interface Call {
  readonly id: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parse = (json: string | null): unknown => {
  if (json === null) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

const asObject = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string") return isRecord(value) ? value : {};
  const parsed = parse(value);
  return isRecord(parsed) ? parsed : {};
};

/** Tool calls in a provider's raw reply: Messages blocks, Responses items, Chat tool_calls, Google functionCall. */
export function callsIn(value: unknown, depth = 0): Call[] {
  if (depth > 4) return [];
  if (Array.isArray(value)) return value.flatMap((item) => callsIn(item, depth + 1));
  if (!isRecord(value)) return [];
  const fn = isRecord(value["function"]) ? value["function"] : value;
  // A Responses call item has both: `call_id` is what its result is stored under.
  const id = value["call_id"] ?? value["id"];
  const name = fn["name"];
  const args = fn["input"] ?? fn["args"] ?? fn["arguments"];
  if (typeof id === "string" && typeof name === "string" && args !== undefined)
    return [{ id, name, input: asObject(args) }];
  return Object.values(value).flatMap((item) => callsIn(item, depth + 1));
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  return isRecord(content) ? text(content["text"]) : "";
}

const MAX_OUTPUT = 6000;
const clip = (value: string): string =>
  value.length > MAX_OUTPUT
    ? `${value.slice(0, MAX_OUTPUT)}\n… ${value.length - MAX_OUTPUT} more characters`
    : value;

/** What a tool call asked for, without the bulky fields (a file body or a replacement). */
function summarise(input: Readonly<Record<string, unknown>>): string {
  return Object.entries(input)
    .filter(([key, value]) => key !== "intent" && value !== null && value !== undefined)
    .filter(([key]) => !["replacement", "content", "expectedRevision"].includes(key))
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n");
}

/** A package tool's result names its package and tool; the model only ever saw an opaque alias. */
function packageToolOf(result: Record<string, unknown>): string | undefined {
  if (result["operation"] !== "plugin-tool") return undefined;
  const key = asObject(asObject(result["provenance"])["key"]);
  const pkg = text(key["packageId"]);
  const tool = text(key["contributionId"]);
  if (tool === "") return undefined;
  return tool.startsWith(`${pkg}.`) ? tool : `${pkg}.${tool}`;
}

/**
 * The conversation as a reader sees it: messages in order, each tool call joined with its result.
 * An edit becomes a diff when an earlier read or write of the same file in this session is known.
 */
export function buildItems(rows: readonly StoredRow[]): Item[] {
  const calls = new Map<string, Call>();
  const known = new Map<string, string>();
  const items: Item[] = [];
  for (const row of rows) {
    const content = parse(row.contentJson);
    if (row.kind === "user-message" || row.kind === "assistant-message") {
      const role = row.kind === "user-message" ? "user" : "assistant";
      if (row.kind === "assistant-message")
        for (const call of callsIn(parse(row.opaqueJson))) calls.set(call.id, call);
      const body = messageText(content);
      if (body.trim() !== "") items.push({ kind: "message", role, text: body });
      continue;
    }
    const call = row.effectId === null ? undefined : calls.get(row.effectId);
    const result = asObject(content);
    const input = call?.input ?? {};
    const path = text(input["path"]) || text(result["path"]);
    const status = text(result["status"]) || "completed";
    const packageTool = packageToolOf(result);
    const body = text(
      packageTool === undefined ? result["text"] : asObject(result["value"])["text"],
    );
    let diff = "";
    if (path !== "") {
      const replacement = text(input["replacement"]) || text(input["content"]);
      const before = known.get(path);
      if (replacement !== "") {
        if (before !== undefined && before !== replacement && status === "completed")
          diff = diffLines(before, replacement);
        if (status === "completed") known.set(path, replacement);
      } else if (body !== "" && text(result["operation"]) === "read") known.set(path, body);
    }
    const replacementOnly = diff === "" ? text(input["replacement"]) || text(input["content"]) : "";
    items.push({
      kind: "tool",
      name: packageTool ?? call?.name ?? (text(result["operation"]) || "tool"),
      target: path,
      status,
      summary: summarise(input),
      output: clip(
        replacementOnly ||
          (body !== ""
            ? body
            : JSON.stringify(packageTool === undefined ? result : result["value"])),
      ),
      diff,
    });
  }
  return items;
}

/** Reads one session's conversation straight from the runtime's journal, read-only. */
export function readSession(journalPath: string, scope: SessionScope): Item[] {
  const database = new DatabaseSync(journalPath, { readOnly: true });
  try {
    const rows = database
      .prepare(
        `SELECT kind, effect_id, content_json, opaque_json FROM conversation_records_v1
         WHERE runtime_id = ? AND history_id = ? AND session_id = ?
         ORDER BY length(sequence), sequence`,
      )
      .all(scope.runtimeId, scope.historyId, scope.sessionId) as {
      kind: StoredRow["kind"];
      effect_id: string | null;
      content_json: string;
      opaque_json: string | null;
    }[];
    return buildItems(
      rows.map((row) => ({
        kind: row.kind,
        effectId: row.effect_id,
        contentJson: row.content_json,
        opaqueJson: row.opaque_json,
      })),
    );
  } finally {
    database.close();
  }
}
