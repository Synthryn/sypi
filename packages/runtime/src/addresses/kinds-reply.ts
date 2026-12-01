import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError } from "./types.ts";

const MAX_REPLY_BYTES = 64 * 1024;
const WINDOW_MS = 60_000;

/**
 * `@reply`: a progress message to the person that does not end the turn. The call itself is the
 * message (the client draws it as a mid-task reply), so the router only decides whether it may be
 * posted. It is a reply, not a mutation, so the model-writes setting does not gate it; a rate limit
 * does. `perMinute` is the person's setting (0 turns replies off).
 */
export function replyKind(perMinute: () => number): AddressKindSpec {
  const posted = new Map<string, number[]>();
  return {
    kind: "reply",
    summary: META_KINDS.reply,
    backing: "live",
    selector: "none",
    // Only a run the person reads live may post; a subagent or unattended run would be refused at the call.
    available: (run) => run.parentRunId === undefined && run.attended === true,
    async list() {
      return [];
    },
    async read() {
      return "@reply is write-only: write Markdown to it to tell the user how the work is going; your turn continues.";
    },
    write: {
      performer: "handler",
      scope: "reply",
      tier: "write",
      maxBytes: MAX_REPLY_BYTES,
      async handler(run, address, content) {
        if (address.path.length > 0) throw new AddressError("@reply takes no path");
        if (run.parentRunId !== undefined)
          throw new AddressError(
            "a subagent cannot reply to the user; return the text in your result and the agent that started you passes it on",
          );
        if (run.attended !== true)
          throw new AddressError(
            "no one is reading this run live, so nothing was posted; put the text in your final answer, which is this run's recorded result",
          );
        if (content.trim() === "") throw new AddressError("a reply needs some text");
        const limit = perMinute();
        if (limit <= 0) throw new AddressError("the user has turned mid-task replies off");
        const now = Date.now();
        const recent = (posted.get(run.runId) ?? []).filter((at) => now - at < WINDOW_MS);
        if (recent.length >= limit)
          throw new AddressError(
            `at most ${limit} replies a minute; keep working and reply again later`,
          );
        recent.push(now);
        posted.set(run.runId, recent);
        // Runs end without a signal here, so a stale run's window is dropped the next time any run replies.
        for (const [id, times] of posted)
          if (times.every((at) => now - at >= WINDOW_MS)) posted.delete(id);
        return `posted ${Buffer.byteLength(content)} bytes to the user; your turn continues`;
      },
    },
  };
}
