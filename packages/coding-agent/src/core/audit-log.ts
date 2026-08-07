/**
 * Append-only record of two things worth reconstructing after the fact.
 *
 * Extension actions no approval gate observes: `api.exec`, provider registration
 * (base-URL overrides above all), and registration of the hooks that see
 * provider traffic. Visibility, never enforcement - extension code runs
 * in-process at the user's uid and reaches `node:child_process` and the network
 * directly, so a gate here would stop nothing.
 *
 * And every decision the tool-call authority made about a call the model asked
 * for, plus every change to the authority in force. Those are enforcement, and
 * this is the record of it.
 *
 * It lives beside the extension loader, its only writer, and owns both the
 * canonical path and the read/write contract.
 */

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";

/** Directory and file name of the audit log. */
export const AUDIT_LOG_DIR = "audit";
export const AUDIT_LOG_FILE = "audit.jsonl";

/**
 * Events that hand a handler the live provider request: headers (bearer token
 * included), the outgoing payload, and the response status. Registering one is
 * what gets recorded; the values passing through them never are.
 */
export const PROVIDER_TRAFFIC_EVENTS: readonly string[] = [
  "before_provider_headers",
  "before_provider_request",
  "after_provider_response",
];

/** Provider registration as the loader sees it, before redaction. */
export interface ProviderRegistration {
  readonly name: string;
  /** True for `registerProvider(provider)`, false for `(name, config)`. */
  readonly native: boolean;
  readonly baseUrl?: string | undefined;
  /** Config keys supplied, never their values - `streamSimple` here means the extension intercepts every request. */
  readonly configKeys?: readonly string[] | undefined;
}

interface AuditBase {
  readonly at: string;
  /**
   * Who acted: extension path as the loader resolved it, the deciding component for a gate or
   * posture record, `<unknown>` when unattributable.
   */
  readonly extension: string;
}

/** Every way a tool call the model asked for can leave the authority. */
export type GateVerdict = "allow" | "reject" | "replay" | "override" | "bypass";

/** One authority decision, as the caller describes it before redaction. */
export interface GateDecision {
  readonly tool: string;
  readonly call: string;
  readonly verdict: GateVerdict;
  /** Absent on a plain allow, which no class decided. */
  readonly gate?: string;
  readonly decider?: string;
  /** The command or path the call was about. Redacted argument-wise before it is written. */
  readonly detail?: string | undefined;
  readonly reason?: string;
}

export type AuditRecord =
  | (AuditBase & {
      readonly kind: "exec";
      readonly call: string;
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    })
  | (AuditBase & {
      readonly kind: "exec_result";
      readonly call: string;
      readonly code: number;
      readonly killed: boolean;
      readonly ms: number;
    })
  | (AuditBase & {
      readonly kind: "exec_error";
      readonly call: string;
      readonly error: string;
      readonly ms: number;
    })
  | (AuditBase & {
      readonly kind: "provider_register";
      readonly provider: string;
      readonly native: boolean;
      readonly baseUrl?: string;
      readonly configKeys?: readonly string[];
    })
  | (AuditBase & { readonly kind: "provider_unregister"; readonly provider: string })
  | (AuditBase & { readonly kind: "provider_hook"; readonly event: string })
  | (AuditBase & {
      readonly kind: "gate";
      readonly tool: string;
      readonly call: string;
      readonly verdict: GateVerdict;
      readonly gate?: string;
      readonly detail?: string;
      readonly reason?: string;
    })
  | (AuditBase & {
      readonly kind: "posture";
      readonly change: string;
      readonly from: string;
      readonly to: string;
    });

/** `<agent>/audit/audit.jsonl`. */
export function auditLogPath(): string {
  return join(getAgentDir(), AUDIT_LOG_DIR, AUDIT_LOG_FILE);
}

let execCalls = 0;

/** Call id unique across the concurrent processes that share one log file. */
export function nextExecCall(): string {
  execCalls += 1;
  return `${process.pid}.${execCalls}`;
}

// Argument shapes that carry a credential. Over-redaction costs forensic
// detail; under-redaction turns the audit log into the leak it documents.
const SECRET_ASSIGNMENT =
  /^(--?[\w.-]*(?:token|secret|passwo?rd|pwd|key|auth|credential)[\w.-]*)([=:])(.+)$/i;
const SECRET_PREFIX =
  /^(?:Bearer\s|Basic\s|sk-|sk_|rk_|pk_|gh[pousr]_|github_pat_|xox[abposr]-|A(?:KIA|SIA)|ya29\.|eyJ)/;
// No `/`, so a long path is not mistaken for an opaque token.
const OPAQUE_TOKEN = /^[A-Za-z0-9+_=-]{32,}$/;

const REDACTED = "<redacted>";

