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

  it("defaults to the connected address as the API root, no From and small pages a phone can read", () => {
    expect(configuration({ destinations: SETTINGS.destinations })).toMatchObject({
      baseUrl: "https://api.pagerduty.test",
      from: "",
      limit: 10,
      panelRows: 8,
      entries: 8,
      notes: 5,
      textChars: 1000,
      timeoutSeconds: 30,
    });
  });

  it("takes each setting and trims the API root's trailing slash", () => {
    expect(
      settings({
        baseUrl: "https://api.eu.pagerduty.com/",
        from: "ana@acme.test",
        limit: 25,
        panelRows: 3,
        entries: 0,
        notes: 0,
        textChars: 4000,
        timeoutSeconds: 5,
      }),
    ).toMatchObject({
      baseUrl: "https://api.eu.pagerduty.com",
      from: "ana@acme.test",
      limit: 25,
      panelRows: 3,
      entries: 0,
      notes: 0,
      textChars: 4000,
      timeoutSeconds: 5,
    });
  });

  it.each([
    [{ limit: 26 }, /limit must be a whole number from 1 to 25/u],
    [{ panelRows: 0 }, /panelRows/u],
    [{ entries: 26 }, /entries/u],
    [{ notes: 21 }, /notes/u],
    [{ textChars: 99 }, /textChars/u],
    [{ timeoutSeconds: 111 }, /timeoutSeconds/u],
    [{ baseUrl: "ftp://x" }, /baseUrl must be an http\(s\) URL/u],
    [{ baseUrl: "https://u:p@x" }, /no credentials/u],
    [{ from: "not an email" }, /from is an email/u],
    [{ unknown: 1 }, /unknown unknown/u],
    [{ destinations: [{ destinationId: "x" }] }, /needs destinationId/u],
    [{ destinations: [{ ...SETTINGS.destinations[0], method: "TRACE" }] }, /method is unknown/u],
    [{ destinations: [{ ...SETTINGS.destinations[0], url: "file:///x" }] }, /http\(s\) URL/u],
  ])("refuses %j", (extra, message) => {
    expect(() => settings(extra)).toThrow(message);
  });
});
