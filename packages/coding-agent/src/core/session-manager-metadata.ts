import { CURRENT_SESSION_VERSION } from "./session-manager-data.ts";
import type { FileEntry, SessionEntry, SessionHeader } from "./session-manager.ts";

interface CreateSessionHeaderOptions {
  readonly id: string;
  readonly timestamp: string;
  readonly cwd: string;
  readonly parentSession?: string;
}

/** Build a session header without changing its persisted field order. */
export function createSessionHeader(options: CreateSessionHeaderOptions): SessionHeader {
  const header: SessionHeader = {
    type: "session",
    version: CURRENT_SESSION_VERSION,
    id: options.id,
    timestamp: options.timestamp,
    cwd: options.cwd,
  };
  if (options.parentSession !== undefined) header.parentSession = options.parentSession;
  return header;
}

export function getSessionHeader(fileEntries: readonly FileEntry[]): SessionHeader | null {
  const header = fileEntries.find((entry) => entry.type === "session");
  return header ? (header as SessionHeader) : null;
}

export function sanitizeSessionName(name: string): string {
  return name.replace(/[\r\n]+/g, " ").trim();
}

export function getSessionName(entries: readonly SessionEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type === "session_info") {
      return entry.name?.trim() || undefined;
    }
  }
  return undefined;
}

/** Resolved label metadata retained separately from append-only session entries. */
export class SessionMetadataIndex {
  private readonly labelsById = new Map<string, string>();
  private readonly labelTimestampsById = new Map<string, string>();

  reset(): void {
    this.labelsById.clear();
    this.labelTimestampsById.clear();
  }

  apply(entry: SessionEntry): void {
    if (entry.type !== "label") return;
    if (entry.label) {
      this.labelsById.set(entry.targetId, entry.label);
      this.labelTimestampsById.set(entry.targetId, entry.timestamp);
    } else {
      this.labelsById.delete(entry.targetId);
      this.labelTimestampsById.delete(entry.targetId);
    }
  }

  getLabel(id: string): string | undefined {
    return this.labelsById.get(id);
  }

  getLabelTimestamp(id: string): string | undefined {
    return this.labelTimestampsById.get(id);
  }

  labels(): IterableIterator<[string, string]> {
    return this.labelsById.entries();
  }
}
