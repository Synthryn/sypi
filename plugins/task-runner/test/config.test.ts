import { describe, expect, it } from "vitest";
import { DEFAULTS, configuration } from "../src/config.ts";

describe("configuration", () => {
  it("is the defaults with no settings and takes each setting from the profile", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(
      configuration({
        favorites: ["build"],
        sources: ["make", "just"],
        packageManager: "pnpm",
        waitSeconds: 5,
        announceFinished: false,
        maxRunning: 2,
      }),
    ).toMatchObject({
      favorites: ["build"],
      sources: ["make", "just"],
      packageManager: "pnpm",
      waitSeconds: 5,
      announceFinished: false,
      maxRunning: 2,
      tasksShown: DEFAULTS.tasksShown,
    });
  });
  it.each([
    [{ waitSeconds: 0 }, "waitSeconds must be a whole number from 1 to 300"],
    [{ outputBytes: 100000 }, "outputBytes must be a whole number from 1000 to 24000"],
    [{ maxServices: 9 }, "maxServices must be a whole number from 1 to 8"],
    [{ services: "on" }, "services must be true or false"],
    [{ enabled: "yes" }, "enabled must be true or false"],
    [{ sources: ["git"] }, "sources has unknown git"],
    [{ favorites: "build" }, "favorites must be a list"],
    [{ packageManager: "pip" }, "packageManager must be one of"],
    [{ path: ["bin"] }, "path entries must be absolute folders"],
    [{ other: 1 }, "unknown other"],
    [[], "expected an object"],
  ])("refuses %j", (value, message) => {
    expect(() => configuration(value)).toThrow(message);
  });
});
