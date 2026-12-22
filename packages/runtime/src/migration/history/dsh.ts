import {
  SessionBuilder,
  isoOrNull,
  jsonLines,
  str,
  type ImportedPart,
  type ImportedSession,
} from "./model.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";

/** Session header versions this importer has been written against. */
const REVIEWED_VERSIONS: readonly number[] = [2, 3, 4];

/** The text blocks of a message's `content`, joined; other block kinds are not text. */
function textOf(content: unknown, builder: SessionBuilder, id: string): string {
  const texts: string[] = [];
  for (const block of Array.isArray(content) ? (content as unknown[]) : [])
    if (isRecord(block) && block["type"] === "text" && typeof block["text"] === "string")
      texts.push(block["text"]);
  return builder.cap(texts.join("\n"), id);
}

/**
 * DSH sessions are JSONL event logs: a `session` header (`version`, `id`, `createdAt` in
 * milliseconds, `cwd`) then `{type, data}` events. Only the conversation events are read
 * (`user/message` typed by the user, `assistant/message`, `tool/result`); runtime context
 * messages, streaming chunks and bookkeeping events are counted, not imported. The log is
 * linear, so each record's parent is the one before it.
 */
export function parseDsh(text: string): ImportedSession {
  const builder = new SessionBuilder();
  let header: Record<string, unknown> | undefined;
  let previous: string | null = null;
  for (const { line, value } of jsonLines(text, builder)) {
    const type = str(value["type"]);
    if (type === "session" && !header) {
      header = value;
      continue;
    }
    const data = isRecord(value["data"]) ? value["data"] : undefined;
    const message = isRecord(data?.["message"]) ? data["message"] : data;
    const id = str(message?.["id"]) ?? `entry-${line}`;
    let node: { role: "user" | "assistant" | "tool-result"; parts: ImportedPart[] } | undefined;
    if (type === "user/message" && data) {
      const source = isRecord(data["source"]) ? str(data["source"]["kind"]) : undefined;
      const body = textOf(data["content"], builder, id);
      if (source === "user" && body !== "")
        node = { role: "user", parts: [{ kind: "text", text: body }] };
      else builder.count("ignored-record:synthetic-user-message");
    } else if (type === "assistant/message" && message) {
      const parts: ImportedPart[] = [];
      for (const block of Array.isArray(message["content"])
        ? (message["content"] as unknown[])
        : []) {
        if (!isRecord(block)) continue;
        const kind = str(block["type"]);
        if (kind === "text")
          parts.push({ kind: "text", text: builder.cap(str(block["text"]) ?? "", id) });
        else if (kind === "reasoning")
          parts.push({ kind: "reasoning", text: builder.cap(str(block["text"]) ?? "", id) });
        else if (kind === "tool-call") {
          const name = str(block["name"]) ?? "unknown";
          builder.toolSeen(name);
          parts.push({
            kind: "tool-call",
            callId: str(block["id"]) ?? `${id}:call`,
            name: name.slice(0, 128),
            input: builder.cap(str(block["arguments"]) ?? "null", id, 16 * 1024),
          });
        } else
          builder.count(
            `ignored-block:${(kind ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`,
          );
      }
      node = { role: "assistant", parts };
    } else if (type === "tool/result" && message) {
      node = {
        role: "tool-result",
        parts: [
          {
            kind: "tool-result",
            callId: str(message["toolCallId"]) ?? `${id}:result`,
            text: textOf(message["content"], builder, id),
            status: message["isError"] === true ? "error" : "recorded",
          },
        ],
      };
    } else {
      builder.count(`ignored-record:${(type ?? "untyped").replace(/[^\w/-]/gu, "?").slice(0, 40)}`);
    }
    if (node && builder.addNode({ id, parentId: previous, timestamp: null, ...node }))
      previous = id;
  }
  const version = typeof header?.["version"] === "number" ? header["version"] : null;
  if (version !== null && !REVIEWED_VERSIONS.includes(version))
    builder.diagnose(
      "version-unreviewed",
      `Session format version ${String(version)} is not among the reviewed versions (${REVIEWED_VERSIONS.join(", ")}); matching events were imported, others are counted.`,
    );
  return builder.finish({
    product: "dsh",
    format: {
      name: "dsh-session-jsonl",
      version: version === null ? null : String(version),
      certainty: header ? "declared" : "shape-only",
    },
    sourceSessionId: str(header?.["id"]) ?? null,
    cwd: str(header?.["cwd"]) ?? null,
    startedAt: isoOrNull(header?.["createdAt"]),
  });
}
