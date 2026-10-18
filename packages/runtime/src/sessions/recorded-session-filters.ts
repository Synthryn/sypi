import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { parseSessionFilter, type SessionFilter } from "../storage/session-filter-pages.ts";

export interface RecordedSessionFilterRow {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly profileId: string | null;
  readonly recovery: Exclude<SessionFilter["recovery"], null>;
}

export interface RecordedSessionFilterPage {
  readonly scope: Pick<EventHistoryIdentity, "runtimeId" | "historyId">;
  readonly filter: SessionFilter;
  readonly sessions: readonly RecordedSessionFilterRow[];
  readonly cursor: string;
  readonly nextCursor: string | null;
  readonly metadataTiming: "current-records";
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function identifier(value: unknown): value is string {
  if (typeof value !== "string" || value.includes("\0")) return false;
  const encoded = new TextEncoder().encode(value);
  return (
    encoded.length > 0 &&
    encoded.length <= 256 &&
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(encoded) === value
  );
}

function cursor(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,16384}$/u.test(value);
}

function recovery(value: unknown): value is RecordedSessionFilterRow["recovery"] {
  return (
    value === "pending" ||
    value === "outcome-unknown" ||
    value === "completed" ||
    value === "terminal"
  );
}

function binaryCompare(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

export function parseRecordedSessionFilterPage(
  value: unknown,
): RecordedSessionFilterPage | undefined {
  if (
    !record(value) ||
    !exactKeys(value, ["scope", "filter", "sessions", "cursor", "nextCursor", "metadataTiming"])
  )
    return undefined;
  const rawScope = value["scope"];
  const filter = parseSessionFilter(value["filter"]);
  const rawSessions = value["sessions"];
  const current = value["cursor"];
  const next = value["nextCursor"];
  const runtimeId = record(rawScope) ? rawScope["runtimeId"] : undefined;
  const historyId = record(rawScope) ? rawScope["historyId"] : undefined;
  if (
    !record(rawScope) ||
    !exactKeys(rawScope, ["runtimeId", "historyId"]) ||
    !identifier(runtimeId) ||
    !identifier(historyId) ||
    !filter ||
    !Array.isArray(rawSessions) ||
    rawSessions.length > 32 ||
    !cursor(current) ||
    (next !== null && !cursor(next)) ||
    next === current ||
    (next !== null && rawSessions.length !== 32) ||
    value["metadataTiming"] !== "current-records"
  )
    return undefined;

  const sessions: RecordedSessionFilterRow[] = [];
  const seen = new Set<string>();
  let previous: string | undefined;
  for (const raw of rawSessions) {
    if (
      !record(raw) ||
      !exactKeys(raw, ["identity", "submissionId", "admissionSequence", "profileId", "recovery"])
    )
      return undefined;
    const identity = raw["identity"];
    const profileId = raw["profileId"];
    const sessionId = record(identity) ? identity["sessionId"] : undefined;
    const submissionId = raw["submissionId"];
    const admissionSequence = raw["admissionSequence"];
    const state = raw["recovery"];
    if (
      !record(identity) ||
      !exactKeys(identity, ["runtimeId", "historyId", "sessionId"]) ||
      identity["runtimeId"] !== runtimeId ||
      identity["historyId"] !== historyId ||
      !identifier(sessionId) ||
      !identifier(submissionId) ||
      typeof admissionSequence !== "string" ||
      !/^[1-9]\d{0,127}$/u.test(admissionSequence) ||
      (profileId !== null && !identifier(profileId)) ||
      !recovery(state) ||
      seen.has(sessionId) ||
      (previous !== undefined && binaryCompare(previous, sessionId) <= 0) ||
      (filter.profileId !== null && profileId !== filter.profileId) ||
      (filter.recovery !== null && state !== filter.recovery)
    )
      return undefined;
    seen.add(sessionId);
    previous = sessionId;
    sessions.push({
      identity: { runtimeId, historyId, sessionId },
      submissionId,
      admissionSequence,
      profileId,
      recovery: state,
    });
  }

  return {
    scope: { runtimeId, historyId },
    filter,
    sessions,
    cursor: current,
    nextCursor: next,
    metadataTiming: "current-records",
  };
}
