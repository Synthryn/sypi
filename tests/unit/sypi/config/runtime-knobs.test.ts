import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { parseRuntimeTuning } from "../../../../packages/runtime/src/tuning.ts";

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

  it("accept added instructions only when the runtime will start with them", () => {
    // Characters outside the basic plane are where a code-point and a code-unit count disagree.
    for (const text of ["x".repeat(4000), "😀".repeat(2000), "😀".repeat(2001), "x".repeat(4001)]) {
      const accepted = !("error" in (parse("instructions.append", text) ?? { error: "" }));
      const starts = (() => {
        try {
          parseRuntimeTuning(JSON.stringify({ appendInstructions: text }));
          return true;
        } catch {
          return false;
        }
      })();
      expect(accepted, `${text.length} units`).toBe(starts);
    }
    expect(parse("instructions.append", "x".repeat(4000))).toEqual({ value: "x".repeat(4000) });
  });

  it("keep the credential-adjacent ones out of project files", () => {
    for (const id of [
      "runtime.commandEnvPass",
      "runtime.searchExcludes",
      "runtime.withholdTools",
      "runtime.toolDescriptionOverrides",
      "runtime.commandReviewerCredential",
      "permissions.deniedPaths",
      "tools.approval",
    ]) {
      expect(SETTINGS.get(id)?.scopes, id).toEqual(["global"]);
    }
  });
});
