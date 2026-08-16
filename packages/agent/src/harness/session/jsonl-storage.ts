import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  type FileSystem,
  type JsonlSessionMetadata,
  type LeafEntry,
  type SessionEntryCursorOptions,
  type SessionStats,
  type SessionStorage,
  type SessionTreeEntry,
  SessionError,
  toError,
} from "../types.ts";

import { leafIdAfterEntry, SessionEntryIndex } from "./entry-index.ts";
import { getFileSystemResultOrThrow } from "./repo-utils.ts";

type JsonlSessionStorageFileSystem = Pick<
  FileSystem,
  "readTextFile" | "readTextLines" | "writeFile" | "appendFile"
>;

/** The only part of a stored message every consumer dereferences unconditionally. */
const MESSAGE_PAYLOAD_SCHEMA = Type.Object({ role: Type.String() });

interface SessionHeader {
  type: "session";
  version: 3;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
  metadata?: Record<string, unknown>;
}

function invalidSession(filePath: string, message: string, cause?: Error): SessionError {
  return new SessionError(
    "invalid_session",
    `Invalid JSONL session file ${filePath}: ${message}`,
    cause,
  );
}

function invalidEntry(
  filePath: string,
  lineNumber: number,
  message: string,
  cause?: Error,
): SessionError {
  return new SessionError(
    "invalid_entry",
    `Invalid JSONL session file ${filePath}: line ${lineNumber} ${message}`,
    cause,
  );
}

function parseHeaderLine(line: string, filePath: string): SessionHeader {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    throw invalidSession(filePath, "first line is not a valid session header", toError(error));
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw invalidSession(filePath, "first line is not a valid session header");
  }
  const header = parsed as Partial<SessionHeader>;
  if (header.type !== "session")
    throw invalidSession(filePath, "first line is not a valid session header");
  if (header.version !== 3) throw invalidSession(filePath, "unsupported session version");
  if (typeof header.id !== "string" || !header.id)
    throw invalidSession(filePath, "session header is missing id");
  if (typeof header.timestamp !== "string" || !header.timestamp) {
    throw invalidSession(filePath, "session header is missing timestamp");
  }
  if (typeof header.cwd !== "string" || !header.cwd)
    throw invalidSession(filePath, "session header is missing cwd");
  if (header.parentSession !== undefined && typeof header.parentSession !== "string") {
    throw invalidSession(filePath, "session header parentSession must be a string");
  }
  if (
    header.metadata !== undefined &&
    (typeof header.metadata !== "object" ||
      header.metadata === null ||
      Array.isArray(header.metadata))
  ) {
    throw invalidSession(filePath, "session header metadata must be an object");
  }
  return {
    type: "session",
    version: 3,
    id: header.id,
    timestamp: header.timestamp,
    cwd: header.cwd,
    parentSession: header.parentSession,
    metadata: header.metadata,
  };
}

function parseEntryLine(line: string, filePath: string, lineNumber: number): SessionTreeEntry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    throw invalidEntry(filePath, lineNumber, "is not valid JSON", toError(error));
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw invalidEntry(filePath, lineNumber, "is not a valid session entry");
  }
  const entry = parsed as {
    type?: unknown;
    id?: unknown;
    parentId?: unknown;
    timestamp?: unknown;
    targetId?: unknown;
    message?: unknown;
  };
  if (typeof entry.type !== "string")
    throw invalidEntry(filePath, lineNumber, "is missing entry type");
  if (typeof entry.id !== "string" || !entry.id)
    throw invalidEntry(filePath, lineNumber, "is missing entry id");
  if (entry.parentId !== null && typeof entry.parentId !== "string") {
    throw invalidEntry(filePath, lineNumber, "has invalid parentId");
  }
  if (typeof entry.timestamp !== "string" || !entry.timestamp) {
    throw invalidEntry(filePath, lineNumber, "is missing timestamp");
  }
  if (entry.type === "leaf" && entry.targetId !== null && typeof entry.targetId !== "string") {
    throw invalidEntry(filePath, lineNumber, "has invalid targetId");
  }
  // Consumers read message.role (and, for assistants, usage) without a guard, so
  // a payload that is not a role-tagged object cannot be handed on as an entry.
  if (entry.type === "message" && !Check(MESSAGE_PAYLOAD_SCHEMA, entry.message)) {
    throw invalidEntry(filePath, lineNumber, "has an invalid message payload");
  }
  return entry as SessionTreeEntry;
}

