import { describe, expect, it } from "vitest";
import drift, {
  candidateOp,
  DetourCounter,
  parseDecision,
  readDriftConfig,
  registerDrift,
} from "./index.js";

type CheapResult =
  | { status: "ok"; text: string }
  | { status: "unavailable"; reason: "provider" | "budget" | "disabled" | "cancelled" | "failed" };
type DriverContext = {
  hasUI: boolean;
  readScopedSettings: () => Record<string, unknown>;
  cheapQuery: () => Promise<CheapResult>;
  sessionManager: { getEntries: () => unknown[] };
};
type Handler = (event: Record<string, unknown>, ctx: DriverContext) => unknown;
type DriftExtensionApi = Parameters<typeof registerDrift>[0];

function eventDriverApi(api: { on: (event: string, handler: Handler) => void }): DriftExtensionApi {
  // Drift only registers event handlers; the fixture provides that narrow host surface.
  return api as unknown as DriftExtensionApi;
}

function createDriver(settings: Record<string, unknown> = {}) {
  const handlers = new Map<string, Handler[]>();
  const ctx: DriverContext = {
    hasUI: true,
    readScopedSettings: () => settings,
    cheapQuery: async () => ({ status: "unavailable", reason: "provider" }),
    sessionManager: { getEntries: () => [{ message: { role: "user", content: "change config" } }] },
  };
  const pi = {
    on: (event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  };
  return {
    ctx,
    async emit(event: string, payload: Record<string, unknown>) {
      const result = await Promise.all(
        (handlers.get(event) ?? []).map((handler) => handler(payload, ctx)),
      );
      return result[0];
    },
    pi,
  };
}

describe("sypi-drift", () => {
  it("reads host scoped settings and refuses malformed values", () => {
    expect(readDriftConfig(createDriver().ctx)).toMatchObject({ classifier: false, detour: true });
    expect(
      readDriftConfig(
        createDriver({ classifier: true, detourThreshold: -1, night: { start: 24, end: 2 } }).ctx,
      ),
    ).toMatchObject({ classifier: true, detourThreshold: 12, night: { start: 22, end: 7 } });
  });

  it("uses host-owned query and fails open for coarse unavailable, budget, and malformed redacted output", async () => {
    const queries: readonly DriverContext["cheapQuery"][] = [
      async () => ({ status: "unavailable", reason: "provider" }),
      async () => ({ status: "unavailable", reason: "budget" }),
      async () => ({ status: "ok", text: "[redacted]" }),
    ];
    for (const query of queries) {
      const driver = createDriver({ classifier: true, night: false });
      driver.ctx.cheapQuery = query;
      registerDrift(eventDriverApi(driver.pi), () => new Date(2026, 6, 19, 12, 0).getTime());
      expect(
        await driver.emit("tool_call", { toolName: "edit", input: { path: "a.ts" } }),
      ).toBeUndefined();
    }
  });

  it("blocks only host-redacted valid clarification and never runs headless", async () => {
    const driver = createDriver({ classifier: true, night: false });
    driver.ctx.cheapQuery = async () => ({
      status: "ok",
      text: '{"needQuestion":true,"question":"[redacted] target?"}',
    });
    registerDrift(eventDriverApi(driver.pi), () => new Date(2026, 6, 19, 12, 0).getTime());
    await expect(
      driver.emit("tool_call", { toolName: "edit", input: { path: "a.ts" } }),
    ).resolves.toMatchObject({
      block: true,
      reason: expect.stringContaining("[redacted] target?"),
    });

    const headless = createDriver({ classifier: true, night: false });
    let calls = 0;
    headless.ctx.hasUI = false;
    headless.ctx.cheapQuery = async () => {
      calls += 1;
      return { status: "ok", text: '{"needQuestion":true,"question":"ask"}' };
    };
    registerDrift(eventDriverApi(headless.pi));
    expect(
      await headless.emit("tool_call", { toolName: "edit", input: { path: "a.ts" } }),
    ).toBeUndefined();
    expect(calls).toBe(0);
  });

  it("rate-limits a deterministic detour nudge and resets after successful progress", async () => {
    const driver = createDriver({ detourThreshold: 2, night: false });
    drift(eventDriverApi(driver.pi));
    expect(
      await driver.emit("tool_result", { toolName: "read", input: {}, content: [] }),
    ).toBeUndefined();
    await expect(
      driver.emit("tool_result", { toolName: "read", input: {}, content: [] }),
    ).resolves.toMatchObject({
      content: [expect.objectContaining({ text: expect.stringContaining("drift check") })],
    });
    expect(
      await driver.emit("tool_result", { toolName: "edit", input: {}, content: [] }),
    ).toBeUndefined();
    expect(
      await driver.emit("tool_result", { toolName: "read", input: {}, content: [] }),
    ).toBeUndefined();
  });

  it("keeps candidate and counter behavior deterministic", () => {
    expect(candidateOp("bash", { command: "rm -rf build" })?.label).toContain("rm -rf");
    expect(candidateOp("read", {})).toBeUndefined();
    expect(parseDecision('{"needQuestion":false,"question":""}')).toEqual({
      needQuestion: false,
      question: "",
    });
    const counter = new DetourCounter();
    counter.record("read", {});
    counter.record("grep", {});
    expect(counter.crossed(2)).toBe(true);
    counter.record("edit", {});
    expect(counter.value).toBe(0);
  });
});
