import type {
  PluginHostSessionListValue,
  PluginHostSessionRead,
  PluginHostSessionTranscriptValue,
} from "../../protocol/src/plugin-host-contract.ts";
import { isRecord } from "./text.ts";

/** Lists the profile's most recent past sessions in this workspace. Needs the `session.read` capability. */
export const listSessions = (limit?: number): PluginHostSessionRead => ({
  kind: "session.read",
  ...(limit === undefined ? {} : { limit }),
});

/** Reads one past session's user and assistant text, cut to `maxChars`. Needs the `session.read` capability. */
export const readSession = (sessionId: string, maxChars?: number): PluginHostSessionRead => ({
  kind: "session.read",
  sessionId,
  ...(maxChars === undefined ? {} : { maxChars }),
});

const str = (value: unknown): value is string => typeof value === "string";

/** The value of an executed listing; throws when the host sent something else. */
export function expectSessionList(value: unknown): PluginHostSessionListValue {
  if (isRecord(value) && Array.isArray(value["sessions"])) {
    const sessions: PluginHostSessionListValue["sessions"][number][] = [];
    for (const row of value["sessions"] as readonly unknown[]) {
      if (
        !isRecord(row) ||
        !str(row["id"]) ||
        !str(row["title"]) ||
        !str(row["lastActivity"]) ||
        typeof row["turns"] !== "number"
      )
        return unexpected();
      sessions.push({
        id: row["id"],
        title: row["title"],
        lastActivity: row["lastActivity"],
        turns: row["turns"],
      });
    }
    return { sessions };
  }
  return unexpected();
}

/** The value of an executed read; throws when the host sent something else. */
export function expectSessionTranscript(value: unknown): PluginHostSessionTranscriptValue {
  if (
    isRecord(value) &&
    str(value["sessionId"]) &&
    str(value["title"]) &&
    str(value["text"]) &&
    typeof value["truncated"] === "boolean"
  )
    return {
      sessionId: value["sessionId"],
      title: value["title"],
      text: value["text"],
      truncated: value["truncated"],
    };
  return unexpected();
}

function unexpected(): never {
  throw new TypeError("The host answered session.read with an unexpected value");
}
