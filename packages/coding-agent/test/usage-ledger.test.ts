import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setActiveProfile, writeProfile } from "../../../core/profile.ts";
import { resetStateCache } from "../../../core/state.ts";
import {
  DEFAULT_LEDGER_CONFIG,
  foldWindow,
  ledgerProviders,
  ledgerSnapshot,
  parseRateLimitHeaders,
  parseResetHeader,
  parseRetryAfter,
  plausibleReset,
  readLedger,
  readLedgerConfig,
  recordRateLimits,
  recordWindows,
  resolveLedgerConfig,
  windowStatus,
  type LedgerConfig,
  type WindowRecord,
} from "../../../core/usage-ledger.ts";

/** Fixed epoch for every test — nothing here may consult the host clock. */
const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
const THRESHOLDS = { warn: 75, critical: 90 };

let previousHome: string | undefined;
beforeEach(() => {
  previousHome = process.env["SYPI_CODING_AGENT_DIR"];
  process.env["SYPI_CODING_AGENT_DIR"] = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
  resetStateCache();
});
afterEach(() => {
  if (previousHome === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = previousHome;
  resetStateCache();
});

function seed(utilization: number, resetsAt: number | undefined, at: number): WindowRecord {
  const folded = foldWindow(
    undefined,
    resetsAt === undefined
      ? { utilization }
      : {
          utilization,
          resetsAt,
        },
    at,
  );
  if (folded === undefined) throw new Error("seed observation was rejected");
  return folded;
}

describe("core/usage-ledger foldWindow", () => {
  it("seeds a first observation with a zero rollover count", () => {
    const record = seed(42, T0 + 5 * HOUR, T0);
    expect(record).toEqual({
      utilization: 42,
      peakUtilization: 42,
      resetsAt: T0 + 5 * HOUR,
      observedAt: T0,
      rollovers: 0,
    });
  });

  it("tracks the generation peak across a dip that is not a reset", () => {
    const first = seed(60, T0 + 5 * HOUR, T0);
    const next = foldWindow(first, { utilization: 55, resetsAt: T0 + 5 * HOUR }, T0 + HOUR);
    expect(next?.utilization).toBe(55);
    expect(next?.peakUtilization).toBe(60);
    expect(next?.rollovers).toBe(0);
  });

  it("rolls over once the recorded reset time has passed", () => {
    const first = seed(95, T0 + HOUR, T0);
    const next = foldWindow(first, { utilization: 3, resetsAt: T0 + 6 * HOUR }, T0 + HOUR + 1);
    expect(next?.rollovers).toBe(1);
    expect(next?.peakUtilization).toBe(3); // peak belongs to the new generation
    expect(next?.resetsAt).toBe(T0 + 6 * HOUR);
  });

  it("rolls over when the reported reset jumps forward past the jitter band", () => {
    const first = seed(80, T0 + 5 * HOUR, T0);
    const next = foldWindow(first, { utilization: 12, resetsAt: T0 + 10 * HOUR }, T0 + HOUR);
    expect(next?.rollovers).toBe(1);
  });

  it("treats a sub-minute reset nudge as jitter, not a new window", () => {
    const first = seed(80, T0 + 5 * HOUR, T0);
    const next = foldWindow(first, { utilization: 81, resetsAt: T0 + 5 * HOUR + 30_000 }, T0 + 60);
    expect(next?.rollovers).toBe(0);
    expect(next?.peakUtilization).toBe(81);
  });

  it("infers a rollover from a utilization drop when no reset is reported", () => {
    const first = seed(70, undefined, T0);
    const small = foldWindow(first, { utilization: 65 }, T0 + HOUR);
    expect(small?.rollovers).toBe(0); // within the noise band

    const large = foldWindow(first, { utilization: 4 }, T0 + HOUR);
    expect(large?.rollovers).toBe(1);
    expect(large?.peakUtilization).toBe(4);
  });

  it("keeps the last known reset when a later reading omits it", () => {
    const first = seed(50, T0 + 5 * HOUR, T0);
    const next = foldWindow(first, { utilization: 52 }, T0 + HOUR);
    expect(next?.resetsAt).toBe(T0 + 5 * HOUR);
  });

  it("returns the previous record unchanged for an unusable utilization", () => {
    const first = seed(50, T0 + 5 * HOUR, T0);
    expect(foldWindow(first, { utilization: Number.NaN }, T0 + HOUR)).toBe(first);
    expect(foldWindow(first, { utilization: -1 }, T0 + HOUR)).toBe(first);
    expect(foldWindow(undefined, { utilization: Number.POSITIVE_INFINITY }, T0)).toBeUndefined();
  });

  it("drops an implausibly distant reset but keeps the utilization", () => {
    const record = seed(30, T0 + 400 * 24 * HOUR, T0);
    expect(record.resetsAt).toBeUndefined();
    expect(record.utilization).toBe(30);
    expect(plausibleReset(T0 + 400 * 24 * HOUR, T0)).toBeUndefined();
    expect(plausibleReset(T0 + 5 * HOUR, T0)).toBe(T0 + 5 * HOUR);
    expect(plausibleReset(Number.NaN, T0)).toBeUndefined();
  });

  it("derives rollover purely from the injected clock", () => {
    const first = seed(90, T0 + HOUR, T0);
    // Identical observation, two different injected clocks, opposite outcomes —
    // proof the fold never consults the host clock.
    expect(foldWindow(first, { utilization: 5 }, T0 + HOUR - 1)?.rollovers).toBe(0);
    expect(foldWindow(first, { utilization: 5 }, T0 + HOUR + 1)?.rollovers).toBe(1);
  });
});

describe("core/usage-ledger windowStatus", () => {
  it("maps utilization onto the configured threshold levels", () => {
    const at = (utilization: number) =>
      windowStatus("anthropic", "fiveHour", seed(utilization, undefined, T0), T0, THRESHOLDS, HOUR)
        .level;
    expect(at(10)).toBe("ok");
    expect(at(74.9)).toBe("ok");
    expect(at(75)).toBe("warn");
    expect(at(89.9)).toBe("warn");
    expect(at(90)).toBe("critical");
  });

  it("reports a passed reset as expired and no longer constraining", () => {
    const record = seed(98, T0 + HOUR, T0);
    const status = windowStatus("anthropic", "fiveHour", record, T0 + 2 * HOUR, THRESHOLDS, HOUR);
    expect(status.expired).toBe(true);
    expect(status.level).toBe("ok");
    expect(status.resetsInMs).toBe(0); // floored, never negative
  });

  it("flags an observation older than the freshness budget", () => {
    const record = seed(50, T0 + 5 * HOUR, T0);
    expect(windowStatus("a", "w", record, T0 + HOUR - 1, THRESHOLDS, HOUR).stale).toBe(false);
    expect(windowStatus("a", "w", record, T0 + HOUR + 1, THRESHOLDS, HOUR).stale).toBe(true);
  });

  it("counts down to the reset from the injected clock", () => {
    const record = seed(50, T0 + 5 * HOUR, T0);
    const status = windowStatus("a", "w", record, T0 + HOUR, THRESHOLDS, HOUR);
    expect(status.resetsInMs).toBe(4 * HOUR);
    expect(status.resetsAt).toBe(T0 + 5 * HOUR);
  });
});

describe("core/usage-ledger rate-limit headers", () => {
  it("parses buckets from a Headers object, including multi-word scopes", () => {
    const headers = new Headers({
      "anthropic-ratelimit-requests-limit": "1000",
      "anthropic-ratelimit-requests-remaining": "742",
      "anthropic-ratelimit-input-tokens-limit": "80000",
      "anthropic-ratelimit-input-tokens-remaining": "12000",
      "anthropic-ratelimit-unified-status": "allowed",
      "anthropic-ratelimit-unified-reset": new Date(T0 + 2 * HOUR).toISOString(),
    });
    const parsed = parseRateLimitHeaders(headers, T0);
    expect(parsed.limits["requests"]).toMatchObject({ limit: 1000, remaining: 742 });
    expect(parsed.limits["input-tokens"]).toMatchObject({ limit: 80000, remaining: 12000 });
    expect(parsed.limits["unified"]).toMatchObject({
      status: "allowed",
      resetsAt: T0 + 2 * HOUR,
    });
    expect(parsed.blockedUntil).toBeUndefined();
  });

  it("accepts a plain header record and is case-insensitive", () => {
    const parsed = parseRateLimitHeaders(
      { "Anthropic-RateLimit-Requests-Remaining": "5", "X-Other": undefined },
      T0,
    );
    expect(parsed.limits["requests"]?.remaining).toBe(5);
  });

  it("reads retry-after as seconds or as an HTTP date", () => {
    expect(parseRateLimitHeaders({ "retry-after": "30" }, T0).blockedUntil).toBe(T0 + 30_000);
    const asDate = new Date(T0 + 90_000).toUTCString();
    expect(parseRateLimitHeaders({ "retry-after": asDate }, T0).blockedUntil).toBe(T0 + 90_000);
    expect(parseRetryAfter("-5", T0)).toBe(T0); // never a negative back-off
    expect(parseRetryAfter("soon", T0)).toBeUndefined();
  });

  it("reads a reset as ISO, epoch seconds, or a delay in seconds", () => {
    expect(parseResetHeader(new Date(T0 + HOUR).toISOString(), T0)).toBe(T0 + HOUR);
    expect(parseResetHeader(String((T0 + HOUR) / 1000), T0)).toBe(T0 + HOUR);
    expect(parseResetHeader("120", T0)).toBe(T0 + 120_000);
    expect(parseResetHeader("later", T0)).toBeUndefined();
  });

  it("ignores headers whose suffix is not a known bucket field", () => {
    const parsed = parseRateLimitHeaders(
      { "anthropic-ratelimit-unified-fallback-percentage": "20", "content-type": "text/plain" },
      T0,
    );
    expect(Object.keys(parsed.limits)).toEqual([]);
  });
});

describe("core/usage-ledger persistence", () => {
  it("survives a process restart and keeps accumulating rollovers", () => {
    recordWindows("anthropic", { fiveHour: { utilization: 88, resetsAt: T0 + HOUR } }, T0);
    resetStateCache(); // simulate a fresh process reading the same file

    const reread = readLedger();
    expect(reread.providers["anthropic"]?.windows["fiveHour"]?.utilization).toBe(88);

    recordWindows(
      "anthropic",
      { fiveHour: { utilization: 6, resetsAt: T0 + 6 * HOUR } },
      T0 + 2 * HOUR,
    );
    resetStateCache();

    const after = readLedger().providers["anthropic"]?.windows["fiveHour"];
    expect(after?.rollovers).toBe(1);
    expect(after?.peakUtilization).toBe(6);
    expect(ledgerProviders()).toEqual(["anthropic"]);
  });

  it("keeps windows and limits for different providers apart", () => {
    recordWindows("anthropic", { fiveHour: { utilization: 20 } }, T0);
    recordWindows("openai", { weekly: { utilization: 70 } }, T0);
    const ledger = readLedger();
    expect(Object.keys(ledger.providers["anthropic"]?.windows ?? {})).toEqual(["fiveHour"]);
    expect(Object.keys(ledger.providers["openai"]?.windows ?? {})).toEqual(["weekly"]);
  });

  it("stores rate-limit buckets without disturbing recorded windows", () => {
    recordWindows("anthropic", { fiveHour: { utilization: 40, resetsAt: T0 + 5 * HOUR } }, T0);
    recordRateLimits(
      "anthropic",
      { "anthropic-ratelimit-requests-remaining": "3", "retry-after": "60" },
      T0,
    );
    const record = readLedger().providers["anthropic"];
    expect(record?.windows["fiveHour"]?.utilization).toBe(40);
    expect(record?.limits["requests"]?.remaining).toBe(3);
    expect(record?.blockedUntil).toBe(T0 + 60_000);
  });

  it("drops an expired back-off rather than carrying it forward", () => {
    recordRateLimits("anthropic", { "retry-after": "60" }, T0);
    recordRateLimits("anthropic", { "anthropic-ratelimit-requests-remaining": "9" }, T0 + 2 * HOUR);
    expect(readLedger().providers["anthropic"]?.blockedUntil).toBeUndefined();
  });

  it("writes nothing when a response carries no rate-limit signal", () => {
    recordRateLimits("anthropic", { "content-type": "application/json" }, T0);
    expect(readLedger().providers["anthropic"]).toBeUndefined();
  });

  it("reads a ledger written by an unknown version as empty", () => {
    recordWindows("anthropic", { fiveHour: { utilization: 40 } }, T0);
    resetStateCache();
    const path = join(process.env["SYPI_CODING_AGENT_DIR"] ?? "", "usage-ledger.json");
    writeFileSync(path, JSON.stringify({ version: 99, providers: { anthropic: {} } }));
    expect(readLedger().providers).toEqual({});
  });
});

describe("core/usage-ledger snapshot", () => {
  const config: LedgerConfig = { ...DEFAULT_LEDGER_CONFIG, freshnessMs: HOUR };

  it("returns an empty snapshot for a provider it has never seen", () => {
    const snapshot = ledgerSnapshot("anthropic", T0, { config });
    expect(snapshot).toEqual({ provider: "anthropic", windows: [], limits: [], blocked: false });
  });

  it("picks the worst live window as the peak", () => {
    recordWindows(
      "anthropic",
      {
        fiveHour: { utilization: 30, resetsAt: T0 + 4 * HOUR },
        sevenDay: { utilization: 92, resetsAt: T0 + 100 * HOUR },
      },
      T0,
    );
    const snapshot = ledgerSnapshot("anthropic", T0, { config });
    expect(snapshot.peak?.window).toBe("sevenDay");
    expect(snapshot.peak?.level).toBe("critical");
    expect(snapshot.windows).toHaveLength(2);
  });

  it("skips an expired window when choosing the peak", () => {
    recordWindows(
      "anthropic",
      {
        fiveHour: { utilization: 99, resetsAt: T0 + HOUR },
        sevenDay: { utilization: 40, resetsAt: T0 + 100 * HOUR },
      },
      T0,
    );
    const snapshot = ledgerSnapshot("anthropic", T0 + 2 * HOUR, { config });
    expect(snapshot.peak?.window).toBe("sevenDay");
  });

  it("reports only the windows the config selects", () => {
    recordWindows(
      "anthropic",
      { fiveHour: { utilization: 30 }, sevenDay: { utilization: 50 } },
      T0,
    );
    const snapshot = ledgerSnapshot("anthropic", T0, {
      config: { ...config, windows: ["sevenDay"] },
    });
    expect(snapshot.windows.map((w) => w.window)).toEqual(["sevenDay"]);
  });

  it("reports a back-off as blocked only until it lapses", () => {
    recordRateLimits("anthropic", { "retry-after": "600" }, T0);
    expect(ledgerSnapshot("anthropic", T0 + 60_000, { config }).blocked).toBe(true);
    expect(ledgerSnapshot("anthropic", T0 + 2 * HOUR, { config }).blocked).toBe(false);
  });

  it("derives a remaining fraction when both limit and remaining are known", () => {
    recordRateLimits(
      "anthropic",
      {
        "anthropic-ratelimit-requests-limit": "1000",
        "anthropic-ratelimit-requests-remaining": "250",
        "anthropic-ratelimit-unified-status": "allowed",
      },
      T0,
    );
    const limits = ledgerSnapshot("anthropic", T0, { config }).limits;
    expect(limits.find((l) => l.scope === "requests")?.remainingFraction).toBe(0.25);
    expect(limits.find((l) => l.scope === "unified")?.remainingFraction).toBeUndefined();
  });

  it("reads the ledger once when handed a pre-read snapshot source", () => {
    recordWindows("anthropic", { fiveHour: { utilization: 30 } }, T0);
    const ledger = readLedger();
    expect(ledgerSnapshot("anthropic", T0, { config, ledger }).windows).toHaveLength(1);
    expect(ledgerSnapshot("openai", T0, { config, ledger }).windows).toHaveLength(0);
  });
});

describe("core/usage-ledger config", () => {
  it("falls back to defaults for a missing or malformed block", () => {
    expect(resolveLedgerConfig(undefined)).toEqual(DEFAULT_LEDGER_CONFIG);
    expect(resolveLedgerConfig("nope")).toEqual(DEFAULT_LEDGER_CONFIG);
    expect(resolveLedgerConfig(null)).toEqual(DEFAULT_LEDGER_CONFIG);
  });

  it("takes each key independently so one bad value keeps the rest", () => {
    const config = resolveLedgerConfig({ warn: 60, critical: "high", windows: ["fiveHour", 7] });
    expect(config.warn).toBe(60);
    expect(config.critical).toBe(DEFAULT_LEDGER_CONFIG.critical);
    expect(config.windows).toEqual(["fiveHour"]);
    expect(config.freshnessMs).toBe(DEFAULT_LEDGER_CONFIG.freshnessMs);
  });

  it("reads its tunables from the active profile", () => {
    expect(readLedgerConfig()).toEqual(DEFAULT_LEDGER_CONFIG);
    writeProfile({
      name: "work",
      usageLedger: { warn: 50, critical: 80, windows: ["fiveHour"] },
    });
    setActiveProfile("work");
    const config = readLedgerConfig();
    expect(config.warn).toBe(50);
    expect(config.critical).toBe(80);
    expect(config.windows).toEqual(["fiveHour"]);
  });

  it("applies trusted project ledger fields only when the host grants trust", () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-ledger-project-"));
    writeProfile({ name: "work", usageLedger: { warn: 50 } });
    setActiveProfile("work");
    mkdirSync(join(cwd, ".sypi"));
    writeFileSync(join(cwd, ".sypi", "profile.json"), '{"usageLedger":{"warn":60}}\n');

    expect(readLedgerConfig(cwd, true).warn).toBe(60);
    expect(readLedgerConfig(cwd, false).warn).toBe(50);
  });

  it("falls back to global ledger fields for a malformed trusted project profile", () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-ledger-project-"));
    writeProfile({ name: "work", usageLedger: { warn: 50 } });
    setActiveProfile("work");
    mkdirSync(join(cwd, ".sypi"));
    writeFileSync(join(cwd, ".sypi", "profile.json"), "not json\n");

    expect(readLedgerConfig(cwd, true).warn).toBe(50);
  });
});
