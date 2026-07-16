import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { authPath } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import jardopiCcSeed from "./index.ts";

const CC_FIXTURE = {
  claudeAiOauth: {
    accessToken: "cc-access-token",
    refreshToken: "cc-refresh-token",
    expiresAt: 1_752_000_000_000,
  },
};

/** Point JARDOPI_CC_CREDENTIALS at a temp CC creds fixture (never the keychain). */
function writeCcFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "jardopi-cc-seed-"));
  const file = join(dir, "credentials.json");
  writeFileSync(file, JSON.stringify(CC_FIXTURE));
  process.env["JARDOPI_CC_CREDENTIALS"] = file;
  return file;
}

/** Point the override at a path that does not exist (blocks the keychain fallback). */
function setMissingCcFixture(): void {
  const dir = mkdtempSync(join(tmpdir(), "jardopi-cc-seed-"));
  process.env["JARDOPI_CC_CREDENTIALS"] = join(dir, "missing.json");
}

const startEvent = { type: "session_start", reason: "startup" };

describe("jardopi-cc-seed", () => {
  afterEach(() => {
    delete process.env["JARDOPI_CC_CREDENTIALS"];
  });

  it("seeds Pi auth.json from CC creds after confirmation", async () => {
    writeCcFixture();
    const h = createHarness();
    await h.load(jardopiCcSeed);

    await h.emit("session_start", startEvent);

    const raw: unknown = JSON.parse(readFileSync(authPath(), "utf8"));
    expect(raw).toEqual({
      anthropic: {
        type: "oauth",
        access: "cc-access-token",
        refresh: "cc-refresh-token",
        expires: 1_752_000_000_000,
      },
    });
    expect(h.notifications[0]?.message).toBe("anthropic auth seeded from Claude Code");
  });

  it("writes auth.json with owner-only 0600 perms", async () => {
    writeCcFixture();
    const h = createHarness();
    await h.load(jardopiCcSeed);

    await h.emit("session_start", startEvent);

    const mode = statSync(authPath()).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("no-ops when Pi already has anthropic auth", async () => {
    writeCcFixture();
    const h = createHarness();
    const existing = JSON.stringify({ anthropic: { type: "oauth", access: "keep-me" } });
    writeFileSync(authPath(), existing);
    await h.load(jardopiCcSeed);

    await h.emit("session_start", startEvent);

    expect(readFileSync(authPath(), "utf8")).toBe(existing);
    expect(h.notifications).toHaveLength(0);
  });

  it("no-ops when no CC creds file exists", async () => {
    setMissingCcFixture();
    const h = createHarness();
    await h.load(jardopiCcSeed);

    await h.emit("session_start", startEvent);

    expect(existsSync(authPath())).toBe(false);
    expect(h.notifications).toHaveLength(0);
  });

  it("never seeds without a UI", async () => {
    writeCcFixture();
    const h = createHarness();
    h.hasUI = false;
    await h.load(jardopiCcSeed);

    await h.emit("session_start", startEvent);

    expect(existsSync(authPath())).toBe(false);
    expect(h.notifications).toHaveLength(0);
  });
});
