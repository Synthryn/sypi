import { afterEach, describe, expect, it } from "vitest";
import {
  pluginProviders,
  providerOf,
  setPluginProviders,
} from "../../../../apps/sypi/src/runtime/roles.ts";

afterEach(() => setPluginProviders([]));

const fills = (id: string, role: "goal-control" | "memory-store", enabled?: boolean) => ({
  id,
  ...(enabled === undefined ? {} : { enabled }),
  provides: [{ role, command: `${id}-cmd` }],
});

describe("provider roles", () => {
  it("does not notify when the listing changes nothing (listing and notifying would loop at idle)", () => {
    setPluginProviders([fills("tracker", "goal-control")]);
    let notified = 0;
    const stop = pluginProviders.subscribe(() => notified++);
    setPluginProviders([fills("tracker", "goal-control")]);
    expect(notified).toBe(0);
    setPluginProviders([fills("tracker", "memory-store")]);
    expect(notified).toBe(1);
    stop();
  });

  it("resolves the installed package filling a role, and nothing for a role nobody fills", () => {
    setPluginProviders([fills("tracker", "goal-control")]);
    expect(providerOf("goal-control")).toMatchObject({
      package: "tracker",
      command: "tracker-cmd",
    });
    expect(providerOf("memory-store")).toBeUndefined();
  });

  it("has no provider while nothing is installed", () => {
    expect(providerOf("goal-control")).toBeUndefined();
  });

  it("takes the first package by id when two fill a role, and skips a disabled one", () => {
    setPluginProviders([fills("zeta", "goal-control"), fills("alpha", "goal-control")]);
    expect(providerOf("goal-control")?.package).toBe("alpha");
    setPluginProviders([fills("zeta", "goal-control"), fills("alpha", "goal-control", false)]);
    expect(providerOf("goal-control")?.package).toBe("zeta");
  });
});
