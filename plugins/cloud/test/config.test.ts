import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS, isProduction } from "../src/config.ts";

describe("settings", () => {
  it("default when none are given and merge what is", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(configuration({ rows: 7, awsProfile: "dev" })).toMatchObject({
      rows: 7,
      awsProfile: "dev",
      timeoutSeconds: DEFAULTS.timeoutSeconds,
    });
  });

  it.each([
    [{ colour: "red" }, "unknown colour"],
    [{ rows: 0 }, "rows must be a whole number from 1 to 200"],
    [{ statusSegment: "yes" }, "statusSegment must be true or false"],
    [{ productionMutations: "sometimes" }, "productionMutations is one of call, never, allow"],
    [{ provider: "gcp" }, "provider is one of auto, aws, gcloud, az"],
    [{ productionPattern: "(" }, "productionPattern must be a valid regular expression"],
    [{ awsProfile: "--debug" }, "awsProfile must be an AWS profile name"],
    [{ awsRegion: "EU West" }, "awsRegion must be a region"],
    [{ logSince: "yesterday" }, "logSince must be a duration"],
    [{ aws: "my aws" }, "a client must be a program name or path"],
    [{ path: ["bin"] }, "path must be a list of absolute folders"],
    [{ allowCommands: ["ec2 start-instances"] }, "allowCommands holds"],
    [{ allowCommands: "aws ec2 start-instances" }, "allowCommands must be a list"],
  ])("refuses %j", (value, message) => {
    expect(() => configuration(value)).toThrow(message);
  });

  it("calls an account production by a case-insensitive pattern, and none when it is empty", () => {
    const config = configuration({});
    expect(isProduction(config, "acme-PROD-eu")).toBe(true);
    expect(isProduction(config, "acme-dev")).toBe(false);
    expect(isProduction(configuration({ productionPattern: "^live-|stage" }), "stage-1")).toBe(
      true,
    );
    expect(isProduction(configuration({ productionPattern: "" }), "prod")).toBe(false);
  });
});

it.each(["canon-prod", "canon_production", "lebanon-prod", "cannon-prod-eu", "anon-prod"])(
  'counts %s as production: "non" there ends another word',
  (name) => expect(isProduction(configuration({}), name)).toBe(true),
);
it.each(["nonprod", "non-prod", "non_prod", "my-nonprod-eu"])(
  "counts %s as not production",
  (name) => expect(isProduction(configuration({}), name)).toBe(false),
);
