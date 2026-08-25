import {
  type FileInfo,
  type FileSystem,
  type JsonlSessionCreateOptions,
  type JsonlSessionListOptions,
  type JsonlSessionMetadata,
  type JsonlSessionRepoApi,
  type Session,
  SessionError,
  toError,
} from "../types.ts";

import { JsonlSessionStorage, loadJsonlSessionMetadata } from "./jsonl-storage.ts";
import {
  createSessionId,
  createTimestamp,
  getEntriesToFork,
  getFileSystemResultOrThrow,
  toSession,
} from "./repo-utils.ts";

type JsonlSessionRepoFileSystem = Pick<
  FileSystem,
  | "cwd"
  | "absolutePath"
  | "canonicalPath"
  | "joinPath"
  | "readTextFile"
  | "readTextLines"
  | "writeFile"
  | "appendFile"
  | "listDir"
  | "fileInfo"
  | "exists"
  | "createDir"
  | "remove"
>;

function encodeCwd(cwd: string): string {
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/** A session id is interpolated into the session filename, so it must address
 *  that one path segment and nothing else. Ids that are not provably safe are
 *  rejected rather than rewritten, since a rewrite would silently retarget the
 *  caller's session at a different file. */
const SAFE_SESSION_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/;

function assertSafeSessionId(id: string): void {
  if (!SAFE_SESSION_ID.test(id) || id.includes("..")) {
    throw new SessionError("invalid_session", `Invalid session id: ${JSON.stringify(id)}`);
  }
}

/** Both separators are accepted because path syntax belongs to the FileSystem
 *  port, which may address a Windows namespace. */
function isPathWithin(root: string, candidate: string): boolean {
  if (!candidate.startsWith(root)) return false;
  const rest = candidate.slice(root.length);
  if (rest.length === 0) return false;
  if (root.endsWith("/") || root.endsWith("\\")) return true;
  return rest.startsWith("/") || rest.startsWith("\\");
}

/** Best-effort placeholder for a session file whose header can't be parsed.
 *  `id` is recovered from the `<timestamp>_<id>.jsonl` filename convention
 *  (the timestamp segment never contains `_`); `createdAt` falls back to the
 *  file's mtime since the real header is unreadable. */
function damagedSessionMetadata(
  file: FileInfo,
  cwd: string | undefined,
  reason: string,
): JsonlSessionMetadata {
  const stem = file.name.replace(/\.jsonl$/, "");
  const separator = stem.indexOf("_");
  const id = separator === -1 ? stem : stem.slice(separator + 1);
  return {
    id: id || file.name,
    createdAt: new Date(file.mtimeMs).toISOString(),
    cwd: cwd ?? "",
    path: file.path,
    damaged: reason,
  };
}

export class JsonlSessionRepo implements JsonlSessionRepoApi {
  private readonly fs: JsonlSessionRepoFileSystem;
  private readonly sessionsRootInput: string;
  private sessionsRoot: string | undefined;

  constructor(options: { fs: JsonlSessionRepoFileSystem; sessionsRoot: string }) {
    this.fs = options.fs;
    this.sessionsRootInput = options.sessionsRoot;
  }

  private async getSessionsRoot(): Promise<string> {
    if (!this.sessionsRoot) {
      this.sessionsRoot = getFileSystemResultOrThrow(
        await this.fs.absolutePath(this.sessionsRootInput),
        `Failed to resolve sessions root ${this.sessionsRootInput}`,
      );
    }
    return this.sessionsRoot;
  }

  private async getSessionDir(cwd: string): Promise<string> {
    return getFileSystemResultOrThrow(
      await this.fs.joinPath([await this.getSessionsRoot(), encodeCwd(cwd)]),
      `Failed to resolve session directory for ${cwd}`,
    );
  }

  private async createSessionFilePath(
    sessionDir: string,
    sessionId: string,
    timestamp: string,
  ): Promise<string> {
    return getFileSystemResultOrThrow(
      await this.fs.joinPath([sessionDir, `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`]),
      `Failed to resolve session file path for ${sessionId}`,
    );
  }

  private async getCanonicalSessionsRoot(): Promise<string> {
    const sessionsRoot = await this.getSessionsRoot();
    return getFileSystemResultOrThrow(
      await this.fs.canonicalPath(sessionsRoot),
      `Failed to canonicalize sessions root ${sessionsRoot}`,
    );
  }

  private async resolveAddressedSessionPath(path: string): Promise<string> {
    const sessionsRoot = await this.getSessionsRoot();
    const resolved = getFileSystemResultOrThrow(
      await this.fs.absolutePath(path),
      `Failed to resolve session path ${path}`,
    );
    if (!isPathWithin(sessionsRoot, resolved)) {
      const rootExists = getFileSystemResultOrThrow(
        await this.fs.exists(sessionsRoot),
        `Failed to check sessions root ${sessionsRoot}`,
      );
      if (!rootExists) {
        throw new SessionError(
          "invalid_session",
          `Session path is outside the sessions root: ${path}`,
        );
      }
      const canonicalRoot = await this.getCanonicalSessionsRoot();
      if (!isPathWithin(canonicalRoot, resolved)) {
        throw new SessionError(
          "invalid_session",
          `Session path is outside the sessions root: ${path}`,
        );
      }
    }
    return resolved;
  }

  private async canonicalizeContainedPath(
    addressedPath: string,
    expectedKind: "file" | "directory",
  ): Promise<string> {
    const info = getFileSystemResultOrThrow(
      await this.fs.fileInfo(addressedPath),
      `Failed to inspect session path ${addressedPath}`,
    );
    if (info.kind !== expectedKind) {
      throw new SessionError(
        "invalid_session",
        `Session path must be a ${expectedKind} and cannot be a symlink: ${addressedPath}`,
      );
    }
    const canonicalRoot = await this.getCanonicalSessionsRoot();
    const canonicalPath = getFileSystemResultOrThrow(
      await this.fs.canonicalPath(addressedPath),
      `Failed to canonicalize session path ${addressedPath}`,
    );
    if (!isPathWithin(canonicalRoot, canonicalPath)) {
      throw new SessionError(
        "invalid_session",
        `Canonical session path is outside the sessions root: ${addressedPath}`,
      );
    }
    return canonicalPath;
  }

  private async prepareSessionDir(cwd: string): Promise<string> {
    const sessionDir = await this.getSessionDir(cwd);
    getFileSystemResultOrThrow(
      await this.fs.createDir(sessionDir, { recursive: true }),
      `Failed to create session directory ${sessionDir}`,
    );
    return this.canonicalizeContainedPath(sessionDir, "directory");
  }

  private async assertNewSessionPath(path: string): Promise<void> {
    const result = await this.fs.fileInfo(path);
    if (result.ok) {
      throw new SessionError("invalid_session", `Session file already exists: ${path}`);
    }
    if (result.error.code !== "not_found") {
      throw new SessionError("storage", `Failed to inspect new session path ${path}`, result.error);
    }
  }

  async create(options: JsonlSessionCreateOptions): Promise<Session<JsonlSessionMetadata>> {
    const id = options.id ?? createSessionId();
    assertSafeSessionId(id);
    const createdAt = createTimestamp();
    const sessionDir = await this.prepareSessionDir(options.cwd);
    const filePath = await this.createSessionFilePath(sessionDir, id, createdAt);
    await this.assertNewSessionPath(filePath);
    const storage = await JsonlSessionStorage.create(this.fs, filePath, {
      cwd: options.cwd,
      sessionId: id,
      parentSessionPath: options.parentSessionPath,
      metadata: options.metadata,
    });
    return toSession(storage);
  }

  async open(metadata: JsonlSessionMetadata): Promise<Session<JsonlSessionMetadata>> {
    const addressedPath = await this.resolveAddressedSessionPath(metadata.path);
    if (
      !getFileSystemResultOrThrow(
        await this.fs.exists(addressedPath),
        `Failed to check session ${addressedPath}`,
      )
    ) {
      throw new SessionError("not_found", `Session not found: ${addressedPath}`);
    }
    const path = await this.canonicalizeContainedPath(addressedPath, "file");
    const storage = await JsonlSessionStorage.open(this.fs, path);
    return toSession(storage);
  }

  async list(options: JsonlSessionListOptions = {}): Promise<JsonlSessionMetadata[]> {
    const dirs = options.cwd
      ? [await this.getSessionDir(options.cwd)]
      : await this.listSessionDirs();
    const sessions: JsonlSessionMetadata[] = [];
    for (const dir of dirs) {
      if (
        !getFileSystemResultOrThrow(
          await this.fs.exists(dir),
          `Failed to check session directory ${dir}`,
        )
      ) {
        continue;
      }
      const canonicalDir = await this.canonicalizeContainedPath(dir, "directory");
      const files = getFileSystemResultOrThrow(
        await this.fs.listDir(canonicalDir),
        `Failed to list sessions in ${canonicalDir}`,
      ).filter((file) => file.kind === "file" && file.name.endsWith(".jsonl"));
      for (const file of files) {
        try {
          sessions.push(await loadJsonlSessionMetadata(this.fs, file.path));
        } catch (error) {
          const cause = toError(error);
          if (!(cause instanceof SessionError) || cause.code !== "invalid_session") throw cause;
          // Surface a corrupt or truncated session as damaged. The listing
          // must distinguish it from a session that no longer exists.
          sessions.push(damagedSessionMetadata(file, options.cwd, cause.message));
        }
      }
    }
    sessions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return sessions;
  }

  async delete(metadata: JsonlSessionMetadata): Promise<void> {
    const addressedPath = await this.resolveAddressedSessionPath(metadata.path);
    if (
      !getFileSystemResultOrThrow(
        await this.fs.exists(addressedPath),
        `Failed to check session ${addressedPath}`,
      )
    ) {
      throw new SessionError("not_found", `Session not found: ${addressedPath}`);
    }
    const path = await this.canonicalizeContainedPath(addressedPath, "file");
    getFileSystemResultOrThrow(
      await this.fs.remove(path, { force: true }),
      `Failed to delete session ${path}`,
    );
  }

  async fork(
    sourceMetadata: JsonlSessionMetadata,
    options: JsonlSessionCreateOptions & {
      entryId?: string;
      position?: "before" | "at";
      id?: string;
    },
  ): Promise<Session<JsonlSessionMetadata>> {
    const id = options.id ?? createSessionId();
    assertSafeSessionId(id);
    const source = await this.open(sourceMetadata);
    const forkedEntries = await getEntriesToFork(source.getStorage(), options);
    const createdAt = createTimestamp();
    const sessionDir = await this.prepareSessionDir(options.cwd);
    const filePath = await this.createSessionFilePath(sessionDir, id, createdAt);
    await this.assertNewSessionPath(filePath);
    const storage = await JsonlSessionStorage.create(this.fs, filePath, {
      cwd: options.cwd,
      sessionId: id,
      parentSessionPath: options.parentSessionPath ?? sourceMetadata.path,
      metadata: options.metadata ?? sourceMetadata.metadata,
    });
    for (const entry of forkedEntries) {
      await storage.appendEntry(entry);
    }
    return toSession(storage);
  }

  private async listSessionDirs(): Promise<string[]> {
    const sessionsRoot = await this.getSessionsRoot();
    if (
      !getFileSystemResultOrThrow(
        await this.fs.exists(sessionsRoot),
        `Failed to check sessions root ${sessionsRoot}`,
      )
    ) {
      return [];
    }
    const entries = getFileSystemResultOrThrow(
      await this.fs.listDir(sessionsRoot),
      `Failed to list sessions root ${sessionsRoot}`,
    );
    const directories: string[] = [];
    for (const entry of entries) {
      if (entry.kind === "directory") {
        directories.push(await this.canonicalizeContainedPath(entry.path, "directory"));
      }
    }
    return directories;
  }
}
