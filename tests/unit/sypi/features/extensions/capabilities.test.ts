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

  it("never describes an unrecognised permission as harmless, and keeps a known one distinct", () => {
    const unknown = describeCapability("telemetry.export");
    expect(unknown).toMatchObject({ known: false, care: true });
    const known = describeCapability("state.read");
    expect(known).toMatchObject({ known: true, care: false });
  });

  it("takes the user's wording for a capability when the config has one", () => {
    const own = "My own wording.";
    expect(describeCapability("session.read", { capabilitySessionRead: own }).detail).toBe(own);
    expect(describeCapability("session.read").detail).not.toBe(own);
  });

  it("describes a plugin from its read manifest, and shows an unread one as unknown", () => {
    const caps = capabilitiesForPlugins(
      ["subagents", "mystery", "quiet"],
      { subagents: ["child.delegate"], quiet: [] },
      { mystery: "offline" },
    );
    expect(caps.map((c) => c.title)).toContain("Delegate work to subagents");
    const unread = caps.find((c) => c.id === "unread:mystery");
    expect(unread).toMatchObject({ known: false, care: true, detail: "offline" });
    // A plugin whose manifest asks for nothing adds nothing; only the unread one is flagged.
    expect(caps.filter((c) => c.id.startsWith("unread:"))).toHaveLength(1);
    expect(capabilitiesForPlugins(["quiet"], { quiet: [] })).toEqual([]);
  });
});
