import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS, isPagePath } from "../src/config.ts";

describe("configuration", () => {
  it("uses the defaults when nothing is set", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(configuration({}).viewports.map((item) => item.name)).toEqual([
      "mobile",
      "tablet",
      "desktop",
    ]);
  });

  it("takes changed values", () => {
    const config = configuration({
      viewports: [{ name: "wide", width: 1920, height: 1080 }],
      defaultViewport: "wide",
      logLines: 3,
      capture: "browser",
    });
    expect(config).toMatchObject({ logLines: 3, capture: "browser", defaultViewport: "wide" });
    expect(config.viewports).toEqual([{ name: "wide", width: 1920, height: 1080 }]);
  });

  it.each([
    [{ port: 1.5 }, "port must be a whole number"],
    [{ unknown: 1 }, "unknown unknown"],
    [{ capture: "sometimes" }, "capture must be"],
    [{ viewports: [] }, "1 to 8 sizes"],
    [{ viewports: [{ name: "A B", width: 300, height: 300 }] }, "unique, lower-case"],
    [{ viewports: [{ name: "x", width: 3.5, height: 300 }] }, "whole width"],
    [{ defaultViewport: "huge" }, "not in viewports"],
    [{ path: "//evil.example" }, "path must start"],
    [{ scripts: ["dev; rm"] }, "script names"],
    [{ browserOpenTool: "no spaces" }, "tool name"],
  ])("refuses %j", (value, why) => {
    expect(() => configuration(value)).toThrow(why);
  });

  it("accepts only pages of the server itself", () => {
    expect(isPagePath("/about?tab=1")).toBe(true);
    for (const bad of ["about", "//host", "/a b", "/../x", "/a\\b", "http://x", "", "/\n"])
      expect(isPagePath(bad)).toBe(false);
  });
});
