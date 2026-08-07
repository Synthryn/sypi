import { describe, expect, it } from "vitest";
import { applyCommandRules, type CommandRules } from "../src/index.ts";

describe("command rule ownership", () => {
  it("renames a command and keeps the old name as an alias", () => {
    const rules: CommandRules = {
      hidden: new Set(),
      disabled: new Set(),
      rename: new Map([["settings", "preferences"]]),
      alias: new Map([["config", "preferences"]]),
    };
    expect(
      applyCommandRules([{ name: "settings", invocationName: "settings" }], rules).map(
        (command) => command.invocationName,
      ),
    ).toEqual(["preferences", "config"]);
  });
});
