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
        getAuth: async () => ({
          auth: { headers: { Authorization: "Bearer subscription-token" } },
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
            peakUtilization: 42,
            rollovers: 0,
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
      modelRuntime: { getAuth: async () => undefined },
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
      modelRuntime: { getAuth: async () => undefined },
    });

    const snapshot = await reader();

    expect(snapshot.providers).toEqual([]);
    expect(snapshot.warning).toBeDefined();
    expect(snapshot.warning).toContain(join(root, "usage-ledger.json"));
  });

  it("keeps a genuinely fresh ledger warning-free", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-usage-runtime-"));
    roots.push(root);
    const reader = createRuntimeUsageSnapshotReader({
      agentDir: root,
      modelRuntime: { getAuth: async () => undefined },
    });

    const snapshot = await reader();

    expect(snapshot.providers).toEqual([]);
    expect(snapshot.warning).toBeUndefined();
  });
});
