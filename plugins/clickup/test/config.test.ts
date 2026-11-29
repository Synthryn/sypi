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
      baseUrl: "https://api.clickup.test/api/v2",
      team: "",
      panelRows: 12,
      subtasks: 8,
      comments: 5,
      textChars: 1000,
      timeoutSeconds: 30,
    });
  });

  it("takes each setting and trims the API root's trailing slash", () => {
    expect(
      settings({
        baseUrl: "https://api.clickup.com/api/v2/",
        team: "9002",
        panelRows: 3,
        subtasks: 0,
        comments: 20,
        textChars: 4000,
        timeoutSeconds: 110,
      }),
    ).toMatchObject({
      baseUrl: "https://api.clickup.com/api/v2",
      team: "9002",
      panelRows: 3,
      subtasks: 0,
      comments: 20,
    });
  });

  it("refuses what it cannot use", () => {
    for (const bad of [
      { panelRows: 31 },
      { panelRows: 0 },
      { comments: 1.5 },
      { team: "acme" },
      { limit: 10 },
      { baseUrl: "ftp://x" },
      { baseUrl: "https://u:p@api.clickup.com/api/v2" },
      { baseUrl: "https://api.clickup.com/api/v2?x=1" },
    ])
      expect(() => settings(bad), JSON.stringify(bad)).toThrow(/Invalid ClickUp configuration/u);
  });
});
