/** How long to wait before the first read again for an approval still undescribed, and the longest wait between reads. */
export interface DescribeBackoff {
  readonly firstMs: number;
  readonly maxMs: number;
}

const BACKOFF: DescribeBackoff = { firstMs: 250, maxMs: 8_000 };

export interface ApprovalDescriber {
  /** Waiting approvals read at least once: shown even before their details arrive, so a bare card can still be answered. */
  readonly asked: ReadonlySet<string>;
  /** The approvals the runtime says are waiting now, and whether this read described each. */
  see(
    waiting: readonly { readonly approvalId: string }[],
    described: (id: string) => boolean,
  ): void;
  stop(): void;
}

/**
 * Reads the workspace again for each waiting approval the last read left undescribed: at once the
 * first time, then with a doubling wait up to `maxMs`, until a read describes it or it stops waiting.
 * A read that fails or races ahead of the runtime's listing does not end the retries.
 */
export function approvalDescriber(
  resync: () => Promise<void>,
  backoff: DescribeBackoff = BACKOFF,
): ApprovalDescriber {
  const asked = new Set<string>();
  const tries = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let undescribed = new Set<string>();
  let stopped = false;
  // A failed read is answered by the next scheduled one, so its error is not surfaced here.
  const read = (): Promise<void> => resync().catch(() => undefined);
  const forget = (id: string): void => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    tries.delete(id);
  };
  const schedule = (id: string): void => {
    if (stopped || timers.has(id)) return;
    const attempt = tries.get(id) ?? 0;
    tries.set(id, attempt + 1);
    const wait = Math.min(backoff.firstMs * 2 ** attempt, backoff.maxMs);
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        // Decided after the read settles, from what the latest read saw: a failed read schedules again.
        void (async () => {
          await read();
          if (undescribed.has(id)) schedule(id);
        })();
      }, wait),
    );
  };
  return {
    asked,
    see(waiting, described) {
      const next = new Set<string>();
      for (const { approvalId } of waiting) if (!described(approvalId)) next.add(approvalId);
      for (const id of undescribed) if (!next.has(id)) forget(id);
      const present = new Set(waiting.map((w) => w.approvalId));
      for (const id of asked) if (!present.has(id)) asked.delete(id);
      undescribed = next;
      for (const id of next) {
        if (!asked.has(id)) {
          asked.add(id);
          void read();
        }
        schedule(id);
      }
    },
    stop() {
      stopped = true;
      for (const id of timers.keys()) forget(id);
    },
  };
}
