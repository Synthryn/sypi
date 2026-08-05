/** Storage-neutral usage snapshots for extension surfaces. */

export interface UsageWindowSnapshot {
  readonly kind: "window";
  readonly name: string;
  readonly utilization: number;
  readonly peakUtilization: number;
  readonly rollovers: number;
  readonly resetsAt?: number;
  readonly stale: boolean;
  readonly expired: boolean;
}

export interface UsageLimitSnapshot {
  readonly kind: "limit";
  readonly name: string;
  readonly limit?: number;
  readonly remaining?: number;
  readonly remainingFraction?: number;
  readonly status?: string;
  readonly resetsAt?: number;
  readonly stale: boolean;
  readonly expired: boolean;
}

export type UsageSnapshotItem = UsageWindowSnapshot | UsageLimitSnapshot;

export interface UsageProviderSnapshot {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly observedAt: number;
  readonly blockedUntil?: number;
  readonly items: readonly UsageSnapshotItem[];
}

/** Storage-neutral usage data for footer and board consumers. */
export interface UsageSnapshot {
  readonly providers: readonly UsageProviderSnapshot[];
  readonly warnAt: number;
  readonly criticalAt: number;
  readonly freshnessMs: number;
  /** Set when the ledger could not be read (corrupt/unreadable), distinguishing
   *  that case from a genuinely empty `providers` list. */
  readonly warning?: string;
}

export interface UsageSnapshotOptions {
  readonly refresh?: boolean;
}

export type UsageSnapshotReader = (options?: UsageSnapshotOptions) => Promise<UsageSnapshot>;

/** Durable ledger input. It owns storage, profile thresholds, and stale-state calculation. */
export interface UsageSnapshotLedger {
  readSnapshot(): Promise<UsageSnapshot>;
}

/** Optional provider input. It owns credentials and any network request. */
export interface UsageSnapshotProvider {
  refresh(): Promise<void>;
}

export interface UsageSnapshotServiceOptions {
  readonly ledger?: UsageSnapshotLedger;
  readonly providers?: readonly UsageSnapshotProvider[];
}

const EMPTY_SNAPSHOT: UsageSnapshot = {
  providers: [],
  warnAt: 75,
  criticalAt: 90,
  freshnessMs: 600_000,
};

/**
 * Build a host-owned reader without coupling extensions to provider credentials
 * or ledger storage. Refresh is opt-in; ordinary reads never initiate network work.
 */
export function createUsageSnapshotReader(
  options: UsageSnapshotServiceOptions = {},
): UsageSnapshotReader {
  const providers = options.providers ?? [];
  return async (readOptions = {}) => {
    if (readOptions.refresh === true) {
      for (const provider of providers) await provider.refresh();
    }
    return options.ledger === undefined ? EMPTY_SNAPSHOT : options.ledger.readSnapshot();
  };
}
