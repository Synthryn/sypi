import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { uuidv7 } from "@synthryn/sypi-ai";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  createBranchSummaryMessage,
  createCompactionSummaryMessage,
  createCustomMessage,
} from "./messages.ts";
import type {
  CompactionEntry,
  FileEntry,
  SessionContext,
  SessionEntry,
  SessionHeader,
  SessionLedgerEntry,
  SessionLedgerReadOptions,
  SessionMessageEntry,
} from "./session-manager.ts";

export const CURRENT_SESSION_VERSION = 4;

export function createSessionId(): string {
  return uuidv7();
}

export function assertValidSessionId(id: string): void {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id)) {
    throw new Error(
      "Session id must be non-empty, contain only alphanumeric characters, '-', '_', and '.', and start and end with an alphanumeric character",
    );
  }
}

/** Generate a unique short ID (8 hex chars, collision-checked) */
export function generateId(byId: { has(id: string): boolean }): string {
  for (let i = 0; i < 100; i++) {
    const id = randomUUID().slice(0, 8);
    if (!byId.has(id)) return id;
  }
  // Fallback to full UUID if somehow we have collisions
  return randomUUID();
}

/** Migrate v1 → v2: add id/parentId tree structure. Mutates in place. */
function migrateV1ToV2(entries: FileEntry[]): void {
  const ids = new Set<string>();
  let prevId: string | null = null;

  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 2;
      continue;
    }

    entry.id = generateId(ids);
    ids.add(entry.id);
    entry.parentId = prevId;
    prevId = entry.id;

    // Convert firstKeptEntryIndex to firstKeptEntryId for compaction
    if (entry.type === "compaction") {
      const comp = entry as CompactionEntry & { firstKeptEntryIndex?: number };
      if (typeof comp.firstKeptEntryIndex === "number") {
        const targetEntry = entries[comp.firstKeptEntryIndex];
        if (targetEntry && targetEntry.type !== "session") {
          comp.firstKeptEntryId = targetEntry.id;
        }
        delete comp.firstKeptEntryIndex;
      }
    }
  }
}

/** Migrate v2 → v3: rename hookMessage role to custom. Mutates in place. */
function migrateV2ToV3(entries: FileEntry[]): void {
  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 3;
      continue;
    }

    // Update message entries with hookMessage role
    if (entry.type === "message") {
      const msgEntry = entry as SessionMessageEntry;
      if (msgEntry.message && (msgEntry.message as { role: string }).role === "hookMessage") {
        (msgEntry.message as { role: string }).role = "custom";
      }
    }
  }
}

/** Migrate v3 → v4: session token and retry entries are additive. */
function migrateV3ToV4(entries: FileEntry[]): void {
  for (const entry of entries) {
    if (entry.type === "session") entry.version = 4;
  }
}

/**
 * Run all necessary migrations to bring entries to current version.
 * Mutates entries in place. Returns true if any migration was applied.
 */
export function migrateToCurrentVersion(entries: FileEntry[]): boolean {
  const header = entries.find((e) => e.type === "session") as SessionHeader | undefined;
  const version = header?.version ?? 1;

  if (version >= CURRENT_SESSION_VERSION) return false;

  if (version < 2) migrateV1ToV2(entries);
  if (version < 3) migrateV2ToV3(entries);
  if (version < 4) migrateV3ToV4(entries);

  return true;
}

/** Exported for testing */
export function migrateSessionEntries(entries: FileEntry[]): void {
  migrateToCurrentVersion(entries);
}

/** The message fields consumers dereference without a guard. */
const MESSAGE_PAYLOAD_SCHEMA = Type.Object({ role: Type.String() });
const ASSISTANT_MODEL_SCHEMA = Type.Object({
  role: Type.Literal("assistant"),
  provider: Type.String(),
  model: Type.String(),
});

/**
 * Reject only entries no consumer can use. Tree fields are absent from v1 files
 * and added by migration, so they cannot be required here; a message payload
 * that is not role-tagged has no such excuse and would crash context building.
 */
