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
 * Claude Code stores one JSONL file per session under `~/.claude/projects/<project>/<id>.jsonl`.
 * Each `user`/`assistant` line has `uuid`, `parentUuid` (the branch structure), `timestamp`,
 * `sessionId`, `cwd`, `version` and an Anthropic-style `message`.
 */
export function parseClaudeCode(text: string): ImportedSession {
  const builder = new SessionBuilder();
  const versions = new Set<string>();
  let sessionId: string | null = null;
  let cwd: string | null = null;
  let startedAt: string | null = null;
  for (const { value } of jsonLines(text, builder)) {
    const version = str(value["version"]);
    if (version) versions.add(version.slice(0, 32));
    sessionId ??= str(value["sessionId"]) ?? null;
    cwd ??= str(value["cwd"]) ?? null;
    const type = str(value["type"]);
    if ((type === "user" || type === "assistant") && isRecord(value["message"])) {
      const id = str(value["uuid"]);
      if (!id) {
        builder.count("record-without-identity");
        continue;
      }
      const timestamp = isoOrNull(value["timestamp"]);
      startedAt ??= timestamp;
      const parts = claudeParts(value["message"]["content"], builder, id);
      const onlyResults =
        parts.some((part) => part.kind === "tool-result") &&
        parts.every((part) => part.kind === "tool-result" || part.kind === "attachment");
      builder.addNode({
        id,
        parentId: str(value["parentUuid"]) ?? null,
        role: type === "assistant" ? "assistant" : onlyResults ? "tool-result" : "user",
        timestamp,
        parts,
      });
    } else if (type === "attachment" && isRecord(value["attachment"])) {
      const kind = str(value["attachment"]["type"]);
      if (kind?.startsWith("hook_"))
        builder.executable("hook", str(value["attachment"]["hookName"]) ?? kind);
      else builder.count("ignored-record:attachment");
    } else if (
      type === "system" &&
      (Array.isArray(value["hookInfos"]) || /hook/iu.test(str(value["subtype"]) ?? ""))
    ) {
      builder.executable("hook", str(value["subtype"]) ?? "hook");
    } else
      builder.count(`ignored-record:${(type ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
  }
  if (versions.size > 0)
    builder.diagnose(
      "version-unreviewed",
      `Recorded by Claude Code ${[...versions].toSorted().join(", ")}; the line shape was matched structurally, not per release. Unrecognised blocks are counted, not guessed.`,
    );
  return builder.finish({
    product: "claude-code",
    format: {
      name: "claude-code-jsonl",
      version: versions.size > 0 ? [...versions].toSorted().join(", ") : null,
      certainty: versions.size > 0 ? "declared" : "shape-only",
    },
    sourceSessionId: sessionId,
    cwd,
    startedAt,
  });
}

function claudeParts(content: unknown, builder: SessionBuilder, nodeId: string): ImportedPart[] {
  if (typeof content === "string") return [{ kind: "text", text: builder.cap(content, nodeId) }];
  if (!Array.isArray(content)) return [];
  const parts: ImportedPart[] = [];
  for (const block of content as unknown[]) {
    if (!isRecord(block)) continue;
    const type = str(block["type"]);
    if (type === "text")
      parts.push({ kind: "text", text: builder.cap(str(block["text"]) ?? "", nodeId) });
    else if (type === "thinking") {
      parts.push({ kind: "reasoning", text: builder.cap(str(block["thinking"]) ?? "", nodeId) });
      const signature = str(block["signature"]);
      if (signature)
        parts.push({
          kind: "nonportable",
          provider: "anthropic",
          label: "thinking-signature",
          bytes: signature.length,
        });
    } else if (type === "redacted_thinking")
      parts.push({
        kind: "nonportable",
        provider: "anthropic",
        label: "redacted-thinking",
        bytes: (str(block["data"]) ?? "").length,
      });
    else if (type === "tool_use") {
      const name = str(block["name"]) ?? "unknown";
      const input = block["input"];
      builder.toolSeen(name, isRecord(input) ? str(input["subagent_type"]) : undefined);
      parts.push({
        kind: "tool-call",
        callId: str(block["id"]) ?? `${nodeId}:call`,
        name: name.slice(0, 128),
        input: builder.json(input ?? null, nodeId),
      });
    } else if (type === "tool_result") {
      const callId = str(block["tool_use_id"]) ?? `${nodeId}:result`;
      const inner = block["content"];
      let resultText = typeof inner === "string" ? inner : "";
      const extra: ImportedPart[] = [];
      if (Array.isArray(inner))
        for (const item of inner as unknown[]) {
          if (!isRecord(item)) continue;
          if (item["type"] === "text")
            resultText += `${resultText ? "\n" : ""}${str(item["text"]) ?? ""}`;
          else if (item["type"] === "image") extra.push(claudeMedia(item, builder, nodeId));
        }
      parts.push({
        kind: "tool-result",
        callId,
        text: builder.cap(resultText, nodeId),
        status: block["is_error"] === true ? "error" : "recorded",
      });
      parts.push(...extra);
    } else if (type === "image" || type === "document")
      parts.push(claudeMedia(block, builder, nodeId));
    else
      builder.count(`ignored-block:${(type ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
  }
  return parts;
}

function claudeMedia(
  block: Record<string, unknown>,
  builder: SessionBuilder,
  nodeId: string,
): ImportedPart {
  const source = isRecord(block["source"]) ? block["source"] : {};
  const mediaType =
    str(source["media_type"]) ??
    (block["type"] === "image" ? "image/*" : "application/octet-stream");
  return builder.attach({
    name: str(block["title"]) ?? String(block["type"]),
    mediaType: mediaType === "image/*" ? "application/octet-stream" : mediaType,
    base64: source["type"] === "base64" ? str(source["data"]) : undefined,
    reference: str(source["url"]) ?? str(source["file_id"]),
    nodeId,
  });
}
