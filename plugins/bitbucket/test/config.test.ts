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

  it("defaults to Bitbucket Cloud's API and small pages a phone can read", () => {
    expect(configuration({ destinations: SETTINGS.destinations })).toMatchObject({
      baseUrl: "https://api.bitbucket.org/2.0",
      repo: "",
      workspace: "",
      limit: 10,
      panelRows: 8,
      comments: 5,
      textChars: 1500,
      timeoutSeconds: 30,
    });
  });

  it("takes each setting and trims the API root's trailing slash", () => {
    expect(
      settings({
        baseUrl: "https://bb.example.org/2.0/",
        repo: "a/b",
        workspace: "a",
        limit: 30,
        panelRows: 3,
        comments: 0,
        textChars: 4000,
        timeoutSeconds: 5,
      }),
    ).toMatchObject({
      baseUrl: "https://bb.example.org/2.0",
      repo: "a/b",
      workspace: "a",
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
    [{ baseUrl: "ftp://x/2.0" }, /baseUrl must be an http\(s\) URL/u],
    [{ baseUrl: "https://u:p@x/2.0" }, /no credentials/u],
    [{ repo: "justone" }, /repo is workspace\/repo/u],
    [{ repo: "a/b/c" }, /repo is workspace\/repo/u],
    [{ workspace: "a b" }, /workspace is a workspace slug/u],
    [{ unknown: 1 }, /unknown unknown/u],
    [{ destinations: [{ destinationId: "x" }] }, /needs destinationId/u],
    [{ destinations: [{ ...SETTINGS.destinations[0], method: "TRACE" }] }, /method is unknown/u],
    [{ destinations: [{ ...SETTINGS.destinations[0], url: "file:///x" }] }, /http\(s\) URL/u],
  ])("refuses %j", (extra, message) => {
    expect(() => settings(extra)).toThrow(message);
  });
});
