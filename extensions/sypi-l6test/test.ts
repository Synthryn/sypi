/**
 * jardopi-l6test tests — deterministic, no network, no LLM.
 *
 * The pure verdict (`reference.ts`) is exercised directly over crafted header
 * maps; the end-to-end arm/observe/fail-loud path runs through the harness with
 * an injected version reader and state in its temp `PI_CODING_AGENT_DIR`, never
 * the real `~/.pi`.
 */
import { existsSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  publishIdentityObservation,
  resetIdentityWitness,
  resetStateCache,
  writeJsonState,
} from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  BANNED_IDENTITY_TOKENS,
  checkIdentity,
  findUserAgent,
  hasHeader,
  IDENTITY_REFERENCE,
  type ObservedHeaders,
  referenceFor,
  scanForBannedIdentity,
} from "./reference.ts";
import {
  installL6SelfTest,
  type L6SelfTestOptions,
  l6StatePath,
  L6_ENTRY_TYPE,
  probeCapabilityFingerprint,
} from "./selftest.ts";

beforeEach(() => {
  resetStateCache();
  // Witness listeners live in a process-global registry; drop the previous
  // test's subscriptions so a stale armed closure can't observe this test.
  resetIdentityWitness();
});

describe("reference table soundness (L6 canary)", () => {
  it("covers the four subscription-OAuth providers", () => {
    const ids = IDENTITY_REFERENCE.map((entry) => entry.provider);
    expect(ids).toEqual(["anthropic", "kimi-coding", "xai", "minimax"]);
  });

  it("holds no banned identity token in any known-good value", () => {
    const serialized = IDENTITY_REFERENCE.map(
      (entry) =>
        `${entry.provider} ${entry.label} ${entry.expected} ${entry.uaPattern?.source ?? ""}`,
    )
      .join(" ")
      .toLowerCase();
    for (const token of BANNED_IDENTITY_TOKENS) {
      expect(serialized).not.toContain(token);
    }
  });

  it("expects a first-party UA family for every shaped provider", () => {
    expect(referenceFor("anthropic")?.uaPattern?.test("claude-code/2.1.211")).toBe(true);
    expect(referenceFor("kimi-coding")?.uaPattern?.test("kimi-code-cli/0.26.0")).toBe(true);
    expect(referenceFor("xai")?.uaPattern?.test("grok-cli/1.0 (external, cli)")).toBe(true);
    // MiniMax shapes no bespoke UA — only the universal invariant applies.
    expect(referenceFor("minimax")?.uaPattern).toBeUndefined();
  });
});

describe("header helpers", () => {
  it("finds the user-agent case-insensitively", () => {
    expect(findUserAgent({ "User-Agent": "claude-code/2.1.0" })).toBe("claude-code/2.1.0");
    expect(findUserAgent({ "user-agent": "grok-cli/1.0" })).toBe("grok-cli/1.0");
    expect(findUserAgent({ accept: "application/json" })).toBeUndefined();
    expect(findUserAgent({ "user-agent": null })).toBeUndefined();
  });

  it("detects header presence case-insensitively, ignoring deletions", () => {
    expect(hasHeader({ "X-Api-Key": "sk-ant-x" }, "x-api-key")).toBe(true);
    expect(hasHeader({ "x-api-key": null }, "x-api-key")).toBe(false);
    expect(hasHeader({ authorization: "Bearer x" }, "x-api-key")).toBe(false);
  });

  it("flags a banned token by header name or value, without capturing the value", () => {
    const hits = scanForBannedIdentity({
      "user-agent": "jardopi/1.0",
      "x-jardopi-trace": "on",
      authorization: "Bearer sk-ant-oat01-secret",
    });
    const tokens = hits.map((h) => h.token);
    expect(tokens).toContain("jardopi");
    // Two hits: the UA value and the header name; neither carries the raw value.
    expect(hits.some((h) => h.header === "user-agent")).toBe(true);
    expect(hits.some((h) => h.header === "x-jardopi-trace")).toBe(true);
    expect(JSON.stringify(hits)).not.toContain("sk-ant-oat01-secret");
  });

  it("returns no hit for pi-ai default headers", () => {
    expect(scanForBannedIdentity({ "user-agent": "claude-cli/2.1.0" })).toEqual([]);
    expect(scanForBannedIdentity({ "user-agent": "pi (darwin 25.3.0; arm64)" })).toEqual([]);
  });
});

