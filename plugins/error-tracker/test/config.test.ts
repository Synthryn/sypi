import { describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { apiRoot } from "../src/host.ts";
import { SETTINGS } from "./harness.ts";

const make = (extra: Record<string, unknown> = {}) => configuration({ ...SETTINGS, ...extra });

describe("configuration", () => {
  it("is not connected until a destination exists", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
    expect(make()?.limit).toBe(10);
  });

  it("refuses what it does not know and values out of range", () => {
    expect(() => make({ nope: 1 })).toThrow(/unknown nope/u);
    expect(() => make({ limit: 0 })).toThrow(/limit must be a whole number from 1 to 25/u);
    expect(() => make({ sort: "random" })).toThrow(/sort is one of/u);
    expect(() => make({ statsPeriod: "soon" })).toThrow(/statsPeriod/u);
    expect(() => make({ levelTones: { fatal: "loud" } })).toThrow(/levelTones maps/u);
    expect(() => make({ pathMap: [{ from: "", to: "x" }] })).toThrow(/pathMap/u);
    expect(() => make({ baseUrl: "https://user:pw@errors.test" })).toThrow(/no credentials/u);
  });

  it("keeps the default tones for levels it is not told about", () => {
    const config = make({ levelTones: { warning: "danger" } });
    expect(config?.levelTones).toMatchObject({ warning: "danger", fatal: "danger", info: "info" });
  });

  it("finds the API under the configured address, else under the address of the GET destination", () => {
    expect(apiRoot(make() as never)).toBe("https://errors.test/api/0");
    expect(apiRoot(make({ baseUrl: "https://tracker.example.org/errors/" }) as never)).toBe(
      "https://tracker.example.org/errors/api/0",
    );
    const typed = {
      ...SETTINGS,
      destinations: [{ ...SETTINGS.destinations[0], url: "https://errors.test/api/0/" }],
    };
    expect(apiRoot(configuration(typed) as never)).toBe("https://errors.test/api/0");
  });
});
