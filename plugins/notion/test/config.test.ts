import { describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { PAGE } from "./fixtures.ts";
import { SETTINGS } from "./harness.ts";

const bad = (extra: Record<string, unknown>) => () => configuration({ ...SETTINGS, ...extra });

describe("the package settings", () => {
  it("are null until a destination exists (not connected)", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration({})).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
  });

  it("default every choice, and the guided setup writes only the destinations", () => {
    expect(configuration({ destinations: SETTINGS.destinations })).toMatchObject({
      baseUrl: "https://api.notion.com",
      limit: 10,
      readBlocks: 150,
      readChars: 12000,
      parent: "",
      timeoutSeconds: 30,
    });
  });

  it("take each setting, a parent link reduced to its id and the base URL without a trailing slash", () => {
    expect(
      configuration({
        ...SETTINGS,
        baseUrl: "https://gateway.example.org/notion/",
        limit: 20,
        readBlocks: 500,
        readChars: 300,
        timeoutSeconds: 60,
        parent: `https://www.notion.so/Home-${PAGE.replaceAll("-", "")}?v=1`,
      }),
    ).toMatchObject({
      baseUrl: "https://gateway.example.org/notion",
      limit: 20,
      readBlocks: 500,
      readChars: 300,
      timeoutSeconds: 60,
      parent: PAGE,
    });
  });

  it("refuse what they do not understand", () => {
    expect(bad({ limit: 0 })).toThrow(/limit must be a whole number from 1 to 20/u);
    expect(bad({ readBlocks: 5 })).toThrow(/readBlocks/u);
    expect(bad({ readChars: 13000 })).toThrow(/readChars/u);
    expect(bad({ baseUrl: "ftp://x" })).toThrow(/baseUrl/u);
    expect(bad({ baseUrl: "https://u:p@x.org" })).toThrow(/credentials/u);
    expect(bad({ parent: "my notes" })).toThrow(/parent/u);
    expect(bad({ nope: 1 })).toThrow(/unknown nope/u);
    expect(() => configuration({ destinations: [{ method: "GET" }] })).toThrow(/destinationId/u);
    expect(() =>
      configuration({ destinations: [{ ...SETTINGS.destinations[0], method: "TRACE" }] }),
    ).toThrow(/method/u);
    expect(() => configuration("text")).toThrow(/expected an object/u);
  });
});
