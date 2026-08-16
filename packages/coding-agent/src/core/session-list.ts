import { SessionManager, type SessionInfo } from "./session-manager.ts";

export interface SessionListSource {
  getCwd(): string;
  getSessionDir(): string;
}

export function listManagedSessions(source: SessionListSource): Promise<SessionInfo[]> {
  return SessionManager.list(source.getCwd(), source.getSessionDir());
}
