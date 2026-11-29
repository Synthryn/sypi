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

  it("defaults to gitlab.com's API and small pages a phone can read", () => {
    expect(configuration({ destinations: SETTINGS.destinations })).toMatchObject({
      baseUrl: "https://gitlab.com/api/v4",
      project: "",
      limit: 10,
      panelRows: 8,
      comments: 5,
      textChars: 1500,
      timeoutSeconds: 30,
    });
  });

  it("takes each setting, trims the API root's trailing slash and accepts a project path", () => {
    expect(
      settings({
        baseUrl: "https://git.example.org/api/v4/",
        project: "a/b/c",
        limit: 30,
        panelRows: 3,
        comments: 0,
        textChars: 4000,
        timeoutSeconds: 5,
      }),
    ).toMatchObject({
      baseUrl: "https://git.example.org/api/v4",
      project: "a/b/c",
      limit: 30,
      panelRows: 3,
      comments: 0,
      textChars: 4000,
      timeoutSeconds: 5,
    });
  });

  it.each([
    [{ limit: 31 }, /limit must be a whole number from 1 to 30/u],
    [{ panelRows: 0 }, /panelRows/u],
    [{ comments: 21 }, /comments/u],
    [{ textChars: 99 }, /textChars/u],
    [{ timeoutSeconds: 111 }, /timeoutSeconds/u],
    [{ baseUrl: "ftp://x/api/v4" }, /baseUrl must be an http\(s\) URL/u],
    [{ baseUrl: "https://u:p@x/api/v4" }, /no credentials/u],
    [{ project: "justone" }, /project is a path/u],
    [{ project: "a/b c" }, /project is a path/u],
    [{ unknown: 1 }, /unknown unknown/u],
    [{ destinations: [{ destinationId: "x" }] }, /needs destinationId/u],
    [{ destinations: [{ ...SETTINGS.destinations[0], method: "TRACE" }] }, /method is unknown/u],
    [{ destinations: [{ ...SETTINGS.destinations[0], url: "file:///x" }] }, /http\(s\) URL/u],
  ])("refuses %j", (extra, message) => {
    expect(() => settings(extra)).toThrow(message);
  });
});
