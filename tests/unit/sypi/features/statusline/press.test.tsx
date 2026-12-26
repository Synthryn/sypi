import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { settingsFeature } from "../../../../../apps/sypi/src/features/settings/index.tsx";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { bareSegment } from "../../../../../apps/sypi/src/features/statusline/press.tsx";
import { themeStudioFeature } from "../../../../../apps/sypi/src/features/themes/index.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { mountFeature } from "../testing.tsx";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** The status line over the real settings page and theme studio, as the app installs them. */
async function mountBar(left: string) {
  const root = mkdtempSync(join(tmpdir(), "sypi-statusline-press-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  const settings = new Settings({ registry: SETTINGS, home, pollMs: 50 });
  const catalog = buildCatalog(builtinThemes());
  const features: readonly Feature[] = [
    settingsFeature({ settings, catalog }),
    themeStudioFeature({ catalog }),
    statusline,
  ];
  const all: Feature = {
    id: "statusline-press",
    install(context) {
      const undo = features.map((feature) => feature.install(context));
      return () => {
        for (const stop of undo.toReversed()) stop();
      };
    },
  };
  const m = await mountFeature(all, ["transcript", "statusline"], {
    settings: { statusline: { left, center: "", right: "" } },
    columns: 120,
    rows: 40,
    before: ({ slots, actions }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      // The app's shipped actions, `theme.set` among them, are in place before any feature.
      const store = createAppStore({ themeId: "synthryn", runtime: undefined });
      registerDefaultActions(actions, { store, catalog, exit: () => undefined });
    },
  });
  cleanups.push(async () => {
    await m.view.unmount();
    settings.close();
    rmSync(root, { recursive: true, force: true });
  });
  return m;
}

describe("pressing a status line segment", () => {
  it("opens the theme picker from the theme's name", async () => {
    const m = await mountBar("theme");
    expect(m.view.frame()).not.toContain("Search themes");
    await m.view.user.press(m.view.getByText("Synthryn Dark"));
    await m.settle();
    expect(m.view.frame()).toContain("Search themes");
    expect(m.view.frame()).toContain("Themes and appearance");
  });
});

it("leaves a bare segment no padding and no corners, which would cut its letters on pixels", () => {
  expect(bareSegment("flex px-2 rounded text-ink").split(/\s+/u).filter(Boolean)).toEqual([
    "flex",
    "text-ink",
  ]);
});
