import { assistantUsageMessage } from "@synthryn/sypi-coding-agent/extension-api";
import { tokensTotal } from "./composition.ts";

// ── view (e): metered-spend sub-ledger (the inverse of OAuth-zeroing) ─────────

export interface MeteredRow {
  provider: string;
  model: string;
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cost: number;
}

export interface MeteredLedger {
  rows: MeteredRow[];
  /** Total real dollars spent on paid (non-subscription) turns. */
  total: number;
}

// ── view (f): provider/model routing ────────────────────────────────────────

/**
 * One live-session provider/model route. This is deliberately usage-only: it
 * contains no prompt, file, tool, project, or credential data.
 */
export interface RoutingRow {
  provider: string;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface RoutingLedger {
  rows: RoutingRow[];
  retries: RetryCounts;
}

export interface RetryCounts {
  scheduled: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export interface HistoryRow {
  day: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  retries: RetryCounts;
}

export interface HistoryLedger {
  rows: HistoryRow[];
}

function retryCounts(): RetryCounts {
  return { scheduled: 0, succeeded: 0, failed: 0, cancelled: 0 };
}

function timestampDay(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  return value.slice(0, 10);
}

/** Bounded daily timeline from T-008's content-free session ledger. */
export function tokenHistory(entries: readonly unknown[]): HistoryLedger {
  const byDay = new Map<string, HistoryRow>();
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const day = timestampDay(record["timestamp"]);
    if (day === undefined) continue;
    const row = byDay.get(day) ?? {
      day,
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      retries: retryCounts(),
    };
    if (record["type"] === "token_usage") {
      const input = record["input"];
      const output = record["output"];
      const cacheRead = record["cacheRead"];
      const cacheWrite = record["cacheWrite"];
      if (
        typeof input !== "number" ||
        typeof output !== "number" ||
        typeof cacheRead !== "number" ||
        typeof cacheWrite !== "number"
      )
        continue;
      row.requests += 1;
      row.input += input;
      row.output += output;
      row.cacheRead += cacheRead;
      row.cacheWrite += cacheWrite;
      byDay.set(day, row);
      continue;
    }
    if (record["type"] === "retry") {
      const outcome = record["outcome"];
      if (
        outcome === "scheduled" ||
        outcome === "succeeded" ||
        outcome === "failed" ||
        outcome === "cancelled"
      ) {
        row.retries[outcome] += 1;
        byDay.set(day, row);
      }
    }
  }
  return { rows: [...byDay.values()].toSorted((a, b) => a.day.localeCompare(b.day)) };
}

/**
 * Group provider-reported token components by the route that served them.
 * Unknown routes are excluded rather than attributed by guesswork. Automatic
 * retry events are not persisted, so this report never labels a request one.
 */
export function tokenRouting(entries: readonly unknown[]): RoutingLedger {
  const byRoute = new Map<string, RoutingRow>();
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    const provider = msg.record["provider"];
    const model = msg.record["model"];
    if (
      typeof provider !== "string" ||
      provider === "" ||
      typeof model !== "string" ||
      model === ""
    ) {
      continue;
    }
    const key = `${provider}\u0000${model}`;
    const row = byRoute.get(key) ?? {
      provider,
      model,
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };
    row.requests += 1;
    const usage = msg.usage;
    if (typeof usage["input"] === "number") row.input += usage["input"];
    if (typeof usage["output"] === "number") row.output += usage["output"];
    if (typeof usage["cacheRead"] === "number") row.cacheRead += usage["cacheRead"];
    if (typeof usage["cacheWrite"] === "number") row.cacheWrite += usage["cacheWrite"];
    byRoute.set(key, row);
  }
  const retries = retryCounts();
  for (const history of tokenHistory(entries).rows) {
    retries.scheduled += history.retries.scheduled;
    retries.succeeded += history.retries.succeeded;
    retries.failed += history.retries.failed;
    retries.cancelled += history.retries.cancelled;
  }
  return {
    rows: [...byRoute.values()].toSorted(
      (a, b) =>
        tokensTotal(b) + b.cacheWrite - (tokensTotal(a) + a.cacheWrite) ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model),
    ),
    retries,
  };
}

/**
 * Per-provider spend on turns that fell to a PAID provider — the inverse of
 * `sessionCost`'s OAuth-zeroing. Grouped by provider+model; subscription
 * turns are dropped. Sorted by cost desc.
 */
export function meteredSpend(
  entries: readonly unknown[],
  isOAuth: (provider: string, modelId: string) => boolean,
): MeteredLedger {
  const byKey = new Map<string, MeteredRow>();
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    const provider = msg.record["provider"];
    const model = msg.record["model"];
    if (typeof provider !== "string" || typeof model !== "string") continue;
    if (isOAuth(provider, model)) continue; // subscription — zeroed, not metered
    const key = `${provider}/${model}`;
    const row = byKey.get(key) ?? {
      provider,
      model,
      turns: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cost: 0,
    };
    const u = msg.usage;
    row.turns += 1;
    if (typeof u["input"] === "number") row.input += u["input"];
    if (typeof u["output"] === "number") row.output += u["output"];
    if (typeof u["cacheRead"] === "number") row.cacheRead += u["cacheRead"];
    const cost = u["cost"];
    if (typeof cost === "object" && cost !== null) {
      const total = (cost as Record<string, unknown>)["total"];
      if (typeof total === "number") row.cost += total;
    }
    byKey.set(key, row);
  }
  const rows = [...byKey.values()].toSorted(
    (a, b) => b.cost - a.cost || a.provider.localeCompare(b.provider),
  );
  return { rows, total: rows.reduce((acc, r) => acc + r.cost, 0) };
}

// ── formatting helpers (local; fmtTokens lives in usage.ts) ─────────────────

/** Dollar cost, or an em-dash when the rate is unknown. */
export function fmtCost(cost: number | undefined): string {
  if (cost === undefined) return "—";
  if (cost === 0) return "$0.00";
  return `$${cost.toFixed(cost < 1 ? 4 : 2)}`;
}

/** Human duration: "820ms" / "4.2s" / "2m05s". */
export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m${String(Math.floor(s % 60)).padStart(2, "0")}s`;
}

/** A `cells`-wide block bar (Block Elements range — passes the glyph gate). */
export function bar(part: number, whole: number, cells = 10): string {
  const filled = whole > 0 ? Math.max(0, Math.min(cells, Math.round((part / whole) * cells))) : 0;
  return "▓".repeat(filled) + "░".repeat(cells - filled);
}
