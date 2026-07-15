/**
 * jardopi-permissions/channel — the child side of the T-105 line protocol.
 *
 * Inside a subagent child there is no interactive UI, but there IS a side channel
 * back to the spawning session: the child writes a `jardopi.perm.request` line to
 * its stdout (which the parent already reads for usage/tail, T-067/T-091), and
 * the owner's decision comes back as a `<id>.json` file the parent drops into a
 * per-child REPLY DIR. The gate polls that dir for its reply file and resolves.
 *
 * Why a reply FILE and not the child's stdin: `pi --mode json -p` builds the
 * child's prompt only AFTER stdin reaches EOF (`readPipedStdin`), so keeping
 * stdin open as a reply pipe hangs the child at startup. The reply dir is a side
 * channel independent of pi's own stdio, so stdin stays `end()`'d and the child
 * runs — this is the whole reason the first (stdin-pipe) attempt was reverted.
 *
 * SECURITY — fail closed: an unanswered request times out to `deny`, and a
 * malformed reply file is ignored (so it too ends in the timeout deny). Never a
 * hang, never a silent allow.
 *
 * L1: this extension can't import jardopi-subagents, so the wire `type` strings
 * are duplicated by convention — keep them byte-identical to that side. The fs
 * reader and both timers are injected, so the round-trip + timeout test without a
 * real process, a real dir, or a real sleep.
 */
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { PermissionQuery } from "../../core/index.ts";

/** Owner's decision on an escalated ask. */
export type PermDecision = "allow" | "deny";

// Wire `type` discriminants — shared by convention with jardopi-subagents.
export const PERM_REQUEST = "jardopi.perm.request";
export const PERM_REPLY = "jardopi.perm.reply";

interface PermRequestLine {
  type: typeof PERM_REQUEST;
  id: string;
  query: PermissionQuery;
}

const PermReplySchema = Type.Object({
  type: Type.Literal(PERM_REPLY),
  id: Type.String(),
  decision: Type.Union([Type.Literal("allow"), Type.Literal("deny")]),
});

/** How often the gate re-checks the reply dir for its answer file. */
const DEFAULT_POLL_MS = 50;

export interface ReplyChannelDeps {
  /** Directory the parent drops `<id>.json` reply files into (parent→child). */
  replyDir: string;
  /** Emit a request line (child→parent); wraps `process.stdout.write`. */
  write: (line: string) => void;
  /** Bounded wait before failing closed (deny). */
  timeoutMs: number;
  /** Poll cadence; defaults to a small fixed interval. */
  pollMs?: number;
  /**
   * Read (and consume) this id's reply file, or `undefined` when it is absent.
   * Injected for tests; production reads `<replyDir>/<id>.json` off disk.
   */
  readReply?: (id: string) => string | undefined;
  /** Schedule the one-shot deadline, returning its cancel fn. Injected for tests. */
  scheduleDeadline?: (cb: () => void, ms: number) => () => void;
  /** Schedule the repeating poll, returning its cancel fn. Injected for tests. */
  schedulePoll?: (cb: () => void, ms: number) => () => void;
  /** Correlation-id generator. Injected for deterministic tests. */
  nextId?: () => string;
}

export interface ReplyChannel {
  /** Escalate an ask; resolves to the owner's decision, or `deny` on timeout. */
  request: (query: PermissionQuery) => Promise<PermDecision>;
}

const defaultScheduleDeadline = (cb: () => void, ms: number): (() => void) => {
  const timer = setTimeout(cb, ms);
  timer.unref?.();
  return () => {
    clearTimeout(timer);
  };
};

const defaultSchedulePoll = (cb: () => void, ms: number): (() => void) => {
  const timer = setInterval(cb, ms);
  timer.unref?.();
  return () => {
    clearInterval(timer);
  };
};

/** Read + remove `<replyDir>/<id>.json`, or `undefined` if it is not there yet. */
function makeReadReply(replyDir: string): (id: string) => string | undefined {
  return (id) => {
    const path = join(replyDir, `${id}.json`);
    if (!existsSync(path)) return undefined;
    let contents: string;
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
 * A per-child reply channel over an injected reply dir. Each `request` writes a
 * request line up (stdout) and polls the reply dir for its answer file; the first
 * valid, id-matched `jardopi.perm.reply` settles the ask. A malformed file is
 * ignored (polling continues) and an unanswered ask hits the deadline → `deny`.
 */
export function createReplyChannel(deps: ReplyChannelDeps): ReplyChannel {
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const readReply = deps.readReply ?? makeReadReply(deps.replyDir);
  const scheduleDeadline = deps.scheduleDeadline ?? defaultScheduleDeadline;
  const schedulePoll = deps.schedulePoll ?? defaultSchedulePoll;
  let counter = 0;
  const nextId = deps.nextId ?? ((): string => `perm-${(counter += 1)}`);

  return {
    request: (query: PermissionQuery): Promise<PermDecision> => {
      const id = nextId();
      const line: PermRequestLine = { type: PERM_REQUEST, id, query };
      deps.write(`${JSON.stringify(line)}\n`);
      return new Promise<PermDecision>((resolve) => {
        let settled = false;
        let cancelPoll: (() => void) | undefined;
        let cancelDeadline: (() => void) | undefined;
        const settle = (decision: PermDecision): void => {
          if (settled) return;
          settled = true;
          cancelPoll?.();
          cancelDeadline?.();
          resolve(decision);
        };
        const check = (): void => {
          const contents = readReply(id);
          if (contents === undefined) return;
          let parsed: unknown;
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
