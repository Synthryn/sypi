import { describe, expect, it } from "vitest";
import {
  capabilitiesForPlugins,
  describeCapabilities,
  describeCapability,
} from "../../../../../apps/sypi/src/features/extensions/capabilities.ts";

const REQUIRED_CAPABILITIES = [
  "child.delegate",
  "child.roles",
  "child.start",
  "child.await",
  "child.status",
  "child.cancel",
  "network.request",
  "workspace.read",
  "workspace.write",
  "secret.read",
  "model.submit",
  "model.background",
  "tool.catalog",
  "tool.nested",
  "session.read",
  "session.compact",
  "session.name",
  "run.continue",
  "dialog.ask",
  "job.register",
  "state.read",
  "state.write",
  "presentation.publish",
  "original.read",
  "url.open",
  "channel",
] as const;

describe("plain-language capability dictionary", () => {
  it("maps every core capability to human-readable title and detail without raw dot keys", () => {
    for (const id of REQUIRED_CAPABILITIES) {
      const info = describeCapability(id);
      expect(info.title.length, id).toBeGreaterThan(3);
      expect(info.detail.length, id).toBeGreaterThan(8);
      expect(info.title, id).not.toContain(".");
      expect(info.detail, id).not.toMatch(/\b[a-z]+\.[a-z]+\b/u);
    }
    expect(describeCapability("child.delegate")).toMatchObject({
      title: "Delegate work to subagents",
      care: true,
    });
    expect(describeCapability("child.roles")).toMatchObject({
      title: "Read subagent roles",
      care: false,
    });
    expect(describeCapability("child.start")).toMatchObject({
      title: "Start subagents",
      care: true,
    });
    expect(describeCapability("child.await")).toMatchObject({
      title: "Wait for subagents",
      care: false,
    });
  });

  it("formats unknown future capability ids into clean plain language without raw dot notation", () => {
    const unknown = describeCapability("telemetry.export");
    expect(unknown.title).toBe("Telemetry export");
    expect(unknown.title).not.toContain(".");
    expect(unknown.detail).not.toContain("telemetry.export");

    const verbSecond = describeCapability("alpha.use");
    expect(verbSecond.title).toBe("Use alpha");
    expect(verbSecond.title).not.toContain(".");
  });

  it("deduplicates capabilities and orders high-care items first", () => {
    const list = describeCapabilities([
      "state.read",
      "child.delegate",
      "child.roles",
      "state.read",
      "network.request",
    ]);
    expect(list.map((c) => c.id)).toEqual([
      "child.delegate",
      "network.request",
      "state.read",
      "child.roles",
    ]);
    expect(list.slice(0, 2).every((c) => c.care)).toBe(true);
    expect(list.slice(2).every((c) => !c.care)).toBe(true);
  });

  it("resolves catalog plugin capabilities for instant bundle previews", () => {
    const caps = capabilitiesForPlugins(["advisor", "subagents"]);
    const titles = caps.map((c) => c.title);
    expect(titles).toContain("Delegate work to subagents");
    expect(titles).toContain("Read subagent roles");
    expect(titles).toContain("Start subagents");
    expect(titles).toContain("Wait for subagents");
    for (const c of caps) {
      expect(c.title).not.toMatch(/\bchild\.[a-z]+/u);
    }
  });
});
