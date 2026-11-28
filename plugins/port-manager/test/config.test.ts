import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("takes the defaults for nothing and merges what is given", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    const config = configuration({
      rowsShown: 5,
      workspaceMark: "",
      tool: "ss",
      path: ["/opt/bin"],
    });
    expect(config).toMatchObject({
      rowsShown: 5,
      workspaceMark: "",
      tool: "ss",
      path: ["/opt/bin"],
    });
    expect(config.killGraceSeconds).toBe(DEFAULTS.killGraceSeconds);
  });

  it.each([
    [{ nope: 1 }, "unknown nope"],
    [{ rowsShown: 2 }, "rowsShown must be a whole number from 3 to 64"],
    [{ killGraceSeconds: 1.5 }, "killGraceSeconds must be a whole number from 1 to 30"],
    [{ escalateToKill: "yes" }, "escalateToKill must be true or false"],
    [{ tool: "fuser" }, "tool must be one of auto, lsof, ss, netstat"],
    [{ started: "ago" }, "started must be one of time, age"],
    [{ stopLabel: "" }, "stopLabel must be text"],
    [{ urlHost: "bad host" }, "urlHost must be a host name or address"],
    [{ path: ["relative"] }, "path must be a list of up to 16 absolute folders"],
  ])("refuses %j", (given, why) => {
    expect(() => configuration(given)).toThrow(why);
  });

  it("accepts an IPv6 literal as the host", () => {
    expect(configuration({ urlHost: "[::1]" }).urlHost).toBe("[::1]");
  });
});
