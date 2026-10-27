import { Buffer } from "node:buffer";
import type { EventHistoryIdentity } from "./event-contract.ts";

export const SESSION_CATALOG_PAGE_SIZE = 32;
export const SESSION_CATALOG_RECOVERIES = Object.freeze([
  "pending",
  "outcome-unknown",
  "completed",
  "terminal",
] as const);
export type SessionCatalogRecovery = (typeof SESSION_CATALOG_RECOVERIES)[number];

export interface SessionCatalogQuery {
  readonly title: string;
  readonly profileId: string | null;
  readonly recovery: SessionCatalogRecovery | null;
  readonly view: "active" | "archived" | "all";
  readonly pinnedOnly: boolean;
  readonly order: "recent" | "title";
}
export const DEFAULT_SESSION_CATALOG_QUERY: SessionCatalogQuery = Object.freeze({
  title: "",
  profileId: null,
  recovery: null,
  view: "active",
  pinnedOnly: false,
  order: "recent",
});
export interface SessionMetadataValues {
  readonly title: string | null;
  readonly pinned: boolean;
  readonly archived: boolean;
}
export interface SessionMetadata extends SessionMetadataValues {
  readonly revision: string;
}
export interface SessionCatalogRow {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly profileId: string | null;
  readonly recovery: SessionCatalogRecovery;
  readonly metadata: SessionMetadata;
}
export interface SessionCatalogPage {
  readonly schemaVersion: 1;
  readonly sessions: readonly SessionCatalogRow[];
  readonly sequenceCut: string;
  readonly revision: string;
  readonly cursor: string;
  readonly nextCursor: string | null;
  readonly truncated: boolean;
}
export type SessionMetadataResult =
  | { readonly status: "not-found" }
  | { readonly status: "updated" | "unchanged" | "conflict"; readonly metadata: SessionMetadata };