describe("probeCapabilityFingerprint", () => {
  it("is a stable 12-hex digest that shifts when a capability vanishes", () => {
    const full = { on() {}, exec() {}, events: {} } as unknown as ExtensionAPI;
    const fp = probeCapabilityFingerprint(full);
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
    expect(probeCapabilityFingerprint(full)).toBe(fp); // deterministic
    // Drop `exec` -> the present set (and thus the fingerprint) must change.
    const reduced = { on() {}, events: {} } as unknown as ExtensionAPI;
    expect(probeCapabilityFingerprint(reduced)).not.toBe(fp);
  });
});

describe("checkIdentity verdicts", () => {
  it("passes a clean Claude Code OAuth request at the witness seam", () => {
    const verdict = checkIdentity(
      "anthropic",
      {
        "user-agent": "claude-code/2.1.211",
        authorization: "<redacted>",
        "x-app": "cli",
      },
      "witness",
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.checkedUa).toBe(true);
    expect(verdict.failures).toEqual([]);
  });

  it("catches an anthropic OAuth request whose shaping silently no-op'd", () => {
    // Pi upgrade breaks the shim -> pi-ai's default `claude-cli/<ver>` leaks out.
    const verdict = checkIdentity("anthropic", { "user-agent": "claude-cli/2.1.0" }, "witness");
    expect(verdict.ok).toBe(false);
    expect(verdict.checkedUa).toBe(true);
    expect(verdict.failures.join(" ")).toContain("does not match");
  });

  it("does not judge an anthropic pi-headers map for UA shape (wrong seam)", () => {
    // The billing extension injects its UA below Pi's event, so the pi-headers
    // map legitimately lacks `claude-code/<ver>` — judging it was the false
    // FAIL the witness seam fixes. The universal scan still applies.
    const verdict = checkIdentity(
      "anthropic",
      { accept: "application/json", "user-agent": "claude-cli/2.1.0" },
      "pi-headers",
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.checkedUa).toBe(false);
  });

  it("does not false-positive on a legitimate anthropic API-key request", () => {
    const verdict = checkIdentity(
      "anthropic",
      {
        "user-agent": "claude-cli/2.1.0",
        "x-api-key": "<redacted>",
      },
      "witness",
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.checkedUa).toBe(false);
  });

  it("catches an absent user-agent on a shaped provider", () => {
    const verdict = checkIdentity("kimi-coding", { accept: "application/json" }, "pi-headers");
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.join(" ")).toContain("none was sent");
  });

  it("catches a leaked jardopi identity regardless of provider and seam", () => {
    for (const provider of ["anthropic", "kimi-coding", "xai", "minimax", "openai"]) {
      for (const seenAt of ["pi-headers", "witness"] as const) {
        const verdict = checkIdentity(provider, { "user-agent": "jardopi/0.1" }, seenAt);
        expect(verdict.ok).toBe(false);
        expect(verdict.failures.join(" ")).toContain("jardopi");
      }
    }
  });

  it("passes clean kimi and xai first-party UAs", () => {
    expect(
      checkIdentity("kimi-coding", { "User-Agent": "kimi-code-cli/0.26.0" }, "pi-headers").ok,
    ).toBe(true);
    expect(
      checkIdentity("xai", { "user-agent": "grok-cli/1.0 (external, cli)" }, "pi-headers").ok,
    ).toBe(true);
  });

  it("passes a MiniMax request with no bespoke UA (universal check only)", () => {
    const verdict = checkIdentity(
      "minimax",
      { "user-agent": "pi (darwin 25.3.0; arm64)" },
      "pi-headers",
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.checkedUa).toBe(false);
  });

  it("catches a pi-coding-agent leak on a MiniMax request", () => {
    const verdict = checkIdentity(
      "minimax",
      {
        "user-agent": "pi-coding-agent/2.0",
      },
      "pi-headers",
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.join(" ")).toContain("pi-coding-agent");
  });

  it("runs universal-only for an unmapped provider", () => {
    expect(checkIdentity("openrouter", { "user-agent": "openrouter/x" }, "pi-headers").ok).toBe(
      true,
    );
    expect(checkIdentity(undefined, { "user-agent": "anything/1" }, "pi-headers").ok).toBe(true);
    expect(checkIdentity(undefined, { "x-jardopi": "1" }, "pi-headers").ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Integration: arm on version change, observe live headers, fail loud.
// ---------------------------------------------------------------------------

function install(h: Harness, version: string, fingerprint?: string): Promise<void> {
  const options: L6SelfTestOptions = { readVersion: () => Promise.resolve(version) };
  if (fingerprint !== undefined) {
    const fp = fingerprint;
    options.readFingerprint = () => fp;
  }
  return h.load((pi: ExtensionAPI) => installL6SelfTest(pi, options));
}

function observe(h: Harness, provider: string, headers: ObservedHeaders): Promise<unknown[]> {
  h.model = { provider, id: "model-x", name: "Model X" };
  return h.emit("before_provider_headers", { type: "before_provider_headers", headers });
}

/** Publish an injector-level observation through core's identity witness. */
function witness(provider: string, headers: Record<string, string>): void {
  publishIdentityObservation({ provider, transport: "test", headers, at: 0 });
}

function warnings(h: Harness): string[] {
  return h.notifications.filter((n) => n.level === "warning").map((n) => n.message);
}

function failEntries(h: Harness): unknown[] {
  return h.entries.filter((e) => e.customType === L6_ENTRY_TYPE);
}

function readVerifiedVersion(): string | undefined {
  const path = l6StatePath();
  if (!existsSync(path)) return undefined;
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { verifiedVersion?: unknown };
  return typeof parsed.verifiedVersion === "string" ? parsed.verifiedVersion : undefined;
}

function readVerifiedFingerprint(): string | undefined {
  const path = l6StatePath();
  if (!existsSync(path)) return undefined;
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { verifiedFingerprint?: unknown };
  return typeof parsed.verifiedFingerprint === "string" ? parsed.verifiedFingerprint : undefined;
}

describe("self-test arming + fail-loud", () => {
  it("catches a broken UA after an upgrade (AC: the core case)", async () => {
    const h = createHarness();
    writeJsonState(l6StatePath(), { verifiedVersion: "2.1.0", verifiedAt: 0 });
    await install(h, "2.2.0"); // upgraded
    await h.emit("session_start", { type: "session_start" });
    // Pi's own event carries an un-shaped map for anthropic (the injector runs
    // below it) — that alone must NOT fail (the old false FAIL) ...
    await observe(h, "anthropic", { "user-agent": "claude-cli/2.2.0" });
    expect(warnings(h)).toEqual([]);
    // ... but the injector's actual map carrying a broken UA MUST.
    witness("anthropic", { "user-agent": "claude-cli/2.2.0", authorization: "<redacted>" });

    expect(warnings(h)).toHaveLength(1);
    expect(warnings(h)[0]).toContain("L6 identity self-test FAILED");
    expect(failEntries(h)).toHaveLength(1);
    // A break must not advance the verified marker to the running version, so
    // the next session re-arms and re-checks.
    expect(readVerifiedVersion()).not.toBe("2.2.0");
  });

  it("stays silent and records the verified version on a clean upgrade", async () => {
    const h = createHarness();
    writeJsonState(l6StatePath(), { verifiedVersion: "2.1.0", verifiedAt: 0 });
    await install(h, "2.2.0");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { "user-agent": "claude-cli/2.2.0" });
    witness("anthropic", { "user-agent": "claude-code/2.2.5", authorization: "<redacted>" });

    expect(warnings(h)).toEqual([]);
    expect(failEntries(h)).toEqual([]);
    expect(readVerifiedVersion()).toBe("2.2.0");
  });

  it("arms on a first run (no prior marker) and verifies", async () => {
    const h = createHarness();
    await install(h, "2.2.0");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "xai", { "user-agent": "grok-cli/1.0 (external, cli)" });
    expect(readVerifiedVersion()).toBe("2.2.0");
  });

  it("does NOT self-test when the version is unchanged (cost bias)", async () => {
    const h = createHarness();
    writeJsonState(l6StatePath(), { verifiedVersion: "2.2.0", verifiedAt: 0 });
    await install(h, "2.2.0"); // same version
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { "user-agent": "jardopi/evil" });

    expect(warnings(h)).toEqual([]);
    expect(failEntries(h)).toEqual([]);
  });

  it("never arms on an unknown version probe (no prior fingerprint)", async () => {
    const h = createHarness();
    await install(h, "unknown");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { "user-agent": "jardopi/evil" });
    expect(warnings(h)).toEqual([]);
  });

  it("arms on a capability-fingerprint drift even when the version is unknown", async () => {
    const h = createHarness();
    writeJsonState(l6StatePath(), {
      verifiedVersion: "2.1.0",
      verifiedFingerprint: "oldprint",
      verifiedAt: 0,
    });
    // `pi` off PATH after an upgrade -> version reads "unknown", but the probed
    // capability surface moved, so the fingerprint differs from the stored one.
    await install(h, "unknown", "newprint");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { "user-agent": "jardopi/evil" });

    expect(warnings(h)).toHaveLength(1);
    expect(warnings(h)[0]).toContain("L6 identity self-test FAILED");
    expect(failEntries(h)).toHaveLength(1);
  });

  it("stays dormant when version AND capability fingerprint are unchanged", async () => {
    const h = createHarness();
    writeJsonState(l6StatePath(), {
      verifiedVersion: "2.2.0",
      verifiedFingerprint: "sameprint",
      verifiedAt: 0,
    });
    await install(h, "2.2.0", "sameprint");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { "user-agent": "jardopi/evil" });

    expect(warnings(h)).toEqual([]);
    expect(failEntries(h)).toEqual([]);
  });

  it("records the verified fingerprint on a clean pass (so a later drift re-arms)", async () => {
    const h = createHarness();
    await install(h, "2.2.0", "fp-1"); // first run -> arms via version
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { accept: "application/json" });
    witness("anthropic", { "user-agent": "claude-code/2.2.5" });
    expect(readVerifiedVersion()).toBe("2.2.0");
    expect(readVerifiedFingerprint()).toBe("fp-1");
  });

  it("fails loud at most once per session across repeated bad requests", async () => {
    const h = createHarness();
    await install(h, "3.0.0");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "kimi-coding", { "user-agent": "jardopi/1" });
    await observe(h, "kimi-coding", { "user-agent": "kimi-code-cli/nope" });
    expect(warnings(h)).toHaveLength(1);
    expect(failEntries(h)).toHaveLength(1);
  });

  it("rolls back a verified marker when a later request in the session breaks", async () => {
    const h = createHarness();
    await install(h, "3.0.0");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { accept: "application/json" });
    witness("anthropic", { "user-agent": "claude-code/3.0.1" }); // clean -> marks
    expect(readVerifiedVersion()).toBe("3.0.0");
    await observe(h, "xai", { "user-agent": "jardopi/leak" }); // break -> rollback
    expect(readVerifiedVersion()).toBe("");
    expect(warnings(h)).toHaveLength(1);
  });

  it("warns when the injector never publishes (wire identity unobservable)", async () => {
    const h = createHarness();
    await install(h, "3.0.0");
    await h.emit("session_start", { type: "session_start" });
    // First anthropic request: witness pending, nothing to conclude yet.
    await observe(h, "anthropic", { accept: "application/json" });
    expect(warnings(h)).toEqual([]);
    // Second request with the first still unwitnessed: the injector is not
    // publishing — fail loud, never silently pass an unobservable identity.
    await observe(h, "anthropic", { accept: "application/json" });
    expect(warnings(h)).toHaveLength(1);
    expect(warnings(h)[0]).toContain("unobservable");
    expect(failEntries(h)).toHaveLength(1);
    expect(readVerifiedVersion()).not.toBe("3.0.0");
  });

  it("blocks the marker while a witness is pending, even if another provider passes", async () => {
    const h = createHarness();
    await install(h, "3.0.0");
    await h.emit("session_start", { type: "session_start" });
    await observe(h, "anthropic", { accept: "application/json" }); // witness pending
    await observe(h, "xai", { "user-agent": "grok-cli/1.0 (external, cli)" }); // clean
    // The clean xai pass must not certify a session whose anthropic wire
    // identity has not been observed yet (fail-closed).
    expect(readVerifiedVersion()).toBeUndefined();
    witness("anthropic", { "user-agent": "claude-code/3.0.1" });
    expect(readVerifiedVersion()).toBe("3.0.0");
  });

  it("verifies from a witness observation alone (no pi-headers event required)", async () => {
    const h = createHarness();
    await install(h, "3.0.0");
    await h.emit("session_start", { type: "session_start" });
    witness("anthropic", { "user-agent": "claude-code/3.0.1" });
    expect(warnings(h)).toEqual([]);
    expect(readVerifiedVersion()).toBe("3.0.0");
  });

  it("records an audit entry for a witness failure even with no prior request ctx", async () => {
    const h = createHarness();
    await install(h, "3.0.0");
    await h.emit("session_start", { type: "session_start" });
    witness("anthropic", { "user-agent": "claude-cli/3.0.0" });
    // No before_provider_headers ever fired, so there is no ctx to notify
    // through — the audit entry still records the failure and the marker
    // stays un-advanced, re-arming the next session.
    expect(failEntries(h)).toHaveLength(1);
    expect(readVerifiedVersion()).toBeUndefined();
  });

  it("ignores witness observations while disarmed", async () => {
    const h = createHarness();
    writeJsonState(l6StatePath(), { verifiedVersion: "2.2.0", verifiedAt: 0 });
    await install(h, "2.2.0"); // same version -> dormant
    await h.emit("session_start", { type: "session_start" });
    witness("anthropic", { "user-agent": "jardopi/evil" });
    expect(warnings(h)).toEqual([]);
    expect(failEntries(h)).toEqual([]);
  });

  it("never throws on a malformed headers event", async () => {
    const h = createHarness();
    await install(h, "3.0.0");
    await h.emit("session_start", { type: "session_start" });
    await expect(
      h.emit("before_provider_headers", { type: "before_provider_headers" }),
    ).resolves.toBeDefined();
    expect(warnings(h)).toEqual([]);
  });

  it("survives a version reader that throws (best-effort session start)", async () => {
    const h = createHarness();
    await h.load((pi: ExtensionAPI) =>
      installL6SelfTest(pi, { readVersion: () => Promise.reject(new Error("boom")) }),
    );
    await expect(h.emit("session_start", { type: "session_start" })).resolves.toBeDefined();
    await observe(h, "anthropic", { "user-agent": "jardopi/evil" });
    expect(warnings(h)).toEqual([]);
  });
});
