import type { OpenJournal } from "../storage/journal.ts";

/** A summary prepared before the threshold, covering the records `sources` (oldest first). */
export interface PreparedSummary {
  readonly sources: readonly string[];
  /** Digest of the covered records and the checkpoint they extend; a change in either makes it stale. */
  readonly digest: string;
  readonly text: string;
  readonly effectId: string;
  /** The submission whose journal holds the effect. */
  readonly submissionId: string;
}

interface Slot {
  readonly digest: string;
  /** Set once the preparation has started; a slot not started yet waits for its submission to end. */
  start: (() => void) | undefined;
  done?: Promise<void>;
  prepared?: PreparedSummary;
}

const slots = new WeakMap<OpenJournal, Map<string, Slot>>();
const slotsOf = (journal: OpenJournal): Map<string, Slot> => {
  const found = slots.get(journal);
  if (found !== undefined) return found;
  const made = new Map<string, Slot>();
  slots.set(journal, made);
  return made;
};

/**
 * Queues a summary to prepare off the request's path, one per session. Its model request is an effect
 * of the submission that queued it, and a submission cannot take another request cut or complete
 * while an effect is open, so it starts only after the request's last cut (`startPrepared`) and the
 * submission waits for it (`settlePrepared`). Returns
 * false when the same digest is already queued, pending or ready. A failed preparation leaves
 * nothing behind: the threshold then summarizes as it always did.
 */
export function beginPrepare(
  journal: OpenJournal,
  sessionId: string,
  digest: string,
  run: () => Promise<PreparedSummary | undefined>,
): boolean {
  const held = slotsOf(journal);
  const current = held.get(sessionId);
  if (current?.digest === digest) return false;
  // A queued or running slot is left alone; a later request near the threshold replaces it if stale.
  if (current !== undefined && current.prepared === undefined) return false;
  const slot: Slot = { digest, start: undefined };
  slot.start = () => {
    slot.start = undefined;
    const settle = async (): Promise<void> => {
      const prepared = await run().catch(() => undefined);
      if (held.get(sessionId) !== slot) return;
      if (prepared === undefined) held.delete(sessionId);
      else slot.prepared = prepared;
    };
    slot.done = settle();
  };
  held.set(sessionId, slot);
  return true;
}

/** Starts the queued preparation of `sessionId`, once the request it runs beside has its final cut. */
export function startPrepared(journal: OpenJournal, sessionId: string): void {
  slots.get(journal)?.get(sessionId)?.start?.();
}

/** Waits for a started preparation of `sessionId` to settle its effect; a submission cannot cut or complete before. */
export async function settlePrepared(journal: OpenJournal, sessionId: string): Promise<void> {
  await slots.get(journal)?.get(sessionId)?.done;
}

/**
 * The summary prepared for `sessionId`, handed out once. One still running is waited for: it is
 * already paid for, and a second summary request would repeat it. One not started is dropped.
 */
export async function claimPrepared(
  journal: OpenJournal,
  sessionId: string,
): Promise<PreparedSummary | undefined> {
  const held = slotsOf(journal);
  const slot = held.get(sessionId);
  if (slot === undefined) return undefined;
  await slot.done;
  if (held.get(sessionId) !== slot) return undefined;
  held.delete(sessionId);
  return slot.prepared;
}
