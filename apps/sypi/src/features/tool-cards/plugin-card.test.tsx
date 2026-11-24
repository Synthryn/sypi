import { afterEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { mount, rowWith, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const LIMITS = '{"providerRequests":2,"active":2}';
const call = {
  id: "p1",
  name: "plugin",
  input: "subagents \u00b7 Scout: completed",
  output: `Scout: completed; Effective limits: ${LIMITS}.\nScouting done.`,
  ok: true,
};

describe("a package's saved tool card", () => {
  it("names the package and the agent in its header, and opens to the text without raw JSON", async () => {
    const m = await mount([call]);
    expect(rowWith(m.view.frame(), "subagents")).toContain("Scout: completed");
    expect(m.view.frame()).not.toContain("tool plugin");
    await toggle(m, /plugin/u);
    const frame = m.view.frame();
    expect(frame).toContain("Effective limits: provider requests 2, active 2.");
    expect(frame).toContain("Scouting done.");
    expect(frame).not.toContain("providerRequests");
  });

  it("takes its title from the settings", async () => {
    const m = await mount([call], { tools: { titlePlugin: "Package" } });
    expect(rowWith(m.view.frame(), "Package")).toContain("subagents");
    m.config.set(configWith({ tools: { titlePlugin: "Extension" } }));
    await m.settle();
    expect(rowWith(m.view.frame(), "Extension")).toContain("subagents");
  });
});
