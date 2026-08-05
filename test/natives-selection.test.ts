/**
 * selectNative: the settle-once seam between a probe and its declared
 * fallback. Injected probe results keep the green gate independent of the
 * machine's credential store, sockets, native addons, and child processes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  degradationNotice,
  NATIVE_DEPENDENCIES,
  nativeSelectionReports,
  resetNativeSelections,
  selectNative,
  type NativeProbe,
} from "../packages/coding-agent/src/core/natives.ts";
import { nativeSelectionStatuses } from "../packages/coding-agent/src/core/native-selection-status.ts";
import type * as SqliteModule from "../packages/coding-agent/src/core/sqlite.ts";

// The one default-runner path below probes sqlite for real; stub its backend so
// the green gate never depends on the machine's sqlite runtime.
vi.mock("../packages/coding-agent/src/core/sqlite.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof SqliteModule>();
  return {
    ...actual,
    openSqlite: async () => {
      throw new Error("the sqlite probe backend is stubbed out");
    },
  };
});

function result(status: NativeProbe["status"]): NativeProbe {
  return { id: "sqlite", status, exercised: "the injected adapter" };
}

describe("core/natives selection", () => {
  afterEach(() => {
    resetNativeSelections();
  });

  it("declares a fallback for every dependency", () => {
    for (const dependency of NATIVE_DEPENDENCIES) {
      expect(dependency.powers.length, dependency.id).toBeGreaterThan(0);
      expect(dependency.fallbackEffect.length, dependency.id).toBeGreaterThan(0);
      expect(dependency.fallback === "none", dependency.id).toBe(dependency.kind === "pure-js");
    }
  });

  it("selects the real path when the probe passes", async () => {
    const selection = await selectNative("sqlite", async () => result("ok"));
    expect(selection.available).toBe(true);
    expect(selection.probe.status).toBe("ok");
    expect(selection.notice).toBeUndefined();
  });

  it("selects the fallback with the declared notice when the probe degrades", async () => {
    const selection = await selectNative("keyring", async () => ({
      id: "keyring",
      status: "degraded",
      exercised: "the injected adapter",
    }));
    expect(selection.available).toBe(false);
    expect(selection.probe.status).toBe("degraded");
    expect(selection.notice).toBe(
      "natives: passwords in the OS credential store unavailable - " +
        "connections that need a stored password refuse, and say why",
    );
  });

  it("does not cache an injected probe result", async () => {
    let calls = 0;
    const probe = async (): Promise<NativeProbe> => {
      calls += 1;
      return result(calls === 1 ? "failed" : "ok");
    };
    const first = selectNative("sqlite", probe);
    expect((await first).available).toBe(false);
    expect(calls).toBe(1);
    const second = selectNative("sqlite", probe);
    expect(second).not.toBe(first);
    expect(calls).toBe(2);
    expect((await second).available).toBe(true);
  });

  it("caches the default runner and probes again after reset", async () => {
    const first = selectNative("sqlite");
    expect(selectNative("sqlite")).toBe(first);
    await first;

    resetNativeSelections();

    const second = selectNative("sqlite");
    expect(second).not.toBe(first);
    await second;
  });

  it("turns a thrown probe into the declared fallback", async () => {
    const selection = await selectNative("sqlite", async () => {
      throw new Error("adapter failed");
    });

    expect(selection.available).toBe(false);
    expect(selection.probe).toEqual({
      id: "sqlite",
      status: "failed",
      exercised: "the probe itself",
      detail: "adapter failed",
    });
    expect(selection.notice).toBe(
      "natives: on-disk stores unavailable - stores that need a database refuse to open",
    );
  });

  it("reports the layer selected by an actual request without another probe", async () => {
    let calls = 0;
    await selectNative("sqlite-vec", async () => {
      calls += 1;
      return {
        id: "sqlite-vec",
        status: "degraded",
        exercised: "the injected adapter",
        detail: "vec0 is absent",
      };
    });

    expect(calls).toBe(1);
    expect(nativeSelectionReports()).toEqual([
      {
        id: "sqlite-vec",
        status: "degraded",
        layer: "pure-js",
        detail: "vec0 is absent",
      },
    ]);
    expect(calls).toBe(1);
  });

  it("shares a settled fallback with package diagnostics without another probe", async () => {
    let calls = 0;
    await selectNative("sqlite-vec", async () => {
      calls += 1;
      return {
        id: "sqlite-vec",
        status: "degraded",
        exercised: "the injected adapter",
      };
    });

    expect(nativeSelectionStatuses()).toEqual([
      {
        id: "sqlite-vec",
        status: "degraded",
        layer: "pure-js",
      },
    ]);
    expect(calls).toBe(1);
  });

  it("forgets diagnostics with the selection cache", async () => {
    await selectNative("sqlite", async () => result("ok"));
    expect(nativeSelectionReports()).toHaveLength(1);

    resetNativeSelections();

    expect(nativeSelectionReports()).toEqual([]);
  });

  it("refuses an unregistered id", () => {
    expect(() => selectNative("no-such-dependency")).toThrow(/no native dependency/u);
  });

  it("has no notice when the dependency worked", () => {
    expect(degradationNotice(result("ok"))).toBeUndefined();
  });
});
