import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntimeUsageSnapshotReader } from "../src/core/usage-runtime.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

describe("createRuntimeUsageSnapshotReader", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it("owns provider usage without a root duplicate", () => {
    expect(existsSync(join(ROOT, "core/usage.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "core/usage-ledger.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/usage-runtime.ts"))).toBe(true);
  });

  it("refreshes package-owned provider state before exposing a public snapshot", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ five_hour: { utilization: 42, resets_at: "2026-08-01T12:00:00Z" } }),
        ),
    );
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: {
        checkAuth: async () => ({ type: "oauth" as const }),
        getAuth: async () => ({
          auth: {
            apiKey: "sk-ant-oat-subscription-token",
            headers: { Authorization: "Bearer subscription-token" },
          },
        }),
      },
      fetchImpl,
      now: () => Date.parse("2026-08-01T10:00:00Z"),
    });

    expect((await reader()).providers).toEqual([]);
    const snapshot = await reader({ refresh: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(snapshot.providers).toEqual([
      {
        id: "anthropic",
        label: "Anthropic",
        observedAt: Date.parse("2026-08-01T10:00:00Z"),
        items: [
          {
            kind: "window",
            name: "fiveHour",
            utilization: 42,
            resetsAt: Date.parse("2026-08-01T12:00:00Z"),
            stale: false,
            expired: false,
          },
        ],
      },
    ]);
  });

  it("does not request provider usage without a bearer credential", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    const fetchImpl = vi.fn<typeof fetch>();
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: { checkAuth: async () => undefined, getAuth: async () => undefined },
      fetchImpl,
    });

    expect((await reader({ refresh: true })).providers).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("warns on a corrupt ledger instead of reporting it as zero usage", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "usage-ledger.json"), "{ not json", "utf-8");
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: { checkAuth: async () => undefined, getAuth: async () => undefined },
    });

    const snapshot = await reader();

    expect(snapshot.providers).toEqual([]);
    expect(snapshot.warning).toBeDefined();
    expect(snapshot.warning).toContain(join(root, "usage-ledger.json"));
  });

  it("does not expose cached usage for an unconfigured provider", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    writeFileSync(
      join(root, "usage-ledger.json"),
      JSON.stringify({
        providers: {
          anthropic: {
            windows: { fiveHour: { utilization: 42, observedAt: 1_000 } },
          },
        },
      }),
      "utf-8",
    );
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: { checkAuth: async () => undefined, getAuth: async () => undefined },
      now: () => 2_000,
    });

    expect((await reader()).providers).toEqual([]);
  });

  it("fails the refresh when the provider answers non-ok", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: {
        checkAuth: async () => ({ type: "oauth" as const }),
        getAuth: async () => ({ auth: { headers: { Authorization: "Bearer expired" } } }),
      },
      fetchImpl: async () => new Response("", { status: 401 }),
    });

    await expect(reader({ refresh: true })).rejects.toThrow("run /login anthropic");
  });

  it("takes the ledger levels and window filter from the profile", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    mkdirSync(join(root, "profiles"), { recursive: true });
    writeFileSync(
      join(root, "profiles", "trusted.json"),
      JSON.stringify({
        usageLedger: { windows: ["sevenDay"], warn: 50, critical: 60, freshnessMs: 1 },
      }),
      "utf-8",
    );
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: {
        checkAuth: async () => ({ type: "oauth" as const }),
        getAuth: async () => ({ auth: { headers: { Authorization: "Bearer token" } } }),
      },
      profile: { cwd: root, agentDir: root, projectTrusted: false },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            five_hour: { utilization: 42 },
            seven_day: { utilization: 11 },
          }),
        ),
      now: () => Date.parse("2026-08-01T10:00:00Z"),
    });

    const snapshot = await reader({ refresh: true });

    expect(snapshot.warnAt).toBe(50);
    expect(snapshot.criticalAt).toBe(60);
    expect(snapshot.freshnessMs).toBe(1);
    expect(snapshot.providers[0]?.items.map((item) => item.name)).toEqual(["sevenDay"]);
  });

  it("keeps a genuinely fresh ledger warning-free", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: { checkAuth: async () => undefined, getAuth: async () => undefined },
    });

    const snapshot = await reader();

    expect(snapshot.providers).toEqual([]);
    expect(snapshot.warning).toBeUndefined();
  });
});
