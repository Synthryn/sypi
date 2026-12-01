import { render } from "sytui/testing";
import { afterEach, describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../actions/defaults.ts";
import { createActionRegistry } from "../../actions/registry.ts";
import { App } from "../../app.tsx";
import { CompletionList } from "../../features/composer/completion-list.tsx";
import { pathCandidates } from "../../features/composer/providers.ts";
import { FEATURES } from "../../features/all.ts";
import { installFeatures } from "../../features/index.ts";
import { fixtureSession } from "../../runtime/fixture.ts";
import { createSlotRegistry } from "../../slots/registry.ts";
import { createAppStore } from "../../state/app-state.ts";
import { createClientStore } from "../../state/client-store.ts";
import { createStore } from "../../state/create-store.ts";
import { testConfig } from "../../testing/settings.ts";
import { EnvironmentProvider } from "../context.tsx";
import { tailwindThemeCss } from "../css.ts";
import { buildCatalog } from "../registry.ts";
import { builtinThemes } from "../themes/builtin.ts";
import { applyIconPack } from "./apply.ts";
import { BUILTIN_ICON_PACKS } from "./packs.ts";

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
  for (let waited = 0; !view.frame().includes("Todos") && waited < 6000; waited += 20) {
    await view.user.advanceTime(20);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return { view, configStore };
}

describe("icon packs in the drawn client", () => {
  it("switching the pack redraws todos, tool cards and the rest, and switching back restores them", async () => {
    const { view, configStore } = await mountApp();
    expect(view.frame()).toContain("\u25ba Read src/app.ts");
    expect(view.frame()).toContain("\u25b8 read");
    configStore.set(testConfig({ appearance: { icons: "ascii" } }));
    await view.user.advanceTime(50);
    expect(view.frame()).toContain("[~] Read src/app.ts");
    expect(view.frame()).not.toContain("\u25ba Read src/app.ts");
    configStore.set(testConfig({ appearance: { icons: "emoji" } }));
    await view.user.advanceTime(50);
    expect(view.frame()).toContain("\u{1f504} Read src/app.ts");
    expect(view.frame()).toContain("\u{1f4d6} ");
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
