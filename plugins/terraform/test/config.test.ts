import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("an empty configuration is the defaults and a value replaces only its own setting", () => {
  expect(configuration(null)).toBe(DEFAULTS);
  expect(configuration({ rows: 5, binary: "tofu" })).toEqual({
    ...DEFAULTS,
    rows: 5,
    binary: "tofu",
  });
  expect(configuration({ actionLabels: { create: "new" } }).actionLabels).toEqual({
    ...DEFAULTS.actionLabels,
    create: "new",
  });
});

it.each([
  [{ rows: 0 }, "rows"],
  [{ protectedApply: "sometimes" }, "protectedApply"],
  [{ protectedDirs: "(" }, "protectedDirs"],
  [{ maskAttributes: "[" }, "maskAttributes"],
  [{ binary: "my terraform" }, "binary"],
  [{ dir: "/etc" }, "dir"],
  [{ dir: "-chdir=/" }, "dir"],
  [{ path: ["relative"] }, "path"],
  [{ envPassthroughPrefixes: ["lowercase_"] }, "envPassthroughPrefixes"],
  [{ statusFormat: "a\nb" }, "statusFormat"],
  [{ actionLabels: { rename: "x" } }, "actionLabels"],
  [{ actionLabels: { create: "" } }, "actionLabels.create"],
  [{ fmtDiff: "yes" }, "fmtDiff"],
  [{ nothing: 1 }, "unknown nothing"],
])("%j is refused", (value, why) => {
  expect(() => configuration(value)).toThrow(why);
});

describe("the default production pattern", () => {
  const pattern = new RegExp(DEFAULTS.protectedWorkspaces, "iu");
  it.each(["prodeu", "prodblue", "app-prd", "eu-live", "production"])("matches %s", (name) => {
    expect(pattern.test(name)).toBe(true);
  });
  it.each(["delivery", "nonprod", "non-prod-eu", "dev", "staging"])("leaves %s alone", (name) => {
    expect(pattern.test(name)).toBe(false);
  });
});

it.each(["canon-prod", "canon_production", "lebanon-prod", "cannon-prod-eu", "anon-prod"])(
  'counts %s as production: "non" there ends another word',
  (name) =>
    expect(
      [DEFAULTS.protectedDirs, DEFAULTS.protectedWorkspaces].every((source) =>
        new RegExp(source, "iu").test(name),
      ),
    ).toBe(true),
);
it.each(["nonprod", "non-prod", "non_prod", "my-nonprod-eu"])(
  "counts %s as not production",
  (name) =>
    expect(
      [DEFAULTS.protectedDirs, DEFAULTS.protectedWorkspaces].every((source) =>
        new RegExp(source, "iu").test(name),
      ),
    ).toBe(false),
);
