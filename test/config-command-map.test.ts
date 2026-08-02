import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_MANIFEST } from "../packages/coding-agent/src/core/command-manifest.ts";
import { loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("config command map", () => {
  it("keeps /config routed to the canonical /settings command", () => {
    const settings = COMMAND_MANIFEST.find((command) => command.slash?.name === "settings");
    expect(settings?.slash?.aliases).toContainEqual({ name: "config", bare: true });

    const config = loadRegistry(ROOT).commands.find((command) => command.name === "config");
    expect(config).toMatchObject({ kind: "alias", aliasOf: "settings", surface: "builtin" });
  });
});
