import {
  SessionBuilder,
  isoOrNull,
  jsonLines,
  str,
  type ImportedPart,
  type ImportedSession,
} from "./model.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";

/**
 * Codex rollouts are JSONL files under `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. Current
 * lines are `{timestamp, type, payload}` (`session_meta`, `response_item`, `event_msg`,
 * `turn_context`); older rollouts store the response items bare. The log is linear.
 */
export function parseCodex(text: string): ImportedSession {
  const builder = new SessionBuilder();
  let sessionId: string | null = null;
  let cwd: string | null = null;
  let cliVersion: string | null = null;
  let startedAt: string | null = null;
  let previous: string | null = null;
  for (const { line, value } of jsonLines(text, builder)) {
    const wrapped = isRecord(value["payload"]);
    const payload = wrapped ? (value["payload"] as Record<string, unknown>) : value;
    const outer = wrapped ? str(value["type"]) : undefined;
    if (outer === "session_meta" || (!wrapped && value["id"] && !value["type"])) {
      sessionId ??= str(payload["id"]) ?? null;
      cwd ??= str(payload["cwd"]) ?? null;
      cliVersion ??= str(payload["cli_version"]) ?? null;
      startedAt ??= isoOrNull(payload["timestamp"] ?? value["timestamp"]);
      continue;
    }
    if (wrapped && outer !== "response_item") {
      builder.count(`ignored-record:${(outer ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
      continue;
    }
    const id = `item-${line}`;
    const built = codexItem(payload, builder, id);
    if (!built) continue;
    if (
      builder.addNode({
        id,
        parentId: previous,
        timestamp: isoOrNull(value["timestamp"]),
        ...built,
      })
    )
      previous = id;
  }
  if (cliVersion)
    builder.diagnose(
      "version-unreviewed",
      `Recorded by Codex CLI ${cliVersion}; rollouts carry no schema version, so the shape was matched structurally.`,
    );
  return builder.finish({
    product: "codex",
    format: {
      name: "codex-rollout-jsonl",
      version: cliVersion,
      certainty: cliVersion ? "declared" : "shape-only",
    },
    sourceSessionId: sessionId,
    cwd,
    startedAt,
  });
}

function codexItem(
  item: Record<string, unknown>,
  builder: SessionBuilder,
  id: string,
): { role: "user" | "assistant" | "tool-result" | "system"; parts: ImportedPart[] } | undefined {
  const type = str(item["type"]);
  if (type === "message") {
    const role = str(item["role"]);
    const parts: ImportedPart[] = [];
    const blocks = Array.isArray(item["content"]) ? (item["content"] as unknown[]) : [];
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const kind = str(block["type"]);
      if (kind === "input_text" || kind === "output_text" || kind === "text")
        parts.push({ kind: "text", text: builder.cap(str(block["text"]) ?? "", id) });
      else if (kind === "input_image") {
        const url = str(block["image_url"]) ?? "";
        const data = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/u.exec(url);
        parts.push(
          builder.attach({
            name: "image",
            mediaType: data?.[1] ?? "application/octet-stream",
            base64: data?.[2],
            reference: data ? undefined : url || undefined,
            nodeId: id,
          }),
        );
      } else
        builder.count(`ignored-block:${(kind ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
    }
    return {
      role: role === "assistant" ? "assistant" : role === "user" ? "user" : "system",
      parts,
    };
  }
  if (type === "function_call" || type === "custom_tool_call" || type === "local_shell_call") {
    const name = type === "local_shell_call" ? "shell" : (str(item["name"]) ?? "unknown");
    builder.toolSeen(name);
    const raw = item["arguments"] ?? item["input"] ?? item["action"] ?? null;
    return {
      role: "assistant",
      parts: [
        {
          kind: "tool-call",
          callId: str(item["call_id"]) ?? str(item["id"]) ?? `${id}:call`,
          name: name.slice(0, 128),
          input: typeof raw === "string" ? builder.cap(raw, id, 16 * 1024) : builder.json(raw, id),
        },
      ],
    };
  }
  if (type === "function_call_output" || type === "custom_tool_call_output") {
    const output = item["output"];
    const text =
      typeof output === "string"
        ? output
        : isRecord(output) && typeof output["content"] === "string"
          ? output["content"]
          : builder.json(output ?? null, id);
    return {
      role: "tool-result",
      parts: [
        {
          kind: "tool-result",
          callId: str(item["call_id"]) ?? `${id}:result`,
          text: builder.cap(text, id),
          status: isRecord(output) && output["success"] === false ? "error" : "recorded",
        },
      ],
    };
  }
  if (type === "reasoning") {
    const parts: ImportedPart[] = [];
    for (const entry of Array.isArray(item["summary"]) ? (item["summary"] as unknown[]) : [])
      if (isRecord(entry) && str(entry["text"]))
        parts.push({ kind: "reasoning", text: builder.cap(str(entry["text"]) ?? "", id) });
    const encrypted = str(item["encrypted_content"]);
    if (encrypted)
      parts.push({
        kind: "nonportable",
        provider: "openai",
        label: "encrypted-reasoning",
        bytes: encrypted.length,
      });
    return parts.length > 0 ? { role: "assistant", parts } : undefined;
  }
  builder.count(`ignored-record:${(type ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
  return undefined;
}