function isUsableFileEntry(value: unknown): value is FileEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as { type?: unknown; message?: unknown };
  return entry.type !== "message" || Check(MESSAGE_PAYLOAD_SCHEMA, entry.message);
}

/** Exported for compaction.test.ts */
export function parseSessionEntries(content: string): FileEntry[] {
  const entries: FileEntry[] = [];
  const lines = content.trim().split("\n");

  for (const line of lines) {
    if (!line.trim()) continue;
    const entry = parseSessionEntryLine(line);
    if (entry) entries.push(entry);
  }

  return entries;
}

function isSessionLedgerEntry(entry: unknown): entry is SessionLedgerEntry {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  if (
    typeof record["id"] !== "string" ||
    (typeof record["parentId"] !== "string" && record["parentId"] !== null) ||
    typeof record["timestamp"] !== "string" ||
    typeof record["provider"] !== "string" ||
    typeof record["modelId"] !== "string"
  ) {
    return false;
  }
  if (record["type"] === "token_usage") {
    return ["input", "output", "cacheRead", "cacheWrite"].every(
      (key) => typeof record[key] === "number" && Number.isFinite(record[key]),
    );
  }
  return (
    record["type"] === "retry" &&
    typeof record["attempt"] === "number" &&
    Number.isInteger(record["attempt"]) &&
    ["scheduled", "succeeded", "failed", "cancelled"].includes(String(record["outcome"]))
  );
}

/**
 * Read a bounded, content-free history from recently saved sibling sessions.
 * Malformed/unreadable files and non-ledger records are ignored.
 */
export async function readSessionLedgerHistory(
  sessionDir: string,
  options: SessionLedgerReadOptions = {},
): Promise<SessionLedgerEntry[]> {
  const maxSessions = options.maxSessions ?? 24;
  const maxEntries = options.maxEntries ?? 512;
  if (
    !Number.isInteger(maxSessions) ||
    maxSessions < 1 ||
    !Number.isInteger(maxEntries) ||
    maxEntries < 1
  ) {
    return [];
  }
  let names: string[];
  try {
    names = (await readdir(sessionDir)).filter((name) => name.endsWith(".jsonl")).toSorted();
  } catch {
    return [];
  }
  const excluded =
    options.excludeSessionFile === undefined ? undefined : resolve(options.excludeSessionFile);
  const files = names
    .map((name) => join(sessionDir, name))
    .filter((file) => excluded === undefined || resolve(file) !== excluded)
    .slice(-maxSessions);
  const entries: SessionLedgerEntry[] = [];
  for (const file of files) {
    try {
      for (const entry of parseSessionEntries(await readFile(file, "utf8"))) {
        if (!isSessionLedgerEntry(entry)) continue;
        entries.push(entry);
        if (entries.length >= maxEntries) return entries;
      }
    } catch {
      // One corrupt session must not make history unavailable.
    }
  }
  return entries;
}

export function getLatestCompactionEntry(entries: SessionEntry[]): CompactionEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type === "compaction") {
      return entry;
    }
  }
  return null;
}

function buildEntryIndex(
  entries: SessionEntry[],
  byId?: Map<string, SessionEntry>,
): Map<string, SessionEntry> {
  if (byId) return byId;
  const index = new Map<string, SessionEntry>();
  for (const entry of entries) {
    index.set(entry.id, entry);
  }
  return index;
}

function buildSessionPath(
  entries: SessionEntry[],
  leafId?: string | null,
  byId?: Map<string, SessionEntry>,
): SessionEntry[] {
  const index = buildEntryIndex(entries, byId);
  let leaf: SessionEntry | undefined;
  if (leafId === null) {
    return [];
  }
  if (leafId) {
    leaf = index.get(leafId);
  }
  leaf ??= entries[entries.length - 1];
  if (!leaf) {
    return [];
  }

  const path: SessionEntry[] = [];
  let current: SessionEntry | undefined = leaf;
  while (current) {
    path.push(current);
    current = current.parentId ? index.get(current.parentId) : undefined;
  }
  path.reverse();
  return path;
}

