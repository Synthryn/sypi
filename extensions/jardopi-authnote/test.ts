import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, {
  AUTH_PROVIDERS,
  DEFAULT_EXPIRY_WINDOW_MS,
  formatExpiryBanner,
  formatNote,
  probeAuth,
} from "./index.ts";

const NOW = 1_700_000_000_000;

/** A usable OAuth entry expiring at `expires` (has a refresh, so refreshable). */
function oauth(expires: number): Record<string, unknown> {
  return { type: "oauth", access: "a", refresh: "r", expires };
}

/** An api-key entry — usable, and never carries an expiry timestamp. */
function apiKey(): Record<string, unknown> {
  return { type: "api_key", key: "k" };
}

/** Drop an auth.json into a harness's temp PI dir. */
function writeAuth(h: Harness, obj: Record<string, unknown>): void {
  writeFileSync(join(h.home, "auth.json"), JSON.stringify(obj));
}

describe("probeAuth", () => {
  it("includes usable providers and omits unauthed ones", () => {
    const report = probeAuth({ anthropic: oauth(NOW + 3_600_000) }, NOW);
    expect(report.authed).toEqual(["anthropic"]);
    expect(report.total).toBe(AUTH_PROVIDERS.length);
    expect(report.expiring).toEqual([]);
  });

  it("flags an OAuth token expiring within the window", () => {
    const report = probeAuth({ "kimi-coding": oauth(NOW + 5 * 60_000) }, NOW);
    expect(report.authed).toEqual(["kimi"]); // usable right now
    expect(report.expiring).toEqual([{ label: "kimi", state: "expiring", msLeft: 5 * 60_000 }]);
  });

  it("flags an already-expired OAuth token (still usable via refresh)", () => {
    const report = probeAuth({ minimax: oauth(NOW - 1_000) }, NOW);
    expect(report.authed).toEqual(["minimax"]); // refresh keeps it reachable
    expect(report.expiring[0]).toMatchObject({ label: "minimax", state: "expired" });
  });

  it("never flags an api-key provider for expiry", () => {
    const report = probeAuth({ openrouter: apiKey() }, NOW);
    expect(report.authed).toEqual(["openrouter"]);
    expect(report.expiring).toEqual([]);
  });

  it("leaves a token comfortably ahead of the window unflagged", () => {
    const report = probeAuth({ xai: oauth(NOW + DEFAULT_EXPIRY_WINDOW_MS + 60_000) }, NOW);
    expect(report.authed).toEqual(["xai"]);
    expect(report.expiring).toEqual([]);
  });
});

describe("formatNote", () => {
  it("names authed providers and omits unauthed ones", () => {
    const note = formatNote(probeAuth({ anthropic: oauth(NOW + 3_600_000) }, NOW));
    expect(note).toContain("anthropic");
    expect(note).not.toContain("kimi");
    expect(note).toContain(`of ${AUTH_PROVIDERS.length}`);
  });

  it("appends an expiry clause when a token is timing out", () => {
    const note = formatNote(probeAuth({ anthropic: oauth(NOW + 5 * 60_000) }, NOW));
    expect(note).toContain("expiring: anthropic in ~5m");
  });

  it("is undefined for an empty auth store (nothing to say)", () => {
    expect(formatNote(probeAuth({}, NOW))).toBeUndefined();
  });

  it("still speaks when nothing is usable but a token is dead", () => {
    // OAuth entry with no refresh + past expiry → not usable, but worth surfacing.
    const report = probeAuth(
      { anthropic: { type: "oauth", access: "a", expires: NOW - 1_000 } },
      NOW,
    );
    expect(report.authed).toEqual([]);
    const note = formatNote(report);
    expect(note).toContain("no providers authed");
    expect(note).toContain("anthropic expired");
  });
});

describe("formatExpiryBanner", () => {
  it("is undefined when nothing is expiring", () => {
    expect(formatExpiryBanner(probeAuth({ xai: oauth(NOW + 3_600_000) }, NOW))).toBeUndefined();
  });

  it("lists expiring providers with a re-auth nudge", () => {
    const banner = formatExpiryBanner(probeAuth({ "kimi-coding": oauth(NOW + 4 * 60_000) }, NOW));
    expect(banner).toContain("kimi");
    expect(banner).toContain("re-auth");
  });
});

describe("jardopi-authnote (session_start)", () => {
  it("injects an auth-reality note and omits unauthed providers", async () => {
    const h = createHarness();
    writeAuth(h, {
      anthropic: { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3_600_000 },
    });
    await h.load(extension);
    await h.emit("session_start", { type: "session_start", reason: "startup" });

    expect(h.sentMessages).toHaveLength(1);
    const msg = h.sentMessages[0];
    expect(msg?.customType).toBe("jardopi-authnote");
    expect(String(msg?.content)).toContain("anthropic");
    expect(String(msg?.content)).not.toContain("kimi");
    expect(h.notifications).toHaveLength(0); // nothing expiring → no banner
  });

  it("notifies a warning when a token is expiring soon", async () => {
    const h = createHarness();
    writeAuth(h, {
      "kimi-coding": { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 4 * 60_000 },
    });
    await h.load(extension);
    await h.emit("session_start", { type: "session_start", reason: "startup" });

    const warned = h.notifications.at(-1);
    expect(warned?.level).toBe("warning");
    expect(warned?.message).toContain("kimi");
    expect(warned?.message).toContain("re-auth");
  });

  it("stays quiet when no provider is authed", async () => {
    const h = createHarness();
    // No auth.json on this box at all.
    await h.load(extension);
    await h.emit("session_start", { type: "session_start", reason: "startup" });

    expect(h.sentMessages).toHaveLength(0);
    expect(h.notifications).toHaveLength(0);
  });
});
