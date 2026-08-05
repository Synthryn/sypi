/**
 * The session's record of decisions already made, and what a recorded decision is worth later.
 *
 * A ledger entry is not a cache: it is the reason a caller cannot re-litigate an answer by asking
 * again. Identity is the tool plus its arguments, compared through a stable serialization so key
 * order cannot make the same call look new. The escalation prompt lives here too, because what it
 * asks about is an entry: whether a person will lift one recorded rejection, once.
 */

import type { AuthorityRequest, GateClass } from "./tool-authority-contract.ts";

export interface LedgerEntry {
  readonly gate: GateClass;
  /**
   * The user was asked to lift this rejection and said no. Recorded so an advisory class stops
   * asking: a caller that repeats after a refusal is answered from here, and cannot wear the user
   * down by making the same request until one prompt is misread.
   */
  readonly escalationRefused?: boolean;
  readonly decider: string;
  readonly reason: string;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${stableStringify(member)}`).join(",")}}`;
}

/** Identity of a call for ledger purposes: same tool, same arguments, same answer. */
export function ledgerKey(request: AuthorityRequest): string {
  return `${request.tool} ${stableStringify(request.args)}`;
}

/** The part of a call worth naming in the log. Never the whole argument object. */
export function auditDetail(args: Record<string, unknown>): string | undefined {
  for (const field of ["command", "path", "file", "filePath", "url"]) {
    const value = args[field];
    if (typeof value === "string") return value;
  }
  return undefined;
}

const KEEP_REJECTION = "keep the rejection";
const RUN_ANYWAY = "run it anyway";

/**
 * Put an advisory rejection back to the user, once, for one call. Insisting is what gets the
 * question asked; only the answer gets the call through. No prompt means no one to ask, which is a
 * no - the same rule a decider follows - and a prompt that fails is read the same way.
 */
export async function userLiftsRejection(
  request: AuthorityRequest,
  recorded: LedgerEntry,
): Promise<boolean> {
  if (request.prompt === undefined) return false;
  try {
    const choice = await request.prompt(`${recorded.reason} - run this anyway?`, [
      KEEP_REJECTION,
      RUN_ANYWAY,
    ]);
    return choice === RUN_ANYWAY;
  } catch {
    return false;
  }
}
