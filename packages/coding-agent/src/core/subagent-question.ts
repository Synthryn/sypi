/**
 * sypi-core/subagents/question — the CHILD side of ambiguity escalation
 * (ask-never-assume): a subagent routes a clarifying question up to its
 * parent instead of guessing. Up (child→parent) is a question line on the
 * child's stdout; down (parent→child) is the answer dropped as a
 * `<id>.json` file into the per-child reply dir — NOT stdin, since
 * `sypi --mode json -p` only builds the child's prompt after stdin EOF, so a
 * reply pipe would hang the child at startup.
 *
 * Fails closed: an unanswered or empty/cancelled question resolves
 * `resolved:false`, never a fabricated answer.
 */
import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  CHILD_MESSAGE,
  type ChildMessage,
  NOTE_FILE_PREFIX,
  parseMessageReply,
  parseParentNote,
} from "./subagent-channel.ts";

/** How long the child waits on an escalated question before failing closed —
 *  generous (a human must read and answer it), but still bounded. */
export const ASK_TIMEOUT_MS = 300_000;

/** How often the child re-checks the reply dir for its answer file. */
const DEFAULT_POLL_MS = 50;
const PING_MAX = 240;

/** The outcome of an escalated ask. `resolved:false` means fail-closed (timeout
 *  or empty/cancelled answer) — the caller must NOT treat `answer` as a decision. */
export interface AskResult {
  resolved: boolean;
  answer: string;
}

export interface QuestionChannel {
  /** Escalate a clarifying question up to the parent; resolves to the owner's
   *  answer, or `resolved:false` on timeout / empty answer (fail closed). */
  ask: (text: string, signal?: AbortSignal) => Promise<AskResult>;
  /** Send one compact non-blocking progress ping to the parent. Returns false
   *  for an empty message. Pings carry status only, never a reasoning trace. */
  ping?: (text: string) => boolean;
  /** Consume any pending unsolicited parent→child notes (op:send), oldest
   *  first. Only `note-*.json` files are touched, so the ask flow's
   *  `<askId>.json` replies compose over the same dir. Optional for test fakes. */
  drain?: () => string[];
}