function headerToSessionMetadata(header: SessionHeader, path: string): JsonlSessionMetadata {
  return {
    id: header.id,
    createdAt: header.timestamp,
    cwd: header.cwd,
    path,
    parentSessionPath: header.parentSession,
    metadata: header.metadata,
  };
}

export async function loadJsonlSessionMetadata(
  fs: JsonlSessionStorageFileSystem,
  filePath: string,
): Promise<JsonlSessionMetadata> {
  const lines = getFileSystemResultOrThrow(
    await fs.readTextLines(filePath, { maxLines: 1 }),
    `Failed to read session header ${filePath}`,
  );
  const line = lines[0];
  if (line?.trim()) return headerToSessionMetadata(parseHeaderLine(line, filePath), filePath);
  throw invalidSession(filePath, "missing session header");
}

async function loadJsonlStorage(
  fs: JsonlSessionStorageFileSystem,
  filePath: string,
): Promise<{
  header: SessionHeader;
  entries: SessionTreeEntry[];
  leafId: string | null;
}> {
  const content = getFileSystemResultOrThrow(
    await fs.readTextFile(filePath),
    `Failed to read session ${filePath}`,
  );
  let header: SessionHeader | undefined;
  const entries: SessionTreeEntry[] = [];
  let leafId: string | null = null;
  let logicalLineNumber = 0;
  let lineStart = 0;
  while (lineStart <= content.length) {
    const newlineIndex = content.indexOf("\n", lineStart);
    const lineEnd = newlineIndex === -1 ? content.length : newlineIndex;
    const line = content.slice(lineStart, lineEnd);
    if (line.trim()) {
      logicalLineNumber++;
      if (header) {
        const entry = parseEntryLine(line, filePath, logicalLineNumber);
        entries.push(entry);
        leafId = leafIdAfterEntry(entry);
      } else {
        header = parseHeaderLine(line, filePath);
      }
    }
    if (newlineIndex === -1) break;
    lineStart = newlineIndex + 1;
  }
  if (!header) throw invalidSession(filePath, "missing session header");
  return { header, entries, leafId };
}

export class JsonlSessionStorage implements SessionStorage<JsonlSessionMetadata> {
  private readonly fs: JsonlSessionStorageFileSystem;
  private readonly filePath: string;
  private readonly metadata: JsonlSessionMetadata;
  private readonly index: SessionEntryIndex;

  private constructor(
    fs: JsonlSessionStorageFileSystem,
    filePath: string,
    header: SessionHeader,
    entries: SessionTreeEntry[],
    leafId: string | null,
  ) {
    this.fs = fs;
    this.filePath = filePath;
    this.metadata = headerToSessionMetadata(header, this.filePath);
    this.index = new SessionEntryIndex(entries, leafId);
  }

  static async open(
    fs: JsonlSessionStorageFileSystem,
    filePath: string,
  ): Promise<JsonlSessionStorage> {
    const loaded = await loadJsonlStorage(fs, filePath);
    return new JsonlSessionStorage(fs, filePath, loaded.header, loaded.entries, loaded.leafId);
  }

  static async create(
    fs: JsonlSessionStorageFileSystem,
    filePath: string,
    options: {
      cwd: string;
      sessionId: string;
      parentSessionPath?: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<JsonlSessionStorage> {
    const header: SessionHeader = {
      type: "session",
      version: 3,
      id: options.sessionId,
      timestamp: new Date().toISOString(),
      cwd: options.cwd,
      parentSession: options.parentSessionPath,
      metadata: options.metadata,
    };
    getFileSystemResultOrThrow(
      await fs.writeFile(filePath, `${JSON.stringify(header)}\n`),
      `Failed to create session ${filePath}`,
    );
    return new JsonlSessionStorage(fs, filePath, header, [], null);
  }

  async getMetadata(): Promise<JsonlSessionMetadata> {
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
    getFileSystemResultOrThrow(
      await this.fs.appendFile(this.filePath, `${JSON.stringify(entry)}\n`),
      `Failed to append session leaf ${entry.id}`,
    );
    this.index.add(entry);
  }

  async createEntryId(): Promise<string> {
    return this.index.createEntryId();
  }

  async appendEntry(entry: SessionTreeEntry): Promise<void> {
    getFileSystemResultOrThrow(
      await this.fs.appendFile(this.filePath, `${JSON.stringify(entry)}\n`),
      `Failed to append session entry ${entry.id}`,
    );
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
