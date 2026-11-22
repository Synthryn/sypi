import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import { PALETTE_OPEN, paletteFeature } from "./index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(paletteFeature, ["palette"], { settings });
  unmount = () => m.view.unmount();
  const ran: string[] = [];
  m.actions.register({
    id: "model.pick",
    title: "Choose model",
    slash: ["model"],
    run: () => void ran.push("model"),
  });
  m.actions.register({ id: "help.open", title: "Help", run: () => void ran.push("help") });
  m.actions.register({
    id: "settings.open",
    title: "Settings",
    run: (key) => void ran.push(`settings:${key ?? ""}`),
  });
  return { ...m, ran };
}

describe("command palette", () => {
  it("opens from its action, filters commands and runs the chosen one", async () => {
    const m = await mount();
    expect(m.view.frame()).not.toContain("Choose model");
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Choose model");
    await m.view.user.keyboard("chm");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["model"]);
    expect(m.view.frame()).not.toContain("Choose model");
  });

  it("lists settings and opens the chosen one in Settings", async () => {
    const m = await mount();
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    await m.view.user.keyboard("Most results");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["settings:palette.maxResults"]);
  });

  it("takes its placeholder from settings and can hide the settings group", async () => {
    const m = await mount({ palette: { placeholder: "Do something", settings: false } });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Do something");
    await m.view.user.keyboard("Most results");
    await m.settle();
    expect(m.view.frame()).not.toContain("Command palette / Most results");
    expect(m.view.frame()).not.toContain("Interface / Command palette");
  });
});
