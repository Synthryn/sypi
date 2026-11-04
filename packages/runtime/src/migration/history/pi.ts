import {
  SessionBuilder,
  isRecord,
  isoOrNull,
  jsonLines,
  str,
  type HistoryProduct,
  type ImportedNode,
  type ImportedPart,
  type ImportedSession,
} from "./model.ts";

/** Session header versions this importer has been written against (Pi / Oh-My-Pi share them). */
const REVIEWED_VERSIONS: readonly number[] = [1, 2, 3];

/**
 * Pi (and its fork Oh-My-Pi) write JSONL sessions: a `session` header (`version`, `id`,
 * `timestamp`, `cwd`) then entries. From version 2 each entry has `id`/`parentId`, forming the
 * branch tree; version 1 is a linear list without ids.
 */
export function parsePiSession(text: string, product: "pi" | "oh-my-pi"): ImportedSession {
  const builder = new SessionBuilder();
  let header: Record<string, unknown> | undefined;
  let previous: string | null = null;
  for (const { line, value } of jsonLines(text, builder)) {
    const type = str(value["type"]);
    if (type === "session" && !header) {
      header = value;
      continue;
    }
    const id = str(value["id"]) ?? `entry-${line}`;
    const parentId = "parentId" in value ? (str(value["parentId"]) ?? null) : previous;
    const timestamp = isoOrNull(value["timestamp"]);
    const built = piEntry(value, type, builder, id);
    if (!built) continue;
    if (builder.addNode({ id, parentId, timestamp, ...built })) previous = id;
  }
  const version = typeof header?.["version"] === "number" ? header["version"] : header ? 1 : null;
  if (version !== null && !REVIEWED_VERSIONS.includes(version))
    builder.diagnose(
      "version-unreviewed",
      `Session format version ${String(version)} is newer than the reviewed versions (${REVIEWED_VERSIONS.join(", ")}); matching entries were imported, others are counted.`,
    );
  return builder.finish(piSummary(product, header, version));
}

function piSummary(
  product: HistoryProduct,
  header: Record<string, unknown> | undefined,
  version: number | null,
): Pick<ImportedSession, "product" | "format" | "sourceSessionId" | "cwd" | "startedAt"> {
  return {
    product,
    format: {
      name: "pi-session-jsonl",
      version: version === null ? null : String(version),
      certainty: header ? "declared" : "shape-only",
    },
    sourceSessionId: str(header?.["id"]) ?? null,
    cwd: str(header?.["cwd"]) ?? null,
    startedAt: isoOrNull(header?.["timestamp"]),
  };
}

type Built = Pick<ImportedNode, "role" | "parts">;

function piEntry(
  entry: Record<string, unknown>,
  type: string | undefined,
  builder: SessionBuilder,
  id: string,
): Built | undefined {
  if (type === "message" && isRecord(entry["message"]))
    return piMessage(entry["message"], builder, id);
  if (type === "compaction" || type === "branch_summary") {
    const summary = str(entry["summary"]);
    return summary
      ? { role: "system", parts: [{ kind: "text", text: builder.cap(summary, id) }] }
      : undefined;
  }
  if (type === "custom_message" || type === "custom") {
    builder.executable("extension", str(entry["customType"]) ?? "custom");
    const content = entry["content"];
    return type === "custom_message" && typeof content === "string"
      ? { role: "system", parts: [{ kind: "text", text: builder.cap(content, id) }] }
      : undefined;
  }
  builder.count(`ignored-record:${(type ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
  return undefined;
}

function piBlocks(content: unknown, builder: SessionBuilder, id: string): ImportedPart[] {
  if (typeof content === "string") return [{ kind: "text", text: builder.cap(content, id) }];
  const parts: ImportedPart[] = [];
  for (const block of Array.isArray(content) ? (content as unknown[]) : []) {
    if (!isRecord(block)) continue;
    const kind = str(block["type"]);
    if (kind === "text") {
      parts.push({ kind: "text", text: builder.cap(str(block["text"]) ?? "", id) });
      const signature = str(block["textSignature"]);
      if (signature)
        parts.push({
          kind: "nonportable",
          provider: "openai",
          label: "text-signature",
          bytes: signature.length,
        });
    } else if (kind === "thinking") {
      parts.push({ kind: "reasoning", text: builder.cap(str(block["thinking"]) ?? "", id) });
      const signature = str(block["thinkingSignature"]);
      if (signature)
        parts.push({
          kind: "nonportable",
          provider: "provider",
          label: "thinking-signature",
          bytes: signature.length,
        });
    } else if (kind === "toolCall") {
      const name = str(block["name"]) ?? "unknown";
      const input = block["arguments"];
      builder.toolSeen(
        name,
        isRecord(input) ? (str(input["agent"]) ?? str(input["subagent_type"])) : undefined,
      );
      parts.push({
        kind: "tool-call",
        callId: str(block["id"]) ?? `${id}:call`,
        name: name.slice(0, 128),
        input: builder.json(input ?? null, id),
      });
    } else if (kind === "image")
      parts.push(
        builder.attach({
          name: "image",
          mediaType: str(block["mimeType"]) ?? "application/octet-stream",
          base64: str(block["data"]),
          nodeId: id,
        }),
      );
    else
      builder.count(`ignored-block:${(kind ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`);
  }
  return parts;
}

function piMessage(
  message: Record<string, unknown>,
  builder: SessionBuilder,
  id: string,
): Built | undefined {
  const role = str(message["role"]);
  if (role === "user") return { role: "user", parts: piBlocks(message["content"], builder, id) };
  if (role === "assistant")
    return { role: "assistant", parts: piBlocks(message["content"], builder, id) };
  if (role === "toolResult") {
    const text = piBlocks(message["content"], builder, id)
      .map((part) => (part.kind === "text" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
    return {
      role: "tool-result",
      parts: [
        {
          kind: "tool-result",
          callId: str(message["toolCallId"]) ?? `${id}:result`,
          text: builder.cap(text, id),
          status: message["isError"] === true ? "error" : "recorded",
        },
      ],
    };
  }
  if (role === "bashExecution") {
    const callId = `${id}:bash`;
    return {
      role: "tool-result",
      parts: [
        {
          kind: "tool-call",
          callId,
          name: "bash",
          input: builder.json({ command: message["command"] ?? null }, id),
        },
        {
          kind: "tool-result",
          callId,
          text: builder.cap(str(message["output"]) ?? "", id),
          status:
            typeof message["exitCode"] === "number" && message["exitCode"] !== 0
              ? "error"
              : "recorded",
        },
      ],
    };
  }
  if (
    role === "branchSummary" ||
    role === "compactionSummary" ||
    role === "custom" ||
    role === "hookMessage"
  ) {
    if (role === "custom" || role === "hookMessage")
      builder.executable("extension", str(message["customType"]) ?? role);
    const content =
      str(message["summary"]) ??
      (typeof message["content"] === "string" ? message["content"] : undefined);
    return content
      ? { role: "system", parts: [{ kind: "text", text: builder.cap(content, id) }] }
      : undefined;
  }
  builder.count(
    `ignored-record:message-${(role ?? "untyped").replace(/[^\w-]/gu, "?").slice(0, 40)}`,
  );
  return undefined;
}
