import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, type Provider } from "@synthryn/sypi-ai";
import lockfile from "proper-lockfile";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AuthStorage, writeStoredCredentialIfAbsent } from "../src/core/auth-storage.ts";

function noop(): void {
  return undefined;
}

/**
 * Holds the auth-storage lock in a separate OS process for `holdMs`, so a
 * sync `withLock` retry in this process contends against a real other
 * holder rather than racing itself on one thread.
 */
function runLockHolder(
  authPath: string,
  holdMs: number,
): { ready: Promise<void>; done: Promise<void> } {
  const source = `
		import lockfile from "proper-lockfile";
		const release = lockfile.lockSync(${JSON.stringify(authPath)}, { realpath: false });
		process.stdout.write("ready\\n");
		const wait = new Int32Array(new SharedArrayBuffer(4));
		Atomics.wait(wait, 0, 0, ${holdMs});
		release();
	`;
  let markReady: () => void = noop;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const done = new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", source],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes("ready\n")) markReady();
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`lock holder exited ${String(code)}: ${stderr}`));
    });
  });
  return { ready, done };
}

describe("AuthStorage", () => {
  let tempDir: string;
  let authJsonPath: string;

  beforeEach(() => {
    tempDir = join(
      tmpdir(),
      `sypi-test-auth-storage-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });
    authJsonPath = join(tempDir, "auth.json");
  });

  afterEach(() => {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true });
    vi.restoreAllMocks();
  });

  function writeAuthJson(data: Record<string, unknown>): void {
    writeFileSync(authJsonPath, JSON.stringify(data));
  }

  test("reads and resolves stored API-key credentials", async () => {
    const original = process.env.TEST_AUTH_STORAGE_KEY;
    process.env.TEST_AUTH_STORAGE_KEY = "environment-key";
    try {
      writeAuthJson({ anthropic: { type: "api_key", key: "$TEST_AUTH_STORAGE_KEY" } });
      const storage = AuthStorage.create(authJsonPath);
      expect(await storage.read("anthropic")).toEqual({ type: "api_key", key: "environment-key" });
    } finally {
      if (original === undefined) delete process.env.TEST_AUTH_STORAGE_KEY;
      else process.env.TEST_AUTH_STORAGE_KEY = original;
    }
  });

  test("resolves command-backed API-key credentials", async () => {
    writeAuthJson({ anthropic: { type: "api_key", key: "!printf 'command-key'" } });
    const storage = AuthStorage.create(authJsonPath);
    expect(await storage.read("anthropic")).toEqual({ type: "api_key", key: "command-key" });
  });

  test("returns OAuth credentials unchanged", async () => {
    const credential = {
      type: "oauth" as const,
      access: "access-token",
      refresh: "refresh-token",
      expires: Date.now() + 60_000,
    };
    const storage = AuthStorage.inMemory({ anthropic: credential });
    expect(await storage.read("anthropic")).toEqual(credential);
  });

  test("credential-scoped env takes precedence and remains inspectable", async () => {
    writeAuthJson({
      anthropic: {
        type: "api_key",
        key: "$SCOPED_KEY",
        env: { SCOPED_KEY: "scoped-value", REGION: "test-region" },
      },
    });
    const storage = AuthStorage.create(authJsonPath);
    expect(await storage.read("anthropic")).toMatchObject({
      key: "scoped-value",
      env: { SCOPED_KEY: "scoped-value", REGION: "test-region" },
    });
  });

  test("modify persists a credential while preserving unrelated external edits", async () => {
    writeAuthJson({ anthropic: { type: "api_key", key: "old" } });
    const storage = AuthStorage.create(authJsonPath);
    writeAuthJson({
      anthropic: { type: "api_key", key: "old" },
      openai: { type: "api_key", key: "external" },
    });

    await storage.modify("anthropic", async () => ({ type: "api_key", key: "new" }));

    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      anthropic: { type: "api_key", key: "new" },
      openai: { type: "api_key", key: "external" },
    });
  });

  test("modify with undefined leaves the current credential unchanged", async () => {
    writeAuthJson({ anthropic: { type: "api_key", key: "stored" } });
    const storage = AuthStorage.create(authJsonPath);
    expect(await storage.modify("anthropic", async () => undefined)).toEqual({
      type: "api_key",
      key: "stored",
    });
    expect(await storage.read("anthropic")).toEqual({ type: "api_key", key: "stored" });
  });

  test("serializes concurrent modifications", async () => {
    writeAuthJson({});
    const first = AuthStorage.create(authJsonPath);
    const second = AuthStorage.create(authJsonPath);
    await Promise.all([
      first.modify("anthropic", async () => ({ type: "api_key", key: "anthropic-key" })),
      second.modify("openai", async () => ({ type: "api_key", key: "openai-key" })),
    ]);
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      anthropic: { type: "api_key", key: "anthropic-key" },
      openai: { type: "api_key", key: "openai-key" },
    });
  });

  test("reload retries past a lock held by another process instead of reporting corrupt", async () => {
    writeAuthJson({ anthropic: { type: "api_key", key: "held-during-retry" } });
    const holder = runLockHolder(authJsonPath, 60);
    await holder.ready;

    const onCorrupt = vi.fn<(message: string) => void>();
    const storage = AuthStorage.create(authJsonPath, { onCorrupt });
    await holder.done;

    expect(onCorrupt).not.toHaveBeenCalled();
    expect(await storage.read("anthropic")).toEqual({ type: "api_key", key: "held-during-retry" });
  });

  test("write-if-absent uses the auth lock and preserves the first credential", async () => {
    writeAuthJson({ openai: { type: "api_key", key: "keep" } });
    const lockSpy = vi.spyOn(lockfile, "lock");
    const first = { type: "oauth" as const, access: "first", refresh: "r1", expires: 1 };
    const second = { type: "oauth" as const, access: "second", refresh: "r2", expires: 2 };

    await expect(writeStoredCredentialIfAbsent("anthropic", first, authJsonPath)).resolves.toBe(
      true,
    );
    await expect(writeStoredCredentialIfAbsent("anthropic", second, authJsonPath)).resolves.toBe(
      false,
    );

    expect(lockSpy).toHaveBeenCalledWith(authJsonPath, expect.objectContaining({ stale: 30000 }));
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "keep" },
      anthropic: first,
    });
  });

  test("write-if-absent serializes behind an in-flight credential update", async () => {
    writeAuthJson({});
    const storage = AuthStorage.create(authJsonPath);
    let releaseUpdate: (() => void) | undefined;
    let markLocked: (() => void) | undefined;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      releaseUpdate = resolve;
    });
    const update = storage.modify("openai", async () => {
      markLocked?.();
      await hold;
      return { type: "api_key", key: "concurrent" };
    });
    await locked;
    const seed = writeStoredCredentialIfAbsent(
      "anthropic",
      { type: "oauth", access: "seed", refresh: "refresh", expires: 1 },
      authJsonPath,
    );

    releaseUpdate?.();
    await expect(Promise.all([update, seed])).resolves.toEqual([
      { type: "api_key", key: "concurrent" },
      true,
    ]);
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "concurrent" },
      anthropic: { type: "oauth", access: "seed", refresh: "refresh", expires: 1 },
    });
  });

  test("delete removes one credential while preserving others", async () => {
    writeAuthJson({
      anthropic: { type: "api_key", key: "anthropic-key" },
      openai: { type: "api_key", key: "openai-key" },
    });
    const storage = AuthStorage.create(authJsonPath);
    writeAuthJson({
      anthropic: { type: "api_key", key: "anthropic-key" },
      openai: { type: "api_key", key: "openai-key" },
      google: { type: "api_key", key: "external-key" },
    });
    await storage.delete("anthropic");
    await expect(storage.list()).resolves.toEqual([
      { providerId: "openai", type: "api_key" },
      { providerId: "google", type: "api_key" },
    ]);
    expect(await storage.read("anthropic")).toBeUndefined();
    expect(await storage.read("openai")).toEqual({ type: "api_key", key: "openai-key" });
    expect(await storage.read("google")).toEqual({ type: "api_key", key: "external-key" });
  });

  test("in-memory storage implements the same credential-store behavior", async () => {
    const storage = AuthStorage.inMemory({ anthropic: { type: "api_key", key: "initial" } });
    expect(await storage.read("anthropic")).toEqual({ type: "api_key", key: "initial" });
    await storage.modify("anthropic", async () => ({ type: "api_key", key: "updated" }));
    expect(await storage.read("anthropic")).toEqual({ type: "api_key", key: "updated" });
    await storage.delete("anthropic");
    await expect(storage.list()).resolves.toEqual([]);
  });

  test("does not write after lock acquisition failure and recovers on retry", async () => {
    writeAuthJson({ anthropic: { type: "api_key", key: "stored" } });
    const storage = AuthStorage.create(authJsonPath);
    const lockSpy = vi.spyOn(lockfile, "lock").mockRejectedValueOnce(new Error("lock unavailable"));

    await expect(
      storage.modify("openai", async () => ({ type: "api_key", key: "new" })),
    ).rejects.toThrow("lock unavailable");
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      anthropic: { type: "api_key", key: "stored" },
    });

    lockSpy.mockRestore();
    await storage.modify("openai", async () => ({ type: "api_key", key: "new" }));
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      anthropic: { type: "api_key", key: "stored" },
      openai: { type: "api_key", key: "new" },
    });
  });

  test("surfaces a compromised OAuth refresh lock and allows a later retry", async () => {
    const providerId = "oauth-provider";
    writeAuthJson({
      [providerId]: {
        type: "oauth",
        access: "expired-access",
        refresh: "refresh-token",
        expires: 0,
      },
    });
    const storage = AuthStorage.create(authJsonPath);
    const provider: Provider = {
      id: providerId,
      name: "OAuth Provider",
      auth: {
        oauth: {
          name: "OAuth",
          login: async () => {
            throw new Error("not used");
          },
          refresh: async (credential) => ({
            ...credential,
            access: "refreshed-access",
            expires: Date.now() + 60_000,
          }),
          toAuth: async (credential) => ({ apiKey: credential.access }),
        },
      },
      getModels: () => [],
      stream: () => {
        throw new Error("not used");
      },
      streamSimple: () => {
        throw new Error("not used");
      },
    };
    const models = createModels({ credentials: storage });
    models.setProvider(provider);

    const realLock = lockfile.lock.bind(lockfile);
    const lockSpy = vi.spyOn(lockfile, "lock").mockImplementationOnce(async (file, options) => {
      options?.onCompromised?.(new Error("lock compromised"));
      return realLock(file, options);
    });
    await expect(models.getAuth(providerId)).rejects.toMatchObject({ code: "auth" });

    lockSpy.mockRestore();
    await expect(models.getAuth(providerId)).resolves.toMatchObject({
      auth: { apiKey: "refreshed-access" },
    });
  });

  test("reports a null auth file instead of serving it as credentials", async () => {
    writeFileSync(authJsonPath, "null", "utf8");
    const corrupt: string[] = [];
    const storage = AuthStorage.create(authJsonPath, { onCorrupt: (m) => corrupt.push(m) });

    expect(corrupt).toEqual([expect.stringContaining("auth.json is unreadable")]);
    await expect(storage.read("anthropic")).resolves.toBeUndefined();
    await expect(storage.list()).resolves.toEqual([]);
  });

  test("reports an array auth file instead of serving it as credentials", async () => {
    writeFileSync(authJsonPath, "[]", "utf8");
    const corrupt: string[] = [];
    const storage = AuthStorage.create(authJsonPath, { onCorrupt: (m) => corrupt.push(m) });

    expect(corrupt).toEqual([expect.stringContaining("auth.json is unreadable")]);
    await expect(storage.read("anthropic")).resolves.toBeUndefined();
    await expect(storage.list()).resolves.toEqual([]);
  });

  test("does not modify or delete against an unreadable auth file", async () => {
    writeFileSync(authJsonPath, "null", "utf8");
    const storage = AuthStorage.create(authJsonPath);

    await expect(
      storage.modify("anthropic", async () => ({ type: "api_key", key: "new" })),
    ).rejects.toThrow(/does not contain a JSON object/);
    await expect(storage.delete("anthropic")).rejects.toThrow(/does not contain a JSON object/);
    expect(readFileSync(authJsonPath, "utf8")).toBe("null");
  });

  test("rejects entries that are not credential-shaped", async () => {
    writeAuthJson({
      openai: "sk-not-a-credential",
      google: ["api_key"],
      mistral: { type: "api_key", key: 42 },
      cohere: { type: "oauth", access: "token" },
      anthropic: { type: "api_key", key: "kept" },
    });
    const corrupt: string[] = [];
    const storage = AuthStorage.create(authJsonPath, { onCorrupt: (m) => corrupt.push(m) });

    await expect(storage.read("openai")).resolves.toBeUndefined();
    await expect(storage.read("google")).resolves.toBeUndefined();
    await expect(storage.read("mistral")).resolves.toBeUndefined();
    await expect(storage.read("cohere")).resolves.toBeUndefined();
    await expect(storage.read("anthropic")).resolves.toEqual({ type: "api_key", key: "kept" });
    await expect(storage.list()).resolves.toEqual([{ providerId: "anthropic", type: "api_key" }]);
    expect(corrupt).toEqual([expect.stringContaining("openai, google, mistral, cohere")]);
  });

  test("writes preserve entries this version cannot interpret", async () => {
    writeAuthJson({ openai: "sk-not-a-credential", anthropic: { type: "api_key", key: "old" } });
    const storage = AuthStorage.create(authJsonPath);

    await storage.modify("anthropic", async () => ({ type: "api_key", key: "new" }));
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      openai: "sk-not-a-credential",
      anthropic: { type: "api_key", key: "new" },
    });

    await storage.delete("anthropic");
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({
      openai: "sk-not-a-credential",
    });
  });

  test("write-if-absent replaces an entry that is not credential-shaped", async () => {
    writeAuthJson({ anthropic: "sk-not-a-credential" });
    const credential = { type: "oauth" as const, access: "a", refresh: "r", expires: 1 };

    await expect(
      writeStoredCredentialIfAbsent("anthropic", credential, authJsonPath),
    ).resolves.toBe(true);
    expect(JSON.parse(readFileSync(authJsonPath, "utf8"))).toEqual({ anthropic: credential });
  });

  test("does not overwrite malformed auth files", async () => {
    writeAuthJson({ anthropic: { type: "api_key", key: "stored" } });
    const storage = AuthStorage.create(authJsonPath);
    writeFileSync(authJsonPath, "{invalid-json", "utf8");
    await expect(
      storage.modify("openai", async () => ({ type: "api_key", key: "new" })),
    ).rejects.toThrow(/is not valid JSON|Unexpected token|Expected property name/i);
    expect(readFileSync(authJsonPath, "utf8")).toBe("{invalid-json");
  });
});
