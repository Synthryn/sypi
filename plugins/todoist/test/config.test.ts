import { describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { SETTINGS } from "./harness.ts";

const settings = (extra: Record<string, unknown>) => configuration({ ...SETTINGS, ...extra });

describe("package settings", () => {
  it("is not connected until a destination is listed", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration({})).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
  });

  it("defaults to the connected address as the API root and small pages a phone can read", () => {
    expect(configuration({ destinations: SETTINGS.destinations })).toMatchObject({
      baseUrl: "https://api.todoist.test/rest/v2",
      limit: 10,
      panelRows: 8,
      comments: 5,
      textChars: 1000,
      upcomingDays: 7,
      timeoutSeconds: 30,
    });
  });

  it("takes each setting and trims the API root's trailing slash", () => {
    expect(
      settings({
        baseUrl: "https://api.todoist.com/rest/v2/",
        limit: 25,
        panelRows: 3,
        comments: 20,
        textChars: 4000,
        upcomingDays: 30,
        timeoutSeconds: 110,
      }),
    ).toMatchObject({
      baseUrl: "https://api.todoist.com/rest/v2",
      limit: 25,
      panelRows: 3,
      comments: 20,
      upcomingDays: 30,
    });
  });

  it("refuses what it cannot use", () => {
    for (const bad of [
      { limit: 26 },
      { panelRows: 0 },
      { comments: 1.5 },
      { upcomingDays: 31 },
      { workspace: "acme" },
      { baseUrl: "ftp://x" },
      { baseUrl: "https://u:p@api.todoist.com/rest/v2" },
      { baseUrl: "https://api.todoist.com/rest/v2?x=1" },
    ])
      expect(() => settings(bad), JSON.stringify(bad)).toThrow(/Invalid Todoist configuration/u);
  });
});