export interface QuestionChannelDeps {
  /** Directory the parent drops `<id>.json` reply files into (parent→child). */
  replyDir: string;
  /** Emit a question line (child→parent); wraps `process.stdout.write`. */
  write: (line: string) => void;
  /** Bounded wait before failing closed (unresolved). */
  timeoutMs: number;
  /** Poll cadence; defaults to a small fixed interval. */
  pollMs?: number;
  /** Read (and consume) this id's reply file, or `undefined` when absent.
   *  Injected for tests; production reads `<replyDir>/<id>.json` off disk. */
  readReply?: (id: string) => string | undefined;
  /** Schedule the one-shot deadline, returning its cancel fn. Injected for tests. */
  scheduleDeadline?: (cb: () => void, ms: number) => () => void;
  /** Schedule the repeating poll, returning its cancel fn. Injected for tests. */
  schedulePoll?: (cb: () => void, ms: number) => () => void;
  /** Correlation-id generator. Injected for deterministic tests. */
  nextId?: () => string;
  /** Consume pending parent notes. Injected for tests; production reads
   *  `note-*.json` files off the reply dir (`makeDrainNotes`). */
  drainNotes?: () => string[];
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

/** Numeric ordering key of a `note-<seq>.json` filename (unparseable → last). */
function noteSeq(name: string): number {
  const seq = Number.parseInt(name.slice(NOTE_FILE_PREFIX.length), 10);
  return Number.isFinite(seq) ? seq : Number.MAX_SAFE_INTEGER;
}

/** Consume the pending `note-*.json` files in the reply dir, oldest first.
 *  Every touched file is removed — a malformed one is dropped, not rescanned. */
function makeDrainNotes(replyDir: string): () => string[] {
  return () => {
    let names: string[];
    try {
      names = readdirSync(replyDir);
    } catch {
      return []; // dir gone (parent cleaned up) — nothing pending
    }
    const texts: string[] = [];
    const noteFiles = names
      .filter((name) => name.startsWith(NOTE_FILE_PREFIX) && name.endsWith(".json"))
      .toSorted((a, b) => noteSeq(a) - noteSeq(b));
    for (const name of noteFiles) {
      const path = join(replyDir, name);
      let contents: string | undefined;
      try {
        contents = readFileSync(path, "utf8");
      } catch {
        contents = undefined;
      }
      try {
        unlinkSync(path);
      } catch {
        // Already consumed elsewhere / dir being torn down — nothing owed.
      }
      if (contents === undefined) continue;
      const note = parseParentNote(contents);
      if (note !== undefined) texts.push(note.text);
    }
    return texts;
  };
}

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

/** A per-child question channel over an injected reply dir. Each `ask` writes
 *  a question line and polls for its answer, failing closed on an empty
 *  answer or a deadline miss. */
export function createQuestionChannel(deps: QuestionChannelDeps): QuestionChannel {
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const readReply = deps.readReply ?? makeReadReply(deps.replyDir);
  const scheduleDeadline = deps.scheduleDeadline ?? defaultScheduleDeadline;
  const schedulePoll = deps.schedulePoll ?? defaultSchedulePoll;
  let counter = 0;
  const nextId = deps.nextId ?? ((): string => `ask-${(counter += 1)}`);
  const drain = deps.drainNotes ?? makeDrainNotes(deps.replyDir);

  return {
    drain,
    ping: (text: string): boolean => {
      const trimmed = text.trim();
      if (trimmed === "") return false;
      const compact = trimmed.length > PING_MAX ? `${trimmed.slice(0, PING_MAX - 1)}…` : trimmed;
      const line: ChildMessage = {
        type: CHILD_MESSAGE,
        id: nextId(),
        kind: "progress",
        text: compact,
      };
      deps.write(`${JSON.stringify(line)}\n`);
      return true;
    },
    ask: (text: string, signal?: AbortSignal): Promise<AskResult> => {
      const id = nextId();
      const line: ChildMessage = { type: CHILD_MESSAGE, id, kind: "question", text };
      deps.write(`${JSON.stringify(line)}\n`);
      return new Promise<AskResult>((resolve, reject) => {
        let settled = false;
        let cancelPoll: (() => void) | undefined;
        let cancelDeadline: (() => void) | undefined;
        const abort = (): void => {
          if (settled) return;
          settled = true;
          cancelPoll?.();
          cancelDeadline?.();
          reject(new Error("Operation aborted"));
        };
        const settle = (result: AskResult): void => {
          if (settled) return;
          settled = true;
          cancelPoll?.();
          cancelDeadline?.();
          signal?.removeEventListener("abort", abort);
          resolve(result);
        };
        const check = (): void => {
          const contents = readReply(id);
          if (contents === undefined) return;
          const reply = parseMessageReply(contents);
          if (reply === undefined || reply.id !== id) return; // malformed / stale — keep waiting
          // An empty (or whitespace-only) answer is the parent failing closed —
          // no live UI, or the owner cancelled the prompt. Never a decision the
          // child may act on, so it too surfaces as unresolved.
          const answer = reply.answer.trim();
          settle(answer === "" ? { resolved: false, answer: "" } : { resolved: true, answer });
        };
        cancelPoll = schedulePoll(check, pollMs);
        cancelDeadline = scheduleDeadline(
          () => settle({ resolved: false, answer: "" }),
          deps.timeoutMs,
        );
        if (signal?.aborted === true) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    },
  };
}

/** The live ask channel, present only inside a subagent child whose parent
 *  set up a reply dir. Undefined otherwise, so `op:ask` fails closed. */
export function autoQuestionChannel(
  env: NodeJS.ProcessEnv = process.env,
): QuestionChannel | undefined {
  if (env["SYPI_SUBAGENT_CHANNEL"] !== "1") return undefined;
  const replyDir = env["SYPI_SUBAGENT_REPLY_DIR"];
  if (replyDir === undefined || replyDir === "") return undefined;
  return createQuestionChannel({
    replyDir,
    write: (line) => {
      process.stdout.write(line);
    },
    timeoutMs: ASK_TIMEOUT_MS,
  });
}
