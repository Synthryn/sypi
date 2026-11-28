import { TrackerError, type Tracker } from "./api.ts";
import { STATUSES } from "./config.ts";
import type { Issue } from "./models.ts";
import { clip, str, type Args } from "./tools.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  readonly issueId: string;
  /** The JSON body of the PUT, exactly what Post sends. */
  readonly body: Record<string, unknown>;
  /** What the server's answer says happened, in words. */
  readonly after: (updated: Issue | undefined) => string;
}
export const WRITES = ["errors.issue.update"];
const NONE = ["none", "unassigned", ""];

/** Proposes a status and/or assignee change to one issue, checked against the issue as it is now. */
export async function describeWrite(api: Tracker, args: Args): Promise<Staged> {
  const ref = (str(args, "issue") ?? "").trim();
  const { issue } = await api.issue(ref);
  const body: Record<string, unknown> = {};
  const preview: string[] = [];
  const status = str(args, "status");
  if (status !== undefined) {
    if (!(STATUSES as readonly string[]).includes(status))
      throw new TrackerError(`status is one of ${STATUSES.join(", ")}`);
    const next = args["inNextRelease"] === true;
    if (next && status !== "resolved")
      throw new TrackerError("inNextRelease applies to status resolved only.");
    if (status !== issue.status || next) {
      body["status"] = status;
      if (next) body["statusDetails"] = { inNextRelease: true };
      preview.push(
        `Status: ${issue.status || "?"} → ${status}${next ? " (in the next release)" : ""}`,
      );
    }
  }
  const assignee = str(args, "assignee");
  if (assignee !== undefined) {
    const wanted = assignee.trim();
    const none = NONE.includes(wanted.toLowerCase());
    if (none ? issue.assignee !== "" : wanted !== issue.assignee) {
      body["assignedTo"] = none ? "" : wanted;
      preview.push(`Assignee: ${issue.assignee || "none"} → ${none ? "none" : wanted}`);
    }
  }
  const label = issue.shortId || issue.id;
  if (preview.length === 0)
    throw new TrackerError(`${label} already looks like that; nothing to change.`);
  return {
    action: `Update ${label}`,
    target: `${label} · ${clip(issue.title, 100)}${issue.permalink ? ` (${issue.permalink})` : ""}`,
    preview: preview.join("\n"),
    issueId: issue.id,
    body,
    after: (updated) =>
      updated
        ? `${label} is now ${updated.status || "updated"}${updated.assignee ? `, assigned to ${updated.assignee}` : ""}`
        : `updated ${label}`,
  };
}
