import { render } from "@synthryn/sytui/testing";
import { afterEach, describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../../apps/sypi/src/app.tsx";
import { CompletionList } from "../../../../../apps/sypi/src/features/composer/completion-list.tsx";
import { pathCandidates } from "../../../../../apps/sypi/src/features/composer/providers.ts";
import { FEATURES } from "../../../../../apps/sypi/src/features/all.ts";
import { installFeatures } from "../../../../../apps/sypi/src/features/index.ts";
import { fixtureSession } from "../../../../../apps/sypi/src/runtime/fixture.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { applyIconPack } from "../../../../../apps/sypi/src/theme/icons/apply.ts";
import { BUILTIN_ICON_PACKS } from "../../../../../apps/sypi/src/theme/icons/packs.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanups.splice(0).toReversed()) await step();
});

async function mountApp() {
  const configStore = createStore(testConfig());
  const client = createClientStore();
  const store = createAppStore({ themeId: configStore.get().theme.id, runtime: undefined });
  const session = fixtureSession("tools", "/work", client, { autoApproveMs: false });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const slots = createSlotRegistry();
  const undo = installFeatures(
    { slots, client, app: store, config: configStore, actions },
    FEATURES,
  );
  const theme = catalog.get(configStore.get().theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const view = await render(
    <App store={store} catalog={catalog} config={configStore} actions={actions} slots={slots} />,
    { columns: 120, rows: 36, tailwind: { theme: tailwindThemeCss(theme) } },
  );
  cleanups.push(async () => {
    undo();
    await session.close();
    client.dispose();
    await view.unmount();
  });
  // The fixture plays in real time; the read card arrives with the todos or after them.
  await eventually(async () => {
    await view.user.advanceTime(20);
    expect(view.frame(), "the todos").toContain("Todos");
    expect(view.frame(), "the read card").toContain("\u25b8 \u2261 read");
  });
  return { view, configStore };
}

describe("icon packs in the drawn client", () => {
  it("switching the pack redraws todos, tool cards and the rest, and switching back restores them", async () => {
    const { view, configStore } = await mountApp();
    expect(view.frame()).toContain("\u25ba Read src/app.ts");
    expect(view.frame()).toContain("\u25b8 \u2261 read");
    configStore.set(testConfig({ appearance: { icons: "ascii" } }));
    await view.user.advanceTime(50);
    expect(view.frame()).toContain("[~] Read src/app.ts");
    expect(view.frame()).not.toContain("\u25ba Read src/app.ts");
    configStore.set(testConfig({ appearance: { icons: "emoji" } }));
    await view.user.advanceTime(50);
    expect(view.frame()).toContain("\u{1f504} Read src/app.ts");
    expect(view.frame()).toContain("\u25b8 \u2590\u{1f4d6}\u258c read");
    configStore.set(testConfig());
    await view.user.advanceTime(50);
    expect(view.frame()).toContain("\u25ba Read src/app.ts");
  });
});

describe("file glyphs in mentions", () => {
  async function list(icons: string) {
    const config = testConfig({ appearance: { icons } });
    const shown = applyIconPack(
      catalog.themes[0] ??
        (() => {
          throw new Error("no theme");
        })(),
      config,
      BUILTIN_ICON_PACKS,
    );
    const matches = pathCandidates(
      ["src/", "src/main.ts", "logo.png", "notes"],
      "",
      config.composer,
    );
    const view = await render(
      <EnvironmentProvider
        value={{
          theme: shown.theme,
          config: shown.config,
          actions: createActionRegistry(),
          graphics: false,
        }}
      >
        <CompletionList
          matches={matches}
          first={0}
          selected={0}
          rows={10}
          onPick={() => undefined}
        />
      </EnvironmentProvider>,
      { columns: 60, rows: 10 },
    );
    cleanups.push(() => view.unmount());
    return view.frame();
  }

  it("a folder and each file type get the pack's glyph, and the pack decides which", async () => {
    const nerd = await list("nerd-font");
    expect(nerd).toMatch(/\uf07b\s+@src\//u);
    expect(nerd).toMatch(/\uf1c5\s+@logo\.png/u);
    expect(nerd).toMatch(/\uf016\s+@notes/u);
    const minimal = await list("minimal");
    expect(minimal).toContain("@src/");
    expect(minimal).not.toContain("\u25aa");
  });
});
