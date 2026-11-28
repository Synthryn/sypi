import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("an empty configuration is the defaults and a value replaces only its own setting", () => {
  expect(configuration(null)).toBe(DEFAULTS);
  expect(configuration({ logTail: 5, runtime: "podman" })).toEqual({
    ...DEFAULTS,
    logTail: 5,
    runtime: "podman",
  });
});

it.each([
  [{ logTail: 0 }, "logTail"],
  [{ runtime: "lxc" }, "runtime"],
  [{ context: "--host" }, "context"],
  [{ context: "a b" }, "context"],
  [{ path: ["relative"] }, "path"],
  [{ statusFormat: "a\nb" }, "statusFormat"],
  [{ showEnv: "yes" }, "showEnv"],
  [{ nothing: 1 }, "unknown nothing"],
])("%j is refused", (value, why) => {
  expect(() => configuration(value)).toThrow(why);
});
