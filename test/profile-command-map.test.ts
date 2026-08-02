import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUILTIN_SLASH_COMMAND_ALIASES } from "../packages/coding-agent/src/core/slash-commands.ts";
import { discover, loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("profile command map", () => {
  it("records the core settings compatibility route as an alias", () => {
    expect(BUILTIN_SLASH_COMMAND_ALIASES).toContainEqual({
      name: "profile",
      canonicalName: "settings",
      bare: true,
      route: "profiles",
    });
    const profile = loadRegistry(ROOT).commands.find((command) => command.name === "profile");
    expect(profile).toMatchObject({ kind: "alias", aliasOf: "settings", surface: "builtin" });
  });

  it("does not mistake the settings route for a second slash alias", () => {
    const commands = discover(ROOT).commands;
    expect(commands.get("profile")).toBe("builtin");
    expect(commands.has("profiles")).toBe(false);
  });
});
