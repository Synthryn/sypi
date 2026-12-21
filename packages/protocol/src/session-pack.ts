import { catalogRecord } from "./session-catalog.ts";

/**
 * A session pack is a tar file holding one session's conversation, the files it read or edited and
 * a manifest. The runtime writes and reads it on its own machine, so only a path crosses the wire.
 *
 * - request `client.session.pack` `{ sessionId, path, includeFiles, maxBytes }` -> `SessionPackResult`.
 * - request `client.session.unpack` `{ path, maxBytes, apply }` -> `SessionUnpackResult`. Without
 *   `apply` nothing is imported: the answer only says what would be. With it the conversation is
 *   copied into a new session; one that already holds the pack's source session becomes a fork.
 *   Files go to an import folder, never over the workspace. With `history: true` the file is
 *   instead a conversation file of another product (shape-detected, only read) and its branch
 *   becomes a new session; nothing recorded in it runs again.
 *
 * Additive contract: a runtime that does not know these requests answers with an error.
 */
export interface SessionPackResult {
  readonly path: string;
  readonly bytes: number;
  readonly messages: number;
  readonly files: number;
  /** Files left out, each with the reason. */
  readonly skipped: readonly { readonly path: string; readonly reason: string }[];
}

export interface SessionUnpackResult {
  readonly sourceSessionId: string;
  readonly title: string | null;
  readonly profile: string;
  readonly createdAt: string;
  readonly messages: number;
  readonly files: readonly { readonly path: string; readonly bytes: number }[];
  /** This journal already holds the source session, so an import is a fork of it. */
  readonly exists: boolean;
  /** Set only when `apply` imported it. */
  readonly imported?: { readonly sessionId: string; readonly folder: string | null };
}

const skipped = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every(
    (item: unknown) =>
      catalogRecord(item, ["path", "reason"]) &&
      typeof item["path"] === "string" &&
      typeof item["reason"] === "string",
  );

export function parseSessionPackResult(value: unknown): SessionPackResult | undefined {
  if (
    !catalogRecord(value, ["path", "bytes", "messages", "files", "skipped"]) ||
    typeof value["path"] !== "string" ||
    typeof value["bytes"] !== "number" ||
    typeof value["messages"] !== "number" ||
    typeof value["files"] !== "number" ||
    !skipped(value["skipped"])
  )
    return undefined;
  return value as unknown as SessionPackResult; // oxlint-disable-line typescript/no-unsafe-type-assertion -- checked above
}

export function parseSessionUnpackResult(value: unknown): SessionUnpackResult | undefined {
  if (
    !catalogRecord(value, [
      "sourceSessionId",
      "title",
      "profile",
      "createdAt",
      "messages",
      "files",
      "exists",
    ]) &&
    !catalogRecord(value, [
      "sourceSessionId",
      "title",
      "profile",
      "createdAt",
      "messages",
      "files",
      "exists",
      "imported",
    ])
  )
    return undefined;
  if (
    typeof value["sourceSessionId"] !== "string" ||
    (value["title"] !== null && typeof value["title"] !== "string") ||
    typeof value["profile"] !== "string" ||
    typeof value["createdAt"] !== "string" ||
    typeof value["messages"] !== "number" ||
    typeof value["exists"] !== "boolean" ||
    !Array.isArray(value["files"])
  )
    return undefined;
  return value as unknown as SessionUnpackResult; // oxlint-disable-line typescript/no-unsafe-type-assertion -- checked above
}
