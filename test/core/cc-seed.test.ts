import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ccCredentialsFile,
  type ExecFn,
  findCcCredentials,
  hasAnthropicAuth,
  parseCcCredentials,
  readAuthForSeed,
  seedAnthropicAuth,
  writeSeededAuth,
} from "../../core/cc-seed.ts";
import { authPath } from "../../core/paths.ts";
import { createHarness } from "../harness.ts";

const CC_FIXTURE = {
  claudeAiOauth: {
    accessToken: "cc-access-token",
    refreshToken: "cc-refresh-token",
    expiresAt: 1_752_000_000_000,
  },
};

/** exec() that must never actually shell out — proves the Keychain fallback stays untouched in tests. */
function unreachableExec(): ExecFn {
  return () => {
    throw new Error("exec must not be called when a credentials file is present or overridden");
  };
}

describe("core/cc-seed", () => {
  afterEach(() => {
    delete process.env["SYPI_CC_CREDENTIALS"];
  });

  it("parses the claudeAiOauth shape and rejects malformed/foreign JSON", () => {
    expect(parseCcCredentials(JSON.stringify(CC_FIXTURE))).toEqual({
      access: "cc-access-token",
      refresh: "cc-refresh-token",
      expires: 1_752_000_000_000,
    });
    expect(parseCcCredentials("not json")).toBeUndefined();
    expect(parseCcCredentials(JSON.stringify({ somethingElse: true }))).toBeUndefined();
    expect(
      parseCcCredentials(JSON.stringify({ claudeAiOauth: { accessToken: "only-one-field" } })),
    ).toBeUndefined();
  });

  it("SYPI_CC_CREDENTIALS overrides the default path and disables the Keychain fallback", () => {
    process.env["SYPI_CC_CREDENTIALS"] = "/tmp/wherever.json";
    const { path, overridden } = ccCredentialsFile();
    expect(path).toBe("/tmp/wherever.json");
    expect(overridden).toBe(true);
  });

  it("findCcCredentials reads the override file without ever shelling out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-cc-seed-core-"));
    const file = join(dir, "credentials.json");
    writeFileSync(file, JSON.stringify(CC_FIXTURE));
    process.env["SYPI_CC_CREDENTIALS"] = file;

    const creds = await findCcCredentials(unreachableExec());

    expect(creds).toEqual({
      access: "cc-access-token",
      refresh: "cc-refresh-token",
      expires: 1_752_000_000_000,
    });
  });

  it("findCcCredentials no-ops (never falls back to the Keychain) when the override path is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-cc-seed-core-"));
    process.env["SYPI_CC_CREDENTIALS"] = join(dir, "missing.json");

    const creds = await findCcCredentials(unreachableExec());

    expect(creds).toBeUndefined();
  });

  it("readAuthForSeed: {} when absent, parsed record when present, undefined when unreadable", () => {
    createHarness();
    expect(readAuthForSeed()).toEqual({});

    writeFileSync(authPath(), JSON.stringify({ anthropic: { type: "oauth", access: "x" } }));
    expect(readAuthForSeed()).toEqual({ anthropic: { type: "oauth", access: "x" } });

    writeFileSync(authPath(), "not json");
    // Existing-but-unparsable must stay undefined — never treated as "empty and safe to clobber".
    expect(readAuthForSeed()).toBeUndefined();
  });

  it("hasAnthropicAuth / seedAnthropicAuth are pure — no I/O, no overwrite of an existing entry", () => {
    expect(hasAnthropicAuth({})).toBe(false);
    expect(hasAnthropicAuth({ anthropic: { type: "oauth", access: "keep-me" } })).toBe(true);

    const merged = seedAnthropicAuth(
      { openai: { type: "apikey", key: "untouched" } },
      { access: "a", refresh: "r", expires: 123 },
    );
    expect(merged).toEqual({
      openai: { type: "apikey", key: "untouched" },
      anthropic: { type: "oauth", access: "a", refresh: "r", expires: 123 },
    });
  });

  it("writeSeededAuth writes owner-only 0600, forcing the perm on a pre-existing world-readable file", async () => {
    createHarness();
    writeFileSync(authPath(), "{}", { mode: 0o644 });
    chmodSync(authPath(), 0o644);
    expect(statSync(authPath()).mode & 0o777).toBe(0o644);

    await expect(writeSeededAuth({ access: "a", refresh: "r", expires: 1 })).resolves.toBe(true);

    expect(statSync(authPath()).mode & 0o777).toBe(0o600);
    const raw: unknown = JSON.parse(readFileSync(authPath(), "utf8"));
    expect(raw).toEqual({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } });
  });

  it("writeSeededAuth re-reads under the shared auth lock and preserves concurrent auth changes", async () => {
    createHarness();
    writeFileSync(authPath(), JSON.stringify({ openai: { type: "apikey", key: "keep" } }));

    await expect(writeSeededAuth({ access: "a", refresh: "r", expires: 1 })).resolves.toBe(true);

    const raw: unknown = JSON.parse(readFileSync(authPath(), "utf8"));
    expect(raw).toEqual({
      openai: { type: "apikey", key: "keep" },
      anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 },
    });
  });

  it("writeSeededAuth does not overwrite the winner when two starts use stale snapshots", async () => {
    createHarness();
    const first = { access: "first", refresh: "r1", expires: 1 };
    const second = { access: "second", refresh: "r2", expires: 2 };

    await expect(writeSeededAuth(first)).resolves.toBe(true);
    await expect(writeSeededAuth(second)).resolves.toBe(false);

    const raw: unknown = JSON.parse(readFileSync(authPath(), "utf8"));
    expect(raw).toEqual(seedAnthropicAuth({}, first));
  });

  it("writeSeededAuth leaves an existing anthropic credential untouched", async () => {
    createHarness();
    const current = {
      openai: { type: "apikey", key: "keep" },
      anthropic: { type: "oauth", access: "winner", refresh: "winner", expires: 1 },
    };
    writeFileSync(authPath(), JSON.stringify(current));

    await expect(writeSeededAuth({ access: "loser", refresh: "loser", expires: 2 })).resolves.toBe(
      false,
    );

    const raw: unknown = JSON.parse(readFileSync(authPath(), "utf8"));
    expect(raw).toEqual(current);
  });
});