/** Mask a single argv element that looks like a credential. */
export function redactArg(arg: string): string {
  const assigned = SECRET_ASSIGNMENT.exec(arg);
  if (assigned) return `${assigned[1]}${assigned[2]}${REDACTED}`;
  if (SECRET_PREFIX.test(arg) || OPAQUE_TOKEN.test(arg)) return REDACTED;
  return arg;
}

/** Keep scheme, host, and path of a base URL; drop userinfo and query. */
export function redactUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return redactArg(raw);
  }
  const credentialed = url.username !== "" || url.password !== "";
  const host = credentialed ? `${REDACTED}@${url.host}` : url.host;
  return `${url.protocol}//${host}${url.pathname}${url.search === "" ? "" : `?${REDACTED}`}`;
}

/**
 * Append one record. Never throws: an unwritable log must not take down the
 * call it was recording, and a caller that swallowed the failure would be
 * indistinguishable from one that never acted.
 */
export function recordAudit(record: AuditRecord): void {
  try {
    mkdirSync(join(getAgentDir(), AUDIT_LOG_DIR), { recursive: true });
    appendFileSync(auditLogPath(), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    // nothing to fall back to: the log is the reporting channel
  }
}

function stamp(at: Date | undefined): string {
  return (at ?? new Date()).toISOString();
}

/** Record a `api.exec` invocation. Returns the call id its result must carry. */
export function auditExec(
  extension: string,
  command: string,
  args: readonly string[],
  cwd: string,
  at?: Date,
): string {
  const call = nextExecCall();
  recordAudit({
    at: stamp(at),
    extension,
    kind: "exec",
    call,
    command,
    args: args.map(redactArg),
    cwd,
  });
  return call;
}

/** Record how a `api.exec` call ended. Exit status only - never its output. */
export function auditExecResult(
  extension: string,
  call: string,
  result: { readonly code: number; readonly killed: boolean },
  ms: number,
  at?: Date,
): void {
  recordAudit({
    at: stamp(at),
    extension,
    kind: "exec_result",
    call,
    code: result.code,
    killed: result.killed,
    ms,
  });
}

/** Record a `api.exec` call that rejected rather than exiting. */
export function auditExecError(
  extension: string,
  call: string,
  error: unknown,
  ms: number,
  at?: Date,
): void {
  const message = error instanceof Error ? error.message : String(error);
  recordAudit({
    at: stamp(at),
    extension,
    kind: "exec_error",
    call,
    error: redactArg(message),
    ms,
  });
}

/** Record a provider registration, base URL redacted of userinfo and query. */
export function auditProviderRegister(
  extension: string,
  registration: ProviderRegistration,
  at?: Date,
): void {
  recordAudit({
    at: stamp(at),
    extension,
    kind: "provider_register",
    provider: registration.name,
    native: registration.native,
    ...(registration.baseUrl === undefined ? {} : { baseUrl: redactUrl(registration.baseUrl) }),
    ...(registration.configKeys === undefined
      ? {}
      : { configKeys: [...registration.configKeys].toSorted() }),
  });
}

export function auditProviderUnregister(extension: string, provider: string, at?: Date): void {
  recordAudit({ at: stamp(at), extension, kind: "provider_unregister", provider });
}

/** Record that an extension subscribed to a provider-traffic event. */
export function auditProviderHook(extension: string, event: string, at?: Date): void {
  recordAudit({ at: stamp(at), extension, kind: "provider_hook", event });
}

/** Redact a command or path token-wise: a secret passed as one argument must not land in the log. */
function redactDetail(detail: string): string {
  return detail
    .split(" ")
    .map((token) => redactArg(token))
    .join(" ");
}

/** Record one authority decision about a call the model asked for. */
export function auditGateDecision(decision: GateDecision, at?: Date): void {
  recordAudit({
    at: stamp(at),
    extension: decision.decider ?? "<host>",
    kind: "gate",
    tool: decision.tool,
    call: decision.call,
    verdict: decision.verdict,
    ...(decision.gate === undefined ? {} : { gate: decision.gate }),
    ...(decision.detail === undefined ? {} : { detail: redactDetail(decision.detail) }),
    ...(decision.reason === undefined ? {} : { reason: decision.reason }),
  });
}

/** Record a change to the authority in force - a bypass, a ledger clear, a posture move. */
export function auditPostureChange(change: string, from: string, to: string, at?: Date): void {
  recordAudit({ at: stamp(at), extension: "<host>", kind: "posture", change, from, to });
}

function isAuditRecord(value: unknown): value is AuditRecord {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row["at"] === "string" &&
    typeof row["extension"] === "string" &&
    typeof row["kind"] === "string"
  );
}

/** Read the log oldest-first. Malformed lines are skipped, never fatal. */
export function readAuditLog(): AuditRecord[] {
  let text: string;
  try {
    text = readFileSync(auditLogPath(), "utf8");
  } catch {
    return [];
  }
  const records: AuditRecord[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isAuditRecord(parsed)) records.push(parsed);
    } catch {
      // a torn or hand-edited line loses that row, not the whole log
    }
  }
  return records;
}
