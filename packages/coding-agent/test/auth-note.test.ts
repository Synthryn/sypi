import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatAuthExpiryBanner,
  formatAuthNote,
  probeAuthNote,
  readAuthNote,
} from "../src/core/auth-note.ts";
import { getMessageText, createHarness } from "./suite/harness.ts";

const NOW = 1_700_000_000_000;

function oauth(expires: number): {
  type: "oauth";
  access: string;
  refresh: string;
  expires: number;
} {
  return { type: "oauth", access: "access", refresh: "refresh", expires };
}

describe("auth note", () => {
  it("has no root extension carrier", () => {
    expect(existsSync(new URL("../../../extensions/sypi-authnote", import.meta.url))).toBe(false);
  });

  it("reports usable credentials and expiring OAuth credentials", () => {
    const report = probeAuthNote({ anthropic: oauth(NOW + 5 * 60_000) }, NOW);
    expect(report.authed).toEqual(["anthropic"]);
    expect(formatAuthNote(report)).toContain("anthropic");
    expect(formatAuthNote(report)).toContain("in ~5m");
    expect(formatAuthExpiryBanner(report)).toContain("re-auth");
  });

  it("does not count an empty API key as authenticated", () => {
    const report = probeAuthNote({ openrouter: { type: "api_key", key: "" } }, NOW);
    expect(report.authed).toEqual([]);
    expect(formatAuthNote(report)).toBeUndefined();
  });

  it("does not create state when auth.json is absent", () => {
    const missingAgentDir = join(process.cwd(), ".auth-note-missing-test");
    expect(existsSync(missingAgentDir)).toBe(false);
    expect(readAuthNote(missingAgentDir, NOW)).toMatchObject({ authed: [], expiring: [] });
    expect(existsSync(missingAgentDir)).toBe(false);
  });

  it("surfaces the note before extension session-start handlers", async () => {
    const harness = await createHarness();
    try {
      writeFileSync(
        join(harness.tempDir, "auth.json"),
        JSON.stringify({ anthropic: oauth(Date.now() + 3_600_000) }),
      );
      await harness.session.bindExtensions({ shutdownHandler: () => {} });

      const message = harness.session.messages.find(
        (candidate) => candidate.role === "custom" && candidate.customType === "sypi-authnote",
      );
      expect(getMessageText(message)).toContain("anthropic");
    } finally {
      harness.cleanup();
    }
  });
});