function getSessionContextSettings(
  path: SessionEntry[],
): Pick<SessionContext, "thinkingLevel" | "model"> {
  let thinkingLevel = "off";
  let model: { provider: string; modelId: string } | null = null;

  for (const entry of path) {
    if (entry.type === "thinking_level_change") {
      thinkingLevel = entry.thinkingLevel;
    } else if (entry.type === "model_change") {
      model = { provider: entry.provider, modelId: entry.modelId };
    } else if (entry.type === "message" && Check(ASSISTANT_MODEL_SCHEMA, entry.message)) {
      // Pre-v3 assistant entries can lack provider/model; keeping the previous
      // selection beats resuming onto `undefined`.
      model = { provider: entry.message.provider, modelId: entry.message.model };
    }
  }

  return { thinkingLevel, model };
}

/**
 * Project one selected session entry into LLM/runtime messages.
 * Plain custom entries are display/state entries and do not participate in context.
 */
export function sessionEntryToContextMessages(entry: SessionEntry): AgentMessage[] {
  if (entry.type === "message") {
    const message = entry.message;
    // Loading validates the role but not the body; old versions, forks, or
    // hand-edited files can contain messages with null/missing content.
    if (
      (message.role === "user" || message.role === "assistant" || message.role === "toolResult") &&
      (message.content === null || message.content === undefined)
    ) {
      return [{ ...message, content: [] }];
    }
    return [message];
  }
  if (entry.type === "custom_message") {
    return [
      createCustomMessage(
        entry.customType,
        entry.content ?? [],
        entry.display,
        entry.details,
        entry.timestamp,
      ),
    ];
  }
  if (entry.type === "branch_summary" && entry.summary) {
    return [createBranchSummaryMessage(entry.summary, entry.fromId, entry.timestamp)];
  }
  if (entry.type === "compaction") {
    return [createCompactionSummaryMessage(entry.summary, entry.tokensBefore, entry.timestamp)];
  }
  return [];
}

/**
 * Build the active, compaction-aware session entry list.
 *
 * This follows the current leaf path. If the path contains compaction entries,
 * the latest compaction is represented by the compaction entry itself, followed
 * by the kept entries starting at firstKeptEntryId and all entries after the
 * compaction entry. Older summarized entries are omitted.
 */
export function buildContextEntries(
  entries: SessionEntry[],
  leafId?: string | null,
  byId?: Map<string, SessionEntry>,
): SessionEntry[] {
  const path = buildSessionPath(entries, leafId, byId);
  let compaction: CompactionEntry | null = null;

  for (const entry of path) {
    if (entry.type === "compaction") {
      compaction = entry;
    }
  }

  if (!compaction) {
    return path;
  }

  const compactionIdx = path.findIndex((entry) => entry.id === compaction.id);
  if (compactionIdx < 0) {
    return path;
  }

  const contextEntries: SessionEntry[] = [compaction];
  let foundFirstKept = false;
  for (let i = 0; i < compactionIdx; i++) {
    const entry = path[i];
    if (!entry) continue;
    if (entry.id === compaction.firstKeptEntryId) {
      foundFirstKept = true;
    }
    if (foundFirstKept) {
      contextEntries.push(entry);
    }
  }
  contextEntries.push(...path.slice(compactionIdx + 1));
  return contextEntries;
}

/**
 * Build the session context from entries using tree traversal.
 * If leafId is provided, walks from that entry to root.
 * Handles compaction and branch summaries along the path.
 */
export function buildSessionContext(
  entries: SessionEntry[],
  leafId?: string | null,
  byId?: Map<string, SessionEntry>,
): SessionContext {
  const path = buildSessionPath(entries, leafId, byId);
  const { thinkingLevel, model } = getSessionContextSettings(path);
  const messages = buildContextEntries(entries, leafId, byId).flatMap(
    sessionEntryToContextMessages,
  );
  return { messages, thinkingLevel, model };
}

export function parseSessionEntryLine(line: string): FileEntry | null {
  if (!line.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // Skip malformed lines
    return null;
  }
  return isUsableFileEntry(parsed) ? parsed : null;
}
