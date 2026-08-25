import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export const COMPACTION_SEGMENTS_TYPE = "sypi.compaction.segments";
export const DEFAULT_COMPACTION_SEGMENT_SIZE = 20;

export interface CompactionSegmentMessage {
  readonly role: string;
  readonly content?: unknown;
}

export interface CompactionSegmentWriteResult {
  readonly paths: readonly string[];
  readonly pointerText: string;
}

function safeSessionId(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return safe === "" || safe === "." || safe === ".." ? "session" : safe;
}

/** Global, session-keyed recovery directory. Never resolves below a project. */
export function compactionSegmentsDir(agentDir: string, sessionId: string): string {
  const root = join(agentDir, "compaction", "segments");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const directory = join(root, safeSessionId(sessionId));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (
      typeof part === "object" &&
      part !== null &&
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string"
    ) {
      parts.push(part.text);
    }
  }
  return parts.join("\n");
}

export function renderCompactionSegment(
  index: number,
  messages: readonly CompactionSegmentMessage[],
): string {
  const lines: string[] = [`# Segment ${index}`, ""];
  for (const message of messages) {
    lines.push(`## ${message.role}`, "", messageText(message.content), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function formatCompactionSegmentPointers(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  return (
    `Full pre-compaction detail is preserved on disk in ${paths.length} segment ` +
    `file(s). Read any of these with your file-read tool to recover specifics on demand:\n` +
    paths.map((path) => `- ${path}`).join("\n")
  );
}

export function writeCompactionSegments(
  agentDir: string,
  sessionId: string,
  messages: readonly CompactionSegmentMessage[],
  size: number = DEFAULT_COMPACTION_SEGMENT_SIZE,
): CompactionSegmentWriteResult {
  if (messages.length === 0) return { paths: [], pointerText: "" };
  const directory = compactionSegmentsDir(agentDir, sessionId);
  const paths: string[] = [];
  const step = Math.max(1, size);
  for (let start = 0, index = 0; start < messages.length; start += step, index += 1) {
    const path = join(directory, `segment-${String(index).padStart(3, "0")}.md`);
    writeFileSync(path, renderCompactionSegment(index, messages.slice(start, start + step)), {
      encoding: "utf8",
      mode: 0o600,
    });
    paths.push(path);
  }
  return { paths, pointerText: formatCompactionSegmentPointers(paths) };
}

export function compactionSessionId(sessionFile: string | undefined): string {
  const base = basename(sessionFile ?? "").replace(/\.[^.]*$/, "");
  return safeSessionId(base);
}
