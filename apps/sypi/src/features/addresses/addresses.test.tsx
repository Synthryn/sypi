import { describe, expect, it } from "vitest";
import { createActionRegistry } from "../../actions/registry.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { createSlotRegistry } from "../../slots/registry.ts";
import { createAppStore } from "../../state/app-state.ts";
import { createClientStore } from "../../state/client-store.ts";
import { createStore } from "../../state/create-store.ts";
import { testConfig } from "../../testing/settings.ts";
import { ADDRESS_OPEN, addressesFeature } from "./index.tsx";

function install(control: Partial<RuntimeControl>) {
  const config = createStore(testConfig());
  const actions = createActionRegistry();
  addressesFeature({ control: control as RuntimeControl }).install({
    slots: createSlotRegistry(),
    client: createClientStore({ schedule: () => () => undefined }),
    app: createAppStore({ themeId: config.get().theme.id, runtime: undefined }),
    config,
    actions,
  });
  return actions;
}

describe("Open address", () => {
  it("reads the typed address from the runtime, with or without the leading @", async () => {
    const asked: string[] = [];
    const actions = install({
      readAddress: async (address) => (asked.push(address), { ok: true, text: "two peers" }),
    });
    expect(await actions.run(ADDRESS_OPEN, "agents/peers")).toEqual({ ok: true });
    expect(await actions.run(ADDRESS_OPEN, "@jobs")).toEqual({ ok: true });
    expect(asked).toEqual(["@agents/peers", "@jobs"]);
  });

  it("reports the runtime's reason and refuses without a runtime", async () => {
    const refused = install({ readAddress: async () => ({ ok: false, reason: "no such job" }) });
    expect(await refused.run(ADDRESS_OPEN, "@jobs/x")).toEqual({
      ok: false,
      reason: "Not read: no such job",
    });
    const alone = install({});
    expect(await alone.run(ADDRESS_OPEN, "@jobs")).toMatchObject({ ok: false });
  });
});
