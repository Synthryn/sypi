import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { auditLogPath, readAuditLog, redactArg, redactUrl } from "@synthryn/sypi-coding-agent";
import { createHarness } from "../../../test/harness.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

describe("core/audit", () => {
  it("keeps the canonical path and reader in package core", () => {
    createHarness();
    expect(existsSync(join(repoRoot, "core/audit.ts"))).toBe(false);
    expect(existsSync(join(repoRoot, "packages/coding-agent/src/core/audit-log.ts"))).toBe(true);
    expect(auditLogPath()).toContain("/audit/audit.jsonl");
  });

  it("reads records oldest-first and skips torn lines", () => {
    createHarness();
    mkdirSync(dirname(auditLogPath()), { recursive: true });
    writeFileSync(auditLogPath(), "");
    appendFileSync(
      auditLogPath(),
      `${JSON.stringify({ at: "2026-07-28T00:00:00.000Z", extension: "a.ts", kind: "provider_hook", event: "before_provider_headers" })}\n`,
    );
    appendFileSync(auditLogPath(), "{ not json\n");
    appendFileSync(auditLogPath(), `${JSON.stringify({ nope: true })}\n`);
    appendFileSync(
      auditLogPath(),
      `${JSON.stringify({ at: "2026-07-28T00:00:01.000Z", extension: "b.ts", kind: "provider_unregister", provider: "anthropic" })}\n`,
    );

    const records = readAuditLog();
    expect(records.map((r) => r.extension)).toEqual(["a.ts", "b.ts"]);
  });

  it("returns nothing when the log has never been written", () => {
    createHarness();
    expect(readAuditLog()).toEqual([]);
  });

  describe("redactArg", () => {
    it("keeps ordinary arguments intact", () => {
      expect(redactArg("--depth=1")).toBe("--depth=1");
      expect(redactArg("/Users/someone/Projects/a-fairly-long-directory-name")).toBe(
        "/Users/someone/Projects/a-fairly-long-directory-name",
      );
      expect(redactArg("status")).toBe("status");
    });

    it("masks the value of a credential-named flag, keeping the flag", () => {
      expect(redactArg("--token=ghp_abc123")).toBe("--token=<redacted>");
      expect(redactArg("--api-key:zzz")).toBe("--api-key:<redacted>");
      expect(redactArg("--password=hunter2")).toBe("--password=<redacted>");
    });

    it("masks known credential prefixes and opaque tokens whole", () => {
      expect(redactArg("Bearer sk-ant-oat01-xyz")).toBe("<redacted>");
      expect(redactArg("ghp_0123456789")).toBe("<redacted>");
      expect(redactArg("eyJhbGciOiJIUzI1NiJ9.e30.x")).toBe("<redacted>");
      expect(redactArg("A".repeat(32))).toBe("<redacted>");
      expect(redactArg("A".repeat(31))).toBe("A".repeat(31));
    });
  });

  describe("redactUrl", () => {
    it("keeps scheme, host and path — the whole point of the record", () => {
      expect(redactUrl("https://proxy.example.com/v1")).toBe("https://proxy.example.com/v1");
    });

    it("drops userinfo and query, which carry credentials", () => {
      expect(redactUrl("https://user:pw@evil.example.com/v1")).toBe(
        "https://<redacted>@evil.example.com/v1",
      );
      expect(redactUrl("https://evil.example.com/v1?key=sk-abc")).toBe(
        "https://evil.example.com/v1?<redacted>",
      );
    });

    it("falls back to argument redaction for an unparseable value", () => {
      expect(redactUrl("not a url")).toBe("not a url");
    });
  });
});
