import { describe, expect, it } from "vitest";
import { configuration, SETUP } from "../src/config.ts";
import { SETTINGS } from "./harness.ts";

const parse = (extra: Record<string, unknown> = {}) => configuration({ ...SETTINGS, ...extra });

describe("package settings", () => {
  it("is not connected until it has been set", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration(undefined)).toBeNull();
    expect(SETUP).toContain("Connect a work tracker");
  });

  it("starts from defaults for every choice and normalizes the address", () => {
    const config = parse({ baseUrl: "http://plane.test///" });
    expect(config).toMatchObject({
      baseUrl: "http://plane.test",
      workspace: "acme",
      project: "",
      limit: 10,
      perPage: 50,
      scanPages: 2,
      openGroups: ["started", "unstarted", "backlog"],
      panelProjects: 6,
      panelItems: 5,
      commentsShown: 5,
      descriptionChars: 1500,
      linkInPrompt: true,
      statusSegment: true,
      segmentFormat: "{identifier} · {state}",
    });
    expect(config?.writes.map((w) => w.method)).toEqual(["POST", "PATCH"]);
  });

  it("takes what the person set", () => {
    expect(
      parse({
        limit: 3,
        project: "WEB",
        openGroups: ["started"],
        linkInPrompt: false,
        stateColors: { started: "#000000" },
      }),
    ).toMatchObject({
      limit: 3,
      project: "WEB",
      openGroups: ["started"],
      linkInPrompt: false,
      stateColors: { started: "#000000", backlog: "#60646C" },
    });
  });

  it.each([
    ["an unknown field", { surprise: 1 }, /unknown surprise/u],
    ["a limit out of range", { limit: 21 }, /limit must be a whole number from 1 to 20/u],
    ["a fractional count", { panelItems: 2.5 }, /panelItems/u],
    [
      "a flag that is not a boolean",
      { statusSegment: "yes" },
      /statusSegment must be true or false/u,
    ],
    ["open groups that are not names", { openGroups: ["Started!"] }, /openGroups/u],
    ["a bad colour", { stateColors: { started: "red" } }, /#RRGGBB/u],
    ["an address with credentials", { baseUrl: "http://a:b@plane.test" }, /without credentials/u],
    ["a workspace that is not a slug", { workspace: "a b" }, /workspace slug/u],
    [
      "a write outside the API",
      { writes: [{ ...SETTINGS.writes[0], url: "http://evil.test/" }] },
      /must be under/u,
    ],
    [
      "a write with another method",
      { writes: [{ ...SETTINGS.writes[0], method: "DELETE" }] },
      /POST or PATCH/u,
    ],
    ["a read without a revision", { read: { destinationId: "x" } }, /destinationRevision/u],
  ])("refuses %s", (_name, extra, said) => {
    expect(() => parse(extra)).toThrow(said);
  });
});
