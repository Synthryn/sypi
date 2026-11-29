import { describe, expect, it } from "vitest";
import { configuration, SETUP } from "../src/config.ts";
import { SETTINGS_CLOUD, SETTINGS_DC } from "./harness.ts";

const parse = (extra: Record<string, unknown> = {}, base: object = SETTINGS_CLOUD) =>
  configuration({ ...base, ...extra });

describe("package settings", () => {
  it("is not connected until a destination has been set, and says how to connect", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration(undefined)).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
    expect(SETUP).toContain("Connect an HTTP API");
    expect(SETUP).toContain("Bearer");
    expect(SETUP).toContain("`basic`");
    expect(SETUP).not.toContain("base64");
  });

  it("starts from defaults for every choice", () => {
    expect(parse()).toMatchObject({
      project: "",
      issueType: "Task",
      jqlPresets: {},
      limit: 10,
      panelFetch: 50,
      panelItems: 5,
      commentsShown: 5,
      descriptionChars: 1500,
      timeoutSeconds: 30,
      linkInPrompt: true,
      statusSegment: true,
      tones: true,
      segmentFormat: "{identifier} · {state}",
      clientButtons: ["insert", "copy"],
      stateTones: { new: "info", indeterminate: "warning", done: "success" },
    });
  });

  it("takes the site from the setup's address, and the flavor from the host name", () => {
    expect(parse()).toMatchObject({ site: "https://acme.atlassian.net", flavor: "cloud" });
    expect(parse({}, SETTINGS_DC)).toMatchObject({
      site: "https://jira.example.org/jira",
      flavor: "datacenter",
    });
  });

  it("takes what the person set", () => {
    expect(
      parse({
        site: "https://jira.corp.test/",
        flavor: "cloud",
        project: "eng",
        issueType: "Bug",
        jqlPresets: { "My bugs": "assignee = currentUser() AND type = Bug" },
        limit: 3,
        linkInPrompt: false,
        tones: false,
        clientButtons: ["copy"],
        stateTones: { indeterminate: "danger" },
      }),
    ).toMatchObject({
      site: "https://jira.corp.test",
      flavor: "cloud",
      project: "ENG",
      issueType: "Bug",
      jqlPresets: { "My bugs": "assignee = currentUser() AND type = Bug" },
      limit: 3,
      linkInPrompt: false,
      tones: false,
      clientButtons: ["copy"],
      stateTones: { indeterminate: "danger", done: "success", new: "info" },
    });
    expect(parse({ site: "https://x.test/", flavor: "datacenter" })).toMatchObject({
      flavor: "datacenter",
    });
  });

  it.each([
    ["an unknown field", { surprise: 1 }, /unknown surprise/u],
    ["a limit out of range", { limit: 21 }, /limit must be a whole number from 1 to 20/u],
    ["a fractional count", { panelItems: 2.5 }, /panelItems/u],
    ["a flag that is not a boolean", { tones: "yes" }, /tones must be true or false/u],
    ["a flavor that does not exist", { flavor: "server" }, /flavor is one of/u],
    ["a tone that does not exist", { stateTones: { new: "pink" } }, /stateTones/u],
    ["a category that does not exist", { stateTones: { started: "info" } }, /stateTones/u],
    ["a client button that does not exist", { clientButtons: ["paste"] }, /clientButtons/u],
    ["a site with credentials", { site: "https://a:b@x.test" }, /no credentials/u],
    ["a site that is not a URL", { site: "acme" }, /site must be an http/u],
    ["a project that is not a key", { project: "a b" }, /project key/u],
    ["an empty issue type", { issueType: " " }, /issueType/u],
    ["a preset with empty JQL", { jqlPresets: { a: "" } }, /jqlPresets entry/u],
    ["presets that are not an object", { jqlPresets: ["a"] }, /jqlPresets must be an object/u],
    [
      "a destination without a revision",
      { destinations: [{ destinationId: "x", method: "GET", url: "https://a/" }] },
      /destinationRevision/u,
    ],
    [
      "a destination with an unknown method",
      { destinations: [{ ...SETTINGS_CLOUD.destinations[0], method: "HEAD" }] },
      /method is unknown/u,
    ],
  ])("refuses %s", (_name, extra, said) => {
    expect(() => parse(extra)).toThrow(said);
  });
});
