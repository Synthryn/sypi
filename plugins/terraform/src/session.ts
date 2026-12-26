import { apply } from "./apply.ts";
import type { Configuration } from "./config.ts";
import type { Pending, Planned, Shown } from "./panel.ts";
import { place, type Ctx } from "./target.ts";

/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  dir: string | undefined;
  planned: Planned | undefined;
  selected: string | undefined;
  shown: Shown | undefined;
  page: number;
  pending: Pending | undefined;
  workspaces: readonly string[] | undefined;
  notice: string;
}

/** The Apply press: names the counts and waits for Confirm; destroys or a protected place need a second one. */
export function askApply(session: Session, config: Configuration): void {
  const planned = session.planned;
  if (!planned || planned.review.changes.length === 0) {
    session.notice = "There is no saved plan with changes to apply: plan first.";
    return;
  }
  const destroys = planned.review.changes
    .filter((change) => change.action === "delete" || change.action === "replace")
    .map((change) => change.address);
  session.pending = {
    digest: planned.digest,
    dir: planned.dir,
    workspace: planned.workspace,
    counts: planned.review.counts,
    destroys,
    protected: place(config, planned.dir, planned.workspace).protected,
    stage: 0,
  };
}

/** Confirm: the first press moves a risky apply to its second step; the last one runs it, as the saved plan only. */
export async function confirm(session: Session, ctx: Ctx): Promise<void> {
  const pending = session.pending;
  if (!pending) return;
  if (pending.stage === 0 && (pending.destroys.length > 0 || pending.protected)) {
    pending.stage = 1;
    return;
  }
  session.pending = undefined;
  // The person confirmed this very plan; a protectedApply of "never" still refuses it.
  const result = await apply({ digest: pending.digest }, { ...ctx, confirm: async () => true });
  session.notice = result.summary;
  if (result.status === "ok") {
    Object.assign(session, { planned: undefined, selected: undefined });
    session.shown = { title: result.summary, columns: [], rows: [], text: result.text };
  } else if (result.status !== "running" && result.text !== "")
    session.shown = { title: result.summary, columns: [], rows: [], text: result.text };
}
