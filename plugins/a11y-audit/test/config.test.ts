import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";
import { parseTyped } from "../src/target.ts";

describe("configuration", () => {
  it("is the defaults when empty and keeps what was set", () => {
    expect(configuration(undefined)).toEqual(DEFAULTS);
    expect(
      configuration({ minImpact: "serious", allowRemote: true, disabledRules: ["label"] }),
    ).toMatchObject({
      minImpact: "serious",
      allowRemote: true,
      disabledRules: ["label"],
      toolNodes: DEFAULTS.toolNodes,
    });
  });

  it.each([
    [{ nodesPerRule: 0 }, "nodesPerRule"],
    [{ contrastNormal: 4.5 }, "contrastNormal"],
    [{ minImpact: "huge" }, "minImpact"],
    [{ disabledRules: ["made-up"] }, "disabledRules"],
    [{ allowRemote: "yes" }, "allowRemote"],
    [{ defaultUrl: 5 }, "defaultUrl"],
    [{ pathFolders: ["relative"] }, "pathFolders"],
    [{ unknown: 1 }, "unknown"],
  ])("rejects %j", (value, why) => {
    expect(() => configuration(value)).toThrow(why);
  });
});

describe("what /a11y is given", () => {
  it.each([
    ["", {}],
    ["http://localhost:3000/x", { url: "http://localhost:3000/x" }],
    ["localhost:3000/x", { url: "http://localhost:3000/x" }],
    ["127.0.0.1:8080", { url: "http://127.0.0.1:8080" }],
    ["public/index.html", { path: "public/index.html" }],
    ["  docs/a.html ", { path: "docs/a.html" }],
  ])("%j is %j", (text, expected) => {
    expect(parseTyped(text)).toEqual(expected);
  });
});
