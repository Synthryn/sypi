import { expect, it } from "vitest";
import { composerGhostText } from "../../../../../apps/sypi/src/config/domains/plugin-ghost.ts";
import { pluginGhostFeature } from "../../../../../apps/sypi/src/features/plugin-ghost/index.ts";
import {
  delivery,
  fakeViews,
  viewRecord,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { panelDeliveries } from "../../../../../apps/sypi/src/features/plugin-views/status.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { testSettings } from "../../../../../apps/sypi/src/testing/settings.ts";

const suggestion = (text: string, revision = "1") =>
  delivery({
    deliveryId: `ghost-${revision}`,
    packageId: "prompt-suggest",
    viewId: "prompt-suggest",
    revision,
    root: { kind: "text", nodeId: "suggestion", text },
  });

function setup() {
  const fake = fakeViews();
  fake.set({ records: [viewRecord("prompt-suggest", "prompt-suggest", "composer-ghost")] });
  const app = createAppStore({ themeId: "t", runtime: undefined });
  const settings = testSettings();
  const stop = pluginGhostFeature({ views: fake.views, settings }).install({ app } as never);
  return { fake, app, settings, stop };
}

it("keeps the composer's suggestion as the package publishes it and withdraws it when blank", () => {
  const { fake, app, stop } = setup();
  expect(app.get().composerGhost ?? "").toBe("");
  fake.set({ deliveries: [suggestion("  run   the tests ")] });
  expect(app.get().composerGhost).toBe("run the tests");
  fake.set({ deliveries: [suggestion("run the tests"), suggestion("", "2")] });
  expect(app.get().composerGhost).toBe("");
  stop();
});

it("is not a panel, and offers nothing while the setting is off", () => {
  const { fake, app, settings, stop } = setup();
  fake.set({ deliveries: [suggestion("run the tests")] });
  expect(panelDeliveries(fake.views)).toEqual([]);
  expect(settings.set(composerGhostText, false).ok).toBe(true);
  expect(app.get().composerGhost).toBe("");
  expect(settings.set(composerGhostText, true).ok).toBe(true);
  expect(app.get().composerGhost).toBe("run the tests");
  stop();
});
