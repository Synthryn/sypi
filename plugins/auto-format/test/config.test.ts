import { describe, expect, it } from "vitest";
import { DEFAULTS, globMatcher, settings } from "../src/config.ts";

describe("settings", () => {
  it("means all defaults when absent or null", () => {
    expect(settings(null)).toBe(DEFAULTS);
    expect(settings(undefined)).toBe(DEFAULTS);
    expect(settings({})).toEqual(DEFAULTS);
  });

  it("takes every documented field", () => {
    const given = {
      enabled: false,
      events: ["write"],
      mapping: { "*.py": ["black", "-q", "{file}"], "docs/**": [] },
      detect: false,
      preferLocal: false,
      ignore: ["gen/**"],
      timeoutSeconds: 9,
      maxFiles: 3,
      maxFileBytes: 4096,
      report: "summary",
      reportChars: 500,
    };
    expect(settings(given)).toEqual(given);
  });

  it.each([
    [{ enabled: "yes" }, /enabled must be true or false/u],
    [{ events: ["delete"] }, /events must be a list/u],
    [{ mapping: [] }, /mapping must be an object/u],
    [{ mapping: { "*.py": "black" } }, /must be a command/u],
    [{ mapping: { "*.py": [""] } }, /the first non-empty/u],
    [{ timeoutSeconds: 0 }, /timeoutSeconds must be a whole number from 1 to 60/u],
    [{ maxFiles: 51 }, /maxFiles/u],
    [{ report: "full" }, /report must be one of/u],
    [{ reportChars: 10 }, /reportChars/u],
    [{ ignore: [""] }, /ignore must be a list/u],
    [{ color: true }, /unknown setting "color"/u],
  ])("refuses %j rather than guessing", (value, message) => {
    expect(() => settings(value)).toThrow(message);
  });
});

describe("globMatcher", () => {
  it("matches a name pattern in any folder and a rooted pattern from the root", () => {
    const name = globMatcher("*.min.*");
    expect(name("dist/app.min.js")).toBe(true);
    expect(name("src/app.js")).toBe(false);
    const rooted = globMatcher("docs/**/*.md");
    expect(rooted("docs/a/b.md")).toBe(true);
    expect(rooted("docs/b.md")).toBe(true);
    expect(rooted("src/docs/b.md")).toBe(false);
  });

  it("lets a folder pattern reach what lies below it", () => {
    expect(globMatcher("dist/**")("dist/deep/x.js")).toBe(true);
    expect(globMatcher("**/node_modules/**")("packages/a/node_modules/b/i.js")).toBe(true);
    expect(globMatcher("**/node_modules/**")("src/node_modules_like/i.js")).toBe(false);
  });
});
