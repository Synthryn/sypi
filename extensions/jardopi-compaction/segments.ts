/**
 * jardopi-compaction — segments recovery mode (T-201).
 *
 * When compaction fires with segments mode on, the pre-compaction conversation
 * is chunked into clean per-segment markdown files written to GLOBAL jardopi
 * state (`~/.pi/agent/jardopi/compaction/segments/<session>/`, via `stateDir` —
 * NEVER the user repo, L3). The summary is then asked to carry the segment file
 * paths as pointers, so the model can re-read a segment ON DEMAND with its
 * ordinary file-read tool (progressive disclosure — no extra tool, no per-turn
 * cost). Everything here is pure/host-scoped so it unit-tests without Pi.
 */
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { stateDir } from "../../core/index.ts";

/** Messages per segment file — a chunk small enough to re-read cheaply on demand. */
export const DEFAULT_SEGMENT_SIZE = 20;

/** The minimal message shape segments need (role + arbitrary content). */
export interface SegmentMessage {
  role: string;
  content?: unknown;
}

/** Result of a segment write: the files on disk plus the summary pointer block. */
export interface SegmentWriteResult {
  paths: string[];
  pointerText: string;
}

/** Global segments dir for a session (L3: under jardopi state, never the repo). */
export function segmentsDir(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const segment = safe === "" ? "session" : safe;
  return stateDir(join("compaction", "segments", segment));
}

/** Flatten a message's content into plain text (string, or text parts joined). */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      parts.push((part as { text: string }).text);
    }
  }
  return parts.join("\n");
}

/** Render one chunk of messages as clean markdown. */
export function renderSegment(index: number, messages: readonly SegmentMessage[]): string {
  const lines: string[] = [`# Segment ${index}`, ""];
  for (const message of messages) {
    lines.push(`## ${message.role}`, "", messageText(message.content), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Human/model-readable pointer block listing the segment files (empty when none). */
export function formatPointers(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  const lines = paths.map((path) => `- ${path}`);
  return (
    `Full pre-compaction detail is preserved on disk in ${paths.length} segment ` +
    `file(s). Read any of these with your file-read tool to recover specifics on demand:\n` +
    lines.join("\n")
  );
}

/**
 * Chunk `messages` into per-segment markdown files under the session's global
 * segments dir and return their paths plus the pointer block for the summary.
 * With no messages, writes nothing and returns an empty pointer.
 */
export function writeSegments(
  sessionId: string,
  messages: readonly SegmentMessage[],
  size: number = DEFAULT_SEGMENT_SIZE,
): SegmentWriteResult {
  if (messages.length === 0) return { paths: [], pointerText: "" };
  const dir = segmentsDir(sessionId);
  const step = Math.max(1, size);
  const paths: string[] = [];
  for (let start = 0, index = 0; start < messages.length; start += step, index += 1) {
    const chunk = messages.slice(start, start + step);
    const path = join(dir, `segment-${String(index).padStart(3, "0")}.md`);
    writeFileSync(path, renderSegment(index, chunk));
    paths.push(path);
  }
  return { paths, pointerText: formatPointers(paths) };
}

/** Derive a filesystem-safe session id from the session file path. */
export function sessionIdFromFile(sessionFile: string): string {
  const base = basename(sessionFile).replace(/\.[^.]*$/, "");
  return base === "" ? "session" : base;
}

/**
 * When segments mode is on, persist the pre-compaction transcript to global
 * state and fold the segment pointers into the summarize instructions so the
 * generated summary carries re-readable file paths. Off (or no messages) →
 * returns `base` unchanged.
 */
export function withSegmentPointers(
  base: string,
  enabled: boolean,
  sessionFile: string,
  messages: readonly SegmentMessage[],
): string {
  if (!enabled) return base;
  const { pointerText } = writeSegments(sessionIdFromFile(sessionFile), messages);
  if (pointerText === "") return base;
  return (
    `${base}\n\nAfter the summary, append the following segment pointers VERBATIM ` +
    `so the detail stays re-readable on demand:\n${pointerText}`
  );
}
