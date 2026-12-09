import { isPluginHostId } from "./plugin-host-guards.ts";
import type { PluginHostId } from "./plugin-host-contract.ts";
import { keys, object, text, type Fields } from "./plugin-hook-guards.ts";

/**
 * A `message.before_request` hook may answer `{ status: "collapsed", value }` to replace runs of
 * the outgoing request's turns, tool calls and results included, with one report message each. It
 * shapes only that request: stored history and the transcript are untouched.
 */
export type PluginMessageCollapse = {
  /** The offered message whose turn stays; the collapsed run starts at the turn after it. */
  readonly after: PluginHostId;
  /** The offered message whose turn stays after the run, or null to run to the end of the request. */
  readonly before: PluginHostId | null;
  /** What the model reads in place of the run. */
  readonly report: string;
};

const MAX_COLLAPSES = 16;
type Offered = readonly { readonly id: string; readonly role: string }[];

/** One run: known ids in order, and not swallowing the newest user message. */
function validRun(offered: Offered, value: unknown): value is Fields {
  if (!object(value) || !keys(value, ["after", "before", "report"])) return false;
  const { after, before, report } = value;
  if (!isPluginHostId(after) || !text(report, true)) return false;
  if (before !== null && !isPluginHostId(before)) return false;
  const from = offered.findIndex((message) => message.id === after);
  const to = before === null ? offered.length : offered.findIndex((m) => m.id === before);
  if (from < 0 || to <= from) return false;
  const newestUser = offered.findLastIndex((message) => message.role === "user");
  return newestUser <= from || newestUser >= to;
}

/**
 * One to sixteen runs, earliest first and not overlapping: each starts at or after where the last
 * ended, and only the last may run to the end.
 */
export function isPluginMessageCollapses(
  offered: Offered,
  value: unknown,
): value is readonly PluginMessageCollapse[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLLAPSES) return false;
  let end = -1;
  for (const run of value) {
    if (!validRun(offered, run)) return false;
    if (offered.findIndex((message) => message.id === run["after"]) < end) return false;
    end = run["before"] === null ? Infinity : offered.findIndex((m) => m.id === run["before"]);
  }
  return true;
}
