/**
 * sypi-core/audit — canonical home of the extension audit log: an append-only
 * record of `pi.exec`, provider registration, and provider-traffic hook
 * registration. The writer sits beside the extension loader, its only caller,
 * because that package builds with `rootDir: src` and cannot import this
 * directory; this module owns the path and re-exports the reader.
 */
import { join } from "node:path";
import { AUDIT_LOG_DIR, AUDIT_LOG_FILE } from "@synthryn/sypi-coding-agent";
import { stateDir } from "./paths.ts";

export type { AuditRecord } from "@synthryn/sypi-coding-agent";
export {
  PROVIDER_TRAFFIC_EVENTS,
  readAuditLog,
  redactArg,
  redactUrl,
} from "@synthryn/sypi-coding-agent";

/**
 * `<state>/audit/audit.jsonl`. The writer derives the same path from its own
 * agent-dir helper; a test asserts the two agree so the collection never forks.
 */
export function auditPath(): string {
  return join(stateDir(AUDIT_LOG_DIR), AUDIT_LOG_FILE);
}
