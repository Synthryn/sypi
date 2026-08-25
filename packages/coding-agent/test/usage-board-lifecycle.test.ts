import { describe, expect, it, vi } from "vitest";
import { createUsageBoardLifecycle } from "../src/core/usage-board-lifecycle.ts";

describe("createUsageBoardLifecycle", () => {
  it("refreshes once, exposes pending state, then repaints settled data", async () => {
    let resolve: ((value: string) => void) | undefined;
    const pending = new Promise<string>((complete) => {
      resolve = complete;
    });
    const requestRender = vi.fn<() => void>();
    const refresh = vi.fn<() => Promise<string>>(() => pending);
    const lifecycle = createUsageBoardLifecycle({ initial: "stale", refresh, requestRender });

    const first = lifecycle.refresh();
    expect(first).toBeDefined();
    expect(lifecycle.isRefreshing()).toBe(true);
    expect(lifecycle.current()).toBe("stale");
    expect(lifecycle.refresh()).toBeUndefined();
    expect(refresh).toHaveBeenCalledOnce();
    expect(requestRender).toHaveBeenCalledOnce();

    if (resolve === undefined) throw new Error("usage-board: missing refresh resolver");
    resolve("fresh");
    await first;

    expect(lifecycle.isRefreshing()).toBe(false);
    expect(lifecycle.current()).toBe("fresh");
    expect(lifecycle.refreshError()).toBeUndefined();
    expect(requestRender).toHaveBeenCalledTimes(2);
  });

  it("keeps prior data and reports a failed refresh", async () => {
    const requestRender = vi.fn<() => void>();
    const lifecycle = createUsageBoardLifecycle({
      initial: "durable",
      refresh: async (): Promise<string> => Promise.reject(new Error("offline")),
      requestRender,
    });

    await lifecycle.refresh();

    expect(lifecycle.current()).toBe("durable");
    expect(lifecycle.isRefreshing()).toBe(false);
    expect(lifecycle.refreshError()).toBe("offline");
    expect(requestRender).toHaveBeenCalledTimes(2);
  });
});
