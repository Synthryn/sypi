import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("is the defaults with no settings and takes each setting from the profile", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(
      configuration({
        depth: 3,
        breadth: 6,
        maxSources: 40,
        researcherRole: " scout ",
        budgetSeconds: 120,
        writeSummary: false,
        saveReports: false,
        searchTool: " mcp.search ",
      }),
    ).toMatchObject({
      depth: 3,
      breadth: 6,
      maxSources: 40,
      researcherRole: "scout",
      budgetSeconds: 120,
      writeSummary: false,
      saveReports: false,
      searchTool: "mcp.search",
      fetchTool: "web.fetch",
      plannerRole: DEFAULTS.plannerRole,
      hostJobs: true,
    });
  });
  it.each([
    [{ depth: 0 }, "depth must be a whole number from 1 to 3"],
    [{ depth: 1.5 }, "depth must be a whole number from 1 to 3"],
    [{ breadth: 9 }, "breadth must be a whole number from 1 to 8"],
    [{ maxSources: 2 }, "maxSources must be a whole number from 3 to 60"],
    [{ budgetSeconds: 10 }, "budgetSeconds must be a whole number from 30 to 1800"],
    [{ reportsShown: -1 }, "reportsShown must be a whole number from 0 to 12"],
    [{ enabled: "yes" }, "enabled must be true or false"],
    [{ researcherRole: "" }, "researcherRole must be text"],
    [{ fetchTool: 3 }, "fetchTool must be text"],
    [{ startText: "Go." }, "unknown startText"],
    [{ other: 1 }, "unknown other"],
    [[], "expected an object"],
  ])("refuses %j", (value, message) => {
    expect(() => configuration(value)).toThrow(message);
  });
});
