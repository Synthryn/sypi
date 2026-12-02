import { expect, it } from "vitest";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { defaultCatalog } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  commandMetaOf,
  syncCommands,
} from "../../../../../apps/sypi/src/features/plugin-views/commands.ts";
import {
  commandRecord,
  fakeViews,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

const config = testConfig({ pluginViews: { hiddenCommands: "" } });
const setup = (names: readonly string[], meta = commandMetaOf([])) => {
  const fake = fakeViews();
  fake.set({ records: names.map((name) => commandRecord("pkg", name)) });
  const actions = createActionRegistry();
  actions.register({ id: "core.theme", title: "Theme", slash: ["theme"], run: () => undefined });
  syncCommands(fake.views, actions, () => config.pluginViews, meta);
  return actions;
};

it("a package command takes the icon and aliases its manifest gives it", () => {
  const meta = commandMetaOf([
    { id: "pkg", commands: [{ name: "memory-list", icon: "memory", aliases: ["memory"] }] },
  ]);
  const action = setup(["memory-list"], meta).get("plugin.command.pkg.memory-list");
  expect(action?.icon).toBe("memory");
  expect(action?.slash).toEqual(["memory-list", "memory"]);
});

it("an alias another command answers to, or a familiar core alias, stays with that command", () => {
  const meta = commandMetaOf([
    { id: "pkg", commands: [{ name: "themes", aliases: ["theme", "exit", "mine"] }] },
  ]);
  expect(setup(["themes"], meta).get("plugin.command.pkg.themes")?.slash).toEqual([
    "themes",
    "mine",
  ]);
});

it("a command with no icon shows the generic command glyph through the catalog", () => {
  const actions = setup(["plain"]);
  expect(actions.get("plugin.command.pkg.plain")?.icon).toBeUndefined();
  const [resolved] = defaultCatalog(testConfig()).actions;
  expect(resolved?.icon).toBeDefined();
});
