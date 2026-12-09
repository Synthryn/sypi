import { describe, expect, it } from "vitest";
import { showRuntime } from "../../../../apps/sypi/src/runtime/open.ts";

describe("showRuntime", () => {
  it("shows the runtime already named with its model and effort", async () => {
    const state: { runtime?: { profile: string; model?: string; effort?: string } } = {};
    const real = {
      status: { profile: "Default" },
      models: { current: async () => "fake-model", controls: async () => ({ effort: "high" }) },
    };
    await showRuntime(
      { subscribe: () => () => {} },
      real,
      {
        set: (update) => {
          Object.assign(state, update(state));
        },
      },
      real as never,
    );
    expect(state.runtime).toEqual({ profile: "Default", model: "fake-model", effort: "high" });
  });
});
