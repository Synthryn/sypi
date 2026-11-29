import { describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { SETTINGS } from "./harness.ts";

const bad = (extra: Record<string, unknown>) => () => configuration({ ...SETTINGS, ...extra });

describe("the package settings", () => {
  it("are null until a destination exists (not connected)", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration({})).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
  });

  it("default every choice, and take the site from the setup's address", () => {
    expect(configuration({ destinations: SETTINGS.destinations })).toMatchObject({
      site: "https://acme.atlassian.net",
      limit: 10,
      readChars: 12000,
      space: "",
      timeoutSeconds: 30,
    });
  });

  it("take each setting, the site without a trailing slash or a /wiki folder", () => {
    expect(
      configuration({
        ...SETTINGS,
        site: "https://other.atlassian.net/wiki/",
        limit: 25,
        readChars: 300,
        timeoutSeconds: 60,
        space: "~jane",
      }),
    ).toMatchObject({
      site: "https://other.atlassian.net",
      limit: 25,
      readChars: 300,
      timeoutSeconds: 60,
      space: "~jane",
    });
    const wiki = SETTINGS.destinations.map((entry) => ({
      ...entry,
      url: "https://acme.atlassian.net/wiki/",
    }));
    expect(configuration({ destinations: wiki })?.site).toBe("https://acme.atlassian.net");
  });

  it("refuse what they do not understand", () => {
    expect(bad({ limit: 0 })).toThrow(/limit must be a whole number from 1 to 25/u);
    expect(bad({ readChars: 13000 })).toThrow(/readChars/u);
    expect(bad({ site: "ftp://x" })).toThrow(/site/u);
    expect(bad({ site: "https://u:p@x.org" })).toThrow(/credentials/u);
    expect(bad({ space: "my space" })).toThrow(/space must be a space key/u);
    expect(bad({ nope: 1 })).toThrow(/unknown nope/u);
    expect(() => configuration({ destinations: [{ method: "GET" }] })).toThrow(/destinationId/u);
    expect(() =>
      configuration({ destinations: [{ ...SETTINGS.destinations[0], method: "TRACE" }] }),
    ).toThrow(/method/u);
    expect(() => configuration("text")).toThrow(/expected an object/u);
  });
});
