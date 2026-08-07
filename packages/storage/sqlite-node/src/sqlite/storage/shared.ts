import type { SessionTreeEntry } from "@synthryn/sypi-agent-core";
import { SessionError } from "@synthryn/sypi-agent-core";
import { uuidv7 } from "@synthryn/sypi-ai";

export function generateEntryId(byId: { has(id: string): boolean }): string {
  for (let i = 0; i < 100; i++) {
    // The uuidv7 prefix is timestamp-derived and nearly constant between calls
    // (msec resolution, so unchanged across most calls within the same session),
    // so short ids must come from the random tail (last 4 bytes) instead, or two
    // ids minted moments apart - including by two racing connections - would
    // collide deterministically rather than by chance.
    const id = uuidv7().slice(-8);
    if (!byId.has(id)) return id;
  }
  return uuidv7();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function invalidSession(message: string, cause?: Error): SessionError {
  return new SessionError("invalid_session", `Invalid SQLite session: ${message}`, cause);
}

export function invalidEntry(message: string, cause?: Error): SessionError {
  return new SessionError("invalid_entry", `Invalid SQLite session entry: ${message}`, cause);
}

export function leafIdAfterEntry(entry: SessionTreeEntry): string | null {
  return entry.type === "leaf" ? entry.targetId : entry.id;
}
