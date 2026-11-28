import { describe, expect, it } from "vitest";
import { configuration, SETUP } from "../src/config.ts";
import { SETTINGS } from "./harness.ts";

const parse = (extra: Record<string, unknown> = {}) => configuration({ ...SETTINGS, ...extra });

describe("package settings", () => {
  it("is not connected until a destination has been set", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration(undefined)).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
    expect(SETUP).toContain("Connect an HTTP API");
    expect(SETUP).toContain("plain");
  });

  it("starts from defaults for every choice", () => {
    expect(parse()).toMatchObject({
      team: "",
      limit: 10,
      panelFetch: 50,
      panelItems: 5,
      commentsShown: 5,
      descriptionChars: 1500,
      timeoutSeconds: 30,
      openTypes: ["started", "unstarted", "backlog", "triage"],
      linkInPrompt: true,
      statusSegment: true,
      tones: true,
      segmentFormat: "{identifier} · {state}",
      clientButtons: ["insert", "copy"],
      stateTones: { started: "warning", completed: "success", canceled: "danger" },
    });
  });

  it("takes what the person set", () => {
    expect(
      parse({
        team: "eng",
        limit: 3,
        openTypes: ["started"],
        linkInPrompt: false,
        tones: false,
        clientButtons: ["copy"],
        stateTones: { started: "danger" },
        endpoint: "https://linear.example.org/graphql",
      }),
    ).toMatchObject({
      team: "ENG",
      limit: 3,
      openTypes: ["started"],
      linkInPrompt: false,
      tones: false,
      clientButtons: ["copy"],
      stateTones: { started: "danger", completed: "success" },
      endpoint: "https://linear.example.org/graphql",
    });
  });

  it.each([
    ["an unknown field", { surprise: 1 }, /unknown surprise/u],
    ["a limit out of range", { limit: 21 }, /limit must be a whole number from 1 to 20/u],
    ["a fractional count", { panelItems: 2.5 }, /panelItems/u],
    ["a flag that is not a boolean", { tones: "yes" }, /tones must be true or false/u],
    ["an open type that does not exist", { openTypes: ["doing"] }, /openTypes/u],
    ["a tone that does not exist", { stateTones: { started: "pink" } }, /stateTones/u],
    ["a client button that does not exist", { clientButtons: ["paste"] }, /clientButtons/u],
    [
      "an endpoint with credentials",
      { endpoint: "https://a:b@linear.test/graphql" },
      /no credentials/u,
    ],
    ["a team that is not a key", { team: "a b" }, /team key/u],
    [
      "a destination without a revision",
      { destinations: [{ destinationId: "x", method: "POST", url: "https://a/" }] },
      /destinationRevision/u,
    ],
    [
      "a destination with an unknown method",
      { destinations: [{ ...SETTINGS.destinations[0], method: "HEAD" }] },
      /method is unknown/u,
    ],
  ])("refuses %s", (_name, extra, said) => {
    expect(() => parse(extra)).toThrow(said);
  });
});
