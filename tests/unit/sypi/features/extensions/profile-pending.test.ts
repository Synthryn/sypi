import { describe, expect, it } from "vitest";
import { createPluginProfile } from "../../../../../apps/sypi/src/features/extensions/profile.ts";
import {
  pendingPluginProfile,
  unavailablePluginProfile,
  type PluginProfileSource,
} from "../../../../../apps/sypi/src/runtime/plugin-profile.ts";
import { noPluginViews } from "../../../../../apps/sypi/src/runtime/plugin-views.ts";
import { extensionOpsConfig } from "../../../../../apps/sypi/src/config/domains/extension-ops.ts";

const ops = () => extensionOpsConfig((setting) => setting.default);

describe("the plugin settings while the runtime starts", () => {
  it("is pending, not failed, until the runtime answers, then loads", async () => {
    let source: PluginProfileSource = pendingPluginProfile();
    const profile = createPluginProfile(
      {
        ...unavailablePluginProfile(),
        order: () => source.order(),
        layout: () => source.layout(),
        tools: () => source.tools(),
      },
      noPluginViews,
      ops,
    );
    await profile.load();
    expect(profile.state.get()).toMatchObject({ pending: true, error: undefined, loaded: false });
    source = {
      ...unavailablePluginProfile(),
      order: () => Promise.resolve({ ok: true, order: [], conflicts: [] }),
      layout: () => Promise.resolve({ ok: true, layout: [] }),
      tools: () => Promise.resolve({ ok: true, tools: [] }),
    };
    await profile.load();
    expect(profile.state.get()).toMatchObject({ pending: false, error: undefined, loaded: true });
  });

  it("still says so when the runtime really offers no profile settings", async () => {
    const profile = createPluginProfile(unavailablePluginProfile(), noPluginViews, ops);
    await profile.load();
    expect(profile.state.get()).toMatchObject({ pending: false, loaded: true });
    expect(profile.state.get().error).toContain("does not expose");
  });
});
