import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";

const parse = (id: string, value: unknown) => SETTINGS.get(id)?.parse(value);

describe("runtime limit settings", () => {
  it("refuse credential-like variable names, and out-of-range limits", () => {
    expect(parse("runtime.commandEnvPass", "PATH,HOME")).toEqual({ value: "PATH,HOME" });
    expect(parse("runtime.commandEnvPass", "PATH,GITHUB_TOKEN")).toHaveProperty("error");
    expect(parse("runtime.commandEnvPass", "a b")).toHaveProperty("error");
    expect(parse("runtime.commandTimeoutSeconds", 301)).toHaveProperty("error");
    expect(parse("runtime.waitMaxSeconds", 9)).toHaveProperty("error");
  });

  it("only name tools that can be withheld, and descriptions of tools that can change", () => {
    expect(parse("runtime.withholdTools", "command,wait")).toEqual({ value: "command,wait" });
    expect(parse("runtime.withholdTools", "ask")).toHaveProperty("error");
    expect(parse("runtime.toolDescriptionOverrides", { read: "Reads." })).toEqual({
      value: { read: "Reads." },
    });
    expect(parse("runtime.toolDescriptionOverrides", { ask: "x" })).toHaveProperty("error");
    expect(parse("runtime.toolDescriptionOverrides", { read: " " })).toHaveProperty("error");
  });

  it("keep the credential-adjacent ones out of project files", () => {
    for (const id of [
      "runtime.commandEnvPass",
      "runtime.searchExcludes",
      "runtime.withholdTools",
      "runtime.toolDescriptionOverrides",
      "runtime.commandReviewerCredential",
    ]) {
      expect(SETTINGS.get(id)?.scopes, id).toEqual(["global"]);
    }
  });
});
