import { describe, expect, it } from "vitest";
import {
  CEDAR,
  JUNIPER,
  claudeSpendRequest,
  parseClaudeResets,
  parseClaudeSpend,
} from "../../../../packages/runtime/src/providers/anthropic/resets.ts";
import {
  codexSpendRequest,
  parseCodexResets,
  parseCodexSpend,
} from "../../../../packages/runtime/src/providers/openai/resets.ts";

const NOW = Date.parse("2026-12-13T00:00:00Z");
const cedarDoc = (block: unknown) => ({ cedar_ember: block });
const grant = (over: object = {}) => ({
  id: "g1",
  resets_left: 1,
  usable_now: true,
  label: "Weekly reset",
  ends_at: "2099-01-01T00:00:00Z",
  clears: ["weekly"],
  ...over,
});

describe("Codex saved resets", () => {
  it("lists available credits with the provider's title, window and expiry", () => {
    expect(
      parseCodexResets({
        available_count: 2,
        credits: [
          {
            id: "c1",
            title: "Reset",
            reset_type: "weekly",
            expires_at: "2027-01-01",
            status: "available",
          },
          { id: "c2", status: "redeemed" },
        ],
      }),
    ).toEqual({
      available: 2,
      credits: [{ id: "c1", title: "Reset", window: "weekly", expiresAt: "2027-01-01" }],
    });
    expect(parseCodexResets({ nope: 1 })).toBeUndefined();
  });

  it.each(["reset", "already_redeemed", "no_credit", "nothing_to_reset"])("maps %s", (code) => {
    expect(parseCodexSpend(200, { code })).toEqual({ outcome: code });
  });

  it("treats an unknown code or a body without one as a failure, never a reset", () => {
    expect(parseCodexSpend(200, { code: "wibble" })).toEqual({ failure: "wibble" });
    expect(parseCodexSpend(200, {})).toEqual({ failure: "malformed_response" });
    expect(parseCodexSpend(500, "x")).toEqual({ failure: "http_500" });
  });

  it("sends a client idempotency key and keeps the token in the header only", () => {
    const sent = codexSpendRequest("TOKEN", "acct", "c1", "req-1");
    expect(JSON.parse(sent.body)).toEqual({
      credit_id: "c1",
      redeem_request_id: "req-1",
      account_id: "acct",
    });
    expect(sent.body).not.toContain("TOKEN");
  });
});

describe("Claude saved resets", () => {
  it("offers only the provider-selected usable grant", () => {
    const read = parseClaudeResets(
      CEDAR,
      200,
      cedarDoc({ eligible: true, next_grant_id: "g1", grants: [grant(), grant({ id: "g2" })] }),
      NOW,
    );
    expect(read).toEqual({
      kind: "answered",
      resets: {
        available: 2,
        credits: [
          { id: "g1", title: "Weekly reset", window: "weekly", expiresAt: "2099-01-01T00:00:00Z" },
        ],
      },
    });
  });

  it("separates not offered, unknown and failed", () => {
    for (const status of [404, 405, 410, 501])
      expect(parseClaudeResets(CEDAR, status, {}, NOW)).toEqual({ kind: "not-offered" });
    expect(parseClaudeResets(CEDAR, 200, { cedar_ember: null }, NOW)).toEqual({ kind: "unknown" });
    expect(parseClaudeResets(CEDAR, 200, {}, NOW)).toEqual({ kind: "unknown" });
    expect(parseClaudeResets(CEDAR, 401, {}, NOW)).toEqual({ kind: "failed", code: "auth_error" });
    expect(parseClaudeResets(CEDAR, 200, cedarDoc({ eligible: true, grants: [{}] }), NOW)).toEqual({
      kind: "failed",
      code: "malformed_response",
    });
  });

  it("offers the session reset only when eligible and armed", () => {
    const block = { eligible: true, arm: "reset", available: true };
    expect(parseClaudeResets(JUNIPER, 200, { juniper_tide: block }, NOW)).toMatchObject({
      resets: { available: 1, credits: [{ id: JUNIPER, window: "5h" }] },
    });
    expect(
      parseClaudeResets(JUNIPER, 200, { juniper_tide: { ...block, arm: "control" } }, NOW),
    ).toMatchObject({
      resets: { available: 0, credits: [] },
    });
  });

  it.each([
    ["reset", "reset"],
    ["already_redeemed", "already_redeemed"],
    ["no_credit", "no_credit"],
    ["nothing_to_reset", "nothing_to_reset"],
  ])("maps spend result %s", (result, outcome) => {
    expect(parseClaudeSpend(200, { result })).toEqual({ outcome });
  });

  it("maps failures and refuses an unknown result as success", () => {
    expect(parseClaudeSpend(401, {})).toEqual({ failure: "auth_error" });
    expect(parseClaudeSpend(403, {})).toEqual({ failure: "auth_error" });
    expect(parseClaudeSpend(429, {})).toEqual({ failure: "rate_limited" });
    expect(parseClaudeSpend(502, {})).toEqual({ failure: "http_502" });
    expect(parseClaudeSpend(200, {})).toEqual({ failure: "malformed_response" });
    expect(parseClaudeSpend(200, { result: "wibble" })).toEqual({ failure: "wibble" });
  });

  it("gives each cedar spend its own client key and sends no key with the session reset", () => {
    const cedar = JSON.parse(claudeSpendRequest("T", "org", "g1", "key-1").body);
    expect(cedar).toEqual({ program: CEDAR, grant_id: "g1", request_id: "key-1" });
    expect(JSON.parse(claudeSpendRequest("T", "org", JUNIPER, "key-1").body)).toEqual({
      program: JUNIPER,
    });
  });
});
