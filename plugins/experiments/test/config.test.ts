import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("is the defaults when unset", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(configuration({})).toEqual(DEFAULTS);
  });

  it("takes every setting", () => {
    const config = configuration({
      enabled: false,
      branchPrefix: "lab/",
      createBranch: false,
      allowDirty: true,
      revertOnDiscard: false,
      skipHooks: true,
      commitPrefix: "try",
      timeoutSeconds: 30,
      outputBytes: 1000,
      maxRuns: 7,
      injectState: false,
      recentInPrompt: 2,
      runsShown: 3,
      path: ["/opt/tools"],
    });
    expect(config).toMatchObject({ branchPrefix: "lab/", maxRuns: 7, path: ["/opt/tools"] });
  });

  it.each([
    [{ timeoutSeconds: 0 }, "timeoutSeconds"],
    [{ outputBytes: 100 }, "outputBytes"],
    [{ maxRuns: -1 }, "maxRuns"],
    [{ recentInPrompt: 99 }, "recentInPrompt"],
    [{ runsShown: 1.5 }, "runsShown"],
    [{ enabled: "yes" }, "enabled"],
    [{ branchPrefix: "bad prefix" }, "branchPrefix"],
    [{ commitPrefix: "" }, "commitPrefix"],
    [{ path: ["relative"] }, "path"],
    [{ unknown: 1 }, "unknown"],
  ])("refuses %j", (input, word) => {
    expect(() => configuration(input)).toThrow(word);
  });
});
