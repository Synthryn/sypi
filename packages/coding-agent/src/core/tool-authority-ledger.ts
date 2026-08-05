/**
 * The session's record of decisions already made, and what a recorded decision is worth later.
 *
 * A ledger entry is not a cache: it is the reason a caller cannot re-litigate an answer by asking
 * again. Identity comes in two widths. The exact one is the tool plus its arguments through a stable
 * serialization, so key order cannot make the same call look new; the coarse one is the tool plus
 * what it was asked to do, so neither can respacing a command nor an argument the tool ignores. The
 * escalation prompt lives here too, because what it asks about is an entry: whether a person will
 * lift one recorded rejection, once.
 */

import { resolve } from "node:path";
import type { AuthorityRequest, GateClass } from "./tool-authority-contract.ts";

export interface LedgerEntry {
  readonly gate: GateClass;
  /**
   * The user was asked to lift this rejection and chose to keep it. Recorded so an advisory class
   * stops asking: a caller that repeats after a refusal is answered from here, and cannot wear the
   * user down by making the same request until one prompt is misread. Only that explicit choice
   * sets it - a dismissed or failed prompt decided nothing and records nothing.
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

const COARSE_PATH_FIELDS = ["path", "file", "filePath"] as const;

/**
 * What a call is asking to do, with the parts that do not change it stripped off. The exact key
 * above answers a byte-identical repeat; this one answers the same command respaced, the same file
 * named by a different path, or an extra argument the tool ignores. A refusal is recorded under both
 * so varying arguments for free does not put a settled question back to the user.
 *
 * Undefined when the call names neither a command nor a path: there is nothing to normalize, and a
 * key built from the tool name alone would make one refusal answer for unrelated calls.
 */
export function coarseLedgerKey(request: AuthorityRequest): string | undefined {
  const command = request.args["command"];
  if (typeof command === "string") {
    return `${request.tool} ~command ${command.trim().replace(/\s+/g, " ")}`;
  }
  for (const field of COARSE_PATH_FIELDS) {
    const value = request.args[field];
    if (typeof value === "string") return `${request.tool} ~path ${resolve(request.cwd, value)}`;
  }
  return undefined;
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
 * What a person answered when asked to lift one rejection. Three outcomes rather than two, because
 * only two of them are answers: `refused` is a decision and is recorded, `lifted` spends itself on
 * the one call, and `unanswered` is the absence of a decision. Collapsing the third into `refused`
 * would turn dismissing a prompt into a permanent no the user never gave.
 */
export type EscalationOutcome = "lifted" | "refused" | "unanswered";

/**
 * Put an advisory rejection back to the user, once, for one call. Insisting is what gets the
 * question asked; only an explicit answer settles it. No prompt to show, a dismissed prompt, and a
 * prompt that fails are all `unanswered`: the call stays refused - the same rule a decider follows -
 * but nothing is recorded, so the next identical call asks rather than inheriting a silence.
 */
export async function askToLiftRejection(
  request: AuthorityRequest,
  recorded: LedgerEntry,
): Promise<EscalationOutcome> {
  if (request.prompt === undefined) return "unanswered";
  let choice: string | undefined;
  try {
    choice = await request.prompt(`${recorded.reason} - run this anyway?`, [
      KEEP_REJECTION,
      RUN_ANYWAY,
    ]);
  } catch {
    return "unanswered";
  }
  if (choice === RUN_ANYWAY) return "lifted";
  // Anything other than the two offered answers is a host that could not put the question, not a
  // person choosing: read it as unanswered rather than as a no on their behalf.
  return choice === KEEP_REJECTION ? "refused" : "unanswered";
}
