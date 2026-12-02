import { describe, expect, it } from "vitest";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { ICON_IDS } from "../../../../../apps/sypi/src/theme/tokens.ts";
import { codeEntries } from "../../../../../apps/sypi/src/features/context-menu/items-code.ts";
import { messageEntries } from "../../../../../apps/sypi/src/features/context-menu/items-message.ts";
import { refEntries } from "../../../../../apps/sypi/src/features/context-menu/items-refs.ts";
import { toolEntries } from "../../../../../apps/sypi/src/features/context-menu/items-tool.ts";
import { createPins } from "../../../../../apps/sypi/src/features/context-menu/pins.ts";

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
