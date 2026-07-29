/**
 * Append-only record of extension actions no approval gate observes: `pi.exec`,
 * provider registration (base-URL overrides above all), and registration of the
 * hooks that see provider traffic. Visibility, never enforcement - extension
 * code runs in-process at the user's uid and reaches `node:child_process` and
 * the network directly, so a gate here would stop nothing.
 *
 * It lives in this tree rather than the repository's `core/` because the
 * extension loader is its only writer and this package builds with
 * `rootDir: src`. `core/audit.ts` owns the canonical path and re-exports it.
 */

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";

/** Directory and file name of the log, shared with `core/audit.ts`. */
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
	/** Extension path as the loader resolved it; `<unknown>` when unattributable. */
	readonly extension: string;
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
	| (AuditBase & { readonly kind: "exec_error"; readonly call: string; readonly error: string; readonly ms: number })
	| (AuditBase & {
			readonly kind: "provider_register";
			readonly provider: string;
			readonly native: boolean;
			readonly baseUrl?: string;
			readonly configKeys?: readonly string[];
	  })
	| (AuditBase & { readonly kind: "provider_unregister"; readonly provider: string })
	| (AuditBase & { readonly kind: "provider_hook"; readonly event: string });

/** `<agent>/sypi/audit/audit.jsonl`. Pinned to `core/paths` by a test. */
export function auditLogPath(): string {
	return join(getAgentDir(), "sypi", AUDIT_LOG_DIR, AUDIT_LOG_FILE);
}

let execCalls = 0;

/** Call id unique across the concurrent processes that share one log file. */
export function nextExecCall(): string {
	execCalls += 1;
	return `${process.pid}.${execCalls}`;
}

// Argument shapes that carry a credential. Over-redaction costs forensic
// detail; under-redaction turns the audit log into the leak it documents.
const SECRET_ASSIGNMENT = /^(--?[\w.-]*(?:token|secret|passwo?rd|pwd|key|auth|credential)[\w.-]*)([=:])(.+)$/i;
const SECRET_PREFIX = /^(?:Bearer\s|Basic\s|sk-|sk_|rk_|pk_|gh[pousr]_|github_pat_|xox[abposr]-|A(?:KIA|SIA)|ya29\.|eyJ)/;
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
		mkdirSync(join(getAgentDir(), "sypi", AUDIT_LOG_DIR), { recursive: true });
		appendFileSync(auditLogPath(), `${JSON.stringify(record)}\n`, { mode: 0o600 });
	} catch {
		// nothing to fall back to: the log is the reporting channel
	}
}

function stamp(at: Date | undefined): string {
	return (at ?? new Date()).toISOString();
}

/** Record a `pi.exec` invocation. Returns the call id its result must carry. */
export function auditExec(extension: string, command: string, args: readonly string[], cwd: string, at?: Date): string {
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

/** Record how a `pi.exec` call ended. Exit status only - never its output. */
export function auditExecResult(
	extension: string,
	call: string,
	result: { readonly code: number; readonly killed: boolean },
	ms: number,
	at?: Date,
): void {
	recordAudit({ at: stamp(at), extension, kind: "exec_result", call, code: result.code, killed: result.killed, ms });
}

/** Record a `pi.exec` call that rejected rather than exiting. */
export function auditExecError(extension: string, call: string, error: unknown, ms: number, at?: Date): void {
	const message = error instanceof Error ? error.message : String(error);
	recordAudit({ at: stamp(at), extension, kind: "exec_error", call, error: redactArg(message), ms });
}

/** Record a provider registration, base URL redacted of userinfo and query. */
export function auditProviderRegister(extension: string, registration: ProviderRegistration, at?: Date): void {
	recordAudit({
		at: stamp(at),
		extension,
		kind: "provider_register",
		provider: registration.name,
		native: registration.native,
		...(registration.baseUrl === undefined ? {} : { baseUrl: redactUrl(registration.baseUrl) }),
		...(registration.configKeys === undefined ? {} : { configKeys: [...registration.configKeys].sort() }),
	});
}

export function auditProviderUnregister(extension: string, provider: string, at?: Date): void {
	recordAudit({ at: stamp(at), extension, kind: "provider_unregister", provider });
}

/** Record that an extension subscribed to a provider-traffic event. */
export function auditProviderHook(extension: string, event: string, at?: Date): void {
	recordAudit({ at: stamp(at), extension, kind: "provider_hook", event });
}

function isAuditRecord(value: unknown): value is AuditRecord {
	if (typeof value !== "object" || value === null) return false;
	const row = value as Record<string, unknown>;
	return typeof row["at"] === "string" && typeof row["extension"] === "string" && typeof row["kind"] === "string";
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
