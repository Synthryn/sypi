import { describe, expect, it } from "vitest";
import { createActionRegistry } from "../../actions/registry.ts";
import { createAppStore } from "../../state/app-state.ts";
import { createClientStore } from "../../state/client-store.ts";
import { testConfig } from "../../testing/settings.ts";
import { ICON_IDS } from "../../theme/tokens.ts";
import { codeEntries } from "./items-code.ts";
import { messageEntries } from "./items-message.ts";
import { refEntries } from "./items-refs.ts";
import { toolEntries } from "./items-tool.ts";
import { createPins } from "./pins.ts";

describe("built-in menu entries", () => {
  it("each carry an icon of the icon set", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const actions = createActionRegistry();
    const app = createAppStore({
      themeId: "dark",
      runtime: { profile: "Default", workspace: "/w" },
    });
    const entries = [
      ...messageEntries({ client, actions, pins: createPins() }),
      ...toolEntries(client, actions),
      ...codeEntries({ client, actions }),
      ...refEntries({ client, app, actions, config: () => testConfig(), save: () => undefined }),
    ];
    expect(entries.length).toBeGreaterThanOrEqual(21);
    for (const entry of entries) {
      expect(ICON_IDS, entry.id).toContain(entry.icon);
    }
  });
});
