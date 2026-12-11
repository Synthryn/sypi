import { describe, expect, it } from "vitest";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { createTerminalSurface } from "../../../../../apps/sypi/src/features/panes/surface.tsx";
import { CONNECTING_SESSION } from "../../../../../apps/sypi/src/runtime/pending.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { folder, PROBE, script } from "./harness.tsx";

/** A pane opened while the runtime is still starting, and the surface after the runtime names its session and folder. */
function surface() {
  const dir = folder();
  const bin = script(dir, "fakegit", PROBE);
  const client = createClientStore();
  client.switchSession(CONNECTING_SESSION);
  const app = createAppStore({ themeId: "default", runtime: undefined });
  const config = createStore(
    testConfig({ panes: { lazygitCommand: bin }, multiplexers: { panes: "off" } }),
  );
  const { host } = createTerminalSurface({
    slots: createSlotRegistry(),
    actions: createActionRegistry(),
    client,
    app,
    config,
  });
  return { client, app, host, dir };
}

describe("panes while the runtime attaches", () => {
  it("keeps a pane opened before the runtime named its session and folder", async () => {
    const { client, app, host, dir } = surface();
    await host.open("lazygit", undefined, undefined, { id: "panes", builtin: true });
    expect(host.store.get().panes).toHaveLength(1);
    client.switchSession("s1");
    app.set((state) => ({ ...state, runtime: { profile: "Default", workspace: dir } }));
    expect(host.store.get().panes).toHaveLength(1);
  });

  it("still closes panes when the session or folder really changes", async () => {
    const { client, app, host, dir } = surface();
    client.switchSession("s1");
    app.set((state) => ({ ...state, runtime: { profile: "Default", workspace: dir } }));
    await host.open("lazygit", undefined, undefined, { id: "panes", builtin: true });
    client.switchSession("s2");
    expect(host.store.get().panes).toHaveLength(0);
    await host.open("lazygit", undefined, undefined, { id: "panes", builtin: true });
    app.set((state) => ({ ...state, runtime: { profile: "Default", workspace: `${dir}/x` } }));
    expect(host.store.get().panes).toHaveLength(0);
  });
});
