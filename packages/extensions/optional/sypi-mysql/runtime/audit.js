/**
 * sypi-mysql/audit — append-only record of every query the agent attempted,
 * including refusals. Never logs passwords or result rows.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
/** Absolute path of the audit log. */
export function auditPath() {
  return join(extensionStateDir("mysql"), "audit.jsonl");
}
/** Append one entry. Never throws: a write failure must not take down the query
 * path, so the caller is handed the error to surface however it sees fit. */
export function audit(entry, onError) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  try {
    appendFileSync(auditPath(), `${line}\n`, { mode: 0o600 });
  } catch (error) {
    onError?.(error instanceof Error ? error : new Error(String(error)));
  }
}
