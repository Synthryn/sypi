import {
  SessionBuilder,
  isoOrNull,
  str,
  type ImportedPart,
  type ImportedSession,
} from "./model.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";

/**
 * OpenCode's JSON storage keeps `session/<project>/<id>.json`, `message/<session>/<id>.json` and
 * `part/<message>/<id>.json`. The reader assembles them; this parser sees the assembled shape.
 * Message order is the id order; an assistant message names its user message in `parentID`.
 */
interface OpenCodeSource {
  readonly session: unknown;
  readonly messages: readonly { readonly info: unknown; readonly parts: readonly unknown[] }[];
}

export function parseOpenCode(source: OpenCodeSource): ImportedSession {
  const builder = new SessionBuilder();
  const session = isRecord(source.session) ? source.session : {};
  let previous: string | null = null;
  for (const message of source.messages) {
    const info = isRecord(message.info) ? message.info : undefined;
    const id = str(info?.["id"]);
    if (!info || !id) {
      builder.count("record-without-identity");
      continue;
    }
    const role = info["role"] === "assistant" ? "assistant" : "user";
    const parentId = role === "assistant" ? (str(info["parentID"]) ?? previous) : previous;
    const timestamp = isoOrNull(isRecord(info["time"]) ? info["time"]["created"] : undefined);
    const parts: ImportedPart[] = [];
    const results: { callId: string; text: string; status: "recorded" | "error" }[] = [];
    for (const raw of message.parts) openCodePart(raw, builder, id, parts, results);
    if (!builder.addNode({ id, parentId, role, timestamp, parts })) continue;
    previous = id;
    for (const result of results)
      builder.addNode({
        id: `${id}:result:${result.callId}`,
        parentId: id,
        role: "tool-result",
        timestamp,
        parts: [{ kind: "tool-result", ...result }],
      });
  }
  const version = str(session["version"]) ?? null;
  if (version)
    builder.diagnose(
      "version-unreviewed",
      `Recorded by OpenCode ${version}; JSON storage has no schema version, so the shape was matched structurally.`,
    );
  return builder.finish({
    product: "opencode",
    format: {
      name: "opencode-json-storage",
      version,
      certainty: version ? "declared" : "shape-only",
    },
    sourceSessionId: str(session["id"]) ?? null,
    cwd: str(session["directory"]) ?? null,
    startedAt: isoOrNull(isRecord(session["time"]) ? session["time"]["created"] : undefined),
  });
}

function openCodePart(
  raw: unknown,
  builder: SessionBuilder,
  id: string,
  parts: ImportedPart[],
  results: { callId: string; text: string; status: "recorded" | "error" }[],
): void {
  if (!isRecord(raw)) return;
  const type = str(raw["type"]);
  if (type === "text") parts.push({ kind: "text", text: builder.cap(str(raw["text"]) ?? "", id) });
  else if (type === "reasoning") {
    parts.push({ kind: "reasoning", text: builder.cap(str(raw["text"]) ?? "", id) });
    if (isRecord(raw["metadata"]))
      parts.push({
        kind: "nonportable",
        provider: Object.keys(raw["metadata"])[0]?.slice(0, 40) ?? "provider",
        label: "reasoning-metadata",
        bytes: JSON.stringify(raw["metadata"]).length,
      });
  } else if (type === "tool") {
    const state = isRecord(raw["state"]) ? raw["state"] : {};
    const name = str(raw["tool"]) ?? "unknown";
    const callId = str(raw["callID"]) ?? str(raw["id"]) ?? `${id}:call`;
    const input = state["input"];
    builder.toolSeen(name, isRecord(input) ? str(input["subagent_type"]) : undefined);
    parts.push({
      kind: "tool-call",
      callId,
      name: name.slice(0, 128),
      input: builder.json(input ?? null, id),
    });
    if (state["status"] === "completed")
      results.push({
        callId,
        text: builder.cap(str(state["output"]) ?? "", id),
        status: "recorded",
      });
    else if (state["status"] === "error")
      results.push({ callId, text: builder.cap(str(state["error"]) ?? "", id), status: "error" });
    for (const attachment of Array.isArray(state["attachments"])
      ? (state["attachments"] as unknown[])
      : [])
      if (isRecord(attachment)) parts.push(openCodeFile(attachment, builder, id));
  } else if (type === "file") parts.push(openCodeFile(raw, builder, id));
  else if (type === "subtask" || type === "agent") {
    const agent = str(raw["agent"]) ?? str(raw["name"]) ?? "agent";
    builder.executable(
      "agent",
      agent,
      'Delegated agent reference. The agent definition was not read or run. The optional "subagents" package can run delegated work after you install it from Plugins → Browse and bind a role yourself.',
    );
    parts.push({
      kind: "text",
      text: `[Delegated to agent "${agent.slice(0, 64)}" in the source; not re-run]`,
    });
  } else
    builder.count(`ignored-block:${(type ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
}

function openCodeFile(
  file: Record<string, unknown>,
  builder: SessionBuilder,
  id: string,
): ImportedPart {
  const url = str(file["url"]) ?? "";
  const data = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/u.exec(url);
  return builder.attach({
    name: str(file["filename"]) ?? "file",
    mediaType: data?.[1] ?? str(file["mime"]) ?? "application/octet-stream",
    base64: data?.[2],
    reference: data ? undefined : url || undefined,
    nodeId: id,
  });
}
