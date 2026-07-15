/**
 * jardopi-mysql/audit — an append-only record of every query the agent attempted.
 *
 * Refusals are logged as well as allows: a stream of refusals is the signal that
 * something is trying to write, which is precisely the event worth seeing.
 *
 * Never logs passwords and never logs result rows — dev data still is not ours
 * to spill onto disk.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";

export type AuditEntry = {
  readonly conn: string;
  readonly op: string;
  readonly sql: string;
  readonly verdict: "allow" | "refuse" | "error";
  readonly reason?: string;
  readonly rows?: number;
  readonly ms?: number;
};

/** Absolute path of the audit log. */
export function auditPath(): string {
  return join(stateDir("mysql"), "audit.jsonl");
}

/**
 * Append one entry. Never throws: an audit-write failure must not take down the
 * query path, but it also must not pass silently, so the caller is handed the
 * error to surface however it sees fit.
 */
export function audit(entry: AuditEntry, onError?: (error: Error) => void): void {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  try {
    appendFileSync(auditPath(), `${line}\n`, { mode: 0o600 });
  } catch (error) {
    onError?.(error instanceof Error ? error : new Error(String(error)));
  }
}
