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
      baseUrl: "https://api.airtable.test/v0",
      limit: 10,
      panelRows: 8,
      columns: 4,
      fields: 20,
      textChars: 1000,
      timeoutSeconds: 30,
    });
  });

  it("takes each setting and trims the API root's trailing slash", () => {
    expect(
      settings({
        baseUrl: "https://api.airtable.com/v0/",
        limit: 25,
        panelRows: 3,
        columns: 6,
        fields: 60,
        textChars: 4000,
        timeoutSeconds: 110,
      }),
    ).toMatchObject({
      baseUrl: "https://api.airtable.com/v0",
      limit: 25,
      panelRows: 3,
      columns: 6,
      fields: 60,
    });
  });

  it("refuses what it cannot use", () => {
    for (const bad of [
      { limit: 26 },
      { panelRows: 0 },
      { columns: 7 },
      { fields: 1.5 },
      { baseUrl: "ftp://x" },
      { baseUrl: "https://u:p@api.airtable.com/v0" },
      { baseUrl: "https://api.airtable.com/v0?x=1" },
      { workspace: "1" },
    ])
      expect(() => settings(bad), JSON.stringify(bad)).toThrow(/Invalid Airtable configuration/u);
  });
});
