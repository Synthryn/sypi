import { createHmac, timingSafeEqual } from "node:crypto";
import type { JournalSessionDiscoveryScope, RecoveryState } from "./journal-worker.ts";

export interface SessionFilter {
  readonly profileId: string | null;
  readonly recovery: RecoveryState | null;
}

export interface FilteredSessionRow {
  readonly sessionId: string;
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly profileId: string | null;
  readonly recovery: RecoveryState;
}

export interface FilteredSessionPage {
  readonly scope: JournalSessionDiscoveryScope;
  readonly filter: SessionFilter;
  readonly sessions: readonly FilteredSessionRow[];
  readonly cursor: string;
  readonly nextCursor?: string;
}

export function filterIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value) > 0 &&
    Buffer.byteLength(value) <= 256 &&
    !value.includes("\0") &&
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      new TextEncoder().encode(value),
    ) === value
  );
}

export function filterRecord(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function filterRecovery(value: unknown): value is RecoveryState {
  return ["pending", "outcome-unknown", "completed", "terminal"].includes(value as string);
}

export function prepareSessionFilter(value: unknown): SessionFilter {
  if (
    !filterRecord(value, ["profileId", "recovery"]) ||
    (value["profileId"] !== null && !filterIdentifier(value["profileId"])) ||
    (value["recovery"] !== null && !filterRecovery(value["recovery"]))
  )
    throw new TypeError("invalid session filter");
  return Object.freeze({
    profileId: value["profileId"] as string | null,
    recovery: value["recovery"] as RecoveryState | null,
  });
}

export function parseSessionFilter(value: unknown): SessionFilter | undefined {
  try {
    return prepareSessionFilter(value);
  } catch {
    return undefined;
  }
}

export interface SessionFilterPosition {
  readonly sequenceCut: string;
  readonly afterSessionId: string | null;
}

const purpose = "session-filter-page-v1";
const invalidCursor = () => new TypeError("invalid session filter page cursor");
const binding = (scope: JournalSessionDiscoveryScope, filter: SessionFilter) =>
  JSON.stringify([
    scope.runtimeId,
    scope.historyId,
    scope.clientId,
    filter.profileId,
    filter.recovery,
  ]);

export function signSessionFilterCursor(
  scope: JournalSessionDiscoveryScope,
  filter: SessionFilter,
  position: SessionFilterPosition,
  key: Uint8Array,
): string {
  const payload = Buffer.from(
    JSON.stringify({ purpose, binding: binding(scope, filter), ...position }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

export function readSessionFilterCursor(
  cursor: string,
  scope: JournalSessionDiscoveryScope,
  filter: SessionFilter,
  key: Uint8Array,
): SessionFilterPosition {
  if (
    typeof cursor !== "string" ||
    cursor.length > 16384 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)
  )
    throw invalidCursor();
  const [payload, signature] = cursor.split(".");
  if (!payload || !signature) throw invalidCursor();
  const actual = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", key).update(payload).digest();
  if (
    actual.length !== expected.length ||
    actual.toString("base64url") !== signature ||
    !timingSafeEqual(actual, expected)
  )
    throw invalidCursor();
  const bytes = Buffer.from(payload, "base64url");
  if (bytes.toString("base64url") !== payload) throw invalidCursor();
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw invalidCursor();
  }
  if (
    !filterRecord(value, ["purpose", "binding", "sequenceCut", "afterSessionId"]) ||
    value["purpose"] !== purpose ||
    value["binding"] !== binding(scope, filter) ||
    typeof value["sequenceCut"] !== "string" ||
    !/^(?:0|[1-9][0-9]{0,127})$/u.test(value["sequenceCut"]) ||
    (value["afterSessionId"] !== null && !filterIdentifier(value["afterSessionId"]))
  )
    throw invalidCursor();
  return {
    sequenceCut: value["sequenceCut"],
    afterSessionId: value["afterSessionId"] as string | null,
  };
}

export function parseFilteredSessionRows(value: unknown): readonly FilteredSessionRow[] {
  if (!Array.isArray(value) || value.length > 33)
    throw new Error("invalid filtered session metadata");
  const rows: FilteredSessionRow[] = [];
  for (const row of value) {
    const previous = rows.at(-1);
    if (
      !filterRecord(row, [
        "sessionId",
        "submissionId",
        "admissionSequence",
        "profileId",
        "recovery",
      ]) ||
      !filterIdentifier(row["sessionId"]) ||
      !filterIdentifier(row["submissionId"]) ||
      typeof row["admissionSequence"] !== "string" ||
      !/^[1-9][0-9]{0,127}$/u.test(row["admissionSequence"]) ||
      (row["profileId"] !== null && !filterIdentifier(row["profileId"])) ||
      !filterRecovery(row["recovery"]) ||
      (previous !== undefined &&
        Buffer.compare(Buffer.from(previous.sessionId), Buffer.from(row["sessionId"])) <= 0)
    )
      throw new Error("invalid filtered session metadata");
    rows.push(
      Object.freeze({
        sessionId: row["sessionId"],
        submissionId: row["submissionId"],
        admissionSequence: row["admissionSequence"],
        profileId: row["profileId"] as string | null,
        recovery: row["recovery"],
      }),
    );
  }
  return Object.freeze(rows);
}