export function catalogRecord(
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
function text(value: unknown, maxBytes: number, empty: boolean): value is string {
  if (
    typeof value !== "string" ||
    (!empty && value.length === 0) ||
    Buffer.byteLength(value) > maxBytes
  )
    return false;
  for (let index = 0; index < value.length; index++) {
    const point = value.codePointAt(index);
    if (point === undefined || point < 32 || point === 127 || (point >= 0xd800 && point <= 0xdfff))
      return false;
    if (point > 0xffff) index++;
  }
  return true;
}
export function catalogIdentifier(value: unknown): value is string {
  return text(value, 256, false);
}
export function catalogSequence(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,127})$/u.test(value);
}
export function sessionTitleKey(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}
export function catalogRecovery(value: unknown): value is SessionCatalogRecovery {
  return SESSION_CATALOG_RECOVERIES.some((recovery) => recovery === value);
}
export function prepareSessionCatalogQuery(value: unknown): SessionCatalogQuery {
  if (
    !catalogRecord(value, ["title", "profileId", "recovery", "view", "pinnedOnly", "order"]) ||
    !text(value["title"], 256, true) ||
    (value["profileId"] !== null && !catalogIdentifier(value["profileId"])) ||
    (value["recovery"] !== null && !catalogRecovery(value["recovery"])) ||
    !["active", "archived", "all"].includes(value["view"] as string) ||
    typeof value["pinnedOnly"] !== "boolean" ||
    (value["order"] !== "recent" && value["order"] !== "title")
  )
    throw new TypeError("invalid session catalogue query");
  return Object.freeze({
    title: value["title"],
    profileId: value["profileId"] as string | null,
    recovery: value["recovery"] as SessionCatalogRecovery | null,
    view: value["view"] as SessionCatalogQuery["view"],
    pinnedOnly: value["pinnedOnly"],
    order: value["order"],
  });
}
export function prepareSessionMetadataValues(value: unknown): SessionMetadataValues {
  if (
    !catalogRecord(value, ["title", "pinned", "archived"]) ||
    (value["title"] !== null && !text(value["title"], 512, true)) ||
    typeof value["pinned"] !== "boolean" ||
    typeof value["archived"] !== "boolean"
  )
    throw new TypeError("invalid session metadata");
  return Object.freeze({
    title: value["title"] === null ? null : value["title"].trim() || null,
    pinned: value["pinned"],
    archived: value["archived"],
  });
}
export function parseSessionMetadata(value: unknown): SessionMetadata {
  if (
    !catalogRecord(value, ["title", "pinned", "archived", "revision"]) ||
    !catalogSequence(value["revision"])
  )
    throw new TypeError("invalid session metadata");
  const values = prepareSessionMetadataValues({
    title: value["title"],
    pinned: value["pinned"],
    archived: value["archived"],
  });
  if (values.title !== value["title"]) throw new TypeError("invalid session metadata");
  return Object.freeze({ ...values, revision: value["revision"] });
}
export function parseSessionCatalogRow(value: unknown): SessionCatalogRow {
  if (
    !catalogRecord(value, [
      "identity",
      "submissionId",
      "admissionSequence",
      "profileId",
      "recovery",
      "metadata",
    ]) ||
    !catalogRecord(value["identity"], ["runtimeId", "historyId", "sessionId"]) ||
    !catalogIdentifier(value["identity"]["runtimeId"]) ||
    !catalogIdentifier(value["identity"]["historyId"]) ||
    !catalogIdentifier(value["identity"]["sessionId"]) ||
    !catalogIdentifier(value["submissionId"]) ||
    !catalogSequence(value["admissionSequence"]) ||
    value["admissionSequence"] === "0" ||
    (value["profileId"] !== null && !catalogIdentifier(value["profileId"])) ||
    !catalogRecovery(value["recovery"])
  )
    throw new TypeError("invalid session catalogue row");
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: value["identity"]["runtimeId"],
      historyId: value["identity"]["historyId"],
      sessionId: value["identity"]["sessionId"],
    }),
    submissionId: value["submissionId"],
    admissionSequence: value["admissionSequence"],
    profileId: value["profileId"] as string | null,
    recovery: value["recovery"],
    metadata: parseSessionMetadata(value["metadata"]),
  });
}
function compareText(left: string, right: string): number {
  let a = 0;
  let b = 0;
  while (a < left.length && b < right.length) {
    const l = left.codePointAt(a);
    const r = right.codePointAt(b);
    if (l === undefined || r === undefined) break;
    if (l !== r) return l - r;
    a += l > 0xffff ? 2 : 1;
    b += r > 0xffff ? 2 : 1;
  }
  return (a < left.length ? 1 : 0) - (b < right.length ? 1 : 0);
}
export function compareSessionCatalogRows(
  order: SessionCatalogQuery["order"],
  left: SessionCatalogRow,
  right: SessionCatalogRow,
): number {
  if (left.metadata.pinned !== right.metadata.pinned) return left.metadata.pinned ? -1 : 1;
  if (order === "title") {
    const title = compareText(
      sessionTitleKey(left.metadata.title ?? left.identity.sessionId),
      sessionTitleKey(right.metadata.title ?? right.identity.sessionId),
    );
    if (title !== 0) return title;
  } else {
    const sequence =
      right.admissionSequence.length - left.admissionSequence.length ||
      compareText(right.admissionSequence, left.admissionSequence);
    if (sequence !== 0) return sequence;
  }
  return compareText(left.identity.sessionId, right.identity.sessionId);
}
export function parseSessionCatalogPage(value: unknown): SessionCatalogPage {
  if (
    !catalogRecord(value, [
      "schemaVersion",
      "sessions",
      "sequenceCut",
      "revision",
      "cursor",
      "nextCursor",
      "truncated",
    ]) ||
    value["schemaVersion"] !== 1 ||
    !Array.isArray(value["sessions"]) ||
    value["sessions"].length > SESSION_CATALOG_PAGE_SIZE ||
    !catalogSequence(value["sequenceCut"]) ||
    !catalogSequence(value["revision"]) ||
    typeof value["cursor"] !== "string" ||
    value["cursor"].length === 0 ||
    value["cursor"].length > 16384 ||
    (value["nextCursor"] !== null &&
      (typeof value["nextCursor"] !== "string" ||
        value["nextCursor"].length === 0 ||
        value["nextCursor"].length > 16384)) ||
    typeof value["truncated"] !== "boolean" ||
    value["truncated"] !== (value["nextCursor"] !== null) ||
    (value["truncated"] && value["sessions"].length !== SESSION_CATALOG_PAGE_SIZE)
  )
    throw new TypeError("invalid session catalogue page");
  const sessions = value["sessions"].map(parseSessionCatalogRow);
  const first = sessions[0];
  const identities = new Set<string>();
  for (const row of sessions) {
    if (
      (first &&
        (row.identity.runtimeId !== first.identity.runtimeId ||
          row.identity.historyId !== first.identity.historyId)) ||
      identities.has(row.identity.sessionId) ||
      BigInt(row.admissionSequence) > BigInt(value["sequenceCut"]) ||
      BigInt(row.metadata.revision) > BigInt(value["revision"])
    )
      throw new TypeError("inconsistent session catalogue page");
    identities.add(row.identity.sessionId);
  }
  return Object.freeze({
    schemaVersion: 1,
    sessions: Object.freeze(sessions),
    sequenceCut: value["sequenceCut"],
    revision: value["revision"],
    cursor: value["cursor"],
    nextCursor: value["nextCursor"],
    truncated: value["truncated"],
  });
}
export function parseSessionMetadataResult(value: unknown): SessionMetadataResult {
  if (catalogRecord(value, ["status"]) && value["status"] === "not-found")
    return Object.freeze({ status: "not-found" });
  if (
    !catalogRecord(value, ["status", "metadata"]) ||
    (value["status"] !== "updated" &&
      value["status"] !== "unchanged" &&
      value["status"] !== "conflict")
  )
    throw new TypeError("invalid session metadata result");
  return Object.freeze({
    status: value["status"],
    metadata: parseSessionMetadata(value["metadata"]),
  });
}
