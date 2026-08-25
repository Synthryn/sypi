import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { getSessionsDir } from "../config.ts";
import { normalizePath, resolvePath } from "../utils/paths.ts";
import type { SessionInfo } from "./session-manager.ts";
import {
  buildSessionInfosWithConcurrency,
  getDefaultSessionDir,
  getDefaultSessionDirPath,
  listSessionsFromDir,
  sessionCwdMatches,
  type SessionListProgress,
} from "./session-manager-storage.ts";

export async function listSessions(
  cwd: string,
  sessionDir?: string,
  onProgress?: SessionListProgress,
): Promise<SessionInfo[]> {
  const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
  const filterCwd = sessionDir !== undefined && dir !== getDefaultSessionDirPath(cwd);
  const resolvedCwd = resolvePath(cwd);
  const sessions = (await listSessionsFromDir(dir, onProgress)).filter(
    (session) => !filterCwd || sessionCwdMatches(session.cwd, resolvedCwd),
  );
  sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
  return sessions;
}

export async function listAllSessions(onProgress?: SessionListProgress): Promise<SessionInfo[]>;
export async function listAllSessions(
  sessionDir?: string,
  onProgress?: SessionListProgress,
): Promise<SessionInfo[]>;
export async function listAllSessions(
  sessionDirOrOnProgress?: string | SessionListProgress,
  onProgress?: SessionListProgress,
): Promise<SessionInfo[]>;
export async function listAllSessions(
  sessionDirOrOnProgress?: string | SessionListProgress,
  onProgress?: SessionListProgress,
): Promise<SessionInfo[]> {
  const customSessionDir =
    typeof sessionDirOrOnProgress === "string" ? normalizePath(sessionDirOrOnProgress) : undefined;
  const progress =
    typeof sessionDirOrOnProgress === "function" ? sessionDirOrOnProgress : onProgress;
  if (customSessionDir) {
    const sessions = await listSessionsFromDir(customSessionDir, progress);
    sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
    return sessions;
  }

  const sessionsDir = getSessionsDir();

  try {
    if (!existsSync(sessionsDir)) {
      return [];
    }
    const entries = await readdir(sessionsDir, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => join(sessionsDir, e.name));

    // Count total files first for accurate progress
    let totalFiles = 0;
    const dirFiles: string[][] = [];
    for (const dir of dirs) {
      try {
        const files = (await readdir(dir)).filter((f) => f.endsWith(".jsonl"));
        dirFiles.push(files.map((f) => join(dir, f)));
        totalFiles += files.length;
      } catch {
        dirFiles.push([]);
      }
    }

    // Process all files with progress tracking
    let loaded = 0;
    const sessions: SessionInfo[] = [];
    const allFiles = dirFiles.flat();

    const results = await buildSessionInfosWithConcurrency(allFiles, () => {
      loaded++;
      progress?.(loaded, totalFiles);
    });

    for (const info of results) {
      if (info) {
        sessions.push(info);
      }
    }

    sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
    return sessions;
  } catch {
    return [];
  }
}
