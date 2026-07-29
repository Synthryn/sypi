/**
 * Identity-drift comparison. Pure: every input is supplied, nothing is read
 * here, so the whole decision table is testable without a client installed.
 *
 * Two sources answer "what does the real first-party client send". The client
 * installed on this machine is authoritative when it can be read. Where no
 * client can be read — a closed-source one, or simply a machine without it —
 * a recorded observation stands in, and only while it is both verified and
 * young enough to still be believable.
 */

/** Days a verified observation is trusted before it must be re-confirmed. */
export const SAMPLE_MAX_AGE_DAYS = 90;
const DAY_MS = 86_400_000;

export type IdentityStatus = "match" | "drift" | "stale" | "unchecked";

export interface RecordedSample {
  /** The value the real client was observed sending. */
  readonly value: string;
  /** Where the observation came from, in a reader's words. */
  readonly observedFrom: string;
  /** ISO date of the observation. */
  readonly observedAt: string;
  /**
   * True only when someone confirmed this value against the real client. False
   * still pins the literal against an unreviewed edit; it just never certifies
   * that the literal is the right one.
   */
  readonly verified: boolean;
}

export interface IdentityFieldInput {
  readonly identity: string;
  readonly provider: string;
  /** Which part of the presented identity this is: user-agent, client-id, ... */
  readonly field: string;
  /** What this project puts on the wire today. */
  readonly presented: string;
  /** What the client installed on this machine says, when it could be read. */
  readonly installed: string | undefined;
  readonly sample: RecordedSample | undefined;
  /** Why no installed client could be read. Shown when nothing else answers. */
  readonly noClientReason: string | undefined;
}

export interface IdentityRow extends IdentityFieldInput {
  readonly status: IdentityStatus;
  /** What was compared against what, or why nothing could be. */
  readonly detail: string;
  /** Which source decided the status. */
  readonly source: "installed-client" | "recorded" | "none";
}

function ageDays(observedAt: string, now: number): number | undefined {
  const parsed = Date.parse(observedAt);
  return Number.isNaN(parsed) ? undefined : Math.floor((now - parsed) / DAY_MS);
}

export function checkField(
  input: IdentityFieldInput,
  now: number = Date.now(),
  maxAgeDays: number = SAMPLE_MAX_AGE_DAYS,
): IdentityRow {
  if (input.installed !== undefined) {
    const match = input.presented === input.installed;
    return {
      ...input,
      source: "installed-client",
      status: match ? "match" : "drift",
      detail: match
        ? `matches the installed client (${input.installed})`
        : `presents ${input.presented}, installed client is ${input.installed}`,
    };
  }

  const sample = input.sample;
  if (sample === undefined) {
    return {
      ...input,
      source: "none",
      status: "unchecked",
      detail: input.noClientReason ?? "no installed client and no recorded observation",
    };
  }

  // An unverified record still pins the literal. It cannot say the value is
  // right, but it can say the value moved, which is the edit these literals are
  // supposed to never receive.
  if (!sample.verified) {
    return input.presented === sample.value
      ? {
          ...input,
          source: "none",
          status: "unchecked",
          detail: `pinned but never confirmed against the real client (${sample.observedFrom})`,
        }
      : {
          ...input,
          source: "recorded",
          status: "drift",
          detail: `presents ${input.presented}, pinned ${sample.observedAt} as ${sample.value} - the pin was never confirmed against the real client, so re-derive it rather than re-pinning`,
        };
  }

  if (input.presented !== sample.value) {
    return {
      ...input,
      source: "recorded",
      status: "drift",
      detail: `presents ${input.presented}, recorded ${sample.observedAt} as ${sample.value}`,
    };
  }

  const age = ageDays(sample.observedAt, now);
  if (age === undefined) {
    return {
      ...input,
      source: "recorded",
      status: "unchecked",
      detail: `recorded observation has an unreadable date (${sample.observedAt})`,
    };
  }
  if (age > maxAgeDays) {
    return {
      ...input,
      source: "recorded",
      status: "stale",
      detail: `last confirmed ${age}d ago against ${sample.observedFrom} - re-confirm it`,
    };
  }
  return {
    ...input,
    source: "recorded",
    status: "match",
    detail: `matches the observation recorded ${age}d ago (${sample.observedFrom})`,
  };
}

export interface IdentityReport {
  readonly rows: readonly IdentityRow[];
  readonly counts: Readonly<Record<IdentityStatus, number>>;
  /** Drift is the only status that fails a run; the rest are reported. */
  readonly hasDrift: boolean;
}

export function checkFields(
  inputs: readonly IdentityFieldInput[],
  now: number = Date.now(),
  maxAgeDays: number = SAMPLE_MAX_AGE_DAYS,
): IdentityReport {
  const rows = inputs.map((input) => checkField(input, now, maxAgeDays));
  const counts: Record<IdentityStatus, number> = { match: 0, drift: 0, stale: 0, unchecked: 0 };
  for (const row of rows) counts[row.status] += 1;
  return { rows, counts, hasDrift: counts.drift > 0 };
}

/** One line per row, in the wording the CLI prints. */
export function formatRow(row: IdentityRow): string {
  return `  [${row.status}] ${row.identity}/${row.field} - ${row.detail}`;
}

/** The rollup line, so a clean run still says what it covered. */
export function formatSummary(report: IdentityReport): string {
  const { match, drift, stale, unchecked } = report.counts;
  return `${report.rows.length} identity field(s): ${match} match, ${drift} drift, ${stale} stale, ${unchecked} unchecked`;
}
