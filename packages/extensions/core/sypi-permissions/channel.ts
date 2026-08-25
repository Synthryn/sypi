/**
 * Child side of the permission line protocol.
 *
 * A child writes a `sypi.perm.request` line to stdout. The owner's decision
 * returns as a `<id>.json` file in the per-child reply directory. The gate
 * polls that directory. It cannot use stdin because `sypi --mode json -p`
 * builds the child prompt after stdin reaches EOF.
 *
 * The protocol fails closed. An unanswered request times out to `deny`, and a
 * malformed reply is ignored and reaches the same denial. Wire `type` strings
 * are duplicated because this extension cannot import sypi-subagents; they must
 * remain byte-identical. Filesystem access and timers are injected for tests.
 */
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { PermissionQuery } from "@synthryn/sypi-coding-agent";

/** Owner's decision on an escalated ask. */
export type PermDecision = "allow" | "deny";

// Wire `type` discriminants — shared by convention with sypi-subagents.
export const PERM_REQUEST = "sypi.perm.request";
export const PERM_REPLY = "sypi.perm.reply";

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
  const timer = setTimeout(() => cb(), ms);
  timer.unref?.();
  return () => {
    clearTimeout(timer);
  };
};

const defaultSchedulePoll = (cb: () => void, ms: number): (() => void) => {
  const timer = setInterval(() => cb(), ms);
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
 * A malformed reply file is ignored (polling continues); an unanswered ask
 * hits the deadline and resolves to `deny`.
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
