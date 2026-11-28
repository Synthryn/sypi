import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("nothing set is the defaults; every setting is checked", () => {
  expect(configuration(undefined)).toBe(DEFAULTS);
  expect(configuration({ limit: 5, level: "error" })).toMatchObject({
    limit: 5,
    level: "error",
    panelRows: 15,
  });
  for (const bad of [
    { limit: 0 },
    { level: "loud" },
    { since: "soon" },
    { nope: 1 },
    { sources: [{ name: "a", kind: "ftp", target: "x" }] },
    {
      sources: [
        { name: "a", kind: "file", target: "x" },
        { name: "a", kind: "file", target: "y" },
      ],
    },
    { sources: [{ name: "all", kind: "file", target: "x" }] },
    { sources: [{ name: "a", kind: "docker", target: "bad name" }] },
    { redactPatterns: ["("] },
    { path: ["relative"] },
  ])
    expect(() => configuration(bad)).toThrow("Invalid logs-search configuration");
});
