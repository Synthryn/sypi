import type {
  Receipt,
  ReceiptCall,
  SavedRequest,
} from "../../../../../apps/sypi/src/runtime/saved-requests.ts";
import type {
  StatsSession,
  StatsSource,
} from "../../../../../apps/sypi/src/runtime/stats-source.ts";
import {
  createStatsBook,
  type LedgerStorage,
  type StatsBook,
} from "../../../../../apps/sypi/src/features/ledger/book.ts";

export const memoryStorage = (
  initial?: string,
): LedgerStorage & { text: string | undefined; aside: string | undefined } => {
  const held = { text: initial, aside: undefined as string | undefined };
  return {
    get text() {
      return held.text;
    },
    get aside() {
      return held.aside;
    },
    read: () => held.text,
    setAside() {
      held.aside = held.text;
    },
    write(text) {
      held.text = text;
    },
  };
};

export const newBook = (): StatsBook => createStatsBook(memoryStorage(), 1_000_000);

export const callOf = (
  provider: string,
  counts: Readonly<Record<string, number>>,
  costUsd: number | null = null,
  finishedAt: number | null = null,
): ReceiptCall => ({
  effectId: "effect",
  provider,
  request: 1,
  outcome: "completed",
  status: "available",
  sequence: null,
  costUsd,
  finishedAt,
  startedAt: null,
  firstTokenAt: null,
  counts: Object.entries(counts).map(([field, value]) => ({ field, value })),
  reviewer: undefined,
});

export const session = (id: string, sequence: string): StatsSession => ({
  id,
  sequence,
  identity: { runtimeId: "r", historyId: "h", sessionId: id },
});

/** Saved requests per session, newest first, served `pageSize` at a time. */
export class FakeSource implements StatsSource {
  readonly receipts = new Map<string, readonly ReceiptCall[]>();
  readonly requestsOf = new Map<string, SavedRequest[]>();
  readonly sessionList: StatsSession[] = [];
  activeId: string | undefined;
  /** Receipt reads, by submission id. */
  readonly reads: string[] = [];
  pageSize = 2;

  add(owner: StatsSession, sequence: number, calls: readonly ReceiptCall[], state = "completed") {
    if (!this.sessionList.some((entry) => entry.id === owner.id)) this.sessionList.push(owner);
    const id = `${owner.id}-${sequence}`;
    const list = this.requestsOf.get(owner.id) ?? [];
    list.push({
      submissionId: id,
      sequence: String(sequence),
      state: state as SavedRequest["state"],
    });
    list.sort((a, b) => Number(b.sequence) - Number(a.sequence));
    this.requestsOf.set(owner.id, list);
    this.receipts.set(id, calls);
  }

  active(): StatsSession | undefined {
    return this.sessionList.find((entry) => entry.id === this.activeId);
  }

  sessions(): Promise<{ sessions: readonly StatsSession[]; cursor: undefined }> {
    return Promise.resolve({ sessions: this.sessionList, cursor: undefined });
  }

  requests(owner: StatsSession, cursor?: string) {
    const all = this.requestsOf.get(owner.id) ?? [];
    const at = cursor === undefined ? 0 : Number(cursor);
    const next = at + this.pageSize;
    return Promise.resolve({
      requests: all.slice(at, next),
      cursor: next < all.length ? String(next) : undefined,
    });
  }

  receipt(_owner: StatsSession, submissionId: string): Promise<Receipt> {
    this.reads.push(submissionId);
    return Promise.resolve({ status: "available", calls: this.receipts.get(submissionId) ?? [] });
  }
}
