import { afterEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { mount, rowWith, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const LIMITS = '{"providerRequests":2,"active":2}';
const GUIDANCE = "One level; parent joins; Stop cascades; no automatic resume.";
const call = {
  id: "p1",
  name: "plugin",
  input: "subagents \u00b7 Scout: completed",
  output: `Scout: completed; Effective limits: ${LIMITS}. ${GUIDANCE}\nScouting done.`,
  ok: true,
};
const parallel = {
  id: "p2",
  name: "plugin",
  input: `subagents \u00b7 Starting 3 subagents. Effective limits: ${LIMITS}. ${GUIDANCE}`,
  output: `Delegated 3 tasks, up to 2 at once. Effective limits: ${LIMITS}. ${GUIDANCE}\nAll done.`,
  ok: true,
};

describe("a package's saved tool card", () => {
  it("is named after the package and opens to the text without bookkeeping or raw JSON", async () => {
    const m = await mount([call]);
    expect(rowWith(m.view.frame(), "Subagents")).toContain("Scout: completed");
    expect(m.view.frame()).not.toContain("tool plugin");
    await toggle(m, /Subagents/u);
    const frame = m.view.frame();
    expect(frame).toContain("Scouting done.");
    expect(frame).not.toContain("Effective limits");
    expect(frame).not.toContain("providerRequests");
  });

  it("says how many agents run together and keeps the limits behind a details button", async () => {
    const m = await mount([parallel]);
    expect(rowWith(m.view.frame(), "Subagents")).toContain("Running 3 agents in parallel");
    expect(m.view.frame()).not.toContain("Effective limits");
    await toggle(m, /Subagents/u);
    await toggle(m, /Details/u);
    expect(m.view.frame()).toContain("Effective limits: provider requests 2, active 2.");
    expect(m.view.frame()).toContain("One level; parent joins");
  });

  it("takes its title from the settings when it is not named after the package", async () => {
    const m = await mount([call], { tools: { pluginNamed: false, titlePlugin: "Package" } });
    expect(rowWith(m.view.frame(), "Package")).toContain("subagents");
    m.config.set(configWith({ tools: { pluginNamed: false, titlePlugin: "Extension" } }));
    await m.settle();
    expect(rowWith(m.view.frame(), "Extension")).toContain("subagents");
  });
});
