import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { type Message, type TextContent } from "@synthryn/sypi-ai";
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { getAgentDir as getDefaultAgentDir } from "../config.ts";
import { normalizePath, resolvePath } from "../utils/paths.ts";
import {
  flushSessionSummaries,
  lookupSessionSummary,
  recordSessionSummary,
  type SessionSummary,
} from "./session-summary-cache.ts";
import { parseSessionEntryLine } from "./session-manager-data.ts";
import type {
  FileEntry,
  SessionHeader,
  SessionInfo,
  SessionMessageEntry,
} from "./session-manager.ts";

const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

function sessionCwdKey(cwd: string): string {
  const resolvedCwd = resolvePath(cwd);
  return `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/**
 * Compute the default session directory for a cwd.
 * Encodes cwd into a safe directory name under ~/.sypi/sessions/.
 */
export function getDefaultSessionDirPath(
  cwd: string,
  agentDir: string = getDefaultAgentDir(),
): string {
  const resolvedAgentDir = resolvePath(agentDir);
  return join(resolvedAgentDir, "sessions", sessionCwdKey(cwd));
}

/** Compute a profile-scoped session directory without creating it. */
export function getProfileSessionDirPath(
  cwd: string,
  profile: string,
  agentDir: string = getDefaultAgentDir(),
): string {
  if (!PROFILE_NAME_PATTERN.test(profile)) {
    throw new Error(`invalid profile name ${JSON.stringify(profile)}`);
  }

  return join(resolvePath(agentDir), "profiles", profile, "sessions", sessionCwdKey(cwd));
}

/** Compute and create a profile-scoped session directory. */
export function getProfileSessionDir(
  cwd: string,
  profile: string,
  agentDir: string = getDefaultAgentDir(),
): string {
  const sessionDir = getProfileSessionDirPath(cwd, profile, agentDir);
  if (!existsSync(sessionDir)) {
    mkdirSync(sessionDir, { recursive: true });
  }
  return sessionDir;
}

/** Identify a profile-scoped default directory without knowing the state root. */
export function isProfileSessionDirPath(cwd: string, sessionDir: string): boolean {
  const parts = normalizePath(sessionDir).split(/[\\/]/u);
  const profileIndex = parts.lastIndexOf("profiles");
  return (
    profileIndex >= 0 &&
    profileIndex + 3 === parts.length - 1 &&
    PROFILE_NAME_PATTERN.test(parts[profileIndex + 1] ?? "") &&
    parts[profileIndex + 2] === "sessions" &&
    parts[profileIndex + 3] === sessionCwdKey(cwd)
  );
}

export function getDefaultSessionDir(cwd: string, agentDir: string = getDefaultAgentDir()): string {
  const sessionDir = getDefaultSessionDirPath(cwd, agentDir);
  if (!existsSync(sessionDir)) {
    mkdirSync(sessionDir, { recursive: true });
  }
  return sessionDir;
}

const SESSION_READ_BUFFER_SIZE = 1024 * 1024;
const SESSION_HEADER_READ_BUFFER_SIZE = 4096;
/** Bound synchronous header discovery while allowing large cwd and custom metadata fields. */
const MAX_SESSION_HEADER_SCAN_BYTES = 1024 * 1024;

export class SessionHeaderScanLimitError extends Error {
  constructor(filePath: string) {
    super(`Session header exceeds ${MAX_SESSION_HEADER_SCAN_BYTES}-byte scan limit: ${filePath}`);
    this.name = "SessionHeaderScanLimitError";
  }
}

/** Exported for testing */
export function loadEntriesFromFile(filePath: string): FileEntry[] {
  const resolvedFilePath = normalizePath(filePath);
  if (!existsSync(resolvedFilePath)) return [];

  const entries: FileEntry[] = [];
  const fd = openSync(resolvedFilePath, "r");
  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);
    let pending = "";

    while (true) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;

      pending += decoder.write(buffer.subarray(0, bytesRead));
      let lineStart = 0;
      let newlineIndex = pending.indexOf("\n", lineStart);
      while (newlineIndex !== -1) {
        const entry = parseSessionEntryLine(pending.slice(lineStart, newlineIndex));
        if (entry) entries.push(entry);
        lineStart = newlineIndex + 1;
        newlineIndex = pending.indexOf("\n", lineStart);
      }
      pending = pending.slice(lineStart);
    }

    pending += decoder.end();
    const finalEntry = parseSessionEntryLine(pending);
    if (finalEntry) entries.push(finalEntry);
  } finally {
    closeSync(fd);
  }

  // Validate session header
  if (entries.length === 0) return entries;
  const header = entries[0];
  if (!header || header.type !== "session" || typeof (header as { id?: unknown }).id !== "string") {
    return [];
  }

  return entries;
}

/**
 * Inspect a physical line while searching for the first parsed session entry.
 * Blank and malformed lines are skipped to match loadEntriesFromFile().
 * Returns undefined to keep scanning, null for a parsed non-header entry, or the header.
 */
function parseSessionHeaderCandidate(line: string): SessionHeader | null | undefined {
  if (!line.trim()) return undefined;
  const entry = parseSessionEntryLine(line);
  if (!entry) return undefined;
  if (entry.type !== "session" || typeof (entry as { id?: unknown }).id !== "string") return null;
  return entry;
}

export function readSessionHeader(filePath: string): SessionHeader | null {
  const fd = openSync(filePath, "r");
  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(SESSION_HEADER_READ_BUFFER_SIZE);
    const lineChunks: string[] = [];
    let scannedBytes = 0;

    while (scannedBytes < MAX_SESSION_HEADER_SCAN_BYTES) {
      const readLength = Math.min(buffer.length, MAX_SESSION_HEADER_SCAN_BYTES - scannedBytes);
      const bytesRead = readSync(fd, buffer, 0, readLength, null);
      if (bytesRead === 0) {
        lineChunks.push(decoder.end());
        return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
      }
      scannedBytes += bytesRead;

      const chunk = decoder.write(buffer.subarray(0, bytesRead));
      let lineStart = 0;
      let newlineIndex = chunk.indexOf("\n", lineStart);
      while (newlineIndex !== -1) {
        lineChunks.push(chunk.slice(lineStart, newlineIndex));
        const header = parseSessionHeaderCandidate(lineChunks.join(""));
        if (header !== undefined) return header;
        lineChunks.length = 0;
        lineStart = newlineIndex + 1;
        newlineIndex = chunk.indexOf("\n", lineStart);
      }
      lineChunks.push(chunk.slice(lineStart));
    }

    // Probe for EOF so a final header without a newline is allowed when it ends
    // exactly at the scan limit. Any additional byte exceeds the bounded scan.
    const probe = Buffer.allocUnsafe(1);
    if (readSync(fd, probe, 0, probe.length, null) === 0) {
      lineChunks.push(decoder.end());
      return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
    }
    throw new SessionHeaderScanLimitError(filePath);
  } finally {
    closeSync(fd);
  }
}

function readSessionHeaderForDiscovery(filePath: string): SessionHeader | null {
  try {
    return readSessionHeader(filePath);
  } catch {
    // Discovery is best-effort: unreadable or oversized files are not sessions,
    // and one corrupt file must not prevent other sessions from being found.
    return null;
  }
}

export function getSessionHeaderCwd(header: SessionHeader): string | undefined {
  const cwd = (header as { cwd?: unknown }).cwd;
  return typeof cwd === "string" ? cwd : undefined;
}

export function sessionCwdMatches(cwd: string | undefined, resolvedCwd: string): boolean {
  return cwd !== undefined && cwd !== "" && resolvePath(cwd) === resolvedCwd;
}

/** Exported for testing */
export function findMostRecentSession(sessionDir: string, cwd?: string): string | null {
  const resolvedSessionDir = normalizePath(sessionDir);
  const resolvedCwd = cwd ? resolvePath(cwd) : undefined;
  try {
    const files = readdirSync(resolvedSessionDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(resolvedSessionDir, f))
      .map((path) => ({ path, header: readSessionHeaderForDiscovery(path) }))
      .filter(
        (file): file is { path: string; header: SessionHeader } =>
          file.header !== null &&
          (!resolvedCwd || sessionCwdMatches(getSessionHeaderCwd(file.header), resolvedCwd)),
      )
      .map(({ path }) => ({ path, mtime: statSync(path).mtime }))
      .toSorted((a, b) => b.mtime.getTime() - a.mtime.getTime());

    return files[0]?.path || null;
  } catch {
    // Directory access and stat races make recent-session discovery unavailable.
    return null;
  }
}

function isMessageWithContent(message: AgentMessage): message is Message {
  return typeof (message as Message).role === "string" && "content" in message;
}

function extractTextContent(message: Message): string {
  const content = message.content;
  if (typeof content === "string") {
    return content;
  }
  return content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join(" ");
}

function getMessageActivityTime(entry: SessionMessageEntry): number | undefined {
  const message = entry.message;
  if (!isMessageWithContent(message)) return undefined;
  if (message.role !== "user" && message.role !== "assistant") return undefined;

  const msgTimestamp = (message as { timestamp?: number }).timestamp;
  if (typeof msgTimestamp === "number") {
    return msgTimestamp;
  }

  const t = new Date(entry.timestamp).getTime();
  return Number.isNaN(t) ? undefined : t;
}

function sessionInfoFromSummary(filePath: string, summary: SessionSummary): SessionInfo {
  const info: SessionInfo = {
    path: filePath,
    id: summary.id,
    cwd: summary.cwd,
    created: new Date(summary.createdMs),
    modified: new Date(summary.modifiedMs),
    messageCount: summary.messageCount,
    firstMessage: summary.firstMessage,
  };
  if (summary.name !== undefined) info.name = summary.name;
  if (summary.parentSessionPath !== undefined) info.parentSessionPath = summary.parentSessionPath;
  return info;
}

async function buildSessionInfo(filePath: string): Promise<SessionInfo | null> {
  try {
    const stats = await stat(filePath);
    const cached = lookupSessionSummary(filePath, stats.mtimeMs, stats.size);
    if (cached) return sessionInfoFromSummary(filePath, cached);

    let header: SessionHeader | null = null;
    let messageCount = 0;
    let firstMessage = "";
    let name: string | undefined;
    let lastActivityTime: number | undefined;

    const rl = createInterface({
      input: createReadStream(filePath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });

    for await (const line of rl) {
      const entry = parseSessionEntryLine(line);
      if (!entry) continue;

      if (!header) {
        if (entry.type !== "session") return null;
        header = entry;
        continue;
      }

      // Extract session name (use latest, including explicit clears)
      if (entry.type === "session_info") {
        name = entry.name?.trim() || undefined;
      }

      if (entry.type !== "message") continue;
      messageCount++;

      const activityTime = getMessageActivityTime(entry);
      if (typeof activityTime === "number") {
        lastActivityTime = Math.max(lastActivityTime ?? 0, activityTime);
      }

      const message = entry.message;
      if (!isMessageWithContent(message)) continue;
      if (message.role !== "user" && message.role !== "assistant") continue;

      if (firstMessage) continue;
      const textContent = extractTextContent(message);
      if (textContent && message.role === "user") {
        firstMessage = textContent;
      }
    }

    if (!header) return null;

    const cwd = typeof header.cwd === "string" ? header.cwd : "";
    const parentSessionPath = header.parentSession;
    const headerTime =
      typeof header.timestamp === "string" ? new Date(header.timestamp).getTime() : NaN;
    const modified =
      typeof lastActivityTime === "number" && lastActivityTime > 0
        ? new Date(lastActivityTime)
        : !Number.isNaN(headerTime)
          ? new Date(headerTime)
          : stats.mtime;

    const summary: SessionSummary = {
      id: header.id,
      cwd,
      createdMs: new Date(header.timestamp).getTime(),
      modifiedMs: modified.getTime(),
      messageCount,
      firstMessage: firstMessage || "(no messages)",
    };
    if (name !== undefined) summary.name = name;
    if (parentSessionPath !== undefined) summary.parentSessionPath = parentSessionPath;
    recordSessionSummary(filePath, stats.mtimeMs, stats.size, summary);
    return sessionInfoFromSummary(filePath, summary);
  } catch {
    return null;
  }
}

/**
 * Concatenated user and assistant text of one session, for content search.
 * Separate from `buildSessionInfo` because listing needs the summary and not
 * the body; only a session the user actually searches pays this read.
 */
async function readSessionText(filePath: string): Promise<string> {
  const parts: string[] = [];
  try {
    const rl = createInterface({
      input: createReadStream(filePath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      const entry = parseSessionEntryLine(line);
      if (!entry || entry.type !== "message") continue;
      const message = entry.message;
      if (!isMessageWithContent(message)) continue;
      if (message.role !== "user" && message.role !== "assistant") continue;
      const textContent = extractTextContent(message);
      if (textContent) parts.push(textContent);
    }
  } catch {
    return parts.join(" ");
  }
  return parts.join(" ");
}

/**
 * Hydrate `allMessagesText` on the given sessions so content search can match
 * against message bodies. Safe to call repeatedly: an already-hydrated session
 * is skipped, so re-running after a partial pass only reads what is missing.
 */
export async function loadSessionSearchText(
  sessions: readonly SessionInfo[],
  signal?: AbortSignal,
): Promise<void> {
  const pending = sessions.filter((session) => session.allMessagesText === undefined);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < pending.length) {
      if (signal?.aborted) return;
      const session = pending[nextIndex++];
      if (!session) return;
      session.allMessagesText = await readSessionText(session.path);
    }
  };

  const workers = Math.min(MAX_CONCURRENT_SESSION_INFO_LOADS, pending.length);
  await Promise.all(Array.from({ length: workers }, worker));
}

export type SessionListProgress = (loaded: number, total: number) => void;

const MAX_CONCURRENT_SESSION_INFO_LOADS = 10;

export async function buildSessionInfosWithConcurrency(
  files: string[],
  onLoaded: () => void,
): Promise<(SessionInfo | null)[]> {
  const results: (SessionInfo | null)[] = files.map(() => null);
  const inFlight = new Set<Promise<void>>();
  let nextIndex = 0;

  const startNext = (): void => {
    const index = nextIndex++;
    const file = files[index];
    if (!file) return;

    let task: Promise<void>;
    task = buildSessionInfo(file)
      .then((info) => void (results[index] = info))
      .catch(() => {
        results[index] = null;
      })
      .finally(() => {
        inFlight.delete(task);
        onLoaded();
      });
    inFlight.add(task);
  };

  while (nextIndex < files.length || inFlight.size > 0) {
    while (nextIndex < files.length && inFlight.size < MAX_CONCURRENT_SESSION_INFO_LOADS) {
      startNext();
    }
    if (inFlight.size > 0) {
      await Promise.race(inFlight);
    }
  }

  // One write per pass, after every summary this pass produced is in hand.
  flushSessionSummaries();
  return results;
}

export async function listSessionsFromDir(
  dir: string,
  onProgress?: SessionListProgress,
  progressOffset = 0,
  progressTotal?: number,
): Promise<SessionInfo[]> {
  const sessions: SessionInfo[] = [];
  if (!existsSync(dir)) {
    return sessions;
  }

  try {
    const dirEntries = await readdir(dir);
    const files = dirEntries.filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f));
    const total = progressTotal ?? files.length;

    let loaded = 0;
    const results = await buildSessionInfosWithConcurrency(files, () => {
      loaded++;
      onProgress?.(progressOffset + loaded, total);
    });
    for (const info of results) {
      if (info) {
        sessions.push(info);
      }
    }
  } catch {
    // Return empty list on error
  }

  return sessions;
}
