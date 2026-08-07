import { uuidv7 } from "@synthryn/sypi-ai";
import {
  type LeafEntry,
  type SessionEntryCursorOptions,
  SessionError,
  type SessionMetadata,
  type SessionStats,
  type SessionStorage,
  type SessionTreeEntry,
} from "../types.ts";
import { leafIdAfterEntry, SessionEntryIndex } from "./entry-index.ts";

export class InMemorySessionStorage<
  TMetadata extends SessionMetadata = SessionMetadata,
> implements SessionStorage<TMetadata> {
  private readonly metadata: TMetadata;
  private readonly index: SessionEntryIndex;

  constructor(options?: { entries?: SessionTreeEntry[]; metadata?: TMetadata }) {
    const entries = options?.entries ? [...options.entries] : [];
    let leafId: string | null = null;
    for (const entry of entries) leafId = leafIdAfterEntry(entry);
    this.index = new SessionEntryIndex(entries, leafId);
    if (leafId !== null && !this.index.has(leafId)) {
      throw new SessionError("invalid_session", `Entry ${leafId} not found`);
    }
    this.metadata =
      options?.metadata ?? ({ id: uuidv7(), createdAt: new Date().toISOString() } as TMetadata);
  }

  async getMetadata(): Promise<TMetadata> {
    return this.metadata;
  }

  async getLeafId(): Promise<string | null> {
    return this.index.getLeafId();
  }

  async setLeafId(leafId: string | null): Promise<void> {
    this.index.requireEntry(leafId);
    const entry: LeafEntry = {
      type: "leaf",
      id: this.index.createEntryId(),
      parentId: this.index.getLeafId(),
      timestamp: new Date().toISOString(),
      targetId: leafId,
    };
    this.index.add(entry);
  }

  async createEntryId(): Promise<string> {
    return this.index.createEntryId();
  }

  async appendEntry(entry: SessionTreeEntry): Promise<void> {
    this.index.add(entry);
  }

  async getEntry(id: string): Promise<SessionTreeEntry | undefined> {
    return this.index.getEntry(id);
  }

  async findEntries<TType extends SessionTreeEntry["type"]>(
    type: TType,
  ): Promise<Array<Extract<SessionTreeEntry, { type: TType }>>> {
    return this.index.findEntries(type);
  }

  async getLabel(id: string): Promise<string | undefined> {
    return this.index.getLabel(id);
  }

  async getSessionName(): Promise<string | undefined> {
    return this.index.getSessionName();
  }

  async getSessionStats(): Promise<SessionStats> {
    return this.index.getSessionStats();
  }

  async getPathToRootOrCompaction(leafId: string | null): Promise<SessionTreeEntry[]> {
    return this.index.getPathToRootOrCompaction(leafId);
  }

  async getEntries(options?: SessionEntryCursorOptions): Promise<SessionTreeEntry[]> {
    return this.index.getEntries(options);
  }
}
