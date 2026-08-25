import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthStorageCorruptionError } from "../src/core/auth-storage.ts";
import {
  createProtectedAuthStore,
  PROTECTED_AUTH_DATABASE,
  ProtectedAuthStore,
} from "../src/core/protected-auth-store.ts";

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-protected-auth-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function apiKey(key: string): { readonly type: "api_key"; readonly key: string } {
  return { type: "api_key", key };
}

describe("protected local auth store", () => {
  it("migrates only current state auth data into a 0600 SQLite database", async () => {
    const root = tempRoot();
    const agentDir = join(root, "state");
    mkdirSync(agentDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ anthropic: apiKey("secret") }), {
      mode: 0o600,
    });
    const foreign = join(root, ".pi", "auth.json");
    mkdirSync(join(root, ".pi"), { recursive: true });
    writeFileSync(foreign, JSON.stringify({ foreign: apiKey("foreign-secret") }), { mode: 0o600 });

    const store = await ProtectedAuthStore.open(agentDir);
    try {
      expect(await store.read("anthropic")).toEqual(apiKey("secret"));
      expect(await store.read("foreign")).toBeUndefined();
      expect(readFileSync(join(agentDir, "auth.json"), "utf-8")).toBe("{}");
      expect(readFileSync(foreign, "utf-8")).toContain("foreign-secret");
      expect(statSync(agentDir).mode & 0o777).toBe(0o700);
      expect(statSync(join(agentDir, PROTECTED_AUTH_DATABASE)).mode & 0o777).toBe(0o600);
    } finally {
      store.close();
    }
  });

  it("round-trips API and OAuth-shaped credentials without a keyring", async () => {
    const agentDir = join(tempRoot(), "state");
    const store = await ProtectedAuthStore.open(agentDir);
    try {
      await store.modify("anthropic", async () => apiKey("key-1"));
      await store.modify("oauth", async () => ({
        type: "oauth",
        access: "access",
        refresh: "refresh",
        expires: 1,
      }));

      expect(await store.read("anthropic")).toEqual(apiKey("key-1"));
      expect(await store.read("oauth")).toEqual({
        type: "oauth",
        access: "access",
        refresh: "refresh",
        expires: 1,
      });
      expect(await store.list()).toEqual([
        { providerId: "anthropic", type: "api_key" },
        { providerId: "oauth", type: "oauth" },
      ]);
      await store.delete("anthropic");
      expect(await store.read("anthropic")).toBeUndefined();
      expect(existsSync(join(agentDir, "auth.json"))).toBe(false);
    } finally {
      store.close();
    }
  });

  it("selects SQLite for the default state path and retains explicit host paths as files", async () => {
    const agentDir = join(tempRoot(), "state");
    vi.stubEnv("SYPI_CODING_AGENT_DIR", agentDir);
    const defaultStore = await createProtectedAuthStore();
    try {
      expect(defaultStore).toBeInstanceOf(ProtectedAuthStore);
      await defaultStore.modify("anthropic", async () => apiKey("key-2"));
      expect(existsSync(join(agentDir, PROTECTED_AUTH_DATABASE))).toBe(true);
    } finally {
      if (defaultStore instanceof ProtectedAuthStore) defaultStore.close();
    }

    const hostPath = join(tempRoot(), "host-auth.json");
    const hostStore = await createProtectedAuthStore(hostPath);
    await hostStore.modify("anthropic", async () => apiKey("key-3"));
    expect(JSON.parse(readFileSync(hostPath, "utf-8"))).toEqual({ anthropic: apiKey("key-3") });
  });

  it("fails closed when an active profile auth file is malformed", async () => {
    const root = tempRoot();
    const authPath = join(root, "profile", "auth.json");
    mkdirSync(join(root, "profile"), { recursive: true });
    writeFileSync(authPath, "{not-json", { mode: 0o600 });

    await expect(createProtectedAuthStore(authPath)).rejects.toBeInstanceOf(
      AuthStorageCorruptionError,
    );
  });

  it("falls back to SyPi-owned file storage when node SQLite is unavailable", async () => {
    const agentDir = join(tempRoot(), "state");
    vi.stubEnv("SYPI_CODING_AGENT_DIR", agentDir);
    vi.resetModules();
    vi.doMock("node:sqlite", () => {
      throw new Error("node SQLite unavailable");
    });
    try {
      const { createProtectedAuthStore: createFallbackStore } =
        await import("../src/core/protected-auth-store.ts");
      const store = await createFallbackStore();
      await store.modify("anthropic", async () => apiKey("key-4"));

      expect(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8"))).toEqual({
        anthropic: apiKey("key-4"),
      });
      expect(existsSync(join(agentDir, PROTECTED_AUTH_DATABASE))).toBe(false);
    } finally {
      vi.doUnmock("node:sqlite");
      vi.resetModules();
    }
  });

  it("uses Bun SQLite when node SQLite is unavailable", async () => {
    const agentDir = join(tempRoot(), "state");
    vi.stubEnv("SYPI_CODING_AGENT_DIR", agentDir);
    vi.resetModules();
    vi.doMock("node:sqlite", () => {
      throw new Error("node SQLite unavailable");
    });
    const calls: string[] = [];
    // Mirrors the real bun:sqlite surface, not a narrower shim: `run` executes a
    // statement, `query` prepares one, and only `setCustomSQLite` is static.
    class BunDatabase {
      constructor(path: string) {
        calls.push(`open:${path}`);
        writeFileSync(path, "", { mode: 0o600 });
      }

      run(sql: string): void {
        calls.push(`run:${sql}`);
      }

      query(sql: string): {
        run(): void;
        get(): undefined;
        all(): readonly Record<string, unknown>[];
      } {
        calls.push(`query:${sql}`);
        return { run: () => undefined, get: () => undefined, all: () => [] };
      }

      loadExtension(path: string): void {
        calls.push(`loadExtension:${path}`);
      }

      close(): void {
        calls.push("close");
      }
    }
    vi.doMock("bun:sqlite", () => ({ Database: BunDatabase }));
    try {
      const { ProtectedAuthStore: BunProtectedAuthStore } =
        await import("../src/core/protected-auth-store.ts");
      const store = await BunProtectedAuthStore.open(agentDir);
      store.close();
      expect(calls).toContain(`open:${join(agentDir, PROTECTED_AUTH_DATABASE)}`);
      expect(calls.some((call) => call.startsWith("run:CREATE TABLE"))).toBe(true);
      expect(calls).toContain("close");
    } finally {
      vi.doUnmock("node:sqlite");
      vi.doUnmock("bun:sqlite");
      vi.resetModules();
    }
  });
});
