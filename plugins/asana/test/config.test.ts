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
      baseUrl: "https://app.asana.test/api/1.0",
      workspace: "",
      limit: 10,
      panelRows: 8,
      subtasks: 8,
      comments: 5,
      textChars: 1000,
      timeoutSeconds: 30,
    });
  });

  it("takes each setting and trims the API root's trailing slash", () => {
    expect(
      settings({
        baseUrl: "https://app.asana.com/api/1.0/",
        workspace: "1000000000000002",
        limit: 25,
        panelRows: 3,
        subtasks: 0,
        comments: 20,
        textChars: 4000,
        timeoutSeconds: 110,
      }),
    ).toMatchObject({
      baseUrl: "https://app.asana.com/api/1.0",
      workspace: "1000000000000002",
      limit: 25,
      panelRows: 3,
      subtasks: 0,
      comments: 20,
    });
  });

  it("refuses what it cannot use", () => {
    for (const bad of [
      { limit: 26 },
      { panelRows: 0 },
      { comments: 1.5 },
      { workspace: "acme" },
      { baseUrl: "ftp://x" },
      { baseUrl: "https://u:p@app.asana.com/api/1.0" },
      { baseUrl: "https://app.asana.com/api/1.0?x=1" },
      { from: "a@b.c" },
    ])
      expect(() => settings(bad), JSON.stringify(bad)).toThrow(/Invalid Asana configuration/u);
  });
});
