/**
 * sypi-permissions/channel — the child side of the line protocol.
 *
 * Inside a subagent child there's no interactive UI, but there is a side
 * channel to the spawning session: the child writes a `sypi.perm.request`
 * line to stdout, and the owner's decision comes back as a `<id>.json` file
 * dropped into a per-child REPLY DIR. The gate polls that dir and resolves.
 *
 * Reply is a FILE, not stdin: `sypi --mode json -p` builds the child's prompt
 * only after stdin reaches EOF, so a reply over stdin would hang the child
 * at startup.
 *
 * SECURITY — fail closed: an unanswered request times out to `deny`, and a
 * malformed reply file is ignored (so it too ends in the timeout deny).
 *
 * This extension can't import sypi-subagents, so the wire `type` strings
 * are duplicated by convention — keep them byte-identical to that side. The
 * fs reader and both timers are injected so tests avoid a real process/dir/sleep.
 */
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
// Wire `type` discriminants — shared by convention with sypi-subagents.
export const PERM_REQUEST = "sypi.perm.request";
export const PERM_REPLY = "sypi.perm.reply";
const PermReplySchema = Type.Object({
  type: Type.Literal(PERM_REPLY),
  id: Type.String(),
  decision: Type.Union([Type.Literal("allow"), Type.Literal("deny")]),
});
/** How often the gate re-checks the reply dir for its answer file. */
const DEFAULT_POLL_MS = 50;
const defaultScheduleDeadline = (cb, ms) => {
  const timer = setTimeout(() => cb(), ms);
  timer.unref?.();
  return () => {
    clearTimeout(timer);
  };
};
const defaultSchedulePoll = (cb, ms) => {
  const timer = setInterval(() => cb(), ms);
  timer.unref?.();
  return () => {
    clearInterval(timer);
  };
};
/** Read + remove `<replyDir>/<id>.json`, or `undefined` if it is not there yet. */
function makeReadReply(replyDir) {
  return (id) => {
    const path = join(replyDir, `${id}.json`);
    if (!existsSync(path)) return undefined;
    let contents;
    try {
      contents = readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
    try {
      unlinkSync(path);
    } catch {
      // Best-effort consume — a lingering file just gets re-read and re-ignored.
    }
    return contents;
  };
}
/**
 * A malformed reply file is ignored (polling continues); an unanswered ask
 * hits the deadline and resolves to `deny`.
 */
export function createReplyChannel(deps) {
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const readReply = deps.readReply ?? makeReadReply(deps.replyDir);
  const scheduleDeadline = deps.scheduleDeadline ?? defaultScheduleDeadline;
  const schedulePoll = deps.schedulePoll ?? defaultSchedulePoll;
  let counter = 0;
  const nextId = deps.nextId ?? (() => `perm-${(counter += 1)}`);
  return {
    request: (query) => {
      const id = nextId();
      const line = { type: PERM_REQUEST, id, query };
      deps.write(`${JSON.stringify(line)}\n`);
      return new Promise((resolve) => {
        let settled = false;
        let cancelPoll;
        let cancelDeadline;
        const settle = (decision) => {
          if (settled) return;
          settled = true;
          cancelPoll?.();
          cancelDeadline?.();
          resolve(decision);
        };
        const check = () => {
          const contents = readReply(id);
          if (contents === undefined) return;
          let parsed;
          try {
            parsed = JSON.parse(contents);
          } catch {
            return; // malformed — ignore; the deadline still fails closed
          }
          if (!Check(PermReplySchema, parsed)) return;
          if (parsed.id !== id) return;
          settle(parsed.decision);
        };
        cancelPoll = schedulePoll(check, pollMs);
        cancelDeadline = scheduleDeadline(() => settle("deny"), deps.timeoutMs);
      });
    },
  };
}
