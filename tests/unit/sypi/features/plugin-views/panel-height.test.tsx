import { render } from "@synthryn/sytui/testing";
import { describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../../apps/sypi/src/app.tsx";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

const catalog = buildCatalog(builtinThemes());
const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});
const card = (nodeId: string, label: string, body: string): PublicClientNode => ({
  kind: "group",
  nodeId,
  label,
  children: [text(`${nodeId}-t`, body)],
});
const advice: PublicClientNode = {
  kind: "group",
  nodeId: "root",
  label: "Advisor",
  children: [
    text("status", "\u2713 Advice ready"),
    card("q", "Question", "Should I split the parser change from the rename?"),
    card("a", "Advice", "Split this into two commits, then run the type check before you push."),
    card("r", "Risks", "The rename touches the public export."),
  ],
};

async function frameAt(rows: number): Promise<string> {
  const config = createStore(testConfig());
  const store = createAppStore({
    themeId: config.get().theme.id,
    runtime: { profile: "Default", workspace: "/w" },
  });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const slots = createSlotRegistry();
  slots.declare("transcript", () => <span>TRANSCRIPT</span>);
  // The real composer is a tall box; the panel has to share the screen with it.
  slots.declare("composer", () => (
    <div className="flex flex-col h-9 border border-border">
      <span>composer</span>
    </div>
  ));
  slots.declare("statusline", () => <span>STATUS</span>);
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ packageId: "advisor", root: advice })] });
  const release = holdBack(fake);
  const client = createClientStore({ schedule: () => () => undefined });
  pluginViewsFeature({ views: fake.views }).install({
    slots,
    client,
    app: store,
    config,
    actions,
  });
  const theme = catalog.get(config.get().theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const app = (
    <App store={store} catalog={catalog} config={config} actions={actions} slots={slots} />
  );
  const view = await render(app, {
    columns: 120,
    rows,
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  await view.rerender(app);
  release({
    client,
    emit: (...events) => {
      client.push(...events);
      client.flush();
    },
  });
  await view.rerender(app);
  const frame = view.frame();
  await view.unmount();
  return frame;
}

describe("the plugin panel above the composer", () => {
  it("shows a whole advisor panel on a 36-row screen next to a tall composer", async () => {
    const frame = await frameAt(36);
    expect(frame).toContain("run the type check before you push");
    expect(frame).toContain("The rename touches the public export.");
    expect(frame).toContain("TRANSCRIPT");
  });
});
