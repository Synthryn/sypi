import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("listens on this machine only unless told otherwise", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(DEFAULTS.host).toBe("127.0.0.1");
    expect(configuration({ host: "0.0.0.0" }).host).toBe("0.0.0.0");
  });

  it("takes changed values", () => {
    expect(
      configuration({ seed: 7, latencyMs: 20, errorRate: 5, examples: "schema", cors: false }),
    ).toMatchObject({ seed: 7, latencyMs: 20, errorRate: 5, examples: "schema", cors: false });
  });

  it.each([
    [{ port: 70000 }, "port must be a whole number"],
    [{ errorRate: 1.5 }, "errorRate must be a whole number"],
    [{ errorStatus: 200 }, "errorStatus must be a whole number from 400"],
    [{ examples: "both" }, "examples is one of"],
    [{ unknown: 1 }, "unknown unknown"],
    [{ overridesFile: "../outside.json" }, "overridesFile must be a path relative"],
    [{ spec: "/etc/openapi.yaml" }, "spec must be a path relative"],
    [{ host: "bad host" }, "host must be an address"],
    [{ discoverNames: "(" }, "regular expression"],
  ])("refuses %j", (value, why) => {
    expect(() => configuration(value)).toThrow(why);
  });
});
