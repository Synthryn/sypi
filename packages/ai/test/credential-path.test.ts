import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authPath, resolveApiKey } from "./oauth.ts";

const AGENT_DIR_ENV = "SYPI_CODING_AGENT_DIR";

describe("live-suite credential path", () => {
  let saved: string | undefined;
  let home: string;

  beforeEach(() => {
    saved = process.env[AGENT_DIR_ENV];
    home = mkdtempSync(join(tmpdir(), "sypi-auth-path-"));
  });

  afterEach(() => {
    if (saved === undefined) Reflect.deleteProperty(process.env, AGENT_DIR_ENV);
    else process.env[AGENT_DIR_ENV] = saved;
    rmSync(home, { recursive: true, force: true });
  });

  it("resolves outside the user's home when nothing is configured", async () => {
    Reflect.deleteProperty(process.env, AGENT_DIR_ENV);
    const path = authPath();
    expect(path.startsWith(homedir())).toBe(false);
    expect(path.startsWith(tmpdir())).toBe(true);
    await expect(resolveApiKey("anthropic")).resolves.toBeUndefined();
    // The unconfigured fallback is a name, not a directory - nothing is created.
    expect(existsSync(path)).toBe(false);
  });

  it("reads an api-key credential from the configured home", async () => {
    process.env[AGENT_DIR_ENV] = home;
    writeFileSync(authPath(), JSON.stringify({ anthropic: { type: "api_key", key: "sk-test" } }));
    await expect(resolveApiKey("anthropic")).resolves.toBe("sk-test");
  });

  it("writes a refreshed credential back inside the configured home only", async () => {
    process.env[AGENT_DIR_ENV] = home;
    const credential = {
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      expires: Date.now() + 3_600_000,
    };
    writeFileSync(authPath(), JSON.stringify({ anthropic: credential }));

    await expect(resolveApiKey("anthropic")).resolves.toBe("access-token");

    const storedPath = join(home, "auth.json");
    expect(JSON.parse(readFileSync(storedPath, "utf-8"))).toEqual({ anthropic: credential });
    expect(statSync(storedPath).mode & 0o777).toBe(0o600);
    Reflect.deleteProperty(process.env, AGENT_DIR_ENV);
    expect(existsSync(authPath())).toBe(false);
  });
});
